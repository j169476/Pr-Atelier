import test from 'node:test'
import assert from 'node:assert/strict'
import { contracts } from '../core/contracts.mjs'
import { expandFinishing, duckEnvelope, finishingPlan } from '../core/finishing.mjs'
import { guardEdits } from '../core/effects.mjs'

const revision='e'.repeat(64)
const target={track:{kind:'audio'},clip:{id:'a',start:5,end:10,speed:1,reversed:false}}
const op={op:'audioLevel',component:0,clipId:'a',effectRevision:revision}
const level={index:1,name:'级别',value:0.177827939,animated:false,keys:[],keyframable:true}
const data=(param=level)=>({effectRevision:revision,effects:{components:[
  {index:0,matchName:'Internal Volume Stereo',params:[{value:false},param]}]}})
const {validate}=contracts({backend:'panel',write:true})
const validateOp = o=>validate('pr_plan',{revision,operations:[o]})
test('stereo levels compile relative dB to guarded native effects. Invalid controls cannot erase keys',()=>{
  const native = expandFinishing({...op,deltaDb:-6},target,data())[0]
  validateOp(native)
  assert.equal(native.op,'setParam')
  assert.ok(Math.abs(20*Math.log10(native.value/level.value)+6)<1e-6)
  assert.throws(()=>expandFinishing({...op,deltaDb:4},target,data({...level,value:0.9})),{code:'VALUE'})
  assert.throws(()=>expandFinishing({...op,deltaDb:4},target,data({...level,animated:true})),{code:'ANIMATED'})
  assert.throws(()=>expandFinishing({...op,deltaDb:4},target,data({...level,value:0})),{code:'VALUE'})
  assert.throws(()=>expandFinishing({...op,deltaDb:4},target,data({...level,name:'Left'})),{code:'PARAM'})
  assert.throws(()=>expandFinishing({...op,deltaDb:4,effectRevision:'b'.repeat(64)},target,data()),{code:'STALE'})
  assert.throws(()=>expandFinishing(op,target,data()),{code:'INVALID_ARGUMENT'})
  assert.throws(()=>expandFinishing({...op,deltaDb:1,envelope:[]},target,data()),{code:'INVALID_ARGUMENT'})
  assert.throws(()=>validateOp({...op,deltaDb:13}))
})
test('speech auto duck trims spans to the clip, merges close ranges and uses clip time',()=>{
  const duck={deltaDb:-12,rampSeconds:0.25,spans:[{start:11,end:12},{start:8.3,end:11},{start:7,end:8},{start:3,end:6}]}
  validateOp({...op,duck})
  const e=duckEnvelope(target.clip,duck)
  assert.deepEqual(e.map(k=>[k.at,k.deltaDb]),[[0,-12],[1,-12],[1.25,0],[1.75,0],[2,-12],[5,-12]])
  const native=expandFinishing({...op,duck},target,data())[0]
  validateOp(native)
  assert.equal(native.keys.length,6)
  assert.equal(native.keys[2].value,level.value)
  assert.throws(()=>duckEnvelope(target.clip,{...duck,spans:[{start:2,end:3}]}),{code:'RANGE'})
  assert.throws(()=>duckEnvelope({start:0,end:200},{...duck,spans:Array.from({length:50},(_,i)=>({start:3*i,end:3*i+1}))}),{code:'SIZE'})
})
test('envelope obeys frame revision, speed and clip bounds in the existing keyframe guard',async()=>{
  const state={version:'24.5.0',active:{tracks:[{kind:'audio',clips:[target.clip]}]}}
  const host=async()=>data()
  const args={...op,envelope:[{at:0,deltaDb:0},{at:6,deltaDb:-3}]}
  const {native}=await finishingPlan(host,state,revision,args)
  await assert.rejects(guardEdits(host,native,state,revision),{code:'RANGE'})
  await assert.rejects(finishingPlan(host,{...state,version:'25.1.0'},revision,args),{code:'VERSION'})
})
test('Lumetri Basic Correction uses the component signature, label and section index together',()=>{
  const video={...target,track:{kind:'video'}}
  const params=[]
  params[2]={name:'基本校正'}
  params[3]={value:true}
  params[16]={...level,index:16,name:'饱和度',value:100}
  params[19]={...level,index:19,name:'曝光',value:0}
  const info={effectRevision:revision,effects:{components:[{index:0,matchName:'AE.ADBE Lumetri',params}]}}
  const grade={...op,op:'lumetri',settings:{saturation:80,exposure:-0.5}}
  validateOp(grade)
  assert.deepEqual(expandFinishing(grade,video,info).map(p=>[p.param,p.value]),[[16,80],[19,-0.5]])
  params[16].name='Contrast'
  assert.throws(()=>expandFinishing(grade,video,info),{code:'PARAM'})
  assert.throws(()=>validateOp({...grade,settings:{}}))
  assert.throws(()=>validateOp({...grade,settings:{lut:'unsafe'}}))
  assert.throws(()=>validateOp({...grade,settings:{exposure:6}}))
})
