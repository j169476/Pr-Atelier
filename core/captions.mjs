import fs from 'node:fs'
import { ensure } from './errors.mjs'
import { fingerprint } from './workspace.mjs'

function clock(value) {
  const ms = Math.round(value * 1000)
  const two = n => String(n).padStart(2, '0')
  return two(Math.floor(ms / 3600000)) + ':' + two(Math.floor(ms / 60000) % 60) + ':' +
    two(Math.floor(ms / 1000) % 60) + ',' + String(ms % 1000).padStart(3, '0')
}

function seconds(value) {
  const parts = /^(\d{2}):([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(value)
  ensure(parts, 'SRT', 'Expected HH:MM:SS,mmm in SRT.')
  return +parts[1] * 3600 + +parts[2] * 60 + +parts[3] + parts[4] / 1000
}

function normalize(cues) {
  ensure(cues.length > 0 && cues.length <= 500, 'SRT', 'Expected 1–500 cues.')
  let last = 0
  return cues.map((cue, i) => {
    const start = Math.round(cue.start * 1000) / 1000
    const end = Math.round(cue.end * 1000) / 1000
    const text = cue.text.replace(/\r\n?/g, '\n').trim()
    ensure(start >= last && end > start && end <= 86400, 'SRT', 'Unordered, empty or overlapping cue ' + (i + 1))
    ensure(text && text.length <= 2048 && !/\n[ \t]*\n|[\x00-\x08\x0b-\x1f]/.test(text), 'SRT', 'Invalid cue text at ' + (i + 1))
    last = end
    return { start, end, text }
  })
}

export function encodeSrt(cues) {
  const blocks = normalize(cues).map(({ start, end, text }, i) =>
    [String(i + 1), clock(start) + ' --> ' + clock(end), text.replace(/\n/g, '\r\n')].join('\r\n'))
  return '\ufeff' + blocks.join('\r\n\r\n') + '\r\n'
}

export function readSrt(ws, file) {
  ensure(/\.srt$/i.test(file), 'SRT', 'Use a .srt file.')
  const source = ws.input(file)
  ensure(fs.statSync(source).size <= 4 * 1024 * 1024, 'SRT', 'SRT exceeds 4 MiB.')
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(source)).replace(/\r\n?/g, '\n').trim()
  const cues = raw.split(/\n[ \t]*\n+/).map((block, i) => {
    const [number, range, ...lines] = block.split('\n')
    const pair = range?.trim().split(/\s+-->\s+/)
    ensure(/^\d+$/.test(number.trim()) && pair?.length === 2, 'SRT', 'Invalid SRT block ' + (i + 1))
    return { start: seconds(pair[0]), end: seconds(pair[1]), text: lines.join('\n') }
  })
  return { file, cues: normalize(cues) }
}

export function prepareCaptions(op, active, ws, stamps) {
  const offset = op.offset ?? 0
  const path = op.cues ? ws.output(op.file, 'srt') : ws.input(op.file)
  if (!op.cues) stamps.push(fingerprint(path))
  const cues = op.cues ? normalize(op.cues) : readSrt(ws, op.file).cues
  ensure(offset + cues.at(-1).end <= active.end + 0.0005, 'RANGE', 'Captions exceed the active sequence duration.')
  return { op: 'captions', file: op.file, path, offset, count: cues.length, generated: !!op.cues }
}

export function writeSrt(op, target) {
  if (op.cues) fs.writeFileSync(target.path, encodeSrt(op.cues), { flag: 'wx' })
}
