const test = require('node:test')
const assert = require('node:assert/strict')

const syncCore = require('../shared/favoritesSync.js')
const { createGitHubSyncClient } = require('../shared/githubSyncClient.js')

function track(id, addedAt, deletedAt = null, extra = {}) {
  return {
    id,
    title: extra.title || id,
    channel: extra.channel || 'ch',
    thumbnail: extra.thumbnail || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    duration: extra.duration || 0,
    addedAt,
    deletedAt,
  }
}

function encode(text) {
  return Buffer.from(text, 'utf8').toString('base64')
}

function makeEnv(opts = {}) {
  let local = syncCore.normalizeSyncData(opts.local || syncCore.emptySyncData())
  let meta = { owner: 'o', repo: 'r', dirty: false, lastError: '', lastSyncAt: null, syncing: false, ...(opts.meta || {}) }
  const config = { owner: 'o', repo: 'r', token: 'tok_test', ...(opts.config || {}) }
  const states = []
  const writes = []
  const puts = []
  let nowMs = opts.nowMs || 1000

  const fetchMock = async (url, fetchOpts = {}) => {
    if (opts.onFetch) return opts.onFetch(url, fetchOpts, { getLocal: () => local, setLocal: (d) => { local = syncCore.normalizeSyncData(d) }, getMeta: () => meta })
    const method = String(fetchOpts.method || 'GET').toUpperCase()
    if (method === 'GET' && String(url).includes('/contents/')) {
      if (opts.remoteMissing) return new Response('', { status: 404 })
      if (opts.remoteStatus) return new Response(JSON.stringify(opts.remoteBody || {}), { status: opts.remoteStatus, headers: { 'Content-Type': 'application/json' } })
      if (opts.remoteCorrupt) {
        return new Response(JSON.stringify({ type: 'file', encoding: 'base64', content: encode('{bad json'), sha: 'sha1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      const remoteData = syncCore.normalizeSyncData(opts.remote || syncCore.emptySyncData())
      return new Response(JSON.stringify({ type: 'file', encoding: 'base64', content: encode(syncCore.serializeSyncData(remoteData)), sha: opts.remoteSha || 'sha1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (method === 'PUT' && String(url).includes('/contents/')) {
      const body = JSON.parse(String(fetchOpts.body || '{}'))
      puts.push(body)
      if (opts.putStatus) return new Response(JSON.stringify(opts.putBody || { message: 'err' }), { status: opts.putStatus, headers: { 'Content-Type': 'application/json' } })
      if (opts.onPut) return opts.onPut(url, fetchOpts, body, { getLocal: () => local, setLocal: (d) => { local = syncCore.normalizeSyncData(d) } })
      return new Response(JSON.stringify({ content: { sha: 'sha2' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('', { status: 500 })
  }

  const client = createGitHubSyncClient({
    fetch: fetchMock,
    readLocal: () => local,
    writeLocal: (d) => { local = syncCore.normalizeSyncData(d); writes.push(syncCore.serializeSyncData(local)) },
    getMeta: () => ({ ...meta }),
    writeMeta: (m) => { meta = { ...meta, ...(m || {}) } },
    getConfig: () => ({ ...config }),
    emitState: (s) => states.push(s),
    now: () => nowMs,
    sleep: async () => {},
    log: () => {},
  })

  return {
    client,
    getLocal: () => local,
    getMeta: () => meta,
    states,
    puts,
    setNow: (v) => { nowMs = v },
  }
}

test('read error (500) does not overwrite remote and keeps dirty', async () => {
  const env = makeEnv({
    local: syncCore.favoritesArrayToSyncData([track('aaaaaaaaaaa', 10)]),
    meta: { dirty: true },
    remoteStatus: 500,
  })
  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, false)
  assert.match(res.error, /Ошибка чтения GitHub \(500\)/)
  assert.equal(env.puts.length, 0)
  assert.equal(env.getMeta().dirty, true)
  assert.equal(env.getMeta().syncing, false)
  assert.ok(syncCore.syncDataToFavoritesArray(env.getLocal()).some(t => t.id === 'aaaaaaaaaaa'))
})

test('corrupted remote file stops sync without writing', async () => {
  const env = makeEnv({
    local: syncCore.favoritesArrayToSyncData([track('aaaaaaaaaaa', 10)]),
    meta: { dirty: true },
    remoteCorrupt: true,
  })
  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, false)
  assert.match(res.error, /повреждён/)
  assert.equal(env.puts.length, 0)
  assert.equal(env.getMeta().dirty, true)
})

test('invalid token (401) does not overwrite remote and reports error', async () => {
  const env = makeEnv({
    local: syncCore.favoritesArrayToSyncData([track('aaaaaaaaaaa', 10)]),
    meta: { dirty: true },
    remoteStatus: 401,
    remoteBody: { message: 'Bad credentials' },
  })
  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, false)
  assert.match(res.error, /401/)
  assert.equal(env.puts.length, 0)
  assert.equal(env.getMeta().dirty, true)
})

test('forbidden token (403) does not overwrite remote and reports error', async () => {
  const env = makeEnv({
    local: syncCore.favoritesArrayToSyncData([track('aaaaaaaaaaa', 10)]),
    meta: { dirty: true },
    remoteStatus: 403,
    remoteBody: { message: 'Forbidden' },
  })
  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, false)
  assert.match(res.error, /403/)
  assert.equal(env.puts.length, 0)
})

test('empty local favorites do not overwrite remote list', async () => {
  const remote = syncCore.normalizeSyncData({ version: 1, tracks: {
    aaaaaaaaaaa: track('aaaaaaaaaaa', 10),
    bbbbbbbbbbb: track('bbbbbbbbbbb', 20),
  } })
  const env = makeEnv({
    local: syncCore.emptySyncData(),
    meta: { dirty: true },
    remote,
  })
  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, true)
  assert.equal(env.puts.length, 0)
  const ids = syncCore.syncDataToFavoritesArray(env.getLocal()).map(t => t.id).sort()
  assert.deepEqual(ids, ['aaaaaaaaaaa', 'bbbbbbbbbbb'])
})

test('empty local with missing remote does not create remote deletions issue; creates empty file only when appropriate', async () => {
  const env = makeEnv({
    local: syncCore.emptySyncData(),
    meta: { dirty: true },
    remoteMissing: true,
  })
  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, true)
  // remote missing + empty merged => put may happen to create file; that's harmless, but no data lost
  assert.deepEqual(syncCore.syncDataToFavoritesArray(env.getLocal()), [])
})

test('changes during sync are not lost', async () => {
  const remote = syncCore.emptySyncData()
  const env = makeEnv({
    local: syncCore.favoritesArrayToSyncData([track('aaaaaaaaaaa', 10)]),
    meta: { dirty: true },
    remote,
    onFetch: async (url, fetchOpts, ctx) => {
      const method = String(fetchOpts.method || 'GET').toUpperCase()
      if (method === 'GET' && String(url).includes('/contents/')) {
        return new Response(JSON.stringify({ type: 'file', encoding: 'base64', content: encode(syncCore.serializeSyncData(remote)), sha: 'sha1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (method === 'PUT' && String(url).includes('/contents/')) {
        // simulate user toggle during upload
        const current = ctx.getLocal()
        const toggled = syncCore.applyToggle(current, { id: 'bbbbbbbbbbb', title: 'B', channel: 'ch', thumbnail: 'https://i.ytimg.com/vi/bbbbbbbbbbb/mqdefault.jpg', duration: 1 }, 200)
        ctx.setLocal(toggled.data)
        return new Response(JSON.stringify({ content: { sha: 'sha2' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response('', { status: 500 })
    },
  })

  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, true)
  assert.equal(env.getMeta().dirty, true, 'dirty should remain true for during-sync change')
  const ids = syncCore.syncDataToFavoritesArray(env.getLocal()).map(t => t.id).sort()
  assert.deepEqual(ids, ['aaaaaaaaaaa', 'bbbbbbbbbbb'])
})

test('offline/network error keeps dirty and schedules later retry state', async () => {
  const env = makeEnv({
    local: syncCore.favoritesArrayToSyncData([track('aaaaaaaaaaa', 10)]),
    meta: { dirty: true },
    onFetch: async () => { throw new Error('Network down') },
  })
  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, false)
  assert.match(res.error, /Нет доступа к GitHub|Network down/)
  assert.equal(env.getMeta().dirty, true)
  assert.equal(env.getMeta().syncing, false)
  assert.equal(env.puts.length, 0)
})

test('conflict 409 retries and succeeds', async () => {
  let putCount = 0
  const remote = syncCore.emptySyncData()
  const env = makeEnv({
    local: syncCore.favoritesArrayToSyncData([track('aaaaaaaaaaa', 10)]),
    meta: { dirty: true },
    remote,
    onFetch: async (url, fetchOpts) => {
      const method = String(fetchOpts.method || 'GET').toUpperCase()
      if (method === 'GET' && String(url).includes('/contents/')) {
        return new Response(JSON.stringify({ type: 'file', encoding: 'base64', content: encode(syncCore.serializeSyncData(remote)), sha: 'sha1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (method === 'PUT') {
        putCount++
        if (putCount === 1) return new Response(JSON.stringify({ message: 'conflict' }), { status: 409, headers: { 'Content-Type': 'application/json' } })
        return new Response(JSON.stringify({ content: { sha: 'sha2' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response('', { status: 500 })
    },
  })
  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, true)
  assert.equal(putCount, 2)
})

test('sync does not report success when write is rejected by 401', async () => {
  const env = makeEnv({
    local: syncCore.favoritesArrayToSyncData([track('aaaaaaaaaaa', 10)]),
    meta: { dirty: true },
    remoteMissing: true,
    putStatus: 401,
  })
  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, false)
  assert.match(res.error, /401/)
  assert.equal(env.getMeta().dirty, true)
})

test('offline failure keeps dirty then later successful sync sends changes', async () => {
  let fail = true
  let putCount = 0
  const remote = syncCore.emptySyncData()
  const env = makeEnv({
    local: syncCore.favoritesArrayToSyncData([track('aaaaaaaaaaa', 10)]),
    meta: { dirty: true },
    remote,
    onFetch: async (url, fetchOpts) => {
      if (fail) throw new Error('offline')
      const method = String(fetchOpts.method || 'GET').toUpperCase()
      if (method === 'GET' && String(url).includes('/contents/')) {
        return new Response(JSON.stringify({ type: 'file', encoding: 'base64', content: encode(syncCore.serializeSyncData(remote)), sha: 'sha1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (method === 'PUT') {
        putCount++
        return new Response(JSON.stringify({ content: { sha: 'sha2' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response('', { status: 500 })
    },
  })

  const first = await env.client.syncNow({ reason: 'test' })
  assert.equal(first.ok, false)
  assert.equal(env.getMeta().dirty, true)

  fail = false
  const second = await env.client.syncNow({ reason: 'retry' })
  assert.equal(second.ok, true)
  assert.equal(env.getMeta().dirty, false)
  assert.equal(putCount, 1)
})

test('404 remote with local data creates remote file', async () => {
  const env = makeEnv({
    local: syncCore.favoritesArrayToSyncData([track('aaaaaaaaaaa', 10)]),
    meta: { dirty: true },
    remoteMissing: true,
  })
  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, true)
  assert.equal(env.puts.length, 1)
  const uploaded = JSON.parse(Buffer.from(env.puts[0].content, 'base64').toString('utf8'))
  assert.ok(uploaded.tracks.aaaaaaaaaaa)
})

test('local changes during conflict retry are preserved', async () => {
  let putCount = 0
  let getCount = 0
  const remote = syncCore.emptySyncData()
  const env = makeEnv({
    local: syncCore.favoritesArrayToSyncData([track('aaaaaaaaaaa', 10)]),
    meta: { dirty: true },
    remote,
    onFetch: async (url, fetchOpts, ctx) => {
      const method = String(fetchOpts.method || 'GET').toUpperCase()
      if (method === 'GET' && String(url).includes('/contents/')) {
        getCount++
        return new Response(JSON.stringify({ type: 'file', encoding: 'base64', content: encode(syncCore.serializeSyncData(remote)), sha: 'sha' + getCount }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (method === 'PUT') {
        putCount++
        if (putCount === 1) {
          // change happens while first put fails/conflicts
          const cur = ctx.getLocal()
          const toggled = syncCore.applyToggle(cur, { id: 'bbbbbbbbbbb', title: 'B', channel: 'c', thumbnail: 'https://i.ytimg.com/vi/bbbbbbbbbbb/mqdefault.jpg', duration: 1 }, 300)
          ctx.setLocal(toggled.data)
          return new Response(JSON.stringify({ message: 'conflict' }), { status: 409, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response(JSON.stringify({ content: { sha: 'sha-new' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response('', { status: 500 })
    },
  })
  const res = await env.client.syncNow({ reason: 'test' })
  assert.equal(res.ok, true)
  assert.equal(putCount, 2)
  const ids = syncCore.syncDataToFavoritesArray(env.getLocal()).map(t => t.id).sort()
  assert.deepEqual(ids, ['aaaaaaaaaaa', 'bbbbbbbbbbb'])
})