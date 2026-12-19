import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { panel } from '../adapters/panel.mjs'
import { workDir } from '../core/installation.mjs'
import { connect } from './client.mjs'
import { studioMedia, lines } from './studio-media.mjs'

const id = 'Pr-Atelier-Sync-' + Date.now()
const local = suffix => path.join(workDir,id+suffix)
const { client, call, ok } = await connect(['--backend','panel','--root',workDir,'--preview','--write'])
const read = () => ok('pr_inspect')
const plain = text => text.replace(/[\p{P}\s]/gu,'')
const effects = (clipId,at=0) => ok('pr_effects',{clipId,at})
let expected = 'Pr-Atelier-Test.prproj'
async function commit(steps, tool='pr_plan', review) {
  const current = await read()
  assert.equal(current.project.name,expected)
  const plan = await ok(tool,{revision:current.revision,...(Array.isArray(steps)?{operations:steps}:steps)})
  if (review) review(plan)
  const result = await ok('pr_apply',{ planId:plan.planId, revision:plan.revision })
  assert.equal((await ok('pr_verify',{jobId:result.jobId})).matches,true)
  console.log('OK',steps[0]?.op || tool,result.after.project)
  return result
}
async function capture(at,suffix) {
  const frame = await call('pr_preview',{ revision:(await read()).revision, at })
  assert.equal(frame.content[1]?.type,'image',frame.content[0].text)
  fs.writeFileSync(local(suffix+'.png'),Buffer.from(frame.content[1].data,'base64'),{flag:'wx'})
}
function decode(at) {
  const rgb = execFileSync('ffmpeg',['-v','error','-ss',String(at),'-i',local('.mp4'),'-frames:v','1',
    '-vf','crop=960:112:160:608','-f','rawvideo','-pix_fmt','rgb24','pipe:1'],{windowsHide:true})
  let gold=0, box=0
  for (let i=0;i<rgb.length;i+=3) {
    if (rgb[i]>200 && rgb[i+1]>128 && rgb[i+1]<231 && rgb[i+2]<130) gold++
    if (Math.abs(rgb[i]-43)<12 && Math.abs(rgb[i+1]-62)<12 && Math.abs(rgb[i+2]-98)<12) box++
  }
  return {at,gold,box}
}

try {
  const { state } = await panel()({action:'inspect'})
  assert.equal(path.relative(workDir,state.project.path),expected,'Open scripts/demo.mjs --open first.')
  assert.equal(state.items.length,7)
  assert.ok((await ok('pr_capabilities')).speech.installed)
  studioMedia(local('-source.mp4'))
  const media = id+'-source.mp4'
  await commit({file:id+'-source.prproj'},'pr_checkpoint')
  expected = id+'-source.prproj'
  await commit([{op:'import',files:[media]}])
  const itemId = (await read()).items.find(i=>i.name===media).id
  await commit([{op:'sequence',name:'Original takes '+id.slice(-6),itemIds:[itemId]}])
  await commit([{op:'save'}])
  let analysis
  const cut = await commit({name:'In sync '+id.slice(-6), language:'zh'},'pr_speech_cut',plan=>{
    analysis = plan.analysis
    console.log(JSON.stringify(analysis))
    assert.ok(analysis.cuts.some(c=>c.reason==='repeat') && analysis.cuts.some(c=>c.reason==='silence'))
    assert.equal(plan.preview.parts.length,2)
    assert.ok(plan.preview.parts[0].start>5 && plan.preview.parts[1].start>10)
  })
  const rough = await read()
  assert.ok(rough.active.end > 7 && rough.active.end < 9)
  const speech = await ok('pr_transcribe',{ revision:rough.revision, language:'zh', words:true })
  console.log('After ASR',JSON.stringify(speech.cues))
  assert.equal(plain(speech.cues.map(c=>c.text).join('')),plain(lines.join('')))
  const clips = rough.active.tracks[0].clips
  const positions = []
  for (const [i,clip] of clips.entries()) {
    const info = await effects(clip.id)
    const component = info.components.find(c=>c.matchName==='AE.ADBE Motion').index
    const stream = { clipId:clip.id,component,effectRevision:info.effectRevision }
    const from = i ? 0.535 : 0.465, to = 1-from
    const until = clip.end-clip.start-0.08
    await commit([{ ...stream,op:'setParam',param:1,value:115 },
      {...stream,op:'keyframes',param:0,mode:'upsert',keys:[{at:0,value:[from,0.5]},{at:until,value:[to,0.5]}]}])
    positions.push({clipId:clip.id,component,param:0})
  }
  await commit([{op:'save'}])
  let savedRevision
  const paths = []
  for (const [i,bind] of positions.entries()) {
    const curve = await ok('pr_curve',bind)
    savedRevision = curve.savedRevision
    const y = i ? 0.56 : 0.44
    paths.push({...bind, effectRevision:curve.effectRevision,from:0,to:curve.keys[1].at,
      controls:curve.keys.map(k=>[k.value[0],y])})
  }
  await commit([{op:'editSaved',file:id+'-path.prproj',savedRevision,paths}])
  expected = id+'-path.prproj'
  const style = {font:'MicrosoftYaHei-Bold',fontSize:56,
    stroke:{enabled:true,color:'#0A1730',width:3},
    background:{enabled:true,color:'#2E4168',opacity:94,padding:16,radius:52},
    shadow:{enabled:true,color:'#050B1B',opacity:76,angle:138,distance:5,size:2,blur:5}}
  const cues = speech.cues.map(c=>({...c,text:c.text.replaceAll(',','，').replace('工作室，','工作室。').replace(/[，。]$/u,'')}))
  const highlights = await commit([{op:'karaoke',file:id+'.prproj',cues,words:speech.words,style,
    maxChars:18,activeColor:'#FFCA4A',baseColor:'#FCFAF4',mode:'progressive'}])
  expected = id+'.prproj'
  await commit([{op:'seek',at:2.48},{op:'save'}])
  const track = await ok('pr_caption_track',{track:highlights.edits[0].track})
  assert.equal(track.cues.length,plain(lines.join('')).length)
  for (const c of track.cues) {
    assert.deepEqual(c.appearance.stroke,style.stroke)
    assert.deepEqual(c.appearance.background,style.background)
    assert.deepEqual(c.appearance.shadow,style.shadow)
    assert.equal(c.style.font,style.font)
  }
  const spatial = []
  for (const [i,bind] of positions.entries()) {
    const {keys} = await ok('pr_curve',bind)
    assert.equal(keys.length,2)
    assert.ok(keys.every(k=>k.spatialInterpolation===5 && k.spatialFlags===0))
    const samples = []
    for (const ratio of [0,0.25,0.5,0.75,1]) {
      const at = keys[1].at * ratio
      const pos = (await effects(bind.clipId,at)).components[bind.component].params[0].value
      samples.push({at,pos})
    }
    const midpoint = samples[2].pos
    assert.ok(Math.abs(midpoint[0]-0.5) < 0.001 && Math.abs(midpoint[1]-(i ? 0.545 : 0.455)) < 0.001,JSON.stringify(samples))
    spatial.push({keys,samples})
  }
  const times = [0.72,2.48,6.28]
  for (const [i,time] of times.entries()) await capture(time,'-frame'+(i+1))
  await commit({file:id+'.mp4',format:'mp4'},'pr_export')
  const video = await ok('pr_media',{file:id+'.mp4'})
  assert.ok(video.streams.some(s=>s.codec_name==='h264') && video.streams.some(s=>s.codec_name==='aac'))
  assert.ok(Math.abs(Number(video.format.duration)-rough.active.end)<0.05)
  const renderedSpeech = await ok('pr_transcribe',{file:id+'.mp4',language:'zh'})
  assert.equal(plain(renderedSpeech.cues.map(c=>c.text).join('')),plain(lines.join('')))
  const colors = times.map(decode)
  assert.ok(colors.every(c=>c.box>3000 && c.gold>100) && colors[1].gold>colors[0].gold*1.5,JSON.stringify(colors))
  const report = { id,version:state.version,lines,analysis,cut:cut.edits,rough:rough.active,speech,
    paths,spatial,style,track,colors,video,renderedSpeech }
  fs.writeFileSync(local('.json'),JSON.stringify(report,null,2),{flag:'wx'})
  console.log('PASS',id,colors)
} finally { await client.close() }
