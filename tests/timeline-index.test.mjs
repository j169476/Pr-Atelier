import test from 'node:test'
import assert from 'node:assert/strict'
import { timelineIndex } from '../core/timeline-index.mjs'

function refs(list, tag, ids) {
  if (!ids.length) return ''
  const key = tag === 'Track' ? 'ObjectURef' : 'ObjectRef'
  return '<' + list + ' Version="1">' + ids.map((id, i) =>
    '<' + tag + ' Index="' + i + '" ' + key + '="' + id + '"/>').join('') + '</' + list + '>'
}

function sequence(uid, groups, links) {
  return '<Sequence ObjectUID="' + uid + '"><PersistentGroupContainer><LinkContainer>' +
    refs('Links', 'Link', links) + '</LinkContainer></PersistentGroupContainer><TrackGroups>' +
    groups.map((id, i) => '<TrackGroup Index="' + i + '"><First>kind</First><Second ObjectRef="' + id +
      '"/></TrackGroup>').join('') + '</TrackGroups></Sequence>'
}

function group(type, id, uids) {
  return '<' + type + 'TrackGroup ObjectID="' + id + '"><TrackGroup>' + refs('Tracks', 'Track', uids) +
    '</TrackGroup></' + type + 'TrackGroup>'
}

function track(type, uid, index, locked, items, transitions = []) {
  return '<' + type + 'ClipTrack ObjectUID="' + uid + '"><ClipTrack Version="2">' +
    '<Track Version="3"><IsLocked>' + locked + '</IsLocked><Index>' + index + '</Index>' +
    '<IsSyncLocked>' + !locked + '</IsSyncLocked></Track><ClipItems>' +
    refs('TrackItems', 'TrackItem', items) + '</ClipItems><TransitionItems>' +
    refs('TrackItems', 'TrackItem', transitions) + '</TransitionItems></ClipTrack></' + type + 'ClipTrack>' +
    items.map(id => '<' + type + 'ClipTrackItem ObjectID="' + id + '"><ClipTrackItem/></' +
      type + 'ClipTrackItem>').join('')
}

function link(id, items) {
  return '<Link ObjectID="' + id + '"><TrackItemGroup>' + refs('TrackItems', 'TrackItem', items) +
    '</TrackItemGroup></Link>'
}

const xml = [
  sequence('aa', [1, 2, 3], [60, 61]), sequence('bb', [4, 5], []),
  group('Video', 4, ['ef']), group('Data', 5, []), track('Video', 'ef', 0, true, [99]),
  group('Video', 1, ['ab', 'ac']), group('Audio', 2, ['cd']), group('Data', 3, ['de']),
  track('Video', 'ac', 1, true, []), track('Audio', 'cd', 0, true, [13, 14]),
  track('CaptionData', 'de', 0, false, [20, 21]), track('Video', 'ab', 0, false, [12, 11], [77]),
  link(61, [11, 14]), link(60, [12, 13]), '<StringColumn ObjectID="60"></StringColumn>'
].join('')

test('saved timeline preserves native reference order, track locks and distinct link groups', () => {
  assert.deepEqual(timelineIndex(xml, 'aa'), {
    tracks: [
      { kind: 'video', index: 0, uid: 'ab', locked: false, ids: ['12', '11'] },
      { kind: 'video', index: 1, uid: 'ac', locked: true, ids: [] },
      { kind: 'audio', index: 0, uid: 'cd', locked: true, ids: ['13', '14'] },
      { kind: 'caption', index: 0, uid: 'de', locked: false, ids: ['20', '21'] }
    ],
    links: [{ id: '60', ids: ['12', '13'] }, { id: '61', ids: ['11', '14'] }]
  })
  assert.deepEqual(timelineIndex(xml, 'bb'), {
    tracks: [{ kind: 'video', index: 0, uid: 'ef', locked: true, ids: ['99'] }], links: []
  })
  assert.throws(() => timelineIndex(xml, 'cc'), { code: 'FORMAT' })
})

function invalid(before, after) {
  const modified = xml.replace(before, after)
  assert.notEqual(modified, xml)
  assert.throws(() => timelineIndex(modified, 'aa'), { code: 'FORMAT' }, before + ' -> ' + after)
}

test('a missing, ambiguous or unknown IsLocked never becomes an unlocked track', () => {
  const lock = '<IsLocked>false</IsLocked>'
  for (const replacement of ['', lock + lock, '<IsLocked>0</IsLocked>', '<IsLocked>unknown</IsLocked>']) {
    invalid(lock, replacement)
  }
  invalid('<Index>1</Index>', '<Index>0</Index>')
})

test('reject missing, mistyped, duplicated and shared sequence objects', () => {
  invalid('<TrackGroup Index="1">', '<TrackGroup Index="2">')
  invalid('<Second ObjectRef="1"/>', '<Second ObjectRef="4"/>')
  invalid('ObjectURef="ab"', 'ObjectURef="ef"')
  invalid('ObjectURef="ab"', 'ObjectURef="cd"')
  invalid('ObjectID="20"', 'ObjectID="22"')
  invalid('AudioClipTrackItem ObjectID="13"', 'VideoClipTrackItem ObjectID="13"')
  invalid('ObjectRef="21"', 'ObjectRef="20"')
  invalid('Index="1" ObjectRef="11"', 'Index="2" ObjectRef="11"')
  invalid('ObjectRef="11"', 'ObjectRef="bad"')
  invalid('ObjectRef="99"', 'ObjectRef="12"')
  invalid(link(60, [12, 13]), link(60, [12, 13]).repeat(2))
})

test('link groups may contain multiple clips and a sequence can have unlinked clips', () => {
  const multi = xml.replace(sequence('aa', [1, 2, 3], [60, 61]), sequence('aa', [1, 2, 3], [60]))
    .replace(link(60, [12, 13]), link(60, [12, 13, 14])).replace(link(61, [11, 14]), '')
  assert.deepEqual(timelineIndex(multi, 'aa').links, [{ id: '60', ids: ['12', '13', '14'] }])
})

test('links must resolve to distinct clips of this sequence, excluding transitions', () => {
  for (const ids of [[], [12], [12, 12], [12, 14], [12, 99], [12, 77], [12, 404]]) {
    invalid(link(60, [12, 13]), link(60, ids))
  }
  invalid(link(60, [12, 13]), '')
  invalid('Index="1" ObjectRef="61"', 'Index="1" ObjectRef="60"')
  invalid('Index="1" ObjectRef="61"', 'Index="1" ObjectRef="bad"')
  invalid(sequence('bb', [4, 5], []), sequence('bb', [4, 5], [60]))
})
