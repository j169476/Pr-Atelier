import { ensure } from './errors.mjs'

const limit = 100
const validFrame = n => Number.isSafeInteger(n) && n >= 0

function checkLength(sourceFrames) {
  ensure(validFrame(sourceFrames) && sourceFrames > 0,'RANGE','Source length must be a positive integer frame count.')
}

function checkSpan(sourceFrames,start,end) {
  ensure(validFrame(start) && validFrame(end) && start < end && end <= sourceFrames,
    'RANGE','Use a nonempty half-open frame range within the original sequence.')
}

// Work on copies so normalization never changes the supplied edit or ASR data.
function mergeRanges(ranges,rejectOverlap) {
  const merged = []
  for (const {start,end} of [...ranges].sort((a,b) => a.start-b.start)) {
    const last = merged.at(-1)
    if (!last || start > last.end) merged.push({start,end})
    else {
      ensure(!rejectOverlap || start === last.end,'CONFLICT','Removal ranges overlap.')
      last.end = Math.max(last.end,end)
    }
  }
  return merged
}

// Emit intervals in output order. All reads, including overlapping overwrites,
// address the immutable source. Moving right therefore shifts the landing frame.
function transferMap(sourceFrames,transfer) {
  ensure(transfer && ['move','duplicate','overwrite'].includes(transfer.type),
    'INVALID_ARGUMENT','Expected a move, duplicate or overwrite transfer.')
  const {type,start,end,to} = transfer
  checkSpan(sourceFrames,start,end)
  ensure(validFrame(to) && to <= sourceFrames,'RANGE','Destination must be an original sequence boundary.')
  const length = end-start, keep = []
  let totalFrames = 0
  function append(start,end) {
    if (start === end) return
    keep.push({start,end,at:totalFrames})
    totalFrames += end-start
  }
  if (type === 'move') {
    ensure(to < start || to > end,'CONFLICT','Move outside the source range and its boundaries.')
    if (to < start) {
      append(0,to)
      append(start,end)
      append(to,start)
      append(end,sourceFrames)
    } else {
      append(0,start)
      append(end,to)
      append(start,end)
      append(to,sourceFrames)
    }
  } else {
    if (type === 'overwrite') {
      ensure(to !== start,'CONFLICT','Cannot overwrite a range with itself.')
      ensure(to <= sourceFrames-length,'RANGE','Overwrite must fit inside the original sequence.')
    } else {
      ensure(Number.isSafeInteger(sourceFrames+length),'SIZE','Duplicated sequence exceeds the safe frame range.')
    }
    append(0,to)
    append(start,end)
    append(type === 'overwrite' ? to+length : to,sourceFrames)
  }
  return {sourceFrames,totalFrames,removedFrames:0,keep,cuts:[],remove:[],transfer}
}

// All input positions refer to the original sequence, including later edits.
export function timelineMap(sourceFrames,op) {
  checkLength(sourceFrames)
  ensure(op && typeof op === 'object' && !Array.isArray(op),'INVALID_ARGUMENT','Expected a timeline edit.')
  if (op.transfer !== undefined) {
    ensure(op.cuts === undefined && op.remove === undefined,'CONFLICT','Use transfer separately from cuts and removals.')
    return transferMap(sourceFrames,op.transfer)
  }
  const {cuts:points = [], remove:ranges = []} = op
  ensure(Array.isArray(points) && Array.isArray(ranges),'INVALID_ARGUMENT','cuts and remove must be arrays.')
  ensure(points.length + ranges.length > 0,'EMPTY','Provide at least one cut or removal.')
  ensure(points.length <= limit && ranges.length <= limit,'SIZE','Use at most 100 cuts and 100 removals.')
  for (const point of points) {
    ensure(validFrame(point) && point > 0 && point < sourceFrames,'RANGE','Cuts must fall strictly inside the original sequence.')
  }
  const cuts = [...points].sort((a,b) => a-b)
  ensure(new Set(cuts).size === cuts.length,'CONFLICT','Duplicate cut point.')
  for (const range of ranges) checkSpan(sourceFrames,range?.start,range?.end)
  const remove = mergeRanges(ranges,true)
  const keep = []
  let cursor = 0, totalFrames = 0, next = 0
  function append(end) {
    if (cursor === end) return
    keep.push({start:cursor,end,at:totalFrames})
    totalFrames += end-cursor
    cursor = end
  }
  function retainUntil(end) {
    while (next < cuts.length && cuts[next] < end) append(cuts[next++])
    append(end)
  }
  for (const gap of remove) {
    retainUntil(gap.start)
    ensure(next === cuts.length || cuts[next] > gap.end,'CONFLICT','A cut falls inside or on the boundary of a removal.')
    cursor = gap.end
  }
  retainUntil(sourceFrames)
  ensure(totalFrames > 0,'EMPTY','Cannot remove the entire sequence.')
  return {sourceFrames,totalFrames,removedFrames:sourceFrames-totalFrames,keep,cuts,remove}
}

export function mapSpan(map,start,end) {
  checkSpan(map.sourceFrames,start,end)
  const parts = []
  // keep is ordered by output frame. Source intervals can recur or move.
  for (const piece of map.keep) {
    if (piece.start >= end || piece.end <= start) continue
    const from = Math.max(start,piece.start), to = Math.min(end,piece.end)
    parts.push({from,to,start:piece.at+(from-piece.start),end:piece.at+(to-piece.start)})
  }
  return parts
}

// A caption stays a single cue across cuts and ripple joins.
export function mapCaption(map,start,end) {
  ensure(!map.transfer,'CONFLICT','Use mapSpan for separate caption occurrences after a transfer.')
  const parts = mapSpan(map,start,end)
  return parts.length ? {start:parts[0].start,end:parts.at(-1).end} : null
}

export function speechRanges(cuts,frameSeconds,sourceFrames) {
  checkLength(sourceFrames)
  ensure(Number.isFinite(frameSeconds) && frameSeconds > 0,'TIME','Expected positive seconds per frame.')
  ensure(Array.isArray(cuts),'INVALID_ARGUMENT','Expected speech cuts as an array.')
  ensure(cuts.length <= 10000,'SIZE','Use at most 10000 speech candidates.')
  for (const cut of cuts) {
    ensure(Number.isFinite(cut?.start) && Number.isFinite(cut?.end) && cut.start >= 0 && cut.end > cut.start,
      'TIME','Speech cuts must have nonnegative, increasing times in seconds.')
  }
  function frame(t) {
    const value = Math.min(sourceFrames,t/frameSeconds)
    const nearest = Math.round(value)
    return Math.abs(value-nearest) <= 1e-7 ? nearest : value
  }
  // Merge in seconds first. Round INWARD (start up, end down) so only complete
  // frames covered by the candidates are removed, protecting adjacent speech.
  const frames = []
  for (const span of mergeRanges(cuts,false)) {
    const start = Math.ceil(frame(span.start)), end = Math.floor(frame(span.end))
    if (start < end) frames.push({start,end})
  }
  const remove = mergeRanges(frames,false)
  ensure(remove.length <= limit,'SIZE','Use at most 100 merged speech removals.')
  return remove
}
