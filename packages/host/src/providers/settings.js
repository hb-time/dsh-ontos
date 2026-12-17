/**
 * Matter providers for DSH settings and slash commands.
 */

import { fail, makeUri, meta, ok } from '@local/pm-core/core.js'

const json = value => {
  try { return JSON.parse(JSON.stringify(value)) } catch { return String(value) }
}

/** `dsh/setting` — one namespace of live plugin configuration. */
export function settingsProvider(ctx) {
  const settings = ctx.get('settings')
  const toMatter = descriptor => ({
    uri: makeUri('setting', descriptor.ns),
    kind: 'dsh/setting',
    id: String(descriptor.ns),
    label: `settings ${descriptor.ns}`,
    tags: ['dsh', 'setting'],
    traits: ['Describable', 'Configurable'],
    spec: json(descriptor.user ?? {}),
    status: json({
      ns: descriptor.ns,
      value: descriptor.value,
      base: descriptor.base,
      user: descriptor.user,
      revision: descriptor.revision,
      applies: descriptor.applies,
      autoGenerate: descriptor.autoGenerate,
      secrets: descriptor.secrets,
    }),
    meta: meta('settings', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  })
  // `settings.describe()` validates every active plugin schema and is by far
  // the most expensive provider read. The descriptor set only changes when a
  // settings document changes, so keep the converted snapshot between syncs
  // and invalidate it from the settings service event (plus a slow TTL for
  // services that do not emit events).
  const CACHE_TTL_MS = 30_000
  let cache
  const invalidate = () => { cache = undefined }
  if (typeof ctx?.on === 'function') {
    try { ctx.on('settings/document-updated', invalidate) } catch { /* host without the event */ }
  }
  const items = () => {
    if (settings === undefined) return []
    const now = Date.now()
    if (cache === undefined || now - cache.at >= CACHE_TTL_MS) {
      const descriptors = settings.describe()
      cache = { at: now, list: (Array.isArray(descriptors) ? descriptors : []).map(toMatter) }
    }
    return cache.list
  }
  return {
    kind: 'setting',
    title: 'DSH settings namespace',
    description: 'One live plugin configuration namespace. Values are redacted for secrets; update applies a merge patch with optimistic revision.',
    traits: ['Describable', 'Configurable'],
    actionSpecs: {
      update: { risk: 'R1', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      replace: { risk: 'R2', idempotent: true, allowedIn: ['ready'], returns: 'result' },
    },
    list() {
      return items()
    },
    get(hub, id) {
      return items().find(item => item.id === String(id))
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: { 'spec.<key>': { type: 'any', access: 'rw', risk: 'R1', description: 'Merge-patched user values' } },
        actions: {
          update: { risk: 'R1', idempotent: true, allowedIn: ['ready'], args: { patch: { type: 'object', required: true }, expectedRevision: { type: 'int' } }, returns: 'result', compensate: 'none' },
          replace: { risk: 'R2', idempotent: true, allowedIn: ['ready'], args: { section: { type: 'object', required: true }, expectedRevision: { type: 'int' } }, returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'update', args: { patch: { maxParallelToolCalls: 8 } } }],
      }
    },
    kindDescribe() {
      return {
        reconcile: 'direct',
        actions: {
          update: { risk: 'R1', returns: 'result' },
          replace: { risk: 'R2', returns: 'result' },
        },
      }
    },
    async update(hub, matter, patch, exec) {
      if (settings === undefined) return fail('NOT_SUPPORTED', 'settings service is not mounted')
      try {
        await settings.update(matter.id, patch ?? {}, matter.status.revision)
        invalidate()
        return ok({ ns: matter.id, patch })
      } catch (error) {
        const conflict = String(error?.code ?? '') === 'SETTINGS_CONFLICT' || /conflict/i.test(String(error?.message))
        return conflict
          ? fail('CONFLICT', 'settings changed since it was read', { retryable: true, details: { ns: matter.id } })
          : fail('INVALID_ARGUMENT', String(error?.message ?? error))
      }
    },
    actions: {
      async update(hub, m, args) {
        if (settings === undefined) return fail('NOT_SUPPORTED', 'settings service is not mounted')
        const patch = args?.patch
        if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return fail('INVALID_ARGUMENT', 'update requires patch object')
        try {
          await settings.update(m.id, patch, args?.expectedRevision ?? m.status.revision)
          invalidate()
          return ok({ ns: m.id, patch }, { uri: m.uri })
        } catch (error) {
          const conflict = String(error?.code ?? '') === 'SETTINGS_CONFLICT' || /conflict/i.test(String(error?.message))
          return conflict
            ? fail('CONFLICT', 'settings changed since it was read', { retryable: true, details: { ns: m.id } })
            : fail('INVALID_ARGUMENT', String(error?.message ?? error))
        }
      },
      async replace(hub, m, args) {
        if (settings === undefined) return fail('NOT_SUPPORTED', 'settings service is not mounted')
        const section = args?.section
        if (section === null || typeof section !== 'object' || Array.isArray(section)) return fail('INVALID_ARGUMENT', 'replace requires section object')
        try {
          await settings.replace(m.id, section, args?.expectedRevision ?? m.status.revision)
          invalidate()
          return ok({ ns: m.id, section }, { uri: m.uri })
        } catch (error) {
          const conflict = String(error?.code ?? '') === 'SETTINGS_CONFLICT' || /conflict/i.test(String(error?.message))
          return conflict
            ? fail('CONFLICT', 'settings changed since it was read', { retryable: true })
            : fail('INVALID_ARGUMENT', String(error?.message ?? error))
        }
      },
    },
  }
}

/** `dsh/command` — registered human slash commands. */
export function commandsProvider(ctx) {
  const commands = ctx.get('commands')
  const toMatter = definition => ({
    uri: makeUri('command', definition.name),
    kind: 'dsh/command',
    id: definition.name,
    label: `/${definition.name}`,
    tags: ['dsh', 'command'],
    traits: ['Describable'],
    spec: {},
    status: json({
      name: definition.name,
      description: definition.description,
      input: definition.input,
      definitionId: definition.definitionId,
    }),
    meta: meta('commands', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  })
  const catalog = () => {
    if (commands === undefined) return []
    const entries = typeof commands.catalog === 'function' ? commands.catalog() : commands.list?.()
    return Array.isArray(entries) ? entries : []
  }
  return {
    kind: 'command',
    title: 'DSH slash command',
    description: 'A registered human-facing slash command. Read-only in this projection; humans invoke it from the composer.',
    traits: ['Describable'],
    policyMode: 'delegated',
    list() { return catalog().map(toMatter) },
    get(hub, id) { return catalog().map(toMatter).find(m => m.id === id) },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {},
        lifecycle: { states: ['ready'] },
      }
    },
    kindDescribe() { return { reconcile: 'observe', actions: {} } },
    actions: {},
  }
}
