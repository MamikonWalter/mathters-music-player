import { BrandIcon, HomeIcon, HeartIcon, SearchIcon } from './Icons.jsx'
import { formatBytes } from '../lib/format.js'
import { MOODS } from '../lib/moods.js'

function formatSyncTime(iso) {
  if (!iso) return 'ещё не было'
  try {
    return new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  } catch {
    return 'неизвестно'
  }
}

export default function Sidebar({
  view,
  onNavigate,
  favoritesCount,
  hasKey,
  cache,
  onClearCache,
  onUpdateYtdlp,
  updating,
  ytDlpVersion,
  onChangeKey,
  onSearch,
  syncState,
  onSyncNow,
  onOpenSync,
}) {
  return (
    <aside className="sidebar">
      <button type="button" className="brand" onClick={() => onNavigate('home')}>
        <span className="brand-mark">
          <BrandIcon size={21} />
        </span>
        <span className="brand-text">
          <span className="brand-name">Mathters</span>
          <span className="brand-sub">Music for every mood</span>
        </span>
      </button>

      <div className="side-scroll">
        <nav className="nav">
          <button
            type="button"
            className={view === 'home' ? 'nav-item active' : 'nav-item'}
            onClick={() => onNavigate('home')}
          >
            <HomeIcon size={18} />
            Главная
          </button>
          <button
            type="button"
            className={view === 'search' ? 'nav-item active' : 'nav-item'}
            onClick={() => onNavigate('search')}
          >
            <SearchIcon size={18} />
            Поиск
          </button>
          <button
            type="button"
            className={view === 'favorites' ? 'nav-item active' : 'nav-item'}
            onClick={() => onNavigate('favorites')}
          >
            <HeartIcon size={18} />
            Избранное
            <span className="badge">{favoritesCount}</span>
          </button>
        </nav>

        <div className="side-section">
          <span className="side-label">Подборки</span>
          {MOODS.slice(0, 4).map((mood) => (
            <button key={mood.id} type="button" className="side-mood" onClick={() => onSearch(mood.query)}>
              <span className="side-mood-dot" style={{ background: `linear-gradient(135deg, ${mood.g1}, ${mood.g2})` }} />
              {mood.title}
            </button>
          ))}
          <button type="button" className="side-link" onClick={() => onNavigate('home')}>
            Все подборки
          </button>
        </div>
      </div>

      <div className="side-foot">
        <button type="button" className={hasKey ? 'side-status ok' : 'side-status'} onClick={onChangeKey}>
          <span className="dot" />
          {hasKey ? 'API подключён' : 'Ключ API не задан'}
        </button>

        <div className="side-sync">
          <button type="button" className={syncState?.configured ? 'side-status ok' : 'side-status'} onClick={onOpenSync} title={syncState?.lastError || 'Настройки синхронизации'}>
            <span className="dot" />
            {syncState?.configured ? 'GitHub синхронизация' : 'Синхронизация не настроена'}
          </button>
          <div className="side-links">
            <span title={syncState?.lastError || ''}>
              {syncState?.syncing ? 'синхронизация…' : `синхр: ${formatSyncTime(syncState?.lastSyncAt)}`}
            </span>
            <button type="button" className="link-btn" onClick={onSyncNow} disabled={syncState?.syncing}>
              синхр.
            </button>
            <button type="button" className="link-btn" onClick={onOpenSync}>
              настройки
            </button>
          </div>
          {syncState?.lastError ? <div className="side-sync-error" title={syncState.lastError}>{syncState.lastError}</div> : null}
        </div>

        <div className="side-links">
          <span title="Самые старые треки удаляются автоматически">
            Кэш {formatBytes(cache.bytes)}
            {cache.limitBytes ? ` / ${formatBytes(cache.limitBytes)}` : ''}
          </span>
          <button type="button" className="link-btn" onClick={onClearCache} disabled={!cache.files}>
            очистить
          </button>
          <button type="button" className="link-btn" onClick={onUpdateYtdlp} disabled={updating} title={ytDlpVersion ? `Версия: ${ytDlpVersion}` : ''}>
            {updating ? 'обновляю…' : `yt-dlp${ytDlpVersion ? ` ${ytDlpVersion}` : ''}`}
          </button>
        </div>
      </div>
    </aside>
  )
}
