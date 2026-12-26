import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { executable } from './installation.mjs'
import { ensure, fault } from './errors.mjs'

const run = promisify(execFile)
// Fixed, read-only process inventory. No window titles, caller input or command-line data.
const query = [
  "$ErrorActionPreference='Stop'",
  '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)',
  "$rows=@(foreach ($p in [System.Diagnostics.Process]::GetProcessesByName('Adobe Premiere Pro')) {",
  '  [pscustomobject]@{pid=$p.Id;started=$p.StartTime.ToUniversalTime().Ticks.ToString();exe=$p.MainModule.FileName}',
  '})',
  'ConvertTo-Json -InputObject $rows -Compress'
].join('\n')

export async function premiereProcess(signal) {
  ensure(process.platform === 'win32' && process.env.SystemRoot, 'PLATFORM', 'Windows process information is required.')
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  let rows
  try {
    const { stdout } = await run(shell, ['-NoLogo', '-NonInteractive', '-NoProfile', '-Command', query],
      { windowsHide:true, timeout:8000, signal })
    rows = JSON.parse(stdout)
  } catch {
    signal?.throwIfAborted()
    throw fault('PROCESS', 'Cannot verify the Premiere process. Check local process access.')
  }
  ensure(Array.isArray(rows), 'PROCESS', 'Invalid process list.')
  if (!rows.length) return null
  const [p] = rows
  ensure(rows.length === 1 && Number.isInteger(p.pid) && p.pid > 0 && /^\d+$/.test(p.started) &&
    typeof p.exe === 'string' && !path.relative(executable, p.exe), 'PROCESS',
    'Expected one Premiere process from the configured installation.')
  return { pid:p.pid, started:p.started }
}
