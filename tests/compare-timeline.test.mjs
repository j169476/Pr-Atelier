import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { timelineMap } from '../core/timeline-map.mjs'
import { compareTimeline } from '../scripts/compare-timeline.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(),'pr-compare-'))
const local = file => path.join(root,file)
const source = local('原始 素材.mp4'), edited = local('edited.mp4')
const fps = 25
const map = timelineMap(100,{cuts:[20],remove:[{start:0,end:5},{start:35,end:55},{start:95,end:100}]})
const compare = file => compareTimeline(source,local(file),map,fps)
const ffmpeg = (...args) => execFileSync('ffmpeg',['-nostdin','-v','error','-n',...args],
  {cwd:root,windowsHide:true,timeout:30000})
const video = ['-c:v','libx264','-preset','ultrafast','-crf','12','-pix_fmt','yuv420p']
const audio = ['-c:a','aac','-b:a','192k']

// Spans are explicit fixture data, independent of timelineMap's output.
function render(spans,file) {
  const graph = spans.flatMap(([start,end],i) => [
    '[0:v]trim=start_frame='+start+':end_frame='+end+',setpts=PTS-STARTPTS[v'+i+']',
    '[0:a]atrim=start='+start/fps+':end='+end/fps+',asetpts=PTS-STARTPTS[a'+i+']'
  ])
  const labels = kind => spans.map((_,i) => '['+kind+i+']').join('')
  graph.push(labels('v')+'concat=n='+spans.length+':v=1:a=0[v]',labels('a')+'concat=n='+spans.length+':v=0:a=1[a]')
  ffmpeg('-i',source,'-filter_complex',graph.join(';'),'-map','[v]','-map','[a]',...video,...audio,file)
}

before(() => {
  // Two sweeping tones avoid ambiguous offsets from a single periodic signal.
  ffmpeg('-f','lavfi','-i','testsrc2=s=256x144:r=25:d=4',
    '-f','lavfi','-i','aevalsrc=0.23*sin(2*PI*(217*t+119*t*t))+0.15*sin(2*PI*(643*t+97*t*t)):s=48000:d=4',
    ...video,...audio,source)
  render([[5,35],[55,95]],edited)
  ffmpeg('-i',edited,'-vf','negate=enable=eq(n\\,43)',...video,'-c:a','copy','picture.mp4')
  ffmpeg('-i',edited,'-af','adelay=40:all=1,volume=0.5,atrim=duration=2.8','-c:v','copy',...audio,'delay.mp4')
  ffmpeg('-i',edited,'-af','volume=0','-c:v','copy',...audio,'silent.mp4')
  ffmpeg('-i',edited,'-an','-c:v','copy','nosound.mp4')
})
after(() => fs.rmSync(root,{recursive:true,force:true}))

test('correct ripple export agrees across every mapped frame and all audible interiors',() => {
  const report = compare('edited.mp4')
  assert.equal(report.sourceFrames,100)
  assert.equal(report.totalFrames,70)
  assert.equal(report.framesCompared,70)
  assert.ok(report.maxFrameMAE < 2,JSON.stringify(report))
  assert.ok(report.meanFrameMAE <= report.maxFrameMAE)
  const {audio} = report
  assert.equal(audio.segmentsChecked,3)
  assert.equal(audio.skippedSegments,0)
  assert.deepEqual(audio.segments.map(s => [s.sourceStart,s.start,s.frames]),[[5,0,15],[20,15,15],[55,30,40]])
  assert.ok(audio.minCorrelation > 0.98,JSON.stringify(audio))
  assert.ok(audio.maxRelativeRmsError < 0.04,JSON.stringify(audio))
  assert.equal(audio.maxAbsOffsetMs,0)
})

test('one wrong picture is located by output frame despite correct audio',() => {
  const report = compare('picture.mp4')
  assert.equal(report.worstFrame,43)
  assert.ok(report.maxFrameMAE > 40)
  assert.ok(report.meanFrameMAE < 4)
  assert.ok(report.audio.minCorrelation > 0.98)
})

for (const [type,to,spans] of [
  ['move',80,[[0,20],[50,80],[20,50],[80,100]]],
  ['duplicate',35,[[0,35],[20,50],[35,100]]],
  ['overwrite',35,[[0,35],[20,50],[65,100]]]
]) {
  test('picture and sound match an independent '+type+' export',() => {
    const file = local(type+'.mp4')
    render(spans,file)
    const plan = timelineMap(100,{transfer:{type,start:20,end:50,to}})
    const report = compareTimeline(source,file,plan,fps)
    assert.equal(report.framesCompared,type === 'duplicate' ? 130 : 100)
    assert.ok(report.maxFrameMAE < 2,JSON.stringify(report))
    assert.equal(report.audio.segmentsChecked,spans.length)
    assert.ok(report.audio.minCorrelation > 0.98,JSON.stringify(report.audio))
    assert.ok(report.audio.maxRelativeRmsError < 0.04,JSON.stringify(report.audio))
    assert.equal(report.audio.maxAbsOffsetMs,0)
  })
}

test('comparison rejects oversized duplicated outputs and malformed source maps before decoding',() => {
  const duplicate = n => timelineMap(n,{transfer:{type:'duplicate',start:0,end:n,to:n}})
  assert.throws(() => compareTimeline(source,source,duplicate(751),fps),{code:'SIZE'})
  assert.throws(() => compareTimeline(source,source,duplicate(1801),100),{code:'SIZE'})
  const plan = timelineMap(100,{transfer:{type:'move',start:20,end:50,to:80}})
  for (const bad of [{start:-1},{end:101},{at:5},{start:49,end:79}]) {
    const altered = structuredClone(plan)
    Object.assign(altered.keep[1],bad)
    assert.throws(() => compareTimeline(source,source,altered,fps),{code:'RANGE'})
  }
  assert.throws(() => compareTimeline(source,source,{...plan,transfer:undefined},fps),{code:'RANGE'})
})

test('a one-frame audio delay and half gain are detected independently of video',() => {
  const report = compare('delay.mp4')
  assert.ok(report.maxFrameMAE < 2)
  assert.ok(report.audio.minCorrelation < 0.2)
  assert.ok(Math.abs(report.audio.maxRelativeRmsError-0.5) < 0.04,JSON.stringify(report))
  for (const segment of report.audio.segments) {
    assert.ok(Math.abs(segment.offsetMs-40) < 0.1,JSON.stringify(segment))
  }
})

test('muted output is flagged, silence on both sides and tiny spans offer no audio evidence',() => {
  const muted = compare('silent.mp4').audio
  assert.equal(muted.segmentsChecked,3)
  assert.equal(muted.minCorrelation,0)
  assert.equal(muted.maxRelativeRmsError,1)
  assert.equal(muted.maxAbsOffsetMs,null)
  const silent = local('silent.mp4')
  const result = compareTimeline(silent,silent,timelineMap(70,{cuts:[1]}),fps).audio
  assert.equal(result.segmentsChecked,0)
  assert.equal(result.skippedSegments,2)
  assert.equal(result.minCorrelation,null)
  assert.equal(result.maxRelativeRmsError,null)
  assert.deepEqual(result.segments.map(s => s.skipped),['too-short','silent'])
})

test('invalid lengths, rates, incomplete maps and missing audio cannot yield a matching report',() => {
  assert.throws(() => compareTimeline(source,source,timelineMap(3601,{cuts:[1]}),100),{code:'SIZE'})
  assert.throws(() => compareTimeline(source,source,timelineMap(1501,{cuts:[1]}),fps),{code:'SIZE'})
  assert.throws(() => compareTimeline(source,edited,map,0),{code:'TIME'})
  assert.throws(() => compareTimeline(source,edited,map,30),{code:'TIME'})
  assert.throws(() => compareTimeline(source,edited,{...map,keep:map.keep.slice(1)},fps),{code:'RANGE'})
  assert.throws(() => compareTimeline(source,source,map,fps),{code:'TIME'})
  assert.throws(() => compare('nosound.mp4'),{code:'MEDIA'})
})
