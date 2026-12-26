import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { contracts } from '../core/contracts.mjs'
import { encodeSrt, readSrt, prepareCaptions, writeSrt } from '../core/captions.mjs'
import { compareSaved } from '../core/caption-check.mjs'
import { validateStream, resolveNative, confirmEdit, guardEdits } from '../core/effects.mjs'
import { workspace } from '../core/workspace.mjs'
import bridge from '../apps/cep/bridge.cjs'

const revision = '1'.repeat(64)
const clip = { id: 'A', start: 2, end: 6, speed: 1, reversed: false }
const active = { ticksPerFrame: '10160640000', tracks: [{ kind: 'video', index: 2,
  clips: [clip, { id: 'B', start: 6, end: 9, sourceIn: 0 }], transitions: [] }] }
const binding = { clipId: 'A', component: 0, param: 0, effectRevision: revision }
const param = { keyframable: true, value: 100, keys: [{ at: 1, value: 100 }] }
const effect = p => ({ components: [{ params: [p] }] })
const check = (op, p = param) => validateStream({ ...binding, ...op }, effect(p), clip)

test('panel-only tools are discoverable but disabled on mock; read-only cannot plan', () => {
  const real = contracts({ backend: 'panel', write: true, preview: true })
  assert.equal(real.tools.length, 27)
  assert.equal(real.operations.length, 39)
  for (const key of ['pr_catalog','pr_effects','pr_captions','pr_transcribe','pr_caption_track','pr_curve','pr_speech_cut','pr_open_project']) {
    assert.ok(real.tools.find(t => t.name === key))
    assert.throws(() => contracts({ backend: 'mock', write: true }).validate(key, {}), { code: 'UNAVAILABLE' })
  }
  const operation = { op: 'setParam', ...binding, value: [0.5, 0.4] }
  real.validate('pr_plan', { revision, operations: [operation] })
  assert.throws(() => real.validate('pr_plan', { revision, operations: [{ ...operation, value: [1, 2, 3] }] }))
  assert.throws(() => contracts({ backend: 'panel' }).validate('pr_plan', {}), { code: 'UNAVAILABLE' })
  assert.throws(() => contracts({ backend: 'mock', write: true }).validate('pr_plan', { revision, operations: [operation] }))
})

test('parameter protection handles types, opaque streams and animation loss', () => {
  const op = { op: 'setParam', value: 75 }
  assert.throws(() => check(op), { code: 'ANIMATED' })
  check({ ...op, clearAnimation: true })
  assert.throws(() => check({ ...op, value: true }), { code: 'VALUE' })
  assert.throws(() => check(op, { ...param, truncated: true }), { code: 'PARAM' })
  assert.throws(() => check(op, { ...param, value: null }), { code: 'PARAM' })
  check({ ...op, value: [0.5, 0.4] }, { value: [0.5, 0.5], keys: [] })
})

test('key times are clip-relative, ordered, bounded and deletion is explicit', () => {
  const set = keys => check({ op: 'keyframes', mode: 'upsert', keys })
  set([{ at: 0, value: 20 }, { at: 4, value: 100 }])
  assert.throws(() => set([{ at: 4.01, value: 1 }]), { code: 'RANGE' })
  assert.throws(() => set([{ at: 1, value: 30 }, { at: 1, value: 50 }]), { code: 'RANGE' })
  assert.throws(() => set([{ at: 1 }]), { code: 'VALUE' })
  check({ op: 'keyframes', mode: 'remove', keys: [{ at: 1 }] })
  assert.throws(() => check({ op: 'keyframes', mode: 'remove', keys: [{ at: 3 }] }), { code: 'KEY' })
})

test('effects reject stale plans and conflicting writes to the same parameter', async () => {
  const op = { ...binding, op: 'setParam', value: 20, clearAnimation: true }
  const host = async () => ({ effectRevision: revision, effects: effect(param) })
  await assert.rejects(guardEdits(host, [op, op], { active }, revision), { code: 'CONFLICT' })
  await assert.rejects(guardEdits(host, [{ ...op, effectRevision: '2'.repeat(64) }], { active }, revision), { code: 'STALE' })
  const requests = []
  const changed = await bridge.dispatch(script => {
    const req = JSON.parse(script.slice('prAtelier('.length, -1))
    requests.push(req.action)
    return JSON.stringify(req.action === 'inspect' ? { active } : { effects: effect(param) })
  }, { action: 'execute', revision: bridge.revision({ active }), effectClipId: 'A', effectRevision: revision })
  assert.equal(changed.error.code, 'STALE')
  assert.deepEqual(requests, ['inspect', 'effects'])
})

test('QE transition duration and attachment must match the requested cut', () => {
  const op = { op: 'transition', name: '交叉溶解', edge: 'cut', frames: 20, clipId: 'A' }
  const plan = resolveNative(active, op)
  assert.equal(plan.track, 2)
  assert.ok(Math.abs(plan.start - 5.6) < 1e-6 && Math.abs(plan.end - 6.4) < 1e-6)
  const after = structuredClone(active)
  after.tracks[0].transitions.push({ name: op.name, start: 5.6, end: 6.4 })
  const result = { state: { active: after } }
  assert.equal(confirmEdit({ active }, result, plan).start, 5.6)
  assert.throws(() => resolveNative(after, op), { code: 'CONFLICT' })
  after.tracks[0].transitions[0].start = 6
  assert.throws(() => confirmEdit({ active }, result, plan), { code: 'UNCONFIRMED' })
  after.tracks[0].kind = 'audio'
  assert.throws(() => resolveNative(after, op), { code: 'HANDLES' })
  assert.throws(() => resolveNative(active, { ...op, clipId: 'B' }), { code: 'RANGE' })
})

test('SRT plan is non-mutating, supports Chinese multiline cues, blocks bad ranges and overwrites', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-sub-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const ws = workspace(dir)
  const cues = [{ start: 0.025, end: 1.25, text: '第一行\n第二行' }, { start: 1.3, end: 2, text: '你好，Pr' }]
  const op = { op: 'captions', file: '字幕.srt', offset: 0.2, cues }
  const target = prepareCaptions(op, { end: 3 }, ws, [])
  assert.equal(fs.existsSync(target.path), false)
  writeSrt(op, target)
  assert.deepEqual(readSrt(ws, op.file).cues, cues)
  assert.throws(() => writeSrt(op, target), { code: 'EEXIST' })
  const stamps = []
  prepareCaptions({ ...op, cues: undefined }, { end: 3 }, ws, stamps)
  assert.equal(stamps.length, 1)
  assert.throws(() => prepareCaptions({ ...op, cues: undefined }, { end: 2 }, ws, []), { code: 'RANGE' })
  assert.throws(() => encodeSrt([cues[0], cues[0]]), { code: 'SRT' })
  assert.throws(() => encodeSrt([{ ...cues[0], text: 'a\n\nb' }]), { code: 'SRT' })
  assert.throws(() => encodeSrt([{ ...cues[0], end: 0.0251 }]), { code: 'SRT' })
})

test('saved caption check follows sequence references and exposes one-frame drift', () => {
  const text = '中文'
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(Buffer.byteLength(text))
  const data = Buffer.concat([bytes, Buffer.from(text)]).toString('base64')
  const xml = '<Sequence ObjectUID="a"><Second ObjectRef="1"/></Sequence>' +
    '<DataTrackGroup ObjectID="1"><Track Index="0" ObjectURef="b"/><FrameRate>10160640000</FrameRate></DataTrackGroup>' +
    '<CaptionDataClipTrack ObjectUID="b"><TrackItem Index="0" ObjectRef="2"/></CaptionDataClipTrack>' +
    '<CaptionDataClipTrackItem ObjectID="2"><Start>0</Start><End>254016000000</End><BlockVectorItem Index="0" ObjectRef="3"/></CaptionDataClipTrackItem>' +
    '<Block ObjectID="3"><FormattedTextData BinaryHash="ab"/></Block>' +
    '<FormattedTextData BinaryHash="ab">' + data + '</FormattedTextData>'
  const cues = [{ start: 0, end: 1.04, text }]
  const r = compareSaved(xml, 'a', 0, cues, 0)
  assert.equal(r.positions[0].textConfirmed, true)
  assert.equal(r.positions[0].endDeltaFrames, -1)
  assert.equal(r.exact, false)
  assert.throws(() => compareSaved(xml, 'a', 1, cues, 0), { code: 'CAPTION_TRACK' })
  assert.throws(() => compareSaved(xml, 'c', 0, cues, 0), { code: 'UNSAVED' })
})
