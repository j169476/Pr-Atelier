import path from 'node:path'
import { ensure } from './errors.mjs'
import { karaoke } from './karaoke.mjs'
import { prepareCaptions, writeSrt } from './captions.mjs'
import { confirm, prepare } from './plan.mjs'
import { savedProject, matchesSaved } from './saved-project.mjs'
import { validateOutput } from './workspace.mjs'
import { assemblyPlan } from './assembly.mjs'

const frameTime = sequence => Number(sequence.ticksPerFrame) / 254016000000
const close = (a,b,epsilon) => Math.abs(a-b) <= epsilon
const subclipName = (name,i) => name.slice(0,120)+' · '+String(i+1).padStart(3,'0')
export function sourcePair(state, op) {
  const { active, sequences, items } = state
  const frame = frameTime(active)
  ensure(Number.isFinite(frame) && frame > 0, 'TIME', 'Missing sequence frame rate.')
  const tracks = active.tracks.filter(t => t.clips.length)
  const video = tracks.find(t => t.kind === 'video')
  const audio = tracks.find(t => t.kind === 'audio')
  ensure(video && audio && tracks.length === 2 && video.clips.length === audio.clips.length &&
    tracks.every(t => !t.muted && !t.transitions.length), 'TRACK', 'Use one matched A/V pair of tracks with no transitions or overlays.')
  if (op) ensure(op.name.trim() && !sequences.some(s => s.name === op.name), 'EXISTS', 'Choose a unique sequence name.')
  let end = 0
  for (const [i,v] of video.clips.entries()) {
    const a = audio.clips[i]
    ensure(items.some(item => item.id === v.itemId && item.kind === 'media' && !item.offline) &&
      a.itemId === v.itemId && close(v.start,end,1e-5) && [a,v].every(c => c.speed === 1 && !c.reversed && !c.disabled) &&
      ['start','end','sourceIn','sourceOut'].every(k => close(v[k],a[k],frame*0.51)) &&
      close(v.sourceOut-v.sourceIn,v.end-v.start,frame*0.51), 'CLIP', 'Use contiguous, synced, online A/V at normal speed.')
    end = v.end
  }
  return {video,audio,frame,end}
}

export function cutSegments(state, op) {
  const {video,frame,end} = sourcePair(state,op)
  const parts = []
  const snap = t => Math.round(t/frame)*frame
  let previous = 0
  for (const range of op.keep) {
    ensure(range.start >= previous && range.end <= end + 0.001 && snap(range.end) > snap(range.start),
      'RANGE', 'Keep ranges must be ordered, within the video and at least one frame long.')
    previous = range.end
    for (const v of video.clips) {
      const start = Math.max(v.start,snap(range.start))
      const stop = Math.min(v.end,snap(range.end))
      if (stop-start < frame*0.5) continue
      parts.push({ itemId:v.itemId, start:v.sourceIn+start-v.start, end:v.sourceIn+stop-v.start, at:start, until:stop })
    }
  }
  ensure(parts.length && parts.length <= 100, 'SIZE', 'Use 1–100 kept source segments.')
  return parts
}

export function compoundPlan(ws, state, op) {
  if (op.op === 'assembly') {
    const {video,audio,frame} = sourcePair(state,op)
    const preview = assemblyPlan(state.active,video,audio,frame,op.edits)
    const names = new Set(state.items.map(item => item.name))
    ensure(preview.parts.every((_,i) => !names.has(subclipName(op.name,i))),
      'EXISTS','A generated subclip name is taken. Inspect existing items and choose a new sequence name.')
    return preview
  }
  if (op.op === 'speechCut') {
    const parts = cutSegments(state,op)
    return { parts, duration:parts.reduce((n,part) => n+part.end-part.start,0) }
  }
  if (op.op !== 'karaoke') return
  ensure(/^24\.5\./.test(state.version), 'VERSION', 'Native highlights require Premiere Pro 24.5.')
  const dest = ws.output(op.file,'prproj')
  ensure(path.dirname(dest) === path.dirname(state.project.path), 'SCOPE', 'Write beside the current project.')
  const stem = op.file.slice(0,-7)
  const staging = stem + '-timing.prproj'
  const srt = stem + '.srt'
  ws.output(staging,'prproj')
  const entries = karaoke(op,frameTime(state.active))
  ensure(entries.every(e => e.text === e.text.trim()), 'KARAOKE', 'Trim leading and trailing whitespace in cue text.')
  prepareCaptions({file:srt,cues:entries},state.active,ws,[])
  return { staging, srt, count:entries.length, first:entries[0], last:entries.at(-1) }
}

// The existing signed bridge accepts only fixed host commands. Bind each
// additional step to the exact revision returned by the preceding one.
export async function applySequence(options, state, revision, op, signal) {
  const { host, ws } = options
  const preview = compoundPlan(ws,state,op)
  const edits = [], files = []
  let result = { state, revision }
  let created
  const step = async actions => {
    const before = result.state
    const { resolved } = prepare(before,actions,ws)
    signal?.throwIfAborted()
    if (resolved[0].op === 'captions') writeSrt(actions[0],resolved[0])
    result = await host({ action:'execute', revision:result.revision, operations:resolved },signal)
    const evidence = confirm(before,result,resolved,ws)
    if (actions[0].op==='sequence') created=evidence.edits[0]
    files.push(...evidence.files)
    return result.state
  }
  if (op.op === 'speechCut' || op.op === 'assembly') {
    const { parts,duration } = preview
    const ids = []
    for (let i = 0; i < parts.length; i += 25) {
      const old = new Set(result.state.items.map(it => it.id))
      const actions = parts.slice(i,i+25).map(({itemId,start,end},j) => ({
        op:'subclip', itemId,start,end,name:subclipName(op.name,i+j)
      }))
      const after = await step(actions)
      ensure(after.active?.id === state.active.id && after.project.path === state.project.path,
        'UNCONFIRMED', 'Source project or sequence changed during subclip creation.')
      for (const action of actions) {
        const newItems = after.items.filter(it => !old.has(it.id) && it.name === action.name && it.kind === 'media')
        ensure(newItems.length === 1, 'UNCONFIRMED', 'Missing subclip. Inspect project items.')
        ids.push(newItems[0].id)
      }
    }
    const after = await step([{ op:'sequence', name:op.name, itemIds:ids }])
    const tracks = after.active.tracks.filter(t => t.clips.length)
    const frame = frameTime(after.active)
    if (op.op === 'assembly') {
      ensure(after.project?.path === state.project.path && frame === preview.frameSeconds &&
        Math.round(after.active.end/frame) === preview.totalFrames &&
        !state.sequences.some(s => s.id === after.active.id) && after.sequences.some(s => s.id === state.active.id) &&
        after.sequences.some(s => s.id === after.active.id && s.name === after.active.name) &&
        tracks.every(t => t.clips.length === parts.length && t.clips.every((c,i) =>
          Math.round(c.start/frame) === parts[i].startFrame && Math.round(c.end/frame) === parts[i].endFrame)),
        'UNCONFIRMED','Assembly frame rate, source sequence or edit boundaries differ from the plan.')
    }
    ensure(tracks.length === 2 && tracks.some(t => t.kind === 'video') && tracks.some(t => t.kind === 'audio') &&
      tracks.every(t => t.clips.length === parts.length && t.clips.every((c,i) =>
        c.itemId === ids[i] && close(c.start,i ? t.clips[i-1].end : 0,frame*0.51) &&
        close(c.end-c.start,parts[i].end-parts[i].start,frame*0.51))) &&
      close(after.active.end,duration,frame*0.51), 'UNCONFIRMED', 'New rough cut differs from the plan. Inspect A/V sync and edit points.')
    edits.push({ ...created, op:op.op, source:state.active.id, sequenceId:after.active.id, ...preview, duration:after.active.end })
  } else {
    const { staging,srt } = preview
    const entries = karaoke(op,frameTime(state.active))
    ensure(['0.3.0','0.4.0','0.5.0','0.5.1'].includes((await host({action:'ping'},signal)).panelVersion),'PANEL','Reopen the Pr Atelier panel.')
    await step([{op:'copy',file:staging}])
    ensure(result.state.active?.id === state.active.id, 'STALE', 'Active sequence changed during Save As.')
    const readTrack = track => savedProject(options,result.state,result.revision,{track},signal)
    // Locate the new track by UID rather than assuming Premiere appends it.
    const old = new Set()
    for (let i=0; i<32; i++) {
      try { old.add((await readTrack(i)).uid) }
      catch (err) { if (err.code === 'TRACK') break; throw err }
    }
    await step([{op:'captions',file:srt,cues:entries.map(({start,end,text}) => ({start,end,text}))}])
    await step([{op:'save'}])
    let added
    for (let i=0; i<=old.size; i++) {
      const track = await readTrack(i)
      if (!old.has(track.uid)) { added=track; break }
    }
    ensure(added && added.cues.length === entries.length && entries.every((e,i) => e.text === added.cues[i].text),
      'UNCONFIRMED','Premiere changed or merged the imported subtitle steps. Inspect the timing copy.')
    const captions = entries.map((e,index) => ({ ...e, track:added.track,index,style:op.style }))
    const edit = { op:'editSaved', file:op.file, savedRevision:added.savedRevision,captions }
    const plan = await savedProject(options,result.state,result.revision,edit,signal)
    const before = result.state
    signal?.throwIfAborted()
    const opened = plan.commit()
    result = await host({action:'execute',revision:result.revision,operations:[{op:'openRevision',path:opened.path,sequenceId:opened.sequenceId}]},signal)
    const evidence = confirm(before,result,[opened],ws)
    ensure(matchesSaved(ws,result.state,opened.savedRevision),'UNCONFIRMED','The opened revision changed.')
    files.unshift(...evidence.files)
    const native = await readTrack(added.track)
    ensure(native.uid === added.uid && native.cues.every((cue,i) => {
      const r = cue.runs || [{text:cue.text,fill:cue.style?.fill}]
      return JSON.stringify(r) === JSON.stringify(entries[i].runs)
    }), 'UNCONFIRMED', 'Native highlight runs did not round-trip.')
    edits.push({ op:op.op, track:added.track, uid:native.uid, count:entries.length, mode:op.mode || 'current' })
    // Staging copy was saved again after track creation.
    files[1] = { ...validateOutput(path.join(ws.root,staging)),file:staging }
  }
  return { result:{...result,completed:1}, files, edits }
}
