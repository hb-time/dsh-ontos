// Ontos schedules DSH through hub.schedule / task start, then follows and collects.
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBus } from '../packages/host/index.js'
import { createStandaloneContext } from '../packages/host/src/standalone-context.js'
import { createStandaloneWebServer } from '../packages/host/src/standalone-server.js'
import { DSH_MISSING_MESSAGE } from '../packages/host/src/dsh-cli.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

const HUMAN = { actor: 'human', humanVerified: true }
const work = mkdtempSync(join(tmpdir(), 'pm-schedule-'))
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'pm-schedule-home-'))
process.env.ONTOS_MODEL_CHECK = '0'

const fakeDsh = join(work, 'fake-dsh.mjs')
writeFileSync(fakeDsh, `#!/usr/bin/env node
import { stdin } from 'node:process'
const chunks = []
for await (const chunk of stdin) chunks.push(chunk)
const prompt = Buffer.concat(chunks).toString('utf8')
const delay = Number(process.env.FAKE_DSH_DELAY_MS || 0)
const sessionId = 'session-fake-' + Date.now()
const cwd = process.cwd()
process.stdout.write(JSON.stringify({ type: 'session', sessionId, cwd }) + '\\n')
process.stdout.write(JSON.stringify({ type: 'status', status: 'running' }) + '\\n')
if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
if (process.env.FAKE_DSH_FAIL === '1') {
  process.stdout.write(JSON.stringify({ type: 'error', message: 'fake dsh failed' }) + '\\n')
  process.exit(1)
}
const text = 'echo:' + prompt.trim() + '@' + cwd
process.stdout.write(JSON.stringify({ type: 'text', text }) + '\\n')
process.stdout.write(JSON.stringify({ type: 'final', sessionId, reason: 'completed', text }) + '\\n')
`)
chmodSync(fakeDsh, 0o755)

function busWith(env) {
  const webServer = createStandaloneWebServer()
  const ctx = createStandaloneContext({ webServer, cwd: work, env })
  const hub = createBus(ctx, { registryFile: null, executionsFile: null, pipelineStateFile: null, workspaceBoardStateFile: null, console: { token: null } })
  return { ctx, hub }
}

// ── missing binary fails clearly ──────────────────────────────────────────
{
  const { ctx, hub } = busWith({ ...process.env, DSH_BIN: join(work, 'no-such-dsh'), PATH: '' })
  const scheduled = await hub.invoke('pm://dsh/hub/self', 'schedule', { prompt: 'hello', workspace: work }, HUMAN)
  check('D01', scheduled.ok === false && scheduled.code === 'NOT_SUPPORTED' && String(scheduled.message).includes('DSH binary is not available'),
    `${scheduled.code} ${scheduled.message ?? ''}`)
  const created = await hub.create('dsh/task_card', { workspaceId: 'local', title: 'missing dsh', goal: 'should fail' }, HUMAN)
  const started = created.ok ? await hub.invoke(created.data.uri, 'start', {}, HUMAN) : created
  check('D02', created.ok === true && started.ok === false && String(started.message).includes('DSH binary is not available'),
    `create=${created.code} start=${started.code} ${started.message ?? ''}`)
  ctx.dispose()
}

// ── fake CLI: schedule, follow, collect ───────────────────────────────────
{
  const { ctx, hub } = busWith({ ...process.env, DSH_BIN: fakeDsh, FAKE_DSH_DELAY_MS: '80' })
  const scheduled = await hub.invoke('pm://dsh/hub/self', 'schedule', {
    prompt: 'paint the fence',
    workspace: work,
  }, HUMAN)
  check('D03', scheduled.ok === true && scheduled.data?.scheduler === 'dsh-headless' && typeof scheduled.data?.jobId === 'string' && typeof scheduled.data?.sessionId === 'string',
    `${scheduled.code} ${JSON.stringify(scheduled.data ?? scheduled.message)}`)

  const mid = await hub.invoke('pm://dsh/hub/self', 'collect', { jobId: scheduled.data.jobId }, HUMAN)
  check('D04', mid.ok === true && (mid.data?.status === 'running' || mid.data?.status === 'completed') && mid.data?.sessionId === scheduled.data.sessionId,
    `${mid.code} status=${mid.data?.status}`)

  const collected = await hub.invoke('pm://dsh/hub/self', 'collect', { jobId: scheduled.data.jobId, wait: true }, HUMAN)
  check('D05', collected.ok === true && collected.data?.status === 'completed' && String(collected.data?.result).includes('paint the fence') && String(collected.data?.result).includes(work),
    `${collected.code} status=${collected.data?.status} result=${collected.data?.result}`)

  await hub.sync({}, { force: true })
  const session = await hub.get(`pm://dsh/session/${scheduled.data.sessionId}`, { view: 'full' })
  const waited = await hub.invoke('pm://dsh/hub/self', 'schedule', { prompt: 'second run', workspace: work, wait: true }, HUMAN)
  const settledSession = waited.ok ? await hub.get(`pm://dsh/session/${waited.data.sessionId}`, { view: 'full' }) : waited
  check('D06', session.ok === true && session.data?.id === scheduled.data.sessionId
    && waited.ok === true && waited.data?.status === 'completed' && settledSession.ok === true && settledSession.data?.id === waited.data.sessionId,
    `${session.code} ${session.data?.id ?? session.message}; settled=${settledSession.code} ${settledSession.data?.id ?? settledSession.message}`)

  const job = await hub.get(`pm://dsh/job/${scheduled.data.jobId}`, { view: 'full' })
  const output = job.ok ? await hub.invoke(job.data.uri, 'output', {}, HUMAN) : job
  check('D07', job.ok === true && job.data?.status?.state === 'completed' && output.ok === true && String(output.data?.chunks?.[0]?.text ?? '').includes('final'),
    `job=${job.code} state=${job.data?.status?.state} output=${output.code}`)

  const empty = await hub.invoke('pm://dsh/hub/self', 'schedule', { prompt: '   ' }, HUMAN)
  check('D08', empty.ok === false && empty.code === 'INVALID_ARGUMENT', `${empty.code} ${empty.message ?? ''}`)
  ctx.dispose()
}

// ── task card start uses the same CLI path ────────────────────────────────
{
  const { ctx, hub } = busWith({ ...process.env, DSH_BIN: fakeDsh })
  const created = await hub.create('dsh/task_card', {
    workspaceId: 'local', title: 'cli card', goal: 'run from the board',
  }, HUMAN)
  const started = created.ok ? await hub.invoke(created.data.uri, 'start', {}, HUMAN) : created
  check('D09', started.ok === true && started.data?.kind === 'started' && started.data?.scheduler === 'dsh-headless' && typeof started.data?.sessionId === 'string',
    `${started.code} ${JSON.stringify(started.data ?? started.message)}`)
  const collected = await hub.invoke('pm://dsh/hub/self', 'collect', { jobId: started.data.jobId, wait: true }, HUMAN)
  const card = await hub.get(created.data.uri, { view: 'full' })
  check('D10', collected.ok === true && collected.data?.status === 'completed'
    && card.ok === true && card.data?.status?.runStatus === 'completed'
    && String(card.data?.status?.result ?? collected.data?.result).includes('run from the board'),
    `collect=${collected.data?.status} card=${card.data?.status?.runStatus} result=${card.data?.status?.result}`)
  ctx.dispose()
}

// A second orchestrator turn must not reuse a finished headless session id.
{
  const { ctx, hub } = busWith({ ...process.env, DSH_BIN: fakeDsh })
  const controller = ctx.get('sessionController')
  const created = await controller.create({ cwd: work })
  const first = await controller.prompt({ sessionId: created.sessionId, content: [{ type: 'text', text: 'first turn' }] })
  const second = await controller.prompt({ sessionId: first.sessionId, content: [{ type: 'text', text: 'second turn' }] })
  check('D10b', typeof first.sessionId === 'string' && first.sessionId !== created.sessionId
    && typeof second.sessionId === 'string' && second.sessionId !== first.sessionId,
    `created=${created.sessionId} first=${first.sessionId} second=${second.sessionId}`)
  ctx.dispose()
}

// ── in-process plugin controller still schedules without the CLI ───────────
{
  const created = []
  const prompts = []
  const ctx = {
    get(name) {
      return {
        sessionController: {
          async create(request) {
            const sessionId = 'session-plugin-1'
            created.push({ ...request, sessionId })
            return { sessionId }
          },
          async prompt(request) {
            prompts.push(request)
            return { accepted: true }
          },
        },
        sessions: { list: () => [], get: () => undefined },
      }[name]
    },
    effect(fn) { return typeof fn === 'function' ? fn() : undefined },
    on() { return () => {} },
    emit() {},
    inject() {},
    logger: { warn() {}, info() {}, error() {} },
  }
  const hub = createBus(ctx, { registryFile: null, executionsFile: null, pipelineStateFile: null, workspaceBoardStateFile: null, console: { token: null } })
  const scheduled = await hub.invoke('pm://dsh/hub/self', 'schedule', { prompt: 'plugin prompt', workspace: work }, HUMAN)
  check('D11', scheduled.ok === true && scheduled.data?.scheduler === 'dsh-plugin' && scheduled.data?.sessionId === 'session-plugin-1'
    && created.length === 1 && created[0].cwd === work && prompts.length === 1 && prompts[0].content?.[0]?.text === 'plugin prompt',
    `${scheduled.code} ${JSON.stringify(scheduled.data ?? scheduled.message)} created=${created.length} prompts=${prompts.length}`)
}

check('D12', DSH_MISSING_MESSAGE.includes('DSH binary is not available'), DSH_MISSING_MESSAGE)

// ── missing model config fails clearly ────────────────────────────────────
{
  const previous = process.env.ONTOS_MODEL_CHECK
  delete process.env.ONTOS_MODEL_CHECK
  const { ctx, hub } = busWith({ ...process.env, DSH_BIN: fakeDsh, ONTOS_MODEL_CHECK: undefined, DSH_HOME: mkdtempSync(join(tmpdir(), 'pm-schedule-nomodel-')) })
  const scheduled = await hub.invoke('pm://dsh/hub/self', 'schedule', { prompt: 'needs a model', workspace: work }, HUMAN)
  check('D13', scheduled.ok === false && scheduled.code === 'NOT_SUPPORTED' && String(scheduled.message).includes('DSH model config is missing'),
    `${scheduled.code} ${scheduled.message ?? ''}`)
  const created = await hub.create('dsh/task_card', { workspaceId: 'local', title: 'missing model', goal: 'should fail' }, HUMAN)
  const started = created.ok ? await hub.invoke(created.data.uri, 'start', {}, HUMAN) : created
  check('D14', created.ok === true && started.ok === false && String(started.message).includes('DSH model config is missing'),
    `create=${created.code} start=${started.code} ${started.message ?? ''}`)
  ctx.dispose()
  if (previous === undefined) delete process.env.ONTOS_MODEL_CHECK
  else process.env.ONTOS_MODEL_CHECK = previous
}

const failed = results.filter(result => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} schedule checks passed`)
if (failed.length > 0) {
  console.log('FAILED:', failed.map(result => result.id).join(', '))
  process.exitCode = 1
}
