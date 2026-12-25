// Offline checks for the client artifact itself: loader format, package wiring,
// slot registration, theme tokens, and graceful degradation. Control logic is
// covered by pm.controls.test.mjs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

const bundle = new URL('../packages/host/', import.meta.url)
const source = readFileSync(new URL('client.js', bundle), 'utf8')
const packageJson = JSON.parse(readFileSync(new URL('package.json', bundle), 'utf8'))

// ── loader format ──────────────────────────────────────────────────────────
{
  let captured
  const fakeWindow = { __ModuleLoader__: { load(definition) { captured = definition } } }
  new Function('window', source)(fakeWindow)
  check('K01', captured !== undefined && captured.id === '@local/ontos' && typeof captured.factory === 'function',
    `id=${captured?.id}`)

  const requires = [...source.matchAll(/require\(\s*'([^']+)'\s*\)/g)].map(match => match[1])
  check('K02', requires.length === 1 && requires[0] === 'react', `requires=${requires.join(',')}`)
  check('K03', !/react-dom|document\.body|querySelector\('#root'\)/.test(source), 'no react-dom, no app-root replacement')
  check('K04', /typeof EventSource/.test(source) && /EventSource\(EVENTS_ROUTE\)/.test(source), 'EventSource is feature-guarded')
  // S03 owns its palette in two explicit token tables (theme registration and
  // the global base sheet); component code must still draw from theme tokens.
  const s03Start = source.indexOf('const S03_FONT_SANS')
  const s03End = source.indexOf('function installS03Theme', s03Start)
  const outsideS03 = s03Start > 0 && s03End > s03Start
    ? source.slice(0, s03Start) + source.slice(s03End)
    : source
  const literals = [...outsideS03.matchAll(/#[0-9a-f]{6}\b/gi)].length
  check('K05', /var\(--dsw-alias-/.test(source) && /S03_THEME_TOKENS/.test(source) && literals <= 4,
    `theme tokens used; literal colors outside S03=${literals}`)
  check('K06', source.includes('/pm-rpc') && source.includes('control/report'), 'writes go through the authenticated channel')
}

// ── factory contract ───────────────────────────────────────────────────────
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
/**
 * The Host locale face (`ctx.get('locale')`): dictionaries, a snapshot object
 * whose `active` carries the UI language, and `bind(namespace)` resolving the
 * active language per call. This is the real shape — `getLocale()` returns a
 * snapshot object, not a string.
 */
function makeLocaleFace(active) {
  const dictionaries = new Map()
  const normalize = locale => String(locale).toLowerCase()
  const face = {
    active,
    registrations: [],
    register(namespace, localeOrDicts) {
      if (typeof localeOrDicts === 'string') return () => {}
      const table = new Map()
      for (const [locale, dict] of Object.entries(localeOrDicts)) table.set(normalize(locale), dict)
      dictionaries.set(namespace, table)
      face.registrations.push({ namespace, dictionaries: localeOrDicts })
      return () => {}
    },
    getSnapshot() { return { active: face.active, locales: [], revision: 0 } },
    subscribe() { return () => {} },
    bind(namespace) {
      return (key, params) => {
        const table = dictionaries.get(namespace)
        let template
        for (const locale of [normalize(face.active), 'en']) {
          const value = table?.get(locale)?.[key]
          if (value !== undefined) { template = value; break }
        }
        if (template === undefined) template = key
        if (params === undefined) return template
        return template.replace(/\{([a-z]+)\}/gi, (match, name) => (params[name] === undefined ? match : String(params[name])))
      }
    },
    setActive(next) { face.active = next },
  }
  return face
}

{
  let captured
  const fakeWindow = { __ModuleLoader__: { load(definition) { captured = definition } } }
  new Function('window', source)(fakeWindow)
  const module = captured.factory(specifier => {
    if (specifier === 'react') return react
    throw new Error(`unexpected require ${specifier}`)
  })
  check('K07', module.inject.includes('slots') && typeof module.apply === 'function' && module.__test !== undefined,
    `inject=${module.inject.join(',')}`)
  check('K07b', source.includes('data-pm-task-result') && source.includes('board.result') && source.includes('dsh-headless'),
    'headless task cards expose the scheduled result')

  const registrations = []
  const localeRegistrations = []
  const injected = []
  const registered = []
  const ctx = {
    get(name) { return this[name] },
    slots: {
      inject(name, callback) {
        injected.push(name)
        const result = callback()
        // `main` uses a generator effect; run it up to its first yield.
        if (result !== null && typeof result === 'object' && typeof result.next === 'function') result.next()
      },
      register(options, component) { registrations.push(options); registered.push({ name: options?.name, component }) },
    },
    locale: { register(namespace, dictionaries) { localeRegistrations.push([namespace, dictionaries]) }, getLocale: () => 'zh' },
  }
  module.apply(ctx)
  const dockEntry = registered.find(entry => entry.name === 'conversation.composer.dock')
  check('K08', ['conversation.composer.dock', 'main', 'sidebar.panellist'].every(name => injected.includes(name)),
    `slots=${injected.join(',')}`)
  check('K09', dockEntry !== undefined && registrations.some(options => options.id === 'ontos-status')
    && registered.some(entry => entry.name === 'main') && registrations.some(options => options.key === 'ontos')
    && registered.some(entry => entry.name === 'sidebar.panellist'),
    `main=${JSON.stringify(registrations.find(options => options.name === 'main'))}`)
  check('K10', localeRegistrations.length === 1 && localeRegistrations[0][1].en !== undefined && localeRegistrations[0][1].zh !== undefined,
    'en+zh dictionaries registered')

  // apply is safe without the services a stripped-down host might omit.
  const bare = { get: () => undefined, slots: { inject(name, callback) { callback() }, register() {} } }
  check('K11', (() => { try { module.apply(bare); return true } catch { return false } })(), 'apply survives a minimal ctx')

  // A Cordis context throws on un-injected service reads, so the client must
  // resolve optional services through ctx.get (this exact bug kept it from
  // activating at all).
  const guarded = new Proxy({ get: () => undefined, slots: { inject: () => {}, register: () => {} }, effect: () => () => {} }, {
    get(target, prop) {
      if (prop in target) return target[prop]
      if (typeof prop === 'string' && /^[a-zA-Z]/.test(prop)) throw new Error(`cannot get property "${prop}" without inject`)
      return undefined
    },
  })
  check('K11b', (() => { try { module.apply(guarded); return true } catch { return false } })(), 'apply never reads an un-injected service')
  // `remote` is the one direct read, and it sits inside try/catch on purpose.
  const directReads = [...source.matchAll(/ctx\.([a-zA-Z]+)/g)].map(match => match[1]).filter(name => !['get', 'slots', 'effect', 'on', 'remote', 'inject'].includes(name))
  check('K11c', directReads.length === 0, `direct ctx service reads=${[...new Set(directReads)].join(',') || 'none'}`)

  // S03 · Dark Precision Engineering: one registered theme carries the
  // charcoal ladder, the lavender accent and the 2px focus ring contract.
  {
    const theme = {
      preference: 'light', registered: [], setCalls: [], layers: new Map(),
      getTheme() { return { preference: this.preference } },
      register(definition) {
        this.registered.push(definition)
        return () => { this.registered = this.registered.filter(entry => entry !== definition) }
      },
      setTheme(id) { this.preference = id; this.setCalls.push(id) },
      overrideTokens(source, tokens) {
        this.layers.set(source, tokens)
        return () => { this.layers.delete(source) }
      },
    }
    let disposeS03
    const themeCtx = {
      get(name) { return name === 'theme' ? theme : undefined },
      inject(services, callback) {
        const scope = { get: name => (name === 'theme' && services.includes('theme') ? theme : undefined) }
        const dispose = callback(scope)
        if (services.length === 1 && services[0] === 'theme') disposeS03 = dispose
        return dispose
      },
      slots: { inject() {}, register() {} },
    }
    module.apply(themeCtx)
    const def = theme.registered[0]
    const tokens = def?.tokens ?? {}
    const layer = theme.layers.get('s03-dark-precision') ?? {}
    const t = module.__test
    check('K287', def?.id === t.S03_THEME_ID && def?.colorScheme === 'dark'
      && theme.preference === 'dark' && theme.setCalls.includes('dark')
      && layer['--bg-canvas']?.dark === '#08090A' && layer['--accent-link']?.light === '#7C88F5'
      && Object.keys(layer).length === Object.keys(tokens).length
      && tokens['--bg-canvas'] === '#08090A' && tokens['--bg-l1'] === '#0F1012'
      && tokens['--bg-l2'] === '#16181C' && tokens['--bg-l3'] === '#1E2128'
      && tokens['--ink-primary'] === '#F4F5F6' && tokens['--ink-secondary'] === '#9A9FA8'
      && tokens['--ink-muted'] === '#858B94' && tokens['--cta-white-bg'] === '#F4F5F6'
      && tokens['--cta-white-ink'] === '#08090A' && tokens['--accent-bg'] === '#4F5BD5'
      && tokens['--accent-link'] === '#7C88F5' && tokens['--border-hairline'] === '#23262B'
      && tokens['--border-hover'] === 'rgba(255,255,255,0.16)'
      && tokens['--specular-top'] === 'inset 0 1px 0 0 rgba(255,255,255,0.06)'
      && tokens['--dsw-focus-ring-color'] === '#7C88F5'
      && tokens['--dsw-alias-bg-base'] === '#08090A' && tokens['--dsw-alias-button-primary-fill'] === '#F4F5F6'
      && tokens['--dsw-alias-label-primary-foreground'] === '#08090A'
      && tokens['--dsw-alias-border-l1'] === '#23262B' && tokens['--dsw-alias-link'] === '#7C88F5'
      && tokens['--dsw-alias-state-warn-primary'] === '#D6A45C'
      && t.S03_FONT_SANS.startsWith("'Geist'") && t.S03_FONT_MONO.startsWith("'Geist Mono'")
      && tokens['--dsw-font-family'] === t.S03_FONT_SANS && tokens['--ds-font-family-code'] === t.S03_FONT_MONO,
      `id=${def?.id} pref=${theme.preference} tokens=${Object.keys(tokens).length} layer=${Object.keys(layer).length}`)
    check('K287b', /body :focus-visible/.test(t.S03_GLOBAL_CSS) && /outline: 2px solid var\(--accent-link/.test(t.S03_GLOBAL_CSS)
      && /outline-offset: 2px/.test(t.S03_GLOBAL_CSS) && /--dsh-content-font-size: 15px/.test(t.S03_GLOBAL_CSS)
      && /font-variant-numeric: tabular-nums/.test(t.S03_GLOBAL_CSS) && /text-autospace: normal/.test(t.S03_GLOBAL_CSS)
      && /--dsw-menu-backdrop-filter: blur\(12px\)/.test(t.S03_GLOBAL_CSS)
      && /--dsw-elevation-stroke-color: var\(--border-hairline/.test(t.S03_GLOBAL_CSS)
      && /::selection \{ background: rgba\(79, 91, 213/.test(t.S03_GLOBAL_CSS),
      'S03 global sheet carries the focus ring, 15px content scale and hairline elevation')
    try { disposeS03?.() } catch {}
    check('K287c', theme.preference === 'light' && theme.registered.length === 0 && theme.layers.size === 0,
      `dispose restored preference=${theme.preference} themes=${theme.registered.length} layers=${theme.layers.size}`)
  }
}

// ── component degradation ──────────────────────────────────────────────────
{
  let captured
  const fakeWindow = { __ModuleLoader__: { load(definition) { captured = definition } } }
  new Function('window', source)(fakeWindow)
  const module = captured.factory(() => react)
  const components = new Map()
  const ctx = {
    slots: {
      inject(name, callback) {
        const result = callback()
        if (result !== null && typeof result === 'object' && typeof result.next === 'function') result.next()
      },
      register(options, component) { components.set(options?.name, component) },
    },
    get: () => undefined,
  }
  module.apply(ctx)
  const dock = { name: 'conversation.composer.dock', component: components.get('conversation.composer.dock') }
  check('K12', dock !== undefined && typeof dock.component === 'function', 'a component factory is registered')

  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('offline') }
  let rendered
  let threw = false
  try {
    const wrapper = dock.component({ sessionId: 'session-1' })
    // The registered entry is the error boundary; invoke the dock inside it.
    const inner = wrapper && Array.isArray(wrapper.children) ? wrapper.children[0] : undefined
    rendered = inner && typeof inner.type === 'function' ? inner.type(inner.props) : wrapper
  } catch { threw = true }
  check('K13', threw === false, 'rendering never throws when /pm/status is unreachable')
  check('K14', rendered === null, 'renders nothing before the first status arrives')
  check('K14b', /ACTION_ONLY_WIDGETS/.test(source), 'action-only widgets are handled without a desired spec')
  check('K14c', /data-pm-console': 'tab'/.test(source) && /data-pm-console-input/.test(source)
    && /data-pm-console-log/.test(source) && /'console\/execute'|"console\/execute"/.test(source.replace(/\\/g, '')),
    'the panel console tab runs scripts over the authenticated channel')
  const panelOpenReferences = (source.match(/data-pm-panel-open/g) ?? []).length
  check('K14h', /data-pm-dock-jump/.test(source) && panelOpenReferences === 1
    && !/data-pm-console-toggle/.test(source) && !/data-pm-panel-open[^\n]*tools/.test(source)
    && !/dock\.objects|dock\.kinds|headline/.test(source),
    `the composer dock is exactly one jump into the panel; panel-open refs=${panelOpenReferences}`)
  check('K14d', /console\/(commands|execute)/.test(source) && /PM-CONSOLE|console\.hint/.test(source),
    'console command surface present')
  check('K14e', /data-pm-panel-open/.test(source) && /data-pm-panel'?\s*:\s*'global'/.test(source)
    && /createGlobalPanel/.test(source), 'global panel component registered')
  check('K14f', /sidebar\.panellist/.test(source) && /name:\s*'main'/.test(source)
    && /PANEL_ID/.test(source), 'global panel is mounted on the main slot with a sidebar entry')
  check('K14g', /callHost\(ctx, 'executions'/.test(source) && /'console\/execute'/.test(source),
    'global panel reads the ledger and runs console scripts')
  globalThis.fetch = previousFetch
}

// ── panel: tabs and multi-agent run lanes ──────────────────────────────────
{
  let captured
  const fakeWindow = { __ModuleLoader__: { load(definition) { captured = definition } } }
  new Function('window', source)(fakeWindow)

  // A hooks-capable React stub: state lives in `states`, updates are applied
  // synchronously, effects never run. Rendering is a plain function call.
  const states = { panel: [], tools: [] }
  const effects = []
  let index = 0
  let current = states.panel
  const hooks = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const slot = index
      // Capture the owning store: callbacks (e.g. the panel's drawer
      // subscription) can fire while another component's render is current.
      const owner = current
      index += 1
      if (!(slot in owner)) owner[slot] = typeof initial === 'function' ? initial() : initial
      return [owner[slot], next => { owner[slot] = typeof next === 'function' ? next(owner[slot]) : next }]
    },
    useEffect: fn => { effects.push(fn) },
    useRef: value => ({ current: value }),
    useMemo: fn => fn(),
    reset() { index = 0; effects.length = 0 },
  }
  const module = captured.factory(() => hooks)
  const components = new Map()

  // Remote namespaces are mounted as separate Cordis services named
  // `remote.<namespace>`; the legacy `remote.<ns>` property is also kept here so
  // both resolution paths stay covered.
  const fileReferencesService = { list: async (sessionId, query) => {
    const needle = String(query ?? '')
    if (needle.startsWith('docs/')) {
      return { ok: true, value: [{ kind: 'file', path: 'docs/guide.md' }] }
    }
    return { ok: true, value: [
      { kind: 'file', path: needle === '' ? 'src/main.js' : `src/${needle}.js` },
      { kind: 'directory', path: 'docs' },
    ] }
  } }
  const skillsService = { list: async () => ({ ok: true, value: { skills: [
    { name: 'dsh-doc', description: 'DeepSeek Harness docs' },
    { name: 'office', description: 'Office files' },
  ] } }) }
  const commandCalls = []
  const commandExecutions = []
  const commandsService = {
    list: async () => commandDescriptors,
    execute: async (sessionId, line) => {
      commandExecutions.push({ sessionId, line })
      // Unknown commands resolve to undefined, like the Host executor.
      return /^\/(compact|export|feedback|goal|permission|plan)(\s|$)/.test(line) ? { result: { kind: 'success' } } : undefined
    },
  }
  const mentionNow = Date.now()
  const commandDescriptors = [
    { name: 'compact', description: 'Compact older conversation history', definitionId: '@deepseek-ai/dsh-command-compact' },
    { name: 'export', description: 'Download this Session log as a ZIP archive', definitionId: '@deepseek-ai/dsh-session-log-export' },
    { name: 'feedback', description: 'Record feedback about this session', definitionId: '@deepseek-ai/dsh-command-feedback', input: { hint: '<text>' } },
    { name: 'goal', description: 'Set or view the goal for a long-running task', definitionId: '@deepseek-ai/dsh-command-goal', input: { hint: '[<objective>|clear|edit <objective>|pause|resume]', attachments: true } },
    { name: 'permission', description: 'Switch the permission preset', definitionId: '@deepseek-ai/dsh-permission-presets', input: { hint: '<preset>' } },
    { name: 'plan', description: 'Enter or leave plan mode', definitionId: '@deepseek-ai/dsh-plan-mode', input: { hint: '[off|message]', attachments: true } },
  ]
  const sessionSummaries = {
    's-other': { updatedAt: mentionNow - 5 * 60 * 1000, cwd: '/w' },
    's-arch': { updatedAt: mentionNow - 2 * 60 * 60 * 1000 },
    's-cold-arch': { updatedAt: mentionNow - 3 * 86400000 },
    's-child': { origin: 'subagent', parentSessionId: 's-idle', updatedAt: mentionNow - 30 * 1000 },
    's-far': { updatedAt: mentionNow - 2 * 60 * 60 * 1000 },
  }
  const sessionReferenceService = { candidates: async () => ({ ok: true, value: [
    { sessionId: 's-other', label: 'Other run', displayTitle: 'Other run', mention: '@[Other run](dsh-session:InNlc3Npb24tb3RoZXIi)', cwd: '/w', sameWorkspace: true, createdAt: mentionNow - 9 * 60 * 1000 },
    { sessionId: 's-arch', label: 'Archived run', displayTitle: 'Archived run', mention: '@[Archived run](dsh-session:InNlc3Npb24tYXJjaA)', cwd: '/w', sameWorkspace: true, createdAt: mentionNow - 9 * 60 * 1000 },
    { sessionId: 's-cold-arch', label: 'Cold archived', displayTitle: 'Cold archived', mention: '@[Cold archived](dsh-session:InNlc3Npb24tY29sZA)', cwd: '/w', sameWorkspace: true, createdAt: mentionNow - 9 * 60 * 1000 },
    { sessionId: 's-child', label: 'Child run', displayTitle: 'Child run', mention: '@[Child run](dsh-session:InNlc3Npb24tY2hpbGQ)', cwd: '/w', sameWorkspace: true, createdAt: mentionNow - 30 * 1000 },
    { sessionId: 's-far', label: 'Far run', displayTitle: 'Far run', mention: '@[Far run](dsh-session:InNlc3Npb24tZmFy)', cwd: '/tmp/other', sameWorkspace: false, createdAt: mentionNow - 2 * 60 * 60 * 1000 },
  ] }) }
  const harnessLocale = makeLocaleFace('en')
  const selected = []
  const opened = []
  const startedSessions = []
  const card = { kind: 'approval', callId: 'call-1', aborted: 0, abort() { this.aborted += 1 } }
  const status = new Map([['s-wait', { running: true, pendingInteraction: card }]])
  const ctx = {
    slots: {
      inject(name, callback) {
        const result = callback()
        if (result !== null && typeof result === 'object' && typeof result.next === 'function') result.next()
      },
      register(options, component) { components.set(options?.name, component) },
    },
    get(name) {
      if (name === 'layout') return { selectPanel: id => selected.push(id) }
      if (name === 'uiWorkspace') return { openSession: id => opened.push(id), startSession: workspaceId => { startedSessions.push(workspaceId); opened.push('new') } }
      if (name === 'uiSession') return { sessionStatus: { getSnapshot: () => status, subscribe: () => () => {} } }
      if (name === 'remote.fileReferences') return fileReferencesService
      if (name === 'remote.skills') return skillsService
      if (name === 'remote.commands') return commandsService
      if (name === 'remote.sessionReferenceResolver') return sessionReferenceService
      if (name === 'remote') return {
        fileReferences: fileReferencesService,
        skills: skillsService,
        commands: commandsService,
        sessionReferenceResolver: sessionReferenceService,
      }
      if (name === 'sessions') return { list: { getSnapshot: () => ({ byId: sessionSummaries }), subscribe: () => () => {} } }
      if (name === 'workspaces') return { list: { getSnapshot: () => ({ archivedSessionIds: ['s-arch', 's-cold-arch'] }), subscribe: () => () => {} } }
      if (name === 'locale') return harnessLocale
      return undefined
    },
  }
  module.apply(ctx)
  const {
    laneOf, groupLanes, pendingOf, answerItem, panelStore, showPanel, resolveBootMainView,
    PANEL_TABS, PANEL_DRAWERS, LANES, STAGES, ASSIGNABLE_STAGES, STAGE_COLORS, archivedSessionIdsOf,
  } = module.__test

  const agent = (id, lane, extra = {}) => ({ id, status: { lane, title: id, ...extra } })
  const grouped = groupLanes([
    agent('z', 'IDLE'),
    agent('a', 'IDLE'),
    agent('r', 'RUN'),
    agent('w', 'APPROVE', { pending: [{ id: 'p', state: 'pending' }, { id: 'q', state: 'allowed' }] }),
    { id: 'odd', status: { lane: 'NOPE' } },
  ])
  check('K18', STAGES.join(',') === 'ORCHESTRATE,EXECUTE,TOOLS,VALIDATE,HUMAN'
    && ASSIGNABLE_STAGES.join(',') === 'ORCHESTRATE,EXECUTE,VALIDATE'
    && Object.keys(STAGE_COLORS).join(',') === STAGES.join(',')
    && new Set(Object.values(STAGE_COLORS)).size === STAGES.length
    && PANEL_TABS.join(',') === 'pipeline,overview,executions,console'
    && PANEL_DRAWERS.join(',') === 'overview,executions,console'
    && laneOf(agent('a', 'RUN')) === 'RUN' && laneOf({}) === 'IDLE' && laneOf({ status: { lane: 'NOPE' } }) === 'IDLE',
    `stages=${STAGES.join(',')} drawers=${PANEL_DRAWERS.join(',')}`)
  check('K18b', grouped.IDLE.map(item => item.id).join(',') === 'a,odd,z' && grouped.RUN.length === 1 && grouped.APPROVE.length === 1
    && pendingOf(grouped.APPROVE[0]).length === 1 && pendingOf(grouped.RUN[0]).length === 0
    && answerItem({ id: 'q1' }, ['A'], '  ').custom === undefined && answerItem({ id: 'q1' }, [], 'x').custom === 'x',
    'legacy lane helpers still group and sort by title (compatibility export)')

  const GlobalPanel = components.get('main')
  const walk = (node, visit, seen = new Set()) => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (seen.has(node)) return
    seen.add(node)
    if (Array.isArray(node)) { for (const child of node) walk(child, visit, seen); return }
    visit(node)
    if (node.children !== undefined) walk(node.children, visit, seen)
  }
  const findAll = (tree, predicate) => {
    const found = []
    walk(tree, node => { if (node !== null && typeof node === 'object' && !Array.isArray(node) && predicate(node)) found.push(node) })
    return found
  }
  const textOf = node => {
    if (node === null || node === undefined) return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    return (node.children ?? []).map(textOf).join('')
  }
  const button = (tree, label) => findAll(tree, node => node.type === 'button' && textOf(node) === label)[0]
  const cardOf = (tree, sessionId) => findAll(tree, node => node.props?.['data-pm-session'] === sessionId)[0]
  // Pipeline selectors: the five stage columns carry data-pm-stage-count; a
  // card carries data-pm-lane-card whose value is its stage name.
  const stageColumns = tree => findAll(tree, node => node.props?.['data-pm-stage-count'] !== undefined)
  const stageNamesOf = tree => stageColumns(tree).map(node => node.props['data-pm-stage'])
  const stageColumn = (tree, stage) => stageColumns(tree).find(node => node.props['data-pm-stage'] === stage)
  const pendingApprovalIds = tree => findAll(tree, node => node.props?.['data-pm-approval'] !== undefined)
    .map(node => node.props['data-pm-approval'])
  const approvalOf = (tree, id) => findAll(tree, node => node.props?.['data-pm-approval'] === id)[0]
  const humanWrappers = tree => findAll(tree, node => node.props?.['data-pm-human-pending'] !== undefined)
    .map(node => node.props['data-pm-human-pending'])

  // Each component owns its hook slots; the panel's mount effect (the shared
  // drawer subscription) runs once, the tools tab's polling effect never does.
  // The panel mounts polling effects and feedback timers; the test drives
  // renders by hand, so timers are stubbed and disposed instead of kept alive.
  const realSetInterval = globalThis.setInterval
  const realSetTimeout = globalThis.setTimeout
  const realClearInterval = globalThis.clearInterval
  const realClearTimeout = globalThis.clearTimeout
  const createdIntervals = []
  globalThis.setInterval = (fn, ms) => { createdIntervals.push(fn); return createdIntervals.length }
  globalThis.clearInterval = () => {}
  const pendingTimeouts = new Map()
  let timeoutSeq = 0
  globalThis.setTimeout = fn => { timeoutSeq += 1; pendingTimeouts.set(timeoutSeq, fn); return timeoutSeq }
  globalThis.clearTimeout = id => { pendingTimeouts.delete(id) }
  const runPendingTimeouts = () => {
    const callbacks = [...pendingTimeouts.values()]
    pendingTimeouts.clear()
    for (const callback of callbacks) callback()
  }
  const drainTimers = () => { for (let round = 0; round < 8; round += 1) { if (pendingTimeouts.size === 0) return; runPendingTimeouts() } }
  let mounted = false
  const renderPanel = () => {
    current = states.panel
    hooks.reset()
    const tree = GlobalPanel({})
    if (!mounted) { mounted = true; for (const effect of effects.splice(0)) effect() }
    return tree
  }
  const toolsElement = tree => findAll(tree, node => typeof node.type === 'function' && node.type.name === 'ToolsTab')[0]
  const boardElementOf = tree => findAll(tree, node => typeof node.type === 'function' && node.type.name === 'BoardTab')[0]
  const renderTools = () => {
    const element = toolsElement(renderPanel())
    if (element === undefined) return undefined
    current = states.tools
    hooks.reset()
    return element.type(element.props ?? {})
  }
  // Card click now opens the transcript drawer only. Tests that need the
  // bottom dock must focus explicitly through the inspector's open action.
  const focusDock = async (sessionId) => {
    cardOf(renderTools(), sessionId).props.onClick({ target: {} })
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-inspector-open'] === sessionId)[0]?.props.onClick()
    await flush()
  }

  panelStore.set('overview')
  const overview = renderPanel()
  const tabButtons = findAll(overview, node => node.props?.['data-pm-tab-button'] !== undefined)
  check('K19', overview.props['data-pm-panel'] === 'global' && overview.props['data-pm-tab'] === 'overview'
    && overview.props['data-pm-main'] === 'board'
    && tabButtons.length === 0
    && findAll(overview, node => node.props?.['data-pm-drawer'] === 'overview').length === 1
    && boardElementOf(overview) !== undefined
    && findAll(overview, node => node.props?.['data-pm-viewbar'] !== undefined).length === 0,
    `tab=${overview.props['data-pm-tab']} main=${overview.props['data-pm-main']} tabButtons=${tabButtons.length}`)
  check('K19b', showPanel(ctx, 'tools') === true && selected.at(-1) === 'ontos' && panelStore.get() === 'pipeline',
    'the dock shortcut opens the pipeline (the old tools tab is aliased)')
  check('K19d', resolveBootMainView({ mainView: 'board' }, 'pipeline') === 'pipeline'
    && resolveBootMainView({ mainView: 'pipeline' }, null) === 'pipeline'
    && resolveBootMainView({}, undefined) === 'board'
    && resolveBootMainView({ mainView: 'pipeline' }, 'board') === 'board',
    'a pending view request wins over the stored main-view preference')
  check('K19e', showPanel(ctx, 'pipeline', 's-demo') === true && selected.at(-1) === 'ontos'
    && panelStore.takeSession() === 's-demo',
    'the panel jump carries the conversation it was clicked from')
  const switched = renderPanel()
  check('K19c', switched.props['data-pm-tab'] === 'pipeline' && toolsElement(switched) !== undefined
    && findAll(switched, node => node.props?.['data-pm-drawer'] !== undefined).length === 0,
    'the panel follows the shared drawer state; the pipeline is the only main view')

  const items = [
    { id: 's-idle', status: { lane: 'IDLE', title: 'Idle session', agentPreset: 'standard', model: 'p/m', modelInfo: { provider: 'p', model: 'm' }, queue: { nextTurn: 0, nextStep: 0 } } },
    { id: 's-run', status: { lane: 'RUN', title: 'Running session', agentPreset: 'standard', model: 'p/m', modelInfo: { provider: 'p', model: 'm', reasoningEffort: 'high' }, queue: { nextTurn: 1, nextStep: 2 } } },
    { id: 's-sub', status: { lane: 'IDLE', title: 'Child', origin: 'subagent', queue: {} } },
    { id: 's-arch', status: { lane: 'IDLE', title: 'Archived run', archived: true, queue: {} } },
    {
      id: 's-wait2',
      status: {
        lane: 'APPROVE', title: 'Waiting session 2', queue: {},
        pending: [
          { id: 'apr-4', kind: 'tool', state: 'pending', toolName: 'plugin_manager', reason: 'install bundle' },
          { id: 'apr-5', kind: 'tool', state: 'pending', toolName: 'bash', reason: 'needs escalation', callId: 'call-1' },
        ],
      },
    },
    {
      id: 's-wait',
      status: {
        lane: 'APPROVE', title: 'Waiting session', queue: {},
        pending: [
          { id: 'apr-1', kind: 'tool', state: 'pending', toolName: 'bash', reason: 'needs escalation', callId: 'call-1' },
          { id: 'apr-2', kind: 'question', state: 'pending', callId: 'call-2', questions: [{ id: 'q1', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] },
          { id: 'apr-3', kind: 'question', state: 'pending', callId: 'call-3', questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'X' }, { label: 'Y' }], multiSelect: true }, { id: 'q2', question: 'Note', options: [] }] },
        ],
      },
    },
  ]
  const timelineNow = Date.now()
  const timelineEvents = [
    { name: 'agent/status', at: timelineNow - 200, facts: { sessionId: 's-run', status: 'running' } },
    { name: 'tools/execute', at: timelineNow - 80, phase: 'start', startedAt: timelineNow - 80, facts: { sessionId: 's-run', toolName: 'bash', callId: 'call-1' } },
    { name: 'tools/execute', at: timelineNow - 38, phase: 'end', startedAt: timelineNow - 80, durationMs: 42, ok: true, facts: { sessionId: 's-run', toolName: 'bash', callId: 'call-1' } },
    { name: 'agent/status', at: timelineNow - 195, facts: { sessionId: 's-other', status: 'idle' } },
    { name: 'tools/execute', at: timelineNow - 20, phase: 'start', startedAt: timelineNow - 20, facts: { sessionId: 's-run', toolName: 'read', callId: 'call-2' } },
  ]
  // Pending decisions now come from the `dsh/approval` list (the HUMAN stage),
  // so the seed mirrors the host object shapes the loader consumes.
  const askedAt = new Date(timelineNow - 2 * 60 * 1000).toISOString()
  const approvalStatuses = [
    { id: 'apr-1', kind: 'tool', state: 'pending', session: 's-wait', toolName: 'bash', reason: 'needs escalation', callId: 'call-1', askedAt },
    { id: 'apr-2', kind: 'question', state: 'pending', session: 's-wait', callId: 'call-2', askedAt, questions: [{ id: 'q1', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] },
    { id: 'apr-3', kind: 'question', state: 'pending', session: 's-wait', callId: 'call-3', askedAt, questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'X' }, { label: 'Y' }], multiSelect: true }, { id: 'q2', question: 'Note', options: [] }] },
  ]
  // One explicit pipeline for exact stage/order assertions: the root session
  // sits in ORCHESTRATE, two executors in EXECUTE, s-wait/s-wait2 stay
  // unassigned so the assign picker has candidates.
  const stageSeeds = () => ({
    ORCHESTRATE: { state: 'running', sessions: [{ sessionId: 's-idle', title: 'Idle session', state: 'running', origin: 'root' }] },
    EXECUTE: {
      state: 'waiting',
      sessions: [
        { sessionId: 's-run', title: 'Running session', state: 'running', origin: 'root' },
        { sessionId: 's-sub', title: 'Child', state: 'idle', origin: 'root' },
      ],
    },
    TOOLS: {
      state: 'running',
      active: [{ sessionId: 's-run', toolName: 'bash', phase: 'start', at: timelineNow - 8000 }],
      servers: [{ id: 'mcp-fs', label: 'Filesystem', state: 'ready' }],
    },
    VALIDATE: { state: 'idle', sessions: [] },
    HUMAN: { state: 'idle', pending: [], artifacts: [] },
  })
  const pipelineOf = (overrides = {}) => ({
    rootSessionId: 's-idle',
    title: 'Idle session',
    goal: 'Ship the pipeline',
    budget: { maxTurns: 12, maxTokens: 0, turnsUsed: 3, tokensUsed: 0 },
    terminated: false,
    terminatedReason: null,
    createdAt: timelineNow - 1000,
    updatedAt: timelineNow - 500,
    ...overrides,
    stages: { ...stageSeeds(), ...(overrides.stages ?? {}) },
  })
  const laneState = (extra = {}) => ({
    value: {
      items, total: items.length, events: timelineEvents,
      approvals: [], pipelines: [pipelineOf()], pipes: [], artifacts: [],
      ...extra,
    },
    failed: false,
  })
  states.tools[0] = laneState({ approvals: approvalStatuses })
  const tools = renderTools()
  const columns = stageColumns(tools)
  const cards = findAll(tools, node => node.props?.['data-pm-lane-card'] !== undefined)
    .map(node => `${node.props['data-pm-session']}:${node.props['data-pm-lane-card']}`)
  const cardInputs = findAll(tools, node => node.props?.['data-pm-lane-input'] !== undefined)
  const oldLaneColumns = findAll(tools, node => node.props?.['data-pm-lane'] !== undefined)
  const approvals = pendingApprovalIds(tools)
  check('K20', stageNamesOf(tools).join(',') === 'ORCHESTRATE,EXECUTE,TOOLS,VALIDATE,HUMAN'
    && columns.map(node => node.props['data-pm-stage-count']).join(',') === '1,2,2,0,0'
    && columns.map(node => node.props['data-pm-stage-state']).join(',') === 'running,waiting,running,idle,idle'
    && cards.join(',') === 's-idle:ORCHESTRATE,s-run:EXECUTE,s-sub:EXECUTE'
    && findAll(tools, node => node.props?.['data-pm-stage-card'] !== undefined).length === 3
    && cardInputs.length === 0 && oldLaneColumns.length === 0,
    `${stageNamesOf(tools).join(',')} | ${cards.join(',')} | inputs=${cardInputs.length}`)
  const humanWrapped = humanWrappers(tools)
  check('K20b', [...approvals].sort().join(',') === 'apr-1,apr-2,apr-3'
    && [...humanWrapped].sort().join(',') === 'apr-1,apr-2,apr-3'
    && findAll(tools, node => node.props?.['data-pm-lane-card'] !== undefined
      && findAll(node, child => child.props?.['data-pm-approval'] !== undefined).length > 0).length === 0
    && /waiting 2min/.test(textOf(approvalOf(tools, 'apr-1'))),
    `approvals=${approvals.join(',')} human=${humanWrapped.join(',')}`)

  const previousFetch = globalThis.fetch
  const calls = []
  // The conversation timeline polls `list kind=dsh/event`; serve a small ring
  // (including one event for a DIFFERENT session, which must be filtered out).
  const recordingFetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, body })
    if (body.verb === 'invoke' && body.args?.action === 'commands') {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          value: {
            ok: true, code: 'OK',
            data: {
              sessionId: body.args.uri.split('/').pop(),
              live: true,
              descriptors: commandDescriptors,
            },
          },
        }),
      }
    }
    if (body.verb === 'invoke' && body.args?.action === 'execute_command') {
      commandCalls.push({ sessionId: body.args.uri.split('/').pop(), line: body.args.args.line })
      return {
        ok: true,
        json: async () => ({
          ok: true,
          value: {
            ok: true, code: 'OK',
            data: {
              sessionId: body.args.uri.split('/').pop(),
              commandId: 'cmd-1',
              result: { kind: 'success' },
            },
          },
        }),
      }
    }
    if (body.verb === 'list' && body.args?.kind === 'dsh/model') {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          value: {
            ok: true, code: 'OK',
            data: { items: [
              { uri: 'pm://dsh/model/p::m', kind: 'dsh/model', id: 'p::m', status: { provider: 'p', providerName: 'P', model: 'm', name: 'M', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } } },
              { uri: 'pm://dsh/model/q::n', kind: 'dsh/model', id: 'q::n', status: { provider: 'q', providerName: 'Q', model: 'n', name: 'N' } },
            ] },
          },
        }),
      }
    }
    if (body.verb === 'list' && body.args?.kind === 'dsh/event') {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          value: {
            ok: true, code: 'OK',
            data: { items: timelineEvents.map((status, index) => ({ uri: `pm://dsh/event/e-00000${index}`, kind: 'dsh/event', id: `e-00000${index}`, status })) },
          },
        }),
      }
    }
    return { ok: true, json: async () => ({ ok: true, value: { ok: true, code: 'OK', data: {} } }) }
  }
  globalThis.fetch = recordingFetch
  const bodyOf = () => calls.at(-1).body
  // Feedback timers are stubbed, so async send/invoke chains are flushed by
  // draining the microtask queue instead of waiting on a timer.
  const flush = async (ticks = 24) => { for (let i = 0; i < ticks; i += 1) await Promise.resolve() }
  const pipeNoticeOf = tree => findAll(tree, node => node.props?.["data-pm-pipe-notice"] !== undefined)[0]
  const openPipeDrawerShared = async () => {
    pipeNoticeOf(renderTools()).props.onClick()
    await flush()
    return findAll(renderTools(), node => node.props?.["data-pm-inspector"] !== undefined)[0]
  }
  const closePipeDrawerShared = async () => {
    findAll(renderTools(), node => node.props?.["data-pm-inspector-close"] !== undefined)[0].props.onClick()
    await flush()
  }

  // Pending decisions now render only in the HUMAN stage: locate the block
  // anywhere in the tools tree (there is no card queue any more).
  await button(approvalOf(tools, 'apr-1'), 'Approve').props.onClick()
  check('K21', bodyOf().verb === 'invoke' && bodyOf().args.uri === 'pm://dsh/approval/apr-1' && bodyOf().args.action === 'approve'
    && calls.at(-1).url === '/pm-rpc/pm/verb' && card.aborted === 1,
    `${JSON.stringify(bodyOf())} card.aborted=${card.aborted}`)
  await button(approvalOf(tools, 'apr-1'), 'Reject').props.onClick()
  check('K21b', bodyOf().args.uri === 'pm://dsh/approval/apr-1' && bodyOf().args.action === 'reject', 'reject targets the same request')
  const afterDecide = pendingApprovalIds(renderTools())
  check('K21c', afterDecide.includes('apr-1') === false && afterDecide.includes('apr-2') === true,
    `pending blocks after deciding apr-1: ${afterDecide.join(',')}`)
  await button(approvalOf(tools, 'apr-2'), 'A').props.onClick()
  check('K22', bodyOf().args.uri === 'pm://dsh/approval/apr-2' && bodyOf().args.action === 'answer'
    && JSON.stringify(bodyOf().args.args.answers) === JSON.stringify([{ id: 'q1', selected: ['A'] }]),
    JSON.stringify(bodyOf().args.args))

  // A batch (multi-select, or several questions) is collected, then submitted whole.
  const batch = approvalOf(tools, 'apr-3')
  const submit = button(batch, 'Submit')
  check('K23', submit !== undefined && submit.props.disabled === true, 'an untouched batch cannot be submitted')
  button(batch, 'X').props.onClick()
  const afterPick = approvalOf(renderTools(), 'apr-3')
  const submitAfter = button(afterPick, 'Submit')
  check('K23b', submitAfter.props.disabled === false, 'a picked option enables the batch submit')
  await submitAfter.props.onClick()
  check('K23c', bodyOf().args.uri === 'pm://dsh/approval/apr-3'
    && JSON.stringify(bodyOf().args.args.answers) === JSON.stringify([{ id: 'q1', selected: ['X'] }, { id: 'q2', selected: [] }]),
    JSON.stringify(bodyOf().args.args))

  // ── five-stage pipeline: header, stage grid, pipe, stage actions ─────────
  {
    const tree = renderTools()
    const header = findAll(tree, node => node.props?.['data-pm-pipeline'] !== undefined)[0]
    const budgetNode = findAll(header ?? {}, node => node.props?.['data-pm-pipeline-budget'] !== undefined)[0]
    check('K60', header !== undefined && header.props['data-pm-pipeline'] === 's-idle'
      && header.props['data-pm-pipeline-goal'] === 'Ship the pipeline'
      && header.props['data-pm-pipeline-terminated'] === 'false'
      && budgetNode?.props['data-pm-pipeline-budget'] === '3/12'
      && /3\/12 turns/.test(String(budgetNode?.props.title))
      && /Ship the pipeline/.test(textOf(header)),
      `goal=${header?.props['data-pm-pipeline-goal']} budget=${budgetNode?.props['data-pm-pipeline-budget']} title=${JSON.stringify(budgetNode?.props.title)}`)

    // Budget exceed policy: `terminate` is appended to the header budget text,
    // while `block` (or an absent policy) keeps the previous wording.
    states.tools[0] = laneState({ pipelines: [pipelineOf({
      budget: { maxTurns: 5, maxTokens: 0, turnsUsed: 1, onExceeded: 'terminate' },
    })] })
    drainTimers()
    await flush()
    const policyHeader = findAll(renderTools(), node => node.props?.['data-pm-pipeline'] !== undefined)[0]
    const policyBudget = findAll(policyHeader ?? {}, node => node.props?.['data-pm-pipeline-budget'] !== undefined)[0]
    const terminateBudgetText = String(policyBudget?.props.title)
    states.tools[0] = laneState({ pipelines: [pipelineOf({
      budget: { maxTurns: 5, maxTokens: 0, turnsUsed: 1, onExceeded: 'block' },
    })] })
    drainTimers()
    await flush()
    const blockHeader = findAll(renderTools(), node => node.props?.['data-pm-pipeline'] !== undefined)[0]
    const blockBudget = findAll(blockHeader ?? {}, node => node.props?.['data-pm-pipeline-budget'] !== undefined)[0]
    const blockBudgetText = String(blockBudget?.props.title)
    check('K110', policyBudget?.props['data-pm-pipeline-budget'] === '1/5'
      && /1\/5 turns · terminate on excess/.test(terminateBudgetText)
      && /1\/5 turns/.test(blockBudgetText)
      && /terminate on excess/.test(blockBudgetText) === false,
      `terminate=${JSON.stringify(terminateBudgetText.match(/Budget · [^]{0,40}/)?.[0])} block=${JSON.stringify(blockBudgetText.match(/Budget · [^]{0,30}/)?.[0])}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Pipeline health badge: state text + themed colour, reasons as its title.
    const healthHeader = () => findAll(renderTools(), node => node.props?.['data-pm-pipeline'] !== undefined)[0]
    const healthBadge = () => findAll(renderTools(),
      node => node.props?.['data-pm-pipeline-health'] !== undefined)[0]
    states.tools[0] = laneState({ pipelines: [pipelineOf({ health: { state: 'ok', reasons: [] } })] })
    drainTimers()
    await flush()
    const okHealth = healthBadge()
    check('K119', okHealth !== undefined && okHealth.props['data-pm-pipeline-health'] === 'ok'
      && textOf(okHealth) === 'Health: ok'
      && okHealth.props.title === ''
      && String(okHealth.props.style?.color).includes('state-success-primary')
      && findAll(healthHeader() ?? {}, node => node.props?.['data-pm-pipeline-health'] !== undefined).length === 1,
      `ok=${JSON.stringify(textOf(okHealth ?? {}))} color=${okHealth?.props.style?.color}`)
    states.tools[0] = laneState({ pipelines: [pipelineOf({
      health: { state: 'blocked', reasons: ['2 pending decision(s)', 'budget exhausted'] },
    })] })
    drainTimers()
    await flush()
    const blockedHealth = healthBadge()
    check('K120', blockedHealth !== undefined && blockedHealth.props['data-pm-pipeline-health'] === 'blocked'
      && textOf(blockedHealth) === 'Health: blocked'
      && blockedHealth.props.title === '2 pending decision(s) · budget exhausted'
      && String(blockedHealth.props.style?.color).includes('state-warn-primary')
      && findAll(healthHeader() ?? {}, node => node.props?.['data-pm-pipeline-health'] !== undefined).length === 1,
      `blocked=${JSON.stringify(textOf(blockedHealth ?? {}))} title=${JSON.stringify(blockedHealth?.props.title)}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const absentHealth = findAll(renderTools(), node => node.props?.['data-pm-pipeline-health'] !== undefined)
    states.tools[0] = laneState({ pipelines: [pipelineOf({ health: { reasons: ['reason without state'] } })] })
    drainTimers()
    await flush()
    check('K121', absentHealth.length === 0
      && findAll(renderTools(), node => node.props?.['data-pm-pipeline-health'] !== undefined).length === 0,
      `absent=${absentHealth.length} stateLess=${findAll(renderTools(), node => node.props?.['data-pm-pipeline-health'] !== undefined).length}`)
    // A state without a local translation falls back to the raw state name,
    // never to an i18n key.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ health: { state: 'degraded', reasons: ['custom'] } })] })
    drainTimers()
    await flush()
    const unknownHealth = findAll(renderTools(), node => node.props?.['data-pm-pipeline-health'] === 'degraded')[0]
    check('K122', unknownHealth !== undefined && /Health: degraded$/.test(textOf(unknownHealth))
      && !/pipeline\.health\./.test(textOf(unknownHealth)),
      JSON.stringify(textOf(unknownHealth ?? {})))
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Compact nav panel: live pipelines first, archived after, active selected.
    const headerRoot = () => findAll(renderTools(), node => node.props?.['data-pm-pipeline'] !== undefined)[0]
    const navToggle = () => findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0]
    const navPanel = () => findAll(renderTools(), node => node.props?.['data-pm-nav-panel'] !== undefined)[0]
    const navPipelines = () => findAll(renderTools(), node => node.props?.['data-pm-nav-pipeline'] !== undefined)
    const toggleNav = async () => {
      navToggle().props.onClick({ stopPropagation() {} })
      await flush()
      return navPanel()
    }
    const liveRun = pipelineOf({ rootSessionId: 's-run', title: 'Runner' })
    const liveIdle = pipelineOf({ rootSessionId: 's-idle', title: 'Idle' })
    const deadWait = pipelineOf({ rootSessionId: 's-wait', title: 'Old run', terminated: true, terminatedReason: 'budget' })
    states.tools[0] = laneState({ pipelines: [liveRun, liveIdle, deadWait] })
    drainTimers()
    await flush()
    const openPanel = await toggleNav()
    check('K138', openPanel !== undefined && openPanel.props['data-pm-nav-panel'] === 'open'
      && navPipelines().map(node => node.props['data-pm-nav-pipeline']).join(',') === 's-run,s-idle,s-wait'
      && navPipelines().map(node => node.props['aria-selected']).join(',') === 'true,false,false'
      && navPipelines().map(node => node.props['data-pm-session-capsule']).join(',') === 's-run,s-idle,s-wait'
      && headerRoot()?.props['data-pm-pipeline'] === 's-run',
      `panel=${openPanel?.props['data-pm-nav-panel']} pipelines=${navPipelines().map(node => node.props['data-pm-nav-pipeline']).join(',')}`)
    navToggle().props.onClick({ stopPropagation() {} })
    await flush()
    states.tools[0] = laneState({ pipelines: [liveRun, liveIdle] })
    drainTimers()
    await flush()
    await toggleNav()
    check('K139', navPipelines().map(node => node.props['data-pm-nav-pipeline']).join(',') === 's-run,s-idle'
      && findAll(navPanel() ?? {}, node => node.props?.['data-pm-nav-pipeline'] === 's-wait').length === 0,
      `pipelines=${navPipelines().map(node => node.props['data-pm-nav-pipeline']).join(',')}`)
    navToggle().props.onClick({ stopPropagation() {} })
    await flush()
    await toggleNav()
    navPipelines()[1].props.onClick()
    await flush()
    check('K140', navPanel() === undefined
      && headerRoot()?.props['data-pm-pipeline'] === 's-idle'
      && headerRoot()?.props['data-pm-pipeline-terminated'] === 'false',
      `panel=${navPanel() !== undefined} header=${headerRoot()?.props['data-pm-pipeline']}`)
    // A terminated pipeline first in the list is never the default while a live
    // one exists; an all-terminated list falls back to the first overall.
    states.tools[0] = laneState({ pipelines: [deadWait, liveRun] })
    drainTimers()
    await flush()
    const avoidedTerminated = headerRoot()?.props['data-pm-pipeline'] === 's-run'
      && headerRoot()?.props['data-pm-pipeline-terminated'] === 'false'
    states.tools[0] = laneState({ pipelines: [
      pipelineOf({ rootSessionId: 's-wait', title: 'Dead A', terminated: true }),
      pipelineOf({ rootSessionId: 's-run', title: 'Dead B', terminated: true }),
    ] })
    drainTimers()
    await flush()
    check('K141', avoidedTerminated
      && headerRoot()?.props['data-pm-pipeline'] === 's-wait'
      && headerRoot()?.props['data-pm-pipeline-terminated'] === 'true',
      `avoided=${avoidedTerminated} allDead=${headerRoot()?.props['data-pm-pipeline']}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Five columns in fixed order with translated labels and seeded counts.
    const columns = stageColumns(tree)
    const labelOf = column => textOf(findAll(column, node => node.type === 'span'
      && node.props?.style?.fontSize === 12 && node.props?.style?.fontWeight === 700)[0] ?? {})
    check('K61', stageNamesOf(tree).join(',') === STAGES.join(',')
      && columns.map(column => labelOf(column)).join(',') === 'Orchestrate,Execute,Tools,Validate,Human'
      && columns.map(column => column.props['data-pm-stage-count']).join(',') === '1,2,2,0,0'
      && columns.map(column => column.props['data-pm-stage-state']).join(',') === 'running,waiting,running,idle,idle',
      `${columns.map(labelOf).join(',')} | counts=${columns.map(column => column.props['data-pm-stage-count']).join(',')}`)

    // A terminated pipeline is reported and every stage action is refused.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ terminated: true, terminatedReason: 'budget' })] })
    drainTimers()
    await flush()
    const stopped = renderTools()
    const stoppedHeader = findAll(stopped, node => node.props?.['data-pm-pipeline'] !== undefined)[0]
    const terminatedBadge = findAll(stopped, node => node.props?.['data-pm-pipeline-terminated-badge'] !== undefined)[0]
    const stoppedAdvance = findAll(stopped, node => node.props?.['data-pm-stage-advance'] !== undefined)
    check('K62', stoppedHeader?.props['data-pm-pipeline-terminated'] === 'true'
      && terminatedBadge !== undefined && terminatedBadge.props['data-pm-pipeline-terminated-badge'] === '1'
      && /terminated/.test(textOf(terminatedBadge))
      && stoppedAdvance.length === ASSIGNABLE_STAGES.length
      && stoppedAdvance.every(node => node.props.disabled === true)
      && findAll(stopped, node => node.props?.['data-pm-stage-member-menu'] !== undefined).every(node => node.props.disabled === true)
      && findAll(stopped, node => node.props?.['data-pm-stage-assign'] !== undefined).length === 0,
      `terminated=${stoppedHeader?.props['data-pm-pipeline-terminated']} badge=${textOf(terminatedBadge ?? {})}`)

    // Pipe notice: compact counts in the topbar; the ring opens in a drawer.
    const noticeOf = tree => findAll(tree, node => node.props?.['data-pm-pipe-notice'] !== undefined)[0]
    const openPipeDrawer = async () => {
      noticeOf(renderTools()).props.onClick()
      await flush()
      return findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
    }
    const closePipeDrawer = async () => {
      findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
      await flush()
    }
    states.tools[0] = laneState({
      pipes: [{
        rootSessionId: 's-idle', count: 2, undelivered: 1,
        messages: [
          { seq: 1, from: 'EXECUTE', to: 'ORCHESTRATE', kind: 'info', text: 'module A done', at: timelineNow - 1000, delivered: true },
          { seq: 2, from: 'TOOLS', to: 'HUMAN', kind: 'info', text: 'needs commit', at: timelineNow - 500, delivered: false },
        ],
      }],
    })
    drainTimers()
    await flush()
    const piped = renderTools()
    const pipeNotice = noticeOf(piped)
    const mainPipeRows = findAll(piped, node => node.props?.['data-pm-pipe-message'] !== undefined)
    const pipeDrawer = await openPipeDrawer()
    const pipeRows = findAll(pipeDrawer ?? {}, node => node.props?.['data-pm-pipe-message'] !== undefined)
    check('K63', pipeNotice?.props['data-pm-pipe'] === 's-idle'
      && pipeNotice.props['data-pm-pipe-count'] === '2' && pipeNotice.props['data-pm-pipe-undelivered'] === '1'
      && /2/.test(textOf(pipeNotice)) && /1 undelivered/.test(textOf(pipeNotice))
      && mainPipeRows.length === 0
      && pipeDrawer?.props['data-pm-inspector'] === 'pipe'
      && pipeRows.map(row => `${row.props['data-pm-pipe-from']}->${row.props['data-pm-pipe-to']}`).join(',')
        === 'TOOLS->HUMAN,EXECUTE->ORCHESTRATE'
      && /needs commit/.test(textOf(pipeRows[0])) && /module A done/.test(textOf(pipeRows[1]))
      && / → /.test(textOf(pipeRows[1])),
      `count=${pipeNotice?.props['data-pm-pipe-count']} undelivered=${pipeNotice?.props['data-pm-pipe-undelivered']} rows=${pipeRows.length}`)
    const callsBeforeDeliver = calls.length
    findAll(pipeDrawer ?? {}, node => node.props?.['data-pm-pipe-deliver'] !== undefined)[0].props.onClick()
    await flush()
    const deliverCall = calls.slice(callsBeforeDeliver).find(call => call.body.args?.action === 'deliver')
    check('K64', deliverCall !== undefined
      && deliverCall.body.args.uri === 'pm://dsh/pipe/s-idle'
      && JSON.stringify(deliverCall.body.args.args) === '{}',
      JSON.stringify(deliverCall?.body.args))
    await closePipeDrawer()

    // Per-message pipe interactions live in the drawer: undelivered rows carry
    // their own Deliver button, delivered rows show ✓, row clicks focus the
    // target stage's first live session (empty-stage rows stay inert).
    states.tools[0] = laneState({
      pipes: [{
        rootSessionId: 's-idle', count: 3, undelivered: 2,
        messages: [
          { seq: 1, from: 'EXECUTE', to: 'ORCHESTRATE', kind: 'info', text: 'module A done', at: timelineNow - 1000, delivered: false },
          { seq: 2, from: 'ORCHESTRATE', to: 'EXECUTE', kind: 'info', text: 'handoff', at: timelineNow - 900, delivered: false },
          { seq: 3, from: 'EXECUTE', to: 'VALIDATE', kind: 'info', text: 'review queued', at: timelineNow - 800, delivered: true },
        ],
      }],
    })
    drainTimers()
    await flush()
    await openPipeDrawer()
    const pipeTree = renderTools()
    const rowOf = seq => findAll(renderTools(), node => node.props?.['data-pm-pipe-message'] === String(seq))[0]
    const rowDeliverButtons = findAll(pipeTree, node => node.props?.['data-pm-pipe-message-deliver'] !== undefined)
    check('K102', rowDeliverButtons.map(node => node.props['data-pm-pipe-message-deliver']).join(',') === '2,1'
      && findAll(rowOf(3) ?? {}, node => node.props?.['data-pm-pipe-message-deliver'] !== undefined).length === 0
      && /✓/.test(textOf(rowOf(3))),
      `row deliver buttons=${rowDeliverButtons.map(node => node.props['data-pm-pipe-message-deliver']).join(',')}`)
    const callsBeforeRowDeliver = calls.length
    await rowDeliverButtons[0].props.onClick()
    await flush()
    const rowDeliverCall = calls.slice(callsBeforeRowDeliver).find(call => call.body.args?.action === 'deliver')
    check('K103', rowDeliverCall !== undefined
      && rowDeliverCall.body.args.uri === 'pm://dsh/pipe/s-idle'
      && JSON.stringify(rowDeliverCall.body.args.args) === JSON.stringify({ seq: 2 }),
      JSON.stringify(rowDeliverCall?.body.args))
    // ORCHESTRATE → EXECUTE targets s-run, the first live EXECUTE session.
    const dockedRow = rowOf(2)
    dockedRow.props.onClick({ target: {} })
    await flush()
    check('K104', dockedRow?.props.role === 'button' && dockedRow?.props.tabIndex === 0
      && findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]?.props['data-pm-dock'] === 's-run',
      `dock=${findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]?.props['data-pm-dock']}`)
    // VALIDATE has no session: the row stays inert. A click on a row's own
    // Deliver button is guarded out and must not move the focus either.
    const callsBeforeGuard = calls.length
    rowOf(1).props.onClick({ target: { closest: () => ({ tagName: 'BUTTON' }) } })
    await flush()
    check('K105', rowOf(3)?.props.role === undefined && rowOf(3)?.props.tabIndex === undefined
      && calls.length === callsBeforeGuard
      && findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]?.props['data-pm-dock'] === 's-run',
      `inertRole=${rowOf(3)?.props.role} inertTab=${rowOf(3)?.props.tabIndex}`)
    await closePipeDrawer()
    findAll(renderTools(), node => node.props?.['data-pm-tools'] !== undefined)[0].props.onClick({ target: { closest: () => null } })
    await flush()
    // Stage pipe-flow counters: columns count the active pipe's messages in
    // and out; stages with 0/0 render no chips at all.
    states.tools[0] = laneState({
      pipes: [{
        rootSessionId: 's-idle', count: 3, undelivered: 3,
        messages: [
          { seq: 1, from: 'EXECUTE', to: 'ORCHESTRATE', kind: 'info', text: 'a', at: timelineNow - 1000, delivered: false },
          { seq: 2, from: 'EXECUTE', to: 'ORCHESTRATE', kind: 'info', text: 'b', at: timelineNow - 900, delivered: false },
          { seq: 3, from: 'TOOLS', to: 'EXECUTE', kind: 'info', text: 'c', at: timelineNow - 800, delivered: false },
        ],
      }],
    })
    drainTimers()
    await flush()
    const flowDrawer = await openPipeDrawer()
    const flowStats = findAll(flowDrawer ?? {}, node => node.props?.['data-pm-pipe-stats'] !== undefined)[0]
    const statOf = stage => findAll(flowStats ?? {}, node => node.props?.['data-pm-pipe-stat'] === stage)[0]
    check('K112', statOf('EXECUTE') !== undefined && /in 1/.test(textOf(statOf('EXECUTE'))) && /out 2/.test(textOf(statOf('EXECUTE')))
      && statOf('ORCHESTRATE') !== undefined && /in 2/.test(textOf(statOf('ORCHESTRATE')))
      && statOf('VALIDATE') === undefined && statOf('HUMAN') === undefined
      && findAll(renderTools(), node => node.props?.['data-pm-stage-in'] !== undefined).length === 0
      && findAll(renderTools(), node => node.props?.['data-pm-stage-out'] !== undefined).length === 0,
      `EXECUTE=${JSON.stringify(textOf(statOf('EXECUTE') ?? {}))} ORCHESTRATE=${JSON.stringify(textOf(statOf('ORCHESTRATE') ?? {}))}`)
    await closePipeDrawer()
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // ORCHESTRATE last-advance line: a seeded epoch timestamp renders the
    // "last advance <age>" line on that column only; pipelines without the
    // field stay quiet.
    const advancedAt = Date.now() - 2 * 60 * 1000
    states.tools[0] = laneState({ pipelines: [pipelineOf({ lastAdvancedAt: advancedAt })] })
    drainTimers()
    await flush()
    const advanceTree = renderTools()
    const advanceLine = findAll(advanceTree, node => node.props?.['data-pm-stage-last-advance'] !== undefined)
    const withoutAdvance = laneState()
    delete withoutAdvance.value.pipelines[0].lastAdvancedAt
    states.tools[0] = withoutAdvance
    drainTimers()
    await flush()
    check('K113', advanceLine.length === 1
      && advanceLine[0].props['data-pm-stage-last-advance'] === String(advancedAt)
      && /^last advance( \d+\w+)?$/.test(textOf(advanceLine[0]).trim())
      && findAll(stageColumn(advanceTree, 'ORCHESTRATE'), node => node.props?.['data-pm-stage-last-advance'] !== undefined).length === 1
      && ['EXECUTE', 'TOOLS', 'VALIDATE', 'HUMAN'].every(stage => findAll(stageColumn(advanceTree, stage) ?? {},
        node => node.props?.['data-pm-stage-last-advance'] !== undefined).length === 0)
      && findAll(renderTools(), node => node.props?.['data-pm-stage-last-advance'] !== undefined).length === 0,
      `attr=${advanceLine[0]?.props['data-pm-stage-last-advance']} text=${JSON.stringify(textOf(advanceLine[0] ?? {}))}`)
    check('K113a', /^last advance \d+\w+$/.test(textOf(advanceLine[0]).trim()),
      JSON.stringify(textOf(advanceLine[0] ?? {})))
    const explicitNull = laneState()
    explicitNull.value.pipelines[0].lastAdvancedAt = null
    states.tools[0] = explicitNull
    drainTimers()
    await flush()
    check('K113b', findAll(renderTools(), node => node.props?.['data-pm-stage-last-advance'] !== undefined).length === 0,
      'a null lastAdvancedAt renders no activity line')
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Pipe ring: the topbar notice stays a one-line summary; the drawer renders
    // the full ring (newest delivered first) without any main-view rows.
    const ringMessages = Array.from({ length: 7 }, (_, index) => ({
      seq: index + 1, from: 'EXECUTE', to: 'ORCHESTRATE', kind: 'info', text: `m${index + 1}`,
      at: timelineNow - (7 - index) * 1000, delivered: true,
    }))
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', count: 7, undelivered: 0, messages: ringMessages }] })
    drainTimers()
    await flush()
    const pipeSeqs = () => findAll(renderTools(), node => node.props?.['data-pm-pipe-message'] !== undefined)
      .map(node => node.props['data-pm-pipe-message'])
    check('K145', noticeOf(renderTools()).props['data-pm-pipe-count'] === '7'
      && pipeSeqs().length === 0
      && findAll(renderTools(), node => node.props?.['data-pm-pipe-expand'] !== undefined).length === 0,
      `mainRows=${pipeSeqs().length}`)
    const ringDrawer = await openPipeDrawer()
    const ringList = findAll(ringDrawer ?? {}, node => node.props?.['data-pm-pipe-list'] !== undefined)[0]
    check('K146', ringList?.props['data-pm-pipe-list'] === 'expanded'
      && pipeSeqs().join(',') === '7,6,5,4,3,2,1'
      && ringList.props.style?.maxHeight === 180 && ringList.props.style?.overflowY === 'auto'
      && findAll(ringDrawer ?? {}, node => node.props?.['data-pm-pipe-expand'] !== undefined).length === 0,
      `list=${ringList?.props['data-pm-pipe-list']} seqs=${pipeSeqs().join(',')}`)
    await closePipeDrawer()
    states.tools[0] = laneState({ pipes: [{
      rootSessionId: 's-idle', count: 5, undelivered: 0,
      messages: ringMessages.slice(0, 5),
    }] })
    drainTimers()
    await flush()
    const fiveDrawer = await openPipeDrawer()
    check('K147', noticeOf(renderTools()).props['data-pm-pipe-count'] === '5'
      && findAll(fiveDrawer ?? {}, node => node.props?.['data-pm-pipe-message'] !== undefined).length === 5
      && findAll(fiveDrawer ?? {}, node => node.props?.['data-pm-pipe-expand'] !== undefined).length === 0,
      `rows=${findAll(fiveDrawer ?? {}, node => node.props?.['data-pm-pipe-message'] !== undefined).length}`)
    await closePipeDrawer()
    states.tools[0] = laneState({
      pipes: [{ rootSessionId: 's-idle', count: 2, undelivered: 0, messages: ringMessages.slice(0, 2) }],
    })
    drainTimers()
    await flush()
    check('K148', noticeOf(renderTools()).props['data-pm-pipe-count'] === '2'
      && findAll(renderTools(), node => node.props?.['data-pm-pipe-message'] !== undefined).length === 0,
      `mainRows=${findAll(renderTools(), node => node.props?.['data-pm-pipe-message'] !== undefined).length}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Stage state chips: running/waiting/done (idle shows the bare count), and
    // an unassigned VALIDATE stage keeps its purposeful empty-state copy.
    states.tools[0] = laneState({
      pipelines: [pipelineOf({ stages: { VALIDATE: { state: 'done', sessions: [] } } })],
    })
    drainTimers()
    await flush()
    const chipped = renderTools()
    const chips = stageColumns(chipped).map(column => textOf(findAll(column,
      node => node.props?.['data-pm-stage-state-chip'] !== undefined)[0]))
    check('K65', chips.join(',') === '1 · running,2 · waiting,2 · running,0 · done,0'
      && /No validator assigned/.test(textOf(stageColumn(chipped, 'VALIDATE'))),
      `chips=${chips.join('|')}`)

    // Assign picker: a stage button opens it, a session pick invokes assign.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-stage-member-menu'] === 'EXECUTE')[0].props.onClick()
    await flush()
    const memberMenu = findAll(renderTools(), node => node.props?.['data-pm-member-menu'] !== undefined)[0]
    findAll(renderTools(), node => node.props?.['data-pm-stage-assign'] === 'EXECUTE')[0].props.onClick()
    await flush()
    const picker = findAll(renderTools(), node => node.props?.['data-pm-stage-assign-picker'] !== undefined)[0]
    const candidates = findAll(picker ?? {}, node => node.props?.['data-pm-assign-session'] !== undefined)
    const callsBeforeAssign = calls.length
    await candidates.find(node => node.props['data-pm-assign-session'] === 's-wait').props.onClick()
    await flush()
    check('K66', memberMenu?.props['data-pm-member-menu'] === 'EXECUTE'
      && picker !== undefined && picker.props['data-pm-stage-assign-picker'] === 'EXECUTE'
      && candidates.map(node => node.props['data-pm-assign-session']).join(',') === 's-wait2,s-wait'
      && calls.length === callsBeforeAssign + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE' && bodyOf().args.action === 'assign'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ sessionId: 's-wait' })
      && findAll(renderTools(), node => node.props?.['data-pm-stage-assign-picker'] !== undefined).length === 0,
      `candidates=${candidates.map(node => node.props['data-pm-assign-session']).join(',')} ${JSON.stringify(bodyOf().args)}`)

    // Advance: an assigned stage invokes advance; an empty stage stays disabled.
    const callsBeforeAdvance = calls.length
    await findAll(renderTools(), node => node.props?.['data-pm-stage-advance'] === 'EXECUTE')[0].props.onClick()
    await flush()
    check('K67', calls.length === callsBeforeAdvance + 1 && bodyOf().args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE'
      && bodyOf().args.action === 'advance'
      && JSON.stringify(bodyOf().args.args) === '{}'
      && findAll(renderTools(), node => node.props?.['data-pm-stage-advance'] === 'VALIDATE')[0].props.disabled === true
      && findAll(renderTools(), node => node.props?.['data-pm-stage-advance'] === 'ORCHESTRATE')[0].props.disabled === false,
      JSON.stringify(bodyOf().args))

    // The persistent contract strip is the only editor entry: no header
    // contract buttons, and empty assignable stages show a dashed slot.
    const emptyContractSlots = () => findAll(renderTools(), node => node.props?.['data-pm-stage-contract-empty'] !== undefined)
      .map(node => node.props['data-pm-stage-contract-empty'])
    check('K87', findAll(renderTools(), node => node.props?.['data-pm-stage-contract'] !== undefined).length === 0
      && emptyContractSlots().join(',') === 'ORCHESTRATE,EXECUTE,VALIDATE'
      && findAll(renderTools(), node => node.props?.['data-pm-stage-contract-summary'] !== undefined).length === 0,
      `contract buttons=0 empty slots=${emptyContractSlots().join(',')}`)
    states.tools[0] = laneState({ pipelines: [pipelineOf({ contracts: {
      EXECUTE: { output: 'module A', acceptance: 'tests green' },
      VALIDATE: { input: 'only input' },
    } })] })
    drainTimers()
    await flush()
    const withContracts = renderTools()
    const execSummary = findAll(withContracts, node => node.props?.['data-pm-stage-contract-summary'] === 'EXECUTE')[0]
    check('K88', execSummary !== undefined
      && textOf(execSummary) === 'Output: module A · Acceptance: tests green'
      && findAll(withContracts, node => node.props?.['data-pm-stage-contract-summary'] === 'ORCHESTRATE').length === 0
      && findAll(withContracts, node => node.props?.['data-pm-stage-contract-summary'] === 'VALIDATE').length === 0,
      `summary=${JSON.stringify(textOf(execSummary ?? {}))}`)
    const contractFormOf = () => findAll(renderTools(), node => node.props?.['data-pm-contract-form'] !== undefined)[0]
    const contractField = key => findAll(contractFormOf() ?? {}, node => node.props?.[`data-pm-contract-${key}`] !== undefined)[0]
    findAll(renderTools(), node => node.props?.['data-pm-stage-contract-chip'] === 'EXECUTE')[0].props.onClick()
    await flush()
    check('K89', contractFormOf()?.props['data-pm-contract-form'] === 'EXECUTE'
      && contractField('input')?.props.value === ''
      && contractField('output')?.props.value === 'module A'
      && contractField('acceptance')?.props.value === 'tests green'
      && /Contract · Execute/.test(textOf(contractFormOf())),
      `form=${contractFormOf()?.props['data-pm-contract-form']} prefill=${JSON.stringify([contractField('input')?.props.value, contractField('output')?.props.value, contractField('acceptance')?.props.value])}`)
    contractField('input').props.onChange({ target: { value: 'tasks' } })
    contractField('output').props.onChange({ target: { value: '  module B  ' } })
    contractField('acceptance').props.onChange({ target: { value: 'tests green' } })
    const callsBeforeContractSave = calls.length
    await findAll(contractFormOf(), node => node.props?.['data-pm-contract-save'] !== undefined)[0].props.onClick()
    await flush()
    check('K90', calls.length === callsBeforeContractSave + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE' && bodyOf().args.action === 'set_contract'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ input: 'tasks', output: '  module B  ', acceptance: 'tests green' })
      && contractFormOf() === undefined,
      JSON.stringify(bodyOf().args))
    // Clear removes the stage contract and closes on success.
    findAll(renderTools(), node => node.props?.['data-pm-stage-contract-chip'] === 'EXECUTE')[0].props.onClick()
    await flush()
    const callsBeforeClear = calls.length
    await findAll(contractFormOf(), node => node.props?.['data-pm-contract-clear'] !== undefined)[0].props.onClick()
    await flush()
    const clearPending = contractFormOf()
    check('K91', calls.length === callsBeforeClear
      && findAll(clearPending ?? {}, node => node.props?.['data-pm-contract-clear-confirm'] !== undefined).length === 1
      && findAll(clearPending ?? {}, node => node.props?.['data-pm-contract-clear-cancel'] !== undefined).length === 1,
      'first clear click only arms confirmation')
    await findAll(clearPending, node => node.props?.['data-pm-contract-clear-confirm'] !== undefined)[0].props.onClick()
    await flush()
    check('K91b', calls.length === callsBeforeClear + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE' && bodyOf().args.action === 'set_contract'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ clear: true })
      && contractFormOf() === undefined,
      JSON.stringify(bodyOf().args))
    // Cancel closes without invoking.
    findAll(renderTools(), node => node.props?.['data-pm-stage-contract-empty'] === 'VALIDATE')[0].props.onClick()
    await flush()
    const callsBeforeContractCancel = calls.length
    button(contractFormOf(), 'Cancel').props.onClick()
    await flush()
    check('K92', calls.length === callsBeforeContractCancel && contractFormOf() === undefined,
      'Cancel closes the contract form without a request')
    // A rejected save keeps the form open with the host error inside it.
    findAll(renderTools(), node => node.props?.['data-pm-stage-contract-chip'] === 'EXECUTE')[0].props.onClick()
    await flush()
    const savedContractFetch = globalThis.fetch
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, value: { ok: false, code: 'CONFLICT', message: 'contract locked' } }) })
    await findAll(contractFormOf(), node => node.props?.['data-pm-contract-save'] !== undefined)[0].props.onClick()
    await flush()
    const rejectedContract = contractFormOf()
    const rejectedContractText = textOf(rejectedContract ?? {})
    globalThis.fetch = savedContractFetch
    button(rejectedContract, 'Cancel').props.onClick()
    await flush()
    check('K93', rejectedContract !== undefined && /CONFLICT: contract locked/.test(rejectedContractText)
      && contractFormOf() === undefined,
      rejectedContractText.slice(0, 160))
    // Re-seeding without contracts drops the summary (the host owns the state).
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    check('K94', findAll(renderTools(), node => node.props?.['data-pm-stage-contract-summary'] !== undefined).length === 0,
      'no contract summary after the contract is cleared')
    // An unseeded stage opens an empty form and Save stays available.
    findAll(renderTools(), node => node.props?.['data-pm-stage-contract-empty'] === 'ORCHESTRATE')[0].props.onClick()
    await flush()
    check('K95', contractFormOf()?.props['data-pm-contract-form'] === 'ORCHESTRATE'
      && contractField('input')?.props.value === '' && contractField('output')?.props.value === ''
      && contractField('acceptance')?.props.value === ''
      && findAll(contractFormOf(), node => node.props?.['data-pm-contract-save'] !== undefined)[0]?.props.disabled === false,
      `form=${contractFormOf()?.props['data-pm-contract-form']}`)
    button(contractFormOf(), 'Cancel').props.onClick()
    await flush()
    // Only output/acceptance populate the summary; an input-only contract is quiet.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ contracts: { VALIDATE: { input: 'only input' } } })] })
    drainTimers()
    await flush()
    check('K96', findAll(renderTools(), node => node.props?.['data-pm-stage-contract-summary'] !== undefined).length === 0,
      'an input-only contract renders no summary')
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // The contract summary chip is actionable: button semantics, and it opens
    // the stage contract editor prefilled with the seeded contract.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ contracts: {
      EXECUTE: { input: 'tasks', output: 'module A', acceptance: 'tests green' },
    } })] })
    drainTimers()
    await flush()
    const contractChip = findAll(renderTools(), node => node.props?.['data-pm-stage-contract-chip'] !== undefined)[0]
    const chipStages = findAll(renderTools(), node => node.props?.['data-pm-stage-contract-chip'] !== undefined)
      .map(node => node.props['data-pm-stage-contract-chip'])
    check('K133', contractChip !== undefined && chipStages.join(',') === 'EXECUTE'
      && contractChip.props['data-pm-stage-contract-chip'] === 'EXECUTE'
      && contractChip.props['data-pm-stage-contract-summary'] === 'EXECUTE'
      && contractChip.props.role === 'button' && contractChip.props.tabIndex === 0
      && textOf(contractChip) === 'Output: module A · Acceptance: tests green'
      && contractChip.props.title === 'Output: module A · Acceptance: tests green'
      && findAll(stageColumn(renderTools(), 'EXECUTE'), node => node.props?.['data-pm-stage-contract-chip'] !== undefined).length === 1,
      `chip=${contractChip?.props['data-pm-stage-contract-chip']} role=${contractChip?.props.role} tab=${contractChip?.props.tabIndex}`)
    contractChip.props.onClick()
    await flush()
    const chipForm = contractFormOf()
    check('K134', chipForm?.props['data-pm-contract-form'] === 'EXECUTE'
      && contractField('input')?.props.value === 'tasks'
      && contractField('output')?.props.value === 'module A'
      && contractField('acceptance')?.props.value === 'tests green',
      `form=${chipForm?.props['data-pm-contract-form']} output=${JSON.stringify(contractField('output')?.props.value)}`)
    const callsBeforeChipCancel = calls.length
    button(chipForm, 'Cancel').props.onClick()
    await flush()
    check('K135', calls.length === callsBeforeChipCancel && contractFormOf() === undefined,
      'Cancel closes the chip-opened contract editor without a request')
    // The chip is keyboard reachable: Enter and Space both open the editor.
    contractChip.props.onKeyDown({ key: 'Enter', preventDefault() {} })
    await flush()
    const enterOpened = contractFormOf()?.props['data-pm-contract-form']
    button(contractFormOf(), 'Cancel').props.onClick()
    await flush()
    contractChip.props.onKeyDown({ key: ' ', preventDefault() {} })
    await flush()
    const spaceOpened = contractFormOf()?.props['data-pm-contract-form']
    button(contractFormOf(), 'Cancel').props.onClick()
    await flush()
    check('K136', enterOpened === 'EXECUTE' && spaceOpened === 'EXECUTE'
      && contractFormOf() === undefined,
      `enter=${enterOpened} space=${spaceOpened}`)
    // Escape closes the contract editor as well.
    findAll(renderTools(), node => node.props?.['data-pm-stage-contract-chip'] === 'EXECUTE')[0].props.onClick()
    await flush()
    const escapeForm = findAll(renderTools(), node => node.props?.['data-pm-contract-form'] !== undefined)[0]
    escapeForm.props.onKeyDown({ key: 'Escape', stopPropagation() {} })
    await flush()
    check('K137', contractFormOf() === undefined, 'Escape closes the contract editor')
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // A terminated pipeline is a read-only archive: the contract chip is inert
    // and the HUMAN commit controls are disabled.
    const archiveArtifacts = [{ id: 'art-arch', rootSessionId: 's-idle', title: 'Frozen', version: 2, state: 'draft', content: 'c', updatedAt: Date.now() - 60 * 1000 }]
    const archivedPipeline = pipelineOf({
      terminated: true, terminatedReason: 'budget',
      contracts: { EXECUTE: { input: 'i', output: 'module A', acceptance: 'tests green' } },
      stages: { HUMAN: { state: 'done', pending: [], artifacts: [] } },
    })
    states.tools[0] = laneState({ artifacts: archiveArtifacts, pipelines: [archivedPipeline] })
    drainTimers()
    await flush()
    const archivedChip = findAll(renderTools(), node => node.props?.['data-pm-stage-contract-chip'] !== undefined)[0]
    archivedChip.props.onClick?.()
    archivedChip.props.onKeyDown?.({ key: 'Enter', preventDefault() {} })
    await flush()
    check('K142', archivedChip !== undefined && archivedChip.props.role === undefined
      && archivedChip.props.tabIndex === undefined
      && archivedChip.props.title === 'read-only archive'
      && archivedChip.props.style?.cursor === 'default'
      && archivedChip.props.onClick === undefined && archivedChip.props.onKeyDown === undefined
      && contractFormOf() === undefined,
      `role=${archivedChip?.props.role} tab=${archivedChip?.props.tabIndex} handlers=${archivedChip?.props.onClick !== undefined}/${archivedChip?.props.onKeyDown !== undefined}`)
    const archivedCommit = findAll(renderTools(), node => node.props?.['data-pm-artifact-commit'] !== undefined)[0]
    check('K143', archivedCommit !== undefined && archivedCommit.props.disabled === true
      && archivedCommit.props.style?.opacity === 0.55
      && archivedCommit.props.style?.cursor === 'default',
      `disabled=${archivedCommit?.props.disabled} opacity=${archivedCommit?.props.style?.opacity}`)
    // A live pipeline keeps the chip actionable and Commit enabled.
    states.tools[0] = laneState({
      artifacts: archiveArtifacts,
      pipelines: [pipelineOf({
        contracts: { EXECUTE: { input: 'i', output: 'module A', acceptance: 'tests green' } },
        stages: { HUMAN: { state: 'waiting', pending: [], artifacts: [] } },
      })],
    })
    drainTimers()
    await flush()
    const liveChip = findAll(renderTools(), node => node.props?.['data-pm-stage-contract-chip'] !== undefined)[0]
    const liveCommit = findAll(renderTools(), node => node.props?.['data-pm-artifact-commit'] !== undefined)[0]
    check('K144', liveChip?.props.role === 'button' && liveChip?.props.tabIndex === 0
      && liveChip?.props.title === 'Output: module A · Acceptance: tests green'
      && liveChip?.props.style?.cursor === 'pointer'
      && liveCommit !== undefined && liveCommit.props.disabled === false
      && liveCommit.props.style?.opacity !== 0.55,
      `chipRole=${liveChip?.props.role} commitDisabled=${liveCommit?.props.disabled}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Addressable dsh/stage objects are the authoritative lane view when the
    // loader exposes them: state/count, contract and verdict override the
    // pipeline snapshot for the matching root.
    const objectSessions = [
      { sessionId: 's-run', title: 'Running session', state: 'running', origin: 'root' },
      { sessionId: 's-sub', title: 'Child', state: 'idle', origin: 'root' },
    ]
    const objectPipeline = pipelineOf({
      stages: {
        EXECUTE: { state: 'idle', sessions: objectSessions },
        VALIDATE: { state: 'idle', sessions: [
          { sessionId: 's-wait2', title: 'Waiting session 2', state: 'idle', origin: 'root' },
        ] },
      },
      contracts: { ORCHESTRATE: { output: 'pipeline orch' } },
      validation: { verdict: 'send_back', round: 1, at: Date.now() - 2 * 60 * 1000 },
    })
    const objectStages = [
      { rootSessionId: 's-idle', stage: 'EXECUTE', state: 'waiting', count: 5, assignable: true, contract: { output: 'object output', acceptance: 'object acceptance' } },
      { rootSessionId: 's-idle', stage: 'TOOLS', state: 'running', count: 99, assignable: false },
      { rootSessionId: 's-idle', stage: 'VALIDATE', state: 'running', count: 1, assignable: true, contract: null, verdict: { verdict: 'pass', at: Date.now() - 60 * 1000, round: 2 } },
    ]
    states.tools[0] = laneState({ pipelines: [objectPipeline], stages: objectStages })
    drainTimers()
    await flush()
    const objectTree = renderTools()
    const objectExec = stageColumn(objectTree, 'EXECUTE')
    const objectOrch = stageColumn(objectTree, 'ORCHESTRATE')
    const objectTools = stageColumn(objectTree, 'TOOLS')
    check('K150', objectExec?.props['data-pm-stage-state'] === 'waiting'
      && objectExec?.props['data-pm-stage-count'] === '5'
      && /5 · waiting/.test(textOf(findAll(objectExec ?? {}, node => node.props?.['data-pm-stage-state-chip'] !== undefined)[0]))
      && objectOrch?.props['data-pm-stage-state'] === 'running' && objectOrch?.props['data-pm-stage-count'] === '1'
      && objectTools?.props['data-pm-stage-count'] === '2',
      `exec=${objectExec?.props['data-pm-stage-state']}/${objectExec?.props['data-pm-stage-count']} tools=${objectTools?.props['data-pm-stage-count']}`)
    const objectChip = findAll(objectTree, node => node.props?.['data-pm-stage-contract-chip'] === 'EXECUTE')[0]
    const pipelineOrchChip = findAll(objectTree, node => node.props?.['data-pm-stage-contract-chip'] === 'ORCHESTRATE')[0]
    check('K151', objectChip?.props.title === 'Output: object output · Acceptance: object acceptance'
      && textOf(objectChip) === 'Output: object output · Acceptance: object acceptance'
      && pipelineOrchChip !== undefined && textOf(pipelineOrchChip) === 'Output: pipeline orch',
      `object=${JSON.stringify(textOf(objectChip ?? {}))} pipeline=${JSON.stringify(textOf(pipelineOrchChip ?? {}))}`)
    objectChip.props.onClick()
    await flush()
    check('K151b', contractFormOf()?.props['data-pm-contract-form'] === 'EXECUTE'
      && contractField('output')?.props.value === 'object output'
      && contractField('acceptance')?.props.value === 'object acceptance'
      && contractField('input')?.props.value === '',
      `form=${contractFormOf()?.props['data-pm-contract-form']} output=${JSON.stringify(contractField('output')?.props.value)}`)
    button(contractFormOf(), 'Cancel').props.onClick()
    await flush()
    const objectValidate = stageColumn(objectTree, 'VALIDATE')
    const objectVerdict = findAll(objectValidate ?? {}, node => node.props?.['data-pm-stage-verdict'] !== undefined)[0]
    check('K152', objectVerdict?.props['data-pm-stage-verdict'] === 'pass'
      && /last verdict: passed/.test(textOf(objectVerdict)) && /round 2/.test(textOf(objectVerdict))
      && objectValidate?.props['data-pm-stage-state'] === 'running'
      && objectValidate?.props['data-pm-stage-count'] === '1',
      `verdict=${JSON.stringify(textOf(objectVerdict ?? {}))}`)
    // Objects for another root are ignored: the pipeline snapshot renders.
    states.tools[0] = laneState({
      pipelines: [objectPipeline],
      stages: [
        { rootSessionId: 's-run', stage: 'EXECUTE', state: 'waiting', count: 9, contract: { output: 'wrong output' } },
        { rootSessionId: 's-run', stage: 'VALIDATE', state: 'running', verdict: { verdict: 'pass', round: 7 } },
      ],
    })
    drainTimers()
    await flush()
    const fallbackTree = renderTools()
    const fallbackExec = stageColumn(fallbackTree, 'EXECUTE')
    const fallbackValidate = stageColumn(fallbackTree, 'VALIDATE')
    const fallbackVerdict = findAll(fallbackValidate ?? {}, node => node.props?.['data-pm-stage-verdict'] !== undefined)[0]
    check('K153', fallbackExec?.props['data-pm-stage-state'] === 'idle'
      && fallbackExec?.props['data-pm-stage-count'] === '2'
      && findAll(fallbackTree, node => node.props?.['data-pm-stage-contract-chip'] === 'EXECUTE').length === 0
      && fallbackVerdict?.props['data-pm-stage-verdict'] === 'send_back'
      && /last verdict: sent back/.test(textOf(fallbackVerdict)) && /round 1/.test(textOf(fallbackVerdict))
      && textOf(findAll(fallbackTree, node => node.props?.['data-pm-stage-contract-chip'] === 'ORCHESTRATE')[0]) === 'Output: pipeline orch',
      `exec=${fallbackExec?.props['data-pm-stage-state']}/${fallbackExec?.props['data-pm-stage-count']} verdict=${JSON.stringify(textOf(fallbackVerdict ?? {}))}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Stage header chips carry a tooltip listing their member titles (assignable
    // stages only); empty stages have no tooltip.
    const stageChip = (tree, stage) => findAll(stageColumn(tree, stage) ?? {},
      node => node.props?.['data-pm-stage-state-chip'] !== undefined)[0]
    const titledTree = renderTools()
    check('K157', stageChip(titledTree, 'EXECUTE')?.props.title === 'Running session · Child'
      && stageChip(titledTree, 'ORCHESTRATE')?.props.title === 'Idle session'
      && stageChip(titledTree, 'VALIDATE')?.props.title === undefined,
      `EXECUTE=${JSON.stringify(stageChip(titledTree, 'EXECUTE')?.props.title)} ORCHESTRATE=${JSON.stringify(stageChip(titledTree, 'ORCHESTRATE')?.props.title)}`)
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'idle', sessions: [] } } })] })
    drainTimers()
    await flush()
    const emptyTree = renderTools()
    check('K158', stageChip(emptyTree, 'EXECUTE')?.props.title === undefined
      && stageChip(emptyTree, 'TOOLS')?.props.title === undefined
      && stageChip(emptyTree, 'HUMAN')?.props.title === undefined
      && stageChip(emptyTree, 'ORCHESTRATE')?.props.title === 'Idle session',
      `EXECUTE=${JSON.stringify(stageChip(emptyTree, 'EXECUTE')?.props.title)} TOOLS=${JSON.stringify(stageChip(emptyTree, 'TOOLS')?.props.title)}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // A retired pipeline member (dsh/session live:false) is IDLE even when the
    // agent projection still says RUN; live members keep the RUN dot and pulse.
    const retiredMember = { id: 's-old', status: { lane: 'RUN', title: 'Old', origin: 'root', queue: {} } }
    const liveMember = { id: 's-live', status: { lane: 'RUN', title: 'Live', origin: 'root', queue: {} } }
    const regressionItems = [...items, retiredMember, liveMember]
    states.tools[0] = laneState({
      items: regressionItems,
      total: regressionItems.length,
      pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [
        { sessionId: 's-old', title: 'Old', state: 'idle', live: false },
        { sessionId: 's-live', title: 'Live', state: 'running', live: true },
        { sessionId: 's-run', title: 'Running session', state: 'running' },
      ] } } })],
    })
    drainTimers()
    await flush()
    const memberTree = renderTools()
    const memberCard = id => findAll(memberTree, node => node.props?.['data-pm-session'] === id
      && node.props?.['data-pm-lane-card'] !== undefined)[0]
    const cardDot = card => findAll(card ?? {}, node => node.type === 'span' && node.props?.style?.width === 8)[0]
    const runPulse = card => findAll(card ?? {}, node => String(node.props?.className ?? '').includes('pmv2-dot-run')).length
    const retiredCard = memberCard('s-old')
    const liveCard = memberCard('s-live')
    const laneAbsentCard = memberCard('s-run')
    check('K159', retiredCard !== undefined
      && cardDot(retiredCard)?.props.style?.background === 'var(--dsw-alias-state-idle-primary)'
      && runPulse(retiredCard) === 0,
      `retired=${cardDot(retiredCard)?.props.style?.background} pulse=${runPulse(retiredCard)}`)
    check('K160', liveCard !== undefined && laneAbsentCard !== undefined
      && cardDot(liveCard)?.props.style?.background === 'var(--dsw-alias-state-business-primary)'
      && runPulse(liveCard) === 1
      && cardDot(laneAbsentCard)?.props.style?.background === 'var(--dsw-alias-state-business-primary)'
      && runPulse(laneAbsentCard) === 1,
      `live=${cardDot(liveCard)?.props.style?.background}/${runPulse(liveCard)} absent=${cardDot(laneAbsentCard)?.props.style?.background}/${runPulse(laneAbsentCard)}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Recruit: EXECUTE/VALIDATE with no live member can spawn a fresh subagent;
    // stages with a live member offer nothing, and terminated/paused runs
    // disable the control.
    const retiredOnlyItems = [...items, { id: 's-old', status: { lane: 'IDLE', title: 'Old', origin: 'root', queue: {} } }]
    const retiredStages = () => ({
      EXECUTE: { state: 'idle', sessions: [{ sessionId: 's-old', title: 'Old', state: 'idle', live: false }] },
      VALIDATE: { state: 'idle', sessions: [] },
    })
    const recruitOf = stage => findAll(renderTools(), node => node.props?.['data-pm-stage-recruit'] === stage)[0]
    const openMemberMenu = async stage => {
      findAll(renderTools(), node => node.props?.['data-pm-stage-member-menu'] === stage)[0].props.onClick({ stopPropagation() {} })
      await flush()
    }
    states.tools[0] = laneState({ items: retiredOnlyItems, total: retiredOnlyItems.length,
      pipelines: [pipelineOf({ stages: retiredStages() })] })
    drainTimers()
    await flush()
    await openMemberMenu('EXECUTE')
    const recruitButton = recruitOf('EXECUTE')
    const callsBeforeRecruit = calls.length
    await recruitButton.props.onClick()
    await flush()
    check('K161', recruitButton !== undefined && /^(Recruit|pipeline\.recruit)$/.test(textOf(recruitButton))
      && calls.length === callsBeforeRecruit + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE' && bodyOf().args.action === 'recruit'
      && JSON.stringify(bodyOf().args.args) === '{}',
      `${JSON.stringify(bodyOf().args)}`)
    // A rejected recruit surfaces the host error inside the stage column.
    const recruitFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ ok: true, value: { ok: false, code: 'CONFLICT', message: 'already has live sessions' } }),
    })
    await openMemberMenu('EXECUTE')
    await findAll(renderTools(), node => node.props?.['data-pm-stage-recruit'] === 'EXECUTE')[0].props.onClick()
    await flush()
    check('K164', /CONFLICT: already has live sessions/.test(textOf(stageColumn(renderTools(), 'EXECUTE') ?? {})),
      textOf(stageColumn(renderTools(), 'EXECUTE') ?? {}).slice(0, 160))
    globalThis.fetch = recruitFetch
    states.tools[0] = laneState({ items: retiredOnlyItems, total: retiredOnlyItems.length,
      pipelines: [pipelineOf({ stages: {
        EXECUTE: { state: 'running', sessions: [{ sessionId: 's-run', title: 'Running session', state: 'running', live: true }] },
        VALIDATE: { state: 'running', sessions: [{ sessionId: 's-old', title: 'Old', state: 'running' }] },
      } })] })
    drainTimers()
    await flush()
    check('K162', findAll(renderTools(), node => node.props?.['data-pm-stage-recruit'] !== undefined).length === 0,
      `recruit buttons=${findAll(renderTools(), node => node.props?.['data-pm-stage-recruit'] !== undefined).length}`)
    states.tools[0] = laneState({ items: retiredOnlyItems, total: retiredOnlyItems.length,
      pipelines: [pipelineOf({ terminated: true, stages: retiredStages() })] })
    drainTimers()
    await flush()
    if (findAll(renderTools(), node => node.props?.['data-pm-member-menu'] !== undefined).length === 0) await openMemberMenu('EXECUTE')
    const terminatedRecruit = recruitOf('EXECUTE')
    const terminatedDisabled = terminatedRecruit?.props.disabled === true
      && terminatedRecruit?.props.style?.opacity === 0.55
    states.tools[0] = laneState({ items: retiredOnlyItems, total: retiredOnlyItems.length,
      pipelines: [pipelineOf({ paused: true, stages: retiredStages() })] })
    drainTimers()
    await flush()
    if (findAll(renderTools(), node => node.props?.['data-pm-member-menu'] !== undefined).length === 0) await openMemberMenu('EXECUTE')
    check('K163', terminatedDisabled && recruitOf('EXECUTE')?.props.disabled === true,
      `terminated=${terminatedDisabled} paused=${recruitOf('EXECUTE')?.props.disabled}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Provide overlay from a stage button: target + text → pipe send; the
    // overlay closes on success and a Cancel never invokes anything.
    const overlayOf = () => findAll(renderTools(), node => node.props?.['data-pm-provide'] !== undefined)[0]
    findAll(renderTools(), node => node.props?.['data-pm-stage-provide'] === 'EXECUTE')[0].props.onClick()
    await flush()
    check('K68a', overlayOf()?.props['data-pm-provide'] === 'EXECUTE:HUMAN'
      && findAll(overlayOf() ?? {}, node => node.props?.['data-pm-provide-to'] !== undefined)[0]?.props.value === 'HUMAN'
      && findAll(overlayOf() ?? {}, node => node.type === 'option').map(node => node.props.value).join(',')
        === 'ORCHESTRATE,TOOLS,VALIDATE,HUMAN',
      `overlay=${overlayOf()?.props['data-pm-provide']}`)
    // "deliver now" defaults on; unchecking it shortens the send to one call.
    const deliverBox = findAll(overlayOf() ?? {}, node => node.props?.['data-pm-provide-deliver'] !== undefined)[0]
    check('K77', deliverBox !== undefined && deliverBox.props.type === 'checkbox'
      && deliverBox.props.checked === true
      && /deliver now/.test(textOf(overlayOf())),
      `checked=${deliverBox?.props.checked}`)
    findAll(overlayOf(), node => node.props?.['data-pm-provide-to'] !== undefined)[0].props.onChange({ target: { value: 'ORCHESTRATE' } })
    findAll(renderTools(), node => node.props?.['data-pm-provide-text'] !== undefined)[0]
      .props.onChange({ target: { value: '  ready for review  ' } })
    const callsBeforeProvide = calls.length
    await button(overlayOf(), 'Send').props.onClick()
    await flush()
    const provideCalls = calls.slice(callsBeforeProvide)
    check('K68', provideCalls.length === 1
      && provideCalls[0].body.args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE' && provideCalls[0].body.args.action === 'provide'
      && JSON.stringify(provideCalls[0].body.args.args) === JSON.stringify({ to: 'ORCHESTRATE', text: 'ready for review', deliver: true })
      && overlayOf() === undefined,
      `${JSON.stringify(provideCalls.map(call => [call.body.args.action, call.body.args.args]))} overlay=${overlayOf()?.props['data-pm-provide']}`)
    // Unticking "deliver now" sends the message without a delivery call.
    findAll(renderTools(), node => node.props?.['data-pm-stage-provide'] === 'EXECUTE')[0].props.onClick()
    await flush()
    findAll(overlayOf(), node => node.props?.['data-pm-provide-deliver'] !== undefined)[0]
      .props.onChange({ target: { checked: false } })
    findAll(renderTools(), node => node.props?.['data-pm-provide-text'] !== undefined)[0]
      .props.onChange({ target: { value: 'no delivery' } })
    const callsBeforeLazy = calls.length
    await button(overlayOf(), 'Send').props.onClick()
    await flush()
    const lazyCalls = calls.slice(callsBeforeLazy)
    check('K68b', lazyCalls.length === 1 && lazyCalls[0].body.args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE'
      && lazyCalls[0].body.args.action === 'provide'
      && JSON.stringify(lazyCalls[0].body.args.args) === JSON.stringify({ to: 'HUMAN', text: 'no delivery' }),
      `${JSON.stringify(lazyCalls.map(call => [call.body.args.action, call.body.args.args]))}`)
    findAll(renderTools(), node => node.props?.['data-pm-stage-provide'] === 'VALIDATE')[0].props.onClick()
    await flush()
    const callsBeforeCancel = calls.length
    button(overlayOf(), 'Cancel').props.onClick()
    await flush()
    check('K69', calls.length === callsBeforeCancel && overlayOf() === undefined,
      'Cancel closes the provide overlay without sending')

    // VALIDATE gates: pass/send-back only exist while a validator is staffed.
    const staffedValidate = () => laneState({ pipelines: [pipelineOf({ stages: {
      VALIDATE: { state: 'running', sessions: [
        { sessionId: 's-wait2', title: 'Waiting session 2', state: 'running', origin: 'root' },
      ] },
    } })] })
    states.tools[0] = staffedValidate()
    drainTimers()
    await flush()
    const gated = renderTools()
    check('K78', findAll(gated, node => node.props?.['data-pm-stage-pass'] !== undefined).length === 1
      && findAll(gated, node => node.props?.['data-pm-stage-sendback'] !== undefined).length === 1
      && /Approve/.test(textOf(stageColumn(gated, 'VALIDATE')))
      && /Send back/.test(textOf(stageColumn(gated, 'VALIDATE'))),
      `validate=${textOf(stageColumn(gated, 'VALIDATE') ?? {}).trim().slice(0, 120)}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    check('K78b', findAll(renderTools(), node => node.props?.['data-pm-stage-pass'] !== undefined).length === 0
      && findAll(renderTools(), node => node.props?.['data-pm-stage-sendback'] !== undefined).length === 0,
      'an unstaffed VALIDATE stage offers no gates')
    states.tools[0] = staffedValidate()
    drainTimers()
    await flush()
    const callsBeforePass = calls.length
    await findAll(renderTools(), node => node.props?.['data-pm-stage-pass'] !== undefined)[0].props.onClick()
    await flush()
    check('K79', calls.length === callsBeforePass + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/stage/s-idle%3AVALIDATE' && bodyOf().args.action === 'verdict'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ verdict: 'pass' }),
      JSON.stringify(bodyOf().args))
    // Send back posts the failure to EXECUTE, then advances the executor stage.
    const callsBeforeSendBack = calls.length
    await findAll(renderTools(), node => node.props?.['data-pm-stage-sendback'] !== undefined)[0].props.onClick()
    await flush()
    const sendBackCalls = calls.slice(callsBeforeSendBack)
    check('K80', sendBackCalls.length === 1
      && sendBackCalls[0].body.args.uri === 'pm://dsh/stage/s-idle%3AVALIDATE' && sendBackCalls[0].body.args.action === 'verdict'
      && JSON.stringify(sendBackCalls[0].body.args.args) === JSON.stringify({ verdict: 'send_back', advance: true, recruit: true }),
      JSON.stringify(sendBackCalls.map(call => [call.body.args.action, call.body.args.args])))
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Recorded validation verdict: the VALIDATE column reports the host's last
    // gate outcome (with its round); no other stage ever carries the badge.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ validation: { verdict: 'pass', at: timelineNow - 5000, round: 0 } })] })
    drainTimers()
    await flush()
    const passedTree = renderTools()
    const passedBadge = findAll(passedTree, node => node.props?.['data-pm-stage-verdict'] !== undefined)
    check('K97', passedBadge.length === 1 && passedBadge[0].props['data-pm-stage-verdict'] === 'pass'
      && /last verdict: passed/.test(textOf(passedBadge[0]))
      && /last verdict: passed/.test(textOf(stageColumn(passedTree, 'VALIDATE')))
      && textOf(stageColumn(passedTree, 'VALIDATE')).split('last verdict').length === 2,
      `badge=${JSON.stringify(textOf(passedBadge[0] ?? {}))}`)
    states.tools[0] = laneState({ pipelines: [pipelineOf({ validation: { verdict: 'send_back', note: 'tests failed', at: timelineNow - 4000, round: 2 } })] })
    drainTimers()
    await flush()
    const sentBackTree = renderTools()
    const sentBackBadge = findAll(sentBackTree, node => node.props?.['data-pm-stage-verdict'] !== undefined)[0]
    const sentBackLast = findAll(sentBackBadge ?? {}, node => node.props?.['data-pm-stage-gate-last'] !== undefined)[0]
    check('K98', sentBackBadge?.props['data-pm-stage-verdict'] === 'send_back'
      && /last verdict: sent back/.test(textOf(sentBackBadge))
      && /round 2/.test(textOf(sentBackBadge))
      && sentBackLast?.props.title === 'tests failed',
      JSON.stringify({ text: textOf(sentBackBadge ?? {}), title: sentBackBadge?.props.title }))
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const emptyGate = findAll(renderTools(), node => node.props?.['data-pm-stage-verdict'] !== undefined)[0]
    check('K99', emptyGate !== undefined && emptyGate.props['data-pm-stage-verdict'] === 'none'
      && findAll(renderTools(), node => node.props?.['data-pm-stage-verdict'] !== undefined).length === 1,
      `gate=${emptyGate?.props['data-pm-stage-verdict']}`)
    states.tools[0] = laneState({ pipelines: [pipelineOf({ validation: { verdict: 'pass', round: 1 } })] })
    drainTimers()
    await flush()
    const badgeTree = renderTools()
    const badgeColumns = ['ORCHESTRATE', 'EXECUTE', 'TOOLS', 'HUMAN']
    check('K100', findAll(badgeTree, node => node.props?.['data-pm-stage-verdict'] !== undefined).length === 1
      && findAll(stageColumn(badgeTree, 'VALIDATE'), node => node.props['data-pm-stage-verdict'] !== undefined).length === 1
      && badgeColumns.every(stage => findAll(stageColumn(badgeTree, stage) ?? {},
        node => node.props?.['data-pm-stage-verdict'] !== undefined).length === 0)
      && /last verdict: passed/.test(textOf(stageColumn(badgeTree, 'VALIDATE')))
      && /round 1/.test(textOf(stageColumn(badgeTree, 'VALIDATE'))),
      `verdicts=${findAll(badgeTree, node => node.props?.['data-pm-stage-verdict'] !== undefined).map(node => node.props['data-pm-stage-verdict']).join(',')}`)
    // A rejected gate verdict keeps the host error visible in the VALIDATE column.
    states.tools[0] = staffedValidate()
    drainTimers()
    await flush()
    const gateFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ ok: true, value: { ok: false, code: 'CONFLICT', message: 'validation locked' } }),
    })
    await findAll(renderTools(), node => node.props?.['data-pm-stage-pass'] !== undefined)[0].props.onClick()
    await flush()
    const gateError = textOf(stageColumn(renderTools(), 'VALIDATE') ?? {})
    check('K101', /CONFLICT: validation locked/.test(gateError), gateError.slice(0, 160))
    globalThis.fetch = gateFetch
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // TOOLS stage: seeded active call + MCP server rows, and the empty variant.
    const toolTree = renderTools()
    const activeRows = findAll(toolTree, node => node.props?.['data-pm-tool-active'] !== undefined)
    const serverRows = findAll(toolTree, node => node.props?.['data-pm-tool-server'] !== undefined)
    check('K70', activeRows.length === 1 && activeRows[0].props['data-pm-tool-active'] === 's-run:bash'
      && /bash/.test(textOf(activeRows[0])) && /s-run/.test(textOf(activeRows[0]))
      && serverRows.length === 1 && serverRows[0].props['data-pm-tool-server'] === 'mcp-fs'
      && /Filesystem/.test(textOf(serverRows[0])) && /ready/.test(textOf(serverRows[0]))
      && !/No tool activity/.test(textOf(stageColumn(toolTree, 'TOOLS'))),
      `active=${activeRows.map(node => node.props['data-pm-tool-active']).join(',')} servers=${serverRows.map(node => node.props['data-pm-tool-server']).join(',')}`)
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { TOOLS: { state: 'idle', active: [], servers: [] } } })] })
    drainTimers()
    await flush()
    const emptyTools = renderTools()
    const emptyTool = findAll(emptyTools, node => node.props?.['data-pm-tool-empty'] !== undefined)[0]
    check('K71', emptyTool !== undefined && emptyTool.props['data-pm-tool-empty'] === '1'
      && emptyTool.props['data-pm-tool-collapsed'] === '1'
      && /No services/.test(textOf(emptyTool)) && /no running calls/.test(textOf(emptyTool))
      && findAll(emptyTools, node => node.props?.['data-pm-tool-zone'] !== undefined).length === 0
      && stageColumn(emptyTools, 'TOOLS')?.props['data-pm-stage-count'] === '0'
      && findAll(emptyTools, node => node.props?.['data-pm-tool-active'] !== undefined).length === 0,
      `empty=${textOf(emptyTool ?? {})}`)

    // TOOLS server actions: an identified MCP/sandbox server can be probed or
    // restarted from its row; a server without an id renders no buttons.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { TOOLS: {
      state: 'running', active: [],
      servers: [
        { id: 'files', label: 'Files', state: 'ready' },
        { label: 'Orphan server', state: 'idle' },
      ],
    } } })] })
    drainTimers()
    await flush()
    const serverColumn = () => stageColumn(renderTools(), 'TOOLS')
    const serverActionButtons = () => findAll(serverColumn() ?? {},
      node => node.props?.['data-pm-tool-server-action'] !== undefined)
    const namedServerRow = findAll(serverColumn() ?? {}, node => node.props?.['data-pm-tool-server'] === 'files')[0]
    const orphanServerRow = findAll(serverColumn() ?? {}, node => node.props?.['data-pm-tool-server'] === '')[0]
    check('K114', namedServerRow !== undefined && orphanServerRow !== undefined
      && serverActionButtons().map(node => `${node.props['data-pm-tool-server-action']}:${node.props['data-pm-tool-server-id']}`)
        .join(',') === 'probe:files,restart:files'
      && serverActionButtons().map(textOf).join(',') === 'Probe,Restart'
      && serverActionButtons().every(node => node.type === 'button' && node.props['data-pm-tool-server-id'] === 'files')
      && /Files/.test(textOf(namedServerRow)) && /ready/.test(textOf(namedServerRow))
      && /Orphan server/.test(textOf(orphanServerRow)),
      `buttons=${serverActionButtons().map(node => `${node.props['data-pm-tool-server-action']}:${node.props['data-pm-tool-server-id']}`).join(',')}`)
    const callsBeforeProbe = calls.length
    await findAll(renderTools(), node => node.props?.['data-pm-tool-server-action'] === 'probe')[0].props.onClick()
    await flush()
    check('K115', calls.length === callsBeforeProbe + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/mcp/files' && bodyOf().args.action === 'probe'
      && JSON.stringify(bodyOf().args.args) === '{}',
      JSON.stringify(bodyOf().args))
    const callsBeforeRestart = calls.length
    await findAll(renderTools(), node => node.props?.['data-pm-tool-server-action'] === 'restart')[0].props.onClick()
    await flush()
    check('K116', calls.length === callsBeforeRestart + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/mcp/files' && bodyOf().args.action === 'restart'
      && JSON.stringify(bodyOf().args.args) === '{}',
      JSON.stringify(bodyOf().args))
    // The unnamed server row keeps its label/state but has no action buttons.
    check('K117', findAll(orphanServerRow ?? {}, node => node.props?.['data-pm-tool-server-action'] !== undefined).length === 0
      && orphanServerRow?.props['data-pm-tool-server'] === ''
      && /idle/.test(textOf(orphanServerRow))
      && serverActionButtons().length === 2,
      `unnamedButtons=${findAll(orphanServerRow ?? {}, node => node.props?.['data-pm-tool-server-action'] !== undefined).length}`)
    // A rejected server action surfaces the host error in the TOOLS column.
    const mcpFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ ok: true, value: { ok: false, code: 'CONFLICT', message: 'server busy' } }),
    })
    await findAll(renderTools(), node => node.props?.['data-pm-tool-server-action'] === 'probe')[0].props.onClick()
    await flush()
    check('K118', /CONFLICT: server busy/.test(textOf(stageColumn(renderTools(), 'TOOLS') ?? {})),
      textOf(stageColumn(renderTools(), 'TOOLS') ?? {}).slice(0, 160))
    globalThis.fetch = mcpFetch
    states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Without a dsh/pipeline list the client synthesizes the stages from the
    // live agents: the root session lands in ORCHESTRATE, the rest in EXECUTE.
    states.tools[0] = laneState({ pipelines: [] })
    drainTimers()
    await flush()
    const synthetic = renderTools()
    check('K72', stageNamesOf(synthetic).join(',') === STAGES.join(',')
      && stageColumns(synthetic).map(column => column.props['data-pm-stage-count']).join(',') === '1,4,0,0,0'
      && findAll(synthetic, node => node.props?.['data-pm-lane-card'] === 'ORCHESTRATE')[0]?.props['data-pm-session'] === 's-idle'
      && /Goal · type an instruction/.test(textOf(findAll(synthetic, node => node.props?.['data-pm-pipeline'] !== undefined)[0])),
      `counts=${stageColumns(synthetic).map(column => column.props['data-pm-stage-count']).join(',')}`)
    // Card visuals keep the agent's run lane even though the card is labelled
    // with its pipeline stage (regression: the stage used to overwrite `lane`
    // and kill the RUN dot / waiting-activity branch).
    const runCard = findAll(synthetic, node => node.props?.['data-pm-session'] === 's-run'
      && node.props?.['data-pm-lane-card'] !== undefined)[0]
    const runDot = findAll(runCard, node => String(node.props?.className ?? '').includes('pmv2-dot-run'))[0]
    check('K72b', runCard !== undefined && runDot !== undefined
      && runDot.props.style?.background === 'var(--dsw-alias-state-business-primary)',
      JSON.stringify(runDot?.props?.style))
    const waitAgent = items.find(agent => agent.id === 's-wait2')
    const waitingEntry = { id: 'apr-wait-regress', kind: 'tool', state: 'pending', toolName: 'bash', reason: 'needs escalation',
      askedAt: new Date(Date.now() - 2 * 60 * 1000).toISOString() }
    waitAgent.status.pending.push(waitingEntry)
    drainTimers()
    await flush()
    const waitingCard = findAll(renderTools(), node => node.props?.['data-pm-session'] === 's-wait2'
      && node.props?.['data-pm-lane-card'] !== undefined)[0]
    check('K72c', waitingCard !== undefined
      && findAll(waitingCard, node => node.props?.['data-pm-card-activity'] === 'waiting').length === 1
      && /waiting for your decision/.test(textOf(waitingCard)),
      textOf(waitingCard ?? {}).slice(0, 200))
    waitAgent.status.pending.splice(waitAgent.status.pending.indexOf(waitingEntry), 1)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
  }

  // ── structural UI pass: lane surfaces, member breakdown, header controls ──
  {
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const structTree = renderTools()
    const surfaces = stageColumns(structTree).map(column => ({
      stage: column.props['data-pm-stage'],
      surface: column.props['data-pm-lane-surface'],
      style: column.props.style,
    }))
    const structGrid = findAll(structTree, node => node.props?.['data-pm-stages'] !== undefined)[0]
    const structWrap = findAll(structTree, node => node.props?.['data-pm-stages-wrap'] !== undefined)[0]
    const gridColumns = String(structGrid?.props.style?.gridTemplateColumns ?? '')
    check('K165', surfaces.length === 5 && surfaces.every(entry => entry.surface === entry.stage)
      && surfaces.every(entry => entry.style?.minHeight === 0 && entry.style?.height === '100%'
        && String(entry.style?.border ?? '').includes('border-l1')
        && String(entry.style?.background ?? '').includes('bg-layer-1'))
      && structWrap?.props.style?.flex === 1 && structWrap.props.style?.minHeight === 0
      && structWrap.props.style?.overflowY === 'auto'
      && structGrid?.props.style?.height === '100%'
      && gridColumns.includes('minmax(200px, 0.9fr)')
      && gridColumns.includes('minmax(200px, 1.3fr)')
      && gridColumns.includes('minmax(200px, 1.2fr)')
      && structGrid?.props.style?.alignItems === 'stretch'
      && String(structWrap?.props.style?.overflowX) === 'auto',
      `grid=${gridColumns}`)
    const hintSpans = findAll(structTree, node => node.props?.['data-pm-stage-hint'] !== undefined)
    const orchHint = hintSpans[0]
    check('K166', hintSpans.length === 5
      && orchHint?.props['data-pm-stage-hint'] === 'intent · plan · route · summarize'
      && orchHint.props.title === orchHint.props['data-pm-stage-hint']
      && textOf(orchHint) === 'Orchestrate'
      && /intent · plan · route · summarize/.test(textOf(structTree)) === false,
      `hint=${JSON.stringify(orchHint?.props['data-pm-stage-hint'])}`)
    // Member breakdown: run/wait/idle counts replace the visible tutorial hint.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: {
      ORCHESTRATE: { state: 'idle', sessions: [] },
      EXECUTE: { state: 'running', sessions: [
        { sessionId: 's-run', title: 'Running session', state: 'running', origin: 'root' },
        { sessionId: 's-sub', title: 'Child', state: 'idle', origin: 'root' },
      ] },
      VALIDATE: { state: 'idle', sessions: [
        { sessionId: 's-wait2', title: 'Waiting session 2', state: 'idle', origin: 'root' },
      ] },
    } })] })
    drainTimers()
    await flush()
    const breakdownTree = renderTools()
    const membersOf = stage => findAll(stageColumn(breakdownTree, stage) ?? {},
      node => node.props?.['data-pm-stage-members'] !== undefined)[0]
    check('K167', textOf(membersOf('EXECUTE')) === '1 run · 1 idle'
      && textOf(membersOf('VALIDATE')) === '1 idle'
      && membersOf('ORCHESTRATE') === undefined,
      `exec=${JSON.stringify(textOf(membersOf('EXECUTE') ?? {}))} validate=${JSON.stringify(textOf(membersOf('VALIDATE') ?? {}))}`)
    // Primary advance: an idle live member makes Advance primary and counted.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const advanceButtons = findAll(renderTools(), node => node.props?.['data-pm-stage-advance'] !== undefined)
    const execAdvance = advanceButtons.find(node => node.props['data-pm-stage-advance'] === 'EXECUTE')
    const emptyAdvance = advanceButtons.find(node => node.props['data-pm-stage-advance'] === 'VALIDATE')
    check('K168', textOf(execAdvance) === 'Advance (1)' && execAdvance?.props.disabled === false
      && execAdvance?.props.style?.background === 'rgb(37, 99, 235)'
      && emptyAdvance?.props.disabled === true
      && emptyAdvance?.props.title === 'No members · recruit before advancing',
      `advance=${JSON.stringify(textOf(execAdvance ?? {}))} emptyTitle=${JSON.stringify(emptyAdvance?.props.title)}`)
    // Goal inline edit: the goal text opens a prefilled input.
    const goalTextOf = () => findAll(renderTools(), node => node.props?.['data-pm-pipeline-goal-text'] !== undefined)[0]
    goalTextOf().props.onClick()
    await flush()
    const goalInput = findAll(renderTools(), node => node.props?.['data-pm-pipeline-goal-input'] !== undefined)[0]
    goalInput.props.onKeyDown({ key: 'Enter', preventDefault() {} })
    await flush()
    check('K169', goalInput !== undefined && goalInput.props.value === 'Ship the pipeline'
      && goalTextOf() !== undefined && goalInput !== undefined,
      `goalInput=${JSON.stringify(goalInput?.props.value)}`)
    // Budget capsule: the compact mini-bar lives in the topbar; clicking the
    // capsule opens the budget drawer whose Save posts set_budget.
    const budgetChip = () => findAll(renderTools(), node => node.props?.['data-pm-pipeline-budget'] !== undefined)[0]
    const budgetBar = () => findAll(renderTools(), node => node.props?.['data-pm-budget-fill'] !== undefined)[0]
    const barBeforeEdit = budgetBar() !== undefined
    budgetChip().props.onClick()
    await flush()
    const budgetDrawer = findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
    const budgetEdit = findAll(renderTools(), node => node.props?.['data-pm-budget-edit'] === 'maxTurns')[0]
    budgetEdit.props.onChange({ target: { value: '7' } })
    await flush()
    const callsBeforeBudget = calls.length
    findAll(renderTools(), node => node.props?.['data-pm-budget-save'] !== undefined)[0].props.onClick()
    await flush()
    const budgetSaveCall = calls.slice(callsBeforeBudget).find(call => call.body.args?.action === 'set_budget')
    check('K170', budgetDrawer?.props['data-pm-inspector'] === 'budget'
      && barBeforeEdit && budgetEdit !== undefined
      && budgetSaveCall !== undefined
      && budgetSaveCall.body.args.uri === 'pm://dsh/pipeline/s-idle'
      && JSON.stringify(budgetSaveCall.body.args.args) === JSON.stringify({ maxTurns: 7, maxTokens: 0, maxToolCalls: 0, maxCost: 0 }),
      `${JSON.stringify(budgetSaveCall?.body.args)} drawer=${budgetDrawer?.props['data-pm-inspector']}`)
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    // Header stop-loss: pause/resume toggle on the same control.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const stopButton = () => findAll(renderTools(), node => node.props?.['data-pm-pipeline-pause'] !== undefined)[0]
    const callsBeforePause = calls.length
    await stopButton().props.onClick()
    await flush()
    const pauseCall = calls.slice(callsBeforePause).find(call => call.body.args?.action === 'pause')
    states.tools[0] = laneState({ pipelines: [pipelineOf({ paused: true })] })
    drainTimers()
    await flush()
    const resumeLabel = textOf(stopButton())
    const callsBeforeResume = calls.length
    await stopButton().props.onClick()
    await flush()
    const resumeCall = calls.slice(callsBeforeResume).find(call => call.body.args?.action === 'resume')
    check('K171', pauseCall !== undefined && resumeCall !== undefined
      && pauseCall.body.args.uri === 'pm://dsh/pipeline/s-idle'
      && JSON.stringify(pauseCall.body.args.args) === JSON.stringify({ reason: 'panel' })
      && resumeLabel === 'Resume'
      && JSON.stringify(resumeCall.body.args.args) === '{}',
      `pause=${JSON.stringify(pauseCall?.body.args)} resume=${JSON.stringify(resumeCall?.body.args)}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    // Terminate moved into the settings menu (archive action); emergency stop
    // stays in the topbar.
    const openSettings = async () => {
      findAll(renderTools(), node => node.props?.['data-pm-settings-toggle'] !== undefined)[0].props.onClick()
      await flush()
      return findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined)[0]
    }
    const terminateButton = () => findAll(renderTools(), node => node.props?.['data-pm-pipeline-terminate'] !== undefined)[0]
    await openSettings()
    const callsBeforeConfirm = calls.length
    terminateButton().props.onClick()
    await flush()
    const confirmLabel = textOf(terminateButton())
    const noCallOnFirstClick = calls.length === callsBeforeConfirm
    terminateButton().props.onClick()
    await flush()
    const terminateCall = calls.slice(callsBeforeConfirm).find(call => call.body.args?.action === 'terminate')
    states.tools[0] = laneState({ pipelines: [pipelineOf({ terminated: true })] })
    drainTimers()
    await flush()
    await openSettings()
    check('K172', noCallOnFirstClick && confirmLabel === 'Terminate again'
      && terminateCall?.body.args.uri === 'pm://dsh/pipeline/s-idle'
      && JSON.stringify(terminateCall.body.args.args) === JSON.stringify({ reason: 'panel' })
      && findAll(renderTools(), node => node.props?.['data-pm-pipeline-pause'] !== undefined).length === 0
      && terminateButton() === undefined,
      `confirm=${JSON.stringify(confirmLabel)} call=${JSON.stringify(terminateCall?.body.args)}`)
    findAll(renderTools(), node => node.props?.['data-pm-tools'] !== undefined)[0].props.onClick({ target: { closest: () => null } })
    await flush()
    // Empty pipe strip collapses to one compact bar.
    states.tools[0] = laneState({ pipes: [] })
    drainTimers()
    await flush()
    const emptyNotice = pipeNoticeOf(renderTools())
    const emptyDrawer = await openPipeDrawerShared()
    const emptyPipeTree = renderTools()
    const emptyPipeSection = findAll(emptyPipeTree, node => node.props?.['data-pm-pipe'] !== undefined)[0]
    const emptyPipeNote = findAll(emptyDrawer ?? {}, node => node.props?.['data-pm-pipe-empty'] !== undefined)[0]
    check('K173', emptyNotice !== undefined && emptyNotice.props['data-pm-pipe-count'] === '0'
      && emptyPipeNote !== undefined
      && /No messages between stages yet/.test(textOf(emptyPipeNote))
      && findAll(emptyPipeTree, node => node.props?.['data-pm-pipe-message'] !== undefined).length === 0,
      `count=${emptyNotice?.props['data-pm-pipe-count']} note=${JSON.stringify(textOf(emptyPipeNote ?? {}))}`)
    await closePipeDrawerShared()
    // Lane undelivered badge: per-stage count delivers the whole pipe.
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', count: 1, undelivered: 1, messages: [
      { seq: 1, from: 'ORCHESTRATE', to: 'EXECUTE', kind: 'info', text: 'handoff', at: timelineNow - 1000, delivered: false },
    ] }] })
    drainTimers()
    await flush()
    const laneUndelivered = findAll(renderTools(), node => node.props?.['data-pm-stage-undelivered'] !== undefined)[0]
    const callsBeforeLaneDeliver = calls.length
    await laneUndelivered.props.onClick()
    await flush()
    check('K174', laneUndelivered?.props['data-pm-stage-undelivered'] === '1'
      && textOf(laneUndelivered) === '1 undelivered'
      && calls.length === callsBeforeLaneDeliver + 1
      && bodyOf().args.uri === 'pm://dsh/pipe/s-idle' && bodyOf().args.action === 'deliver'
      && JSON.stringify(bodyOf().args.args) === '{}',
      `badge=${JSON.stringify(textOf(laneUndelivered ?? {}))} ${JSON.stringify(bodyOf().args)}`)
    // Contract empty slot: every assignable stage without a contract opens the
    // editor; TOOLS/HUMAN have no contract slot.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const contractEmptyTree = renderTools()
    const contractEmptyStages = findAll(contractEmptyTree, node => node.props?.['data-pm-stage-contract-empty'] !== undefined)
      .map(node => node.props['data-pm-stage-contract-empty'])
    const execContractEmpty = findAll(contractEmptyTree, node => node.props?.['data-pm-stage-contract-empty'] === 'EXECUTE')[0]
    execContractEmpty.props.onClick()
    await flush()
    const contractEmptyForm = findAll(renderTools(), node => node.props?.['data-pm-contract-form'] !== undefined)[0]
    button(contractEmptyForm, 'Cancel').props.onClick()
    await flush()
    check('K175', contractEmptyStages.join(',') === 'ORCHESTRATE,EXECUTE,VALIDATE'
      && textOf(execContractEmpty) === '+ Add stage contract'
      && contractEmptyForm?.props['data-pm-contract-form'] === 'EXECUTE'
      && findAll(renderTools(), node => node.props?.['data-pm-contract-form'] !== undefined).length === 0,
      `stages=${contractEmptyStages.join(',')}`)
    // TOOLS two-zone surface: servers zone stays visible when empty, TOOLS has
    // no provide action, and seeded servers keep their action buttons.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { TOOLS: { state: 'idle', active: [], servers: [] } } })] })
    drainTimers()
    await flush()
    const emptyToolsTree = renderTools()
    const toolsZone = findAll(emptyToolsTree, node => node.props?.['data-pm-tool-empty'] !== undefined)[0]
    const provideStages = findAll(emptyToolsTree, node => node.props?.['data-pm-stage-provide'] !== undefined)
      .map(node => node.props['data-pm-stage-provide'])
    const emptyCollapsed = toolsZone !== undefined && toolsZone.props['data-pm-tool-collapsed'] === '1'
      && /No services/.test(textOf(toolsZone))
      && findAll(emptyToolsTree, node => node.props?.['data-pm-tool-zone'] !== undefined).length === 0
      && provideStages.includes('TOOLS') === false
      && provideStages.includes('EXECUTE') && provideStages.includes('HUMAN')
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { TOOLS: {
      state: 'running', active: [], servers: [{ id: 'files', label: 'Files', state: 'ready' }],
    } } })] })
    drainTimers()
    await flush()
    const servedToolsTree = renderTools()
    const servedZones = findAll(servedToolsTree, node => node.props?.['data-pm-tool-zone'] !== undefined)
    check('K176', emptyCollapsed
      && servedZones.map(node => node.props['data-pm-tool-zone']).join(',') === 'servers,active'
      && findAll(servedToolsTree, node => node.props?.['data-pm-tool-server'] === 'files').length === 1
      && findAll(servedToolsTree, node => node.props?.['data-pm-tool-server-action'] === 'probe').length === 1
      && findAll(servedToolsTree, node => node.props?.['data-pm-tool-server-action'] === 'restart').length === 1,
      `provide=${provideStages.join(',')} collapsed=${emptyCollapsed} zones=${servedZones.length}`)
    // VALIDATE gate strip: round/last/auto row plus the two verdict buttons;
    // auto-advance off sends advance:false/recruit:false.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { VALIDATE: { state: 'running', sessions: [
      { sessionId: 's-wait2', title: 'Waiting session 2', state: 'running', origin: 'root' },
    ] } } })] })
    drainTimers()
    await flush()
    const gateTree = renderTools()
    const gateStrip = findAll(gateTree, node => node.props?.['data-pm-stage-gate'] !== undefined)[0]
    const gateAuto = findAll(gateStrip ?? {}, node => node.props?.['data-pm-stage-gate-auto'] !== undefined)[0]
    const autoWasChecked = gateAuto?.props.checked === true
    gateAuto.props.onChange({ target: { checked: false } })
    await flush()
    const callsBeforeGate = calls.length
    await findAll(renderTools(), node => node.props?.['data-pm-stage-sendback'] !== undefined)[0].props.onClick()
    await flush()
    const gateCall = calls.at(-1)
    const gateCheckbox = () => findAll(renderTools(), node => node.props?.['data-pm-stage-gate-auto'] !== undefined)[0]
    gateCheckbox().props.onChange({ target: { checked: true } })
    await flush()
    check('K177', gateStrip !== undefined
      && findAll(gateStrip, node => node.props?.['data-pm-stage-gate-round'] !== undefined).length === 1
      && findAll(gateStrip, node => node.props?.['data-pm-stage-gate-last'] !== undefined).length === 1
      && autoWasChecked
      && findAll(gateTree, node => node.props?.['data-pm-stage-pass'] !== undefined).length === 1
      && findAll(gateTree, node => node.props?.['data-pm-stage-sendback'] !== undefined).length === 1
      && calls.length === callsBeforeGate + 1
      && gateCall.body.args.uri === 'pm://dsh/stage/s-idle%3AVALIDATE'
      && JSON.stringify(gateCall.body.args.args) === JSON.stringify({ verdict: 'send_back', advance: false, recruit: false }),
      `${JSON.stringify(gateCall.body.args)}`)
    // Retired members read as archived cards: dashed border + data attribute.
    const structRetiredItems = [...items, { id: 's-old', status: { lane: 'IDLE', title: 'Old', origin: 'root', queue: {} } }]
    states.tools[0] = laneState({ items: structRetiredItems, total: structRetiredItems.length,
      pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [
        { sessionId: 's-old', title: 'Old', state: 'idle', live: false },
        { sessionId: 's-run', title: 'Running session', state: 'running' },
      ] } } })] })
    drainTimers()
    await flush()
    const retiredTree = renderTools()
    const retiredCardNode = findAll(retiredTree, node => node.props?.['data-pm-session'] === 's-old'
      && node.props?.['data-pm-lane-card'] !== undefined)[0]
    const liveCardNode = findAll(retiredTree, node => node.props?.['data-pm-session'] === 's-run'
      && node.props?.['data-pm-lane-card'] !== undefined)[0]
    check('K178', retiredCardNode?.props['data-pm-card-retired'] === '1'
      && retiredCardNode?.props.style?.borderStyle === 'dashed'
      && liveCardNode !== undefined && liveCardNode.props['data-pm-card-retired'] === undefined,
      `retired=${retiredCardNode?.props['data-pm-card-retired']} live=${liveCardNode?.props['data-pm-card-retired']}`)
    // Empty stage slot offers an assign action that opens the picker.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'idle', sessions: [] },
      VALIDATE: { state: 'idle', sessions: [] },
    } })] })
    drainTimers()
    await flush()
    const emptySlotTree = renderTools()
    const emptySlot = findAll(emptySlotTree, node => node.props?.['data-pm-stage-empty'] !== undefined)[0]
    // Member management moved into the member header; the empty slot is copy only.
    const emptyAssign = findAll(emptySlotTree, node => node.props?.['data-pm-stage-empty-assign'] !== undefined)[0]
    const menuBeforeOpen = findAll(emptySlotTree, node => node.props?.['data-pm-stage-assign'] !== undefined).length
    findAll(emptySlotTree, node => node.props?.['data-pm-stage-member-menu'] === 'EXECUTE')[0].props.onClick({ stopPropagation() {} })
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-stage-assign'] === 'EXECUTE')[0].props.onClick()
    await flush()
    const slotPicker = findAll(renderTools(), node => node.props?.['data-pm-stage-assign-picker'] !== undefined)[0]
    findAll(renderTools(), node => node.props?.['data-pm-stage-member-menu'] === 'EXECUTE')[0].props.onClick({ stopPropagation() {} })
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-stage-assign'] === 'EXECUTE')[0].props.onClick()
    await flush()
    check('K179', emptySlot?.props['data-pm-stage-empty'] === 'EXECUTE'
      && /No executor assigned/.test(textOf(emptySlot))
      && /Subagents auto-mount/.test(textOf(emptySlot))
      && emptyAssign === undefined && menuBeforeOpen === 0
      && slotPicker?.props['data-pm-stage-assign-picker'] === 'EXECUTE'
      && findAll(renderTools(), node => node.props?.['data-pm-stage-assign-picker'] !== undefined).length === 0,
      `slot=${emptySlot?.props['data-pm-stage-empty']} picker=${slotPicker?.props['data-pm-stage-assign-picker']}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
  }

  // ── P1b: a dispatched goal stays inspectable from the empty lane slot ────
  {
    const dispatchedGoal = '梳理发布清单：把三段计划拆成可验收的步骤'
    states.tools[0] = laneState({ pipelines: [pipelineOf({
      goal: dispatchedGoal,
      goalDispatchedAt: timelineNow - 500,
      stages: { EXECUTE: { state: 'idle', sessions: [] }, VALIDATE: { state: 'idle', sessions: [] } },
    })] })
    drainTimers()
    await flush()
    const goalView = renderTools()
    const goalSlot = findAll(goalView, node => node.props?.['data-pm-stage-empty'] === 'EXECUTE')[0]
    const goalNode = findAll(goalSlot ?? {}, node => node.props?.['data-pm-stage-goal'] === 'EXECUTE')[0]
    check('K179b', goalSlot?.props['data-pm-stage-goal-visible'] === '1'
      && goalNode !== undefined && textOf(goalNode).includes(dispatchedGoal)
      && findAll(goalSlot, node => node.props?.['data-pm-stage-goal-open'] === 'EXECUTE').length === 1
      && !/Subagents auto-mount/.test(textOf(goalSlot)),
      `visible=${goalSlot?.props['data-pm-stage-goal-visible']} text=${String(textOf(goalSlot ?? {})).slice(0, 48)}`)
    // The goal button opens the config drawer where the goal can be edited.
    findAll(goalView, node => node.props?.['data-pm-stage-goal-open'] === 'EXECUTE')[0].props.onClick({ stopPropagation() {} })
    await flush()
    const configView = renderTools()
    // Effects are not executed by this harness, so the goal editor's local
    // draft stays at its mount value; the drawer summary carries the live goal.
    check('K179c', findAll(configView, node => node.props?.['data-pm-config-detail'] !== undefined).length === 1
      && findAll(configView, node => node.props?.['data-pm-config-summary-goal'] !== undefined)
        .some(node => textOf(node).includes(dispatchedGoal))
      && findAll(configView, node => node.props?.['data-pm-config-goal-save'] !== undefined).length === 1,
      `inspector=${findAll(configView, node => node.props?.['data-pm-inspector'] !== undefined).map(node => node.props['data-pm-inspector']).join(',')} detail=${findAll(configView, node => node.props?.['data-pm-config-detail'] !== undefined).length} goal=${String(findAll(configView, node => node.props?.['data-pm-config-goal'] !== undefined)[0]?.props.value).slice(0, 20)}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
  }

  // ── P2: blocking-lane alert, card lane pulses, root-card activity ─────────
  {
    const alertAskedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString()
    const alertApprovals = [
      { id: 'apr-alert', kind: 'tool', state: 'pending', session: 's-run', toolName: 'bash', askedAt: alertAskedAt },
    ]
    states.tools[0] = laneState({ approvals: alertApprovals, pipelines: [pipelineOf({ stages: {
      HUMAN: { state: 'waiting', pending: [{ id: 'apr-alert', session: 's-run', kind: 'tool', askedAt: alertAskedAt }], artifacts: [] },
    } })] })
    drainTimers()
    await flush()
    const alertHuman = stageColumn(renderTools(), 'HUMAN')
    check('K180', alertHuman?.props['data-pm-lane-alert'] === '1'
      && String(alertHuman.props.className ?? '').includes('pmv2-lane-alert')
      && String(alertHuman.props.style?.border ?? '').includes('state-warn-primary')
      && findAll(renderTools(), node => node.props?.['data-pm-lane-alert'] !== undefined).length === 1,
      `alert=${alertHuman?.props['data-pm-lane-alert']} border=${alertHuman?.props.style?.border}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    check('K181', findAll(renderTools(), node => node.props?.['data-pm-lane-alert'] !== undefined).length === 0
      && !String(stageColumn(renderTools(), 'HUMAN')?.props.className ?? '').includes('pmv2-lane-alert'),
      'no lane alert without pending decisions')
    // Card lane pulses: APPROVE gets the waiting pulse, RUN the run pulse,
    // IDLE stays quiet.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'waiting', sessions: [
      { sessionId: 's-wait2', title: 'Waiting session 2', state: 'waiting', origin: 'root' },
      { sessionId: 's-run', title: 'Running session', state: 'running', origin: 'root' },
    ] } } })] })
    drainTimers()
    await flush()
    const laneTree = renderTools()
    const cardDotOf = id => {
      const card = findAll(laneTree, node => node.props?.['data-pm-session'] === id
        && node.props?.['data-pm-lane-card'] !== undefined)[0]
      return findAll(card ?? {}, node => node.props?.['data-pm-card-lane'] !== undefined)[0]
    }
    const waitingDot = cardDotOf('s-wait2')
    const runDot = cardDotOf('s-run')
    const idleDot = cardDotOf('s-idle')
    check('K182', waitingDot?.props['data-pm-card-lane'] === 'APPROVE'
      && String(waitingDot.props.className ?? '').includes('pmv2-dot-waiting')
      && String(waitingDot.props.className ?? '').includes('pmv2-dot-run') === false
      && waitingDot.props.style?.background === 'var(--dsw-alias-state-warn-primary)',
      `waitingLane=${waitingDot?.props['data-pm-card-lane']} class=${waitingDot?.props.className}`)
    check('K183', runDot?.props['data-pm-card-lane'] === 'RUN'
      && String(runDot.props.className ?? '').includes('pmv2-dot-run')
      && runDot.props.style?.background === 'var(--dsw-alias-state-business-primary)'
      && idleDot?.props['data-pm-card-lane'] === 'IDLE'
      && idleDot.props.className === undefined,
      `run=${runDot?.props.className} idle=${idleDot?.props.className}`)
    // The ORCHESTRATE last-advance line moved inside the root session card.
    const cardAdvancedAt = Date.now() - 2 * 60 * 1000
    states.tools[0] = laneState({ pipelines: [pipelineOf({ lastAdvancedAt: cardAdvancedAt })] })
    drainTimers()
    await flush()
    const rootCard = findAll(renderTools(), node => node.props?.['data-pm-session'] === 's-idle'
      && node.props?.['data-pm-lane-card'] !== undefined)[0]
    const cardAdvance = findAll(rootCard ?? {}, node => node.props?.['data-pm-stage-last-advance'] !== undefined)[0]
    check('K184', rootCard !== undefined && cardAdvance !== undefined
      && cardAdvance.props['data-pm-stage-last-advance'] === String(cardAdvancedAt)
      && /last advance 2min/.test(textOf(cardAdvance))
      && findAll(renderTools(), node => node.props?.['data-pm-stage-last-advance'] !== undefined).length === 1,
      `attr=${cardAdvance?.props['data-pm-stage-last-advance']} text=${JSON.stringify(textOf(cardAdvance ?? {}))}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
  }

  // ── host hardening: pipe overflow, VALIDATE policy, call budget, retry ─────
  {
    // Pipe-ring overflow chip reports evictions/rejections and the last reason.
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', count: 0, undelivered: 0, messages: [],
      overflow: { evicted: 1, rejected: 2, lastReason: 'the ring was full' } }] })
    drainTimers()
    await flush()
    const overflowDrawer = await openPipeDrawerShared()
    const overflowChip = findAll(overflowDrawer ?? {}, node => node.props?.['data-pm-pipe-overflow'] !== undefined)[0]
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', count: 0, undelivered: 0, messages: [],
      overflow: { evicted: 0, rejected: 0 } }] })
    drainTimers()
    await flush()
    const quietDrawer = await openPipeDrawerShared()
    check('K188', overflowChip !== undefined && overflowChip.props['data-pm-pipe-overflow'] === '1/2'
      && overflowChip.props.title === 'the ring was full'
      && textOf(overflowChip) === 'ring 1 evict / 2 reject'
      && findAll(quietDrawer ?? {}, node => node.props?.['data-pm-pipe-overflow'] !== undefined).length === 0,
      `chip=${overflowChip?.props['data-pm-pipe-overflow']} reason=${JSON.stringify(overflowChip?.props.title)}`)
    await closePipeDrawerShared()
    // VALIDATE execution policy preset chip lives inside the gate strip.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stagePolicies: { VALIDATE: { preset: 'read-only' } } })] })
    drainTimers()
    await flush()
    const policyTree = renderTools()
    const gateStrip = findAll(stageColumn(policyTree, 'VALIDATE') ?? {}, node => node.props?.['data-pm-stage-gate'] !== undefined)[0]
    const policyChip = findAll(gateStrip ?? {}, node => node.props?.['data-pm-stage-policy'] !== undefined)[0]
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const emptyPolicy = findAll(renderTools(), node => node.props?.['data-pm-stage-policy'] !== undefined)[0]
    check('K189', policyChip !== undefined && policyChip.props['data-pm-stage-policy'] === 'read-only'
      && policyChip.props['data-pm-stage-policy-edit'] === '1'
      && /preset: read-only/.test(textOf(policyChip))
      && /^Stage execution policy pinned/.test(String(policyChip.props.title))
      && emptyPolicy?.props['data-pm-stage-policy'] === 'none' && /preset: none/.test(textOf(emptyPolicy)),
      `policy=${JSON.stringify(textOf(policyChip ?? {}))} title=${JSON.stringify(policyChip?.props.title)}`)
    // Inline VALIDATE preset editor: the gate strip always offers the editor,
    // prefilled from stagePolicies, saving/clearing through set_policy.
    const policyEditOf = () => findAll(renderTools(), node => node.props?.['data-pm-stage-policy-edit'] !== undefined)[0]
    const policyInputOf = () => findAll(renderTools(), node => node.props?.['data-pm-stage-policy-input'] !== undefined)[0]
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stagePolicies: { VALIDATE: { preset: 'read-only' } } })] })
    drainTimers()
    await flush()
    const policyEditButton = policyEditOf()
    policyEditButton.props.onClick()
    await flush()
    check('K192', policyEditButton !== undefined && /preset: read-only/.test(textOf(policyEditButton))
      && /^Stage execution policy pinned/.test(String(policyEditButton.props.title))
      && policyInputOf()?.props.value === 'read-only'
      && findAll(renderTools(), node => node.props?.['data-pm-stage-policy-save'] !== undefined).length === 1
      && findAll(renderTools(), node => node.props?.['data-pm-stage-policy-clear'] !== undefined).length === 1,
      `edit=${JSON.stringify(textOf(policyEditButton ?? {}))} prefill=${JSON.stringify(policyInputOf()?.props.value)}`)
    // Save posts set_policy with the typed preset and closes the editor.
    policyInputOf().props.onChange({ target: { value: 'ro' } })
    const callsBeforePolicySave = calls.length
    await findAll(renderTools(), node => node.props?.['data-pm-stage-policy-save'] !== undefined)[0].props.onClick()
    await flush()
    check('K192a', calls.length === callsBeforePolicySave + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/pipeline/s-idle' && bodyOf().args.action === 'set_policy'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ stage: 'VALIDATE', preset: 'ro' })
      && policyInputOf() === undefined,
      `${JSON.stringify(bodyOf().args)} editor=${policyInputOf() !== undefined}`)
    // An unseeded pipeline opens an empty editor; Enter also saves.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    policyEditOf().props.onClick()
    await flush()
    const emptyPolicyInput = policyInputOf()
    emptyPolicyInput.props.onChange({ target: { value: 'ro2' } })
    const callsBeforePolicyEnter = calls.length
    policyInputOf().props.onKeyDown({ key: 'Enter', preventDefault() {} })
    await flush()
    check('K192b', emptyPolicyInput?.props.value === '' && policyInputOf() === undefined
      && calls.length === callsBeforePolicyEnter + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/pipeline/s-idle' && bodyOf().args.action === 'set_policy'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ stage: 'VALIDATE', preset: 'ro2' }),
      `${JSON.stringify(bodyOf().args)}`)
    // Clear posts set_policy {stage, clear:true} and closes the editor.
    policyEditOf().props.onClick()
    await flush()
    const callsBeforePolicyClear = calls.length
    await findAll(renderTools(), node => node.props?.['data-pm-stage-policy-clear'] !== undefined)[0].props.onClick()
    await flush()
    check('K192c', calls.length === callsBeforePolicyClear + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/pipeline/s-idle' && bodyOf().args.action === 'set_policy'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ stage: 'VALIDATE', clear: true })
      && policyInputOf() === undefined,
      `${JSON.stringify(bodyOf().args)}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    // Budget text appends the tool-call budget only when maxToolCalls is set.
    states.tools[0] = laneState({ pipelines: [pipelineOf({
      budget: { maxTurns: 5, maxTokens: 0, turnsUsed: 1, maxToolCalls: 20, toolCallsUsed: 3 },
    })] })
    drainTimers()
    await flush()
    const callsBudget = findAll(renderTools(), node => node.props?.['data-pm-pipeline-budget'] !== undefined)[0]
    const callsBudgetText = String(callsBudget?.props.title)
    states.tools[0] = laneState({ pipelines: [pipelineOf({
      budget: { maxTurns: 5, maxTokens: 0, turnsUsed: 1 },
    })] })
    drainTimers()
    await flush()
    const plainBudgetText = String(findAll(renderTools(), node => node.props?.['data-pm-pipeline-budget'] !== undefined)[0]?.props.title)
    check('K190', /1\/5 turns/.test(callsBudgetText) && /3\/20 calls/.test(callsBudgetText)
      && /1\/5 turns/.test(plainBudgetText) && /calls/.test(plainBudgetText) === false
      && /tok/.test(plainBudgetText) === false,
      `withTools=${JSON.stringify(callsBudgetText)} plain=${JSON.stringify(plainBudgetText)}`)
    // A pending (refused) advance flips the advance tooltip to retry wording.
    states.tools[0] = laneState({ pipelines: [pipelineOf({
      pendingAdvance: { stage: 'EXECUTE', text: '', attempts: 2, at: Date.now(), lastError: 'busy' },
    })] })
    drainTimers()
    await flush()
    const retryAdvance = findAll(renderTools(), node => node.props?.['data-pm-stage-advance'] === 'EXECUTE')[0]
    const otherAdvance = findAll(renderTools(), node => node.props?.['data-pm-stage-advance'] === 'ORCHESTRATE')[0]
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const plainAdvance = findAll(renderTools(), node => node.props?.['data-pm-stage-advance'] === 'EXECUTE')[0]
    check('K191', /retrying \(attempt 2\)/.test(String(retryAdvance?.props.title))
      && /retrying \(attempt/.test(String(otherAdvance?.props.title)) === false
      && /retrying \(attempt/.test(String(plainAdvance?.props.title)) === false
      && /live idle member/.test(String(plainAdvance?.props.title)),
      `retry=${JSON.stringify(retryAdvance?.props.title)} other=${JSON.stringify(otherAdvance?.props.title)} plain=${JSON.stringify(plainAdvance?.props.title)}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
  }

  // ── workspace split: nav workspaces, scoped nav, new-session, fallback ────
  {
    const wsPipeline = (overrides = {}) => pipelineOf({
      workspaceId: 'ws-a', workspaceTitle: '插件开发', workspacePath: '/opt/dsh/Basic', workspaceOrder: 1,
      ...overrides,
    })
    const workspacePipelines = () => [
      wsPipeline({ rootSessionId: 's-idle', title: 'Idle', goal: 'A goal' }),
      wsPipeline({ rootSessionId: 's-run', title: 'Runner' }),
      wsPipeline({ rootSessionId: 's-wait', title: 'Docs', workspaceId: 'ws-b', workspaceTitle: '文档', workspacePath: '/opt/dsh/docs', workspaceOrder: 2 }),
    ]
    const seedWorkspaces = () => { states.tools[0] = laneState({ pipelines: workspacePipelines() }) }
    const navToggle = () => findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0]
    const navPanel = () => findAll(renderTools(), node => node.props?.['data-pm-nav-panel'] !== undefined)[0]
    const openNav = async () => {
      navToggle().props.onClick({ stopPropagation() {} })
      await flush()
      return navPanel()
    }
    const closeNav = async () => {
      if (navPanel() !== undefined) { navToggle().props.onClick({ stopPropagation() {} }); await flush() }
    }
    const workspaceTabs = () => findAll(renderTools(), node => node.props?.['data-pm-workspace-tab'] !== undefined)
    const currentRoot = () => findAll(renderTools(), node => node.props?.['data-pm-pipeline'] !== undefined)[0]?.props['data-pm-pipeline']
    const navPipelines = () => findAll(renderTools(), node => node.props?.['data-pm-nav-pipeline'] !== undefined)
    seedWorkspaces()
    drainTimers()
    await flush()
    await openNav()
    const tabs = workspaceTabs()
    const allTabLabel = textOf(tabs[0] ?? {})
    check('K193', navPanel()?.props['data-pm-nav-panel'] === 'open'
      && tabs.map(node => node.props['data-pm-workspace-tab']).join(',') === 'all,ws-a,ws-b'
      && tabs[0].props['aria-pressed'] === true
      && tabs[1].props['aria-pressed'] === false
      && textOf(tabs[1]) === '插件开发 · 2' && textOf(tabs[2]) === '文档 · 1'
      && /^(All workspaces|pipeline\.workspaceAll) · 3$/.test(allTabLabel)
      && findAll(renderTools(), node => node.props?.['data-pm-workspace-tabs'] !== undefined).length === 1,
      `tabs=${JSON.stringify(tabs.map(textOf))} allLabel=${JSON.stringify(allTabLabel)}`)
    await closeNav()
    // A single workspace (or pipelines without workspace fields) hides the tabs.
    states.tools[0] = laneState({ pipelines: [
      wsPipeline({ rootSessionId: 's-idle', title: 'Idle' }),
      wsPipeline({ rootSessionId: 's-run', title: 'Runner' }),
    ] })
    drainTimers()
    await flush()
    await openNav()
    const singleWorkspaceTabs = workspaceTabs().length
    await closeNav()
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    await openNav()
    check('K193b', singleWorkspaceTabs === 0 && workspaceTabs().length === 0,
      `single=${singleWorkspaceTabs} bare=${workspaceTabs().length}`)
    await closeNav()
    // Filtering a workspace scopes the nav pipelines and the board.
    seedWorkspaces()
    drainTimers()
    await flush()
    await openNav()
    workspaceTabs().find(node => node.props['data-pm-workspace-tab'] === 'ws-a').props.onClick()
    await flush()
    const filteredTree = renderTools()
    const filteredTabs = findAll(filteredTree, node => node.props?.['data-pm-workspace-tab'] !== undefined)
    const filteredNav = findAll(filteredTree, node => node.props?.['data-pm-nav-pipeline'] !== undefined).map(node => node.props['data-pm-nav-pipeline'])
    const filteredRoot = findAll(filteredTree, node => node.props?.['data-pm-pipeline'] !== undefined)[0]?.props['data-pm-pipeline']
    const filteredPipe = findAll(filteredTree, node => node.props?.['data-pm-pipe'] !== undefined)[0]?.props['data-pm-pipe']
    filteredTabs.find(node => node.props['data-pm-workspace-tab'] === 'all').props.onClick()
    await flush()
    const restoredNav = findAll(renderTools(), node => node.props?.['data-pm-nav-pipeline'] !== undefined).map(node => node.props['data-pm-nav-pipeline'])
    check('K194', filteredTabs.find(node => node.props['data-pm-workspace-tab'] === 'ws-a').props['aria-pressed'] === true
      && filteredTabs.find(node => node.props['data-pm-workspace-tab'] === 'all').props['aria-pressed'] === false
      && filteredNav.join(',') === 's-idle,s-run'
      && filteredRoot === 's-idle' && filteredPipe === 's-idle'
      && restoredNav.length === 3,
      `nav=${filteredNav.join(',')} root=${filteredRoot}`)
    await closeNav()
    // Nav pipeline labels stay short session labels in every filter.
    seedWorkspaces()
    drainTimers()
    await flush()
    await openNav()
    const navLabelOf = node => [node.props['data-pm-nav-title'], node.props['data-pm-nav-short-id'], node.props['data-pm-nav-workspace-badge'] ?? ''].join('|')
    const allNavLabels = navPipelines().map(navLabelOf)
    workspaceTabs().find(node => node.props['data-pm-workspace-tab'] === 'ws-a').props.onClick()
    await flush()
    const scopedNavLabels = findAll(renderTools(), node => node.props?.['data-pm-nav-pipeline'] !== undefined).map(navLabelOf)
    check('K195', allNavLabels.join(',') === 'Idle|sidle|插件开发,Runner|srun|插件开发,Docs|swait|文档'
      && scopedNavLabels.join(',') === 'Idle|sidle|,Runner|srun|',
      `all=${JSON.stringify(allNavLabels)} scoped=${JSON.stringify(scopedNavLabels)}`)
    // New session is scoped to the selected workspace tab.
    await closeNav()
    seedWorkspaces()
    drainTimers()
    await flush()
    await openNav()
    workspaceTabs().find(node => node.props['data-pm-workspace-tab'] === 'ws-a').props.onClick()
    await flush()
    await closeNav()
    const openActionsMenu = async () => {
      findAll(renderTools(), node => node.props?.['data-pm-actions-toggle'] !== undefined)[0].props.onClick()
      await flush()
      return findAll(renderTools(), node => node.props?.['data-pm-actions-menu'] !== undefined)[0]
    }
    let createdMenu = await openActionsMenu()
    findAll(createdMenu, node => node.props?.['data-pm-action'] === 'new-session')[0].props.onClick()
    await flush()
    const scopedStart = startedSessions.at(-1)
    await openNav()
    workspaceTabs().find(node => node.props['data-pm-workspace-tab'] === 'all').props.onClick()
    await flush()
    await closeNav()
    createdMenu = await openActionsMenu()
    findAll(createdMenu, node => node.props?.['data-pm-action'] === 'new-session')[0].props.onClick()
    await flush()
    check('K196', scopedStart === 'ws-a' && startedSessions.at(-1) === undefined,
      `scoped=${JSON.stringify(scopedStart)} all=${JSON.stringify(startedSessions.at(-1))}`)
    // A root override from another workspace falls back to the clicked one.
    seedWorkspaces()
    drainTimers()
    await flush()
    await openNav()
    navPipelines().find(node => node.props['data-pm-nav-pipeline'] === 's-wait').props.onClick()
    await flush()
    const overrideRoot = currentRoot()
    await openNav()
    workspaceTabs().find(node => node.props['data-pm-workspace-tab'] === 'ws-a').props.onClick()
    await flush()
    const fallbackTree = renderTools()
    check('K197', overrideRoot === 's-wait' && currentRoot() === 's-idle'
      && stageColumns(fallbackTree).length === 5
      && findAll(fallbackTree, node => node.props?.['data-pm-workspace-tab'] === 'ws-a')[0]?.props['aria-pressed'] === true,
      `override=${overrideRoot} fallback=${currentRoot()}`)
    await closeNav()
    // Pipelines without workspace fields group under the Unassigned bucket.
    states.tools[0] = laneState({ pipelines: [
      wsPipeline({ rootSessionId: 's-idle', title: 'Idle' }),
      pipelineOf({ rootSessionId: 's-run', title: 'Bare' }),
    ] })
    drainTimers()
    await flush()
    await openNav()
    const unassignedTabs = workspaceTabs()
    const unassignedTab = unassignedTabs.find(node => /nassigned/.test(textOf(node)))
    check('K197b', unassignedTabs.length === 3 && unassignedTab !== undefined
      && /^(Unassigned workspace|pipeline\.workspaceUnassigned) · 1$/.test(textOf(unassignedTab)),
      `tabs=${JSON.stringify(unassignedTabs.map(textOf))}`)
    unassignedTab.props.onClick()
    await flush()
    const unassignedTree = renderTools()
    const unassignedRoot = findAll(unassignedTree, node => node.props?.['data-pm-pipeline'] !== undefined)[0]?.props['data-pm-pipeline']
    check('K197c', unassignedRoot === 's-run'
      && findAll(unassignedTree, node => node.props?.['data-pm-workspace-tab'] === 'unassigned')[0]?.props['aria-pressed'] === true,
      `root=${unassignedRoot}`)
    workspaceTabs().find(node => node.props['data-pm-workspace-tab'] === 'all').props.onClick()
    await flush()
    await closeNav()
    states.tools[0] = laneState()
    drainTimers()
    await flush()
  }

  // ── P0/P1/P2 revision: budget units, member heads, framed zones, cards ─────
  {
    // Budget units stay separate; the ratio bar reflects the fullest meter.
    const budgetOf = overrides => laneState({ pipelines: [pipelineOf({ budget: overrides })] })
    const barOf = tree => findAll(tree, node => node.props?.['data-pm-budget-ratio'] !== undefined)[0]
    const fillOf = capsule => findAll(capsule ?? {}, node => node.props?.['data-pm-budget-fill'] !== undefined)[0]
    states.tools[0] = budgetOf({ maxTurns: 120000, maxTokens: 120000, turnsUsed: 0, tokensUsed: 38700 })
    drainTimers()
    await flush()
    const budgetTree = renderTools()
    const budgetChip = findAll(budgetTree, node => node.props?.['data-pm-pipeline-budget'] !== undefined)[0]
    const budgetText = String(budgetChip?.props.title)
    const ratioBar = barOf(budgetTree)
    const ratioFill = fillOf(ratioBar)
    states.tools[0] = budgetOf({ maxTurns: 120000, maxTokens: 120000, turnsUsed: 0, tokensUsed: 96000 })
    drainTimers()
    await flush()
    const warnFill = fillOf(barOf(renderTools()))
    states.tools[0] = budgetOf({ maxTurns: 120000, maxTokens: 120000, turnsUsed: 0, tokensUsed: 114000 })
    drainTimers()
    await flush()
    const errorFill = fillOf(barOf(renderTools()))
    states.tools[0] = budgetOf({ maxTurns: 0, maxTokens: 0, turnsUsed: 0, tokensUsed: 0 })
    drainTimers()
    await flush()
    check('K198', /0\/120000 turns/.test(budgetText) && /38\.7k\/120(\.0)?k fresh/.test(budgetText)
      && ratioBar?.props['data-pm-budget-ratio'] === '32'
      && ratioFill?.props.style?.width === '32%'
      && String(warnFill?.props.style?.background).includes('state-warn-primary')
      && String(errorFill?.props.style?.background).includes('state-error-primary')
      && barOf(renderTools())?.props['data-pm-budget-ratio'] === '0',
      `text=${JSON.stringify(budgetText)} ratio=${ratioBar?.props['data-pm-budget-ratio']} fill=${ratioFill?.props.style?.width} warn=${warnFill?.props.style?.background} error=${errorFill?.props.style?.background}`)
    // The primary advance action keeps the fixed high-contrast pair.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const primaryAdvance = findAll(renderTools(), node => node.props?.['data-pm-stage-advance'] === 'EXECUTE')[0]
    check('K199', primaryAdvance?.props.style?.background === 'rgb(37, 99, 235)'
      && primaryAdvance?.props.style?.color === 'rgb(255, 255, 255)'
      && primaryAdvance?.props.style?.fontWeight === 600,
      `style=${JSON.stringify(primaryAdvance?.props.style)}`)
    // Member management lives in a member header; the action row keeps only
    // advance/provide.
    const memberHeadOf = (tree, stage) => findAll(tree, node => node.props?.['data-pm-member-head'] === stage)[0]
    const openMemberMenu = async stage => {
      findAll(renderTools(), node => node.props?.['data-pm-stage-member-menu'] === stage)[0].props.onClick({ stopPropagation() {} })
      await flush()
    }
    const memberTree = renderTools()
    const execHead = memberHeadOf(memberTree, 'EXECUTE')
    const orchHead = memberHeadOf(memberTree, 'ORCHESTRATE')
    const validateHead = memberHeadOf(memberTree, 'VALIDATE')
    const menuNodes = findAll(memberTree, node => node.props?.['data-pm-stage-member-menu'] !== undefined)
    const assignNodes = findAll(memberTree, node => node.props?.['data-pm-stage-assign'] !== undefined)
    const recruitNodes = findAll(memberTree, node => node.props?.['data-pm-stage-recruit'] !== undefined)
    await openMemberMenu('EXECUTE')
    const execMenuAssign = findAll(renderTools(), node => node.props?.['data-pm-stage-assign'] === 'EXECUTE')
    const execMenuRecruit = findAll(renderTools(), node => node.props?.['data-pm-stage-recruit'] === 'EXECUTE')
    await openMemberMenu('VALIDATE')
    const validateMenuRecruit = findAll(renderTools(), node => node.props?.['data-pm-stage-recruit'] === 'VALIDATE')
    await openMemberMenu('VALIDATE')
    check('K200', execHead !== undefined && /Members · 2/.test(textOf(execHead))
      && orchHead !== undefined && /Members · 1/.test(textOf(orchHead))
      && menuNodes.map(node => node.props['data-pm-stage-member-menu']).join(',') === 'ORCHESTRATE,EXECUTE,VALIDATE'
      && assignNodes.length === 0 && recruitNodes.length === 0
      && execMenuAssign.length === 1 && execMenuRecruit.length === 0
      && validateMenuRecruit.length === 1
      && /^\+/.test(textOf(menuNodes[1])),
      `execHead=${JSON.stringify(textOf(execHead ?? {}))} menus=${menuNodes.length} assign=${assignNodes.length} recruit=${recruitNodes.length}`)
    // Column ordering: contract strip -> member header -> members -> gate.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { VALIDATE: { state: 'running', sessions: [
      { sessionId: 's-wait2', title: 'Waiting session 2', state: 'idle', origin: 'root' },
    ] } } })] })
    drainTimers()
    await flush()
    const orderTree = renderTools()
    const orderOf = (column, predicate) => findAll(column ?? {}, () => true).findIndex(predicate)
    const lastIndexOf = (column, predicate) => {
      const nodes = findAll(column ?? {}, () => true)
      for (let index = nodes.length - 1; index >= 0; index -= 1) if (predicate(nodes[index])) return index
      return -1
    }
    const validateColumn = stageColumn(orderTree, 'VALIDATE')
    const validateContract = orderOf(validateColumn, node => node.props?.['data-pm-stage-contract-empty'] !== undefined
      || node.props?.['data-pm-stage-contract-summary'] !== undefined)
    const validateHeadIndex = orderOf(validateColumn, node => node.props?.['data-pm-member-head'] !== undefined)
    const validateMemberLast = lastIndexOf(validateColumn, node => node.props?.['data-pm-lane-card'] !== undefined
      || node.props?.['data-pm-stage-empty'] !== undefined)
    const validateGate = orderOf(validateColumn, node => node.props?.['data-pm-stage-gate'] !== undefined)
    const execColumn = stageColumn(orderTree, 'EXECUTE')
    const execContract = orderOf(execColumn, node => node.props?.['data-pm-stage-contract-empty'] !== undefined
      || node.props?.['data-pm-stage-contract-summary'] !== undefined)
    const execHeadIndex = orderOf(execColumn, node => node.props?.['data-pm-member-head'] !== undefined)
    check('K201', validateContract >= 0 && validateContract < validateHeadIndex
      && validateHeadIndex < validateMemberLast && validateMemberLast < validateGate
      && findAll(execColumn ?? {}, node => node.props?.['data-pm-stage-gate'] !== undefined).length === 0
      && execContract >= 0 && execContract < execHeadIndex,
      `validate=${[validateContract, validateHeadIndex, validateMemberLast, validateGate].join(',')} exec=${[execContract, execHeadIndex].join(',')}`)
    // Framed derived zones: TOOLS servers/active and HUMAN pending/artifacts.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const zoneTree = renderTools()
    const toolZones = findAll(zoneTree, node => node.props?.['data-pm-tool-zone'] !== undefined)
    const humanZones = findAll(zoneTree, node => node.props?.['data-pm-human-zone'] !== undefined)
    const toolServers = toolZones.find(node => node.props['data-pm-tool-zone'] === 'servers')
    const toolActive = toolZones.find(node => node.props['data-pm-tool-zone'] === 'active')
    const humanPending = humanZones.find(node => node.props['data-pm-human-zone'] === 'pending')
    const humanArtifacts = humanZones.find(node => node.props['data-pm-human-zone'] === 'artifacts')
    check('K202', toolServers !== undefined && toolActive !== undefined
      && humanPending !== undefined && humanArtifacts !== undefined
      && [toolServers, toolActive, humanPending, humanArtifacts]
        .every(node => String(node.props.style?.border ?? '').includes('1px solid var(--dsw-alias-border-l1)'))
      && /MCP \/ sandbox/.test(textOf(toolServers)) && /Running calls/.test(textOf(toolActive))
      && /[Pp]ending|pendingZone|Pending decisions/.test(textOf(humanPending))
      && /Artifacts/.test(textOf(humanArtifacts)),
      `zones=${[...toolZones, ...humanZones].map(node => node.props['data-pm-tool-zone'] ?? node.props['data-pm-human-zone']).join(',')}`)
    // Card observability: live stats + inspect/release actions.
    const observableItems = [...items, { id: 's-old', status: { lane: 'IDLE', title: 'Old', origin: 'root', queue: {} } }]
    states.tools[0] = laneState({ items: observableItems, total: observableItems.length,
      pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [
        { sessionId: 's-sub', title: 'Child', state: 'running', live: true, tokens: 12400, toolCalls: 3 },
      ] } } })] })
    drainTimers()
    await flush()
    const observableTree = renderTools()
    const liveCardNode = findAll(observableTree, node => node.props?.['data-pm-session'] === 's-sub'
      && node.props?.['data-pm-lane-card'] !== undefined)[0]
    const liveStats = findAll(liveCardNode ?? {}, node => node.props?.['data-pm-card-stats'] !== undefined)[0]
    const inspectButton = findAll(liveCardNode ?? {}, node => node.props?.['data-pm-card-inspect'] !== undefined)[0]
    const removeButton = findAll(liveCardNode ?? {}, node => node.props?.['data-pm-card-remove'] !== undefined)[0]
    const callsBeforeRemove = calls.length
    removeButton.props.onClick({ stopPropagation() {} })
    await flush()
    const removeCall = calls.at(-1)
    inspectButton.props.onClick({ stopPropagation() {} })
    await flush()
    const inspectorTree = renderTools()
    const sessionInspector = findAll(inspectorTree, node => node.props?.['data-pm-inspector'] !== undefined)[0]
    const openInspector = findAll(sessionInspector ?? {}, node => node.props?.['data-pm-inspector-open'] !== undefined)[0]
    openInspector.props.onClick()
    await flush()
    const inspectDock = findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]
    const liveStateAnchor = findAll(liveCardNode ?? {}, node => node.props?.['data-pm-card-state'] !== undefined)[0]
    check('K203', liveStats?.props['data-pm-card-stats'] === 'live' && liveStateAnchor?.props['data-pm-card-state'] === 'running'
      && inspectButton?.props['data-pm-card-inspect'] === 's-sub'
      && removeButton?.props['data-pm-card-remove'] === 's-sub'
      && calls.slice(callsBeforeRemove).filter(call => call.body.args?.action === 'release').length === 1
      && removeCall.body.args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE'
      && removeCall.body.args.action === 'release'
      && JSON.stringify(removeCall.body.args.args) === JSON.stringify({ sessionId: 's-sub' })
      && sessionInspector?.props['data-pm-inspector'] === 'session'
      && openInspector?.props['data-pm-inspector-open'] === 's-sub'
      && inspectDock?.props['data-pm-dock'] === 's-sub'
      && findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined).length === 0,
      `stats=${JSON.stringify(textOf(liveStats ?? {}))} state=${liveStateAnchor?.props['data-pm-card-state']} remove=${JSON.stringify(removeCall.body.args)} drawer=${sessionInspector?.props['data-pm-inspector']} dock=${inspectDock?.props['data-pm-dock']}`)
    findAll(renderTools(), node => node.props?.['data-pm-tools'] !== undefined)[0]
      .props.onClick({ target: { closest: () => null } })
    await flush()
    drainTimers()
    // Retired members report a retired stats row.
    states.tools[0] = laneState({ items: observableItems, total: observableItems.length,
      pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'idle', sessions: [
        { sessionId: 's-old', title: 'Old', state: 'idle', live: false, tokens: 900, toolCalls: 1 },
      ] } } })] })
    drainTimers()
    await flush()
    const retiredTree = renderTools()
    const retiredCardNode = findAll(retiredTree, node => node.props?.['data-pm-session'] === 's-old'
      && node.props?.['data-pm-lane-card'] !== undefined)[0]
    const retiredStats = findAll(retiredCardNode ?? {}, node => node.props?.['data-pm-card-stats'] !== undefined)[0]
    check('K203b', retiredStats?.props['data-pm-card-stats'] === 'retired'
      && findAll(retiredCardNode ?? {}, node => node.props?.['data-pm-card-inspect'] !== undefined).length === 1,
      `stats=${JSON.stringify(textOf(retiredStats ?? {}))}`)
    // The pipe strip's send trigger (inside the pipe drawer) opens the provide
    // form for the focused session, HUMAN → ORCHESTRATE by default.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    let sendDrawer = await openPipeDrawerShared()
    findAll(sendDrawer ?? {}, node => node.props?.['data-pm-pipe-send'] !== undefined)[0].props.onClick()
    await flush()
    const humanProvide = findAll(renderTools(), node => node.props?.['data-pm-provide'] !== undefined)[0]
    button(humanProvide, 'Cancel').props.onClick()
    await flush()
    await closePipeDrawerShared()
    cardOf(renderTools(), 's-run').props.onClick({ target: {} })
    await flush()
    // Card click now opens the transcript drawer only; focus the bottom dock
    // explicitly through the inspector's "open" action when a test needs it.
    const focusRun = findAll(renderTools(), node => node.props?.['data-pm-inspector-open'] === 's-run')[0]
    focusRun?.props.onClick()
    await flush()
    sendDrawer = await openPipeDrawerShared()
    findAll(sendDrawer ?? {}, node => node.props?.['data-pm-pipe-send'] !== undefined)[0].props.onClick()
    await flush()
    const execProvide = findAll(renderTools(), node => node.props?.['data-pm-provide'] !== undefined)[0]
    check('K204', humanProvide?.props['data-pm-provide'] === 'HUMAN:ORCHESTRATE'
      && String(execProvide?.props['data-pm-provide']).startsWith('EXECUTE:'),
      `idle=${humanProvide?.props['data-pm-provide']} focused=${execProvide?.props['data-pm-provide']}`)
    button(execProvide, 'Cancel').props.onClick()
    await flush()
    await closePipeDrawerShared()
    button(execProvide, 'Cancel').props.onClick()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-tools'] !== undefined)[0]
      .props.onClick({ target: { closest: () => null } })
    await flush()
    drainTimers()
    // Lane flow markers: TOOLS is shared, the rest forward.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const flowTree = renderTools()
    const flowNodes = findAll(flowTree, node => node.props?.['data-pm-lane-flow'] !== undefined)
    const sharedFlow = flowNodes.find(node => node.props['data-pm-lane-flow'] === 'shared')
    const forwardFlows = flowNodes.filter(node => node.props['data-pm-lane-flow'] === 'forward')
    check('K205', sharedFlow !== undefined && /[Ss]hared/.test(textOf(sharedFlow))
      && findAll(stageColumn(flowTree, 'TOOLS') ?? {}, node => node.props?.['data-pm-lane-flow'] === 'shared').length === 1
      && forwardFlows.length === 4 && forwardFlows.every(node => textOf(node) === '›'),
      `shared=${JSON.stringify(textOf(sharedFlow ?? {}))} forward=${forwardFlows.length}`)
    // Workspace activity dot: running beats waiting; idle shows nothing.
    const idleStages = state => ({
      ORCHESTRATE: { state, sessions: [] },
      EXECUTE: { state: 'idle', sessions: [] },
      TOOLS: { state: 'idle', active: [], servers: [] },
      VALIDATE: { state: 'idle', sessions: [] },
      HUMAN: { state: 'idle', pending: [], artifacts: [] },
    })
    const activityPipelines = [
      pipelineOf({ rootSessionId: 'ws-run-root', title: 'Run', workspaceId: 'ws-run', workspaceTitle: 'Run WS', workspaceOrder: 1, stages: idleStages('running') }),
      pipelineOf({ rootSessionId: 'ws-wait-root', title: 'Wait', workspaceId: 'ws-wait', workspaceTitle: 'Wait WS', workspaceOrder: 2, stages: idleStages('waiting') }),
      pipelineOf({ rootSessionId: 'ws-idle-root', title: 'Idle', workspaceId: 'ws-idle', workspaceTitle: 'Idle WS', workspaceOrder: 3, stages: idleStages('idle') }),
    ]
    states.tools[0] = laneState({ pipelines: activityPipelines })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    const activityTree = renderTools()
    const tabOf = key => findAll(activityTree, node => node.props?.['data-pm-workspace-tab'] === key)[0]
    const activityOf = key => findAll(tabOf(key) ?? {}, node => node.props?.['data-pm-workspace-activity'] !== undefined)[0]
    const runActivity = activityOf('ws-run')
    const waitActivity = activityOf('ws-wait')
    const idleActivity = activityOf('ws-idle')
    check('K206', runActivity?.props['data-pm-workspace-activity'] === '1/0'
      && String(runActivity.props.className).includes('pmv2-dot-run')
      && waitActivity?.props['data-pm-workspace-activity'] === '0/1'
      && String(waitActivity.props.className).includes('pmv2-dot-run') === false
      && idleActivity === undefined,
      `run=${runActivity?.props['data-pm-workspace-activity']} wait=${waitActivity?.props['data-pm-workspace-activity']} idle=${idleActivity !== undefined}`)
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    // ── P3 inspector drawer: session / artifact / tool + template scaffold ──
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [
      { sessionId: 's-sub', title: 'Child', state: 'running', live: true, tokens: 12400, toolCalls: 3 },
    ] } } })] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-card-inspect'] === 's-sub')[0]
      .props.onClick({ stopPropagation() {} })
    await flush()
    const sessionDrawer = findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
    const sessionDrawerText = textOf(sessionDrawer)
    const drawerPrompt = findAll(sessionDrawer ?? {}, node => node.props?.['data-pm-inspector-prompt'] !== undefined)[0]
    drawerPrompt.props.onChange({ target: { value: 'please continue' } })
    await flush()
    const callsBeforeInspectorSend = calls.length
    findAll(renderTools(), node => node.props?.['data-pm-inspector-send'] !== undefined)[0].props.onClick()
    await flush()
    const inspectorSendCall = calls.at(-1)
    const clearedPrompt = findAll(renderTools(), node => node.props?.['data-pm-inspector-prompt'] !== undefined)[0]
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    const drawerClosedTree = renderTools()
    check('K207', sessionDrawer?.props['data-pm-inspector'] === 'session'
      && /Child/.test(sessionDrawerText)
      && /12\.4k tok · 3 calls/.test(sessionDrawerText)
      && /state: running|running/i.test(sessionDrawerText)
      && findAll(sessionDrawer ?? {}, node => node.props?.['data-pm-inspector-timeline'] !== undefined).length === 1
      && inspectorSendCall.body.args.uri === 'pm://dsh/session/s-sub'
      && inspectorSendCall.body.args.action === 'prompt'
      && inspectorSendCall.body.args.args.text === 'please continue'
      && inspectorSendCall.body.args.args.mode === 'queue'
      && calls.slice(callsBeforeInspectorSend).filter(call => call.body.args?.action === 'prompt').length === 1
      && clearedPrompt?.props.value === ''
      && findAll(drawerClosedTree, node => node.props?.['data-pm-inspector'] !== undefined).length === 0
      && stageColumns(drawerClosedTree).length === 5,
      `kind=${sessionDrawer?.props['data-pm-inspector']} text=${JSON.stringify(sessionDrawerText.slice(0, 160))} send=${JSON.stringify(inspectorSendCall.body.args)}`)
    // Artifact inspector: content + edit/commit (committed artifacts stay put).
    states.tools[0] = laneState({ artifacts: [
      { id: 'art-drawer', rootSessionId: 's-idle', title: 'Drawer draft', version: 2, state: 'draft', content: 'Drawer body text' },
      { id: 'art-done', rootSessionId: 's-idle', title: 'Committed', version: 1, state: 'committed', content: 'Committed body text' },
    ] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-artifact-inspect'] === 'art-drawer')[0]
      .props.onClick({ stopPropagation() {} })
    await flush()
    const artifactDrawer = findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
    const artifactContent = findAll(artifactDrawer ?? {}, node => node.props?.['data-pm-inspector-artifact'] !== undefined)[0]
    const artifactEdit = findAll(artifactDrawer ?? {}, node => node.props?.['data-pm-inspector-artifact-edit'] !== undefined)[0]
    const artifactCommit = findAll(artifactDrawer ?? {}, node => node.props?.['data-pm-inspector-artifact-commit'] !== undefined)[0]
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-artifact-inspect'] === 'art-done')[0]
      .props.onClick({ stopPropagation() {} })
    await flush()
    const committedDrawer = findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
    check('K208', artifactDrawer?.props['data-pm-inspector'] === 'artifact'
      && artifactContent?.props['data-pm-inspector-artifact'] === 'art-drawer'
      && /Drawer body text/.test(textOf(artifactContent))
      && artifactEdit?.props['data-pm-inspector-artifact-edit'] === 'art-drawer'
      && artifactCommit?.props['data-pm-inspector-artifact-commit'] === 'art-drawer'
      && committedDrawer?.props['data-pm-inspector'] === 'artifact'
      && findAll(committedDrawer ?? {}, node => node.props?.['data-pm-inspector-artifact-commit'] !== undefined).length === 0
      && findAll(committedDrawer ?? {}, node => node.props?.['data-pm-inspector-artifact-edit'] !== undefined).length === 0,
      `draft=${artifactDrawer?.props['data-pm-inspector']} content=${JSON.stringify(textOf(artifactContent ?? {}))} committedCommit=${findAll(committedDrawer ?? {}, node => node.props?.['data-pm-inspector-artifact-commit'] !== undefined).length}`)
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    // Tool inspector: redacted call details and a jump to its session.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { TOOLS: { state: 'running', servers: [], active: [
      { sessionId: 's-run', toolName: 'bash', phase: 'start', at: Date.now() - 5000, callId: 'c1' },
    ] } } })] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-tool-active'] === 's-run:bash')[0].props.onClick()
    await flush()
    const toolDrawer = findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
    const toolDrawerText = textOf(toolDrawer)
    const sessionSwitch = findAll(toolDrawer ?? {}, node => node.props?.['data-pm-inspector-tool-session'] !== undefined)[0]
    check('K209', toolDrawer?.props['data-pm-inspector'] === 'tool'
      && /bash/.test(toolDrawerText) && /s-run/.test(toolDrawerText)
      && /start/.test(toolDrawerText) && /c1/.test(toolDrawerText)
      && /[Rr]edact/.test(toolDrawerText)
      && sessionSwitch?.props['data-pm-inspector-tool-session'] === 's-run',
      `kind=${toolDrawer?.props['data-pm-inspector']} text=${JSON.stringify(toolDrawerText.slice(0, 160))}`)
    sessionSwitch.props.onClick()
    await flush()
    const switchedDrawer = findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
    check('K209b', switchedDrawer?.props['data-pm-inspector'] === 'session'
      && /Running session/.test(textOf(switchedDrawer)),
      `kind=${switchedDrawer?.props['data-pm-inspector']} text=${JSON.stringify(textOf(switchedDrawer ?? {}).slice(0, 80))}`)
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    // Empty pipelines offer a playbook menu; picking one scaffolds the run.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ goal: '', contracts: {}, budget: {} })] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    const navTreeForTemplates = renderTools()
    const templateItems = findAll(navTreeForTemplates, node => node.props?.['data-pm-template'] !== undefined)
    const templateLabels = templateItems.map(textOf)
    const menuBeforeOpen = 0
    const callsBeforeTemplate = calls.length
    findAll(navTreeForTemplates, node => node.props?.['data-pm-template'] === 'code')[0].props.onClick()
    await flush(220)
    const templateCalls = calls.slice(callsBeforeTemplate).filter(call => ['set_goal', 'set_contract', 'set_budget', 'set_policy'].includes(call.body.args?.action))
    const templateActions = templateCalls.map(call => call.body.args?.action)
    const templateArgs = templateCalls.map(call => call.body.args?.args)
    check('K210', templateItems.length === 3
      && templateItems.map(node => node.props['data-pm-template']).join(',') === 'code,bugfix,research'
      && /^(Feature development|pipeline\.template\.code)$/.test(templateLabels[0])
      && /^(Bug triage & fix|pipeline\.template\.bugfix)$/.test(templateLabels[1])
      && /^(Research & document|pipeline\.template\.research)$/.test(templateLabels[2])
      && templateActions.join(',') === 'set_goal,set_contract,set_contract,set_budget,set_policy'
      && templateCalls.every(call => call.body.args?.uri === 'pm://dsh/pipeline/s-idle')
      && typeof templateArgs[0]?.text === 'string' && templateArgs[0].text.length > 0
      && templateArgs[1]?.stage === 'EXECUTE' && templateArgs[1].output.length > 0 && templateArgs[1].acceptance.length > 0
      && templateArgs[2]?.stage === 'VALIDATE' && templateArgs[2].input.length > 0
      && templateArgs[2].output.length > 0 && templateArgs[2].acceptance.length > 0
      && JSON.stringify(templateArgs[3]) === JSON.stringify({ maxTurns: 20 })
      && JSON.stringify(templateArgs[4]) === JSON.stringify({ stage: 'VALIDATE', preset: 'readonly' }),
      `items=${templateItems.map(node => node.props['data-pm-template']).join(',')} labels=${JSON.stringify(templateLabels)} actions=${templateActions.join(',')} args=${JSON.stringify(templateArgs)}`)
    states.tools[0] = laneState({ pipelines: [pipelineOf({ goal: 'Has goal', contracts: {}, budget: {} })] })
    drainTimers()
    await flush()
    const goalTemplateCount = findAll(renderTools(), node => node.props?.['data-pm-template'] !== undefined).length
    states.tools[0] = laneState({ pipelines: [pipelineOf({ goal: '', contracts: { EXECUTE: { output: 'x', acceptance: 'y' } }, budget: {} })] })
    drainTimers()
    await flush()
    const contractTemplateCount = findAll(renderTools(), node => node.props?.['data-pm-template'] !== undefined).length
    check('K210b', goalTemplateCount === 0 && contractTemplateCount === 0,
      `goal=${goalTemplateCount} contract=${contractTemplateCount}`)
    if (findAll(renderTools(), node => node.props?.['data-pm-nav-panel'] !== undefined).length > 0) {
      findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
      await flush()
    }
    // One-click relay: EXECUTE can hand over to an empty VALIDATE in one press.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const relayButton = findAll(stageColumn(renderTools(), 'EXECUTE') ?? {},
      node => node.props?.['data-pm-stage-relay'] !== undefined)[0]
    const callsBeforeRelay = calls.length
    relayButton.props.onClick()
    await flush(220)
    const relayCalls = calls.slice(callsBeforeRelay)
    const relayActions = relayCalls.map(call => call.body.args?.action)
    const relayArgs = relayCalls.map(call => call.body.args)
    check('K211', relayButton?.props['data-pm-stage-relay'] === 'VALIDATE'
      && /^(Send to validate|pipeline\.relayValidate)$/.test(textOf(relayButton))
      && relayActions.join(',') === 'send,recruit,advance'
      && relayArgs[0].uri === 'pm://dsh/pipe/s-idle'
      && relayArgs[0].args.from === 'EXECUTE' && relayArgs[0].args.to === 'VALIDATE'
      && typeof relayArgs[0].args.text === 'string' && relayArgs[0].args.text.length > 0
      && relayArgs[0].args.deliver === true
      && relayArgs[1].uri === 'pm://dsh/pipeline/s-idle'
      && JSON.stringify(relayArgs[1].args) === JSON.stringify({ stage: 'VALIDATE' })
      && relayArgs[2].uri === 'pm://dsh/stage/s-idle%3AVALIDATE'
      && JSON.stringify(relayArgs[2].args) === '{}',
      `actions=${relayActions.join(',')} calls=${JSON.stringify(relayArgs.map(call => [call.uri, call.args]))}`)
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { VALIDATE: { state: 'idle', sessions: [
      { sessionId: 's-wait2', title: 'Waiting session 2', state: 'idle', live: true },
    ] } } })] })
    drainTimers()
    await flush()
    const relayWithValidator = findAll(stageColumn(renderTools(), 'EXECUTE') ?? {},
      node => node.props?.['data-pm-stage-relay'] !== undefined).length
    check('K211b', relayWithValidator === 0, `relayWithValidator=${relayWithValidator}`)
    // Card digest: last-run meters, age and a text excerpt.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [
      { sessionId: 's-run', title: 'Running session', state: 'running', live: true },
      { sessionId: 's-sub', title: 'Child', state: 'running', live: true,
        lastRun: { at: Date.now() - 60000, toolCalls: 3, tokens: 12400, durationMs: 5000, text: 'patched hub.ts' } },
    ] } } })] })
    drainTimers()
    await flush()
    const digestTree = renderTools()
    const digestCard = findAll(digestTree, node => node.props?.['data-pm-session'] === 's-sub'
      && node.props?.['data-pm-lane-card'] !== undefined)[0]
    const digestNode = findAll(digestCard ?? {}, node => node.props?.['data-pm-card-digest'] !== undefined)[0]
    const digestText = textOf(digestNode)
    const digestSummary = String(digestNode?.props['data-pm-card-digest'] ?? '')
    const noDigestCard = findAll(digestTree, node => node.props?.['data-pm-session'] === 's-run'
      && node.props?.['data-pm-lane-card'] !== undefined)[0]
    const digestContract = digestNode !== undefined
      && digestSummary.length > 0
      && /(3 calls|cardDigestTools)/.test(digestSummary) && /(12\.4k fresh tok|cardDigestTokens)/.test(digestSummary)
      && /1m/.test(digestSummary)
      && /this round/.test(digestSummary)
      && digestNode.props.title === 'patched hub.ts'
      && String(digestNode.props.className ?? '').split(' ').includes('pmv2-tabular')
    check('K212', digestCard !== undefined && digestContract
      && findAll(noDigestCard ?? {}, node => node.props?.['data-pm-card-digest'] !== undefined).length === 0,
      `digest=${JSON.stringify(digestSummary)} text=${JSON.stringify(digestText)} title=${JSON.stringify(digestNode?.props.title)}`)
    // Top-level-only nav: pipeline buttons are pipeline roots, never subagent ids.
    const subagentOnlyItems = [
      { id: 's-sub', status: { lane: 'IDLE', title: 'Child', origin: 'subagent', queue: {} } },
      { id: 's-sub2', status: { lane: 'RUN', title: 'Child 2', origin: 'subagent', queue: {} } },
    ]
    states.tools[0] = laneState({ items: subagentOnlyItems, total: subagentOnlyItems.length, pipelines: [
      pipelineOf({ rootSessionId: 's-idle' }),
      pipelineOf({ rootSessionId: 's-run', title: 'Running session' }),
    ] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    const topNavButtons = findAll(renderTools(), node => node.props?.['data-pm-nav-pipeline'] !== undefined)
    const topNavRoots = topNavButtons.map(node => node.props['data-pm-nav-pipeline'])
    const topBoardRoot = findAll(renderTools(), node => node.props?.['data-pm-pipeline'] !== undefined)[0]?.props['data-pm-pipeline']
    states.tools[0] = laneState({ items: subagentOnlyItems, total: subagentOnlyItems.length,
      pipelines: [pipelineOf({ rootSessionId: 's-idle' })] })
    drainTimers()
    await flush()
    const singleTree = renderTools()
    const singleNavRoots = findAll(singleTree, node => node.props?.['data-pm-nav-pipeline'] !== undefined)
      .map(node => node.props['data-pm-nav-pipeline'])
    check('K213', topNavRoots.join(',') === 's-idle,s-run' && topNavRoots.length === 2
      && topBoardRoot === 's-idle'
      && singleNavRoots.join(',') === 's-idle'
      && findAll(singleTree, node => node.props?.['data-pm-nav-pipeline'] === 's-sub').length === 0
      && findAll(singleTree, node => node.type === 'option').length === 0
      && findAll(singleTree, node => node.props?.['data-pm-pipeline'] !== undefined)[0]?.props['data-pm-pipeline'] === 's-idle',
      `nav=${JSON.stringify(topNavRoots)} board=${topBoardRoot} single=${JSON.stringify(singleNavRoots)}`)
    // ── bounded cruise, emergency stop and attention routing ───────────────
    const cruiseOf = tree => findAll(tree, node => node.props?.['data-pm-pipeline-cruise'] !== undefined)[0]
    const stopOf = tree => findAll(tree, node => node.props?.['data-pm-pipeline-stop'] !== undefined)[0]
    const attentionOf = tree => findAll(tree, node => node.props?.['data-pm-attention'] !== undefined)[0]
    states.tools[0] = laneState({ pipelines: [pipelineOf({ cruise: { enabled: true, sendBacks: 1, maxSendBacks: 2, stopped: null } })] })
    drainTimers()
    await flush()
    const cruiseOnButton = cruiseOf(renderTools())
    const callsBeforeCruise = calls.length
    cruiseOnButton.props.onClick()
    await flush()
    const cruiseOffCall = calls.slice(callsBeforeCruise).find(call => call.body.args?.action === 'set_cruise')
    states.tools[0] = laneState({ pipelines: [pipelineOf({ cruise: { enabled: false, sendBacks: 1, maxSendBacks: 2, stopped: null } })] })
    drainTimers()
    await flush()
    const cruiseOffButton = cruiseOf(renderTools())
    const callsBeforeCruiseOn = calls.length
    cruiseOffButton.props.onClick()
    await flush()
    const cruiseOnCall = calls.slice(callsBeforeCruiseOn).find(call => call.body.args?.action === 'set_cruise')
    states.tools[0] = laneState({ pipelines: [pipelineOf({ cruise: { enabled: true, sendBacks: 2, maxSendBacks: 2, stopped: 'max auto send-backs reached (2)' } })] })
    drainTimers()
    await flush()
    const stoppedCruise = cruiseOf(renderTools())
    check('K214', cruiseOnButton?.props['data-pm-pipeline-cruise'] === 'on'
      && cruiseOnButton.props['aria-pressed'] === true
      && /^Cruise on$/.test(textOf(cruiseOnButton))
      && cruiseOffCall !== undefined
      && cruiseOffCall.body.args.uri === 'pm://dsh/pipeline/s-idle'
      && JSON.stringify(cruiseOffCall.body.args.args) === JSON.stringify({ enabled: false })
      && cruiseOffButton?.props['data-pm-pipeline-cruise'] === 'off'
      && cruiseOffButton.props['aria-pressed'] === false
      && /^Cruise$/.test(textOf(cruiseOffButton))
      && cruiseOnCall !== undefined
      && JSON.stringify(cruiseOnCall.body.args.args) === JSON.stringify({ enabled: true })
      && /Cruse (stopped|off).*|Cruise stopped: max auto send-backs reached \(2\)/.test(String(stoppedCruise?.props.title)),
      `on=${JSON.stringify(textOf(cruiseOnButton ?? {}))} off=${JSON.stringify(textOf(cruiseOffButton ?? {}))} stopTitle=${JSON.stringify(stoppedCruise?.props.title)} calls=${JSON.stringify([cruiseOffCall?.body.args, cruiseOnCall?.body.args])}`)
    // Emergency stop needs a confirming second press and never fires twice.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const stopIdle = stopOf(renderTools())
    const callsBeforeStop = calls.length
    stopIdle.props.onClick()
    await flush()
    const stopConfirm = stopOf(renderTools())
    const callsAfterFirstStop = calls.length
    stopConfirm.props.onClick()
    await flush()
    const stopCalls = calls.slice(callsBeforeStop).filter(call => call.body.args?.action === 'terminate')
    states.tools[0] = laneState({ pipelines: [pipelineOf({ terminated: true })] })
    drainTimers()
    await flush()
    const stopTerminated = stopOf(renderTools())
    check('K215', stopIdle?.props['data-pm-pipeline-stop'] === 'idle'
      && callsAfterFirstStop === callsBeforeStop
      && stopConfirm?.props['data-pm-pipeline-stop'] === 'confirm'
      && /^(Confirm stop|pipeline\.stopConfirm)$/.test(textOf(stopConfirm))
      && stopCalls.length === 1
      && stopCalls[0].body.args.uri === 'pm://dsh/pipeline/s-idle'
      && JSON.stringify(stopCalls[0].body.args.args) === JSON.stringify({ reason: 'emergency stop', interrupt: true })
      && stopTerminated === undefined,
      `stop=${JSON.stringify(textOf(stopConfirm ?? {}))} invoke=${JSON.stringify(stopCalls.map(call => call.body.args))} terminated=${stopTerminated !== undefined}`)
    // Attention routing: blocked health or a pending decision means human.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ health: { state: 'blocked' }, stages: { HUMAN: { state: 'idle', pending: [], artifacts: [] } } })] })
    drainTimers()
    await flush()
    const blockedAttention = attentionOf(renderTools())?.props['data-pm-attention']
    states.tools[0] = laneState({ pipelines: [pipelineOf({ health: { state: 'ok' }, stages: { HUMAN: { state: 'idle', pending: [], artifacts: [] } } })] })
    drainTimers()
    await flush()
    const okAttention = attentionOf(renderTools())?.props['data-pm-attention']
    states.tools[0] = laneState({ pipelines: [pipelineOf({ health: { state: 'ok' }, stages: { HUMAN: { state: 'waiting', artifacts: [], pending: [
      { id: 'apr-attention', session: 's-run', kind: 'tool', askedAt: Date.now() - 60000 },
    ] } } })] })
    drainTimers()
    await flush()
    const pendingTree = renderTools()
    const pendingAttention = attentionOf(pendingTree)?.props['data-pm-attention']
    check('K216', blockedAttention === 'human' && okAttention === 'none' && pendingAttention === 'human'
      && cruiseOf(pendingTree) !== undefined && stopOf(pendingTree) !== undefined
      && findAll(pendingTree, node => node.props?.['data-pm-pipeline-pause'] !== undefined).length === 1,
      `blocked=${blockedAttention} ok=${okAttention} pending=${pendingAttention}`)
    // Lane width lives in the settings menu now: open, toggle, close.
    const stagesOf = tree => findAll(tree, node => node.props?.['data-pm-stages'] !== undefined)[0]
    const laneWidthOf = tree => findAll(tree, node => node.props?.['data-pm-lane-width'] !== undefined)[0]
    const openSettingsMenu = async () => {
      if (findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined).length === 0) {
        findAll(renderTools(), node => node.props?.['data-pm-settings-toggle'] !== undefined)[0].props.onClick()
        await flush()
      }
      return findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined)[0]
    }
    const closeSettingsMenu = async () => {
      if (findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined).length > 0) {
        findAll(renderTools(), node => node.props?.['data-pm-settings-toggle'] !== undefined)[0].props.onClick()
        await flush()
      }
    }
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    let settingsMenu = await openSettingsMenu()
    const weightedButton = laneWidthOf(renderTools())
    const weightedTemplate = String(stagesOf(renderTools())?.props.style?.gridTemplateColumns ?? '')
    weightedButton.props.onClick()
    await flush()
    settingsMenu = await openSettingsMenu()
    const equalButton = laneWidthOf(renderTools())
    const equalTemplate = String(stagesOf(renderTools())?.props.style?.gridTemplateColumns ?? '')
    equalButton.props.onClick()
    await flush()
    settingsMenu = await openSettingsMenu()
    const restoredButton = laneWidthOf(renderTools())
    const restoredTemplate = String(stagesOf(renderTools())?.props.style?.gridTemplateColumns ?? '')
    check('K217', weightedButton?.props['data-pm-lane-width'] === 'asymmetric'
      && /0\.9fr/.test(weightedTemplate) && /1\.3fr/.test(weightedTemplate) && /1\.2fr/.test(weightedTemplate)
      && equalButton?.props['data-pm-lane-width'] === 'equal'
      && equalTemplate === Array.from({ length: 5 }, () => 'minmax(200px, 1fr)').join(' ')
      && restoredButton?.props['data-pm-lane-width'] === 'asymmetric'
      && restoredTemplate === weightedTemplate,
      `weighted=${weightedTemplate} equal=${equalTemplate} restored=${restoredButton?.props['data-pm-lane-width']}`)
    await closeSettingsMenu()
    // Nav pipeline selection: one button per active pipeline + attention dot.
    states.tools[0] = laneState({ pipelines: [
      pipelineOf({ rootSessionId: 's-idle', title: 'Idle session' }),
      pipelineOf({ rootSessionId: 's-run', title: 'Running session', health: { state: 'blocked' } }),
    ] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    const taskTree = renderTools()
    const navTasks = findAll(taskTree, node => node.props?.['data-pm-nav-pipeline'] !== undefined)
    const idleTask = navTasks.find(node => node.props['data-pm-nav-pipeline'] === 's-idle')
    const runTask = navTasks.find(node => node.props['data-pm-nav-pipeline'] === 's-run')
    runTask.props.onClick()
    await flush()
    const switchedTaskTree = renderTools()
    states.tools[0] = laneState({ pipelines: [pipelineOf({ rootSessionId: 's-idle' })] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    const singleNav = findAll(renderTools(), node => node.props?.['data-pm-nav-pipeline'] !== undefined)
    const manyPipelines = Array.from({ length: 10 }, (unused, index) => pipelineOf({ rootSessionId: `ws-${index}`, title: `Task ${index}` }))
    states.tools[0] = laneState({ pipelines: manyPipelines })
    drainTimers()
    await flush()
    const cappedTasks = findAll(renderTools(), node => node.props?.['data-pm-nav-pipeline'] !== undefined)
    check('K218', navTasks.map(node => node.props['data-pm-nav-pipeline']).join(',') === 's-idle,s-run'
      && idleTask?.props['aria-selected'] === true && runTask?.props['aria-selected'] === false
      && findAll(switchedTaskTree, node => node.props?.['data-pm-pipeline'] !== undefined)[0]?.props['data-pm-pipeline'] === 's-run'
      && singleNav.length === 1 && cappedTasks.length === 10,
      `tasks=${navTasks.map(node => node.props['data-pm-nav-pipeline']).join(',')} single=${singleNav.length} capped=${cappedTasks.length}`)
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    // Contract editor in the drawer: prefilled form, save, close clears state.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ contracts: {
      EXECUTE: { input: 'tasks', output: 'module A', acceptance: 'tests green' },
    } })] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-stage-contract-chip'] === 'EXECUTE')[0].props.onClick()
    await flush()
    const contractDrawer = findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
    const drawerContractForm = findAll(contractDrawer ?? {}, node => node.props?.['data-pm-contract-form'] !== undefined)[0]
    const contractFieldOf = key => findAll(drawerContractForm ?? {}, node => node.props?.[`data-pm-contract-${key}`] !== undefined)[0]
    contractFieldOf('output').props.onChange({ target: { value: 'module B' } })
    await flush()
    const callsBeforeDrawerSave = calls.length
    findAll(renderTools(), node => node.props?.['data-pm-contract-save'] !== undefined)[0].props.onClick()
    await flush()
    const drawerSaveCalls = calls.slice(callsBeforeDrawerSave)
      .filter(call => call.body.verb === 'invoke' && call.body.args?.action === 'set_contract')
    const afterDrawerSaveTree = renderTools()
    const afterDrawerSaveInspector = findAll(afterDrawerSaveTree, node => node.props?.['data-pm-inspector'] !== undefined)[0]
    findAll(afterDrawerSaveTree, node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    const drawerClosed = renderTools()
    findAll(drawerClosed, node => node.props?.['data-pm-stage-contract-chip'] === 'EXECUTE')[0].props.onClick()
    await flush()
    const reopenedForm = findAll(renderTools(), node => node.props?.['data-pm-contract-form'] !== undefined)[0]
    check('K219', contractDrawer?.props['data-pm-inspector'] === 'config'
      && drawerContractForm?.props['data-pm-contract-form'] === 'EXECUTE'
      && contractFieldOf('input')?.type === 'textarea' && contractFieldOf('output')?.type === 'textarea'
      && contractFieldOf('acceptance')?.type === 'textarea'
      && contractFieldOf('input').props.value === 'tasks' && contractFieldOf('output').props.value === 'module A'
      && drawerSaveCalls.length === 1
      && drawerSaveCalls[0].body.args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE'
      && JSON.stringify(drawerSaveCalls[0].body.args.args) === JSON.stringify({ input: 'tasks', output: 'module B', acceptance: 'tests green' })
      && afterDrawerSaveInspector?.props['data-pm-inspector'] === 'config'
      && findAll(afterDrawerSaveTree, node => node.props?.['data-pm-contract-form'] !== undefined).length === 0
      && findAll(drawerClosed, node => node.props?.['data-pm-inspector'] !== undefined).length === 0
      && findAll(reopenedForm ?? {}, node => node.props?.['data-pm-contract-output'] !== undefined)[0]?.props.value === 'module A',
      `inspector=${contractDrawer?.props['data-pm-inspector']} save=${JSON.stringify(drawerSaveCalls.map(call => call.body.args))} reopened=${findAll(reopenedForm ?? {}, node => node.props?.['data-pm-contract-output'] !== undefined)[0]?.props.value}`)
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0]?.props.onClick()
    await flush()
    // Desktop notification opt-in appears for human-attention, wired to the API.
    const realNotification = globalThis.Notification
    let permissionRequests = 0
    globalThis.Notification = class { static permission = 'default'; static requestPermission() { permissionRequests += 1; return Promise.resolve('default') } }
    states.tools[0] = laneState({ pipelines: [pipelineOf({ health: { state: 'blocked' }, stages: { HUMAN: { state: 'idle', pending: [], artifacts: [] } } })] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-settings-toggle'] !== undefined)[0].props.onClick()
    await flush()
    const notifyButton = findAll(renderTools(), node => node.props?.['data-pm-attention-enable'] !== undefined)[0]
    notifyButton.props.onClick()
    await flush()
    const permissionCalls = permissionRequests
    globalThis.Notification = class { static permission = 'granted'; static requestPermission() { permissionRequests += 1; return Promise.resolve('granted') } }
    let grantedTree = null
    let grantedThrew = false
    try { grantedTree = renderTools() } catch { grantedThrew = true }
    const grantedAttention = grantedTree === null ? undefined : findAll(grantedTree, node => node.props?.['data-pm-attention'] !== undefined)[0]?.props['data-pm-attention']
    const grantedButtonCount = grantedTree === null ? -1 : findAll(grantedTree, node => node.props?.['data-pm-attention-enable'] !== undefined).length
    globalThis.Notification = realNotification
    check('K220', notifyButton !== undefined && permissionCalls === 1
      && grantedThrew === false && grantedAttention === 'human' && grantedButtonCount === 0,
      `requests=${permissionCalls} attention=${grantedAttention} enabledButton=${grantedButtonCount} threw=${grantedThrew}`)
    // Dock upgrade: probe the pipeline, scaffold missing pieces, open the panel.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    await focusDock('s-run')
    const upgradeTree = renderTools()
    const upgradeButton = findAll(upgradeTree, node => node.props?.['data-pm-dock-upgrade'] !== undefined)[0]
    const callsBeforeUpgrade = calls.length
    const selectedBeforeUpgrade = selected.length
    upgradeButton.props.onClick()
    await flush(300)
    const upgradeCalls = calls.slice(callsBeforeUpgrade)
    const upgradeGetCalls = upgradeCalls.filter(call => call.body.verb === 'get')
    const upgradeInvokes = upgradeCalls.filter(call => call.body.verb === 'invoke')
    const upgradeActions = upgradeInvokes.map(call => call.body.args?.action)
    check('K221', upgradeButton?.props['data-pm-dock-upgrade'] === 'idle'
      && upgradeGetCalls.length === 1 && upgradeGetCalls[0].body.args.uri === 'pm://dsh/pipeline/s-run'
      && upgradeActions.join(',') === 'set_goal,set_contract,set_contract,set_budget,set_policy'
      && upgradeInvokes.every(call => call.body.args.uri === 'pm://dsh/pipeline/s-run')
      && JSON.stringify(upgradeInvokes[0].body.args.args) === JSON.stringify({ text: 's-run' })
      && JSON.stringify(upgradeInvokes[3].body.args.args) === JSON.stringify({ maxTurns: 20 })
      && JSON.stringify(upgradeInvokes[4].body.args.args) === JSON.stringify({ stage: 'VALIDATE', preset: 'readonly' })
      && selected.length === selectedBeforeUpgrade + 1 && selected.at(-1) === 'ontos',
      `get=${JSON.stringify(upgradeGetCalls.map(call => call.body.args))} actions=${upgradeActions.join(',')} selected=${selected.at(-1)}`)
    // Without a focused session there is no dock and no upgrade entry point:
    // closing the dock must leave the stage columns intact and send nothing.
    findAll(renderTools(), node => node.props?.['data-pm-tools'] !== undefined)[0]
      .props.onClick({ target: { closest: () => null } })
    await flush()
    drainTimers()
    const callsBeforeNoDock = calls.length
    const noDockTree = renderTools()
    check('K222', findAll(noDockTree, node => node.props?.['data-pm-dock'] !== undefined).length === 0
      && findAll(noDockTree, node => node.props?.['data-pm-dock-upgrade'] !== undefined).length === 0
      && calls.length === callsBeforeNoDock
      && stageColumns(noDockTree).length === 5,
      `dock=${findAll(noDockTree, node => node.props?.['data-pm-dock'] !== undefined).length} calls=${calls.length - callsBeforeNoDock}`)
    // ── Tactical Obsidian Telemetry: accents, badges, materials, ports ─────
    const uuidSession = '3f7785c5-9c1a-4d0e-8f7b-2d03282fe50f'
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const accentTree = renderTools()
    const laneSurfaces = findAll(accentTree, node => node.props?.['data-pm-lane-surface'] !== undefined)
    const accentOf = stage => laneSurfaces.find(node => node.props['data-pm-lane-surface'] === stage)?.props['data-pm-lane-accent']
    check('K223', laneSurfaces.length === 5
      && accentOf('ORCHESTRATE') === 'rgb(124, 136, 245)' && accentOf('EXECUTE') === 'rgb(111, 168, 201)'
      && accentOf('TOOLS') === 'rgb(156, 143, 224)' && accentOf('VALIDATE') === 'rgb(111, 191, 154)'
      && accentOf('HUMAN') === 'rgb(214, 164, 92)'
      && laneSurfaces.every(node => String(node.props.className ?? '').split(' ').includes('pmv2-lane')),
      `accents=${JSON.stringify(laneSurfaces.map(node => [node.props['data-pm-lane-surface'], node.props['data-pm-lane-accent']]))}`)
    // Session badges: short tags, coloured dots and last-4 UUID tags.
    const designItems = [...items, { id: uuidSession, status: { lane: 'IDLE', title: 'Uuid session', origin: 'root', queue: {} } }]
    states.tools[0] = laneState({ items: designItems, total: designItems.length, pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'running', sessions: [
        { sessionId: 's-sub', title: 'Child', state: 'idle', live: true },
        { sessionId: uuidSession, title: 'Uuid session', state: 'idle', live: true },
      ] },
      TOOLS: { state: 'running', servers: [], active: [
        { sessionId: 's-run', toolName: 'bash', phase: 'start', at: Date.now() - 1000, callId: 'c1' },
        { sessionId: uuidSession, toolName: 'edit', phase: 'start', at: Date.now() - 500, callId: 'c2' },
      ] },
    } })] })
    drainTimers()
    await flush()
    const badgeTree = renderTools()
    const subBadge = findAll(cardOf(badgeTree, 's-sub') ?? {}, node => node.props?.['data-pm-session-badge'] !== undefined)[0]
    const uuidBadge = findAll(cardOf(badgeTree, uuidSession) ?? {}, node => node.props?.['data-pm-session-badge'] !== undefined)[0]
    const badgeDot = findAll(subBadge ?? {}, node => node.props?.['aria-hidden'] === 'true')[0]
    const shortToolRow = findAll(badgeTree, node => node.props?.['data-pm-tool-active'] === 's-run:bash')[0]
    const uuidToolRow = findAll(badgeTree, node => node.props?.['data-pm-tool-active'] === `${uuidSession}:edit`)[0]
    check('K224', subBadge === undefined && uuidBadge === undefined
      && /#s-run/.test(textOf(shortToolRow))
      && /#2fe50f/.test(textOf(uuidToolRow)) && textOf(uuidToolRow).includes(uuidSession) === false,
      `cardBadges=${subBadge !== undefined || uuidBadge !== undefined} tool=${JSON.stringify(textOf(shortToolRow))} uuidRow=${JSON.stringify(textOf(uuidToolRow))}`)
    // Card titles strip seeded system prompts; real titles survive verbatim.
    const promptTitle = 'You are the EXECUTE stage and must act.'
    const blankPromptTitle = 'You are the EXECUTE stage.'
    const titleItems = [...items,
      { id: 's-strip', status: { lane: 'IDLE', title: promptTitle, queue: {} } },
      { id: 's-blank', status: { lane: 'IDLE', title: blankPromptTitle, queue: {} } },
    ]
    states.tools[0] = laneState({ items: titleItems, total: titleItems.length, pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'idle', sessions: [
        { sessionId: 's-strip', title: promptTitle, state: 'idle', live: true },
        { sessionId: 's-sub', title: 'Child', state: 'idle', live: true },
        { sessionId: 's-blank', title: blankPromptTitle, state: 'idle', live: true },
      ] },
    } })] })
    drainTimers()
    await flush()
    const titleTree = renderTools()
    const titleTextOf = (id, raw) => {
      const card = cardOf(titleTree, id)
      const span = findAll(card ?? {}, node => node.props?.title === raw)[0]
      return textOf(span)
    }
    const strippedTitle = titleTextOf('s-strip', promptTitle)
    const childTitle = titleTextOf('s-sub', 'Child')
    const blankTitle = titleTextOf('s-blank', blankPromptTitle)
    check('K225', /You are/.test(strippedTitle) === false && /and must act/.test(strippedTitle) && childTitle === 'Child'
      && /#\d+$/.test(blankTitle),
      `stripped=${JSON.stringify(strippedTitle)} child=${JSON.stringify(childTitle)} blank=${JSON.stringify(blankTitle)}`)
    // Material classes: active / retired / running cards.
    const materialItems = [...items, { id: 's-old', status: { lane: 'RUN', title: 'Retired run', queue: {} } }]
    states.tools[0] = laneState({ items: materialItems, total: materialItems.length, pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'running', sessions: [
        { sessionId: 's-run', title: 'Running session', state: 'running', live: true },
        { sessionId: 's-sub', title: 'Child', state: 'idle', live: true },
        { sessionId: 's-old', title: 'Retired run', state: 'idle', live: false },
      ] },
    } })] })
    drainTimers()
    await flush()
    const materialTree = renderTools()
    const classOf = id => String(cardOf(materialTree, id)?.props.className ?? '')
    check('K226', classOf('s-sub').split(' ').includes('pmv2-card-active')
      && classOf('s-old').split(' ').includes('pmv2-card-retired')
      && classOf('s-run').split(' ').includes('pmv2-card-running')
      && cardOf(materialTree, 's-run')?.props['data-pm-card-running'] === '1'
      && classOf('s-sub').split(' ').includes('pmv2-card-running') === false,
      `run=${classOf('s-run')} sub=${classOf('s-sub')} old=${classOf('s-old')}`)
    // Two-row lane header: meta row holds members/in-out, top row holds the
    // state chip and the undelivered button.
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', messages: [
      { seq: 1, from: 'EXECUTE', to: 'VALIDATE', delivered: true, text: 'go' },
      { seq: 2, from: 'TOOLS', to: 'EXECUTE', delivered: false, text: 'back' },
    ] }] })
    drainTimers()
    await flush()
    const headerTree = renderTools()
    const laneOf = stage => findAll(headerTree, node => node.props?.['data-pm-lane-surface'] === stage)[0]
    const rowOf = lane => findAll(lane ?? {}, node => node.props?.className === 'pmv2-lane-head-row')[0]
    const metaOf = lane => findAll(lane ?? {}, node => node.props?.className === 'pmv2-lane-head-meta')[0]
    const execLane = laneOf('EXECUTE')
    const validateLane = laneOf('VALIDATE')
    const execMeta = metaOf(execLane)
    const execRow = rowOf(execLane)
    const validateMeta = metaOf(validateLane)
    check('K227', execMeta !== undefined && execRow !== undefined && validateMeta !== undefined
      && findAll(execMeta, node => node.props?.['data-pm-stage-members'] !== undefined).length === 1
      && findAll(execMeta, node => node.props?.['data-pm-stage-in'] !== undefined).length === 0
      && findAll(execMeta, node => node.props?.['data-pm-stage-out'] !== undefined).length === 0
      && findAll(headerTree, node => node.props?.['data-pm-stage-in'] !== undefined).length === 0
      && findAll(headerTree, node => node.props?.['data-pm-stage-out'] !== undefined).length === 0
      && findAll(execRow, node => node.props?.['data-pm-stage-state-chip'] !== undefined).length === 1
      && findAll(execRow, node => node.props?.['data-pm-stage-undelivered'] !== undefined).length === 1
      && findAll(execMeta, node => node.props?.['data-pm-stage-undelivered'] !== undefined).length === 0,
      `meta=${execMeta !== undefined} row=${execRow !== undefined} undelivered=${findAll(execRow ?? {}, node => node.props?.['data-pm-stage-undelivered'] !== undefined).length}`)
    // Gate stacking: chips row + verdict row, equal-width verdict buttons.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stagePolicies: { VALIDATE: { preset: 'readonly' } }, stages: {
      VALIDATE: { state: 'idle', sessions: [{ sessionId: 's-wait2', title: 'Waiting session 2', state: 'idle', live: true }] },
    } })] })
    drainTimers()
    await flush()
    const gateTree = renderTools()
    const gate = findAll(gateTree, node => node.props?.['data-pm-stage-gate'] !== undefined)[0]
    const chipsRow = findAll(gate ?? {}, node => node.props?.key === 'row-chips')[0]
    const verdictRow = findAll(gate ?? {}, node => node.props?.key === 'row-verdict')[0]
    const passButton = findAll(gate ?? {}, node => node.props?.['data-pm-stage-pass'] !== undefined)[0]
    const sendbackButton = findAll(gate ?? {}, node => node.props?.['data-pm-stage-sendback'] !== undefined)[0]
    const policyToggle = findAll(gate ?? {}, node => node.props?.['data-pm-stage-policy-edit'] !== undefined)[0]
    check('K228', chipsRow !== undefined && verdictRow !== undefined
      && findAll(chipsRow, node => node.props?.['data-pm-stage-gate-round'] !== undefined).length === 1
      && findAll(chipsRow, node => node.props?.['data-pm-stage-policy'] !== undefined).length === 1
      && findAll(verdictRow, node => node.props?.['data-pm-stage-gate-last'] !== undefined).length === 1
      && findAll(verdictRow, node => node.props?.['data-pm-stage-gate-auto'] !== undefined).length === 1
      && passButton?.props.style?.flex === 1 && sendbackButton?.props.style?.flex === 1
      && /preset: readonly/.test(textOf(policyToggle)),
      `chips=${chipsRow !== undefined} verdict=${verdictRow !== undefined} passFlex=${passButton?.props.style?.flex} sendbackFlex=${sendbackButton?.props.style?.flex}`)
    // Motion toggle lives in the settings menu: full -> reduced -> full.
    const rootMotionOf = tree => findAll(tree, node => node.props?.['data-pm-motion'] !== undefined)[0]
    const openMotionSettings = async () => {
      if (findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined).length === 0) {
        findAll(renderTools(), node => node.props?.['data-pm-settings-toggle'] !== undefined)[0].props.onClick()
        await flush()
      }
      return findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined)[0]
    }
    await openMotionSettings()
    const fullTree = renderTools()
    const fullToggle = findAll(fullTree, node => node.props?.['data-pm-motion-toggle'] !== undefined)[0]
    const fullRoot = rootMotionOf(fullTree)
    fullToggle.props.onClick()
    await flush()
    await openMotionSettings()
    const reducedTree = renderTools()
    const reducedToggle = findAll(reducedTree, node => node.props?.['data-pm-motion-toggle'] !== undefined)[0]
    const reducedRoot = rootMotionOf(reducedTree)
    reducedToggle.props.onClick()
    await flush()
    await openMotionSettings()
    const restoredTree = renderTools()
    const restoredToggle = findAll(restoredTree, node => node.props?.['data-pm-motion-toggle'] !== undefined)[0]
    const restoredRoot = rootMotionOf(restoredTree)
    check('K229', fullToggle?.props['data-pm-motion-toggle'] === 'full'
      && fullRoot?.props['data-pm-motion'] === 'full'
      && String(fullRoot.props.className).includes('pmv2-motion-reduced') === false
      && reducedToggle?.props['data-pm-motion-toggle'] === 'reduced'
      && reducedRoot?.props['data-pm-motion'] === 'reduced'
      && String(reducedRoot.props.className).includes('pmv2-motion-reduced')
      && restoredToggle?.props['data-pm-motion-toggle'] === 'full'
      && restoredRoot?.props['data-pm-motion'] === 'full',
      `full=${fullRoot?.props['data-pm-motion']} reduced=${reducedRoot?.props['data-pm-motion']} restored=${restoredRoot?.props['data-pm-motion']}`)
    findAll(renderTools(), node => node.props?.['data-pm-settings-toggle'] !== undefined)[0].props.onClick()
    await flush()
    // Tabular numerals on the budget chip and card stats.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const tabularTree = renderTools()
    const tabularBudgetChip = findAll(tabularTree, node => node.props?.['data-pm-pipeline-budget'] !== undefined)[0]
    const statsRows = findAll(tabularTree, node => node.props?.['data-pm-card-stats'] !== undefined)
    check('K230', findAll(tabularBudgetChip ?? {}, node => String(node.props?.className ?? '').split(' ').includes('pmv2-tabular')).length >= 1
      && statsRows.length > 0
      && statsRows.every(node => String(node.props.className ?? '').split(' ').includes('pmv2-tabular')),
      `budget=${tabularBudgetChip?.props.className} stats=${statsRows.map(node => node.props.className).join('|')}`)
    // Extracted motion CSS: responsive scroll-snap + reduced-motion + tokens.
    const cssTree = renderPanel()
    const cssNode = findAll(cssTree, node => node.props?.className === 'pmv2-motion')[0]
    const css = textOf(cssNode)
    check('K231', /@media \(max-width: 1023px\)/.test(css) && /\.pmv2-stages-grid/.test(css)
      && /scroll-snap-type: x mandatory/.test(css) && /prefers-reduced-motion: reduce/.test(css)
      && !/#[0-9a-f]{3,6}\b/i.test(css),
      `cssChars=${css.length} media=${/@media \(max-width: 1023px\)/.test(css)}`)
    // Link ports: cards, tool rows and pipe rows expose their anchors.
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', messages: [
      { seq: 7, from: 'EXECUTE', to: 'VALIDATE', delivered: true, text: 'link' },
    ] }] })
    drainTimers()
    await flush()
    const pipeDrawerForPorts = async () => {
      pipeNoticeOf(renderTools()).props.onClick()
      await flush()
      return findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
    }
    const portTree = renderTools()
    const portCards = findAll(portTree, node => node.props?.['data-pm-lane-card'] !== undefined)
    const toolPortRow = findAll(portTree, node => node.props?.['data-pm-tool-active'] !== undefined)[0]
    const portDrawer = await pipeDrawerForPorts()
    const pipePortRow = findAll(portDrawer ?? {}, node => node.props?.['data-pm-pipe-message'] !== undefined)[0]
    check('K232', portCards.length > 0
      && portCards.every(node => node.props['data-pm-card-port-left'] === node.props['data-pm-session']
        && node.props['data-pm-card-port-right'] === node.props['data-pm-session'])
      && toolPortRow?.props['data-pm-tool-port-left'] === 's-run'
      && pipePortRow?.props['data-pm-pipe-port-down'] === '7'
      && pipePortRow?.props['data-pm-pipe-port-up'] === '7',
      `cards=${portCards.map(node => [node.props['data-pm-session'], node.props['data-pm-card-port-left'], node.props['data-pm-card-port-right']]).join('|')} pipe=${pipePortRow?.props['data-pm-pipe-port-down']}/${pipePortRow?.props['data-pm-pipe-port-up']}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    // ── Step 2/3: neural overlay, xray, pipe motion, blackout, mini rail ───
    const overlayOf = tree => findAll(tree, node => node.props?.['data-pm-neural-overlay'] !== undefined)[0]
    const linksOf = tree => findAll(overlayOf(tree) ?? {}, node => node.props?.['data-pm-link'] !== undefined)
    const linkWith = (tree, from, to) => linksOf(tree).find(node => node.props['data-pm-link-from'] === from && node.props['data-pm-link-to'] === to)
    const readMotionCss = () => {
      const styleNode = findAll(renderPanel(), node => node.props?.className === 'pmv2-motion')[0]
      return textOf(styleNode)
    }
    // K233: the neural shell, its gradients/filter and its empty state.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { TOOLS: { state: 'idle', active: [], servers: [] } } })] })
    drainTimers()
    await flush()
    const shellTree = renderTools()
    const shellOverlay = overlayOf(shellTree)
    const shellIds = findAll(shellOverlay ?? {}, node => node.props?.id !== undefined).map(node => node.props.id)
    check('K233', shellOverlay !== undefined && shellOverlay.props.className === 'pmv2-neural'
      && ['pmv2-grad-orch-exec', 'pmv2-grad-exec-tool', 'pmv2-grad-exec-validate', 'pmv2-grad-validate-human',
        'pmv2-grad-verdict-back', 'pmv2-glow'].every(id => shellIds.includes(id))
      && linksOf(shellTree).length === 0,
      `class=${shellOverlay?.props.className} ids=${JSON.stringify(shellIds)} links=${linksOf(shellTree).length}`)
    // K234: a live TOOLS call draws a card-right -> tool link.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'running', sessions: [
        { sessionId: 's-run', title: 'Running session', state: 'running', live: true },
        { sessionId: 's-sub', title: 'Child', state: 'idle', live: true },
      ] },
      TOOLS: { state: 'running', servers: [], active: [{ sessionId: 's-run', toolName: 'bash', at: Date.now() - 1000, callId: 'c1' }] },
    } })] })
    drainTimers()
    await flush()
    const toolLinkTree = renderTools()
    const liveToolLink = linksOf(toolLinkTree).find(node => node.props['data-pm-link-kind'] === 'tool')
    check('K234', liveToolLink !== undefined
      && liveToolLink.props['data-pm-link-from'] === 'card-right:s-run'
      && liveToolLink.props['data-pm-link-to'] === 'tool-left:s-run:bash'
      && String(liveToolLink.props.className).includes('pmv2-link-live')
      && liveToolLink.props['data-pm-link-live'] === '1',
      `link=${JSON.stringify(liveToolLink?.props)}`)
    // K235: Hover X-Ray opens lineage + tool links and dims unrelated cards.
    const xrayTreeBefore = renderTools()
    const xrayCard = cardOf(xrayTreeBefore, 's-run')
    xrayCard.props.onMouseEnter()
    await flush()
    const xrayTree = renderTools()
    const lineageLink = linksOf(xrayTree).find(node => node.props['data-pm-link-kind'] === 'lineage')
    const xrayToolLink = linkWith(xrayTree, 'card-right:s-run', 'tool-left:s-run:bash')
    const xrayRoot = findAll(xrayTree, node => node.props?.['data-pm-tools'] !== undefined)[0]
    const dimmedCard = cardOf(xrayTree, 's-sub')
    // A running card already owns its live tool cable(s): hover must not pile a
    // lineage edge on top, so the spotlight stays within the 1–2 edge budget.
    check('K235', lineageLink === undefined && xrayToolLink !== undefined
      && linksOf(xrayTree).filter(node => ['lineage', 'tool'].includes(node.props['data-pm-link-kind'])).length <= 2
      && String(xrayRoot?.props.className).includes('pmv2-xray')
      && dimmedCard?.props['data-pm-xray'] === 'dim'
      && cardOf(xrayTree, 's-run')?.props['data-pm-xray'] === undefined,
      `lineage=${JSON.stringify(lineageLink?.props)} dim=${dimmedCard?.props['data-pm-xray']}`)
    cardOf(renderTools(), 's-run').props.onMouseLeave()
    drainTimers()
    await flush()
    // An idle member hover gets its single lineage edge.
    cardOf(renderTools(), 's-sub').props.onMouseEnter()
    await flush()
    const idleXrayLinks = linksOf(renderTools())
    const idleLineage = idleXrayLinks.find(node => node.props['data-pm-link-kind'] === 'lineage')
    check('K235b', idleLineage !== undefined
      && idleLineage.props['data-pm-link-to'] === 'card-left:s-sub'
      && idleXrayLinks.filter(node => ['lineage', 'tool'].includes(node.props['data-pm-link-kind'])).length <= 2,
      `lineage=${JSON.stringify(idleLineage?.props)}`)
    cardOf(renderTools(), 's-sub').props.onMouseLeave()
    drainTimers()
    await flush()
    // K237: undelivered pipe rows breathe and expose a ready deliver button.
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', messages: [
      { seq: 1, from: 'EXECUTE', to: 'VALIDATE', delivered: true, text: 'delivered' },
      { seq: 2, from: 'VALIDATE', to: 'HUMAN', delivered: false, text: 'pending' },
    ] }] })
    drainTimers()
    await flush()
    const pipeMotionTree = await pipeDrawerForPorts()
    const waitingRow = findAll(pipeMotionTree ?? {}, node => node.props?.['data-pm-pipe-message'] === '2')[0]
    const deliveredRow = findAll(pipeMotionTree ?? {}, node => node.props?.['data-pm-pipe-message'] === '1')[0]
    const deliverReadyButton = findAll(waitingRow ?? {}, node => node.props?.['data-pm-pipe-message-deliver'] !== undefined)[0]
    check('K237', String(waitingRow?.props.className ?? '').includes('pmv2-pipe-wait')
      && String(deliverReadyButton?.props.className ?? '').includes('pmv2-deliver-ready')
      && String(deliveredRow?.props.className ?? '').includes('pmv2-pipe-wait') === false
      && findAll(deliveredRow ?? {}, node => node.props?.['data-pm-pipe-message-deliver'] !== undefined).length === 0,
      `wait=${waitingRow?.props.className} deliver=${deliverReadyButton?.props.className} delivered=${deliveredRow?.props.className}`)
    await closePipeDrawerShared()
    // K238: the capsule's mini-bar head marker (warn above 70%), counters are
    // gone from the compact topbar (full ledger lives in the drawer).
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: { maxTurns: 10, turnsUsed: 2, maxTokens: 1000, tokensUsed: 500, maxToolCalls: 20, toolCallsUsed: 3 } })] })
    drainTimers()
    await flush()
    const counterTree = renderTools()
    const calmHead = findAll(counterTree, node => node.props?.['data-pm-budget-head'] !== undefined)[0]
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: { maxTurns: 10, turnsUsed: 2, maxTokens: 1000, tokensUsed: 800, maxToolCalls: 20, toolCallsUsed: 3 } })] })
    drainTimers()
    await flush()
    const warnHead = findAll(renderTools(), node => node.props?.['data-pm-budget-head'] !== undefined)[0]
    check('K238', findAll(counterTree, node => node.props?.['data-pm-counter'] !== undefined).length === 0
      && findAll(counterTree, node => node.props?.['data-pm-animated'] !== undefined).length === 0
      && String(calmHead?.props.className ?? '') === 'pmv2-budget-head'
      && String(warnHead?.props.className ?? '') === 'pmv2-budget-head-warn',
      `counters=${findAll(counterTree, node => node.props?.['data-pm-counter'] !== undefined).length} head=${calmHead?.props.className} warn=${warnHead?.props.className}`)
    // K239: reduced motion kills the link animations in the extracted CSS.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const clickMotionToggle = async () => {
      if (findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined).length === 0) {
        findAll(renderTools(), node => node.props?.['data-pm-settings-toggle'] !== undefined)[0].props.onClick()
        await flush()
      }
      findAll(renderTools(), node => node.props?.['data-pm-motion-toggle'] !== undefined)[0].props.onClick()
      await flush()
    }
    await clickMotionToggle()
    const motionReducedTree = renderTools()
    const motionReducedRoot = findAll(motionReducedTree, node => node.props?.['data-pm-motion'] !== undefined)[0]
    const motionReducedCss = readMotionCss()
    await clickMotionToggle()
    check('K239', String(motionReducedRoot?.props.className ?? '').includes('pmv2-motion-reduced')
      && /\.pmv2-motion-reduced \.pmv2-link/.test(motionReducedCss)
      && /animation: none/.test(motionReducedCss)
      && !/#[0-9a-f]{3,6}\b/i.test(motionReducedCss),
      `root=${motionReducedRoot?.props.className} css=${motionReducedCss.length}`)
    // K240: narrow-screen mini rail with five stage nodes.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const railTree = renderTools()
    const rail = findAll(railTree, node => node.props?.['data-pm-mini-rail'] !== undefined)[0]
    const railNodes = findAll(rail ?? {}, node => node.props?.['data-pm-mini-node'] !== undefined)
    const railCss = readMotionCss()
    check('K240', rail !== undefined
      && railNodes.map(node => node.props['data-pm-mini-node']).join(',') === 'ORCHESTRATE,EXECUTE,TOOLS,VALIDATE,HUMAN'
      && /@media \(max-width: 1023px\) \{ \.pmv2-mini-rail \{ display: flex; \}/.test(railCss),
      `nodes=${railNodes.map(node => node.props['data-pm-mini-node']).join(',')} rail=${rail !== undefined}`)
    // K241: emergency stop twice blackouts the panel and terminates.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const callsBeforeBlackout = calls.length
    findAll(renderTools(), node => node.props?.['data-pm-pipeline-stop'] !== undefined)[0].props.onClick()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-pipeline-stop'] !== undefined)[0].props.onClick()
    await flush()
    const blackoutTree = renderTools()
    const blackoutRoot = findAll(blackoutTree, node => node.props?.['data-pm-tools'] !== undefined)[0]
    const blackoutCall = calls.slice(callsBeforeBlackout).find(call => call.body.args?.action === 'terminate')
    check('K241', String(blackoutRoot?.props.className ?? '').includes('pmv2-blackout')
      && blackoutCall !== undefined
      && blackoutCall.body.args.uri === 'pm://dsh/pipeline/s-idle'
      && blackoutCall.body.args.args.interrupt === true,
      `class=${blackoutRoot?.props.className} call=${JSON.stringify(blackoutCall?.body.args)}`)
    drainTimers()
    await flush()
    // K242: every TOOLS call row carries the pulse bar.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const pulseRows = findAll(renderTools(), node => node.props?.['data-pm-tool-active'] !== undefined)
    check('K242', pulseRows.length > 0
      && pulseRows.every(row => findAll(row, node => String(node.props?.className ?? '').split(' ').includes('pmv2-tool-pulse')).length === 1),
      `rows=${pulseRows.length}`)
    // K243: a passed VALIDATE verdict lights the HUMAN lane.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ validation: { verdict: 'pass', round: 1 } })] })
    drainTimers()
    await flush()
    const passTree = renderTools()
    const passLane = stageColumn(passTree, 'HUMAN')
    const passGate = findAll(passTree, node => node.props?.['data-pm-stage-verdict'] === 'pass')[0]
    check('K243', passLane !== undefined && passGate !== undefined
      && String(passLane.props.className).split(' ').includes('pmv2-human-pass'),
      `human=${passLane?.props.className} gate=${passGate?.props['data-pm-stage-verdict']}`)
    // K244: card arrive/bounce and link flash live in the motion layer.
    const flashCss = readMotionCss()
    check('K244', /\.pmv2-card-arrive/.test(flashCss) && /\.pmv2-card-bounce/.test(flashCss)
      && /\.pmv2-tool-new/.test(flashCss) && /\.pmv2-link-flash/.test(flashCss)
      && /@keyframes pmv2-s03-arrive/.test(flashCss) && /@keyframes pmv2-beam/.test(flashCss)
      && !/drop-shadow/.test(flashCss) && !/pmv2-tool-flash/.test(flashCss)
      && !/#[0-9a-f]{3,6}\b/i.test(flashCss),
      `css=${flashCss.length}`)
    // K236: pipe rows are a vertical text list — hovering paints a corridor
    // beam instead of cutting a cable through the list; delivery flashes too.
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', messages: [
      { seq: 1, from: 'EXECUTE', to: 'VALIDATE', delivered: true, text: 'one' },
      { seq: 2, from: 'VALIDATE', to: 'HUMAN', delivered: true, text: 'two' },
    ] }], pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'running', sessions: [{ sessionId: 's-run', title: 'Running session', state: 'running', live: true }] },
      VALIDATE: { state: 'running', sessions: [{ sessionId: 's-wait2', title: 'Waiting session 2', state: 'running', live: true }] },
    } })] })
    drainTimers()
    await flush()
    const motionSlot = (() => {
      const probe = [{ id: 'slot-probe', kind: 'pipe-deliver', seq: '0', from: 'EXECUTE', to: 'HUMAN', at: Date.now() }]
      const candidates = states.tools.map((entry, slot) => (Array.isArray(entry) && entry.length === 0 ? slot : -1)).filter(slot => slot >= 0)
      for (const slot of candidates) {
        const saved = states.tools[slot]
        try {
          states.tools[slot] = probe
          if (findAll(renderTools(), node => node.props?.['data-pm-bus-link'] !== undefined).length > 0) {
            states.tools[slot] = saved
            return slot
          }
        } catch { /* candidate slot is not the motion store */ }
        states.tools[slot] = saved
      }
      return -1
    })()
    let pipeMotionDrawer = pipeDrawerForPorts()
    pipeMotionDrawer = await pipeMotionDrawer
    findAll(pipeMotionDrawer ?? {}, node => node.props?.['data-pm-pipe-message'] === '1')[0].props.onMouseEnter()
    await flush()
    const hoverPipeTree = renderTools()
    const hoveredPipeRow = findAll(hoverPipeTree, node => node.props?.['data-pm-pipe-message'] === '1')[0]
    const hoverBeam = findAll(hoverPipeTree, node => node.props?.['data-pm-bus-link'] !== undefined)[0]
    findAll(pipeMotionDrawer ?? {}, node => node.props?.['data-pm-pipe-message'] === '1')[0].props.onMouseLeave()
    await flush()
    if (motionSlot >= 0) {
      states.tools[motionSlot] = [{ id: 'deliver-2', kind: 'pipe-deliver', seq: '2', from: 'VALIDATE', to: 'HUMAN', at: Date.now() }]
    }
    const deliverTree = renderTools()
    const deliverBeam = findAll(deliverTree, node => node.props?.['data-pm-bus-link'] !== undefined)[0]
    const pipeCable = linksOf(deliverTree).some(node => String(node.props['data-pm-link-from'] ?? '').startsWith('pipe:')
      || String(node.props['data-pm-link-to'] ?? '').startsWith('pipe:'))
    if (motionSlot >= 0) states.tools[motionSlot] = []
    check('K236', motionSlot >= 0
      && hoveredPipeRow?.props['data-pm-pipe-hover'] === '1'
      && hoverBeam?.props['data-pm-link-route'] === 'bus'
      && hoverBeam?.props['data-pm-link-from-lane'] === 'EXECUTE'
      && hoverBeam?.props['data-pm-link-to-lane'] === 'VALIDATE'
      && deliverBeam?.props['data-pm-link-route'] === 'bus'
      && deliverBeam?.props['data-pm-link-from-lane'] === 'VALIDATE'
      && deliverBeam?.props['data-pm-link-to-lane'] === 'HUMAN'
      && findAll(deliverTree, node => node.props?.['data-pm-link-kind'] === 'pipe').length === 0
      && pipeCable === false,
      `hover=${hoveredPipeRow?.props['data-pm-pipe-hover']} beam=${hoverBeam?.props['data-pm-link-from-lane']}->${hoverBeam?.props['data-pm-link-to-lane']} deliver=${deliverBeam?.props['data-pm-link-from-lane']}->${deliverBeam?.props['data-pm-link-to-lane']} cables=${linksOf(deliverTree).length}`)
    await closePipeDrawerShared()
    // ── visual cleanup: ports, lane routing, single stat row, selector tags ──
    // K245: every anchor the neural layer consumes exposes a port key.
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', messages: [
      { seq: 3, from: 'EXECUTE', to: 'VALIDATE', delivered: true, text: 'port' },
    ] }] })
    drainTimers()
    await flush()
    const portsTree = renderTools()
    const portKeys = findAll(portsTree, node => node.props?.['data-port-key'] !== undefined).map(node => node.props['data-port-key'])
    const portsDrawer = await openPipeDrawerShared()
    const drawerPortKeys = findAll(portsDrawer ?? {}, node => node.props?.['data-port-key'] !== undefined).map(node => node.props['data-port-key'])
    await closePipeDrawerShared()
    check('K245', portKeys.includes('card-left:s-sub') && portKeys.includes('card-right:s-sub')
      && portKeys.includes('tool-left:s-run:bash') && portKeys.includes('gate')
      && drawerPortKeys.includes('pipe:3'),
      `ports=${JSON.stringify(portKeys)} drawer=${JSON.stringify(drawerPortKeys)}`)
    // K246: adjacent live tool links need a running agent; non-adjacent lanes
    // route through the corridor (checked through Hover X-Ray).
    const routeItems = items.map(item => item.id === 's-idle'
      ? { ...item, status: { ...item.status, lane: 'RUN' } }
      : item)
    states.tools[0] = laneState({ items: routeItems, total: routeItems.length, pipelines: [pipelineOf({ stages: {
      ORCHESTRATE: { state: 'running', sessions: [{ sessionId: 's-idle', title: 'Idle session', state: 'running', live: true }] },
      EXECUTE: { state: 'running', sessions: [{ sessionId: 's-run', title: 'Running session', state: 'running', live: true }] },
      TOOLS: { state: 'running', servers: [], active: [
        { sessionId: 's-run', toolName: 'bash', at: Date.now() - 1000, callId: 'c1' },
        { sessionId: 's-idle', toolName: 'edit', at: Date.now() - 800, callId: 'c2' },
      ] },
    } })] })
    drainTimers()
    await flush()
    const routeTree = renderTools()
    const execToolLink = findAll(routeTree, node => node.props?.['data-pm-link-kind'] === 'tool'
      && node.props['data-pm-link-from'] === 'card-right:s-run')[0]
    cardOf(renderTools(), 's-idle').props.onMouseEnter()
    await flush()
    const xrayRouteTree = renderTools()
    const orchToolLink = findAll(xrayRouteTree, node => node.props?.['data-pm-link-kind'] === 'tool'
      && node.props['data-pm-link-from-lane'] === 'ORCHESTRATE')[0]
    cardOf(renderTools(), 's-idle').props.onMouseLeave()
    drainTimers()
    await flush()
    check('K246', execToolLink?.props['data-pm-link-from-lane'] === 'EXECUTE'
      && execToolLink?.props['data-pm-link-to-lane'] === 'TOOLS'
      && execToolLink?.props['data-pm-link-route'] === 'gutter'
      && orchToolLink?.props['data-pm-link-to-lane'] === 'TOOLS'
      && orchToolLink?.props['data-pm-link-route'] === 'bus',
      `exec=${execToolLink?.props['data-pm-link-route']} orch=${orchToolLink?.props['data-pm-link-route']} lanes=${orchToolLink?.props['data-pm-link-from-lane']}->${orchToolLink?.props['data-pm-link-to-lane']}`)
    // K247: one stat row per card; lastRun rows say "this round", others cumulative.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [
      { sessionId: 's-sub', title: 'Child', state: 'running', live: true,
        lastRun: { at: Date.now() - 60000, toolCalls: 3, tokens: 12400, durationMs: 5000, text: 'patched hub.ts' } },
      { sessionId: 's-run', title: 'Running session', state: 'running', live: true, tokens: 12400, toolCalls: 3 },
    ] } } })] })
    drainTimers()
    await flush()
    const statTree = renderTools()
    const roundCardStats = findAll(cardOf(statTree, 's-sub') ?? {}, node => node.props?.['data-pm-card-stats'] !== undefined)
    const roundDigest = findAll(cardOf(statTree, 's-sub') ?? {}, node => node.props?.['data-pm-card-digest'] !== undefined)
    const cumulativeStats = findAll(cardOf(statTree, 's-run') ?? {}, node => node.props?.['data-pm-card-stats'] !== undefined)[0]
    check('K247', roundCardStats.length === 1 && roundDigest.length === 1
      && roundCardStats[0] === roundDigest[0]
      && /this round/.test(textOf(roundCardStats[0]))
      && cumulativeStats !== undefined && findAll(cardOf(statTree, 's-run') ?? {}, node => node.props?.['data-pm-card-digest'] !== undefined).length === 0
      && /12\.4k tok/.test(textOf(cumulativeStats)) && /3 calls/.test(textOf(cumulativeStats))
      && /this round/.test(textOf(cumulativeStats)) === false,
      `roundRows=${roundCardStats.length} digestRows=${roundDigest.length} cumulative=${JSON.stringify(textOf(cumulativeStats ?? {}))}`)
    // K248: the trailing state pulls out of the title into its own span.
    const stateTitle = '你是多泳道演示中的「执行智 · idle'
    const stateItems = [...items, { id: 's-title', status: { lane: 'IDLE', title: stateTitle, queue: {} } }]
    states.tools[0] = laneState({ items: stateItems, total: stateItems.length, pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'idle', sessions: [{ sessionId: 's-title', title: stateTitle, state: 'idle', live: true }] },
    } })] })
    drainTimers()
    await flush()
    const stateCard = cardOf(renderTools(), 's-title')
    const titleSpan = findAll(stateCard ?? {}, node => String(node.props?.className ?? '').split(' ').includes('pmv2-card-title'))[0]
    const stateSpan = findAll(stateCard ?? {}, node => node.props?.['data-pm-card-state'] !== undefined)[0]
    check('K248', stateSpan?.props['data-pm-card-state'] === 'idle'
      && titleSpan !== undefined && titleSpan.props.title === stateTitle
      && String(textOf(titleSpan)).endsWith(' · idle') === false,
      `state=${stateSpan?.props['data-pm-card-state']} title=${JSON.stringify(textOf(titleSpan ?? {}))} attr=${JSON.stringify(titleSpan?.props.title)}`)
    // K249: one combined policy button, no bare Edit control.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stagePolicies: { VALIDATE: { preset: 'readonly' } }, stages: {
      VALIDATE: { state: 'idle', sessions: [{ sessionId: 's-wait2', title: 'Waiting session 2', state: 'idle', live: true }] },
    } })] })
    drainTimers()
    await flush()
    const presetTree = renderTools()
    const policyButtons = findAll(presetTree, node => node.props?.['data-pm-stage-policy'] !== undefined)
    const presetButton = policyButtons[0]
    const bareEdit = findAll(presetTree, node => node.props?.['data-pm-stage-policy-edit'] !== undefined
      && /^Edit$/.test(textOf(node)))
    states.tools[0] = laneState({ pipelines: [pipelineOf({})] })
    drainTimers()
    await flush()
    const noPresetButton = findAll(renderTools(), node => node.props?.['data-pm-stage-policy'] !== undefined)[0]
    check('K249', policyButtons.length === 1
      && presetButton?.props['data-pm-stage-policy'] === 'readonly'
      && presetButton?.props['data-pm-stage-policy-edit'] === '1'
      && /readonly/.test(textOf(presetButton))
      && bareEdit.length === 0
      && noPresetButton?.props['data-pm-stage-policy'] === 'none'
      && /preset: none/.test(textOf(noPresetButton)),
      `count=${policyButtons.length} preset=${presetButton?.props['data-pm-stage-policy']} none=${noPresetButton?.props['data-pm-stage-policy']}`)
    // K250: with no servers/active calls the TOOLS stage is one collapsed bar;
    // once a server (or call) exists, the history zone lists finished calls.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { TOOLS: {
      state: 'idle', servers: [], active: [],
      recent: [{ sessionId: 's-run', toolName: 'bash', at: Date.now() - 3000 }],
    } } })] })
    drainTimers()
    await flush()
    const historyTree = renderTools()
    const collapsedTools = findAll(historyTree, node => node.props?.['data-pm-tool-empty'] !== undefined)[0]
    const toolLinkCount = linksOf(historyTree).filter(node => node.props['data-pm-link-kind'] === 'tool').length
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { TOOLS: {
      state: 'idle', servers: [{ id: 'files', label: 'Files', state: 'ready' }], active: [],
      recent: [{ sessionId: 's-run', toolName: 'bash', at: Date.now() - 3000 }],
    } } })] })
    drainTimers()
    await flush()
    const staffedTree = renderTools()
    const historyZone = findAll(staffedTree, node => node.props?.['data-pm-tool-zone'] === 'history')[0]
    const recentRow = findAll(staffedTree, node => node.props?.['data-pm-tool-recent'] !== undefined)[0]
    check('K250', collapsedTools?.props['data-pm-tool-collapsed'] === '1'
      && /No services/.test(textOf(collapsedTools))
      && toolLinkCount === 0
      && historyZone !== undefined && recentRow?.props['data-pm-tool-recent'] === 's-run:bash'
      && stageColumn(historyTree, 'TOOLS')?.props['data-pm-stage-state'] === 'idle',
      `collapsed=${textOf(collapsedTools ?? {})} history=${historyZone !== undefined} recent=${recentRow?.props['data-pm-tool-recent']} links=${toolLinkCount}`)
    // K251: nav pipeline buttons use short session tags with a full-id tooltip.
    const uuidRoot = 'session-12345678-aaaa-bbbb-cccc-123456789abc'
    states.tools[0] = laneState({ pipelines: [
      pipelineOf({ rootSessionId: uuidRoot, title: 'Long uuid run' }),
      pipelineOf({ rootSessionId: 's-idle', title: 'Idle session' }),
    ] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    const uuidOption = findAll(renderTools(), node => node.props?.['data-pm-nav-pipeline'] === uuidRoot)[0]
    check('K251', uuidOption !== undefined
      && textOf(uuidOption).endsWith('#789abc')
      && textOf(uuidOption).includes(uuidRoot) === false
      && String(uuidOption.props.title).includes(uuidRoot),
      `option=${JSON.stringify(textOf(uuidOption ?? {}))} title=${JSON.stringify(uuidOption?.props.title)}`)
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    // K252: long card titles truncate through the dedicated title class.
    const titleCss = readMotionCss()
    check('K252', /\.pmv2-card-title/.test(titleCss) && /text-overflow: ellipsis/.test(titleCss)
      && /white-space: nowrap/.test(titleCss) && !/#[0-9a-f]{3,6}\b/i.test(titleCss),
      `css=${titleCss.length}`)
    // ── corridor geometry: bus channel, idle gate, age slot, no-cap budget ──
    // K253: the 28px fibre corridor sits between the pipe strip and the lanes;
    // hovering a pipe row never spawns a cable that references the row.
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', messages: [
      { seq: 1, from: 'EXECUTE', to: 'VALIDATE', delivered: true, text: 'corridor' },
    ] }] })
    drainTimers()
    await flush()
    const channelTree = renderTools()
    const channelNodes = findAll(channelTree, node => node.props?.['data-pm-bus-channel'] !== undefined)
    const preOrder = findAll(channelTree, () => true)
    const pipeIndex = preOrder.findIndex(node => node.props?.['data-pm-pipe'] !== undefined)
    const channelIndex = preOrder.findIndex(node => node.props?.['data-pm-bus-channel'] !== undefined)
    const stagesIndex = preOrder.findIndex(node => node.props?.['data-pm-stages'] !== undefined)
    const k253Drawer = await openPipeDrawerShared()
    findAll(k253Drawer ?? {}, node => node.props?.['data-pm-pipe-message'] === '1')[0].props.onMouseEnter()
    await flush()
    const hoveredCorridor = renderTools()
    const pipeCables = linksOf(hoveredCorridor).filter(node => /pipe:/.test(String(node.props['data-pm-link-from'] ?? '')
      + String(node.props['data-pm-link-to'] ?? '')))
    findAll(k253Drawer ?? {}, node => node.props?.['data-pm-pipe-message'] === '1')[0].props.onMouseLeave()
    await flush()
    await closePipeDrawerShared()
    await flush()
    const corridorCss = readMotionCss()
    check('K253', channelNodes.length === 1 && pipeIndex >= 0 && pipeIndex < channelIndex && channelIndex < stagesIndex
      && /\.pmv2-bus-channel/.test(corridorCss) && /background-size: 1px 100%/.test(corridorCss)
      && !/repeating-linear-gradient/.test(corridorCss) && pipeCables.length === 0,
      `channels=${channelNodes.length} order=${pipeIndex}<${channelIndex}<${stagesIndex} cables=${pipeCables.length}`)
    // K254: a stale active call for an idle agent paints no cable (double gate).
    const idleItems = items.map(item => item.id === 's-run'
      ? { ...item, status: { ...item.status, lane: 'IDLE' } }
      : item)
    const staleToolsStage = { state: 'running', servers: [], active: [{ sessionId: 's-run', toolName: 'bash', at: Date.now() - 1000 }] }
    states.tools[0] = laneState({ items: idleItems, total: idleItems.length, pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'running', sessions: [{ sessionId: 's-run', title: 'Running session', state: 'running', live: true }] },
      TOOLS: staleToolsStage,
    } })] })
    drainTimers()
    await flush()
    const idleGateLinks = linksOf(renderTools()).length
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'running', sessions: [{ sessionId: 's-run', title: 'Running session', state: 'running', live: true }] },
      TOOLS: staleToolsStage,
    } })] })
    drainTimers()
    await flush()
    const runGateTree = renderTools()
    const runGateLink = findAll(runGateTree, node => node.props?.['data-pm-link-kind'] === 'tool')[0]
    check('K254', idleGateLinks === 0 && runGateLink?.props['data-pm-link-from'] === 'card-right:s-run',
      `idleLinks=${idleGateLinks} runLink=${runGateLink?.props['data-pm-link-from']}`)
    // K255: the last-run age is its own slot, not part of the digest summary.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [
      { sessionId: 's-sub', title: 'Child', state: 'running', live: true,
        lastRun: { at: Date.now() - 60000, toolCalls: 3, tokens: 12400, text: 'patched' } },
    ] } } })] })
    drainTimers()
    await flush()
    const ageCard = cardOf(renderTools(), 's-sub')
    const ageStats = findAll(ageCard ?? {}, node => node.props?.['data-pm-card-stats'] !== undefined)[0]
    const ageNode = findAll(ageCard ?? {}, node => node.props?.['data-pm-card-age'] !== undefined)[0]
    const ageSummaryNode = findAll(ageStats ?? {}, node => node.props?.key === 'text')[0]
    check('K255', String(ageStats?.props['data-pm-card-digest'] ?? '').includes('3 calls')
      && String(ageStats?.props['data-pm-card-digest'] ?? '').includes('12.4k fresh tok')
      && ageNode !== undefined && /1m/.test(textOf(ageNode))
      && /1m/.test(textOf(ageSummaryNode)) === false,
      `digest=${JSON.stringify(ageStats?.props['data-pm-card-digest'])} age=${JSON.stringify(textOf(ageNode ?? {}))} summary=${JSON.stringify(textOf(ageSummaryNode ?? {}))}`)
    // K256: stage entries without a live agent render the split fallback card.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'idle', sessions: [
      { sessionId: 's-ghost', title: 'Ghost worker', state: 'idle' },
    ] } } })] })
    drainTimers()
    await flush()
    const fallbackTree = renderTools()
    const fallbackCard = findAll(fallbackTree, node => node.props?.['data-pm-stage-card'] === 'EXECUTE'
      && node.props?.['data-pm-session'] === 's-ghost')[0]
    const fallbackTitle = findAll(fallbackCard ?? {}, node => String(node.props?.className ?? '').split(' ').includes('pmv2-card-title'))[0]
    const fallbackState = findAll(fallbackCard ?? {}, node => node.props?.['data-pm-card-state'] !== undefined)[0]
    check('K256', fallbackCard !== undefined
      && String(fallbackCard.props.className ?? '').includes('pmv2-card-active') === false
      && String(fallbackCard.props.className ?? '').includes('pmv2-card-retired') === false
      && fallbackTitle !== undefined && textOf(fallbackTitle) === 'Ghost worker'
      && fallbackState?.props['data-pm-card-state'] === 'idle' && textOf(fallbackState) === 'idle'
      && textOf(fallbackCard) !== 'Ghost worker · idle',
      `card=${fallbackCard?.props.className} title=${JSON.stringify(textOf(fallbackTitle ?? {}))} state=${JSON.stringify(textOf(fallbackState ?? {}))}`)
    // K257: uncapped tokens are display-only; the ratio bar follows the turn cap.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: { maxTurns: 3, turnsUsed: 1, maxTokens: 0, tokensUsed: 1349521926 } })] })
    drainTimers()
    await flush()
    const noCapTree = renderTools()
    const noCapChip = findAll(noCapTree, node => node.props?.['data-pm-pipeline-budget'] !== undefined)[0]
    const noCapBar = findAll(noCapTree, node => node.props?.['data-pm-budget-ratio'] !== undefined)[0]
    check('K257', /1\.3B fresh tok/.test(String(noCapChip?.props.title))
      && noCapBar?.props['data-pm-budget-ratio'] === '33',
      `text=${JSON.stringify(String(noCapChip?.props.title))} ratio=${noCapBar?.props['data-pm-budget-ratio']}`)
    // K258: hovering a row in the pipe drawer leaves the topbar notice alone.
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', count: 2, undelivered: 1, messages: [
      { seq: 1, from: 'EXECUTE', to: 'VALIDATE', delivered: true, text: 'a' },
      { seq: 2, from: 'VALIDATE', to: 'HUMAN', delivered: false, text: 'b' },
    ] }] })
    drainTimers()
    await flush()
    const noticeSnapshot = () => {
      const notice = pipeNoticeOf(renderTools())
      return { text: textOf(notice), count: notice?.props['data-pm-pipe-count'],
        undelivered: notice?.props['data-pm-pipe-undelivered'], padding: notice?.props.style?.padding }
    }
    const drawerSnapshot = () => {
      const drawer = findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
      const badge = findAll(drawer ?? {}, node => node.props?.['data-pm-pipe-undelivered-badge'] !== undefined)[0]
      const list = findAll(drawer ?? {}, node => node.props?.['data-pm-pipe-list'] !== undefined)[0]
      return { list: list?.props['data-pm-pipe-list'], badge: textOf(badge ?? {}) }
    }
    const beforeHoverHeader = noticeSnapshot()
    const pipeHoverDrawer = await openPipeDrawerShared()
    const beforeHoverDrawer = drawerSnapshot()
    findAll(pipeHoverDrawer ?? {}, node => node.props?.['data-pm-pipe-message'] === '2')[0].props.onMouseEnter()
    await flush()
    const afterHoverHeader = noticeSnapshot()
    const afterHoverDrawer = drawerSnapshot()
    findAll(pipeHoverDrawer ?? {}, node => node.props?.['data-pm-pipe-message'] === '2')[0].props.onMouseLeave()
    await flush()
    await closePipeDrawerShared()
    check('K258', beforeHoverHeader.text === afterHoverHeader.text
      && beforeHoverHeader.count === afterHoverHeader.count
      && beforeHoverHeader.undelivered === afterHoverHeader.undelivered
      && beforeHoverHeader.padding === afterHoverHeader.padding
      && beforeHoverDrawer.list === afterHoverDrawer.list
      && beforeHoverDrawer.badge === afterHoverDrawer.badge,
      `notice=${JSON.stringify([beforeHoverHeader.count, afterHoverHeader.count])} drawer=${JSON.stringify([beforeHoverDrawer.badge, afterHoverDrawer.badge])}`)
    // ── Phase 1: fresh tokens, model chips, cost meters, model policy ──────
    // K259: stage member model projection (card chip). NOTE: client's
    // stageSessions() currently drops member model/modelInfo, so a payload-only
    // seed cannot paint the chip; the contract assertions stay behind a guard
    // until that plumbing lands (see detail).
    const modelMember = { sessionId: 's-sub', title: 'Child', state: 'running', live: true,
      model: 'opencode-go/qwen3.8-max', modelInfo: { provider: 'opencode-go', model: 'qwen3.8-max', reasoningEffort: 'high' } }
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [modelMember] } } })] })
    drainTimers()
    await flush()
    const modelCard = cardOf(renderTools(), 's-sub')
    const modelMeta = findAll(modelCard ?? {}, node => node.props?.['data-pm-card-model'] !== undefined)[0]
    const memberModelVisible = modelMeta !== undefined
    check('K259', modelCard !== undefined && memberModelVisible
      && modelMeta.props['data-pm-card-model'] === 'qwen3.8'
      && /qwen3\.8/.test(textOf(modelMeta))
      && /opencode-go\/qwen3\.8-max/.test(String(modelMeta.props.title)) && /high/.test(String(modelMeta.props.title)),
      `chip=${memberModelVisible} text=${JSON.stringify(textOf(modelMeta ?? {}))} title=${JSON.stringify(modelMeta?.props.title)}`)
    // K259b: the chip rendering itself works from the agent projection fallback.
    const agentModelItems = items.map(item => item.id === 's-sub'
      ? { ...item, status: { ...item.status, model: 'opencode-go/qwen3.8-max', modelInfo: { provider: 'opencode-go', model: 'qwen3.8-max', reasoningEffort: 'high' } } }
      : item)
    states.tools[0] = laneState({ items: agentModelItems, total: agentModelItems.length, pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [{ sessionId: 's-sub', title: 'Child', state: 'running', live: true }] } } })] })
    drainTimers()
    await flush()
    const agentModelChip = findAll(cardOf(renderTools(), 's-sub') ?? {}, node => node.props?.['data-pm-card-model'] !== undefined)[0]
    const effortTitle = String(agentModelChip?.props.title ?? '')
    check('K259b', agentModelChip?.props['data-pm-card-model'] === 'qwen3.8'
      && /qwen3\.8/.test(textOf(agentModelChip))
      && /high/.test(effortTitle),
      `chip=${JSON.stringify(textOf(agentModelChip ?? {}))} title=${JSON.stringify(agentModelChip?.props.title)}`)
    // K260: cumulative split cost stats (fresh/cached/cost with *). Same
    // stageSessions projection gap as K259; guarded until fixed.
    const costMember = { sessionId: 's-sub', title: 'Child', state: 'running', live: true,
      tokens: 14400, toolCalls: 3, freshTokens: 12400, cacheReadTokens: 2000,
      cost: 0.1234, costIncomplete: true, currency: 'USD' }
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [costMember] } } })] })
    drainTimers()
    await flush()
    const cumulativeChip = findAll(cardOf(renderTools(), 's-sub') ?? {}, node => node.props?.['data-pm-card-stats'] !== undefined)[0]
    const cumulativeText = textOf(cumulativeChip)
    const cumulativeSplit = /cached/.test(cumulativeText) && /0\.1234 USD \*/.test(cumulativeText)
    check('K260', cumulativeChip !== undefined && cumulativeSplit && /12\.4k fresh tok/.test(cumulativeText),
      `text=${JSON.stringify(cumulativeText)}`)
    // K260b: the last-run digest path carries fresh/cached/cost from lastRun.
    const runCostMember = { sessionId: 's-sub', title: 'Child', state: 'running', live: true,
      lastRun: { at: Date.now() - 60000, toolCalls: 3, freshTokens: 12400, cacheReadTokens: 2000,
        cost: 0.5, costIncomplete: true, currency: 'USD', text: 'run' } }
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [runCostMember] } } })] })
    drainTimers()
    await flush()
    const runCostChip = findAll(cardOf(renderTools(), 's-sub') ?? {}, node => node.props?.['data-pm-card-stats'] !== undefined)[0]
    check('K260b', /12\.4k fresh tok/.test(textOf(runCostChip)) && /2\.0k cached/.test(textOf(runCostChip))
      && /0\.5000 USD \*/.test(textOf(runCostChip)),
      `text=${JSON.stringify(textOf(runCostChip ?? {}))}`)
    // K261: budget drawer renders stage and by-model breakdown rows.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: {
      maxTurns: 10, turnsUsed: 2, maxTokens: 10000, freshTokensUsed: 4000, cacheReadTokensUsed: 1500,
      maxCost: 2, costUsed: 0.75, costCurrency: 'USD', costIncomplete: true,
      stages: {
        EXECUTE: { freshTokens: 3000, cacheReadTokens: 1000, cost: 0.5, costIncomplete: false },
        VALIDATE: { freshTokens: 1000, cacheReadTokens: 500, cost: 0.25, costIncomplete: true },
      },
      byModel: { 'opencode-go/qwen3.8-max': { input: 3000, cacheWrite: 200, output: 800, cacheRead: 1500 } },
    } })] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-budget-capsule'] !== undefined)[0].props.onClick()
    await flush()
    const breakdownTree = renderTools()
    const breakdownDrawer = findAll(breakdownTree, node => node.props?.['data-pm-inspector'] !== undefined)[0]
    const stageRows = findAll(breakdownDrawer ?? {}, node => node.props?.['data-pm-budget-stage-row'] !== undefined)
    const modelRows = findAll(breakdownDrawer ?? {}, node => node.props?.['data-pm-budget-model-row'] !== undefined)
    const costRow = findAll(breakdownDrawer ?? {}, node => node.props?.['data-pm-budget-row'] === 'costUsed')[0]
    check('K261', breakdownDrawer?.props['data-pm-inspector'] === 'budget'
      && stageRows.map(node => node.props['data-pm-budget-stage-row']).join(',') === 'EXECUTE,VALIDATE'
      && modelRows.map(node => node.props['data-pm-budget-model-row']).join(',') === 'opencode-go/qwen3.8-max'
      && /\*/.test(textOf(costRow))
      && /\*/.test(textOf(stageRows[1] ?? {})),
      `stages=${stageRows.map(node => node.props['data-pm-budget-stage-row']).join(',')} models=${modelRows.length} cost=${JSON.stringify(textOf(costRow ?? {}))}`)
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    // K262: config drawer hosts the model-policy form and current overrides.
    const policyPipeline = pipelineOf({ modelPolicies: { EXECUTE: { default: { provider: 'p', model: 'm1' }, coding: { provider: 'q', model: 'm2' } } } })
    states.tools[0] = laneState({ pipelines: [policyPipeline] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-config-open'] !== undefined)[0].props.onClick()
    await flush()
    const configDrawer = findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
    // The config effect sets this synchronously in a real browser; the stub does
    // not re-run effects, so locate the hook slot with a probe and open it.
    const modelPolicySlot = (() => {
      const candidates = states.tools.map((entry, slot) => (entry === false ? slot : -1)).filter(slot => slot >= 0)
      for (const slot of candidates) {
        const saved = states.tools[slot]
        states.tools[slot] = true
        try {
          if (findAll(renderTools(), node => node.props?.['data-pm-model-policy-form'] !== undefined).length === 1) {
            states.tools[slot] = saved
            return slot
          }
        } catch { /* candidate slot is not the policy open flag */ }
        states.tools[slot] = saved
      }
      return -1
    })()
    if (modelPolicySlot >= 0) states.tools[modelPolicySlot] = true
    await flush()
    const currentPolicy = findAll(renderTools(), node => node.props?.['data-pm-model-policy-current'] !== undefined)[0]
    const policyForm = findAll(renderTools(), node => node.props?.['data-pm-model-policy-form'] !== undefined)[0]
    const policyStageSelect = findAll(policyForm ?? {}, node => node.props?.['data-pm-model-policy-stage'] !== undefined)[0]
    const policyInputs = {
      role: findAll(policyForm ?? {}, node => node.props?.['data-pm-model-policy-role'] !== undefined)[0],
      provider: findAll(policyForm ?? {}, node => node.props?.['data-pm-model-policy-provider'] !== undefined)[0],
      model: findAll(policyForm ?? {}, node => node.props?.['data-pm-model-policy-model'] !== undefined)[0],
    }
    policyInputs.provider.props.onChange({ target: { value: 'acme' } })
    policyInputs.model.props.onChange({ target: { value: 'm1' } })
    await flush()
    const callsBeforePolicySave = calls.length
    findAll(renderTools(), node => node.props?.['data-pm-model-policy-save'] !== undefined)[0].props.onClick()
    await flush()
    const policySaveCall = calls.slice(callsBeforePolicySave).find(call => call.body.args?.action === 'set_model_policy')
    const callsBeforePolicyClear = calls.length
    findAll(renderTools(), node => node.props?.['data-pm-model-policy-clear'] !== undefined)[0].props.onClick()
    await flush()
    const pendingClearTree = renderTools()
    check('K262', configDrawer?.props['data-pm-inspector'] === 'config'
      && /EXECUTE → p\/m1/.test(textOf(currentPolicy)) && /EXECUTE:coding → q\/m2/.test(textOf(currentPolicy))
      && /EXECUTE → p\/m1/.test(currentPolicy?.props.title ?? '')
      && policyForm !== undefined && policyStageSelect !== undefined && policyInputs.role !== undefined
      && policySaveCall !== undefined && policySaveCall.body.args.uri === 'pm://dsh/pipeline/s-idle'
      && JSON.stringify(policySaveCall.body.args.args) === JSON.stringify({ stage: 'EXECUTE', role: 'default', provider: 'acme', model: 'm1' })
      && calls.length === callsBeforePolicyClear
      && findAll(pendingClearTree, node => node.props?.['data-pm-model-policy-clear-confirm'] !== undefined).length === 1,
      `current=${JSON.stringify(textOf(currentPolicy ?? {}))} save=${JSON.stringify(policySaveCall?.body.args.args)}`)
    findAll(pendingClearTree, node => node.props?.['data-pm-model-policy-clear-confirm'] !== undefined)[0].props.onClick()
    await flush()
    const clearedTree = renderTools()
    const policyClearCall = calls.slice(callsBeforePolicyClear).find(call => call.body.args?.action === 'set_model_policy')
    const undoStrip = findAll(clearedTree, node => node.props?.['data-pm-undo-strip'] !== undefined)[0]
    check('K262b', policyClearCall?.body.args.action === 'set_model_policy'
      && JSON.stringify(policyClearCall?.body.args.args) === JSON.stringify({ stage: 'EXECUTE', role: 'default', clear: true })
      && undoStrip?.props['data-pm-undo-strip'] === 'model-policy'
      && /Model override cleared/.test(textOf(undoStrip ?? {})),
      `clear=${JSON.stringify(policyClearCall?.body.args.args)} undo=${undoStrip?.props['data-pm-undo-strip']}`)
    const callsBeforeUndo = calls.length
    await findAll(clearedTree, node => node.props?.['data-pm-undo'] !== undefined)[0].props.onClick()
    await flush()
    check('K262c', calls.length === callsBeforeUndo + 1 && bodyOf().args.action === 'set_model_policy'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ stage: 'EXECUTE', role: 'default', provider: 'p', model: 'm1' }),
      JSON.stringify(bodyOf().args.args))
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    // K263: cost budget lives in the capsule title + drawer totals row.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: { maxTurns: 0, maxTokens: 0, maxToolCalls: 0, maxCost: 2.5, costUsed: 1.25, costIncomplete: false, costCurrency: 'USD' } })] })
    drainTimers()
    await flush()
    const pricedChip = findAll(renderTools(), node => node.props?.['data-pm-budget-capsule'] !== undefined)[0]
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: { maxTurns: 0, maxTokens: 0, maxToolCalls: 0, maxCost: 2.5, costUsed: 1.25, costIncomplete: true, costCurrency: 'USD' } })] })
    drainTimers()
    await flush()
    const incompleteChip = findAll(renderTools(), node => node.props?.['data-pm-budget-capsule'] !== undefined)[0]
    findAll(renderTools(), node => node.props?.['data-pm-budget-capsule'] !== undefined)[0].props.onClick()
    await flush()
    const incompleteCostRow = findAll(renderTools(), node => node.props?.['data-pm-budget-row'] === 'costUsed')[0]
    check('K263', /1\.2500 USD\/2\.5/.test(String(pricedChip?.props.title))
      && /\*/.test(String(incompleteChip?.props.title))
      && /1\.250000 USD/.test(textOf(incompleteCostRow))
      && /\*/.test(textOf(incompleteCostRow)),
      `priced=${JSON.stringify(String(pricedChip?.props.title))} incomplete=${JSON.stringify(textOf(incompleteCostRow ?? {}))}`)
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    // K264: a cost-only budget drives the compact capsule ratio.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: { maxTurns: 0, maxTokens: 0, maxToolCalls: 0, maxCost: 2, costUsed: 1, pressure: 50 } })] })
    drainTimers()
    await flush()
    const costBar = findAll(renderTools(), node => node.props?.['data-pm-budget-ratio'] !== undefined)[0]
    check('K264', costBar?.props['data-pm-budget-ratio'] === '50'
      && /50%/.test(textOf(costBar)),
      `ratio=${costBar?.props['data-pm-budget-ratio']} text=${JSON.stringify(textOf(costBar ?? {}))}`)
    // K265: legacy token payload shows the fresh meter in the capsule title.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: { maxTurns: 5, turnsUsed: 1, tokensUsed: 3000, maxTokens: 0 } })] })
    drainTimers()
    await flush()
    const legacyTree = renderTools()
    const legacyChip = findAll(legacyTree, node => node.props?.['data-pm-budget-capsule'] !== undefined)[0]
    check('K265', /3\.0k fresh tok/.test(String(legacyChip?.props.title))
      && findAll(legacyTree, node => node.props?.['data-pm-counter'] !== undefined).length === 0
      && findAll(legacyTree, node => node.props?.['data-pm-animated'] !== undefined).length === 0,
      `title=${JSON.stringify(String(legacyChip?.props.title))} counters=${findAll(legacyTree, node => node.props?.['data-pm-counter'] !== undefined).length}`)
    // ── second calibration: unpriced routes, legacy ledger, partial money ──
    // K266: all participating routes unpriced reads as "unpriced".
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: {
      maxTurns: 0, maxTokens: 0, maxToolCalls: 0, maxCost: 0, costUsed: 0,
      costIncomplete: true, pricedRoutes: 0, unpricedRoutes: 2, costCurrency: 'USD',
    } })] })
    drainTimers()
    await flush()
    const unpricedTree = renderTools()
    const unpricedChip = findAll(unpricedTree, node => node.props?.['data-pm-budget-capsule'] !== undefined)[0]
    const unpricedTitle = String(unpricedChip?.props.title)
    check('K266', /(unpriced|未定价)/.test(unpricedTitle) && /0\.0000/.test(unpricedTitle) === false
      && /(unpriced|未定价)/.test(textOf(unpricedChip)),
      `title=${JSON.stringify(unpricedTitle)} text=${JSON.stringify(textOf(unpricedChip ?? {}))}`)
    // K266b: partially priced routes keep money + the incomplete marker.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: {
      maxTurns: 0, maxTokens: 0, maxToolCalls: 0, maxCost: 2.5, costUsed: 1.25,
      costIncomplete: true, pricedRoutes: 1, unpricedRoutes: 1, costCurrency: 'USD',
    } })] })
    drainTimers()
    await flush()
    const partialChip = findAll(renderTools(), node => node.props?.['data-pm-budget-capsule'] !== undefined)[0]
    check('K266b', /1\.2500 USD/.test(String(partialChip?.props.title)) && /\*/.test(String(partialChip?.props.title))
      && /(unpriced|未定价)/.test(String(partialChip?.props.title)) === false,
      `title=${JSON.stringify(String(partialChip?.props.title))}`)
    // K267: the legacy aggregate ledger is reported separately, not as fresh.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: {
      maxTurns: 0, maxTokens: 1200000, legacyTokensUsed: 1400000000, legacyUnbucketed: true,
      tokensUsed: 1410000000, freshTokensUsed: 780000, cacheReadTokensUsed: 22000000,
      maxCost: 2, costUsed: 0.5, costIncomplete: true, pricedRoutes: 1, unpricedRoutes: 0, costCurrency: 'USD',
    } })] })
    drainTimers()
    await flush()
    const ledgerTree = renderTools()
    const ledgerChip = findAll(ledgerTree, node => node.props?.['data-pm-budget-capsule'] !== undefined)[0]
    const ledgerTitle = String(ledgerChip?.props.title)
    const ledgerBar = findAll(ledgerTree, node => node.props?.['data-pm-budget-ratio'] !== undefined)[0]
    check('K267', /legacy 1\.4B/.test(ledgerTitle)
      && /780\.0k\/1\.2M fresh/.test(ledgerTitle)
      && /1\.4B fresh/.test(ledgerTitle) === false
      && ledgerBar?.props['data-pm-budget-ratio'] === '65',
      `title=${JSON.stringify(ledgerTitle)} ratio=${ledgerBar?.props['data-pm-budget-ratio']}`)
    // K267b: member/member-last-run costs say "unpriced" when routes are not priced.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [
      { sessionId: 's-sub', title: 'Child', state: 'running', live: true, freshTokens: 1000, cacheReadTokens: 200,
        cost: 0, costIncomplete: true, pricedRoutes: 0, unpricedRoutes: 2, currency: 'USD', tokens: 1200, toolCalls: 2 },
      { sessionId: 's-run', title: 'Running session', state: 'running', live: true,
        lastRun: { at: Date.now() - 60000, toolCalls: 1, freshTokens: 500, cost: 0, costIncomplete: true,
          pricedRoutes: 0, unpricedRoutes: 2, currency: 'USD', text: 'run' } },
    ] } } })] })
    drainTimers()
    await flush()
    const memberCostTree = renderTools()
    const memberCost = findAll(cardOf(memberCostTree, 's-sub') ?? {}, node => node.props?.['data-pm-card-stats'] !== undefined)[0]
    const runCost = findAll(cardOf(memberCostTree, 's-run') ?? {}, node => node.props?.['data-pm-card-stats'] !== undefined)[0]
    check('K267b', /(unpriced|未定价)/.test(textOf(memberCost)) && /0\.0000/.test(textOf(memberCost)) === false
      && /(unpriced|未定价)/.test(textOf(runCost)),
      `member=${JSON.stringify(textOf(memberCost ?? {}))} run=${JSON.stringify(textOf(runCost ?? {}))}`)
    // K268: legacy + partial pricing keeps the priced money (with *).
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: {
      maxTurns: 0, maxTokens: 0, maxCost: 2.5, costUsed: 1.25, costIncomplete: true,
      pricedRoutes: 1, unpricedRoutes: 2, costCurrency: 'USD',
      legacyTokensUsed: 1400000000, legacyUnbucketed: true, tokensUsed: 1410000000, freshTokensUsed: 780000,
    } })] })
    drainTimers()
    await flush()
    const mixedTree = renderTools()
    const mixedChip = findAll(mixedTree, node => node.props?.['data-pm-budget-capsule'] !== undefined)[0]
    const mixedTitle = String(mixedChip?.props.title)
    check('K268', /1\.2500 USD\/2\.5 \*/.test(mixedTitle) && /legacy 1\.4B/.test(mixedTitle)
      && /(unpriced|未定价) ·/.test(mixedTitle) === false,
      `title=${JSON.stringify(mixedTitle)}`)
    // ── Route A: transcript drawer, capsules, geometry, pure helpers ───────
    const baseFetchForTranscript = globalThis.fetch
    const transcriptCalls = []
    let transcriptQueue = []
    const mockTranscriptFetch = () => {
      globalThis.fetch = async (url, init) => {
        const request = JSON.parse(init.body)
        if (request.verb === 'invoke' && request.args?.action === 'transcript') {
          transcriptCalls.push(request.args)
          const response = transcriptQueue.shift() ?? { live: true, rows: [] }
          return { ok: true, json: async () => ({ ok: true, value: { ok: true, code: 'OK', data: response } }) }
        }
        return baseFetchForTranscript(url, init)
      }
    }
    const transcriptTree = () => renderTools()
    const inspectorOf = tree => findAll(tree, node => node.props?.['data-pm-inspector'] !== undefined)[0]
    const refreshInspector = async () => {
      findAll(renderTools(), node => node.props?.['data-pm-inspector-refresh'] !== undefined)[0].props.onClick()
      await flush(120)
      return transcriptTree()
    }
    // The stub harness never re-runs state effects after mount, so the drawer's
    // initial transcript state is seeded through its hook slot: locate the slot
    // once with a probe row, then write the real session state before refresh.
    const inspectorTranscriptSlot = () => {
      const probe = { sessionId: 's-run', loading: false, rows: [{ seq: 99, type: 'user', text: 'SLOT-PROBE' }],
        error: null, live: true, readOnly: false, hasMore: false, nextBefore: null, seq: 0, at: Date.now() }
      const candidates = states.tools.map((entry, slot) => (entry === null ? slot : -1)).filter(slot => slot >= 0)
      for (const slot of candidates) {
        const saved = states.tools[slot]
        states.tools[slot] = probe
        try {
          if (/SLOT-PROBE/.test(textOf(inspectorOf(renderTools())))) { states.tools[slot] = saved; return slot }
        } catch { /* candidate slot is not the transcript store */ }
        states.tools[slot] = saved
      }
      return -1
    }
    const seedTranscriptState = (slot, sessionId) => {
      if (slot < 0) return
      states.tools[slot] = { sessionId, loading: false, rows: [], error: null,
        live: true, readOnly: false, hasMore: false, nextBefore: null, seq: 0, at: Date.now() }
    }
    // K269: transcript rows (user/assistant+tool-call/result) in order, live mode.
    transcriptQueue = [{ live: true, readOnly: false, hasMore: false, rows: [
      { seq: 1, type: 'user', text: 'hello operator' },
      { seq: 2, type: 'assistant', reasoning: 'thinking about it', toolCalls: [{ name: 'bash', callId: 'c1', input: '{"cmd":"ls"}' }] },
      { seq: 3, type: 'tool-result', text: 'file.txt', isError: false },
    ] }]
    transcriptCalls.length = 0
    mockTranscriptFetch()
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    cardOf(renderTools(), 's-run').props.onClick({ target: {} })
    await flush()
    const transcriptSlot = inspectorTranscriptSlot()
    seedTranscriptState(transcriptSlot, 's-run')
    const loadedInspector = await refreshInspector()
    const transcriptSessionDrawer = inspectorOf(loadedInspector)
    const transcriptBox = findAll(transcriptSessionDrawer ?? {}, node => node.props?.['data-pm-inspector-transcript'] !== undefined)[0]
    const transcriptRows = findAll(transcriptBox ?? {}, node => node.props?.['data-pm-transcript-row'] !== undefined)
    const readonlyMode = findAll(transcriptSessionDrawer ?? {}, node => node.props?.['data-pm-inspector-readonly'] !== undefined)[0]
    const transcriptPre = findAll(transcriptBox ?? {}, node => node.props?.['data-pm-transcript-pre'] !== undefined)
    const preText = transcriptPre.map(textOf).join('\n')
    check('K269', transcriptSessionDrawer?.props['data-pm-inspector'] === 'session'
      && transcriptBox?.props['data-pm-inspector-transcript'] === 's-run'
      && transcriptBox.props['data-pm-inspector-timeline'] === '1'
      && transcriptRows.map(node => `${node.props['data-pm-transcript-row']}:${node.props['data-pm-transcript-kind']}`).join(',') === '1:user,2:assistant,3:tool-result'
      && /hello operator/.test(preText) && /thinking about it/.test(preText)
      && /bash/.test(textOf(transcriptRows[1] ?? {})) && /\{"cmd":"ls"\}/.test(preText)
      && /file.txt/.test(textOf(transcriptRows[2] ?? {}))
      && readonlyMode?.props['data-pm-inspector-readonly'] === '0'
      && findAll(transcriptSessionDrawer ?? {}, node => node.props?.['data-pm-inspector-prompt'] !== undefined).length === 1
      && findAll(transcriptSessionDrawer ?? {}, node => node.props?.['data-pm-inspector-send'] !== undefined).length === 1
      && findAll(transcriptSessionDrawer ?? {}, node => node.props?.['data-pm-inspector-readonly-banner'] !== undefined).length === 0,
      `rows=${transcriptRows.map(node => node.props['data-pm-transcript-kind']).join(',')} pre=${JSON.stringify(preText.slice(0, 200))}`)
    // K269b: the older window fetches with before=nextBefore and prepends.
    transcriptQueue = [
      { live: true, rows: [{ seq: 3, type: 'assistant', text: 'three' }, { seq: 2, type: 'user', text: 'two' }], hasMore: true, nextBefore: 1 },
      { live: true, rows: [{ seq: 1, type: 'user', text: 'one' }], hasMore: false },
    ]
    transcriptCalls.length = 0
    seedTranscriptState(transcriptSlot, 's-run')
    await refreshInspector()
    const olderButton = findAll(renderTools(), node => node.props?.['data-pm-inspector-older'] !== undefined)[0]
    olderButton.props.onClick()
    await flush(120)
    const pagedTree = transcriptTree()
    const pagedRows = findAll(findAll(pagedTree, node => node.props?.['data-pm-inspector-transcript'] !== undefined)[0] ?? {},
      node => node.props?.['data-pm-transcript-row'] !== undefined)
    check('K269b', transcriptCalls.length === 2
      && transcriptCalls[0].args.before === undefined && transcriptCalls[1].args.before === 2
      && pagedRows.map(node => node.props['data-pm-transcript-row']).join(',') === '1,2,3'
      && /one/.test(textOf(pagedRows[0])),
      `calls=${JSON.stringify(transcriptCalls.map(call => call.args))} rows=${pagedRows.map(node => node.props['data-pm-transcript-row']).join(',')}`)
    findAll(pagedTree, node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    // K269c: retired members replay read-only with a banner and no composer.
    transcriptQueue = [{ live: false, readOnly: true, hasMore: false, rows: [{ seq: 1, type: 'user', text: 'retired message' }] }]
    transcriptCalls.length = 0
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'idle', sessions: [
      { sessionId: 's-sub', title: 'Child', state: 'idle', live: false },
    ] } } })] })
    drainTimers()
    await flush()
    cardOf(renderTools(), 's-sub').props.onClick({ target: {} })
    await flush()
    seedTranscriptState(transcriptSlot, 's-sub')
    const retiredInspector = await refreshInspector()
    const retiredDrawer = inspectorOf(retiredInspector)
    check('K269c', retiredDrawer?.props['data-pm-inspector-readonly'] === undefined
      && findAll(retiredDrawer ?? {}, node => node.props?.['data-pm-inspector-readonly'] !== undefined)[0]?.props['data-pm-inspector-readonly'] === '1'
      && findAll(retiredDrawer ?? {}, node => node.props?.['data-pm-inspector-readonly-banner'] !== undefined).length === 1
      && findAll(retiredDrawer ?? {}, node => node.props?.['data-pm-inspector-prompt'] !== undefined).length === 0
      && findAll(retiredDrawer ?? {}, node => node.props?.['data-pm-inspector-send'] !== undefined).length === 0
      && /retired message/.test(textOf(retiredDrawer)),
      `mode=${findAll(retiredDrawer ?? {}, node => node.props?.['data-pm-inspector-readonly'] !== undefined)[0]?.props['data-pm-inspector-readonly']} banner=${findAll(retiredDrawer ?? {}, node => node.props?.['data-pm-inspector-readonly-banner'] !== undefined).length}`)
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    globalThis.fetch = baseFetchForTranscript
    // K270: top-level session capsules.
    const capsuleRoot = 'session-abcdef12-3456-7890-abcd-ef1234567890'
    states.tools[0] = laneState({ pipelines: [
      pipelineOf({ rootSessionId: 's-idle', title: 'Idle session' }),
      pipelineOf({ rootSessionId: capsuleRoot, title: 'Brand new run' }),
    ] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    const capsuleTree = renderTools()
    const capsules = findAll(capsuleTree, node => node.props?.['data-pm-session-capsule'] !== undefined)
    const activeCapsule = capsules.find(node => String(node.props.className ?? '').includes('pmv2-nav-row-active'))
    capsules[1].props.onClick()
    await flush()
    const switchedCapsuleRoot = findAll(renderTools(), node => node.props?.['data-pm-pipeline'] !== undefined)[0]?.props['data-pm-pipeline']
    check('K270', capsules.length === 2
      && capsules.map(node => node.props['data-pm-session-capsule']).join(',') === `s-idle,${capsuleRoot}`
      && capsules[1].props['data-pm-session-capsule-tail'] === '567890'
      && capsules[1].props['data-pm-nav-title'] === 'Brand new run'
      && capsules[1].props['data-pm-nav-short-id'] === '567890'
      && /Brand new run/.test(textOf(capsules[1])) && /#567890/.test(textOf(capsules[1]))
      && activeCapsule?.props['data-pm-session-capsule'] === 's-idle'
      && switchedCapsuleRoot === capsuleRoot
      && capsules.every(node => node.props['data-pm-session-capsule'] !== 's-sub'),
      `capsules=${JSON.stringify(capsules.map(node => [node.props['data-pm-session-capsule'], textOf(node)]))} root=${switchedCapsuleRoot}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    // K271: pure route geometry + gated idle overlay.
    const { busRouteGeometry, adjacentRouteGeometry } = module.__test
    const corridor = { top: 100, bottom: 128, y: 114 }
    const laneA = { left: 0, right: 200, top: 20 }
    const laneB = { right: 800, left: 600, top: 20 }
    const busRoute = busRouteGeometry({ x: 190, y: 40 }, { x: 610, y: 40 }, laneA, laneB, corridor, 2)
    const busHorizontal = busRoute.points.filter(point => point.y === busRoute.y)
    const laneF = { left: 300, right: 500, top: 20 }
    const adjacentRoute = adjacentRouteGeometry({ x: 490, y: 40 }, { x: 610, y: 80 }, laneF, laneB)
    // Reverse: VALIDATE (right of TOOLS) uses caller.left ↔ tool.right.
    const toolLane = { left: 200, right: 400, top: 20 }
    const validateLaneK271 = { left: 600, right: 800, top: 20 }
    const reverseRoute = adjacentRouteGeometry({ x: 600, y: 60 }, { x: 400, y: 80 }, validateLaneK271, toolLane)
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { TOOLS: { state: 'idle', active: [], servers: [] } } })] })
    drainTimers()
    await flush()
    const idleOverlayTree = renderTools()
    const idleLinkCount = linksOf(idleOverlayTree).length
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    cardOf(renderTools(), 's-run').props.onMouseEnter()
    await flush()
    const xrayTranscriptTree = renderTools()
    const xrayLinkNodes = linksOf(xrayTranscriptTree)
    const xrayLineage = xrayLinkNodes.filter(node => node.props['data-pm-link-kind'] === 'lineage')
    const xrayTools = xrayLinkNodes.filter(node => node.props['data-pm-link-kind'] === 'tool')
    cardOf(renderTools(), 's-run').props.onMouseLeave()
    drainTimers()
    await flush()
    check('K271', busRoute !== null && busRoute.inCorridor === true
      && busRoute.y >= corridor.top && busRoute.y <= corridor.bottom
      && busRoute.fromGutter > laneA.right && busRoute.toGutter < laneB.left
      && busHorizontal.length >= 2 && busHorizontal.every(point => point.y >= corridor.top && point.y <= corridor.bottom)
      && busRoute.points[0].x === 100 && busRoute.points[0].y === 20
      && busRoute.points.at(-1).x === 700 && busRoute.points.at(-1).y === 20
      && adjacentRoute?.inGutter === true
      && adjacentRoute.minEdge === 500 && adjacentRoute.maxEdge === 600
      && adjacentRoute.dx === 60
      && adjacentRoute.controlA > 500 && adjacentRoute.controlA < 600
      && adjacentRoute.controlB > 500 && adjacentRoute.controlB < 600
      && reverseRoute?.inGutter === true
      && reverseRoute.minEdge === 400 && reverseRoute.maxEdge === 600
      && reverseRoute.dx === 100
      && reverseRoute.controlA >= 400 && reverseRoute.controlA <= 600
      && reverseRoute.controlB >= 400 && reverseRoute.controlB <= 600
      && idleLinkCount === 0
      && xrayLineage.length === 0 && xrayTools.length >= 1 && xrayTools.length <= 2
      && xrayTools.every(node => node.props['data-pm-link-from'] === 'card-right:s-run'),
      `bus=${JSON.stringify(busRoute?.points ?? null)} adj=${JSON.stringify(adjacentRoute ? { minEdge: adjacentRoute.minEdge, maxEdge: adjacentRoute.maxEdge, controlA: adjacentRoute.controlA, controlB: adjacentRoute.controlB } : null)} idle=${idleLinkCount} xray=${xrayLinkNodes.length}`)
    // K272: exported pure helpers (labels, merge, read-only).
    const { shortSessionLabel, transcriptMerge, transcriptReadOnly } = module.__test
    const longLabel = shortSessionLabel('A long session title that should be truncated', capsuleRoot, 12)
    const cjkLabel = shortSessionLabel('这是一个非常长的中文会话标题用于测试截断效果', 'session-12345678-aaaa-bbbb-cccc-123456789abc', 8)
    const mergedOlder = transcriptMerge([{ seq: 2, type: 'user', text: 'b' }], [{ seq: 1, type: 'user', text: 'a' }, { seq: 2, type: 'user', text: 'b-dup' }], 'older')
    const mergedReplace = transcriptMerge([{ seq: 3, type: 'assistant', text: 'c' }], [{ seq: 1, type: 'user', text: 'a' }, { seq: 2, type: 'user', text: 'b' }, { seq: 3, type: 'assistant', text: 'c2' }], 'replace')
    check('K272', longLabel.tail === '567890'
      && /…/.test(longLabel.label) && /#567890$/.test(longLabel.label)
      && Array.from(cjkLabel.label.replace(/ · #[0-9a-z]+$/i, '')).length <= 9
      && mergedOlder.map(row => row.seq).join(',') === '1,2'
      && mergedOlder[1].text === 'b'
      && mergedReplace.map(row => row.seq).join(',') === '1,2,3'
      && transcriptReadOnly({ memberLive: false }) === true
      && transcriptReadOnly({ readOnly: true }) === true
      && transcriptReadOnly({ live: false }) === true
      && transcriptReadOnly({ live: true, readOnly: false }) === false,
      `long=${JSON.stringify(longLabel)} cjk=${JSON.stringify(cjkLabel.label)} older=${JSON.stringify(mergedOlder)} replace=${mergedReplace.map(row => row.text).join(',')}`)
    // K273: card title truncation capsule and state split.
    const splitTitle = 'A very long member title that should truncate · running'
    const splitItems = [...items, { id: 's-title', status: { lane: 'RUN', title: splitTitle, queue: {} } }]
    states.tools[0] = laneState({ items: splitItems, total: splitItems.length, pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'running', sessions: [{ sessionId: 's-title', title: splitTitle, state: 'running', live: true }] },
    } })] })
    drainTimers()
    await flush()
    const splitCard = cardOf(renderTools(), 's-title')
    const splitTitleSpan = findAll(splitCard ?? {}, node => String(node.props?.className ?? '').split(' ').includes('pmv2-card-title'))[0]
    const splitStateSpan = findAll(splitCard ?? {}, node => node.props?.['data-pm-card-state'] !== undefined)[0]
    const titleFlex = String(splitTitleSpan?.props.style?.flex ?? '')
    const stateFlex = String(splitStateSpan?.props.style?.flex ?? '')
    check('K273', splitTitleSpan !== undefined
      && (titleFlex === '1' || /^1 /.test(titleFlex)) && splitTitleSpan.props.style?.minWidth === 0
      && splitStateSpan?.props['data-pm-card-state'] === 'running'
      && (stateFlex === 'none' || /^0 0/.test(stateFlex)) && splitStateSpan.props.style?.whiteSpace === 'nowrap'
      && String(textOf(splitTitleSpan)).endsWith(' · running') === false
      && textOf(splitCard).includes('A very long member title that should truncate · running') === false,
      `title=${JSON.stringify(textOf(splitTitleSpan ?? {}))} state=${splitStateSpan?.props['data-pm-card-state']} flex=${titleFlex}/${stateFlex}`)
    // ── semantic agent naming: helpers, card anchors, menus, topbar ────────
    // K278: title normalization + semantic fallbacks.
    const { sanitizeAgentTitle, semanticMemberTitle, shortModelName, memberStateKey } = module.__test
    const uuidRootTitle = '3f7785c5-9c1a-4d0e-8f7b-2d03282fe50f'
    check('K278', sanitizeAgentTitle('You are the EXECUTE stage.') === ''
      && sanitizeAgentTitle('You are the VALIDATE stage: check it.') === 'check it'
      && sanitizeAgentTitle(`Ship hub of the pipeline rooted at ${uuidRootTitle}`) === 'Ship hub'
      && sanitizeAgentTitle('Implement the store · running') === 'Implement the store'
      && sanitizeAgentTitle('你是执行体，负责实现模块。') === '实现模块'
      && semanticMemberTitle({ rawTitle: 'You are the EXECUTE stage.', memberMeta: { displayName: 'Hub executor' }, stage: 'EXECUTE', seq: 2 }) === 'Hub executor'
      && semanticMemberTitle({ rawTitle: 'You are the EXECUTE stage.', stage: 'EXECUTE', seq: 3 }) === `${module.__test.translate('pipeline.memberBase.execute')} #3`
      && semanticMemberTitle({ rawTitle: 'Same work', stage: 'EXECUTE', seq: 4, duplicate: true }) === 'Same work · #4'
      && semanticMemberTitle({ rawTitle: '', stage: 'VALIDATE', seq: 1 }) === `${module.__test.translate('pipeline.memberBase.validate')} #1`
      && semanticMemberTitle({ rawTitle: '', stage: 'ORCHESTRATE', seq: 1 }) === `${module.__test.translate('pipeline.memberBase.orchestrate')} #1`,
      `template=${JSON.stringify(sanitizeAgentTitle('You are the EXECUTE stage.'))} rooted=${JSON.stringify(sanitizeAgentTitle('Ship hub of the pipeline rooted at ' + uuidRootTitle))} fallback=${JSON.stringify(semanticMemberTitle({ rawTitle: 'You are the EXECUTE stage.', stage: 'EXECUTE', seq: 3 }))}`)
    // K278b: short model labels and state precedence.
    check('K278b', shortModelName('opencode-go/deepseek-v4-pro') === 'v4-pro'
      && shortModelName('opencode-go/deepseek-v4.1-flash') === 'v4.1-flash'
      && shortModelName('opencode-go/qwen3.8-max') === 'qwen3.8'
      && shortModelName('MiniMax/M4') === 'M4'
      && shortModelName('') === ''
      && memberStateKey({ live: false, state: 'running' }, 'RUN') === 'retired'
      && memberStateKey({ live: true, state: 'running' }, 'RUN') === 'running'
      && memberStateKey({ live: true, state: 'idle' }, 'APPROVE') === 'waiting'
      && memberStateKey({ live: true, state: 'idle' }, 'IDLE') === 'idle'
      && memberStateKey({ live: true, state: 'waiting' }, 'IDLE') === 'waiting',
      `model=${shortModelName('opencode-go/deepseek-v4.1-flash')} retired=${memberStateKey({ live: false, state: 'running' }, 'RUN')}`)
    // K279: rendered card anchors, retired label, no cwd path.
    const semanticTemplate = 'You are the EXECUTE stage of the pipeline rooted at ' + uuidRootTitle
    states.tools[0] = laneState({
      items: [
        { id: 's-idle', status: { lane: 'IDLE', title: 'Idle session', queue: {} } },
        { id: 's-sem', status: { lane: 'RUN', title: semanticTemplate, cwd: '/secret/cwd/path', queue: {} } },
        { id: 's-old', status: { lane: 'IDLE', title: 'Old worker', origin: 'root', queue: {} } },
      ],
      total: 3,
      events: [
        { name: 'agent/status', at: Date.now() - 100, facts: { sessionId: 's-sem', status: 'running' } },
      ],
      pipelines: [pipelineOf({ stages: {
        EXECUTE: { state: 'running', sessions: [
          { sessionId: 's-sem', title: semanticTemplate, state: 'running', live: true,
            model: 'opencode-go/qwen3.8-max', modelInfo: { provider: 'opencode-go', model: 'qwen3.8-max', reasoningEffort: 'high' } },
          { sessionId: 's-old', title: 'Old worker', state: 'idle', live: false, tokens: 900 },
        ] },
      } })],
    })
    drainTimers()
    await flush()
    const semanticTree = renderTools()
    const semanticCard = cardOf(semanticTree, 's-sem')
    const semanticSeq = findAll(semanticCard ?? {}, node => node.props?.['data-pm-card-seq'] !== undefined)[0]
    const semanticModel = findAll(semanticCard ?? {}, node => node.props?.['data-pm-card-model'] !== undefined)[0]
    const semanticState = findAll(semanticCard ?? {}, node => node.props?.['data-pm-card-state'] !== undefined)[0]
    const semanticDot = findAll(semanticCard ?? {}, node => node.props?.['data-pm-card-lane'] !== undefined)[0]
    const semanticStats = findAll(semanticCard ?? {}, node => node.props?.['data-pm-card-stats'] !== undefined)[0]
    const retiredCardState = findAll(cardOf(semanticTree, 's-old') ?? {}, node => node.props?.['data-pm-card-state'] !== undefined)[0]
    const semanticActivity = findAll(semanticCard ?? {}, node => node.props?.['data-pm-card-activity'] !== undefined)
    check('K279', semanticCard !== undefined
      && semanticDot?.props['data-pm-card-lane'] === 'RUN'
      && semanticSeq?.props['data-pm-card-seq'] === '#1' && textOf(semanticSeq) === '#1'
      && semanticModel?.props['data-pm-card-model'] === 'qwen3.8'
      && /opencode-go\/qwen3\.8-max/.test(String(semanticModel.props.title)) && /high/.test(String(semanticModel.props.title))
      && semanticState?.props['data-pm-card-state'] === 'running' && semanticState.props['data-pm-card-live'] === 'true'
      && textOf(semanticState) === 'running'
      && retiredCardState?.props['data-pm-card-state'] === 'retired'
      && retiredCardState.props['data-pm-card-live'] === 'false' && textOf(retiredCardState) === 'retired'
      && /secret\/cwd/.test(textOf(semanticCard)) === false
      && findAll(semanticStats ?? {}, node => node.props?.['data-pm-card-model'] !== undefined).length === 0
      && semanticActivity.length === 0,
      `seq=${semanticSeq?.props['data-pm-card-seq']} model=${semanticModel?.props['data-pm-card-model']} state=${semanticState?.props['data-pm-card-state']}/${retiredCardState?.props['data-pm-card-state']} activity=${semanticActivity.length}`)
    // K279b: the + menu owns assign/recruit; HUMAN provide sits in the head.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'idle', sessions: [] },
      VALIDATE: { state: 'idle', sessions: [] },
    } })] })
    drainTimers()
    await flush()
    const menuTreeBefore = renderTools()
    const memberMenus = findAll(menuTreeBefore, node => node.props?.['data-pm-stage-member-menu'] !== undefined)
    findAll(menuTreeBefore, node => node.props?.['data-pm-stage-member-menu'] === 'EXECUTE')[0].props.onClick({ stopPropagation() {} })
    await flush()
    const openedMenu = findAll(renderTools(), node => node.props?.['data-pm-member-menu'] !== undefined)[0]
    const menuAssign = findAll(renderTools(), node => node.props?.['data-pm-stage-assign'] === 'EXECUTE')
    findAll(menuTreeBefore, node => node.props?.['data-pm-stage-member-menu'] === 'VALIDATE')[0].props.onClick({ stopPropagation() {} })
    await flush()
    const menuRecruit = findAll(renderTools(), node => node.props?.['data-pm-stage-recruit'] === 'VALIDATE')
    const humanColumn = stageColumn(renderTools(), 'HUMAN')
    const humanHead = findAll(humanColumn ?? {}, node => node.props?.key === 'row-top')[0]
    const semanticHumanProvide = findAll(humanHead ?? {}, node => node.props?.['data-pm-stage-provide'] === 'HUMAN')[0]
    check('K279b', memberMenus.map(node => node.props['data-pm-stage-member-menu']).join(',') === 'ORCHESTRATE,EXECUTE,VALIDATE'
      && openedMenu?.props['data-pm-member-menu'] === 'EXECUTE'
      && menuAssign.length === 1 && menuRecruit.length === 1
      && semanticHumanProvide !== undefined && textOf(semanticHumanProvide) === '···'
      && findAll(humanColumn ?? {}, node => node.props?.['data-pm-stage-advance'] !== undefined).length === 0,
      `menus=${memberMenus.length} assign=${menuAssign.length} recruit=${menuRecruit.length} semanticHumanProvide=${semanticHumanProvide !== undefined}`)
    // K280: compact topbar actions, goal placeholder, deliver-all, heights.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ goal: '' })], pipes: [{ rootSessionId: 's-idle', count: 2, undelivered: 2, messages: [
      { seq: 1, from: 'EXECUTE', to: 'VALIDATE', delivered: false, text: 'one' },
      { seq: 2, from: 'VALIDATE', to: 'HUMAN', delivered: false, text: 'two' },
    ] }] })
    drainTimers()
    await flush()
    const topbarTree = renderTools()
    const actionsToggle = findAll(topbarTree, node => node.props?.['data-pm-actions-toggle'] !== undefined)[0]
    const semanticNavToggle = findAll(topbarTree, node => node.props?.['data-pm-nav-toggle'] !== undefined)[0]
    const goalText = findAll(topbarTree, node => node.props?.['data-pm-pipeline-goal-text'] !== undefined)[0]
    const stagesWrap = findAll(topbarTree, node => node.props?.['data-pm-stages-wrap'] !== undefined)[0]
    const stagesGrid = findAll(topbarTree, node => node.props?.['data-pm-stages'] !== undefined)[0]
    const deliverAll = findAll(topbarTree, node => node.props?.['data-pm-pipe-deliver-all'] !== undefined)[0]
    states.tools[0] = laneState({ pipes: [{ rootSessionId: 's-idle', count: 1, undelivered: 0, messages: [
      { seq: 1, from: 'EXECUTE', to: 'VALIDATE', delivered: true, text: 'one' },
    ] }] })
    drainTimers()
    await flush()
    const quietDeliverTree = renderTools()
    check('K280', /^···$/.test(textOf(actionsToggle)) && /☰/.test(textOf(semanticNavToggle)) === true
      && /^···$/.test(textOf(actionsToggle)) && textOf(actionsToggle).includes('☰') === false
      && /^(Goal · type an instruction for ORCHESTRATE…|pipeline\.goalPlaceholder)$/.test(textOf(goalText))
      && Number(goalText.props.style?.opacity) < 0.8
      && deliverAll?.props['data-pm-pipe-deliver-all'] === '2'
      && /^(Deliver all \(2\)|pipeline\.deliverAll)$/.test(textOf(deliverAll))
      && findAll(quietDeliverTree, node => node.props?.['data-pm-pipe-deliver-all'] !== undefined).length === 0
      && stagesWrap?.props.style?.flex === 1 && stagesWrap.props.style?.minHeight === 0
      && stagesWrap.props.style?.overflowY === 'auto'
      && stagesGrid?.props.style?.height === '100%'
      && String(stagesGrid.props.style?.gridTemplateColumns ?? '').length > 0,
      `actions=${JSON.stringify(textOf(actionsToggle))} goal=${JSON.stringify(textOf(goalText))} deliverAll=${deliverAll?.props['data-pm-pipe-deliver-all']}`)
    // K281: empty pipeline gets ONE compact launch row (no duplicate yellow
    // lane warning), with template/goal/mode and a real launch request.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'idle', sessions: [] },
      VALIDATE: { state: 'idle', sessions: [] },
    } })] })
    drainTimers()
    await flush()
    const launchTree = renderTools()
    const launchBar = findAll(launchTree, node => node.props?.['data-pm-pipeline-launchbar'] !== undefined)[0]
    const launchTemplate = findAll(launchTree, node => node.props?.['data-pm-launch-template'] !== undefined)[0]
    const launchGoalInput = findAll(launchTree, node => node.props?.['data-pm-launch-goal'] !== undefined)[0]
    const launchToggle = findAll(launchTree, node => node.props?.['data-pm-launch-toggle'] !== undefined)[0]
    const launchSubmit = findAll(launchTree, node => node.props?.['data-pm-launch-submit'] !== undefined)[0]
    const emptyAdvance = findAll(launchTree, node => node.props?.['data-pm-stage-advance'] === 'EXECUTE')[0]
    check('K281', launchBar?.props['data-pm-pipeline-launchbar'] === 'orchestrate'
      && launchTemplate?.props.value === 'coding'
      && launchGoalInput?.props.placeholder.length > 0
      && /Launch|启动/.test(textOf(launchSubmit))
      && launchToggle?.props['data-pm-launch-toggle'] === 'orchestrate'
      && findAll(launchTree, node => node.props?.['data-pm-pipeline-diagnosis'] !== undefined).length === 0
      && findAll(launchTree, node => node.props?.['data-pm-lane-blocker'] !== undefined).length === 0
      && findAll(launchTree, node => node.props?.['data-pm-stage-recruit-cta'] !== undefined).length === 0
      && emptyAdvance?.props.disabled === true,
      `bar=${launchBar?.props['data-pm-pipeline-launchbar']} template=${launchTemplate?.props.value} submit=${JSON.stringify(textOf(launchSubmit ?? {}))}`)
    launchGoalInput.props.onChange({ target: { value: 'Ship launch UI' } })
    await flush()
    const launchArgsBefore = calls.length
    launchToggle.props.onClick()
    await flush()
    const directToggle = findAll(renderTools(), node => node.props?.['data-pm-launch-toggle'] !== undefined)[0]
    const directBar = findAll(renderTools(), node => node.props?.['data-pm-pipeline-launchbar'] !== undefined)[0]
    const directSubmit = findAll(renderTools(), node => node.props?.['data-pm-launch-submit'] !== undefined)[0]
    directSubmit.props.onClick()
    await flush()
    const launchCall = calls.slice(launchArgsBefore).find(call => call.body.args?.action === 'launch')
    check('K281b', directToggle?.props['data-pm-launch-toggle'] === 'direct'
      && directBar?.props['data-pm-pipeline-launchbar'] === 'direct'
      && directSubmit?.props['data-pm-launch-submit'] === 'direct'
      && /direct|直派/.test(textOf(directSubmit))
      && launchCall?.body.args?.uri === 'pm://dsh/pipeline/s-idle'
      && launchCall?.body.args?.args?.goal === 'Ship launch UI'
      && launchCall?.body.args?.args?.mode === 'direct'
      && launchCall?.body.args?.args?.template === 'coding',
      JSON.stringify({ toggle: directToggle?.props['data-pm-launch-toggle'], call: launchCall?.body.args?.args }))
    // K281d: dispatched goal + live EXECUTE hides the launch bar.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ goalDispatchedAt: timelineNow, template: 'coding' })] })
    drainTimers()
    await flush()
    const dispatchedTree = renderTools()
    check('K281d', findAll(dispatchedTree, node => node.props?.['data-pm-pipeline-launchbar'] !== undefined).length === 0,
      'a dispatched goal with a live EXECUTE lane does not show the launch bar')
    // K281c: execute-retired uses the in-lane continuation CTA, never the top bar.
    states.tools[0] = laneState({
      pipelines: [pipelineOf({ stages: {
        EXECUTE: { state: 'idle', sessions: [{ sessionId: 's-old', title: 'Retired', state: 'idle', live: false }] },
        VALIDATE: { state: 'idle', sessions: [] },
      } })],
      pipes: [{ rootSessionId: 's-idle', count: 1, undelivered: 1, messages: [
        { seq: 1, from: 'VALIDATE', to: 'EXECUTE', delivered: false, text: 'SEND_BACK: fix it' },
      ] }],
    })
    drainTimers()
    await flush()
    const retiredLaunchTree = renderTools()
    const retiredBar = findAll(retiredLaunchTree, node => node.props?.['data-pm-pipeline-launchbar'] !== undefined)[0]
    const retiredCta = findAll(retiredLaunchTree, node => node.props?.['data-pm-stage-resume-execute'] === 'EXECUTE')[0]
    const retiredBlocker = findAll(retiredLaunchTree, node => node.props?.['data-pm-lane-blocker'] === 'retired')[0]
    const retireArgsBefore = calls.length
    retiredCta.props.onClick()
    await flush()
    const resumeCall = calls.slice(retireArgsBefore).find(call => call.body.args?.action === 'recruit')
    check('K281c', retiredBar === undefined
      && retiredCta?.props['data-pm-stage-resume-undelivered'] === '1'
      && /续派执行体|Continue EXECUTE/.test(textOf(retiredCta))
      && retiredBlocker !== undefined
      && findAll(retiredLaunchTree, node => node.props?.['data-pm-lane-blocker'] === 'empty').length === 0
      && resumeCall?.body.args?.uri === 'pm://dsh/stage/s-idle%3AEXECUTE'
      && resumeCall?.body.args?.action === 'recruit'
      && resumeCall?.body.args?.args?.drainPipe === true,
      JSON.stringify({ bar: retiredBar?.props['data-pm-pipeline-launchbar'], cta: textOf(retiredCta ?? {}), call: resumeCall?.body.args?.args }))
    // K282: the authoritative memberMeta name/lineage/delivery summary is used
    // by the card, the inspector header, the TOOLS attribution row and the pipe.
    const namedMember = {
      sessionId: 's-run', title: 'You are the EXECUTE stage', state: 'idle', live: true,
      memberSeq: 2, model: 'deepseek-v4-pro', freshTokens: 1200, cacheReadTokens: 300, cost: 0.01,
      memberMeta: {
        displayName: '编码 · 修复碰撞', lineage: 'assigned', spawnSeq: 2, round: 1,
        modelRoute: 'deepseek-v4-pro',
        deliverySummary: { at: timelineNow, stopReason: 'completed', text: 'Changed game.js; tests pass.' },
      },
      lastRun: { at: timelineNow - 1000, toolCalls: 2, freshTokens: 1200, text: 'Changed game.js; tests pass.' },
    }
    states.tools[0] = laneState({
      pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'idle', sessions: [namedMember] } } })],
      pipes: [{ rootSessionId: 's-idle', count: 1, undelivered: 1, messages: [
        { seq: 1, from: 'EXECUTE', to: 'ORCHESTRATE', delivered: false, text: 'module A done' },
      ] }],
    })
    drainTimers()
    await flush()
    const namedTree = renderTools()
    const namedCard = cardOf(namedTree, 's-run')
    const lineageBadge = findAll(namedCard ?? {}, node => node.props?.['data-pm-card-lineage-badge'] === 'assigned')[0]
    const toolMember = findAll(namedTree, node => node.props?.['data-pm-tool-member'] === 's-run')[0]
    check('K282', namedCard?.props['data-pm-card-lineage'] === 'assigned'
      && /编码 · 修复碰撞/.test(textOf(namedCard)) && lineageBadge !== undefined
      && /编码 · 修复碰撞/.test(textOf(toolMember ?? {})),
      `card=${JSON.stringify(textOf(namedCard ?? {}))} tool=${JSON.stringify(textOf(toolMember ?? {}))}`)
    namedCard.props.onClick({ target: {} })
    await flush()
    const namedDrawer = renderTools()
    const inspectorName = findAll(namedDrawer, node => node.props?.['data-pm-inspector-member-name'] !== undefined)[0]
    const inspectorLineage = findAll(namedDrawer, node => node.props?.['data-pm-inspector-member-lineage'] !== undefined)[0]
    const inspectorDelivery = findAll(namedDrawer, node => node.props?.['data-pm-inspector-delivery'] !== undefined)[0]
    const namedPipe = await openPipeDrawerShared()
    const pipeNamedRow = findAll(namedPipe ?? {}, node => node.props?.['data-pm-pipe-message'] !== undefined)[0]
    await closePipeDrawerShared()
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0]?.props.onClick()
    await flush()
    check('K282b', inspectorName?.props['data-pm-inspector-member-name'] === '编码 · 修复碰撞'
      && inspectorLineage?.props['data-pm-inspector-member-lineage'] === 'assigned'
      && /Changed game.js; tests pass/.test(textOf(inspectorDelivery ?? {}))
      && /编码 · 修复碰撞/.test(textOf(pipeNamedRow ?? {})),
      `name=${inspectorName?.props['data-pm-inspector-member-name']} lineage=${inspectorLineage?.props['data-pm-inspector-member-lineage']} pipe=${JSON.stringify(textOf(pipeNamedRow ?? {}))}`)
    // K282c: a send_back gate exposes the R2 continuation action and calls
    // recruit{drainPipe:true} on EXECUTE, never advance.
    states.tools[0] = laneState({ pipelines: [pipelineOf({
      validation: { verdict: 'send_back', note: 'fix the failed assertion', round: 1, at: timelineNow },
      stages: { VALIDATE: { state: 'idle', sessions: [{ sessionId: 's-run', title: 'Validator', state: 'idle', live: true }] } },
    })] })
    drainTimers()
    await flush()
    const sendbackTree = renderTools()
    const sendbackContinue = findAll(sendbackTree, node => node.props?.['data-pm-stage-sendback-resume'] !== undefined)[0]
    const resumeCallsBefore = calls.length
    sendbackContinue?.props.onClick()
    await flush()
    const sendbackResumeCall = calls.slice(resumeCallsBefore).find(call => call.body.args?.action === 'recruit')
    check('K282c', /R2/.test(textOf(sendbackContinue ?? {}))
      && sendbackResumeCall?.body.args?.uri === 'pm://dsh/stage/s-idle%3AEXECUTE'
      && sendbackResumeCall?.body.args?.args?.drainPipe === true
      && sendbackResumeCall?.body.args?.args?.instruction === 'fix the failed assertion',
      JSON.stringify({ text: textOf(sendbackContinue ?? {}), call: sendbackResumeCall?.body.args?.args }))
    // K282d: after a single-round EXECUTE goes cold, the handoff intent stays
    // visible as "send to validate" instead of disappearing with the card.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'idle', sessions: [{
        sessionId: 's-old', title: 'Done executor', state: 'idle', live: false,
        lastRun: { at: timelineNow - 1000, toolCalls: 2, text: 'Changed game.js; tests pass.' },
      }] },
      VALIDATE: { state: 'idle', sessions: [] },
    } })] })
    drainTimers()
    await flush()
    const coldRelay = findAll(stageColumn(renderTools(), 'EXECUTE') ?? {},
      node => node.props?.['data-pm-stage-relay'] !== undefined)[0]
    check('K282d', coldRelay?.props['data-pm-stage-relay'] === 'VALIDATE'
      && /validate|验证/.test(textOf(coldRelay)),
      `relay=${coldRelay?.props['data-pm-stage-relay']}`)
    // K283: reverse adjacent cable VALIDATE→TOOLS uses the caller's left edge
    // and the TOOLS row's right edge; the curve controls stay in the gutter.
    const verifyItems = [...items,
      { id: 's-val', status: { lane: 'RUN', title: 'Verifier', origin: 'subagent', queue: {} } },
      { id: 's-vold', status: { lane: 'IDLE', title: 'You are the VALIDATE stage', origin: 'subagent', queue: {} } }]
    states.tools[0] = laneState({ items: verifyItems, total: verifyItems.length, pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'idle', sessions: [] },
      VALIDATE: { state: 'running', sessions: [
        { sessionId: 's-val', title: 'Verifier', state: 'running', live: true },
        { sessionId: 's-vold', title: 'You are the VALIDATE stage', state: 'idle', live: false },
      ] },
      TOOLS: { state: 'running', servers: [], active: [
        { sessionId: 's-val', toolName: 'bash', at: timelineNow - 1000, callId: 'c-val' },
      ] },
    } })] })
    drainTimers()
    await flush()
    const reverseTree = renderTools()
    const reverseLinks = linksOf(reverseTree)
    const reverseToolLink = reverseLinks.find(node => node.props['data-pm-link-kind'] === 'tool'
      && node.props['data-pm-link-from-lane'] === 'VALIDATE')
    const reverseToolPort = findAll(reverseTree, node => node.props?.['data-port-key'] === 'tool-right:s-val:bash')[0]
    const reverseWrongPort = findAll(reverseTree, node => node.props?.['data-port-key'] === 'tool-left:s-val:bash').length
    const { adjacentRouteGeometry: adjacentRouteGeometryK283 } = module.__test
    const toolLaneForTest = { left: 400, right: 600, top: 20 }
    const validateLaneForTest = { left: 800, right: 1000, top: 20 }
    const reverseGeometry = adjacentRouteGeometryK283(
      { x: 800, y: 60 }, { x: 600, y: 80 }, validateLaneForTest, toolLaneForTest)
    check('K283', reverseToolLink !== undefined
      && reverseToolLink.props['data-pm-link-from'] === 'card-left:s-val'
      && reverseToolLink.props['data-pm-link-to'] === 'tool-right:s-val:bash'
      && reverseToolLink.props['data-pm-link-route'] === 'gutter'
      && reverseToolPort?.props['data-port-edge'] === 'right'
      && reverseWrongPort === 0
      && reverseGeometry?.inGutter === true
      && reverseGeometry.dx === 100
      && reverseGeometry.minEdge === 600 && reverseGeometry.maxEdge === 800
      && reverseGeometry.controlA >= 600 && reverseGeometry.controlA <= 800
      && reverseGeometry.controlB >= 600 && reverseGeometry.controlB <= 800,
      `link=${JSON.stringify(reverseToolLink?.props ?? null)} port=${reverseToolPort?.props?.['data-port-key']} wrong=${reverseWrongPort} geom=${JSON.stringify(reverseGeometry ? { dx: reverseGeometry.dx, min: reverseGeometry.minEdge, max: reverseGeometry.maxEdge, a: reverseGeometry.controlA, b: reverseGeometry.controlB } : null)}`)
    // K283b: an old VALIDATE card's template header is cleaned and retirement
    // is explicit (dark/dashed retired state, not idle).
    const oldValidateCard = cardOf(reverseTree, 's-vold')
    const oldValidateState = findAll(oldValidateCard ?? {}, node => node.props?.['data-pm-card-state'] !== undefined)[0]
    check('K283b', oldValidateCard !== undefined
      && /Read-only verifier|只读验收/.test(textOf(oldValidateCard))
      && /You are the VALIDATE stage/.test(textOf(oldValidateCard)) === false
      && oldValidateCard.props['data-pm-card-retired'] === '1'
      && oldValidateState?.props['data-pm-card-state'] === 'retired'
      && oldValidateState?.props['data-pm-card-live'] === 'false',
      `title=${JSON.stringify(textOf(oldValidateCard ?? {}))} state=${oldValidateState?.props['data-pm-card-state']} retired=${oldValidateCard?.props['data-pm-card-retired']}`)
    // K283c: zero/incomplete active cost is compact and its own platform, so
    // the ellipsis on the summary can never turn it into `0.00…`.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'running', sessions: [
      { sessionId: 's-run', title: 'Active', state: 'running', live: true, cost: 0, costIncomplete: true,
        pricedRoutes: 1, unpricedRoutes: 0, currency: 'USD', freshTokens: 120, toolCalls: 2 },
    ] } } })] })
    drainTimers()
    await flush()
    const costCard = cardOf(renderTools(), 's-run')
    const costNode = findAll(costCard ?? {}, node => node.props?.['data-pm-card-cost'] !== undefined)[0]
    check('K283c', costNode !== undefined
      && /^0 USD \*$/.test(textOf(costNode))
      && /0\.0000/.test(textOf(costNode)) === false
      && /…/.test(textOf(costNode)) === false
      && costNode.props.style?.flex === 'none',
      `cost=${JSON.stringify(textOf(costNode ?? {}))}`)
    // K283d: the member section's `···` owns a right gutter and a 20px hit box
    // instead of sitting flush against the column clip.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { EXECUTE: { state: 'idle', sessions: [
      { sessionId: 's-a', title: 'A', state: 'idle', live: true },
      { sessionId: 's-b', title: 'B', state: 'idle', live: true },
      { sessionId: 's-c', title: 'C', state: 'idle', live: true },
    ] } } })] })
    drainTimers()
    await flush()
    const memberHead = findAll(renderTools(), node => node.props?.['data-pm-member-head'] === 'EXECUTE')[0]
    const memberActions = findAll(memberHead ?? {}, node => node.props?.['data-pm-member-actions'] === 'EXECUTE')[0]
    const memberMore = findAll(memberHead ?? {}, node => node.props?.['data-pm-stage-provide'] === 'EXECUTE')[0]
    check('K283d', /Members · 3|成员 · 3/.test(textOf(memberHead ?? {}))
      && memberActions?.props.style?.marginRight === 4
      && /\b5px\b/.test(String(memberHead?.props.style?.padding ?? ''))
      && memberMore?.props.style?.width === 20
      && memberMore?.props.style?.overflow === 'visible',
      `head=${JSON.stringify(textOf(memberHead ?? {}))} actions=${JSON.stringify(memberActions?.props.style ?? null)} more=${JSON.stringify(memberMore?.props.style ?? null)}`)
    // ── K284: Command Switcher — search, grouping, keyboard, dots, trigger ──
    {
      const navStages = state => ({
        ORCHESTRATE: { state: 'idle', sessions: [] },
        EXECUTE: { state, sessions: [] },
        TOOLS: { state: 'idle', active: [], servers: [] },
        VALIDATE: { state: 'idle', sessions: [] },
        HUMAN: { state: 'idle', pending: [], artifacts: [] },
      })
      const navPipelines = [
        pipelineOf({ rootSessionId: 's-idle', title: 'Idle pipeline', workspaceId: 'ws-a', workspaceTitle: '插件开发', stages: navStages('idle') }),
        pipelineOf({ rootSessionId: 's-run', title: 'Run pipeline', workspaceId: 'ws-a', workspaceTitle: '插件开发', stages: navStages('running') }),
        pipelineOf({ rootSessionId: 's-wait', title: 'Wait pipeline', workspaceId: 'ws-b', workspaceTitle: '文档', stages: navStages('waiting') }),
        pipelineOf({ rootSessionId: 's-pause', title: 'Paused pipeline', workspaceId: 'ws-b', workspaceTitle: '文档', paused: true, stages: navStages('idle') }),
        pipelineOf({ rootSessionId: 's-undel', title: 'Undelivered pipeline', workspaceId: 'ws-a', workspaceTitle: '插件开发', stages: navStages('idle') }),
        pipelineOf({ rootSessionId: 's-arch', title: 'Archived pipeline', workspaceId: 'ws-b', workspaceTitle: '文档', terminated: true, stages: navStages('idle') }),
        pipelineOf({ rootSessionId: 'session-7c69dcf2-1111-2222-3333-444455556666', title: '7c69dcf2', workspaceId: 'ws-a', workspaceTitle: '插件开发', stages: navStages('idle') }),
      ]
      const navPipes = [{
        rootSessionId: 's-undel', count: 1, undelivered: 1,
        messages: [{ seq: 1, from: 'EXECUTE', to: 'VALIDATE', delivered: false, text: 'pending' }],
      }]
      states.tools[0] = laneState({ pipelines: navPipelines, pipes: navPipes })
      drainTimers()
      await flush()
      const navToggleOf = () => findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0]
      const navPanelOf = () => findAll(renderTools(), node => node.props?.['data-pm-nav-panel'] !== undefined)[0]
      const navRowsOf = () => findAll(renderTools(), node => node.props?.['data-pm-nav-pipeline'] !== undefined)
      const rowIds = () => navRowsOf().map(node => node.props['data-pm-nav-pipeline'])
      const navSearchOf = () => findAll(renderTools(), node => node.props?.['data-pm-nav-search'] !== undefined)[0]
      const headerRoot = () => findAll(renderTools(), node => node.props?.['data-pm-pipeline'] !== undefined)[0]?.props['data-pm-pipeline']
      navToggleOf().props.onClick({ stopPropagation() {} })
      await flush()
      const navTree = renderTools()
      const navPanel = findAll(navTree, node => node.props?.['data-pm-nav-panel'] !== undefined)[0]
      const navSearch = findAll(navTree, node => node.props?.['data-pm-nav-search'] !== undefined)[0]
      const navList = findAll(navTree, node => node.props?.['data-pm-nav-list'] !== undefined)[0]
      const rows = navRowsOf()
      const rowOf = id => rows.find(node => node.props['data-pm-nav-pipeline'] === id)
      const groups = findAll(navTree, node => node.props?.['data-pm-nav-group'] !== undefined)
      const groupTitles = findAll(navTree, node => node.props?.['data-pm-nav-group-title'] !== undefined).map(node => node.props['data-pm-nav-group-title'])
      const dotOf = id => findAll(rowOf(id) ?? {}, node => node.props?.['data-pm-nav-dot'] !== undefined)[0]
      const selectedRow = rowOf('s-idle')
      const indicatorOf = node => findAll(node ?? {}, child => child.props?.['data-pm-nav-indicator'] !== undefined)
      const trigger = navToggleOf()
      const triggerChildren = findAll(trigger, node => node.type === 'span')
      const triggerBy = attr => triggerChildren.find(node => node.props?.[attr] !== undefined)
      const triggerWorkspace = triggerBy('data-pm-nav-trigger-workspace')
      const triggerTitle = triggerBy('data-pm-nav-trigger-title')
      const triggerId = triggerBy('data-pm-nav-trigger-id')
      const triggerArrow = triggerBy('data-pm-nav-trigger-arrow')
      const uuidRow = rowOf('session-7c69dcf2-1111-2222-3333-444455556666')
      const uuidTitle = findAll(uuidRow ?? {}, node => node.props?.['data-pm-nav-title-text'] !== undefined)[0]
      check('K284', navPanel !== undefined
        && rowIds().join(',') === 's-run,s-wait,s-pause,s-undel,s-idle,session-7c69dcf2-1111-2222-3333-444455556666,s-arch'
        && groups.map(node => node.props['data-pm-nav-group']).join(',') === 'active,idle,archived'
        && groupTitles.join(',') === 'active,idle,archived'
        && rowOf('s-undel').props['data-pm-nav-undelivered'] === '1'
        && rowOf('s-idle').props['aria-selected'] === true
        && selectedRow?.props['data-pm-nav-row'] === '1'
        && selectedRow?.props.style?.height === 36
        && String(selectedRow?.props.style?.borderRadius ?? '').includes('radius-lg')
        && selectedRow?.props.style?.border === '0'
        && selectedRow?.props.style?.textAlign === 'left'
        && selectedRow?.props.style?.padding === '0 10px'
        && indicatorOf(selectedRow).length === 1
        && indicatorOf(selectedRow)[0].props.style?.width === 3
        && indicatorOf(selectedRow)[0].props.style?.left === 0
        && indicatorOf(rowOf('s-run')).length === 0
        && rowOf('s-run').props.style?.background === undefined
        && /\.pmv2-nav-row:hover\s*\{[^}]*background/.test(source)
        && dotOf('s-run').props.style?.width === 7 && String(dotOf('s-run').props.className).includes('pmv2-dot-run')
        && dotOf('s-wait').props.style?.width === 7 && String(dotOf('s-wait').props.className).includes('pmv2-dot-waiting')
        && dotOf('s-pause').props.style?.background === 'var(--dsw-alias-label-secondary)'
        && dotOf('s-idle').props.style?.background === 'transparent'
        && String(dotOf('s-idle').props.style?.border ?? '').includes('1px solid')
        && rowOf('s-run').props['data-pm-nav-workspace-badge'] === '插件开发'
        && uuidRow !== undefined && uuidRow.props['data-pm-nav-title'] === 'Untitled session'
        && textOf(uuidTitle ?? {}) === 'Untitled session'
        && /7c69dcf2/.test(textOf(uuidRow)) === false
        && uuidRow.props['data-pm-nav-short-id'] === '556666'
        && navSearch?.props.autoFocus === true
        && navList?.props.style?.maxHeight === 360
        && navList?.props.style?.overflowY === 'auto'
        && trigger?.props['data-pm-nav-toggle'] === 'open'
        && triggerWorkspace?.props['data-pm-nav-trigger-workspace'] === '插件开发'
        && triggerTitle?.props['data-pm-nav-trigger-title'] === 'Idle pipeline'
        && triggerTitle?.props.style?.fontWeight === 700
        && triggerTitle?.props.style?.fontSize === 12
        && triggerWorkspace?.props.style?.fontWeight === 400
        && triggerWorkspace?.props.style?.fontSize === 10
        && triggerId?.props['data-pm-nav-trigger-id'] === 'sidle'
        && triggerId?.props.style?.fontFamily?.includes('monospace')
        && triggerArrow?.props.style?.marginLeft === 8,
        `ids=${rowIds().join(',')} groups=${groups.map(node => node.props['data-pm-nav-group']).join(',')} title=${JSON.stringify(triggerTitle?.props?.['data-pm-nav-trigger-title'])} uuid=${JSON.stringify(textOf(uuidRow ?? {}))} list=${JSON.stringify(navList?.props.style ?? null)}`)
      // Search filters title, short ID and workspace in real time; workspace
      // micro-badges disappear when a workspace tab scopes the list.
      navSearch.props.onChange({ target: { value: 'Wait' } })
      await flush()
      const waitIds = rowIds()
      navSearchOf().props.onChange({ target: { value: '556666' } })
      await flush()
      const tailIds = rowIds()
      navSearchOf().props.onChange({ target: { value: 'sidle' } })
      await flush()
      const shortIds = rowIds()
      navSearchOf().props.onChange({ target: { value: '文档' } })
      await flush()
      const workspaceIds = rowIds()
      navSearchOf().props.onChange({ target: { value: 'zzz' } })
      await flush()
      const emptyTree = renderTools()
      const emptyState = findAll(emptyTree, node => node.props?.['data-pm-nav-empty'] !== undefined)[0]
      const emptyRows = findAll(emptyTree, node => node.props?.['data-pm-nav-pipeline'] !== undefined).length
      navSearchOf().props.onChange({ target: { value: '' } })
      await flush()
      const tabs = findAll(renderTools(), node => node.props?.['data-pm-workspace-tab'] !== undefined)
      findAll(renderTools(), node => node.props?.['data-pm-workspace-tab'] === 'ws-a')[0].props.onClick()
      await flush()
      const scopedRows = navRowsOf()
      const scopedRun = scopedRows.find(node => node.props['data-pm-nav-pipeline'] === 's-run')
      const tabsAfter = findAll(renderTools(), node => node.props?.['data-pm-workspace-tab'] !== undefined)
      const wsRunTab = tabsAfter.find(node => node.props['data-pm-workspace-tab'] === 'ws-a')
      const wsWaitTab = tabsAfter.find(node => node.props['data-pm-workspace-tab'] === 'ws-b')
      const wsRunDot = findAll(wsRunTab ?? {}, node => node.props?.['data-pm-workspace-activity'] !== undefined)[0]
      const wsWaitDot = findAll(wsWaitTab ?? {}, node => node.props?.['data-pm-workspace-activity'] !== undefined)[0]
      check('K284b', waitIds.join(',') === 's-wait'
        && tailIds.join(',') === 'session-7c69dcf2-1111-2222-3333-444455556666'
        && shortIds.join(',') === 's-idle'
        && workspaceIds.join(',') === 's-wait,s-pause,s-arch'
        && emptyState?.props['data-pm-nav-empty'] === '1' && emptyRows === 0
        && scopedRows.map(node => node.props['data-pm-nav-pipeline']).join(',') === 's-run,s-undel,s-idle,session-7c69dcf2-1111-2222-3333-444455556666'
        && scopedRun?.props['data-pm-nav-workspace-badge'] === undefined
        && wsRunTab?.props['aria-pressed'] === true
        && wsRunTab?.props.style?.border === '1px solid transparent'
        && String(wsRunTab?.props.style?.borderRadius ?? '').includes('radius-md')
        && String(wsRunTab?.props.style?.background ?? '').includes('bg-layer-3')
        && wsWaitTab?.props.style?.background === 'transparent'
        && wsRunDot?.props.style?.width === 5 && wsRunDot?.props.style?.height === 5
        && String(wsRunDot?.props.className).includes('pmv2-dot-run')
        && wsWaitDot?.props['data-pm-workspace-activity'] === '0/1'
        && String(wsWaitDot?.props.className).includes('pmv2-dot-waiting')
        && String(wsWaitDot?.props.className).includes('pmv2-dot-run') === false,
        `wait=${waitIds.join(',')} tail=${tailIds.join(',')} short=${shortIds.join(',')} ws=${workspaceIds.join(',')} empty=${emptyRows} scoped=${scopedRows.map(node => node.props['data-pm-nav-pipeline']).join(',')} badge=${scopedRun?.props['data-pm-nav-workspace-badge']} wsRun=${JSON.stringify(wsRunTab?.props.style ?? null)}`)
      findAll(renderTools(), node => node.props?.['data-pm-workspace-tab'] === 'all')[0].props.onClick()
      await flush()
      // Keyboard: ↓/↑ move the cursor, Enter switches, Esc closes and resets.
      const searchForKeys = navSearchOf()
      searchForKeys.props.onKeyDown({ key: 'ArrowDown', preventDefault() {} })
      await flush()
      const downOne = navRowsOf().find(node => node.props['data-pm-nav-cursor'] === '1')?.props['data-pm-nav-pipeline']
      navSearchOf().props.onKeyDown({ key: 'ArrowDown', preventDefault() {} })
      await flush()
      const downTwo = navRowsOf().find(node => node.props['data-pm-nav-cursor'] === '1')?.props['data-pm-nav-pipeline']
      navSearchOf().props.onKeyDown({ key: 'ArrowUp', preventDefault() {} })
      await flush()
      const upOne = navRowsOf().find(node => node.props['data-pm-nav-cursor'] === '1')?.props['data-pm-nav-pipeline']
      navSearchOf().props.onKeyDown({ key: 'Enter', preventDefault() {} })
      await flush()
      const switchedRoot = headerRoot()
      const panelClosed = navPanelOf() === undefined
      navToggleOf().props.onClick({ stopPropagation() {} })
      await flush()
      navSearchOf().props.onKeyDown({ key: 'Escape', preventDefault() {} })
      await flush()
      const escapedClosed = navPanelOf() === undefined
      navToggleOf().props.onClick({ stopPropagation() {} })
      await flush()
      const resetSearch = navSearchOf()
      const resetCursor = navRowsOf().find(node => node.props['data-pm-nav-cursor'] === '1')?.props['data-pm-nav-pipeline']
      check('K284c', downOne === 's-wait' && downTwo === 's-pause' && upOne === 's-wait'
        && switchedRoot === 's-wait' && panelClosed
        && escapedClosed && resetSearch?.props.value === '' && resetCursor === 's-run',
        `down=${downOne}/${downTwo} up=${upOne} root=${switchedRoot} closed=${panelClosed} esc=${escapedClosed} query=${JSON.stringify(resetSearch?.props.value)} cursor=${resetCursor}`)
      navToggleOf().props.onClick({ stopPropagation() {} })
      await flush()
      // Pure helper checks: UUID-title detection, state precedence, undelivered count.
      const pure = module.__test
      check('K284d', pure.isBareSessionTitle('7c69dcf2', 'session-7c69dcf2-1111-2222-3333-444455556666', '556666') === true
        && pure.isBareSessionTitle('7c69dcf2-1111-2222-3333-444455556666', 's-uuid', '556666') === true
        && pure.isBareSessionTitle('Real title', 's-run', 'srun') === false
        && pure.navSessionTitle('7c69dcf2', 'session-7c69dcf2-1111-2222-3333-444455556666', '556666') === 'Untitled session'
        && pure.navPipelineState(navPipelines[1]) === 'running'
        && pure.navPipelineState(navPipelines[2]) === 'waiting'
        && pure.navPipelineState(navPipelines[3]) === 'paused'
        && pure.navPipelineState(navPipelines[0]) === 'idle'
        && pure.navPipelineUndelivered(navPipelines[4], navPipes) === 1
        && pure.navPipelineUndelivered(navPipelines[0], navPipes) === 0,
        `title=${pure.navSessionTitle('7c69dcf2', 'session-7c69dcf2-1111-2222-3333-444455556666', '556666')} states=${[1, 2, 3, 0].map(index => pure.navPipelineState(navPipelines[index])).join(',')}`)
      states.tools[0] = laneState()
      drainTimers()
      await flush()
    }
    // K285: launch needs are explicit at build start, from the bar itself.
    states.tools[0] = laneState({ pipelines: [pipelineOf({
      goal: 'Ship launch requirements',
      stages: { EXECUTE: { state: 'idle', sessions: [] }, VALIDATE: { state: 'idle', sessions: [] } },
      launchTemplates: { coding: { requirements: {
        EXECUTE: { grades: { coding: 3 } },
        VALIDATE: { modalities: { image: true } },
      } } },
    })] })
    drainTimers()
    await flush()
    const reqLaunchBefore = renderTools()
    const reqToggleBefore = findAll(reqLaunchBefore, node => node.props?.['data-pm-launch-requirements-toggle'] !== undefined)[0]
    const reqSubmit = findAll(reqLaunchBefore, node => node.props?.['data-pm-launch-submit'] !== undefined)[0]
    const reqLaunchMode = findAll(reqLaunchBefore, node => node.props?.['data-pm-pipeline-launchbar'] !== undefined)[0]?.props['data-pm-pipeline-launchbar']
    reqToggleBefore.props.onClick({ stopPropagation() {} })
    await flush()
    const reqOpenedTree = renderTools()
    const reqPanel = findAll(reqOpenedTree, node => node.props?.['data-pm-launch-requirements-panel'] === '1')[0]
    const reqToggleOpen = findAll(reqOpenedTree, node => node.props?.['data-pm-launch-requirements-toggle'] !== undefined)[0]
    const reqTemplateDefaults = findAll(reqOpenedTree, node => node.props?.['data-pm-launch-template-defaults'] !== undefined)[0]
    findAll(reqOpenedTree, node => node.props?.['data-pm-launch-multimodal'] !== undefined)[0].props.onChange({ target: { checked: true } })
    findAll(reqOpenedTree, node => node.props?.['data-pm-launch-modality'] === 'image')[0].props.onChange({ target: { checked: true } })
    findAll(reqOpenedTree, node => node.props?.['data-pm-launch-grade'] === 'coding')[0].props.onChange({ target: { value: '4' } })
    await flush()
    const reqFilledTree = renderTools()
    const reqSummary = findAll(reqFilledTree, node => node.props?.['data-pm-launch-requirements-summary'] !== undefined)[0]
    const reqLaunchArgsBefore = calls.length
    findAll(reqFilledTree, node => node.props?.['data-pm-launch-submit'] !== undefined)[0].props.onClick()
    await flush()
    const reqLaunchCall = calls.slice(reqLaunchArgsBefore).find(call => call.body.args?.action === 'launch')
    const reqLaunchArgs = reqLaunchCall?.body.args?.args ?? {}
    check('K285', reqToggleBefore?.props['data-pm-launch-requirements-toggle'] === 'closed'
      && reqToggleOpen?.props['data-pm-launch-requirements-toggle'] === 'open'
      && reqPanel !== undefined && reqSubmit?.props['data-pm-launch-submit'] === reqLaunchMode
      && /Execute code≥3/i.test(textOf(reqTemplateDefaults ?? {})) && /Validate img/i.test(textOf(reqTemplateDefaults ?? {}))
      && textOf(reqSummary ?? {}) === 'Needs: multimodal · image · coding ≥4'
      && reqLaunchCall?.body.args.args?.mode === reqLaunchMode
      && reqLaunchCall?.body.args.args?.template === 'coding'
      && JSON.stringify(reqLaunchArgs.requirements) === JSON.stringify({ multimodal: true, modalities: { image: true }, grades: { coding: 4 } }),
      `toggle=${reqToggleBefore?.props['data-pm-launch-requirements-toggle']}->${reqToggleOpen?.props['data-pm-launch-requirements-toggle']} defaults=${JSON.stringify(textOf(reqTemplateDefaults ?? {}))} summary=${JSON.stringify(textOf(reqSummary ?? {}))} args=${JSON.stringify(reqLaunchArgs)}`)
    void reqPanel

    // K285b: the policy editor shows the frozen EXECUTE/VALIDATE needs and
    // classifies catalog rows against the selected stage's frozen requirements.
    const reqPolicyPipeline = pipelineOf({
      modelRequirements: {
        template: 'coding', mode: 'direct',
        agents: {
          EXECUTE: {
            role: 'coding', source: 'profile', route: { provider: 'acme', model: 'coder-1' },
            requirements: { multimodal: false, modalities: {}, grades: { coding: 4 } },
          },
          VALIDATE: {
            role: 'default', source: 'inherit',
            requirements: { multimodal: false, modalities: { image: true }, grades: { aesthetic: 3 } },
          },
        },
        assignments: {},
      },
      modelCatalog: {
        currency: 'USD',
        models: [
          { routeKey: 'acme/coder-1', provider: 'acme', model: 'coder-1', multimodal: false, modalities: {}, grades: { coding: 5, reasoning: 4, aesthetic: 5 }, priced: true },
          { routeKey: 'acme/general-1', provider: 'acme', model: 'general-1', multimodal: true, modalities: { image: true }, grades: { coding: 2, reasoning: 3, aesthetic: 2 }, priced: true },
        ],
      },
      modelPolicies: { EXECUTE: { default: { provider: 'acme', model: 'coder-1' } } },
    })
    states.tools[0] = laneState({ pipelines: [reqPolicyPipeline] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-config-open'] !== undefined)[0].props.onClick()
    await flush()
    const reqConfigDrawer = findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined)[0]
    let reqPolicyTree = renderTools()
    let reqPolicyForm = findAll(reqPolicyTree, node => node.props?.['data-pm-model-policy-form'] !== undefined)[0]
    if (reqPolicyForm === undefined) {
      // The config effect opens the form synchronously in a real browser; the
      // stub does not re-run effects, so probe false hook slots for its flag.
      const reqPolicySlot = (() => {
        const candidates = states.tools.map((entry, slot) => (entry === false ? slot : -1)).filter(slot => slot >= 0)
        for (const slot of candidates) {
          const saved = states.tools[slot]
          states.tools[slot] = true
          try {
            if (findAll(renderTools(), node => node.props?.['data-pm-model-policy-form'] !== undefined).length === 1) {
              states.tools[slot] = saved
              return slot
            }
          } catch { /* candidate slot is not the policy open flag */ }
          states.tools[slot] = saved
        }
        return -1
      })()
      if (reqPolicySlot >= 0) states.tools[reqPolicySlot] = true
      await flush()
      reqPolicyTree = renderTools()
      reqPolicyForm = findAll(reqPolicyTree, node => node.props?.['data-pm-model-policy-form'] !== undefined)[0]
    }
    const reqFrozen = findAll(reqPolicyTree, node => node.props?.['data-pm-model-policy-frozen'] !== undefined)[0]
    const reqFrozenText = findAll(reqPolicyTree, node => node.props?.['data-pm-model-policy-frozen-text'] !== undefined)[0]
    const reqRowsBefore = findAll(reqPolicyTree, node => node.props?.['data-pm-model-catalog-row'] !== undefined)
    const reqEligibilityBefore = findAll(reqPolicyTree, node => node.props?.['data-pm-model-policy-eligibility'] !== undefined)[0]
    findAll(reqPolicyTree, node => node.props?.['data-pm-model-catalog-row'] === 'acme/general-1')[0].props.onClick()
    await flush()
    const reqGeneralTree = renderTools()
    const reqGeneralRow = findAll(reqGeneralTree, node => node.props?.['data-pm-model-catalog-row'] === 'acme/general-1')[0]
    const reqCoderRow = findAll(reqGeneralTree, node => node.props?.['data-pm-model-catalog-row'] === 'acme/coder-1')[0]
    const reqMissingEligibility = findAll(reqGeneralTree, node => node.props?.['data-pm-model-policy-eligibility'] !== undefined)[0]
    findAll(reqGeneralTree, node => node.props?.['data-pm-model-catalog-row'] === 'acme/coder-1')[0].props.onClick()
    await flush()
    const reqCoderTree = renderTools()
    const reqEligibleEligibility = findAll(reqCoderTree, node => node.props?.['data-pm-model-policy-eligibility'] !== undefined)[0]
    findAll(reqCoderTree, node => node.props?.['data-pm-model-policy-stage'] !== undefined)[0].props.onChange({ target: { value: 'VALIDATE' } })
    await flush()
    const reqValidateTree = renderTools()
    const reqValidateFrozen = findAll(reqValidateTree, node => node.props?.['data-pm-model-policy-frozen'] !== undefined)[0]
    const reqValidateFrozenText = findAll(reqValidateTree, node => node.props?.['data-pm-model-policy-frozen-text'] !== undefined)[0]
    const reqValidateEligibility = findAll(reqValidateTree, node => node.props?.['data-pm-model-policy-eligibility'] !== undefined)[0]
    check('K285b', reqConfigDrawer?.props['data-pm-inspector'] === 'config'
      && reqFrozen?.props['data-pm-model-policy-frozen'] === 'EXECUTE'
      && textOf(reqFrozenText ?? {}) === 'coding ≥4 · coding · acme/coder-1'
      && reqEligibilityBefore?.props['data-pm-model-policy-eligibility'] === 'unclassified'
      && reqRowsBefore.map(node => `${node.props['data-pm-model-catalog-row']}:${node.props['data-pm-model-catalog-eligible']}`).join(',') === 'acme/coder-1:1,acme/general-1:0'
      && reqGeneralRow?.props['data-pm-model-catalog-selected'] === '1'
      && reqCoderRow?.props['data-pm-model-catalog-selected'] === undefined
      && reqMissingEligibility?.props['data-pm-model-policy-eligibility'] === 'missing'
      && /^Missing: coding ≥4$/.test(textOf(reqMissingEligibility ?? {}))
      && reqEligibleEligibility?.props['data-pm-model-policy-eligibility'] === 'eligible'
      && /^Meets EXECUTE frozen needs$/.test(textOf(reqEligibleEligibility ?? {}))
      && reqValidateFrozen?.props['data-pm-model-policy-frozen'] === 'VALIDATE'
      && textOf(reqValidateFrozenText ?? {}) === 'image · aesthetic ≥3 · default · inherit'
      && reqValidateEligibility?.props['data-pm-model-policy-eligibility'] === 'missing'
      && /^Missing: image$/.test(textOf(reqValidateEligibility ?? {})),
      `frozen=${JSON.stringify(textOf(reqFrozenText ?? {}))} rows=${reqRowsBefore.map(node => `${node.props['data-pm-model-catalog-row']}:${node.props['data-pm-model-catalog-eligible']}`).join(',')} missing=${JSON.stringify(textOf(reqMissingEligibility ?? {}))} eligible=${JSON.stringify(textOf(reqEligibleEligibility ?? {}))} validate=${JSON.stringify(textOf(reqValidateFrozenText ?? {}))}/${JSON.stringify(textOf(reqValidateEligibility ?? {}))}`)
    findAll(reqValidateTree, node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()

    // K285c: each card shows the frozen need it was bound to, the route source,
    // and the role; an empty requirement still says "no minimums".
    states.tools[0] = laneState({
      items: [...items,
        { id: 's-req', status: { lane: 'RUN', title: 'Req card' } },
        { id: 's-req-none', status: { lane: 'RUN', title: 'Free card' } }],
      total: items.length + 2,
      pipelines: [pipelineOf({ stages: {
      EXECUTE: { state: 'running', sessions: [
        { sessionId: 's-req', title: 'Req card', state: 'running', live: true, origin: 'root', model: 'acme/coder-1',
          modelInfo: { provider: 'acme', model: 'coder-1', reasoningEffort: 'high' },
          modelAssignment: { sessionId: 's-req', stage: 'EXECUTE', role: 'coding',
            requirements: { multimodal: true, modalities: { image: true }, grades: { coding: 4, aesthetic: 3 } },
            requirementsText: 'multimodal + image, coding>=4, aesthetic>=3',
            route: { provider: 'acme', model: 'coder-1' }, source: 'profile', at: timelineNow } },
        { sessionId: 's-req-none', title: 'Free card', state: 'running', live: true, origin: 'root', model: 'acme/coder-1',
          modelInfo: { provider: 'acme', model: 'coder-1' },
          modelAssignment: { sessionId: 's-req-none', stage: 'EXECUTE', role: 'default', requirements: {}, requirementsText: 'none', source: 'inherit', at: timelineNow } },
      ] },
    } })] })
    drainTimers()
    await flush()
    const reqCardsTree = renderTools()
    const reqCard = cardOf(reqCardsTree, 's-req')
    const reqNoneCard = cardOf(reqCardsTree, 's-req-none')
    const reqCardRow = findAll(reqCard ?? {}, node => node.props?.['data-pm-card-requirement'] !== undefined)[0]
    const reqNoneRow = findAll(reqNoneCard ?? {}, node => node.props?.['data-pm-card-requirement'] !== undefined)[0]
    check('K285c', reqCardRow?.props['data-pm-card-requirement'] === 'multimodal · image · coding ≥4 · aesthetic ≥3'
      && reqCardRow?.props['data-pm-card-model-source'] === 'profile'
      && reqCardRow?.props['data-pm-card-model-role'] === 'coding'
      && textOf(reqCardRow ?? {}) === 'Req multimodal · image · coding ≥4 · aesthetic ≥3 → profile (coding)'
      && reqNoneRow?.props['data-pm-card-requirement'] === ''
      && reqNoneRow?.props['data-pm-card-model-source'] === 'inherit'
      && reqNoneRow?.props['data-pm-card-model-role'] === 'default'
      && textOf(reqNoneRow ?? {}) === 'Req no minimums → inherit',
      `card=${reqCard !== undefined} cardText=${JSON.stringify(textOf(reqCard ?? {}).slice(0, 240))} req=${JSON.stringify(textOf(reqCardRow ?? {}))} source=${reqCardRow?.props['data-pm-card-model-source']} role=${reqCardRow?.props['data-pm-card-model-role']} none=${JSON.stringify(textOf(reqNoneRow ?? {}))}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    // K286: the config drawer is one stage-tabbed panel (no duplicated wide
    // contract rows), with an effective summary + freeze badge, tool-aware
    // contract editing and undoable clears for contracts and the preset.
    states.tools[0] = laneState({ pipelines: [pipelineOf({
      goal: 'Refactor config modal',
      template: 'coding',
      contracts: {
        ORCHESTRATE: { input: 'brief', output: 'plan', acceptance: 'scope agreed', readTools: ['search'], writeTools: ['artifact_write'] },
        EXECUTE: { input: 'tasks', output: 'module A', acceptance: 'tests green', readTools: ['read', 'search'], writeTools: ['edit', 'bash'] },
      },
      stagePolicies: { VALIDATE: { preset: 'read-only' } },
      modelPolicies: { EXECUTE: { default: { provider: 'acme', model: 'coder-1' } } },
      modelRequirements: {
        at: timelineNow, template: 'coding', mode: 'direct', templateDefaultsApplied: true,
        base: { multimodal: false, modalities: {}, grades: { coding: 4 } },
        agents: {
          EXECUTE: { role: 'coding', requirements: { multimodal: false, modalities: {}, grades: { coding: 4, reasoning: 4 } }, requirementsText: 'coding>=4, reasoning>=4', route: { provider: 'acme', model: 'coder-1' }, source: 'profile' },
          VALIDATE: { role: 'default', requirements: { multimodal: false, modalities: {}, grades: { reasoning: 4 } }, requirementsText: 'reasoning>=4', source: 'inherit' },
        },
        assignments: {},
      },
      budget: { maxTurns: 20, turnsUsed: 2, maxTokens: 0 },
    })] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-config-open'] !== undefined)[0].props.onClick()
    await flush()
    const cfgTree = renderTools()
    const cfgSummary = findAll(cfgTree, node => node.props?.['data-pm-config-summary'] !== undefined)[0]
    const cfgBadge = findAll(cfgTree, node => node.props?.['data-pm-freeze-badge'] !== undefined)[0]
    const cfgGoalSummary = findAll(cfgTree, node => node.props?.['data-pm-config-summary-goal'] !== undefined)[0]
    const cfgTemplateSummary = findAll(cfgTree, node => node.props?.['data-pm-config-summary-template'] !== undefined)[0]
    const cfgPresetSummary = findAll(cfgTree, node => node.props?.['data-pm-config-summary-preset'] !== undefined)[0]
    const cfgModelsSummary = findAll(cfgTree, node => node.props?.['data-pm-config-summary-models'] !== undefined)[0]
    const cfgContractsSummary = findAll(cfgTree, node => node.props?.['data-pm-config-summary-contracts'] !== undefined)[0]
    const cfgStageTabs = findAll(cfgTree, node => node.props?.['data-pm-config-stage'] !== undefined)
    const cfgPanel = findAll(cfgTree, node => node.props?.['data-pm-config-contract-panel'] !== undefined)[0]
    check('K286', cfgSummary !== undefined
      && cfgBadge?.props['data-pm-freeze-badge'] === 'launch-frozen'
      && textOf(cfgBadge ?? {}) === 'Frozen at launch'
      && textOf(cfgGoalSummary ?? {}) === 'Refactor config modal'
      && textOf(cfgTemplateSummary ?? {}) === 'Coding'
      && textOf(cfgPresetSummary ?? {}) === 'read-only'
      && textOf(cfgModelsSummary ?? {}) === 'EXECUTE: coding ≥4 · reasoning ≥4 · VALIDATE: reasoning ≥4'
      && textOf(cfgContractsSummary ?? {}) === '2 set'
      && cfgStageTabs.map(node => node.props['data-pm-config-stage']).join(',') === 'ORCHESTRATE,EXECUTE,VALIDATE'
      && cfgStageTabs.filter(node => node.props['data-pm-config-stage-state'] === 'active').map(node => node.props['data-pm-config-stage']).join(',') === 'EXECUTE'
      && cfgPanel?.props['data-pm-config-contract-panel'] === 'EXECUTE'
      && findAll(cfgTree, node => node.props?.['data-pm-config-contract'] !== undefined).length === 0,
      `badge=${cfgBadge?.props['data-pm-freeze-badge']} summary=${JSON.stringify([textOf(cfgGoalSummary ?? {}), textOf(cfgTemplateSummary ?? {}), textOf(cfgPresetSummary ?? {}), textOf(cfgModelsSummary ?? {}), textOf(cfgContractsSummary ?? {})])} tabs=${cfgStageTabs.map(node => node.props['data-pm-config-stage'])}`)
    const cfgOutputSummary = findAll(cfgTree, node => node.props?.['data-pm-config-contract-output'] !== undefined)[0]
    const cfgToolsSummary = findAll(cfgTree, node => node.props?.['data-pm-config-contract-tools'] !== undefined)[0]
    const cfgValidateTab = findAll(cfgTree, node => node.props?.['data-pm-config-stage'] === 'VALIDATE')[0]
    cfgValidateTab.props.onClick()
    await flush()
    const validatePanelTree = renderTools()
    const validatePanel = findAll(validatePanelTree, node => node.props?.['data-pm-config-contract-panel'] !== undefined)[0]
    const validateEmpty = findAll(validatePanelTree, node => node.props?.['data-pm-config-contract-empty'] !== undefined)[0]
    check('K286a', textOf(cfgOutputSummary ?? {}) === 'module A'
      && textOf(cfgToolsSummary ?? {}) === 'Read tools: read, search · Write tools: edit, bash'
      && validatePanel?.props['data-pm-config-contract-panel'] === 'VALIDATE'
      && validateEmpty?.props['data-pm-config-contract-empty'] === 'VALIDATE',
      `panel=${validatePanel?.props['data-pm-config-contract-panel']} tools=${JSON.stringify(textOf(cfgToolsSummary ?? {}))}`)
    findAll(validatePanelTree, node => node.props?.['data-pm-config-stage'] === 'EXECUTE')[0].props.onClick()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-config-contract-edit'] !== undefined)[0].props.onClick()
    await flush()
    const cfgEditTree = renderTools()
    const cfgContractForm = findAll(cfgEditTree, node => node.props?.['data-pm-contract-form'] !== undefined)[0]
    const cfgReadField = findAll(cfgContractForm ?? {}, node => node.props?.['data-pm-contract-readTools'] !== undefined)[0]
    const cfgWriteField = findAll(cfgContractForm ?? {}, node => node.props?.['data-pm-contract-writeTools'] !== undefined)[0]
    check('K286b', cfgContractForm?.props['data-pm-contract-form'] === 'EXECUTE'
      && cfgReadField?.props.value === 'read, search'
      && cfgWriteField?.props.value === 'edit, bash'
      && findAll(cfgEditTree, node => node.props?.['data-pm-contract-edit'] !== undefined).length === 0,
      `form=${cfgContractForm?.props['data-pm-contract-form']} read=${JSON.stringify(cfgReadField?.props.value)} write=${JSON.stringify(cfgWriteField?.props.value)}`)
    findAll(cfgContractForm, node => node.props?.['data-pm-contract-output'] !== undefined)[0].props.onChange({ target: { value: 'module B' } })
    cfgReadField.props.onChange({ target: { value: 'read, search, fetch' } })
    await flush()
    const cfgEditedForm = findAll(renderTools(), node => node.props?.['data-pm-contract-form'] !== undefined)[0]
    const callsBeforeCfgContractSave = calls.length
    await findAll(cfgEditedForm, node => node.props?.['data-pm-contract-save'] !== undefined)[0].props.onClick()
    await flush()
    check('K286c', calls.length === callsBeforeCfgContractSave + 1 && bodyOf().args.action === 'set_contract'
      && bodyOf().args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ input: 'tasks', output: 'module B', acceptance: 'tests green', readTools: ['read', 'search', 'fetch'], writeTools: ['edit', 'bash'] })
      && findAll(renderTools(), node => node.props?.['data-pm-contract-form'] !== undefined).length === 0,
      JSON.stringify(bodyOf().args.args))
    findAll(renderTools(), node => node.props?.['data-pm-config-contract-edit'] !== undefined)[0].props.onClick()
    await flush()
    const clearContractForm = findAll(renderTools(), node => node.props?.['data-pm-contract-form'] !== undefined)[0]
    findAll(clearContractForm, node => node.props?.['data-pm-contract-clear'] !== undefined)[0].props.onClick()
    await flush()
    const armedTree = renderTools()
    check('K286d', findAll(armedTree, node => node.props?.['data-pm-contract-clear-confirm'] !== undefined).length === 1,
      `confirm=${findAll(armedTree, node => node.props?.['data-pm-contract-clear-confirm'] !== undefined).length} forms=${findAll(armedTree, node => node.props?.['data-pm-contract-form'] !== undefined).length} clear=${findAll(armedTree, node => node.props?.['data-pm-contract-clear'] !== undefined).length}`)
    findAll(renderTools(), node => node.props?.['data-pm-contract-clear-confirm'] !== undefined)[0].props.onClick()
    await flush()
    const contractUndoTree = renderTools()
    const contractUndoStrip = findAll(contractUndoTree, node => node.props?.['data-pm-undo-strip'] !== undefined)[0]
    check('K286e', bodyOf().args.action === 'set_contract' && JSON.stringify(bodyOf().args.args) === JSON.stringify({ clear: true })
      && contractUndoStrip?.props['data-pm-undo-strip'] === 'contract'
      && /Contract cleared/.test(textOf(contractUndoStrip ?? {})),
      `undo=${contractUndoStrip?.props['data-pm-undo-strip']} args=${JSON.stringify(bodyOf().args.args)}`)
    await findAll(contractUndoTree, node => node.props?.['data-pm-undo'] !== undefined)[0].props.onClick()
    await flush()
    check('K286f', bodyOf().args.action === 'set_contract'
      && bodyOf().args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ input: 'tasks', output: 'module A', acceptance: 'tests green', readTools: ['read', 'search'], writeTools: ['edit', 'bash'] }),
      JSON.stringify(bodyOf().args.args))
    const callsBeforePresetClear = calls.length
    findAll(renderTools(), node => node.props?.['data-pm-config-preset-clear'] !== undefined)[0].props.onClick()
    await flush()
    check('K286g', calls.length === callsBeforePresetClear
      && findAll(renderTools(), node => node.props?.['data-pm-config-preset-clear-confirm'] !== undefined).length === 1,
      'preset clear is armed before it posts')
    findAll(renderTools(), node => node.props?.['data-pm-config-preset-clear-confirm'] !== undefined)[0].props.onClick()
    await flush()
    const presetUndoTree = renderTools()
    const presetUndoStrip = findAll(presetUndoTree, node => node.props?.['data-pm-undo-strip'] !== undefined)[0]
    check('K286h', bodyOf().args.action === 'set_policy' && bodyOf().args.uri === 'pm://dsh/pipeline/s-idle'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ stage: 'VALIDATE', clear: true })
      && presetUndoStrip?.props['data-pm-undo-strip'] === 'preset',
      JSON.stringify(bodyOf().args.args))
    await findAll(presetUndoTree, node => node.props?.['data-pm-undo'] !== undefined)[0].props.onClick()
    await flush()
    check('K286i', bodyOf().args.action === 'set_policy'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ stage: 'VALIDATE', preset: 'read-only' }),
      JSON.stringify(bodyOf().args.args))
    findAll(renderTools(), node => node.props?.['data-pm-config-stage'] === 'EXECUTE')[0].props.onClick()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()

    // K286j: templates are preview-only until applied; hover/click shows the
    // goal, both contracts, budget, preset and tool-permission note.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ goal: '', contracts: {}, budget: { maxTurns: 0 }, stagePolicies: {} })] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-config-open'] !== undefined)[0].props.onClick()
    await flush()
    const tplTree = renderTools()
    const tplButtons = findAll(tplTree, node => node.props?.['data-pm-template-preset'] !== undefined)
    const tplBugfix = findAll(tplTree, node => node.props?.['data-pm-template-preset'] === 'bugfix')[0]
    tplBugfix.props.onMouseEnter()
    await flush()
    const hoverPreview = findAll(renderTools(), node => node.props?.['data-pm-template-preview'] !== undefined)[0]
    const previewStages = findAll(hoverPreview ?? {}, node => node.props?.['data-pm-template-preview-contract'] !== undefined)
    const previewBudget = findAll(hoverPreview ?? {}, node => node.props?.['data-pm-template-preview-budget'] !== undefined)[0]
    const previewPreset = findAll(hoverPreview ?? {}, node => node.props?.['data-pm-template-preview-preset'] !== undefined)[0]
    const previewTools = findAll(hoverPreview ?? {}, node => node.props?.['data-pm-template-preview-tools'] !== undefined)[0]
    check('K286j', tplButtons.map(node => node.props['data-pm-template-preset']).join(',') === 'code,bugfix,research'
      && hoverPreview?.props['data-pm-template-preview'] === 'bugfix'
      && previewStages.map(node => node.props['data-pm-template-preview-contract']).join(',') === 'EXECUTE,VALIDATE'
      && /Output:/.test(textOf(hoverPreview ?? {}))
      && /Turn budget: 15 turns/.test(textOf(previewBudget ?? {}))
      && /Validate preset: readonly/.test(textOf(previewPreset ?? {}))
      && /Tool permissions: Existing tool permissions stay unchanged/.test(textOf(previewTools ?? {})),
      `buttons=${tplButtons.map(node => node.props['data-pm-template-preset'])} preview=${hoverPreview?.props['data-pm-template-preview']} budget=${JSON.stringify(textOf(previewBudget ?? {}))}`)
    tplBugfix.props.onMouseLeave()
    await flush()
    check('K286k', findAll(renderTools(), node => node.props?.['data-pm-template-preview'] !== undefined).length === 0,
      'leaving a preset hides its hover preview')
    tplBugfix.props.onClick()
    await flush()
    const pickedPreviewTree = renderTools()
    const pickedPreview = findAll(pickedPreviewTree, node => node.props?.['data-pm-template-preview'] !== undefined)[0]
    const pickedTemplate = findAll(pickedPreviewTree, node => node.props?.['data-pm-template-preset'] === 'bugfix')[0]
    check('K286l', pickedPreview?.props['data-pm-template-preview'] === 'bugfix'
      && pickedTemplate?.props['data-pm-template-picked'] === '1'
      && pickedTemplate?.props['aria-pressed'] === 'true',
      `preview=${pickedPreview?.props['data-pm-template-preview']} picked=${pickedTemplate?.props['data-pm-template-picked']}`)
    findAll(pickedPreviewTree, node => node.props?.['data-pm-template-preview-dismiss'] !== undefined)[0].props.onClick()
    await flush()
    const dismissedTree = renderTools()
    const dismissedBugfix = findAll(dismissedTree, node => node.props?.['data-pm-template-preset'] === 'bugfix')[0]
    check('K286m', findAll(dismissedTree, node => node.props?.['data-pm-template-preview'] !== undefined).length === 0
      && dismissedBugfix?.props['data-pm-template-picked'] === undefined,
      'dismissing the preview also clears its selection')
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()

    // K286n: explicit edit state, catalog fill feedback, aligned columns,
    // non-wrapping overrides row, and save disabled without goal/model.
    const cfgModelCatalog = {
      currency: 'USD',
      models: [
        { routeKey: 'acme/coder-1', provider: 'acme', model: 'coder-1', multimodal: false, modalities: {}, grades: { coding: 5, reasoning: 4 }, priced: true },
        { routeKey: 'acme/general-1', provider: 'acme', model: 'general-1', multimodal: true, modalities: { image: true }, grades: { coding: 2, reasoning: 3 }, priced: true },
      ],
    }
    const cfgFrozen = {
      at: timelineNow, template: 'coding', mode: 'direct', templateDefaultsApplied: true,
      base: { multimodal: false, modalities: {}, grades: { coding: 4 } },
      agents: {
        EXECUTE: { role: 'coding', requirements: { multimodal: false, modalities: {}, grades: { coding: 4 } }, requirementsText: 'coding>=4', route: { provider: 'acme', model: 'coder-1' }, source: 'profile' },
        VALIDATE: { role: 'default', requirements: { multimodal: false, modalities: {}, grades: { coding: 4 } }, requirementsText: 'coding>=4', source: 'cite' },
      },
      assignments: {},
    }
    states.tools[0] = laneState({ pipelines: [pipelineOf({ goal: '', modelRequirements: cfgFrozen, modelCatalog: cfgModelCatalog, modelPolicies: {} })] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-config-open'] !== undefined)[0].props.onClick()
    await flush()
    let cfgPolicyTree = renderTools()
    let cfgPolicyForm = findAll(cfgPolicyTree, node => node.props?.['data-pm-model-policy-form'] !== undefined)[0]
    if (cfgPolicyForm === undefined) {
      const candidates = states.tools.map((entry, slot) => (entry === false ? slot : -1)).filter(slot => slot >= 0)
      for (const slot of candidates) {
        const saved = states.tools[slot]
        states.tools[slot] = true
        try {
          if (findAll(renderTools(), node => node.props?.['data-pm-model-policy-form'] !== undefined).length === 1) {
            states.tools[slot] = saved
            states.tools[slot] = true
            break
          }
        } catch { /* not the policy flag */ }
        states.tools[slot] = saved
      }
      await flush()
      cfgPolicyTree = renderTools()
      cfgPolicyForm = findAll(cfgPolicyTree, node => node.props?.['data-pm-model-policy-form'] !== undefined)[0]
    }
    findAll(cfgPolicyTree, node => node.props?.['data-pm-model-policy-stage'] !== undefined)[0].props.onChange({ target: { value: 'EXECUTE' } })
    await flush()
    cfgPolicyTree = renderTools()
    const cfgEditing = findAll(cfgPolicyTree, node => node.props?.['data-pm-model-policy-editing'] !== undefined)[0]
    const cfgColumns = findAll(cfgPolicyTree, node => node.props?.['data-pm-model-catalog-columns'] !== undefined)[0]
    const cfgCatalogRows = findAll(cfgPolicyTree, node => node.props?.['data-pm-model-catalog-row'] !== undefined)
    const cfgPolicySave = findAll(cfgPolicyTree, node => node.props?.['data-pm-model-policy-save'] !== undefined)[0]
    const cfgCurrentRow = findAll(cfgPolicyTree, node => node.props?.['data-pm-model-policy-current-row'] !== undefined)[0]
    const cfgProviderInput = findAll(cfgPolicyTree, node => node.props?.['data-pm-model-policy-provider'] !== undefined)[0]
    const cfgModelInput = findAll(cfgPolicyTree, node => node.props?.['data-pm-model-policy-model'] !== undefined)[0]
    check('K286n', cfgPolicyForm !== undefined && cfgEditing?.props['data-pm-model-policy-editing'] === 'EXECUTE'
      && /Editing: Execute \(EXECUTE\)/.test(textOf(cfgEditing ?? {}))
      && cfgColumns?.props['data-pm-model-catalog-columns'] === 'minmax(0, 1.35fr) minmax(0, 1.1fr) max-content'
      && cfgCatalogRows.length === 2
      && cfgCatalogRows.every(node => node.props.style?.gridTemplateColumns === cfgColumns.props['data-pm-model-catalog-columns'])
      && cfgCurrentRow?.props.style?.whiteSpace === 'nowrap' && cfgCurrentRow?.props.style?.overflowX === 'auto'
      && cfgCurrentRow?.props.style?.scrollbarWidth === 'thin'
      && cfgPolicySave?.props.disabled === true
      && findAll(cfgPolicyTree, node => node.props?.['data-pm-model-policy-goal-required'] !== undefined).length === 1,
      `editing=${JSON.stringify(textOf(cfgEditing ?? {}))} columns=${cfgColumns?.props['data-pm-model-catalog-columns']} rows=${cfgCatalogRows.map(node => node.props.style?.gridTemplateColumns)} saveDisabled=${cfgPolicySave?.props.disabled}`)
    cfgProviderInput.props.onChange({ target: { value: '' } })
    cfgModelInput.props.onChange({ target: { value: '' } })
    await flush()
    const clearedInputsTree = renderTools()
    const clearedSave = findAll(clearedInputsTree, node => node.props?.['data-pm-model-policy-save'] !== undefined)[0]
    check('K286o', clearedSave?.props.disabled === true
      && findAll(clearedInputsTree, node => node.props?.['data-pm-model-policy-goal-required'] !== undefined).length === 1,
      'empty model and empty goal both disable save')
    findAll(clearedInputsTree, node => node.props?.['data-pm-model-catalog-row'] === 'acme/general-1')[0].props.onClick()
    await flush()
    const filledTree = renderTools()
    const filledProvider = findAll(filledTree, node => node.props?.['data-pm-model-policy-provider'] !== undefined)[0]
    const filledModel = findAll(filledTree, node => node.props?.['data-pm-model-policy-model'] !== undefined)[0]
    const filledPicked = findAll(filledTree, node => node.props?.['data-pm-model-policy-picked'] !== undefined)[0]
    const filledRow = findAll(filledTree, node => node.props?.['data-pm-model-catalog-row'] === 'acme/general-1')[0]
    check('K286p', filledProvider?.props.value === 'acme' && filledModel?.props.value === 'general-1'
      && filledPicked?.props['data-pm-model-policy-picked'] === 'acme/general-1'
      && /Filled, pending save: acme\/general-1/.test(textOf(filledPicked ?? {}))
      && filledRow?.props['data-pm-model-catalog-picked'] === '1'
      && filledRow?.props['data-pm-model-catalog-selected'] === '1',
      `provider=${filledProvider?.props.value} model=${filledModel?.props.value} picked=${JSON.stringify(textOf(filledPicked ?? {}))}`)
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    states.tools[0] = laneState({ pipelines: [pipelineOf({ goal: 'Goal set', modelRequirements: cfgFrozen, modelCatalog: cfgModelCatalog, modelPolicies: {} })] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-config-open'] !== undefined)[0].props.onClick()
    await flush()
    let goalSetTree = renderTools()
    if (findAll(goalSetTree, node => node.props?.['data-pm-model-policy-model'] !== undefined).length === 0) {
      const candidates = states.tools.map((entry, slot) => (entry === false ? slot : -1)).filter(slot => slot >= 0)
      for (const slot of candidates) {
        const saved = states.tools[slot]
        states.tools[slot] = true
        try {
          if (findAll(renderTools(), node => node.props?.['data-pm-model-policy-model'] !== undefined).length === 1) break
        } catch { /* not the policy flag */ }
        states.tools[slot] = saved
      }
      await flush()
      goalSetTree = renderTools()
    }
    findAll(goalSetTree, node => node.props?.['data-pm-model-policy-model'] !== undefined)[0].props.onChange({ target: { value: '' } })
    await flush()
    const goalSetTree2 = renderTools()
    const goalSetSave = findAll(goalSetTree2, node => node.props?.['data-pm-model-policy-save'] !== undefined)[0]
    check('K286q', goalSetSave?.props.disabled === true
      && findAll(goalSetTree2, node => node.props?.['data-pm-model-policy-goal-required'] !== undefined).length === 0,
      `saveDisabled=${goalSetSave?.props.disabled} missingModelGoalSet`)
    findAll(goalSetTree2, node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    // ── compact IA: drawer modes, topbar, collapsed zones, geometry ────────
    // K274: the four drawer modes share one slot and never stack.
    states.tools[0] = laneState({ pipelines: [pipelineOf({})] })
    drainTimers()
    await flush()
    const drawerModesSeen = []
    const inspectorMode = tree => findAll(tree, node => node.props?.['data-pm-inspector'] !== undefined)[0]?.props['data-pm-inspector']
    findAll(renderTools(), node => node.props?.['data-pm-budget-capsule'] !== undefined)[0].props.onClick()
    await flush()
    drawerModesSeen.push(inspectorMode(renderTools()))
    findAll(renderTools(), node => node.props?.['data-pm-config-open'] !== undefined)[0].props.onClick()
    await flush()
    drawerModesSeen.push(inspectorMode(renderTools()))
    await openPipeDrawerShared()
    drawerModesSeen.push(inspectorMode(renderTools()))
    await closePipeDrawerShared()
    cardOf(renderTools(), 's-run').props.onClick({ target: {} })
    await flush()
    drawerModesSeen.push(inspectorMode(renderTools()))
    const stackedDrawers = findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined).length
    findAll(renderTools(), node => node.props?.['data-pm-inspector-close'] !== undefined)[0].props.onClick()
    await flush()
    check('K274', drawerModesSeen.join(',') === 'budget,config,pipe,session'
      && stackedDrawers === 1
      && findAll(renderTools(), node => node.props?.['data-pm-inspector'] !== undefined).length === 0,
      `modes=${JSON.stringify(drawerModesSeen)} stacked=${stackedDrawers}`)
    // K275: compact topbar has no inline budget/selector; the capsule, pipe
    // notice and config button open their drawers; settings owns lane controls.
    states.tools[0] = laneState({ pipelines: [pipelineOf({})] })
    drainTimers()
    await flush()
    const compactTree = renderTools()
    const compactCapsule = findAll(compactTree, node => node.props?.['data-pm-budget-capsule'] !== undefined)[0]
    findAll(compactTree, node => node.props?.['data-pm-settings-toggle'] !== undefined)[0].props.onClick()
    await flush()
    const compactSettings = findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined)[0]
    findAll(renderTools(), node => node.props?.['data-pm-settings-toggle'] !== undefined)[0].props.onClick()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    const compactNav = findAll(renderTools(), node => node.props?.['data-pm-nav-panel'] !== undefined)[0]
    check('K275', compactCapsule !== undefined
      && compactCapsule.props['data-pm-pipeline-budget'] === '3/12'
      && compactCapsule.props['data-pm-budget-ratio'] === '25'
      && findAll(compactTree, node => node.props?.['data-pm-pipeline-budget-input'] !== undefined).length === 0
      && findAll(compactTree, node => node.props?.['data-pm-pipeline-budget-bar'] !== undefined).length === 0
      && findAll(compactTree, node => node.props?.['data-pm-pipeline-select'] !== undefined).length === 0
      && findAll(compactTree, node => node.props?.['data-pm-toolbar-middle'] !== undefined).length === 0
      && compactSettings !== undefined
      && ['data-pm-lane-width', 'data-pm-motion-toggle', 'data-pm-filter-toggle', 'data-pm-pipeline-terminate']
        .every(attr => findAll(compactSettings, node => node.props?.[attr] !== undefined).length === 1)
      && findAll(compactNav, node => node.props?.['data-pm-nav-workspaces'] !== undefined).length === 1
      && findAll(compactNav, node => node.props?.['data-pm-nav-pipeline'] !== undefined).length === 1,
      `capsule=${JSON.stringify(compactCapsule?.props['data-pm-pipeline-budget'])} settings=${compactSettings !== undefined} nav=${compactNav !== undefined}`)
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    // K276: collapsed zones at zero, expanded when content exists; the model
    // chip only rides the meta line (never the card title line).
    states.tools[0] = laneState({ pipelines: [pipelineOf({ budget: {}, stages: { TOOLS: { state: 'idle', active: [], servers: [] } } })] })
    drainTimers()
    await flush()
    const quietTree = renderTools()
    const quietHumanZone = findAll(quietTree, node => node.props?.['data-pm-human-zone'] === 'pending')[0]
    const quietToolsBar = findAll(quietTree, node => node.props?.['data-pm-tool-empty'] !== undefined)[0]
    states.tools[0] = laneState({
      approvals: [{ id: 'apr-z', session: 's-run', kind: 'tool', state: 'pending', askedAt: Date.now() - 60000 }],
      pipelines: [pipelineOf({ stages: {
        EXECUTE: { state: 'running', sessions: [
          { sessionId: 's-sub', title: 'Child', state: 'running', live: true, model: 'opencode-go/qwen3.8-max', modelInfo: { provider: 'opencode-go', model: 'qwen3.8-max', reasoningEffort: 'high' } },
        ] },
        HUMAN: { state: 'waiting', pending: [{ id: 'apr-z', session: 's-run' }], artifacts: [] },
        TOOLS: { state: 'running', servers: [{ id: 'files', label: 'Files', state: 'ready' }], active: [] },
      } })],
    })
    drainTimers()
    await flush()
    const busyTree = renderTools()
    check('K276', quietHumanZone?.props['data-pm-human-collapsed'] === '1'
      && quietToolsBar?.props['data-pm-tool-collapsed'] === '1'
      && findAll(quietTree, node => node.props?.['data-pm-human-pending'] !== undefined).length === 0
      && findAll(quietTree, node => node.props?.['data-pm-tool-zone'] !== undefined).length === 0
      && findAll(busyTree, node => node.props?.['data-pm-human-pending'] !== undefined).length === 1
      && findAll(busyTree, node => node.props?.['data-pm-tool-zone'] !== undefined).length === 2,
      `human=${quietHumanZone?.props['data-pm-human-collapsed']} tools=${quietToolsBar?.props['data-pm-tool-collapsed']} qTools=${findAll(quietTree, node => node.props?.['data-pm-tool-zone'] !== undefined).length} bHuman=${findAll(busyTree, node => node.props?.['data-pm-human-pending'] !== undefined).length} bTools=${findAll(busyTree, node => node.props?.['data-pm-tool-zone'] !== undefined).length}`)
    const modelLineCard = cardOf(busyTree, 's-sub')
    check('K276b', findAll(modelLineCard ?? {}, node => node.props?.['data-pm-card-model'] !== undefined).length === 1
      && findAll(findAll(modelLineCard ?? {}, node => node.props?.['data-pm-card-stats'] !== undefined)[0] ?? {},
        node => node.props?.['data-pm-card-model'] !== undefined).length === 0,
      `models=${findAll(modelLineCard ?? {}, node => node.props?.['data-pm-card-model'] !== undefined).length}`)
    // K277: 28px corridor, lane-top bus anchors, idle overlay stays empty.
    const compactCorridorCss = String(textOf(findAll(renderPanel(), node => node.props?.className === 'pmv2-motion')[0] ?? {}))
    const compactLaneA = { left: 0, right: 200, top: 90 }
    const compactLaneB = { left: 600, right: 800, top: 90 }
    const compactCorridorGeom = module.__test.busRouteGeometry({ x: 190, y: 40 }, { x: 610, y: 40 },
      compactLaneA, compactLaneB, { top: 100, bottom: 128, y: 114 }, 1)
    states.tools[0] = laneState({ items: items.map(item => ({ ...item, status: { ...item.status, lane: 'IDLE' } })), pipelines: [pipelineOf({ stages: { TOOLS: { state: 'idle', active: [], servers: [] } } })] })
    drainTimers()
    await flush()
    check('K277', /28px/.test(compactCorridorCss) && /pmv2-bus-channel/.test(compactCorridorCss)
      && compactCorridorGeom.inCorridor === true
      && compactCorridorGeom.points[0].y === 90 && compactCorridorGeom.points[3].y === 90
      && compactCorridorGeom.points[0].x === (compactLaneA.left + compactLaneA.right) / 2
      && compactCorridorGeom.points[1].y === compactCorridorGeom.y
      && compactCorridorGeom.points[1].y >= 100 && compactCorridorGeom.points[1].y <= 128
      && compactCorridorGeom.startX !== compactCorridorGeom.endX
      && linksOf(renderTools()).filter(node => ['lineage', 'tool'].includes(node.props['data-pm-link-kind'])).length === 0,
      `css=${compactCorridorCss.length} geom=${JSON.stringify(compactCorridorGeom)} links=${linksOf(renderTools()).filter(node => ['lineage','tool'].includes(node.props['data-pm-link-kind'])).length}`)
    states.tools[0] = laneState()
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    // Normalise focus for the dock suite: a card click toggles focus, so the
    // pair of click-then-blur below clears whichever side of the toggle we are on.
    cardOf(renderTools(), 's-run').props.onClick({ target: {} })
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-tools'] !== undefined)[0]
      .props.onClick({ target: { closest: () => null } })
    await flush()
    drainTimers()
    states.tools[0] = laneState()
    drainTimers()
    await flush()
  }

  // The shared dock carries the chat surface. Card click opens the transcript
  // drawer only, so tests focus the dock explicitly via the inspector action.
  const focus = async (sessionId) => {
    // Card click opens only the drawer; focus the dock through the inspector's
    // open action. If that session was already focused, the first click closes
    // the dock, so retry once to reach the open state.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      cardOf(renderTools(), sessionId).props.onClick({ target: {} })
      await flush()
      findAll(renderTools(), node => node.props?.['data-pm-inspector-open'] === sessionId)[0]?.props.onClick()
      await flush()
      const dockNode = findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]
      if (dockNode !== undefined && dockNode.props['data-pm-dock-state'] === 'open') return dockNode
    }
    return findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]
  }
  const dockInput = () => findAll(renderTools(), node => node.props?.['data-pm-dock-input'] !== undefined)[0]
  const dockButton = label => button(renderTools(), label)
  const openDockActions = async () => {
    findAll(renderTools(), node => node.props?.['data-pm-dock-more'] !== undefined)[0].props.onClick()
    await flush()
    return findAll(renderTools(), node => node.props?.['data-pm-dock-menu'] !== undefined)[0]
  }
  const closeDock = async () => {
    findAll(renderTools(), node => node.props?.['data-pm-tools'] !== undefined)[0]
      .props.onClick({ target: { closest: () => null } })
    await flush()
  }
  const dockAction = async action => {
    const menu = await openDockActions()
    const item = findAll(menu, node => node.props?.['data-pm-dock-action'] === action)[0]
    item.props.onClick()
    await flush()
    return item
  }

  const idleDock = await focus('s-idle')
  check('K24', idleDock !== undefined && idleDock.props['data-pm-dock'] === 's-idle'
    && idleDock.props['data-pm-dock-state'] === 'open'
    && cardOf(renderTools(), 's-idle').props['data-pm-card-focused'] === 'true'
    && String(cardOf(renderTools(), 's-idle').props.className).includes('pmv2-card-focused'),
    `dock=${idleDock?.props['data-pm-dock']}`)
  dockInput().props.onChange({ target: { value: '  hello  ' } })
  const callsBeforeSend = calls.length
  const dockSend = findAll(renderTools(), node => node.props?.['data-pm-dock-send'] !== undefined)[0]
  await dockSend.props.onClick()
  await flush()
  // Focus now also opens the transcript drawer (which may issue later RPCs),
  // so look for the prompt call in the slice instead of assuming it is last;
  // the dock send button is targeted by attr because the drawer has its own.
  const sendCall = calls.slice(callsBeforeSend).find(call => call.body.args?.uri === 'pm://dsh/session/s-idle'
    && call.body.args?.action === 'prompt')
  check('K24b', sendCall !== undefined
    && sendCall.body.args.args.text === 'hello' && sendCall.body.args.args.mode === 'queue',
    JSON.stringify(sendCall?.body.args ?? calls.slice(callsBeforeSend).map(call => call.body.args)))
  const runDock = await focus('s-run')
  check('K24c', runDock.props['data-pm-dock'] === 's-run'
    && cardOf(renderTools(), 's-idle').props['data-pm-card-focused'] === undefined
    && findAll(renderTools(), node => node.props?.['data-pm-dock-mode'] !== undefined)[0].props['data-pm-dock-mode'] === 'steer',
    'moving the focus moves the dock and defaults RUN to steer')
  dockInput().props.onChange({ target: { value: 'focus' } })
  await findAll(renderTools(), node => node.props?.['data-pm-dock-send'] !== undefined)[0].props.onClick()
  check('K24d', bodyOf().args.uri === 'pm://dsh/session/s-run' && bodyOf().args.args.mode === 'steer', JSON.stringify(bodyOf().args))
  // Cancel lives in the dock action popover and still asks for confirmation.
  const callsBefore = calls.length
  const cancelItem = await dockAction('cancel')
  check('K25', calls.length === callsBefore
    && cancelItem.props['aria-label'] !== 'confirm cancel'
    && (await openDockActions()) !== undefined
    && findAll(renderTools(), node => node.props?.['data-pm-dock-action'] === 'cancel')[0].props['aria-label'] === 'confirm cancel',
    'cancel asks for confirmation first (no request is sent)')
  await findAll(renderTools(), node => node.props?.['data-pm-dock-action'] === 'cancel')[0].props.onClick()
  check('K25b', bodyOf().args.uri === 'pm://dsh/agent/s-run' && bodyOf().args.action === 'cancel', JSON.stringify(bodyOf().args))
  // Open is a dock action too.
  const openedBefore = opened.length
  await dockAction('open')
  check('K25c', opened.length === openedBefore + 1 && opened.at(-1) === 's-run', opened.join(','))
  await closeDock()
  findAll(renderTools(), node => node.props?.['data-pm-actions-toggle'] !== undefined)[0].props.onClick()
  await flush()
  button(renderTools(), 'New session').props.onClick()
  await flush()
  check('K25d', opened.at(-1) === 'new', opened.join(','))

  // A refused call (policy, conflict, transport) is reported in the HUMAN
  // decision block; a refusal never withdraws the conversation card.
  const wait2Approvals = [
    { id: 'apr-4', kind: 'tool', state: 'pending', session: 's-wait2', toolName: 'plugin_manager', reason: 'install bundle' },
    { id: 'apr-5', kind: 'tool', state: 'pending', session: 's-wait2', toolName: 'bash', reason: 'needs escalation', callId: 'call-1' },
  ]
  states.tools[0] = laneState({ approvals: wait2Approvals })
  drainTimers()
  await flush()
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, value: { ok: false, code: 'PERMISSION_DENIED', message: 'user-only' } }) })
  const abortedBefore = card.aborted
  await button(approvalOf(renderTools(), 'apr-4'), 'Approve').props.onClick()
  const refusedText = textOf(approvalOf(renderTools(), 'apr-4'))
  check('K26', /PERMISSION_DENIED: user-only/.test(refusedText) && card.aborted === abortedBefore,
    `${refusedText.trim()} | card.aborted=${card.aborted}`)
  globalThis.fetch = recordingFetch
  // ── review fixes ─────────────────────────────────────────────────────────
  // IME composition: Enter commits a candidate, it must not send the draft.
  await focus('s-idle')
  const laneInput = () => findAll(renderTools(), node => node.props?.['data-pm-dock-input'] !== undefined)[0]
  laneInput().props.onChange({ target: { value: 'ni hao' } })
  const beforeIme = calls.length
  laneInput().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true }, preventDefault() {}, keyCode: 229 })
  check('K27', calls.length === beforeIme, 'Enter during IME composition does not send')
  laneInput().props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {}, keyCode: 13 })
  await flush()
  check('K27b', calls.length === beforeIme + 1 && calls.at(-1).body.args.args.text === 'ni hao',
    'Enter outside composition sends the draft')

  // Double submit: a second send while one is in flight is refused.
  laneInput().props.onChange({ target: { value: 'twice' } })
  const beforeDouble = calls.length
  const first = findAll(renderTools(), node => node.props?.['data-pm-dock-send'] !== undefined)[0].props.onClick()
  const second = findAll(renderTools(), node => node.props?.['data-pm-dock-send'] !== undefined)[0].props.onClick()
  await Promise.all([first, second])
  await flush()
  check('K28', calls.length === beforeDouble + 1, `double submit issued ${calls.length - beforeDouble} request(s)`)

  // A decision on an approval WITHOUT a call id must not abort the visible card.
  const abortsBefore = card.aborted
  await button(approvalOf(renderTools(), 'apr-4'), 'Approve').props.onClick()
  check('K29', card.aborted === abortsBefore && bodyOf().args.uri === 'pm://dsh/approval/apr-4',
    'a call-id-less approval never withdraws an unrelated conversation card')

  states.tools[0] = laneState()
  drainTimers()
  await flush()
  // Loading/offline states must not read as authoritative empty stage columns.
  const savedTools = states.tools[0]
  states.tools[0] = { value: null, failed: false, error: '' }
  const loading = renderTools()
  check('K30', stageColumns(loading).length === 0
    && /Reading lanes/.test(textOf(loading)), 'first mount shows the loading state, not empty stages')
  states.tools[0] = { value: null, failed: true, error: 'channel 401' }
  const offline = renderTools()
  check('K30b', stageColumns(offline).length === 0
    && /channel 401/.test(textOf(offline)), 'an offline first load reports the reason')
  states.tools[0] = savedTools

  // Pending decisions are countable from the monitor snapshot in the panel head.
  states.panel[1] = { value: { metrics: { approvals: { pending: 2 } } }, failed: false, error: '' }
  const pipelineViewTree = renderPanel()
  const pipelineBadgeCount = findAll(pipelineViewTree, node => node.props?.['data-pm-panel-pending'] !== undefined).length
  showPanel(ctx, 'overview')
  const badged = renderPanel()
  const pendingBadge = findAll(badged, node => node.props?.['data-pm-panel-pending'] !== undefined)[0]
  check('K31', pipelineBadgeCount === 0
    && pendingBadge !== undefined && pendingBadge.props['data-pm-panel-pending'] === '2'
    && /Pending decisions · 2/.test(textOf(pendingBadge)),
    `panel badge = ${textOf(pendingBadge ?? {}).trim()} pipeline=${pipelineBadgeCount}`)
  showPanel(ctx, 'pipeline')
  states.panel[1] = { value: null, failed: false, error: '' }

  // ── archived sessions and @mentions ──────────────────────────────────────
  const archivedCard = findAll(renderTools(), node => node.props?.['data-pm-session'] === 's-arch')
  const toggleFilterRow = async () => {
    if (findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined).length === 0) {
      findAll(renderTools(), node => node.props?.['data-pm-settings-toggle'] !== undefined)[0].props.onClick()
      await flush()
    }
    findAll(renderTools(), node => node.props?.['data-pm-filter-toggle'] !== undefined)[0].props.onClick()
    await flush()
  }
  await toggleFilterRow()
  const hiddenNote = findAll(renderTools(), node => node.props?.['data-pm-archived-hidden'] !== undefined)
  check('K36', archivedCard.length === 0 && hiddenNote.length === 1
    && hiddenNote[0].props['data-pm-archived-hidden'] === '1',
    `archived cards=${archivedCard.length} hiddenNote=${hiddenNote.length}`)
  await toggleFilterRow()
  await flush()

  // '@' opens the host's own file/session discovery menu, inside the dock.
  const idleInputNode = () => findAll(renderTools(), node => node.props?.['data-pm-dock-input'] === 's-idle')[0]
  await focus('s-idle')
  idleInputNode().props.onChange({ target: { value: 'compare @', selectionStart: 9 } })
  await flush()
  const menu = findAll(renderTools(), node => node.props?.['data-pm-mention-menu'] === 's-idle')[0]
  const rows = findAll(renderTools(), node => node.props?.['data-pm-mention'] !== undefined)
    .map(node => node.props['data-pm-mention'])
  check('K37', menu !== undefined && rows.length === 5
    && rows[0] === '@src/main.js' && rows[1] === '@docs/'
    && rows[2] === '@[Child run](dsh-session:InNlc3Npb24tY2hpbGQ)'
    && rows[3] === '@[Other run](dsh-session:InNlc3Npb24tb3RoZXIi)'
    && rows[4] === '@[Far run](dsh-session:InNlc3Npb24tZmFy)',
    `rows=${rows.join(',')}`)
  // Arrow keys move the highlight; Enter inserts the canonical mention text.
  idleInputNode().props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, nativeEvent: {}, keyCode: 40 })
  await flush()
  idleInputNode().props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: {}, keyCode: 13 })
  await flush()
  const afterPickDraft = findAll(renderTools(), node => node.props?.['data-pm-dock-input'] === 's-idle')[0].props.value
  check('K37b', afterPickDraft === 'compare @docs/ ' && findAll(renderTools(), node => node.props?.['data-pm-mention-menu'] !== undefined).length === 0,
    JSON.stringify(afterPickDraft))
  idleInputNode().props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: {}, keyCode: 13 })
  await flush()
  check('K37c', bodyOf().args.uri === 'pm://dsh/session/s-idle' && bodyOf().args.args.text === 'compare @docs/',
    JSON.stringify(bodyOf().args.args))

  // Escape closes the menu without touching the draft; a lone '@' never sends.
  idleInputNode().props.onChange({ target: { value: '@', selectionStart: 1 } })
  await flush()
  idleInputNode().props.onKeyDown({ key: 'Escape', preventDefault() {}, nativeEvent: {}, keyCode: 27 })
  await flush()
  check('K38', findAll(renderTools(), node => node.props?.['data-pm-mention-menu'] !== undefined).length === 0,
    'Escape closes the mention menu')

  // Archived sessions are never offerable as reference candidates, even the
  // ones that are no longer live agents and so carry no archived lane flag.
  {
    const ids = archivedSessionIdsOf(ctx)
    check('K39a', ids.has('s-arch') && ids.has('s-cold-arch') && ids.size === 2,
      `archived set=${[...ids].join(',')}`)
    idleInputNode().props.onChange({ target: { value: 'again @', selectionStart: 8 } })
    await flush()
    const filteredRows = findAll(renderTools(), node => node.props?.['data-pm-mention'] !== undefined)
      .map(node => node.props['data-pm-mention'])
    const mentionNote = findAll(renderTools(), node => node.props?.['data-pm-mention-hidden'] !== undefined)
    check('K39', filteredRows.length === 5
      && filteredRows.some(value => value.includes('InNlc3Npb24tb3RoZXIi'))
      && filteredRows.some(value => value.includes('InNlc3Npb24tYXJjaA')) === false
      && filteredRows.some(value => value.includes('InNlc3Npb24tY29sZA')) === false
      && mentionNote.length === 0,
      `rows=${filteredRows.join(',')} hidden=${mentionNote.length}`)

    // Without the Workspace projection the lane list's own archived flag still filters.
    const originalGet = ctx.get
    ctx.get = name => (name === 'workspaces' ? undefined : originalGet(name))
    idleInputNode().props.onChange({ target: { value: 'third @', selectionStart: 8 } })
    await flush()
    const fallbackRows = findAll(renderTools(), node => node.props?.['data-pm-mention'] !== undefined)
      .map(node => node.props['data-pm-mention'])
    check('K39b', fallbackRows.length === 6
      && fallbackRows.some(value => value.includes('InNlc3Npb24tYXJjaA')) === false
      && fallbackRows.some(value => value.includes('InNlc3Npb24tY29sZA')),
      `rows=${fallbackRows.join(',')}`)
    ctx.get = originalGet
  }

  // ── HUMAN stage: pending decisions, artifacts, empty state ───────────────
  {
    await closeDock()
    const humanAskedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString()
    const humanApprovals = [
      { id: 'apr-human-tool', kind: 'tool', state: 'pending', session: 's-run', toolName: 'bash', reason: 'needs danger-full-access', askedAt: humanAskedAt },
      { id: 'apr-human-question', kind: 'question', state: 'pending', session: 's-idle', askedAt: humanAskedAt, questions: [
        { id: 'q1', question: 'Which approach?', options: [{ label: 'A' }, { label: 'B' }] },
      ] },
    ]
    const humanArtifacts = [
      { id: 'art-draft', rootSessionId: 's-idle', title: 'Design doc', version: 3, state: 'draft', content: 'Original body', history: [
        { version: 3, state: 'draft', at: new Date(Date.now() - 3 * 60000).toISOString(), by: 'pm', note: 'third draft' },
        { version: 2, state: 'committed', at: new Date(Date.now() - 5 * 60000).toISOString(), by: 'human', note: 'first commit' },
        { version: 1, state: 'draft', at: new Date(Date.now() - 9 * 60000).toISOString(), by: 'pm' },
      ] },
      { id: 'art-committed', rootSessionId: 's-idle', title: 'Frozen spec', version: 2, state: 'committed', content: 'Committed body' },
      { id: 'art-elsewhere', rootSessionId: 's-other', title: 'Elsewhere', version: 1, state: 'draft' },
    ]
    const humanPipeline = pipelineOf({
      stages: { HUMAN: { state: 'waiting', pending: [{ id: 'apr-human-tool', session: 's-run', kind: 'tool', askedAt: humanAskedAt }], artifacts: [] } },
    })
    states.tools[0] = laneState({ approvals: humanApprovals, artifacts: humanArtifacts, pipelines: [humanPipeline] })
    drainTimers()
    await flush()
    const tree = renderTools()
    const wrappers = humanWrappers(tree)
    const toolBlock = approvalOf(tree, 'apr-human-tool')
    check('K56', wrappers.length === 1 && wrappers[0] === 'apr-human-tool'
      && toolBlock !== undefined
      && findAll(tree, node => node.props?.['data-pm-human-artifact'] !== undefined).length === 2
      && /bash/.test(textOf(toolBlock)) && /needs danger-full-access/.test(textOf(toolBlock))
      && /waiting 2min/.test(textOf(toolBlock)),
      `human pending=${wrappers.join(',')} block=${textOf(toolBlock ?? {}).trim().slice(0, 90)}`)
    // The stage metadata bounds the queue to this pipeline's own requests, and
    // the stage header counts pending + artifacts.
    const humanColumn = stageColumn(tree, 'HUMAN')
    check('K56b', approvalOf(tree, 'apr-human-question') === undefined
      && !/Which approach\?/.test(textOf(tree))
      && humanColumn?.props['data-pm-stage-count'] === '3'
      && /waiting 2min/.test(textOf(humanColumn))
      && findAll(humanColumn ?? {}, node => node.props?.['data-pm-stage-members'] !== undefined).length === 1,
      `count=${humanColumn?.props['data-pm-stage-count']} text=${textOf(humanColumn ?? {}).trim().slice(0, 120)}`)
    // Direct approval from the HUMAN stage: same invoke payload, optimistic hide.
    const callsBeforeHuman = calls.length
    await button(toolBlock, 'Approve').props.onClick()
    await flush()
    check('K56c', calls.length === callsBeforeHuman + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/approval/apr-human-tool' && bodyOf().args.action === 'approve'
      && humanWrappers(renderTools()).length === 0,
      `${JSON.stringify(bodyOf().args)} wrappersAfter=${humanWrappers(renderTools()).length}`)
    // Draft artifacts carry their version/state and a Commit control; committed
    // artifacts are read-only. Artifacts of other pipelines are filtered out.
    const afterDecision = renderTools()
    const draft = findAll(afterDecision, node => node.props?.['data-pm-human-artifact'] === 'art-draft')[0]
    const committed = findAll(afterDecision, node => node.props?.['data-pm-human-artifact'] === 'art-committed')[0]
    check('K57', draft !== undefined && draft.props['data-pm-artifact-state'] === 'draft'
      && draft.props['data-pm-artifact-version'] === '3'
      && /Design doc/.test(textOf(draft)) && /draft v3/.test(textOf(draft))
      && committed !== undefined && committed.props['data-pm-artifact-state'] === 'committed'
      && committed.props['data-pm-artifact-version'] === '2' && /committed v2/.test(textOf(committed))
      && findAll(afterDecision, node => node.props?.['data-pm-artifact-commit'] !== undefined)
        .map(node => node.props['data-pm-artifact-commit']).join(',') === 'art-draft',
      `draft=${draft?.props['data-pm-artifact-state']} v${draft?.props['data-pm-artifact-version']} committed=${committed?.props['data-pm-artifact-state']}`)
    const callsBeforeCommit = calls.length
    await findAll(afterDecision, node => node.props?.['data-pm-artifact-commit'] === 'art-draft')[0].props.onClick()
    await flush()
    check('K57b', calls.length === callsBeforeCommit + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/artifact/s-idle%3Aart-draft' && bodyOf().args.action === 'commit'
      && JSON.stringify(bodyOf().args.args) === '{}',
      JSON.stringify(bodyOf().args))
    // Artifact creation: the header's New button opens a create overlay; a
    // non-empty title enables Save, which drafts through the pipeline URI.
    const artifactFormOf = () => findAll(renderTools(), node => node.props?.['data-pm-artifact-form'] !== undefined)[0]
    const newArtifact = findAll(renderTools(), node => node.props?.['data-pm-artifact-new'] !== undefined)[0]
    newArtifact.props.onClick()
    await flush()
    const createForm = artifactFormOf()
    const createTitle = findAll(createForm ?? {}, node => node.props?.['data-pm-artifact-title'] !== undefined)[0]
    const createContent = findAll(createForm ?? {}, node => node.props?.['data-pm-artifact-content'] !== undefined)[0]
    check('K81', newArtifact !== undefined && /New artifact/.test(textOf(newArtifact))
      && createForm?.props['data-pm-artifact-form'] === 'create'
      && createTitle?.props.value === '' && createContent?.props.value === ''
      && button(createForm, 'Save')?.props.disabled === true
      && button(createForm, 'Cancel') !== undefined
      && /New artifact/.test(textOf(createForm)),
      `form=${createForm?.props['data-pm-artifact-form']} saveDisabled=${button(createForm ?? {}, 'Save')?.props.disabled}`)
    createTitle.props.onChange({ target: { value: '  Roadmap  ' } })
    createContent.props.onChange({ target: { value: 'draft body' } })
    check('K81b', button(artifactFormOf(), 'Save').props.disabled === false,
      'a non-empty title enables the create Save')
    const callsBeforeCreate = calls.length
    await button(artifactFormOf(), 'Save').props.onClick()
    await flush()
    check('K82', calls.length === callsBeforeCreate + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/pipeline/s-idle' && bodyOf().args.action === 'draft_artifact'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ title: 'Roadmap', content: 'draft body' })
      && artifactFormOf() === undefined,
      `${JSON.stringify(bodyOf().args)} form=${artifactFormOf()?.props['data-pm-artifact-form']}`)
    // Cancel closes the create overlay without invoking anything.
    findAll(renderTools(), node => node.props?.['data-pm-artifact-new'] !== undefined)[0].props.onClick()
    await flush()
    const callsBeforeArtifactCancel = calls.length
    button(artifactFormOf(), 'Cancel').props.onClick()
    await flush()
    check('K83', calls.length === callsBeforeArtifactCancel && artifactFormOf() === undefined,
      'Cancel closes the artifact form without a request')
    // Draft rows are editable and open a prefilled form; committed rows are not.
    const editableRows = findAll(renderTools(), node => node.props?.['data-pm-artifact-edit'] !== undefined)
    check('K84', editableRows.map(node => node.props['data-pm-artifact-edit']).join(',') === 'art-draft'
      && findAll(renderTools(), node => node.props?.['data-pm-artifact-edit'] === 'art-committed').length === 0,
      `editable=${editableRows.map(node => node.props['data-pm-artifact-edit']).join(',')}`)
    editableRows[0].props.onClick()
    await flush()
    const editForm = artifactFormOf()
    const editTitle = findAll(editForm ?? {}, node => node.props?.['data-pm-artifact-title'] !== undefined)[0]
    const editContent = findAll(editForm ?? {}, node => node.props?.['data-pm-artifact-content'] !== undefined)[0]
    check('K84b', editForm?.props['data-pm-artifact-form'] === 'edit:art-draft'
      && editTitle?.props.value === 'Design doc' && editContent?.props.value === 'Original body'
      && button(editForm, 'Save').props.disabled === false,
      `form=${editForm?.props['data-pm-artifact-form']} title=${JSON.stringify(editTitle?.props.value)}`)
    editTitle.props.onChange({ target: { value: 'Design doc v2' } })
    const callsBeforeWrite = calls.length
    await button(artifactFormOf(), 'Save').props.onClick()
    await flush()
    check('K85', calls.length === callsBeforeWrite + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/artifact/s-idle%3Aart-draft' && bodyOf().args.action === 'write'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ title: 'Design doc v2', content: 'Original body' })
      && artifactFormOf() === undefined,
      JSON.stringify(bodyOf().args))
    // A rejected artifact save keeps the form open and shows the host error.
    findAll(renderTools(), node => node.props?.['data-pm-artifact-new'] !== undefined)[0].props.onClick()
    await flush()
    findAll(artifactFormOf(), node => node.props?.['data-pm-artifact-title'] !== undefined)[0]
      .props.onChange({ target: { value: 'Rejected' } })
    const savedFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ ok: true, value: { ok: false, code: 'CONFLICT', message: 'pipeline terminated' } }),
    })
    await button(artifactFormOf(), 'Save').props.onClick()
    await flush()
    const rejectedForm = artifactFormOf()
    check('K86', rejectedForm !== undefined && /CONFLICT: pipeline terminated/.test(textOf(rejectedForm)),
      textOf(rejectedForm ?? {}).slice(0, 200))
    globalThis.fetch = savedFetch
    button(rejectedForm, 'Cancel').props.onClick()
    await flush()
    check('K86b', artifactFormOf() === undefined, 'Cancel closes the rejected form')

    // Artifact version history: a row that carries `history` expands on click
    // and collapses again; buttons inside the row must not toggle it, and rows
    // without history are not expandable.
    const artifactRow = id => findAll(renderTools(), node => node.props?.['data-pm-human-artifact'] === id)[0]
    const historyBlockOf = id => findAll(renderTools(), node => node.props?.['data-pm-artifact-history'] === id)[0]
    artifactRow('art-draft').props.onClick({ target: {} })
    await flush()
    const draftHistory = historyBlockOf('art-draft')
    const historyEntries = findAll(draftHistory ?? {}, node => node.props?.['data-pm-artifact-history-entry'] !== undefined)
    check('K106', draftHistory !== undefined && artifactRow('art-draft').props['data-pm-artifact-expanded'] === 'true'
      && historyEntries.map(node => node.props['data-pm-artifact-history-entry']).join(',') === '3,2,1'
      && historyEntries.length === 3
      && /v2/.test(textOf(historyEntries[1])) && /committed/.test(textOf(historyEntries[1]))
      && /human/.test(textOf(historyEntries[1])) && /first commit/.test(textOf(historyEntries[1]))
      && /v1/.test(textOf(historyEntries[2])) && /9min/.test(textOf(historyEntries[2])),
      `entries=${historyEntries.map(node => node.props['data-pm-artifact-history-entry']).join(',')}`)
    artifactRow('art-draft').props.onClick({ target: {} })
    await flush()
    check('K107', historyBlockOf('art-draft') === undefined
      && artifactRow('art-draft').props['data-pm-artifact-expanded'] === undefined,
      'a second click collapses the history')
    // A click that lands on one of the row's own buttons never toggles.
    artifactRow('art-draft').props.onClick({ target: { closest: () => ({ tagName: 'BUTTON' }) } })
    await flush()
    check('K108', historyBlockOf('art-draft') === undefined
      && artifactRow('art-draft').props['data-pm-artifact-expanded'] === undefined,
      'button clicks inside the artifact row do not toggle history')
    // Committed artifacts seeded without history stay inert.
    artifactRow('art-committed').props.onClick({ target: {} })
    await flush()
    check('K109', historyBlockOf('art-committed') === undefined
      && artifactRow('art-committed').props['data-pm-artifact-expanded'] === undefined
      && artifactRow('art-committed').props.style?.cursor === 'default'
      && findAll(renderTools(), node => node.props?.['data-pm-artifact-history'] !== undefined).length === 0,
      `committedCursor=${artifactRow('art-committed').props.style?.cursor}`)
    // The artifact row is keyboard reachable: Enter/Space toggles, aria mirrors
    // the expanded state, and history-less rows expose no button semantics.
    const expandable = artifactRow('art-draft')
    check('K111', expandable.props.role === 'button' && expandable.props.tabIndex === 0
      && expandable.props['aria-expanded'] === 'false',
      JSON.stringify({ role: expandable.props.role, tab: expandable.props.tabIndex, expanded: expandable.props['aria-expanded'] }))
    expandable.props.onKeyDown({ key: 'Enter', preventDefault() {} })
    await flush()
    check('K111b', artifactRow('art-draft').props['aria-expanded'] === 'true' && historyBlockOf('art-draft') !== undefined,
      `expanded=${artifactRow('art-draft').props['aria-expanded']}`)
    artifactRow('art-draft').props.onKeyDown({ key: ' ', preventDefault() {} })
    await flush()
    check('K111c', historyBlockOf('art-draft') === undefined && artifactRow('art-draft').props['aria-expanded'] === 'false',
      'Space collapses the history again')
    check('K111d', artifactRow('art-committed').props.role === undefined
      && artifactRow('art-committed').props.tabIndex === undefined,
      'a history-less artifact row exposes no button semantics')

    // Expanded artifact rows preview the trimmed content above the version
    // history title (collapsed rows never render it).
    const previewOf = id => findAll(historyBlockOf(id) ?? {}, node => node.props?.['data-pm-artifact-preview'] === id)[0]
    const collapsedPreview = previewOf('art-draft')
    artifactRow('art-draft').props.onClick({ target: {} })
    await flush()
    const draftHistoryBlock = historyBlockOf('art-draft')
    const draftPreview = previewOf('art-draft')
    const historyKids = [...(draftHistoryBlock?.children ?? [])].flat()
    const previewIndex = historyKids.findIndex(child => child?.props?.['data-pm-artifact-preview'] === 'art-draft')
    const titleIndex = historyKids.findIndex(child => textOf(child) === 'Version history')
    artifactRow('art-draft').props.onClick({ target: {} })
    await flush()
    check('K154', collapsedPreview === undefined
      && draftPreview !== undefined && textOf(draftPreview) === 'Original body'
      && draftPreview.props.style?.maxHeight === 64
      && draftPreview.props.style?.overflow === 'hidden'
      && draftPreview.props.style?.whiteSpace === 'pre-wrap'
      && previewIndex >= 0 && titleIndex >= 0 && previewIndex < titleIndex
      && previewOf('art-draft') === undefined,
      `collapsed=${collapsedPreview !== undefined} preview=${JSON.stringify(textOf(draftPreview ?? {}))} order=${previewIndex}<${titleIndex}`)
    // Empty content falls back to `preview`; long content truncates at 240 + ….
    const longBody = `line ${'x'.repeat(295)}`
    states.tools[0] = laneState({ artifacts: [
      { id: 'art-blank', rootSessionId: 's-idle', title: 'Blank', version: 1, state: 'draft', content: '   ', preview: '', history: [{ version: 1, state: 'draft', at: Date.now() - 60000, by: 'pm' }] },
      { id: 'art-preview-only', rootSessionId: 's-idle', title: 'Preview only', version: 1, state: 'draft', preview: 'preview fallback text', history: [{ version: 1, state: 'draft', at: Date.now() - 60000, by: 'pm' }] },
      { id: 'art-long', rootSessionId: 's-idle', title: 'Long', version: 2, state: 'draft', content: longBody, history: [{ version: 2, state: 'draft', at: Date.now() - 60000, by: 'pm' }] },
    ], pipelines: [humanPipeline] })
    drainTimers()
    await flush()
    artifactRow('art-blank').props.onClick({ target: {} })
    await flush()
    const blankBlock = historyBlockOf('art-blank')
    const blankPreview = previewOf('art-blank')
    artifactRow('art-preview-only').props.onClick({ target: {} })
    await flush()
    const fallbackPreview = previewOf('art-preview-only')
    check('K155', blankBlock !== undefined && blankPreview === undefined
      && fallbackPreview !== undefined && textOf(fallbackPreview) === 'preview fallback text',
      `blank=${blankPreview !== undefined} fallback=${JSON.stringify(textOf(fallbackPreview ?? {}))}`)
    artifactRow('art-long').props.onClick({ target: {} })
    await flush()
    const longPreview = previewOf('art-long')
    check('K156', longPreview !== undefined
      && textOf(longPreview) === `${longBody.slice(0, 240)}…`
      && textOf(longPreview).length === 241 && textOf(longPreview).endsWith('…'),
      `length=${textOf(longPreview ?? {}).length}`)
    // Markdown-ish previews render compact blocks (headings/lists/code); plain
    // text keeps the exact pre-wrap preview covered above.
    const markdownBody = [
      '# Delivery report',
      '- module A verified',
      '- module B reworked',
      '```',
      'md5 d05e17d7',
      '```',
      'Plain closing line',
    ].join('\n')
    states.tools[0] = laneState({ artifacts: [
      { id: 'art-md', rootSessionId: 's-idle', title: 'Report', version: 3, state: 'draft', content: markdownBody, history: [{ version: 3, state: 'draft', at: Date.now() - 60000, by: 'pm' }] },
    ], pipelines: [humanPipeline] })
    drainTimers()
    await flush()
    artifactRow('art-md').props.onClick({ target: {} })
    await flush()
    const mdPreview = previewOf('art-md')
    const mdHeading = findAll(mdPreview ?? {}, node => node.props?.['data-pm-preview-heading'] !== undefined)
    const mdItems = findAll(mdPreview ?? {}, node => node.props?.['data-pm-preview-li'] !== undefined)
    const mdCode = findAll(mdPreview ?? {}, node => node.props?.['data-pm-preview-code'] !== undefined)
    check('K185', mdPreview !== undefined && mdPreview.props['data-pm-artifact-preview-md'] === '1'
      && mdPreview.props.style?.maxHeight === 96,
      JSON.stringify({ md: mdPreview?.props['data-pm-artifact-preview-md'], maxHeight: mdPreview?.props.style?.maxHeight }))
    check('K186', mdHeading.length === 1 && textOf(mdHeading[0]) === 'Delivery report'
      && mdItems.length === 2 && mdItems.every(node => /module [AB]/.test(textOf(node)))
      && /md5 d05e17d7/.test(textOf(mdCode[0] ?? {}))
      && mdCode[0]?.props?.style?.fontFamily?.includes('monospace'),
      JSON.stringify({ heading: textOf(mdHeading[0] ?? {}), items: mdItems.length, code: textOf(mdCode[0] ?? {}) }))
    check('K187', !textOf(mdPreview).includes('# Delivery') && !textOf(mdPreview).includes('```'),
      JSON.stringify(textOf(mdPreview ?? {}).slice(0, 120)))
    states.tools[0] = laneState({ approvals: humanApprovals, artifacts: humanArtifacts, pipelines: [humanPipeline] })
    drainTimers()
    await flush()
    states.tools[0] = laneState({ approvals: humanApprovals, artifacts: humanArtifacts, pipelines: [humanPipeline] })
    drainTimers()
    await flush()

    // The HUMAN stage header still reports the waiting state (the request was
    // decided here, but the seeded pipeline metadata still lists it).
    const stillWaiting = stageColumn(renderTools(), 'HUMAN')
    const waitingChip = findAll(stillWaiting ?? {}, node => node.props?.['data-pm-stage-state-chip'] !== undefined)[0]
    check('K59', /3 · waiting/.test(textOf(waitingChip)),
      `chip=${textOf(waitingChip ?? {}).slice(0, 40)}`)
    // A quiet HUMAN stage: no count suffix on the idle chip, the purposeful
    // empty copy for decisions, and the artifact empty text.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ stages: { HUMAN: { state: 'idle', pending: [], artifacts: [] } } })] })
    drainTimers()
    await flush()
    const quietHuman = stageColumn(renderTools(), 'HUMAN')
    const quietPendingZone = findAll(quietHuman ?? {}, node => node.props?.['data-pm-human-zone'] === 'pending')[0]
    const quietArtifactZone = findAll(quietHuman ?? {}, node => node.props?.['data-pm-human-zone'] === 'artifacts')[0]
    check('K59b', textOf(findAll(quietHuman, node => node.props?.['data-pm-stage-state-chip'] !== undefined)[0]) === '0'
      && /waiting \d+min/.test(textOf(quietHuman)) === false
      && quietPendingZone?.props['data-pm-human-collapsed'] === '1'
      && findAll(quietHuman, node => node.props?.['data-pm-human-pending'] !== undefined).length === 0
      && quietArtifactZone !== undefined && /No artifacts/.test(textOf(quietArtifactZone)),
      textOf(quietHuman).slice(0, 180))

    // HUMAN summary strip: pending count, latest verdict, and the artifact with
    // the greatest updatedAt — each carrying its relative age.
    const summaryOf = () => findAll(renderTools(), node => node.props?.['data-pm-human-summary'] !== undefined)[0]
    const summaryPending = () => findAll(summaryOf() ?? {}, node => node.props?.['data-pm-human-pending-count'] !== undefined)[0]
    const summaryVerdict = () => findAll(summaryOf() ?? {}, node => node.props?.['data-pm-human-last-verdict'] !== undefined)[0]
    const summaryArtifact = () => findAll(summaryOf() ?? {}, node => node.props?.['data-pm-human-last-artifact'] !== undefined)[0]
    const summaryApprovals = [
      { id: 'apr-sum-1', kind: 'tool', state: 'pending', session: 's-run', toolName: 'bash', askedAt: new Date(Date.now() - 60 * 1000).toISOString() },
      { id: 'apr-sum-2', kind: 'question', state: 'pending', session: 's-idle', questions: [{ id: 'q1', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] },
    ]
    const summaryArtifacts = [
      { id: 'art-new', rootSessionId: 's-idle', title: 'Fresh spec', version: 4, state: 'draft', content: 'x', updatedAt: Date.now() - 60 * 1000 },
      { id: 'art-old', rootSessionId: 's-idle', title: 'Stale spec', version: 2, state: 'committed', content: 'y', updatedAt: Date.now() - 5 * 60 * 1000 },
      { id: 'art-other-root', rootSessionId: 's-other', title: 'Elsewhere', version: 9, state: 'draft', updatedAt: Date.now() - 1000 },
    ]
    states.tools[0] = laneState({
      approvals: summaryApprovals,
      artifacts: summaryArtifacts,
      pipelines: [pipelineOf({
        validation: { verdict: 'send_back', at: Date.now() - 2 * 60 * 1000, round: 1 },
        stages: { HUMAN: { state: 'waiting', pending: [
          { id: 'apr-sum-1', session: 's-run' }, { id: 'apr-sum-2', session: 's-idle' },
        ], artifacts: [] } },
      })],
    })
    drainTimers()
    await flush()
    check('K127', summaryOf() === undefined
      && findAll(renderTools(), node => node.props?.['data-pm-human-pending'] !== undefined)
        .map(node => node.props['data-pm-human-pending']).sort().join(',') === 'apr-sum-1,apr-sum-2'
      && findAll(renderTools(), node => node.props?.['data-pm-human-zone'] === 'pending')[0]?.props['data-pm-human-collapsed'] === undefined,
      `pending=${findAll(renderTools(), node => node.props?.['data-pm-human-pending'] !== undefined).map(node => node.props['data-pm-human-pending']).join(',')}`)
    check('K128', findAll(renderTools(), node => node.props?.['data-pm-human-artifact'] !== undefined)
        .map(node => node.props['data-pm-human-artifact']).includes('art-new')
      && findAll(renderTools(), node => node.props?.['data-pm-human-artifact'] === 'art-other-root').length === 0,
      `artifacts=${JSON.stringify(findAll(renderTools(), node => node.props?.['data-pm-human-artifact'] !== undefined).map(node => node.props['data-pm-human-artifact']))}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    check('K130', findAll(renderTools(), node => node.props?.['data-pm-human-pending'] !== undefined).length === 0
      && findAll(renderTools(), node => node.props?.['data-pm-human-collapsed'] !== undefined).length >= 1,
      `quiet=${findAll(renderTools(), node => node.props?.['data-pm-human-pending'] !== undefined).length}`)
    // A single artifact with a zero/absent updatedAt still renders in the zone.
    states.tools[0] = laneState({
      artifacts: [{ id: 'art-zero', rootSessionId: 's-idle', title: 'Zero spec', version: 1, state: 'draft', updatedAt: 0, content: '' }],
      pipelines: [pipelineOf({ stages: { HUMAN: { pending: [], waiting: [], artifacts: [] } } })],
    })
    drainTimers()
    await flush()
    const zeroArtifact = findAll(renderTools(), node => node.props?.['data-pm-human-artifact'] === 'art-zero')[0]
    check('K131', zeroArtifact !== undefined && /Zero spec/.test(textOf(zeroArtifact)),
      JSON.stringify(textOf(zeroArtifact ?? {})))
    states.tools[0] = laneState()
    drainTimers()
    await flush()
  }

  // ── HUMAN decision blocks: multi-question progress ──────────────────────
  {
    const stamp = offsetMin => new Date(Date.now() - offsetMin * 60 * 1000).toISOString()
    const multiPending = {
      id: 'apr-human-multi', kind: 'question', state: 'pending', session: 's-idle', askedAt: stamp(3),
      questions: [
        { id: 'qa', header: 'First', question: 'Pick A', options: [{ label: 'A' }, { label: 'B' }] },
        { id: 'qb', header: 'Second', question: 'Pick B', options: [{ label: 'C' }, { label: 'D' }] },
      ],
    }
    states.tools[0] = laneState({
      approvals: [multiPending],
      pipelines: [pipelineOf({ stages: {
        HUMAN: { state: 'waiting', pending: [{ id: 'apr-human-multi', session: 's-idle' }], artifacts: [] },
      } })],
    })
    drainTimers()
    await flush()
    const questionNodes = () => findAll(renderTools(), node => node.props?.['data-pm-question'] !== undefined)
    const blockText = () => textOf(approvalOf(renderTools(), 'apr-human-multi'))
    check('K58', /2 questions/.test(blockText()) && /1\/2/.test(blockText()) && /2\/2/.test(blockText())
      && questionNodes().length === 2
      && approvalOf(renderTools(), 'apr-human-multi') !== undefined,
      blockText().slice(0, 200))
    findAll(questionNodes()[0], node => node.type === 'button')[0].props.onClick()
    await flush()
    check('K58b', /1 left/.test(blockText()) && findAll(questionNodes()[1], node => node.type === 'button').length > 0,
      blockText().slice(0, 220))
    // Submit stays disabled until at least one question is answered.
    const submit = button(approvalOf(renderTools(), 'apr-human-multi'), 'Submit')
    check('K58c', submit !== undefined && submit.props.disabled === false,
      `submit disabled=${submit?.props.disabled}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
  }

  // ── conversation timeline: on-card activity + inline waterfall ────────────
  {
    const bodyClick = () => ({ target: {} })
    const controlClick = () => ({ target: { closest: () => ({ tagName: 'BUTTON' }) } })

    // The RUN card already exposes what it is doing, without opening anything.
    const runCard = cardOf(renderTools(), 's-run')
    const runActivity = findAll(runCard, node => node.props?.['data-pm-card-activity'] !== undefined)[0]
    const runTicks = findAll(runCard, node => node.props?.['data-pm-card-tick'] !== undefined)
      .map(node => node.props['data-pm-card-tick'])
    check('K40', runActivity !== undefined && runActivity.props['data-pm-card-activity'] === 'running'
      && /tool call/.test(textOf(runActivity)) && runTicks[runTicks.length - 1] === 'running' && runTicks.includes('ok'),
      `${runActivity?.props['data-pm-card-activity']} ticks=${runTicks.join(',')} text=${textOf(runActivity ?? {}).trim()}`)
    // An idle card stays quiet, and a click on a control keeps its own meaning.
    check('K40a', findAll(cardOf(renderTools(), 's-idle'), node => node.props?.['data-pm-card-activity'] !== undefined).length === 0,
      'idle cards show no activity strip')
    cardOf(renderTools(), 's-run').props.onClick(controlClick())
    await flush()
    check('K40b', findAll(renderTools(), node => node.props?.['data-pm-waterfall'] !== undefined).length === 0,
      'clicking a card control does not open the waterfall')

    // Card body click opens the transcript drawer ONLY: the bottom dock must
    // not slide up in the same gesture. The Timeline control in the explicitly
    // focused dock expands the waterfall INSIDE that card.
    cardOf(renderTools(), 's-run').props.onClick(bodyClick())
    await flush()
    const drawerOnly = renderTools()
    check('K40c', findAll(drawerOnly, node => node.props?.['data-pm-inspector'] === 'session').length === 1
      && findAll(drawerOnly, node => node.props?.['data-pm-dock'] !== undefined).length === 0
      && findAll(drawerOnly, node => node.props?.['data-pm-waterfall'] !== undefined).length === 0,
      'card click opens the drawer only (no dock, no waterfall)')
    await focus('s-run')
    const focusedCard = cardOf(renderTools(), 's-run')
    check('K40c2', focusedCard.props['data-pm-card-focused'] === 'true'
      && String(focusedCard.props.className).includes('pmv2-card-focused')
      && findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]?.props['data-pm-dock'] === 's-run'
      && findAll(renderTools(), node => node.props?.['data-pm-waterfall'] !== undefined).length === 0,
      'explicit focus opens the dock without expanding a waterfall yet')
    await dockAction('timeline')
    await flush()
    const withTimeline = renderTools()
    const runCardOpen = cardOf(withTimeline, 's-run')
    const waterfall = findAll(runCardOpen, node => node.props?.['data-pm-waterfall'] !== undefined)[0]
    const rows = findAll(runCardOpen, node => node.props?.['data-pm-waterfall-event'] !== undefined)
      .map(node => ({ name: node.props['data-pm-waterfall-event'], phase: node.props['data-pm-waterfall-phase'], duration: node.props['data-pm-waterfall-duration'] }))
    const count = findAll(runCardOpen, node => node.props?.['data-pm-waterfall-count'] !== undefined)[0]
    check('K40d', waterfall !== undefined && waterfall.props['data-pm-waterfall'] === 's-run'
      && count?.props['data-pm-waterfall-count'] === '3'
      && rows.length === 3
      && rows[0].name === 'agent/status' && rows[0].phase === 'settled'
      && rows[1].name === 'tools/execute' && rows[1].phase === 'settled' && rows[1].duration === '42'
      && rows[2].name === 'tools/execute' && rows[2].phase === 'running' && rows[2].duration === '',
      JSON.stringify({ count: count?.props['data-pm-waterfall-count'], rows }))
    // The waterfall lives in the focused card only.
    check('K40e', findAll(renderTools(), node => node.props?.['data-pm-waterfall'] !== undefined).length === 1
      && findAll(cardOf(renderTools(), 's-idle'), node => node.props?.['data-pm-waterfall'] !== undefined).length === 0
      && runCardOpen.props['data-pm-card-open'] === 'true'
      && findAll(renderTools(), node => node.props?.['data-pm-dock-timeline'] !== undefined).length === 0,
      'exactly one inline waterfall, owned by the focused card; dock Timeline reads pressed')
    // The lane poll itself carries the ring, both through the read verb only.
    check('K40f', /kind: 'dsh\/agent'/.test(source) && /kind: 'dsh\/event', view: 'status'/.test(source)
      && /verb: 'list'/.test(source),
      'the lane poll reads agents and the bridged event ring with read verbs')
    // The dock Timeline toggles it closed again.
    await dockAction('timeline')
    check('K41', findAll(renderTools(), node => node.props?.['data-pm-waterfall'] !== undefined).length === 0,
      'the dock Timeline toggles the inline waterfall closed')
    // Moving the focus to another card expands that card's (empty) timeline.
    await focus('s-idle')
    await dockAction('timeline')
    const idleTimeline = findAll(cardOf(renderTools(), 's-idle'), node => node.props?.['data-pm-waterfall'] !== undefined)[0]
    check('K41b', idleTimeline?.props['data-pm-waterfall'] === 's-idle' && /No event yet/.test(textOf(idleTimeline)),
      `timeline=${idleTimeline?.props['data-pm-waterfall']}`)
    // An outside click drops the focus and slides the dock down (no close button).
    findAll(renderTools(), node => node.props?.['data-pm-tools'] !== undefined)[0]
      .props.onClick({ target: { closest: () => null } })
    await flush()
    const closingDock = findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]
    check('K41c', cardOf(renderTools(), 's-idle').props['data-pm-card-focused'] === undefined
      && closingDock?.props['data-pm-dock-state'] === 'closed'
      && String(closingDock?.props.style?.transform).includes('translateY')
      && closingDock?.props.style?.opacity === 0
      && closingDock?.props.style?.position === 'absolute'
      && findAll(renderTools(), node => node.props?.['data-pm-dock-close'] !== undefined).length === 0,
      `dock=${closingDock?.props['data-pm-dock-state']}`)
    // An outside click while a card is focused also hides the dock.
    await focus('s-run')
    check('K41d', findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]?.props['data-pm-dock-state'] === 'open',
      're-focusing opens the dock again')
  }

  // ── waterfall row pairing (pure helpers) ──────────────────────────────────
  {
    const { timelineRows, eventLabel, formatOffset, timelineDetail, eventsOfSession } = module.__test
    const rows = timelineRows([
      { name: 'tools/execute', seq: 1, at: 100, phase: 'start', startedAt: 100, facts: { sessionId: 's', toolName: 'bash', callId: 'c1' } },
      { name: 'tools/execute', seq: 2, at: 140, phase: 'end', startedAt: 100, durationMs: 40, ok: true, facts: { sessionId: 's', toolName: 'bash', callId: 'c1' } },
      { name: 'agent/status', seq: 3, at: 90, facts: { sessionId: 's', status: 'running' } },
      { name: 'approval/request', seq: 4, at: 150, phase: 'start', startedAt: 150, facts: { sessionId: 's', kind: 'tool' } },
      { name: 'tools/execute', seq: 5, at: 160, phase: 'end', startedAt: 155, durationMs: 5, ok: false, facts: { sessionId: 's', toolName: 'edit', callId: 'c9' } },
    ])
    check('K42', rows.length === 4 && rows[0].name === 'agent/status' && rows[0].at === 90
      && rows[1].name === 'tools/execute' && rows[1].durationMs === 40 && rows[1].running === false && rows[1].ok === true
      && rows[2].name === 'approval/request' && rows[2].running === true
      && rows[3].name === 'tools/execute' && rows[3].durationMs === 5 && rows[3].ok === false,
      JSON.stringify(rows.map(row => `${row.name}:${row.running ? 'run' : row.durationMs}`)))
    check('K42b', eventLabel('tools/execute') === 'tool call' && eventLabel('made/up') === 'made/up'
      && formatOffset(0) === '+0ms' && formatOffset(1450) === '+1.4s'
      && timelineDetail({ facts: { sessionId: 's', toolName: 'bash', callId: 'c1' }, error: 'denied' }) === 'bash · c1 · denied',
      `${eventLabel('tools/execute')} | ${formatOffset(1450)}`)
    const mine = eventsOfSession([
      { name: 'tools/execute', seq: 2, at: 20, facts: { sessionId: 's-1' } },
      { name: 'agent/status', seq: 9, at: 10, facts: { sessionId: 's-1' } },
      { name: 'agent/status', seq: 1, at: 5, facts: { sessionId: 's-other' } },
      { name: 'subagent/start', seq: 3, at: 30, facts: { parentSessionId: 's-1' } },
    ], 's-1')
    check('K42c', mine.map(event => event.seq).join(',') === '9,2,3',
      `order=${mine.map(event => event.seq).join(',')}`)
  }

  // ── tools toolbar: actions popover + filter bar + drawers ────────────────
  {
    const cardIds = () => findAll(renderTools(), node => node.props?.['data-pm-lane-card'] !== undefined)
      .map(node => node.props['data-pm-session'])
    const visibleStages = () => stageNamesOf(renderTools())
    const actionsToggle = () => findAll(renderTools(), node => node.props?.['data-pm-actions-toggle'] !== undefined)[0]
    // The filter row moved into the settings popover; force that popover open
    // through its hook slot before reading the toggle (effects never re-run in
    // the stub, and clicking the row itself closes the popover).
    const settingsOpenSlot = (() => {
      const candidates = states.tools.map((entry, slot) => (entry === false ? slot : -1)).filter(slot => slot >= 0)
      for (const slot of candidates) {
        const saved = states.tools[slot]
        states.tools[slot] = true
        try {
          if (findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined).length === 1) {
            states.tools[slot] = saved
            return slot
          }
        } catch { /* candidate slot is not the settings open flag */ }
        states.tools[slot] = saved
      }
      return -1
    })()
    const filterToggle = () => {
      if (settingsOpenSlot >= 0) states.tools[settingsOpenSlot] = true
      return findAll(renderTools(), node => node.props?.['data-pm-filter-toggle'] !== undefined)[0]
    }

    // One row, two buttons: the old Refresh / New session buttons moved inside
    // the left popover and only the two toggles remain on the bar.
    states.tools[0] = laneState({ pipelines: [
      pipelineOf({ rootSessionId: 's-idle', title: 'Idle session', workspaceId: 'ws-a', workspaceTitle: '插件开发', workspacePath: '/opt/dsh/Basic', workspaceOrder: 1 }),
      pipelineOf({ rootSessionId: 's-run', title: 'Running session', workspaceId: 'ws-b', workspaceTitle: '文档', workspacePath: '/opt/dsh/docs', workspaceOrder: 2 }),
    ] })
    drainTimers()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    const navWorkspaces = findAll(renderTools(), node => node.props?.['data-pm-workspace-tabs'] !== undefined)
    findAll(renderTools(), node => node.props?.['data-pm-nav-toggle'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    await flush()
    check('K43', actionsToggle() !== undefined
      && button(renderTools(), 'Refresh') === undefined && button(renderTools(), 'New session') === undefined
      && findAll(renderTools(), node => node.props?.['data-pm-toolbar-middle'] !== undefined).length === 0
      && navWorkspaces.length === 1
      && findAll(renderTools(), node => node.props?.['data-pm-lane-width'] !== undefined).length === 0,
      `middle=${findAll(renderTools(), node => node.props?.['data-pm-toolbar-middle'] !== undefined).length} workspaceTabs=${navWorkspaces.length}`)
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    actionsToggle().props.onClick()
    await flush()
    const menu = findAll(renderTools(), node => node.props?.['data-pm-actions-menu'] !== undefined)[0]
    const menuItems = findAll(menu, node => node.props?.['data-pm-action'] !== undefined)
      .map(node => node.props['data-pm-action'])
    const menuRows = findAll(menu ?? {}, node => node.props?.['data-pm-action'] !== undefined)
    check('K43b', menu !== undefined
      && menuItems.join(',') === 'new-session,refresh,drawer-overview,drawer-executions,drawer-console'
      && actionsToggle().props['aria-expanded'] === true
      && Number(menu.props.style?.minWidth) >= 220
      && /bg-layer-2|bg-base|#ffffff/.test(String(menu.props.style?.background ?? ''))
      && menuRows.every(node => Number(node.props.style?.minHeight) >= 34 && node.props.className?.includes('pmv2-menu-item')),
      `items=${menuItems.join(',')} width=${menu?.props.style?.minWidth} bg=${menu?.props.style?.background}`)
    const openedBefore = opened.length
    findAll(menu, node => node.props?.['data-pm-action'] === 'new-session')[0].props.onClick()
    await flush()
    check('K43c', opened.length === openedBefore + 1 && opened.at(-1) === 'new'
      && findAll(renderTools(), node => node.props?.['data-pm-actions-menu'] !== undefined).length === 0,
      `opened=${opened.slice(openedBefore).join(',')}`)
    // A click outside the popover closes it again.
    actionsToggle().props.onClick()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-tools'] !== undefined)[0].props.onClick({ target: { closest: () => null } })
    await flush()
    check('K43d', findAll(renderTools(), node => node.props?.['data-pm-actions-menu'] !== undefined).length === 0,
      'an outside click closes the action popover')

    // Pause/resume: the header shows a paused badge with its reason, and the
    // actions menu swaps pause ↔ resume (neither exists on a terminated run).
    states.tools[0] = laneState({ pipelines: [pipelineOf({ paused: true, pausedReason: 'budget review' })] })
    drainTimers()
    await flush()
    const pausedBadge = findAll(renderTools(), node => node.props?.['data-pm-pipeline-paused'] !== undefined)[0]
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    check('K123', pausedBadge !== undefined && pausedBadge.props['data-pm-pipeline-paused'] === '1'
      && textOf(pausedBadge) === 'paused' && pausedBadge.props.title === 'budget review'
      && String(pausedBadge.props.style?.color).includes('state-warn-primary')
      && findAll(renderTools(), node => node.props?.['data-pm-pipeline-paused'] !== undefined).length === 0,
      `paused=${JSON.stringify(textOf(pausedBadge ?? {}))} title=${JSON.stringify(pausedBadge?.props.title)}`)
    const actionMenu = async () => {
      actionsToggle().props.onClick()
      await flush()
      return findAll(renderTools(), node => node.props?.['data-pm-actions-menu'] !== undefined)[0]
    }
    const actionKeys = menu => findAll(menu, node => node.props?.['data-pm-action'] !== undefined)
      .map(node => node.props['data-pm-action'])
    // Pause/resume/terminate live in the pipeline header now: the actions menu
    // carries none of them, and a terminated run hides the header controls.
    const menuTree = await actionMenu()
    const menuKeys = actionKeys(menuTree)
    findAll(renderTools(), node => node.props?.['data-pm-tools'] !== undefined)[0]
      .props.onClick({ target: { closest: () => null } })
    await flush()
    check('K124', menuKeys.join(',') === 'new-session,refresh,drawer-overview,drawer-executions,drawer-console'
      && menuKeys.includes('pause') === false && menuKeys.includes('resume') === false
      && menuKeys.includes('terminate') === false
      && findAll(renderTools(), node => node.props?.['data-pm-pipeline-pause'] !== undefined).length === 1
      && findAll(renderTools(), node => node.props?.['data-pm-pipeline-terminate'] !== undefined).length === 0,
      `menu=${menuKeys.join(',')}`)
    states.tools[0] = laneState({ pipelines: [pipelineOf({ terminated: true })] })
    drainTimers()
    await flush()
    const stoppedMenu = await actionMenu()
    const stoppedKeys = actionKeys(stoppedMenu)
    findAll(renderTools(), node => node.props?.['data-pm-tools'] !== undefined)[0]
      .props.onClick({ target: { closest: () => null } })
    await flush()
    check('K125', findAll(renderTools(), node => node.props?.['data-pm-pipeline-pause'] !== undefined).length === 0
      && findAll(renderTools(), node => node.props?.['data-pm-pipeline-terminate'] !== undefined).length === 0
      && stoppedKeys.includes('pause') === false && stoppedKeys.includes('resume') === false
      && stoppedKeys.includes('terminate') === false,
      `stoppedMenu=${stoppedKeys.join(',')}`)
    // A rejected pause from the header surfaces the host error in the header.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    const pauseFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ ok: true, value: { ok: false, code: 'CONFLICT', message: 'pause locked' } }),
    })
    await findAll(renderTools(), node => node.props?.['data-pm-pipeline-pause'] !== undefined)[0].props.onClick()
    await flush()
    check('K126', /CONFLICT: pause locked/.test(textOf(findAll(renderTools(), node => node.props?.['data-pm-pipeline'] !== undefined)[0] ?? {})),
      textOf(findAll(renderTools(), node => node.props?.['data-pm-pipeline'] !== undefined)[0] ?? {}).slice(0, 200))
    globalThis.fetch = pauseFetch
        states.tools[0] = laneState()
    drainTimers()
    await flush()

    // Secondary surfaces moved into the toolbar: a drawer overlay opens from
    // the actions menu and closes back to the pipeline main view.
    actionsToggle().props.onClick()
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-action'] === 'drawer-overview')[0].props.onClick()
    await flush()
    const drawerPanel = renderPanel()
    const drawerOverlay = findAll(drawerPanel, node => node.props?.['data-pm-drawer'] !== undefined)[0]
    const closeDrawer = findAll(drawerOverlay ?? drawerPanel, node => node.props?.['data-pm-drawer-close'] !== undefined)[0]
    closeDrawer.props.onClick()
    await flush()
    const backToPipeline = renderPanel()
    check('K73', drawerOverlay?.props['data-pm-drawer'] === 'overview'
      && backToPipeline.props['data-pm-tab'] === 'pipeline'
      && findAll(backToPipeline, node => node.props?.['data-pm-drawer'] !== undefined).length === 0
      && toolsElement(backToPipeline) !== undefined,
      `drawer=${drawerOverlay?.props['data-pm-drawer']} after=${backToPipeline.props['data-pm-tab']}`)

    // The settings popover hosts the filter-row toggle; opening it renders the
    // backgroundless filter bar on the toolbar row.
    check('K44', filterToggle() !== undefined
      && findAll(renderTools(), node => node.props?.['data-pm-filters'] !== undefined).length === 0,
      'filters start closed')
    filterToggle().props.onClick()
    await flush()
    const bar = findAll(renderTools(), node => node.props?.['data-pm-filters'] !== undefined)[0]
    check('K44b', bar !== undefined && filterToggle().props['data-pm-filter-toggle'] === 'open'
      && findAll(bar, node => node.props?.['data-pm-filter-stage'] !== undefined).length === 5
      && findAll(bar, node => node.props?.['data-pm-filter-query'] !== undefined).length === 1
      && bar.props.style?.background === 'transparent' && bar.props.style?.border === 'none',
      'the filter bar renders backgroundless and the toggle flips to open')
    // A stage chip hides the whole column and its cards.
    findAll(bar, node => node.props?.['data-pm-filter-stage'] === 'EXECUTE')[0].props.onClick()
    await flush()
    check('K44c', visibleStages().join(',') === 'ORCHESTRATE,TOOLS,VALIDATE,HUMAN'
      && cardIds().includes('s-run') === false && cardIds().includes('s-sub') === false,
      `stages=${visibleStages().join(',')}`)
    findAll(renderTools(), node => node.props?.['data-pm-filter-stage'] === 'EXECUTE')[0].props.onClick()
    await flush()
    check('K44d', visibleStages().join(',') === 'ORCHESTRATE,EXECUTE,TOOLS,VALIDATE,HUMAN'
      && cardIds().includes('s-run') === true,
      `stages=${visibleStages().join(',')}`)
    // The settings menu carries the compact IA controls (replaces the old
    // toolbar lane-width/motion/filter cluster).
    const settingsKeys = findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined).length === 0
      ? (() => { filterToggle(); return findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined)[0] })()
      : findAll(renderTools(), node => node.props?.['data-pm-settings-menu'] !== undefined)[0]
    check('K44d2', settingsKeys !== undefined
      && findAll(settingsKeys, node => node.props?.['data-pm-lane-width'] !== undefined).length === 1
      && findAll(settingsKeys, node => node.props?.['data-pm-motion-toggle'] !== undefined).length === 1
      && findAll(settingsKeys, node => node.props?.['data-pm-filter-toggle'] !== undefined).length === 1
      && findAll(settingsKeys, node => node.props?.['data-pm-pipeline-terminate'] !== undefined).length === 1,
      'settings menu has lane width, motion, filters and terminate')
    // A hidden stage counts as an active filter in the bar summary.
    findAll(renderTools(), node => node.props?.['data-pm-filter-stage'] === 'EXECUTE')[0].props.onClick()
    await flush()
    const filteredChip = findAll(renderTools(), node => node.props?.['data-pm-toolbar-filtered'] !== undefined)[0]
    check('K44d3', filteredChip?.props['data-pm-toolbar-filtered'] === '1'
      && findAll(renderTools(), node => node.props?.['data-pm-toolbar-lane'] !== undefined).length === 0,
      `chip=${filteredChip?.props['data-pm-toolbar-filtered']}`)
    findAll(renderTools(), node => node.props?.['data-pm-filter-stage'] === 'EXECUTE')[0].props.onClick()
    await flush()
    // The query filters cards by title.
    findAll(renderTools(), node => node.props?.['data-pm-filter-query'] !== undefined)[0]
      .props.onChange({ target: { value: 'idle' } })
    await flush()
    check('K44e', cardIds().join(',') === 's-idle', `cards=${cardIds().join(',')}`)
    // Subagent toggle drops descendant cards.
    findAll(renderTools(), node => node.props?.['data-pm-filter-query'] !== undefined)[0]
      .props.onChange({ target: { value: '' } })
    await flush()
    findAll(renderTools(), node => node.props?.['data-pm-filter-subagents'] !== undefined)[0].props.onClick()
    await flush()
    check('K44f', cardIds().includes('s-sub') === false && cardIds().length > 0, `cards=${cardIds().join(',')}`)
    findAll(renderTools(), node => node.props?.['data-pm-filter-subagents'] !== undefined)[0].props.onClick()
    await flush()
    // The activity toggle keeps only conversations with bridged events.
    findAll(renderTools(), node => node.props?.['data-pm-filter-active'] !== undefined)[0].props.onClick()
    await flush()
    check('K44g', cardIds().join(',') === 's-run', `cards=${cardIds().join(',')}`)
    // Reset restores every card; the bar stays open until toggled.
    findAll(renderTools(), node => node.props?.['data-pm-filter-reset'] !== undefined)[0].props.onClick()
    await flush()
    check('K44h', cardIds().includes('s-idle') && cardIds().includes('s-sub') && cardIds().includes('s-run')
      && findAll(renderTools(), node => node.props?.['data-pm-filters'] !== undefined).length === 1,
      `cards=${cardIds().join(',')}`)
    // Hiding every stage shows the explanatory hint instead of an empty grid.
    for (const stage of STAGES) {
      findAll(renderTools(), node => node.props?.['data-pm-filter-stage'] === stage)[0].props.onClick()
      await flush()
    }
    check('K44i', findAll(renderTools(), node => node.props?.['data-pm-lanes-hidden'] !== undefined).length === 1
      && visibleStages().length === 0,
      `stages=${visibleStages().join(',')}`)
    findAll(renderTools(), node => node.props?.['data-pm-filter-reset'] !== undefined)[0].props.onClick()
    await flush()
    filterToggle().props.onClick()
    await flush()
    check('K44j', findAll(renderTools(), node => node.props?.['data-pm-filters'] !== undefined).length === 0
      && visibleStages().join(',') === STAGES.join(','),
      'the filter toggle closes the bar and restores the five stages')
  }

  // ── dock: backgroundless shell, 4-row composer, send group + trigger popover ─
  {
    // Card click only opens the transcript drawer now; focus the dock explicitly.
    await focus('s-run')
    const dockMode = () => findAll(renderTools(), node => node.props?.['data-pm-dock-mode'] !== undefined)[0].props['data-pm-dock-mode']
    const modelSelect = () => findAll(renderTools(), node => node.props?.['data-pm-dock-model'] !== undefined)[0]
    const composer = () => findAll(renderTools(), node => node.props?.['data-pm-dock-input'] !== undefined)[0]
    const dock = () => findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]
    const sendBtn = () => findAll(renderTools(), node => node.props?.['data-pm-dock-send'] !== undefined)[0]
    const trigger = () => findAll(renderTools(), node => node.props?.['data-pm-dock-more'] !== undefined)[0]
    const selectedModel = findAll(modelSelect(), node => node.type === 'option' && node.props?.value === 'p::m')[0]
    const surface = findAll(renderTools(), node => node.props?.['data-pm-dock-surface'] !== undefined)[0]
    const rowOrder = (() => {
      const row = findAll(renderTools(), node => node.props?.['data-pm-dock-actions-row'] !== undefined)[0]
      return findAll(row, node => node.props?.['data-pm-dock-row-spacer'] !== undefined
        || node.props?.['data-pm-dock-model'] !== undefined
        || node.props?.['data-pm-dock-effort'] !== undefined
        || node.props?.['data-pm-dock-send'] !== undefined)
        .map(node => node.props['data-pm-dock-row-spacer'] !== undefined ? 'spacer'
          : node.props['data-pm-dock-model'] !== undefined ? 'model'
            : node.props['data-pm-dock-effort'] !== undefined ? 'effort' : 'send')
        .join(',')
    })()
    check('K45', dockMode() === 'steer' && modelSelect().props.value === 'p::m'
      && findAll(modelSelect(), node => node.props?.value === 'q::n').length === 1
      && textOf(selectedModel) === 'M'
      && findAll(renderTools(), node => node.props?.['data-pm-dock-preset'] !== undefined).length === 0
      && composer().type === 'textarea' && composer().props.rows === 4
      && findAll(renderTools(), node => node.props?.['data-pm-dock-title'] !== undefined).length === 0
      && findAll(renderTools(), node => node.props?.['data-pm-dock-status-dot'] !== undefined).length === 0
      && findAll(renderTools(), node => node.props?.['data-pm-dock-actions-row'] !== undefined).length === 1
      && findAll(findAll(renderTools(), node => node.props?.['data-pm-dock-actions-row'] !== undefined)[0],
        node => node.props?.['data-pm-dock-model'] !== undefined).length === 1
      && findAll(findAll(renderTools(), node => node.props?.['data-pm-dock-actions-row'] !== undefined)[0],
        node => node.props?.['data-pm-dock-effort'] !== undefined).length === 1
      && findAll(findAll(renderTools(), node => node.props?.['data-pm-dock-actions-row'] !== undefined)[0],
        node => node.props?.['data-pm-dock-send'] !== undefined).length === 1
      && findAll(findAll(renderTools(), node => node.props?.['data-pm-dock-actions-row'] !== undefined)[0],
        node => node.props?.['data-pm-dock-more'] !== undefined).length === 1
      && rowOrder === 'model,effort,spacer,send'
      && dock().props.style?.position === 'absolute'
      && dock().props.style?.bottom === 12 && dock().props.style?.left === 0 && dock().props.style?.right === 0
      && dock().props.style?.width === '50%'
      && dock().props.style?.marginLeft === 'auto' && dock().props.style?.marginRight === 'auto'
      && findAll(renderTools(), node => node.props?.['data-pm-tools-scroll'] !== undefined).length === 1
      && findAll(findAll(renderTools(), node => node.props?.['data-pm-tools-scroll'] !== undefined)[0],
        node => node.props?.['data-pm-dock'] !== undefined).length === 0
      && composer().props.style?.resize === 'none'
      && dock().props.style?.background === 'transparent'
      && dock().props.style?.border === 'none' && dock().props.style?.boxShadow === 'none'
      && surface !== undefined
      && String(surface.props.style?.background).includes('bg-layer-2')
      && String(surface.props.style?.border).includes('border-l1')
      && findAll(renderTools(), node => node.props?.['data-pm-dock-close'] !== undefined).length === 0
      && String(sendBtn().props.style?.background).includes('label-primary')
      && String(sendBtn().props.style?.color).includes('bg-base')
      && sendBtn().props.style?.height === 28 && sendBtn().props.style?.borderRadius === 999
      && String(sendBtn().props.className).includes('pmv2-send')
      && String(trigger().props.className).includes('pmv2-dock-trigger'),
      JSON.stringify({
        mode: dockMode(), model: modelSelect().props.value, qOption: findAll(modelSelect(), n => n.props?.value === 'q::n').length,
        label: textOf(selectedModel), presets: findAll(renderTools(), n => n.props?.['data-pm-dock-preset'] === 'standard').length,
        composer: composer().type, rows: composer().props.rows,
        pos: dock().props.style?.position, bottom: dock().props.style?.bottom, width: dock().props.style?.width,
        bg: dock().props.style?.background, border: dock().props.style?.border, shadow: dock().props.style?.boxShadow,
        closes: findAll(renderTools(), n => n.props?.['data-pm-dock-close'] !== undefined).length,
        sendBg: sendBtn().props.style?.background, sendColor: sendBtn().props.style?.color, order: rowOrder,
      }))
    // Switching the model calls the session action with provider/model split.
    await modelSelect().props.onChange({ target: { value: 'q::n' } })
    await flush()
    check('K45b', bodyOf().args.uri === 'pm://dsh/session/s-run' && bodyOf().args.action === 'select_model'
      && bodyOf().args.args.provider === 'q' && bodyOf().args.args.model === 'n', JSON.stringify(bodyOf().args))
    // The triangle trigger opens a popover anchored right above it; the mode
    // options and the Timeline/Open/Cancel icons live inside that popover.
    const menu = await openDockActions()
    const modeOptions = findAll(menu, node => node.props?.['data-pm-dock-mode-option'] !== undefined)
      .map(node => node.props['data-pm-dock-mode-option'])
    const actions = findAll(menu, node => node.props?.['data-pm-dock-action'] !== undefined)
      .map(node => node.props['data-pm-dock-action'])
    check('K45c', modeOptions.join(',') === 'queue,steer,inject' && actions.join(',') === 'timeline,open,cancel'
      && menu.props.style?.bottom === 'calc(100% + 8px)' && menu.props.style?.right === 0
      && trigger().props['data-pm-dock-more-state'] === 'open'
      && trigger().props['aria-expanded'] === true,
      `modes=${modeOptions.join(',')} actions=${actions.join(',')}`)    // Mode = inject sends agent context instead of a prompt.
    findAll(menu, node => node.props?.['data-pm-dock-mode-option'] === 'inject')[0].props.onClick()
    await flush()
    composer().props.onChange({ target: { value: 'note' } })
    await sendBtn().props.onClick()
    check('K45d', dockMode() === 'inject'
      && bodyOf().args.uri === 'pm://dsh/agent/s-run' && bodyOf().args.action === 'inject'
      && bodyOf().args.args.message === 'note', JSON.stringify(bodyOf().args))
    // inject → queue: the same send button sends a queued prompt.
    const queueMenu = await openDockActions()
    findAll(queueMenu, node => node.props?.['data-pm-dock-mode-option'] === 'queue')[0].props.onClick()
    await flush()
    composer().props.onChange({ target: { value: 'later' } })
    await sendBtn().props.onClick()
    check('K45e', dockMode() === 'queue' && trigger().props['data-pm-dock-more-state'] === 'closed'
      && bodyOf().args.uri === 'pm://dsh/session/s-run' && bodyOf().args.args.mode === 'queue', JSON.stringify(bodyOf().args))
    // Shift+Enter inserts a newline instead of sending.
    const beforeShift = calls.length
    composer().props.onChange({ target: { value: 'line1' } })
    composer().props.onKeyDown({ key: 'Enter', shiftKey: true, preventDefault() {}, nativeEvent: {}, keyCode: 13 })
    check('K45f', calls.length === beforeShift, 'Shift+Enter does not send')
    // The trigger flips up → down triangle and the popover closes on its own.
    trigger().props.onClick()
    await flush()
    const openedState = trigger().props['data-pm-dock-more-state']
    trigger().props.onClick()
    await flush()
    check('K45g', openedState === 'open'
      && findAll(renderTools(), node => node.props?.['data-pm-dock-menu'] !== undefined).length === 0
      && trigger().props['data-pm-dock-more-state'] === 'closed',
      `opened=${openedState} closed=${trigger().props['data-pm-dock-more-state']}`)

    // Dock more-menu stage actions: advance invokes the pipeline, provide opens
    // the same info overlay, and release only exists off ORCHESTRATE.
    const runStageMenu = await openDockActions()
    const runStageActions = findAll(runStageMenu, node => node.props?.['data-pm-dock-stage-action'] !== undefined)
      .map(node => node.props['data-pm-dock-stage-action'])
    const callsBeforeDockAdvance = calls.length
    await findAll(runStageMenu, node => node.props?.['data-pm-dock-stage-action'] === 'advance')[0].props.onClick()
    await flush()
    check('K74', runStageActions.join(',') === 'advance,provide,release'
      && calls.length === callsBeforeDockAdvance + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE' && bodyOf().args.action === 'advance'
      && JSON.stringify(bodyOf().args.args) === '{}',
      `stageActions=${runStageActions.join(',')} ${JSON.stringify(bodyOf().args)}`)
    // Release is stage-scoped too: it removes the focused session from EXECUTE.
    const releaseMenu = await openDockActions()
    const callsBeforeRelease = calls.length
    await findAll(releaseMenu, node => node.props?.['data-pm-dock-stage-action'] === 'release')[0].props.onClick()
    await flush()
    check('K149', calls.length === callsBeforeRelease + 1 && bodyOf().verb === 'invoke'
      && bodyOf().args.uri === 'pm://dsh/stage/s-idle%3AEXECUTE' && bodyOf().args.action === 'release'
      && JSON.stringify(bodyOf().args.args) === JSON.stringify({ sessionId: 's-run' }),
      JSON.stringify(bodyOf().args))
    const provideMenu = await openDockActions()
    await findAll(provideMenu, node => node.props?.['data-pm-dock-stage-action'] === 'provide')[0].props.onClick()
    await flush()
    const dockOverlay = findAll(renderTools(), node => node.props?.['data-pm-provide'] !== undefined)[0]
    check('K75', dockOverlay?.props['data-pm-provide'] === 'EXECUTE:ORCHESTRATE'
      && findAll(dockOverlay ?? {}, node => node.props?.['data-pm-provide-to'] !== undefined).length === 1,
      `overlay=${dockOverlay?.props['data-pm-provide']}`)
    button(dockOverlay, 'Cancel').props.onClick()
    await flush()
    // Moving the focus to the ORCHESTRATE session hides the release action.
    await focus('s-idle')
    const idleStageMenu = await openDockActions()
    const idleStageActions = findAll(idleStageMenu, node => node.props?.['data-pm-dock-stage-action'] !== undefined)
      .map(node => node.props['data-pm-dock-stage-action'])
    check('K76', idleStageActions.join(',') === 'advance,provide'
      && runStageActions.includes('release') && idleStageActions.includes('release') === false
      && findAll(renderTools(), node => node.props?.['data-pm-provide'] !== undefined).length === 0,
      `idle=${idleStageActions.join(',')} run=${runStageActions.join(',')}`)
    await closeDock()

    // The dock actions row labels the focused session's pipeline stage, with the
    // stage contract summary in its title.
    states.tools[0] = laneState({ pipelines: [pipelineOf({ contracts: {
      EXECUTE: { input: 'tasks', output: 'module A', acceptance: 'tests green' },
    } })] })
    drainTimers()
    await flush()
    await focus('s-run')
    const dockStageChip = findAll(renderTools(), node => node.props?.['data-pm-dock-stage'] !== undefined)[0]
    check('K132', dockStageChip !== undefined && dockStageChip.props['data-pm-dock-stage'] === 'EXECUTE'
      && textOf(dockStageChip) === 'Execute'
      && dockStageChip.props.title === 'Output: module A · Acceptance: tests green'
      && findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined).length === 1,
      `stage=${dockStageChip?.props['data-pm-dock-stage']} title=${JSON.stringify(dockStageChip?.props.title)}`)
    await closeDock()
    states.tools[0] = laneState()
    drainTimers()
    await flush()
  }

  // ── dock send button: five states, success dismisses the dock ─────────────
  {
    // Drain timers queued by earlier successful sends before this scenario.
    drainTimers()
    await flush()
    states.tools[0] = laneState()
    await focus('s-idle')
    const sendNode = () => findAll(renderTools(), node => node.props?.['data-pm-dock-send'] !== undefined)[0]
    const sendState = () => sendNode().props['data-pm-dock-send-state']
    findAll(renderTools(), node => node.props?.['data-pm-dock-input'] !== undefined)[0]
      .props.onChange({ target: { value: '' } })
    await flush()
    check('K46', sendState() === 'disabled' && sendNode().props.disabled === true,
      `state=${sendState()}`)
    findAll(renderTools(), node => node.props?.['data-pm-dock-input'] !== undefined)[0]
      .props.onChange({ target: { value: 'ping' } })
    await flush()
    check('K46b', sendState() === 'enabled' && sendNode().props.disabled === false, `state=${sendState()}`)
    // Sending: the request is in flight, the pill shows a spinner + label.
    let release
    const gate = new Promise(resolve => { release = resolve })
    globalThis.fetch = () => gate
    const pending = sendNode().props.onClick()
    await flush()
    const sendingDock = findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]
    check('K46c', sendState() === 'sending' && sendNode().props.disabled === true
      && findAll(sendNode(), node => /pmv2-send-spinner/.test(String(node.props?.className ?? ''))).length === 1
      && /working/i.test(textOf(sendingDock)) === false
      && String(sendNode().props.style?.background).includes('label-primary')
      && String(sendNode().props.style?.color).includes('bg-base'),
      `state=${sendState()} bg=${sendNode().props.style?.background}`)
    release({ ok: true, json: async () => ({ ok: true, value: { ok: true, code: 'OK' } }) })
    await pending
    await flush()
    globalThis.fetch = recordingFetch
    check('K46d', sendState() === 'ok' && /Sent/.test(textOf(sendNode())), `state=${sendState()} text=${textOf(sendNode())}`)
    // One second later: dock slides down, focus cleared, success state resets.
    runPendingTimeouts()
    await flush()
    const closedDock = findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]
    check('K46e', (closedDock === undefined || closedDock.props['data-pm-dock-state'] === 'closed')
      && cardOf(renderTools(), 's-idle').props['data-pm-card-focused'] === undefined,
      `dock=${closedDock?.props['data-pm-dock-state'] ?? 'dismissed'}`)
    // Failed send: pill reports failure for a second, then returns to idle.
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    await focus('s-run')
    findAll(renderTools(), node => node.props?.['data-pm-dock-input'] !== undefined)[0]
      .props.onChange({ target: { value: 'nope' } })
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, value: { ok: false, code: 'INTERNAL', message: 'boom' } }) })
    await findAll(renderTools(), node => node.props?.['data-pm-dock-send'] !== undefined)[0].props.onClick()
    check('K46f', sendState() === 'error' && /failed/.test(textOf(sendNode())), `state=${sendState()}`)
    runPendingTimeouts()
    await flush()
    check('K46g', sendState() === 'enabled', `state=${sendState()}`)
    globalThis.fetch = recordingFetch
    await closeDock()
    drainTimers()
    await flush()
  }

  // ── dock mentions: the native grouped slash menu and its pick kinds ───────
  {
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    await focus('s-idle')
    const input = () => findAll(renderTools(), node => node.props?.['data-pm-dock-input'] !== undefined)[0]
    const menuOf = () => findAll(renderTools(), node => node.props?.['data-pm-mention-menu'] !== undefined)[0]
    const menuRows = menu => findAll(menu, node => node.props?.['data-pm-mention'] !== undefined)
    // '/doc' matches only the skill group: no Host command ranks on that query.
    input().props.onChange({ target: { value: '/doc', selectionStart: 4 } })
    await flush()
    const skillMenu = menuOf()
    const skillRows = menuRows(skillMenu).map(node => node.props['data-pm-mention'])
    check('K47', skillMenu?.props['data-pm-mention-kind'] === 'slash' && skillRows.join(',') === '/dsh-doc'
      && findAll(skillMenu, node => node.props?.['data-pm-mention-group'] === 'skill').length === 1,
      `kind=${skillMenu?.props['data-pm-mention-kind']} rows=${skillRows.join(',')}`)
    // Tab settles a skill row (only directories drill) and inserts its spelling.
    input().props.onKeyDown({ key: 'Tab', shiftKey: false, preventDefault() {}, nativeEvent: {}, keyCode: 9 })
    await flush()
    check('K47b', input().props.value === '/dsh-doc ' && menuOf() === undefined,
      JSON.stringify(input().props.value))
    input().props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: {}, keyCode: 13 })
    await flush()
    check('K47c', bodyOf().args.uri === 'pm://dsh/session/s-idle' && bodyOf().args.args.text === '/dsh-doc',
      JSON.stringify(bodyOf().args.args))
    // A plain sentence containing a slash does not open the menu.
    drainTimers()
    await flush()
    await focus('s-run')
    input().props.onChange({ target: { value: 'and/or ', selectionStart: 7 } })
    await flush()
    check('K47d', menuOf() === undefined, 'a slash inside a word does not trigger the menu')
    // References open the @ menu with the native file/subagent/session rows.
    input().props.onChange({ target: { value: '@', selectionStart: 1 } })
    await flush()
    const referenceMenu = menuOf()
    check('K47e', referenceMenu?.props['data-pm-mention-kind'] === 'reference'
      && menuRows(referenceMenu).length === 5,
      `kind=${referenceMenu?.props['data-pm-mention-kind']} rows=${menuRows(referenceMenu).length}`)
    // A bare Host command runs detached on pick: the token is consumed and
    // nothing lands in the draft, exactly like the native menu pick.
    drainTimers()
    await flush()
    await focus('s-idle')
    input().props.onChange({ target: { value: '/comp', selectionStart: 5 } })
    await flush()
    const compactRow = menuRows(menuOf()).find(node => node.props['data-pm-mention'] === '/compact')
    const executionsBefore = commandCalls.length
    compactRow.props.onClick()
    await flush()
    check('K47f', compactRow !== undefined && commandCalls.length === executionsBefore + 1
      && commandCalls.at(-1).line === '/compact' && commandCalls.at(-1).sessionId === 's-idle'
      && input().props.value === '' && menuOf() === undefined,
      `calls=${JSON.stringify(commandCalls.slice(executionsBefore))} draft=${JSON.stringify(input().props.value)}`)
    // A claim command becomes the leading chip plus the Host's ghost hint; the
    // draft keeps the spelling and Enter sends the canonical line.
    drainTimers()
    await flush()
    await focus('s-idle')
    input().props.onChange({ target: { value: '/goal', selectionStart: 5 } })
    await flush()
    const goalRow = menuRows(menuOf()).find(node => node.props['data-pm-mention'] === '/goal')
    const goalExecutions = commandCalls.length
    goalRow.props.onClick()
    await flush()
    const hintNode = findAll(renderTools(), node => node.props?.['data-pm-dock-hint'] !== undefined)[0]
    check('K47g', input().props.value === '/goal ' && commandCalls.length === goalExecutions
      && hintNode !== undefined && textOf(hintNode) === 'describe the objective for a long-running task',
      `draft=${JSON.stringify(input().props.value)} hint=${textOf(hintNode)}`)
    input().props.onChange({ target: { value: '/goal ship it', selectionStart: 13 } })
    await flush()
    check('K47h', findAll(renderTools(), node => node.props?.['data-pm-dock-hint'] !== undefined).length === 0,
      'the hint clears once arguments are typed')
    input().props.onKeyDown({ key: 'Enter', preventDefault() {}, nativeEvent: {}, keyCode: 13 })
    await flush()
    check('K47i', commandCalls.at(-1).line === '/goal ship it',
      JSON.stringify(commandCalls.at(-1)))
    drainTimers()
    await flush()
  }
  // ── dock: model/effort switch exposes a pending state ────────────────────
  {
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    await focus('s-run')
    const row1 = () => findAll(renderTools(), node => node.props?.['data-pm-dock-switching'] !== undefined)[0]
    const modelSelect = () => findAll(renderTools(), node => node.props?.['data-pm-dock-model'] !== undefined)[0]
    let release
    const gate = new Promise(resolve => { release = resolve })
    globalThis.fetch = () => gate
    const pending = modelSelect().props.onChange({ target: { value: 'q::n' } })
    await flush()
    const switching = row1()
    check('K50', switching?.props['data-pm-dock-switching'] === 'model'
      && modelSelect().props.disabled === true && modelSelect().props['aria-busy'] === true
      && findAll(switching, node => /pmv2-send-spinner/.test(String(node.props?.className ?? ''))).length === 1,
      `switching=${switching?.props['data-pm-dock-switching']}`)
    release({ ok: true, json: async () => ({ ok: true, value: { ok: true, code: 'OK' } }) })
    await pending
    await flush()
    globalThis.fetch = recordingFetch
    check('K50b', findAll(renderTools(), node => node.props?.['data-pm-dock-switching'] !== undefined).length === 0
      && modelSelect().props.disabled === false,
      'the pending state clears once the switch resolves')
    await closeDock()
    drainTimers()
    await flush()
  }

  // ── dock: provider-grouped models, no bottom status notice ───────────────
  {
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    await focus('s-run')
    const modelSelect = findAll(renderTools(), node => node.props?.['data-pm-dock-model'] !== undefined)[0]
    const groups = findAll(modelSelect, node => node.type === 'optgroup')
    const groupLabels = groups.map(node => node.props.label)
    const groupProviders = groups.map(node => node.props['data-pm-model-provider'])
    const groupedOptions = findAll(modelSelect, node => node.type === 'option').map(node => node.props.value)
    check('K49', groups.length === 2 && groupLabels.join(',') === 'P,Q' && groupProviders.join(',') === 'p,q'
      && groupedOptions.join(',') === 'p::m,q::n',
      `groups=${groupLabels.join(',')} options=${groupedOptions.join(',')}`)
    // Switching the model no longer renders a bottom status notice.
    await modelSelect.props.onChange({ target: { value: 'q::n' } })
    await flush()
    const dock = findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]
    const statusNodes = findAll(dock, node => node.props?.role === 'status')
    check('K49b', statusNodes.length === 0 && /Model switched/.test(textOf(dock)) === false,
      `statusNodes=${statusNodes.length}`)
    await closeDock()
    drainTimers()
    await flush()
  }

  // ── mention overlay: native sections, row anatomy, geometry, skeletons ───
  {
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    await focus('s-idle')
    const input = () => findAll(renderTools(), node => node.props?.['data-pm-dock-input'] !== undefined)[0]
    const menuOf = () => findAll(renderTools(), node => node.props?.['data-pm-mention-menu'] !== undefined)[0]
    const menuRows = menu => findAll(menu, node => node.props?.['data-pm-mention'] !== undefined)
    // Skeleton rows render while the command catalog and skills are in flight.
    input().props.onChange({ target: { value: '/', selectionStart: 1 } })
    const pendingMenu = menuOf()
    check('K51a', pendingMenu !== undefined
      && findAll(pendingMenu, node => node.props?.['data-pm-mention-loading'] !== undefined).length === 2
      && pendingMenu.props['data-pm-mention-count'] === '0'
      && textOf(pendingMenu).includes('Commands') && textOf(pendingMenu).includes('Skills'),
      `count=${pendingMenu?.props['data-pm-mention-count']}`)
    await flush()
    const menu = menuOf()
    const rows = menuRows(menu)
    const mentions = rows.map(node => node.props['data-pm-mention'])
    const sections = findAll(menu, node => node.props?.['data-pm-mention-section'] !== undefined)
      .map(node => node.props['data-pm-mention-section'])
    check('K51', menu.props['data-pm-mention-kind'] === 'slash'
      && mentions.join(',') === '/goal,/plan,/feedback,/compact,/permission,/export,/dsh-doc,/office'
      && sections.join(',') === 'Add,Commands'
      && findAll(menu, node => node.props?.['data-pm-mention-group'] === 'skill').length === 1,
      `rows=${mentions.join(',')} sections=${sections.join(',')}`)
    // Row anatomy: reference-scale glyph, localized title, right-aligned detail.
    const goalRow = rows[0]
    check('K51b', goalRow.props['data-pm-mention-row'] === 'command'
      && textOf(goalRow).includes('Goal')
      && textOf(goalRow).includes('Set or view the goal for a long-running task')
      && findAll(goalRow, node => node.type === 'svg').length === 1
      && String(goalRow.props.className).includes('pmv2-mention-item')
      && goalRow.props['aria-selected'] === true,
      `text=${textOf(goalRow)}`)
    // The overlay is the native menu surface: dock-width, above the bar, themed.
    const dock = findAll(renderTools(), node => node.props?.['data-pm-dock'] !== undefined)[0]
    const surface = findAll(renderTools(), node => node.props?.['data-pm-dock-surface'] !== undefined)[0]
    check('K51c', String(menu.props.className).includes('pmv2-mention-menu')
      && findAll(surface, node => node.props?.['data-pm-mention-menu'] !== undefined).length === 0
      && findAll(dock, node => node.props?.['data-pm-mention-menu'] !== undefined).length === 1
      && ['bottom: calc(100% + 4px)', 'var(--dsw-menu-surface-fill', 'var(--dsw-radius-lg)',
        'padding: 4px', 'min-height: 34px', 'var(--dsw-alias-label-tertiary)',
        'var(--dsw-alias-interactive-bg-hover)', 'var(--dsw-alias-menu-icon)'].every(bit => source.includes(bit)),
      'native menu surface geometry and tokens')
    // Keyboard: the shared highlight moves across every ready row.
    input().props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, nativeEvent: {}, keyCode: 40 })
    await flush()
    const afterDown = menuRows(menuOf())
    check('K51d', afterDown[1].props['aria-selected'] === true && afterDown[0].props['aria-selected'] === false,
      'the shared highlight follows ArrowDown')
    input().props.onKeyDown({ key: 'Escape', preventDefault() {}, nativeEvent: {}, keyCode: 27 })
    await flush()
    check('K51e', menuOf() === undefined && input().props.value === '/', 'Escape dismisses without touching the draft')
    drainTimers()
    await flush()
  }
  // ── mention expression: chips keep the Host's native treatment ───────────
  {
    const { mentionSegments } = module.__test
    const commands = new Set(['goal', 'compact', 'plan', '目标'])
    const skills = new Set(['dsh-doc'])
    const raw = 'see @src/main.js and @docs/ plus @"my notes.md" and @[Other run](dsh-session:InNlc3Npb24tb3RoZXIi) /goal /compact /dsh-doc /usr/bin end'
    const segments = mentionSegments(raw, { commands, skills })
    const refs = segments.filter(segment => segment.type === 'ref')
    check('K52', refs.map(ref => `${ref.kind}:${ref.label}`).join(',') ===
      'file:main.js,folder:docs/,file:my notes.md,session:Other run,command:/goal,command:/compact,skill:/dsh-doc'
      && refs.map(ref => ref.raw).join('|') ===
      '@src/main.js|@docs/|@"my notes.md"|@[Other run](dsh-session:InNlc3Npb24tb3RoZXIi)|/goal|/compact|/dsh-doc'
      && segments.filter(segment => segment.type === 'text').map(segment => segment.text).join('').includes('/usr/bin')
      && mentionSegments('mail a@b.c and/or /usr/bin', { commands: new Set(), skills: new Set() })
        .every(segment => segment.type === 'text')
      && mentionSegments('/目标 写文档', { commands, skills })
        .filter(segment => segment.type === 'ref')[0].label === '/目标',
      `refs=${refs.map(ref => `${ref.kind}:${ref.label}`).join(',')}`)

    states.tools[0] = laneState()
    drainTimers()
    await flush()
    cardOf(renderTools(), 's-idle').props.onClick({ target: {} })
    await flush()
    const input = () => findAll(renderTools(), node => node.props?.['data-pm-dock-input'] !== undefined)[0]
    // Load the command vocabulary through the menu, then render a draft.
    input().props.onChange({ target: { value: '/', selectionStart: 1 } })
    await flush()
    input().props.onChange({ target: { value: '', selectionStart: 0 } })
    await flush()
    const rawDraft = 'hi @docs/ @[Other run](dsh-session:InNlc3Npb24tb3RoZXIi) /compact /dsh-doc done'
    input().props.onChange({ target: { value: rawDraft, selectionStart: rawDraft.length } })
    await flush()
    const render = renderTools()
    const layer = findAll(render, node => node.props?.['data-pm-dock-layer'] !== undefined)[0]
    const composer = findAll(render, node => node.props?.['data-pm-dock-input'] !== undefined)[0]
    const ownNodes = findAll(layer, node => node.props?.['data-pm-ref-chip'] !== undefined)
    const chips = ownNodes.map(node => node.props['data-pm-ref-chip'])
    check('K52b', chips.join(',') === 'folder,session,command,skill'
      && layer.props['aria-hidden'] === 'true'
      && composer.props.value === rawDraft
      && composer.props.style?.color === 'transparent'
      && String(composer.props.style?.caretColor).includes('business-primary'),
      `chips=${chips.join(',')} valueKept=${composer.props.value === rawDraft}`)
    const byKind = kind => findAll(layer, node => node.props?.['data-pm-ref-chip'] === kind)[0]
    check('K52c', byKind('session').props.title === 'Other run'
      && byKind('folder').props.title === 'docs/'
      && byKind('command').props.title === '/compact'
      && byKind('skill').props.title === '/dsh-doc',
      'chips title their display label, like the Host chips')
    // Typed command and skill spellings are ink-only; references carry the glyph.
    const commandChip = byKind('command')
    const referenceChip = byKind('folder')
    const referenceGlyph = findAll(referenceChip, node => node.type === 'svg')[0]
    check('K52d', commandChip.props['data-pm-ref-token'] === '1'
      && referenceChip.props['data-pm-ref-token'] === undefined
      && findAll(commandChip, node => node.type === 'svg').length === 0
      && referenceGlyph !== undefined && referenceGlyph.props.width === 14
      && referenceGlyph.props.viewBox === '0 0 16 16'
      && commandChip.props.style?.fontWeight === undefined
      && commandChip.props.style?.fontFamily === undefined
      && String(commandChip.props.style?.color).includes('state-business-primary'),
      'native chip treatment: ink for tokens, 14px glyph for references')
    // Clearing the draft removes every chip again.
    input().props.onChange({ target: { value: '', selectionStart: 0 } })
    await flush()
    check('K52e', findAll(renderTools(), node => node.props?.['data-pm-ref-chip'] !== undefined).length === 0,
      'empty composer has no chips')
    drainTimers()
    await flush()
  }

  // ── reference menu: native sections, trailing detail, drill + crumbs ─────
  {
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    await focus('s-idle')
    const input = () => findAll(renderTools(), node => node.props?.['data-pm-dock-input'] !== undefined)[0]
    const menuOf = () => findAll(renderTools(), node => node.props?.['data-pm-mention-menu'] !== undefined)[0]
    const menuRows = menu => findAll(menu, node => node.props?.['data-pm-mention'] !== undefined)
    input().props.onChange({ target: { value: 'compare @', selectionStart: 9 } })
    await flush()
    const menu = menuOf()
    const rows = menuRows(menu)
    const mentions = rows.map(node => node.props['data-pm-mention'])
    const sections = findAll(menu, node => node.props?.['data-pm-mention-section'] !== undefined)
      .map(node => node.props['data-pm-mention-section'])
    check('K53', mentions.join(',') ===
      '@src/main.js,@docs/,@[Child run](dsh-session:InNlc3Npb24tY2hpbGQ),@[Other run](dsh-session:InNlc3Npb24tb3RoZXIi),@[Far run](dsh-session:InNlc3Npb24tZmFy)'
      && sections.join(',') === 'Files & folders,Subagents,Sessions'
      && mentions.some(value => value.includes('InNlc3Npb24tYXJjaA')) === false
      && mentions.some(value => value.includes('InNlc3Npb24tY29sZA')) === false,
      `rows=${mentions.join(',')} sections=${sections.join(',')}`)
    // Rows: basename + parent folder for files, a drillable folder, and a
    // session trailing age (or "location · age" for another workspace).
    const folderDrill = findAll(rows[1], node => node.props?.['data-pm-mention-drill'] !== undefined)[0]
    check('K53b', textOf(rows[0]).includes('main.js') && textOf(rows[0]).includes('src')
      && textOf(rows[1]).includes('docs/') && rows[1].props['data-pm-mention-row'] === 'folder'
      && folderDrill?.props['data-pm-mention-drill'] === '@docs/'
      && findAll(rows[0], node => node.type === 'svg').length === 1
      && textOf(rows[3]).includes('Other run') && textOf(rows[3]).includes('5min')
      && textOf(rows[4]).includes('/tmp/other') && textOf(rows[4]).includes('2h'),
      `file=${textOf(rows[0])} folder=${textOf(rows[1])} session=${textOf(rows[3])} far=${textOf(rows[4])}`)
    // ArrowDown to the folder row, Tab drills it: the literal path stays in the
    // draft and the menu re-scopes with the native breadcrumb header.
    input().props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, nativeEvent: {}, keyCode: 40 })
    await flush()
    input().props.onKeyDown({ key: 'Tab', shiftKey: false, preventDefault() {}, nativeEvent: {}, keyCode: 9 })
    await flush()
    const drilled = menuOf()
    const crumbs = findAll(drilled, node => node.props?.['data-pm-mention-crumb'] !== undefined)
    check('K53c', input().props.value === 'compare @docs/' && drilled !== undefined
      && crumbs.map(node => textOf(node)).join(',') === 'Workspace,docs'
      && crumbs[1].props['aria-current'] === 'location'
      && menuRows(drilled).some(node => node.props['data-pm-mention'] === '@docs/guide.md'),
      `draft=${JSON.stringify(input().props.value)} crumbs=${crumbs.map(node => textOf(node)).join(',')} rows=${menuRows(drilled).map(node => node.props['data-pm-mention']).join(',')}`)
    input().props.onKeyDown({ key: 'Escape', preventDefault() {}, nativeEvent: {}, keyCode: 27 })
    await flush()
    check('K53d', menuOf() === undefined, 'Escape closes the drilled listing')
    drainTimers()
    await flush()
  }

  // ── mention helpers: trigger detection, ranking, relative age, rows ──────
  {
    const {
      mentionToken, rankByName, relativeAge, commandRowOf, slashMenuRows,
      commandCatalogOf, claimedCommandHint,
    } = module.__test
    const now = Date.now()
    check('K54', mentionToken('hi /goal', 8)?.kind === 'slash' && mentionToken('hi /goal', 8).query === 'goal'
      && mentionToken('x,/goal', 7)?.start === 2
      && mentionToken('https://x/y', 11) === null
      && mentionToken('see @', 5)?.kind === 'reference'
      && mentionToken('say @"my note', 13)?.quoted === true
      && mentionToken('say @"my note', 13).query === 'my note'
      && mentionToken('mail a@b.c', 10) === null,
      'trigger detection mirrors the Host core')
    check('K54b', rankByName([
      { name: 'export', label: 'Export' },
      { name: 'goal', label: 'Goal' },
      { name: 'feedback', label: 'Feedback' },
    ], 'go').map(row => row.name).join(',') === 'goal'
      && rankByName([
        { name: 'export', label: 'Export' },
        { name: 'goal', label: 'Goal' },
      ], 'xp').map(row => row.name)[0] === 'export'
      && relativeAge(now - 5 * 60000, now) === '5min'
      && relativeAge(now - 3 * 3600000, now) === '3h'
      && relativeAge(now - 10 * 1000, now) === 'now',
      'the shared ranking and the localized age buckets')
    const goalRow = commandRowOf({ name: 'goal', definitionId: '@deepseek-ai/dsh-command-goal', input: { hint: '[x]' } })
    const compactRow = commandRowOf({ name: 'compact', definitionId: '@deepseek-ai/dsh-command-compact' })
    const minimal = [
      { name: 'goal', definitionId: '@deepseek-ai/dsh-command-goal', input: { hint: '[x]' } },
      { name: 'plan', definitionId: '@deepseek-ai/dsh-plan-mode', input: { hint: '[off]' } },
      { name: 'compact', definitionId: '@deepseek-ai/dsh-command-compact' },
    ]
    const leading = slashMenuRows(minimal, '', 'leading').map(row => row.name)
    const inline = slashMenuRows(minimal, '', 'inline').map(row => row.name)
    check('K54c', goalRow.label === 'Goal' && goalRow.token === 'goal' && goalRow.mention === '/goal'
      && goalRow.claim === true && goalRow.inputHint === '[x]' && goalRow.icon === 'goal'
      && goalRow.alias === undefined
      && compactRow.claim === false
      && leading.join(',') === 'goal,plan,compact' && inline.join(',') === 'compact',
      `leading=${leading} inline=${inline}`)
    const catalog = commandCatalogOf(minimal)
    check('K54d', catalog.tokens.has('goal') && catalog.tokens.has('compact')
      && claimedCommandHint('/goal', catalog) === undefined
      && claimedCommandHint('/goal ', catalog) === 'describe the objective for a long-running task'
      && claimedCommandHint('/goal ship', catalog) === undefined
      && claimedCommandHint('/compact ', catalog) === undefined,
      'claim hints appear only for a bare claim token')
  }

  // ── dictionaries: identical key sets, localized command faces ────────────
  {
    let captured
    const fakeWindow = { __ModuleLoader__: { load(definition) { captured = definition } } }
    new Function('window', source)(fakeWindow)
    const moduleZh = captured.factory(() => react)
    const zhLocale = makeLocaleFace('zh')
    moduleZh.__test.installLocale({ get(name) { return name === 'locale' ? zhLocale : undefined } })
    const dictionaries = zhLocale.registrations[0].dictionaries
    check('K55', Object.keys(dictionaries.en).sort().join(',') === Object.keys(dictionaries.zh).sort().join(','),
      `en=${Object.keys(dictionaries.en).length} zh=${Object.keys(dictionaries.zh).length}`)
    const goalRow = moduleZh.__test.commandRowOf({
      name: 'goal', definitionId: '@deepseek-ai/dsh-command-goal', input: { hint: '[<objective>]' },
    })
    const exportRow = moduleZh.__test.commandRowOf({ name: 'export', definitionId: '@deepseek-ai/dsh-session-log-export' })
    check('K55b', goalRow.label === '目标' && goalRow.token === '目标' && goalRow.mention === '/目标'
      && goalRow.alias === 'goal' && goalRow.claim === true
      && exportRow.label === '下载日志' && exportRow.mention === '/导出',
      `goal=${goalRow.label}/${goalRow.mention} export=${exportRow.label}/${exportRow.mention}`)
    const catalog = moduleZh.__test.commandCatalogOf(commandDescriptors)
    check('K55c', catalog.tokens.has('目标')
      && moduleZh.__test.claimedCommandHint('/目标 ', catalog) === '输入目标，智能体将持续执行'
      && moduleZh.__test.mentionSegments('/目标 写文档', { commands: catalog.tokens, skills: new Set() })
        .filter(segment => segment.type === 'ref')[0].label === '/目标',
      'a claim chip spells the localized token while the executor still gets /goal')
    // Regression: the real locale service reports a SNAPSHOT OBJECT, not a
    // string; reading it as a string silently fell back to English.
    check('K55d', moduleZh.__test.translate('mention.section.add') === '添加'
      && moduleZh.__test.translate('mention.cmd.goal.label') === '目标'
      && moduleZh.__test.translate('mention.cmd.export.label') === '下载日志'
      && moduleZh.__test.translate('mention.drillKey') === 'Tab',
      'the bound Host translator resolves the active language per call')
    // A later language switch follows without re-registration or reload.
    zhLocale.setActive('en')
    check('K55e', moduleZh.__test.translate('mention.section.add') === 'Add'
      && moduleZh.__test.translate('mention.cmd.goal.label') === 'Goal',
      'a language switch is picked up on the next translate call')
    zhLocale.setActive('zh')

    // Stripped compositions without bind() still honour a snapshot object.
    const stripped = { register() {}, getSnapshot() { return { active: 'zh' } } }
    const moduleBare = captured.factory(() => react)
    moduleBare.__test.installLocale({ get(name) { return name === 'locale' ? stripped : undefined } })
    check('K55f', moduleBare.__test.translate('mention.section.add') === '添加'
      && moduleBare.__test.translate('mention.cmd.goal.label') === '目标',
      'a locale face without bind() still seeds the zh dictionary from the snapshot')
    // Both surfaces subscribe to the locale snapshot, so a language switch
    // re-renders them in place (the translator reads per call either way).
    check('K55g', (source.match(/\n\s+useLocaleRefresh\(ctx\)/g) ?? []).length === 2
      && /locale\.subscribe\(/.test(source) && /boundTranslate/.test(source) === false,
      'the dock and the global panel follow UI language switches without a bound-translator dependency')

    // Activation order: the locale plugin awaits the native language bridge
    // before it provides the service, so it may arrive after this plugin's
    // apply. The optional inject hook binds it as soon as it exists instead of
    // freezing the fallback language.
    const injections = []
    const moduleLate = captured.factory(() => react)
    const lateCtx = {
      get() { return undefined },
      slots: { inject(name, callback) { callback(); }, register() {} },
      effect() { return () => {} },
      on() {},
      inject(namespaces, callback) { injections.push({ namespaces, callback }) },
    }
    moduleLate.apply(lateCtx)
    const localeInject = injections.find(entry => entry.namespaces.includes('locale'))
    check('K55h', moduleLate.__test.translate('mention.section.add') === 'Add'
      && localeInject !== undefined,
      'apply falls back gracefully while the locale service is late')
    const lateLocale = makeLocaleFace('zh')
    localeInject.callback({ get(name) { return name === 'locale' ? lateLocale : undefined } })
    check('K55i', moduleLate.__test.translate('mention.section.add') === '添加'
      && moduleLate.__test.translate('mention.cmd.goal.label') === '目标',
      'the translator binds as soon as the late locale service arrives')

    // Regression: if the Host rejects our namespace registration (a duplicate
    // or an unsupported face), the surface must still paint its own copy
    // instead of raw i18n keys.
    const rejecting = makeLocaleFace('zh')
    rejecting.register = () => { throw new Error('locale namespace already registered') }
    const moduleRejected = captured.factory(() => react)
    moduleRejected.__test.installLocale({ get(name) { return name === 'locale' ? rejecting : undefined } })
    check('K55j', moduleRejected.__test.translate('mention.section.add') === '添加'
      && moduleRejected.__test.translate('mention.cmd.goal.label') === '目标'
      && moduleRejected.__test.translate('tools.mentionHint') === 'tools.mentionHint',
      'a rejected namespace registration still renders the local dictionary, never raw keys')
  }
  // ── dock: thinking depth (model reasoning effort) ────────────────────────
  {
    states.tools[0] = laneState()
    drainTimers()
    await flush()
    await focus('s-run')
    const effortSelect = () => findAll(renderTools(), node => node.props?.['data-pm-dock-effort'] !== undefined)[0]
    const effortOptions = findAll(effortSelect(), node => node.type === 'option').map(node => node.props.value)
    check('K48', effortSelect() !== undefined && effortSelect().props['data-pm-dock-effort'] === 'high'
      && effortSelect().props.value === 'high' && effortOptions.join(',') === 'low,medium,high'
      && effortSelect().props['aria-label'] === 'Thinking depth',
      `effort=${effortSelect()?.props['data-pm-dock-effort']} options=${effortOptions.join(',')}`)
    await effortSelect().props.onChange({ target: { value: 'low' } })
    await flush()
    check('K48b', bodyOf().args.uri === 'pm://dsh/session/s-run' && bodyOf().args.action === 'select_model'
      && bodyOf().args.args.provider === 'p' && bodyOf().args.args.model === 'm'
      && bodyOf().args.args.reasoningEffort === 'low', JSON.stringify(bodyOf().args))
    // A route without reasoning metadata shows no effort selector.
    const modelSelect = findAll(renderTools(), node => node.props?.['data-pm-dock-model'] !== undefined)[0]
    await modelSelect.props.onChange({ target: { value: 'q::n' } })
    await flush()
    check('K48c', bodyOf().args.args.provider === 'q' && bodyOf().args.args.reasoningEffort === undefined,
      JSON.stringify(bodyOf().args))
    await closeDock()
    drainTimers()
    await flush()
  }

  // ── motion layer ─────────────────────────────────────────────────────────
  const styles = findAll(badged, node => node.type === 'style')
  const css = styles.map(node => (node.children ?? []).join('')).join('\n')
  check('K32', styles.length === 1 && /\.pmv2-body\b/.test(css) && /@keyframes pmv2-enter/.test(css)
    && /prefers-reduced-motion: reduce/.test(css) && /\.pmv2-card\b/.test(css) && /\.pmv2-approval\b/.test(css)
  && /\.pmv2-tabs button/.test(css),
    `motion stylesheet chars=${css.length}`)
  check('K32b2', /@keyframes pmv2-dock-in/.test(css) && /translateY\(32px\)/.test(css)
    && /\.pmv2-dock\[data-pm-dock-state="open"\]/.test(css)
    && /@keyframes pmv2-dock-out/.test(css) && /\.pmv2-dock\[data-pm-dock-state="closed"\]/.test(css)
    && /\.pmv2-send-spinner/.test(css) && /@keyframes pmv2-spin/.test(css),
    'dock slide-in/slide-out (y + opacity) and send spinner are in the motion layer')
  check('K32b', !/#[0-9a-f]{3,6}\b/i.test(css) && /var\(--dsw-alias-state-warn-primary\)/.test(css)
    && /var\(--dsw-focus-ring-color/.test(css), 'motion CSS uses theme tokens only')
  const bodyContainer = findAll(GlobalPanel({}), node => node.props?.className === 'pmv2-body')[0]
  check('K32c', bodyContainer !== undefined && /animation/.test(String(bodyContainer.props.style?.animation ?? '')) === false
    && bodyContainer.props.style?.flex === 1 && bodyContainer.props.style?.minHeight === 0
    && /\.pmv2-body \{ animation: pmv2-fade/.test(css) && /@keyframes pmv2-fade/.test(css),
    'the body fills the panel and fades without a transform (fixed dock containment)')
  const motionCards = findAll(renderTools(), node => String(node.props?.className ?? '').split(' ').includes('pmv2-card'))
  const delays = motionCards.map(node => node.props?.style?.animationDelay)
  check('K33', motionCards.length === 3 && delays[0] === '0ms' && delays[1] === '0ms'
    && delays[2] === '24ms', `card stagger=${delays.join(',')}`)
  // Stage accent colours replace the old RUN-lane pulse: five columns, each
  // with its own theme token from STAGE_COLORS.
  const stageHeads = stageColumns(renderTools()).map(column => findAll(column,
    node => String(node.props?.style?.borderBottom ?? '').startsWith('2px solid'))[0]?.props.style.borderBottom)
  check('K33b', stageHeads.length === 5
    && stageHeads.join(',') === STAGES.map(stage => `2px solid ${STAGE_COLORS[stage]}`).join(',')
    && new Set(stageHeads).size === 5,
    `accents=${stageHeads.join('|')}`)
  const pulsed = findAll(renderTools(), node => String(node.props?.className ?? '').includes('pmv2-count'))
  check('K33c', pulsed.length === 5 && pulsed.every(node => node.type === 'span'
    && node.props?.['data-pm-stage-state-chip'] !== undefined),
    `animated stage counters=${pulsed.length}`)
  const dockStyle = findAll(GlobalPanel({}), node => node.type === 'style').length
  check('K33d', dockStyle >= 1 && !/querySelector|document\./.test(css), 'the stylesheet lives inside the component subtree')
  // FLIP: cards keep a measured box per session and fly between lanes with WAAPI.
  check('K34', /\.animate\(/.test(source) && /getBoundingClientRect/.test(source) && /useFlip/.test(source)
    && /translate\(\$\{dx\}px, \$\{dy\}px\)/.test(source), 'lane changes replay as a FLIP flight')
  check('K34b', /function motionAllowed\(\)/.test(source) && /prefers-reduced-motion: reduce/.test(source)
    && /pmv2-count/.test(source) && /pmv2-card-flash/.test(source),
    'reduced-motion gate, animated counters and the success flash are present')
  check('K34c', /live.has\(id\) === false/.test(source) && /setResolved/.test(source),
    'optimistically hidden decisions are forgotten once the bus stops listing them')

  // ── workspace board: level 1 of the panel, two-level drilldown ───────────
  {
    states.board = []
    const A = 'task-aaaa1111', B = 'task-bbbb2222', C = 'task-cccc3333'
    const D = 'task-dddd4444', E = 'task-eeee5555', LEG = 'legacy:legacy-root-1'
    const boardCalls = []
    const previousBoardFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body)
      boardCalls.push({ url, body })
      if (body.verb === 'create' && body.args?.kind === 'dsh/task_card') {
        return { ok: true, json: async () => ({ ok: true, value: { ok: true, code: 'OK', data: { uri: 'pm://dsh/task_card/task-new', taskId: 'task-new' } } }) }
      }
      return { ok: true, json: async () => ({ ok: true, value: { ok: true, code: 'OK', data: {} } }) }
    }
    const boardStatus = (patch = {}) => ({
      workspaceId: 'ws-1', title: 'Alpha workspace', path: '/tmp/ws-1', wipLimit: 3, wipCount: 1, autopilot: false,
      paused: false, emergencyStopped: false, budgetPaused: false,
      columns: {}, taskIdsByColumn: { backlog: [A], ready_queued: [B], running: [C], validating: [LEG], human_review: [D], archived: [E] },
      taskCount: 6, budget: { maxCost: 2, maxFreshTokens: 10000, costUsed: 0.5, freshTokensUsed: 1200, tokensUsed: 2000, exceeded: false, attention: false },
      workspaceBudget: { maxCost: 2, maxFreshTokens: 10000 },
      defaults: { template: 'coding', mode: 'orchestrate', role: null, requires: [], budget: {}, modelRoutes: [] },
      updatedAt: '2026-01-01T00:00:00.000Z',
      ...patch,
    })
    const card = (id, patch = {}) => ({
      uri: `pm://dsh/task_card/${id}`, kind: 'dsh/task_card', id,
      status: {
        taskId: id, workspaceId: 'ws-1', title: `Task ${id}`, goal: `Goal of ${id}`, column: 'backlog',
        createdBy: 'human', priority: 0, template: 'coding', mode: 'orchestrate',
        legacy: false, merged: false, archived: false, queued: false, queueReason: '',
        validation: null, worktree: null, pipelineBudget: null, validateContract: {}, upstream: [], downstream: [],
        ...patch,
      },
    })
    const cards = [
      card(A, { title: 'Build auth API', goal: 'POST /login returns a token', priority: 7, downstream: [{ edgeId: 'edge-1', taskId: C, title: 'Running lane', lockedBy: null }] }),
      card(B, { column: 'ready_queued', title: 'Build UI shell', queued: true, queueReason: 'wip' }),
      card(C, { column: 'running', title: 'Running lane', sessionId: 's-run', rootSessionId: 's-run', worktree: { mode: 'worktree', branch: 'pm/task-cccc3333', status: 'clean' }, upstream: [{ edgeId: 'edge-1', taskId: A, title: 'Build auth API' }], pipelineBudget: { costUsed: 1.236, freshTokensUsed: 1200, costIncomplete: false } }),
      card(D, { column: 'human_review', title: 'Review lane', sessionId: 's-val', rootSessionId: 's-val', validation: { verdict: 'pass' }, validateContract: { output: 'token endpoint', acceptance: 'POST /login 200' } }),
      card(E, { column: 'archived', title: 'Merged lane', sessionId: 's-done', rootSessionId: 's-done', merged: true, mergedAt: '2026-01-01T00:00:00.000Z', archived: true }),
      card(LEG, { column: 'validating', title: 'Legacy pipeline', legacy: true, sessionId: 'root-1', rootSessionId: 'root-1' }),
    ]
    const edges = [{ uri: 'pm://dsh/task_edge/edge-1', kind: 'dsh/task_edge', id: 'edge-1', status: { edgeId: 'edge-1', workspaceId: 'ws-1', fromTaskId: A, toTaskId: C, locked: false, lockedBy: null } }]
    // Model catalog fixture: the settings picker sources real routes from
    // `dsh/model`, mirroring the recording fetch used by non-board tests.
    const boardModels = [
      { uri: 'pm://dsh/model/p::m', kind: 'dsh/model', id: 'p::m', status: { provider: 'p', providerName: 'P', model: 'm', name: 'M', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } } },
      { uri: 'pm://dsh/model/q::n', kind: 'dsh/model', id: 'q::n', status: { provider: 'q', providerName: 'Q', model: 'n', name: 'N' } },
    ]
    const setBoard = (patch = {}, overrides = {}) => {
      states.board[0] = {
        value: {
          boards: [{ uri: 'pm://dsh/workspace_board/ws-1', kind: 'dsh/workspace_board', id: 'ws-1', status: boardStatus(patch) }],
          cards: overrides.cards ?? cards,
          edges: overrides.edges ?? edges,
          models: overrides.models ?? boardModels,
        },
        failed: false, error: '',
      }
    }
    const renderBoardNow = () => {
      const element = boardElementOf(renderPanel())
      if (element === undefined) return undefined
      current = states.board
      hooks.reset()
      return element.type(element.props)
    }
    const cardNode = (view, id) => findAll(view, node => node.props?.['data-pm-task-card'] === id)[0]
    const actionKeysOf = (view, id) => findAll(cardNode(view, id), node => node.props?.['data-pm-card-action'] !== undefined)
      .map(node => node.props['data-pm-card-action'])

    // The panel defaults to the board now; the pipeline is level 2 (drilldown
    // or the dock shortcut). The single-row board topbar replaces the old
    // global view bar.
    const firstPanel = renderPanel()
    const genericBack = findAll(renderTools(), node => node.props?.['data-pm-back-board'] !== undefined)[0]
    check('K290', firstPanel.props['data-pm-main'] === 'pipeline'
      && findAll(firstPanel, node => node.props?.['data-pm-viewbar'] !== undefined).length === 0
      && toolsElement(firstPanel) !== undefined && boardElementOf(firstPanel) === undefined
      && typeof firstPanel.props.onKeyDown === 'function'
      && genericBack !== undefined && /^← /.test(textOf(genericBack))
      && /board|看板/i.test(textOf(genericBack)),
      `main=${firstPanel.props['data-pm-main']} back=${textOf(genericBack)}`)
    // Ctrl+K opens the quick switcher; the board row returns to level 1.
    firstPanel.props.onKeyDown({ key: 'k', ctrlKey: true, preventDefault() {}, stopPropagation() {} })
    await flush()
    const palettePanel = renderPanel()
    const paletteBoardRow = findAll(palettePanel, node => node.props?.['data-pm-palette-item'] === 'view:board')[0]
    check('K290a', paletteBoardRow !== undefined, 'Ctrl+K opens the palette with a board view row')
    paletteBoardRow?.props.onClick()
    check('K290b', renderPanel().props['data-pm-main'] === 'board'
      && boardElementOf(renderPanel()) !== undefined && toolsElement(renderPanel()) === undefined,
      'switching to the board mounts BoardTab and unmounts ToolsTab')

    // Board view: five full-height lanes, ready queue grouped into backlog,
    // and the single-row topbar with formatted metrics.
    setBoard()
    const boardView = renderBoardNow()
    const colNodes = findAll(boardView, node => node.props?.['data-pm-board-column'] !== undefined)
    const backlogCol = colNodes.find(node => node.props['data-pm-board-column'] === 'backlog')
    check('K291', boardView.props['data-pm-board'] === 'ws-1'
      && colNodes.length === 5 && colNodes.map(node => node.props['data-pm-board-column']).join(',') === 'backlog,running,validating,human_review,archived'
      && colNodes.map(node => node.props['data-pm-board-count']).join(',') === '2,1,1,1,1'
      && findAll(boardView, node => node.props?.['data-pm-board-colcount'] !== undefined).map(node => node.props['data-pm-board-colcount']).join(',') === '2,1,1,1,1'
      && findAll(boardView, node => node.props?.['data-pm-task-card'] !== undefined).length === 6
      && findAll(boardView, node => node.props?.['data-pm-board-wip'] === '1/3').length === 1
      && findAll(backlogCol, node => node.props?.['data-pm-board-ready-group'] === '1').length === 1
      && findAll(backlogCol, node => node.props?.['data-pm-board-promote'] === '1').length === 1
      && cardNode(boardView, A) !== undefined && cardNode(boardView, B) !== undefined
      && /Concurrency 1\/3/.test(textOf(boardView)) && /\$0\.50 \/ \$2\.00/.test(textOf(boardView))
      && /1\.2K new/.test(textOf(boardView))
      && findAll(boardView, node => node.props?.['data-pm-board-budget-capsule'] === '1').length === 1,
      `columns=${colNodes.map(node => node.props['data-pm-board-count']).join(',')} text=${textOf(boardView).slice(0, 260)}`)

    // Cards reflect their state through actions and chips.
    check('K292', /Build auth API/.test(textOf(cardNode(boardView, A))) && /P7/.test(textOf(cardNode(boardView, A)))
      && cardNode(boardView, A).props['data-pm-task-created-by'] === 'human'
      && actionKeysOf(boardView, A).join(',') === 'start,archive,delete'
      && actionKeysOf(boardView, B).join(',') === 'start,archive,delete'
      && /Queued · WIP limit/.test(textOf(cardNode(boardView, B)))
      && actionKeysOf(boardView, C).join(',') === 'archive,terminate'
      && findAll(cardNode(boardView, C), node => node.props?.['data-pm-task-branch'] === 'pm/task-cccc3333').length === 1
      && actionKeysOf(boardView, D).join(',') === 'accept_and_merge,archive,terminate'
      && /Validation passed/.test(textOf(cardNode(boardView, D)))
      && actionKeysOf(boardView, E).join(',') === '' && /Merged/.test(textOf(cardNode(boardView, E)))
      && actionKeysOf(boardView, LEG).join(',') === 'archive,terminate'
      && /Legacy/.test(textOf(cardNode(boardView, LEG)))
      && cardNode(boardView, LEG).props['aria-label'] !== undefined,
      `A=${actionKeysOf(boardView, A)} C=${actionKeysOf(boardView, C)} D=${actionKeysOf(boardView, D)} LEG=${actionKeysOf(boardView, LEG)}`)

    // Draft cards open the right-side edit drawer; Escape closes it.
    cardNode(boardView, A).props.onClick({ stopPropagation() {} })
    const detailView = renderBoardNow()
    const draftDrawer = findAll(detailView, node => node.props?.['data-pm-draft-drawer'] === A)[0]
    check('K293', draftDrawer !== undefined
      && findAll(draftDrawer, node => node.props?.['data-pm-draft-input'] === 'goal')[0]?.props.value === 'POST /login returns a token'
      && findAll(draftDrawer, node => node.props?.['data-pm-draft-input'] === 'title')[0]?.props.value === 'Build auth API'
      && findAll(draftDrawer, node => node.props?.['data-pm-draft-dep'] !== undefined).length === 3
      && findAll(draftDrawer, node => node.props?.['data-pm-draft-save'] !== undefined).length === 1,
      `draft=${findAll(draftDrawer, node => node.props?.['data-pm-draft-input'] !== undefined).map(node => `${node.props['data-pm-draft-input']}=${node.props.value}`).join('|')} deps=${findAll(draftDrawer, node => node.props?.['data-pm-draft-dep'] !== undefined).length}`)
    detailView.props.onKeyDown({ key: 'Escape', target: { tagName: 'DIV' }, preventDefault() {}, stopPropagation() {} })
    check('K293b', findAll(renderBoardNow(), node => node.props?.['data-pm-draft-drawer'] !== undefined).length === 0,
      'Escape closes the draft drawer')

    // Start and Accept & merge invoke the task actions on the selected card.
    boardCalls.length = 0
    findAll(cardNode(renderBoardNow(), A), node => node.props?.['data-pm-card-action'] === 'start')[0].props.onClick({ stopPropagation() {} })
    await flush()
    const startCall = boardCalls.at(-1)?.body
    const startedView = renderBoardNow()
    check('K294', boardCalls.length === 1 && startCall.verb === 'invoke'
      && startCall.args.uri === `pm://dsh/task_card/${A}` && startCall.args.action === 'start'
      && JSON.stringify(startCall.args.args) === '{}'
      && findAll(startedView, node => node.props?.['data-pm-board-note'] === 'ok').length === 1
      && /Task started\./.test(textOf(startedView)),
      `call=${JSON.stringify(startCall?.args)} note=${textOf(startedView).slice(0, 120)}`)
    boardCalls.length = 0
    findAll(cardNode(renderBoardNow(), D), node => node.props?.['data-pm-card-action'] === 'accept_and_merge')[0].props.onClick({ stopPropagation() {} })
    await flush()
    check('K294b', boardCalls.length === 1 && boardCalls[0].body.args.uri === `pm://dsh/task_card/${D}`
      && boardCalls[0].body.args.action === 'accept_and_merge' && /Task accepted and merged\./.test(textOf(renderBoardNow())),
      `action=${boardCalls[0]?.body.args.action}`)

    // Settings: prefilled from the board, saved through configure.
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-settings'] !== undefined)[0].props.onClick()
    let settingsView = renderBoardNow()
    const settingsInput = key => findAll(settingsView, node => node.props?.['data-pm-board-input'] === key)[0]
    const prefill = [settingsInput('wipLimit')?.props.value, settingsInput('maxCost')?.props.value, settingsInput('maxFreshTokens')?.props.value, settingsInput('autopilot')?.props.checked]
    check('K295', prefill.join('|') === '3|2|10000|false'
      && findAll(settingsView, node => node.props?.['data-pm-board-settings-form'] !== undefined).length === 1,
      `settings=${prefill.join('|')}`)
    settingsInput('wipLimit').props.onChange({ target: { value: '5' } })
    settingsInput('maxCost').props.onChange({ target: { value: '4' } })
    settingsInput('autopilot').props.onChange({ target: { checked: true } })
    settingsView = renderBoardNow()
    findAll(settingsView, node => node.props?.['data-pm-board-save'] !== undefined)[0].props.onClick()
    await flush()
    const configCall = boardCalls.at(-1)?.body
    const settingsAfter = renderBoardNow()
    check('K295b', boardCalls.length === 1 && configCall.verb === 'invoke'
      && configCall.args.uri === 'pm://dsh/workspace_board/ws-1' && configCall.args.action === 'configure'
      && configCall.args.args.wipLimit === 5 && configCall.args.args.autopilot === true
      && configCall.args.args.workspaceBudget.maxCost === 4 && configCall.args.args.workspaceBudget.maxFreshTokens === 10000
      && /Board settings saved\./.test(textOf(settingsAfter))
      && findAll(settingsAfter, node => node.props?.['data-pm-board-settings-form'] !== undefined).length === 0,
      `configure=${JSON.stringify(configCall?.args)}`)

    // New task: inheritance (no template/mode keys), priority and a dependency edge.
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-new'] !== undefined)[0].props.onClick()
    let formView = renderBoardNow()
    const formInput = key => findAll(formView, node => node.props?.['data-pm-board-input'] === key)[0]
    check('K296', findAll(formView, node => node.props?.['data-pm-board-form'] !== undefined).length === 1
      && formInput('title') !== undefined && formInput('goal') !== undefined
      && formInput('priority')?.props.value === '5' && formInput('template')?.props.value === ''
      && formInput('mode')?.props.value === ''
      && findAll(formView, node => node.props?.['data-pm-board-dep'] !== undefined).map(node => node.props['data-pm-board-dep']).join(',') === [A, B, C, D].join(','),
      `deps=${findAll(formView, node => node.props?.['data-pm-board-dep'] !== undefined).map(node => node.props['data-pm-board-dep']).join(',')}`)
    formInput('title').props.onChange({ target: { value: 'Harden login' } })
    formInput('goal').props.onChange({ target: { value: 'Rate limit POST /login' } })
    formInput('priority').props.onChange({ target: { value: '9' } })
    formView = renderBoardNow()
    findAll(formView, node => node.props?.['data-pm-board-dep'] === A)[0].props.onChange({ target: { checked: true } })
    formView = renderBoardNow()
    check('K296b', findAll(formView, node => node.props?.['data-pm-board-dep'] === A)[0].props.checked === true,
      'dependency checkbox toggles on')
    boardCalls.length = 0
    findAll(formView, node => node.props?.['data-pm-board-create'] !== undefined)[0].props.onClick()
    await flush()
    const createCall = boardCalls[0]?.body
    const edgeCreateCall = boardCalls[1]?.body
    const createdView = renderBoardNow()
    check('K296c', boardCalls.length === 2 && createCall.verb === 'create' && createCall.args.kind === 'dsh/task_card'
      && createCall.args.spec.workspaceId === 'ws-1' && createCall.args.spec.title === 'Harden login'
      && createCall.args.spec.goal === 'Rate limit POST /login' && createCall.args.spec.priority === 9
      && createCall.args.spec.template === undefined && createCall.args.spec.mode === undefined
      && edgeCreateCall.verb === 'create' && edgeCreateCall.args.kind === 'dsh/task_edge'
      && edgeCreateCall.args.spec.workspaceId === 'ws-1' && edgeCreateCall.args.spec.fromTaskId === A
      && edgeCreateCall.args.spec.toTaskId === 'task-new'
      && edgeCreateCall.args.spec.handoffContract.deliverables.length === 0
      && edgeCreateCall.args.spec.handoffContract.verifyCriteria.length === 0
      && /Task created\./.test(textOf(createdView))
      && findAll(createdView, node => node.props?.['data-pm-board-form'] !== undefined).length === 0,
      `calls=${boardCalls.map(call => `${call.body.verb}:${call.body.args?.kind ?? call.body.args?.action}`).join(',')}`)

    // Empty create form is rejected client-side without calling the channel.
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-new'] !== undefined)[0].props.onClick()
    const emptyForm = renderBoardNow()
    findAll(emptyForm, node => node.props?.['data-pm-board-create'] !== undefined)[0].props.onClick()
    await flush()
    const emptyNote = findAll(renderBoardNow(), node => node.props?.['data-pm-board-note'] === 'error')[0]
    check('K297', boardCalls.length === 0 && emptyNote !== undefined
      && /Action failed: Title and goal are required\./.test(textOf(emptyNote)),
      `note=${textOf(emptyNote)}`)
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-new'] !== undefined)[0].props.onClick()

    // Board actions: pause, resume, and a two-step emergency stop.
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-pause'] !== undefined)[0].props.onClick()
    await flush()
    check('K298', boardCalls.length === 1 && boardCalls[0].body.args.uri === 'pm://dsh/workspace_board/ws-1'
      && boardCalls[0].body.args.action === 'pause_all'
      && boardCalls[0].body.args.args.reason === 'paused from workspace board'
      && /All tasks paused\./.test(textOf(renderBoardNow())),
      `pause=${JSON.stringify(boardCalls[0]?.body.args)}`)
    boardCalls.length = 0
    setBoard({ paused: true, pauseReason: 'paused from workspace board' })
    const pausedActionView = renderBoardNow()
    check('K298a', findAll(pausedActionView, node => node.props?.['data-pm-board-pause'] !== undefined).length === 0
      && findAll(pausedActionView, node => node.props?.['data-pm-board-resume'] !== undefined).length === 1,
      'the pause/resume control is a single state toggle')
    findAll(pausedActionView, node => node.props?.['data-pm-board-resume'] !== undefined)[0].props.onClick()
    await flush()
    setBoard()
    check('K298b', boardCalls.length === 1 && boardCalls[0].body.args.action === 'resume_all'
      && /Tasks resumed\./.test(textOf(renderBoardNow())),
      `resume=${JSON.stringify(boardCalls[0]?.body.args)}`)
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-stop'] !== undefined)[0].props.onClick()
    await flush()
    const armed = renderBoardNow()
    const armedStop = findAll(armed, node => node.props?.['data-pm-board-stop'] !== undefined)[0]
    const armedCalls = boardCalls.length
    armedStop.props.onClick()
    await flush()
    check('K298c', armedCalls === 0 && armedStop.props['data-pm-board-stop'] === 'confirm'
      && /Confirm stop/.test(textOf(armedStop))
      && boardCalls.length === 1 && boardCalls[0].body.args.action === 'emergency_stop_all'
      && boardCalls[0].body.args.args.reason === 'emergency stop from workspace board'
      && /Emergency stop engaged\./.test(textOf(renderBoardNow())),
      `stop=${JSON.stringify(boardCalls[0]?.body.args)}`)

    // Paused, emergency and budget banners come from the board status.
    setBoard({ paused: true, pauseReason: 'operator hold' })
    const pausedView = renderBoardNow()
    const pausedBanner = findAll(pausedView, node => node.props?.['data-pm-board-paused'] !== undefined)[0]
    check('K299', pausedBanner !== undefined && pausedBanner.props['data-pm-board-paused'] === 'true'
      && /Board is paused: operator hold/.test(textOf(pausedBanner)), `paused=${textOf(pausedBanner)}`)
    setBoard({ paused: true, emergencyStopped: true, pauseReason: 'emergency stop from workspace board' })
    const emergencyView = renderBoardNow()
    const emergencyBanner = findAll(emergencyView, node => node.props?.['data-pm-board-paused'] !== undefined)[0]
    check('K299b', emergencyBanner !== undefined && emergencyBanner.props['data-pm-board-paused'] === 'emergency'
      && /Emergency stop is active: emergency stop from workspace board/.test(textOf(emergencyBanner)),
      `emergency=${textOf(emergencyBanner)}`)
    setBoard({ budget: { maxCost: 2, maxFreshTokens: 10000, costUsed: 2, freshTokensUsed: 1200, tokensUsed: 2000, exceeded: true, attention: true } })
    const budgetView = renderBoardNow()
    check('K299c', findAll(budgetView, node => node.props?.['data-pm-board-budget-exceeded'] === '1').length === 1
      && /Workspace budget is exhausted — raise it or reset usage before starting more tasks\./.test(textOf(budgetView)),
      'exhausted budget shows the banner')
    setBoard()

    // Dependency strip: edge label plus lock, unlock and delete actions.
    const edgeView = renderBoardNow()
    const edgeNodeOf = view => findAll(view, node => node.props?.['data-pm-edge'] === 'edge-1')[0]
    check('K300', edgeNodeOf(edgeView) !== undefined
      && /Build auth API → Running lane/.test(textOf(edgeNodeOf(edgeView)))
      && edgeNodeOf(edgeView).props['data-pm-edge-locked'] === 'false'
      && findAll(edgeNodeOf(edgeView), node => node.props?.['data-pm-edge-action'] === 'lock').length === 1,
      `edge=${textOf(edgeNodeOf(edgeView))}`)
    boardCalls.length = 0
    findAll(edgeNodeOf(edgeView), node => node.props?.['data-pm-edge-action'] === 'lock')[0].props.onClick()
    await flush()
    check('K300b', boardCalls.length === 1 && boardCalls[0].body.args.uri === 'pm://dsh/task_edge/edge-1'
      && boardCalls[0].body.args.action === 'lock',
      `lock=${JSON.stringify(boardCalls[0]?.body.args)}`)
    setBoard({}, { edges: [{ ...edges[0], status: { ...edges[0].status, locked: true, lockedBy: 'human' } }] })
    const lockedView = renderBoardNow()
    check('K300c', edgeNodeOf(lockedView).props['data-pm-edge-locked'] === 'true'
      && findAll(edgeNodeOf(lockedView), node => node.props?.['data-pm-edge-locked-by'] !== undefined)[0]?.children?.[0] === '· human'
      && /· human/.test(textOf(edgeNodeOf(lockedView)))
      && findAll(edgeNodeOf(lockedView), node => node.props?.['data-pm-edge-action'] === 'unlock').length === 1,
      `locked=${textOf(edgeNodeOf(lockedView))}`)
    boardCalls.length = 0
    findAll(edgeNodeOf(lockedView), node => node.props?.['data-pm-edge-action'] === 'unlock')[0].props.onClick()
    await flush()
    check('K300d', boardCalls.length === 1 && boardCalls[0].body.args.action === 'unlock',
      `unlock=${JSON.stringify(boardCalls[0]?.body.args)}`)
    boardCalls.length = 0
    findAll(edgeNodeOf(renderBoardNow()), node => node.props?.['aria-label'] === 'Delete edge-1')[0].props.onClick()
    const armedDeleteView = renderBoardNow()
    const armedDelete = findAll(edgeNodeOf(armedDeleteView), node => node.props?.['aria-label'] === 'Delete edge-1')[0]
    const armedFirst = boardCalls.length === 0 && armedDelete?.props?.['data-pm-edge-delete'] === 'confirm'
      && /Confirm delete\?/.test(textOf(armedDelete))
    armedDelete.props.onClick()
    await flush()
    check('K300e', armedFirst && boardCalls.length === 1 && boardCalls[0].body.verb === 'delete'
      && boardCalls[0].body.args.uri === 'pm://dsh/task_edge/edge-1',
      `armed=${armedFirst} delete=${JSON.stringify(boardCalls[0]?.body.args)}`)
    setBoard()

    // Loading, offline and empty-workspace states.
    module.__test.resetBoardCache()
    states.board[0] = { value: null, failed: true, error: 'channel 401' }
    const offlineView = renderBoardNow()
    const offlineNode = findAll(offlineView, node => node.props?.role === 'alert')[0]
    check('K301', offlineView.props['data-pm-board'] === 'none' && offlineNode !== undefined
      && /Workspace board is unavailable: channel 401/.test(textOf(offlineNode)),
      `offline=${textOf(offlineNode)}`)
    states.board[0] = { value: null, failed: false, error: '' }
    check('K301b', /Loading workspace board…/.test(textOf(renderBoardNow())),
      'null value without failure renders the loading note')
    states.board[0] = { value: { boards: [], cards: [], edges: [] }, failed: false, error: '' }
    check('K301c', /No workspaces are registered yet\./.test(textOf(renderBoardNow())),
      'no boards renders the empty note')
    setBoard()

    // Board CSS lives in the same single style node and uses tokens only.
    const styleNodes = findAll(renderPanel(), node => node.type === 'style')
    const boardCss = styleNodes.map(node => (node.children ?? []).join('')).join('\n')
    check('K302', styleNodes.length === 1 && /\.pmv2-board\b/.test(boardCss) && /\.pmv2-board-col\b/.test(boardCss)
      && /\.pmv2-board-card\b/.test(boardCss) && /@media \(max-width: 720px\)/.test(boardCss)
      && !/#[0-9a-f]{3,6}\b/i.test(boardCss),
      `board css chars=${boardCss.length}`)

    // Clicking a started card drills into its five-lane pipeline, pinned,
    // with a breadcrumb back to the workspace board.
    const drilled = renderBoardNow()
    cardNode(drilled, C).props.onClick({ stopPropagation() {} })
    const level2 = renderPanel()
    const pinnedTools = toolsElement(level2)
    const toolsTree = renderTools()
    const backButton = findAll(toolsTree, node => node.props?.['data-pm-back-board'] !== undefined)[0]
    const backWs = findAll(toolsTree, node => node.props?.['data-pm-back-workspace'] !== undefined)[0]
    const backTask = findAll(toolsTree, node => node.props?.['data-pm-back-task'] !== undefined)[0]
    const backBranch = findAll(toolsTree, node => node.props?.['data-pm-back-branch'] !== undefined)[0]
    check('K303', level2.props['data-pm-main'] === 'pipeline' && pinnedTools !== undefined
      && pinnedTools.props.initialRoot === 's-run' && pinnedTools.props.initialWorkspace === 'ws-1'
      && backButton !== undefined && /Alpha workspace/.test(textOf(backWs))
      && /Running lane/.test(textOf(backTask)) && backBranch?.props['data-pm-back-branch'] === 'pm/task-cccc3333'
      && /task-cccc33/.test(textOf(backBranch)) && boardElementOf(level2) === undefined,
      `root=${pinnedTools?.props.initialRoot} back=${textOf(backButton)}`)
    backButton.props.onClick()
    const cleared = renderPanel()
    check('K303b', cleared.props['data-pm-main'] === 'board'
      && findAll(cleared, node => node.props?.['data-pm-back-board'] !== undefined).length === 0
      && toolsElement(cleared) === undefined && boardElementOf(cleared) !== undefined,
      'the breadcrumb returns to the workspace board')

    // An unstarted card has no pipeline to drill into: click opens the draft
    // drawer (goal, template, dependencies and contracts editable).
    cardNode(renderBoardNow(), A).props.onClick({ stopPropagation() {} })
    const stillBoard = renderPanel()
    const draftNode = findAll(renderBoardNow(), node => node.props?.['data-pm-draft-drawer'] === A)[0]
    check('K304', stillBoard.props['data-pm-main'] === 'board' && draftNode !== undefined
      && findAll(draftNode, node => node.props?.['data-pm-draft-input'] === 'goal')[0]?.props.value === 'POST /login returns a token'
      && findAll(draftNode, node => node.props?.['data-pm-draft-start'] !== undefined).length === 1,
      `main=${stillBoard.props['data-pm-main']} draft=${draftNode === undefined ? 'none' : textOf(draftNode).slice(0, 140)}`)
    renderBoardNow().props.onKeyDown({ key: 'Escape', target: { tagName: 'DIV' }, preventDefault() {}, stopPropagation() {} })

    // Secondary drawers overlay the board; closing one does not change the
    // main view.
    panelStore.set('overview')
    const drawerView = renderPanel()
    check('K305', drawerView.props['data-pm-main'] === 'board'
      && findAll(drawerView, node => node.props?.['data-pm-drawer'] !== undefined).length === 1,
      'drawer overlays the board main view')
    panelStore.set('pipeline')
    const closedDrawer = renderPanel()
    check('K305b', closedDrawer.props['data-pm-main'] === 'board'
      && findAll(closedDrawer, node => node.props?.['data-pm-drawer'] !== undefined).length === 0
      && panelStore.get() === 'pipeline', 'closing the drawer keeps the board main view')

    // Phase-2 dual view: the board offers [Lanes | Gantt] plus the orchestrator drawer entry.
    const laneSwitch = renderBoardNow()
    const laneButton = findAll(laneSwitch, node => node.props?.['data-pm-board-view'] === 'lanes')[0]
    const ganttButton = findAll(laneSwitch, node => node.props?.['data-pm-board-view'] === 'gantt')[0]
    const orchButton = findAll(laneSwitch, node => node.props?.['data-pm-orchestrator-open'] !== undefined)[0]
    check('K306', laneButton !== undefined && laneButton.props['aria-pressed'] === 'true'
      && ganttButton !== undefined && ganttButton.props['aria-pressed'] === 'false'
      && orchButton !== undefined && orchButton.props['aria-pressed'] === 'false'
      && findAll(laneSwitch, node => node.props?.['data-pm-board-viewbar'] !== undefined).length === 1
      && findAll(laneSwitch, node => node.props?.['data-pm-board-gantt'] !== undefined).length === 0,
      `lanes=${laneButton?.props['aria-pressed']} gantt=${ganttButton?.props['aria-pressed']}`)

    // Gantt view: started cards get 5-segment bars; backlog cards get dashed planned slots.
    const ganttCards = cards.map(entry => {
      const status = entry.status
      if (status.taskId === C) return { ...entry, status: { ...status, startedAt: '2026-01-01T00:00:00.000Z', role: 'coding', modelRoutes: [{ provider: 'open', model: 'v4' }] } }
      if (status.taskId === E) return { ...entry, status: { ...status, startedAt: '2026-01-01T00:00:00.000Z', archivedAt: '2026-01-01T00:05:00.000Z' } }
      return entry
    })
    setBoard({}, { cards: ganttCards })
    const beforeSwitch = renderBoardNow()
    findAll(beforeSwitch, node => node.props?.['data-pm-board-view'] === 'gantt')[0].props.onClick()
    const ganttView = renderBoardNow()
    const ganttRoot = findAll(ganttView, node => node.props?.['data-pm-gantt'] === 'true')[0]
    const ganttRows = findAll(ganttView, node => node.props?.['data-pm-gantt-row'] !== undefined)
    const rowOf = (view, id) => findAll(view, node => node.props?.['data-pm-gantt-row'] === id)[0]
    const ganttRowC = rowOf(ganttView, C)
    const ganttRowA = rowOf(ganttView, A)
    check('K307', ganttRoot !== undefined && /pmv2-gantt--compact/.test(String(ganttRoot.props.className))
      && findAll(ganttView, node => node.props?.['data-pm-board-column'] !== undefined).length === 0
      && findAll(ganttView, node => node.props?.['data-pm-board-view'] === 'gantt')[0].props['aria-pressed'] === 'true'
      && ganttRows.length === 6 && ganttRows[0].props['data-pm-gantt-row'] === A
      && ganttRowC.props['data-pm-gantt-started'] === 'true' && ganttRowA.props['data-pm-gantt-started'] === 'false'
      && findAll(ganttRowC, node => node.props?.['data-pm-gantt-bar'] === C).length === 1
      && findAll(ganttRowC, node => node.props?.['data-pm-gantt-seg'] !== undefined).map(node => node.props['data-pm-gantt-seg']).join(',') === 'orchestrate,execute,validate,human,archived'
      && findAll(ganttRowA, node => node.props?.['data-pm-gantt-slot'] === A).length === 1
      && findAll(ganttView, node => node.props?.['data-pm-gantt-now'] === '1').length === 1
      && findAll(ganttView, node => node.props?.['data-pm-gantt-timeline'] === '1').length === 1
      && findAll(ganttView, node => node.props?.['data-pm-gantt-tail'] === C).length === 1
      && /open\/v4/.test(textOf(ganttRowC)) && /task-cccc33/.test(textOf(ganttRowC)),
      `rows=${ganttRows.map(node => node.props['data-pm-gantt-row']).join(',')} segs=${findAll(ganttRowC, node => node.props?.['data-pm-gantt-seg'] !== undefined).map(node => node.props['data-pm-gantt-seg']).join(',')}`)

    // Zoom compact/fine, now locate and row height/label width change.
    findAll(ganttView, node => node.props?.['data-pm-gantt-zoom'] === 'fine')[0].props.onClick()
    const fineView = renderBoardNow()
    const fineRoot = findAll(fineView, node => node.props?.['data-pm-gantt'] === 'true')[0]
    const fineRowA = rowOf(fineView, A)
    findAll(fineView, node => node.props?.['data-pm-gantt-locate'] !== undefined)[0].props.onClick()
    check('K307b', fineRoot !== undefined && /pmv2-gantt--fine/.test(String(fineRoot.props.className))
      && fineRoot.props['data-pm-gantt-zoom-level'] === 'fine'
      && findAll(fineView, node => node.props?.['data-pm-gantt-zoom'] === 'fine')[0].props['aria-pressed'] === 'true'
      && fineRowA.props.style?.height === 54
      && findAll(fineRowA, node => node.props?.['data-pm-gantt-label'] !== undefined).length === 1,
      `height=${fineRowA?.props.style?.height}`)

    // Critical-path toggle highlights the Longest-Path rows and edges.
    findAll(fineView, node => node.props?.['data-pm-gantt-critical-toggle'] !== undefined)[0].props.onClick()
    const criticalView = renderBoardNow()
    const criticalEdge = findAll(criticalView, node => node.props?.['data-pm-gantt-edge'] === 'edge-1')[0]
    check('K307c', rowOf(criticalView, A).props['data-pm-gantt-critical'] === 'true'
      && rowOf(criticalView, C).props['data-pm-gantt-critical'] === 'true'
      && rowOf(criticalView, B).props['data-pm-gantt-critical'] !== 'true'
      && criticalEdge !== undefined && criticalEdge.props['data-pm-gantt-edge-critical'] === 'true'
      && findAll(criticalView, node => node.props?.['data-pm-gantt-critical-toggle'] !== undefined)[0].props['aria-pressed'] === 'true'
      && /Build auth API → Running lane/.test(textOf(findAll(criticalEdge, node => node.type === 'title')[0])),
      `A=${rowOf(criticalView, A).props['data-pm-gantt-critical']} edge=${criticalEdge?.props['data-pm-gantt-edge-critical']}`)

    // Row click opens the draft drawer for an unstarted task; switching
    // lanes<->gantt retains zoom and highlight (no inline detail row anymore).
    rowOf(criticalView, A).props.onClick({ stopPropagation() {} })
    const draftFromGantt = renderBoardNow()
    check('K307d', findAll(draftFromGantt, node => node.props?.['data-pm-draft-drawer'] === A).length === 1
      && findAll(draftFromGantt, node => node.props?.['data-pm-draft-input'] === 'goal')[0]?.props.value === 'POST /login returns a token',
      'clicking the unstarted row opens its draft drawer')
    draftFromGantt.props.onKeyDown({ key: 'Escape', target: { tagName: 'DIV' }, preventDefault() {}, stopPropagation() {} })
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-view'] === 'lanes')[0].props.onClick()
    const lanesAgain = renderBoardNow()
    check('K307e', findAll(lanesAgain, node => node.props?.['data-pm-board-column'] !== undefined).length === 5
      && findAll(lanesAgain, node => node.props?.['data-pm-draft-drawer'] !== undefined).length === 0
      && findAll(lanesAgain, node => node.props?.['data-pm-board-view'] === 'lanes')[0].props['aria-pressed'] === 'true',
      'lanes view restores after the drawer closes with 5 lanes')
    findAll(lanesAgain, node => node.props?.['data-pm-board-view'] === 'gantt')[0].props.onClick()
    const ganttAgain = renderBoardNow()
    check('K307f', /pmv2-gantt--fine/.test(String(findAll(ganttAgain, node => node.props?.['data-pm-gantt'] === 'true')[0].props.className))
      && findAll(ganttAgain, node => node.props?.['data-pm-gantt-critical-toggle'] !== undefined)[0].props['aria-pressed'] === 'true',
      'gantt view restores with zoom and highlight retained')

    // Edge arrow click opens the shared handoff-contract drawer; edit + save.
    const arrow = findAll(ganttAgain, node => node.props?.['data-pm-gantt-edge'] === 'edge-1')[0]
    arrow.props.onClick({ stopPropagation() {} })
    const contractOpen = renderBoardNow()
    const contractDrawer = findAll(contractOpen, node => node.props?.['data-pm-contract-drawer'] !== undefined)[0]
    check('K308', contractDrawer !== undefined && /Build auth API → Running lane/.test(textOf(contractDrawer))
      && findAll(contractDrawer, node => node.props?.['data-pm-contract-locked'] === 'false').length === 1
      && findAll(contractDrawer, node => node.props?.['data-pm-contract-save'] !== undefined).length === 1,
      `drawer=${textOf(contractDrawer)?.slice(0, 70)}`)
    boardCalls.length = 0
    const contractInput = (view, name) => findAll(view, node => node.props?.['data-pm-contract-input'] === name)[0]
    contractInput(contractDrawer, 'deliverables').props.onChange({ target: { value: 'token endpoint\nrefresh token' } })
    contractInput(contractDrawer, 'interfaceSpec').props.onChange({ target: { value: ' POST /login ' } })
    contractInput(contractDrawer, 'verifyCriteria').props.onChange({ target: { value: '200 + token\nrefresh works' } })
    const filledContract = renderBoardNow()
    findAll(filledContract, node => node.props?.['data-pm-contract-save'] !== undefined)[0].props.onClick()
    await flush()
    const saveCall = boardCalls.find(call => call.body.verb === 'update')?.body
    check('K308b', saveCall !== undefined && saveCall.args.uri === 'pm://dsh/task_edge/edge-1'
      && JSON.stringify(saveCall.args.spec.handoffContract) === JSON.stringify({ deliverables: ['token endpoint', 'refresh token'], interfaceSpec: 'POST /login', verifyCriteria: ['200 + token', 'refresh works'] })
      && /Handoff contract saved\./.test(textOf(renderBoardNow())),
      `contract=${JSON.stringify(saveCall?.args.spec.handoffContract)}`)
    // Contract prefills from the canonical edge spec (backend edge matters keep handoffContract in spec).
    setBoard({}, { cards: ganttCards, edges: [{ ...edges[0], spec: { workspaceId: 'ws-1', fromTaskId: A, toTaskId: C, handoffContract: { deliverables: ['spec token endpoint'], interfaceSpec: 'POST /spec', verifyCriteria: ['spec 200'] } } }] })
    const specEdgeView = renderBoardNow()
    const specEdgeNode = findAll(specEdgeView, node => node.props?.['data-pm-gantt-edge'] === 'edge-1')[0]
    specEdgeNode.props.onClick({ stopPropagation() {} })
    const specContract = renderBoardNow()
    const specInput = name => findAll(specContract, node => node.props?.['data-pm-contract-input'] === name)[0]
    check('K308g', specInput('deliverables')?.props.value === 'spec token endpoint'
      && specInput('interfaceSpec')?.props.value === 'POST /spec'
      && specInput('verifyCriteria')?.props.value === 'spec 200'
      && /Deliverables \(one per line\): spec token endpoint/.test(textOf(findAll(specEdgeNode, node => node.type === 'title')[0])),
      `vals=${findAll(specContract, node => node.props?.['data-pm-contract-input'] !== undefined).map(node => node.props.value).join('|')}`)
    // Locked edges disable edits/save and offer Unlock.
    boardCalls.length = 0
    setBoard({}, { cards: ganttCards, edges: [{ ...edges[0], status: { ...edges[0].status, locked: true, lockedBy: 'human' } }] })
    const lockedEdgeView = renderBoardNow()
    const lockedLock = findAll(lockedEdgeView, node => node.props?.['data-pm-contract-lock'] !== undefined)[0]
    const lockedInputs = findAll(lockedEdgeView, node => node.props?.['data-pm-contract-input'] !== undefined)
    check('K308c', lockedLock !== undefined && lockedLock.props['data-pm-contract-lock'] === 'unlock'
      && lockedInputs.length === 3 && lockedInputs.every(node => node.props.disabled === true)
      && findAll(lockedEdgeView, node => node.props?.['data-pm-contract-save'] !== undefined)[0].props.disabled === true
      && /Locked by human/.test(textOf(findAll(lockedEdgeView, node => node.props?.['data-pm-contract-locked'] === 'true')[0])),
      `lock=${lockedLock?.props['data-pm-contract-lock']}`)
    lockedLock.props.onClick()
    await flush()
    const unlockedNote = renderBoardNow()
    check('K308d', boardCalls.some(call => call.body.verb === 'invoke' && call.body.args.uri === 'pm://dsh/task_edge/edge-1' && call.body.args.action === 'unlock')
      && /Saved\./.test(textOf(unlockedNote)),
      `calls=${JSON.stringify(boardCalls.map(call => call.body.args?.action ?? call.body.verb))} text=${textOf(unlockedNote).slice(0, 120)}`)
    setBoard({}, { cards: ganttCards, edges })
    const unlockedView = renderBoardNow()
    findAll(unlockedView, node => node.props?.['data-pm-contract-close'] !== undefined)[0].props.onClick()
    check('K308e', findAll(renderBoardNow(), node => node.props?.['data-pm-contract-drawer'] !== undefined).length === 0,
      'closing the contract drawer clears the selection')
    findAll(renderBoardNow(), node => node.props?.['data-pm-gantt-edge'] === 'edge-1')[0].props.onClick({ stopPropagation() {} })
    const deleteView = renderBoardNow()
    boardCalls.length = 0
    findAll(deleteView, node => node.props?.['data-pm-contract-delete'] !== undefined)[0].props.onClick()
    const contractArmedView = renderBoardNow()
    const contractArmed = findAll(contractArmedView, node => node.props?.['data-pm-contract-delete'] !== undefined)[0]
    const contractFirst = boardCalls.length === 0
      && contractArmed?.props?.['data-pm-contract-delete'] === 'confirm'
      && findAll(contractArmedView, node => node.props?.['data-pm-contract-drawer'] !== undefined).length === 1
    contractArmed.props.onClick()
    await flush()
    check('K308f', contractFirst
      && boardCalls.some(call => call.body.verb === 'delete' && call.body.args.uri === 'pm://dsh/task_edge/edge-1')
      && findAll(renderBoardNow(), node => node.props?.['data-pm-contract-drawer'] !== undefined).length === 0
      && /Dependency edge deleted\./.test(textOf(renderBoardNow())),
      `armed=${contractFirst} delete=${JSON.stringify(boardCalls.at(-1)?.body)}`)

    // Orchestrator drawer: bind request, validation and plan submit.
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-open'] !== undefined)[0].props.onClick()
    const orchUnbound = renderBoardNow()
    check('K309', findAll(orchUnbound, node => node.props?.['data-pm-orchestrator-drawer'] !== undefined).length === 1
      && findAll(orchUnbound, node => node.props?.['data-pm-orchestrator-status'] === 'unbound').length === 1
      && findAll(orchUnbound, node => node.props?.['data-pm-orchestrator-unbound'] !== undefined).length === 1
      && findAll(orchUnbound, node => node.props?.['data-pm-orchestrator-no-events'] !== undefined).length === 1
      && findAll(orchUnbound, node => node.props?.['data-pm-orchestrator-goal'] !== undefined).length === 1,
      `status=${findAll(orchUnbound, node => node.props?.['data-pm-orchestrator-status'] !== undefined)[0]?.props['data-pm-orchestrator-status']}`)
    findAll(orchUnbound, node => node.props?.['data-pm-orchestrator-submit'] !== undefined)[0].props.onClick()
    const emptyGoalView = renderBoardNow()
    check('K309b', boardCalls.length === 0
      && findAll(emptyGoalView, node => node.props?.['data-pm-board-note'] === 'error').length === 1,
      'empty goal is rejected client-side without a host call')
    findAll(emptyGoalView, node => node.props?.['data-pm-orchestrator-goal'] !== undefined)[0].props.onChange({ target: { value: 'Ship OAuth' } })
    const filledGoalView = renderBoardNow()
    findAll(filledGoalView, node => node.props?.['data-pm-orchestrator-submit'] !== undefined)[0].props.onClick()
    await flush()
    const planCall = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'request_plan')?.body
    check('K309c', planCall !== undefined && planCall.args.uri === 'pm://dsh/workspace_board/ws-1'
      && planCall.args.action === 'request_plan' && planCall.args.args.goal === 'Ship OAuth'
      && /Goal sent to the orchestrator\./.test(textOf(renderBoardNow()))
      && findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-goal'] !== undefined)[0].props.value === '',
      `call=${JSON.stringify(planCall?.args)}`)

    // Pending plan banner, risk list, approve/dismiss and advisory events render in the drawer.
    setBoard({
      plan: { planId: 'plan-1', status: 'pending', goal: 'Ship OAuth', taskIds: [A, B], edgeIds: ['edge-1'], taskCount: 2, edgeCount: 1, maxParallelism: 2, summary: { risks: ['Running lane lacks verify criteria'] } },
      metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'awaiting_approval', model: { provider: 'open', model: 'v4', source: 'default' }, overrideModel: null, lastGoal: 'Ship OAuth', lastRequestAt: '2026-01-01T00:00:00.000Z', lastError: null },
      orchestratorEvents: [{ eventId: 'evt-1', kind: 'merge_conflict', taskId: C, title: 'Running lane', message: 'merge of pm/task-cccc3333 conflicted', suggestion: 'split shared files', at: '2026-01-01T00:01:00.000Z', notifiedAt: '2026-01-01T00:01:01.000Z' }],
    }, { cards: ganttCards })
    const planView = renderBoardNow()
    const banner = findAll(planView, node => node.props?.['data-pm-board-plan'] === 'pending')[0]
    const eventNode = findAll(planView, node => node.props?.['data-pm-orchestrator-event'] === 'evt-1')[0]
    check('K310', banner !== undefined && /Orchestrator plan awaiting approval: 2 task cards · 1 dependencies/.test(textOf(banner))
      && /Tasks 2 · Dependencies 1 · Max parallelism 2/.test(textOf(banner))
      && /Risks: Running lane lacks verify criteria/.test(textOf(banner))
      && findAll(banner, node => node.props?.['data-pm-board-approve'] !== undefined).length === 1
      && findAll(banner, node => node.props?.['data-pm-board-dismiss'] !== undefined).length === 1
      && eventNode !== undefined && /merge_conflict/.test(textOf(eventNode)) && /split shared files/.test(textOf(eventNode))
      && findAll(planView, node => node.props?.['data-pm-orchestrator-status'] === 'awaiting_approval').length === 1
      && /open\/v4/.test(textOf(findAll(planView, node => node.props?.['data-pm-orchestrator-route'] !== undefined)[0])),
      `banner=${textOf(banner)}`)
    boardCalls.length = 0
    findAll(planView, node => node.props?.['data-pm-board-dismiss'] !== undefined)[0].props.onClick()
    await flush()
    const dismissCall = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'dismiss_plan')?.body
    boardCalls.length = 0
    const afterDismiss = renderBoardNow()
    findAll(afterDismiss, node => node.props?.['data-pm-board-approve'] !== undefined)[0].props.onClick()
    await flush()
    const approveCall = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'approve_plan')?.body
    check('K310b', dismissCall !== undefined && dismissCall.args.uri === 'pm://dsh/workspace_board/ws-1'
      && approveCall !== undefined && approveCall.args.uri === 'pm://dsh/workspace_board/ws-1'
      && /Plan approved and started\./.test(textOf(renderBoardNow())),
      `dismiss=${dismissCall?.args.action} approve=${approveCall?.args.action} text=${textOf(renderBoardNow()).slice(0, 120)}`)
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-close'] !== undefined)[0].props.onClick()
    check('K310c', findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-drawer'] !== undefined).length === 0,
      'orchestrator drawer closes')

    // Settings: orchestrator model override prefills and round-trips through configure.
    setBoard({
      plan: { planId: 'plan-1', status: 'approved', taskIds: [A, B], taskCount: 2, edgeCount: 1, summary: {} },
      metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'running', model: { provider: 'open', model: 'v4', reasoningEffort: 'high', source: 'override' }, overrideModel: { provider: 'open', model: 'v4', reasoningEffort: 'high' } },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-settings'] !== undefined)[0].props.onClick()
    const modelSettingsView = renderBoardNow()
    const modelInput = name => findAll(modelSettingsView, node => node.props?.['data-pm-board-input'] === name)[0]
    // The orchestrator route is a catalog picker now: the stored open/v4 route
    // stays selectable as a custom option even though the fake catalog lists p/m
    // and q/n, and the effort select keeps the stored 'high'.
    const routeOptions = findAll(modelInput('metaModel'), node => node.type === 'option')
      .map(node => node.props?.value)
    // A custom (uncatalogued) route keeps its free-form effort value; selecting
    // a catalog route switches the effort control to that model's list.
    const effortOptions = findAll(modelInput('metaReasoning'), node => node.type === 'option')
      .map(node => node.props?.value)
    check('K311', modelInput('metaModel').props.value === 'open::v4'
      && routeOptions.includes('p::m') && routeOptions.includes('q::n') && routeOptions.includes('open::v4')
      && modelInput('metaReasoning').props.value === 'high'
      && modelInput('metaReasoning').props.type === 'text'
      && effortOptions.length === 0, 
      `route=${modelInput('metaModel').props.value} options=${routeOptions.join(',')} effort=${modelInput('metaReasoning').props.value}`)
    modelInput('metaModel').props.onChange({ target: { value: 'p::m' } })
    const effortList = findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-effort-picker'] !== undefined)[0]
    const effortListOptions = findAll(effortList, node => node.type === 'option').map(node => node.props?.value)
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-effort-picker'] !== undefined)[0].props.onChange({ target: { value: '' } })
    await flush()
    check('K311d', effortList.props.type === undefined
      && effortListOptions.includes('low') && effortListOptions.includes('medium') && effortListOptions.includes('high'),
      `effort options=${effortListOptions.join(',')}`)
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-save'] !== undefined)[0].props.onClick()
    await flush()
    const configureCall = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'configure')?.body
    check('K311b', configureCall !== undefined && configureCall.args.uri === 'pm://dsh/workspace_board/ws-1'
      && JSON.stringify(configureCall.args.args.metaOrchestratorModel) === JSON.stringify({ provider: 'p', model: 'm' })
      && configureCall.args.args.wipLimit === 3
      && JSON.stringify(configureCall.args.args.workspaceBudget) === JSON.stringify({ maxCost: 2, maxFreshTokens: 10000 })
      && /Board settings saved\./.test(textOf(renderBoardNow())),
      `spec=${JSON.stringify(configureCall?.args.args)}`)
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-settings'] !== undefined)[0].props.onClick()
    const blankSettings = renderBoardNow()
    findAll(blankSettings, node => node.props?.['data-pm-board-input'] === 'metaModel')[0].props.onChange({ target: { value: '' } })
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-save'] !== undefined)[0].props.onClick()
    await flush()
    const clearedCall = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'configure')?.body
    check('K311c', clearedCall !== undefined && clearedCall.args.args.metaOrchestratorModel === null,
      `model=${JSON.stringify(clearedCall?.args.args.metaOrchestratorModel)}`)

    // The orchestrator drawer owns an in-place model picker: the stored override
    // preselects the route, switching routes swaps the reasoning list, and Apply
    // writes the override through the board configure action.
    setBoard({
      plan: '',
      metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'running', model: { provider: 'open', model: 'v4', reasoningEffort: 'high', source: 'override' }, overrideModel: { provider: 'open', model: 'v4', reasoningEffort: 'high' }, lastGoal: 'Ship OAuth', lastError: null },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-open'] !== undefined)[0].props.onClick()
    const orchPickerView = renderBoardNow()
    const orchModelSelect = findAll(orchPickerView, node => node.props?.['data-pm-orchestrator-model-select'] !== undefined)[0]
    const orchModelChoices = findAll(orchModelSelect, node => node.type === 'option').map(node => node.props?.value)
    check('K333', orchModelSelect !== undefined && orchModelSelect.props.value === 'open::v4'
      && orchModelChoices.includes('p::m') && orchModelChoices.includes('open::v4')
      && findAll(orchPickerView, node => node.props?.['data-pm-orchestrator-model-apply'] !== undefined).length === 1,
      `value=${orchModelSelect?.props.value} choices=${orchModelChoices.join(',')}`)
    orchModelSelect.props.onChange({ target: { value: 'p::m' } })
    const orchEffortSelect = findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-effort-select'] !== undefined)[0]
    const orchEffortChoices = findAll(orchEffortSelect, node => node.type === 'option').map(node => node.props?.value)
    check('K333b', orchEffortSelect !== undefined && orchEffortSelect.props.type === undefined
      && orchEffortChoices.includes('low') && orchEffortChoices.includes('medium')
      && orchEffortChoices.includes('high') && orchEffortSelect.props.value === '',
      `efforts=${orchEffortChoices.join(',')}`)
    orchEffortSelect.props.onChange({ target: { value: 'medium' } })
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-model-apply'] !== undefined)[0].props.onClick()
    await flush()
    const orchSaveCall = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'configure')?.body
    check('K333c', orchSaveCall !== undefined
      && JSON.stringify(orchSaveCall.args.args.metaOrchestratorModel) === JSON.stringify({ provider: 'p', model: 'm', reasoningEffort: 'medium' })
      && findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-drawer'] !== undefined).length === 0
      && /Orchestrator model updated\./.test(textOf(renderBoardNow())),
      `spec=${JSON.stringify(orchSaveCall?.args.args)}`)

    // Dispatching while a plan waits replaces it, an empty goal explains itself,
    // and planning can be cancelled from the drawer.
    // The drawer survives re-renders, so open it only when it is closed.
    const ensureOrchDrawer = () => {
      const view = renderBoardNow()
      if (findAll(view, node => node.props?.['data-pm-orchestrator-drawer'] !== undefined).length > 0) return
      findAll(view, node => node.props?.['data-pm-orchestrator-open'] !== undefined)[0].props.onClick()
    }
    setBoard({
      plan: { planId: 'plan-old', status: 'pending', goal: 'Ship OAuth', taskIds: [], edgeIds: [], summary: {} },
      metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'awaiting_approval', lastGoal: 'Ship OAuth', lastError: null },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    ensureOrchDrawer()
    const waitDrawer = renderBoardNow()
    const waitSubmit = findAll(waitDrawer, node => node.props?.['data-pm-orchestrator-submit'] !== undefined)[0]
    const waitGoalBox = findAll(waitDrawer, node => node.props?.['data-pm-orchestrator-goal'] !== undefined)[0]
    boardCalls.length = 0
    waitSubmit.props.onClick()
    await flush()
    const needGoalView = renderBoardNow()
    check('K338', findAll(needGoalView, node => node.props?.['data-pm-orchestrator-submit'] !== undefined).length === 1
      && findAll(needGoalView, node => node.props?.['data-pm-orchestrator-submit'] !== undefined)[0].props.title !== undefined
      && boardCalls.length === 0
      && /Enter a goal|填写.*目标/.test(textOf(needGoalView)),
      `calls=${boardCalls.length} note=${textOf(needGoalView).slice(-80)}`)
    waitGoalBox.props.onChange({ target: { value: 'Ship the next goal' } })
    const replacedDrawer = renderBoardNow()
    boardCalls.length = 0
    findAll(replacedDrawer, node => node.props?.['data-pm-orchestrator-submit'] !== undefined)[0].props.onClick()
    await flush()
    const supersedeCall = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'request_plan')?.body
    check('K338b', supersedeCall !== undefined && supersedeCall.args.args.goal === 'Ship the next goal'
      && supersedeCall.args.args.supersede === true,
      `args=${JSON.stringify(supersedeCall?.args.args)}`)
    setBoard({
      plan: { planId: 'plan-live', status: 'planning', goal: 'Ship OAuth', taskIds: [], edgeIds: [], requestedAt: new Date().toISOString() },
      metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'planning', lastGoal: 'Ship OAuth', lastError: null },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    ensureOrchDrawer()
    const planningGoalBox = findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-goal'] !== undefined)[0]
    planningGoalBox.props.onChange({ target: { value: 'Replace while planning' } })
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-submit'] !== undefined)[0].props.onClick()
    await flush()
    const replacedWhilePlanning = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'request_plan')?.body
    check('K338d', replacedWhilePlanning !== undefined
      && replacedWhilePlanning.args.args.goal === 'Replace while planning'
      && replacedWhilePlanning.args.args.supersede === true,
      `args=${JSON.stringify(replacedWhilePlanning?.args.args)}`)
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-cancel'] !== undefined)[0].props.onClick()
    await flush()
    const cancelCall = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'dismiss_plan')?.body
    check('K338c', cancelCall !== undefined && cancelCall.args.uri === 'pm://dsh/workspace_board/ws-1'
      && /cancel/i.test(textOf(renderBoardNow())),
      `call=${cancelCall === undefined ? 'none' : JSON.stringify(cancelCall.args.args)}`)

    // A dispatched goal can be entered before any task starts: the plan banner
    // and the drawer both jump into the goal's pipeline with a board breadcrumb.
    setBoard({
      plan: { planId: 'plan-goal', status: 'pending', goal: 'Ship OAuth', taskIds: [], edgeIds: [], summary: {} },
      metaOrchestrator: { sessionId: 's-goal', bound: true, status: 'awaiting_approval', lastGoal: 'Ship OAuth', lastError: null },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    const goalEntryView = renderBoardNow()
    const goalBannerOpen = findAll(goalEntryView, node => node.props?.['data-pm-board-plan-open'] !== undefined)[0]
    check('K339', goalBannerOpen !== undefined && goalBannerOpen.props['data-pm-board-plan-open'] === '1'
      && findAll(goalEntryView, node => node.props?.['data-pm-board-plan-open'] !== undefined).length === 1,
      `open=${goalBannerOpen === undefined ? 'missing' : 'ok'}`)
    goalBannerOpen.props.onClick()
    await flush()
    const goalDrill = renderPanel()
    const goalTools = toolsElement(goalDrill)
    current = states.tools
    hooks.reset()
    const goalToolsView = goalTools.type(goalTools.props ?? {})
    const goalBackTask = findAll(goalToolsView, node => node.props?.['data-pm-back-task'] !== undefined)[0]
    const goalBackRoot = findAll(goalToolsView, node => node.props?.['data-pm-back-board'] !== undefined)[0]
    check('K339b', goalTools !== undefined && goalTools.props.initialRoot === 's-goal'
      && goalTools.props.initialWorkspace === 'ws-1'
      && goalBackRoot !== undefined && goalBackTask !== undefined && /Ship OAuth/.test(textOf(goalBackTask)),
      `root=${goalTools?.props.initialRoot} crumb=${textOf(goalBackTask)}`)
    goalBackRoot.props.onClick()
    await flush()
    const backOnBoard = renderBoardNow()
    ensureOrchDrawer()
    const drawerSessionOpen = findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-session-open'] !== undefined)[0]
    check('K339c', drawerSessionOpen !== undefined && drawerSessionOpen.props['data-pm-orchestrator-session-open'] === 's-goal',
      `drawer=${drawerSessionOpen?.props['data-pm-orchestrator-session-open']}`)

    // The model picker survives one empty catalog poll (no select/free-text
    // flicker) and marks unsaved route changes.
    setBoard({ plan: '', metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'ready', model: null, lastGoal: '', lastError: null }, orchestratorEvents: [] }, { cards: ganttCards })
    ensureOrchDrawer()
    setBoard({ plan: '', metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'ready', model: null, lastGoal: '', lastError: null }, orchestratorEvents: [] }, { cards: ganttCards, models: [] })
    const cachedDrawer = renderBoardNow()
    const fallbackSelect = findAll(cachedDrawer, node => node.props?.['data-pm-orchestrator-model-select'] !== undefined)[0]
    const fallbackOptions = findAll(fallbackSelect, node => node.type === 'option').map(node => node.props?.value)
    check('K340', fallbackSelect !== undefined && fallbackSelect.props.type === undefined
      && fallbackSelect.props.style === undefined
      && fallbackOptions.includes('p::m') && fallbackOptions.includes('q::n')
      && findAll(cachedDrawer, node => node.props?.['data-pm-orchestrator-effort-select'] !== undefined)[0].props.type === 'text',
      `options=${fallbackOptions.join(',')}`)
    fallbackSelect.props.onChange({ target: { value: 'p::m' } })
    const dirtyPickView = renderBoardNow()
    const dirtyHint = findAll(dirtyPickView, node => String(node.props?.className ?? '').includes('pmv2-board-pickersource'))[0]
    const effortNow = findAll(dirtyPickView, node => node.props?.['data-pm-orchestrator-effort-select'] !== undefined)[0]
    check('K340b', dirtyHint !== undefined && /Unsaved change|未保存/.test(textOf(dirtyHint))
      && effortNow !== undefined && effortNow.props.type === undefined,
      `hint=${textOf(dirtyHint)}`)

    // Drag from a started task's tail connector to a row creates a dependency edge.
    const F = 'task-ffff6666'
    const Fcard = card(F, { title: 'New task', goal: 'New goal', column: 'backlog' })
    const dragCards = ganttCards.concat([Fcard])
    setBoard({ taskIdsByColumn: { backlog: [A, F], ready_queued: [B], running: [C], validating: [LEG], human_review: [D], archived: [E] }, taskCount: 7 }, { cards: dragCards, edges })
    const dragView = renderBoardNow()
    findAll(dragView, node => node.props?.['data-pm-gantt-tail'] === C)[0].props.onDragStart({ dataTransfer: { setData() {}, effectAllowed: '' } })
    boardCalls.length = 0
    const dropView = renderBoardNow()
    rowOf(dropView, F).props.onDrop({ preventDefault() {}, dataTransfer: { getData: () => '' } })
    await flush()
    const linkCall = boardCalls.find(call => call.body.verb === 'create')?.body
    check('K312', linkCall !== undefined && linkCall.args.kind === 'dsh/task_edge'
      && linkCall.args.spec.workspaceId === 'ws-1' && linkCall.args.spec.fromTaskId === C && linkCall.args.spec.toTaskId === F
      && /Dependency edge created\./.test(textOf(renderBoardNow())),
      `link=${JSON.stringify(linkCall?.args.spec)}`)
    // Dragging onto an existing edge removes it instead of creating a duplicate.
    const startedA = ganttCards.map(entry => entry.status.taskId === A
      ? { ...entry, status: { ...entry.status, startedAt: '2026-01-01T00:00:00.000Z' } } : entry)
    setBoard({}, { cards: startedA, edges })
    const unlinkView = renderBoardNow()
    findAll(unlinkView, node => node.props?.['data-pm-gantt-tail'] === A)[0].props.onDragStart({ dataTransfer: { setData() {}, effectAllowed: '' } })
    boardCalls.length = 0
    rowOf(renderBoardNow(), C).props.onDrop({ preventDefault() {}, dataTransfer: { getData: () => '' } })
    await flush()
    check('K312b', boardCalls.some(call => call.body.verb === 'delete' && call.body.args.uri === 'pm://dsh/task_edge/edge-1')
      && /Dependency edge removed\./.test(textOf(renderBoardNow())),
      `unlink=${JSON.stringify(boardCalls.at(-1)?.body)}`)

    // Time constraints: card deadline/time-out chips, settings form round-trip,
    // create form fields, Gantt deadline markers and the time-paused banner.
    const timeNow = Date.now()
    const duePast = new Date(timeNow - 60000).toISOString()
    const dueFuture = new Date(timeNow + 3600000).toISOString()
    const timePolicy = { defaultTimeoutMs: 60000, defaultDeadlineAt: dueFuture, deadlineAt: dueFuture, pauseOnTimeout: true }
    const timeCards = ganttCards.map(entry => {
      const s = entry.status
      if (s.taskId === A) {
        return { ...entry, status: { ...s, column: 'backlog', queued: true, queueReason: 'deadline', overdue: true, dueAt: duePast, deadlineAt: duePast, timeoutMs: 60000, deadlineMissedAt: duePast, remainingMs: -60000, overdueMs: 60000, timedOut: false } }
      }
      if (s.taskId === C) {
        return { ...entry, status: { ...s, overdue: true, dueAt: duePast, deadlineAt: null, timeoutMs: 60000, deadlineMissedAt: null, timedOut: true, timedOutAt: duePast, timedOutKind: 'timeout', timedOutDueAt: duePast, remainingMs: 0, overdueMs: 60000 } }
      }
      if (s.taskId === D) {
        return { ...entry, status: { ...s, dueAt: dueFuture, deadlineAt: dueFuture, timeoutMs: 60000, overdue: false, timedOut: false, deadlineMissedAt: null, remainingMs: 3600000, overdueMs: 0 } }
      }
      return entry
    })
    const timeSummary = {
      deadlineAt: dueFuture, deadlinePassed: false, remainingMs: 3600000,
      overdue: [{ taskId: A, dueAt: duePast, remainingMs: -60000, overdueMs: 60000, timedOut: false }, { taskId: C, dueAt: duePast, remainingMs: 0, overdueMs: 60000, timedOut: true }],
      timedOut: [{ taskId: C, dueAt: duePast, timedOutAt: duePast, timedOutKind: 'timeout' }],
    }
    setBoard({ timePolicy, timePaused: false, time: timeSummary }, { cards: timeCards })
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-view'] === 'lanes')[0].props.onClick()
    const timeLaneView = renderBoardNow()
    const timeCardA = cardNode(timeLaneView, A)
    const timeCardC = cardNode(timeLaneView, C)
    const deadlineA = findAll(timeCardA, node => node.props?.['data-pm-task-deadline'] !== undefined)[0]
    const deadlineC = findAll(timeCardC, node => node.props?.['data-pm-task-deadline'] !== undefined)[0]
    check('K313', deadlineA !== undefined && deadlineA.props['data-pm-task-deadline'] === duePast
      && deadlineA.props['data-pm-task-overdue'] === 'true'
      && findAll(timeCardA, node => node.props?.['data-pm-task-queued'] === 'deadline').length === 1
      && /Queued · deadline missed/.test(textOf(timeCardA)) && /Overdue/.test(textOf(timeCardA))
      && deadlineC !== undefined && deadlineC.props['data-pm-task-overdue'] === 'true'
      && findAll(timeCardC, node => node.props?.['data-pm-task-timed-out'] === '1').length === 1
      && /Timed out/.test(textOf(timeCardC))
      && findAll(cardNode(timeLaneView, D), node => node.props?.['data-pm-task-overdue'] === 'false').length === 1,
      `A=${textOf(timeCardA)} C=${textOf(timeCardC)}`)

    // Settings: time policy prefills, edits and saves through configure.
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-settings'] !== undefined)[0].props.onClick()
    let timeSettingsView = renderBoardNow()
    const timeSettingsInput = key => findAll(timeSettingsView, node => node.props?.['data-pm-board-input'] === key)[0]
    check('K313b', findAll(timeSettingsView, node => node.props?.['data-pm-board-settings-time'] !== undefined).length === 1
      && timeSettingsInput('defaultTimeoutMs')?.props.value === '60000'
      && timeSettingsInput('defaultDeadlineAt')?.props.value === dueFuture
      && timeSettingsInput('deadlineAt')?.props.value === dueFuture
      && timeSettingsInput('pauseOnTimeout')?.props.checked === true,
      `settings=${timeSettingsInput('defaultTimeoutMs')?.props.value}|${timeSettingsInput('defaultDeadlineAt')?.props.value}|${timeSettingsInput('deadlineAt')?.props.value}|${timeSettingsInput('pauseOnTimeout')?.props.checked}`)
    timeSettingsInput('defaultTimeoutMs').props.onChange({ target: { value: '0' } })
    timeSettingsInput('defaultDeadlineAt').props.onChange({ target: { value: '' } })
    timeSettingsInput('deadlineAt').props.onChange({ target: { value: dueFuture } })
    timeSettingsInput('pauseOnTimeout').props.onChange({ target: { checked: false } })
    timeSettingsView = renderBoardNow()
    boardCalls.length = 0
    findAll(timeSettingsView, node => node.props?.['data-pm-board-save'] !== undefined)[0].props.onClick()
    await flush()
    const timeConfigureCall = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'configure')?.body
    check('K313c', timeConfigureCall !== undefined
      && JSON.stringify(timeConfigureCall.args.args.timePolicy) === JSON.stringify({ defaultTimeoutMs: 0, defaultDeadlineAt: null, deadlineAt: dueFuture, pauseOnTimeout: false })
      && /Board settings saved\./.test(textOf(renderBoardNow())),
      `timePolicy=${JSON.stringify(timeConfigureCall?.args.args.timePolicy)}`)

    // New task form accepts timeoutMs/deadlineAt and sends them in the create spec.
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-new'] !== undefined)[0].props.onClick()
    let timeFormView = renderBoardNow()
    const timeFormInput = key => findAll(timeFormView, node => node.props?.['data-pm-board-input'] === key)[0]
    check('K313d', timeFormInput('timeoutMs') !== undefined && timeFormInput('timeoutMs').props.value === ''
      && timeFormInput('deadlineAt') !== undefined && timeFormInput('deadlineAt').props.value === '',
      'blank task time inputs render')
    timeFormInput('title').props.onChange({ target: { value: 'Timed task' } })
    timeFormInput('goal').props.onChange({ target: { value: 'Finish before the deadline' } })
    timeFormInput('timeoutMs').props.onChange({ target: { value: '45000' } })
    timeFormInput('deadlineAt').props.onChange({ target: { value: dueFuture } })
    timeFormView = renderBoardNow()
    findAll(timeFormView, node => node.props?.['data-pm-board-create'] !== undefined)[0].props.onClick()
    await flush()
    const timeCreateCall = boardCalls.find(call => call.body.verb === 'create' && call.body.args?.kind === 'dsh/task_card')?.body
    check('K313e', timeCreateCall !== undefined
      && timeCreateCall.args.spec.timeoutMs === 45000 && timeCreateCall.args.spec.deadlineAt === dueFuture
      && timeCreateCall.args.spec.title === 'Timed task',
      `spec=${JSON.stringify(timeCreateCall?.args.spec)}`)

    // Gantt deadline markers + overdue badges + time-paused banner.
    setBoard({
      paused: true, pausedAt: '2026-01-01T00:02:00.000Z', pausedBy: 'auto',
      pauseReason: `task time budget exceeded: ${C}`, timePaused: true, budgetPaused: false,
      timePolicy, time: timeSummary,
    }, { cards: timeCards })
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-view'] === 'gantt')[0].props.onClick()
    const timeGanttView = renderBoardNow()
    const deadlineMarks = findAll(timeGanttView, node => node.props?.['data-pm-gantt-deadline'] !== undefined)
    const markA = deadlineMarks.find(node => node.props['data-pm-gantt-deadline'] === A)
    const markC = deadlineMarks.find(node => node.props['data-pm-gantt-deadline'] === C)
    const markD = deadlineMarks.find(node => node.props['data-pm-gantt-deadline'] === D)
    const timeBanner = findAll(timeGanttView, node => node.props?.['data-pm-board-time-paused'] === '1')[0]
    check('K313f', markA !== undefined && markA.props['data-pm-gantt-overdue'] === 'true'
      && markC !== undefined && markC.props['data-pm-gantt-overdue'] === 'true'
      && markD !== undefined && markD.props['data-pm-gantt-overdue'] === 'false'
      && deadlineMarks.length === 3
      && parseFloat(markD.props.style.left) > parseFloat(markA.props.style.left)
      && findAll(rowOf(timeGanttView, A), node => node.props?.['data-pm-gantt-overdue-badge'] !== undefined).length === 1
      && findAll(rowOf(timeGanttView, D), node => node.props?.['data-pm-gantt-overdue-badge'] !== undefined).length === 0
      && timeBanner !== undefined && /Time limit paused the board: task time budget exceeded: task-cccc3333/.test(textOf(timeBanner))
      && /Extend deadlines\/timeouts or archive overdue tasks, then resume/.test(textOf(timeBanner)),
      `marks=${deadlineMarks.map(node => node.props['data-pm-gantt-deadline'] + ':' + node.props['data-pm-gantt-overdue']).join(',')} banner=${textOf(timeBanner)}`)

    // ── UX: persisted preferences, search, keyboard shortcuts, palette ───────
    const uxStorage = new Map()
    const uxFakeStorage = {
      getItem: key => (uxStorage.has(key) ? uxStorage.get(key) : null),
      setItem: (key, value) => { uxStorage.set(key, String(value)) },
      removeItem: key => { uxStorage.delete(key) },
    }
    const uxStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: uxFakeStorage })
    const uxPrefs = module.__test
    uxPrefs.resetUiPrefs()
    const uxDefaults = uxPrefs.readUiPrefs()
    const asRecordOfPrefs = value => value !== null && typeof value === 'object' && !Array.isArray(value)
    check('K314', uxPrefs.UI_PREFS_KEY === 'ontos.uiPrefs.v1'
      && uxDefaults.mainView === 'board' && uxDefaults.workspaceId === ''
      && uxDefaults.boardView === 'lanes' && uxDefaults.ganttZoom === 'compact'
      && uxDefaults.highlightCritical === false && uxDefaults.archivedOpen === true
      && uxDefaults.scrollLeft === 0 && asRecordOfPrefs(uxDefaults.laneScroll),
      `defaults=${JSON.stringify(uxDefaults)}`)
    const uxWritten = uxPrefs.writeUiPrefs({ mainView: 'board', workspaceId: 'ws-1', boardView: 'gantt', ganttZoom: 'fine', highlightCritical: true })
    const uxRead = uxPrefs.readUiPrefs()
    check('K314b', uxWritten.workspaceId === 'ws-1' && uxRead.mainView === 'board' && uxRead.workspaceId === 'ws-1'
      && uxRead.boardView === 'gantt' && uxRead.ganttZoom === 'fine' && uxRead.highlightCritical === true
      && JSON.parse(uxStorage.get(uxPrefs.UI_PREFS_KEY)).boardView === 'gantt',
      `read=${JSON.stringify(uxRead)}`)
    uxStorage.set(uxPrefs.UI_PREFS_KEY, '{not valid json')
    const uxCorrupt = uxPrefs.readUiPrefs()
    uxPrefs.resetUiPrefs()
    check('K314c', uxCorrupt.mainView === 'board' && uxCorrupt.boardView === 'lanes'
      && uxStorage.has(uxPrefs.UI_PREFS_KEY) === false,
      `corrupt=${JSON.stringify(uxCorrupt)}`)
    uxPrefs.writeUiPrefs({ mainView: 'board', workspaceId: 'ws-1', boardView: 'gantt', ganttZoom: 'fine', highlightCritical: true })

    // A fresh BoardTab mount reads the saved workspace, view, zoom and critical toggle.
    const resetBoardTabState = () => { for (let slot = 2; slot <= 40; slot += 1) delete states.board[slot] }
    setBoard({
      paused: false, timePaused: false, pausedBy: null, pauseReason: null,
      timePolicy: { defaultTimeoutMs: 0, defaultDeadlineAt: null, deadlineAt: null, pauseOnTimeout: true },
      time: { deadlineAt: null, deadlinePassed: false, remainingMs: null, overdue: [], timedOut: [] },
    }, { cards: timeCards, edges })
    resetBoardTabState()
    const restoredBoard = renderBoardNow()
    const restoredRows = findAll(restoredBoard, node => node.props?.['data-pm-gantt-row'] !== undefined)
    const restoredGantt = findAll(restoredBoard, node => node.props?.['data-pm-gantt'] !== undefined)[0]
    check('K314d', restoredBoard?.props?.['data-pm-board'] === 'ws-1'
      && restoredGantt?.props?.['data-pm-gantt'] === 'true'
      && restoredGantt?.props?.['data-pm-gantt-zoom-level'] === 'fine'
      && findAll(restoredBoard, node => node.props?.['data-pm-gantt-zoom'] === 'fine')[0]?.props['aria-pressed'] === 'true'
      && findAll(restoredBoard, node => node.props?.['data-pm-gantt-critical-toggle'] === '1')[0]?.props['aria-pressed'] === 'true'
      && restoredRows.length === timeCards.length
      && restoredRows.some(row => row.props['data-pm-gantt-critical'] === 'true'),
      `workspace=${restoredBoard?.props?.['data-pm-board']} zoom=${restoredGantt?.props?.['data-pm-gantt-zoom-level']} rows=${restoredRows.length}`)

    findAll(restoredBoard, node => node.props?.['data-pm-board-view'] === 'lanes')[0].props.onClick()
    const uxLaneView = renderBoardNow()
    const searchInputOf = tree => findAll(tree, node => node.props?.['data-pm-board-search'] === '1')[0]
    const setBoardSearch = value => {
      searchInputOf(renderBoardNow()).props.onChange({ target: { value } })
      return renderBoardNow()
    }
    const visibleCardIds = tree => findAll(tree, node => node.props?.['data-pm-task-card'] !== undefined)
      .map(node => node.props['data-pm-task-card'])
    setBoardSearch('auth')
    const authView = renderBoardNow()
    const authCards = visibleCardIds(authView)
    const authCount = findAll(authView, node => node.props?.['data-pm-board-search-count'] === '1')[0]
    const backlogCount = findAll(authView, node => node.props?.['data-pm-board-count'] !== undefined && node.props['data-pm-board-column'] === 'backlog')[0]
    searchInputOf(authView).props.onChange({ target: { value: 'auth token' } })
    const twoTokenCards = visibleCardIds(renderBoardNow())
    setBoardSearch('pm/task-cccc3333')
    const branchCards = visibleCardIds(renderBoardNow())
    const emptySearch = setBoardSearch('auth zzzz')
    const noMatch = findAll(emptySearch, node => node.props?.['data-pm-board-no-match'] !== undefined)[0]
    check('K315', visibleCardIds(uxLaneView).length === 6
      && authCards.length === 1 && authCards[0] === A
      && authCount !== undefined && textOf(authCount) === '1 of 6 tasks'
      && backlogCount?.props['data-pm-board-count'] === '1'
      && twoTokenCards.length === 1 && twoTokenCards[0] === A
      && branchCards.length === 1 && branchCards[0] === C,
      `auth=${authCards.join(',')} count=${textOf(authCount)} tokens=${twoTokenCards.join(',')} branch=${branchCards.join(',')}`)
    findAll(noMatch ?? emptySearch, node => node.props?.['data-pm-board-no-match-clear'] !== undefined)[0].props.onClick()
    const clearedNoMatch = renderBoardNow()
    check('K315b', noMatch !== undefined && visibleCardIds(emptySearch).length === 0
      && visibleCardIds(clearedNoMatch).length === 6
      && searchInputOf(clearedNoMatch).props.value === '',
      `noMatch=${noMatch !== undefined} cleared=${visibleCardIds(clearedNoMatch).length}`)

    // Escape clears the search; "/" focuses the search field without typing into inputs.
    setBoardSearch('auth')
    const escTree = renderBoardNow()
    escTree.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
    const afterEsc = renderBoardNow()
    let slashFocused = 0
    let slashPrevented = false
    const slashInput = searchInputOf(afterEsc)
    slashInput.props.ref.current = { focus() { slashFocused += 1 } }
    afterEsc.props.onKeyDown({ key: '/', preventDefault() { slashPrevented = true } })
    searchInputOf(afterEsc).props.onChange({ target: { value: 'auth' } })
    afterEsc.props.onKeyDown({ key: '/', target: { tagName: 'INPUT' }, preventDefault() { slashPrevented = true } })
    check('K315c', visibleCardIds(afterEsc).length === 6 && searchInputOf(afterEsc).props.value === ''
      && slashFocused === 1 && slashPrevented === true,
      `cards=${visibleCardIds(afterEsc).length} focused=${slashFocused} prevented=${slashPrevented}`)

    // Filtered Gantt: only matching rows render, and absent edge endpoints are skipped safely.
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-view'] === 'gantt')[0].props.onClick()
    setBoardSearch('')
    const ganttAllRows = findAll(renderBoardNow(), node => node.props?.['data-pm-gantt-row'] !== undefined)
    const ganttFiltered = setBoardSearch('auth')
    const ganttFilteredRows = findAll(ganttFiltered, node => node.props?.['data-pm-gantt-row'] !== undefined)
    const ganttFilteredEdges = findAll(ganttFiltered, node => node.props?.['data-pm-gantt-edge'] !== undefined)
    findAll(ganttFiltered, node => node.props?.['data-pm-board-view'] === 'lanes')[0].props.onClick()
    searchInputOf(renderBoardNow()).props.onChange({ target: { value: '' } })
    check('K315d', ganttAllRows.length === timeCards.length && ganttFilteredRows.length === 1
      && ganttFilteredRows[0].props['data-pm-gantt-row'] === A && ganttFilteredEdges.length === 0,
      `all=${ganttAllRows.length} filtered=${ganttFilteredRows.map(row => row.props['data-pm-gantt-row']).join(',')} edges=${ganttFilteredEdges.length}`)

    // Two-step destructive card delete: first click arms, a second click deletes, Esc cancels.
    setBoard({
      paused: false, timePaused: false,
      timePolicy: { defaultTimeoutMs: 0, defaultDeadlineAt: null, deadlineAt: null, pauseOnTimeout: true },
      time: { deadlineAt: null, deadlinePassed: false, remainingMs: null, overdue: [], timedOut: [] },
    }, { cards, edges })
    const actionOf = (tree, id, key) => findAll(cardNode(tree, id), node => node.props?.['data-pm-card-action'] === key)[0]
    const menuOf = (tree, id) => findAll(cardNode(tree, id), node => node.props?.['data-pm-card-menu'] === id)[0]
    const moreOf = (tree, id) => findAll(cardNode(tree, id), node => node.props?.['data-pm-card-menu-toggle'] === id)[0]
    boardCalls.length = 0
    const initialMenus = renderBoardNow()
    moreOf(initialMenus, A).props.onClick({ stopPropagation() {} })
    const openedMenu = renderBoardNow()
    const menuOpened = menuOf(openedMenu, A)?.props.hidden === false && menuOf(openedMenu, B)?.props.hidden === true
      && actionOf(openedMenu, A, 'archive') !== undefined && actionOf(openedMenu, A, 'delete') !== undefined
    actionOf(openedMenu, A, 'delete').props.onClick()
    const armedAView = renderBoardNow()
    const armedABtn = actionOf(armedAView, A, 'delete')
    const armedFirstOk = boardCalls.length === 0 && armedABtn?.props['data-pm-card-action-armed'] === 'true'
      && /Confirm delete task/.test(textOf(armedABtn))
    moreOf(armedAView, B).props.onClick({ stopPropagation() {} })
    const openedB = renderBoardNow()
    actionOf(openedB, B, 'delete').props.onClick()
    const armedBView = renderBoardNow()
    const switchedArmed = actionOf(armedBView, A, 'delete')?.props['data-pm-card-action-armed'] === 'false'
      && actionOf(armedBView, B, 'delete')?.props['data-pm-card-action-armed'] === 'true'
    armedBView.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
    const cancelledDelete = renderBoardNow()
    const cancelledOk = boardCalls.length === 0
      && findAll(cancelledDelete, node => node.props?.['data-pm-card-action-armed'] === 'true').length === 0
    moreOf(cancelledDelete, B).props.onClick({ stopPropagation() {} })
    actionOf(renderBoardNow(), B, 'delete').props.onClick()
    actionOf(renderBoardNow(), B, 'delete').props.onClick()
    await flush()
    check('K316', menuOpened && armedFirstOk && switchedArmed && cancelledOk
      && boardCalls.some(call => call.body.verb === 'delete' && call.body.args.uri === 'pm://dsh/task_card/task-bbbb2222')
      && /Task deleted\./.test(textOf(renderBoardNow())),
      `menu=${menuOpened} armed=${armedFirstOk} switched=${switchedArmed} cancelled=${cancelledOk} calls=${JSON.stringify(boardCalls.map(call => call.body.args?.uri))}`)

    // Quick-jump palette: keyboard toggle, list loading, filtering, views,
    // workspace jump with a fresh BoardTab mount, and task focus.
    const paletteWorkspace = { uri: 'pm://dsh/workspace_board/ws-1', kind: 'dsh/workspace_board', id: 'ws-1', spec: { title: 'Alpha workspace' }, status: boardStatus() }
    const paletteCards = cards.slice(0, 3)
    const paletteCalls = []
    const boardFetchBeforePalette = globalThis.fetch
    let paletteFail = false
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body)
      if (body.verb === 'list' && (body.args?.kind === 'dsh/workspace_board' || body.args?.kind === 'dsh/task_card')) {
        paletteCalls.push({ url, body })
        if (paletteFail) {
          return { ok: true, json: async () => ({ ok: true, value: { ok: false, code: 'UNAVAILABLE', message: 'palette offline' } }) }
        }
        const items = body.args.kind === 'dsh/workspace_board' ? [paletteWorkspace] : paletteCards
        return { ok: true, json: async () => ({ ok: true, value: { ok: true, code: 'OK', data: { items } } }) }
      }
      return boardFetchBeforePalette(url, init)
    }
    const openPaletteViaButton = async () => {
      const panel = renderPanel()
      const button = boardElementOf(panel) === undefined ? undefined
        : findAll(renderBoardNow(), node => node.props?.['data-pm-palette-open'] === '1')[0]
      if (button !== undefined) button.props.onClick()
      else panel.props.onKeyDown({ key: 'k', ctrlKey: true, preventDefault() {}, stopPropagation() {} })
      await flush()
      await flush()
      return renderPanel()
    }
    const paletteView = await openPaletteViaButton()
    const paletteOptionNodes = findAll(paletteView, node => node.props?.['data-pm-palette-item'] !== undefined)
    const paletteOptionIds = paletteOptionNodes.map(node => node.props['data-pm-palette-item'])
    const workspaceOption = paletteOptionNodes.find(node => node.props['data-pm-palette-item'] === 'ws:ws-1')
    const runningTaskOption = paletteOptionNodes.find(node => node.props['data-pm-palette-item'] === 'task:task-cccc3333')
    const paletteButton = findAll(renderBoardNow(), node => node.props?.['data-pm-palette-open'] === '1')[0]
    check('K317', findAll(paletteView, node => node.props?.['data-pm-palette'] === '1').length === 1
      && paletteOptionIds.join(',') === `view:board,view:pipeline,ws:ws-1,task:${A},task:${B},task:${C}`
      && workspaceOption !== undefined && /Workspace · ws-1/.test(textOf(workspaceOption))
      && runningTaskOption !== undefined && /Running lane/.test(textOf(runningTaskOption))
      && /Alpha workspace/.test(textOf(runningTaskOption))
      && paletteCalls.length === 2
      && paletteCalls.some(call => call.body.args.kind === 'dsh/workspace_board' && call.body.args.limit === 50 && call.body.args.view === 'full')
      && paletteCalls.some(call => call.body.args.kind === 'dsh/task_card' && call.body.args.limit === 200 && call.body.args.view === 'full')
      && paletteButton !== undefined && /Quick jump/.test(String(paletteButton.props.title)),
      `ids=${paletteOptionIds.join(',')} calls=${JSON.stringify(paletteCalls.map(call => call.body.args))}`)

    // Palette keyboard: arrows move the active option, Escape and Ctrl+K close it.
    const paletteInput = findAll(paletteView, node => node.props?.['data-pm-palette-input'] === '1')[0]
    paletteInput.props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} })
    const afterDown = renderPanel()
    const optionAfterDown = findAll(afterDown, node => node.props?.['data-pm-palette-item'] === 'view:pipeline')[0]
    const downOk = optionAfterDown?.props['aria-selected'] === 'true'
    findAll(afterDown, node => node.props?.['data-pm-palette-input'] === '1')[0].props.onKeyDown({ key: 'ArrowUp', preventDefault() {}, stopPropagation() {} })
    const afterUp = renderPanel()
    const upOk = findAll(afterUp, node => node.props?.['data-pm-palette-item'] === 'view:board')[0]?.props['aria-selected'] === 'true'
    findAll(afterUp, node => node.props?.['data-pm-palette-input'] === '1')[0].props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
    const closedByEscape = renderPanel()
    closedByEscape.props.onKeyDown({ key: 'K', ctrlKey: true, preventDefault() {}, stopPropagation() {} })
    await flush(); await flush()
    const reopenedByShortcut = renderPanel()
    reopenedByShortcut.props.onKeyDown({ key: 'k', metaKey: true, preventDefault() {}, stopPropagation() {} })
    const closedByShortcut = renderPanel()
    check('K318', downOk && upOk
      && findAll(closedByEscape, node => node.props?.['data-pm-palette'] === '1').length === 0
      && findAll(reopenedByShortcut, node => node.props?.['data-pm-palette'] === '1').length === 1
      && findAll(closedByShortcut, node => node.props?.['data-pm-palette'] === '1').length === 0,
      `down=${downOk} up=${upOk} reopen=${findAll(reopenedByShortcut, node => node.props?.['data-pm-palette'] === '1').length}`)

    // Filter the palette, then Enter opens the matching task (pinned pipeline drilldown).
    const filterView = await openPaletteViaButton()
    findAll(filterView, node => node.props?.['data-pm-palette-input'] === '1')[0].props.onChange({ target: { value: 'running' } })
    const filteredPalette = renderPanel()
    const filteredIds = findAll(filteredPalette, node => node.props?.['data-pm-palette-item'] !== undefined)
      .map(node => node.props['data-pm-palette-item'])
    findAll(filteredPalette, node => node.props?.['data-pm-palette-input'] === '1')[0].props.onKeyDown({ key: 'Enter', preventDefault() {}, stopPropagation() {} })
    const afterTaskEnter = renderPanel()
    check('K318b', filteredIds.join(',') === `task:${C}`
      && afterTaskEnter.props['data-pm-main'] === 'pipeline'
      && findAll(afterTaskEnter, node => node.props?.['data-pm-palette'] === '1').length === 0
      && toolsElement(afterTaskEnter)?.props.initialRoot === 's-run'
      && toolsElement(afterTaskEnter)?.props.breadcrumb?.taskId === C,
      `ids=${filteredIds.join(',')} main=${afterTaskEnter.props['data-pm-main']} root=${toolsElement(afterTaskEnter)?.props.initialRoot}`)

    // Workspace jump: goBoard writes prefs and remounts the board on the saved workspace.
    uxPrefs.writeUiPrefs({ boardView: 'lanes', ganttZoom: 'compact', highlightCritical: false })
    const jumpPalette = await openPaletteViaButton()
    findAll(jumpPalette, node => node.props?.['data-pm-palette-item'] === 'ws:ws-1')[0].props.onClick()
    const afterWorkspaceJump = renderPanel()
    const afterWorkspacePrefs = uxPrefs.readUiPrefs()
    resetBoardTabState()
    setBoard({
      paused: false, timePaused: false,
      timePolicy: { defaultTimeoutMs: 0, defaultDeadlineAt: null, deadlineAt: null, pauseOnTimeout: true },
      time: { deadlineAt: null, deadlinePassed: false, remainingMs: null, overdue: [], timedOut: [] },
    }, { cards, edges })
    const jumpedBoard = renderBoardNow()
    check('K319', afterWorkspaceJump.props['data-pm-main'] === 'board'
      && findAll(afterWorkspaceJump, node => node.props?.['data-pm-palette'] === '1').length === 0
      && afterWorkspacePrefs.mainView === 'board' && afterWorkspacePrefs.workspaceId === 'ws-1'
      && jumpedBoard?.props?.['data-pm-board'] === 'ws-1'
      && findAll(jumpedBoard, node => node.props?.['data-pm-board-view'] === 'lanes')[0]?.props['aria-pressed'] === 'true'
      && findAll(jumpedBoard, node => node.props?.['data-pm-task-detail'] !== undefined).length === 0,
      `main=${afterWorkspaceJump.props['data-pm-main']} board=${jumpedBoard?.props?.['data-pm-board']} prefs=${JSON.stringify(afterWorkspacePrefs)}`)

    // Jumping to a queued task focuses its board card and expands its detail.
    const taskPalette = await openPaletteViaButton()
    findAll(taskPalette, node => node.props?.['data-pm-palette-item'] === `task:${B}`)[0].props.onClick()
    const afterTaskJump = renderPanel()
    resetBoardTabState()
    setBoard({
      paused: false, timePaused: false,
      timePolicy: { defaultTimeoutMs: 0, defaultDeadlineAt: null, deadlineAt: null, pauseOnTimeout: true },
      time: { deadlineAt: null, deadlinePassed: false, remainingMs: null, overdue: [], timedOut: [] },
    }, { cards, edges })
    const focusedBoard = renderBoardNow()
    check('K319b', afterTaskJump.props['data-pm-main'] === 'board'
      && findAll(focusedBoard, node => node.props?.['data-pm-task-detail'] === B).length === 1
      && findAll(focusedBoard, node => node.props?.['data-pm-task-detail'] !== undefined).length === 1
      && findAll(focusedBoard, node => node.props?.['data-pm-task-card'] === B).length === 1,
      `main=${afterTaskJump.props['data-pm-main']} details=${findAll(focusedBoard, node => node.props?.['data-pm-task-detail'] !== undefined).map(node => node.props['data-pm-task-detail']).join(',')}`)

    // Palette load failure is reported inline and the palette can still close.
    paletteFail = true
    const errorPalette = await openPaletteViaButton()
    const paletteError = findAll(errorPalette, node => node.props?.['data-pm-palette-error'] === '1')[0]
    findAll(errorPalette, node => node.props?.['data-pm-palette-input'] === '1')[0].props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
    check('K320', paletteError !== undefined && /UNAVAILABLE: palette offline/.test(textOf(paletteError))
      && findAll(renderPanel(), node => node.props?.['data-pm-palette'] === '1').length === 0,
      `error=${textOf(paletteError)}`)


    // ── Precision reformat: metrics, cleaned titles/IDs, five lanes, cards ──
    setBoard()
    const fmt = module.__test
    const tfmt = module.__test.translate
    const bSpend = fmt.budgetMetrics({ maxCost: 20, costUsed: 5.551295, maxFreshTokens: 20000000, freshTokensUsed: 10486922, costIncomplete: false, anyPriced: true }, tfmt)
    const bFree = fmt.budgetMetrics({ maxCost: 0, costUsed: 5.551295, maxFreshTokens: 0, freshTokensUsed: 10486922, costIncomplete: false, anyPriced: true }, tfmt)
    const bUnpriced = fmt.budgetMetrics({ maxCost: 10, costUsed: 0, costIncomplete: true, anyPriced: false }, tfmt)
    const bPartial = fmt.budgetMetrics({ maxCost: 10, costUsed: 1.234, costIncomplete: true, anyPriced: true }, tfmt)
    check('K321', fmt.formatMoney(5.551295) === '5.55' && fmt.formatMoney(0) === '0.00'
      && fmt.formatCompact(10486922) === '10.5M' && fmt.formatCompact(1200) === '1.2K' && fmt.formatCompact(999) === '999'
      && bSpend.costText === '$5.55 / $20.00' && bSpend.freshText === '10.5M new' && Math.abs(bSpend.ratio - 0.5243461) < 1e-6
      && bFree.costText === '$5.55 · no cap' && bFree.freshText === '10.5M new'
      && bUnpriced.allUnpriced === true && bUnpriced.priceText === 'Unpriced' && bUnpriced.costText === 'Unpriced / $10.00'
      && bPartial.allUnpriced === false && bPartial.costText === '$1.23* / $10.00'
      && !/5\.551295|10486922/.test([bSpend.costText, bSpend.freshText, bFree.costText].join('|')),
      `spend=${bSpend.costText}/${bSpend.freshText} free=${bFree.costText} unpriced=${bUnpriced.costText} partial=${bPartial.costText}`)

    check('K322', fmt.cleanTaskTitle({ goal: '请实现《蘑菇冒险 · Mushroom Quest》的关卡编辑器，并补齐地图导入、图层管理和触发器的全部细节' }) === '蘑菇冒险 · Mushroom Quest'
      && fmt.cleanTaskTitle({ title: '  Explicit   title ', goal: 'ignored goal' }) === 'Explicit title'
      && fmt.cleanTaskTitle({ goal: 'First sentence here. Second sentence should stay out of the title' }) === 'First sentence here'
      && fmt.cleanTaskTitle({ goal: '# Refactor the authentication API\n\nSecond paragraph' }) === 'Refactor the authentic…'
      && fmt.cleanTaskTitle({ goal: 'Build the onboarding checklist for teams with many details and a long tail' }) === 'Build the onboarding c…'
      && fmt.cleanTaskTitle({}) === tfmt('board.untitled')
      && fmt.shortIdOf('legacy:session-abc123def') === 'abc123'
      && fmt.shortIdOf('task-aaaa1111') === 'aaaa11'
      && fmt.shortIdOf('legacy:legacy-root-1') === 'legacy'
      && fmt.shortBranchOf({ worktree: { branch: 'pm/task-cccc3333' } }, tfmt) === 'task-cccc33'
      && fmt.shortBranchOf({}, tfmt) === tfmt('board.noIsolation')
      && fmt.stageTextOf({ column: 'running' }, tfmt) === 'Execute'
      && fmt.stageTextOf({ column: 'validating' }, tfmt) === 'Validate'
      && fmt.stageTextOf({ column: 'human_review' }, tfmt) === 'Human'
      && fmt.stageTextOf({ activeStage: 'ORCHESTRATE', column: 'running' }, tfmt) === 'Orchestrate'
      && fmt.stageTextOf({ column: 'backlog' }, tfmt) === 'Idle'
      && fmt.activeMembersOf({ sessionId: 's' }) === 1
      && fmt.activeMembersOf({ sessionId: 's', stageStates: { EXECUTE: { state: 'running' }, VALIDATE: { state: 'running' } } }) === 2
      && fmt.activeMembersOf({ activeMemberCount: 0, sessionId: 's' }) === 0
      && fmt.activeMembersOf({ sessionId: 's', merged: true }) === 0
      && fmt.conflictFilesOf({ worktree: { conflictFiles: ['a.ts', 'b.ts'] } }).join(',') === 'a.ts,b.ts'
      && fmt.cardSpendTextOf({ pipelineBudget: { costUsed: 1.234, freshTokensUsed: 2000 } }, tfmt) === '$1.23 · 2K'
      && fmt.cardSpendTextOf({ pipelineBudget: { costUsed: 0, freshTokensUsed: 0, costIncomplete: true } }, tfmt) === 'Unpriced'
      && fmt.cardSpendInfoOf({ pipelineBudget: { costUsed: 1.234, freshTokensUsed: 2000, cacheReadTokensUsed: 300, legacyTokensUsed: 40 } }, tfmt).tooltip === 'fresh 2K · cacheRead 300 · legacy 40'
      && /\.pmv2-board-cardtitle[^}]*line-clamp:\s*2/.test(boardCss)
      && /\.pmv2-board-col\b[^}]*overflow-y:\s*auto/.test(boardCss),
      `title=${fmt.cleanTaskTitle({ goal: 'Build the onboarding checklist for teams with many details and a long tail' })} id=${fmt.shortIdOf('legacy:session-abc123def')} md=${fmt.cleanTaskTitle({ goal: '# Refactor the authentication API\n\nSecond paragraph' })} spend=${fmt.cardSpendTextOf({ pipelineBudget: { costUsed: 1.234, freshTokensUsed: 2000 } }, tfmt)} unpriced=${fmt.cardSpendTextOf({ pipelineBudget: { costUsed: 0, freshTokensUsed: 0, costIncomplete: true } }, tfmt)} stage=${fmt.stageTextOf({ column: 'running' }, tfmt)} members=${fmt.activeMembersOf({ sessionId: 's', stageStates: { EXECUTE: { state: 'running' }, VALIDATE: { state: 'running' } } })}`)
    if (!module.__test.cleanTaskTitle) throw new Error('missing exported helpers')

    // Five full-height lanes: ready group lives inside backlog, archived folds.
    const laneFive = renderBoardNow()
    const laneCols = findAll(laneFive, node => node.props?.['data-pm-board-column'] !== undefined)
    const backlogLane = laneCols[0]
    const backlogCardOrder = findAll(backlogLane, node => node.props?.['data-pm-task-card'] !== undefined).map(node => node.props['data-pm-task-card'])
    check('K323', laneCols.length === 5
      && laneCols.map(node => node.props['data-pm-board-column']).join(',') === 'backlog,running,validating,human_review,archived'
      && laneCols.map(node => node.props['data-pm-board-count']).join(',') === '2,1,1,1,1'
      && findAll(backlogLane, node => node.props?.['data-pm-board-ready-group'] === '1').length === 1
      && backlogCardOrder.join(',') === `${B},${A}`
      && findAll(backlogLane, node => node.props?.['data-pm-board-promote'] === '1').length === 1,
      `cols=${laneCols.map(node => node.props['data-pm-board-column']).join(',')} order=${backlogCardOrder.join(',')}`)
    findAll(backlogLane, node => node.props?.['data-pm-board-promote'] === '1')[0].props.onClick({ stopPropagation() {} })
    await flush()
    check('K323b', boardCalls.some(call => call.body.args?.action === 'promote_ready' && call.body.args?.uri === 'pm://dsh/workspace_board/ws-1')
      && /Ready tasks promoted\./.test(textOf(renderBoardNow())),
      `promote=${JSON.stringify(boardCalls.map(call => call.body.args?.action))}`)
    boardCalls.length = 0
    findAll(laneFive, node => node.props?.['data-pm-board-fold'] === '1')[0].props.onClick({ stopPropagation() {} })
    const foldedLane = renderBoardNow()
    const foldedArchived = findAll(foldedLane, node => node.props?.['data-pm-board-column'] === 'archived')[0]
    check('K323c', foldedArchived.props['data-pm-board-folded'] === 'true'
      && findAll(foldedLane, node => node.props?.['data-pm-board-unfold'] !== undefined).length === 1
      && findAll(foldedLane, node => node.props?.['data-pm-task-card'] === E).length === 0
      && uxPrefs.readUiPrefs().archivedOpen === false,
      `folded=${foldedArchived?.props['data-pm-board-folded']} pref=${JSON.stringify(uxPrefs.readUiPrefs())}`)
    findAll(foldedLane, node => node.props?.['data-pm-board-unfold'] !== undefined)[0].props.onClick({ stopPropagation() {} })
    const unfoldedLane = renderBoardNow()
    check('K323d', findAll(unfoldedLane, node => node.props?.['data-pm-task-card'] === E).length === 1
      && findAll(unfoldedLane, node => node.props?.['data-pm-board-column'] === 'archived')[0].props['data-pm-board-folded'] === undefined
      && uxPrefs.readUiPrefs().archivedOpen === true,
      'archived lane unfolds again and persists the preference')
    setBoard({}, { cards: [], edges: [] })
    resetBoardTabState()
    const emptyLane = renderBoardNow()
    const emptyCols = findAll(emptyLane, node => node.props?.['data-pm-board-column'] !== undefined)
    check('K323e', findAll(emptyLane, node => node.props?.['data-pm-board-addslot'] === '1').length === 1
      && emptyCols.length === 5
      && findAll(emptyLane, node => node.props?.['data-pm-board-empty'] !== undefined).length === 3
      && findAll(emptyLane, node => node.props?.['data-pm-board-column'] === 'archived')[0].props['data-pm-board-folded'] === 'true'
      && /»\s*0/.test(textOf(findAll(emptyLane, node => node.props?.['data-pm-board-column'] === 'archived')[0]))
      && !/(^|\s)—(\s|$)/.test(textOf(emptyCols[1])),
      `empty=${JSON.stringify(textOf(emptyLane).slice(0, 160))}`)
    setBoard()

    // Four-layer card: short ID/legacy tag, branch, active members+stage, spend,
    // dep/blocking counters, reserved DAG ports, and transient X-ray highlight.
    const cardLayers = renderBoardNow()
    const cCard = cardNode(cardLayers, C)
    const aCard = cardNode(cardLayers, A)
    const legCard = cardNode(cardLayers, LEG)
    check('K324', findAll(cCard, node => node.props?.['data-pm-port'] !== undefined).length === 2
      && findAll(cCard, node => node.props?.['data-pm-port'] === 'in' || node.props?.['data-pm-port'] === 'out').map(node => node.props['data-pm-port']).join(',') === 'in,out'
      && /#cccc33/.test(textOf(cCard))
      && /task-cccc33/.test(textOf(cCard)) && /Execute · 1 active/.test(textOf(cCard))
      && /\$1\.24 · 1\.2K/.test(textOf(cCard)) && !/1\.2K new/.test(textOf(cCard))
      && findAll(cCard, node => node.props?.['data-pm-task-deps'] === '1')[0]?.props.title === 'Dep 1'
      && findAll(aCard, node => node.props?.['data-pm-task-blocking'] === '1')[0]?.props.title === 'Blocks 1'
      && /←1/.test(textOf(cCard)) && /1→/.test(textOf(aCard))
      && !/←|→/.test(textOf(cardNode(cardLayers, B)))
      && /#aaaa11/.test(textOf(aCard))
      && /#legacy/.test(textOf(legCard)) && /Legacy/.test(textOf(legCard)),
      `C=${textOf(cCard)} A=${textOf(aCard)} LEG=${textOf(legCard)}`)
    cCard.props.onMouseEnter()
    const xrayView = renderBoardNow()
    const xrayA = cardNode(xrayView, A), xrayB = cardNode(xrayView, B), xrayC = cardNode(xrayView, C)
    check('K324b', xrayA.props['data-pm-xray'] === 'linked' && xrayC.props['data-pm-xray'] === 'linked'
      && xrayB.props['data-pm-xray'] === 'dim'
      && /pmv2-board-card--dim/.test(String(xrayB.props.className))
      && findAll(xrayView, node => node.props?.['data-pm-edge'] === 'edge-1')[0].props['data-pm-edge-xray'] === 'linked',
      'X-ray highlights the connected chain')
    cardNode(renderBoardNow(), C).props.onMouseLeave()
    const idleView = renderBoardNow()
    check('K324c', cardNode(idleView, A).props['data-pm-xray'] === 'idle'
      && cardNode(idleView, B).props['data-pm-xray'] === 'idle'
      && findAll(idleView, node => node.props?.['data-pm-edge'] === 'edge-1')[0].props['data-pm-edge-xray'] === 'idle',
      'X-ray clears on leave')

    // Shared-fallback acceptance reads Confirm archive; conflicts turn the
    // review primary red and open the conflict drawer.
    const sharedD = card(D, { column: 'human_review', title: 'Review lane', sessionId: 's-val', rootSessionId: 's-val', validation: { verdict: 'pass' }, worktree: { mode: 'shared_fallback', branch: '', status: 'clean' }, validateContract: { output: 'token endpoint', acceptance: 'POST /login 200' } })
    setBoard({}, { cards: cards.map(entry => entry.status.taskId === D ? sharedD : entry) })
    const sharedView = renderBoardNow()
    const sharedPrimary = findAll(cardNode(sharedView, D), node => node.props?.['data-pm-card-action'] === 'accept_and_merge')[0]
    check('K325', sharedPrimary !== undefined && textOf(sharedPrimary) === 'Confirm archive'
      && /No isolation/.test(textOf(cardNode(sharedView, D))),
      `primary=${textOf(sharedPrimary)} card=${textOf(cardNode(sharedView, D))}`)
    const conflictD = card(D, { column: 'human_review', title: 'Review lane', sessionId: 's-val', rootSessionId: 's-val', validation: { verdict: 'pass' }, worktree: { mode: 'worktree', branch: 'pm/task-dddd4444', status: 'conflict', conflictFiles: ['src/app.ts', 'README.md'] }, validateContract: { output: 'token endpoint', acceptance: 'POST /login 200' } })
    setBoard({}, { cards: cards.map(entry => entry.status.taskId === D ? conflictD : entry) })
    const conflictView = renderBoardNow()
    const conflictCard = cardNode(conflictView, D)
    const conflictPrimary = findAll(conflictCard, node => node.props?.['data-pm-card-action'] === 'open_conflict')[0]
    check('K325b', conflictPrimary !== undefined && textOf(conflictPrimary) === 'View conflicts (2 files)'
      && /pmv2-board-cardprimary--conflict/.test(String(conflictPrimary.props.className))
      && findAll(conflictCard, node => node.props?.['data-pm-card-action'] === 'accept_and_merge').length === 0
      && findAll(conflictCard, node => node.props?.['data-pm-task-conflict'] === '1').length === 2
      && findAll(conflictCard, node => node.props?.['data-pm-task-conflict-files'] === 'src/app.ts\nREADME.md').length === 1,
      `primary=${textOf(conflictPrimary)} card=${textOf(conflictCard)}`)
    conflictPrimary.props.onClick({ stopPropagation() {} })
    const conflictDrawer = findAll(renderBoardNow(), node => node.props?.['data-pm-conflict-drawer'] === D)[0]
    check('K325c', conflictDrawer !== undefined
      && findAll(conflictDrawer, node => node.props?.['data-pm-conflict-file'] !== undefined).map(node => node.props['data-pm-conflict-file']).join(',') === 'src/app.ts,README.md'
      && /Resolve these files in the task worktree/.test(textOf(conflictDrawer)),
      `drawer=${textOf(conflictDrawer)}`)
    findAll(conflictDrawer, node => node.props?.['data-pm-conflict-close'] !== undefined)[0].props.onClick()
    setBoard()

    // Overflow menu: archive and terminate both need a second confirmation.
    const openMenu = id => {
      findAll(renderBoardNow(), node => node.props?.['data-pm-card-menu-toggle'] === id)[0].props.onClick({ stopPropagation() {} })
      return renderBoardNow()
    }
    boardCalls.length = 0
    let menuView = openMenu(C)
    findAll(cardNode(menuView, C), node => node.props?.['data-pm-card-action'] === 'archive')[0].props.onClick({ stopPropagation() {} })
    const armedArchive = renderBoardNow()
    const armedArchiveBtn = findAll(cardNode(armedArchive, C), node => node.props?.['data-pm-card-action'] === 'archive')[0]
    const archiveArmedOk = boardCalls.length === 0 && armedArchiveBtn.props['data-pm-card-action-armed'] === 'true' && /Confirm archive/.test(textOf(armedArchiveBtn))
    armedArchiveBtn.props.onClick({ stopPropagation() {} })
    await flush()
    const archiveCall = boardCalls.at(-1)?.body
    check('K326', archiveArmedOk && archiveCall.verb === 'invoke'
      && archiveCall.args.uri === `pm://dsh/task_card/${C}` && archiveCall.args.action === 'archive'
      && /Task archived\./.test(textOf(renderBoardNow())),
      `armed=${archiveArmedOk} call=${JSON.stringify(archiveCall?.args)}`)
    boardCalls.length = 0
    menuView = openMenu(C)
    findAll(cardNode(menuView, C), node => node.props?.['data-pm-card-action'] === 'terminate')[0].props.onClick({ stopPropagation() {} })
    const armedTerm = renderBoardNow()
    const armedTermBtn = findAll(cardNode(armedTerm, C), node => node.props?.['data-pm-card-action'] === 'terminate')[0]
    const termArmedOk = boardCalls.length === 0 && armedTermBtn.props['data-pm-card-action-armed'] === 'true' && /Confirm terminate/.test(textOf(armedTermBtn))
    armedTermBtn.props.onClick({ stopPropagation() {} })
    await flush()
    const termCall = boardCalls.at(-1)?.body
    check('K326b', termArmedOk && termCall.verb === 'invoke'
      && termCall.args.uri === `pm://dsh/task_card/${C}` && termCall.args.action === 'terminate'
      && /Task terminated\./.test(textOf(renderBoardNow())),
      `armed=${termArmedOk} call=${JSON.stringify(termCall?.args)}`)
    boardCalls.length = 0

    // Draft drawer edits title/goal and dependencies, saves, starts, and validates.
    cardNode(renderBoardNow(), A).props.onClick({ stopPropagation() {} })
    let draftEdit = renderBoardNow()
    findAll(draftEdit, node => node.props?.['data-pm-draft-input'] === 'title')[0].props.onChange({ target: { value: 'Auth API endpoints' } })
    draftEdit = renderBoardNow()
    findAll(draftEdit, node => node.props?.['data-pm-draft-input'] === 'goal')[0].props.onChange({ target: { value: 'POST /login returns signed tokens' } })
    draftEdit = renderBoardNow()
    findAll(draftEdit, node => node.props?.['data-pm-draft-dep'] === B)[0].props.onChange({ target: { checked: true } })
    draftEdit = renderBoardNow()
    boardCalls.length = 0
    findAll(draftEdit, node => node.props?.['data-pm-draft-save'] !== undefined)[0].props.onClick()
    await flush()
    const draftUpdate = boardCalls.find(call => call.body.verb === 'update')?.body
    const draftEdge = boardCalls.find(call => call.body.verb === 'create' && call.body.args?.kind === 'dsh/task_edge')?.body
    check('K327', draftUpdate?.args?.uri === `pm://dsh/task_card/${A}`
      && draftUpdate?.args?.spec?.title === 'Auth API endpoints'
      && draftUpdate?.args?.spec?.goal === 'POST /login returns signed tokens'
      && draftUpdate?.args?.spec?.priority === 7 && draftUpdate?.args?.spec?.template === 'coding'
      && draftEdge?.args?.spec?.workspaceId === 'ws-1'
      && draftEdge?.args?.spec?.fromTaskId === B && draftEdge?.args?.spec?.toTaskId === A
      && /Task draft saved\./.test(textOf(renderBoardNow())),
      `update=${JSON.stringify(draftUpdate?.args)} edge=${JSON.stringify(draftEdge?.args)} note=${textOf(renderBoardNow()).slice(0, 150)}`)
    cardNode(renderBoardNow(), A).props.onClick({ stopPropagation() {} })
    draftEdit = renderBoardNow()
    findAll(draftEdit, node => node.props?.['data-pm-draft-start'] !== undefined)[0].props.onClick()
    await flush()
    const draftStart = boardCalls.at(-1)?.body
    check('K327b', draftStart.verb === 'invoke' && draftStart.args.uri === `pm://dsh/task_card/${A}` && draftStart.args.action === 'start'
      && /Task started\./.test(textOf(renderBoardNow()))
      && findAll(renderBoardNow(), node => node.props?.['data-pm-draft-drawer'] !== undefined).length === 0,
      `start=${JSON.stringify(draftStart?.args)} drawer=${findAll(renderBoardNow(), node => node.props?.['data-pm-draft-drawer'] !== undefined).length}`)
    cardNode(renderBoardNow(), A).props.onClick({ stopPropagation() {} })
    draftEdit = renderBoardNow()
    findAll(draftEdit, node => node.props?.['data-pm-draft-input'] === 'title')[0].props.onChange({ target: { value: '   ' } })
    draftEdit = renderBoardNow()
    boardCalls.length = 0
    findAll(draftEdit, node => node.props?.['data-pm-draft-save'] !== undefined)[0].props.onClick()
    await flush()
    draftEdit = renderBoardNow()
    const draftError = findAll(draftEdit, node => node.props?.['data-pm-draft-error'] !== undefined)[0]
    check('K327c', boardCalls.length === 0 && draftError !== undefined && /Title and goal are required\./.test(textOf(draftError)),
      `error=${textOf(draftError)} calls=${boardCalls.length}`)
    draftEdit.props.onKeyDown({ key: 'Escape', target: { tagName: 'DIV' }, preventDefault() {}, stopPropagation() {} })
    setBoard()

    // Budget capsule opens the cost drawer with spent/cap separation and saves caps.
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-budget-capsule'] === '1')[0].props.onClick()
    const capView = renderBoardNow()
    const budgetDrawer = findAll(capView, node => node.props?.['data-pm-budget-drawer'] === '1')[0]
    const budgetInput = key => findAll(capView, node => node.props?.['data-pm-budget-input'] === key)[0]
    check('K328', budgetDrawer !== undefined
      && /Workspace cost & budget/.test(textOf(budgetDrawer))
      && findAll(budgetDrawer, node => node.props?.['data-pm-budget-spent'] === '1')[0]?.children?.[0] === '$0.50'
      && findAll(budgetDrawer, node => node.props?.['data-pm-budget-cap'] === '1')[0]?.children?.[0] === '$2.00'
      && findAll(budgetDrawer, node => node.props?.['data-pm-budget-fresh-cap'] === '1')[0]?.children?.[0] === '10K'
      && budgetInput('maxCost').props.value === '2' && budgetInput('maxFreshTokens').props.value === '10000'
      && /Inherited defaults/.test(textOf(budgetDrawer)) && /coding/.test(textOf(budgetDrawer)),
      `drawer=${textOf(budgetDrawer)} inputs=${budgetInput('maxCost')?.props.value}/${budgetInput('maxFreshTokens')?.props.value}`)
    budgetInput('maxCost').props.onChange({ target: { value: '5.5' } })
    const editedBudget = renderBoardNow()
    findAll(editedBudget, node => node.props?.['data-pm-budget-save'] === '1')[0].props.onClick()
    await flush()
    const budgetCall = boardCalls.at(-1)?.body
    const budgetAfter = renderBoardNow()
    check('K328b', budgetCall.verb === 'invoke' && budgetCall.args.uri === 'pm://dsh/workspace_board/ws-1'
      && budgetCall.args.action === 'configure'
      && budgetCall.args.args.workspaceBudget.maxCost === 5.5 && budgetCall.args.args.workspaceBudget.maxFreshTokens === 10000
      && /Budget updated\./.test(textOf(budgetAfter))
      && findAll(budgetAfter, node => node.props?.['data-pm-budget-drawer'] !== undefined).length === 0,
      `call=${JSON.stringify(budgetCall?.args)}`)

    // V3 card: compact badge row, stage progress, footer identity/ledger,
    // permanent edges show a faint port, agnostic card has no dep count row.
    setBoard()
    const v3 = renderBoardNow()
    const v3c = cardNode(v3, C)
    const v3a = cardNode(v3, A)
    const v3b = cardNode(v3, B)
    const v3e = cardNode(v3, E)
    const portOf = (card, side) => findAll(card, node => node.props?.['data-port'] === side && node.props?.['data-pm-port-task'] !== undefined)[0]
    const segStates = findAll(v3c, node => node.props?.['data-pm-task-stage-seg'] !== undefined).map(node => node.props['data-pm-task-stage-state'])
    const retiredSegs = findAll(v3e, node => node.props?.['data-pm-task-stage-seg'] !== undefined).map(node => node.props['data-pm-task-stage-state'])
    check('K329', portOf(v3c, 'in')?.props['data-pm-port-state'] === 'edge'
      && portOf(v3c, 'out')?.props['data-pm-port-state'] === 'none'
      && portOf(v3a, 'out')?.props['data-pm-port-state'] === 'edge'
      && portOf(v3b, 'in')?.props['data-pm-port-state'] === 'none'
      && segStates.join(',') === 'done,active,future,future'
      && retiredSegs.join(',') === 'done,done,done,done'
      && findAll(v3e, node => /pmv2-board-statuslight--done/.test(String(node.props?.className))).length === 1
      && findAll(v3c, node => node.props?.['data-pm-task-spend-cost'] === '1').length === 1
      && findAll(v3b, node => node.props?.['data-pm-task-spend'] !== undefined).length === 0
      && findAll(v3c, node => node.props?.['data-pm-card-actions'] !== undefined).length === 0
      && findAll(v3a, node => node.props?.['data-pm-card-actions'] !== undefined).length === 1,
      `ports=${portOf(v3c, 'in')?.props['data-pm-port-state']}/${portOf(v3c, 'out')?.props['data-pm-port-state']} segs=${segStates.join(',')} retired=${retiredSegs.join(',')}`)

    // Hovering a card for 400ms reveals the full goal in a tooltip; leaving clears it.
    cardNode(renderBoardNow(), C).props.onMouseEnter()
    drainTimers()
    const tipView = renderBoardNow()
    const tooltip = findAll(tipView, node => node.props?.['data-pm-card-tooltip'] === C)[0]
    check('K329b', tooltip !== undefined && textOf(tooltip) === 'Goal of task-cccc3333'
      && findAll(tipView, node => node.props?.['data-pm-card-goal'] === 'Goal of task-cccc3333').length >= 1,
      `tip=${textOf(tooltip)}`)
    cardNode(renderBoardNow(), C).props.onMouseLeave()
    check('K329c', findAll(renderBoardNow(), node => node.props?.['data-pm-card-tooltip'] !== undefined).length === 0,
      'tooltip clears on leave')

    // Dragging an output port onto a compatible card creates dsh/task_edge; a
    // cyclic target is refused without a write.
    boardCalls.length = 0
    const outPort = portOf(cardNode(renderBoardNow(), C), 'out')
    outPort.props.onDragStart({ stopPropagation() {}, dataTransfer: { setData() {} } })
    const draggedView = renderBoardNow()
    const dropTarget = cardNode(draggedView, D)
    check('K329d', cardNode(draggedView, C).props['data-pm-drag-state'] === 'source'
      && cardNode(draggedView, D).props['data-pm-drag-state'] === 'valid',
      `drag=${cardNode(draggedView, C).props['data-pm-drag-state']}/${cardNode(draggedView, D).props['data-pm-drag-state']}`)
    dropTarget.props.onDrop({ preventDefault() {}, stopPropagation() {}, dataTransfer: { getData: () => C } })
    await flush()
    const portEdge = boardCalls.find(call => call.body.verb === 'create' && call.body.args?.kind === 'dsh/task_edge')?.body
    check('K329e', portEdge?.args?.spec?.fromTaskId === C && portEdge?.args?.spec?.toTaskId === D
      && portEdge?.args?.spec?.workspaceId === 'ws-1',
      `edge=${JSON.stringify(portEdge?.args)}`)
    boardCalls.length = 0
    portOf(cardNode(renderBoardNow(), C), 'out').props.onDragStart({ stopPropagation() {}, dataTransfer: { setData() {} } })
    const cycleView = renderBoardNow()
    check('K329f', cardNode(cycleView, A).props['data-pm-drag-state'] === 'invalid',
      `cycle=${cardNode(cycleView, A).props['data-pm-drag-state']}`)
    cardNode(cycleView, A).props.onDrop({ preventDefault() {}, stopPropagation() {}, dataTransfer: { getData: () => C } })
    await flush()
    check('K329g', boardCalls.length === 0, `cycles=${boardCalls.length}`)

    // Gantt rows keep 10px top spacing and compress labels to 36px cards.
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-view'] === 'gantt')[0].props.onClick({ stopPropagation() {} })
    const ganttV3 = renderBoardNow()
    const rowC = findAll(ganttV3, node => node.props?.['data-pm-gantt-row'] === C)[0]
    check('K330', new RegExp('\\.pmv2-gantt-row\\b[^}]*padding-top:\\s*10px').test(boardCss)
      && new RegExp('\\.pmv2-gantt-label\\b[^}]*height:\\s*36px').test(boardCss)
      && rowC?.props?.style?.height === 46
      && findAll(ganttV3, node => node.props?.['data-pm-gantt-row'] === A).length === 1,
      `rowH=${rowC?.props?.style?.height}`)
    const rowD = findAll(ganttV3, node => node.props?.['data-pm-gantt-row'] === D)[0]
    const rowE = findAll(ganttV3, node => node.props?.['data-pm-gantt-row'] === E)[0]
    const ganttSegs = findAll(rowC, node => node.props?.['data-pm-task-stage-seg'] !== undefined).map(node => node.props['data-pm-task-stage-state'])
    check('K331', ganttSegs.join(',') === 'done,active,future,future'
      && findAll(rowC, node => node.props?.['data-pm-gantt-statuslight'] === 'running').length === 1
      && findAll(rowC, node => node.props?.['data-pm-gantt-branch'] === 'pm/task-cccc3333').length === 1
      && /task-cccc33/.test(textOf(rowC))
      && findAll(rowC, node => node.props?.['data-pm-gantt-progress'] === '1').length === 1
      && findAll(rowC, node => node.props?.['data-pm-gantt-spend-cost'] === '1').length === 1
      && !/新增| new/.test(textOf(rowC))
      && findAll(rowD, node => node.props?.['data-pm-gantt-no-isolation'] === 'true').length === 1
      && /No isolation/.test(textOf(rowD))
      && /pmv2-board-badge--warn/.test(String(findAll(rowD, node => node.props?.['data-pm-gantt-branch'] !== undefined)[0]?.props?.className))
      && findAll(rowE, node => node.props?.['data-pm-gantt-statuslight'] === 'archived').length === 1
      && /✓/.test(textOf(rowE))
      && new RegExp('\\.pmv2-gantt-dot--running\\b[^}]*background:\\s*rgb\\(107, 115, 232\\)').test(boardCss)
      && new RegExp('\\.pmv2-gantt-seg--execute\\b[^}]*background:\\s*rgb\\(56, 189, 248\\)').test(boardCss)
      && new RegExp('\\.pmv2-gantt-seg--validate\\b[^}]*background:\\s*rgb\\(52, 211, 153\\)').test(boardCss)
      && new RegExp('\\.pmv2-gantt-seg--human\\b[^}]*background:\\s*rgb\\(251, 191, 36\\)').test(boardCss),
      `segs=${ganttSegs.join(',')} rowC=${textOf(rowC).slice(0, 180)} rowD=${textOf(rowD).slice(0, 120)}`)
    const legCard331 = cardNode(v3, LEG)
    check('K331b', findAll(v3c, node => node.props?.['data-pm-card-actions'] !== undefined).length === 0
      && findAll(legCard331, node => node.props?.['data-pm-card-actions'] !== undefined).length === 0
      && findAll(v3e, node => node.props?.['data-pm-card-actions'] !== undefined).length === 0
      && findAll(v3, node => node.props?.['data-pm-icon'] === 'more').length >= 1
      && findAll(cardNode(v3, C), node => node.props?.['data-pm-icon'] === 'more')[0]?.children?.flat?.().length === 3
      && findAll(legCard331, node => node.props?.['data-pm-legacy-tag'] === '1').length === 1
      && /pmv2-board-legacytext/.test(String(findAll(legCard331, node => node.props?.['data-pm-legacy-tag'] === '1')[0]?.props?.className))
      && !/pmv2-board-legacytag/.test(String(findAll(legCard331, node => node.props?.['data-pm-legacy-tag'] === '1')[0]?.props?.className))
      && findAll(v3b, node => node.props?.['data-pm-task-deps'] !== undefined || node.props?.['data-pm-task-blocking'] !== undefined || node.props?.['data-pm-task-depcounts'] !== undefined).length === 0,
      `actions=${findAll(v3c, node => node.props?.['data-pm-card-actions'] !== undefined).length}/${findAll(legCard331, node => node.props?.['data-pm-card-actions'] !== undefined).length}/${findAll(v3e, node => node.props?.['data-pm-card-actions'] !== undefined).length}`)
    check('K331c', new RegExp('\\.pmv2-board-card\\s*\\{[^}]*padding:\\s*12px 14px').test(boardCss)
      && new RegExp('\\.pmv2-board-card\\s*\\{[^}]*gap:\\s*10px').test(boardCss)
      && new RegExp('\\.pmv2-board-card:hover\\b[^}]*transform:\\s*translateY\\(-1px\\)').test(boardCss)
      && new RegExp('\\.pmv2-board-card\\[data-pm-column="archived"\\]\\s*\\{[^}]*opacity:\\s*0\\.65').test(boardCss)
      && new RegExp('\\.pmv2-board-card--conflict\\s*\\{[^}]*border-color:\\s*rgba\\(248, 113, 113, 0\\.45\\)').test(boardCss)
      && new RegExp('\\.pmv2-board-card\\[data-pm-column\\]\\.pmv2-board-card--xray\\s*\\{[^}]*border-color:\\s*rgba\\(129, 140, 248, 0\\.75\\)').test(boardCss)
      && new RegExp('\\.pmv2-board-card--dim\\s*\\{[^}]*opacity:\\s*0\\.35').test(boardCss),
      'card surface tokens are in the board stylesheet')
    findAll(ganttV3, node => node.props?.['data-pm-board-view'] === 'lanes')[0].props.onClick({ stopPropagation() {} })

    // A failed orchestrator turn converges the plan to `failed`: the banner
    // carries the provider error and offers a one-click retry on the last goal.
    setBoard({
      plan: { planId: 'plan-9', status: 'failed', goal: 'Ship OAuth', taskIds: [], edgeIds: [], taskCount: 0, edgeCount: 0 },
      metaOrchestrator: {
        sessionId: 's-orch', bound: true, status: 'error',
        model: { provider: 'open', model: 'v4', source: 'default' }, overrideModel: null,
        lastGoal: 'Ship OAuth', lastRequestAt: '2026-01-01T00:00:00.000Z',
        lastError: '429: usage limit reached (monthly, resets in 2h)',
      },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    const failedPlanView = renderBoardNow()
    const failedBanner = findAll(failedPlanView, node => node.props?.['data-pm-board-plan'] === 'failed')[0]
    check('K332', failedBanner !== undefined
      && /Orchestrator failed: 429: usage limit reached/.test(textOf(failedBanner))
      && findAll(failedBanner, node => node.props?.['data-pm-board-plan-retry'] !== undefined).length === 1
      && findAll(failedBanner, node => node.props?.['data-pm-board-approve'] !== undefined).length === 0,
      `banner=${textOf(failedBanner)}`)
    boardCalls.length = 0
    findAll(renderBoardNow(), node => node.props?.['data-pm-board-plan-retry'] !== undefined)[0].props.onClick()
    await flush()
    const retryPlanCall = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'request_plan')?.body
    check('K332b', retryPlanCall?.args?.uri === 'pm://dsh/workspace_board/ws-1'
      && retryPlanCall?.args?.args?.goal === 'Ship OAuth',
      `retry=${JSON.stringify(retryPlanCall?.args)}`)
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-open'] !== undefined)[0].props.onClick()
    const failedOrch = renderBoardNow()
    const errorChip = findAll(failedOrch, node => node.props?.['data-pm-orchestrator-status'] === 'error')[0]
    check('K332c', errorChip !== undefined && /Error/.test(textOf(errorChip))
      && findAll(failedOrch, node => node.props?.['data-pm-orchestrator-plan-retry'] !== undefined).length === 1
      && /429: usage limit reached/.test(textOf(findAll(failedOrch, node => node.props?.['data-pm-orchestrator-drawer'] !== undefined)[0])),
      `chip=${textOf(errorChip)}`)
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-close'] !== undefined)[0].props.onClick()

    // Planning feedback: elapsed seconds, the plan goal chip, the label-based
    // critical path and in-drawer approval while the banner is occluded.
    const planningSince = new Date(Date.now() - 65000).toISOString()
    setBoard({
      plan: { planId: 'plan-p', status: 'planning', goal: 'Ship OAuth', taskIds: [], edgeIds: [], requestedAt: planningSince },
      metaOrchestrator: {
        sessionId: 's-orch', bound: true, status: 'planning', planningSince,
        model: { provider: 'open', model: 'v4', source: 'default' }, overrideModel: null,
        lastGoal: 'Ship OAuth', lastRequestAt: planningSince, lastError: '',
      },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    const planningView = renderBoardNow()
    const planningBanner = findAll(planningView, node => node.props?.['data-pm-board-plan'] === 'planning')[0]
    const planGoalChip = findAll(planningView, node => node.props?.['data-pm-board-plan-goal'] !== undefined)[0]
    const planningChip = findAll(planningView, node => node.props?.['data-pm-board-goal'] === 'planning')[0]
    const planningClock = findAll(planningView, node => node.props?.['data-pm-board-planning'] !== undefined)[0]
    check('K334', planningBanner !== undefined
      && /waiting for the plan · \d+s/.test(textOf(planningBanner))
      && planGoalChip !== undefined && /Ship OAuth/.test(textOf(planGoalChip))
      && planningChip !== undefined && /Ship OAuth/.test(textOf(planningChip))
      && planningClock !== undefined && /6[0-9]s/.test(textOf(planningClock)),
      `banner=${textOf(planningBanner)} chip=${textOf(planningChip)} clock=${textOf(planningClock)}`)
    setBoard({
      plan: { planId: 'plan-a', status: 'pending', goal: 'Ship OAuth', taskIds: [A, C], edgeIds: ['edge-1'], summary: { criticalPathLabels: ['Prep API', 'Wire UI'] } },
      metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'running', model: { provider: 'open', model: 'v4', source: 'default' }, lastGoal: 'Ship OAuth', lastError: null },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    const labelView = renderBoardNow()
    const planSummaryChip = findAll(labelView, node => node.props?.['data-pm-board-plan-summary'] !== undefined)[0]
    check('K334b', planSummaryChip !== undefined && /Prep API → Wire UI/.test(textOf(planSummaryChip))
      && !/Build auth API/.test(textOf(planSummaryChip)),
      `summary=${textOf(planSummaryChip)}`)
    const setGoalChip = findAll(labelView, node => node.props?.['data-pm-board-goal'] === 'set')[0]
    check('K335', setGoalChip !== undefined && /Ship OAuth/.test(textOf(setGoalChip))
      && setGoalChip.props.title !== undefined && /Ship OAuth/.test(setGoalChip.props.title),
      `goal=${textOf(setGoalChip)}`)
    setBoard({
      plan: '',
      metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'idle', model: null, lastGoal: '', lastError: null },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    const emptyGoalChip = findAll(renderBoardNow(), node => node.props?.['data-pm-board-goal'] === 'empty')[0]
    check('K335b', emptyGoalChip !== undefined && /No goal yet/.test(textOf(emptyGoalChip)),
      `empty=${textOf(emptyGoalChip)}`)
    setBoard({
      plan: { planId: 'plan-p', status: 'planning', goal: 'Ship OAuth', taskIds: [], edgeIds: [], requestedAt: planningSince },
      metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'planning', planningSince, model: null, lastGoal: 'Ship OAuth', lastRequestAt: planningSince, lastError: '' },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-open'] !== undefined)[0].props.onClick()
    const planningDrawer = findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-drawer'] !== undefined)[0]
    const drawerProgress = findAll(planningDrawer, node => node.props?.['data-pm-orchestrator-progress'] !== undefined)[0]
    const drawerSubmit = findAll(planningDrawer, node => node.props?.['data-pm-orchestrator-submit'] !== undefined)[0]
    check('K336', drawerProgress !== undefined && /waiting for the plan/.test(textOf(drawerProgress))
      && drawerSubmit !== undefined && drawerSubmit.props.disabled === false && /Replace plan/.test(textOf(drawerSubmit)),
      `progress=${textOf(drawerProgress)} submit=${textOf(drawerSubmit)} disabled=${drawerSubmit?.props?.disabled}`)
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-close'] !== undefined)[0].props.onClick()
    setBoard({
      plan: { planId: 'plan-a', status: 'pending', goal: 'Ship OAuth', taskIds: [A, C], edgeIds: ['edge-1'], summary: { criticalPathLabels: ['Prep API', 'Wire UI'] } },
      metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'running', model: null, lastGoal: 'Ship OAuth', lastError: null },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-open'] !== undefined)[0].props.onClick()
    const pendingDrawer = renderBoardNow()
    const drawerApprove = findAll(pendingDrawer, node => node.props?.['data-pm-orchestrator-approve'] !== undefined)[0]
    const drawerDismiss = findAll(pendingDrawer, node => node.props?.['data-pm-orchestrator-dismiss'] !== undefined)[0]
    check('K336b', drawerApprove !== undefined && drawerDismiss !== undefined,
      `approve=${drawerApprove !== undefined} dismiss=${drawerDismiss !== undefined}`)
    boardCalls.length = 0
    drawerApprove.props.onClick()
    await flush()
    const drawerApproveCall = boardCalls.find(call => call.body.verb === 'invoke' && call.body.args.action === 'approve_plan')?.body
    check('K336c', drawerApproveCall !== undefined && drawerApproveCall.args.uri === 'pm://dsh/workspace_board/ws-1'
      && JSON.stringify(drawerApproveCall.args.args) === '{}',
      `call=${JSON.stringify(drawerApproveCall?.args)}`)
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-close'] !== undefined)[0].props.onClick()
    setBoard({
      plan: '',
      metaOrchestrator: { sessionId: 's-orch', bound: true, status: 'running', model: { provider: 'open', model: 'v4', reasoningEffort: 'high', source: 'override' }, overrideModel: { provider: 'open', model: 'v4', reasoningEffort: 'high' }, lastGoal: 'Ship OAuth', lastError: null },
      orchestratorEvents: [],
    }, { cards: ganttCards })
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-open'] !== undefined)[0].props.onClick()
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-model-select'] !== undefined)[0].props.onChange({ target: { value: 'p::m' } })
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-close'] !== undefined)[0].props.onClick()
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-open'] !== undefined)[0].props.onClick()
    const reseededModel = findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-model-select'] !== undefined)[0]
    check('K337', reseededModel !== undefined && reseededModel.props.value === 'open::v4',
      `reseeded=${reseededModel?.props?.value}`)
    findAll(renderBoardNow(), node => node.props?.['data-pm-orchestrator-close'] !== undefined)[0].props.onClick()

    uxPrefs.resetUiPrefs()
    if (uxStorageDescriptor === undefined) delete globalThis.localStorage
    else Object.defineProperty(globalThis, 'localStorage', uxStorageDescriptor)

    // Restore the pipeline main view and the recording channel for later blocks.
    showPanel(ctx, 'tools')
    if (boardElementOf(renderPanel()) !== undefined) renderPanel()
    globalThis.fetch = previousBoardFetch
  }

  // ── FLIP mechanics (pure function, fake nodes) ────────────────────────────
  {
    const { flipCards, motionAllowed } = module.__test
    const animateCalls = []
    const node = (left, top, withAnimate = true) => ({
      getBoundingClientRect: () => ({ left, top }),
      ...withAnimate ? { animate(keyframes, options) { animateCalls.push({ keyframes, options }) } } : {},
    })
    const nodes = { current: new Map([['s1', node(100, 200)]]) }
    const rects = { current: new Map() }
    flipCards(nodes, rects)
    check('K35', animateCalls.length === 0 && rects.current.get('s1').left === 100,
      'the first commit only records the box')
    nodes.current.set('s1', node(100, 200))
    flipCards(nodes, rects)
    check('K35b', animateCalls.length === 0, 'an unchanged box does not animate')
    nodes.current.set('s1', node(340, 40))
    flipCards(nodes, rects)
    const flight = animateCalls.at(-1)
    check('K35c', animateCalls.length === 1
      && flight.keyframes[0].transform === 'translate(-240px, 160px)'
      && flight.keyframes[1].transform === 'none'
      && flight.options.duration === 240,
      JSON.stringify(flight?.keyframes?.[0]))
    nodes.current.set('s1', node(500, 40, false))
    flipCards(nodes, rects)
    check('K35d', animateCalls.length === 1, 'a node without WAAPI is left alone')
    const previousMatchMedia = globalThis.matchMedia
    globalThis.matchMedia = () => ({ matches: true })
    check('K35e', motionAllowed() === false, 'prefers-reduced-motion is respected')
    nodes.current.set('s1', node(0, 0))
    flipCards(nodes, rects)
    check('K35f', animateCalls.length === 1, 'reduced motion suppresses the flight')
    globalThis.matchMedia = previousMatchMedia
    nodes.current.delete('s1')
    flipCards(nodes, rects)
    check('K35g', rects.current.has('s1') === false, 'an unmounted card drops its recorded box')
  }

  globalThis.fetch = previousFetch

  globalThis.setInterval = realSetInterval
  globalThis.setTimeout = realSetTimeout
  globalThis.clearInterval = realClearInterval
  globalThis.clearTimeout = realClearTimeout
}

// ── package wiring ─────────────────────────────────────────────────────────
{
  check('K15', packageJson.dsh?.client?.platform === 'web' && packageJson.dsh?.client?.immediately === true,
    `client=${JSON.stringify(packageJson.dsh?.client)}`)
  check('K16', packageJson.exports?.['./client'] === './client.js' && packageJson.files.includes('client.js'), 'client.js exported and packaged')
  check('K17', packageJson.dsh?.bundle?.patch === './cordis.patch.yml' && packageJson.exports?.['.'] === './index.js', 'bundle wiring preserved')
}

const failed = results.filter(result => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} client artifact checks passed`)
if (failed.length > 0) {
  console.log('FAILED:', failed.map(result => result.id).join(', '))
  process.exitCode = 1
}
