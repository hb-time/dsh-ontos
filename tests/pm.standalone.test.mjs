// Standalone app: panel and Console start together, state stays outside the source tree.
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createBus } from '../packages/host/index.js'
import { createStandaloneContext } from '../packages/host/src/standalone-context.js'
import { createStandaloneWebServer } from '../packages/host/src/standalone-server.js'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'pm-standalone-dsh-'))
process.env.ONTOS_HOME = mkdtempSync(join(tmpdir(), 'pm-standalone-home-'))
process.env.DSH_BIN = join(tmpdir(), 'pm-standalone-missing-dsh')
process.env.PATH = ''
process.env.ONTOS_MODEL_CHECK = '0'

const { startStandalone } = await import('../packages/host/standalone.js')

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

const runtime = await startStandalone({ port: 0, consolePort: 0, quiet: true, home: process.env.ONTOS_HOME })

try {
  const panel = await fetch(`${runtime.url}/`)
  const html = await panel.text()
  check('S01', panel.status === 200 && html.includes('/client.js') && html.includes('/standalone-panel.js'),
    `panel status=${panel.status}`)

  const client = await fetch(`${runtime.url}/client.js`)
  const clientText = await client.text()
  check('S02', client.status === 200 && clientText.includes('__ModuleLoader__') && clientText.includes('data-pm-task-result'),
    `client status=${client.status}`)

  const react = await fetch(`${runtime.url}/vendor/react.js`)
  const reactDom = await fetch(`${runtime.url}/vendor/react-dom.js`)
  check('S03', react.status === 200 && reactDom.status === 200, `react=${react.status} react-dom=${reactDom.status}`)

  const status = await (await fetch(`${runtime.url}/pm/status`)).json()
  check('S04', status.ok === true && Array.isArray(status.kinds) && status.kinds.some(kind => kind.kind === 'dsh/hub' || kind === 'dsh/hub' || kind?.kind === 'dsh/hub'),
    `kinds=${JSON.stringify(status.kinds)?.slice(0, 120)}`)

  const objects = await (await fetch(`${runtime.url}/pm/objects?kind=dsh/hub&view=full`)).json()
  check('S05', objects.ok === true && objects.items?.some(item => item.uri === 'pm://dsh/hub/self'),
    `hub objects=${objects.items?.length}`)

  const listed = await (await fetch(`${runtime.url}/pm-rpc/pm/verb`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ verb: 'list', args: { kind: 'dsh/pack', view: 'full', limit: 20 } }),
  })).json()
  check('S06', listed.ok === true && listed.value?.ok === true && (listed.value?.data?.total ?? 0) >= 5,
    `packs=${listed.value?.data?.total} code=${listed.value?.code}`)

  const validated = await (await fetch(`${runtime.url}/pm-rpc/pm/verb`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ verb: 'invoke', args: { uri: 'pm://dsh/pack/bench', action: 'validate', args: {} } }),
  })).json()
  check('S07', validated.ok === true && validated.value?.ok === true && Array.isArray(validated.value?.data?.errors) && validated.value.data.errors.length === 0,
    `validate=${validated.value?.code} errors=${validated.value?.data?.errors?.length} message=${validated.value?.message ?? ''}`)

  const skill = await (await fetch(`${runtime.url}/pm-rpc/pm/verb`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ verb: 'invoke', args: { uri: 'pm://dsh/skill/ontos', action: 'load', args: {} } }),
  })).json()
  check('S08', skill.value?.ok === true && String(skill.value?.data?.content ?? '').includes('Ontos'),
    `skill=${skill.value?.code}`)

  const tools = await runtime.hub.list({ kind: 'dsh/tool', limit: 20 })
  check('S09', tools.ok === true && (tools.data?.total ?? 0) === 0 && runtime.hub.syncErrors.tool === undefined,
    `tools=${tools.data?.total} syncError=${runtime.hub.syncErrors.tool ?? ''}`)

  const missingTool = await runtime.hub.invoke('pm://dsh/tool/bash', 'invoke', { args: {} }, { actor: 'human', humanVerified: true })
  check('S10', missingTool.ok === false && (missingTool.code === 'NOT_FOUND' || missingTool.code === 'NOT_SUPPORTED'),
    `tool invoke → ${missingTool.code} ${missingTool.message ?? ''}`)

  const boards = await runtime.hub.list({ kind: 'dsh/workspace_board', view: 'full', limit: 10 })
  check('S11', boards.ok === true && boards.data?.items?.some(item => item.id === 'local'),
    `boards=${boards.data?.items?.map(item => item.id).join(',')}`)

  const created = await runtime.hub.create('dsh/task_card', {
    workspaceId: 'local', title: 'standalone card', goal: 'draft only',
  }, { actor: 'human', humanVerified: true })
  const launch = created.ok
    ? await runtime.hub.invoke(created.data.uri, 'start', {}, { actor: 'human', humanVerified: true })
    : created
  check('S11b', created.ok === true && launch.ok === false && launch.code === 'NOT_SUPPORTED' && String(launch.message ?? '').includes('DSH binary is not available'),
    `create=${created.code} start=${launch.code} ${launch.message ?? ''}`)

  check('S12', typeof runtime.console?.url === 'string' && runtime.console.url.includes('/pm-console'),
    `console=${runtime.console?.url}`)

  const consoleProbe = await fetch(runtime.console.url)
  check('S13', consoleProbe.status === 401 && runtime.home === process.env.ONTOS_HOME
    && existsSync(join(runtime.home, 'console.token'))
    && !runtime.home.startsWith(repo),
    `console=${consoleProbe.status} home=${runtime.home}`)

  const unauth = await fetch(`${runtime.url}/pm-agent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ verb: 'list', kind: 'dsh/hub' }),
  })
  const unauthBody = await unauth.json()
  const token = process.env.ONTOS_AGENT_TOKEN
  const agentList = await fetch(`${runtime.url}/pm-agent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ verb: 'list', kind: 'dsh/hub', actor: 'human' }),
  })
  const agentBody = await agentList.json()
  const denied = await fetch(`${runtime.url}/pm-agent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      verb: 'invoke',
      uri: 'pm://dsh/workspace_board/local',
      action: 'approve_plan',
      actor: 'human',
    }),
  })
  const deniedBody = await denied.json()
  check('S15', unauth.status === 401 && unauthBody.code === 'PERMISSION_DENIED'
    && typeof token === 'string' && token.length >= 16
    && agentBody.ok === true
    && deniedBody.ok === false && deniedBody.code === 'PERMISSION_DENIED',
    `unauth=${unauth.status} list=${agentBody.code} approve=${deniedBody.code}`)
} finally {
  await runtime.close()
}

await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['packages/host/standalone.js', '--port', '0', '--console-port', '0'], {
    cwd: repo,
    env: {
      ...process.env,
      ONTOS_HOME: mkdtempSync(join(tmpdir(), 'pm-standalone-cli-')),
      DSH_HOME: process.env.DSH_HOME,
      DSH_BIN: process.env.DSH_BIN,
      PATH: '',
      ONTOS_MODEL_CHECK: '0',
      ONTOS_BUNDLE_DSH: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  const timer = setTimeout(() => {
    child.kill('SIGTERM')
    reject(new Error(`standalone CLI did not become ready: ${stdout}\n${stderr}`))
  }, 15000)
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  child.on('error', error => {
    clearTimeout(timer)
    reject(error)
  })
  const ready = async () => {
    const panel = stdout.match(/panel\s+(http:\/\/127\.0\.0\.1:\d+)\//)
    const consoleLine = stdout.match(/console\s+(http:\/\/127\.0\.0\.1:\d+\/pm-console)/)
    if (panel === null || consoleLine === null) return false
    const page = await fetch(`${panel[1]}/`)
    const board = await fetch(`${panel[1]}/pm-rpc/pm/verb`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verb: 'list', args: { kind: 'dsh/workspace_board', view: 'full', limit: 5 } }),
    })
    const boardJson = await board.json()
    const consoleRes = await fetch(consoleLine[1])
    check('S14', page.status === 200 && boardJson.ok === true && (boardJson.value?.data?.total ?? 0) >= 1 && consoleRes.status === 401
      && stdout.includes('data ') && !stdout.includes(repo + '/ontos'),
      `page=${page.status} boards=${boardJson.value?.data?.total} console=${consoleRes.status}`)
    child.kill('SIGTERM')
    return true
  }
  child.stdout.on('data', () => { ready().then(done => { if (done) clearTimeout(timer) }).catch(reject) })
  child.on('close', () => {
    clearTimeout(timer)
    resolve()
  })
}).catch(error => {
  check('S14', false, String(error?.message ?? error))
})

// Pipeline harness: a started card launches a live root, stages can be
// recruited, pipe deliver works, and accept_and_merge needs a VALIDATE pass.
{
  const HUMAN = { actor: 'human', humanVerified: true }
  const work = mkdtempSync(join(tmpdir(), 'pm-harness-'))
  const fakeDsh = join(work, 'fake-dsh.mjs')
  writeFileSync(fakeDsh, `#!${process.execPath}
import { stdin } from 'node:process'
const chunks = []
for await (const chunk of stdin) chunks.push(chunk)
const prompt = Buffer.concat(chunks).toString('utf8')
const flag = process.argv.indexOf('--session-id')
const sessionId = flag >= 0 && process.argv[flag + 1] ? process.argv[flag + 1] : 'session-fake-' + Date.now() + '-' + Math.random().toString(16).slice(2)
process.stdout.write(JSON.stringify({ type: 'session', sessionId, cwd: process.cwd() }) + '\\n')
process.stdout.write(JSON.stringify({ type: 'text', text: 'echo:' + prompt.trim().slice(0, 80) }) + '\\n')
process.stdout.write(JSON.stringify({ type: 'final', sessionId, reason: 'completed', text: 'echo:' + prompt.trim().slice(0, 80) }) + '\\n')
`)
  chmodSync(fakeDsh, 0o755)
  const ctx = createStandaloneContext({
    webServer: createStandaloneWebServer(),
    cwd: work,
    pipelineHarness: true,
    env: { ...process.env, DSH_BIN: fakeDsh, DSH_HOME: mkdtempSync(join(tmpdir(), 'pm-harness-home-')), ONTOS_MODEL_CHECK: '0' },
  })
  const bus = createBus(ctx, { registryFile: null, executionsFile: null, pipelineStateFile: null, workspaceBoardStateFile: null, console: { token: null } })
  const waitFor = async (predicate, timeoutMs = 8000) => {
    const startedAt = Date.now()
    while (Date.now() - startedAt < timeoutMs) {
      if (await predicate()) return true
      await new Promise(resolve => setTimeout(resolve, 40))
    }
    return false
  }
  const created = await bus.create('dsh/task_card', { workspaceId: 'local', title: 'pipeline card', goal: 'reply with harness-ok', mode: 'direct' }, HUMAN)
  const startedCard = created.ok ? await bus.invoke(created.data.uri, 'start', {}, HUMAN) : created
  const rootId = startedCard.data?.sessionId
  const settled = rootId === undefined ? false : await waitFor(async () => {
    await bus.sync(HUMAN, { force: true })
    const session = await bus.get(`pm://dsh/session/${rootId}`, { view: 'full' })
    const pipe = await bus.get(`pm://dsh/pipeline/${rootId}`, { view: 'full' })
    const members = pipe.data?.status?.stages?.EXECUTE?.sessions ?? []
    return session.data?.status?.live === true && members.length > 0
  })
  const pipeline = rootId === undefined ? startedCard : await bus.get(`pm://dsh/pipeline/${rootId}`, { view: 'full' })
  const executeMembers = pipeline.data?.status?.stages?.EXECUTE?.sessions ?? []
  check('S19', startedCard.ok === true && startedCard.data?.launched === true && startedCard.data?.scheduler !== 'dsh-headless' && settled && executeMembers.length > 0,
    `start=${startedCard.code} settled=${settled} execute=${executeMembers.length} ${startedCard.message ?? ''}`)
  const recruited = rootId === undefined ? startedCard : await bus.invoke(`pm://dsh/pipeline/${rootId}`, 'recruit', { stage: 'VALIDATE', title: '验收 · 探针', instruction: 'Check the deliverable.' }, HUMAN)
  await bus.sync(HUMAN, { force: true })
  const sent = rootId === undefined ? startedCard : await bus.invoke(`pm://dsh/pipe/${rootId}`, 'send', { from: 'EXECUTE', to: 'VALIDATE', text: 'deliverable is ready' }, HUMAN)
  const delivered = rootId === undefined ? startedCard : await bus.invoke(`pm://dsh/pipe/${rootId}`, 'deliver', {}, HUMAN)
  check('S20', recruited.ok === true && sent.ok === true && delivered.ok === true && (delivered.data?.delivered ?? 0) >= 1,
    `recruit=${recruited.code} deliver=${delivered.code} ${delivered.message ?? ''} delivered=${delivered.data?.delivered}`)
  const selected = rootId === undefined ? startedCard : await bus.invoke(`pm://dsh/session/${rootId}`, 'select_model', { provider: 'llm-relay', model: 'M31F' }, HUMAN)
  const drafted = rootId === undefined ? startedCard : await bus.invoke(`pm://dsh/pipeline/${rootId}`, 'draft_artifact', { title: 'harness note', content: 'draft body' }, HUMAN)
  const artifacts = await bus.list({ kind: 'dsh/artifact', view: 'full', limit: 20 })
  check('S21', selected.ok === true && drafted.ok === true && (artifacts.data?.total ?? 0) >= 1,
    `select=${selected.code} ${selected.message ?? ''} draft=${drafted.code} artifacts=${artifacts.data?.total}`)
  const verdict = rootId === undefined ? startedCard : await bus.invoke(`pm://dsh/pipeline/${rootId}`, 'verdict', { verdict: 'pass', note: 'harness validation passed' }, HUMAN)
  const merged = created.ok ? await bus.invoke(created.data.uri, 'accept_and_merge', {}, HUMAN) : created
  await bus.sync(HUMAN, { force: true })
  const closed = rootId === undefined ? startedCard : await bus.get(`pm://dsh/session/${rootId}`, { view: 'full' })
  check('S22', verdict.ok === true && merged.ok === true && merged.data?.merged === true && closed.data?.status?.live === false,
    `verdict=${verdict.code} merge=${merged.code} ${merged.message ?? ''} live=${closed.data?.status?.live}`)
  ctx.dispose()
}

const failed = results.filter(result => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} standalone checks passed`)
if (failed.length > 0) {
  console.log('FAILED:', failed.map(result => result.id).join(', '))
  process.exitCode = 1
}
