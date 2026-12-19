import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import bridge from '../apps/cep/bridge.cjs'
import { panel } from '../adapters/panel.mjs'

test('loopback pairing, origin checks, pause, stale revision, offline cleanup', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-bridge-'))
  const file = path.join(dir, 'session.json')
  const calls = []
  const events = new EventEmitter()
  const ready = once(events, 'ready')
  const app = bridge.listen(async script => {
    calls.push(script)
    return '{"project":null}'
  }, () => {}, () => events.emit('ready'), dir)
  t.after(() => {
    app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await ready
  const { token, port } = JSON.parse(fs.readFileSync(file))
  const send = panel(file)
  assert.equal((await send({ action: 'ping' })).version, 1)
  for (const headers of [{}, { authorization: 'Bearer ' + token, origin: 'https://example.org' }]) {
    const r = await fetch('http://127.0.0.1:' + port + '/v1', {
      method: 'POST', body: '{}', headers: { 'content-type': 'application/json', ...headers }
    })
    assert.equal(r.status, 403)
    await r.text()
  }
  assert.equal(calls.length, 0)
  app.toggle()
  await assert.rejects(send({ action: 'ping' }), { code: 'BUSY' })
  app.toggle()
  const { revision } = await send({ action: 'inspect' })
  assert.equal(revision, bridge.revision({ project: null }))
  await assert.rejects(send({ action: 'execute', revision: 'bad' }), { code: 'STALE' })
  assert.equal(calls.length, 2)
  assert.equal(calls[0], calls[1])
  app.close()
  await assert.rejects(send({ action: 'inspect' }), { code: 'OFFLINE' })
})

test('bridge handles ExtendScript errors and does not dispatch arbitrary commands', async () => {
  const send = async () => 'EvalScript error.'
  assert.equal((await bridge.dispatch(send, { action: 'inspect' })).error.code, 'JSX_FAILURE')
  assert.equal((await bridge.dispatch(send, { action: 'eval' })).error.code, 'BAD_ACTION')
})
