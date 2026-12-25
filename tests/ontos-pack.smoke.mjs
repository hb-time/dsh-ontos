// Offline smoke test for the Ontos bundle. Run with the DSH Node:
//   "$DSH_NODE_EXECUTABLE" /opt/dsh/Basic/ontos/tests/ontos-pack.smoke.mjs
import { createRequire } from 'node:module'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE = join(repo, 'packages', 'host')
const require = createRequire(join(BUNDLE, 'package.json'))
const { parse: parseYaml } = require('yaml')

let failures = 0
const check = (ok, label, detail = '') => {
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`)
}

// 1. Manifest and locales
const pkg = JSON.parse(readFileSync(join(BUNDLE, 'package.json'), 'utf8'))
check(pkg.dsh?.bundle?.patch === './cordis.patch.yml', 'package.json declares dsh.bundle.patch')
check(pkg.type === 'module' && pkg.exports?.['.'] === './index.js', 'package.json exports the plugin entry')
for (const file of ['locale/en.json', 'locale/zh.json']) {
  const locale = JSON.parse(readFileSync(join(BUNDLE, file), 'utf8'))
  check(
    typeof locale.meta?.title === 'string' && locale.meta.title.length > 0
      && typeof locale.meta?.description === 'string' && locale.meta.description.length > 0,
    `${file} has meta.title and meta.description`,
  )
}

// 2. Patch
const patch = parseYaml(readFileSync(join(BUNDLE, 'cordis.patch.yml'), 'utf8'))
const row = patch?.[0]?.insert?.[0]
check(row?.id === 'ontos-skill' && row?.name === pkg.name, 'patch inserts the plugin row', JSON.stringify(row))

// 3. Every file is covered by the manifest `files` list
// Workspace links live in node_modules and are not part of the shipped bundle.
const walk = (dir) => readdirSync(dir).flatMap((name) => {
  if (name === 'node_modules') return []
  const full = join(dir, name)
  const stat = statSync(full)
  if (stat.isSymbolicLink()) return []
  return stat.isDirectory() ? walk(full) : [full]
})
const allFiles = walk(BUNDLE).map((f) => relative(BUNDLE, f)).filter((f) => f !== 'package.json')
const patterns = pkg.files.map((p) => new RegExp(`^${p.replaceAll('.', '\\.').replaceAll('*', '[^/]*')}(/.*)?$`))
const uncovered = allFiles.filter((f) => !patterns.some((re) => re.test(f)))
check(uncovered.length === 0, 'manifest files[] covers every bundle file', uncovered.join(', '))

// 3b. Client wiring and loader artifact
const client = pkg.dsh?.client
check(client?.platform === 'web' && client?.immediately === true && Array.isArray(client?.inject)
  && client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'), 'package.json declares dsh.client for the web platform')
check(pkg.exports?.['./client'] === './client.js' && pkg.files.includes('client.js'), 'client.js is exported and packaged')
const clientSource = readFileSync(join(BUNDLE, 'client.js'), 'utf8')
check(clientSource.includes('__ModuleLoader__.load') && clientSource.includes("id: '@local/ontos'")
  && clientSource.includes('conversation.composer.dock') && !clientSource.includes("require('react-dom')")
  && !clientSource.includes('document.body'), 'client module uses the loader format and a dock slot only')

// 4. Relative Markdown links resolve
const missing = []
for (const file of allFiles.filter((f) => f.endsWith('.md'))) {
  const text = readFileSync(join(BUNDLE, file), 'utf8')
  for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = match[1]
    if (/^(https?:|file:|mailto:|#)/.test(target)) continue
    const [path] = target.split('#')
    if (path === undefined || path === '') continue
    try {
      statSync(resolve(BUNDLE, file, '..', decodeURIComponent(path)))
    } catch {
      missing.push(`${file} -> ${target}`)
    }
  }
}
check(missing.length === 0, 'relative links in Markdown resolve', missing.join('; '))

// 5. Provider behaviour through apply()
const module = await import(join(BUNDLE, 'index.js'))
let provider
const emptyTools = { register() { return () => {} }, getAll() { return [] }, definitions() { return [] }, get() { return undefined }, executable() { return undefined } }
module.apply({
  skills: { registerProvider: (create) => { provider = create() } },
  tools: emptyTools,
  effect(fn) { fn() },
  get() { return undefined },
})
check(module.name === 'ontos-skill' && module.inject?.includes('skills'), 'plugin exports name and inject')
const candidates = await provider.list({})
const candidate = candidates[0]
check(candidates.length === 1 && candidate.name === 'ontos', 'provider lists one skill', candidate?.name)
check(candidate.description.length > 0 && candidate.description.length <= 500, 'description fits the catalog limit', `${candidate.description.length} chars`)
check(candidate.rank === 600 && candidate.source === 'bundled' && candidate.invocation.modelInvocable && candidate.invocation.userInvocable, 'candidate rank, source and invocation')
const definition = await provider.get(candidate, {})
check(definition.name === candidate.name && definition.provider === provider.name, 'definition identity matches the candidate')
check(definition.resourceBase?.kind === 'directory' && definition.resourceBase.path.endsWith('/skills/ontos'), 'resource base points at the skill directory', definition.resourceBase?.path)
check(definition.content.startsWith('# Ontos（PM）· 完整意涵'), 'skill body is SKILL.md', `${definition.content.length} chars, ${definition.content.split('\n').length} lines`)

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
