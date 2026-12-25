/**
 * Minimal Cordis-shaped context for the standalone host process.
 *
 * In-process Harness services stay absent. When the DSH CLI is available the
 * context mounts a headless scheduler so task start and hub `schedule` can
 * launch, follow, and collect a DSH run. The bundled ontos skill is served
 * locally because it does not need the Harness catalog.
 */

import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { mountDshScheduler } from './dsh-scheduler.js'
import { mountStandaloneHarness } from './standalone-harness.js'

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
    async setTitle(title) {
      workspace.title = String(title)
    },
    async attachSession(sessionId) {
      const id = String(sessionId)
      if (!workspace.sessionIds.includes(id)) workspace.sessionIds.push(id)
    },
    async insertSessionBefore(sessionId) {
      await workspace.attachSession(sessionId)
    },
  }
  const archivedSessionIds = new Set()
  const pinnedSessionIds = new Set()
  return {
    list: () => [workspace],
    get: id => (String(id) === workspace.id ? workspace : undefined),
    archivedSessionIds,
    pinnedSessionIds,
    async pinSession(sessionId) { pinnedSessionIds.add(String(sessionId)) },
    async unpinSession(sessionId) { pinnedSessionIds.delete(String(sessionId)) },
    async archiveSession(sessionId) { archivedSessionIds.add(String(sessionId)) },
    async unarchiveSession(sessionId) { archivedSessionIds.delete(String(sessionId)) },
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
 * @param {{ webServer: object, dshScheduler?: object, sessionController?: object, pipelineHarness?: boolean }} services
 */
export function createStandaloneContext(services = {}) {
  const skills = services.skills ?? createBundledSkills()
  const workspaceRegistry = services.workspaceRegistry ?? createLocalWorkspaceRegistry(services)
  // A caller that already mounted an in-process session controller keeps it.
  // Otherwise standalone schedules DSH through the CLI when the binary exists.
  const scheduler = services.dshScheduler
    ?? (services.sessionController === undefined ? mountDshScheduler({ env: services.env }) : undefined)
  // The standalone panel runs task cards through the five-stage pipeline.
  // Tests that only exercise the one-shot CLI leave this off so a card start
  // still follows the headless scheduler path.
  const harness = services.pipelineHarness === true && scheduler !== undefined
    ? mountStandaloneHarness({
      scheduler,
      schedulerSessions: scheduler.services?.sessions,
      schedulerQuery: scheduler.services?.sessionQuery,
    })
    : undefined
  const table = {
    webServer: services.webServer,
    skills,
    workspaceRegistry,
    ...scheduler?.services ?? {},
    ...harness === undefined ? {} : {
      sessions: harness.sessions,
      sessionQuery: harness.sessionQuery,
      sessionController: harness.sessionController,
      agents: harness.agents,
      subagents: harness.subagents,
    },
    ...services.sessionController === undefined ? {} : { sessionController: services.sessionController },
    ...services.sessions === undefined ? {} : { sessions: services.sessions },
    ...services.jobs === undefined ? {} : { jobs: services.jobs },
    ...services.tools === undefined ? {} : { tools: services.tools },
  }
  const disposers = []
  if (typeof harness?.dispose === 'function') disposers.push(() => harness.dispose())
  if (typeof scheduler?.dispose === 'function') disposers.push(() => scheduler.dispose())
  return {
    skills,
    scheduler,
    tools: table.tools,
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
