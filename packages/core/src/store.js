/**
 * ProgramMatter object store: versioning, diffs, event log, watches.
 *
 * Providers stay stateless observers; the store owns the durable-ish snapshot
 * identity (version / generation / observedGeneration), computes field diffs on
 * refresh, and keeps a bounded event log that `subscribe` replays by cursor.
 */

import { hlc } from './core.js'

const MAX_EVENTS = 4000
const DEFAULT_SYNC_INTERVAL_MS = 250

/** Stable JSON for structural comparison (sorted keys). */
export function stableJson(value) {
  return JSON.stringify(sortKeys(value))
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value === null || typeof value !== 'object') return value
  const out = {}
  for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key])
  return out
}

function diffFields(prev, next) {
  const diff = {}
  if (prev === undefined) return diff
  const keys = new Set([...Object.keys(prev ?? {}), ...Object.keys(next ?? {})])
  for (const key of keys) {
    if (prev?.[key] === undefined && next?.[key] === undefined) continue
    if (stableJson(prev?.[key]) !== stableJson(next?.[key])) diff[key] = { from: prev?.[key], to: next?.[key] }
  }
  return diff
}

export class PmStore {
  constructor() {
    this.objects = new Map()
    this.events = []
    this.seq = 0
    this.oldestSeq = 0
    this.watched = new Set()
    this.lastSync = 0
    this.node = 'dsh'
  }

  get(uri) {
    return this.objects.get(uri)
  }

  all() {
    return [...this.objects.values()]
  }

  uris() {
    return [...this.objects.keys()]
  }

  isWatched(uri) {
    return this.watched.has(uri)
  }

  setWatched(uri, on) {
    if (on) this.watched.add(uri)
    else this.watched.delete(uri)
    return this.watched.has(uri)
  }

  /** Append one event and trim retention. */
  emit(type, matter, extra = {}) {
    this.seq += 1
    const event = {
      seq: this.seq,
      type,
      uri: matter.uri,
      kind: matter.kind,
      version: matter.meta.version,
      at: hlc(this.node),
      source: matter.meta.source,
      ...extra,
    }
    this.events.push(event)
    try { this.onEmit?.(event) } catch { /* observers never break the store */ }
    if (this.events.length > MAX_EVENTS) {
      const drop = this.events.length - MAX_EVENTS
      this.events.splice(0, drop)
      this.oldestSeq = this.events[0]?.seq ?? this.seq
    }
    return event
  }

  /**
   * Insert or update one snapshot. Unchanged observations produce no event
   * (P: diff noise is a defect). Late/duplicate provider snapshots cannot lower
   * a version because the store owns version arithmetic.
   */
  upsert(raw, opts = {}) {
    const now = hlc(this.node)
    const prev = this.objects.get(raw.uri)
    const observedAt = opts.observedAt ?? now

    if (prev === undefined) {
      const generation = Object.keys(raw.spec ?? {}).length > 0 ? 1 : 0
      const matter = {
        ...raw,
        meta: {
          ...raw.meta,
          version: 1,
          generation,
          observedGeneration: raw.meta?.observedGeneration ?? generation,
          lifecycle: raw.meta?.lifecycle ?? 'ready',
          quality: raw.meta?.quality ?? 'good',
          observedAt,
          createdAt: now,
          updatedAt: now,
          source: raw.meta?.source ?? 'provider',
          binding: raw.meta?.binding ?? 'real',
          conditions: raw.meta?.conditions ?? [],
        },
        tags: raw.tags ?? [],
        traits: raw.traits ?? [],
        spec: raw.spec ?? {},
        status: raw.status ?? {},
      }
      this.objects.set(matter.uri, matter)
      this.emit('created', matter)
      return { matter, changed: true, event: 'created' }
    }

    const specChanged = stableJson(prev.spec) !== stableJson(raw.spec ?? prev.spec)
    const statusChanged = stableJson(prev.status) !== stableJson(raw.status ?? prev.status)
    const lifecycleChanged = (raw.meta?.lifecycle ?? prev.meta.lifecycle) !== prev.meta.lifecycle
    const qualityChanged = (raw.meta?.quality ?? prev.meta.quality) !== prev.meta.quality
    const labelChanged = raw.label !== prev.label
    const traitsChanged = stableJson(raw.traits ?? prev.traits) !== stableJson(prev.traits)
    const relationsChanged = stableJson(raw.relations ?? prev.relations ?? []) !== stableJson(prev.relations ?? [])
    if (!specChanged && !statusChanged && !lifecycleChanged && !qualityChanged && !labelChanged && !traitsChanged && !relationsChanged) {
      return { matter: prev, changed: false }
    }

    const generation = prev.meta.generation + (specChanged ? 1 : 0)
    const matter = {
      ...prev,
      ...raw,
      spec: raw.spec ?? prev.spec,
      status: raw.status ?? prev.status,
      tags: raw.tags ?? prev.tags,
      traits: raw.traits ?? prev.traits,
      meta: {
        ...prev.meta,
        ...raw.meta,
        version: prev.meta.version + 1,
        generation,
        observedGeneration: raw.meta?.observedGeneration ?? (raw.meta?.reconcile === 'async' ? prev.meta.observedGeneration : generation),
        lifecycle: raw.meta?.lifecycle ?? prev.meta.lifecycle,
        quality: raw.meta?.quality ?? prev.meta.quality,
        observedAt,
        createdAt: prev.meta.createdAt,
        updatedAt: now,
        source: raw.meta?.source ?? prev.meta.source,
        binding: raw.meta?.binding ?? prev.meta.binding,
        conditions: raw.meta?.conditions ?? prev.meta.conditions ?? [],
      },
    }
    this.objects.set(matter.uri, matter)

    let emitted = 'updated'
    if (lifecycleChanged) emitted = 'lifecycle_changed'
    else if (qualityChanged) emitted = 'quality_changed'
    this.emit(emitted, matter, {
      diff: specChanged || statusChanged ? { ...diffFields(prev.spec, matter.spec), ...diffFields(prev.status, matter.status) } : undefined,
    })
    if (lifecycleChanged && prev.meta.lifecycle !== 'ready' && matter.meta.lifecycle === 'ready') {
      this.emit('reconciled', matter)
    }
    return { matter, changed: true, event: emitted }
  }

  remove(uri, reason = 'removed') {
    const prev = this.objects.get(uri)
    if (prev === undefined) return false
    this.objects.delete(uri)
    this.watched.delete(uri)
    this.emit('deleted', prev, { reason })
    return true
  }

  /** Mark objects stale when a provider declares a freshness budget. */
  enforceFreshness(maxAgeByKind, nowMs = Date.now()) {
    for (const matter of this.objects.values()) {
      const maxAge = maxAgeByKind[matter.kind]
      if (maxAge === undefined || matter.meta.quality === 'bad') continue
      const observed = Number(String(matter.meta.observedAt ?? '').split('.')[0]) || 0
      if (observed === 0) continue
      if (nowMs - observed > maxAge && matter.meta.quality !== 'stale') {
        matter.meta.quality = 'stale'
        matter.meta.version += 1
        matter.meta.updatedAt = hlc(this.node)
        this.emit('quality_changed', matter, { diff: { quality: { from: 'good', to: 'stale' } } })
      }
    }
  }

  /** Events after `since`, optionally filtered by selector. */
  eventsSince(since, selector = {}, limit = 200) {
    if (since < this.oldestSeq) return { resync: true, events: [], nextSeq: this.seq }
    const out = []
    for (const event of this.events) {
      if (event.seq <= since) continue
      if (!matchesSelector(event, selector)) continue
      out.push(event)
      if (out.length >= limit) break
    }
    return { resync: false, events: out, nextSeq: out.at(-1)?.seq ?? Math.max(since, this.seq) }
  }

  stats() {
    const byKind = {}
    const byQuality = {}
    const byLifecycle = {}
    for (const matter of this.objects.values()) {
      byKind[matter.kind] = (byKind[matter.kind] ?? 0) + 1
      byQuality[matter.meta.quality] = (byQuality[matter.meta.quality] ?? 0) + 1
      byLifecycle[matter.meta.lifecycle] = (byLifecycle[matter.meta.lifecycle] ?? 0) + 1
    }
    return { objects: this.objects.size, byKind, byQuality, byLifecycle, events: this.seq, oldestSeq: this.oldestSeq }
  }
}

export function matchesSelector(event, selector = {}) {
  if (selector.uri !== undefined && event.uri !== selector.uri) return false
  if (selector.uriPrefix !== undefined && !event.uri.startsWith(selector.uriPrefix)) return false
  if (selector.kind !== undefined && event.kind !== selector.kind) return false
  if (selector.trait !== undefined) return true // trait lives on the object, resolved by callers
  if (Array.isArray(selector.types) && selector.types.length > 0 && !selector.types.includes(event.type)) return false
  return true
}

export { DEFAULT_SYNC_INTERVAL_MS }
