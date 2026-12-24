/**
 * Console projection transport for the DSH host: loopback HTTP server, bearer
 * token and Web discovery route. The Console DSL itself (tokenizer, parser,
 * statement/script execution, rendering and help) lives in `@ontos/core` and is
 * re-exported here so existing imports keep working.
 */

import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  CORE_COMMANDS,
  ParseError,
  buildPlan,
  consoleHelp,
  executeScript,
  executeStatement,
  parseScript,
  renderResult,
  tokenize,
} from '@ontos/core/console.js'

const DEFAULT_BASE = '/pm-console'

// ── HTTP projection ────────────────────────────────────────────────────────

const CONSOLE_PORT_START = 3081
const CONSOLE_PORT_END = 3090
const MAX_BODY_BYTES = 262_144

function jsonResponse(body, status = 200) {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    body: JSON.stringify(body),
  }
}

/** Default token file under the DSH home; reused across activations. */
export function defaultConsoleTokenFile() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'ontos', 'console.token')
}

/** Default endpoint record written next to the token (url + process id). */
export function defaultConsoleRecordFile() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'ontos', 'console.json')
}

/**
 * Read the console token, creating it on first use. The file is written 0600 in
 * a 0700 directory and is reused by later activations of the same host home.
 */
export function loadConsoleToken(options = {}) {
  if (typeof options.token === 'string' && options.token.length > 0) return options.token
  const file = options.tokenFile ?? defaultConsoleTokenFile()
  try {
    const existing = readFileSync(file, 'utf8').trim()
    if (existing.length >= 16) return existing
  } catch { /* create below */ }
  const token = randomBytes(32).toString('hex')
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, `${token}\n`, { mode: 0o600 })
  } catch { /* a read-only home still lets the host serve with an ephemeral token */ }
  return token
}

/** Constant-time-ish bearer comparison: length gate, then byte-wise XOR. */
function tokenMatches(presented, expected) {
  if (typeof presented !== 'string' || presented.length === 0) return { ok: false, status: 401 }
  if (presented.length !== expected.length) return { ok: false, status: 403 }
  let diff = 0
  for (let index = 0; index < expected.length; index += 1) diff |= presented.charCodeAt(index) ^ expected.charCodeAt(index)
  return diff === 0 ? { ok: true } : { ok: false, status: 403 }
}

function bearerOf(request) {
  const header = request?.headers?.authorization ?? request?.headers?.get?.('authorization') ?? ''
  return header.startsWith('Bearer ') ? header.slice(7).trim() : ''
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('body too large'), { code: 'BODY_TOO_LARGE' })
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw.length === 0 ? {} : JSON.parse(raw)
}

function listenOnce(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = error => { server.removeListener('listening', onListening); reject(error) }
    const onListening = () => { server.removeListener('error', onError); resolve(server.address?.().port ?? port) }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
}

/**
 * The DSH Web server only answers GET/HEAD resources, so the console's write
 * endpoint runs on its own loopback HTTP server (`127.0.0.1`), bearer-token
 * authenticated, and records its URL for `pmctl` in `console.json`.
 */
export function startConsoleHttpServer(options = {}) {
  const token = options.token
  const host = options.host ?? '127.0.0.1'
  const execute = options.execute
  const actor = options.actor ?? 'human'
  const recordFile = options.recordFile ?? defaultConsoleRecordFile()
  const ports = options.port === 0
    ? [0]
    : Array.isArray(options.ports)
      ? options.ports
      : options.port === undefined
        ? Array.from({ length: CONSOLE_PORT_END - CONSOLE_PORT_START + 1 }, (_, index) => CONSOLE_PORT_START + index)
        : [options.port]

  const basePath = (options.base ?? DEFAULT_BASE).replace(/\/$/, '')

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? host}`)
    const reply = body => {
      const { status, headers } = jsonResponse(body)
      response.writeHead(status, headers)
      response.end(JSON.stringify(body))
    }
    if (url.pathname !== basePath && url.pathname !== `${basePath}/`) {
      reply({ ok: false, code: 'NOT_FOUND' })
      response.statusCode = 404
      return
    }
    const auth = tokenMatches(bearerOf(request), token)
    if (!auth.ok) {
      const body = { ok: false, code: auth.status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN', message: 'console token required' }
      response.writeHead(auth.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(JSON.stringify(body))
      return
    }
    const method = (request.method ?? 'GET').toUpperCase()
    if (method === 'GET') {
      reply({ ok: true, specification: 'pm:2.0', base: basePath, commands: consoleHelp(), actor, endpoint: endpointOf(server, host) })
      return
    }
    if (method !== 'POST') {
      response.writeHead(405, { allow: 'GET, POST', 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ ok: false, code: 'METHOD_NOT_ALLOWED' }))
      return
    }
    let payload
    try {
      payload = await readJsonBody(request)
    } catch (error) {
      const status = error?.code === 'BODY_TOO_LARGE' ? 413 : 400
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ ok: false, code: 'INVALID_ARGUMENT', message: String(error?.message ?? error) }))
      return
    }
    if (typeof payload?.script !== 'string' || payload.script.trim().length === 0) {
      response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ ok: false, code: 'INVALID_ARGUMENT', message: 'script is required' }))
      return
    }
    try {
      const outcome = await execute(payload.script, {
        actor: typeof payload.actor === 'string' ? payload.actor : actor,
        sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : undefined,
        dryRun: payload.dryRun === true,
        // The token was verified above: this caller is the local operator.
        humanVerified: true,
      })
      const status = outcome.ok ? 200 : 422
      const { headers } = jsonResponse({}, status)
      response.writeHead(status, headers)
      response.end(JSON.stringify(outcome))
    } catch (error) {
      response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ ok: false, code: 'INTERNAL', message: String(error?.message ?? error), text: String(error?.message ?? error) }))
    }
  })

  const ready = (async () => {
    let lastError
    for (const port of ports) {
      try {
        const actualPort = await listenOnce(server, host, port)
        const url = `http://${host}:${actualPort}${basePath}`
        try {
          mkdirSync(dirname(recordFile), { recursive: true, mode: 0o700 })
          writeFileSync(recordFile, `${JSON.stringify({ url, port: actualPort, pid: process.pid, startedAt: new Date().toISOString() })}\n`, { mode: 0o600 })
        } catch { /* recording is best effort */ }
        return { url, port: actualPort }
      } catch (error) {
        lastError = error
        if (error?.code !== 'EADDRINUSE') break
      }
    }
    throw lastError ?? new Error('cannot bind the console port')
  })()

  return {
    server,
    ready,
    dispose() {
      try { server.close() } catch { /* already closed */ }
      try { rmSync(recordFile, { force: true }) } catch { /* best effort */ }
    },
  }
}

function endpointOf(server, host) {
  const address = server.address?.()
  const port = typeof address === 'object' && address !== null ? address.port : undefined
  return port === undefined ? undefined : `http://${host}:${port}${DEFAULT_BASE}`
}

/**
 * Wire the console projection: loopback HTTP server (read + write) plus a
 * GET-only discovery route on the DSH Web server when one is composed.
 */
export function createConsole(ctx, hub, options = {}) {
  const token = options.token === null ? undefined : loadConsoleToken(options)
  const base = (options.base ?? DEFAULT_BASE).replace(/\/$/, '')
  const webServer = options.webServer ?? ctx.get?.('webServer')
  const mountedRoutes = []
  const disposers = []
  let projection

  // The loopback endpoint is opt-in: the real host composition passes
  // { serve: true }; unit-test contexts stay port-free. An explicit port always
  // starts one (used by the console suite).
  const wantsServer = typeof token === 'string' && token.length > 0
    && (options.port !== undefined
      || (options.serve === true && webServer !== undefined && webServer !== null))
  if (wantsServer) {
    projection = startConsoleHttpServer({
      token,
      host: options.host,
      port: options.port,
      ports: options.ports,
      recordFile: options.recordFile,
      actor: options.actor,
      execute: (script, exec = {}) => executeScript(hub, script, exec),
    })
  }

  const discoveryRoute = {
    kind: 'exact',
    path: base,
    resource: async () => {
      const endpoint = projection === undefined ? undefined : await projection.ready.catch(() => undefined)
      return new Response(JSON.stringify({
        ok: true,
        specification: 'pm:2.0',
        commands: consoleHelp(),
        endpoint: endpoint?.url,
        note: 'scripts are POSTed to the loopback endpoint with a Bearer token',
      }), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
    },
  }

  const webEnabled = typeof token === 'string' && token.length > 0 && options.discovery !== false
    && webServer !== undefined && webServer !== null && typeof webServer.register === 'function'
  if (webEnabled) {
    try {
      const dispose = webServer.register(discoveryRoute)
      if (typeof dispose === 'function') disposers.push(dispose)
      mountedRoutes.push(base)
    } catch (error) {
      if (!/duplicate/i.test(String(error?.message ?? error))) throw error
      for (const table of [webServer.exact, webServer.prefixes]) {
        try { table?.delete?.(discoveryRoute.path) } catch { /* private table */ }
      }
      const dispose = webServer.register(discoveryRoute)
      if (typeof dispose === 'function') disposers.push(dispose)
      mountedRoutes.push(base)
    }
  }

  return {
    mounted: projection !== undefined,
    base,
    token,
    tokenFile: options.tokenFile ?? defaultConsoleTokenFile(),
    routes: mountedRoutes,
    ready: projection === undefined ? Promise.resolve(undefined) : projection.ready,
    getEndpoint: () => projection === undefined ? undefined : projection.ready,
    execute: (script, exec = {}) => executeScript(hub, script, exec),
    dispose() {
      for (const dispose of disposers.reverse()) { try { dispose() } catch { /* ignore */ } }
      disposers.length = 0
      mountedRoutes.length = 0
      projection?.dispose()
    },
  }
}

export {
  CORE_COMMANDS,
  ParseError,
  buildPlan,
  consoleHelp,
  executeScript,
  executeStatement,
  parseScript,
  renderResult,
  tokenize,
}
