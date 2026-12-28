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
    return await run(tool, ['-v', 'error', '-protocol_whitelist', 'file,pipe', ...args],
      { encoding: 'buffer', maxBuffer: 5000000, windowsHide: true, timeout: 20000, signal })
  } catch (e) {
    signal?.throwIfAborted()
    throw fault('MEDIA', tool + ' failed. Check installation, codecs, file and timestamp. ' + (e.stderr || '').toString().slice(0, 220))
  }
}
export async function mediaInfo(ws, { file, directory }, signal) {
  ensure(!file || !directory, 'INVALID_ARGUMENT', 'Choose file or directory.')
  if (!file) return ws.list(directory)
  const { stdout: bytes } = await processFile('ffprobe', ['-show_entries',
    'format=duration,size,format_name:stream=index,codec_type,codec_name,width,height,avg_frame_rate,sample_rate,channels',
    '-of', 'json', ws.input(file)], signal)
  return { file, ...JSON.parse(bytes) }
}
function checkBounds(crop, sourceSize) {
  ensure(crop.x + crop.width <= sourceSize.width && crop.y + crop.height <= sourceSize.height,
    'RANGE', 'Keep the entire crop inside the source frame.', { crop, sourceSize })
}

async function thumbnail(input, at, signal, data, crop, sequenceSize) {
  // Convert before cropping so 4:2:0 chroma alignment cannot move an odd pixel origin.
  // Clamp filter dimensions only to allow reporting the measured bounds on a bad request.
  const filter = crop
    ? `format=rgba,crop=min(iw\\,${crop.width}):min(ih\\,${crop.height}):${crop.x}:${crop.y}`
    : 'scale=min(960\\,iw):min(540\\,ih):force_original_aspect_ratio=decrease'
  // A wrapped frame reports the raster after autorotation in the framecrc header.
  // Both branches sample the same decoded frame, without a second seek or full-size PNG.
  const { stdout:image, stderr } = await processFile('ffmpeg', ['-nostdin', '-ss', String(at),
    '-max_pixels', '67108864', '-i', input, '-filter_complex', `[0:v:0]split[raw][view];[view]${filter}[thumb]`,
    '-map', '[thumb]', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1',
    '-map', '[raw]', '-frames:v', '1', '-c:v', 'wrapped_avframe', '-f', 'framecrc', 'pipe:2'], signal)
  ensure(image.length >= 24 && image.toString('hex', 0, 8) === '89504e470d0a1a0a',
    'NO_FRAME', 'No video frame at this time.')
  const dimensions = /^#dimensions\s+0:\s*([1-9]\d*)x([1-9]\d*)\s*$/m.exec(stderr.toString())
  ensure(dimensions, 'RESOLUTION', 'FFmpeg did not report the decoded frame dimensions.')
  const imageSize = { width:image.readUInt32BE(16), height:image.readUInt32BE(20) }
  const frameSize = { width:Number(dimensions[1]), height:Number(dimensions[2]) }
  const sourceSize = sequenceSize ?? frameSize
  if (crop) {
    ensure(frameSize.width === sourceSize.width && frameSize.height === sourceSize.height,
      'RESOLUTION', 'Premiere returned a different raster. Use full resolution or preview an exported file.',
      { sourceSize, frameSize })
    checkBounds(crop, sourceSize)
    ensure(imageSize.width === crop.width && imageSize.height === crop.height,
      'RESOLUTION', 'The PNG does not match the requested 1:1 crop.', { crop, imageSize })
    data.crop = crop
  }
  const region = crop ?? sourceSize
  const scale = { x:imageSize.width / region.width, y:imageSize.height / region.height }
  return { data:{ ...data, sourceSize, frameSize, imageSize, scale }, image }
}
export async function preview(ws, host, { file, at, frame, revision, crop }, signal) {
  if (crop !== undefined) {
    const valid = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max
    ensure(crop && valid(crop.x, 0, 65535) && valid(crop.y, 0, 65535) &&
      valid(crop.width, 1, 1024) && valid(crop.height, 1, 1024),
      'INVALID_ARGUMENT', 'Use nonnegative integer crop offsets and dimensions from 1 to 1024 pixels.')
  }
  ensure((at === undefined) !== (frame === undefined), 'INVALID_ARGUMENT', 'Choose at or frame, exclusively.')
  ensure(frame === undefined || (!file && Number.isSafeInteger(frame) && frame >= 0),
    'INVALID_ARGUMENT', 'Use a zero-based sequence frame. Source media requires at in seconds.')
  ensure(!file || !revision, 'INVALID_ARGUMENT', 'Specify file or revision, exclusively.')
  if (file) return thumbnail(ws.input(file), at, signal, { source:'media', file, at }, crop)
  const { state, revision: actual } = await host({ action: 'inspect' }, signal)
  revision ??= actual
  ensure(actual === revision, 'STALE', 'Inspect the current sequence.')
  ensure(ownSequence(state), 'RANGE', 'Activate a sequence in this project.')
  const { width, height } = state.active
  const sequenceSize = Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0
    ? { width, height } : undefined
  if (crop) {
    ensure(sequenceSize, 'RESOLUTION', 'Inspect a sequence with known pixel dimensions before cropping.')
    checkBounds(crop, sequenceSize)
  }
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
        const data = { source: 'sequence', at, revision, timecode: result.timecode }
        if (frame !== undefined) data.frame = frame
        return await thumbnail(path.join(tmp, frames[0]), 0, signal, data, crop, sequenceSize)
      }
      await delay(100, undefined, { signal })
    }
    throw fault('NO_FRAME', 'QE returned no PNG for the active sequence.')
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}
