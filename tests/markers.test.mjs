import assert from 'node:assert/strict'
import test from 'node:test'
import { mock } from '../adapters/mock.mjs'
import { createSession } from '../core/session.mjs'
import { prepareMarkers } from '../core/markers.mjs'
import { fault } from '../core/errors.mjs'

const shots = Array.from({ length:36 }, (_, frame) => ({ key:'shot-' + frame, frame, name:'镜头 ' + frame }))
const operation = (items = shots) => ({ op:'markers', items })
const run = (call, items) => call('pr_run', { operations:[operation(items)] })

function client(host) {
  const { invoke } = createSession({ backend:'mock', host, write:true })
  return async (name, args, signal) => (await invoke(name, args, signal)).data
}

test('36 markers use one plan, bounded revision-bound batches and a persistent key across sessions', async () => {
  const inner = mock(), writes = []
  const host = async req => {
    const result = await inner(req)
    if (req.action === 'execute') writes.push({ n:req.operations.length, before:req.revision, after:result.revision })
    return result
  }
  const call = client(host)
  const items = [{ key:'开篇', frame:99, endFrame:100, name:'末帧', comments:'保留原文' }, ...shots.slice(1)]
  const { revision } = await call('pr_inspect')
  const plan = await call('pr_plan', { revision, operations:[operation(items)] })
  assert.equal(plan.status, 'ok', plan.message)
  assert.equal(plan.batch.operationCount, 1)
  assert.deepEqual(plan.preview, { count:36, create:items.map(m => m.key), skipped:[] })
  assert.equal(writes.length, 0)
  const args = { planId:plan.planId, revision }
  const result = await call('pr_apply', args)
  assert.equal(result.status, 'ok', result.message)
  assert.equal(result.completed, 1)
  assert.equal(result.edits[0].verified, 36)
  assert.deepEqual(writes.map(b => b.n), [32, 4])
  assert.equal(writes[1].before, writes[0].after)
  assert.equal((await call('pr_apply', args)).replay, true)
  const { active } = await call('pr_inspect')
  const last = active.markers.find(m => m.name === '末帧')
  assert.equal(last.at, 99 / 25)
  assert.equal(last.end, 4)
  assert.equal(last.comments, '[PrAtelier:开篇] 保留原文')
  const second = await run(client(host), items)
  assert.equal(second.revision, result.revision)
  assert.deepEqual(second.edits[0].added, [])
  assert.deepEqual(second.edits[0].skipped, plan.preview.create)
  assert.equal(writes.length, 2)
})

test('marker positions follow the active sequence timebase at 60 and 30000/1001 fps', () => {
  for (const [ticksPerFrame, fps] of [['4233600000', 60], ['8475667200', 30000 / 1001]]) {
    const active = { ticksPerFrame, end:10450 / fps, markers:[] }
    const item = { key:'end', name:'End', frame:10449, endFrame:10450 }
    const op = operation([item])
    const { marker } = prepareMarkers(op, active).rows[0]
    assert.ok(Math.abs(marker.at - 10449 / fps) < 1e-8)
    assert.ok(Math.abs(marker.end - active.end) < 1e-8)
    active.markers.push({ ...marker, at:marker.at - 1e-10 })
    assert.deepEqual(prepareMarkers(op, active).preview.skipped, ['end'])
    assert.throws(() => prepareMarkers(operation([{ ...item, frame:10450 }]), active), { code:'RANGE' })
    active.markers[0].at -= 1 / fps
    assert.throws(() => prepareMarkers(op, active), { code:'CONFLICT' })
  }
})

test('all input validation precedes mutation, including conflicts in the last chunk', async () => {
  const call = client(mock())
  const { revision } = await call('pr_inspect')
  const first = shots[0]
  for (const [items, code] of [
    [[], 'INVALID_ARGUMENT'], [Array(129).fill(first), 'INVALID_ARGUMENT'],
    [[{ ...first, frame:0.5 }], 'INVALID_ARGUMENT'], [[{ ...first, key:'[bad]' }], 'INVALID_ARGUMENT'],
    [[{ ...first, frame:100 }], 'RANGE'], [[{ ...first, endFrame:101 }], 'RANGE'],
    [[{ ...first, endFrame:0 }], 'RANGE'],
    [[...shots, { ...first, key:'other' }], 'CONFLICT'],
    [[...shots, { ...first, frame:36 }], 'CONFLICT']
  ]) assert.equal((await run(call, items)).code, code)
  assert.equal((await call('pr_run', { operations:[operation(), { op:'save' }] })).code, 'CONFLICT')
  assert.equal((await call('pr_run', { operations:Array(33).fill({ op:'seek', at:0 }) })).code, 'INVALID_ARGUMENT')
  assert.equal((await call('pr_inspect')).revision, revision)
  await call('pr_run', { operations:[{ op:'marker', at:35 / 25, name:'manual' }] })
  const blocked = await run(call)
  assert.equal(blocked.code, 'CONFLICT')
  assert.deepEqual(blocked.detail.conflicts, ['shot-35'])
  assert.equal((await call('pr_inspect')).active.markers.length, 1)
  const nearby = await run(call, shots.slice(0, 35))
  assert.equal(nearby.edits[0].verified, 35)
})

test('key and frame conflicts never overwrite existing markers or accept modified contents', async () => {
  const call = client(mock())
  const item = { ...shots[0], comments:'note', endFrame:4 }
  const first = await run(call, [item])
  for (const edit of [{ key:'other' }, { name:'renamed' }, { comments:'new' }, { frame:1 }, { endFrame:5 }]) {
    assert.equal((await run(call, [{ ...item, ...edit }])).code, 'CONFLICT')
  }
  assert.equal((await call('pr_inspect')).revision, first.revision)
  const adjacent = await run(call, [{ ...item, key:'next', frame:1 }])
  assert.equal(adjacent.after.markers, 2)
})

test('lost response after a partial write is never retried and a new plan fills only missing keys', async () => {
  const inner = mock(), counts = []
  const host = async req => {
    if (req.action === 'execute') {
      counts.push(req.operations.length)
      if (counts.length === 2) {
        await inner({ ...req, operations:req.operations.slice(0, 2) })
        throw fault('UNCONFIRMED', 'Lost response')
      }
    }
    return inner(req)
  }
  const call = client(host)
  const failed = await run(call)
  assert.equal(failed.status, 'error')
  assert.equal(failed.detail.retrySafe, false)
  assert.equal(failed.detail.verifiedBeforeBatch.length, 32)
  assert.equal((await call('pr_job', { jobId:failed.jobId })).phase, 'unconfirmed')
  assert.equal(failed.detail.present.length, 34)
  assert.deepEqual(failed.detail.missing, ['shot-34', 'shot-35'])
  assert.deepEqual(failed.detail.conflicts, [])
  assert.deepEqual(counts, [32, 4])
  const recovered = await run(client(host))
  assert.deepEqual(recovered.edits[0].added, failed.detail.missing)
  assert.equal(recovered.after.markers, 36)
  assert.deepEqual(counts, [32, 4, 2])
})

test('a shifted marker stops the next batch and blocks a blind re-plan', async () => {
  const inner = mock()
  let writes = 0
  const call = client(async req => {
    if (req.action !== 'execute') return inner(req)
    writes++
    const operations = structuredClone(req.operations)
    operations[0].at = 40 / 25
    return inner({ ...req, operations })
  })
  const failed = await run(call)
  assert.equal(failed.detail.retrySafe, false)
  assert.deepEqual(failed.detail.conflicts, ['shot-0'])
  assert.equal((await run(call)).code, 'CONFLICT')
  assert.equal(writes, 1)
})

test('cancellation between batches retains the verified prefix and never dispatches the tail', async () => {
  const ctrl = new AbortController(), inner = mock()
  let writes = 0
  const call = client(async req => {
    const result = await inner(req)
    if (req.action === 'execute') {
      writes++
      ctrl.abort()
    }
    return result
  })
  const r = await call('pr_run', { operations:[operation()] }, ctrl.signal)
  assert.equal(r.code, 'UNCONFIRMED')
  assert.equal(r.detail.retrySafe, false)
  assert.deepEqual(r.detail.verifiedBeforeBatch, shots.slice(0, 32).map(m => m.key))
  assert.equal((await call('pr_job', { jobId:r.jobId })).phase, 'unconfirmed')
  assert.equal((await call('pr_inspect')).active.markers.length, 32)
  assert.equal(writes, 1)
})
