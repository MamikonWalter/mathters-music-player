import { useEffect, useMemo, useState } from 'react'
import { ImportIcon } from './Icons.jsx'

const EXPORTIFY_URL = 'https://exportify.net/'
const SPOTIFY_PRIVACY_URL = 'https://www.spotify.com/account/privacy/'

const EMPTY_PROGRESS = {
  done: 0,
  total: 0,
  added: 0,
  skipped: 0,
  failed: 0,
  current: '',
}

export default function SpotifyImport({ onClose, onImported }) {
  const [phase, setPhase] = useState('choose')
  const [fileName, setFileName] = useState('')
  const [tracks, setTracks] = useState([])
  const [progress, setProgress] = useState(EMPTY_PROGRESS)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [cancelling, setCancelling] = useState(false)

  useEffect(() => {
    const unsubscribe = window.api.onSpotifyProgress((payload) => {
      setProgress((previous) => ({ ...previous, ...payload }))
    })
    return unsubscribe
  }, [])

  const total = tracks.length
  const percent = useMemo(() => {
    if (!progress.total) return 0
    return Math.min(100, Math.round((progress.done / progress.total) * 100))
  }, [progress.done, progress.total])

  async function chooseFile() {
    setChoosing(true)
    setError('')
    try {
      const picked = await window.api.pickSpotifyFile()
      if (!picked.ok) {
        if (!picked.cancelled) setError(picked.error || 'Не удалось прочитать файл.')
        return
      }
      setTracks(picked.tracks)
      setFileName(picked.fileName)
      setPhase('ready')
    } catch (err) {
      setError('Не удалось открыть файл: ' + err.message)
    } finally {
      setChoosing(false)
    }
  }

  async function startImport() {
    setError('')
    setCancelling(false)
    setProgress({ ...EMPTY_PROGRESS, total })
    setPhase('importing')

    try {
      const imported = await window.api.importSpotifyTracks(tracks)
      setResult(imported)
      if (Array.isArray(imported.favorites)) onImported(imported.favorites)
      if (!imported.ok) {
        setError(imported.error || 'Импорт не завершён.')
        setPhase('error')
      } else {
        setPhase('done')
      }
    } catch (err) {
      setError('Импорт не завершён: ' + err.message)
      setPhase('error')
    }
  }

  async function cancelImport() {
    setCancelling(true)
    try {
      await window.api.cancelSpotifyImport()
    } catch {
      setCancelling(false)
    }
  }

  function backToChoose() {
    setTracks([])
    setFileName('')
    setProgress(EMPTY_PROGRESS)
    setResult(null)
    setError('')
    setPhase('choose')
  }

  const importing = phase === 'importing'

  return (
    <div className="import-overlay" role="presentation">
      <div
        className="import-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="spotify-import-title"
      >
        <div className="import-head">
          <span className="import-icon">
            <ImportIcon size={22} />
          </span>
          <div>
            <h2 id="spotify-import-title">Импорт из Spotify</h2>
            <p>Liked Songs → Избранное Mathters</p>
          </div>
          <button
            type="button"
            className="import-close"
            onClick={onClose}
            disabled={importing}
            aria-label="Закрыть"
          >
            ×
          </button>
        </div>

        {phase === 'choose' && (
          <>
            <p className="import-lead">
              Не нужно добавлять 798 песен вручную. Экспортируйте Liked Songs в один файл, а Mathters
              сам найдёт треки на YouTube и добавит их в избранное.
            </p>

            <div className="import-option">
              <div>
                <strong>Быстрый способ</strong>
                <p>Exportify → войти через Spotify → Export для Liked Songs → CSV.</p>
              </div>
              <button
                type="button"
                className="link-btn"
                onClick={() => window.api.openExternal(EXPORTIFY_URL)}
              >
                Открыть Exportify
              </button>
            </div>

            <div className="import-option">
              <div>
                <strong>Официальный экспорт Spotify</strong>
                <p>
                  Аккаунт → Конфиденциальность → «Скачать ваши данные». В архиве нужен{' '}
                  <code>YourLibrary.json</code>.
                </p>
              </div>
              <button
                type="button"
                className="link-btn"
                onClick={() => window.api.openExternal(SPOTIFY_PRIVACY_URL)}
              >
                Открыть настройки
              </button>
            </div>

            {error && <div className="gate-error">{error}</div>}

            <div className="import-actions">
              <button type="button" className="btn-primary" onClick={chooseFile} disabled={choosing}>
                <ImportIcon size={16} />
                {choosing ? 'Открываю…' : 'Выбрать CSV или JSON'}
              </button>
              <button type="button" className="link-btn" onClick={onClose}>
                Отмена
              </button>
            </div>
          </>
        )}

        {phase === 'ready' && (
          <>
            <div className="import-file">
              <span className="import-file-name" title={fileName}>
                {fileName}
              </span>
              <span className="muted">{total} треков</span>
            </div>

            <p className="import-lead">
              Mathters будет искать каждый трек через yt-dlp — это не тратит квоту YouTube API.
              Импорт 798 песен может занять 20–40 минут. Уже добавленные треки сохраняются, импорт
              можно прервать.
            </p>

            {error && <div className="gate-error">{error}</div>}

            <div className="import-actions">
              <button type="button" className="btn-primary" onClick={startImport}>
                Импортировать {total} треков
              </button>
              <button type="button" className="link-btn" onClick={backToChoose}>
                Выбрать другой файл
              </button>
            </div>
          </>
        )}

        {importing && (
          <>
            <div className="import-progress-head">
              <span>
                {progress.done} / {progress.total || total}
              </span>
              <span>{percent}%</span>
            </div>
            <div className="import-progress" aria-hidden="true">
              <span style={{ width: `${percent}%` }} />
            </div>
            <div className="import-current" title={progress.current}>
              {progress.current || 'Начинаю поиск…'}
            </div>
            <div className="import-stats">
              <span>Добавлено: {progress.added}</span>
              <span>Пропущено: {progress.skipped}</span>
              <span>Не найдено: {progress.failed}</span>
            </div>

            <div className="import-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={cancelImport}
                disabled={cancelling}
              >
                {cancelling ? 'Останавливаю…' : 'Остановить импорт'}
              </button>
              <span className="muted">Не закрывайте приложение до завершения.</span>
            </div>
          </>
        )}

        {(phase === 'done' || phase === 'error') && (
          <>
            <div className={phase === 'done' ? 'import-result ok' : 'import-result bad'}>
              <strong>{phase === 'done' && !result?.cancelled ? 'Импорт завершён' : 'Импорт остановлен'}</strong>
              <p>
                Добавлено {result?.added || 0}, пропущено {result?.skipped || 0}, не найдено{' '}
                {result?.failed || 0} из {result?.total || total}.
              </p>
              {result?.cancelled && <p>Уже добавленные треки сохранены в избранном.</p>}
            </div>

            {error && <div className="gate-error">{error}</div>}

            <div className="import-actions">
              <button type="button" className="btn-primary" onClick={onClose}>
                Готово
              </button>
              {phase === 'error' && (
                <button type="button" className="link-btn" onClick={backToChoose}>
                  Выбрать другой файл
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
