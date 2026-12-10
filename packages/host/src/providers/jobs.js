/** Matter provider for DSH background jobs. */

import { fail, makeUri, meta, ok } from '@local/pm-core/core.js'

const LIFECYCLE = { running: 'busy', stopping: 'busy', completed: 'ready', killed: 'retired', failed: 'fault' }

function callerOf(exec) {
  return exec?.agent?.session?.id
}

function toMatter(view) {
  return {
    uri: makeUri('job', view.id),
    kind: 'dsh/job',
    id: String(view.id),
    label: view.label ?? String(view.id),
    tags: ['dsh', 'job', String(view.status)],
    traits: ['Describable', 'Lifecycle'],
    spec: {},
    status: {
      state: view.status,
      progress: view.progress,
      detail: view.detail,
      startedAt: view.startedAt,
      finishedAt: view.finishedAt,
      outputTotal: view.output?.total,
      owner: view.owner?.session?.id,
    },
    meta: meta('dsh-jobs', {
      version: 1,
      lifecycle: LIFECYCLE[view.status] ?? 'ready',
      quality: view.status === 'failed' ? 'bad' : 'good',
    }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

export function jobsProvider(ctx) {
  const jobs = ctx.get('jobs')
  if (jobs === undefined) return undefined
  return {
    kind: 'job',
    title: 'DSH background job',
    description: 'A tracked background job. Output reads the non-consuming cursor; kill requests cancellation.',
    traits: ['Describable', 'Lifecycle'],
    actionSpecs: {
      output: { risk: 'R0', idempotent: true, allowedIn: ['ready', 'busy', 'retired', 'fault'], returns: 'result' },
      kill: { risk: 'R0', idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result' },
    },
    list() {
      return jobs.list(callerOf(undefined)).map(toMatter)
    },
    get(hub, id) {
      try {
        const view = jobs.get(id, callerOf(undefined))
        return view === undefined ? undefined : toMatter(view)
      } catch {
        return undefined
      }
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: Object.fromEntries(Object.keys(m.status).map(k => [`status.${k}`, { type: 'any', access: 'r' }])),
    actions: {
          output: { risk: 'R0', idempotent: true, allowedIn: ['*'], args: { from: { type: 'int' } }, returns: 'result', compensate: 'none' },
          kill: { risk: 'R0', idempotent: true, allowedIn: ['ready', 'busy'], returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['busy', 'ready', 'retired', 'fault'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'output', args: {} }],
      }
    },
    kindDescribe() {
        return {
        reconcile: 'observe',
        actions: {
        output: { risk: 'R0', idempotent: true, returns: 'result', compensate: 'none' },
        kill: { risk: 'R0', idempotent: true, returns: 'result', compensate: 'none' },
        },
        }
    },
        actions: {
      async output(hub, m, args, exec) {
        try {
          const read = jobs.readAt(m.id, Number(args?.from ?? 0), callerOf(exec))
          return ok(read, { uri: m.uri })
        } catch (error) {
          return fail('UNAVAILABLE', String(error?.message ?? error))
        }
      },
      async kill(hub, m, args, exec) {
        try {
          const outcome = jobs.kill(m.id, callerOf(exec), args?.reason)
          return ok({ outcome }, { uri: m.uri })
        } catch (error) {
          return fail(error?.code === 'JOB_FOREIGN_SESSION' ? 'PERMISSION_DENIED' : 'UNAVAILABLE', String(error?.message ?? error))
        }
      },
    },
  }
}
