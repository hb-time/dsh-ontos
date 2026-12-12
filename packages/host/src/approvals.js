/**
 * Pending human decisions: tool approvals and `ask_user_question` requests.
 *
 * DSH routes both through scoped waterfalls (`approval/request` and
 * `user-questions/request`). This tracker joins each waterfall as a
 * pass-through listener: it always delegates with `next()`, so the deployment's
 * own answerer (the conversation card) keeps the request, and it races that
 * answer against a decision the operator makes on the ProgramMatter bus. The
 * first settlement wins; the loser's late answer is discarded by the seam.
 *
 * The tracker never invents a decision. A decision is only accepted from the
 * `dsh/approval` provider actions, which the policy layer restricts to human
 * actors, and an answer batch must name exactly the options the asker offered.
 */

import { randomUUID } from 'node:crypto'

const HISTORY_LIMIT = 50
const MAX_TEXT = 4000
const MAX_OPTIONS = 20

function clip(value, limit = MAX_TEXT) {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, limit) : undefined
}

function sessionOf(request) {
  const id = request?.agent?.session?.id ?? request?.agent?.id
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

function intentView(intent) {
  if (intent === undefined || intent === null || typeof intent !== 'object') return undefined
  const view = { kind: String(intent.kind) }
  for (const key of ['approve', 'reject', 'always']) {
    const value = clip(intent[key], 200)
    if (value !== undefined) view[key] = value
  }
  return view
}

function questionView(question) {
  const intent = intentView(question?.intent)
  return {
    id: String(question?.id ?? ''),
    question: clip(question?.question) ?? '',
    ...clip(question?.header, 200) === undefined ? {} : { header: clip(question.header, 200) },
    ...clip(question?.detail) === undefined ? {} : { detail: clip(question.detail) },
    ...question?.multiSelect === true ? { multiSelect: true } : {},
    options: (Array.isArray(question?.options) ? question.options : []).slice(0, MAX_OPTIONS).map(option => ({
      label: String(option?.label ?? ''),
      ...clip(option?.description, 500) === undefined ? {} : { description: clip(option.description, 500) },
    })),
    ...intent === undefined ? {} : { intent },
  }
}

function displayReasonOf(request) {
  const value = request?.displayReason
  if (value === undefined || value === null || typeof value !== 'object') return undefined
  const out = {}
  for (const [locale, copy] of Object.entries(value)) {
    if (typeof copy === 'string') out[locale] = copy.slice(0, 500)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function stateOfOutcome(kind, outcome) {
  if (kind === 'question') return outcome !== null && typeof outcome === 'object' ? 'answered' : 'unavailable'
  if (outcome === 'allowed-once') return 'allowed'
  if (outcome === 'rejected') return 'rejected'
  if (outcome === 'cancelled') return 'cancelled'
  return 'unavailable'
}

/**
 * Validate one answer batch against the questions the asker actually asked.
 * @returns an error message, or undefined when the batch is acceptable.
 */
export function validateAnswers(questions, batch) {
  if (batch === null || typeof batch !== 'object' || !Array.isArray(batch.answers)) {
    return 'answers must be { answers: [{ id, selected, custom? }] }'
  }
  const seen = new Set()
  for (const item of batch.answers) {
    if (item === null || typeof item !== 'object' || typeof item.id !== 'string') return 'each answer needs a question id'
    if (seen.has(item.id)) return `question "${item.id}" is answered twice`
    const question = questions.find(candidate => candidate.id === item.id)
    if (question === undefined) return `question "${item.id}" was not asked`
    if (!Array.isArray(item.selected) || !item.selected.every(label => typeof label === 'string')) {
      return `answer "${item.id}": selected must be an array of option labels`
    }
    const offered = new Set(question.options.map(option => option.label))
    for (const label of item.selected) {
      if (!offered.has(label)) return `answer "${item.id}": "${label}" is not an offered option`
    }
    if (question.multiSelect !== true && item.selected.length > 1) return `question "${item.id}" is single-select`
    if (item.custom !== undefined && typeof item.custom !== 'string') return `answer "${item.id}": custom must be a string`
    seen.add(item.id)
  }
  if (seen.size !== questions.length) return `the batch must answer each of the ${questions.length} question(s) exactly once`
  return undefined
}

/**
 * Build the answer batch for an intent-tagged question (`plan-review` or
 * `approval`), where approve and reject are named by the asker.
 * @returns `{ answers }` or `{ error }`.
 */
export function intentAnswer(questions, verdict) {
  if (questions.length !== 1 || questions[0].intent === undefined) {
    return { error: 'approve/reject needs one intent-tagged question; use answer with a full batch' }
  }
  const question = questions[0]
  const intent = question.intent
  const labels = question.options.map(option => option.label)
  let label
  if (verdict === 'approve') {
    label = intent.approve
    if (!labels.includes(label)) return { error: 'the asker named no approve option' }
  } else {
    label = intent.reject ?? labels.find(candidate => candidate !== intent.approve)
    if (label === undefined || !labels.includes(label)) return { error: 'the asker offered no reject option' }
  }
  return { answers: [{ id: question.id, selected: [label] }] }
}

/**
 * Track pending human decisions for one plugin activation.
 * @param {object} ctx plugin context (its `on` registers pass-through listeners)
 * @param {{ now?: () => number, historyLimit?: number }} [options]
 */
export function createApprovalTracker(ctx, options = {}) {
  const now = options.now ?? (() => Date.now())
  const historyLimit = options.historyLimit ?? HISTORY_LIMIT
  const pending = new Map()
  const history = []
  const listeners = new Set()
  let counter = 0
  let disposed = false

  const publish = () => {
    for (const listener of listeners) {
      try { listener() } catch { /* a subscriber must not break the seam */ }
    }
  }

  const remember = (entry) => {
    history.unshift(entry)
    if (history.length > historyLimit) history.length = historyLimit
  }

  const view = (entry) => {
    const { settle, onAbort, claimed, ...rest } = entry
    void settle; void onAbort; void claimed
    return { ...rest }
  }

  const finish = (entry, state, decidedBy, outcome) => {
    if (entry.state !== 'pending') return
    entry.state = state
    entry.decidedBy = decidedBy
    entry.decidedAt = new Date(now()).toISOString()
    if (outcome !== undefined) entry.outcome = outcome
    pending.delete(entry.id)
    remember(entry)
    publish()
  }

  const track = (kind, request, next) => {
    const session = sessionOf(request)
    if (disposed || session === undefined) return next()
    counter += 1
    const entry = {
      id: `apr-${now().toString(36)}-${counter}-${randomUUID().slice(0, 8)}`,
      kind,
      state: 'pending',
      session,
      askedAt: new Date(now()).toISOString(),
      ...kind === 'tool'
        ? {
          toolName: String(request.toolName ?? 'tool'),
          ...clip(request.callId, 200) === undefined ? {} : { callId: clip(request.callId, 200) },
          ...clip(request.reason) === undefined ? {} : { reason: clip(request.reason) },
          ...displayReasonOf(request) === undefined ? {} : { displayReason: displayReasonOf(request) },
        }
        : {
          questions: (Array.isArray(request.questions) ? request.questions : []).map(questionView),
          ...clip(request.wait?.callId, 200) === undefined ? {} : { callId: clip(request.wait.callId, 200) },
          ...request.wait?.timed === true ? { timed: true } : {},
        },
      decidedAt: undefined,
      decidedBy: undefined,
    }
    let settle
    const mine = new Promise(resolve => { settle = resolve })
    entry.settle = value => settle(value)
    entry.claimed = false
    // Delegate first: the deployment's own answerer always gets the request.
    let downstream
    try { downstream = Promise.resolve(next()) } catch (error) { downstream = Promise.reject(error) }
    pending.set(entry.id, entry)
    const signal = request.signal
    const onAbort = () => finish(entry, 'cancelled', 'cancelled')
    if (signal !== undefined && typeof signal.addEventListener === 'function') {
      entry.onAbort = onAbort
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
    }
    publish()
    const release = () => {
      if (signal !== undefined && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort)
    }
    return Promise.race([mine, downstream]).then(
      outcome => {
        release()
        finish(entry, stateOfOutcome(kind, outcome), entry.claimed ? 'pm' : 'answerer', kind === 'tool' ? outcome : undefined)
        return outcome
      },
      error => {
        release()
        finish(entry, kind === 'question' ? 'unavailable' : stateOfOutcome(kind, undefined), entry.claimed ? 'pm' : 'answerer')
        throw error
      },
    )
  }

  const decide = (id, outcome) => {
    const entry = pending.get(id)
    if (entry === undefined) return { ok: false, reason: 'not-pending', message: 'this request was already decided or withdrawn' }
    if (entry.claimed) return { ok: false, reason: 'already-claimed', message: 'a decision is already on its way' }
    if (entry.kind === 'tool') {
      if (outcome !== 'allowed-once' && outcome !== 'rejected') {
        return { ok: false, reason: 'invalid', message: 'a tool approval is decided with allowed-once or rejected' }
      }
    } else {
      const problem = validateAnswers(entry.questions, outcome)
      if (problem !== undefined) return { ok: false, reason: 'invalid', message: problem }
    }
    entry.claimed = true
    entry.settle(outcome)
    return { ok: true }
  }

  const decideIntent = (id, verdict) => {
    const entry = pending.get(id)
    if (entry === undefined) return { ok: false, reason: 'not-pending', message: 'this request was already decided or withdrawn' }
    if (entry.kind !== 'question') return { ok: false, reason: 'invalid', message: 'a tool approval is decided with approve or reject' }
    const batch = intentAnswer(entry.questions, verdict)
    if (batch.error !== undefined) return { ok: false, reason: 'invalid', message: batch.error }
    return decide(id, batch)
  }

  const disposers = []
  if (typeof ctx?.on === 'function') {
    // `prepend` is load-bearing: the Web application's remote answerer bridges
    // these waterfalls to the browser and returns without calling `next()`
    // once a client answers, so a listener registered after it would never run
    // (the lane surface would stay empty while approvals are pending). As the
    // outermost listener this tracker delegates with `next()` immediately and
    // observes whichever answerer settles the race.
    const first = { prepend: true }
    disposers.push(ctx.on('approval/request', (request, next) => track('tool', request, next), first))
    disposers.push(ctx.on('user-questions/request', (request, next) => track('question', request, next), first))
  }

  return {
    list(filter = {}) {
      const entries = [...pending.values(), ...history]
        .filter(entry => filter.session === undefined || entry.session === filter.session)
        .filter(entry => filter.state === undefined || entry.state === filter.state)
      return entries.map(view)
    },
    pendingFor(sessionId) {
      return [...pending.values()].filter(entry => entry.session === sessionId).map(view)
    },
    get(id) {
      const entry = pending.get(id) ?? history.find(candidate => candidate.id === id)
      return entry === undefined ? undefined : view(entry)
    },
    decide,
    approve: id => (pending.get(id)?.kind === 'tool' ? decide(id, 'allowed-once') : decideIntent(id, 'approve')),
    reject: id => (pending.get(id)?.kind === 'tool' ? decide(id, 'rejected') : decideIntent(id, 'reject')),
    answer: (id, answers) => decide(id, answers),
    stats() {
      const byKind = { tool: 0, question: 0 }
      for (const entry of pending.values()) byKind[entry.kind] = (byKind[entry.kind] ?? 0) + 1
      return { pending: pending.size, byKind, history: history.length }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose() {
      disposed = true
      for (const dispose of disposers.splice(0)) {
        try { dispose() } catch { /* teardown only */ }
      }
      // Pending races keep awaiting their downstream answerer; they just stop
      // being visible, so a torn-down activation can never answer a request.
      for (const entry of [...pending.values()]) {
        pending.delete(entry.id)
        entry.state = 'cancelled'
        entry.decidedBy = 'none'
      }
      listeners.clear()
    },
  }
}
