import { ensure, fault } from './errors.mjs'

const TPS = 254016000000
const keyTag = /^\[PrAtelier:([^\]]+)\]/
const tolerance = 1e-5 // Fractions of a frame, including roundoff from the JSX seconds clock.

// Premiere sorts its marker list by time. Identify an item by its persistent key
// and verify the full marker on the same frame, regardless of list order.
function compare(active, rows) {
  const dt = Number(active.ticksPerFrame) / TPS
  const keys = new Map(), frames = new Map()
  const add = (map, key, m) => map.set(key, map.has(key) ? null : m)
  for (const m of active.markers) {
    const tag = keyTag.exec(m.comments)
    if (tag) add(keys, tag[1], m)
    add(frames, Math.floor(m.at / dt + tolerance), m)
  }
  const present = [], missing = [], conflicts = []
  const near = (a, b) => Number.isFinite(a) && Math.abs(a - b) < dt * tolerance
  for (const { key, frame, marker } of rows) {
    const m = keys.get(key)
    if (!keys.has(key) && !frames.has(frame)) missing.push(key)
    else if (m && frames.get(frame) === m && m.name === marker.name && m.comments === marker.comments &&
      near(m.at, marker.at) && near(m.end, marker.end ?? marker.at)) present.push(key)
    else conflicts.push(key)
  }
  return { present, missing, conflicts }
}

export function prepareMarkers(op, active) {
  const ticks = Number(active.ticksPerFrame)
  ensure(Number.isSafeInteger(ticks) && ticks > 0 && Number.isFinite(active.end), 'TIME', 'Invalid sequence clock.')
  const length = active.end * TPS / ticks
  const keys = new Set(), frames = new Set()
  const rows = op.items.map(({ key, frame, name, endFrame, comments }, index) => {
    ensure(key.trim() === key && !key.includes('[') && !key.includes(']') && name.trim(), 'INVALID_ARGUMENT',
      'Use a nonblank name and a trimmed key without brackets.', { index })
    ensure(!keys.has(key) && !frames.has(frame), 'CONFLICT', 'Duplicate marker key or start frame.', { index, key, frame })
    keys.add(key)
    frames.add(frame)
    ensure(frame < length - tolerance && (endFrame === undefined || (endFrame > frame && endFrame <= length + tolerance)),
      'RANGE', 'Use a start inside the sequence and an exclusive end no later than the sequence end.', { index, key, frame })
    const marker = { op:'marker', at:frame * ticks / TPS, name,
      comments:'[PrAtelier:' + key + ']' + (comments ? ' ' + comments : '') }
    if (endFrame !== undefined) marker.end = endFrame * ticks / TPS
    return { key, frame, marker }
  })
  const { present, missing, conflicts } = compare(active, rows)
  ensure(!conflicts.length, 'CONFLICT', 'A marker key changed or its start frame is occupied. Inspect before editing.',
    { conflicts })
  return { op:'markers', rows, preview:{ count:rows.length, create:missing, skipped:present } }
}

function sameTarget(before, after) {
  return !!after?.active && before.project.id === after.project?.id && before.project.path === after.project.path &&
    before.active.id === after.active.id && before.active.ticksPerFrame === after.active.ticksPerFrame &&
    after.sequences.some(s => s.id === after.active.id)
}

// One public operation uses bounded, revision-checked native batches. Never
// resend a failed batch. A fresh plan can skip keys already present on disk or in memory.
export async function applyMarkers(dispatch, state, revision, { rows, preview }, maxOperations, signal) {
  const todo = new Set(preview.create)
  const pending = rows.filter(r => todo.has(r.key))
  let result = { state, revision }
  const verified = new Set(preview.skipped)
  for (let i = 0; i < pending.length; i += maxOperations) {
    const batch = pending.slice(i, i + maxOperations)
    const operations = batch.map(r => r.marker)
    try {
      const next = await dispatch({ action:'execute', revision:result.revision, operations }, signal)
      ensure(next.completed === operations.length && next.revision && sameTarget(state, next.state),
        'UNCONFIRMED', 'Marker batch or active sequence changed.')
      const observed = compare(next.state.active, rows)
      const expected = new Set([...verified, ...batch.map(r => r.key)])
      ensure(!observed.conflicts.length && observed.present.length === expected.size &&
        observed.present.every(key => expected.has(key)) &&
        next.state.active.markers.length === result.state.active.markers.length + batch.length,
        'UNCONFIRMED', 'Marker readback differed from the plan.')
      for (const row of batch) verified.add(row.key)
      result = next
    } catch (err) {
      const detail = { retrySafe:false, cause:err.code, verifiedBeforeBatch:[...verified], batch:batch.map(r => r.key) }
      if (!signal?.aborted) {
        try {
          const current = await dispatch({ action:'inspect' }, signal)
          if (sameTarget(state, current.state)) Object.assign(detail, compare(current.state.active, rows), { revision:current.revision })
        } catch { /* The last verified batch remains known even if Premiere is unavailable. */ }
      }
      throw Object.assign(fault('UNCONFIRMED',
        'Some markers may have been written. Inspect the sequence and re-plan with the same keys. Do not replay the batch.'), { detail })
    }
  }
  const edit = { op:'markers', count:rows.length, added:preview.create, skipped:preview.skipped, verified:verified.size }
  return { result:{ ...result, completed:1 }, edit }
}
