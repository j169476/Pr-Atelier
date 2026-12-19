import test from 'node:test'
import assert from 'node:assert/strict'
import { timelineMap, mapSpan, mapCaption, speechRanges } from '../core/timeline-map.mjs'

const span = (start,end) => ({start,end})
const indices = n => Array.from({length:n},(_,i) => i)

test('absolute cuts and adjoining removals produce a contiguous source-to-output map without mutating input',() => {
  const op = {cuts:[18,6,7],remove:[span(13,15),span(0,3),span(10,13),span(21,24)]}
  const original = structuredClone(op)
  assert.deepEqual(timelineMap(24,op),{
    sourceFrames:24,totalFrames:13,removedFrames:11,
    cuts:[6,7,18],remove:[span(0,3),span(10,15),span(21,24)],
    keep:[{start:3,end:6,at:0},{start:6,end:7,at:3},{start:7,end:10,at:4},
      {start:15,end:18,at:7},{start:18,end:21,at:10}]
  })
  assert.deepEqual(op,original)
})

test('span intersections retain media offsets, partial edges and splits, captions remain continuous',() => {
  const map = timelineMap(30,{cuts:[6,17],remove:[span(0,2),span(8,14),span(23,30)]})
  assert.deepEqual(mapSpan(map,4,19),[
    {from:4,to:6,start:2,end:4},{from:6,to:8,start:4,end:6},
    {from:14,to:17,start:6,end:9},{from:17,to:19,start:9,end:11}
  ])
  assert.deepEqual(mapCaption(map,4,19),span(2,11))
  assert.deepEqual(mapCaption(map,0,30),span(0,15))
  assert.deepEqual(mapCaption(map,9,15),span(6,7))
  assert.deepEqual(mapCaption(map,7,14),span(5,6))
  for (const {start,end} of map.remove) {
    assert.deepEqual(mapSpan(map,start,end),[])
    assert.equal(mapCaption(map,start,end),null)
  }
})

test('independent cuts keep duration and do not split cues or create empty fragments',() => {
  const map = timelineMap(5,{cuts:[4,1,3]})
  assert.equal(map.totalFrames,5)
  assert.equal(map.removedFrames,0)
  assert.deepEqual(mapSpan(map,1,3),[{from:1,to:3,start:1,end:3}])
  assert.deepEqual(mapCaption(map,0,5),span(0,5))
  assert.deepEqual(timelineMap(5,{remove:[span(0,4)]}).keep,[{start:4,end:5,at:0}])
})

test('moves interpret the destination as an original boundary and return spans in output order',() => {
  const transfer = {type:'move',start:2,end:5,to:9}
  const map = timelineMap(10,{transfer})
  assert.deepEqual(map,{sourceFrames:10,totalFrames:10,removedFrames:0,transfer,cuts:[],remove:[],
    keep:[{start:0,end:2,at:0},{start:5,end:9,at:2},{start:2,end:5,at:6},{start:9,end:10,at:9}]})
  assert.deepEqual(mapSpan(map,1,4),[
    {from:1,to:2,start:1,end:2},{from:2,to:4,start:6,end:8}
  ])
  const left = timelineMap(10,{transfer:{type:'move',start:5,end:9,to:0}})
  assert.deepEqual(mapSpan(left,2,7),[
    {from:5,to:7,start:0,end:2},{from:2,to:5,start:6,end:9}
  ])
  assert.throws(() => mapCaption(map,1,4),{code:'CONFLICT'})
})

test('duplicate into the selection and overlapping overwrite both read the original frames',() => {
  const selection = {start:2,end:6,to:4}
  const duplicate = timelineMap(10,{transfer:{type:'duplicate',...selection}})
  assert.equal(duplicate.totalFrames,14)
  assert.deepEqual(mapSpan(duplicate,3,5),[
    {from:3,to:4,start:3,end:4},{from:3,to:5,start:5,end:7},{from:4,to:5,start:8,end:9}
  ])
  const overwrite = timelineMap(10,{transfer:{type:'overwrite',...selection}})
  assert.equal(overwrite.totalFrames,10)
  assert.deepEqual(mapSpan(overwrite,2,6),[
    {from:2,to:4,start:2,end:4},{from:2,to:6,start:4,end:8}
  ])
  assert.deepEqual(mapSpan(overwrite,6,8),[])
})

test('all legal small transfers and clip intersections match direct array splicing',() => {
  const n = 6
  for (const type of ['move','duplicate','overwrite']) {
    for (let start = 0; start < n; start++) for (let end = start+1; end <= n; end++) {
      for (let to = 0; to <= n; to++) {
        const length = end-start
        if (type === 'move' && start <= to && to <= end) continue
        if (type === 'overwrite' && (to === start || to+length > n)) continue
        const transfer = Object.freeze({type,start,end,to})
        const map = timelineMap(n,{transfer})
        const expected = indices(n), copy = expected.slice(start,end)
        if (type === 'move') expected.splice(start,length)
        expected.splice(type === 'move' && to > end ? to-length : to,type === 'overwrite' ? length : 0,...copy)
        assert.equal(map.removedFrames,0)
        assert.equal(map.totalFrames,expected.length)
        assert.ok(map.keep.every(p => p.start < p.end))
        assert.deepEqual(map.keep.flatMap(p => indices(n).slice(p.start,p.end)),expected)
        for (let a = 0; a < n; a++) for (let b = a+1; b <= n; b++) {
          const parts = mapSpan(map,a,b)
          const matches = expected.flatMap((frame,i) => frame >= a && frame < b ? [[frame,i]] : [])
          assert.deepEqual(parts.flatMap(p => indices(p.to-p.from).map(i => [p.from+i,p.start+i])),matches)
          assert.ok(parts.every(p => p.end-p.start === p.to-p.from))
        }
      }
    }
  }
})

test('transfers reject incompatible operations, self-moves, invalid destinations and overflow',() => {
  const transfer = {type:'move',start:3,end:7,to:9}
  for (const extra of [{cuts:[]},{remove:[]},{cuts:[1]},{remove:[span(2,4)]}]) {
    assert.throws(() => timelineMap(10,{transfer,...extra}),{code:'CONFLICT'})
  }
  for (const bad of [null,[],{},'move',{...transfer,type:'paste'}]) {
    assert.throws(() => timelineMap(10,{transfer:bad}),{code:'INVALID_ARGUMENT'})
  }
  for (const to of [3,4,7]) assert.throws(() => timelineMap(10,{transfer:{...transfer,to}}),{code:'CONFLICT'})
  assert.throws(() => timelineMap(10,{transfer:{...transfer,type:'overwrite',to:3}}),{code:'CONFLICT'})
  for (const bad of [{start:-1},{start:7},{start:8},{end:11},{end:6.1},{to:-1},{to:11},{to:3.5},{to:'0'},
    {type:'duplicate',to:11},{type:'overwrite',to:7}]) {
    assert.throws(() => timelineMap(10,{transfer:{...transfer,...bad}}),{code:'RANGE'})
  }
  assert.throws(() => timelineMap(Number.MAX_SAFE_INTEGER,{transfer:{...transfer,type:'duplicate'}}),{code:'SIZE'})
})

test('every clip and caption span matches a frame-by-frame oracle for short sequences',() => {
  const n = 7
  for (let mask = 1; mask < 2 ** n; mask++) {
    const source = indices(n)
    const kept = source.filter(i => mask & (1 << i))
    const cuts = kept.filter(i => kept.includes(i-1) && i%2)
    const remove = source.filter(i => !kept.includes(i)).map(i => span(i,i+1))
    const map = timelineMap(n,{cuts,remove})
    assert.equal(map.totalFrames,kept.length)
    for (let start = 0; start < n; start++) {
      for (let end = start+1; end <= n; end++) {
        const expected = kept.filter(i => i >= start && i < end)
        const parts = mapSpan(map,start,end)
        assert.deepEqual(parts.flatMap(p => indices(p.to-p.from).map(i => p.from+i)),expected)
        assert.deepEqual(parts.flatMap(p => kept.slice(p.start,p.end)),expected)
        assert.deepEqual(mapCaption(map,start,end),expected.length
          ? span(kept.indexOf(expected[0]),kept.indexOf(expected.at(-1))+1) : null)
      }
    }
  }
})

test('invalid source lengths, ranges, boundary cuts and conflicting edits fail explicitly',() => {
  for (const n of [0,-1,1.1,'7',NaN,Infinity,Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(() => timelineMap(n,{cuts:[1]}),{code:'RANGE'})
  }
  for (const op of [undefined,null,[],{remove:false},{cuts:null}]) {
    assert.throws(() => timelineMap(10,op),{code:'INVALID_ARGUMENT'})
  }
  for (const op of [{},{cuts:[],remove:[]},{remove:[span(1,10),span(0,1)]}]) {
    assert.throws(() => timelineMap(10,op),{code:'EMPTY'})
  }
  for (const point of [0,-1,10,11,1.2,'3',NaN,null]) {
    assert.throws(() => timelineMap(10,{cuts:[point]}),{code:'RANGE'})
  }
  const map = timelineMap(10,{cuts:[1]})
  for (const bad of [null,{},span(-1,3),span(1,1),span(3,2),span(0,11),span(0,1.5),span('1',2)]) {
    assert.throws(() => timelineMap(10,{remove:[bad]}),{code:'RANGE'})
    for (const fn of [mapSpan,mapCaption]) {
      assert.throws(() => fn(map,bad?.start,bad?.end),{code:'RANGE'})
    }
  }
  for (const op of [{cuts:[4,4]},{remove:[span(4,7),span(1,5)]},{remove:[span(2,7),span(3,4)]},
    ...[2,3,4].map(i => ({cuts:[i],remove:[span(2,4)]}))]) {
    assert.throws(() => timelineMap(10,op),{code:'CONFLICT'})
  }
})

test('limits apply independently to cuts and removals',() => {
  const cuts = indices(100).map(i => 3*i+1)
  const remove = indices(100).map(i => span(3*i+2,3*i+3))
  assert.equal(timelineMap(301,{cuts,remove}).keep.length,201)
  assert.throws(() => timelineMap(310,{cuts:[...cuts,305]}),{code:'SIZE'})
  assert.throws(() => timelineMap(310,{remove:[...remove,span(305,306)]}),{code:'SIZE'})
})

test('speech candidates merge before inward rounding, drop subframe slivers and clamp to sequence end',() => {
  const cuts = [{start:0.21,end:0.31,reason:'silence'},span(0.205,0.21),span(0.041,0.205),
    span(0.05,0.1),span(0.30,0.321),span(0.351,0.36),span(0.4,0.8),span(1,1.5)]
  const original = structuredClone(cuts)
  const remove = speechRanges(cuts,0.04,12)
  assert.deepEqual(remove,[span(2,8),span(10,12)])
  assert.deepEqual(timelineMap(12,{remove}).keep,[{start:0,end:2,at:0},{start:8,end:10,at:2}])
  assert.deepEqual(cuts,original)
  assert.deepEqual(speechRanges([],0.04,12),[])
  assert.deepEqual(speechRanges([span(0.01,0.07)],0.04,12),[])
})

test('exact frame boundaries survive floating-point conversion at fractional frame rates',() => {
  for (const seconds of [1/25,1001/24000,1001/30000,1001/60000]) {
    const cuts = [span(31*seconds,57*seconds),span(1*seconds,29*seconds)]
    assert.deepEqual(speechRanges(cuts,seconds,60),[span(1,29),span(31,57)])
  }
})

test('speech ranges reject invalid inputs and limit normalized deletions',() => {
  for (const rate of [0,-1,NaN,Infinity,'0.04']) assert.throws(() => speechRanges([],rate,10),{code:'TIME'})
  assert.throws(() => speechRanges([],0.04,0),{code:'RANGE'})
  assert.throws(() => speechRanges({},0.04,10),{code:'INVALID_ARGUMENT'})
  for (const bad of [null,{},span(-0.01,1),span(1,1),span(1,0),span(0,Infinity),span(0,'1')]) {
    assert.throws(() => speechRanges([bad],0.04,10),{code:'TIME'})
  }
  assert.deepEqual(speechRanges(Array(101).fill(span(0.2,0.8)),0.04,100),[span(5,20)])
  assert.throws(() => speechRanges(indices(101).map(i => span(i,i+0.5)),0.04,3000),{code:'SIZE'})
  assert.throws(() => speechRanges(Array(10001).fill(span(0,1)),0.04,100),{code:'SIZE'})
})
