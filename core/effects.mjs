import { ensure } from './errors.mjs'

const operations = new Set(['keyframes', 'setParam', 'addEffect'])
const frameSeconds = active => Number(active.ticksPerFrame) / 254016000000
const near = (a, b) => Math.abs(a - b) < 0.000001
const same = (a, b) => Array.isArray(a) ? Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]))
  : typeof a === 'number' ? typeof b === 'number' && Math.abs(a - b) <= 0.0001 * Math.max(1, Math.abs(a)) : a === b

export function locate(active, clipId) {
  const matches = active.tracks.flatMap(track => track.clips.filter(c => c.id === clipId).map(clip => ({ track, clip })))
  ensure(matches.length === 1, 'CLIP', 'Unknown or ambiguous clip ID.')
  return matches[0]
}

export function resolveNative(active, op) {
  const { track, clip } = locate(active, op.clipId)
  if (op.op === 'addEffect') ensure(track.kind === 'video', 'TRACK', 'addEffect needs a video clip.')
  if (op.op === 'transition') {
    const dt = frameSeconds(active)
    const duration = dt * op.frames
    const boundary = op.edge === 'start' ? clip.start : clip.end
    const previous = op.edge === 'cut' ? duration / 2 : (op.edge === 'end' ? duration : 0)
    const start = boundary - previous
    const end = start + duration
    if (op.edge === 'cut') {
      const next = track.clips.find(c => near(c.start, boundary))
      ensure(next && next.end >= end - dt / 2, 'RANGE', 'A centered transition needs a touching next clip with enough frames.')
      if (track.kind === 'audio') {
        ensure(next.sourceIn >= duration / 2 - 1e-6, 'HANDLES',
          'Audio lacks pre-roll for a centered mix. Use separate end and start fades or choose clips with handles.')
      }
    }
    ensure(start >= clip.start - 1e-6 && (op.edge === 'cut' || end <= clip.end + 1e-6),
      'RANGE', 'Transition exceeds the clip duration.')
    ensure(!track.transitions.some(t => t.start < end - 1e-6 && t.end > start + 1e-6), 'CONFLICT', 'Transition overlaps an existing transition.')
    return { ...op, track: track.index, kind: track.kind, start, end }
  }
  return { ...op, track: track.index, kind: track.kind }
}

function checkValue(current, value) {
  const compatible = Array.isArray(current) ? Array.isArray(value) && value.length === 2 :
    ['boolean','number'].includes(typeof current) && typeof current === typeof value
  ensure(compatible, 'VALUE', 'Value must match the type reported by pr_effects (number, Boolean or coordinate pair).')
}

export function validateStream(op, effects, clip) {
  const stream = effects.components[op.component]?.params[op.param]
  ensure(stream && !stream.unsupported && !stream.truncated && stream.value !== null,
    'PARAM', 'Missing or unsupported parameter. Inspect the effects again.')
  if (op.op === 'setParam') {
    checkValue(stream.value, op.value)
    ensure(!stream.keys.length || op.clearAnimation, 'ANIMATED', 'Use keyframes or explicitly set clearAnimation to discard keys.')
    return
  }
  ensure(stream.keyframable && clip.speed === 1 && !clip.reversed, 'ANIMATION', 'Keyframes require an animatable property on a normal-speed forward clip.')
  let previous = -1
  for (const key of op.keys) {
    ensure(key.at > previous + 1e-6 && key.at <= clip.end - clip.start + 1e-7, 'RANGE', 'Use increasing key times in seconds from clip start.')
    previous = key.at
    if (op.mode === 'remove') {
      ensure(key.value === undefined && !key.interpolation && stream.keys.some(k => near(k.at, key.at)),
        'KEY', 'Remove only existing key times, without values or interpolation.')
    } else checkValue(stream.value, key.value)
  }
}

export async function guardEdits(host, operationsList, state, revision, signal) {
  const special = operationsList.find(op => op.op === 'addEffect' || op.op === 'transition')
  if (special) {
    const kind = special.op === 'addEffect' ? 'videoEffect' : special.kind + 'Transition'
    const { names } = await host({ action: 'catalog', kind }, signal)
    ensure(names.includes(special.name), 'CATALOG', 'Use an exact localized name from pr_catalog.')
  }
  const changes = operationsList.filter(op => operations.has(op.op))
  if (!changes.length) return {}
  const clipId = changes[0].clipId
  ensure(operationsList.every(op => (operations.has(op.op) && op.clipId === clipId) || op.op === 'save'),
    'CONFLICT', 'Use a single target clip per effects batch, optionally followed by save.')
  const { clip } = locate(state.active, clipId)
  const { effectRevision, effects } = await host({ action: 'effects', revision, clipId }, signal)
  const touched = new Set()
  for (const op of changes) {
    if (op.op === 'addEffect') continue
    ensure(op.effectRevision === effectRevision, 'STALE', 'Clip effects changed. Refresh pr_effects.')
    const key = op.component + '/' + op.param
    ensure(!touched.has(key), 'CONFLICT', 'Specify each parameter once per batch.')
    touched.add(key)
    validateStream(op, effects, clip)
  }
  return { effectClipId: clipId, effectRevision }
}

export function confirmEdit(before, result, op) {
  if (op.op === 'transition') {
    const { track } = locate(result.state.active, op.clipId)
    const old = locate(before.active, op.clipId).track
    const transitions = track.transitions.filter(t => !old.transitions.some(p => p.name === t.name && near(t.start, p.start) && near(t.end, p.end)))
    const added = transitions[0]
    const tolerance = frameSeconds(before.active) * 0.501
    ensure(track.transitions.length === old.transitions.length + 1 && transitions.length === 1 &&
      added.name === op.name && Math.abs(added.start - op.start) <= tolerance && Math.abs(added.end - op.end) <= tolerance,
      'UNCONFIRMED', 'Transition differs from plan. Inspect the track before continuing: ' + JSON.stringify(transitions))
    return { op: op.op, clipId: op.clipId, ...added }
  }
  if (!operations.has(op.op)) return
  const components = result.effects?.components
  if (op.op === 'addEffect') {
    const n = locate(before.active, op.clipId).clip.componentCount
    ensure(components?.length === n + 1 && components.at(-1)?.name === op.name,
      'UNCONFIRMED', 'Expected one additional named effect. Inspect with pr_effects.')
    const added = components.at(-1)
    return { op: op.op, clipId: op.clipId, component: added.index, name: added.name, matchName: added.matchName }
  }
  const stream = components?.[op.component]?.params[op.param]
  ensure(stream && !stream.truncated, 'UNCONFIRMED', 'Missing effect parameter after editing.')
  if (op.op === 'setParam') {
    ensure(!stream.animated && same(op.value, stream.value), 'UNCONFIRMED', 'Premiere returned a different parameter value: ' + JSON.stringify(stream.value))
  } else {
    for (const key of op.keys) {
      const point = stream.keys.find(k => near(k.at, key.at))
      ensure(op.mode === 'remove' ? !point : point && same(key.value, point.value), 'UNCONFIRMED', 'Unexpected keyframe at clip second ' + key.at)
    }
  }
  return { op: op.op, component: op.component, param: op.param, name: stream.name, value: stream.value, keyCount: stream.keys.length }
}
