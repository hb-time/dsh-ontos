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

import { fail, makeUri, meta, ok, stripUndefined } from '@ontos/core/core.js'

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
/** Maximum accepted length of one contract text field (input/output/acceptance). */
const MAX_CONTRACT_FIELD = 2000
/** Contract fields that carry tool read/write permissions as string arrays. */
const CONTRACT_TEXT_FIELDS = Object.freeze(['input', 'output', 'acceptance'])
const CONTRACT_TOOL_FIELDS = Object.freeze(['readTools', 'writeTools'])
const CONTRACT_FIELDS = Object.freeze([...CONTRACT_TEXT_FIELDS, ...CONTRACT_TOOL_FIELDS])
/** A contract lists tools by name, not a policy document. */
const MAX_CONTRACT_TOOLS = 24
const MAX_TOOL_NAME = 64
/** A stage policy preset id is short by construction; cap the accepted string. */
const MAX_PRESET_CHARS = 120
/** Meter/known-session caches stay bounded so a long-lived pipeline cannot grow forever. */
const MAX_METER_CACHE = 500
const MAX_KNOWN_SESSIONS = 500
/** Maximum accepted verdict note length. */
const MAX_VERDICT_NOTE = 1000
/** Instruction used when a recruit request carries no explicit guidance. */
const DEFAULT_RECRUIT_INSTRUCTION = 'Continue this stage: make concrete progress on the stage contract and report what changed.'
/** Semantic member names are short enough for a folded card (<= 16 glyphs). */
const DISPLAY_NAME_MAX = 16
const STAGE_BASE_LABELS = { ORCHESTRATE: '编排', EXECUTE: '执行体', VALIDATE: '只读验收' }
const ROLE_LABELS = { default: '执行体', coding: '编码', frontend: '前端', art: '美术', vision: '视觉', design: '设计' }

/**
 * First-class capability taxonomy for model selection. A model has one primary
 * multimodal flag plus concrete modality switches; grades are 0-5 levels over
 * fixed dimensions. Requirements are minimums, never preferences: a route that
 * cannot prove a requirement is rejected rather than silently downgraded.
 */
const MODALITY_KEYS = Object.freeze(['image', 'voice', 'audio', 'video'])
const GRADE_DIMENSIONS = Object.freeze(['coding', 'reasoning', 'aesthetic', 'writing', 'planning', 'toolUse'])
const MAX_GRADE = 5
const GRADE_DIMENSION_RE = /^[a-z][a-zA-Z0-9]*$/
const GRADE_LABELS_ZH = Object.freeze({
  coding: '编码', reasoning: '推理', aesthetic: '审美', writing: '写作', planning: '规划', toolUse: '工具调用',
})
const MODALITY_LABELS_ZH = Object.freeze({ image: '图片', voice: '语音', audio: '音频', video: '视频' })

/** Minimal first-launch templates; they only fill EMPTY contracts. */
const LAUNCH_TEMPLATES = Object.freeze({
  coding: {
    role: 'coding',
    requires: [],
    requirements: {
      EXECUTE: { grades: { coding: 4, reasoning: 4 } },
      VALIDATE: { grades: { reasoning: 4, coding: 3 } },
    },
    description: '编码实现：可运行代码、构建/测试通过、无回归',
    contracts: {
      EXECUTE: { input: '编码任务与验收标准', output: '可运行的代码变更与变更说明', acceptance: '构建/测试通过，无回归' },
      VALIDATE: { input: '执行体交付物与证据', output: '放行或打回理由', acceptance: '独立只读复核，不得自审' },
    },
  },
  frontend: {
    role: 'frontend',
    requires: ['vision'],
    requirements: {
      EXECUTE: { grades: { coding: 3, aesthetic: 4 } },
      VALIDATE: { grades: { aesthetic: 4 } },
    },
    description: '前端/视觉：界面与视觉产出，必须使用视觉能力模型做只读验收',
    contracts: {
      EXECUTE: { input: '界面/交互/视觉任务', output: '可运行的界面实现与视觉截图/说明', acceptance: '界面可运行，视觉与交互符合验收标准' },
      VALIDATE: { input: '界面实现与视觉证据', output: '带视觉证据的验收结论', acceptance: '独立只读验收，视觉能力模型必选，不得自审' },
    },
  },
  research: {
    role: 'default',
    requires: [],
    requirements: {
      EXECUTE: { grades: { reasoning: 4, writing: 4 } },
      VALIDATE: { grades: { reasoning: 4, writing: 4 } },
    },
    description: '通用调研：结构化结论与证据来源',
    contracts: {
      EXECUTE: { input: '调研问题与范围', output: '结构化结论、证据来源与不确定性', acceptance: '结论可追溯，来源可核验' },
      VALIDATE: { input: '调研结论与来源清单', output: '事实核验与覆盖度结论', acceptance: '独立核验，覆盖关键问题，不得自审' },
    },
  },
})
const LAUNCH_MODES = new Set(['orchestrate', 'direct'])
/** Reentry guard for a user double-clicking launch. */
const LAUNCH_LOCK_MS = 15000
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
  set_model_policy: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  select_stage_model: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  set_cruise: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  terminate: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  draft_artifact: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  set_contract: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  verdict: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  pause: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  resume: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  recruit: { risk: 'R2', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  launch: { risk: 'R2', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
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
  set_model_policy: { risk: 'R1', idempotent: true, allowedIn: ['*'], returns: 'result', compensate: 'none' },
  select_stage_model: { risk: 'R1', idempotent: false, allowedIn: ['*'], returns: 'result', compensate: 'none' },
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

function finiteNumberOr(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : fallback
}

function stateSnapshot(runtime) {
  const pipelines = {}
  for (const [root, state] of runtime.pipelines) {
    const pipe = runtime.pipes.get(root)
    pipelines[root] = {
      goal: typeof state.goal === 'string' ? state.goal : '',
      template: typeof state.template === 'string' ? state.template : null,
      goalDispatchedAt: Number.isFinite(state.goalDispatchedAt) ? state.goalDispatchedAt : null,
      budget: {
        maxTurns: intOf(state.budget?.maxTurns),
        maxTokens: intOf(state.budget?.maxTokens),
        maxToolCalls: intOf(state.budget?.maxToolCalls),
        maxCost: finiteNumberOr(state.budget?.maxCost, 0),
        onExceeded: state.budget?.onExceeded === 'terminate' ? 'terminate' : 'block',
      },
      turnsUsed: intOf(state.turnsUsed),
      tokensUsed: intOf(state.tokensUsed),
      freshTokensUsed: intOf(state.freshTokensUsed),
      cacheReadTokensUsed: intOf(state.cacheReadTokensUsed),
      cacheWriteTokensUsed: intOf(state.cacheWriteTokensUsed),
      costUsed: finiteNumberOr(state.costUsed, 0),
      costIncomplete: state.costIncomplete === true,
      costCurrency: typeof state.costCurrency === 'string' ? state.costCurrency : 'USD',
      toolCallsUsed: intOf(state.toolCallsUsed),
      legacyTokensUsed: intOf(state.legacyTokensUsed),
      legacyUnbucketed: state.legacyUnbucketed === true,
      pendingAdvance: state.pendingAdvance ?? null,
      cruise: state.cruise ?? null,
      stagePolicies: state.stagePolicies ?? {},
      modelPolicies: state.modelPolicies ?? {},
      modelRequirements: state.modelRequirements ?? null,
      memberRoutes: state.memberRoutes ?? {},
      memberMeta: state.memberMeta ?? {},
      spawnSeq: state.spawnSeq ?? {},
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
  // Prefer keeping live sessions' watermarks: when the persisted meter cap is
  // hit, evict `live:false` cold members before any active/root session.
  const meterLimit = Number.isInteger(runtime.meterCacheLimit) && runtime.meterCacheLimit > 0
    ? runtime.meterCacheLimit
    : MAX_METER_CACHE
  const cacheEntries = [...runtime.tokenCache]
  const liveCacheEntries = cacheEntries.filter(([, cache]) => cache.live === true)
  const coldCacheEntries = cacheEntries.filter(([, cache]) => cache.live !== true).reverse()
  const keptCacheEntries = [...liveCacheEntries, ...coldCacheEntries].slice(0, meterLimit)
  for (const [sessionId, cache] of keptCacheEntries) {
    meters[sessionId] = {
      seq: intOf(cache.seq),
      ...usageTotalsOfMeter(cache),
      toolCalls: intOf(cache.toolCalls),
      byModel: cache.byModel ?? {},
      // Persist the last-run receipt so a restarted panel still shows what the
      // last turn did and cost, even when the session itself is cold.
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
        for (const field of CONTRACT_TEXT_FIELDS) {
          if (typeof raw[field] === 'string' && raw[field].trim().length > 0) {
            contract[field] = raw[field].trim().slice(0, MAX_CONTRACT_FIELD)
          }
        }
        for (const field of CONTRACT_TOOL_FIELDS) {
          if (raw[field] === undefined) continue
          const tools = normalizeContractTools(raw[field])
          if (tools.ok) contract[field] = tools.value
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
        maxCost: finiteNumberOr(entry.budget?.maxCost, 0),
        onExceeded: entry.budget?.onExceeded === 'terminate' ? 'terminate' : 'block',
      },
      turnsUsed: intOf(entry.turnsUsed),
      tokensUsed: intOf(entry.tokensUsed),
      freshTokensUsed: intOf(entry.freshTokensUsed),
      cacheReadTokensUsed: intOf(entry.cacheReadTokensUsed),
      cacheWriteTokensUsed: intOf(entry.cacheWriteTokensUsed),
      costUsed: finiteNumberOr(entry.costUsed, 0),
      costIncomplete: entry.costIncomplete === true,
      costCurrency: typeof entry.costCurrency === 'string' ? entry.costCurrency : 'USD',
      toolCallsUsed: intOf(entry.toolCallsUsed),
      legacyTokensUsed: intOf(entry.legacyTokensUsed),
      legacyUnbucketed: entry.legacyUnbucketed === true,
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
      memberRoutes: (() => {
        const routes = {}
        const raw = entry.memberRoutes
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return routes
        for (const [sessionId, route] of Object.entries(raw)) {
          if (typeof sessionId !== 'string' || route === null || typeof route !== 'object') continue
          const provider = textOf(route.provider)
          const model = textOf(route.model)
          if (provider === undefined || model === undefined) continue
          routes[sessionId] = {
            provider, model,
            ...textOf(route.reasoningEffort) === undefined ? {} : { reasoningEffort: textOf(route.reasoningEffort) },
            ...textOf(route.source) === undefined ? {} : { source: textOf(route.source) },
            ...Number.isFinite(Number(route.at)) ? { at: Number(route.at) } : {},
          }
        }
        return routes
      })(),
      memberMeta: (() => {
        const meta = {}
        const raw = entry.memberMeta
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return meta
        for (const [sessionId, value] of Object.entries(raw)) {
          if (typeof sessionId !== 'string' || sessionId === '') continue
          const normalized = normalizeMemberMeta(value)
          if (normalized !== undefined) meta[sessionId] = normalized
        }
        return meta
      })(),
      spawnSeq: (() => {
        const seq = {}
        const raw = entry.spawnSeq
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return seq
        for (const [stage, value] of Object.entries(raw)) {
          if (!ASSIGNABLE_STAGES.includes(stage)) continue
          const number = intOf(value)
          if (number > 0) seq[stage] = number
        }
        return seq
      })(),
      modelRequirements: normalizeModelRequirementsPlan(entry.modelRequirements),
      modelPolicies: (() => {
        const policies = {}
        const raw = entry.modelPolicies
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return policies
        for (const [stage, byRole] of Object.entries(raw)) {
          if (!STAGES.includes(stage) || byRole === null || typeof byRole !== 'object' || Array.isArray(byRole)) continue
          const roles = {}
          for (const [role, route] of Object.entries(byRole)) {
            if (route === null || typeof route !== 'object' || Array.isArray(route)) continue
            const provider = textOf(route.provider)
            const model = textOf(route.model)
            if (provider === undefined || model === undefined) continue
            roles[role] = {
              provider, model,
              ...textOf(route.reasoningEffort) === undefined ? {} : { reasoningEffort: textOf(route.reasoningEffort) },
              ...Array.isArray(route.fallback) ? { fallback: route.fallback.filter(item => item !== null && typeof item === 'object') } : {},
            }
          }
          if (Object.keys(roles).length > 0) policies[stage] = roles
        }
        return policies
      })(),
      terminated: entry.terminated === true,
      terminatedReason: typeof entry.terminatedReason === 'string' ? entry.terminatedReason : null,
      contracts,
      lastAdvancedAt: Number.isFinite(entry.lastAdvancedAt) ? entry.lastAdvancedAt : null,
      template: typeof entry.template === 'string' && LAUNCH_TEMPLATES[entry.template] !== undefined ? entry.template : null,
      goalDispatchedAt: Number.isFinite(entry.goalDispatchedAt) ? entry.goalDispatchedAt : null,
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
      const toolCalls = intOf(cache.toolCalls)
      if (seq < 0 || toolCalls < 0) continue
      const hasSplit = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'total']
        .every(field => cache[field] === undefined || Number.isFinite(Number(cache[field])))
      const totals = hasSplit
        ? usageTotalsOfMeter(cache)
        : { ...emptyUsageTotals(), input: intOf(cache.tokens), total: intOf(cache.tokens) }
      const byModel = {}
      if (cache.byModel !== null && typeof cache.byModel === 'object' && !Array.isArray(cache.byModel)) {
        for (const [key, usage] of Object.entries(cache.byModel)) {
          if (typeof key !== 'string' || usage === null || typeof usage !== 'object') continue
          byModel[key] = usageTotalsOfMeter(usage)
        }
      }
      const rawRun = cache.lastRun
      const lastRun = rawRun !== null && typeof rawRun === 'object' && Number.isFinite(Number(rawRun.at))
        ? {
          at: Number(rawRun.at),
          durationMs: Number.isFinite(Number(rawRun.durationMs)) ? Math.max(0, Number(rawRun.durationMs)) : null,
          toolCalls: Math.max(0, intOf(rawRun.toolCalls)),
          tokens: Math.max(0, intOf(rawRun.tokens)),
          freshTokens: Math.max(0, intOf(rawRun.freshTokens)),
          cacheReadTokens: Math.max(0, intOf(rawRun.cacheReadTokens)),
          inputTokens: Math.max(0, intOf(rawRun.inputTokens)),
          outputTokens: Math.max(0, intOf(rawRun.outputTokens)),
          cacheWriteTokens: Math.max(0, intOf(rawRun.cacheWriteTokens)),
          reasoningTokens: Math.max(0, intOf(rawRun.reasoningTokens)),
          cost: Number.isFinite(Number(rawRun.cost)) ? Number(rawRun.cost) : 0,
          costIncomplete: rawRun.costIncomplete === true,
          currency: typeof rawRun.currency === 'string' ? rawRun.currency : 'USD',
          tools: rawRun.tools !== null && typeof rawRun.tools === 'object' && !Array.isArray(rawRun.tools)
            ? Object.fromEntries(Object.entries(rawRun.tools).filter(([name, count]) => typeof name === 'string' && Number.isFinite(Number(count))).map(([name, count]) => [name, Number(count)]))
            : {},
          text: typeof rawRun.text === 'string' ? rawRun.text.slice(0, 240) : null,
        }
        : null
      runtime.tokenCache.set(sessionId, { seq, ...totals, toolCalls, byModel, lastRun })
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

/**
 * Split one LLM usage record into the disjoint buckets the Host defines:
 * `inputTokens` is uncached input only, `cacheRead/cacheWrite` are separate
 * prompt buckets, and `reasoningTokens` is a SUBSET of `outputTokens` (the
 * Host token meter rejects reasoning > output). Therefore:
 *   billedPrompt = input + cacheRead + cacheWrite
 *   total        = totalTokens when exact, else billedPrompt + output
 *   fresh        = input + cacheWrite + output (cache reads are not new work)
 * Reasoning is informational and must never be added to total or cost again.
 */
function usageOfRecord(usage) {
  const empty = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0, valid: false }
  if (usage === null || typeof usage !== 'object') return empty
  const count = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.round(Number(value)) : undefined
  const input = count(usage.inputTokens)
  const output = count(usage.outputTokens)
  if (input === undefined || output === undefined) {
    // Some older/seeded payloads only carried a provider total. Keep metering
    // alive by treating the known total as fresh input; a real Host record
    // always carries the disjoint input/output pair, so this is compatibility
    // only and never double counts because the message is counted once.
    const soleTotal = count(usage.totalTokens)
    if (soleTotal === undefined || soleTotal <= 0) return empty
    return { ...empty, input: soleTotal, total: soleTotal, valid: true }
  }
  const cacheRead = count(usage.cacheReadTokens) ?? 0
  const cacheWrite = count(usage.cacheWriteTokens) ?? 0
  const reasoningRaw = count(usage.reasoningTokens) ?? 0
  const reasoning = Math.min(reasoningRaw, output)
  const billedPrompt = input + cacheRead + cacheWrite
  const exactTotal = count(usage.totalTokens)
  // totalTokens is the provider's exact full-call total when present; an older
  // seeded record may be internally inconsistent, but it is still the total the
  // Host logged, so meter it once instead of re-deriving a larger number.
  let total = exactTotal !== undefined ? exactTotal : billedPrompt + output
  // Degenerate seeds may carry only a total with a zero prompt/output pair.
  // Attribute that total to fresh input once, so legacy meters keep working
  // without inventing a cache split that the record never had.
  if (total > 0 && billedPrompt === 0 && output === 0) {
    return { ...empty, input: total, total, valid: true }
  }
  return { input, output, cacheRead, cacheWrite, reasoning, total, valid: true }
}

/** Which provider/model produced one assistant message (source route). */
function routeOfMessage(event) {
  const message = event?.data?.message ?? event?.message
  const source = message?.source
  if (source === null || typeof source !== 'object') return undefined
  const provider = textOf(source.provider)
  const model = textOf(source.model)
  return provider === undefined || model === undefined ? undefined : { provider, model }
}

function routeKeyOf(provider, model) {
  return `${provider}::${model}`
}

function routeLabelOf(route) {
  if (route === undefined || route === null) return 'inherit'
  const effort = textOf(route.reasoningEffort)
  return `${route.provider}/${route.model}${effort === undefined ? '' : ` (${effort})`}`
}

function finitePrice(value) {
  // null/empty means "price not configured"; Number(null) would otherwise turn
  // it into a free model and falsely complete the ledger.
  if (value === null || value === undefined || value === '') return undefined
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : undefined
}

/**
 * Profile-level model routing config. Business code carries no model matrix:
 * everything here arrives from the profile file (`model-routing.json`) or a
 * test fixture, and defaults are empty so an unconfigured host simply keeps
 * inheriting the parent Agent's model.
 */
export function normalizeModelRouting(raw) {
  const config = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const models = {}
  if (config.models !== null && typeof config.models === 'object' && !Array.isArray(config.models)) {
    for (const [key, entry] of Object.entries(config.models)) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
      const provider = textOf(entry.provider) ?? key.split('::')[0]
      const model = textOf(entry.model) ?? key.split('::').slice(1).join('::')
      if (provider === undefined || model === undefined) continue
      const pricingRaw = entry.pricing !== null && typeof entry.pricing === 'object' ? entry.pricing : {}
      const pricing = {
        input: finitePrice(pricingRaw.input),
        output: finitePrice(pricingRaw.output),
        cacheRead: finitePrice(pricingRaw.cacheRead),
        cacheWrite: finitePrice(pricingRaw.cacheWrite),
        // Reasoning is a subset of output; accepted for documentation only.
        reasoning: finitePrice(pricingRaw.reasoning),
      }
      const priced = ['input', 'output', 'cacheRead', 'cacheWrite'].some(field => pricing[field] !== undefined)
      const rawModalities = entry.modalities !== null && typeof entry.modalities === 'object' ? entry.modalities : {}
      const modalityList = Array.isArray(rawModalities) ? new Set(rawModalities.map(item => String(item))) : null
      const modalities = {}
      for (const key of MODALITY_KEYS) {
        modalities[key] = modalityList === null
          ? rawModalities[key] === true
          : modalityList.has(key)
      }
      // `supportsVision` is the legacy spelling of image capability; it implies
      // both image and multimodal. Any concrete modality also implies multimodal.
      if (entry.supportsVision === true) modalities.image = true
      const supportsVision = modalities.image === true
      const multimodal = entry.multimodal === true || supportsVision || MODALITY_KEYS.some(key => modalities[key] === true)
      const grades = {}
      if (entry.grades !== null && typeof entry.grades === 'object' && !Array.isArray(entry.grades)) {
        for (const [dimension, value] of Object.entries(entry.grades)) {
          if (!GRADE_DIMENSION_RE.test(dimension)) continue
          const number = Number(value)
          if (!Number.isInteger(number) || number < 0 || number > MAX_GRADE) continue
          grades[dimension] = number
        }
      }
      models[routeKeyOf(provider, model)] = {
        provider,
        model,
        supportsVision,
        multimodal,
        modalities,
        grades,
        priced,
        pricing,
      }
    }
  }
  const roles = {}
  if (config.roles !== null && typeof config.roles === 'object' && !Array.isArray(config.roles)) {
    for (const [key, value] of Object.entries(config.roles)) {
      const list = Array.isArray(value) ? value : [value]
      const routes = []
      for (const candidate of list) {
        if (candidate === null || typeof candidate !== 'object') continue
        const provider = textOf(candidate.provider)
        const model = textOf(candidate.model)
        if (provider === undefined || model === undefined) continue
        routes.push({
          provider,
          model,
          ...textOf(candidate.reasoningEffort) === undefined ? {} : { reasoningEffort: textOf(candidate.reasoningEffort) },
        })
      }
      if (routes.length > 0) roles[key] = routes
    }
  }
  const currency = textOf(config.currency)
  return { version: 1, currency: currency === undefined ? 'USD' : currency.slice(0, 12), models, roles }
}

function configuredModel(routing, provider, model) {
  if (routing === undefined || routing === null) return undefined
  return routing.models[routeKeyOf(provider, model)]
}

/** Candidate routes for a stage/role, most specific first (profile only). */
function configuredRoutes(routing, stage, role) {
  if (routing === undefined || routing === null) return []
  const keys = []
  if (role !== undefined) keys.push(`${stage}:${role}`)
  keys.push(stage)
  if (role !== undefined) keys.push(`${stage}:default`)
  if (role === undefined) keys.push(`${stage}:default`)
  const routes = []
  for (const key of keys) {
    for (const route of routing.roles[key] ?? []) routes.push(route)
  }
  return routes
}

/**
 * Requirement documents are canonicalised to the same shape stored on a frozen
 * launch plan: positive modalities only and grade minimums above zero. An empty
 * document means "no capability restriction" (inherit/operator discretion).
 */
function emptyRequirements() {
  return { multimodal: false, modalities: {}, grades: {} }
}

function canonicalRequirements(requirements) {
  const source = requirements !== null && typeof requirements === 'object' ? requirements : {}
  const modalities = {}
  for (const key of MODALITY_KEYS) {
    if (source.modalities?.[key] === true) modalities[key] = true
  }
  const grades = {}
  for (const dimension of Object.keys(source.grades ?? {}).sort()) {
    const value = Number(source.grades[dimension])
    if (Number.isInteger(value) && value > 0 && value <= MAX_GRADE) grades[dimension] = value
  }
  return { multimodal: source.multimodal === true, modalities, grades }
}

/** Strict parser for operator/agent supplied requirements; typos fail loudly. */
function normalizeRequirementInput(raw) {
  if (raw === undefined || raw === null) return { ok: true, requirements: emptyRequirements() }
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'requirements must be an object' }
  for (const key of Object.keys(raw)) {
    if (key !== 'multimodal' && key !== 'modalities' && key !== 'grades') {
      return { ok: false, message: `unknown requirement key: ${key} (expected multimodal, modalities, grades)` }
    }
  }
  const normalized = emptyRequirements()
  if (raw.multimodal !== undefined) {
    if (typeof raw.multimodal !== 'boolean') return { ok: false, message: 'requirements.multimodal must be a boolean' }
    normalized.multimodal = raw.multimodal
  }
  if (raw.modalities !== undefined) {
    if (raw.modalities === null || typeof raw.modalities !== 'object') {
      return { ok: false, message: 'requirements.modalities must be an object or an array of modality names' }
    }
    const entries = Array.isArray(raw.modalities)
      ? raw.modalities.map(item => [String(item), true])
      : Object.entries(raw.modalities)
    for (const [rawKey, value] of entries) {
      const key = String(rawKey).toLowerCase()
      if (!MODALITY_KEYS.includes(key)) {
        return { ok: false, message: `unknown modality requirement: ${rawKey} (expected ${MODALITY_KEYS.join(', ')})` }
      }
      if (typeof value !== 'boolean') return { ok: false, message: `requirements.modalities.${key} must be a boolean` }
      if (value === true) normalized.modalities[key] = true
    }
  }
  if (raw.grades !== undefined) {
    if (raw.grades === null || typeof raw.grades !== 'object' || Array.isArray(raw.grades)) {
      return { ok: false, message: 'requirements.grades must be an object' }
    }
    for (const [dimension, rawMin] of Object.entries(raw.grades)) {
      if (!GRADE_DIMENSION_RE.test(dimension)) return { ok: false, message: `invalid grade dimension: ${dimension}` }
      const min = Number(rawMin)
      if (!Number.isInteger(min) || min < 0 || min > MAX_GRADE) {
        return { ok: false, message: `requirements.grades.${dimension} must be an integer 0-${MAX_GRADE}` }
      }
      if (min > 0) normalized.grades[dimension] = min
    }
  }
  return { ok: true, requirements: canonicalRequirements(normalized) }
}

/** Legacy `requires: ['vision']` strings map onto the structured taxonomy. */
function requirementsFromRequires(requires) {
  const req = emptyRequirements()
  for (const raw of Array.isArray(requires) ? requires : []) {
    const item = String(raw).trim().toLowerCase()
    if (item === 'vision') req.modalities.image = true
    else if (item === 'multimodal') req.multimodal = true
    else if (MODALITY_KEYS.includes(item)) req.modalities[item] = true
    else {
      const match = /^([a-z][a-z0-9]*)>=([0-5])$/.exec(item)
      if (match !== null && Number(match[2]) > 0) req.grades[match[1]] = Number(match[2])
    }
  }
  return canonicalRequirements(req)
}

function mergeRequirements(...items) {
  const merged = emptyRequirements()
  for (const item of items) {
    const parsed = normalizeRequirementInput(item)
    if (parsed.ok !== true) continue
    if (parsed.requirements.multimodal === true) merged.multimodal = true
    for (const key of MODALITY_KEYS) {
      if (parsed.requirements.modalities[key] === true) merged.modalities[key] = true
    }
    for (const [dimension, min] of Object.entries(parsed.requirements.grades)) {
      merged.grades[dimension] = Math.max(merged.grades[dimension] ?? 0, min)
    }
  }
  return canonicalRequirements(merged)
}

function requirementsEmpty(requirements) {
  return requirements?.multimodal !== true
    && MODALITY_KEYS.every(key => requirements?.modalities?.[key] !== true)
    && Object.keys(requirements?.grades ?? {}).length === 0
}

function requirementsDescribe(requirements) {
  if (requirementsEmpty(requirements)) return 'none'
  const parts = []
  if (requirements.multimodal === true) parts.push('multimodal')
  for (const key of MODALITY_KEYS) if (requirements.modalities?.[key] === true) parts.push(key)
  for (const [dimension, min] of Object.entries(requirements.grades ?? {})) parts.push(`${dimension}>=${min}`)
  return parts.join(', ')
}

function roleDefaultRequirements(role) {
  return roleNeedsVision(role, []) ? canonicalRequirements({ modalities: { image: true } }) : emptyRequirements()
}

function emptyUsageTotals() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 }
}

function usageTotalsOfMeter(meter) {
  return {
    input: intOf(meter?.input),
    output: intOf(meter?.output),
    cacheRead: intOf(meter?.cacheRead),
    cacheWrite: intOf(meter?.cacheWrite),
    reasoning: intOf(meter?.reasoning),
    total: intOf(meter?.total),
  }
}

function addUsageTotals(target, usage) {
  target.input += usage.input
  target.output += usage.output
  target.cacheRead += usage.cacheRead
  target.cacheWrite += usage.cacheWrite
  target.reasoning += usage.reasoning
  target.total += usage.total
  return target
}

function derivedUsage(summary) {
  const billedPrompt = summary.input + summary.cacheRead + summary.cacheWrite
  return {
    ...summary,
    billedPrompt,
    fresh: summary.input + summary.cacheWrite + summary.output,
    cacheHit: summary.cacheRead,
  }
}

function emptyMeter() {
  return { seq: 0, ...emptyUsageTotals(), toolCalls: 0, byModel: {}, lastRun: null, digest: null, legacy: false }
}

/** USD/currency cost for one route's usage; unpriced routes stay incomplete. */
function costOfRouteUsage(routing, key, usage) {
  const entry = configuredModel(routing, key.split('::')[0], key.split('::').slice(1).join('::'))
  if (entry === undefined || entry.priced !== true) {
    return { cost: 0, priced: false }
  }
  const price = entry.pricing
  const cost = (usage.input / 1e6) * (price.input ?? 0)
    + (usage.output / 1e6) * (price.output ?? 0)
    + (usage.cacheRead / 1e6) * (price.cacheRead ?? 0)
    + (usage.cacheWrite / 1e6) * (price.cacheWrite ?? 0)
  return { cost: Number.isFinite(cost) ? cost : 0, priced: true }
}

/**
 * Cost + incompleteness for a byModel map. A route with usage but no price
 * marks the ledger incomplete instead of pretending it cost zero.
 */
function costOfByModel(routing, byModel) {
  let cost = 0
  let priced = 0
  let unpriced = 0
  const currency = routing?.currency ?? 'USD'
  for (const [key, usage] of Object.entries(byModel ?? {})) {
    const total = intOf(usage?.total)
    const outcome = costOfRouteUsage(routing, key, usage)
    if (outcome.priced) priced += 1
    else if (total > 0) unpriced += 1
    cost += outcome.cost
  }
  return {
    cost: Math.round(cost * 1e6) / 1e6,
    costIncomplete: unpriced > 0,
    unpricedRoutes: unpriced,
    pricedRoutes: priced,
    currency,
  }
}

/**
 * Standalone usage scan for a single (non-pipeline) session such as the
 * workspace meta-orchestrator: same buckets and cost semantics as the pipeline
 * meter, read from the session event log in one pass. Used by the workspace
 * board so the orchestrator's own consumption counts toward its budget ledger.
 */
export function sessionUsageOf(session, routing) {
  const totals = emptyUsageTotals()
  const byModel = {}
  try {
    if (session !== undefined && session !== null) {
      const end = Number.isFinite(Number(session.seq)) ? Math.max(0, Math.trunc(Number(session.seq))) : 0
      const events = typeof session.snapshotEvents === 'function'
        ? (session.snapshotEvents(0, end) ?? [])
        : (Array.isArray(session.events) ? session.events : [])
      for (const event of events) {
        if (event?.type !== 'assistant/message') continue
        const usage = usageOfRecord(event.data?.usage ?? event.usage)
        if (usage.valid !== true || usage.total <= 0) continue
        addUsageTotals(totals, usage)
        const route = routeOfMessage(event)
        if (route !== undefined) {
          const key = routeKeyOf(route.provider, route.model)
          addUsageTotals(byModel[key] ?? (byModel[key] = emptyUsageTotals()), usage)
        }
      }
    }
  } catch { /* unreadable session meters zero */ }
  const cost = costOfByModel(routing, byModel)
  const derived = derivedUsage(totals)
  return {
    ...derived,
    tokensUsed: derived.total,
    freshTokensUsed: derived.fresh,
    costUsed: cost.cost,
    costIncomplete: cost.costIncomplete,
    pricedRoutes: cost.pricedRoutes,
    unpricedRoutes: cost.unpricedRoutes,
    currency: cost.currency,
    byModel,
  }
}

function meterSummary(meter, routing) {
  const totals = derivedUsage(usageTotalsOfMeter(meter))
  const cost = costOfByModel(routing, meter?.byModel)
  return { ...totals, cost, toolCalls: intOf(meter?.toolCalls) }
}

/** Fold per-session meters into one pipeline total (without double counting). */
function sumMeters(runtime, meterList) {
  const totals = emptyUsageTotals()
  let toolCalls = 0
  const byModel = {}
  for (const meter of meterList) {
    addUsageTotals(totals, usageTotalsOfMeter(meter))
    toolCalls += intOf(meter?.toolCalls)
    for (const [key, usage] of Object.entries(meter?.byModel ?? {})) {
      const bucket = byModel[key] ?? (byModel[key] = emptyUsageTotals())
      addUsageTotals(bucket, usageTotalsOfMeter(usage))
    }
  }
  const summary = derivedUsage(totals)
  return {
    ...summary,
    toolCalls,
    byModel,
    cost: costOfByModel(runtime?.modelRouting, byModel),
  }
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
 * Pull token usage from the sessions service. Every known member session's
 * `assistant/message` events carry provider usage; scanning is incremental via
 * a per-session sequence watermark so each event is counted exactly once.
 * Buckets are disjoint (see usageOfRecord), and cached prompt tokens are kept
 * separate from fresh ones instead of inflating the uncached meter.
 */
function pullTokenUsage(runtime, state, rootSessionId) {
  const sessions = runtime.sessions
  const known = new Set([rootSessionId, ...(Array.isArray(state?.knownSessions) ? state.knownSessions : [])])
  const meters = []
  for (const sessionId of known) {
    let session
    try {
      session = sessions === undefined || sessions === null || typeof sessions.get !== 'function'
        ? undefined
        : sessions.get(sessionId)
    } catch {
      session = undefined
    }
    const cache = runtime.tokenCache.get(sessionId) ?? emptyMeter()
    if (session === undefined || session === null) {
      // A retired/cold session may no longer be readable; its persisted meter
      // still counts toward the pipeline budget.
      cache.live = false
      meters.push(cache)
      continue
    }
    cache.live = true
    let end = Number(session.seq)
    if (!Number.isFinite(end)) end = cache.seq
    if (end > cache.seq && typeof session.snapshotEvents === 'function') {
      let events = []
      try {
        events = session.snapshotEvents(cache.seq, end) ?? []
      } catch {
        events = []
      }
      const digest = cache.digest ?? {
        startedAt: null, toolCalls: 0, ...emptyUsageTotals(), byModel: {}, text: null, tools: {},
      }
      for (const event of events) {
        const type = event?.type
        if (type === 'turn/start') {
          digest.startedAt = Number(event.time) || null
          digest.toolCalls = 0
          for (const key of Object.keys(emptyUsageTotals())) digest[key] = 0
          digest.byModel = {}
          digest.text = null
          digest.tools = {}
          digest.active = true
          continue
        }
        if (type === 'assistant/message') {
          const usage = usageOfRecord(event.data?.usage ?? event.usage)
          if (usage.valid === true) {
            addUsageTotals(cache, usage)
            addUsageTotals(digest, usage)
            const route = routeOfMessage(event)
            if (route !== undefined) {
              const key = routeKeyOf(route.provider, route.model)
              addUsageTotals(cache.byModel[key] ?? (cache.byModel[key] = emptyUsageTotals()), usage)
              addUsageTotals(digest.byModel[key] ?? (digest.byModel[key] = emptyUsageTotals()), usage)
            }
          }
          const text = digestTextOf(event)
          if (text !== undefined) digest.text = text
        } else if (type === 'tool/call') {
          cache.toolCalls += 1
          digest.toolCalls += 1
          const name = textOf(event.data?.name)
          if (name !== undefined) digest.tools[name] = (digest.tools[name] ?? 0) + 1
        } else if (type === 'turn/end') {
          const last = derivedUsage(usageTotalsOfMeter(digest))
          const cost = costOfByModel(runtime.modelRouting, digest.byModel)
          cache.lastRun = {
            at: Number(event.time) || null,
            durationMs: digest.startedAt === null || Number(event.time) === undefined
              ? null
              : Math.max(0, Number(event.time) - digest.startedAt),
            toolCalls: digest.toolCalls,
            tokens: last.total,
            freshTokens: last.fresh,
            cacheReadTokens: last.cacheRead,
            inputTokens: last.input,
            outputTokens: last.output,
            cacheWriteTokens: last.cacheWrite,
            reasoningTokens: last.reasoning,
            cost: cost.cost,
            costIncomplete: cost.costIncomplete,
            pricedRoutes: cost.pricedRoutes,
            unpricedRoutes: cost.unpricedRoutes,
            currency: cost.currency,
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
    meters.push(cache)
  }
  if (runtime.syntheticMeters !== undefined && runtime.syntheticMeters.has(rootSessionId)) {
    meters.push(runtime.syntheticMeters.get(rootSessionId))
  }
  const summary = sumMeters(runtime, meters)
  // Legacy state written by older plugins only carried a collapsed total.
  // Preserve it as uncosted input so budgets do not shrink after an upgrade.
  const persistedTotal = intOf(state?.tokensUsed)
  const legacyTokens = Math.max(0, persistedTotal - summary.total)
  if (legacyTokens > 0) {
    // Pre-Phase-1 state only stored a collapsed total (input+cache mixed) and
    // no buckets. Keep it visible as `legacyTokensUsed`, but never charge it to
    // fresh input, the token bar, or a per-route price: doing that is exactly
    // what made a 96% cache-hit pipeline look like 1.4B fresh tokens.
    summary.total += legacyTokens
    summary.legacyTokens = legacyTokens
    summary.cost.costIncomplete = true
  }
  if (state !== undefined && state !== null) {
    let changed = false
    const assigned = {
      tokensUsed: summary.total,
      freshTokensUsed: summary.fresh,
      cacheReadTokensUsed: summary.cacheRead,
      cacheWriteTokensUsed: summary.cacheWrite,
      costUsed: summary.cost.cost,
      costIncomplete: summary.cost.costIncomplete,
      costCurrency: summary.cost.currency,
      toolCallsUsed: summary.toolCalls,
      legacyTokensUsed: summary.legacyTokens ?? 0,
      legacyUnbucketed: (summary.legacyTokens ?? 0) > 0,
    }
    for (const [key, value] of Object.entries(assigned)) {
      if (state[key] !== value) { state[key] = value; changed = true }
    }
    if (changed) markDirty(runtime)
  }
  return summary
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

/**
 * Full derived meter (total/fresh/cache/cost) for one pipeline root. The
 * previous `tokenTotal` number contract now returns the exact total tokens.
 */
function pipelineMeter(runtime, state, rootSessionId) {
  return pullTokenUsage(runtime, state, rootSessionId)
}

/** Tokens metered so far for one pipeline root (exact total, cache included). */
function tokenTotal(runtime, state, rootSessionId) {
  return pullTokenUsage(runtime, state, rootSessionId).total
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
      /** Last launch template key and the epoch the goal was actually dispatched. */
      template: null,
      goalDispatchedAt: null,
      budget: { maxTurns: 0, maxTokens: 0, maxToolCalls: 0, maxCost: 0, onExceeded: 'block' },
      turnsUsed: 0,
      tokensUsed: 0,
      freshTokensUsed: 0,
      cacheReadTokensUsed: 0,
      cacheWriteTokensUsed: 0,
      costUsed: 0,
      costIncomplete: false,
      costCurrency: 'USD',
      toolCallsUsed: 0,
      legacyTokensUsed: 0,
      legacyUnbucketed: false,
      /** Per-stage execution policy (VALIDATE can pin a read-only agent preset). */
      stagePolicies: {},
      /** Stage/role model overrides: { stage: { role|default: route } }. */
      modelPolicies: {},
      /** Frozen launch-time capability plan: base + per-agent requirements/route + assignments. */
      modelRequirements: null,
      /** Resolved route per member session, kept after the child goes cold. */
      memberRoutes: {},
      /** Semantic identity per recruited member (survives cold/restart). */
      memberMeta: {},
      /** Per-stage spawn counter backing `执行体 #N` fallback names. */
      spawnSeq: {},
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
    model: textOf(read(agent, 'status.model')),
    modelInfo: (() => {
      const info = read(agent, 'status.modelInfo')
      if (!isRecord(info)) return undefined
      return clean({
        provider: textOf(info.provider),
        model: textOf(info.model),
        reasoningEffort: textOf(info.reasoningEffort),
      })
    })(),
    // dsh/session is the authority on liveness: the agent projection can keep
    // lane=RUN after a subagent's turn ended (retired session), so member state
    // must clamp to the session's live flag instead of trusting a stale lane.
    live: session === undefined ? undefined : read(session, 'status.live') === true,
    pendingCount: pending.length + (approvalPending ? 1 : 0),
  }
}

const observationShare = new WeakMap()

function observeStore(hub) {
  if (hub?.syncing === true) {
    const hit = observationShare.get(hub)
    if (hit !== undefined && hit.pass === hub.syncPass) return hit.value
  }
  const value = scanStore(hub)
  if (hub?.syncing === true) observationShare.set(hub, { pass: hub.syncPass, value })
  return value
}

function scanStore(hub) {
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
    ...record.model === undefined ? {} : { model: record.model },
    ...record.modelInfo === undefined ? {} : { modelInfo: record.modelInfo },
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

/** Live roots plus persisted pipelines whose session is no longer live. */
function pipelineRootIds(runtime, observation) {
  const ids = []
  const seen = new Set()
  const consider = id => {
    if (typeof id !== 'string' || id === '' || seen.has(id)) return
    const record = recordFor(observation, id)
    if (!isTopLevelSession(record)) return
    seen.add(id)
    ids.push(id)
  }
  for (const id of topLevelSessionIds(observation)) consider(id)
  for (const id of observation.sessions.keys()) {
    if (runtime.pipelines.has(id) || runtime.pipes.has(id)) consider(id)
  }
  for (const id of runtime.pipelines.keys()) consider(id)
  for (const id of runtime.pipes.keys()) consider(id)
  return ids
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

/** Headless hosts never emit tools/execute; member session logs still record tool/call. */
function sessionToolRows(runtime, memberIds) {
  const sessions = runtime.sessions
  const starts = new Map()
  const completed = new Set()
  if (sessions === undefined || sessions === null || typeof sessions.get !== 'function') {
    return { running: [], completed: [] }
  }
  for (const sessionId of memberIds) {
    let session
    try { session = sessions.get(sessionId) } catch { session = undefined }
    if (session === undefined || session === null) continue
    let events = []
    try {
      const end = Number(session.seq)
      events = typeof session.snapshotEvents === 'function'
        ? (session.snapshotEvents(0, Number.isFinite(end) ? end : undefined) ?? [])
        : (Array.isArray(session.events) ? session.events : [])
    } catch {
      events = []
    }
    for (const event of events) {
      const data = event?.data !== null && typeof event?.data === 'object' ? event.data : {}
      if (event?.type === 'tool/call') {
        const callId = textOf(data.callId) ?? `${sessionId}:${event.seq ?? starts.size}`
        starts.set(callId, {
          seq: Number.isFinite(Number(event.seq)) ? Number(event.seq) : 0,
          entry: clean({
            sessionId,
            toolName: textOf(data.name) ?? null,
            phase: 'start',
            at: Number.isFinite(Number(event.time)) ? Number(event.time) : null,
            callId,
          }),
        })
      } else if (event?.type === 'tool/result') {
        const callId = textOf(data.callId) ?? textOf(data.message?.toolCallId)
        if (callId !== undefined) completed.add(callId)
      }
    }
  }
  const rows = [...starts.values()].sort((left, right) => left.seq - right.seq)
  return {
    running: rows.filter(row => !completed.has(row.entry.callId)),
    completed: rows.filter(row => completed.has(row.entry.callId)),
  }
}

function mergeToolRows(primary, extra) {
  const seen = new Set([...primary.running, ...primary.completed].map(row => row.entry.callId))
  return {
    running: [...primary.running, ...extra.running.filter(row => !seen.has(row.entry.callId))],
    completed: [...primary.completed, ...extra.completed.filter(row => !seen.has(row.entry.callId))],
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

/**
 * Normalize one tool-permission field. Accepts an array of names (or one
 * comma-separated string, which the UI sends for convenience); returns
 * `{ ok: true, value: string[] }` or `{ ok: false, message }`.
 */
function normalizeContractTools(value) {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string' ? [value] : undefined
  if (raw === undefined) return { ok: false, message: 'must be an array of tool names or a comma-separated string' }
  const names = []
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      return { ok: false, message: 'tool entries must be strings' }
    }
    for (const piece of entry.split(',')) {
      const name = piece.trim()
      if (name.length === 0) continue
      if (name.length > MAX_TOOL_NAME) {
        return { ok: false, message: `tool name exceeds ${MAX_TOOL_NAME} characters`, field: 'tool', maxLength: MAX_TOOL_NAME }
      }
      if (names.includes(name)) continue
      if (names.length >= MAX_CONTRACT_TOOLS) {
        return { ok: false, message: `more than ${MAX_CONTRACT_TOOLS} tools are not accepted`, field: 'tools', maxLength: MAX_CONTRACT_TOOLS }
      }
      names.push(name)
    }
  }
  return { ok: true, value: names }
}

/** One contract field rendered for prompts: text fields trim, tool fields join. */
function contractFieldText(contract, field) {
  if (contract === null || typeof contract !== 'object') return ''
  if (CONTRACT_TOOL_FIELDS.includes(field)) {
    const tools = Array.isArray(contract[field]) ? contract[field].filter(entry => typeof entry === 'string' && entry.trim() !== '') : []
    return tools.length === 0 ? '' : tools.join(', ')
  }
  const value = contract[field]
  return typeof value === 'string' ? value.trim() : ''
}

/** Render a stage contract as the prompt suffix `advance` appends. */
function formatContractText(contract) {
  if (contract === null || typeof contract !== 'object') return ''
  const lines = []
  for (const field of CONTRACT_FIELDS) {
    const value = contractFieldText(contract, field)
    if (value !== '') lines.push(`${field}: ${value}`)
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
  const currentMeter = pipelineMeter(runtime, state, rootSessionId)
  const maxCost = finiteNumberOr(state.budget?.maxCost, 0)
  const metersUsed = { turns: turnsUsed, tokens: currentMeter.fresh, tools: currentMeter.toolCalls, cost: currentMeter.cost.cost }
  const limits = {
    turns: maxTurns,
    tokens: Number(state.budget?.maxTokens) || 0,
    tools: Number(state.budget?.maxToolCalls) || 0,
    cost: maxCost,
  }
  const exhausted = ['turns', 'tokens', 'tools', 'cost'].find(kind => limits[kind] > 0 && metersUsed[kind] >= limits[kind])
  if (exhausted !== undefined) {
    const label = exhausted === 'turns' ? 'turn' : exhausted === 'tokens' ? 'fresh-token' : exhausted === 'tools' ? 'tool-call' : 'cost'
    const unit = exhausted === 'tokens' ? ' tokens' : exhausted === 'tools' ? ' calls' : ''
    const detail = `${label} budget is exhausted (${metersUsed[exhausted]}/${limits[exhausted]}${unit})`
    const budgetDetails = {
      maxTurns, maxTokens: limits.tokens, maxToolCalls: limits.tools, maxCost,
      turnsUsed: metersUsed.turns, tokensUsed: metersUsed.tokens, toolCallsUsed: metersUsed.tools, costUsed: metersUsed.cost,
      costIncomplete: currentMeter.cost.costIncomplete,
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

function truncateGlyphs(value, max) {
  const chars = Array.from(String(value ?? ''))
  return chars.length <= max ? chars.join('') : chars.slice(0, Math.max(1, max)).join('')
}

/** One-line instruction summary used in an auto-generated member name. */
function instructionSummary(instruction) {
  if (typeof instruction !== 'string' || instruction.trim() === '') return ''
  let text = instruction.replace(/\s+/g, ' ').trim()
  if (text === DEFAULT_RECRUIT_INSTRUCTION) return ''
  // Strip Host/framework role template prefixes so the name talks about work.
  text = text
    .replace(/^You are (?:the )?(?:EXECUTE|VALIDATE|ORCHESTRATE) stage\b[:.,\-\s]*/i, '')
    .replace(/^\[stage (?:role|contract)\]\s*/i, '')
    .replace(/^[-*\d.\s]+/, '')
    // File/absolute paths are context, not a semantic task name.
    .replace(/(?:[A-Za-z]:)?[\\/][^\s,，。;；]+/g, ' ')
    .replace(/\s+/g, ' ').trim()
  const first = text.split(/[。!?\n]/)[0].trim()
  return first !== '' ? first : text
}

/**
 * Semantic member name: explicit > role+instruction, else stage/sequence/round.
 * Examples: `前端 · 排查帧率瓶颈`, `编码 · 补齐碰撞间隔`, `只读验收 · R1`,
 * `执行体 #1 · coding`. Always <= 14 glyphs and never a raw role template.
 */
function isRoleTemplatePlaceholder(value) {
  if (typeof value !== 'string') return false
  const text = value.trim()
  return /^You are (?:the )?(?:EXECUTE|VALIDATE|ORCHESTRATE) stage\b/i.test(text)
    || /^\[stage (?:role|contract)\]/i.test(text)
    || /^你(?:是|负责)(?:执行体|验证体|编排)(?:阶段)?[，,。:：]?$/.test(text)
}

/** Strip role templates/paths and normalize an explicit member title. */
function sanitizeSemanticTitle(value) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/^You are (?:the )?(?:EXECUTE|VALIDATE|ORCHESTRATE) stage\b[:.,\-\s]*/i, '')
    .replace(/^You are (?:the )?[A-Za-z ]{0,40}(?:stage|agent)[^.]*\.?\s*/i, '')
    .replace(/^你(?:是|负责)[^，,。:：]{0,30}[，,。:：]\s*/i, '')
    .replace(/\s+of the pipeline rooted at\s+[0-9a-f-]+[.!]?\s*$/i, '')
    .replace(/(?:[A-Za-z]:)?[\\/][^\s,，。;；]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Semantic member name: explicit > role+instruction, else stage/sequence/round.
 * Examples: `前端 · 排查帧率瓶颈`, `编码 · 补齐碰撞间隔`, `只读验收 · R1`,
 * `编码 · 按R1返修 (R2)`, `执行体 #1 · coding`. Always <= 16 glyphs.
 */
function displayNameOf({ explicit, stage, role, instruction, round, spawnSeq, continuation } = {}) {
  const cleanExplicit = sanitizeSemanticTitle(explicit)
  if (cleanExplicit !== '') return truncateGlyphs(cleanExplicit, DISPLAY_NAME_MAX)
  const roleKey = typeof role === 'string' && role.trim() !== '' ? role.trim().toLowerCase() : 'default'
  const roundNumber = Math.max(1, intOf(round, 1))
  const base = STAGE_BASE_LABELS[stage] ?? stage
  const prefix = stage === 'VALIDATE' ? '只读验收' : (ROLE_LABELS[roleKey] ?? base)
  if (continuation === true && roundNumber > 1) {
    const suffix = ` (R${roundNumber})`
    const summary = `按R${roundNumber - 1}返修`
    const room = Math.max(2, DISPLAY_NAME_MAX - Array.from(prefix).length - Array.from(suffix).length - 3)
    return `${prefix} · ${truncateGlyphs(summary, room)}${suffix}`
  }
  const summary = instructionSummary(instruction)
  if (summary !== '') {
    const room = Math.max(3, DISPLAY_NAME_MAX - Array.from(prefix).length - 3)
    return `${prefix} · ${truncateGlyphs(summary, room)}`
  }
  if (stage === 'VALIDATE') return `只读验收 · R${roundNumber}`
  return `${base} #${Math.max(1, intOf(spawnSeq, 1))} · ${roleKey}`
}

/** Ensure the same pipeline never displays two members with one name. */
function uniqueDisplayName(state, candidate, spawnSeq) {
  const base = truncateGlyphs(candidate, DISPLAY_NAME_MAX)
  const taken = new Set(Object.values(state.memberMeta ?? {}).map(meta => textOf(meta?.displayName)).filter(Boolean))
  if (!taken.has(base)) return base
  const suffix = ` #${Math.max(1, intOf(spawnSeq, 1))}`
  const room = Math.max(2, DISPLAY_NAME_MAX - Array.from(suffix).length)
  const next = `${truncateGlyphs(base, room)}${suffix}`
  if (!taken.has(next)) return next
  return truncateGlyphs(`${base} #${Math.max(1, intOf(spawnSeq, 1))}`, DISPLAY_NAME_MAX)
}

function normalizeMemberMeta(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const displayName = textOf(raw.displayName)
  if (displayName === undefined) return undefined
  return {
    displayName: truncateGlyphs(displayName.replace(/\s+/g, ' ').trim(), DISPLAY_NAME_MAX),
    ...textOf(raw.role) === undefined ? {} : { role: textOf(raw.role) },
    lineage: textOf(raw.lineage) === 'assigned' ? 'assigned' : 'child',
    ...textOf(raw.modelRoute) === undefined ? {} : { modelRoute: textOf(raw.modelRoute).slice(0, 160) },
    spawnSeq: Math.max(1, intOf(raw.spawnSeq, 1)),
    round: Math.max(1, intOf(raw.round, 1)),
    ...Number.isFinite(Number(raw.at)) ? { at: Number(raw.at) } : {},
    ...raw.deliverySummary !== null && typeof raw.deliverySummary === 'object'
      ? {
        deliverySummary: clean({
          at: Number.isFinite(Number(raw.deliverySummary.at)) ? Number(raw.deliverySummary.at) : null,
          stopReason: textOf(raw.deliverySummary.stopReason) ?? 'unknown',
          text: typeof raw.deliverySummary.text === 'string' ? raw.deliverySummary.text.slice(0, 240) : '',
        }),
      }
      : {},
  }
}

/**
 * Prompt text for a recruited stage member. The concrete instruction comes
 * FIRST (the Host title generator reads the first user line); the fixed role
 * template only follows the real context, so newly spawned tabs are not all
 * named `You are the EXECUTE stage ...`.
 */
function recruitPromptText(runtime, rootSessionId, stage, instruction, binding) {
  const state = ensurePipelineState(runtime, rootSessionId)
  const lines = [instruction]
  const contract = formatContractText(state.contracts?.[stage])
  if (contract !== '') lines.push('', contract)
  const pipe = runtime.pipes.get(rootSessionId)
  const pending = (pipe?.messages ?? []).filter(message => message.to === stage && message.delivered !== true)
  if (pending.length > 0) {
    lines.push('', '[unread stage messages]')
    for (const message of pending) lines.push(`- ${message.from} → ${stage}: ${message.text}`)
  }
  if (binding !== undefined) {
    lines.push(
      '',
      '[model requirement mapping]',
      `- agent: ${stage}`,
      `- role: ${binding.role ?? 'default'}`,
      `- frozen required capabilities: ${requirementsDescribe(binding.requirements)}`,
      `- assigned route: ${routeLabelOf(binding.route)} (${binding.source})`,
    )
  }
  lines.push('', `[stage role] You are the ${stage} stage of the pipeline rooted at ${rootSessionId}.`)
  return lines.join('\n')
}

function normalizeRouteCandidate(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const provider = textOf(raw.provider)
  const model = textOf(raw.model)
  if (provider === undefined || model === undefined) return undefined
  return {
    provider,
    model,
    ...textOf(raw.reasoningEffort) === undefined ? {} : { reasoningEffort: textOf(raw.reasoningEffort) },
  }
}

/** Role-specific additional routes persisted on a pipeline policy. */
function policyRouteCandidates(state, stage, role) {
  const byRole = state.modelPolicies?.[stage]
  if (byRole === null || typeof byRole !== 'object') return []
  const keys = [role === undefined ? 'default' : role, 'default']
  const routes = []
  for (const key of [...new Set(keys)]) {
    const policy = byRole[key]
    if (policy === null || typeof policy !== 'object') continue
    const route = normalizeRouteCandidate(policy)
    if (route !== undefined) routes.push(route)
    for (const fallback of Array.isArray(policy.fallback) ? policy.fallback : []) {
      const candidate = normalizeRouteCandidate(fallback)
      if (candidate !== undefined) routes.push(candidate)
    }
  }
  return routes
}

function roleNeedsVision(role, requires) {
  const normalized = textOf(role)?.toLowerCase()
  if (normalized === 'frontend' || normalized === 'art' || normalized === 'vision' || normalized === 'design') return true
  return Array.isArray(requires) && requires.map(item => String(item).toLowerCase()).includes('vision')
}

function routeVisionCapability(runtime, route) {
  const entry = configuredModel(runtime.modelRouting, route.provider, route.model)
  return entry !== undefined && entry.supportsVision === true
}

/**
 * Check one configured route against a requirement document. Missing profile
 * classification or missing grade evidence fails closed: unknown is never
 * treated as capable.
 */
function routeSatisfiesRequirements(runtime, route, requirements) {
  const req = canonicalRequirements(requirements)
  const entry = route === undefined ? undefined : configuredModel(runtime.modelRouting, route.provider, route.model)
  if (requirementsEmpty(req)) return { ok: true, reasons: [], supportsVision: entry?.supportsVision === true }
  if (entry === undefined) return { ok: false, reasons: ['unclassified'], supportsVision: false }
  const reasons = []
  if (req.multimodal === true && entry.multimodal !== true) reasons.push('multimodal')
  for (const key of MODALITY_KEYS) {
    if (req.modalities[key] === true && entry.modalities?.[key] !== true) reasons.push(key)
  }
  for (const [dimension, min] of Object.entries(req.grades)) {
    const value = entry.grades?.[dimension]
    if (!Number.isInteger(value) || value < min) reasons.push(`${dimension}>=${min}`)
  }
  return { ok: reasons.length === 0, reasons, supportsVision: entry.supportsVision === true }
}

function requirementFailure(requirements, prefix, stage, role, tried, code = 'PRECONDITION_FAILED') {
  const description = requirementsDescribe(requirements)
  const visionNote = requirements.modalities.image === true ? ' (vision-capable model required)' : ''
  return {
    ok: false,
    code,
    message: `${prefix} [${description}]${visionNote}; refusing to downgrade to a text-only/unclassified model or silently bypass an explicit choice`,
    details: {
      stage,
      role: role ?? null,
      requirements,
      requirementsText: description,
      visionRequired: requirements.modalities.image === true,
      tried,
    },
  }
}

/**
 * Lowest-precedence plan resolution: policy candidates first, then the profile
 * role matrix, then inheritance only when no capability is required. A policy
 * with candidates that all miss the bar is a hard error, never bypassed to the
 * profile matrix behind the operator's back.
 */
function resolveRequirementRoute(runtime, state, stage, role, requirements) {
  const req = canonicalRequirements(requirements)
  const groups = [
    { source: 'pipeline-policy', routes: policyRouteCandidates(state, stage, role) },
    { source: 'profile', routes: configuredRoutes(runtime.modelRouting, stage, role) },
  ]
  const tried = []
  for (const group of groups) {
    if (group.routes.length === 0) continue
    for (const route of group.routes) {
      const check = routeSatisfiesRequirements(runtime, route, req)
      tried.push({
        ...route,
        source: group.source,
        supportsVision: check.supportsVision,
        satisfied: check.ok,
        reasons: check.reasons,
      })
      if (check.ok === true) {
        return {
          ok: true,
          route,
          source: group.source,
          satisfied: true,
          role: role ?? null,
          requirements: req,
          requirementsText: requirementsDescribe(req),
          supportsVision: check.supportsVision,
          tried,
        }
      }
    }
    if (group.source === 'pipeline-policy') {
      return requirementFailure(req, 'the pipeline model policy has no candidate satisfying the required capabilities', stage, role, tried)
    }
  }
  if (requirementsEmpty(req)) {
    return {
      ok: true,
      route: undefined,
      source: 'inherit',
      satisfied: true,
      role: role ?? null,
      requirements: req,
      requirementsText: 'none',
      supportsVision: false,
      tried,
    }
  }
  return requirementFailure(
    req,
    `role "${role ?? 'task'}" requires capabilities`,
    stage,
    role,
    tried,
  )
}

/**
 * Resolve one recruit route with the mandated precedence:
 * recruit explicit > pipeline stage/role policy > profile role matrix >
 * agent-default inheritance. Requirements (frozen launch minimums + role
 * defaults + explicit recruit additions) are strict: a route that cannot prove
 * every minimum NEVER silently downgrades to a weaker/unknown model.
 */
function resolveRecruitRoute(runtime, state, stage, options, requirementsInput) {
  const planAgent = state.modelRequirements?.agents?.[stage]
  const role = textOf(options?.role) ?? textOf(planAgent?.role)
  const requirements = mergeRequirements(
    requirementsInput,
    planAgent?.requirements,
    requirementsFromRequires(options?.requires),
    roleDefaultRequirements(role),
  )
  const explicit = normalizeRouteCandidate(options?.agentOptions)
    ?? normalizeRouteCandidate({ provider: options?.provider, model: options?.model, reasoningEffort: options?.reasoningEffort })
  if (explicit !== undefined) {
    const check = routeSatisfiesRequirements(runtime, explicit, requirements)
    const tried = [{
      ...explicit,
      source: 'recruit',
      supportsVision: check.supportsVision,
      satisfied: check.ok,
      reasons: check.reasons,
    }]
    if (check.ok === true) {
      return {
        ok: true,
        route: explicit,
        source: 'recruit',
        satisfied: true,
        role: role ?? null,
        requirements,
        requirementsText: requirementsDescribe(requirements),
        supportsVision: check.supportsVision,
        tried,
      }
    }
    return requirementFailure(
      requirements,
      `the explicit recruit route ${routeKeyOf(explicit.provider, explicit.model)} does not satisfy the frozen requirements`,
      stage,
      role,
      tried,
    )
  }
  const resolved = resolveRequirementRoute(runtime, state, stage, role, requirements)
  if (resolved.ok !== true) return resolved
  return {
    ...resolved,
    supportsVision: resolved.route === undefined
      ? false
      : routeVisionCapability(runtime, resolved.route),
  }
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
  const currentMeter = pipelineMeter(runtime, state, rootSessionId)
  const tokensUsedNow = currentMeter.fresh
  const maxTokens = Number(state.budget?.maxTokens) || 0
  const toolCallsUsedNow = currentMeter.toolCalls
  const maxToolCalls = Number(state.budget?.maxToolCalls) || 0
  const maxCost = finiteNumberOr(state.budget?.maxCost, 0)
  if (maxTurns > 0 && turnsUsed >= maxTurns) {
    return { ok: false, code: 'CONFLICT', message: `the pipeline turn budget is exhausted (${turnsUsed}/${maxTurns}); raise maxTurns with set_budget or terminate`, details: { maxTurns, turnsUsed } }
  }
  if (maxTokens > 0 && tokensUsedNow >= maxTokens) {
    return { ok: false, code: 'CONFLICT', message: `the pipeline fresh-token budget is exhausted (${tokensUsedNow}/${maxTokens}); cache reads are not charged twice, raise maxTokens with set_budget or terminate`, details: { maxTokens, freshTokensUsed: tokensUsedNow, cacheReadTokensUsed: currentMeter.cacheRead } }
  }
  if (maxToolCalls > 0 && toolCallsUsedNow >= maxToolCalls) {
    return { ok: false, code: 'CONFLICT', message: `the pipeline tool-call budget is exhausted (${toolCallsUsedNow}/${maxToolCalls}); raise maxToolCalls with set_budget or terminate`, details: { maxToolCalls, toolCallsUsed: toolCallsUsedNow } }
  }
  if (maxCost > 0 && currentMeter.cost.cost >= maxCost) {
    return { ok: false, code: 'CONFLICT', message: `the pipeline cost budget is exhausted (${currentMeter.cost.cost}/${maxCost} ${currentMeter.cost.currency}); raise maxCost with set_budget or terminate`, details: { maxCost, costUsed: currentMeter.cost.cost, costIncomplete: currentMeter.cost.costIncomplete } }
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
  const requestedTitle = textOf(options.title) ?? textOf(options.displayName)
  if (requestedTitle !== undefined && isRoleTemplatePlaceholder(requestedTitle)) {
    return {
      ok: false,
      code: 'INVALID_ARGUMENT',
      message: 'title must be a semantic task name, not a role-template placeholder',
      details: { stage, rejectedTitle: requestedTitle.slice(0, 120) },
    }
  }
  const instruction = typeof options.instruction === 'string' && options.instruction.trim().length > 0
    ? options.instruction.trim()
    : DEFAULT_RECRUIT_INSTRUCTION
  state.spawnSeq = state.spawnSeq ?? {}
  const spawnSeq = Math.max(1, intOf(state.spawnSeq[stage]) + 1)
  const round = Math.max(1, intOf(state.validation?.round) + 1)
  const continuation = options.drainPipe === true
  const baseName = displayNameOf({
    explicit: requestedTitle, stage, role: options.role, instruction, round, spawnSeq, continuation,
  })
  const displayName = uniqueDisplayName(state, baseName, spawnSeq)
  // Host activation names must stay unique across pipelines that share the
  // same subagent registry; include a short root fingerprint so two pipelines
  // can both spawn pm-execute-1 / pm-validate-1 without colliding.
  const rootKey = String(rootSessionId).replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'root'
  // Resolve the model route BEFORE rendering the prompt so the agent receives
  // the concrete requirement -> route mapping that actually governs it.
  const routed = resolveRecruitRoute(runtime, state, stage, options, options.requirements)
  if (routed.ok !== true) return routed
  const prompt = recruitPromptText(runtime, rootSessionId, stage, instruction, {
    role: routed.role,
    requirements: routed.requirements,
    route: routed.route,
    source: routed.source,
  })
  // Snapshot exactly the unread messages that made it into this prompt; a
  // message arriving during activation must stay unread for the next turn.
  const drainedSeqs = options.drainPipe === true
    ? new Set((runtime.pipes.get(rootSessionId)?.messages ?? [])
      .filter(message => message.to === stage && message.delivered !== true)
      .map(message => message.seq))
    : null
  // A stage policy can pin a read-only agent preset for VALIDATE recruits; an
  // explicit recruit preset wins over the persisted policy.
  const requestedPreset = textOf(options.preset) ?? textOf(state.stagePolicies?.[stage]?.preset)
  const route = routed.route
  const startRecruit = async presetId => {
    const signal = new AbortController().signal
    return subagents.startActivation({
      provider: typeof options.provider === 'string' && options.provider.trim() !== '' ? options.provider : 'spawn',
      // `name` is the model-facing slug; `label` is the durable short label.
      // `title`/displayName is additionally applied through sessionTitle.rename.
      name: `pm-${stage.toLowerCase()}-${rootKey}-${spawnSeq}`,
      label: displayName,
      // startActivation takes ContentBlock[], exactly like a model message.
      prompt: [{ type: 'text', text: prompt }],
      parent,
      signal,
      delivery: 'caller',
      ...presetId === undefined ? {} : { agentPreset: presetId },
      // Route fields only. `maxTokens` on agentOptions is a per-model-request
      // completion cap, so pipeline budgets must never be forwarded here.
      ...route === undefined ? {} : { agentOptions: { ...route } },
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
  // Host supports a durable label and SessionTitleService.rename(); apply the
  // semantic title explicitly so the session list and every PM surface agree.
  try {
    const sessionStore = serviceOf(env.ctx, 'sessions')
    const titleService = serviceOf(env.ctx, 'sessionTitle')
    const childSession = sessionStore?.get?.(childId)
    if (childSession !== undefined && typeof titleService?.rename === 'function') {
      titleService.rename(childSession, displayName)
    }
  } catch (error) {
    warnings.push(`session title rename was not applied: ${String(error?.message ?? error)}`)
  }
  // delivery='caller' deliberately does not inject the full child output into
  // the root model. PM still captures a compact durable delivery receipt and
  // queues it on the pipe so the orchestrator/operator receives the handoff.
  try {
    activation?.result?.then?.(result => {
      const output = Array.isArray(result?.output)
        ? result.output.filter(block => block?.type === 'text').map(block => String(block.text ?? '')).join(' ').trim()
        : ''
      const summaryText = output.replace(/\s+/g, ' ').slice(0, 240)
      const meta = state.memberMeta?.[childId]
      if (meta !== undefined) {
        meta.deliverySummary = {
          at: runtime.now(),
          stopReason: textOf(result?.stopReason) ?? 'unknown',
          text: summaryText,
        }
        touchPipeline(runtime, state)
      }
      if (summaryText !== '') {
        const receipt = `[交付摘要] ${displayName}: ${summaryText}`
        try {
          appendPipeMessage(runtime, rootSessionId, {
            from: stage,
            to: 'ORCHESTRATE',
            text: receipt,
          })
        } catch { /* best effort receipt */ }
        persistNow(runtime)
        // caller delivery intentionally does not inject the full child output
        // into the root model; send a compact one-line handoff so ORCHESTRATE
        // can decide the next recruit/validate step.
        try {
          const controller = env.controller
          if (controller !== undefined && typeof controller.prompt === 'function') {
            controller.prompt({
              requestId: randomUUID(),
              sessionId: rootSessionId,
              mode: 'queue',
              content: [{
                type: 'text',
                text: `[子会话交付] ${displayName}（${stage}，${textOf(result?.stopReason) ?? 'completed'}）已结束。${summaryText} 请按阶段契约派发独立 VALIDATE，或按 send_back 清单续派 EXECUTE。`,
              }],
            }, new AbortController().signal).catch(() => {})
          }
        } catch { /* handoff notice is best effort */ }
      }
    }, () => {})
  } catch { /* result capture is best effort */ }
  // Continuation mode: the recruit prompt already carried the stage contract
  // and all unread messages. Mark them delivered ONLY after the spawn succeeded,
  // so a failed activation cannot lose messages (and a success cannot double
  // deliver them later).
  const drained = []
  if (drainedSeqs !== null) {
    const pipe = runtime.pipes.get(rootSessionId)
    for (const message of pipe?.messages ?? []) {
      if (message.to !== stage || message.delivered === true || !drainedSeqs.has(message.seq)) continue
      message.delivered = true
      message.deliveredAt = runtime.now()
      drained.push(message.seq)
    }
    if (drained.length > 0) touchPipeline(runtime, ensurePipelineState(runtime, rootSessionId))
  }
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
  state.memberRoutes = state.memberRoutes ?? {}
  state.memberRoutes[childId] = route === undefined
    ? { provider: 'inherit', model: 'inherit', source: routed.source, at: runtime.now() }
    : { ...route, source: routed.source, at: runtime.now() }
  if (state.modelRequirements !== undefined && state.modelRequirements !== null) {
    state.modelRequirements.assignments = state.modelRequirements.assignments ?? {}
    state.modelRequirements.assignments[childId] = {
      sessionId: childId,
      stage,
      role: routed.role ?? 'default',
      requirements: routed.requirements,
      requirementsText: requirementsDescribe(routed.requirements),
      route: route ?? null,
      source: routed.source,
      at: runtime.now(),
    }
  }
  state.spawnSeq[stage] = spawnSeq
  state.memberMeta = state.memberMeta ?? {}
  state.memberMeta[childId] = {
    displayName,
    ...routed.role === undefined ? {} : { role: routed.role },
    lineage: 'child',
    ...route === undefined ? { modelRoute: 'inherit' } : { modelRoute: routeKeyOf(route.provider, route.model) },
    spawnSeq,
    round,
    at: runtime.now(),
  }
  touchPipeline(runtime, state)
  return {
    ok: true,
    recruited: {
      sessionId: childId,
      stage,
      preset: requestedPreset ?? null,
      displayName,
      title: displayName,
      lineage: 'child',
      spawnSeq,
      round,
      drained,
      role: routed.role ?? null,
      requirements: routed.requirements,
      requirementsText: requirementsDescribe(routed.requirements),
      ...route === undefined ? {} : { model: routeKeyOf(route.provider, route.model), provider: route.provider, modelId: route.model },
      modelSource: routed.source,
    },
    prompt,
    ...warnings.length === 0 ? {} : { warnings },
  }
}

/** Snapshot/restore the fields a failed launch must leave untouched. */
function launchStateSnapshot(state) {
  return {
    goal: state.goal,
    template: state.template,
    goalDispatchedAt: state.goalDispatchedAt,
    updatedAt: state.updatedAt,
    contracts: JSON.parse(JSON.stringify(state.contracts ?? {})),
    modelRequirements: JSON.parse(JSON.stringify(state.modelRequirements ?? null)),
  }
}

function restoreLaunchState(state, snapshot) {
  state.goal = snapshot.goal
  state.template = snapshot.template
  state.goalDispatchedAt = snapshot.goalDispatchedAt
  state.updatedAt = snapshot.updatedAt
  state.contracts = snapshot.contracts
  state.modelRequirements = snapshot.modelRequirements
}

/** UI-facing template capability defaults; contracts stay server-owned. */
function launchTemplatesCatalog() {
  const templates = {}
  for (const [key, template] of Object.entries(LAUNCH_TEMPLATES)) {
    templates[key] = {
      key,
      role: template.role,
      requires: [...(template.requires ?? [])],
      description: template.description,
      requirements: template.requirements ?? null,
    }
  }
  return templates
}

/** Profile capability catalogue exposed read-only to the panel. */
function modelCatalogOf(runtime) {
  const routing = runtime.modelRouting ?? {}
  const models = Object.entries(routing.models ?? {})
    .map(([routeKey, entry]) => ({
      routeKey,
      provider: entry.provider,
      model: entry.model,
      supportsVision: entry.supportsVision === true,
      multimodal: entry.multimodal === true,
      modalities: { ...entry.modalities },
      grades: { ...entry.grades },
      priced: entry.priced === true,
    }))
    .sort((left, right) => left.routeKey.localeCompare(right.routeKey))
  return { currency: routing.currency ?? 'USD', models, roles: routing.roles ?? {} }
}

/** A profile that declares any grade is treated as capability-graded. */
function routingHasGradedModels(runtime) {
  return Object.values(runtime?.modelRouting?.models ?? {})
    .some(entry => entry !== null && typeof entry === 'object' && Object.keys(entry.grades ?? {}).length > 0)
}

/**
 * Build and resolve the launch-time model plan. Requirements are FROZEN here:
 * every later recruit, policy change and manual switch is checked against these
 * documents. Existing pipelines relaunched keep prior member assignments as
 * history; the new plan replaces stage agents.
 */
function buildLaunchModelPlan(runtime, state, templateKey, mode, options) {
  const template = templateKey === null || templateKey === undefined ? undefined : LAUNCH_TEMPLATES[templateKey]
  let explicitRequirements
  if (options.requirements !== undefined) {
    const parsed = normalizeRequirementInput(options.requirements)
    if (parsed.ok !== true) {
      return { ok: false, code: 'INVALID_ARGUMENT', message: `requirements: ${parsed.message}`, details: { requirements: options.requirements } }
    }
    explicitRequirements = parsed.requirements
  }
  // Template grade defaults always apply to graded profiles; the explicit
  // requirements document is what lets an ungraded legacy profile opt in.
  const templateDefaultsApplied = options.requirements !== undefined || routingHasGradedModels(runtime)
  const base = mergeRequirements(
    explicitRequirements,
    requirementsFromRequires(options.requires),
    requirementsFromRequires(template?.requires),
  )
  const plan = {
    at: runtime.now(),
    template: templateKey ?? null,
    mode,
    templateDefaultsApplied,
    base,
    agents: {},
    assignments: JSON.parse(JSON.stringify(state.modelRequirements?.assignments ?? {})),
  }
  for (const stage of ['EXECUTE', 'VALIDATE']) {
    const role = stage === 'EXECUTE'
      ? (textOf(options.role) ?? textOf(template?.role) ?? 'default')
      : (textOf(template?.role) ?? 'default')
    const requirements = mergeRequirements(
      base,
      templateDefaultsApplied ? template?.requirements?.[stage] : undefined,
      roleDefaultRequirements(role),
    )
    const resolved = resolveRequirementRoute(runtime, state, stage, role, requirements)
    if (resolved.ok !== true) return resolved
    plan.agents[stage] = {
      role,
      requirements: resolved.requirements,
      requirementsText: requirementsDescribe(resolved.requirements),
      route: resolved.route ?? null,
      source: resolved.source,
    }
  }
  return { ok: true, plan }
}

/** Restore-time validation of a persisted model plan (best effort). */
function normalizeModelRequirementsPlan(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const baseParsed = normalizeRequirementInput(raw.base)
  if (baseParsed.ok !== true) return undefined
  const agents = {}
  for (const stage of ['EXECUTE', 'VALIDATE']) {
    const agent = raw.agents?.[stage]
    if (agent === null || typeof agent !== 'object' || Array.isArray(agent)) continue
    const parsed = normalizeRequirementInput(agent.requirements)
    if (parsed.ok !== true) continue
    const route = normalizeRouteCandidate(agent.route) ?? null
    agents[stage] = {
      role: textOf(agent.role) ?? 'default',
      requirements: parsed.requirements,
      requirementsText: requirementsDescribe(parsed.requirements),
      route,
      source: textOf(agent.source) ?? (route === null ? 'inherit' : 'profile'),
    }
  }
  if (Object.keys(agents).length === 0) return undefined
  const assignments = {}
  if (raw.assignments !== null && typeof raw.assignments === 'object' && !Array.isArray(raw.assignments)) {
    for (const [sessionId, assignment] of Object.entries(raw.assignments)) {
      if (typeof sessionId !== 'string' || sessionId === '') continue
      if (assignment === null || typeof assignment !== 'object' || Array.isArray(assignment)) continue
      const stage = stageOf(assignment.stage)
      if (stage === undefined || !ASSIGNABLE_STAGES.includes(stage)) continue
      const parsed = normalizeRequirementInput(assignment.requirements)
      if (parsed.ok !== true) continue
      const route = normalizeRouteCandidate(assignment.route) ?? null
      assignments[sessionId] = {
        sessionId,
        stage,
        role: textOf(assignment.role) ?? 'default',
        requirements: parsed.requirements,
        requirementsText: requirementsDescribe(parsed.requirements),
        route,
        source: textOf(assignment.source) ?? 'profile',
        at: Number.isFinite(Number(assignment.at)) ? Number(assignment.at) : intOf(raw.at),
      }
    }
  }
  return {
    at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : 0,
    template: typeof raw.template === 'string' && LAUNCH_TEMPLATES[raw.template] !== undefined ? raw.template : null,
    mode: raw.mode === 'direct' ? 'direct' : 'orchestrate',
    templateDefaultsApplied: raw.templateDefaultsApplied === true,
    base: baseParsed.requirements,
    agents,
    assignments,
  }
}

/**
 * Preflight for `launch`: read-only checks BEFORE any goal/contract mutation.
 * Returns an envelope on failure, or the prepared execution context.
 */
function launchPreflight(runtime, env, hub, rootSessionId, mode, options) {
  if (runtime.disposed === true) return { ok: false, code: 'NOT_SUPPORTED', message: 'the pipeline runtime was disposed' }
  const state = ensurePipelineState(runtime, rootSessionId)
  if (state.terminated === true) {
    return { ok: false, code: 'CONFLICT', message: 'the pipeline is terminated; launch is closed', details: { terminatedReason: state.terminatedReason ?? null } }
  }
  if (state.paused === true) {
    return { ok: false, code: 'CONFLICT', message: 'the pipeline is paused; resume it before launching', details: { paused: true, pausedReason: state.pausedReason ?? null } }
  }
  const meter = pipelineMeter(runtime, state, rootSessionId)
  const maxTurns = Number(state.budget?.maxTurns) || 0
  const maxTokens = Number(state.budget?.maxTokens) || 0
  const maxToolCalls = Number(state.budget?.maxToolCalls) || 0
  const maxCost = finiteNumberOr(state.budget?.maxCost, 0)
  if (maxTurns > 0 && (Number(state.turnsUsed) || 0) >= maxTurns) {
    return { ok: false, code: 'CONFLICT', message: `the pipeline turn budget is exhausted (${Number(state.turnsUsed) || 0}/${maxTurns}); raise maxTurns with set_budget or terminate` }
  }
  if (maxTokens > 0 && meter.fresh >= maxTokens) {
    return { ok: false, code: 'CONFLICT', message: `the pipeline fresh-token budget is exhausted (${meter.fresh}/${maxTokens}); raise maxTokens with set_budget or terminate` }
  }
  if (maxToolCalls > 0 && meter.toolCalls >= maxToolCalls) {
    return { ok: false, code: 'CONFLICT', message: `the pipeline tool-call budget is exhausted (${meter.toolCalls}/${maxToolCalls}); raise maxToolCalls with set_budget or terminate` }
  }
  if (maxCost > 0 && meter.cost.cost >= maxCost) {
    return { ok: false, code: 'CONFLICT', message: `the pipeline cost budget is exhausted (${meter.cost.cost}/${maxCost} ${meter.cost.currency}); raise maxCost with set_budget or terminate` }
  }
  const observation = observeStore(hub)
  if (!observation.liveSessions.has(rootSessionId)) {
    return { ok: false, code: 'CONFLICT', message: 'the pipeline root session is not live; open its conversation before launching', details: { rootSessionId } }
  }
  const parent = env.agents?.get?.(rootSessionId)
  if (parent === undefined) {
    return { ok: false, code: 'CONFLICT', message: 'the pipeline root session is not live; open its conversation before launching', details: { rootSessionId } }
  }
  const rootLane = textOf(read(observation.agents.get(rootSessionId), 'status.lane')) ?? textOf(read(parent, 'status.lane'))
  if (rootLane === 'RUN' || rootLane === 'APPROVE') {
    return { ok: false, code: 'CONFLICT', message: `the root session is busy (${rootLane}); wait for its current turn or approval before launching`, details: { rootSessionId, lane: rootLane } }
  }
  // Resolve the capability plan up front: an unsatisfiable frozen requirement
  // or an explicit route that misses the bar fails BEFORE any goal/contract
  // mutation, in both direct and orchestrate modes.
  const planned = buildLaunchModelPlan(runtime, state, options.templateKey ?? null, mode, options)
  if (planned.ok !== true) return planned
  if (mode === 'direct') {
    const subagents = serviceOf(env.ctx, 'subagents')
    if (subagents === undefined || typeof subagents.startActivation !== 'function') {
      return { ok: false, code: 'NOT_SUPPORTED', message: 'the subagent service is not mounted; direct launch is unavailable' }
    }
    return {
      ok: true,
      state,
      parent,
      observation,
      route: planned.plan.agents.EXECUTE.route ?? undefined,
      routeSource: planned.plan.agents.EXECUTE.source,
      subagents,
      modelPlan: planned.plan,
    }
  }
  if (env.controller === undefined || typeof env.controller.prompt !== 'function') {
    return { ok: false, code: 'NOT_SUPPORTED', message: 'the Host session controller is not mounted; orchestrate launch is unavailable' }
  }
  return { ok: true, state, parent, observation, modelPlan: planned.plan }
}

/** Fill ONLY empty EXECUTE/VALIDATE contract fields from a launch template. */
function applyLaunchTemplate(state, templateKey, at) {
  const template = templateKey === null || templateKey === undefined ? undefined : LAUNCH_TEMPLATES[templateKey]
  if (template === undefined) return []
  const filled = []
  for (const [stage, defaults] of Object.entries(template.contracts)) {
    const current = state.contracts?.[stage] ?? {}
    const next = { ...current }
    let touched = false
    for (const field of CONTRACT_TEXT_FIELDS) {
      if (typeof next[field] === 'string' && next[field].trim() !== '') continue
      if (typeof defaults[field] !== 'string' || defaults[field].trim() === '') continue
      next[field] = defaults[field]
      touched = true
    }
    for (const field of CONTRACT_TOOL_FIELDS) {
      if (Array.isArray(next[field]) && next[field].length > 0) continue
      if (!Array.isArray(defaults[field]) || defaults[field].length === 0) continue
      next[field] = [...defaults[field]]
      touched = true
    }
    if (touched) {
      state.contracts = state.contracts ?? {}
      state.contracts[stage] = { ...next, updatedAt: at }
      filled.push(stage)
    }
  }
  return filled
}

/** Structured first-launch prompt sent to the ORCHESTRATE root. */
function launchPromptText(state, goal, templateKey, contractsFilled, instruction) {
  const template = templateKey === null || templateKey === undefined ? undefined : LAUNCH_TEMPLATES[templateKey]
  const contracts = {}
  for (const stage of ['ORCHESTRATE', 'EXECUTE', 'VALIDATE']) {
    if (state.contracts?.[stage] !== undefined) contracts[stage] = state.contracts[stage]
  }
  const lines = [
    '[pipeline launch] 你是这条五阶段流水线的 ORCHESTRATE（编排）根会话。',
    `目标: ${goal}`,
  ]
  if (template !== undefined) lines.push(`启动模板: ${templateKey} — ${template.description}`)
  if (Object.keys(contracts).length > 0) {
    lines.push('', '[stage contracts]')
    for (const [stage, contract] of Object.entries(contracts)) {
      const parts = CONTRACT_FIELDS
        .map(field => ({ field, value: contractFieldText(contract, field) }))
        .filter(entry => entry.value !== '')
        .map(entry => `${entry.field}: ${entry.value}`)
      lines.push(`- ${stage}: ${parts.join(' | ')}`)
    }
  }
  lines.push(
    '',
    '[你的职责：父子编排协议]',
    '- 你是 ORCHESTRATE 根会话（总控编排者），不是执行体：先在根会话内把目标拆解为子任务，必要时补齐/细化 EXECUTE、VALIDATE 契约；不要亲自在根会话里堆大段底层试错上下文。',
    '- EXECUTE/VALIDATE 是独立子会话。通过 PM 工具 pm://dsh/pipeline/... 的 recruit 派生它们；每次 recruit 必须携带清晰语义标题 title（≤16 字，格式「角色 · 任务短语」，可按需加 (R1/R2)），禁止使用 “You are the EXECUTE stage” 等角色模板占位符。',
    '- 依据任务选择 role：coding / frontend / art；前端与视觉任务用 frontend 并要求 vision 能力，不得降级到无视觉模型。',
    '- EXECUTE 子会话是单轮隔离交付体：首轮收到阶段契约 + 子任务 + 相关路径/工件；结束前用 provide 或结构化总结写清改动文件、验证命令与结果、遗留风险。',
    '- 收到 EXECUTE 的交付摘要后，必须另起独立只读 VALIDATE 子会话验收（不得用 EXECUTE 自审）；输出 verdict=pass 交 HUMAN，或 verdict=send_back 附可执行缺陷清单。',
    '- 验收结论必须通过 PM 工具调用 pm://dsh/pipeline/<rootSessionId> 的 verdict 动作落库（args: {verdict:"pass"|"send_back", note}）；仅在回复里写 verdict=pass 不会推进阶段，也不要把结论只当口头报告等待人工。',
    '- send_back 或 EXECUTE 全员退役时，使用 recruit({stage:"EXECUTE", drainPipe:true, instruction:缺陷清单}) 一键续派；它会自动递增轮次 R2/R3、带入未投递消息并生成带轮次的语义名。',
    '- recruit 的 startActivation 已经发送首轮 prompt；严禁在 recruit 后再叠加 advance。advance 只用于仍 live 的常驻会话。',
    '- 验证通过后交给 HUMAN；不要绕过 HUMAN 的人工闸门，也不要自动终止流水线。HUMAN 以 VERDICT 落库为 pass 后进入 HUMAN 列为准，等待人工 accept_and_merge；不要自行合并或终止。',
    '- 本次 launch 已下发目标；不要再让用户重复点击“推进”才能启动。',
  )
  const modelPlan = state.modelRequirements
  if (modelPlan !== undefined && modelPlan !== null) {
    lines.push('', '[model requirement mapping (frozen at launch)]')
    lines.push(`- base requirements: ${requirementsDescribe(modelPlan.base)}`)
    for (const [stage, agent] of Object.entries(modelPlan.agents ?? {})) {
      lines.push(`- ${stage}: role ${agent.role ?? 'default'} | required ${requirementsDescribe(agent.requirements)} | planned route ${routeLabelOf(agent.route)} (${agent.source})`)
    }
    lines.push('- recruit 可补充 role/requires/requirements，但只能收紧、不得低于上述最低要求；选定的具体智能体绑定会写入派遣 prompt 与 modelRequirements.assignments。')
  }
  if (typeof instruction === 'string' && instruction.trim() !== '') lines.push('', `[操作者补充] ${instruction.trim()}`)
  return lines.join('\n')
}

/**
 * Atomic composite launch: preflight first, then either prompt ORCHESTRATE
 * (default) or perform exactly ONE EXECUTE recruit (direct). Never both, and
 * never an extra advance after a recruit.
 */
async function launchPipeline(runtime, env, hub, rootSessionId, args = {}) {
  const mode = args.mode === undefined ? 'orchestrate' : textOf(args.mode)
  if (mode === undefined || !LAUNCH_MODES.has(mode)) {
    return { ok: false, code: 'INVALID_ARGUMENT', message: "mode must be 'orchestrate' or 'direct'" }
  }
  const templateKey = args.template === undefined ? null : textOf(args.template)
  if (templateKey !== null && LAUNCH_TEMPLATES[templateKey] === undefined) {
    return { ok: false, code: 'INVALID_ARGUMENT', message: `unknown launch template: ${templateKey}`, details: { available: Object.keys(LAUNCH_TEMPLATES) } }
  }
  const template = templateKey === null ? undefined : LAUNCH_TEMPLATES[templateKey]
  const state = ensurePipelineState(runtime, rootSessionId)
  const requestedGoal = typeof args.goal === 'string' ? args.goal.trim() : ''
  const existingGoal = textOf(state.goal) ?? ''
  const goal = requestedGoal !== '' ? requestedGoal : existingGoal
  if (goal === '') return { ok: false, code: 'INVALID_ARGUMENT', message: 'launch requires a non-empty goal (or an existing pipeline goal)' }
  if (goal.length > 4000) return { ok: false, code: 'OUT_OF_RANGE', message: 'goal exceeds 4000 characters' }
  const role = textOf(args.role) ?? template?.role
  const requires = Array.isArray(args.requires) ? args.requires.map(String) : template?.requires ?? []
  const options = {
    role,
    requires,
    templateKey,
    requirements: args.requirements,
    instruction: typeof args.instruction === 'string' ? args.instruction.trim() : '',
  }

  runtime.launchLocks = runtime.launchLocks ?? new Map()
  const now = runtime.now()
  const lock = runtime.launchLocks.get(rootSessionId)
  if (lock !== undefined && now - Number(lock.at) < LAUNCH_LOCK_MS) {
    return { ok: false, code: 'CONFLICT', message: 'launch is already in flight for this pipeline', details: { retryable: true, since: lock.at } }
  }
  const token = { at: now }
  runtime.launchLocks.set(rootSessionId, token)
  try {
    // ZERO side effects before this point: every failure above is preflight.
    const preflight = launchPreflight(runtime, env, hub, rootSessionId, mode, options)
    if (preflight.ok !== true) return preflight
    const snapshot = launchStateSnapshot(state)
    try {
      state.goal = goal
      if (templateKey !== null) state.template = templateKey
      state.modelRequirements = preflight.modelPlan
      const contractsFilled = applyLaunchTemplate(state, templateKey, now)
      if (mode === 'orchestrate') {
        const prompt = launchPromptText(state, goal, templateKey, contractsFilled, options.instruction)
        const signal = new AbortController().signal
        await env.controller.prompt({
          requestId: randomUUID(),
          sessionId: rootSessionId,
          mode: 'queue',
          content: [{ type: 'text', text: prompt }],
        }, signal)
        state.goalDispatchedAt = runtime.now()
        touchPipeline(runtime, state)
        persistNow(runtime)
        return {
          ok: true,
          data: {
            mode: 'orchestrate',
            goal,
            template: templateKey,
            contractsFilled,
            dispatchedAt: state.goalDispatchedAt,
            target: 'ORCHESTRATE',
            sessionId: rootSessionId,
            promptChars: prompt.length,
            modelRequirements: state.modelRequirements,
          },
        }
      }
      // Direct: exactly one recruit; startActivation already sends its first
      // prompt, so there MUST NOT be an additional advance here.
      const recruited = await recruitStage(runtime, env, hub, rootSessionId, 'EXECUTE', {
        instruction: options.instruction !== '' ? options.instruction : goal,
        role,
        requires,
        requirements: args.requirements,
        drainPipe: false,
      })
      if (recruited.ok !== true) {
        restoreLaunchState(state, snapshot)
        return recruited
      }
      state.goalDispatchedAt = runtime.now()
      touchPipeline(runtime, state)
      persistNow(runtime)
      return {
        ok: true,
        data: {
          mode: 'direct',
          goal,
          template: templateKey,
          contractsFilled,
          dispatchedAt: state.goalDispatchedAt,
          target: 'EXECUTE',
          recruited: recruited.recruited.sessionId,
          ...recruited.recruited,
          advanced: [], // explicit: recruit's first prompt is the only turn
          modelRequirements: state.modelRequirements,
        },
      }
    } catch (error) {
      restoreLaunchState(state, snapshot)
      return { ok: false, code: 'UNAVAILABLE', message: `launch failed: ${String(error?.message ?? error)}` }
    }
  } finally {
    if (runtime.launchLocks.get(rootSessionId) === token) runtime.launchLocks.delete(rootSessionId)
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
    const summary = meterSummary(cache, runtime.modelRouting)
    const persistedRoute = state.memberRoutes?.[id]
    const base = memberOf(recordFor(observation, id), rootSessionId)
    const routeFallback = base.model === undefined && persistedRoute !== undefined
      ? {
        // Match dsh/agent's `provider/model` spelling so cold and live members
        // expose the same route string to the panel.
        model: `${persistedRoute.provider}/${persistedRoute.model}`,
        modelInfo: clean({
          provider: persistedRoute.provider,
          model: persistedRoute.model,
          reasoningEffort: persistedRoute.reasoningEffort,
        }),
      }
      : {}
    return {
      ...base,
      ...routeFallback,
      memberMeta: state.memberMeta?.[id] ?? null,
      memberSeq: intOf(state.memberMeta?.[id]?.spawnSeq) || null,
      modelAssignment: state.modelRequirements?.assignments?.[id] ?? null,
      tokens: summary.total,
      freshTokens: summary.fresh,
      cacheReadTokens: summary.cacheRead,
      cacheWriteTokens: summary.cacheWrite,
      reasoningTokens: summary.reasoning,
      cost: summary.cost.cost,
      costIncomplete: summary.cost.costIncomplete,
      pricedRoutes: summary.cost.pricedRoutes,
      unpricedRoutes: summary.cost.unpricedRoutes,
      currency: summary.cost.currency,
      toolCalls: summary.toolCalls,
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
  const meter = pipelineMeter(runtime, state, rootSessionId)
  const terminated = state.terminated === true
  // A tool start with no end from a retired session is history, not activity:
  // keep only calls whose session is still live (hosts without a session
  // projection keep the event-derived rows).
  const toolRows = mergeToolRows(toolCallRows(observation.events, memberIds), sessionToolRows(runtime, memberIds))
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
  const stageMeter = ids => {
    const caches = ids
      .map(id => runtime.tokenCache.get(id))
      .filter(cache => cache !== undefined)
    const summary = sumMeters(runtime, caches)
    return {
      tokens: summary.total,
      freshTokens: summary.fresh,
      cacheReadTokens: summary.cacheRead,
      cacheWriteTokens: summary.cacheWrite,
      reasoningTokens: summary.reasoning,
      toolCalls: summary.toolCalls,
      cost: summary.cost.cost,
      costIncomplete: summary.cost.costIncomplete,
      pricedRoutes: summary.cost.pricedRoutes,
      unpricedRoutes: summary.cost.unpricedRoutes,
      currency: summary.cost.currency,
      byModel: summary.byModel,
    }
  }
  stages.ORCHESTRATE.meter = stageMeter(orchestrateIds)
  stages.EXECUTE.meter = stageMeter(executeIds)
  stages.VALIDATE.meter = stageMeter(validateIds)
  stages.TOOLS.meter = stageMeter([])
  stages.HUMAN.meter = stageMeter([])
  // One glanceable health verdict for the pipeline header: terminated, a
  // blocking human decision, an exhausted budget, a stage waiting, or ok.
  const maxCost = finiteNumberOr(state.budget?.maxCost, 0)
  const budgetExhausted = (Number(state.budget?.maxTurns) > 0 && Number(state.turnsUsed) >= Number(state.budget.maxTurns))
    || (Number(state.budget?.maxTokens) > 0 && meter.fresh >= Number(state.budget.maxTokens))
    || (maxCost > 0 && meter.cost.cost >= maxCost)
  const budgetRatios = [
    Number(state.budget?.maxTurns) > 0 ? Number(state.turnsUsed) / Number(state.budget.maxTurns) : 0,
    // The progress bar and health use the same uncached "fresh" numerator:
    // cache reads never inflate the token bar.
    Number(state.budget?.maxTokens) > 0 ? meter.fresh / Number(state.budget.maxTokens) : 0,
    Number(state.budget?.maxToolCalls) > 0 ? meter.toolCalls / Number(state.budget.maxToolCalls) : 0,
    maxCost > 0 ? meter.cost.cost / maxCost : 0,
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
        ? { state: 'blocked', reasons: [`budget exhausted (${budgetPressureLabel})`] }
        : budgetPressure >= 1
          ? { state: 'blocked', reasons: [budgetPressureLabel] }
          : budgetPressure >= 0.8
            ? { state: 'attention', reasons: [budgetPressureLabel] }
            : waitingStages.length > 0
          ? { state: 'attention', reasons: waitingStages.map(stage => `${stage} waiting`) }
          : { state: 'ok', reasons: [] }
  const launchFrozenAt = Number(state.modelRequirements?.at) > 0
    ? Number(state.modelRequirements.at)
    : Number.isFinite(state.goalDispatchedAt) ? state.goalDispatchedAt : null
  const freeze = {
    state: terminated ? 'locked' : launchFrozenAt !== null ? 'launch-frozen' : 'unfrozen',
    at: launchFrozenAt,
    lockedAt: terminated ? (Number.isFinite(state.terminatedAt) ? state.terminatedAt : state.updatedAt) : null,
  }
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
      maxCost,
      onExceeded: state.budget.onExceeded,
      turnsUsed: state.turnsUsed,
      // total includes cache reads; fresh is the uncached billable work the
      // token bar uses. cacheRead is reported separately so a huge cached
      // context can never masquerade as fresh spend.
      tokensUsed: meter.total,
      freshTokensUsed: meter.fresh,
      cacheReadTokensUsed: meter.cacheRead,
      cacheWriteTokensUsed: meter.cacheWrite,
      reasoningTokensUsed: meter.reasoning,
      billedPromptTokens: meter.billedPrompt,
      costUsed: meter.cost.cost,
      costIncomplete: meter.cost.costIncomplete,
      pricedRoutes: meter.cost.pricedRoutes,
      unpricedRoutes: meter.cost.unpricedRoutes,
      costCurrency: meter.cost.currency,
      toolCallsUsed: meter.toolCalls,
      legacyTokensUsed: meter.legacyTokens ?? 0,
      legacyUnbucketed: (meter.legacyTokens ?? 0) > 0,
      byModel: meter.byModel,
      stages: {
        ORCHESTRATE: stages.ORCHESTRATE.meter,
        EXECUTE: stages.EXECUTE.meter,
        TOOLS: stages.TOOLS.meter,
        VALIDATE: stages.VALIDATE.meter,
        HUMAN: stages.HUMAN.meter,
      },
      pressure: Math.round(budgetPressure * 100),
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
    modelPolicies: state.modelPolicies ?? {},
    modelRequirements: state.modelRequirements ?? null,
    modelCatalog: modelCatalogOf(runtime),
    launchTemplates: launchTemplatesCatalog(),
    freeze,
    terminated,
    terminatedReason: state.terminatedReason ?? null,
    paused: state.paused === true,
    pausedReason: state.paused ? (state.pausedReason ?? null) : null,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    contracts: state.contracts ?? {},
    validation: state.validation ?? null,
    lastAdvancedAt: Number.isFinite(state.lastAdvancedAt) ? state.lastAdvancedAt : null,
    template: typeof state.template === 'string' && LAUNCH_TEMPLATES[state.template] !== undefined ? state.template : null,
    goalDispatchedAt: Number.isFinite(state.goalDispatchedAt) ? state.goalDispatchedAt : null,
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
  // Cruise stops on the same combined pressure as the header/health: turns,
  // fresh tokens, tool calls and money (80% attention threshold).
  if (Number(status.budget?.pressure) >= 80) { stopCruise(runtime, state, 'budget at 80% — hand to human'); return { ok: true, stopped: 'budget' } }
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
    freshTokens: member.freshTokens,
    cacheReadTokens: member.cacheReadTokens,
    cacheWriteTokens: member.cacheWriteTokens,
    reasoningTokens: member.reasoningTokens,
    cost: member.cost,
    costIncomplete: member.costIncomplete,
    pricedRoutes: member.pricedRoutes,
    unpricedRoutes: member.unpricedRoutes,
    currency: member.currency,
    toolCalls: member.toolCalls,
    model: member.model,
    modelInfo: member.modelInfo,
    memberMeta: member.memberMeta ?? null,
    memberSeq: member.memberSeq ?? null,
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
      meter: metaStage.meter ?? null,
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
        const matters = pipelineRootIds(runtime, observation).map(rootSessionId => toPipelineMatter(runtime, rootSessionId, observation))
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
              readTools: { type: 'array', items: { type: 'string' }, description: 'Tool names this stage may read/inspect; comma-separated string also accepted.' },
              writeTools: { type: 'array', items: { type: 'string' }, description: 'Tool names this stage may write/mutate; comma-separated string also accepted.' },
              acceptance: { type: 'string' },
              clear: { type: 'bool' },
            },
            description: 'Set (or clear) the stage contract: input/output artifacts, read/write tool permissions and acceptance criteria; advance appends it to the prompt as [stage contract].',
          },
          set_budget: {
            ...PIPELINE_ACTION_SPECS.set_budget,
            args: {
              maxTurns: { type: 'int' },
              maxTokens: { type: 'int', description: 'Fresh (uncached) token budget; cache reads are reported separately and never inflate this meter.' },
              maxToolCalls: { type: 'int' },
              maxCost: { type: 'number', description: 'Money budget in the profile currency; unpriced models mark the ledger incomplete instead of costing zero.' },
              onExceeded: { type: 'string', enum: ['block', 'terminate'] },
            },
            description: 'Set non-negative turn/fresh-token/tool-call/cost budgets of the pipeline and what an exhausted budget does: block advance/recruit or terminate the pipeline.',
          },
          set_model_policy: {
            ...PIPELINE_ACTION_SPECS.set_model_policy,
            args: {
              stage: { type: 'string', enum: [...ASSIGNABLE_STAGES], required: true },
              role: { type: 'string', description: 'Role key (default: "default").' },
              provider: { type: 'string' },
              model: { type: 'string' },
              reasoningEffort: { type: 'string' },
              fallback: { type: 'array', items: { type: 'object' }, description: 'Fallback routes [{provider, model, reasoningEffort?}].' },
              clear: { type: 'bool', description: 'Clear this stage/role override.' },
            },
            description: 'Persist a per-pipeline stage/role model override (atomically written). Recruit resolution: explicit > this policy > profile role matrix > parent model.',
          },
          select_stage_model: {
            ...PIPELINE_ACTION_SPECS.select_stage_model,
            args: {
              stage: { type: 'string', enum: [...STAGES], required: true },
              provider: { type: 'string', required: true },
              model: { type: 'string', required: true },
              reasoningEffort: { type: 'string' },
              sessionId: { type: 'string', description: 'Apply to one session instead of every member of the stage.' },
              role: { type: 'string', description: 'Optional role for the vision capability guard.' },
              requires: { type: 'array', items: { type: 'string' } },
            },
            description: 'Switch existing member sessions at a turn boundary (idle only). RUN/busy sessions are rejected; no hot swap, no silent queue.',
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
          launch: {
            ...PIPELINE_ACTION_SPECS.launch,
            args: {
              goal: { type: 'string', description: 'Target goal; falls back to the existing pipeline goal.' },
              mode: { type: 'string', enum: ['orchestrate', 'direct'], description: "Default: orchestrate (let ORCHESTRATE decompose). direct spawns one EXECUTE member." },
              template: { type: 'string', enum: Object.keys(LAUNCH_TEMPLATES), description: 'Optional minimal contract/role preset; never overwrites non-empty user contracts.' },
              role: { type: 'string', description: 'Direct mode role; defaults from the template.' },
              requires: { type: 'array', items: { type: 'string' }, description: 'Legacy capability aliases: vision/multimodal/image/voice/audio/video or <dimension>>=<0-5>.' },
              requirements: {
                type: 'object',
                description: 'Structured launch-time capability minimums frozen onto the plan and mapped to agents: {multimodal?:boolean, modalities?:{image?,voice?,audio?,video?}, grades?:{coding?,reasoning?,aesthetic?,writing?,planning?,toolUse?:0-5}}. Passing this object also applies the template stage defaults (e.g. coding: EXECUTE coding>=4, reasoning>=4; frontend: visual/aesthetic). Unsatisfiable requirements fail at launch, never downgrade silently.',
              },
              instruction: { type: 'string', description: 'Optional extra operator instruction for the dispatched prompt.' },
            },
            description: 'Atomic first launch: preflight (terminated/paused/budget/root live/frozen model requirements), fill only EMPTY template contracts, then either prompt ORCHESTRATE (default) or perform exactly one EXECUTE recruit (direct). Never adds a second advance.',
          },
          recruit: {
            ...PIPELINE_ACTION_SPECS.recruit,
            args: {
              stage: { type: 'string', enum: ['EXECUTE', 'VALIDATE'], required: true },
              instruction: { type: 'string' },
              force: { type: 'bool' },
              preset: { type: 'string' },
              provider: { type: 'string', description: 'Subagent backend; defaults to spawn.' },
              role: { type: 'string', description: 'Role used for model routing: default | coding | frontend | art | …' },
              title: { type: 'string', description: 'Semantic member name/task title (<=16 glyphs). Role-template placeholders are rejected; omitted -> auto from role/instruction/round.' },
              displayName: { type: 'string', description: 'Alias of title for older callers.' },
              requires: { type: 'array', items: { type: 'string' }, description: 'Legacy capability aliases: vision/multimodal/image/voice/audio/video or <dimension>>=<0-5>.' },
              requirements: {
                type: 'object',
                description: 'Additional structured capability minimums for this recruit: {multimodal?,modalities?:{image?,voice?,audio?,video?},grades?:{...:0-5}}. Stacks with (never lowers) the frozen stage plan.',
              },
              agentOptions: {
                type: 'object',
                description: 'Explicit route override { provider, model, reasoningEffort? }. maxTokens is rejected because it is a per-request completion cap.',
              },
              drainPipe: { type: 'bool', description: 'Mark unread stage messages delivered only after the spawn succeeds (continuation mode).' },
            },
            description: 'Spawn-on-advance: recruit a fresh subagent into an empty EXECUTE/VALIDATE stage. Route resolution: explicit > pipeline stage/role policy > profile role matrix > parent inheritance; frontend/art/vision tasks are refused when the target model is not vision-capable.',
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
        const assignedState = ensurePipelineState(runtime, rootSessionId)
        if (stage !== 'ORCHESTRATE') {
          assignedState.memberMeta = assignedState.memberMeta ?? {}
          if (assignedState.memberMeta[sessionId] === undefined) {
            const observation = observeStore(hub)
            const record = observation.sessions.get(sessionId) ?? recordFor(observation, sessionId)
            const rawTitle = textOf(read(record, 'status.title'))
              ?? textOf(read(observation.agents.get(sessionId), 'status.title'))
              ?? sessionId
            const cleanTitle = sanitizeSemanticTitle(rawTitle)
            const assignedModel = textOf(read(observation.agents.get(sessionId), 'status.model'))
              ?? textOf(read(record, 'status.model'))
            const baseName = cleanTitle !== '' ? cleanTitle : `${STAGE_BASE_LABELS[stage] ?? stage} · 外挂`
            const seq = Math.max(1, Object.keys(assignedState.memberMeta).length + 1)
            assignedState.memberMeta[sessionId] = {
              displayName: uniqueDisplayName(assignedState, baseName, seq),
              role: 'assigned',
              lineage: 'assigned',
              ...assignedModel === undefined ? {} : { modelRoute: assignedModel },
              spawnSeq: seq,
              round: Math.max(1, intOf(assignedState.validation?.round) + 1),
              at: runtime.now(),
            }
          }
        }
        touchPipeline(runtime, assignedState)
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

      async launch(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const result = await launchPipeline(runtime, env, hub, rootSessionId, args)
        if (result.ok !== true) {
          return fail(result.code, result.message, {
            ...result.code === 'CONFLICT' || result.code === 'PRECONDITION_FAILED' ? { retryable: false } : {},
            ...result.details === undefined ? {} : { details: result.details },
          })
        }
        return ok(result.data, { uri: m.uri })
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
        for (const field of CONTRACT_TEXT_FIELDS) {
          if (args?.[field] === undefined) continue
          if (typeof args[field] !== 'string') return fail('INVALID_ARGUMENT', `${field} must be a string`, { details: { field } })
          const value = args[field].trim()
          if (value.length > MAX_CONTRACT_FIELD) {
            return fail('OUT_OF_RANGE', `${field} exceeds ${MAX_CONTRACT_FIELD} characters`, { details: { field, maxLength: MAX_CONTRACT_FIELD } })
          }
          patch[field] = value
        }
        for (const field of CONTRACT_TOOL_FIELDS) {
          if (args?.[field] === undefined) continue
          const tools = normalizeContractTools(args[field])
          if (!tools.ok) {
            return fail(tools.field === 'tool' || tools.field === 'tools' ? 'OUT_OF_RANGE' : 'INVALID_ARGUMENT', `${field} ${tools.message}`, { details: { field, ...(tools.maxLength === undefined ? {} : { maxLength: tools.maxLength }) } })
          }
          patch[field] = tools.value
        }
        if (Object.keys(patch).length === 0) {
          return fail('INVALID_ARGUMENT', 'set_contract requires input, output, acceptance, readTools, writeTools and/or clear')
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
            const recruited = await recruitStage(runtime, env, hub, rootSessionId, 'EXECUTE', {
              instruction: note ?? undefined,
              drainPipe: true,
            })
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
        if (args?.maxCost !== undefined) {
          const value = Number(args.maxCost)
          if (!Number.isFinite(value) || value < 0) {
            return fail('OUT_OF_RANGE', 'maxCost must be a finite number >= 0', { details: { field: 'maxCost', value: args.maxCost } })
          }
          patch.maxCost = value
        }
        if (args?.onExceeded !== undefined) {
          if (args.onExceeded !== 'block' && args.onExceeded !== 'terminate') {
            return fail('INVALID_ARGUMENT', 'onExceeded must be "block" or "terminate"', { details: { field: 'onExceeded', available: ['block', 'terminate'] } })
          }
          patch.onExceeded = args.onExceeded
        }
        if (Object.keys(patch).length === 0) return fail('INVALID_ARGUMENT', 'set_budget requires maxTurns, maxTokens, maxToolCalls, maxCost and/or onExceeded')
        const readOnly = ensureNotTerminated(runtime, rootSessionId, 'set_budget')
        if (readOnly !== undefined) return readOnly
        const state = ensurePipelineState(runtime, rootSessionId)
        Object.assign(state.budget, patch)
        touchPipeline(runtime, state)
        persistNow(runtime)
        const meter = pipelineMeter(runtime, state, rootSessionId)
        return ok({
          budget: {
            maxTurns: state.budget.maxTurns,
            maxTokens: state.budget.maxTokens,
            maxToolCalls: intOf(state.budget.maxToolCalls),
            maxCost: finiteNumberOr(state.budget.maxCost, 0),
            onExceeded: state.budget.onExceeded,
            turnsUsed: state.turnsUsed,
            tokensUsed: meter.total,
            freshTokensUsed: meter.fresh,
            cacheReadTokensUsed: meter.cacheRead,
            costUsed: meter.cost.cost,
            costIncomplete: meter.cost.costIncomplete,
            costCurrency: meter.cost.currency,
            toolCallsUsed: meter.toolCalls,
          },
        }, { uri: m.uri })
      },

      async set_model_policy(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const readOnly = ensureNotTerminated(runtime, rootSessionId, 'set_model_policy')
        if (readOnly !== undefined) return readOnly
        const stage = String(args?.stage ?? '')
        if (!ASSIGNABLE_STAGES.includes(stage)) {
          return fail('INVALID_ARGUMENT', 'set_model_policy stage must be ORCHESTRATE, EXECUTE or VALIDATE', { details: { stage, available: [...ASSIGNABLE_STAGES] } })
        }
        const role = textOf(args?.role) ?? 'default'
        const state = ensurePipelineState(runtime, rootSessionId)
        state.modelPolicies = state.modelPolicies ?? {}
        const byRole = state.modelPolicies[stage] ?? {}
        state.modelPolicies[stage] = byRole
        if (args?.clear === true) {
          delete byRole[role]
          if (Object.keys(byRole).length === 0) delete state.modelPolicies[stage]
          touchPipeline(runtime, state)
          persistNow(runtime)
          return ok({ stage, role, cleared: true, modelPolicies: state.modelPolicies }, { uri: m.uri })
        }
        const provider = textOf(args?.provider)
        const model = textOf(args?.model)
        if (provider === undefined || model === undefined) {
          return fail('INVALID_ARGUMENT', 'set_model_policy requires provider and model (or clear:true)')
        }
        const fallback = []
        for (const candidate of Array.isArray(args?.fallback) ? args.fallback : []) {
          const route = normalizeRouteCandidate(candidate)
          if (route === undefined) continue
          fallback.push(route)
        }
        const primary = clean({
          provider,
          model,
          ...textOf(args?.reasoningEffort) === undefined ? {} : { reasoningEffort: textOf(args.reasoningEffort) },
        })
        const policyRequirements = mergeRequirements(
          state.modelRequirements?.agents?.[stage]?.requirements
            ?? (stage === 'ORCHESTRATE' ? undefined : state.modelRequirements?.base),
          roleDefaultRequirements(role),
        )
        // The primary must prove the frozen minimums. Fallbacks are filtered
        // per-requirement at resolution time, so a weaker fallback is never
        // selected for a task that requires more capability.
        const policyCheck = routeSatisfiesRequirements(runtime, primary, policyRequirements)
        if (policyCheck.ok !== true) {
          return fail('PRECONDITION_FAILED', `model ${primary.provider}/${primary.model} does not satisfy the frozen stage requirements [${requirementsDescribe(policyRequirements)}] (missing: ${policyCheck.reasons.join(', ')}); refusing to set a weaker policy`, {
            retryable: false,
            details: {
              stage,
              role,
              requirements: policyRequirements,
              missing: policyCheck.reasons,
              candidate: 'primary',
            },
          })
        }
        byRole[role] = clean({ ...primary, ...fallback.length === 0 ? {} : { fallback }, updatedAt: runtime.now() })
        touchPipeline(runtime, state)
        persistNow(runtime)
        const entry = configuredModel(runtime.modelRouting, provider, model)
        return ok({
          stage,
          role,
          policy: byRole[role],
          modelPolicies: state.modelPolicies,
          requirements: policyRequirements,
          configured: entry === undefined ? null : {
            supportsVision: entry.supportsVision,
            multimodal: entry.multimodal,
            modalities: { ...entry.modalities },
            grades: { ...entry.grades },
            priced: entry.priced,
          },
        }, { uri: m.uri })
      },

      async select_stage_model(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        const rootSessionId = rootIdOf(m)
        if (rootSessionId === undefined) return fail('INVALID_ARGUMENT', 'pipeline matter has no id')
        const readOnly = ensureNotTerminated(runtime, rootSessionId, 'select_stage_model')
        if (readOnly !== undefined) return readOnly
        const stage = stageOf(args?.stage)
        if (stage === undefined) return fail('INVALID_ARGUMENT', 'select_stage_model requires a known stage')
        const provider = textOf(args?.provider)
        const model = textOf(args?.model)
        if (provider === undefined || model === undefined) {
          return fail('INVALID_ARGUMENT', 'select_stage_model requires provider and model')
        }
        const reasoningEffort = textOf(args?.reasoningEffort)
        const observation = observeStore(hub)
        const explicit = textOf(args?.sessionId)
        const ids = explicit === undefined ? stageIds(runtime, rootSessionId, stage, observation) : [explicit]
        if (ids.length === 0) return fail('INVALID_ARGUMENT', 'select_stage_model found no target sessions', { details: { stage } })
        const agents = env.agents
        if (agents === undefined) return fail('NOT_SUPPORTED', 'the agents service is not mounted')
        const state = ensurePipelineState(runtime, rootSessionId)
        const plan = state.modelRequirements ?? null
        const route = clean({ provider, model, ...reasoningEffort === undefined ? {} : { reasoningEffort } })
        // Validate EVERY target against its own frozen binding BEFORE switching
        // any of them, so a mixed stage never ends up half-migrated.
        const targets = ids.map(sessionId => {
          const assignment = plan?.assignments?.[sessionId]
          const agent = plan?.agents?.[stage]
          const role = textOf(args?.role) ?? textOf(assignment?.role) ?? textOf(agent?.role) ?? 'default'
          const requirements = mergeRequirements(
            assignment?.requirements,
            agent?.requirements,
            requirementsFromRequires(args?.requires),
            roleDefaultRequirements(role),
          )
          return { sessionId, role, requirements }
        })
        for (const target of targets) {
          const check = routeSatisfiesRequirements(runtime, { provider, model }, target.requirements)
          if (check.ok !== true) {
            return fail('PRECONDITION_FAILED', `model ${provider}/${model} does not satisfy the frozen requirements [${requirementsDescribe(target.requirements)}] (missing: ${check.reasons.join(', ')}) for ${target.role}; refusing to switch`, {
              retryable: false,
              details: { provider, model, stage, role: target.role, sessionId: target.sessionId, requirements: target.requirements, missing: check.reasons },
            })
          }
        }
        const applied = []
        for (const target of targets) {
          const sessionId = target.sessionId
          const agent = agents.get?.(sessionId)
          if (agent === undefined) {
            return fail('CONFLICT', `session ${sessionId} is not live; only live sessions can switch model`, { retryable: true, details: { sessionId } })
          }
          const lane = textOf(read(observation.agents.get(sessionId), 'status.lane')) ?? textOf(read(observation.sessions.get(sessionId), 'status.lane'))
          if (lane === 'RUN') {
            return fail('CONFLICT', `session ${sessionId} is RUN; model switching is only allowed at a turn boundary (idle)`, {
              retryable: true,
              details: { sessionId, lane, switched: applied },
            })
          }
          if (agent.model === undefined || typeof agent.model.select !== 'function') {
            return fail('NOT_SUPPORTED', `session ${sessionId} does not expose model selection`)
          }
          try {
            agent.model.select(clean({ provider, model, ...reasoningEffort === undefined ? {} : { reasoningEffort } }))
            state.memberRoutes = state.memberRoutes ?? {}
            state.memberRoutes[sessionId] = clean({ provider, model, ...reasoningEffort === undefined ? {} : { reasoningEffort }, source: 'manual', at: runtime.now() })
            if (plan !== null) {
              plan.assignments = plan.assignments ?? {}
              plan.assignments[sessionId] = {
                sessionId,
                stage,
                role: target.role,
                requirements: target.requirements,
                requirementsText: requirementsDescribe(target.requirements),
                route,
                source: 'manual',
                at: runtime.now(),
              }
            }
            applied.push(sessionId)
          } catch (error) {
            return fail('PRECONDITION_FAILED', `model switch failed for ${sessionId}: ${String(error?.message ?? error)}`, { details: { sessionId, applied } })
          }
        }
        touchPipeline(runtime, state)
        persistNow(runtime)
        return ok({
          stage,
          provider,
          model,
          applied,
          switched: applied.length,
          requirements: targets[0]?.requirements ?? null,
          modelAssignments: plan === null ? {} : applied.map(id => plan.assignments?.[id]).filter(Boolean),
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
        const pausedReason = state.pausedReason ?? null
        if (wasPaused) {
          state.paused = false
          state.pausedReason = null
          touchPipeline(runtime, state)
          persistNow(runtime)
        }
        const delivery = wasPaused ? deliverPipeMessages(runtime, env, hub, rootSessionId) : { ok: true, delivered: 0, undelivered: 0 }
        let cruiseRestored = false
        if (wasPaused && state.cruise !== undefined && /paused/.test(String(state.cruise.stopped ?? ''))) {
          state.cruise.enabled = true
          state.cruise.stopped = null
          cruiseRestored = true
          touchPipeline(runtime, state)
          persistNow(runtime)
        }
        const advanced = []
        const timedOutPause = /time budget exceeded|autopilot deadline/.test(String(pausedReason ?? ''))
        if (wasPaused && timedOutPause) {
          const observation = observeStore(hub)
          const status = pipelineStatus(runtime, rootSessionId, observation)
          const stage = STAGES.find(name => status.stages?.[name]?.state === 'running')
            ?? (status.validation?.verdict === 'pass' ? undefined : 'ORCHESTRATE')
          if (stage !== undefined && stage !== 'TOOLS' && stage !== 'HUMAN') {
            const nudged = await performAdvance(runtime, env, hub, rootSessionId, stage, DEFAULT_ADVANCE_TEXT)
            if (nudged?.ok === true) advanced.push(...(nudged.advanced ?? []))
          }
        }
        return ok({
          paused: false,
          wasPaused,
          delivered: delivery?.delivered ?? 0,
          undelivered: delivery?.undelivered ?? 0,
          cruiseRestored,
          advanced,
        }, { uri: m.uri })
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
          role: args?.role,
          requires: args?.requires,
          requirements: args?.requirements,
          agentOptions: args?.agentOptions,
          title: args?.title,
          displayName: args?.displayName,
          drainPipe: args?.drainPipe === true,
        })
        if (result.ok !== true) {
          return fail(result.code, result.message, {
            ...result.code === 'CONFLICT' || result.code === 'NOT_SUPPORTED' ? { retryable: false } : { retryable: result.code === 'UNAVAILABLE' },
            ...result.details === undefined ? {} : { details: result.details },
          })
        }
        return ok(
          {
            stage: result.recruited.stage,
            recruited: result.recruited.sessionId,
            preset: result.recruited.preset ?? null,
            displayName: result.recruited.displayName ?? null,
            title: result.recruited.title ?? result.recruited.displayName ?? null,
            lineage: result.recruited.lineage ?? 'child',
            drained: result.recruited.drained ?? [],
            spawnSeq: result.recruited.spawnSeq ?? null,
            round: result.recruited.round ?? null,
            role: result.recruited.role ?? null,
            requirements: result.recruited.requirements ?? null,
            requirementsText: result.recruited.requirementsText ?? 'none',
            model: result.recruited.model ?? null,
            modelSource: result.recruited.modelSource ?? 'inherit',
            modelAssignment: ensurePipelineState(runtime, rootSessionId).modelRequirements?.assignments?.[result.recruited.sessionId] ?? null,
          },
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
        for (const rootSessionId of pipelineRootIds(runtime, observation)) {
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
            args: { input: { type: 'string' }, output: { type: 'string' }, readTools: { type: 'array', items: { type: 'string' } }, writeTools: { type: 'array', items: { type: 'string' } }, acceptance: { type: 'string' }, clear: { type: 'bool' } },
            description: 'Set or clear this stage contract (input/output artifacts, read/write tool permissions, acceptance); the stage is implied by the object.',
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
            args: {
              instruction: { type: 'string' }, force: { type: 'bool' }, provider: { type: 'string' },
              role: { type: 'string' }, requires: { type: 'array', items: { type: 'string' } },
              agentOptions: { type: 'object' }, title: { type: 'string' }, displayName: { type: 'string' }, drainPipe: { type: 'bool' },
            },
            description: 'Spawn-on-advance: recruit a fresh subagent into this stage (EXECUTE/VALIDATE) with the same route resolution/vision guard as the pipeline action; the stage is implied by the object.',
          },
          set_model_policy: {
            ...STAGE_ACTION_SPECS.set_model_policy,
            args: {
              role: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' },
              reasoningEffort: { type: 'string' }, fallback: { type: 'array', items: { type: 'object' } }, clear: { type: 'bool' },
            },
            description: 'Persist this stage/role model override (stage implied by the object).',
          },
          select_stage_model: {
            ...STAGE_ACTION_SPECS.select_stage_model,
            args: {
              provider: { type: 'string', required: true }, model: { type: 'string', required: true },
              reasoningEffort: { type: 'string' }, sessionId: { type: 'string' }, role: { type: 'string' },
              requires: { type: 'array', items: { type: 'string' } },
            },
            description: 'Switch this stage members at an idle turn boundary (RUN is rejected).',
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

      async set_model_policy(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        return run(hub, m, 'set_model_policy', args)
      },

      async select_stage_model(hub, m, args = {}) {
        const blocked = ensureRuntimeUsable(runtime)
        if (blocked !== undefined) return blocked
        return run(hub, m, 'select_stage_model', args)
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
  // DSH 0.3 mounts the session controller (and agents) after plugin bundles
  // activate, so hold live lookups instead of a construction-time snapshot;
  // otherwise launch/advance silently fail with "controller is not mounted".
  const agentsOf = () => serviceOf(ctx, 'agents')
  const sessionsOf = () => serviceOf(ctx, 'sessions')
  const controllerOfLive = () => controllerOf(ctx)
  const runtime = createRuntime(options)
  runtime.notes = degradationNotes(ctx, { agents: agentsOf(), sessions: sessionsOf(), controller: controllerOfLive() })
  // Token accounting is fed by the Host's `session/event` stream (assembled
  // assistant messages carry provider usage). Totals are attributed to the
  // pipeline root so they keep counting after an executor retires.
  runtime.tokensByRoot = new Map()
  runtime.lineageRoots = new Map()
  runtime.syntheticMeters = new Map()
  runtime.modelRouting = normalizeModelRouting(options.modelRouting)
  Object.defineProperty(runtime, 'sessions', { configurable: true, get: () => sessionsOf() })
  runtime.meterCacheLimit = Number.isInteger(options.meterCacheLimit) && options.meterCacheLimit > 0 ? options.meterCacheLimit : undefined
  runtime.advanceRetryDelayMs = Number.isFinite(options.advanceRetryDelayMs) ? Math.max(1, Number(options.advanceRetryDelayMs)) : 1500
  runtime.advanceRetryAttempts = Number.isFinite(options.advanceRetryAttempts) ? Math.max(1, Math.min(5, Number(options.advanceRetryAttempts))) : 2
  const env = {
    runtime,
    ctx,
    get agents() { return agentsOf() },
    get controller() { return controllerOfLive() },
    get sessions() { return sessionsOf() },
  }
  /**
   * Test/diagnostic seam: feed one synthetic `assistant/message` into the
   * meter. Real hosts use pull-based metering (below) because `session/event`
   * is dispatched inside the session's scope, not to sibling plugins.
   */
  const recordSessionEvent = (session, event) => {
    if (runtime.disposed === true) return
    if (session === null || typeof session !== 'object') return
    if (event === null || typeof event !== 'object' || event.name !== 'assistant/message') return
    const usage = usageOfRecord(event.usage)
    if (usage.valid !== true || usage.total === 0) return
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
    const meter = runtime.syntheticMeters.get(root) ?? emptyMeter()
    addUsageTotals(meter, usage)
    const route = event.source !== null && typeof event.source === 'object' ? event.source : undefined
    const provider = textOf(route?.provider)
    const model = textOf(route?.model)
    if (provider !== undefined && model !== undefined) {
      const key = routeKeyOf(provider, model)
      addUsageTotals(meter.byModel[key] ?? (meter.byModel[key] = emptyUsageTotals()), usage)
    }
    runtime.syntheticMeters.set(root, meter)
    const state = runtime.pipelines.get(root)
    if (state !== undefined) {
      state.tokensUsed = intOf(state.tokensUsed) + usage.total
      touchPipeline(runtime, state)
    }
  }
  const pipeline = pipelineProvider(env)
  const pipe = pipeProvider(env)
  /**
   * Internal control surface for sibling providers (the workspace board) that
   * drive pipeline actions for a root session without re-entering PM policy:
   * the board action itself is already policy-checked, so nested calls run the
   * pipeline handler directly. Not a PM object or a verb.
   */
  const control = {
    status(hub, rootSessionId) {
      const rootId = textOf(rootSessionId)
      if (rootId === undefined) return undefined
      try {
        // Compute from live runtime state rather than the stored snapshot: the
        // board lists cards in the same sync pass as the pipeline provider, so
        // the store may still hold the previous pass's status (budget, verdict,
        // paused). `pipeline.get` is derived, side-effect free and fresh.
        const matter = pipeline.get(hub, rootId) ?? hub.store.get(makeUri('pipeline', rootId))
        return matter?.status
      } catch { return undefined }
    },
    matter(hub, rootSessionId) {
      const rootId = textOf(rootSessionId)
      if (rootId === undefined) return undefined
      try { return pipeline.get(hub, rootId) ?? hub.store.get(makeUri('pipeline', rootId)) } catch { return undefined }
    },
    async action(hub, rootSessionId, action, args = {}, exec = {}) {
      const rootId = textOf(rootSessionId)
      if (rootId === undefined) return fail('INVALID_ARGUMENT', 'control.action requires a root session id')
      const handler = pipeline.actions?.[action]
      if (typeof handler !== 'function') {
        return fail('NOT_SUPPORTED', `pipeline action "${action}" is not available`, { details: { available: Object.keys(pipeline.actions ?? {}) } })
      }
      let matter
      try { matter = hub.store.get(makeUri('pipeline', rootId)) ?? pipeline.get(hub, rootId) } catch { /* fall through */ }
      matter = matter ?? {
        uri: makeUri('pipeline', rootId),
        kind: 'dsh/pipeline',
        id: rootId,
        label: `pipeline ${rootId}`,
        tags: ['pipeline'],
        traits: ['Describable'],
        spec: {},
        status: {},
        meta: meta('pipeline', { version: 1 }),
        relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
      }
      try {
        const outcome = await handler(hub, matter, args, exec)
        if (outcome?.ok === true) await hub.sync(exec, { force: true }).catch(() => {})
        return outcome
      } catch (error) {
        return fail('INTERNAL', String(error?.message ?? error))
      }
    },
  }
  return {
    providers: [pipeline, pipe, artifactProvider(env), stageProvider(env, pipeline, pipe)],
    /** Internal control surface used by the workspace board (not a PM verb). */
    control,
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
