const list = value => Array.isArray(value) ? value : []
const pair = (before,after) => ({before,after})
const number = value => Number.isFinite(value) ? value : null
const index = value => Number.isSafeInteger(value) && value >= 0 ? value : null
const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : index(value)
const kind = value => value === 'video' || value === 'audio' ? value : null

// Only primitive evidence goes into receipts. Never spread source objects,
// user-supplied commands, or Premiere's names into a persisted summary.
function append(section,row) {
  if (section.details.length < 6) section.details.push(row)
  else section.truncated = true
}

function ownActive(state) {
  const s = state.active
  if (!s || !s.id || (Array.isArray(state.sequences) && !state.sequences.some(x => x?.id === s.id))) return null
  return s
}

function snapshot(sequence) {
  const clips = new Map(), muted = new Map()
  let count = 0
  for (const t of list(sequence?.tracks)) {
    if (!kind(t?.kind) || index(t.index) === null) continue
    const track = {kind:t.kind,track:t.index}
    if (typeof t.muted === 'boolean') muted.set(t.kind+t.index,{...track,muted:t.muted})
    for (const clip of list(t.clips)) {
      count++
      if (id(clip?.id) !== null) clips.set(clip.id,{clip,track})
    }
  }
  return {count,clips,muted}
}

function position({clip,track}) {
  return {...track,start:number(clip.start),end:number(clip.end)}
}

const clipFields = ['start','end','sourceIn','sourceOut','disabled','reversed','speed','componentCount','itemId','name']
function compareClips(before,after,sameSequence) {
  const stats = pair(before.count,after.count)
  // Opening another sequence does not delete the previous sequence's clips.
  // Ambiguous or missing IDs cannot establish a reliable per-clip match.
  if (!sameSequence || before.count !== before.clips.size || after.count !== after.clips.size) {
    return {...stats,compared:false}
  }
  const result = {...stats,compared:true,added:0,removed:0,changed:0,details:[]}
  for (const [id,left] of before.clips) {
    const right = after.clips.get(id)
    if (!right) {
      result.removed++
      append(result,{id,change:'removed',before:position(left)})
      continue
    }
    const fields = clipFields.filter(key => left.clip[key] !== right.clip[key])
    if (left.track.kind !== right.track.kind || left.track.track !== right.track.track) fields.push('track')
    if (!fields.length) continue
    result.changed++
    const row = {id,change:'changed',fields,before:position(left),after:position(right)}
    for (const key of ['sourceIn','sourceOut']) {
      if (fields.includes(key)) {
        row.before[key] = number(left.clip[key])
        row.after[key] = number(right.clip[key])
      }
    }
    append(result,row)
  }
  for (const [id,right] of after.clips) {
    if (before.clips.has(id)) continue
    result.added++
    append(result,{id,change:'added',after:position(right)})
  }
  return result
}

function addEffect(out,op,edit,command) {
  const section = out.effects ??= {count:0,details:[]}
  section.count++
  const row = {op,clipId:id(edit.clipId ?? command?.clipId),component:index(edit.component)}
  if (op !== 'addEffect') row.param = index(edit.param)
  if (op === 'setParam' || op === 'keyframes') row.keyCount = index(edit.keyCount)
  if (op === 'setParam') {
    const v = edit.value
    if (Number.isFinite(v) || typeof v === 'boolean') row.value = v
    if (Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1])) row.value = [v[0],v[1]]
  }
  if (op === 'curve' || op === 'path') {
    row.from = number(edit.from)
    row.to = number(edit.to)
  }
  append(section,row)
}

function receipts(out,operations,edits) {
  for (const edit of list(edits)) {
    const op = edit?.op
    if (['setParam','keyframes','addEffect'].includes(op)) {
      // Parameter confirmations omit the clip ID. Match the expanded native
      // command by stream, since non-effect commands may have no receipt.
      const command = list(operations).find(c => c?.op === op && c.component === edit.component && c.param === edit.param)
      addEffect(out,op,edit,command)
    } else if (op === 'transition') {
      out.transition = {clipId:id(edit.clipId),start:number(edit.start),end:number(edit.end)}
    } else if (op === 'captions') {
      // The bridge confirms track creation and the SRT input count only.
      out.captions = {op,inputCount:index(edit.count),offset:number(edit.offset)}
    } else if (op === 'karaoke') {
      out.captions = {op,track:index(edit.track),count:index(edit.count)}
    } else if (op === 'editSaved') {
      for (const c of list(edit.curves)) addEffect(out,'curve',c)
      for (const p of list(edit.paths)) addEffect(out,'path',p)
      const cues = list(edit.captions)
      if (!cues.length) continue
      out.captions = {op,edited:cues.length,details:[]}
      for (const c of cues) append(out.captions,{track:index(c.track),index:index(c.index),start:number(c.start),end:number(c.end)})
    } else if (op === 'timelineEdit') {
      if (index(edit.linksBefore) !== null && index(edit.linksAfter) !== null) out.links = pair(edit.linksBefore,edit.linksAfter)
      const tracks = list(edit.tracks).filter(t => t?.kind === 'caption')
      if (!tracks.length) continue
      out.captions = {op,details:[]}
      for (const t of tracks) append(out.captions,{track:index(t.index),before:index(t.before),after:index(t.after)})
    }
  }
}

// Times use seconds. Curve endpoints are relative to the clip. All timeline
// components use sequence time and zero-based track indices.
export function changes(before,after,operations,edits = []) {
  try {
    if (!before || !after) return {available:false}
    const a = ownActive(before), b = ownActive(after)
    const same = !!a && a.id === b?.id
    const left = snapshot(a), right = snapshot(b)
    const out = {
      projectChanged:before.project?.id !== after.project?.id || before.project?.path !== after.project?.path,
      sequenceChanged:a?.id !== b?.id,
      duration:pair(number(a?.end),number(b?.end)),
      markers:pair(a ? list(a.markers).length : null,b ? list(b.markers).length : null),
      clips:compareClips(left,right,same)
    }
    if (Array.isArray(before.items) && Array.isArray(after.items) && before.items.length !== after.items.length) {
      out.items = pair(before.items.length,after.items.length)
    }
    if (same) {
      for (const key of ['playhead','inPoint','outPoint']) {
        if (number(a[key]) !== number(b[key])) out[key] = pair(number(a[key]),number(b[key]))
      }
      for (const [key,track] of right.muted) {
        const old = left.muted.get(key)
        if (!old || old.muted === track.muted) continue
        const mute = out.mute ??= {count:0,details:[]}
        mute.count++
        append(mute,{kind:track.kind,track:track.track,before:old.muted,after:track.muted})
      }
    }
    receipts(out,operations,edits)
    // All serialized strings are ASCII identifiers or fixed labels. Keep
    // counts intact if long identifiers and several sections coincide.
    const sections = [out.clips,out.effects,out.captions,out.mute].filter(s => s?.details)
    while (JSON.stringify(out).length > 4096) {
      const largest = sections.sort((a,b) => b.details.length-a.details.length)[0]
      if (!largest?.details.length) return {available:false}
      largest.details.pop()
      largest.truncated = true
    }
    return out
  } catch {
    // An optional receipt must never turn a completed edit into a failed job.
    return {available:false}
  }
}
