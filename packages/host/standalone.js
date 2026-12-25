#!/usr/bin/env node
/**
 * Standalone Ontos application: panel and Console come up together.
 *
 *   pnpm start
 *   node packages/host/standalone.js
 *   node packages/host/standalone.js --port 3091 --console-port 3092
 */

import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createBus } from './index.js'
import { mountAgentRpc } from './src/agent-rpc.js'
import { appStateFiles, defaultAppHome, ensureAppHome, resolveAppWorkspace } from './src/app-home.js'
import { dshAvailability } from './src/dsh-cli.js'
import { attachBundledHarness, connectBundledHub, prepareBundledDsh, probeBundledPlugin, startBundledDsh } from './src/dsh-bundle.js'
import { dshModelConfig } from './src/dsh-model.js'
import { bundledModelStatus, mountModelSetup, runSetupModelCli } from './src/model-setup.js'
import { createStandaloneContext } from './src/standalone-context.js'
import { createStandaloneWebServer, startStandaloneHttpServer } from './src/standalone-server.js'

const DEFAULT_PANEL_PORT = 3091
const DEFAULT_CONSOLE_PORT = 3092
const RESERVED_PORTS = new Set([3080, 3081])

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

function portFree(host, port) {
  return new Promise(resolvePort => {
    const server = createServer()
    server.once('error', () => resolvePort(false))
    server.listen(port, host, () => {
      server.close(() => resolvePort(true))
    })
  })
}

async function pickPort(host, preferred, { explicit, avoid = [] } = {}) {
  if (preferred === 0) return 0
  const blocked = new Set([...RESERVED_PORTS, ...avoid])
  if (explicit === true) {
    if (blocked.has(preferred) && preferred !== 0) {
      throw new Error(`port ${preferred} is reserved or already chosen; pass a free --port / --console-port`)
    }
    return preferred
  }
  for (let port = preferred; port < preferred + 20; port += 1) {
    if (blocked.has(port)) continue
    if (await portFree(host, port)) return port
  }
  throw new Error(`no free port near ${preferred} on ${host}`)
}

/**
 * Start the standalone host.
 * @param {{ host?: string, port?: number, consolePort?: number, quiet?: boolean, cwd?: string, workspace?: string, home?: string }} [options]
 */
export async function startStandalone(options = {}) {
  const host = options.host ?? '127.0.0.1'
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '::1'
  const home = ensureAppHome(options.home ?? defaultAppHome())
  const files = appStateFiles(home)
  const workspace = resolveAppWorkspace({ cwd: options.cwd, workspace: options.workspace })
  const requestedPort = options.port ?? DEFAULT_PANEL_PORT
  const requestedConsole = options.consolePort ?? DEFAULT_CONSOLE_PORT
  const port = await pickPort(host, requestedPort, { explicit: options.portExplicit === true })
  const consolePort = requestedConsole === 0
    ? 0
    : await pickPort(host, requestedConsole, {
      explicit: options.consolePortExplicit === true,
      avoid: port === 0 ? [] : [port],
    })

  const webServer = createStandaloneWebServer()
  mountModelSetup(webServer, { home })
  const agentToken = randomBytes(24).toString('hex')
  let bridge
  if (options.bundled?.url !== undefined) {
    try {
      bridge = await connectBundledHub(options.bundled)
    } catch (error) {
      options.pluginLine = `plugin            bundled hub unavailable (${String(error?.message ?? error)})`
    }
  }
  const ctx = createStandaloneContext({ webServer, cwd: workspace, tools: bridge?.tools, pipelineHarness: true })
  const hub = createBus(ctx, {
    registryFile: files.registryFile,
    executionsFile: files.executionsFile,
    pipelineStateFile: files.pipelineStateFile,
    workspaceBoardStateFile: files.workspaceBoardStateFile,
    worktreeRoot: files.worktreeRoot,
    console: {
      serve: true,
      port: consolePort,
      tokenFile: files.tokenFile,
      recordFile: files.recordFile,
    },
  })
  if (bridge !== undefined) attachBundledHarness(hub, bridge)
  mountAgentRpc(webServer, hub, agentToken)
  const http = startStandaloneHttpServer({
    webServer,
    host,
    port,
    admitOwner: loopback,
  })
  const address = await http.ready
  // Scheduled headless sessions inherit this process environment and call the
  // panel hub. Set it only after listen, and never log the token.
  process.env.ONTOS_AGENT_RPC = address.url.replace(/\/$/, '')
  process.env.ONTOS_AGENT_TOKEN = agentToken
  const consoleEndpoint = await hub.console?.ready?.catch?.(() => undefined)
  const binary = dshAvailability()
  const model = dshModelConfig()

  const runtime = {
    hub,
    ctx,
    home,
    workspace,
    host: address.host,
    port: address.port,
    url: address.url,
    console: consoleEndpoint,
    bundled: options.bundled,
    dsh: {
      binary: binary.available === true,
      model: model.configured === true,
      message: binary.available !== true ? binary.message : model.message,
    },
    async close() {
      try { hub.channel?.dispose?.() } catch { /* teardown only */ }
      try { hub.http?.dispose?.() } catch { /* teardown only */ }
      try { hub.console?.dispose?.() } catch { /* teardown only */ }
      try { hub.detachBridge?.() } catch { /* teardown only */ }
      try { ctx.dispose?.() } catch { /* teardown only */ }
      try { await options.bundled?.stop?.() } catch { /* teardown only */ }
      http.dispose()
    },
  }

  if (options.quiet !== true) {
    const scheduleLine = binary.available !== true
      ? `DSH scheduler     unavailable (${binary.message})`
      : model.configured !== true
        ? `DSH scheduler     unavailable (${model.message})`
        : `DSH scheduler     headless CLI ${model.provider ?? ''} ${model.model ?? ''}`.replace(/\s+/g, ' ').trim()
    const setupStatus = bundledModelStatus(home)
    const lines = [
      `ontos             ${runtime.url}/`,
      `panel             ${runtime.url}/`,
      `setup             ${runtime.url}/setup`,
      `http              ${runtime.url}/pm/status`,
      `rpc               ${runtime.url}/pm-rpc`,
      consoleEndpoint?.url === undefined ? 'console           (not listening)' : `console           ${consoleEndpoint.url}`,
      `data              ${home}`,
      `workspace         ${workspace}`,
      scheduleLine,
      setupStatus.configured === true
        ? `model             ${setupStatus.provider ?? ''} ${setupStatus.model ?? ''} ${setupStatus.baseURL ?? ''}`.replace(/\s+/g, ' ').trim()
        : 'model             missing; open /setup',
      options.bundled?.url === undefined
        ? 'bundled DSH      (not started)'
        : `bundled DSH      ${options.bundled.url} profile ${options.bundled.profile ?? 'ontos'}`,
      options.bundled?.dshHome === undefined ? undefined : `dsh home          ${options.bundled.dshHome}`,
      options.pluginLine ?? 'plugin            ontos plugin status unknown',
      'stop              Ctrl-C',
    ]
    console.log(lines.filter(line => typeof line === 'string').join('\n'))
  }
  return runtime
}

function isDirectRun() {
  const entry = process.argv[1]
  if (typeof entry !== 'string' || entry.length === 0) return false
  return fileURLToPath(import.meta.url) === resolve(entry)
}

if (isDirectRun()) {
  if (process.argv.includes('setup-model') || process.argv.includes('--setup-model')) {
    try {
      const home = ensureAppHome(defaultAppHome())
      const status = runSetupModelCli(process.argv, process.env, home)
      console.log(`model setup       ${status.configured ? 'configured' : 'incomplete'}`)
      console.log(`provider          ${status.provider ?? ''}`)
      console.log(`model             ${status.model ?? ''}`)
      console.log(`baseURL           ${status.baseURL ?? ''}`)
      console.log(`dsh home          ${status.dshHome}`)
      if (status.configured !== true) process.exitCode = 1
    } catch (error) {
      console.error(`ontos model setup failed: ${String(error?.message ?? error)}`)
      process.exit(1)
    }
  } else {
    const host = readFlag(process.argv, '--host', process.env.ONTOS_HOST ?? '127.0.0.1')
    const portFlag = readFlag(process.argv, '--port', process.env.ONTOS_PORT)
    const consoleFlag = readFlag(process.argv, '--console-port', process.env.ONTOS_CONSOLE_PORT)
    const workspace = readFlag(process.argv, '--workspace', process.env.ONTOS_WORKSPACE)
    const port = parsePort(portFlag, DEFAULT_PANEL_PORT)
    const consolePort = parsePort(consoleFlag, DEFAULT_CONSOLE_PORT)
    try {
      let bundled
      let pluginLine = 'plugin            bundled DSH install skipped'
      if (process.env.ONTOS_BUNDLE_DSH !== '0') {
        const home = ensureAppHome(defaultAppHome())
        try {
          const prepared = await prepareBundledDsh({ home })
          process.env.DSH_BIN = prepared.binary
          process.env.DSH_HOME = prepared.dshHome
          bundled = await startBundledDsh({
            home,
            avoid: [port, consolePort].filter(value => Number.isInteger(value) && value > 0),
          })
          let probe = await probeBundledPlugin(bundled)
          for (let attempt = 0; attempt < 10 && probe.ok !== true; attempt += 1) {
            await new Promise(resolveWait => setTimeout(resolveWait, 300))
            probe = await probeBundledPlugin(bundled)
          }
          pluginLine = probe.ok
            ? `plugin            @local/ontos loaded (${probe.composed ? 'panel composed' : 'hub ready'})`
            : `plugin            ontos plugin did not answer /pm/status (${probe.status})`
          if (prepared.installed) console.error(`installed ${prepared.version} into ${prepared.paths.runtimeDir}`)
        } catch (error) {
          pluginLine = `plugin            bundled DSH unavailable (${String(error?.message ?? error)})`
          console.error(pluginLine)
        }
      }
      const runtime = await startStandalone({
        host,
        port,
        consolePort,
        workspace,
        portExplicit: portFlag !== undefined,
        consolePortExplicit: consoleFlag !== undefined,
        bundled,
        pluginLine,
      })
      const stop = async () => {
        await runtime.close()
        process.exit(0)
      }
      process.on('SIGINT', stop)
      process.on('SIGTERM', stop)
    } catch (error) {
      console.error(`ontos failed to start: ${String(error?.message ?? error)}`)
      process.exit(1)
    }
  }
}
