import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { gzipSync } from 'node:zlib'
import { workspace } from '../core/workspace.mjs'
import { createSession } from '../core/session.mjs'
import { prepare } from '../core/plan.mjs'

const revision = '1'.repeat(64)
function setup(t, xml = '') {
  const ws = workspace(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-inspect-')))
  t.after(() => fs.rmSync(ws.root, { recursive:true, force:true }))
  const file = path.join(ws.root, 'demo.prproj')
  fs.writeFileSync(file, gzipSync('<PremiereData Version="3">' + xml + '</PremiereData>'))
  const state = { version:'24.5.0', project:{ path:file, name:'demo.prproj' }, items:[], sequences:[{ id:'a' }],
    active:{ id:'a', name:'main', tracks:[], markers:[] } }
  const host = async req => {
    if (req.action === 'execute') {
      assert.equal(req.operations[0].op, 'exportXML')
      fs.writeFileSync(req.operations[0].output, '<test/>', { flag:'wx' })
    }
    return { state, revision, completed:1 }
  }
  const { invoke } = createSession({ backend:'panel', ws, host, write:true })
  return { ws, state, call:async (...args) => (await invoke(...args)).data }
}

test('saved captions are explicit, follow only the active sequence and keep sparse track numbers', async t => {
  const { call, state } = setup(t, `
    <Sequence ObjectUID="a"><Second ObjectRef="1"/></Sequence>
    <Sequence ObjectUID="b"><Second ObjectRef="2"/></Sequence>
    <DataTrackGroup ObjectID="1"><Track Index="2" ObjectURef="aa"/><Track Index="5" ObjectURef="bb"/></DataTrackGroup>
    <DataTrackGroup ObjectID="2"><Track Index="1" ObjectURef="cc"/></DataTrackGroup>
    <CaptionDataClipTrack ObjectUID="aa"><IsLocked>false</IsLocked><IsMuted>true</IsMuted>
      <TrackItem Index="0" ObjectRef="3"/><TrackItem Index="1" ObjectRef="4"/></CaptionDataClipTrack>
    <CaptionDataClipTrack ObjectUID="bb"><IsLocked>true</IsLocked></CaptionDataClipTrack>
    <CaptionDataClipTrack ObjectUID="cc"><TrackItem Index="0" ObjectRef="5"/></CaptionDataClipTrack>
    <CaptionDataClipTrackItem ObjectID="3"><Start>254016000000</Start><End>508032000000</End></CaptionDataClipTrackItem>
    <CaptionDataClipTrackItem ObjectID="4"><Start>0</Start><End>254016000000</End></CaptionDataClipTrackItem>`)
  assert.equal((await call('pr_inspect')).captions, undefined)
  const inspect = () => call('pr_inspect', { section:'captions' })
  const { captions } = await inspect()
  assert.equal(captions.savedOnly, true)
  assert.deepEqual(captions.tracks, [
    { track:2, uid:'aa', count:2, start:0, end:2, muted:true, locked:false },
    { track:5, uid:'bb', count:0, start:null, end:null, muted:null, locked:true }
  ])
  state.active.id = 'b'
  assert.equal((await inspect()).code, 'NO_SEQUENCE')
  state.sequences = [{ id:'b' }]
  assert.equal((await inspect()).code, 'CAPTION_TRACK')
  state.project.path = path.resolve(state.project.path, '../../external.prproj')
  assert.equal((await inspect()).code, 'SCOPE')
})

test('schema, limits and UTF-8 bytes describe the same batch before any change', async t => {
  const { call, state } = setup(t)
  const { limits, paths } = await call('pr_capabilities')
  assert.equal(paths.absolute, false)
  const operations = Array.from({ length:35 }, (_,i) => ({op:'marker', name:'镜头', at:i}))
  for (const name of ['pr_plan','pr_run']) {
    const { schema } = await call('pr_help', {topic:name})
    assert.equal(schema.inputSchema.properties.operations.maxItems, limits.maxOperations)
    const error = await call(name, { revision, operations })
    assert.equal(error.code,'INVALID_ARGUMENT')
    assert.deepEqual(error.detail, { field:'operations.length', operationCount:35, maxOperations:32 })
  }
  const valid = operations.slice(0,32)
  const plan = await call('pr_plan', { revision, operations:valid })
  assert.deepEqual(plan.batch, { operationCount:32, payloadBytes:Buffer.byteLength(JSON.stringify(valid)) })
  const big = [{ op:'marker', name:'片', at:0 }]
  big[0].name += 'x'.repeat(limits.maxPayloadBytes - Buffer.byteLength(JSON.stringify(big)))
  assert.equal(prepare(state, big).payloadBytes, limits.maxPayloadBytes)
  big[0].name += '!'
  assert.throws(() => prepare(state, big), e => e.code === 'SIZE' && e.detail.payloadBytes === 245760)
})

test('an export plan advertises the next action and a verified output appears only on commit', async t => {
  const { call, ws } = setup(t)
  const file = 'export.xml'
  const plan = await call('pr_export', {revision, file, format:'xml'})
  assert.equal(plan.phase, 'planned')
  assert.equal(plan.next, 'pr_apply')
  assert.equal(fs.existsSync(path.join(ws.root,file)), false)
  const result = await call(plan.next, {revision, planId:plan.planId})
  assert.equal(result.phase, 'done')
  assert.equal(result.files[0].file, file)
  assert.equal(result.files[0].bytes, 7)
  assert.equal((await call('pr_verify', {jobId:result.jobId})).exportMatch, true)
})
