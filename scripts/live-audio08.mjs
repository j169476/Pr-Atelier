import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { studioMedia } from './studio-media.mjs'

const near = (actual, expected, tolerance, label) => assert.ok(Number.isFinite(actual) &&
  Math.abs(actual - expected) <= tolerance, label + ' expected ' + expected + ' ± ' + tolerance + ', got ' + actual)
const round = n => Math.round(n * 10000) / 10000
const db = (value, base) => round(20 * Math.log10(value / base))
const audio = (active, index) => active.tracks.find(t => t.kind === 'audio' && t.index === index)

// The caller owns the demo project, MCP session and unique output prefix.
export async function liveAudio({ ok, run, read, render, file, local }) {
  const speech = file('audio-dialogue.mp4'), bed = file('audio-bed.mp4')
  studioMedia(local(speech), '0.8')
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-n', '-i', local(speech),
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=16',
    '-map', '0:v:0', '-map', '1:a:0', '-t', '16', '-c:v', 'copy', '-c:a', 'aac', '-ac', '2',
    '-b:a', '192k', local(bed)], { windowsHide: true, timeout: 30000 })

  const meter = async (name, start, end) => {
    const q = await ok('pr_quality', start === undefined ? { file: name } : { file: name, start, end })
    assert.ok(q.audio && Number.isFinite(q.loudness.integratedLUFS) && Number.isFinite(q.loudness.truePeakDbTP))
    return { file: name, ...q.loudness }
  }
  const volume = async clipId => {
    const fx = await ok('pr_effects', { clipId })
    const c = fx.components.find(c => c.matchName === 'Internal Volume Stereo')
    assert.ok(c && c.params[1].value > 0, 'Expected the native stereo Volume component')
    return { component: c.index, ...c.params[1] }
  }
  await run({ op: 'import', files: [speech, bed] })
  const items = (await ok('pr_inspect', { section: 'items', limit: 1000 })).items
  const id = name => {
    const found = items.filter(i => i.name === path.basename(name) && i.kind === 'media')
    assert.equal(found.length, 1, 'Expected one imported ' + name)
    return found[0].id
  }
  const name = 'Audio 08 ' + Date.now()
  await run({ op: 'sequence', name, itemIds: [id(speech)] })
  const { active } = await read()
  assert.equal(active.name, name)
  near(active.end, 16, 0.01, 'Audio sequence length')
  const voice = audio(active, 0).clips[0]
  assert.equal(voice.itemId, id(speech))

  // Start below unity to catch an implementation that applies absolute gain twice.
  const initial = await volume(voice.id)
  await run({ op: 'select', clipIds: [voice.id] })
  await run({ op: 'audioLevel', deltaDb: -6 })
  const quiet = await volume(voice.id)
  near(db(quiet.value, initial.value), -6, 0.02, 'Manual level')
  const before = await meter(await render('audio-before'))
  const targetLufs = -21, peakDb = -1
  const normalized = await run({ op: 'normalizeAudio', clipId: voice.id, targetLufs, peakDb })
  const a = normalized.analysis
  const actual = await volume(voice.id)
  const nativeDeltaDb = db(actual.value, quiet.value)
  near(a.currentDb, -6, 0.03, 'Starting clip level')
  near(nativeDeltaDb, a.deltaDb, 0.03, 'Native normalization gain')
  assert.ok(nativeDeltaDb > 3 && !actual.animated)
  const after = await meter(await render('audio-normalized'))
  const renderedDeltaLU = round(after.integratedLUFS - before.integratedLUFS)
  near(after.integratedLUFS, targetLufs, 0.6, 'Rendered loudness')
  near(renderedDeltaLU, nativeDeltaDb, 0.6, 'Rendered normalization gain')
  assert.ok(after.truePeakDbTP <= peakDb + 0.4, 'Unexpected peak after AAC export')

  await run({ op: 'insert', itemId: id(bed), videoTrack: 1, audioTrack: 1, at: 0 })
  await run({ op: 'mute', kind: 'video', track: 1, muted: true })
  const mixed = (await read()).active
  assert.equal(mixed.id, active.id)
  near(mixed.end, 16, 0.01, 'Overlaid sequence length')
  const music = audio(mixed, 1).clips[0]
  assert.equal(music.itemId, id(bed))
  const baseline = await volume(music.id)
  const ducked = await run({ op: 'autoDuck', clipId: music.id, dialogueTrack: 0, deltaDb: -12, rampSeconds: 0.2 })
  const spans = ducked.analysis.spans
  assert.equal(spans.length, 3, 'Expected three distinct takes')
  const envelope = await volume(music.id)
  assert.ok(envelope.animated && !envelope.truncated)
  const keys = envelope.keys.map(k => ({ at: k.at, deltaDb: db(k.value, baseline.value) }))
  for (const span of spans) {
    for (const at of [span.start, span.end]) {
      const key = keys.find(k => Math.abs(k.at - at) < 0.001)
      near(key?.deltaDb, -12, 0.03, 'Native duck key at ' + at)
    }
  }
  near(keys.at(-1).deltaDb, 0, 0.03, 'Native recovery')

  // Isolate the constant tone in the export. Use fixed listening windows
  // independent of the detector's timestamps to catch shifted envelopes.
  let isolated
  await run({ op: 'mute', kind: 'audio', track: 0, muted: true })
  try {
    isolated = await render('audio-duck')
  } finally {
    assert.equal((await read()).active.id, active.id, 'Sequence switched during the isolated export')
    await run({ op: 'mute', kind: 'audio', track: 0, muted: false })
  }
  assert.equal(audio((await read()).active, 0).muted, false)
  const mix=await meter(await render('audio-mix'))
  const reference = await meter(bed)
  const windows = []
  for (const [speechAt, pauseAt] of [[2.1, 4.6], [7.1, 9.6], [11.2, 15.1]]) {
    const low = await meter(isolated, speechAt, speechAt + 0.6)
    const high = await meter(isolated, pauseAt, pauseAt + 0.6)
    const deltaLU = round(low.integratedLUFS - high.integratedLUFS)
    near(deltaLU, -12, 0.6, 'Rendered attenuation at ' + speechAt)
    near(high.integratedLUFS, reference.integratedLUFS, 0.6, 'Rendered recovery at ' + pauseAt)
    windows.push({ speechAt, pauseAt, lowLUFS: low.integratedLUFS, highLUFS: high.integratedLUFS, deltaLU })
  }
  return { sequence: name, sequenceId: active.id, speech, bed, mix,
    normalization: { jobId: normalized.jobId, analysis: a, nativeDeltaDb, before, after, renderedDeltaLU },
    ducking: { jobId: ducked.jobId, analysis: ducked.analysis, keys, isolated, reference, windows } }
}
