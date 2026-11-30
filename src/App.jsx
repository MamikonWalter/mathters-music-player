import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ApiKeyGate from './components/ApiKeyGate.jsx'
import BottomNav from './components/BottomNav.jsx'
import HomeView from './components/HomeView.jsx'
import MobileCachePanel from './components/MobileCachePanel.jsx'
import PlayerBar from './components/PlayerBar.jsx'
import Sidebar from './components/Sidebar.jsx'
import SpotifyImport from './components/SpotifyImport.jsx'
import SyncSettings from './components/SyncSettings.jsx'
import TrackList from './components/TrackList.jsx'
import { BrandIcon, ImportIcon, KeyIcon, SearchIcon } from './components/Icons.jsx'
import { api, getPlatform } from './lib/api.js'

const RECENT_KEY = 'mathters:recent'

function readRecent() {
  try {
    const saved = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]')
    if (!Array.isArray(saved)) return []
    return saved.filter((item) => typeof item === 'string').slice(0, 6)
  } catch {
    return []
  }
}

export default function App() {
  const isAndroid = getPlatform() === 'android'
  const [hasKey, setHasKey] = useState(null)
  const [keyGate, setKeyGate] = useState(false)
  const [view, setView] = useState('home')

  const [query, setQuery] = useState('')
  const [lastQuery, setLastQuery] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [recent, setRecent] = useState(readRecent)
  const [favFilter, setFavFilter] = useState('')

  const [favorites, setFavorites] = useState([])
  const [queue, setQueue] = useState([])
  const [upNext, setUpNext] = useState([])

  const [current, setCurrent] = useState(null)
  const [status, setStatus] = useState('idle')
  const [downloadProgress, setDownloadProgress] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(() => {
    // На Android громкость регулируется только кнопками телефона.
    if (isAndroid) return 1
    const saved = Number(localStorage.getItem('mathters:volume'))
    // Ноль сохраняется скрытым мобильным регулятором и выглядит как «нет звука».
    return Number.isFinite(saved) && saved > 0 && saved <= 1 ? saved : 0.8
  })

  const [shuffle, setShuffle] = useState(() => {
    const saved = localStorage.getItem('mathters:shuffle')
    return saved === 'true'
  })

  const [loop, setLoop] = useState(() => {
    const saved = localStorage.getItem('mathters:loop')
    return saved === 'true'
  })

  const [toast, setToast] = useState('')
  const [nativeError, setNativeError] = useState('')
  const [cache, setCache] = useState({ files: 0, bytes: 0, limitBytes: 0 })
  const [ytDlpVersion, setYtDlpVersion] = useState('')
  const [updating, setUpdating] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [syncOpen, setSyncOpen] = useState(false)
  const [syncState, setSyncState] = useState({ configured: false, syncing: false, lastSyncAt: null, lastError: '', owner: '', repo: '', hasToken: false })

  const audioRef = useRef(null)
  const currentRef = useRef(null)
  const requestRef = useRef(0)
  const toastTimer = useRef(null)

  const showToast = useCallback((message) => {
    setToast(message)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 6500)
  }, [])

  useEffect(() => {
    currentRef.current = current
  }, [current])

  useEffect(() => {
    let alive = true

    Promise.all([
      api.apiKeyStatus(),
      api.listFavorites(),
      api.getSyncState ? api.getSyncState() : Promise.resolve(null),
      api.getYtDlpVersion ? api.getYtDlpVersion() : Promise.resolve(null),
    ])
      .then(([keyStatus, savedFavorites, sync, version]) => {
        if (!alive) return
        setHasKey(Boolean(keyStatus && keyStatus.hasKey))
        setFavorites(Array.isArray(savedFavorites) ? savedFavorites : [])
        if (sync) setSyncState((prev) => ({ ...prev, ...sync }))
        if (version?.version) setYtDlpVersion(String(version.version))
      })
      .catch(() => {
        if (!alive) return
        setHasKey(false)
        showToast('Не удалось загрузить настройки приложения.')
      })

    api
      .cacheStats()
      .then((stats) => {
        if (alive) setCache(stats)
      })
      .catch(() => {})

    return () => {
      alive = false
    }
  }, [showToast])

  useEffect(() => {
    if (isAndroid) {
      if (audioRef.current) {
        audioRef.current.volume = 1
        audioRef.current.muted = false
      }
      return
    }
    // Не сохраняем ноль как «обычную» громкость: на телефоне это выглядит как отсутствие звука.
    const storedVolume = volume > 0 ? volume : 0.8
    localStorage.setItem('mathters:volume', String(storedVolume))
    if (audioRef.current) {
      audioRef.current.volume = storedVolume
      audioRef.current.muted = false
    }
  }, [volume, isAndroid])

  useEffect(() => {
    const unsubscribe = api.onTrackProgress((payload) => {
      if (currentRef.current && payload.videoId === currentRef.current.id) {
        setDownloadProgress(Math.round(Number(payload.percent) || 0))
      }
    })
    return unsubscribe
  }, [])

  useEffect(() => {
    if (!api.onCacheStats) return undefined
    return api.onCacheStats((stats) => setCache(stats))
  }, [])

  useEffect(() => {
    if (!isAndroid || !api.onNativeState) return undefined
    return api.onNativeState((state) => {
      if (state.status) setStatus(state.status)
      setNativeError(state.status === 'error' ? state.error || 'Ошибка воспроизведения' : '')
      if (Number.isFinite(state.currentTime)) setCurrentTime(state.currentTime)
      if (Number.isFinite(state.duration)) setDuration(state.duration)
      if (typeof state.shuffle === 'boolean') setShuffle(state.shuffle)
      if (state.repeat === 'off') setLoop(false)
      else if (state.repeat === 'all' || state.repeat === 'one') setLoop(true)
      if (state.track && state.track.id) {
        setCurrent((prev) => (prev && prev.id === state.track.id ? prev : state.track))
        setUpNext((prev) => prev.filter((item) => item.id !== state.track.id))
      }
      if (state.status === 'error' && state.error) showToast(state.error)
    })
  }, [isAndroid, showToast])

  useEffect(() => {
    if (!isAndroid || !api.onNativeProgress) return undefined
    return api.onNativeProgress((progress) => {
      if (Number.isFinite(progress.currentTime)) setCurrentTime(progress.currentTime)
      if (Number.isFinite(progress.duration) && progress.duration > 0) setDuration(progress.duration)
    })
  }, [isAndroid])

  useEffect(() => {
    if (!api.onSyncState) return undefined
    const unsubscribe = api.onSyncState((state) => {
      if (state) setSyncState((prev) => ({ ...prev, ...state }))
    })
    return unsubscribe
  }, [])

  const playTrack = useCallback(
    async (track, list) => {
      if (!track) return
      if (Array.isArray(list) && list.length) setQueue(list)
      setNativeError('')

      const requestId = requestRef.current + 1
      requestRef.current = requestId

      setCurrent(track)
      setUpNext((prev) => prev.filter((item) => item.id !== track.id))
      // На Android статус пришлёт нативный плеер: он отличает кэш от реальной загрузки.
      setStatus(isAndroid ? 'preparing' : 'loading')
      setDownloadProgress(0)
      setCurrentTime(0)
      setDuration(track.duration || 0)

      if (isAndroid) {
        try {
          const base = Array.isArray(list) && list.length ? list : [track]
          const queued = upNext.filter((item) => item.id !== track.id)
          const rest = base.filter(
            (item) => item.id !== track.id && !queued.some((entry) => entry.id === item.id),
          )
          const result = await api.nativePlay({
            tracks: [track, ...queued, ...rest],
            shuffle,
            repeat: loop ? 'all' : 'off',
          })
          if (requestId !== requestRef.current) return
          if (!result?.ok) {
            setStatus('error')
            showToast(result?.error || 'Не удалось запустить плеер.')
          }
        } catch (error) {
          if (requestId !== requestRef.current) return
          setStatus('error')
          showToast('Ошибка воспроизведения: ' + (error?.message || 'неизвестная ошибка'))
        }
        return
      }

      try {
        const result = await api.resolveTrack(track.id)
        if (requestId !== requestRef.current) return

        if (!result.ok) {
          setStatus('error')
          showToast(result.error || 'Не удалось загрузить трек.')
          return
        }

        const audio = audioRef.current
        if (!audio) return
        audio.src = result.url
        audio.volume = isAndroid ? 1 : volume > 0 ? volume : 0.8
        audio.muted = false
        await audio.play()
        if (requestId !== requestRef.current) return
        setStatus('playing')
        api.cacheStats().then(setCache).catch(() => {})
      } catch (error) {
        if (requestId !== requestRef.current) return
        setStatus('error')
        showToast('Ошибка воспроизведения: ' + (error && error.message ? error.message : 'неизвестная ошибка'))
      }
    },
    [showToast, volume, isAndroid, loop, shuffle, upNext],
  )

  const togglePlay = useCallback(() => {
    if (isAndroid) {
      if (!currentRef.current || status === 'loading') return
      const action = status === 'playing' ? api.nativePause : api.nativeResume
      action().catch((error) => showToast('Не удалось переключить воспроизведение: ' + (error?.message || '')))
      return
    }
    const audio = audioRef.current
    if (!audio || !currentRef.current || status === 'loading') return

    if (audio.paused) {
      audio
        .play()
        .then(() => setStatus('playing'))
        .catch((error) => showToast('Не удалось включить воспроизведение: ' + error.message))
    } else {
      audio.pause()
      setStatus('paused')
    }
  }, [status, showToast, isAndroid])

  const handleSelect = useCallback(
    (track, list) => {
      const active = currentRef.current
      if (active && active.id === track.id && status !== 'error' && status !== 'idle') {
        togglePlay()
        return
      }
      playTrack(track, list)
    },
    [playTrack, status, togglePlay],
  )

  const toggleShuffle = useCallback(() => {
    setShuffle((prev) => {
      const next = !prev
      localStorage.setItem('mathters:shuffle', String(next))
      if (isAndroid) api.nativeSetShuffle(next).catch(() => {})
      return next
    })
  }, [isAndroid])

  const toggleLoop = useCallback(() => {
    setLoop((prev) => {
      const next = !prev
      localStorage.setItem('mathters:loop', String(next))
      if (isAndroid) api.nativeSetRepeat(next ? 'all' : 'off').catch(() => {})
      return next
    })
  }, [isAndroid])

  const step = useCallback(
    (direction) => {
      if (isAndroid) {
        setNativeError('')
        const action = direction > 0 ? api.nativeNext : api.nativePrevious
        action().catch(() => {})
        return
      }

      const list = queue.length ? queue : results

      // Ручная очередь важнее shuffle и обычного порядка.
      if (direction > 0 && upNext.length) {
        const [nextTrack, ...rest] = upNext
        setUpNext(rest)
        playTrack(nextTrack, list)
        return
      }

      const active = currentRef.current
      if (!active || !list.length) return

      if (shuffle) {
        const others = list.filter((track) => track.id !== active.id)
        if (!others.length) return
        const nextTrack = others[Math.floor(Math.random() * others.length)]
        playTrack(nextTrack, list)
        return
      }

      const index = list.findIndex((track) => track.id === active.id)
      const nextIndex = index === -1 ? 0 : (index + direction + list.length) % list.length
      const nextTrack = list[nextIndex]
      if (nextTrack) playTrack(nextTrack, list)
    },
    [playTrack, queue, results, shuffle, upNext, isAndroid],
  )

  const seek = useCallback((value) => {
    if (isAndroid) {
      const time = Number(value)
      if (Number.isFinite(time)) api.nativeSeek(time).catch(() => {})
      return
    }
    const audio = audioRef.current
    if (!audio) return
    const time = Number(value)
    if (!Number.isFinite(time)) return
    try {
      audio.currentTime = time
    } catch {
      // не критично
    }
    setCurrentTime(time)
  }, [isAndroid])

  const runSearch = useCallback(
    async (raw) => {
      const text = String(raw === undefined ? query : raw).trim()
      if (!text) return

      setQuery(text)
      setLastQuery(text)
      setSearching(true)
      setView('search')
      setRecent((prev) => {
        const next = [text, ...prev.filter((item) => item.toLowerCase() !== text.toLowerCase())].slice(0, 6)
        localStorage.setItem(RECENT_KEY, JSON.stringify(next))
        return next
      })

      try {
        const result = await api.search(text)
        if (!result.ok) {
          setResults([])
          showToast(result.error || 'Не удалось выполнить поиск.')
          return
        }
        setResults(result.items)
        if (!result.items.length) showToast('Ничего не найдено. Попробуйте другой запрос.')
      } catch (error) {
        showToast('Не удалось выполнить поиск: ' + error.message)
      } finally {
        setSearching(false)
      }
    },
    [query, showToast],
  )

  const toggleFavorite = useCallback(
    async (track) => {
      try {
        const result = await api.toggleFavorite(track)
        setFavorites(result.favorites)
        showToast(result.added ? 'Добавлено в избранное' : 'Удалено из избранного')
      } catch {
        showToast('Не удалось обновить избранное.')
      }
    },
    [showToast],
  )

  const toggleQueue = useCallback(
    (track) => {
      const exists = upNext.some((item) => item.id === track.id)
      if (exists) {
        setUpNext((prev) => prev.filter((item) => item.id !== track.id))
        showToast('Убрано из очереди')
        return
      }
      setUpNext((prev) => [...prev, track])
      showToast(`Добавлено в очередь (${upNext.length + 1})`)
    },
    [upNext, showToast],
  )

  const playMix = useCallback(() => {
    if (!favorites.length) {
      showToast('Добавьте треки в избранное — и микс соберётся сам.')
      return
    }
    const shuffled = [...favorites].sort(() => Math.random() - 0.5)
    playTrack(shuffled[0], shuffled)
  }, [favorites, playTrack, showToast])

  const handleKeySaved = useCallback(async () => {
    setKeyGate(false)
    try {
      const keyStatus = await api.apiKeyStatus()
      setHasKey(Boolean(keyStatus.hasKey))
      showToast('Ключ сохранён. Можно искать музыку.')
    } catch {
      setHasKey(true)
    }
  }, [showToast])

  const handleClearCache = useCallback(async () => {
    if (!window.confirm('Удалить скачанные треки из кэша? При следующем запуске они загрузятся заново.')) {
      return
    }
    try {
      const stats = await api.clearCache()
      setCache(stats)
      showToast('Кэш очищен.')
    } catch {
      showToast('Не удалось очистить кэш.')
    }
  }, [showToast])

  const handleUpdateYtdlp = useCallback(async () => {
    setUpdating(true)
    try {
      const result = await api.updateYtDlp()
      if (result?.version) setYtDlpVersion(String(result.version))
      showToast(result.message || 'yt-dlp обновлён.')
    } catch {
      showToast('Не удалось обновить yt-dlp.')
    } finally {
      setUpdating(false)
    }
  }, [showToast])

  const handleSetCacheLimit = useCallback(async (limitBytes) => {
    if (!api.setCacheLimit) return
    try {
      const stats = await api.setCacheLimit(limitBytes)
      if (stats) setCache(stats)
      showToast('Лимит кэша обновлён.')
    } catch {
      showToast('Не удалось изменить лимит кэша.')
    }
  }, [showToast])

  const handleSyncNow = useCallback(async () => {
    if (!api.syncNow) return
    try {
      const result = await api.syncNow()
      if (result?.state) setSyncState((prev) => ({ ...prev, ...result.state }))
      if (Array.isArray(result?.favorites)) setFavorites(result.favorites)
      if (result?.ok) showToast('Синхронизация завершена.')
      else if (result?.error) showToast(result.error)
    } catch (error) {
      showToast('Ошибка синхронизации: ' + (error?.message || 'неизвестная ошибка'))
    }
  }, [showToast])

  const handleSaveSyncConfig = useCallback(async (config) => {
    if (!api.configureSync) return { ok: false, error: 'Синхронизация недоступна.' }
    try {
      const result = await api.configureSync(config)
      if (result?.state) setSyncState((prev) => ({ ...prev, ...result.state }))
      if (result?.ok) {
        showToast('Настройки синхронизации сохранены.')
        return result
      }
      showToast(result?.error || 'Не удалось сохранить настройки.')
      return result
    } catch (error) {
      const msg = error?.message || 'Не удалось сохранить настройки.'
      showToast(msg)
      return { ok: false, error: msg }
    }
  }, [showToast])

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.code !== 'Space') return
      const target = event.target
      const tag = target && target.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (target && target.isContentEditable)) return
      event.preventDefault()
      togglePlay()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [togglePlay])

  const visibleFavorites = useMemo(() => {
    const text = favFilter.trim().toLowerCase()
    if (!text) return favorites
    return favorites.filter((track) => `${track.title} ${track.channel}`.toLowerCase().includes(text))
  }, [favorites, favFilter])

  const favoriteIds = useMemo(() => new Set(favorites.map((track) => track.id)), [favorites])
  const queuedIds = useMemo(() => new Set(upNext.map((track) => track.id)), [upNext])
  const isCurrentFavorite = Boolean(current && favoriteIds.has(current.id))
  const ready = hasKey && !keyGate

  if (hasKey === null) {
    return (
      <div className="boot">
        <div className="boot-mark">
          <BrandIcon size={30} />
        </div>
        <span>Загружаю Mathters…</span>
      </div>
    )
  }

  return (
    <>
      <div className="app">
        <Sidebar
          view={view}
          onNavigate={setView}
          favoritesCount={favorites.length}
          hasKey={hasKey}
          cache={cache}
          onClearCache={handleClearCache}
          onUpdateYtdlp={handleUpdateYtdlp}
          updating={updating}
          ytDlpVersion={ytDlpVersion}
          onChangeKey={() => setKeyGate(true)}
          onSearch={runSearch}
          syncState={syncState}
          onSyncNow={handleSyncNow}
          onOpenSync={() => setSyncOpen(true)}
        />

        <main className="main">
          {ready && getPlatform() === 'android' && (
            <MobileCachePanel
              cache={cache}
              onClearCache={handleClearCache}
              onUpdateYtDlp={handleUpdateYtdlp}
              onSetCacheLimit={handleSetCacheLimit}
              updating={updating}
              ytDlpVersion={ytDlpVersion}
            />
          )}
          {ready && (
            <header className="topbar">
              <form
                className="global-search"
                onSubmit={(event) => {
                  event.preventDefault()
                  runSearch(query)
                }}
              >
                <SearchIcon size={18} />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Поиск песен, исполнителей, подборок…"
                  spellCheck={false}
                />
                {query.trim() && (
                  <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="Очистить">
                    ×
                  </button>
                )}
              </form>

              <div className="topbar-actions">
                <button type="button" className="icon-btn" onClick={() => setKeyGate(true)} title="Ключ YouTube API">
                  <KeyIcon size={18} />
                </button>
              </div>
            </header>
          )}

          {!ready ? (
            <ApiKeyGate onSaved={handleKeySaved} onCancel={hasKey ? () => setKeyGate(false) : null} />
          ) : view === 'home' ? (
            <HomeView
              favorites={favorites}
              current={current}
              playing={status === 'playing'}
              recent={recent}
              onPlay={handleSelect}
              onToggleFavorite={toggleFavorite}
              queuedIds={queuedIds}
              onToggleQueue={toggleQueue}
              onSearch={runSearch}
              onPlayMix={playMix}
              onOpenFavorites={() => setView('favorites')}
            />
          ) : view === 'favorites' ? (
            <section className="view">
              <div className="page-head">
                <h1>Избранное</h1>
                <span className="muted">
                  {favorites.length ? `${favorites.length} треков` : 'Пока ничего не сохранено'}
                </span>
                {getPlatform() === 'electron' && (
                  <button
                    type="button"
                    className="btn-import"
                    onClick={() => setImportOpen(true)}
                    title="Перенести Liked Songs из Spotify"
                  >
                    <ImportIcon size={16} />
                    Импорт из Spotify
                  </button>
                )}
              </div>

              {favorites.length > 4 && (
                <div className="filter">
                  <SearchIcon size={16} />
                  <input
                    value={favFilter}
                    onChange={(event) => setFavFilter(event.target.value)}
                    placeholder="Поиск по избранному"
                    spellCheck={false}
                  />
                  {favFilter && (
                    <button type="button" className="link-btn" onClick={() => setFavFilter('')}>
                      Сбросить
                    </button>
                  )}
                </div>
              )}

              <TrackList
                tracks={visibleFavorites}
                current={current}
                playing={status === 'playing'}
                favorites={favorites}
                onSelect={(track) => handleSelect(track, visibleFavorites)}
                onToggleFavorite={toggleFavorite}
                queuedIds={queuedIds}
                onToggleQueue={toggleQueue}
                empty={
                  favorites.length
                    ? {
                        title: 'Ничего не найдено',
                        text: 'В избранном нет треков с таким названием.',
                      }
                    : {
                        title: 'Пока пусто',
                        text: 'Нажмите на сердечко рядом с треком, чтобы сохранить его здесь.',
                      }
                }
              />
            </section>
          ) : (
            <section className="view">
              <div className="page-head">
                <h1>Поиск</h1>
                {lastQuery ? <span className="muted">«{lastQuery}»</span> : <span className="muted">Найдите любой трек на YouTube</span>}
              </div>

              {!lastQuery && (
                <div className="search-hint">
                  <p>Введите запрос в строке сверху — например, исполнителя, название песни или настроение.</p>
                </div>
              )}

              <TrackList
                tracks={results}
                loading={searching}
                current={current}
                playing={status === 'playing'}
                favorites={favorites}
                onSelect={(track) => handleSelect(track, results)}
                onToggleFavorite={toggleFavorite}
                queuedIds={queuedIds}
                onToggleQueue={toggleQueue}
                empty={
                  lastQuery
                    ? {
                        title: 'Ничего не нашлось',
                        text: 'Попробуйте изменить запрос или проверить раскладку клавиатуры.',
                      }
                    : {
                        title: 'Здесь появятся результаты',
                        text: 'Поиск идёт через официальный YouTube Data API v3.',
                      }
                }
              />
            </section>
          )}
        </main>

        {isAndroid && nativeError && status === 'error' && (
          <div className="player-error" role="alert">
            <span>{nativeError}</span>
            <button type="button" onClick={() => setNativeError('')} aria-label="Скрыть ошибку">
              ×
            </button>
          </div>
        )}

        <PlayerBar
          track={current}
          status={status}
          progress={downloadProgress}
          currentTime={currentTime}
          duration={duration}
          volume={volume}
          isFavorite={isCurrentFavorite}
          onToggleFavorite={toggleFavorite}
          onTogglePlay={togglePlay}
          onToggleShuffle={toggleShuffle}
          shuffle={shuffle}
          onToggleLoop={toggleLoop}
          loop={loop}
          onNext={() => step(1)}
          onPrev={() => step(-1)}
          onSeek={seek}
          onVolume={setVolume}
          isAndroid={isAndroid}
        />

        <BottomNav
          view={view}
          onNavigate={setView}
          favoritesCount={favorites.length}
          onOpenSync={() => setSyncOpen(true)}
          syncState={syncState}
        />
      </div>

      {!isAndroid && (
        <audio
          ref={audioRef}
          preload="metadata"
          loop={loop}
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onLoadedMetadata={(event) => {
            const value = event.currentTarget.duration
            if (Number.isFinite(value) && value > 0) setDuration(value)
          }}
          onPlay={() => setStatus('playing')}
          onPause={() => setStatus((prev) => (prev === 'playing' ? 'paused' : prev))}
          onEnded={() => step(1)}
          onError={() => {
            if (!currentRef.current) return
            setStatus('error')
            showToast('Не удалось воспроизвести файл. Попробуйте очистить кэш и включить трек снова.')
          }}
        />
      )}

      {importOpen && (
        <SpotifyImport
          onClose={() => setImportOpen(false)}
          onImported={(nextFavorites) => setFavorites(nextFavorites)}
        />
      )}

      {syncOpen && (
        <SyncSettings
          state={syncState}
          onClose={() => setSyncOpen(false)}
          onSave={handleSaveSyncConfig}
          onSyncNow={handleSyncNow}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  )
}
