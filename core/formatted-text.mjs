import { ensure } from './errors.mjs'

// Pr 24.5 native subtitle, one paragraph and a single style run. FlatBuffer
// offsets are relative. Never insert bytes into a live object graph: several
// tables can refer to the same vtable, including one stored after the table.
const valid = condition => ensure(condition, 'TEXT_FORMAT', 'Unsupported Pr 24.5 subtitle layout. Use a plain text caption with a single font.')
const utf8 = new TextDecoder('utf-8', { fatal: true })


function parse(b) {
  const bounds = (p, n = 4) => {
    valid(Number.isInteger(p) && p >= 12 && p + n <= b.length)
    return p
  }
  const u32 = p => b.readUInt32LE(bounds(p))
  const ptr = p => bounds(p + u32(p))
  function table(p) {
    const vt = bounds(p - b.readInt32LE(bounds(p)))
    const size = b.readUInt16LE(vt)
    const width = b.readUInt16LE(vt + 2)
    valid(size >= 4 && size % 2 === 0 && width >= 4)
    bounds(vt, size)
    bounds(p, width)
    return { p, vt, size, field(i, optional = false, n = 4) {
      const k = 4 + i * 2
      const at = k < size ? b.readUInt16LE(vt + k) : 0
      if (!at && optional) return null
      valid(at >= 4 && at + n <= width)
      return bounds(p + at, n)
    } }
  }
  function only(p) {
    const vector = ptr(p)
    valid(u32(vector) === 1)
    return bounds(vector + 4)
  }
  function string(p) {
    const pos = ptr(p)
    const len = u32(pos)
    valid(len <= 16384 && b[bounds(pos + 4 + len, 1)] === 0)
    return utf8.decode(b.subarray(pos + 4, pos + 4 + len))
  }
  valid(b.length >= 32 && b.length <= 131072 && b.length % 4 === 0 &&
    b.readUInt32LE(0) === b.length - 12 && b.readUInt32LE(8) === 0x11223344)
  const docRef = table(ptr(12)).field(0)
  const doc = table(ptr(docRef))
  const number = (t, i, fallback) => {
    const slot = t.field(i, true)
    return slot ? b.readFloatLE(slot) : fallback
  }
  const on = (t, i) => b[t.field(i, true, 1) ?? -1] === 1
  const rgb = (t, index) => {
    const slot = t.field(index, true)
    if (!slot) return '#FFFFFF'
    const color = table(ptr(slot))
    // Premiere elides channels equal to 255 when reserializing text.
    return '#' + [0,1,2].map(i => (b[color.field(i, true, 1) ?? -1] ?? 255)
      .toString(16).padStart(2, '0')).join('').toUpperCase()
  }
  const font = only(doc.field(1))
  const vector = ptr(doc.field(0))
  const count = u32(vector)
  valid(count > 0 && count <= 32)
  const items = Array.from({ length:count }, (_, i) => {
    const run = table(ptr(vector + 4 + 4*i))
    const styleRef = run.field(1)
    const style = table(ptr(styleRef))
    return { text:string(run.field(0)), fill:rgb(style,2), style, styleRef, slot:run.field(0) }
  })
  const { style, fill } = items[0]
  const fontSize = number(style,1,0)
  valid(Number.isFinite(fontSize) && fontSize > 0)
  const appearance = {
    stroke: { enabled:on(style,5), color:rgb(style,4), width:number(style,6,0) || 1 },
    background: { enabled:on(doc,18), color:rgb(doc,17), opacity:number(doc,19,0), padding:number(doc,20,0), radius:number(doc,34,0) },
    shadow: { enabled:on(doc,11), color:rgb(doc,10), opacity:number(doc,12,0), angle:number(doc,13,135),
      distance:number(doc,14,0), size:number(doc,15,0), blur:number(doc,16,0) }
  }
  const data = { text:items.map(r => r.text).join(''), style:{font:string(font),fontSize,fill} }
  if (count > 1) data.runs = items.map(({ text,fill }) => ({text,fill}))
  return { data, doc, docRef, font, items, appearance }
}

export const readText = bytes => parse(bytes).data
export function readCaption(bytes) {
  const { data, appearance } = parse(bytes)
  return { ...data, appearance }
}

// Add slots by cloning a table and its children as a unit at the tail.
// All original field-to-child distances stay intact. Never splice an object
// into the middle of a shared vtable graph.
function cloneTable(b, source, t, extra) {
  const missing = extra.filter(i => !t.field(i, true, 1))
  const grow = 4 * missing.length
  const size = Math.max(t.size, 6 + 2*Math.max(...extra))
  const vt = Buffer.alloc(size)
  source.copy(vt,0,t.vt,t.vt+t.size)
  vt.writeUInt16LE(size)
  vt.writeUInt16LE(source.readUInt16LE(t.vt+2)+grow,2)
  for (let i=4; i<size; i+=2) {
    const offset = vt.readUInt16LE(i)
    if (offset) vt.writeUInt16LE(offset+grow,i)
  }
  missing.forEach((n,i) => vt.writeUInt16LE(4+4*i,4+2*n))
  const p = b.length + size + size%4
  const prefix = Buffer.alloc(grow+4)
  prefix.writeInt32LE(size)
  return { b:Buffer.concat([b,Buffer.alloc(size%4),vt,prefix,source.subarray(t.p+4)]), p,
    field(i) {
      const slot = vt.readUInt16LE(4+2*i)
      valid(slot > 0)
      return p+slot
    } }
}

export function editText(bytes, edit) {
  const current = parse(bytes)
  const requested = edit.style || {}
  const { doc, docRef, items } = current
  const { stroke, background, shadow } = requested
  const text = edit.text ?? current.data.text
  valid(text.trim() && (!edit.text || !/[\x00-\x1f]/.test(text)))
  let b = Buffer.from(bytes)
  function link(at, to) {
    valid(at >= 12 && to > at && to < b.length)
    b.writeUInt32LE(to-at,at)
  }
  function string(ref, value) {
    const raw = Buffer.from(value)
    const tail = Buffer.alloc(4 + raw.length + 4 - raw.length % 4)
    tail.writeUInt32LE(raw.length)
    raw.copy(tail,4)
    const pos = b.length
    b = Buffer.concat([b,tail])
    link(ref,pos)
  }
  function color(ref, value) {
    valid(/^#[a-fA-F0-9]{6}$/.test(value))
    const pos = b.length + 12
    b = Buffer.concat([b,Buffer.from('00000a0008000500060007000a00000000'+value.slice(1),'hex')])
    link(ref,pos)
  }
  function apply(t, index, settings, fields) {
    if (!settings) return
    if (settings.color) color(t.field(index), settings.color)
    if (settings.enabled !== undefined) b[t.field(index+1)] = +settings.enabled
    fields.forEach(([field,key]) => {
      if (settings[key] !== undefined) b.writeFloatLE(settings[key],t.field(field))
    })
  }

  // Clone only when a property is absent. Other data values stay in place.
  const docFields = [...(background ? [17,18,19,20,34] : []), ...(shadow ? [10,11,12,13,14,15,16] : [])]
  let target = doc
  if (docFields.some(i => !doc.field(i,true,1))) {
    target = cloneTable(b,bytes,doc,docFields)
    b = target.b
    link(docRef,target.p)
    if (shadow && !doc.field(13,true)) b.writeFloatLE(current.appearance.shadow.angle,target.field(13))
  }
  apply(target,17,background,[[19,'opacity'],[20,'padding'],[34,'radius']])
  apply(target,10,shadow,[[12,'opacity'],[13,'angle'],[14,'distance'],[15,'size'],[16,'blur']])
  const font = current.font + target.p - doc.p + (target.field(1) - target.p - (doc.field(1)-doc.p))
  if (requested.font) string(font,requested.font)

  const parts = edit.runs ?? (items.length === 1 || edit.text ? [{text}] : items)
  valid(parts.length >= 1 && parts.length <= 32 && parts.map(r => r.text).join('') === text)
  const writeRuns = edit.runs || edit.text || requested.fill || requested.fontSize || stroke
  if (writeRuns) {
    const vector = b.length
    b = Buffer.concat([b,Buffer.alloc(4+parts.length*4)])
    b.writeUInt32LE(parts.length,vector)
    link(target.field(0),vector)
    for (const [index,part] of parts.entries()) {
      valid(part.text.length > 0)
      const run = b.length + 8
      b = Buffer.concat([b,Buffer.from('08000c0004000800080000000000000000000000','hex')])
      link(vector+4+index*4,run)
      string(run+4,part.text)
      const base = items[edit.runs || edit.text ? 0 : index].style
      // The two auxiliary tables must be self-contained inside the copied
      // suffix. Styles with shared, earlier metadata need a different writer.
      for (const i of [21,23]) {
        const slot = base.field(i)
        const child = slot + bytes.readUInt32LE(slot)
        valid(child >= base.p+4 && child+4 <= bytes.length)
        const meta = child-bytes.readInt32LE(child)
        valid(meta >= base.p+4 && meta+4 <= bytes.length && meta+bytes.readUInt16LE(meta) <= bytes.length)
      }
      const t = cloneTable(b,bytes,base,[1,2,4,5,6])
      b = t.b
      link(run+8,t.p)
      color(t.field(2),edit.runs ? part.fill : (requested.fill ?? part.fill ?? current.data.style.fill))
      apply(t,4,{ ...current.appearance.stroke, ...stroke },[[6,'width']])
      if (requested.fontSize !== undefined) b.writeFloatLE(requested.fontSize,t.field(1))
      valid(b.length <= 131072)
    }
  }
  b.writeUInt32LE(b.length-12)
  const { data:after,appearance } = parse(b)
  valid(after.text === text && after.style.font === (requested.font ?? current.data.style.font)
    && after.style.fontSize === Math.fround(requested.fontSize ?? current.data.style.fontSize))
  if (edit.runs) valid(parts.every((p,i) => (after.runs?.[i]?.fill ?? after.style.fill) === p.fill.toUpperCase()))
  else if (requested.fill) valid(after.style.fill === requested.fill.toUpperCase())
  for (const key of ['stroke','background','shadow']) {
    for (const [k,value] of Object.entries(requested[key] || {})) {
      valid(appearance[key][k] === (typeof value === 'string' ? value.toUpperCase() : typeof value === 'number' ? Math.fround(value) : value))
    }
  }
  return b
}
