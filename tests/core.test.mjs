import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { mock } from '../adapters/mock.mjs'
import { createSession } from '../core/session.mjs'
import { workspace } from '../core/workspace.mjs'
import { prepare } from '../core/plan.mjs'

function setup(extra = {}) {
  const { invoke } = createSession({ backend: 'mock', write: true, host: mock(), ...extra })
  const call = async (...args) => (await invoke(...args)).data
  const read = () => call('pr_inspect')
  const plan = async (...operations) => call('pr_plan', { revision: (await read()).revision, operations })
  const commit = async (...ops) => {
    const { planId, revision, message } = await plan(...ops)
    assert.ok(planId, message)
    const result = await call('pr_apply', { planId, revision })
    assert.equal(result.status, 'ok', result.message)
    return read()
  }
  return { call, read, plan, commit }
}

test('JSX against mock DOM: bins, subclips, ordered edits, tracks, trim and remove', async () => {
  const { commit, call } = setup()
  const first = await commit({ op: 'bin', name: '素材箱' })
  const loaded = await commit({ op: 'import', binId: first.items.at(-1).id, files: ['A.mp4', 'B.mp4'] })
  const itemId = loaded.items.at(-1).id
  assert.equal(loaded.items.at(-1).parentId, first.items.at(-1).id)
  const clips = await commit({ op: 'subclip', itemId, start: 1, end: 3, name: '中段' })
  const built = await commit({ op: 'sequence', itemIds: [clips.items.at(-1).id, itemId], name: '剪辑' })
  assert.equal(built.active.end, 6)
  assert.equal(built.active.tracks[0].clips[0].name, '中段')
  const clipId = built.active.tracks[0].clips[1].id
  const edited = await commit({ op: 'range', start: 0.5, end: 5.5 },
    { op: 'mute', kind: 'audio', track: 0, muted: true },
    { op: 'trimEnd', clipId, end: 5 }, { op: 'renameClip', clipId, name: '结束' },
    { op: 'enableClip', clipId, enabled: false }, { op: 'save' })
  const last = edited.active.tracks[0].clips[1]
  assert.equal(last.end, 5)
  assert.equal(last.sourceOut, 3)
  assert.equal(last.name, '结束')
  assert.equal(last.disabled, true)
  assert.equal(edited.active.tracks[2].muted, true)
  assert.equal(edited.active.inPoint, 0.5)
  const removed = await commit({ op: 'removeClip', clipId })
  assert.equal(removed.summary.clips, 3)
  const replaced = await commit({ op: 'insert', itemId, at: 6, videoTrack: 1, audioTrack: 1 })
  assert.equal(replaced.summary.clips, 5)
  const switched = await commit({ op: 'openSequence', sequenceId: first.active.id })
  assert.equal(switched.active.name, 'Demo')
  const page = await call('pr_inspect', { section: 'items', limit: 1, offset: 1 })
  assert.equal(page.items.length, 1)
  assert.equal(page.active, undefined)
})

test('invalid requests and ambiguous plans fail before mutation', async () => {
  const { plan, read } = setup()
  const { revision } = await read()
  for (const ops of [
    [{ op: 'eval', code: 'noop' }], [{ op: 'save', path: 'other' }],
    [{ op: 'insert', itemId: '3', at: -1, videoTrack: 0, audioTrack: 0 }],
    [{ op: 'trimEnd', clipId: '6', end: 4 }], [{ op: 'enableClip', clipId: 'bad', enabled: true }],
    [{ op: 'marker', at: 5, name: 'x', end: 1 }], [{ op: 'mute', kind: 'audio', track: 44, muted: false }],
    [{ op: 'save' }, { op: 'seek', at: 0 }], [{ op: 'removeClip', clipId: '6' }, { op: 'save' }],
    [{ op: 'sequence', name: 'x', itemIds: ['bad'] }], [{ op: 'newProject', file: 'x.prproj' }]
  ]) assert.equal((await plan(...ops)).status, 'error')
  assert.equal((await read()).revision, revision)
})

test('mismatched project and sequence are isolated', async () => {
  const { state } = await mock()({ action: 'inspect' })
  state.sequences = []
  const { read, plan } = setup({ host: async () => ({ state, revision: 'a'.repeat(64) }) })
  assert.equal((await read()).active, null)
  assert.equal((await plan({ op: 'seek', at: 2 })).code, 'NO_SEQUENCE')
})

test('concurrent and unconfirmed writes cannot be replayed', async () => {
  const inner = mock()
  let rejectWrite, attempts = 0
  const host = async req => {
    if (req.action !== 'execute') return inner(req)
    attempts++
    return new Promise((_, reject) => { rejectWrite = reject })
  }
  const { call, plan } = setup({ host })
  const { planId, revision } = await plan({ op: 'seek', at: 1 })
  const pending = call('pr_apply', { planId, revision })
  assert.equal((await call('pr_apply', { planId, revision })).code, 'BUSY')
  await new Promise(resolve => setImmediate(resolve))
  rejectWrite(Object.assign(Error('unknown result'), { code: 'UNCONFIRMED' }))
  assert.equal((await pending).code, 'UNCONFIRMED')
  assert.equal((await call('pr_apply', { planId, revision })).code, 'CONSUMED')
  assert.equal(attempts, 1)
})

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-atelier-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const root = path.join(dir, '工作区')
  fs.mkdirSync(root)
  const file = path.join(root, 'src.mp4')
  fs.writeFileSync(file, 'test')
  const project = path.join(root, 'demo.prproj')
  fs.writeFileSync(project, 'test')
  return { dir, root, file, project, ws: workspace(root) }
}

test('workspace rejects traversal, alternate streams and overwrites', t => {
  const { dir, file, ws, project } = fixture(t)
  assert.equal(ws.input('src.mp4'), file)
  for (const bad of ['../src.mp4', '..\\file.mp4', 'X:\\foo.mp4', 'a:b.mp4', 'nul.mp4', 'a./b.mp4', 'src.mp4', '/out.mp4']) {
    assert.throws(() => ws.output(bad, 'mp4'))
  }
  assert.throws(() => ws.input('demo.prproj'))
  assert.throws(() => ws.output('cut.xml', 'mp4'))
  assert.ok(ws.contains(project))
  assert.throws(() => prepare({ project: { path: dir } }, [{ op: 'save' }], ws), { code: 'SCOPE' })
})

test('workspace rejects an external symlink or Windows junction', t => {
  const { dir, root, ws } = fixture(t)
  const outside = path.join(dir, 'outside')
  fs.mkdirSync(outside)
  try {
    fs.symlinkSync(outside, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch (e) {
    if (e.code === 'EPERM') return t.skip('This environment cannot create a directory link.')
    throw e
  }
  assert.throws(() => ws.output('link/escape.mp4','mp4'))
})

test('media changes and newly occupied outputs invalidate pending operations', async t => {
  const { ws, project, file, root } = fixture(t)
  const inner = mock()
  const host = async req => {
    assert.equal(req.action, 'inspect')
    const r = await inner(req)
    r.state.project.path = project
    return r
  }
  const { call, plan } = setup({ ws, host, backend: 'panel' })
  const pending = await plan({ op: 'import', files: ['src.mp4'] })
  fs.appendFileSync(file, 'change')
  assert.equal((await call('pr_apply', { planId: pending.planId, revision: pending.revision })).code, 'STALE')
  const out = await call('pr_export', { revision: pending.revision, file: 'out.xml', format: 'xml' })
  fs.writeFileSync(path.join(root, 'out.xml'), 'existing')
  assert.equal((await call('pr_apply', { planId: out.planId, revision: out.revision })).code, 'EXISTS')
})
