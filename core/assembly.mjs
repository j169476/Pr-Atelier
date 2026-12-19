import { ensure } from './errors.mjs'

const frame = { type:'integer', minimum:0, maximum:Number.MAX_SAFE_INTEGER }
const edit = (type, fields, description, required = Object.keys(fields)) => ({
  type:'object', description, additionalProperties:false, required:['type', ...required],
  properties:{ type:{type:'string',const:type}, ...fields }
})
const range = { start:frame,end:frame }
export const assemblySchema = {
  type:'object', additionalProperties:false, required:['op','name','edits'],
  description:'Build a NEW source-only sequence from one continuous matched A/V pair. Use alone. Edits run in order. All positions are zero-based integer frames of the arrangement immediately before each edit. Ranges are [start,end). Effects, captions and mixing are not copied.',
  properties:{
    op:{type:'string',const:'assembly'},
    name:{type:'string',minLength:1,maxLength:160,pattern:'^[^\\u0000-\\u001f]+$'},
    edits:{type:'array',minItems:1,maxItems:100,items:{oneOf:[
      edit('split',{at:frame},'Split strictly inside one current piece, before frame at.'),
      {...edit('trim',{at:frame,head:frame,tail:frame},'Remove head and/or tail frame counts from the piece containing at. Keep at least one frame.', ['at']), minProperties:3},
      edit('move',{...range,to:frame},'Move the range before frame to, outside the range. Use the current length to append.'),
      edit('duplicate',{...range,to:frame},'Copy the range before frame to. Use the current length to append.'),
      edit('ripple-delete',range,'Remove this range and close the gap. At least one frame must remain.')
    ]}}
  }
}

const count = pieces => pieces.reduce((n,p) => n+p.length,0)
const valid = n => Number.isSafeInteger(n) && n >= 0

// A piece keeps both its original timeline position and its media In point.
// Slicing on an existing edit never coalesces the two independent subclips.
function slice(pieces,start,end) {
  const out = []
  let pos = 0
  for (const p of pieces) {
    if (pos >= end) break
    const offset = Math.max(0,start-pos)
    const length = Math.min(end-pos,p.length) - offset
    if (length > 0) out.push({ itemId:p.itemId, at:p.at+offset, first:p.first+offset, length })
    pos += p.length
  }
  return out
}

function applyEdit(pieces, e, index) {
  const total = count(pieces)
  const check = (condition, hint) => ensure(condition,'RANGE','Edit ' + index + ' (' + e.type + ', ' + total + ' frames): ' + hint)
  const take = (a,b) => slice(pieces,a,b)
  if (e.type === 'split' || e.type === 'trim') {
    check(valid(e.at) && e.at < total,'Choose a frame within the current arrangement.')
    let pos = 0
    const target = pieces.find(p => {
      if (e.at < pos+p.length) return true
      pos += p.length
      return false
    })
    if (e.type === 'split') {
      check(e.at > pos,'Cannot split on an existing boundary.')
      return [...take(0,e.at), ...take(e.at,total)]
    }
    const { head = 0, tail = 0 } = e
    check(valid(head) && valid(tail) && head+tail > 0 && head+tail < target.length,
      'Trim at least one frame and keep at least one frame in the selected piece.')
    return pieces.map(p => p === target
      ? { ...p, at:p.at+head, first:p.first+head, length:p.length-head-tail }
      : p)
  }
  const {start,end,to} = e
  check(valid(start) && valid(end) && start < end && end <= total,'Use a nonempty range within the current arrangement.')
  if (e.type === 'ripple-delete') {
    check(end-start < total,'Cannot remove the whole arrangement.')
    return [...take(0,start), ...take(end,total)]
  }
  check(valid(to) && to <= total,'Insertion boundary must be between zero and the current length.')
  const selected = take(start,end)
  if (e.type === 'duplicate') return [...take(0,to), ...selected, ...take(to,total)]
  ensure(e.type === 'move','INVALID_ARGUMENT','Unsupported assembly edit.')
  check(to < start || to > end,'Move destination must be outside the selection and its boundaries.')
  return to < start
    ? [...take(0,to),...selected,...take(to,start),...take(end,total)]
    : [...take(0,start),...take(end,to),...selected,...take(to,total)]
}

export function assemblyPlan(active, video, audio, frameSeconds, edits) {
  ensure(Array.isArray(edits) && edits.length >= 1 && edits.length <= 100,'SIZE','Use 1–100 frame edits.')
  ensure(Number.isFinite(frameSeconds) && frameSeconds > 0,'TIME','Missing source frame rate.')
  const frameAt = seconds => {
    const n = Math.round(seconds/frameSeconds)
    ensure(Number.isFinite(seconds) && seconds >= 0 && valid(n) && Math.abs(n*frameSeconds-seconds) < 1e-5,
      'TIME','Video boundaries and media In/Out must be frame aligned.')
    return n
  }
  let pieces = video.clips.map((v,i) => {
    const a = audio.clips[i]
    const at = frameAt(v.start), first = frameAt(v.sourceIn), length = frameAt(v.end)-at
    ensure(length > 0 && frameAt(v.sourceOut)-first === length &&
      ['start','end','sourceIn','sourceOut'].every(k => Number.isFinite(a[k]) && a[k] >= 0 &&
        Math.round(a[k]/frameSeconds) === Math.round(v[k]/frameSeconds)),
      'CLIP','Each source A/V clip must map to the same positive frame span.')
    return {itemId:v.itemId, at, first, length}
  })
  const sourceFrames = count(pieces)
  ensure(frameAt(active.end) === sourceFrames,'TIME','Sequence length differs from its A/V media.')
  for (const [i,action] of edits.entries()) {
    pieces = applyEdit(pieces,action,i)
    ensure(pieces.length <= 100,'SIZE','Keep at most 100 pieces after each assembly edit.')
  }
  let totalFrames = 0
  const parts = pieces.map(({itemId,at,first,length}) => {
    const startFrame = totalFrames
    totalFrames += length
    return { itemId, start:first*frameSeconds, end:(first+length)*frameSeconds,
      at:at*frameSeconds, until:(at+length)*frameSeconds,
      sourceStartFrame:first, sourceEndFrame:first+length, startFrame, endFrame:totalFrames }
  })
  return { parts, duration:totalFrames*frameSeconds, totalFrames, sourceFrames, frameSeconds }
}
