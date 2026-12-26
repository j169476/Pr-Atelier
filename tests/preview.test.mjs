import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { preview } from '../core/media.mjs'
import { workspace } from '../core/workspace.mjs'

const revision = 'a'.repeat(64)
const sequence = (ticksPerFrame = '10584000000', end = 88.875) => ({
  sequences: [{ id: 'A' }], active: { id: 'A', ticksPerFrame, end }
})

test('sequence frames use the inspected timebase and report the start, not the QE sample', async t => {
  const ws = workspace(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-frame-')))
  t.after(() => fs.rmSync(ws.root, { recursive: true, force: true }))
  const file = 'source.png'
  execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=blue:s=16x16',
    '-frames:v', '1', file], { cwd: ws.root, windowsHide: true, timeout: 20000 })
  for (const [frame, ticks, at] of [
    [0, '10584000000', 0], [752, '10584000000', 752 / 24], [2132, '10584000000', 2132 / 24],
    [1799, '8475667200', 1799 * 1001 / 30000]
  ]) {
    const host = async req => {
      if (req.action === 'inspect') return { state: sequence(ticks), revision }
      assert.equal(req.action, 'frame')
      assert.equal(req.revision, revision)
      assert.ok(req.at > at && req.at < at + Number(ticks) / 254016000000)
      fs.copyFileSync(ws.input(file), req.output)
      return { timecode: 'host-timecode' }
    }
    const { data, image } = await preview(ws, host, { frame })
    assert.deepEqual(data, { source: 'sequence', at, frame, revision, timecode: 'host-timecode' })
    assert.ok(image.length > 8)
  }
  const at = 31.333333
  const host = async req => {
    if (req.action === 'inspect') return { state: sequence(), revision }
    assert.equal(req.at, at)
    fs.copyFileSync(ws.input(file), req.output)
    return { timecode: '00:00:31:07' }
  }
  assert.deepEqual((await preview(ws, host, { at, revision })).data,
    { source: 'sequence', at, revision, timecode: '00:00:31:07' })
  assert.deepEqual((await preview(ws, assert.fail, { file, at: 0 })).data, { source: 'media', file, at: 0 })
  assert.deepEqual(fs.readdirSync(ws.root), [file])
})

test('invalid selectors, stale revisions and the exclusive end never dispatch a frame', async () => {
  for (const args of [{}, { frame: 0, at: 0 }, { frame: -1 }, { frame: 1.5 },
    { frame: 0, file: 'src.mp4' }, { file: 'src.mp4', at: 0, revision }]) {
    await assert.rejects(preview(null, assert.fail, args), { code: 'INVALID_ARGUMENT' })
  }
  for (const [state, args, code] of [
    [sequence(), { frame: 0, revision: 'b'.repeat(64) }, 'STALE'],
    [sequence(), { frame: 2133 }, 'RANGE'],
    [sequence('8475667200', 60.06), { frame: 1800 }, 'RANGE'],
    [sequence('0'), { frame: 0 }, 'TIME'],
    [{ ...sequence(), sequences: [] }, { frame: 0 }, 'RANGE']
  ]) {
    const host = async req => {
      assert.equal(req.action, 'inspect')
      return { state, revision }
    }
    await assert.rejects(preview(null, host, args), { code })
  }
})
