import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import bridge from '../apps/cep/bridge.cjs'

const source = readFileSync(new URL('../apps/cep/host.jsx', import.meta.url), 'utf8')
const file = 'D:\\工作区\\剪辑 01.prproj'
const copy = 'D:\\工作区\\副本\\剪辑 01.prproj'
const projectId = 'doc-1'

// Only the static host script runs in the VM. File and the Premiere DOM stay in memory.
function fixture() {
  const calls = [], files = new Set()
  const app = {
    version: '24.5.0', project: null,
    projects: { numProjects: 0 },
    isDocumentOpen() { return this.projects.numProjects > 0 },
    newProject(target) {
      calls.push(['create', target])
      open(target)
      return true
    },
    quit() { calls.push(['quit']) }
  }
  function open(target = file, id = projectId) {
    if (target) files.add(target)
    const project = {
      documentID: id, path: target, name: path.win32.basename(target),
      rootItem: { children: { numItems: 0 } }, sequences: { numSequences: 0 }, activeSequence: null,
      saveResult: 0,
      save() { calls.push(['save', this.path]); return this.saveResult },
      closeDocument() { calls.push(['closeDocument']); return 0 }
    }
    app.projects = { 0: project, numProjects: 1 }
    app.project = project
    return project
  }
  class File {
    constructor(target) {
      this.fsName = path.win32.normalize(target)
      this.name = path.win32.basename(target)
    }
    get exists() { return files.has(this.fsName) }
  }
  const jsx = runInNewContext(source + '\nprAtelier', { app, File, ProjectItemType: { BIN: 2, ROOT: 3 } },
    { codeGeneration: { strings: false, wasm: false } })
  const host = script => jsx(JSON.parse(script.slice('prAtelier('.length, -1)))
  const inspect = () => bridge.dispatch(host, { action: 'inspect' })
  async function command(command, extra = {}) {
    const { state, revision } = await inspect()
    assert.ok(state && revision)
    return bridge.dispatch(host, { action: 'lifecycle', command, revision, deadline: Date.now() + 30000,
      file, ...(command === 'create' ? {} : { projectId }), ...extra })
  }
  return { app, files, calls, open, inspect, command }
}

test('native creation, save and quit use the static JSX and preserve the native save prompt', async () => {
  const { app, calls, inspect, command } = fixture()
  assert.equal((await inspect()).state.projectCount, 0)
  const created = await command('create')
  assert.equal(created.error, undefined)
  assert.equal(created.state.projectCount, 1)
  assert.equal(created.state.project.path, file)
  assert.equal(created.state.project.id, projectId)
  assert.equal(created.revision, bridge.revision(created.state))
  assert.deepEqual(calls, [['create', file]])
  for (const code of [0, true]) {
    app.project.saveResult = code
    const saved = await command('save')
    assert.equal(saved.error, undefined)
    assert.equal(saved.state.project.path, file)
    assert.equal(saved.revision, bridge.revision(saved.state))
  }
  const result = await command('quit')
  assert.equal(result.error, undefined)
  assert.equal(result.quitting, true)
  assert.deepEqual(calls, [['create', file], ['save', file], ['save', file], ['quit']])
})

test('native creation refuses an existing file or any open project, including one without a path', async () => {
  const { calls, files, open, command } = fixture()
  files.add(file)
  assert.ok((await command('create')).error)
  files.clear()
  open(copy)
  assert.ok((await command('create')).error)
  open('')
  for (const op of ['create', 'save', 'quit']) assert.ok((await command(op)).error, op)
  assert.deepEqual(calls, [])
})

test('an unknown project count fails closed even with a matching active project', async () => {
  const { app, calls, open, inspect, command } = fixture()
  delete app.projects
  assert.equal((await inspect()).state.projectCount, null)
  assert.ok((await command('create')).error)
  open()
  delete app.projects
  assert.equal((await inspect()).state.projectCount, null)
  for (const op of ['save', 'quit']) assert.ok((await command(op)).error, op)
  assert.deepEqual(calls, [])
})

test('save and quit bind the path and ID of both the active project and the only open project', async () => {
  const { app, calls, open, command } = fixture()
  for (const op of ['save', 'quit']) {
    const active = open()
    assert.ok((await command(op, { projectId: 'other' })).error)
    assert.ok((await command(op, { file: copy })).error)
    app.projects = { numProjects: 2, 0: active, 1: { ...active, path: copy } }
    assert.ok((await command(op)).error)
    app.projects = { numProjects: 1, 0: { ...active, path: copy } }
    assert.ok((await command(op)).error)
    app.projects[0] = { ...active, documentID: 'other' }
    assert.ok((await command(op)).error)
    app.projects[0] = active
    app.project = { ...active, path: copy }
    assert.ok((await command(op)).error)
    app.project = { ...active, documentID: 'other' }
    assert.ok((await command(op)).error)
  }
  assert.deepEqual(calls, [])
})

test('nonzero or ambiguous native save results cannot be confirmed by an existing file', async () => {
  const { calls, open, command } = fixture()
  const project = open()
  for (const result of [1, -1, false, undefined, null, '0']) {
    project.saveResult = result
    assert.ok((await command('save')).error, String(result))
    assert.deepEqual(calls.splice(0), [['save', file]])
  }
})

test('stale or expired lifecycle commands never reach native mutation', async () => {
  const { calls, open, inspect, command } = fixture()
  const empty = await inspect()
  assert.ok((await command('create', { deadline: Date.now() - 1000 })).error)
  open()
  for (const op of ['save', 'quit']) {
    assert.ok((await command(op, { revision: empty.revision })).error)
    assert.ok((await command(op, { deadline: Date.now() - 1000 })).error)
  }
  assert.deepEqual(calls, [])
})

test('a welcome screen placeholder need not expose a readable project path', async () => {
  const { app, inspect, command } = fixture()
  app.project = { get path() { throw Error('No document') } }
  assert.equal((await inspect()).state.projectCount, 0)
  assert.equal((await command('create')).state.project.id, projectId)
})
