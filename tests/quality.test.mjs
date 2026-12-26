import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { measurements, quality } from '../core/quality.mjs'
import { visualEvidence } from '../core/quality-evidence.mjs'
import { createSession } from '../core/session.mjs'
import { workspace } from '../core/workspace.mjs'

const file = '测试 clip.mov'
let ws, session, pixels
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-nostdin','-v','error','-n',...args],
  {cwd:ws.root,windowsHide:true,timeout:30000})
const invoke = async args => (await session.invoke('pr_quality',args)).data
const near = (actual,expected,epsilon) =>
  assert.ok(Math.abs(actual-expected) <= epsilon,'Expected ' + actual + ' near ' + expected)
function interval(report,type,start,end,epsilon = 0.041) {
  const item = report.intervals.find(i => i.type === type && Math.abs(i.start-start) <= epsilon)
  assert.ok(item, 'Missing '+type+' near '+start+' in '+JSON.stringify(report.intervals))
  near(item.end,end,epsilon)
  near(item.duration,end-start,epsilon)
}

before(() => {
  ws = workspace(fs.mkdtempSync(path.join(os.tmpdir(),'pr-quality-')))
  const options = { backend:'panel', ws, write:false,
    host:async () => { throw Error('A file scan must not call Premiere.') } }
  session = createSession({...options, preview:false})
  pixels = createSession({...options, preview:true})
  // A four-second reference. Motion, 20 black frames, 30 blue frames, motion.
  // The 440 Hz tone is exactly zero for one second, independently of video.
  const motion = 'testsrc2=s=160x90:r=25:d=1'
  const tone = 'aevalsrc=if(between(t\\,1.25\\,2.25)\\,0\\,0.125*sin(2*PI*440*t)):s=48000:d=4'
  ffmpeg('-f','lavfi','-i',motion,
    '-f','lavfi','-i','color=black:s=160x90:r=25:d=0.8',
    '-f','lavfi','-i','color=blue:s=160x90:r=25:d=1.2',
    '-f','lavfi','-i',motion,'-f','lavfi','-i',tone,
    '-filter_complex','[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]',
    '-map','[v]','-map','4:a','-c:v','libx264','-crf','12','-pix_fmt','yuv420p','-c:a','pcm_s16le',file)
  ffmpeg('-i',file,'-map','0:v:0','-c','copy','picture.mp4','-map','0:a:0','-c','copy','tone.wav')
  ffmpeg('-f','lavfi','-i','anullsrc=r=48000:cl=mono:d=1.8','-c:a','pcm_s16le','silent.wav')
  // A 1 fps, 16x16 stream exercises the 600 s cap without a large fixture.
  ffmpeg('-f','lavfi','-i','color=blue:s=16x16:r=1:d=601','-c:v','libx264','-preset','ultrafast','long.mp4')
  // Uneven presentation times. Only the last frame loses its one bright pixel.
  ffmpeg('-f','lavfi','-i','color=black:s=320x180:r=25:d=1',
    '-vf',"drawbox=x=121:y=83:w=1:h=1:color=white:t=fill:enable='lt(n,24)',select='eq(n,0)+eq(n,3)+eq(n,8)+eq(n,10)+eq(n,16)+gte(n,23)'",
    '-fps_mode','vfr','-c:v','libx264','-qp','0','dot.mp4')
})
after(() => {
  if (ws) fs.rmSync(ws.root,{recursive:true,force:true})
})

test('FFmpeg reads known black, frozen and quiet sections with independent loudness evidence', async () => {
  const r = await quality(ws,{file})
  assert.equal(r.video.width,160)
  assert.equal(r.audio.sample_rate,'48000')
  assert.equal(r.duration,4)
  interval(r,'black',1,1.8)
  interval(r,'frozen',1.8,3)
  interval(r,'silence',1.25,2.25,0.002)
  assert.equal(r.truncated,false)
  assert.equal(r.count,r.intervals.length)
  assert.equal(r.thresholds.silenceDb,-45)
  assert.ok(Number.isFinite(r.loudness.integratedLUFS))
  assert.ok(Number.isFinite(r.loudness.rangeLU))
  near(r.loudness.truePeakDbTP,-18.1,0.25)
})

test('pr_quality runs without a panel or write access and honors nonzero windows and thresholds', async () => {
  const r = await invoke({file,start:0.6,end:2.6,frozenSeconds:0.4})
  assert.equal(r.status,'ok',JSON.stringify(r))
  assert.equal(r.start,0.6)
  assert.equal(r.end,2.6)
  assert.equal(r.duration,4)
  interval(r,'black',1,1.8)
  interval(r,'frozen',1.8,2.6)
  interval(r,'silence',1.25,2.25,0.002)
  assert.ok(r.intervals.every(i => i.start >= r.start && i.end <= r.end))
  const raised = await invoke({file,blackSeconds:1.2,frozenSeconds:2,silenceSeconds:1.2,silenceDb:-50})
  assert.equal(raised.status,'ok')
  assert.equal(raised.thresholds.silenceDb,-50)
  assert.equal(raised.count,0)
})

test('video-only does not imply silence and audio-only does not imply a black screen', async () => {
  const video = await invoke({file:'picture.mp4'})
  assert.equal(video.status,'ok')
  assert.equal(video.audio,null)
  assert.equal(video.loudness,null)
  assert.ok(!video.intervals.some(i => i.type === 'silence'))
  interval(video,'black',1,1.8)
  const audio = await invoke({file:'tone.wav'})
  assert.equal(audio.status,'ok')
  assert.equal(audio.video,null)
  assert.equal(audio.count,1)
  interval(audio,'silence',1.25,2.25,0.002)
  const silent = await invoke({file:'silent.wav',start:0.3,end:1.5})
  assert.equal(silent.status,'ok')
  interval(silent,'silence',0.3,1.5,0.002)
  assert.equal(silent.loudness.truePeakDbTP,null)
})

test('pr_quality rejects traversal, missing media, unsupported paths, invalid windows and unsafe filter inputs', async () => {
  for (const [args,code] of [
    [{file:'../out.mov'},'PATH'], [{file:path.join(ws.root,file)},'PATH'],
    [{file:'missing.mov'},'PATH'], [{file:'a.prproj'},'MEDIA'],
    [{file,start:-1},'INVALID_ARGUMENT'], [{file,start:2,end:2},'RANGE'],
    [{file,start:2,end:1},'RANGE'], [{file,end:4.5},'RANGE'],
    [{file:'long.mp4'},'RANGE'],
    [{file,blackSeconds:0},'INVALID_ARGUMENT'], [{file,frozenSeconds:61},'INVALID_ARGUMENT'],
    [{file,silenceDb:'-30dB'},'INVALID_ARGUMENT'], [{file,silenceSeconds:-1},'INVALID_ARGUMENT'],
    [{file,extra:'unexpected'},'INVALID_ARGUMENT']
  ]) {
    const r = await invoke(args)
    assert.equal(r.status,'error')
    assert.equal(r.code,code,JSON.stringify({args,r}))
  }
  const tail = await invoke({file:'long.mp4',start:596,end:601})
  assert.equal(tail.status,'ok')
  interval(tail,'frozen',596,601)
})

test('quality parser caps crowded output and bounds open events to the selected window', () => {
  const log = ['untrusted: black_start:0 black_end:1',
    '[Parsed_freezedetect_1 @ 0] lavfi.freezedetect.freeze_start: 0.2',
    '[silencedetect @ 1] silence_start: 1.3',
    '[Parsed_blackdetect_0 @ 2] black_start:-0.05 black_end:0.5 black_duration:0.55'].join('\n')
  const r = measurements(log,12,14,false)
  assert.equal(r.count,3)
  interval(r,'black',12,12.5)
  interval(r,'frozen',12.2,14)
  interval(r,'silence',13.3,14)
  const crowded = measurements('[blackdetect @ 0] black_start:0 black_end:1 black_duration:1\n'.repeat(501),0,2,false)
  assert.equal(crowded.count,501)
  assert.equal(crowded.truncated,true)
  assert.equal(crowded.intervals.length,500)
})

test('opt-in evidence keeps a one-pixel highlight, uses VFR timestamps and includes the final black frame', async () => {
  const {data:r,image} = await pixels.invoke('pr_quality',{file:'dot.mp4',evidence:{highlightThreshold:200}})
  assert.equal(r.status,'ok')
  assert.equal(r.evidence.warning,undefined)
  const { rows,sheet } = r.evidence
  assert.equal(rows.length,1)
  assert.equal(r.intervals[rows[0].intervalIndex].type,'black')
  const samples = rows[0].samples
  assert.deepEqual(samples.map(s=>s.at),[0,0.4,0.96])
  assert.deepEqual(samples.map(s=>s.maxLuma),[255,255,0])
  assert.deepEqual(samples.map(s=>s.highlightPixels),[1,1,0])
  assert.deepEqual(samples[1].highlightBox,{x:121,y:83,width:1,height:1})
  assert.equal(samples[2].highlightBox,null)
  assert.deepEqual(sheet.columns,['first','middle','last'])
  assert.ok(image.length < 800000 && !('image' in r))
  assert.equal(image.toString('hex',0,8),'89504e470d0a1a0a')
  assert.equal(image.readUInt32BE(16),sheet.width)
  assert.equal(image.readUInt32BE(20),sheet.height)
  const rgb = execFileSync('ffmpeg',['-v','error','-i','pipe:0','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],
    {input:image,windowsHide:true,timeout:5000})
  const x = Math.floor(121*sheet.cellWidth/320), y = Math.floor(83*sheet.cellHeight/180)
  assert.deepEqual([0,1,2].map(col=>rgb[(y*sheet.width+x+col*(sheet.cellWidth+sheet.gap))*3]),[255,255,0])
})

test('evidence pages skip silence, identify absolute file frames and preserve all raw measurements', async () => {
  const scan = {file,start:0.6,end:3.2}
  const raw = await invoke(scan)
  assert.equal(raw.evidence,undefined)
  const page = offset=>pixels.invoke('pr_quality',{...scan,evidence:{offset,limit:1}})
  const {data:r} = await page(0)
  assert.deepEqual(r.intervals,raw.intervals)
  assert.deepEqual(r.loudness,raw.loudness)
  assert.equal(r.evidence.visualCount,2)
  assert.equal(r.evidence.nextOffset,1)
  assert.deepEqual(r.evidence.rows[0].samples.map(s=>s.at),[1,1.4,1.76])
  assert.ok(r.evidence.rows[0].samples.every(s=>s.maxLuma===0 && s.highlightBox===null))
  const {data:next} = await page(1)
  const [{intervalIndex,samples}] = next.evidence.rows
  assert.equal(next.intervals[intervalIndex].type,'frozen')
  assert.equal(next.evidence.nextOffset,null)
  assert.deepEqual(samples.map(s=>s.at),[1.8,2.4,2.96])
  assert.ok(samples.every(s=>s.maxLuma>0 && s.maxLuma<64 && s.highlightBox===null))
  const empty = await page(2)
  assert.equal(empty.image,undefined)
  assert.deepEqual(empty.data.evidence.rows,[])
  const audio = await pixels.invoke('pr_quality',{file:'tone.wav',evidence:{}})
  assert.equal(audio.image,undefined)
  assert.deepEqual(audio.data.evidence.rows,[])
  assert.ok(Number.isFinite(audio.data.loudness.truePeakDbTP))
})

test('intent ranges identify full and partial coverage without deleting, reclassifying or masking detections', async () => {
  const intentRanges = [
    {start:1,end:1.8,label:'Opening pause',type:'black'},
    {start:1.5,end:1.8,label:'Partial overlap'},
    {start:0,end:1,label:'Touching only'},
    {start:0,end:4,label:'Quiet by design',type:'silence'}
  ]
  const raw = await invoke({file})
  const r = await invoke({file,intentRanges})
  assert.equal(r.status,'ok')
  assert.deepEqual(r.intervals,raw.intervals)
  assert.deepEqual(r.loudness,raw.loudness)
  assert.equal(r.count,raw.count)
  assert.deepEqual(r.intentRanges,intentRanges)
  assert.deepEqual(r.intentMatches,[
    {intervalIndex:r.intervals.findIndex(i=>i.type==='black'),full:[0],partial:[1]},
    {intervalIndex:r.intervals.findIndex(i=>i.type==='silence'),full:[3],partial:[1]}
  ])
})

test('quality evidence requires preview permission and intent and page inputs are bounded', async () => {
  const denied = await session.invoke('pr_quality',{file,evidence:{}})
  assert.equal(denied.data.code,'INVALID_ARGUMENT')
  assert.equal(denied.image,undefined)
  const r = {start:0,end:1,label:'hold'}
  for (const args of [
    {intentRanges:Array(17).fill(r)}, {intentRanges:[{...r,label:' '}]},
    {intentRanges:[{...r,label:'x'.repeat(81)}]}, {intentRanges:[{...r,type:'audio'}]},
    {evidence:{offset:500}}, {evidence:{limit:0}}, {evidence:{limit:5}},
    {evidence:{highlightThreshold:0}}, {evidence:{highlightThreshold:256}}, {evidence:{at:0.5}}
  ]) {
    const {data} = await pixels.invoke('pr_quality',{file,...args})
    assert.equal(data.code,'INVALID_ARGUMENT',JSON.stringify({args,data}))
  }
  for (const [source,range] of [[file,{...r,start:1}],[file,{...r,end:5}],['long.mp4',{...r,end:601}]]) {
    const data = await invoke({file:source,end:1,intentRanges:[range]})
    assert.equal(data.code,'RANGE')
  }
})

test('unsupported frame sizes, missing timestamps and cancellation never manufacture evidence', async () => {
  const events = [{type:'black',start:0,end:1,duration:1}]
  const sample = (width,clock,signal) => visualEvidence('unused',{width,height:2160},events,0,1,clock,{},signal)
  const wide = await sample(4097,'')
  assert.equal(wide.image,undefined)
  assert.match(wide.evidence.warning,/source pixels/)
  const missing = await sample(3840,'')
  assert.deepEqual(missing.evidence.rows,[])
  assert.match(missing.evidence.warning,/timestamps/)
  await assert.rejects(sample(3840,'frame:0 pts:0 pts_time:0\nlavfi.black_end=-\n',AbortSignal.abort()),
    {name:'AbortError'})
})
