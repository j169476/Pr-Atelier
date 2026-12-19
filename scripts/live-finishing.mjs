import { connect } from './client.mjs'
import { liveAudio } from './live-audio08.mjs'
import { liveColor } from './live-color08.mjs'
import { liveControls } from './live-controls08.mjs'
import { workDir } from '../core/installation.mjs'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'

const {ok,call,client}=await connect(['--backend','panel','--write','--preview'])
const id='Pr-Atelier-Finish-'+Date.now()
const file=name=>id+'-'+name
const local=name=>path.join(workDir,name)
const hash=name=>createHash('sha256').update(fs.readFileSync(local(name))).digest('hex')
const project=id+'.prproj'
const report={project}
const save=()=>fs.writeFileSync(local(file('report.json')),JSON.stringify(report,null,2)+'\n')
async function read(){
  const snapshot=await ok('pr_inspect',{limit:1000})
  assert.equal(snapshot.project.name,project)
  return snapshot
}
async function run(...operations){
  const revision=operations[0].op==='pause'?undefined:(await read()).revision
  return ok('pr_run',{operations,revision})
}
async function render(name){
  const {revision}=await read()
  const output=file(name+'.mp4')
  const {planId}=await ok('pr_export',{revision,file:output,format:'mp4'})
  const {jobId}=await ok('pr_apply',{revision,planId})
  assert.equal((await ok('pr_verify',{jobId})).exportMatch,true)
  console.log('Exported',output)
  return output
}
try {
  const caps=await ok('pr_capabilities')
  assert.equal(caps.connection.panelVersion,'0.4.0')
  const start=await ok('pr_inspect')
  const source=start.project?.name
  if(source==='Pr-Atelier-Test.prproj') assert.equal(start.summary.items,7)
  assert.match(source,/^Pr-Atelier-(Test|Controls-\d{13}|Recovery-\d{13}-restored|Finish-\d{13}|Timeline-\d{13}(-[\w-]+)?)\.prproj$/,'Open a generated demo project first.')
  Object.assign(report,{source,original:hash(source),host:start.version,panel:caps.connection.panelVersion,operations:caps.operations.length})
  await ok('pr_run',{revision:start.revision,operations:[{op:'copy',file:project}]})
  await read()
  console.log('Testing',project)
  for(const [name,test] of Object.entries({audio:liveAudio,controls:liveControls,color:liveColor})){
    if(process.argv[2] && !process.argv.slice(2).includes(name)) continue
    console.log('Running',name)
    report[name]=await test({ok,run,read,render,file,local})
    if(name==='color') {
      for(const [label,at] of [['lut',1],['match',3]]){
        const frame=await call('pr_preview',{at,revision:(await read()).revision})
        assert.equal(frame.content[1]?.type,'image',frame.content[0].text)
        const png=file('preview-'+label+'.png')
        fs.writeFileSync(local(png),Buffer.from(frame.content[1].data,'base64'),{flag:'wx'})
        report.color[label].preview=png
      }
    }
    await run({op:'save'})
    save()
    console.log('Passed',name)
  }
  report.originalUnchanged=hash(source)===report.original
  assert.ok(report.originalUnchanged)
  save()
  console.log(local(file('report.json')))
} finally {
  await client.close()
}
