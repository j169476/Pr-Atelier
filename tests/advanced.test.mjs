import test from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync, gunzipSync } from 'node:zlib'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { editText, readText } from '../core/formatted-text.mjs'
import { savedProject, shape, matchesSaved } from '../core/saved-project.mjs'
import { speechCues } from '../core/speech.mjs'
import { workspace } from '../core/workspace.mjs'
import { contracts } from '../core/contracts.mjs'
import { compareSaved } from '../core/caption-check.mjs'
import { createSession } from '../core/session.mjs'

// One subtitle from the locally synthesized Pr 24.5 test sequence.
const native = Buffer.from('5AEAAAAAAABEMyIRDAAAAAAABgAKAAQABgAAAGQAAAAAAF4ATAAUABAAAAAAAEgARAAAAAAAAAAAAEAAPwA4AAAANAAwACwAKAAAACQAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGAAAAAAAAAAAAAAADwAAAAgAAAAAAB8ABwBeAAAAAAAAAUQAAAAAAAABgAAAAJAAAAA8AAAAAAAAAAAAIEEAAAAAWAAAAAAAQEEAAMBAAABAQAAAyEIAAAABSAAAAAIAAAACAAAA5P7//+j+//8BAAAADAAAAAAABgAIAAQABgAAAAQAAAANAAAAQW5pbWF0aW9uVHlwZQAAACr///8AAAAAMv///wAAAAABAAAABAAAAAcAAABBcmlhbE1UAAEAAAAMAAAACAAMAAQACAAIAAAACAAAAHAAAAAwAAAA6auY5pav5qih57OK6YCQ5riQ5raI6YCA77yM55S76Z2i57yT57yT5o6o6L+R44CCAAA2ABwAAAAYAAAAAAAUAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAAAAgABAA2AAAAAgAAABQAAAAYAAAAAAAAACAAAAAAAEBC4P///wQABgAEAAAAAAAKAAgABQAGAAcACgAAAAAAAAAEAAQABAAAAA==', 'base64')
const style = { font:'MicrosoftYaHei-Bold', fontSize:57.5, fill:'#00FCA0' }
const edit = { track:0, index:0, text:'新字幕 · Élan 🎧', style, start:0.119, end:1.48 }

test('formatted text follows offsets across variable length edits and a second RGB change', () => {
  const first = editText(native, edit)
  assert.deepEqual(readText(first), { text:edit.text, style })
  const next = editText(first, { text:'超长的字幕'.repeat(10), style:{ fill:'#1066ee' } })
  assert.deepEqual(readText(next), { text:'超长的字幕'.repeat(10), style:{...style,fill:'#1066EE'} })
  assert.equal(readText(native).style.fontSize,48)
  assert.equal(readText(first).text,edit.text)
})

test('unexpected layouts, truncated tables and corrupt nested pointers fail closed', () => {
  for (const offset of [0,8,12,28,148,296,312,316,448]) {
    const broken = Buffer.from(native)
    broken.writeUInt32LE(0xffffffff, offset)
    assert.throws(() => editText(broken, edit))
  }
  assert.throws(() => readText(native.subarray(0,128)))
  assert.throws(() => editText(native,{ text:'   ' }))
})

test('Bezier handles use seconds and edit only the selected temporal tangents', () => {
  const a = ['0','100.','0','0','4','0.12','0','0.1']
  const b = ['2540160000000','116.','0','0','0','0.3','8','0.32']
  shape([a,b],0,[0.32,0.12,0.64,0.94])
  assert.deepEqual(a.slice(2),['5','0','4','0.12','0.6','0.32'])
  assert.deepEqual(b.slice(5),['0.36','8','0.32'])
  assert.ok(Math.abs(+b[4] - 0.2666666666667) < 1e-10)
  assert.throws(() => shape([a,b],0,[0.5,0,0.3,1]),{code:'RANGE'})
  b[2]='4'
  assert.throws(() => shape([a,b],0,[0.3,0,0.7,1]),{code:'CURVE'})
})

test('speech windows preserve absolute time, snap to timeline frames and reject collapsed segments', () => {
  const raw = [{ start:0.18,end:1.987,text:' 你好 ' }]
  assert.deepEqual(speechCues(raw,2,4,0.04),[{ start:2.2,end:4,text:'你好' }])
  assert.deepEqual(speechCues(raw,2,4),[{ start:2.18,end:3.987,text:'你好' }])
  assert.deepEqual(speechCues([],2,4),[])
  assert.throws(() => speechCues([{ start:0.01,end:0.012,text:'a' }],0,1,0.04),{code:'TIME'})
})

test('advanced tools keep strict schemas and mock/write boundaries', () => {
  const revision = '1'.repeat(64)
  const op = { op:'editSaved', file:'out.prproj', savedRevision:revision, captions:[edit] }
  const plan = { revision, operations:[op] }
  const real = contracts({ backend:'panel',write:true })
  real.validate('pr_plan',plan)
  assert.throws(() => contracts({backend:'mock',write:true}).validate('pr_plan',plan))
  for (const invalid of [{fill:'blue'},{fontSize:0},{font:'a/b'},{}, {fontSize:1000}]) {
    op.captions = [{ ...edit,style:invalid }]
    assert.throws(() => real.validate('pr_plan',plan))
  }
})

function project(t, locked = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'pr-saved-'))
  t.after(() => fs.rmSync(root,{recursive:true,force:true}))
  const ws = workspace(root)
  const xml = '<PremiereData Version="3"><Sequence ObjectUID="a"><Second ObjectRef="1"/></Sequence>' +
    '<DataTrackGroup ObjectID="1"><Track Index="0" ObjectURef="b"/><FrameRate>10160640000</FrameRate></DataTrackGroup>' +
    '<CaptionDataClipTrack ObjectUID="b"><IsLocked>'+locked+'</IsLocked><TrackItem Index="0" ObjectRef="2"/></CaptionDataClipTrack>' +
    '<CaptionDataClipTrackItem ObjectID="2"><Start>0</Start><End>254016000000</End><BlockVectorItem Index="0" ObjectRef="3"/></CaptionDataClipTrackItem>' +
    '<Block ObjectID="3"><FormattedTextData Encoding="base64" BinaryHash="ab"/></Block>' +
    '<FormattedTextData Encoding="base64" BinaryHash="ab">' + native.toString('base64') + '</FormattedTextData></PremiereData>'
  const file = path.join(root,'original.prproj')
  fs.writeFileSync(file,gzipSync(xml))
  const state = { project:{name:'original.prproj',path:file}, version:'24.5.0', active:{ id:'a',end:2,tracks:[],markers:[] }, sequences:[{id:'a'}],items:[] }
  const host = async () => ({ panelVersion:'0.3.0' })
  const source = { ws,host }
  const run = op => savedProject(source,state,'1'.repeat(64),op)
  return { state, run, source, file, xml }
}
const op = savedRevision => ({ op:'editSaved', file:'edited.prproj', savedRevision, captions:[edit] })

test('new revision preserves the source and target IDs, resolves visible text, prevents stale writes and overwrites', async t => {
  const { state,run,source,file,xml } = project(t)
  const { savedRevision } = await run({ track:0 })
  const plan = await run(op(savedRevision))
  assert.equal(fs.readdirSync(source.ws.root).length,1)
  const result = plan.commit()
  assert.ok(matchesSaved(source.ws,state,savedRevision))
  assert.equal(gunzipSync(fs.readFileSync(file)).toString(),xml)
  const edited = gunzipSync(fs.readFileSync(result.path)).toString()
  const cue = { start:0.12,end:1.48,text:edit.text }
  assert.ok(compareSaved(edited,'a',0,[cue],0).exact)
  assert.equal(compareSaved(edited,'a',0,[{...cue,text:readText(native).text}],0).positions[0].textConfirmed,false)
  assert.throws(() => plan.commit(), {code:'EXISTS'})
  const changed = await run({ ...op(savedRevision),file:'other.prproj' })
  fs.writeFileSync(file,gzipSync(xml+'\n'))
  assert.throws(() => changed.commit(), {code:'STALE'})
  await assert.rejects(run({ ...op(savedRevision), file:'third.prproj' }), {code:'STALE'})
})

test('saved edits reject locked captions, missing IDs, duplicates, unsafe output and unknown Pr versions', async t => {
  const locked = project(t,true)
  await assert.rejects(locked.run(op((await locked.run({track:0})).savedRevision)),{code:'CAPTION'})
  const { state, run } = project(t)
  const base = op((await run({track:0})).savedRevision)
  for (const captions of [[edit,edit],[{...edit,index:1}],[{...edit,end:3}]]) await assert.rejects(run({...base,captions}))
  await assert.rejects(run({...base,file:'../outside.prproj'}))
  state.version='25.0.0'
  await assert.rejects(run({track:0}),{code:'SCOPE'})
})

test('MCP verify detects on-disk revision changes even when the timeline snapshot stays identical', async t => {
  const { state,source } = project(t)
  const revision='1'.repeat(64)
  const host=async req => {
    if(req.action==='ping') return {panelVersion:'0.3.0'}
    if(req.action==='execute') {
      const command=req.operations[0]
      assert.equal(command.op,'openRevision')
      state.project={ name:'edited.prproj',path:command.path }
      return {state,revision,completed:1}
    }
    return {state,revision}
  }
  const session=createSession({ws:source.ws,backend:'panel',host,write:true})
  const call=async (name,args) => {
    const {data}=await session.invoke(name,args)
    assert.equal(data.status,'ok',JSON.stringify(data))
    return data
  }
  const {savedRevision}=await call('pr_caption_track',{track:0})
  const {planId}=await call('pr_plan',{revision,operations:[op(savedRevision)]})
  const {jobId}=await call('pr_apply',{revision,planId})
  assert.ok((await call('pr_verify',{jobId})).savedMatch)
  fs.appendFileSync(state.project.path,' ')
  assert.equal((await call('pr_verify',{jobId})).matches,false)
})
