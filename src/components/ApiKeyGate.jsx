import { api } from '../lib/api.js'
import { useState } from 'react'
import { KeyIcon } from './Icons.jsx'

const CONSOLE_URL = 'https://console.cloud.google.com/apis/library/youtube.googleapis.com'

export default function ApiKeyGate({ onSaved, onCancel }) {
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    const key = value.trim()
    if (key.length < 20) {
      setError('Ключ выглядит слишком коротким — скопируйте его целиком из Google Cloud.')
      return
    }

    setSaving(true)
    setError('')
    try {
      const result = await api.saveApiKey(key)
      if (!result.ok) {
        setError(result.error || 'Не удалось сохранить ключ.')
        return
      }
      setValue('')
      onSaved()
    } catch (err) {
      setError('Не удалось сохранить ключ: ' + err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="gate">
      <div className="gate-card">
        <div className="gate-icon">
          <KeyIcon size={26} />
        </div>
        <h1>Подключите YouTube API</h1>
        <p className="gate-lead">
          Mathters ищет музыку через официальный YouTube Data API v3. Ключ хранится только на этом
          компьютере и никуда не отправляется, кроме запросов к Google.
        </p>

        <ol className="steps">
          <li>
            Откройте{' '}
            <button type="button" className="link" onClick={() => api.openExternal(CONSOLE_URL)}>
              Google Cloud Console
            </button>{' '}
            и создайте проект.
          </li>
          <li>
            В разделе <b>Library</b> включите <b>YouTube Data API v3</b>.
          </li>
          <li>
            В <b>Credentials → Create credentials → API key</b> скопируйте ключ.
          </li>
        </ol>

        <form onSubmit={submit}>
          <label className="field">
            <span>API-ключ</span>
            <input
              type="password"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder="AIza…"
              spellCheck={false}
              autoFocus
            />
          </label>

          {error && <div className="gate-error">{error}</div>}

          <button type="submit" className="btn-primary wide" disabled={saving}>
            {saving ? 'Сохраняю…' : 'Сохранить и продолжить'}
          </button>
        </form>

        {onCancel && (
          <button type="button" className="link-btn center" onClick={onCancel}>
            Отмена
          </button>
        )}

        <p className="gate-hint">
          Бесплатной квоты хватает примерно на 100 поисков в день. Ключ можно заменить позже —
          нажмите на статус в левом нижнем углу.
        </p>
      </div>
    </div>
  )
}
