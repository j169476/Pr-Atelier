import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../core/session.mjs'
import { mock } from '../adapters/mock.mjs'
import { finishingPlan } from '../core/finishing.mjs'
import { bindRun } from '../core/execution.mjs'

const session=(host=mock(),backend='mock')=>{
  const s=createSession({host,backend,write:true})
  const call=async(name,args)=>(await s.invoke(name,args)).data
  return {read:()=>call('pr_inspect',{}),run:(...operations)=>call('pr_run',{operations}),call}
}

test('frame steps use timebase, clamp to picture and reject a zero step',async()=>{
  const {read,run}=session()
  for(const [frames,expected] of [[5,5],[-2,3],[110,99],[-110,0]]) {
    const r=await run({op:'step',frames})
    assert.equal(r.edits[0].frame,expected)
    assert.equal((await read()).active.playhead,expected/25)
  }
  assert.equal((await run({op:'step',frames:0})).code,'RANGE')
  assert.equal((await run({op:'step',frames:2},{op:'save'})).code,'CONFLICT')
})

test('selection by index, additive IDs and clearing use the actual JSX bridge',async()=>{
  const {read,run}=session()
  const [v,a]=(await read()).active.tracks.flatMap(t=>t.clips)
  const byIndex={op:'select',kind:'video',track:0,index:0}
  assert.deepEqual((await run(byIndex)).edits[0].clipIds,[v.id])
  assert.deepEqual((await run({op:'select',clipIds:[a.id],add:true})).edits[0].clipIds,[v.id,a.id])
  assert.equal((await run({...byIndex,index:1})).code,'CLIP')
  assert.equal((await run({...byIndex,clipIds:[a.id]})).code,'INVALID_ARGUMENT')
  assert.deepEqual((await run({op:'select',clipIds:[]})).edits[0].clipIds,[])
  assert.equal((await read()).active.tracks.some(t=>t.clips.some(c=>c.selected)),false)
})

test('pause can follow play without a synchronous inspection during playback',async()=>{
  const base=mock()
  const calls=[]
  const host=async req=>{
    calls.push(req.action)
    if(req.action!=='execute')return base(req)
    const {projectPath,sequenceId,op}=req.operations[0]
    const snap=await base({action:'inspect'})
    assert.equal(projectPath,snap.state.project.path)
    assert.equal(sequenceId,snap.state.active.id)
    return {...snap,completed:1,receipt:{op,sequenceId}}
  }
  const {run}=session(host,'panel')
  assert.equal((await run({op:'play'})).status,'ok')
  calls.length=0
  assert.equal((await run({op:'pause'})).status,'ok')
  assert.deepEqual(calls,['execute'])
})

test('one selected clip of the right kind binds a command, explicit IDs win',async()=>{
  const revision='f'.repeat(64)
  const clips=[{id:'one',selected:true},{id:'two',selected:true}]
  const state={active:{tracks:[{kind:'video',clips},{kind:'audio',clips:[{id:'a',selected:true}]}]}}
  const bind=op=>bindRun({operations:[op]},{state,revision},{})
  await assert.rejects(bind({op:'applyLut'}),{code:'CLIP'})
  assert.equal((await bind({op:'normalizeAudio'})).operations[0].clipId,'a')
  assert.equal((await bind({op:'matchColor',clipId:'two'})).operations[0].clipId,'two')
  clips[1].selected=false
  assert.equal((await bind({op:'matchColor'})).operations[0].clipId,'one')
})

test('Lumetri is attached only if absent and no specific instance was requested',async()=>{
  const revision='c'.repeat(64), effectRevision='e'.repeat(64)
  const state={version:'24.5.0',active:{tracks:[{kind:'video',clips:[{id:'v'}]}]}}
  const settings={exposure:0.3}
  const op={op:'lumetri',clipId:'v',effectRevision,settings}
  const components=[]
  const host=async req=>req.action==='catalog'?{names:['Lumetri 颜色']}:{effectRevision,effects:{components}}
  const p=await finishingPlan(host,state,revision,op)
  assert.deepEqual(p.native,[{op:'addEffect',clipId:'v',name:'Lumetri 颜色'}])
  assert.deepEqual(p.settings,settings)
  await assert.rejects(finishingPlan(host,state,revision,{...op,component:0}),{code:'PARAM'})
  const params=[]
  params[2]={name:'Basic Correction'}
  params[3]={value:true}
  params[19]={index:19,name:'Exposure',value:0,keys:[]}
  components.push({index:0,matchName:'AE.ADBE Lumetri',params})
  assert.equal((await finishingPlan(host,state,revision,op)).native[0].param,19)
  components.push({...components[0],index:1})
  await assert.rejects(finishingPlan(host,state,revision,op),{code:'PARAM'})
  assert.equal((await finishingPlan(host,state,revision,{...op,component:1})).native[0].component,1)
})

test('LUT placement refuses a covered or muted upper track before rendering',async()=>{
  const clip={id:'v',start:2,end:4}
  const tracks=[{kind:'video',index:0,clips:[clip]},{kind:'video',index:1,clips:[{start:3,end:5}]},
    {kind:'video',index:2,clips:[],muted:true}]
  const state={version:'24.5.0',active:{tracks}}
  await assert.rejects(finishingPlan(assert.fail,state,'r',{op:'applyLut',clipId:'v'}),{code:'TRACK'})
})
