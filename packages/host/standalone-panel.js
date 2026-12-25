/* global React, ReactDOM */
/**
 * Browser boot for the existing Ontos panel outside DeepSeek Harness.
 *
 * `client.js` still registers through `__ModuleLoader__` and `slots`. This
 * shell supplies React, a theme token layer, and a `main` slot renderer.
 */
(function bootStandalonePanel() {
  const root = document.getElementById('root')
  const fail = (message) => {
    if (root === null) return
    root.innerHTML = '<pre id="boot-error"></pre>'
    const node = document.getElementById('boot-error')
    if (node !== null) node.textContent = message
  }

  try {
    if (typeof React === 'undefined' || typeof ReactDOM === 'undefined') {
      fail('React failed to load from /vendor. Run pnpm install in the ontos workspace.')
      return
    }
    const definition = window.__ONTOS_CLIENT__
    if (definition === undefined || typeof definition.factory !== 'function') {
      fail('client.js did not register the ontos panel module.')
      return
    }
    const client = definition.factory((specifier) => {
      if (specifier === 'react') return React
      throw new Error(`unexpected require ${specifier}`)
    })

    const registrations = []
    const tokensApplied = { current: false }
    const theme = {
      getTheme() { return { preference: 'dark' } },
      register() { return () => {} },
      setTheme() {},
      overrideTokens(_source, pairs) {
        for (const [name, value] of Object.entries(pairs ?? {})) {
          const resolved = value !== null && typeof value === 'object'
            ? (value.dark ?? value.light ?? value)
            : value
          if (typeof resolved === 'string') document.documentElement.style.setProperty(name, resolved)
        }
        tokensApplied.current = true
        return () => {}
      },
    }
    const locale = {
      register() { return () => {} },
      getLocale() { return 'zh' },
      getSnapshot() { return { active: 'zh', locales: [], revision: 0 } },
      subscribe() { return () => {} },
      bind() {
        return (key) => key
      },
    }
    const ctx = {
      locale,
      theme,
      get(name) {
        if (name === 'theme') return theme
        if (name === 'locale') return locale
        return undefined
      },
      inject(names, callback) {
        const wanted = Array.isArray(names) ? names : []
        const scope = {
          get(name) { return wanted.includes(name) ? ctx.get(name) : undefined },
        }
        return callback(scope)
      },
      slots: {
        inject(_name, callback) {
          const result = callback()
          if (result !== null && typeof result === 'object' && typeof result.next === 'function') result.next()
        },
        register(options, component) {
          registrations.push({ options, component })
          return () => {}
        },
      },
    }

    client.apply(ctx)
    if (tokensApplied.current === false && client.__test?.S03_THEME_TOKENS) {
      theme.overrideTokens('s03-dark-precision', Object.fromEntries(
        Object.entries(client.__test.S03_THEME_TOKENS).map(([name, value]) => [name, { light: value, dark: value }]),
      ))
    }
    if (typeof client.__test?.S03_GLOBAL_CSS === 'string' && document.querySelector('style[data-plugin-css="s03/dark-precision.css"]') === null) {
      const style = document.createElement('style')
      style.dataset.plugin = '@local/ontos'
      style.dataset.pluginCss = 's03/dark-precision.css'
      style.textContent = client.__test.S03_GLOBAL_CSS
      document.head.appendChild(style)
    }

    const main = registrations.find((entry) => entry.options?.name === 'main' && entry.options?.key === 'ontos')
    if (main === undefined || typeof main.component !== 'function') {
      fail('The ontos panel did not register a main view.')
      return
    }
    ReactDOM.createRoot(root).render(React.createElement(main.component))
    fetch('/setup/status').then((response) => response.json()).then((body) => {
      if (body && body.configured === true) return
      if (document.getElementById('ontos-model-setup-banner') !== null) return
      const banner = document.createElement('div')
      banner.id = 'ontos-model-setup-banner'
      banner.style.cssText = 'position:fixed;left:16px;right:16px;bottom:16px;z-index:40;padding:10px 14px;background:#14171B;border:1px solid #2A3038;color:#F4F5F6'
      banner.innerHTML = '模型尚未配置。打开 <a href="/setup" style="color:#F4F5F6">/setup</a> 通过 Ontos 配置自带 DSH 的模型。'
      document.body.appendChild(banner)
    }).catch(() => {})
  } catch (error) {
    fail(String(error && error.message ? error.message : error))
  }
})()
