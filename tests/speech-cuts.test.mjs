import test from 'node:test'
import assert from 'node:assert/strict'
import { alignedWords, quietSpans, speechCleanup } from '../core/speech-cuts.mjs'
import { transcribe } from '../core/speech.mjs'

const word = (start,end,text) => ({start,end,text})
const range = (start,end) => ({start,end})

// FFmpeg-style 16 kHz WAV with an odd-length metadata chunk before PCM.
function wav(levels) {
  const out = Buffer.alloc(56+320*levels.length)
  out.write('RIFF')
  out.writeUInt32LE(out.length-8,4)
  out.write('WAVEfmt ',8)
  out.writeUInt32LE(16,16)
  out.writeUInt16LE(1,20)
  out.writeUInt16LE(1,22)
  out.writeUInt32LE(16000,24)
  out.writeUInt32LE(32000,28)
  out.writeUInt16LE(2,32)
  out.writeUInt16LE(16,34)
  out.write('LIST',36)
  out.writeUInt32LE(3,40)
  out.write('data',48)
  out.writeUInt32LE(320*levels.length,52)
  levels.forEach((level,i) => {
    for (let n=0; n<160; n++) out.writeInt16LE(level*(n%2 ? 1 : -1),56+320*i+2*n)
  })
  return out
}

test('absolute ASR words clamp to cue edges and merge collapsed punctuation and Han tokens', () => {
  const raw = [{words:[word(0,0,'你'),word(0.01,0.53,'好'),word(0.53,0.53,'！'),
    { ...word(0.45,1.12,'欢迎'), probability:0.87 }]},{}]
  const cues = [word(4.04,5.08,'你好！欢迎'),word(6,6.44,'再见')]
  assert.deepEqual(alignedWords(raw,cues,4),[word(4.04,4.53,'你好！'),
    {...word(4.53,5.08,'欢迎'),probability:0.87},word(6,6.44,'再见')])
})

test('real PCM quiet windows respect dBFS, RIFF metadata, trailing silence and malformed input', () => {
  const pcm = wav([0,0,1200,1200,600,0,0])
  assert.deepEqual(quietSpans(pcm),[range(0,0.02),range(0.05,0.07)])
  assert.deepEqual(quietSpans(pcm,-30),[range(0,0.02),range(0.04,0.07)])
  assert.throws(() => quietSpans(pcm.subarray(0,pcm.length-1)),{code:'AUDIO'})
  pcm.writeUInt16LE(2,22)
  assert.throws(() => quietSpans(pcm),{code:'AUDIO'})
})

test('cut only low-energy gaps outside ASR words, keep padding and retain uncertain quiet recordings', () => {
  const words = [word(1,2,'甲'),word(2.35,3,'乙'),word(4,4.7,'丙')]
  const quiet = [range(0,1),range(2,2.35),range(2.99,4.2),range(4.7,6)]
  const edit = speechCleanup(words,quiet,6)
  assert.deepEqual(edit.keep,[range(0.88,3.12),range(3.88,4.82)])
  assert.equal(edit.removedSeconds,2.82)
  assert.equal(edit.keptSeconds,3.18)
  assert.deepEqual(speechCleanup([],quiet,6).keep,[range(0,6)])
  assert.deepEqual(speechCleanup(words,[],6).keep,[range(0,6)])
})

test('detect a complete repeated take across token boundaries and preserve the last take', () => {
  const words = [word(0.4,1.2,'欢迎'),word(1.2,2,'大家。'),word(2.8,3,'欢'),
    word(3,3.4,'迎'),word(3.4,4.1,'大家!')]
  const quiet = [range(0,0.43),range(2,2.83)]
  const result = speechCleanup(words,quiet,4.2)
  assert.deepEqual(result.keep,[range(2.68,4.2)])
  assert.deepEqual(result.cuts.map(c => c.reason),['silence','repeat','silence'])
  assert.equal(result.cuts[1].text,'欢迎大家')
  assert.ok(speechCleanup(words,quiet,4.2,{repeats:false}).cuts.every(c => c.reason !== 'repeat'))
  assert.deepEqual(speechCleanup([word(0,1,'想想'),word(1,2,'想想')],[],2).cuts,[])
})

test('filter fillers and explicit retake phrases across punctuation without partial English matches', () => {
  const words = [word(0,0.4,'嗯，'),word(0.4,0.8,'说错'),word(0.8,1.6,'了。重来！'),
    word(1.6,2.4,'看这里。'),word(2.4,3,' album'),word(3,4,' Uh.')]
  const result = speechCleanup(words,[],4,{removePhrases:['说错了，重来']})
  assert.deepEqual(result.keep,[range(1.6,3)])
  assert.deepEqual(result.cuts.map(c => c.reason),['filler','phrase','filler'])
  assert.deepEqual(speechCleanup(words,[],4,{fillers:[]}).cuts,[])
  assert.deepEqual(speechCleanup([word(0,0.6,'说错了')],[],0.6,{removePhrases:['错']}).keep,
    [range(0,0.2),range(0.4,0.6)])
  assert.throws(() => speechCleanup(words,[],4,{removePhrases:['！']}),{code:'INVALID_ARGUMENT'})
})

test('partial speech edit requests fail before accessing media or Premiere', async () => {
  await assert.rejects(transcribe({}, {file:'input.mp4',cleanup:true,start:0}),{code:'RANGE'})
  await assert.rejects(transcribe({}, {file:'input.mp4',removePhrases:['uh']}),{code:'INVALID_ARGUMENT'})
})
