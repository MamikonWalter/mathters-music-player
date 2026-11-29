const syncCore = require('./favoritesSync.js')

const DEFAULT_RETRY = 4

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function encodeContent(text) {
  if (typeof Buffer !== 'undefined') return Buffer.from(text, 'utf8').toString('base64')
  return btoa(unescape(encodeURIComponent(text)))
}

function decodeContent(base64) {
  const clean = String(base64 || '').replace(/\n/g, '')
  if (typeof Buffer !== 'undefined') return Buffer.from(clean, 'base64').toString('utf8')
  return decodeURIComponent(escape(atob(clean)))
}

function sanitizeErrorMessage(message) {
  return String(message || 'Ошибка синхронизации.').replace(/gh[pousr]_[A-Za-z0-9_]+/g, '[redacted]')
}

function createGitHubSyncClient(options = {}) {
  const {
    fetch: fetchImpl = globalThis.fetch,
    readLocal,
    writeLocal,
    getMeta,
    writeMeta,
    getConfig,
    emitState,
    now = () => Date.now(),
    sleep = defaultSleep,
    log = () => {},
  } = options

  if (typeof readLocal !== 'function') throw new Error('readLocal required')
  if (typeof writeLocal !== 'function') throw new Error('writeLocal required')
  if (typeof getMeta !== 'function') throw new Error('getMeta required')
  if (typeof writeMeta !== 'function') throw new Error('writeMeta required')
  if (typeof getConfig !== 'function') throw new Error('getConfig required')

  let syncing = false
  let queued = false
  let timer = null

  function getState(metaOverride, configOverride) {
    const meta = metaOverride || getMeta() || {}
    const cfg = configOverride || getConfig() || {}
    const owner = String(cfg.owner || meta.owner || '').trim()
    const repo = String(cfg.repo || meta.repo || '').trim()
    const hasToken = Boolean(String(cfg.token || '').trim())
    return {
      configured: Boolean(owner && repo && hasToken),
      syncing: Boolean(syncing || meta.syncing),
      dirty: Boolean(meta.dirty),
      lastSyncAt: meta.lastSyncAt || null,
      lastError: String(meta.lastError || ''),
      owner,
      repo,
      hasToken,
      file: syncCore.SYNC_FILE,
    }
  }

  function emit(metaOverride, configOverride) {
    if (typeof emitState === 'function') emitState(getState(metaOverride, configOverride))
  }

  function schedulePush(delay = 4000) {
    const meta = getMeta() || {}
    const cfg = getConfig() || {}
    if (!String(cfg.owner || '').trim() || !String(cfg.repo || '').trim() || !String(cfg.token || '').trim()) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      syncNow({ reason: 'scheduled' }).catch(() => {})
    }, Math.max(0, delay))
    if (timer && typeof timer.unref === 'function') timer.unref()
  }

  function cancelScheduledPush() {
    clearTimeout(timer)
    timer = null
  }

  async function ghFetch(url, token, fetchOptions = {}) {
    const res = await fetchImpl(url, {
      ...fetchOptions,
      headers: {
        'Accept': 'application/vnd.github+json',
        'Authorization': `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Mathters-Sync',
        ...(fetchOptions.headers || {}),
      },
    })
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch { json = null }
    return { res, json, text }
  }

  function repoApi(cfg, pathname) {
    return `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}${pathname}`
  }

  async function fetchRemote(cfg) {
    const url = repoApi(cfg, `/contents/${encodeURIComponent(syncCore.SYNC_FILE)}`)
    try {
      const { res, json } = await ghFetch(url, cfg.token)
      if (res.status === 404) return { exists: false, sha: null, data: syncCore.emptySyncData() }
      if (res.status === 401 || res.status === 403) {
        return { error: `GitHub отклонил доступ (${res.status}). Проверьте токен и права Contents: read/write.` }
      }
      if (!res.ok) return { error: `Ошибка чтения GitHub (${res.status}).` }

      if (json && json.type === 'file' && json.encoding === 'base64' && typeof json.content === 'string' && !String(json.content).includes('too large')) {
        try {
          const data = syncCore.normalizeSyncData(JSON.parse(decodeContent(json.content)))
          return { exists: true, sha: json.sha || null, data }
        } catch {
          return { error: 'Файл favorites-sync.json повреждён. Синхронизация остановлена, чтобы не потерять данные.' }
        }
      }

      if (json && json.sha) {
        return await fetchRemoteBlob(cfg, json.sha)
      }
      return { error: 'Неожиданный ответ GitHub при чтении файла синхронизации.' }
    } catch (error) {
      return { error: `Нет доступа к GitHub: ${sanitizeErrorMessage(error.message)}` }
    }
  }

  async function fetchRemoteBlob(cfg, sha) {
    try {
      const { res, json } = await ghFetch(repoApi(cfg, `/git/blobs/${encodeURIComponent(sha)}`), cfg.token)
      if (res.status === 401 || res.status === 403) {
        return { error: `GitHub отклонил доступ (${res.status}). Проверьте токен и права Contents: read/write.` }
      }
      if (!res.ok) return { error: `Ошибка чтения blob GitHub (${res.status}).` }
      if (!json || json.encoding !== 'base64' || typeof json.content !== 'string') {
        return { error: 'Не удалось прочитать большой файл синхронизации.' }
      }
      try {
        const data = syncCore.normalizeSyncData(JSON.parse(decodeContent(json.content)))
        return { exists: true, sha, data }
      } catch {
        return { error: 'Файл favorites-sync.json повреждён. Синхронизация остановлена, чтобы не потерять данные.' }
      }
    } catch (error) {
      return { error: `Нет доступа к GitHub: ${sanitizeErrorMessage(error.message)}` }
    }
  }

  async function defaultBranch(cfg, cache) {
    if (cache.branch) return cache.branch
    try {
      const { res, json } = await ghFetch(repoApi(cfg, ''), cfg.token)
      if (res.ok && json && json.default_branch) {
        cache.branch = String(json.default_branch)
        return cache.branch
      }
    } catch {}
    cache.branch = 'main'
    return cache.branch
  }

  async function putRemote(cfg, text, sha, cache) {
    const body = {
      message: 'sync: update favorites',
      content: encodeContent(text),
      branch: await defaultBranch(cfg, cache),
    }
    if (sha) body.sha = sha
    const { res, json, text: rawText } = await ghFetch(repoApi(cfg, `/contents/${encodeURIComponent(syncCore.SYNC_FILE)}`), cfg.token, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.status === 409 || res.status === 422) {
      throw new Error(`Conflict ${res.status}: ${sanitizeErrorMessage(rawText).slice(0, 200)}`)
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`GitHub отклонил запись (${res.status}). Проверьте токен и права Contents: read/write.`)
    }
    if (!res.ok) throw new Error(`Ошибка записи GitHub (${res.status}): ${sanitizeErrorMessage(rawText).slice(0, 200)}`)
    return json?.content?.sha || sha || null
  }

  async function syncNow({ reason = 'manual' } = {}) {
    const metaBefore = getMeta() || {}
    const cfg = getConfig() || {}
    const owner = String(cfg.owner || '').trim()
    const repo = String(cfg.repo || '').trim()
    const token = String(cfg.token || '').trim()

    if (!owner || !repo || !token) {
      const err = 'Синхронизация не настроена: укажите owner, repo и токен.'
      writeMeta({ ...metaBefore, lastError: err, syncing: false })
      const state = getState()
      emit()
      return { ok: false, error: err, state, favorites: syncCore.syncDataToFavoritesArray(readLocal() || syncCore.emptySyncData()) }
    }

    if (syncing) {
      queued = true
      writeMeta({ ...getMeta(), dirty: true })
      const state = getState()
      emit()
      return { ok: false, queued: true, error: 'Синхронизация уже выполняется.', state, favorites: syncCore.syncDataToFavoritesArray(readLocal() || syncCore.emptySyncData()) }
    }

    syncing = true
    queued = false
    writeMeta({ ...getMeta(), syncing: true, lastError: '' })
    emit()

    const cache = {}
    const maxAttempts = DEFAULT_RETRY
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const remote = await fetchRemote({ owner, repo, token })
        if (remote.error) throw new Error(remote.error)

        const localBeforeMerge = syncCore.normalizeSyncData(readLocal() || syncCore.emptySyncData())
        const remoteData = remote.data || syncCore.emptySyncData()
        const merged = syncCore.mergeSyncData(localBeforeMerge, remoteData)

        // Guard: if remote exists with data and local is completely empty/uninitialized, do not push deletions.
        // Merge already yields remote in this case, but be explicit.
        const localIsEmpty = Object.keys(localBeforeMerge.tracks).length === 0
        const remoteHasData = Object.keys(remoteData.tracks).length > 0
        const mergedText = syncCore.serializeSyncData(merged)
        const remoteText = remote.exists ? syncCore.serializeSyncData(remoteData) : null

        let finalMerged = merged
        let finalMergedText = mergedText
        const pullOnlyEmptyLocal = remote.exists && localIsEmpty && remoteHasData

        if (pullOnlyEmptyLocal) {
          // Pull-only safety: never turn a missing/empty local state into remote deletions.
          finalMerged = remoteData
          finalMergedText = remoteText
        }

        writeLocal(finalMerged)

        const remoteChanged = !pullOnlyEmptyLocal && remoteText !== finalMergedText
        let nextSha = remote.sha || null

        if (remoteChanged) {
          try {
            nextSha = await putRemote({ owner, repo, token }, finalMergedText, remote.exists ? remote.sha : null, cache)
          } catch (error) {
            const msg = String(error.message || '')
            const conflict = /Conflict 409|Conflict 422|conflict|sha/i.test(msg)
            if (conflict && attempt < maxAttempts) {
              log('sync conflict, retrying', { attempt, reason })
              await sleep(250 * attempt)
              continue
            }
            throw error
          }
        }

        // Re-read local: user may have changed favorites during network calls.
        const localAfter = syncCore.normalizeSyncData(readLocal() || syncCore.emptySyncData())
        const afterText = syncCore.serializeSyncData(localAfter)
        const changedDuringSync = afterText !== finalMergedText
        const metaNow = getMeta() || {}
        const dirtyNow = changedDuringSync

        writeMeta({
          ...metaNow,
          syncing: false,
          dirty: dirtyNow,
          lastSyncAt: new Date(now()).toISOString(),
          lastError: '',
        })
        syncing = false
        emit()

        if (dirtyNow) {
          schedulePush(1500)
        }

        return {
          ok: true,
          state: getState(),
          favorites: syncCore.syncDataToFavoritesArray(localAfter),
          sha: nextSha,
        }
      }

      throw new Error('Не удалось синхронизировать после нескольких попыток.')
    } catch (error) {
      const errMsg = sanitizeErrorMessage(error.message || 'Ошибка синхронизации.')
      const metaNow = getMeta() || {}
      writeMeta({ ...metaNow, syncing: false, lastError: errMsg, dirty: Boolean(metaNow.dirty) })
      syncing = false
      emit()
      if (Boolean((getMeta() || {}).dirty)) schedulePush(15000)
      return {
        ok: false,
        error: errMsg,
        state: getState(),
        favorites: syncCore.syncDataToFavoritesArray(readLocal() || syncCore.emptySyncData()),
      }
    } finally {
      syncing = false
      const metaNow = getMeta() || {}
      if (metaNow.syncing) writeMeta({ ...metaNow, syncing: false })
      if (queued) {
        queued = false
        schedulePush(500)
      }
    }
  }

  function markDirty() {
    const meta = getMeta() || {}
    writeMeta({ ...meta, dirty: true, lastError: '' })
  }

  return {
    getState,
    syncNow,
    schedulePush,
    cancelScheduledPush,
    markDirty,
    _internal: { encodeContent, decodeContent, sanitizeErrorMessage },
  }
}

module.exports = {
  createGitHubSyncClient,
  encodeContent,
  decodeContent,
  sanitizeErrorMessage,
}