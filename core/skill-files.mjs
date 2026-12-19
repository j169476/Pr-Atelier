import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { ensure } from './errors.mjs'
import { foundation } from './skill-catalog.mjs'
import { home } from './installation.mjs'
import { contracts } from './contracts.mjs'

const source = path.join(home,'skills')
export const target = path.join(home,'.agents','skills')
const hash = data => createHash('sha256').update(data).digest('hex')
const stat = file => fs.lstatSync(file,{throwIfNoEntry:false})

function folder(dir, create = false) {
  if (create && !stat(dir)) fs.mkdirSync(dir)
  const s = stat(dir)
  ensure(s?.isDirectory() && !s.isSymbolicLink(), 'SKILL_PATH','Missing or linked skill directory: ' + dir)
}

function collect(dir, prefix='') {
  folder(dir)
  const files = []
  for (const item of fs.readdirSync(dir,{withFileTypes:true})) {
    const file = path.join(dir,item.name)
    const key = prefix + item.name
    if (item.isDirectory()) files.push(...collect(file,key+'/'))
    else {
      ensure(item.isFile() && item.name.endsWith('.md'), 'SKILL_PATH','Unexpected skill resource: ' + key)
      files.push(key)
    }
  }
  return files.sort()
}

export function validateSkills(root = source) {
  const {tools,operations,validate} = contracts({backend:'panel',write:true,preview:true})
  const names = new Set(tools.map(t=>t.name))
  const ops = new Set(operations.map(o=>o.properties.op.const))
  const used = [new Set(),new Set()]
  // Response fields and backend names are not part of the input JSON Schemas.
  const terms = new Set([...names,...ops,'mock','panel','active.tracks','active.tracks[].clips[].id',
    'active.tracks[].transitions','analysis.cuts','items[].id','sequences[].id','captions[].style',
    'disabled','gaps','matchName','parentId','preflight','preview.parts','preview.native','selected','total','truncated'])
  function collectTerms(schema) {
    for (const [key, child] of Object.entries(schema.properties||{})) {
      terms.add(key)
      collectTerms(child)
    }
    if (schema.items) collectTerms(schema.items)
    for (const child of [...schema.oneOf||[],...schema.anyOf||[]]) collectTerms(child)
    for (const option of schema.enum||[]) terms.add(option)
  }
  tools.forEach(t=>collectTerms(t.inputSchema))
  const report = []
  for (const id of foundation) {
    const dir = path.join(root,id)
    const files = collect(dir)
    const md = fs.readFileSync(path.join(dir,'SKILL.md'),'utf8').replaceAll('\r\n','\n')
    const header = /^---\nname: ([a-z0-9-]+)\ndescription: ([^\n]+)\n---\n/.exec(md)
    ensure(header?.[1] === id && header[2].length <= 240 && !header[2].includes(': '),'SKILL_HEADER',id)
    const words = md.trim().split(/\s+/).length
    ensure(words <= 300 && /\bPremiere\b/i.test(header[2]),'SKILL_LENGTH',id + ' description or word count: ' + words)
    for (const key of files) {
      const file = path.join(dir,key)
      const body = fs.readFileSync(file,'utf8')
      const cn = key.endsWith('.zh-CN.md')
      ensure(cn ? /\p{Script=Han}/u.test(body) :
        !/\p{Script=Han}/u.test(body) && files.includes(key.slice(0,-3)+'.zh-CN.md'), 'SKILL_LANGUAGE',file)
      ensure(!/\b(?:TODO|FIXME)\b/.test(body),'SKILL_PLACEHOLDER',file)
      for (const [,ref] of body.matchAll(/\]\(([^)]+)\)/g)) {
        const dest = path.resolve(path.dirname(file),ref.split('#')[0])
        const rel = path.relative(dir,dest)
        ensure(!rel.startsWith('..') && !path.isAbsolute(rel) && stat(dest)?.isFile(),'SKILL_LINK',file + ' -> ' + ref)
      }
      for (const [name] of body.matchAll(/\bpr_[a-z0-9_]+\b/g)) {
        ensure(names.has(name),'SKILL_TOOL',file+' -> '+name)
        used[Number(cn)].add(name)
      }
      for (const [,ref] of body.matchAll(/\x60([^\x60\r\n]+)\x60/g)) {
        if (ops.has(ref)) used[Number(cn)].add(ref)
        if (/^[A-Za-z][A-Za-z0-9_.\[\]]+$/.test(ref))
          ensure(terms.has(ref),'SKILL_TERM','Unrecognized tool, operation or field: '+ref+' in '+file)
        if (ref.startsWith('{') && ref.includes('"task"')) validate('pr_route',JSON.parse(ref))
      }
    }
    report.push({id,words,description:header[2],files})
  }
  for (const set of used) {
    const missing = [...names,...ops].filter(item => !set.has(item))
    ensure(!missing.length,'SKILL_COVERAGE','Unreferenced MCP contracts: ' + missing.join(', '))
  }
  return report
}

// Check all collisions before changing existing entries. Track only installer-owned files.
export function installSkills(workspace = home) {
  const report = validateSkills()
  const agents = path.join(fs.realpathSync(workspace),'.agents')
  const dest = path.join(agents,'skills')
  folder(agents,true)
  folder(dest,true)
  const ledger = path.join(dest,'.pr-atelier-install.json')
  const previous = stat(ledger)
  ensure(!previous || (previous.isFile() && previous.nlink === 1),'SKILL_PATH','Unexpected skill ledger.')
  const known = previous ? JSON.parse(fs.readFileSync(ledger,'utf8')) : {}
  const next = {}
  const updates = []
  for (const {id,files} of report) {
    const dir = path.join(dest,id)
    if (stat(dir)) {
      folder(dir)
      ensure(known[id+'/SKILL.md'],'SKILL_CONFLICT','Unmanaged skill: '+dir)
    }
    for (const key of files) {
      const rel = id+'/'+key
      const file = path.join(dest,rel)
      let parent = dir
      for (const part of key.split('/').slice(0,-1)) {
        parent=path.join(parent,part)
        if (stat(parent)) folder(parent)
      }
      const bytes = fs.readFileSync(path.join(source,rel))
      next[rel] = hash(bytes)
      const old = stat(file)
      if (old) {
        ensure(old.isFile() && old.nlink === 1,'SKILL_PATH',rel)
        const current = hash(fs.readFileSync(file))
        if (current === next[rel]) continue
        ensure(current === known[rel], 'SKILL_CONFLICT','Local edits preserved: '+file)
      }
      updates.push({file,bytes,old})
    }
  }
  for (const {file,bytes,old} of updates) {
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,bytes,{flag:old?'w':'wx'})
  }
  if (JSON.stringify(known)!==JSON.stringify(next))
    fs.writeFileSync(ledger,JSON.stringify(next,null,2)+'\n',{flag:previous?'w':'wx'})
  return {dest,skills:report.length,changed:updates.length}
}

export function checkInstalled() {
  const report = validateSkills()
  folder(path.join(home,'.agents'))
  folder(target)
  for (const {id,files} of report) {
    const actual = collect(path.join(target,id))
    ensure(actual.join('|') === files.join('|'),'SKILL_SYNC','Unexpected resources under '+id)
    for (const key of files) ensure(fs.readFileSync(path.join(source,id,key)).equals(fs.readFileSync(path.join(target,id,key))),
      'SKILL_SYNC','Run npm run setup:skills to update '+id+'/'+key)
  }
  return report
}
