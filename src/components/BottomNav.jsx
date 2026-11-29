import { HeartIcon, HomeIcon, SearchIcon, SyncIcon } from './Icons.jsx'

export default function BottomNav({ view, onNavigate, favoritesCount, onOpenSync, syncState }) {
  return (
    <nav className="bottom-nav" aria-label="Навигация">
      <button type="button" className={view === 'home' ? 'bottom-nav-item active' : 'bottom-nav-item'} onClick={() => onNavigate('home')}>
        <HomeIcon size={22} />
        <span>Главная</span>
      </button>
      <button type="button" className={view === 'search' ? 'bottom-nav-item active' : 'bottom-nav-item'} onClick={() => onNavigate('search')}>
        <SearchIcon size={22} />
        <span>Поиск</span>
      </button>
      <button type="button" className={view === 'favorites' ? 'bottom-nav-item active' : 'bottom-nav-item'} onClick={() => onNavigate('favorites')}>
        <span className="bottom-nav-icon-wrap">
          <HeartIcon size={22} />
          {favoritesCount > 0 ? <span className="bottom-nav-badge">{favoritesCount}</span> : null}
        </span>
        <span>Избранное</span>
      </button>
      <button type="button" className={syncState?.lastError ? 'bottom-nav-item warn' : 'bottom-nav-item'} onClick={onOpenSync}>
        <SyncIcon size={22} />
        <span>Синхр.</span>
      </button>
    </nav>
  )
}