import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { locate } from './effects.mjs'
import { ensure, fault } from './errors.mjs'
import { measurements } from './quality.mjs'
import { fingerprint } from './workspace.mjs'

const run = promisify(execFile)
const round = n => Math.round(n * 1e6) / 1e6
const between = (n, min, max) => Number.isFinite(n) && n >= min && n <= max

function checkClip(clip) {
  ensure(clip.speed === 1 && !clip.reversed && !clip.disabled, 'CLIP', 'Use an enabled, normal-speed forward audio clip.')
  ensure([clip.start, clip.end, clip.sourceIn, clip.sourceOut].every(Number.isFinite) &&
    clip.start >= 0 && clip.sourceIn >= 0 && clip.end > clip.start && clip.sourceOut > clip.sourceIn &&
    Math.abs(clip.sourceOut - clip.sourceIn - (clip.end - clip.start)) < 0.05,
    'RANGE', 'Expected matching source and sequence durations.')
}

// Restrict the decoder before the filter so neither handles nor other
// streams contribute to loudness or the speech detector.
async function scan(input, start, duration, filter, signal) {
  let result
  try {
    result = await run('ffmpeg', ['-hide_banner', '-nostdin', '-nostats', '-xerror', '-progress', 'pipe:1',
      '-protocol_whitelist', 'file,pipe', '-ss', start.toFixed(6), '-t', duration.toFixed(6), '-i', input,
      '-map', '0:a:0', '-af', 'asetpts=N/SR/TB,' + filter, '-f', 'null', '-'],
    { windowsHide: true, signal, timeout: 180000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' })
  } catch {
    signal?.throwIfAborted()
    throw fault('MEDIA', 'FFmpeg could not analyze the source audio. Check the media, decoder and selected stream.')
  }
  const decoded = Number([...result.stdout.matchAll(/^out_time_us=(\d+)/gm)].at(-1)?.[1]) / 1e6
  ensure(decoded > 0 && decoded + 0.05 >= duration, 'MEDIA', 'Source audio ends before the selected clip range.')
  return result.stderr
}

function normalize(clip, log, currentDb, targetLufs, peakDb) {
  // Only use loudnorm's input metering. The actual edit is a static gain.
  const inputs = [...log.matchAll(/"input_i"\s*:\s*"([^"]+)"\s*,\s*"input_tp"\s*:\s*"([^"]+)"/g)].at(-1)
  const integratedLUFS = Number(inputs?.[1]), truePeakDbTP = Number(inputs?.[2])
  ensure(Number.isFinite(integratedLUFS) && Number.isFinite(truePeakDbTP),
    'AUDIO', 'No measurable loudness. Check for silence or an audio range shorter than 400 ms.')
  const requested = targetLufs - integratedLUFS
  const ceiling = peakDb - truePeakDbTP
  const finalDb = round(Math.min(requested, ceiling, 15))
  // At +15 dB rounding the relative change up can put the native value
  // just over 1.0, which the Volume guard correctly rejects.
  const deltaDb = Math.floor((finalDb - currentDb) * 1e6) / 1e6
  const limitedBy = requested <= Math.min(ceiling, 15) ? null : ceiling <= 15 ? 'peak' : 'native'
  return { level: { deltaDb }, analysis: { sourceIn: clip.sourceIn, sourceOut: clip.sourceOut,
    integratedLUFS, truePeakDbTP, currentDb, targetLufs, peakDb, deltaDb, finalDb, limitedBy,
    method: 'First source audio stream and static clip Volume. Other effects and mixing are excluded.',
    estimatedLUFS: round(integratedLUFS + finalDb), estimatedTruePeakDbTP: round(truePeakDbTP + finalDb) } }
}

export async function autoAudio({ state, op, mediaPath, signal, currentDb }) {
  signal?.throwIfAborted()
  ensure(state.active, 'NO_SEQUENCE', 'Activate a sequence first.')
  const { clip, track } = locate(state.active, op.clipId)
  ensure(track.kind === 'audio', 'TRACK', 'Choose an audio clip.')
  checkClip(clip)
  const sources = new Map()
  async function analyze(id, from, length, filter) {
    signal?.throwIfAborted()
    const input = await mediaPath(id)
    ensure(typeof input === 'string' && path.isAbsolute(input) && !/^[\\/]{2}/.test(input) &&
      fs.statSync(input, { throwIfNoEntry: false })?.isFile(), 'MEDIA', 'Expected a local audio source file.')
    if (!sources.has(input)) sources.set(input, fingerprint(input))
    return scan(input, from, length, filter, signal)
  }
  function finish(result) {
    signal?.throwIfAborted()
    for (const [file, stamp] of sources) ensure(fingerprint(file) === stamp, 'STALE', 'Audio source changed during analysis.')
    return { ...result, sources: [...sources.keys()] }
  }

  if (op.op === 'normalizeAudio') {
    const { targetLufs = -16, peakDb = -1 } = op
    ensure(Number.isFinite(currentDb) && between(targetLufs, -40, -5) && between(peakDb, -12, 0),
      'RANGE', 'Check the current volume, target loudness and true peak ceiling.')
    const log = await analyze(clip.id, clip.sourceIn, clip.sourceOut - clip.sourceIn, 'loudnorm=print_format=json')
    return finish(normalize(clip, log, currentDb, targetLufs, peakDb))
  }

  ensure(op.op === 'autoDuck', 'INVALID_ARGUMENT', 'Expected normalizeAudio or autoDuck.')
  const { dialogueTrack = 0, deltaDb = -12, rampSeconds = 0.2, thresholdDb = -38, minSilence = 0.35 } = op
  ensure(Number.isInteger(dialogueTrack) && between(dialogueTrack, 0, 255) && between(deltaDb, -60, -0.1) &&
    between(rampSeconds, 0.01, 5) && between(thresholdDb, -80, -10) && between(minSilence, 0.1, 10),
    'RANGE', 'Invalid dialogue track, attenuation, ramp, threshold or silence duration.')
  const dialogue = state.active.tracks.find(t => t.kind === 'audio' && t.index === dialogueTrack)
  ensure(dialogue && dialogue !== track && !dialogue.muted, 'TRACK', 'Choose a separate unmuted dialogue track.')
  const clips = [], active = []
  for (const c of dialogue.clips) {
    const start = Math.max(clip.start, c.start), end = Math.min(clip.end, c.end)
    if (c.disabled || start >= end) continue
    checkClip(c)
    const from = c.sourceIn + (start - c.start)
    const length = Math.min(end - start, c.sourceOut - from)
    ensure(length > 0, 'RANGE', 'Empty source overlap on the dialogue track.')
    // Also detect wholly silent overlaps shorter than minSilence.
    const quiet = Math.min(minSilence, length * 0.9)
    const log = await analyze(c.id, from, length, 'silencedetect=n=' + thresholdDb + 'dB:d=' + quiet.toFixed(6))
    const silence = measurements(log, start, start + length, true)
    ensure(!silence.truncated, 'SIZE', 'Too many detected pauses. Analyze a shorter music clip.')
    clips.push({ clipId: c.id, sourceIn: round(from), sourceOut: round(from + length), start, end })
    let at = start
    for (const gap of [...silence.intervals, { start: start + length }]) {
      // Ignore isolated clicks and leave space for consonants and soft tails.
      if (gap.start - at >= 0.03) active.push({
        start: Math.max(clip.start, round(at - 0.06)), end: Math.min(clip.end, round(gap.start + 0.1)) })
      at = gap.end
    }
  }
  const spans = []
  for (const s of active.sort((a, b) => a.start - b.start)) {
    const last = spans.at(-1)
    if (last && s.start - last.end <= 2 * rampSeconds + 1e-6) last.end = Math.max(last.end, s.end)
    else spans.push(s)
  }
  ensure(spans.length, 'AUDIO', 'No audible dialogue overlaps this clip. Check the track and threshold.')
  return finish({ level: { duck: { spans, deltaDb, rampSeconds } },
    analysis: { dialogueTrack, clips, spans, thresholdDb, minSilence, deltaDb, rampSeconds,
      method: 'Source audio activity on the first audio stream, before Premiere effects and mixing.' } })
}
