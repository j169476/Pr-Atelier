import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { mock } from '../adapters/mock.mjs'
import { createSession } from '../core/session.mjs'
import { workspace } from '../core/workspace.mjs'
import { confirm } from '../core/plan.mjs'

function folder(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pr-check-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return workspace(root)
}
const name='A  /  B  /  60p'
function example() {
  const before={project:{id:'project',path:'test.prproj'},items:[],sequences:[{id:'old',name:'Base'}]}
  const itemIds=Array.from({length:36},(_,i)=>String(i))
  const clips=itemIds.map((itemId,i)=>({itemId,start:i*290/60,end:(i===35?10450:(i+1)*290)/60}))
  const op={op:'sequence',itemIds,name}
  const seq={id:'new',name:'  60p'}
  const active={...seq,ticksPerFrame:'4233600000',end:10450/60,
    tracks:['video','audio'].map(kind=>({kind,clips:structuredClone(clips)}))}
  const after={...before,active,sequences:[...before.sequences,seq]}
  return {before,after,op,check:()=>confirm(before,{state:after,completed:1},[op]).edits[0]}
}

test('36 ordered A/V cuts at 60p confirm by new active ID even when the name is shortened',()=>{
  const {check,after}=example()
  const edit=check()
  assert.equal(edit.sequenceId,'new')
  assert.equal(edit.frames,10450)
  assert.equal(edit.items,36)
  assert.equal(edit.clips,72)
  assert.equal(edit.requestedName,name)
  assert.equal(edit.actualName,'  60p')
  assert.match(edit.warning,/changed/)
  after.active.tracks[0].clips.splice(3,1)
  assert.deepEqual(check().mixedStreamIndexes,[3])
  after.active.tracks.shift()
  assert.equal(check().clips,36)
})
test('matching name alone cannot confirm wrong IDs, project, item order, gaps, zero length or truncated coverage',()=>{
  for (const change of [
    s=>s.active.id='old',s=>s.project={id:'other',path:'test.prproj'},s=>s.sequences.shift(),
    s=>s.sequences.push({id:'extra'}),s=>s.active.end=0,s=>s.active.end-=1,
    s=>s.active.tracks[1].clips[1].itemId='wrong',
    s=>s.active.tracks[0].clips[2].end-=20/60,
    s=>s.active.tracks.forEach(t=>t.clips[2].start+=1/60),
    s=>s.active.tracks.forEach(t=>t.clips.pop()),
    s=>s.active.tracks.forEach(t=>t.clips[1].itemId='2')
  ]) {
    const {after,check}=example()
    after.active.name=after.sequences[1].name=name
    change(after)
    assert.throws(check,e=>e.code==='UNCONFIRMED' && e.detail.retrySafe===false)
  }
})
test('plan warns on path separators, rename targets an ID, and repeated inputs stay distinct',async()=>{
  const api=createSession({backend:'mock',write:true,host:mock()})
  const call=async(...args)=>(await api.invoke(...args)).data
  const {revision,items,active}=await call('pr_inspect')
  const itemIds=Array(3).fill(items.find(x=>x.kind==='media').id)
  for (const title of [name,'mix\\shot']) {
    const plan=await call('pr_plan',{revision,operations:[{op:'sequence',name:title,itemIds}]})
    assert.ok(plan.warnings.some(w=>w.includes('path separator')))
  }
  const result=await call('pr_run',{operations:[{op:'sequence',name,itemIds}]})
  assert.equal(result.edits[0].clips,6)
  const sequenceId=result.edits[0].sequenceId
  const rename=(id,name)=>call('pr_run',{operations:[{op:'renameSequence',sequenceId:id,name}]})
  assert.equal((await rename('unknown','name')).code,'SEQUENCE')
  assert.equal((await rename(sequenceId,active.name)).code,'EXISTS')
  assert.equal((await rename(sequenceId,'../bad')).code,'NAME')
  assert.equal((await rename(sequenceId,'New')).edits[0].actualName,'New')
  assert.equal((await rename(active.id,'Inactive')).edits[0].previousName,active.name)
  assert.equal((await call('pr_inspect')).active.id,sequenceId)
})
test('unconfirmed creation is consumed, carries the write scope and survives reconnection without raw names',async t=>{
  const ws=folder(t)
  const {before,after,op}=example()
  before.project.path=path.join(ws.root,'test.prproj')
  before.items=op.itemIds.map(id=>({id,kind:'media'}))
  after.items=before.items
  after.active.tracks.forEach(t=>t.clips.pop())
  before.active=null
  after.active.markers=[]
  let writes=0
  const host=async req=>{
    if(req.action==='execute') writes++
    return {state:writes?after:before,revision:(writes?'b':'a').repeat(64),completed:writes}
  }
  const api=()=>createSession({backend:'panel',ws,host,write:true})
  const session=api()
  const reply=(await session.invoke('pr_run',{operations:[op]})).data
  assert.equal(reply.code,'UNCONFIRMED')
  assert.equal(reply.detail.retrySafe,false)
  assert.deepEqual(reply.detail.addedIds,['new'])
  assert.equal(reply.detail.hostCompleted,1)
  const jobId=reply.jobId
  assert.equal((await session.invoke('pr_apply',{planId:jobId,revision:'a'.repeat(64)})).data.code,'CONSUMED')
  const archived=(await api().invoke('pr_job',{jobId})).data
  assert.equal(archived.phase,'unconfirmed')
  assert.equal(archived.error.detail.retrySafe,false)
  assert.deepEqual(archived.error.detail.addedIds,['new'])
  assert.equal(JSON.stringify(archived).includes(name),false)
  assert.equal((await api().invoke('pr_verify',{jobId})).data.retrySafe,false)
  assert.equal(writes,1)
})
test('import receipts match per input by full path across bins, order changes and same basenames',async()=>{
  const base=mock()
  const host=async request=>{
    const result=await base(request)
    if(result.imports) result.imports[0].reverse()
    return result
  }
  const api=createSession({backend:'mock',host,write:true})
  const files=['left/a.mov','right/a.mov']
  const operations=[{op:'import',files},{op:'import',files:['third/a.mov']},{op:'save'}]
  const r=(await api.invoke('pr_run',{operations})).data
  const items=(await api.invoke('pr_inspect')).data.items.slice(-3)
  assert.deepEqual(r.edits[0].items,files.map((file,i)=>({file,itemId:items[i].id})))
  assert.equal(r.edits[1].items[0].itemId,items[2].id)
  const duplicate=(await api.invoke('pr_run',{operations:[{op:'import',files:['same.mov','same.mov']}]})).data
  assert.ok(duplicate.edits[0].items.every(i=>i.itemId===null && i.reason==='ambiguous'))
  assert.ok(duplicate.warnings.length)
})
test('partial and wrong-path imports never confirm an entire batch',async()=>{
  for (const wrong of [true,false]) {
    const base=mock()
    const host=async req=>{
      const result=await base(req)
      if (result.imports) {
        result.imports[0].pop()
        if(wrong) result.imports[0][0].path='other/a.mov'
      }
      return result
    }
    const api=createSession({backend:'mock',host,write:true})
    const {data}=await api.invoke('pr_run',{operations:[{op:'import',files:['a.mov','b.mov']}]})
    assert.equal(data.code,'UNCONFIRMED')
    assert.equal(data.detail.retrySafe,false)
    assert.deepEqual(data.detail.missingIndexes,wrong?[0,1]:[1])
  }
})
test('older panels reject a sequence rename before dispatch',async()=>{
  const inspect=mock()
  const host=async req=>{
    if(req.action==='ping')return {panelVersion:'0.5.0'}
    assert.equal(req.action,'inspect')
    return inspect(req)
  }
  const api=createSession({backend:'panel',host,write:true})
  const {data:{active}}=await api.invoke('pr_inspect')
  const {data}=await api.invoke('pr_run',{operations:[{op:'renameSequence',sequenceId:active.id,name:'New'}]})
  assert.equal(data.code,'PANEL')
})
test('new project path problems identify the first relative segment before any launch or host access',async t=>{
  const ws=folder(t)
  fs.mkdirSync(path.join(ws.root,'ok'))
  fs.writeFileSync(path.join(ws.root,'ok/used.prproj'),'original')
  const api=createSession({backend:'panel',ws,write:true,host:assert.fail,processInfo:assert.fail,launchEmpty:assert.fail})
  const check=async(file,code,segment)=>{
    const {data}=await api.invoke('pr_new_project',{file,launch:true})
    assert.equal(data.code,code)
    assert.equal(data.detail.segment,segment)
    assert.equal(data.message.includes(ws.root),false)
  }
  await check('ok/no/such/p.prproj','PARENT_MISSING','ok/no')
  await check('ok/used.prproj','EXISTS','ok/used.prproj')
  await check('ok/used.prproj/p.prproj','PARENT_NOT_DIRECTORY','ok/used.prproj')
  assert.equal(fs.existsSync(path.join(ws.root,'ok/no')),false)
  try { fs.linkSync(path.join(ws.root,'ok/used.prproj'),path.join(ws.root,'linked.prproj')) }
  catch(e) { if(e.code==='EPERM')return t.skip('Cannot create a hard link.'); throw e }
  await check('linked.prproj','LINK','linked.prproj')
  fs.symlinkSync(path.join(ws.root,'ok'),path.join(ws.root,'link'),process.platform==='win32'?'junction':'dir')
  await check('link/missing/path.prproj','LINK','link')
})
