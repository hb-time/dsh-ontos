/**
 * Offline tests for the Ontos Pack distribution registry.
 *
 *   "$DSH_NODE_EXECUTABLE" /opt/dsh/Basic/pm.registry.test.mjs
 *
 * Covers:
 *   1. Ed25519 signing / verification primitives (`signManifest`, `verifyManifest`)
 *   2. registry document creation, signed + unsigned registration, save/load
 *   3. integrity failures: tampered manifest (DIGEST_MISMATCH), foreign key
 *      (SIGNATURE_INVALID), unsigned (UNSIGNED), missing key (NO_KEY)
 *   4. registration preconditions: invalid manifest, duplicate / overwrite
 *   5. `refresh()` classifying entries verified / stale / missing
 *   6. the `dsh/registry` provider: list / get / describe / verify / refresh /
 *      register through a fake hub
 */

import { createHash, generateKeyPairSync } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createRegistry, signManifest, verifyManifest, verifyPackDir } from '@ontos/core/registry.js'
import { registryProvider } from '@ontos/core/providers/registry.js'
import { configureDshPackYaml } from '../packages/host/src/pack-yaml.js'

// Signed manifests are YAML: the kernel borrows the Harness installation parser.
configureDshPackYaml()

const EXAMPLES_DIR = fileURLToPath(new URL('../packages/host/skills/ontos/examples/', import.meta.url))

let failures = 0
const results = []
function check(label, condition, detail = '') {
  const ok = Boolean(condition)
  results.push({ label, ok })
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail && !ok ? `  — ${detail}` : ''}`)
}

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex')
const readText = path => readFileSync(path, 'utf8')
const exampleText = name => readText(`${EXAMPLES_DIR}${name}.pack.yaml`)

function makeKeypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }),
  }
}

const keypair = makeKeypair()
const otherKeypair = makeKeypair()

const benchText = exampleText('bench')
const bringupText = exampleText('bringup')
const uiText = exampleText('ui')

// One throwaway directory holds every copied manifest and the registry file.
const tempRoot = mkdtempSync(join(tmpdir(), 'pm-registry-'))
const benchDir = join(tempRoot, 'bench')
const bringupDir = join(tempRoot, 'bringup')
const uiDir = join(tempRoot, 'ui')
const brokenDir = join(tempRoot, 'broken')
const bench131Dir = join(tempRoot, 'bench-131')
const registryFile = join(tempRoot, 'pm.registry.json')
const benchManifest = join(benchDir, 'pm.pack.yaml')
const bringupManifest = join(bringupDir, 'pm.pack.yaml')
const uiManifest = join(uiDir, 'pm.pack.yaml')
const brokenManifest = join(brokenDir, 'pm.pack.yaml')
const bench131Manifest = join(bench131Dir, 'pm.pack.yaml')

for (const dir of [benchDir, bringupDir, uiDir, brokenDir, bench131Dir]) mkdirSync(dir, { recursive: true })
copyFileSync(`${EXAMPLES_DIR}bench.pack.yaml`, benchManifest)
copyFileSync(`${EXAMPLES_DIR}bringup.pack.yaml`, bringupManifest)
copyFileSync(`${EXAMPLES_DIR}ui.pack.yaml`, uiManifest)
// Same manifest with a different version: used for the duplicate-registration rule.
const benchText131 = benchText.replace('version: 1.3.0', 'version: 1.3.1')
writeFileSync(bench131Manifest, benchText131, 'utf8')
// Structurally invalid manifest: valid YAML, but missing required fields.
const brokenText = 'pm: "2.0"\npack: broken\nversion: nope\n'
writeFileSync(brokenManifest, brokenText, 'utf8')

const fakeHub = {}
const fakeCtx = { get: () => undefined }

function tampered() {
  return benchText.replace('title:', 'title: tampered')
}

try {
  // ── 1. Ed25519 signing primitives ─────────────────────────────────────────
  console.log('── 1. Ed25519 signing ───────────────────────────────────────────────')

  const signed = signManifest(benchText, keypair.privatePem)
  check('signManifest uses the ed25519 algorithm', signed.algorithm === 'ed25519')
  check('signManifest records the sha256 of the exact text', signed.manifestSha256 === sha256(benchText))
  check('signManifest returns an SPKI public key PEM', typeof signed.publicKey === 'string' && signed.publicKey.includes('BEGIN PUBLIC KEY'))
  check('signManifest returns a base64 signature', typeof signed.signature === 'string' && signed.signature.length > 0)
  check('signManifest records an ISO signedAt timestamp', typeof signed.signedAt === 'string' && !Number.isNaN(Date.parse(signed.signedAt)))

  let signThrew = false
  try {
    signManifest(benchText, 'not a pem')
  } catch {
    signThrew = true
  }
  check('signManifest rejects an invalid private key', signThrew)

  const signedEntry = {
    pack: 'bench', version: '1.3.0', path: benchManifest,
    manifestSha256: signed.manifestSha256,
    publicKey: signed.publicKey, signature: signed.signature,
    algorithm: signed.algorithm, signedAt: signed.signedAt,
  }

  const goodReport = verifyManifest(benchText, signedEntry)
  check('verifyManifest accepts a valid signature', goodReport.ok === true && goodReport.code === 'OK' && goodReport.verified === true)
  const noKeyReport = verifyManifest(benchText, { ...signedEntry, publicKey: undefined })
  check('verifyManifest without a public key is integrity-only (NO_KEY)',
    noKeyReport.ok === true && noKeyReport.code === 'NO_KEY' && noKeyReport.verified === false && noKeyReport.warnings.includes('no_key'))

  // ── 2. registry controller: signed registration ──────────────────────────
  console.log('── 2. registry controller ───────────────────────────────────────────')

  const registry = createRegistry({ file: registryFile })
  const initial = registry.load()
  check('load() on a missing registry file reports an empty document', initial.ok === true && initial.exists === false && initial.packs === 0)
  check('status() describes an empty, unsaved registry',
    registry.status().packs === 0 && registry.status().signed === 0 && registry.status().file === resolve(registryFile))

  const benchRegister = registry.register({ manifestPath: benchManifest, privateKeyPem: keypair.privatePem })
  const entry = benchRegister.entry
  check('register() accepts a valid signed manifest', benchRegister.ok === true && benchRegister.saved === true)
  check('entry records pack/version/path', entry.pack === 'bench' && entry.version === '1.3.0' && entry.path === resolve(benchManifest))
  check('entry records the sha256 digest', entry.manifestSha256 === sha256(benchText))
  check('entry records publicKey + signature + algorithm', entry.publicKey === signed.publicKey && typeof entry.signature === 'string' && entry.algorithm === 'ed25519')
  check('entry records signedAt', typeof entry.signedAt === 'string' && !Number.isNaN(Date.parse(entry.signedAt)))
  check('registered manifest verifies as signed', verifyManifest(benchText, entry).verified === true)
  check('registry.get() returns a copy of a registered entry', registry.get('bench')?.pack === 'bench' && registry.get('nope') === undefined)

  const verifyDir = verifyPackDir(benchDir, entry)
  check('verifyPackDir() resolves <dir>/pm.pack.yaml and verifies it',
    verifyDir.ok === true && verifyDir.verified === true && verifyDir.code === 'OK' && verifyDir.path === resolve(benchManifest))

  check('save() writes the registry document', existsSync(registryFile) && registry.status().dirty === false)
  const savedDoc = JSON.parse(readText(registryFile))
  check('registry document shape is {version:1, updatedAt, packs[]}',
    savedDoc.version === 1 && typeof savedDoc.updatedAt === 'string' && !Number.isNaN(Date.parse(savedDoc.updatedAt)) && Array.isArray(savedDoc.packs) && savedDoc.packs.length === 1)

  const reloaded = createRegistry({ file: registryFile })
  const reloadReport = reloaded.load()
  check('load() round-trips the saved registry',
    reloadReport.ok === true && reloadReport.exists === true && reloadReport.packs === 1
    && reloaded.get('bench')?.manifestSha256 === sha256(benchText))

  // ── 3. integrity and signature failures ──────────────────────────────────
  console.log('── 3. verify result codes ───────────────────────────────────────────')

  const tamperedReport = verifyManifest(tampered(), entry)
  check('a tampered manifest is DIGEST_MISMATCH and not ok',
    tamperedReport.ok === false && tamperedReport.code === 'DIGEST_MISMATCH' && tamperedReport.verified === false
    && tamperedReport.expected === entry.manifestSha256 && tamperedReport.actual === sha256(tampered()))

  const foreignKeyReport = verifyManifest(benchText, { ...entry, publicKey: otherKeypair.publicPem })
  check('the same text with a different public key is SIGNATURE_INVALID and not ok',
    foreignKeyReport.ok === false && foreignKeyReport.code === 'SIGNATURE_INVALID' && foreignKeyReport.verified === false)

  const unsignedRegister = registry.register({ manifestPath: bringupManifest })
  const unsignedEntry = unsignedRegister.entry
  check('register() without a private key stores an unsigned entry',
    unsignedRegister.ok === true && unsignedEntry.signature === undefined && unsignedEntry.publicKey === undefined)
  const unsignedReport = verifyManifest(bringupText, unsignedEntry)
  check('an unsigned entry is integrity-only: ok, verified:false, warning "unsigned"',
    unsignedReport.ok === true && unsignedReport.verified === false && unsignedReport.code === 'UNSIGNED'
    && unsignedReport.warnings.includes('unsigned'))
  check('an unsigned entry still catches tampering', verifyManifest(`${bringupText}\n# tampered`, unsignedEntry).code === 'DIGEST_MISMATCH')

  // ── 4. registration preconditions ───────────────────────────────────────
  console.log('── 4. registration preconditions ────────────────────────────────────')

  const invalidRegister = registry.register({ manifestPath: brokenManifest })
  check('register() rejects an invalid manifest with INVALID_ARGUMENT',
    invalidRegister.ok === false && invalidRegister.code === 'INVALID_ARGUMENT'
    && Array.isArray(invalidRegister.details?.errors) && invalidRegister.details.errors.length > 0)

  const missingFileRegister = registry.register({ manifestPath: join(tempRoot, 'missing.pack.yaml') })
  check('register() rejects an unreadable manifest path', missingFileRegister.ok === false && missingFileRegister.code === 'NOT_FOUND')

  check('bench-1.3.1 fixture differs only in version', benchText131 !== benchText && sha256(benchText131) !== sha256(benchText))
  const duplicateRegister = registry.register({ manifestPath: bench131Manifest })
  check('duplicate Pack without overwrite is PRECONDITION_FAILED',
    duplicateRegister.ok === false && duplicateRegister.code === 'PRECONDITION_FAILED')
  check('duplicate refusal keeps the original version', registry.get('bench')?.version === '1.3.0')

  const overwriteRegister = registry.register({ manifestPath: bench131Manifest, privateKeyPem: keypair.privatePem, overwrite: true })
  check('duplicate Pack with overwrite:true replaces the entry',
    overwriteRegister.ok === true && overwriteRegister.replaced === true && registry.get('bench')?.version === '1.3.1')
  check('overwrite keeps one entry per Pack', registry.entries().length === 2)
  check('the overwritten entry verifies against the new text',
    verifyManifest(benchText131, registry.get('bench')).verified === true)
  check('the old text now fails the overwritten entry', verifyManifest(benchText, registry.get('bench')).code === 'DIGEST_MISMATCH')

  const reloaded131 = createRegistry({ file: registryFile })
  reloaded131.load()
  check('save() persisted the overwrite', reloaded131.get('bench')?.version === '1.3.1' && reloaded131.get('bench')?.manifestSha256 === sha256(benchText131))

  // ── 5. refresh: verified / stale / missing ──────────────────────────────
  console.log('── 5. refresh states ────────────────────────────────────────────────')

  const healthyRefresh = registry.refresh()
  check('refresh() reports every on-disk manifest verified',
    healthyRefresh.ok === true && healthyRefresh.summary.total === 2 && healthyRefresh.summary.verified === 2
    && healthyRefresh.summary.stale === 0 && healthyRefresh.summary.missing === 0 && healthyRefresh.summary.signed === 1)
  check('refresh() entries carry a state field', healthyRefresh.entries.every(item => item.state === 'verified'))

  writeFileSync(bench131Manifest, `${benchText131}\n# tampered`)
  const staleRefresh = registry.refresh()
  const staleBench = staleRefresh.entries.find(item => item.pack === 'bench')
  check('refresh() flags a changed manifest as stale (DIGEST_MISMATCH)',
    staleRefresh.summary.stale === 1 && staleRefresh.summary.verified === 1
    && staleBench?.state === 'stale' && staleBench?.reason === 'DIGEST_MISMATCH' && staleBench?.verified === false)
  writeFileSync(bench131Manifest, benchText131, 'utf8')
  const restoredRefresh = registry.refresh()
  check('refresh() returns a restored manifest to verified',
    restoredRefresh.summary.verified === 2 && restoredRefresh.summary.stale === 0 && restoredRefresh.healthy === true)

  rmSync(bringupManifest)
  const brokenRefresh = registry.refresh()
  const missingEntry = brokenRefresh.entries.find(item => item.pack === 'bringup')
  check('refresh() flags a deleted manifest as missing',
    brokenRefresh.summary.missing === 1 && missingEntry?.state === 'missing' && missingEntry?.verified === false && brokenRefresh.summary.verified === 1)
  check('refresh() leaves status.lastRefresh set', registry.status().lastRefresh?.summary?.missing === 1)

  // ── 6. dsh/registry provider ─────────────────────────────────────────────
  console.log('── 6. dsh/registry provider ─────────────────────────────────────────')

  const provider = registryProvider(fakeCtx, { registry })
  check('provider exposes kind "registry"', provider.kind === 'registry')
  check('provider implements exactly verify/refresh/register',
    Object.keys(provider.actions).sort().join(',') === 'refresh,register,verify')
  check('kindDescribe lists exactly the provider actions',
    Object.keys(provider.kindDescribe().actions).sort().join(',') === Object.keys(provider.actions).sort().join(','))
  check('kindDescribe lists exactly the actionSpecs',
    Object.keys(provider.kindDescribe().actions).sort().join(',') === Object.keys(provider.actionSpecs).sort().join(','))
  check('action risks match the distribution layer (verify/refresh R0, register R1)',
    provider.actionSpecs.verify.risk === 'R0' && provider.actionSpecs.refresh.risk === 'R0' && provider.actionSpecs.register.risk === 'R1')

  const matters = await provider.list(fakeHub)
  check('list() returns one Matter per registered Pack', Array.isArray(matters) && matters.length === 2)
  const benchMatter = matters.find(item => item.id === 'bench')
  check('registry Matters carry the canonical URI/kind',
    benchMatter?.uri === 'pm://dsh/registry/bench' && benchMatter?.kind === 'dsh/registry')
  check('registry Matters declare the canonical traits',
    benchMatter?.traits?.join(',') === 'Describable,Configurable')
  check('registry Matters belong to the hub and use the registry meta source',
    benchMatter?.relations?.some(relation => relation.role === 'belongs_to' && relation.uri === 'pm://dsh/hub/self')
    && benchMatter?.meta?.source === 'registry')
  check('registry status carries pack/version/path/digest/verified/signed/reason',
    benchMatter?.status?.pack === 'bench' && benchMatter?.status?.version === '1.3.1'
    && benchMatter?.status?.path === resolve(bench131Manifest) && benchMatter?.status?.manifestSha256 === sha256(benchText131)
    && benchMatter?.status?.verified === true && benchMatter?.status?.signed === true && benchMatter?.status?.reason === 'OK')
  const missingMatter = matters.find(item => item.id === 'bringup')
  check('a missing manifest is projected unverified with reason MISSING',
    missingMatter?.status?.verified === false && missingMatter?.status?.signed === false && missingMatter?.status?.reason === 'MISSING')

  const benchGet = await provider.get(fakeHub, 'bench')
  check('get("bench") returns the Pack Matter', benchGet?.id === 'bench' && benchGet?.uri === 'pm://dsh/registry/bench')
  check('get() is unknown-safe', (await provider.get(fakeHub, 'no-such-pack')) === undefined)

  const detail = await provider.describe(fakeHub, 'bench', benchGet)
  check('describe() returns fields/actions/lifecycle/examples',
    detail?.fields?.['status.verified'] !== undefined && detail?.actions?.verify !== undefined
    && Array.isArray(detail?.lifecycle?.states) && Array.isArray(detail?.examples) && detail.examples.length === 3)
  check('describe() action keys equal the implemented actions',
    Object.keys(detail.actions).sort().join(',') === Object.keys(provider.actions).sort().join(','))

  const verifyAction = await provider.actions.verify(fakeHub, benchMatter, { pack: 'bench' })
  check('verify action returns the full verify report for {pack}',
    verifyAction.ok === true && verifyAction.data.ok === true && verifyAction.data.verified === true
    && verifyAction.data.pack === 'bench' && verifyAction.data.code === 'OK')

  const verifyByPath = await provider.actions.verify(fakeHub, benchMatter, { path: bench131Manifest })
  check('verify action resolves an explicit {path}', verifyByPath.ok === true && verifyByPath.data.verified === true)

  const verifyMissing = await provider.actions.verify(fakeHub, benchMatter, { pack: 'no-such-pack' })
  check('verify action maps an unknown Pack to NOT_FOUND', verifyMissing.ok === false && verifyMissing.code === 'NOT_FOUND')

  const refreshAction = await provider.actions.refresh(fakeHub, benchMatter, {})
  check('refresh action returns the refresh report', refreshAction.ok === true && refreshAction.data.summary.missing === 1)

  const registerAction = await provider.actions.register(fakeHub, benchMatter, { path: uiManifest, privateKeyPem: keypair.privatePem })
  check('register action registers and signs a manifest file',
    registerAction.ok === true && registerAction.data.entry?.pack === 'ui' && registerAction.data.entry?.signature !== undefined && registerAction.data.saved === true)
  check('register action persisted the new entry', registry.get('ui')?.version === '2.0.0')

  const duplicateAction = await provider.actions.register(fakeHub, benchMatter, { path: uiManifest })
  check('register action refuses a duplicate without overwrite',
    duplicateAction.ok === false && duplicateAction.code === 'PRECONDITION_FAILED')

  const overwriteAction = await provider.actions.register(fakeHub, benchMatter, { path: uiManifest, privateKeyPem: keypair.privatePem, overwrite: true })
  check('register action replaces a duplicate with overwrite:true',
    overwriteAction.ok === true && overwriteAction.data.replaced === true)

  const afterRegister = await provider.list(fakeHub)
  check('list() reflects the registered entry', afterRegister.length === 3 && afterRegister.some(item => item.id === 'ui'))
  const uiMatter = afterRegister.find(item => item.id === 'ui')
  check('the newly registered Pack verifies as signed', uiMatter?.status?.verified === true && uiMatter?.status?.signed === true)

  const noRegistry = registryProvider(fakeCtx, {})
  check('provider without a registry lists nothing', (await noRegistry.list(fakeHub)).length === 0)
  const noRegistryAction = await noRegistry.actions.refresh(fakeHub, benchMatter, {})
  check('provider without a registry refuses actions with PRECONDITION_FAILED',
    noRegistryAction.ok === false && noRegistryAction.code === 'PRECONDITION_FAILED')
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log('── summary ─────────────────────────────────────────────────────────')
console.log(`${failures === 0 ? 'ALL PASS' : 'FAILURES'}  ${results.length - failures}/${results.length} checks passed`)
process.exit(failures === 0 ? 0 : 1)
