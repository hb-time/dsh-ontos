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
  check('K01', captured !== undefined && captured.id === '@local/programmatter' && typeof captured.factory === 'function',
    `id=${captured?.id}`)

  const requires = [...source.matchAll(/require\(\s*'([^']+)'\s*\)/g)].map(match => match[1])
  check('K02', requires.length === 1 && requires[0] === 'react', `requires=${requires.join(',')}`)
  check('K03', !/react-dom|document\.body|querySelector\('#root'\)/.test(source), 'no react-dom, no app-root replacement')
  check('K04', /typeof EventSource/.test(source) && /EventSource\(EVENTS_ROUTE\)/.test(source), 'EventSource is feature-guarded')
  const literals = [...source.matchAll(/#[0-9a-f]{6}\b/gi)].length
  check('K05', /var\(--dsw-alias-/.test(source) && literals <= 4, `theme tokens used; literal colors=${literals}`)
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
  check('K09', dockEntry !== undefined && registrations.some(options => options.id === 'programmatter-status')
    && registered.some(entry => entry.name === 'main') && registrations.some(options => options.key === 'programmatter')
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
  const directReads = [...source.matchAll(/ctx\.([a-zA-Z]+)/g)].map(match => match[1]).filter(name => !['get', 'slots', 'effect', 'on', 'remote'].includes(name))
  check('K11c', directReads.length === 0, `direct ctx service reads=${[...new Set(directReads)].join(',') || 'none'}`)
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
  check('K14c', /data-pm-console-toggle/.test(source) && /data-pm-console-input/.test(source)
    && /data-pm-console-log/.test(source) && /'console\/execute'|"console\/execute"/.test(source.replace(/\\/g, '')),
    'console panel wired to the authenticated channel')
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
