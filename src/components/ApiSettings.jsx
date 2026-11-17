import { useState } from 'react'
import { SettingsIcon } from './Icons.jsx'
import { getApiToken, getApiUrl, saveApiSettings } from '../lib/apiSettings.js'

export default function ApiSettings({ onClose, onSaved }) {
  const [url, setUrl] = useState(getApiUrl())
  const [token, setToken] = useState(getApiToken())
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setStatus('')
    const previous = { url: getApiUrl(), token: getApiToken() }
    let applied = false
    try {
      const cleanUrl = String(url || '').trim().replace(/\/$/, '')
      if (!/^https?:\/\//i.test(cleanUrl)) {
        setStatus('Адрес должен начинаться с https:// или http://')
        return
      }
      saveApiSettings(cleanUrl, token)
      applied = true
      const result = await window.api.testConnection()
      if (!result.ok) {
        saveApiSettings(previous.url, previous.token)
        applied = false
        setStatus(`Не удалось подключиться: ${result.error}`)
        return
      }
      await window.api.clearCache?.()
      onSaved?.(cleanUrl)
      onClose()
    } catch (error) {
      if (applied) saveApiSettings(previous.url, previous.token)
      setStatus(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="import-overlay" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <form className="import-card" onSubmit={submit}>
        <div className="import-head">
          <div className="import-icon">
            <SettingsIcon size={21} />
          </div>
          <div>
            <h2>Подключение к API</h2>
            <p>Домашний сервер с yt-dlp и кэшем аудио</p>
          </div>
          <button type="button" className="import-close" onClick={onClose} aria-label="Закрыть">
            ×
          </button>
        </div>

        <p className="import-lead">
          После перезапуска быстрого туннеля Cloudflare адрес меняется. Скопируйте новый адрес из
          окна cloudflared и токен из консоли домашнего API — пересобирать приложение не нужно.
        </p>

        <label className="field">
          <span>Адрес API</span>
          <input
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://xxxx.trycloudflare.com"
            autoComplete="off"
            spellCheck="false"
          />
        </label>

        <label className="field">
          <span>Токен</span>
          <input
            type="text"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="Токен из консоли npm run api"
            autoComplete="off"
            spellCheck="false"
          />
        </label>

        {status && <div className="gate-error">{status}</div>}

        <div className="import-actions">
          <button type="submit" className="btn-primary wide" disabled={busy}>
            {busy ? 'Проверяю…' : 'Сохранить и проверить'}
          </button>
        </div>

        <p className="gate-hint">
          Настройки хранятся только в этом браузере. Без подключения к API поиск и воспроизведение
          в PWA работать не будут.
        </p>
      </form>
    </div>
  )
}
