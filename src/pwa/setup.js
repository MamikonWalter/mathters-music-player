import { webApi } from '../lib/webApi.js'

// Electron injects window.api from the preload script before any renderer code runs.
// In the browser there is no such bridge, so we install the web shim instead.
export const isWeb = typeof window !== 'undefined' && !window.api

let started = false

export function setupPwa() {
  if (started || !isWeb) return
  started = true

  window.api = webApi
  document.body.classList.add('pwa')

  // Ask the browser to keep the audio cache under pressure when storage is low.
  if (navigator.storage?.persist) {
    navigator.storage.persist().catch(() => {})
  }

  if ('serviceWorker' in navigator) {
    const register = () => {
      navigator.serviceWorker
        .register(new URL('sw.js', document.baseURI).href)
        .catch((error) => console.warn('[pwa] service worker:', error.message))
    }

    if (document.readyState === 'complete') register()
    else window.addEventListener('load', register, { once: true })
  }
}
