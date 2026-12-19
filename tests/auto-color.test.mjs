import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { workspace } from '../core/workspace.mjs'
import { matchColor, planLut } from '../core/auto-color.mjs'

const ws = workspace(fs.mkdtempSync(path.join(os.tmpdir(),'pr-grade-')))
const local = file => path.join(ws.root,file)
const video = local('调色 素材.mp4')
const lut = "子目录/look's [R,B];1.cube"
const mediaPath = async () => video
const ff = args => execFileSync('ffmpeg',['-v','error','-nostdin','-n',...args],{windowsHide:true,timeout:30000})
const clip = (id,sourceIn,sourceOut) => ({id,sourceIn,sourceOut,start:12,end:12+(sourceOut-sourceIn),speed:1,reversed:false})
const makeState = (clips,rate=25) => ({active:{ticksPerFrame:String(Math.round(254016000000/rate)),tracks:[
  {kind:'video',index:0,clips},{kind:'audio',index:0,clips:[clip('sound',0,4)]}
]}})
const state = makeState([clip('target',1,2),clip('reference',2,3),clip('same',1,2)])
const match = {op:'matchColor',clipId:'target',referenceClipId:'reference'}
const apply = {op:'applyLut',clipId:'reference',lut,file:'子目录/调色 输出.mp4'}
const grade = (op={},args={}) => matchColor({state,op:{...match,...op},mediaPath,...args})
const plan = (op={},args={}) => planLut({state,op:{...apply,...op},ws,mediaPath,...args})
const table = ['# swap red and blue','TITLE "test"','LUT_3D_SIZE 2','DOMAIN_MIN 0 0 0','DOMAIN_MAX 1 1 1',
  '0 0 0','0 0 1','0 1 0','0 1 1','1 0 0','1 0 1','1 1 0','1 1 1 # white'].join('\r\n')

before(() => {
  fs.mkdirSync(local('子目录'))
  fs.writeFileSync(local(lut),'\ufeff'+table)
  const colors = ['blue','0x606060','0xd99077','green']
  const inputs = colors.flatMap(c => ['-f','lavfi','-i','color='+c+':s=160x90:r=25:d=1'])
  ff([...inputs,'-f','lavfi','-i','sine=frequency=440:sample_rate=48000:d=4',
    '-filter_complex','[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0,negate=enable=eq(n\\,37)[v]',
    '-map','[v]','-map','4:a','-c:v','libx264','-crf','10','-pix_fmt','yuv420p','-c:a','aac',video])
})
after(() => fs.rmSync(ws.root,{recursive:true,force:true}))

test('matches the two trimmed source ranges, rejecting a flash frame and unrelated handles', async () => {
  const result = await grade()
  assert.deepEqual(result.sources,[video,video])
  const {target,reference,strength} = result.analysis
  assert.equal(strength,1)
  assert.equal(target.sampleTimes.length,5)
  assert.ok(target.sampleTimes.every(t => t >= 1 && t < 2))
  assert.ok(reference.sampleTimes.every(t => t >= 2 && t < 3))
  assert.ok(Math.abs(target.luma-96/255) < 0.02)
  assert.ok(reference.luma > target.luma && reference.saturation > target.saturation)
  const {exposure,temperature,tint,saturation} = result.settings
  assert.ok(exposure > 0 && exposure <= 2)
  assert.ok(temperature > 0 && temperature <= 40)
  assert.ok(tint > 0 && tint <= 40)
  assert.ok(saturation > 100 && saturation <= 170)
  assert.ok(!JSON.stringify(result.analysis).includes(ws.root))
})

test('strength blends around neutral controls and identical sources produce a neutral correction', async () => {
  const neutral = {exposure:0,temperature:0,tint:0,saturation:100}
  const same = await grade({referenceClipId:'same'})
  assert.deepEqual(same.settings,neutral)
  const full = await grade(), half = await grade({strength:0.5})
  for (const name of Object.keys(neutral)) {
    assert.ok(Math.abs(half.settings[name]-(full.settings[name]+neutral[name])/2) < 1e-4)
  }
})

test('a nontrivial cube renders the selected source frames at native dimensions without audio', async () => {
  const result = await plan()
  assert.deepEqual(result.sources,[video,local(lut)])
  assert.equal(result.analysis.lutSize,2)
  assert.equal(result.analysis.frames,25)
  assert.equal(result.analysis.sourceIn,2)
  assert.equal(result.analysis.start,12)
  const output = local(apply.file)
  assert.equal(fs.existsSync(output),false)
  const receipt = await result.render()
  assert.deepEqual(receipt,{file:apply.file,frames:25,duration:1,bytes:fs.statSync(output).size})
  const {streams} = JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',output],{windowsHide:true}))
  assert.equal(streams.length,1)
  assert.equal(streams[0].codec_name,'h264')
  assert.equal(streams[0].width,160)
  assert.equal(streams[0].height,90)
  assert.equal(Number(streams[0].nb_frames),25)
  const rgb = ff(['-i',output,'-vf','scale=1:1:flags=area,format=rgb24','-f','rawvideo','pipe:1'])
  assert.equal(rgb.length,25*3)
  for (let i=0; i<rgb.length; i+=3) {
    const expected = [119,144,217]
    for (let c=0;c<3;c++) assert.ok(Math.abs(rgb[i+c]-expected[c]) < 8,JSON.stringify([...rgb.subarray(i,i+3)]))
  }
  await assert.rejects(result.render(),{code:'EXISTS'})
  assert.ok(!fs.readdirSync(local('子目录')).some(x => x.startsWith('.pr-lut-')))
})

test('a single frame from a fractional-rate source stays one frame and follows the sequence clock',async () => {
  const ntsc = local('ntsc.mp4'), fps = 30000/1001
  ff(['-f','lavfi','-i','testsrc2=s=160x90:r=30000/1001','-frames:v','30','-c:v','libx264',ntsc])
  const range = makeState([clip('reference',7/fps,8/fps)],fps)
  const result = await plan({file:'frame.mp4'},{state:range,mediaPath:async () => ntsc})
  assert.equal(result.analysis.frames,1)
  assert.equal(result.analysis.fps,fps)
  assert.equal((await result.render()).frames,1)
  const resampled = await plan({file:'resampled.mp4'},{state:makeState([clip('reference',2,3)],30)})
  assert.equal((await resampled.render()).frames,30)
})

test('a normalized identity cube retains tagged Rec.709 media color and sequence timing',async () => {
  const tagged = local('tagged.mp4')
  ff(['-f','lavfi','-i','color=0xE74522:s=160x90:r=25:d=1','-vf','setparams=colorspace=bt709:color_trc=bt709:color_primaries=bt709','-c:v','libx264','-colorspace','bt709',
    '-color_trc','bt709','-color_primaries','bt709',tagged])
  const rows = Array.from({length:8},(_,i) => [i&1,(i>>1)&1,i>>2].join(' '))
  fs.writeFileSync(local('identity.cube'),['LUT_3D_SIZE 2','LUT_3D_INPUT_RANGE 0.0 1.0',...rows].join('\n'))
  const p = await plan({file:'identity.mp4',lut:'identity.cube'},
    {state:makeState([clip('reference',0,1)]),mediaPath:async () => tagged})
  const receipt = await p.render()
  assert.equal(receipt.frames,25)
  const color = file => [...ff(['-i',file,'-frames:v','1','-vf','scale=1:1:flags=area,format=rgb24','-f','rawvideo','pipe:1'])]
  const original = color(tagged), output = color(local('identity.mp4'))
  assert.ok(output.every((v,i) => Math.abs(v-original[i]) < 5),JSON.stringify({original,output}))
  const tags = file => JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=color_space,color_transfer,color_primaries',
    '-of','json',file],{windowsHide:true})).streams[0]
  assert.deepEqual(tags(tagged),{color_space:'bt709',color_transfer:'bt709',color_primaries:'bt709'})
  assert.deepEqual(tags(local('identity.mp4')),tags(tagged))
})

test('malformed tables, non-workspace paths and existing output are rejected at planning',async () => {
  for (const invalid of ['../outside.cube',local(lut),'missing.cube','missing.png']) {
    await assert.rejects(plan({lut:invalid}),{code:'PATH'})
  }
  await assert.rejects(plan({file:'调色 素材.mp4'}),{code:'EXISTS'})
  await assert.rejects(plan({file:'new.wav'}),{code:'EXTENSION'})
  for (const malformed of ['LUT_1D_SIZE 2\n0 0 0\n1 1 1',table.replace('2','66'),table.replace('1 1 1 # white',''),
    table.replace('0 1 1','0 NaN 1'),table+'\n0 1 0',table.replace('DOMAIN_MIN 0','DOMAIN_MIN -1')]) {
    fs.writeFileSync(local('bad.cube'),malformed)
    await assert.rejects(plan({lut:'bad.cube',file:'bad.mp4'}),{code:'LUT'})
    assert.equal(fs.existsSync(local('bad.mp4')),false)
  }
})

test('bad clip selection, unsupported motion, invalid strength and source bounds fail before publication', async () => {
  await assert.rejects(grade({clipId:'sound'}),{code:'TRACK'})
  await assert.rejects(grade({clipId:'reference'}),{code:'CLIP'})
  await assert.rejects(grade({strength:1.01}),{code:'RANGE'})
  await assert.rejects(grade({strength:-1}),{code:'RANGE'})
  await assert.rejects(grade({}, {mediaPath:async () => 'https://example.invalid/video.mp4'}),{code:'MEDIA'})
  for (const [change,code] of [[{reversed:true},'SPEED'],[{speed:0.5},'SPEED'],[{sourceOut:5},'RANGE'],[{end:12.5},'TIME']]) {
    const altered = makeState([{...clip('reference',2,3),...change}])
    await assert.rejects(plan({file:'blocked.mp4'},{state:altered}),{code})
  }
})

test('render rechecks inputs and cancellation, preserving a concurrent output', async () => {
  fs.writeFileSync(local('changing.cube'),table)
  const modified = await plan({lut:'changing.cube',file:'stale.mp4'})
  fs.appendFileSync(local('changing.cube'),'\n# changed')
  await assert.rejects(modified.render(),{code:'STALE'})
  assert.equal(fs.existsSync(local('stale.mp4')),false)
  const raced = await plan({file:'other.mp4'})
  fs.writeFileSync(local('other.mp4'),'owned')
  await assert.rejects(raced.render(),{code:'EXISTS'})
  assert.equal(fs.readFileSync(local('other.mp4'),'utf8'),'owned')
  const controller = new AbortController()
  const cancelled = await plan({file:'cancelled.mp4'},{signal:controller.signal})
  controller.abort()
  await assert.rejects(cancelled.render(),{name:'AbortError'})
  assert.equal(fs.existsSync(local('cancelled.mp4')),false)
})
