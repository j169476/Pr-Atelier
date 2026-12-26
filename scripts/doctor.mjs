import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { executable, preset, workDir, home } from '../core/installation.mjs'
import { connect } from './client.mjs'

const installed = path.join(process.env.APPDATA || '', 'Adobe/CEP/extensions/local.pratelier')
function check(label, valid, message) {
  console.log((valid ? '[OK] ' : '[--] ') + label, message || '')
  if (!valid) process.exitCode = 1
}
check('Node.js', Number(process.versions.node.split('.')[0]) >= 22, process.version)
check('Premiere Pro', fs.existsSync(executable), executable)
check('H.264 preset', fs.existsSync(preset), preset)
for (const tool of ['ffmpeg', 'ffprobe']) {
  const r = spawnSync(tool, ['-version'], { encoding: 'utf8', windowsHide: true })
  check(tool, r.status === 0, r.stdout?.split(' ').slice(0, 3).join(' ') || 'Missing on PATH')
}
const files = ['CSXS/manifest.xml', 'host.jsx', 'bridge.cjs', 'index.html', 'panel.js']
const upToDate = files.every(name => {
  const current = path.join(installed, name)
  return fs.existsSync(current) && fs.readFileSync(current).equals(fs.readFileSync(path.join(home, 'apps/cep', name)))
})
check('CEP panel matches source', upToDate, upToDate ? installed : 'Run npm.cmd run setup and reopen the panel.')
const { client, ok } = await connect(['--backend', 'panel'])
try {
  const { tools } = await client.listTools()
  check('MCP stdio', tools.some(t => t.name === 'pr_inspect'), tools.map(t => t.name).join(' '))
  const caps = await ok('pr_capabilities')
  console.log('Offline speech:', caps.speech.installed ? caps.speech.engine : 'Optional. Run npm.cmd run setup:speech',
    '· Pr WAV preset:', caps.speech.sequencePreset)
  check('CEP pairing', caps.connection.online && caps.connection.panelVersion === '0.5.0', caps.connection.reason || caps.connection.panelVersion || 'Reopen Pr Atelier.')
  if (caps.connection.online) {
    const r = await ok('pr_inspect', { section: 'project' })
    check('ExtendScript', !!r.version, 'Pr ' + r.version + ' · ' + r.summary.sequences + ' sequences · ' + r.summary.items + ' project items')
    if (r.warning) console.warn(r.warning)
  }
  console.log('Default workspace:', workDir)
} finally {
  await client.close()
}
