import { randomUUID, createHash } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ensure, failure, fault } from './errors.mjs'
import { summary } from './plan.mjs'
import { fingerprint } from './workspace.mjs'
import { launchPremiere } from './open-project.mjs'
import { premiereProcess } from './premiere-process.mjs'
import { stageTemplate } from './project-template.mjs'

const sameProcess = (a, b) => !!a && !!b && a.pid === b.pid && a.started === b.started
const samePath = (a, b) => !!a && !!b && !path.relative(a, b)

export async function projectProof(ws, file, signal) {
  const target = ws.project(file)
  const mark = fingerprint(target)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(target, { signal })) hash.update(chunk)
  ensure(mark === fingerprint(ws.project(file)), 'STALE', 'Project changed while verifying its file.')
  return { stamp:mark, file, bytes:statSync(target).size, sha256:hash.digest('hex') }
}

function single(ws, file, current, id) {
  const p = current.state.project
  ensure(current.state.projectCount === 1 && p?.id && p.path && (!id || id === p.id) &&
    samePath(ws.project(file), p.path), 'PROJECT_MISMATCH',
    'Expected one open project with the requested workspace path and document ID.')
  return { id:p.id, name:p.name, file:ws.relative(p.path) }
}

export function projectLifecycle(options, journal) {
  const { host, ws, processInfo = premiereProcess, launchEmpty = launchPremiere,
    startupTimeout = 120000, exitTimeout = 45000, pollMs = 500 } = options
  let saved

  async function inspect(signal) {
    const ping = await host({ action:'ping' }, signal)
    ensure(['0.5.0','0.5.1'].includes(ping.panelVersion), 'PANEL', 'Install the signed Pr Atelier 0.5.1 panel and restart Premiere.')
    return host({ action:'inspect' }, signal)
  }

  async function waitForPanel(signal, progress) {
    const timeout = AbortSignal.timeout(startupTimeout)
    const waiting = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      for (;;) {
        waiting.throwIfAborted()
        try { return await inspect(waiting) }
        catch (err) {
          if (!['OFFLINE','BUSY'].includes(err.code)) throw err
          progress(err.code === 'OFFLINE' ? 'panel offline' : 'panel busy')
        }
        await delay(pollMs, undefined, { signal:waiting })
      }
    } catch (err) {
      if (waiting.aborted) throw fault('UNCONFIRMED', 'Startup interrupted. Check Premiere and the panel before retrying.')
      throw err
    }
  }

  async function quit(req, owner, signal, progress) {
    const timeout = AbortSignal.timeout(exitTimeout)
    const waiting = signal ? AbortSignal.any([signal, timeout]) : timeout
    progress('requesting native quit')
    try {
      // CEP can go away before the JSX callback. Only an empty, verified process list proves exit.
      let acknowledged = false
      try {
        const reply = await host(req, waiting)
        acknowledged = reply?.quitting === true
      } catch (err) {
        if (!['OFFLINE','UNCONFIRMED','JSX_FAILURE'].includes(err.code)) throw err
      }
      progress('waiting for exit')
      for (;;) {
        waiting.throwIfAborted()
        const current = await processInfo(waiting)
        if (!current) return { exited:true, pid:owner.pid, acknowledged }
        ensure(sameProcess(owner, current), 'UNCONFIRMED', 'Premiere was replaced. Check the new process.')
        await delay(pollMs, undefined, { signal:waiting })
      }
    } catch (err) {
      if (!waiting.aborted && err.code !== 'PROCESS') throw err
      throw fault('UNCONFIRMED', 'Exit not confirmed. Check for a save prompt or background work. Do not repeat quit.')
    }
  }

  async function run(command, args, signal, notify) {
    const { file, revision, launch } = args
    const creating = command === 'create'
    if (creating && args.template) return stageTemplate(ws, args, signal)
    ensure(!args.templateSha256, 'INVALID_ARGUMENT', 'Supply template with templateSha256.')
    const target = creating ? ws.output(file, 'prproj') : ws.project(file)
    const original = creating ? null : fingerprint(target)
    signal?.throwIfAborted()
    const owner = await processInfo(signal)
    if (!owner) ensure(creating && launch, 'OFFLINE', 'Start Premiere or use launch=true when creating a project.')
    const receipt = saved
    if (command === 'quit') {
      ensure(receipt && args.saveId === receipt.id && receipt.expires > Date.now() &&
        sameProcess(owner, receipt.owner) && samePath(receipt.target, target) &&
        revision === receipt.revision && original === receipt.stamp,
        'SAVE_REQUIRED', 'Save this project with pr_save_project in this session and use its latest revision and saveId.')
    }
    const job = { id:randomUUID(), requested:[command === 'quit' ? 'quit' : command + 'Project'],
      revision:revision ?? null, startup:creating }
    journal.start(job)
    const start = performance.now()
    let n = 0, result, dispatched = false
    const progress = stage => {
      const elapsedMs = Math.round(performance.now() - start)
      if (stage === job.progress?.stage && elapsedMs - job.progress.elapsedMs < 10000) return
      job.progress = { stage, elapsedMs }
      try { journal.step(job.id, job.progress) } catch { job.traceLost = true }
      try { notify?.(++n, job.id + ' ' + stage + ' (' + elapsedMs + ' ms)') } catch { /* optional */ }
    }
    try {
      let current, pid
      if (!owner) {
        // A stale or paused pairing does not authorize another launch.
        try {
          await host({ action:'ping' }, signal)
          throw fault('PROCESS', 'Panel is already online. Check the Premiere installation.')
        } catch (err) { if (err.code !== 'OFFLINE') throw err }
        ensure(!await processInfo(signal), 'BUSY', 'Premiere started during preflight.')
        signal?.throwIfAborted()
        progress('starting Premiere')
        pid = await launchEmpty()
        current = await waitForPanel(signal, progress)
      } else current = await inspect(signal)
      const process = await processInfo(signal)
      ensure(owner ? sameProcess(owner, process) : !!process && pid === process.pid,
        'PROCESS', 'Premiere changed during preflight. No project command sent.')
      let project
      if (creating) {
        ensure(current.state.projectCount === 0 && !current.state.project, 'PROJECT_OPEN',
          'Native creation needs an empty session. Pass template with a saved empty workspace .prproj and omit launch to prepare a file offline.')
        ws.output(file, 'prproj')
      } else {
        ensure(current.revision === revision && !(command === 'quit' && receipt.edited), 'STALE', 'Project changed. Inspect before continuing.')
        project = single(ws, file, current, command === 'quit' ? receipt.projectId : undefined)
        if (command === 'quit') {
          const disk = await projectProof(ws, file, signal)
          ensure(disk.sha256 === receipt.sha256, 'STALE', 'Saved file contents changed.')
          ensure(sameProcess(owner, await processInfo(signal)), 'PROCESS', 'Premiere changed during disk verification.')
        }
        ensure(original === fingerprint(ws.project(file)), 'STALE', 'Project file changed during preflight.')
      }
      signal?.throwIfAborted()
      if (command === 'quit') ensure(receipt.expires > Date.now(), 'SAVE_REQUIRED', 'Save receipt expired during verification.')
      const req = { action:'lifecycle', command, file:target, projectId:project?.id, revision:current.revision }
      saved = undefined
      dispatched = true
      if (command === 'quit') {
        const exit = await quit(req, process, signal, progress)
        result = { jobId:job.id, project, revision, ...exit }
        progress('exited')
      } else {
        progress(creating ? 'creating project' : 'saving project')
        const after = await host(req, signal)
        ensure(after?.state && after.revision, 'UNCONFIRMED', 'Check project and disk before retrying.')
        project = single(ws, file, after, project?.id)
        const counts = summary(after.state)
        if (creating) ensure(!counts.items && !counts.sequences && !after.state.active, 'UNCONFIRMED',
          'New project has unexpected content. Inspect before continuing.')
        const { stamp, ...disk } = await projectProof(ws, project.file, signal)
        result = { jobId:job.id, project, revision:after.revision, summary:counts, file:disk }
        if (creating) Object.assign(result, { created:true, launched:!owner, native:true })
        else {
          const expires = Date.now() + 600000
          saved = { id:job.id, owner:process, projectId:project.id, target, stamp, sha256:disk.sha256,
            revision:after.revision, expires }
          Object.assign(result, { saved:true, saveId:job.id, expires:new Date(expires).toISOString() })
        }
        progress(creating ? 'created' : 'saved')
      }
      job.phase = 'done'
      job.result = { jobId:job.id, completed:1, revision:result.revision, files:result.file ? [result.file] : undefined,
        after:result.summary, exited:result.exited }
      if (job.traceLost) result.warning = 'Some progress could not be recorded.'
      return result
    } catch (err) {
      if (dispatched && (signal?.aborted || !err.code || ['OFFLINE','JSX_FAILURE','PATH'].includes(err.code))) {
        err = fault('UNCONFIRMED', 'Check the project, process and files before attempting another command.')
      }
      job.phase = 'failed'
      job.error = failure(err)
      err.jobId = job.id
      throw err
    } finally {
      try { journal.finish(job) }
      catch { if (result) result.warning = 'Verified the operation but could not store its receipt.' }
    }
  }
  return { run, changed() { if (saved) saved.edited = true } }
}
