/**
 * Locate the DeepSeek Harness CLI and describe a missing binary clearly.
 *
 * Scheduling from standalone ontos talks to `dsh --profile headless`. That
 * profile loads `@local/ontos` so the orchestrator can call `pm`. The
 * in-process DSH plugin path never calls this module.
 */

import { accessSync, constants, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

export const DSH_MISSING_MESSAGE = 'DSH binary is not available; set DSH_BIN to the dsh executable or install dsh on PATH'

function isExecutable(path) {
  if (typeof path !== 'string' || path.length === 0) return false
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve the DSH executable.
 * Order: `DSH_BIN`, `PATH` (`dsh`), `$DSH_INSTALL_DIR/bin/dsh`, `~/.local/bin/dsh`, then the npm npx cache.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string|undefined}
 */
export function resolveDshBinary(env = process.env) {
  const explicit = typeof env.DSH_BIN === 'string' ? env.DSH_BIN.trim() : ''
  if (explicit.length > 0) return isExecutable(explicit) ? explicit : undefined

  const pathValue = typeof env.PATH === 'string' ? env.PATH : ''
  for (const directory of pathValue.split(delimiter)) {
    if (directory.length === 0) continue
    const candidate = join(directory, 'dsh')
    if (isExecutable(candidate)) return candidate
  }

  const installDir = typeof env.DSH_INSTALL_DIR === 'string' ? env.DSH_INSTALL_DIR.trim() : ''
  if (installDir.length > 0) {
    const candidate = join(installDir, 'bin', 'dsh')
    if (isExecutable(candidate)) return candidate
  }

  const localBin = join(homedir(), '.local', 'bin', 'dsh')
  if (isExecutable(localBin)) return localBin

  const npxRoot = join(homedir(), '.npm', '_npx')
  try {
    for (const entry of readdirSync(npxRoot)) {
      const candidate = join(npxRoot, entry, 'node_modules', '.bin', 'dsh')
      if (isExecutable(candidate)) return candidate
    }
  } catch { /* no npx cache */ }
  return undefined
}

/** @param {NodeJS.ProcessEnv} [env] */
export function dshAvailability(env = process.env) {
  const binary = resolveDshBinary(env)
  if (binary === undefined) {
    return { available: false, binary: null, message: DSH_MISSING_MESSAGE }
  }
  return { available: true, binary, message: null }
}
