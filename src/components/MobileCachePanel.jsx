import { formatBytes } from '../lib/format.js'

const LIMITS = [
  { value: 256 * 1024 * 1024, label: '256 МБ' },
  { value: 512 * 1024 * 1024, label: '512 МБ' },
  { value: 1024 * 1024 * 1024, label: '1 ГБ' },
  { value: 2 * 1024 * 1024 * 1024, label: '2 ГБ' },
]

export default function MobileCachePanel({
  cache,
  onClearCache,
  onUpdateYtDlp,
  onSetCacheLimit,
  updating,
  ytDlpVersion,
}) {
  const limit = Number(cache.limitBytes || 1024 * 1024 * 1024)
  return (
    <section className="mobile-cache" aria-label="Кэш аудио">
      <div className="mobile-cache-row">
        <span>
          Кэш {formatBytes(cache.bytes)} / {formatBytes(limit)}
        </span>
        <select
          aria-label="Лимит кэша"
          value={LIMITS.some((item) => item.value === limit) ? limit : 1024 * 1024 * 1024}
          onChange={(event) => onSetCacheLimit(Number(event.target.value))}
        >
          {LIMITS.map((item) => (
            <option key={item.value} value={item.value}>{item.label}</option>
          ))}
        </select>
      </div>
      <div className="mobile-cache-row">
        <button type="button" className="link-btn" onClick={onClearCache} disabled={!cache.files}>
          Очистить кэш
        </button>
        <button type="button" className="link-btn" onClick={onUpdateYtDlp} disabled={updating}>
          {updating ? 'Обновляю yt-dlp…' : `Обновить yt-dlp${ytDlpVersion ? ` (${ytDlpVersion})` : ''}`}
        </button>
      </div>
    </section>
  )
}
