import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { measurements, quality } from '../core/quality.mjs'
import { createSession } from '../core/session.mjs'
import { workspace } from '../core/workspace.mjs'

const file = '测试 clip.mov'
let ws, session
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
  session = createSession({ backend:'panel', ws, write:false, preview:false,
    host:async () => { throw Error('A file scan must not call Premiere.') } })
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
