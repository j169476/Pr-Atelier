import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { panel } from '../adapters/panel.mjs'
import { createSession } from '../core/session.mjs'
import { workspace } from '../core/workspace.mjs'
import { fault } from '../core/errors.mjs'

const file = '工作区/part one.prproj'
const open = { file, launch:true }
const revision = 'a'.repeat(64)
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-start-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const ws = workspace(root)
  const target = path.join(ws.root, file)
  fs.mkdirSync(path.dirname(target))
  fs.writeFileSync(target, 'project')
  const snapshot = project => ({ revision, state: { version:'24.5.0',
    project:project ? { name:path.basename(project), id:'same-id', path:project } : null,
    items:[], sequences:[], active:null } })
  const launches = []
  const session = (host, extra = {}) => {
    const { invoke } = createSession({ backend:'panel', write:true, ws, host,
      launchProject:async p => launches.push(p), startupTimeout:2000, ...extra })
    return async (...args) => (await invoke(...args)).data
  }
  return { ws, target, session, launches, snapshot }
}

test('offline startup dispatches once, waits for CEP and confirms a sequence-free project by path', async t => {
  const { target, session, launches, snapshot } = fixture(t)
  let reads = 0
  const host = async req => {
    assert.equal(req.action, 'inspect')
    if (++reads === 1) throw fault('OFFLINE', 'no session')
    return snapshot(reads === 2 ? null : target)
  }
  const call = session(host)
  const opened = await call('pr_open_project', open)
  assert.equal(opened.status, 'ok', opened.message)
  assert.equal(opened.launched, true)
  assert.equal(opened.project.file, file)
  assert.equal(opened.summary.sequences, 0)
  assert.equal(opened.revision, revision)
  const again = await call('pr_open_project', open)
  assert.equal(again.launched, false)
  assert.deepEqual(launches, [target])
  const job = await session(host)('pr_job', { jobId:opened.jobId })
  assert.equal(job.phase, 'done')
  assert.equal(job.before, null)
  assert.equal(job.progress.stage, 'confirmed')
  assert.ok(job.progress.elapsedMs >= 0)
  assert.equal((await call('pr_verify', { jobId:opened.jobId })).matches, true)
})

test('the default 120s budget covers slow panel startup, with progress visible across sessions', async t => {
  const { session, launches, snapshot, target } = fixture(t)
  const timeouts = []
  const timeout = AbortSignal.timeout
  t.mock.method(AbortSignal, 'timeout', ms => {
    timeouts.push(ms)
    return timeout(ms)
  })
  const messages = []
  const lookup = session(assert.fail)
  let reads = 0, during
  const call = session(async () => {
    if (++reads <= 2) throw fault('OFFLINE', 'No session yet')
    during = await lookup('pr_job', { jobId:messages[0].message.split(' ')[0] })
    return snapshot(target)
  }, { startupTimeout:undefined })
  const r = await call('pr_open_project', open, undefined, (n, message) => messages.push({ n, message }))
  assert.equal(r.launched, true)
  assert.deepEqual(launches, [target])
  assert.deepEqual(timeouts, [120000])
  assert.equal(during.phase, 'unconfirmed')
  assert.equal(during.progress.stage, 'panel offline')
  assert.deepEqual(messages.map(m => m.n), [1, 2, 3])
  assert.ok(messages.every(m => m.message.startsWith(r.jobId + ' ')))
  assert.match(messages.at(-1).message, /confirmed/)
  assert.equal((await lookup('pr_job', { jobId:r.jobId })).progress.stage, 'confirmed')
})

test('cancelling after dispatch keeps a single launch even if the adapter wraps the abort', async t => {
  const { session, launches, snapshot, target } = fixture(t)
  const ctrl = new AbortController()
  const call = session(async () => {
    if (!launches.length) return snapshot(null)
    ctrl.abort()
    throw fault('UNCONFIRMED', 'No response')
  })
  const r = await call('pr_open_project', open, ctrl.signal)
  assert.equal(r.code, 'UNCONFIRMED')
  assert.match(r.message, /Startup not confirmed/)
  assert.deepEqual(launches, [target])
  assert.equal((await call('pr_job', { jobId:r.jobId })).phase, 'failed')
})

test('no implicit launch, arbitrary executable, mock, read-only or invalid file access', async t => {
  const { target, session, launches, snapshot } = fixture(t)
  const host = async () => snapshot(null)
  const call = session(host)
  for (const opts of [{ write:false }, { backend:'mock' }]) {
    assert.equal((await session(host, opts)('pr_open_project', open)).code, 'UNAVAILABLE')
  }
  assert.equal((await call('pr_open_project', { file })).code, 'NO_PROJECT')
  assert.equal((await call('pr_open_project', { ...open, executable:'other.exe' })).code, 'INVALID_ARGUMENT')
  for (const bad of [target, 'absent.prproj', 'other.mov', '../bad.prproj', 'file.prproj:foo.prproj']) {
    assert.equal((await call('pr_open_project', { file:bad, launch:true })).status, 'error')
  }
  assert.deepEqual(launches, [])
})

test('a second hard link blocks opening even an otherwise valid workspace file', async t => {
  const { target, session, launches } = fixture(t)
  try { fs.linkSync(target, path.join(path.dirname(target), 'alias.prproj')) }
  catch (err) {
    if (err.code === 'EPERM') return t.skip('This environment cannot create a hard link.')
    throw err
  }
  assert.equal((await session(assert.fail)('pr_open_project', open)).code, 'PATH')
  assert.deepEqual(launches, [])
})

test('cold opening with sequences survives a transient empty timeline and CEP reload without relaunching', async t=>{
  const {session,snapshot,target,launches}=fixture(t)
  let reads=0
  const call=session(async()=>{
    reads++
    if(reads===1 || reads===3)throw fault('OFFLINE','panel reloading')
    const r=snapshot(target)
    r.state.sequences=[{id:'active',name:'Intro'}]
    if(reads>3)r.state.active={...r.state.sequences[0],tracks:[],markers:[]}
    return r
  },{startupTimeout:5500})
  const opened=await call('pr_open_project',open)
  assert.equal(opened.timelineReady,true)
  assert.equal(opened.summary.sequence,'Intro')
  assert.deepEqual(launches,[target])
  assert.ok(reads>=5)
})

test('a connected project with a closed timeline is reported separately from an active timeline', async t=>{
  const {session,snapshot,target,launches}=fixture(t)
  const r=snapshot(target)
  r.state.sequences=[{id:'seq',name:'Intro'}]
  const opened=await session(async()=>r)('pr_open_project',open)
  assert.equal(opened.timelineReady,false)
  assert.match(opened.notice,/openSequence/)
  assert.equal(launches.length,0)
})

test('pairing errors and busy panels are distinct from offline and cannot start Premiere', async t => {
  const { ws, session, launches } = fixture(t)
  const pairing = path.join(ws.root, 'session.json')
  fs.writeFileSync(pairing, '{')
  assert.equal((await session(panel(pairing))('pr_open_project', open)).code, 'PAIRING')
  for (const code of ['BUSY','UNCONFIRMED','DENIED','PAIRING']) {
    const call = session(async () => { throw fault(code, 'not offline') })
    assert.equal((await call('pr_open_project', open)).code, code)
    assert.equal((await call('pr_capabilities')).connection.code, code)
  }
  assert.deepEqual(launches, [])
})

test('same ID and basename in another folder never pass, external absolute paths stay private', async t => {
  const { ws, session, launches, snapshot } = fixture(t)
  const other = path.join(ws.root, 'part one.prproj')
  fs.writeFileSync(other, 'project')
  const call = session(async () => snapshot(other))
  assert.equal((await call('pr_open_project', open)).code, 'PROJECT_OPEN')
  assert.equal((await call('pr_inspect')).project.file, 'part one.prproj')
  assert.equal((await call('pr_capabilities')).ready.projectFile, 'part one.prproj')
  const outside = session(async () => snapshot(path.resolve(ws.root,'../external.prproj')))
  assert.equal((await outside('pr_inspect')).project.file, undefined)
  assert.deepEqual(launches, [])
  let first = true
  const switched = session(async () => {
    if (first) { first = false; throw fault('OFFLINE', 'no session') }
    return snapshot(other)
  })
  assert.equal((await switched('pr_open_project', open)).code, 'UNCONFIRMED')
  assert.equal(launches.length, 1)
})

test('startup is serialized with writes, rechecks the input and never retries a timeout', async t => {
  const { target, session, launches, snapshot } = fixture(t)
  const call = session(async () => snapshot(null), { startupTimeout:25 })
  const pending = call('pr_open_project', open)
  assert.equal((await call('pr_open_project', open)).code, 'BUSY')
  const r = await pending
  assert.equal(r.code, 'UNCONFIRMED')
  assert.equal((await call('pr_job', { jobId:r.jobId })).phase, 'failed')
  const changed = session(async () => {
    fs.appendFileSync(target, 'changed')
    return snapshot(null)
  })
  assert.equal((await changed('pr_open_project', open)).code, 'STALE')
  const ctrl = new AbortController()
  ctrl.abort()
  assert.equal((await call('pr_open_project', open, ctrl.signal)).status, 'error')
  assert.equal(launches.length, 1)
})
