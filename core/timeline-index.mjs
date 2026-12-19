import { bodies } from './caption-check.mjs'
import { ensure } from './errors.mjs'

const kinds = [
  ['video', 'VideoTrackGroup', 'VideoClipTrack'],
  ['audio', 'AudioTrackGroup', 'AudioClipTrack'],
  ['caption', 'DataTrackGroup', 'CaptionDataClipTrack']
]

function section(body, tag, optional = false) {
  const starts = body.match(new RegExp('<' + tag + '\\b', 'g'))?.length ?? 0
  if (!starts && optional) return ''
  const part = body.match(new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '>'))
  ensure(starts === 1 && part, 'FORMAT', 'Expected one saved ' + tag + ' section.')
  return part[1]
}

// Validate the entire list. Silently dropping a broken reference would shift
// subsequent clip indices and could detach an edit from its linked audio.
function references(body, list, tag) {
  const content = section(body, list, true)
  const attr = tag === 'Track' ? 'ObjectURef="([a-fA-F0-9-]+)"' : 'ObjectRef="(\\d+)"'
  const entry = new RegExp('<' + tag + '\\s+Index="(\\d+)"\\s+' + attr + '\\s*/>', 'g')
  const ids = []
  const extra = content.replace(entry, (_, index, id) => {
    ensure(index === String(ids.length), 'FORMAT', 'Unexpected index in saved ' + list + '.')
    ids.push(id)
    return ''
  })
  const count = body.match(new RegExp('<' + tag + '\\b', 'g'))?.length ?? 0
  ensure(!extra.trim() && count === ids.length, 'FORMAT', 'Malformed saved ' + list + ' references.')
  return ids
}

function groupReferences(seq) {
  const rows = /<TrackGroup\b([^>]*)>\s*(?:<First>[^<]+<\/First>\s*)?<Second\s+ObjectRef="(\d+)"\s*\/>\s*<\/TrackGroup>/g
  const groups = []
  const extra = section(seq, 'TrackGroups').replace(rows, (_, attributes, id) => {
    const index = attributes.match(/\bIndex="([^"]*)"/)?.[1]
    ensure(index === undefined || index === String(groups.length), 'FORMAT', 'Unexpected saved track group index.')
    groups.push(id)
    return ''
  })
  ensure(!extra.trim() && groups.length, 'FORMAT', 'Invalid saved sequence track groups.')
  return groups
}

// Pr writes other object tables (including the project panel) with overlapping
// numeric IDs. Count only timeline definitions and their owning references.
function objects(xml) {
  const tables = new Map(), owners = new Map(), definitions = new Map()
  const tags = ['Sequence', 'Link', ...kinds.flatMap(([, group, track]) => [group, track, track + 'Item'])]
  const header = new RegExp('<(' + tags.join('|') + ') Object(U?)ID="([a-fA-F0-9-]+)"', 'g')
  for (const [, tag, u, id] of xml.matchAll(header)) {
    const key = u + id
    definitions.set(key, definitions.has(key) ? null : tag)
  }
  function table(tag) {
    if (!tables.has(tag)) tables.set(tag, bodies(xml, tag))
    return tables.get(tag)
  }
  function count(tag, reference, prefix = '') {
    for (const body of table(tag).values()) {
      for (const [, id] of body.matchAll(reference)) {
        const key = prefix + id
        owners.set(key, (owners.get(key) ?? 0) + 1)
      }
    }
  }
  count('Sequence', /<(?:Second|Link)\s+[^>]*?\bObjectRef="(\d+)"/g)
  for (const [, group, track] of kinds) {
    count(group, /<Track\s+[^>]*?\bObjectURef="([a-fA-F0-9-]+)"/g, 'U')
    count(track, /<TrackItem\s+[^>]*?\bObjectRef="(\d+)"/g)
  }
  function get(tag, id) {
    const key = (tag === 'Sequence' || tag.endsWith('ClipTrack') ? 'U' : '') + id
    const body = table(tag).get(id)
    ensure(body !== undefined && definitions.get(key) === tag, 'FORMAT', 'Missing or ambiguous saved ' + tag + '.')
    ensure(tag === 'Sequence' || owners.get(key) === 1, 'FORMAT', 'Shared or unowned saved ' + tag + '.')
    return body
  }
  return { get, definitions }
}

export function timelineIndex(xml, sequenceId) {
  const { get, definitions } = objects(xml)
  const seq = get('Sequence', sequenceId)
  const tracks = [], items = new Set(), seen = new Set()
  for (const groupId of groupReferences(seq)) {
    const type = kinds.find(([, group]) => definitions.get(groupId) === group)
    ensure(type && !seen.has(type), 'FORMAT', 'Unknown or repeated saved track group.')
    seen.add(type)
    const [kind, group, track] = type
    const uids = references(section(get(group, groupId), 'TrackGroup'), 'Tracks', 'Track')
    for (const [index, uid] of uids.entries()) {
      const clipTrack = section(get(track, uid), 'ClipTrack')
      const metadata = section(clipTrack, 'Track')
      const locked = section(metadata, 'IsLocked').trim()
      ensure(locked === 'true' || locked === 'false', 'FORMAT', 'Unknown saved track lock state.')
      ensure(section(metadata, 'Index').trim() === String(index), 'FORMAT', 'Saved track index mismatch.')
      const ids = references(section(clipTrack, 'ClipItems'), 'TrackItems', 'TrackItem')
      for (const id of ids) {
        get(track + 'Item', id)
        items.add(id)
      }
      tracks.push({ kind, index, uid, locked: locked === 'true', ids })
    }
  }

  const container = section(section(seq, 'PersistentGroupContainer'), 'LinkContainer')
  const linked = new Set()
  const links = references(container, 'Links', 'Link').map(id => {
    const ids = references(section(get('Link', id), 'TrackItemGroup'), 'TrackItems', 'TrackItem')
    ensure(ids.length >= 2, 'FORMAT', 'Expected at least two saved link members.')
    for (const item of ids) {
      ensure(items.has(item) && !linked.has(item), 'FORMAT', 'Repeated link member or clip outside this sequence.')
      linked.add(item)
    }
    return { id, ids }
  })
  return { tracks, links }
}
