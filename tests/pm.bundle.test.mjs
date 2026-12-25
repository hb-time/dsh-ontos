// Bundled DSH: install when missing, isolate the profile, and leave the user DSH home alone.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DSH_VERSION,
  bundlePaths,
  bundledDshReady,
  ensureBundledProfile,
  ensureDshInstalled,
} from '../packages/host/src/dsh-bundle.js'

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
    }
    if (args[0] === 'plugin') {
      const manifest = JSON.parse(readFileSync(join(paths.profileDir, 'package.json'), 'utf8'))
      manifest.dependencies['@local/ontos'] = `link:${args.at(-1)}`
      manifest.dsh.profile.bundles.push('@local/ontos')
      writeFileSync(join(paths.profileDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
      mkdirSync(join(paths.profileDir, 'node_modules', '@local', 'ontos'), { recursive: true })
    }
    return { status: 0 }
  },
})

const ontosManifest = JSON.parse(readFileSync(join(paths.profileDir, 'package.json'), 'utf8'))
const copiedPatch = readFileSync(join(paths.headlessDir, 'cordis.patch.yml'), 'utf8')
check('B03', profile.profile === 'ontos' && ontosManifest.dsh.profile.bundles.includes('@local/ontos')
  && calls.some(call => call.includes('plugin --profile ontos add')),
  `bundles=${ontosManifest.dsh.profile.bundles.join(',')} calls=${calls.join(' | ')}`)
check('B04', copiedPatch.includes('M31F') && copiedPatch.includes('LLM_RELAY_API_KEY') && !copiedPatch.includes('fixture-not-a-real-key')
  && profile.modelCopied === true && profile.credentialCopied === true,
  `modelCopied=${profile.modelCopied} credentialCopied=${profile.credentialCopied}`)
check('B05', readFileSync(join(userHome, 'profiles', 'web', 'package.json'), 'utf8') === userWebBefore
  && profile.dshHome.startsWith(home) && !profile.dshHome.startsWith(userHome),
  `dshHome=${profile.dshHome}`)
check('B06', calls.some(call => call.includes('--from-default-profile web')) && calls.some(call => call.includes('--profile headless')),
  calls.join(' | '))

const failed = results.filter(result => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} bundle checks passed`)
if (failed.length > 0) {
  console.log('FAILED:', failed.map(result => result.id).join(', '))
  process.exitCode = 1
}
