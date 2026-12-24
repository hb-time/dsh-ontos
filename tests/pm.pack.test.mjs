/**
 * Offline tests for the Ontos Pack runtime.
 *
 *   "$DSH_NODE_EXECUTABLE" /opt/dsh/Basic/pm.pack.test.mjs
 *
 * Covers:
 *   1. manifest parsing (YAML through the DSH installation, forgiving fallbacks)
 *   2. V1–V8 validation of the five normative examples in
 *      `skills/ontos/examples/` (all must be clean)
 *   3. one counterexample per rule V1–V8, each of which must be reported
 *   4. the `dsh/pack` provider: list / get / validate / reload through a fake hub
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import {
  loadYamlParser,
  parseManifest,
  validateManifest,
  validateText,
} from '@ontos/core/pack.js'
import { packsProvider } from '@ontos/core/providers/pack.js'
import { configureDshPackYaml } from '../packages/host/src/pack-yaml.js'

// The kernel is dependency-free: the host supplies the Harness installation's
// YAML parser anchors before any manifest is parsed.
configureDshPackYaml()

const EXAMPLES_DIR = fileURLToPath(new URL('../packages/host/skills/ontos/examples/', import.meta.url))
const EXAMPLE_NAMES = ['eda', 'ui', 'bench', 'gh', 'bringup']

let failures = 0
const results = []
function check(label, condition, detail = '') {
  const ok = Boolean(condition)
  results.push({ label, ok, detail })
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail && !ok ? `  — ${detail}` : ''}`)
}

const exampleText = name => readFileSync(`${EXAMPLES_DIR}${name}.pack.yaml`, 'utf8')
const readText = file => readFileSync(file, 'utf8')

function ruleList(report) {
  return (report.errors ?? []).map(error => `${error.rule}@${error.path}: ${error.message}`)
}
function warningList(report) {
  return (report.warnings ?? []).map(warning => `${warning.rule}@${warning.path}: ${warning.message}`)
}

function hasRule(report, rule, severity = 'errors') {
  const entries = severity === 'warnings' ? report.warnings ?? [] : report.errors ?? []
  return entries.some(entry => entry.rule === rule)
}

console.log('── 1. manifest parsing ──────────────────────────────────────────────')

check('yaml parser resolved from the DSH installation', loadYamlParser() !== undefined,
  'the examples are YAML; without a parser they cannot be validated')

const parsedBench = parseManifest(exampleText('bench'))
check('parseManifest parses a YAML manifest', parsedBench.ok === true, parsedBench.message ?? '')
check('parseManifest keeps the parsed document', parsedBench.ok && parsedBench.manifest?.pack === 'bench')

const parsedJson = parseManifest(JSON.stringify({ pm: '2.0', pack: 'demo', version: '1.0.0', title: 'Demo', owner: 'demo@example.com', kinds: [] }))
check('parseManifest accepts JSON payloads', parsedJson.ok === true, parsedJson.message ?? '')

let threw = false
let emptyParse
try {
  emptyParse = parseManifest('')
} catch {
  threw = true
}
check('parseManifest never throws on empty text', threw === false && emptyParse?.ok === false && emptyParse?.code === 'INVALID_ARGUMENT')
check('parseManifest rejects non-string input without throwing', parseManifest(null).ok === false)

let badYaml
threw = false
try {
  badYaml = parseManifest('pm: "2.0"\nkinds: [unclosed\n  - broken')
} catch {
  threw = true
}
check('parseManifest reports malformed YAML without throwing', threw === false && badYaml?.ok === false && typeof badYaml?.code === 'string')

const notManifest = parseManifest('- just\n- a\n- list\n')
check('parseManifest rejects a non-mapping document', notManifest.ok === false && notManifest.code === 'INVALID_ARGUMENT')

check('validateText turns parse failures into a PARSE error', hasRule(validateText('{"nope": '), 'PARSE'))

console.log('── 2. normative examples (V1–V8 must all pass) ─────────────────────')

for (const name of EXAMPLE_NAMES) {
  const report = validateText(exampleText(name))
  const detail = report.ok
    ? `kinds=${report.summary.kinds} actions=${report.summary.actions} intents=${report.summary.intents} maxRisk=${report.summary.maxRisk}`
    : [...ruleList(report), ...warningList(report)].join(' | ')
  check(`example ${name}.pack.yaml passes V1–V8`, report.ok, detail)
  check(`example ${name}.pack.yaml has no warnings`, (report.warnings ?? []).length === 0,
    warningList(report).join(' | '))
  check(`example ${name}.pack.yaml reports pack "${name}"`, report.summary.pack === name,
    String(report.summary.pack))
}

const edaReport = validateText(exampleText('eda'))
check('summary counts eda kinds/actions/intents', edaReport.summary.kinds === 5 && edaReport.summary.actions === 12 && edaReport.summary.intents === 1,
  JSON.stringify(edaReport.summary))
check('summary reports the highest risk level (bench has R4)', validateText(exampleText('bench')).summary.maxRisk === 'R4')
check('bringup is an intents-only Pack', validateText(exampleText('bringup')).summary.kinds === 0)

console.log('── 3. counterexamples, one per rule V1–V8 ──────────────────────────')

/** A small manifest that passes every rule; mutations below isolate one rule each. */
const baseManifest = () => ({
  pm: '2.0',
  pack: 'demo',
  version: '1.0.0',
  title: 'Demo device pack',
  owner: 'demo@example.com',
  kinds: [{
    kind: 'device',
    title: 'Demo device',
    uri: 'pm://demo/device/{id}',
    root: true,
    reconcile: 'direct',
    traits: ['Switchable'],
    fields: {
      'spec.on': { type: 'bool', access: 'rw', risk: 'R1', safeValue: false },
      'status.on': { type: 'bool', access: 'r' },
    },
    actions: {
      toggle: { risk: 'R1', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
    },
  }],
  intents: [],
  monitors: [],
})

const baseReport = validateManifest(baseManifest())
check('base fixture passes every rule', baseReport.ok && baseReport.errors.length === 0,
  ruleList(baseReport).join(' | '))

// V1 — declared trait requirements (Switchable: spec.on + status.on + toggle).
const v1MissingField = baseManifest()
delete v1MissingField.kinds[0].fields['spec.on']
delete v1MissingField.kinds[0].fields['status.on']
const v1Report = validateManifest(v1MissingField)
check('V1 reports a trait with missing required fields', hasRule(v1Report, 'V1') && v1Report.ok === false,
  ruleList(v1Report).join(' | '))

const v1MissingAction = baseManifest()
delete v1MissingAction.kinds[0].actions.toggle
const v1bReport = validateManifest(v1MissingAction)
check('V1 reports a trait with a missing required action', hasRule(v1bReport, 'V1'),
  ruleList(v1bReport).join(' | '))

const v1WrongType = baseManifest()
v1WrongType.kinds[0].fields['spec.on'] = { type: 'string', access: 'rw', risk: 'R1' }
const v1cReport = validateManifest(v1WrongType)
check('V1 reports a type-incompatible trait field', hasRule(v1cReport, 'V1'),
  ruleList(v1cReport).join(' | '))

// V2 — risk >= R3 without safeState / Stoppable / sim (+ watchdog warning).
const v2Manifest = baseManifest()
v2Manifest.kinds[0].actions.danger = { risk: 'R3', idempotent: false, allowedIn: ['ready'], returns: 'result', compensate: 'none' }
const v2Report = validateManifest(v2Manifest)
check('V2 reports missing safeState/Stoppable/sim for R3', hasRule(v2Report, 'V2') && v2Report.ok === false,
  ruleList(v2Report).join(' | '))
check('V2 warns about a missing watchdog', hasRule(v2Report, 'V2', 'warnings'),
  warningList(v2Report).join(' | '))

// V3 — quantity without a unit.
const v3Manifest = baseManifest()
v3Manifest.kinds[0].fields['spec.load'] = { type: 'quantity', access: 'rw', risk: 'R1' }
const v3Report = validateManifest(v3Manifest)
check('V3 reports a quantity field without a unit', hasRule(v3Report, 'V3') && v3Report.ok === false,
  ruleList(v3Report).join(' | '))

// V4 — async writable numeric field without tolerance (warning, not error).
const v4Manifest = baseManifest()
v4Manifest.kinds[0].reconcile = 'async'
v4Manifest.kinds[0].fields['spec.brightness'] = { type: 'float', access: 'rw', risk: 'R1' }
const v4Report = validateManifest(v4Manifest)
check('V4 warns about an async writable field without tolerance',
  hasRule(v4Report, 'V4', 'warnings') && v4Report.ok === true,
  [...ruleList(v4Report), ...warningList(v4Report)].join(' | '))

// V5 — side-effecting action without compensate.
const v5Manifest = baseManifest()
v5Manifest.kinds[0].actions.configure = { risk: 'R1', idempotent: false, allowedIn: ['ready'], returns: 'result' }
const v5Report = validateManifest(v5Manifest)
check('V5 reports a side-effecting action without compensate', hasRule(v5Report, 'V5') && v5Report.ok === false,
  ruleList(v5Report).join(' | '))

// V6 — non-standard verb, unknown action and unknown field in a plan.
const v6VerbManifest = baseManifest()
v6VerbManifest.intents = [{ id: 'demo.activate', patterns: ['activate {target}'], plan: [{ verb: 'activate', uri: 'pm://demo/device/x' }] }]
const v6VerbReport = validateManifest(v6VerbManifest)
check('V6 reports a non-standard plan verb', hasRule(v6VerbReport, 'V6') && v6VerbReport.ok === false,
  ruleList(v6VerbReport).join(' | '))

const v6ActionManifest = baseManifest()
v6ActionManifest.intents = [{ id: 'demo.explode', patterns: ['explode {target}'], plan: [{ verb: 'invoke', uri: 'pm://demo/device/x', action: 'explode' }] }]
const v6ActionReport = validateManifest(v6ActionManifest)
check('V6 reports a plan action that is not declared', hasRule(v6ActionReport, 'V6'),
  ruleList(v6ActionReport).join(' | '))

const v6FieldManifest = baseManifest()
v6FieldManifest.intents = [{ id: 'demo.tune', patterns: ['tune {target}'], plan: [{ verb: 'update', uri: 'pm://demo/device/x', spec: { nope: 1 } }] }]
const v6FieldReport = validateManifest(v6FieldManifest)
check('V6 reports a plan field that is not declared', hasRule(v6FieldReport, 'V6'),
  ruleList(v6FieldReport).join(' | '))

// V7 — URI template variable that no spec field, config or discovery provides.
const v7Manifest = baseManifest()
v7Manifest.kinds[0].uri = 'pm://demo/device/{unboundVariableXyz}'
const v7Report = validateManifest(v7Manifest)
check('V7 reports an underivable URI template variable', hasRule(v7Report, 'V7') && v7Report.ok === false,
  ruleList(v7Report).join(' | '))

const v7BoundManifest = baseManifest()
v7BoundManifest.kinds[0].uri = 'pm://demo/device/{deviceSerial}'
v7BoundManifest.kinds[0].discovery = { via: ['usb'], fingerprint: '{vendor}:{deviceSerial}' }
check('V7 accepts variables bound by discovery info', validateManifest(v7BoundManifest).ok === true,
  ruleList(validateManifest(v7BoundManifest)).join(' | '))

// V8 — non-root kind without belongs_to.
const v8Manifest = baseManifest()
v8Manifest.kinds.push({
  kind: 'member',
  title: 'Demo member',
  uri: 'pm://demo/member/{serial}',
  reconcile: 'direct',
  fields: { 'status.serial': { type: 'string', access: 'r' } },
})
const v8Report = validateManifest(v8Manifest)
check('V8 reports a non-root kind without belongs_to', hasRule(v8Report, 'V8') && v8Report.ok === false,
  ruleList(v8Report).join(' | '))

const v8FixedManifest = baseManifest()
v8FixedManifest.kinds.push({
  kind: 'member',
  title: 'Demo member',
  uri: 'pm://demo/member/{serial}',
  reconcile: 'direct',
  fields: { 'status.serial': { type: 'string', access: 'r' } },
  relations: [{ role: 'belongs_to', to: 'demo/device' }],
})
check('V8 accepts a belongs_to relation', validateManifest(v8FixedManifest).ok === true,
  ruleList(validateManifest(v8FixedManifest)).join(' | '))

const ruleChecks = results.filter(entry => /^(V\d)\b/.test(entry.label))
const rulesCovered = [...new Set(ruleChecks.map(entry => entry.label.slice(0, 2)))]
check('counterexamples cover V1 through V8', rulesCovered.length === 8 && rulesCovered.every(rule => ruleChecks.some(entry => entry.label.startsWith(rule))),
  `covered: ${rulesCovered.sort().join(', ')}`)

console.log('── 4. dsh/pack provider ─────────────────────────────────────────────')

const fakeCtx = { get: () => undefined }
const fakeHub = {}
const provider = packsProvider(fakeCtx, { packDirs: [EXAMPLES_DIR] })

check('provider exposes kind "pack"', provider.kind === 'pack')
check('provider declares validate/reload actions',
  Object.keys(provider.actions).sort().join(',') === 'reload,validate')
check('kindDescribe lists exactly the provider actions',
  Object.keys(provider.kindDescribe().actions).sort().join(',') === Object.keys(provider.actions).sort().join(','))
check('kindDescribe lists exactly the actionSpecs',
  Object.keys(provider.kindDescribe().actions).sort().join(',') === Object.keys(provider.actionSpecs).sort().join(','))
check('provider action risks are declared', provider.actionSpecs.validate.risk === 'R0' && provider.actionSpecs.reload.risk === 'R1')

const matters = await provider.list(fakeHub)
check('list returns one Matter per Pack (5)', Array.isArray(matters) && matters.length === 5,
  `got ${matters?.length}`)
const ids = matters.map(matter => matter.id).sort()
check('list discovers every example Pack', ids.join(',') === 'bench,bringup,eda,gh,ui', ids.join(','))
check('Pack Matters carry the canonical URI', matters.every(matter => matter.uri === `pm://dsh/pack/${matter.id}`))
check('Pack Matters declare the dsh/pack kind', matters.every(matter => matter.kind === 'dsh/pack'))
check('Pack Matters belong to the hub', matters.every(matter => matter.relations?.some(relation => relation.role === 'belongs_to' && relation.uri === 'pm://dsh/hub/self')))

const benchMatter = await provider.get(fakeHub, 'bench')
check('get("bench") returns the Pack Matter', benchMatter?.id === 'bench' && benchMatter?.uri === 'pm://dsh/pack/bench')
check('Pack status carries the manifest summary', benchMatter?.status?.version === '1.3.0'
  && benchMatter?.status?.pack === 'bench'
  && benchMatter?.status?.title?.includes('实验台')
  && benchMatter?.status?.maturity === 'L5'
  && benchMatter?.status?.valid === true
  && benchMatter?.status?.errors === 0
  && benchMatter?.status?.warnings === 0
  && benchMatter?.status?.kinds.includes('psu')
  && benchMatter?.status?.path.endsWith('bench.pack.yaml'),
  JSON.stringify(benchMatter?.status))
check('get() is unknown-safe', (await provider.get(fakeHub, 'no-such-pack')) === undefined)

const inlineValidate = await provider.actions.validate(fakeHub, benchMatter, { text: exampleText('bench') })
check('validate({text}) returns the full V1–V8 report',
  inlineValidate.ok === true && inlineValidate.data.ok === true
  && inlineValidate.data.summary.pack === 'bench'
  && Array.isArray(inlineValidate.data.errors) && Array.isArray(inlineValidate.data.warnings),
  inlineValidate.message ?? JSON.stringify(inlineValidate.data?.summary))

const pathValidate = await provider.actions.validate(fakeHub, benchMatter, { path: `${EXAMPLES_DIR}gh.pack.yaml` })
check('validate({path}) validates a manifest file', pathValidate.ok === true && pathValidate.data.ok === true && pathValidate.data.summary.pack === 'gh',
  pathValidate.message ?? '')

const badValidate = await provider.actions.validate(fakeHub, benchMatter, { text: 'pm: "2.0"\npack: broken\n' })
check('validate() reports an invalid manifest without failing the call',
  badValidate.ok === true && badValidate.data.ok === false && badValidate.data.errors.length > 0,
  badValidate.message ?? '')

const noArgValidate = await provider.actions.validate(fakeHub, benchMatter, {})
check('validate() falls back to the Pack matter manifest path',
  noArgValidate.ok === true && noArgValidate.data.ok === true, noArgValidate.message ?? '')

const missingValidate = await provider.actions.validate(fakeHub, benchMatter, { path: `${EXAMPLES_DIR}missing.pack.yaml` })
check('validate() maps a missing file to NOT_FOUND', missingValidate.ok === false && missingValidate.code === 'NOT_FOUND')

const reload = await provider.actions.reload(fakeHub, benchMatter, {})
check('reload clears the cache and rescans', reload.ok === true && reload.data.packs === 5 && reload.data.names.includes('bench'),
  JSON.stringify(reload.data))
check('list still returns five Packs after reload', (await provider.list(fakeHub)).length === 5)

const emptyProvider = packsProvider(fakeCtx, {})
check('provider defaults to no Pack directories', (await emptyProvider.list(fakeHub)).length === 0)

console.log('── summary ─────────────────────────────────────────────────────────')

const ruleRows = ['V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'V7', 'V8'].map(rule => {
  const checks = results.filter(entry => entry.label.startsWith(`${rule} `))
  return `${rule}: ${checks.every(entry => entry.ok) ? 'PASS' : 'FAIL'} (${checks.filter(entry => entry.ok).length}/${checks.length})`
})
console.log(ruleRows.join('  '))
console.log(`${failures === 0 ? 'ALL PASS' : 'FAILURES'}  ${results.length - failures}/${results.length} checks passed`)
process.exit(failures === 0 ? 0 : 1)
