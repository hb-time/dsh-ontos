/**
 * Detect whether headless DSH has a model route and a credential name present.
 * Secret values are never returned or logged.
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const DSH_MODEL_MISSING_MESSAGE = 'DSH model config is missing; set a headless model in $DSH_HOME/profiles/headless and provide its API key through the launch environment or $DSH_HOME/.env'

function dshHome(env = process.env) {
  const explicit = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return explicit.length > 0 ? explicit : join(homedir(), '.dsh')
}

function readText(file) {
  try { return readFileSync(file, 'utf8') } catch { return '' }
}

function dotenvHas(file, name) {
  const text = readText(file)
  if (text.length === 0) return false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.length === 0 || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (key !== name) continue
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    return value.length > 0
  }
  return false
}

function credentialPresent(env, name) {
  if (typeof name !== 'string' || name.length === 0) return false
  const direct = env[name]
  if (typeof direct === 'string' && direct.trim().length > 0) return true
  const home = dshHome(env)
  return dotenvHas(join(home, '.env'), name)
}

function firstMatch(text, pattern) {
  const match = text.match(pattern)
  return match === null ? undefined : match[1]
}

function inspectProfile(text) {
  const model = firstMatch(text, /(?:^|\n)\s*model:\s*([A-Za-z0-9._:-]+)/)
    ?? firstMatch(text, /(?:^|\n)\s*-\s*id:\s*([A-Za-z0-9._:-]+)/)
  const apiKeyEnv = firstMatch(text, /(?:^|\n)\s*apiKeyEnv:\s*([A-Za-z_][A-Za-z0-9_]*)/)
  const provider = firstMatch(text, /(?:^|\n)\s*provider:\s*([A-Za-z0-9._:-]+)/)
  return { model, apiKeyEnv, provider }
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ configured: boolean, model: string|null, provider: string|null, credential: string|null, message: string|null }}
 */
export function dshModelConfig(env = process.env) {
  if (env.ONTOS_MODEL_CHECK === '0') {
    return { configured: true, model: null, provider: null, credential: null, message: null }
  }
  const home = dshHome(env)
  const patch = join(home, 'profiles', 'headless', 'cordis.patch.yml')
  const settings = join(home, 'settings.yaml')
  const profileText = [readText(patch), readText(settings)].filter(Boolean).join('\n')
  const inspected = inspectProfile(profileText)
  const model = inspected.model
    ?? (typeof env.DSH_MODEL === 'string' && env.DSH_MODEL.trim().length > 0 ? env.DSH_MODEL.trim() : undefined)
  const credentialName = inspected.apiKeyEnv
    ?? (existsSync(patch) ? undefined : 'DEEPSEEK_API_KEY')
  const hasModel = typeof model === 'string' && model.length > 0
  const hasCredential = credentialName === undefined
    ? credentialPresent(env, 'DEEPSEEK_API_KEY') || credentialPresent(env, 'LLM_RELAY_API_KEY')
    : credentialPresent(env, credentialName)

  if (hasModel && hasCredential) {
    return {
      configured: true,
      model,
      provider: inspected.provider ?? null,
      credential: credentialName ?? null,
      message: null,
    }
  }
  if (!hasModel && !existsSync(patch) && credentialPresent(env, 'DEEPSEEK_API_KEY')) {
    // Shipped headless defaults to deepseek-official when a key is present.
    return {
      configured: true,
      model: 'deepseek-flash',
      provider: 'deepseek-official',
      credential: 'DEEPSEEK_API_KEY',
      message: null,
    }
  }
  const missing = []
  if (!hasModel) missing.push('headless model')
  if (!hasCredential) missing.push(credentialName === undefined ? 'model API key' : credentialName)
  return {
    configured: false,
    model: model ?? null,
    provider: inspected.provider ?? null,
    credential: credentialName ?? null,
    message: `${DSH_MODEL_MISSING_MESSAGE} (missing ${missing.join(' and ')})`,
  }
}
