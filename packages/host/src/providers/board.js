/**
 * Workspace-level parallel task board.
 *
 * Three PM kinds extend the single-session pipeline into a workspace-level
 * control plane:
 *
 *   - `dsh/workspace_board` — per-workspace WIP limit, workspace budget,
 *     autopilot, pause/emergency state, default task configuration and a
 *     summary row per board.
 *   - `dsh/task_card` — one manageable task card. A card owns a DAG node, its
 *     inherited configuration, an optional git worktree and the root pipeline
 *     session it launches.
 *   - `dsh/task_edge` — a directed dependency A → B carrying the handoff
 *     contract (deliverables / interface spec / verify criteria). Creating or
 *     updating an edge syncs the aggregate contract into A's VALIDATE stage.
 *
 * Existing top-level pipelines with no explicit card are projected as derived
 * read-only legacy cards in their workspace column so the old single-task
 * flow stays visible without being modified.
 */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { fail, makeUri, meta, ok } from '@ontos/core/core.js'
import { normalizeModelRouting, sessionUsageOf } from './pipeline.js'

const STAGES = ['ORCHESTRATE', 'EXECUTE', 'VALIDATE']
const TEMPLATES = ['coding', 'frontend', 'research']
const MODES = ['orchestrate', 'direct']
const COLUMNS = ['backlog', 'ready_queued', 'running', 'validating', 'human_review', 'archived']
const DEFAULT_WIP = 3
const MAX_WIP = 32
const MAX_TITLE = 300
const MAX_TEXT = 20000

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const clone = value => {
  try { return JSON.parse(JSON.stringify(value)) } catch { return value }
}
const textOf = (value, max = MAX_TEXT) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const stringsOf = (value, max = 32, maxLength = 500) => Array.isArray(value)
  ? [...new Set(value.map(item => textOf(item, maxLength)).filter(Boolean))].slice(0, max)
  : []
const intOf = (value, fallback) => Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback
const nowIso = () => new Date().toISOString()
const safeSegment = value => String(value ?? 'x').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 100) || 'x'
const validWorkspaceId = value => typeof value === 'string' && value !== '' && value !== 'null' && value !== 'undefined'
const zero = () => ({ costUsed: 0, freshTokensUsed: 0 })
const round6 = value => Math.round((Number(value) || 0) * 1e6) / 1e6

// Derived legacy cards used to print the whole pipeline goal as their title on
// the board. Keep the full goal in `status.goal`, but give the card a compact
// human title: a 《title》 mention when present, otherwise a cleaned first
// sentence capped at 22 characters.
const LEGACY_TITLE_MAX = 22
const legacyCardTitle = (goal, fallback) => {
  const raw = textOf(goal, 4000)
  if (raw === '') return fallback
  const book = raw.match(/《\s*([^》]{1,80}?)\s*》/)
  if (book !== null && book[1].trim() !== '') return textOf(book[1].replace(/\s+/g, ' '), LEGACY_TITLE_MAX + 4)
  const firstLine = raw.split(/\r?\n/).map(line => line.trim()).find(line => line !== '') ?? ''
  const sentence = firstLine.split(/[。！？!?]|(?<=\.)\s/)[0] ?? firstLine
  const cleaned = sentence
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s*/, '')
    .replace(/[`*_>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned === '') return fallback
  return cleaned.length > LEGACY_TITLE_MAX ? `${cleaned.slice(0, LEGACY_TITLE_MAX)}…` : cleaned
}

const DURATION_MS_MAX = 30 * 24 * 60 * 60 * 1000

const cleanTimeoutMs = value => {
  if (value === null || value === '') return 0
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) throw invalid('timeoutMs must be a non-negative number')
  if (number > DURATION_MS_MAX) throw invalid(`timeoutMs must be at most ${DURATION_MS_MAX} milliseconds`)
  return Math.trunc(number)
}

const parseDeadlineAt = value => {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw invalid('deadlineAt must be an ISO timestamp string or null')
  const raw = value.trim()
  if (raw === '') return null
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) throw invalid('deadlineAt must be a valid ISO timestamp')
  return new Date(ms).toISOString()
}

const normalizeTimePolicy = (input, base = {}) => {
  const out = {
    defaultTimeoutMs: cleanTimeoutMs(base.defaultTimeoutMs ?? 0),
    defaultDeadlineAt: parseDeadlineAt(base.defaultDeadlineAt ?? null),
    deadlineAt: parseDeadlineAt(base.deadlineAt ?? null),
    pauseOnTimeout: base.pauseOnTimeout !== false,
  }
  if (input === undefined || input === null) return out
  if (!isRecord(input)) throw invalid('timePolicy must be an object')
  if (input.defaultTimeoutMs !== undefined) out.defaultTimeoutMs = cleanTimeoutMs(input.defaultTimeoutMs)
  if (input.defaultDeadlineAt !== undefined) out.defaultDeadlineAt = parseDeadlineAt(input.defaultDeadlineAt)
  if (input.deadlineAt !== undefined) out.deadlineAt = parseDeadlineAt(input.deadlineAt)
  if (input.pauseOnTimeout !== undefined) {
    if (typeof input.pauseOnTimeout !== 'boolean') throw invalid('timePolicy.pauseOnTimeout must be a boolean')
    out.pauseOnTimeout = input.pauseOnTimeout
  }
  return out
}

const taskTimeOf = (task, nowMs = Date.now()) => {
  const timeoutMs = Number(task?.timeoutMs) > 0 ? Math.trunc(Number(task.timeoutMs)) : 0
  const rawDeadline = typeof task?.deadlineAt === 'string' && task.deadlineAt.trim() !== '' ? Date.parse(task.deadlineAt) : NaN
  const deadlineMs = Number.isFinite(rawDeadline) ? rawDeadline : null
  const deadlineAt = deadlineMs === null ? null : new Date(deadlineMs).toISOString()
  const startedMs = typeof task?.startedAt === 'string' && task.startedAt !== '' ? Date.parse(task.startedAt) : NaN
  const anchorMs = typeof task?.timeoutAnchorAt === 'string' && task.timeoutAnchorAt !== '' ? Date.parse(task.timeoutAnchorAt) : startedMs
  const timeoutDueMs = timeoutMs > 0 && Number.isFinite(anchorMs) ? anchorMs + timeoutMs : null
  const dueCandidates = [deadlineMs, timeoutDueMs].filter(value => value !== null)
  const dueMs = dueCandidates.length > 0 ? Math.min(...dueCandidates) : null
  const active = Boolean(task) && !task.mergedAt && !task.archivedAt
  const overdue = active && dueMs !== null && nowMs >= dueMs
  const timeoutDueAt = timeoutDueMs === null ? null : new Date(timeoutDueMs).toISOString()
  return {
    timeoutMs,
    deadlineAt,
    timeoutDueAt,
    dueMs,
    dueAt: dueMs === null ? null : new Date(dueMs).toISOString(),
    remainingMs: dueMs === null ? null : Math.max(0, dueMs - nowMs),
    overdueMs: overdue ? nowMs - dueMs : 0,
    overdue,
    timedOut: Boolean(task?.timedOutAt),
    timedOutAt: task?.timedOutAt ?? null,
    timedOutDueAt: task?.timedOutDueAt ?? null,
    timedOutKind: task?.timedOutKind ?? null,
    deadlineMissedAt: task?.deadlineMissedAt ?? null,
  }
}

const boardTimeOf = (board, nowMs = Date.now()) => {
  const deadlineAt = typeof board?.timePolicy?.deadlineAt === 'string' ? board.timePolicy.deadlineAt : null
  const deadlineMs = deadlineAt === null ? null : Date.parse(deadlineAt)
  return {
    deadlineAt,
    deadlineMs: Number.isFinite(deadlineMs) ? deadlineMs : null,
    passed: Number.isFinite(deadlineMs) && nowMs >= deadlineMs,
  }
}

const invalid = (message, details) => Object.assign(new Error(message), { boardCode: 'INVALID_ARGUMENT', ...(details === undefined ? {} : { details }) })
const conflicted = (message, details) => Object.assign(new Error(message), { boardCode: 'CONFLICT', ...(details === undefined ? {} : { details }) })
const rejected = (message, details) => Object.assign(new Error(message), { boardCode: 'PRECONDITION_FAILED', ...(details === undefined ? {} : { details }) })

function boardDefaults(spec = {}) {
  const out = {
    template: TEMPLATES.includes(spec.template) ? spec.template : 'coding',
    mode: MODES.includes(spec.mode) ? spec.mode : 'orchestrate',
    role: textOf(spec.role, 200) || undefined,
    requires: stringsOf(spec.requires, 16, 120),
    modelRoutes: spec.modelRoutes !== undefined ? normalizeModelRoutes(spec.modelRoutes) : {},
    budget: normalizeTaskBudget(spec.budget),
  }
  return out
}

function cleanBudgetPatch(input, base = {}) {
  const out = { ...base }
  for (const key of ['maxTurns', 'maxTokens', 'maxToolCalls']) {
    if (input[key] !== undefined) {
      const value = Number(input[key])
      if (!Number.isFinite(value) || value < 0) throw invalid(`${key} must be a non-negative number`)
      out[key] = Math.trunc(value)
    }
  }
  if (input.maxCost !== undefined) {
    const value = Number(input.maxCost)
    if (!Number.isFinite(value) || value < 0) throw invalid('maxCost must be a non-negative number')
    out.maxCost = value
  }
  if (input.onExceeded !== undefined) {
    if (input.onExceeded !== 'block' && input.onExceeded !== 'terminate') throw invalid('onExceeded must be "block" or "terminate"')
    out.onExceeded = input.onExceeded
  }
  return out
}

function normalizeTaskBudget(input) {
  if (input === undefined || input === null) return {}
  if (!isRecord(input)) throw invalid('budget must be an object')
  return cleanBudgetPatch(input, {})
}

function normalizeModelRoutes(input) {
  if (input === undefined || input === null) return {}
  if (!isRecord(input)) throw invalid('modelRoutes must be an object keyed by stage')
  const out = {}
  for (const [rawStage, rawRoute] of Object.entries(input)) {
    const stage = String(rawStage).toUpperCase()
    if (!STAGES.includes(stage)) throw invalid(`modelRoutes stage must be one of ${STAGES.join(', ')}`)
    if (rawRoute === null || rawRoute === undefined) continue
    if (!isRecord(rawRoute)) throw invalid(`modelRoutes.${stage} must be an object`)
    const provider = textOf(rawRoute.provider, 120)
    const model = textOf(rawRoute.model, 200)
    if (provider === '' || model === '') throw invalid(`modelRoutes.${stage} requires provider and model`)
    const route = { provider, model }
    const effort = textOf(rawRoute.reasoningEffort, 40)
    if (effort !== '') route.reasoningEffort = effort
    if (Array.isArray(rawRoute.fallback)) {
      route.fallback = rawRoute.fallback
        .filter(item => isRecord(item) && textOf(item.provider) !== '' && textOf(item.model) !== '')
        .map(item => ({ provider: textOf(item.provider), model: textOf(item.model) }))
    }
    out[stage] = route
  }
  return out
}

function normalizeWorkspaceBudget(input, base = {}) {
  if (!isRecord(input)) throw invalid('workspaceBudget must be an object')
  const out = { maxCost: Number(base.maxCost) || 0, maxFreshTokens: Number(base.maxFreshTokens) || 0 }
  for (const key of ['maxCost', 'maxFreshTokens']) {
    if (input[key] !== undefined) {
      const value = Number(input[key])
      if (!Number.isFinite(value) || value < 0) throw invalid(`workspaceBudget.${key} must be a non-negative number`)
      out[key] = value
    }
  }
  return out
}

function normalizeHandoffContract(input, existing = {}) {
  if (input === undefined || input === null) return { ...existing }
  if (!isRecord(input)) throw invalid('handoffContract must be an object')
  const out = {
    deliverables: input.deliverables !== undefined ? stringsOf(input.deliverables, 32, 300) : (existing.deliverables ?? []),
    verifyCriteria: input.verifyCriteria !== undefined ? stringsOf(input.verifyCriteria, 32, 500) : (existing.verifyCriteria ?? []),
  }
  if (input.interfaceSpec !== undefined) {
    if (input.interfaceSpec === null) delete out.interfaceSpec
    else out.interfaceSpec = textOf(input.interfaceSpec, 4000)
    if (out.interfaceSpec === '') delete out.interfaceSpec
  } else if (existing.interfaceSpec !== undefined) {
    out.interfaceSpec = existing.interfaceSpec
  }
  return out
}

function contractPatchOf(edges) {
  const deliverables = []
  const verifyCriteria = []
  const interfaces = []
  for (const edge of edges) {
    deliverables.push(...(edge.handoffContract?.deliverables ?? []))
    verifyCriteria.push(...(edge.handoffContract?.verifyCriteria ?? []))
    if (edge.handoffContract?.interfaceSpec) interfaces.push(edge.handoffContract.interfaceSpec)
  }
  const output = [...new Set(deliverables)].join('\n')
  const acceptance = [...new Set(verifyCriteria)].join('\n')
  const input = [...new Set(interfaces)].join('\n\n')
  const patch = {}
  if (input !== '') patch.input = input
  if (output !== '') patch.output = output
  if (acceptance !== '') patch.acceptance = acceptance
  return patch
}

/**
 * Topological schedule metrics for a task DAG (pure): Kahn's algorithm in
 * declaration order, longest-path levels, maximum parallelism and the critical
 * path (DAG longest path where each task's weight is its `estimate`, default
 * 1). Cycles never hang: unprocessed nodes are appended in declaration order.
 */
export function dagMetrics(tasks, edges) {
  const list = (Array.isArray(tasks) ? tasks : []).filter(isRecord)
  const idOf = task => String(task.taskId ?? '')
  const index = new Map()
  const entries = []
  for (const task of list) {
    const id = idOf(task)
    if (id === '' || index.has(id)) continue
    index.set(id, entries.length)
    const estimate = Number(task.estimate)
    entries.push({
      id,
      weight: Number.isFinite(estimate) && estimate > 0 ? estimate : 1,
      deps: [],
      out: [],
    })
  }
  for (const edge of Array.isArray(edges) ? edges : []) {
    if (!isRecord(edge)) continue
    const from = String(edge.fromTaskId ?? '')
    const to = String(edge.toTaskId ?? '')
    if (!index.has(from) || !index.has(to) || from === to) continue
    const fromEntry = entries[index.get(from)]
    const toEntry = entries[index.get(to)]
    if (fromEntry.out.includes(toEntry)) continue
    fromEntry.out.push(toEntry)
    toEntry.deps.push(fromEntry)
  }
  const byIndex = (a, b) => index.get(a.id) - index.get(b.id)
  const order = []
  const level = new Map()
  const dist = new Map()
  const parent = new Map()
  const ready = entries.filter(entry => entry.deps.length === 0).sort(byIndex)
  for (const entry of ready) {
    level.set(entry.id, 0)
    dist.set(entry.id, entry.weight)
    parent.set(entry.id, null)
  }
  while (ready.length > 0) {
    ready.sort(byIndex)
    const entry = ready.shift()
    if (order.includes(entry.id)) continue
    order.push(entry.id)
    for (const next of entry.out) {
      const candidate = (level.get(entry.id) ?? 0) + 1
      if ((level.get(next.id) ?? -1) < candidate) level.set(next.id, candidate)
      const nextDist = (dist.get(entry.id) ?? 0) + next.weight
      if ((dist.get(next.id) ?? -1) < nextDist) {
        dist.set(next.id, nextDist)
        parent.set(next.id, entry.id)
      }
      const remaining = next.deps.filter(dep => !order.includes(dep.id))
      if (remaining.length === 0 && !ready.includes(next) && !order.includes(next.id)) ready.push(next)
    }
  }
  // Cycle-safe fallback: append any unprocessed entries in declaration order.
  for (const entry of entries) {
    if (order.includes(entry.id)) continue
    order.push(entry.id)
    if (!level.has(entry.id)) level.set(entry.id, 0)
    if (!dist.has(entry.id)) { dist.set(entry.id, entry.weight); parent.set(entry.id, null) }
  }
  let maxParallelism = entries.length > 0 ? 1 : 0
  const counts = new Map()
  for (const entry of entries) {
    const lv = level.get(entry.id) ?? 0
    counts.set(lv, (counts.get(lv) ?? 0) + 1)
    if ((counts.get(lv) ?? 0) > maxParallelism) maxParallelism = counts.get(lv)
  }
  let endId = null
  let best = -1
  for (const entry of entries) {
    const value = dist.get(entry.id) ?? 0
    if (value > best) { best = value; endId = entry.id }
  }
  const path = []
  const seen = new Set()
  for (let cursor = endId; cursor !== null && cursor !== undefined && !seen.has(cursor); cursor = parent.get(cursor) ?? null) {
    seen.add(cursor)
    path.unshift(cursor)
  }
  return {
    order,
    levels: Object.fromEntries(entries.map(entry => [entry.id, level.get(entry.id) ?? 0])),
    maxParallelism,
    criticalPath: { taskIds: path, totalWeight: round6(path.length > 0 ? best : 0), length: path.length },
  }
}

/** Critical path only (convenience pure helper over `dagMetrics`). */
export function criticalPath(tasks, edges) {
  return dagMetrics(tasks, edges).criticalPath
}

/**
 * Resolve the meta-orchestrator model route from a normalized routing config:
 * explicit workspace override → `roles.ORCHESTRATE[0]` → highest
 * `grades.planning` model → null (inherit). Pure.
 */
export function orchestratorRoute(routing, override = null) {
  if (isRecord(override)) {
    const provider = textOf(override.provider, 120)
    const model = textOf(override.model, 200)
    if (provider !== '' && model !== '') {
      const effort = textOf(override.reasoningEffort, 40)
      return { provider, model, ...(effort === '' ? {} : { reasoningEffort: effort }), source: 'override' }
    }
  }
  const config = isRecord(routing) ? routing : {}
  const roleRoute = config.roles?.ORCHESTRATE?.[0]
  if (isRecord(roleRoute) && textOf(roleRoute.provider, 120) !== '' && textOf(roleRoute.model, 200) !== '') {
    const effort = textOf(roleRoute.reasoningEffort, 40)
    return { provider: textOf(roleRoute.provider, 120), model: textOf(roleRoute.model, 200), ...(effort === '' ? {} : { reasoningEffort: effort }), source: 'default' }
  }
  let best = null
  let bestScore = 0
  for (const key of Object.keys(config.models ?? {}).sort()) {
    const entry = config.models[key]
    if (!isRecord(entry)) continue
    const planning = Number(entry.grades?.planning)
    if (!Number.isFinite(planning) || planning <= 0) continue
    if (planning > bestScore) {
      bestScore = planning
      best = { provider: entry.provider, model: entry.model }
    }
  }
  if (best !== null && textOf(best.provider, 120) !== '' && textOf(best.model, 200) !== '') {
    return { provider: textOf(best.provider, 120), model: textOf(best.model, 200), source: 'default' }
  }
  return null
}

function cleanOrchestratorModel(input) {
  if (input === null || input === false) return null
  if (!isRecord(input)) throw invalid('metaOrchestratorModel must be an object or null')
  for (const key of Object.keys(input)) {
    if (!['provider', 'model', 'reasoningEffort'].includes(key)) throw invalid(`unknown metaOrchestratorModel field "${key}"`)
  }
  const provider = textOf(input.provider, 120)
  const model = textOf(input.model, 200)
  if (provider === '' || model === '') throw invalid('metaOrchestratorModel requires non-blank provider and model')
  const effort = textOf(input.reasoningEffort, 40)
  return { provider, model, ...(effort === '' ? {} : { reasoningEffort: effort }) }
}

const contractIsEmpty = contract => textOf(contract?.interfaceSpec, 4000) === ''
  && !(Array.isArray(contract?.deliverables) && contract.deliverables.length > 0)
  && !(Array.isArray(contract?.verifyCriteria) && contract.verifyCriteria.length > 0)

function emptyState() {
  return { version: 1, boards: {}, tasks: {}, edges: {}, updatedAt: nowIso() }
}

/** Read/write the board state file atomically; `stateFile: null` is memory-only. */
function openBoardState(stateFile) {
  let state = emptyState()
  if (typeof stateFile === 'string' && stateFile !== '') {
    try {
      if (existsSync(stateFile)) {
        const parsed = JSON.parse(readFileSync(stateFile, 'utf8'))
        const boards = {}
        for (const [key, value] of Object.entries(isRecord(parsed.boards) ? parsed.boards : {})) {
          if (validWorkspaceId(key) && isRecord(value)) boards[key] = value
        }
        const tasks = {}
        for (const [key, value] of Object.entries(isRecord(parsed.tasks) ? parsed.tasks : {})) {
          if (isRecord(value) && validWorkspaceId(value.workspaceId)) tasks[key] = value
        }
        const edges = {}
        for (const [key, value] of Object.entries(isRecord(parsed.edges) ? parsed.edges : {})) {
          if (isRecord(value) && validWorkspaceId(value.workspaceId)) edges[key] = value
        }
        state = {
          version: 1,
          boards,
          tasks,
          edges,
          updatedAt: parsed.updatedAt ?? nowIso(),
        }
      }
    } catch { state = emptyState() }
  }
  const write = () => {
    state.updatedAt = nowIso()
    if (typeof stateFile !== 'string' || stateFile === '') return { ok: true, memoryOnly: true }
    try {
      mkdirSync(dirname(stateFile), { recursive: true })
      const tmp = `${stateFile}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(state, null, 2))
      renameSync(tmp, stateFile)
      return { ok: true }
    } catch (error) {
      return { ok: false, message: String(error?.message ?? error) }
    }
  }
  return { state, write }
}

const execFileAsync = promisify(execFile)

// Awaitable git. Same argv, timeout, and maxBuffer as the previous sync helper,
// so worktree start/merge no longer block the event loop while callers wait.
async function git(cwd, args, { timeout = 30000 } = {}) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    })
    return { ok: true, stdout: String(stdout).trim(), stderr: '' }
  } catch (error) {
    const status = Number.isInteger(error?.status)
      ? error.status
      : Number.isInteger(error?.code) ? error.code : -1
    return {
      ok: false,
      status,
      stdout: String(error?.stdout ?? '').trim(),
      stderr: String(error?.stderr ?? '').trim() || String(error?.message ?? error),
    }
  }
}

export function createBoardProviders(ctx, options = {}) {
  const service = name => {
    try { return typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name] } catch { return undefined }
  }
  // DSH 0.3 registers the session controller after plugin bundles activate, so
  // services must be resolved at call time instead of captured at construction
  // (a stale undefined here silently breaks launch / request_plan / model policy).
  const registryOf = () => service('workspaceRegistry')
  const controllerOf = () => service('sessionController') ?? service('sessions')
  const schedulerOf = () => service('dshScheduler')
  const sessionsOf = () => service('sessions')
  const agentsOf = () => service('agents')
  const modelRouting = normalizeModelRouting(options.modelRouting)
  const control = options.control ?? options.pipelines?.control
  const store = openBoardState(options.stateFile === null ? undefined : options.stateFile)
  const state = store.state
  const persist = () => store.write()
  const worktreeRoot = options.worktreeRoot
    ?? (typeof options.stateFile === 'string' && options.stateFile !== ''
      ? join(dirname(options.stateFile), 'worktrees')
      : join(options.stateFile === null ? '/tmp' : (process.env.DSH_HOME ?? join(process.env.HOME ?? '/tmp', '.dsh')), 'ontos', 'worktrees'))
  // Orchestrator turn failures are logged on the session, not surfaced by the
  // controller prompt call: remember the last scanned sequence so the watchdog
  // converges a stuck plan without rescanning the whole log every tick.
  const orchestratorFailureCache = new Map()
  const autoReconcile = options.autoReconcile !== false
  const watchdogIntervalMs = Math.max(20, Number(options.watchdogIntervalMs) || 1000)
  // A planning turn proves it is alive by advancing the orchestrator session
  // sequence. Providers that hit a usage limit can stall without ever writing
  // a `turn/end` error event, which used to leave the plan spinning forever.
  const orchestratorStallMs = Math.max(1000, Number(options.orchestratorStallMs) || 180000)
  let watchdogHub = options.hub ?? null
  let watchdogTimer = null
  const runtime = {
    locks: new Map(),
    reconcileTimers: new Map(),
    disposing: false,
  }
  const timers = new Set()
  const later = fn => {
    if (runtime.disposing === true) return undefined
    const handle = setTimeout(() => { timers.delete(handle); try { fn() } catch { /* best effort */ } }, 30)
    if (typeof handle.unref === 'function') handle.unref()
    timers.add(handle)
    return handle
  }

  // ── workspace / registry ────────────────────────────────────────────────
  const workspaces = () => {
    try { const registry = registryOf(); return Array.isArray(registry?.list?.()) ? registry.list() : [] } catch { return [] }
  }
  const workspaceOf = id => workspaces().find(candidate => String(candidate.id) === String(id))
  const workspaceList = () => {
    const ids = workspaces().map(workspace => String(workspace.id)).filter(validWorkspaceId)
    for (const id of Object.keys(state.boards)) if (validWorkspaceId(id) && !ids.includes(id)) ids.push(id)
    return ids
  }

  // ── state accessors ─────────────────────────────────────────────────────
  const ensureBoard = id => {
    if (!isRecord(state.boards[id])) {
      state.boards[id] = {
        workspaceId: id,
        wipLimit: DEFAULT_WIP,
        autopilot: false,
        timePolicy: normalizeTimePolicy({}),
        timePaused: false,
        defaults: boardDefaults({}),
        workspaceBudget: { maxCost: 0, maxFreshTokens: 0 },
        budgetBaseline: zero(),
        paused: false,
        pausedAt: null,
        pausedBy: null,
        pauseReason: null,
        emergencyStopped: false,
        emergencyStoppedAt: null,
        budgetPaused: false,
        metaOrchestratorSessionId: null,
        orchestratorSessions: [],
        metaOrchestratorModel: null,
        metaOrchestratorLastGoal: null,
        metaOrchestratorLastRequestAt: null,
        metaOrchestratorLastError: null,
        metaOrchestratorHeartbeatSeq: -1,
        metaOrchestratorHeartbeatAt: null,
        plan: null,
        orchestratorEvents: [],
        createdAt: nowIso(),
        updatedAt: nowIso(),
      }
    }
    const board = state.boards[id]
    board.defaults = boardDefaults(board.defaults ?? {})
    board.workspaceBudget = normalizeWorkspaceBudget(board.workspaceBudget ?? {}, {})
    board.budgetBaseline = { ...zero(), ...(board.budgetBaseline ?? {}) }
    if (!Number.isInteger(board.wipLimit) || board.wipLimit < 1) board.wipLimit = DEFAULT_WIP
    board.wipLimit = Math.min(MAX_WIP, board.wipLimit)
    board.autopilot = board.autopilot === true
    try { board.timePolicy = normalizeTimePolicy(board.timePolicy, board.timePolicy ?? {}) } catch { board.timePolicy = normalizeTimePolicy({}) }
    board.timePaused = board.timePaused === true
    if (typeof board.metaOrchestratorSessionId !== 'string' || board.metaOrchestratorSessionId === '') board.metaOrchestratorSessionId = null
    board.orchestratorSessions = Array.isArray(board.orchestratorSessions)
      ? [...new Set(board.orchestratorSessions.filter(id => typeof id === 'string' && id !== ''))]
      : []
    if (board.metaOrchestratorSessionId !== null && !board.orchestratorSessions.includes(board.metaOrchestratorSessionId)) {
      board.orchestratorSessions.push(board.metaOrchestratorSessionId)
    }
    try { board.metaOrchestratorModel = cleanOrchestratorModel(board.metaOrchestratorModel ?? null) } catch { board.metaOrchestratorModel = null }
    if (typeof board.metaOrchestratorLastGoal !== 'string') board.metaOrchestratorLastGoal = null
    if (typeof board.metaOrchestratorLastRequestAt !== 'string') board.metaOrchestratorLastRequestAt = null
    if (typeof board.metaOrchestratorLastError !== 'string') board.metaOrchestratorLastError = null
    if (!Number.isFinite(Number(board.metaOrchestratorHeartbeatSeq))) board.metaOrchestratorHeartbeatSeq = -1
    if (typeof board.metaOrchestratorHeartbeatAt !== 'string') board.metaOrchestratorHeartbeatAt = null
    if (!isRecord(board.plan)) board.plan = null
    if (!Array.isArray(board.orchestratorEvents)) board.orchestratorEvents = []
    return board
  }
  const taskList = (workspaceId = undefined) => Object.values(state.tasks).filter(task => workspaceId === undefined || task.workspaceId === workspaceId)
  const edgeList = (workspaceId = undefined) => Object.values(state.edges).filter(edge => workspaceId === undefined || edge.workspaceId === workspaceId)
  const touchBoard = board => { board.updatedAt = nowIso() }
  const touchTask = task => { task.updatedAt = nowIso() }
  const upstreamEdgesOf = (workspaceId, taskId) => edgeList(workspaceId).filter(edge => edge.toTaskId === taskId)
  const downstreamEdgesOf = (workspaceId, taskId) => edgeList(workspaceId).filter(edge => edge.fromTaskId === taskId)

  // ── worktree / git ──────────────────────────────────────────────────────
  const gitInfo = async workspacePath => {
    if (typeof workspacePath !== 'string' || workspacePath === '' || !existsSync(workspacePath)) {
      return { mode: 'shared_fallback', reason: 'workspace path is unavailable' }
    }
    const inside = await git(workspacePath, ['rev-parse', '--is-inside-work-tree'])
    if (!inside.ok || inside.stdout !== 'true') return { mode: 'shared_fallback', reason: 'workspace is not a git work tree' }
    const top = await git(workspacePath, ['rev-parse', '--show-toplevel'])
    if (!top.ok || top.stdout === '') return { mode: 'shared_fallback', reason: 'cannot resolve git repository root' }
    const repoRoot = top.stdout
    const branch = await git(repoRoot, ['symbolic-ref', '--short', 'HEAD'])
    if (!branch.ok || branch.stdout === '') return { mode: 'shared_fallback', reason: 'detached HEAD; no base branch to merge back into' }
    const head = await git(repoRoot, ['rev-parse', 'HEAD'])
    return { mode: 'worktree', repoRoot, baseBranch: branch.stdout, baseCommit: head.ok ? head.stdout : undefined }
  }

  const branchFor = taskId => `pm/task-${safeSegment(taskId)}`
  const worktreePathFor = (workspaceId, taskId) => join(worktreeRoot, safeSegment(workspaceId), safeSegment(taskId))

  const cleanupWorktree = async (task, { deleteBranch = false } = {}) => {
    const wt = task.worktree
    if (!isRecord(wt) || wt.mode !== 'worktree' || !wt.repoRoot || !wt.path) {
      if (isRecord(wt)) { wt.cleaned = true; wt.cleanedAt = nowIso() }
      return []
    }
    const warnings = []
    if (wt.status === 'merged' || wt.status === 'archived' || deleteBranch === true || task.mergedAt) {
      const removed = await git(wt.repoRoot, ['worktree', 'remove', '--force', wt.path])
      if (!removed.ok) {
        try { rmSync(wt.path, { recursive: true, force: true }) } catch { /* best effort */ }
        await git(wt.repoRoot, ['worktree', 'prune'])
        warnings.push(`worktree remove: ${removed.stderr || removed.stdout}`)
      }
      if (wt.branch) {
        const deleted = await git(wt.repoRoot, ['branch', deleteBranch ? '-D' : '-D', wt.branch])
        if (!deleted.ok) warnings.push(`branch cleanup: ${deleted.stderr || deleted.stdout}`)
      }
    }
    wt.cleaned = true
    wt.cleanedAt = nowIso()
    return warnings
  }

  const archiveWorktree = async (task, status) => {
    const wt = task.worktree
    if (!isRecord(wt)) return []
    const warnings = []
    if (wt.mode === 'worktree' && wt.repoRoot && wt.path) {
      const removed = await git(wt.repoRoot, ['worktree', 'remove', '--force', wt.path])
      if (!removed.ok) {
        try { rmSync(wt.path, { recursive: true, force: true }) } catch { /* best effort */ }
        await git(wt.repoRoot, ['worktree', 'prune'])
        warnings.push(`worktree remove: ${removed.stderr || removed.stdout}`)
      }
      // The branch is retained for audit; only the checkout is removed.
      wt.branchRetained = wt.branch
    }
    wt.status = status
    wt.cleaned = true
    wt.cleanedAt = nowIso()
    return warnings
  }

  // ── pipeline observation ────────────────────────────────────────────────
  const pipeMatterOf = (hub, rootId) => {
    try {
      const matter = hub.store.get(makeUri('pipeline', rootId))
      if (matter?.kind === 'dsh/pipeline') return matter
    } catch { /* ignore */ }
    try {
      for (const matter of hub.store.all()) if (matter.kind === 'dsh/pipeline' && String(matter.id) === String(rootId)) return matter
    } catch { /* ignore */ }
    return undefined
  }

  const pipeStatusOf = (hub, rootId) => {
    if (typeof control?.status === 'function') {
      try {
        const status = control.status(hub, rootId)
        if (status !== undefined && status !== null) return status
      } catch { /* fall back to the stored matter */ }
    }
    const matter = pipeMatterOf(hub, rootId)
    return matter?.status
  }

  let boardSharePass = -1
  let boardShareRoots
  let boardShareCards = new Map()
  const boardShareActive = hub => {
    if (hub?.syncing !== true) return false
    if (boardSharePass !== hub.syncPass) {
      boardSharePass = hub.syncPass
      boardShareRoots = undefined
      boardShareCards = new Map()
    }
    return true
  }

  const legacyRoots = hub => {
    if (boardShareActive(hub) && boardShareRoots !== undefined) return boardShareRoots
    const roots = []
    try {
      for (const matter of hub.store.all()) {
        if (matter.kind !== 'dsh/pipeline') continue
        const workspaceId = matter.status?.workspaceId
        // Pipelines outside any workspace (workspaceId null/undefined) have no board.
        if (!validWorkspaceId(workspaceId)) continue
        const rootId = String(matter.id)
        roots.push({ rootId, workspaceId, matter })
      }
    } catch { /* no store yet */ }
    if (boardShareActive(hub)) boardShareRoots = roots
    return roots
  }

  // A workspace's Meta-Orchestrator session is a top-level control session;
  // like task root sessions it must never be projected as a legacy pipeline card.
  const orchestratorSessionIds = () => new Set(
    Object.values(state.boards)
      .flatMap(board => [
        board?.metaOrchestratorSessionId,
        ...(Array.isArray(board?.orchestratorSessions) ? board.orchestratorSessions : []),
      ])
      .filter(id => typeof id === 'string' && id.length > 0)
      .map(String),
  )

  const legacyMatters = (hub, workspaceId) => {
    const bound = new Set(Object.values(state.tasks).map(task => task.sessionId).filter(Boolean).map(String))
    const orchestrators = orchestratorSessionIds()
    return legacyRoots(hub)
      .filter(root => !bound.has(root.rootId) && !orchestrators.has(root.rootId))
      .filter(root => workspaceId === undefined ? true : String(root.workspaceId) === String(workspaceId))
  }

  const legacyTaskOf = (root, hub) => {
    const pipe = root.matter?.status ?? pipeStatusOf(hub, root.rootId)
    const explicit = textOf(pipe?.title, 200)
    const goal = textOf(pipe?.goal, MAX_TEXT)
    return {
      taskId: `legacy:${root.rootId}`,
      rootSessionId: root.rootId,
      sessionId: root.rootId,
      workspaceId: root.workspaceId,
      title: explicit !== '' && explicit !== goal
        ? explicit
        : legacyCardTitle(goal, `Pipeline ${root.rootId}`),
      goal: pipe?.goal ?? '',
      template: pipe?.template ?? 'coding',
      mode: pipe?.mode ?? 'orchestrate',
      createdBy: 'human',
      legacy: true,
      priority: 0,
      worktree: undefined,
      queued: false,
      validateContract: {},
    }
  }

  // ── derivation ──────────────────────────────────────────────────────────
  const depsOf = (task, edges) => {
    const incoming = edges.filter(edge => edge.toTaskId === task.taskId)
    return {
      incoming,
      deps: incoming.map(edge => ({ ...edge, done: Boolean(state.tasks[edge.fromTaskId]?.mergedAt || state.tasks[edge.fromTaskId]?.archivedAt && state.tasks[edge.fromTaskId]?.mergedAt) })),
      allDone: incoming.every(edge => Boolean(state.tasks[edge.fromTaskId]?.mergedAt)),
    }
  }

  const columnOf = (task, pipe, deps) => {
    if (task.mergedAt || task.archivedAt) return 'archived'
    if (pipe?.terminated === true) return 'archived'
    if (!task.sessionId && !task.starting) {
      return task.queued === true && deps.allDone ? 'ready_queued' : 'backlog'
    }
    if (task.starting === true) return 'running'
    if (task.scheduler === 'dsh-headless') {
      if (task.runStatus === 'completed' || task.runStatus === 'failed' || task.runStatus === 'killed') return 'human_review'
      return 'running'
    }
    if (!isRecord(pipe)) return 'running'
    if (pipe.paused === true) return 'human_review'
    if (pipe.validation?.verdict === 'pass') return 'human_review'
    if (Array.isArray(pipe.stages?.HUMAN?.pending) && pipe.stages.HUMAN.pending.length > 0) return 'human_review'
    if (pipe.health?.state === 'blocked') return 'human_review'
    if (pipe.stages?.VALIDATE?.state === 'running') return 'validating'
    return 'running'
  }

  const taskSummary = (task, pipe, deps, edges, board) => {
    const column = columnOf(task, pipe, deps)
    const incoming = deps.incoming
    const outgoing = edges.filter(edge => edge.fromTaskId === task.taskId)
    const time = taskTimeOf(task)
    const activeStage = pipe?.stages ? STAGES.find(stage => pipe.stages[stage]?.state === 'running')
      ?? (pipe.validation?.verdict === 'pass' ? 'HUMAN' : undefined)
      : undefined
    const runningStages = pipe?.stages ? STAGES.filter(stage => pipe.stages[stage]?.state === 'running').length : 0
    const activeMemberCount = task.sessionId && !task.mergedAt && !task.archivedAt
      ? Math.max(1, runningStages)
      : (task.starting === true ? 1 : 0)
    return {
      taskId: task.taskId,
      workspaceId: task.workspaceId,
      title: task.title,
      goal: task.goal,
      column,
      legacy: task.legacy === true,
      queued: task.queued === true,
      queueReason: task.queueReason ?? null,
      sessionId: task.sessionId ?? null,
      rootSessionId: task.legacy === true ? task.rootSessionId : task.sessionId ?? null,
      pipelineUri: task.sessionId && task.scheduler !== 'dsh-headless' ? makeUri('pipeline', task.sessionId) : null,
      scheduler: task.scheduler ?? null,
      jobId: task.jobId ?? null,
      runStatus: task.runStatus ?? null,
      result: taskResultOf(task, pipe) ?? null,
      priority: intOf(task.priority, 0),
      createdBy: task.createdBy ?? 'human',
      estimate: Number(task.estimate) || 0,
      planId: task.planId ?? null,
      planApproved: task.planApproved === true,
      launchError: task.launchError ?? null,
      template: task.template ?? board?.defaults?.template ?? 'coding',
      mode: task.mode ?? board?.defaults?.mode ?? 'orchestrate',
      role: task.role ?? null,
      requires: task.requires ?? [],
      budget: task.budget ?? {},
      modelRoutes: task.modelRoutes ?? {},
      starting: task.starting === true,
      health: pipe?.health ?? null,
      paused: pipe?.paused === true,
      stageStates: pipe?.stages === undefined ? null : Object.fromEntries(STAGES.map(stage => [stage, pipe.stages[stage]?.state ?? 'idle'])),
      activeStage: activeStage ?? null,
      activeMemberCount,
      validation: pipe?.validation ?? null,
      pipelineBudget: pipe?.budget ?? null,
      worktree: task.worktree ?? null,
      validateContract: task.validateContract ?? {},
      upstream: incoming.map(edge => ({ edgeId: edge.edgeId, taskId: edge.fromTaskId, title: state.tasks[edge.fromTaskId]?.title ?? edge.fromTaskId, done: Boolean(state.tasks[edge.fromTaskId]?.mergedAt), lockedBy: edge.handoffContract?.lockedBy ?? null })),
      downstream: outgoing.map(edge => ({ edgeId: edge.edgeId, taskId: edge.toTaskId, title: state.tasks[edge.toTaskId]?.title ?? edge.toTaskId, lockedBy: edge.handoffContract?.lockedBy ?? null })),
      depsDone: deps.allDone,
      depsReady: deps.allDone,
      merged: Boolean(task.mergedAt),
      mergedAt: task.mergedAt ?? null,
      mergeCommit: task.worktree?.mergeCommit ?? null,
      archived: column === 'archived',
      archivedAt: task.archivedAt ?? null,
      archivedByPipeline: column === 'archived' && !task.mergedAt && !task.archivedAt,
      startedAt: task.startedAt ?? null,
      timeoutMs: time.timeoutMs,
      deadlineAt: time.deadlineAt,
      timeoutDueAt: time.timeoutDueAt,
      dueAt: time.dueAt,
      remainingMs: time.remainingMs,
      overdue: time.overdue,
      overdueMs: time.overdueMs,
      timedOut: time.timedOut,
      timedOutAt: time.timedOutAt,
      timedOutKind: time.timedOutKind,
      timedOutDueAt: time.timedOutDueAt,
      deadlineMissedAt: time.deadlineMissedAt,
      createdAt: task.createdAt ?? null,
      updatedAt: task.updatedAt ?? null,
    }
  }

  const sessionReplyOf = sessionId => {
    if (typeof sessionId !== 'string' || sessionId === '') return null
    const sessionsService = sessionsOf()
    let session
    try { session = sessionsService?.get?.(sessionId) } catch { session = undefined }
    if (session === undefined || session === null) return null
    let events = []
    try {
      const end = Number(session.seq ?? 0)
      events = typeof session.snapshotEvents === 'function'
        ? session.snapshotEvents(0, Number.isFinite(end) ? end : 0)
        : (Array.isArray(session.events) ? session.events : [])
    } catch { events = Array.isArray(session.events) ? session.events : [] }
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      const data = event?.data ?? event
      const text = typeof data?.text === 'string' ? data.text.trim()
        : typeof event?.text === 'string' ? event.text.trim()
          : ''
      const type = String(event?.type ?? data?.type ?? '')
      if (text !== '' && (type === 'text' || type === 'final' || type === 'assistant/message' || type.includes('assistant'))) {
        return text.slice(0, 4000)
      }
    }
    return null
  }

  const taskResultOf = (task, pipe) => {
    if (typeof task?.result === 'string' && task.result.trim() !== '') return task.result
    const fromExecute = Array.isArray(pipe?.stages?.EXECUTE?.sessions)
      ? [...pipe.stages.EXECUTE.sessions].reverse().map(member => member?.lastRun?.text).find(text => typeof text === 'string' && text.trim() !== '')
      : undefined
    if (typeof fromExecute === 'string') return fromExecute.trim().slice(0, 4000)
    const fromRoot = sessionReplyOf(task?.sessionId)
    if (fromRoot !== null) return fromRoot
    const note = typeof pipe?.validation?.note === 'string' ? pipe.validation.note.trim() : ''
    return note === '' ? (task?.result ?? null) : note.slice(0, 4000)
  }

  const planTaskFinished = (task, pipe) => {
    if (task?.mergedAt || task?.archivedAt) return true
    if (task?.scheduler === 'dsh-headless' && task.runStatus === 'completed') return true
    if (pipe?.terminated === true && pipe?.validation?.verdict === 'pass') return true
    return false
  }

  const refreshPlanCompletion = (hub, board) => {
    const plan = board?.plan
    if (!isRecord(plan) || (plan.status !== 'approved' && plan.status !== 'auto_started' && plan.status !== 'completed')) return
    const taskIds = Array.isArray(plan.taskIds) ? plan.taskIds : []
    if (taskIds.length === 0) return
    const tasks = taskIds.map(id => state.tasks[id]).filter(Boolean)
    if (tasks.length === 0) return
    const finished = tasks.every(task => {
      const pipe = task.sessionId ? pipeStatusOf(hub, task.sessionId) : undefined
      const result = taskResultOf(task, pipe)
      if ((task.result === null || task.result === undefined || task.result === '') && typeof result === 'string' && result !== '') {
        task.result = result
        touchTask(task)
      }
      return planTaskFinished(task, pipe)
    })
    if (finished && plan.status !== 'completed') {
      plan.status = 'completed'
      plan.completedAt = nowIso()
      touchBoard(board)
      persist()
    } else if (!finished && plan.status === 'completed') {
      plan.status = plan.autoStarted === true ? 'auto_started' : 'approved'
      plan.completedAt = null
      touchBoard(board)
      persist()
    }
  }

  const orchestratorUsageOf = board => {
    const sessionId = board?.metaOrchestratorSessionId
    const empty = { sessionId: typeof sessionId === 'string' && sessionId !== '' ? sessionId : null, tokensUsed: 0, freshTokensUsed: 0, costUsed: 0, costIncomplete: false }
    const sessionsService = sessionsOf()
    if (empty.sessionId === null || typeof sessionsService?.get !== 'function') return empty
    let session
    try { session = sessionsService.get(sessionId) } catch { session = undefined }
    if (session === undefined || session === null) return empty
    try {
      const usage = sessionUsageOf(session, modelRouting)
      return {
        sessionId,
        tokensUsed: Number(usage.tokensUsed) || 0,
        freshTokensUsed: Number(usage.freshTokensUsed) || 0,
        costUsed: Number(usage.costUsed) || 0,
        costIncomplete: usage.costIncomplete === true,
      }
    } catch { return empty }
  }

  /** Live default model selection (the route an unconfigured agent would use). */
  const defaultSelectionRoute = () => {
    try {
      const defaults = typeof ctx?.get === 'function' ? ctx.get('agentDefaultModel') : undefined
      const selection = typeof defaults?.currentSelection === 'function' ? defaults.currentSelection() : undefined
      if (!isRecord(selection)) return null
      const provider = textOf(selection.provider, 120)
      const model = textOf(selection.model, 200)
      if (provider === '' || model === '') return null
      const effort = textOf(selection.reasoningEffort, 40)
      return { provider, model, ...(effort === '' ? {} : { reasoningEffort: effort }), source: 'fallback' }
    } catch { return null }
  }

  /**
   * The last turn of the meta-orchestrator session, when it ended in failure.
   * `prompt` only queues the message: a provider-side failure (usage limit,
   * deprecated model, transport) lands as a `turn/end` error afterwards, so the
   * plan would otherwise stay `planning` forever. Scans backwards from the live
   * sequence and caches per session sequence.
   */
  /** Current orchestrator session sequence, or -1 when it cannot be read. */
  const orchestratorSeqOf = board => {
    const sessionId = board?.metaOrchestratorSessionId
    if (typeof sessionId !== 'string' || sessionId === '') return -1
    const sessionsService = sessionsOf()
    if (typeof sessionsService?.get !== 'function') return -1
    let session
    try { session = sessionsService.get(sessionId) } catch { session = undefined }
    const seq = Number(session?.seq)
    return Number.isFinite(seq) && seq > 0 ? seq : -1
  }

  /** Timestamp the current planning turn last showed progress at. */
  const orchestratorHeartbeatSinceMs = board => {
    const candidates = [
      board?.metaOrchestratorHeartbeatAt,
      board?.metaOrchestratorLastRequestAt,
      isRecord(board?.plan) ? board.plan.requestedAt : null,
    ]
    for (const value of candidates) {
      if (typeof value !== 'string' || value === '') continue
      const ms = new Date(value).getTime()
      if (Number.isFinite(ms)) return ms
    }
    return Number.NaN
  }

  const orchestratorFailureOf = board => {
    const sessionId = board?.metaOrchestratorSessionId
    if (typeof sessionId !== 'string' || sessionId === '') return null
    const sessionsService = sessionsOf()
    if (typeof sessionsService?.get !== 'function') return null
    let session
    try { session = sessionsService.get(sessionId) } catch { session = undefined }
    if (session === undefined || session === null) return null
    const seq = Number(session.seq)
    if (!Number.isFinite(seq) || seq <= 0) return null
    const cached = orchestratorFailureCache.get(sessionId)
    if (cached !== undefined && cached.seq === seq) return cached.failure
    let events = []
    try {
      events = typeof session.snapshotEvents === 'function'
        ? session.snapshotEvents(Math.max(0, seq - 40), seq) ?? []
        : []
    } catch { events = [] }
    let failure = null
    for (const event of events) {
      const ended = orchestratorTurnEndOf(event)
      if (ended === null) continue
      const kind = ended.kind
      if (kind !== 'error' && kind !== 'aborted') continue
      const error = ended.error
      const message = textOf(error.message, 400) ?? kind
      const code = textOf(error.code, 80) ?? textOf(error.type, 80) ?? ''
      const atSeq = Number.isFinite(Number(event.seq)) ? Number(event.seq) : Math.max(0, seq - 40) + events.indexOf(event)
      failure = { kind, code, message, atSeq }
    }
    orchestratorFailureCache.set(sessionId, { seq, failure })
    return failure
  }

  /** In-process `turn/end`, or the headless JSON `status`/`final` lines that stand in for it. */
  const orchestratorTurnEndOf = event => {
    if (!isRecord(event)) return null
    const payload = isRecord(event.data) ? event.data : event
    const type = textOf(event.type, 40)
    const headlessEnd = type === 'final' || (type === 'status' && textOf(payload.phase, 40) === 'turn_end')
    if (type !== 'turn/end' && headlessEnd !== true) return null
    const reason = isRecord(payload.reason) ? payload.reason : (isRecord(event.reason) ? event.reason : (isRecord(payload.data?.reason) ? payload.data.reason : {}))
    const kind = textOf(reason.kind, 40) || (type === 'final' ? 'completed' : '')
    if (kind === '') return null
    const error = isRecord(reason.error) ? reason.error : {}
    return { kind, error, atSeq: Number.isFinite(Number(event.seq)) ? Number(event.seq) : -1 }
  }

  const orchestratorTurnEnd = board => {
    const sessionId = board?.metaOrchestratorSessionId
    if (typeof sessionId !== 'string' || sessionId === '') return null
    const sessionsService = sessionsOf()
    if (typeof sessionsService?.get !== 'function') return null
    let session
    try { session = sessionsService.get(sessionId) } catch { session = undefined }
    if (session === undefined || session === null) return null
    const seq = Number(session.seq)
    if (!Number.isFinite(seq) || seq <= 0) return null
    let events = []
    try {
      events = typeof session.snapshotEvents === 'function'
        ? session.snapshotEvents(Math.max(0, seq - 40), seq) ?? []
        : []
    } catch { events = [] }
    let ended = null
    for (const event of events) {
      const found = orchestratorTurnEndOf(event)
      if (found !== null) ended = found
    }
    return ended
  }

  const orchestratorContinuePrompt = (workspaceId, board, plan, kind) => [
    '[Workspace Meta-Orchestrator]',
    `Workspace: ${workspaceId}`,
    `Plan: ${plan.planId}`,
    `Goal: ${plan.goal}`,
    `The previous planning turn stopped before submit_plan (${kind}). Headless scheduling ends the process at the end of a turn, so this is a continuation.`,
    'Continue the same plan now. Do not describe kinds again unless a create call failed.',
    'List the current task cards, create any missing cards for this goal, lock dependency edges, and finish with',
    `pm({verb:"invoke",uri:"pm://dsh/workspace_board/${workspaceId}",action:"submit_plan",args:{}}).`,
    'Use only the pm tool. Do not call start, accept_and_merge, approve_plan, or dismiss_plan.',
  ].join('\n').slice(0, 4000)

  /** Failures worth one automatic retry on the live default route. */
  const recoverableOrchestratorFailure = failure => {
    if (!isRecord(failure)) return false
    if (failure.kind === 'aborted') return true
    return /429|usage limit|rate.?limit|quota|deprecat|overloaded|capacity/i.test(String(failure.message ?? ''))
  }

  const budgetStatus = (board, cards) => {
    let costUsed = 0
    let freshTokensUsed = 0
    let tokensUsed = 0
    let costIncomplete = false
    let anyPriced = false
    for (const card of cards) {
      const b = card.pipe?.budget
      if (!isRecord(b)) continue
      costUsed += Number(b.costUsed) || 0
      freshTokensUsed += Number(b.freshTokensUsed) || 0
      tokensUsed += Number(b.tokensUsed) || 0
      if (b.costIncomplete === true) costIncomplete = true
      if (Number(b.costUsed) > 0) anyPriced = true
    }
    // The meta-orchestrator's own session usage is part of the workspace ledger.
    const orchestrator = orchestratorUsageOf(board)
    costUsed += orchestrator.costUsed
    freshTokensUsed += orchestrator.freshTokensUsed
    tokensUsed += orchestrator.tokensUsed
    if (orchestrator.costIncomplete) costIncomplete = true
    if (orchestrator.costUsed > 0) anyPriced = true
    const baseline = board.budgetBaseline ?? zero()
    const usedCost = round6(Math.max(0, costUsed - (Number(baseline.costUsed) || 0)))
    const usedFresh = Math.max(0, freshTokensUsed - (Number(baseline.freshTokensUsed) || 0))
    const maxCost = Number(board.workspaceBudget?.maxCost) || 0
    const maxFreshTokens = Number(board.workspaceBudget?.maxFreshTokens) || 0
    const costExceeded = maxCost > 0 && usedCost >= maxCost
    const tokensExceeded = maxFreshTokens > 0 && usedFresh >= maxFreshTokens
    return {
      maxCost,
      maxFreshTokens,
      costUsed: usedCost,
      freshTokensUsed: usedFresh,
      tokensUsed,
      baseline: { costUsed: round6(Number(baseline.costUsed) || 0), freshTokensUsed: Math.max(0, Number(baseline.freshTokensUsed) || 0) },
      costIncomplete,
      anyPriced,
      costExceeded,
      tokensExceeded,
      exceeded: costExceeded || tokensExceeded,
      ratio: maxCost > 0 ? round6(usedCost / maxCost) : null,
      attention: maxCost > 0 && usedCost >= maxCost * 0.8 && !costExceeded,
      remainingCost: maxCost > 0 ? round6(Math.max(0, maxCost - usedCost)) : null,
      remainingFreshTokens: maxFreshTokens > 0 ? Math.max(0, maxFreshTokens - usedFresh) : null,
      orchestrator: clone(orchestrator),
    }
  }

  const cardsForWorkspace = (hub, workspaceId, board = ensureBoard(workspaceId)) => {
    const shareKey = String(workspaceId)
    if (boardShareActive(hub) && boardShareCards.has(shareKey)) return boardShareCards.get(shareKey)
    const edges = edgeList(workspaceId)
    const explicit = taskList(workspaceId).map(task => ({ task, legacy: false }))
    const legacy = legacyMatters(hub, workspaceId).map(root => ({ task: legacyTaskOf(root, hub), legacy: true, matter: root.matter }))
    const cards = [...explicit, ...legacy].map(entry => {
      const task = entry.task
      const pipe = entry.legacy ? (entry.matter?.status ?? pipeStatusOf(hub, entry.task.rootSessionId)) : (task.sessionId ? pipeStatusOf(hub, task.sessionId) : undefined)
      const deps = depsOf(task, edges)
      return { task, pipe, deps, edges, summary: taskSummary(task, pipe, deps, edges, board), legacy: entry.legacy }
    })
    if (boardShareActive(hub)) boardShareCards.set(shareKey, cards)
    return cards
  }

  const wipCountOf = cards => cards.filter(card => card.summary.column === 'running' || card.summary.column === 'validating').length

  // ── locks ───────────────────────────────────────────────────────────────
  const exclusive = (workspaceId, fn) => {
    const previous = runtime.locks.get(workspaceId) ?? Promise.resolve()
    const run = previous.catch(() => {}).then(fn)
    const marker = run.catch(() => {})
    runtime.locks.set(workspaceId, marker)
    marker.finally(() => { if (runtime.locks.get(workspaceId) === marker) runtime.locks.delete(workspaceId) })
    return run
  }

  // ── contract sync ──────────────────────────────────────────────────────
  const syncValidateContract = async (hub, workspaceId, fromTaskId, exec) => {
    const task = state.tasks[fromTaskId]
    if (task === undefined) return { ok: true, skipped: true }
    const edges = downstreamEdgesOf(workspaceId, fromTaskId)
    const patch = contractPatchOf(edges)
    task.validateContract = { ...patch }
    touchTask(task)
    persist()
    const warnings = []
    if (Object.keys(patch).length === 0) return { ok: true, patch, warnings }
    if (!task.sessionId || typeof control?.action !== 'function') return { ok: true, patch, warnings, draftOnly: true }
    const pipe = pipeStatusOf(hub, task.sessionId)
    if (pipe?.terminated === true) return { ok: true, patch, warnings, terminated: true }
    const result = await control.action(hub, task.sessionId, 'set_contract', { stage: 'VALIDATE', ...patch }, exec)
    if (result?.ok === false) {
      warnings.push(`VALIDATE contract sync failed: ${result.message ?? result.code}`)
      return { ok: false, code: result.code ?? 'PRECONDITION_FAILED', message: result.message ?? 'contract sync failed', patch, warnings }
    }
    return { ok: true, patch, warnings }
  }

  // ── instruction / handoff ──────────────────────────────────────────────
  const instructionFor = async (hub, task, board, exec) => {
    const edges = upstreamEdgesOf(task.workspaceId, task.taskId)
    const lines = [
      '[Workspace board handoff]',
      `Workspace: ${workspaceIdOf(task)}`,
      `Task: ${task.title}`,
      `Goal: ${task.goal}`,
    ]
    if (task.worktree?.mode === 'worktree' && task.worktree.path) {
      lines.push(`Worktree: ${task.worktree.path} (branch ${task.worktree.branch ?? 'unknown'}). Work and commit only inside this isolated worktree; use repository-relative paths and never write to the workspace base checkout or another task's worktree.`)
    }
    if (task.role) lines.push(`Role: ${task.role}`)
    if (edges.length === 0) {
      lines.push('', 'No upstream task dependencies. Start from a clean workspace state.')
    } else {
      lines.push('', 'Upstream tasks (merged and accepted):')
      for (const edge of edges) {
        const up = state.tasks[edge.fromTaskId]
        const contract = edge.handoffContract ?? {}
        lines.push(`- ${up?.title ?? edge.fromTaskId} (task ${edge.fromTaskId}, session ${up?.sessionId ?? 'unknown'})`)
        if (contract.interfaceSpec) lines.push(`  Interface: ${contract.interfaceSpec}`)
        if (contract.deliverables?.length) lines.push(`  Deliverables: ${contract.deliverables.join('; ')}`)
        if (contract.verifyCriteria?.length) lines.push(`  Verify: ${contract.verifyCriteria.join('; ')}`)
        if (up?.worktree?.mergeCommit && up?.worktree?.repoRoot) {
          const stat = await git(up.worktree.repoRoot, ['show', '--stat', '--format=%h %s', up.worktree.mergeCommit])
          if (stat.ok && stat.stdout !== '') lines.push(`  Merge diff:\n${stat.stdout.split('\n').slice(0, 24).map(line => `    ${line}`).join('\n')}`)
        }
        const upstreamPipe = up?.sessionId ? pipeStatusOf(hub, up.sessionId) : undefined
        if (upstreamPipe?.validation?.note) lines.push(`  Validation note: ${String(upstreamPipe.validation.note).slice(0, 500)}`)
      }
    }
    if (task.validateContract && Object.keys(task.validateContract).length > 0) {
      lines.push('', 'Your deliverable will be validated against:')
      if (task.validateContract.output) lines.push(`- Output: ${task.validateContract.output}`)
      if (task.validateContract.acceptance) lines.push(`- Acceptance: ${task.validateContract.acceptance}`)
      if (task.validateContract.input) lines.push(`- Interface: ${task.validateContract.input}`)
    }
    return lines.join('\n').slice(0, 12000)
  }
  const workspaceIdOf = task => task.workspaceId

  // ── auto pause / promote ───────────────────────────────────────────────
  const autoPauseUnlocked = async (hub, workspaceId, exec, reason = 'workspace budget exhausted') => {
    const board = ensureBoard(workspaceId)
    const pausedIds = []
    const cards = cardsForWorkspace(hub, workspaceId, board)
    for (const card of cards) {
      if (!card.task.sessionId || card.legacy) continue
      const pipe = card.pipe
      if (!isRecord(pipe) || pipe.terminated === true || pipe.paused === true) continue
      if (typeof control?.action !== 'function') continue
      const result = await control.action(hub, card.task.sessionId, 'pause', { reason, interrupt: true }, exec)
      if (result?.ok !== false) pausedIds.push(card.task.sessionId)
    }
    board.paused = true
    board.pausedAt = nowIso()
    board.pausedBy = 'auto'
    board.pauseReason = reason
    board.budgetPaused = true
    board.timePaused = false
    touchBoard(board)
    persist()
    return pausedIds
  }

  const queueTask = (task, reason) => {
    task.queued = true
    task.queueReason = reason
    touchTask(task)
  }

  const beginStart = async (hub, workspaceId, task, { auto = false, exec = {} } = {}) => {
    const board = ensureBoard(workspaceId)
    const edges = edgeList(workspaceId)
    const deps = depsOf(task, edges)
    if (!deps.allDone) {
      const pending = deps.incoming.filter(edge => !state.tasks[edge.fromTaskId]?.mergedAt).map(edge => edge.fromTaskId)
      return { kind: 'failed', taskId: task.taskId, code: 'PRECONDITION_FAILED', message: `upstream tasks are not merged: ${pending.join(', ')}`, details: { pending } }
    }
    if (task.sessionId) {
      return { kind: 'failed', taskId: task.taskId, code: 'CONFLICT', message: 'task has already started', details: { sessionId: task.sessionId } }
    }
    const nowMs = Date.now()
    const boardDeadline = boardTimeOf(board, nowMs)
    if (boardDeadline.passed) {
      if (auto) {
        queueTask(task, 'deadline')
        persist()
        return { kind: 'queued', taskId: task.taskId, reason: 'deadline' }
      }
      return {
        kind: 'failed',
        taskId: task.taskId,
        code: 'PRECONDITION_FAILED',
        message: `autopilot deadline ${boardDeadline.deadlineAt} has passed; extend or clear timePolicy.deadlineAt before starting tasks`,
        details: { deadlineAt: boardDeadline.deadlineAt },
      }
    }
    const time = taskTimeOf(task, nowMs)
    if (time.overdue && time.dueMs !== null) {
      queueTask(task, 'deadline')
      if (!task.deadlineMissedAt) {
        task.deadlineMissedAt = nowIso()
        task.deadlineMissedDueAt = time.dueAt
        touchTask(task)
        await recordOrchestratorEvent(hub, board, {
          kind: 'deadline_missed',
          key: `deadline_missed:${task.taskId}:${time.dueAt}`,
          taskId: task.taskId,
          title: task.title,
          message: `task deadline passed before start (due ${time.dueAt}); it was not started`,
          suggestion: 'extend timeoutMs/deadlineAt or archive the task before resuming autopilot',
        }, { notify: shouldNotifyOrchestrator(board), exec })
      }
      persist()
      if (auto) return { kind: 'queued', taskId: task.taskId, reason: 'deadline' }
      return {
        kind: 'failed',
        taskId: task.taskId,
        code: 'PRECONDITION_FAILED',
        message: `task deadline ${time.dueAt} has passed; extend timeoutMs/deadlineAt or archive the task before starting it`,
        details: { dueAt: time.dueAt, overdueMs: time.overdueMs },
      }
    }
    const cards = cardsForWorkspace(hub, workspaceId, board)
    const budget = budgetStatus(board, cards)
    if (board.paused === true || board.emergencyStopped === true) {
      if (auto) {
        queueTask(task, budget.exceeded ? 'budget' : 'paused')
        task.queuedReasonDetail = board.pauseReason ?? 'paused'
        persist()
        return { kind: 'queued', taskId: task.taskId, reason: budget.exceeded ? 'budget' : 'paused' }
      }
      return { kind: 'failed', taskId: task.taskId, code: 'PRECONDITION_FAILED', message: `workspace is paused${board.pauseReason ? `: ${board.pauseReason}` : ''}; resume the board before starting tasks`, details: { paused: true, pauseReason: board.pauseReason ?? null } }
    }
    if (budget.exceeded) {
      const paused = await autoPauseUnlocked(hub, workspaceId, exec)
      queueTask(task, 'budget')
      persist()
      if (auto) return { kind: 'queued', taskId: task.taskId, reason: 'budget', paused }
      return { kind: 'failed', taskId: task.taskId, code: 'PRECONDITION_FAILED', message: 'workspace budget is exhausted; raise the budget or reset its usage before starting tasks', details: { budget, paused } }
    }
    if (wipCountOf(cards) >= board.wipLimit) {
      queueTask(task, 'wip_limit')
      persist()
      return { kind: 'queued', taskId: task.taskId, reason: 'wip_limit' }
    }

    const workspace = workspaceOf(workspaceId) ?? { id: workspaceId, path: undefined, title: workspaceId }
    const info = await gitInfo(workspace.path)
    let worktree
    task.starting = true
    task.queued = false
    task.queueReason = null
    task.launchError = null
    delete task.deadlineMissedAt
    delete task.deadlineMissedDueAt
    delete task.timedOutAt
    delete task.timedOutDueAt
    delete task.timedOutKind
    touchTask(task)
    persist()

    if (info.mode === 'worktree') {
      const branch = branchFor(task.taskId)
      const path = worktreePathFor(workspaceId, task.taskId)
      try { mkdirSync(dirname(path), { recursive: true }) } catch { /* git reports the failure */ }
      const added = await git(info.repoRoot, ['worktree', 'add', '-b', branch, path, info.baseBranch])
      if (!added.ok) {
        task.starting = false
        persist()
        return { kind: 'failed', taskId: task.taskId, code: 'PRECONDITION_FAILED', message: `git worktree add failed: ${added.stderr || added.stdout}`, details: { repoRoot: info.repoRoot, branch, path } }
      }
      worktree = { mode: 'worktree', status: 'active', branch, path, repoRoot: info.repoRoot, baseBranch: info.baseBranch, baseCommit: info.baseCommit ?? null, createdAt: nowIso() }
      task.worktree = worktree
      touchTask(task)
      persist()
    } else {
      worktree = { mode: 'shared_fallback', status: 'active', reason: info.reason ?? 'git unavailable', createdAt: nowIso() }
      task.worktree = worktree
      touchTask(task)
      persist()
    }

    const cwd = worktree.mode === 'worktree' ? worktree.path : workspace.path
    const scheduler = schedulerOf()
    const pipelineReady = typeof agentsOf()?.get === 'function'
      && typeof service('subagents')?.startActivation === 'function'
    if (scheduler !== undefined && scheduler.available !== true) {
      task.starting = false
      const warnings = await cleanupWorktree(task, { deleteBranch: true })
      persist()
      return {
        kind: 'failed',
        taskId: task.taskId,
        code: 'NOT_SUPPORTED',
        message: scheduler.availability?.().message ?? 'DSH binary is not available',
        warnings,
      }
    }
    // A mounted agent runtime runs the card through the five-stage pipeline.
    // The one-shot headless start stays for hosts that only have the CLI.
    if (scheduler !== undefined && pipelineReady !== true) {
      if (scheduler.available !== true) {
        task.starting = false
        const warnings = await cleanupWorktree(task, { deleteBranch: true })
        persist()
        return {
          kind: 'failed',
          taskId: task.taskId,
          code: 'NOT_SUPPORTED',
          message: scheduler.availability?.().message ?? 'DSH binary is not available',
          warnings,
        }
      }
      if (typeof cwd !== 'string' || cwd === '') {
        task.starting = false
        await cleanupWorktree(task, { deleteBranch: true })
        persist()
        return { kind: 'failed', taskId: task.taskId, code: 'PRECONDITION_FAILED', message: 'workspace path is unavailable for the task session' }
      }
      let started
      try {
        started = await scheduler.start({
          prompt: task.goal || task.title,
          cwd,
          taskId: task.taskId,
          label: task.title,
        })
      } catch (error) {
        task.starting = false
        task.worktree = undefined
        const warnings = await cleanupWorktree({ worktree }, { deleteBranch: true })
        persist()
        const code = error?.code === 'INVALID_ARGUMENT'
          ? 'INVALID_ARGUMENT'
          : (error?.code === 'DSH_MISSING' || error?.code === 'DSH_MODEL_MISSING' ? 'NOT_SUPPORTED' : 'PRECONDITION_FAILED')
        return { kind: 'failed', taskId: task.taskId, code, message: code === 'NOT_SUPPORTED' ? String(error?.message ?? error) : `DSH schedule failed: ${String(error?.message ?? error)}`, warnings }
      }
      task.sessionId = started.sessionId
      task.jobId = started.jobId
      task.scheduler = 'dsh-headless'
      task.runStatus = started.status
      task.result = started.result ?? null
      task.starting = false
      task.startedAt = nowIso()
      task.queued = false
      task.queueReason = null
      task.launched = true
      touchTask(task)
      persist()
      return { kind: 'started', taskId: task.taskId, sessionId: started.sessionId, jobId: started.jobId, worktree, launched: true, scheduler: 'dsh-headless', warnings: [] }
    }
    if (typeof controllerOf()?.create !== 'function') {
      task.starting = false
      const warnings = await cleanupWorktree(task, { deleteBranch: true })
      persist()
      return { kind: 'failed', taskId: task.taskId, code: 'NOT_SUPPORTED', message: 'session controller is not mounted', warnings }
    }
    if (typeof cwd !== 'string' || cwd === '') {
      task.starting = false
      await cleanupWorktree(task, { deleteBranch: true })
      persist()
      return { kind: 'failed', taskId: task.taskId, code: 'PRECONDITION_FAILED', message: 'workspace path is unavailable for the task session' }
    }
    let created
    try {
      created = await controllerOf().create({ cwd })
    } catch (error) {
      task.starting = false
      task.worktree = undefined
      const warnings = await cleanupWorktree({ worktree }, { deleteBranch: true })
      persist()
      return { kind: 'failed', taskId: task.taskId, code: 'PRECONDITION_FAILED', message: `session creation failed: ${String(error?.message ?? error)}`, warnings }
    }
    const sessionId = textOf(created?.sessionId ?? created?.id ?? created?.value?.sessionId, 200)
    if (sessionId === '') {
      task.starting = false
      task.worktree = undefined
      await cleanupWorktree({ worktree }, { deleteBranch: true })
      persist()
      return { kind: 'failed', taskId: task.taskId, code: 'PRECONDITION_FAILED', message: 'session creation returned no session id' }
    }
    task.sessionId = sessionId
    task.starting = true
    task.startedAt = nowIso()
    task.queued = false
    task.queueReason = null
    touchTask(task)
    persist()

    const warnings = []
    const workspaceObject = workspaceOf(workspaceId)
    if (workspaceObject?.attachSession !== undefined) {
      try { await workspaceObject.attachSession(sessionId) } catch (error) { warnings.push(`workspace attach failed: ${String(error?.message ?? error)}`) }
    }

    let launched = false
    if (typeof control?.action === 'function') {
      try {
        await hub.sync(exec, { force: true })
      } catch { /* launch preflight will report */ }
      const configureSteps = []
      const budgetArgs = {}
      const taskBudget = task.budget ?? {}
      for (const key of ['maxTurns', 'maxTokens', 'maxToolCalls', 'maxCost', 'onExceeded']) {
        if (taskBudget[key] !== undefined) budgetArgs[key] = taskBudget[key]
      }
      if (Object.keys(budgetArgs).length > 0) configureSteps.push(['set_budget', budgetArgs])
      for (const [stage, route] of Object.entries(task.modelRoutes ?? {})) {
        if (route && route.provider && route.model) configureSteps.push(['set_model_policy', { stage, provider: route.provider, model: route.model, ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}), ...(route.fallback ? { fallback: route.fallback } : {}) }])
      }
      if (task.validateContract && Object.keys(task.validateContract).length > 0) configureSteps.push(['set_contract', { stage: 'VALIDATE', ...task.validateContract }])
      let configError
      for (const [action, args] of configureSteps) {
        const result = await control.action(hub, sessionId, action, args, exec)
        if (result?.ok === false) { configError = `${action}: ${result.message ?? result.code}`; break }
      }
      if (configError !== undefined) {
        task.starting = false
        task.launchError = configError
        task.archivedAt = nowIso()
        task.archiveReason = `launch configuration failed: ${configError}`
        touchTask(task)
        persist()
        await recordOrchestratorEvent(hub, board, {
          key: `launch_failed:${task.taskId}:config:${configError}`,
          kind: 'launch_failed',
          taskId: task.taskId,
          title: task.title,
          message: `pipeline configuration failed: ${configError}`,
          suggestion: 'Inspect the task budget, model routes and VALIDATE contract configuration, then fix them and create a replacement or retry the task.',
        }, { notify: shouldNotifyOrchestrator(board), exec })
        return { kind: 'failed', taskId: task.taskId, code: 'PRECONDITION_FAILED', message: `pipeline configuration failed: ${configError}`, sessionId, warnings }
      }
      let launchArgs = {
        goal: task.goal || task.title,
        mode: task.mode ?? board.defaults.mode ?? 'orchestrate',
        template: task.template ?? board.defaults.template ?? 'coding',
      }
      if (task.role) launchArgs.role = task.role
      if (Array.isArray(task.requires) && task.requires.length > 0) launchArgs.requires = task.requires
      launchArgs.instruction = await instructionFor(hub, task, board, exec)
      let launchResult
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (attempt > 0) {
          await new Promise(resolve => setTimeout(resolve, 120))
          try { await hub.sync(exec, { force: true }) } catch { /* retry */ }
        }
        launchResult = await control.action(hub, sessionId, 'launch', launchArgs, exec)
        if (launchResult?.ok !== false) break
        if (launchResult.code !== 'PRECONDITION_FAILED' && launchResult.code !== 'NOT_FOUND' && launchResult.code !== 'CONFLICT') break
      }
      if (launchResult?.ok === false) {
        task.starting = false
        task.launchError = `${launchResult.code ?? 'FAILED'}: ${launchResult.message ?? 'launch failed'}`
        task.archivedAt = nowIso()
        task.archiveReason = `pipeline launch failed: ${task.launchError}`
        touchTask(task)
        persist()
        await recordOrchestratorEvent(hub, board, {
          key: `launch_failed:${task.taskId}:${task.launchError}`,
          kind: 'launch_failed',
          taskId: task.taskId,
          title: task.title,
          message: `pipeline launch failed: ${task.launchError}`,
          suggestion: 'Diagnose why the pipeline launch was refused and create a repair task or adjust dependencies before retrying.',
        }, { notify: shouldNotifyOrchestrator(board), exec })
        return { kind: 'failed', taskId: task.taskId, code: launchResult.code ?? 'PRECONDITION_FAILED', message: `pipeline launch failed: ${task.launchError}`, sessionId, warnings }
      }
      launched = true
    } else {
      warnings.push('pipeline control is not mounted; session was created without a pipeline launch')
    }

    task.starting = false
    task.launched = launched
    touchTask(task)
    persist()
    return { kind: 'started', taskId: task.taskId, sessionId, worktree, launched, warnings }
  }

  const promoteWorkspaceUnlocked = async (hub, workspaceId, exec, { only = undefined } = {}) => {
    const board = ensureBoard(workspaceId)
    const started = []
    const queued = []
    const failed = []
    let pausedResult
    const cards = cardsForWorkspace(hub, workspaceId, board)
    const budget = budgetStatus(board, cards)
    const nowMs = Date.now()
    if (boardTimeOf(board, nowMs).passed || cards.some(card => !card.legacy && taskTimeOf(card.task, nowMs).overdue)) {
      const enforced = await enforceTimeConstraintsUnlocked(hub, workspaceId, exec)
      if (enforced.paused && (enforced.timedOut.length > 0 || enforced.boardDeadlineReached)) {
        pausedResult = { paused: true, reason: 'deadline', timedOut: enforced.timedOut, boardDeadlineReached: enforced.boardDeadlineReached }
      }
    }
    if (budget.exceeded && board.paused !== true && board.emergencyStopped !== true) {
      const paused = await autoPauseUnlocked(hub, workspaceId, exec)
      pausedResult = { paused, reason: 'budget' }
    }
    if (board.paused === true || board.emergencyStopped === true) {
      // Keep every dependency-ready task visible as queued while the board is
      // paused, with the reason that is holding it.
      const boardDeadlinePassed = boardTimeOf(board, nowMs).passed
      for (const task of taskList(workspaceId)) {
        if (task.sessionId || task.mergedAt || task.archivedAt) continue
        if (only !== undefined && only.size > 0 && !only.has(task.taskId)) continue
        if (task.planId && task.planApproved !== true) continue
        const deps = depsOf(task, edgeList(workspaceId))
        if (!deps.allDone) continue
        const overdue = taskTimeOf(task, nowMs).overdue
        const reason = budget.exceeded ? 'budget' : (boardDeadlinePassed || overdue ? 'deadline' : 'paused')
        if (task.queued !== true || task.queueReason !== reason) {
          task.queued = true
          task.queueReason = reason
          touchTask(task)
          queued.push({ taskId: task.taskId, reason })
        }
      }
      persist()
      return { started, queued, failed, paused: true, pauseReason: board.pauseReason ?? null, ...(pausedResult === undefined ? {} : { autoPaused: pausedResult }) }
    }
    const sorted = taskList(workspaceId)
      .filter(task => !task.sessionId && !task.mergedAt && !task.archivedAt && task.starting !== true)
      .sort((a, b) => {
        const dueA = taskTimeOf(a, nowMs).dueMs
        const dueB = taskTimeOf(b, nowMs).dueMs
        const edfA = dueA === null ? Number.POSITIVE_INFINITY : dueA
        const edfB = dueB === null ? Number.POSITIVE_INFINITY : dueB
        return (edfA - edfB) || (intOf(b.priority, 0) - intOf(a.priority, 0)) || String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''))
      })
    for (const task of sorted) {
      if (only !== undefined && only.size > 0 && !only.has(task.taskId)) continue
      if (task.planId && task.planApproved !== true) continue
      const edges = edgeList(workspaceId)
      const deps = depsOf(task, edges)
      if (!deps.allDone) continue
      const eligible = board.autopilot === true || task.queued === true || deps.incoming.length > 0 || task.planApproved === true
      if (!eligible) continue
      const result = await beginStart(hub, workspaceId, task, { auto: true, exec })
      if (result.kind === 'started') started.push(result)
      else if (result.kind === 'queued') queued.push({ taskId: result.taskId, reason: result.reason })
      else if (result.kind === 'failed') failed.push({ taskId: result.taskId, code: result.code, message: result.message })
    }
    persist()
    return { started, queued, failed, ...(pausedResult === undefined ? {} : { autoPaused: pausedResult }) }
  }

  const promoteWorkspace = async (hub, workspaceId, exec, opts = {}) => exclusive(workspaceId, () => promoteWorkspaceUnlocked(hub, workspaceId, exec, opts))

  const scheduleReconcile = (hub, workspaceId) => {
    if (autoReconcile !== true || runtime.disposing === true || runtime.reconcileTimers.has(workspaceId)) return
    const timer = later(() => {
      runtime.reconcileTimers.delete(workspaceId)
      promoteWorkspace(hub, workspaceId, {}).catch(() => {})
    })
    if (timer !== undefined) runtime.reconcileTimers.set(workspaceId, timer)
  }

  // ── board plumbing ─────────────────────────────────────────────────────
  const boardStatus = (hub, workspaceId, board, cards) => {
    const columns = Object.fromEntries(COLUMNS.map(column => [column, 0]))
    const taskIdsByColumn = Object.fromEntries(COLUMNS.map(column => [column, []]))
    for (const card of cards) {
      const column = card.summary.column
      columns[column] += 1
      taskIdsByColumn[column].push(card.task.taskId)
    }
    const budget = budgetStatus(board, cards)
    const nowMs = Date.now()
    const timePolicy = normalizeTimePolicy(board.timePolicy ?? {})
    const boardTime = boardTimeOf({ timePolicy }, nowMs)
    const timeSummary = {
      deadlineAt: timePolicy.deadlineAt,
      deadlinePassed: boardTime.passed,
      remainingMs: boardTime.passed ? 0 : (boardTime.deadlineMs === null ? null : boardTime.deadlineMs - nowMs),
      overdue: [],
      timedOut: [],
    }
    for (const card of cards) {
      if (card.legacy) continue
      const task = card.task
      if (task.mergedAt || task.archivedAt) continue
      const time = taskTimeOf(task, nowMs)
      const item = { taskId: task.taskId, dueAt: time.dueAt, remainingMs: time.remainingMs, overdueMs: time.overdueMs, timedOut: time.timedOut }
      if (time.timedOut) timeSummary.timedOut.push(item)
      if (time.overdue) timeSummary.overdue.push(item)
    }
    refreshPlanCompletion(hub, board)
    const plan = planSummary(board)
    const metrics = dagMetrics(taskList(workspaceId), edgeList(workspaceId))
    const route = orchestratorRoute(modelRouting, board.metaOrchestratorModel)
    const sessionId = board.metaOrchestratorSessionId ?? null
    const planRecord = isRecord(board.plan) ? board.plan : null
    const metaStatus = sessionId === null
      ? 'unbound'
      : planRecord?.status === 'planning'
        ? 'planning'
        : planRecord?.status === 'pending'
          ? 'awaiting_approval'
          : planRecord?.status === 'completed'
            ? 'finished'
            : planRecord?.status === 'approved' || planRecord?.status === 'auto_started'
            ? 'running'
            : board.metaOrchestratorLastError
              ? 'error'
              : 'ready'
    return {
      workspaceId,
      title: workspaceOf(workspaceId)?.title ?? workspaceId,
      path: workspaceOf(workspaceId)?.path ?? null,
      wipLimit: board.wipLimit,
      wipCount: wipCountOf(cards),
      autopilot: board.autopilot === true,
      paused: board.paused === true,
      pausedAt: board.pausedAt ?? null,
      pausedBy: board.pausedBy ?? null,
      pauseReason: board.pauseReason ?? null,
      emergencyStopped: board.emergencyStopped === true,
      emergencyStoppedAt: board.emergencyStoppedAt ?? null,
      budgetPaused: board.budgetPaused === true,
      timePaused: board.timePaused === true,
      timePolicy,
      time: timeSummary,
      columns,
      taskIdsByColumn,
      taskCount: cards.length,
      explicitTaskCount: cards.filter(card => !card.legacy).length,
      legacyTaskCount: cards.filter(card => card.legacy).length,
      budget,
      defaults: clone(board.defaults),
      workspaceBudget: { ...board.workspaceBudget },
      plan,
      metaOrchestrator: {
        sessionId,
        bound: sessionId !== null,
        status: metaStatus,
        model: route === null ? null : { provider: route.provider, model: route.model, ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }), source: route.source },
        routeSource: route?.source ?? null,
        overrideModel: board.metaOrchestratorModel === null || board.metaOrchestratorModel === undefined ? null : clone(board.metaOrchestratorModel),
        lastGoal: board.metaOrchestratorLastGoal ?? null,
        lastRequestAt: board.metaOrchestratorLastRequestAt ?? null,
        lastError: board.metaOrchestratorLastError ?? null,
        heartbeatAt: board.metaOrchestratorHeartbeatAt ?? null,
        planningSince: planRecord?.status === 'planning'
          ? (board.metaOrchestratorHeartbeatAt ?? board.metaOrchestratorLastRequestAt ?? planRecord.requestedAt ?? null)
          : null,
        stallMs: orchestratorStallMs,
        usage: orchestratorUsageOf(board),
      },
      orchestratorEvents: clone(board.orchestratorEvents ?? []),
      criticalPath: metrics.criticalPath,
      maxParallelism: metrics.maxParallelism,
      dagOrder: metrics.order,
      updatedAt: board.updatedAt ?? null,
      createdAt: board.createdAt ?? null,
    }
  }

  const boardSpec = board => ({
    workspaceId: board.workspaceId,
    wipLimit: board.wipLimit,
    autopilot: board.autopilot === true,
    defaults: clone(board.defaults),
    workspaceBudget: { ...board.workspaceBudget },
    timePolicy: normalizeTimePolicy(board.timePolicy ?? {}),
    budgetBaseline: clone(board.budgetBaseline),
    metaOrchestratorSessionId: board.metaOrchestratorSessionId ?? null,
    metaOrchestratorModel: board.metaOrchestratorModel === null || board.metaOrchestratorModel === undefined ? null : clone(board.metaOrchestratorModel),
  })

  const boardMatter = (hub, workspaceId, board = ensureBoard(workspaceId)) => {
    const cards = cardsForWorkspace(hub, workspaceId, board)
    return {
      uri: makeUri('workspace_board', workspaceId),
      kind: 'dsh/workspace_board',
      id: workspaceId,
      label: `Workspace board · ${workspaceOf(workspaceId)?.title ?? workspaceId}`,
      tags: ['dsh', 'workspace', 'board'],
      traits: ['Describable', 'Configurable', 'Container'],
      spec: boardSpec(board),
      status: boardStatus(hub, workspaceId, board, cards),
      meta: meta('workspace-board', { version: 1, lifecycle: 'ready' }),
      relations: [{ role: 'belongs_to', uri: makeUri('workspace', workspaceId) }],
    }
  }

  const taskSpec = (task, board) => ({
    workspaceId: task.workspaceId,
    title: task.title,
    goal: task.goal,
    template: task.template ?? board.defaults.template,
    mode: task.mode ?? board.defaults.mode,
    role: task.role ?? board.defaults.role,
    requires: task.requires ?? board.defaults.requires ?? [],
    priority: intOf(task.priority, 0),
    estimate: Number(task.estimate) || 0,
    createdBy: task.createdBy ?? 'human',
    budget: task.budget ?? board.defaults.budget ?? {},
    modelRoutes: task.modelRoutes ?? board.defaults.modelRoutes ?? {},
    timeoutMs: Number(task.timeoutMs) > 0 ? Math.trunc(Number(task.timeoutMs)) : 0,
    deadlineAt: task.deadlineAt ?? null,
  })

  const taskMatter = (card, board) => {
    const task = card.task
    return {
      uri: makeUri('task_card', task.taskId),
      kind: 'dsh/task_card',
      id: task.taskId,
      label: task.title,
      tags: ['dsh', 'workspace', 'task', card.summary.column, ...(task.legacy ? ['legacy'] : [])],
      traits: ['Describable', 'Configurable'],
      spec: task.legacy ? { workspaceId: task.workspaceId, title: task.title, goal: task.goal, legacy: true } : taskSpec(task, board),
      status: card.summary,
      meta: meta('workspace-board', {
        version: 1,
        lifecycle: task.mergedAt || task.archivedAt || card.pipe?.terminated === true ? 'retired' : 'ready',
        ...(task.legacy ? { quality: 'good' } : {}),
      }),
      relations: [
        { role: 'belongs_to', uri: makeUri('workspace_board', task.workspaceId) },
        ...(task.sessionId ? [{ role: 'runs', uri: makeUri('pipeline', task.legacy ? task.rootSessionId : task.sessionId) }] : []),
      ],
    }
  }

  const edgeMatter = edge => ({
    uri: makeUri('task_edge', edge.edgeId),
    kind: 'dsh/task_edge',
    id: edge.edgeId,
    label: `${edge.fromTaskId} → ${edge.toTaskId}`,
    tags: ['dsh', 'workspace', 'dependency'],
    traits: ['Describable', 'Configurable'],
    spec: {
      workspaceId: edge.workspaceId,
      fromTaskId: edge.fromTaskId,
      toTaskId: edge.toTaskId,
      handoffContract: clone(edge.handoffContract ?? { deliverables: [], verifyCriteria: [] }),
    },
    status: {
      edgeId: edge.edgeId,
      workspaceId: edge.workspaceId,
      fromTaskId: edge.fromTaskId,
      toTaskId: edge.toTaskId,
      locked: edge.handoffContract?.lockedBy !== undefined,
      lockedBy: edge.handoffContract?.lockedBy ?? null,
      lockedAt: edge.handoffContract?.lockedAt ?? null,
      createdBy: edge.createdBy ?? 'human',
      createdAt: edge.createdAt ?? null,
      updatedAt: edge.updatedAt ?? null,
    },
    meta: meta('workspace-board', { version: 1, lifecycle: 'ready' }),
    relations: [
      { role: 'upstream', uri: makeUri('task_card', edge.fromTaskId) },
      { role: 'downstream', uri: makeUri('task_card', edge.toTaskId) },
    ],
  })

  // ── action implementations ─────────────────────────────────────────────
  const applyConfigureUnlocked = async (hub, workspaceId, patch, exec) => {
    const board = ensureBoard(workspaceId)
    if (!isRecord(patch)) throw invalid('configure requires an object patch')
    const changed = []
    if (patch.wipLimit !== undefined) {
      const value = Number(patch.wipLimit)
      if (!Number.isInteger(value) || value < 1 || value > MAX_WIP) throw invalid(`wipLimit must be an integer between 1 and ${MAX_WIP}`)
      if (board.wipLimit !== value) { board.wipLimit = value; changed.push('wipLimit') }
    }
    if (patch.autopilot !== undefined) {
      if (typeof patch.autopilot !== 'boolean') throw invalid('autopilot must be a boolean')
      if (board.autopilot !== patch.autopilot) { board.autopilot = patch.autopilot; changed.push('autopilot') }
    }
    if (patch.workspaceBudget !== undefined) {
      const next = normalizeWorkspaceBudget(patch.workspaceBudget, board.workspaceBudget)
      if (next.maxCost !== board.workspaceBudget.maxCost || next.maxFreshTokens !== board.workspaceBudget.maxFreshTokens) {
        board.workspaceBudget = next
        changed.push('workspaceBudget')
      }
    }
    if (patch.defaults !== undefined) {
      if (!isRecord(patch.defaults)) throw invalid('defaults must be an object')
      if (patch.defaults.template !== undefined && !TEMPLATES.includes(String(patch.defaults.template))) {
        throw invalid(`defaults.template must be one of ${TEMPLATES.join(', ')}`)
      }
      if (patch.defaults.mode !== undefined && !MODES.includes(String(patch.defaults.mode))) {
        throw invalid(`defaults.mode must be one of ${MODES.join(', ')}`)
      }
      const next = boardDefaults({ ...board.defaults, ...patch.defaults })
      // Replace only the keys explicitly provided so partial defaults merge predictably.
      for (const key of Object.keys(board.defaults)) if (!(key in patch.defaults)) next[key] = board.defaults[key]
      board.defaults = next
      changed.push('defaults')
    }
    if (patch.timePolicy !== undefined) {
      const next = normalizeTimePolicy(patch.timePolicy, board.timePolicy ?? {})
      if (JSON.stringify(next) !== JSON.stringify(board.timePolicy ?? {})) {
        board.timePolicy = next
        changed.push('timePolicy')
      }
    }
    if (patch.metaOrchestratorSessionId !== undefined) {
      const raw = patch.metaOrchestratorSessionId
      let next = null
      if (raw !== null && raw !== false && raw !== '') {
        if (typeof raw !== 'string') throw invalid('metaOrchestratorSessionId must be a non-empty string or null')
        next = textOf(raw, 200)
        if (next === '') throw invalid('metaOrchestratorSessionId must be a non-empty string or null')
      }
      if ((board.metaOrchestratorSessionId ?? null) !== next) {
        const previous = board.metaOrchestratorSessionId
        if (typeof previous === 'string' && previous !== '' && !board.orchestratorSessions.includes(previous)) board.orchestratorSessions.push(previous)
        board.metaOrchestratorSessionId = next
        if (next !== null && !board.orchestratorSessions.includes(next)) board.orchestratorSessions.push(next)
        changed.push('metaOrchestratorSessionId')
      }
    }
    if (patch.metaOrchestratorModel !== undefined) {
      const next = cleanOrchestratorModel(patch.metaOrchestratorModel)
      if (JSON.stringify(next) !== JSON.stringify(board.metaOrchestratorModel ?? null)) { board.metaOrchestratorModel = next; changed.push('metaOrchestratorModel') }
    }
    if (patch.resetBudgetUsed === true) {
      const cards = cardsForWorkspace(hub, workspaceId, board)
      let costUsed = 0
      let freshTokensUsed = 0
      for (const card of cards) {
        const b = card.pipe?.budget
        if (!isRecord(b)) continue
        costUsed += Number(b.costUsed) || 0
        freshTokensUsed += Number(b.freshTokensUsed) || 0
      }
      const orchestrator = orchestratorUsageOf(board)
      costUsed += orchestrator.costUsed
      freshTokensUsed += orchestrator.freshTokensUsed
      board.budgetBaseline = { costUsed: round6(costUsed), freshTokensUsed: Math.max(0, freshTokensUsed) }
      changed.push('budgetBaseline')
    }
    if (changed.length > 0) {
      touchBoard(board)
      persist()
    }
    const cards = cardsForWorkspace(hub, workspaceId, board)
    return { changed, board: boardStatus(hub, workspaceId, board, cards), spec: boardSpec(board) }
  }

  const applyConfigure = async (hub, workspaceId, patch, exec) => {
    const workspace = workspaceOf(workspaceId)
    if (workspace === undefined && workspaces().length > 0 && state.boards[workspaceId] === undefined) {
      throw Object.assign(new Error(`workspace ${workspaceId} is not registered`), { boardCode: 'NOT_FOUND' })
    }
    return exclusive(workspaceId, () => applyConfigureUnlocked(hub, workspaceId, patch, exec))
  }

  const startTaskPublic = async (hub, taskId, exec) => {
    const task = state.tasks[taskId]
    if (task === undefined) return fail('NOT_FOUND', `task ${taskId} does not exist`)
    const result = await exclusive(task.workspaceId, () => beginStart(hub, task.workspaceId, task, { auto: false, exec }))
    if (result.kind === 'failed') return fail(result.code, result.message, { details: result.details, retryable: result.code === 'CONFLICT' })
    return ok(result)
  }

  const closeTaskSessions = sessionId => {
    const controller = controllerOf()
    if (typeof controller?.close !== 'function' || typeof sessionId !== 'string' || sessionId === '') return
    const ids = new Set([sessionId])
    try {
      for (const agent of agentsOf()?.list?.() ?? []) {
        const id = String(agent?.session?.id ?? agent?.id ?? '')
        const parent = agent?.session?.header?.parentSession
        if (id !== '' && parent === sessionId) ids.add(id)
      }
    } catch { /* closing is best effort */ }
    for (const id of ids) {
      try { controller.close({ sessionId: id }) } catch { /* already closed */ }
    }
  }

  const acceptAndMerge = async (hub, taskId, exec) => {
    const initial = state.tasks[taskId]
    if (initial === undefined) return fail('NOT_FOUND', `task ${taskId} does not exist`)
    const workspaceId = initial.workspaceId
    const merged = await exclusive(workspaceId, async () => {
      const task = state.tasks[taskId]
      const board = ensureBoard(workspaceId)
      if (task.mergedAt) return { ok: true, alreadyMerged: true, taskId, mergeCommit: task.worktree?.mergeCommit ?? null, sessionId: task.sessionId ?? null }
      if (task.archivedAt) return { ok: false, code: 'PRECONDITION_FAILED', message: 'task is already archived' }
      if (!task.sessionId) return { ok: false, code: 'PRECONDITION_FAILED', message: 'task has not started; there is nothing to merge' }
      if (typeof control?.action === 'function') {
        try { await hub.sync(exec, { force: true }) } catch { /* inspect best effort */ }
      }
      const pipe = pipeStatusOf(hub, task.sessionId)
      if (pipe?.terminated === true) return { ok: false, code: 'PRECONDITION_FAILED', message: 'the pipeline is already terminated; the task is archived and cannot be merged' }
      if (isRecord(pipe) && pipe.validation?.verdict !== 'pass') {
        const verdict = pipe.validation?.verdict ?? null
        const round = Math.max(0, intOf(pipe.validation?.round, 0))
        if (verdict === 'send_back') {
          await recordOrchestratorEvent(hub, board, {
            key: `validation_failed:${taskId}:${round}`,
            kind: 'validation_failed',
            taskId,
            title: task.title,
            message: `VALIDATE sent the task back on round ${round || 1}${pipe.validation?.note ? `: ${textOf(pipe.validation.note, 500)}` : ''}`,
            suggestion: 'Review the failed validation and add a repair task or rework plan; accept_and_merge stays a human-only decision.',
            ...(round > 0 ? { round } : {}),
          }, { notify: shouldNotifyOrchestrator(board), exec })
          if (round >= 2) {
            await recordOrchestratorEvent(hub, board, {
              key: `rework_needed:${taskId}:${round}`,
              kind: 'rework_needed',
              taskId,
              title: task.title,
              message: `task is on rework round ${round}; repeated send-backs suggest the approach needs adjustment`,
              suggestion: 'Suggest corrective tasks, a tighter handoff contract or a re-scoped dependency before the next accepted merge.',
              round,
            }, { notify: shouldNotifyOrchestrator(board), exec })
          }
        } else if (round >= 2) {
          await recordOrchestratorEvent(hub, board, {
            key: `rework_needed:${taskId}:${round}`,
            kind: 'rework_needed',
            taskId,
            title: task.title,
            message: `task is on rework round ${round}; repeated send-backs suggest the approach needs adjustment`,
            suggestion: 'Suggest corrective tasks, a tighter handoff contract or a re-scoped dependency before the next accepted merge.',
            round,
          }, { notify: shouldNotifyOrchestrator(board), exec })
        }
        return { ok: false, code: 'PRECONDITION_FAILED', message: 'validation has not passed yet; accept_and_merge requires a VALIDATE verdict of "pass"', details: { verdict } }
      }
      const warnings = []
      const wt = task.worktree
      let mergeCommit
      if (isRecord(wt) && wt.mode === 'worktree') {
        if (!wt.repoRoot || !wt.branch || !wt.path) return { ok: false, code: 'PRECONDITION_FAILED', message: 'worktree metadata is incomplete; cannot merge' }
        const status = await git(wt.repoRoot, ['status', '--porcelain'])
        if (!status.ok) return { ok: false, code: 'PRECONDITION_FAILED', message: `cannot inspect main worktree: ${status.stderr || status.stdout}` }
        if (status.stdout !== '') {
          return { ok: false, code: 'PRECONDITION_FAILED', message: 'main worktree has uncommitted changes; commit or stash them before merging', details: { dirty: status.stdout.split('\n').slice(0, 12) } }
        }
        const current = await git(wt.repoRoot, ['symbolic-ref', '--short', 'HEAD'])
        if (!current.ok || current.stdout !== wt.baseBranch) {
          return { ok: false, code: 'PRECONDITION_FAILED', message: `main worktree is not on the base branch "${wt.baseBranch}"`, details: { current: current.ok ? current.stdout : null, baseBranch: wt.baseBranch } }
        }
        const result = await git(wt.repoRoot, ['merge', '--no-ff', '--no-edit', wt.branch])
        if (!result.ok) {
          const conflicts = await git(wt.repoRoot, ['diff', '--name-only', '--diff-filter=U'])
          const conflictFiles = conflicts.stdout.split('\n').map(line => line.trim()).filter(Boolean)
          await git(wt.repoRoot, ['merge', '--abort'])
          wt.status = 'conflict'
          wt.conflictFiles = conflictFiles
          wt.mergeAttempts = intOf(wt.mergeAttempts, 0) + 1
          wt.lastConflictAt = nowIso()
          touchTask(task)
          persist()
          await recordOrchestratorEvent(hub, board, {
            key: `merge_conflict:${taskId}:${wt.mergeAttempts}:${wt.lastConflictAt}`,
            kind: 'merge_conflict',
            taskId,
            title: task.title,
            message: `merge of ${wt.branch} into ${wt.baseBranch} conflicted${conflictFiles.length > 0 ? ` (${conflictFiles.slice(0, 12).join(', ')})` : ''}; the merge was aborted`,
            suggestion: 'Create a repair task for the conflicting change or adjust dependencies so the merge can be retried; a human still presses accept_and_merge.',
          }, { notify: shouldNotifyOrchestrator(board), exec })
          return {
            ok: false,
            code: 'CONFLICT',
            message: `merge of ${wt.branch} into ${wt.baseBranch} conflicted; the merge was aborted and the task was not archived`,
            details: { conflictFiles, branch: wt.branch, baseBranch: wt.baseBranch, stderr: (result.stderr || result.stdout).slice(0, 2000) },
            retryable: false,
            hint: 'Resolve the conflict manually (merge the branch in the workspace), then press accept again or archive the task.',
          }
        }
        mergeCommit = (await git(wt.repoRoot, ['rev-parse', 'HEAD'])).stdout
        wt.status = 'merged'
        wt.mergeCommit = mergeCommit
        wt.mergedAt = nowIso()
        wt.conflictFiles = []
      } else {
        if (isRecord(wt)) { wt.status = 'merged'; wt.mergedAt = nowIso() }
      }
      task.mergedAt = nowIso()
      task.archivedAt = nowIso()
      task.queued = false
      task.queueReason = null
      touchTask(task)
      persist()
      let terminated = false
      if (isRecord(pipe) && pipe.terminated !== true && typeof control?.action === 'function' && task.sessionId) {
        const stop = await control.action(hub, task.sessionId, 'terminate', { reason: 'accepted and merged' }, exec)
        if (stop?.ok === false) warnings.push(`pipeline terminate failed: ${stop.message ?? stop.code}`)
        else terminated = true
      }
      closeTaskSessions(task.sessionId)
      if (isRecord(wt) && wt.mode === 'worktree') {
        const cleanupWarnings = await cleanupWorktree(task, { deleteBranch: true })
        warnings.push(...cleanupWarnings)
      } else if (isRecord(wt)) {
        wt.cleaned = true
        wt.cleanedAt = nowIso()
      }
      touchTask(task)
      persist()
      return { ok: true, taskId, workspaceId, merged: true, mergeCommit: mergeCommit ?? null, worktree: clone(task.worktree), terminated, warnings }
    })
    if (merged.ok === false) return fail(merged.code, merged.message, { details: merged.details, retryable: merged.retryable, hint: merged.hint })
    const { ok: _ok, ...data } = merged
    let downstream
    try { downstream = await promoteWorkspace(hub, workspaceId, exec) } catch { downstream = { started: [], queued: [], failed: [] } }
    const board = state.boards[workspaceId]
    if (isRecord(board)) refreshPlanCompletion(hub, board)
    return ok({ ...data, downstream })
  }

  const archiveTask = async (hub, taskId, args, exec) => {
    const initial = state.tasks[taskId]
    if (initial === undefined) return fail('NOT_FOUND', `task ${taskId} does not exist`)
    const workspaceId = initial.workspaceId
    const archived = await exclusive(workspaceId, async () => {
      const task = state.tasks[taskId]
      if (task.archivedAt && !task.mergedAt) return { ok: true, alreadyArchived: true, taskId, sessionId: task.sessionId ?? null }
      if (task.mergedAt) return { ok: true, alreadyArchived: true, merged: true, taskId, sessionId: task.sessionId ?? null }
      const warnings = []
      const board = ensureBoard(workspaceId)
      let terminated = false
      if (task.jobId && typeof schedulerOf()?.kill === 'function') {
        try { schedulerOf().kill(task.jobId, textOf(args?.reason, 500) || 'archived from workspace board') } catch { /* already settled */ }
        terminated = true
      }
      if (task.sessionId && typeof control?.action === 'function') {
        let pipe
        try { await hub.sync(exec, { force: true }) } catch { /* inspect best effort */ }
        pipe = pipeStatusOf(hub, task.sessionId)
        if (isRecord(pipe) && pipe.terminated !== true) {
          const stop = await control.action(hub, task.sessionId, 'terminate', { reason: textOf(args?.reason, 500) || 'archived from workspace board', interrupt: args?.interrupt !== false }, exec)
          if (stop?.ok === false) return { ok: false, code: stop.code ?? 'PRECONDITION_FAILED', message: `pipeline terminate failed: ${stop.message ?? stop.code}` }
          terminated = true
        }
      }
      closeTaskSessions(task.sessionId)
      if (task.worktree !== undefined) {
        const wtWarnings = await archiveWorktree(task, 'archived')
        warnings.push(...wtWarnings)
      }
      task.archivedAt = nowIso()
      task.archiveReason = textOf(args?.reason, 500) || 'archived from workspace board'
      task.queued = false
      task.queueReason = null
      task.starting = false
      touchTask(task)
      persist()
      return { ok: true, taskId, workspaceId, archived: true, terminated, warnings, boardWipLimit: board.wipLimit }
    })
    if (archived.ok === false) return fail(archived.code, archived.message)
    const { ok: _ok, ...data } = archived
    let downstream
    try { downstream = await promoteWorkspace(hub, workspaceId, exec) } catch { downstream = { started: [], queued: [], failed: [] } }
    const board = state.boards[workspaceId]
    if (isRecord(board)) refreshPlanCompletion(hub, board)
    return ok({ ...data, downstream })
  }

  const archiveLegacy = async (hub, taskId, args, exec) => {
    const rootId = taskId.slice('legacy:'.length)
    const pipe = pipeStatusOf(hub, rootId)
    if (!isRecord(pipe)) return fail('NOT_FOUND', `legacy pipeline ${rootId} is not present`)
    if (pipe.terminated === true) return ok({ archived: true, legacy: true, sessionId: rootId, alreadyArchived: true })
    if (typeof control?.action !== 'function') return fail('NOT_SUPPORTED', 'pipeline control is not mounted')
    const result = await control.action(hub, rootId, 'terminate', { reason: textOf(args?.reason, 500) || 'archived from workspace board', interrupt: args?.interrupt !== false }, exec)
    if (result?.ok === false) return fail(result.code ?? 'PRECONDITION_FAILED', `pipeline terminate failed: ${result.message ?? result.code}`)
    return ok({ archived: true, legacy: true, sessionId: rootId, terminated: true })
  }

  const pauseAll = async (hub, workspaceId, args, exec, { auto = false } = {}) => {
    const reason = textOf(args?.reason, 500) || (auto ? 'workspace budget exhausted' : 'paused from workspace board')
    const interrupt = args?.interrupt === true || auto === true
    const board = ensureBoard(workspaceId)
    const paused = []
    const warnings = []
    const cards = cardsForWorkspace(hub, workspaceId, board)
    for (const card of cards) {
      if (!card.task.sessionId || card.legacy) continue
      const pipe = card.pipe
      if (!isRecord(pipe) || pipe.terminated === true || pipe.paused === true) continue
      if (typeof control?.action !== 'function') continue
      const result = await control.action(hub, card.task.sessionId, 'pause', { reason, interrupt }, exec)
      if (result?.ok === false) warnings.push(`${card.task.taskId}: ${result.message ?? result.code}`)
      else paused.push(card.task.sessionId)
    }
    board.paused = true
    board.pausedAt = nowIso()
    board.pausedBy = auto ? 'auto' : 'human'
    board.pauseReason = reason
    board.budgetPaused = auto === true
    board.timePaused = false
    board.emergencyStopped = false
    board.emergencyStoppedAt = null
    touchBoard(board)
    persist()
    return { paused, warnings, pausedAt: board.pausedAt, pauseReason: reason, workspaceId, budgetPaused: board.budgetPaused }
  }

  const resumeAll = async (hub, workspaceId, args, exec) => {
    const board = ensureBoard(workspaceId)
    const cards = cardsForWorkspace(hub, workspaceId, board)
    const timedOutResume = board.timePaused === true
    const budget = budgetStatus(board, cards)
    if (budget.exceeded) {
      return fail('PRECONDITION_FAILED', 'workspace budget is still exhausted; raise the budget or reset its usage before resuming', { details: { budget } })
    }
    const nowMs = Date.now()
    const boardDeadline = boardTimeOf(board, nowMs)
    if (boardDeadline.passed) {
      return fail('PRECONDITION_FAILED', `autopilot deadline ${boardDeadline.deadlineAt} has passed; extend or clear timePolicy.deadlineAt before resuming`, { details: { deadlineAt: boardDeadline.deadlineAt } })
    }
    // A human resume after a timeout pause continues the interrupted work.
    // Restart the timeout window from now so the click is not blocked on a
    // manual timeout edit. A workspace deadline still has to be cleared.
    if (board.timePaused === true) {
      for (const card of cards) {
        if (card.legacy) continue
        const task = card.task
        if (task.mergedAt || task.archivedAt) continue
        const time = taskTimeOf(task, nowMs)
        if (time.timedOut !== true && time.overdue !== true) continue
        if (time.deadlineAt !== null && time.timeoutDueAt !== null && Date.parse(time.deadlineAt) <= Date.parse(time.timeoutDueAt) && Date.parse(time.deadlineAt) <= nowMs) continue
        if (time.timeoutMs > 0 && (time.timedOutKind === 'timeout' || time.deadlineAt === null)) {
          task.timeoutAnchorAt = new Date(nowMs).toISOString()
          delete task.timedOutAt
          delete task.timedOutDueAt
          delete task.timedOutKind
          touchTask(task)
        }
      }
      persist()
    }
    const overdue = cards
      .filter(card => {
        if (card.legacy) return false
        const task = card.task
        if (task.mergedAt || task.archivedAt) return false
        return taskTimeOf(task, nowMs).overdue
      })
      .map(card => {
        const time = taskTimeOf(card.task, nowMs)
        return { taskId: card.task.taskId, dueAt: time.dueAt, overdueMs: time.overdueMs, timedOut: time.timedOut }
      })
    if (overdue.length > 0) {
      return fail('PRECONDITION_FAILED', `tasks are overdue (${overdue.map(item => item.taskId).join(', ')}); extend timeoutMs/deadlineAt, archive them, or clear timePolicy.deadlineAt before resuming`, { details: { overdue } })
    }
    const resumed = []
    const warnings = []
    for (const card of cards) {
      if (!card.task.sessionId || card.legacy) continue
      const pipe = card.pipe
      if (!isRecord(pipe) || pipe.terminated === true || pipe.paused !== true) continue
      if (typeof control?.action !== 'function') continue
      const result = await control.action(hub, card.task.sessionId, 'resume', {}, exec)
      if (result?.ok === false) warnings.push(`${card.task.taskId}: ${result.message ?? result.code}`)
      else resumed.push(card.task.sessionId)
    }
    // Headless timeout kills the one-shot process. Resume has to start the
    // unfinished task again; a pipeline resume alone cannot revive that run.
    const scheduler = schedulerOf()
    for (const card of timedOutResume ? cards : []) {
      const task = card.task
      if (task.scheduler !== 'dsh-headless' || task.mergedAt || task.archivedAt) continue
      if (task.runStatus === 'completed') continue
      if (task.runStatus !== 'killed' && task.runStatus !== 'failed') continue
      if (typeof scheduler?.start !== 'function') continue
      const cwd = task.worktree?.mode === 'worktree' ? task.worktree.path : workspaceOf(workspaceId)?.path
      if (typeof cwd !== 'string' || cwd === '') {
        warnings.push(`${task.taskId}: workspace path is unavailable for the resumed run`)
        continue
      }
      const prior = typeof task.result === 'string' && task.result.trim() !== '' ? task.result.trim().slice(0, 500) : ''
      const prompt = [
        'The previous run of this task was interrupted because its time budget was exceeded.',
        'Continue the same task and finish the original goal. Do not start a different task.',
        `Goal: ${task.goal || task.title}`,
        prior === '' ? '' : `Partial result before the interrupt: ${prior}`,
      ].filter(Boolean).join('\n')
      try {
        const started = await scheduler.start({ prompt, cwd, taskId: task.taskId, label: task.title })
        task.sessionId = started.sessionId
        task.jobId = started.jobId
        task.runStatus = started.status
        task.launchError = null
        task.starting = false
        touchTask(task)
        resumed.push(started.sessionId)
      } catch (error) {
        warnings.push(`${task.taskId}: ${String(error?.message ?? error)}`)
      }
    }
    board.paused = false
    board.pausedAt = null
    board.pausedBy = null
    board.pauseReason = null
    board.emergencyStopped = false
    board.emergencyStoppedAt = null
    board.budgetPaused = false
    board.timePaused = false
    touchBoard(board)
    persist()
    return { resumed, warnings, workspaceId }
  }

  const emergencyStop = async (hub, workspaceId, args, exec) => {
    const board = ensureBoard(workspaceId)
    const reason = textOf(args?.reason, 500) || 'emergency stop from workspace board'
    const paused = []
    const warnings = []
    const cards = cardsForWorkspace(hub, workspaceId, board)
    for (const card of cards) {
      if (!card.task.sessionId || card.legacy) continue
      const pipe = card.pipe
      if (!isRecord(pipe) || pipe.terminated === true || pipe.paused === true) continue
      if (typeof control?.action !== 'function') continue
      const result = await control.action(hub, card.task.sessionId, 'pause', { reason, interrupt: true }, exec)
      if (result?.ok === false) warnings.push(`${card.task.taskId}: ${result.message ?? result.code}`)
      else paused.push(card.task.sessionId)
    }
    board.paused = true
    board.pausedAt = nowIso()
    board.pausedBy = 'human'
    board.pauseReason = reason
    board.emergencyStopped = true
    board.emergencyStoppedAt = nowIso()
    board.budgetPaused = false
    board.timePaused = false
    touchBoard(board)
    persist()
    return { paused, warnings, emergencyStopped: true, pausedAt: board.pausedAt, pauseReason: reason, workspaceId }
  }

  // ── meta-orchestrator planning / events ────────────────────────────────
  const planSummary = board => {
    if (!isRecord(board?.plan)) return null
    const plan = board.plan
    const tasks = (Array.isArray(plan.taskIds) ? plan.taskIds : []).map(id => state.tasks[id]).filter(Boolean)
    const ids = new Set(tasks.map(task => task.taskId))
    const edges = edgeList(board.workspaceId).filter(edge => ids.has(edge.fromTaskId) && ids.has(edge.toTaskId))
    const metrics = dagMetrics(tasks, edges)
    return {
      ...clone(plan),
      pending: plan.status === 'pending',
      taskCount: tasks.length,
      edgeCount: edges.length,
      maxParallelism: metrics.maxParallelism,
      criticalPath: metrics.criticalPath,
    }
  }

  const markPlanApproved = board => {
    const plan = board.plan
    if (!isRecord(plan)) return
    for (const taskId of Array.isArray(plan.taskIds) ? plan.taskIds : []) {
      const task = state.tasks[taskId]
      if (task === undefined) continue
      if (task.planApproved !== true) { task.planApproved = true; touchTask(task) }
    }
  }

  const orchestratorPrompt = (workspaceId, board, plan) => {
    const workspace = workspaceOf(workspaceId)
    return [
      '[Workspace Meta-Orchestrator]',
      `Workspace: ${workspaceId} (${workspace?.title ?? workspaceId})`,
      `Path: ${workspace?.path ?? 'unknown'}`,
      `Plan: ${plan.planId}`,
      `Goal: ${plan.goal}`,
      `Execution mode: ${board.autopilot === true ? 'autopilot (submit_plan starts the first wave immediately)' : 'pending human approval (submit_plan parks the plan for approval)'}`,
      '',
      'You are the workspace Meta-Orchestrator. You do not edit business code and you do not run tasks yourself. Use only the `pm` tool to plan the workspace board.',
      'Task isolation: each task card executes in its own isolated git worktree of this workspace. Write every task goal with repository-relative paths only; never include the workspace base checkout absolute path in a task goal (agents follow literal paths and would bypass their worktrees).',
      `Time policy: ${JSON.stringify(normalizeTimePolicy(board.timePolicy ?? {}))}. Tasks are scheduled earliest-deadline-first; a task that passes its timeoutMs (from start) or deadlineAt is paused and can block resume, and no task starts after timePolicy.deadlineAt. Set timeoutMs (milliseconds) and/or deadlineAt (ISO timestamp) on task cards when the work needs a time bound, and make sure task deadlines are compatible with the board deadline.`,
      'Required steps:',
      'Work in this same turn. After the two list calls, create the task cards immediately. Do not spend a step only describing kinds, and do not write a long plan before the cards exist.',
      '1. Inspect the existing board with `pm({verb:"list",kind:"dsh/task_card",view:"full",limit:200})` and `pm({verb:"list",kind:"dsh/task_edge",view:"full",limit:200})`.',
      '2. Create backlog task cards with `pm({verb:"create",kind:"dsh/task_card",spec:{workspaceId:"<id>",title:"<semantic name>",goal:"<verifiable outcome>",template:"coding|frontend|research",mode:"orchestrate|direct",role:"<role>",priority:<int>,estimate:<number>,timeoutMs:<int ms, optional>,deadlineAt:"<ISO timestamp, optional>",requires:[...],createdBy:"meta_orchestrator"}})` and capture each `data.id`.',
      '3. For every strong ordering dependency create an edge with `pm({verb:"create",kind:"dsh/task_edge",spec:{workspaceId:"<id>",fromTaskId:"<A>",toTaskId:"<B>",handoffContract:{deliverables:["..."],interfaceSpec:"...",verifyCriteria:["..."]}}})` and capture each `data.id` as the edge id. Dependency cycles are rejected.',
      '4. Lock every dependency edge you created with `pm({verb:"invoke",uri:"pm://dsh/task_edge/<edgeId>",action:"lock",args:{}})`; submit_plan rejects unlocked or empty handoff contracts.',
      `5. Finish with \`pm({verb:"invoke",uri:"pm://dsh/workspace_board/${workspaceId}",action:"submit_plan",args:{}})\`.`,
      '6. Reply with an overview: task count, maximum parallelism, the critical path (A → B → C) and the main risks.',
      '',
      'Forbidden (humanOnly or irreversible; never call): start, accept_and_merge, archive, terminate, emergency_stop_all, approve_plan, dismiss_plan. Do not use `pm` for anything outside this plan.',
    ].join('\n').slice(0, 12000)
  }

  const shouldNotifyOrchestrator = board => {
    if (typeof board?.metaOrchestratorSessionId !== 'string' || board.metaOrchestratorSessionId === '') return false
    if (board.autopilot === true) return true
    return board.plan?.status === 'approved' || board.plan?.status === 'auto_started'
  }

  const notifyOrchestrator = async (board, record) => {
    const sessionId = board.metaOrchestratorSessionId
    if (typeof sessionId !== 'string' || sessionId === '' || typeof controllerOf()?.prompt !== 'function') return false
    const text = [
      '[Workspace orchestrator event]',
      `Event: ${record.kind}`,
      `Task: ${record.title ?? 'unknown'} (${record.taskId ?? 'n/a'})`,
      `Detail: ${record.message}`,
      `Suggestion: ${record.suggestion}`,
      '',
      'Review this event and reply with concise advice or board adjustments. You may create repair task cards (createdBy:"meta_orchestrator") or dependency edges via the pm tool; never call humanOnly actions (accept_and_merge, emergency_stop_all, approve_plan, dismiss_plan).',
    ].join('\n').slice(0, 12000)
    try {
      await controllerOf().prompt({ requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] }, new AbortController().signal)
      record.notifiedAt = nowIso()
      return true
    } catch (error) {
      record.notifyError = String(error?.message ?? error).slice(0, 500)
      return false
    }
  }

  const recordOrchestratorEvent = async (hub, board, event, { notify = false, exec = {} } = {}) => {
    const key = event.key ?? `${event.kind}:${event.taskId ?? ''}:${event.round ?? ''}`
    const existing = (board.orchestratorEvents ?? []).find(record => record.key === key)
    if (existing !== undefined) return existing
    const record = {
      eventId: `evt-${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      key,
      kind: event.kind,
      taskId: event.taskId ?? null,
      title: event.title ?? null,
      message: event.message ?? '',
      suggestion: event.suggestion ?? '',
      ...(event.round === undefined ? {} : { round: event.round }),
      at: nowIso(),
      notifiedAt: null,
    }
    board.orchestratorEvents = [...(board.orchestratorEvents ?? []), record].slice(-50)
    touchBoard(board)
    persist()
    if (notify === true) {
      await notifyOrchestrator(board, record)
      persist()
    }
    return record
  }

  /**
   * Converge a stuck `planning` plan: the meta-orchestrator turn already failed
   * but `prompt` does not report it, so the plan would wait forever. A
   * recoverable provider failure (usage limit, deprecated model, transport) is
   * retried once on the live default route; any other failure marks the plan
   * failed with the last error so the UI can offer a retry.
   */
  const reconcileOrchestratorPlan = async (hub, workspaceId) => {
    const board = state.boards[workspaceId]
    if (!isRecord(board) || !isRecord(board.plan) || board.plan.status !== 'planning') return false
    const sessionId = textOf(board.metaOrchestratorSessionId, 200)
    if (sessionId === '') return false
    const failure = orchestratorFailureOf(board)
    if (failure === null) {
      const ended = orchestratorTurnEnd(board)
      const continuedSeq = Number(board.metaOrchestratorContinueSeq)
      const continuations = Number(board.metaOrchestratorContinueCount) || 0
      if (ended !== null && (ended.kind === 'max-tokens' || ended.kind === 'completed')
        && ended.atSeq !== continuedSeq && continuations < 4
        && typeof controllerOf()?.prompt === 'function') {
        board.metaOrchestratorContinueSeq = ended.atSeq
        board.metaOrchestratorContinueCount = continuations + 1
        board.metaOrchestratorLastError = `orchestrator turn ended (${ended.kind}) before submit_plan; continuing the plan`.slice(0, 500)
        touchBoard(board)
        persist()
        try {
          const prompted = await controllerOf().prompt({
            requestId: randomUUID(),
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text: orchestratorContinuePrompt(workspaceId, board, board.plan, ended.kind) }],
          }, new AbortController().signal)
          const actual = textOf(prompted?.sessionId, 200)
          if (actual !== '' && actual !== sessionId) {
            if (!board.orchestratorSessions.includes(sessionId)) board.orchestratorSessions.push(sessionId)
            board.metaOrchestratorSessionId = actual
            if (!board.orchestratorSessions.includes(actual)) board.orchestratorSessions.push(actual)
          }
          board.metaOrchestratorHeartbeatSeq = orchestratorSeqOf(board)
          board.metaOrchestratorHeartbeatAt = nowIso()
          touchBoard(board)
          persist()
        } catch (error) {
          board.plan.status = 'failed'
          board.plan.decidedAt = nowIso()
          board.plan.decidedBy = 'system'
          board.metaOrchestratorLastError = String(error?.message ?? error).slice(0, 500)
          touchBoard(board)
          persist()
        }
        return true
      }
      if (ended !== null && (ended.kind === 'max-tokens' || ended.kind === 'completed') && continuations >= 4 && ended.atSeq !== continuedSeq) {
        const message = `orchestrator stopped before submit_plan after ${continuations} continuations (${ended.kind})`
        board.plan.status = 'failed'
        board.plan.decidedAt = nowIso()
        board.plan.decidedBy = 'system'
        board.metaOrchestratorLastError = message
        touchBoard(board)
        persist()
        return true
      }
      // Progress heartbeat: a live planning turn keeps advancing the session
      // sequence. A turn stalled by a provider quota has no `turn/end` error to
      // read, so the absence of progress is the only failure signal we get.
      const liveSeq = orchestratorSeqOf(board)
      if (liveSeq !== -1 && liveSeq > Number(board.metaOrchestratorHeartbeatSeq ?? -1)) {
        board.metaOrchestratorHeartbeatSeq = liveSeq
        board.metaOrchestratorHeartbeatAt = nowIso()
        touchBoard(board)
        persist()
        return false
      }
      const sinceMs = orchestratorHeartbeatSinceMs(board)
      if (!Number.isFinite(sinceMs)) return false
      const stalledMs = Date.now() - sinceMs
      if (stalledMs < orchestratorStallMs) return false
      const message = `orchestrator produced no progress for ${Math.round(stalledMs / 1000)}s; the plan was abandoned. Retry the goal when the provider is available`.slice(0, 500)
      board.plan.status = 'failed'
      board.plan.decidedAt = nowIso()
      board.plan.decidedBy = 'system'
      board.metaOrchestratorLastError = message
      try {
        await recordOrchestratorEvent(hub, board, {
          key: `orchestrator-stalled:${board.plan.planId}`,
          kind: 'plan_stalled',
          message,
          suggestion: 'Retry the goal, or pick a faster orchestrator model in the orchestrator drawer.',
        })
      } catch { /* event is advisory */ }
      touchBoard(board)
      persist()
      return true
    }
    // A retry already consumed the turn that failed; the same historical
    // `turn/end` must not fail the plan again while the new turn runs.
    const retrySeq = Number(board.metaOrchestratorRetrySeq)
    if (Number.isFinite(retrySeq) && retrySeq >= 0 && failure.atSeq <= retrySeq) return false
    const message = String(failure.message ?? failure.kind).slice(0, 500)
    const configured = orchestratorRoute(modelRouting, board.metaOrchestratorModel)
    const fallback = defaultSelectionRoute()
    const canFallback = board.metaOrchestratorAutoRetry !== true
      && recoverableOrchestratorFailure(failure)
      && fallback !== null
      && (configured === null || fallback.provider !== configured.provider || fallback.model !== configured.model)
    if (canFallback) {
      board.metaOrchestratorAutoRetry = true
      board.metaOrchestratorRetrySeq = failure.atSeq
      // The persisted override accepts only provider/model/reasoningEffort.
      board.metaOrchestratorModel = {
        provider: fallback.provider,
        model: fallback.model,
        ...(fallback.reasoningEffort === undefined ? {} : { reasoningEffort: fallback.reasoningEffort }),
      }
      board.metaOrchestratorLastError = `orchestrator turn failed (${failure.kind}); retrying on ${fallback.provider}/${fallback.model}: ${message}`.slice(0, 500)
      try {
        await recordOrchestratorEvent(hub, board, {
          key: `orchestrator-fallback:${board.plan.planId}`,
          kind: 'plan_fallback',
          message: board.metaOrchestratorLastError,
          suggestion: 'The orchestrator route was replaced by the live default model after a provider failure.',
        })
      } catch { /* event is advisory */ }
      touchBoard(board)
      persist()
      const agent = agentsOf()?.get?.(sessionId)
      if (agent?.model !== undefined && typeof agent.model.select === 'function') {
        try {
          agent.model.select({ provider: fallback.provider, model: fallback.model, ...(fallback.reasoningEffort === undefined ? {} : { reasoningEffort: fallback.reasoningEffort }) })
        } catch { /* select failure surfaces as the next turn error */ }
      }
      try {
        const prompted = await controllerOf().prompt({ requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: orchestratorPrompt(workspaceId, board, board.plan) }] }, new AbortController().signal)
        const actual = textOf(prompted?.sessionId, 200)
        if (actual !== '' && actual !== sessionId) {
          if (!board.orchestratorSessions.includes(sessionId)) board.orchestratorSessions.push(sessionId)
          board.metaOrchestratorSessionId = actual
          if (!board.orchestratorSessions.includes(actual)) board.orchestratorSessions.push(actual)
        }
      } catch (error) {
        board.plan.status = 'failed'
        board.plan.decidedAt = nowIso()
        board.plan.decidedBy = 'system'
        board.metaOrchestratorLastError = String(error?.message ?? error).slice(0, 500)
        touchBoard(board)
        persist()
      }
      return true
    }
    board.plan.status = 'failed'
    board.plan.decidedAt = nowIso()
    board.plan.decidedBy = 'system'
    board.metaOrchestratorLastError = message
    touchBoard(board)
    persist()
    return true
  }

  const enforceTimeConstraintsUnlocked = async (hub, workspaceId, exec = {}) => {
    const board = ensureBoard(workspaceId)
    const nowMs = Date.now()
    const now = nowIso()
    const cards = cardsForWorkspace(hub, workspaceId, board)
    const timedOut = []
    const missed = []
    const warnings = []
    const boardDeadline = boardTimeOf(board, nowMs)

    for (const card of cards) {
      if (card.legacy) continue
      const task = card.task
      if (task.mergedAt || task.archivedAt) continue
      const time = taskTimeOf(task, nowMs)
      if (time.dueMs === null) continue
      if (!task.sessionId && !task.starting) {
        if (nowMs >= time.dueMs && !task.deadlineMissedAt) {
          task.deadlineMissedAt = now
          task.deadlineMissedDueAt = time.dueAt
          queueTask(task, 'deadline')
          missed.push({ taskId: task.taskId, dueAt: time.dueAt })
          await recordOrchestratorEvent(hub, board, {
            kind: 'deadline_missed',
            key: `deadline_missed:${task.taskId}:${time.dueAt}`,
            taskId: task.taskId,
            title: task.title,
            message: `task deadline passed before start (due ${time.dueAt}); it will not start unless extended`,
            suggestion: 'extend timeoutMs/deadlineAt or archive the task before resuming autopilot',
          }, { notify: shouldNotifyOrchestrator(board), exec })
        }
        continue
      }
      const alreadyTimedOut = task.timedOutAt !== undefined && task.timedOutDueAt === time.dueAt
      if (nowMs >= time.dueMs && !alreadyTimedOut) {
        const timeoutDueMs = time.timeoutDueAt === null ? null : Date.parse(time.timeoutDueAt)
        const deadlineMs = time.deadlineAt === null ? null : Date.parse(time.deadlineAt)
        const timeoutSource = timeoutDueMs !== null && (deadlineMs === null || timeoutDueMs <= deadlineMs)
        task.timedOutAt = now
        task.timedOutDueAt = time.dueAt
        task.timedOutKind = timeoutSource ? 'timeout' : 'deadline'
        touchTask(task)
        if (typeof control?.action === 'function') {
          try {
            const result = await control.action(hub, task.sessionId, 'pause', { reason: `task time budget exceeded (due ${time.dueAt})`, interrupt: true }, exec)
            if (result?.ok === false) warnings.push(`${task.taskId}: ${result.message ?? result.code}`)
          } catch (error) {
            warnings.push(`${task.taskId}: ${String(error?.message ?? error)}`)
          }
        }
        timedOut.push({ taskId: task.taskId, dueAt: time.dueAt, kind: task.timedOutKind })
        await recordOrchestratorEvent(hub, board, {
          kind: 'task_timed_out',
          key: `task_timed_out:${task.taskId}:${time.dueAt}`,
          taskId: task.taskId,
          title: task.title,
          message: `task exceeded its ${task.timedOutKind} (due ${time.dueAt}) and was paused`,
          suggestion: 'extend timeoutMs/deadlineAt or archive the task, then resume the board',
        }, { notify: shouldNotifyOrchestrator(board), exec })
      }
    }

    let boardDeadlineReached = false
    if (boardDeadline.passed) {
      boardDeadlineReached = true
      const key = `board_deadline_missed:${boardDeadline.deadlineAt}`
      const already = (board.orchestratorEvents ?? []).some(record => record.key === key)
      if (!already) {
        for (const card of cards) {
          if (card.legacy || !card.task.sessionId) continue
          const pipe = card.pipe
          if (!isRecord(pipe) || pipe.terminated === true || pipe.paused === true) continue
          if (typeof control?.action !== 'function') continue
          try {
            const result = await control.action(hub, card.task.sessionId, 'pause', { reason: `autopilot deadline reached (${boardDeadline.deadlineAt})`, interrupt: true }, exec)
            if (result?.ok === false) warnings.push(`${card.task.taskId}: ${result.message ?? result.code}`)
          } catch (error) {
            warnings.push(`${card.task.taskId}: ${String(error?.message ?? error)}`)
          }
        }
        board.paused = true
        board.pausedAt = now
        board.pausedBy = 'auto'
        board.pauseReason = `autopilot deadline reached: ${boardDeadline.deadlineAt}`
        board.budgetPaused = false
        board.timePaused = true
        board.emergencyStopped = false
        board.emergencyStoppedAt = null
        touchBoard(board)
        await recordOrchestratorEvent(hub, board, {
          kind: 'board_deadline_missed',
          key,
          title: 'Autopilot deadline',
          message: `autopilot deadline ${boardDeadline.deadlineAt} has passed; the board was paused and running pipelines were interrupted`,
          suggestion: 'extend or clear timePolicy.deadlineAt, resolve overdue tasks, then resume the board',
        }, { notify: shouldNotifyOrchestrator(board), exec })
      }
    }

    if (timedOut.length > 0 && board.timePolicy.pauseOnTimeout === true) {
      if (board.paused !== true) {
        board.paused = true
        board.pausedAt = now
        board.pausedBy = 'auto'
        board.pauseReason = `task time budget exceeded: ${timedOut[0].taskId}`
        board.budgetPaused = false
        board.emergencyStopped = false
        board.emergencyStoppedAt = null
      }
      board.timePaused = true
      touchBoard(board)
    }

    persist()
    if (timedOut.length > 0 && board.paused !== true && board.autopilot === true && autoReconcile === true) {
      scheduleReconcile(hub, workspaceId)
    }
    return {
      timedOut,
      missed,
      boardDeadlineReached,
      paused: board.paused === true,
      pausedBy: board.pausedBy ?? null,
      pauseReason: board.pauseReason ?? null,
      timePaused: board.timePaused === true,
      warnings,
    }
  }

  const requestPlan = async (hub, workspaceId, args, exec) => {
    const goal = textOf(args?.goal, 4000)
    if (goal === '') throw invalid('request_plan requires a non-empty goal')
    const board = ensureBoard(workspaceId)
    // A previous dispatch whose orchestrator turn failed must not block the new
    // goal behind an eternal `planning` state.
    try { await reconcileOrchestratorPlan(hub, workspaceId) } catch { /* best effort */ }
    // A human re-dispatching a goal may want to replace the plan that is still
    // waiting for approval (or one whose turn is stuck). Supersede replaces it
    // explicitly instead of making the new goal wait behind an old plan.
    const supersede = args?.supersede === true
    if (isRecord(board.plan) && (board.plan.status === 'planning' || board.plan.status === 'pending')) {
      if (supersede !== true) {
        if (board.plan.status === 'planning') throw conflicted('orchestrator is already preparing a plan for this workspace')
        throw rejected('a plan is waiting for approval; approve or dismiss it before requesting another')
      }
      board.plan.status = 'dismissed'
      board.plan.decidedAt = nowIso()
      board.plan.decidedBy = 'human'
      board.plan.dismissReason = 'superseded by a new goal'
      board.metaOrchestratorHeartbeatSeq = -1
      board.metaOrchestratorHeartbeatAt = null
      touchBoard(board)
      persist()
      try {
        await recordOrchestratorEvent(hub, board, {
          kind: 'plan_superseded',
          message: `the goal was re-dispatched; the previous plan ${board.plan.planId} was abandoned`,
          suggestion: 'The new goal is being decomposed now.',
        })
      } catch { /* event is advisory */ }
    }
    const warnings = []
    let sessionId = board.metaOrchestratorSessionId
    const orchestratorMounted = typeof sessionId === 'string' && sessionId !== ''
      && sessionsOf()?.get?.(sessionId) !== undefined
    if (!orchestratorMounted) {
      const previous = board.metaOrchestratorSessionId
      if (typeof previous === 'string' && previous !== '' && !board.orchestratorSessions.includes(previous)) board.orchestratorSessions.push(previous)
      if (typeof controllerOf()?.create !== 'function') throw rejected('session controller is not mounted')
      const workspace = workspaceOf(workspaceId)
      let created
      try { created = await controllerOf().create({ cwd: workspace?.path }) } catch (error) {
        throw rejected(`orchestrator session creation failed: ${String(error?.message ?? error)}`)
      }
      sessionId = textOf(created?.sessionId ?? created?.id ?? created?.value?.sessionId, 200)
      if (sessionId === '') throw rejected('orchestrator session creation returned no session id')
      board.metaOrchestratorSessionId = sessionId
      if (!board.orchestratorSessions.includes(sessionId)) board.orchestratorSessions.push(sessionId)
      const workspaceObject = workspaceOf(workspaceId)
      if (workspaceObject?.attachSession !== undefined) {
        try { await workspaceObject.attachSession(sessionId) } catch (error) { warnings.push(`workspace attach failed: ${String(error?.message ?? error)}`) }
      }
      try { await hub.sync(exec, { force: true }) } catch { /* best effort */ }
    }
    const route = orchestratorRoute(modelRouting, board.metaOrchestratorModel)
    if (route !== null) {
      const agentsService = agentsOf()
      const agent = agentsService?.get?.(sessionId)
      if (agent?.model !== undefined && typeof agent.model.select === 'function') {
        try {
          agent.model.select({ provider: route.provider, model: route.model, ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }) })
        } catch (error) { warnings.push(`orchestrator model select failed: ${String(error?.message ?? error)}`) }
      } else if (agentsService !== undefined) {
        warnings.push(`orchestrator agent ${sessionId} does not expose model selection`)
      }
    }
    const plan = {
      planId: `plan-${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      status: 'planning',
      goal,
      requestedBy: isHuman(exec) ? 'human' : 'meta_orchestrator',
      requestedAt: nowIso(),
      submittedAt: null,
      decidedAt: null,
      decidedBy: null,
      taskIds: [],
      edgeIds: [],
      summary: null,
    }
    board.plan = plan
    board.metaOrchestratorAutoRetry = false
    board.metaOrchestratorRetrySeq = -1
    board.metaOrchestratorContinueCount = 0
    board.metaOrchestratorContinueSeq = -1
    board.metaOrchestratorLastGoal = goal
    board.metaOrchestratorLastRequestAt = nowIso()
    board.metaOrchestratorLastError = null
    touchBoard(board)
    persist()
    try {
      const prompted = await controllerOf().prompt({ requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: orchestratorPrompt(workspaceId, board, plan) }] }, new AbortController().signal)
      const actual = textOf(prompted?.sessionId, 200)
      if (actual !== '' && actual !== sessionId) {
        if (!board.orchestratorSessions.includes(sessionId)) board.orchestratorSessions.push(sessionId)
        board.metaOrchestratorSessionId = actual
        if (!board.orchestratorSessions.includes(actual)) board.orchestratorSessions.push(actual)
        const workspaceObject = workspaceOf(workspaceId)
        if (workspaceObject?.attachSession !== undefined) {
          try { await workspaceObject.attachSession(actual) } catch (error) { warnings.push(`workspace attach failed: ${String(error?.message ?? error)}`) }
        }
      }
    } catch (error) {
      const message = String(error?.message ?? error)
      plan.status = 'failed'
      plan.decidedAt = nowIso()
      plan.decidedBy = 'system'
      board.metaOrchestratorLastError = message.slice(0, 500)
      board.metaOrchestratorHeartbeatSeq = -1
      board.metaOrchestratorHeartbeatAt = null
      touchBoard(board)
      persist()
      throw rejected(`orchestrator prompt failed: ${message}`)
    }
    board.metaOrchestratorHeartbeatSeq = orchestratorSeqOf(board)
    board.metaOrchestratorHeartbeatAt = nowIso()
    touchBoard(board)
    persist()
    return {
      planId: plan.planId,
      status: 'planning',
      sessionId,
      goal,
      modelRoute: route === null ? null : { provider: route.provider, model: route.model, ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }), source: route.source },
      warnings,
    }
  }

  const submitPlan = async (hub, workspaceId, args, exec) => {
    const board = ensureBoard(workspaceId)
    const plan = board.plan
    if (!isRecord(plan)) throw rejected('no planning session is active; call request_plan first')
    if (plan.status === 'approved' || plan.status === 'auto_started' || plan.status === 'completed') {
      return { alreadySubmitted: true, plan: planSummary(board), downstream: { started: [], queued: [], failed: [] } }
    }
    if (plan.status === 'dismissed' || plan.status === 'failed') throw rejected(`the current plan was ${plan.status}; request a new plan`)
    if (plan.status !== 'planning' && plan.status !== 'pending') throw rejected(`plan is not accepting submissions (status: ${plan.status})`)
    const tasks = (Array.isArray(plan.taskIds) ? plan.taskIds : []).map(id => state.tasks[id]).filter(Boolean)
    if (tasks.length === 0) throw rejected('no task cards have been created for this plan')
    const planTaskIds = new Set(tasks.map(task => task.taskId))
    const workspaceEdges = edgeList(workspaceId)
    const planEdges = workspaceEdges.filter(edge => planTaskIds.has(edge.fromTaskId) && planTaskIds.has(edge.toTaskId))
    const trackedEdges = workspaceEdges.filter(edge => (plan.edgeIds ?? []).includes(edge.edgeId) || (edge.createdBy === 'meta_orchestrator' && (planTaskIds.has(edge.fromTaskId) || planTaskIds.has(edge.toTaskId))))
    const unlocked = []
    const empty = []
    for (const edge of trackedEdges) {
      const contract = edge.handoffContract ?? {}
      if (contract.lockedBy === undefined) unlocked.push(edge.edgeId)
      else if (contractIsEmpty(contract)) empty.push(edge.edgeId)
    }
    if (unlocked.length > 0) throw rejected(`handoff contract for edge ${unlocked[0]} is not locked; lock every orchestrator edge before submitting`, { unlocked, empty })
    if (empty.length > 0) throw rejected(`handoff contract for edge ${empty[0]} is empty; fill deliverables, interfaceSpec or verifyCriteria before submitting`, { unlocked, empty })
    const metrics = dagMetrics(tasks, planEdges)
    const risks = []
    for (const edge of planEdges) {
      const contract = edge.handoffContract ?? {}
      if (!(Array.isArray(contract.verifyCriteria) && contract.verifyCriteria.length > 0)) risks.push(`edge ${edge.edgeId} has no verifyCriteria`)
      if (contractIsEmpty({ ...contract, verifyCriteria: [] }) && !(Array.isArray(contract.deliverables) && contract.deliverables.length > 0)) risks.push(`edge ${edge.edgeId} declares no deliverables or interfaceSpec`)
    }
    if (tasks.length > 1 && metrics.maxParallelism <= 1) risks.push('no parallel branches detected (maximum parallelism is 1)')
    {
      const timePolicy = normalizeTimePolicy(board.timePolicy ?? {})
      const nowMs = Date.now()
      const boardDeadline = boardTimeOf({ timePolicy }, nowMs)
      if (boardDeadline.passed) risks.push(`workspace autopilot deadline ${timePolicy.deadlineAt} has already passed; no task can start until it is extended or cleared`)
      let withTimeBounds = 0
      for (const task of tasks) {
        const time = taskTimeOf(task, nowMs)
        if (time.timeoutMs > 0 || time.deadlineAt !== null) withTimeBounds += 1
        if (time.overdue) risks.push(`task ${task.taskId} is already overdue (due ${time.dueAt}); it will be paused or blocked on start`)
        else if (time.dueMs !== null && boardDeadline.deadlineMs !== null && time.dueMs > boardDeadline.deadlineMs) {
          risks.push(`task ${task.taskId} deadline ${time.dueAt} is after the workspace autopilot deadline ${timePolicy.deadlineAt}`)
        }
      }
      if (withTimeBounds === 0 && timePolicy.deadlineAt === null) risks.push('no task timeoutMs/deadlineAt or workspace deadline is configured; time constraints are not active')
    }
    const lockedContracts = trackedEdges.filter(edge => edge.handoffContract?.lockedBy !== undefined && !contractIsEmpty(edge.handoffContract)).length
    const summary = {
      taskCount: tasks.length,
      edgeCount: planEdges.length,
      maxParallelism: metrics.maxParallelism,
      criticalPath: metrics.criticalPath,
      criticalPathLabels: metrics.criticalPath.taskIds.map(id => state.tasks[id]?.title ?? id),
      risks,
      lockedContracts,
      totalContracts: trackedEdges.length,
      wipLimit: board.wipLimit,
      autopilot: board.autopilot === true,
    }
    plan.summary = summary
    plan.submittedAt = nowIso()
    touchBoard(board)
    if (board.autopilot === true) {
      plan.status = 'auto_started'
      plan.decidedAt = nowIso()
      plan.decidedBy = 'auto'
      markPlanApproved(board)
      touchBoard(board)
      persist()
      const downstream = await promoteWorkspaceUnlocked(hub, workspaceId, exec, { only: new Set(tasks.map(task => task.taskId)) })
      const result = planSummary(board)
      return { ...result, plan: result, autoStarted: true, downstream }
    }
    plan.status = 'pending'
    touchBoard(board)
    persist()
    const result = planSummary(board)
    return { ...result, plan: result, autoStarted: false, downstream: { started: [], queued: [], failed: [] } }
  }

  const approvePlan = async (hub, workspaceId, args, exec) => {
    const board = ensureBoard(workspaceId)
    const plan = board.plan
    if (!isRecord(plan)) throw rejected('no plan is waiting for approval')
    if (plan.status === 'approved' || plan.status === 'auto_started') {
      return { alreadyApproved: true, plan: planSummary(board), downstream: { started: [], queued: [], failed: [] } }
    }
    if (plan.status !== 'pending') throw rejected(`plan is not pending approval (status: ${plan.status})`)
    plan.status = 'approved'
    plan.decidedAt = nowIso()
    plan.decidedBy = 'human'
    markPlanApproved(board)
    touchBoard(board)
    persist()
    const taskIds = (Array.isArray(plan.taskIds) ? plan.taskIds : []).filter(id => state.tasks[id] !== undefined)
    const downstream = await promoteWorkspaceUnlocked(hub, workspaceId, exec, { only: new Set(taskIds) })
    return { approved: true, plan: planSummary(board), downstream }
  }

  const dismissPlan = async (hub, workspaceId, args, exec) => {
    const board = ensureBoard(workspaceId)
    const plan = board.plan
    if (!isRecord(plan)) throw rejected('no plan is active for this workspace')
    if (plan.status === 'dismissed') return { dismissed: true, alreadyDismissed: true, plan: planSummary(board) }
    if (plan.status !== 'pending' && plan.status !== 'planning') throw rejected(`plan cannot be dismissed from status "${plan.status}"`)
    plan.status = 'dismissed'
    plan.decidedAt = nowIso()
    plan.decidedBy = 'human'
    board.metaOrchestratorHeartbeatSeq = -1
    board.metaOrchestratorHeartbeatAt = null
    touchBoard(board)
    persist()
    return { dismissed: true, plan: planSummary(board) }
  }

  // ── input / graph validation ───────────────────────────────────────────
  const createTaskRecord = (spec, exec) => {
    if (!isRecord(spec)) throw invalid('task_card create requires a spec object')
    const workspaceId = String(spec.workspaceId ?? '').trim()
    if (workspaceId === '') throw invalid('task_card create requires workspaceId')
    if (workspaceOf(workspaceId) === undefined && workspaces().length > 0) throw Object.assign(new Error(`workspace ${workspaceId} is not registered`), { boardCode: 'NOT_FOUND' })
    const board = ensureBoard(workspaceId)
    const title = textOf(spec.title, MAX_TITLE)
    if (title === '') throw invalid('task_card create requires a non-blank title')
    const goal = textOf(spec.goal, MAX_TEXT)
    if (goal === '') throw invalid('task_card create requires a non-blank goal')
    const template = spec.template === undefined ? board.defaults.template : String(spec.template)
    if (!TEMPLATES.includes(template)) throw invalid(`template must be one of ${TEMPLATES.join(', ')}`)
    const mode = spec.mode === undefined ? board.defaults.mode : String(spec.mode)
    if (!MODES.includes(mode)) throw invalid(`mode must be one of ${MODES.join(', ')}`)
    const createdBy = spec.createdBy === undefined ? (isHuman(exec) ? 'human' : 'meta_orchestrator') : String(spec.createdBy)
    if (createdBy !== 'human' && createdBy !== 'meta_orchestrator') throw invalid('createdBy must be "human" or "meta_orchestrator"')
    const estimate = spec.estimate === undefined ? 0 : Number(spec.estimate)
    if (!Number.isFinite(estimate) || estimate < 0) throw invalid('estimate must be a non-negative number')
    const timeoutMs = spec.timeoutMs !== undefined ? cleanTimeoutMs(spec.timeoutMs) : cleanTimeoutMs(board.timePolicy?.defaultTimeoutMs ?? 0)
    const deadlineAt = spec.deadlineAt !== undefined ? parseDeadlineAt(spec.deadlineAt) : parseDeadlineAt(board.timePolicy?.defaultDeadlineAt ?? null)
    const taskId = `task-${randomUUID().replace(/-/g, '').slice(0, 10)}`
    const now = nowIso()
    const task = {
      taskId,
      workspaceId,
      title,
      goal,
      template,
      mode,
      role: spec.role !== undefined ? textOf(spec.role, 200) || undefined : board.defaults.role,
      requires: spec.requires !== undefined ? stringsOf(spec.requires, 16, 120) : [...(board.defaults.requires ?? [])],
      priority: spec.priority === undefined ? 0 : intOf(spec.priority, 0),
      estimate,
      createdBy,
      budget: spec.budget !== undefined ? normalizeTaskBudget(spec.budget) : clone(board.defaults.budget ?? {}),
      modelRoutes: spec.modelRoutes !== undefined ? normalizeModelRoutes(spec.modelRoutes) : clone(board.defaults.modelRoutes ?? {}),
      timeoutMs,
      deadlineAt,
      validateContract: {},
      sessionId: null,
      queued: false,
      queueReason: null,
      starting: false,
      createdAt: now,
      updatedAt: now,
    }
    const plan = board.plan
    if (createdBy === 'meta_orchestrator' && isRecord(plan) && plan.status === 'planning') {
      task.planId = plan.planId
      task.planApproved = false
      if (!Array.isArray(plan.taskIds)) plan.taskIds = []
      if (!plan.taskIds.includes(taskId)) plan.taskIds.push(taskId)
      touchBoard(board)
    }
    state.tasks[taskId] = task
    return task
  }

  const isHuman = exec => exec?.actor === 'human' || exec?.actor === 'local-operator' || (exec?.actor === undefined && exec?.humanVerified === true)

  const updateTaskRecord = (task, patch, board) => {
    if (!isRecord(patch)) throw invalid('task_card update requires a patch object')
    if (task.legacy === true) throw rejected('legacy pipeline cards are read-only; they are derived from an existing pipeline')
    const bound = Boolean(task.sessionId) || task.archivedAt !== undefined || task.mergedAt !== undefined
    const allowed = bound ? ['title', 'priority', 'timeoutMs', 'deadlineAt'] : ['title', 'goal', 'template', 'mode', 'role', 'requires', 'priority', 'estimate', 'timeoutMs', 'deadlineAt', 'budget', 'modelRoutes']
    const changed = []
    for (const key of Object.keys(patch)) {
      if (!allowed.includes(key)) {
        if (['workspaceId', 'sessionId', 'queued', 'queueReason', 'createdBy', 'validateContract', 'worktree', 'mergedAt', 'archivedAt'].includes(key)) throw invalid(`field "${key}" is not editable`)
        throw invalid(`unknown task field "${key}"${bound ? ' (configuration is frozen after start)' : ''}`)
      }
    }
    if (patch.title !== undefined) {
      const title = textOf(patch.title, MAX_TITLE)
      if (title === '') throw invalid('title cannot be blank')
      if (title !== task.title) { task.title = title; changed.push('title') }
    }
    if (patch.priority !== undefined) {
      const priority = intOf(patch.priority, 0)
      if (priority !== intOf(task.priority, 0)) { task.priority = priority; changed.push('priority') }
    }
    if (patch.estimate !== undefined) {
      const estimate = Number(patch.estimate)
      if (!Number.isFinite(estimate) || estimate < 0) throw invalid('estimate must be a non-negative number')
      if (estimate !== (Number(task.estimate) || 0)) { task.estimate = estimate; changed.push('estimate') }
    }
    if (patch.goal !== undefined) {
      const goal = textOf(patch.goal, MAX_TEXT)
      if (goal === '') throw invalid('goal cannot be blank')
      if (goal !== task.goal) { task.goal = goal; changed.push('goal') }
    }
    if (patch.template !== undefined) {
      const template = String(patch.template)
      if (!TEMPLATES.includes(template)) throw invalid(`template must be one of ${TEMPLATES.join(', ')}`)
      if (template !== task.template) { task.template = template; changed.push('template') }
    }
    if (patch.mode !== undefined) {
      const mode = String(patch.mode)
      if (!MODES.includes(mode)) throw invalid(`mode must be one of ${MODES.join(', ')}`)
      if (mode !== task.mode) { task.mode = mode; changed.push('mode') }
    }
    if (patch.role !== undefined) {
      const role = textOf(patch.role, 200) || undefined
      if (role !== task.role) { task.role = role; changed.push('role') }
    }
    if (patch.requires !== undefined) {
      const requires = stringsOf(patch.requires, 16, 120)
      if (JSON.stringify(requires) !== JSON.stringify(task.requires ?? [])) { task.requires = requires; changed.push('requires') }
    }
    if (patch.budget !== undefined) {
      const budget = normalizeTaskBudget(patch.budget)
      if (JSON.stringify(budget) !== JSON.stringify(task.budget ?? {})) { task.budget = budget; changed.push('budget') }
    }
    if (patch.modelRoutes !== undefined) {
      const routes = normalizeModelRoutes(patch.modelRoutes)
      if (JSON.stringify(routes) !== JSON.stringify(task.modelRoutes ?? {})) { task.modelRoutes = routes; changed.push('modelRoutes') }
    }
    let timeChanged = false
    if (patch.timeoutMs !== undefined) {
      const timeoutMs = cleanTimeoutMs(patch.timeoutMs)
      if (timeoutMs !== (Number(task.timeoutMs) || 0)) { task.timeoutMs = timeoutMs; changed.push('timeoutMs'); timeChanged = true }
    }
    if (patch.deadlineAt !== undefined) {
      const deadlineAt = parseDeadlineAt(patch.deadlineAt)
      if (deadlineAt !== (task.deadlineAt ?? null)) { task.deadlineAt = deadlineAt; changed.push('deadlineAt'); timeChanged = true }
    }
    if (timeChanged) {
      delete task.timedOutAt
      delete task.timedOutDueAt
      delete task.timedOutKind
      delete task.deadlineMissedAt
      delete task.deadlineMissedDueAt
      if (!task.sessionId && task.queued === true && task.queueReason === 'deadline' && taskTimeOf(task, Date.now()).overdue !== true) {
        task.queued = false
        task.queueReason = null
      }
    }
    if (changed.length > 0) { touchTask(task); persist() }
    return { changed }
  }

  const edgeContractLockedError = edge => conflicted(`handoff contract is locked by ${edge.handoffContract?.lockedBy ?? 'another actor'}; unlock it before editing`, { edgeId: edge.edgeId, lockedBy: edge.handoffContract?.lockedBy ?? null })

  const createEdgeRecord = async (spec, exec) => {
    if (!isRecord(spec)) throw invalid('task_edge create requires a spec object')
    const fromTaskId = String(spec.fromTaskId ?? '').trim()
    const toTaskId = String(spec.toTaskId ?? '').trim()
    if (fromTaskId === '' || toTaskId === '') throw invalid('task_edge create requires fromTaskId and toTaskId')
    if (fromTaskId === toTaskId) throw invalid('a task cannot depend on itself')
    const from = state.tasks[fromTaskId]
    const to = state.tasks[toTaskId]
    if (from === undefined) throw Object.assign(new Error(`task ${fromTaskId} does not exist`), { boardCode: 'NOT_FOUND' })
    if (to === undefined) throw Object.assign(new Error(`task ${toTaskId} does not exist`), { boardCode: 'NOT_FOUND' })
    const workspaceId = String(spec.workspaceId ?? from.workspaceId)
    if (String(from.workspaceId) !== workspaceId || String(to.workspaceId) !== workspaceId) throw invalid('both tasks must belong to the same workspace')
    if (edgeList(workspaceId).some(edge => edge.fromTaskId === fromTaskId && edge.toTaskId === toTaskId)) throw conflicted('dependency already exists', { fromTaskId, toTaskId })
    // Cycle check: is `from` reachable from `to` by following existing edges?
    const adjacency = new Map()
    for (const edge of edgeList(workspaceId)) {
      if (!adjacency.has(edge.fromTaskId)) adjacency.set(edge.fromTaskId, [])
      adjacency.get(edge.fromTaskId).push(edge.toTaskId)
    }
    const stack = [toTaskId]
    const seen = new Set()
    while (stack.length > 0) {
      const current = stack.pop()
      if (current === fromTaskId) throw rejected('dependency cycle: adding this edge would make the graph cyclic', { fromTaskId, toTaskId })
      if (seen.has(current)) continue
      seen.add(current)
      for (const next of adjacency.get(current) ?? []) stack.push(next)
    }
    const handoffContract = normalizeHandoffContract(spec.handoffContract, { deliverables: [], verifyCriteria: [] })
    const edge = {
      edgeId: `edge-${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      workspaceId,
      fromTaskId,
      toTaskId,
      handoffContract,
      createdBy: isHuman(exec) ? 'human' : 'meta_orchestrator',
      createdAt: nowIso(),
      updatedAt: nowIso(),
    }
    state.edges[edge.edgeId] = edge
    const board = ensureBoard(workspaceId)
    if (edge.createdBy === 'meta_orchestrator' && isRecord(board.plan) && board.plan.status === 'planning') {
      const plan = board.plan
      if (from.planId === plan.planId && to.planId === plan.planId) {
        if (!Array.isArray(plan.edgeIds)) plan.edgeIds = []
        if (!plan.edgeIds.includes(edge.edgeId)) plan.edgeIds.push(edge.edgeId)
        touchBoard(board)
      }
    }
    return edge
  }

  const updateEdgeRecord = (edge, patch) => {
    if (!isRecord(patch)) throw invalid('task_edge update requires a patch object')
    for (const key of Object.keys(patch)) {
      if (key === 'handoffContract') continue
      throw invalid(`field "${key}" is not editable on a task_edge`)
    }
    if (patch.handoffContract === undefined) throw invalid('task_edge update requires handoffContract')
    const existing = edge.handoffContract ?? { deliverables: [], verifyCriteria: [] }
    const locked = existing.lockedBy !== undefined
    if (locked) throw edgeContractLockedError(edge)
    edge.handoffContract = normalizeHandoffContract(patch.handoffContract, existing)
    edge.updatedAt = nowIso()
    return { changed: ['handoffContract'] }
  }

  // ── provider: workspace_board ──────────────────────────────────────────
  const boardProvider = {
    kind: 'workspace_board',
    exact: true,
    title: 'Workspace task board',
    description: 'Workspace-level parallel task control: WIP limit, workspace budget (80% attention, 100% auto-pause), autopilot, inherited task defaults, pause/resume/emergency stop. One board per registered workspace.',
    traits: ['Describable', 'Configurable', 'Container'],
    actionSpecs: {
      configure: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      promote_ready: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      pause_all: { risk: 'R2', idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
      resume_all: { risk: 'R2', idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
      emergency_stop_all: { risk: 'R3', humanOnly: true, idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
      request_plan: { risk: 'R1', idempotent: false, allowedIn: ['ready'], returns: 'result' },
      submit_plan: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      approve_plan: { risk: 'R2', humanOnly: true, idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
      dismiss_plan: { risk: 'R2', humanOnly: true, idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
      enforce_time: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
    },
    list(hub) {
      const ids = workspaceList()
      return ids.map(id => {
        const board = ensureBoard(id)
        const matter = boardMatter(hub, id, board)
        return matter
      })
    },
    get(hub, id) {
      const workspaceId = String(id)
      if (state.boards[workspaceId] === undefined && workspaces().length > 0 && workspaceOf(workspaceId) === undefined) return undefined
      const board = ensureBoard(workspaceId)
      return boardMatter(hub, workspaceId, board)
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          configure: { risk: 'R1', idempotent: true, allowedIn: ['ready'], args: { wipLimit: { type: 'number' }, autopilot: { type: 'bool' }, workspaceBudget: { type: 'object' }, defaults: { type: 'object' }, timePolicy: { type: 'object', description: 'Time constraints: defaultTimeoutMs, defaultDeadlineAt, deadlineAt (ISO overall deadline), pauseOnTimeout.' }, resetBudgetUsed: { type: 'bool' }, metaOrchestratorSessionId: { type: 'string' }, metaOrchestratorModel: { type: 'object' } }, returns: 'result', compensate: 'none' },
          promote_ready: { risk: 'R1', idempotent: true, allowedIn: ['ready'], args: {}, returns: 'result', compensate: 'none' },
          pause_all: { risk: 'R2', idempotent: true, allowedIn: ['ready', 'busy'], args: { reason: { type: 'string' }, interrupt: { type: 'bool' } }, returns: 'result', compensate: 'none' },
          resume_all: { risk: 'R2', idempotent: true, allowedIn: ['ready', 'busy'], args: {}, returns: 'result', compensate: 'none' },
          emergency_stop_all: { risk: 'R3', humanOnly: true, idempotent: true, allowedIn: ['ready', 'busy'], args: { reason: { type: 'string' } }, returns: 'result', compensate: 'none' },
          request_plan: { risk: 'R1', idempotent: false, allowedIn: ['ready'], args: { goal: { type: 'string' }, supersede: { type: 'boolean' } }, returns: 'result', compensate: 'none' },
          submit_plan: { risk: 'R1', idempotent: true, allowedIn: ['ready'], args: {}, returns: 'result', compensate: 'none' },
          approve_plan: { risk: 'R2', humanOnly: true, idempotent: true, allowedIn: ['ready', 'busy'], args: {}, returns: 'result', compensate: 'none' },
          dismiss_plan: { risk: 'R2', humanOnly: true, idempotent: true, allowedIn: ['ready', 'busy'], args: {}, returns: 'result', compensate: 'none' },
          enforce_time: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy'], args: {}, returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready', 'busy'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'configure', args: { wipLimit: 3, autopilot: false } }],
      }
    },
    kindDescribe() {
      return { reconcile: 'direct', actions: { configure: { risk: 'R1' }, promote_ready: { risk: 'R1' }, pause_all: { risk: 'R2' }, resume_all: { risk: 'R2' }, emergency_stop_all: { risk: 'R3', humanOnly: true }, request_plan: { risk: 'R1' }, submit_plan: { risk: 'R1' }, approve_plan: { risk: 'R2', humanOnly: true }, dismiss_plan: { risk: 'R2', humanOnly: true }, enforce_time: { risk: 'R1' } } }
    },
    async update(hub, m, patch, exec) {
      try { return ok(await applyConfigure(hub, String(m.id), patch, exec)) } catch (error) { return boardError(error) }
    },
    actions: {
      async configure(hub, m, args, exec) {
        try { return ok(await applyConfigure(hub, String(m.id), args ?? {}, exec), { uri: m.uri }) } catch (error) { return boardError(error) }
      },
      async promote_ready(hub, m, args, exec) {
        try {
          const workspaceId = String(m.id)
          const result = await exclusive(workspaceId, () => promoteWorkspaceUnlocked(hub, workspaceId, exec))
          return ok(result, { uri: m.uri })
        } catch (error) { return boardError(error) }
      },
      async pause_all(hub, m, args, exec) {
        try {
          const workspaceId = String(m.id)
          const result = await exclusive(workspaceId, () => pauseAll(hub, workspaceId, args ?? {}, exec))
          return ok(result, { uri: m.uri })
        } catch (error) { return boardError(error) }
      },
      async resume_all(hub, m, args, exec) {
        try {
          const workspaceId = String(m.id)
          const result = await exclusive(workspaceId, async () => {
            const outcome = await resumeAll(hub, workspaceId, args ?? {}, exec)
            if (outcome?.ok === false) return outcome
            return outcome
          })
          if (result?.ok === false) return result
          let downstream
          try { downstream = await promoteWorkspace(hub, workspaceId, exec) } catch { downstream = { started: [], queued: [], failed: [] } }
          return ok({ ...result, downstream }, { uri: m.uri })
        } catch (error) { return boardError(error) }
      },
      async emergency_stop_all(hub, m, args, exec) {
        try {
          const workspaceId = String(m.id)
          const result = await exclusive(workspaceId, () => emergencyStop(hub, workspaceId, args ?? {}, exec))
          return ok(result, { uri: m.uri })
        } catch (error) { return boardError(error) }
      },
      async enforce_time(hub, m, args, exec) {
        try {
          const workspaceId = String(m.id)
          const result = await exclusive(workspaceId, () => enforceTimeConstraintsUnlocked(hub, workspaceId, exec))
          return ok(result, { uri: m.uri })
        } catch (error) { return boardError(error) }
      },
      async request_plan(hub, m, args, exec) {
        try {
          const workspaceId = String(m.id)
          return ok(await exclusive(workspaceId, () => requestPlan(hub, workspaceId, args ?? {}, exec)), { uri: m.uri })
        } catch (error) { return boardError(error) }
      },
      async submit_plan(hub, m, args, exec) {
        try {
          const workspaceId = String(m.id)
          return ok(await exclusive(workspaceId, () => submitPlan(hub, workspaceId, args ?? {}, exec)), { uri: m.uri })
        } catch (error) { return boardError(error) }
      },
      async approve_plan(hub, m, args, exec) {
        try {
          const workspaceId = String(m.id)
          return ok(await exclusive(workspaceId, () => approvePlan(hub, workspaceId, args ?? {}, exec)), { uri: m.uri })
        } catch (error) { return boardError(error) }
      },
      async dismiss_plan(hub, m, args, exec) {
        try {
          const workspaceId = String(m.id)
          return ok(await exclusive(workspaceId, () => dismissPlan(hub, workspaceId, args ?? {}, exec)), { uri: m.uri })
        } catch (error) { return boardError(error) }
      },
    },
  }

  const boardError = error => {
    if (error?.boardCode !== undefined) return fail(error.boardCode, String(error.message ?? error), error.details === undefined ? {} : { details: error.details, retryable: error.boardCode === 'CONFLICT' })
    return fail('INTERNAL', String(error?.message ?? error))
  }

  // ── provider: task_card ────────────────────────────────────────────────
  const taskCardProvider = {
    kind: 'task_card',
    exact: true,
    title: 'Workspace task card',
    description: 'One task on a workspace board: DAG node, inherited budget/model policy, optional git worktree, and the pipeline root session it launches. Explicit cards are configurable before start; existing top-level pipelines appear as derived read-only legacy cards.',
    traits: ['Describable', 'Configurable'],
    actionSpecs: {
      start: { risk: 'R2', idempotent: false, allowedIn: ['ready', 'busy'], returns: 'result' },
      // The idempotent accept/archive/terminate paths handle merged/archived
      // tasks themselves, so keep them reachable on the retired lifecycle.
      accept_and_merge: { risk: 'R2', humanOnly: true, idempotent: true, allowedIn: ['ready', 'busy', 'retired'], returns: 'result' },
      archive: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy', 'retired'], returns: 'result' },
      terminate: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy', 'retired'], returns: 'result' },
    },
    list(hub) {
      const out = []
      for (const task of Object.values(state.tasks)) {
        const board = ensureBoard(task.workspaceId)
        const edges = edgeList(task.workspaceId)
        const pipe = task.sessionId ? pipeStatusOf(hub, task.sessionId) : undefined
        const deps = depsOf(task, edges)
        const summary = taskSummary(task, pipe, deps, edges, board)
        out.push(taskMatter({ task, summary }, board))
      }
      const orchestrators = orchestratorSessionIds()
      for (const root of legacyRoots(hub)) {
        if (!validWorkspaceId(root.workspaceId)) continue
        if (orchestrators.has(root.rootId)) continue
        const bound = Object.values(state.tasks).some(task => task.sessionId === root.rootId)
        if (bound) continue
        const board = ensureBoard(root.workspaceId)
        const legacy = legacyTaskOf(root, hub)
        const deps = depsOf(legacy, [])
        const summary = taskSummary(legacy, root.matter?.status ?? pipeStatusOf(hub, root.rootId), deps, [], board)
        out.push(taskMatter({ task: legacy, summary }, board))
      }
      return out
    },
    get(hub, id) {
      const taskId = String(id)
      if (state.tasks[taskId] !== undefined) {
        const task = state.tasks[taskId]
        const board = ensureBoard(task.workspaceId)
        const edges = edgeList(task.workspaceId)
        const pipe = task.sessionId ? pipeStatusOf(hub, task.sessionId) : undefined
        const summary = taskSummary(task, pipe, depsOf(task, edges), edges, board)
        return taskMatter({ task, summary }, board)
      }
      if (taskId.startsWith('legacy:')) {
        const rootId = taskId.slice('legacy:'.length)
        if (orchestratorSessionIds().has(rootId)) return undefined
        const matter = pipeMatterOf(hub, rootId)
        if (matter === undefined) return undefined
        const workspaceId = matter.status?.workspaceId
        if (!validWorkspaceId(workspaceId)) return undefined
        const board = ensureBoard(workspaceId)
        const legacy = legacyTaskOf({ rootId, matter }, hub)
        const summary = taskSummary(legacy, matter.status, depsOf(legacy, []), [], board)
        return taskMatter({ task: legacy, summary }, board)
      }
      return undefined
    },
    async describe(hub, id, m) {
      const legacy = m.status?.legacy === true
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          start: { risk: 'R2', idempotent: false, allowedIn: ['ready', 'busy'], args: {}, returns: 'result', compensate: { action: 'archive' } },
          accept_and_merge: { risk: 'R2', humanOnly: true, idempotent: true, allowedIn: ['ready', 'busy', 'retired'], args: {}, returns: 'result', compensate: 'none' },
          archive: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy', 'retired'], args: { reason: { type: 'string' }, interrupt: { type: 'bool' } }, returns: 'result', compensate: 'none' },
          terminate: { risk: 'R1', idempotent: true, allowedIn: ['ready', 'busy', 'retired'], args: { reason: { type: 'string' }, interrupt: { type: 'bool' } }, returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready', 'busy'] },
        ...(legacy ? { note: 'Derived read-only card for an existing top-level pipeline; configuration fields are not editable.' } : {}),
        examples: [{ verb: 'invoke', uri: m.uri, action: 'start', args: {} }],
      }
    },
    kindDescribe() {
      return { reconcile: 'direct', actions: { start: { risk: 'R2' }, accept_and_merge: { risk: 'R2', humanOnly: true }, archive: { risk: 'R1' }, terminate: { risk: 'R1' } } }
    },
    async create(hub, spec, exec) {
      try {
        const task = createTaskRecord(spec ?? {}, exec)
        const board = ensureBoard(task.workspaceId)
        const edges = edgeList(task.workspaceId)
        const summary = taskSummary(task, undefined, depsOf(task, edges), edges, board)
        persist()
        return ok({ uri: makeUri('task_card', task.taskId), taskId: task.taskId, status: summary }, { uri: makeUri('task_card', task.taskId) })
      } catch (error) { return boardError(error) }
    },
    async update(hub, m, patch, exec) {
      try {
        const taskId = String(m.id)
        const task = state.tasks[taskId]
        if (task === undefined) throw rejected('legacy pipeline cards are read-only; they are derived from an existing pipeline')
        const board = ensureBoard(task.workspaceId)
        return ok(updateTaskRecord(task, patch, board))
      } catch (error) { return boardError(error) }
    },
    async delete(hub, m, exec) {
      try {
        const taskId = String(m.id)
        if (taskId.startsWith('legacy:')) throw rejected('legacy pipeline cards are read-only and cannot be deleted')
        const task = state.tasks[taskId]
        if (task === undefined) return ok({ deleted: false, reason: 'already absent' })
        if (task.sessionId !== null && task.sessionId !== undefined) throw rejected('a task that has started cannot be deleted; archive it instead')
        if (task.mergedAt || task.archivedAt) throw rejected('an archived task cannot be deleted')
        const touchedUpstream = new Set(edgeList(task.workspaceId).filter(edge => edge.fromTaskId === taskId || edge.toTaskId === taskId).map(edge => edge.fromTaskId))
        for (const [edgeId, edge] of Object.entries(state.edges)) {
          if (edge.fromTaskId === taskId || edge.toTaskId === taskId) delete state.edges[edgeId]
        }
        delete state.tasks[taskId]
        persist()
        for (const upstreamId of touchedUpstream) {
          if (upstreamId !== taskId && state.tasks[upstreamId] !== undefined) await syncValidateContract(hub, state.tasks[upstreamId].workspaceId, upstreamId, exec)
        }
        return ok({ deleted: true, taskId })
      } catch (error) { return boardError(error) }
    },
    actions: {
      async start(hub, m, args, exec) {
        const taskId = String(m.id)
        if (taskId.startsWith('legacy:')) {
          const rootId = taskId.slice('legacy:'.length)
          const pipe = pipeStatusOf(hub, rootId)
          if (!isRecord(pipe)) return fail('NOT_FOUND', `legacy pipeline ${rootId} is not present`)
          if (pipe.terminated === true || pipe.paused === true) return fail('PRECONDITION_FAILED', 'legacy pipeline is already paused or terminated')
          return ok({ taskId, sessionId: rootId, legacy: true, alreadyStarted: true, message: 'legacy pipeline already has a root session' })
        }
        return startTaskPublic(hub, taskId, exec)
      },
      async accept_and_merge(hub, m, args, exec) {
        const taskId = String(m.id)
        if (taskId.startsWith('legacy:')) return archiveLegacy(hub, taskId, { reason: 'accepted (legacy pipeline)' }, exec)
        return acceptAndMerge(hub, taskId, exec)
      },
      async archive(hub, m, args, exec) {
        const taskId = String(m.id)
        if (taskId.startsWith('legacy:')) return archiveLegacy(hub, taskId, args ?? {}, exec)
        return archiveTask(hub, taskId, args ?? {}, exec)
      },
      async terminate(hub, m, args, exec) {
        const taskId = String(m.id)
        if (taskId.startsWith('legacy:')) return archiveLegacy(hub, taskId, args ?? {}, exec)
        return archiveTask(hub, taskId, { ...(args ?? {}), reason: textOf(args?.reason, 500) || 'terminated from workspace board' }, exec)
      },
    },
  }

  // ── provider: task_edge ────────────────────────────────────────────────
  const taskEdgeProvider = {
    kind: 'task_edge',
    exact: true,
    title: 'Task dependency edge',
    description: 'Directed dependency A → B carrying the handoff contract (deliverables, interface spec, verify criteria). B can start only when A is merged and accepted. The aggregate outgoing contracts are synced into A\'s VALIDATE contract while draft and at launch.',
    traits: ['Describable', 'Configurable'],
    actionSpecs: {
      lock: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      unlock: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
    },
    list(hub) {
      return edgeList().map(edge => edgeMatter(edge))
    },
    get(hub, id) {
      const edge = state.edges[String(id)]
      return edge === undefined ? undefined : edgeMatter(edge)
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          lock: { risk: 'R1', idempotent: true, allowedIn: ['ready'], args: {}, returns: 'result', compensate: { action: 'unlock' } },
          unlock: { risk: 'R1', idempotent: true, allowedIn: ['ready'], args: {}, returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'lock', args: {} }],
      }
    },
    kindDescribe() {
      return { reconcile: 'direct', actions: { lock: { risk: 'R1' }, unlock: { risk: 'R1' } } }
    },
    async create(hub, spec, exec) {
      try {
        const edge = await createEdgeRecord(spec ?? {}, exec)
        persist()
        const sync = await syncValidateContract(hub, edge.workspaceId, edge.fromTaskId, exec)
        return ok({ uri: makeUri('task_edge', edge.edgeId), edgeId: edge.edgeId, contractSync: sync }, { uri: makeUri('task_edge', edge.edgeId) })
      } catch (error) { return boardError(error) }
    },
    async update(hub, m, patch, exec) {
      try {
        const edge = state.edges[String(m.id)]
        if (edge === undefined) throw Object.assign(new Error(`task_edge ${m.id} does not exist`), { boardCode: 'NOT_FOUND' })
        const result = updateEdgeRecord(edge, patch)
        persist()
        const sync = await syncValidateContract(hub, edge.workspaceId, edge.fromTaskId, exec)
        return ok({ ...result, contractSync: sync })
      } catch (error) { return boardError(error) }
    },
    async delete(hub, m, exec) {
      try {
        const edge = state.edges[String(m.id)]
        if (edge === undefined) return ok({ deleted: false, reason: 'already absent' })
        delete state.edges[edge.edgeId]
        persist()
        const sync = await syncValidateContract(hub, edge.workspaceId, edge.fromTaskId, exec)
        return ok({ deleted: true, edgeId: edge.edgeId, contractSync: sync })
      } catch (error) { return boardError(error) }
    },
    actions: {
      async lock(hub, m, args, exec) {
        try {
          const edge = state.edges[String(m.id)]
          if (edge === undefined) return fail('NOT_FOUND', `task_edge ${m.id} does not exist`)
          const existing = edge.handoffContract ?? (edge.handoffContract = { deliverables: [], verifyCriteria: [] })
          if (existing.lockedBy !== undefined) return ok({ edgeId: edge.edgeId, locked: true, lockedBy: existing.lockedBy, lockedAt: existing.lockedAt ?? null, alreadyLocked: true }, { uri: m.uri })
          existing.lockedBy = isHuman(exec) ? 'human' : 'meta_orchestrator'
          existing.lockedAt = nowIso()
          edge.updatedAt = nowIso()
          persist()
          return ok({ edgeId: edge.edgeId, locked: true, lockedBy: existing.lockedBy, lockedAt: existing.lockedAt }, { uri: m.uri })
        } catch (error) { return boardError(error) }
      },
      async unlock(hub, m, args, exec) {
        try {
          const edge = state.edges[String(m.id)]
          if (edge === undefined) return fail('NOT_FOUND', `task_edge ${m.id} does not exist`)
          const existing = edge.handoffContract ?? { deliverables: [], verifyCriteria: [] }
          if (existing.lockedBy === undefined) return ok({ edgeId: edge.edgeId, locked: false, alreadyUnlocked: true }, { uri: m.uri })
          if (existing.lockedBy === 'human' && !isHuman(exec)) return fail('PERMISSION_DENIED', 'a contract locked by a human can only be unlocked by a human')
          delete existing.lockedBy
          delete existing.lockedAt
          edge.updatedAt = nowIso()
          persist()
          return ok({ edgeId: edge.edgeId, locked: false }, { uri: m.uri })
        } catch (error) { return boardError(error) }
      },
    },
  }

  const boardHasTimeWork = workspaceId => {
    const board = state.boards[workspaceId]
    if (!isRecord(board)) return false
    const policy = board.timePolicy
    if (isRecord(policy) && (policy.deadlineAt !== null && policy.deadlineAt !== undefined)) return true
    for (const task of taskList(workspaceId)) {
      if (task.mergedAt || task.archivedAt) continue
      const time = taskTimeOf(task)
      if (time.timeoutMs > 0 || time.deadlineAt !== null || time.timedOut || time.deadlineMissedAt !== null) return true
    }
    return false
  }

  const runWatchdog = async () => {
    if (runtime.disposing === true || watchdogHub === null || typeof watchdogHub !== 'object') return
    for (const workspaceId of Object.keys(state.boards)) {
      const board = state.boards[workspaceId]
      const hasPlan = isRecord(board) && isRecord(board.plan) && board.plan.status === 'planning'
      if (!hasPlan && !boardHasTimeWork(workspaceId)) continue
      try {
        await exclusive(workspaceId, async () => {
          if (boardHasTimeWork(workspaceId)) await enforceTimeConstraintsUnlocked(watchdogHub, workspaceId, { actor: 'system' })
          if (hasPlan) await reconcileOrchestratorPlan(watchdogHub, workspaceId)
        })
      } catch { /* best effort */ }
    }
  }

  const startWatchdog = () => {
    if (watchdogTimer !== null || runtime.disposing === true || autoReconcile !== true) return
    if (options.watchdog === false || watchdogHub === null || typeof watchdogHub !== 'object') return
    watchdogTimer = setInterval(() => { runWatchdog().catch(() => {}) }, watchdogIntervalMs)
    if (typeof watchdogTimer.unref === 'function') watchdogTimer.unref()
  }

  const boardList = boardProvider.list
  boardProvider.list = hub => {
    watchdogHub = watchdogHub ?? hub
    startWatchdog()
    const matters = boardList(hub)
    // Best-effort background reconciliation: auto-pause at 100% workspace budget
    // and auto-launch tasks whose dependencies just merged / slots just freed.
    for (const matter of matters) {
      const workspaceId = String(matter.id)
      const board = ensureBoard(workspaceId)
      const cards = cardsForWorkspace(hub, workspaceId, board)
      const budget = budgetStatus(board, cards)
      const hasExplicitPending = cards.some(card => !card.legacy && !card.task.sessionId && !card.task.mergedAt && !card.task.archivedAt)
      const hasOverdue = cards.some(card => !card.legacy && !card.task.mergedAt && !card.task.archivedAt && taskTimeOf(card.task).overdue)
      const boardDeadlinePassed = boardTimeOf(board).passed
      if ((budget.exceeded && board.paused !== true) || (hasOverdue && board.paused !== true) || (boardDeadlinePassed && board.paused !== true) || (hasExplicitPending && board.paused !== true && (board.autopilot === true || cards.some(card => card.task.queued === true)))) {
        scheduleReconcile(hub, workspaceId)
      }
    }
    return matters
  }

  const providers = [boardProvider, taskCardProvider, taskEdgeProvider]
  if (watchdogHub !== null && typeof watchdogHub === 'object' && autoReconcile === true && options.watchdog !== false) startWatchdog()
  const stopScheduler = typeof schedulerOf()?.onSettled === 'function'
    ? schedulerOf().onSettled(snapshot => {
      if (typeof snapshot?.taskId !== 'string' || snapshot.taskId.length === 0) return
      const task = state.tasks[snapshot.taskId]
      if (task === undefined) return
      task.runStatus = snapshot.status
      task.result = snapshot.result ?? task.result ?? null
      if (snapshot.status !== 'running' && snapshot.status !== 'stopping') task.starting = false
      if (snapshot.status === 'failed' && task.launchError == null) task.launchError = snapshot.detail ?? 'DSH run failed'
      touchTask(task)
      const board = state.boards[task.workspaceId]
      if (isRecord(board) && watchdogHub !== null) refreshPlanCompletion(watchdogHub, board)
      persist()
    })
    : undefined
  return {
    providers,
    flush() { return persist() },
    dispose() {
      runtime.disposing = true
      try { stopScheduler?.() } catch { /* teardown only */ }
      if (watchdogTimer !== null) { clearInterval(watchdogTimer); watchdogTimer = null }
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      runtime.reconcileTimers.clear()
      try { persist() } catch { /* best effort */ }
    },
  }
}
