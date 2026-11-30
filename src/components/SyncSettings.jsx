import { useEffect, useState } from 'react'

function formatSyncTime(iso) {
  if (!iso) return 'ещё не было'
  try {
    return new Date(iso).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return 'неизвестно'
  }
}

export default function SyncSettings({ state, onClose, onSave, onSyncNow }) {
  const [owner, setOwner] = useState(state?.owner || '')
  const [repo, setRepo] = useState(state?.repo || '')
  const [token, setToken] = useState('')
  const [clearToken, setClearToken] = useState(false)
  const [saving, setSaving] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    setOwner(state?.owner || '')
    setRepo(state?.repo || '')
  }, [state?.owner, state?.repo])

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const handleSave = async (event) => {
    event.preventDefault()
    setSaving(true)
    setError('')
    const config = {
      owner: owner.trim(),
      repo: repo.trim(),
      token: clearToken ? '' : token.trim(),
    }
    try {
      const result = await onSave(config)
      if (result?.ok) {
        setToken('')
        setClearToken(false)
      } else {
        setError(result?.error || 'Не удалось сохранить настройки.')
      }
    } finally {
      setSaving(false)
    }
  }

  const handleSync = async () => {
    setSyncing(true)
    setError('')
    try {
      await onSyncNow()
    } finally {
      setSyncing(false)
    }
  }

  return (
    <div className="import-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="import-card" role="dialog" aria-modal="true" aria-label="Синхронизация GitHub">
        <div className="import-head">
          <div>
            <h2>Синхронизация избранного</h2>
            <p>Приватный GitHub-репозиторий, файл <code>favorites-sync.json</code></p>
          </div>
          <button type="button" className="import-close" onClick={onClose} aria-label="Закрыть">×</button>
        </div>

        <p className="import-lead">
          Токен хранится в защищённом хранилище Windows и не возвращается в интерфейс. Нужен fine-grained token с правом
          <b> Contents: Read and write</b> только на репозиторий синхронизации.
        </p>

        <form onSubmit={handleSave}>
          <label className="field">
            <span>Владелец (owner)</span>
            <input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="например, MamikonWalter" spellCheck={false} />
          </label>
          <label className="field">
            <span>Репозиторий</span>
            <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="mathters-sync" spellCheck={false} />
          </label>
          <label className="field">
            <span>GitHub token</span>
            <input
              type="password"
              value={token}
              onChange={(e) => { setToken(e.target.value); if (e.target.value) setClearToken(false) }}
              placeholder={state?.hasToken ? 'Токен сохранён — введите новый, чтобы заменить' : 'github_pat_...'}
              spellCheck={false}
              autoComplete="off"
            />
          </label>

          {state?.hasToken && (
            <label className="sync-check">
              <input type="checkbox" checked={clearToken} onChange={(e) => setClearToken(e.target.checked)} />
              <span>Удалить сохранённый токен</span>
            </label>
          )}

          {(error || state?.lastError) && <p className="gate-error">{error || state.lastError}</p>}

          <div className="import-stats" style={{ marginTop: 8 }}>
            <span>Последняя синхронизация: {formatSyncTime(state?.lastSyncAt)}</span>
            <span>Статус: {state?.syncing || syncing ? 'идёт синхронизация' : state?.configured ? 'настроено' : 'не настроено'}</span>
          </div>

          <div className="import-actions">
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? 'Сохранение…' : 'Сохранить'}
            </button>
            <button type="button" className="link-btn" onClick={handleSync} disabled={syncing || state?.syncing || saving}>
              {syncing || state?.syncing ? 'Синхронизация…' : 'Синхронизировать'}
            </button>
            <button type="button" className="link-btn" onClick={onClose}>Закрыть</button>
          </div>
        </form>
      </div>
    </div>
  )
}