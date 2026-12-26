import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { ensure, failure, fault } from './errors.mjs'
import { executable, premiere } from './installation.mjs'
import { fingerprint } from './workspace.mjs'
import { ownSequence, summary } from './plan.mjs'

export async function launchPremiere(target) {
  ensure(path.isAbsolute(executable), 'INSTALLATION', 'Set PR_HOME to the absolute Premiere installation directory.')
  try {
    const child = spawn(executable, target === undefined ? [] : [target], { cwd: premiere, detached: true, stdio: 'ignore' })
    await once(child, 'spawn')
    child.unref()
    return child.pid
  } catch {
    throw fault('LAUNCH', 'Could not start Premiere. Check PR_HOME or run npm run doctor.')
  }
}

// An offline CEP panel cannot accept a command. Send the project to the
// configured application once, then use only read requests to verify it.
export async function openProject({ host, ws, launchProject = launchPremiere, startupTimeout = 120000 },
  journal, { file, launch }, signal, notify) {
  const target = ws.project(file)
  const stamp = fingerprint(target)
  function unchanged() {
    ensure(fingerprint(ws.project(file)) === stamp, 'STALE', 'Project file changed. Inspect before proceeding.')
  }
  function verify(snapshot, started) {
    const { state, revision } = snapshot
    const project = state.project
    ensure(project && ws.contains(project.path) && !path.relative(target, project.path),
      started ? 'UNCONFIRMED' : 'PROJECT_OPEN', 'Another project is active. Check pr_inspect before editing.')
    unchanged()
    return { launched: started, revision, project: { name: project.name, id: project.id, file: ws.relative(project.path) },
      summary: summary(state), timelineReady:ownSequence(state),
      ...(state.sequences.length && !ownSequence(state) ? {
        notice:'The project is open but no timeline is active. Inspect the project and use openSequence by ID if needed.'
      } : {}) }
  }
  signal?.throwIfAborted()
  let current
  try {
    current = await host({ action: 'inspect' }, signal)
  } catch (err) {
    if (err.code !== 'OFFLINE' || !launch) throw err
  }
  if (current?.state.project) return verify(current, false)
  ensure(launch, 'NO_PROJECT', 'No active project. Use launch=true to open the workspace file.')
  signal?.throwIfAborted()
  unchanged()
  const job = { id: randomUUID(), revision: current?.revision ?? null, requested: ['openProject'], startup: true }
  journal.start(job)
  const started = performance.now()
  let result, waiting, updates = 0
  function progress(stage) {
    const elapsedMs = Math.round(performance.now() - started)
    if (job.progress?.stage === stage && elapsedMs - job.progress.elapsedMs < 10000) return
    job.progress = { stage, elapsedMs }
    // A transient tracing failure must never cause a second launch.
    try { journal.step(job.id, job.progress) } catch { job.traceLost = true }
    try { notify?.(++updates, job.id + ' ' + stage + ' (' + elapsedMs + ' ms)') } catch { /* optional */ }
  }
  try {
    progress('opening project')
    await launchProject(target)
    const timeout = AbortSignal.timeout(startupTimeout)
    waiting = signal ? AbortSignal.any([signal, timeout]) : timeout
    let stage = 'panel offline', pending, since
    for (;;) {
      let snapshot
      try {
        waiting.throwIfAborted()
        snapshot = await host({ action: 'inspect', starting:true }, waiting)
      } catch (err) {
        if (!['OFFLINE', 'BUSY'].includes(err.code) || waiting.aborted) throw err
        stage = err.code === 'BUSY' ? 'panel busy' : 'panel offline'
      }
      if (snapshot?.state.project) {
        waiting.throwIfAborted()
        const checked=verify(snapshot, true)
        // A workspace switch can unload CEP immediately after the project appears.
        // Wait for a second matching observation before reporting a usable timeline.
        if (checked.summary.sequences) {
          const key=JSON.stringify([checked.project.id,checked.timelineReady && snapshot.state.active.id])
          if (pending!==key) { pending=key; since=performance.now() }
          if (performance.now()-since < (checked.timelineReady ? 400 : 4000)) {
            progress('checking timeline')
            await delay(500,undefined,{signal:waiting})
            continue
          }
        }
        result = { jobId: job.id, ...checked }
        progress('confirmed')
        if (job.traceLost) result.warning = 'Some startup progress could not be recorded.'
        job.phase = 'done'
        job.result = { jobId: job.id, revision: result.revision, completed: 1, after: result.summary }
        return result
      }
      pending=undefined
      if (snapshot) stage = 'no active project'
      progress(stage)
      await delay(500, undefined, { signal: waiting })
    }
  } catch (err) {
    if (waiting?.aborted || signal?.aborted || err.name === 'AbortError' || err.name === 'TimeoutError') {
      err = fault('UNCONFIRMED', 'Startup not confirmed (' + (job.progress?.stage || 'waiting for panel') +
        '). Check the Premiere home screen, dialogs and Pr Atelier panel. Inspect before launching again.')
    }
    job.phase = 'failed'
    job.error = failure(err)
    err.jobId = job.id
    throw err
  } finally {
    try { journal.finish(job) }
    catch {
      if (result) result.warning = 'Startup verified but recording the final receipt failed.'
    }
  }
}
