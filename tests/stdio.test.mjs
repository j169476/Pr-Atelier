import test from 'node:test'
import assert from 'node:assert/strict'
import { connect } from '../scripts/client.mjs'

test('default stdio service is read-only and disconnected from Premiere', async t => {
  const { client, ok, call } = await connect([])
  t.after(() => client.close())
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(t => t.name), ['pr_capabilities', 'pr_help', 'pr_inspect', 'pr_verify', 'pr_route'])
  assert.ok((await ok('pr_route')).catalog.foundation.includes('pr-workbench'))
  assert.ok((await ok('pr_route',{task:'timeline',technique:'frame-assembly'})).gaps.includes('panel-required'))
  assert.equal((await ok('pr_capabilities')).backend, 'mock')
  assert.equal((await call('pr_apply')).isError, true)
  assert.equal((await ok('pr_inspect')).project.name, 'Mock.prproj')
})

test('real stdio protocol: plan, apply, replay, job, verify and stale writes', async t => {
  const { client, ok, call } = await connect(['--write'])
  t.after(() => client.close())
  const { revision } = await ok('pr_inspect')
  const marker = '片段"); bad("🕐\\\u2028'
  const operations = [{ op: 'marker', name: marker, at: 1.2, end: 1.8 }, { op: 'seek', at: 2 }]
  const { planId } = await ok('pr_plan', { revision, operations })
  const stale = await ok('pr_plan', { revision, operations })
  assert.equal((await ok('pr_verify', { revision })).matches, true)
  const applied = await ok('pr_apply', { planId, revision })
  assert.equal(applied.completed, 2)
  assert.equal((await ok('pr_apply', { planId, revision })).replay, true)
  assert.equal((await ok('pr_job', { jobId: planId })).phase, 'done')
  assert.equal((await ok('pr_verify', { jobId: planId })).matches, true)
  const after = await ok('pr_inspect')
  assert.equal(after.active.playhead, 2)
  assert.deepEqual(after.active.markers, [{ name: marker, at: 1.2, end: 1.8, comments: '' }])
  const error = await call('pr_apply', { planId: stale.planId, revision })
  assert.equal(error.structuredContent.code, 'STALE')
  assert.equal((await ok('pr_job', { jobId: stale.planId })).phase, 'failed')
  assert.equal((await ok('pr_help', { topic: 'subclip' })).schema.properties.op.const, 'subclip')
})
