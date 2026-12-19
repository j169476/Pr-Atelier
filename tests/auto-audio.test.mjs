import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { autoAudio } from '../core/auto-audio.mjs'
import { duckEnvelope, expandFinishing } from '../core/finishing.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-auto-audio-'))
const wav = path.join(dir, '音乐 对白.wav')
before(() => {
  // Loud handle, silence, -20 dB tone, silence, -14 dB tone and a quiet tail.
  const amplitude = '0.8*lt(t\\,1)+0.1*between(t\\,2\\,4)+0.2*between(t\\,5\\,6)+0.01*gte(t\\,6)'
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=sin(2*PI*1000*t)*(' + amplitude + '):s=48000:d=8', '-af', 'pan=stereo|c0=c0|c1=c0', '-n', wav],
  { windowsHide: true, timeout: 30000 })
})
after(() => fs.rmSync(dir, { recursive: true, force: true }))

const item = (id, start, end, sourceIn) =>
  ({ id, start, end, sourceIn, sourceOut: sourceIn + (end - start), speed: 1, reversed: false })
const music = item('music', 10, 17, 1)
const dialogue = [item('a', 9, 13, 0), item('b', 14, 18, 4)]
const setup = (target = music, clips = dialogue) => ({ active: { tracks: [
  { kind: 'audio', index: 0, clips },
  { kind: 'audio', index: 1, clips: [target] }
] } })
const near = (a, b, delta = 0.002) => assert.ok(Math.abs(a - b) < delta, a + ' should be near ' + b)
const normalize = (start, currentDb, settings = {}) => autoAudio({
  state: setup(item('music', 10, 12, start)), op: { op: 'normalizeAudio', clipId: 'music', ...settings },
  mediaPath: async id => { assert.equal(id, 'music'); return wav }, currentDb
})
const duck = (state, settings = {}, options = {}) => autoAudio({
  state, op: { op: 'autoDuck', clipId: 'music', ...settings }, mediaPath: async () => wav, ...options
})

test('normalization ignores source handles and compensates the current static level exactly once', async () => {
  const { level, analysis: a, sources } = await normalize(2, -6)
  assert.deepEqual(sources, [wav])
  assert.equal(a.limitedBy, null)
  near(a.truePeakDbTP, -20, 0.1)
  near(a.integratedLUFS, -20, 0.25)
  near(a.estimatedLUFS, -16)
  near(level.deltaDb, -16 - a.integratedLUFS + 6)
  const second = await normalize(2, a.finalDb)
  near(second.level.deltaDb, 0)
})

test('normalization respects true peak and the absolute native +15 dB ceiling', async () => {
  const peak = await normalize(2, 12, { targetLufs: -5, peakDb: -12 })
  assert.equal(peak.analysis.limitedBy, 'peak')
  near(peak.analysis.estimatedTruePeakDbTP, -12)
  assert.ok(peak.level.deltaDb < 0)
  const capped = await normalize(6, -9)
  assert.equal(capped.analysis.limitedBy, 'native')
  near(capped.analysis.finalDb, 15)
  near(capped.level.deltaDb, 24)
  const param = { index: 1, name: 'Level', animated: false, keys: [], value: 10 ** (-24 / 20) }
  const component = { index: 0, matchName: 'Internal Volume Stereo', params: [{ value: false }, param] }
  const [native] = expandFinishing({ op: 'audioLevel', clipId: 'music', component: 0, ...capped.level },
    { clip: music, track: { kind: 'audio' } }, { effects: { components: [component] } })
  near(native.value, 1)
  const base = 0.15
  const relative = await normalize(6, 15 + 20 * Math.log10(base))
  const fullScale = base * 10 ** (relative.level.deltaDb / 20)
  assert.ok(fullScale <= 1 && fullScale > 0.99999)
})

test('ducking scans overlapping source windows and maps detected activity to sequence seconds', async () => {
  const clips = [...dialogue, { ...item('disabled', 13, 14, 0), disabled: true }, item('elsewhere', 1, 2, 0)]
  const read = []
  const { level, sources, analysis } = await duck(setup(music, clips), {}, {
    mediaPath: async id => { read.push(id); return wav }
  })
  assert.deepEqual(read, ['a', 'b'])
  assert.deepEqual(sources, [wav])
  assert.deepEqual(analysis.clips.map(c => [c.sourceIn, c.sourceOut]), [[1, 4], [4, 7]])
  const d = level.duck
  assert.equal(d.deltaDb, -12)
  assert.equal(d.rampSeconds, 0.2)
  assert.equal(d.spans.length, 2)
  near(d.spans[0].start, 10.94)
  near(d.spans[0].end, 13.1)
  near(d.spans[1].start, 14.94)
  near(d.spans[1].end, 16.1)
  const keys = duckEnvelope(music, d)
  near(keys[1].at, 0.74)
  assert.equal(keys[2].deltaDb, -12)
  assert.equal(keys.at(-1).deltaDb, 0)
})

test('ducking clips to the music edges, merges overlapping ramps and honors threshold', async () => {
  const short = item('music', 10, 12, 1)
  const clips = [item('a', 9, 10.9, 2), item('b', 11.1, 13, 2)]
  const { level } = await duck(setup(short, clips), { deltaDb: -7, rampSeconds: 0.3 })
  assert.deepEqual(level.duck, { spans: [{ start: 10, end: 12 }], deltaDb: -7, rampSeconds: 0.3 })
  await assert.rejects(duck(setup(short, clips), { thresholdDb: -10 }), { code: 'AUDIO' })
  await assert.rejects(duck(setup(short, [item('silence', 10, 10.15, 1)])), { code: 'AUDIO' })
})

test('a changed source invalidates analysis across multiple dialogue clips', async () => {
  const first = path.join(dir, 'earlier.wav')
  fs.copyFileSync(wav, first)
  await assert.rejects(duck(setup(), {}, { mediaPath: async id => {
    if (id === 'a') return first
    fs.appendFileSync(first, Buffer.alloc(2))
    return wav
  } }), { code: 'STALE' })
})

test('missing audio, unsupported clips, invalid targets and cancellation stop analysis', async () => {
  const silent = setup(item('music', 10, 11, 1))
  await assert.rejects(autoAudio({ state: silent, op: { op: 'normalizeAudio', clipId: 'music' },
    currentDb: 0, mediaPath: async () => wav }), { code: 'AUDIO' })
  await assert.rejects(normalize(7, 0), { code: 'MEDIA' })
  await assert.rejects(normalize(2, NaN), { code: 'RANGE' })
  await assert.rejects(normalize(2, 0, { peakDb: 1 }), { code: 'RANGE' })
  await assert.rejects(duck(setup(), { dialogueTrack: 1 }), { code: 'TRACK' })
  const muted = setup()
  muted.active.tracks[0].muted = true
  await assert.rejects(duck(muted), { code: 'TRACK' })
  await assert.rejects(duck(setup({ ...music, speed: 2 })), { code: 'CLIP' })
  await assert.rejects(duck(setup(music, [{ ...dialogue[0], reversed: true }])), { code: 'CLIP' })
  await assert.rejects(duck(setup(), {}, { mediaPath: async () => 'audio.wav' }), { code: 'MEDIA' })
  await assert.rejects(duck(setup(), {}, { signal: AbortSignal.abort() }), { name: 'AbortError' })
})
