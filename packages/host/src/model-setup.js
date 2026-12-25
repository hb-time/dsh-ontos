/**
 * Ontos model setup for a fresh standalone install.
 * Writes the bundled DSH home. Never logs or returns secret values.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { bundlePaths } from './dsh-bundle.js'
import { dshModelConfig } from './dsh-model.js'

export const DEFAULT_PROVIDER = 'llm-relay'
export const DEFAULT_MODEL = 'M31F'
export const DEFAULT_BASE_URL = 'http://llm-relay.service'
export const DEFAULT_API_KEY_ENV = 'LLM_RELAY_API_KEY'
export const DEFAULT_DISPLAY_NAME = 'LLM Relay'

const TOKEN = /^[A-Za-z0-9._:-]+$/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

function readText(file) {
  try { return readFileSync(file, 'utf8') } catch { return '' }
}

function firstMatch(text, pattern) {
  const match = text.match(pattern)
  return match === null ? undefined : match[1]
}

function localDshHome(env = process.env, isolatedHome) {
  const explicit = typeof env.ONTOS_DSH_SOURCE_HOME === 'string' ? env.ONTOS_DSH_SOURCE_HOME.trim() : ''
  if (explicit.length > 0) return resolve(explicit)
  const fallback = join(homedir(), '.dsh')
  if (isolatedHome !== undefined && resolve(fallback) === resolve(isolatedHome)) return fallback
  return fallback
}

function dotenvValue(file, name) {
  const text = readText(file)
  if (text.length === 0) return undefined
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.length === 0 || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    if (line.slice(0, eq).trim() !== name) continue
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    return value.length > 0 ? value : undefined
  }
  return undefined
}

function assertToken(label, value) {
  if (typeof value !== 'string' || !TOKEN.test(value)) {
    throw new Error(`${label} is missing or invalid`)
  }
  return value
}

function assertEnvName(value) {
  if (typeof value !== 'string' || !ENV_NAME.test(value)) {
    throw new Error('apiKeyEnv is missing or invalid')
  }
  return value
}

function assertBaseURL(value) {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error('baseURL is missing')
  let parsed
  try { parsed = new URL(value.trim()) } catch { throw new Error('baseURL is invalid') }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('baseURL must be http or https')
  return parsed.toString().replace(/\/$/, '')
}

export function modelPatchYaml(input) {
  const provider = assertToken('provider', input.provider ?? DEFAULT_PROVIDER)
  const model = assertToken('model', input.model ?? DEFAULT_MODEL)
  const apiKeyEnv = assertEnvName(input.apiKeyEnv ?? DEFAULT_API_KEY_ENV)
  const baseURL = assertBaseURL(input.baseURL ?? DEFAULT_BASE_URL)
  const displayName = typeof input.displayName === 'string' && input.displayName.trim().length > 0
    ? input.displayName.trim().replace(/[\r\n]/g, ' ')
    : DEFAULT_DISPLAY_NAME
  return [
    '# Configured by Ontos model setup. Secrets stay in $DSH_HOME/.env.',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    `      ${provider}:`,
    `        displayName: ${displayName}`,
    `        apiKeyEnv: ${apiKeyEnv}`,
    '        api: openai-completions',
    `        baseURL: ${baseURL}`,
    '        models:',
    `          - id: ${model}`,
    '- id: agent-default-model',
    '  config:',
    `    provider: ${provider}`,
    `    model: ${model}`,
    '',
  ].join('\n')
}

function upsertEnv(file, name, value) {
  const existing = readText(file)
  const lines = existing.length === 0 ? [] : existing.split(/\r?\n/)
  let replaced = false
  const next = lines.map(line => {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#') || !trimmed.includes('=')) return line
    const key = trimmed.slice(0, trimmed.indexOf('=')).trim()
    if (key !== name) return line
    replaced = true
    return `${name}=${value}`
  })
  if (!replaced) {
    if (next.length > 0 && next.at(-1) !== '') next.push('')
    next.push(`${name}=${value}`)
  }
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 })
  writeFileSync(file, `${next.filter((line, index, all) => !(index === all.length - 1 && line === '')).join('\n')}\n`, { mode: 0o600 })
  chmodSync(file, 0o600)
}

function inspectPatch(text) {
  return {
    model: firstMatch(text, /(?:^|\n)\s*model:\s*([A-Za-z0-9._:-]+)/) ?? null,
    provider: firstMatch(text, /(?:^|\n)\s*provider:\s*([A-Za-z0-9._:-]+)/) ?? null,
    baseURL: firstMatch(text, /(?:^|\n)\s*baseURL:\s*(\S+)/) ?? null,
    apiKeyEnv: firstMatch(text, /(?:^|\n)\s*apiKeyEnv:\s*([A-Za-z_][A-Za-z0-9_]*)/) ?? null,
  }
}

/**
 * Public status for the bundled DSH model. Secret values are omitted.
 */
export function bundledModelStatus(home, env = process.env) {
  const paths = bundlePaths(home)
  const isolatedEnv = { ...env, DSH_HOME: paths.dshHome }
  const config = dshModelConfig(isolatedEnv)
  const patch = readText(join(paths.headlessDir, 'cordis.patch.yml'))
  const inspected = inspectPatch(patch)
  const sourceHome = localDshHome(env, paths.dshHome)
  const apiKeyEnv = inspected.apiKeyEnv ?? DEFAULT_API_KEY_ENV
  return {
    configured: config.configured === true,
    model: inspected.model ?? config.model,
    provider: inspected.provider ?? config.provider,
    baseURL: inspected.baseURL,
    apiKeyEnv,
    credentialPresent: config.configured === true,
    localKeyAvailable: dotenvValue(join(sourceHome, '.env'), apiKeyEnv) !== undefined
      || (typeof env[apiKeyEnv] === 'string' && env[apiKeyEnv].trim().length > 0),
    dshHome: paths.dshHome,
    message: config.message,
  }
}

function resolveApiKey(input, env, isolatedHome) {
  if (typeof input.apiKey === 'string' && input.apiKey.trim().length > 0) return input.apiKey.trim()
  const apiKeyEnv = input.apiKeyEnv ?? DEFAULT_API_KEY_ENV
  if (input.importLocalKey === true) {
    const sourceHome = localDshHome(env, isolatedHome)
    const fromFile = dotenvValue(join(sourceHome, '.env'), apiKeyEnv)
    if (fromFile !== undefined) return fromFile
    const fromEnv = env[apiKeyEnv]
    if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) return fromEnv.trim()
    throw new Error(`local DSH env does not contain ${apiKeyEnv}`)
  }
  throw new Error('API key is missing; enter it in Ontos setup or import it from the local DSH env')
}

/**
 * Write relay, model, and credential into the bundled DSH home.
 * @returns {ReturnType<typeof bundledModelStatus>}
 */
export function applyModelSetup(home, input = {}, env = process.env) {
  const paths = bundlePaths(home)
  mkdirSync(paths.headlessDir, { recursive: true, mode: 0o700 })
  mkdirSync(paths.profileDir, { recursive: true, mode: 0o700 })
  const patch = modelPatchYaml(input)
  writeFileSync(join(paths.headlessDir, 'cordis.patch.yml'), patch)
  writeFileSync(join(paths.profileDir, 'cordis.patch.yml'), patch)
  const apiKeyEnv = input.apiKeyEnv ?? DEFAULT_API_KEY_ENV
  const apiKey = resolveApiKey({ ...input, apiKeyEnv }, env, paths.dshHome)
  upsertEnv(join(paths.dshHome, '.env'), apiKeyEnv, apiKey)
  return bundledModelStatus(home, env)
}

export function setupPageHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>ontos model setup</title>
  <style>
    html, body { margin: 0; min-height: 100%; background: #08090A; color: #F4F5F6; }
    body { font: 15px/1.45 ui-sans-serif, system-ui, sans-serif; }
    main { max-width: 36rem; margin: 48px auto; padding: 0 20px; }
    h1 { font-size: 22px; margin: 0 0 8px; }
    p { color: #B7BDC6; }
    label { display: block; margin: 14px 0 6px; }
    input[type=text], input[type=password] { width: 100%; box-sizing: border-box; padding: 8px 10px; background: #14171B; color: #F4F5F6; border: 1px solid #2A3038; }
    button { margin-top: 18px; padding: 8px 14px; background: #F4F5F6; color: #08090A; border: 0; cursor: pointer; }
    #status { margin-top: 16px; white-space: pre-wrap; }
    .ok { color: #8FDB9A; }
    .err { color: #F0A8A8; }
  </style>
</head>
<body>
  <main>
    <h1>Ontos 模型配置</h1>
    <p>写入这套独立安装的自带 DSH，不改原来的 DSH home。</p>
    <form id="setup">
      <label for="baseURL">Relay</label>
      <input id="baseURL" name="baseURL" type="text" value="${DEFAULT_BASE_URL}">
      <label for="provider">Provider</label>
      <input id="provider" name="provider" type="text" value="${DEFAULT_PROVIDER}">
      <label for="model">Model</label>
      <input id="model" name="model" type="text" value="${DEFAULT_MODEL}">
      <label for="apiKey">API key</label>
      <input id="apiKey" name="apiKey" type="password" autocomplete="off" placeholder="留空则从本机 DSH env 导入">
      <label><input id="importLocalKey" name="importLocalKey" type="checkbox" checked> 从本机 DSH env 导入密钥</label>
      <button type="submit">保存到 Ontos</button>
    </form>
    <div id="status"></div>
  </main>
  <script>
    const status = document.getElementById('status')
    async function refresh() {
      const response = await fetch('/setup/status')
      const body = await response.json()
      status.className = body.configured ? 'ok' : ''
      status.textContent = body.configured
        ? ('已配置 ' + (body.provider || '') + '/' + (body.model || '') + ' @ ' + (body.baseURL || ''))
        : (body.message || '尚未配置模型')
    }
    document.getElementById('setup').addEventListener('submit', async (event) => {
      event.preventDefault()
      const apiKey = document.getElementById('apiKey').value
      const payload = {
        baseURL: document.getElementById('baseURL').value,
        provider: document.getElementById('provider').value,
        model: document.getElementById('model').value,
        importLocalKey: document.getElementById('importLocalKey').checked && apiKey.length === 0,
      }
      if (apiKey.length > 0) payload.apiKey = apiKey
      const response = await fetch('/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
      const body = await response.json()
      if (!response.ok || body.ok !== true) {
        status.className = 'err'
        status.textContent = body.message || '保存失败'
        return
      }
      document.getElementById('apiKey').value = ''
      status.className = 'ok'
      status.textContent = '已保存 ' + (body.provider || '') + '/' + (body.model || '') + ' @ ' + (body.baseURL || '') + '。请重启 Ontos，让自带 DSH 使用该模型。'
    })
    refresh().catch((error) => { status.className = 'err'; status.textContent = String(error) })
  </script>
</body>
</html>
`
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

function parseSetupBody(raw, contentType) {
  if (typeof raw !== 'string' || raw.trim().length === 0) return {}
  if (String(contentType ?? '').includes('application/json')) return JSON.parse(raw)
  const params = new URLSearchParams(raw)
  return {
    baseURL: params.get('baseURL') ?? undefined,
    provider: params.get('provider') ?? undefined,
    model: params.get('model') ?? undefined,
    apiKey: params.get('apiKey') ?? undefined,
    importLocalKey: params.get('importLocalKey') === 'on' || params.get('importLocalKey') === 'true',
  }
}

/** Mount `/setup` and `/setup/status` on the standalone web server. */
export function mountModelSetup(webServer, options = {}) {
  const home = options.home
  const env = options.env ?? process.env
  webServer.register({
    path: '/setup/status',
    handler(req, res) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' })
        return
      }
      const status = bundledModelStatus(home, env)
      sendJson(res, 200, { ok: true, ...status })
    },
  })
  webServer.register({
    path: '/setup',
    async handler(req, res) {
      if (req.method === 'GET' || req.method === 'HEAD') {
        const html = setupPageHtml()
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(req.method === 'HEAD' ? undefined : html)
        return
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' })
        return
      }
      try {
        const raw = await readBody(req)
        const input = parseSetupBody(raw, req.headers['content-type'])
        const status = applyModelSetup(home, input, env)
        sendJson(res, 200, {
          ok: true,
          configured: status.configured,
          model: status.model,
          provider: status.provider,
          baseURL: status.baseURL,
          restartRequired: true,
        })
      } catch (error) {
        sendJson(res, 400, { ok: false, code: 'INVALID_ARGUMENT', message: String(error?.message ?? error) })
      }
    },
  })
}

export function readSetupFlag(argv, name, fallback) {
  const index = argv.indexOf(name)
  if (index === -1) return fallback
  const value = argv[index + 1]
  return value === undefined || value.startsWith('-') ? fallback : value
}

/** CLI: `node packages/host/standalone.js setup-model ...` */
export function runSetupModelCli(argv = process.argv, env = process.env, home) {
  const importLocalKey = argv.includes('--import-local-key')
  const apiKeyFlag = readSetupFlag(argv, '--api-key', undefined)
  const status = applyModelSetup(home, {
    baseURL: readSetupFlag(argv, '--base-url', DEFAULT_BASE_URL),
    provider: readSetupFlag(argv, '--provider', DEFAULT_PROVIDER),
    model: readSetupFlag(argv, '--model', DEFAULT_MODEL),
    apiKeyEnv: readSetupFlag(argv, '--api-key-env', DEFAULT_API_KEY_ENV),
    apiKey: apiKeyFlag,
    importLocalKey: importLocalKey || apiKeyFlag === undefined,
  }, env)
  return status
}

export function setupSourceHomeExists(env = process.env) {
  return existsSync(join(localDshHome(env), '.env'))
}
