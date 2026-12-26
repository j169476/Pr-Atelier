import path from 'node:path'
import fs from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { ensure } from './errors.mjs'
import { bodies } from './caption-check.mjs'
import { readCaption, editText } from './formatted-text.mjs'
import { locate } from './effects.mjs'
import { inspectTimeline, editTimeline, checkTimeline } from './timeline-edit.mjs'

const TPS = 254016000000
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const near = (a, b) => Math.abs(a - b) < 1e-6
const ticks = (s, key) => Number(s?.match(new RegExp('<' + key + '>(\\d+)</' + key + '>'))?.[1])
const ref = (s, tag, i) => s?.match(new RegExp('<' + tag + (i == null ? '' : ' Index="' + i + '"') + ' ObjectRef="(\\d+)"'))?.[1]
const references = body => [...body.matchAll(/<TrackItem Index="\d+" ObjectRef="(\d+)"/g)].map(m => m[1])

function load(ws, state) {
  const file = state.project?.path
  ensure(file && /^24\.5\./.test(state.version) && /\.prproj$/i.test(file) && ws.contains(file),
    'SCOPE', 'Experimental saved edits require a Premiere Pro 24.5 working project inside the workspace.')
  ensure(fs.statSync(file).size <= 32 * 1024 * 1024, 'SIZE', 'Project exceeds 32 MiB.')
  const data = fs.readFileSync(file)
  const xml = gunzipSync(data, { maxOutputLength: 128 * 1024 * 1024 }).toString('utf8')
  ensure(xml.includes('<PremiereData Version="3">') && !xml.includes('\uFFFD'), 'FORMAT', 'Unrecognized project data.')
  return { xml, savedRevision: digest(data) }
}

export function matchesSaved(ws, state, savedRevision) {
  return !!state.project && ws.contains(state.project.path) &&
    fs.statSync(state.project.path).size <= 32 * 1024 * 1024 &&
    digest(fs.readFileSync(state.project.path)) === savedRevision
}

export function savedDigest(ws,state) {
  return load(ws,state).savedRevision
}

function project(xml, sequence) {
  const cache = new Map()
  const body = (tag, id) => {
    if (!cache.has(tag)) cache.set(tag, bodies(xml, tag))
    return cache.get(tag).get(id)
  }
  const seq = body('Sequence', sequence.id)
  ensure(seq, 'UNSAVED', 'Save the active sequence first.')
  function track(kind, index) {
    const group = [...seq.matchAll(/<Second ObjectRef="(\d+)"/g)].map(m => body(kind + 'TrackGroup', m[1])).find(Boolean)
    const uid = group?.match(new RegExp('<Track Index="' + index + '" ObjectURef="([a-f0-9-]+)"', 'i'))?.[1]
    const data = body(kind === 'Video' ? 'VideoClipTrack' : 'CaptionDataClipTrack', uid)
    ensure(data, 'TRACK', 'Missing saved track. Check its index and save the project.')
    return { uid, ids: references(data), locked: !data.includes('<IsLocked>false</IsLocked>'), frame: ticks(group, 'FrameRate') }
  }
  const blobs = new Map()
  for (const [, key, value] of xml.matchAll(/<FormattedTextData [^>]*BinaryHash="([a-fA-F0-9-]+)">([A-Za-z0-9+/=\s]+)<\/FormattedTextData>/g)) {
    blobs.set(key, value)
  }
  const blockRefs = new Map(), hashRefs = new Map()
  for (const [, id] of xml.matchAll(/<BlockVectorItem [^>]*ObjectRef="(\d+)"/g)) blockRefs.set(id, (blockRefs.get(id) || 0) + 1)
  for (const [, id] of xml.matchAll(/BinaryHash="([a-f0-9-]+)"/gi)) hashRefs.set(id, (hashRefs.get(id) || 0) + 1)
  return { body, track, blobs, sequence, blockRefs, hashRefs }
}

// Inspect just the active saved sequence. Track references are sparse, and
// the same project may contain many unrelated caption collections.
function captionSummary(xml, sequenceId) {
  const sequence = bodies(xml, 'Sequence').get(sequenceId)
  ensure(sequence, 'UNSAVED', 'Save the active sequence before inspecting subtitles.')
  const groups = bodies(xml, 'DataTrackGroup')
  const tracks = bodies(xml, 'CaptionDataClipTrack')
  const items = bodies(xml, 'CaptionDataClipTrackItem')
  const result = []
  const flag = (body, tag) => {
    const value = body.match(new RegExp('<' + tag + '>(true|false)</' + tag + '>'))?.[1]
    return value === undefined ? null : value === 'true'
  }
  for (const [, id] of sequence.matchAll(/<Second ObjectRef="(\d+)"/g)) {
    const group = groups.get(id)
    if (!group) continue
    for (const [, index, uid] of group.matchAll(/<Track Index="(\d+)" ObjectURef="([a-fA-F0-9-]+)"/g)) {
      const body = tracks.get(uid)
      if (!body) continue
      const ids = references(body)
      let first = Infinity, last = -Infinity
      for (const ref of ids) {
        const item = items.get(ref)
        const start = ticks(item, 'Start'), end = ticks(item, 'End')
        ensure(Number.isFinite(start) && end > start, 'CAPTION_TRACK', 'Unsupported saved cue timing.')
        first = Math.min(first, start)
        last = Math.max(last, end)
      }
      result.push({ track:Number(index), uid, count:ids.length, start:ids.length ? first / TPS : null,
        end:ids.length ? last / TPS : null, muted:flag(body,'IsMuted'), locked:flag(body,'IsLocked') })
    }
  }
  return result
}

function subtitles(doc, index) {
  const { uid, ids, frame, locked } = doc.track('Data', index)
  ensure(frame > 0 && ids.length <= 500, 'CAPTION_TRACK', 'Expected up to 500 saved subtitles with a known frame rate.')
  const cues = ids.map(id => {
    const item = doc.body('CaptionDataClipTrackItem', id)
    const start = ticks(item, 'Start') / TPS, end = ticks(item, 'End') / TPS
    ensure(Number.isFinite(start) && end > start, 'CAPTION_TRACK', 'Unsupported caption timing.')
    const refs = [...item.matchAll(/<BlockVectorItem [^>]*ObjectRef="(\d+)"/g)]
    const blockId = refs[0]?.[1]
    const block = doc.body('Block', blockId)
    const hash = block?.match(/<FormattedTextData [^>]*BinaryHash="([a-f0-9-]+)"/i)?.[1]
    const data = doc.blobs.get(hash)
    let content = { unsupported: true }
    if (refs.length === 1 && data) {
      try { content = readCaption(Buffer.from(data, 'base64')) } catch { /* leave mixed runs untouched */ }
    }
    return { id, start, end, blockId, hash, ...content }
  }).sort((a, b) => a.start - b.start).map((c, index) => ({ index, ...c }))
  return { track: index, uid, frameSeconds: frame / TPS, locked, cues }
}

function captionChanges(doc, changes, replace) {
  const tracks = new Map(), touched = new Set(), results = []
  for (const change of changes) {
    const { track, index, text, style, start, end } = change
    if (!tracks.has(track)) tracks.set(track, subtitles(doc, track))
    const t = tracks.get(track)
    const cue = t.cues[index]
    ensure(!t.locked && cue && !cue.unsupported && !touched.has(cue.id), 'CAPTION', 'Locked, unsupported, missing or repeated caption.')
    ensure(text || style || change.runs || start !== undefined || end !== undefined, 'CAPTION', 'No subtitle changes supplied.')
    touched.add(cue.id)
    if (text || style || change.runs) {
      const block = doc.body('Block', cue.blockId)
      const original = block.match(/<FormattedTextData Encoding="base64" BinaryHash="[a-f0-9-]+"(?:\/>|>[A-Za-z0-9+/=\s]+<\/FormattedTextData>)/i)?.[0]
      ensure(original && doc.blockRefs.get(cue.blockId) === 1,
        'CAPTION', 'Unexpected or shared subtitle block.')
      if (!original.endsWith('/>')) ensure(doc.hashRefs.get(cue.hash) === 1,
        'CAPTION', 'The formatted text definition is shared by other objects.')
      const bytes = editText(Buffer.from(doc.blobs.get(cue.hash), 'base64'), change)
      const hash = randomUUID().slice(0, -8) + (bytes.length + 12).toString(16).padStart(8, '0')
      const data = '<FormattedTextData Encoding="base64" BinaryHash="' + hash + '">' + bytes.toString('base64') + '\n\t\t</FormattedTextData>'
      replace('Block', cue.blockId, block.replace(original, () => data))
      Object.assign(cue, readCaption(bytes), { hash })
    }
    if (start !== undefined || end !== undefined) {
      let item = doc.body('CaptionDataClipTrackItem', cue.id)
      for (const [field, time] of [['Start', start], ['End', end]]) {
        if (time === undefined) continue
        const value = Math.round(time / t.frameSeconds) * Math.round(t.frameSeconds * TPS)
        item = item.replace('<' + field + '>' + ticks(item, field) + '<', '<' + field + '>' + value + '<')
        cue[field.toLowerCase()] = value / TPS
      }
      ensure(cue.end <= doc.sequence.end + 1e-6 && cue.start < cue.end, 'RANGE', 'Subtitle must fit in the sequence after frame rounding.')
      replace('CaptionDataClipTrackItem', cue.id, item)
    }
    results.push({ track, ...cue })
  }
  for (const { cues } of tracks.values()) {
    ensure(cues.every((cue, i) => !i || cues[i - 1].end <= cue.start), 'CONFLICT', 'Captions would overlap or change order.')
  }
  return results
}

function curve(doc, stream, live) {
  const { clip, track } = locate(doc.sequence, stream.clipId)
  ensure(track.kind === 'video' && clip.speed === 1 && !clip.reversed, 'CLIP', 'Use a forward normal-speed video clip.')
  const saved = doc.track('Video', track.index)
  const items = saved.ids.map(id => doc.body('VideoClipTrackItem', id)).filter(item =>
    ticks(item, 'ID') === Number.parseInt(clip.id, 16) && near(ticks(item, 'Start') / TPS, clip.start) && near(ticks(item, 'End') / TPS, clip.end))
  ensure(items.length === 1 && !saved.locked, 'CLIP', 'Locked or unsaved clip. Save before editing handles.')
  const chain = doc.body('VideoComponentChain', ref(items[0], 'Components'))
  const component = live.effects.components[stream.component]
  const param = component?.params[stream.param]
  ensure(chain && param?.animated && !param.truncated && param.keys?.length >= 2, 'PARAM', 'Expected a saved animated parameter.')
  const filters = [...chain.matchAll(/<Component Index="\d+" ObjectRef="(\d+)"/g)]
    .map(m => doc.body('VideoFilterComponent', m[1])).filter(f => f?.includes('<MatchName>' + component.matchName + '</MatchName>'))
  ensure(filters.length === 1, 'PARAM', 'Expected one unambiguous saved video filter. Implicit opacity is unsupported.')
  const id = ref(filters[0], 'Param', stream.param)
  const spatial = component.matchName === 'AE.ADBE Motion' && stream.param === 0
  const tag = spatial ? 'PointComponentParam' : 'VideoComponentParam'
  const body = doc.body(tag, id)
  const encoded = body?.match(/<Keyframes>([^<]+)<\/Keyframes>/)?.[1]
  ensure(encoded?.endsWith(';') && body.includes('<ParameterControlType>' + (spatial ? 6 : 2) + '</ParameterControlType>'), 'PARAM', 'Use Motion Position or a continuous scalar parameter.')
  const rows = encoded.slice(0, -1).split(';').map(s => s.split(','))
  ensure(rows.length === param.keys.length && rows.every((r,i) => {
    const live = param.keys[i]
    if (!near(+r[0] / TPS - clip.sourceIn,live.at) || r.length !== (spatial ? 14 : 8) ||
      !r.every((v,n) => n === 1 || (v && Number.isFinite(+v)))) return false
    if (spatial) {
      const pos = r[1].split(':')
      return Array.isArray(live.value) && pos.length === 2 && pos.every((s,j) => s && near(+s,live.value[j]))
    }
    return typeof live.value === 'number' && Math.abs(+r[1]-live.value) < 0.0001
  }), 'STALE', 'Saved keys differ from Premiere. Save and reinspect.')
  return { tag, id, body, encoded, rows, keys: rows.map(r => ({
    at: +r[0] / TPS - clip.sourceIn, value: spatial ? r[1].split(':').map(Number) : +r[1],
    ...(spatial && { spatialInterpolation:+r[8], spatialFlags:+r[9], inTangent:[+r[10],+r[11]], outTangent:[+r[12],+r[13]] }),
    interpolation: +r[2], flags: +r[3],
    inVelocity: +r[4], inInfluence: +r[5], outVelocity: +r[6], outInfluence: +r[7]
  })) }
}

// Premiere stores offsets relative to the endpoint. MCP control points
// use the same absolute normalized frame coordinates as Motion Position.
export function spatialShape(rows, i, controls) {
  const a = rows[i], b = rows[i+1]
  ensure(a && b && [a,b].every(r => r.length === 14 && ['0','5'].includes(r[8]) &&
    ['0','4'].includes(r[9]) && ['0','5'].includes(r[2])), 'CURVE', 'Use two non-hold Motion Position keys with supported tangents.')
  for (const [row,slot,control] of [[a,12,controls[0]],[b,10,controls[1]]]) {
    const pos = row[1].split(':').map(Number)
    row[8] = '5'
    row[9] = '0'
    for (let n=0; n<2; n++) row[slot+n] = String(control[n]-pos[n])
  }
}

export function shape(rows, i, controls) {
  const a = rows[i], b = rows[i + 1]
  const [x1,y1,x2,y2] = controls
  ensure(x1 >= 0.001 && x1 <= x2 && x2 <= 0.999 && Math.abs(y1) <= 4 && Math.abs(y2) <= 4,
    'RANGE', 'Use 0.001 <= x1 <= x2 <= 0.999, y between -4 and 4.')
  ensure(a && b && +b[0] > +a[0] && a[3] === '0' && b[3] === '0' &&
    [a,b].every(r => r[2] === '5' || r[2] === '0'), 'CURVE', 'Use adjacent linear or manual Bezier keys without automatic flags.')
  const slope = (+b[1] - +a[1]) / ((+b[0] - +a[0]) / TPS)
  ensure(slope && Math.abs(slope) <= 1e7, 'CURVE', 'Use distinct endpoint values with a finite slope.')
  a[2] = b[2] = '5'
  a[6] = String(slope * y1 / x1)
  a[7] = String(x1)
  b[4] = String(slope * (1 - y2) / (1 - x2))
  b[5] = String(1 - x2)
}

export async function savedProject({ ws, host }, state, revision, op, signal) {
  const { xml, savedRevision } = load(ws, state)
  const base = { revision, savedRevision, savedOnly: true, sequenceId: state.active.id }
  if (op.captionSummary) return { ...base, tracks:captionSummary(xml, state.active.id) }
  if(op.timelineInfo) return {...base,...inspectTimeline(xml,state.active)}
  const doc = project(xml, state.active)
  if (!op.op && op.track !== undefined) return { ...base, ...subtitles(doc, op.track) }
  const live = new Map()
  async function effects(clipId) {
    if (!live.has(clipId)) live.set(clipId, await host({ action: 'effects', revision, clipId }, signal))
    return live.get(clipId)
  }
  if (!op.op) {
    const r = await effects(op.clipId)
    return { ...base, ...op, effectRevision: r.effectRevision, keys: curve(doc, op, r).keys }
  }
  ensure(op.savedRevision === savedRevision, 'STALE', 'The saved project changed. Read the track or curve again.')
  const output = ws.output(op.file, 'prproj')
  ensure(path.dirname(output) === path.dirname(state.project.path), 'SCOPE', 'Place the revision beside the original project.')
  if(op.op==='timelineEdit') {
    const plan=editTimeline(xml,state,op)
    const edits={op:op.op,...plan.preview}
    return { ...await prepareCopy(plan.revised,edits),preview:plan.preview,
      verify:after=>checkTimeline(after,plan) }
  }
  const animations = [...(op.curves || []), ...(op.paths || [])]
  ensure(op.captions || animations.length, 'EMPTY', 'Provide caption or curve edits.')
  const replacements = new Map()
  function replace(tag, id, body) {
    const key = tag + '/' + id
    ensure(!replacements.has(key), 'CONFLICT', 'Repeated object in saved revision.')
    replacements.set(key, body)
  }
  const captions = captionChanges(doc, op.captions || [], replace)
  const streams = new Map(), touched = new Set()
  for (const c of animations) {
    const r = await effects(c.clipId)
    ensure(r.effectRevision === c.effectRevision, 'STALE', 'Refresh the clip effect revision.')
    const source = curve(doc, c, r)
    if (!streams.has(source.id)) streams.set(source.id, source)
    const { keys, rows } = streams.get(source.id)
    const i = keys.findIndex(k => near(k.at, c.from))
    const key = source.id + '/' + i
    ensure(i >= 0 && near(keys[i + 1]?.at, c.to) && !touched.has(key), 'CURVE', 'Use one edit per adjacent key pair.')
    touched.add(key)
    const spatial = source.tag === 'PointComponentParam'
    ensure(!!op.paths?.includes(c) === spatial,'CURVE','Use paths for Motion Position and curves for scalar keys.')
    if (spatial) spatialShape(rows,i,c.controls)
    else shape(rows, i, c.controls)
  }
  for (const { tag, id, body, encoded, rows } of streams.values()) {
    replace(tag, id, body.replace(encoded, rows.map(r => r.join(',')).join(';') + ';'))
  }
  const revised = xml.replace(/(<(VideoComponentParam|PointComponentParam|Block|CaptionDataClipTrackItem) ObjectID="(\d+)"[^>]*>)([\s\S]*?)(<\/\2>)/g,
    (whole, head, tag, id, old, tail) => {
      const key = tag + '/' + id
      if (!replacements.has(key)) return whole
      const body = replacements.get(key)
      replacements.delete(key)
      return head + body + tail
    })
  ensure(!replacements.size && revised !== xml, 'FORMAT', 'Expected exactly one target per edit.')
  const check = project(revised, state.active)
  for (const track of new Set(captions.map(c => c.track))) {
    const actual = subtitles(check, track).cues
    for (const c of captions.filter(c => c.track === track)) {
      const cue = actual[c.index]
      ensure(cue?.id === c.id && cue.blockId === c.blockId && cue.text === c.text && cue.hash === c.hash &&
        cue.start === c.start && cue.end === c.end && JSON.stringify([cue.style,cue.appearance,cue.runs]) === JSON.stringify([c.style,c.appearance,c.runs]),
        'UNCONFIRMED', 'Could not verify revised caption.')
    }
  }
  for (const c of animations) {
    const result = curve(check, c, await effects(c.clipId))
    ensure(JSON.stringify(result.rows) === JSON.stringify(streams.get(result.id).rows), 'UNCONFIRMED', 'Could not verify saved handles.')
  }
  return prepareCopy(revised,{ op: op.op, captions, curves: op.curves || [], paths: op.paths || [] })

  async function prepareCopy(revised,edits) {
    const ping = await host({ action: 'ping' }, signal)
    ensure(['0.3.0','0.4.0','0.5.0','0.5.1'].includes(ping.panelVersion), 'PANEL', 'Update and reopen the Pr Atelier panel before editing saved copies.')
    return {
      commit() {
        ensure(ws.output(op.file, 'prproj') === output && matchesSaved(ws, state, savedRevision), 'STALE', 'Source changed.')
        const bytes = gzipSync(revised)
        ensure(bytes.length <= 32 * 1024 * 1024 && Buffer.byteLength(revised) <= 128 * 1024 * 1024,
          'SIZE', 'Revised project exceeds the saved project limits.')
        fs.writeFileSync(output, bytes, { flag: 'wx' })
        return { op: 'openRevision', path: output, sequenceId: state.active.id, file: op.file, savedRevision: digest(bytes) }
      },
      edits
    }
  }
}
