import { ensure } from './errors.mjs'

const ms = n => Math.round(n * 1000) / 1000
const between = (n, a, b) => Math.max(a,Math.min(b,n))
const clean = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu,'')
const defaults = ['呃','嗯','唔','uh','um','umm','erm']

// Keep word boundaries at ASR precision inside frame-aligned cue edges.
// The recognizer can attach punctuation and Han characters to zero-length
// tokens. Preserve them on an adjacent word instead of inventing timestamps.
export function alignedWords(segments, cues, offset = 0) {
  const words = []
  for (const [i, cue] of cues.entries()) {
    const group = []
    let pending = ''
    for (const word of segments[i].words || []) {
      const left = Math.max(cue.start,group.at(-1)?.end ?? 0,ms(offset+word.start))
      const right = Math.min(cue.end,ms(offset+word.end))
      if (right <= left || !word.text.trim()) {
        if (group.length) group.at(-1).text += word.text
        else pending += word.text
        continue
      }
      group.push({ start:left, end:right, text:pending+word.text,
        ...(Number.isFinite(word.probability) ? {probability:word.probability} : {}) })
      pending = ''
    }
    if (group.length) words.push(...group)
    else words.push({start:cue.start,end:cue.end,text:cue.text})
  }
  return words
}

// Input is the actual mono 16 kHz, 16-bit PCM WAV produced by our decoder.
// Walk RIFF chunks, since FFmpeg commonly adds a LIST chunk before "data".
export function quietSpans(wav, thresholdDb = -38) {
  let start, frames, valid = false
  const tag = pos => wav.toString('ascii',pos,pos+4)
  ensure(tag(0) === 'RIFF' && tag(8) === 'WAVE','AUDIO','Expected decoded PCM WAV.')
  for (let i = 12; i+8 <= wav.length;) {
    const n = wav.readUInt32LE(i+4)
    ensure(i+8+n <= wav.length,'AUDIO','Incomplete decoded WAV chunk.')
    if (tag(i) === 'fmt ' && n >= 16) {
      valid = wav.readUInt16LE(i+8) === 1 && wav.readUInt16LE(i+10) === 1 &&
        wav.readUInt32LE(i+12) === 16000 && wav.readUInt16LE(i+22) === 16
    }
    if (tag(i) === 'data') {
      start = i+8
      frames = n/2
      break
    }
    i += n+8+(n%2)
  }
  ensure(valid && Number.isInteger(frames) && frames > 0,'AUDIO','Expected 16 kHz mono PCM.')
  // 10 ms windows at the requested RMS dBFS threshold.
  const power = 32768**2 * 10**(thresholdDb/10)
  const spans = []
  let from = null
  for (let i = 0; i < frames; i += 160) {
    const n = Math.min(160,frames-i)
    let total = 0
    for (let j = i; j < i+n; j++) {
      const v = wav.readInt16LE(start+2*j)
      total += v*v
    }
    if (total <= power*n) from ??= i
    else if (from !== null) {
      spans.push({start:ms(from/16000),end:ms(i/16000)})
      from = null
    }
  }
  if (from !== null) spans.push({start:ms(from/16000),end:ms(frames/16000)})
  return spans
}

// Map phrases back to timed tokens. Only explicit exclusions can target the
// inside of a multi-character token. Latin terms must match complete words.
function speechMatches(words, { fillers = defaults, removePhrases = [], repeats = true, corrections = true }) {
  const chars = []
  for (const [i,w] of words.entries()) {
    const letters = Array.from(clean(w.text))
    if (!letters.length) continue
    const step = (w.end-w.start)/letters.length
    letters.forEach((ch,k) => chars.push({ch, word:i, start:ms(w.start+k*step), end:ms(w.start+(k+1)*step)}))
  }
  const terms = (items,reason) => items.map(text => ({ letters:Array.from(clean(text)),reason,text }))
    .sort((a,b) => b.letters.length-a.letters.length)
  const phrases = [...terms(removePhrases,'phrase'), ...terms(fillers,'filler')]
  ensure(phrases.every(t => t.letters.length), 'INVALID_ARGUMENT', 'Use non-empty spoken words or phrases.')
  const edge = i => i === 0 || i === chars.length || chars[i].word !== chars[i-1].word
  const han = i => /\p{Script=Han}/u.test(chars[i]?.ch || '')
  const boundary = i => edge(i) || (han(i-1) && han(i))
  // Require both an explicit retake marker and a restart of the same
  // phrase. An isolated "wrong" or low recognition score is insufficient.
  const restarts = new Map()
  if (corrections) {
    const signals = ['说错了重来一遍','说错了重来','说错了重新来','重新说一遍','说错了','口误重来','重来一遍']
    for (let at=0; at<chars.length; at++) {
      if (!edge(at)) continue
      const marker = signals.find(s => at+s.length<chars.length && edge(at+s.length) &&
        [...s].every((c,i) => c===chars[at+i].ch))
      if (!marker) continue
      const next = at + marker.length
      if (chars[next].start-chars[next-1].end>4) continue
      for (let i=Math.max(0,at-64); i<=at-4; i++) {
        if (!edge(i) || chars[at].start-chars[i].start>12 ||
          (i && chars[i].start-chars[i-1].end<0.3 && !/[。！？，,.!?]$/u.test(words[chars[i-1].word].text.trim()))) continue
        let shared=0
        while (i+shared<at && next+shared<chars.length && chars[i+shared].ch===chars[next+shared].ch) shared++
        if (shared >= 4) { restarts.set(i,next-i); break }
      }
    }
  }
  const cuts = []
  for (let i = 0; i < chars.length;) {
    let count = 0, reason
    const first = chars[i]
    const match = phrases.find(({ letters,reason }) => {
      const bound = reason === 'phrase' ? boundary : edge
      return i+letters.length <= chars.length && bound(i) && bound(i+letters.length) &&
        letters.every((c,j) => c === chars[i+j].ch && (!j || chars[i+j].start-chars[i+j-1].end < 1))
    })
    if (match) {
      count = match.letters.length
      reason = match.reason
    } else if (restarts.has(i)) {
      count = restarts.get(i)
      reason = 'correction'
    } else if (repeats && edge(i)) {
      // Retain the last take. Require complete token boundaries and either
      // several Han characters or multiple words, with a short restart gap.
      for (let k = Math.min(64,Math.floor((chars.length-i)/2)); k >= 2; k--) {
        if (!edge(i+k) || !edge(i+2*k)) continue
        const last = chars[i+k-1]
        const gap = chars[i+k].start-last.end
        if (gap > 2.5 || last.end-first.start > 12) continue
        if (!han(i) && first.word === last.word) continue
        if (k === 2 && gap < 0.1 && !/\p{P}$/u.test(words[last.word].text.trim())) continue
        let j = 0
        while (j < k && chars[i+j].ch === chars[i+k+j].ch) j++
        if (j !== k || chars.slice(i,i+k).every(c => c.ch === first.ch)) continue
        count = k
        reason = 'repeat'
        break
      }
    }
    if (!count) { i++; continue }
    const end = chars[i+count-1].end
    if (end > first.start) cuts.push({start:first.start,end,reason,text:match?.text ?? chars.slice(i,i+count).map(c => c.ch).join('')})
    i += count
  }
  return cuts
}

export function speechCleanup(words, quiet, duration, options = {}) {
  const { minSilence = 0.55, padding = 0.12, thresholdDb = -38 } = options
  const end = ms(duration)
  ensure(end > 0 && Number.isFinite(end),'RANGE','Missing media duration.')
  const cuts = []
  const spoken = words.filter(w => clean(w.text))
  if (spoken.length) {
    cuts.push(...speechMatches(spoken,options))
    for (const edit of cuts) {
      if (edit.reason !== 'correction' && edit.reason !== 'repeat') continue
      const next = spoken.find(w => w.start >= edit.end)
      const gap = quiet.find(q => q.start >= edit.end && q.start-edit.end < 0.2 && q.end-q.start >= minSilence)
      if (gap && next && next.start >= gap.start+minSilence) edit.end = gap.start
    }
    const corrections = cuts.filter(c => c.reason === 'correction')
    const removedStarts = new Set(cuts.map(c => c.start))
    const removedEnds = new Set(cuts.map(c => c.end))
    // Require both low audio energy and a gap in the recognized speech.
    // Long pauses inside a single cue are eligible if its words have a gap.
    let index = 0
    for (const q of quiet) {
      let a = q.start
      while (index < spoken.length && spoken[index].end <= a) index++
      function silence(stop) {
        if (corrections.some(c => c.start <= a && stop <= c.end)) return
        const leftGone = a === 0 || removedEnds.has(a)
        const rightGone = stop >= end-0.001 || removedStarts.has(stop)
        // Do not strand a few frames of padding beside a discarded retake.
        // Padding is needed only next to speech that actually remains.
        const orphan = leftGone && rightGone && (removedEnds.has(a) || removedStarts.has(stop))
        if (stop <= a || (!orphan && ms(stop-a) < minSilence)) return
        const start = ms(leftGone ? a : a+padding)
        const to = ms(rightGone ? stop : stop-padding)
        if (orphan || ms(to-start) >= 0.08) cuts.push({start,end:to,reason:'silence'})
      }
      for (let j = index; j < spoken.length && spoken[j].start < q.end; j++) {
        silence(spoken[j].start)
        a = Math.max(a,spoken[j].end)
      }
      silence(Math.min(end,q.end))
    }
  }
  cuts.sort((a,b) => a.start-b.start)
  const keep = []
  let cursor = 0
  for (const cut of cuts) {
    cut.start = between(cut.start,cursor,end)
    cut.end = between(cut.end,cut.start,end)
    if (cut.start > cursor) keep.push({start:cursor,end:cut.start})
    cursor = cut.end
  }
  if (cursor < end) keep.push({start:cursor,end})
  const keptSeconds = ms(keep.reduce((n,r) => n+r.end-r.start,0))
  return { cuts:cuts.filter(c => c.end > c.start), keep, removedSeconds:ms(end-keptSeconds), keptSeconds,
    minSilence,padding,thresholdDb,
    ...(!spoken.length ? {warning:'No spoken words detected. Source retained.'}
      : !keep.length ? {warning:'All speech would be removed. Do not apply.'} : {}) }
}
