import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSession } from '../core/session.mjs'
import { mock } from '../adapters/mock.mjs'
import { connect } from '../scripts/client.mjs'
import { jobJournal } from '../core/job-journal.mjs'
import { workspace } from '../core/workspace.mjs'
import { execution } from '../core/execution.mjs'

function temp(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pr-direct-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return workspace(root)
}
function client(options) {
  const api=createSession({backend:'panel',write:true,...options})
  return async (name,args,signal,notify)=>(await api.invoke(name,args,signal,notify)).data
}

test('stdio pr_run binds revisions, executes once and reports progress without a separate plan',async t=>{
  const api=await connect(['--write'])
  t.after(()=>api.client.close())
  const {revision}=await api.ok('pr_inspect')
  const notes=[]
  const result=await api.client.callTool({name:'pr_run',arguments:{operations:[
    {op:'seek',at:2},{op:'marker',at:2,name:'cut'}
  ]}},undefined,{onprogress:p=>notes.push(p)})
  const r=result.structuredContent
  assert.equal(r.status,'ok',r.message)
  assert.equal(r.completed,2)
  // Fast mock calls can coalesce with the response in the SDK stdio reader.
  assert.ok(notes.length && notes.every((p,i)=>p.progress===i+1 && p.message.includes(r.jobId)))
  assert.equal((await api.ok('pr_job',{jobId:r.jobId})).progress.stage,'done')
  assert.equal(r.changes.markers.after,1)
  assert.equal((await api.ok('pr_inspect')).active.playhead,2)
  const stale=await api.call('pr_run',{revision,operations:[{op:'seek',at:1}]})
  assert.equal(stale.structuredContent.code,'STALE')
  assert.equal((await api.call('pr_run',{operations:[{op:'seek',at:1,typo:2}]})).isError,true)
  assert.equal((await api.ok('pr_inspect')).active.playhead,2)
})

test('native controls work outside the workspace, saving and read-only attempts stay scoped',async t=>{
  const ws=temp(t),host=mock()
  const run=client({ws,host})
  const actions={operations:[{op:'seek',at:3}]}
  assert.equal((await run('pr_run',actions)).status,'ok')
  assert.equal((await run('pr_run',{operations:[{op:'save'}]})).code,'SCOPE')
  assert.equal((await client({ws,host,write:false})('pr_run',actions)).code,'UNAVAILABLE')
  assert.equal((await run('pr_inspect')).active.playhead,3)
})

test('snapshot and restore survive restart, stay independent and select the correct sequence',async t=>{
  const ws=temp(t),file=path.join(ws.root,'work.prproj')
  fs.writeFileSync(file,'saved project')
  let state={version:'24.5.0',project:{name:'work.prproj',path:file},sequences:[{id:'aa'}],items:[],
    active:{name:'edit',id:'aa',tracks:[],markers:[],end:4,ticksPerFrame:10160640000}}
  let revision='e'.repeat(64)
  const host=async req=>{
    if(req.action==='execute') {
      assert.deepEqual(req.operations.map(o=>o.op),['openRevision','openSequence'])
      assert.ok(req.operations.every(o=>o.sequenceId==='aa'))
      state={...state,project:{name:'new.prproj',path:req.operations[0].path}}
      revision='f'.repeat(64)
      return {state,revision,completed:2}
    }
    return {revision,state}
  }
  const api=client({host,ws})
  const p=await api('pr_checkpoint',{revision})
  assert.equal(p.operations[0].op,'snapshot')
  assert.deepEqual(fs.readdirSync(ws.root),['work.prproj'])
  fs.writeFileSync(file,'second version')
  assert.equal((await api('pr_apply',{planId:p.planId,revision})).code,'STALE')
  const result=await api('pr_run',{operations:[{op:'snapshot'}]})
  assert.equal(result.status,'ok',result.message)
  const {checkpointId}=result.checkpoint
  fs.writeFileSync(file,'manual edits')
  const again=client({host,ws})
  const offline=client({ws,write:false,host:async()=>{throw Error('offline')}})
  assert.equal((await offline('pr_history')).checkpoints[0].checkpointId,checkpointId)
  assert.equal((await offline('pr_history',{checkpointId})).verified,true)
  const restored=await again('pr_run',{operations:[{op:'restoreCheckpoint',checkpointId,file:'new.prproj'}]})
  assert.equal(restored.status,'ok',restored.message)
  assert.equal(fs.readFileSync(file,'utf8'),'manual edits')
  assert.equal(fs.readFileSync(state.project.path,'utf8'),'second version')
  const id={jobId:restored.jobId}
  const later=client({host,ws})
  assert.equal((await later('pr_verify',id)).matches,true)
  assert.equal((await later('pr_job',id)).result.changes.projectChanged,true)
  assert.equal((await later('pr_history',{kind:'jobs'})).total,3)
  fs.writeFileSync(state.project.path,'changed')
  assert.equal((await later('pr_verify',id)).matches,false)
})

test('interruption after dispatch exposes job ID and stage, including after a restart',async t=>{
  const ws=temp(t),read=mock()
  let executions=0
  const host=async req=>{
    if(req.action!=='execute') return read(req)
    executions++
    throw Object.assign(Error('client lost'),{code:'UNCONFIRMED'})
  }
  const r=await client({host,ws})('pr_run',{operations:[{op:'marker',name:'private words',at:1}]})
  assert.equal(r.code,'UNCONFIRMED')
  assert.ok(r.jobId)
  const b=client({host,ws}),id={jobId:r.jobId}
  const result=await b('pr_job',id)
  assert.equal(result.progress.stage,'dispatched')
  assert.doesNotMatch(JSON.stringify(result),/private words/)
  assert.equal((await b('pr_verify',id)).matches,false)
  assert.equal((await b('pr_apply',{planId:r.jobId,revision:result.before})).code,'UNKNOWN_JOB')
  assert.equal(executions,1)
})

test('partial progress survives abrupt client loss and a corrupt neighbor is isolated',t=>{
  const ws=temp(t),journal=jobJournal(ws)
  const p={id:randomUUID(),revision:'a'.repeat(64),ops:[{op:'assembly'}]}
  journal.start(p)
  journal.step(p.id,{stage:'dispatched',step:2,operation:'sequence'})
  const id=randomUUID()
  fs.writeFileSync(path.join(ws.root,'.pr-atelier-jobs',id+'.start.json'),'{')
  fs.appendFileSync(path.join(ws.root,'.pr-atelier-jobs',p.id+'.steps.json'),'{')
  const a=jobJournal(ws)
  assert.equal(a.lookup(p.id).phase,'unconfirmed')
  assert.equal(a.lookup(p.id).progress.step,2)
  assert.deepEqual(a.list().jobs.map(j=>j.phase).sort(),['unconfirmed','unreadable'])
  assert.equal(a.list({offset:1,limit:1}).jobs.length,1)
})

test('cancellation stops the next batch without claiming to undo completed work',async()=>{
  let count=0
  const c=new AbortController(),plan={id:randomUUID()}
  const {dispatch}=execution(async()=>{count++;return {completed:2,revision:'f'.repeat(64)}},plan,null,null,c.signal)
  const req={action:'execute',operations:[{op:'subclip'}]}
  await dispatch(req)
  c.abort()
  await assert.rejects(dispatch(req),{name:'AbortError'})
  assert.equal(count,1)
  assert.equal(plan.progress.stage,'returned')
  const invoke=client({backend:'mock',host:mock()})
  const payload=await invoke('pr_run',{operations:[{op:'seek',at:1}]},c.signal)
  assert.equal(payload.code,'CANCELLED')
  assert.equal((await invoke('pr_inspect')).active.playhead,0)
})

test('each batch boundary produces ordered progress before returning success',async()=>{
  const api=client({backend:'mock',host:mock()})
  const events=[]
  const r=await api('pr_run',{operations:[{op:'seek',at:2}]},undefined,(n,msg)=>events.push([n,msg]))
  assert.deepEqual(events,['checking','dispatched seek','returned seek','done'].map((s,i)=>[i+1,r.jobId+' '+s]))
})
