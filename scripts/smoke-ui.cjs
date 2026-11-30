const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const electronBin = require('electron')
const port = Number(process.env.SMOKE_CDP_PORT || 9229)
const isDev = process.argv.includes('--dev')
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mathters-smoke-'))

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

async function fetchJson(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  return res.json()
}

async function waitForPage(timeoutMs = 30000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await fetchJson(`http://127.0.0.1:${port}/json/list`)
      const page = list.find((x) => x && x.type === 'page' && /localhost|127\.0\.0\.1|file:\/\//i.test(String(x.url || '')))
        || list.find((x) => x && x.type === 'page')
      if (page && page.webSocketDebuggerUrl) return page
    } catch {}
    await sleep(500)
  }
  throw new Error('CDP page not found')
}

function cdpEvaluate(wsUrl, expression, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    const timer = setTimeout(() => { try { ws.terminate() } catch {}; reject(new Error('CDP timeout')) }, timeoutMs)
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))
    })
    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data))
        if (msg.id !== 1) return
        clearTimeout(timer)
        try { ws.terminate() } catch {}
        if (msg.error) reject(new Error(msg.error.message || 'CDP error'))
        else resolve(msg.result?.result?.value)
      } catch (e) { clearTimeout(timer); try { ws.terminate() } catch {}; reject(e) }
    })
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP websocket error')) })
  })
}

async function main() {
  const args = ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`]
  if (isDev) args.push('--dev')
  const child = spawn(electronBin, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' },
  })

  let exitCode = 0
  try {
    const page = await waitForPage()
    const start = Date.now()
    let ok = false
    let last = null
    while (Date.now() - start < 30000) {
      last = await cdpEvaluate(page.webSocketDebuggerUrl, `(() => {
        const root = document.getElementById('root');
        const text = (root?.innerText || '').replace(/\\s+/g, ' ').trim();
        return {
          title: document.title,
          hasRoot: !!root,
          text: text.slice(0, 500),
          hasFatal: !!root?.__mathtersFatal || /не удалось запустить|ошибка интерфейса|ReferenceError|TypeError/i.test(text),
          ready: text.includes('Mathters') || text.includes('Подключите YouTube API') || text.includes('Главная') || text.includes('Поиск'),
        };
      })()`)
      if (last && last.ready && !last.hasFatal) { ok = true; break }
      if (last && last.hasFatal) break
      await sleep(500)
    }
    if (!ok) {
      console.error('SMOKE FAILED', last)
      exitCode = 1
    } else {
      console.log('SMOKE OK', { title: last.title, text: last.text.slice(0, 120) })
    }
  } catch (error) {
    console.error('SMOKE FAILED', error && error.message ? error.message : error)
    exitCode = 1
  } finally {
    try { child.kill() } catch {}
    setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 2000).unref?.()
    try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch {}
  }

  process.exitCode = exitCode
}

main().catch((e) => { console.error(e); process.exitCode = 1 })