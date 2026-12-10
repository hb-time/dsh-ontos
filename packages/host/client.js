// ProgramMatter Web client contribution.
//
// Plain browser script consumed by the host module loader. It contributes one
// `conversation.composer.dock` entry: a status line plus a collapsible strip of
// controls that project host widgets as `pm://dsh/ui/<id>` Matters.
//
// Reads come from the redacted `/pm/status` + `/pm/events` routes; every write
// (control update/report/action) goes through the authenticated `/pm-rpc`
// channel, which rejects non-owner Peers.
window.__ModuleLoader__.load({
  id: '@local/programmatter',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const LOCALE_NS = 'programmatter'
    const ACTION_ONLY_WIDGETS = new Set(['turn', 'prompt', 'session-nav', 'job', 'workspace'])
    const DOCK_SLOT = 'conversation.composer.dock'
    const POLL_INTERVAL_MS = 5000
    const STATUS_ROUTE = '/pm/status'
    const EVENTS_ROUTE = '/pm/events'
    const CHANNEL = '/pm-rpc'
    const PANEL_ID = 'programmatter'

    const en = {
      'dock.label': 'PM',
      'dock.objects': '{count} objects',
      'dock.kinds': '{count} kinds',
      'dock.takeover.phase': 'takeover: {phase}',
      'dock.takeover.step': 'takeover: {phase} {step}/{of}',
      'control.theme': 'Theme',
      'control.typography': 'Font',
      'control.font-family': 'Family',
      'control.workspace': 'Session',
      'control.locale': 'Language',
      'control.model': 'Model',
      'control.permission': 'Permission',
      'control.sidebar': 'Sidebar',
      'control.rightbar': 'Right panel',
      'control.main-panel': 'Panel',
      'control.draft': 'Draft',
      'control.session-title': 'Title',
      'control.agent-preset': 'Preset',
      'control.turn': 'Turn',
      'control.prompt': 'Send',
      'control.session-nav': 'Open',
      'control.job': 'Job',
      'control.offline': 'controls offline',
      'control.open': 'controls',
      'control.action.cancel': 'Cancel turn',
      'control.action.send': 'Send',
      'control.action.open': 'Open',
      'control.action.kill': 'Kill',
      'control.action.new': 'New',
      'control.action.fork': 'Fork',
      'control.action.archive': 'Archive',
      'control.action.pin': 'Pin',
      'control.action.unpin': 'Unpin',
      'control.apply': 'Apply',
      'control.done': 'done',
      'console.title': 'Console',
      'console.placeholder': 'status; ls kind:dsh/ui; get pm://dsh/ui/theme view=spec',
      'console.run': 'Run',
      'console.clear': 'Clear',
      'console.hint': 'ProgramMatter Console — type a script and press Run (or ⏎). Try: status',
      'panel.title': 'ProgramMatter',
      'panel.open': 'Global panel',
      'panel.back': 'Back to chat',
      'panel.refresh': 'Refresh',
      'panel.executions': 'Executions',
      'panel.objects': 'Objects',
      'panel.kinds': 'Kinds',
      'panel.kept': 'Kept',
      'panel.empty': 'No executions recorded yet.',
      'panel.noLedger': 'Execution ledger unavailable.',
      'panel.console': 'Console',
    }
    const zh = {
      'dock.label': 'PM',
      'dock.objects': '{count} 个对象',
      'dock.kinds': '{count} 类',
      'dock.takeover.phase': '接管：{phase}',
      'dock.takeover.step': '接管：{phase} {step}/{of}',
      'control.theme': '主题',
      'control.typography': '字号',
      'control.font-family': '字体',
      'control.workspace': '会话',
      'control.locale': '语言',
      'control.model': '模型',
      'control.permission': '权限',
      'control.sidebar': '侧栏',
      'control.rightbar': '右栏',
      'control.main-panel': '主面板',
      'control.draft': '草稿',
      'control.session-title': '标题',
      'control.agent-preset': '预设',
      'control.turn': '回合',
      'control.prompt': '发送',
      'control.session-nav': '打开',
      'control.job': '任务',
      'control.offline': '控件离线',
      'control.open': '控件',
      'control.action.cancel': '取消回合',
      'control.action.send': '发送',
      'control.action.open': '打开',
      'control.action.kill': '终止',
      'control.action.new': '新建',
      'control.action.fork': '分叉',
      'control.action.archive': '归档',
      'control.action.pin': '置顶',
      'control.action.unpin': '取消置顶',
      'control.apply': '应用',
      'control.done': '完成',
      'console.title': '控制台',
      'console.placeholder': 'status; ls kind:dsh/ui; get pm://dsh/ui/theme view=spec',
      'console.run': '执行',
      'console.clear': '清空',
      'console.hint': 'ProgramMatter 控制台：输入脚本后按「执行」或回车。试试：status',
      'panel.title': 'ProgramMatter 全局面板',
      'panel.open': '全局面板',
      'panel.back': '返回对话',
      'panel.refresh': '刷新',
      'panel.executions': '执行记录',
      'panel.objects': '对象',
      'panel.kinds': '种类',
      'panel.kept': '保留',
      'panel.empty': '还没有执行记录。',
      'panel.noLedger': '执行记录不可用。',
      'panel.console': '控制台',
    }

    function asRecord(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
    }
    function asArray(value) {
      return Array.isArray(value) ? value : []
    }
    function asNumber(value) {
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined
    }
    function asText(value) {
      return typeof value === 'string' && value.length > 0 ? value : undefined
    }
    function serviceOf(ctx, name) {
      try {
        return ctx && typeof ctx.get === 'function' ? ctx.get(name) : undefined
      } catch {
        return undefined
      }
    }
    function remoteOf(ctx) {
      // Resolve through ctx.get first (no inject requirement); the direct read is
      // wrapped because a Cordis proxy throws for services we did not inject.
      const resolved = serviceOf(ctx, 'remote')
      if (resolved !== undefined) return resolved
      try { return ctx === undefined || ctx === null ? undefined : ctx.remote } catch { return undefined }
    }

    /** Call one authenticated Host endpoint. */
    async function callHost(ctx, endpoint, payload) {
      try {
        const path = String(endpoint).split('/').map(part => encodeURIComponent(part)).join('/')
        const response = await fetch(`${CHANNEL}/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
          credentials: 'same-origin',
        })
        if (!response.ok) return { ok: false, error: `channel ${response.status}` }
        const result = await response.json()
        if (result === null || result.ok !== true) {
          const error = result && result.error
          return { ok: false, error: error ? `${error.code}: ${error.message}` : 'control channel rejected the call' }
        }
        return { ok: true, value: result.value }
      } catch (error) {
        return { ok: false, error: String(error && error.message ? error.message : error) }
      }
    }

    /**
     * Apply one control's desired spec (and settle one queued action) against
     * the real host widgets.
     * @param {object} ctx client context
     * @param {object} control control snapshot from the Host
     * @param {string|undefined} sessionId on-screen session
     * @param {object} env observed values captured this render
     * @returns {Promise<{ok: boolean, status?: object, error?: string}>}
     */
    async function applyControl(ctx, control, sessionId, env = {}) {
      const spec = asRecord(control.spec)
      const widget = asText(control.widget) ?? control.id
      const errors = []
      try {
        if (widget === 'theme') {
          const preference = asText(spec.preference)
          const theme = serviceOf(ctx, 'theme')
          if (preference !== undefined && theme && typeof theme.setTheme === 'function') {
            const current = typeof theme.getTheme === 'function' ? asRecord(theme.getTheme()) : {}
            if (current.preference !== preference) theme.setTheme(preference)
            return { ok: true, status: { preference } }
          }
          errors.push('theme service unavailable')
        } else if (widget === 'typography') {
          const theme = serviceOf(ctx, 'theme')
          if (theme && typeof theme.setFontSize === 'function') {
            const sizes = []
            if (Number.isFinite(spec.textSize)) sizes.push(['text', spec.textSize])
            if (Number.isFinite(spec.codeSize)) sizes.push(['code', spec.codeSize])
            if (Number.isFinite(spec.terminalSize)) sizes.push(['terminal', spec.terminalSize])
            if (sizes.length > 0) {
              const current = typeof theme.getTheme === 'function' ? asRecord(asRecord(theme.getTheme()).fontSizes) : {}
              for (const [role, px] of sizes) if (current[role] !== px) theme.setFontSize(role, px)
              return { ok: true, status: { ...sizes.reduce((acc, [role, px]) => ({ ...acc, [`${role}Size`]: px }), {}) } }
            }
          }
          errors.push('theme service unavailable')
        } else if (widget === 'font-family') {
          const theme = serviceOf(ctx, 'theme')
          if (!theme || typeof theme.setFontFamily !== 'function') errors.push('theme service unavailable')
          else {
            const roles = [['text', 'textFamily'], ['code', 'codeFamily'], ['terminal', 'terminalFamily']]
            const status = {}
            for (const [role, field] of roles) {
              const value = asText(spec[field])
              if (value === undefined) continue
              theme.setFontFamily(role, value)
              status[field] = value
            }
            if (Object.keys(status).length === 0) errors.push('no font family provided')
            else return { ok: true, status }
          }
        } else if (widget === 'locale') {
          const language = asText(spec.language)
          const locale = serviceOf(ctx, 'locale')
          if (language !== undefined && locale && typeof locale.setLocale === 'function') {
            if (typeof locale.getLocale !== 'function' || locale.getLocale() !== language) locale.setLocale(language)
            return { ok: true, status: { language } }
          }
          errors.push('locale service unavailable')
        } else if (widget === 'session-model') {
          const provider = asText(spec.provider)
          const model = asText(spec.model)
          if (provider === undefined || model === undefined) errors.push('missing provider/model')
          else if (sessionId === undefined) errors.push('no session')
          else {
            const selection = { provider, model, ...asText(spec.reasoningEffort) === undefined ? {} : { reasoningEffort: spec.reasoningEffort } }
            const directories = serviceOf(ctx, 'modelDirectories')
            if (directories && typeof directories.directoryFor === 'function') {
              const directory = directories.directoryFor(sessionId)
              if (directory && typeof directory.select === 'function') {
                const outcome = await directory.select(selection)
                if (outcome && outcome.ok === false) errors.push(String(outcome.error?.code ?? 'select failed'))
                else return { ok: true, status: { provider, model } }
              }
            } else {
              const remote = remoteOf(ctx)
              if (remote && remote.session && typeof remote.session.selectModel === 'function') {
                const outcome = await remote.session.selectModel({ sessionId, ...selection })
                if (outcome && outcome.ok === false) errors.push(String(outcome.error?.code ?? 'select failed'))
                else return { ok: true, status: { provider, model } }
              } else errors.push('model selection unavailable')
            }
          }
        } else if (widget === 'session-permission') {
          const preset = asText(spec.preset)
          const remote = remoteOf(ctx)
          if (preset === undefined) errors.push('missing preset')
          else if (sessionId === undefined) errors.push('no session')
          else if (!remote || !remote.commands || typeof remote.commands.execute !== 'function') errors.push('commands remote unavailable')
          else {
            const outcome = await remote.commands.execute(sessionId, `/permission ${preset}`, [])
            if (outcome && outcome.ok === false) errors.push(String(outcome.error?.code ?? 'permission failed'))
            else return { ok: true, status: { preset } }
          }
        } else if (widget === 'sidebar') {
          const collapsed = spec.collapsed
          const layout = serviceOf(ctx, 'layout')
          if (typeof collapsed !== 'boolean') errors.push('missing collapsed')
          else if (!layout || typeof layout.toggleSidebar !== 'function') errors.push('layout service unavailable')
          else {
            layout.toggleSidebar()
            return { ok: true, status: { collapsed, observed: false } }
          }
        } else if (widget === 'rightbar') {
          const expanded = spec.expanded
          const right = serviceOf(ctx, 'sidebarRight')
          if (typeof expanded !== 'boolean') errors.push('missing expanded')
          else if (!right || typeof right.toggleExpanded !== 'function') errors.push('sidebarRight service unavailable')
          else {
            const current = typeof right.isExpanded === 'function' ? right.isExpanded() : undefined
            if (current !== expanded) right.toggleExpanded()
            return { ok: true, status: { expanded } }
          }
        } else if (widget === 'main-panel') {
          const layout = serviceOf(ctx, 'layout')
          if (!layout || typeof layout.selectPanel !== 'function') errors.push('layout service unavailable')
          else {
            const panel = asText(spec.panel)
            layout.selectPanel(panel === undefined ? null : panel)
            return { ok: true, status: { panel: panel ?? null } }
          }
        } else if (widget === 'draft') {
          const text = typeof spec.text === 'string' ? spec.text : ''
          const actions = env.inputActions
          if (!actions || typeof actions.setDraft !== 'function') errors.push('composer actions unavailable')
          else {
            const current = asRecord(env.input).draft
            if (current !== text) actions.setDraft(text)
            return { ok: true, status: { text } }
          }
        } else if (widget === 'session-title') {
          const title = asText(spec.title)
          const remote = remoteOf(ctx)
          if (title === undefined) errors.push('missing title')
          else if (sessionId === undefined) errors.push('no session')
          else if (!remote || !remote.session || typeof remote.session.rename !== 'function') errors.push('session remote unavailable')
          else {
            const outcome = await remote.session.rename({ sessionId, title })
            if (outcome && outcome.ok === false) errors.push(String(outcome.error?.code ?? 'rename failed'))
            else return { ok: true, status: { title } }
          }
        } else if (widget === 'agent-preset') {
          const preset = asText(spec.preset)
          const remote = remoteOf(ctx)
          if (preset === undefined) errors.push('missing preset')
          else if (sessionId === undefined) errors.push('no session')
          else if (!remote || !remote.agentPresets || typeof remote.agentPresets.select !== 'function') errors.push('agentPresets remote unavailable')
          else {
            const outcome = await remote.agentPresets.select(sessionId, preset)
            if (outcome && outcome.ok === false) errors.push(String(outcome.error?.code ?? 'preset select failed'))
            else return { ok: true, status: { preset } }
          }
        } else if (ACTION_ONLY_WIDGETS.has(widget)) {
          // Action-driven controls (cancel/send/open/kill/workspace) have no
          // desired spec to converge; a queued revision is a no-op.
          return { ok: true, status: { ...spec } }
        } else {
          errors.push(`unknown widget ${widget}`)
        }
      } catch (error) {
        errors.push(String(error && error.message ? error.message : error))
      }
      return { ok: errors.length === 0, error: errors.join('; ') || undefined }
    }

    /** Apply one queued one-shot action against the real host widgets. */
    async function applyAction(ctx, request, sessionId, env = {}) {
      const action = asText(request.action)
      const args = asRecord(request.args)
      const remote = remoteOf(ctx)
      try {
        if (action === 'cancel') {
          if (!remote || !remote.session || typeof remote.session.cancel !== 'function') return { ok: false, error: 'session remote unavailable' }
          if (sessionId === undefined) return { ok: false, error: 'no session' }
          const outcome = await remote.session.cancel({ sessionId })
          if (outcome && outcome.ok === false) return { ok: false, error: String(outcome.error?.code ?? 'cancel failed') }
          return { ok: true, status: { running: false } }
        }
        if (action === 'send') {
          const text = typeof args.text === 'string' ? args.text : ''
          if (text.trim().length === 0) return { ok: false, error: 'empty prompt' }
          if (!remote || !remote.session || typeof remote.session.prompt !== 'function') return { ok: false, error: 'session remote unavailable' }
          const target = sessionId ?? asText(args.sessionId)
          if (target === undefined) return { ok: false, error: 'no session' }
          const requestId = mintRequestId()
          const mode = args.mode === 'steer' ? 'steer' : 'queue'
          const outcome = await remote.session.prompt({ requestId, sessionId: target, mode, content: [{ type: 'text', text }] })
          if (outcome && outcome.ok === false) return { ok: false, error: String(outcome.error?.code ?? 'prompt failed') }
          return { ok: true, status: { text: '' } }
        }
        if (action === 'open') {
          const workspace = serviceOf(ctx, 'uiWorkspace')
          const target = asText(args.sessionId)
          if (target === undefined) return { ok: false, error: 'missing sessionId' }
          if (!workspace || typeof workspace.openSession !== 'function') return { ok: false, error: 'uiWorkspace service unavailable' }
          workspace.openSession(target)
          return { ok: true, status: { sessionId: target } }
        }
        if (action === 'new' || action === 'fork' || action === 'archive' || action === 'pin' || action === 'unpin') {
          const workspace = serviceOf(ctx, 'uiWorkspace')
          if (!workspace) return { ok: false, error: 'uiWorkspace service unavailable' }
          try {
            if (action === 'new') {
              if (typeof workspace.startSession !== 'function') return { ok: false, error: 'startSession unavailable' }
              workspace.startSession(asText(args.workspaceId))
              return { ok: true, status: { started: true } }
            }
            if (sessionId === undefined) return { ok: false, error: 'no session' }
            if (action === 'fork') {
              if (typeof workspace.forkSession !== 'function') return { ok: false, error: 'forkSession unavailable' }
              const child = await workspace.forkSession(sessionId)
              return { ok: true, status: { forked: typeof child === 'string' ? child : true } }
            }
            if (action === 'archive') {
              if (typeof workspace.archiveSession !== 'function') return { ok: false, error: 'archiveSession unavailable' }
              await workspace.archiveSession(sessionId)
              return { ok: true, status: { archived: true } }
            }
            if (action === 'pin' || action === 'unpin') {
              const method = action === 'pin' ? 'pinSession' : 'unpinSession'
              if (typeof workspace[method] !== 'function') return { ok: false, error: `${method} unavailable` }
              await workspace[method](sessionId)
              return { ok: true, status: { pinned: action === 'pin' } }
            }
          } catch (error) {
            return { ok: false, error: String(error && error.message ? error.message : error) }
          }
        }
        if (action === 'kill') {
          const jobId = asText(args.jobId)
          if (jobId === undefined) return { ok: false, error: 'missing jobId' }
          if (!remote || !remote.job || typeof remote.job.kill !== 'function') return { ok: false, error: 'job remote unavailable' }
          if (sessionId === undefined) return { ok: false, error: 'no session' }
          const outcome = await remote.job.kill({ sessionId, jobId })
          if (outcome && outcome.ok === false) return { ok: false, error: String(outcome.error?.code ?? 'kill failed') }
          return { ok: true, status: { jobId, killed: true } }
        }
        return { ok: false, error: `unknown action ${action}` }
      } catch (error) {
        return { ok: false, error: String(error && error.message ? error.message : error) }
      }
    }

    function mintRequestId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
      } catch { /* fall through */ }
      return `pm-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
    }

    /** Whether the React dock mounted; when it did it owns actions, otherwise the loop does. */
    let componentMounted = false

    /** The session currently shown in the main column, when the slot did not pass one. */
    function onScreenSession(ctx) {
      try {
        const right = serviceOf(ctx, 'sidebarRight')
        const mounted = right && right.mounted
        const value = mounted && typeof mounted.getSnapshot === 'function' ? mounted.getSnapshot() : mounted
        return asText(value)
      } catch {
        return undefined
      }
    }

    function createDock(ctx) {
      const ReactRef = React

      function useLoader(loader, intervalMs) {
        const [value, setValue] = ReactRef.useState(null)
        const [failed, setFailed] = ReactRef.useState(false)
        ReactRef.useEffect(() => {
          let alive = true
          const run = async () => {
            const outcome = await loader()
            if (!alive) return
            if (outcome && outcome.ok) {
              setValue(outcome.value)
              setFailed(false)
            } else {
              setFailed(true)
            }
          }
          run()
          const timer = setInterval(run, intervalMs)
          return () => { alive = false; clearInterval(timer) }
        }, [])
        return { value, failed }
      }

      const loadStatus = async () => {
        try {
          const response = await fetch(STATUS_ROUTE, { credentials: 'same-origin' })
          if (!response.ok) return { ok: false, error: `status ${response.status}` }
          return { ok: true, value: await response.json() }
        } catch (error) {
          return { ok: false, error: String(error) }
        }
      }
      const loadControls = async () => {
        const outcome = await callHost(ctx, 'controls', { since: 0 })
        return outcome.ok ? { ok: true, value: outcome.value } : outcome
      }

      function StatusDock(props) {
        ReactRef.useEffect(() => {
          componentMounted = true
          return () => { componentMounted = false }
        }, [])
        const sessionId = asText(props && props.sessionId) ?? onScreenSession(ctx)
        const useInputHook = typeof props?.useInput === 'function' ? props.useInput : () => undefined
        const useSessionHook = typeof props?.useSession === 'function' ? props.useSession : () => undefined
        const usePanelHook = typeof props?.usePanelInfo === 'function' ? props.usePanelInfo : () => undefined
        const inputActions = props?.inputActions
        const status = useLoader(loadStatus, POLL_INTERVAL_MS)
        const controls = useLoader(loadControls, POLL_INTERVAL_MS)
        const [events, setEvents] = ReactRef.useState(0)
        const [open, setOpen] = ReactRef.useState(false)
        const [busy, setBusy] = ReactRef.useState('')
        const [error, setError] = ReactRef.useState('')
        const [building, setBuilding] = ReactRef.useState('')
        const [consoleOpen, setConsoleOpen] = ReactRef.useState(false)
        const [consoleScript, setConsoleScript] = ReactRef.useState('')
        const [consoleLog, setConsoleLog] = ReactRef.useState([])
        const [consoleBusy, setConsoleBusy] = ReactRef.useState(false)
        const [consoleHistory, setConsoleHistory] = ReactRef.useState([])
        const [consoleHistoryAt, setConsoleHistoryAt] = ReactRef.useState(-1)

        const input = asRecord(useInputHook(current => current))
        const session = asRecord(useSessionHook(current => current))
        const panelInfo = asRecord(usePanelHook(current => current))
        const observed = { input, session, panelInfo, inputActions }

        ReactRef.useEffect(() => {
          if (typeof EventSource === 'undefined') return undefined
          let source
          try { source = new EventSource(EVENTS_ROUTE) } catch { return undefined }
          const bump = () => setEvents(current => current + 1)
          source.onmessage = bump
          source.onerror = () => { try { source.close() } catch { /* ignore */ } }
          return () => { try { source.close() } catch { /* ignore */ } }
        }, [])

        const statusData = asRecord(status.value)
        const controlData = asRecord(controls.value)
        const pending = asArray(controlData.pending)
        const actions = asArray(controlData.actions) // drained by the module loop
        const pendingSignature = JSON.stringify([pending.map(entry => [entry.id, entry.revision]), actions.map(entry => entry.key)])
        // Captured for effects: hooks can only be read during render.
        const latest = ReactRef.useRef(observed)
        latest.current = observed

        ReactRef.useEffect(() => {
          if (pending.length === 0 && actions.length === 0) return
          let cancelled = false
          const run = async () => {
            for (const entry of pending) {
              if (cancelled) return
              setBusy(String(entry.id))
              const outcome = await applyControl(ctx, entry, sessionId, latest.current)
              await callHost(ctx, 'control/report', {
                id: entry.id,
                status: outcome.status ?? { error: outcome.error ?? null },
                appliedRevision: outcome.ok ? entry.revision : undefined,
              })
              if (!cancelled) setError(outcome.ok ? '' : `${entry.id}: ${outcome.error}`)
            }
            if (!cancelled) setBusy('')
          }
          run()
          return () => { cancelled = true }
        }, [pendingSignature, sessionId])

        const runConsole = async (text) => {
          const script = String(text ?? consoleScript).trim()
          if (script === '' || consoleBusy) return
          setConsoleBusy(true)
          setConsoleScript('')
          setConsoleHistory(current => [...current, script].slice(-50))
          setConsoleHistoryAt(-1)
          setConsoleLog(current => [...current, `pm> ${script}`].slice(-200))
          try {
            const outcome = await callHost(ctx, 'console/execute', {
              script,
              ...sessionId === undefined ? {} : { session: sessionId },
            })
            if (!outcome.ok) {
              setConsoleLog(current => [...current, `ERR ${outcome.error}`].slice(-200))
              return
            }
            const value = asRecord(outcome.value)
            const lines = typeof value.text === 'string' && value.text.length > 0
              ? value.text.split('\n')
              : ['(no output)']
            setConsoleLog(current => [...current, ...lines].slice(-200))
          } catch (failure) {
            setConsoleLog(current => [...current, `ERR ${String(failure && failure.message ? failure.message : failure)}`].slice(-200))
          } finally {
            setConsoleBusy(false)
          }
        }

        const consoleButtonStyle = {
          ...selectStyle(), cursor: 'pointer', padding: '0 6px',
        }

        function renderConsole() {
          return h('div', {
            key: 'console',
            'data-pm-console': 'panel',
            style: {
              display: 'flex', flexDirection: 'column', gap: 4,
              borderTop: '1px dashed var(--dsw-alias-border-l1)',
              padding: '4px 4px 2px', fontSize: 11, lineHeight: '18px',
            },
          }, [
            h('div', { key: 'row', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
              h('span', { key: 'prompt', style: { opacity: 0.7, fontFamily: 'var(--dsw-alias-font-family-mono, monospace)' } }, 'pm>'),
              h('input', {
                key: 'script',
                type: 'text',
                'data-pm-console-input': '1',
                value: consoleScript,
                placeholder: translate('console.placeholder'),
                spellCheck: false,
                autoComplete: 'off',
                onChange: event => { setConsoleScript(event.target.value); setConsoleHistoryAt(-1) },
                onKeyDown: event => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    runConsole(event.currentTarget.value)
                    return
                  }
                  if (event.key === 'ArrowUp' && consoleHistory.length > 0) {
                    event.preventDefault()
                    const next = consoleHistoryAt < 0 ? consoleHistory.length - 1 : Math.max(0, consoleHistoryAt - 1)
                    setConsoleHistoryAt(next)
                    setConsoleScript(consoleHistory[next])
                  }
                  if (event.key === 'ArrowDown' && consoleHistoryAt >= 0) {
                    event.preventDefault()
                    const next = consoleHistoryAt + 1
                    if (next >= consoleHistory.length) { setConsoleHistoryAt(-1); setConsoleScript('') }
                    else { setConsoleHistoryAt(next); setConsoleScript(consoleHistory[next]) }
                  }
                },
                style: {
                  ...selectStyle(), flex: 1, minWidth: 160, padding: '2px 6px',
                  fontFamily: 'var(--dsw-alias-font-family-mono, monospace)',
                },
              }),
              h('button', {
                key: 'run', type: 'button', onClick: () => runConsole(consoleScript),
                disabled: consoleBusy || consoleScript.trim() === '', style: consoleButtonStyle,
              }, consoleBusy ? '…' : translate('console.run')),
              h('button', {
                key: 'clear', type: 'button', onClick: () => setConsoleLog([]), style: consoleButtonStyle,
              }, translate('console.clear')),
            ]),
            h('pre', {
              key: 'log',
              'data-pm-console-log': '1',
              style: {
                margin: 0, maxHeight: 190, overflow: 'auto',
                fontFamily: 'var(--dsw-alias-font-family-mono, monospace)',
                fontSize: 11, lineHeight: '17px', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                color: 'var(--dsw-alias-label-secondary)',
                background: 'var(--dsw-alias-bg-secondary, transparent)',
                borderRadius: 'var(--dsw-radius-md)', padding: '4px 6px',
              },
            }, consoleLog.length === 0 ? translate('console.hint') : consoleLog.join('\n')),
          ])
        }

        const objects = asNumber(statusData.objects)
        const kinds = asArray(statusData.kinds).length
        const binding = asText(statusData.binding) ?? 'real'
        const headline = [
          translate('dock.label'),
          objects === undefined ? undefined : translate('dock.objects', { count: objects }),
          kinds === 0 ? undefined : translate('dock.kinds', { count: kinds }),
          binding,
        ].filter(Boolean).join(' · ')
        const takeover = resolveTakeover(statusData, sessionId)
        const dot = status.failed ? 'var(--dsw-alias-label-warning, #d97706)' : 'var(--dsw-alias-label-success, #16a34a)'
        if (!status.value && !status.failed) return null

        const controlRows = asArray(controlData.controls)
        const toggle = h('button', {
          key: 'toggle',
          type: 'button',
          onClick: () => setOpen(current => !current),
          title: translate('control.open'),
          style: {
            font: 'inherit', fontSize: 11, lineHeight: '16px', cursor: 'pointer',
            color: 'var(--dsw-alias-label-secondary)',
            background: 'transparent', border: '1px solid var(--dsw-alias-border-l1)',
            borderRadius: 'var(--dsw-radius-md)', padding: '0 5px',
          },
        }, `${translate('control.open')}${controlRows.length > 0 ? ` (${controlRows.length})` : ''}`)

        const bar = h('div', {
          key: 'bar',
          style: {
            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
            fontSize: 12, lineHeight: '20px', color: 'var(--dsw-alias-label-secondary)',
            padding: '2px 4px',
          },
          title: buildTitle(statusData, takeover, events, status.failed, controls.failed),
          'data-pm-dock': 'status',
        }, [
          h('span', { key: 'dot', style: { width: 6, height: 6, borderRadius: 999, background: dot, flex: 'none' } }),
          h('span', { key: 'label', style: { color: 'var(--dsw-alias-label-primary-dimmed)' } }, headline),
          takeover === null ? null : h('span', { key: 'takeover' }, formatTakeover(takeover)),
          busy === '' ? null : h('span', { key: 'busy', style: { opacity: 0.7 } }, `· ${busy}`),
          error === '' ? null : h('span', { key: 'error', style: { color: 'var(--dsw-alias-label-warning, #d97706)' } }, `· ${error}`),
          controls.failed ? h('span', { key: 'coff', style: { opacity: 0.6 } }, `· ${translate('control.offline')}`) : null,
          toggle,
          h('button', {
            key: 'console-toggle',
            type: 'button',
            'data-pm-console-toggle': '1',
            title: translate('console.title'),
            onClick: () => {
              const next = !consoleOpen
              setConsoleOpen(next)
              if (next) setOpen(true)
            },
            style: {
              font: 'inherit', fontSize: 11, lineHeight: '16px', cursor: 'pointer',
              color: 'var(--dsw-alias-label-secondary)',
              background: 'transparent', border: '1px solid var(--dsw-alias-border-l1)',
              borderRadius: 'var(--dsw-radius-md)', padding: '0 5px',
            },
          }, translate('console.title')),
          h('button', {
            key: 'global-panel',
            type: 'button',
            'data-pm-panel-open': '1',
            title: translate('panel.open'),
            onClick: () => {
              const layout = serviceOf(ctx, 'layout')
              if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(PANEL_ID)
              else setError('layout service unavailable')
            },
            style: {
              font: 'inherit', fontSize: 11, lineHeight: '16px', cursor: 'pointer',
              color: 'var(--dsw-alias-label-secondary)',
              background: 'transparent', border: '1px solid var(--dsw-alias-border-l1)',
              borderRadius: 'var(--dsw-radius-md)', padding: '0 5px',
            },
          }, translate('panel.open')),
        ])

        if (!open && !consoleOpen) return bar
        const consolePanel = consoleOpen ? renderConsole() : null
        if (!open) return h('div', { key: 'dock', style: { display: 'flex', flexDirection: 'column' } }, [bar, consolePanel].filter(Boolean))

        const grid = h('div', {
          key: 'grid',
          style: {
            display: 'flex', flexWrap: 'wrap', gap: 8, padding: '4px 4px 2px',
            fontSize: 11, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)',
            borderTop: '1px dashed var(--dsw-alias-border-l1)',
          },
        }, controlRows.map(renderControl))

        return h('div', { key: 'dock', style: { display: 'flex', flexDirection: 'column' } }, [bar, grid, consolePanel].filter(Boolean))

        function renderControl(control) {
          const id = asText(control.id) ?? 'control'
          const widget = asText(control.widget) ?? id
          const spec = asRecord(control.spec)
          const fields = fieldEntries(control)
          const label = translate(`control.${id}`) === `control.${id}` ? id : translate(`control.${id}`)
          const children = [h('span', { key: 'name', style: { opacity: 0.8 } }, label)]
          for (const [name, field] of fields) {
            children.push(renderField(id, widget, name, field, spec))
          }
          for (const declared of actionNames(control)) {
            children.push(h('button', {
              key: `act-${declared}`,
              type: 'button',
              title: declared,
              onClick: async () => {
                setBuilding(id)
                await callHost(ctx, 'control/action', { id, action: declared })
                setBuilding('')
              },
              style: {
                font: 'inherit', fontSize: 11, cursor: 'pointer',
                color: 'var(--dsw-alias-label-secondary)',
                background: 'var(--dsw-alias-interactive-bg-hover)',
                border: '1px solid var(--dsw-alias-border-l1)',
                borderRadius: 'var(--dsw-radius-md)', padding: '0 5px',
              },
            }, translate(`control.action.${declared}`)))
          }
          return h('span', {
            key: `ctl-${id}`,
            style: { display: 'inline-flex', alignItems: 'center', gap: 4 },
          }, children)
        }

        function renderField(id, widget, name, field, spec) {
          const value = spec[name]
          const commit = async (next) => {
            const nextSpec = { ...asRecord(controlById(id).spec), [name]: next }
            setBuilding(id)
            await callHost(ctx, 'control/update', { id, spec: nextSpec })
            setBuilding('')
          }
          if (field.type === 'bool') {
            return h('input', {
              key: `f-${name}`, type: 'checkbox', checked: value === true,
              onChange: event => commit(event.target.checked),
              style: { margin: 0 },
            })
          }
          if (Array.isArray(field.enum)) {
            return h('select', {
              key: `f-${name}`,
              value: typeof value === 'string' ? value : '',
              onChange: event => commit(event.target.value),
              style: selectStyle(),
            }, [h('option', { key: '', value: '' }, '—'), ...field.enum.map(option => h('option', { key: option, value: option }, option))])
          }
          if (field.type === 'integer') {
            return h('input', {
              key: `f-${name}`, type: 'number', value: Number.isFinite(value) ? value : '',
              min: field.min, max: field.max,
              onChange: event => {
                const number = Number(event.target.value)
                if (Number.isFinite(number)) commit(number)
              },
              style: { ...selectStyle(), width: 46 },
            })
          }
          return h('input', {
            key: `f-${name}`, type: 'text', value: typeof value === 'string' ? value : '',
            size: name === 'text' ? 18 : 10,
            onChange: event => commit(event.target.value),
            style: { ...selectStyle(), width: name === 'text' ? 140 : 84 },
          })
        }

        function controlById(id) {
          return controlRows.find(row => asText(row.id) === id) ?? {}
        }
      }

      return StatusDock
    }


    /**
     * Global central panel: a ProgramMatter dashboard that lives outside the
     * conversation (registered on the `main` slot) and shows the durable
     * execution ledger plus a console aimed at the same authenticated channel.
     */
    function createGlobalPanel(ctx) {
      const ReactRef = React

      function useExecutions() {
        const [value, setValue] = ReactRef.useState(null)
        const [failed, setFailed] = ReactRef.useState(false)
        ReactRef.useEffect(() => {
          let alive = true
          const load = async () => {
            const outcome = await callHost(ctx, 'executions', { limit: 40 })
            if (!alive) return
            if (outcome.ok) { setValue(outcome.value); setFailed(false) }
            else setFailed(true)
          }
          load()
          const timer = setInterval(load, 3000)
          return () => { alive = false; clearInterval(timer) }
        }, [])
        return { value, failed, reload: () => {} }
      }

      function GlobalPanel() {
        const ledger = useExecutions()
        const [script, setScript] = ReactRef.useState('')
        const [log, setLog] = ReactRef.useState([])
        const [busy, setBusy] = ReactRef.useState(false)
        const [selected, setSelected] = ReactRef.useState(null)
        const [received, setReceived] = ReactRef.useState(0)
        const layout = serviceOf(ctx, 'layout')
        const entries = asArray(asRecord(ledger.value).items)
        const stats = asRecord(asRecord(ledger.value).stats)
        const hubStatus = asRecord(serviceOf(ctx, 'programmatterStatus')?.status?.())
        void received

        const run = async () => {
          const text = script.trim()
          if (text === '' || busy) return
          setBusy(true)
          setScript('')
          setLog(current => [...current, `pm> ${text}`].slice(-120))
          try {
            const outcome = await callHost(ctx, 'console/execute', { script: text })
            if (!outcome.ok) { setLog(current => [...current, `ERR ${outcome.error}`].slice(-120)); return }
            const value = asRecord(outcome.value)
            const lines = typeof value.text === 'string' && value.text.length > 0 ? value.text.split('\n') : ['(no output)']
            setLog(current => [...current, ...lines].slice(-120))
          } catch (error) {
            setLog(current => [...current, `ERR ${String(error && error.message ? error.message : error)}`].slice(-120))
          } finally { setBusy(false) }
        }

        const buttonStyle = {
          ...selectStyle(), cursor: 'pointer', padding: '1px 8px', fontSize: 12,
        }
        const cardStyle = {
          display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 10px',
          background: 'var(--dsw-alias-bg-secondary, transparent)',
          border: '1px solid var(--dsw-alias-border-l1)',
          borderRadius: 'var(--dsw-radius-md)', minWidth: 110,
        }
        const numberStyle = { fontSize: 17, fontWeight: 600, lineHeight: '22px' }
        const captionStyle = { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' }

        const header = h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } }, [
          h('h2', { key: 't', style: { margin: 0, fontSize: 16, fontWeight: 600 } }, translate('panel.title')),
          h('span', { key: 'hint', style: { ...captionStyle, flex: 1 } }, translate('panel.executions') + ` · ${entries.length}`),
          h('button', {
            key: 'back', type: 'button', style: buttonStyle,
            onClick: () => { if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(null) },
          }, translate('panel.back')),
        ])

        const cards = h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } }, [
          card('objects', stats.count === undefined ? asNumber(hubStatus.objects) : undefined),
          card('kinds', undefined),
          card('executions', stats.lastSeq ?? 0),
          card('kept', stats.count ?? 0),
        ])

        function card(label, value) {
          return h('div', { key: label, style: cardStyle }, [
            h('span', { key: 'n', style: numberStyle }, String(value ?? '—')),
            h('span', { key: 'c', style: captionStyle }, translate(`panel.${label}`)),
          ])
        }

        const rows = entries.map(entry => h('div', {
          key: entry.id,
          role: 'button',
          tabIndex: 0,
          onClick: () => setSelected(entry),
          style: {
            display: 'grid',
            gridTemplateColumns: '74px 62px 1fr 46px 56px',
            gap: 8, alignItems: 'center', padding: '2px 4px', cursor: 'pointer',
            fontFamily: 'var(--dsw-alias-font-family-mono, monospace)', fontSize: 11,
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
            color: entry.ok === false ? 'var(--dsw-alias-label-warning)' : 'inherit',
          },
        }, [
          h('span', { key: 'id' }, entry.id ?? ''),
          h('span', { key: 'at' }, typeof entry.at === 'string' ? entry.at.slice(11, 19) : ''),
          h('span', { key: 'v' }, `${entry.source ?? ''}/${entry.verb ?? ''} ${entry.uri ?? entry.action ?? ''}`.trim()),
          h('span', { key: 'ok' }, entry.ok === false ? 'ERR' : 'OK'),
          h('span', { key: 'd' }, entry.durationMs === undefined ? '' : `${entry.durationMs}ms`),
        ]))

        const feed = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } }, [
          h('div', { key: 'head', style: { ...captionStyle, display: 'grid', gridTemplateColumns: '74px 62px 1fr 46px 56px', gap: 8 } }, ['id', 'time', 'source/verb', 'ok', 'ms'].map((label, index) => h('span', { key: index }, label))),
          entries.length === 0
            ? h('p', { key: 'empty', style: captionStyle }, translate('panel.empty'))
            : h('div', { key: 'rows', role: 'list' }, rows),
        ])

        const consoleSection = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
          h('div', { key: 'title', style: captionStyle }, translate('panel.console')),
          h('div', { key: 'row', style: { display: 'flex', gap: 6 } }, [
            h('input', {
              key: 'in', type: 'text', value: script, placeholder: translate('console.placeholder'),
              spellCheck: false,
              onChange: event => setScript(event.target.value),
              onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); run() } },
              style: { ...selectStyle(), flex: 1, padding: '2px 6px', fontFamily: 'var(--dsw-alias-font-family-mono, monospace)' },
            }),
            h('button', { key: 'run', type: 'button', style: buttonStyle, disabled: busy || script.trim() === '', onClick: run }, translate('console.run')),
            h('button', { key: 'clear', type: 'button', style: buttonStyle, onClick: () => setLog([]) }, translate('console.clear')),
          ]),
          h('pre', {
            key: 'log',
            style: {
              margin: 0, maxHeight: 160, overflow: 'auto',
              fontFamily: 'var(--dsw-alias-font-family-mono, monospace)',
              fontSize: 11, lineHeight: '17px', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
              color: 'var(--dsw-alias-label-secondary)',
              background: 'var(--dsw-alias-bg-secondary, transparent)',
              borderRadius: 'var(--dsw-radius-md)', padding: '4px 6px',
            },
          }, log.length === 0 ? translate('console.hint') : log.join('\n')),
        ])

        const detail = selected === null ? null : h('pre', {
          key: 'detail',
          style: {
            margin: 0, maxHeight: 140, overflow: 'auto', fontSize: 11, lineHeight: '16px',
            fontFamily: 'var(--dsw-alias-font-family-mono, monospace)',
            background: 'var(--dsw-alias-bg-secondary, transparent)', borderRadius: 'var(--dsw-radius-md)', padding: '4px 6px',
          },
        }, JSON.stringify(selected, null, 2))

        return h('section', {
          'data-pm-panel': 'global',
          style: {
            display: 'flex', flexDirection: 'column', gap: 10,
            padding: '14px 18px', height: '100%', overflow: 'auto',
            fontSize: 13, color: 'var(--dsw-alias-label-primary)',
          },
        }, [
          header,
          ledger.failed ? h('p', { key: 'off', style: { color: 'var(--dsw-alias-label-warning)', margin: 0 } }, translate('panel.noLedger')) : null,
          cards,
          feed,
          consoleSection,
          detail,
        ].filter(Boolean))
      }

      return GlobalPanel
    }

    function fieldEntries(control) {
      const widget = asText(control.widget) ?? asText(control.id)
      const known = {
        theme: [['preference', { type: 'string', enum: ['light', 'dark', 'system'] }]],
        typography: [['textSize', { type: 'integer', min: 11, max: 16 }], ['codeSize', { type: 'integer', min: 10, max: 16 }], ['terminalSize', { type: 'integer', min: 10, max: 20 }]],
        'font-family': [['codeFamily', { type: 'string' }]],
        locale: [['language', { type: 'string' }]],
        workspace: [['workspaceId', { type: 'string' }]],
        'session-model': [['model', { type: 'string' }]],
        'session-permission': [['preset', { type: 'string' }]],
        sidebar: [['collapsed', { type: 'bool' }]],
        rightbar: [['expanded', { type: 'bool' }]],
        'main-panel': [['panel', { type: 'string' }]],
        draft: [['text', { type: 'string' }]],
        'session-title': [['title', { type: 'string' }]],
        'agent-preset': [['preset', { type: 'string' }]],
        turn: [['running', { type: 'bool' }]],
        prompt: [['text', { type: 'string' }], ['mode', { type: 'string', enum: ['queue', 'steer'] }]],
        'session-nav': [['sessionId', { type: 'string' }]],
        job: [['jobId', { type: 'string' }]],
      }
      return known[widget] ?? Object.entries(asRecord(control.fields)).map(([name, field]) => [name, asRecord(field)])
    }

    function actionNames(control) {
      const declared = control.actions ?? asRecord(control.status).actions
      if (Array.isArray(declared)) return declared.filter(name => typeof name === 'string')
      return Object.keys(asRecord(declared))
    }

    function selectStyle() {
      return {
        font: 'inherit', fontSize: 11, color: 'inherit',
        background: 'var(--dsw-alias-interactive-bg-hover)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 'var(--dsw-radius-md)', padding: '0 3px',
      }
    }

    function resolveTakeover(status, sessionId) {
      const takeovers = asArray(asRecord(status).takeovers).filter(item => item !== null && typeof item === 'object')
      if (takeovers.length === 0) return null
      if (typeof sessionId === 'string' && sessionId.length > 0) {
        return takeovers.find(item => item.session === sessionId || item.sessionId === sessionId) ?? takeovers[0]
      }
      return takeovers[0]
    }

    function formatTakeover(takeover) {
      const phase = asText(takeover.phase) ?? 'active'
      const step = asNumber(takeover.step)
      const of = asNumber(takeover.of)
      if (step !== undefined && of !== undefined) return translate('dock.takeover.step', { phase, step, of })
      return translate('dock.takeover.phase', { phase })
    }

    function buildTitle(status, takeover, events, failed, controlsFailed) {
      const parts = ['ProgramMatter']
      const binding = asText(status.binding)
      if (binding !== undefined) parts.push(`binding ${binding}`)
      const revision = asNumber(status.revision)
      if (revision !== undefined) parts.push(`revision ${revision}`)
      const objects = asNumber(status.objects)
      if (objects !== undefined) parts.push(`${objects} objects`)
      const kinds = asArray(status.kinds).length
      if (kinds > 0) parts.push(`${kinds} kinds`)
      const stats = asRecord(status.stats)
      const eventsTotal = asNumber(stats.events)
      if (eventsTotal !== undefined) parts.push(`${eventsTotal} events`)
      parts.push(`${events} stream events`)
      if (takeover !== null) parts.push(`takeover ${formatTakeover(takeover)}`)
      const controlCount = asNumber(asRecord(status.controls).count)
      if (controlCount !== undefined) parts.push(`${controlCount} controls`)
      if (failed) parts.push('status unreachable')
      if (controlsFailed) parts.push('controls channel unavailable')
      return parts.join(' · ')
    }

    let dictionary
    function translate(key, params) {
      const table = dictionary && dictionary[key] !== undefined ? dictionary[key] : (en[key] ?? key)
      if (params === undefined) return table
      return String(table).replace(/\{([a-z]+)\}/gi, (match, name) => (params[name] === undefined ? match : String(params[name])))
    }

    function installLocale(ctx) {
      // Optional services must go through ctx.get: reading ctx.<name> directly
      // requires an `inject` entry and throws for anything we do not inject.
      const locale = serviceOf(ctx, 'locale')
      if (!locale || typeof locale.register !== 'function') return
      try { locale.register(LOCALE_NS, { en, zh }) } catch { /* locale is optional */ }
      try {
        const value = typeof locale.getLocale === 'function' ? locale.getLocale() : undefined
        if (typeof value === 'string') dictionary = value.startsWith('zh') ? zh : en
        else dictionary = en
      } catch { dictionary = en }
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        installLocale(ctx)
        if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') return
        ctx.slots.inject(DOCK_SLOT, () =>
          ctx.slots.register(
            { name: DOCK_SLOT, id: 'programmatter-status', order: 5, locale: LOCALE_NS },
            createDock(ctx),
          ),
        )
        // Global central panel (outside the conversation) + its sidebar entry.
        const panelComponent = createGlobalPanel(ctx)
        if (typeof ctx.slots.inject === 'function') {
          try {
            ctx.slots.inject('main', function* registerMain() {
              yield ctx.slots.register(
                { name: 'main', key: PANEL_ID, locale: LOCALE_NS },
                panelComponent,
              )
            })
          } catch { /* main slot is optional in non-shell client compositions */ }
          try {
            ctx.slots.inject('sidebar.panellist', () =>
              ctx.slots.register(
                { name: 'sidebar.panellist', id: PANEL_ID, order: 1, label: () => translate('panel.title'), locale: LOCALE_NS },
                () => h('span', { style: { fontSize: 11, fontWeight: 700, letterSpacing: '0.02em' } }, 'PM'),
              ),
            )
          } catch { /* the sidebar list is optional too */ }
        }
      },
      // Test hooks: the loader ignores extra fields.
      __test: {
        applyControl, applyAction, fieldEntries, actionNames, optionsFor: () => [],
        resolveTakeover, translate, installLocale, callHost, CHANNEL,
      },
    }
  },
})
;
//# sourceMappingURL=??@local/programmatter/client.js.map&rev=1980ed99fd18
