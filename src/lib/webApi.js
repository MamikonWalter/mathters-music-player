import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore'
import { auth, db, firebaseReady, signInWithGoogle, signOutUser, waitForAuth } from './firebase.js'
import { parseSpotifyExport } from './spotifyParse.js'
import { getApiToken, getApiUrl } from './apiSettings.js'

const AUDIO_CACHE = 'mathters-audio-v1'
const AUDIO_LIMIT = 300 * 1024 * 1024
const blobUrls = new Map()

const trackProgressListeners = new Set()
const spotifyProgressListeners = new Set()

function emit(set, payload) {
  set.forEach((listener) => {
    try {
      listener(payload)
    } catch {
      // A broken listener must not stop playback.
    }
  })
}

function apiUrl(path) {
  const base = getApiUrl()
  if (!base) {
    throw new Error('Адрес домашнего API не задан. Откройте настройки подключения в правом верхнем углу.')
  }
  return base + path
}

// <audio src> не умеет передавать заголовки, поэтому для потока токен идёт в query.
function streamUrl(path) {
  const url = apiUrl(path)
  const token = getApiToken()
  if (!token) return url
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`
}

async function request(path, options = {}) {
  const response = await fetch(apiUrl(path), {
    credentials: 'include',
    ...options,
    headers: {
      Accept: 'application/json',
      ...(getApiToken() ? { 'x-mathters-token': getApiToken() } : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  })

  const text = await response.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = null
  }

  if (!response.ok) {
    throw new Error((data && data.error) || `Ошибка сервера (HTTP ${response.status}).`)
  }
  if (data === null) {
    throw new Error('Сервер вернул некорректный ответ.')
  }
  return data
}

async function requireUser() {
  const user = auth?.currentUser || (await waitForAuth())
  if (!user) throw new Error('Войдите через Google, чтобы синхронизировать избранное.')
  if (!db) throw new Error('Firestore не настроен.')
  return user
}

function toTrack(id, data) {
  return {
    id,
    title: String(data.title || ''),
    channel: String(data.channel || ''),
    thumbnail: String(data.thumbnail || ''),
    duration: Number(data.duration) || 0,
    views: Number(data.views) || 0,
  }
}

async function getCachedAudioUrl(videoId) {
  const existing = blobUrls.get(videoId)
  if (existing) return existing

  if (!('caches' in window)) return null
  const cache = await caches.open(AUDIO_CACHE)
  const response = await cache.match(`/audio/${videoId}`)
  if (!response) return null

  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  blobUrls.set(videoId, url)
  return url
}

async function enforceAudioCacheLimit(cache, keys) {
  if (!navigator.storage?.estimate) return

  let estimate
  try {
    estimate = await navigator.storage.estimate()
  } catch {
    return
  }

  if (!estimate || estimate.usage <= AUDIO_LIMIT || keys.length <= 1) return

  for (const key of keys) {
    await cache.delete(key).catch(() => {})
    try {
      const next = await navigator.storage.estimate()
      if (!next || next.usage <= AUDIO_LIMIT) break
    } catch {
      break
    }
  }
}

async function cacheAudioInBackground(videoId, sourceUrl) {
  if (!('caches' in window) || !sourceUrl || sourceUrl.startsWith('blob:')) return
  try {
    const response = await fetch(sourceUrl)
    if (!response.ok) return
    const cache = await caches.open(AUDIO_CACHE)
    await cache.put(`/audio/${videoId}`, response.clone())
    const keys = await cache.keys()
    await enforceAudioCacheLimit(cache, keys)
  } catch {
    // Caching is best-effort; playback must not depend on it.
  }
}

async function audioCacheStats() {
  const empty = { files: 0, bytes: 0, limitBytes: AUDIO_LIMIT }
  if (!('caches' in window)) return empty

  const cache = await caches.open(AUDIO_CACHE)
  const keys = await cache.keys()
  let bytes = 0
  for (const key of keys) {
    const response = await cache.match(key)
    const length = Number(response?.headers.get('content-length') || 0)
    if (Number.isFinite(length)) bytes += length
  }

  if (!bytes && navigator.storage?.estimate) {
    const estimate = await navigator.storage.estimate().catch(() => null)
    bytes = estimate?.usage || 0
  }

  return { files: keys.length, bytes, limitBytes: AUDIO_LIMIT }
}

async function pickFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.csv,.json,text/csv,application/json'
    input.style.display = 'none'
    document.body.appendChild(input)

    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(value)
    }

    input.addEventListener('change', async () => {
      const file = input.files?.[0]
      if (!file) {
        finish({ ok: false, cancelled: true })
        return
      }
      if (file.size > 30 * 1024 * 1024) {
        finish({ ok: false, error: 'Файл слишком большой. Нужен экспорт со списком треков.' })
        return
      }
      try {
        const text = await file.text()
        const tracks = parseSpotifyExport(text, file.name)
        if (!tracks.length) {
          finish({ ok: false, error: 'В файле не найдено ни одного трека.' })
          return
        }
        finish({ ok: true, tracks, fileName: file.name })
      } catch (error) {
        finish({ ok: false, error: error.message })
      }
    })

    input.addEventListener('cancel', () => finish({ ok: false, cancelled: true }))
    input.click()
  })
}

const IMPORT_POLL_MS = 700
const IMPORT_TIMEOUT_MS = 45 * 60 * 1000

async function waitForImport(jobId, progress) {
  const started = Date.now()
  while (Date.now() - started < IMPORT_TIMEOUT_MS) {
    const data = await request(`/api/import/spotify/status?jobId=${encodeURIComponent(jobId)}`)
    if (!data.ok) throw new Error(data.error || 'Задача импорта не найдена.')
    progress({
      done: data.done || 0,
      total: data.total || 0,
      added: data.resolved || 0,
      skipped: 0,
      failed: data.failed || 0,
      current: data.current || '',
      cancelled: Boolean(data.cancelled),
    })
    if (data.complete) return data
    await new Promise((resolve) => setTimeout(resolve, IMPORT_POLL_MS))
  }
  throw new Error('Импорт занял слишком много времени. Проверьте соединение с домашним API.')
}

async function saveImportedTracks(items, progress, total, failed) {
  const user = await requireUser()
  const existing = await getDocs(collection(db, 'users', user.uid, 'favorites'))
  const known = new Set()
  existing.forEach((item) => {
    const data = item.data() || {}
    if (!data.deleted) known.add(item.id)
  })

  const fresh = []
  let skipped = 0
  for (const item of items) {
    if (!item || !item.id || known.has(item.id)) {
      skipped += 1
      continue
    }
    known.add(item.id)
    fresh.push(item)
  }

  const now = Date.now()
  for (let index = 0; index < fresh.length; index += 400) {
    const batch = writeBatch(db)
    for (const item of fresh.slice(index, index + 400)) {
      batch.set(
        doc(db, 'users', user.uid, 'favorites', item.id),
        {
          ...toTrack(item.id, item),
          addedAt: Number(item.addedAt) || now,
          updatedAt: now,
          deleted: false,
        },
        { merge: true },
      )
    }
    await batch.commit()
    progress({
      done: total,
      total,
      added: Math.min(index + 400, fresh.length),
      skipped,
      failed,
      current: 'Сохраняю избранное…',
    })
  }

  return { added: fresh.length, skipped, failed, favorites: await webApi.listFavorites() }
}

export const webApi = {
  async testConnection() {
    try {
      // Пустой поиск проходит проверку токена и почти ничего не загружает.
      const data = await request('/api/search?q=')
      return { ok: Boolean(data.ok), error: data.ok ? '' : data.error || 'Сервер недоступен.' }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  },

  apiKeyStatus: async () => ({ hasKey: true }),
  saveApiKey: async () => ({ ok: true }),

  async search(query) {
    try {
      const data = await request(`/api/search?q=${encodeURIComponent(String(query || ''))}`)
      return { ok: true, items: Array.isArray(data.items) ? data.items : [] }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  },

  async resolveTrack(videoId) {
    const cached = await getCachedAudioUrl(videoId).catch(() => null)
    if (cached) {
      return { ok: true, url: cached, file: `${videoId}.cached` }
    }

    try {
      let sourceUrl = ''
      try {
        const data = await request(`/api/resolve/${encodeURIComponent(videoId)}`)
        if (!data.ok && data.error) throw new Error(data.error)
        sourceUrl = data.url || data.streamUrl || ''
        if (sourceUrl.startsWith('/')) sourceUrl = streamUrl(sourceUrl)
      } catch (error) {
        if (!getApiUrl()) throw error
        sourceUrl = streamUrl(`/api/stream/${encodeURIComponent(videoId)}`)
      }
      if (!sourceUrl) throw new Error('Сервер не вернул ссылку на аудио.')

      cacheAudioInBackground(videoId, sourceUrl)
      return { ok: true, url: sourceUrl, file: `${videoId}.stream` }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  },

  async listFavorites() {
    if (!firebaseReady || !db) return []
    const user = await requireUser()
    const snapshot = await getDocs(collection(db, 'users', user.uid, 'favorites'))
    const favorites = []
    snapshot.forEach((item) => {
      const data = item.data() || {}
      if (!data.deleted) favorites.push(toTrack(item.id, data))
    })
    return favorites
  },

  subscribeFavorites(callback) {
    if (!firebaseReady || !db) return () => {}
    let unsubscribe = () => {}
    let alive = true

    requireUser()
      .then((user) => {
        if (!alive) return
        unsubscribe = onSnapshot(
          collection(db, 'users', user.uid, 'favorites'),
          (snapshot) => {
            const favorites = []
            snapshot.forEach((item) => {
              const data = item.data() || {}
              if (!data.deleted) favorites.push(toTrack(item.id, data))
            })
            callback(favorites)
          },
          () => callback([]),
        )
      })
      .catch(() => {})

    return () => {
      alive = false
      unsubscribe()
    }
  },

  async toggleFavorite(track) {
    const user = await requireUser()
    const ref = doc(db, 'users', user.uid, 'favorites', track.id)
    const snapshot = await getDoc(ref)
    const current = snapshot.exists() ? snapshot.data() : null
    const added = !current || Boolean(current.deleted)

    if (added) {
      await setDoc(
        ref,
        {
          ...toTrack(track.id, track),
          addedAt: current?.addedAt || Date.now(),
          updatedAt: Date.now(),
          deleted: false,
        },
        { merge: true },
      )
    } else {
      await updateDoc(ref, { updatedAt: Date.now(), deleted: true })
    }

    return { ok: true, added, favorites: await webApi.listFavorites() }
  },

  onTrackProgress(callback) {
    trackProgressListeners.add(callback)
    return () => trackProgressListeners.delete(callback)
  },

  onSpotifyProgress(callback) {
    spotifyProgressListeners.add(callback)
    return () => spotifyProgressListeners.delete(callback)
  },

  cacheStats: audioCacheStats,

  async clearCache() {
    if ('caches' in window) {
      await caches.delete(AUDIO_CACHE).catch(() => {})
    }
    blobUrls.forEach((url) => URL.revokeObjectURL(url))
    blobUrls.clear()
    return audioCacheStats()
  },

  async updateYtDlp() {
    try {
      const data = await request('/api/ytdlp/update', { method: 'POST' })
      return { ok: true, ...data }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  },

  pickSpotifyFile: pickFile,

  async importSpotifyTracks(tracks) {
    const total = Array.isArray(tracks) ? tracks.length : 0
    const progress = (payload) => emit(spotifyProgressListeners, payload)
    progress({ done: 0, total, added: 0, skipped: 0, failed: 0, current: '' })

    try {
      const started = await request('/api/import/spotify', {
        method: 'POST',
        body: JSON.stringify({ tracks }),
      })
      if (!started.ok) throw new Error(started.error || 'Не удалось запустить импорт.')

      const result = await waitForImport(started.jobId, progress)
      if (result.error) throw new Error(result.error)

      const saved = await saveImportedTracks(result.items || [], progress, total, result.failed || 0)
      progress({
        done: total,
        total,
        added: saved.added,
        skipped: saved.skipped,
        failed: saved.failed,
        current: '',
        complete: true,
        cancelled: Boolean(result.cancelled),
      })
      return {
        ok: true,
        favorites: saved.favorites,
        added: saved.added,
        skipped: saved.skipped,
        failed: saved.failed,
        total,
        cancelled: Boolean(result.cancelled),
      }
    } catch (error) {
      progress({ done: total, total, current: '', complete: true, error: error.message })
      return { ok: false, error: error.message }
    }
  },

  async cancelSpotifyImport() {
    try {
      await request('/api/import/spotify/cancel', { method: 'POST' })
    } catch {
      // Сервер мог уже завершить задачу — это нормально.
    }
    return { ok: true }
  },

  openExternal(url) {
    window.open(url, '_blank', 'noopener,noreferrer')
  },

  signInWithGoogle,
  signOut: signOutUser,
}

export { trackProgressListeners }
