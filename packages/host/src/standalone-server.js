/**
 * Loopback HTTP host that presents the same `webServer.register` surface the
 * DSH plugin already mounts `/pm` and `/pm-rpc` on.
 *
 * Standalone has no Harness session cookie. The process binds loopback by
 * default and treats the local browser as the owner Peer, which is what the
 * existing panel expects from same-origin `fetch('/pm-rpc/...')`.
 */

import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const HOST_ROOT = fileURLToPath(new URL('..', import.meta.url))
const OWNER_PEER = { principal: { kind: 'owner' } }

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

function reactUmdPath(name) {
  const pkg = require.resolve(`${name}/package.json`)
  return join(dirname(pkg), 'umd', name === 'react' ? 'react.production.min.js' : 'react-dom.production.min.js')
}

function panelPage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>ontos</title>
  <link rel="icon" href="/icon.svg">
  <style>
    html, body, #root { margin: 0; min-height: 100%; background: #08090A; color: #F4F5F6; }
    body { font: 15px/1.45 ui-sans-serif, system-ui, sans-serif; }
    #boot-error { padding: 24px; max-width: 42rem; }
  </style>
</head>
<body>
  <div id="root"></div>
  <script src="/vendor/react.js"></script>
  <script src="/vendor/react-dom.js"></script>
  <script>
    window.__ModuleLoader__ = {
      load(definition) { window.__ONTOS_CLIENT__ = definition }
    }
  </script>
  <script src="/client.js"></script>
  <script src="/standalone-panel.js"></script>
</body>
</html>
`
}

async function sendFetchResponse(res, response) {
  const headers = {}
  response.headers.forEach((value, key) => { headers[key] = value })
  res.writeHead(response.status, headers)
  if (response.body === null) {
    res.end()
    return
  }
  res.end(Buffer.from(await response.arrayBuffer()))
}

function requestUrl(req, host) {
  return new URL(req.url ?? '/', `http://${req.headers.host ?? host}`)
}

/**
 * In-memory Web server used by `createBus` / `createHttpProjection` /
 * `mountControlChannel`. Routes are dispatched by the Node HTTP server.
 */
export function createStandaloneWebServer() {
  const exact = new Map()
  const prefixes = new Map()
  return {
    exact,
    prefixes,
    register(route) {
      if (route === null || typeof route !== 'object' || typeof route.path !== 'string') {
        throw new Error('route.path is required')
      }
      const table = route.kind === 'prefix' ? prefixes : exact
      if (table.has(route.path) || (route.kind === 'prefix' ? exact.has(route.path) : prefixes.has(route.path))) {
        throw new Error(`duplicate route ${route.path}`)
      }
      table.set(route.path, route)
      return () => { table.delete(route.path) }
    },
  }
}

async function serveFile(res, file, type) {
  const body = await readFile(file)
  res.writeHead(200, { 'content-type': type ?? STATIC_TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
  res.end(body)
}

/**
 * @param {{ webServer: ReturnType<typeof createStandaloneWebServer>, host?: string, port?: number, admitOwner?: boolean }} options
 */
export function startStandaloneHttpServer(options = {}) {
  const webServer = options.webServer
  const host = options.host ?? '127.0.0.1'
  const admitOwner = options.admitOwner !== false
  const server = createServer(async (req, res) => {
    try {
      const url = requestUrl(req, host)
      const pathname = decodeURIComponent(url.pathname)

      if (req.method === 'GET' || req.method === 'HEAD') {
        if (pathname === '/' || pathname === '/index.html') {
          const html = panelPage()
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
          res.end(req.method === 'HEAD' ? undefined : html)
          return
        }
        const staticFiles = {
          '/client.js': join(HOST_ROOT, 'client.js'),
          '/standalone-panel.js': join(HOST_ROOT, 'standalone-panel.js'),
          '/icon.svg': join(HOST_ROOT, 'icon.svg'),
          '/vendor/react.js': reactUmdPath('react'),
          '/vendor/react-dom.js': reactUmdPath('react-dom'),
        }
        if (staticFiles[pathname] !== undefined) {
          if (req.method === 'HEAD') {
            res.writeHead(200, { 'cache-control': 'no-store' })
            res.end()
            return
          }
          await serveFile(res, staticFiles[pathname])
          return
        }
      }

      const exact = webServer.exact.get(pathname)
      if (exact !== undefined) {
        if (typeof exact.handler === 'function') {
          exact.handler(req, res)
          return
        }
        if (typeof exact.resource === 'function') {
          const request = new Request(url, { method: req.method, headers: req.headers })
          await sendFetchResponse(res, await exact.resource(request))
          return
        }
      }

      for (const [prefix, route] of webServer.prefixes) {
        if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
          const peer = admitOwner ? OWNER_PEER : undefined
          await route.handler(req, res, peer)
          return
        }
      }

      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ ok: false, code: 'NOT_FOUND' }))
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      }
      res.end(JSON.stringify({ ok: false, code: 'INTERNAL', message: String(error?.message ?? error) }))
    }
  })

  const ready = new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 3091, host, () => {
      server.off('error', reject)
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : options.port
      resolve({ host, port, url: `http://${host}:${port}` })
    })
  })

  return {
    server,
    ready,
    dispose() {
      try { server.close() } catch { /* already closed */ }
    },
  }
}
