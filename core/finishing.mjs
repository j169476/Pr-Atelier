import { ensure } from './errors.mjs'
import { locate } from './effects.mjs'
import { autoAudio } from './auto-audio.mjs'
import { matchColor, planLut } from './auto-color.mjs'
import { fingerprint } from './workspace.mjs'

// Position and label must agree. Other Lumetri sections reuse several names.
const basic = {
  temperature:[14,'色温','Temperature'], tint:[15,'色彩','Tint'], saturation:[16,'饱和度','Saturation'],
  exposure:[19,'曝光','Exposure'], contrast:[20,'对比度','Contrast'], highlights:[21,'高光','Highlights'],
  shadows:[22,'阴影','Shadows'], whites:[23,'白色','Whites'], blacks:[24,'黑色','Blacks']
}

export function duckEnvelope(clip,{spans,deltaDb,rampSeconds:r}) {
  const duration = clip.end-clip.start
  const ranges = []
  for (const s of spans) ensure(s.start<s.end,'RANGE','Each dialogue span must have positive duration.')
  for (const s of [...spans].sort((a,b)=>a.start-b.start)) {
    const start = Math.max(0,s.start-clip.start), end = Math.min(duration,s.end-clip.start)
    if (end <= start) continue
    const last = ranges.at(-1)
    if (last && start-last.end <= 2*r + 1e-6) last.end = Math.max(last.end,end)
    else ranges.push({start,end})
  }
  ensure(ranges.length,'RANGE','No speech overlaps this clip.')
  const keys = []
  const push = (at,level) => {
    const previous = keys.at(-1)
    if (previous && at-previous.at < 1e-6) previous.deltaDb=level
    else keys.push({at,deltaDb:level})
  }
  push(0,0)
  for (const {start,end} of ranges) {
    if (start>0) push(Math.max(0,start-r),0)
    push(start,deltaDb)
    push(end,deltaDb)
    if (end<duration) push(Math.min(duration,end+r),0)
  }
  ensure(keys.length<=128,'SIZE','Ducking would exceed 128 volume keys. Shorten the clip or combine speech ranges.')
  return keys
}

function supported(component, index, names) {
  const param = component.params[index]
  ensure(param && param.index===index && names.includes(param.name) && !param.unsupported && !param.truncated &&
    Number.isFinite(param.value),'PARAM','Unrecognized parameter layout. Inspect pr_effects.')
  ensure(!param.animated && !param.keys.length,'ANIMATED','Preserve existing animation. Inspect and edit individual keyframes instead.')
  return param.value
}

export function expandFinishing(op, target, {effects,effectRevision}) {
  ensure(effectRevision===op.effectRevision,'STALE','Refresh pr_effects before planning.')
  const {clip,track} = target
  const c = effects.components[op.component]
  ensure(c?.index===op.component,'PARAM','Component not found.')
  const bound = {clipId:op.clipId,component:op.component,effectRevision}
  if (op.op==='lumetri') {
    ensure(track.kind==='video' && c.matchName==='AE.ADBE Lumetri' &&
      ['基本校正','Basic Correction'].includes(c.params[2]?.name) && c.params[3]?.value===true,
      'PARAM','Use a recognized active Lumetri Basic Correction section.')
    return Object.entries(op.settings).map(([key,value])=>{
      const [param,...names] = basic[key]
      supported(c,param,names)
      return {op:'setParam',...bound,param,value}
    })
  }
  ensure(track.kind==='audio' && c.matchName==='Internal Volume Stereo' && c.params[0]?.value===false,
    'PARAM','Use the active stereo Volume component on an audio track.')
  const base = supported(c,1,['级别','Level'])
  ensure(base>0,'VALUE','A silent baseline cannot be scaled in dB.')
  ensure([op.deltaDb,op.envelope,op.duck].filter(x=>x!==undefined).length===1,
    'INVALID_ARGUMENT','Choose deltaDb, envelope or duck.')
  const gain = db => {
    const v = base * 10**(db/20)
    ensure(v>0 && v<=1,'VALUE','Requested level exceeds the native volume range.')
    return v
  }
  if (op.deltaDb!==undefined) return [{op:'setParam',...bound,param:1,value:gain(op.deltaDb)}]
  const envelope = op.duck ? duckEnvelope(clip,op.duck) : op.envelope
  ensure(envelope.length>=2 && envelope[0].at===0,'RANGE','Use at least two volume keys starting at clip second zero.')
  return [{op:'keyframes',...bound,param:1,mode:'upsert',
    keys:envelope.map(k=>({at:k.at,value:gain(k.deltaDb),interpolation:'linear'}))}]
}

// Reuse the normal effect commands. A new Lumetri instance can only be
// addressed once Premiere has returned its native component and revision.
export async function finishingPlan(host,state,revision,op,signal,ws) {
  if (!['audioLevel','lumetri','normalizeAudio','autoDuck','matchColor','applyLut'].includes(op.op)) return
  ensure(/^24\.5\./.test(state.version),'VERSION','Named finishing controls require Premiere 24.5.')
  const target = locate(state.active,op.clipId)
  const {clipId} = op
  const mediaPath = async id => (await host({action:'mediaPath',revision,clipId:id},signal)).path
  const params = {state,op,mediaPath,signal}
  if (op.op==='applyLut') {
    const {start,end}=target.clip
    const overlaps=c=>c.start<end && c.end>start
    const free=state.active.tracks.find(t=>t.kind==='video' && t.index>target.track.index && !t.muted &&
      (op.videoTrack===undefined || t.index===op.videoTrack) && !t.clips.some(overlaps) && !t.transitions?.some(overlaps))
    ensure(free,'TRACK','Choose a free, unmuted video track above the source.')
    const {render,analysis}=await planLut({...params,ws})
    return {render,analysis:{...analysis,videoTrack:free.index}}
  }
  const info = await host({action:'effects',revision,clipId},signal)
  const {effectRevision,effects}=info
  ensure(!op.effectRevision || effectRevision===op.effectRevision,'STALE','Refresh pr_effects before planning.')
  const color=['lumetri','matchColor'].includes(op.op)
  ensure(target.track.kind===(color?'video':'audio'),'TRACK',color?'Choose a video clip.':'Choose an audio clip.')
  const matchName=color?'AE.ADBE Lumetri':'Internal Volume Stereo'
  const matches=effects.components.filter(c=>c.matchName===matchName)
  ensure(op.component!==undefined || matches.length<=1,'PARAM','Multiple components. Specify component from pr_effects.')
  const component=op.component ?? matches[0]?.index
  const bound={clipId,component,effectRevision}
  let generated
  if (op.op==='matchColor') generated=await matchColor(params)
  if (['normalizeAudio','autoDuck'].includes(op.op)) {
    const c=effects.components[component]
    ensure(c?.matchName===matchName,'PARAM','Choose a stereo audio clip.')
    const base=supported(c,1,['级别','Level'])
    ensure(base>0,'VALUE','A silent baseline cannot be scaled in dB.')
    generated=await autoAudio({...params,currentDb:20*Math.log10(base)+15})
  }
  const sources=generated?.sources.map(file=>[file,fingerprint(file)])
  const analysis=generated?.analysis
  const control=color ? {op:'lumetri',...bound,settings:generated?.settings ?? op.settings} :
    {...(generated?.level ?? op),...bound,op:'audioLevel'}
  if (color && component===undefined) {
    const {names}=await host({action:'catalog',kind:'videoEffect'},signal)
    const name=names.find(n=>/^Lumetri\s*(Color|颜色|色彩)$/i.test(n))
    ensure(name,'CATALOG','Lumetri Color is unavailable.')
    return {native:[{op:'addEffect',clipId,name}],settings:control.settings,analysis,sources,effectRevision}
  }
  return {native:expandFinishing(control,target,info),analysis,sources}
}

export async function placeLut(plan,ws,dispatch,state,revision,signal) {
  const {videoTrack:track,start:at,end}=plan.analysis
  const file=await plan.render(signal)
  const input=ws.input(file.file)
  const imported=await dispatch({action:'execute',revision,operations:[{op:'import',paths:[input]}]})
  const item=imported.state.items.find(i=>i.kind==='media' && i.name===file.file.split(/[\\/]/).at(-1) && !state.items.some(old=>old.id===i.id))
  ensure(item,'UNCONFIRMED','Inspect the imported LUT render in the Project panel.')
  const result=await dispatch({action:'execute',revision:imported.revision,
    operations:[{op:'placeGrade',track,at,end,itemId:item.id}]})
  const clip=result.state.active.tracks.find(t=>t.kind==='video' && t.index===track)?.clips.find(c=>c.itemId===item.id)
  ensure(clip && !clip.disabled && Math.abs(clip.start-at)<1e-5 && Math.abs(clip.end-end)<1e-5,
    'UNCONFIRMED','Check the rendered layer timing in Premiere.')
  return {result,file:{...file,exportStamp:ws.exportStamp(file.file)},edit:{op:'applyLut',track,clipId:clip.id,at,end}}
}
