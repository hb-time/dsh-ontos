// Offline tests for the Web UI control plane: registry, provider, the
// authenticated `/pm-rpc` channel, and the client module's control logic.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { ControlRegistry } from '../packages/core/src/control.js'
import { uiProvider } from '../packages/host/src/providers/ui.js'
import { mountControlChannel } from '../packages/host/src/channel.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

// ── registry ────────────────────────────────────────────────────────────────
{
  const controls = new ControlRegistry()
  controls.register({ id: 'theme', title: 'Theme', widget: 'theme', fields: { preference: { type: 'string' } }, initial: { preference: 'system' } })
  check('C01', controls.list().length === 1 && controls.get('theme').widget === 'theme')
  check('C02', (() => { try { controls.register({ id: 'Bad Id' }); return false } catch (error) { return error instanceof TypeError } })(), 'rejects an invalid id')

  const updated = controls.update('theme', { preference: 'dark' })
  check('C03', updated.ok && updated.data.revision === 1 && updated.data.spec.preference === 'dark')
  check('C04', controls.pendingForClient(0).length === 1 && controls.pendingForClient(1).length === 0, 'pending is revision filtered')

  const badField = controls.update('theme', { nope: 1 })
  check('C05', badField.ok === false && badField.code === 'INVALID_ARGUMENT', `unknown field → ${badField.code}`)

  const reported = controls.report('theme', { applied: true }, 1)
  const record = controls.get('theme')
  check('C06', reported.ok && record.appliedRevision === 1 && record.revision === 1 && controls.isApplied(record)
    && controls.pendingForClient(0).length === 0,
    `converged applied=${record.appliedRevision}, pending=${controls.pendingForClient(0).length}`)

  const noop = controls.update('theme', {})
  check('C07', noop.ok && noop.data.changed === false && controls.get('theme').revision === 1,
    `no-op write keeps revision at ${controls.get('theme').revision}`)
  controls.update('theme', {}, { refresh: true })
  const record2 = controls.get('theme')
  check('C07b', record2.revision === 2 && record2.appliedRevision === 1 && !controls.isApplied(record2),
    `refresh bumps revision to ${record2.revision}`)

  const unknown = controls.update('nope', {})
  check('C08', unknown.ok === false && unknown.code === 'NOT_FOUND')
}

// ── provider ────────────────────────────────────────────────────────────────
{
  const controls = new ControlRegistry()
  controls.register({ id: 'theme', title: 'Theme', widget: 'theme', fields: { preference: { type: 'string' } }, initial: { preference: 'system' } })
  const provider = uiProvider({}, controls)
  const listed = provider.list()
  check('P01', listed.length === 1 && listed[0].uri === 'pm://dsh/ui/theme' && listed[0].kind === 'dsh/ui')
  check('P02', provider.kindDescribe().actions.refresh !== undefined && Object.keys(provider.actions).length === 1,
    'kind describe matches implemented actions')

  const matter = listed[0]
  const update = await provider.update({}, { ...matter, id: 'theme', uri: matter.uri }, { preference: 'dark' }, {})
  check('P03', update.ok && controls.get('theme').spec.preference === 'dark', `update → ${update.code}`)

  const refreshed = await provider.actions.refresh({ emitUiPending() {} }, { id: 'theme', uri: matter.uri })
  check('P04', refreshed.ok && controls.get('theme').revision === 2, `refresh → revision ${controls.get('theme').revision}`)

  const described = await provider.describe({}, 'theme', matter)
  check('P05', described.reconcile === 'async' && described.fields['spec.preference'] !== undefined, 'describe exposes writable spec field')
  check('P06', Object.keys(described.actions).join(',') === 'refresh' && described.widget === 'theme',
    `theme describe actions=${Object.keys(described.actions).join(',')}`)
}

// ── declared control actions ────────────────────────────────────────────────
{
  const controls = new ControlRegistry()
  controls.register({
    id: 'turn',
    title: 'Turn',
    widget: 'turn',
    fields: { running: { type: 'bool' } },
    initial: { running: true },
    actions: { cancel: { risk: 'R1', description: 'Cancel the turn.' } },
  })
  const provider = uiProvider({}, controls)
  check('A01', provider.kindDescribe().actions.cancel !== undefined && provider.actionRisk('cancel') === 'R1',
    `kind actions=${Object.keys(provider.kindDescribe().actions).join(',')}`)
  check('A02', provider.opRisk('update', { id: 'turn' }) === 'R1' && provider.opRisk('update', { id: 'nope' }) === 'R1', 'update risk follows the control')

  const queued = await provider.actions.cancel({ emitUiPending() {}, emit() {} }, { id: 'turn', uri: 'pm://dsh/ui/turn' }, {}, { actor: 'human' })
  check('A03', queued.ok && controls.actionsForClient().length === 1
    && controls.actionsForClient()[0].action === 'cancel'
    && controls.actionsForClient()[0].args.running === true,
    `queued=${controls.actionsForClient().length} args=${JSON.stringify(controls.actionsForClient()[0]?.args)}`)

  const describedTurn = await provider.describe({}, 'turn', { id: 'turn', uri: 'pm://dsh/ui/turn' })
  check('A07', Object.keys(describedTurn.actions).sort().join(',') === 'cancel,refresh'
    && Object.keys(describedTurn.actions).length < Object.keys(provider.kindDescribe().actions).length + 1,
    `turn actions=${Object.keys(describedTurn.actions).sort().join(',')}`)
  const prediction = provider.predict({}, { id: 'turn', uri: 'pm://dsh/ui/turn' }, 'cancel', {}, {})
  check('A08', Array.isArray(prediction.effects) && prediction.effects.length === 1 && prediction.risk === 'R1',
    `prediction risk=${prediction.risk}`)
  const unknownAction = await provider.actions.refresh({}, { id: 'nope', uri: 'pm://dsh/ui/nope' })
  check('A04', unknownAction.ok === false && unknownAction.code === 'NOT_FOUND', 'refresh on an unknown control fails')

  const settled = controls.settleAction(controls.actionsForClient()[0].key)
  check('A05', settled === true && controls.actionsForClient().length === 0, 'settle removes the queued action')

  const badArgs = controls.queueAction('turn', 'cancel', { nope: 1 })
  check('A06', badArgs.ok === false && badArgs.code === 'INVALID_ARGUMENT', 'unknown action argument refused')
}

// ── authenticated channel ──────────────────────────────────────────────────
function fakeServer() {
  const routes = new Map()
  return {
    routes,
    register(route) { routes.set(route.path, route); return () => routes.delete(route.path) },
  }
}

function fakeConnection(rejection) {
  const admitted = []
  return {
    admitted,
    admit(request) {
      admitted.push(request.url)
      return rejection === undefined ? { peer: { principal: { kind: 'owner' } } } : { rejection }
    },
  }
}

function fakeHub(controls) {
  const invoked = []
  return {
    revision: 5,
    bindingMode: 'real',
    controls,
    _invoked: invoked,
    async get(uri) { return { ok: true, data: { uri, kind: 'dsh/tool', id: 'x' } } },
    async list(args) { return { ok: true, data: { items: [], total: 0, args } } },
    async describe(uri) { return { ok: true, data: { uri, fields: {} } } },
    async create(kind, spec, exec) { invoked.push(['create', kind, exec]); return { ok: true, data: { uri: `pm://dsh/${kind}/x` } } },
    async update(uri, spec, exec) { invoked.push(['update', uri, exec]); return { ok: true, data: { uri, spec } } },
    async delete(uri, exec) { invoked.push(['delete', uri, exec]); return { ok: true, data: { uri, deleted: true } } },
    async invoke(uri, action, args, exec) { invoked.push(['invoke', uri, action, exec]); return { ok: true, data: { uri, action } } },
    emitUiPending(id) { invoked.push(['pending', id]) },
    console: {
      execute: async (script, exec) => { invoked.push(['console', script, exec]); return { ok: true, text: `executed: ${script}` } },
    },
  }
}

function postTo(handler, path, body, peer) {
  return new Promise(resolve => {
    const req = new EventEmitter()
    req.method = 'POST'
    req.url = path
    const res = {
      statusCode: undefined,
      headers: undefined,
      body: '',
      writeHead(status, headers) { res.statusCode = status; res.headers = headers },
      end(text) { res.body = text ?? ''; resolve({ status: res.statusCode, body: res.body }) },
    }
    handler(req, res, peer)
    req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
}

function fakeCtx(server, connection) {
  return {
    get(name) {
      if (name === 'webServer') return server
      if (name === 'connection') return connection
      return undefined
    },
  }
}

{
  const controls = new ControlRegistry()
  controls.register({ id: 'theme', title: 'Theme', widget: 'theme', fields: { preference: { type: 'string' } }, initial: { preference: 'system' } })
  const server = fakeServer()
  const connection = fakeConnection()
  const hub = fakeHub(controls)
  const channel = mountControlChannel(fakeCtx(server, connection), hub)
  check('CH01', channel.mounted && server.routes.has('/pm-rpc') && server.routes.get('/pm-rpc').kind === 'prefix',
    `channel=${channel.channel}`)
  const handler = server.routes.get('/pm-rpc').handler

  const listed = await postTo(handler, '/pm-rpc/controls', { since: 0 })
  const listedBody = JSON.parse(listed.body)
  check('CH02', listed.status === 200 && listedBody.ok && listedBody.value.controls.length === 1,
    `controls=${listedBody.value?.controls?.length}`)

  const unauth = await postTo(handler, '/pm-rpc/controls', {})
  check('CH03', unauth.status === 200, 'authenticated request passes admission')

  const applied = await postTo(handler, '/pm-rpc/control/update', { id: 'theme', spec: { preference: 'dark' } })
  check('CH04', JSON.parse(applied.body).ok && controls.get('theme').spec.preference === 'dark'
    && controls.get('theme').revision === 1, `revision=${controls.get('theme').revision}`)
  check('CH05', hub._invoked.some(entry => entry[0] === 'pending' && entry[1] === 'theme'), 'pending notification emitted')

  const consoleRun = await postTo(handler, '/pm-rpc/console/execute', { script: 'status', session: 'session-x' })
  const consoleBody = JSON.parse(consoleRun.body)
  const consoleCall = hub._invoked.find(entry => entry[0] === 'console')
  check('CH05b', consoleBody.ok === true && consoleBody.value?.text === 'executed: status'
    && consoleCall?.[2]?.actor === 'human' && consoleCall?.[2]?.sessionId === 'session-x',
    JSON.stringify({ actor: consoleCall?.[2]?.actor, session: consoleCall?.[2]?.sessionId }))

  const consoleEmpty = await postTo(handler, '/pm-rpc/console/execute', { script: '   ' })
  check('CH05c', JSON.parse(consoleEmpty.body).ok === false
    && JSON.parse(consoleEmpty.body).error.code === 'pm/invalid-argument', 'empty console script refused')

  const consoleCommands = await postTo(handler, '/pm-rpc/console/commands', {})
  const commandsBody = JSON.parse(consoleCommands.body)
  check('CH05d', commandsBody.ok === true && Array.isArray(commandsBody.value.commands)
    && commandsBody.value.commands.includes('status'), `${commandsBody.value?.commands?.length} commands`)

  const reported = await postTo(handler, '/pm-rpc/control/report', { id: 'theme', status: { preference: 'dark' }, appliedRevision: 1 })
  check('CH06', controls.get('theme').appliedRevision === 1, `applied=${controls.get('theme').appliedRevision}`)

  const getVerb = await postTo(handler, '/pm-rpc/pm/verb', { verb: 'get', uri: 'pm://dsh/tool/bash', args: { view: 'brief' } })
  const getBody = JSON.parse(getVerb.body)
  check('CH07', getBody.ok && getBody.value.ok && getBody.value.data.uri === 'pm://dsh/tool/bash', 'get routed through the hub')

  const invokeVerb = await postTo(handler, '/pm-rpc/pm/verb', { verb: 'invoke', uri: 'pm://dsh/tool/bash', args: { action: 'invoke' } })
  const invokeCall = hub._invoked.find(entry => entry[0] === 'invoke')
  check('CH08', JSON.parse(invokeVerb.body).ok && invokeCall !== undefined && invokeCall[3].actor === 'human' && invokeCall[3].source === 'ui',
    `actor=${invokeCall?.[3]?.actor} source=${invokeCall?.[3]?.source}`)

  const badVerb = await postTo(handler, '/pm-rpc/pm/verb', { verb: 'teleport' })
  check('CH09', JSON.parse(badVerb.body).error.code === 'pm/invalid-argument', 'unknown verb refused')

  const queuedAction = await postTo(handler, '/pm-rpc/control/action', { id: 'turn', action: 'cancel' })
  check('CH10a', JSON.parse(queuedAction.body).ok === true && hub.controls?.actionsForClient !== undefined,
    'control action endpoint responds')

  const unknown = await postTo(handler, '/pm-rpc/nope', {})
  check('CH10', JSON.parse(unknown.body).error.code === 'pm/unknown-endpoint')

  const methodNotAllowed = await new Promise(resolve => {
    const req = new EventEmitter()
    req.method = 'GET'
    req.url = '/pm-rpc/controls'
    const res = {
      statusCode: undefined,
      headers: undefined,
      body: '',
      writeHead(status, headers) { res.statusCode = status; res.headers = headers },
      end(text) { res.body = text ?? ''; resolve({ status: res.statusCode, headers: res.headers }) },
    }
    handler(req, res)
  })
  check('CH11', methodNotAllowed.status === 405 && methodNotAllowed.headers.allow === 'POST', 'non-POST is refused')

  channel.dispose()
  check('CH12', !server.routes.has('/pm-rpc'), 'dispose unregisters the channel')

  check('CH13', (() => {
    const absent = mountControlChannel({ get: () => undefined }, hub)
    return absent.mounted === false && typeof absent.dispose === 'function'
  })(), 'mounting without services degrades')
}

{
  // Current DSH authenticates the route itself (`auth: 'required'`) and
  // passes the admitted Peer to the handler; no legacy `connection.admit` exists.
  const controls = new ControlRegistry()
  controls.register({ id: 'theme', title: 'Theme', widget: 'theme', fields: { preference: { type: 'string' } }, initial: { preference: 'system' } })
  const server = fakeServer()
  const hub = fakeHub(controls)
  const channel = mountControlChannel(fakeCtx(server), hub)
  check('CH17', channel.mounted && server.routes.has('/pm-rpc') && server.routes.get('/pm-rpc').auth === 'required',
    'mounts on webServer alone with route-level auth')
  const handler = server.routes.get('/pm-rpc').handler

  const noPeer = await postTo(handler, '/pm-rpc/controls', {})
  check('CH17b', noPeer.status === 401 && noPeer.body === 'unauthorized', `missing peer=${noPeer.status}`)

  const owner = await postTo(handler, '/pm-rpc/controls', { since: 0 }, { principal: { kind: 'owner' } })
  const ownerBody = JSON.parse(owner.body)
  check('CH17c', owner.status === 200 && ownerBody.ok && ownerBody.value.controls.length === 1,
    `owner controls=${ownerBody.value?.controls?.length}`)

  const apiPeer = await postTo(handler, '/pm-rpc/controls', {}, { principal: { kind: 'api', name: 'robot' } })
  const apiBody = JSON.parse(apiPeer.body)
  check('CH17d', apiPeer.status === 200 && apiBody.ok === false && apiBody.error.code === 'pm/forbidden',
    `api peer=${apiBody.error?.code}`)

  const refused = await postTo(handler, '/pm-rpc/pm/verb', { verb: 'delete', uri: 'pm://dsh/tool/x' }, { principal: { kind: 'api' } })
  check('CH17e', JSON.parse(refused.body).error.code === 'pm/forbidden' && !hub._invoked.some(entry => entry[0] === 'delete'),
    'non-owner peer never reaches a mutation')
  channel.dispose()
}

{
  // rejected admissions never reach the dispatcher
  const controls = new ControlRegistry()
  const server = fakeServer()
  const hub = fakeHub(controls)
  const denied = mountControlChannel(fakeCtx(server, fakeConnection(401)), hub)
  const handler = server.routes.get('/pm-rpc').handler
  const response = await postTo(handler, '/pm-rpc/controls', {})
  check('CH14', response.status === 401 && response.body === 'unauthorized', `rejected=${response.status}`)
  denied.dispose()

  const forbiddenServer = fakeServer()
  const forbidden = mountControlChannel(fakeCtx(forbiddenServer, fakeConnection(403)), hub)
  const forbiddenResponse = await postTo(forbiddenServer.routes.get('/pm-rpc').handler, '/pm-rpc/controls', {})
  check('CH15', forbiddenResponse.status === 403 && forbiddenResponse.body === 'forbidden', `rejected=${forbiddenResponse.status}`)
  forbidden.dispose()

  // a non-owner Peer still gets a pm/forbidden envelope
  const ownerServer = fakeServer()
  const nonOwner = { admit: () => ({ peer: { principal: { kind: 'api', name: 'robot' } } }) }
  const channel = mountControlChannel(fakeCtx(ownerServer, nonOwner), hub)
  const refused = await postTo(ownerServer.routes.get('/pm-rpc').handler, '/pm-rpc/pm/verb', { verb: 'delete', uri: 'pm://dsh/tool/x' })
  check('CH16', JSON.parse(refused.body).error.code === 'pm/forbidden', 'non-owner Peer is refused')
  const nonOwnerHub = fakeHub(controls)
  mountControlChannel(fakeCtx(ownerServer, nonOwner), nonOwnerHub)
  const consoleRefused = await postTo(ownerServer.routes.get('/pm-rpc').handler, '/pm-rpc/console/execute', { script: 'status' })
  check('CH16b', JSON.parse(consoleRefused.body).error?.code === 'pm/forbidden'
    && !nonOwnerHub._invoked.some(entry => entry[0] === 'console'), 'console execution is owner-only')
  channel.dispose()
}

// ── client module ───────────────────────────────────────────────────────────
function loadClientModule() {
  let captured
  const source = readFileSync(new URL('../packages/host/client.js', import.meta.url), 'utf8')
  const fakeWindow = { __ModuleLoader__: { load(definition) { captured = definition } } }
  new Function('window', source)(fakeWindow)
  class StubComponent {
    constructor(props) { this.props = props ?? {}; this.state = {} }
    setState(next) { this.state = { ...this.state, ...(typeof next === 'function' ? next(this.state) : next) } }
  }
  const react = {
    Component: StubComponent,
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: value => [value, () => {}],
    useEffect: () => {},
    useMemo: fn => fn(),
    useRef: value => ({ current: value }),
    useCallback: fn => fn,
  }
  const module = captured.factory(specifier => {
    if (specifier === 'react') return react
    throw new Error(`unexpected require ${specifier}`)
  })
  return { captured, module }
}

{
  const { captured, module } = loadClientModule()
  check('M01', captured.id === '@local/programmatter' && module.inject.includes('slots') && module.__test !== undefined,
    `loader id=${captured.id}`)

  const calls = []
  const services = {
    theme: {
      setTheme(value) { calls.push(['setTheme', value]) },
      setFontSize(role, px) { calls.push(['setFontSize', role, px]) },
      setFontFamily(role, value) { calls.push(['setFontFamily', role, value]) },
      getTheme() { return { preference: 'light', fontSizes: { text: 13, code: 11, terminal: 13 } } },
    },
    layout: { toggleSidebar() { calls.push(['toggleSidebar']) } },
    modelDirectories: {
      directoryFor(sessionId) {
        return { select: async selection => { calls.push(['selectModel', sessionId, selection.provider, selection.model]); return { ok: true } } }
      },
    },
  }
  globalThis.fetch = async (url, init) => {
    calls.push(['fetch', url, JSON.parse(init.body)])
    return { ok: true, json: async () => ({ ok: true, value: { ok: true } }) }
  }
  const remote = {
    session: {
      selectModel: async request => { calls.push(['remoteSelect', request.sessionId, request.model]); return { ok: true } },
      cancel: async request => { calls.push(['cancel', request.sessionId]); return { ok: true } },
    },
    commands: { execute: async (sessionId, line) => { calls.push(['command', sessionId, line]); return { ok: true } } },
  }
  const ctx = {
    get(name) { return services[name] },
    remote,
    slots: { inject() {}, register() {} },
    locale: { register() {}, getLocale: () => 'en' },
  }

  const apply = module.__test.applyControl
  const theme = await apply(ctx, { id: 'theme', widget: 'theme', spec: { preference: 'dark' } }, 'session-1')
  check('M02', theme.ok && calls.some(call => call[0] === 'setTheme' && call[1] === 'dark'), `theme applied=${theme.ok} error=${theme.error ?? ''}`)

  const model = await apply(ctx, { id: 'model', widget: 'session-model', spec: { provider: 'minimax-cn', model: 'MiniMax-M4' } }, 'session-1')
  check('M03', model.ok && calls.some(call => call[0] === 'selectModel' && call[2] === 'minimax-cn' && call[3] === 'MiniMax-M4'),
    `model applied=${model.ok}`)

  const permission = await apply(ctx, { id: 'permission', widget: 'session-permission', spec: { preset: 'never' } }, 'session-1')
  check('M04', permission.ok && calls.some(call => call[0] === 'command' && call[2] === '/permission never'),
    `permission applied=${permission.ok} error=${permission.error ?? ''}`)

  const sidebar = await apply(ctx, { id: 'sidebar', widget: 'sidebar', spec: { collapsed: true } }, 'session-1')
  check('M05', sidebar.ok && calls.some(call => call[0] === 'toggleSidebar'), `sidebar applied=${sidebar.ok}`)

  const actionOnly = await apply(ctx, { id: 'prompt', widget: 'prompt', spec: { text: 'x', mode: 'queue' } }, 'session-1')
  check('M22b', actionOnly.ok, `action-only spec apply is a no-op (ok=${actionOnly.ok})`)

  const unsupported = await apply(ctx, { id: 'x', widget: 'nope', spec: {} }, 'session-1')
  check('M06', unsupported.ok === false && typeof unsupported.error === 'string', `unknown widget → ${unsupported.error}`)

  const degraded = await apply({ get: () => undefined, remote: {} }, { id: 'theme', widget: 'theme', spec: { preference: 'dark' } }, 'session-1')
  check('M07', degraded.ok === false && /theme service/.test(degraded.error ?? ''), 'missing service degrades instead of throwing')

  const host = await module.__test.callHost(ctx, 'control/report', { id: 'theme', status: {}, appliedGeneration: 1 })
  check('M08', host.ok && calls.some(call => call[0] === 'fetch' && call[1] === '/pm-rpc/control/report'),
    'client writes through the authenticated channel route')

  globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({ ok: false }) })
  const unavailable = await module.__test.callHost(ctx, 'controls', {})
  check('M09', unavailable.ok === false && /channel 401/.test(unavailable.error ?? ''), 'unauthenticated channel degrades')

  const typography = await apply(ctx, { id: 'typography', widget: 'typography', spec: { textSize: 15, codeSize: 12 } }, 'session-1')
  check('M11', typography.ok && calls.some(call => call[0] === 'setFontSize' && call[1] === 'text' && call[2] === 15),
    `typography applied=${typography.ok} error=${typography.error ?? ''}`)

  const localeApplied = await apply({
    get(name) { return name === 'locale' ? { setLocale: value => calls.push(['setLocale', value]), getLocale: () => 'en' } : undefined },
  }, { id: 'locale', widget: 'locale', spec: { language: 'zh' } }, 'session-1')
  check('M12', localeApplied.ok && calls.some(call => call[0] === 'setLocale' && call[1] === 'zh'), `locale applied=${localeApplied.ok}`)

  const rightbar = await apply({
    get(name) { return name === 'sidebarRight' ? { isExpanded: () => false, toggleExpanded: () => calls.push(['toggleExpanded']) } : undefined },
  }, { id: 'rightbar', widget: 'rightbar', spec: { expanded: true } }, 'session-1')
  check('M13', rightbar.ok && calls.some(call => call[0] === 'toggleExpanded'), `rightbar applied=${rightbar.ok}`)

  const panel = await apply({
    get(name) { return name === 'layout' ? { selectPanel: value => calls.push(['selectPanel', value]) } : undefined },
  }, { id: 'main-panel', widget: 'main-panel', spec: { panel: 'settings' } }, 'session-1')
  check('M14', panel.ok && calls.some(call => call[0] === 'selectPanel' && call[1] === 'settings'), `panel applied=${panel.ok}`)

  const draft = await apply(ctx, { id: 'draft', widget: 'draft', spec: { text: 'hello' } }, 'session-1', {
    inputActions: { setDraft: value => calls.push(['setDraft', value]) },
    input: { draft: '' },
  })
  check('M15', draft.ok && calls.some(call => call[0] === 'setDraft' && call[1] === 'hello'), `draft applied=${draft.ok}`)

  const title = await apply({
    get: () => undefined,
    remote: { session: { rename: async request => { calls.push(['rename', request.title]); return { ok: true } } } },
  }, { id: 'session-title', widget: 'session-title', spec: { title: 'New name' } }, 'session-1')
  check('M16', title.ok && calls.some(call => call[0] === 'rename' && call[1] === 'New name'), `title applied=${title.ok}`)

  const preset = await apply({
    get: () => undefined,
    remote: { agentPresets: { select: async (agentId, name) => { calls.push(['preset', agentId, name]); return { ok: true } } } },
  }, { id: 'agent-preset', widget: 'agent-preset', spec: { preset: 'planner' } }, 'session-1')
  check('M17', preset.ok && calls.some(call => call[0] === 'preset' && call[2] === 'planner'), `preset applied=${preset.ok}`)

  const cancel = await module.__test.applyAction(ctx, { action: 'cancel' }, 'session-1', {})
  check('M18', cancel.ok && calls.some(call => call[0] === 'cancel'), `cancel action=${cancel.ok} error=${cancel.error ?? ''}`)

  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, value: {} }) })
  const explicit = await module.__test.applyAction({
    get: () => undefined,
    remote: { session: { prompt: async request => { calls.push(['explicitPrompt', request.sessionId]); return { ok: true } } } },
  }, { action: 'send', args: { text: 'targeted', sessionId: 'session-abc' } }, undefined, {})
  check('M19b', explicit.ok && calls.some(call => call[0] === 'explicitPrompt' && call[1] === 'session-abc'),
    `explicit session target ok=${explicit.ok} error=${explicit.error ?? ''}`)

  const send = await module.__test.applyAction({
    get: () => undefined,
    remote: { session: { prompt: async request => { calls.push(['prompt', request.mode, request.content[0].text, typeof request.requestId]); return { ok: true } } } },
  }, { action: 'send', args: { text: 'hi', mode: 'queue' } }, 'session-1', {})
  check('M19', send.ok && calls.some(call => call[0] === 'prompt' && call[2] === 'hi' && call[3] === 'string'), `send action=${send.ok} error=${send.error ?? ''}`)

  const open = await module.__test.applyAction({
    get(name) { return name === 'uiWorkspace' ? { openSession: target => calls.push(['openSession', target]) } : undefined },
  }, { action: 'open', args: { sessionId: 'session-9' } }, 'session-1', {})
  check('M20', open.ok && calls.some(call => call[0] === 'openSession' && call[1] === 'session-9'), `open action=${open.ok}`)

  const kill = await module.__test.applyAction({
    get: () => undefined,
    remote: { job: { kill: async request => { calls.push(['kill', request.jobId]); return { ok: true } } } },
  }, { action: 'kill', args: { jobId: 'job-7' } }, 'session-1', {})
  check('M21', kill.ok && calls.some(call => call[0] === 'kill' && call[1] === 'job-7'), `kill action=${kill.ok} error=${kill.error ?? ''}`)

  const family = await apply(ctx, { id: 'font-family', widget: 'font-family', spec: { textFamily: 'Inter' } }, 'session-1')
  check('M23', family.ok && calls.some(call => call[0] === 'setFontFamily' && call[1] === 'text' && call[2] === 'Inter'),
    `font-family applied=${family.ok} error=${family.error ?? ''}`)

  const workspace = {
    startSession: value => calls.push(['startSession', value]),
    forkSession: async value => { calls.push(['forkSession', value]); return 'child-1' },
    archiveSession: async value => { calls.push(['archiveSession', value]) },
    pinSession: async value => { calls.push(['pinSession', value]) },
    unpinSession: async value => { calls.push(['unpinSession', value]) },
  }
  const workspaceCtx = { get(name) { return name === 'uiWorkspace' ? workspace : undefined } }
  const started = await module.__test.applyAction(workspaceCtx, { action: 'new', args: { workspaceId: 'ws-1' } }, 'session-1', {})
  const forked = await module.__test.applyAction(workspaceCtx, { action: 'fork', args: {} }, 'session-1', {})
  const archived = await module.__test.applyAction(workspaceCtx, { action: 'archive', args: {} }, 'session-1', {})
  const pinned = await module.__test.applyAction(workspaceCtx, { action: 'pin', args: {} }, 'session-1', {})
  check('M24', started.ok && forked.ok && archived.ok && pinned.ok
    && calls.some(call => call[0] === 'startSession' && call[1] === 'ws-1')
    && calls.some(call => call[0] === 'forkSession') && calls.some(call => call[0] === 'archiveSession')
    && calls.some(call => call[0] === 'pinSession'),
    `workspace actions new/fork/archive/pin=${started.ok}/${forked.ok}/${archived.ok}/${pinned.ok}`)

  const emptySend = await module.__test.applyAction(ctx, { action: 'send', args: { text: '   ' } }, 'session-1', {})
  check('M22', emptySend.ok === false && /empty prompt/.test(emptySend.error ?? ''), 'empty prompt is refused')

  const themeFields = module.__test.fieldEntries({ widget: 'theme' })
  const promptFields = module.__test.fieldEntries({ widget: 'prompt' })
  check('M10', themeFields.some(([name, field]) => name === 'preference' && field.enum.includes('dark'))
    && promptFields.some(([name]) => name === 'mode'), 'control fields are rendered from the widget map')
}

const failed = results.filter(result => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} UI-control checks passed`)
if (failed.length > 0) {
  console.log('FAILED:', failed.map(result => result.id).join(', '))
  process.exitCode = 1
}
