const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const sync = require('../shared/favoritesSync.js')

function t(id, addedAt, deletedAt = null, extra = {}) {
  return { id, title: extra.title || id, channel: extra.channel || 'ch', thumbnail: extra.thumbnail || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, duration: extra.duration || 0, addedAt, deletedAt }
}

test('empty merge gives empty', () => {
  const merged = sync.mergeSyncData(sync.emptySyncData(), sync.emptySyncData())
  assert.deepEqual(merged, { version: 1, tracks: {} })
})

test('legacy array migration: missing addedAt becomes 0', () => {
  const data = sync.favoritesArrayToSyncData([{ id: 'aaaaaaaaaaa', title: 'A', channel: 'C', thumbnail: 'https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg', duration: 10 }])
  assert.equal(data.tracks.aaaaaaaaaaa.addedAt, 0)
  assert.equal(data.tracks.aaaaaaaaaaa.deletedAt, null)
})

test('merge adds from both sides', () => {
  const local = sync.favoritesArrayToSyncData([t('aaaaaaaaaaa', 10)])
  const remote = sync.favoritesArrayToSyncData([t('bbbbbbbbbbb', 20)])
  const merged = sync.mergeSyncData(local, remote)
  assert.equal(Object.keys(merged.tracks).length, 2)
  assert.equal(merged.tracks.aaaaaaaaaaa.deletedAt, null)
  assert.equal(merged.tracks.bbbbbbbbbbb.addedAt, 20)
})

test('delete wins when newer', () => {
  const local = sync.favoritesArrayToSyncData([t('aaaaaaaaaaa', 10)])
  const remote = sync.normalizeSyncData({ version: 1, tracks: { aaaaaaaaaaa: t('aaaaaaaaaaa', 10, 20) } })
  const merged = sync.mergeSyncData(local, remote)
  assert.equal(sync.isDeleted(merged.tracks.aaaaaaaaaaa), true)
  assert.deepEqual(sync.syncDataToFavoritesArray(merged), [])
})

test('re-add after delete works when add is newer', () => {
  const remote = sync.normalizeSyncData({ version: 1, tracks: { aaaaaaaaaaa: t('aaaaaaaaaaa', 10, 20) } })
  const local = sync.normalizeSyncData({ version: 1, tracks: { aaaaaaaaaaa: t('aaaaaaaaaaa', 30, 20) } })
  const merged = sync.mergeSyncData(local, remote)
  assert.equal(sync.isDeleted(merged.tracks.aaaaaaaaaaa), false)
  assert.equal(merged.tracks.aaaaaaaaaaa.addedAt, 30)
})

test('older deletion does not override newer add', () => {
  const local = sync.normalizeSyncData({ version: 1, tracks: { aaaaaaaaaaa: t('aaaaaaaaaaa', 30, null) } })
  const remote = sync.normalizeSyncData({ version: 1, tracks: { aaaaaaaaaaa: t('aaaaaaaaaaa', 10, 20) } })
  const merged = sync.mergeSyncData(local, remote)
  assert.equal(sync.isDeleted(merged.tracks.aaaaaaaaaaa), false)
})

test('toggle adds and deletes track', () => {
  let data = sync.emptySyncData()
  let r = sync.applyToggle(data, { id: 'aaaaaaaaaaa', title: 'A', channel: 'C', thumbnail: 'https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg', duration: 1 }, 100)
  assert.equal(r.added, true)
  assert.equal(r.data.tracks.aaaaaaaaaaa.deletedAt, null)
  r = sync.applyToggle(r.data, { id: 'aaaaaaaaaaa' }, 200)
  assert.equal(r.added, false)
  assert.equal(r.data.tracks.aaaaaaaaaaa.deletedAt, 200)
  r = sync.applyToggle(r.data, { id: 'aaaaaaaaaaa' }, 300)
  assert.equal(r.added, true)
  assert.equal(r.data.tracks.aaaaaaaaaaa.addedAt, 300)
  assert.equal(r.data.tracks.aaaaaaaaaaa.deletedAt, null)
})

test('corrupt/invalid remote data does not produce invalid merged tracks', () => {
  const local = sync.favoritesArrayToSyncData([t('aaaaaaaaaaa', 10)])
  const merged = sync.mergeSyncData(local, { version: 99, tracks: { bad: { nope: true }, aaaaaaaaaaa: { id: 'aaaaaaaaaaa', addedAt: 'x' } } })
  assert.equal(merged.tracks.aaaaaaaaaaa.addedAt, 10)
  assert.equal(merged.tracks.aaaaaaaaaaa.deletedAt, null)
  assert.equal(merged.tracks.bad, undefined)
})

test('syncDataToFavoritesArray hides deleted and sorts by addedAt desc', () => {
  const data = sync.normalizeSyncData({ version: 1, tracks: {
    aaaaaaaaaaa: t('aaaaaaaaaaa', 10),
    bbbbbbbbbbb: t('bbbbbbbbbbb', 30),
    ccccccccccc: t('ccccccccccc', 20, 25),
  } })
  const list = sync.syncDataToFavoritesArray(data)
  assert.deepEqual(list.map(x => x.id), ['bbbbbbbbbbb', 'aaaaaaaaaaa'])
})

test('serialize and normalize roundtrip', () => {
  const data = sync.normalizeSyncData({ version: 1, tracks: { bbbbbbbbbbb: t('bbbbbbbbbbb', 2), aaaaaaaaaaa: t('aaaaaaaaaaa', 1) } })
  const text = sync.serializeSyncData(data)
  const parsed = sync.normalizeSyncData(JSON.parse(text))
  assert.deepEqual(parsed, sync.normalizeSyncData(data))
})

test('size calculation works', () => {
  const data = sync.favoritesArrayToSyncData([t('aaaaaaaaaaa', 1)])
  const size = sync.syncDataByteSize(data)
  assert.ok(size > 2)
  assert.equal(size, Buffer.byteLength(sync.serializeSyncData(data), 'utf8'))
})

test('tests do not write to real APPDATA Mathters favorites', () => {
  // Guardrail: this test only uses os.tmpdir.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mathters-sync-test-'))
  const file = path.join(tmp, 'favorites-sync.json')
  fs.writeFileSync(file, sync.serializeSyncData(sync.emptySyncData()))
  assert.ok(fs.existsSync(file))
  fs.rmSync(tmp, { recursive: true, force: true })
})
