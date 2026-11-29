const SYNC_VERSION = 1
const SYNC_FILE = 'favorites-sync.json'
const MAX_CONTENTS_API_BYTES = 1000000

function isYoutubeId(value) {
  return /^[\w-]{11}$/.test(String(value || ''))
}

function toInt(value, fallback = 0) {
  const num = Number(value)
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : fallback
}

function sanitizeTrack(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id || '')
  if (!isYoutubeId(id)) return null
  const thumbnail = String(raw.thumbnail || '')
  const deletedAtRaw = raw.deletedAt
  const deletedAt = deletedAtRaw == null || deletedAtRaw === false ? null : toInt(deletedAtRaw, null)
  return {
    id,
    title: String(raw.title || 'Без названия').slice(0, 300),
    channel: String(raw.channel || '').slice(0, 200),
    thumbnail: /^https:\/\//.test(thumbnail) ? thumbnail : `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    duration: toInt(raw.duration, 0),
    addedAt: toInt(raw.addedAt, 0),
    deletedAt: deletedAt == null ? null : toInt(deletedAt, 0),
  }
}

function normalizeTrack(raw) {
  const track = sanitizeTrack(raw)
  if (!track) return null
  // Ensure deletion/addition timestamps are coherent numbers
  if (track.deletedAt != null && track.deletedAt < 0) track.deletedAt = 0
  if (track.addedAt < 0) track.addedAt = 0
  return track
}

function trackEventTime(track) {
  if (!track) return 0
  const addedAt = toInt(track.addedAt, 0)
  const deletedAt = track.deletedAt == null ? -1 : toInt(track.deletedAt, 0)
  return Math.max(addedAt, deletedAt, 0)
}

function isDeleted(track) {
  if (!track) return true
  const deletedAt = track.deletedAt == null ? -1 : toInt(track.deletedAt, -1)
  const addedAt = toInt(track.addedAt, 0)
  return deletedAt > addedAt
}

function cloneTrack(track) {
  return {
    id: track.id,
    title: track.title,
    channel: track.channel,
    thumbnail: track.thumbnail,
    duration: track.duration,
    addedAt: track.addedAt,
    deletedAt: track.deletedAt == null ? null : track.deletedAt,
  }
}

function mergeTrackPair(localRaw, remoteRaw) {
  const local = normalizeTrack(localRaw)
  const remote = normalizeTrack(remoteRaw)
  if (!local && !remote) return null
  if (!local) return cloneTrack(remote)
  if (!remote) return cloneTrack(local)

  const localTime = trackEventTime(local)
  const remoteTime = trackEventTime(remote)
  const winner = remoteTime > localTime ? remote : local
  const loser = winner === remote ? local : remote

  // Keep freshest metadata from the winner, but don't lose a better thumbnail/title if winner is sparse.
  const merged = cloneTrack(winner)
  if (!merged.title || merged.title === 'Без названия') merged.title = loser.title || merged.title
  if (!merged.channel) merged.channel = loser.channel || ''
  if (!/^https:\/\//.test(merged.thumbnail)) merged.thumbnail = loser.thumbnail || merged.thumbnail
  if (!merged.duration && loser.duration) merged.duration = loser.duration

  // If times are exactly equal, prefer the state that is not deleted only when addedAt==deletedAt? No.
  // Spec: "побеждает событие с более поздним временем". Equal times are ambiguous; keep winner's explicit state.
  // Re-add after delete works because addedAt becomes later.
  return merged
}

function emptySyncData() {
  return { version: SYNC_VERSION, tracks: {} }
}

function normalizeSyncData(raw) {
  const data = emptySyncData()
  if (!raw || typeof raw !== 'object') return data
  const tracksRaw = raw.tracks
  if (Array.isArray(tracksRaw)) {
    for (const item of tracksRaw) {
      const track = normalizeTrack(item)
      if (track) data.tracks[track.id] = track
    }
    return data
  }
  if (tracksRaw && typeof tracksRaw === 'object') {
    for (const [key, value] of Object.entries(tracksRaw)) {
      const track = normalizeTrack({ ...value, id: value?.id || key })
      if (track) data.tracks[track.id] = track
    }
  }
  return data
}

function favoritesArrayToSyncData(list) {
  const data = emptySyncData()
  if (!Array.isArray(list)) return data
  for (const item of list) {
    const track = normalizeTrack(item)
    if (!track) continue
    // Legacy array items have no deletedAt: treat as active.
    if (track.deletedAt == null) track.deletedAt = null
    data.tracks[track.id] = track
  }
  return data
}

function syncDataToFavoritesArray(data) {
  const normalized = normalizeSyncData(data)
  return Object.values(normalized.tracks)
    .filter((track) => !isDeleted(track))
    .sort((a, b) => {
      const da = toInt(a.addedAt, 0)
      const db = toInt(b.addedAt, 0)
      if (db !== da) return db - da
      return String(a.title || '').localeCompare(String(b.title || ''))
    })
    .map(cloneTrack)
}

function mergeSyncData(localRaw, remoteRaw) {
  const local = normalizeSyncData(localRaw)
  const remote = normalizeSyncData(remoteRaw)
  const merged = emptySyncData()
  const ids = new Set([...Object.keys(local.tracks), ...Object.keys(remote.tracks)])
  for (const id of ids) {
    const track = mergeTrackPair(local.tracks[id], remote.tracks[id])
    if (track) merged.tracks[id] = track
  }
  return merged
}

function applyToggle(dataRaw, trackRaw, now = Date.now()) {
  const data = normalizeSyncData(dataRaw)
  const track = normalizeTrack({ ...trackRaw, addedAt: trackRaw?.addedAt ?? now })
  if (!track) return { data, added: false, track: null }
  const existing = data.tracks[track.id]
  if (existing && !isDeleted(existing)) {
    const next = cloneTrack(existing)
    next.deletedAt = toInt(now, Date.now())
    // keep addedAt as-is
    data.tracks[track.id] = next
    return { data, added: false, track: next }
  }
  const next = normalizeTrack({
    ...(existing || {}),
    ...track,
    id: track.id,
    addedAt: toInt(now, Date.now()),
    deletedAt: null,
  })
  data.tracks[track.id] = next
  return { data, added: true, track: next }
}

function serializeSyncData(data) {
  const normalized = normalizeSyncData(data)
  // Stable output for smaller diffs/conflicts
  const sortedIds = Object.keys(normalized.tracks).sort()
  const tracks = {}
  for (const id of sortedIds) tracks[id] = cloneTrack(normalized.tracks[id])
  return JSON.stringify({ version: SYNC_VERSION, tracks }, null, 2) + '\n'
}

function syncDataByteSize(data) {
  const text = serializeSyncData(data)
  if (typeof Buffer !== 'undefined') return Buffer.byteLength(text, 'utf8')
  return new TextEncoder().encode(text).length
}

module.exports = {
  SYNC_VERSION,
  SYNC_FILE,
  MAX_CONTENTS_API_BYTES,
  emptySyncData,
  normalizeTrack,
  normalizeSyncData,
  favoritesArrayToSyncData,
  syncDataToFavoritesArray,
  mergeTrackPair,
  mergeSyncData,
  applyToggle,
  serializeSyncData,
  syncDataByteSize,
  isDeleted,
  trackEventTime,
}
