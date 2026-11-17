const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')

const RELEASE_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
const DOWNLOAD_TIMEOUT = 240000
const CACHE_LIMIT_BYTES = 300 * 1024 * 1024
const SEARCH_TIMEOUT = 60000

let state = null
let evictionQueue = Promise.resolve()

function init({ cacheDir, binDir }) {
  fs.mkdirSync(cacheDir, { recursive: true })
  fs.mkdirSync(binDir, { recursive: true })
  state = {
    cacheDir,
    binDir,
    binPath: path.join(binDir, 'yt-dlp.exe'),
  }

  // При запуске подчищаем кэш, если он превысил лимит ещё с прошлой сессии.
  enforceCacheLimit().catch((error) => console.warn('[cache] cleanup:', error.message))
}

/**
 * Удаляет самые старые файлы кэша, пока его размер не станет <= limitBytes.
 * Очередь не даёт параллельным загрузкам одновременно удалять одни и те же файлы.
 */
async function enforceCacheLimit(limitBytes = CACHE_LIMIT_BYTES) {
  const run = async () => {
    if (!state) return { removed: 0, freed: 0, bytes: 0, limitBytes }

    let entries = []
    try {
      entries = await fsp.readdir(state.cacheDir, { withFileTypes: true })
    } catch {
      return { removed: 0, freed: 0, bytes: 0, limitBytes }
    }

    const files = []
    let total = 0

    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (entry.name.endsWith('.part') || entry.name.endsWith('.ytdl') || entry.name.endsWith('.download')) {
        continue
      }

      const full = path.join(state.cacheDir, entry.name)
      try {
        const stat = await fsp.stat(full)
        if (!stat.isFile() || stat.size <= 0) continue
        files.push({ full, size: stat.size, time: stat.mtimeMs })
        total += stat.size
      } catch {
        // файл могли удалить параллельно
      }
    }

    if (total <= limitBytes) return { removed: 0, freed: 0, bytes: total, limitBytes }

    files.sort((a, b) => a.time - b.time)

    let removed = 0
    let freed = 0
    for (const file of files) {
      if (total <= limitBytes) break
      try {
        await fsp.rm(file.full, { force: true })
        total -= file.size
        removed += 1
        freed += file.size
      } catch {
        // файл сейчас воспроизводится или занят — пропускаем
      }
    }

    return { removed, freed, bytes: total, limitBytes }
  }

  const next = evictionQueue.then(run, run)
  evictionQueue = next.catch(() => {})
  return next
}

async function ensureBinary() {
  if (!state) throw new Error('yt-dlp не инициализирован.')
  const { binPath } = state

  try {
    const stat = await fsp.stat(binPath)
    if (stat.size > 1024 * 1024) return binPath
  } catch {
    // файла нет — скачаем
  }

  const response = await fetch(RELEASE_URL, { redirect: 'follow' })
  if (!response.ok) {
    throw new Error(`Не удалось скачать yt-dlp (HTTP ${response.status}). Проверьте интернет.`)
  }
  const buffer = Buffer.from(await response.arrayBuffer())
  const tmp = `${binPath}.download`
  await fsp.writeFile(tmp, buffer)
  await fsp.rename(tmp, binPath)
  return binPath
}

/** Скачивает yt-dlp заранее, чтобы первый трек начинался быстрее. */
async function warmup() {
  try {
    await ensureBinary()
  } catch (error) {
    console.warn('[yt-dlp] warmup:', error.message)
  }
}

function findCached(videoId) {
  try {
    const pattern = new RegExp(`^${videoId}\\.[a-z0-9]+$`, 'i')
    const file = fs.readdirSync(state.cacheDir).find((name) => pattern.test(name))
    if (!file) return null
    const full = path.join(state.cacheDir, file)
    return fs.statSync(full).size > 0 ? full : null
  } catch {
    return null
  }
}

function removePartials(videoId) {
  try {
    for (const name of fs.readdirSync(state.cacheDir)) {
      if (name.startsWith(`${videoId}.`) && (name.endsWith('.part') || name.endsWith('.ytdl'))) {
        fs.rmSync(path.join(state.cacheDir, name), { force: true })
      }
    }
  } catch {
    // не критично
  }
}

function humanError(stderr, stdout, code) {
  const text = `${stderr || ''}\n${stdout || ''}`
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-4)
    .join(' ')
    .trim()

  if (/Sign in to confirm|not a bot|cookies/i.test(text)) {
    return 'YouTube просит подтвердить, что вы не робот. Подождите немного, обновите yt-dlp или попробуйте другой трек.'
  }
  if (/Video unavailable|not available|has been removed|private video/i.test(text)) {
    return 'Это видео недоступно для воспроизведения.'
  }
  if (/nsig|n-?sig|javascript runtime|deno|node/i.test(text) && /error/i.test(text)) {
    return 'YouTube изменил защиту. Нажмите «Обновить yt-dlp» в боковой панели и попробуйте снова.'
  }
  if (/403|forbidden/i.test(text)) {
    return 'YouTube отклонил запрос (403). Попробуйте ещё раз или обновите yt-dlp.'
  }
  return text.slice(0, 300) || `yt-dlp завершился с кодом ${code}.`
}

function run(args, onLine, timeout = DOWNLOAD_TIMEOUT) {
  return new Promise((resolve, reject) => {
    const child = spawn(state.binPath, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      reject(new Error('Загрузка трека заняла слишком много времени. Попробуйте ещё раз.'))
    }, timeout)

    const finish = (fn, payload) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(payload)
    }

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString()
      stdout += text
      if (onLine) {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) onLine(line)
        }
      }
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    child.on('error', (error) => finish(reject, error))
    child.on('close', (code) => {
      if (code === 0) finish(resolve, { stdout, stderr })
      else finish(reject, new Error(humanError(stderr, stdout, code)))
    })
  })
}

/**
 * Скачивает лучший аудиопоток трека в кэш и возвращает имя файла.
 * Пробуем несколько наборов параметров: YouTube регулярно меняет защиту,
 * поэтому запасные попытки включают JS-рантайм (Node.js) и универсальный формат.
 */
async function downloadTrack(videoId, onProgress = () => {}) {
  if (!/^[\w-]{11}$/.test(videoId)) throw new Error('Некорректный идентификатор видео.')

  const cached = findCached(videoId)
  if (cached) {
    onProgress({ percent: 100, phase: 'cached' })
    return path.basename(cached)
  }

  await ensureBinary()

  const template = path.join(state.cacheDir, `${videoId}.%(ext)s`)
  const base = [
    '--no-playlist',
    '--no-warnings',
    '--no-mtime',
    '--newline',
    '--retries',
    '3',
    '--socket-timeout',
    '20',
    '-o',
    template,
  ]
  const attempts = [
    ['-f', 'bestaudio/best'],
    ['-f', 'bestaudio/best', '--js-runtimes', 'node'],
    ['-f', '18/best'],
  ]

  let lastError = null

  for (const extra of attempts) {
    try {
      await run([...base, ...extra, `https://www.youtube.com/watch?v=${videoId}`], (line) => {
        const match = /\[download\]\s+(\d+(?:\.\d+)?)%/.exec(line)
        if (match) {
          onProgress({ percent: Math.min(99, Math.round(Number(match[1]))), phase: 'downloading' })
        } else if (/^\[(ExtractAudio|Merger|Fixup)/.test(line)) {
          onProgress({ percent: 99, phase: 'processing' })
        }
      })

      const file = findCached(videoId)
      if (!file) throw new Error('Файл не найден после загрузки.')
      try {
        await enforceCacheLimit()
      } catch (error) {
        console.warn('[cache] cleanup:', error.message)
      }
      onProgress({ percent: 100, phase: 'done' })
      return path.basename(file)
    } catch (error) {
      lastError = error
      removePartials(videoId)
    }
  }

  throw lastError || new Error('Не удалось загрузить трек.')
}

/** Возвращает несколько результатов поиска YouTube без YouTube Data API. */
async function searchTracks(query, { limit = 5 } = {}) {
  const text = String(query || '').trim()
  if (!text) return []

  await ensureBinary()
  const count = Math.max(1, Math.min(10, Math.round(Number(limit) || 5)))
  const { stdout } = await run(
    [
      '--no-warnings',
      '--flat-playlist',
      '--skip-download',
      '--dump-single-json',
      `ytsearch${count}:${text}`,
    ],
    null,
    SEARCH_TIMEOUT,
  )

  let parsed = null
  try {
    parsed = JSON.parse(stdout.trim())
  } catch {
    return []
  }

  const entries = Array.isArray(parsed && parsed.entries) ? parsed.entries : []
  return entries
    .filter((entry) => entry && typeof entry.id === 'string' && /^[\w-]{11}$/.test(entry.id))
    .map((entry) => ({
      id: entry.id,
      title: String(entry.title || text).slice(0, 300),
      channel: String(entry.channel || entry.uploader || '').slice(0, 200),
      duration: Number.isFinite(Number(entry.duration)) ? Math.round(Number(entry.duration)) : 0,
      thumbnail: `https://i.ytimg.com/vi/${entry.id}/mqdefault.jpg`,
    }))
}

/**
 * Ищет трек на YouTube без YouTube Data API (не тратит дневную квоту).
 * Если известна длительность из Spotify, выбирает самый близкий вариант.
 */
async function searchTrack(query, { duration = 0 } = {}) {
  const candidates = await searchTracks(query, { limit: 3 })
  if (!candidates.length) return null

  const wanted = Number(duration)
  let chosen = candidates[0]

  if (Number.isFinite(wanted) && wanted > 0) {
    chosen = candidates.reduce((best, item) => {
      if (!Number.isFinite(item.duration) || item.duration <= 0) return best
      if (!Number.isFinite(best.duration) || best.duration <= 0) return item
      return Math.abs(item.duration - wanted) < Math.abs(best.duration - wanted) ? item : best
    }, candidates[0])
  }

  return chosen
}

/** Обновляет yt-dlp до последней версии (YouTube часто ломает старые сборки). */
async function updateBinary() {
  await ensureBinary()
  try {
    const { stdout } = await run(['-U'], null, 90000)
    const text = stdout.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ')
    return text || 'yt-dlp уже обновлён.'
  } catch (error) {
    return `Не удалось обновить yt-dlp: ${error.message}`
  }
}

module.exports = {
  init,
  warmup,
  downloadTrack,
  updateBinary,
  findCached,
  searchTrack,
  searchTracks,
  enforceCacheLimit,
  CACHE_LIMIT_BYTES,
}
