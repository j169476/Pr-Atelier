import { ensure } from './errors.mjs'
import { objectTable, ref, numberField, setNumber, replaceList } from './timeline-objects.mjs'
import { timelineIndex } from './timeline-index.mjs'
import { timelineMap, mapCaption, mapSpan } from './timeline-map.mjs'

const TPS=254016000000
const key=t=>t.kind+':'+t.index
const near=(a,b)=>Math.abs(a-b)<1e-6
function clock(s) {
  const ticks=Number(s.ticksPerFrame)
  ensure(Number.isSafeInteger(ticks) && ticks>0,'TIME','Invalid sequence timebase.')
  const frame=n=>{
    const f=Math.round(n/ticks)
    ensure(n>=0 && Number.isSafeInteger(f*ticks) && near(n/ticks,f),'TIME','An edit boundary is off the video frame grid.')
    return f
  }
  const sourceFrames=frame(s.end*TPS)
  return {ticks,frame,sourceFrames}
}

export function inspectTimeline(xml,s) {
  const {sourceFrames,ticks}=clock(s)
  const {tracks,links}=timelineIndex(xml,s.id)
  const {get}=objectTable(xml)
  const live=new Map(s.tracks.map(t=>[key(t),t]))
  const identities=new Map()
  const rows=tracks.map(t=>{
    const current=live.get(key(t))
    if (t.kind!=='caption') {
      ensure(current?.clips.length===t.ids.length,'UNSAVED','Saved track layout differs from the visible sequence.')
      live.delete(key(t))
    }
    const clips=t.ids.map((id,i)=>{
      const item=get(id)
      const start=numberField(item,'Start')/ticks,end=numberField(item,'End')/ticks
      if (t.kind==='caption') return {index:i,start,end}
      const clip=current.clips[i]
      ensure(parseInt(clip.id,16)===numberField(item,'ID') && near(clip.start,start*ticks/TPS) && near(clip.end,end*ticks/TPS),
        'UNSAVED','Live and saved clips differ. Check the project, activate its sequence with openSequence and inspect again before saving.')
      identities.set(id,clip.id)
      return {clipId:clip.id,start,end}
    })
    return {kind:t.kind,index:t.index,locked:t.locked,syncLocked:get(t.uid).includes('<IsSyncLocked>true</IsSyncLocked>'),clips}
  })
  ensure(!live.size,'UNSAVED','Missing saved tracks.')
  return {sourceFrames,ticksPerFrame:ticks,tracks:rows,links:links.map(l=>l.ids.map(id=>identities.get(id)))}
}

function spanText(item,start,end,ticks) {
  return setNumber(setNumber(item,'Start',start*ticks),'End',end*ticks)
}
function sourceText(clip,from,to) {
  return setNumber(setNumber(clip,'InPoint',from),'OutPoint',to)
}

function captionFormat(get,item) {
  const blocks=[...item.matchAll(/<BlockVectorItem [^>]*ObjectRef="(\d+)"\/>/g)]
  ensure(blocks.length===1,'CAPTION','Expected one saved subtitle block per cue.')
  const block=get(blocks[0][1],'Block')
  const hash=block.match(/<FormattedTextData [^>]*BinaryHash="([a-f0-9-]+)"/i)?.[1]
  ensure(hash,'CAPTION','Unsupported formatted subtitle data.')
  return hash
}

function bindSequenceSources(table,sequenceId,totalTicks) {
  const ids=new Set()
  for(const [id,{tag,body}] of table.source) {
    if(!['AudioSequenceSource','VideoSequenceSource'].includes(tag) ||
       !body.includes('<Sequence ObjectURef="'+sequenceId+'"/>')) continue
    ids.add(id)
    table.put(id,setNumber(body,'OriginalDuration',totalTicks))
  }
  // A nested use of the sequence could change the timing of an unrelated timeline.
  const media=new Set()
  for(const [id,{tag,body}] of table.source) {
    if(['VideoClip','AudioClip'].includes(tag) && ids.has(body.match(/<Source ObjectRef="(\d+)"/)?.[1])) media.add(id)
  }
  for(const {tag,body} of table.source.values()) {
    if(tag==='SubClip') ensure(!media.has(ref(body,'Clip')),'NESTED','Do not ripple a sequence nested elsewhere.')
  }
}

export function editTimeline(xml,state,op) {
  const s=state.active
  const {sourceFrames,ticks,frame}=clock(s)
  const map=timelineMap(sourceFrames,op)
  const {tracks,links}=timelineIndex(xml,s.id)
  const table=objectTable(xml)
  const {get,put}=table
  const ids=new Map()
  const sequence=get(s.id,'Sequence')
  const videoGroup=[...sequence.matchAll(/<Second ObjectRef="(\d+)"/g)]
    .map(m=>table.source.get(m[1])).find(e=>e?.tag==='VideoTrackGroup')
  ensure(videoGroup && numberField(videoGroup.body,'FrameRate')===ticks,'UNSAVED','Saved frame rate differs from the active timeline.')
  const choices=new Set(op.tracks?.map(key) || tracks.map(key))
  ensure(!op.tracks || (!map.transfer && !map.removedFrames && op.tracks.length===choices.size && op.tracks.every(t=>tracks.some(x=>key(t)===key(x)))),
    'TRACK','Only standalone cuts accept distinct selected A/V tracks. Ripple uses all tracks.')
  ensure(!(map.removedFrames || map.transfer) || (!s.markers.length && s.inPoint==null && s.outPoint==null),
    'RANGE','Rearranging time requires a sequence without markers or explicit In/Out points.')
  const used=new Set(), results=[],expected=[],ordered=[]
  let count=0
  for(const track of tracks) {
    const caption=track.kind==='caption', selected=choices.has(key(track))
    const live=s.tracks.find(t=>key(t)===key(track))
    const trackBody=get(track.uid)
    if(!caption) {
      ensure(live?.clips.length===track.ids.length,'UNSAVED','Track item count changed.')
      ensure(!live.transitions.length && !/<TransitionItems\b[^>]*>[\s\S]*?<TrackItem\b[^>]*\/>[\s\S]*?<\/TransitionItems>/.test(trackBody),
        'TRANSITION','Transitions require separate review before a timeline edit.')
    }
    const output=[],items=[]
    let lastEnd=0,changed=false
    for(const [i,id] of track.ids.entries()) {
      const item=get(id)
      const a=frame(numberField(item,'Start')),b=frame(numberField(item,'End'))
      ensure(a>=lastEnd && b>a && b<=sourceFrames,'RANGE','Unordered, overlapping or out-of-bounds timeline items.')
      lastEnd=b
      const fit=caption && !map.transfer ? mapCaption(map,a,b) : null
      const pieces=caption && !map.transfer ? (fit?[fit]:[]) : selected ? mapSpan(map,a,b) : [{from:a,to:b,start:a,end:b}]
      if(selected && !caption && pieces.length>1) for(const part of pieces) if(part.from>a) used.add(part.from)
      const touched=pieces.length!==1 || pieces[0].start!==a || pieces[0].end!==b ||
        (pieces[0].from!==undefined && pieces[0].from!==a)
      if(touched) {
        ensure(!track.locked,'LOCKED','Affected track is locked: '+key(track))
        ensure(!(map.removedFrames || map.transfer) || trackBody.includes('<IsSyncLocked>true</IsSyncLocked>'),
          'SYNC_LOCK','Enable sync lock for every affected track before ripple.')
        changed=true
      }
      if(caption) {
        const format=captionFormat(get,item)
        for(const [j,p] of pieces.entries()) {
          const transform=(old,body)=>old===id?spanText(body,p.start,p.end,ticks):body
          const newId=j===0?id:table.copy(id,transform)
          output.push({id:newId,start:p.start,end:p.end,format})
          if(touched && !j) put(id,transform(id,item))
          ensure(output.length<=500,'SIZE','At most 500 subtitle items per track.')
        }
        continue
      }
      const clip=live.clips[i]
      ensure(parseInt(clip.id,16)===numberField(item,'ID') && near(clip.start,a*ticks/TPS) && near(clip.end,b*ticks/TPS),
        'UNSAVED','Live and saved clips differ. Check the project, activate its sequence with openSequence and inspect again before saving.')
      const sub=ref(item,'SubClip'), media=ref(get(sub,'SubClip'),'Clip')
      const mediaBody=get(media,track.kind==='audio'?'AudioClip':'VideoClip')
      const source=ref(mediaBody,'Source')
      get(source,track.kind==='audio'?'AudioMediaSource':'VideoMediaSource')
      const sourceIn=numberField(mediaBody,'InPoint'),sourceOut=numberField(mediaBody,'OutPoint')
      ensure(clip.speed===1 && !clip.reversed && state.items.some(x=>x.id===clip.itemId && x.kind==='media' && !x.offline),
        'SPEED','Use online normal-speed forward media.')
      ensure(near(clip.sourceIn,sourceIn/TPS) && near(clip.sourceOut,sourceOut/TPS) &&
        sourceOut-sourceIn===(b-a)*ticks,'UNSAVED','Save matching frame-accurate A/V source ranges first.')
      const parts=[]
      for(const [j,piece] of pieces.entries()) {
        ensure(++count<=1000,'SIZE','Use at most 1000 resulting A/V items.')
        const from=sourceIn+(piece.from-a)*ticks,to=sourceIn+(piece.to-a)*ticks
        const transform=(old,body)=>old===id ? spanText(body,piece.start,piece.end,ticks)
          : old===media ? sourceText(body,from,to) : body
        const out=j===0?id:table.copy(id,transform)
        if(j===0 && touched) {
          put(id,transform(id,item))
          if(from!==sourceIn || to!==sourceOut) {
            table.unique(sub)
            table.unique(media)
            put(media,transform(media,mediaBody))
          }
        }
        parts.push({id:out,start:piece.start,end:piece.end})
        output.push({id:out,start:piece.start})
        items.push({start:piece.start,end:piece.end,sourceIn:from/TPS,sourceOut:to/TPS,
          itemId:clip.itemId,components:clip.componentCount,disabled:clip.disabled,sourceId:clip.id})
      }
      ids.set(id,{a,b,parts})
    }
    output.sort((a,b)=>a.start-b.start)
    ordered.push(output)
    items.sort((a,b)=>a.start-b.start)
    if(changed) put(track.uid,replaceList(trackBody,'TrackItems','TrackItem',output.map(p=>p.id)))
    results.push({kind:track.kind,index:track.index,before:track.ids.length,after:output.length,changed})
    if(!caption) expected.push({kind:track.kind,index:track.index,muted:live.muted,items})
  }
  ensure(map.cuts.every(c=>used.has(c)),'CUT','Every cut must be inside a selected clip.')
  ensure(expected.length===s.tracks.length && expected.some(t=>t.items.at(-1)?.end===map.totalFrames),
    'RANGE','Edit would leave no A/V or an unsupported trailing gap.')
  const newLinks=[],memberships=[]
  for(const link of links) {
    const members=link.ids.map(id=>ids.get(id))
    const first=members[0]
    ensure(first && members.every(c=>c && c.a===first.a && c.b===first.b &&
      c.parts.length===first.parts.length && c.parts.every((p,j)=>p.start===first.parts[j].start && p.end===first.parts[j].end)),
      'LINK','Cut all linked items together. Offset and split links are unsupported.')
    for(let j=0;j<first.parts.length;j++) {
      memberships.push(members.map(c=>c.parts[j].id))
      if(j===0) newLinks.push(link.id)
      else {
        const next=table.fresh()
        const raw=get(link.id,'Link').replace('ObjectID="'+link.id+'"','ObjectID="'+next+'"')
        put(next,replaceList(raw,'TrackItems','TrackItem',memberships.at(-1)))
        newLinks.push(next)
      }
    }
  }
  if(links.length) put(s.id,replaceList(sequence,'Links','Link',newLinks))
  if(map.totalFrames!==sourceFrames) bindSequenceSources(table,s.id,map.totalFrames*ticks)
  const revised=table.finish()
  ensure(Buffer.byteLength(revised)<=128*1024*1024,'SIZE','Timeline version exceeds 128 MiB.')
  const again=timelineIndex(revised,s.id)
  const same=(a,b)=>a.length===b.length && a.every((x,i)=>x===b[i])
  ensure(again.links.length===newLinks.length && again.links.every((link,i)=>link.id===newLinks[i] && same(link.ids,memberships[i])) &&
    again.tracks.length===tracks.length && again.tracks.every((t,i)=>same(t.ids,ordered[i].map(p=>p.id)) && t.uid===tracks[i].uid &&
      t.locked===tracks[i].locked),'UNCONFIRMED','Saved track or link index differs from the plan.')
  const after=objectTable(revised)
  for (const [i,t] of again.tracks.entries()) {
    if (t.kind!=='caption') continue
    for (const cue of ordered[i]) {
      const item=after.get(cue.id,'CaptionDataClipTrackItem')
      ensure(numberField(item,'Start')===cue.start*ticks && numberField(item,'End')===cue.end*ticks &&
        captionFormat(after.get,item)===cue.format,'UNCONFIRMED','Revised cue timing or formatted text differs from the plan.')
    }
  }
  const preview={...map,tracks:results,linksBefore:links.length,linksAfter:newLinks.length}
  return {revised,preview,expected,ticks}
}

export function checkTimeline(state,plan) {
  const active=state.active, {totalFrames}=plan.preview
  const dt=Number(active.ticksPerFrame)/TPS
  ensure(Number(active.ticksPerFrame)===plan.ticks && near(active.end,totalFrames*dt) && active.tracks.length===plan.expected.length,
    'UNCONFIRMED','Reopened duration or track count changed.')
  for(const row of plan.expected) {
    const actual=active.tracks.find(t=>key(t)===key(row))
    ensure(actual && actual.muted===row.muted && actual.clips.length===row.items.length &&
      row.items.every((item,i)=>{
        const clip=actual.clips[i]
        return clip.itemId===item.itemId && clip.componentCount===item.components && clip.disabled===item.disabled &&
          near(clip.start,item.start*dt) && near(clip.end,item.end*dt) &&
          near(clip.sourceIn,item.sourceIn) && near(clip.sourceOut,item.sourceOut)
      }),'UNCONFIRMED','Clip timing, components or source mismatch on '+key(row)+'. Check the new copy.')
  }
}
