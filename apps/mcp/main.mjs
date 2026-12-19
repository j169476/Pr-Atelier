import { parseArgs } from 'node:util'
import { mkdirSync } from 'node:fs'
import { workspace } from '../../core/workspace.mjs'
import { createSession } from '../../core/session.mjs'
import { workDir } from '../../core/installation.mjs'
import { panel } from '../../adapters/panel.mjs'
import { serve } from './server.mjs'

try {
  const { values } = parseArgs({ options: {
    backend: { type: 'string', default: 'mock' },
    root: { type: 'string' }, write: { type: 'boolean', default: false },
    preview: { type: 'boolean', default: false }
  } })
  const { backend, root, write, preview } = values
  if (!['mock','panel'].includes(backend) || (backend === 'mock' && (root || preview))) {
    throw Error('Usage: --backend mock [--write] | --backend panel [--root DIR] [--write] [--preview]')
  }
  if (backend === 'panel' && !root) mkdirSync(workDir, { recursive: true })
  const ws = backend === 'panel' ? workspace(root || workDir) : null
  const host = ws ? panel() : (await import('../../adapters/mock.mjs')).mock()
  await serve(createSession({ backend, ws, host, write, preview }))
} catch (err) {
  console.error('Pr Atelier:', err.message)
  process.exitCode = 1
}
