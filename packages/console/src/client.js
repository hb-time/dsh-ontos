/** Thin client for the Ontos console endpoint (used by pmctl). */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Default console URL when the host record is missing. */
export const DEFAULT_URL = 'http://127.0.0.1:3081/pm-console'

/** Standalone app state, then the DSH plugin state directory. */
export function defaultOntosStateDir() {
  const explicit = typeof process.env.ONTOS_HOME === 'string' ? process.env.ONTOS_HOME.trim() : ''
  if (explicit.length > 0) return explicit
  const appHome = join(homedir(), '.ontos')
  if (existsSync(join(appHome, 'console.json')) || existsSync(join(appHome, 'console.token'))) return appHome
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'ontos')
}

/** Host record written by the console projection on activation. */
export function defaultRecordFile() {
  return join(defaultOntosStateDir(), 'console.json')
}

/** Resolve the console endpoint: explicit url, host record, then the default. */
export function resolveUrl(options = {}) {
  if (typeof options.url === 'string' && options.url.length > 0) return options.url
  try {
    const record = JSON.parse(readFileSync(options.recordFile ?? defaultRecordFile(), 'utf8'))
    if (typeof record?.url === 'string' && record.url.length > 0) return record.url
  } catch { /* fall through to the default */ }
  return DEFAULT_URL
}

/** Default token file written by the host on first activation. */
export function defaultTokenFile() {
  return join(defaultOntosStateDir(), 'console.token')
}

/** Resolve the bearer token from an explicit value, a file, or the DSH home. */
export function resolveToken(options = {}) {
  if (typeof options.token === 'string' && options.token.length > 0) return options.token
  const file = options.tokenFile ?? defaultTokenFile()
  try {
    const token = readFileSync(file, 'utf8').trim()
    if (token.length > 0) return token
  } catch { /* fall through to the error below */ }
  throw new Error(`no console token: pass --token or create ${file} (the host writes it on activation)`)
}

/** Send one script and return the parsed console envelope. */
export async function runScript(script, options = {}) {
  const url = resolveUrl(options)
  const token = resolveToken(options)
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      script,
      ...(options.actor === undefined ? {} : { actor: options.actor }),
      ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
      ...(options.dryRun === true ? { dryRun: true } : {}),
    }),
    signal: options.signal,
  })
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new Error(`console endpoint returned ${response.status} without JSON`)
  }
  return { status: response.status, ...payload }
}

/** Fetch the command list (GET /pm-console). */
export async function fetchCommands(options = {}) {
  const url = resolveUrl(options)
  const token = resolveToken(options)
  const response = await fetch(url, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
    signal: options.signal,
  })
  return response.json()
}
