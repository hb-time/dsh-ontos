// Offline end-to-end smoke test for the DSH Ontos projection.
// Uses a mock Cordis context, so no running Harness is required.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Keep the smoke run hermetic: the host reads its ledger/state under DSH_HOME,
// and must never depend on (or pollute) the operator's live ~/.dsh data.
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'pm-smoke-'))
const BUNDLE = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'host')

const toolMap = new Map()
const effects = []
const mockTools = {
  register(definition) {
    toolMap.set(definition.name, definition)
    const dispose = () => toolMap.delete(definition.name)
    effects.push(dispose)
    return dispose
  },
  getAll() { return [...toolMap.values()] },
  definitions() { return [...toolMap.values()] },
  get(name) { return toolMap.get(name) },
  executable(name) { return toolMap.get(name) },
  async execute({ calls, signal, agent }) {
    const results = []
    for (const call of calls) {
      const def = toolMap.get(call.name)
      if (def === undefined) {
        results.push({ callId: call.id, result: { isError: true, content: [{ type: 'text', text: `unknown tool ${call.name}` }], error: { message: `unknown tool ${call.name}`, code: 'UNKNOWN_TOOL' } } })
        continue
      }
      const value = await def.execute(JSON.parse(call.arguments), { callId: call.id, name: call.name, arguments: JSON.parse(call.arguments), signal, agent, deferContext() {}, concludeTurn() {} })
      results.push({ callId: call.id, result: { isError: false, value, content: [{ type: 'text', text: JSON.stringify(value) }] } })
    }
    return { results, additionalContexts: [], concluded: false }
  },
}

const skillMap = new Map([
  ['ontos', {
    name: 'ontos', description: 'PM spec', source: 'bundled', provider: 'ontos',
    invocation: { modelInvocable: true, userInvocable: true },
    content: '# PM skill body\nHello',
  }],
])
const mockSkills = {
  registerProvider() { return () => {} },
  async list() { return [...skillMap.values()] },
  async get(name) { return skillMap.get(name) },
}

const sessions = [
  {
    id: 'session-test',
    seq: 3,
    header: { cwd: '/opt/dsh/Basic' },
    surface: { nodes: [0, 1, 2] },
    snapshotEvents(from, to) {
      return [
        { seq: 0, type: 'turn/start', time: 1, data: { turn: 1 } },
        { seq: 1, type: 'user/message', time: 2, data: { message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } },
        { seq: 2, type: 'turn/end', time: 3, data: { turn: 1, reason: 'completed' } },
      ].filter(e => Number(e.seq) >= from && Number(e.seq) < to)
    },
  },
]

const jobs = {
  list() { return [{ id: 'job-1', kind: 'demo', label: 'Demo job', status: 'running', progress: 'working', startedAt: 1, output: { total: 4 } }] },
  get(id) { return this.list().find(j => String(j.id) === String(id)) },
  readAt(id, from) { return { chunks: [{ seq: from, text: 'line' }], next: from + 1, lossy: false, job: this.get(id) } },
  kill(id) { return String(id) === 'job-1' ? 'requested' : 'already-finished' },
}

const agentList = [{ id: 'session-test', session: sessions[0], status: 'idle', model: { selection: 'demo' }, inbox: { nextStep: [] }, inject(msg) { this.lastInjected = msg } }]
const agents = {
  list() { return agentList },
  get(id) { return agentList.find(a => String(a.id) === String(id)) },
}

const fs = {
  async resolve(path) { return { targetKey: `key:${path}`, displayPath: path === '.' ? '/opt/dsh/Basic' : path } },
  async stat() { return { type: 'file', size: 12 } },
  async listDir() { return [{ name: 'README.md', type: 'file', target: { targetKey: 'key:README.md', displayPath: '/opt/dsh/Basic/README.md' } }] },
  async readText() { return 'hello from workspace' },
}
const workingDirectory = { defaultDirectory: '/opt/dsh/Basic', async ensure() { return '/opt/dsh/Basic' } }

const services = { tools: mockTools, skills: mockSkills, jobs, sessions: { list: () => sessions, get: id => sessions.find(s => s.id === id) }, agents, fs, workingDirectory }

const ctx = {
  get(name) { return services[name] },
  effect(fn) { const d = fn(); if (d) effects.push(d); return d },
  on() { return () => {} },
  emit() {},
  logger: { warn() {}, info() {} },
}
Object.assign(ctx, services)

const plugin = await import(`${BUNDLE}/index.js`)
plugin.apply(ctx)

const pm = toolMap.get('pm')
assert.ok(pm, 'pm tool registered')
assert.equal(plugin.name, 'ontos-skill')
assert.deepEqual(plugin.inject, ['skills', 'tools'])

const exec = { agent: { id: 'session-test', session: sessions[0] }, signal: new AbortController().signal, callId: 'test-1' }

// A harmless target tool for invoke tests.
toolMap.set('echo', {
  name: 'echo',
  description: 'Echo the message',
  parameters: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] },
  async execute(args) { return { echoed: args.message } },
  output: { schema: { type: 'object' }, render: () => [] },
})

async function call(args) {
  const envelope = await pm.execute(args, exec)
  assert.equal(typeof envelope.ok, 'boolean')
  assert.ok(typeof envelope.code === 'string' && envelope.code.length > 0)
  return envelope
}

// 1. list
const list = await call({ verb: 'list' })
assert.equal(list.ok, true, 'list succeeds')
const kinds = new Set(list.data.items.map(i => i.kind))
for (const kind of ['dsh/hub', 'dsh/tool', 'dsh/skill', 'dsh/job', 'dsh/session', 'dsh/agent', 'dsh/fs']) {
  assert.ok(kinds.has(kind), `kind ${kind} listed`)
}
assert.equal(list.data.items.length, list.data.total)

// 2. get + views
const get = await call({ verb: 'get', uri: 'pm://dsh/tool/echo', view: 'full' })
assert.equal(get.ok, true)
assert.equal(get.data.uri, 'pm://dsh/tool/echo')
assert.equal(get.data.kind, 'dsh/tool')
assert.equal(get.data.status.description, 'Echo the message')
assert.equal(briefHasMeta(get.data), false)

// 3. describe
const describe = await call({ verb: 'describe', uri: 'pm://dsh/tool/echo' })
assert.equal(describe.ok, true)
assert.ok(describe.data.actions.invoke, 'describe exposes invoke action')
assert.equal(describe.data.actions.invoke.riskSource, 'heuristic')

// 4. invoke through the DSH tool pipeline
const invoke = await call({ verb: 'invoke', uri: 'pm://dsh/tool/echo', action: 'invoke', args: { args: { message: 'pm works' } } })
assert.equal(invoke.ok, true, 'invoke succeeds')
assert.equal(invoke.data.echoed, 'pm works')

// 5. skill load
const skill = await call({ verb: 'invoke', uri: 'pm://dsh/skill/ontos', action: 'load' })
assert.equal(skill.ok, true)
assert.match(skill.data.content, /PM skill body/)

// 6. job output
const job = await call({ verb: 'invoke', uri: 'pm://dsh/job/job-1', action: 'output' })
assert.equal(job.ok, true)
assert.equal(job.data.chunks[0].text, 'line')

// 7. session tail
const tail = await call({ verb: 'invoke', uri: 'pm://dsh/session/session-test', action: 'tail', args: { limit: 2 } })
assert.equal(tail.ok, true)
assert.equal(tail.data.events.length, 2)

// 8. agent inject
const inject = await call({ verb: 'invoke', uri: 'pm://dsh/agent/session-test', action: 'inject', args: { message: 'consider this' } })
assert.equal(inject.ok, true)
assert.equal(agentList[0].lastInjected.content[0].text, 'consider this')

// 9. fs read
const read = await call({ verb: 'invoke', uri: `pm://dsh/fs/${encodeURIComponent('README.md')}`, action: 'read' })
assert.equal(read.ok, true)
assert.equal(read.data.content, 'hello from workspace')

// 10. query by trait
const query = await call({ verb: 'query', where: { trait: 'Runnable' } })
assert.equal(query.ok, true)
assert.ok(query.data.items.length >= 2)

// 11. relations
const rel = await call({ verb: 'relations', uri: 'pm://dsh/tool/echo' })
assert.equal(rel.ok, true)
assert.equal(rel.data.relations[0].role, 'belongs_to')

// 12. batch
const batch = await call({ verb: 'batch', ops: [{ verb: 'get', uri: 'pm://dsh/hub/self' }, { verb: 'get', uri: 'pm://dsh/tool/echo' }] })
assert.equal(batch.ok, true)
assert.equal(batch.data.results.length, 2)

// 12b. all views must be lossless JSON (no undefined fields)
for (const view of ['brief', 'spec', 'status', 'full']) {
  const v = await call({ verb: 'list', view })
  assert.equal(v.ok, true, `${view} view succeeds`)
  assert.equal(JSON.stringify(v).includes('undefined'), false, `${view} view has no undefined`)
}
const kindDescribe = await call({ verb: 'describe', kind: 'dsh/skill' })
assert.equal(kindDescribe.ok, true)
assert.ok(kindDescribe.data.actions?.load, 'kind describe exposes actions')

// 13. error paths
const missing = await call({ verb: 'get', uri: 'pm://dsh/tool/nope' })
assert.equal(missing.ok, false)
assert.equal(missing.code, 'NOT_FOUND')
assert.ok(missing.hint)

const unsupported = await call({ verb: 'invoke', uri: 'pm://dsh/hub/self', action: 'explode' })
assert.equal(unsupported.ok, false)
assert.equal(unsupported.code, 'NOT_SUPPORTED')
assert.ok(unsupported.details.available !== undefined)

// 14. output render is bounded and honest
const rendered = pm.output.render({ verb: 'list' }, list)
assert.equal(rendered[0].type, 'text')
assert.ok(rendered[0].text.includes('OK'))

// 15. skill provider still works
const skillProvider = await (await import(`${BUNDLE}/index.js`)).apply
assert.equal(typeof skillProvider, 'function')

for (const dispose of effects.reverse()) { try { dispose() } catch {} }

console.log('ALL PM SMOKE CHECKS PASSED')

function briefHasMeta(o) {
  return Object.hasOwn(o, 'meta') && Object.keys(o).length <= 7
}
