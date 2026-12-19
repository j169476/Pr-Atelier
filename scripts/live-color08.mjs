import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { basename } from 'node:path'

const fps = 25, seconds = 2, frames = fps*seconds
const palette = [
  '232323','404040','5e5e5e','7c7c7c','9a9a9a','b8b8b8','d6d6d6','ececec',
  'd43824','e88431','dbbd32','62a744','24998b','387eb4','2544ce','a744a2',
  'dfa18d','e6c19b','e2d697','b0d0a3','9ad3c5','8dbcd6','a4abe8','dda2c7',
  '884434','a46942','978344','537749','307374','3c6083','4f5089','835279'
].map(hex => [...Buffer.from(hex,'hex')])

const ff = (args,input) => execFileSync('ffmpeg',['-nostdin','-v','error','-n',...args],
  {input,windowsHide:true,maxBuffer:8*1024*1024,timeout:60000})
const round = n => Math.round(n*1e6)/1e6
const track = (s,kind,index) => s.active.tracks.find(t => t.kind === kind && t.index === index)
const spans = t => t.clips.map(({id,itemId,start,end,sourceIn,sourceOut,disabled}) => ({id,itemId,start,end,sourceIn,sourceOut,disabled}))
const audioLayout = s => s.active.tracks.filter(t => t.kind === 'audio' && t.clips.length)
  .map(t => ({index:t.index,muted:t.muted,clips:spans(t)}))

function plate(file,dark) {
  const rgb = Buffer.alloc(1280*720*3)
  for (let y=0,i=0;y<720;y++) for (let x=0;x<1280;x++) {
    const patch = palette[Math.floor(y/180)*8+Math.floor(x/160)]
    const edge = x%160 < 6 || x%160 >= 154 || y%180 < 6 || y%180 >= 174
    for (let c=0;c<3;c++) rgb[i++] = edge ? 0 : Math.round(patch[c]*(dark ? [0.36,0.38,0.4][c] : 1))
  }
  // Different sweeps on each channel and take make muted, displaced or
  // duplicated audio detectable independently of the visual comparison.
  const sweep = hz => '0.18*sin(2*PI*('+(hz+(dark ? 125 : 0))+'*t+60*t*t))'
  ff(['-f','rawvideo','-pix_fmt','rgb24','-s','1280x720','-r',String(fps),'-i','pipe:0',
    '-f','lavfi','-i','aevalsrc='+sweep(240)+'|'+sweep(510)+':s=48000:d='+seconds,
    '-map','0:v:0','-map','1:a:0','-vf','loop=loop='+(frames-1)+':size=1:start=0,scale=out_color_matrix=bt709,'+
      'format=yuv420p,setparams=colorspace=bt709:color_trc=bt709:color_primaries=bt709',
    '-t',String(seconds),'-c:v','libx264','-crf','12','-c:a','aac','-b:a','192k','-ac','2','-ar','48000',file],rgb)
}

// Read the center of all 32 patches on every exported frame. Keep RGB
// channels separate so a red/blue interchange cannot hide behind luma.
function decode(file) {
  const streams = JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries',
    'stream=codec_type,channels,width,height,avg_frame_rate','-of','json',file],{windowsHide:true})).streams
  const video = streams.find(s => s.codec_type === 'video')
  assert.deepEqual([video.width,video.height,video.avg_frame_rate],[1280,720,'25/1'])
  assert.equal(streams.find(s => s.codec_type === 'audio')?.channels,2)
  const data = ff(['-i',file,'-map','0:v:0','-vf','scale=128:72:flags=area,format=rgb24','-fps_mode','passthrough','-f','rawvideo','pipe:1'])
  assert.equal(data.length,frames*2*128*72*3)
  const samples = Array.from({length:frames*2},(_,i) => palette.map((_,j) => {
    const offset = ((i*72+Math.floor(j/8)*18+9)*128+(j%8)*16+8)*3
    return [...data.subarray(offset,offset+3)]
  }))
  const pcm = ff(['-i',file,'-map','0:a:0','-ar','16000','-f','f32le','pipe:1'])
  return {reference:samples.slice(0,frames),target:samples.slice(frames),audio:new Float32Array(pcm.buffer,pcm.byteOffset,pcm.length/4)}
}

function error(a,b,swap=false) {
  const errors = a.map((frame,i) => {
    let sum = 0
    for (const [j,rgb] of frame.entries()) {
      for (let c=0;c<3;c++) sum += Math.abs(rgb[c]-b[i][j][swap ? 2-c : c])
    }
    return sum/(palette.length*3)
  })
  return {mean:round(errors.reduce((a,b) => a+b,0)/errors.length),max:round(Math.max(...errors))}
}

function audioProof(before,after) {
  const results = []
  for (const take of [0,1]) for (const channel of [0,1]) {
    let aa=0, ab=0, bb=0, cross=0, other=0
    for (let j=800;j<seconds*16000-800;j++) {
      const i = (take*seconds*16000+j)*2
      const a=before[i+channel], b=after[i+channel], b2=after[i+1-channel]
      aa+=a*a
      bb+=b*b
      ab+=a*b
      cross+=b*b2
      other+=b2*b2
    }
    const proof = {take,channel,correlation:round(ab/Math.sqrt(aa*bb)),
      relativeRmsError:round(Math.abs(Math.sqrt(bb/aa)-1)),stereoCorrelation:round(cross/Math.sqrt(bb*other))}
    assert.ok(proof.correlation>0.99 && proof.relativeRmsError<0.02 && Math.abs(proof.stereoCorrelation)<0.1,JSON.stringify(proof))
    results.push(proof)
  }
  return results
}

export async function liveColor({ok,run,read,render,file,local}) {
  const sources = [file('color-reference.mp4'),file('color-target.mp4')]
  sources.forEach((s,i) => plate(local(s),i===1))
  await run({op:'import',files:sources})
  const items = (await read()).items
  const itemIds = sources.map(s => items.find(it => it.name === basename(s))?.id)
  assert.ok(itemIds.every(Boolean))
  await run({op:'sequence',name:'Pr Atelier Color '+Date.now(),itemIds})
  const first = await read()
  const [reference,target] = track(first,'video',0).clips
  const original = spans(track(first,'video',0)), sound = audioLayout(first)
  assert.deepEqual(original.map(c => [c.itemId,c.start,c.end]),[[itemIds[0],0,seconds],[itemIds[1],seconds,seconds*2]])
  assert.equal(sound.flatMap(t => t.clips).length,2)
  const clipId = target.id, referenceClipId = reference.id
  const lumetri = async () => (await ok('pr_effects',{clipId})).components.filter(c => c.matchName==='AE.ADBE Lumetri')
  assert.equal((await lumetri()).length,0)
  const before = await render('color-before')
  const baseline = decode(local(before))
  const match = await run({op:'matchColor',clipId,referenceClipId})
  assert.ok(match.analysis)
  assert.equal((await ok('pr_verify',{jobId:match.jobId})).effectsMatch,true)
  const components = await lumetri()
  assert.equal(components.length,1)
  const p = components[0].params
  const settings = {temperature:p[14].value,tint:p[15].value,saturation:p[16].value,exposure:p[19].value}
  const matched = await render('color-match')
  const corrected = decode(local(matched))
  const comparison = {before:error(baseline.target,baseline.reference),after:error(corrected.target,corrected.reference),
    untouchedReference:error(corrected.reference,baseline.reference)}
  comparison.reduction = round(1-comparison.after.mean/comparison.before.mean)
  assert.ok(comparison.before.mean>20 && comparison.reduction>0.15 && comparison.untouchedReference.max<4,JSON.stringify(comparison))

  const lut = file('color-swap.cube'), overlay = file('color-overlay.mp4')
  const rows = Array.from({length:8},(_,i) => [i>>2,(i>>1)&1,i&1].join(' '))
  writeFileSync(local(lut),['TITLE "Swap R and B"','LUT_3D_SIZE 2',...rows,''].join('\n'),{flag:'wx'})
  const applied = await run({op:'applyLut',clipId:referenceClipId,lut,file:overlay})
  assert.equal((await ok('pr_verify',{jobId:applied.jobId})).exportMatch,true)
  const end = await read()
  assert.equal(end.active.id,first.active.id)
  assert.equal(end.active.end,seconds*2)
  assert.deepEqual(spans(track(end,'video',0)),original)
  assert.deepEqual(audioLayout(end),sound)
  const upper = spans(track(end,'video',1))
  assert.equal(upper.length,1)
  assert.equal(end.items.find(it => it.id===upper[0].itemId)?.name,basename(overlay))
  assert.deepEqual([upper[0].start,upper[0].end,upper[0].disabled],[0,seconds,false])
  const streams = (await ok('pr_media',{file:overlay})).streams
  assert.deepEqual(streams.map(s => s.codec_type),['video'])
  const final = await render('color-lut')
  const result = decode(local(final))
  const proof = {swapError:error(result.reference,baseline.reference,true),untouchedTarget:error(result.target,corrected.target),
    redBefore:baseline.reference[0][8],redAfter:result.reference[0][8],
    blueBefore:baseline.reference[0][14],blueAfter:result.reference[0][14]}
  assert.ok(proof.swapError.max<10 && proof.untouchedTarget.max<4 &&
    proof.redBefore[0]-proof.redBefore[2]>100 && proof.redAfter[2]-proof.redAfter[0]>100 &&
    proof.blueBefore[2]-proof.blueBefore[0]>100 && proof.blueAfter[0]-proof.blueAfter[2]>100,JSON.stringify(proof))
  const audio = audioProof(baseline.audio,result.audio)
  return {sequenceId:end.active.id,sources,before,matched,final,framesPerTake:frames,patches:palette.length,
    match:{jobId:match.jobId,analysis:match.analysis,settings,comparison},
    lut:{jobId:applied.jobId,lut,overlay,analysis:applied.analysis,proof,upper,original,sound,audio}}
}
