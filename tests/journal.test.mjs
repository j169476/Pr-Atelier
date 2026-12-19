import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { jobJournal } from '../core/job-journal.mjs'
import { workspace } from '../core/workspace.mjs'
import { createSession } from '../core/session.mjs'
import { mock } from '../adapters/mock.mjs'

function root(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-receipts-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  return workspace(dir)
}
const plan = () => ({id:randomUUID(),revision:'d'.repeat(64),ops:[{op:'marker',name:'secret transcript'}]})
test('a started job without outcome is unconfirmed. Failed outcomes omit raw input and error text',t=>{
  const ws=root(t)
  const a=jobJournal(ws),b=jobJournal(ws)
  const p=plan()
  a.start(p)
  assert.equal(b.lookup(p.id).phase,'unconfirmed')
  assert.throws(()=>a.start(p),{code:'EEXIST'})
  a.finish({...p,phase:'failed',error:{code:'PREMIERE',completed:2,message:'secret path'}})
  const record=b.lookup(p.id)
  assert.equal(record.archived,true)
  assert.equal(record.phase,'failed')
  assert.deepEqual(record.error,{code:'PREMIERE',completed:2})
  assert.doesNotMatch(JSON.stringify(record),/secret/)
  assert.throws(()=>jobJournal(root(t)).lookup(p.id),{code:'UNKNOWN_JOB'})
})
test('unsafe IDs, corruption and mismatched receipts are rejected',t=>{
  const ws=root(t), history=jobJournal(ws)
  const p=plan()
  assert.throws(()=>history.lookup('../job'),{code:'UNKNOWN_JOB'})
  history.start(p)
  const end=path.join(ws.root,'.pr-atelier-jobs',p.id+'.finish.json')
  fs.writeFileSync(end,'{')
  assert.throws(()=>history.lookup(p.id),{code:'JOURNAL'})
  fs.writeFileSync(end,JSON.stringify({jobId:p.id,before:'1'.repeat(64),phase:'done'}))
  assert.throws(()=>history.lookup(p.id),{code:'JOURNAL'})
})

test('verification detects replaced or missing exports even if the project revision is unchanged',async t=>{
  const ws=root(t)
  const file='delivery.xml'
  const target=path.join(ws.root,file)
  const state={version:'24.5.0',project:{name:'test.prproj',path:path.join(ws.root,'test.prproj')},
    items:[],sequences:[{id:'s'}],active:{id:'s',name:'test',tracks:[],markers:[]}}
  fs.writeFileSync(state.project.path,'demo')
  const revision='7'.repeat(64)
  const opts={backend:'panel',write:true,ws,host:async req=>{
    if(req.action==='execute') fs.writeFileSync(req.operations[0].output,'<test/>',{flag:'wx'})
    return {state,revision,completed:1}
  }}
  const a=createSession(opts)
  const {data:p}=await a.invoke('pr_export',{revision,file,format:'xml'})
  const {data:applied}=await a.invoke('pr_apply',{revision,planId:p.planId})
  assert.equal(applied.status,'ok',applied.message)
  const b=createSession(opts)
  const verify=async()=>(await b.invoke('pr_verify',{jobId:p.planId})).data
  assert.equal((await verify()).exportMatch,true)
  fs.appendFileSync(target,'changed')
  assert.equal((await verify()).matches,false)
  fs.unlinkSync(target)
  assert.equal((await verify()).exportMatch,false)
})
test('a restarted server verifies history but will never apply a recovered plan',async t=>{
  const ws=root(t)
  const file=path.join(ws.root,'working.prproj')
  fs.writeFileSync(file,'ok')
  const inner=mock()
  let writes=0
  const host=async req=>{
    if(req.action==='execute') writes++
    const ret=await inner(req)
    if (ret.state?.project) ret.state.project.path=file
    return ret
  }
  function session() {
    const {invoke}=createSession({backend:'panel',write:true,host,ws})
    return async (name,args)=>(await invoke(name,args)).data
  }
  const a=session()
  const {revision}=await a('pr_inspect')
  const {planId}=await a('pr_plan',{revision,operations:[{op:'marker',name:'example',at:1}]})
  assert.ok(!fs.existsSync(path.join(ws.root,'.pr-atelier-jobs')))
  const result=await a('pr_apply',{revision,planId})
  assert.equal(result.status,'ok',result.message)
  const b=session(), id={jobId:planId}
  assert.equal((await b('pr_job',id)).archived,true)
  assert.equal((await b('pr_verify',id)).matches,true)
  assert.equal((await b('pr_apply',{revision,planId})).code,'UNKNOWN_JOB')
  assert.equal(writes,1)
  const next=await b('pr_plan',{revision:result.revision,operations:[{op:'marker',at:2,name:'next'}]})
  await b('pr_apply',{planId:next.planId,revision:next.revision})
  assert.equal((await b('pr_verify',id)).matches,false)
})
