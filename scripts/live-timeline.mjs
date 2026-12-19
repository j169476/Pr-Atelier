import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gzipSync,gunzipSync } from 'node:zlib'
import { panel } from '../adapters/panel.mjs'
import { workDir } from '../core/installation.mjs'
import { connect } from './client.mjs'
import { studioMedia, lines } from './studio-media.mjs'
import { compareTimeline } from './compare-timeline.mjs'
import { timelineIndex } from '../core/timeline-index.mjs'
import { mapCaption } from '../core/timeline-map.mjs'

const local = name=>path.join(workDir,name)
const stamp = name=>createHash('sha256').update(fs.readFileSync(local(name))).digest('hex')
const host=panel()
const initial=await host({action:'inspect'})
let expected=path.relative(workDir,initial.state.project?.path||'')
assert.match(expected,/^Pr-Atelier-(?:Test|Skills-\d{13}|Multi-First-overwrite|Timeline-\d{13}-(?:base|split|speech|locked|selected))\.prproj$/,'Activate the standard demonstration project.')
const original=expected, hash=stamp(original)
const id='Pr-Atelier-Timeline-'+Date.now()
const name=suffix=>id+'-'+suffix
const project=suffix=>name(suffix+'.prproj')
const report={id,original,host:initial.state.version,jobs:[]}
const api=await connect(['--backend','panel','--root',workDir,'--preview','--write'])
const {ok,call}=api
const read=async()=>{
  const state=await ok('pr_inspect')
  assert.equal(state.project.name,expected)
  return state
}
async function submit(tool,args,review) {
  const {revision}=await read()
  const p=await ok(tool,{revision,...args})
  if(review) review(p)
  const result=await ok('pr_apply',{planId:p.planId,revision})
  const verify=await ok('pr_verify',{jobId:result.jobId})
  assert.equal(verify.matches,true)
  const first=p.operations[0]
  if (first.op==='copy'||first.op==='timelineEdit') expected=first.file
  if (first.op==='timelineEdit') assert.equal(verify.savedMatch,true)
  if (tool==='pr_export') assert.equal(verify.exportMatch,true)
  console.log('OK',first.op,expected,result.jobId)
  report.jobs.push({op:first.op,jobId:result.jobId})
  return {p,result}
}
const edit=(...operations)=>submit('pr_plan',{operations})
const save=()=>edit({op:'save'})
async function render(suffix) {
  const file=name(suffix+'.mp4')
  await submit('pr_export',{format:'mp4',file})
  return local(file)
}
const track=(s,kind,index)=>s.active.tracks.find(t=>t.kind===kind && t.index===index)
async function effect(clipId,matchName) {
  const info=await ok('pr_effects',{clipId})
  return {clipId,component:info.components.find(c=>c.matchName===matchName).index,effectRevision:info.effectRevision}
}
const prepare=async()=>{
  studioMedia(local(name('takes.mp4')),'0.6')
  execFileSync('ffmpeg',['-v','error','-nostdin','-n','-f','lavfi','-i','testsrc2=size=480x270:rate=25',
    '-f','lavfi','-i','sine=frequency=330:sample_rate=48000','-t','16','-c:v','libx264','-crf','15','-ac','2','-c:a','aac',
    local(name('overlay.mp4'))],{windowsHide:true})
  await submit('pr_checkpoint',{file:project('base')})
  await edit({op:'import',files:[name('takes.mp4'),name('overlay.mp4')]})
  const state=await read()
  const item=suffix=>state.items.find(i=>i.name===name(suffix+'.mp4')).id
  await edit({op:'sequence',name:'Linked '+id.slice(-7),itemIds:[item('takes')]})
  await edit({op:'insert',itemId:item('overlay'),videoTrack:1,audioTrack:1,at:0})
  const s=await read()
  assert.equal(s.active.end,16)
  const clipId=track(s,'video',1).clips[0].id
  const audio=track(s,'audio',1).clips[0].id
  const fx=await ok('pr_catalog',{kind:'videoEffect',query:'Lumetri'})
  assert.equal(fx.count,1)
  await edit({op:'addEffect',clipId,name:fx.names[0]})
  await edit({op:'lumetri',...await effect(clipId,'AE.ADBE Lumetri'),settings:{saturation:20,exposure:-0.5}})
  const v=await effect(clipId,'AE.ADBE Motion')
  await edit({op:'setParam',...v,param:0,value:[0.7,0.42]},
    {op:'keyframes',...v,param:1,mode:'upsert',keys:[{at:0,value:75},{at:8,value:115},{at:15.96,value:85}]})
  await edit({op:'audioLevel',...await effect(audio,'Internal Volume Stereo'),
    envelope:[{at:0,deltaDb:-45},{at:7,deltaDb:-54},{at:14,deltaDb:-50}]})
  await edit({op:'captions',file:name('takes.srt'),cues:[
    {start:0.6,end:4.2,text:lines[0]},{start:5.6,end:9.32,text:lines[0]},{start:10.6,end:14.72,text:lines[1]}]})
  await save()
  const t=await ok('pr_timeline')
  assert.equal(t.links.length,2)
  assert.equal(t.sourceFrames,400)
  assert.equal(t.tracks.find(t=>t.kind==='caption').clips.length,3)
}
function compare(before,after,map) {
  const cmp=compareTimeline(before,after,map,25)
  console.log('Comparison',cmp.framesCompared,cmp.maxFrameMAE,cmp.audio.minCorrelation,cmp.audio.maxAbsOffsetMs)
  assert.ok(cmp.maxFrameMAE<2 && cmp.audio.segmentsChecked>0 && cmp.audio.minCorrelation>0.98 &&
    cmp.audio.maxAbsOffsetMs!==null && cmp.audio.maxAbsOffsetMs<=1)
  return cmp
}
async function rejected(op,code) {
  const {revision,savedRevision}=await ok('pr_timeline')
  const r=await call('pr_plan',{revision,operations:[{op:'timelineEdit',file:project('blocked'),savedRevision,...op}]})
  assert.equal(r.structuredContent.code,code)
  assert.ok(!fs.existsSync(local(project('blocked'))))
}
async function inspectFx() {
  const s=await read()
  const samples=[]
  for(const c of track(s,'video',1).clips) {
    const info=await ok('pr_effects',{clipId:c.id,at:(c.end-c.start)/2})
    const scale=info.components.find(x=>x.matchName==='AE.ADBE Motion').params[1]
    const color=info.components.find(x=>x.matchName==='AE.ADBE Lumetri').params
    assert.equal(scale.keys.length,3)
    assert.equal(color[16].value,20)
    assert.equal(color[19].value,-0.5)
    samples.push({at:c.start,scale:scale.value,saturation:color[16].value,exposure:color[19].value})
  }
  for(const c of track(s,'audio',1).clips) {
    const info=await ok('pr_effects',{clipId:c.id})
    assert.equal(info.components[0].params[1].keys.length,3)
  }
  return samples
}

try {
  console.log('START',id)
  await prepare()
  const sourceHash=stamp(project('base'))
  const baseline=await render('before')
  const route=await ok('pr_route',{task:'timeline',technique:'native-timeline',preserveTimeline:true})
  assert.ok(route.matched)
  await rejected({cuts:[40],tracks:[{kind:'video',index:0}]},'LINK')
  await rejected({cuts:[40],savedRevision:'0'.repeat(64)},'STALE')
  const originalCues=(await ok('pr_caption_track',{track:0})).cues
  const {p:split}=await edit({op:'timelineEdit',file:project('split'),savedRevision:sourceHash,cuts:[40]})
  await save()
  const checked=await ok('pr_timeline')
  assert.equal(checked.links.length,4)
  report.split={map:split.preview,samples:await inspectFx(),proof:compare(baseline,await render('split'),split.preview)}
  const speechRoute=await ok('pr_route',{task:'speech',technique:'speech-cleanup',preserveTimeline:true})
  assert.ok(speechRoute.matched && speechRoute.selected.some(x=>x.id==='speech-ripple'))
  const {p}=await submit('pr_speech_cut',{file:project('speech'),savedRevision:checked.savedRevision,language:'zh'},p=>{
    assert.ok(p.analysis.cuts.some(c=>c.reason==='repeat') && p.analysis.cuts.some(c=>c.reason==='silence'))
    assert.ok(p.preview.totalFrames>=170 && p.preview.totalFrames<=230)
  })
  await save()
  const t=await ok('pr_timeline')
  assert.equal(t.links.length,p.preview.linksAfter)
  const cues=(await ok('pr_caption_track',{track:0})).cues
  const expectedCues=originalCues.flatMap(c=>{
    const span=mapCaption(p.preview,Math.round(c.start*25),Math.round(c.end*25))
    return span?[{text:c.text,...span}]:[]
  })
  assert.deepEqual(cues.map(c=>({text:c.text,start:Math.round(c.start*25),end:Math.round(c.end*25)})),expectedCues)
  const samples=await inspectFx()
  const final=await render('speech')
  const proof=compare(baseline,final,p.preview)
  const quality=await ok('pr_quality',{file:path.basename(final)})
  const transcript=await ok('pr_transcribe',{file:path.basename(final),language:'zh'})
  const plain=s=>s.replace(/[\p{P}\s]/gu,'')
  assert.equal(plain(transcript.cues.map(c=>c.text).join('')),plain(lines.join('')))
  report.speech={analysis:p.analysis,map:p.preview,samples,cues:expectedCues,proof,quality,transcript:transcript.cues}
  const png=await call('pr_preview',{file:path.basename(final),at:2})
  assert.equal(png.content[1]?.type,'image')
  fs.writeFileSync(local(name('frame.png')),Buffer.from(png.content[1].data,'base64'),{flag:'wx'})
  // The installed panel has no lock toggle. Set one lock in a dedicated test
  // fixture, let Premiere save and read it back before exercising the guards.
  const raw=gunzipSync(fs.readFileSync(local(project('base')))).toString('utf8')
  const target=timelineIndex(raw,t.sequenceId).tracks.find(x=>x.kind==='video' && x.index===1)
  const start=raw.indexOf('<VideoClipTrack ObjectUID="'+target.uid+'"')
  const end=raw.indexOf('</VideoClipTrack>',start)
  assert.ok(start>0 && end>start)
  const locked=raw.slice(0,start)+raw.slice(start,end).replace('<IsLocked>false','<IsLocked>true')+raw.slice(end)
  assert.notEqual(raw,locked)
  fs.writeFileSync(local(project('locked')),gzipSync(locked),{flag:'wx'})
  async function fixture(suffix) {
    const {revision}=await read()
    await host({action:'execute',revision,operations:[{op:'openRevision',sequenceId:t.sequenceId,path:local(project(suffix))}]})
    expected=project(suffix)
    // Two open sibling projects can have the same sequenceID. Premiere may
    // switch project panels while the other timeline is still frontmost.
    await edit({op:'openSequence',sequenceId:t.sequenceId})
    const current=await ok('pr_timeline')
    assert.equal(current.sequenceId,t.sequenceId)
    return current
  }
  await fixture('locked')
  await save()
  const lock=await ok('pr_timeline')
  const v2=x=>x.tracks.find(t=>t.kind==='video' && t.index===1)
  assert.equal(v2(lock).locked,true)
  await rejected({cuts:[40]},'LOCKED')
  await rejected({remove:[{start:4,end:18}]},'LOCKED')
  await edit({op:'timelineEdit',file:project('selected'),savedRevision:lock.savedRevision,
    cuts:[40],tracks:[{kind:'video',index:0},{kind:'audio',index:0}]})
  await save()
  const selected=await ok('pr_timeline')
  assert.equal(selected.links.length,3)
  assert.deepEqual(v2(selected),v2(lock))
  report.locked={rejected:['LOCKED','LINK','STALE'],unchanged:v2(selected)}
  const restored=await fixture('speech')
  assert.equal(restored.sourceFrames,p.preview.totalFrames)
  assert.deepEqual(restored.tracks,t.tracks)
  assert.deepEqual(restored.links,t.links)
  assert.equal(stamp(original),hash)
  assert.equal(stamp(project('base')),sourceHash)
  report.sourceUnchanged=true
  fs.writeFileSync(local(name('report.json')),JSON.stringify(report,null,2),{flag:'wx'})
  console.log('PASS',id)
} catch (error) {
  fs.writeFileSync(local(name('incomplete.json')),JSON.stringify({...report,error:error.message},null,2),{flag:'wx'})
  throw error
} finally { await api.client.close() }
