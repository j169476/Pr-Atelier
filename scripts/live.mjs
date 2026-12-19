import assert from 'node:assert/strict'
import path from 'node:path'
import { panel } from '../adapters/panel.mjs'
import { connect } from './client.mjs'
import { workDir } from '../core/installation.mjs'

const { client, ok, call } = await connect(['--backend', 'panel', '--root', workDir, '--write', '--preview'])
const inspect = () => ok('pr_inspect')
const stamp = Date.now()
const demo = 'Pr-Atelier-Test.prproj'
const copy = 'cut-' + stamp + '.prproj'
let expected = demo
async function commit(operations, tool = 'pr_plan') {
  const current = await inspect()
  assert.equal(current.project?.name, expected)
  const plan = await ok(tool, { revision: current.revision, ...(tool === 'pr_plan' ? { operations } : operations) })
  const args = { planId: plan.planId, revision: current.revision }
  const result = await ok('pr_apply', args)
  console.log(tool, operations, result.after, result.files)
  assert.equal((await ok('pr_job', { jobId: plan.planId })).phase, 'done')
  assert.equal((await ok('pr_apply', args)).replay, true)
  assert.equal((await ok('pr_verify', { jobId: plan.planId })).matches, true)
}
try {
  console.log(await ok('pr_capabilities'))
  const check = await panel()({ action: 'inspect' })
  assert.equal(path.relative(workDir, check.state.project?.path || ''), demo, 'Open the dedicated demo project first.')
  const initial = await inspect()
  assert.equal(check.revision, initial.revision)
  assert.equal(initial.project?.name, demo, 'Open the clean demo project created by scripts/demo.mjs')
  assert.equal(initial.summary.items, 7)
  const media = await ok('pr_media', { file: 'testsrc.mp4' })
  assert.equal(media.streams[0].width, 640)
  const frame = await call('pr_preview', { file: 'testsrc.mp4', at: 1 })
  assert.equal(frame.content[1]?.type, 'image', frame.content[0].text)
  await commit({ file: copy }, 'pr_checkpoint')
  expected = copy
  await commit([{ op: 'import', files: ['testsrc.mp4'] }])
  const itemId = (await inspect()).items.find(i => i.name === 'testsrc.mp4').id
  await commit([{ op: 'sequence', itemIds: [itemId], name: 'Pr Atelier 测试' }])
  await commit([{ op: 'marker', at: 1, name: '节拍', comments: 'MCP 验收' },
    { op: 'range', start: 0.4, end: 3.2 }, { op: 'seek', at: 1.2 }, { op: 'save' }])
  const timeline = await inspect()
  assert.equal(timeline.active.markers[0].name, '节拍')
  assert.equal(timeline.active.inPoint, 0.4)
  assert.equal(timeline.active.outPoint, 3.2)
  assert.ok(Math.abs(timeline.active.playhead - 1.2) < 0.05)
  const preview = await call('pr_preview', { revision: timeline.revision, at: 1 })
  assert.equal(preview.content[1]?.type, 'image', preview.content[0].text)
  console.log('Timeline preview:', preview.structuredContent)
  await commit({ file: 'cut-' + stamp + '.xml', format: 'xml' }, 'pr_export')
  await commit({ file: 'cut-' + stamp + '.mp4', format: 'mp4' }, 'pr_export')
  const output = await ok('pr_media', { file: 'cut-' + stamp + '.mp4' })
  assert.ok(output.streams.some(s => s.codec_name === 'h264' && s.width === 640 && s.height === 360))
  assert.ok(output.streams.some(s => s.codec_name === 'aac'))
  assert.ok(Math.abs(Number(output.format.duration) - 4) <= 0.05)
  console.log('Live MCP test passed.')
} finally {
  await client.close()
}
