import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { connect } from './client.mjs'
import { testPlate } from './test-media.mjs'
import { panel } from '../adapters/panel.mjs'
import { workDir } from '../core/installation.mjs'

const { ok, call, client } = await connect(['--backend', 'panel', '--root', workDir, '--write', '--preview'])
const read = () => ok('pr_inspect')
const id = 'Pr-Atelier-FX-' + Date.now()
const local = file => path.join(workDir, file)
let expected = 'Pr-Atelier-Test.prproj'
const results = []
async function plan(actions, tool = 'pr_plan') {
  const current = await read()
  assert.equal(current.project?.name, expected)
  return ok(tool, { revision: current.revision, ...(tool === 'pr_plan' ? { operations: actions } : actions) })
}
async function commit(actions, tool) {
  const { planId, revision } = await plan(actions, tool)
  const r = await ok('pr_apply', { planId, revision })
  assert.equal((await ok('pr_verify', { jobId: r.jobId })).matches, true)
  const evidence = r.edits.length ? r.edits : r.files
  console.log(tool || actions[0].op, JSON.stringify(evidence))
  results.push({ operation: tool || actions[0].op, evidence })
  return r
}
const effects = (clipId, at = 0) => ok('pr_effects', { clipId, at })
const localized = async (kind, candidates) => {
  const { names } = await ok('pr_catalog', { kind })
  const name = candidates.find(n => names.includes(n))
  assert.ok(name, 'Missing native entry: ' + candidates.join(' / '))
  return name
}
const close = (x, y) => assert.ok(Math.abs(x - y) < 0.001, x + ' != ' + y)
const key = (at, value) => ({ at, value, interpolation: 'linear' })
try {
  const check = await panel()({ action: 'inspect' })
  assert.equal(path.relative(workDir, check.state.project?.path || ''), expected, 'Open scripts/demo.mjs --open first')
  assert.equal(check.state.items.length, 7)
  const caps = await ok('pr_capabilities')
  assert.equal(caps.connection.panelVersion, '0.4.0')
  const blur = await localized('videoEffect', ['高斯模糊','Gaussian Blur'])
  const dissolve = await localized('videoTransition', ['交叉溶解','Cross Dissolve'])
  const power = await localized('audioTransition', ['恒定功率','Constant Power'])
  const files = [id + '-A.mp4', id + '-B.mp4']
  for (const [i, file] of files.entries()) testPlate(local(file), !!i)
  await commit({ file: id + '.prproj' }, 'pr_checkpoint')
  expected = id + '.prproj'
  await commit([{ op: 'import', files }])
  const items = (await read()).items
  const itemIds = files.map(file => items.find(i => i.name === file).id)
  await commit([{ op: 'sequence', itemIds, name: 'Pr Atelier 02 · ' + id.slice(-6) }])
  const { active } = await read()
  close(active.end, 8)
  const [a, b] = active.tracks[0].clips.map(c => c.id)
  const audio = active.tracks.find(t => t.kind === 'audio').clips
  await commit([{ op: 'addEffect', clipId: a, name: blur }])
  const first = await effects(a)
  const gaussian = first.components.find(c => c.name === blur)
  const motion = first.components.find(c => c.matchName === 'AE.ADBE Motion')
  const base = { clipId: a, component: gaussian.index, param: 0, effectRevision: first.effectRevision }
  const stale = await plan([{ ...base, op: 'setParam', value: 1 }])
  const staticJob = await commit([{ ...base, op: 'setParam', value: 18 }])
  close((await effects(a)).components[gaussian.index].params[0].value, 18)
  const rejected = await call('pr_apply', { planId: stale.planId, revision: stale.revision })
  assert.equal(rejected.structuredContent.code, 'STALE')
  const animated = { ...base, op: 'keyframes', mode: 'upsert', effectRevision: staticJob.effectRevision }
  const keys = await commit([
    { ...animated, keys: [key(0, 28), key(1.6, 0)] },
    { ...animated, component: motion.index, param: 1, keys: [key(0, 100), key(2, 108), key(3.6, 116)] }
  ])
  assert.equal((await ok('pr_verify', { jobId: staticJob.jobId })).effectsMatch, false)
  close((await effects(a, 0.8)).components[gaussian.index].params[0].value, 14)
  const edit = { ...animated, component: motion.index, param: 1, effectRevision: keys.effectRevision }
  const updated = await commit([{ ...edit, keys: [key(2, 110)] }])
  close((await effects(a, 2)).components[motion.index].params[1].value, 110)
  await commit([{ ...edit, effectRevision: updated.effectRevision, mode: 'remove', keys: [{ at: 2 }] }])
  close((await effects(a, 1.8)).components[motion.index].params[1].value, 108)
  const second = await effects(b)
  const m = second.components.find(c => c.matchName === 'AE.ADBE Motion').index
  const secondBase = { clipId: b, component: m, effectRevision: second.effectRevision }
  await commit([
    { ...secondBase, op: 'setParam', param: 0, value: [0.505, 0.5] },
    { ...secondBase, op: 'keyframes', param: 1, mode: 'upsert', keys: [key(0, 116), key(3.6, 102)] }
  ])
  close((await effects(b, 1.8)).components[m].params[1].value, 109)
  for (const [clipId, edge, name, frames] of [[a, 'start', dissolve, 8], [a, 'cut', dissolve, 20],
    [b, 'end', dissolve, 10], [audio[0].id, 'start', power, 10], [audio[1].id, 'end', power, 10]]) {
    await commit([{ op: 'transition', clipId, edge, name, frames }])
  }
  const file = id + '.srt'
  const cues = [
    { start: 0.48, end: 3.32, text: '高斯模糊逐渐消退，画面缓缓推近。' },
    { start: 3.4, end: 4.6, text: '交叉溶解 · 20 帧' },
    { start: 4.68, end: 7.4, text: '镜头拉远，声音淡出。' }
  ]
  await commit([{ op: 'captions', file, cues }])
  assert.deepEqual((await ok('pr_captions', { file })).cues, cues)
  await commit([{ op: 'seek', at: 2.4 }, { op: 'save' }])
  const { comparison } = await ok('pr_captions', { file, savedTrack: 0 })
  console.log('Saved subtitles', JSON.stringify(comparison))
  assert.equal(comparison.count, cues.length)
  assert.ok(comparison.positions.every(p => p.textConfirmed && Math.abs(p.startDeltaFrames) <= 1 && Math.abs(p.endDeltaFrames) <= 1))
  const xml = gunzipSync(fs.readFileSync(local(expected))).toString()
  const timing = [...xml.matchAll(/<CaptionDataClipTrackItem [^>]+>([\s\S]*?)<\/CaptionDataClipTrackItem>/g)].map(([, block]) =>
    ['Start','End'].map(tag => Number(block.match(new RegExp('<' + tag + '>([0-9]+)<'))[1]) / 254016000000))
  assert.match(xml, /<CaptionDataClipTrack /)
  assert.equal(timing.length, cues.length)
  for (const cue of cues) assert.ok(timing.some(([start, end]) => Math.abs(start - cue.start) < 0.041 && Math.abs(end - cue.end) < 0.041))
  const final = await read()
  for (const at of [0.56, 2.4, 4, 6.2]) {
    const frame = await call('pr_preview', { revision: final.revision, at })
    assert.equal(frame.content[1]?.type, 'image', frame.content[0].text)
    fs.writeFileSync(local(id + '-' + at + '.png'), Buffer.from(frame.content[1].data, 'base64'), { flag: 'wx' })
  }
  const mp4 = id + '.mp4'
  await commit({ file: mp4, format: 'mp4' }, 'pr_export')
  const media = await ok('pr_media', { file: mp4 })
  assert.ok(media.streams.some(s => s.codec_name === 'h264' && s.width === 1280 && s.height === 720))
  assert.ok(media.streams.some(s => s.codec_name === 'aac'))
  assert.ok(Math.abs(Number(media.format.duration) - 8) < 0.05)
  const report = { id, results, timing, comparison, media, tracks: final.active.tracks.filter(t => t.clips.length) }
  fs.writeFileSync(local(id + '.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
  console.log('PASS:', local(mp4))
} finally {
  await client.close()
}
