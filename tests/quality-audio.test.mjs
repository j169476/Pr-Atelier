import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { quality } from '../core/quality.mjs'
import { createSession } from '../core/session.mjs'
import { workspace } from '../core/workspace.mjs'

const original = '原始 声道.flac'
let ws, session
const ffmpeg = (...args) => execFileSync('ffmpeg',['-nostdin','-v','error','-n',...args],
  {cwd:ws.root,windowsHide:true,timeout:30000})
const invoke = async args => (await session.invoke('pr_quality',args)).data
async function compare(file,options={},range={}) {
  const result = await invoke({file,audioReference:{file:original,...options},...range})
  assert.equal(result.status,'ok',JSON.stringify(result))
  return result.audioComparison
}

before(()=>{
  ws = workspace(fs.mkdtempSync(path.join(os.tmpdir(),'pr-quality-audio-')))
  session = createSession({backend:'panel',ws,write:false,preview:false,
    host:async()=>{ throw Error('Comparison must not call Premiere.') }})
  const source = 'aevalsrc=0.18*sin(2*PI*(137*t+91*t*t))|0.15*sin(2*PI*(341*t+47*t*t)):s=48000:d=4'
  ffmpeg('-f','lavfi','-i',source,'-c:a','flac',original)
  const filtered = (file,filter,...args)=>ffmpeg('-i',original,'-af',filter,...args,file)
  filtered('clean.wav','anull')
  filtered('delayed.m4a','adelay=1024S:all=1','-c:a','aac','-b:a','192k')
  filtered('early.wav','atrim=start_sample=960')
  filtered('damaged.wav',"aeval=val(0)|'if(between(t,1,1.5),0,if(between(t,2.5,3),0.2*sin(2*PI*820*t),val(1)))'")
  filtered('edges.wav',"volume=0.3:enable='lt(t,0.3)+gte(t,3.7)'")
  filtered('silent.wav','volume=0')
  filtered('mono.wav','pan=mono|c0=c0')
  filtered('brief.wav','atrim=end=0.015')
  filtered('sparse.wav',"volume=0:enable='lt(t,1.78)+gte(t,1.93)'")
  ffmpeg('-i','sparse.wav','-af','adelay=50:all=1','sparse-delay.wav')
  const mono = (file,expression)=>ffmpeg('-f','lavfi','-i',"aevalsrc='"+expression+"':s=24000:d=2",file)
  mono('head.wav','0.2*sin(2*PI*(137*t+15000*t*t))*lt(t,0.04)')
  mono('wrong-head.wav','0.2*sin(2*PI*3900*t)*lt(t,0.04)')
  mono('periodic.wav','0.2*sin(2*PI*2400*t)')
  mono('quiet-mono.wav','0')
  ffmpeg('-i','head.wav','-af','areverse','tail.wav')
  ffmpeg('-i','wrong-head.wav','-af','areverse','wrong-tail.wav')
  for (const id of ['head','tail','periodic']) ffmpeg('-i',id+'.wav','-af','adelay=481S:all=1',id+'-delay.wav')
  ffmpeg('-f','lavfi','-i','color=black:s=16x16:r=25:d=4','-i',original,'-c:a','aac','-c:v','libx264','export.mp4')
  ffmpeg('-f','lavfi','-i','color=blue:s=16x16:r=1:d=3','-c:v','libx264','no-audio.mp4')
})
after(()=>{if (ws) fs.rmSync(ws.root,{recursive:true,force:true})})

test('optional full scan keeps ordinary quality results and returns both sides of each edit in absolute seconds',async()=>{
  const args = {file:'clean.wav',start:0.4,end:3.8}
  const raw = await invoke(args)
  assert.ok(!('audioComparison' in raw))
  const {audioComparison:r,...rest} = await invoke({...args,audioReference:{file:original,cuts:[1,1.2,2]}})
  assert.deepEqual(rest,raw)
  assert.equal(r.matches,true)
  assert.equal(r.delayMs,0)
  assert.equal(r.blocks,34)
  assert.equal(r.count,0)
  assert.deepEqual(r.windows.map(w=>[w.side,w.start,w.end]),[
    ['head',0.4,0.9],['before',0.5,1],['after',1,1.2],['before',1,1.2],
    ['after',1.2,1.7],['before',1.5,2],['after',2,2.5],['tail',3.3,3.8]])
  assert.ok(r.windows.every(w=>w.channels.length===2 && w.channels.every(c=>c.correlation>0.999)))
})

test('one fixed AAC delay is measured in both directions and disallowing it exposes a mismatch',async()=>{
  const delayed = await compare('delayed.m4a',{cuts:[1,3]},{end:4})
  assert.equal(delayed.delayMs,21.333333)
  assert.ok(delayed.support>0)
  assert.equal(delayed.matches,true,JSON.stringify(delayed))
  const strict = await compare('delayed.m4a',{toleranceMs:0},{end:4})
  assert.equal(strict.delayMs,0)
  assert.equal(strict.matches,false)
  const early = await compare('early.wav',{}, {start:0.25,end:3.75})
  assert.equal(early.delayMs,-20)
  assert.equal(early.matches,true)
  const sparse = await compare('sparse-delay.wav',{file:'sparse.wav'},{end:4})
  assert.equal(sparse.delayMs,50)
  assert.equal(sparse.matches,true)
})

test('visual evidence and intent labels coexist with a decoded MP4 audio comparison',async()=>{
  const pixels = createSession({backend:'panel',ws,write:false,preview:true})
  const {data,image} = await pixels.invoke('pr_quality',{file:'export.mp4',audioReference:{file:original},
    intentRanges:[{type:'black',label:'Fade',start:0,end:4}],evidence:{}})
  assert.equal(data.status,'ok')
  assert.ok(image.length>0 && data.evidence.rows.length>0 && data.intentMatches.length>0)
  assert.equal(data.audioComparison.matches,true)
})

test('delay estimation sees short isolated sounds at either boundary without masking missing or wrong audio',async()=>{
  for (const side of ['head','tail']) {
    const ref = {file:side+'.wav',toleranceMs:50}
    const r = await compare(side+'-delay.wav',ref,{end:2})
    assert.equal(r.delayMs,20.041667,JSON.stringify(r))
    assert.ok(r.support>0)
    assert.equal(r.matches,true)
    assert.equal(r.windows.find(w=>w.side===side).state,'match')
    for (const file of ['quiet-mono.wav','wrong-'+side+'.wav']) {
      const bad = await compare(file,ref)
      assert.equal(bad.matches,false)
      assert.equal(bad.windows.find(w=>w.side===side).state,'mismatch')
      assert.equal(bad.support,0)
    }
  }
})

test('2.4 kHz at 24 kHz cannot disappear between probe samples, and a periodic lag can be ambiguous',async()=>{
  const r = await compare('periodic-delay.wav',{file:'periodic.wav'},{end:2})
  assert.ok(r.probes>0 && r.support>0)
  assert.equal(r.matches,true)
  assert.equal(r.delayMs,20.041667)
  const interior = await compare('periodic-delay.wav',{file:'periodic.wav'},{start:0.25,end:1.75})
  assert.ok(interior.support>0)
  assert.equal(interior.delayAmbiguous,true)
})

test('same-path replacement is decoded again and single-channel dropouts and different audio are localized',async()=>{
  const copy = file=>fs.copyFileSync(path.join(ws.root,file),path.join(ws.root,'repeat.wav'))
  copy('clean.wav')
  assert.equal((await compare('repeat.wav')).matches,true)
  copy('damaged.wav')
  const r = await compare('repeat.wav',{cuts:[1,1.5,2.5,3]})
  assert.equal(r.matches,false)
  assert.equal(r.delayMs,0)
  assert.deepEqual(r.intervals,[
    {channel:1,state:'dropout',start:1,end:1.5},{channel:1,state:'different',start:2.5,end:3}])
  assert.deepEqual(r.windows.map(w=>w.state),[
    'match','match','mismatch','mismatch','match','match','mismatch','mismatch','match','match'])
  assert.ok(r.windows.every(w=>w.channels[0].state==='match'))
  assert.equal(r.windows[2].channels[1].correlation,null)
  assert.equal((await compare('clean.wav')).matches,true)
})

test('head/tail level changes, silence in either direction, short windows and missing reference coverage are explicit',async()=>{
  const edges = await compare('edges.wav',{windowSeconds:0.15})
  assert.equal(edges.matches,false)
  assert.ok(edges.windows.every(w=>w.channels.every(c=>c.state==='level')))
  const quiet = await compare('silent.wav')
  assert.equal(quiet.matches,false)
  assert.equal(quiet.intervals[0].state,'dropout')
  assert.equal((await compare('clean.wav',{file:'silent.wav'})).intervals[0].state,'unexpectedAudio')
  fs.copyFileSync(path.join(ws.root,'silent.wav'),path.join(ws.root,'quiet.wav'))
  const silent = await compare('quiet.wav',{file:'silent.wav'})
  assert.equal(silent.matches,null)
  assert.equal(silent.blocks,silent.quietBlocks)
  assert.ok(silent.windows.every(w=>w.state==='quiet'))
  const short = await compare('clean.wav',{cuts:[1,1.01]})
  assert.equal(short.matches,null)
  assert.equal(short.windows[2].state,'short')
  const missing = await compare('clean.wav',{file:'brief.wav'})
  assert.equal(missing.matches,null)
  assert.equal(missing.coverage.complete,false)
  assert.equal(missing.windows.at(-1).state,'short')
  assert.equal((await compare('brief.wav')).matches,null)
})

test('comparison guards workspace inputs, streams, thresholds, cut order, cancellation and file identity',async()=>{
  for (const [opts,code,file='clean.wav'] of [
    [{file:'../out.wav'},'PATH'],[{file:'missing.wav'},'PATH'],[{file:'bad.txt'},'MEDIA'],
    [{file:'clean.wav'},'INVALID_ARGUMENT'],[{file:'no-audio.mp4'},'AUDIO'],[{},'AUDIO','no-audio.mp4'],
    [{file:'mono.wav'},'AUDIO'],[{cuts:[0]},'RANGE'],[{cuts:[4]},'RANGE'],[{cuts:[2,1]},'RANGE'],
    [{cuts:[1,1]},'RANGE'],[{cuts:Array(101).fill(1)},'INVALID_ARGUMENT'],
    [{windowSeconds:0},'INVALID_ARGUMENT'],[{toleranceMs:101},'INVALID_ARGUMENT'],
    [{toleranceMs:'50;bad'},'INVALID_ARGUMENT'],[{bogus:true},'INVALID_ARGUMENT']
  ]) {
    const r = await invoke({file,audioReference:{file:original,...opts}})
    assert.equal(r.code,code,JSON.stringify({opts,r}))
  }
  const args = {file:'clean.wav',audioReference:{file:original}}
  await assert.rejects(quality(ws,args,AbortSignal.abort()),{name:'AbortError'})
  const pending = quality(ws,args)
  const changed = new Date(Date.now()+3000)
  fs.utimesSync(path.join(ws.root,original),changed,changed)
  await assert.rejects(pending,{code:'STALE'})
})
