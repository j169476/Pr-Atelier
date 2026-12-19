import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { home, premiere } from './installation.mjs'
import { ensure, fault } from './errors.mjs'
import { ownSequence } from './plan.mjs'
import { mediaInfo } from './media.mjs'
import { encodeSrt } from './captions.mjs'
import { alignedWords, quietSpans, speechCleanup } from './speech-cuts.mjs'

const python = path.join(home, 'runtime/asr-env/Scripts/python.exe')
const worker = path.join(home, 'scripts/transcribe.py')
const model = path.join(home, 'runtime/models/faster-whisper-small')
const preset = path.join(premiere, 'MediaIO/systempresets/3F3F3F3F_57415645/Waveform Audio 48kHz 16-bit.epr')
const run = promisify(execFile)
export function speechStatus() {
  return { engine: 'faster-whisper-small', offline: true,
    installed: [python, worker, ...['config.json','model.bin','tokenizer.json','vocabulary.txt'].map(name => path.join(model, name))]
      .every(p => fs.statSync(p, { throwIfNoEntry: false })?.size > 0), sequencePreset: fs.existsSync(preset) }
}

export function speechCues(cues, start, end, frame) {
  const round = n => Math.round(n * 1000) / 1000
  const snap = n => round(frame ? Math.round(n / frame) * frame : n)
  let last = 0
  const result = cues.map(cue => {
    const a = Math.max(last, snap(start + cue.start))
    const b = Math.min(round(end), snap(start + cue.end))
    ensure(a < b, 'TIME', 'A speech fragment has no duration after rounding. Inspect a smaller range.')
    last = b
    return { start: a, end: b, text: cue.text.trim() }
  })
  if (result.length) encodeSrt(result)
  return result
}

export async function transcribe({ ws, host, preview, write }, args, signal) {
  const { file, revision, start = 0, language = 'auto', script = 'simplified' } = args
  ensure(!!file !== !!revision, 'INVALID_ARGUMENT', 'Supply a media file or an active sequence revision.')
  const timing = args.words || args.cleanup
  if (args.cleanup) ensure(args.start === undefined && args.end === undefined,
    'RANGE', 'Speech cleanup needs the complete source. Omit start and end.')
  else ensure(['minSilence','padding','thresholdDb','fillers','removePhrases','repeats','corrections'].every(k => args[k] === undefined),
    'INVALID_ARGUMENT', 'Enable cleanup to supply speech cut options.')
  const status = speechStatus()
  ensure(status.installed, 'ASR_SETUP', 'Install offline speech support with npm run setup:speech.')
  let input, duration, frame
  if (file) {
    input = ws.input(file)
    const media = await mediaInfo(ws, { file }, signal)
    ensure(media.streams?.some(s => s.codec_type === 'audio'), 'AUDIO', 'Media has no audio stream.')
    duration = Number(media.format.duration)
  } else {
    ensure(write && preview && status.sequencePreset, 'UNAVAILABLE', 'Sequence transcription requires --write --preview and Pr WAV preset.')
    const r = await host({ action: 'inspect' }, signal)
    ensure(revision === r.revision && ownSequence(r.state), 'STALE', 'Inspect the active sequence again.')
    ensure(ws.contains(r.state.project.path), 'SCOPE', 'Use a workspace copy.')
    duration = r.state.active.end
    frame = Number(r.state.active.ticksPerFrame) / 254016000000
    ensure(duration <= 3600, 'SIZE', 'Sequence mixdowns are limited to one hour. Use a media file for longer content.')
  }
  const end = args.end ?? duration
  ensure(start < end && end <= duration + 0.001 && end - start <= 600.001, 'RANGE', 'Select up to ten minutes within the media or sequence.')
  const tmp = fs.mkdtempSync(path.join(ws.root, '.speech-'))
  try {
    if (!file) {
      input = path.join(tmp, 'mix.wav')
      const r = await host({ action: 'execute', revision, operations: [{ op: 'exportMedia', preset, output: input, range: 'entire' }] }, signal)
      ensure(r.completed === 1 && r.revision === revision, 'UNCONFIRMED', 'Timeline changed during WAV export.')
    }
    const pcm = path.join(tmp, 'speech.wav')
    const options = { signal, timeout: 60000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', windowsHide: true }
    await run('ffmpeg', ['-nostdin','-v','error','-n','-protocol_whitelist','file,pipe','-ss',String(start),'-i',input,
      '-t',String(end - start),'-map','0:a:0','-af','apad','-ar','16000','-ac','1','-c:a','pcm_s16le',pcm], options)
    const { stdout } = await run(python, ['-I','-X','utf8',worker,model,pcm,language,script,timing ? '1' : '0'], { ...options, timeout: 480000 })
    const r = JSON.parse(stdout)
    const cues = speechCues(r.cues, start, end, frame)
    const words = timing ? alignedWords(r.cues, cues, start) : undefined
    const cleanup = args.cleanup ? speechCleanup(words, quietSpans(fs.readFileSync(pcm), args.thresholdDb), duration, args) : undefined
    return { source: file || 'sequence', revision, engine: status.engine, language: r.language,
      detectedProbability: language === 'auto' ? r.probability : undefined, start, end, duration, cues, words, cleanup,
      timeOrigin: file ? 'media start' : 'sequence start',
      review: cleanup ? 'Review the proposed cuts and keep ranges. Recognition may miss retakes or mark intentional repetitions. No timeline edits were made.'
        : 'Review text and timing before using captions. No track was added.' }
  } catch (e) {
    if (typeof e.code === 'string' && e.code !== 'ENOENT') throw e
    throw fault('ASR', 'Local audio decoding or transcription failed. ' + String(e.stderr || e.message).slice(-350))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 })
  }
}
