// Bundled DSH: install when missing, isolate the profile, and leave the user DSH home alone.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DSH_VERSION,
  bundlePaths,
  bundledDshReady,
  ensureBundledProfile,
  ensureDshInstalled,
} from '../packages/host/src/dsh-bundle.js'
import { applyModelSetup, bundledModelStatus } from '../packages/host/src/model-setup.js'

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

const home = mkdtempSync(join(tmpdir(), 'pm-bundle-home-'))
const source = mkdtempSync(join(tmpdir(), 'pm-bundle-source-'))
const userHome = mkdtempSync(join(tmpdir(), 'pm-bundle-user-'))
mkdirSync(join(userHome, 'profiles', 'web'), { recursive: true })
writeFileSync(join(userHome, 'profiles', 'web', 'package.json'), `${JSON.stringify({
  name: 'dsh-profile-web',
  private: true,
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
}, null, 2)}\n`)
const userWebBefore = readFileSync(join(userHome, 'profiles', 'web', 'package.json'), 'utf8')

mkdirSync(join(source, 'profiles', 'headless'), { recursive: true })
writeFileSync(join(source, 'profiles', 'headless', 'cordis.patch.yml'), [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      llm-relay:',
  '        apiKeyEnv: LLM_RELAY_API_KEY',
  '        models:',
  '          - id: M31F',
  '- id: agent-default-model',
  '  config:',
  '    provider: llm-relay',
  '    model: M31F',
  '',
].join('\n'))
writeFileSync(join(source, '.env'), 'LLM_RELAY_API_KEY=fixture-not-a-real-key\n', { mode: 0o600 })

let installs = 0
const paths = bundlePaths(home)
const first = ensureDshInstalled({
  home,
  install({ runtimeDir, packageName, version }) {
    installs += 1
    mkdirSync(join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh'), { recursive: true })
    mkdirSync(join(runtimeDir, 'node_modules', '.bin'), { recursive: true })
    writeFileSync(join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), `${JSON.stringify({ name: packageName, version })}\n`)
    writeFileSync(join(runtimeDir, 'node_modules', '.bin', 'dsh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  },
})
check('B01', first.installed === true && installs === 1 && first.version === DSH_VERSION && bundledDshReady(paths),
  `installed=${first.installed} installs=${installs} version=${first.version}`)

const second = ensureDshInstalled({
  home,
  install() { installs += 1 },
})
check('B02', second.installed === false && installs === 1, `installed=${second.installed} installs=${installs}`)

const calls = []
const profile = ensureBundledProfile({
  home,
  env: { ...process.env, ONTOS_DSH_SOURCE_HOME: source, DSH_HOME: userHome },
  runDsh(args) {
    calls.push(args.join(' '))
    if (args.includes('--from-default-profile')) {
      mkdirSync(paths.profileDir, { recursive: true })
      writeFileSync(join(paths.profileDir, 'package.json'), `${JSON.stringify({
        name: 'dsh-profile-ontos',
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
      }, null, 2)}\n`)
    }
    if (args[0] === '--profile' && args[1] === 'headless') {
      mkdirSync(paths.headlessDir, { recursive: true })
      writeFileSync(join(paths.headlessDir, 'package.json'), '{"name":"dsh-profile-headless"}\n')
      if (!existsSync(join(paths.headlessDir, 'cordis.patch.yml'))) {
        writeFileSync(join(paths.headlessDir, 'cordis.patch.yml'), '# default headless profile\n')
      }
    }
    if (args[0] === 'plugin') {
      const profileName = args[args.indexOf('--profile') + 1]
      const dir = profileName === 'headless' ? paths.headlessDir : paths.profileDir
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      manifest.dependencies = manifest.dependencies ?? {}
      manifest.dsh = manifest.dsh ?? {}
      manifest.dsh.profile = manifest.dsh.profile ?? { bundles: [] }
      manifest.dsh.profile.bundles = Array.isArray(manifest.dsh.profile.bundles) ? manifest.dsh.profile.bundles : []
      manifest.dependencies['@local/ontos'] = `link:${args.at(-1)}`
      if (!manifest.dsh.profile.bundles.includes('@local/ontos')) manifest.dsh.profile.bundles.push('@local/ontos')
      writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
      mkdirSync(join(dir, 'node_modules', '@local', 'ontos'), { recursive: true })
    }
    return { status: 0 }
  },
})

const ontosManifest = JSON.parse(readFileSync(join(paths.profileDir, 'package.json'), 'utf8'))
const copiedPatch = readFileSync(join(paths.headlessDir, 'cordis.patch.yml'), 'utf8')
const headlessManifest = JSON.parse(readFileSync(join(paths.headlessDir, 'package.json'), 'utf8'))
check('B03', profile.profile === 'ontos' && ontosManifest.dsh.profile.bundles.includes('@local/ontos')
  && headlessManifest.dsh?.profile?.bundles?.includes('@local/ontos')
  && calls.some(call => call.includes('plugin --profile ontos add'))
  && calls.some(call => call.includes('plugin --profile headless add')),
  `bundles=${ontosManifest.dsh.profile.bundles.join(',')} headless=${(headlessManifest.dsh?.profile?.bundles ?? []).join(',')} calls=${calls.join(' | ')}`)
check('B04', !copiedPatch.includes('M31F') && !copiedPatch.includes('fixture-not-a-real-key')
  && profile.modelCopied === false && profile.credentialCopied === false
  && existsSync(join(paths.dshHome, '.env')) === false
  && readFileSync(join(source, 'profiles', 'headless', 'cordis.patch.yml'), 'utf8').includes('M31F'),
  `modelCopied=${profile.modelCopied} credentialCopied=${profile.credentialCopied}`)
check('B05', readFileSync(join(userHome, 'profiles', 'web', 'package.json'), 'utf8') === userWebBefore
  && profile.dshHome.startsWith(home) && !profile.dshHome.startsWith(userHome),
  `dshHome=${profile.dshHome}`)
check('B06', calls.some(call => call.includes('--from-default-profile web')) && calls.some(call => call.includes('--profile headless')),
  calls.join(' | '))

const beforeSetup = bundledModelStatus(home, { ONTOS_DSH_SOURCE_HOME: source })
const applied = applyModelSetup(home, {
  baseURL: 'http://llm-relay.service',
  provider: 'llm-relay',
  model: 'M31F',
  importLocalKey: true,
}, { ONTOS_DSH_SOURCE_HOME: source })
const setupPatch = readFileSync(join(paths.headlessDir, 'cordis.patch.yml'), 'utf8')
const setupEnv = readFileSync(join(paths.dshHome, '.env'), 'utf8')
check('B07', beforeSetup.configured === false && applied.configured === true && applied.model === 'M31F'
  && applied.baseURL === 'http://llm-relay.service' && !JSON.stringify(applied).includes('fixture-not-a-real-key'),
  `configured=${applied.configured} model=${applied.model}`)
check('B08', setupPatch.includes('model: M31F') && setupPatch.includes('baseURL: http://llm-relay.service')
  && setupEnv.includes('LLM_RELAY_API_KEY=fixture-not-a-real-key')
  && (statSync(join(paths.dshHome, '.env')).mode & 0o777) === 0o600
  && readFileSync(join(source, '.env'), 'utf8') === 'LLM_RELAY_API_KEY=fixture-not-a-real-key\n',
  'setup wrote bundled home and left the source DSH env unchanged')

const failed = results.filter(result => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} bundle checks passed`)
if (failed.length > 0) {
  console.log('FAILED:', failed.map(result => result.id).join(', '))
  process.exitCode = 1
}
