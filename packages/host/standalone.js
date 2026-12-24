#!/usr/bin/env node
/**
 * Standalone Ontos host: panel, read-only HTTP/SSE, `/pm-rpc`, loopback
 * Console, and the Matter verbs that do not need DeepSeek Harness.
 *
 *   node packages/host/standalone.js
 *   node packages/host/standalone.js --port 3091 --host 127.0.0.1
 */

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createBus } from './index.js'
import { createStandaloneContext } from './src/standalone-context.js'
import { createStandaloneWebServer, startStandaloneHttpServer } from './src/standalone-server.js'

function readFlag(argv, name, fallback) {
  const index = argv.indexOf(name)
  if (index === -1) return fallback
  const value = argv[index + 1]
  return value === undefined || value.startsWith('-') ? fallback : value
}

function parsePort(value, fallback) {
  if (value === undefined || value === '') return fallback
  const port = Number(value)
  return Number.isInteger(port) && port >= 0 ? port : fallback
}

/**
 * Start the standalone host.
 * @param {{ host?: string, port?: number, consolePort?: number, quiet?: boolean }} [options]
 */
export async function startStandalone(options = {}) {
  const host = options.host ?? '127.0.0.1'
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '::1'
  const webServer = createStandaloneWebServer()
  const ctx = createStandaloneContext({ webServer, cwd: options.cwd })
  const hub = createBus(ctx, {
    console: {
      serve: true,
      ...options.consolePort === undefined ? {} : { port: options.consolePort },
    },
  })
  const http = startStandaloneHttpServer({
    webServer,
    host,
    port: options.port ?? 3091,
    admitOwner: loopback,
  })
  const address = await http.ready
  const consoleEndpoint = await hub.console?.ready?.catch?.(() => undefined)

  const runtime = {
    hub,
    ctx,
    host: address.host,
    port: address.port,
    url: address.url,
    console: consoleEndpoint,
    async close() {
      try { hub.channel?.dispose?.() } catch { /* teardown only */ }
      try { hub.http?.dispose?.() } catch { /* teardown only */ }
      try { hub.console?.dispose?.() } catch { /* teardown only */ }
      try { hub.detachBridge?.() } catch { /* teardown only */ }
      try { ctx.dispose?.() } catch { /* teardown only */ }
      http.dispose()
    },
  }

  if (options.quiet !== true) {
    const lines = [
      `ontos standalone  ${runtime.url}/`,
      `panel             ${runtime.url}/`,
      `http              ${runtime.url}/pm/status`,
      `rpc               ${runtime.url}/pm-rpc`,
      consoleEndpoint?.url === undefined ? 'console           (not listening)' : `console           ${consoleEndpoint.url}`,
      ctx.scheduler?.available === true
        ? 'DSH scheduler     headless CLI (task start / hub schedule)'
        : 'DSH scheduler     unavailable (DSH binary missing; start/schedule fail clearly)',
    ]
    console.log(lines.join('\n'))
  }
  return runtime
}

function isDirectRun() {
  const entry = process.argv[1]
  if (typeof entry !== 'string' || entry.length === 0) return false
  return fileURLToPath(import.meta.url) === resolve(entry)
}

if (isDirectRun()) {
  const host = readFlag(process.argv, '--host', process.env.ONTOS_HOST ?? '127.0.0.1')
  const port = parsePort(readFlag(process.argv, '--port', process.env.ONTOS_PORT), 3091)
  const consolePort = parsePort(readFlag(process.argv, '--console-port', process.env.ONTOS_CONSOLE_PORT), undefined)
  const runtime = await startStandalone({ host, port, consolePort })
  const stop = async () => {
    await runtime.close()
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
