// Run every offline suite and print one summary line per suite.
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const node = process.env.DSH_NODE_EXECUTABLE ?? process.execPath
const dir = new URL('../tests/', import.meta.url).pathname
const suites = readdirSync(dir).filter(name => name.endsWith('.test.mjs') || name === 'pm.conformance.mjs' || name === 'pm.smoke.mjs' || name === 'programmatter-pack.smoke.mjs').sort()

let failed = 0
for (const suite of suites) {
  const started = Date.now()
  const result = spawnSync(node, [join(dir, suite)], { encoding: 'utf8' })
  const tail = (result.stdout ?? '').trim().split('\n').filter(Boolean).at(-1) ?? (result.stderr ?? '').trim().split('\n')[0] ?? ''
  const ok = result.status === 0
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${suite.padEnd(34)} ${String(Date.now() - started).padStart(5)}ms  ${tail.slice(0, 80)}`)
}
console.log(`\n${suites.length - failed}/${suites.length} suites passed`)
process.exitCode = failed === 0 ? 0 : 1
