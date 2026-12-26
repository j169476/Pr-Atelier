import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import bridge from '../apps/cep/bridge.cjs'
import { fault } from '../core/errors.mjs'

// Run the same static JSX entry point against a minimal, in-memory Premiere DOM.
// No client string is evaluated as code. Durations and track routing are synthetic.
const source = readFileSync(new URL('../apps/cep/host.jsx', import.meta.url), 'utf8')
const ticks = 254016000000
class Time {
  constructor(seconds = 0) { this.seconds = seconds }
  get ticks() { return String(Math.round(this.seconds * ticks)) }
}
function collection(property, items = []) {
  Object.defineProperty(items, property, { get: () => items.length })
  return items
}

export function mock() {
  let serial = 0
  const next = () => String(++serial)
  const files = new Set()
  function bin(name, root = false) {
    const children = collection('numItems')
    return { name, nodeId: next(), type: root ? 3 : 2, children,
      createBin(title) {
        const b = bin(title)
        children.push(b)
        return b
      } }
  }
  function media(name, duration = 4, sequence = false) {
    return { name, nodeId: next(), type: 1, duration, isOffline: () => false, isSequence: () => sequence,
      createSubClip(title, start, end) {
        const sub = media(title, (end - start) / ticks)
        root.children.push(sub)
        return sub
      } }
  }
  function track(name) {
    let muted = false
    const clips = collection('numItems')
    return { name, clips, isMuted: () => muted, setMute: x => { muted = !!x },
      insert(item, at) {
        for (const existing of clips) {
          if (existing.start.seconds >= at) {
            existing.start.seconds += item.duration
            existing.end.seconds += item.duration
          }
        }
        const clip = { name: item.name, projectItem: item, nodeId: next(), disabled: false,
          isSelected() { return !!this.selected }, setSelected(v) { this.selected=!!v },
          start: new Time(at), end: new Time(at + item.duration), inPoint: new Time(), outPoint: new Time(item.duration),
          getSpeed: () => 1, isSpeedReversed: () => false, remove() { clips.splice(clips.indexOf(clip), 1) } }
        clips.push(clip)
        clips.sort((a, b) => a.start.seconds - b.start.seconds)
      } }
  }
  function sequence(name) {
    const videoTracks = collection('numTracks', [track('V1'), track('V2')])
    const audioTracks = collection('numTracks', [track('A1'), track('A2')])
    const markers = []
    let position = 0, start = -1, end = -1
    return { name, sequenceID: next(), videoTracks, audioTracks, timebase: String(ticks / 25),
      frameSizeHorizontal: 1920, frameSizeVertical: 1080,
      get end() { return String(Math.max(0, ...[...videoTracks, ...audioTracks].flatMap(t => t.clips.map(c => c.end.seconds))) * ticks) },
      getInPoint: () => start, setInPoint: x => { start = x }, getOutPoint: () => end, setOutPoint: x => { end = x },
      getPlayerPosition: () => new Time(position), setPlayerPosition: x => { position = x / ticks; return true },
      markers: {
        getFirstMarker: () => markers[0],
        getNextMarker: m => markers[markers.indexOf(m) + 1],
        createMarker(at) {
          const marker = { name: '', comments: '', start: new Time(at), _end: at,
            get end() { return new Time(this._end) }, set end(seconds) { this._end = seconds } }
          markers.push(marker)
          return marker
        }
      },
      insertClip(item, t, v, a) {
        videoTracks[v].insert(item, t.seconds)
        audioTracks[a].insert(item, t.seconds)
        return true
      }
    }
  }
  const root = bin('root', true)
  const project = {
    documentID: next(), rootItem: root, sequences: collection('numSequences'),
    saveAs(file) { this.name = path.win32.basename(file); this.path = file; files.add(file); return true },
    save() { return true },
    importFiles(paths, _, parent) {
      for (const file of paths) parent.children.push({...media(path.win32.basename(file)),getMediaPath:()=>file})
      return true
    },
    createNewSequenceFromClips(name, list) {
      const s = sequence(name)
      this.sequences.push(s)
      this.activeSequence = s
      root.children.push(media(name, 0, true))
      for (const item of list) s.insertClip(item, new Time(Number(s.end) / ticks), 0, 0)
      return s
    },
    openSequence(id) { this.activeSequence = this.sequences.find(s => s.sequenceID === id) }
  }
  project.saveAs('Mock.prproj')
  project.importFiles(['sample.mp4'], true, root)
  project.createNewSequenceFromClips('Demo', [root.children[0]])
  const jsx = runInNewContext(source + '\nprAtelier', {
    Time, app: { version: 'mock', project }, ProjectItemType: { BIN: 2, ROOT: 3 },
    File: class { constructor(file) { this.exists = files.has(file) } }
  }, { codeGeneration: { strings: false, wasm: false } })
  const send = script => jsx(JSON.parse(script.slice('prAtelier('.length, -1)))
  return async req => {
    const r = await bridge.dispatch(send, { ...req, deadline: Date.now() + 30000 })
    if (r.error) throw fault(r.error.code, r.error.message, r.error.completed)
    return r
  }
}
