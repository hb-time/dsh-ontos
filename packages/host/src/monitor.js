/**
 * ProgramMatter monitor: the dedicated observability object (spec §10.3).
 *
 * `pm://dsh/monitor/self` aggregates the four observability dimensions the
 * specification asks for:
 *   - health: liveness + readiness with reasons
 *   - metrics: telemetry counters (calls/durations/events/leases) + object stats
 *     + the DSH host event bridge counters
 *   - alerts: derived, current warnings (sync failures, bad-quality objects,
 *     recent failed executions, non-real bindings, ring-buffer churn)
 *   - events: the most recent Matter events (create/update/lifecycle/action)
 *
 * The same snapshot feeds `/pm/healthz`, `/pm/readyz` and `/pm/metrics`, so the
 * object and the scrape endpoints cannot disagree.
 */

const RECENT_EVENTS = 25
const RECENT_EXECUTIONS = 40

const eventBrief = (event) => ({
  seq: event.seq,
  type: event.type,
  uri: event.uri,
  kind: event.kind,
  at: event.time,
})

/**
 * Objects that are actively unhealthy. Disabled/not-installed optional plugins
 * report quality=bad by design and must not mark the whole bus unready.
 */
export function activeBadObjects(hub) {
  try {
    const all = hub?.store?.all?.()
    if (Array.isArray(all)) {
      return all.filter(matter => matter?.meta?.quality === 'bad'
        && matter?.meta?.lifecycle === 'ready'
        && matter?.status?.enabled !== false
        && matter?.status?.installed !== false).length
    }
  } catch { /* fall through to the aggregate */ }
  return hub?.store?.stats?.()?.byQuality?.bad ?? 0
}

/** Derive current alerts from hub state. Alerts are facts, never persisted. */
export function deriveAlerts(hub) {
  const alerts = []
  const now = Date.now()
  const bad = activeBadObjects(hub)

  const syncErrors = hub?.syncErrors ?? {}
  for (const [kind, error] of Object.entries(syncErrors)) {
    alerts.push({
      id: `sync:${kind}`,
      severity: 'warning',
      code: 'PM_SYNC_ERROR',
      message: `provider sync failed for ${kind}: ${String(error?.message ?? error)}`,
      at: now,
    })
  }

  if (bad > 0) {
    alerts.push({
      id: 'quality:bad',
      severity: 'warning',
      code: 'PM_QUALITY_BAD',
      message: `${bad} object(s) report quality=bad`,
      at: now,
    })
  }

  const recent = hub?.executions?.query?.({ limit: RECENT_EXECUTIONS }) ?? []
  const failures = recent.filter(entry => entry.ok === false)
  if (failures.length > 0) {
    const byCode = {}
    for (const entry of failures) byCode[entry.code ?? 'ERROR'] = (byCode[entry.code ?? 'ERROR'] ?? 0) + 1
    alerts.push({
      id: 'executions:failed',
      severity: 'warning',
      code: 'PM_EXECUTION_FAILED',
      message: `${failures.length} failed execution(s) in the last ${recent.length}: ${Object.entries(byCode).map(([code, count]) => `${code}×${count}`).join(', ')}`,
      at: now,
    })
  }

  const mode = typeof hub?.bindingMode === 'string' ? hub.bindingMode : hub?.bindings?.mode
  if (mode !== undefined && mode !== 'real') {
    alerts.push({
      id: 'binding:mode',
      severity: 'info',
      code: 'PM_BINDING_MODE',
      message: `writes are running in "${mode}" binding mode`,
      at: now,
    })
  }

  const dshEvents = (() => { try { return hub?.dshEvents?.stats?.() ?? null } catch { return null } })()
  if (dshEvents !== null && dshEvents.dropped > 0) {
    alerts.push({
      id: 'dsh-events:dropped',
      severity: 'info',
      code: 'PM_HOST_EVENTS_DROPPED',
      message: `${dshEvents.dropped} bridged DSH host event(s) left the ${dshEvents.capacity}-event ring`,
      at: now,
    })
  }

  const pending = (() => { try { return hub?.approvals?.stats?.()?.pending ?? 0 } catch { return 0 } })()
  if (pending > 0) {
    alerts.push({
      id: 'approvals:pending',
      severity: 'info',
      code: 'PM_APPROVAL_PENDING',
      message: `${pending} human decision(s) pending`,
      at: now,
    })
  }

  return alerts
}

/**
 * Build one monitor snapshot. Every field is read defensively: the monitor must
 * answer even on a partially composed hub.
 */
export function monitorSnapshot(hub) {
  const stats = hub?.store?.stats?.() ?? { objects: 0 }
  const telemetry = (() => { try { return hub?.telemetry?.snapshot?.() ?? null } catch { return null } })()
  const leases = (() => { try { return hub?.leases?.list?.() ?? [] } catch { return [] } })()
  const executions = (() => { try { return hub?.executions?.stats?.() ?? null } catch { return null } })()
  const approvals = (() => { try { return hub?.approvals?.stats?.() ?? null } catch { return null } })()
  const dshEvents = (() => { try { return hub?.dshEvents?.stats?.() ?? null } catch { return null } })()
  const events = (() => {
    try {
      const seq = hub?.store?.seq ?? 0
      const since = Math.max(0, seq - RECENT_EVENTS)
      const result = hub.store.eventsSince(since, {}, RECENT_EVENTS)
      return (result?.events ?? []).map(eventBrief)
    } catch { return [] }
  })()
  const alerts = deriveAlerts(hub)
  const syncErrors = Object.keys(hub?.syncErrors ?? {})
  const mode = typeof hub?.bindingMode === 'string' ? hub.bindingMode : 'real'

  const badActive = activeBadObjects(hub)
  const reasons = []
  if (syncErrors.length > 0) reasons.push(`${syncErrors.length} provider sync error(s)`)
  if (badActive > 0) reasons.push(`${badActive} bad-quality object(s)`)
  if ((hub?.providers?.size ?? 0) === 0) reasons.push('no providers registered')
  const ready = reasons.length === 0

  return {
    health: {
      live: true,
      ready,
      reasons,
      checkedAt: new Date().toISOString(),
    },
    metrics: {
      telemetry: telemetry?.data ?? null,
      prometheus: telemetry?.lines ?? [],
      objects: stats,
      executions,
      approvals,
      dshEvents,
      leases: { active: leases.length, items: leases.map(lease => ({ id: lease.id, scope: lease.scope, expiresAt: lease.expiresAt })) },
      revision: hub?.revision ?? 0,
      binding: mode,
      providers: hub?.providers?.size ?? 0,
    },
    alerts,
    events,
  }
}
