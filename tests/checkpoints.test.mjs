import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { checkpoints } from '../core/checkpoints.mjs'
import { workspace } from '../core/workspace.mjs'

const original = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0x80])
const revision = createHash('sha256').update(original).digest('hex')
const snapshot = { op: 'snapshot' }
const restore = (checkpointId, file = 'work/recovered.prproj') => ({ op: 'restoreCheckpoint', checkpointId, file })

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-checkpoints-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const ws = workspace(dir)
  const store = path.join(ws.root, '.pr-atelier-checkpoints')
  fs.mkdirSync(path.join(ws.root, 'work'))
  const source = path.join(ws.root, 'work', '原版.prproj')
  fs.writeFileSync(source, original)
  const state = { project: { path: source }, active: { id: 'sequence-1' }, sequences: [{ id: 'sequence-1' }] }
  const api = checkpoints(ws)
  const save = () => api.prepare(state, snapshot).commit()
  return { ws, store, source, state, api, save }
}

test('planning and listing are read-only, the stored copy survives changes to the source and session', t => {
  const { ws, store, source, state, api } = fixture(t)
  const plan = api.prepare(state, snapshot)
  assert.deepEqual(plan.preview, { source: 'work/原版.prproj', sequenceId: 'sequence-1',
    bytes: original.length, savedRevision: revision })
  assert.deepEqual(api.list(), { total: 0, checkpoints: [] })
  assert.equal(fs.existsSync(store), false)
  const info = plan.commit()
  assert.ok(Number.isFinite(Date.parse(info.createdAt)))
  assert.deepEqual(fs.readFileSync(source), original)
  fs.writeFileSync(source, 'newer edit')
  const restarted = checkpoints(ws)
  assert.deepEqual(restarted.inspect(info.checkpointId), info)
  assert.deepEqual(restarted.list(), { total: 1, checkpoints: [info] })
  const op = { ...restore(info.checkpointId), savedRevision: revision }
  const target = path.join(ws.root, op.file)
  const recovery = restarted.prepare(state, op)
  assert.deepEqual(recovery.preview, { ...info, file: op.file })
  assert.equal(fs.existsSync(target), false)
  assert.deepEqual(recovery.commit(), { op: 'openRevision', checkpointId: info.checkpointId,
    file: op.file, path: target, sequenceId: 'sequence-1', savedRevision: revision })
  assert.deepEqual(fs.readFileSync(target), original)
  assert.equal(fs.readFileSync(source, 'utf8'), 'newer edit')
  assert.throws(() => recovery.commit(), { code: 'EXISTS' })
})

test('workspace, active sequence, saved revision and exclusive restore destination are checked', t => {
  const { ws, source, api, state, store } = fixture(t)
  const other = fixture(t)
  assert.throws(() => api.prepare(other.state, snapshot), { code: 'SCOPE' })
  for (const active of [null, { id: 'foreign' }]) {
    assert.throws(() => api.prepare({ ...state, active }, snapshot), { code: 'NO_SEQUENCE' })
  }
  const pending = api.prepare(state, snapshot)
  fs.writeFileSync(source, 'different')
  assert.throws(() => pending.commit(), { code: 'STALE' })
  assert.throws(() => api.prepare(state, { ...snapshot, savedRevision: revision }), { code: 'STALE' })
  assert.equal(fs.existsSync(store), false)
  const { checkpointId } = api.prepare(state, snapshot).commit()
  assert.throws(() => api.inspect('../outside'), { code: 'UNKNOWN_CHECKPOINT' })
  assert.throws(() => api.prepare(state, { ...restore(checkpointId), savedRevision: revision }), { code: 'STALE' })
  assert.throws(() => api.prepare(state, restore(checkpointId, 'work/原版.prproj')), { code: 'EXISTS' })
  assert.throws(() => api.prepare(state, restore(checkpointId, 'other.prproj')), { code: 'SCOPE' })
  assert.throws(() => api.prepare(state, restore(checkpointId, 'work/../other.prproj')), { code: 'PATH' })
  assert.throws(() => api.prepare(state, restore(checkpointId, 'work/out.txt')), { code: 'EXTENSION' })
  const recovery = api.prepare(state, restore(checkpointId))
  const target = path.join(ws.root, 'work', 'recovered.prproj')
  fs.writeFileSync(target, 'occupied')
  assert.throws(() => recovery.commit(), { code: 'EXISTS' })
  assert.equal(fs.readFileSync(target, 'utf8'), 'occupied')
  fs.cpSync(store, other.store, { recursive: true })
  assert.throws(() => other.api.inspect(checkpointId), { code: 'CHECKPOINT' })
})

test('recovery needs only the checkpoint and the original directory, and always uses a new name', t => {
  const { api, source, save } = fixture(t)
  const { checkpointId } = save()
  fs.unlinkSync(source)
  assert.throws(() => api.prepare({}, restore(checkpointId, 'work/原版.prproj')), { code: 'SCOPE' })
  const restored = api.prepare({}, restore(checkpointId)).commit()
  assert.deepEqual(fs.readFileSync(restored.path), original)
  assert.equal(fs.existsSync(source), false)
})

test('list is paged newest first and corrupted metadata cannot block another checkpoint', t => {
  const { store, api, save } = fixture(t)
  const first = save(), second = save(), third = save()
  const file = id => path.join(store, id + '.json')
  for (const [i, info] of [first, second, third].entries()) {
    const name = file(info.checkpointId)
    const data = JSON.parse(fs.readFileSync(name, 'utf8'))
    data.createdAt = info.createdAt = new Date(i * 1000).toISOString()
    fs.writeFileSync(name, JSON.stringify(data))
  }
  assert.deepEqual(api.list({ offset: 0, limit: 1 }), { total: 3, checkpoints: [third] })
  assert.deepEqual(api.list({ offset: 1, limit: 5 }), { total: 3, checkpoints: [second, first] })
  assert.throws(() => api.list({ offset: -1 }), { code: 'INVALID_ARGUMENT' })
  fs.writeFileSync(file(second.checkpointId), '{')
  assert.throws(() => api.inspect(second.checkpointId), { code: 'CHECKPOINT' })
  assert.deepEqual(api.list(), { total: 2, checkpoints: [third, first] })
  const recovered = api.prepare({}, restore(first.checkpointId)).commit()
  assert.deepEqual(fs.readFileSync(recovered.path), original)
})

test('digest mismatch after planning stops restore without creating an output', t => {
  const { ws, store, state, api, save } = fixture(t)
  const { checkpointId } = save()
  const recovery = api.prepare(state, restore(checkpointId))
  fs.writeFileSync(path.join(store, checkpointId + '.prproj'), Buffer.alloc(original.length))
  assert.throws(() => api.inspect(checkpointId), { code: 'CHECKPOINT' })
  assert.throws(() => recovery.commit(), { code: 'CHECKPOINT' })
  assert.equal(fs.existsSync(path.join(ws.root, 'work', 'recovered.prproj')), false)
})

test('linked checkpoint files are rejected', t => {
  const { ws, store, api, save } = fixture(t)
  const { checkpointId } = save()
  try {
    fs.linkSync(path.join(store, checkpointId + '.prproj'), path.join(ws.root, 'second-name.prproj'))
  } catch (e) {
    if (e.code === 'EPERM') return t.skip('This environment cannot create a hard link.')
    throw e
  }
  assert.throws(() => api.inspect(checkpointId), { code: 'CHECKPOINT' })
})

test('redirected storage cannot receive or list checkpoints', t => {
  const { source, store, api, save } = fixture(t)
  try {
    fs.symlinkSync(path.dirname(source), store, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (e) {
    if (e.code === 'EPERM') return t.skip('This environment cannot create a directory link.')
    throw e
  }
  assert.throws(() => api.list(), { code: 'CHECKPOINT' })
  assert.throws(() => save(), { code: 'CHECKPOINT' })
  assert.deepEqual(fs.readdirSync(path.dirname(source)), [path.basename(source)])
})
