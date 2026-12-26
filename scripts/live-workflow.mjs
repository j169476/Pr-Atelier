import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { panel } from '../adapters/panel.mjs'
import { workDir } from '../core/installation.mjs'
import { checkInstalled } from '../core/skill-files.mjs'
import { connect } from './client.mjs'
import { studioMedia, lines } from './studio-media.mjs'

const installed = new Set(checkInstalled().map(row=>row.id))
const { state:initial } = await panel()({action:'inspect'})
let expected = path.relative(workDir,initial.project?.path || '')
assert.match(expected,/^Pr-Atelier-(?:Test|Sync-\d{13}|Levels-\d{13}|Skills-\d{13}(?:-work)?)\.prproj$/,
  'Activate the dedicated Pr-Atelier-Test.prproj fixture or a prior generated demo.')
const original = initial.project.path
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const before = digest(original)
const id = 'Pr-Atelier-Skills-'+Date.now()
const file = suffix => path.join(workDir,id+suffix)
const report = { id, host:initial.version, original:expected, routes:[], jobs:[] }
const start = () => connect(['--backend','panel','--root',workDir,'--preview','--write'])
let api = await start()
const ok = (name,args) => api.ok(name,args)
async function read() {
  const state = await ok('pr_inspect')
  assert.equal(state.project.name,expected,'Unexpected project switch')
  return state
}
async function commit(args, tool='pr_plan', review) {
  const {revision} = await read()
  const p = await ok(tool,{revision,...(Array.isArray(args)?{operations:args}:args)})
  assert.equal(p.revision,revision)
  if (review) review(p)
  const r = await ok('pr_apply',{planId:p.planId,revision})
  if (args[0]?.op==='karaoke') expected=args[0].file
  if (tool==='pr_checkpoint') expected=args.file
  const check=await ok('pr_verify',{jobId:r.jobId})
  assert.ok(check.matches)
  if (tool==='pr_export') assert.equal(check.exportMatch,true)
  report.jobs.push({step:args[0]?.op||tool,jobId:r.jobId})
  console.log('OK',report.jobs.at(-1).step,r.jobId,r.after.sequence)
  return r
}
async function choose(request) {
  const r = await ok('pr_route',request)
  assert.equal(r.matched,true,JSON.stringify(r.gaps))
  for (const x of r.selected.filter(x=>x.level===0)) assert.ok(installed.has(x.id))
  report.routes.push({request,selected:r.selected.map(x=>x.id),gaps:r.gaps})
  return r
}
const exec = args => execFileSync('ffmpeg',['-v','error','-nostdin',...args],{windowsHide:true,maxBuffer:4*1024*1024})
function data(file) {
  return exec(['-i',file,'-an','-vf','scale=128:72','-pix_fmt','gray','-f','rawvideo','pipe:1'])
}
async function create(suffix, title) {
  const media = id+suffix
  await commit([{op:'import',files:[media]}])
  const item = (await read()).items.find(i=>i.name===media)
  await commit([{op:'sequence',name:title+' '+id.slice(-7),itemIds:[item.id]}])
}
async function capture(at,suffix) {
  const frame = await api.call('pr_preview',{revision:(await read()).revision,at})
  assert.equal(frame.content[1]?.type,'image',frame.content[0].text)
  fs.writeFileSync(file(suffix+'.png'),Buffer.from(frame.content[1].data,'base64'),{flag:'wx'})
}
function meanColorSpread(suffix) {
  const pixels=exec(['-ss','1','-i',file(suffix),'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'])
  assert.equal(pixels.length,640*360*3)
  let sum=0
  for(let i=0;i<pixels.length;i+=3) {
    const r=pixels[i],g=pixels[i+1],b=pixels[i+2]
    sum+=Math.max(r,g,b)-Math.min(r,g,b)
  }
  return sum*3/pixels.length
}

async function checkFinishing(sequenceId) {
  await commit([{op:'openSequence',sequenceId}])
  const {active}=await read()
  const clipId=kind=>active.tracks.find(t=>t.kind===kind && t.clips.length).clips[0].id
  const render=async suffix=>{
    await commit({format:'mp4',file:id+suffix},'pr_export')
    return ok('pr_quality',{file:id+suffix})
  }
  const bind=async (kind,name)=>{
    const clip=clipId(kind)
    const info=await ok('pr_effects',{clipId:clip})
    return {clipId:clip,component:info.components.find(c=>c.matchName===name).index,effectRevision:info.effectRevision}
  }
  const volume=()=>bind('audio','Internal Volume Stereo')
  const baseline=await render('-reference.mp4')
  const request=await ok('pr_catalog',{kind:'videoEffect',query:'Lumetri'})
  assert.equal(request.count,1)
  await commit([{op:'addEffect',clipId:clipId('video'),name:request.names[0]}])
  await choose({task:'effects',technique:'basic-color'})
  const color=await bind('video','AE.ADBE Lumetri')
  await commit([{op:'lumetri',...color,settings:{saturation:0}}])
  await commit([{op:'audioLevel',...await volume(),deltaDb:-6}])
  const muted=await render('-grey.mp4')
  const spread=[meanColorSpread('-reference.mp4'),meanColorSpread('-grey.mp4')]
  assert.ok(spread[0]>100 && spread[1]<3)
  const delta=muted.loudness.truePeakDbTP-baseline.loudness.truePeakDbTP
  assert.ok(Math.abs(delta+6)<0.4)
  await commit([{op:'audioLevel',...await volume(),deltaDb:6}])
  await choose({task:'audio',technique:'dialogue-ducking'})
  const duck={spans:[{start:1,end:3}],deltaDb:-12,rampSeconds:0.25}
  const applied=await commit([{op:'audioLevel',...await volume(),duck}])
  assert.equal(applied.edits[0].keyCount,5)
  await render('-duck.mp4')
  const windows=[]
  for (const start of [0.15,1.5,3.4]) {
    const q=await ok('pr_quality',{file:id+'-duck.mp4',start,end:start+0.5})
    windows.push(q.loudness.integratedLUFS)
  }
  assert.ok(Math.abs(windows[0]-windows[1]-12)<0.5 && Math.abs(windows[0]-windows[2])<0.5)
  report.finishing={spread,delta,windows}
  console.log('Verified stereo volume and Lumetri',report.finishing)
}

try {
  console.log('BEGIN',id,'from',expected)
  const cap = await ok('pr_capabilities')
  assert.ok(cap.connection.online && cap.write && cap.preview && cap.speech.installed)
  assert.equal(cap.connection.panelVersion,'0.5.1')
  await choose({task:'project'})
  studioMedia(file('-speech.mp4'),'0.5')
  exec(['-n','-f','lavfi','-i','testsrc2=size=640x360:rate=25','-f','lavfi','-i','sine=frequency=330:sample_rate=48000',
    '-t','4','-c:v','libx264','-crf','14','-pix_fmt','yuv420p','-ac','2','-c:a','aac',file('-chart.mp4')])
  await commit({file:id+'-work.prproj'},'pr_checkpoint')
  await create('-chart.mp4','Chart')
  await choose({task:'timeline',technique:'frame-assembly'})
  const incompatible = await ok('pr_route',{task:'talking-head',version:1,style:'talking-head',preset:'gold-captions'})
  assert.ok(incompatible.gaps.includes('preset-frame-size'))
  const edits = [{type:'split',at:40},{type:'trim',at:0,head:5,tail:5},{type:'duplicate',start:0,end:10,to:90},
    {type:'move',start:90,end:100,to:30},{type:'ripple-delete',start:40,end:50}]
  const assembled = await commit([{op:'assembly',name:'Assembly '+id.slice(-7),edits}],'pr_plan',p=>{
    assert.equal(p.preview.totalFrames,90)
    assert.deepEqual(p.preview.parts.map(c=>[c.sourceStartFrame,c.sourceEndFrame]),[[5,35],[5,15],[50,100]])
  })
  report.assembly = assembled.edits[0]
  await commit([{op:'save'}])
  await api.client.close()
  api = await start()
  const archive = await ok('pr_job',{jobId:report.jobs.at(-1).jobId})
  assert.ok(archive.archived && archive.phase==='done')
  assert.ok((await ok('pr_verify',{jobId:archive.jobId})).matches)
  assert.equal((await api.call('pr_apply',{planId:archive.jobId,revision:archive.before})).structuredContent.code,'UNKNOWN_JOB')
  report.restart = archive.jobId
  await choose({task:'verify',technique:'timeline-preview'})
  for (const f of [29,30,39,40]) await capture(f/25,'-cut'+f)
  await commit({file:id+'-assembly.mp4',format:'mp4'},'pr_export')
  const src = data(file('-chart.mp4')), out = data(file('-assembly.mp4')), stride = 128*72
  assert.equal(out.length/stride,90)
  assert.equal(src.length/stride,100)
  const errors = []
  for (let n=0;n<90;n++) {
    const from = n<30?n+5:n<40?n-25:n+10
    let error = 0
    for (let i=0;i<stride;i++) error+=Math.abs(src[from*stride+i]-out[n*stride+i])
    errors.push(error/stride)
  }
  report.maxFrameMAE = Math.max(...errors)
  console.log('Assembly max mean luma error',report.maxFrameMAE)
  assert.ok(report.maxFrameMAE<4)
  await checkFinishing(report.assembly.source)

  await create('-speech.mp4','Workshop')
  await commit([{op:'save'}])
  const brief = {task:'talking-head',style:'talking-head',version:1,preset:'gold-captions'}
  const style = await choose(brief)
  assert.deepEqual([...new Set(style.selected.map(x=>x.level))],[0,1,2,3])
  const conflicts = await ok('pr_route',{...brief,preserveTimeline:true})
  assert.ok(conflicts.matched && conflicts.selected.some(x=>x.id==='speech-ripple'))
  await commit({name:'Workshop short '+id.slice(-7),language:'zh'},'pr_speech_cut',p=>{
    assert.ok(p.analysis.cuts.some(c=>c.reason==='repeat') && p.analysis.cuts.some(c=>c.reason==='silence'))
    assert.equal(p.preview.parts.length,2)
    report.cuts=p.analysis.cuts
  })
  const fresh = await read()
  const step = await choose({...brief,technique:'word-highlight'})
  const defaults = step.selected.find(x=>x.level===3).defaults.karaoke
  const speech = await ok('pr_transcribe',{revision:fresh.revision,language:'zh',words:true})
  const plain = s => s.replace(/[\p{P}\s]/gu,'')
  assert.equal(plain(speech.cues.map(c=>c.text).join('')),plain(lines.join('')))
  // The fixture has exactly two reviewed sentences, one per kept take.
  const cuts = fresh.active.tracks.find(t=>t.kind==='video' && t.clips.length).clips
  const cues = lines.map((line,i)=>({text:plain(line),start:cuts[i].start,end:cuts[i].end}))
  const result = await commit([{op:'karaoke',file:id+'.prproj',cues,words:speech.words,...defaults}])
  const track = await ok('pr_caption_track',{track:result.edits[0].track})
  assert.equal(track.cues.length,plain(lines.join('')).length)
  assert.ok(track.cues.some(c=>c.runs?.some(r=>r.fill===defaults.activeColor)))
  assert.deepEqual(track.cues[0].appearance.background,defaults.style.background)
  report.highlight = result.edits[0]
  await commit([{op:'seek',at:2.48},{op:'save'}])
  await capture(2.48,'-caption')
  await choose({task:'export'})
  await commit({file:id+'.mp4',format:'mp4'},'pr_export')
  await choose({task:'verify',technique:'delivery-check'})
  const q = await ok('pr_quality',{file:id+'.mp4'})
  report.quality=q
  assert.equal(q.video.codec_name,'h264')
  assert.equal(q.audio.codec_name,'aac')
  assert.equal(q.video.avg_frame_rate,'25/1')
  assert.ok(Math.abs(q.duration-fresh.active.end)<0.045 && q.loudness.integratedLUFS>-60)
  const rgb = exec(['-ss','2.48','-i',file('.mp4'),'-frames:v','1','-vf','crop=960:112:160:608','-f','rawvideo','-pix_fmt','rgb24','pipe:1'])
  let gold=0
  for (let i=0;i<rgb.length;i+=3) if (rgb[i]>200 && rgb[i+1]>128 && rgb[i+1]<231 && rgb[i+2]<130) gold++
  assert.ok(gold>100,'Missing gold subtitle pixels in the rendered file')
  report.goldPixels=gold
  assert.equal(digest(original),before)
  report.originalUnchanged=true
  fs.writeFileSync(file('.json'),JSON.stringify(report,null,2),{flag:'wx'})
  console.log('PASS',id,q.duration+'s',q.loudness,'gold pixels',gold)
} finally { await api.client.close() }
