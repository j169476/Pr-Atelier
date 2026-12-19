import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync,gunzipSync } from 'node:zlib'
import { createSession } from '../core/session.mjs'
import { workspace } from '../core/workspace.mjs'
import { editTimeline,checkTimeline,inspectTimeline } from '../core/timeline-edit.mjs'
import { timelineIndex } from '../core/timeline-index.mjs'
import { numberField,objectTable,ref } from '../core/timeline-objects.mjs'

const tick=10160640000
const list=(outer,tag,ids)=>'<'+outer+' Version="1">'+ids.map((id,i)=>
  '<'+tag+' Index="'+i+'" Object'+(tag==='Track'?'U':'')+'Ref="'+id+'"/>').join('')+'</'+outer+'>'
const span=(a,b)=>'<Start>'+a*tick+'</Start><End>'+b*tick+'</End>'
const node=(tag,id,body)=>'\t<'+tag+' Object'+(typeof id==='string'?'U':'')+'ID="'+id+'">'+body+'</'+tag+'>'
function pair(type,id,uid,sourceIn) {
  return [
    node(type+'TrackGroup',id,'<TrackGroup><FrameRate>'+tick+'</FrameRate>'+list('Tracks','Track',[uid])+'</TrackGroup>'),
    node(type==='Data'?'CaptionDataClipTrack':type+'ClipTrack',uid,'<ClipTrack><Track><Index>0</Index><IsLocked>false</IsLocked><IsSyncLocked>true</IsSyncLocked></Track>'+
      '<ClipItems>'+list('TrackItems','TrackItem',[id+1])+'</ClipItems></ClipTrack>'),
    ...(type==='Data' ? [
      node('CaptionDataClipTrackItem',id+1,span(25,75)+'<BlockVectorItem Index="0" ObjectRef="32"/>'),
      node('Block',32,'<FormattedTextData Encoding="base64" BinaryHash="ab">QUJD</FormattedTextData>')
    ] : [
      node(type+'ClipTrackItem',id+1,'<ID>'+(id+1)+'</ID>'+span(0,100)+'<SubClip ObjectRef="'+(id+2)+'"/><Components ObjectRef="'+(id+5)+'"/>'),
      node('SubClip',id+2,'<Clip ObjectRef="'+(id+3)+'"/>'),
      node(type+'Clip',id+3,'<Source ObjectRef="'+(id+4)+'"/><InPoint>'+sourceIn*tick+'</InPoint><OutPoint>'+(sourceIn+100)*tick+'</OutPoint>'),
      node(type+'MediaSource',id+4,''),
      node(type+'ComponentChain',id+5,'<Component Index="0" ObjectRef="'+(id+6)+'"/>'),
      node(type+'FilterComponent',id+6,'<Param Index="0" ObjectRef="'+(id+7)+'"/>'),
      node(type+'ComponentParam',id+7,'<Keyframes>source-time</Keyframes>')
    ])
  ]
}
const xml=[
  '<PremiereData Version="3">',
  node('Project',1,'<NextID>100</NextID>'),
  node('Sequence','aa','<TrackGroups>'+[10,20,30].map((id,i)=>
    '<TrackGroup Index="'+i+'"><Second ObjectRef="'+id+'"/></TrackGroup>').join('')+
    '</TrackGroups><PersistentGroupContainer><LinkContainer>'+list('Links','Link',[2])+'</LinkContainer></PersistentGroupContainer>'),
  node('Link',2,'<TrackItemGroup>'+list('TrackItems','TrackItem',[11,21])+'</TrackItemGroup>'),
  ...pair('Video',10,'ab',10),...pair('Audio',20,'ac',20),...pair('Data',30,'ad'),
  node('VideoSequenceSource',40,'<Sequence ObjectURef="aa"/><OriginalDuration>'+100*tick+'</OriginalDuration>'),
  '</PremiereData>'
].join('\n')

function state() {
  return {version:'24.5.0',items:[{id:'media',kind:'media'}],sequences:[{id:'aa'}],
    active:{id:'aa',name:'Source',ticksPerFrame:tick,end:4,markers:[],
      tracks:['video','audio'].map((kind,i)=>({kind,index:0,muted:false,transitions:[],
        clips:[{id:i?'15':'0b',itemId:'media',speed:1,sourceIn:(i+1)*0.4,sourceOut:4+(i+1)*0.4,
          componentCount:1,start:0,end:4,disabled:false}]}))}}
}
const ripple={remove:[{start:30,end:55}]}
test('native ripple keeps distinct source offsets, private effects, cue text and exact link membership',()=>{
  const {revised,preview}=editTimeline(xml,state(),ripple)
  const {links,tracks}=timelineIndex(revised,'aa')
  assert.equal(preview.totalFrames,75)
  const {get}=objectTable(revised)
  assert.equal(numberField(get('40'),'OriginalDuration'),75*tick)
  assert.deepEqual(links.map(l=>l.ids),[0,1].map(j=>tracks.slice(0,2).map(t=>t.ids[j])))
  for(const [i,t] of tracks.slice(0,2).entries()) {
    const [a,b]=t.ids.map(id=>get(id))
    assert.notEqual(ref(a,'Components'),ref(b,'Components'))
    const media=item=>get(ref(get(ref(item,'SubClip')),'Clip'))
    assert.equal(numberField(media(a),'OutPoint'),(10*(i+1)+30)*tick)
    assert.equal(numberField(media(b),'InPoint'),(10*(i+1)+55)*tick)
    assert.equal(numberField(b,'Start'),30*tick)
  }
  assert.equal(numberField(get('31'),'End'),50*tick)
  assert.equal(get('32'),objectTable(xml).get('32'))
  assert.equal(revised.match(/<Keyframes>source-time/g).length,4)
})
test('duplicate makes independent caption blocks and keeps one definition of the formatted payload',()=>{
  const {revised}=editTimeline(xml,state(),{transfer:{type:'duplicate',start:25,end:75,to:100}})
  const {tracks}=timelineIndex(revised,'aa')
  const {get}=objectTable(revised)
  assert.deepEqual(tracks[2].ids.map(id=>numberField(get(id),'Start')),[25*tick,100*tick])
  assert.equal(revised.match(/<Block ObjectID/g).length,2)
  assert.equal(revised.match(/QUJD/g).length,1)
  assert.equal(revised.match(/BinaryHash="ab"/g).length,2)
})
test('fail before changing locked, partially selected, stale, nested, unsupported or off-grid material',()=>{
  const s=state()
  const fail=(code,x=xml,op=ripple,state=s)=>assert.throws(()=>editTimeline(x,state,op),{code})
  fail('LOCKED',xml.replace('IsLocked>false','IsLocked>true'))
  fail('SYNC_LOCK',xml.replace('IsSyncLocked>true','IsSyncLocked>false'))
  fail('LINK',xml,{cuts:[20],tracks:[{kind:'video',index:0}]})
  const offset=state()
  offset.active.tracks[0].clips[0].start=0.04
  offset.active.tracks[0].clips[0].sourceIn=0.44
  fail('LINK',xml.replace(span(0,100),span(1,100))
    .replace('<InPoint>'+10*tick,'<InPoint>'+11*tick),ripple,offset)
  fail('FORMAT',xml.replace('<NextID>100','<NextID>21'))
  fail('UNSAVED',xml.replace('<FrameRate>'+tick,'<FrameRate>100'))
  fail('TIME',xml.replace('<Start>0','<Start>10000000'))
  fail('FORMAT',xml.replaceAll('VideoComponentParam','UnknownComponentParam'))
  fail('NESTED',xml.replace('</PremiereData>',node('VideoClip',41,'<Source ObjectRef="40"/>')+'\n'+
    node('SubClip',42,'<Clip ObjectRef="41"/>')+'\n</PremiereData>'))
  const clip=s.active.tracks[0].clips[0]
  clip.speed=2
  fail('SPEED')
  clip.speed=1
  s.active.tracks[0].transitions.push({})
  fail('TRANSITION')
  s.active.tracks[0].transitions=[]
  s.active.markers.push({})
  fail('RANGE')
  s.active.markers=[]
  clip.sourceIn=0
  fail('UNSAVED')
  clip.id='cc'
  assert.throws(()=>inspectTimeline(xml,s.active),{code:'UNSAVED'})
})

function splitState() {
  const s=state()
  for(const [i,t] of s.active.tracks.entries()) {
    const [c]=t.clips
    t.clips=[{...c,end:2,sourceOut:c.sourceIn+2},
      {...c,id:(100+i).toString(16),start:2,sourceIn:c.sourceIn+2}]
  }
  return s
}
test('reopened state detects lost effects, changed frame rate and incorrect source timing',()=>{
  const plan=editTimeline(xml,state(),{cuts:[50]})
  checkTimeline(splitState(),plan)
  for(const patch of [{componentCount:0},{sourceIn:1},{disabled:true}]) {
    const s=splitState()
    Object.assign(s.active.tracks[0].clips[1],patch)
    assert.throws(()=>checkTimeline(s,plan),{code:'UNCONFIRMED'})
  }
  const s=splitState()
  s.active.ticksPerFrame++
  assert.throws(()=>checkTimeline(s,plan),{code:'UNCONFIRMED'})
})

function session(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pr-multitrack-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const ws=workspace(root), file='new.prproj', source=path.join(ws.root,'start.prproj')
  fs.writeFileSync(source,gzipSync(xml))
  let active=state(),revision='a'.repeat(64)
  active.project={name:'start.prproj',path:source}
  const actions=[]
  const host=async req=>{
    if(req.action==='ping') return {panelVersion:'0.3.0'}
    if(req.action==='inspect') return {revision,state:active}
    actions.push(req)
    const op=req.operations[0]
    assert.equal(op.op,'openRevision')
    assert.equal(op.path,path.join(ws.root,file))
    assert.equal(op.sequenceId,'aa')
    active=splitState()
    active.project={name:file,path:op.path}
    revision='b'.repeat(64)
    return {revision,state:active,completed:1}
  }
  const api=createSession({host,ws,backend:'panel',write:true,preview:true})
  const call=async(name,args)=>(await api.invoke(name,args)).data
  return {file,call,source,output:path.join(ws.root,file),actions}
}

test('session reads saved locks, plans without writing and verifies only the new sibling copy',async t=>{
  const {call,file,source,output,actions}=session(t)
  const snap=await call('pr_timeline')
  assert.deepEqual(snap.links,[['0b','15']])
  assert.deepEqual(snap.tracks.map(t=>t.locked),[false,false,false])
  const {revision,savedRevision}=snap
  const p=await call('pr_plan',{revision,operations:[{op:'timelineEdit',file,savedRevision,cuts:[50]}]})
  assert.equal(p.preview.linksAfter,2)
  assert.equal(fs.existsSync(output),false)
  const result=await call('pr_apply',{planId:p.planId,revision})
  assert.equal(result.status,'ok',result.message)
  assert.equal(actions.length,1)
  assert.equal(gunzipSync(fs.readFileSync(source)).toString(),xml)
  assert.equal((await call('pr_verify',{jobId:result.jobId})).savedMatch,true)
  const next=await call('pr_timeline')
  assert.equal(next.links.length,2)
  assert.equal(next.tracks[2].clips.length,1)
  fs.writeFileSync(output,gzipSync(xml))
  assert.equal((await call('pr_verify',{jobId:result.jobId})).matches,false)
})
test('disk changes invalidate even a matching live revision and block speech analysis before export',async t=>{
  const {call,file,source,output,actions}=session(t)
  const {revision,savedRevision}=await call('pr_timeline')
  const op={op:'timelineEdit',file,savedRevision,cuts:[50]}
  const plan=await call('pr_plan',{revision,operations:[op]})
  assert.equal((await call('pr_plan',{revision,operations:[op,{op:'save'}]})).code,'CONFLICT')
  assert.equal((await call('pr_plan',{revision,operations:[{...op,file:'start.prproj'}]})).code,'EXISTS')
  fs.writeFileSync(source,gzipSync(xml+'\n'))
  assert.equal((await call('pr_apply',{revision,planId:plan.planId})).code,'STALE')
  assert.equal((await call('pr_speech_cut',{revision,file,savedRevision})).code,'STALE')
  assert.equal((await call('pr_speech_cut',{revision,file,savedRevision,name:'mix'})).code,'INVALID_ARGUMENT')
  assert.equal(actions.length,0)
  assert.equal(fs.existsSync(output),false)
})
