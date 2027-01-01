/**
 * YAML parser anchor for the kernel's pack reader.
 *
 * `@ontos/core` declares no `yaml` dependency on purpose: the parser that ships
 * inside the Harness installation is resolved from this host instead. The core
 * keeps a dependency-free fallback, so a headless test still validates JSON
 * manifests when no parser is reachable.
 */

import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { configureYamlParsing } from '@ontos/core/pack.js'

/**
 * Known installation of the Harness that carries `yaml` in its node_modules.
 * Used when neither a local resolution nor `DSH_INSTALL_DIR` finds a parser.
 */
const DSH_PACKAGE_ANCHOR = '/opt/dsh/.npm/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh/package.json'

/**
 * Anchor files that let `createRequire` resolve the `yaml` package exactly like
 * the Harness runtime resolves its own dependencies.
 * @returns {string[]} candidate anchor paths, most specific first
 */
export function dshPackYamlAnchors() {
  const hostPackage = fileURLToPath(new URL('../package.json', import.meta.url))
  const anchors = [
    // Standalone and workspace installs resolve `yaml` from this package first.
    hostPackage,
    fileURLToPath(import.meta.url),
    DSH_PACKAGE_ANCHOR,
  ]
  const installDir = process.env.DSH_INSTALL_DIR
  if (typeof installDir === 'string' && installDir.length > 0) {
    try {
      const absolute = resolve(installDir)
      anchors.push(join(absolute, 'package.json'))
      let directory = absolute
      for (let depth = 0; depth < 8; depth += 1) {
        anchors.push(join(directory, '__ontos_resolve__.js'))
        const parent = dirname(directory)
        if (parent === directory) break
        directory = parent
      }
    } catch { /* an unreadable env var simply keeps the known anchor */ }
  }
  return anchors
}

let configured = false

/**
 * Point the kernel at a `yaml` parser (idempotent).
 * Standalone resolves the host package's own dependency; the DSH plugin path
 * still falls back to the Harness installation anchors.
 * `createBus` calls this before the first manifest is parsed; tests that read
 * manifests directly call it themselves.
 */
export function configureDshPackYaml() {
  if (configured) return
  configured = true
  configureYamlParsing({ anchors: dshPackYamlAnchors() })
}
