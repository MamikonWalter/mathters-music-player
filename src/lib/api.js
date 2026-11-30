import { Capacitor, registerPlugin } from '@capacitor/core'
import * as syncCore from '../../shared/favoritesSync.js'
import { createGitHubSyncClient } from '../../shared/githubSyncClient.js'

const SecureStore = registerPlugin('SecureStore')
const Ytdlp = registerPlugin('Ytdlp')
const NativePlayer = registerPlugin('NativePlayer')

function withTimeout(promise, ms, message) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message || 'Таймаут операции')), ms)
  })
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer))
}

let ytdlpFreshChecked = false
let ytdlpVersion = ''
let ytdlpUpdateFailed = false
function isYtdlpVersionOld(version) {
  const m = String(version || '').match(/^(\d{4})\.(\d{2})\.(\d{2})/)
  if (!m) return true
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (!Number.isFinite(t)) return true
  return (Date.now() - t) > 60 * 24 * 60 * 60 * 1000
}
async function ensureYtdlpFresh() {
  // Автообновление — best effort: при любом сбое загрузка трека продолжается.
  if (ytdlpFreshChecked || ytdlpUpdateFailed) return
  ytdlpFreshChecked = true
  try {
    const info = await withTimeout(Ytdlp.getVersion(), 15000, 'Таймаут проверки версии yt-dlp')
    const version = String(info?.version || '')
    ytdlpVersion = version
    if (!isYtdlpVersionOld(version)) return
    console.log('[ytdlp] version old, updating', version)
    let res = await withTimeout(Ytdlp.updateYtDlp({ channel: 'STABLE' }), 180000, 'Таймаут автообновления yt-dlp')
    if (!res?.ok || String(res?.after || '') === version) {
      res = await withTimeout(Ytdlp.updateYtDlp({ channel: 'NIGHTLY' }), 180000, 'Таймаут автообновления yt-dlp (NIGHTLY)')
    }
    ytdlpVersion = String(res?.after || version)
    console.log('[ytdlp] auto-update result', res?.before, '->', res?.after, res?.status)
  } catch (e) {
    ytdlpUpdateFailed = true
    console.warn('[ytdlp] auto-update failed, continuing playback', e?.message || e)
  }
}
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

let cachedToken = null
let cachedTokenLoaded = false
async function getCachedToken() {
  if (!cachedTokenLoaded) {
    cachedToken = String((await secureGet('githubToken')) || '').trim()
    cachedTokenLoaded = true
  }
  return cachedToken
}
function clearTokenCache() { cachedToken = null; cachedTokenLoaded = false }

const syncClient = createGitHubSyncClient({
  fetch: (...args) => fetch(...args),
  readLocal: readLocalSyncData,
  writeLocal: writeLocalSyncData,
  getMeta: readSyncMeta,
  writeMeta: writeSyncMeta,
  getConfig: () => {
    const meta = readSyncMeta()
    return {
      owner: String(meta.owner || '').trim(),
      repo: String(meta.repo || '').trim(),
      token: String(cachedToken || '').trim(),
    }
  },
  emitState: emitSyncState,
  now: () => Date.now(),
})

function clearStaleSyncingMeta() {
  const meta = readSyncMeta()
  if (meta.syncing) writeSyncMeta({ ...meta, syncing: false })
}

clearStaleSyncingMeta()
getCachedToken().catch(() => {})

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    const meta = readSyncMeta()
    if (meta.dirty) getCachedToken().then(() => syncClient.schedulePush(1000)).catch(() => {})
  })
}

async function getSyncConfig() {
  const meta = readSyncMeta()
  const token = await getCachedToken()
  return {
    owner: String(meta.owner || '').trim(),
    repo: String(meta.repo || '').trim(),
    token: String(token || '').trim(),
  }
}

async function getSyncState() {
  await getCachedToken()
  return syncClient.getState()
}

async function configureSync(config) {
  const meta = readSyncMeta()
  const owner = String(config?.owner || '').trim()
  const repo = String(config?.repo || '').trim()
  const token = config?.token
  if (token !== undefined) {
    const nextToken = String(token || '').trim()
    await secureSet('githubToken', nextToken)
    cachedToken = nextToken
    cachedTokenLoaded = true
  } else {
    await getCachedToken()
  }
  const nextMeta = { ...meta, owner, repo, lastError: '' }
  writeSyncMeta(nextMeta)
  const state = syncClient.getState(nextMeta, { owner, repo, token: cachedToken || '' })
  emitSyncState(state)
  return { ok: true, state }
}

async function syncNow(options = {}) {
  await getCachedToken()
  return syncClient.syncNow(options)
}

function toggleFavorite(track) {
  const t = sanitizeTrack(track)
  if (!t) return { favorites: syncCore.syncDataToFavoritesArray(readLocalSyncData()), added: false }
  const result = syncCore.applyToggle(readLocalSyncData(), t, Date.now())
  writeLocalSyncData(result.data)
  syncClient.markDirty()
  getCachedToken().then(() => {
    emitSyncState(syncClient.getState())
    syncClient.schedulePush(4000)
  }).catch(() => { syncClient.schedulePush(4000) })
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
  resolveTrack: async (videoId) => {
    const id = String(videoId || '').trim()
    if (!/^[\w-]{11}$/.test(id)) return { ok: false, error: 'Некорректный идентификатор трека.' }
    try {
      // Уже скачанный трек играет из кэша без проверки/обновления yt-dlp и без сети.
      let cached = false
      try {
        const check = await withTimeout(Ytdlp.isCached({ videoId: id }), 10000, 'Таймаут проверки кэша.')
        cached = Boolean(check?.cached)
      } catch {
        // Если проверить кэш не удалось, продолжаем обычную загрузку.
      }
      if (!cached) await ensureYtdlpFresh()
      const res = await withTimeout(Ytdlp.resolveTrack({ videoId: id }), 180000, 'Таймаут загрузки трека. Попробуйте ещё раз.')
      const path = String(res?.path || '')
      if (!res?.ok || !path) return { ok: false, error: 'yt-dlp не вернул аудиофайл.' }
      return { ok: true, url: Capacitor.convertFileSrc(path), path, cached }
    } catch (error) {
      const message = String(error?.message || error || 'Не удалось загрузить трек.')
      return { ok: false, error: message }
    }
  },
  cacheStats: async () => {
    try {
      const stats = await withTimeout(Ytdlp.cacheStats(), 15000, 'Таймаут получения размера кэша.')
      return { files: Number(stats?.files || 0), bytes: Number(stats?.bytes || 0), limitBytes: Number(stats?.limitBytes || 0) }
    } catch {
      return { files: 0, bytes: 0, limitBytes: 0 }
    }
  },
  clearCache: async () => {
    const stats = await withTimeout(Ytdlp.clearCache(), 30000, 'Таймаут очистки кэша.')
    return { files: Number(stats?.files || 0), bytes: Number(stats?.bytes || 0), limitBytes: Number(stats?.limitBytes || 0) }
  },
  setCacheLimit: async (limitBytes) => {
    const value = Number(limitBytes)
    if (!Number.isFinite(value) || value <= 0) return { ok: false, message: 'Некорректный лимит кэша.' }
    const stats = await withTimeout(Ytdlp.setCacheLimit({ limitBytes: Math.round(value) }), 30000, 'Таймаут изменения лимита кэша.')
    return { ok: true, files: Number(stats?.files || 0), bytes: Number(stats?.bytes || 0), limitBytes: Number(stats?.limitBytes || 0) }
  },
  updateYtDlp: async () => {
    try {
      const before = await withTimeout(Ytdlp.getVersion(), 30000, 'Таймаут получения версии yt-dlp.')
      let result = await withTimeout(Ytdlp.updateYtDlp({ channel: 'STABLE' }), 180000, 'Таймаут обновления yt-dlp.')
      let after = String(result?.after || '')
      if (!after || after === String(before?.version || '')) {
        const nightly = await withTimeout(Ytdlp.updateYtDlp({ channel: 'NIGHTLY' }), 180000, 'Таймаут обновления yt-dlp (NIGHTLY).')
        result = { ...nightly, fallback: 'NIGHTLY' }
        after = String(nightly?.after || after)
      }
      ytdlpVersion = after || String(before?.version || '')
      ytdlpUpdateFailed = false
      const msg = `yt-dlp ${String(before?.version || '?')} → ${String(after || result?.after || '?')}`
      return { ok: Boolean(result?.ok), message: msg, before: before?.version || '', after: after || '', version: ytdlpVersion }
    } catch (error) {
      ytdlpUpdateFailed = true
      return { ok: false, message: String(error?.message || error || 'Не удалось обновить yt-dlp.'), version: ytdlpVersion }
    }
  },
  getYtDlpVersion: async () => {
    try {
      const info = await withTimeout(Ytdlp.getVersion(), 15000, 'Таймаут получения версии yt-dlp.')
      ytdlpVersion = String(info?.version || '')
      return { ok: true, version: ytdlpVersion }
    } catch {
      return { ok: false, version: ytdlpVersion }
    }
  },
  nativePlay: async ({ tracks, shuffle, repeat }) => {
    const list = (Array.isArray(tracks) ? tracks : [])
      .map(sanitizeTrack)
      .filter(Boolean)
    if (!list.length) return { ok: false, error: 'Очередь пуста.' }
    await NativePlayer.play({
      tracks: JSON.stringify(list),
      shuffle: Boolean(shuffle),
      repeat: ['off', 'all', 'one'].includes(repeat) ? repeat : 'off',
    })
    return { ok: true }
  },
  nativePause: async () => { await NativePlayer.pause(); return { ok: true } },
  nativeResume: async () => { await NativePlayer.resume(); return { ok: true } },
  nativeNext: async () => { await NativePlayer.next(); return { ok: true } },
  nativePrevious: async () => { await NativePlayer.previous(); return { ok: true } },
  nativeSeek: async (seconds) => {
    const value = Number(seconds)
    if (!Number.isFinite(value)) return { ok: false }
    await NativePlayer.seek({ positionMs: Math.max(0, Math.round(value * 1000)) })
    return { ok: true }
  },
  nativeSetShuffle: async (value) => { await NativePlayer.setShuffle({ value: Boolean(value) }); return { ok: true } },
  nativeSetRepeat: async (mode) => {
    await NativePlayer.setRepeat({ value: ['off', 'all', 'one'].includes(mode) ? mode : 'off' })
    return { ok: true }
  },
  onNativeState: (callback) => {
    let handle = null
    let cancelled = false
    NativePlayer.addListener('state', (payload) => {
      if (cancelled) return
      try {
        callback({
          status: String(payload?.status || 'idle'),
          videoId: String(payload?.videoId || ''),
          track: payload?.track || null,
          currentTime: Number(payload?.currentTime || 0) / 1000,
          duration: Number(payload?.duration || 0) / 1000,
          shuffle: Boolean(payload?.shuffle),
          repeat: String(payload?.repeat || 'off'),
          error: String(payload?.error || ''),
        })
      } catch {}
    }).then((h) => {
      if (cancelled) { try { h.remove() } catch {} }
      else handle = h
    }).catch(() => {})
    return () => {
      cancelled = true
      try { handle?.remove?.() } catch {}
    }
  },
  onNativeProgress: (callback) => {
    let handle = null
    let cancelled = false
    NativePlayer.addListener('progress', (payload) => {
      if (cancelled) return
      try {
        callback({
          status: String(payload?.status || 'idle'),
          currentTime: Number(payload?.currentTime || 0) / 1000,
          duration: Number(payload?.duration || 0) / 1000,
        })
      } catch {}
    }).then((h) => {
      if (cancelled) { try { h.remove() } catch {} }
      else handle = h
    }).catch(() => {})
    return () => {
      cancelled = true
      try { handle?.remove?.() } catch {}
    }
  },
  pickSpotifyFile: async () => ({ ok: false, cancelled: true }),
  importSpotifyTracks: async () => ({ ok: false, error: 'Импорт Spotify на телефоне не нужен. Используйте синхронизацию.' }),
  cancelSpotifyImport: async () => ({ ok: false }),
  openExternal: async (url) => { const u = String(url || ''); if (/^https?:\/\//i.test(u)) window.open(u, '_blank', 'noopener,noreferrer') },
  getSyncState,
  configureSync,
  syncNow,
  onTrackProgress: (callback) => {
    let handle = null
    let cancelled = false
    Ytdlp.addListener('progress', (payload) => {
      if (cancelled) return
      const mapped = {
        videoId: String(payload?.videoId || ''),
        percent: Math.max(0, Math.min(100, Math.round(Number(payload?.progress) || 0))),
        etaSeconds: Number(payload?.etaSeconds ?? -1),
      }
      try { callback(mapped) } catch {}
    }).then((h) => {
      if (cancelled) { try { h.remove() } catch {} }
      else handle = h
    }).catch(() => {})
    return () => {
      cancelled = true
      try { handle?.remove?.() } catch {}
    }
  },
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
