import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import './styles.css'

function showFatalError(error) {
  const root = document.getElementById('root')
  if (!root) return
  const message = error && (error.stack || error.message || String(error))
    ? String(error.stack || error.message || error)
    : 'Неизвестная ошибка'
  root.innerHTML = ''
  const wrap = document.createElement('div')
  wrap.style.cssText = 'min-height:100vh;padding:24px;font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;background:#111;color:#f5f5f5;'
  const title = document.createElement('h1')
  title.textContent = 'Mathters не удалось запустить'
  title.style.cssText = 'margin:0 0 12px;font-size:20px;'
  const hint = document.createElement('p')
  hint.textContent = 'Произошла ошибка интерфейса. Снимите экран или лог и передайте разработчику.'
  hint.style.cssText = 'margin:0 0 16px;color:#bbb;'
  const pre = document.createElement('pre')
  pre.textContent = message.slice(0, 4000)
  pre.style.cssText = 'white-space:pre-wrap;word-break:break-word;background:#1b1b1b;padding:12px;border-radius:8px;border:1px solid #333;overflow:auto;'
  wrap.append(title, hint, pre)
  root.appendChild(wrap)
}

window.addEventListener('error', (event) => {
  if (event?.target && event.target !== window) return
  showFatalError(event?.error || event?.message || 'Ошибка скрипта')
})

window.addEventListener('unhandledrejection', (event) => {
  showFatalError(event?.reason || 'Необработанная ошибка Promise')
})

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  componentDidCatch(error) {
    console.error('Mathters UI error', error)
  }
  render() {
    if (this.state.error) {
      const message = String(this.state.error?.stack || this.state.error?.message || this.state.error)
      return (
        <div style={{ minHeight: '100vh', padding: 24, font: '14px/1.5 system-ui, -apple-system, Segoe UI, sans-serif', background: '#111', color: '#f5f5f5' }}>
          <h1 style={{ margin: '0 0 12px', fontSize: 20 }}>Mathters не удалось запустить</h1>
          <p style={{ margin: '0 0 16px', color: '#bbb' }}>Произошла ошибка интерфейса. Снимите экран или лог и передайте разработчику.</p>
          <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', background: '#1b1b1b', padding: 12, borderRadius: 8, border: '1px solid #333', overflow: 'auto' }}>{message.slice(0, 4000)}</pre>
        </div>
      )
    }
    return this.props.children
  }
}

try {
  createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  )
} catch (error) {
  showFatalError(error)
}
