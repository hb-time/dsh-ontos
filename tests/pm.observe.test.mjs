// Offline tests for the observability expansion: the Host Workspace registry
// (`dsh/workspace`), full session detail (`dsh/session`), and the DSH host
// event bridge (`dsh/event` + monitor counters).
import assert from 'node:assert/strict'

import { PmHub } from '../packages/core/src/runtime.js'
import { monitorSnapshot } from '../packages/host/src/monitor.js'
import { cwdProvider, modelProvider, workspaceRegistryProvider } from '../packages/host/src/providers/platform.js'
import { sessionsProvider } from '../packages/host/src/providers/sessions.js'
import { agentsProvider } from '../packages/host/src/providers/agents.js'
import {
  BRIDGED_EVENT_NAMES, createDshEventBridge, eventsProvider, summarizeEvent,
} from '../packages/host/src/events.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

/** A minimal Cordis-like context: services are looked up by name. */
function fakeCtx(services = {}) {
  const listeners = new Map()
  return {
    listeners,
    get(name) { return services[name] },
    on(name, listener) {
      listeners.set(name, listener)
      return () => { if (listeners.get(name) === listener) listeners.delete(name) }
    },
    dispatch(name, ...args) { return listeners.get(name)?.(...args) },
  }
}

/** In-memory WorkspaceRegistry honouring the real service's contract. */
function fakeWorkspaceRegistry(seed = {}) {
  const makeWorkspace = (row, index) => ({
    id: row.id,
    path: row.path,
    title: row.title ?? row.path.split('/').pop(),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    sessionIds: [...(row.sessionIds ?? [])],
    index,
    async setTitle(title) { this.title = title },
    async insertSessionBefore(sessionId, beforeSessionId) {
      if (!this.sessionIds.includes(sessionId)) throw new Error(`unknown session ${sessionId}`)
      this.sessionIds = this.sessionIds.filter(id => id !== sessionId)
      const at = beforeSessionId === undefined ? -1 : this.sessionIds.indexOf(beforeSessionId)
      if (beforeSessionId !== undefined && at === -1) throw new Error(`unknown anchor ${beforeSessionId}`)
      this.sessionIds.splice(at === -1 ? this.sessionIds.length : at, 0, sessionId)
    },
  })
  const workspaces = (seed.workspaces ?? [
    { id: 'ws-a', path: '/opt/dsh/Basic', title: '插件开发', sessionIds: ['s-live', 's-cold'] },
  ]).map(makeWorkspace)
  const knownSessions = new Set(seed.knownSessions ?? ['s-live', 's-cold', 's-other', 's-unknown'])
  knownSessions.delete('s-unknown')
  const state = {
    order: workspaces.map(workspace => workspace.id),
    archived: [...(seed.archived ?? [])],
    pinned: [...(seed.pinned ?? [])],
    active: [...(seed.active ?? [])],
    archiveOptions: undefined,
    deleted: [],
  }
  return {
    state,
    workspaces,
    list() { return workspaces.filter(workspace => state.order.includes(workspace.id)) },
    get(id) { return this.list().find(workspace => workspace.id === id) },
    get archivedSessionIds() { return state.archived },
    get pinnedSessionIds() { return state.pinned },
    async create(path, title) {
      const workspace = makeWorkspace({ id: `ws-${workspaces.length + 1}`, path, title, sessionIds: [] }, workspaces.length)
      workspaces.push(workspace)
      state.order.unshift(workspace.id)
      return workspace
    },
    async delete(id) {
      state.order = state.order.filter(candidate => candidate !== id)
      state.deleted.push(id)
      return true
    },
    async insertBefore(id, beforeId) {
      if (!state.order.includes(id) || (beforeId !== undefined && !state.order.includes(beforeId))) {
        const error = new Error(`unknown workspace ${id}`)
        error.name = 'WorkspaceOrderInvalidError'
        throw error
      }
      state.order = state.order.filter(candidate => candidate !== id)
      const at = beforeId === undefined ? -1 : state.order.indexOf(beforeId)
      state.order.splice(at === -1 ? state.order.length : at, 0, id)
      return state.order
    },
    async archiveSession(sessionId, options = {}) {
      if (!knownSessions.has(sessionId)) {
        const error = new Error(`unknown session ${sessionId}`)
        error.name = 'WorkspaceUnknownSessionError'
        error.sessionId = sessionId
        throw error
      }
      if (options.stopActivity !== true && state.active.includes(sessionId)) {
        const error = new Error('session still has running work')
        error.name = 'WorkspaceActiveSessionError'
        error.sessionId = sessionId
        error.activity = [{ kind: 'turn', detail: 'one running turn' }]
        throw error
      }
      state.archiveOptions = options
      if (!state.archived.includes(sessionId)) state.archived.push(sessionId)
      state.pinned = state.pinned.filter(id => id !== sessionId)
    },
    async unarchiveSession(sessionId) {
      state.archived = state.archived.filter(id => id !== sessionId)
    },
    async pinSession(sessionId) {
      if (!knownSessions.has(sessionId)) {
        const error = new Error(`unknown session ${sessionId}`)
        error.name = 'WorkspaceUnknownSessionError'
        error.sessionId = sessionId
        throw error
      }
      if (state.archived.includes(sessionId)) {
        const error = new Error('archived sessions cannot be pinned')
        error.name = 'WorkspaceArchivedSessionPinError'
        throw error
      }
      state.pinned = [sessionId, ...state.pinned.filter(id => id !== sessionId)]
    },
    async unpinSession(sessionId) {
      state.pinned = state.pinned.filter(id => id !== sessionId)
    },
    async resolveByPath(path) { return workspaces.find(workspace => workspace.path === path) },
  }
}

async function invoke(provider, id, action, args = {}, exec = {}) {
  const matter = await provider.get(undefined, id)
  if (matter === undefined) return provider.actions[action](undefined, { id, uri: `pm://dsh/workspace/${id}` }, args, exec)
  return provider.actions[action](undefined, matter, args, exec)
}

// ── Workspace registry: projection ──────────────────────────────────────────
{
  const registry = fakeWorkspaceRegistry({ archived: ['s-cold'], pinned: ['s-live'] })
  const provider = workspaceRegistryProvider(fakeCtx({ workspaceRegistry: registry }))
  const listed = await provider.list()
  const board = listed.find(matter => matter.id === 'registry')
  const row = listed.find(matter => matter.id === 'ws-a')
  check('O01', listed.length === 2 && board !== undefined && row !== undefined,
    `matters=${listed.map(matter => matter.id).join(',')}`)
  check('O02', board.status.order.join(',') === 'ws-a' && board.status.count === 1
    && board.status.archivedSessionIds.join(',') === 's-cold' && board.status.pinnedSessionIds.join(',') === 's-live'
    && board.traits.includes('Container'),
    JSON.stringify(board.status))
  check('O03', row.status.path === '/opt/dsh/Basic' && row.status.title === '插件开发' && row.status.order === 0
    && row.status.sessionIds.join(',') === 's-live,s-cold' && row.status.sessionCount === 2
    && row.status.archivedSessionIds.join(',') === 's-cold' && row.status.pinnedSessionIds.join(',') === 's-live'
    && row.label === '插件开发',
    JSON.stringify(row.status))
  const boardDescribe = await provider.describe(undefined, 'registry', board)
  const rowDescribe = await provider.describe(undefined, 'ws-a', row)
  check('O04', ['create', 'archive_session', 'unarchive_session', 'pin_session', 'unpin_session', 'reorder', 'resolve_path'].every(action => boardDescribe.actions[action] !== undefined)
    && boardDescribe.actions.archive_session.humanOnly === true && boardDescribe.actions.create.humanOnly === true
    && ['rename', 'delete', 'move_session'].every(action => rowDescribe.actions[action] !== undefined)
    && rowDescribe.actions.delete.humanOnly === true
    && Object.keys(rowDescribe.fields).includes('status.sessionCount'),
    `board=${Object.keys(boardDescribe.actions).join(',')} row=${Object.keys(rowDescribe.actions).join(',')}`)
  check('O05', provider.get(undefined, 'ws-missing') === undefined && provider.get(undefined, 'registry') !== undefined,
    'unknown workspace id has no matter')
  const bare = workspaceRegistryProvider(fakeCtx({}))
  check('O06', bare.list().length === 0 && bare.get(undefined, 'registry') === undefined,
    'a host without a workspace registry still declares the kind without objects')
}

// ── Workspace registry: lifecycle actions ───────────────────────────────────
{
  const registry = fakeWorkspaceRegistry({ archived: [], pinned: [], active: ['s-live'] })
  const provider = workspaceRegistryProvider(fakeCtx({ workspaceRegistry: registry }))
  const renamed = await invoke(provider, 'ws-a', 'rename', { title: 'Renamed' })
  check('O07', renamed.ok === true && renamed.data.title === 'Renamed' && registry.list()[0].title === 'Renamed',
    JSON.stringify(renamed.data))
  const blank = await invoke(provider, 'ws-a', 'rename', { title: '   ' })
  const duplicate = await (async () => {
    await registry.create('/opt/dsh/Second', 'Renamed')
    return invoke(provider, 'ws-a', 'rename', { title: 'Renamed' })
  })()
  check('O08', blank.ok === false && blank.code === 'INVALID_ARGUMENT'
    && duplicate.ok === false && duplicate.code === 'CONFLICT' && duplicate.details?.name === 'Renamed',
    `${blank.code}/${duplicate.code}`)
  const active = await invoke(provider, 'registry', 'archive_session', { sessionId: 's-live' })
  check('O09', active.ok === false && active.code === 'CONFLICT' && active.retryable === true
    && active.details?.activity?.length === 1,
    JSON.stringify(active.details))
  const stopped = await invoke(provider, 'registry', 'archive_session', { sessionId: 's-live', stopActivity: true })
  check('O10', stopped.ok === true && registry.state.archived.includes('s-live')
    && registry.state.archiveOptions?.stopActivity === true && stopped.data.stopped === true,
    JSON.stringify(registry.state))
  const pinnedArchived = await invoke(provider, 'registry', 'pin_session', { sessionId: 's-live' })
  const unknown = await invoke(provider, 'registry', 'pin_session', { sessionId: 's-unknown' })
  check('O11', pinnedArchived.code === 'CONFLICT' && unknown.code === 'NOT_FOUND',
    `${pinnedArchived.code}/${unknown.code}`)
  const unarchived = await invoke(provider, 'registry', 'unarchive_session', { sessionId: 's-live' })
  const archiveCleared = !registry.state.archived.includes('s-live')
  const pinned = await invoke(provider, 'registry', 'pin_session', { sessionId: 's-live' })
  const pinnedLive = registry.state.pinned.includes('s-live')
  const unpinned = await invoke(provider, 'registry', 'unpin_session', { sessionId: 's-live' })
  const unpinnedLive = !registry.state.pinned.includes('s-live')
  check('O12', unarchived.ok === true && archiveCleared
    && pinned.ok === true && pinnedLive && unpinned.ok === true && unpinnedLive,
    `archived=${registry.state.archived.join(',')} pinned=${registry.state.pinned.join(',')}`)
  const created = await invoke(provider, 'registry', 'create', { path: '/opt/dsh/Third', title: 'Third' })
  const resolved = await invoke(provider, 'registry', 'resolve_path', { path: '/opt/dsh/Third' })
  const missingPath = await invoke(provider, 'registry', 'resolve_path', { path: '/opt/dsh/Nowhere' })
  check('O13', created.ok === true && registry.state.order.includes(created.data.workspaceId)
    && resolved.ok === true && resolved.data.workspaceId === created.data.workspaceId
    && missingPath.ok === true && missingPath.data.workspaceId === null,
    JSON.stringify({ created: created.data, resolved: resolved.data }))
  const moved = await invoke(provider, 'ws-a', 'move_session', { sessionId: 's-cold', beforeSessionId: 's-live' })
  const movedUnknown = await invoke(provider, 'ws-a', 'move_session', { sessionId: 's-unknown' })
  check('O14', moved.ok === true && registry.get('ws-a').sessionIds.join(',') === 's-cold,s-live'
    && movedUnknown.ok === false && movedUnknown.code === 'CONFLICT',
    `${moved.code}/${movedUnknown.code}`)
  const reordered = await invoke(provider, 'registry', 'reorder', { workspaceId: 'ws-a', beforeId: created.data.workspaceId })
  check('O15', reordered.ok === true && reordered.data.order[0] === 'ws-a', JSON.stringify(reordered.data))
  const deleted = await invoke(provider, 'ws-a', 'delete')
  const deletedUnknown = await invoke(provider, 'ws-a', 'delete')
  check('O16', deleted.ok === true && registry.state.deleted.includes('ws-a') && deletedUnknown.code === 'NOT_FOUND',
    `${deleted.code}/${deletedUnknown.code}`)
}

// ── Workspace registry: human-only authority through the runtime ─────────────
{
  const registry = fakeWorkspaceRegistry({ archived: [], pinned: [] })
  const hub = new PmHub(fakeCtx({ workspaceRegistry: registry }))
  hub.registerProvider(workspaceRegistryProvider(fakeCtx({ workspaceRegistry: registry })))
  await hub.sync({}, { force: true })
  const ai = await hub.invoke('pm://dsh/workspace/registry', 'archive_session', { sessionId: 's-live' }, { actor: 'ai' })
  const spoofed = await hub.invoke('pm://dsh/workspace/registry', 'archive_session', { sessionId: 's-live' }, { actor: 'human' })
  check('O17', ai.ok === false && ai.code === 'PERMISSION_DENIED' && ai.details?.humanOnly === true
    && spoofed.ok === false && spoofed.code === 'PERMISSION_DENIED' && registry.state.archived.length === 0,
    `${ai.code}/${spoofed.code}`)
  const human = await hub.invoke('pm://dsh/workspace/registry', 'archive_session', { sessionId: 's-live' }, { actor: 'human', humanVerified: true })
  const pin = await hub.invoke('pm://dsh/workspace/registry', 'pin_session', { sessionId: 's-other' }, { actor: 'ai' })
  check('O18', human.ok === true && registry.state.archived.includes('s-live') && pin.ok === true,
    `${human.code}/${pin.code}`)
}

// ── Session detail: live + persisted ────────────────────────────────────────
{
  const live = {
    id: 's-live',
    seq: 42,
    header: { id: 's-live', cwd: '/opt/dsh/Basic', agentPreset: 'standard', createdAt: 10, isSeeded: false },
    surface: { nodes: new Array(7).fill(null) },
    snapshotEvents(from, to) { return [{ seq: 41, type: 'tool/call', time: 9, data: { turn: 2, step: 1, name: 'bash' } }].filter(event => event.seq >= from && event.seq < to) },
  }
  const agent = {
    id: 's-live',
    session: live,
    status: 'running',
    model: { current: () => ({ provider: 'p', model: 'm', reasoningEffort: 'high' }) },
    inbox: { nextTurn: [1], nextStep: [1, 2] },
  }
  const records = [
    { header: { id: 's-live', cwd: '/opt/dsh/Basic', agentPreset: 'standard', createdAt: 10 }, live: true, persisted: true },
    { header: { id: 's-cold', cwd: '/opt/dsh/Other', createdAt: 3, parentSession: 's-live' }, live: false, persisted: true, formatStatus: 'current' },
  ]
  const ctx = fakeCtx({
    sessions: { list: () => [live], get: id => (id === 's-live' ? live : undefined) },
    agents: { get: id => (id === 's-live' ? agent : undefined) },
    sessionProjections: { stateOf: () => '标题 live' },
    sessionProjectionCache: { cachedSnapshot: header => (header.id === 's-cold' ? { values: { title: 'Cold title' } } : undefined) },
    sessionQuery: {
      listSessions: async () => records,
      readSession: async id => (id === 's-cold'
        ? { session: records[1].header, events: [{ seq: 0, type: 'turn/start', time: 1, data: { turn: 1 } }, { seq: 1, type: 'user/message', time: 2, data: { message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } }] }
        : (() => { throw new Error('not readable') })()),
    },
    tokenMeter: { contextPressure: () => ({ pressureTokens: 120000, contextWindow: 200000 }) },
    goals: { get: () => ({ id: 'goal-1', revision: 3, phase: 'active', roundsStarted: 1, maxGoalRounds: 5 }) },
    workspaceRegistry: fakeWorkspaceRegistry({
      workspaces: [{ id: 'ws-a', path: '/opt/dsh/Basic', title: '插件开发', sessionIds: ['s-live', 's-cold'] }],
      archived: ['s-cold'],
      pinned: ['s-live'],
    }),
  })
  const provider = sessionsProvider(ctx)
  const listed = await provider.list()
  const liveMatter = listed.find(matter => matter.id === 's-live')
  const coldMatter = listed.find(matter => matter.id === 's-cold')
  check('O19', listed.length === 2 && liveMatter !== undefined && coldMatter !== undefined,
    `sessions=${listed.map(matter => matter.id).join(',')}`)
  check('O20', liveMatter.status.live === true && liveMatter.status.seq === 42 && liveMatter.status.visibleNodes === 7
    && liveMatter.status.title === '标题 live' && liveMatter.label === '标题 live'
    && liveMatter.status.model?.provider === 'p' && liveMatter.status.model?.model === 'm'
    && liveMatter.status.model?.reasoningEffort === 'high'
    && liveMatter.status.queue?.nextTurn === 1 && liveMatter.status.queue?.nextStep === 2
    && liveMatter.status.context?.pressureTokens === 120000 && liveMatter.status.context?.percent === 60
    && liveMatter.status.goal?.phase === 'active'
    && liveMatter.status.archived === false && liveMatter.status.pinned === true
    && liveMatter.status.workspaceId === 'ws-a',
    JSON.stringify(liveMatter.status))
  check('O21', coldMatter.status.live === false && coldMatter.status.seq === null && coldMatter.status.formatStatus === 'current'
    && coldMatter.status.title === 'Cold title' && coldMatter.status.archived === true
    && coldMatter.status.pinned === false && coldMatter.meta.lifecycle === 'retired'
    && coldMatter.status.parentSession === 's-live'
    && coldMatter.relations.some(relation => relation.role === 'depends_on' && relation.uri.endsWith('/s-live')),
    JSON.stringify(coldMatter.status))
  const coldGet = await provider.get(undefined, 's-cold')
  const unknownGet = await provider.get(undefined, 's-missing')
  check('O22', coldGet?.id === 's-cold' && unknownGet === undefined, `cold=${coldGet?.id} unknown=${String(unknownGet)}`)
  const liveTail = await provider.actions.tail(undefined, { id: 's-live', uri: 'pm://dsh/session/s-live' }, { limit: 5 })
  const coldTail = await provider.actions.tail(undefined, { id: 's-cold', uri: 'pm://dsh/session/s-cold' }, { limit: 1 })
  const brokenTail = await provider.actions.tail(undefined, { id: 's-broken', uri: 'pm://dsh/session/s-broken' }, { limit: 1 })
  check('O23', liveTail.ok === true && liveTail.data.live === true && liveTail.data.events.length === 1
    && coldTail.ok === true && coldTail.data.live === false && coldTail.data.events.length === 1
    && coldTail.data.events[0].type === 'user/message' && coldTail.data.events[0].data.message?.blocks === 1
    && brokenTail.ok === false && brokenTail.code === 'NOT_FOUND',
    `${liveTail.code}/${coldTail.code}/${brokenTail.code}`)
  const fields = Object.keys((await provider.describe(undefined, 's-live', liveMatter)).fields)
  check('O24', fields.includes('status.live') && fields.includes('status.model') && fields.includes('status.context')
    && fields.includes('status.goal') && fields.includes('status.archived'),
    `fields=${fields.length}`)

  // A host without a query engine still lists live sessions and never throws.
  const bare = sessionsProvider(fakeCtx({ sessions: { list: () => [live], get: () => live } }))
  const bareList = await bare.list()
  check('O25', bareList.length === 1 && bareList[0].status.live === true && bareList[0].status.title === undefined,
    JSON.stringify(bareList[0].status))
}

// ── Session transcript: full text/tool rows, pagination, cold read-only ─────
{
  const events = [
    { seq: 0, type: 'turn/start', time: 1, data: { turn: 1 } },
    { seq: 1, type: 'user/message', time: 2, data: { content: [{ type: 'text', text: 'hello transcript' }] } },
    { seq: 2, type: 'assistant/message', time: 3, data: {
      turn: 1, step: 1,
      message: {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'think first' },
          { type: 'text', text: 'running a tool' },
          { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{"command":"echo hi"}' },
        ],
        source: { kind: 'model', provider: 'p', model: 'm' },
      },
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, totalTokens: 18 },
    } },
    { seq: 3, type: 'tool/call', time: 3, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"echo hi"}' } },
    { seq: 4, type: 'tool/result', time: 4, data: {
      turn: 1, step: 1,
      message: { role: 'tool', toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'hi\n' }] },
    } },
  ]
  const live = {
    id: 't-live', seq: 5, header: { id: 't-live' },
    snapshotEvents(from, to) { return events.slice(from, to) },
  }
  const ctx = fakeCtx({
    sessions: { list: () => [live], get: id => (id === 't-live' ? live : undefined) },
    sessionQuery: {
      listSessions: async () => [],
      readSession: async () => ({ events }),
    },
  })
  const provider = sessionsProvider(ctx)
  const matter = { id: 't-live', uri: 'pm://dsh/session/t-live' }
  const liveTranscript = await provider.actions.transcript(ctx, matter, { limit: 10 })
  const inside = liveTranscript.data?.rows ?? []
  const coldTranscript = await provider.actions.transcript(ctx, { id: 't-cold', uri: 'pm://dsh/session/t-cold' }, { limit: 10 })
  const paged = await provider.actions.transcript(ctx, matter, { limit: 1, before: 4 })
  check('O56', liveTranscript.ok === true && liveTranscript.data.live === true && liveTranscript.data.readOnly === false
    && inside.length === 3
    && inside[0].type === 'user' && inside[0].text === 'hello transcript'
    && inside[1].type === 'assistant' && inside[1].text === 'running a tool' && inside[1].reasoning === 'think first'
    && inside[1].toolCalls?.[0]?.name === 'bash' && inside[1].toolCalls?.[0]?.input === '{"command":"echo hi"}'
    && inside[1].model === 'm' && inside[1].usage?.cacheReadTokens === 3
    && inside[2].type === 'tool-result' && inside[2].text === 'hi' && inside[2].callId === 'c1'
    && inside.filter(row => row.type === 'tool-call').length === 0,
    JSON.stringify({ rows: inside.map(row => row.type), code: liveTranscript.code }))
  check('O56b', coldTranscript.ok === true && coldTranscript.data.live === false && coldTranscript.data.readOnly === true
    && coldTranscript.data.rows.length === 3
    && paged.ok === true && paged.data.rows.length === 1 && paged.data.hasMore === true
    && paged.data.rows.every(row => row.seq < 4),
    JSON.stringify({ cold: coldTranscript.data?.rows?.length, paged: paged.data }))
}

// ── Session detail: cwd provider keeps its own kind ─────────────────────────
{
  const workingDirectory = { defaultDirectory: '/opt/dsh/Basic', get: () => '/opt/dsh/Basic', async set() { return '/opt/dsh/Next' } }
  const agents = { list: () => [{ id: 's-live', session: { id: 's-live' } }], get: () => ({ id: 's-live', session: { id: 's-live' } }) }
  const provider = cwdProvider(fakeCtx({ workingDirectory, agents }))
  const matters = provider.list()
  check('O26', provider.kind === 'cwd' && matters.length === 1 && matters[0].kind === 'dsh/cwd'
    && matters[0].status.cwd === '/opt/dsh/Basic',
    JSON.stringify(matters.map(matter => matter.uri)))
  const set = await provider.actions.set(undefined, matters[0], { cwd: '/opt/dsh/Next' }, {})
  check('O27', set.ok === true && set.data.cwd === '/opt/dsh/Next', JSON.stringify(set.data))
}

// ── Host event bridge: projection and redaction ─────────────────────────────
{
  const status = summarizeEvent('agent/status', [{ agent: { id: 's-live', session: { id: 's-live' } }, status: 'running' }])
  const settings = summarizeEvent('settings/document-updated', ['ui-theme', 7])
  const mcp = summarizeEvent('mcp-manager/status', ['files', { state: 'ready' }])
  const subagent = summarizeEvent('subagent/start', [{ id: 'run-1', parentSessionId: 's-live' }])
  const tool = summarizeEvent('tools/execute', [{
    agent: { id: 's-live', session: { id: 's-live' } },
    call: { id: 'call-1', name: 'bash', arguments: '{"command":"rm -rf /secret"}' },
    arguments: { command: 'rm -rf /secret' },
  }, () => {}])
  const approval = summarizeEvent('approval/request', [{ agent: { id: 's-live', session: { id: 's-live' } }, id: 'apr-1', kind: 'tool', toolName: 'bash', reason: 'needs escalation' }, () => {}])
  check('O28', status.agentId === 's-live' && status.sessionId === 's-live' && status.status === 'running',
    JSON.stringify(status))
  check('O29', settings.ns === 'ui-theme' && settings.revision === 7
    && mcp.name === 'files' && mcp.state === 'ready'
    && subagent.subagentId === 'run-1' && subagent.parentSessionId === 's-live',
    JSON.stringify({ settings, mcp, subagent }))
  const toolText = JSON.stringify(tool)
  check('O30', tool.toolName === 'bash' && tool.sessionId === 's-live' && tool.callId === 'call-1'
    && !toolText.includes('rm -rf') && !toolText.includes('command'),
    toolText)
  check('O31', approval.sessionId === 's-live' && approval.kind === 'tool' && approval.toolName === 'bash'
    && JSON.stringify(approval).includes('escalation') === false,
    JSON.stringify(approval))
}

// ── Session timeline: bridged events filtered to one conversation ──────────
{
  const bridge = createDshEventBridge(fakeCtx(), { capacity: 20 })
  bridge.record('agent/status', [{ agent: { id: 's-live', session: { id: 's-live' } }, status: 'running' }])
  bridge.record('tools/execute', [{ agent: { id: 's-live', session: { id: 's-live' } }, call: { id: 'call-1', name: 'bash' } }], { phase: 'start', startedAt: 1 })
  bridge.record('tools/execute', [{ agent: { id: 's-live', session: { id: 's-live' } }, call: { id: 'call-1', name: 'bash' } }], { phase: 'end', startedAt: 1, durationMs: 42, ok: true })
  bridge.record('agent/status', [{ agent: { id: 's-other', session: { id: 's-other' } }, status: 'idle' }])
  bridge.record('subagent/start', [{ id: 'run-1', parentSessionId: 's-live' }])
  const provider = sessionsProvider(fakeCtx({ sessions: { list: () => [], get: () => undefined } }))
  const timeline = await provider.actions.events({ dshEvents: bridge }, { id: 's-live', uri: 'pm://dsh/session/s-live' }, { limit: 10 })
  check('O46', timeline.ok === true && timeline.data.count === 4 && timeline.data.ring === 5
    && timeline.data.events.map(event => event.name).join(',') === 'agent/status,tools/execute,tools/execute,subagent/start'
    && timeline.data.events[1].phase === 'start' && timeline.data.events[2].durationMs === 42
    && timeline.data.events[3].facts.subagentId === 'run-1',
    JSON.stringify(timeline.data?.events?.map(event => event.name)))
  const limited = await provider.actions.events({ dshEvents: bridge }, { id: 's-live' }, { limit: 2 })
  const missing = await provider.actions.events({}, { id: 's-live' }, {})
  check('O47', limited.data.events.length === 2 && limited.data.events.at(-1).name === 'subagent/start'
    && missing.ok === false && missing.code === 'NOT_SUPPORTED',
    `${limited.data.events.length}/${missing.code}`)
}

// ── Host event bridge: ring, push and teardown ──────────────────────────────
{
  const ctx = fakeCtx()
  const hub = new PmHub(ctx)
  const bridge = createDshEventBridge(ctx, {
    capacity: 4,
    onRecord: matter => { hub.store.upsert(matter) },
  })
  hub.registerProvider(eventsProvider(ctx, bridge))
  check('O32', BRIDGED_EVENT_NAMES.length >= 25 && bridge.stats().bridged === BRIDGED_EVENT_NAMES.length,
    `bridged=${bridge.stats().bridged}`)
  ctx.dispatch('agent/status', { agent: { id: 's-live', session: { id: 's-live' } }, status: 'running' })
  await hub.sync({}, { force: true })
  const listed = await hub.list({ kind: 'dsh/event', view: 'status' })
  check('O33', listed.ok === true && listed.data.items.length === 1
    && listed.data.items[0].status.name === 'agent/status'
    && listed.data.items[0].status.facts.sessionId === 's-live',
    JSON.stringify(listed.data?.items?.[0]?.status))
  check('O34', hub.store.seq >= 1 && bridge.stats().total === 1 && bridge.stats().size === 1,
    JSON.stringify(bridge.stats()))
  for (const name of ['session/created', 'goal/changed', 'tools/execute', 'commands/change']) {
    ctx.dispatch(name, { agent: { id: 's-live', session: { id: 's-live' } }, session: { id: 's-live' } })
  }
  check('O35', bridge.stats().total === 5 && bridge.stats().size === 4 && bridge.stats().dropped === 1
    && bridge.stats().capacity === 4
    && bridge.buffer[0].status.name === 'session/created' && bridge.buffer.at(-1).status.name === 'commands/change',
    JSON.stringify(bridge.stats()))
  await hub.sync({}, { force: true })
  const pruned = await hub.list({ kind: 'dsh/event', view: 'status' })
  check('O36', pruned.data.items.length === 4, `events=${pruned.data.items.length}`)
  const detailed = await hub.describe('pm://dsh/event/e-000004')
  check('O37', detailed.ok === true && detailed.data.fields?.['status.facts'] !== undefined
    && detailed.data.actions !== undefined && Object.keys(detailed.data.actions).length === 0,
    `describe=${detailed.code}`)
  const brokenBridge = createDshEventBridge(fakeCtx(), { capacity: 3 })
  check('O38', brokenBridge.stats().bridged === BRIDGED_EVENT_NAMES.length, 'every curated name subscribes when the host emits it')
  brokenBridge.dispose()
  const small = createDshEventBridge(ctx, { capacity: 10 })
  small.record('agent/status', [{ agent: { id: 's-x', session: { id: 's-x' } }, status: 'idle' }])
  small.dispose()
  const afterDispose = small.stats()
  ctx.dispatch('agent/status', { agent: { id: 's-live', session: { id: 's-live' } }, status: 'running' })
  check('O39', afterDispose.total === 1 && afterDispose.size === 0 && afterDispose.bridged === 0
    && small.stats().size === 0,
    JSON.stringify({ afterDispose, again: small.stats() }))
  bridge.dispose()
}

// ── Model catalog, session model switch and agent model info ───────────────
{
  const controller = {
    calls: [],
    async modelCatalog() {
      return {
        default: { provider: 'p', model: 'm' },
        routableProviders: ['p', 'q'],
        groups: [
          { id: 'p', name: 'Provider P', models: [{ id: 'm', name: 'Model M', description: 'fast', reasoning: { efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' } }] },
          { id: 'q', name: 'Provider Q', models: [{ id: 'n', name: 'Model N' }] },
        ],
        failures: [],
      }
    },
    async selectModel(request) {
      this.calls.push(request)
      return { selected: { provider: request.provider, model: request.model } }
    },
  }
  const provider = modelProvider(fakeCtx({ sessionController: controller }))
  const models = await provider.list()
  const second = await provider.get({}, 'q::n')
  const missing = await provider.get({}, 'x::y')
  check('O48', models.length === 2 && models[0].id === 'p::m' && models[0].status.default === true
    && models[0].tags.includes('default') && models[0].status.reasoning?.defaultEffort === 'low'
    && models[1].status.default === false && second?.id === 'q::n' && missing === undefined,
    JSON.stringify(models.map(matter => matter.status)))
  const bare = modelProvider(fakeCtx({}))
  check('O49', (await bare.list()).length === 0, 'a host without a session controller declares the kind empty')

  const sessionsProviderInstance = sessionsProvider(fakeCtx({
    sessions: { list: () => [], get: () => undefined },
    sessionController: controller,
  }))
  const switched = await sessionsProviderInstance.actions.select_model({}, { id: 's-x', uri: 'pm://dsh/session/s-x' }, { provider: 'p', model: 'm', reasoningEffort: 'low' })
  const invalid = await sessionsProviderInstance.actions.select_model({}, { id: 's-x', uri: 'pm://dsh/session/s-x' }, { provider: 'p' })
  const noController = await sessionsProvider(fakeCtx({ sessions: { list: () => [], get: () => undefined } }))
    .actions.select_model({}, { id: 's-x', uri: 'pm://dsh/session/s-x' }, { provider: 'p', model: 'm' })
  check('O50', switched.ok === true && controller.calls.length === 1
    && controller.calls[0].sessionId === 's-x' && controller.calls[0].provider === 'p'
    && controller.calls[0].model === 'm' && controller.calls[0].reasoningEffort === 'low'
    && invalid.ok === false && invalid.code === 'INVALID_ARGUMENT'
    && noController.ok === false && noController.code === 'NOT_SUPPORTED',
    `${switched.code}/${invalid.code}/${noController.code}`)

  const agent = {
    id: 's-live',
    status: 'running',
    session: { id: 's-live', seq: 3, header: { id: 's-live', cwd: '/work', agentPreset: 'standard' } },
    model: { current: () => ({ provider: 'q', model: 'n', reasoningEffort: 'high' }) },
    inbox: { nextTurn: [], nextStep: [] },
  }
  const agents = agentsProvider(fakeCtx({ agents: { list: () => [agent], get: () => agent } }))
  const agentMatter = agents.list()[0]
  check('O51', agentMatter.status.modelInfo?.provider === 'q' && agentMatter.status.modelInfo?.model === 'n'
    && agentMatter.status.modelInfo?.reasoningEffort === 'high' && agentMatter.status.model === 'q/n',
    JSON.stringify(agentMatter.status.modelInfo))
}

// ── Session slash commands: list + execute through the live agent ──────────
{
  const executed = []
  const agent = { id: 's-live' }
  const commands = {
    list: scopedAgent => (scopedAgent === agent
      ? [{ name: 'compact', description: 'Compact history' }, { name: 'goal', description: 'Set goal' }, { name: 'permission', description: 'Permission preset' }]
      : []),
    execute: async (scopedAgent, line) => {
      executed.push({ scopedAgent, line })
      if (!line.startsWith('/compact') && !line.startsWith('/goal')) return undefined
      return { commandId: 'cmd-1', result: { kind: 'success', text: 'ok' } }
    },
  }
  const sessions = { list: () => [], get: () => undefined }
  const providers = () => sessionsProvider(fakeCtx({
    sessions,
    agents: { get: id => (id === 's-live' ? agent : undefined) },
    commands,
  }))
  const sessionUri = 'pm://dsh/session/s-live'
  const listed = await providers().actions.commands({}, { id: 's-live', uri: sessionUri }, {})
  const listedCold = await providers().actions.commands({}, { id: 's-cold', uri: 'pm://dsh/session/s-cold' }, {})
  const executedOk = await providers().actions.execute_command({}, { id: 's-live', uri: sessionUri }, { line: '/compact' })
  const executedUnknown = await providers().actions.execute_command({}, { id: 's-live', uri: sessionUri }, { line: '/nope' })
  const executedCold = await providers().actions.execute_command({}, { id: 's-cold', uri: 'pm://dsh/session/s-cold' }, { line: '/compact' })
  const invalid = await providers().actions.execute_command({}, { id: 's-live', uri: sessionUri }, { line: '  ' })
  const noRegistry = await sessionsProvider(fakeCtx({ sessions })).actions.commands({}, { id: 's-live', uri: sessionUri }, {})
  check('O52', listed.ok === true && listed.data.live === true
    && listed.data.descriptors.map(entry => entry.name).join(',') === 'compact,goal,permission'
    && listedCold.ok === true && listedCold.data.live === false && listedCold.data.descriptors.length === 0
    && noRegistry.ok === false && noRegistry.code === 'NOT_SUPPORTED',
    `listed=${listed.code} cold=${listedCold.data?.live} noRegistry=${noRegistry.code}`)
  check('O53', executedOk.ok === true && executedOk.data.commandId === 'cmd-1'
    && executedOk.data.result.kind === 'success' && executed.length === 2
    && executedUnknown.ok === false && executedUnknown.code === 'NOT_FOUND'
    && executedCold.ok === false && executedCold.code === 'PRECONDITION_FAILED'
    && invalid.ok === false && invalid.code === 'INVALID_ARGUMENT',
    `${executedOk.code}/${executedUnknown.code}/${executedCold.code}/${invalid.code}`)
}

// ── Monitor: bridge counters and churn alert ────────────────────────────────
{
  const hub = {
    store: { seq: 0, stats: () => ({ objects: 0 }), eventsSince: () => ({ events: [] }) },
    telemetry: { snapshot: () => ({ lines: [], data: {} }) },
    leases: { list: () => [] },
    executions: { stats: () => null, query: () => [] },
    providers: new Map(),
    syncErrors: {},
    revision: 1,
    bindingMode: 'real',
    dshEvents: {
      stats: () => ({
        bridged: 29, total: 12, dropped: 2, capacity: 200, size: 10,
        byName: { 'agent/status': 8, 'tools/execute': 4 },
      }),
    },
  }
  const snapshot = monitorSnapshot(hub)
  check('O40', snapshot.metrics.dshEvents?.total === 12 && snapshot.metrics.dshEvents?.byName['agent/status'] === 8
    && snapshot.alerts.some(alert => alert.code === 'PM_HOST_EVENTS_DROPPED'),
    JSON.stringify(snapshot.metrics.dshEvents))
  const quiet = monitorSnapshot({ ...hub, dshEvents: { stats: () => ({ bridged: 29, total: 0, dropped: 0, capacity: 200, size: 0, byName: {} }) } })
  check('O41', quiet.alerts.some(alert => alert.code === 'PM_HOST_EVENTS_DROPPED') === false,
    `alerts=${quiet.alerts.map(alert => alert.code).join(',')}`)
}

// ── Host event bridge: waterfall transparency ──────────────────────────────
{
  const ctx = fakeCtx()
  const recorded = []
  const bridge = createDshEventBridge(ctx, { capacity: 20, onRecord: matter => recorded.push(matter) })
  const payload = { agent: { id: 's-live', session: { id: 's-live' } }, call: { id: 'call-9', name: 'bash' } }
  let nextCalls = 0
  const outcome = await ctx.dispatch('tools/execute', payload, async () => {
    nextCalls += 1
    await new Promise(resolve => setTimeout(resolve, 5))
    return { ok: true }
  })
  const events = recorded.map(matter => matter.status)
  check('O42', nextCalls === 1 && outcome?.ok === true
    && events.length === 2 && events[0].phase === 'start' && events[1].phase === 'end'
    && events[1].durationMs >= 0 && events[1].ok === true
    && events[0].facts.callId === 'call-9' && events[1].facts.sessionId === 's-live',
    JSON.stringify(events))
  // A throwing downstream is propagated untouched and recorded as failed.
  recorded.length = 0
  const failure = new Error('tool denied')
  let caught
  try { await ctx.dispatch('tools/execute', payload, async () => { throw failure }) } catch (error) { caught = error }
  check('O43', caught === failure && recorded.length === 2 && recorded[1].status.ok === false
    && recorded[1].status.error === 'tool denied',
    JSON.stringify(recorded.map(matter => matter.status)))
  // A synchronous waterfall outcome keeps its exact value.
  recorded.length = 0
  const syncOutcome = ctx.dispatch('approval/request', payload, () => 'allowed-once')
  check('O44', syncOutcome === 'allowed-once' && recorded.length === 2
    && recorded[0].status.phase === 'start' && recorded[1].status.phase === 'end',
    JSON.stringify({ syncOutcome, count: recorded.length }))
  // Emit events stay single records and never gain a phase.
  recorded.length = 0
  ctx.dispatch('agent/status', payload)
  check('O45', recorded.length === 1 && recorded[0].status.phase === undefined,
    JSON.stringify(recorded[0]?.status))
  bridge.dispose()
}

const failed = results.filter(result => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} observability checks passed`)
if (failed.length > 0) {
  console.log('FAILED:', failed.map(result => result.id).join(', '))
  process.exitCode = 1
}
