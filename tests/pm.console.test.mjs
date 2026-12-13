// Offline tests for the Console DSL projection (spec §8.2): parser, executor,
// planner, rendering, bearer-token HTTP entry point and the pmctl CLI surface.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CORE_COMMANDS,
  buildPlan,
  consoleHelp,
  createConsole,
  executeScript,
  executeStatement,
  loadConsoleToken,
  parseScript,
  renderResult,
  tokenize,
} from '../packages/host/src/console.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

// ── stub hub ────────────────────────────────────────────────────────────────
const calls = []
const stubHub = {
  async status() { calls.push(['status']); return { ok: true, data: { pack: 'dsh', specification: 'pm:2.0', revision: 7, stats: { objects: 3, byKind: { 'dsh/ui': 3 } } } } },
  async get(uri, opts) { calls.push(['get', uri, opts]); return { ok: true, data: { uri } } },
  async list(opts) {
    calls.push(['list', opts])
    return { ok: true, data: { items: [
      { uri: 'pm://dsh/ui/theme', kind: 'dsh/ui', meta: { lifecycle: 'ready', quality: 'good' } },
      { uri: 'pm://dsh/ui/draft', kind: 'dsh/ui', meta: { lifecycle: 'ready', quality: 'good' } },
    ] } }
  },
  async describe(target) {
    calls.push(['describe', target])
    return { ok: true, data: { uri: target, kind: 'dsh/ui', actions: { send: { risk: 'R2' }, cancel: { risk: 'R1' } } } }
  },
  async relations(uri, opts) { calls.push(['relations', uri, opts]); return { ok: true, data: { items: [] } } },
  async create(kind, spec, exec) { calls.push(['create', kind, spec, exec]); return { ok: true, data: { uri: 'pm://dsh/ui/new1', version: 1 } } },
  async update(uri, patch, exec) { calls.push(['update', uri, patch, exec]); return { ok: true, uri, changed: true, data: { version: 4 } } },
  async delete(uri, exec) { calls.push(['delete', uri, exec]); return { ok: true, data: { deleted: true } } },
  async invoke(uri, action, args, exec) { calls.push(['invoke', uri, action, args, exec]); return { ok: true, uri, changed: true, data: { version: 9 } } },
  async watch(uri, on, exec) { calls.push(['watch', uri, on, exec]); return { ok: true, data: { watching: on } } },
  async lease(op, args, exec) { calls.push(['lease', op, args, exec]); return { ok: true, data: { leases: [] } } },
  async batch(ops, exec, mode) { calls.push(['batch', ops, mode, exec]); return { ok: true, data: { results: [] } } },
  intents: {
    async plan(text, exec) {
      calls.push(['intentPlan', text, exec])
      return { ok: true, data: { planId: 'pl-1', steps: [{ n: 1, verb: 'invoke', uri: 'pm://dsh/ui/turn', risk: 'R2' }], requiresApproval: true } }
    },
    async exec(planId, exec) { calls.push(['intentExec', planId, exec]); return { ok: true, data: { trace: [] } } },
  },
}
const reset = () => { calls.length = 0 }

// ── tokenizer / parser ──────────────────────────────────────────────────────
const tokens = tokenize('ls trait:Switchable tag=light; call active toggle')
check('C01', tokens.filter(t => t.type === 'newline').length === 1 && tokens.length === 7,
  `tokens=${tokens.map(t => t.value).join('|')}`)

const listStmt = parseScript('ls trait:Switchable tag=light')[0]
check('C02', listStmt.cmd === 'ls' && listStmt.trait === 'Switchable' && listStmt.filters.tag === 'light',
  JSON.stringify(listStmt))

const pairScript = parseScript('get pm://eda/trace/7a1c view=full; rel pm://eda/trace/7a1c depth=2')
check('C03', pairScript.length === 2 && pairScript[0].view === 'full' && pairScript[1].depth === 2, JSON.stringify(pairScript))

const callStmt = parseScript('call active toggle')[0]
check('C04', callStmt.cmd === 'call' && callStmt.target === 'active' && callStmt.action === 'toggle', JSON.stringify(callStmt))

const setStmt = parseScript('set pm://eda/trace/7a1c width=10mil layer=bottom')[0]
check('C05', setStmt.patch.width === '10mil' && setStmt.patch.layer === 'bottom', JSON.stringify(setStmt.patch))

const newStmt = parseScript('new dsh/ui name=R1 value=10k')[0]
check('C06', newStmt.cmd === 'new' && newStmt.spec.name === 'R1' && newStmt.spec.value === '10k', JSON.stringify(newStmt))

const dryStmt = parseScript('dry { call pm://lab1.motion/axis/x move_to position=280mm }')[0]
check('C07', dryStmt.cmd === 'dry' && dryStmt.statements[0].args.position === '280mm', JSON.stringify(dryStmt.statements[0]))

const batchStmt = parseScript('batch(saga) { new dsh/ui name=R1; del pm://dsh/ui/x }')[0]
check('C08', batchStmt.cmd === 'batch' && batchStmt.mode === 'saga' && batchStmt.statements.length === 2, JSON.stringify(batchStmt.mode))

const planStmt = parseScript('plan { set pm://dsh/ui/typography scale=14 }')[0]
check('C09', planStmt.cmd === 'plan' && planStmt.statements[0].cmd === 'set', JSON.stringify(planStmt.statements[0]))

const leaseStmt = parseScript('lease acquire pm://lab/x ttl=5m mode=exclusive purpose="bring-up"')[0]
check('C10', leaseStmt.cmd === 'lease' && leaseStmt.op === 'acquire' && leaseStmt.ttl === '5m'
  && leaseStmt.mode === 'exclusive' && leaseStmt.purpose === 'bring-up', JSON.stringify(leaseStmt))

const intentStmt = parseScript('bench power up now')[0]
check('C11', intentStmt.cmd === 'intent' && intentStmt.text === 'bench power up now', JSON.stringify(intentStmt))

check('C12', (() => { try { parseScript('plan { set x=1') ; return false } catch (error) { return /unterminated/i.test(error.message) } })(),
  'unterminated block rejected')
check('C13', CORE_COMMANDS.has('status') && CORE_COMMANDS.has('call') && consoleHelp().length >= 15,
  `${consoleHelp().length} help lines`)
check('C14', (() => { try { parseScript('{ }'); return false } catch { return true } })(), 'block without command rejected')

// ── rendering ───────────────────────────────────────────────────────────────
reset()
const renderedList = renderResult(listStmt, await executeStatement(stubHub, listStmt, {}))
check('C15', renderedList.includes('2 object(s)') && renderedList.includes('pm://dsh/ui/theme  dsh/ui  ready  good'),
  renderedList.split('\n')[0])
const renderedCall = renderResult(callStmt, { ok: true, uri: 'pm://dsh/ui/turn', changed: true, data: { version: 3 } })
check('C16', renderedCall.startsWith('OK  call toggle') && renderedCall.includes('version=3'), renderedCall)
const renderedError = renderResult(callStmt, { ok: false, code: 'APPROVAL_REQUIRED', message: 'needs approval' })
check('C17', renderedError === 'ERR  APPROVAL_REQUIRED  needs approval', renderedError)

// ── executor mapping ────────────────────────────────────────────────────────
reset()
await executeStatement(stubHub, parseScript('get pm://dsh/ui/theme view=full')[0], {})
check('C18', calls[0][0] === 'get' && calls[0][2].view === 'full', JSON.stringify(calls[0]))

reset()
await executeStatement(stubHub, listStmt, {})
check('C19', calls[0][0] === 'list' && calls[0][1].trait === 'Switchable', JSON.stringify(calls[0][1]))

reset()
await executeStatement(stubHub, setStmt, { actor: 'human', dryRun: true })
check('C20', calls[0][0] === 'update' && calls[0][3].dryRun === true && calls[0][3].actor === 'human', JSON.stringify(calls[0][3]))

reset()
await executeStatement(stubHub, parseScript('call pm://dsh/ui/turn cancel reason=user')[0], { sessionId: 'session-x' })
check('C21', calls[0][0] === 'invoke' && calls[0][2] === 'cancel' && calls[0][3].reason === 'user' && calls[0][4].session === 'session-x',
  JSON.stringify(calls[0][4]))

reset()
await executeStatement(stubHub, newStmt, {})
check('C22', calls[0][0] === 'create' && calls[0][1] === 'dsh/ui' && calls[0][2].name === 'R1', JSON.stringify(calls[0][1]))

reset()
await executeStatement(stubHub, parseScript('del pm://dsh/ui/x')[0], {})
check('C23', calls[0][0] === 'delete', JSON.stringify(calls[0][0]))

reset()
await executeStatement(stubHub, parseScript('watch pm://dsh/ui/theme')[0], {})
await executeStatement(stubHub, parseScript('unwatch pm://dsh/ui/theme')[0], {})
check('C24', calls.length === 2 && calls[0][2] === true && calls[1][2] === false, JSON.stringify(calls.map(c => c[2])))

reset()
await executeStatement(stubHub, leaseStmt, {})
check('C25', calls[0][0] === 'lease' && calls[0][1] === 'acquire' && calls[0][2].ttl === '5m' && calls[0][2].scope === 'pm://lab/x',
  JSON.stringify(calls[0][2]))

reset()
await executeStatement(stubHub, batchStmt, {})
check('C26', calls[0][0] === 'batch' && calls[0][2] === 'saga' && calls[0][1].some(op => op.verb === 'create')
  && calls[0][1].some(op => op.verb === 'delete'), JSON.stringify(calls[0][1]))

// dry block: nested writes carry dryRun, no provider writes actually escape
reset()
const dryOutcome = await executeStatement(stubHub, dryStmt, {})
check('C27', dryOutcome.ok === true && dryOutcome.data.dryRun === true && calls[0][0] === 'invoke'
  && calls[0][4].dryRun === true, JSON.stringify(dryOutcome.data))

// intent fallback: plan + exec when not dry
reset()
const intentOutcome = await executeScript(stubHub, 'bench power up now', {})
check('C28', calls.some(call => call[0] === 'intentPlan') && calls.some(call => call[0] === 'intentExec')
  && intentOutcome.results[0].ok === true, JSON.stringify(calls.map(c => c[0])))

reset()
await executeScript(stubHub, 'bench power up now', { dryRun: true })
check('C29', calls.some(call => call[0] === 'intentPlan') && !calls.some(call => call[0] === 'intentExec'),
  JSON.stringify(calls.map(c => c[0])))

// focus resolution for the "active" ref
reset()
await executeScript(stubHub, 'focus pm://dsh/ui/turn; call active cancel', {})
check('C30', calls.some(call => call[0] === 'invoke' && call[1] === 'pm://dsh/ui/turn' && call[2] === 'cancel'),
  JSON.stringify(calls.filter(c => c[0] === 'invoke')))

// ── planner ─────────────────────────────────────────────────────────────────
reset()
const plan = await buildPlan(stubHub, parseScript('set pm://dsh/ui/theme preference=dark; call pm://dsh/ui/turn cancel'), { actor: 'ai' })
check('C31', plan.ok === true && plan.data.steps.length === 2 && plan.data.maxRisk === 'R2'
  && plan.data.touches.length === 2 && plan.data.requiresApproval === true,
  JSON.stringify({ steps: plan.data.steps.length, maxRisk: plan.data.maxRisk, requiresApproval: plan.data.requiresApproval }))

reset()
const plan2 = await buildPlan(stubHub, parseScript('call pm://dsh/ui/turn send text=hi'), { actor: 'ai' })
check('C32', plan2.data.steps[0].risk === 'R2' && plan2.data.steps[0].precheck === 'APPROVAL_REQUIRED'
  && plan2.data.requiresApproval === true && plan2.data.touches.includes('pm://dsh/ui/turn'),
  JSON.stringify(plan2.data.steps[0]))

check('C49', (() => {
  const text = renderResult({ cmd: 'plan' }, { ok: true, data: { planId: 'pl-1', steps: [{ n: 1, verb: 'set' }], maxRisk: 'R2' } })
  return text.includes('"planId"') && text.includes('"steps"')
})(), 'plan renders as structured JSON')

// ── HTTP projection (loopback server + bearer token) ───────────────────────
const webRoutes = new Map()
const mockWebServer = {
  register(route) { webRoutes.set(route.path, route); return () => webRoutes.delete(route.path) },
  exact: new Map(),
  prefixes: new Map(),
}
const projection = createConsole({}, stubHub, {
  token: 'test-token',
  port: 0,
  recordFile: join(import.meta.dirname, '../.tmp-console-record.json'),
  webServer: mockWebServer,
  discovery: true,
})
const endpoint = await projection.ready
check('C33', projection.mounted === true && typeof endpoint?.url === 'string'
  && endpoint.url.startsWith('http://127.0.0.1:'), endpoint?.url)
check('C34', webRoutes.has('/pm-console'), `discovery route=${[...webRoutes.keys()].join(',')}`)
const discovery = await (await webRoutes.get('/pm-console').resource(new Request('http://127.0.0.1:3080/pm-console'))).json()
check('C35', discovery.ok === true && discovery.endpoint === endpoint.url && Array.isArray(discovery.commands),
  discovery?.note)

const post = async (body, token = 'test-token') => {
  const response = await fetch(endpoint.url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

reset()
const okWrite = await post({ script: 'status; ls', actor: 'human' })
check('C36', okWrite.status === 200 && okWrite.body.ok === true && okWrite.body.text.includes('pack=dsh')
  && okWrite.body.text.includes('2 object(s)'), okWrite.body.text?.split('\n')[0])

const missing = await post({ script: 'status' }, '')
check('C37', missing.status === 401 && missing.body.code === 'UNAUTHORIZED', JSON.stringify(missing.body))
const forged = await post({ script: 'status' }, 'wrong-token')
check('C38', forged.status === 403 && forged.body.code === 'FORBIDDEN', JSON.stringify(forged.body))
const malformed = await post({ nope: true })
check('C39', malformed.status === 400 && malformed.body.code === 'INVALID_ARGUMENT', JSON.stringify(malformed.body))
const getEndpoint = await fetch(endpoint.url, { headers: { authorization: 'Bearer test-token' } })
const getBody = await getEndpoint.json()
check('C40', getEndpoint.status === 200 && getBody.ok === true && Array.isArray(getBody.commands), `${getBody.commands?.length} commands`)

projection.dispose()
await new Promise(resolve => setTimeout(resolve, 30))
const closed = await fetch(endpoint.url, { headers: { authorization: 'Bearer test-token' } }).then(() => false, () => true)
check('C41', closed, 'server closed on dispose')

// ── events statement: the conversation timeline ─────────────────────────────
{
  const parsed = parseScript('events pm://dsh/session/s-1 limit=25')[0]
  check('C55', parsed.cmd === 'events' && parsed.target === 'pm://dsh/session/s-1' && parsed.limit === 25,
    JSON.stringify(parsed))
  const at = 1700000000000
  const envelope = {
    ok: true,
    uri: 'pm://dsh/session/s-1',
    data: {
      sessionId: 's-1',
      count: 3,
      ring: 12,
      events: [
        { seq: 1, name: 'agent/status', at, facts: { sessionId: 's-1', status: 'running' } },
        { seq: 2, name: 'tools/execute', at: at + 120, phase: 'start', startedAt: at + 120, facts: { sessionId: 's-1', toolName: 'bash', callId: 'call-1' } },
        { seq: 3, name: 'tools/execute', at: at + 120 + 42, phase: 'end', startedAt: at + 120, durationMs: 42, ok: true, facts: { sessionId: 's-1', toolName: 'bash', callId: 'call-1' } },
      ],
    },
  }
  const timeline = renderResult({ cmd: 'events', target: 'pm://dsh/session/s-1' }, envelope)
  const lines = timeline.split('\n')
  check('C56', /3 event\(s\) for s-1 \(ring=12\)/.test(lines[0])
    && lines.length === 4 && /^\+\s+0ms agent\/status\s+\{/.test(lines[1])
    && /^\+\s+120ms tools\/execute\s+start\s+\{/.test(lines[2])
    && /^\+\s+162ms tools\/execute\s+end 42ms\s+\{/.test(lines[3]),
    JSON.stringify(lines))
  const empty = renderResult({ cmd: 'events', target: 'pm://dsh/session/s-2' }, { ok: true, data: { sessionId: 's-2', ring: 0, events: [] } })
  check('C57', /no bridged event yet for s-2/.test(empty), empty)
  reset()
  const executed = await executeStatement(stubHub, parsed, {})
  check('C58', executed.ok === true && calls.at(-1)[0] === 'invoke'
    && calls.at(-1)[1] === 'pm://dsh/session/s-1' && calls.at(-1)[2] === 'events'
    && calls.at(-1)[3].limit === 25,
    JSON.stringify(calls.at(-1)))
  check('C59', CORE_COMMANDS.has('events') && consoleHelp().some(line => line.startsWith('events <target>')),
    'events is a core command with help text')
}

// ── token file handling ─────────────────────────────────────────────────────
const tokenDir = mkdtempSync(join(tmpdir(), 'pm-console-'))
const tokenFile = join(tokenDir, 'console.token')
const createdToken = loadConsoleToken({ tokenFile })
check('C42', createdToken.length === 64 && readFileSync(tokenFile, 'utf8').trim() === createdToken,
  `token length ${createdToken.length}`)
check('C43', (statSync(tokenFile).mode & 0o777) === 0o600, `mode=${(statSync(tokenFile).mode & 0o777).toString(8)}`)
const reusedToken = loadConsoleToken({ tokenFile })
check('C44', reusedToken === createdToken, 'token is reused across activations')
check('C45', loadConsoleToken({ token: 'explicit' }) === 'explicit', 'explicit token wins')

// ── CLI surface ─────────────────────────────────────────────────────────────
const cli = join(import.meta.dirname, '../packages/console/bin/pmctl.js')
const helpRun = spawnSync(process.env.DSH_NODE_EXECUTABLE ?? process.execPath, [cli, '--help'], { encoding: 'utf8' })
check('C46', helpRun.status === 0 && helpRun.stdout.includes('ProgramMatter Console DSL') && helpRun.stdout.includes('--interactive'),
  `exit=${helpRun.status}`)
const versionRun = spawnSync(process.env.DSH_NODE_EXECUTABLE ?? process.execPath, [cli, '--version'], { encoding: 'utf8' })
check('C47', versionRun.status === 0 && versionRun.stdout.trim().startsWith('pmctl '), versionRun.stdout.trim())
const missingToken = spawnSync(process.env.DSH_NODE_EXECUTABLE ?? process.execPath, [cli, '--token-file', join(tokenDir, 'missing'), 'status'], { encoding: 'utf8' })
check('C48', missingToken.status === 1 && /no console token/i.test(missingToken.stdout), missingToken.stdout.trim().slice(0, 80))

// ── quoted arguments and JSON payloads ──────────────────────────────────────
const quotedStmt = parseScript('call pm://dsh/ui/theme update note="hello world" text=\'single quoted\'')[0]
check('C52', quotedStmt.args.note === 'hello world' && quotedStmt.args.text === 'single quoted',
  JSON.stringify(quotedStmt.args))

const jsonStmt = parseScript('call pm://dsh/ui/theme update payload:=%7B%22a%22%3A1%2C%22b%22%3A%5B2%2C3%5D%7D')[0]
check('C53', jsonStmt.args.payload?.a === 1 && jsonStmt.args.payload?.b?.join(',') === '2,3',
  JSON.stringify(jsonStmt.args))

reset()
await executeScript(stubHub, 'call pm://dsh/ui/theme update note="two words"', {})
const quotedCall = calls.find(entry => entry[0] === 'invoke')
check('C54', quotedCall !== undefined && quotedCall[3].note === 'two words',
  JSON.stringify(quotedCall?.[3]))

// ── summary ─────────────────────────────────────────────────────────────────
const passed = results.filter(result => result.ok).length
assert.equal(passed, results.length, `${results.length - passed} console checks failed`)
console.log(`\n${passed}/${results.length} console checks passed`)
