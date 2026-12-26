import assert from 'node:assert/strict'
import test from 'node:test'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { workspace } from '../core/workspace.mjs'
import { createSession } from '../core/session.mjs'
import { fault } from '../core/errors.mjs'
import { readiness } from '../core/execution.mjs'

const file = '原生 01.prproj'
const owner = { pid:25, started:'1000' }
const revision = 'a'.repeat(64)
function fixture(t, settings={}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-native-'))
  t.after(() => fs.rmSync(dir,{ recursive:true, force:true }))
  const ws = workspace(dir)
  const target = path.join(ws.root,file)
  const s = { owner:null, online:false, version:'0.5.0', launches:[], commands:[], revision,
    state:{ version:'24.5.0', project:null, projectCount:0, sequences:[], items:[], active:null } }
  const snap = () => ({ revision:s.revision, state:structuredClone(s.state) })
  const host = async req => {
    if (!s.online) throw fault('OFFLINE','Not paired')
    if (req.action === 'ping') return { panelVersion:s.version }
    if (req.action === 'inspect') return snap()
    assert.equal(req.action,'lifecycle')
    assert.equal(req.revision, s.revision)
    assert.equal(req.file, target)
    s.commands.push(req.command)
    if (req.command === 'create') {
      fs.writeFileSync(target,'empty',{flag:'wx'})
      s.state.project = { name:file, id:'new-id', path:target }
      s.state.projectCount = 1
    }
    if (req.command === 'save') {
      assert.equal(req.projectId,'new-id')
      fs.writeFileSync(target,'saved')
    }
    if (req.command === 'quit') {
      if (s.onQuit) return s.onQuit()
      s.owner = null
      s.online = false
      return { quitting:true }
    }
    return snap()
  }
  const session = (extra={}) => {
    const {invoke} = createSession({backend:'panel',write:true,host,ws,pollMs:2,exitTimeout:150,
      startupTimeout:500,processInfo:async()=>s.owner,
      launchEmpty:async (...args)=>{
        s.launches.push(args)
        s.owner = owner
        s.online = true
        return owner.pid
      }, ...settings,...extra})
    return async (...a)=>(await invoke(...a)).data
  }
  const call = session()
  const create = () => call('pr_new_project',{file,launch:true})
  const save = async () => {
    const result = await call('pr_save_project',{file,revision})
    assert.equal(result.saved,true,result.message)
    return {file,revision,saveId:result.saveId}
  }
  return {s, target, create, save, call, session}
}

test('native lifecycle starts Premiere once without a file, saves and verifies a process exit offline', async t=>{
  const {s,create,save,call,session} = fixture(t)
  assert.equal((await call('pr_new_project',{file})).code,'OFFLINE')
  const fresh = await create()
  assert.equal(fresh.native,true,fresh.message)
  assert.equal(fresh.launched,true)
  assert.equal(fresh.summary.sequences,0)
  assert.deepEqual(s.launches,[[]])
  assert.equal((await create()).code,'EXISTS')
  const binding = await save()
  assert.equal((await session()('pr_quit',binding)).code,'SAVE_REQUIRED')
  const exit = await call('pr_quit',binding)
  assert.equal(exit.exited,true,exit.message)
  assert.equal(exit.pid,owner.pid)
  const job = await session()('pr_job',{jobId:exit.jobId})
  assert.equal(job.progress.stage,'exited')
  assert.equal(job.result.exited,true)
  assert.equal((await session()('pr_verify',{jobId:exit.jobId})).recordedOnly,true)
  assert.deepEqual(s.commands,['create','save','quit'])
})

test('no override, force, external paths, mocked or read-only lifecycle', async t=>{
  const {s,call,session} = fixture(t)
  for(const name of ['pr_new_project','pr_save_project','pr_quit']){
    for(const flags of [{write:false},{backend:'mock'}])assert.equal((await session(flags)(name,{})).code,'UNAVAILABLE')
  }
  assert.equal((await call('pr_quit',{file,revision,saveId:'a'.repeat(36),force:true})).code,'INVALID_ARGUMENT')
  for(const file of ['../x.prproj','x.mov','X:/x.prproj','missing/r.prproj','a.prproj:fork.prproj']){
    assert.equal((await call('pr_new_project',{file,launch:true})).status,'error')
  }
  assert.deepEqual(s.launches,[])
})

test('unknown, old, busy and ambiguous hosts never trigger a duplicate cold start',async t=>{
  const {s,create,session} = fixture(t)
  s.owner=owner
  assert.equal((await create()).code,'OFFLINE')
  s.online=true
  s.version='0.4.0'
  assert.equal((await create()).code,'PANEL')
  s.version='0.5.0'
  for(const n of [undefined,null,1,2]){
    s.state.projectCount=n
    assert.equal((await create()).code,'PROJECT_OPEN')
  }
  s.owner=null
  assert.equal((await create()).code,'PROCESS')
  const busy=session({host:async()=>{throw fault('BUSY','paused')}})
  assert.equal((await busy('pr_new_project',{file,launch:true})).code,'BUSY')
  assert.deepEqual(s.launches,[])
  assert.deepEqual(s.commands,[])
})

test('quit rejects new revisions, disk replacements, another process, old receipts and other projects',async t=>{
  const {s,call,create,target,save} = fixture(t)
  await create()
  const first=await save()
  const latest=await save()
  const quit=()=>call('pr_quit',latest)
  assert.equal((await call('pr_quit',first)).code,'SAVE_REQUIRED')
  s.owner={...owner,started:'2000'}
  assert.equal((await quit()).code,'SAVE_REQUIRED')
  s.owner=owner
  s.state.projectCount=2
  assert.equal((await quit()).code,'PROJECT_MISMATCH')
  assert.equal((await call('pr_save_project',{file,revision})).code,'PROJECT_MISMATCH')
  s.state.projectCount=1
  s.state.project.id='other-id'
  assert.equal((await quit()).code,'PROJECT_MISMATCH')
  s.state.project.id='new-id'
  s.revision='b'.repeat(64)
  assert.equal((await quit()).code,'STALE')
  s.revision=revision
  fs.appendFileSync(target,'changed')
  assert.equal((await quit()).code,'SAVE_REQUIRED')
  assert.ok(!s.commands.includes('quit'))
})

test('a panel disconnect or accepted request with a surviving host cannot confirm exit or replay it',async t=>{
  for(const lost of [true,false]){
    const {s,call,create,save} = fixture(t,{exitTimeout:25})
    await create()
    const args=await save()
    s.onQuit=()=>{if(lost)throw fault('UNCONFIRMED','lost response');return {quitting:true}}
    const r=await call('pr_quit',args)
    assert.equal(r.code,'UNCONFIRMED')
    assert.equal((await call('pr_job',{jobId:r.jobId})).phase,'failed')
    assert.equal((await call('pr_quit',args)).code,'SAVE_REQUIRED')
    assert.equal(s.commands.filter(x=>x==='quit').length,1)
  }
})

test('a changed PID or a second process blocks quit confirmation',async t=>{
  const {s,call,create,save} = fixture(t)
  await create()
  const args=await save()
  s.onQuit=()=>{s.owner={pid:45,started:'2001'};return {quitting:true}}
  assert.equal((await call('pr_quit',args)).code,'UNCONFIRMED')
  assert.equal(s.commands.filter(x=>x==='quit').length,1)
})

test('new panel retains earlier capabilities',()=>{
  const state={version:'24.5.0',project:{path:'test'},active:{id:1},sequences:[{id:1}],projectCount:1}
  const flags=readiness({write:true,ws:{contains:()=>true,relative:()=>file}}, {online:true,panelVersion:'0.5.0'},state)
  assert.ok(flags.savedEdits && flags.restore && flags.playback && flags.nativeLifecycle)
})

test('verify checks the bytes of the saved project even when the host revision is unchanged',async t=>{
  const {create,save,call,target}=fixture(t)
  await create()
  const {saveId:jobId}=await save()
  assert.equal((await call('pr_verify',{jobId})).projectMatch,true)
  fs.appendFileSync(target,'on-disk change')
  const checked=await call('pr_verify',{jobId})
  assert.equal(checked.projectMatch,false)
  assert.equal(checked.matches,false)
})

test('a process replaced during disk verification cannot receive quit',async t=>{
  let checks=0, replaced=false
  const {s,create,save,call}=fixture(t,{processInfo:async()=>{
    if (replaced && ++checks===3) return { ...owner,started:'2000' }
    return s.owner
  }})
  await create()
  const args=await save()
  replaced=true
  assert.equal((await call('pr_quit',args)).code,'PROCESS')
  assert.ok(!s.commands.includes('quit'))
})

test('a save receipt expiring during preflight cannot be dispatched',async t=>{
  const now=Date.now()
  let expired=false,ticketReads=0
  t.mock.method(Date,'now',()=>expired?now+610000:now)
  const {s,create,save,call}=fixture(t,{processInfo:async()=>{
    if(s.commands.includes('save') && ++ticketReads === 2)expired=true
    return s.owner
  }})
  await create()
  const args=await save()
  expired=false
  assert.equal((await call('pr_quit',args)).code,'SAVE_REQUIRED')
  assert.ok(!s.commands.includes('quit'))
})
