import { foundation, tasks, techniques, styles, presets } from './skill-catalog.mjs'
import { ownSequence, inMemory } from './plan.mjs'
import { sourcePair } from './sequences.mjs'

export function grade(e = {}) {
  if (!Number.isInteger(e.repeats) || e.repeats < 1 || e.contradicted || !e.record) return 'trial'
  return e.subjects > 1 && e.limitsRecorded === true ? 'transferable' : 'reproduced'
}

export function catalog() {
  return { tasks:Object.keys(tasks), foundation,
    techniques:techniques.map(({id,tasks}) => ({id,tasks})),
    styles:styles.map(({id,version,task,techniques}) => ({id,version,task,techniques})),
    presets:presets.map(({defaults,...meta}) => meta) }
}

// Probe only data exposed by inspect. QE and per-parameter support still need live preflight.
export function context(options, connection, snapshot) {
  const s = snapshot?.state
  const active = s && ownSequence(s) ? s.active : null
  let pairIssue
  if (active) {
    try {
      sourcePair(s)
    } catch (err) { pairIssue = err.code || 'UNKNOWN' }
  }
  return {
    backend: options.backend, online: connection.online, panel: connection.panelVersion,
    write: !!options.write, preview: !!options.preview, host: s?.version, revision:snapshot?.revision,
    project: !!s?.project, workspace: !!(s?.project && options.ws?.contains(s.project.path)),
    sequence:active ? { id:active.id, fps:254016000000 / Number(active.ticksPerFrame),
      width:active.width, height:active.height, duration:active.end, pairIssue,
      hasTransitions:active.tracks.some(t=>t.transitions.length>0),
      hasRateChanges:active.tracks.some(t=>t.clips.some(c=>c.reversed||c.speed!==1)) } : null
  }
}

export function route(request, env) {
  const { task, technique, style, version, preset } = request
  const { runtime, tools, operations, speech } = env
  const selected = [], gaps = [], preflight = []
  const need = (ok,reason) => { if (!ok && !gaps.includes(reason)) gaps.push(reason) }
  const base = new Set(['workbench', ...(technique ? [] : tasks[task])])
  const s = styles.find(x => x.id === style && x.task === task && x.version === version)
  const p = presets.find(x => x.id === preset && x.style === s?.id && x.version === version)
  if (style) need(s,'style-scope-or-version')
  if (preset) need(p,'preset-scope-or-version')
  const requested = new Set(technique ? [technique] : s?.techniques || [])
  const resolved = []
  for (const original of requested) {
    const id=request.preserveTimeline && original==='speech-cleanup' ? 'speech-ripple' : original
    const item = techniques.find(t => t.id === id && t.tasks.includes(task))
    if (!item || (s && !s.techniques.includes(original) && !(id==='speech-ripple' && s.techniques.includes('speech-cleanup')))) {
      need(false,'technique-unavailable:' + id)
      continue
    }
    item.skills.forEach(skill => base.add(skill))
    resolved.push(item)
  }
  if (!resolved.length) tasks[task].forEach(skill=>base.add(skill))
  const checks = new Set(resolved.flatMap(t => t.checks))
  const requiredTools = new Set(resolved.flatMap(t => t.tools))
  const requiredOps = new Set(resolved.flatMap(t => t.ops))
  const fileOnly = checks.has('file') || (task === 'media' && !requested.size)
  const editing = requiredOps.size > 0
  const seq = runtime.sequence
  if (!fileOnly && task !== 'recovery') {
    need(runtime.online,'panel-disconnected')
    if (runtime.online) need(runtime.host,'inspect-failed')
    if (!['inspect','project'].includes(task)) need(seq,'activate-sequence')
    requiredTools.add('pr_inspect')
  }
  if (['media','export','effects','motion','transitions','captions','speech','talking-head','lesson'].includes(task) || resolved.length)
    need(runtime.backend === 'panel','panel-required')
  if (task === 'recovery') requiredTools.add('pr_job')
  if (!fileOnly && task === 'verify') requiredTools.add('pr_verify')
  if (task === 'export') requiredTools.add('pr_export')
  if (task === 'media') requiredTools.add('pr_media')
  if (task === 'speech') requiredTools.add('pr_transcribe')
  if (task === 'effects' || task === 'motion') requiredTools.add('pr_effects')
  if (task === 'transitions') requiredTools.add('pr_catalog')
  if (checks.has('restore')) {
    need(runtime.online,'panel-disconnected')
    need(['0.3.0','0.4.0','0.5.0','0.5.1'].includes(runtime.panel),'requires-panel-0.3.0')
    need(runtime.write,'write-disabled')
  } else if (editing || task === 'export') {
    need(runtime.write,'write-disabled')
    if (task==='export' || ![...requiredOps].every(inMemory)) need(runtime.workspace,'checkpoint-required')
    if (editing) requiredTools.add('pr_plan')
    requiredTools.add('pr_apply')
  }
  if (checks.has('asr')) {
    need(speech?.installed,'speech-model-missing')
    need(speech?.sequencePreset,'wav-preset-missing')
    need(runtime.preview,'preview-disabled')
    requiredTools.add('pr_transcribe')
  }
  if (checks.has('preview')) {
    need(runtime.preview,'preview-disabled')
  }
  if (checks.has('paired')) {
    if (seq) need(!seq.pairIssue,'source-pair:' + seq.pairIssue)
    need(!request.preserveTimeline,'source-only-conflicts-with-preservation')
    preflight.push('Only source subclips carry over. Existing captions, grading, effects and mix stay on the original. Re-transcribe the new cut before adding subtitles.')
  }
  if (runtime.backend === 'mock') preflight.push('Simulation only. No real Premiere or media evidence.')
  if ((checks.has('saved') || task === 'export') && !runtime.preview)
    preflight.push('Timeline preview is disabled. Do not claim visual verification.')
  if (seq && checks.has('tenMinutes')) need(seq.duration > 0 && seq.duration <= 600,'speech-duration')
  if (checks.has('timeline')) {
    preflight.push('Read pr_timeline before planning. Check for unsaved changes. Use a fresh sibling project.')
    if (seq?.hasTransitions) need(false,'timeline-transitions')
    if (seq?.hasRateChanges) need(false,'timeline-speed')
  }
  if (checks.has('panel04')) need(['0.4.0','0.5.0','0.5.1'].includes(runtime.panel),'requires-panel-0.4.0')
  if (checks.has('native24') || checks.has('panel04')) {
    need(/^24\.5\./.test(runtime.host),'requires-pr-24.5')
    if (checks.has('native24')) preflight.push('Select one matching clip or supply clipId. Use pr_effects for component details.')
  }
  if (checks.has('saved')) {
    need(/^24\.5\./.test(runtime.host),'requires-pr-24.5')
    need(['0.3.0','0.4.0','0.5.0','0.5.1'].includes(runtime.panel),'requires-panel-0.3.0')
    preflight.push('Use a backed-up working copy. Check saved layout and target IDs with pr_plan before writing.')
  }
  if (checks.has('qe')) preflight.push('Confirm an exact localized name via pr_catalog and inspect available handles.')
  if (p) {
    need(runtime.host?.startsWith(p.host + '.') && (runtime.panel === p.panel || (p.panel==='0.3.0' && ['0.4.0','0.5.0','0.5.1'].includes(runtime.panel))),'preset-host')
    need(seq && Math.abs(seq.fps - p.fps) < 0.001,'preset-frame-rate')
    if (p.width) need(seq?.width === p.width && seq?.height === p.height,'preset-frame-size')
  }
  for (const tool of requiredTools) need(tools.includes(tool),'missing-tool:' + tool)
  for (const op of requiredOps) need(operations.includes(op),'missing-op:' + op)
  for (const id of base) selected.push({ level:0, id:'pr-' + id })
  // Suppress executable suggestions when any requested layer is incompatible.
  if (!gaps.length) {
    for (const t of resolved) selected.push({ level:1, id:t.id, steps:t.steps, grade:grade(t.evidence), evidence:t.evidence })
    if (s) selected.push({ level:2, id:s.id, version:s.version,
      instructions:technique ? 'Apply only the selected technique in this style.' : s.instructions,
      grade:grade(s.evidence), evidence:s.evidence })
    if (p) selected.push({ level:3, id:p.id, version:p.version, defaults:structuredClone(p.defaults) })
  }
  return { task, matched:!gaps.length, selected, gaps, preflight, runtime,
    requires:{ tools:[...requiredTools], operations:[...requiredOps] },
    notice:'Advisory only. Validate fresh IDs, scope and timings with pr_plan. Re-route after changing the sequence.' }
}
