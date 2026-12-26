import path from 'node:path'
import { ensure } from './errors.mjs'

const sameProject = (before,after) => !!before.project && !!after.project &&
  before.project.id===after.project.id && before.project.path===after.project.path
const nameWarning = 'Premiere changed the sequence name. Use the returned sequenceId and actualName. Do not create it again.'

// Group the tracks by their edit points. An input can produce video only,
// audio only or several linked audio channels. Repeated source IDs are valid.
export function createdSequence(before,after,op) {
  const ids=new Set(before.sequences.map(s=>s.id))
  const added=after.sequences.filter(s=>!ids.has(s.id))
  const active=after.active
  const clips=active?.tracks.flatMap(t=>t.clips) || []
  const frame=Number(active?.ticksPerFrame)/254016000000
  const frames=Math.round(active?.end/frame)
  const detail={op:op.op,retrySafe:false,addedCount:added.length,addedIds:added.map(s=>s.id).slice(0,10),
    activeId:active?.id ?? null,requestedName:op.name,actualName:added[0]?.name,
    expectedItems:op.itemIds.length,clips:clips.length,frames}
  const verify=(ok,reason)=>ensure(ok,'UNCONFIRMED',reason+
    ' Inspect the added IDs and timeline. Only re-plan if the intended sequence is absent.',detail)
  verify(sameProject(before,after) && added.length===1 && added[0].id && added[0].id===active?.id &&
    added[0].name===active.name && after.sequences.length===ids.size+1 &&
    new Set(after.sequences.map(s=>s.id)).size===after.sequences.length,
    'Expected one new, active sequence in the same project.')
  verify(Number.isFinite(frame) && frame>0 && Number.isSafeInteger(frames) && frames>0 &&
    clips.length>=op.itemIds.length,'Missing duration or too few clips.')
  const cuts=new Map()
  for(const t of active.tracks) for(const c of t.clips) {
    const start=Math.round(c.start/frame), end=Math.round(c.end/frame)
    const slot=cuts.get(start)
    verify(Number.isFinite(c.start) && Number.isFinite(c.end) && start>=0 && end>start &&
      (!slot || slot.itemId===c.itemId),'Invalid or conflicting source spans.')
    verify(!slot || Math.abs(slot.end-end)<=1,'Tracks at the same edit point differ by more than one frame.')
    const kinds=slot?.kinds ?? new Set()
    kinds.add(t.kind)
    cuts.set(start,{itemId:c.itemId,end:Math.max(slot?.end??0,end),kinds})
  }
  const ordered=[...cuts].sort(([a],[b])=>a-b)
  detail.observedItems=ordered.length
  verify(ordered.length===op.itemIds.length && ordered.every(([start,part],i)=>
    part.itemId===op.itemIds[i] && start===(i ? ordered[i-1][1].end : 0)) &&
    ordered.at(-1)[1].end===frames,'Source order, clip coverage or sequence duration differs.')
  const warnings=[]
  if(op.name!==active.name) warnings.push(nameWarning)
  // Mixed sources may legitimately omit one stream. Report these gaps for review.
  const kinds=new Set(active.tracks.filter(t=>t.clips.length).map(t=>t.kind))
  const mixed=ordered.flatMap(([,part],i)=>part.kinds.size!==kinds.size?[i]:[])
  if(mixed.length) warnings.push('Stream coverage varies across inputs. Check the listed input indexes for missing audio or video.')
  return {op:op.op,sequenceId:active.id,requestedName:op.name,actualName:active.name,
    ...(warnings.length && {warning:warnings.join(' ')}),...(mixed.length && {mixedStreamIndexes:mixed}),
    items:ordered.length,clips:clips.length,frames,duration:active.end}
}

export function renamedSequence(before,after,op) {
  const previous=before.sequences.find(s=>s.id===op.sequenceId)
  const updated=after.sequences.find(s=>s.id===op.sequenceId)
  ensure(sameProject(before,after) && updated?.name===op.name && before.sequences.length===after.sequences.length &&
    before.sequences.every(s=>s.id===op.sequenceId || after.sequences.some(n=>s.id===n.id && s.name===n.name)) &&
    before.active?.id===after.active?.id && (after.active?.id!==op.sequenceId || after.active.name===op.name),
    'UNCONFIRMED','Check the target sequence ID and name before renaming again.',
    {op:op.op,retrySafe:false,sequenceId:op.sequenceId,requestedName:op.name,actualName:updated?.name})
  return {op:op.op,sequenceId:op.sequenceId,previousName:previous.name,requestedName:op.name,actualName:updated.name}
}

// Match native paths and fresh node IDs, never a basename or import order.
// Only caller-provided relative paths cross the public response boundary.
export function importedItems(before,result,op,index) {
  const {state:after}=result
  const known=new Set(before.items.map(i=>i.id))
  const fresh=new Map(after.items.filter(i=>!known.has(i.id) && i.kind==='media' &&
    !i.offline && i.parentId===(op.binId??null)).map(i=>[i.id,i]))
  const candidates=result.imports?.[index]
  const norm=p=>process.platform==='win32' ? path.normalize(p).toLowerCase() : path.normalize(p)
  const paths=op.paths.map(norm)
  const items=op.files.map((file,i)=>{
    const ids=(candidates || []).filter(c=>fresh.has(c.id) && c.path && norm(c.path)===paths[i]).map(c=>c.id)
    const unique=ids.length===1 && paths.indexOf(paths[i])===paths.lastIndexOf(paths[i])
    return unique ? {file,itemId:ids[0]} : {file,itemId:null,reason:ids.length?'ambiguous':'unresolved'}
  })
  const matched=items.filter(i=>i.itemId).length
  const missingIndexes=items.flatMap((item,i)=>item.reason==='unresolved'?[i]:[])
  ensure(sameProject(before,after) && (candidates ? !missingIndexes.length : fresh.size>=new Set(paths).size),
    'UNCONFIRMED','Some files could not be confirmed in the destination. Inspect the bin before retrying.',
    {op:op.op,retrySafe:false,matched,requested:items.length,missingIndexes})
  return {op:op.op,items,matched,...(matched!==items.length &&
    {warning:'Some source paths were not uniquely resolved. Inspect the bin before using or importing these files again.'})}
}
