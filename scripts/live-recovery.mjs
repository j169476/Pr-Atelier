import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { workDir } from '../core/installation.mjs'
import { connect } from './client.mjs'
import { panel } from '../adapters/panel.mjs'
import { timelineMap } from '../core/timeline-map.mjs'
import { compareTimeline } from './compare-timeline.mjs'

// Start with the completed 0.6 generated speech demo. No footage required.
const initial=await panel()({action:'inspect'})
const original=path.relative(workDir,initial.state.project.path)
assert.match(original,/^Pr-Atelier-(?:Timeline-\d{13}-speech|Recovery-\d{13}-restored)\.prproj$/)
const local=name=>path.join(workDir,name)
const hash=file=>createHash('sha256').update(fs.readFileSync(local(file))).digest('hex')
const originalDigest=hash(original)
const id='Pr-Atelier-Recovery-'+Date.now()
const working=id+'-work.prproj', restored=id+'-restored.prproj'
const report={id,original,host:initial.state.version,jobs:[]}
const start=()=>connect(['--backend','panel','--root',workDir,'--preview','--write'])
let api=await start(),expected=original
async function read() {
  const r=await api.ok('pr_inspect')
  assert.equal(r.project.name,expected)
  return r
}
async function run(...operations) {
  const {revision}=await read()
  const events=[]
  const args=operations[0].op==='seek' ? {operations} : {operations,revision}
  const response=await api.client.callTool({name:'pr_run',arguments:args},undefined,
    {timeout:180000,onprogress:e=>events.push(e.progress)})
  const r=response.structuredContent
  assert.equal(r.status,'ok',JSON.stringify(r))
  assert.ok(events.length>=2)
  const op=operations[0]
  if(['copy','restoreCheckpoint'].includes(op.op)) expected=op.file
  const verify=await api.ok('pr_verify',{jobId:r.jobId})
  assert.equal(verify.matches,true,JSON.stringify(verify))
  report.jobs.push({op:op.op,jobId:r.jobId,events,changes:r.changes})
  console.log('OK',op.op,r.jobId)
  return r
}
async function frame(label) {
  const p=await api.call('pr_preview',{at:5})
  assert.equal(p.content[1]?.type,'image',p.content[0].text)
  const name=id+'-'+label+'.png'
  fs.writeFileSync(local(name),Buffer.from(p.content[1].data,'base64'),{flag:'wx'})
  return hash(name)
}
async function render(label) {
  const file=id+'-'+label+'.mp4'
  const {revision}=await read()
  const p=await api.ok('pr_export',{file,format:'mp4',revision})
  const r=await api.ok('pr_apply',{planId:p.planId,revision})
  assert.equal((await api.ok('pr_verify',{jobId:r.jobId})).exportMatch,true)
  report.jobs.push({op:'export',jobId:r.jobId})
  return local(file)
}
async function color() {
  const s=await read()
  const clipId=s.active.tracks.find(t=>t.kind==='video' && t.index===1).clips[1].id
  const fx=await api.ok('pr_effects',{clipId})
  const c=fx.components.find(c=>c.matchName==='AE.ADBE Lumetri')
  return {clipId,component:c.index,saturation:c.params[16].value}
}
const cues=async()=> (await api.ok('pr_caption_track',{track:0})).cues.map(c=>[c.start,c.end,c.hash])
try {
  console.log('START',id)
  report.ready=(await api.ok('pr_capabilities')).ready
  const s=await read()
  const t=await api.ok('pr_timeline')
  assert.equal(s.active.end,8.08)
  assert.equal(t.sourceFrames,202)
  assert.equal(t.links.length,4)
  assert.equal((await color()).saturation,20)
  await run({op:'copy',file:working})
  const info=await api.ok('pr_timeline')
  const before=await cues()
  const baseline=await render('before')
  const a=await frame('before')
  const snap=await run({op:'snapshot'})
  const {checkpointId,savedRevision}=snap.checkpoint
  report.checkpoint=snap.checkpoint
  assert.equal(hash(working),savedRevision)
  const edit=await run({op:'seek',at:5},{op:'marker',at:5,name:'Recovery test'})
  assert.equal((await read()).active.playhead,5)
  assert.equal(edit.changes.markers.after,edit.changes.markers.before+1)
  const {clipId,component}=await color()
  await run({op:'lumetri',clipId,component,settings:{saturation:85}})
  await run({op:'save'})
  assert.equal((await color()).saturation,85)
  const b=await frame('edited')
  assert.notEqual(a,b)
  const editedDigest=hash(working)
  assert.notEqual(editedDigest,savedRevision)
  await api.client.close()
  api=await start()
  const history=await api.ok('pr_history')
  assert.ok(history.checkpoints.some(c=>c.checkpointId===checkpointId))
  assert.equal((await api.ok('pr_history',{checkpointId})).verified,true)
  assert.equal((await api.ok('pr_job',{jobId:edit.jobId})).archived,true)
  assert.ok((await api.ok('pr_history',{kind:'jobs'})).jobs.some(j=>j.jobId===edit.jobId))
  assert.equal((await api.ok('pr_verify',{jobId:snap.jobId})).checkpointMatch,true)
  assert.ok((await api.ok('pr_route',{task:'recovery',technique:'checkpoint-recovery'})).matched)
  report.restart=true
  const recovery=await run({op:'restoreCheckpoint',file:restored,checkpointId})
  assert.equal(hash(restored),savedRevision)
  assert.equal(hash(working),editedDigest)
  const after=await api.ok('pr_timeline')
  assert.deepEqual(after.tracks,info.tracks)
  assert.deepEqual(after.links,info.links)
  assert.deepEqual(await cues(),before)
  assert.equal((await color()).saturation,20)
  assert.equal((await read()).active.markers.length,s.active.markers.length)
  const c=await frame('restored')
  assert.equal(a,c)
  report.frames={before:a,edited:b,restored:c}
  report.restored=recovery.files[0]
  report.saturation=[20,85,20]
  report.cues=before.length
  const final=await render('restored')
  const cmp=compareTimeline(baseline,final,timelineMap(202,{cuts:[97]}),25)
  assert.ok(cmp.maxFrameMAE<1 && cmp.audio.minCorrelation>0.99 && cmp.audio.maxAbsOffsetMs<=1)
  report.comparison=cmp
  assert.equal(hash(original),originalDigest)
  assert.equal(hash(working),editedDigest)
  report.originalAndEditedPreserved=true
  fs.writeFileSync(local(id+'-report.json'),JSON.stringify(report,null,2),{flag:'wx'})
  console.log('PASS',id,cmp.framesCompared,cmp.maxFrameMAE,cmp.audio.maxAbsOffsetMs)
} catch (err) {
  fs.writeFileSync(local(id+'-incomplete.json'),JSON.stringify({...report,error:err.message},null,2),{flag:'wx'})
  throw err
} finally { await api.client.close() }
