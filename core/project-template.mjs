import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { ensure, fault } from './errors.mjs'
import { fingerprint } from './workspace.mjs'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')

// Offline staging is deliberately separate from app.newProject. Never dispatch
// a command to Premiere, change the active project, or invent a new document ID.
export function stageTemplate(ws, { file, template, templateSha256, launch }, signal) {
  ensure(!launch, 'INVALID_ARGUMENT', 'A template only prepares a file. Omit launch or set it to false.')
  const src = ws.project(template)
  const dest = ws.output(file, 'prproj')
  const stamp = fingerprint(src)
  ensure(fs.statSync(src).size <= 32 * 1024 ** 2, 'SIZE', 'Use a small saved empty workspace project.')
  const bytes = fs.readFileSync(src)
  const sha256 = digest(bytes)
  ensure(!templateSha256 || templateSha256 === sha256, 'STALE', 'Template hash changed.')
  let xml
  try { xml = gunzipSync(bytes, {maxOutputLength:128 * 1024 ** 2}).toString('utf8') }
  catch { throw fault('TEMPLATE', 'Expected a gzip-compressed Premiere project.') }
  ensure(/^\s*(?:<\?xml[^>]*>\s*)?<PremiereData\s[^>]*>/.test(xml) &&
    /<\/PremiereData>\s*$/.test(xml) && /<Project\s+ObjectID="/.test(xml) &&
    /<RootProjectItem\s+ObjectUID="/.test(xml) && !/<!DOCTYPE/i.test(xml),
    'TEMPLATE', 'Unrecognized Premiere project structure.')
  ensure(!/<(?:Sequence|ClipProjectItem|MasterClip|Media|FilePath|ActualMediaFilePath)(?:\s|\/?>)/i.test(xml),
    'TEMPLATE_CONTENT', 'Use a saved empty template without clips, media or sequences.')
  ensure(fingerprint(ws.project(template)) === stamp && digest(fs.readFileSync(src)) === sha256,
    'STALE','Saved template changed during staging.')
  ws.output(file,'prproj')
  signal?.throwIfAborted()
  try {
    fs.writeFileSync(dest,bytes,{ flag:'wx', mode:0o600, flush:true })
  } catch (err) {
    if (err.code === 'EEXIST') throw fault('EXISTS','Choose a new project path.')
    throw fault('UNCONFIRMED','Writing the template copy failed. Check for a partial file before retrying.')
  }
  try {
    ensure(digest(fs.readFileSync(ws.project(file))) === sha256, 'OUTPUT', 'Saved copy changed.')
  } catch { throw fault('UNCONFIRMED','Check the new workspace file before retrying.') }
  return {prepared:true, native:false, launched:false, opened:false, template,
    file:{file, bytes:bytes.length, sha256}, identity:'copied',
    nextStep:'The saved template and copy share IDs. Verify the path with pr_open_project in an empty session.'}
}
