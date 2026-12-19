import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { ensure, fault } from './errors.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const digest = data => createHash('sha256').update(data).digest('hex')
const maxBytes = 32 * 1024 * 1024
const storage = '.pr-atelier-checkpoints'

// Store the saved bytes as-is. No private project format or open Premiere
// session is needed to list, inspect or copy a checkpoint.
export function checkpoints(ws) {
  const dir = path.join(ws.root, storage)
  const workspace = digest(ws.root)
  const project = id => path.join(dir, id + '.prproj')
  const manifest = id => path.join(dir, id + '.json')

  function directory(create = false) {
    if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const s = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (!s) return false
    ensure(s.isDirectory() && !s.isSymbolicLink() && !path.relative(dir, fs.realpathSync(dir)),
      'CHECKPOINT', 'Invalid workspace checkpoint directory.')
    return true
  }

  function read(file, max = maxBytes) {
    const s = fs.lstatSync(file, { throwIfNoEntry: false })
    ensure(s?.isFile() && s.nlink === 1 && ws.contains(file), 'CHECKPOINT', 'Missing or linked checkpoint file.')
    ensure(s.size > 0 && s.size <= max, 'SIZE', 'Empty or oversized checkpoint file.')
    return fs.readFileSync(file)
  }

  function metadata(id) {
    ensure(typeof id === 'string' && uuid.test(id) && directory() && fs.existsSync(manifest(id)),
      'UNKNOWN_CHECKPOINT', 'No such checkpoint in this workspace.')
    const bytes = read(manifest(id), 16 * 1024)
    let m
    try { m = JSON.parse(bytes.toString('utf8')) }
    catch { throw fault('CHECKPOINT', 'Unreadable checkpoint metadata.') }
    ensure(m?.checkpointId === id && m.workspace === workspace && typeof m.createdAt === 'string' && Number.isFinite(Date.parse(m.createdAt)) &&
      typeof m.sequenceId === 'string' && m.sequenceId && typeof m.savedRevision === 'string' && /^[a-f0-9]{64}$/.test(m.savedRevision) &&
      Number.isSafeInteger(m.bytes) && m.bytes > 0 && m.bytes <= maxBytes &&
      typeof m.source === 'string' && /\.prproj$/i.test(m.source) && !path.isAbsolute(m.source) &&
      !m.source.split(/[\\/]/).some(part => !part || part === '.' || part === '..' || part === storage),
      'CHECKPOINT', 'Invalid checkpoint identity or metadata.')
    const { checkpointId, createdAt, source, sequenceId, savedRevision } = m
    return { checkpointId, createdAt, source, sequenceId, bytes: m.bytes, savedRevision }
  }

  function verified(info) {
    const data = read(project(info.checkpointId))
    ensure(data.length === info.bytes && digest(data) === info.savedRevision,
      'CHECKPOINT', 'Checkpoint bytes differ from the saved revision.')
    return data
  }

  function list({ limit = 20, offset = 0 } = {}) {
    ensure(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100 && Number.isSafeInteger(offset) && offset >= 0,
      'INVALID_ARGUMENT', 'Use a nonnegative offset and a checkpoint limit from 1 to 100.')
    const records = []
    for (const name of directory() ? fs.readdirSync(dir) : []) {
      if (!name.endsWith('.json')) continue
      try { records.push(metadata(name.slice(0, -5))) }
      catch (err) {
        // A damaged manifest must not block recovery of another checkpoint.
        if (!['CHECKPOINT', 'UNKNOWN_CHECKPOINT', 'SIZE'].includes(err.code)) throw err
      }
    }
    records.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    return { total: records.length, checkpoints: records.slice(offset, offset + limit) }
  }

  function inspect(id) {
    const info = metadata(id)
    verified(info)
    return info
  }

  function prepare(state, op) {
    const { file, checkpointId, savedRevision } = op
    if (op.op === 'restoreCheckpoint') {
      const info = inspect(checkpointId)
      ensure(savedRevision === undefined || savedRevision === info.savedRevision, 'STALE', 'Checkpoint changed.')
      const output = ws.output(file, 'prproj')
      const original = path.join(ws.root, info.source)
      ensure(!path.relative(path.dirname(original), path.dirname(output)) && path.relative(original, output),
        'SCOPE', 'Restore to a new .prproj beside the original.')
      return { preview: { ...info, file }, commit() {
        ensure(ws.output(file, 'prproj') === output, 'STALE', 'Restore target changed.')
        fs.writeFileSync(output, verified(info), { flag: 'wx' })
        return { op: 'openRevision', path: output, sequenceId: info.sequenceId, file,
          savedRevision: info.savedRevision, checkpointId }
      } }
    }

    ensure(op.op === 'snapshot', 'INVALID_ARGUMENT', 'Expected a checkpoint operation.')
    const input = state.project?.path, sequenceId = state.active?.id
    ensure(input && /\.prproj$/i.test(input) && ws.contains(input), 'SCOPE', 'Save a working project in this workspace.')
    ensure(typeof sequenceId === 'string' && sequenceId && state.sequences?.some(s => s.id === sequenceId),
      'NO_SEQUENCE', 'Activate a sequence in this project.')
    const source = path.relative(ws.root, input).split(path.sep).join('/')
    ensure(!source.toLowerCase().startsWith(storage + '/'), 'SCOPE', 'Use a working project outside checkpoint storage.')
    const data = read(input)
    const info = { source, sequenceId, bytes: data.length, savedRevision: digest(data) }
    ensure(savedRevision === undefined || savedRevision === info.savedRevision, 'STALE', 'Saved project changed.')
    return { preview: { ...info }, commit() {
      ensure(digest(read(input)) === info.savedRevision, 'STALE', 'Saved project changed.')
      directory(true)
      const id = randomUUID()
      const record = { ...info, checkpointId: id, createdAt: new Date().toISOString() }
      const options = { flag: 'wx', mode: 0o600 }
      fs.writeFileSync(project(id), data, options)
      fs.writeFileSync(manifest(id), JSON.stringify({ ...record, workspace }), options)
      return record
    } }
  }

  return { prepare, list, inspect }
}
