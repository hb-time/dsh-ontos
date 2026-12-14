/**
 * Pipeline lanes: the five-stage information pipeline as Matter objects.
 *
 * One root session owns one pipeline (`dsh/pipeline/<rootSessionId>`), one
 * message ring (`dsh/pipe/<rootSessionId>`) and any number of structured
 * artifacts (`dsh/artifact/<rootSessionId>:<artifactId>`). The stage snapshot
 * is derived inside `list(hub)` from objects the Hub already reconciled
 * (`dsh/session`, `dsh/agent`, `dsh/event`, `dsh/mcp`, `dsh/approval`): this
 * provider owns no timers and never polls. All four providers (pipeline,
 * stage, pipe, artifact) share one in-memory runtime (assignments, pipe rings,
 * artifact store) that `dispose()` clears.
 *
 * Every agent only does three things through the pipeline: advance its own
 * work (`advance`), provide information to another stage (`provide` / pipe
 * `send`) and answer external questions (the existing approval surface).
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import { fail, makeUri, meta, ok, stripUndefined } from '@local/pm-core/core.js'

/** Canonical stage order: ORCHESTRATE → EXECUTE → TOOLS → VALIDATE → HUMAN. */
export const STAGES = Object.freeze(['ORCHESTRATE', 'EXECUTE', 'TOOLS', 'VALIDATE', 'HUMAN'])
/** Stages a caller may assign sessions to; TOOLS and HUMAN are derived. */
export const ASSIGNABLE_STAGES = Object.freeze(['ORCHESTRATE', 'EXECUTE', 'VALIDATE'])
/** Fallback text for `advance` when the caller supplies none. */
export const DEFAULT_ADVANCE_TEXT = 'Continue the current stage: make concrete progress and report what changed.'
/** Default maximum number of retained pipe messages per root session. */
export const DEFAULT_PIPE_CAPACITY = 100
/** Maximum accepted pipe message length in characters. */
export const MAX_PIPE_TEXT = 8000

const MAX_ACTIVE_TOOLS = 8
/** Maximum accepted length of one contract field (input/output/acceptance). */
const MAX_CONTRACT_FIELD = 2000
/** A stage policy preset id is short by construction; cap the accepted string. */
const MAX_PRESET_CHARS = 120
/** Meter/known-session caches stay bounded so a long-lived pipeline cannot grow forever. */
const MAX_METER_CACHE = 500
const MAX_KNOWN_SESSIONS = 500
/** Maximum accepted verdict note length. */
const MAX_VERDICT_NOTE = 1000
/** Instruction used when a recruit request carries no explicit guidance. */
const DEFAULT_RECRUIT_INSTRUCTION = 'Continue this stage: make concrete progress on the stage contract and report what changed.'
/** On-disk state document version; a mismatch means "start fresh". */
const STATE_VERSION = 1
/** Debounce for write-through persistence (assignments, pipes, artifacts). */
const PERSIST_DEBOUNCE_MS = 120
const MAX_STATE_BYTES = 4 * 1024 * 1024
const PREVIEW_CHARS = 200
const PIPE_MESSAGE_KIND = 'info'
const NOTE_MAX_CHARS = 500
const STAGE_SET = new Set(STAGES)
const ASSIGNABLE_SET = new Set(ASSIGNABLE_STAGES)

/** Static action risk/idempotence declarations (spec §2.1). */
const PIPELINE_ACTION_SPECS = Object.freeze({
  assign: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  release: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  advance: { risk: 'R2', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  provide: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  set_goal: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  set_budget: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  set_policy: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  set_cruise: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  terminate: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  draft_artifact: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  set_contract: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  verdict: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  pause: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  resume: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  recruit: { risk: 'R2', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
})

const PIPE_ACTION_SPECS = Object.freeze({
  send: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  deliver: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
})

const STAGE_ACTION_SPECS = Object.freeze({
  assign: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  release: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  advance: { risk: 'R2', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  set_contract: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  provide: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  verdict: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  recruit: { risk: 'R2', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
})

const ARTIFACT_ACTION_SPECS = Object.freeze({
  write: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  commit: { risk: 'R2', humanOnly: true, idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  discard: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
})

let injectionCounter = 0

/**
 * Normalize a stage name. Anything outside the five canonical values is
 * rejected (returns undefined); the protocol is case-sensitive by design.
 */
export function stageOf(value) {
  return typeof value === 'string' && STAGE_SET.has(value) ? value : undefined
}

// ── small defensive readers ──────────────────────────────────────────────────

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function textOf(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function keyOf(value) {
  if (typeof value === 'string') return value.length > 0 ? value : undefined
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function arrayOf(value) {
  return Array.isArray(value) ? value : []
}

/** Read `path` off a hostile shape without throwing. */
function read(object, path) {
  try {
    let current = object
    for (const key of path.split('.')) {
      if (current === null || current === undefined) return undefined
      if (typeof current !== 'object') return undefined
      current = current[key]
    }
    return current
  } catch {
    return undefined
  }
}

function shortKind(matter) {
  const kind = matter?.kind
  if (typeof kind !== 'string') return undefined
  return kind.startsWith('dsh/') ? kind.slice(4) : kind
}

/** Service lookup on a possibly host-less test context. */
function serviceOf(ctx, name) {
  try {
    if (ctx === null || typeof ctx !== 'object' || typeof ctx.get !== 'function') return undefined
    return ctx.get(name)
  } catch {
    return undefined
  }
}

/** The Host session controller, the same resolution `sessions.js` uses. */
function controllerOf(ctx) {
  const direct = serviceOf(ctx, 'sessionController')
  if (direct !== undefined && direct !== null && typeof direct.prompt === 'function') return direct
  const sessions = serviceOf(ctx, 'sessions')
  if (sessions !== undefined && sessions !== null && typeof sessions.prompt === 'function') return sessions
  return undefined
}

function actorLabel(exec) {
  const actor = exec?.actor
  if (typeof actor === 'string' && actor.length > 0) return actor
  return exec?.agent === undefined ? 'system' : 'ai'
}

function noteText(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text.length > 0 ? text.slice(0, NOTE_MAX_CHARS) : undefined
}

function previewOf(content) {
  return content.length > PREVIEW_CHARS ? `${content.slice(0, PREVIEW_CHARS)}…` : content
}

function clean(value) {
  return stripUndefined(value)
}

// ── runtime (shared by the four providers) ──────────────────────────────────

function createRuntime(options) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const requested = Number(options.pipeCapacity)
  const pipeCapacity = Number.isFinite(requested) && requested >= 1
    ? Math.min(Math.floor(requested), DEFAULT_PIPE_CAPACITY)
    : DEFAULT_PIPE_CAPACITY
  const runtime = {
    now,
    pipeCapacity,
    /** Absolute JSON path, or undefined for memory-only runtimes (tests). */
    stateFile: typeof options.stateFile === 'string' && options.stateFile.trim().length > 0
      ? resolve(options.stateFile.trim())
      : undefined,
    saveTimer: undefined,
    /** sessionId → { seq, tokens, toolCalls } incremental usage watermark. */
    tokenCache: new Map(),
    /** rootSessionId → mutable pipeline state (goal, budget, termination, clocks). */
    pipelines: new Map(),
    /** rootSessionId → explicit stage overrides (ORCHESTRATE/EXECUTE/VALIDATE). */
    assignments: new Map(),
    /** rootSessionId → { seq, messages[] }, bounded FIFO ring. */
    pipes: new Map(),
    /** `${rootSessionId}:${artifactId}` → artifact record. */
    artifacts: new Map(),
    artifactSeq: 0,
    notes: [],
    disposed: false,
  }
  loadRuntimeState(runtime)
  return runtime
}

// ── persisted state ────────────────────────────────────────────────────────
// The runtime is small JSON: per root a pipeline state, its stage assignments,
// its pipe ring and its artifacts. Load/restore is best-effort — a corrupt or
// future document must never break activation.

function intOf(value, fallback = 0) {
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

function stateSnapshot(runtime) {
  const pipelines = {}
  for (const [root, state] of runtime.pipelines) {
    const pipe = runtime.pipes.get(root)
    pipelines[root] = {
      goal: typeof state.goal === 'string' ? state.goal : '',
      budget: {
        maxTurns: intOf(state.budget?.maxTurns),
        maxTokens: intOf(state.budget?.maxTokens),
        maxToolCalls: intOf(state.budget?.maxToolCalls),
        onExceeded: state.budget?.onExceeded === 'terminate' ? 'terminate' : 'block',
      },
      turnsUsed: intOf(state.turnsUsed),
      tokensUsed: intOf(state.tokensUsed),
      toolCallsUsed: intOf(state.toolCallsUsed),
      pendingAdvance: state.pendingAdvance ?? null,
      cruise: state.cruise ?? null,
      stagePolicies: state.stagePolicies ?? {},
      terminated: state.terminated === true,
      terminatedReason: typeof state.terminatedReason === 'string' ? state.terminatedReason : null,
      createdAt: intOf(state.createdAt),
      updatedAt: intOf(state.updatedAt),
      contracts: state.contracts ?? {},
      validation: state.validation ?? null,
      lastAdvancedAt: Number.isFinite(state.lastAdvancedAt) ? state.lastAdvancedAt : null,
      paused: state.paused === true,
      pausedReason: typeof state.pausedReason === 'string' ? state.pausedReason : null,
      knownSessions: Array.isArray(state.knownSessions) ? state.knownSessions.filter(id => typeof id === 'string') : [],
      knownSessionsDropped: intOf(state.knownSessionsDropped),
      assignments: runtime.assignments.get(root) ?? {},
      messages: pipe === undefined ? [] : pipe.messages.map(message => ({ ...message })),
      seq: pipe === undefined ? 0 : intOf(pipe.seq),
      pipeOverflow: pipe === undefined ? null : { ...pipe.overflow },
      artifacts: [...runtime.artifacts.values()]
        .filter(record => record.rootSessionId === root)
        .map(record => ({ ...record })),
    }
  }
  // Persist the per-session usage watermarks so a restart resumes scanning from
  // the last counted event instead of replaying entire session logs.
  const meters = {}
  let meterCount = 0
  for (const [sessionId, cache] of runtime.tokenCache) {
    if (meterCount >= MAX_METER_CACHE) break
    meterCount += 1
    meters[sessionId] = {
      seq: intOf(cache.seq),
      tokens: intOf(cache.tokens),
      toolCalls: intOf(cache.toolCalls),
      // Persist the last-run receipt so a restarted panel still shows what the
      // last turn did, even when the session itself is cold.
      lastRun: cache.lastRun ?? null,
    }
  }
  return { version: STATE_VERSION, savedAt: runtime.now(), pipelines, meters }
}

/** Flush the runtime snapshot to disk (atomic rename); no-op for memory-only. */
function flushRuntimeState(runtime) {
  if (runtime.stateFile === undefined) return { ok: true, skipped: true }
  const document = stateSnapshot(runtime)
  let json
  try { json = JSON.stringify(document) } catch { return { ok: false, code: 'INVALID_STATE', message: 'pipeline state is not serializable' } }
  if (json.length > MAX_STATE_BYTES) return { ok: false, code: 'OUT_OF_RANGE', message: 'pipeline state exceeds the size limit' }
  try {
    mkdirSync(dirname(runtime.stateFile), { recursive: true })
    const temporary = `${runtime.stateFile}.${process.pid}.tmp`
    writeFileSync(temporary, json, 'utf8')
    renameSync(temporary, runtime.stateFile)
    return { ok: true, file: runtime.stateFile }
  } catch (error) {
    return { ok: false, code: 'INTERNAL', message: String(error?.message ?? error) }
  }
}

/**
 * Force an immediate atomic write, bypassing the debounce. High-value
 * transitions (verdict, artifact commit, termination) must not sit in the
 * 120ms window where a killed process would lose them.
 */
function persistNow(runtime) {
  if (runtime.stateFile === undefined) return { ok: true, skipped: true }
  if (runtime.saveTimer !== undefined) {
    clearTimeout(runtime.saveTimer)
    runtime.saveTimer = undefined
  }
  try {
    return flushRuntimeState(runtime)
  } catch (error) {
    return { ok: false, code: 'INTERNAL', message: String(error?.message ?? error) }
  }
}

/** Debounced write-through; failures stay silent (state is a convenience). */
function markDirty(runtime) {
  if (runtime.stateFile === undefined || runtime.disposed === true) return
  if (runtime.saveTimer !== undefined) return
  runtime.saveTimer = setTimeout(() => {
    runtime.saveTimer = undefined
    try { flushRuntimeState(runtime) } catch { /* persistence is best effort */ }
  }, PERSIST_DEBOUNCE_MS)
  runtime.saveTimer.unref?.()
}

function touchPipeline(runtime, state) {
  state.updatedAt = runtime.now()
  markDirty(runtime)
}

function loadRuntimeState(runtime) {
  if (runtime.stateFile === undefined) return
  let document
  try { document = JSON.parse(readFileSync(runtime.stateFile, 'utf8')) } catch { return }
  if (document === null || typeof document !== 'object' || document.version !== STATE_VERSION) return
  const pipelines = document.pipelines
  if (pipelines === null || typeof pipelines !== 'object') return
  const at = runtime.now()
  let maxArtifactSeq = 0
  for (const [root, entry] of Object.entries(pipelines)) {
    if (typeof root !== 'string' || root.length === 0) continue
    if (entry === null || typeof entry !== 'object') continue
    const contracts = {}
    if (entry.contracts !== null && typeof entry.contracts === 'object') {
      for (const stage of ASSIGNABLE_STAGES) {
        const raw = entry.contracts[stage]
        if (raw === null || typeof raw !== 'object') continue
        const contract = {}
        for (const field of ['input', 'output', 'acceptance']) {
          if (typeof raw[field] === 'string' && raw[field].trim().length > 0) {
            contract[field] = raw[field].trim().slice(0, MAX_CONTRACT_FIELD)
          }
        }
        if (Object.keys(contract).length === 0) continue
        contract.updatedAt = intOf(raw.updatedAt, at)
        contracts[stage] = contract
      }
    }
    // loaded below once the pipeline loop is done; see meters restore after it
    runtime.pipelines.set(root, {
      goal: typeof entry.goal === 'string' ? entry.goal : '',
      budget: {
        maxTurns: intOf(entry.budget?.maxTurns),
        maxTokens: intOf(entry.budget?.maxTokens),
        maxToolCalls: intOf(entry.budget?.maxToolCalls),
        onExceeded: entry.budget?.onExceeded === 'terminate' ? 'terminate' : 'block',
      },
      turnsUsed: intOf(entry.turnsUsed),
      tokensUsed: intOf(entry.tokensUsed),
      toolCallsUsed: intOf(entry.toolCallsUsed),
      cruise: (() => {
        const raw = entry.cruise
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
          return { enabled: false, maxSendBacks: 2, sendBacks: 0, handledRound: 0, lastAutoAt: null, lastRelayAt: null, stopped: null }
        }
        return {
          enabled: raw.enabled === true,
          maxSendBacks: Math.max(1, Math.min(5, intOf(raw.maxSendBacks, 2))),
          sendBacks: Math.max(0, intOf(raw.sendBacks)),
          handledRound: Math.max(0, intOf(raw.handledRound)),
          lastAutoAt: Number.isFinite(raw.lastAutoAt) ? raw.lastAutoAt : null,
          lastRelayAt: Number.isFinite(raw.lastRelayAt) ? raw.lastRelayAt : null,
          stopped: typeof raw.stopped === 'string' ? raw.stopped.slice(0, 120) : null,
        }
      })(),
      pendingAdvance: entry.pendingAdvance !== null && typeof entry.pendingAdvance === 'object'
        && stageOf(entry.pendingAdvance.stage) !== undefined
        ? {
          stage: entry.pendingAdvance.stage,
          text: typeof entry.pendingAdvance.text === 'string' ? entry.pendingAdvance.text.slice(0, MAX_PIPE_TEXT) : '',
          attempts: intOf(entry.pendingAdvance.attempts),
          at: Number.isFinite(entry.pendingAdvance.at) ? entry.pendingAdvance.at : at,
          lastError: typeof entry.pendingAdvance.lastError === 'string' ? entry.pendingAdvance.lastError.slice(0, 300) : null,
        }
        : null,
      stagePolicies: (() => {
        if (entry.stagePolicies === null || typeof entry.stagePolicies !== 'object' || Array.isArray(entry.stagePolicies)) return {}
        const policies = {}
        for (const [stage, policy] of Object.entries(entry.stagePolicies)) {
          if (!STAGES.includes(stage) || policy === null || typeof policy !== 'object') continue
          const preset = textOf(policy.preset)
          if (preset !== undefined && preset.length > 0) policies[stage] = { preset: preset.slice(0, 120) }
        }
        return policies
      })(),
      terminated: entry.terminated === true,
      terminatedReason: typeof entry.terminatedReason === 'string' ? entry.terminatedReason : null,
      contracts,
      lastAdvancedAt: Number.isFinite(entry.lastAdvancedAt) ? entry.lastAdvancedAt : null,
      paused: entry.paused === true,
      pausedReason: typeof entry.pausedReason === 'string' ? entry.pausedReason : null,
      knownSessions: Array.isArray(entry.knownSessions)
        ? entry.knownSessions.filter(id => typeof id === 'string').slice(0, MAX_KNOWN_SESSIONS)
        : [],
      knownSessionsDropped: intOf(entry.knownSessionsDropped),
      validation: entry.validation !== null && typeof entry.validation === 'object'
        && (entry.validation.verdict === 'pass' || entry.validation.verdict === 'send_back')
        ? {
          verdict: entry.validation.verdict,
          note: typeof entry.validation.note === 'string' ? entry.validation.note.slice(0, MAX_VERDICT_NOTE) : null,
          at: intOf(entry.validation.at, at),
          round: intOf(entry.validation.round),
        }
        : null,
      createdAt: intOf(entry.createdAt, at),
      updatedAt: intOf(entry.updatedAt, at),
    })
    // Stage assignments are validated again so an old file cannot inject
    // unknown stages or non-string session ids into the derivation.
    const assignments = {}
    if (entry.assignments !== null && typeof entry.assignments === 'object') {
      for (const stage of ASSIGNABLE_STAGES) {
        const list = entry.assignments[stage]
        if (!Array.isArray(list)) continue
        const ids = [...new Set(list.filter(id => typeof id === 'string' && id.length > 0))]
        if (ids.length > 0) assignments[stage] = ids
      }
    }
    if (Object.keys(assignments).length > 0) runtime.assignments.set(root, assignments)
    const messages = Array.isArray(entry.messages)
      ? entry.messages.filter(message => message !== null && typeof message === 'object'
        && stageOf(message.from) !== undefined && stageOf(message.to) !== undefined
        && message.from !== message.to && typeof message.text === 'string')
        .slice(-runtime.pipeCapacity)
      : []
    const seq = Math.max(intOf(entry.seq), ...messages.map(message => intOf(message.seq)))
    if (messages.length > 0 || seq > 0) {
      const overflow = entry.pipeOverflow !== null && typeof entry.pipeOverflow === 'object'
        ? {
          evicted: intOf(entry.pipeOverflow.evicted),
          rejected: intOf(entry.pipeOverflow.rejected),
          lastAt: Number.isFinite(entry.pipeOverflow.lastAt) ? entry.pipeOverflow.lastAt : null,
          lastReason: typeof entry.pipeOverflow.lastReason === 'string' ? entry.pipeOverflow.lastReason.slice(0, 200) : null,
        }
        : { evicted: 0, rejected: 0, lastAt: null, lastReason: null }
      runtime.pipes.set(root, { seq, messages, overflow })
    }
    if (Array.isArray(entry.artifacts)) {
      for (const artifact of entry.artifacts) {
        if (artifact === null || typeof artifact !== 'object') continue
        const id = typeof artifact.id === 'string' ? artifact.id : undefined
        if (id === undefined) continue
        if (!/^art-[0-9]+$/u.test(id)) continue
        const suffix = Number(id.slice(4))
        if (Number.isInteger(suffix)) maxArtifactSeq = Math.max(maxArtifactSeq, suffix)
        runtime.artifacts.set(artifactKey(root, id), {
          id,
          rootSessionId: root,
          title: typeof artifact.title === 'string' ? artifact.title : id,
          content: typeof artifact.content === 'string' ? artifact.content : '',
          preview: typeof artifact.preview === 'string' ? artifact.preview : previewOf(typeof artifact.content === 'string' ? artifact.content : ''),
          version: Math.max(1, intOf(artifact.version, 1)),
          state: artifact.state === 'committed' ? 'committed' : 'draft',
          createdAt: intOf(artifact.createdAt, at),
          updatedAt: intOf(artifact.updatedAt, at),
          history: Array.isArray(artifact.history) ? artifact.history.filter(item => item !== null && typeof item === 'object') : [],
          ...artifact.committedBy === undefined ? {} : { committedBy: String(artifact.committedBy) },
        })
      }
    }
  }
  runtime.artifactSeq = maxArtifactSeq
  // Resume incremental usage scanning from persisted watermarks (bounded).
  const meters = document.meters
  if (meters !== null && typeof meters === 'object' && !Array.isArray(meters)) {
    let restored = 0
    for (const [sessionId, cache] of Object.entries(meters)) {
      if (restored >= MAX_METER_CACHE) break
      if (typeof sessionId !== 'string' || sessionId.length === 0) continue
      if (cache === null || typeof cache !== 'object') continue
      const seq = intOf(cache.seq)
      const tokens = intOf(cache.tokens)
      const toolCalls = intOf(cache.toolCalls)
      if (seq < 0 || tokens < 0 || toolCalls < 0) continue
      const rawRun = cache.lastRun
      const lastRun = rawRun !== null && typeof rawRun === 'object' && Number.isFinite(Number(rawRun.at))
        ? {
          at: Number(rawRun.at),
          durationMs: Number.isFinite(Number(rawRun.durationMs)) ? Math.max(0, Number(rawRun.durationMs)) : null,
          toolCalls: Math.max(0, intOf(rawRun.toolCalls)),
          tokens: Math.max(0, intOf(rawRun.tokens)),
          tools: rawRun.tools !== null && typeof rawRun.tools === 'object' && !Array.isArray(rawRun.tools)
            ? Object.fromEntries(Object.entries(rawRun.tools).filter(([name, count]) => typeof name === 'string' && Number.isFinite(Number(count))).map(([name, count]) => [name, Number(count)]))
            : {},
          text: typeof rawRun.text === 'string' ? rawRun.text.slice(0, 240) : null,
        }
        : null
      runtime.tokenCache.set(sessionId, { seq, tokens, toolCalls, lastRun })
      restored += 1
    }
  }
}

function disposeRuntime(runtime) {
  if (runtime.disposed === true) return
  try { runtime.offSessionEvent?.() } catch { /* teardown only */ }
  clearPendingAdvance(runtime)
  if (runtime.saveTimer !== undefined) {
    clearTimeout(runtime.saveTimer)
    runtime.saveTimer = undefined
  }
  try { flushRuntimeState(runtime) } catch { /* teardown only */ }
  runtime.disposed = true
  runtime.pipelines.clear()
  runtime.assignments.clear()
  runtime.pipes.clear()
  runtime.artifacts.clear()
  runtime.artifactSeq = 0
  runtime.notes = []
}

function ensureRuntimeUsable(runtime) {
  return runtime.disposed === true ? fail('NOT_SUPPORTED', 'the pipeline runtime was disposed') : undefined
}

/** Tokens carried by one usage record (totalTokens wins; 0 when unusable). */
function tokensOfUsage(usage) {
  if (usage === null || typeof usage !== 'object') return 0
  const total = Number(usage.totalTokens)
  if (Number.isFinite(total) && total > 0) return Math.round(total)
  const input = Number(usage.inputTokens)
  const output = Number(usage.outputTokens)
  const summed = (Number.isFinite(input) ? input : 0) + (Number.isFinite(output) ? output : 0)
  return Number.isFinite(summed) && summed > 0 ? Math.round(summed) : 0
}

/** Remember pipeline member sessions so retired executors keep their tokens. */
function rememberSessions(runtime, state, ids) {
  if (state === undefined || state === null) return
  const known = new Set(Array.isArray(state.knownSessions) ? state.knownSessions : [])
  let changed = false
  for (const id of ids) {
    if (typeof id !== 'string' || id === '' || known.has(id)) continue
    known.add(id)
    changed = true
    // Bounded FIFO: drop the oldest remembered session when the cache is full,
    // never the root pipeline session itself.
    while (known.size > MAX_KNOWN_SESSIONS) {
      const oldest = known.values().next().value
      if (oldest === undefined || oldest === ids[0]) break
      known.delete(oldest)
      state.knownSessionsDropped = intOf(state.knownSessionsDropped) + 1
    }
  }
  if (changed) {
    state.knownSessions = [...known]
    markDirty(runtime)
  }
}

/**
 * Pull token usage from the sessions service: every known member session's
 * `assistant/message` events carry provider usage. Scanning is incremental via
 * a per-session sequence watermark, so each event is counted once.
 */
function pullTokenUsage(runtime, state, rootSessionId) {
  const sessions = runtime.sessions
  if (sessions === undefined || sessions === null || typeof sessions.get !== 'function') {
    return Math.max(intOf(state?.tokensUsed), runtime.tokensByRoot?.get(rootSessionId) ?? 0)
  }
  const known = new Set([rootSessionId, ...(Array.isArray(state?.knownSessions) ? state.knownSessions : [])])
  let total = 0
  let toolCalls = 0
  for (const sessionId of known) {
    let session
    try {
      session = sessions.get(sessionId)
    } catch {
      session = undefined
    }
    const cache = runtime.tokenCache.get(sessionId) ?? { seq: 0, tokens: 0, toolCalls: 0 }
    if (session === undefined || session === null) {
      // A retired/cold session may no longer be readable; its persisted meter
      // still counts toward the pipeline budget.
      total += cache.tokens
      toolCalls += cache.toolCalls
      continue
    }
    let end = Number(session.seq)
    if (!Number.isFinite(end)) end = cache.seq
    if (end > cache.seq && typeof session.snapshotEvents === 'function') {
      let events = []
      try {
        events = session.snapshotEvents(cache.seq, end) ?? []
      } catch {
        events = []
      }
      const digest = cache.digest ?? { startedAt: null, toolCalls: 0, tokens: 0, text: null, tools: {} }
      for (const event of events) {
        const type = event?.type
        if (type === 'turn/start') {
          digest.startedAt = Number(event.time) || null
          digest.toolCalls = 0
          digest.tokens = 0
          digest.text = null
          digest.tools = {}
          digest.active = true
          continue
        }
        // Session events keep the projected payload under `data`; older seeded
        // shapes may expose `usage` directly.
        if (type === 'assistant/message') {
          const usageTokens = tokensOfUsage(event.data?.usage ?? event.usage)
          cache.tokens += usageTokens
          digest.tokens += usageTokens
          const text = digestTextOf(event)
          if (text !== undefined) digest.text = text
        }
        // Tool-call meter: one `tool/call` per dispatched tool invocation, so a
        // maxToolCalls budget can stop a runaway loop between advances.
        else if (type === 'tool/call') {
          cache.toolCalls += 1
          digest.toolCalls += 1
          const name = textOf(event.data?.name)
          if (name !== undefined) digest.tools[name] = (digest.tools[name] ?? 0) + 1
        } else if (type === 'turn/end') {
          // Structured last-run receipt for the member card: what the last turn
          // did, how long it took, how much it cost, and a readable excerpt.
          cache.lastRun = {
            at: Number(event.time) || null,
            durationMs: digest.startedAt === null || Number(event.time) === undefined
              ? null
              : Math.max(0, Number(event.time) - digest.startedAt),
            toolCalls: digest.toolCalls,
            tokens: digest.tokens,
            tools: { ...digest.tools },
            text: digest.text === null ? null : digest.text.slice(0, 240),
          }
          digest.active = false
        }
      }
      cache.digest = digest
      cache.seq = end
      runtime.tokenCache.set(sessionId, cache)
    }
    total += cache.tokens
    toolCalls += cache.toolCalls
  }
  const metered = Math.max(total, runtime.tokensByRoot?.get(rootSessionId) ?? 0, intOf(state?.tokensUsed))
  if (state !== undefined && state !== null) {
    if (state.tokensUsed !== metered) {
      state.tokensUsed = metered
      // Persist the meter lazily through the same debounced write-through.
      markDirty(runtime)
    }
    if (intOf(state.toolCallsUsed) !== toolCalls) {
      state.toolCallsUsed = toolCalls
      markDirty(runtime)
    }
  }
  return metered
}

/** Text of one assistant message event, when the session log carries blocks. */
function digestTextOf(event) {
  const content = event?.data?.message?.content
  if (!Array.isArray(content)) return undefined
  const text = content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
  return text === '' ? undefined : text
}

/** Tool calls metered so far for one pipeline root. */
function toolCallTotal(runtime, state) {
  return Math.max(intOf(state?.toolCallsUsed), 0)
}

/** Tokens metered so far for one pipeline root. */
function tokenTotal(runtime, state, rootSessionId) {
  return pullTokenUsage(runtime, state, rootSessionId)
}

/** True when the pipeline was explicitly terminated (no state creation). */
function stateOfTerminated(runtime, rootSessionId) {
  return runtime.pipelines.get(rootSessionId)?.terminated === true
}

/**
 * Terminated pipelines are a read-only archive: assignments, goal/budget/
 * contract edits and artifact mutations are refused, while reads and the pipe
 * audit trail stay available.
 */
function ensureNotTerminated(runtime, rootSessionId, action) {
  const state = runtime.pipelines.get(rootSessionId)
  if (state?.terminated !== true) return undefined
  return fail('CONFLICT', `the pipeline is terminated; ${action} is closed (read-only archive)`, {
    retryable: false,
    details: { terminatedReason: state.terminatedReason ?? null, action },
  })
}

function ensurePipelineState(runtime, rootSessionId) {
  let state = runtime.pipelines.get(rootSessionId)
  if (state === undefined) {
    const at = runtime.now()
    state = {
      goal: '',
      budget: { maxTurns: 0, maxTokens: 0, maxToolCalls: 0, onExceeded: 'block' },
      turnsUsed: 0,
      tokensUsed: 0,
      toolCallsUsed: 0,
      /** Per-stage execution policy (VALIDATE can pin a read-only agent preset). */
      stagePolicies: {},
      /** A refused advance is retried a bounded number of times. */
      pendingAdvance: null,
      /** Bounded semi-automatic hand-off ("cruise"): off by default. */
      cruise: {
        enabled: false,
        maxSendBacks: 2,
        sendBacks: 0,
        handledRound: 0,
        lastAutoAt: null,
        lastRelayAt: null,
        stopped: null,
      },
      terminated: false,
      terminatedReason: null,
      /** stage → { input, output, acceptance, updatedAt } */
      contracts: {},
      /** Latest validation verdict: { verdict, note, at, round }. */
      validation: null,
      /** Epoch of the last successful advance (null before the first one). */
      lastAdvancedAt: null,
      /** Soft hold: advances are refused until resume; nothing is terminated. */
      paused: false,
      pausedReason: null,
      /** Sessions ever seen in this pipeline (token attribution survives retire). */
      knownSessions: [],
      knownSessionsDropped: 0,
      createdAt: at,
      updatedAt: at,
    }
    runtime.pipelines.set(rootSessionId, state)
  }
  return state
}

function hasArtifacts(runtime, rootSessionId) {
  for (const record of runtime.artifacts.values()) {
    if (record.rootSessionId === rootSessionId) return true
  }
  return false
}

// ── store observation (the only data source: already-reconciled Matters) ───

function emptyObservation() {
  return {
    order: [],
    records: new Map(),
    sessions: new Map(),
    agents: new Map(),
    liveSessions: new Set(),
    events: [],
    mcps: [],
    approvals: [],
    workspaces: new Map(),
  }
}

function sessionRecord(id, session, agent, approvalPending) {
  const pending = arrayOf(read(agent, 'status.pending'))
  return {
    id,
    title: textOf(read(session, 'status.title'))
      ?? textOf(read(agent, 'status.title'))
      ?? textOf(read(session, 'label')),
    origin: textOf(read(agent, 'status.origin')) ?? textOf(read(session, 'status.origin')),
    // The live dsh/agent projection spells this `parentSession`; the pipeline
    // contract in docs/pipeline-lanes.md spells it `parentSessionId`. Accept
    // both so a spec-conformant or a stock Host both derive the same tree.
    parentSessionId: textOf(read(agent, 'status.parentSessionId'))
      ?? textOf(read(agent, 'status.parentSession'))
      ?? textOf(read(session, 'status.parentSessionId'))
      ?? textOf(read(session, 'status.parentSession')),
    lane: textOf(read(agent, 'status.lane')),
    // dsh/session is the authority on liveness: the agent projection can keep
    // lane=RUN after a subagent's turn ended (retired session), so member state
    // must clamp to the session's live flag instead of trusting a stale lane.
    live: session === undefined ? undefined : read(session, 'status.live') === true,
    pendingCount: pending.length + (approvalPending ? 1 : 0),
  }
}

function observeStore(hub) {
  let matters
  try {
    const all = hub?.store?.all?.()
    matters = Array.isArray(all) ? all : []
  } catch {
    return emptyObservation()
  }
  const sessions = new Map()
  const agents = new Map()
  const events = []
  const mcps = []
  const approvals = []
  const workspaces = new Map()
  for (const matter of matters) {
    if (!isRecord(matter)) continue
    const kind = shortKind(matter)
    const id = keyOf(matter.id)
    if (kind === 'session') {
      if (id !== undefined) sessions.set(id, matter)
    } else if (kind === 'agent') {
      const sessionId = textOf(read(matter, 'status.session')) ?? id
      if (sessionId !== undefined) agents.set(sessionId, matter)
    } else if (kind === 'event') {
      events.push(matter)
    } else if (kind === 'mcp') {
      mcps.push(matter)
    } else if (kind === 'approval') {
      approvals.push(matter)
    } else if (kind === 'workspace') {
      // Rows carry status.workspaceId; the singleton board does not.
      const workspaceId = textOf(read(matter, 'status.workspaceId'))
      if (workspaceId !== undefined && workspaceId !== 'registry') {
        workspaces.set(workspaceId, {
          id: workspaceId,
          title: textOf(read(matter, 'status.title')) ?? textOf(read(matter, 'label')) ?? workspaceId,
          path: textOf(read(matter, 'status.path')) ?? null,
          order: intOf(read(matter, 'status.order')),
          sessionIds: new Set(arrayOf(read(matter, 'status.sessionIds')).map(id => textOf(id)).filter(id => id !== undefined)),
        })
      }
    }
  }
  // Live roots: every live dsh/session is the primary source. A host that
  // only reconciles agents (sessions service absent) still gets one pipeline
  // per live agent instead of an empty board.
  const order = []
  for (const [id, matter] of sessions) {
    if (read(matter, 'status.live') === true) order.push(id)
  }
  if (order.length === 0 && agents.size > 0) {
    for (const id of agents.keys()) order.push(id)
  }
  const approvalPending = new Set()
  for (const matter of approvals) {
    if (read(matter, 'status.state') !== 'pending') continue
    const session = textOf(read(matter, 'status.session'))
    if (session !== undefined) approvalPending.add(session)
  }
  const records = new Map()
  for (const id of order) records.set(id, sessionRecord(id, sessions.get(id), agents.get(id), approvalPending.has(id)))
  return { order, records, sessions, agents, liveSessions: new Set(order), events, mcps, approvals, workspaces }
}

function recordFor(observation, id) {
  const known = observation.records.get(id)
  if (known !== undefined) return known
  const record = sessionRecord(id, observation.sessions.get(id), observation.agents.get(id), false)
  observation.records.set(id, record)
  return record
}

function memberState(record) {
  if (record.pendingCount > 0) return 'waiting'
  // A retired session can still carry a stale agent lane=RUN; it is idle, not
  // running. Only live sessions (or hosts without a session projection) keep
  // the lane-derived state.
  if (record.live === false) return 'idle'
  if (record.lane === 'RUN') return 'running'
  if (record.lane === undefined) return 'cold'
  return 'idle'
}

function memberOf(record, rootSessionId) {
  return {
    sessionId: record.id,
    title: record.title ?? record.id,
    state: memberState(record),
    origin: record.origin ?? (record.id === rootSessionId ? 'root' : null),
    ...record.live === undefined ? {} : { live: record.live },
  }
}

function aggregateStageState(members, terminated) {
  if (terminated) return 'done'
  const states = members.map(member => member.state)
  if (states.includes('waiting')) return 'waiting'
  if (states.includes('running')) return 'running'
  return 'idle'
}

function coldNote(members) {
  if (members.length === 0) return null
  return members.every(member => member.state === 'cold')
    ? 'session state is cold: no live dsh/agent object was observed for this stage'
    : null
}

/** A pipeline is derived only for top-level sessions; subagents stay members. */
function isTopLevelSession(record) {
  if (record === undefined) return false
  if (record.origin === 'subagent') return false
  return record.parentSessionId === undefined
}

function topLevelSessionIds(observation) {
  return observation.order.filter(id => isTopLevelSession(observation.records.get(id)))
}

function autoExecuteIds(rootSessionId, observation) {
  const ids = []
  for (const id of observation.order) {
    const record = observation.records.get(id)
    if (record === undefined) continue
    if (record.origin === 'subagent' && record.parentSessionId === rootSessionId) ids.push(id)
  }
  return ids
}

/** Current session ids of one stage: an explicit override, or the derivation. */
function stageIds(runtime, rootSessionId, stage, observation) {
  const overrides = runtime.assignments.get(rootSessionId) ?? {}
  const assigned = overrides[stage]
  if (stage === 'ORCHESTRATE') return assigned === undefined ? [rootSessionId] : [...assigned]
  if (stage === 'EXECUTE') return assigned === undefined ? autoExecuteIds(rootSessionId, observation) : [...assigned]
  if (stage === 'VALIDATE') return assigned === undefined ? [] : [...assigned]
  return []
}

function toolCallRows(events, memberIds) {
  const starts = new Map()
  const completed = new Set()
  for (const matter of events) {
    const status = read(matter, 'status')
    if (!isRecord(status)) continue
    if (status.name !== 'tools/execute') continue
    const facts = isRecord(status.facts) ? status.facts : {}
    const sessionId = textOf(facts.sessionId)
    const callId = textOf(facts.callId)
    if (sessionId === undefined || callId === undefined || !memberIds.has(sessionId)) continue
    if (status.phase === 'start') {
      starts.set(callId, {
        seq: Number.isFinite(status.seq) ? status.seq : 0,
        entry: clean({
          sessionId,
          toolName: textOf(facts.toolName) ?? null,
          phase: 'start',
          at: Number.isFinite(status.at) ? status.at : null,
          callId,
        }),
      })
    } else if (status.phase === 'end') {
      completed.add(callId)
    }
  }
  const rows = [...starts.values()].sort((left, right) => left.seq - right.seq)
  return {
    running: rows.filter(row => !completed.has(row.entry.callId)),
    completed: rows.filter(row => completed.has(row.entry.callId)),
  }
}

function mcpServers(mcps) {
  const servers = []
  for (const matter of mcps) {
    const status = isRecord(read(matter, 'status')) ? matter.status : {}
    const nested = isRecord(status.status) ? status.status : {}
    const id = textOf(status.name) ?? textOf(matter.id) ?? textOf(matter.label) ?? 'mcp'
    servers.push(clean({
      id,
      label: textOf(matter.label) ?? id,
      state: textOf(nested.state) ?? textOf(read(matter, 'meta.lifecycle')) ?? 'unknown',
    }))
  }
  return servers
}

function humanPending(approvals, memberIds) {
  const pending = []
  for (const matter of approvals) {
    const status = isRecord(read(matter, 'status')) ? matter.status : {}
    if (status.state !== 'pending') continue
    const session = textOf(status.session)
    if (session === undefined || !memberIds.has(session)) continue
    pending.push(clean({
      id: textOf(status.id) ?? textOf(matter.id) ?? 'approval',
      kind: textOf(status.kind) ?? 'tool',
      session,
      toolName: textOf(status.toolName) ?? null,
      askedAt: textOf(status.askedAt) ?? null,
    }))
  }
  return pending
}

function artifactSummaries(runtime, rootSessionId) {
  const summaries = []
  for (const record of runtime.artifacts.values()) {
    if (record.rootSessionId !== rootSessionId) continue
    summaries.push({ id: record.id, title: record.title, version: record.version, state: record.state })
  }
  return summaries.sort((left, right) => left.id.localeCompare(right.id))
}

// ── pipeline snapshot ───────────────────────────────────────────────────────

/** Render a stage contract as the prompt suffix `advance` appends. */
function formatContractText(contract) {
  if (contract === null || typeof contract !== 'object') return ''
  const lines = []
  for (const field of ['input', 'output', 'acceptance']) {
    const value = contract[field]
    if (typeof value === 'string' && value.trim().length > 0) lines.push(`${field}: ${value.trim()}`)
  }
  return lines.length === 0 ? '' : `[stage contract]\n${lines.join('\n')}`
}

/**
 * Queue one prompt into every live session of a stage, respecting the global
 * turn budget and appending the stage contract. Shared by `advance` and by a
 * `verdict{send_back, advance:true}` nudge. Returns a plain outcome object so
 * both callers can shape their own envelope/warnings.
 */
function clearPendingAdvance(runtime) {
  if (runtime.advanceRetryTimer !== undefined) {
    clearTimeout(runtime.advanceRetryTimer)
    runtime.advanceRetryTimer = undefined
  }
}

/** Retry a refused advance once the short backoff elapses. */
function scheduleAdvanceRetry(runtime, env, hub, rootSessionId, stage, text) {
  if (runtime.advanceRetryTimer !== undefined || runtime.disposed === true) return
  runtime.advanceRetryTimer = setTimeout(() => {
    runtime.advanceRetryTimer = undefined
    if (runtime.disposed === true) return
    const state = runtime.pipelines.get(rootSessionId)
    if (state?.pendingAdvance === null || state?.pendingAdvance === undefined) return
    performAdvance(runtime, env, hub, rootSessionId, stage, text).catch(() => {})
  }, runtime.advanceRetryDelayMs)
  runtime.advanceRetryTimer.unref?.()
}

async function performAdvance(runtime, env, hub, rootSessionId, stage, requestedText) {
  if (runtime.disposed === true) return { ok: false, code: 'NOT_SUPPORTED', message: 'the pipeline runtime was disposed' }
  if (stage === undefined) {
    return { ok: false, code: 'INVALID_ARGUMENT', message: `advance requires stage to be one of ${STAGES.join(', ')}`, details: { available: [...STAGES] } }
  }
  const state = ensurePipelineState(runtime, rootSessionId)
  if (state.terminated === true) {
    return { ok: false, code: 'CONFLICT', message: 'the pipeline is terminated; advance is closed', details: { terminatedReason: state.terminatedReason ?? null } }
  }
  if (state.paused === true) {
    return { ok: false, code: 'CONFLICT', message: 'the pipeline is paused; resume it before advancing', details: { paused: true, pausedReason: state.pausedReason ?? null } }
  }
  const turnsUsed = Number(state.turnsUsed) || 0
  const maxTurns = Number(state.budget?.maxTurns) || 0
  const metersUsed = { turns: turnsUsed, tokens: tokenTotal(runtime, state, rootSessionId), tools: toolCallTotal(runtime, state) }
  const limits = {
    turns: maxTurns,
    tokens: Number(state.budget?.maxTokens) || 0,
    tools: Number(state.budget?.maxToolCalls) || 0,
  }
  const exhausted = ['turns', 'tokens', 'tools'].find(kind => limits[kind] > 0 && metersUsed[kind] >= limits[kind])
  if (exhausted !== undefined) {
    const label = exhausted === 'turns' ? 'turn' : exhausted === 'tokens' ? 'token' : 'tool-call'
    const unit = exhausted === 'tokens' ? ' tokens' : exhausted === 'tools' ? ' calls' : ''
    const detail = `${label} budget is exhausted (${metersUsed[exhausted]}/${limits[exhausted]}${unit})`
    const budgetDetails = {
      maxTurns, maxTokens: limits.tokens, maxToolCalls: limits.tools,
      turnsUsed: metersUsed.turns, tokensUsed: metersUsed.tokens, toolCallsUsed: metersUsed.tools,
    }
    if (state.budget?.onExceeded === 'terminate') {
      if (state.terminated !== true) {
        state.terminated = true
        state.terminatedReason = `${label} budget exhausted (${metersUsed[exhausted]}/${limits[exhausted]})`
        touchPipeline(runtime, state)
      }
      return {
        ok: false,
        code: 'CONFLICT',
        message: `the pipeline was terminated: ${detail}`,
        details: { ...budgetDetails, terminated: true, terminatedReason: state.terminatedReason },
      }
    }
    return {
      ok: false,
      code: 'CONFLICT',
      message: `the pipeline ${detail}; raise the budget with set_budget or terminate`,
      details: budgetDetails,
    }
  }
  if (env.agents === undefined) return { ok: false, code: 'NOT_SUPPORTED', message: 'the agents service is not mounted; advance is unavailable' }
  if (env.controller === undefined) return { ok: false, code: 'NOT_SUPPORTED', message: 'the Host session controller is not mounted; advance is unavailable' }
  const observation = observeStore(hub)
  const ids = stageIds(runtime, rootSessionId, stage, observation)
  rememberSessions(runtime, state, [rootSessionId, ...ids])
  if (ids.length === 0) return { ok: false, code: 'INVALID_ARGUMENT', message: `stage ${stage} has no sessions`, details: { stage } }
  const liveIds = ids.filter(id => observation.liveSessions.has(id))
  if (liveIds.length === 0) {
    return { ok: true, stage, advanced: [], failures: [], warnings: [`stage ${stage} has no live sessions`] }
  }
  const requested = typeof requestedText === 'string' && requestedText.trim().length > 0 ? requestedText : DEFAULT_ADVANCE_TEXT
  const contractText = formatContractText(state.contracts?.[stage])
  const text = contractText === '' ? requested : `${requested}\n\n${contractText}`
  const advanced = []
  const failures = []
  for (const sessionId of liveIds) {
    try {
      const signal = new AbortController().signal
      await env.controller.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text }],
      }, signal)
      advanced.push(sessionId)
    } catch (error) {
      failures.push({ sessionId, message: String(error?.message ?? error) })
    }
  }
  if (advanced.length > 0) {
    state.pendingAdvance = null
    if (runtime.advanceRetryTimer !== undefined) {
      clearTimeout(runtime.advanceRetryTimer)
      runtime.advanceRetryTimer = undefined
    }
  }
  state.turnsUsed += advanced.length
  if (advanced.length > 0) state.lastAdvancedAt = runtime.now()
  if (advanced.length === 0) {
    // A busy/rejecting target is retried a bounded number of times instead of
    // failing the hand-off outright.
    const attempts = intOf(state.pendingAdvance?.attempts)
    if (attempts < runtime.advanceRetryAttempts) {
      state.pendingAdvance = {
        stage,
        text: requested,
        attempts: attempts + 1,
        at: runtime.now(),
        lastError: failures[0]?.message ?? null,
      }
      touchPipeline(runtime, state)
      scheduleAdvanceRetry(runtime, env, hub, rootSessionId, stage, requested)
      return {
        ok: true,
        stage,
        advanced: [],
        failures,
        warnings: [`no live session accepted the advance prompt; retrying (attempt ${attempts + 1}/${runtime.advanceRetryAttempts})`],
      }
    }
    state.pendingAdvance = null
    touchPipeline(runtime, state)
    return { ok: false, code: 'PRECONDITION_FAILED', message: 'no live session accepted the advance prompt', details: { stage, failures } }
  }
  return {
    ok: true,
    stage,
    advanced,
    failures,
    warnings: failures.map(failure => `${failure.sessionId}: ${failure.message}`),
    ...failures.length > 0 ? { failed: failures } : {},
  }
}

/** Prompt text for a recruited stage member: contract + unread stage messages + instruction. */
function recruitPromptText(runtime, rootSessionId, stage, instruction) {
  const state = ensurePipelineState(runtime, rootSessionId)
  const lines = [`You are the ${stage} stage of the pipeline rooted at ${rootSessionId}.`]
  const contract = formatContractText(state.contracts?.[stage])
  if (contract !== '') lines.push('', contract)
  const pipe = runtime.pipes.get(rootSessionId)
  const pending = (pipe?.messages ?? []).filter(message => message.to === stage && message.delivered !== true)
  if (pending.length > 0) {
    lines.push('', '[unread stage messages]')
    for (const message of pending) lines.push(`- ${message.from} → ${stage}: ${message.text}`)
  }
  lines.push('', instruction)
  return lines.join('\n')
}

/**
 * Spawn-on-advance: recruit a fresh subagent into a stage that has no live
 * member (retired executors cannot be woken). Uses the Host subagent service
 * (`ctx.subagents`, provider "spawn"); the child starts from a self-contained
 * prompt (stage contract + unread stage messages + instruction) and is pinned
 * to the stage. Delivery is `caller`: the parent conversation is not notified.
 */
async function recruitStage(runtime, env, hub, rootSessionId, stage, options = {}) {
  if (runtime.disposed === true) return { ok: false, code: 'NOT_SUPPORTED', message: 'the pipeline runtime was disposed' }
  if (stage === undefined) return { ok: false, code: 'INVALID_ARGUMENT', message: `recruit requires stage to be one of ${ASSIGNABLE_STAGES.join(', ')}`, details: { available: [...ASSIGNABLE_STAGES] } }
  if (stage === 'ORCHESTRATE') return { ok: false, code: 'INVALID_ARGUMENT', message: 'ORCHESTRATE is the root session and cannot be recruited; assign or replace it instead', details: { stage } }
  const state = ensurePipelineState(runtime, rootSessionId)
  if (state.terminated === true) return { ok: false, code: 'CONFLICT', message: 'the pipeline is terminated; recruit is closed', details: { terminatedReason: state.terminatedReason ?? null } }
  if (state.paused === true) return { ok: false, code: 'CONFLICT', message: 'the pipeline is paused; resume it before recruiting', details: { paused: true } }
  const turnsUsed = Number(state.turnsUsed) || 0
  const maxTurns = Number(state.budget?.maxTurns) || 0
  const tokensUsedNow = tokenTotal(runtime, state, rootSessionId)
  const maxTokens = Number(state.budget?.maxTokens) || 0
  const toolCallsUsedNow = toolCallTotal(runtime, state)
  const maxToolCalls = Number(state.budget?.maxToolCalls) || 0
  if (maxTurns > 0 && turnsUsed >= maxTurns) {
    return { ok: false, code: 'CONFLICT', message: `the pipeline turn budget is exhausted (${turnsUsed}/${maxTurns}); raise maxTurns with set_budget or terminate`, details: { maxTurns, turnsUsed } }
  }
  if (maxTokens > 0 && tokensUsedNow >= maxTokens) {
    return { ok: false, code: 'CONFLICT', message: `the pipeline token budget is exhausted (${tokensUsedNow}/${maxTokens}); raise maxTokens with set_budget or terminate`, details: { maxTokens, tokensUsed: tokensUsedNow } }
  }
  if (maxToolCalls > 0 && toolCallsUsedNow >= maxToolCalls) {
    return { ok: false, code: 'CONFLICT', message: `the pipeline tool-call budget is exhausted (${toolCallsUsedNow}/${maxToolCalls}); raise maxToolCalls with set_budget or terminate`, details: { maxToolCalls, toolCallsUsed: toolCallsUsedNow } }
  }
  const observation = observeStore(hub)
  const ids = stageIds(runtime, rootSessionId, stage, observation)
  rememberSessions(runtime, state, [rootSessionId, ...ids])
  const liveIds = ids.filter(id => observation.liveSessions.has(id))
  if (liveIds.length > 0 && options.force !== true) {
    return {
      ok: false,
      code: 'CONFLICT',
      message: `stage ${stage} already has ${liveIds.length} live session(s); release them or pass force:true`,
      details: { stage, live: liveIds },
    }
  }
  const subagents = serviceOf(env.ctx, 'subagents')
  if (subagents === undefined || typeof subagents.startActivation !== 'function') {
    return { ok: false, code: 'NOT_SUPPORTED', message: 'the subagent service is not mounted; recruit is unavailable' }
  }
  let parent
  try {
    parent = env.agents?.get?.(rootSessionId)
  } catch {
    parent = undefined
  }
  if (parent === undefined) {
    return { ok: false, code: 'CONFLICT', message: 'the pipeline root session is not live; open its conversation before recruiting', details: { rootSessionId } }
  }
  const instruction = typeof options.instruction === 'string' && options.instruction.trim().length > 0
    ? options.instruction.trim()
    : DEFAULT_RECRUIT_INSTRUCTION
  const prompt = recruitPromptText(runtime, rootSessionId, stage, instruction)
  // A stage policy can pin a read-only agent preset for VALIDATE recruits; an
  // explicit recruit preset wins over the persisted policy.
  const requestedPreset = textOf(options.preset) ?? textOf(state.stagePolicies?.[stage]?.preset)
  const startRecruit = async presetId => {
    const signal = new AbortController().signal
    return subagents.startActivation({
      provider: typeof options.provider === 'string' && options.provider.trim() !== '' ? options.provider : 'spawn',
      label: `pipeline ${stage} recruit`,
      // startActivation takes ContentBlock[], exactly like a model message.
      prompt: [{ type: 'text', text: prompt }],
      parent,
      signal,
      delivery: 'caller',
      ...presetId === undefined ? {} : { agentPreset: presetId },
    })
  }
  let activation
  const warnings = []
  try {
    activation = await startRecruit(requestedPreset)
  } catch (error) {
    if (requestedPreset !== undefined) {
      // Backends that do not support preset selection reject the option; fall
      // back to the parent's composition but keep the intent visible.
      try {
        activation = await startRecruit(undefined)
        warnings.push(`agent preset "${requestedPreset}" was not accepted; recruited without a stage preset`)
      } catch (retryError) {
        return {
          ok: false,
          code: 'UNAVAILABLE',
          message: `no subagent backend accepted the recruit: ${String(retryError?.message ?? retryError)}`,
          details: { stage, preset: requestedPreset },
        }
      }
    } else {
      return {
        ok: false,
        code: 'UNAVAILABLE',
        message: `no subagent backend accepted the recruit: ${String(error?.message ?? error)}`,
        details: { stage },
      }
    }
  }
  const childId = textOf(activation?.childId)
  if (childId === undefined) return { ok: false, code: 'INTERNAL', message: 'the subagent service returned no child session id' }
  // Fire-and-forget: the child runs on its own; the pipeline observes it.
  try {
    activation?.result?.catch?.(() => {})
  } catch { /* teardown only */ }
  const overrides = runtime.assignments.get(rootSessionId) ?? {}
  const current = stageIds(runtime, rootSessionId, stage, observation)
  if (!current.includes(childId)) current.push(childId)
  overrides[stage] = current
  runtime.assignments.set(rootSessionId, overrides)
  state.turnsUsed += 1
  state.lastAdvancedAt = runtime.now()
  touchPipeline(runtime, state)
  return {
    ok: true,
    recruited: { sessionId: childId, stage, preset: requestedPreset ?? null },
    prompt,
    ...warnings.length === 0 ? {} : { warnings },
  }
}

/**
 * Resolve the workspace registration a pipeline root belongs to. The session
 * projection carries workspaceId directly; older hosts fall back to the
 * workspace row's sessionIds list.
 */
function workspaceOf(observation, rootSessionId) {
  const session = observation.sessions.get(rootSessionId)
  const direct = textOf(read(session, 'status.workspaceId'))
  if (direct !== undefined && observation.workspaces.has(direct)) return observation.workspaces.get(direct)
  for (const workspace of observation.workspaces.values()) {
    if (workspace.sessionIds.has(rootSessionId)) return workspace
  }
  if (direct !== undefined) return { id: direct, title: direct, path: null, order: 0, sessionIds: new Set() }
  return undefined
}

function pipelineStatus(runtime, rootSessionId, observation) {
  const state = ensurePipelineState(runtime, rootSessionId)
  const orchestrateIds = stageIds(runtime, rootSessionId, 'ORCHESTRATE', observation)
  const executeIds = stageIds(runtime, rootSessionId, 'EXECUTE', observation)
  const validateIds = stageIds(runtime, rootSessionId, 'VALIDATE', observation)
  const membersOf = ids => ids.map(id => {
    const cache = runtime.tokenCache.get(id)
    return {
      ...memberOf(recordFor(observation, id), rootSessionId),
      tokens: cache?.tokens ?? 0,
      toolCalls: cache?.toolCalls ?? 0,
      lastRun: cache?.lastRun ?? null,
    }
  })
  const orchestrate = membersOf(orchestrateIds)
  const execute = membersOf(executeIds)
  const validate = membersOf(validateIds)
  // The root session always belongs to its pipeline, even when ORCHESTRATE was
  // reassigned: its tool activity and pending decisions still need a lane.
  const memberIds = new Set([rootSessionId, ...orchestrateIds, ...executeIds, ...validateIds])
  rememberSessions(runtime, state, [...memberIds])
  // Refresh the persisted token meter on every derived read (incremental).
  pullTokenUsage(runtime, state, rootSessionId)
  const terminated = state.terminated === true
  // A tool start with no end from a retired session is history, not activity:
  // keep only calls whose session is still live (hosts without a session
  // projection keep the event-derived rows).
  const toolRows = toolCallRows(observation.events, memberIds)
  const sessionIsRunning = sessionId => {
    const session = observation.sessions.get(sessionId)
    if (session === undefined) return false
    if (read(session, 'status.live') === false) return false
    // The session projection carries no lane; the agent projection does.
    const lane = read(observation.agents.get(sessionId), 'status.lane') ?? read(session, 'status.lane')
    return lane === 'RUN'
  }
  const active = []
  const stale = []
  for (const row of toolRows.running) {
    if (sessionIsRunning(row.entry.sessionId)) active.push(row.entry)
    else stale.push(row)
  }
  const recent = [...toolRows.completed, ...stale]
    .sort((left, right) => right.seq - left.seq)
    .slice(0, MAX_ACTIVE_TOOLS)
    .map(row => row.entry)
  const pending = humanPending(observation.approvals, memberIds)
  const root = recordFor(observation, rootSessionId)
  const workspace = workspaceOf(observation, rootSessionId)
  const stages = {
    ORCHESTRATE: { state: aggregateStageState(orchestrate, terminated), sessions: orchestrate, note: coldNote(orchestrate) },
    EXECUTE: { state: aggregateStageState(execute, terminated), sessions: execute, note: coldNote(execute) },
    TOOLS: {
      state: terminated ? 'done' : active.length > 0 ? 'running' : 'idle',
      sessions: [],
      active,
      recent,
      servers: mcpServers(observation.mcps),
      note: null,
    },
    VALIDATE: { state: aggregateStageState(validate, terminated), sessions: validate, note: coldNote(validate) },
    HUMAN: {
      state: terminated ? 'done' : pending.length > 0 ? 'waiting' : 'idle',
      sessions: [],
      pending,
      artifacts: artifactSummaries(runtime, rootSessionId),
      note: null,
    },
  }
  // One glanceable health verdict for the pipeline header: terminated, a
  // blocking human decision, an exhausted budget, a stage waiting, or ok.
  const budgetExhausted = Number(state.budget?.maxTurns) > 0 && Number(state.turnsUsed) >= Number(state.budget.maxTurns)
  const budgetRatios = [
    Number(state.budget?.maxTurns) > 0 ? Number(state.turnsUsed) / Number(state.budget.maxTurns) : 0,
    Number(state.budget?.maxTokens) > 0 ? tokenTotal(runtime, state, rootSessionId) / Number(state.budget.maxTokens) : 0,
    Number(state.budget?.maxToolCalls) > 0 ? toolCallTotal(runtime, state) / Number(state.budget.maxToolCalls) : 0,
  ]
  const budgetPressure = Math.max(0, ...budgetRatios.filter(ratio => Number.isFinite(ratio)))
  const budgetPressureLabel = `budget at ${Math.round(budgetPressure * 100)}%`
  const waitingStages = STAGES.filter(stage => stages[stage].state === 'waiting')
  const health = terminated
    ? { state: 'terminated', reasons: [state.terminatedReason ?? 'terminated'] }
    : state.paused === true
      ? { state: 'blocked', reasons: [state.pausedReason === null ? 'paused' : `paused: ${state.pausedReason}`] }
      : pending.length > 0
      ? { state: 'blocked', reasons: [`${pending.length} pending decision(s)`] }
      : budgetExhausted
        ? { state: 'blocked', reasons: [`turn budget exhausted (${state.turnsUsed}/${state.budget.maxTurns})`] }
        : budgetPressure >= 1
          ? { state: 'blocked', reasons: [budgetPressureLabel] }
          : budgetPressure >= 0.8
            ? { state: 'attention', reasons: [budgetPressureLabel] }
            : waitingStages.length > 0
          ? { state: 'attention', reasons: waitingStages.map(stage => `${stage} waiting`) }
          : { state: 'ok', reasons: [] }
  return clean({
    rootSessionId,
    title: root.title ?? rootSessionId,
    workspaceId: workspace?.id ?? null,
    workspaceTitle: workspace?.title ?? null,
    workspacePath: workspace?.path ?? null,
    workspaceOrder: Number.isFinite(workspace?.order) ? workspace.order : null,
    goal: state.goal,
    health,
    budget: {
      maxTurns: state.budget.maxTurns,
      maxTokens: state.budget.maxTokens,
      maxToolCalls: intOf(state.budget.maxToolCalls),
      onExceeded: state.budget.onExceeded,
      turnsUsed: state.turnsUsed,
      tokensUsed: tokenTotal(runtime, state, rootSessionId),
      toolCallsUsed: toolCallTotal(runtime, state),
    },
    pendingAdvance: state.pendingAdvance === null || state.pendingAdvance === undefined
      ? null
      : { ...state.pendingAdvance },
    cruise: state.cruise === null || state.cruise === undefined ? null : { ...state.cruise },
    sessions: {
      known: Array.isArray(state.knownSessions) ? state.knownSessions.length : 0,
      dropped: intOf(state.knownSessionsDropped),
    },
    stagePolicies: state.stagePolicies ?? {},
    terminated,
    terminatedReason: state.terminatedReason ?? null,
    paused: state.paused === true,
    pausedReason: state.paused ? (state.pausedReason ?? null) : null,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    contracts: state.contracts ?? {},
    validation: state.validation ?? null,
    lastAdvancedAt: Number.isFinite(state.lastAdvancedAt) ? state.lastAdvancedAt : null,
    lastMessageAt: (() => {
      const pipe = runtime.pipes.get(rootSessionId)
      const last = pipe?.messages?.at(-1)
      return last !== undefined && Number.isFinite(last.at) ? last.at : null
    })(),
    stages,
    note: runtime.notes.length > 0 ? runtime.notes.join('; ') : null,
  })
}

/**
 * Emergency stop: cancel active turns of every live pipeline member through the
 * Host controller. Cancellation keeps inboxes; it only aborts the current turn.
 */
async function cancelLiveMembers(runtime, env, hub, rootSessionId) {
  const controller = env.controller
  if (controller === undefined || typeof controller.cancel !== 'function') {
    return { ok: false, code: 'NOT_SUPPORTED', message: 'the Host session controller does not expose cancel; cannot interrupt running turns', cancelled: [], failures: [] }
  }
  const observation = observeStore(hub)
  const ids = new Set([
    rootSessionId,
    ...stageIds(runtime, rootSessionId, 'ORCHESTRATE', observation),
    ...stageIds(runtime, rootSessionId, 'EXECUTE', observation),
    ...stageIds(runtime, rootSessionId, 'VALIDATE', observation),
  ])
  const cancelled = []
  const failures = []
  for (const sessionId of ids) {
    if (!observation.liveSessions.has(sessionId)) continue
    try {
      await controller.cancel({ sessionId })
      cancelled.push(sessionId)
    } catch (error) {
      failures.push({ sessionId, message: String(error?.message ?? error) })
    }
  }
  return { ok: true, cancelled, failures }
}

/**
 * Stop cruise automation with a human-readable reason and persist it.
 */
function stopCruise(runtime, state, reason) {
  if (state.cruise === undefined || state.cruise === null) return
  state.cruise.enabled = false
  state.cruise.stopped = String(reason).slice(0, 120)
  touchPipeline(runtime, state)
  persistNow(runtime)
}

/**
 * One bounded cruise tick for a pipeline. Called from the derived list path
 * (there is no background daemon): it may relay EXECUTE→VALIDATE once, or nudge
 * a send-back EXECUTE once, then stops at explicit human/R2/pass/budget gates.
 */
async function runCruise(runtime, env, hub, rootSessionId) {
  if (runtime.disposed === true) return { ok: false, code: 'NOT_SUPPORTED', message: 'runtime disposed' }
  const state = runtime.pipelines.get(rootSessionId)
  if (state === undefined || state.cruise === undefined || state.cruise.enabled !== true) {
    return { ok: true, skipped: 'disabled' }
  }
  if (state.terminated === true) { stopCruise(runtime, state, 'pipeline terminated'); return { ok: true, stopped: 'terminated' } }
  if (state.paused === true) { stopCruise(runtime, state, 'pipeline paused'); return { ok: true, stopped: 'paused' } }
  const observation = observeStore(hub)
  const status = pipelineStatus(runtime, rootSessionId, observation)
  if (status.validation?.verdict === 'pass') { stopCruise(runtime, state, 'validation passed — hand to human'); return { ok: true, stopped: 'passed' } }
  if (arrayOf(status.stages.HUMAN.pending).length > 0) { stopCruise(runtime, state, 'human decision pending'); return { ok: true, stopped: 'human' } }
  const budgetRatios = [
    Number(state.budget?.maxTurns) > 0 ? Number(state.turnsUsed) / Number(state.budget.maxTurns) : 0,
    Number(state.budget?.maxTokens) > 0 ? tokenTotal(runtime, state, rootSessionId) / Number(state.budget.maxTokens) : 0,
    Number(state.budget?.maxToolCalls) > 0 ? toolCallTotal(runtime, state) / Number(state.budget.maxToolCalls) : 0,
  ]
  if (budgetRatios.some(ratio => ratio >= 0.8)) { stopCruise(runtime, state, 'budget at 80% — hand to human'); return { ok: true, stopped: 'budget' } }
  const liveIdsOf = stage => stageIds(runtime, rootSessionId, stage, observation).filter(id => observation.liveSessions.has(id))
  const executeLive = liveIdsOf('EXECUTE')
  const validateLive = liveIdsOf('VALIDATE')
  const round = Number(status.validation?.round) || 0
  // 1) An unhandled send_back: nudge EXECUTE once, bounded by maxSendBacks.
  if (status.validation?.verdict === 'send_back' && round > intOf(state.cruise.handledRound)) {
    if (intOf(state.cruise.sendBacks) >= intOf(state.cruise.maxSendBacks)) {
      stopCruise(runtime, state, `max auto send-backs reached (${state.cruise.maxSendBacks})`)
      return { ok: true, stopped: 'max-sendbacks' }
    }
    const note = textOf(status.validation?.note) ?? 'cruise: revise per validation'
    const appended = appendPipeMessage(runtime, rootSessionId, { from: 'VALIDATE', to: 'EXECUTE', text: note })
    if (appended.ok === true) deliverPipeMessages(runtime, env, hub, rootSessionId, appended.message.seq)
    if (executeLive.length === 0) {
      const recruited = await recruitStage(runtime, env, hub, rootSessionId, 'EXECUTE', { instruction: note })
      if (recruited.ok !== true) { stopCruise(runtime, state, `cruise recruit failed: ${recruited.message}`); return recruited }
    }
    const nudged = await performAdvance(runtime, env, hub, rootSessionId, 'EXECUTE', note)
    state.cruise.handledRound = round
    state.cruise.sendBacks = intOf(state.cruise.sendBacks) + 1
    state.cruise.lastAutoAt = runtime.now()
    touchPipeline(runtime, state)
    persistNow(runtime)
    return {
      ok: true,
      action: 'send_back',
      nudged: nudged.ok === true,
      advanced: nudged.ok === true ? nudged.advanced ?? [] : [],
      warnings: nudged.ok === true ? nudged.warnings ?? [] : [nudged.message],
    }
  }
  // 2) EXECUTE finished a turn since the last relay: hand off to VALIDATE.
  const lastRunAt = Math.max(0, ...status.stages.EXECUTE.sessions.map(member => Number(member.lastRun?.at) || 0))
  const lastRelayAt = Number(state.cruise.lastRelayAt) || 0
  if (executeLive.length > 0 && validateLive.length === 0 && lastRunAt > lastRelayAt) {
    const appended = appendPipeMessage(runtime, rootSessionId, {
      from: 'EXECUTE',
      to: 'VALIDATE',
      text: 'cruise: EXECUTE finished a round; validate the latest deliverable.',
    })
    if (appended.ok !== true) return appended
    deliverPipeMessages(runtime, env, hub, rootSessionId, appended.message.seq)
    const recruited = await recruitStage(runtime, env, hub, rootSessionId, 'VALIDATE', { instruction: 'Validate the latest EXECUTE deliverable and record a verdict.' })
    if (recruited.ok !== true) { stopCruise(runtime, state, `cruise recruit failed: ${recruited.message}`); return recruited }
    const nudged = await performAdvance(runtime, env, hub, rootSessionId, 'VALIDATE', 'Validate the latest deliverable and record a verdict.')
    state.cruise.lastRelayAt = runtime.now()
    state.cruise.lastAutoAt = runtime.now()
    touchPipeline(runtime, state)
    persistNow(runtime)
    return { ok: true, action: 'relay', advanced: nudged.ok === true ? nudged.advanced ?? [] : [], warnings: nudged.ok === true ? nudged.warnings ?? [] : [nudged.message] }
  }
  return { ok: true, action: 'idle' }
}

function scheduleCruise(runtime, env, hub) {
  if (runtime.disposed === true) return
  const now = runtime.now()
  if (now - (runtime.cruiseTickAt ?? 0) < 1000) return
  runtime.cruiseTickAt = now
  for (const [rootSessionId, state] of runtime.pipelines) {
    if (state.cruise === undefined || state.cruise.enabled !== true) continue
    runCruise(runtime, env, hub, rootSessionId).catch(() => { /* cruise is best effort */ })
  }
}

function toPipelineMatter(runtime, rootSessionId, observation) {
  const status = pipelineStatus(runtime, rootSessionId, observation)
  const busy = status.terminated === true || STAGES.some(stage => status.stages[stage].state === 'waiting')
  const memberSessions = new Set()
  for (const stage of ['ORCHESTRATE', 'EXECUTE', 'VALIDATE']) {
    for (const member of status.stages[stage].sessions) memberSessions.add(member.sessionId)
  }
  memberSessions.delete(rootSessionId)
  return {
    uri: makeUri('pipeline', rootSessionId),
    kind: 'dsh/pipeline',
    id: rootSessionId,
    label: status.title,
    tags: ['dsh', 'pipeline', status.terminated ? 'terminated' : 'active'],
    traits: ['Describable'],
    spec: {},
    status,
    meta: meta('dsh-pipeline', { version: 1, lifecycle: busy ? 'busy' : 'ready' }),
    relations: [
      { role: 'belongs_to', uri: 'pm://dsh/hub/self' },
      { role: 'renders', uri: makeUri('session', rootSessionId) },
      ...[...memberSessions].map(sessionId => ({ role: 'contains', uri: makeUri('session', sessionId) })),
    ],
  }
}

// ── pipe snapshot and message ring ──────────────────────────────────────────

function pipeStateOf(runtime, rootSessionId) {
  let pipe = runtime.pipes.get(rootSessionId)
  if (pipe === undefined) {
    pipe = { seq: 0, messages: [], overflow: { evicted: 0, rejected: 0, lastAt: null, lastReason: null } }
    runtime.pipes.set(rootSessionId, pipe)
  }
  if (pipe.overflow === undefined) pipe.overflow = { evicted: 0, rejected: 0, lastAt: null, lastReason: null }
  return pipe
}

function toPipeMatter(runtime, rootSessionId) {
  const pipe = pipeStateOf(runtime, rootSessionId)
  const messages = pipe.messages.map(message => ({ ...message }))
  const undelivered = messages.filter(message => message.delivered !== true).length
  return {
    uri: makeUri('pipe', rootSessionId),
    kind: 'dsh/pipe',
    id: rootSessionId,
    label: `pipe ${rootSessionId}`,
    tags: ['dsh', 'pipe', undelivered > 0 ? 'undelivered' : 'drained'],
    traits: ['Describable'],
    spec: {},
    status: {
      rootSessionId,
      count: messages.length,
      undelivered,
      capacity: runtime.pipeCapacity,
      // Ring pressure/audit: evicted entries were already delivered; rejected
      // sends were refused because only undelivered messages were present.
      overflow: { ...pipe.overflow },
      messages,
    },
    meta: meta('dsh-pipe', { version: 1, lifecycle: undelivered > 0 ? 'busy' : 'ready' }),
    relations: [
      { role: 'belongs_to', uri: makeUri('session', rootSessionId) },
      { role: 'renders', uri: makeUri('pipeline', rootSessionId) },
    ],
  }
}

/**
 * Validate and append one message. The pipeline `provide` action and the pipe
 * `send` action share this payload and this validation.
 */
/**
 * Inject undelivered pipe messages into the live agent of the target stage.
 * `onlySeq` narrows a `send{deliver:true}` to the message just appended. An
 * agent refusing injection does not block the rest of the ring.
 */
function deliverPipeMessages(runtime, env, hub, rootSessionId, onlySeq) {
  if (env.agents === undefined || typeof env.agents.get !== 'function') {
    return { ok: false, code: 'NOT_SUPPORTED', message: 'the agents service is not mounted; pipe delivery is unavailable' }
  }
  const observation = observeStore(hub)
  const pipe = pipeStateOf(runtime, rootSessionId)
  const targetsFor = stage => stageIds(runtime, rootSessionId, stage, observation).filter(sessionId => {
    try {
      return env.agents.get(sessionId) !== undefined
    } catch {
      return false
    }
  })
  let delivered = 0
  for (const message of pipe.messages) {
    if (message.delivered === true) continue
    if (onlySeq !== undefined && message.seq !== onlySeq) continue
    const targets = targetsFor(message.to)
    if (targets.length === 0) continue
    let injected = 0
    for (const sessionId of targets) {
      let agent
      try {
        agent = env.agents.get(sessionId)
      } catch {
        agent = undefined
      }
      if (agent === undefined || typeof agent.inject !== 'function') continue
      injectionCounter += 1
      try {
        // Same message shape the agents provider's own `inject` action uses.
        agent.inject({
          id: `pm-pipe-${runtime.now()}-${injectionCounter}`,
          role: 'user',
          content: [{ type: 'text', text: message.text }],
          source: { kind: 'user' },
        })
        injected += 1
      } catch {
        // One agent refusing injection must not block the rest of the ring.
      }
    }
    if (injected === 0) continue
    message.delivered = true
    message.deliveredAt = runtime.now()
    delivered += 1
  }
  const undelivered = pipe.messages.filter(message => message.delivered !== true).length
  if (delivered > 0) markDirty(runtime)
  return { ok: true, delivered, undelivered }
}

function appendPipeMessage(runtime, rootSessionId, args) {
  const from = stageOf(args?.from)
  if (from === undefined) {
    return {
      ok: false,
      envelope: fail('INVALID_ARGUMENT', `from must be one of ${STAGES.join(', ')}`, { details: { available: [...STAGES] } }),
    }
  }
  const to = stageOf(args?.to)
  if (to === undefined) {
    return {
      ok: false,
      envelope: fail('INVALID_ARGUMENT', `to must be one of ${STAGES.join(', ')}`, { details: { available: [...STAGES] } }),
    }
  }
  if (from === to) {
    return { ok: false, envelope: fail('INVALID_ARGUMENT', 'from and to must be different stages', { details: { from, to } }) }
  }
  if (typeof args?.text !== 'string' || args.text.trim().length === 0) {
    return { ok: false, envelope: fail('INVALID_ARGUMENT', 'text must be a non-empty string') }
  }
  if (args.text.length > MAX_PIPE_TEXT) {
    return {
      ok: false,
      envelope: fail('OUT_OF_RANGE', `text exceeds ${MAX_PIPE_TEXT} characters`, { details: { length: args.text.length, maxLength: MAX_PIPE_TEXT } }),
    }
  }
  const pipe = pipeStateOf(runtime, rootSessionId)
  // Protect undelivered messages: eviction may only drop an already delivered
  // message. When the ring is full of undelivered messages the caller must
  // deliver them first, instead of silently losing stage hand-offs.
  if (pipe.messages.length >= runtime.pipeCapacity) {
    const evictable = pipe.messages.findIndex(message => message.delivered === true)
    if (evictable === -1) {
      pipe.overflow.rejected += 1
      pipe.overflow.lastAt = runtime.now()
      pipe.overflow.lastReason = 'the ring was full of undelivered messages'
      markDirty(runtime)
      return {
        ok: false,
        envelope: fail('CONFLICT', 'the pipe ring is full of undelivered messages; deliver them before sending more', {
          retryable: true,
          details: {
            capacity: runtime.pipeCapacity,
            undelivered: pipe.messages.length,
            overflow: { ...pipe.overflow },
          },
        }),
      }
    }
    pipe.messages.splice(evictable, 1)
    pipe.overflow.evicted += 1
    pipe.overflow.lastAt = runtime.now()
    pipe.overflow.lastReason = 'evicted an already delivered message'
  }
  pipe.seq += 1
  // HUMAN is the terminal lane: its "target" is the operator reading the
  // pipeline, so a message addressed there is delivered by construction. Any
  // assignable stage keeps it undelivered until a live agent receives it.
  const terminal = to === 'HUMAN'
  const message = {
    seq: pipe.seq,
    from,
    to,
    kind: PIPE_MESSAGE_KIND,
    text: args.text,
    at: runtime.now(),
    delivered: terminal,
    deliveredAt: terminal ? runtime.now() : null,
  }
  pipe.messages.push(message)
  markDirty(runtime)
  return {
    ok: true,
    message: { ...message },
    count: pipe.messages.length,
    undelivered: pipe.messages.filter(item => item.delivered !== true).length,
  }
}

// ── artifact store ──────────────────────────────────────────────────────────

function artifactKey(rootSessionId, artifactId) {
  return `${rootSessionId}:${artifactId}`
}

function findArtifact(runtime, id) {
  const key = keyOf(id)
  if (key === undefined) return undefined
  const direct = runtime.artifacts.get(key)
  if (direct !== undefined) return direct
  // A bare artifact id is accepted when it is unambiguous.
  for (const record of runtime.artifacts.values()) {
    if (record.id === key) return record
  }
  return undefined
}

function createArtifact(runtime, rootSessionId, { title, content }, by) {
  runtime.artifactSeq += 1
  const at = runtime.now()
  const id = `art-${runtime.artifactSeq}`
  const record = {
    id,
    rootSessionId,
    title,
    content,
    preview: previewOf(content),
    version: 1,
    state: 'draft',
    createdAt: at,
    updatedAt: at,
    history: [{ version: 1, state: 'draft', at, by }],
  }
  runtime.artifacts.set(artifactKey(rootSessionId, id), record)
  markDirty(runtime)
  return record
}

function toArtifactMatter(record) {
  const id = artifactKey(record.rootSessionId, record.id)
  return {
    uri: makeUri('artifact', id),
    kind: 'dsh/artifact',
    id,
    label: record.title,
    tags: ['dsh', 'artifact', record.state],
    traits: ['Describable'],
    spec: {},
    status: clean({
      id: record.id,
      rootSessionId: record.rootSessionId,
      title: record.title,
      version: record.version,
      state: record.state,
      content: record.content,
      preview: record.preview,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...record.committedBy === undefined ? {} : { committedBy: record.committedBy },
      history: record.history.map(entry => ({ ...entry })),
    }),
    meta: meta('dsh-artifact', { version: 1, lifecycle: record.state === 'committed' ? 'ready' : 'busy' }),
    relations: [
      { role: 'belongs_to', uri: makeUri('session', record.rootSessionId) },
      { role: 'produced_by', uri: makeUri('pipeline', record.rootSessionId) },
    ],
  }
}

// ── stage objects: one addressable matter per pipeline × stage ─────────────

function stageKey(rootSessionId, stage) {
  return `${rootSessionId}:${stage}`
}

function parseStageKey(key) {
  const text = typeof key === 'string' ? key : ''
  const at = text.lastIndexOf(':')
  if (at <= 0) return undefined
  const stage = text.slice(at + 1)
  if (!STAGES.includes(stage)) return undefined
  return { rootSessionId: text.slice(0, at), stage }
}

function toStageMatter(runtime, rootSessionId, stage, observation, status) {
  const pipeline = status ?? pipelineStatus(runtime, rootSessionId, observation)
  const metaStage = pipeline.stages[stage]
  const members = metaStage.sessions.map(member => clean({
    sessionId: member.sessionId,
    title: member.title,
    state: member.state,
    tokens: member.tokens,
    toolCalls: member.toolCalls,
    lastRun: member.lastRun,
  }))
  const assignable = ASSIGNABLE_STAGES.includes(stage)
  return {
    uri: makeUri('stage', stageKey(rootSessionId, stage)),
    kind: 'dsh/stage',
    id: stageKey(rootSessionId, stage),
    label: `${pipeline.title} · ${stage}`,
    tags: ['dsh', 'stage', stage.toLowerCase(), metaStage.state],
    traits: ['Describable'],
    spec: {},
    status: clean({
      rootSessionId,
      stage,
      workspaceId: pipeline.workspaceId ?? null,
      workspaceTitle: pipeline.workspaceTitle ?? null,
      state: metaStage.state,
      count: members.length,
      sessions: members,
      assignable,
      contract: assignable ? (pipeline.contracts?.[stage] ?? null) : null,
      verdict: stage === 'VALIDATE' ? (pipeline.validation ?? null) : null,
      hint: metaStage.note ?? null,
      pipelineHealth: pipeline.health?.state ?? 'ok',
      pipelineTerminated: pipeline.terminated === true,
    }),
    meta: meta('dsh-stage', { version: 1, lifecycle: metaStage.state === 'cold' ? 'retired' : 'ready' }),
    relations: [
      { role: 'belongs_to', uri: makeUri('pipeline', rootSessionId) },
      { role: 'renders', uri: makeUri('session', rootSessionId) },
      ...members.map(member => ({ role: 'contains', uri: makeUri('session', member.sessionId) })),
    ],
  }
}

// ── provider factories ──────────────────────────────────────────────────────

function rootIdOf(matter) {
  return keyOf(matter?.id)
}

function kindActionsOf(specs) {
  return Object.fromEntries(Object.entries(specs).map(([name, spec]) => [name, clean({
    risk: spec.risk,
    idempotent: spec.idempotent,
    allowedIn: spec.allowedIn,
    returns: spec.returns,
    compensate: spec.compensate,
    ...spec.humanOnly === true ? { humanOnly: true } : {},
  })]))
}

function pipelineProvider(env) {
  const { runtime } = env

  return {
    kind: 'pipeline',
    title: 'Task pipeline',
    description: 'One root session as a five-stage information pipeline (ORCHESTRATE → EXECUTE → TOOLS → VALIDATE → HUMAN). Stages derive from reconciled dsh/session, dsh/agent, dsh/event, dsh/mcp and dsh/approval objects; sessions are assigned per stage, `advance` queues a prompt into every live stage session and `provide` sends a pipe message.',
    traits: ['Describable'],
    exact: true,
    actionSpecs: PIPELINE_ACTION_SPECS,
    /** Test/diagnostic seam: run one bounded cruise tick for a pipeline root. */
    runCruise(hub, rootSessionId) {
      return runCruise(runtime, env, hub, rootSessionId)
    },

    list(hub) {
      try {
        if (runtime.disposed === true) return []
        const observation = observeStore(hub)
        const matters = topLevelSessionIds(observation).map(rootSessionId => toPipelineMatter(runtime, rootSessionId, observation))
        scheduleCruise(runtime, env, hub)
        return matters
      } catch {
        return []
      }
    },

    get(hub, id) {
      try {
        if (runtime.disposed === true) return undefined
        const rootSessionId = keyOf(id)
        if (rootSessionId === undefined) return undefined
        const observation = observeStore(hub)
        const known = observation.records.has(rootSessionId)
          || runtime.pipelines.has(rootSessionId)
          || runtime.pipes.has(rootSessionId)
          || hasArtifacts(runtime, rootSessionId)
        return known ? toPipelineMatter(runtime, rootSessionId, observation) : undefined
      } catch {
        return undefined
      }
    },

    async describe(hub, id, matter) {
      const uri = matter?.uri ?? makeUri('pipeline', String(id))
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: Object.fromEntries(Object.keys(matter?.status ?? {}).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          assign: {
            ...PIPELINE_ACTION_SPECS.assign,
            args: { stage: { type: 'string', enum: [...ASSIGNABLE_STAGES], required: true }, sessionId: { type: 'string', required: true } },
            description: 'Add a session to ORCHESTRATE (replaces the root), EXECUTE or VALIDATE (append + dedupe). TOOLS and HUMAN are derived stages.',
          },
          release: {
            ...PIPELINE_ACTION_SPECS.release,
            args: { stage: { type: 'string', enum: [...ASSIGNABLE_STAGES], required: true }, sessionId: { type: 'string', required: true } },
            description: 'Remove a session from a stage. The ORCHESTRATE root session cannot be removed.',
          },
          advance: {
            ...PIPELINE_ACTION_SPECS.advance,
            args: { stage: { type: 'string', enum: [...STAGES], required: true }, text: { type: 'string', description: `Default: ${DEFAULT_ADVANCE_TEXT}` } },
            description: 'Queue one prompt (mode queue) into every live session of the stage; returns { advanced: [sessionId…] }.',
          },
          provide: {
            ...PIPELINE_ACTION_SPECS.provide,
            args: { from: { type: 'string', enum: [...STAGES] }, to: { type: 'string', enum: [...STAGES], required: true }, text: { type: 'string', required: true } },
            description: 'Send an information message through the pipe; same payload as pipe send. Returns { message }.',
          },
          set_goal: { ...PIPELINE_ACTION_SPECS.set_goal, args: { text: { type: 'string', required: true } } },
          verdict: {
            ...PIPELINE_ACTION_SPECS.verdict,
            args: {
              verdict: { type: 'string', enum: ['pass', 'send_back'], required: true },
              note: { type: 'string' },
              advance: { type: 'bool', description: 'send_back only: also advance EXECUTE (best effort, budget gated).' },
              recruit: { type: 'bool', description: 'send_back + advance: when no live executor accepts the nudge, recruit a fresh subagent.' },
            },
            description: 'Record the VALIDATE gate result: pass routes VALIDATE→HUMAN, send_back routes VALIDATE→EXECUTE and increments the round; advance:true nudges EXECUTE in the same call.',
          },
          set_contract: {
            ...PIPELINE_ACTION_SPECS.set_contract,
            args: {
              stage: { type: 'string', enum: [...ASSIGNABLE_STAGES], required: true },
              input: { type: 'string' },
              output: { type: 'string' },
              acceptance: { type: 'string' },
              clear: { type: 'bool' },
            },
            description: 'Set (or clear) the stage contract; advance appends it to the prompt as [stage contract].',
          },
          set_budget: {
            ...PIPELINE_ACTION_SPECS.set_budget,
            args: {
              maxTurns: { type: 'int' },
              maxTokens: { type: 'int' },
              maxToolCalls: { type: 'int' },
              onExceeded: { type: 'string', enum: ['block', 'terminate'] },
            },
            description: 'Set non-negative turn/token/tool-call budgets (meters) of the pipeline and what an exhausted budget does: block advance/recruit or terminate the pipeline.',
          },
          set_cruise: {
            ...PIPELINE_ACTION_SPECS.set_cruise,
            args: {
              enabled: { type: 'bool' },
              maxSendBacks: { type: 'int' },
              reset: { type: 'bool' },
            },
            description: 'Toggle bounded cruise: auto relay EXECUTE→VALIDATE and auto nudge send_back, capped by maxSendBacks (1-5) and stopped by human/R2/pass/budget.',
          },
          set_policy: {
            ...PIPELINE_ACTION_SPECS.set_policy,
            args: {
              stage: { type: 'string', enum: [...STAGES], required: true },
              preset: { type: 'string' },
              clear: { type: 'bool' },
            },
            description: 'Pin a stage execution policy. VALIDATE can pin a read-only agent preset used by recruit; clear restores the parent composition.',
          },
          terminate: { ...PIPELINE_ACTION_SPECS.terminate, args: { reason: { type: 'string' }, interrupt: { type: 'bool' } } },
          recruit: {
            ...PIPELINE_ACTION_SPECS.recruit,
            args: {
              stage: { type: 'string', enum: ['EXECUTE', 'VALIDATE'], required: true },
              instruction: { type: 'string' },
              force: { type: 'bool' },
              preset: { type: 'string' },
              provider: { type: 'string' },
            },
            description: 'Spawn-on-advance: recruit a fresh subagent into an empty EXECUTE/VALIDATE stage using the Host subagent service; the prompt carries the stage contract and unread stage messages.',
          },
          pause: {
            ...PIPELINE_ACTION_SPECS.pause,
            args: { reason: { type: 'string' }, interrupt: { type: 'bool' } },
            description: 'Soft hold: refuse advance until resume; interrupt:true also cancels active turns.',
          },
          resume: { ...PIPELINE_ACTION_SPECS.resume, args: {} },
          draft_artifact: {
            ...PIPELINE_ACTION_SPECS.draft_artifact,
            args: { title: { type: 'string', required: true }, content: { type: 'string' } },
            description: 'Create a draft artifact of the HUMAN stage; returns { artifact: { id, uri, version } }.',
          },
        },
        lifecycle: { states: ['ready', 'busy'] },
        stages: STAGES.map(stage => ({ stage, derived: stage === 'TOOLS' || stage === 'HUMAN' })),
        examples: [
          { verb: 'invoke', uri, action: 'assign', args: { stage: 'EXECUTE', sessionId: 'session-…' } },
          { verb: 'invoke', uri, action: 'advance', args: { stage: 'EXECUTE', text: 'Continue the module.' } },
          { verb: 'invoke', uri, action: 'provide', args: { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'Module A is done.' } },
        ],
      }
    },

    kindDescribe() {
      return { reconcile: 'observe', stages: [...STAGES], actions: kindActionsOf(PIPELINE_ACTION_SPECS) }
    },

    actions: {
      async assign(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const readOnly = ensureNotTerminated(runtime, rootSessionId, 'assign')
        if (readOnly !== undefined) return readOnly
        const stage = stageOf(args?.stage)
        if (stage === undefined || !ASSIGNABLE_SET.has(stage)) {
          return fail('INVALID_ARGUMENT', `assign requires stage to be one of ${ASSIGNABLE_STAGES.join(', ')}`, { details: { available: [...ASSIGNABLE_STAGES] } })
        }
        const sessionId = textOf(args?.sessionId)
        if (sessionId === undefined) return fail('INVALID_ARGUMENT', 'assign requires a non-empty sessionId')
        const observation = observeStore(hub)
        // Independent validation: a session that is currently an EXECUTE member
        // of this pipeline must not also validate its own work.
        if (stage === 'VALIDATE' && args?.allowSelfReview !== true) {
          const executeIds = stageIds(runtime, rootSessionId, 'EXECUTE', observation)
          if (executeIds.includes(sessionId)) {
            return fail('CONFLICT', `session ${sessionId} is an EXECUTE member of this pipeline; validate with an independent session or pass allowSelfReview:true`, {
              retryable: false,
              details: { sessionId, stage: 'VALIDATE', allowSelfReview: true },
            })
          }
        }
        const overrides = runtime.assignments.get(rootSessionId) ?? {}
        if (stage === 'ORCHESTRATE') {
          overrides.ORCHESTRATE = [sessionId]
        } else {
          const current = stageIds(runtime, rootSessionId, stage, observation)
          if (!current.includes(sessionId)) current.push(sessionId)
          overrides[stage] = current
        }
        runtime.assignments.set(rootSessionId, overrides)
        touchPipeline(runtime, ensurePipelineState(runtime, rootSessionId))
        persistNow(runtime)
        return ok({ stage, sessionId, sessions: stageIds(runtime, rootSessionId, stage, observeStore(hub)) }, { uri: m.uri })
      },

      async release(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const readOnly = ensureNotTerminated(runtime, rootSessionId, 'release')
        if (readOnly !== undefined) return readOnly
        const stage = stageOf(args?.stage)
        if (stage === undefined || !ASSIGNABLE_SET.has(stage)) {
          return fail('INVALID_ARGUMENT', `release requires stage to be one of ${ASSIGNABLE_STAGES.join(', ')}`, { details: { available: [...ASSIGNABLE_STAGES] } })
        }
        const sessionId = textOf(args?.sessionId)
        if (sessionId === undefined) return fail('INVALID_ARGUMENT', 'release requires a non-empty sessionId')
        if (stage === 'ORCHESTRATE' && sessionId === rootSessionId) {
          return fail('INVALID_ARGUMENT', 'the ORCHESTRATE root session cannot be released', { details: { stage, sessionId } })
        }
        const observation = observeStore(hub)
        const overrides = runtime.assignments.get(rootSessionId) ?? {}
        const current = stageIds(runtime, rootSessionId, stage, observation)
        const next = current.filter(id => id !== sessionId)
        overrides[stage] = next
        runtime.assignments.set(rootSessionId, overrides)
        touchPipeline(runtime, ensurePipelineState(runtime, rootSessionId))
        persistNow(runtime)
        return ok({ stage, sessionId, removed: next.length !== current.length, sessions: next }, { uri: m.uri })
      },

      async advance(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const result = await performAdvance(runtime, env, hub, rootSessionId, stageOf(args?.stage), args?.text)
        if (result.ok !== true) {
          return fail(result.code, result.message, {
            ...result.code === 'CONFLICT' || result.code === 'PRECONDITION_FAILED' ? { retryable: false } : {},
            ...result.details === undefined ? {} : { details: result.details },
          })
        }
        const { stage } = result
        return ok(
          { stage, advanced: result.advanced, ...result.failed === undefined ? {} : { failed: result.failed } },
          { uri: m.uri, ...result.warnings.length > 0 ? { warnings: result.warnings } : {} },
        )
      },

      async provide(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const state = ensurePipelineState(runtime, rootSessionId)
        if (state.terminated === true) {
          return fail('CONFLICT', 'the pipeline is terminated; provide is closed', { retryable: false, details: { terminatedReason: state.terminatedReason ?? null } })
        }
        const to = stageOf(args?.to)
        const from = args?.from === undefined
          ? to === 'ORCHESTRATE' ? 'EXECUTE' : 'ORCHESTRATE'
          : stageOf(args.from)
        const appended = appendPipeMessage(runtime, rootSessionId, { from, to, text: args?.text })
        if (appended.ok !== true) return appended.envelope
        touchPipeline(runtime, state)
        return ok({ message: appended.message }, { uri: m.uri })
      },

      async set_goal(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const readOnly = ensureNotTerminated(runtime, rootSessionId, 'set_goal')
        if (readOnly !== undefined) return readOnly
        if (typeof args?.text !== 'string') return fail('INVALID_ARGUMENT', 'set_goal requires a string text')
        const state = ensurePipelineState(runtime, rootSessionId)
        state.goal = args.text.trim()
        touchPipeline(runtime, state)
        persistNow(runtime)
        return ok({ goal: state.goal }, { uri: m.uri })
      },

      async set_contract(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const stage = stageOf(args?.stage)
        if (stage === undefined || !ASSIGNABLE_SET.has(stage)) {
          return fail('INVALID_ARGUMENT', `set_contract requires stage to be one of ${ASSIGNABLE_STAGES.join(', ')}`, { details: { available: [...ASSIGNABLE_STAGES] } })
        }
        const readOnly = ensureNotTerminated(runtime, rootSessionId, 'set_contract')
        if (readOnly !== undefined) return readOnly
        const state = ensurePipelineState(runtime, rootSessionId)
        if (args?.clear === true) {
          delete state.contracts[stage]
          touchPipeline(runtime, state)
          persistNow(runtime)
          return ok({ stage, contract: null }, { uri: m.uri })
        }
        const patch = {}
        for (const field of ['input', 'output', 'acceptance']) {
          if (args?.[field] === undefined) continue
          if (typeof args[field] !== 'string') return fail('INVALID_ARGUMENT', `${field} must be a string`, { details: { field } })
          const value = args[field].trim()
          if (value.length > MAX_CONTRACT_FIELD) {
            return fail('OUT_OF_RANGE', `${field} exceeds ${MAX_CONTRACT_FIELD} characters`, { details: { field, maxLength: MAX_CONTRACT_FIELD } })
          }
          patch[field] = value
        }
        if (Object.keys(patch).length === 0) {
          return fail('INVALID_ARGUMENT', 'set_contract requires input, output, acceptance and/or clear')
        }
        state.contracts[stage] = clean({ ...state.contracts[stage] ?? {}, ...patch, updatedAt: runtime.now() })
        touchPipeline(runtime, state)
        persistNow(runtime)
        return ok({ stage, contract: state.contracts[stage] }, { uri: m.uri })
      },

      async verdict(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        if (stateOfTerminated(runtime, rootSessionId) === true) {
          return fail('CONFLICT', 'the pipeline is terminated; verdict is closed', { retryable: false })
        }
        const verdict = args?.verdict === 'pass' || args?.verdict === 'send_back' ? args.verdict : undefined
        if (verdict === undefined) {
          return fail('INVALID_ARGUMENT', 'verdict must be "pass" or "send_back"', { details: { available: ['pass', 'send_back'] } })
        }
        if (args?.advance !== undefined && typeof args.advance !== 'boolean') {
          return fail('INVALID_ARGUMENT', 'advance must be a boolean')
        }
        if (args?.recruit !== undefined && typeof args.recruit !== 'boolean') {
          return fail('INVALID_ARGUMENT', 'recruit must be a boolean')
        }
        if (typeof args?.note === 'string' && args.note.length > MAX_VERDICT_NOTE) {
          return fail('OUT_OF_RANGE', `note exceeds ${MAX_VERDICT_NOTE} characters`, { details: { maxLength: MAX_VERDICT_NOTE } })
        }
        const note = noteText(args?.note)
        const observation = observeStore(hub)
        const validateIds = stageIds(runtime, rootSessionId, 'VALIDATE', observation)
        if (validateIds.length === 0) {
          return fail('INVALID_ARGUMENT', 'VALIDATE has no sessions; assign a validator before recording a verdict', { details: { stage: 'VALIDATE' } })
        }
        const state = ensurePipelineState(runtime, rootSessionId)
        const to = verdict === 'pass' ? 'HUMAN' : 'EXECUTE'
        const text = note ?? (verdict === 'pass' ? 'validation passed' : 'validation failed: revise the deliverable')
        const appended = appendPipeMessage(runtime, rootSessionId, { from: 'VALIDATE', to, text })
        const round = verdict === 'send_back' ? intOf(state.validation?.round) + 1 : intOf(state.validation?.round)
        state.validation = clean({ verdict, note: note ?? null, at: runtime.now(), round })
        touchPipeline(runtime, state)
        const warnings = appended.ok === true ? [] : [appended.envelope.message]
        const persisted = persistNow(runtime)
        if (persisted.ok !== true) warnings.push(`verdict was recorded in memory but not persisted: ${persisted.message ?? persisted.code}`)
        const payload = {
          verdict,
          validation: state.validation,
          message: appended.ok === true ? appended.message : null,
        }
        // A send-back may nudge the executor in the same call. The verdict is
        // already recorded, so a budget/termination refusal becomes a warning
        // instead of losing the gate result.
        if (verdict === 'send_back' && args?.advance === true) {
          const nudged = await performAdvance(runtime, env, hub, rootSessionId, 'EXECUTE', note ?? 'validation failed: revise the deliverable')
          if (nudged.ok === true) {
            payload.advanced = nudged.advanced
            if (nudged.warnings.length > 0) warnings.push(...nudged.warnings)
          } else {
            warnings.push(`advance skipped: ${nudged.message}`)
          }
          // Spawn-on-advance: when no live executor accepted the nudge, recruit
          // a fresh one from the contract + unread send-back message. The
          // verdict is already recorded, so a failed recruit is only a warning.
          if (args?.recruit === true && (nudged.ok !== true || nudged.advanced.length === 0)) {
            const recruited = await recruitStage(runtime, env, hub, rootSessionId, 'EXECUTE', { instruction: note ?? undefined })
            if (recruited.ok === true) {
              payload.recruited = recruited.recruited
            } else {
              warnings.push(`recruit skipped: ${recruited.message}`)
            }
          }
        }
        return ok(payload, { uri: m.uri, ...warnings.length > 0 ? { warnings } : {} })
      },

      async set_budget(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const patch = {}
        for (const field of ['maxTurns', 'maxTokens', 'maxToolCalls']) {
          if (args?.[field] === undefined) continue
          const value = args[field]
          if (typeof value !== 'number' || !Number.isInteger(value)) {
            return fail('INVALID_ARGUMENT', `${field} must be an integer`, { details: { field, value } })
          }
          if (value < 0) return fail('OUT_OF_RANGE', `${field} must be >= 0`, { details: { field, value } })
          patch[field] = value
        }
        if (args?.onExceeded !== undefined) {
          if (args.onExceeded !== 'block' && args.onExceeded !== 'terminate') {
            return fail('INVALID_ARGUMENT', 'onExceeded must be "block" or "terminate"', { details: { field: 'onExceeded', available: ['block', 'terminate'] } })
          }
          patch.onExceeded = args.onExceeded
        }
        if (Object.keys(patch).length === 0) return fail('INVALID_ARGUMENT', 'set_budget requires maxTurns, maxTokens, maxToolCalls and/or onExceeded')
        const readOnly = ensureNotTerminated(runtime, rootSessionId, 'set_budget')
        if (readOnly !== undefined) return readOnly
        const state = ensurePipelineState(runtime, rootSessionId)
        Object.assign(state.budget, patch)
        touchPipeline(runtime, state)
        persistNow(runtime)
        return ok({
          budget: {
            maxTurns: state.budget.maxTurns,
            maxTokens: state.budget.maxTokens,
            maxToolCalls: intOf(state.budget.maxToolCalls),
            onExceeded: state.budget.onExceeded,
            turnsUsed: state.turnsUsed,
            tokensUsed: tokenTotal(runtime, state, rootSessionId),
            toolCallsUsed: toolCallTotal(runtime, state),
          },
        }, { uri: m.uri })
      },

      async set_cruise(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const readOnly = ensureNotTerminated(runtime, rootSessionId, 'set_cruise')
        if (readOnly !== undefined) return readOnly
        const state = ensurePipelineState(runtime, rootSessionId)
        if (args?.enabled !== undefined && typeof args.enabled !== 'boolean') {
          return fail('INVALID_ARGUMENT', 'enabled must be a boolean')
        }
        if (args?.maxSendBacks !== undefined) {
          if (!Number.isInteger(args.maxSendBacks) || args.maxSendBacks < 1 || args.maxSendBacks > 5) {
            return fail('OUT_OF_RANGE', 'maxSendBacks must be an integer between 1 and 5', { details: { maxSendBacks: args.maxSendBacks } })
          }
          state.cruise.maxSendBacks = args.maxSendBacks
        }
        if (args?.enabled !== undefined) {
          state.cruise.enabled = args.enabled
          if (args.enabled === true) {
            state.cruise.stopped = null
          }
        }
        if (args?.reset === true) {
          state.cruise.sendBacks = 0
          state.cruise.handledRound = 0
          state.cruise.stopped = null
        }
        touchPipeline(runtime, state)
        persistNow(runtime)
        return ok({ cruise: { ...state.cruise } }, { uri: m.uri })
      },

      async set_policy(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const stage = stageOf(args?.stage)
        if (stage === undefined) {
          return fail('INVALID_ARGUMENT', `stage must be one of ${STAGES.join(', ')}`, { details: { available: [...STAGES] } })
        }
        const readOnly = ensureNotTerminated(runtime, rootSessionId, 'set_policy')
        if (readOnly !== undefined) return readOnly
        const state = ensurePipelineState(runtime, rootSessionId)
        if (args?.clear === true) {
          if (state.stagePolicies !== undefined) delete state.stagePolicies[stage]
        } else {
          const preset = noteText(args?.preset)
          if (preset === undefined) {
            return fail('INVALID_ARGUMENT', 'set_policy requires a non-empty preset or clear:true', { details: { stage } })
          }
          if (preset.length > MAX_PRESET_CHARS) {
            return fail('OUT_OF_RANGE', `preset exceeds ${MAX_PRESET_CHARS} characters`, { details: { maxLength: MAX_PRESET_CHARS } })
          }
          if (state.stagePolicies === undefined) state.stagePolicies = {}
          state.stagePolicies[stage] = { preset: preset.slice(0, MAX_PRESET_CHARS) }
        }
        touchPipeline(runtime, state)
        persistNow(runtime)
        return ok({ stage, policy: state.stagePolicies?.[stage] ?? null, stagePolicies: state.stagePolicies ?? {} }, { uri: m.uri })
      },

      async terminate(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const state = ensurePipelineState(runtime, rootSessionId)
        const alreadyTerminated = state.terminated === true
        if (state.cruise !== undefined) stopCruise(runtime, state, 'pipeline terminated')
        if (!alreadyTerminated) {
          state.terminated = true
          state.terminatedReason = noteText(args?.reason) ?? null
          state.pendingAdvance = null
          clearPendingAdvance(runtime)
          touchPipeline(runtime, state)
          persistNow(runtime)
        }
        const interrupted = args?.interrupt === true
          ? await cancelLiveMembers(runtime, env, hub, rootSessionId)
          : undefined
        const payload = {
          terminated: true,
          terminatedReason: state.terminatedReason,
          alreadyTerminated,
          ...interrupted === undefined ? {} : {
            interrupted: interrupted.ok === true ? interrupted.cancelled.length : 0,
            cancelled: interrupted.cancelled ?? [],
            failures: interrupted.failures ?? [],
          },
        }
        return ok(payload, {
          uri: m.uri,
          ...interrupted !== undefined && interrupted.ok !== true ? { warnings: [interrupted.message] } : {},
        })
      },

      async pause(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const state = ensurePipelineState(runtime, rootSessionId)
        if (state.terminated === true) {
          return fail('CONFLICT', 'a terminated pipeline cannot be paused', { retryable: false })
        }
        const already = state.paused === true
        if (!already) {
          state.paused = true
          state.pausedReason = noteText(args?.reason) ?? null
          state.pendingAdvance = null
          clearPendingAdvance(runtime)
          if (state.cruise !== undefined) stopCruise(runtime, state, 'pipeline paused')
          touchPipeline(runtime, state)
          persistNow(runtime)
        }
        const interrupted = args?.interrupt === true
          ? await cancelLiveMembers(runtime, env, hub, rootSessionId)
          : undefined
        const payload = {
          paused: true,
          pausedReason: state.pausedReason,
          alreadyPaused: already,
          ...interrupted === undefined ? {} : {
            interrupted: interrupted.ok === true ? interrupted.cancelled.length : 0,
            cancelled: interrupted.cancelled ?? [],
            failures: interrupted.failures ?? [],
          },
        }
        return ok(payload, {
          uri: m.uri,
          ...interrupted !== undefined && interrupted.ok !== true ? { warnings: [interrupted.message] } : {},
        })
      },

      async resume(hub, m) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const state = ensurePipelineState(runtime, rootSessionId)
        const wasPaused = state.paused === true
        if (wasPaused) {
          state.paused = false
          state.pausedReason = null
          touchPipeline(runtime, state)
          persistNow(runtime)
        }
        return ok({ paused: false, wasPaused }, { uri: m.uri })
      },

      async recruit(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const result = await recruitStage(runtime, env, hub, rootSessionId, stageOf(args?.stage), {
          instruction: args?.instruction,
          force: args?.force === true,
          provider: args?.provider,
          preset: args?.preset,
        })
        if (result.ok !== true) {
          return fail(result.code, result.message, {
            ...result.code === 'CONFLICT' || result.code === 'NOT_SUPPORTED' ? { retryable: false } : { retryable: result.code === 'UNAVAILABLE' },
            ...result.details === undefined ? {} : { details: result.details },
          })
        }
        return ok(
          { stage: result.recruited.stage, recruited: result.recruited.sessionId, preset: result.recruited.preset ?? null },
          { uri: m.uri, ...result.warnings === undefined ? {} : { warnings: result.warnings } },
        )
      },

      async draft_artifact(hub, m, args = {}, exec = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const readOnly = ensureNotTerminated(runtime, rootSessionId, 'draft_artifact')
        if (readOnly !== undefined) return readOnly
        const title = typeof args?.title === 'string' ? args.title.trim() : ''
        if (title.length === 0) return fail('INVALID_ARGUMENT', 'draft_artifact requires a non-empty title')
        const content = typeof args?.content === 'string' ? args.content : ''
        const record = createArtifact(runtime, rootSessionId, { title, content }, actorLabel(exec))
        return ok({
          artifact: {
            id: record.id,
            rootSessionId,
            uri: makeUri('artifact', artifactKey(rootSessionId, record.id)),
            version: record.version,
          },
        }, { uri: makeUri('artifact', artifactKey(rootSessionId, record.id)) })
      },
    },
  }
}

function pipeProvider(env) {
  const { runtime } = env

  return {
    kind: 'pipe',
    title: 'Pipeline message pipe',
    description: 'Bounded FIFO of stage-to-stage information messages for one root session. `send` appends an undelivered message; `deliver` injects every undelivered message into the live sessions of its target stage (without waking them) and returns { delivered }.',
    traits: ['Describable'],
    exact: true,
    actionSpecs: PIPE_ACTION_SPECS,

    list(hub) {
      try {
        if (runtime.disposed === true) return []
        const observation = observeStore(hub)
        const roots = new Set(observation.order)
        for (const rootSessionId of runtime.pipes.keys()) roots.add(rootSessionId)
        return [...roots].map(rootSessionId => toPipeMatter(runtime, rootSessionId))
      } catch {
        return []
      }
    },

    get(hub, id) {
      try {
        if (runtime.disposed === true) return undefined
        const rootSessionId = keyOf(id)
        if (rootSessionId === undefined) return undefined
        if (runtime.pipes.has(rootSessionId)) return toPipeMatter(runtime, rootSessionId)
        const observation = observeStore(hub)
        return observation.records.has(rootSessionId) ? toPipeMatter(runtime, rootSessionId) : undefined
      } catch {
        return undefined
      }
    },

    async describe(hub, id, matter) {
      const uri = matter?.uri ?? makeUri('pipe', String(id))
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: Object.fromEntries(Object.keys(matter?.status ?? {}).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          send: {
            ...PIPE_ACTION_SPECS.send,
            args: { from: { type: 'string', enum: [...STAGES], required: true }, to: { type: 'string', enum: [...STAGES], required: true }, text: { type: 'string', required: true } },
            description: `Append a message; from ≠ to and text ≤ ${MAX_PIPE_TEXT} characters.`,
          },
          deliver: {
            ...PIPE_ACTION_SPECS.deliver,
            args: { seq: { type: 'int', description: 'Deliver only this ring sequence (default: every undelivered message).' } },
            description: 'Inject undelivered messages into the live sessions of their target stage; messages with no live target stay undelivered. seq narrows it to one message.',
          },
        },
        lifecycle: { states: ['ready', 'busy'] },
        examples: [
          { verb: 'invoke', uri, action: 'send', args: { from: 'EXECUTE', to: 'ORCHESTRATE', text: 'Module A is done.' } },
          { verb: 'invoke', uri, action: 'deliver', args: {} },
        ],
      }
    },

    kindDescribe() {
      return { reconcile: 'observe', actions: kindActionsOf(PIPE_ACTION_SPECS) }
    },

    actions: {
      async send(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        if (args?.deliver !== undefined && typeof args.deliver !== 'boolean') {
          return fail('INVALID_ARGUMENT', 'deliver must be a boolean')
        }
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipe matter has no id')
        const appended = appendPipeMessage(runtime, rootSessionId, args)
        if (appended.ok !== true) return appended.envelope
        const state = ensurePipelineState(runtime, rootSessionId)
        touchPipeline(runtime, state)
        const result = {
          message: appended.message,
          count: appended.count,
          undelivered: appended.undelivered,
        }
        const warnings = []
        if (args?.deliver === true) {
          // One round-trip for "record and deliver": the message just appended
          // is injected into the live agents of its target stage.
          const outcome = deliverPipeMessages(runtime, env, hub, rootSessionId, appended.message.seq)
          if (outcome.ok === true) {
            result.delivered = outcome.delivered
            result.undelivered = outcome.undelivered
            result.message = { ...result.message, delivered: outcome.delivered > 0, deliveredAt: outcome.delivered > 0 ? runtime.now() : null }
          } else {
            result.delivered = 0
            warnings.push(outcome.message)
          }
        }
        return ok(result, { uri: m.uri, ...warnings.length > 0 ? { warnings } : {} })
      },

      async deliver(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipe matter has no id')
        let onlySeq
        if (args?.seq !== undefined) {
          if (typeof args.seq !== 'number' || !Number.isInteger(args.seq) || args.seq <= 0) {
            return fail('INVALID_ARGUMENT', 'seq must be a positive integer', { details: { seq: args.seq } })
          }
          onlySeq = args.seq
        }
        const outcome = deliverPipeMessages(runtime, env, hub, rootSessionId, onlySeq)
        if (outcome.ok !== true) return fail(outcome.code, outcome.message)
        return ok({ delivered: outcome.delivered, undelivered: outcome.undelivered, ...onlySeq === undefined ? {} : { seq: onlySeq } }, { uri: m.uri })
      },
    },
  }
}

function artifactProvider(env) {
  const { runtime } = env

  return {
    kind: 'artifact',
    title: 'Pipeline artifact',
    description: 'Structured artifact plus versioned state for the HUMAN stage. `write` overwrites a draft as a new version, `commit` (human only) freezes the current version, `discard` removes it.',
    traits: ['Describable'],
    exact: true,
    actionSpecs: ARTIFACT_ACTION_SPECS,

    list() {
      try {
        if (runtime.disposed === true) return []
        return [...runtime.artifacts.values()]
          .sort((left, right) => artifactKey(left.rootSessionId, left.id).localeCompare(artifactKey(right.rootSessionId, right.id)))
          .map(toArtifactMatter)
      } catch {
        return []
      }
    },

    get(hub, id) {
      try {
        if (runtime.disposed === true) return undefined
        const record = findArtifact(runtime, id)
        return record === undefined ? undefined : toArtifactMatter(record)
      } catch {
        return undefined
      }
    },

    async describe(hub, id, matter) {
      const uri = matter?.uri ?? makeUri('artifact', String(id))
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: Object.fromEntries(Object.keys(matter?.status ?? {}).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          write: {
            ...ARTIFACT_ACTION_SPECS.write,
            args: { title: { type: 'string' }, content: { type: 'string', required: true }, note: { type: 'string' } },
            description: 'Overwrite a draft as version + 1 and append one history entry. A committed artifact is read-only (CONFLICT).',
          },
          commit: {
            ...ARTIFACT_ACTION_SPECS.commit,
            args: { note: { type: 'string' } },
            description: 'Human only: freeze the current version as committed and record committedBy: human.',
          },
          discard: {
            ...ARTIFACT_ACTION_SPECS.discard,
            args: {},
            description: 'Discard a draft; the artifact disappears and later operations return NOT_FOUND.',
          },
        },
        lifecycle: { states: ['ready', 'busy'] },
        examples: [
          { verb: 'invoke', uri, action: 'write', args: { content: 'Second revision.' } },
          { verb: 'invoke', uri, action: 'commit', args: { note: 'approved' } },
        ],
      }
    },

    kindDescribe() {
      return { reconcile: 'observe', actions: kindActionsOf(ARTIFACT_ACTION_SPECS) }
    },

    actions: {
      async write(hub, m, args = {}, exec = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const record = findArtifact(runtime, m?.id)
        if (record === undefined) return fail('NOT_FOUND', `artifact "${String(m?.id ?? '')}" does not exist`)
        const readOnly = ensureNotTerminated(runtime, record.rootSessionId, 'artifact.write')
        if (readOnly !== undefined) return readOnly
        if (record.state === 'committed') {
          return fail('CONFLICT', 'a committed artifact is read-only', { retryable: false, details: { state: record.state, version: record.version } })
        }
        if (record.state === 'discarded') return fail('NOT_FOUND', 'the artifact was discarded')
        if (typeof args?.content !== 'string') return fail('INVALID_ARGUMENT', 'write requires a string content')
        const title = typeof args?.title === 'string' && args.title.trim().length > 0 ? args.title.trim() : undefined
        const note = noteText(args?.note)
        record.version += 1
        record.content = args.content
        record.preview = previewOf(record.content)
        if (title !== undefined) record.title = title
        record.state = 'draft'
        record.updatedAt = runtime.now()
        record.history.push(clean({ version: record.version, state: 'draft', at: record.updatedAt, by: actorLabel(exec), note }))
        persistNow(runtime)
        return ok({ id: record.id, rootSessionId: record.rootSessionId, version: record.version, state: 'draft' }, { uri: m.uri })
      },

      async commit(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const record = findArtifact(runtime, m?.id)
        if (record === undefined) return fail('NOT_FOUND', `artifact "${String(m?.id ?? '')}" does not exist`)
        const readOnly = ensureNotTerminated(runtime, record.rootSessionId, 'artifact.commit')
        if (readOnly !== undefined) return readOnly
        if (record.state === 'discarded') return fail('NOT_FOUND', 'the artifact was discarded')
        if (record.state === 'committed') {
          return fail('CONFLICT', 'the artifact is already committed', { retryable: false, details: { state: record.state, version: record.version } })
        }
        const note = noteText(args?.note)
        record.state = 'committed'
        record.committedBy = 'human'
        record.updatedAt = runtime.now()
        record.history.push(clean({ version: record.version, state: 'committed', at: record.updatedAt, by: 'human', note }))
        const committedPersisted = persistNow(runtime)
        return ok({
          id: record.id,
          rootSessionId: record.rootSessionId,
          version: record.version,
          state: 'committed',
          committedBy: 'human',
        }, {
          uri: m.uri,
          ...committedPersisted.ok === true ? {} : {
            warnings: [`artifact committed in memory but not persisted: ${committedPersisted.message ?? committedPersisted.code}`],
          },
        })
      },

      async discard(hub, m) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const record = findArtifact(runtime, m?.id)
        if (record === undefined) return fail('NOT_FOUND', `artifact "${String(m?.id ?? '')}" does not exist`)
        const readOnly = ensureNotTerminated(runtime, record.rootSessionId, 'artifact.discard')
        if (readOnly !== undefined) return readOnly
        if (record.state === 'committed') {
          return fail('CONFLICT', 'a committed artifact is read-only and cannot be discarded', { retryable: false, details: { state: record.state } })
        }
        runtime.artifacts.delete(artifactKey(record.rootSessionId, record.id))
        persistNow(runtime)
        return ok({ id: record.id, rootSessionId: record.rootSessionId, discarded: true }, { uri: m.uri })
      },
    },
  }
}

/**
 * `dsh/stage`: one addressable matter per pipeline stage. Actions delegate to
 * the owning pipeline's actions with the stage forced, so the pipe/stage model
 * can be driven object-by-object without duplicating the lifecycle rules.
 */
function stageProvider(env, pipeline, pipe) {
  const { runtime } = env

  const run = async (hub, m, action, args) => {
    const parsed = parseStageKey(m?.id)
    if (parsed === undefined) return fail('INVALID_ARGUMENT', 'stage matter has no valid id')
    const pipelineMatter = pipeline.get(hub, parsed.rootSessionId)
    if (pipelineMatter === undefined) return fail('NOT_FOUND', 'the stage pipeline does not exist')
    const result = await pipeline.actions[action](hub, pipelineMatter, { ...args, stage: parsed.stage })
    return { ...result, uri: m.uri }
  }

  return {
    kind: 'stage',
    title: 'Pipeline stage',
    description: 'One stage of a pipeline as an addressable object: state, sessions, contract and (for VALIDATE) the recorded verdict. assign/release/advance/set_contract/provide/verdict delegate to the owning pipeline with the stage fixed.',
    traits: ['Describable'],
    exact: true,
    actionSpecs: STAGE_ACTION_SPECS,

    list(hub) {
      try {
        if (runtime.disposed === true) return []
        const observation = observeStore(hub)
        const stages = []
        for (const rootSessionId of topLevelSessionIds(observation)) {
          const status = pipelineStatus(runtime, rootSessionId, observation)
          for (const stage of STAGES) stages.push(toStageMatter(runtime, rootSessionId, stage, observation, status))
        }
        return stages
      } catch {
        return []
      }
    },

    get(hub, id) {
      try {
        if (runtime.disposed === true) return undefined
        const parsed = parseStageKey(id)
        if (parsed === undefined) return undefined
        const observation = observeStore(hub)
        const exists = observation.records.has(parsed.rootSessionId) || runtime.pipelines.has(parsed.rootSessionId)
        if (!exists) return undefined
        return toStageMatter(runtime, parsed.rootSessionId, parsed.stage, observation)
      } catch {
        return undefined
      }
    },

    async describe(hub, id, matter) {
      const uri = matter?.uri ?? makeUri('stage', String(id))
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: Object.fromEntries(Object.keys(matter?.status ?? {}).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          assign: {
            ...STAGE_ACTION_SPECS.assign,
            args: { sessionId: { type: 'string', required: true } },
            description: 'Assign a live session to this stage (the stage is implied by the object).',
          },
          release: {
            ...STAGE_ACTION_SPECS.release,
            args: { sessionId: { type: 'string', required: true } },
            description: 'Remove a session from this stage.',
          },
          advance: {
            ...STAGE_ACTION_SPECS.advance,
            args: { text: { type: 'string' } },
            description: 'Queue an advance prompt into every live session of this stage (stage contract appended).',
          },
          set_contract: {
            ...STAGE_ACTION_SPECS.set_contract,
            args: { input: { type: 'string' }, output: { type: 'string' }, acceptance: { type: 'string' }, clear: { type: 'bool' } },
            description: 'Set or clear this stage contract; the stage is implied by the object.',
          },
          provide: {
            ...STAGE_ACTION_SPECS.provide,
            args: { to: { type: 'string', enum: [...STAGES], required: true }, text: { type: 'string', required: true }, deliver: { type: 'bool' } },
            description: 'Send an information message from this stage to another stage (from is implied by the object).',
          },
          verdict: {
            ...STAGE_ACTION_SPECS.verdict,
            args: { verdict: { type: 'string', enum: ['pass', 'send_back'], required: true }, note: { type: 'string' }, advance: { type: 'bool' }, recruit: { type: 'bool' } },
            description: 'VALIDATE only: record the gate verdict (pass routes to HUMAN, send_back routes to EXECUTE and may recruit a fresh executor); other stages return INVALID_ARGUMENT.',
          },
          recruit: {
            ...STAGE_ACTION_SPECS.recruit,
            args: { instruction: { type: 'string' }, force: { type: 'bool' }, provider: { type: 'string' } },
            description: 'Spawn-on-advance: recruit a fresh subagent into this stage (EXECUTE/VALIDATE) when no live member can be woken.',
          },
        },
        lifecycle: { states: ['cold', 'idle', 'running', 'waiting', 'done'] },
        examples: [
          { verb: 'invoke', uri, action: 'assign', args: { sessionId: 'session-…' } },
          { verb: 'invoke', uri, action: 'advance', args: {} },
        ],
      }
    },

    kindDescribe() {
      return { reconcile: 'observe', actions: kindActionsOf(STAGE_ACTION_SPECS) }
    },

    actions: {
      async assign(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        return run(hub, m, 'assign', args)
      },

      async release(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        return run(hub, m, 'release', args)
      },

      async advance(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        return run(hub, m, 'advance', args)
      },

      async set_contract(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        return run(hub, m, 'set_contract', args)
      },

      async provide(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const parsed = parseStageKey(m?.id)
        if (parsed === undefined) return fail('INVALID_ARGUMENT', 'stage matter has no valid id')
        const pipeMatter = pipe.get(hub, parsed.rootSessionId)
        if (pipeMatter === undefined) return fail('NOT_FOUND', 'the stage pipeline does not exist')
        // The sending stage is the object itself: agents can only "provide
        // information", never impersonate another stage. deliver:true injects
        // it into the target stage immediately (same as pipe.send).
        const result = await pipe.actions.send(hub, pipeMatter, {
          from: parsed.stage,
          to: args?.to,
          text: args?.text,
          ...args?.deliver === true ? { deliver: true } : {},
        })
        return { ...result, uri: m.uri }
      },

      async recruit(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        return run(hub, m, 'recruit', args)
      },

      async verdict(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const parsed = parseStageKey(m?.id)
        if (parsed === undefined) return fail('INVALID_ARGUMENT', 'stage matter has no valid id')
        if (parsed.stage !== 'VALIDATE') {
          return fail('INVALID_ARGUMENT', 'only the VALIDATE stage can record a verdict', { details: { stage: parsed.stage } })
        }
        return run(hub, m, 'verdict', args)
      },
    },
  }
}

/** Why a provider set runs in degraded read-only mode (missing Host services). */
function degradationNotes(ctx, services) {
  const notes = []
  if (ctx === null || typeof ctx !== 'object' || typeof ctx.get !== 'function') {
    notes.push('the plugin context exposes no service lookup; Host-backed actions are unavailable')
    return notes
  }
  if (services.agents === undefined) notes.push('the agents service is not mounted; advance and pipe delivery are unavailable')
  if (services.sessions === undefined) notes.push('the sessions service is not mounted; pipelines derive from live dsh/agent objects only')
  if (services.controller === undefined) notes.push('the Host session controller is not mounted; advance is unavailable')
  return notes
}

/**
 * Create the four pipeline providers over one shared in-memory runtime.
 *
 * @param {object} ctx Cordis-like plugin context; a missing/partial context is
 *   tolerated: the providers stay registered, derived reads degrade to empty
 *   arrays with a reason in `note`, and Host-backed actions return
 *   `NOT_SUPPORTED`.
 * @param {{ now?: () => number, pipeCapacity?: number }} [options] test seams
 *   (`now` fixes clocks, `pipeCapacity` lowers the message ring; the ring is
 *   still capped at the contract maximum of 100).
 * @returns {{ providers: object[], dispose: () => void }} exactly four
 *   providers (pipeline, pipe, artifact, stage); `dispose` clears the shared
 *   runtime and makes the providers inert.
 */
export function createPipelineProviders(ctx, options = {}) {
  const agents = serviceOf(ctx, 'agents')
  const sessions = serviceOf(ctx, 'sessions')
  const controller = controllerOf(ctx)
  const runtime = createRuntime(options)
  runtime.notes = degradationNotes(ctx, { agents, sessions, controller })
  // Token accounting is fed by the Host's `session/event` stream (assembled
  // assistant messages carry provider usage). Totals are attributed to the
  // pipeline root so they keep counting after an executor retires.
  runtime.tokensByRoot = new Map()
  runtime.lineageRoots = new Map()
  runtime.sessions = sessions
  runtime.advanceRetryDelayMs = Number.isFinite(options.advanceRetryDelayMs) ? Math.max(1, Number(options.advanceRetryDelayMs)) : 1500
  runtime.advanceRetryAttempts = Number.isFinite(options.advanceRetryAttempts) ? Math.max(1, Math.min(5, Number(options.advanceRetryAttempts))) : 2
  const env = { runtime, agents, controller, sessions, ctx }
  /**
   * Test/diagnostic seam: feed one synthetic `assistant/message` into the
   * meter. Real hosts use pull-based metering (below) because `session/event`
   * is dispatched inside the session's scope, not to sibling plugins.
   */
  const recordSessionEvent = (session, event) => {
    if (runtime.disposed === true) return
    if (session === null || typeof session !== 'object') return
    if (event === null || typeof event !== 'object' || event.name !== 'assistant/message') return
    const tokens = tokensOfUsage(event.usage)
    if (tokens === 0) return
    const sessionId = textOf(session.id)
    if (sessionId === undefined) return
    const directParent = textOf(session.header?.parentSession)
    let root = runtime.lineageRoots.get(sessionId)
    if (root === undefined) {
      root = directParent === undefined || directParent === sessionId
        ? sessionId
        : (runtime.lineageRoots.get(directParent) ?? directParent)
      runtime.lineageRoots.set(sessionId, root)
    }
    runtime.tokensByRoot.set(root, (runtime.tokensByRoot.get(root) ?? 0) + tokens)
    const state = runtime.pipelines.get(root)
    if (state !== undefined) {
      state.tokensUsed = Math.max(intOf(state.tokensUsed), runtime.tokensByRoot.get(root))
      touchPipeline(runtime, state)
    }
  }
  const pipeline = pipelineProvider(env)
  const pipe = pipeProvider(env)
  return {
    providers: [pipeline, pipe, artifactProvider(env), stageProvider(env, pipeline, pipe)],
    /** Test/diagnostic seam: feed one Host session event into the token meter. */
    recordSessionEvent,
    /** Absolute state path used by this runtime, or undefined for memory-only. */
    stateFile: runtime.stateFile,
    /** Force one synchronous write (tests, diagnostics, graceful shutdown). */
    flush() {
      return flushRuntimeState(runtime)
    },
    dispose() {
      disposeRuntime(runtime)
    },
  }
}
