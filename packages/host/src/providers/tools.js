/** Matter provider for DSH's registered agent tools. */

import { fail, makeUri, meta, ok } from '@ontos/core/core.js'
import { invokeDshTool } from '../invoke.js'

const HIDDEN = new Set(['pm', 'run_code'])

function riskFor(name) {
  if (/^(get|list|read|search|glob|grep|view|describe|web_fetch|web_search|job_output|skill|session_query|query)/.test(name)) return 'R0'
  if (/^(write|edit|create|update|delete|remove|send|exec|bash|pwsh|invoke|schedule|goal|todo|approve|reject|install|remove_bundle|apply_update)/.test(name)) return 'R2'
  return 'R1'
}

function toMatter(def, scope) {
  const id = def.name
  return {
    uri: makeUri('tool', id),
    kind: 'dsh/tool',
    id,
    label: id,
    tags: ['dsh', 'tool'],
    traits: ['Describable', 'Runnable'],
    spec: {},
    status: {
      description: def.description,
      parameters: def.parameters ?? {},
      deferLoading: def.deferLoading === true,
      visibleIn: scope === undefined ? 'global' : 'agent',
    },
    meta: meta('dsh-tools', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

export function toolsProvider(ctx) {
  return {
    kind: 'tool',
    title: 'DSH tool',
    description: 'An agent-facing tool registered in DeepSeek Harness. Invoke runs it through the Harness tool pipeline.',
    traits: ['Describable', 'Runnable'],
    // Tool execution already enforces the Harness policy pipeline, so the PM
    // layer delegates the decision instead of asking twice.
    policyMode: 'delegated',
    actionSpecs: {
      invoke: { risk: 'inherit', inheritedRisk: 'R1', idempotent: false, allowedIn: ['ready'], returns: 'result' },
    },
    actionRisk(action, matter) {
      return riskFor(matter.id)
    },
    async list(hub, opts = {}) {
      if (ctx?.tools === undefined) return []
      const scope = opts.scope ?? opts.agent
      // DSH 0.2 exposed definitions(scope); 0.3 renamed the root query to
      // getAll(scope). Keep the old mock/embed fallback for both.
      const definitions = typeof ctx.tools.getAll === 'function'
        ? ctx.tools.getAll(scope)
        : ctx.tools.definitions(scope)
      return definitions
        .filter(d => !HIDDEN.has(d.name))
        .map(d => toMatter(d, scope))
    },
    async get(hub, id, opts = {}) {
      if (ctx?.tools === undefined) return undefined
      const def = ctx.tools.get(id, opts.scope ?? opts.agent)
      return def === undefined || HIDDEN.has(id) ? undefined : toMatter(def, opts.scope ?? opts.agent)
    },
    async describe(hub, id, m) {
      const def = ctx?.tools === undefined ? undefined : ctx.tools.get(id)
      const parameters = def?.parameters ?? m.status.parameters
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: parameters?.properties === undefined ? {} : Object.fromEntries(
          Object.entries(parameters.properties).map(([key, value]) => [
            `args.${key}`,
            { type: value.type ?? 'object', access: 'w', description: value.description ?? '' },
          ]),
        ),
        actions: {
          invoke: {
            risk: riskFor(id),
            riskSource: 'heuristic',
            idempotent: false,
            allowedIn: ['ready'],
            args: parameters?.properties ?? {},
            returns: 'result',
            compensate: 'none',
          },
        },
        lifecycle: { states: ['ready', 'busy'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'invoke', args: { args: {} } }],
      }
    },
    kindDescribe() {
      return {
        reconcile: 'direct',
        actions: { invoke: { risk: 'R0–R2 (heuristic)', returns: 'result', compensate: 'none' } },
      }
    },
    actions: {
      async invoke(hub, m, args, exec) {
        const toolArgs = args?.args ?? args ?? {}
        if (typeof toolArgs !== 'object' || toolArgs === null || Array.isArray(toolArgs)) {
          return fail('INVALID_ARGUMENT', 'tool arguments must be an object')
        }
        const out = await invokeDshTool(ctx, m.id, toolArgs, exec)
        return {
          ...out,
          uri: m.uri,
          version: m.meta.version,
        }
      },
    },
  }
}
