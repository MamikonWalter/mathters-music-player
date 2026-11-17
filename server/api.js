const http = require('node:http')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')

require('dotenv').config({ path: path.join(__dirname, '..', '.env') })

const youtube = require('../electron/lib/youtube')
const ytdlp = require('../electron/lib/ytdlp')
const spotify = require('../electron/lib/spotify')
const { JsonStore } = require('../electron/lib/store')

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

const PORT = Number(process.env.MATTERS_API_PORT || 8788)
const HOST = process.env.MATTERS_API_HOST || '127.0.0.1'
const MAX_BODY_BYTES = 20 * 1024 * 1024

function dataDir() {
  if (process.env.MATTERS_DATA_DIR) return path.resolve(process.env.MATTERS_DATA_DIR)
  // Используем ту же папку, что и десктоп: кэш и yt-dlp не дублируются.
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Mathters')
  }
  return path.join(os.homedir(), '.config', 'Mathters')
}

const ROOT = dataDir()
const cacheDir = path.join(ROOT, 'audio-cache')
const binDir = path.join(ROOT, 'bin')
const configStore = new JsonStore(path.join(ROOT, 'config.json'), {})
const spotifyMapStore = new JsonStore(path.join(ROOT, 'spotify-import.json'), { version: 1, tracks: {} })

ytdlp.init({ cacheDir, binDir })

const storedConfig = configStore.get()
const API_TOKEN = String(
  process.env.MATTERS_API_TOKEN || storedConfig.apiToken || crypto.randomBytes(24).toString('base64url'),
).trim()
if (!storedConfig.apiToken) configStore.set({ ...storedConfig, apiToken: API_TOKEN })

const ORIGINS = new Set(
  [
    'https://mathters.coxik-2020.workers.dev',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:8787',
    'http://127.0.0.1:8787',
    ...String(process.env.MATTERS_CORS_ORIGINS || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  ],
)

let importJob = null

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function youtubeKey() {
  return String(configStore.get().youtubeApiKey || process.env.YOUTUBE_API_KEY || '').trim()
}

function corsHeaders(req) {
  const origin = String(req.headers.origin || '')
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-mathters-token, Authorization',
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  }
  if (ORIGINS.has(origin)) headers['Access-Control-Allow-Origin'] = origin
  return headers
}

function sendJson(res, status, payload, req) {
  const body = Buffer.from(JSON.stringify(payload))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...corsHeaders(req),
  })
  res.end(body)
}

function sendText(res, status, text, req) {
  const body = Buffer.from(text)
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    ...corsHeaders(req),
  })
  res.end(body)
}

function authorized(req, url) {
  const provided =
    String(req.headers['x-mathters-token'] || '') ||
    String(url.searchParams.get('token') || '') ||
    String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!provided || provided.length !== API_TOKEN.length) return false
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(API_TOKEN))
}

function publicBase(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim()
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`)
  return `${proto}://${host}`
}

function validTrack(track) {
  return Boolean(track && /^[\w-]{11}$/.test(String(track.id || '')))
}

function spotifyKey(track) {
  const uri = String(track.uri || '').trim()
  if (uri) return uri
  return `name:${String(track.artist || '').trim().toLowerCase()}|${String(track.title || '').trim().toLowerCase()}`
}

function toFavorite(track) {
  return {
    id: String(track.id),
    title: String(track.title || 'Без названия').slice(0, 300),
    channel: String(track.channel || '').slice(0, 200),
    thumbnail: /^https:\/\//.test(String(track.thumbnail || ''))
      ? String(track.thumbnail)
      : `https://i.ytimg.com/vi/${track.id}/mqdefault.jpg`,
    duration: Number.isFinite(Number(track.duration)) ? Math.max(0, Math.round(Number(track.duration))) : 0,
    views: Number(track.views) || 0,
  }
}

async function search(query) {
  const key = youtubeKey()
  if (key) {
    try {
      return await youtube.search(query, key, { limit: 30 })
    } catch (error) {
      console.warn('[search] YouTube API:', error.message)
    }
  }
  // Без ключа используем поиск yt-dlp — он не расходует квоту YouTube Data API.
  return ytdlp.searchTracks(query, { limit: 30 })
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('Слишком большой запрос.')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('Некорректный JSON в запросе.')
  }
}

async function resolveTrack(videoId, req) {
  if (!/^[\w-]{11}$/.test(videoId)) throw new Error('Некорректный идентификатор видео.')

  const wasCached = Boolean(ytdlp.findCached(videoId))
  const file = await ytdlp.downloadTrack(videoId, (progress) => {
    if (progress.phase === 'downloading' && progress.percent % 25 === 0) {
      console.log(`[download] ${videoId}: ${progress.percent}%`)
    }
  })
  const stream = `${publicBase(req)}/api/stream/${encodeURIComponent(videoId)}?token=${encodeURIComponent(API_TOKEN)}`
  return { ok: true, file, cached: wasCached, url: stream }
}

async function streamTrack(videoId, req, res) {
  if (!/^[\w-]{11}$/.test(videoId)) {
    sendJson(res, 400, { error: 'Некорректный идентификатор видео.' }, req)
    return
  }

  let file = ytdlp.findCached(videoId)
  if (!file) {
    if (req.method === 'HEAD') {
      sendJson(res, 404, { error: 'Трек ещё не загружен.' }, req)
      return
    }
    await ytdlp.downloadTrack(videoId)
    file = ytdlp.findCached(videoId)
  }
  if (!file) {
    sendJson(res, 404, { error: 'Аудиофайл не найден.' }, req)
    return
  }

  const stat = await fsp.stat(file)
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
  const common = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    ...corsHeaders(req),
  }

  const range = String(req.headers.range || '')
  let start = 0
  let end = stat.size - 1
  let status = 200

  const match = /bytes=(\d*)-(\d*)/.exec(range)
  if (match) {
    if (match[1]) start = Number(match[1])
    if (match[2]) end = Number(match[2])
    if (!Number.isFinite(start) || start < 0) start = 0
    if (!Number.isFinite(end) || end >= stat.size) end = stat.size - 1

    if (start > end || start >= stat.size) {
      res.writeHead(416, { ...common, 'Content-Range': `bytes */${stat.size}` })
      res.end()
      return
    }
    status = 206
    common['Content-Range'] = `bytes ${start}-${end}/${stat.size}`
  }

  common['Content-Length'] = String(end - start + 1)
  res.writeHead(status, common)
  if (req.method === 'HEAD') {
    res.end()
    return
  }

  const stream = fs.createReadStream(file, { start, end })
  stream.on('error', () => res.destroy())
  stream.pipe(res)
}

async function runImport(job, tracks) {
  const map = spotifyMapStore.get() || { version: 1, tracks: {} }
  if (!map.tracks || typeof map.tracks !== 'object') map.tracks = {}
  let consecutiveErrors = 0

  const saveMap = () => {
    map.updatedAt = new Date().toISOString()
    spotifyMapStore.set(map)
  }

  try {
    for (const item of tracks) {
      if (job.cancelled) break

      job.current = `${item.artist ? `${item.artist} — ` : ''}${item.title}`.slice(0, 220)
      const key = spotifyKey(item)
      const cached = map.tracks[key]
      let favorite = cached && validTrack(cached.favorite) ? toFavorite(cached.favorite) : null

      if (!favorite && cached && /^[\w-]{11}$/.test(String(cached.youtubeId || ''))) {
        favorite = toFavorite({
          id: cached.youtubeId,
          title: cached.spotify?.title || item.title,
          channel: cached.spotify?.artist || item.artist || '',
          duration: cached.spotify?.durationMs ? Math.round(cached.spotify.durationMs / 1000) : 0,
        })
      }

      if (!favorite) {
        const query = [item.artist, item.title].filter(Boolean).join(' ')
        try {
          const found = await ytdlp.searchTrack(query, {
            duration: item.durationMs > 0 ? item.durationMs / 1000 : 0,
          })
          consecutiveErrors = 0
          if (validTrack(found)) {
            favorite = toFavorite(found)
            map.tracks[key] = {
              status: 'resolved',
              spotify: item,
              youtubeId: favorite.id,
              favorite,
              at: new Date().toISOString(),
            }
          } else {
            job.failed += 1
            map.tracks[key] = { status: 'failed', spotify: item, error: 'not found', at: new Date().toISOString() }
          }
        } catch (error) {
          consecutiveErrors += 1
          if (consecutiveErrors >= 5) {
            job.error = `YouTube временно ограничил поиск. Попробуйте позже. ${error.message}`
            break
          }
          job.failed += 1
          map.tracks[key] = {
            status: 'failed',
            spotify: item,
            error: String(error.message || '').slice(0, 200),
            at: new Date().toISOString(),
          }
        }
      }

      if (favorite) {
        job.items.push(favorite)
        job.resolved += 1
      }
      job.done += 1
      if (job.done % 10 === 0) saveMap()
      await sleep(180)
    }
  } catch (error) {
    job.error = error.message
  } finally {
    job.complete = true
    job.current = ''
    saveMap()
    console.log(`[import] ${job.done}/${job.total}, найдено ${job.resolved}, ошибок ${job.failed}`)
  }
}

function startImport(body) {
  if (importJob && !importJob.complete) {
    return { ok: false, error: 'Импорт из Spotify уже выполняется.' }
  }
  const tracks = spotify.normalizeImportTracks(body.tracks)
  if (!tracks.length) return { ok: false, error: 'В списке нет треков для импорта.' }

  const job = {
    id: crypto.randomUUID(),
    total: tracks.length,
    done: 0,
    resolved: 0,
    failed: 0,
    current: '',
    cancelled: false,
    complete: false,
    error: '',
    items: [],
  }
  importJob = job
  runImport(job, tracks).catch((error) => {
    job.error = error.message
    job.complete = true
  })
  return { ok: true, jobId: job.id, total: job.total }
}

function importStatus(jobId) {
  if (!importJob || (jobId && importJob.id !== jobId)) {
    return { ok: false, error: 'Задача импорта не найдена.' }
  }
  const job = importJob
  return {
    ok: true,
    jobId: job.id,
    done: job.done,
    total: job.total,
    resolved: job.resolved,
    failed: job.failed,
    current: job.current,
    cancelled: job.cancelled,
    complete: job.complete,
    error: job.error,
    items: job.complete ? job.items : [],
  }
}

async function route(req, res, url) {
  const { pathname } = url

  if (pathname === '/' && req.method === 'GET') {
    sendText(res, 200, 'Mathters home API', req)
    return
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, service: 'mathters-home-api' }, req)
    return
  }

  if (!authorized(req, url)) {
    sendJson(res, 401, { error: 'Неверный токен домашнего API.' }, req)
    return
  }

  if (pathname === '/api/search' && req.method === 'GET') {
    const query = String(url.searchParams.get('q') || '').trim()
    if (!query) {
      sendJson(res, 200, { ok: true, items: [] }, req)
      return
    }
    try {
      const items = await search(query)
      sendJson(res, 200, { ok: true, items }, req)
    } catch (error) {
      sendJson(res, 200, { ok: false, error: error.message, items: [] }, req)
    }
    return
  }

  const resolveMatch = /^\/api\/resolve\/([^/]+)$/.exec(pathname)
  if (resolveMatch && req.method === 'GET') {
    try {
      sendJson(res, 200, await resolveTrack(decodeURIComponent(resolveMatch[1]), req), req)
    } catch (error) {
      sendJson(res, 200, { ok: false, error: error.message }, req)
    }
    return
  }

  const streamMatch = /^\/api\/stream\/([^/]+)$/.exec(pathname)
  if (streamMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    try {
      await streamTrack(decodeURIComponent(streamMatch[1]), req, res)
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: error.message }, req)
      else res.destroy()
    }
    return
  }

  if (pathname === '/api/ytdlp/update' && req.method === 'POST') {
    try {
      sendJson(res, 200, { ok: true, message: await ytdlp.updateBinary() }, req)
    } catch (error) {
      sendJson(res, 200, { ok: false, error: error.message }, req)
    }
    return
  }

  if (pathname === '/api/import/spotify' && req.method === 'POST') {
    try {
      sendJson(res, 200, startImport(await readBody(req)), req)
    } catch (error) {
      sendJson(res, 200, { ok: false, error: error.message }, req)
    }
    return
  }

  if (pathname === '/api/import/spotify/status' && req.method === 'GET') {
    sendJson(res, 200, importStatus(url.searchParams.get('jobId') || ''), req)
    return
  }

  if (pathname === '/api/import/spotify/cancel' && req.method === 'POST') {
    if (importJob && !importJob.complete) {
      importJob.cancelled = true
      sendJson(res, 200, { ok: true }, req)
    } else {
      sendJson(res, 200, { ok: false, error: 'Активного импорта нет.' }, req)
    }
    return
  }

  sendJson(res, 404, { error: 'Неизвестный endpoint.' }, req)
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(req))
    res.end()
    return
  }
  route(req, res, url).catch((error) => {
    console.error('[api]', error)
    if (!res.headersSent) sendJson(res, 500, { error: error.message || 'Внутренняя ошибка.' }, req)
    else res.destroy()
  })
})

server.listen(PORT, HOST, () => {
  console.log('Mathters home API')
  console.log(`  URL:   http://${HOST}:${PORT}`)
  console.log(` _TOKEN: ${API_TOKEN}`)
  console.log(`  DATA:  ${ROOT}`)
  console.log(`  CORS:  ${[...ORIGINS].join(', ')}`)
  if (!youtubeKey()) console.log('  YouTube API key не задан — поиск через yt-dlp.')
})

ytdlp.warmup()
