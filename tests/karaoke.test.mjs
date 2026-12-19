import test from 'node:test'
import assert from 'node:assert/strict'
import { karaoke } from '../core/karaoke.mjs'
import { encodeSrt } from '../core/captions.mjs'

const cue = (text, start = 0, end = 1) => ({ text, start, end })
const frame = 1 / 25
const activeText = steps => steps.map(s => s.runs.find(r => r.fill === '#FFCA4A')?.text)
function verify(steps, frameSeconds = frame) {
  for (const [i, step] of steps.entries()) {
    assert.ok(step.runs.length >= 1 && step.runs.length <= 3)
    assert.equal(step.runs.map(r => r.text).join(''), step.text)
    for (const [j, run] of step.runs.entries()) {
      assert.ok(run.text && /^#[0-9A-F]{6}$/.test(run.fill))
      if (j) assert.notEqual(run.fill, step.runs[j - 1].fill)
    }
    for (const time of [step.start, step.end]) {
      const n = time / frameSeconds
      assert.ok(Math.abs(n - Math.round(n)) < 1e-8)
    }
    assert.ok(step.end >= step.start + frameSeconds - 1e-9)
    if (i) assert.ok(step.start >= steps[i - 1].end)
  }
  assert.doesNotThrow(() => encodeSrt(steps))
}

test('current character retains unchanged graphemes, punctuation, spaces and original line', () => {
  const text = '“你，好！” e\u0301👩🏽‍💻。'
  const steps = karaoke({ cues:[cue(text,0.2,1.2)] },frame)
  assert.deepEqual(activeText(steps),['“你，','好！” ','e\u0301','👩🏽‍💻。'])
  assert.ok(steps.every(s => s.text === text))
  assert.deepEqual(steps.map(s => Math.round(s.start / frame)),[5,11,18,24])
  assert.equal(steps.at(-1).end,1.2)
  verify(steps)
})

test('progressive color runs restart each cue and preserve absolute gaps', () => {
  const steps = karaoke({ cues:[cue('欢迎，大家！',1,2),cue('你好',4,4.5)],mode:'progressive' },frame)
  assert.deepEqual(activeText(steps),['欢','欢迎，','欢迎，大','欢迎，大家！','你','你好'])
  assert.equal(steps[3].end,2)
  assert.equal(steps[4].start,4)
  assert.ok(steps.every(s => s.runs.length <= 2))
  verify(steps)
})

test('Whisper multi-character words use absolute onsets despite edited punctuation', () => {
  const words = [cue(' 大家',2,2.4),cue('好,',2.4,2.7),cue(' 欢迎',3.2,4),cue('!',4,4)]
  const cues = [cue('大家好，欢迎！',2,4)]
  const steps = karaoke({ cues, words, baseColor:'#b0c0da', activeColor:'#ffa000' },frame)
  assert.deepEqual(steps.map(s => Math.round(s.start / frame)),[50,55,60,80,90])
  assert.deepEqual(steps[2].runs,[
    {text:'大家',fill:'#B0C0DA'}, {text:'好，',fill:'#FFA000'}, {text:'欢迎！',fill:'#B0C0DA'}
  ])
  verify(steps)
})

test('zero-duration words, missing anchors and short words never produce empty cues', () => {
  const cues = [cue('一二三四五',0,1)]
  const words = [cue('一',0,0.2),cue('二',0.2,0.2),cue('四',0.6,0.61),cue('五',0.61,1)]
  const steps = karaoke({ cues, words },frame)
  assert.deepEqual(steps.map(s => Math.round(s.start / frame)),[0,5,10,15,16])
  verify(steps)
  const zero = karaoke({ cues,words:[cue('一二三四五',0,0)] },frame)
  assert.deepEqual(zero,karaoke({ cues },frame))
  const tight = karaoke({ cues:[cue('你好世界',0,0.16)], words:[cue('你好',0,0.15),cue('世界',0.15,0.16)] },frame)
  assert.deepEqual(tight.map(s => Math.round(s.start / frame)),[0,1,2,3])
  verify(tight)
})

test('half-frame rounding and fractional frame rates stay consistent at adjoining cue boundaries', () => {
  const steps = karaoke({ cues:[cue('起',0,0.58),cue('点',0.58,1)] },frame)
  assert.equal(steps[1].start,0.6)
  assert.equal(steps[0].end,steps[1].start)
  const ntsc = 1001/30000
  const later = karaoke({ cues:[cue('高清',301.17,302.36),cue('剪辑',302.36,303.01)] },ntsc)
  verify(later,ntsc)
  assert.equal(later[1].end,later[2].start)
})

test('identical colors coalesce, exactly 500 steps work and larger sets fail', () => {
  const steps = karaoke({ cues:[cue('字'.repeat(500),0,20)],baseColor:'#ffca4a' },frame)
  assert.equal(steps.length,500)
  assert.ok(steps.every(step => step.runs.length === 1))
  verify(steps)
  assert.throws(() => karaoke({ cues:[cue('字'.repeat(499),0,20),cue('超限',21,22)] },frame),{code:'SIZE'})
})

test('invalid highlights reject overlap, impossible frame budgets and malformed input', () => {
  const cues = [cue('字幕')]
  for (const bad of [
    { cues:[] }, { cues:[cue('，。')] }, { cues:[cue('非法\n换行')] },
    { cues:[cue('甲',0,1),cue('乙',0.99,2)] }, { cues:[cue('字字',0,0.04)] },
    { mode:'unsupported' }, { baseColor:'white' }, { activeColor:'#aaa' },
    { words:[cue('反向',0.5,0.1)] }, { words:[cue('二',0.5,1),cue('一',0,0.5)] }
  ]) assert.throws(() => karaoke({ cues,...bad },frame),e => ['TIME','KARAOKE'].includes(e.code))
  assert.throws(() => karaoke({ cues },0),{code:'TIME'})
})
