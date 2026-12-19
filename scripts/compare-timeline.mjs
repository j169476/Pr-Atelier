import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { ensure } from '../core/errors.mjs'
import { timelineMap } from '../core/timeline-map.mjs'

const width = 128, height = 72, pixels = width*height, sampleRate = 16000
const secondsLimit = 60, frameLimit = 3600
const round = n => Math.round(n*1e6)/1e6
const options = {windowsHide:true,timeout:60000,stdio:['ignore','pipe','pipe']}
const local = ['-v','error','-protocol_whitelist','file,pipe']

function checkMap(map,fps) {
  ensure(Number.isFinite(fps) && fps > 0,'TIME','Supply a positive frame rate in frames per second.')
  for (const frames of [map?.sourceFrames,map?.totalFrames]) {
    ensure(Number.isSafeInteger(frames) && frames > 0 && frames <= frameLimit && frames/fps <= secondsLimit,
      'SIZE','Both exports must fit within 60 seconds and 3600 frames.')
  }
  ensure(Array.isArray(map.keep) && map.keep.length > 0 && map.keep.length <= 201,'RANGE','Expected timelineMap.keep.')
  const expected = map.transfer === undefined ? null : timelineMap(map.sourceFrames,{transfer:map.transfer}).keep
  if (expected) ensure(map.keep.length === expected.length,'RANGE','Transfer span count differs from the map.')
  let last = 0, count = 0
  for (const [index,part] of map.keep.entries()) {
    ensure(Number.isInteger(part?.start) && Number.isInteger(part?.end) && part.start >= 0 &&
      part.start < part.end && part.end <= map.sourceFrames && part.at === count,
      'RANGE','Invalid source span or discontinuous output frame map.')
    ensure(expected ? part.start === expected[index].start && part.end === expected[index].end : part.start >= last,
      'RANGE','Unexpected source interval in the output frame map.')
    count += part.end-part.start
    last = part.end
  }
  ensure(count === map.totalFrames,'RANGE','Output frame count differs from the map.')
}

function decode(file,frames,fps) {
  const input = resolve(file)
  ensure(statSync(input).isFile(),'PATH','Expected a regular local file.')
  const {streams,format} = JSON.parse(execFileSync('ffprobe',[...local,'-show_entries',
    'stream=codec_type,avg_frame_rate:format=duration','-of','json',input],options))
  const video = streams.find(s => s.codec_type === 'video')
  ensure(video && streams.some(s => s.codec_type === 'audio'),'MEDIA','Each export needs both picture and sound.')
  const [n,d] = video.avg_frame_rate.split('/').map(Number)
  ensure(Math.abs(n/d-fps) < fps*1e-5,'TIME','Export has an unexpected frame rate.')
  // Containers may include a fractional AAC packet beyond the last picture.
  ensure(Number(format.duration) <= secondsLimit+0.1,'SIZE','Export exceeds the short-clip limit.')
  const ffmpeg = (args,maxBuffer) => execFileSync('ffmpeg',
    ['-nostdin','-xerror',...local,'-i',input,...args,'pipe:1'],{...options,maxBuffer})
  const picture = ffmpeg(['-map','0:v:0','-vf','scale='+width+':'+height+':flags=area,format=gray',
    '-fps_mode','passthrough','-frames:v',String(frames+1),'-f','rawvideo'],(frames+1)*pixels)
  ensure(picture.length === frames*pixels,'TIME','Expected '+frames+' frames, decoded '+picture.length/pixels+' in '+input)
  const pcm = ffmpeg(['-map','0:a:0','-af','aresample='+sampleRate+':first_pts=0','-ac','1',
    '-t',String(secondsLimit+0.1),'-f','f32le'],4*sampleRate*(secondsLimit+1))
  return {picture,audio:new Float32Array(pcm.buffer,pcm.byteOffset,pcm.length/4)}
}

function comparePicture(before,after,map) {
  let sum = 0, worst = -1, worstFrame = 0
  for (const {start,end,at} of map.keep) {
    for (let frame = start; frame < end; frame++) {
      const output = at+frame-start, a = frame*pixels, b = output*pixels
      let error = 0
      for (let i = 0; i < pixels; i++) error += Math.abs(before[a+i]-after[b+i])
      sum += error
      if (error > worst) {
        worst = error
        worstFrame = output
      }
    }
  }
  return {framesCompared:map.totalFrames,maxFrameMAE:round(worst/pixels),
    meanFrameMAE:round(sum/(map.totalFrames*pixels)),worstFrame}
}

// Estimate a local delay by normalized cross-correlation over a bounded sample
// of the interior. For periodic tones prefer the closest near-equal peak.
// A positive offset means the output sound arrived later than expected.
function estimateDelay(a,b,from,at,length,radius) {
  const step = Math.max(1,Math.ceil(length/1024))
  const peaks = new Float64Array(radius*2+1)
  let best = -1
  for (let lag = -radius; lag <= radius; lag++) {
    let aa = 0, ab = 0, bb = 0
    for (let i = 0; i < length; i += step) {
      const x = a[from+i], y = b[at+i+lag]
      aa += x*x
      ab += x*y
      bb += y*y
    }
    const score = aa && bb ? ab/Math.sqrt(aa*bb) : 0
    peaks[lag+radius] = score
    best = Math.max(best,score)
  }
  if (best < 0.5) return null
  let nearest = radius
  for (let lag = -radius; lag <= radius; lag++) {
    if (peaks[lag+radius] >= best-0.001 && Math.abs(lag) <= Math.abs(nearest)) nearest = lag
  }
  return nearest*1000/sampleRate
}

function segmentAudio(a,b,{start,end,at},fps) {
  const sample = frame => Math.round(frame*sampleRate/fps)
  const from = sample(start), out = sample(at)
  const frames = end-start
  const info = {sourceStart:start,start:at,frames}
  const count = Math.min(sample(end)-from,sample(at+frames)-out)
  // Exclude up to 40 ms of codec and splice transients at both ends.
  const edge = Math.min(sampleRate*0.04,Math.floor(count/4))
  const length = count-2*edge
  if (length < sampleRate*0.04) return {...info,skipped:'too-short'}
  ensure(from+edge+length <= a.length && out+edge+length <= b.length,
    'TIME','An audio stream ends before the retained segment.')
  let aa = 0, ab = 0, bb = 0
  for (let i = 0; i < length; i++) {
    const x = a[from+edge+i], y = b[out+edge+i]
    aa += x*x
    ab += x*y
    bb += y*y
  }
  const original = Math.sqrt(aa/length), actual = Math.sqrt(bb/length), floor = 1e-5
  if (Math.max(original,actual) < floor) return {...info,skipped:'silent'}
  const audible = Math.min(original,actual) >= floor
  const radius = Math.min(sampleRate*0.08,Math.floor(length/4))
  const offsetMs = audible ? estimateDelay(a,b,from+edge+radius,out+edge+radius,length-2*radius,radius) : null
  return {...info,correlation:audible ? round(ab/Math.sqrt(aa*bb)) : 0,
    relativeRmsError:round(Math.abs(actual-original)/Math.max(floor,original)),offsetMs}
}

// Compare two short constant-frame-rate local exports. Correlations and RMS
// errors are measured at the planned cut times, without compensating for delay.
// worstFrame and segment starts are zero-based output frames. Null means no evidence.
export function compareTimeline(beforeMp4,afterMp4,map,fps) {
  checkMap(map,fps)
  const before = decode(beforeMp4,map.sourceFrames,fps)
  const after = decode(afterMp4,map.totalFrames,fps)
  const segments = map.keep.map(piece => segmentAudio(before.audio,after.audio,piece,fps))
  const checked = segments.filter(s => !s.skipped)
  const offsets = checked.filter(s => s.offsetMs !== null).map(s => Math.abs(s.offsetMs))
  return {sourceFrames:map.sourceFrames,totalFrames:map.totalFrames,
    ...comparePicture(before.picture,after.picture,map),
    audio:{sampleRate,segmentsChecked:checked.length,skippedSegments:segments.length-checked.length,
      minCorrelation:checked.length ? Math.min(...checked.map(s => s.correlation)) : null,
      maxRelativeRmsError:checked.length ? Math.max(...checked.map(s => s.relativeRmsError)) : null,
      maxAbsOffsetMs:offsets.length ? Math.max(...offsets) : null,segments}}
}
