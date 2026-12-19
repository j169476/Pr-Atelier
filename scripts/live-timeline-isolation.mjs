// Follow-up for live-timeline.mjs. Only operate on a completed demo and a
// fresh sibling. A successful split should leave editable, independent effects.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { connect } from './client.mjs'
import { panel } from '../adapters/panel.mjs'
import { workDir } from '../core/installation.mjs'

const host=panel()
const initial=await host({action:'inspect'})
const source=initial.state.project.path
assert.equal(path.dirname(source),workDir)
const file=path.basename(source)
assert.match(file,/^Pr-Atelier-Timeline-\d{13}-speech\.prproj$/)
const prefix=file.slice(0,-'speech.prproj'.length)
const report=JSON.parse(fs.readFileSync(path.join(workDir,prefix+'report.json')))
assert.equal(report.id+'-',prefix)
assert.equal(report.sourceUnchanged,true)
const hash=()=>createHash('sha256').update(fs.readFileSync(source)).digest('hex')
const beforeHash=hash()
const next=prefix+'isolation-'+Date.now()
const copy=next+'.prproj'
const {ok,client}=await connect(['--backend','panel','--root',workDir,'--preview','--write'])
const jobs=[]
async function read(name) {
  const snap=await ok('pr_inspect')
  assert.equal(snap.project.name,name)
  return snap
}
async function submit(name,op,revision) {
  const current=await read(name)
  if (revision) assert.equal(current.revision,revision)
  const plan=await ok('pr_plan',{revision:current.revision,operations:[op]})
  const result=await ok('pr_apply',{planId:plan.planId,revision:current.revision})
  assert.equal((await ok('pr_verify',{jobId:result.jobId})).matches,true)
  jobs.push({op:op.op,jobId:result.jobId})
}
async function effects(name) {
  const snap=await read(name)
  const clips=snap.active.tracks.find(x=>x.kind==='video' && x.index===1).clips
  assert.equal(clips.length,2)
  const readings=[]
  for(const {id} of clips) {
    const fx=await ok('pr_effects',{clipId:id})
    assert.equal(fx.revision,snap.revision)
    const color=fx.components.find(c=>c.matchName==='AE.ADBE Lumetri')
    readings.push({clipId:id,component:color.index,effectRevision:fx.effectRevision,saturation:color.params[16].value})
  }
  return {readings,revision:snap.revision,values:readings.map(r=>r.saturation)}
}
try {
  const original=await ok('pr_timeline')
  assert.equal(original.sourceFrames,report.speech.map.totalFrames)
  const {sequenceId}=original
  const before=await effects(file)
  assert.deepEqual(before.values,[20,20])
  await submit(file,{op:'copy',file:copy},before.revision)
  await submit(copy,{op:'openSequence',sequenceId})
  assert.deepEqual((await ok('pr_timeline')).tracks,original.tracks)
  const snap=await effects(copy)
  assert.deepEqual(snap.values,before.values)
  const {clipId,component,effectRevision}=snap.readings[1]
  await submit(copy,{op:'lumetri',clipId,component,effectRevision,settings:{saturation:65}},snap.revision)
  await submit(copy,{op:'save'})
  const after=await effects(copy)
  assert.deepEqual(after.values,[20,65])
  const {revision}=await read(copy)
  await host({action:'execute',revision,operations:[{op:'openRevision',path:source,sequenceId}]})
  await submit(file,{op:'openSequence',sequenceId})
  const restored=await ok('pr_timeline')
  assert.deepEqual(restored,original)
  const back=await effects(file)
  assert.deepEqual(back.values,before.values)
  assert.equal(hash(),beforeHash)
  const result={source:file,copy,jobs,before:before.values,after:after.values,restored:back.values,sourceUnchanged:true}
  fs.writeFileSync(path.join(workDir,next+'.json'),JSON.stringify(result,null,2),{flag:'wx'})
  console.log('PASS',next,result)
} finally { await client.close() }
