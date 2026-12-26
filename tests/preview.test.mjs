import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { preview } from '../core/media.mjs'
import { workspace } from '../core/workspace.mjs'
import { createSession } from '../core/session.mjs'

const revision = 'a'.repeat(64)
const sequence = (ticksPerFrame = '10584000000', end = 88.875) => ({
  sequences: [{ id: 'A' }], active: { id: 'A', ticksPerFrame, end }
})
const tiny = { width:16, height:16 }
const original = { sourceSize:tiny, frameSize:tiny, imageSize:tiny, scale:{ x:1, y:1 } }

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
    assert.deepEqual(data, { source: 'sequence', at, frame, revision, timecode: 'host-timecode', ...original })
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
    { source: 'sequence', at, revision, timecode: '00:00:31:07', ...original })
  assert.deepEqual((await preview(ws, assert.fail, { file, at: 0 })).data, { source: 'media', file, at: 0, ...original })
  assert.deepEqual(fs.readdirSync(ws.root), [file])
})

const hd = { width:1920, height:1080 }
const half = { width:960, height:540 }
const crop = { x:501, y:275, width:3, height:3 }
function fixture(t, size = hd) {
  const ws = workspace(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-pixel-')))
  t.after(() => fs.rmSync(ws.root, { recursive:true, force:true }))
  const file = 'source.png'
  const ffmpeg = (args, input) => execFileSync('ffmpeg', ['-v','error','-nostdin', ...args],
    { cwd:ws.root, windowsHide:true, timeout:20000, input })
  ffmpeg(['-f','lavfi','-i',`color=black:s=${size.width}x${size.height},format=rgb24,` +
    'drawbox=x=502:y=276:w=1:h=1:color=white:t=fill','-frames:v','1',file])
  const state = sequence('4233600000', 160)
  Object.assign(state.active, hd)
  const host = async req => {
    if (req.action === 'inspect') return { state, revision }
    assert.equal(req.action, 'frame')
    fs.copyFileSync(ws.input(file), req.output)
    return { timecode:'00:02:34:30' }
  }
  return { ws, host, file, ffmpeg }
}

test('frame 9270 reports half scale and a native crop retains the exact one-pixel mark', async t => {
  const { ws, host, file, ffmpeg } = fixture(t)
  const { invoke } = createSession({ backend:'panel', preview:true, ws, host })
  for (const args of [{ frame:9270 }, { file, at:0 }]) {
    const { data, image } = await invoke('pr_preview', args)
    assert.equal(data.status, 'ok')
    assert.deepEqual(data.sourceSize, hd)
    assert.deepEqual(data.frameSize, hd)
    assert.deepEqual(data.imageSize, half)
    assert.deepEqual(data.scale, { x:0.5, y:0.5 })
    assert.equal(image.readUInt32BE(16), 960)
    if (args.frame) {
      assert.equal(data.frame, 9270)
      assert.equal(data.at, 154.5)
      assert.equal(data.timecode, '00:02:34:30')
    }
    const result = await invoke('pr_preview', { ...args, crop })
    assert.deepEqual(result.data.scale, { x:1, y:1 })
    assert.deepEqual(result.data.crop, crop)
    assert.deepEqual(result.data.imageSize, { width:3, height:3 })
    const pixels = ffmpeg(['-i','pipe:0','-f','rawvideo','-pix_fmt','gray','pipe:1'], result.image)
    assert.deepEqual([...pixels], [0,0,0,0,255,0,0,0,0])
  }
  const error = await invoke('pr_preview', { file, at:0, crop:{ ...crop, x:1918 } })
  assert.equal(error.data.code, 'RANGE')
  assert.deepEqual(error.data.detail.sourceSize, hd)
  assert.equal(error.image, undefined)
  assert.ok(!fs.readdirSync(ws.root).some(name => name.startsWith('.preview-')))
})

test('a half-size Premiere capture cannot be promoted to a native crop', async t => {
  const { ws, host, file } = fixture(t, half)
  const { data } = await preview(ws, host, { frame:9270 })
  assert.deepEqual(data.sourceSize, hd)
  assert.deepEqual(data.frameSize, half)
  assert.deepEqual(data.imageSize, half)
  assert.deepEqual(data.scale, { x:0.5, y:0.5 })
  await assert.rejects(preview(ws, host, { frame:9270, crop }),
    { code:'RESOLUTION', detail:{ sourceSize:hd, frameSize:half } })
  assert.deepEqual(fs.readdirSync(ws.root), [file])
})

test('rotated 4:2:0 footage uses display coordinates, including odd origins and the final pixel', async t => {
  const { ws, file, ffmpeg } = fixture(t)
  ffmpeg(['-i',file,'-c:v','libx264','-qp','0','-pix_fmt','yuv420p','clip.mp4'])
  ffmpeg(['-display_rotation:v:0','90','-i','clip.mp4','-c','copy','portrait.mp4'])
  const args = { file:'portrait.mp4', at:0 }
  const { data } = await preview(ws, assert.fail, args)
  assert.deepEqual(data.sourceSize, { width:1080, height:1920 })
  assert.deepEqual(data.imageSize, { width:304, height:540 })
  assert.deepEqual(data.scale, { x:304/1080, y:540/1920 })
  const pixel = async (x, y) => {
    const { image } = await preview(ws, assert.fail, { ...args, crop:{ x, y, width:1, height:1 } })
    return [...ffmpeg(['-i','pipe:0','-f','rawvideo','-pix_fmt','gray','pipe:1'], image)]
  }
  assert.deepEqual(await pixel(276, 1417), [255])
  assert.deepEqual(await pixel(1079, 1919), [0])
})

test('invalid crops fail before dispatch and a sequence must have known bounds', async () => {
  const { invoke } = createSession({ backend:'panel', preview:true, host:assert.fail })
  for (const bad of [null, {}, { ...crop, x:-1 }, { ...crop, y:0.5 }, { ...crop, height:0 },
    { ...crop, width:1025 }, { ...crop, height:1025 }, { ...crop, zoom:2 }]) {
    assert.equal((await invoke('pr_preview', { frame:0, crop:bad })).data.code, 'INVALID_ARGUMENT')
  }
  const state = sequence()
  const host = async req => {
    assert.equal(req.action, 'inspect')
    return { state, revision }
  }
  await assert.rejects(preview(null, host, { at:0, crop }), { code:'RESOLUTION' })
  Object.assign(state.active, hd)
  await assert.rejects(preview(null, host, { frame:0, crop:{ ...crop, y:1079 } }), { code:'RANGE' })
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
