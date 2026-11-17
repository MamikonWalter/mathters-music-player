import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  updateDoc,
} from 'firebase/firestore'
import { auth, db, firebaseReady, signInWithGoogle, signOutUser, waitForAuth } from './firebase.js'
import { parseSpotifyExport } from './spotifyParse.js'

const API_BASE = String(import.meta.env.VITE_MATTERS_API_URL || '').replace(/\/$/, '')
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
  if (!API_BASE) {
    throw new Error('Адрес домашнего API не задан. Укажите VITE_MATTERS_API_URL в .env.')
  }
  return API_BASE + path
}

async function request(path, options = {}) {
  const response = await fetch(apiUrl(path), {
    credentials: 'include',
    ...options,
    headers: {
      Accept: 'application/json',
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

export const webApi = {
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
      } catch (error) {
        if (!API_BASE) throw error
        sourceUrl = apiUrl(`/api/stream/${encodeURIComponent(videoId)}`)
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
    emit(spotifyProgressListeners, { done: 0, total, added: 0, skipped: 0, failed: 0, current: '' })

    try {
      const data = await request('/api/import/spotify', {
        method: 'POST',
        body: JSON.stringify({ tracks }),
      })
      const favorites = Array.isArray(data.favorites) ? data.favorites : await webApi.listFavorites()
      emit(spotifyProgressListeners, {
        done: total,
        total,
        added: Number(data.added) || 0,
        skipped: Number(data.skipped) || 0,
        failed: Number(data.failed) || 0,
        current: '',
      })
      return { ok: true, favorites, ...data }
    } catch (error) {
      emit(spotifyProgressListeners, { done: total, total, current: '' })
      return { ok: false, error: error.message }
    }
  },

  async cancelSpotifyImport() {
    try {
      await request('/api/import/spotify/cancel', { method: 'POST' })
    } catch {
      // The server may not expose cancellation yet.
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
