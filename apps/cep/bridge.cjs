// Runs in CEP 11's embedded Node. Do not assume modern Node or browser APIs here.
'use strict'
const fs = require('fs')
const http = require('http')
const crypto = require('crypto')
const path = require('path')

function revision(state) {
  return crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex')
}

function literal(value) {
  // The host receives a data literal, never a script from an MCP client.
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, ch =>
    '\\u' + ('0000' + ch.charCodeAt(0).toString(16)).slice(-4))
}

function error(code, message) {
  return { error: { code, message } }
}

async function dispatch(host, req) {
  async function send(data) {
    const raw = await host('prAtelier(' + literal(data) + ')')
    try {
      return JSON.parse(raw)
    } catch (_) {
      return error('JSX_FAILURE', 'Premiere did not return JSON. Reopen the panel and check for modal dialogs.')
    }
  }
  if (req.action === 'ping') return { version: 1, panelVersion: '0.5.1' }
  if (req.action === 'catalog') return send(req)
  if (!['inspect', 'execute', 'frame', 'effects','mediaPath','lifecycle'].includes(req.action)) return error('BAD_ACTION', 'Unknown action')
  // Playback changes the structural revision on every frame. The fixed
  // transport commands bind the open project and sequence directly in JSX.
  if (req.action==='execute' && req.operations && req.operations.length===1 && ['play','pause'].includes(req.operations[0].op)) {
    const r=await send({action:'transport',command:req.operations[0]})
    if(r.state) r.revision=revision(r.state)
    return r
  }
  const current = await send({ action: 'inspect' })
  if (current.error) return current
  if (req.action === 'inspect') return { state: current, revision: revision(current) }
  if (revision(current) !== req.revision) return error('STALE', 'The active project or timeline has changed.')
  if (req.action === 'execute' && req.effectClipId) {
    const before = await send({ action: 'effects', clipId: req.effectClipId })
    if (before.error) return before
    if (revision(before.effects) !== req.effectRevision) return error('STALE', 'Effect parameters or keys changed.')
  }
  if (Date.now() > req.deadline) return error('EXPIRED', 'Request expired before dispatch.')
  const result = await send(req)
  if (result.state) result.revision = revision(result.state)
  if (result.effects) result.effectRevision = revision(result.effects)
  return result
}

function listen(host, report, ready, folder) {
  const dir = folder || path.join(process.env.APPDATA, 'PrAtelier')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'session.json')
  const token = crypto.randomBytes(32).toString('hex')
  let paused = false
  let busy = false
  const server = http.createServer((req, res) => {
    function end(value, status) {
      res.writeHead(status || 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(value))
    }
    if (req.method !== 'POST' || req.url !== '/v1' || req.headers.origin ||
        req.headers.host !== '127.0.0.1:' + server.address().port ||
        req.headers.authorization !== 'Bearer ' + token ||
        req.headers['content-type'] !== 'application/json') {
      return end(error('DENIED', 'Denied'), 403)
    }
    if (!(Number(req.headers['content-length']) <= 262144)) return end(error('SIZE', 'Invalid length'), 413)
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', part => { raw += part })
    req.on('end', async () => {
      if (paused || busy) return end(error('BUSY', paused ? 'Panel paused' : 'Premiere is busy'))
      busy = true
      try {
        const body = JSON.parse(raw)
        if (!Number.isFinite(body.deadline) || body.deadline < Date.now()) return end(error('EXPIRED', 'Expired'))
        const result = await dispatch(host, body)
        report(new Date().toLocaleTimeString() + ' · ' + (result.error ? result.error.code : body.action))
        end(result)
      } catch (ex) {
        end(error('BRIDGE', String(ex)))
      } finally {
        busy = false
      }
    })
  })
  server.on('error', e => report(String(e)))
  server.listen(0, '127.0.0.1', () => {
    const tmp = file + '.' + token.slice(0, 8)
    fs.writeFileSync(tmp, JSON.stringify({ token, port: server.address().port, version: 1 }), { mode: 0o600 })
    fs.renameSync(tmp, file)
    ready()
  })
  return {
    toggle() { paused = !paused; return paused },
    close() {
      paused = true
      server.close()
      try {
        if (JSON.parse(fs.readFileSync(file)).token === token) fs.unlinkSync(file)
      } catch (_) { /* stale session, or another panel already owns the file */ }
    }
  }
}
module.exports = { listen, dispatch, revision }
