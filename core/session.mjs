import { randomUUID } from 'node:crypto'
import { contracts, maxOperations } from './contracts.mjs'
import { projectLifecycle, projectProof } from './lifecycle.mjs'
import { openProject } from './open-project.mjs'
import { ensure, failure } from './errors.mjs'
import { confirm, prepare, summary, ownSequence, maxPayloadBytes } from './plan.mjs'
import { mediaInfo, preview } from './media.mjs'
import { guardEdits, locate } from './effects.mjs'
import { readSrt, writeSrt } from './captions.mjs'
import { checkCaptions } from './caption-check.mjs'
import { applyMarkers } from './markers.mjs'
import { speechStatus, transcribe } from './speech.mjs'
import { savedProject, matchesSaved } from './saved-project.mjs'
import { compoundPlan, applySequence } from './sequences.mjs'
import { catalog, context, route } from './skill-router.mjs'
import { quality } from './quality.mjs'
import { jobJournal } from './job-journal.mjs'
import { speechRanges } from './timeline-map.mjs'
import { expandFinishing, finishingPlan, placeLut } from './finishing.mjs'
import { fingerprint } from './workspace.mjs'
import { checkpoints } from './checkpoints.mjs'
import { changes } from './change-summary.mjs'
import { bindRun, execution, openCheckpoint, readiness } from './execution.mjs'

function inspect({ state, revision }, { section = 'all', offset = 0, limit = 200 }, ws) {
  const { version, project, items, sequences } = state
  const active = ownSequence(state) ? state.active : null
  const data = { revision, version, projectCount:state.projectCount, project: project && { name: project.name, id: project.id }, summary: summary(state) }
  if (project && ws) data.project.file = ws.relative(project.path)
  if (state.active && !active) data.warning = 'The visible timeline belongs to another project. Activate a sequence in this project.'
  if (section === 'all' || section === 'project') data.sequences = sequences
  if (section === 'all' || section === 'items') data.items = items.slice(offset, offset + limit)
  if (section === 'all' || section === 'timeline') {
    data.active = active && { ...active, markers: active.markers.slice(offset, offset + limit),
      tracks: active.tracks.map(t => ({ ...t, count: t.clips.length, clips: t.clips.slice(offset, offset + limit) })) }
  }
  data.page = { offset, limit, appliesTo: 'items, markers and each track independently' }
  return data
}

export function createSession(options) {
  const { host, ws, backend, write, preview: pixels } = options
  const { tools, operations, validate } = contracts(options)
  const plans = new Map()
  const journal = ws && backend === 'panel' ? jobJournal(ws) : null
  const versions = journal && checkpoints(ws)
  const lifecycle = projectLifecycle(options, journal)
  const commands = new Map([['pr_new_project','create'], ['pr_save_project','save'], ['pr_quit','quit']])
  let applying = false
  let playback
  const get = id => {
    const plan = plans.get(id)
    ensure(plan, 'UNKNOWN_JOB', 'Unknown plan in this session. Inspect the project before retrying.')
    return plan
  }
  const lookup = p => ({ jobId: p.id, phase: p.phase, before: p.revision, after: p.result?.revision,
    result: p.result, error: p.error, progress:p.progress, operations:p.requested, expires: new Date(p.expires).toISOString() })
  const job = id => plans.has(id) || !journal ? lookup(get(id)) : journal.lookup(id)
  const available = { tools:tools.map(t => t.name), operations:operations.map(op => op.properties.op.const) }

  async function call(name, args, signal, notify, snapshot) {
    validate(name, args)
    const read = () => snapshot || host({ action: 'inspect' }, signal)
    if (name === 'pr_open_project' || commands.has(name)) {
      ensure(!applying, 'BUSY', 'Another write is running.')
      applying = true
      try {
        playback = undefined
        if (commands.has(name)) return await lifecycle.run(commands.get(name), args, signal, notify)
        const opened = await openProject(options, journal, args, signal, notify)
        if (opened.launched) lifecycle.changed()
        return opened
      } finally { applying = false }
    }
    if (name==='pr_run') {
      // Reading a complete timeline during playback can block until the end.
      // The panel checks the project and sequence again on the transport command.
      const stopping=args.operations.length===1 && args.operations[0].op==='pause'
      const cached=stopping && !args.revision ? playback : undefined
      const current=cached || await read()
      const bound=await bindRun(args,current,options,signal)
      const p=await call('pr_plan',bound,signal,notify,current)
      return call('pr_apply',{revision:p.revision,planId:p.planId},signal,notify,cached)
    }
    if (name==='pr_history') {
      if (args.checkpointId) return {checkpoint:versions.inspect(args.checkpointId),verified:true}
      return (args.kind==='jobs'?journal:versions).list(args)
    }
    if (name === 'pr_route' && !Object.keys(args).length) return { catalog:catalog() }
    if (name === 'pr_capabilities' || name === 'pr_route') {
      if (name === 'pr_route') {
        ensure(args.task && (!!args.style === !!args.version) && (!args.preset || args.style),
          'INVALID_ARGUMENT','Supply a task. Use style with version and include both when selecting a preset.')
      }
      let connection
      try {
        const ping = await host({ action: 'ping' }, signal)
        connection = { online: true, panelVersion: ws ? ping.panelVersion : undefined }
      } catch (err) { connection = { online: false, code:err.code, reason: err.message } }
      const speech = ws ? speechStatus() : undefined
      if (name === 'pr_route') {
        let snapshot
        if (connection.online && !['media','recovery'].includes(args.task) && args.technique !== 'delivery-check') {
          try { snapshot = await read() } catch { signal?.throwIfAborted() }
        }
        return route(args,{...available,speech,runtime:context(options,connection,snapshot)})
      }
      let state
      if (connection.online && ws) {
        try { state=(await read()).state } catch(err) { signal?.throwIfAborted(); connection.inspectError=err.code || 'FAILED' }
      }
      return { backend, connection, write, preview: !!pixels && !!ws, workspace: ws?.root, timeUnit: 'seconds',
        limits: { maxOperations, maxPayloadBytes, payload: 'resolved operations, UTF-8 JSON', maxPanelRequestBytes: ws ? 262144 : undefined },
        paths: ws ? { base: 'workspace', example: 'edits/shot.mov', absolute: false, links: false } : undefined,
        ready:ws ? readiness(options,connection,state) : undefined,
        speech, trackBase:0, ...available, routing:'Use pr_route with a task to check host and sequence requirements.',
        constraints: ['Changes are not atomic. Save a working copy before editing.', 'Plans expire in ten minutes. Do not retry a failed write without inspecting.'] }
    }
    if (name === 'pr_help') {
      if (!args.topic) return { workflow: write ? 'Use pr_run for immediate control. Use pr_plan then pr_apply for review. pr_inspect supplies IDs. File paths are workspace-relative.' : 'Use pr_inspect for the current project. Enable --write for editing.',
        topics: [...tools.map(t => t.name), ...operations.map(o => o.properties.op.const)] }
      const schema = tools.find(t => t.name === args.topic) || operations.find(o => o.properties.op.const === args.topic)
      ensure(schema, 'TOPIC', 'Unknown or disabled topic.')
      return { schema }
    }
    if (name === 'pr_media') return mediaInfo(ws, args, signal)
    if (name === 'pr_quality') return quality(ws, args, signal)
    if (name === 'pr_transcribe') return transcribe(options, args, signal)
    if (name === 'pr_caption_track' || name === 'pr_curve' || name === 'pr_timeline') {
      const { state, revision } = await read()
      ensure(ownSequence(state), 'NO_SEQUENCE', 'Activate a sequence in this project.')
      return savedProject(options, state, revision, name==='pr_timeline'?{timelineInfo:true}:args, signal)
    }
    if (name === 'pr_captions') {
      const srt = readSrt(ws, args.file)
      if (args.savedTrack === undefined) {
        ensure(args.offset === undefined, 'INVALID_ARGUMENT', 'offset applies only to savedTrack comparison.')
        return srt
      }
      const { state, revision } = await read()
      ensure(ownSequence(state), 'NO_SEQUENCE', 'Activate the target sequence.')
      return { ...srt, revision, comparison: checkCaptions(ws, state, args, srt.cues) }
    }
    if (name === 'pr_catalog') {
      const { names } = await host({ action: 'catalog', kind: args.kind }, signal)
      const filtered = [...new Set(names)].filter(n => !args.query || n.toLowerCase().includes(args.query.toLowerCase()))
      return { kind: args.kind, count: filtered.length, names: filtered }
    }
    if (name === 'pr_effects') {
      const { state, revision } = await read()
      ensure(ownSequence(state), 'NO_SEQUENCE', 'Activate a sequence in this project first.')
      const { clip } = locate(state.active, args.clipId)
      ensure(args.at === undefined || (args.at <= clip.end - clip.start && clip.speed === 1 && !clip.reversed),
        'RANGE', 'Sample within a normal-speed forward clip.')
      const r = await host({ action: 'effects', revision, ...args }, signal)
      return { revision, effectRevision: r.effectRevision, ...(r.sample || r.effects),
        at: args.at ?? 0, timeOrigin: 'clip start', clipStart: clip.start, clipEnd: clip.end }
    }
    if (name === 'pr_inspect') {
      const current = await read()
      const data = inspect(current, args, ws)
      if (args.section === 'captions') {
        ensure(ownSequence(current.state), 'NO_SEQUENCE', 'Activate a sequence in this project.')
        data.captions = await savedProject(options, current.state, current.revision, { captionSummary:true }, signal)
      }
      return data
    }
    if (name === 'pr_job') return job(args.jobId)
    if (name === 'pr_verify') {
      ensure(!!args.jobId !== !!args.revision, 'INVALID_ARGUMENT', 'Supply either revision or jobId.')
      const record = args.jobId ? job(args.jobId) : null
      if (record?.operations?.[0] === 'quit') return {
        matches:record.phase === 'done' && record.result?.exited === true, phase:record.phase, recordedOnly:true,
        notice:'Historical process exit receipt. This does not describe a later Premiere session.' }
      const applied = record?.result
      if (record && !applied && ['failed','unconfirmed'].includes(record.phase)) {
        const current=await read()
        return {matches:false,phase:record.phase,progress:record.progress,revision:current.revision,
          ...(record.phase==='unconfirmed' && {retrySafe:false,write:record.error?.detail}),
          sameAsBefore:current.revision===record.before,summary:summary(current.state),
          notice:'No confirmed outcome. Compare the timeline and output files before resuming.'}
      }
      const expected = args.jobId ? applied?.revision : args.revision
      ensure(expected, 'UNCONFIRMED', 'Job has no confirmed result. Inspect and check pr_job.')
      const current = await read()
      let matches = current.revision === expected
      let effectsMatch
      if (matches && applied?.effectRevision) {
        const r = await host({ action: 'effects', revision: expected, clipId: applied.effectClipId }, signal)
        effectsMatch = r.effectRevision === applied.effectRevision
        matches = matches && effectsMatch
      }
      const savedRevision = applied?.files?.[0]?.savedRevision
      const savedMatch = savedRevision ? matchesSaved(ws, current.state, savedRevision) : undefined
      const exported = applied?.files?.[0]
      let exportMatch
      if (exported?.exportStamp) {
        try { exportMatch = ws.exportStamp(exported.file) === exported.exportStamp }
        catch { exportMatch = false }
      }
      let projectMatch
      if (exported?.sha256 && ['createProject','saveProject'].includes(record?.operations?.[0])) {
        try {
          projectMatch = !!current.state.project && ws.relative(current.state.project.path) === exported.file &&
            (await projectProof(ws, exported.file, signal)).sha256 === exported.sha256
        } catch { signal?.throwIfAborted(); projectMatch = false }
      }
      let checkpointMatch
      if (applied?.checkpoint) {
        try { checkpointMatch=versions.inspect(applied.checkpoint.checkpointId).savedRevision===applied.checkpoint.savedRevision }
        catch { checkpointMatch=false }
      }
      return { matches: matches && savedMatch !== false && exportMatch !== false && checkpointMatch!==false && projectMatch!==false, projectMatch, savedMatch, effectsMatch, exportMatch, checkpointMatch,
        revision: current.revision, expected, summary: summary(current.state) }
    }
    if (name === 'pr_apply') {
      const plan = get(args.planId)
      ensure(plan.revision === args.revision, 'STALE', 'Use the revision attached to the plan.')
      if (plan.phase === 'done') return { ...plan.result, replay: true }
      ensure(!applying, 'BUSY', 'Another write is running.')
      ensure(plan.phase === 'planned', 'CONSUMED', 'This plan was already submitted. Check pr_job.')
      if (Date.now() >= plan.expires) plan.phase = 'expired'
      ensure(plan.phase !== 'expired', 'EXPIRED', 'Plan expired.')
      applying = true
      lifecycle.changed()
      plan.phase = 'running'
      let recorded = false
      try {
        if (journal) {
          journal.start(plan)
          recorded = true
        }
        const {dispatch,mark}=execution(host,plan,journal,notify,signal)
        signal?.throwIfAborted()
        const { state, revision } = await read()
        const moving=plan.transport && state.project?.path===plan.transport.projectPath &&
          state.active?.id===plan.transport.sequenceId
        ensure(revision === plan.revision || moving, 'STALE', 'Project changed. Inspect and re-plan.')
        const { resolved, stamps } = prepare(state, plan.ops, ws)
        ensure(JSON.stringify(stamps) === JSON.stringify(plan.stamps), 'STALE', 'Media or preset changed.')
        for(const [file,stamp] of plan.finishing?.sources || [])
          ensure(fingerprint(file)===stamp,'STALE','Analyzed media changed. Plan again.')
        signal?.throwIfAborted()
        const finish=(result,files=[],edits=[],extra={})=>{
          playback=plan.transport?.op==='play'?{state:result.state,revision:result.revision}:undefined
          plan.result={jobId:plan.id,phase:'done',completed:result.completed,revision:result.revision,files,edits,
            analysis:plan.finishing?.analysis,
            effectRevision:result.effectRevision,effectClipId:plan.guard.effectClipId,
            before:summary(state),after:summary(result.state),changes:changes(state,result.state,plan.ops,edits),...extra}
          const warnings=edits.map(e=>e.warning).filter(Boolean)
          if (warnings.length) plan.result.warnings=warnings
          if(plan.traceLost) plan.result.warning='Step logging was interrupted. Check the final receipt.'
          plan.phase = 'done'
          mark('done',{revision:result.revision})
          return plan.result
        }
        if (plan.finishing?.render) {
          const {result,file,edit}=await placeLut(plan.finishing,ws,dispatch,state,revision,signal)
          return finish(result,[file],[edit])
        }
        if (['snapshot','restoreCheckpoint'].includes(resolved[0].op)) {
          const store=versions.prepare(state,resolved[0])
          const out=store.commit()
          if (resolved[0].op==='snapshot')
            return finish({state,revision,completed:1},[],[],{checkpoint:out})
          mark('created',{file:out.file})
          const {result,restored}=await openCheckpoint({...options,host:dispatch},revision,out,signal)
          return finish({...result,completed:1},[restored],[],{checkpoint:store.preview})
        }
        if (['speechCut','karaoke','assembly'].includes(resolved[0].op)) {
          const { result,files,edits } = await applySequence({...options,host:dispatch},state,revision,resolved[0],signal)
          return finish(result,files,edits)
        }
        if (resolved[0].op === 'markers') {
          const { result, edit } = await applyMarkers(dispatch, state, revision, resolved[0], maxOperations, signal)
          return finish(result, [], [edit])
        }
        if (resolved[0].op === 'captions') writeSrt(plan.ops[0], resolved[0])
        let saved
        if (['editSaved','timelineEdit'].includes(resolved[0].op)) {
          saved = await savedProject(options, state, revision, resolved[0], signal)
          signal?.throwIfAborted()
          resolved[0] = saved.commit()
        }
        const commands = saved ? [{ op: 'openRevision', path: resolved[0].path, sequenceId: state.active.id }] : resolved
        const result = await dispatch({ action: 'execute', operations: commands, revision, ...plan.guard }, signal)
        const { files, edits } = confirm(state, result, resolved, ws)
        if (plan.finishing?.settings) {
          const {clipId,component}=edits[0]
          const operations=expandFinishing({op:'lumetri',clipId,component,effectRevision:result.effectRevision,
            settings:plan.finishing.settings},locate(result.state.active,clipId),result)
          const guard=await guardEdits(host,operations,result.state,result.revision,signal)
          const last=await dispatch({action:'execute',operations,revision:result.revision,...guard})
          const applied=confirm(result.state,last,operations,ws)
          return finish({...last,completed:1},files,[...edits,...applied.edits])
        }
        if (saved) {
          ensure(matchesSaved(ws, result.state, resolved[0].savedRevision), 'UNCONFIRMED', 'Revision changed during open.')
          saved.verify?.(result.state)
          edits.push(saved.edits)
        }
        return finish(result,files,edits)
      } catch (err) {
        const {stage,operation,completed,revision,step}=plan.progress || {}
        const unknown=err.detail?.retrySafe===false ||
          step>1 ||
          (stage==='returned' && (completed>0 || err.code==='UNCONFIRMED')) ||
          (stage==='dispatched' && (err.completed>0 || ['UNCONFIRMED','PREMIERE','JSX_FAILURE','BRIDGE'].includes(err.code)))
        plan.phase = unknown ? 'unconfirmed' : 'failed'
        if (unknown) {
          err.detail={...err.detail,retrySafe:false,operation,stage,step,hostCompleted:completed??err.completed,
            ...(stage==='returned' && {observedRevision:revision}),
            recovery:'Inspect pr_job and the current project. Only re-plan missing changes after confirming the host is idle.'}
        } else if (signal?.aborted && stage!=='dispatched') {
          err=Object.assign(new Error('Cancelled before the next host call. Check completed steps.'),{code:'CANCELLED'})
        }
        err.jobId=plan.id
        plan.error = failure(err)
        throw err
      } finally {
        applying = false
        if (plan.transport?.op==='pause') playback=undefined
        if (plan.finishing?.render) delete plan.finishing.render
        if (recorded) {
          try { journal.finish(plan) }
          catch {
            if (plan.result) plan.result.warning = 'The job completed but the final receipt could not be recorded. Verify before closing this session.'
          }
        }
      }
    }
    let ops = args.operations
    let analysis
    if (name === 'pr_speech_cut') {
      const { name:sequenceName,file,savedRevision, ...recognition } = args
      ensure(!!sequenceName!==!!file && !!file===!!savedRevision,'INVALID_ARGUMENT','Provide either name, or file and savedRevision together.')
      let timeline
      if (file) {
        const snap=await read()
        ensure(snap.revision===args.revision && ownSequence(snap.state),'STALE','Inspect the sequence again.')
        timeline=await savedProject(options,snap.state,snap.revision,{timelineInfo:true},signal)
        ensure(timeline.savedRevision===savedRevision,'STALE','Saved project changed.')
      }
      analysis = await transcribe(options,{...recognition,cleanup:true},signal)
      ensure(analysis.cleanup.cuts.length && analysis.cleanup.keep.length, 'NO_CUTS',
        'No usable cuts. Inspect pr_transcribe with cleanup enabled. Nothing was changed.')
      if (file) {
        const remove=speechRanges(analysis.cleanup.cuts,timeline.ticksPerFrame/254016000000,timeline.sourceFrames)
        ensure(remove.length,'NO_CUTS','No complete frames to remove.')
        ops=[{op:'timelineEdit',file,savedRevision,remove}]
      } else ops = [{op:'speechCut',name:sequenceName,keep:analysis.cleanup.keep}]
      validate('pr_plan',{revision:args.revision,operations:ops})
    }
    if (name === 'pr_checkpoint') ops = [args.file ? {op:'copy',file:args.file} : {op:'snapshot'}]
    if (name === 'pr_export') {
      ensure(args.format !== 'xml' || !args.range || args.range === 'entire', 'RANGE', 'XML exports the whole sequence.')
      ops = [{ op: args.format === 'xml' ? 'exportXML' : 'exportMedia', file: args.file, range: args.range || 'entire' }]
    }
    const { state, revision } = await read()
    ensure(revision === args.revision, 'STALE', 'Project changed. Inspect and re-plan.')
    const { stamps, resolved, payloadBytes } = prepare(state, ops, ws)
    if (backend==='panel' && ops[0].op==='renameSequence') {
      const ping=await host({action:'ping'},signal)
      ensure(ping.panelVersion==='0.5.1','PANEL','Install panel 0.5.1 and reopen Premiere before renaming sequences.')
    }
    const finishing=await finishingPlan(host,state,revision,ops[0],signal,ws)
    const expanded=finishing?.native
    if (expanded) validate('pr_plan',{revision,operations:expanded})
    let preview = finishing ? {native:expanded,settings:finishing.settings,analysis:finishing.analysis} : compoundPlan(ws,state,ops[0])
    if (resolved[0].op === 'markers') preview = resolved[0].preview
    if (['snapshot','restoreCheckpoint'].includes(ops[0].op)) {
      preview=versions.prepare(state,ops[0]).preview
      ops=[{...ops[0],savedRevision:preview.savedRevision}]
    }
    if (['editSaved','timelineEdit'].includes(resolved[0].op)) {
      const saved=await savedProject(options, state, revision, resolved[0], signal)
      preview=saved.preview
    }
    const guard = await guardEdits(host, expanded || resolved, state, revision, signal)
    if(finishing?.settings) ensure(guard.effectRevision===finishing.effectRevision,'STALE','Clip effects changed.')
    const id = randomUUID()
    const expires = Date.now() + 600000
    if (plans.size >= 128) {
      const old = [...plans.values()].find(p => p.phase !== 'running')
      plans.delete(old.id)
    }
    plans.set(id, { id, revision, phase: 'planned', ops: structuredClone(expanded || ops),
      transport:['play','pause'].includes(ops[0].op)?resolved[0]:undefined,
      requested:ops.map(o=>o.op), finishing, guard, stamps, expires })
    const warnings = ['Inspect the target and operation order. A host error can leave partial edits.']
    if (['sequence','speechCut','assembly'].includes(ops[0].op) && /[\\/]/.test(ops[0].name))
      warnings.push('Premiere may interpret / or \\ as a path separator and shorten the sequence name. Check edits[].actualName and use renameSequence by ID if needed.')
    if (ops[0].op==='snapshot') warnings.push('Copies the last saved project only. Media stays linked.')
    if (ops.some(o => o.clearAnimation)) warnings.push('Existing animation will be discarded for the specified parameter.')
    if (ops[0].op === 'captions') warnings.push('A new native subtitle track will be added. The SRT file may remain if import fails.')
    if (ops[0].op === 'karaoke') warnings.push('Creates a timing project, SRT and edited copy with a new native subtitle track. Verify which track is visible. A failure can leave the timing copy open.')
    if (['speechCut','assembly'].includes(ops[0].op)) warnings.push('Review the source ranges. Creates a separate source-only sequence and subclips. Source timeline effects, subtitles, mix and graphics are not copied.')
    if (ops[0].op === 'editSaved') warnings.push('Experimental Pr 24.5 saved data. Opens a NEW copy. Unsaved edits stay in the original. Verify native rendering and adjacent curve segments.')
    if (ops[0].op === 'timelineEdit') warnings.push('Experimental Pr 24.5 saved project. Back up first. Opens a sibling based only on disk state. Review all affected tracks, linked items and caption timing. Partial captions keep their original text.')
    if (ops[0].edge === 'cut') warnings.push('Insufficient handles can lead to repeated frames or a shifted transition. Check the resulting cut.')
    return { planId: id, phase: 'planned', next: 'pr_apply', revision, target: summary(state), operations: ops, preview,
      batch: { operationCount: ops.length, payloadBytes },
      analysis:analysis && {language:analysis.language,cues:analysis.cues,...analysis.cleanup}, expires: new Date(expires).toISOString(), warnings }
  }
  return {
    tools,
    async invoke(name, args = {}, signal, notify) {
      try {
        if (name === 'pr_preview') {
          validate(name, args)
          const result = await preview(ws, host, args, signal)
          return { ...result, data: { status: 'ok', ...result.data } }
        }
        if (name === 'pr_quality') {
          const { image, ...data } = await call(name, args, signal, notify)
          return { data: { status: 'ok', ...data }, ...(image && { image }) }
        }
        return { data: { status: 'ok', ...await call(name, args, signal, notify) } }
      } catch (err) {
        return { data: {...failure(err),...(err.jobId && {jobId:err.jobId})} }
      }
    }
  }
}
