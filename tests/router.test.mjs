import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { contracts } from '../core/contracts.mjs'
import { createSession } from '../core/session.mjs'
import { bindRun } from '../core/execution.mjs'
import { catalog, grade, route, context } from '../core/skill-router.mjs'
import { foundation, techniques, styles, presets } from '../core/skill-catalog.mjs'

const {tools,operations,validate} = contracts({backend:'panel',write:true,preview:true})
const env = {
  tools:tools.map(t=>t.name),operations:operations.map(o=>o.properties.op.const),
  speech:{installed:true,sequencePreset:true},
  runtime:{online:true,backend:'panel',write:true,preview:true,workspace:true,host:'24.5.0',panel:'0.4.0',
    sequence:{id:'v1',width:1280,height:720,fps:25,duration:15}}
}
const brief = {task:'talking-head',style:'talking-head',version:1,preset:'gold-captions'}
const runtime = overrides => ({...env,runtime:{...env.runtime,...overrides}})
const seq = overrides => runtime({sequence:{...env.runtime.sequence,...overrides}})
const ids = r => r.selected.map(x=>x.id)
function blocked(req,data,reason) {
  const r = route(req,data)
  assert.ok(!r.matched && r.gaps.includes(reason),JSON.stringify(r.gaps))
  assert.ok(r.selected.every(x=>x.level===0))
}

test('read-only discovery, scoped choices and native preset parameters bind real MCP contracts',()=>{
  assert.equal(catalog().foundation.length,13)
  blocked({task:'audio',technique:'auto-mix'},runtime({panel:'0.3.0'}),'requires-panel-0.4.0')
  for (const x of [...techniques,...styles,...presets]) {
    assert.ok(!('path' in x))
    assert.ok(/^[a-z][a-z0-9-]+$/.test(x.id))
  }
  for (const t of techniques) for (const task of t.tasks) {
    const r = route({task,technique:t.id},env)
    assert.equal(r.matched,true,r.gaps.join(','))
    assert.ok(r.selected.filter(x=>x.level===0).every(x=>foundation.includes(x.id)))
    assert.equal(r.selected.at(-1).level,1)
    assert.equal(r.selected.at(-1).id,t.id)
  }
  for (const p of presets) {
    const style = styles.find(s=>s.id===p.style && s.version===p.version)
    const r = route({task:style.task,style:p.style,version:p.version,preset:p.id},env)
    assert.equal(r.matched,true)
    const {defaults,level} = r.selected.at(-1)
    assert.equal(level,3)
    const revision='a'.repeat(64)
    for (const [key,args] of Object.entries(defaults)) {
      if (key==='karaoke') validate('pr_plan',{revision,operations:[{op:key,...args,file:'one.prproj',cues:[{start:0,end:1,text:'Hi'}]}]})
      else validate(key,{revision,...args})
    }
  }
  const first = route(brief,env)
  assert.deepEqual(first.selected.map(x=>x.level),[0,0,0,0,1,1,2,3])
  first.selected.at(-1).defaults.karaoke.mode='changed'
  assert.equal(route(brief,env).selected.at(-1).defaults.karaoke.mode,'progressive')
  assert.deepEqual(ids(route({task:'inspect'},env)),['pr-workbench'])
})

test('unsupported scope, dependency, version, project and timing never leak preset instructions',()=>{
  blocked({...brief,task:'audio'},env,'style-scope-or-version')
  blocked({...brief,version:2},env,'style-scope-or-version')
  blocked({...brief,preset:'mandarin-lesson'},env,'preset-scope-or-version')
  blocked({...brief,technique:'../../unknown'},env,'technique-unavailable:../../unknown')
  blocked({task:'timeline',technique:'frame-assembly',preserveTimeline:true},env,'source-only-conflicts-with-preservation')
  const preserved=route({...brief,preserveTimeline:true},seq({pairIssue:'TRACK'}))
  assert.ok(preserved.matched && ids(preserved).includes('speech-ripple') && !ids(preserved).includes('speech-cleanup'))
  blocked({...brief,preserveTimeline:true},seq({hasTransitions:true}),'timeline-transitions')
  blocked({task:'timeline',technique:'native-timeline'},seq({hasRateChanges:true}),'timeline-speed')
  blocked(brief,seq({width:640}),'preset-frame-size')
  blocked(brief,seq({fps:30000/1001}),'preset-frame-rate')
  blocked(brief,seq({duration:601}),'speech-duration')
  blocked(brief,seq({pairIssue:'CLIP'}),'source-pair:CLIP')
  blocked(brief,runtime({write:false}),'write-disabled')
  blocked(brief,runtime({online:false}),'panel-disconnected')
  blocked(brief,runtime({preview:false}),'preview-disabled')
  blocked(brief,runtime({backend:'mock'}),'panel-required')
  blocked(brief,runtime({sequence:null}),'activate-sequence')
  blocked(brief,runtime({workspace:false}),'checkpoint-required')
  blocked(brief,runtime({host:'25.0.0'}),'preset-host')
  blocked(brief,runtime({panel:'0.1.0'}),'requires-panel-0.3.0')
  blocked(brief,{...env,operations:[]},'missing-op:karaoke')
  blocked(brief,{...env,tools:[]},'missing-tool:pr_speech_cut')
  blocked(brief,{...env,speech:{}},'speech-model-missing')
  blocked({task:'verify',technique:'timeline-preview'},runtime({preview:false}),'preview-disabled')
})

test('a single highlight step needs no ASR or retake pass. File checks work offline',()=>{
  const data={...seq({pairIssue:'TRACK'}),speech:{}}
  const single=route({...brief,technique:'word-highlight',preserveTimeline:true},data)
  assert.ok(single.matched)
  assert.deepEqual(ids(single),['pr-workbench','pr-captions','word-highlight','talking-head','gold-captions'])
  assert.ok(!single.requires.tools.includes('pr_speech_cut'))
  const files=route({task:'verify',technique:'delivery-check'},runtime({online:false,sequence:null,write:false}))
  assert.ok(files.matched && files.requires.tools.includes('pr_quality'))
})

test('grade requires recorded evidence and honors contradictory runs',()=>{
  const e={repeats:2,subjects:2,limitsRecorded:true,record:'acceptance'}
  assert.equal(grade(),'trial')
  assert.equal(grade({...e,contradicted:true}),'trial')
  assert.equal(grade({...e,record:null}),'trial')
  assert.equal(grade({...e,subjects:1}),'reproduced')
  assert.equal(grade({...e,limitsRecorded:false}),'reproduced')
  assert.equal(grade(e),'transferable')
})

test('published JSON examples validate against enabled tools and resolve to usable workflows',async()=>{
  const revision='1'.repeat(64)
  const read = name => fs.readFileSync(new URL('../docs/'+name+'.md',import.meta.url),'utf8')
  const examples = name => [...read(name).matchAll(/\x60{3}json\s+([\s\S]+?)\x60{3}/g)].map(m=>JSON.parse(m[1]))
  const routing=[...examples('SKILLS'),...[...read('SKILLS').matchAll(/\x60(\{"task":[^\n]+?\})\x60/g)].map(m=>JSON.parse(m[1]))]
  assert.ok(routing.length>=9)
  for(const args of routing) {
    validate('pr_route',args)
    assert.ok(route(args,env).matched,JSON.stringify(args))
  }
  const edits=examples('ASSEMBLY')
  assert.equal(edits.length,1)
  for (const args of edits) validate('pr_plan',{...args,revision})
  const finishing=[...examples('FINISHING'),...examples('COLOR')]
  const tracks=['audio','video'].map(kind=>({kind,clips:[{id:kind,selected:true}]}))
  const host=async()=>({effectRevision:revision})
  const seen=new Set()
  for (const args of finishing) {
    if(!args.operations) { validate('pr_quality',args);continue }
    validate('pr_run',args)
    validate('pr_plan',await bindRun(args,{revision,state:{active:{tracks}}},{host}))
    seen.add(args.operations[0].op)
  }
  for(const op of ['select','audioLevel','normalizeAudio','autoDuck','lumetri','applyLut','matchColor']) assert.ok(seen.has(op),op)
})

test('foreign sequence is excluded and jobs are never executed on a routing request', async()=>{
  const snapshot={state:{active:{id:'foreign'},sequences:[{id:'ours'}]}}
  assert.equal(context({}, {online:true},snapshot).sequence,null)
  const calls=[]
  const session=createSession({backend:'panel',write:false,host:async req=>{
    calls.push(req.action)
    throw Error('offline')
  }})
  const ask=async args=>(await session.invoke('pr_route',args)).data
  assert.deepEqual((await ask({})).catalog,catalog())
  assert.deepEqual(calls,[])
  for (const args of [{style:'bad'},{task:'speech',style:'no-version'},{task:'export',preset:'no-style'},
    {task:'speech',write:true},{task:'toString'},{task:'speech',version:1}]) {
    assert.equal((await ask(args)).code,'INVALID_ARGUMENT')
  }
  assert.equal((await ask(brief)).matched,false)
  assert.deepEqual(calls,['ping'])
})
