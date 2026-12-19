import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { connect } from './client.mjs'
import { testPlate } from './test-media.mjs'
import { panel } from '../adapters/panel.mjs'
import { workDir } from '../core/installation.mjs'

const id = 'Pr-Atelier-Voice-' + Date.now()
const dest = suffix => path.join(workDir, id + suffix)
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const lines = ['大家好，欢迎来到视频剪辑工作室。', '今天我们一起学习，如何添加中文字幕。']
const controls = [0.32, 0.12, 0.64, 0.94]
const media = id + '-source.mp4', file = id + '.srt', edited = id + '-edited.prproj'
const { client, ok, call } = await connect(['--backend','panel','--root',workDir,'--write','--preview'])
const read = () => ok('pr_inspect')
let expected = 'Pr-Atelier-Test.prproj'
async function submit(operations, tool = 'pr_plan') {
  const current = await read()
  assert.equal(current.project.name, expected)
  const { revision, planId } = await ok(tool, { revision: current.revision, ...(Array.isArray(operations) ? { operations } : operations) })
  const result = await ok('pr_apply', { revision, planId })
  assert.equal((await ok('pr_verify', { jobId: result.jobId })).matches, true)
  console.log('OK', operations[0]?.op || tool, result.after.project)
  return result
}
function fixtures() {
  const tmp = fs.mkdtempSync(path.join(workDir, '.voice-'))
  try {
    const plate = path.join(tmp, 'plate.mp4')
    const a = path.join(tmp, 'a.wav'), b = path.join(tmp, 'b.wav')
    testPlate(plate, false, true)
    execFileSync('powershell.exe', ['-NoProfile','-File',path.join(import.meta.dirname,'synthetic-speech.ps1'),a,b,...lines], { windowsHide: true })
    execFileSync('ffmpeg', ['-v','error','-n','-stream_loop','2','-i',plate,'-i',a,'-i',b,
      '-filter_complex','[1:a]adelay=400:all=1[a];[2:a]adelay=5600:all=1[b];[a][b]amix=inputs=2:duration=longest:normalize=0,apad[ab]',
      '-map','0:v','-map','[ab]','-ar','48000','-ac','2','-c:v','copy','-t','12','-c:a','aac',dest('-source.mp4')], { windowsHide: true })
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
}
function analytic(x) {
  const cubic = (t,a,b) => 3*t*(1-t)*((1-t)*a+t*b)+t**3
  let lo = 0, hi = 1
  for (let i = 0; i < 50; i++) {
    const t = (lo + hi) / 2
    if (cubic(t, controls[0], controls[2]) < x) lo = t
    else hi = t
  }
  return 100 + 16 * cubic(lo, controls[1], controls[3])
}
async function frame(at, suffix) {
  const r = await call('pr_preview', { revision: (await read()).revision, at })
  assert.equal(r.content[1]?.type, 'image', r.content[0].text)
  fs.writeFileSync(dest(suffix + '.png'), Buffer.from(r.content[1].data,'base64'), { flag:'wx' })
}
function colorCount(at, color) {
  const raw = execFileSync('ffmpeg', ['-v','error','-ss',String(at),'-i',dest('.mp4'),'-frames:v','1',
    '-vf','crop=780:94:250:626','-pix_fmt','rgb24','-f','rawvideo','pipe:1'], { windowsHide: true })
  const rgb = Buffer.from(color.slice(1),'hex')
  let count = 0
  for (let i = 0; i < raw.length; i += 3) {
    if (rgb.every((c,j) => Math.abs(c - raw[i+j]) < 32)) count++
  }
  return count
}
try {
  const { state } = await panel()({ action:'inspect' })
  assert.equal(path.relative(workDir, state.project?.path || ''), expected, 'Open scripts/demo.mjs --open first.')
  assert.equal(state.items.length, 7)
  const caps = await ok('pr_capabilities')
  assert.equal(caps.connection.panelVersion, '0.4.0')
  assert.ok(caps.speech.installed && caps.speech.sequencePreset)
  fixtures()
  await submit({ file: id + '.prproj' }, 'pr_checkpoint')
  expected = id + '.prproj'
  await submit([{ op:'import', files:[media] }])
  const item = (await read()).items.find(it => it.name === media)
  await submit([{ op:'sequence', name:'Pr Atelier 03 · Voice ' + id.slice(-6), itemIds:[item.id] }])
  const { active } = await read()
  const clipId = active.tracks[0].clips[0].id
  const get = at => ok('pr_effects',{ clipId, at })
  const effects = await get(0)
  const component = effects.components.find(c => c.matchName === 'AE.ADBE Motion').index
  const binding = { clipId, component, param:1 }
  await submit([{ ...binding, op:'keyframes', effectRevision:effects.effectRevision, mode:'upsert',
    keys:[{ at:0, value:100 },{ at:10, value:116 }] },{ op:'save' }])
  const speech = await ok('pr_transcribe',{ revision:(await read()).revision, language:'zh' })
  const source = await ok('pr_transcribe',{ file:media })
  assert.equal(source.language,'zh')
  const plain = s => s.replace(/[\s\p{P}]/gu,'')
  for (const transcript of [speech, source]) assert.deepEqual(transcript.cues.map(c => plain(c.text)), lines.map(plain))
  console.log('ASR', speech.cues)
  await submit([{ op:'captions', file, cues:speech.cues }])
  await submit([{ op:'seek', at:2.4 }, { op:'save' }])
  const track = () => ok('pr_caption_track',{ track:0 })
  const before = await track()
  const original = hash(dest('.prproj'))
  const srtHash = hash(dest('.srt'))
  assert.equal(before.savedRevision, original)
  assert.deepEqual(before.cues.map(c => c.text), speech.cues.map(c => c.text))
  const curve = await ok('pr_curve',binding)
  assert.equal(curve.keys.length,2)
  await frame(2.4,'-before')
  const style = { font:'MicrosoftYaHei-Bold', fontSize:58, fill:'#FFCA4A' }
  const captions = [{ track:0, index:0, text:'大家好，欢迎来到视频剪辑工作室', end:4.2, style },
    { track:0, index:1, text:'今天一起学习如何添加中文字幕', style:{ ...style, fontSize:62, fill:'#68F1D8' } }]
  const curves = [{ ...binding, effectRevision:curve.effectRevision, from:0, to:10, controls }]
  await submit([{ op:'editSaved', file:edited, savedRevision:original, captions, curves }])
  expected = edited
  const after = await track()
  assert.equal(after.uid,before.uid)
  assert.equal(after.cues.length,2)
  for (const [i,c] of after.cues.entries()) {
    assert.equal(c.id,before.cues[i].id)
    assert.equal(c.blockId,before.cues[i].blockId)
    assert.equal(c.text,captions[i].text)
    assert.deepEqual(c.style,captions[i].style)
  }
  assert.equal(after.cues[0].end,4.2)
  assert.equal(hash(dest('.prproj')), original)
  assert.equal(hash(dest('.srt')), srtHash)
  assert.ok((await ok('pr_captions',{ file, savedTrack:0 })).comparison.positions.every(p => !p.textConfirmed))
  const updated = await ok('pr_curve',binding)
  assert.equal(updated.keys.length,2)
  await submit([{ op:'save' }])
  const persisted = await track()
  assert.equal(persisted.uid,after.uid)
  assert.deepEqual(persisted.cues.map(({ text, start, end, style }) => ({ text,start,end,style })),
    after.cues.map(({ text, start, end, style }) => ({ text,start,end,style })))
  const persistedKeys = (await ok('pr_curve',binding)).keys
  assert.deepEqual(persistedKeys,updated.keys)
  const samples = []
  for (const at of [1,2.5,5,7.5,9]) {
    const actual = (await get(at)).components[component].params[1].value
    const target = analytic(at / 10)
    samples.push({ at, actual, target, error:Math.abs(target-actual) })
    assert.ok(samples.at(-1).error < 0.001)
  }
  await frame(2.4,'-gold')
  await frame(7.2,'-mint')
  await submit({ format:'mp4', file:id + '.mp4' },'pr_export')
  const video = await ok('pr_media',{ file:id + '.mp4' })
  assert.ok(video.streams.some(s => s.codec_name === 'h264') && video.streams.some(s => s.codec_name === 'aac'))
  assert.ok(Math.abs(Number(video.format.duration)-12) < 0.05)
  const colors = { gold:colorCount(2.4,style.fill), extended:colorCount(4.12,style.fill),
    gap:colorCount(4.52,style.fill), mint:colorCount(7.2,captions[1].style.fill) }
  console.log({ colors, samples })
  assert.ok(colors.gold > 1000 && colors.extended > 1000 && colors.gap < 100 && colors.mint > 1000)
  const report = { id, version:state.version, lines, source, speech, before, after, persisted, curve, updated, persistedKeys, controls, samples, colors, video }
  fs.writeFileSync(dest('.json'), JSON.stringify(report,null,2), { flag:'wx' })
  console.log('PASS', id)
} finally { await client.close() }
