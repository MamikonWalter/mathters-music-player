import { PauseIcon, PlayIcon, HeartIcon, QueueIcon } from './Icons.jsx'
import { formatTime, formatViews } from '../lib/format.js'

export default function TrackList({
  tracks,
  current,
  playing,
  loading,
  favorites,
  onSelect,
  onToggleFavorite,
  queuedIds,
  onToggleQueue,
  empty,
}) {
  const favoriteIds = new Set(favorites.map((track) => track.id))

  if (loading) {
    return (
      <div className="list">
        {Array.from({ length: 8 }).map((_, index) => (
          <div className="row skeleton" key={index}>
            <div className="sk-art" />
            <div className="sk-lines">
              <div />
              <div />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (!tracks.length) {
    return (
      <div className="empty">
        <div className="empty-mark">
          <PlayIcon size={22} />
        </div>
        <h3>{empty.title}</h3>
        <p>{empty.text}</p>
      </div>
    )
  }

  return (
    <div className="list">
      {tracks.map((track) => {
        const isCurrent = current && current.id === track.id
        const isFavorite = favoriteIds.has(track.id)
        const isQueued = Boolean(queuedIds && queuedIds.has(track.id))
        const views = formatViews(track.views)

        return (
          <div
            key={track.id}
            className={isCurrent ? 'row is-current' : 'row'}
            onClick={() => onSelect(track)}
            role="button"
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onSelect(track)
              }
            }}
          >
            <button
              type="button"
              className="row-art-btn"
              onClick={(event) => {
                event.stopPropagation()
                onSelect(track)
              }}
              aria-label={isCurrent && playing ? 'Пауза' : 'Играть'}
            >
              <img src={track.thumbnail} alt="" loading="lazy" draggable="false" />
              <span className="row-art-overlay">
                {isCurrent && playing ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
              </span>
            </button>

            <div className="row-info">
              <div className="row-title" title={track.title}>
                {track.title}
              </div>
              <div className="row-sub">
                {track.channel}
                {views ? ` · ${views}` : ''}
              </div>
            </div>

            <span className="row-duration">{formatTime(track.duration)}</span>

            <button
              type="button"
              className={isQueued ? 'icon-btn queue active' : 'icon-btn queue'}
              onClick={(event) => {
                event.stopPropagation()
                onToggleQueue(track)
              }}
              title={isQueued ? 'Убрать из очереди' : 'Добавить в очередь'}
              aria-label={isQueued ? 'Убрать из очереди' : 'Добавить в очередь'}
              aria-pressed={isQueued}
            >
              <QueueIcon size={18} />
            </button>

            <button
              type="button"
              className={isFavorite ? 'icon-btn fav active' : 'icon-btn fav'}
              onClick={(event) => {
                event.stopPropagation()
                onToggleFavorite(track)
              }}
              title={isFavorite ? 'Убрать из избранного' : 'Добавить в избранное'}
            >
              <HeartIcon size={18} filled={Boolean(isFavorite)} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
