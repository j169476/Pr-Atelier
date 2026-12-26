import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fault } from '../core/errors.mjs'

export function panel(file = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), 'PrAtelier', 'session.json')) {
  return async (request, signal) => {
    let session
    try {
      session = JSON.parse(await fs.readFile(file, 'utf8'))
    } catch (err) {
      if (err.code === 'ENOENT') throw fault('OFFLINE', 'Open Window > Extensions > Pr Atelier in Premiere Pro 2024.')
      throw fault('PAIRING', 'Cannot read the session. Reopen the Pr Atelier panel.')
    }
    const { token, port, version } = session || {}
    if (version !== 1 || !/^[a-f0-9]{64}$/.test(token) || !Number.isInteger(port) || port <= 0 || port > 65535) {
      throw fault('PAIRING', 'Reopen the Pr Atelier panel.')
    }
    // Opening and indexing a large working copy can outlast a normal panel
    // request. Keep the short pre-dispatch deadline even for slow host work.
    const nativeWrite = request.action === 'lifecycle' && ['create','save'].includes(request.command)
    const timeout = nativeWrite || request.starting === true ? 120000
      : request.operations?.some(op => op.op === 'exportMedia') ? 600000
      : request.operations?.some(op => op.op === 'openRevision') ? 120000 : 30000
    const controller = AbortSignal.timeout(timeout)
    let result
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/v1', {
        method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify({ ...request, deadline: Date.now() + 30000 }),
        signal: signal ? AbortSignal.any([signal, controller]) : controller
      })
      result = await response.json()
    } catch (err) {
      if (err.cause?.code === 'ECONNREFUSED') throw fault('OFFLINE', 'Reopen the Pr Atelier panel.')
      throw fault('UNCONFIRMED', 'No response. Inspect the project and output files before retrying.')
    }
    if (result.error) throw fault(result.error.code, result.error.message, result.error.completed)
    return result
  }
}
