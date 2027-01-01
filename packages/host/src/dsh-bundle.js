/**
 * Install a pinned DeepSeek Harness into the Ontos app home, create an
 * isolated DSH home/profile, and load the built-in ontos plugin there.
 * The user's existing DSH home and web profile are left untouched.
 */

import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { defaultAppHome, ensureAppHome } from './app-home.js'

export const DSH_PACKAGE = '@deepseek-ai/dsh'
export const DSH_VERSION = '0.3.0-rc.4'
export const BUNDLED_PROFILE = 'ontos'
export const ONTOS_PLUGIN = '@local/ontos'

const HOST_PACKAGE = resolve(fileURLToPath(new URL('..', import.meta.url)))
const RESERVED_PORTS = new Set([3080, 3081, 3091, 3092, 3100])

export function bundlePaths(home = defaultAppHome()) {
  const root = resolve(home)
  return {
    home: root,
    runtimeDir: join(root, 'dsh-runtime'),
    binary: join(root, 'dsh-runtime', 'node_modules', '.bin', 'dsh'),
    packageJson: join(root, 'dsh-runtime', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    dshHome: join(root, 'dsh'),
    profileDir: join(root, 'dsh', 'profiles', BUNDLED_PROFILE),
    headlessDir: join(root, 'dsh', 'profiles', 'headless'),
  }
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined }
}

export function installedDshVersion(paths = bundlePaths()) {
  const manifest = readJson(paths.packageJson)
  return typeof manifest?.version === 'string' ? manifest.version : undefined
}

export function bundledDshReady(paths = bundlePaths()) {
  return existsSync(paths.binary) && installedDshVersion(paths) === DSH_VERSION
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    env: options.env ?? process.env,
    cwd: options.cwd,
    timeout: options.timeout ?? 180_000,
  })
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-8).join('\n')
    throw new Error(`${command} ${args.join(' ')} failed${detail ? `: ${detail}` : ''}`)
  }
  return result
}

/**
 * Install the pinned DSH into `$ONTOS_HOME/dsh-runtime` when it is missing.
 * @param {{ home?: string, install?: Function, env?: NodeJS.ProcessEnv }} [options]
 */
export function ensureDshInstalled(options = {}) {
  const home = ensureAppHome(options.home ?? defaultAppHome(options.env))
  const paths = bundlePaths(home)
  if (bundledDshReady(paths)) {
    return { installed: false, version: DSH_VERSION, binary: paths.binary, runtimeDir: paths.runtimeDir }
  }
  mkdirSync(paths.runtimeDir, { recursive: true, mode: 0o700 })
  const installer = options.install ?? defaultInstall
  installer({
    runtimeDir: paths.runtimeDir,
    packageName: DSH_PACKAGE,
    version: DSH_VERSION,
    env: options.env ?? process.env,
  })
  if (!bundledDshReady(paths)) {
    throw new Error(`DSH ${DSH_VERSION} did not install into ${paths.runtimeDir}`)
  }
  return { installed: true, version: DSH_VERSION, binary: paths.binary, runtimeDir: paths.runtimeDir }
}

function defaultInstall({ runtimeDir, packageName, version, env }) {
  const manifest = join(runtimeDir, 'package.json')
  if (!existsSync(manifest)) {
    writeFileSync(manifest, `${JSON.stringify({ name: 'ontos-dsh-runtime', private: true }, null, 2)}\n`)
  }
  run('npm', ['install', '--prefix', runtimeDir, '--no-fund', '--no-audit', `${packageName}@${version}`], {
    env: { ...env, npm_config_fund: 'false' },
    timeout: 300_000,
  })
}

function sourceDshHome(env = process.env, isolatedHome) {
  const explicit = typeof env.ONTOS_DSH_SOURCE_HOME === 'string' ? env.ONTOS_DSH_SOURCE_HOME.trim() : ''
  if (explicit.length > 0) return resolve(explicit)
  const current = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (current.length > 0 && resolve(current) !== resolve(isolatedHome)) return resolve(current)
  return join(homedir(), '.dsh')
}

function copyIfPresent(from, to, mode) {
  if (!existsSync(from)) return false
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 })
  copyFileSync(from, to)
  if (mode !== undefined) chmodSync(to, mode)
  return true
}

function profileHasPlugin(profileDir) {
  const manifest = readJson(join(profileDir, 'package.json'))
  const bundles = manifest?.dsh?.profile?.bundles
  return Array.isArray(bundles) && bundles.includes(ONTOS_PLUGIN) && existsSync(join(profileDir, 'node_modules', '@local', 'ontos'))
}

/**
 * Create the isolated DSH home, web-based ontos profile, headless profile,
 * model patch, and built-in plugin. Does not write the source DSH home.
 */
export function ensureBundledProfile(options = {}) {
  const home = ensureAppHome(options.home ?? defaultAppHome(options.env))
  const paths = bundlePaths(home)
  if (!existsSync(paths.binary)) throw new Error(`bundled DSH binary is missing at ${paths.binary}`)
  mkdirSync(paths.dshHome, { recursive: true, mode: 0o700 })
  const env = {
    ...(options.env ?? process.env),
    DSH_HOME: paths.dshHome,
    DSH_BIN: paths.binary,
  }
  // The bundled web Harness keeps its own ontos state; only the standalone
  // process and its headless CLI children share the app-home state.
  delete env.ONTOS_STATE_DIR
  const runner = options.runDsh ?? ((args) => run(paths.binary, args, { env, timeout: 120_000 }))

  if (!existsSync(join(paths.profileDir, 'package.json'))) {
    runner(['--profile', BUNDLED_PROFILE, '--from-default-profile', 'web', '--dump-config'])
  }
  runner(['--profile', 'headless', '--dump-config'])

  const sourceHome = sourceDshHome(options.env ?? process.env, paths.dshHome)
  const modelCopied = copyModelConfig(sourceHome, paths)
  const credentialCopied = copyIfPresent(join(sourceHome, '.env'), join(paths.dshHome, '.env'), 0o600)

  if (!profileHasPlugin(paths.profileDir)) {
    runner(['plugin', '--profile', BUNDLED_PROFILE, 'add', HOST_PACKAGE])
  }
  if (!profileHasPlugin(paths.profileDir)) {
    throw new Error(`ontos plugin did not load into profile ${BUNDLED_PROFILE}`)
  }
  return {
    dshHome: paths.dshHome,
    profile: BUNDLED_PROFILE,
    plugin: ONTOS_PLUGIN,
    modelCopied,
    credentialCopied,
    sourceHome,
  }
}

function copyModelConfig(sourceHome, paths) {
  const headlessPatch = join(sourceHome, 'profiles', 'headless', 'cordis.patch.yml')
  const settings = join(sourceHome, 'settings.yaml')
  let copied = false
  if (existsSync(headlessPatch)) {
    copied = copyIfPresent(headlessPatch, join(paths.headlessDir, 'cordis.patch.yml')) || copied
    copied = copyIfPresent(headlessPatch, join(paths.profileDir, 'cordis.patch.yml')) || copied
  }
  if (existsSync(settings)) {
    copied = copyIfPresent(settings, join(paths.dshHome, 'settings.yaml')) || copied
  }
  return copied
}

function portFree(host, port) {
  return new Promise(resolvePort => {
    const server = createServer()
    server.once('error', () => resolvePort(false))
    server.listen(port, host, () => server.close(() => resolvePort(true)))
  })
}

export async function pickBundledPort(host = '127.0.0.1', preferred = 3110, avoid = []) {
  const blocked = new Set([...RESERVED_PORTS, ...avoid])
  for (let port = preferred; port < preferred + 30; port += 1) {
    if (blocked.has(port)) continue
    if (await portFree(host, port)) return port
  }
  throw new Error(`no free port for bundled DSH near ${preferred}`)
}

function redact(text) {
  return String(text ?? '').replace(/([?&]token=)[^&\s]+/gi, '$1<redacted>')
}

/**
 * Start the bundled web profile. The launch token stays in memory and is
 * stripped from any returned log text.
 */
export async function startBundledDsh(options = {}) {
  const home = options.home ?? defaultAppHome()
  const paths = bundlePaths(home)
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? await pickBundledPort(host, 3110, options.avoid ?? [])
  const env = {
    ...(options.env ?? process.env),
    DSH_HOME: paths.dshHome,
    DSH_BIN: paths.binary,
  }
  delete env.ONTOS_STATE_DIR
  const child = spawn(paths.binary, [
    '--profile', BUNDLED_PROFILE,
    '--host', host,
    '--port', String(port),
    '--no-open',
  ], {
    env,
    cwd: options.cwd ?? paths.dshHome,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  const collect = chunk => { output += String(chunk ?? '') }
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)

  const started = Date.now()
  const timeoutMs = options.timeoutMs ?? 45_000
  let launchUrl
  let listening = false
  while (Date.now() - started < timeoutMs) {
    const match = output.match(/https?:\/\/[^\s]+token=[^\s]+/)
    if (match) launchUrl = match[0]
    if (!listening && await portFree(host, port) === false) listening = true
    if (listening && launchUrl !== undefined) break
    if (child.exitCode !== null) {
      throw new Error(`bundled DSH exited before listening: ${redact(output).slice(-500)}`)
    }
    await new Promise(resolveWait => setTimeout(resolveWait, 200))
  }
  if (!listening && await portFree(host, port) === false) listening = true
  if (!listening) {
    try { child.kill('SIGTERM') } catch { /* already gone */ }
    throw new Error(`bundled DSH did not listen on ${host}:${port}: ${redact(output).slice(-500)}`)
  }
  return {
    child,
    host,
    port,
    url: `http://${host}:${port}`,
    launchUrl,
    profile: BUNDLED_PROFILE,
    dshHome: paths.dshHome,
    log: () => redact(output),
    async stop() {
      if (child.exitCode !== null) return
      child.kill('SIGTERM')
      await new Promise(resolveStop => {
        const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } resolveStop() }, 4000)
        child.once('exit', () => { clearTimeout(timer); resolveStop() })
      })
    },
  }
}

export async function probeBundledPlugin(runtime, options = {}) {
  const headers = {}
  if (typeof runtime.launchUrl === 'string' && runtime.launchUrl.length > 0) {
    const login = await fetch(runtime.launchUrl, { redirect: 'manual' })
    const cookie = login.headers.getSetCookie?.() ?? []
    if (cookie.length > 0) headers.cookie = cookie.map(item => item.split(';')[0]).join('; ')
    else {
      const single = login.headers.get('set-cookie')
      if (single) headers.cookie = single.split(';')[0]
    }
  }
  const response = await fetch(`${runtime.url}/pm/status`, { headers })
  const text = await response.text()
  let body
  try { body = JSON.parse(text) } catch { body = undefined }
  return {
    status: response.status,
    ok: response.status === 200 && body?.ok === true,
    composed: body?.client?.composed === true,
    body,
    authenticated: headers.cookie !== undefined,
  }
}

export async function prepareBundledDsh(options = {}) {
  const installed = ensureDshInstalled(options)
  const profile = ensureBundledProfile(options)
  return { ...installed, ...profile, paths: bundlePaths(options.home ?? defaultAppHome(options.env)) }
}

const HARNESS_KINDS = new Set([
  'dsh/tool', 'dsh/agent', 'dsh/approval', 'dsh/fs', 'dsh/plugin', 'dsh/model',
  'dsh/event', 'dsh/permission', 'dsh/web', 'dsh/subagent', 'dsh/setting',
  'dsh/command', 'dsh/mcp', 'dsh/team', 'dsh/pipeline', 'dsh/stage', 'dsh/pipe',
  'dsh/artifact', 'dsh/goal', 'dsh/schedule', 'dsh/cwd',
])

function kindOfUri(uri) {
  const match = String(uri ?? '').match(/^pm:\/\/([^/]+)\/([^/]+)\//)
  return match === null ? undefined : `${match[1]}/${match[2]}`
}

function normalizeKind(kind) {
  if (typeof kind !== 'string' || kind.length === 0) return undefined
  return kind.includes('/') ? kind : `dsh/${kind}`
}

async function sessionCookie(runtime) {
  if (typeof runtime.launchUrl !== 'string' || runtime.launchUrl.length === 0) return undefined
  const login = await fetch(runtime.launchUrl, { redirect: 'manual' })
  const cookies = login.headers.getSetCookie?.() ?? []
  if (cookies.length > 0) return cookies.map(item => item.split(';')[0]).join('; ')
  const single = login.headers.get('set-cookie')
  return single ? single.split(';')[0] : undefined
}

/**
 * Authenticated client for the bundled ontos hub. Cookie stays in memory.
 */
export async function connectBundledHub(runtime) {
  const cookie = await sessionCookie(runtime)
  if (cookie === undefined) throw new Error('bundled DSH did not issue a session cookie')
  const headers = { 'content-type': 'application/json', cookie }
  async function verb(name, args = {}) {
    const response = await fetch(`${runtime.url}/pm-rpc/pm/verb`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ verb: name, args }),
    })
    const body = await response.json().catch(() => undefined)
    if (response.status !== 200 || body?.ok !== true) {
      return { ok: false, code: 'UNAVAILABLE', message: `bundled DSH rpc failed (${response.status})` }
    }
    return body.value ?? { ok: false, code: 'INTERNAL', message: 'bundled DSH rpc returned no value' }
  }
  const listed = await verb('list', { kind: 'dsh/tool', view: 'full', limit: 500 })
  const tools = new Map()
  for (const item of listed?.data?.items ?? []) {
    tools.set(item.id, {
      name: item.id,
      description: item.status?.description ?? item.label ?? item.id,
      parameters: item.status?.parameters ?? {},
    })
  }
  return {
    verb,
    tools: {
      getAll() { return [...tools.values()] },
      definitions() { return [...tools.values()] },
      get(id) { return tools.get(id) },
      async execute(request = {}) {
        const call = request.calls?.[0]
        const name = call?.name
        let args = {}
        try { args = JSON.parse(call?.arguments ?? '{}') } catch { args = {} }
        const outcome = await verb('invoke', { uri: `pm://dsh/tool/${name}`, action: 'invoke', args: { args } })
        if (outcome?.ok !== true) {
          return {
            results: [{
              result: {
                isError: true,
                error: { code: outcome?.code ?? 'INTERNAL', message: outcome?.message ?? 'bundled tool failed' },
                content: [{ type: 'text', text: outcome?.message ?? 'bundled tool failed' }],
              },
            }],
          }
        }
        const value = outcome.data ?? outcome.value ?? outcome
        return {
          results: [{
            result: {
              isError: false,
              value,
              content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value ?? null) }],
            },
          }],
        }
      },
    },
  }
}

/** Use the bundled profile for Harness kinds the standalone host cannot mount. */
export function attachBundledHarness(hub, bridge) {
  const localList = hub.list.bind(hub)
  const localGet = hub.get.bind(hub)
  const localDescribe = hub.describe.bind(hub)
  const localInvoke = hub.invoke.bind(hub)

  hub.list = async (opts = {}) => {
    const listed = await localList(opts)
    if (listed?.ok !== true) return listed
    const kind = normalizeKind(opts.kind)
    if (kind !== undefined) {
      if (!HARNESS_KINDS.has(kind) || (listed.data?.total ?? 0) > 0) return listed
      return bridge.verb('list', { ...opts, kind, view: opts.view ?? 'brief' })
    }
    const remote = await bridge.verb('list', { view: 'full', limit: 500 })
    if (remote?.ok !== true) return listed
    const seen = new Set((listed.data?.items ?? []).map(item => item.uri))
    const extra = (remote.data?.items ?? []).filter(item => HARNESS_KINDS.has(item.kind) && !seen.has(item.uri))
    if (extra.length === 0) return listed
    const items = [...(listed.data?.items ?? []), ...extra]
    return { ...listed, data: { ...listed.data, items, total: (listed.data?.total ?? 0) + extra.length } }
  }

  hub.get = async (uri, opts = {}) => {
    const got = await localGet(uri, opts)
    if (got?.ok === true || !HARNESS_KINDS.has(kindOfUri(uri))) return got
    return bridge.verb('get', { uri, view: opts.view ?? 'full' })
  }

  hub.describe = async (uri) => {
    const described = await localDescribe(uri)
    if (described?.ok === true || !HARNESS_KINDS.has(kindOfUri(uri))) return described
    return bridge.verb('describe', { uri })
  }

  hub.invoke = async (uri, action, args, exec) => {
    const invoked = await localInvoke(uri, action, args, exec)
    if (invoked?.ok === true || !HARNESS_KINDS.has(kindOfUri(uri))) return invoked
    if (invoked?.code !== 'NOT_FOUND' && invoked?.code !== 'NOT_SUPPORTED') return invoked
    return bridge.verb('invoke', { uri, action, args })
  }
}
