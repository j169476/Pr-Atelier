import fs from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { ensure } from './errors.mjs'
import { readText } from './formatted-text.mjs'

// Read-only diagnostic for saved Pr 24.x projects. Follow references from the
// selected sequence, never count captions across unrelated open sequences.
const TPS = 254016000000
export function bodies(xml, tag) {
  const map = new Map()
  const re = new RegExp('<' + tag + ' ObjectU?ID="([a-fA-F0-9-]+)"[^>]*>([\\s\\S]*?)</' + tag + '>', 'g')
  for (const [, id, body] of xml.matchAll(re)) map.set(id, body)
  return map
}

function textEvidence(xml, blocks, item, expected) {
  const refs = [...item.matchAll(/<BlockVectorItem [^>]*ObjectRef="(\d+)"/g)]
  if (refs.length !== 1) return null
  const block = blocks.get(refs[0][1])
  const hash = block?.match(/<FormattedTextData [^>]*BinaryHash="([a-fA-F0-9-]+)"/)?.[1]
  if (!hash || !xml.has(hash)) return null
  const data = Buffer.from(xml.get(hash), 'base64')
  // A changed item can still contain an unreferenced earlier string.
  if (data.length >= 12 && data.readUInt32LE(8) === 0x11223344) {
    try { return readText(data).text.replace(/\r\n?/g, '\n') === expected } catch { return null }
  }
  return ['\n','\r','\r\n'].some(separator => {
    const bytes = Buffer.from(expected.replace(/\n/g, separator))
    const pos = data.indexOf(bytes)
    return pos >= 4 && data.readUInt32LE(pos - 4) === bytes.length
  })
}

export function compareSaved(xml, sequenceId, index, cues, offset) {
  const seq = bodies(xml, 'Sequence').get(sequenceId)
  ensure(seq, 'UNSAVED', 'Save the active sequence before comparing captions.')
  const groups = bodies(xml, 'DataTrackGroup')
  const group = [...seq.matchAll(/<Second ObjectRef="(\d+)"/g)].map(m => groups.get(m[1])).find(Boolean)
  const uid = group?.match(new RegExp('<Track Index="' + index + '" ObjectURef="([a-fA-F0-9-]+)"'))?.[1]
  const track = bodies(xml, 'CaptionDataClipTrack').get(uid)
  ensure(track, 'CAPTION_TRACK', 'No saved subtitle track at this zero-based index.')
  const frame = Number(group.match(/<FrameRate>(\d+)<\/FrameRate>/)?.[1]) / TPS
  ensure(frame > 0, 'CAPTION_TRACK', 'Unsupported data track frame rate.')
  const items = bodies(xml, 'CaptionDataClipTrackItem')
  const blocks = bodies(xml, 'Block')
  const blobs = new Map()
  for (const [, hash, data] of xml.matchAll(/<FormattedTextData [^>]*BinaryHash="([a-fA-F0-9-]+)">([A-Za-z0-9+/=\s]+)<\/FormattedTextData>/g)) {
    blobs.set(hash, data)
  }
  const entries = [...track.matchAll(/<TrackItem Index="\d+" ObjectRef="(\d+)"/g)]
  ensure(entries.length <= 500, 'SIZE', 'Too many saved captions for this diagnostic.')
  const observed = entries.map(([, id]) => {
    const item = items.get(id)
    const start = Number(item?.match(/<Start>(\d+)<\/Start>/)?.[1]) / TPS
    const end = Number(item?.match(/<End>(\d+)<\/End>/)?.[1]) / TPS
    ensure(Number.isFinite(start) && end > start, 'CAPTION_TRACK', 'Unsupported saved cue timing.')
    return { start, end, item }
  }).sort((a, b) => a.start - b.start)
  const delta = (observed, expected) => Math.round((observed - expected - offset) / frame * 1000) / 1000
  const positions = observed.map(({ start, end, item }, i) => {
    const cue = cues[i]
    return cue ? { start, end, startDeltaFrames: delta(start, cue.start), endDeltaFrames: delta(end, cue.end),
      textConfirmed: textEvidence(blobs, blocks, item, cue.text) } : { start, end }
  })
  return { source: 'savedProject', track: index, count: positions.length, positions,
    exact: positions.length === cues.length && positions.every(p => p.textConfirmed && p.startDeltaFrames === 0 && p.endDeltaFrames === 0) }
}

export function checkCaptions(ws, state, args, cues) {
  const file = state.project.path
  ensure(/^24\./.test(state.version) && /\.prproj$/i.test(file) && ws.contains(file), 'SCOPE', 'Use a saved Pr 24.x working copy inside the workspace.')
  ensure(fs.statSync(file).size < 32 * 1024 * 1024, 'SIZE', 'Saved project exceeds 32 MiB.')
  const xml = gunzipSync(fs.readFileSync(file), { maxOutputLength: 128 * 1024 * 1024 }).toString('utf8')
  return compareSaved(xml, state.active.id, args.savedTrack, cues, args.offset ?? 0)
}
