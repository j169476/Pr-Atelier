import assert from 'node:assert/strict'
import test from 'node:test'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { workspace } from '../core/workspace.mjs'
import { createSession } from '../core/session.mjs'

test('offline staging never contacts a running host, launches it or overwrites files', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-prepare-'))
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}))
  const ws = workspace(dir)
  const template = '模板.prproj', file = '新工程.prproj'
  const src = path.join(dir, template)
  const put = content => fs.writeFileSync(src, gzipSync('<PremiereData Version="3"><Project ObjectID="1"/>' +
    '<RootProjectItem ObjectUID="id"/>' + content + '</PremiereData>'))
  let touched = false
  const host = () => { touched = true; throw Error('unexpected host action') }
  const { invoke } = createSession({backend:'panel',write:true,host,ws,processInfo:host,launchEmpty:host})
  const call = async extra => (await invoke('pr_new_project',{file,template,...extra})).data
  fs.writeFileSync(src, 'broken')
  assert.equal((await call()).code,'TEMPLATE')
  for (const tag of ['Sequence','ClipProjectItem','Media']) {
    put('<'+tag+' ObjectUID="x"/>')
    assert.equal((await call()).code,'TEMPLATE_CONTENT')
  }
  put('')
  assert.equal((await call({launch:true})).code,'INVALID_ARGUMENT')
  assert.equal((await call({templateSha256:'f'.repeat(64)})).code,'STALE')
  assert.equal((await call({file:'../bad.prproj'})).code,'PATH')
  assert.equal((await call({file:template})).code,'EXISTS')
  const bytes = fs.readFileSync(src)
  const r = await call()
  assert.equal(r.prepared, true, JSON.stringify(r))
  assert.equal(r.opened,false)
  assert.equal(r.native,false)
  assert.deepEqual(fs.readFileSync(ws.project(file)), bytes)
  assert.equal((await call()).code, 'EXISTS')
  assert.ok((await call({file:'again.prproj',templateSha256:r.file.sha256})).prepared)
  assert.deepEqual(fs.readFileSync(src),bytes)
  assert.equal(touched,false)
})
