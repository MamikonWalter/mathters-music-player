const path = require('node:path')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const { Readable } = require('node:stream')
const { app, BrowserWindow, dialog, ipcMain, protocol, shell } = require('electron')

const { JsonStore } = require('./lib/store')
const spotify = require('./lib/spotify')
const youtube = require('./lib/youtube')
const ytdlp = require('./lib/ytdlp')
const { GitHubFavoritesSync } = require('./lib/githubFavoritesSync')

require('dotenv').config({ path: path.join(__dirname, '..', '.env') })

app.setName('Mathters')

// Данные старой версии (Wave) переносим один раз при первом запуске Mathters.
function migrateLegacyData() {
  try {
    const userData = app.getPath('userData')
    const legacyDir = path.join(app.getPath('appData'), 'Wave')
    if (path.resolve(legacyDir) === path.resolve(userData)) return
    if (!fs.existsSync(legacyDir)) return

    fs.mkdirSync(userData, { recursive: true })

    for (const name of ['config.json', 'favorites.json', 'audio-cache', 'bin']) {
      const source = path.join(legacyDir, name)
      const target = path.join(userData, name)
      if (fs.existsSync(source) && !fs.existsSync(target)) {
        fs.cpSync(source, target, { recursive: true })
      }
    }
  } catch (error) {
    console.warn('Не удалось перенести данные из Wave:', error.message)
  }
}

// Схема media:// отдаёт скачанные аудиофайлы в <audio> с поддержкой перемотки (Range).
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
])

const MIME = {
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'audio/webm',
  '.weba': 'audio/webm',
  '.opus': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.aac': 'audio/aac',
}

const DEV_URL = 'http://127.0.0.1:5173'
const isDev = process.argv.includes('--dev')

let mainWindow = null
let cacheDir = ''
let configStore = null
let syncService = null
let spotifyMapStore = null
let spotifyJob = null

function initStorage() {
  const userData = app.getPath('userData')
  cacheDir = path.join(userData, 'audio-cache')
  fs.mkdirSync(cacheDir, { recursive: true })

  configStore = new JsonStore(path.join(userData, 'config.json'), {})
  syncService = new GitHubFavoritesSync({
    userDataDir: userData,
    configStore,
    onStateChange: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sync:state', state)
      }
    },
  })
  syncService.load()
  spotifyMapStore = new JsonStore(path.join(userData, 'spotify-import.json'), {
    version: 1,
    tracks: {},
  })

  ytdlp.init({ cacheDir, binDir: path.join(userData, 'bin') })
}

function getApiKey() {
  const fromConfig = configStore ? configStore.get().youtubeApiKey : ''
  return String(fromConfig || process.env.YOUTUBE_API_KEY || '').trim()
}

function readFavorites() {
  return syncService ? syncService.listFavorites() : []
}

function spotifyKey(track) {
  const uri = String(track.uri || '').trim()
  if (uri) return uri
  return `name:${String(track.artist || '').trim().toLowerCase()}|${String(track.title || '').trim().toLowerCase()}`
}

function sanitizeTrack(track) {
  if (!track || typeof track !== 'object') return null
  const id = String(track.id || '')
  if (!/^[\w-]{11}$/.test(id)) return null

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

async function cacheStats() {
  let bytes = 0
  let files = 0
  try {
    for (const name of await fsp.readdir(cacheDir)) {
      try {
        const stat = await fsp.stat(path.join(cacheDir, name))
        const partial =
          name.endsWith('.part') || name.endsWith('.ytdl') || name.endsWith('.download')
        if (stat.isFile() && !partial) {
          files += 1
          bytes += stat.size
        }
      } catch {
        // файл могли удалить параллельно
      }
    }
  } catch {
    // кэша ещё нет
  }
  return {
    files,
    bytes,
    limitBytes: ytdlp.CACHE_LIMIT_BYTES,
  }
}

function registerProtocol() {
  protocol.handle('media', async (request) => {
    try {
      const url = new URL(request.url)
      const name = path.basename(decodeURIComponent(url.pathname))
      if (!name) return new Response('Bad request', { status: 400 })

      const filePath = path.join(cacheDir, name)
      if (!fs.existsSync(filePath)) return new Response('Not found', { status: 404 })

      const stat = await fsp.stat(filePath)
      const type = MIME[path.extname(name).toLowerCase()] || 'application/octet-stream'
      const range = request.headers.get('range')

      if (range) {
        const match = /bytes=(\d*)-(\d*)/.exec(range)
        let start = match && match[1] ? Number(match[1]) : 0
        let end = match && match[2] ? Number(match[2]) : stat.size - 1
        if (!Number.isFinite(start) || start < 0) start = 0
        if (!Number.isFinite(end) || end >= stat.size) end = stat.size - 1

        if (start > end) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${stat.size}` },
          })
        }

        const headers = {
          'Content-Type': type,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        }

        if (request.method === 'HEAD') return new Response(null, { status: 206, headers })

        const stream = Readable.toWeb(fs.createReadStream(filePath, { start, end }))
        return new Response(stream, { status: 206, headers })
      }

      const headers = {
        'Content-Type': type,
        'Content-Length': String(stat.size),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      }
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers })

      return new Response(Readable.toWeb(fs.createReadStream(filePath)), { status: 200, headers })
    } catch (error) {
      console.error('[media]', error)
      return new Response('Internal error', { status: 500 })
    }
  })
}

function registerIpc() {
  ipcMain.handle('api-key:status', () => ({ hasKey: Boolean(getApiKey()) }))

  ipcMain.handle('api-key:save', (_event, rawKey) => {
    const key = String(rawKey || '').trim()
    if (key.length < 20 || key.length > 200 || /\s/.test(key)) {
      return { ok: false, error: 'Ключ выглядит некорректно. Скопируйте его целиком из Google Cloud.' }
    }
    configStore.set({ ...configStore.get(), youtubeApiKey: key })
    return { ok: true }
  })

  ipcMain.handle('yt:search', async (_event, rawQuery) => {
    const key = getApiKey()
    if (!key) return { ok: false, error: 'Ключ YouTube API не задан.' }

    const query = String(rawQuery || '').trim()
    if (!query) return { ok: true, items: [] }

    try {
      const items = await youtube.search(query, key)
      return { ok: true, items }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })

  ipcMain.handle('fav:list', () => readFavorites())

  ipcMain.handle('fav:toggle', (_event, rawTrack) => {
    const track = sanitizeTrack(rawTrack)
    if (!track) return { favorites: readFavorites(), added: false }
    return syncService.toggleFavorite(track)
  })

  ipcMain.handle('sync:getState', () => (syncService ? syncService.getState() : { configured: false }))
  ipcMain.handle('sync:configure', (_event, config) => {
    if (!syncService) return { ok: false, error: 'Сервис синхронизации недоступен.' }
    try {
      const state = syncService.saveConfig(config || {})
      return { ok: true, state }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('sync:now', async () => {
    if (!syncService) return { ok: false, error: 'Сервис синхронизации недоступен.' }
    return syncService.syncNow({ reason: 'manual' })
  })

  ipcMain.handle('spotify:pick', async () => {
    try {
      const result = await dialog.showOpenDialog(mainWindow || undefined, {
        title: 'Импорт из Spotify',
        properties: ['openFile'],
        filters: [
          { name: 'Spotify: CSV или JSON', extensions: ['csv', 'json'] },
          { name: 'Все файлы', extensions: ['*'] },
        ],
      })

      if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true }

      const filePath = result.filePaths[0]
      const tracks = await spotify.readSpotifyExport(filePath)
      return {
        ok: true,
        fileName: path.basename(filePath),
        total: tracks.length,
        tracks,
      }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })

  ipcMain.handle('spotify:import', async (event, rawTracks) => {
    if (spotifyJob) return { ok: false, error: 'Импорт из Spotify уже выполняется.' }

    const tracks = spotify.normalizeImportTracks(rawTracks)
    if (!tracks.length) return { ok: false, error: 'В списке нет треков для импорта.' }

    const sender = event.sender
    const job = { cancelled: false }
    spotifyJob = job

    const total = tracks.length
    let processed = 0
    let added = 0
    let skipped = 0
    let failed = 0
    let consecutiveErrors = 0

    const mapStore = spotifyMapStore
    const map = mapStore ? mapStore.get() : { version: 1, tracks: {} }
    if (!map.tracks || typeof map.tracks !== 'object') map.tracks = {}

    const saveMap = () => {
      if (!mapStore) return
      map.updatedAt = new Date().toISOString()
      mapStore.set(map)
    }

    const sendProgress = (payload) => {
      if (!sender.isDestroyed()) sender.send('spotify:progress', payload)
    }

    const hasFavorite = (id) => readFavorites().some((t) => t.id === id)

    try {
      for (const item of tracks) {
        if (job.cancelled) break

        const key = spotifyKey(item)
        const cached = map.tracks[key]
        let handledCached = false

        if (cached && cached.youtubeId) {
          if (hasFavorite(cached.youtubeId)) {
            skipped += 1
            handledCached = true
          } else if (cached.favorite) {
            const restored = sanitizeTrack(cached.favorite)
            if (restored) {
              syncService.upsertActiveFavorite(restored, Date.now(), { silent: true })
              added += 1
              handledCached = true
            }
          }
        }

        if (handledCached) {
          processed += 1
          sendProgress({ done: processed, total, added, skipped, failed, current: `${item.artist ? `${item.artist} — ` : ''}${item.title}`.slice(0, 220), cancelled: job.cancelled })
          if (processed % 10 === 0) { saveMap(); if (syncService) syncService.emit() }
          if (job.cancelled) break
          continue
        }

        const query = [item.artist, item.title].filter(Boolean).join(' ')
        let found = null
        try {
          found = await ytdlp.searchTrack(query, { duration: item.durationMs > 0 ? item.durationMs / 1000 : 0 })
          consecutiveErrors = 0
        } catch (error) {
          consecutiveErrors += 1
          if (consecutiveErrors >= 5) {
            throw new Error(`YouTube временно ограничил поиск. Попробуйте позже. ${error.message}`)
          }
        }

        if (found) {
          const track = sanitizeTrack(found)
          if (!track) {
            failed += 1
            map.tracks[key] = { status: 'failed', spotify: item, at: new Date().toISOString() }
          } else if (hasFavorite(track.id)) {
            skipped += 1
            map.tracks[key] = { status: 'skipped', spotify: item, youtubeId: track.id, favorite: track, at: new Date().toISOString() }
          } else {
            syncService.upsertActiveFavorite(track, Date.now(), { silent: true })
            added += 1
            map.tracks[key] = { status: 'added', spotify: item, youtubeId: track.id, favorite: track, at: new Date().toISOString() }
          }
        } else {
          failed += 1
          map.tracks[key] = { status: 'failed', spotify: item, error: 'not found', at: new Date().toISOString() }
        }

        processed += 1
        sendProgress({ done: processed, total, added, skipped, failed, current: `${item.artist ? `${item.artist} — ` : ''}${item.title}`.slice(0, 220), cancelled: job.cancelled })

        if (processed % 10 === 0) { saveMap(); if (syncService) { syncService.persistLocal(); syncService.emit(); syncService.schedulePush(6000) } }
        if (job.cancelled) break

        await new Promise((resolve) => setTimeout(resolve, 180))
      }

      saveMap()
      if (syncService) { syncService.persistLocal(); syncService.emit(); syncService.schedulePush(2000) }
      return { ok: true, total, added, skipped, failed, cancelled: job.cancelled, favorites: readFavorites() }
    } catch (error) {
      saveMap()
      if (syncService) { syncService.persistLocal(); syncService.emit(); syncService.schedulePush(2000) }
      return { ok: false, error: error.message, total, added, skipped, failed, cancelled: job.cancelled, favorites: readFavorites() }
    } finally {
      spotifyJob = null
      saveMap()
      sendProgress({ done: processed, total, added, skipped, failed, complete: true, cancelled: job.cancelled })
    }
  })

  ipcMain.handle('spotify:cancel', () => {
    if (!spotifyJob) return { ok: false }
    spotifyJob.cancelled = true
    return { ok: true }
  })

  ipcMain.handle('track:resolve', async (event, rawId) => {
    const videoId = String(rawId || '')
    if (!/^[\w-]{11}$/.test(videoId)) {
      return { ok: false, error: 'Некорректный идентификатор видео.' }
    }

    try {
      const file = await ytdlp.downloadTrack(videoId, (payload) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('track:progress', { videoId, ...payload })
        }
      })
      return {
        ok: true,
        file,
        url: `media://audio/${encodeURIComponent(file)}`,
      }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })

  ipcMain.handle('cache:stats', () => cacheStats())

  ipcMain.handle('cache:clear', async () => {
    try {
      for (const name of await fsp.readdir(cacheDir)) {
        try {
          await fsp.rm(path.join(cacheDir, name), { force: true })
        } catch {
          // файл сейчас воспроизводится — пропускаем
        }
      }
    } catch {
      // ignore
    }
    return cacheStats()
  })

  ipcMain.handle('ytdlp:update', async () => {
    try {
      return { ok: true, message: await ytdlp.updateBinary() }
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })

  ipcMain.handle('shell:open', (_event, rawUrl) => {
    const url = String(rawUrl || '')
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
  })
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 820,
    minWidth: 960,
    minHeight: 620,
    show: false,
    title: 'Mathters',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#f8f6f1',
      symbolColor: '#191813',
      height: 36,
    },
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    backgroundColor: '#f8f6f1',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow.show())

  mainWindow.on('focus', () => {
    if (syncService && syncService.isConfigured()) {
      syncService.syncNow({ reason: 'focus' }).catch(() => {})
    }
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const isF12 = input.key === 'F12'
    const isCtrlShiftI = input.control && input.shift && input.key.toLowerCase() === 'i'
    if (isF12 || isCtrlShiftI) {
      mainWindow.webContents.toggleDevTools()
      event.preventDefault()
    }
  })

  if (isDev) {
    mainWindow.loadURL(DEV_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

const gotLock = app.requestSingleInstanceLock()

if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(() => {
    migrateLegacyData()
    initStorage()
    registerProtocol()
    registerIpc()
    createWindow()

    // Заранее качаем yt-dlp, чтобы первый трек не ждал установки.
    ytdlp.warmup()

    if (syncService && syncService.isConfigured()) {
      syncService.syncNow({ reason: 'launch' }).catch(() => {})
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
      if (syncService && syncService.isConfigured()) {
        syncService.syncNow({ reason: 'activate' }).catch(() => {})
      }
    })
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Не даём приложению уйти на сторонние страницы (ссылки открываются в браузере).
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event, url) => {
    const allowed = url.startsWith('file://') || (isDev && url.startsWith(DEV_URL))
    if (!allowed) event.preventDefault()
  })
})
