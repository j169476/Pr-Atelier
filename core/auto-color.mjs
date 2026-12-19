import path from 'node:path'
import { constants } from 'node:fs'
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ensure, fault } from './errors.mjs'
import { locate } from './effects.mjs'
import { fingerprint, validateOutput } from './workspace.mjs'

const run = promisify(execFile)
const round = n => Math.round(n*1e5)/1e5 || 0
const clamp = (n,min,max) => Math.min(max,Math.max(min,n))
const median = values => {
  const sorted = values.sort((a,b) => a-b)
  const mid = Math.floor(sorted.length/2)
  return sorted.length%2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2
}

async function ff(tool,args,signal,cwd) {
  signal?.throwIfAborted()
  try {
    const {stdout} = await run(tool,['-v','error','-protocol_whitelist','file,pipe',...args],
      {cwd,windowsHide:true,timeout:cwd ? 600000 : 30000,maxBuffer:1024*1024,encoding:'buffer',signal})
    return stdout
  } catch (error) {
    signal?.throwIfAborted()
    throw fault('MEDIA',tool+' could not process the local video. '+String(error.stderr || '').slice(-200))
  }
}

async function probe(file,signal) {
  const stdout = await ff('ffprobe',['-show_entries',
    'format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,duration,nb_frames,color_space,color_transfer,color_primaries:stream_side_data=rotation',
    '-of','json',file],signal)
  const {streams,format} = JSON.parse(stdout)
  const stream = streams.find(s => s.codec_type === 'video')
  ensure(stream?.width && stream.height,'MEDIA','Choose a video file with a decodable picture stream.')
  const [n,d] = stream.avg_frame_rate.split('/').map(Number)
  const rate = n/d, duration = Number(stream.duration ?? format?.duration)
  ensure(Number.isFinite(rate) && rate > 0 && Number.isFinite(duration) && duration > 0,'MEDIA','Expected timed video media.')
  ensure(!['smpte2084','arib-std-b67'].includes(stream.color_transfer),'MEDIA','Use standard dynamic range media.')
  const rotate = stream.side_data_list?.some(s => Math.abs(s.rotation)%180 === 90)
  return {stream,rate,duration,videoOnly:streams.length === 1,
    width:rotate ? stream.height : stream.width,height:rotate ? stream.width : stream.height}
}

async function source(state,clipId,mediaPath,signal) {
  signal?.throwIfAborted()
  ensure(state.active,'NO_SEQUENCE','Activate a sequence first.')
  const {clip,track} = locate(state.active,clipId)
  ensure(track.kind === 'video','TRACK','Choose a video clip.')
  ensure(clip.speed === 1 && !clip.reversed,'SPEED','Use forward video at normal speed.')
  const {start,end,sourceIn,sourceOut} = clip
  ensure([start,end,sourceIn,sourceOut].every(Number.isFinite) && start >= 0 && end > start &&
    sourceIn >= 0 && sourceOut > sourceIn,'RANGE','Expected a valid source range.')
  const file = await mediaPath(clipId)
  ensure(typeof file === 'string' && path.isAbsolute(file) && (await stat(file).catch(() => null))?.isFile(),
    'MEDIA','Expected an online local video file.')
  const stamp = fingerprint(file)
  const info = await probe(file,signal)
  ensure(sourceOut <= info.duration+0.001,'RANGE','Clip extends past the source video.')
  return {clip,file,stamp,...info}
}

const w = 128, h = 72
function statistics(rgb) {
  let weight = 0, neutral = 0, y = 0, warmth = 0, tint = 0, sat = 0
  for (let i = 0; i < rgb.length; i += 3) {
    const r = rgb[i]/255, g = rgb[i+1]/255, b = rgb[i+2]/255
    const hi = Math.max(r,g,b), lo = Math.min(r,g,b)
    if (hi <= 0.025) continue // Exclude black mattes.
    const saturation = (hi-lo)/hi
    const luma = 0.2126*r+0.7152*g+0.0722*b
    // Give moderate neutral tones more influence over white balance.
    const confidence = (0.05+(1-saturation)**2)*Math.min(1,luma*5,(1.02-luma)*5)
    y += luma
    sat += saturation
    warmth += confidence*(r-b)/(r+b+0.1)
    tint += confidence*(r+b-2*g)/(r+b+2*g+0.2)
    neutral += confidence
    weight++
  }
  if (!weight) return null
  return {luma:y/weight,saturation:sat/weight,warmth:warmth/neutral,tint:tint/neutral}
}

async function analyze(src,signal) {
  const {clip,file,rate} = src
  const first = Math.ceil(clip.sourceIn*rate-1e-5), last = Math.ceil(clip.sourceOut*rate-1e-5)
  const count = Math.min(5,last-first), samples = [], times = []
  for (let i = 0; i < count; i++) {
    const at = (first+Math.floor((i+0.5)*(last-first)/count))/rate
    const rgb = await ff('ffmpeg',['-nostdin','-ss',at.toFixed(6),'-i',file,'-map','0:v:0',
      '-t',(clip.sourceOut-at).toFixed(6),'-frames:v','1','-vf','scale='+w+':'+h+':flags=area,format=rgb24',
      '-f','rawvideo','pipe:1'],signal)
    if (rgb.length !== w*h*3) continue
    const stats = statistics(rgb)
    if (stats) {
      samples.push(stats)
      times.push(round(at))
    }
  }
  ensure(samples.length,'NO_FRAME','No usable color samples within the clip source range.')
  const result = {clipId:clip.id,sourceIn:clip.sourceIn,sourceOut:clip.sourceOut,sampleTimes:times}
  for (const key of ['luma','warmth','tint','saturation']) result[key] = round(median(samples.map(s => s[key])))
  return result
}

export async function matchColor({state,op,mediaPath,signal}) {
  const {clipId,referenceClipId,strength = 1} = op
  ensure(clipId !== referenceClipId,'CLIP','Choose two distinct video clips.')
  ensure(Number.isFinite(strength) && strength >= 0 && strength <= 1,'RANGE','Strength must be between 0 and 1.')
  const a = await source(state,clipId,mediaPath,signal)
  const b = await source(state,referenceClipId,mediaPath,signal)
  const [target,reference] = await Promise.all([analyze(a,signal),analyze(b,signal)])
  ensure([a,b].every(s => fingerprint(s.file) === s.stamp),'STALE','Source changed during analysis.')
  // Approximate a display-referred SDR exposure shift. These are bounded
  // absolute Basic Correction settings, blended from the neutral controls.
  const adjust = (delta,limit) => round(strength*clamp(delta,-limit,limit))
  const settings = {
    exposure:adjust(2.2*Math.log2((reference.luma+0.02)/(target.luma+0.02)),2),
    temperature:adjust(75*(reference.warmth-target.warmth),40),
    tint:adjust(85*(reference.tint-target.tint),40),
    saturation:round(100+adjust(100*(reference.saturation-target.saturation)/(target.saturation+0.1),70))
  }
  return {settings,analysis:{basis:'source-media',strength,target,reference},sources:[a.file,b.file]}
}

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
function parseCube(text) {
  let size, rows = 0
  const data = [], domain = new Set()
  for (const match of text.matchAll(/[^\r\n]+/g)) {
    const line = match[0].split('#',1)[0].trim()
    if (!line || /^TITLE\s/.test(line)) continue
    const fields = line.split(/\s+/)
    if (fields[0] === 'LUT_3D_SIZE') {
      ensure(!size && fields.length === 2 && /^\d+$/.test(fields[1]),'LUT','Expected a single LUT_3D_SIZE.')
      size = Number(fields[1])
      ensure(size >= 2 && size <= 65,'LUT','Choose a 3D cube grid between 2 and 65.')
    } else if (fields[0] === 'LUT_3D_INPUT_RANGE') {
      ensure(!rows && !domain.size && fields.length === 3 && fields.slice(1).every((x,i) => decimal.test(x) && +x === i),
        'LUT','Expected a normalized 0 to 1 cube domain.')
      domain.add('DOMAIN_MIN')
      domain.add('DOMAIN_MAX')
    } else if (fields[0] === 'DOMAIN_MIN' || fields[0] === 'DOMAIN_MAX') {
      const header = fields.shift()
      const expected = header === 'DOMAIN_MIN' ? 0 : 1
      ensure(!rows && !domain.has(header) && fields.length === 3 && fields.every(x => decimal.test(x) && +x === expected),
        'LUT','Expected a normalized 0 to 1 cube domain.')
      domain.add(header)
    } else {
      ensure(size && fields.length === 3 && fields.every(x => decimal.test(x) && Number.isFinite(+x) && Math.abs(+x) <= 65504),
        'LUT','Expected finite RGB triples in a 3D .cube file.')
      ensure(++rows <= size**3,'LUT','Too many RGB triples.')
      data.push(fields.map(Number).join(' '))
    }
  }
  ensure(size && rows === size**3,'LUT','Incomplete 3D .cube table.')
  return {size,contents:'LUT_3D_SIZE '+size+'\n'+data.join('\n')+'\n'}
}

function frameRate(active,src) {
  const ticks = Number(active.ticksPerFrame)
  if (!Number.isSafeInteger(ticks) || ticks <= 0) return src.stream.avg_frame_rate
  let a = 254016000000, b = ticks
  while (b) [a,b] = [b,a%b]
  return (254016000000/a)+'/'+(ticks/a)
}

export async function planLut({state,op,mediaPath,ws,signal}) {
  signal?.throwIfAborted()
  const {clipId,file,lut} = op
  ensure(typeof lut === 'string' && /\.cube$/i.test(lut) && !path.isAbsolute(lut) &&
    lut.split(/[\\/]/).every(p => p && p !== '.' && p !== '..' && !p.includes(':')),
    'PATH','Choose a workspace-relative .cube file.')
  const cube = path.resolve(ws.root,lut)
  ensure(ws.contains(cube),'PATH','Choose a local workspace .cube file.')
  const output = ws.output(file,'mp4'), stamp = fingerprint(cube)
  ensure((await stat(cube)).size <= 32*1024*1024,'SIZE','Use a cube file up to 32 MiB.')
  const table = parseCube(await readFile(cube,{encoding:'utf8',signal}))
  const src = await source(state,clipId,mediaPath,signal)
  const {start,end,sourceIn,sourceOut} = src.clip
  const duration = end-start, rate = frameRate(state.active,src)
  const [n,d] = rate.split('/').map(Number), fps = n/d, frames = Math.round(duration*fps)
  ensure(frames > 0 && Math.abs(frames/fps-duration) < 1e-5 && Math.abs(sourceOut-sourceIn-duration) < 1e-5,
    'TIME','Use matching, frame-aligned source and timeline durations.')
  ensure(src.width%2 === 0 && src.height%2 === 0,'MEDIA','H.264 4:2:0 needs even video dimensions.')
  const analysis = {basis:'source-media',clipId,start,end,sourceIn,sourceOut,duration,frames,fps,
    width:src.width,height:src.height,lutSize:table.size}
  function recheck() {
    ensure(ws.contains(cube) && fingerprint(cube) === stamp && fingerprint(src.file) === src.stamp,
      'STALE','Source video or LUT changed. Inspect and plan again.')
    ensure(ws.output(file,'mp4') === output,'PATH','Output path changed.')
  }
  recheck()

  const plannedSignal=signal
  async function render(signal=plannedSignal) {
    signal?.throwIfAborted()
    recheck()
    const dir = await mkdtemp(path.join(path.dirname(output),'.pr-lut-'))
    try {
      // Use a constant filter filename. Workspace names never enter filter syntax.
      await writeFile(path.join(dir,'table.cube'),table.contents,{flag:'wx',signal})
      const temp = path.join(dir,'render.mp4')
      const filter = 'fps=fps='+rate+':start_time=0,format=gbrp16le,lut3d=file=table.cube:interp=tetrahedral,format=yuv420p'
      // Re-encode without unrelated metadata but retain the SDR color tags.
      const tags = []
      for (const [key,option] of [['color_space','-colorspace'],['color_transfer','-color_trc'],['color_primaries','-color_primaries']]) {
        const value = src.stream[key]
        if (value && value !== 'unknown' && value !== 'gbr') tags.push(option,value)
      }
      await ff('ffmpeg',['-nostdin','-xerror','-n','-ss',sourceIn.toFixed(6),'-t',duration.toFixed(6),'-i',src.file,
        '-map','0:v:0','-an','-sn','-dn','-map_metadata','-1','-map_chapters','-1','-vf',filter,
        '-frames:v',String(frames),'-c:v','libx264','-crf','14','-preset','medium',...tags,'-movflags','+faststart',temp],signal,dir)
      const check = await probe(temp,signal)
      ensure(check.videoOnly && check.stream.codec_name === 'h264' && Number(check.stream.nb_frames) === frames &&
        check.width === src.width && check.height === src.height && Math.abs(check.duration-duration) < 1e-4 &&
        Math.abs(check.rate-fps) < 1e-5,'OUTPUT','Rendered video dimensions or timing differ from the plan.')
      signal?.throwIfAborted()
      recheck()
      await copyFile(temp,output,constants.COPYFILE_EXCL)
      return {file,bytes:validateOutput(output).bytes,frames,duration}
    } finally {
      await rm(dir,{recursive:true,force:true,maxRetries:3})
    }
  }
  return {analysis,sources:[src.file,cube],render}
}
