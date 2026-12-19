import assert from 'node:assert/strict'
import test from 'node:test'
import { readCaption,editText } from '../core/formatted-text.mjs'
import { spatialShape } from '../core/saved-project.mjs'
import { karaoke } from '../core/karaoke.mjs'
import { speechCleanup } from '../core/speech-cuts.mjs'
import { cutSegments } from '../core/sequences.mjs'
import { contracts } from '../core/contracts.mjs'

const native = Buffer.from('5AEAAAAAAABEMyIRDAAAAAAABgAKAAQABgAAAGQAAAAAAF4ATAAUABAAAAAAAEgARAAAAAAAAAAAAEAAPwA4AAAANAAwACwAKAAAACQAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGAAAAAAAAAAAAAAADwAAAAgAAAAAAB8ABwBeAAAAAAAAAUQAAAAAAAABgAAAAJAAAAA8AAAAAAAAAAAAIEEAAAAAWAAAAAAAQEEAAMBAAABAQAAAyEIAAAABSAAAAAIAAAACAAAA5P7//+j+//8BAAAADAAAAAAABgAIAAQABgAAAAQAAAANAAAAQW5pbWF0aW9uVHlwZQAAACr///8AAAAAMv///wAAAAABAAAABAAAAAcAAABBcmlhbE1UAAEAAAAMAAAACAAMAAQACAAIAAAACAAAAHAAAAAwAAAA6auY5pav5qih57OK6YCQ5riQ5raI6YCA77yM55S76Z2i57yT57yT5o6o6L+R44CCAAA2ABwAAAAYAAAAAAAUAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAAAAgABAA2AAAAAgAAABQAAAAYAAAAAAAAACAAAAAAAEBC4P///wQABgAEAAAAAAAKAAgABQAGAAcACgAAAAAAAAAEAAQABAAAAA==','base64')
const appearance = {
  stroke:{enabled:true,color:'#002E5F',width:3.5},
  background:{enabled:true,color:'#AEC0BF',opacity:75,padding:19,radius:44},
  shadow:{enabled:true,color:'#000000',opacity:89,angle:110,distance:7,size:4,blur:10}
}
test('Pr native drawing properties, color runs and UTF-8 round trip in the same text block',()=>{
  const text = '一句歌词'
  const runs = [{text:'一',fill:'#FFE02E'},{text:'句歌词',fill:'#EABBDE'}]
  const bytes = editText(native,{text,runs,style:{font:'MicrosoftYaHei-Bold',fontSize:54,...appearance}})
  const result = readCaption(bytes)
  assert.deepEqual(result.runs,runs)
  assert.deepEqual(result.appearance,appearance)
  assert.equal(result.style.font,'MicrosoftYaHei-Bold')
  const changed = readCaption(editText(bytes,{style:{background:{enabled:false},shadow:{blur:2}}}))
  assert.equal(changed.appearance.background.enabled,false)
  assert.equal(changed.appearance.shadow.blur,2)
  assert.deepEqual(changed.runs,runs)
  assert.throws(()=>editText(native,{text:'不同',runs}),{code:'TEXT_FORMAT'})
})

test('spatial controls become relative tangents without changing time handles',()=>{
  const rows = ['0,0.4:0.5,0,0,0,0.16,0,0.16,5,4,0.1,0,0,0','20,0.6:0.5,0,0,0,0.16,0,0.16,5,4,0,0,0,0.2'].map(x=>x.split(','))
  const prior = rows.map(r=>r.slice(0,8))
  spatialShape(rows,0,[[0.4,0.38],[0.6,0.38]])
  assert.deepEqual(rows.map(r=>r.slice(0,8)),prior)
  assert.deepEqual(rows[0].slice(8),['5','0','0.1','0','0','-0.12'])
  assert.deepEqual(rows[1].slice(8),['5','0','0','-0.12','0','0.2'])
  rows[0][2]='4'
  assert.throws(()=>spatialShape(rows,0,[[0,1],[1,1]]),{code:'CURVE'})
})

test('word-timed pages prefer punctuation, restart the active range and retain absolute onsets',()=>{
  const input = {mode:'progressive',cues:[{start:0,end:4,text:'字幕练习，跟着读。'}],
    words:[{text:'字幕练习，',start:0,end:1.8},{text:'跟着读。',start:2.4,end:4}]}
  const flat = karaoke(input,0.04)
  const cut = karaoke({...input,maxChars:5},0.04)
  assert.deepEqual(cut.map(c=>c.start),flat.map(c=>c.start))
  assert.equal(cut[3].text,'字幕练习，')
  assert.equal(cut[4].text,'跟着读。')
  assert.equal(cut[4].runs[0].text,'跟')
  assert.equal(cut[4].start,2.4)
})

test('corrections need a retake signal and a matching restart, with a separate opt-out',()=>{
  const words = [{start:0.2,end:3.52,text:'今天学习英文字幕。'},{start:4.2,end:6,text:'说错了，重来，'},
    {start:8.1,end:11.1,text:'今天学习中文字幕。'}]
  const quiet = [{start:0,end:0.4},{start:3.52,end:4.2},{start:6.06,end:8.1}]
  const report = speechCleanup(words,quiet,12)
  assert.deepEqual(report.keep,[{start:7.98,end:12}])
  assert.equal(report.cuts.filter(c=>c.reason==='correction').length,1)
  assert.ok(speechCleanup(words,quiet,12,{corrections:false}).cuts.every(c=>c.reason!=='correction'))
  words[2].text='我再想一想。'
  assert.ok(speechCleanup(words,quiet,12).cuts.every(c=>c.reason!=='correction'))
})

function input() {
  const clips = [0,1].map(i=>({itemId:String(i),start:i*4,end:i*4+4,sourceIn:2,sourceOut:6,speed:1}))
  return {sequences:[],items:[0,1].map(i=>({id:String(i),kind:'media'})),
    active:{ticksPerFrame:10160640000,tracks:['audio','video'].map(kind=>({kind,clips:structuredClone(clips),transitions:[]}))}}
}
test('rough cut intersects kept windows with source In points and rejects unsafe timelines',()=>{
  const op = {name:'out',keep:[{start:3.173,end:5.01}]}
  const parts = cutSegments(input(),op)
  assert.equal(parts.length,2)
  assert.ok(Math.abs(parts[0].start-5.16)<1e-6)
  assert.equal(parts[1].start,2)
  assert.equal(parts[1].end,3)
  for (const patch of [{start:0.3},{speed:2},{reversed:true},{disabled:true},{itemId:'offline'}]) {
    const s=input()
    Object.assign(s.active.tracks[0].clips[0],patch)
    assert.throws(()=>cutSegments(s,op))
  }
  assert.throws(()=>cutSegments(input(),{...op,keep:[...op.keep,...op.keep]}),{code:'RANGE'})
})

test('new edits require the correct backend and forbid malformed controls and appearance',()=>{
  const revision='1'.repeat(64)
  const real=contracts({write:true,backend:'panel',preview:true})
  const mock=contracts({write:true,backend:'mock'})
  const check = (c,op) => c.validate('pr_plan',{revision,operations:[op]})
  const op = {op:'editSaved',file:'new.prproj',savedRevision:revision,
    captions:[{index:0,track:0,style:appearance}],paths:[{clipId:'x',param:0,component:1,from:0,to:3,
      effectRevision:revision,controls:[[0,0.5],[0.6,1]]}]}
  check(real,op)
  assert.throws(()=>check(mock,op))
  assert.throws(()=>check(real,{...op,paths:[{...op.paths[0],controls:[[0],[]]}]}))
  assert.throws(()=>check(real,{...op,captions:[{index:0,track:0,style:{shadow:{opacity:110}}}]}))
  assert.throws(()=>contracts({backend:'panel',write:true}).validate('pr_speech_cut',{name:'out',revision}))
  assert.throws(()=>check(mock,{op:'speechCut',name:'out',keep:[{start:0,end:1}]}))
  assert.throws(()=>check(mock,{op:'karaoke',file:'out.prproj',cues:[{start:0,end:1,text:'a'}]}))
})
