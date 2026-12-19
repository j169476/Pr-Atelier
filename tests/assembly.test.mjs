import test from 'node:test'
import assert from 'node:assert/strict'
import Ajv from 'ajv'
import { assemblySchema } from '../core/assembly.mjs'
import { applySequence, compoundPlan } from '../core/sequences.mjs'

const ticks = 254016000000
function source(lengths = [100], frame = 1/25, ins = [0]) {
  let cursor = 0
  const clips = lengths.map((len,i) => {
    const first = ins[i] || 0, at = cursor
    cursor += len
    return {itemId:'media'+i,start:at*frame,end:cursor*frame,sourceIn:first*frame,sourceOut:(first+len)*frame,
      speed:1,reversed:false,disabled:false}
  })
  const tracks = ['video','audio'].map(kind => ({kind,muted:false,transitions:[],clips:structuredClone(clips)}))
  return {
    project:{path:'scratch.prproj'},
    items:clips.map(c => ({id:c.itemId,kind:'media'})),
    sequences:[{id:'original',name:'Main'}],
    active:{id:'original',end:cursor*frame,ticksPerFrame:String(Math.round(ticks*frame)),tracks}
  }
}

const editList = [
  {type:'split',at:40},
  {type:'trim',at:0,head:5,tail:5},
  {type:'duplicate',start:0,end:10,to:90},
  {type:'move',start:90,end:100,to:30},
  {type:'ripple-delete',start:40,end:50}
]
const op = (edits=editList) => ({op:'assembly',name:'Assembly',edits})
const plan = (edits,state=source()) => compoundPlan(null,state,op(edits))
const spans = result => result.parts.map(p => [p.itemId,p.sourceStartFrame,p.sourceEndFrame,p.startFrame,p.endFrame])

test('assembly schema compiles in strict mode, limits batch sizes and enforces integer frame contracts', () => {
  const validate = new Ajv({strict:true,ownProperties:true}).compile(assemblySchema)
  assert.ok(validate(op()))
  assert.ok(validate(op([{type:'trim',at:0,tail:1}])))
  for (const bad of [op([]),op(Array(101).fill(editList[0])),{...op(),file:'overwrite.prproj'},op([{type:'trim',at:1}]),
    op([{type:'split',at:1.5}]),op([{type:'move',start:1,end:4}]),op([{type:'duplicate',start:0,end:8,to:-1}]),
    op([{type:'ripple-delete',start:0,end:1,extra:true}]),op([{type:'overwrite',at:1}])]) assert.equal(validate(bad),false)
})

test('all five edits use the current timeline and preserve original source positions and objects', () => {
  const state = source()
  const before = structuredClone(state)
  const result = plan(editList,state)
  assert.deepEqual(state,before)
  assert.equal(result.sourceFrames,100)
  assert.equal(result.totalFrames,90)
  assert.equal(result.duration,3.6)
  assert.deepEqual(spans(result),[['media0',5,35,0,30],['media0',5,15,30,40],['media0',50,100,40,90]])
})

test('forward move and cross-clip duplication preserve hard cuts and nonzero In points at NTSC rates', () => {
  const state = source([40,60],1001/30000,[12,50])
  const result = plan([{type:'move',start:30,end:45,to:100},{type:'duplicate',start:85,end:100,to:0}],state)
  assert.deepEqual(spans(result),[
    ['media0',42,52,0,10],['media1',50,55,10,15],['media0',12,42,15,45],
    ['media1',55,110,45,100],['media0',42,52,100,110],['media1',50,55,110,115]
  ])
  assert.ok(Math.abs(result.duration - 115*1001/30000) < 1e-10)
  assert.ok(Math.abs(result.parts[0].at - 30*1001/30000) < 1e-10)
})

test('split and trim preserve one-frame pieces, duplicate can insert into its own range', () => {
  const result = plan([{type:'split',at:1},{type:'trim',at:1,tail:98},{type:'duplicate',start:0,end:2,to:1}])
  assert.deepEqual(spans(result),[
    ['media0',0,1,0,1],['media0',0,1,1,2],['media0',1,2,2,3],['media0',1,2,3,4]
  ])
})

test('reject stale coordinates, empty moves, deleting all content and exponential copies', () => {
  for (const edits of [
    [{type:'split',at:0}],[{type:'split',at:100}],[{type:'split',at:10},{type:'split',at:10}],
    [{type:'split',at:10},{type:'trim',at:1,head:5,tail:5}],[{type:'trim',at:0,tail:0}],
    [{type:'trim',at:0,head:10},{type:'split',at:91}],[{type:'ripple-delete',start:0,end:100}],
    [{type:'move',start:0,end:10,to:5}],[{type:'move',start:10,end:20,to:20}],
    [{type:'duplicate',start:0,end:10,to:101}],[{type:'duplicate',start:50,end:50,to:0}]
  ]) assert.throws(() => plan(edits),{code:'RANGE'})
  const doubling = Array.from({length:7},(_,i) => ({type:'duplicate',start:0,end:100*2**i,to:0}))
  assert.throws(() => plan(doubling),{code:'SIZE'})
})

test('unsafe source layouts, timing and collisions fail before any host call', () => {
  for (const change of [
    s => { s.active.tracks[1].clips[0].sourceIn = 0.04 },
    s => { s.active.tracks[0].clips[0].start = 0.04 },
    s => { s.active.tracks[1].clips[0].speed = 2 },
    s => { s.active.tracks.push(structuredClone(s.active.tracks[0])) },
    s => { s.active.tracks[1].transitions.push({name:'dissolve'}) },
    s => { s.active.tracks[0].muted = true },
    s => { s.active.tracks[0].clips[0].disabled = true },
    s => { s.items[0].offline = true },
    s => { s.items[0].name = 'Assembly · 001' },
    s => { s.active.end += 0.04 },
    s => { s.active.ticksPerFrame = '0' },
    s => { for (const t of s.active.tracks) t.clips[0].sourceIn = 0.01 },
    s => { s.sequences[0].name = 'Assembly' }
  ]) {
    const state = source()
    change(state)
    assert.throws(() => plan(editList,state))
  }
})

function mockHost(state, alter = () => {}) {
  let current = structuredClone(state), revision = 0
  const batches = []
  async function host({action,operations,revision:expected}) {
    assert.equal(action,'execute')
    assert.equal(expected, String(revision))
    current = structuredClone(current)
    batches.push(operations)
    for (const cmd of operations) {
      if (cmd.op === 'subclip') {
        current.items.push({id:String(current.items.length),kind:'media',name:cmd.name,length:cmd.end-cmd.start})
      } else {
        assert.equal(cmd.op,'sequence')
        let pos = 0
        const clips = cmd.itemIds.map(itemId => {
          const start = pos
          pos += current.items.find(it => it.id === itemId).length
          return {itemId,start,end:pos}
        })
        current.sequences.push({id:'new',name:cmd.name})
        Object.assign(current.active,{id:'new',name:cmd.name,end:pos})
        for (const t of current.active.tracks) t.clips = structuredClone(clips)
        alter(current)
      }
    }
    return {state:current,revision:String(++revision),completed:operations.length}
  }
  return {host,batches}
}

test('assembly applies revision-bound subclip batches followed by a new source-only sequence', async () => {
  const state = source()
  const {host,batches} = mockHost(state)
  const edits = Array.from({length:25},(_,i) => ({type:'split',at:i+1}))
  const result = await applySequence({host},state,'0',op(edits))
  assert.deepEqual(batches.map(b => b.length),[25,1,1])
  assert.equal(result.edits[0].source,'original')
  assert.equal(result.edits[0].sequenceId,'new')
  assert.equal(result.edits[0].totalFrames,100)
  assert.equal(result.edits[0].parts.length,26)
  assert.equal(state.active.id,'original')
})

test('postflight rejects frame-rate changes, wrong cuts, shifted audio and lost source sequence', async () => {
  const state = source()
  for (const change of [
    s => { s.active.ticksPerFrame = '10584000000' },
    s => { s.active.tracks[1].clips[1].end += 0.04 },
    s => { s.active.tracks[0].clips[1].itemId = 'unexpected' },
    s => { s.sequences[0].id = 'missing' },
    s => { s.active.end += 0.04 }
  ]) await assert.rejects(applySequence(mockHost(state,change),state,'0',op()),{code:'UNCONFIRMED'})
})
