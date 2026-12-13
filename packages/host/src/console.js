/**
 * ProgramMatter Console DSL (spec §8.2) — a text projection over the constant
 * verbs, plus a locally authenticated HTTP entry point (`/pm-console`).
 *
 * The console never bypasses L3/L2/L1: every statement lowers to a Hub verb and
 * therefore runs through the policy layer, leases and bindings exactly like the
 * `pm` tool, MCP or the panel. It never executes text taken from object fields
 * (taint rule §6.8): only explicit statements in the submitted script run.
 *
 * Grammar (core commands):
 *   get <target> [view=ident]
 *   ls [kind_or_trait] [k=v|k~v|k<v|k>v ...]
 *   describe <target>
 *   rel <target> [depth=N]
 *   new <kind> k=v ...
 *   set <target> k=v ...
 *   del <target>
 *   call <target> <action> k=v ...
 *   events <target> [limit=N]
 *   watch <target> | unwatch <target>
 *   lease acquire|release|renew|list <target> [ttl=duration] [mode=exclusive] [purpose=text]
 *   focus <target>
 *   plan { script } | dry { script } | batch(<mode>) { script }
 *   status | help
 *   <anything else>  → intent statement (delegated to the intent layer)
 */

import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { higherRisk } from '@local/pm-core/policy.js'

const DEFAULT_BASE = '/pm-console'
const MAX_SCRIPT_CHARS = 16_384
const MAX_RENDER_CHARS = 6_000
const MAX_LIST_ITEMS = 100
const MAX_STEPS = 200

// ── tokenizer ───────────────────────────────────────────────────────────────

/**
 * Split a console script into tokens. Newlines and `;` both terminate a
 * statement; braces and parentheses are their own tokens so block commands can
 * be parsed without a separate pass.
 */
export function tokenize(text) {
  const tokens = []
  let index = 0
  const push = (type, value) => tokens.push({ type, value })
  while (index < text.length) {
    const ch = text[index]
    if (ch === '\n') { push('newline', '\n'); index += 1; continue }
    if (ch === '\r') { index += 1; continue }
    if (ch === ';') { push('newline', ';'); index += 1; continue }
    if (ch === '{' || ch === '}' || ch === '(' || ch === ')') { push(ch, ch); index += 1; continue }
    if (ch === '#') { // comment to end of line
      while (index < text.length && text[index] !== '\n') index += 1
      continue
    }
    if (ch === ' ' || ch === '\t') { index += 1; continue }
    if (ch === '"' || ch === "'") {
      const quote = ch
      index += 1
      let value = ''
      while (index < text.length && text[index] !== quote) {
        if (text[index] === '\\' && index + 1 < text.length) { value += text[index + 1]; index += 2; continue }
        value += text[index]
        index += 1
      }
      index += 1 // closing quote (or end of input)
      push('string', value)
      continue
    }
    let value = ''
    while (index < text.length && !/[\s;{}()#]/.test(text[index]) && text[index] !== '"' && text[index] !== "'") { value += text[index]; index += 1 }
    if (value.length > 0) push('word', value)
  }
  return tokens
}

/**
 * Parse a `k=v` word into a pair, or return undefined for positional words.
 *
 * `k:=<urlencoded-json>` is the escape hatch for structured payloads (the
 * console DSL only carries words and quoted strings): the value is
 * percent-decoded and JSON-parsed, so actions like `set_contract` or `verdict`
 * can take nested objects from a single line.
 */
function pairOf(token) {
  if (token?.type !== 'word') return undefined
  const jsonEq = token.value.indexOf(':=')
  if (jsonEq > 0) {
    const key = token.value.slice(0, jsonEq)
    const raw = token.value.slice(jsonEq + 2)
    let decoded
    try { decoded = decodeURIComponent(raw) } catch { decoded = raw }
    try { return { key, value: JSON.parse(decoded) } } catch { return { key, value: decoded } }
  }
  const eq = token.value.indexOf('=')
  if (eq <= 0) return undefined
  return { key: token.value.slice(0, eq), value: unquoteScalar(stripQuotes(token.value.slice(eq + 1))) }
}

/** Strip one pair of matching surrounding quotes from a raw value. */
function stripQuotes(raw) {
  if (raw.length >= 2 && (raw[0] === '"' || raw[0] === "'") && raw[raw.length - 1] === raw[0]) return raw.slice(1, -1)
  return raw
}

/** Convert a scalar token to a JS value: number, boolean, null, or string. */
export function unquoteScalar(raw) {
  if (raw === 'true') return true
  if (raw === 'false') return false
  if (raw === 'null') return null
  if (/^-?\d+$/.test(raw)) return Number(raw)
  if (/^-?\d*\.\d+$/.test(raw)) return Number(raw)
  return raw
}

// ── parser ──────────────────────────────────────────────────────────────────

const CORE_COMMANDS = new Set([
  'get', 'ls', 'describe', 'events', 'rel', 'new', 'set', 'del', 'call', 'watch', 'unwatch',
  'lease', 'focus', 'plan', 'dry', 'batch', 'status', 'help', 'history', 'log',
])

class ParseError extends Error {
  constructor(message, position) {
    super(message)
    this.name = 'ParseError'
    this.position = position
  }
}

/**
 * Parse one script into statements. Throws ParseError on malformed input.
 * Statements are plain objects with a `cmd` field; intent statements keep the
 * raw text for the intent layer.
 */
export function parseScript(text) {
  if (typeof text !== 'string') throw new ParseError('script must be a string', 0)
  if (text.length > MAX_SCRIPT_CHARS) throw new ParseError(`script exceeds ${MAX_SCRIPT_CHARS} characters`, 0)
  let tokens = tokenize(text)
  let at = 0
  const peek = () => tokens[at]
  const take = () => tokens[at++]
  const skipNewlines = () => { while (peek()?.type === 'newline') at += 1 }

  const expect = (type, label) => {
    const token = take()
    if (token === undefined || token.type !== type) throw new ParseError(`expected ${label}`, at)
    return token
  }

  const readBlock = () => {
    expect('{', '"{"')
    const start = at
    let depth = 1
    while (at < tokens.length) {
      const token = tokens[at]
      if (token.type === '{') depth += 1
      else if (token.type === '}') {
        depth -= 1
        if (depth === 0) {
          const inner = tokens.slice(start, at)
          at += 1
          return parserOver(inner)
        }
      }
      at += 1
    }
    throw new ParseError('unterminated block', start)
  }

  const parserOver = (subset) => {
    const saved = tokens
    const savedAt = at
    tokens = subset
    at = 0
    try {
      const statements = parseStatements()
      return statements
    } finally {
      // eslint-disable-next-line no-global-assign
      tokens = saved
      at = savedAt
    }
  }

  const parseStatements = () => {
    const statements = []
    skipNewlines()
    while (peek() !== undefined) {
      statements.push(parseStatement())
      if (statements.length > MAX_STEPS) throw new ParseError(`script exceeds ${MAX_STEPS} statements`, at)
      if (peek() !== undefined && peek().type !== 'newline') throw new ParseError('expected statement separator', at)
      skipNewlines()
    }
    return statements
  }

  const parseStatement = () => {
    const head = peek()
    if (head === undefined || head.type !== 'word') throw new ParseError('expected a command', at)
    const word = take().value
    if (!CORE_COMMANDS.has(word)) {
      // Intent statement: consume the rest of the line as raw text.
      let raw = word
      while (peek() !== undefined && peek().type !== 'newline') {
        const token = take()
        raw += token.type === 'string' ? ` ${JSON.stringify(token.value)}` : ` ${token.value}`
      }
      return { cmd: 'intent', text: raw }
    }
    const readTarget = (label) => {
      const token = peek()
      if (token === undefined || token.type !== 'word') throw new ParseError(`expected ${label}`, at)
      take()
      return token.value
    }
    const readPairs = () => {
      const pairs = {}
      while (peek() !== undefined && peek().type !== 'newline' && peek().type !== '}' && peek().type !== ')') {
        const token = take()
        if (token.type === 'word') {
          if (token.value.endsWith('=') && peek()?.type === 'string') {
            pairs[token.value.slice(0, -1)] = take().value
            continue
          }
          const pair = pairOf(token)
          if (pair !== undefined) { pairs[pair.key] = pair.value; continue }
        }
        throw new ParseError('expected k=v', at)
      }
      return pairs
    }

    switch (word) {
      case 'get': {
        const target = readTarget('target')
        let view
        while (peek() !== undefined && peek().type === 'word' && peek().value.startsWith('view=')) {
          view = unquoteScalar(take().value.slice(5))
        }
        return { cmd: 'get', target, view }
      }
      case 'ls': {
        const positional = []
        const filters = {}
        while (peek() !== undefined && peek().type === 'word' && peek().type !== 'newline') {
          const token = take()
          const pair = pairOf(token)
          if (pair === undefined) positional.push(token.value)
          else filters[pair.key] = pair.value
        }
        let kind
        let trait
        for (const item of positional) {
          if (item.startsWith('kind:')) kind = item.slice(5)
          else if (item.startsWith('trait:')) trait = item.slice(6)
          else if (kind === undefined && !item.includes('=')) kind = item
        }
        return { cmd: 'ls', kind, trait, filters, positional }
      }
      case 'describe': return { cmd: 'describe', target: readTarget('target') }
      case 'events': {
        const target = readTarget('target')
        const pairs = readPairs()
        return { cmd: 'events', target, limit: typeof pairs.limit === 'number' ? pairs.limit : undefined }
      }
      case 'rel': {
        const target = readTarget('target')
        const pairs = readPairs()
        return { cmd: 'rel', target, depth: typeof pairs.depth === 'number' ? pairs.depth : undefined }
      }
      case 'new': {
        const kind = readTarget('kind')
        return { cmd: 'new', kind, spec: readPairs() }
      }
      case 'set': {
        const target = readTarget('target')
        return { cmd: 'set', target, patch: readPairs() }
      }
      case 'del': return { cmd: 'del', target: readTarget('target') }
      case 'call': {
        const target = readTarget('target')
        const action = readTarget('action')
        return { cmd: 'call', target, action, args: readPairs() }
      }
      case 'watch': return { cmd: 'watch', target: readTarget('target') }
      case 'unwatch': return { cmd: 'unwatch', target: readTarget('target') }
      case 'lease': {
        const op = readTarget('lease operation')
        if (!['acquire', 'release', 'renew', 'list'].includes(op)) throw new ParseError(`unknown lease operation "${op}"`, at)
        const target = op === 'list' ? undefined : readTarget('target')
        const pairs = readPairs()
        return { cmd: 'lease', op, scope: target, ttl: pairs.ttl, mode: pairs.mode, purpose: pairs.purpose }
      }
      case 'focus': return { cmd: 'focus', target: readTarget('target') }
      case 'status': return { cmd: 'status' }
      case 'history':
      case 'log': return { cmd: 'history', filters: readPairs() }
      case 'help': return { cmd: 'help' }
      case 'plan': return { cmd: 'plan', statements: readBlock() }
      case 'dry': return { cmd: 'dry', statements: readBlock() }
      case 'batch': {
        let mode = 'stop-on-error'
        if (peek()?.type === '(') {
          take()
          mode = readTarget('batch mode')
          expect(')', '")"')
        }
        return { cmd: 'batch', mode, statements: readBlock() }
      }
      default: throw new ParseError(`unknown command "${word}"`, at)
    }
  }

  return parseStatements()
}

// ── rendering ───────────────────────────────────────────────────────────────

function clip(text) {
  return text.length > MAX_RENDER_CHARS ? `${text.slice(0, MAX_RENDER_CHARS)}\n… (${text.length} chars)` : text
}

/** Render one envelope as terse text: list tables, object JSON, write receipts. */
export function renderResult(statement, envelope) {
  if (envelope === undefined || envelope === null) return '(no result)'
  if (envelope.ok === false) return `ERR  ${envelope.code ?? 'ERROR'}  ${envelope.message ?? ''}`
  const data = envelope.data
  if (statement.cmd === 'ls') {
    const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : []
    const lines = items.slice(0, MAX_LIST_ITEMS).map(item => [
      item.uri ?? item.id ?? '?',
      item.kind ?? '',
      item.meta?.lifecycle ?? item.lifecycle ?? '',
      item.meta?.quality ?? item.quality ?? '',
    ].filter(Boolean).join('  '))
    const head = `${items.length} object(s)`
    return [head, ...lines].join('\n') + (items.length > MAX_LIST_ITEMS ? `\n… ${items.length - MAX_LIST_ITEMS} more` : '')
  }
  if (statement.cmd === 'history') {
    const items = Array.isArray(data?.items) ? data.items : []
    const lines = items.map(item => [
      item.id ?? '',
      (item.at ?? '').slice(11, 19),
      `${item.source ?? ''}/${item.verb ?? ''}`,
      item.ok === false ? `ERR ${item.code ?? ''}`.trim() : 'OK',
      item.durationMs === undefined ? '' : `${item.durationMs}ms`,
      item.uri ?? item.action ?? '',
    ].filter(Boolean).join('  '))
    const stats = data?.stats ? ` · ${data.stats.count} kept / ${data.stats.lastSeq ?? 0} total` : ''
    return [`${items.length} execution(s)${stats}`, ...lines].join('\n')
  }
  if (statement.cmd === 'events') {
    const items = Array.isArray(data?.events) ? data.events : []
    if (items.length === 0) return `no bridged event yet for ${data?.sessionId ?? statement.target} (ring=${data?.ring ?? 0})`
    const first = Number(items[0].at) || Number(items[0].startedAt) || 0
    const lines = items.map(item => {
      const at = Number(item.at) || 0
      const offset = at - first
      const budget = item.durationMs === undefined ? '' : ` ${item.durationMs}ms`
      const phase = item.phase === undefined ? '' : ` ${item.phase}`
      // The target already names the conversation; keep the line compact.
      const compact = item.facts === undefined ? {} : Object.fromEntries(Object.entries(item.facts).filter(([key]) => key !== 'sessionId' && key !== 'agentId'))
      const facts = Object.keys(compact).length === 0 ? '' : ` ${JSON.stringify(compact)}`
      return `+${String(offset).padStart(6)}ms ${String(item.name).padEnd(26)}${phase}${budget}${facts}`
    })
    return `${items.length} event(s) for ${data?.sessionId ?? statement.target} (ring=${data?.ring ?? 0})\n${lines.join('\n')}`
  }
  if (statement.cmd === 'status') {
    // `hub.status()` returns the runtime state directly (no data wrapper).
    const state = data ?? envelope
    const kinds = Array.isArray(state?.kinds) ? state.kinds.length : Object.keys(state?.stats?.byKind ?? {}).length
    const binding = typeof state?.binding === 'string' ? state.binding : state?.binding?.mode ?? '?'
    return [
      `pack=dsh spec=pm:2.0 revision=${state?.revision ?? '?'}`,
      `objects=${state?.stats?.objects ?? 0} kinds=${kinds} binding=${binding} leases=${Array.isArray(state?.leases) ? state.leases.length : 0}`,
    ].join('\n')
  }
  if (['get', 'describe', 'rel', 'plan', 'dry', 'batch', 'lease', 'help', 'focus', 'watch', 'unwatch'].includes(statement.cmd)) {
    return clip(JSON.stringify(data ?? envelope, null, 2))
  }
  const target = envelope.uri ?? data?.uri ?? statement.target ?? statement.kind ?? ''
  const verb = statement.cmd === 'call' ? `call ${statement.action}` : statement.cmd
  const changed = envelope.changed === undefined ? '' : ` changed=${envelope.changed}`
  const version = envelope.version === undefined && data?.version === undefined
    ? ''
    : ` version=${envelope.version ?? data.version}`
  return `OK  ${verb}${target ? ` ${target}` : ''}${changed}${version}`
}

function failed(statement, error) {
  return {
    ok: false,
    code: error?.code ?? 'CONSOLE_ERROR',
    message: String(error?.message ?? error),
    text: `ERR  ${statement.cmd}  ${error?.code ?? 'CONSOLE_ERROR'}  ${error?.message ?? error}`,
  }
}

// ── planner ─────────────────────────────────────────────────────────────────

function statementRisk(describeEnvelope, statement) {
  const data = describeEnvelope?.data
  const actions = data?.actions
  if (statement.cmd === 'call') {
    if (typeof actions?.[statement.action]?.risk === 'string') return actions[statement.action].risk
    return typeof data?.opRisk === 'string' ? data.opRisk : 'R2'
  }
  if (statement.cmd === 'new' || statement.cmd === 'set' || statement.cmd === 'del') {
    return typeof data?.opRisk === 'string' ? data.opRisk : 'R2'
  }
  return 'R0'
}

function decidePrecheck(risk, actor) {
  if (risk === 'R4') return 'PERMISSION_DENIED'
  if ((actor === 'ai' || actor === 'system' || actor === 'automation') && (risk === 'R2' || risk === 'R3')) return 'APPROVAL_REQUIRED'
  if (risk === 'R3' && actor !== 'human' && actor !== 'local-operator' && actor !== 'device') return 'APPROVAL_REQUIRED'
  return 'OK'
}

/**
 * Build a plan for a block without executing it: one step per statement with
 * the resolved risk and the policy precheck, plus the aggregate risk, touched
 * URIs and the approval flag (spec §8.2.2).
 */
export async function buildPlan(hub, statements, exec = {}) {
  const actor = exec.actor ?? 'human'
  const steps = []
  const touches = new Set()
  let maxRisk = 'R0'
  let requiresApproval = false
  let index = 0
  for (const statement of statements) {
    index += 1
    if (statement.cmd === 'intent') {
      const planned = await hub.intents?.plan?.(statement.text, { ...exec, dryRun: true })
      if (planned?.ok !== true) {
        steps.push({ n: index, verb: 'intent', uri: undefined, risk: 'R0', precheck: planned?.code ?? 'NOT_SUPPORTED', explain: statement.text })
        continue
      }
      const plan = planned.data
      for (const step of plan.steps ?? []) {
        steps.push({ ...step, n: steps.length + 1 })
        touches.add(step.uri)
        maxRisk = higherRisk(maxRisk, step.risk ?? 'R0')
      }
      requiresApproval = requiresApproval || Boolean(plan.requiresApproval)
      continue
    }
    let risk = 'R0'
    let uri
    if (statement.target !== undefined) {
      uri = statement.target
      const described = await hub.describe(statement.target)
      risk = statementRisk(described, statement)
    } else if (statement.kind !== undefined) {
      risk = 'R1'
    }
    const precheck = decidePrecheck(risk, actor)
    if (uri !== undefined) touches.add(uri)
    maxRisk = higherRisk(maxRisk, risk)
    if (precheck === 'APPROVAL_REQUIRED') requiresApproval = true
    steps.push({ n: index, verb: statement.cmd, uri, risk, precheck })
  }
  return {
    ok: true,
    data: {
      planId: `pl-${randomBytes(4).toString('hex')}`,
      intent: 'console.script',
      explain: `${steps.length} step(s) planned, max risk ${maxRisk}`,
      steps,
      maxRisk,
      touches: [...touches],
      requiresApproval,
      verify: [],
    },
  }
}

// ── executor ────────────────────────────────────────────────────────────────

/** Execute one parsed statement against the Hub. Always returns an envelope. */
export async function executeStatement(hub, statement, options = {}) {
  const exec = {
    actor: options.actor ?? 'human',
    // The bearer-token loopback endpoint is the local operator's own console,
    // so it may grant authority; a programmatic caller must opt in explicitly.
    ...(options.humanVerified === true ? { humanVerified: true } : {}),
    ...(options.sessionId === undefined ? {} : { session: options.sessionId }),
    ...(options.dryRun === true ? { dryRun: true } : {}),
  }
  try {
    switch (statement.cmd) {
      case 'status': return await hub.status()
      case 'history': {
        if (hub.executions === undefined) return { ok: false, code: 'NOT_SUPPORTED', message: 'no execution ledger' }
        const filters = statement.filters ?? {}
        const limit = Number.isFinite(filters.limit) ? filters.limit : 30
        const items = hub.executions.query({
          limit,
          ...filters.source === undefined ? {} : { source: filters.source },
          ...filters.verb === undefined ? {} : { verb: filters.verb },
          ...filters.ok === undefined ? {} : { ok: filters.ok },
          ...filters.uri === undefined ? {} : { uri: filters.uri },
        })
        return { ok: true, data: { items, stats: hub.executions.stats() } }
      }
      case 'help': return { ok: true, data: { commands: consoleHelp() } }
      case 'get': return await hub.get(statement.target, statement.view === undefined ? {} : { view: statement.view })
      case 'ls': return await hub.list({ kind: statement.kind, trait: statement.trait, limit: MAX_LIST_ITEMS })
      case 'describe': return await hub.describe(statement.target)
      case 'events': return await hub.invoke(statement.target, 'events', { limit: statement.limit ?? 100 }, exec)
      case 'rel': return await hub.relations(statement.target, statement.depth === undefined ? {} : { depth: statement.depth })
      case 'new': return await hub.create(statement.kind, statement.spec, exec)
      case 'set': return await hub.update(statement.target, statement.patch, exec)
      case 'del': return await hub.delete(statement.target, exec)
      case 'call': return await hub.invoke(statement.target, statement.action, statement.args, exec)
      case 'watch': return await hub.watch(statement.target, true, exec)
      case 'unwatch': return await hub.watch(statement.target, false, exec)
      case 'lease': {
        const leaseArgs = { ...(statement.scope === undefined ? {} : { scope: statement.scope }) }
        if (statement.ttl !== undefined) leaseArgs.ttl = statement.ttl
        if (statement.mode !== undefined) leaseArgs.mode = statement.mode
        if (statement.purpose !== undefined) leaseArgs.purpose = statement.purpose
        if (statement.scope !== undefined && statement.op !== 'list') leaseArgs.scope = statement.scope
        return await hub.lease(statement.op, leaseArgs, exec)
      }
      case 'focus': return { ok: true, data: { focus: statement.target } }
      case 'plan': return buildPlan(hub, statement.statements, exec)
      case 'dry': {
        const results = []
        for (const nested of statement.statements) {
          results.push({ statement: nested.cmd, envelope: await executeStatement(hub, nested, { ...options, dryRun: true }) })
        }
        return { ok: results.every(result => result.envelope?.ok !== false), data: { dryRun: true, results: results.map(result => ({ statement: result.statement, ok: result.envelope?.ok, code: result.envelope?.code })) } }
      }
      case 'batch': {
        const ops = []
        for (const nested of statement.statements) {
          if (nested.cmd === 'new') ops.push({ verb: 'create', kind: nested.kind, spec: nested.spec })
          else if (nested.cmd === 'set') ops.push({ verb: 'update', uri: nested.target, spec: nested.patch })
          else if (nested.cmd === 'del') ops.push({ verb: 'delete', uri: nested.target })
          else if (nested.cmd === 'call') ops.push({ verb: 'invoke', uri: nested.target, action: nested.action, args: nested.args })
          else throw Object.assign(new Error(`batch does not support "${nested.cmd}" statements`), { code: 'INVALID_ARGUMENT' })
        }
        return await hub.batch(ops, exec, statement.mode)
      }
      case 'intent': {
        const planned = await hub.intents?.plan?.(statement.text, exec)
        if (planned?.ok !== true) {
          return { ...planned, message: `${planned?.message ?? 'NOT_SUPPORTED'}`, hint: planned?.hint ?? 'Try a core command such as ls/get/call.' }
        }
        if (exec.dryRun === true) return planned
        return await hub.intents.exec(planned.data.planId, exec)
      }
      default: return { ok: false, code: 'NOT_SUPPORTED', message: `unsupported console command "${statement.cmd}"` }
    }
  } catch (error) {
    return failed(statement, error)
  }
}

/**
 * Execute a whole script. Returns per-statement results plus one rendered text
 * block for the CLI and for the HTTP projection.
 */
export async function executeScript(hub, text, options = {}) {
  let statements
  try {
    statements = parseScript(text)
  } catch (error) {
    return { ok: false, code: 'INVALID_ARGUMENT', message: String(error?.message ?? error), results: [], text: `ERR  parse  ${error?.message ?? error}` }
  }
  const results = []
  const blocks = []
  let focus = options.focus
  for (const statement of statements) {
    const effective = focus === undefined || statement.target !== 'active' ? statement : { ...statement, target: focus }
    const startedAt = Date.now()
    const envelope = await executeStatement(hub, effective, options)
    try {
      hub.executions?.record?.({
        source: options.source ?? 'console',
        verb: statement.cmd === 'intent' ? 'intent' : statement.cmd,
        ...effective.target === undefined ? {} : { uri: String(effective.target) },
        ...statement.action === undefined ? {} : { action: String(statement.action) },
        ...options.actor === undefined ? {} : { actor: String(options.actor) },
        ...options.sessionId === undefined ? {} : { session: String(options.sessionId) },
        ...options.traceId === undefined ? {} : { traceId: String(options.traceId) },
        ...options.requestId === undefined ? {} : { requestId: String(options.requestId) },
        ok: envelope?.ok !== false,
        ...envelope?.code === undefined ? {} : { code: envelope.code },
        durationMs: Date.now() - startedAt,
      })
    } catch { /* ledger must never break a console script */ }
    if (statement.cmd === 'focus' && envelope.ok) focus = statement.target
    results.push({ statement: statement.cmd, argument: statement.target ?? statement.kind, ok: envelope?.ok !== false, code: envelope?.code, envelope })
    blocks.push(`${statement.cmd === 'status' ? '' : ''}${renderResult(effective, envelope)}`.trim())
  }
  return { ok: results.every(result => result.ok), results, text: blocks.join('\n') }
}

/** Human-readable command list used by `help` and by GET /pm-console. */
export function consoleHelp() {
  return [
    'get <target> [view=brief|spec|status|full]',
    'ls [kind] [kind:x] [trait:x] [k=v|k~v|k<v|k>v ...]',
    'describe <target>', 'events <target> [limit=N]', 'rel <target> [depth=N]',
    'new <kind> k=v ...', 'set <target> k=v ...', 'del <target>',
    'call <target> <action> k=v ...',
    'watch <target>', 'unwatch <target>',
    'lease acquire|release|renew|list <target> [ttl=5m] [mode=exclusive] [purpose=text]',
    'focus <target>', 'plan { ... }', 'dry { ... }', 'batch(saga|stop-on-error|best-effort) { ... }',
    'history [limit=N] [source=tool|ui|console|mcp] [verb=...] [ok=true|false]',
    'status', 'help', '<intent text>',
  ]
}

// ── HTTP projection ────────────────────────────────────────────────────────

const CONSOLE_PORT_START = 3081
const CONSOLE_PORT_END = 3090
const MAX_BODY_BYTES = 262_144

function jsonResponse(body, status = 200) {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    body: JSON.stringify(body),
  }
}

/** Default token file under the DSH home; reused across activations. */
export function defaultConsoleTokenFile() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'programmatter', 'console.token')
}

/** Default endpoint record written next to the token (url + process id). */
export function defaultConsoleRecordFile() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'programmatter', 'console.json')
}

/**
 * Read the console token, creating it on first use. The file is written 0600 in
 * a 0700 directory and is reused by later activations of the same host home.
 */
export function loadConsoleToken(options = {}) {
  if (typeof options.token === 'string' && options.token.length > 0) return options.token
  const file = options.tokenFile ?? defaultConsoleTokenFile()
  try {
    const existing = readFileSync(file, 'utf8').trim()
    if (existing.length >= 16) return existing
  } catch { /* create below */ }
  const token = randomBytes(32).toString('hex')
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, `${token}\n`, { mode: 0o600 })
  } catch { /* a read-only home still lets the host serve with an ephemeral token */ }
  return token
}

/** Constant-time-ish bearer comparison: length gate, then byte-wise XOR. */
function tokenMatches(presented, expected) {
  if (typeof presented !== 'string' || presented.length === 0) return { ok: false, status: 401 }
  if (presented.length !== expected.length) return { ok: false, status: 403 }
  let diff = 0
  for (let index = 0; index < expected.length; index += 1) diff |= presented.charCodeAt(index) ^ expected.charCodeAt(index)
  return diff === 0 ? { ok: true } : { ok: false, status: 403 }
}

function bearerOf(request) {
  const header = request?.headers?.authorization ?? request?.headers?.get?.('authorization') ?? ''
  return header.startsWith('Bearer ') ? header.slice(7).trim() : ''
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('body too large'), { code: 'BODY_TOO_LARGE' })
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw.length === 0 ? {} : JSON.parse(raw)
}

function listenOnce(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = error => { server.removeListener('listening', onListening); reject(error) }
    const onListening = () => { server.removeListener('error', onError); resolve(server.address?.().port ?? port) }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
}

/**
 * The DSH Web server only answers GET/HEAD resources, so the console's write
 * endpoint runs on its own loopback HTTP server (`127.0.0.1`), bearer-token
 * authenticated, and records its URL for `pmctl` in `console.json`.
 */
export function startConsoleHttpServer(options = {}) {
  const token = options.token
  const host = options.host ?? '127.0.0.1'
  const execute = options.execute
  const actor = options.actor ?? 'human'
  const recordFile = options.recordFile ?? defaultConsoleRecordFile()
  const ports = options.port === 0
    ? [0]
    : Array.isArray(options.ports)
      ? options.ports
      : options.port === undefined
        ? Array.from({ length: CONSOLE_PORT_END - CONSOLE_PORT_START + 1 }, (_, index) => CONSOLE_PORT_START + index)
        : [options.port]

  const basePath = (options.base ?? DEFAULT_BASE).replace(/\/$/, '')

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? host}`)
    const reply = body => {
      const { status, headers } = jsonResponse(body)
      response.writeHead(status, headers)
      response.end(JSON.stringify(body))
    }
    if (url.pathname !== basePath && url.pathname !== `${basePath}/`) {
      reply({ ok: false, code: 'NOT_FOUND' })
      response.statusCode = 404
      return
    }
    const auth = tokenMatches(bearerOf(request), token)
    if (!auth.ok) {
      const body = { ok: false, code: auth.status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN', message: 'console token required' }
      response.writeHead(auth.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(JSON.stringify(body))
      return
    }
    const method = (request.method ?? 'GET').toUpperCase()
    if (method === 'GET') {
      reply({ ok: true, specification: 'pm:2.0', base: basePath, commands: consoleHelp(), actor, endpoint: endpointOf(server, host) })
      return
    }
    if (method !== 'POST') {
      response.writeHead(405, { allow: 'GET, POST', 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ ok: false, code: 'METHOD_NOT_ALLOWED' }))
      return
    }
    let payload
    try {
      payload = await readJsonBody(request)
    } catch (error) {
      const status = error?.code === 'BODY_TOO_LARGE' ? 413 : 400
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ ok: false, code: 'INVALID_ARGUMENT', message: String(error?.message ?? error) }))
      return
    }
    if (typeof payload?.script !== 'string' || payload.script.trim().length === 0) {
      response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ ok: false, code: 'INVALID_ARGUMENT', message: 'script is required' }))
      return
    }
    try {
      const outcome = await execute(payload.script, {
        actor: typeof payload.actor === 'string' ? payload.actor : actor,
        sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : undefined,
        dryRun: payload.dryRun === true,
        // The token was verified above: this caller is the local operator.
        humanVerified: true,
      })
      const status = outcome.ok ? 200 : 422
      const { headers } = jsonResponse({}, status)
      response.writeHead(status, headers)
      response.end(JSON.stringify(outcome))
    } catch (error) {
      response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ ok: false, code: 'INTERNAL', message: String(error?.message ?? error), text: String(error?.message ?? error) }))
    }
  })

  const ready = (async () => {
    let lastError
    for (const port of ports) {
      try {
        const actualPort = await listenOnce(server, host, port)
        const url = `http://${host}:${actualPort}${basePath}`
        try {
          mkdirSync(dirname(recordFile), { recursive: true, mode: 0o700 })
          writeFileSync(recordFile, `${JSON.stringify({ url, port: actualPort, pid: process.pid, startedAt: new Date().toISOString() })}\n`, { mode: 0o600 })
        } catch { /* recording is best effort */ }
        return { url, port: actualPort }
      } catch (error) {
        lastError = error
        if (error?.code !== 'EADDRINUSE') break
      }
    }
    throw lastError ?? new Error('cannot bind the console port')
  })()

  return {
    server,
    ready,
    dispose() {
      try { server.close() } catch { /* already closed */ }
      try { rmSync(recordFile, { force: true }) } catch { /* best effort */ }
    },
  }
}

function endpointOf(server, host) {
  const address = server.address?.()
  const port = typeof address === 'object' && address !== null ? address.port : undefined
  return port === undefined ? undefined : `http://${host}:${port}${DEFAULT_BASE}`
}

/**
 * Wire the console projection: loopback HTTP server (read + write) plus a
 * GET-only discovery route on the DSH Web server when one is composed.
 */
export function createConsole(ctx, hub, options = {}) {
  const token = options.token === null ? undefined : loadConsoleToken(options)
  const base = (options.base ?? DEFAULT_BASE).replace(/\/$/, '')
  const webServer = options.webServer ?? ctx.get?.('webServer')
  const mountedRoutes = []
  const disposers = []
  let projection

  // The loopback endpoint is opt-in: the real host composition passes
  // { serve: true }; unit-test contexts stay port-free. An explicit port always
  // starts one (used by the console suite).
  const wantsServer = typeof token === 'string' && token.length > 0
    && (options.port !== undefined
      || (options.serve === true && webServer !== undefined && webServer !== null))
  if (wantsServer) {
    projection = startConsoleHttpServer({
      token,
      host: options.host,
      port: options.port,
      ports: options.ports,
      recordFile: options.recordFile,
      actor: options.actor,
      execute: (script, exec = {}) => executeScript(hub, script, exec),
    })
  }

  const discoveryRoute = {
    kind: 'exact',
    path: base,
    resource: async () => {
      const endpoint = projection === undefined ? undefined : await projection.ready.catch(() => undefined)
      return new Response(JSON.stringify({
        ok: true,
        specification: 'pm:2.0',
        commands: consoleHelp(),
        endpoint: endpoint?.url,
        note: 'scripts are POSTed to the loopback endpoint with a Bearer token',
      }), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
    },
  }

  const webEnabled = typeof token === 'string' && token.length > 0 && options.discovery !== false
    && webServer !== undefined && webServer !== null && typeof webServer.register === 'function'
  if (webEnabled) {
    try {
      const dispose = webServer.register(discoveryRoute)
      if (typeof dispose === 'function') disposers.push(dispose)
      mountedRoutes.push(base)
    } catch (error) {
      if (!/duplicate/i.test(String(error?.message ?? error))) throw error
      for (const table of [webServer.exact, webServer.prefixes]) {
        try { table?.delete?.(discoveryRoute.path) } catch { /* private table */ }
      }
      const dispose = webServer.register(discoveryRoute)
      if (typeof dispose === 'function') disposers.push(dispose)
      mountedRoutes.push(base)
    }
  }

  return {
    mounted: projection !== undefined,
    base,
    token,
    tokenFile: options.tokenFile ?? defaultConsoleTokenFile(),
    routes: mountedRoutes,
    ready: projection === undefined ? Promise.resolve(undefined) : projection.ready,
    getEndpoint: () => projection === undefined ? undefined : projection.ready,
    execute: (script, exec = {}) => executeScript(hub, script, exec),
    dispose() {
      for (const dispose of disposers.reverse()) { try { dispose() } catch { /* ignore */ } }
      disposers.length = 0
      mountedRoutes.length = 0
      projection?.dispose()
    },
  }
}

export { ParseError, CORE_COMMANDS }
