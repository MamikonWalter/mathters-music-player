import { useState } from 'react'
import { BrandIcon, HeartIcon, LoopIcon, NextIcon, PauseIcon, PlayIcon, PrevIcon, ShuffleIcon, VolumeIcon } from './Icons.jsx'
import { formatTime } from '../lib/format.js'

export default function PlayerBar({
  track,
  status,
  progress,
  currentTime,
  duration,
  volume,
  isFavorite,
  onToggleFavorite,
  onTogglePlay,
  onToggleShuffle,
  shuffle,
  onToggleLoop,
  loop,
  onNext,
  onPrev,
  onSeek,
  onVolume,
  isAndroid = false,
}) {
  const [seeking, setSeeking] = useState(false)
  const [seekValue, setSeekValue] = useState(0)

  const total = duration || (track ? track.duration : 0) || 0
  const value = seeking ? seekValue : currentTime
  const percent = total > 0 ? Math.min(100, (value / total) * 100) : 0
  const loading = status === 'loading'

  return (
    <footer className={isAndroid ? 'player player-android' : 'player'}>
      <div className="player-track">
        <span className="player-art">
          {track ? (
            <img src={track.thumbnail} alt="" draggable="false" />
          ) : (
            <BrandIcon size={20} />
          )}
        </span>

        <span className="player-meta">
          <span className="player-title" title={track ? track.title : ''}>
            {track ? track.title : 'Ничего не играет'}
          </span>
          <span className="player-sub">
            {loading
              ? `Загружаю с YouTube… ${progress}%`
              : status === 'error'
                ? 'Ошибка воспроизведения'
                : track
                  ? track.channel
                  : 'Выберите трек в поиске'}
          </span>
        </span>

        {track && (
          <button
            type="button"
            className={isFavorite ? 'player-heart active' : 'player-heart'}
            onClick={() => onToggleFavorite(track)}
            title={isFavorite ? 'Убрать из избранного' : 'Добавить в избранное'}
            aria-label={isFavorite ? 'Убрать из избранного' : 'Добавить в избранное'}
          >
            <HeartIcon size={18} filled={Boolean(isFavorite)} />
          </button>
        )}
      </div>

      <div className="player-center">
        <div className="player-controls">
          <button
            type="button"
            className={`player-ctrl ${shuffle ? 'active' : ''}`}
            onClick={onToggleShuffle}
            title={shuffle ? 'Выключить случайный порядок' : 'Случайный порядок'}
            aria-label={shuffle ? 'Выключить случайный порядок' : 'Случайный порядок'}
            aria-pressed={Boolean(shuffle)}
          >
            <ShuffleIcon size={17} />
          </button>
          <button type="button" className="player-ctrl" onClick={onPrev} disabled={!track} title="Предыдущий">
            <PrevIcon size={17} />
          </button>
          <button
            type="button"
            className={isAndroid ? 'player-ctrl primary' : 'player-ctrl main'}
            onClick={onTogglePlay}
            disabled={!track || loading}
            title={status === 'playing' ? 'Пауза' : 'Играть'}
            aria-label={status === 'playing' ? 'Пауза' : 'Играть'}
          >
            {status === 'playing' ? <PauseIcon size={19} /> : <PlayIcon size={19} />}
          </button>
          <button type="button" className="player-ctrl" onClick={onNext} disabled={!track} title="Следующий">
            <NextIcon size={17} />
          </button>
          <button
            type="button"
            className={`player-ctrl ${loop ? 'active' : ''}`}
            onClick={onToggleLoop}
            title={loop ? 'Выключить повтор трека' : 'Повтор трека'}
            aria-label={loop ? 'Выключить повтор трека' : 'Повтор трека'}
            aria-pressed={Boolean(loop)}
          >
            <LoopIcon size={17} />
          </button>
        </div>

        <div className="player-seek">
          <span className="player-time">{formatTime(value)}</span>
          <input
            type="range"
            min="0"
            max={Math.max(total, 0.1)}
            step="0.1"
            value={Math.min(value, Math.max(total, 0.1))}
            style={{ '--p': `${percent}%` }}
            disabled={!track || loading}
            onChange={(event) => {
              setSeeking(true)
              setSeekValue(Number(event.target.value))
            }}
            onPointerUp={(event) => {
              onSeek(Number(event.currentTarget.value))
              setSeeking(false)
            }}
            onPointerCancel={() => setSeeking(false)}
            onKeyUp={(event) => {
              onSeek(Number(event.currentTarget.value))
              setSeeking(false)
            }}
            onBlur={() => setSeeking(false)}
            aria-label="Перемотка"
          />
          <span className="player-time">{formatTime(total)}</span>
        </div>
      </div>

      {!isAndroid && (
        <div className="player-right">
          <VolumeIcon size={17} />
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={volume}
            style={{ '--p': `${Math.round(volume * 100)}%` }}
            onChange={(event) => onVolume(Number(event.target.value))}
            title="Громкость"
            aria-label="Громкость"
          />
        </div>
      )}
    </footer>
  )
}
