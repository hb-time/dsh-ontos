// Standalone host: panel shell, HTTP/RPC, and verbs that do not need DSH.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'pm-standalone-'))
process.env.DSH_BIN = join(tmpdir(), 'pm-standalone-missing-dsh')
process.env.PATH = ''

const { startStandalone } = await import('../packages/host/standalone.js')

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

const runtime = await startStandalone({ port: 0, consolePort: 0, quiet: true })

try {
  const panel = await fetch(`${runtime.url}/`)
  const html = await panel.text()
  check('S01', panel.status === 200 && html.includes('/client.js') && html.includes('/standalone-panel.js'),
    `panel status=${panel.status}`)

  const client = await fetch(`${runtime.url}/client.js`)
  check('S02', client.status === 200 && (await client.text()).includes('__ModuleLoader__'),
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
} finally {
  await runtime.close()
}

const failed = results.filter(result => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} standalone checks passed`)
if (failed.length > 0) {
  console.log('FAILED:', failed.map(result => result.id).join(', '))
  process.exitCode = 1
}
