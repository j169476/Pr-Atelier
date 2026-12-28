import fs from 'node:fs'
import path from 'node:path'
import { ensure } from './errors.mjs'
import { ownSequence } from './plan.mjs'
import { preset } from './installation.mjs'
import { savedDigest, matchesSaved, savedProject } from './saved-project.mjs'

// pr_run shares pr_plan's strict validation and pr_apply's execution path.
// Only absent revision fields are filled. A caller's old token still fails.
export async function bindRun(args,snapshot,{host,ws},signal) {
  const {revision,state}=snapshot
  ensure(args.revision===undefined || args.revision===revision,'STALE','Project changed. Inspect the active project.')
  const operations=structuredClone(args.operations)
  const effects=new Map()
  async function bind(stream) {
    if (typeof stream?.clipId!=='string' || stream.effectRevision!==undefined) return
    if (!effects.has(stream.clipId)) {
      const r=await host({action:'effects',revision,clipId:stream.clipId},signal)
      effects.set(stream.clipId,r.effectRevision)
    }
    stream.effectRevision=effects.get(stream.clipId)
  }
  for(const op of operations) {
    const kind=['audioLevel','normalizeAudio','autoDuck'].includes(op.op)?'audio':
      ['lumetri','matchColor','applyLut','addEffect'].includes(op.op)?'video':null
    if(kind && op.clipId===undefined) {
      const selected=state.active?.tracks.filter(t=>t.kind===kind).flatMap(t=>t.clips.filter(c=>c.selected)) || []
      ensure(selected.length===1,'CLIP','Supply clipId or select one '+kind+' clip.')
      op.clipId=selected[0].id
    }
    if (['setParam','keyframes','audioLevel','lumetri'].includes(op.op)) await bind(op)
    if (['timelineEdit','editSaved'].includes(op.op) && op.savedRevision===undefined)
      op.savedRevision=savedDigest(ws,state)
    if (op.op==='editSaved') for (const group of [op.curves,op.paths]) {
      if(Array.isArray(group)) for(const stream of group) await bind(stream)
    }
  }
  return {revision,operations}
}

export function readiness(options,connection,state) {
  const {ws,write,preview}=options
  const workspace=!!(ws && state?.project && ws.contains(state.project.path))
  const active=!!state && ownSequence(state)
  const supported=/^24\.5\./.test(state?.version) && ['0.3.0','0.4.0','0.5.0','0.5.1'].includes(connection.panelVersion)
  return {
    projectCount:state?.projectCount, nativeLifecycle:!!write && ['0.5.0','0.5.1'].includes(connection.panelVersion),
    createNow:!!(write && ws && connection.online && state?.projectCount === 0 && !state?.project &&
      ['0.5.0','0.5.1'].includes(connection.panelVersion)),
    prepareFromTemplate:!!(write && ws && options.backend === 'panel'),
    host:state?.version,project:state?.project?.name,sequence:active?state.active.name:null,
    projectFile:workspace ? ws.relative(state.project.path) : undefined,
    inWorkspace:workspace,control:!!write && !!state?.project,preview:!!preview && active && !!ws,
    snapshot:!!write && workspace && active,restore:!!write && !!ws && connection.online && ['0.3.0','0.4.0','0.5.0','0.5.1'].includes(connection.panelVersion),
    playback:!!write && active && ['0.4.0','0.5.0','0.5.1'].includes(connection.panelVersion),
    savedEdits:!!write && workspace && active && supported,
    h264Preset:fs.existsSync(preset)
  }
}

// Record host boundaries, never a serialized command or transcript. The host
// may finish a dispatched batch even after an MCP client disconnects.
export function execution(host,plan,journal,notify,signal) {
  let step=0, serial=0
  const mark=(stage,fields={})=>{
    const progress=plan.progress={stage,step,...fields}
    if (journal && stage!=='checking' && stage!=='done') {
      try { journal.step(plan.id,progress) } catch { plan.traceLost=true }
    }
    notify?.(++serial,plan.id+' '+stage+(fields.operation?' '+fields.operation:''))
  }
  mark('checking')
  const dispatch=async (request,sig=signal)=>{
    if (request.action!=='execute') return host(request,sig)
    sig?.throwIfAborted()
    step++
    const operation=request.operations[0].op
    mark('dispatched',{operation,revision:request.revision})
    const result=await host(request,sig)
    mark('returned',{operation,revision:result.revision,completed:result.completed})
    return result
  }
  return {dispatch,mark}
}

export async function openCheckpoint(options,revision,cmd,signal) {
  const {host,ws}=options
  // Same-sequence siblings can share UUIDs. Activate the saved tab explicitly.
  const result=await host({action:'execute',revision,operations:[
    {op:'openRevision',path:cmd.path,sequenceId:cmd.sequenceId},
    {op:'openSequence',sequenceId:cmd.sequenceId}
  ]},signal)
  const s=result.state
  ensure(result.completed===2 && s?.project && !path.relative(cmd.path,s.project.path) &&
    ownSequence(s) && s.active.id===cmd.sequenceId && matchesSaved(ws,s,cmd.savedRevision),
    'UNCONFIRMED','Check the restored project and active sequence. The new file may already exist.')
  const restored={checkpointId:cmd.checkpointId,file:cmd.file,savedRevision:cmd.savedRevision,
    sequenceId:cmd.sequenceId,bytes:fs.statSync(cmd.path).size}
  if (/^24\.5\./.test(s.version)) {
    try {
      const t=await savedProject(options,s,result.revision,{timelineInfo:true},signal)
      restored.timeline={frames:t.sourceFrames,links:t.links.length,tracks:t.tracks.length}
    } catch(err) {
      if(err.code==='UNSAVED') throw err
      restored.timeline={checked:false,reason:err.code || 'FORMAT'}
    }
  }
  return {result,restored}
}
