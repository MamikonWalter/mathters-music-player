const URL_KEY = 'mathters:apiUrl'
const TOKEN_KEY = 'mathters:apiToken'

const ENV_URL = String(import.meta.env.VITE_MATTERS_API_URL || '')
const ENV_TOKEN = String(import.meta.env.VITE_MATTERS_API_TOKEN || '')

function read(key) {
  try {
    return window.localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}

function write(key, value) {
  try {
    if (value) window.localStorage.setItem(key, value)
    else window.localStorage.removeItem(key)
  } catch {
    // Приватный режим может запрещать localStorage — тогда работает значение из .env.
  }
}

export function getApiUrl() {
  return (read(URL_KEY) || ENV_URL).trim().replace(/\/$/, '')
}

export function getApiToken() {
  return (read(TOKEN_KEY) || ENV_TOKEN).trim()
}

export function saveApiSettings(url, token) {
  const cleanUrl = String(url || '').trim().replace(/\/$/, '')
  const cleanToken = String(token || '').trim()
  write(URL_KEY, cleanUrl)
  write(TOKEN_KEY, cleanToken)
  return { url: getApiUrl(), token: getApiToken() }
}
