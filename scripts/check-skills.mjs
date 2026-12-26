import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import fs from 'node:fs'
import path from 'node:path'
import { home } from '../core/installation.mjs'
import { validateSkills, checkInstalled, target } from '../core/skill-files.mjs'
import { contracts } from '../core/contracts.mjs'

async function discovered(live) {
  const child = spawn(process.platform === 'win32' ? 'codex.exe' : 'codex',['app-server'],{
    windowsHide:true,cwd:home,stdio:['pipe','pipe','ignore']
  })
  const send = (id,method,params) => child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  const lines = createInterface({input:child.stdout})
  let timer,listing,threadId,route,liveTools
  const server='pr_atelier'
  const call = (id,tool,args={}) => send(id,'mcpServer/tool/call',{threadId,server,tool,arguments:args})
  try {
    return await new Promise((resolve,reject) => {
      timer = setTimeout(()=>reject(Error('Codex skills/list timed out. Check local app-server access.')),45000)
      child.on('error',reject)
      child.stdin.on('error',reject)
      child.on('exit',code => reject(Error('Codex exited before skills/list: '+code)))
      lines.on('line',line=>{
        try {
          const msg = JSON.parse(line)
          if (msg.error) throw Error(msg.error.message)
          if (msg.id===1) {
            send(undefined,'initialized')
            send(2,'skills/list',{cwds:[home],forceReload:true})
          }
          if (msg.id===2) {
            listing=msg.result.data.find(d=>!path.relative(home,d.cwd))
            if (!live) return resolve({listing})
            send(3,'thread/start',{cwd:home,ephemeral:true,sandbox:'read-only',approvalPolicy:'never'})
          }
          if (msg.id===3) {
            threadId=msg.result.thread.id
            send(4,'mcpServerStatus/list',{threadId,serverName:server})
          }
          if (msg.id===4) {
            const status=msg.result.data.find(x=>x.name===server)
            assert.ok(status,'No pr_atelier MCP service in this workspace')
            liveTools=Object.keys(status.tools)
            assert.ok(liveTools.includes('pr_route'),'Restart the client with the current Pr MCP server')
            call(5,'pr_capabilities')
          }
          if (msg.id===5) {
            const caps=msg.result.structuredContent
            assert.ok(caps?.connection?.online && caps.backend==='panel','Connect Pr Atelier before --live')
            const expected=contracts({backend:'panel',write:caps.write,preview:caps.preview})
            assert.deepEqual(liveTools.sort(),expected.tools.map(t=>t.name).sort())
            assert.deepEqual(caps.operations,expected.operations.map(x=>x.properties.op.const))
            call(6,'pr_route',{task:'inspect'})
          }
          if (msg.id===6) {
            route=msg.result.structuredContent
            assert.ok(route?.matched && route.selected[0].id==='pr-workbench','Live routing failed')
            call(7,'pr_inspect',{section:'project'})
          }
          if (msg.id===7) {
            const state=msg.result.structuredContent
            assert.ok(state?.revision && state.revision===route.runtime.revision,'Live project changed during the check')
            resolve({listing,liveTools,version:state.version})
          }
        } catch (err) { reject(err) }
      })
      send(1,'initialize',{clientInfo:{name:'pr_atelier_check',version:'0.8.3'},capabilities:{experimentalApi:true}})
    })
  } finally {
    clearTimeout(timer)
    lines.close()
    child.stdin.end()
    child.stdout.destroy()
    child.kill()
  }
}

const offline = process.argv.includes('--metadata')
const report = offline ? validateSkills() : checkInstalled()
console.log('L0 coverage and links OK',report.map(({id,words})=>id+'='+words).join(' '))
if (!offline) {
  const {listing,liveTools,version} = await discovered(process.argv.includes('--live'))
  assert.ok(listing,'No result for this workspace')
  for (const {id,description} of report) {
    const entries = listing.skills.filter(x=>x.name===id && x.enabled)
    assert.equal(entries.length,1,'Expected one enabled '+id+' in this workspace')
    const found = entries[0]
    const expected = path.join(target,id,'SKILL.md')
    assert.equal(path.relative(fs.realpathSync(expected),fs.realpathSync(found.path)), '', 'Different source for '+id)
    assert.equal(found.description, description)
  }
  console.log('Codex skills/list OK', report.length, 'enabled from', target, 'of',listing.skills.length)
  if (liveTools) console.log('Codex → pr_atelier → Premiere OK',liveTools.length,'tools, host',version)
}
