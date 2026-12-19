import { ensure } from './errors.mjs'

const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' })
const time = n => Number.isFinite(n) && n >= 0 && n <= 86400
const color = s => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s)
const nearest = (seconds, frame) => Math.round(seconds / frame + 1e-9)

// Keep offsets in the unchanged display text. Quotes and opening brackets
// belong to the next letter, other punctuation belongs to its predecessor.
function letters(text) {
  const units = []
  let prefix = 0
  for (const { segment, index } of graphemes.segment(text)) {
    if (/^[\p{P}\s]+$/u.test(segment)) {
      if (/^[\p{Ps}\p{Pi}]/u.test(segment)) prefix ??= index
      continue
    }
    units.push({ key: segment.normalize('NFKC').toLowerCase(), offset: prefix ?? index })
    prefix = undefined
  }
  return units
}

function speechUnits(words) {
  let previous = 0
  const result = []
  for (const w of words) {
    ensure(time(w?.start) && time(w.end) && w.start >= previous && w.end >= w.start &&
      typeof w.text === 'string', 'KARAOKE', 'Expected ordered absolute word times and text.')
    previous = w.start
    const chars = letters(w.text)
    if (!chars.length) continue
    const step = (w.end - w.start) / chars.length
    for (const [i, { key }] of chars.entries()) {
      result.push({ key, at: w.start + step*i, mid: w.start + step*(i+0.5), timed: step > 0 })
    }
  }
  return result
}

// Work in frame numbers until the final conversion. Hold a character up to
// the next onset. Unmatched or zero-duration characters share the time
// between reliable anchors. Reserve one frame for every remaining letter.
function frameBoundaries(cue, chars, speech, frame) {
  const first = nearest(cue.start, frame)
  const last = nearest(cue.end, frame)
  ensure(last - first >= chars.length, 'TIME', 'Give each highlighted character at least one video frame.')
  const candidates = speech.filter(w => w.mid >= cue.start && w.mid < cue.end)
  const frames = [first]
  let cursor = 0
  for (let i = 0; i <= chars.length; i++) {
    let target = last
    if (i < chars.length) {
      let j = cursor
      while (j < candidates.length && candidates[j].key !== chars[i].key) j++
      if (j === candidates.length) continue
      cursor = j + 1
      if (!i || !candidates[j].timed) continue
      target = nearest(candidates[j].at, frame)
    }
    const start = frames.at(-1)
    const n = i + 1 - frames.length
    const end = Math.max(start + n, Math.min(target, last - (chars.length - i)))
    for (let k = 1; k <= n; k++) frames.push(start + Math.round((end - start) * k / n))
  }
  return frames
}

// Split after punctuation when possible. Keep the original frame boundaries
// so paging never changes the timing of the spoken text.
function pages(text, chars, limit) {
  const result = []
  let start = 0
  while (start < chars.length) {
    let stop = Math.min(start+limit,chars.length)
    if (stop < chars.length) {
      const floor = start+Math.ceil(limit*0.5)
      for (let k=stop; k>=floor; k--) {
        if (/[，。！？：；、,.!?;:\s]/u.test(text[chars[k].offset-1])) { stop=k; break }
      }
    }
    result.push([start,stop])
    start=stop
  }
  return result
}

export function karaoke({ cues, words = [], mode = 'current', activeColor = '#FFCA4A', baseColor = '#FFFFFF', maxChars = 500 }, frameSeconds) {
  ensure(Number.isInteger(maxChars) && maxChars >= 1 && maxChars <= 500,'KARAOKE','Use 1–500 visible characters per page.')
  ensure(Number.isFinite(frameSeconds) && frameSeconds > 0 && frameSeconds <= 1, 'TIME', 'Expected seconds per video frame.')
  ensure(Array.isArray(cues) && cues.length > 0 && cues.length <= 500 && Array.isArray(words),
    'KARAOKE', 'Provide 1–500 cues and optional word timestamps.')
  ensure(['current','progressive'].includes(mode) && color(activeColor) && color(baseColor),
    'KARAOKE', 'Use current or progressive mode and #RRGGBB colors.')
  const active = activeColor.toUpperCase(), base = baseColor.toUpperCase()
  const speech = speechUnits(words)
  const result = []
  let previous = 0
  for (const cue of cues) {
    ensure(time(cue?.start) && time(cue.end) && cue.start >= previous && cue.end > cue.start,
      'TIME', 'Use ordered, non-overlapping caption times.')
    previous = cue.end
    const text = cue.text
    ensure(typeof text === 'string' && text.length <= 2048 && !/[\x00-\x1f]/.test(text) && text.isWellFormed(),
      'KARAOKE', 'Expected a single caption line of up to 2048 characters.')
    const chars = letters(text)
    ensure(chars.length, 'KARAOKE', 'A caption must contain at least one character besides punctuation.')
    ensure(result.length + chars.length <= 500, 'SIZE', 'At most 500 highlight steps per subtitle track.')
    const frames = frameBoundaries(cue, chars, speech, frameSeconds)
    for (const [start,stop] of pages(text,chars,maxChars)) {
      const offset = chars[start].offset
      const page = text.slice(offset,chars[stop]?.offset ?? text.length).trimEnd()
      for (let i=start; i<stop; i++) {
        const from = mode === 'current' ? chars[i].offset-offset : 0
        const to = (chars[i+1]?.offset ?? text.length)-offset
        const runs = base === active ? [{ text:page, fill:base }] : [
          { text:page.slice(0,from), fill:base },
          { text:page.slice(from,to), fill:active },
          { text:page.slice(to), fill:base }
        ].filter(r => r.text)
        result.push({start:frames[i]*frameSeconds,end:frames[i+1]*frameSeconds,text:page,runs})
      }
    }
  }
  return result
}
