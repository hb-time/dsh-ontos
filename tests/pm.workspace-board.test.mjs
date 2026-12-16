// Offline tests for the workspace-level parallel task board:
// `dsh/workspace_board`, `dsh/task_card` and `dsh/task_edge`.
//
// No network. Git tests run against throwaway repositories under the OS temp
// directory; session/pipeline services are synchronous fakes that seed the same
// Matter shapes the Host providers reconcile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { makeUri, meta } from '../packages/core/src/core.js'
import { PmHub } from '../packages/core/src/runtime.js'
import { createPipelineProviders } from '../packages/host/src/providers/pipeline.js'
import { createBoardProviders } from '../packages/host/src/providers/board.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

const HUMAN = { actor: 'human', humanVerified: true }
const AI = { actor: 'ai' }
const SYSTEM = { actor: 'system' }

// ── Matter fixtures (shapes the live Host providers emit) ───────────────────

function sessionMatter(id, status = {}) {
  return {
    uri: makeUri('session', id),
    kind: 'dsh/session',
    id,
    label: status.title ?? id,
    tags: ['dsh', 'session', 'live'],
    traits: ['Describable'],
    spec: {},
    status: { live: true, ...status },
    meta: meta('dsh-sessions', { version: 2 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

function agentMatter(sessionId, status = {}) {
  return {
    uri: makeUri('agent', sessionId),
    kind: 'dsh/agent',
    id: sessionId,
    label: `agent ${sessionId}`,
    tags: ['dsh', 'agent'],
    traits: ['Describable', 'Lifecycle'],
    spec: {},
    status: {
      session: sessionId,
      state: status.state ?? 'idle',
      lane: status.lane ?? 'IDLE',
      title: status.title,
      origin: status.origin,
      parentSession: status.parentSession,
      pending: status.pending ?? [],
    },
    meta: meta('dsh-agents', { version: 1, lifecycle: status.lane === 'RUN' ? 'busy' : 'ready' }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

function workspaceMatter(id, title, path, sessionIds = []) {
  return {
    uri: makeUri('workspace', id),
    kind: 'dsh/workspace',
    id,
    label: title,
    tags: ['dsh', 'workspace', 'registration'],
    traits: ['Describable', 'Configurable'],
    spec: { path, title },
    status: {
      workspaceId: id, path, title, order: 1,
      sessionIds, sessionCount: sessionIds.length,
      archivedSessionIds: [], pinnedSessionIds: [],
    },
    meta: meta('workspace-registry', { version: 1 }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

function promptTextOf(request) {
  if (request === undefined || request === null) return ''
  if (typeof request.text === 'string') return request.text
  if (Array.isArray(request.content)) {
    return request.content.map(part => (typeof part === 'string' ? part : String(part?.text ?? ''))).join('\n')
  }
  return ''
}

function assistantEvent({ inputTokens = 0, outputTokens = 0, totalTokens } = {}) {
  const usage = { inputTokens, outputTokens }
  if (totalTokens !== undefined) usage.totalTokens = totalTokens
  return { type: 'assistant/message', data: { usage } }
}

// ── git helpers (throwaway repos only) ──────────────────────────────────────

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'PM Board Test',
  GIT_AUTHOR_EMAIL: 'pm-board@test.local',
  GIT_COMMITTER_NAME: 'PM Board Test',
  GIT_COMMITTER_EMAIL: 'pm-board@test.local',
  GIT_CONFIG_NOSYSTEM: '1',
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function gitTry(cwd, args) {
  try { return { ok: true, stdout: git(cwd, args), stderr: '' } }
  catch (error) { return { ok: false, stdout: String(error.stdout ?? '').trim(), stderr: String(error.stderr ?? error.message ?? error).trim() } }
}

function makeRepo(dir) {
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.email', 'pm-board@test.local'])
  git(dir, ['config', 'user.name', 'PM Board Test'])
  writeFileSync(join(dir, 'README.md'), '# demo\n')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'init'])
  return dir
}

function commitFile(repoDir, name, content, message = `change ${name}`) {
  writeFileSync(join(repoDir, name), content)
  git(repoDir, ['add', name])
  git(repoDir, ['commit', '-m', message])
}

// ── harness ─────────────────────────────────────────────────────────────────

const tempRoots = []
function tempRoot(prefix = 'pm-board-') {
  const root = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(root)
  return root
}

/**
 * Build a hub with the pipeline + board providers and synchronous fakes for
 * the Host services the board drives (workspace registry, session controller,
 * agents, sessions event feed).
 */
function createHarness({ repoPath, workspaceId = 'ws-1', workspaceTitle = 'Demo Workspace', boardOptions = {} } = {}) {
  const root = tempRoot()
  const worktreeRoot = boardOptions.worktreeRoot ?? join(root, 'worktrees')
  const created = []
  const prompts = []
  const cancels = []
  const attached = []
  const agentStubs = new Map()
  const sessions = new Map()
  const eventLists = new Map()
  const hubRef = {}

  const addSession = (id, { title, cwd, workspaceId: wsId, lane = 'IDLE', events = [], origin, parentSession } = {}) => {
    sessions.set(id, { title: title ?? id, cwd, workspaceId: wsId })
    eventLists.set(id, [...events])
    agentStubs.set(id, { id, inject() {}, model: { current() { return undefined }, select() {} } })
    const tree = {
      ...(origin === undefined ? {} : { origin }),
      ...(parentSession === undefined ? {} : { parentSession }),
    }
    hubRef.hub.store.upsert(sessionMatter(id, {
      title: title ?? id,
      ...(wsId === undefined ? {} : { workspaceId: wsId }),
      ...(cwd === undefined ? {} : { cwd }),
      ...tree,
      live: true,
    }))
    hubRef.hub.store.upsert(agentMatter(id, { lane, ...tree }))
  }

  const workspaceObject = {
    id: workspaceId,
    title: workspaceTitle,
    path: repoPath,
    async attachSession(sessionId) {
      attached.push(sessionId)
      const session = sessions.get(sessionId)
      if (session !== undefined) {
        session.workspaceId = workspaceId
        hubRef.hub.store.upsert(sessionMatter(sessionId, {
          title: session.title, cwd: session.cwd, workspaceId, live: true,
        }))
      }
    },
  }
  const registry = {
    list: () => [workspaceObject],
    get: id => (String(id) === workspaceId ? workspaceObject : undefined),
  }
  const controller = {
    created, prompts, cancels,
    async create(request) {
      const sessionId = request.sessionId ?? `session-${String(created.length + 1).padStart(2, '0')}`
      created.push({ ...request, sessionId })
      addSession(sessionId, { title: `Task ${sessionId}`, cwd: request.cwd, workspaceId: request.workspaceId })
      return { sessionId }
    },
    async prompt(request) {
      prompts.push(request)
      return { sessionId: request.sessionId, mode: request.mode }
    },
    async cancel(request) {
      cancels.push(request.sessionId)
      return { accepted: true }
    },
  }
  const sessionsService = {
    get(id) {
      const list = eventLists.get(id)
      if (list === undefined) return undefined
      return {
        id,
        get seq() { return list.length },
        snapshotEvents(from = 0, to = list.length) { return list.slice(from, to) },
      }
    },
    list: () => [...eventLists.keys()],
  }
  const agentsService = {
    get: id => agentStubs.get(id),
    list: () => [...agentStubs.values()],
  }
  const ctx = {
    get(name) {
      return {
        workspaceRegistry: registry,
        sessionController: controller,
        agents: agentsService,
        sessions: sessionsService,
      }[name]
    },
  }
  const hub = new PmHub(ctx)
  hubRef.hub = hub
  hub.store.upsert(workspaceMatter(workspaceId, workspaceTitle, repoPath, []))

  const pipelines = createPipelineProviders(ctx, { stateFile: undefined })
  const board = createBoardProviders(ctx, {
    stateFile: boardOptions.stateFile === undefined ? null : boardOptions.stateFile,
    worktreeRoot,
    control: pipelines.control,
    autoReconcile: false,
  })
  for (const provider of [...pipelines.providers, ...board.providers]) hub.registerProvider(provider)

  const boardUri = makeUri('workspace_board', workspaceId)

  return {
    root, worktreeRoot, hub, pipelines, board, workspaceId, workspaceTitle, repoPath,
    created, prompts, cancels, attached, sessions, eventLists,
    addSession,
    pushEvents(sessionId, events) {
      if (!eventLists.has(sessionId)) eventLists.set(sessionId, [])
      eventLists.get(sessionId).push(...events)
    },
    async sync() { await hub.sync({}, { force: true }) },
    async boardStatus() {
      await hub.sync({}, { force: true })
      const res = await hub.get(boardUri, { view: 'full' })
      return res.ok ? res.data.status : undefined
    },
    async card(taskId) {
      await hub.sync({}, { force: true })
      const res = await hub.get(makeUri('task_card', taskId), { view: 'full' })
      return res.ok ? res.data : undefined
    },
    async cardStatus(taskId) {
      return (await this.card(taskId))?.status
    },
    async cards() {
      await hub.sync({}, { force: true })
      const res = await hub.list({ kind: 'dsh/task_card', view: 'full' })
      return res.ok ? res.data.items : []
    },
    async edges() {
      await hub.sync({}, { force: true })
      const res = await hub.list({ kind: 'dsh/task_edge', view: 'full' })
      return res.ok ? res.data.items : []
    },
    async createTask(fields, exec = HUMAN) {
      const res = await hub.create('dsh/task_card', { workspaceId, ...fields }, exec)
      return res
    },
    async createEdge(fromTaskId, toTaskId, handoffContract, exec = HUMAN) {
      return hub.create('dsh/task_edge', { fromTaskId, toTaskId, ...(handoffContract === undefined ? {} : { handoffContract }) }, exec)
    },
    taskUri(taskId) { return makeUri('task_card', taskId) },
    edgeUri(edgeId) { return makeUri('task_edge', edgeId) },
    invoke(uri, action, args = {}, exec = HUMAN) { return hub.invoke(uri, action, args, exec) },
    startTask(taskId, exec = HUMAN) { return hub.invoke(makeUri('task_card', taskId), 'start', {}, exec) },
    acceptMerge(taskId, exec = HUMAN) { return hub.invoke(makeUri('task_card', taskId), 'accept_and_merge', {}, exec) },
    archiveTask(taskId, args = {}, exec = HUMAN) { return hub.invoke(makeUri('task_card', taskId), 'archive', args, exec) },
    pipelineAction(rootId, action, args = {}, exec = HUMAN) {
      return hub.invoke(makeUri('pipeline', rootId), action, args, exec)
    },
    compose() { return `pm://dsh/${workspaceId}` },
    configure(patch, exec = HUMAN) { return hub.invoke(boardUri, 'configure', patch, exec) },
    boardAction(action, args = {}, exec = HUMAN) { return hub.invoke(boardUri, action, args, exec) },
    dispose() {
      try { board.dispose() } catch { /* teardown only */ }
      try { pipelines.dispose() } catch { /* teardown only */ }
    },
  }
}

/** Validate a task: assign an independent VALIDATE session and record `pass`. */
async function passValidation(h, taskId, note = 'looks good') {
  const sessionId = (await h.cardStatus(taskId))?.sessionId
  // A top-level independent session with no workspace membership: it is not an
  // EXECUTE child of the task root and does not create a legacy card on the board.
  await h.addSession(`validator-${taskId}`, { title: 'Validator' })
  const assigned = await h.pipelineAction(sessionId, 'assign', { stage: 'VALIDATE', sessionId: `validator-${taskId}` })
  const verdict = await h.pipelineAction(sessionId, 'verdict', { verdict: 'pass', note })
  return { assigned, verdict, validatorId: `validator-${taskId}` }
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. Providers, defaults, configuration and task/edge records
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })

  // B01: wiring
  const kinds = h.board.providers.map(provider => provider.kind).join(',')
  check('B01', kinds === 'workspace_board,task_card,task_edge'
    && typeof h.pipelines.control?.action === 'function'
    && typeof h.pipelines.control?.status === 'function'
    && h.pipelines.control.status(h.hub, 'missing-session') === undefined,
  `kinds=${kinds}, control=${typeof h.pipelines.control?.action}`)

  const before = await h.boardStatus()
  check('B02', before?.workspaceId === 'ws-1' && before?.wipLimit === 3 && before?.wipCount === 0
    && before?.autopilot === false && before?.paused === false && before?.emergencyStopped === false
    && before?.defaults?.template === 'coding' && before?.defaults?.mode === 'orchestrate'
    && before?.budget?.maxFreshTokens === 0 && before?.budget?.exceeded === false
    && before?.columns?.backlog === 0 && before?.taskCount === 0,
  JSON.stringify({ wipLimit: before?.wipLimit, defaults: before?.defaults, autopilot: before?.autopilot }))

  // B03: configure board
  const conf = await h.configure({
    wipLimit: 2,
    autopilot: true,
    defaults: {
      template: 'research',
      mode: 'direct',
      role: 'analyst',
      requires: ['vision'],
      budget: { maxTurns: 5, maxCost: 1.5, onExceeded: 'terminate' },
    },
    workspaceBudget: { maxCost: 2, maxFreshTokens: 100000 },
  })
  const after = await h.boardStatus()
  check('B03', conf.ok === true
    && conf.data.spec.wipLimit === 2 && conf.data.spec.autopilot === true
    && after?.wipLimit === 2 && after?.autopilot === true
    && after?.defaults?.template === 'research' && after?.defaults?.mode === 'direct'
    && after?.defaults?.role === 'analyst' && after?.defaults?.requires?.join(',') === 'vision'
    && after?.defaults?.budget?.maxTurns === 5 && after?.defaults?.budget?.maxCost === 1.5
    && after?.defaults?.budget?.onExceeded === 'terminate'
    && after?.workspaceBudget?.maxCost === 2 && after?.workspaceBudget?.maxFreshTokens === 100000
    && after?.budget?.remainingFreshTokens === 100000,
  JSON.stringify({ changed: conf.data?.changed, defaults: after?.defaults, wsBudget: after?.workspaceBudget }))

  const badWip = await h.configure({ wipLimit: 0 })
  const badAuto = await h.configure({ autopilot: 'yes' })
  const badDefault = await h.configure({ defaults: { template: 'shipping' } })
  check('B04', badWip.ok === false && badWip.code === 'INVALID_ARGUMENT'
    && badAuto.ok === false && badAuto.code === 'INVALID_ARGUMENT'
    && badDefault.ok === false && badDefault.code === 'INVALID_ARGUMENT'
    && (await h.boardStatus()).wipLimit === 2,
  JSON.stringify({ badWip: badWip.code, badAuto: badAuto.code, badDefault: badDefault.code }))

  // B05: task creation inherits workspace defaults, records createdBy, validates input
  const defaultTask = await h.createTask({ title: 'Draft protocol', goal: 'Write the protocol draft' })
  const taskId = defaultTask.data.id
  const spec = defaultTask.data.spec
  const status = defaultTask.data.status
  check('B05', defaultTask.ok === true
    && spec.workspaceId === 'ws-1' && spec.template === 'research' && spec.mode === 'direct'
    && spec.role === 'analyst' && spec.requires?.join(',') === 'vision'
    && spec.budget?.maxTurns === 5 && spec.budget?.onExceeded === 'terminate'
    && spec.createdBy === 'human'
    && status.column === 'backlog' && status.queued === false
    && status.priority === 0 && status.createdBy === 'human'
    && status.sessionId === null && status.pipelineUri === null,
  JSON.stringify({ spec, column: status.column, createdBy: status.createdBy }))

  const metaTask = await h.createTask({ title: 'Meta task', goal: 'Created by orchestrator' }, { actor: 'ai' })
  const explicitTask = await h.createTask({ title: 'Explicit task', goal: 'Own config', template: 'coding', mode: 'orchestrate', role: 'coder', requires: [], priority: 7, createdBy: 'human', budget: { maxTurns: 2 }, modelRoutes: { EXECUTE: { provider: 'p', model: 'm' } } })
  const missingTitle = await h.createTask({ title: '   ', goal: 'x' })
  const missingGoal = await h.createTask({ title: 'x', goal: '' })
  check('B06', metaTask.ok === true && metaTask.data.spec.createdBy === 'meta_orchestrator'
    && explicitTask.ok === true
    && explicitTask.data.spec.template === 'coding' && explicitTask.data.spec.mode === 'orchestrate'
    && explicitTask.data.spec.role === 'coder' && explicitTask.data.spec.requires?.length === 0
    && explicitTask.data.spec.priority === 7 && explicitTask.data.spec.budget?.maxTurns === 2
    && explicitTask.data.spec.modelRoutes?.EXECUTE?.provider === 'p'
    && missingTitle.ok === false && missingTitle.code === 'INVALID_ARGUMENT'
    && missingGoal.ok === false && missingGoal.code === 'INVALID_ARGUMENT',
  JSON.stringify({ meta: metaTask.data?.spec?.createdBy, missingTitle: missingTitle.code, missingGoal: missingGoal.code }))

  // B07: task edits before start; rejects unknown/immutable fields
  const updated = await h.hub.update(h.taskUri(taskId), { goal: 'Write and review the protocol draft', priority: 3, template: 'coding', requires: [] }, HUMAN)
  const updatedStatus = await h.cardStatus(taskId)
  const immutable = await h.hub.update(h.taskUri(taskId), { sessionId: 'x' }, HUMAN)
  const unknown = await h.hub.update(h.taskUri(taskId), { nope: 1 }, HUMAN)
  check('B07', updated.ok === true
    && updated.data.after.goal === 'Write and review the protocol draft'
    && updated.data.after.template === 'coding' && updated.data.after.requires?.length === 0
    && updated.data.changed?.includes('goal') && updated.data.changed?.includes('priority')
    && updatedStatus?.priority === 3
    && immutable.ok === false && immutable.code === 'INVALID_ARGUMENT'
    && unknown.ok === false && unknown.code === 'INVALID_ARGUMENT',
  JSON.stringify({ changed: updated.data?.changed, immutable: immutable.code, unknown: unknown.code }))

  // B08: edge validation — self, cycle, duplicates, cross-workspace
  const tA = (await h.createTask({ title: 'A', goal: 'Task A' })).data.id
  const tB = (await h.createTask({ title: 'B', goal: 'Task B' })).data.id
  const tC = (await h.createTask({ title: 'C', goal: 'Task C' })).data.id
  const selfEdge = await h.createEdge(tA, tA)
  const ab = await h.createEdge(tA, tB, { deliverables: ['API surface'], verifyCriteria: ['shape matches'], interfaceSpec: 'POST /items' })
  const dup = await h.createEdge(tA, tB)
  const bc = await h.createEdge(tB, tC)
  const cycle = await h.createEdge(tC, tA)
  check('B08', selfEdge.ok === false && selfEdge.code === 'INVALID_ARGUMENT'
    && ab.ok === true && ab.data.spec.fromTaskId === tA && ab.data.spec.toTaskId === tB
    && ab.data.spec.handoffContract?.deliverables?.join(',') === 'API surface'
    && ab.data.spec.handoffContract?.interfaceSpec === 'POST /items'
    && ab.data.status?.locked === false && ab.data.status?.lockedBy === null
    && ab.data.relations?.some(r => r.role === 'upstream' && r.uri === makeUri('task_card', tA))
    && ab.data.relations?.some(r => r.role === 'downstream' && r.uri === makeUri('task_card', tB))
    && dup.ok === false && dup.code === 'CONFLICT'
    && bc.ok === true && cycle.ok === false && cycle.code === 'PRECONDITION_FAILED'
    && /cycle/i.test(cycle.message ?? ''),
  JSON.stringify({ ab: ab.code, dup: dup.code, cycle: cycle.code, msg: cycle.message }))

  // B09: edge create/update syncs the aggregate contract into upstream VALIDATE (draft before start)
  const aStatus = await h.cardStatus(tA)
  const ac = aStatus?.validateContract ?? {}
  check('B09', ac.output === 'API surface' && ac.acceptance === 'shape matches' && ac.input === 'POST /items',
    JSON.stringify(ac))

  // B10: edge update merges partial contract; lock / unlock rules
  const edgeId = ab.data.id
  const edge2 = await h.hub.update(h.edgeUri(edgeId), { handoffContract: { verifyCriteria: ['shape matches', 'tests pass'] } }, HUMAN)
  const locked = await h.invoke(h.edgeUri(edgeId), 'lock', {}, AI)
  const editLocked = await h.hub.update(h.edgeUri(edgeId), { handoffContract: { deliverables: ['changed'] } }, HUMAN)
  const unlockAi = await h.invoke(h.edgeUri(edgeId), 'unlock', {}, AI)
  const unlockHuman = await h.invoke(h.edgeUri(edgeId), 'unlock', {}, HUMAN)
  const editUnlocked = await h.hub.update(h.edgeUri(edgeId), { handoffContract: { deliverables: ['API surface', 'docs'] } }, HUMAN)
  const edgeAfter = (await h.edges()).find(edge => edge.id === edgeId)
  check('B10', edge2.ok === true
    && edgeAfter !== undefined
    && edgeAfter.spec.handoffContract.deliverables?.join(',') === 'API surface,docs'
    && edgeAfter.spec.handoffContract.verifyCriteria?.join(',') === 'shape matches,tests pass'
    && edgeAfter.spec.handoffContract.interfaceSpec === 'POST /items'
    && locked.ok === true && locked.data.locked === true && locked.data.lockedBy === 'meta_orchestrator'
    && editLocked.ok === false && editLocked.code === 'CONFLICT'
    && unlockAi.ok === true && unlockAi.data.locked === false
    && unlockHuman.ok === true && unlockHuman.data.locked === false
    && editUnlocked.ok === true,
  JSON.stringify({
    after: edgeAfter?.spec?.handoffContract, editLocked: editLocked.code, unlockAi: unlockAi.code, unlockHuman: unlockHuman.data,
  }))
  const d2 = (await h.cardStatus(tA))?.validateContract ?? {}
  check('B10b', d2.output === 'API surface\ndocs' && d2.acceptance === 'shape matches\ntests pass' && d2.input === 'POST /items',
    JSON.stringify(d2))

  // B11: human-locked edge cannot be unlocked by AI or system
  const humanLock = await h.invoke(h.edgeUri(edgeId), 'lock', {}, HUMAN)
  const sysUnlock = await h.invoke(h.edgeUri(edgeId), 'unlock', {}, SYSTEM)
  const humanUnlock = await h.invoke(h.edgeUri(edgeId), 'unlock', {}, HUMAN)
  check('B11', humanLock.ok === true && humanLock.data.lockedBy === 'human'
    && sysUnlock.ok === false && sysUnlock.code === 'PERMISSION_DENIED'
    && humanUnlock.ok === true && humanUnlock.data.locked === false,
  JSON.stringify({ lockedBy: humanLock.data?.lockedBy, sysUnlock: sysUnlock.code, humanUnlock: humanUnlock.data?.locked }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 2. Start, worktree isolation, DAG gating, validation, merge and auto-launch
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  await h.configure({ wipLimit: 3, autopilot: true })

  const taskA = (await h.createTask({ title: 'Build login API', goal: 'Implement POST /login', priority: 5 })).data.id
  const taskB = (await h.createTask({ title: 'Build login UI', goal: 'Consume POST /login', priority: 4 })).data.id
  await h.createEdge(taskA, taskB, {
    deliverables: ['auth handler'],
    verifyCriteria: ['POST /login returns 200 with a token'],
    interfaceSpec: 'POST /login {user,pass} -> {token}',
  })

  // B12: dependency gate — B cannot start before A is merged
  const blocked = await h.startTask(taskB)
  const bBlockedStatus = await h.cardStatus(taskB)
  check('B12', blocked.ok === true && blocked.data.kind === 'failed'
    ? false
    : (blocked.ok === false && blocked.code === 'PRECONDITION_FAILED'
      && blocked.details?.pending?.includes(taskA)
      && bBlockedStatus?.column === 'backlog' && bBlockedStatus?.sessionId === null),
  JSON.stringify({ code: blocked.code, details: blocked.details, column: bBlockedStatus?.column }))

  // B13: start creates an isolated worktree, session with that cwd, and launches the pipeline
  const startedA = await h.startTask(taskA)
  const statusA = await h.cardStatus(taskA)
  const branchA = `pm/task-${taskA}`
  const wtPath = statusA?.worktree?.path
  const wtListed = gitTry(repoPath, ['worktree', 'list', '--porcelain'])
  const promptA = h.prompts.find(request => request.sessionId === statusA?.sessionId)
  const pipelineMatterA = await h.hub.get(makeUri('pipeline', statusA.sessionId), { view: 'full' })
  const createA = h.created.find(entry => entry.sessionId === statusA.sessionId)
  check('B13', startedA.ok === true && startedA.data.kind === 'started'
    && startedA.data.launched === true && startedA.data.sessionId === statusA.sessionId
    && statusA.column === 'running' && statusA.activeStage !== 'HUMAN'
    && statusA.worktree?.mode === 'worktree' && statusA.worktree?.status === 'active'
    && statusA.worktree?.branch === branchA && statusA.worktree?.baseBranch === 'main'
    && wtPath === join(h.worktreeRoot, 'ws-1', taskA)
    && existsSync(wtPath) && existsSync(join(wtPath, 'README.md'))
    && wtListed.ok === true && wtListed.stdout.includes(wtPath) && wtListed.stdout.includes('branch refs/heads/' + branchA)
    && createA !== undefined && createA.cwd === wtPath
    && promptA !== undefined && promptA.mode === 'queue'
    && pipelineMatterA.ok === true && pipelineMatterA.data.status.goal === 'Implement POST /login'
    && pipelineMatterA.data.status.terminated === false,
  JSON.stringify({
    kind: startedA.data?.kind, launched: startedA.data?.launched, column: statusA?.column,
    worktree: statusA?.worktree, cwd: createA?.cwd, goal: pipelineMatterA.data?.status?.goal,
  }))

  // B14: instruction in the first prompt carries the task handoff frame
  const promptText = promptTextOf(promptA)
  check('B14', promptText.includes('[Workspace board handoff]') && promptText.includes('Build login API')
    && promptText.includes('No upstream task dependencies'),
  promptText.slice(0, 160).replace(/\n/g, ' | '))

  // B15: frozen configuration after start; edits only on title/priority
  const frozenGoal = await h.hub.update(h.taskUri(taskA), { goal: 'hijack' }, HUMAN)
  const frozenTemplate = await h.hub.update(h.taskUri(taskA), { template: 'frontend' }, HUMAN)
  const retitle = await h.hub.update(h.taskUri(taskA), { title: 'Build login API (v2)', priority: 9 }, HUMAN)
  const afterRetitle = await h.cardStatus(taskA)
  check('B15', frozenGoal.ok === false && frozenGoal.code === 'INVALID_ARGUMENT'
    && /frozen after start/i.test(frozenGoal.message ?? '')
    && frozenTemplate.ok === false
    && retitle.ok === true && retitle.data.after.title === 'Build login API (v2)'
    && retitle.data.after.priority === 9
    && afterRetitle?.title === 'Build login API (v2)' && afterRetitle?.goal === 'Implement POST /login',
  JSON.stringify({ frozenGoal: frozenGoal.code, msg: frozenGoal.message, retitle: retitle.code }))

  // B16: accept requires a passed validation
  const earlyMerge = await h.acceptMerge(taskA)
  check('B16', earlyMerge.ok === false && earlyMerge.code === 'PRECONDITION_FAILED'
    && earlyMerge.details?.verdict === null && /validation has not passed/i.test(earlyMerge.message ?? ''),
  JSON.stringify({ code: earlyMerge.code, details: earlyMerge.details }))

  // B17: validation pass moves the card to human_review and frees the WIP slot
  const { verdict, validatorId } = await passValidation(h, taskA, 'handler reviewed')
  const statusPassed = await h.cardStatus(taskA)
  const boardPassed = await h.boardStatus()
  check('B17', verdict.ok === true
    && statusPassed?.validation?.verdict === 'pass'
    && statusPassed?.column === 'human_review'
    && statusPassed?.activeStage === 'HUMAN'
    && statusPassed?.depsDone === true
    && boardPassed?.wipCount === 0
    && boardPassed?.columns?.human_review === 1
    && validatorId.startsWith('validator-'),
  JSON.stringify({ column: statusPassed?.column, activeStage: statusPassed?.activeStage, wip: boardPassed?.wipCount, verdict: verdict.ok }))

  // B18: accept_and_merge needs a human (AI is denied even on dryRun)
  const aiMerge = await h.acceptMerge(taskA, AI)
  const aiMergeDry = await h.acceptMerge(taskA, { actor: 'ai', dryRun: true })
  check('B18', aiMerge.ok === false && aiMerge.code === 'PERMISSION_DENIED'
    && aiMergeDry.ok === false && aiMergeDry.code === 'PERMISSION_DENIED'
    && /user-only/i.test(aiMerge.message ?? ''),
  JSON.stringify({ ai: aiMerge.code, dry: aiMergeDry.code }))

  // B19: clean merge -> commit on main, archive, terminate, worktree cleanup, downstream auto-start
  commitFile(wtPath, 'login.js', 'export const login = () => true\n', 'add login handler')
  const merge = await h.acceptMerge(taskA)
  const mergeCommit = git(repoPath, ['rev-parse', 'HEAD'])
  const log = git(repoPath, ['log', '--oneline', '-3'])
  const branchLeft = gitTry(repoPath, ['branch', '--list', branchA])
  const statusA2 = await h.cardStatus(taskA)
  const pipeA2 = await h.hub.get(makeUri('pipeline', statusA.sessionId), { view: 'full' })
  const statusB = await h.cardStatus(taskB)
  const startedB = merge.data?.downstream?.started ?? []
  const promptB = h.prompts.find(request => request.sessionId === statusB?.sessionId)
  const promptBText = promptTextOf(promptB)
  const pipelineB = await h.hub.get(makeUri('pipeline', statusB.sessionId), { view: 'full' })
  const boardAfterMerge = await h.boardStatus()
  check('B19', merge.ok === true && merge.data.merged === true
    && merge.data.mergeCommit === mergeCommit && log.includes(mergeCommit.slice(0, 7))
    && merge.data.worktree?.status === 'merged' && merge.data.worktree?.cleaned === true
    && merge.data.terminated === true
    && statusA2?.column === 'archived' && statusA2?.merged === true
    && statusA2?.mergeCommit === mergeCommit
    && statusA2?.archived === true
    && !existsSync(wtPath)
    && branchLeft.ok === true && branchLeft.stdout === ''
    && pipeA2.ok === true && pipeA2.data.status.terminated === true
    && startedB.length === 1 && startedB[0].taskId === taskB
    && statusB?.column === 'running' && statusB?.sessionId !== null
    && statusB?.worktree?.mode === 'worktree' && statusB?.worktree?.branch === `pm/task-${taskB}`
    && existsSync(statusB?.worktree?.path ?? '')
    && h.created.filter(entry => entry.sessionId === statusB.sessionId)[0]?.cwd === statusB.worktree.path
    && pipelineB.ok === true && pipelineB.data.status.goal === 'Consume POST /login'
    && promptBText.includes('[Workspace board handoff]')
    && promptBText.includes('Build login API (v2)')
    && promptBText.includes('auth handler')
    && promptBText.includes('POST /login {user,pass} -> {token}')
    && promptBText.includes('POST /login returns 200 with a token')
    && promptBText.includes('Validation note: handler reviewed')
    && promptBText.includes('login.js')
    && boardAfterMerge?.columns?.archived === 1 && boardAfterMerge?.columns?.running === 1
    && boardAfterMerge?.wipCount === 1,
  JSON.stringify({
    merge: merge.data?.merged, commit: merge.data?.mergeCommit, started: startedB.map(item => item.taskId),
    columnB: statusB?.column, promptB: promptBText.slice(0, 300).replace(/\n/g, ' | '),
    columns: boardAfterMerge?.columns,
  }))

  // B20: the task's VALIDATE contract (its downstream handoff contract) was
  // applied to its pipeline's VALIDATE stage before launch.
  const contractA = pipeA2.ok === true ? pipeA2.data.status.contracts?.VALIDATE : undefined
  check('B20', contractA?.output === 'auth handler'
    && contractA?.acceptance === 'POST /login returns 200 with a token'
    && contractA?.input === 'POST /login {user,pass} -> {token}',
  JSON.stringify(contractA))

  // B21: re-accept is idempotent
  const again = await h.acceptMerge(taskA)
  check('B21', again.ok === true && again.data.alreadyMerged === true
    && again.data.mergeCommit === mergeCommit,
  JSON.stringify({ ok: again.ok, already: again.data?.alreadyMerged, commit: again.data?.mergeCommit }))

  // B22: start is idempotent-ish (already started) and dryRun predicts without side effects
  const dryB = await h.startTask(taskB, { actor: 'ai', dryRun: true })
  const beforeCreated = h.created.length
  const againB = await h.startTask(taskB)
  check('B22', dryB.ok === true && dryB.data?.dryRun === true
    && dryB.data?.wouldInvoke?.action === 'start'
    && h.created.length === beforeCreated
    && againB.ok === false && againB.code === 'CONFLICT'
    && /already started/i.test(againB.message ?? ''),
  JSON.stringify({ dry: dryB.code, again: againB.code, msg: againB.message }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 3. WIP limit, queueing and promotion
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  await h.configure({ wipLimit: 1, autopilot: false })

  const t1 = (await h.createTask({ title: 'First', goal: 'First task' })).data.id
  const t2 = (await h.createTask({ title: 'Second', goal: 'Second task' })).data.id
  const start1 = await h.startTask(t1)
  const start2 = await h.startTask(t2)
  const status2 = await h.cardStatus(t2)
  const board1 = await h.boardStatus()
  check('B23', start1.ok === true && start1.data.kind === 'started'
    && start2.ok === true && start2.data.kind === 'queued' && start2.data.reason === 'wip_limit'
    && status2?.column === 'ready_queued' && status2?.queued === true
    && status2?.queueReason === 'wip_limit' && status2?.sessionId === null
    && board1?.wipCount === 1 && board1?.columns?.ready_queued === 1,
  JSON.stringify({ start2: start2.data, column: status2?.column, reason: status2?.queueReason, wip: board1?.wipCount }))

  // archive frees the WIP slot and auto-promotes the queued task
  const archived = await h.archiveTask(t1, { reason: 'not needed' })
  const status1 = await h.cardStatus(t1)
  const status2b = await h.cardStatus(t2)
  const pipe1 = await h.hub.get(makeUri('pipeline', status1?.sessionId), { view: 'full' })
  const wts1 = gitTry(repoPath, ['worktree', 'list', '--porcelain'])
  const branch1 = gitTry(repoPath, ['branch', '--list', `pm/task-${t1}`])
  check('B24', archived.ok === true && archived.data.archived === true && archived.data.terminated === true
    && status1?.column === 'archived' && status1?.archived === true && status1?.merged === false
    && pipe1.ok === true && pipe1.data.status.terminated === true
    && status1?.worktree?.status === 'archived' && status1?.worktree?.cleaned === true
    && status1?.worktree?.branchRetained === `pm/task-${t1}`
    && !wts1.stdout.includes(join(h.worktreeRoot, 'ws-1', t1))
    && branch1.ok === true && branch1.stdout !== ''
    && archived.data?.downstream?.started?.[0]?.taskId === t2
    && status2b?.column === 'running' && status2b?.sessionId !== null
    && status2b?.queued === false && status2b?.queueReason === null,
  JSON.stringify({
    archived: archived.data?.archived, downstream: archived.data?.downstream?.started?.map(item => item.taskId),
    column2: status2b?.column, wt1: status1?.worktree?.status,
  }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 4. Conflict detection and conflict archival
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  await h.configure({ wipLimit: 3, autopilot: true })

  const t = (await h.createTask({ title: 'Conflicting change', goal: 'Edit shared.txt' })).data.id
  const start = await h.startTask(t)
  const wt = (await h.cardStatus(t))?.worktree?.path
  commitFile(wt, 'shared.txt', 'from task branch\n')
  commitFile(repoPath, 'shared.txt', 'from main\n')
  const headBefore = git(repoPath, ['rev-parse', 'HEAD'])
  await passValidation(h, t, 'conflict test')
  const merged = await h.acceptMerge(t)
  const status = await h.cardStatus(t)
  const headAfter = git(repoPath, ['rev-parse', 'HEAD'])
  const mergeHead = gitTry(repoPath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
  const dirty = gitTry(repoPath, ['status', '--porcelain'])
  check('B25', start.ok === true && start.data.kind === 'started'
    && merged.ok === false && merged.code === 'CONFLICT'
    && JSON.stringify(merged.details?.conflictFiles ?? merged.details?.files ?? []).includes('shared.txt')
    && headBefore === headAfter && mergeHead.ok === false && dirty.stdout === ''
    && status?.column === 'human_review' && status?.merged === false
    && status?.worktree?.status === 'conflict'
    && status?.worktree?.conflictFiles?.includes('shared.txt')
    && status?.worktree?.mergeAttempts === 1
    && status?.mergedAt === null && status?.archivedAt === null,
  JSON.stringify({
    code: merged.code, details: merged.details, wt: status?.worktree?.status,
    mergeHead: mergeHead.ok, headSame: headBefore === headAfter,
  }))

  // B26: archiving after a conflict removes the checkout, retains the branch and terminates the pipeline
  const archived = await h.archiveTask(t, { reason: 'abandoned conflict' })
  const status2 = await h.cardStatus(t)
  const branch = gitTry(repoPath, ['branch', '--list', `pm/task-${t}`])
  const pipe = await h.hub.get(makeUri('pipeline', status2?.sessionId), { view: 'full' })
  check('B26', archived.ok === true && archived.data.archived === true
    && status2?.column === 'archived' && status2?.worktree?.status === 'archived'
    && status2?.worktree?.branchRetained === `pm/task-${t}`
    && !existsSync(wt) && branch.ok === true && branch.stdout !== ''
    && pipe.ok === true && pipe.data.status.terminated === true,
  JSON.stringify({ archived: archived.data?.archived, wt: status2?.worktree?.status, branch: branch.stdout }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 5. Pause / resume / emergency stop / workspace budget
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  await h.configure({ wipLimit: 3, autopilot: false })

  const t1 = (await h.createTask({ title: 'Running task', goal: 'Run something' })).data.id
  const t2 = (await h.createTask({ title: 'Waiting task', goal: 'Queue while paused' })).data.id
  await h.startTask(t1)
  const session1 = (await h.cardStatus(t1))?.sessionId

  // B27: pause_all policy — AI needs a dryRun first; human pauses with interrupt
  const aiPause = await h.boardAction('pause_all', { reason: 'review' }, AI)
  const aiPauseDry = await h.boardAction('pause_all', { reason: 'review' }, { actor: 'ai', dryRun: true })
  const humanPause = await h.boardAction('pause_all', { reason: 'review window', interrupt: true })
  const boardPaused = await h.boardStatus()
  const pipe1 = await h.hub.get(makeUri('pipeline', session1), { view: 'full' })
  const status1 = await h.cardStatus(t1)
  const blockedStart = await h.startTask(t2)
  const status2 = await h.cardStatus(t2)
  check('B27', aiPause.ok === false && aiPause.code === 'APPROVAL_REQUIRED'
    && aiPauseDry.ok === true && aiPauseDry.data.dryRun === true
    && humanPause.ok === true && humanPause.data.paused?.includes(session1)
    && boardPaused?.paused === true && boardPaused?.pausedBy === 'human'
    && boardPaused?.pauseReason === 'review window' && boardPaused?.emergencyStopped === false
    && pipe1.ok === true && pipe1.data.status.paused === true
    && h.cancels.includes(session1)
    && status1?.column === 'human_review' && status1?.paused === true
    && blockedStart.ok === false && blockedStart.code === 'PRECONDITION_FAILED'
    && /paused/i.test(blockedStart.message ?? '')
    && status2?.column === 'backlog' && status2?.sessionId === null,
  JSON.stringify({
    aiPause: aiPause.code, pause: humanPause.data, boardPaused: boardPaused?.paused,
    pipePaused: pipe1.data?.status?.paused, cancels: h.cancels, start2: blockedStart.code,
  }))

  // B28: resume_all requires a human; it clears the pause and unblocks tasks
  const aiResume = await h.boardAction('resume_all', {}, AI)
  const humanResume = await h.boardAction('resume_all', {})
  const boardResumed = await h.boardStatus()
  const pipe1b = await h.hub.get(makeUri('pipeline', session1), { view: 'full' })
  const start2 = await h.startTask(t2)
  check('B28', aiResume.ok === false && aiResume.code === 'APPROVAL_REQUIRED'
    && humanResume.ok === true && humanResume.data.resumed?.includes(session1)
    && boardResumed?.paused === false && boardResumed?.emergencyStopped === false
    && pipe1b.ok === true && pipe1b.data.status.paused === false
    && start2.ok === true && start2.data.kind === 'started',
  JSON.stringify({ ai: aiResume.code, resumed: humanResume.data?.resumed, start2: start2.data?.kind }))

  // B29: emergency_stop_all is human-only (AI/system denied) and pauses + interrupts every pipeline
  const aiEmergency = await h.boardAction('emergency_stop_all', { reason: 'stop' }, AI)
  const sysEmergency = await h.boardAction('emergency_stop_all', { reason: 'stop' }, SYSTEM)
  const humanEmergency = await h.boardAction('emergency_stop_all', { reason: 'incident 42' })
  const boardEmergency = await h.boardStatus()
  const sessionT2 = (await h.cardStatus(t2))?.sessionId
  const pipe2 = await h.hub.get(makeUri('pipeline', sessionT2), { view: 'full' })
  const t4 = (await h.createTask({ title: 'Blocked by emergency', goal: 'Wait' })).data.id
  const blockedAfterEmergency = await h.startTask(t4)
  const status4 = await h.cardStatus(t4)
  check('B29', aiEmergency.ok === false && aiEmergency.code === 'PERMISSION_DENIED'
    && sysEmergency.ok === false && sysEmergency.code === 'PERMISSION_DENIED'
    && humanEmergency.ok === true && humanEmergency.data.emergencyStopped === true
    && boardEmergency?.emergencyStopped === true && boardEmergency?.paused === true
    && boardEmergency?.pausedBy === 'human' && boardEmergency?.pauseReason === 'incident 42'
    && pipe2.ok === true && pipe2.data.status.paused === true
    && h.cancels.filter(id => id === sessionT2).length >= 1
    && blockedAfterEmergency.ok === false && blockedAfterEmergency.code === 'PRECONDITION_FAILED'
    && /paused|emergency/i.test(blockedAfterEmergency.message ?? '')
    && status4?.column === 'backlog' && status4?.sessionId === null,
  JSON.stringify({
    ai: aiEmergency.code, sys: sysEmergency.code, emergency: boardEmergency?.emergencyStopped,
    pauseReason: boardEmergency?.pauseReason, cancels: h.cancels,
    blocked: blockedAfterEmergency.code, msg: blockedAfterEmergency.message,
  }))

  // B30: resume_all clears the emergency state and auto-promotes dependency-ready queued tasks
  const t3 = (await h.createTask({ title: 'Third', goal: 'Third task', priority: 9 })).data.id
  const promotedWhilePaused = await h.boardAction('promote_ready', {})
  const queued3 = await h.cardStatus(t3)
  await h.boardAction('resume_all', {})
  const board3 = await h.boardStatus()
  const status3 = await h.cardStatus(t3)
  check('B30', queued3?.column === 'ready_queued' && queued3?.queueReason === 'paused'
    && board3?.emergencyStopped === false && board3?.paused === false
    && status3?.column === 'running' && status3?.sessionId !== null,
  JSON.stringify({
    promoted: promotedWhilePaused.data?.queued, queued3: [queued3?.column, queued3?.queueReason],
    emergency: board3?.emergencyStopped, paused: board3?.paused, column3: status3?.column,
  }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 6. Workspace budget exceeded -> auto pause, reset and resume
// ═════════════════════════════════════════════════════════════════════════════

{
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  await h.configure({ wipLimit: 3, autopilot: false, workspaceBudget: { maxFreshTokens: 100, maxCost: 0 } })

  const t1 = (await h.createTask({ title: 'Costly task', goal: 'Spend tokens' })).data.id
  const t2 = (await h.createTask({ title: 'Next task', goal: 'Blocked by budget' })).data.id
  await h.startTask(t1)
  const session1 = (await h.cardStatus(t1))?.sessionId
  h.pushEvents(session1, [assistantEvent({ inputTokens: 80, outputTokens: 30, totalTokens: 110 })])
  await h.hub.sync({}, { force: true })
  const boardOver = await h.boardStatus()
  const start2 = await h.startTask(t2)
  const boardPaused = await h.boardStatus()
  const status2 = await h.cardStatus(t2)
  const pipe1 = await h.hub.get(makeUri('pipeline', session1), { view: 'full' })
  check('B31', boardOver?.budget?.freshTokensUsed === 110
    && boardOver?.budget?.tokensExceeded === true && boardOver?.budget?.exceeded === true
    && boardOver?.budget?.remainingFreshTokens === 0
    && start2.ok === false && start2.code === 'PRECONDITION_FAILED'
    && /budget/i.test(start2.message ?? '')
    && boardPaused?.paused === true && boardPaused?.budgetPaused === true
    && boardPaused?.pausedBy === 'auto'
    && status2?.column === 'ready_queued' && status2?.queued === true
    && status2?.queueReason === 'budget'
    && pipe1.ok === true && pipe1.data.status.paused === true,
  JSON.stringify({
    budget: boardOver?.budget, start2: start2.code, paused: boardPaused?.paused,
    budgetPaused: boardPaused?.budgetPaused, pipePaused: pipe1.data?.status?.paused,
  }))

  // B32: resume_all refuses while the budget is still exceeded; resetBudgetUsed clears the baseline
  const refused = await h.boardAction('resume_all', {})
  const reset = await h.configure({ resetBudgetUsed: true })
  const boardReset = await h.boardStatus()
  const resumed = await h.boardAction('resume_all', {})
  const boardResumed = await h.boardStatus()
  check('B32', refused.ok === false && refused.code === 'PRECONDITION_FAILED'
    && /budget/i.test(refused.message ?? '')
    && reset.ok === true
    && boardReset?.budget?.freshTokensUsed === 0 && boardReset?.budget?.exceeded === false
    && boardReset?.budget?.baseline?.freshTokensUsed === 110
    && resumed.ok === true
    && boardResumed?.paused === false && boardResumed?.budgetPaused === false,
  JSON.stringify({
    refused: refused.code, reset: reset.ok, baseline: boardReset?.budget?.baseline,
    usedAfterReset: boardReset?.budget?.freshTokensUsed, resumed: resumed.data?.resumed,
  }))

  h.dispose()
}

// ═════════════════════════════════════════════════════════════════════════════
// 7. Non-git workspace fallback, legacy cards, persistence
// ═════════════════════════════════════════════════════════════════════════════

{
  // Non-git workspace: shared_fallback, cwd is the workspace path
  const root = tempRoot()
  const plainDir = join(root, 'plain')
  mkdirSync(plainDir, { recursive: true })
  const h = createHarness({ repoPath: plainDir, workspaceId: 'ws-plain', workspaceTitle: 'Plain' })
  const t = (await h.createTask({ title: 'Plain task', goal: 'No git here' })).data.id
  const started = await h.startTask(t)
  const status = await h.cardStatus(t)
  const create = h.created.find(entry => entry.sessionId === status?.sessionId)
  check('B33', started.ok === true && started.data.kind === 'started'
    && status?.worktree?.mode === 'shared_fallback'
    && status?.worktree?.status === 'active'
    && /not a git work tree/i.test(status?.worktree?.reason ?? '')
    && create !== undefined && create.cwd === plainDir
    && status?.column === 'running',
  JSON.stringify({ mode: status?.worktree?.mode, reason: status?.worktree?.reason, cwd: create?.cwd }))

  // shared_fallback merge just marks the worktree merged
  writeFileSync(join(plainDir, 'note.txt'), 'hello\n')
  await passValidation(h, t, 'ok')
  const merged = await h.acceptMerge(t)
  const status2 = await h.cardStatus(t)
  check('B34', merged.ok === true && merged.data.merged === true && merged.data.mergeCommit == null
    && status2?.column === 'archived' && status2?.merged === true
    && status2?.worktree?.status === 'merged' && status2?.worktree?.cleaned === true,
  JSON.stringify({
    merged: merged.data?.merged, mergeCommit: merged.data?.mergeCommit, wt: status2?.worktree?.status,
    cleaned: status2?.worktree?.cleaned, column: status2?.column, mergedFlag: status2?.merged,
  }))
  h.dispose()
}

{
  // Legacy derived cards: an existing top-level pipeline in the workspace is visible and read-only.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const h = createHarness({ repoPath })
  h.addSession('legacy-root', { title: 'Existing pipeline', workspaceId: 'ws-1', lane: 'IDLE' })
  // A top-level pipeline outside every workspace (no workspaceId) must never
  // create a phantom "null" board or a derived legacy card.
  h.addSession('orphan-root', { title: 'Orphan pipeline', lane: 'IDLE' })
  await h.hub.sync({}, { force: true })
  const launched = await h.pipelineAction('legacy-root', 'launch', { goal: 'Legacy goal', mode: 'orchestrate', template: 'coding' })
  const orphanLaunched = await h.pipelineAction('orphan-root', 'launch', { goal: 'Orphan goal', mode: 'orchestrate', template: 'coding' })
  const listed = (await h.cards()).filter(matter => matter.status?.legacy === true)
  const allBoardsRes = await h.hub.list({ kind: 'dsh/workspace_board', view: 'full' })
  const boardIds = allBoardsRes.ok ? allBoardsRes.data.items.map(matter => matter.id) : []
  const legacyCard = listed.find(matter => matter.id === 'legacy:legacy-root')
  const legacyId = legacyCard?.id
  const editLegacy = legacyId === undefined ? undefined : await h.hub.update(h.taskUri(legacyId), { title: 'nope' }, HUMAN)
  const deleteLegacy = legacyId === undefined ? undefined : await h.hub.delete(h.taskUri(legacyId), HUMAN)
  const startLegacy = legacyId === undefined ? undefined : await h.startTask(legacyId)
  const accepted = legacyId === undefined ? undefined : await h.acceptMerge(legacyId)
  const pipeAfter = await h.hub.get(makeUri('pipeline', 'legacy-root'), { view: 'full' })
  const board = await h.boardStatus()
  check('B35', launched.ok === true
    && orphanLaunched.ok === true
    && boardIds.join(',') === 'ws-1' && listed.length === 1
    && legacyCard !== undefined && legacyCard.status?.column === 'running'
    && legacyCard.status?.rootSessionId === 'legacy-root'
    && legacyCard.meta?.lifecycle === 'ready'
    && legacyCard.status?.legacy === true
    && editLegacy?.ok === false && editLegacy?.code === 'PRECONDITION_FAILED'
    && deleteLegacy?.ok === false && deleteLegacy?.code === 'PRECONDITION_FAILED'
    && startLegacy?.ok === true && startLegacy?.data?.alreadyStarted === true
    && accepted?.ok === true && accepted?.data?.archived === true
    && pipeAfter.ok === true && pipeAfter.data.status.terminated === true
    && board?.legacyTaskCount === 1 && board?.columns?.archived === 1,
  JSON.stringify({
    listed: listed.map(matter => [matter.id, matter.status?.column]),
    edit: editLegacy?.code, del: deleteLegacy?.code, start: startLegacy?.data,
    accept: accepted?.data?.archived, terminated: pipeAfter.data?.status?.terminated,
    legacyCount: board?.legacyTaskCount, columns: board?.columns,
    sessionId: legacyCard?.status?.sessionId, rootId: legacyCard?.status?.rootSessionId,
  }))
  h.dispose()
}

{
  // Persistence: board config, tasks, edges and edges' handoff contracts survive a restart.
  const root = tempRoot()
  const repoPath = makeRepo(join(root, 'repo'))
  const stateFile = join(root, 'board-state.json')
  const worktreeRoot = join(root, 'worktrees')
  const h1 = createHarness({ repoPath, boardOptions: { stateFile, worktreeRoot } })
  await h1.configure({ wipLimit: 4, autopilot: true, defaults: { template: 'frontend', mode: 'direct', role: 'designer', requires: ['vision'] } })
  const t1 = (await h1.createTask({ title: 'Persist A', goal: 'A goal' })).data.id
  const t2 = (await h1.createTask({ title: 'Persist B', goal: 'B goal' })).data.id
  const edge = await h1.createEdge(t1, t2, { deliverables: ['contract'], verifyCriteria: ['checked'] })
  h1.dispose()
  const raw = JSON.parse(readFileSync(stateFile, 'utf8'))
  // Poison the state file with stale entries bound to invalid workspace ids;
  // the reopened board must drop them instead of resurrecting a "null" board.
  const poisoned = {
    ...raw,
    boards: { ...raw.boards, null: { workspaceId: 'null', wipLimit: 3 }, undefined: { workspaceId: undefined } },
    tasks: { ...raw.tasks, 'task-0000000000': { taskId: 'task-0000000000', workspaceId: 'null', title: 'Poison', goal: 'Poison' } },
    edges: { ...raw.edges, 'edge-0000000000': { edgeId: 'edge-0000000000', workspaceId: 'null', fromTaskId: 'task-0000000000', toTaskId: 'task-0000000000' } },
  }
  writeFileSync(stateFile, JSON.stringify(poisoned, null, 2))
  const h2 = createHarness({ repoPath, boardOptions: { stateFile, worktreeRoot } })
  const board = await h2.boardStatus()
  const boardList = await h2.hub.list({ kind: 'dsh/workspace_board', view: 'full' })
  const boardIds = boardList.ok ? boardList.data.items.map(matter => matter.id) : []
  const poisonCard = await h2.cardStatus('task-0000000000')
  const cardA = await h2.cardStatus(t1)
  const cardB = await h2.cardStatus(t2)
  const edges = await h2.edges()
  check('B36', raw !== null && typeof raw === 'object'
    && boardIds.join(',') === 'ws-1' && poisonCard === undefined
    && board?.wipLimit === 4 && board?.autopilot === true
    && board?.defaults?.template === 'frontend' && board?.defaults?.role === 'designer'
    && cardA?.title === 'Persist A' && cardA?.column === 'backlog'
    && cardB?.title === 'Persist B'
    && edges.length === 1 && edges[0].id === edge.data.id
    && edges[0].spec.handoffContract.deliverables?.join(',') === 'contract'
    && JSON.stringify(cardA?.validateContract).includes('contract'),
  JSON.stringify({ wip: board?.wipLimit, cards: [cardA?.title, cardB?.title], edges: edges.length, rawKeys: Object.keys(raw ?? {}), boardIds, poisonCard }))
  h2.dispose()
}

// ── cleanup + summary ───────────────────────────────────────────────────────
for (const dir of tempRoots) {
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
}

const passed = results.filter(result => result.ok).length
assert.equal(passed, results.length, `${results.length - passed} workspace-board checks failed`)

console.log(`\n${passed}/${results.length} workspace-board checks passed`)
