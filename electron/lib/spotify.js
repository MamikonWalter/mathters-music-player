const fsp = require('node:fs/promises')
const path = require('node:path')

const MAX_TRACKS = 10000
const MAX_FILE_BYTES = 30 * 1024 * 1024

const TITLE_KEYS = ['track name', 'trackname', 'track_name', 'title', 'name', 'song', 'track']
const ARTIST_KEYS = [
  'artist name(s)',
  'artist name',
  'artistnames',
  'artist_names',
  'artists',
  'artist',
  'album artist(s)',
  'album_artist',
]
const URI_KEYS = ['track uri', 'track_uri', 'spotify uri', 'uri', 'id']
const DURATION_KEYS = ['track duration (ms)', 'duration (ms)', 'duration_ms', 'durationms', 'duration']

function clean(value) {
  return String(value == null ? '' : value)
    .replace(/\u0000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function pickValue(object, keys) {
  if (!object || typeof object !== 'object') return ''
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(object, key)) {
      const value = object[key]
      if (value !== undefined && value !== null && value !== '') return value
    }
  }

  const lower = new Map()
  for (const [key, value] of Object.entries(object)) {
    lower.set(key.toLowerCase().trim(), value)
  }
  for (const key of keys) {
    const value = lower.get(key)
    if (value !== undefined && value !== null && value !== '') return value
  }
  return ''
}

function artistText(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item
        if (item && typeof item === 'object') return item.name || item.artist || ''
        return ''
      })
      .filter(Boolean)
      .join(', ')
  }
  if (value && typeof value === 'object') return value.name || value.artist || ''
  return value
}

function normalizeTrack(raw) {
  if (!raw || typeof raw !== 'object') return null

  const nested = raw.track && typeof raw.track === 'object' ? raw.track : null
  const rawTitle = nested
    ? pickValue(nested, TITLE_KEYS)
    : pickValue(raw, TITLE_KEYS)
  const title = clean(rawTitle || (typeof raw.track === 'string' ? raw.track : ''))
  if (!title) return null

  const rawArtist = nested
    ? pickValue(nested, ARTIST_KEYS)
    : pickValue(raw, ARTIST_KEYS)
  const artist = clean(artistText(rawArtist))

  const uri = clean(pickValue(nested || raw, URI_KEYS) || pickValue(raw, URI_KEYS))
  const rawDuration = Number(pickValue(raw, DURATION_KEYS) || pickValue(nested || {}, DURATION_KEYS))

  return {
    title,
    artist,
    uri,
    durationMs: Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration) : 0,
  }
}

function dedupeTracks(tracks) {
  const seen = new Set()
  const result = []
  for (const track of tracks) {
    if (!track || !track.title) continue
    const key = track.uri
      ? `uri:${track.uri.toLowerCase()}`
      : `name:${track.artist.toLowerCase()}|${track.title.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(track)
    if (result.length >= MAX_TRACKS) break
  }
  return result
}

function findTrackArray(value, depth = 0) {
  if (depth > 6 || value == null) return null
  if (Array.isArray(value)) {
    const hasTracks = value.some(
      (item) =>
        item &&
        typeof item === 'object' &&
        (item.track || item.name || item.title || item.trackName || item.uri),
    )
    return hasTracks ? value : null
  }
  if (typeof value !== 'object') return null

  for (const key of ['tracks', 'likedSongs', 'liked_songs', 'items', 'songs', 'data']) {
    const found = findTrackArray(value[key], depth + 1)
    if (found) return found
  }

  for (const item of Object.values(value)) {
    if (Array.isArray(item)) {
      const found = findTrackArray(item, depth + 1)
      if (found) return found
    }
  }
  return null
}

function parseJsonTracks(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('Не удалось прочитать JSON. Убедитесь, что это файл YourLibrary.json из экспорта Spotify.')
  }

  const array = findTrackArray(data)
  if (!array) {
    throw new Error('В JSON не найден список треков. Нужен YourLibrary.json из экспорта Spotify.')
  }
  return dedupeTracks(array.map(normalizeTrack).filter(Boolean))
}

function parseCsvRows(text, delimiter) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]

    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        field += char
      }
      continue
    }

    if (char === '"') {
      inQuotes = true
    } else if (char === delimiter) {
      row.push(field)
      field = ''
    } else if (char === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (char !== '\r') {
      field += char
    }
  }

  if (field.length || row.length) {
    row.push(field)
    rows.push(row)
  }

  return rows.filter((line) => line.some((cell) => clean(cell)))
}

function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim()) || ''
  const counts = [
    { delimiter: ',', count: (firstLine.match(/,/g) || []).length },
    { delimiter: ';', count: (firstLine.match(/;/g) || []).length },
    { delimiter: '\t', count: (firstLine.match(/\t/g) || []).length },
  ]
  counts.sort((a, b) => b.count - a.count)
  return counts[0].count > 0 ? counts[0].delimiter : ','
}

function parseCsvTracks(text) {
  const delimiter = detectDelimiter(text)
  const rows = parseCsvRows(text, delimiter)
  if (rows.length < 2) {
    throw new Error('В CSV не найдено строк с треками.')
  }

  const header = rows
    .shift()
    .map((cell) => clean(cell).replace(/^\uFEFF/, '').toLowerCase())
  const hasTitle = TITLE_KEYS.some((key) => header.includes(key))
  if (!hasTitle) {
    throw new Error('В CSV не найдена колонка «Track Name» или «Title». Экспортируйте Liked Songs через Exportify.')
  }

  const tracks = rows.map((line) => {
    const raw = {}
    header.forEach((key, index) => {
      raw[key] = line[index] == null ? '' : line[index]
    })
    return normalizeTrack(raw)
  })

  return dedupeTracks(tracks.filter(Boolean))
}

function parseSpotifyExport(text, fileName = '') {
  const extension = path.extname(fileName).toLowerCase()
  if (extension === '.json') return parseJsonTracks(text)
  if (extension === '.csv') return parseCsvTracks(text)

  // Если расширение не передали (например, при тесте), определяем по содержимому.
  const trimmed = String(text || '').trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return parseJsonTracks(trimmed)
  return parseCsvTracks(trimmed)
}

async function readSpotifyExport(filePath) {
  const extension = path.extname(filePath).toLowerCase()
  if (extension !== '.json' && extension !== '.csv') {
    throw new Error('Поддерживаются файлы .json (YourLibrary.json) и .csv (Exportify).')
  }

  const stat = await fsp.stat(filePath)
  if (!stat.isFile()) throw new Error('Это не файл.')
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error('Файл слишком большой для импорта. Нужен только список треков.')
  }

  const text = await fsp.readFile(filePath, 'utf8')
  const tracks = extension === '.json' ? parseJsonTracks(text) : parseCsvTracks(text)
  if (!tracks.length) {
    throw new Error('В файле не найдено ни одного трека.')
  }
  return tracks
}

function normalizeImportTracks(input) {
  if (!Array.isArray(input)) return []
  return dedupeTracks(input.map(normalizeTrack).filter(Boolean))
}

module.exports = {
  parseSpotifyExport,
  readSpotifyExport,
  normalizeImportTracks,
  MAX_TRACKS,
}
