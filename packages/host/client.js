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
      'panel.tools': 'Lanes',
      'panel.back': 'Back to chat',
      'panel.refresh': 'Refresh',
      'panel.executions': 'Executions',
      'panel.objects': 'Objects',
      'panel.kinds': 'Kinds',
      'panel.kept': 'Kept',
      'panel.pending': 'Pending',
      'panel.binding': 'Binding',
      'panel.empty': 'No executions recorded yet.',
      'panel.noLedger': 'Execution ledger unavailable.',
      'panel.noMonitor': 'Monitor snapshot unavailable.',
      'panel.console': 'Console',
      'panel.tab.overview': 'Overview',
      'panel.tab.tools': 'Tools',
      'panel.tab.executions': 'Executions',
      'panel.tab.console': 'Console',
      'panel.health': 'Health',
      'panel.ready': 'ready',
      'panel.notReady': 'not ready',
      'panel.alerts': 'Alerts',
      'panel.noAlerts': 'No active alerts.',
      'panel.events': 'Recent events',
      'panel.noEvents': 'No events yet.',
      'tools.title': 'Multi-agent run lanes',
      'tools.refresh': 'Refresh',
      'tools.newSession': 'New session',
      'tools.loading': 'Reading lanes…',
      'tools.offline': 'The ProgramMatter bus is unreachable.',
      'tools.empty': 'No agent in this lane.',
      'tools.lane.hint.IDLE': 'idle · waiting for input',
      'tools.lane.hint.RUN': 'running a turn',
      'tools.lane.hint.APPROVE': 'waiting for your decision',
      'tools.send': 'Send',
      'tools.steer': 'Steer',
      'tools.cancel': 'Cancel',
      'tools.open': 'Open',
      'tools.approve': 'Approve',
      'tools.reject': 'Reject',
      'tools.submit': 'Submit',
      'tools.placeholder': 'Message this session…',
      'tools.other': 'Other…',
      'tools.subagent': 'subagent',
      'tools.subagentHint': 'A subagent is fed by its parent agent.',
      'tools.queued': '{count} queued',
      'tools.steering': '{count} steering',
      'tools.approval.tool': 'Tool: {tool}',
      'tools.question': 'Question',
      'tools.sent': 'Sent',
      'tools.sending': 'Sending…',
      'tools.sendFailed': 'Send failed',
      'tools.steered': 'steered',
      'tools.cancelled': 'cancelled',
      'tools.approved': 'approved',
      'tools.rejected': 'rejected',
      'tools.answered': 'answered',
      'tools.noWorkspace': 'session navigation is unavailable',
      'tools.creating': 'starting…',
      'tools.sessionStarted': 'session started',
      'tools.working': 'working…',
      'tools.clickToAnswer': 'click an option to answer',
      'tools.pickFirst': 'select or type an answer first',
      'tools.cancelConfirm': 'confirm cancel',
      'tools.offlineReason': 'ProgramMatter bus unreachable: {error}',
      'tools.decidedHere': 'decided here (the conversation card was closed)',
      'tools.hiddenArchived': '{count} archived session(s) hidden',
      'tools.mentionFiles': 'Files',
      'tools.mentionSessions': 'Sessions',
      'tools.mentionEmpty': 'No matches',
      'tools.mentionSearching': 'Searching…',
      'tools.mentionHiddenArchived': '{count} archived session(s) not offered',
      'tools.timeline': 'Timeline',
      'tools.openTimeline': 'Timeline',
      'tools.timelineTitle': '{title} · run timeline',
      'tools.timelineCount': '{count} event(s)',
      'tools.timelineRunning': '{count} running',
      'tools.timelineRunningLabel': 'running…',
      'tools.timelineRefresh': 'Refresh',
      'tools.timelineClose': 'Close',
      'tools.timelineLoading': 'Reading events…',
      'tools.timelineEmpty': 'No event yet — start a turn and this fills live.',
      'tools.timelineError': 'Event stream unavailable: {error}',
      'tools.timelineAria': 'Conversation event waterfall',
      'tools.cardActivityRunning': '{name} · {seconds}s',
      'tools.cardActivityLast': 'last · {name}',
      'tools.actions': 'Actions',
      'tools.filters': 'Filters',
      'tools.filterLanes': 'Lanes',
      'tools.filterSubagents': 'Subagents',
      'tools.filterActive': 'With activity',
      'tools.filterQuery': 'Filter by title or path',
      'tools.filterReset': 'Reset',
      'tools.filterAllHidden': 'All lanes are hidden by the filter.',
      'tools.filterNoMatch': 'No card matches the filter.',
      'tools.filterActiveCount': '{count} filter(s)',
      'tools.toolbarSummary': 'Lane summary',
      'tools.dockAria': 'Conversation dock',
      'tools.dockMore': 'More dock actions',
      'tools.dockTimeline': 'Toggle timeline',
      'tools.dockOpen': 'Open session',
      'tools.dockCancel': 'Stop the running turn',
      'tools.dockAgent': 'Agent',
      'tools.mode': 'Mode',
      'tools.mode.queue': 'Queue',
      'tools.mode.steer': 'Steer',
      'tools.mode.inject': 'Inject',
      'tools.model': 'Model',
      'tools.effort': 'Thinking depth',
      'tools.effortChanged': 'Thinking depth switched',
      'tools.modelUnknown': 'No model catalog',
      'tools.modelChanged': 'Model switched',
      'tools.injected': 'Context injected',
      'tools.subagentHint': 'A subagent receives input from its parent; timeline and open stay available.',
      'tools.approveHint': 'Decide pending requests on the card; the prompt unlocks after they settle.',
      'event.agentCreated': 'agent created',
      'event.agentDisposed': 'agent disposed',
      'event.agentStatus': 'agent status',
      'event.agentError': 'agent error',
      'event.turnStopping': 'turn stopping',
      'event.sessionCreated': 'session created',
      'event.sessionDisposed': 'session disposed',
      'event.sessionFlush': 'session flush',
      'event.tool': 'tool call',
      'event.toolsCatalog': 'tool catalog',
      'event.skillsCatalog': 'skill catalog',
      'event.commandsCatalog': 'command catalog',
      'event.approval': 'approval request',
      'event.question': 'question',
      'event.schedule': 'schedule changed',
      'event.goal': 'goal changed',
      'event.archived': 'session archived',
      'event.unarchived': 'session unarchived',
      'event.stopped': 'session stopped',
      'event.plugin': 'plugin changed',
      'event.settings': 'settings changed',
      'event.permissions': 'permission catalog',
      'event.mcp': 'mcp status',
      'event.subagentStart': 'subagent started',
      'event.subagentEnd': 'subagent ended',
      'event.models': 'models updated',
      'event.web': 'web providers',
      'event.compaction': 'compaction error',
      'event.authorization': 'authorization',
      'tools.mentionHint': 'type @ to mention a file or session',
      'tools.decisions': '{count} decisions',
      'panel.openTools': 'Tools',
      'panel.noLayout': 'the panel layout service is unavailable',
      'panel.detailClose': 'Close detail',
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
      'panel.tools': '泳道',
      'panel.back': '返回对话',
      'panel.refresh': '刷新',
      'panel.executions': '执行记录',
      'panel.objects': '对象',
      'panel.kinds': '种类',
      'panel.kept': '保留',
      'panel.pending': '待决',
      'panel.binding': '绑定',
      'panel.empty': '还没有执行记录。',
      'panel.noLedger': '执行记录不可用。',
      'panel.noMonitor': '监控快照不可用。',
      'panel.console': '控制台',
      'panel.tab.overview': '概览',
      'panel.tab.tools': '工具',
      'panel.tab.executions': '执行记录',
      'panel.tab.console': '控制台',
      'panel.health': '健康',
      'panel.ready': '就绪',
      'panel.notReady': '未就绪',
      'panel.alerts': '告警',
      'panel.noAlerts': '没有活跃告警。',
      'panel.events': '最近事件',
      'panel.noEvents': '还没有事件。',
      'tools.title': '多智能体运行泳道',
      'tools.refresh': '刷新',
      'tools.newSession': '新建会话',
      'tools.loading': '正在读取泳道…',
      'tools.offline': 'ProgramMatter 总线不可达。',
      'tools.empty': '此泳道没有智能体。',
      'tools.lane.hint.IDLE': '空闲 · 等待输入',
      'tools.lane.hint.RUN': '回合运行中',
      'tools.lane.hint.APPROVE': '等待你的决定',
      'tools.send': '发送',
      'tools.steer': '转向',
      'tools.cancel': '取消',
      'tools.open': '打开',
      'tools.approve': '批准',
      'tools.reject': '拒绝',
      'tools.submit': '提交',
      'tools.placeholder': '给该会话发消息…',
      'tools.other': '其他…',
      'tools.subagent': '子智能体',
      'tools.subagentHint': '子智能体由父智能体投递消息。',
      'tools.queued': '{count} 条排队',
      'tools.steering': '{count} 条转向',
      'tools.approval.tool': '工具：{tool}',
      'tools.question': '提问',
      'tools.sent': '已发送',
      'tools.sending': '发送中…',
      'tools.sendFailed': '发送失败',
      'tools.steered': '已转向',
      'tools.cancelled': '已取消',
      'tools.approved': '已批准',
      'tools.rejected': '已拒绝',
      'tools.answered': '已回答',
      'tools.noWorkspace': '会话导航不可用',
      'tools.creating': '正在创建…',
      'tools.sessionStarted': '会话已创建',
      'tools.working': '处理中…',
      'tools.clickToAnswer': '点击选项即回答',
      'tools.pickFirst': '请先选择或输入答案',
      'tools.cancelConfirm': '确认取消',
      'tools.offlineReason': 'ProgramMatter 总线不可达：{error}',
      'tools.decidedHere': '已在此决定（会话卡片已关闭）',
      'tools.hiddenArchived': '已隐藏 {count} 个归档会话',
      'tools.mentionFiles': '文件',
      'tools.mentionSessions': '会话',
      'tools.mentionSkill': '技能',
      'tools.mentionCommand': '命令',
      'tools.mentionEmpty': '没有匹配项',
      'tools.mentionUnavailable': '此宿主视图未挂载引用服务（@ 文件/会话、/ 技能）',
      'tools.mentionSearching': '搜索中…',
      'tools.mentionHiddenArchived': '{count} 个归档会话不可引用',
      'tools.timeline': '时间轴',
      'tools.openTimeline': '时间轴',
      'tools.timelineTitle': '{title} · 运行时间轴',
      'tools.timelineCount': '{count} 个事件',
      'tools.timelineRunning': '{count} 个运行中',
      'tools.timelineRunningLabel': '运行中…',
      'tools.timelineRefresh': '刷新',
      'tools.timelineClose': '关闭',
      'tools.timelineLoading': '正在读取事件…',
      'tools.timelineEmpty': '还没有事件——发起一轮对话后这里会实时长出来。',
      'tools.timelineError': '事件流不可用：{error}',
      'tools.timelineAria': '对话事件瀑布',
      'tools.cardActivityRunning': '运行中 {name} · {seconds}s',
      'tools.cardActivityLast': '最近 · {name}',
      'tools.actions': '操作',
      'tools.filters': '筛选',
      'tools.filterLanes': '泳道',
      'tools.filterSubagents': '子代理',
      'tools.filterActive': '仅有活动',
      'tools.filterQuery': '按标题或路径筛选',
      'tools.filterReset': '重置',
      'tools.filterAllHidden': '筛选把所有泳道都隐藏了。',
      'tools.filterNoMatch': '没有卡片符合筛选条件。',
      'tools.filterActiveCount': '{count} 项筛选',
      'tools.toolbarSummary': '泳道概览',
      'tools.dockAria': '对话浮层',
      'tools.dockMore': '更多浮层操作',
      'tools.dockTimeline': '展开/收起时间轴',
      'tools.dockOpen': '打开会话',
      'tools.dockCancel': '停止当前回合',
      'tools.dockAgent': '智能体',
      'tools.mode': '模式',
      'tools.mode.queue': '排队',
      'tools.mode.steer': '转向',
      'tools.mode.inject': '注入',
      'tools.model': '模型',
      'tools.effort': '思考深度',
      'tools.effortChanged': '思考深度已切换',
      'tools.modelUnknown': '暂无模型目录',
      'tools.modelChanged': '模型已切换',
      'tools.injected': '上下文已注入',
      'tools.subagentHint': '子代理的输入由父代理投递；时间轴与打开仍可用。',
      'tools.approveHint': '待决请求在卡片上处理；处理完即可发送。',
      'event.agentCreated': '代理创建',
      'event.agentDisposed': '代理销毁',
      'event.agentStatus': '代理状态',
      'event.agentError': '代理错误',
      'event.turnStopping': '回合停止',
      'event.sessionCreated': '会话创建',
      'event.sessionDisposed': '会话销毁',
      'event.sessionFlush': '会话落盘',
      'event.tool': '工具调用',
      'event.toolsCatalog': '工具目录',
      'event.skillsCatalog': '技能目录',
      'event.commandsCatalog': '命令目录',
      'event.approval': '审批请求',
      'event.question': '提问',
      'event.schedule': '定时变更',
      'event.goal': '目标变更',
      'event.archived': '会话归档',
      'event.unarchived': '取消归档',
      'event.stopped': '会话停止',
      'event.plugin': '插件变更',
      'event.settings': '设置变更',
      'event.permissions': '权限目录',
      'event.mcp': 'MCP 状态',
      'event.subagentStart': '子代理开始',
      'event.subagentEnd': '子代理结束',
      'event.models': '模型更新',
      'event.web': '网络提供方',
      'event.compaction': '压缩错误',
      'event.authorization': '授权',
      'tools.mentionHint': '输入 @ 可引用文件或会话',
      'tools.decisions': '{count} 个待决',
      'panel.openTools': '工具',
      'panel.noLayout': '面板布局服务不可用',
      'panel.detailClose': '关闭详情',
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

    /** Resolve one method of a Host remote namespace (dotted service first). */
    // Remote namespaces mounted through `inject` are the supported access path;
    // this table is filled when the services become available.
    const mentionRemotes = { fileReferences: undefined, sessionReferenceResolver: undefined, skills: undefined }

    function remoteMethod(ctx, namespace, method) {
      const candidates = []
      const injected = mentionRemotes[namespace]
      if (injected !== undefined && injected !== null) candidates.push(injected)
      const direct = serviceOf(ctx, `remote.${namespace}`)
      if (direct !== undefined && direct !== null) candidates.push(direct)
      try {
        const bracket = ctx === undefined || ctx === null ? undefined : ctx[`remote.${namespace}`]
        if (bracket !== undefined && bracket !== null) candidates.push(bracket)
      } catch { /* a guard proxy may refuse the read */ }
      const parent = remoteOf(ctx)
      if (parent !== undefined && parent !== null) {
        try {
          const nested = parent[namespace]
          if (nested !== undefined && nested !== null) candidates.push(nested)
        } catch { /* a guard proxy may refuse the read */ }
      }
      for (const target of candidates) {
        try {
          if (typeof target[method] === 'function') return target[method].bind(target)
        } catch { /* try the next shape */ }
      }
      return undefined
    }

    // Effective slash commands are a per-agent view (scoped built-ins such as
    // goal/plan/compact only exist on a live Agent), so they come from the PM
    // session object instead of the session-scoped remote namespace. The small
    // cache keeps the mention menu from invoking on every keystroke.
    const SLASH_COMMAND_TTL_MS = 60_000
    const slashCommandCache = new Map()
    const skillNameCache = { at: 0, names: [] }

    async function sessionCommands(ctx, sessionId) {
      const cached = slashCommandCache.get(sessionId)
      if (cached !== undefined && Date.now() - cached.at < SLASH_COMMAND_TTL_MS) return cached
      try {
        const outcome = await callHost(ctx, 'pm/verb', {
          verb: 'invoke',
          args: { uri: `pm://dsh/session/${encodeURIComponent(sessionId)}`, action: 'commands', args: {} },
        })
        const envelope = asRecord(outcome.ok ? outcome.value : {})
        if (outcome.ok !== true || asRecord(envelope).ok === false) return { ok: false, descriptors: [] }
        const data = asRecord(asRecord(envelope).data)
        const value = {
          at: Date.now(),
          ok: true,
          live: data.live !== false,
          descriptors: asArray(data.descriptors).map(entry => asRecord(entry)),
        }
        slashCommandCache.set(sessionId, value)
        return value
      } catch { return { ok: false, descriptors: [] } }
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

  /** Whether decorative motion is allowed right now (the OS setting wins). */
  function motionAllowed() {
    try {
      return typeof matchMedia !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches !== true
    } catch { return true }
  }

  /**
   * FLIP: after every commit, compare each lane card's box with the one it
   * had last time. A card that changed lanes is remounted under a different
   * column, so this replays the move as a 240ms flight instead of a jump.
   * Transform-only, so it never touches the grid layout.
   */
  function flipCards(cardNodes, cardRects) {
    const nodes = cardNodes.current
    const alive = new Set()
    for (const [id, node] of nodes) {
      alive.add(id)
      if (node === null || node === undefined || typeof node.getBoundingClientRect !== 'function') continue
      const box = node.getBoundingClientRect()
      const previous = cardRects.current.get(id)
      cardRects.current.set(id, { left: box.left, top: box.top })
      if (previous === undefined || motionAllowed() === false) continue
      const dx = previous.left - box.left
      const dy = previous.top - box.top
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue
      if (typeof node.animate !== 'function') continue
      try {
        node.animate([
          { transform: `translate(${dx}px, ${dy}px)`, opacity: 0.75 },
          { transform: 'none', opacity: 1 },
        ], { duration: 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' })
      } catch { /* a browser without WAAPI keeps the jump */ }
    }
    for (const id of [...cardRects.current.keys()]) if (!alive.has(id)) cardRects.current.delete(id)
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
      // The dock advertises blocked agents so the APPROVE lane is discoverable
      // from anywhere, not only after opening the panel.
      const loadPendingApprovals = async () => {
        try {
          const response = await fetch('/pm/monitor', { credentials: 'same-origin' })
          if (!response.ok) return { ok: false, error: `monitor ${response.status}` }
          const body = await response.json()
          const pending = Number(asRecord(asRecord(body.metrics).approvals).pending) || 0
          return { ok: true, value: { pending } }
        } catch (error) {
          return { ok: false, error: String(error) }
        }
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
        const approvals = useLoader(loadPendingApprovals, POLL_INTERVAL_MS)
        const pendingApprovals = Number(asRecord(approvals.value).pending) || 0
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
                  // Enter also commits an IME candidate; never send the draft then.
                  if (event.nativeEvent?.isComposing === true || event.keyCode === 229) return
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
                disabled: consoleBusy || consoleScript.trim() === '',
                style: withDisabled(consoleButtonStyle, consoleBusy || consoleScript.trim() === ''),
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
        const dot = status.failed ? 'var(--dsw-alias-state-warn-primary, #d97706)' : 'var(--dsw-alias-state-success-primary, #16a34a)'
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
          className: 'pmv2-dock',
        }, [
          h('style', { key: 'motion', className: 'pmv2-motion' }, MOTION_CSS),
          h('span', { key: 'dot', style: { width: 6, height: 6, borderRadius: 999, background: dot, flex: 'none' } }),
          h('span', { key: 'label', style: { color: 'var(--dsw-alias-label-primary-dimmed)' } }, headline),
          takeover === null ? null : h('span', { key: 'takeover' }, formatTakeover(takeover)),
          busy === '' ? null : h('span', { key: 'busy', style: { opacity: 0.7 } }, `· ${busy}`),
          error === '' ? null : h('span', { key: 'error', style: { color: 'var(--dsw-alias-state-warn-primary, #d97706)' } }, `· ${error}`),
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
            onClick: () => { if (!showPanel(ctx, 'overview')) setError(translate('panel.noLayout')) },
            style: {
              font: 'inherit', fontSize: 11, lineHeight: '16px', cursor: 'pointer',
              color: 'var(--dsw-alias-label-secondary)',
              background: 'transparent', border: '1px solid var(--dsw-alias-border-l1)',
              borderRadius: 'var(--dsw-radius-md)', padding: '0 5px',
            },
          }, translate('panel.open')),
          h('button', {
            key: 'lanes-panel',
            type: 'button',
            'data-pm-panel-open': 'tools',
            title: translate('tools.title'),
            'data-pm-pending': String(pendingApprovals),
            onClick: () => { if (!showPanel(ctx, 'tools')) setError(translate('panel.noLayout')) },
            style: {
              font: 'inherit', fontSize: 11, lineHeight: '16px', cursor: 'pointer',
              color: pendingApprovals > 0 ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-label-secondary)',
              background: 'transparent', border: '1px solid var(--dsw-alias-border-l1)',
              borderRadius: 'var(--dsw-radius-md)', padding: '0 5px',
            },
          }, pendingApprovals > 0
            ? `${translate('panel.openTools')} (${pendingApprovals})`
            : translate('panel.openTools')),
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


    // ── global panel ────────────────────────────────────────────────────────
    const PANEL_TABS = ['overview', 'tools', 'executions', 'console']
    // Motion layer: one scoped stylesheet rendered inside our own subtree (unmount
    // removes it). Durations/easing follow the host's conventions (100–160 ms,
    // cubic-bezier(0.2, 0.8, 0.2, 1)) and honour prefers-reduced-motion.
    const MOTION_CSS = `
.pmv2-motion { display: none; }
.pmv2-body { animation: pmv2-fade 140ms ease both; flex: 1 1 auto; min-height: 0; }
.pmv2-body button, .pmv2-body input, .pmv2-tabs button,
.pmv2-dock button, .pmv2-dock input {
  transition: background-color 100ms ease, border-color 100ms ease, color 100ms ease,
    opacity 120ms ease, box-shadow 120ms ease;
}
.pmv2-body button:hover:not(:disabled), .pmv2-dock button:hover:not(:disabled) { filter: brightness(1.06); }
.pmv2-body button:active:not(:disabled), .pmv2-dock button:active:not(:disabled) { transform: translateY(1px); }
.pmv2-body button:focus-visible, .pmv2-body input:focus-visible,
.pmv2-dock .pmv2-send {
  transition: filter 120ms ease, transform 120ms ease, box-shadow 120ms ease;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.16);
}
.pmv2-dock .pmv2-send:hover:not(:disabled) { filter: brightness(1.08); box-shadow: 0 3px 12px rgba(0, 0, 0, 0.24); }
.pmv2-dock .pmv2-send:active:not(:disabled) { transform: translateY(1px); filter: brightness(0.96); }
.pmv2-dock .pmv2-dock-trigger {
  border-radius: 999px;
  transition: background-color 120ms ease, color 120ms ease;
}
.pmv2-dock .pmv2-dock-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.pmv2-dock .pmv2-dock-trigger[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover); }
.pmv2-dock .pmv2-mode-option { transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease; }
.pmv2-dock .pmv2-mode-option:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.pmv2-dock button:focus-visible, .pmv2-dock input:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.pmv2-body input:focus { border-color: var(--dsw-alias-state-business-primary); }
.pmv2-card { animation: pmv2-card-in 160ms cubic-bezier(0.2, 0.8, 0.2, 1) both; will-change: transform; }
.pmv2-card.pmv2-card-flash { animation: pmv2-flash 620ms ease-out 1; }
.pmv2-count { display: inline-block; animation: pmv2-pop 200ms cubic-bezier(0.2, 0.8, 0.2, 1); }
.pmv2-approval { animation: pmv2-attention 1.2s ease-out 1; }
.pmv2-dot-run { animation: pmv2-pulse 2s ease-in-out infinite; }
.pmv2-waterfall-live { animation: pmv2-pulse 1.2s ease-in-out infinite; }
.pmv2-waterfall-live:hover { animation-play-state: paused; }
.pmv2-popover { animation: pmv2-popover-in 120ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
/* The shared dock floats up from the bottom while a card is focused. */
.pmv2-dock textarea::placeholder { color: var(--dsw-alias-label-caption); opacity: 1; }
.pmv2-dock[data-pm-dock-state="open"] { animation: pmv2-dock-in 220ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
.pmv2-dock[data-pm-dock-state="closed"] { animation: pmv2-dock-out 200ms cubic-bezier(0.4, 0, 0.6, 1) both; }
/* Focused card: a steady ring plus a slow breathing pulse so it is obvious
   which conversation the dock is driving. */
.pmv2-card-focused {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
  animation: pmv2-focus-ring 2.4s ease-in-out infinite;
}
/* Ghost toolbar icons: chrome appears on hover / while the control is open. */
.pmv2-icon-button { border-radius: var(--dsw-radius-md); }
.pmv2-icon-button:hover:not(:disabled),
.pmv2-icon-button[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-tertiary, rgba(127, 127, 127, 0.16))) !important;
  color: var(--dsw-alias-label-primary) !important;
}
/* Popover rows: a clear hover state on the opaque surface. */
.pmv2-menu-item:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-tertiary, rgba(127, 127, 127, 0.14))) !important;
}
.pmv2-filters { animation: pmv2-enter 140ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
@keyframes pmv2-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes pmv2-enter { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: none; } }
@keyframes pmv2-card-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes pmv2-pop { from { transform: scale(0.72); opacity: 0.4; } to { transform: none; opacity: 1; } }
@keyframes pmv2-flash { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--dsw-alias-state-success-primary) 40%, transparent); } 100% { box-shadow: 0 0 0 3px transparent; } }
@keyframes pmv2-attention {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); }
  60% { box-shadow: 0 0 0 4px color-mix(in srgb, var(--dsw-alias-state-warn-primary) 0%, transparent); }
  100% { box-shadow: none; }
}
@keyframes pmv2-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
@keyframes pmv2-waterfall-pulse { 0%, 100% { opacity: 0.45; } 50% { opacity: 0.85; } }
@keyframes pmv2-popover-in { from { opacity: 0; transform: translateY(-3px) scale(0.98); } to { opacity: 1; transform: none; } }
@keyframes pmv2-dock-in { from { opacity: 0; transform: translateY(32px); } to { opacity: 1; transform: none; } }
@keyframes pmv2-dock-out { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateY(calc(100% + 32px)); } }
/* Compact send pill spinner while a prompt is in flight. */
.pmv2-send-spinner {
  width: 10px; height: 10px; border-radius: 999px; display: inline-block;
  border: 2px solid currentColor; border-top-color: transparent;
  animation: pmv2-spin 800ms linear infinite;
}
@keyframes pmv2-spin { to { transform: rotate(360deg); } }
@keyframes pmv2-focus-ring {
  0%, 100% { box-shadow: 0 0 0 1px color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent); }
  50% { box-shadow: 0 0 0 4px color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); }
}
@media (prefers-reduced-motion: reduce) {
  .pmv2-body, .pmv2-card, .pmv2-card.pmv2-card-flash, .pmv2-count, .pmv2-approval, .pmv2-dot-run,
  .pmv2-waterfall-live, .pmv2-popover, .pmv2-filters, .pmv2-dock, .pmv2-card-focused, .pmv2-send-spinner { animation: none; }
  .pmv2-dock { transition: none !important; }
  .pmv2-icon-button:hover:not(:disabled), .pmv2-menu-item:hover:not(:disabled) { background: none !important; }
  .pmv2-body button, .pmv2-body input, .pmv2-tabs button, .pmv2-dock button, .pmv2-dock input { transition: none; }
  .pmv2-body button:active:not(:disabled), .pmv2-dock button:active:not(:disabled) { transform: none; }
}
`
    const LANES = ['IDLE', 'RUN', 'APPROVE']
    const DOCK_MODES = ['queue', 'steer', 'inject']
    const LANE_POLL_MS = 2000
    const MONITOR_ROUTE = '/pm/monitor'
    const LANE_COLORS = {
      IDLE: 'var(--dsw-alias-state-idle-primary)',
      RUN: 'var(--dsw-alias-state-business-primary)',
      APPROVE: 'var(--dsw-alias-state-warn-primary)',
    }

    /** Which tab the panel opens on; shared by the dock shortcuts and the panel. */
    const panelStore = {
      tab: 'overview',
      listeners: new Set(),
      get() { return this.tab },
      set(tab) {
        if (!PANEL_TABS.includes(tab) || tab === this.tab) return
        this.tab = tab
        for (const listener of [...this.listeners]) {
          try { listener() } catch { /* a subscriber never blocks navigation */ }
        }
      },
      subscribe(listener) {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      },
    }

    /** Open the global panel on one tab; false when the shell has no panel slot. */
    function showPanel(ctx, tab) {
      panelStore.set(tab)
      const layout = serviceOf(ctx, 'layout')
      if (layout && typeof layout.selectPanel === 'function') {
        layout.selectPanel(PANEL_ID)
        return true
      }
      return false
    }

    /** Locate the `@query` token the caret sits in, or null. */
    function mentionToken(text, caret) {
      const whole = String(text ?? '')
      const before = whole.slice(0, caret === undefined ? whole.length : caret)
      const reference = /(^|[ \t\n])@([^\s@]*)$/u.exec(before)
      if (reference !== null) {
        const query = reference[2] ?? ''
        return { kind: 'reference', query, start: before.length - query.length - 1 }
      }
      // `/token` at a token boundary — slash commands and skill references.
      const slash = /(^|[ \t\n])\/([\w-]*)$/u.exec(before)
      if (slash !== null) {
        const query = slash[2] ?? ''
        return { kind: 'slash', query, start: before.length - query.length - 1 }
      }
      return null
    }

    /** File candidate → the text the host's own `@file` grammar recognizes. */
    function fileMention(candidate) {
      const path = asText(asRecord(candidate).path)
      if (path === undefined) return undefined
      if (asRecord(candidate).kind === 'directory') return /\s/u.test(path) ? `@"${path}/` : `@${path}/`
      return /\s/u.test(path) ? `@"${path}"` : `@${path}`
    }

    /**
     * Split composer text into plain runs and the reference tokens the DSH
     * composer renders as inline chips. The grammar mirrors the host user-text
     * rules (session mention, quoted/unquoted file or folder, slash command or
     * skill), so the same spelling is sent and the same span gets a chip.
     */
    function mentionSegments(text, known = {}) {
      const source = String(text ?? '')
      const commands = known.commands instanceof Set ? known.commands : new Set()
      const skills = known.skills instanceof Set ? known.skills : new Set()
      const candidates = []
      const collect = (regex, build) => {
        regex.lastIndex = 0
        for (let match = regex.exec(source); match !== null; match = regex.exec(source)) {
          if (match[0].length === 0) { regex.lastIndex += 1; continue }
          const built = build(match)
          if (built === undefined || built.raw === undefined) continue
          candidates.push({ start: match.index, end: match.index + built.raw.length, ...built })
        }
      }
      collect(/@\[([^\]\n]*)\]\(dsh-session:[A-Za-z0-9_-]+\)/gu, match => ({
        kind: 'session', raw: match[0], label: (match[1] ?? '').trim() || 'session',
      }))
      collect(/(?<!\S)@"[^"\n]+"|(?<!\S)@[^\s]+/gu, match => {
        const token = match[0]
        const quoted = token.startsWith('@"')
        const raw = quoted ? token : token.replace(/[.,;:!?，。；：！？]+$/u, '')
        if (raw.length <= 1) return undefined
        const path = raw.slice(1).replace(/^"|"$/gu, '')
        const folder = path.endsWith('/')
        const stem = folder ? path.slice(0, -1) : path
        const label = stem.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
        return { kind: folder ? 'folder' : 'file', raw, label }
      })
      collect(/(?<!\S)\/([\w-]+)(?!\S)/gu, match => {
        const name = String(match[1] ?? '').toLowerCase()
        if (commands.has(name)) return { kind: 'command', raw: match[0], label: `/${match[1]}` }
        if (skills.has(name)) return { kind: 'skill', raw: match[0], label: `/${match[1]}` }
        return undefined
      })
      candidates.sort((left, right) => left.start - right.start || right.end - left.end)
      const segments = []
      let cursor = 0
      for (const candidate of candidates) {
        if (candidate.start < cursor) continue
        if (candidate.start > cursor) segments.push({ type: 'text', text: source.slice(cursor, candidate.start) })
        segments.push({ type: 'ref', kind: candidate.kind, raw: candidate.raw, label: candidate.label })
        cursor = candidate.end
      }
      if (cursor < source.length) segments.push({ type: 'text', text: source.slice(cursor) })
      return segments
    }

    /** Small inline icon for one reference chip kind (matches the native chip scale). */
    function refChipIcon(kind) {
      const paths = {
        file: ['M4 2.5 H9 L12 5.5 V13.5 H4 Z', 'M8.8 2.6 V5.4 H11.6'],
        folder: ['M2.5 4.5 H6 L7.4 6 H13.5 V12.5 H2.5 Z'],
        session: ['M3 3.5 H13 V11 H8 L5 13 V11 H3 Z'],
        command: ['M5.2 5.8 L3 8 L5.2 10.2', 'M10.8 5.8 L13 8 L10.8 10.2'],
        skill: ['M8 2.6 L9.7 6.3 L13.4 6.7 L10.6 9.2 L11.4 13 L8 11 L4.6 13 L5.4 9.2 L2.6 6.7 L6.3 6.3 Z'],
      }
      const shape = paths[kind] ?? paths.file
      return h('svg', {
        key: 'icon', width: 12, height: 12, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false',
        style: { flex: 'none' },
      }, shape.map((d, index) => h('path', {
        key: index, d, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
      })))
    }

    /**
     * Render one chip over the transparent composer text. The hidden raw token
     * reserves exactly the original text width, so the caret and wrapping stay
     * aligned with the native textarea underneath.
     */
    function renderRefChip(key, segment) {
      return h('span', {
        key,
        // An inline (not inline-block) wrapper keeps the hidden raw token in the
        // normal line-breaking flow, exactly like the transparent textarea text,
        // so the caret never drifts even for very long session mentions.
        style: { position: 'relative', verticalAlign: 'baseline' },
      }, [
        h('span', { key: 'raw', 'aria-hidden': 'true', style: { visibility: 'hidden', whiteSpace: 'pre-wrap' } }, segment.raw),
        h('span', {
          key: 'chip', 'data-pm-ref-chip': segment.kind, className: 'pmv2-ref-chip', title: segment.raw,
          style: {
            position: 'absolute', left: 0, top: 0, height: '1.5em',
            display: 'inline-flex', alignItems: 'center', gap: 4,
            overflow: 'hidden', whiteSpace: 'nowrap', maxWidth: '100%',
            color: 'var(--dsw-alias-state-business-primary)', fontWeight: 500,
            fontFamily: segment.kind === 'skill' || segment.kind === 'command'
              ? 'var(--dsw-font-markdown-code-font-family)'
              : 'inherit',
          },
        }, [refChipIcon(segment.kind), h('span', { key: 'label', style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, segment.label)]),
      ])
    }

    /** Triangle trigger for the dock action popover: up (closed) / down (open). */
    function dockTriggerIcon(open) {
      const points = open ? '3,5 13,5 8,12' : '3,11 13,11 8,4'
      return h('svg', { key: 'trigger', width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        [h('polygon', { key: 'tri', points, fill: 'currentColor' })])
    }

    /** Icon for one dock action (timeline / open / cancel). */
    function dockActionGlyph(action) {
      if (action === 'timeline') {
        return h('svg', { key: 'g', width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
          [[4, 12], [8, 9], [12, 6]].map(([y, w], index) => h('rect', { key: index, x: 2, y, width: w, height: 1.7, rx: 0.85, fill: 'currentColor' })))
      }
      if (action === 'open') {
        return h('svg', { key: 'g', width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' }, [
          h('path', { key: 'box', d: 'M6.4 3.4 L3.6 3.4 L3.6 12.4 L12.6 12.4 L12.6 9.6', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
          h('path', { key: 'arrow', d: 'M8.6 7.4 L12.8 3.2 M10.2 3.2 L12.8 3.2 L12.8 5.8', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        ])
      }
      return h('svg', { key: 'g', width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' }, [
        h('rect', { key: 'stop', x: 4.2, y: 4.2, width: 7.6, height: 7.6, rx: 1.4, fill: 'currentColor' }),
      ])
    }

    /** Three-bar icon for the primary-actions menu button. */
    function barsIcon() {
      return h('svg', { key: 'bars', width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        [3.5, 7.5, 11.5].map((y, index) => h('rect', {
          key: index, x: 2, y, width: 12, height: 1.6, rx: 0.8, fill: 'currentColor',
        })))
    }

    /**
     * Filter toggle icon: three bars plus a down chevron while the filter bar
     * is closed, and an up arrow once it is open.
     */
    function filterIcon(open) {
      if (open === true) {
        // Open: the same control reads as "collapse", an up arrow.
        return h('svg', { key: 'filter', width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' }, [
          h('path', {
            key: 'up', d: 'M8 13.2 L8 3.6 M3.8 7.4 L8 3.2 L12.2 7.4',
            fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
          }),
        ])
      }
      // Closed: three horizontal lines, longest on top, shortest at the bottom,
      // all centre-aligned on the same vertical axis (centre-symmetric).
      return h('svg', { key: 'filter', width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        [12, 8.5, 5].map((width, index) => h('rect', {
          key: `line-${index}`,
          x: 8 - width / 2,
          y: 4.4 + index * 3,
          width,
          height: 1.8,
          rx: 0.9,
          fill: 'currentColor',
        })))
    }

    /** The lane an agent belongs to; anything unexpected is treated as idle. */
    function laneOf(agent) {
      const lane = asText(asRecord(asRecord(agent).status).lane)
      return LANES.includes(lane) ? lane : 'IDLE'
    }

    /** Archived sessions are hidden from every grouping surface, lanes included. */
    function archivedOf(agent) {
      return asRecord(asRecord(agent).status).archived === true
    }

    /**
     * The host's authoritative archived-session set, read from the client
     * Workspace projection. That projection is pushed by the Host, so it also
     * covers sessions that are no longer live and therefore never appear as an
     * agent snapshot. The service is optional: without it the caller still
     * falls back to the archived flags carried by the lane list itself.
     * @param ctx plugin context
     * @returns the archived session ids (empty when the projection is absent)
     */
    function archivedSessionIdsOf(ctx) {
      try {
        const snapshot = serviceOf(ctx, 'workspaces')?.list?.getSnapshot?.()
        return new Set(asArray(asRecord(snapshot).archivedSessionIds).map(id => String(id)))
      } catch { return new Set() }
    }

    /** Readable label per bridged DSH event name (the waterfall's left column). */
    const EVENT_LABEL_KEYS = Object.freeze({
      'agent/created': 'event.agentCreated',
      'agent/disposed': 'event.agentDisposed',
      'agent/status': 'event.agentStatus',
      'agent/error': 'event.agentError',
      'agent/turn-stopping': 'event.turnStopping',
      'session/created': 'event.sessionCreated',
      'session/disposed': 'event.sessionDisposed',
      'session/flush': 'event.sessionFlush',
      'tools/execute': 'event.tool',
      'tools/change': 'event.toolsCatalog',
      'skills/change': 'event.skillsCatalog',
      'commands/change': 'event.commandsCatalog',
      'approval/request': 'event.approval',
      'user-questions/request': 'event.question',
      'schedule/changed': 'event.schedule',
      'goal/changed': 'event.goal',
      'workspace/session-archived': 'event.archived',
      'workspace/session-unarchiving': 'event.unarchived',
      'workspace/session-stop': 'event.stopped',
      'plugin-manager/changed': 'event.plugin',
      'settings/document-updated': 'event.settings',
      'permission-presets/catalog-changed': 'event.permissions',
      'mcp-manager/status': 'event.mcp',
      'subagent/start': 'event.subagentStart',
      'subagent/end': 'event.subagentEnd',
      'llm/models-updated': 'event.models',
      'web/providers-changed': 'event.web',
      'compaction/summary-error': 'event.compaction',
      'authorization/settled': 'event.authorization',
    })

    /** Localize one bridged event name; unknown names stay verbatim. */
    function eventLabel(name) {
      const key = EVENT_LABEL_KEYS[String(name ?? '')]
      return key === undefined ? String(name ?? '?') : translate(key)
    }

    /** Compact timeline offset: milliseconds below one second, else seconds. */
    function formatOffset(ms) {
      const value = Number(ms)
      if (!Number.isFinite(value) || value <= 0) return '+0ms'
      return value < 1000 ? `+${Math.round(value)}ms` : `+${(value / 1000).toFixed(1)}s`
    }

    /** One-line detail for a timeline row, from its redacted identity facts. */
    function timelineDetail(row) {
      const facts = asRecord(asRecord(row).facts)
      const parts = []
      for (const [key, value] of Object.entries(facts)) {
        if (key === 'sessionId' || key === 'agentId' || key === 'parentSessionId') continue
        if (value === undefined || value === null) continue
        parts.push(typeof value === 'object' ? JSON.stringify(value) : String(value))
        if (parts.length >= 2) break
      }
      if (row.error !== undefined && row.error !== null && String(row.error) !== '') parts.push(String(row.error))
      return parts.join(' · ')
    }

    /**
     * Pair bridged events into waterfall rows. A waterfall start/end pair with
     * the same name and call identity becomes ONE row carrying the measured
     * duration; a start without its end stays running. Emit events are rows.
     */
    function timelineRows(events) {
      const rows = []
      const open = new Map()
      const keyOf = status => {
        const facts = asRecord(asRecord(status).facts)
        return `${String(asRecord(status).name ?? '')}:${String(facts.callId ?? facts.id ?? facts.sessionId ?? asRecord(status).seq ?? '')}`
      }
      for (const status of asArray(events)) {
        const record = asRecord(status)
        const phase = record.phase
        const key = keyOf(record)
        const at = Number(record.at ?? 0)
        if (phase === 'start') {
          const row = { name: record.name, at, startedAt: Number(record.startedAt ?? at), facts: asRecord(record.facts), durationMs: undefined, running: true, ok: undefined, error: undefined, key }
          rows.push(row)
          open.set(key, row)
          continue
        }
        if (phase === 'end') {
          const row = open.get(key)
          if (row !== undefined) {
            open.delete(key)
            row.running = false
            row.durationMs = Number(record.durationMs ?? 0)
            row.ok = record.ok
            row.error = record.error
            continue
          }
        }
        rows.push({
          name: record.name, at, startedAt: Number(record.startedAt ?? at), facts: asRecord(record.facts),
          durationMs: record.durationMs === undefined ? undefined : Number(record.durationMs),
          running: false, ok: record.ok, error: record.error, key,
        })
      }
      rows.sort((left, right) => left.at - right.at || String(left.key).localeCompare(String(right.key)))
      return rows
    }

    /** Bridged events whose facts name this conversation (or its agent). */
    function eventsOfSession(events, sessionId) {
      return asArray(events)
        .filter(status => {
          const facts = asRecord(asRecord(status).facts)
          return facts.sessionId === sessionId || facts.agentId === sessionId || facts.parentSessionId === sessionId
        })
        .sort((left, right) => Number(asRecord(left).at ?? 0) - Number(asRecord(right).at ?? 0)
          || Number(asRecord(left).seq ?? 0) - Number(asRecord(right).seq ?? 0))
    }

    /** Group agent snapshots into the three lanes, each sorted by display name. */
    function groupLanes(items) {
      const groups = { IDLE: [], RUN: [], APPROVE: [] }
      for (const item of asArray(items)) {
        if (archivedOf(item)) continue
        groups[laneOf(item)].push(item)
      }
      const name = agent => (asText(asRecord(agent.status).title) ?? asText(agent.id) ?? '').toLowerCase()
      for (const lane of LANES) groups[lane].sort((left, right) => name(left).localeCompare(name(right)))
      return groups
    }

    /** The blocking decisions one agent is waiting on. */
    function pendingOf(agent) {
      return asArray(asRecord(asRecord(agent).status).pending).filter(entry => asRecord(entry).state === 'pending')
    }

    /** One answer item; `custom` only rides along when the operator typed text. */
    function answerItem(question, selected, custom) {
      const item = { id: String(asRecord(question).id ?? ''), selected: asArray(selected).map(String) }
      if (typeof custom === 'string' && custom.trim() !== '') item.custom = custom
      return item
    }

    /**
     * Global central panel: a ProgramMatter dashboard that lives outside the
     * conversation (registered on the `main` slot). Tabs: overview, the
     * multi-agent run lanes (tools), the execution ledger and the console.
     * Reads and writes go through the same authenticated channel as the dock.
     */
    function createGlobalPanel(ctx) {
      const ReactRef = React

      function useLoader(loader, intervalMs) {
        const [state, setState] = ReactRef.useState({ value: null, failed: false, error: '' })
        const [nonce, setNonce] = ReactRef.useState(0)
        ReactRef.useEffect(() => {
          let alive = true
          let inFlight = false
          const run = async () => {
            // A slow poll must not land after a newer one and regress the view.
            if (inFlight) return
            inFlight = true
            let outcome
            try { outcome = await loader() } catch (error) { outcome = { ok: false, error: String(error) } }
            inFlight = false
            if (!alive) return
            if (outcome.ok) setState({ value: outcome.value, failed: false, error: '' })
            else setState(current => ({ value: current.value, failed: true, error: String(outcome.error ?? '') }))
          }
          run()
          const timer = intervalMs > 0 ? setInterval(run, intervalMs) : undefined
          return () => { alive = false; if (timer !== undefined) clearInterval(timer) }
        }, [nonce, intervalMs])
        return {
          value: state.value,
          failed: state.failed,
          error: state.error,
          reload: () => setNonce(current => current + 1),
        }
      }

      /** Resolve a localized presentation map (e.g. `displayReason`) for the current UI language. */
      function localized(value) {
        const map = asRecord(value)
        let language = 'en'
        try {
          const locale = serviceOf(ctx, 'locale')
          if (locale && typeof locale.getLocale === 'function') language = String(locale.getLocale() ?? 'en')
        } catch { /* locale is optional */ }
        if (typeof map[language] === 'string') return map[language]
        const prefix = language.slice(0, 2)
        for (const [code, text] of Object.entries(map)) {
          if (typeof text === 'string' && code.slice(0, 2) === prefix) return text
        }
        return typeof map.en === 'string' ? map.en : undefined
      }

      function useFlip(cardNodes, cardRects) {
        const useLayout = ReactRef.useLayoutEffect ?? ReactRef.useEffect
        useLayout(() => { flipCards(cardNodes, cardRects) })
      }

      /** Disabled controls must LOOK disabled (inline styles bypass UA greying). */
      function withDisabled(style, disabled) {
        return disabled ? { ...style, opacity: 0.55, cursor: 'default' } : style
      }

      const loadJson = async (route) => {
        try {
          const response = await fetch(route, { credentials: 'same-origin' })
          if (!response.ok) return { ok: false, error: `${route} ${response.status}` }
          return { ok: true, value: await response.json() }
        } catch (error) {
          return { ok: false, error: String(error) }
        }
      }
      const loadMonitor = () => loadJson(MONITOR_ROUTE)
      const loadExecutions = async () => {
        const outcome = await callHost(ctx, 'executions', { limit: 60 })
        return outcome.ok ? { ok: true, value: outcome.value } : outcome
      }
      /**
       * One poll serves the lanes AND the card activity strips: agents plus the
       * bridged Host-event ring. Both are read verbs, so the poll never writes
       * the execution ledger.
       */
      const loadLanes = async () => {
        const [agentsOutcome, eventsOutcome] = await Promise.all([
          callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/agent', view: 'full', limit: 200 } }),
          callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/event', view: 'status', limit: 200 } }),
        ])
        if (!agentsOutcome.ok) return agentsOutcome
        const envelope = asRecord(agentsOutcome.value)
        if (envelope.ok === false) return { ok: false, error: `${envelope.code}: ${envelope.message ?? ''}` }
        const eventsEnvelope = eventsOutcome.ok ? asRecord(eventsOutcome.value) : {}
        const events = asRecord(eventsEnvelope).ok === false
          ? []
          : asArray(asRecord(asRecord(eventsEnvelope).data).items).map(matter => asRecord(asRecord(matter).status))
        return { ok: true, value: { ...asRecord(envelope.data), events } }
      }

      /**
       * After a decision made here, withdraw the conversation's own card for
       * the same request so it cannot show a stale "waiting" state. The card
       * belongs to the host's approval UI; this is best effort by session+call.
       */
      function dismissLocalCard(sessionId, approval) {
        try {
          const source = serviceOf(ctx, 'uiSession')?.sessionStatus
          const snapshot = source?.getSnapshot?.()
          const status = snapshot instanceof Map ? snapshot.get(sessionId) : asRecord(snapshot)[sessionId]
          const interaction = asRecord(status).pendingInteraction
          if (interaction === undefined || interaction === null) return
          // Act only on POSITIVE identity: a blocking question can have no call
          // id, and guessing would abort a different request the human never decided.
          const callId = asText(approval.callId)
          if (callId === undefined) return
          if (asText(interaction.callId) !== callId) return
          if (interaction.answerable === false) return
          if (interaction.kind === 'approval' && typeof interaction.abort === 'function') {
            interaction.abort(new Error('answered in the ProgramMatter panel'))
          } else if ((interaction.kind === 'question' || interaction.kind === 'plan-review') && typeof interaction.delegate === 'function') {
            interaction.delegate()
          }
        } catch { /* the conversation card is not ours to guarantee */ }
      }

      const buttonStyle = {
        ...selectStyle(), cursor: 'pointer', padding: '1px 8px', fontSize: 12,
      }
      // Icon-only toolbar buttons: no chrome until hover/focus (ghost style).
      const iconButtonStyle = {
        ...buttonStyle,
        background: 'transparent',
        border: '1px solid transparent',
        padding: '3px 5px',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        color: 'var(--dsw-alias-label-secondary)',
      }
      const primaryButtonStyle = {
        ...buttonStyle,
        color: 'var(--dsw-alias-label-on-color, inherit)',
        background: 'var(--dsw-alias-brand-primary)',
        border: '1px solid var(--dsw-alias-brand-primary)',
      }
      const dangerButtonStyle = {
        ...buttonStyle,
        color: 'var(--dsw-alias-state-error-primary)',
        border: '1px solid var(--dsw-alias-state-error-primary)',
      }
      const inputStyle = {
        ...selectStyle(), flex: 1, minWidth: 120, padding: '2px 6px', fontSize: 12,
      }
      const captionStyle = { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' }
      const cardStyle = {
        display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 10px',
        background: 'var(--dsw-alias-bg-secondary, transparent)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 'var(--dsw-radius-md)', minWidth: 110,
      }
      const numberStyle = { fontSize: 17, fontWeight: 600, lineHeight: '22px' }
      const laneCardStyle = {
        display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px',
        background: 'var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-secondary, transparent))',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 'var(--dsw-radius-md)',
      }

      function statCard(label, value) {
        return h('div', { key: label, style: cardStyle }, [
          h('span', { key: 'n', style: numberStyle }, String(value ?? '—')),
          h('span', { key: 'c', style: captionStyle }, translate(`panel.${label}`)),
        ])
      }

      // ── overview ─────────────────────────────────────────────────────────
      function OverviewTab() {
        const monitor = useLoader(loadMonitor, 5000)
        const data = asRecord(monitor.value)
        const health = asRecord(data.health)
        const metrics = asRecord(data.metrics)
        const objects = asRecord(metrics.objects)
        const executions = asRecord(metrics.executions)
        const approvals = asRecord(metrics.approvals)
        const alerts = asArray(data.alerts)
        const events = asArray(data.events).slice(-8).reverse()
        const ready = health.ready === true
        return h('div', { key: 'overview', style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
          h('div', { key: 'cards', style: { display: 'flex', gap: 8, flexWrap: 'wrap' } }, [
            statCard('objects', objects.objects),
            statCard('kinds', objects.kinds),
            statCard('executions', executions.count),
            statCard('kept', executions.lastSeq),
            statCard('pending', approvals.pending ?? 0),
            statCard('binding', asText(asRecord(data.metrics).binding?.mode) ?? asText(metrics.binding)),
          ]),
          monitor.failed ? h('p', { key: 'off', role: 'status', style: { color: 'var(--dsw-alias-state-warn-primary)', margin: 0 } }, translate('panel.noMonitor')) : null,
          h('div', { key: 'health', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
            h('span', {
              key: 'dot',
              style: { width: 8, height: 8, borderRadius: 999, background: ready ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-warn-primary)' },
            }),
            h('span', { key: 'label' }, `${translate('panel.health')}: ${ready ? translate('panel.ready') : translate('panel.notReady')}`),
            ...asArray(health.reasons).map((reason, index) => h('span', { key: `r${index}`, style: captionStyle }, `· ${String(reason)}`)),
          ]),
          h('div', { key: 'alerts', style: { display: 'flex', flexDirection: 'column', gap: 2 } }, [
            h('div', { key: 'title', style: captionStyle }, `${translate('panel.alerts')} · ${alerts.length}`),
            alerts.length === 0
              ? h('div', { key: 'none', style: captionStyle }, translate('panel.noAlerts'))
              : h('div', { key: 'rows', role: 'list' }, alerts.map((alert, index) => h('div', {
                key: `${asText(alert.code) ?? 'alert'}-${index}`,
                role: 'listitem',
                style: { display: 'flex', gap: 8, fontSize: 12, color: alert.severity === 'info' ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-state-warn-primary)' },
              }, [
                h('span', { key: 'code', style: { fontFamily: 'var(--dsw-alias-font-family-mono, monospace)' } }, asText(alert.code) ?? ''),
                h('span', { key: 'msg' }, asText(alert.message) ?? ''),
              ]))),
          ]),
          h('div', { key: 'events', style: { display: 'flex', flexDirection: 'column', gap: 2 } }, [
            h('div', { key: 'title', style: captionStyle }, translate('panel.events')),
            events.length === 0
              ? h('div', { key: 'none', style: captionStyle }, translate('panel.noEvents'))
              : h('div', { key: 'rows', role: 'list' }, events.map(event => h('div', {
                key: String(event.seq),
                role: 'listitem',
                style: { display: 'grid', gridTemplateColumns: '48px 130px 1fr', gap: 8, fontSize: 11, fontFamily: 'var(--dsw-alias-font-family-mono, monospace)' },
              }, [
                h('span', { key: 'seq' }, String(event.seq ?? '')),
                h('span', { key: 'type' }, asText(event.type) ?? ''),
                h('span', { key: 'uri' }, asText(event.uri) ?? ''),
              ]))),
          ]),
        ].filter(Boolean))
      }

      // ── executions ───────────────────────────────────────────────────────
      function ExecutionsTab() {
        const ledger = useLoader(loadExecutions, 3000)
        const [selected, setSelected] = ReactRef.useState(null)
        const entries = asArray(asRecord(ledger.value).items)
        const rows = entries.map(entry => h('div', {
          key: entry.id,
          role: 'button',
          tabIndex: 0,
          'aria-label': `${entry.source ?? ''}/${entry.verb ?? ''} ${entry.id ?? ''}`.trim(),
          onClick: () => setSelected(entry),
          onKeyDown: event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelected(entry) }
          },
          style: {
            display: 'grid',
            gridTemplateColumns: '74px 62px 1fr 46px 56px',
            gap: 8, alignItems: 'center', padding: '2px 4px', cursor: 'pointer',
            fontFamily: 'var(--dsw-alias-font-family-mono, monospace)', fontSize: 11,
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
            color: entry.ok === false ? 'var(--dsw-alias-state-warn-primary)' : 'inherit',
          },
        }, [
          h('span', { key: 'id' }, entry.id ?? ''),
          h('span', { key: 'at' }, typeof entry.at === 'string' ? entry.at.slice(11, 19) : ''),
          h('span', { key: 'v' }, `${entry.source ?? ''}/${entry.verb ?? ''} ${entry.uri ?? entry.action ?? ''}`.trim()),
          h('span', { key: 'ok' }, entry.ok === false ? 'ERR' : 'OK'),
          h('span', { key: 'd' }, entry.durationMs === undefined ? '' : `${entry.durationMs}ms`),
        ]))
        return h('div', { key: 'executions', style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
          ledger.failed ? h('p', { key: 'off', style: { color: 'var(--dsw-alias-state-warn-primary)', margin: 0 } }, translate('panel.noLedger')) : null,
          h('div', { key: 'feed', style: { display: 'flex', flexDirection: 'column', gap: 2 } }, [
            h('div', { key: 'head', style: { ...captionStyle, display: 'grid', gridTemplateColumns: '74px 62px 1fr 46px 56px', gap: 8 } }, ['id', 'time', 'source/verb', 'ok', 'ms'].map((label, index) => h('span', { key: index }, label))),
            entries.length === 0
              ? h('p', { key: 'empty', style: captionStyle }, translate('panel.empty'))
              : h('div', { key: 'rows', role: 'list' }, rows),
          ]),
          selected === null ? null : h('div', { key: 'detailWrap', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
            h('button', {
              key: 'close', type: 'button', style: { ...buttonStyle, alignSelf: 'flex-start' },
              onClick: () => setSelected(null),
            }, translate('panel.detailClose')),
            h('pre', {
              key: 'detail',
            style: {
              margin: 0, maxHeight: 180, overflow: 'auto', fontSize: 11, lineHeight: '16px',
              fontFamily: 'var(--dsw-alias-font-family-mono, monospace)',
              background: 'var(--dsw-alias-bg-secondary, transparent)', borderRadius: 'var(--dsw-radius-md)', padding: '4px 6px',
            },
            }, JSON.stringify(selected, null, 2)),
          ]),
        ].filter(Boolean))
      }

      // ── console ──────────────────────────────────────────────────────────
      function ConsoleTab() {
        const [script, setScript] = ReactRef.useState('')
        const [log, setLog] = ReactRef.useState([])
        const [busy, setBusy] = ReactRef.useState(false)
        const run = async () => {
          const text = script.trim()
          if (text === '' || busy) return
          setBusy(true)
          setScript('')
          setLog(current => [...current, `pm> ${text}`].slice(-160))
          try {
            const outcome = await callHost(ctx, 'console/execute', { script: text })
            if (!outcome.ok) { setLog(current => [...current, `ERR ${outcome.error}`].slice(-160)); return }
            const value = asRecord(outcome.value)
            const lines = typeof value.text === 'string' && value.text.length > 0 ? value.text.split('\n') : ['(no output)']
            setLog(current => [...current, ...lines].slice(-160))
          } catch (error) {
            setLog(current => [...current, `ERR ${String(error && error.message ? error.message : error)}`].slice(-160))
          } finally { setBusy(false) }
        }
        return h('div', { key: 'console', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
          h('div', { key: 'row', style: { display: 'flex', gap: 6 } }, [
            h('input', {
              key: 'in', type: 'text', value: script, placeholder: translate('console.placeholder'),
              spellCheck: false,
              onChange: event => setScript(event.target.value),
              onKeyDown: event => {
                if (event.nativeEvent?.isComposing === true || event.keyCode === 229) return
                if (event.key === 'Enter') { event.preventDefault(); run() }
              },
              style: { ...inputStyle, fontFamily: 'var(--dsw-alias-font-family-mono, monospace)' },
            }),
            h('button', { key: 'run', type: 'button', style: withDisabled(buttonStyle, busy || script.trim() === ''), disabled: busy || script.trim() === '', onClick: run }, translate('console.run')),
            h('button', { key: 'clear', type: 'button', style: buttonStyle, onClick: () => setLog([]) }, translate('console.clear')),
          ]),
          h('pre', {
            key: 'log',
            style: {
              margin: 0, minHeight: 160, maxHeight: 360, overflow: 'auto',
              fontFamily: 'var(--dsw-alias-font-family-mono, monospace)',
              fontSize: 11, lineHeight: '17px', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
              color: 'var(--dsw-alias-label-secondary)',
              background: 'var(--dsw-alias-bg-secondary, transparent)',
              borderRadius: 'var(--dsw-radius-md)', padding: '4px 6px',
            },
          }, log.length === 0 ? translate('console.hint') : log.join('\n')),
        ])
      }

      // ── tools: multi-agent run lanes ─────────────────────────────────────
      function ToolsTab() {
        const lanes = useLoader(loadLanes, LANE_POLL_MS)
        const [busy, setBusy] = ReactRef.useState('')
        const [feedback, setFeedback] = ReactRef.useState(null)
        const [drafts, setDrafts] = ReactRef.useState({})
        const [picks, setPicks] = ReactRef.useState({})
        const [confirming, setConfirming] = ReactRef.useState('')
        const [resolved, setResolved] = ReactRef.useState({})
        const [mention, setMention] = ReactRef.useState(null)
        const mentionSeq = ReactRef.useRef(0)
        // The conversation timeline (waterfall) opened from one lane card:
        // `target` names the session, `events` is its filtered Host-event ring.
        // Which lane card has its inline waterfall expanded (dock toggles it).
        const [timeline, setTimeline] = ReactRef.useState(null)
        // Focused lane card + the shared floating dock it drives. The dock is
        // the only chat surface: cards no longer carry inputs or action buttons.
        const [focused, setFocused] = ReactRef.useState(null)
        const [dock, setDock] = ReactRef.useState(null)
        const [dockMode, setDockMode] = ReactRef.useState('queue')
        const [catalog, setCatalog] = ReactRef.useState({ models: [], requested: false })
        const [dockMenuOpen, setDockMenuOpen] = ReactRef.useState(false)
        const [sendPhase, setSendPhase] = ReactRef.useState('idle')
        const [switchPending, setSwitchPending] = ReactRef.useState('')
        const [commandNames, setCommandNames] = ReactRef.useState([])
        const [skillNames, setSkillNames] = ReactRef.useState([])
        const composerLayerRef = ReactRef.useRef(null)
        let sendTimer
        const dockInputRef = ReactRef.useRef(null)
        let dockTimer
        // One toolbar row: a primary-actions popover on the left and a filter
        // bar toggle on the right. The bar itself renders under the row.
        const [menuOpen, setMenuOpen] = ReactRef.useState(false)
        const [filtersOpen, setFiltersOpen] = ReactRef.useState(false)
        const [filters, setFilters] = ReactRef.useState({ lanes: [...LANES], subagents: true, query: '', activeOnly: false })
        const cardNodes = ReactRef.useRef(new Map())
        const cardRects = ReactRef.useRef(new Map())
        const workspace = serviceOf(ctx, 'uiWorkspace')
        useFlip(cardNodes, cardRects)
        // An optimistically hidden request is forgotten once the bus stops
        // reporting it, so the map cannot grow for the life of the panel.
        ReactRef.useEffect(() => {
          const live = new Set()
          for (const agent of asArray(asRecord(lanes.value).items)) {
            for (const approval of asArray(asRecord(asRecord(agent).status).pending)) {
              const id = asText(asRecord(approval).id)
              if (id !== undefined) live.add(id)
            }
          }
          setResolved(current => {
            const stale = Object.keys(current).filter(id => live.has(id) === false)
            if (stale.length === 0) return current
            const next = { ...current }
            for (const id of stale) delete next[id]
            return next
          })
        }, [lanes.value])

        const report = (key, text, error) => {
          setFeedback({ key, text, error: error === true })
          // A decision's request disappears on the next poll, so clear the note
          // on a timer instead of relying on the block that displayed it.
          try {
            clearTimeout(reportTimer)
            reportTimer = setTimeout(() => { setFeedback(current => (current !== null && current.key === key ? null : current)) }, error === true ? 8000 : 5000)
            reportTimer.unref?.()
          } catch { /* a timer is best effort */ }
        }
        let reportTimer
        const noteFor = (key) => (feedback !== null && feedback.key === key
          ? h('div', {
            key: 'note',
            role: 'status',
            'aria-live': 'polite',
            style: { ...captionStyle, color: feedback.error ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-success-primary)' },
          }, feedback.text)
          : null)
        const invoke = async (key, uri, action, args, okText) => {
          if (busy !== '') return false
          setBusy(key)
          let outcome
          try {
            outcome = await callHost(ctx, 'pm/verb', { verb: 'invoke', args: { uri, action, args } })
          } finally {
            setBusy('')
          }
          if (!outcome.ok) { report(key, outcome.error, true); return false }
          const envelope = asRecord(outcome.value)
          if (envelope.ok === false) { report(key, `${envelope.code}: ${envelope.message ?? ''}`, true); return false }
          report(key, okText)
          lanes.reload()
          return true
        }
        const cancel = (agent) => {
          setConfirming('')
          return invoke(asText(agent.id) ?? '', `pm://dsh/agent/${encodeURIComponent(asText(agent.id) ?? '')}`, 'cancel',
            { reason: 'stopped from the ProgramMatter lane' }, translate('tools.cancelled'))
        }
        const decide = async (sessionId, approval, action, args, okText) => {
          const id = asText(approval.id) ?? ''
          const ok = await invoke(id, `pm://dsh/approval/${encodeURIComponent(id)}`, action, args, okText)
          if (ok) {
            // The request leaves the lane on the next poll; keep the outcome
            // visible on the owning card too (tools.decidedHere).
            setResolved(current => ({ ...current, [id]: true }))
            report(sessionId, `${okText} · ${translate('tools.decidedHere')}`, false)
            dismissLocalCard(sessionId, approval)
            setPicks(current => {
              const next = { ...current }
              for (const key of Object.keys(next)) if (key.startsWith(`${id}:`)) delete next[key]
              return next
            })
          }
        }
        const open = (sessionId) => {
          try {
            if (workspace && typeof workspace.openSession === 'function') { workspace.openSession(sessionId); return }
          } catch (error) {
            report(sessionId, String(error && error.message ? error.message : error), true)
            return
          }
          report(sessionId, translate('tools.noWorkspace'), true)
        }
        const startSession = () => {
          if (busy !== '') return
          if (!workspace || typeof workspace.startSession !== 'function') { report('new-session', translate('tools.noWorkspace'), true); return }
          try {
            setBusy('new-session')
            workspace.startSession()
            report('new-session', translate('tools.sessionStarted'), false)
          } catch (error) {
            report('new-session', String(error && error.message ? error.message : error), true)
          } finally {
            setBusy('')
          }
        }
        /**
         * Ask the host's own discovery seams for file and session candidates.
         * Both namespaces are optional; a missing service simply yields no rows.
         */
        const loadMentions = async (sessionId, query, kind = 'reference') => {
          const seq = mentionSeq.current + 1
          mentionSeq.current = seq
          const signal = typeof AbortController === 'function' ? new AbortController().signal : undefined
          const fileCall = kind === 'reference' ? remoteMethod(ctx, 'fileReferences', 'list') : undefined
          const sessionCall = kind === 'reference' ? remoteMethod(ctx, 'sessionReferenceResolver', 'candidates') : undefined
          const skillCall = kind === 'slash' ? remoteMethod(ctx, 'skills', 'list') : undefined
          const commandView = kind === 'slash' ? await sessionCommands(ctx, sessionId) : { ok: false, descriptors: [] }
          const commandDescriptors = asArray(commandView.descriptors)
          if (kind === 'slash') {
            setCommandNames(commandDescriptors.map(descriptor => asText(descriptor.name)).filter(name => name !== undefined))
          }
          // Nothing mounted at all is different from "no match": say which one.
          const unavailable = kind === 'slash'
            ? skillCall === undefined && commandView.ok !== true
            : fileCall === undefined && sessionCall === undefined
          const askCommands = () => Promise.resolve(commandDescriptors)
          const ask = (call, ...args) => {
            if (call === undefined) return Promise.resolve([])
            try {
              return Promise.resolve(call(...args))
                .then(result => (result && result.ok === true ? result.value : []))
                .catch(() => [])
            } catch { return Promise.resolve([]) }
          }
          const askSkills = async () => {
            if (skillCall === undefined) return []
            try {
              const result = await skillCall({ sessionId }, signal)
              return result && result.ok === true ? asArray(asRecord(result.value).skills) : []
            } catch { return [] }
          }
          const [files, sessions, skills, commands] = await Promise.all([
            kind === 'reference' ? ask(fileCall, sessionId, query, signal) : Promise.resolve([]),
            kind === 'reference' ? ask(sessionCall, sessionId, query, signal) : Promise.resolve([]),
            kind === 'slash' ? askSkills() : Promise.resolve([]),
            kind === 'slash' ? askCommands() : Promise.resolve([]),
          ])
          if (mentionSeq.current !== seq) return
          // Archived sessions are hidden from the lanes, so they must not be
          // offerable as mention targets either: the reference resolver lists
          // every persisted session, including archived ones.
          const archived = archivedSessionIdsOf(ctx)
          for (const agent of asArray(asRecord(lanes.value).items)) {
            if (archivedOf(agent)) archived.add(String(asRecord(agent).id ?? ''))
          }
          const offered = asArray(sessions).filter(candidate => archived.has(String(asRecord(candidate).sessionId)) === false)
          const items = kind === 'slash'
            ? [
              ...asArray(commands).map(command => {
                const name = asText(asRecord(command).name)
                return {
                  kind: 'command',
                  label: name === undefined ? '' : `/${name}`,
                  description: asText(asRecord(command).description),
                  mention: name === undefined ? undefined : `/${name}`,
                }
              }),
              ...asArray(skills).slice(0, 8).map(skill => {
                const name = asText(asRecord(skill).name)
                return {
                  kind: 'skill',
                  label: name === undefined ? '' : `/${name}`,
                  description: asText(asRecord(skill).description),
                  mention: name === undefined ? undefined : `/${name}`,
                }
              }),
            ]
            : [
              ...asArray(files).slice(0, 6).map(candidate => ({
                kind: 'file',
                label: (asText(asRecord(candidate).path) ?? '').split('/').pop() || asText(asRecord(candidate).path),
                description: asText(asRecord(candidate).path),
                mention: fileMention(candidate),
              })),
              ...offered.slice(0, 4).map(candidate => ({
                kind: 'session',
                label: asText(asRecord(candidate).displayTitle) ?? asText(asRecord(candidate).label) ?? asText(asRecord(candidate).sessionId),
                description: asText(asRecord(candidate).cwd),
                mention: asText(asRecord(candidate).mention),
              })),
            ]
          const filtered = items.filter(item => item.mention !== undefined)
          const needle = query.toLowerCase()
          const visibleItems = kind === 'slash' && needle !== ''
            ? filtered.filter(item => item.label.toLowerCase().includes(needle))
            : filtered
          setMention(current => (current === null || current.sessionId !== sessionId
            ? current
            : {
              ...current, kind, unavailable,
              items: visibleItems,
              hidden: kind === 'skill' ? 0 : asArray(sessions).length - offered.length,
              loading: false,
              index: 0,
            }))
        }

        /** Learn the session's skill names so `/name` tokens can render as chips. */
        const loadSkillNames = async (sessionId) => {
          if (Date.now() - skillNameCache.at < 60_000) { setSkillNames(skillNameCache.names); return }
          const call = remoteMethod(ctx, 'skills', 'list')
          if (call === undefined) return
          try {
            const result = await call({ sessionId }, undefined)
            const skills = result && result.ok === true ? asArray(asRecord(result.value).skills) : []
            const names = skills.map(skill => asText(asRecord(skill).name)).filter(name => name !== undefined)
            skillNameCache.at = Date.now()
            skillNameCache.names = names
            setSkillNames(names)
          } catch { /* skills are optional: chips simply stay plain text */ }
        }

        /** Load the Host model catalog once (read verb, no ledger writes). */
        const loadCatalog = async () => {
          if (catalog.requested === true) return
          setCatalog(current => ({ ...current, requested: true }))
          let models = []
          try {
            const outcome = await callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/model', view: 'status', limit: 200 } })
            const envelope = asRecord(outcome.ok ? outcome.value : {})
            if (asRecord(envelope).ok !== false) {
              models = asArray(asRecord(asRecord(envelope).data).items).map(matter => asRecord(asRecord(matter).status))
            }
          } catch { models = [] }
          setCatalog({ models, requested: true })
        }

        const focusAgent = (agent) => {
          const id = asText(agent.id) ?? ''
          if (id === '') return
          if (focused === id) { blurDock(); return }
          setFocused(id)
          setDockMenuOpen(false)
          setSendPhase('idle')
          setSwitchPending('')
          setDock({ sessionId: id, closing: false })
          setTimeline(null)
          setDockMode(laneOf(agent) === 'RUN' ? 'steer' : 'queue')
          loadCatalog()
          loadSkillNames(id)
        }

        /** Slide the shared dock down and forget the focus. */
        const blurDock = () => {
          setFocused(null)
          setDockMenuOpen(false)
          if (dock === null) return
          setDock(current => current === null ? null : { ...current, closing: true })
          try {
            clearTimeout(dockTimer)
            dockTimer = setTimeout(() => setDock(null), 240)
            dockTimer.unref?.()
          } catch { /* timers are best effort */ }
        }

        /** Send the dock draft; the button itself reports disabled/sending/ok/error. */
        const sendDock = async (agent) => {
          const id = asText(agent.id) ?? ''
          if (id === '') return
          const text = String(drafts[id] ?? '').trim()
          if (text === '' || busy !== '' || sendPhase === 'sending') return
          setSendPhase('sending')
          const enc = encodeURIComponent(id)
          // A leading /token is a Host slash command, not a prompt: execute it
          // through the same remote the default composer uses.
          const commandMatch = /^\/([a-z0-9][a-z0-9-]*)(\s|$)/i.exec(text)
          if (commandMatch !== null && commandNames.includes(String(commandMatch[1]).toLowerCase()) === true) {
            // Execute through the PM session action: the Host command registry
            // needs the live Agent, not this root-scoped panel.
            let outcome
            try {
              const result = await callHost(ctx, 'pm/verb', {
                verb: 'invoke',
                args: { uri: `pm://dsh/session/${enc}`, action: 'execute_command', args: { line: text } },
              })
              const envelope = asRecord(result.ok ? result.value : {})
              if (result.ok !== true || asRecord(envelope).ok === false) {
                const code = asText(asRecord(envelope).code)
                outcome = code === 'NOT_FOUND' ? undefined : { ok: false, error: `${code ?? 'error'}: ${asText(asRecord(envelope).message) ?? ''}` }
              } else {
                const value = asRecord(asRecord(envelope).data)
                const settled = asRecord(value.result)
                outcome = asText(settled.kind) === 'success'
                  ? { ok: true }
                  : { ok: false, error: asText(settled.text) ?? 'command failed' }
              }
            } catch (error) { outcome = { ok: false, error: String(error?.message ?? error) } }
            if (outcome !== undefined) {
              if (outcome.ok === true) {
                setDrafts(current => ({ ...current, [id]: '' }))
                setSendPhase('ok')
                try {
                  clearTimeout(sendTimer)
                  sendTimer = setTimeout(() => { setSendPhase('idle'); blurDock() }, 1000)
                  sendTimer.unref?.()
                } catch { /* timers are best effort */ }
              } else {
                setSendPhase('error')
                try {
                  clearTimeout(sendTimer)
                  sendTimer = setTimeout(() => setSendPhase('idle'), 1000)
                  sendTimer.unref?.()
                } catch { /* timers are best effort */ }
              }
              return
            }
            // Unknown command (or no command service): fall through to a prompt.
          }
          const ok = dockMode === 'inject'
            ? await invoke(id, `pm://dsh/agent/${enc}`, 'inject', { message: text }, translate('tools.injected'))
            : await invoke(id, `pm://dsh/session/${enc}`, 'prompt', { text, mode: dockMode === 'steer' ? 'steer' : 'queue' },
              dockMode === 'steer' ? translate('tools.steered') : translate('tools.sent'))
          if (ok) {
            setDrafts(current => ({ ...current, [id]: '' }))
            setSendPhase('ok')
            // Show the success state for one second, then dismiss the dock and
            // drop the card focus.
            try {
              clearTimeout(sendTimer)
              sendTimer = setTimeout(() => { setSendPhase('idle'); blurDock() }, 1000)
              sendTimer.unref?.()
            } catch { /* timers are best effort */ }
            return
          }
          setSendPhase('error')
          try {
            clearTimeout(sendTimer)
            sendTimer = setTimeout(() => setSendPhase('idle'), 1000)
            sendTimer.unref?.()
          } catch { /* timers are best effort */ }
        }

        /** Switch the focused session's routed model and/or its thinking depth. */
        const changeModel = async (agent, key, effort) => {
          const id = asText(agent.id) ?? ''
          const [provider, model] = String(key ?? '').split('::')
          if (id === '' || provider === undefined || model === undefined) return
          const args = { provider, model }
          if (typeof effort === 'string' && effort !== '') args.reasoningEffort = effort
          setSwitchPending(effort === undefined ? 'model' : 'effort')
          try {
            await invoke(id, `pm://dsh/session/${encodeURIComponent(id)}`, 'select_model', args,
              effort === undefined ? translate('tools.modelChanged') : translate('tools.effortChanged'))
          } finally {
            setSwitchPending('')
          }
        }

        const toggleTimeline = (agent) => {
          const id = asText(agent.id) ?? ''
          if (id === '') return
          setTimeline(current => (current !== null && current.sessionId === id
            ? null
            : { sessionId: id, title: asText(asRecord(asRecord(agent).status).title) ?? id }))
        }

        const onDraftChange = (sessionId, event) => {
          const value = event.target.value
          setDrafts(current => ({ ...current, [sessionId]: value }))
          const caret = typeof event.target.selectionStart === 'number' ? event.target.selectionStart : value.length
          const token = mentionToken(value, caret)
          if (token === null) {
            setMention(current => (current !== null && current.sessionId === sessionId ? null : current))
            return
          }
          setMention(current => ({
            sessionId, start: token.start, query: token.query, kind: token.kind, index: 0, loading: true,
            items: current !== null && current.sessionId === sessionId && current.query === token.query ? current.items : [],
            hidden: current !== null && current.sessionId === sessionId && current.query === token.query ? current.hidden : 0,
          }))
          loadMentions(sessionId, token.query, token.kind)
        }

        const pickMention = (item) => {
          if (mention === null || item.mention === undefined) return
          const sessionId = mention.sessionId
          const text = typeof drafts[sessionId] === 'string' ? drafts[sessionId] : ''
          const end = mention.start + mention.query.length + 1
          const next = `${text.slice(0, mention.start)}${item.mention} ${text.slice(end)}`
          setDrafts(current => ({ ...current, [sessionId]: next }))
          setMention(null)
          const input = dockInputRef.current
          if (input && typeof input.focus === 'function') input.focus()
        }

        const pickOf = (approvalId, questionId) => asRecord(picks[`${approvalId}:${questionId}`])
        const setPick = (approvalId, questionId, patch) => setPicks(current => ({
          ...current,
          [`${approvalId}:${questionId}`]: { ...asRecord(current[`${approvalId}:${questionId}`]), ...patch },
        }))
        const toggle = (approvalId, question, label) => {
          const current = asArray(pickOf(approvalId, question.id).selected)
          const selected = question.multiSelect === true
            ? (current.includes(label) ? current.filter(item => item !== label) : [...current, label])
            : [label]
          setPick(approvalId, question.id, { selected })
        }

        function renderQuestion(sessionId, approval, question) {
          const approvalId = asText(approval.id) ?? ''
          const options = asArray(question.options)
          const pick = pickOf(approvalId, question.id)
          const selected = asArray(pick.selected)
          const immediate = options.length > 0 && question.multiSelect !== true
            && asArray(approval.questions).length === 1
          const intent = asRecord(question.intent)
          const detail = asText(question.detail)
          const working = busy === approvalId
          return h('div', { key: `${approvalId}:${question.id}`, 'data-pm-question': String(question.id), style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
            h('div', { key: 'q', style: { fontSize: 12 } }, [
              asText(question.header) === undefined ? null : h('strong', { key: 'h' }, `${question.header} — `),
              h('span', { key: 't' }, asText(question.question) ?? ''),
            ]),
            detail === undefined ? null : h('div', {
              key: 'd', title: detail,
              style: {
                ...captionStyle, whiteSpace: 'pre-wrap', maxHeight: 160, overflow: 'auto',
                border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)', padding: '2px 6px',
              },
            }, detail.length > 4000 ? `${detail.slice(0, 4000)}…` : detail),
            h('div', { key: 'opts', style: { display: 'flex', flexWrap: 'wrap', gap: 6 } }, options.map(option => {
              const label = asText(option.label) ?? ''
              const chosen = selected.includes(label)
              const primary = intent.approve === label
              const description = asText(option.description)
              const disabled = busy !== ''
              return h('span', { key: label, style: { display: 'inline-flex', flexDirection: 'column', gap: 2, maxWidth: 260 } }, [
                h('button', {
                  key: 'b',
                  type: 'button',
                  title: immediate ? translate('tools.clickToAnswer') : description,
                  'aria-pressed': immediate ? undefined : chosen,
                  disabled,
                  onClick: () => {
                    if (immediate) {
                      return decide(sessionId, approval, 'answer', { answers: [answerItem(question, [label])] }, translate('tools.answered'))
                    }
                    toggle(approvalId, question, label)
                    return undefined
                  },
                  style: withDisabled(chosen || (immediate && primary) ? primaryButtonStyle : buttonStyle, disabled),
                }, label),
                description === undefined ? null : h('span', { key: 'd', style: { ...captionStyle, whiteSpace: 'pre-wrap' } }, description),
              ].filter(Boolean))
            })),
            immediate ? null : h('input', {
              key: 'custom', type: 'text', value: typeof pick.custom === 'string' ? pick.custom : '',
              placeholder: translate('tools.other'),
              'aria-label': translate('tools.other'),
              onChange: event => setPick(approvalId, question.id, { custom: event.target.value }),
              style: inputStyle,
            }),
            immediate ? h('div', { key: 'hint', style: captionStyle }, translate('tools.clickToAnswer')) : null,
            working ? h('div', { key: 'working', role: 'status', style: captionStyle }, translate('tools.working')) : null,
          ].filter(Boolean))
        }

        function renderApproval(sessionId, approval) {
          const id = asText(approval.id) ?? ''
          const questions = asArray(approval.questions)
          const note = noteFor(id)
          const working = busy === id
          const workingNote = working ? h('div', { key: 'working', role: 'status', style: captionStyle }, translate('tools.working')) : null
          if (approval.kind === 'tool') {
            const presented = localized(approval.displayReason)
            const reason = presented ?? asText(approval.reason)
            const disabled = busy !== ''
            return h('div', {
              key: id, 'data-pm-approval': id, 'aria-busy': working, className: 'pmv2-approval',
              style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 8px', border: '1px solid var(--dsw-alias-state-warn-primary)', borderRadius: 'var(--dsw-radius-md)' },
            }, [
              h('div', { key: 'tool', style: { fontSize: 12, fontWeight: 600 } }, translate('tools.approval.tool', { tool: asText(approval.toolName) ?? 'tool' })),
              reason === undefined ? null : h('div', { key: 'reason', style: { ...captionStyle, whiteSpace: 'pre-wrap' } }, reason),
              h('div', { key: 'actions', style: { display: 'flex', gap: 6 } }, [
                h('button', { key: 'approve', type: 'button', style: withDisabled(primaryButtonStyle, disabled), disabled, onClick: () => decide(sessionId, approval, 'approve', {}, translate('tools.approved')) }, translate('tools.approve')),
                h('button', { key: 'reject', type: 'button', style: withDisabled(dangerButtonStyle, disabled), disabled, onClick: () => decide(sessionId, approval, 'reject', {}, translate('tools.rejected')) }, translate('tools.reject')),
              ]),
              workingNote,
              note,
            ].filter(Boolean))
          }
          // One single-select question with options answers on click; anything
          // else is collected and submitted as one batch that names every
          // question (an untouched question is sent as an explicit skip).
          const immediate = questions.length === 1 && asArray(questions[0]?.options).length > 0
            && questions[0]?.multiSelect !== true
          const answered = questions.some(question => {
            const pick = pickOf(id, question.id)
            return asArray(pick.selected).length > 0 || String(pick.custom ?? '').trim() !== ''
          })
          const disabled = busy !== '' || !answered
          return h('div', {
            key: id, 'data-pm-approval': id, 'aria-busy': working, className: 'pmv2-approval',
            style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 8px', border: '1px solid var(--dsw-alias-state-warn-primary)', borderRadius: 'var(--dsw-radius-md)' },
          }, [
            h('div', { key: 'kind', style: captionStyle }, translate('tools.question')),
            ...questions.map(question => renderQuestion(sessionId, approval, asRecord(question))),
            immediate ? null : h('button', {
              key: 'submit', type: 'button', style: withDisabled(primaryButtonStyle, disabled), disabled,
              onClick: () => decide(sessionId, approval, 'answer', {
                answers: questions.map(question => {
                  const pick = pickOf(id, question.id)
                  return answerItem(question, asArray(pick.selected), pick.custom)
                }),
              }, translate('tools.answered')),
            }, translate('tools.submit')),
            immediate || answered ? null : h('div', { key: 'pickFirst', style: captionStyle }, translate('tools.pickFirst')),
            workingNote,
            note,
          ].filter(Boolean))
        }

        function registerCard(id, node) {
          const nodes = cardNodes.current
          if (node) nodes.set(id, node)
          else nodes.delete(id)
        }

    function renderMentionMenu(state) {
      const rows = state.loading && state.items.length === 0
        ? [h('span', { key: 'loading', style: captionStyle }, translate('tools.mentionSearching'))]
        : state.items.length === 0
          ? [(state.unavailable === true
            ? h('span', { key: 'unavailable', 'data-pm-mention-unavailable': '1', style: captionStyle }, translate('tools.mentionUnavailable'))
            : h('span', { key: 'empty', style: captionStyle }, translate('tools.mentionEmpty')))]
          : state.items.map((item, index) => h('button', {
            key: `${item.kind}-${item.mention}`,
            type: 'button',
            role: 'option',
            'aria-selected': index === state.index,
            'data-pm-mention': item.mention,
            onMouseDown: event => event.preventDefault(),
            onClick: () => pickMention(item),
            style: {
              ...buttonStyle,
              display: 'flex', justifyContent: 'space-between', gap: 8, textAlign: 'left',
              background: index === state.index ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
              border: '1px solid transparent', borderRadius: 'var(--dsw-radius-md)',
            },
          }, [
            h('span', { key: 'label', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.label ?? ''),
            h('span', { key: 'kind', style: { ...captionStyle, flex: 'none' } },
              item.kind === 'file'
                ? translate('tools.mentionFiles')
                : item.kind === 'command' ? translate('tools.mentionCommand')
                  : item.kind === 'skill' ? translate('tools.mentionSkill') : translate('tools.mentionSessions')),
          ]))
      const hidden = Number(state.hidden) > 0
        ? [h('span', {
          key: 'hidden',
          'data-pm-mention-hidden': String(state.hidden),
          style: { ...captionStyle, opacity: 0.75, padding: '2px 4px' },
        }, translate('tools.mentionHiddenArchived', { count: Number(state.hidden) }))]
        : []
      return h('div', {
        key: 'mentions',
        role: 'listbox',
        'data-pm-mention-menu': state.sessionId,
        'data-pm-mention-kind': state.kind,
        style: {
          // Overlay directly above the chat bar: the same width, a 5px gap and a
          // bounded height so it can never outgrow the viewport.
          position: 'absolute', left: 0, right: 0, bottom: 'calc(100% + 5px)', zIndex: 45,
          display: 'flex', flexDirection: 'column', gap: 1,
          maxHeight: 'min(320px, 45vh)', overflow: 'auto',
          border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
          background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
          boxShadow: '0 8px 22px rgba(0, 0, 0, 0.22)', padding: 2,
        },
      }, [...rows, ...hidden])
    }


        /**
         * The card's live activity strip: what this conversation is doing right
         * now, from the bridged event ring the lane poll already carries. A
         * running waterfall shows its current step and elapsed time; otherwise
         * the latest settled event is named. The ticks are the last events,
         * taller for slower calls — a one-line waterfall on the card itself.
         */
        function renderActivity(rows) {
          const running = rows.find(row => row.running === true)
          const last = rows.length === 0 ? undefined : rows[rows.length - 1]
          if (running === undefined && last === undefined) return null
          const ticks = rows.slice(-8)
          const elapsed = running === undefined ? 0 : Math.max(0, Date.now() - Number(running.startedAt ?? Date.now()))
          return h('div', {
            key: 'activity',
            'data-pm-card-activity': running === undefined ? 'recent' : 'running',
            title: JSON.stringify(rows.slice(-8).map(row => row.name)),
            style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 },
          }, [
            h('span', {
              key: 'dot',
              className: running === undefined ? undefined : 'pmv2-waterfall-live',
              style: {
                width: 5, height: 5, borderRadius: 999, flex: 'none',
                background: running === undefined ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-brand-primary)',
              },
            }),
            h('span', {
              key: 'text',
              style: { ...captionStyle, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            }, running === undefined
              ? translate('tools.cardActivityLast', { name: eventLabel(last.name) })
              : translate('tools.cardActivityRunning', { name: eventLabel(running.name), seconds: (elapsed / 1000).toFixed(1) })),
            h('span', {
              key: 'ticks',
              style: { display: 'inline-flex', gap: 1, flex: 'none', alignItems: 'flex-end', height: 9 },
            }, ticks.map((row, index) => h('span', {
              key: `t-${index}`,
              'data-pm-card-tick': row.running === true ? 'running' : row.ok === false ? 'failed' : 'ok',
              style: {
                width: 2,
                height: row.durationMs === undefined ? 5 : Math.min(9, 3 + Math.round(Math.log2(1 + Number(row.durationMs)) * 1.2)),
                borderRadius: 1,
                background: row.running === true
                  ? 'var(--dsw-alias-brand-primary)'
                  : row.ok === false ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-secondary)',
                opacity: row.running === true ? 0.95 : 0.55,
              },
            })))
          ])
        }

        /** The expanded inline waterfall: compact rows inside the card itself. */
        function renderWaterfall(rows) {
          const firstAt = rows.length === 0 ? 0 : Number(rows[0].at) || 0
          const maxDuration = rows.reduce((max, row) => Math.max(max, Number(row.durationMs ?? 0)), 1)
          const running = rows.filter(row => row.running === true).length
          const head = h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
            h('span', { key: 'count', 'data-pm-waterfall-count': String(rows.length), style: { ...captionStyle, fontSize: 10, flex: 1 } },
              translate('tools.timelineCount', { count: rows.length })),
            running > 0
              ? h('span', { key: 'running', className: 'pmv2-waterfall-live', style: { ...captionStyle, fontSize: 10, color: 'var(--dsw-alias-brand-primary)', flex: 'none' } },
                translate('tools.timelineRunning', { count: running }))
              : null,
            h('button', {
              key: 'close', type: 'button', 'data-pm-waterfall-close': '1',
              style: { ...buttonStyle, padding: '0 4px', fontSize: 11, flex: 'none' },
              onClick: event => {
                event?.stopPropagation?.()
                setTimeline(null)
              },
            }, translate('tools.timelineClose')),
          ].filter(Boolean))
          const body = rows.length === 0
            ? h('p', { key: 'empty', role: 'status', style: { ...captionStyle, fontSize: 10 } }, translate('tools.timelineEmpty'))
            : h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 210, overflow: 'auto' } }, rows.map((row, index) => h('div', {
              key: `${row.key}-${index}`,
              'data-pm-waterfall-event': String(row.name ?? ''),
              'data-pm-waterfall-phase': row.running === true ? 'running' : row.ok === false ? 'failed' : 'settled',
              'data-pm-waterfall-duration': row.durationMs === undefined ? '' : String(Math.round(Number(row.durationMs))),
              title: JSON.stringify(asRecord(row.facts)),
              style: { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 },
            }, [
              h('span', { key: 'offset', style: { ...captionStyle, fontSize: 10, width: 44, flex: 'none', textAlign: 'right' } },
                formatOffset(Number(row.at) - firstAt)),
              h('span', {
                key: 'name',
                className: row.running === true ? 'pmv2-waterfall-live' : undefined,
                style: { fontSize: 10, flex: 'none', width: 66, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              }, eventLabel(row.name)),
              h('span', { key: 'bar', style: { flex: 1, minWidth: 18, height: 5, borderRadius: 999, background: 'var(--dsw-alias-bg-tertiary, var(--dsw-alias-bg-secondary))', position: 'relative', overflow: 'hidden' } }, [
                h('span', {
                  key: 'fill',
                  style: {
                    position: 'absolute', top: 0, bottom: 0, left: 0,
                    width: `${row.running === true ? 100 : Math.max(2, Math.round((Number(row.durationMs ?? 0) / maxDuration) * 100))}%`,
                    background: row.running === true
                      ? 'var(--dsw-alias-brand-primary)'
                      : row.ok === false ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-brand-primary)',
                    opacity: row.running === true ? 0.45 : 0.85,
                    borderRadius: 999,
                  },
                }),
              ]),
              h('span', { key: 'duration', style: { ...captionStyle, fontSize: 10, flex: 'none', minWidth: 38, textAlign: 'right' } },
                row.durationMs === undefined ? '' : `${Math.round(Number(row.durationMs))}ms`),
            ].filter(Boolean))))
          return h('section', {
            key: 'waterfall',
            'data-pm-waterfall': timeline?.sessionId ?? '',
            'aria-label': translate('tools.timelineAria'),
            style: {
              display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 6px',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
              background: 'var(--dsw-alias-bg-secondary, transparent)',
            },
          }, [head, body])
        }

        function renderCard(agent, index = 0) {
          const id = asText(agent.id) ?? ''
          const status = asRecord(agent.status)
          const lane = laneOf(agent)
          const title = asText(status.title) ?? id
          const subagent = status.origin === 'subagent'
          const queue = asRecord(status.queue)
          // A request decided here disappears at once; the next poll would
          // otherwise keep it on screen for up to 2s after the decision.
          const pending = pendingOf(agent).filter(approval => asRecord(resolved)[asText(approval.id) ?? ''] !== true)
          const meta = [
            asText(status.model),
            asText(status.cwd),
            Number(queue.nextTurn) > 0 ? translate('tools.queued', { count: Number(queue.nextTurn) }) : undefined,
            Number(queue.nextStep) > 0 ? translate('tools.steering', { count: Number(queue.nextStep) }) : undefined,
          ].filter(Boolean).join(' · ')
          // The lane poll carries the bridged event ring, so every card can show
          // its own live activity without an extra request.
          const rows = timelineRows(eventsOfSession(asArray(asRecord(lanes.value).events), id))
          const timelineOpen = timeline !== null && timeline.sessionId === id
          const focusedCard = focused === id
          // IDLE cards stay quiet; RUN/APPROVE cards surface what is happening now.
          const activity = lane === 'IDLE' ? null : renderActivity(rows)

          return h('article', {
            key: id,
            'data-pm-lane-card': lane,
            'data-pm-session': id,
            'data-pm-card-focused': focusedCard ? 'true' : undefined,
            'data-pm-card-open': timelineOpen ? 'true' : undefined,
            onClick: event => {
              // Clicks on the card's own controls keep their meaning.
              const target = event?.target
              if (target !== undefined && target !== null && typeof target.closest === 'function'
                && target.closest('button, input, textarea, select, [data-pm-approval]') !== null) return
              focusAgent(agent)
            },
            ref: node => registerCard(id, node),
            className: `pmv2-card${focusedCard ? ' pmv2-card-focused' : ''}${feedback !== null && feedback.key === id && feedback.error !== true ? ' pmv2-card-flash' : ''}`,
            style: { ...laneCardStyle, cursor: 'pointer', animationDelay: `${Math.min(Number(index), 6) * 24}ms` },
          }, [
            h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
              h('span', {
                key: 'dot',
                className: lane === 'RUN' ? 'pmv2-dot-run' : undefined,
                style: { width: 8, height: 8, borderRadius: 999, background: LANE_COLORS[lane], flex: 'none' },
              }),
              h('span', { key: 'title', title, style: { fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 } }, title),
              subagent ? h('span', { key: 'sub', style: { ...captionStyle, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)', padding: '0 4px' } }, translate('tools.subagent')) : null,
            ].filter(Boolean)),
            meta === '' ? null : h('div', { key: 'meta', style: captionStyle }, meta),
            activity,
            ...pending.map(approval => renderApproval(id, asRecord(approval))),
            timelineOpen ? renderWaterfall(rows) : null,
          ].filter(Boolean))
        }

        const allAgents = asArray(asRecord(lanes.value).items)
        const sessionEvents = asArray(asRecord(lanes.value).events)
        const archivedCount = allAgents.filter(archivedOf).length
        const visibleAgents = allAgents.filter(agent => archivedOf(agent) === false)
        const matchesFilters = (agent) => {
          const status = asRecord(agent.status)
          const id = asText(agent.id) ?? ''
          if (filters.lanes.includes(laneOf(agent)) === false) return false
          if (filters.subagents === false && status.origin === 'subagent') return false
          const query = String(filters.query ?? '').trim().toLowerCase()
          if (query !== '') {
            const haystack = [asText(status.title), asText(status.cwd), asText(status.model), id]
              .filter(value => value !== undefined).join(' ').toLowerCase()
            if (haystack.includes(query) === false) return false
          }
          if (filters.activeOnly === true) {
            if (timelineRows(eventsOfSession(sessionEvents, id)).length === 0) return false
          }
          return true
        }
        const shownAgents = visibleAgents.filter(matchesFilters)
        const groups = groupLanes(shownAgents)
        const visibleLanes = LANES.filter(lane => filters.lanes.includes(lane))
        const loaded = lanes.value !== null
        const decisions = groups.APPROVE.reduce((sum, agent) => sum + pendingOf(agent).length, 0)
        const activeFilterCount = (filters.lanes.length === LANES.length ? 0 : 1)
          + (filters.subagents === false ? 1 : 0)
          + (filters.activeOnly === true ? 1 : 0)
          + (String(filters.query ?? '').trim() !== '' ? 1 : 0)
        const newDisabled = busy === 'new-session'

        /** Primary-actions popover: everything that used to be bar buttons. */
        function renderActionsMenu() {
          if (menuOpen === false) return null
          const item = (key, label, onClick, disabled = false) => h('button', {
            key, type: 'button', role: 'menuitem', 'data-pm-action': key,
            disabled,
            className: 'pmv2-menu-item',
            style: withDisabled({
              ...buttonStyle, textAlign: 'left', border: '1px solid transparent', width: '100%',
              minHeight: 34, padding: '8px 12px', fontSize: 13,
              background: 'transparent', justifyContent: 'flex-start',
              color: 'var(--dsw-alias-label-primary)',
            }, disabled),
            onClick: () => { setMenuOpen(false); if (disabled === false) onClick() },
          }, label)
          return h('div', {
            key: 'actions-menu',
            'data-pm-actions-menu': '1',
            id: 'pm-actions-menu',
            className: 'pmv2-popover',
            role: 'menu',
            'aria-label': translate('tools.actions'),
            style: {
              position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 60,
              display: 'flex', flexDirection: 'column', gap: 2, padding: 6, minWidth: 224,
              // Opaque surface. DSH themes expose layer-1..4 / base, not the
              // older bg-primary/secondary aliases: use the real tokens and end
              // the chain on a solid colour so the lanes never show through.
              background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
              color: 'var(--dsw-alias-label-primary)',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
              boxShadow: '0 14px 36px rgba(0, 0, 0, 0.28)',
              isolation: 'isolate',
            },
          }, [
            item('new-session', newDisabled ? translate('tools.creating') : translate('tools.newSession'), startSession, newDisabled),
            item('refresh', translate('tools.refresh'), () => lanes.reload()),
          ])
        }

        /** Filter bar under the toolbar: lanes, subagents, activity, query. */
        function renderFilters() {
          if (filtersOpen === false) return null
          const pressedStyle = active => ({
            ...buttonStyle,
            padding: '1px 8px',
            background: 'transparent',
            color: active ? 'var(--dsw-alias-brand-primary)' : undefined,
            border: active ? '1px solid var(--dsw-alias-brand-primary)' : '1px solid var(--dsw-alias-border-l1)',
          })
          return h('div', {
            key: 'filters',
            'data-pm-filters': '1',
            id: 'pm-filters',
            className: 'pmv2-filters',
            role: 'group',
            'aria-label': translate('tools.filters'),
            style: {
              // Ghost row: no surface, no border — the controls sit directly on
              // the panel background, matching the two icon buttons above.
              display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
              padding: '2px 0', border: 'none', background: 'transparent',
            },
          }, [
            h('span', { key: 'lane-label', style: captionStyle }, translate('tools.filterLanes')),
            ...LANES.map(lane => h('button', {
              key: `lane-${lane}`,
              type: 'button',
              'data-pm-filter-lane': lane,
              'aria-pressed': filters.lanes.includes(lane),
              style: pressedStyle(filters.lanes.includes(lane)),
              onClick: () => setFilters(current => ({
                ...current,
                lanes: current.lanes.includes(lane)
                  ? current.lanes.filter(value => value !== lane)
                  : [...current.lanes, lane],
              })),
            }, lane)),
            h('span', { key: 'sep', style: { ...captionStyle, opacity: 0.4 } }, '|'),
            h('button', {
              key: 'subagents',
              type: 'button',
              'data-pm-filter-subagents': String(filters.subagents),
              'aria-pressed': filters.subagents,
              style: pressedStyle(filters.subagents),
              onClick: () => setFilters(current => ({ ...current, subagents: current.subagents === false })),
            }, translate('tools.filterSubagents')),
            h('button', {
              key: 'active',
              type: 'button',
              'data-pm-filter-active': String(filters.activeOnly),
              'aria-pressed': filters.activeOnly,
              style: pressedStyle(filters.activeOnly),
              onClick: () => setFilters(current => ({ ...current, activeOnly: current.activeOnly !== true })),
            }, translate('tools.filterActive')),
            h('input', {
              key: 'query',
              type: 'text',
              'data-pm-filter-query': '1',
              'aria-label': translate('tools.filterQuery'),
              placeholder: translate('tools.filterQuery'),
              value: filters.query,
              onChange: event => setFilters(current => ({ ...current, query: event.target.value })),
              style: { ...inputStyle, flex: 1, minWidth: 140, padding: '1px 6px', fontSize: 12 },
            }),
            h('button', {
              key: 'reset',
              type: 'button',
              'data-pm-filter-reset': '1',
              style: buttonStyle,
              onClick: () => setFilters({ lanes: [...LANES], subagents: true, query: '', activeOnly: false }),
            }, translate('tools.filterReset')),
            activeFilterCount > 0
              ? h('span', {
                key: 'filtered', 'data-pm-toolbar-filtered': String(activeFilterCount),
                style: {
                  ...captionStyle, flex: 'none', padding: '0 6px', borderRadius: 999,
                  color: 'var(--dsw-alias-brand-primary)',
                  border: '1px solid var(--dsw-alias-brand-primary)',
                },
              }, translate('tools.filterActiveCount', { count: activeFilterCount }))
              : null,
            archivedCount > 0
              ? h('span', {
                key: 'archived', 'data-pm-archived-hidden': String(archivedCount),
                style: { ...captionStyle, opacity: 0.75, flex: 'none' },
              }, translate('tools.hiddenArchived', { count: archivedCount }))
              : null,
          ])
        }
        /**
         * The shared floating dock, pinned above the bottom of the Tools panel
         * while a card is focused. The dock itself is backgroundless: only its
         * controls (agent box, model box, composer box, send group) carry a
         * surface. Three rows, with the session title outside them:
         *   1. agent identity (left) + model selector (right)
         *   2. a four-row multiline composer
         *   3. a send group on the right: a triangle trigger (actions popover
         *      above it) followed by the send button.
         */
        function renderDock() {
          if (dock === null) return null
          const agent = allAgents.find(candidate => asText(candidate.id) === dock.sessionId)
          const status = asRecord(agent?.status)
          const lane = agent === undefined ? 'IDLE' : laneOf(agent)
          const subagent = status.origin === 'subagent'
          const canChat = agent !== undefined && subagent === false && lane !== 'APPROVE'
          const draft = typeof drafts[dock.sessionId] === 'string' ? drafts[dock.sessionId] : ''
          const picker = mention !== null && mention.sessionId === dock.sessionId ? mention : null
          const sendDisabled = busy !== '' || draft.trim() === ''
          const modelInfo = asRecord(status.modelInfo)
          const currentModel = modelInfo.provider !== undefined && modelInfo.model !== undefined
            ? `${modelInfo.provider}::${modelInfo.model}`
            : (asText(status.model) ?? '')
          const reasoning = asText(modelInfo.reasoningEffort)
          const selectedCatalogModel = catalog.models.find(model => `${model.provider}::${model.model}` === currentModel)
          const reasoningMeta = asRecord(asRecord(selectedCatalogModel).reasoning)
          const effortChoices = asArray(reasoningMeta.efforts)
            .map(effort => ({ id: asText(asRecord(effort).id), name: asText(asRecord(effort).name) ?? asText(asRecord(effort).id) }))
            .filter(effort => effort.id !== undefined)
          const effortValue = reasoning ?? asText(reasoningMeta.defaultEffort) ?? ''
          const modelOptions = catalog.models.length === 0
            ? [h('option', { key: 'current', value: currentModel }, currentModel === '' ? translate('tools.modelUnknown') : currentModel)]
            // Group the catalog by provider: one <optgroup> per provider, named
            // routes inside it (value stays provider::model).
            : (() => {
              const groups = []
              const index = new Map()
              for (const model of catalog.models) {
                const providerId = asText(model.provider) ?? ''
                let group = index.get(providerId)
                if (group === undefined) {
                  group = { provider: providerId, label: asText(model.providerName) ?? providerId, models: [] }
                  index.set(providerId, group)
                  groups.push(group)
                }
                group.models.push(model)
              }
              return groups.map(group => h('optgroup', {
                key: `provider-${group.provider}`,
                label: group.label,
                'data-pm-model-provider': group.provider,
              }, group.models.map(model => h('option', {
                key: `${model.provider}::${model.model}`,
                value: `${model.provider}::${model.model}`,
                // The model box shows the model name only; thinking depth has its
                // own selector now.
              }, model.name ?? model.model))))
            })()
          const modeLabel = translate(`tools.mode.${dockMode}`)
          const timelineOpen = timeline !== null && timeline.sessionId === dock.sessionId
          // The send button is the state machine: disabled (no draft) / enabled /
          // sending / sent / failed. Sent or failed only last a second.
          const phase = sendPhase === 'sending' ? 'sending'
            : sendPhase === 'ok' ? 'ok'
              : sendPhase === 'error' ? 'error'
                : sendDisabled ? 'disabled' : 'enabled'
          const phaseLabel = phase === 'sending' ? translate('tools.sending')
            : phase === 'ok' ? translate('tools.sent')
              : phase === 'error' ? translate('tools.sendFailed')
                : translate('tools.send')
          const phaseSkin = {
            enabled: { background: 'var(--dsw-alias-label-primary)', color: 'var(--dsw-alias-bg-base, white)' },
            disabled: { background: 'var(--dsw-alias-label-primary)', color: 'var(--dsw-alias-bg-base, white)', opacity: 0.45, cursor: 'not-allowed' },
            sending: { background: 'var(--dsw-alias-label-primary)', color: 'var(--dsw-alias-bg-base, white)', cursor: 'progress' },
            ok: { background: 'var(--dsw-alias-state-success-primary)', color: 'var(--dsw-alias-bg-base, white)' },
            error: { background: 'var(--dsw-alias-state-error-primary)', color: 'var(--dsw-alias-bg-base, white)' },
          }[phase]
          const sendButton = h('button', {
            key: 'send', type: 'button', 'data-pm-dock-send': '1',
            'data-pm-dock-send-state': phase,
            'aria-live': 'polite',
            disabled: phase !== 'enabled',
            className: 'pmv2-send',
            style: {
              ...buttonStyle, ...phaseSkin,
              borderRadius: 999, height: 28, minWidth: 68, padding: '0 14px',
              fontWeight: 600, letterSpacing: '0.01em', border: 'none', flex: 'none',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
            },
            onClick: () => sendDock(agent),
          }, [
            phase === 'sending' ? h('span', { key: 'spin', className: 'pmv2-send-spinner', 'aria-hidden': 'true' }) : null,
            h('span', { key: 'label' }, phaseLabel),
          ].filter(Boolean))

          const runDockAction = action => {
            setDockMenuOpen(false)
            if (action === 'timeline') { toggleTimeline(agent ?? { id: dock.sessionId }); return }
            if (action === 'open') { open(dock.sessionId); return }
            if (action === 'cancel') {
              if (confirming === dock.sessionId) cancel(agent)
              else setConfirming(dock.sessionId)
            }
          }
          const pickMode = mode => {
            setDockMode(mode)
            setDockMenuOpen(false)
          }
          const actionButton = (action, label) => h('button', {
            key: action,
            type: 'button',
            role: 'menuitem',
            'data-pm-dock-action': action,
            'aria-label': label,
            title: label,
            'aria-pressed': action === 'timeline' ? timelineOpen : undefined,
            style: {
              ...iconButtonStyle,
              width: 30, height: 30, flex: 'none',
              color: action === 'cancel' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-primary)',
              ...(action === 'timeline' && timelineOpen
                ? { background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-brand-primary)' }
                : {}),
            },
            onClick: () => runDockAction(action),
          }, [dockActionGlyph(action)])
          const modeOption = mode => h('button', {
            key: `mode-${mode}`,
            type: 'button',
            role: 'menuitemradio',
            'aria-checked': dockMode === mode,
            'data-pm-dock-mode-option': mode,
            className: 'pmv2-mode-option',
            style: {
              ...buttonStyle, padding: '2px 9px', fontSize: 11, flex: 'none', borderRadius: 999, fontWeight: 500,
              background: dockMode === mode ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
              ...(dockMode === mode
                ? { border: '1px solid var(--dsw-alias-brand-primary)', color: 'var(--dsw-alias-brand-primary)' }
                : { border: '1px solid transparent', color: 'var(--dsw-alias-label-secondary)' }),
            },
            onClick: () => pickMode(mode),
          }, translate(`tools.mode.${mode}`))
          return h('section', {
            key: 'dock',
            'data-pm-dock': dock.sessionId,
            'data-pm-dock-state': dock.closing === true ? 'closed' : 'open',
            'data-pm-dock-mode': dockMode,
            className: 'pmv2-dock',
            'aria-label': translate('tools.dockAria'),
            style: {
              // Absolutely placed footer of the Tools column: half of the panel
              // body width, centred, so it follows pmv2-body. Absolute (not in
              // flow) because the slide-in/out motion must never resize the page
              // or introduce a scrollbar.
              position: 'absolute', left: 0, right: 0, bottom: 12, zIndex: 40,
              marginLeft: 'auto', marginRight: 'auto',
              width: '50%', minWidth: 320, maxWidth: 720,
              display: 'flex', flexDirection: 'column', gap: 6, padding: 0,
              background: 'transparent', border: 'none', boxShadow: 'none',
              color: 'var(--dsw-alias-label-primary)',
              transition: 'transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 180ms ease',
              ...(dock.closing === true
                ? { transform: 'translateY(calc(100% + 16px))', opacity: 0, pointerEvents: 'none' }
                : { opacity: 1 }),
            },
          }, [
            // One unified surface wraps the three rows; the rows themselves
            // carry no individual capsules.
            h('div', {
              key: 'surface', 'data-pm-dock-surface': '1',
              style: {
                display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px',
                background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
                border: '1px solid var(--dsw-alias-border-l1)',
                borderRadius: 'calc(var(--dsw-radius-md) + 2px)',
                boxShadow: '0 -8px 26px rgba(0, 0, 0, 0.18)',
              },
            }, [
            // The composer is a native-style editor: plain text stays in the
            // textarea (invisible), and an aligned layer above it renders the
            // same text with reference tokens as DSH reference chips.
            canChat
              ? h('div', { key: 'composer', style: { display: 'flex', position: 'relative' } }, [
                h('div', {
                  key: 'layer', 'aria-hidden': 'true', 'data-pm-dock-layer': '1',
                  ref: node => { composerLayerRef.current = node },
                  style: {
                    position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none',
                    whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-word',
                    fontSize: 12, lineHeight: 1.5, color: 'inherit',
                  },
                }, mentionSegments(draft, {
                  commands: new Set(commandNames),
                  skills: new Set(skillNames),
                }).map((segment, index) => (segment.type === 'text'
                  ? h('span', { key: `text-${index}` }, segment.text)
                  : renderRefChip(`ref-${index}`, segment)))),
                h('textarea', {
                  key: 'in', 'data-pm-dock-input': dock.sessionId,
                  value: draft, rows: 4,
                  placeholder: translate('tools.placeholder'),
                  'aria-label': translate('tools.placeholder'),
                  'aria-expanded': picker !== null,
                  onChange: event => onDraftChange(dock.sessionId, event),
                  onKeyDown: event => {
                    // The mention menu owns these keys while it is open.
                    if (picker !== null) {
                      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                        event.preventDefault()
                        const step = event.key === 'ArrowDown' ? 1 : -1
                        setMention(current => {
                          if (current === null || current.items.length === 0) return current
                          const index = (current.index + step + current.items.length) % current.items.length
                          return { ...current, index }
                        })
                        return
                      }
                      if ((event.key === 'Enter' || (event.key === 'Tab' && event.shiftKey !== true)) && picker.items.length > 0) {
                        event.preventDefault()
                        pickMention(picker.items[picker.index] ?? picker.items[0])
                        return
                      }
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        setMention(null)
                        return
                      }
                    }
                    // Enter sends; Shift+Enter inserts a newline. IME Enter never sends.
                    if (event.nativeEvent?.isComposing === true || event.keyCode === 229) return
                    if (event.key === 'Enter' && event.shiftKey !== true) {
                      event.preventDefault()
                      sendDock(agent)
                    }
                  },
                  onScroll: event => {
                    const layer = composerLayerRef.current
                    if (layer === null) return
                    layer.scrollTop = event.target.scrollTop
                    layer.scrollLeft = event.target.scrollLeft
                  },
                  style: {
                    flex: 1, width: '100%', minHeight: 88, maxHeight: 220, resize: 'none',
                    font: 'inherit', fontSize: 12, lineHeight: 1.5,
                    // The visible glyphs come from the chip layer, so the native
                    // text is transparent while the caret stays theme-coloured.
                    color: 'transparent', caretColor: 'var(--dsw-alias-state-business-primary)',
                    background: 'transparent', border: 'none', outline: 'none',
                    padding: 0, margin: 0, display: 'block',
                    position: 'relative', zIndex: 1,
                  },
                }),
              ])
              : h('p', { key: 'hint', style: { ...captionStyle, margin: 0 } },
                subagent ? translate('tools.subagentHint') : translate('tools.approveHint')),
            // Send row: thinking depth + model on the left of the CTA, the
            // actions trigger and the stateful send pill on the right.
            h('div', {
              key: 'actions-row',
              'data-pm-dock-actions-row': '1',
              'data-pm-dock-switching': switchPending === '' ? undefined : switchPending,
              // Left corner: model + thinking depth. Right corner: actions
              // trigger + send, so both corners balance.
              style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-start' },
            }, [
              switchPending === '' ? null : h('span', { key: 'switch-spin', className: 'pmv2-send-spinner', 'aria-hidden': 'true' }),
              h('select', {
                key: 'model', 'data-pm-dock-model': currentModel, 'aria-label': translate('tools.model'),
                'aria-busy': switchPending !== '',
                disabled: switchPending !== '',
                value: currentModel, onChange: event => changeModel(agent, event.target.value),
                style: {
                  ...selectStyle(), flex: '0 1 auto', height: 26, minWidth: 110, maxWidth: 200,
                  padding: '2px 8px', boxSizing: 'border-box',
                  background: 'transparent', border: '1px solid transparent',
                },
              }, modelOptions),
              effortChoices.length === 0
                ? null
                : h('select', {
                  key: 'effort', 'data-pm-dock-effort': effortValue, 'aria-label': translate('tools.effort'),
                  title: translate('tools.effort'),
                  'aria-busy': switchPending !== '',
                  disabled: switchPending !== '',
                  value: effortValue, onChange: event => changeModel(agent, currentModel, event.target.value),
                  style: {
                    ...selectStyle(), flex: 'none', height: 26, width: 88,
                    padding: '2px 8px', boxSizing: 'border-box',
                    background: 'transparent', border: '1px solid transparent',
                  },
                }, effortChoices.map(effort => h('option', { key: effort.id, value: effort.id }, effort.name))),
              h('span', { key: 'row-spacer', 'data-pm-dock-row-spacer': '1', style: { flex: 1, minWidth: 4 } }),
              canChat
                ? h('div', {
                  key: 'trigger-wrap',
                  style: { position: 'relative', display: 'inline-flex', flex: 'none' },
                }, [
                  h('button', {
                    key: 'trigger', type: 'button', 'data-pm-dock-more': '1',
                    'data-pm-dock-more-state': dockMenuOpen ? 'open' : 'closed',
                    'aria-label': translate('tools.dockMore'),
                    'aria-haspopup': 'menu',
                    'aria-expanded': dockMenuOpen,
                    title: translate('tools.dockMore'),
                    className: 'pmv2-icon-button pmv2-dock-trigger',
                    style: {
                      ...iconButtonStyle, width: 28, height: 28, flex: 'none',
                      border: '1px solid transparent', background: 'transparent',
                      color: dockMenuOpen ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)',
                    },
                    onClick: () => setDockMenuOpen(current => !current),
                  }, [dockTriggerIcon(dockMenuOpen)]),
                  dockMenuOpen
                    ? h('div', {
                      key: 'dock-menu',
                      'data-pm-dock-menu': '1',
                      role: 'menu',
                      'aria-label': translate('tools.dockMore'),
                      style: {
                        position: 'absolute', bottom: 'calc(100% + 8px)', right: 0, zIndex: 50,
                        display: 'flex', flexDirection: 'column', gap: 6, padding: 6,
                        background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
                        border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
                        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.28)',
                      },
                    }, [
                      h('div', { key: 'modes', style: { display: 'flex', alignItems: 'center', gap: 4 } },
                        DOCK_MODES.map(modeOption)),
                      h('div', {
                        key: 'actions',
                        style: { display: 'flex', alignItems: 'center', gap: 4, paddingTop: 6, borderTop: '1px solid var(--dsw-alias-border-l1)' },
                      }, [
                        actionButton('timeline', translate('tools.dockTimeline')),
                        actionButton('open', translate('tools.dockOpen')),
                        lane === 'IDLE' || subagent || agent === undefined
                          ? null
                          : actionButton('cancel', confirming === dock.sessionId ? translate('tools.cancelConfirm') : translate('tools.dockCancel')),
                      ].filter(Boolean)),
                    ])
                    : null,
                ])
                : null,
              canChat ? sendButton : null,
            ].filter(Boolean)),
            ]),
            // The picker floats directly above the chat bar, as wide as it is.
            picker === null ? null : renderMentionMenu(picker),
          ].filter(Boolean))
        }

        return h('div', {
          key: 'tools',
          'data-pm-tools': 'lanes',
          // Full height: the lane list scrolls inside, the dock is a footer that
          // follows the body width (no viewport-fixed positioning).
          style: { position: 'relative', display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minHeight: 0, height: '100%' },
          // Clicking outside the popover closes it; clicking outside both the
          // dock and any card drops the focus, which slides the dock down.
          onClick: event => {
            const target = event?.target
            const closest = selector => (target !== undefined && target !== null && typeof target.closest === 'function'
              ? target.closest(selector)
              : null)
            if (menuOpen === true && closest('[data-pm-actions-menu], [data-pm-actions-toggle]') === null) setMenuOpen(false)
            if (dockMenuOpen === true && closest('[data-pm-dock-menu], [data-pm-dock-more]') === null) setDockMenuOpen(false)
            if (focused !== null && dock !== null && dock.closing !== true
              && closest('[data-pm-dock], [data-pm-lane-card], [data-pm-actions-menu], [data-pm-actions-toggle], [data-pm-filter-toggle], [data-pm-filters]') === null) {
              blurDock()
            }
          },
        }, [
          h('div', {
            key: 'scroll', 'data-pm-tools-scroll': '1',
            style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 8 },
          }, [
          h('div', { key: 'bar', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'nowrap' } }, [
            h('div', { key: 'actions', style: { position: 'relative', flex: 'none' } }, [
              h('button', {
                key: 'actions-toggle',
                type: 'button',
                'data-pm-actions-toggle': '1',
                'aria-label': translate('tools.actions'),
                'aria-haspopup': 'menu',
                'aria-expanded': menuOpen,
                title: translate('tools.actions'),
                className: 'pmv2-icon-button',
                style: iconButtonStyle,
                onClick: () => setMenuOpen(current => current === false),
              }, [barsIcon()]),
              renderActionsMenu(),
            ]),
            // Between the two icon buttons the bar stays empty: lane/session
            // counts and the title live nowhere on this row by request.
            h('div', { key: 'middle', 'data-pm-toolbar-middle': '1', style: { flex: 1, minWidth: 0 } }),
            h('button', {
              key: 'filter-toggle',
              type: 'button',
              'data-pm-filter-toggle': '1',
              'data-pm-filter-icon': filtersOpen ? 'open' : 'closed',
              'aria-label': translate('tools.filters'),
              'aria-expanded': filtersOpen,
              'aria-controls': 'pm-filters',
              title: translate('tools.filters'),
              className: 'pmv2-icon-button',
              style: iconButtonStyle,
              onClick: () => setFiltersOpen(current => !current),
            }, [filterIcon(filtersOpen)]),
          ]),
          noteFor('new-session'),
          renderFilters(),
          lanes.failed && loaded
            ? h('p', { key: 'stale', role: 'status', style: { color: 'var(--dsw-alias-state-warn-primary)', margin: 0 } },
              translate('tools.offlineReason', { error: lanes.error === '' ? '?' : lanes.error }))
            : null,
          lanes.failed && !loaded
            ? h('p', { key: 'off', role: 'alert', style: { color: 'var(--dsw-alias-state-warn-primary)', margin: 0 } },
              translate('tools.offlineReason', { error: lanes.error === '' ? '?' : lanes.error }))
            : null,
          lanes.value === null && !lanes.failed ? h('p', { key: 'loading', role: 'status', style: captionStyle }, translate('tools.loading')) : null,
          !loaded ? null : visibleLanes.length === 0 ? h('p', {
            key: 'lanes-hidden', 'data-pm-lanes-hidden': '1', role: 'status', style: captionStyle,
          }, translate('tools.filterAllHidden')) : h('div', {
            key: 'lanes',
            style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10, alignItems: 'start' },
          }, visibleLanes.map(lane => h('div', {
            key: lane,
            'data-pm-lane': lane,
            style: { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 },
          }, [
            h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 6, padding: '4px 2px', borderBottom: `2px solid ${LANE_COLORS[lane]}` } }, [
              h('span', { key: 'name', style: { fontSize: 12, fontWeight: 700, letterSpacing: '0.04em' } }, lane),
              h('span', { key: `n-${groups[lane].length}-${lane === 'APPROVE' ? decisions : 0}`, className: 'pmv2-count', style: captionStyle }, lane === 'APPROVE' && decisions > 0
                ? `${groups[lane].length} · ${translate('tools.decisions', { count: decisions })}`
                : String(groups[lane].length)),
              h('span', { key: 'hint', style: { ...captionStyle, flex: 1, textAlign: 'right' } }, translate(`tools.lane.hint.${lane}`)),
            ]),
            ...(groups[lane].length === 0
              ? [h('div', { key: 'empty', style: captionStyle },
                shownAgents.length === 0 ? translate('tools.filterNoMatch') : translate('tools.empty'))]
              : groups[lane].map((agent, index) => renderCard(agent, index))),
          ]))),
          ]),
          renderDock(),
        ].filter(Boolean))
      }

      function GlobalPanel() {
        const [tab, setTab] = ReactRef.useState(panelStore.get())
        ReactRef.useEffect(() => panelStore.subscribe(() => setTab(panelStore.get())), [])
        const monitor = useLoader(loadMonitor, 10_000)
        const pendingCount = Number(asRecord(asRecord(asRecord(monitor.value).metrics).approvals).pending) || 0
        const layout = serviceOf(ctx, 'layout')
        const body = tab === 'tools' ? h(ToolsTab, { key: 'tools' })
          : tab === 'executions' ? h(ExecutionsTab, { key: 'executions' })
          : tab === 'console' ? h(ConsoleTab, { key: 'console' })
          : h(OverviewTab, { key: 'overview' })
        return h('section', {
          'data-pm-panel': 'global',
          'data-pm-tab': tab,
          style: {
            display: 'flex', flexDirection: 'column', gap: 10,
            padding: '14px 18px', height: '100%', minHeight: 0, overflow: 'auto',
            fontSize: 13, color: 'var(--dsw-alias-label-primary)',
          },
        }, [
          h('div', { key: 'header', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } }, [
            h('h2', { key: 't', style: { margin: 0, fontSize: 16, fontWeight: 600 } }, translate('panel.title')),
            h('div', { key: 'tabs', role: 'tablist', className: 'pmv2-tabs', style: { display: 'flex', gap: 4, flex: 1 } }, PANEL_TABS.map(name => h('button', {
              key: name,
              type: 'button',
              role: 'tab',
              'aria-selected': tab === name,
              'data-pm-tab-button': name,
              onClick: () => panelStore.set(name),
              style: {
                ...buttonStyle,
                fontWeight: tab === name ? 600 : 400,
                color: tab === name ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
                background: tab === name ? 'var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover))' : 'transparent',
                border: tab === name ? '1px solid var(--dsw-alias-border-selected, var(--dsw-alias-border-l1))' : '1px solid transparent',
              },
            }, name === 'tools' && pendingCount > 0
              ? `${translate('panel.tab.tools')} (${pendingCount})`
              : translate(`panel.tab.${name}`)))),
            h('button', {
              key: 'back', type: 'button', style: buttonStyle,
              onClick: () => { if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(null) },
            }, translate('panel.back')),
          ]),
          h('div', {
            key: 'body', role: 'tabpanel', className: 'pmv2-body',
            style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'auto' },
          }, [h('style', { key: 'motion', className: 'pmv2-motion' }, MOTION_CSS), body]),
        ])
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
        // The Host's reference/skill namespaces are separate Cordis services.
        // Wait for each one optionally instead of requiring it: a composition
        // without the reference plugins simply keeps the menu's unavailable hint.
        try {
          if (ctx !== undefined && ctx !== null && typeof ctx.inject === 'function') {
            for (const namespace of Object.keys(mentionRemotes)) {
              try {
                ctx.inject([`remote.${namespace}`], scope => {
                try {
                  mentionRemotes[namespace] = scope.get(`remote.${namespace}`) ?? scope[`remote.${namespace}`]
                } catch { mentionRemotes[namespace] = undefined }
                  return () => { mentionRemotes[namespace] = undefined }
                })
              } catch { /* optional namespace: keep the fallbacks */ }
            }
          }
        } catch { /* guarded ctx: fall back to ctx.get at call time */ }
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
        laneOf, groupLanes, pendingOf, answerItem, panelStore, showPanel, PANEL_TABS, LANES, flipCards, motionAllowed,
        archivedSessionIdsOf, eventLabel, formatOffset, timelineRows, timelineDetail, eventsOfSession,
        mentionSegments, refChipIcon, renderRefChip,
      },
    }
  },
})
;
//# sourceMappingURL=??@local/programmatter/client.js.map&rev=1980ed99fd18
