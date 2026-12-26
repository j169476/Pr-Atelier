import fs from 'node:fs'
import path from 'node:path'
import { ensure, fault } from './errors.mjs'

const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const hash = /^[0-9a-f]{64}$/

// Keep 0.6 start/finish receipts. While a host call is outstanding a small
// append-only trace records the last dispatch and each returned batch.
export function jobJournal(ws) {
  const dir = path.join(ws.root, '.pr-atelier-jobs')
  function location(id, step, create = false) {
    ensure(validId.test(id), 'UNKNOWN_JOB', 'Expected a job UUID from pr_plan.')
    if (create && !fs.existsSync(dir)) {
      try { fs.mkdirSync(dir,{mode:0o700}) } catch (e) { if (e.code !== 'EEXIST') throw e }
    }
    const stat = fs.lstatSync(dir,{throwIfNoEntry:false})
    if (!stat && !create) return
    ensure(stat?.isDirectory() && !stat.isSymbolicLink() && !path.relative(dir,fs.realpathSync(dir)),
      'JOURNAL','Invalid workspace job directory. No job can be confirmed.')
    return path.join(dir, id + '.' + step + '.json')
  }
  function store(id, step, record) {
    const file = location(id,step,true)
    const body = JSON.stringify({ jobId:id, time:new Date().toISOString(), ...record })
    ensure(Buffer.byteLength(body) <= 1024*1024, 'JOURNAL','Receipt too large.')
    fs.writeFileSync(file,body,{flag:'wx',mode:0o600,flush:true})
  }
  function read(id, step) {
    const file = location(id,step)
    if (!file) return
    const stat = fs.lstatSync(file,{throwIfNoEntry:false})
    if (!stat) return
    ensure(stat.isFile() && stat.nlink === 1 && stat.size <= 1024*1024 && ws.contains(file),
      'JOURNAL','Unexpected job record. Inspect the project directly.')
    let record
    try { record = JSON.parse(fs.readFileSync(file,'utf8')) }
    catch { throw fault('JOURNAL','Incomplete job receipt. Inspect files and timeline before proceeding.') }
    // A verified launch can start with no connected host and no prior revision.
    ensure(record?.jobId === id && (hash.test(record.before) || (record.startup === true && record.before === null)),
      'JOURNAL','Invalid job receipt identity.')
    return record
  }
  return {
    start(plan) {
      store(plan.id,'start',{ before:plan.revision, startup:plan.startup, operations:plan.requested || plan.ops.map(x => x.op) })
    },
    step(id,progress) {
      const file=location(id,'steps')
      const stat=fs.lstatSync(file,{throwIfNoEntry:false})
      if (stat) ensure(stat.isFile() && stat.nlink===1 && stat.size<1024*1024 && ws.contains(file),
        'JOURNAL','Invalid job trace.')
      fs.writeFileSync(file,JSON.stringify(progress)+'\n',{flag:stat?'a':'wx',mode:0o600})
    },
    finish(plan) {
      // Exclude raw media, speech, caption text and operator arguments.
      const r = plan.result
      const result = r && { jobId:plan.id, completed:r.completed, revision:r.revision, exited:r.exited, files:r.files,
        effectRevision:r.effectRevision, effectClipId:r.effectClipId, before:r.before, after:r.after,
        checkpoint:r.checkpoint, changes:r.changes }
      const error=plan.error && {code:plan.error.code, completed:plan.error.completed}
      if (plan.phase==='unconfirmed' && error) {
        const {operation,stage,step,hostCompleted,observedRevision,addedCount,addedIds,activeId,clips,frames,
          matched,requested,missingIndexes}=plan.error.detail || {}
        error.detail={retrySafe:false,operation,stage,step,hostCompleted,observedRevision,addedCount,addedIds,activeId,clips,frames,
          matched,requested,missingIndexes}
      }
      store(plan.id,'finish',{ before:plan.revision, startup:plan.startup, phase:plan.phase, result,progress:plan.progress,error })
    },
    list({offset=0,limit=20}={}) {
      if (!fs.existsSync(dir)) return {total:0,jobs:[]}
      const stat=fs.lstatSync(dir)
      ensure(stat.isDirectory() && !stat.isSymbolicLink() && !path.relative(dir,fs.realpathSync(dir)),
        'JOURNAL','Invalid workspace job directory.')
      const jobs=fs.readdirSync(dir,{withFileTypes:true})
        .filter(x=>x.isFile() && x.name.endsWith('.start.json'))
        .map(x=>x.name.slice(0,-11)).filter(id=>validId.test(id))
        .map(id=>({id,time:fs.statSync(location(id,'start'),{throwIfNoEntry:false})?.mtimeMs || 0}))
        .sort((a,b)=>b.time-a.time)
      return {total:jobs.length,jobs:jobs.slice(offset,offset+limit).map(({id})=>{
        try {
          const {jobId,phase,operations,started,finished,progress,result,error}=this.lookup(id)
          return {jobId,phase,operations,started,finished,progress,checkpointId:result?.checkpoint?.checkpointId,error}
        } catch { return {jobId:id,phase:'unreadable'} }
      })}
    },
    lookup(id) {
      const start = read(id,'start')
      ensure(start, 'UNKNOWN_JOB','No submitted job found in this workspace. Inspect before retrying.')
      const end = read(id,'finish')
      if (end) ensure(end.before === start.before && end.startup === start.startup &&
        ((end.phase === 'done' && end.result?.jobId === id && hash.test(end.result?.revision)) ||
         (['failed','unconfirmed'].includes(end.phase) && !end.result)), 'JOURNAL','Inconsistent job outcome. Inspect the project.')
      let progress=end?.progress
      if (!end) {
        const file=location(id,'steps')
        const stat=fs.lstatSync(file,{throwIfNoEntry:false})
        if (stat) {
          ensure(stat.isFile() && stat.nlink===1 && stat.size<=1024*1024 && ws.contains(file),'JOURNAL','Unexpected step log.')
          const lines=fs.readFileSync(file,'utf8').split('\n')
          const last=lines.at(-2) // Ignore a partial trailing line after a crash.
          if(last) try { progress=JSON.parse(last) } catch { throw fault('JOURNAL','Unreadable step log.') }
        }
      }
      return { jobId:id, archived:true, phase:end?.phase || 'unconfirmed', before:start.before, progress,
        after:end?.result?.revision, result:end?.result, error:end?.error, operations:start.operations,
        started:start.time, finished:end?.time,
        notice:'Local history only. A missing outcome may still be running. Reinspect the project and outputs. Do not replay.' }
    }
  }
}
