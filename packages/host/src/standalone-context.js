/**
 * Minimal Cordis-shaped context for the standalone host process.
 *
 * DeepSeek Harness services stay absent on purpose. Providers that need those
 * services already degrade to empty listings or `NOT_SUPPORTED`. The bundled
 * ontos skill is served locally because it does not need the Harness catalog.
 */

import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKILL_NAME = 'ontos'
const SKILL_DIRECTORY = resolve(fileURLToPath(new URL('../skills/ontos/', import.meta.url)))
const SKILL_BODY = resolve(fileURLToPath(new URL('../skills/ontos/SKILL.md', import.meta.url)))
const SKILL_DESCRIPTION = 'Ontos（PM）v2.0 工程级规范。'

/** One local workspace so the board panel can open without the Harness registry. */
export function createLocalWorkspaceRegistry(options = {}) {
  const path = resolve(options.cwd ?? process.cwd())
  const workspace = {
    id: options.id ?? 'local',
    title: options.title ?? (basename(path) || 'local'),
    path,
    sessionIds: [],
  }
  return {
    list: () => [workspace],
    get: id => (String(id) === workspace.id ? workspace : undefined),
  }
}

/** Local skill catalog used when the Harness `skills` service is not mounted. */
export function createBundledSkills() {
  const candidate = {
    name: SKILL_NAME,
    description: SKILL_DESCRIPTION,
    invocation: { modelInvocable: true, userInvocable: true },
    provider: 'ontos',
    source: 'bundled',
    resourceBase: { kind: 'directory', path: SKILL_DIRECTORY },
  }
  return {
    async list() { return [candidate] },
    async get(name) {
      if (name !== SKILL_NAME) return undefined
      return { ...candidate, content: await readFile(SKILL_BODY, 'utf8') }
    },
  }
}

/**
 * @param {{ webServer: object }} services
 */
export function createStandaloneContext(services = {}) {
  const skills = services.skills ?? createBundledSkills()
  const workspaceRegistry = services.workspaceRegistry ?? createLocalWorkspaceRegistry(services)
  const table = {
    webServer: services.webServer,
    skills,
    workspaceRegistry,
  }
  const disposers = []
  return {
    skills,
    get(name) { return table[name] },
    effect(fn) {
      const dispose = typeof fn === 'function' ? fn() : undefined
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    on() { return () => {} },
    emit() {},
    inject() {},
    dispose() {
      for (const dispose of disposers.splice(0).reverse()) {
        try { dispose() } catch { /* teardown only */ }
      }
    },
    logger: { warn() {}, info() {}, error() {} },
  }
}
