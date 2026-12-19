import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { installSkills, validateSkills } from '../core/skill-files.mjs'
import { foundation } from '../core/skill-catalog.mjs'

function temp(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-skills-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  return dir
}
test('L0 discovery metadata and bilingual contracts validate. Installation is repeatable and preserves local edits',t=>{
  const dir=temp(t)
  const original=installSkills(dir)
  assert.equal(original.skills,13)
  assert.equal(original.changed,32)
  assert.equal(installSkills(dir).changed,0)
  assert.deepEqual(validateSkills(original.dest).map(x=>x.id),foundation)
  const local=path.join(original.dest,'pr-audio','SKILL.md')
  fs.appendFileSync(local,'\nLocal addition.')
  assert.throws(()=>installSkills(dir),{code:'SKILL_CONFLICT'})
  assert.ok(fs.readFileSync(local,'utf8').endsWith('Local addition.'))
})
test('an unrelated skill using a reserved ID blocks the installation before any copies',t=>{
  const dir=temp(t)
  const parent=path.join(dir,'.agents','skills')
  fs.mkdirSync(path.join(parent,'pr-recovery'),{recursive:true})
  assert.throws(()=>installSkills(dir),{code:'SKILL_CONFLICT'})
  assert.deepEqual(fs.readdirSync(parent),['pr-recovery'])
})
test('unknown tools, misspelled operations, stale links, non-English or verbose entry points fail validation',t=>{
  const {dest}=installSkills(temp(t))
  const entry=path.join(dest,'pr-workbench','SKILL.md')
  const initial=fs.readFileSync(entry,'utf8')
  for (const [extra,code] of [['pr_magic','SKILL_TOOL'],['\x60trimmEnd\x60','SKILL_TERM'],['\x60effectRevison\x60','SKILL_TERM'],
    ['[missing](../no.md)','SKILL_LINK'],['中文','SKILL_LANGUAGE'],['slow '.repeat(300),'SKILL_LENGTH']]) {
    fs.writeFileSync(entry,initial+'\n'+extra)
    assert.throws(()=>validateSkills(dest),{code})
  }
})
