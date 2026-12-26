import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { ensure, fault } from './errors.mjs'
import { ownSequence } from './plan.mjs'

const run = promisify(execFile)
async function processFile(tool, args, signal) {
  try {
    const { stdout } = await run(tool, ['-v', 'error', '-protocol_whitelist', 'file,pipe', ...args],
      { encoding: 'buffer', maxBuffer: 5000000, windowsHide: true, timeout: 20000, signal })
    return stdout
  } catch (e) {
    throw fault('MEDIA', tool + ' failed. Check installation, codecs, file and timestamp. ' + (e.stderr || '').toString().slice(0, 220))
  }
}
export async function mediaInfo(ws, { file, directory }, signal) {
  ensure(!file || !directory, 'INVALID_ARGUMENT', 'Choose file or directory.')
  if (!file) return ws.list(directory)
  const bytes = await processFile('ffprobe', ['-show_entries',
    'format=duration,size,format_name:stream=index,codec_type,codec_name,width,height,avg_frame_rate,sample_rate,channels',
    '-of', 'json', ws.input(file)], signal)
  return { file, ...JSON.parse(bytes) }
}
async function thumbnail(input, at, signal) {
  const result = await processFile('ffmpeg', ['-nostdin', '-ss', String(at), '-i', input, '-frames:v', '1',
    '-vf', 'scale=min(960\\,iw):min(540\\,ih):force_original_aspect_ratio=decrease',
    '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'], signal)
  ensure(result.length > 8 && result.toString('hex', 0, 8) === '89504e470d0a1a0a', 'NO_FRAME', 'No video frame at this time.')
  return result
}
export async function preview(ws, host, { file, at, frame, revision }, signal) {
  ensure((at === undefined) !== (frame === undefined), 'INVALID_ARGUMENT', 'Choose at or frame, exclusively.')
  ensure(frame === undefined || (!file && Number.isSafeInteger(frame) && frame >= 0),
    'INVALID_ARGUMENT', 'Use a zero-based sequence frame. Source media requires at in seconds.')
  ensure(!file || !revision, 'INVALID_ARGUMENT', 'Specify file or revision, exclusively.')
  if (file) return { data: { source: 'media', file, at }, image: await thumbnail(ws.input(file), at, signal) }
  const { state, revision: actual } = await host({ action: 'inspect' }, signal)
  revision ??= actual
  ensure(actual === revision, 'STALE', 'Inspect the current sequence.')
  ensure(ownSequence(state), 'RANGE', 'Activate a sequence in this project.')
  let sample = at
  if (frame !== undefined) {
    const ticks = Number(state.active.ticksPerFrame)
    ensure(Number.isSafeInteger(ticks) && ticks > 0, 'TIME', 'Invalid sequence timebase.')
    // Sample inside the frame so QE cannot truncate a rounded boundary to its neighbor.
    // Report the frame start and leave the sequence zero point to the host.
    at = frame * ticks / 254016000000
    sample = (frame + 0.25) * ticks / 254016000000
  }
  ensure(sample < state.active.end, 'RANGE', 'No frame at this sequence time in the active project.')
  const tmp = await fs.mkdtemp(path.join(ws.root, '.preview-'))
  const output = path.join(tmp, 'frame.png')
  try {
    const result = await host({ action: 'frame', output, revision, at: sample }, signal)
    for (let i = 0; i < 50; i++) {
      const frames = (await fs.readdir(tmp)).filter(f => /\.png$/i.test(f))
      if (frames.length === 1) {
        const image = await thumbnail(path.join(tmp, frames[0]), 0, signal)
        const data = { source: 'sequence', at, revision, timecode: result.timecode }
        if (frame !== undefined) data.frame = frame
        return { data, image }
      }
      await delay(100, undefined, { signal })
    }
    throw fault('NO_FRAME', 'QE returned no PNG for the active sequence.')
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}
