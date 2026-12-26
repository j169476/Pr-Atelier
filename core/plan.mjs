import path from 'node:path'
import { ensure } from './errors.mjs'
import { fingerprint, validateOutput } from './workspace.mjs'
import { preset } from './installation.mjs'
import { resolveNative, confirmEdit } from './effects.mjs'
import { prepareCaptions } from './captions.mjs'
import { createdSequence, renamedSequence, importedItems } from './project-edits.mjs'
import { prepareMarkers } from './markers.mjs'

export const maxPayloadBytes = 245759

const solo = new Set(['newProject', 'copy', 'sequence', 'openSequence', 'insert', 'removeClip', 'exportXML', 'exportMedia', 'transition', 'addEffect', 'captions', 'karaoke', 'speechCut', 'assembly', 'audioLevel', 'lumetri'])
const projectOps = new Set(['newProject', 'copy', 'save', 'bin', 'import', 'subclip', 'sequence', 'openSequence'])
const extensions = { newProject: 'prproj', copy: 'prproj', exportXML: 'xml', exportMedia: 'mp4' }
// Native controls only affect the open session. Project-file writes still
// belong to the workspace, including explicit saves of pending manual edits.
const native = new Set(['seek','openSequence','marker','range','mute','enableClip','renameClip','trimEnd','removeClip',
  'addEffect','setParam','keyframes','audioLevel','lumetri','transition','bin','sequence','insert','subclip',
  'play','pause','step','select','normalizeAudio','autoDuck','matchColor'])
for(const op of ['play','pause','step','select','autoDuck','normalizeAudio','matchColor','applyLut']) solo.add(op)
solo.add('markers')
native.add('markers')
solo.add('renameSequence')
native.add('renameSequence')
projectOps.add('renameSequence')
export const inMemory = op=>native.has(op)
const timelineClips = state => state.active?.tracks.flatMap(t => t.clips) ?? []
// Premiere can report the last open timeline of a different project.
export function ownSequence(state) {
  return !!state.active && state.sequences.some(s => s.id === state.active.id)
}

export function prepare(state, operations, ws) {
  const { project, items, sequences, active } = state
  const clips = timelineClips(state)
  const stamps = []
  const validItem = (id, kind) => items.some(i => i.id === id && i.kind === kind && !i.offline)
  const track = (kind, index) => active.tracks.find(t => t.kind === kind && t.index === index)
  const cuts = new Map()
  const resolved = operations.map((op, index) => {
    const { op: key } = op
    if (['editSaved','timelineEdit','snapshot','restoreCheckpoint'].includes(key)) ensure(operations.length === 1, 'CONFLICT', 'Plan '+key+' alone.')
    if (key==='restoreCheckpoint') return op
    ensure(!solo.has(key) || operations.length === 1, 'CONFLICT', key + ' must be planned alone.')
    if (key === 'newProject') {
      ensure(!project, 'PROJECT_OPEN', 'An active project is already open.')
    } else {
      ensure(project, 'NO_PROJECT', 'No active project.')
      if (ws && key !== 'copy' && !inMemory(key)) ensure(ws.contains(project.path), 'SCOPE', 'Use pr_checkpoint to work on a copy inside the workspace.')
    }
    if (key === 'save') ensure(index === operations.length - 1, 'CONFLICT', 'Save must be last.')
    if (op.binId) ensure(validItem(op.binId, 'bin'), 'BIN', 'Missing bin.')
    if (op.itemIds || op.itemId) {
      const ids = op.itemIds || [op.itemId]
      ensure(ids.every(i => validItem(i, 'media')), 'ITEM', 'Use online media IDs from pr_inspect.')
    }
    if (key === 'openSequence') ensure(sequences.some(s => s.id === op.sequenceId), 'SEQUENCE', 'Missing sequence.')
    if (key === 'renameSequence') {
      ensure(sequences.filter(s=>s.id===op.sequenceId).length===1,'SEQUENCE','Expected a single sequence with the supplied ID.')
      ensure(op.name.trim() && !/[\\/]/.test(op.name),'NAME','Use a nonempty sequence name without path separators.')
      ensure(!sequences.some(s=>s.id!==op.sequenceId && s.name===op.name),'EXISTS','That sequence name is in use.')
    }
    if (!projectOps.has(key)) ensure(ownSequence(state), 'NO_SEQUENCE', 'Activate a sequence in this project first.')
    if (key==='play' || key==='pause') return {...op,projectPath:project.path,sequenceId:active.id}
    if (key==='step') {
      const dt=Number(active.ticksPerFrame)/254016000000
      const last=Math.round(active.end/dt)-1
      ensure(op.frames!==0 && dt>0 && last>=0,'RANGE','Step a non-empty timeline by at least one frame.')
      return {...op,frame:Math.max(0,Math.min(last,Math.round(active.playhead/dt)+op.frames))}
    }
    if (key==='select') {
      const fields=[op.kind,op.track,op.index].filter(x=>x!==undefined).length
      ensure(op.clipIds ? !fields : fields===3,'INVALID_ARGUMENT','Use clipIds or kind, track and index.')
      const clipIds=op.clipIds || [track(op.kind,op.track)?.clips[op.index]?.id]
      ensure(clipIds.every(id=>id && clips.some(c=>c.id===id)),'CLIP','Unknown clip selection.')
      return {...op,clipIds}
    }
    if (key === 'captions') return prepareCaptions(op, active, ws, stamps)
    if (key === 'markers') return prepareMarkers(op, active)
    if (key === 'addEffect' || key === 'transition') return resolveNative(active, op)
    if (op.clipId) {
      const matches = clips.filter(c => c.id === op.clipId)
      ensure(matches.length === 1, 'CLIP', 'Missing or ambiguous track item ID.')
      if (key === 'trimEnd') {
        const c = matches[0]
        ensure(c.speed === 1 && !c.reversed, 'SPEED', 'Only forward clips at normal speed can be trimmed.')
        const frame = Number(active.ticksPerFrame) / 254016000000
        ensure(op.end >= c.start + frame - 1e-7 && op.end <= (cuts.get(c.id) ?? c.end) - frame + 1e-7,
          'RANGE', 'Trim at least one frame and keep at least one frame.')
        cuts.set(c.id, op.end)
      }
    }
    if (key === 'insert') ensure(track('video', op.videoTrack) && track('audio', op.audioTrack), 'TRACK', 'Missing video or audio track.')
    if (key === 'mute') ensure(track(op.kind, op.track), 'TRACK', 'Missing track.')
    if (op.end !== undefined && key !== 'trimEnd') ensure(op.end > (op.start ?? op.at), 'RANGE', 'End must follow start.')
    if (key === 'exportMedia' && op.range === 'inOut') {
      ensure(active.inPoint != null && active.inPoint >= 0 && active.outPoint > active.inPoint, 'RANGE', 'Set sequence In and Out first.')
    }
    if (key === 'import') {
      const paths = op.files.map(f => {
        if (!ws) return f
        const input = ws.input(f)
        stamps.push(fingerprint(input))
        return input
      })
      return { ...op, paths }
    }
    if (extensions[key]) {
      const output = ws ? ws.output(op.file, extensions[key]) : op.file
      if (key === 'exportMedia') {
        stamps.push(fingerprint(preset))
        return { ...op, output, preset }
      }
      return { ...op, output }
    }
    return op
  })
  const payloadBytes = Buffer.byteLength(JSON.stringify(resolved))
  ensure(payloadBytes <= maxPayloadBytes, 'SIZE',
    'Resolved operations use ' + payloadBytes + ' UTF-8 bytes. Maximum ' + maxPayloadBytes + '. Split the plan into smaller batches.',
    { field:'resolved', operationCount:resolved.length, payloadBytes, maxPayloadBytes })
  return { resolved, stamps, payloadBytes }
}

export function summary(s) {
  const active = ownSequence(s)
  return { project: s.project?.name ?? null, sequence: active ? s.active.name : null, items: s.items.length,
    sequences: s.sequences.length, clips: active ? timelineClips(s).length : 0, markers: active ? s.active.markers.length : 0 }
}

export function confirm(before, result, operations, ws) {
  const after = result.state
  ensure(result.completed === operations.length && after, 'UNCONFIRMED', 'Partial batch. Inspect the project.')
  const files = [], edits = []
  for (const [index,op] of operations.entries()) {
    if (op.op==='play' || op.op==='pause') {
      ensure(result.receipt?.op===op.op && result.receipt.sequenceId===op.sequenceId &&
        after.active?.id===op.sequenceId,'UNCONFIRMED','Check playback and the active sequence.')
      edits.push(result.receipt)
    }
    if (op.op==='step') {
      const frame=Math.round(after.active.playhead*254016000000/Number(after.active.ticksPerFrame))
      ensure(frame===op.frame,'UNCONFIRMED','Playhead differs from requested frame.')
      edits.push({op:'step',frame,at:after.active.playhead})
    }
    if (op.op==='select') {
      const ids=timelineClips(after).filter(c=>c.selected).map(c=>c.id)
      const intended=new Set(op.clipIds)
      if (op.add) for(const c of timelineClips(before)) if(c.selected) intended.add(c.id)
      ensure(ids.length===intended.size && ids.every(id=>intended.has(id)),'UNCONFIRMED','Premiere selected different clips.')
      edits.push({op:'select',clipIds:ids})
    }
    const edit = confirmEdit(before, result, op)
    if (edit) edits.push(edit)
    if (op.op === 'openRevision') {
      ensure(after.project && !path.relative(op.path, after.project.path) && after.active?.id === op.sequenceId &&
        after.items.length === before.items.length, 'UNCONFIRMED', 'Revised project or sequence did not activate. Inspect the new file.')
      files.push({ ...validateOutput(op.path), file: op.file, savedRevision: op.savedRevision })
    }
    if (op.op === 'captions') {
      ensure(result.receipt?.itemId && after.items.some(i => i.id === result.receipt.itemId),
        'UNCONFIRMED', 'No caption media found. Inspect the native timeline before resubmitting.')
      edits.push({ op: op.op, ...result.receipt, count: op.count, file: op.file, generated: op.generated })
      if (op.generated) files.push({ ...validateOutput(op.path), file: op.file })
    }
    if (ws && op.output) {
      const output = { ...validateOutput(op.output), file:op.file }
      if (op.op === 'exportMedia' || op.op === 'exportXML') output.exportStamp=ws.exportStamp(op.file)
      files.push(output)
      if (['copy', 'newProject'].includes(op.op)) {
        ensure(after.project && !path.relative(op.output, after.project.path), 'UNCONFIRMED', 'Working project did not switch.')
      }
    }
    if (op.op === 'sequence') edits.push(createdSequence(before,after,op))
    if (op.op === 'renameSequence') edits.push(renamedSequence(before,after,op))
    if (op.op === 'import') edits.push(importedItems(before,result,op,index))
    if (op.op === 'subclip') ensure(after.items.some(i => i.name === op.name && !before.items.some(b => b.id === i.id)),
      'UNCONFIRMED', 'Subclip missing after write.')
    if (op.op === 'save' && ws) validateOutput(after.project.path)
    if (op.op === 'removeClip') ensure(!timelineClips(after).some(c => c.id === op.clipId), 'UNCONFIRMED', 'Track item still present.')
    if (op.op === 'marker') ensure(after.active.markers.some(m => m.name === op.name && Math.abs(m.at - op.at) < 0.05),
      'UNCONFIRMED', 'Marker missing after write.')
  }
  return { files, edits }
}
