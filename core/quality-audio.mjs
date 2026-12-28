import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setImmediate as yieldIO } from 'node:timers/promises'
import { ensure, fault } from './errors.mjs'
import { mediaInfo } from './media.mjs'
import { fingerprint } from './workspace.mjs'

const run = promisify(execFile)
const rate = 24000, block = rate/10, minimum = rate/50
const thresholds = { quietDbFS:-60, minCorrelation:0.9, maxDeltaDb:3 }
const round = n => Math.round(n*1e6)/1e6
const db = mean => mean ? 10*Math.log10(mean/32768**2) : -Infinity

async function decode(input, first, frames, channels, signal) {
  signal?.throwIfAborted()
  // Keep stream start offsets relative to the requested file time. Never mix
  // channels down. At 600 s a stereo buffer takes about 55 MiB per file.
  try {
    const { stdout } = await run('ffmpeg',['-nostdin','-v','error','-xerror','-protocol_whitelist','file,pipe',
      '-ss',(first/rate).toFixed(6),'-i',input,'-map','0:a:0',
      '-af','aresample='+rate+':first_pts=0','-t',(frames/rate).toFixed(6),'-f','s16le','pipe:1'],
    { windowsHide:true,timeout:60000,encoding:'buffer',maxBuffer:frames*channels*2+65536,signal })
    ensure(stdout.length && stdout.length%(2*channels) === 0,'AUDIO','No complete audio samples in this range.')
    return new Int16Array(stdout.buffer,stdout.byteOffset,stdout.length/2)
  } catch (err) {
    signal?.throwIfAborted()
    if (err.code === 'AUDIO') throw err
    throw fault('MEDIA','Unable to decode the selected audio range within budget. Check the files or shorten the scan.')
  }
}

// Calculate normalized waveform correlation and both RMS levels independently.
// Preserve polarity. Averaging channels here can hide a single damaged channel.
function measure(ref, out, a, b, offset, channels, channel) {
  let xx = 0, yy = 0, xy = 0
  for (let i=a*channels+channel; i<b*channels; i+=channels) {
    const x = ref[i], y = out[i+offset*channels]
    xx += x*x
    yy += y*y
    xy += x*y
  }
  const n = b-a
  const correlation = xx && yy ? xy/Math.sqrt(xx*yy) : null
  return { correlation, referenceDbFS:db(xx/n), exportDbFS:db(yy/n), referenceEnergy:xx }
}

// Vote for ONE lag across the scan. A bad cut must not be independently
// realigned. Take one loud 100 ms probe per region and channel so quiet
// openings and sparse speech don't dominate. Use all samples within each
// probe: a fixed stride can hit only zero crossings on periodic signals.
async function align(ref, out, length, channels, pad, radius, signal) {
  if (!radius || length < minimum) return {lag:0,probes:0,support:0,delayAmbiguous:null}
  const votes = new Float64Array(2*radius+1), support = new Uint8Array(votes.length)
  const count = Math.min(12,Math.max(1,Math.floor(length/block))), size = Math.min(length,block)
  let probes = 0
  for (let j=0; j<count; j++) {
    const start = Math.floor(j*length/count), end = Math.floor((j+1)*length/count)
    for (let c=0; c<channels; c++) {
      await yieldIO()
      signal?.throwIfAborted()
      let a = start, energy = 0
      for (let t=start; t<end; t+=size) {
        const at = Math.min(t,end-size)
        const {referenceEnergy} = measure(ref,out,at,at+size,pad,channels,c)
        if (referenceEnergy > energy) { a = at; energy = referenceEnergy }
      }
      if (db(energy/size) <= thresholds.quietDbFS) continue
      probes++
      for (let lag=-radius; lag<=radius; lag++) {
        // Clip each candidate separately. Reserving a fixed margin on both
        // ends would discard a sound confined entirely to that margin.
        const offset = pad+lag
        const from = Math.max(a,-offset), to = Math.min(a+size,out.length/channels-offset)
        if (to-from < minimum) continue
        const m = measure(ref,out,from,to,offset,channels,c)
        // Don't let a tiny surviving fraction of a clipped sound win a vote.
        if (m.referenceEnergy >= energy/2 && m.exportDbFS > thresholds.quietDbFS && m.correlation >= 0.8) {
          votes[lag+radius] += m.correlation-0.8
          support[lag+radius]++
        }
      }
    }
  }
  // Prefer zero (then the smallest delay) for indistinguishable periodic signals.
  let best = radius
  for (let d=1; d<=radius; d++) for (const i of [radius-d,radius+d]) {
    if (votes[i] > votes[best]+1e-6) best = i
  }
  const delayAmbiguous = support[best] ? votes.some((v,i)=>i!==best && Math.abs(v-votes[best])<=1e-6) : null
  return {lag:best-radius,probes,support:support[best],delayAmbiguous}
}

function classify({correlation,referenceDbFS,exportDbFS}) {
  const quietRef = referenceDbFS <= thresholds.quietDbFS, quietOut = exportDbFS <= thresholds.quietDbFS
  const delta = exportDbFS-referenceDbFS
  const state = quietRef && quietOut ? 'quiet' : quietRef ? 'unexpectedAudio' : quietOut ? 'dropout' :
    correlation < thresholds.minCorrelation ? 'different' : Math.abs(delta) > thresholds.maxDeltaDb ? 'level' : 'match'
  const finite = value => Number.isFinite(value) ? round(value) : null
  return { state, correlation:quietRef || quietOut ? null : finite(correlation), deltaDb:finite(delta),
    referenceDbFS:finite(referenceDbFS), exportDbFS:finite(exportDbFS) }
}

const failed = item => !['quiet','match'].includes(item.state)

export async function compareAudio(ws, input, audio, {file,cuts=[],toleranceMs=50,windowSeconds=0.5}, start, end, signal) {
  signal?.throwIfAborted()
  const reference = ws.input(file)
  ensure(fingerprint(reference) !== fingerprint(input),'INVALID_ARGUMENT','Choose an independent audio reference.')
  const base = Math.round(start*rate), frames = Math.round(end*rate)-base
  const points = [0,...cuts.map(t=>Math.round(t*rate)-base),frames]
  ensure(points.every((p,i)=>!i || p>points[i-1]),'RANGE','Choose increasing cut times strictly inside the scan, at least one sample apart.')
  const { streams } = await mediaInfo(ws,{file},signal)
  const original = streams.find(s=>s.codec_type === 'audio')
  ensure(original && audio,'AUDIO','Both files need an audio stream for comparison.')
  const channels = audio.channels
  ensure([1,2].includes(channels) && channels === original.channels,'AUDIO','Use matching mono or stereo first audio streams.')
  const tolerance = Math.floor(toleranceMs*rate/1000), pad = Math.min(base,tolerance)
  const ref = await decode(reference,base,frames,channels,signal)
  const out = await decode(input,base-pad,frames+pad+tolerance,channels,signal)
  const length = Math.min(frames,ref.length/channels,out.length/channels-pad)
  ensure(length > 0,'AUDIO','No overlap with the requested audio range.')
  const {lag,probes,support,delayAmbiguous} = await align(ref,out,length,channels,pad,tolerance,signal)
  const offset = pad+lag, first = Math.max(0,-offset)
  const last = Math.min(frames,ref.length/channels,out.length/channels-offset)
  const seconds = n => round((base+n)/rate)
  const coverage = { start:seconds(first), end:seconds(last), complete:first===0 && last>=frames-rate/1000 }
  const sample = (a,b) => Array.from({length:channels},(_,c)=>classify(measure(ref,out,a,b,offset,channels,c)))

  const windows = [], width = Math.round(windowSeconds*rate)
  function window(side,at,a,b) {
    const from = Math.max(first,a), to = Math.min(last,b)
    const row = { side, at:seconds(at) }
    if (to-from < minimum) {
      windows.push({...row,state:'short',seconds:round(Math.max(0,to-from)/rate)})
      return
    }
    const readings = sample(from,to)
    const state = readings.some(failed) ? 'mismatch' : readings.every(r=>r.state==='quiet') ? 'quiet' : 'match'
    windows.push({...row,start:seconds(from),end:seconds(to),state,channels:readings})
  }
  for (const [i,at] of points.entries()) {
    if (i) window(at===frames?'tail':'before',at,Math.max(at-width,points[i-1]),at)
    if (at<frames) window(i?'after':'head',at,at,Math.min(at+width,points[i+1]))
  }

  const intervals = [], open = Array(channels)
  let count = 0, blocks = 0, quietBlocks = 0
  for (let a=first; a+minimum<=last; a+=block) {
    if (blocks%500===0) {
      await yieldIO()
      signal?.throwIfAborted()
    }
    // Absorb a sub-20 ms final fragment into the preceding block.
    const b = last-(a+block)<minimum ? last : a+block
    const readings = sample(a,b)
    blocks++
    if (readings.every(r=>r.state==='quiet')) quietBlocks++
    for (const [channel,r] of readings.entries()) {
      if (!failed(r)) {
        open[channel] = null
      } else if (open[channel]?.state===r.state) {
        open[channel].end = seconds(b)
      } else {
        open[channel] = { channel,state:r.state,start:seconds(a),end:seconds(b) }
        count++
        if (count<=100) intervals.push(open[channel])
      }
    }
  }
  const mismatch = count>0 || windows.some(w=>w.state==='mismatch')
  const incomplete = !coverage.complete || blocks===quietBlocks || windows.some(w=>w.state==='short')
  return { file, matches:mismatch ? false : incomplete ? null : true, coverage,
    sampleRate:rate, channels, toleranceMs, delayMs:round(lag*1000/rate), probes, support, delayAmbiguous,
    windowSeconds, windows, thresholds, blockSeconds:block/rate, blocks, quietBlocks,
    intervals, count, truncated:count>intervals.length,
    review:'Absolute reference seconds. Export seconds = reference seconds + delayMs / 1000. Channels are zero-based. If delayAmbiguous is true, multiple delays fit equally well. Null means no supported delay estimate. Quiet windows cannot verify content. Null matches means insufficient evidence. Review missing coverage, flags and delay.' }
}
