/**
 * Standalone app data lives outside the source tree.
 * Plugin activations keep using `$DSH_HOME/ontos`.
 */

import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)))

/** Default standalone state directory: `$ONTOS_HOME` or `~/.ontos`. */
export function defaultAppHome(env = process.env) {
  const explicit = typeof env.ONTOS_HOME === 'string' ? env.ONTOS_HOME.trim() : ''
  if (explicit.length > 0) return resolve(explicit)
  return join(homedir(), '.ontos')
}

/** Create the state directory with owner-only permissions. */
export function ensureAppHome(home = defaultAppHome()) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  return home
}

export function appStateFiles(home = defaultAppHome()) {
  return {
    home,
    registryFile: join(home, 'registry.json'),
    executionsFile: join(home, 'executions.jsonl'),
    pipelineStateFile: join(home, 'pipeline-state.json'),
    workspaceBoardStateFile: join(home, 'workspace-board-state.json'),
    worktreeRoot: join(home, 'worktrees'),
    tokenFile: join(home, 'console.token'),
    recordFile: join(home, 'console.json'),
    workspaceDir: join(home, 'workspace'),
  }
}

/** True when `cwd` is the ontos checkout itself, so a default launch should not use it as the board workspace. */
export function isOntosSourceTree(cwd = process.cwd()) {
  const root = resolve(cwd)
  return root === SOURCE_ROOT
    || existsSync(join(root, 'packages', 'host', 'standalone.js'))
      && existsSync(join(root, 'packages', 'host', 'package.json'))
}

/**
 * Board workspace for a standalone launch.
 * `--workspace` / `ONTOS_WORKSPACE` win. Starting from the source tree uses
 * `$ONTOS_HOME/workspace` so task worktrees stay outside the checkout.
 */
export function resolveAppWorkspace(options = {}, env = process.env) {
  const explicit = typeof options.workspace === 'string' ? options.workspace.trim() : ''
  if (explicit.length > 0) return resolve(explicit)
  const fromEnv = typeof env.ONTOS_WORKSPACE === 'string' ? env.ONTOS_WORKSPACE.trim() : ''
  if (fromEnv.length > 0) return resolve(fromEnv)
  const cwd = resolve(options.cwd ?? process.cwd())
  if (isOntosSourceTree(cwd)) {
    const fallback = appStateFiles(defaultAppHome(env)).workspaceDir
    mkdirSync(fallback, { recursive: true, mode: 0o700 })
    return fallback
  }
  return cwd
}

export function sourceRoot() {
  return SOURCE_ROOT
}

export function parentDir(file) {
  return dirname(file)
}
