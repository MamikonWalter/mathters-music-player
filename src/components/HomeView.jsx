import TrackList from './TrackList.jsx'
import { BrandIcon, PlayIcon } from './Icons.jsx'
import { MOODS } from '../lib/moods.js'

export default function HomeView({
  favorites,
  current,
  playing,
  recent,
  onPlay,
  onToggleFavorite,
  queuedIds,
  onToggleQueue,
  onSearch,
  onPlayMix,
  onOpenFavorites,
}) {
  return (
    <section className="view">
      <div className="hero">
        <div className="hero-text">
          <span className="hero-label">Mathters</span>
          <h1>
            Твоя музыка.
            <br />
            Твоё настроение.
          </h1>
          <button type="button" className="btn-dark" onClick={onPlayMix}>
            <PlayIcon size={16} />
            Включить микс
          </button>
        </div>
        <div className="hero-art" aria-hidden="true">
          <span className="hero-disc">
            <BrandIcon size={46} />
          </span>
          <span className="hero-ring" />
        </div>
      </div>

      <div className="section-head">
        <h2>Быстрый старт</h2>
        <span className="muted">Подборки под любое настроение</span>
      </div>

      <div className="mood-grid">
        {MOODS.map((mood) => (
          <button key={mood.id} type="button" className="mood-card" onClick={() => onSearch(mood.query)}>
            <span className="mood-art" style={{ background: `linear-gradient(140deg, ${mood.g1}, ${mood.g2})` }}>
              <img src={mood.image} alt="" loading="lazy" decoding="async" draggable="false" />
              <span className="mood-badge">
                <BrandIcon size={15} />
              </span>
            </span>
            <span className="mood-meta">
              <span className="mood-title">{mood.title}</span>
              <span className="mood-sub">{mood.sub}</span>
            </span>
          </button>
        ))}
      </div>

      {recent.length > 0 && (
        <>
          <div className="section-head">
            <h2>Недавние запросы</h2>
          </div>
          <div className="chips">
            {recent.map((item) => (
              <button key={item} type="button" className="chip" onClick={() => onSearch(item)}>
                {item}
              </button>
            ))}
          </div>
        </>
      )}

      <div className="section-head">
        <h2>Избранное</h2>
        {favorites.length > 0 && (
          <button type="button" className="link-btn" onClick={onOpenFavorites}>
            Показать все
          </button>
        )}
      </div>

      <TrackList
        tracks={favorites.slice(0, 6)}
        current={current}
        playing={playing}
        favorites={favorites}
        onSelect={(track) => onPlay(track, favorites)}
        onToggleFavorite={onToggleFavorite}
        queuedIds={queuedIds}
        onToggleQueue={onToggleQueue}
        empty={{
          title: 'Пока пусто',
          text: 'Найдите трек через поиск и нажмите сердечко — он появится здесь.',
        }}
      />
    </section>
  )
}
