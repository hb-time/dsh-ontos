// Offline checks for the S03 landing site: token contract, page structure,
// policy copy, interaction hooks, and the design-system document.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = path => readFileSync(join(root, path), 'utf8')

const results = []
function check(id, condition, detail = '') {
  results.push({ id, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${id}${detail ? `  — ${detail}` : ''}`)
}

const tokens = read('site/tokens.css')
const styles = read('site/styles.css')
const html = read('site/index.html')
const app = read('site/app.js')
const favicon = read('site/favicon.svg')
const design = read('DESIGN.md')
const readme = read('README.md')

function token(name) {
  const match = tokens.match(new RegExp(`--${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*([^;]+);`))
  return match ? match[1].replace(/\s+/g, ' ').trim() : null
}
function count(pattern, text) {
  return (text.match(pattern) || []).length
}
function rule(selector) {
  const match = styles.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([\\s\\S]*?)\\n\\}`))
  return match ? match[1] : ''
}
function luminance(hex) {
  const value = hex.replace('#', '')
  const channels = [0, 2, 4].map(index => parseInt(value.slice(index, index + 2), 16) / 255)
    .map(channel => channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4))
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}
function contrast(a, b) {
  const high = Math.max(luminance(a), luminance(b))
  const low = Math.min(luminance(a), luminance(b))
  return (high + 0.05) / (low + 0.05)
}

const siteFiles = ['site/tokens.css', 'site/styles.css', 'site/app.js', 'site/index.html', 'site/favicon.svg', 'DESIGN.md']
const brandFiles = ['brand/ontos-mark.svg', 'brand/ontos-mark-mono.svg', 'brand/ontos-banner.svg', 'BRAND.md', 'packages/host/icon.svg']
check('S01', siteFiles.every(file => existsSync(join(root, file))) && favicon.includes('<svg') && favicon.includes('viewBox')
  && brandFiles.every(file => existsSync(join(root, file)))
  && read('brand/ontos-mark-mono.svg').includes('M 15.38 4.75 A 8 8 0 1 0 19.72 14.1')
  && read('packages/host/icon.svg').includes('M 15.38 4.75 A 8 8 0 1 0 19.72 14.1')
  && favicon.includes('M 15.38 4.75 A 8 8 0 1 0 19.72 14.1')
  && html.includes('aria-label="ontos home"') && !html.includes('aria-label="Ontos home"'), 'site assets + DESIGN.md + brand assets exist')

const baseTokens = [
  ['bg-canvas', '#08090A'], ['bg-l1', '#0F1012'], ['bg-l2', '#16181C'], ['bg-l3', '#1E2128'],
]
check('S02', baseTokens.every(([name, value]) => token(name)?.toUpperCase() === value), 'four surface levels match S03 exactly')

const actionTokens = [
  ['ink-primary', '#F4F5F6'], ['ink-secondary', '#9A9FA8'], ['ink-muted', '#858B94'],
  ['cta-white-bg', '#F4F5F6'], ['cta-white-ink', '#08090A'], ['accent-bg', '#4F5BD5'],
  ['accent-link', '#7C88F5'], ['accent-ink', '#FFFFFF'],
]
check('S03', actionTokens.every(([name, value]) => token(name)?.toUpperCase() === value)
  && contrast('#F4F5F6', '#08090A') >= 18
  && contrast('#9A9FA8', '#08090A') >= 7.4
  && contrast('#858B94', '#0F1012') >= 5.5
  && contrast('#FFFFFF', '#4F5BD5') >= 5.5
  && contrast('#7C88F5', '#08090A') >= 6.3, 'ink/CTA/accent tokens and contrast floors')

check('S04', token('border-hairline')?.toLowerCase() === '#23262b'
  && token('border-hover') === 'rgba(255, 255, 255, 0.16)'
  && token('specular-top') === 'inset 0 1px 0 0 rgba(255, 255, 255, 0.06)', 'hairline, hover border, and specular top')

const sans = '"Geist", "Inter Tight", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif'
const mono = '"Geist Mono", "JetBrains Mono", ui-monospace, monospace'
check('S05', token('font-sans') === sans && token('font-mono') === mono, 'display/body and mono stacks match S03')

const heroRule = rule('.hero h1')
check('S06', token('hero-size') === 'clamp(2.375rem, 1.979rem + 1.69vw, 3.5rem)'
  && token('leading-hero') === '1.08' && token('tracking-tight') === '-0.035em'
  && /font-size: var\(--hero-size\)/.test(heroRule)
  && /font-weight: 500/.test(heroRule)
  && /line-height: var\(--leading-hero\)/.test(heroRule)
  && /letter-spacing: var\(--tracking-tight\)/.test(heroRule), 'hero 500 weight, 1.08 line-height, -0.035em tracking, clamp')

const bodyRule = rule('body')
check('S07', token('text-body') === '1rem' && token('leading-body') === '1.68'
  && /font-size: var\(--text-body\)/.test(bodyRule)
  && /line-height: var\(--leading-body\)/.test(bodyRule)
  && /text-autospace: normal/.test(bodyRule), '16px body with 1.68 line-height and text-autospace')

const statRule = rule('.stat-value')
const evidenceRule = rule('.evidence-number')
check('S08', count(/font-variant-numeric: tabular-nums/g, styles) >= 10
  && count(/text-autospace: normal/g, styles) >= 8
  && /tabular-nums/.test(statRule) && /tabular-nums/.test(evidenceRule)
  && /text-autospace: normal/.test(statRule) && /text-autospace: normal/.test(evidenceRule),
  'metrics, versions, and times use tabular-nums and text-autospace')

const sectionValues = [...tokens.matchAll(/--section-space:\s*(\d+)px/g)].map(match => Number(match[1]))
const spaceValues = [...tokens.matchAll(/--space-\d+:\s*(\d+)px/g)].map(match => Number(match[1]))
check('S09', token('container-max') === '1200px' && token('nav-height') === '64px'
  && sectionValues.length === 3 && sectionValues.every(value => value >= 96 && value <= 120)
  && token('nav-height') === '64px'
  && spaceValues.length >= 10 && spaceValues.includes(4) && spaceValues.includes(120)
  && spaceValues.every(value => value % 4 === 0),
  '1200px container, 4px scale, section rhythm 96–120px')

const headerBlock = html.match(/<header[\s\S]*?<\/header>/)?.[0] ?? ''
const heroBlock = html.match(/<section class="hero"[\s\S]*?<\/section>/)?.[0] ?? ''
const navBlock = html.match(/<nav class="nav-links"[\s\S]*?<\/nav>/)?.[0] ?? ''
const headerRule = rule('.site-header')
check('S10', count(/<a /g, navBlock) === 4 && count(/btn-primary/g, headerBlock) === 0
  && count(/btn-primary/g, heroBlock) === 1
  && token('scrim-header') === 'rgba(8, 9, 10, 0.82)'
  && /height: var\(--nav-height\)/.test(headerRule)
  && /background: var\(--scrim-header\)/.test(headerRule)
  && /border-bottom: 1px solid var\(--border-hairline\)/.test(headerRule)
  && count(/backdrop-filter: blur\(12px\)/g, styles) === 2,
  '64px blurred scrim header, 4 links, no duplicate primary CTA')

const frameRule = rule('.frame')
const frameInnerRule = rule('.frame-inner')
check('S11', token('radius-outer') === '12px' && token('radius-inner') === '8px' && token('radius-small') === '6px'
  && /padding: 4px/.test(frameRule) && /border: 1px solid var\(--border-hairline\)/.test(frameRule)
  && /border-radius: var\(--radius-outer\)/.test(frameRule) && /box-shadow: var\(--specular-top\)/.test(frameRule)
  && /border-radius: var\(--radius-inner\)/.test(frameInnerRule)
  && /border: 1px solid var\(--border-hairline\)/.test(frameInnerRule)
  && count(/class="[^"]*\bframe\b[^"]*"/g, html) >= 3,
  'concentric 12/8 radii, 4px frame padding, hairline + specular')

const buttonRule = rule('.btn')
const buttonActive = styles.match(/\.btn:active \{([\s\S]*?)\n\}/)?.[1] ?? ''
const navLinkRule = rule('.nav-links a')
const laneRule = rule('.lane')
const codeTabRule = rule('.code-tab')
const menuIn = styles.match(/@keyframes pm-menu-in \{([\s\S]*?)\n\}/)?.[1] ?? ''
const menuOut = styles.match(/@keyframes pm-menu-out \{([\s\S]*?)\n\}/)?.[1] ?? ''
check('S12', token('motion-instant') === '0ms' && token('motion-micro') === '120ms'
  && token('motion-enter') === '240ms' && token('motion-exit') === '150ms'
  && /transition:[\s\S]*var\(--motion-micro\)/.test(buttonRule)
  && /transform: scale\(0\.98\)/.test(buttonActive)
  && /var\(--motion-instant\)/.test(navLinkRule) && /var\(--motion-instant\)/.test(laneRule)
  && /var\(--motion-instant\)/.test(codeTabRule)
  && /scale\(0\.96\)/.test(menuIn) && /scale\(0\.96\)/.test(menuOut)
  && /animation: pm-menu-in var\(--motion-enter\)/.test(styles)
  && /animation: pm-menu-out var\(--motion-exit\)/.test(styles),
  '120ms press/hover, 0ms high-frequency states, 240/150ms menu with scale(.96)')

const focusRule = styles.match(/:where\(a, button, \[tabindex\]\):focus-visible \{([\s\S]*?)\n\}/)?.[1] ?? ''
check('S13', token('focus-ring-color')?.toUpperCase() === '#7C88F5'
  && token('focus-ring') === '2px solid var(--focus-ring-color)'
  && token('focus-offset') === '3px'
  && /outline: var\(--focus-ring\)/.test(focusRule)
  && /outline-offset: var\(--focus-offset\)/.test(focusRule)
  && !/outline:\s*(none|0)\b/.test(styles), '2px #7C88F5 focus ring with 3px offset; no outline removal')

const bannedStyles = [/radial-gradient/i, /conic-gradient/i, /drop-shadow/i, /text-shadow/i, /background-clip/i, /-webkit-background-clip/i, /(^|[^-])filter\s*:/m]
check('S14', bannedStyles.every(pattern => !pattern.test(styles))
  && !/https?:\/\//.test(html)
  && !/url\(\s*['"]?https?:/.test(tokens + styles)
  && !/#000000\b|#ffffff\b/i.test(styles)
  && count(/<img\b/g, html) === 0,
  'no glow/orb/rainbow/gradient-text/glass, no pure #000/#FFF fields, no external or placeholder images')

const consumed = ['bg-canvas', 'bg-l1', 'bg-l2', 'bg-l3', 'ink-primary', 'ink-secondary', 'ink-muted', 'cta-white-bg', 'cta-white-ink', 'accent-bg', 'accent-link', 'border-hairline', 'border-hover', 'specular-top']
check('S15', count(/#[0-9a-f]{3,8}\b/i, styles) === 0
  && consumed.every(name => styles.includes(`var(--${name})`))
  && ['orchestrate', 'execute', 'tools', 'validate', 'human'].every(stage => tokens.includes(`--stage-${stage}:`))
  && !/#3b82f6|#06b6d4|#a855f7|#10b981|#f59e0b|rgb\(59, 130, 246\)/i.test(tokens + styles),
  'styles use tokens only; five muted stage colors (no neon palette)')

check('S16', /<html lang="en">/.test(html)
  && /<meta name="viewport" content="width=device-width, initial-scale=1">/.test(html)
  && /<meta name="description" content="[^"]{40,}"/.test(html)
  && /<title>[^<]{10,}<\/title>/.test(html)
  && /class="skip-link" href="#main"/.test(html)
  && /<header\b/.test(html) && /<main id="main">/.test(html) && /<footer\b/.test(html)
  && count(/<h1\b/g, html) === 1,
  'landmarks, skip link, one h1, title/description/viewport/lang')

const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]))
const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(match => match[1])
const hashes = hrefs.filter(href => href.startsWith('#'))
const fileLinks = hrefs.filter(href => !href.startsWith('#') && !/^[a-z]+:/i.test(href))
const brokenHashes = hashes.filter(href => !ids.has(href.slice(1)))
const missingFiles = fileLinks.filter(href => !existsSync(href.startsWith('../') ? join(root, href.slice(3)) : join(root, 'site', href)))
check('S17', brokenHashes.length === 0 && missingFiles.length === 0 && fileLinks.length >= 7
  && navBlock.includes('href="#architecture"') && navBlock.includes('href="#protocol"') && navBlock.includes('href="#evidence"'),
  `hash and local file links resolve (${brokenHashes.length} broken, ${missingFiles.length} missing)`)

const laneButtons = [...html.matchAll(/<button[^>]*class="lane lane--([a-z]+)"[^>]*data-stage="([a-z]+)"/g)]
const stageOrder = ['orchestrate', 'execute', 'tools', 'validate', 'human']
const laneStages = laneButtons.map(match => match[2])
const lanesBlock = html.match(/<div class="lanes"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? ''
check('S18', laneButtons.length === 5 && laneStages.join(',') === stageOrder.join(',')
  && laneStages.every(stage => laneButtons.some(match => match[1] === stage))
  && count(/aria-selected="true"/g, lanesBlock) === 1
  && count(/aria-controls="bus-detail"/g, lanesBlock) === 5
  && /id="bus-detail" role="tabpanel" aria-labelledby="lane-orchestrate"/.test(html)
  && count(/<li><span class="log-time">/g, html) === 4,
  'five stage tabs in order, one selected, one shared detail panel, 4-event feed')

check('S19', app.includes("var STAGES = ['orchestrate', 'execute', 'tools', 'validate', 'human']")
  && app.includes('var ROTATE_MS = 4200')
  && app.includes("pm://pipeline/stage/execute")
  && app.includes("data-stage")
  && app.includes('aria-selected')
  && app.includes('aria-labelledby')
  && app.includes('prefers-reduced-motion')
  && app.includes('visibilitychange')
  && app.includes("event.key === 'ArrowRight'") && app.includes("event.key === 'Home'") && app.includes("event.key === 'End'")
  && app.includes("event.key === 'Escape'"),
  'stage data/order, rotation, keyboard selection, pause and visibility wiring')

const objectCode = html.match(/id="code-object"[\s\S]*?<\/div>/)?.[0] ?? ''
const invokeCode = html.match(/id="code-invoke"[\s\S]*?<\/div>/)?.[0] ?? ''
const watchCode = html.match(/id="code-watch"[\s\S]*?<\/div>/)?.[0] ?? ''
check('S20', count(/data-code-tab="/g, html) === 3
  && count(/class="code-pane"/g, html) === 3
  && /data-code-tab="object"/.test(html) && /data-code-tab="invoke"/.test(html) && /data-code-tab="watch"/.test(html)
  && /id="copy-code"/.test(html)
  && /id="copy-status" role="status" aria-live="polite"/.test(html)
  && objectCode.includes('pm://plant/robot/arm-01')
  && invokeCode.includes('invoke')
  && /<span class="t-keyword">watch<\/span> <span class="t-uri">pm:\/\/pipeline\/run\/184<\/span>/.test(watchCode)
  && count(/class="code-pane"[^>]*\bhidden\b/g, html) === 2,
  'three code tabs/panes, copy control + live status, object/invoke/watch examples')

const rows = [...html.matchAll(/<tr[^>]*>[\s\S]*?<\/tr>/g)].map(match => match[0])
const riskRows = rows.filter(row => /<th scope="row">R[0-4]<\/th>/.test(row))
const expectedRisk = {
  R0: ['allow', 'allow'], R1: ['allow', 'allow'], R2: ['allow', 'ask'], R3: ['allow', 'ask'], R4: ['ask', 'deny'],
}
const riskOk = riskRows.length === 5 && riskRows.every(row => {
  const risk = row.match(/<th scope="row">(R[0-4])<\/th>/)[1]
  const decisions = [...row.matchAll(/risk-decision--(allow|ask|deny)">(Allow|Ask|Deny)</g)].map(match => match[1])
  return decisions.join(',') === expectedRisk[risk].join(',')
})
check('S21', riskOk
  && /<caption class="visually-hidden">Risk policy matrix by actor<\/caption>/.test(html)
  && /<th scope="col">Risk<\/th>/.test(html) && /<th scope="col">Human<\/th>/.test(html) && /<th scope="col">AI<\/th>/.test(html)
  && html.includes('Human: allow R0–R3 · confirm R4') && html.includes('AI: allow R0–R1 · ask on R2–R3 · deny R4'),
  'risk matrix R0–R4 matches policy: human allow/ask, AI allow/ask/deny, R4 AI deny')

const suiteFiles = readdirSync(join(root, 'tests')).filter(file => file.endsWith('.test.mjs')
  || ['pm.conformance.mjs', 'pm.smoke.mjs', 'ontos-pack.smoke.mjs'].includes(file))
const suiteCount = suiteFiles.length
const ledger = [...html.matchAll(/<dt>([^<]+)(?:<span>[^<]*<\/span>)?<\/dt>\s*<dd>([\d,]+)<\/dd>/g)]
  .map(match => ({ name: match[1].trim().replace(/&amp;/g, '&'), value: Number(match[2].replace(/,/g, '')) }))
const ledgerGroups = ledger.filter(row => row.name !== '21 offline suites')
const ledgerTotal = ledger.find(row => row.name === '21 offline suites')?.value
const ledgerSum = ledgerGroups.reduce((sum, row) => sum + row.value, 0)
check('S22', suiteCount === 21
  && /<span class="stat-value">1,598<\/span><span class="stat-label">Offline checks<\/span>/.test(html)
  && /<span class="evidence-number">1,598<\/span>/.test(html)
  && ledgerTotal === 1598 && ledgerSum === 1598
  && ledgerGroups.length === 7
  && ledger.find(row => row.name === 'Client & controls')?.value === 666
  && ledger.find(row => row.name === 'Protocol conformance')?.value === 79
  && ledger.find(row => row.name === 'Pipeline & lanes')?.value === 342
  && ledger.find(row => row.name.startsWith('Other suites'))?.value === 326
  && html.includes('21 offline suites') && !html.includes('1,419') && !html.includes('20 offline suites') && !html.includes('1,386'),
  `suite count ${suiteCount}, ledger ${ledgerSum} = total ${ledgerTotal}`)

check('S23', /S03/.test(design) && /Dark Precision Engineering/.test(design)
  && ['--bg-canvas', '--bg-l1', '--bg-l2', '--bg-l3', '--ink-primary', '--ink-secondary', '--ink-muted', '--cta-white-bg', '--cta-white-ink', '--accent-bg', '--accent-link', '--border-hairline', '--border-hover', '--specular-top', '--font-sans', '--font-mono'].every(name => design.includes(name))
  && ['#08090A', '#0F1012', '#16181C', '#1E2128', '#4F5BD5', '#7C88F5', '#23262B'].every(value => design.includes(value))
  && design.includes('1200px') && design.includes('96–120px')
  && design.includes('12px') && design.includes('8px') && design.includes('6px')
  && design.includes('0ms') && design.includes('120ms') && design.includes('240ms') && design.includes('150ms')
  && design.includes('2px solid') && /Don'?t|Do not/.test(design),
  'DESIGN.md documents tokens, type, spacing, radii, motion, focus and prohibitions')

check('S24', contrast('#F4F5F6', '#08090A').toFixed(2) === '18.26'
  && contrast('#9A9FA8', '#08090A').toFixed(2) === '7.50'
  && contrast('#858B94', '#0F1012').toFixed(2) === '5.55'
  && contrast('#7C88F5', '#08090A').toFixed(2) === '6.36'
  && contrast('#FFFFFF', '#4F5BD5').toFixed(2) === '5.54'
  && ['18.26:1', '7.50:1', '5.55:1', '6.36:1', '5.54:1'].every(value => design.includes(value))
  && design.includes('1440') && design.includes('390') && design.includes('360')
  && design.includes('focus-visible') && design.includes('prefers-reduced-motion'),
  'contrast table matches measured ratios and browser widths are recorded')

let parses = true
try { new Function(app) } catch { parses = false }
check('S25', parses
  && app.includes('ROTATE_MS = 4200')
  && app.includes('navigator.clipboard') && app.includes('execCommand')
  && app.includes('data-closing') && app.includes('finishMenuClose')
  && app.includes('aria-expanded') && app.includes('aria-label')
  && app.includes('setTimeout(finishMenuClose, 150)')
  && app.includes('data-copied'),
  'app.js parses and wires rotation, copy, menu animation, and ARIA state')

const responsive = styles.slice(styles.indexOf('@media (max-width: 1024px)'))
check('S26', count(/@media \(max-width: 1024px\)/g, styles) === 1
  && count(/@media \(max-width: 900px\)/g, styles) === 1
  && count(/@media \(max-width: 600px\)/g, styles) === 1
  && count(/@keyframes pm-menu-in/g, styles) === 1
  && styles.includes('@media (prefers-reduced-motion: reduce)')
  && /\.nav-links \{\s*display: none;/.test(styles)
  && /\.menu-toggle \{\s*display: inline-flex;/.test(styles)
  && /\.lane-long \{\s*display: none;/.test(styles)
  && /\.lane-short \{\s*display: inline;/.test(styles)
  && /\.lane-task,\s*\.lane-foot \{\s*display: none;/.test(styles)
  && /animation-duration: 0\.01ms !important/.test(styles)
  && /overflow-x: clip/.test(styles),
  '1024/900/600 breakpoints, collapsed nav, short lane labels, reduced motion')

const containerRule = rule('.container')
check('S27', /max-width: calc\(var\(--container-max\) \+ var\(--container-pad\) \* 2\)/.test(containerRule)
  && /margin-inline: auto/.test(containerRule)
  && /padding-inline: var\(--container-pad\)/.test(containerRule)
  && /padding-block: var\(--section-space\)/.test(rule('.section'))
  && /min-width: 0/.test(rule('.hero-grid > *'))
  && /text-wrap: balance/.test(heroRule)
  && /grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/.test(styles)
  && responsive.includes('grid-template-columns: minmax(0, 1fr)'),
  '1200px centered container, section rhythm, 4-col stats, single-column ≤900')

check('S28', !/lorem ipsum|TODO|TBD|placeholder\.com/i.test(html + app + styles + tokens)
  && html.includes('Precision control for every system.')
  && html.includes('Matter Bus')
  && html.includes('Addressable by design') && html.includes('Observable at the boundary') && html.includes('Operable under policy')
  && html.includes('R0–R4') && html.includes('31</span><span class="stat-label">Object kinds')
  && html.includes('13</span><span class="stat-label">Verbs, one grammar')
  && html.includes('Open object model') && html.includes('One bus for software, hardware, and the agents between.'),
  'product copy is concrete, matches the codebase, and has no placeholders')

check('S29', readme.includes('site/') && readme.includes('DESIGN.md')
  && /python3 -m http\.server 8130/.test(design)
  && /127\.0\.0\.1:8130\/site\//.test(design)
  && html.includes('href="../DESIGN.md"') && html.includes('href="tokens.css"')
  && html.includes('href="../README.md"'),
  'README and footer link the site; DESIGN.md carries preview instructions')

const referencedIds = [...app.matchAll(/getElementById\('([^']+)'\)/g)].map(match => match[1])
const missingIds = [...new Set(referencedIds)].filter(id => !ids.has(id))
check('S30', missingIds.length === 0 && referencedIds.length >= 12
  && count(/data-code-tab="/g, html) === 3
  && html.includes('id="bus-events"'),
  `all ${new Set(referencedIds).size} getElementById targets exist in index.html`)

const passed = results.filter(result => result.ok).length
assert.equal(passed, results.length, `${results.length - passed} site checks failed`)

console.log(`\n${passed}/${results.length} site contract checks passed`)
