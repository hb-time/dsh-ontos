/**
 * Ontos HTTP read projection: status, object listing and an SSE event
 * stream served from the same Web origin as the DSH GUI.
 *
 * These routes are read-only and deliberately redacted: they sit outside the
 * browser-trust fence, so they expose aggregates only (no session ids, no free
 * text). Every write goes through the authenticated `/pm-rpc` Connection
 * channel instead (see `channel.js`).
 */

import { monitorSnapshot } from '@ontos/core/monitor.js'

const SSE_HEARTBEAT_MS = 15_000
const MAX_SSE_CLIENTS = 32
const DEFAULT_BASE = '/pm'

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-pm-access': 'read-only-unauthenticated-redacted',
    },
  })
}

export function createHttpProjection(ctx, hub, options = {}) {
  const server = ctx.get?.('webServer')
  const base = (options.base ?? DEFAULT_BASE).replace(/\/$/, '')
  if (server === undefined || server === null || typeof server.register !== 'function') {
    return { mounted: false, base, routes: [], dispose() {} }
  }

  const clients = new Set()
  const disposers = []
  const previousHook = hub.emitHook
  // Diagnostics: proves whether the browser module runs at all, even when its
  // authenticated control channel is failing.
  const page = { hits: 0, lastAt: undefined, lastError: undefined, probes: {} }

  // Chain the SSE fan-out after whatever bridge is already installed.
  hub.emitHook = (event) => {
    try { previousHook?.(event) } catch { /* an earlier bridge never blocks the stream */ }
    for (const client of clients) {
      try { client(event) } catch { /* drop only the failing client */ }
    }
  }

  const statusPayload = async () => {
    // Refresh once so an idle server still reports current objects. The
    // ordinary sync throttle already turns this into a cheap no-op when a
    // board read just reconciled the same snapshot.
    try { await hub.sync?.({}) } catch { /* report the last snapshot */ }
    const stats = hub.store.stats()
    let takeovers = []
    try {
      takeovers = (hub.takeover?.list?.() ?? []).map(item => ({
        phase: item?.phase,
        step: item?.step,
        of: item?.of,
      }))
    } catch { takeovers = [] }
    let telemetry = null
    try { telemetry = hub.telemetry?.snapshot?.() ?? null } catch { telemetry = null }
    let client
    try {
      const modules = ctx.get?.('clientModules')
      const path = modules?.clientPath?.('@local/ontos')
      const row = modules?.graph?.()?.entries?.find?.(entry => entry.id === '@local/ontos')
      client = {
        composed: typeof path === 'string',
        path: typeof path === 'string' ? path.split('/').pop() : undefined,
        ...typeof row?.url === 'string' ? { url: row.url } : {},
        ...row?.rev === undefined ? {} : { rev: row.rev },
      }
    } catch { client = { composed: false } }
    let registry = null
    try { registry = hub.registry?.status?.() ?? null } catch { registry = null }
    let executions = null
    try { executions = hub.executions?.stats?.() ?? null } catch { executions = null }
    let monitor = null
    try {
      const snapshot = monitorSnapshot(hub)
      monitor = { ready: snapshot.health.ready, reasons: snapshot.health.reasons, alerts: snapshot.alerts.length }
    } catch { monitor = null }

    return {
      ok: true,
      page: { ...page },
      client,
      registry,
      executions,
      monitor,
      revision: hub.revision,
      binding: hub.bindingMode,
      objects: stats.objects,
      kinds: hub.kinds(),
      stats,
      leases: hub.leases.list().map(item => ({ id: item.id, expiresAt: item.expiresAt })),
      takeovers,
      telemetry,
      channel: hub.channel === undefined ? undefined : { mounted: hub.channel.mounted, channel: hub.channel.channel },
      controls: hub.controls === undefined ? undefined : {
        count: hub.controls.list().length,
        clientConnected: hub.controls.clientConnected(),
      },
      spec: 'pm:2.0',
    }
  }

  const MONITOR_ROUTE = {
    kind: 'exact',
    path: `${base}/monitor`,
    resource: async () => {
      try {
        const snapshot = monitorSnapshot(hub)
        return json({
          ok: true,
          health: snapshot.health,
          metrics: { objects: snapshot.metrics.objects, executions: snapshot.metrics.executions, approvals: snapshot.metrics.approvals, revision: snapshot.metrics.revision, binding: snapshot.metrics.binding, providers: snapshot.metrics.providers },
          alerts: snapshot.alerts,
          events: snapshot.events,
        })
      } catch (error) {
        return json({ ok: false, code: 'INTERNAL', message: String(error?.message ?? error) }, 500)
      }
    },
  }

  const METRICS_ROUTE = {
    kind: 'exact',
    path: `${base}/metrics`,
    resource: async () => {
      let lines = []
      try { lines = hub.telemetry?.snapshot?.()?.lines ?? [] } catch { lines = [] }
      const stats = (() => { try { return hub.store.stats() } catch { return { byKind: {}, byQuality: {}, byLifecycle: {} } } })()
      const extra = []
      for (const [kind, count] of Object.entries(stats.byKind ?? {}).sort()) {
        extra.push(`pm_objects{kind="${kind}"} ${count}`)
      }
      for (const [quality, count] of Object.entries(stats.byQuality ?? {}).sort()) {
        extra.push(`pm_objects_quality{quality="${quality}"} ${count}`)
      }
      extra.push(`pm_objects_total ${stats.objects ?? 0}`)
      return new Response(`${[...lines, ...extra].join('\n')}\n`, {
        status: 200,
        headers: { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' },
      })
    },
  }

  const HEALTHZ_ROUTE = {
    kind: 'exact',
    path: `${base}/healthz`,
    resource: async () => json({ ok: true, live: true, at: new Date().toISOString() }),
  }

  const READYZ_ROUTE = {
    kind: 'exact',
    path: `${base}/readyz`,
    resource: async () => {
      try {
        const snapshot = monitorSnapshot(hub)
        return json({ ok: snapshot.health.ready, ...snapshot.health }, snapshot.health.ready ? 200 : 503)
      } catch (error) {
        return json({ ok: false, ready: false, reasons: [String(error?.message ?? error)] }, 503)
      }
    },
  }

  const STATUS_ROUTE = {
    kind: 'exact',
    path: `${base}/status`,
    resource: async (request) => {
      try {
        const url = new URL(request?.url ?? `${base}/status`, 'http://x')
        if (url.searchParams.get('page') === '1') {
          page.hits += 1
          page.lastAt = new Date().toISOString()
          const probe = url.searchParams.get('probe') ?? 'unknown'
          page.probes[probe] = (page.probes[probe] ?? 0) + 1
          const error = url.searchParams.get('error')
          if (typeof error === 'string' && error.length > 0) page.lastError = `${probe}: ${error.slice(0, 200)}`
        }
      } catch { /* diagnostics only */ }
      return json(await statusPayload())
    },
  }

  const EVENTS_ROUTE = {
    kind: 'exact',
    path: `${base}/events`,
    handler: (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD', 'cache-control': 'no-store' })
        res.end()
        return
      }
      if (clients.size >= MAX_SSE_CLIENTS) {
        res.writeHead(503, { 'cache-control': 'no-store' })
        res.end()
        return
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      if (req.method === 'HEAD') { res.end(); return }
      res.write(': connected\n\n')
      const send = (event) => {
        try {
          res.write(`data: ${JSON.stringify(event)}\n\n`)
        } catch {
          cleanup()
        }
      }
      const heartbeat = setInterval(() => {
        try { res.write(': heartbeat\n\n') } catch { cleanup() }
      }, SSE_HEARTBEAT_MS)
      heartbeat.unref?.()
      let closed = false
      const cleanup = () => {
        if (closed) return
        closed = true
        clients.delete(send)
        clearInterval(heartbeat)
        try { res.end() } catch { /* already gone */ }
      }
      clients.add(send)
      req.on('close', cleanup)
      res.on('close', cleanup)
      res.on('error', cleanup)
    },
  }

  const EXECUTIONS_ROUTE = {
    kind: 'exact',
    path: `${base}/executions`,
    resource: async (request) => {
      let url
      try { url = new URL(request.url) } catch { return json({ ok: false, code: 'INVALID_ARGUMENT' }, 400) }
      const limitRaw = url.searchParams.get('limit')
      const limit = limitRaw === null ? 50 : Math.max(1, Math.min(Number(limitRaw) || 50, 500))
      const source = url.searchParams.get('source') ?? undefined
      const verb = url.searchParams.get('verb') ?? undefined
      const okParam = url.searchParams.get('ok')
      const since = url.searchParams.get('since')
      try {
        if (hub.executions === undefined) return json({ ok: false, code: 'NOT_SUPPORTED', message: 'no execution ledger' }, 200)
        const items = hub.executions.query({
          limit,
          ...source === undefined ? {} : { source },
          ...verb === undefined ? {} : { verb },
          ...okParam === null ? {} : { ok: okParam === 'true' || okParam === '1' },
          ...since === null || since === '' ? {} : { since: Number(since) },
        }).map(entry => ({
          // Redacted view: no session ids, no free text from scripts/prompts.
          id: entry.id,
          seq: entry.seq,
          at: entry.at,
          source: entry.source,
          verb: entry.verb,
          uri: entry.uri,
          action: entry.action,
          ok: entry.ok,
          code: entry.code,
          durationMs: entry.durationMs,
          traceId: entry.traceId,
          requestId: entry.requestId,
          callId: entry.callId,
        }))
        return json({ ok: true, items, total: items.length, stats: hub.executions.stats() })
      } catch (error) {
        return json({ ok: false, code: 'INTERNAL', message: String(error?.message ?? error) }, 500)
      }
    },
  }

  const OBJECTS_ROUTE = {
    kind: 'exact',
    path: `${base}/objects`,
    resource: async (request) => {
      let url
      try { url = new URL(request.url) } catch { return json({ ok: false, code: 'INVALID_ARGUMENT' }, 400) }
      const kind = url.searchParams.get('kind') ?? undefined
      const trait = url.searchParams.get('trait') ?? undefined
      const view = url.searchParams.get('view') ?? 'brief'
      const limitRaw = url.searchParams.get('limit')
      const limit = limitRaw === null ? 50 : Math.max(1, Math.min(Number(limitRaw) || 50, 500))
      try {
        const listed = await hub.list({ kind, trait, view, limit })
        if (!listed.ok) return json(listed, 200)
        return json({ ok: true, ...listed.data })
      } catch (error) {
        return json({ ok: false, code: 'INTERNAL', message: String(error?.message ?? error) }, 500)
      }
    },
  }

  /**
   * Register one route, reclaiming our own path when an aborted activation left
   * a stale registration behind (the Web server refuses duplicate paths, and a
   * thrown `apply` cannot dispose what it registered afterwards).
   */
  const registerRoute = (route) => {
    try {
      return server.register(route)
    } catch (error) {
      if (!/duplicate/i.test(String(error?.message ?? error))) throw error
      for (const table of [server.exact, server.prefixes]) {
        try {
          if (table !== null && typeof table === 'object' && typeof table.delete === 'function') table.delete(route.path)
        } catch { /* private table, keep the original error */ }
      }
      return server.register(route)
    }
  }

  for (const route of [STATUS_ROUTE, EVENTS_ROUTE, OBJECTS_ROUTE, EXECUTIONS_ROUTE, MONITOR_ROUTE, METRICS_ROUTE, HEALTHZ_ROUTE, READYZ_ROUTE]) {
    try {
      const dispose = registerRoute(route)
      if (typeof dispose === 'function') disposers.push(dispose)
    } catch (error) {
      // A duplicate path we cannot reclaim means another owner; expose the rest.
      options.onError?.(route.path, error)
    }
  }

  return {
    mounted: disposers.length > 0,
    base,
    routes: [STATUS_ROUTE.path, EVENTS_ROUTE.path, OBJECTS_ROUTE.path, EXECUTIONS_ROUTE.path, MONITOR_ROUTE.path, METRICS_ROUTE.path, HEALTHZ_ROUTE.path, READYZ_ROUTE.path],
    status: statusPayload,
    clientCount: () => clients.size,
    dispose() {
      for (const dispose of disposers.reverse()) { try { dispose() } catch { /* ignore */ } }
      disposers.length = 0
      for (const client of [...clients]) { try { client({ type: 'closed' }) } catch { /* ignore */ } }
      clients.clear()
      hub.emitHook = previousHook
    },
  }
}
