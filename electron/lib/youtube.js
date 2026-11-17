const API_ROOT = 'https://www.googleapis.com/youtube/v3'

function mapApiError(data, status) {
  const err = data && data.error
  const reason = err && err.errors && err.errors[0] ? err.errors[0].reason : ''

  switch (reason) {
    case 'keyInvalid':
    case 'badRequest':
      return 'YouTube API отклонил ключ. Проверьте его в настройках приложения.'
    case 'quotaExceeded':
    case 'dailyLimitExceeded':
      return 'Дневная квота YouTube API исчерпана (10 000 единиц). Попробуйте завтра или используйте другой ключ.'
    case 'ipRefererBlocked':
      return 'Ключ API ограничен по IP или referer. Ослабьте ограничения ключа в Google Cloud.'
    case 'accessNotConfigured':
      return 'В проекте Google Cloud не включён YouTube Data API v3.'
    default:
      return err && err.message ? `Ошибка YouTube API: ${err.message}` : `Ошибка YouTube API (HTTP ${status}).`
  }
}

async function call(endpoint, params, key) {
  const url = new URL(API_ROOT + endpoint)
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(name, String(value))
    }
  }
  url.searchParams.set('key', key)

  let response
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(20000) })
  } catch {
    throw new Error('Нет связи с YouTube API. Проверьте подключение к интернету.')
  }

  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(mapApiError(data, response.status))
  return data || {}
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

function parseDuration(iso) {
  if (!iso) return 0
  const match = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso)
  if (!match) return 0
  return (
    (Number(match[1]) || 0) * 86400 +
    (Number(match[2]) || 0) * 3600 +
    (Number(match[3]) || 0) * 60 +
    (Number(match[4]) || 0)
  )
}

/** Ищет видео через YouTube Data API v3 и добивает результаты длительностью и просмотрами. */
async function search(query, key, { limit = 30 } = {}) {
  const found = await call(
    '/search',
    {
      part: 'snippet',
      type: 'video',
      maxResults: Math.min(Math.max(limit, 1), 50),
      q: query,
      safeSearch: 'none',
    },
    key,
  )

  const items = (found.items || []).filter((item) => item.id && item.id.videoId)
  if (!items.length) return []

  const ids = items.map((item) => item.id.videoId)
  const details = await call(
    '/videos',
    { part: 'contentDetails,statistics', id: ids.join(','), maxResults: 50 },
    key,
  )
  const byId = new Map((details.items || []).map((video) => [video.id, video]))

  return items
    .map((item) => {
      const video = byId.get(item.id.videoId)
      const snippet = item.snippet || {}
      const thumbs = snippet.thumbnails || {}
      const views = video && video.statistics ? Number(video.statistics.viewCount) : 0
      return {
        id: item.id.videoId,
        title: decodeEntities(snippet.title),
        channel: decodeEntities(snippet.channelTitle),
        thumbnail:
          (thumbs.medium && thumbs.medium.url) ||
          (thumbs.high && thumbs.high.url) ||
          `https://i.ytimg.com/vi/${item.id.videoId}/mqdefault.jpg`,
        duration: parseDuration(video && video.contentDetails ? video.contentDetails.duration : ''),
        views: Number.isFinite(views) ? views : 0,
      }
    })
    .filter((track) => track.duration > 0)
}

module.exports = { search, parseDuration }
