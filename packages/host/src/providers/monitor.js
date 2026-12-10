/**
 * Matter provider for the observability object: `pm://dsh/monitor/self`.
 * Read-only aggregation (health/metrics/alerts/events) plus a `refresh` action
 * that forces one hub sync before the next read.
 */

import { makeUri, meta, ok } from '@local/pm-core/core.js'

import { monitorSnapshot } from '../monitor.js'

export function monitorProvider(ctx, options = {}) {
  const self = (hub) => ({
    uri: makeUri('monitor', 'self'),
    kind: 'dsh/monitor',
    id: 'self',
    label: 'ProgramMatter monitor',
    tags: ['dsh', 'monitor', 'observability'],
    traits: ['Describable'],
    spec: {},
    status: monitorSnapshot(hub),
    meta: meta('programmatter', { version: 1, root: false }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  })

  return {
    kind: 'monitor',
    title: 'PM monitor',
    description: 'Observability object for the PM bus (spec §10.3): liveness/readiness with reasons, telemetry metrics, derived alerts and the most recent Matter events. The same snapshot serves `/pm/healthz`, `/pm/readyz` and `/pm/metrics`.',
    traits: ['Describable'],
    actionSpecs: {
      refresh: { risk: 'R1', idempotent: false, allowedIn: ['ready'], returns: 'result' },
    },
    list(hub) { return [self(hub)] },
    get(hub, id) {
      if (String(id) !== 'self') return undefined
      return self(hub)
    },
    async describe(hub, id, matter) {
      return {
        reconcile: 'observe',
        title: 'PM monitor snapshot',
        fields: {
          'status.health': { type: 'object', access: 'r' },
          'status.metrics': { type: 'object', access: 'r' },
          'status.alerts': { type: 'array', access: 'r' },
          'status.events': { type: 'array', access: 'r' },
        },
        actions: {
          refresh: { risk: 'R1', idempotent: false, returns: 'result', compensate: 'none', args: {} },
        },
      }
    },
    kindDescribe() {
      return {
        reconcile: 'observe',
        actions: { refresh: { risk: 'R1', idempotent: false, returns: 'result', compensate: 'none' } },
      }
    },
    actions: {
      async refresh(hub) {
        await hub.sync?.({}, { force: true })
        return ok(monitorSnapshot(hub))
      },
    },
  }
}
