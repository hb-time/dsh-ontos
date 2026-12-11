/** Matter provider for pending human decisions: `pm://dsh/approval/<id>`. */

import { fail, makeUri, meta, ok } from '@local/pm-core/core.js'

const json = value => {
  try { return JSON.parse(JSON.stringify(value)) } catch { return String(value) }
}

const HUMAN_ONLY = { humanOnly: true, risk: 'R2', idempotent: false, allowedIn: ['busy'], returns: 'result', compensate: 'none' }

function toMatter(entry) {
  const subject = entry.kind === 'tool' ? entry.toolName : (entry.questions[0]?.header ?? entry.questions[0]?.question ?? 'question')
  return {
    uri: makeUri('approval', entry.id),
    kind: 'dsh/approval',
    id: entry.id,
    label: `${subject} · ${entry.session}`,
    tags: ['dsh', 'approval', entry.kind, entry.state],
    traits: ['Describable', 'Lifecycle'],
    spec: {},
    status: json(entry),
    meta: meta('dsh-approvals', {
      version: 1,
      lifecycle: entry.state === 'pending' ? 'busy' : 'ready',
    }),
    relations: [{ role: 'belongs_to', uri: makeUri('agent', entry.session) }],
  }
}

function outcomeOf(result, fallback) {
  if (!result.ok) {
    return result.reason === 'invalid'
      ? fail('INVALID_ARGUMENT', result.message)
      : fail('CONFLICT', result.message, { retryable: false, details: { reason: result.reason } })
  }
  return ok({ id: fallback.id, decided: true, decidedBy: 'pm' }, { uri: fallback.uri })
}

/**
 * @param {object} ctx plugin context
 * @param {ReturnType<import('../approvals.js').createApprovalTracker>} tracker
 */
export function approvalsProvider(ctx, tracker) {
  if (tracker === undefined || tracker === null) return undefined
  return {
    kind: 'approval',
    title: 'DSH pending approval',
    description: 'A blocking human decision one agent is waiting on: a tool approval or an ask_user_question request. Decisions are user-only.',
    traits: ['Describable', 'Lifecycle'],
    // The tracker owns the complete live set, so withdrawn requests must leave the store.
    exact: true,
    actionSpecs: {
      approve: { ...HUMAN_ONLY, description: 'Grant the request once (the asker-named approve option for an intent-tagged question).' },
      reject: { ...HUMAN_ONLY, description: 'Refuse the request.' },
      answer: { ...HUMAN_ONLY, description: 'Answer a question with a complete batch: { answers: [{ id, selected, custom? }] }.' },
    },
    list() {
      return tracker.list().map(toMatter)
    },
    get(hub, id) {
      const entry = tracker.get(id)
      return entry === undefined ? undefined : toMatter(entry)
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          approve: { ...HUMAN_ONLY, allowedIn: ['busy'] },
          reject: { ...HUMAN_ONLY, allowedIn: ['busy'] },
          answer: { ...HUMAN_ONLY, allowedIn: ['busy'], args: { answers: { type: 'array', required: true } } },
        },
        lifecycle: { states: ['busy', 'ready'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'approve', args: {} }],
      }
    },
    kindDescribe() {
      return {
        reconcile: 'observe',
        actions: {
          approve: { ...HUMAN_ONLY },
          reject: { ...HUMAN_ONLY },
          answer: { ...HUMAN_ONLY },
        },
      }
    },
    actions: {
      async approve(hub, m) {
        return outcomeOf(tracker.approve(m.id), m)
      },
      async reject(hub, m) {
        return outcomeOf(tracker.reject(m.id), m)
      },
      async answer(hub, m, args = {}) {
        const batch = Array.isArray(args?.answers) ? { answers: args.answers } : args
        return outcomeOf(tracker.answer(m.id, batch), m)
      },
    },
  }
}
