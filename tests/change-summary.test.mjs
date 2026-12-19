import test from 'node:test'
import assert from 'node:assert/strict'
import { mock } from '../adapters/mock.mjs'
import { changes } from '../core/change-summary.mjs'

const secret = 'PRIVATE_字幕标题'
const safe = value => {
  const text = JSON.stringify(value)
  assert.ok(!text.includes(secret))
  assert.ok(Buffer.byteLength(text) <= 4096)
  assert.deepEqual(JSON.parse(text),value)
}
const clip = (id,start,end) => ({id,name:secret,start,end,disabled:false,sourceIn:0,sourceOut:end-start})
const state = () => ({
  project:{id:'p',path:'C:/'+secret+'.prproj',name:secret},sequences:[{id:'s',name:secret}],items:[{name:secret}],
  active:{id:'s',name:secret,end:8,markers:[{at:0,name:secret,comments:secret}],tracks:[
    {kind:'video',index:0,name:secret,clips:[clip('v1',0,4),clip('v2',4,8)]},
    {kind:'audio',index:0,name:secret,clips:[clip('a1',0,8)]}
  ]}
})

test('mock panel result reports observed trims, renames, mute, markers and playhead in sequence seconds',async () => {
  const host = mock()
  const {state:before,revision} = await host({action:'inspect'})
  const clipId = before.active.tracks[0].clips[0].id
  const operations = [
    {op:'trimEnd',clipId,end:3},{op:'renameClip',clipId,name:secret},{op:'enableClip',clipId,enabled:false},
    {op:'mute',kind:'audio',track:0,muted:true},{op:'marker',at:1,name:secret,comments:secret},
    {op:'range',start:0.5,end:3},{op:'seek',at:2}
  ]
  const {state:after} = await host({action:'execute',operations,revision})
  const s = changes(before,after,operations)
  assert.equal(s.projectChanged,false)
  assert.equal(s.sequenceChanged,false)
  assert.deepEqual(s.markers,{before:0,after:1})
  assert.deepEqual(s.playhead,{before:0,after:2})
  assert.deepEqual(s.inPoint,{before:null,after:0.5})
  assert.deepEqual(s.outPoint,{before:null,after:3})
  assert.deepEqual(s.mute,{count:1,details:[{kind:'audio',track:0,before:false,after:true}]})
  assert.equal(s.clips.changed,1)
  assert.deepEqual(s.clips.details,[{id:clipId,change:'changed',fields:['end','sourceOut','disabled','name'],
    before:{kind:'video',track:0,start:0,end:4,sourceOut:4},after:{kind:'video',track:0,start:0,end:3,sourceOut:3}}])
  safe(s)
})

test('clip identity survives a track move and a sibling project with the same sequence ID',() => {
  const before = state(), after = state()
  after.project.path += '.copy'
  after.active.end = 9
  after.items.push({name:secret})
  after.active.tracks[0].clips = [clip('v3',5,9)]
  after.active.tracks.push({kind:'video',index:1,clips:[clip('v2',1,5)]})
  const original = structuredClone([before,after])
  const result = changes(before,after,[{op:'timelineEdit',file:secret}])
  assert.equal(result.projectChanged,true)
  assert.equal(result.sequenceChanged,false)
  assert.deepEqual(result.items,{before:1,after:2})
  assert.deepEqual(result.duration,{before:8,after:9})
  assert.deepEqual(result.clips,{before:3,after:3,compared:true,added:1,removed:1,changed:1,details:[
    {id:'v1',change:'removed',before:{kind:'video',track:0,start:0,end:4}},
    {id:'v2',change:'changed',fields:['start','end','track'],before:{kind:'video',track:0,start:4,end:8},
      after:{kind:'video',track:1,start:1,end:5}},
    {id:'v3',change:'added',after:{kind:'video',track:0,start:5,end:9}}
  ]})
  assert.deepEqual([before,after],original)
  safe(result)
})

test('activating another sequence and a foreign timeline do not imply clip deletion',() => {
  const before = state(), after = state()
  after.sequences.push({id:'s2'})
  after.active.id = 's2'
  after.active.tracks = []
  const switched = changes(before,after,[{op:'openSequence',sequenceId:'s2'}])
  assert.equal(switched.sequenceChanged,true)
  assert.deepEqual(switched.clips,{before:3,after:0,compared:false})
  after.sequences = []
  const other = changes(before,after,[])
  assert.deepEqual(other.duration,{before:8,after:null})
  assert.deepEqual(other.markers,{before:1,after:null})
  assert.equal(other.clips.compared,false)
  const empty = {active:null,project:null,sequences:[],items:[]}
  assert.equal(changes(empty,before,[]).projectChanged,true)
  safe(other)
})

test('only confirmed effect streams and transitions are summarized, with names and payloads excluded',() => {
  const operations = [
    {op:'keyframes',component:1,param:1,clipId:'v1',keys:[{at:0,value:123}]},
    {op:'setParam',component:2,param:0,clipId:'v1',value:[0.4,0.5]},
    {op:'save'}
  ]
  const edits = [
    {op:'setParam',component:2,param:0,value:[0.4,0.5],keyCount:0,name:secret},
    {op:'keyframes',component:1,param:1,value:secret,keyCount:5,name:secret}
  ]
  const before = state()
  const result = changes(before,before,operations,edits)
  assert.deepEqual(result.effects,{count:2,details:[
    {op:'setParam',clipId:'v1',component:2,param:0,keyCount:0,value:[0.4,0.5]},
    {op:'keyframes',clipId:'v1',component:1,param:1,keyCount:5}
  ]})
  assert.equal(changes(before,before,operations).effects,undefined)
  const t = changes(before,before,[],[{op:'transition',clipId:'v2',start:3.5,end:4.5,name:secret}])
  assert.deepEqual(t.transition,{clipId:'v2',start:3.5,end:4.5})
  const fx = changes(before,before,[],[{op:'addEffect',clipId:'v2',component:3,name:secret,matchName:secret}])
  assert.deepEqual(fx.effects.details,[{op:'addEffect',clipId:'v2',component:3}])
  safe([result,t,fx])
})

test('saved caption, path and curve changes retain verified indices and timing only',() => {
  const s = state()
  const stream = {clipId:'v2',component:0,from:0.5,to:2,controls:[0.2,0.4,0.6,0.8],effectRevision:secret}
  const cue = {track:0,index:4,start:1.4,end:2.2}
  const edit = {op:'editSaved',file:secret,captions:[{...cue,style:{font:secret},text:secret,runs:[{text:secret}]}],
    curves:[{...stream,param:1}],paths:[{...stream,param:0}]}
  const result = changes(s,s,[edit],[edit])
  assert.deepEqual(result.captions,{op:'editSaved',edited:1,details:[cue]})
  assert.deepEqual(result.effects.details,[
    {op:'curve',clipId:'v2',component:0,param:1,from:0.5,to:2},
    {op:'path',clipId:'v2',component:0,param:0,from:0.5,to:2}
  ])
  safe(result)
})

test('SRT input counts, native highlight counts and timeline track counts remain distinct',() => {
  const s = state()
  const receipt = edit => changes(s,s,[{op:edit.op,words:[{text:secret}],file:secret}],[{...edit,name:secret}])
  const captions = receipt({op:'captions',count:12,offset:0.3,file:secret})
  const highlights = receipt({op:'karaoke',count:36,track:0,uid:secret})
  const timeline = receipt({op:'timelineEdit',linksBefore:2,linksAfter:4,tracks:[
    {kind:'video',index:0,before:2,after:4},{kind:'caption',index:1,before:30,after:25}
  ]})
  assert.deepEqual(captions.captions,{op:'captions',inputCount:12,offset:0.3})
  assert.deepEqual(highlights.captions,{op:'karaoke',track:0,count:36})
  assert.deepEqual(timeline.captions,{op:'timelineEdit',details:[{track:1,before:30,after:25}]})
  assert.deepEqual(timeline.links,{before:2,after:4})
  safe([captions,highlights,timeline])
})

test('large receipts preserve counts, bound each list and fit in 4096 bytes even with long IDs',() => {
  const a = state(), b = state()
  const rows = Array.from({length:500},(_,i) => clip(String(i).padStart(64,'a'),i,i+1))
  a.active.tracks[0].clips = rows
  b.active.tracks[0].clips = rows.map(c => ({...c,start:c.start+0.1,sourceIn:0.1234567890123456}))
  const edits = [{op:'editSaved',
    captions:rows.map((c,i) => ({track:1,index:i,start:c.start,end:c.end,text:secret})),
    curves:rows.map(c => ({clipId:c.id,component:0,param:2,from:c.start,to:c.end}))}]
  const result = changes(a,b,[],edits)
  assert.equal(result.clips.changed,500)
  assert.equal(result.effects.count,500)
  assert.equal(result.captions.edited,500)
  for (const section of [result.clips,result.effects,result.captions]) {
    assert.ok(section.details.length <= 6)
    assert.equal(section.truncated,true)
  }
  safe(result)
})

test('missing, ambiguous or unexpected data cannot break completion or leak private values',() => {
  const a = state(), b = state()
  a.active.tracks[0].clips[1].id = 'v1'
  assert.equal(changes(a,b,[]).clips.compared,false)
  const unsafe = changes(b,b,null,[{op:'setParam',clipId:'C:/'+secret,value:secret,param:1n,component:NaN}])
  assert.equal(unsafe.effects.details[0].clipId,null)
  safe(unsafe)
  assert.deepEqual(changes(null,b),{available:false})
  const hostile = {get active() { throw Error(secret) }}
  assert.deepEqual(changes(hostile,b,[]),{available:false})
  safe(changes({}, {}, null, null))
})
