const fs = require('node:fs')
const path = require('node:path')
const { safeStorage } = require('electron')
const syncCore = require('../../shared/favoritesSync.js')

const DEFAULT_RETRY = 4

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function encodeContent(text) {
  return Buffer.from(text, 'utf8').toString('base64')
}

function decodeContent(base64) {
  return Buffer.from(String(base64 || '').replace(/\n/g, ''), 'base64').toString('utf8')
}

function redact(value) {
  return String(value || '').replace(/gh[pousr]_[A-Za-z0-9_]+/g, '[redacted]')
}

class GitHubFavoritesSync {
  constructor({ userDataDir, configStore, onStateChange }) {
    this.userDataDir = userDataDir
    this.configStore = configStore
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {}
    this.syncFile = path.join(userDataDir, 'favorites-sync.json')
    this.legacyFile = path.join(userDataDir, 'favorites.json')
    this.backupDir = path.join(userDataDir, 'backups')
    this.data = syncCore.emptySyncData()
    this.sha = null
    this.lastSyncAt = null
    this.lastError = ''
    this.syncing = false
    this.dirty = false
    this.timer = null
    this.loaded = false
  }

  getState() {
    return {
      configured: this.isConfigured(),
      syncing: this.syncing,
      dirty: this.dirty,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      owner: this.getConfig().owner,
      repo: this.getConfig().repo,
      hasToken: Boolean(this.getConfig().token),
      file: syncCore.SYNC_FILE,
    }
  }

  emit() {
    this.onStateChange(this.getState())
  }

  getConfig() {
    const cfg = this.configStore.get() || {}
    const sync = cfg.sync && typeof cfg.sync === 'object' ? cfg.sync : {}
    return {
      owner: String(sync.owner || '').trim(),
      repo: String(sync.repo || '').trim(),
      token: this.decryptToken(sync.tokenEnc),
    }
  }

  isConfigured() {
    const { owner, repo, token } = this.getConfig()
    return Boolean(owner && repo && token)
  }

  decryptToken(tokenEnc) {
    if (!tokenEnc) return ''
    try {
      if (!safeStorage.isEncryptionAvailable()) return ''
      const buf = Buffer.from(String(tokenEnc), 'base64')
      return String(safeStorage.decryptString(buf) || '').trim()
    } catch {
      return ''
    }
  }

  encryptToken(token) {
    const value = String(token || '').trim()
    if (!value) return ''
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Безопасное хранилище Windows недоступно. Не удалось сохранить токен.')
    }
    return safeStorage.encryptString(value).toString('base64')
  }

  saveConfig({ owner, repo, token }) {
    const cfg = this.configStore.get() || {}
    const prev = cfg.sync && typeof cfg.sync === 'object' ? cfg.sync : {}
    const nextSync = {
      ...prev,
      owner: String(owner || '').trim(),
      repo: String(repo || '').trim(),
    }
    const tokenValue = String(token || '').trim()
    if (tokenValue) nextSync.tokenEnc = this.encryptToken(tokenValue)
    if (tokenValue === '' && token === '') nextSync.tokenEnc = ''
    this.configStore.set({ ...cfg, sync: nextSync })
    this.lastError = ''
    this.emit()
    return this.getState()
  }

  ensureBackup(reason = 'migration') {
    try {
      fs.mkdirSync(this.backupDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      if (fs.existsSync(this.legacyFile)) {
        const backup = path.join(this.backupDir, `favorites.${reason}-${stamp}.json`)
        if (!fs.existsSync(backup)) fs.copyFileSync(this.legacyFile, backup)
      }
      if (fs.existsSync(this.syncFile)) {
        const backup = path.join(this.backupDir, `favorites-sync.${reason}-${stamp}.json`)
        if (!fs.existsSync(backup)) fs.copyFileSync(this.syncFile, backup)
      }
    } catch (error) {
      console.warn('[sync] backup failed:', redact(error.message))
    }
  }

  load() {
    if (this.loaded) return this.data
    this.ensureBackup('startup')
    try {
      if (fs.existsSync(this.syncFile)) {
        const raw = JSON.parse(fs.readFileSync(this.syncFile, 'utf8'))
        this.data = syncCore.normalizeSyncData(raw)
        this.loaded = true
        return this.data
      }
    } catch (error) {
      console.warn('[sync] local sync state corrupt, will try legacy favorites:', redact(error.message))
    }

    try {
      if (fs.existsSync(this.legacyFile)) {
        const raw = JSON.parse(fs.readFileSync(this.legacyFile, 'utf8'))
        if (Array.isArray(raw)) {
          this.ensureBackup('pre-migration')
          this.data = syncCore.favoritesArrayToSyncData(raw)
          this.persistLocal()
          this.loaded = true
          this.dirty = this.isConfigured()
          return this.data
        }
        // If favorites.json already has sync-like object, accept it.
        if (raw && typeof raw === 'object' && raw.tracks) {
          this.ensureBackup('pre-migration')
          this.data = syncCore.normalizeSyncData(raw)
          this.persistLocal()
          this.loaded = true
          this.dirty = this.isConfigured()
          return this.data
        }
      }
    } catch (error) {
      console.warn('[sync] legacy favorites read failed:', redact(error.message))
    }

    this.data = syncCore.emptySyncData()
    this.persistLocal()
    this.loaded = true
    return this.data
  }

  persistLocal() {
    fs.mkdirSync(this.userDataDir, { recursive: true })
    const text = syncCore.serializeSyncData(this.data)
    const tmp = `${this.syncFile}.tmp`
    fs.writeFileSync(tmp, text, 'utf8')
    fs.renameSync(tmp, this.syncFile)
    // keep legacy favorites.json as derived array for safety/compat
    const favTmp = `${this.legacyFile}.tmp`
    fs.writeFileSync(favTmp, JSON.stringify(syncCore.syncDataToFavoritesArray(this.data), null, 2), 'utf8')
    fs.renameSync(favTmp, this.legacyFile)
  }

  listFavorites() {
    this.load()
    return syncCore.syncDataToFavoritesArray(this.data)
  }

  toggleFavorite(track) {
    this.load()
    const result = syncCore.applyToggle(this.data, track, Date.now())
    this.data = result.data
    this.persistLocal()
    this.dirty = true
    this.lastError = ''
    this.emit()
    this.schedulePush()
    return { favorites: this.listFavorites(), added: result.added }
  }

  upsertActiveFavorite(track, now = Date.now(), opts = {}) {
    this.load()
    const normalized = syncCore.normalizeTrack({ ...track, addedAt: track?.addedAt ?? now, deletedAt: null })
    if (!normalized) return { changed: false, favorites: this.listFavorites() }
    const existing = this.data.tracks[normalized.id]
    if (existing && !syncCore.isDeleted(existing)) {
      this.data.tracks[normalized.id] = {
        ...existing,
        ...normalized,
        addedAt: existing.addedAt || normalized.addedAt || now,
        deletedAt: null,
      }
      this.persistLocal()
      this.dirty = true
      if (!opts.silent) { this.emit(); this.schedulePush(); }
      return { changed: false, favorites: this.listFavorites(), already: true }
    }
    const ts = Number(now)
    this.data.tracks[normalized.id] = {
      ...(existing || {}),
      ...normalized,
      addedAt: Number.isFinite(ts) ? Math.max(0, Math.round(ts)) : Date.now(),
      deletedAt: null,
    }
    this.persistLocal()
    this.dirty = true
    this.lastError = ''
    if (!opts.silent) { this.emit(); this.schedulePush(); }
    return { changed: true, favorites: this.listFavorites() }
  }

  replaceFavoritesArray(nextArray) {
    // Used for Spotify import integration: replace active set representation carefully.
    // We convert array to active tracks; tracks missing from nextArray become deleted now if they were active.
    this.load()
    const now = Date.now()
    const next = syncCore.favoritesArrayToSyncData(nextArray)
    const merged = syncCore.normalizeSyncData(this.data)
    const nextIds = new Set(Object.keys(next.tracks))
    for (const id of Object.keys(merged.tracks)) {
      const existing = merged.tracks[id]
      if (existing && !syncCore.isDeleted(existing) && !nextIds.has(id)) {
        merged.tracks[id] = { ...existing, deletedAt: now }
      }
    }
    for (const [id, track] of Object.entries(next.tracks)) {
      const existing = merged.tracks[id]
      if (existing && !syncCore.isDeleted(existing)) {
        merged.tracks[id] = { ...existing, ...track, addedAt: existing.addedAt || track.addedAt || 0, deletedAt: null }
      } else {
        merged.tracks[id] = { ...(existing || {}), ...track, addedAt: track.addedAt || now, deletedAt: null }
      }
    }
    this.data = merged
    this.persistLocal()
    this.dirty = true
    this.lastError = ''
    this.emit()
    this.schedulePush()
    return this.listFavorites()
  }

  schedulePush(delay = 4000) {
    if (!this.isConfigured()) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.syncNow({ reason: 'debounced' }).catch(() => {})
    }, delay)
  }

  async syncNow({ reason = 'manual' } = {}) {
    this.load()
    if (!this.isConfigured()) {
      this.lastError = 'Синхронизация не настроена: укажите owner, repo и токен.'
      this.emit()
      return { ok: false, error: this.lastError, state: this.getState(), favorites: this.listFavorites() }
    }
    if (this.syncing) {
      return { ok: false, error: 'Синхронизация уже выполняется.', state: this.getState(), favorites: this.listFavorites() }
    }
    if (reason !== 'manual' && !this.dirty && this.lastSyncAt) {
      const age = Date.now() - Date.parse(this.lastSyncAt)
      if (Number.isFinite(age) && age < 30000) {
        return { ok: true, skipped: true, state: this.getState(), favorites: this.listFavorites() }
      }
    }
    this.syncing = true
    this.lastError = ''
    this.emit()
    try {
      const before = syncCore.serializeSyncData(this.data)
      await this.syncWithRetry()
      this.lastSyncAt = new Date().toISOString()
      const after = syncCore.serializeSyncData(this.data)
      if (after === before || !this.dirty) this.dirty = false
      this.lastError = ''
      this.persistLocal()
      this.emit()
      return { ok: true, state: this.getState(), favorites: this.listFavorites() }
    } catch (error) {
      this.lastError = redact(error.message || 'Ошибка синхронизации.')
      if (this.isConfigured() && this.dirty) this.schedulePush(15000)
      this.emit()
      return { ok: false, error: this.lastError, state: this.getState(), favorites: this.listFavorites() }
    } finally {
      this.syncing = false
      this.emit()
    }
  }

  async syncWithRetry() {
    const { owner, repo } = this.getConfig()
    const maxAttempts = DEFAULT_RETRY
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const remote = await this.fetchRemote()
      // remote === null means hard read failure; never overwrite remote.
      if (remote && remote.error) throw new Error(remote.error)

      const remoteData = remote && remote.data ? remote.data : syncCore.emptySyncData()
      const merged = syncCore.mergeSyncData(this.data, remoteData)

      // If nothing changed and no remote file, still create it when configured.
      const mergedText = syncCore.serializeSyncData(merged)
      const remoteText = remote && remote.data ? syncCore.serializeSyncData(remoteData) : null
      const localChanged = syncCore.serializeSyncData(this.data) !== mergedText
      const remoteChanged = remoteText !== mergedText

      this.data = merged
      this.persistLocal()
      this.emit()

      if (!remoteChanged && remote && remote.exists) {
        this.sha = remote.sha
        return
      }

      try {
        const sha = await this.putRemote(mergedText, remote ? remote.sha : null)
        this.sha = sha || this.sha
        // If local data changed during upload (e.g. Spotify import), keep dirty for next sync.
        const afterText = syncCore.serializeSyncData(this.data)
        if (afterText !== mergedText) {
          this.dirty = true
          this.schedulePush(2000)
        }
        return
      } catch (error) {
        const msg = String(error.message || '')
        const conflict = /409|422|conflict|sha/i.test(msg)
        if (conflict && attempt < maxAttempts) {
          await sleep(250 * attempt)
          continue
        }
        throw error
      }
    }
    throw new Error('Не удалось синхронизировать после нескольких попыток.')
  }

  headers() {
    const { token } = this.getConfig()
    return {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Mathters-Sync',
    }
  }

  async gh(url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: { ...this.headers(), ...(options.headers || {}) },
    })
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch { json = null }
    return { res, json, text }
  }

  repoApi(pathname) {
    const { owner, repo } = this.getConfig()
    return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${pathname}`
  }

  async fetchRemote() {
    const { owner, repo } = this.getConfig()
    if (!owner || !repo) return { error: 'Не указаны owner/repo.' }
    const url = this.repoApi(`/contents/${encodeURIComponent(syncCore.SYNC_FILE)}`)
    try {
      const { res, json } = await this.gh(url)
      if (res.status === 404) return { exists: false, sha: null, data: syncCore.emptySyncData() }
      if (res.status === 401 || res.status === 403) {
        return { error: `GitHub отклонил доступ (${res.status}). Проверьте токен и права Contents: read/write.` }
      }
      if (!res.ok) return { error: `Ошибка чтения GitHub (${res.status}).` }
      if (json && json.type === 'file' && json.encoding === 'base64' && json.content && !json.content.includes('too large')) {
        const decoded = decodeContent(json.content)
        try {
          const data = syncCore.normalizeSyncData(JSON.parse(decoded))
          return { exists: true, sha: json.sha, data }
        } catch {
          return { error: 'Файл favorites-sync.json повреждён. Синхронизация остановлена, чтобы не потерять данные.' }
        }
      }
      // Large file fallback via Git Blob API
      if (json && json.sha) {
        return await this.fetchRemoteBlob(json.sha)
      }
      return { error: 'Неожиданный ответ GitHub при чтении файла синхронизации.' }
    } catch (error) {
      return { error: `Нет доступа к GitHub: ${redact(error.message)}` }
    }
  }

  async fetchRemoteBlob(sha) {
    try {
      const { res, json } = await this.gh(this.repoApi(`/git/blobs/${encodeURIComponent(sha)}`))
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
      return { error: `Нет доступа к GitHub: ${redact(error.message)}` }
    }
  }

  async putRemote(text, sha) {
    const size = Buffer.byteLength(text, 'utf8')
    if (size > syncCore.MAX_CONTENTS_API_BYTES) {
      return await this.putRemoteViaGitData(text)
    }
    const body = {
      message: 'sync: update favorites',
      content: encodeContent(text),
      branch: await this.defaultBranch(),
    }
    if (sha) body.sha = sha
    const { res, json, text: rawText } = await this.gh(this.repoApi(`/contents/${encodeURIComponent(syncCore.SYNC_FILE)}`), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.status === 409 || res.status === 422) {
      throw new Error(`Conflict ${res.status}: ${redact(rawText).slice(0, 200)}`)
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`GitHub отклонил запись (${res.status}). Проверьте токен и права Contents: read/write.`)
    }
    if (!res.ok) throw new Error(`Ошибка записи GitHub (${res.status}): ${redact(rawText).slice(0, 200)}`)
    return json?.content?.sha || null
  }

  async defaultBranch() {
    if (this._defaultBranch) return this._defaultBranch
    try {
      const { res, json } = await this.gh(this.repoApi(''))
      if (res.ok && json && json.default_branch) {
        this._defaultBranch = String(json.default_branch)
        return this._defaultBranch
      }
    } catch {}
    this._defaultBranch = 'main'
    return this._defaultBranch
  }

  async putRemoteViaGitData(text) {
    // Fallback for >1MB files: create blob, tree, commit, update ref.
    const branch = await this.defaultBranch()
    const refName = `heads/${branch}`
    const refRes = await this.gh(this.repoApi(`/git/ref/${encodeURIComponent(refName)}`))
    if (!refRes.res.ok || !refRes.json?.object?.sha) throw new Error(`Не удалось получить ref GitHub (${refRes.res.status}).`)
    const headSha = refRes.json.object.sha

    const commitRes = await this.gh(this.repoApi(`/git/commits/${encodeURIComponent(headSha)}`))
    if (!commitRes.res.ok || !commitRes.json?.tree?.sha) throw new Error(`Не удалось получить commit GitHub (${commitRes.res.status}).`)
    const baseTreeSha = commitRes.json.tree.sha

    const blobRes = await this.gh(this.repoApi('/git/blobs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: encodeContent(text), encoding: 'base64' }),
    })
    if (!blobRes.res.ok || !blobRes.json?.sha) throw new Error(`Не удалось создать blob GitHub (${blobRes.res.status}).`)

    const treeRes = await this.gh(this.repoApi('/git/trees'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        base_tree: baseTreeSha,
        tree: [{ path: syncCore.SYNC_FILE, mode: '100644', type: 'blob', sha: blobRes.json.sha }],
      }),
    })
    if (!treeRes.res.ok || !treeRes.json?.sha) throw new Error(`Не удалось создать tree GitHub (${treeRes.res.status}).`)

    const newCommitRes = await this.gh(this.repoApi('/git/commits'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'sync: update favorites', tree: treeRes.json.sha, parents: [headSha] }),
    })
    if (!newCommitRes.res.ok || !newCommitRes.json?.sha) throw new Error(`Не удалось создать commit GitHub (${newCommitRes.res.status}).`)

    const updateRes = await this.gh(this.repoApi(`/git/refs/${encodeURIComponent(refName)}`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha: newCommitRes.json.sha, force: false }),
    })
    if (updateRes.res.status === 409 || updateRes.res.status === 422) {
      throw new Error(`Conflict ${updateRes.res.status}`)
    }
    if (!updateRes.res.ok) throw new Error(`Не удалось обновить ref GitHub (${updateRes.res.status}).`)
    return blobRes.json.sha
  }
}

module.exports = { GitHubFavoritesSync }
