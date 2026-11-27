import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createBridge } from './core.mjs'
import { createEasyAccountsClient } from './easyaccounts.mjs'
import { createCloudflareRecognizer, createCloudflareHistoryRecognizer } from './recognition.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const store = process.env.BRIDGE_DATA_DIR || join(root, 'data')
await mkdir(store, { recursive: true })
const api = createEasyAccountsClient({ baseUrl: process.env.EASYACCOUNTS_BASE_URL || 'http://server:8081', username: process.env.TRIAL_USERNAME, password: process.env.TRIAL_PASSWORD })
const recognizer = createCloudflareRecognizer({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_API_TOKEN })
const historyRecognizer = createCloudflareHistoryRecognizer({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_API_TOKEN })
const backupStatus = async () => {
  try { return JSON.parse(await readFile(join(store,'backup-status.json'),'utf8')) } catch { return null }
}
const bridge = createBridge({ dbPath: join(store, 'drafts.sqlite'), token: process.env.MOBILE_TOKEN, api, recognizer, historyRecognizer,baseCurrency:process.env.BOOK_CURRENCY||'CNY',backupStatus })
const files = new Map([['/', ['index.html', 'text/html; charset=utf-8']], ['/home', ['home.html', 'text/html; charset=utf-8']], ['/home.js', ['home.js', 'text/javascript; charset=utf-8']], ['/currency-ui.mjs',['currency-ui.mjs','text/javascript; charset=utf-8']], ['/history', ['history.html', 'text/html; charset=utf-8']], ['/history.js', ['history.js', 'text/javascript; charset=utf-8']], ['/recognition-queue.mjs', ['recognition-queue.mjs', 'text/javascript; charset=utf-8']], ['/app.js', ['app.js', 'text/javascript; charset=utf-8']], ['/style.css', ['style.css', 'text/css; charset=utf-8']], ['/install.shortcut', ['EasyAccounts.shortcut', 'application/octet-stream']]])
files.set('/category-choices.mjs',['category-choices.mjs','text/javascript; charset=utf-8'])
files.set('/manifest.webmanifest',['manifest.webmanifest','application/manifest+json; charset=utf-8'])
for(const name of ['apple-touch-icon.png','icon-192.png','icon-512.png'])files.set('/'+name,[name,'image/png'])
const server = createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, `http://${incoming.headers.host}`)
    if (files.has(url.pathname) && incoming.method === 'GET') {
      const [name, type] = files.get(url.pathname)
      outgoing.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        ...(name.endsWith('.shortcut') ? { 'Content-Disposition': 'attachment; filename="EasyAccounts.shortcut"' } : {}),
        'Content-Security-Policy': "default-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" })
      outgoing.end(await readFile(join(root, 'public', name)))
      return
    }
    let size = 0
    const chunks = []
    for await (const chunk of incoming) {
      size += chunk.length
      if (size > 12 * 1024 * 1024) { outgoing.writeHead(413); outgoing.end('{"ok":false,"error":"截图过大"}'); return }
      chunks.push(chunk)
    }
    const proto = incoming.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'
    const request = new Request(`${proto}://${incoming.headers.host}${incoming.url}`, { method: incoming.method,
      headers: incoming.headers, ...(['GET', 'HEAD'].includes(incoming.method) ? {} : { body: Buffer.concat(chunks) }) })
    const response = await bridge.handle(request)
    const headers = Object.fromEntries(response.headers)
    outgoing.writeHead(response.status, { ...headers, 'X-Content-Type-Options': 'nosniff' })
    outgoing.end(Buffer.from(await response.arrayBuffer()))
  } catch {
    outgoing.writeHead(500, { 'Content-Type': 'application/json' })
    outgoing.end('{"ok":false,"error":"服务暂时不可用"}')
  }
})
server.listen(Number(process.env.PORT || 3000), '0.0.0.0', () => console.log('Shortcut bridge listening'))
process.on('SIGTERM', () => server.close(() => { bridge.close(); process.exit(0) }))
