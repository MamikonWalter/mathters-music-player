import { Capacitor, registerPlugin } from '@capacitor/core'
import * as syncCore from '../../shared/favoritesSync.js'

const SecureStore = registerPlugin('SecureStore')
const isElectron = typeof window !== 'undefined' && Boolean(window.api)
const isAndroid = !isElectron && Capacitor.getPlatform() === 'android'

function ytId(value) {
  return /^[\w-]{11}$/.test(String(value || ''))
}

function sanitizeTrack(track) {
  if (!track || typeof track !== 'object') return null
  const id = String(track.id || '')
  if (!ytId(id)) return null
  const thumbnail = String(track.thumbnail || '')
  const duration = Number(track.duration)
  return {
    id,
    title: String(track.title || 'Без названия').slice(0, 300),
    channel: String(track.channel || '').slice(0, 200),
    thumbnail: /^https:\/\//.test(thumbnail) ? thumbnail : `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    duration: Number.isFinite(duration) ? Math.max(0, Math.round(duration)) : 0,
  }
}

async function secureGet(key) {
  try {
    const res = await SecureStore.get({ key })
    return res?.value ?? null
  } catch {
    return null
  }
}
async function secureSet(key, value) {
  if (value == null || value === '') return SecureStore.remove({ key })
  return SecureStore.set({ key, value: String(value) })
}

const LS_SYNC = 'mathters:sync-state'
const LS_FAV = 'mathters:favorites-sync'

function readLocalSyncData() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_FAV) || 'null')
    if (raw) return syncCore.normalizeSyncData(raw)
  } catch {}
  return syncCore.emptySyncData()
}
function writeLocalSyncData(data) {
  const normalized = syncCore.normalizeSyncData(data)
  localStorage.setItem(LS_FAV, syncCore.serializeSyncData(normalized))
  return normalized
}
function readSyncMeta() {
  try { return JSON.parse(localStorage.getItem(LS_SYNC) || '{}') || {} } catch { return {} }
}
function writeSyncMeta(meta) { localStorage.setItem(LS_SYNC, JSON.stringify(meta || {})) }

function emitSyncState(state) {
  window.dispatchEvent(new CustomEvent('mathters:sync-state', { detail: state }))
}

async function ghFetch(url, token, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.headers || {}),
    },
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch {}
  return { res, json, text }
}

function b64encode(text) { return btoa(unescape(encodeURIComponent(text))) }
function b64decode(b64) { return decodeURIComponent(escape(atob(String(b64 || '').replace(/\n/g, '')))) }

async function getSyncConfig() {
  const meta = readSyncMeta()
  const token = await secureGet('githubToken')
  return {
    owner: String(meta.owner || '').trim(),
    repo: String(meta.repo || '').trim(),
    token: String(token || '').trim(),
  }
}

function getSyncStateSync(metaOverride, tokenPresent) {
  const meta = metaOverride || readSyncMeta()
  return {
    configured: Boolean(String(meta.owner || '').trim() && String(meta.repo || '').trim() && tokenPresent),
    syncing: Boolean(meta.syncing),
    dirty: Boolean(meta.dirty),
    lastSyncAt: meta.lastSyncAt || null,
    lastError: meta.lastError || '',
    owner: String(meta.owner || '').trim(),
    repo: String(meta.repo || '').trim(),
    hasToken: Boolean(tokenPresent),
    file: syncCore.SYNC_FILE,
  }
}

async function getSyncState() {
  const cfg = await getSyncConfig()
  return getSyncStateSync(readSyncMeta(), Boolean(cfg.token))
}

async function configureSync(config) {
  const meta = readSyncMeta()
  const owner = String(config?.owner || '').trim()
  const repo = String(config?.repo || '').trim()
  const token = config?.token
  if (token !== undefined) await secureSet('githubToken', String(token).trim())
  const nextMeta = { ...meta, owner, repo, lastError: '' }
  writeSyncMeta(nextMeta)
  const state = await getSyncState()
  emitSyncState(state)
  return { ok: true, state }
}

async function syncNow() {
  const cfg = await getSyncConfig()
  const meta = readSyncMeta()
  if (!cfg.owner || !cfg.repo || !cfg.token) {
    const err = 'Синхронизация не настроена: укажите owner, repo и токен.'
    writeSyncMeta({ ...meta, lastError: err })
    const state = await getSyncState()
    emitSyncState(state)
    return { ok: false, error: err, state, favorites: syncCore.syncDataToFavoritesArray(readLocalSyncData()) }
  }
  if (meta.syncing) {
    const state = await getSyncState()
    return { ok: false, error: 'Синхронизация уже выполняется.', state, favorites: syncCore.syncDataToFavoritesArray(readLocalSyncData()) }
  }
  writeSyncMeta({ ...meta, syncing: true, lastError: '' })
  emitSyncState(await getSyncState())
  try {
    const base = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`
    let remoteData = syncCore.emptySyncData()
    let sha = null
    // read remote
    const getRes = await ghFetch(`${base}/contents/${encodeURIComponent(syncCore.SYNC_FILE)}`, cfg.token)
    if (getRes.res.status === 404) {
      remoteData = syncCore.emptySyncData()
    } else if (!getRes.res.ok) {
      throw new Error(`Ошибка чтения GitHub (${getRes.res.status}).`)
    } else {
      sha = getRes.json?.sha || null
      if (getRes.json?.content && getRes.json?.encoding === 'base64') {
        remoteData = syncCore.normalizeSyncData(JSON.parse(b64decode(getRes.json.content)))
      } else if (getRes.json?.sha) {
        const blob = await ghFetch(`${base}/git/blobs/${encodeURIComponent(getRes.json.sha)}`, cfg.token)
        if (!blob.res.ok) throw new Error(`Ошибка чтения blob GitHub (${blob.res.status}).`)
        remoteData = syncCore.normalizeSyncData(JSON.parse(b64decode(blob.json?.content || '')))
      } else {
        throw new Error('Неожиданный ответ GitHub.')
      }
    }

    let local = readLocalSyncData()
    let merged = syncCore.mergeSyncData(local, remoteData)
    writeLocalSyncData(merged)

    const mergedText = syncCore.serializeSyncData(merged)
    const remoteText = getRes.res.status === 404 ? null : syncCore.serializeSyncData(remoteData)
    if (remoteText !== mergedText) {
      const body = { message: 'sync: update favorites', content: b64encode(mergedText) }
      if (sha) body.sha = sha
      const putRes = await ghFetch(`${base}/contents/${encodeURIComponent(syncCore.SYNC_FILE)}`, cfg.token, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (putRes.res.status === 409 || putRes.res.status === 422) {
        // one simple retry
        return await syncNow()
      }
      if (!putRes.res.ok) throw new Error(`Ошибка записи GitHub (${putRes.res.status}).`)
    }

    const nextMeta = { ...readSyncMeta(), syncing: false, dirty: false, lastSyncAt: new Date().toISOString(), lastError: '' }
    writeSyncMeta(nextMeta)
    const state = await getSyncState()
    emitSyncState(state)
    return { ok: true, state, favorites: syncCore.syncDataToFavoritesArray(merged) }
  } catch (error) {
    const nextMeta = { ...readSyncMeta(), syncing: false, lastError: String(error?.message || 'Ошибка синхронизации.') }
    writeSyncMeta(nextMeta)
    const state = await getSyncState()
    emitSyncState(state)
    return { ok: false, error: nextMeta.lastError, state, favorites: syncCore.syncDataToFavoritesArray(readLocalSyncData()) }
  }
}

function toggleFavorite(track) {
  const t = sanitizeTrack(track)
  if (!t) return { favorites: syncCore.syncDataToFavoritesArray(readLocalSyncData()), added: false }
  const result = syncCore.applyToggle(readLocalSyncData(), t, Date.now())
  writeLocalSyncData(result.data)
  const meta = readSyncMeta(); meta.dirty = true; meta.lastError = ''; writeSyncMeta(meta)
  getSyncState().then(emitSyncState)
  setTimeout(() => { syncNow().catch(() => {}) }, 4000)
  return { favorites: syncCore.syncDataToFavoritesArray(result.data), added: result.added }
}

async function youtubeSearch(query) {
  const key = await secureGet('youtubeApiKey')
  if (!key) return { ok: false, error: 'Ключ YouTube API не задан.' }
  const q = String(query || '').trim()
  if (!q) return { ok: true, items: [] }
  const params = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    videoCategoryId: '10',
    maxResults: '20',
    q,
    key,
  })
  try {
    const res = await fetch(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`)
    const json = await res.json().catch(() => null)
    if (!res.ok) {
      const msg = json?.error?.message || `Ошибка YouTube API (${res.status})`
      return { ok: false, error: msg }
    }
    const ids = (json?.items || []).map(it => it?.id?.videoId).filter(ytId)
    if (!ids.length) return { ok: true, items: [] }
    const dparams = new URLSearchParams({ part: 'contentDetails,snippet', id: ids.join(','), key })
    const dres = await fetch(`https://www.googleapis.com/youtube/v3/videos?${dparams.toString()}`)
    const djson = await dres.json().catch(() => null)
    const items = (djson?.items || []).map(it => {
      const id = it?.id
      if (!ytId(id)) return null
      const dur = String(it?.contentDetails?.duration || '')
      const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(dur)
      const sec = (Number(m?.[1] || 0) * 3600) + (Number(m?.[2] || 0) * 60) + Number(m?.[3] || 0)
      return {
        id,
        title: String(it?.snippet?.title || 'Без названия').slice(0, 300),
        channel: String(it?.snippet?.channelTitle || '').slice(0, 200),
        thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
        duration: sec,
      }
    }).filter(Boolean)
    return { ok: true, items }
  } catch (error) {
    return { ok: false, error: String(error?.message || 'Ошибка поиска.') }
  }
}

const androidApi = {
  apiKeyStatus: async () => ({ hasKey: Boolean(await secureGet('youtubeApiKey')) }),
  saveApiKey: async (key) => {
    const v = String(key || '').trim()
    if (v.length < 20 || v.length > 200 || /\s/.test(v)) {
      return { ok: false, error: 'Ключ выглядит некорректно. Скопируйте его целиком из Google Cloud.' }
    }
    await secureSet('youtubeApiKey', v)
    return { ok: true }
  },
  search: youtubeSearch,
  listFavorites: async () => syncCore.syncDataToFavoritesArray(readLocalSyncData()),
  toggleFavorite: async (track) => toggleFavorite(track),
  resolveTrack: async () => ({ ok: false, error: 'Воспроизведение на Android будет подключено на этапе 3.' }),
  cacheStats: async () => ({ files: 0, bytes: 0, limitBytes: 0 }),
  clearCache: async () => ({ files: 0, bytes: 0, limitBytes: 0 }),
  updateYtDlp: async () => ({ ok: false, message: 'Обновление yt-dlp будет доступно на этапе 3.' }),
  pickSpotifyFile: async () => ({ ok: false, cancelled: true }),
  importSpotifyTracks: async () => ({ ok: false, error: 'Импорт Spotify на телефоне не нужен. Используйте синхронизацию.' }),
  cancelSpotifyImport: async () => ({ ok: false }),
  openExternal: async (url) => { const u = String(url || ''); if (/^https?:\/\//i.test(u)) window.open(u, '_blank', 'noopener,noreferrer') },
  getSyncState,
  configureSync,
  syncNow,
  onTrackProgress: () => () => {},
  onSpotifyProgress: () => () => {},
  onSyncState: (callback) => {
    const handler = (e) => callback(e.detail)
    window.addEventListener('mathters:sync-state', handler)
    return () => window.removeEventListener('mathters:sync-state', handler)
  },
}

function getImpl() {
  if (typeof window !== 'undefined' && window.api) return window.api
  return androidApi
}
export const api = new Proxy({}, {
  get(_, prop) {
    const impl = getImpl()
    const v = impl[prop]
    return typeof v === 'function' ? v.bind(impl) : v
  }
})
export function getPlatform() {
  if (typeof window !== 'undefined' && window.api) return 'electron'
  return Capacitor.getPlatform() === 'android' ? 'android' : 'web'
}
export const platform = getPlatform()
