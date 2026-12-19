import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ensure, fault } from './errors.mjs'
import { mediaInfo } from './media.mjs'
import { fingerprint } from './workspace.mjs'

const run = promisify(execFile)
const round = t => Math.round(t*1000000)/1000000

export function measurements(log, start, end, audio) {
  const intervals = []
  let frozen, silent
  function mark(type, a, b) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return
    const from = round(Math.max(start, start+a)), to = round(Math.min(end, start+b))
    if (from < to) intervals.push({ type, start:from, end:to, duration:round(to-from) })
  }
  const number = text => Number(text?.trim().split(/\s+/)[0])
  for (const line of log.split(/\r?\n/)) {
    if (!/^\[(?:Parsed_)?(?:blackdetect|freezedetect|silencedetect)[_ @]/.test(line)) continue
    const black = /black_start:(\S+) black_end:(\S+)/.exec(line)
    if (black) mark('black', Number(black[1]), Number(black[2]))
    if (line.includes('freeze_start:')) frozen = number(line.split('freeze_start:')[1])
    if (line.includes('freeze_end:')) {
      mark('frozen',frozen,number(line.split('freeze_end:')[1]))
      frozen = undefined
    }
    if (line.includes('silence_start:')) silent = number(line.split('silence_start:')[1])
    if (line.includes('silence_end:')) {
      mark('silence',silent,number(line.split('silence_end:')[1]))
      silent = undefined
    }
  }
  mark('frozen',frozen,end-start)
  mark('silence',silent,end-start)
  intervals.sort((a,b) => a.start-b.start)
  const metric = re => {
    const n = Number(re.exec(log)?.[1])
    return Number.isFinite(n) ? n : null
  }
  const loudness = audio ? {
    integratedLUFS:metric(/^\s*I:\s+(\S+) LUFS/m),
    rangeLU:metric(/^\s*LRA:\s+(\S+) LU/m),
    truePeakDbTP:metric(/^\s*Peak:\s+(\S+) dBFS/m)
  } : null
  return { intervals:intervals.slice(0,500), count:intervals.length, truncated:intervals.length>500, loudness }
}

export async function quality(ws, args, signal) {
  const { file, start=0, blackSeconds=0.12, frozenSeconds=1, silenceSeconds=0.35, silenceDb=-45 } = args
  const input = ws.input(file)
  const stamp = fingerprint(input)
  const { streams, format } = await mediaInfo(ws,{file},signal)
  const video = streams.find(s => s.codec_type === 'video')
  const audio = streams.find(s => s.codec_type === 'audio')
  ensure(video || audio,'MEDIA','No video or audio stream.')
  const duration = Number(format.duration)
  const end = args.end ?? duration
  ensure(Number.isFinite(duration) && start >= 0 && start < end && end <= duration + 0.001 && end-start <= 600.001,
    'RANGE','Choose up to 600 seconds within timed media.')
  const cmd = ['-hide_banner','-nostdin','-nostats','-xerror','-protocol_whitelist','file,pipe',
    '-ss',String(start),'-t',String(end-start),'-i', input]
  if (video) cmd.push('-map','0:v:0','-vf',
    'blackdetect=d='+blackSeconds+':pic_th=0.98:pix_th=0.1,freezedetect=n=-50dB:d='+frozenSeconds)
  if (audio) cmd.push('-map','0:a:0','-af',
    'silencedetect=n='+silenceDb+'dB:d='+silenceSeconds+',ebur128=peak=true:framelog=verbose')
  let stderr
  try {
    ;({stderr} = await run('ffmpeg',[...cmd,'-f','null','-'],
      { windowsHide:true,timeout:180000,maxBuffer:8*1024*1024,signal,encoding:'utf8' }))
  } catch (err) {
    signal?.throwIfAborted()
    throw fault('MEDIA','Quality scan failed or timed out. Check codecs and FFmpeg filters. ' + String(err.stderr||'').slice(-200))
  }
  ensure(stamp === fingerprint(ws.input(file)),'STALE','Media changed during analysis.')
  const data = measurements(stderr,start,end,!!audio)
  ensure(!audio || data.loudness.integratedLUFS !== null,'UNCONFIRMED','Audio analysis returned no measurements.')
  return { file, duration, start, end, video:video||null, audio:audio||null,
    thresholds:{blackSeconds,frozenSeconds,silenceSeconds,silenceDb,blackPictureRatio:0.98,blackPixelThreshold:0.1,freezeNoiseDb:-50},
    ...data, review:'Absolute file seconds. Flags are candidates. Static slides and intentional pauses may qualify. A missing stream has no evidence. A null true peak can mean digital silence.' }
}
