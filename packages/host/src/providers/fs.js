/** Matter provider for workspace files: bounded reads plus writes routed through DSH tools. */

import { fail, makeUri, meta, ok } from '@local/pm-core/core.js'
import { invokeDshTool } from '../invoke.js'

const MAX_FILES = 120
const MAX_TEXT = 12_000

function toMatter(target, info, label, cwd) {
  return {
    uri: makeUri('fs', label),
    kind: 'dsh/fs',
    id: label,
    label,
    tags: ['dsh', 'fs', info?.type ?? 'other'],
    traits: ['Describable'],
    spec: {},
    status: {
      displayPath: target.displayPath,
      type: info?.type,
      size: info?.size,
      cwd,
    },
    meta: meta('dsh-fs', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

export function fsProvider(ctx) {
  const fs = ctx.get('fs')
  const workingDirectory = ctx.get('workingDirectory')
  if (fs === undefined) return undefined

  async function cwdFor(opts = {}) {
    if (workingDirectory === undefined) return undefined
    if (opts.agent !== undefined) {
      try { return await workingDirectory.ensure(opts.agent, opts.signal) } catch { /* fall through */ }
    }
    return workingDirectory.defaultDirectory
  }

  async function resolvePath(path, opts) {
    const cwd = await cwdFor(opts)
    return fs.resolve(path, { ...cwd === undefined ? {} : { cwd }, ...opts.signal === undefined ? {} : { signal: opts.signal } })
  }

  // A directory listing plus one stat per entry is too costly to repeat on
  // every 250ms hub sync; a short per-cwd TTL keeps the projection fresh enough.
  const FS_TTL_MS = 3_000
  let listCache = { key: '', at: 0, matters: undefined }

  return {
    kind: 'fs',
    title: 'DSH workspace file',
    description: 'A file in the Harness workspace. read is bounded; write and edit go through the Harness write/edit tools so their sandbox and approval policy applies.',
    traits: ['Describable'],
    // Writes reuse the Harness tool pipeline, whose policy already gates them.
    policyMode: 'delegated',
    actionSpecs: {
      read: { risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result' },
      write: { risk: 'R2', idempotent: false, allowedIn: ['ready'], returns: 'result' },
      edit: { risk: 'R2', idempotent: false, allowedIn: ['ready'], returns: 'result' },
    },
    async list(hub, opts = {}) {
      const cwd = await cwdFor(opts)
      if (cwd === undefined) return []
      const cacheKey = String(cwd)
      if (listCache.matters !== undefined && listCache.key === cacheKey && Date.now() - listCache.at < FS_TTL_MS) {
        return listCache.matters
      }
      try {
        const target = await fs.resolve(cwd, opts.signal === undefined ? {} : { signal: opts.signal })
        const entries = await fs.listDir(target, opts.signal)
        const out = []
        for (const entry of entries.slice(0, MAX_FILES)) {
          const info = await fs.stat(entry.target, opts.signal).catch(() => undefined)
          out.push(toMatter(entry.target, info, entry.name, cwd))
        }
        listCache = { key: cacheKey, at: Date.now(), matters: out }
        return out
      } catch {
        return []
      }
    },
    async get(hub, id, opts = {}) {
      try {
        const target = await resolvePath(decodePath(id), opts)
        const info = await fs.stat(target, opts.signal).catch(() => undefined)
        if (info === undefined) return undefined
        return toMatter(target, info, id, await cwdFor(opts))
      } catch {
        return undefined
      }
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'observe',
        fields: Object.fromEntries(Object.keys(m.status).map(key => [`status.${key}`, { type: 'any', access: 'r' }])),
        actions: {
          read: { risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
          write: { risk: 'R2', idempotent: false, allowedIn: ['ready'], args: { content: { type: 'string', required: true } }, returns: 'result', compensate: 'none' },
          edit: { risk: 'R2', idempotent: false, allowedIn: ['ready'], args: { oldString: { type: 'string', required: true }, newString: { type: 'string', required: true }, replaceAll: { type: 'bool' } }, returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'read', args: {} }],
      }
    },
    kindDescribe() {
      return {
        reconcile: 'observe',
        actions: {
          read: { risk: 'R0', returns: 'result' },
          write: { risk: 'R2', returns: 'result' },
          edit: { risk: 'R2', returns: 'result' },
        },
      }
    },
    actions: {
      async read(hub, m, args, exec) {
        try {
          const target = await resolvePath(decodePath(m.id), exec)
          const text = await fs.readText(target, exec.signal)
          const truncated = text.length > MAX_TEXT
          return ok({ path: target.displayPath, content: truncated ? `${text.slice(0, MAX_TEXT)}\n… [truncated]` : text }, {
            uri: m.uri,
            ...truncated ? { warnings: ['content truncated'] } : {},
          })
        } catch (error) {
          return fail('UNAVAILABLE', String(error?.message ?? error))
        }
      },
      async write(hub, m, args, exec) {
        if (typeof args?.content !== 'string') return fail('INVALID_ARGUMENT', 'write requires content')
        const target = await resolvePath(decodePath(m.id), exec).catch(() => undefined)
        const path = target?.displayPath ?? decodePath(m.id)
        return invokeDshTool(ctx, 'write', { file_path: path, content: args.content }, exec)
      },
      async edit(hub, m, args, exec) {
        if (typeof args?.oldString !== 'string' || typeof args?.newString !== 'string') {
          return fail('INVALID_ARGUMENT', 'edit requires oldString and newString')
        }
        const target = await resolvePath(decodePath(m.id), exec).catch(() => undefined)
        const path = target?.displayPath ?? decodePath(m.id)
        return invokeDshTool(ctx, 'edit', {
          file_path: path,
          old_string: args.oldString,
          new_string: args.newString,
          replace_all: args.replaceAll === true,
        }, exec)
      },
    },
  }
}

function decodePath(id) {
  try { return decodeURIComponent(id) } catch { return id }
}
