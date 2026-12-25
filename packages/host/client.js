// Ontos Web client contribution.
//
// Plain browser script consumed by the host module loader. It contributes one
// `conversation.composer.dock` entry: a status line plus a collapsible strip of
// controls that project host widgets as `pm://dsh/ui/<id>` Matters.
//
// Reads come from the redacted `/pm/status` + `/pm/events` routes; every write
// (control update/report/action) goes through the authenticated `/pm-rpc`
// channel, which rejects non-owner Peers.
window.__ModuleLoader__.load({
  id: '@local/ontos',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const LOCALE_NS = 'ontos'
    const ACTION_ONLY_WIDGETS = new Set(['turn', 'prompt', 'session-nav', 'job', 'workspace'])
    const DOCK_SLOT = 'conversation.composer.dock'
    const POLL_INTERVAL_MS = 5000
    const STATUS_POLL_MS = 15000
    const APPROVAL_POLL_MS = 10000
    const STATUS_ROUTE = '/pm/status'
    const EVENTS_ROUTE = '/pm/events'
    const CHANNEL = '/pm-rpc'
    const PANEL_ID = 'ontos'

    // Structural equality for poll snapshots. Avoids serializing the full
    // result on every successful poll just to decide whether to repaint.
    function sameSnapshot(left, right) {
      if (left === right) return true
      if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return left === right
      const leftArray = Array.isArray(left)
      if (leftArray !== Array.isArray(right)) return false
      if (leftArray) {
        if (left.length !== right.length) return false
        for (let i = 0; i < left.length; i++) if (!sameSnapshot(left[i], right[i])) return false
        return true
      }
      const keys = Object.keys(left)
      if (keys.length !== Object.keys(right).length) return false
      for (const key of keys) {
        if (!Object.prototype.hasOwnProperty.call(right, key) || !sameSnapshot(left[key], right[key])) return false
      }
      return true
    }

    const en = {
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
      'console.hint': 'ontos Console — type a script and press Run (or ⏎). Try: status',
      'panel.title': 'ontos',
      'panel.open': 'Open the ontos panel',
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
      'pipeline.title': 'Pipeline',
      'pipeline.goal': 'Goal',
      'pipeline.noGoal': 'No goal set',
      'pipeline.budget': 'Budget',
      'pipeline.budgetTurns': '{used}/{max} turns',
      'pipeline.budgetUnlimited': 'unlimited',
      'pipeline.budgetTerminate': 'terminate on excess',
      'pipeline.workspaceAll': 'All workspaces',
      'pipeline.workspaceUnassigned': 'Unassigned workspace',
      'pipeline.untitledSession': 'Untitled session',
      'pipeline.navSearchPlaceholder': 'Search title, short ID, workspace…',
      'pipeline.navActiveGroup': 'Active & pending',
      'pipeline.navIdleGroup': 'Idle sessions',
      'pipeline.navNoMatch': 'No matching pipelines',
      'pipeline.navSearchClear': 'Clear search',
      'pipeline.templateInit': 'Scaffold',
      'pipeline.templateHint': 'Fill the goal, EXECUTE/VALIDATE contracts and a 20-turn budget for an empty pipeline',
      'pipeline.templateBusy': 'Scaffolding…',
      'pipeline.templateApplied': 'Template applied',
      'pipeline.template.code': 'Feature development',
      'pipeline.template.bugfix': 'Bug triage & fix',
      'pipeline.template.research': 'Research & document',
      'pipeline.relayValidate': 'Send to validate',
      'pipeline.relayHint': 'Record a hand-off message, recruit a validator if needed, and advance VALIDATE in one click',
      'pipeline.relaySummary': 'EXECUTE finished a round; validate the latest deliverable and record a verdict.',
      'pipeline.relaySent': 'Hand-off message delivered',
      'pipeline.cardDigestTools': '{count} calls',
      'pipeline.cardDigestTokens': '{tokens} tok',
      'pipeline.cruiseOff': 'Cruise off',
      'pipeline.cruiseOn': 'Cruise {used}/{max}',
      'pipeline.cruiseToggled': 'Cruise toggled',
      'pipeline.cruiseHint': 'Bounded auto hand-off: EXECUTE→VALIDATE relay and auto send-back, capped and stopped by human/R2/pass/budget',
      'pipeline.cruiseStopped': 'Cruise stopped: {reason}',
      'pipeline.stop': 'Stop',
      'pipeline.stopConfirm': 'Confirm stop',
      'pipeline.stopHint': 'Emergency stop: terminate and cancel active turns of all live members',
      'pipeline.stopped': 'Pipeline stopped and active turns cancelled',
      'pipeline.laneWidthHint': 'Toggle lane widths between intent-weighted and equal columns',
      'pipeline.laneEqual': 'Equal lanes',
      'pipeline.laneWeights': 'Weighted lanes',
      'pipeline.motionFull': 'Motion: full',
      'pipeline.motionReduced': 'Motion: reduced',
      'pipeline.motionHint': 'Toggle the optical motion layer (the OS reduced-motion preference still wins)',
      'pipeline.cardRole': 'Worker',
      'pipeline.taskBar': 'Active tasks',
      'pipeline.notifyTitle': 'ontos needs you',
      'pipeline.notifyBody': 'A pipeline is waiting for a human decision or is blocked.',
      'pipeline.notifyHint': 'Allow desktop notifications for human-attention pipelines',
      'pipeline.notifyEnable': 'Notify me',
      'tools.dockUpgrade': 'Run in pipeline',
      'tools.dockUpgradeHint': 'Scaffold a pipeline from this conversation and open the board',
      'tools.dockUpgradeNoSession': 'No focused session to upgrade',
      'tools.dockUpgraded': 'Pipeline scaffolded',
      'pipeline.sessionCapsules': 'Top-level sessions',
      'pipeline.inspectorLive': 'live',
      'pipeline.inspectorReadOnly': 'read-only replay',
      'pipeline.inspectorReadOnlyHint': 'This child session has ended; showing the persisted transcript in read-only mode.',
      'pipeline.inspectorRefresh': 'Reload transcript',
      'pipeline.inspectorLoadOlder': 'Load earlier',
      'pipeline.inspectorLoading': 'Loading transcript…',
      'pipeline.inspectorUser': 'user',
      'pipeline.inspectorAssistant': 'assistant',
      'pipeline.inspectorToolCall': 'tool call',
      'pipeline.inspectorToolResult': 'tool result',
      'pipeline.inspectorReasoning': 'reasoning',
      'pipeline.inspectorClose': 'Close inspector',
      'pipeline.inspectorState': 'State',
      'pipeline.inspectorModel': 'Model',
      'pipeline.inspectorCwd': 'CWD',
      'pipeline.inspectorMeters': 'Usage',
      'pipeline.inspectorPromptHint': 'Queue an instruction for this session',
      'pipeline.inspectorSend': 'Send',
      'pipeline.inspectorSent': 'Instruction queued',
      'pipeline.inspectorNoEvents': 'No events for this session yet',
      'pipeline.inspectorContent': 'Content',
      'pipeline.inspectorNoContent': 'No content yet',
      'pipeline.inspectorSession': 'Session',
      'pipeline.inspectorPhase': 'Phase',
      'pipeline.inspectorAge': 'Age',
      'pipeline.inspectorRedacted': 'Tool arguments are redacted by the Host event bridge; open the session to inspect the full log.',
      'pipeline.inspectorOpenSession': 'Open session',
      'pipeline.inspectorOpen': 'Open inspector',
      'pipeline.toolsShared': 'shared',
      'pipeline.toolsSharedHint': 'Runtime observation shared by the whole pipeline, not a hand-off stage.',
      'pipeline.pipeSend': 'send',
      'pipeline.pipeSendHint': 'Record and inject a cross-stage message',
      'pipeline.cardTokens': '{tokens} tok',
      'pipeline.cardCalls': '{count} calls',
      'pipeline.cardInspect': 'Open in dock',
      'pipeline.retired': 'ended',
      'pipeline.pendingZone': 'Pending decisions',
      'pipeline.workspaceActivity': '{running} running · {waiting} waiting',
      'pipeline.budgetTokens': '{used}/{max} tok',
      'pipeline.budgetTokensUsed': '{used} tok',
      'pipeline.budgetTokensNoCap': '{used} tok · no cap',
      'pipeline.budgetFreshTokens': '{used}/{max} fresh',
      'pipeline.budgetFreshNoCap': '{used} fresh tok',
      'pipeline.budgetCacheRead': '{tokens} cached',
      'pipeline.costUnpriced': 'unpriced',
      'pipeline.legacyHint': 'Legacy total from a pre-split-state pipeline: it has no input/cache buckets, so it is excluded from fresh-token and money pressure. It can only be recovered by new usage after this upgrade.',
      'pipeline.legacyTokens': 'legacy {tokens} (unbucketed)',
      'pipeline.budgetCost': '{cost} {currency}',
      'pipeline.costIncompleteHint': 'Some routes in this pipeline have no price configured, so money is incomplete (marked *). Token meters are exact.',
      'pipeline.budgetBreakdown': 'Breakdown',
      'pipeline.budgetBreakdownHint': 'Show fresh/cached tokens and cost per stage and per model',
      'pipeline.budgetBreakdownStages': 'By stage (fresh · cache · cost)',
      'pipeline.budgetBreakdownModels': 'By model',
      'pipeline.modelPolicy': 'Model policy',
      'pipeline.modelPolicyHint': 'Per-pipeline stage/role model override; recruit precedence: explicit > policy > profile matrix > parent',
      'pipeline.modelPolicySaved': 'Model policy saved',
      'pipeline.modelPolicyCleared': 'Model policy cleared',
      'pipeline.modelPolicyNone': 'no pipeline route overrides',
      'pipeline.modelRole': 'Role',
      'pipeline.modelRoleHint': 'role e.g. default/coding/frontend/art',
      'pipeline.modelProvider': 'Provider',
      'pipeline.modelProviderHint': 'provider id',
      'pipeline.modelName': 'Model',
      'pipeline.modelNameHint': 'model id',
      'pipeline.modelPolicyFrozen': 'Frozen needs',
      'pipeline.modelPolicyFrozenEmpty': 'no minimums',
      'pipeline.modelPolicyFrozenOrchestrate': 'ORCHESTRATE reuses the launching session; needs freeze for EXECUTE/VALIDATE',
      'pipeline.modelPolicyNotInCatalog': 'Not in the capability catalog; eligibility cannot be verified',
      'pipeline.modelPolicyEligibleShort': 'meets',
      'pipeline.modelPolicyFrozenNone': 'Not frozen yet; written at launch',
      'pipeline.modelCatalog': 'Model capability catalog',
      'pipeline.modelCatalogHint': 'Multimodal · image/voice/audio/video · grades 0–5. Click a row to fill the policy.',
      'pipeline.modelCatalogColRoute': 'Model',
      'pipeline.modelCatalogColCaps': 'Capabilities',
      'pipeline.modelCatalogColEligibility': 'Eligibility',
      'pipeline.modelCatalogEmpty': 'No model capability routes configured in this profile',
      'pipeline.modelPolicyEligibility': 'Eligibility',
      'pipeline.modelPolicyEligible': 'Meets {stage} frozen needs',
      'pipeline.modelPolicyMissing': 'Missing: {missing}',
      'pipeline.modelPolicyPickModel': 'Pick a catalog model to check eligibility',
      'pipeline.modelMultimodal': 'multimodal',
      'pipeline.modelMultimodalShort': 'MM',
      'pipeline.modelTextOnly': 'text-only',
      'pipeline.modelModalUnknown': 'unclassified',
      'pipeline.capability.image': 'image',
      'pipeline.capability.voice': 'voice',
      'pipeline.capability.audio': 'audio',
      'pipeline.capability.video': 'video',
      'pipeline.capabilityShort.image': 'img',
      'pipeline.capabilityShort.voice': 'voice',
      'pipeline.capabilityShort.audio': 'audio',
      'pipeline.capabilityShort.video': 'video',
      'pipeline.grade.coding': 'coding',
      'pipeline.grade.reasoning': 'reasoning',
      'pipeline.grade.aesthetic': 'aesthetic',
      'pipeline.grade.writing': 'writing',
      'pipeline.grade.planning': 'planning',
      'pipeline.grade.toolUse': 'tool use',
      'pipeline.gradeShort.coding': 'code',
      'pipeline.gradeShort.reasoning': 'reas',
      'pipeline.gradeShort.aesthetic': 'aes',
      'pipeline.gradeShort.writing': 'writ',
      'pipeline.gradeShort.planning': 'plan',
      'pipeline.gradeShort.toolUse': 'tool',
      'pipeline.routeSource.pipeline-policy': 'stage policy',
      'pipeline.routeSource.profile': 'profile',
      'pipeline.routeSource.recruit': 'recruit',
      'pipeline.routeSource.inherit': 'inherit',
      'pipeline.routeSource.manual': 'manual',
      'pipeline.budgetTools': '{used}/{max} calls',
      'pipeline.overflow': 'ring {evicted} evict / {rejected} reject',
      'pipeline.policyPreset': 'preset: {preset}',
      'pipeline.policyEdit': 'preset',
      'pipeline.policyPlaceholder': 'agent preset id',
      'pipeline.policySave': 'Save',
      'pipeline.policyClear': 'Clear',
      'pipeline.policySaved': 'VALIDATE preset saved',
      'pipeline.policyCleared': 'VALIDATE preset cleared',
      'pipeline.policyHint': 'Stage execution policy pinned by set_policy (used for recruits).',
      'pipeline.advanceRetry': 'A refused advance is retrying (attempt {count}).',
      'pipeline.members': 'Members',
      'pipeline.assignHint': 'Add a live session to this stage',
      'pipeline.emptyHint': 'Subagents auto-mount here, or add one above.',
      'pipeline.pause': 'Pause',
      'pipeline.resume': 'Resume',
      'pipeline.paused': 'paused',
      'pipeline.pausedOk': 'Pipeline paused',
      'pipeline.resumed': 'Pipeline resumed',
      'pipeline.advanceCount': 'Advance ({count})',
      'pipeline.advanceBlocked': 'No live idle member to advance',
      'pipeline.advanceHint': 'Advance {count} live idle member(s)',
      'pipeline.breakdownRun': '{count} run',
      'pipeline.breakdownIdle': '{count} idle',
      'pipeline.breakdownWaiting': '{count} wait',
      'pipeline.stageWaiting': 'waiting',
      'pipeline.laneUndelivered': '{count} undelivered',
      'pipeline.contractEmpty': '+ Add stage contract',
      'pipeline.gateLabel': 'Verdict gate',
      'pipeline.gateAuto': 'auto advance',
      'pipeline.gateNeedMember': 'assign a validator to record a verdict',
      'pipeline.budgetEdit': 'Edit turn budget',
      'pipeline.toolsEmpty': 'No services · no running calls',
      'pipeline.toolServersEmpty': 'No MCP / sandbox servers',
      'pipeline.recentCalls': 'Recent calls',
      'pipeline.thisRound': 'this round',
      'pipeline.policyNone': 'preset: none',
      'pipeline.lastVerdictLabel': 'last verdict',
      'pipeline.runningCalls': 'Running calls',
      'pipeline.noRunningCalls': 'no running calls',
      'pipeline.recentHistory': 'Recent history',
      'pipeline.healthLabel': 'Health',
      'pipeline.health.ok': 'ok',
      'pipeline.health.blocked': 'blocked',
      'pipeline.health.attention': 'attention',
      'pipeline.health.terminated': 'terminated',
      'pipeline.artifactHistory': 'Version history',
      'pipeline.pipeIn': 'in {count}',
      'pipeline.pipeExpand': 'All {count}',
      'pipeline.pipeCollapse': 'Recent',
      'pipeline.pipeOut': 'out {count}',
      'pipeline.lastAdvance': 'last advance {age}',
      'pipeline.terminate': 'Terminate',
      'pipeline.terminateConfirm': 'Terminate again',
      'pipeline.terminated': 'terminated',
      'pipeline.stage.orchestrate': 'Orchestrate',
      'pipeline.stage.execute': 'Execute',
      'pipeline.stage.tools': 'Tools',
      'pipeline.stage.validate': 'Validate',
      'pipeline.stage.human': 'Human',
      'pipeline.stage.hint.orchestrate': 'intent · plan · route · summarize',
      'pipeline.stage.hint.execute': 'produce the work in isolated context',
      'pipeline.stage.hint.tools': 'deterministic external interaction',
      'pipeline.stage.hint.validate': 'independent checks and release gates',
      'pipeline.stage.hint.human': 'approvals · artifacts · commit',
      'pipeline.empty.orchestrate': 'No orchestrator session',
      'pipeline.empty.execute': 'No executor assigned',
      'pipeline.empty.validate': 'No validator assigned',
      'pipeline.assign': 'Assign',
      'pipeline.release': 'Remove',
      'pipeline.advance': 'Advance',
      'pipeline.recruit': 'Recruit',
      'pipeline.recruitHint': 'Spawn a fresh subagent for this empty stage using its contract and unread messages',
      'pipeline.recruited': 'Recruited a fresh stage member',
      'pipeline.provide': 'Provide info',
      'pipeline.send': 'Send',
      'pipeline.from': 'From',
      'pipeline.to': 'To',
      'pipeline.navHint': 'Switch workspace / pipeline',
      'pipeline.settingsHint': 'Preferences and dangerous actions',
      'pipeline.configHint': 'Pipeline configuration',
      'pipeline.budgetClickHint': 'Open the full budget ledger',
      'pipeline.budgetTitle': 'Budget ledger',
      'pipeline.configTitle': 'Pipeline configuration',
      'pipeline.configSummary': 'Effective configuration',
      'pipeline.configSummaryGoal': 'Goal',
      'pipeline.configSummaryGoalNone': 'No goal yet',
      'pipeline.configSummaryTemplate': 'Template',
      'pipeline.configSummaryTemplateNone': 'none',
      'pipeline.configSummaryModels': 'Frozen model needs',
      'pipeline.configSummaryModelsNone': 'not frozen yet',
      'pipeline.configSummaryContracts': 'Stage contracts',
      'pipeline.configSummaryContractsCount': '{count} set',
      'pipeline.configSummaryPreset': 'VALIDATE preset',
      'pipeline.configSummaryPresetNone': 'none',
      'pipeline.freezeUnfrozen': 'Unfrozen',
      'pipeline.freezeLaunch': 'Frozen at launch',
      'pipeline.freezeLocked': 'Locked',
      'pipeline.freezeBadgeTitle': 'Model requirement snapshot: {state}',
      'pipeline.configTabs': 'Stage contracts',
      'pipeline.configContractPanel': 'Contract details',
      'pipeline.configContractEdit': 'Edit contract',
      'pipeline.configContractEmpty': 'No contract set for this stage yet.',
      'pipeline.configContractToolsNone': 'no explicit tool limits',
      'pipeline.configUndoContract': 'Contract cleared.',
      'pipeline.configUndoPreset': 'VALIDATE preset cleared.',
      'pipeline.configUndoPolicy': 'Model override cleared.',
      'pipeline.contractReadTools': 'Read tools',
      'pipeline.contractWriteTools': 'Write tools',
      'pipeline.contractToolsHint': 'Comma-separated tool names; leave empty for no explicit limit.',
      'pipeline.contractReadToolsPlaceholder': 'read, search',
      'pipeline.contractWriteToolsPlaceholder': 'edit, bash',
      'pipeline.clearConfirm': 'Confirm clear',
      'pipeline.clearCancel': 'Cancel',
      'pipeline.clearConfirmHint': 'This removes the saved value. You can undo right after.',
      'pipeline.undo': 'Undo',
      'pipeline.undoDismiss': 'Dismiss',
      'pipeline.undoRestored': 'Restored',
      'pipeline.modelPolicyEditing': 'Editing: {stage}',
      'pipeline.modelPolicyPicked': 'Filled, pending save: {route}',
      'pipeline.modelPolicyApplyAll': 'Apply to all stages',
      'pipeline.modelPolicyGoalRequired': 'Set a pipeline goal before saving a model policy.',
      'pipeline.modelPolicyCurrent': 'Current overrides',
      'pipeline.templatePreview': 'Change preview',
      'pipeline.templatePreviewGoal': 'Goal',
      'pipeline.templatePreviewContracts': 'Stage contracts',
      'pipeline.templatePreviewBudget': 'Turn budget',
      'pipeline.templatePreviewPreset': 'Validate preset',
      'pipeline.templatePreviewTools': 'Tool permissions',
      'pipeline.templatePreviewToolsKeep': 'Existing tool permissions stay unchanged',
      'pipeline.templatePreviewApply': 'Apply preset',
      'pipeline.templatePreviewDismiss': 'Dismiss',
      'pipeline.templatePreviewTurns': '{count} turns',
      'pipeline.templatePreviewKept': 'kept',
      'pipeline.templatePreviewContractsHint': 'Applies to EXECUTE and VALIDATE contracts; existing tool permissions are kept.',
      'pipeline.pipeTitle': 'Message bus',
      'pipeline.config': 'Config',
      'pipeline.laneWidth': 'Lane width',
      'pipeline.motion': 'Motion',
      'pipeline.cruiseOnShort': 'Cruise on',
      'pipeline.cruiseOffShort': 'Cruise',
      'pipeline.pauseShort': 'Pause',
      'pipeline.resumeShort': 'Resume',
      'pipeline.stopShort': 'Stop',
      'pipeline.validatePreset': 'VALIDATE read-only preset',
      'pipeline.budgetSaved': 'Budget saved',
      'pipeline.pipeFilterAll': 'Show all',
      'pipeline.pipeFilterUndelivered': 'Undelivered only',
      'pipeline.pipeHint': 'Open the full message bus',
      'pipeline.budgetField.maxTurns': 'Max turns',
      'pipeline.budgetField.maxTokens': 'Max fresh tokens',
      'pipeline.budgetField.maxToolCalls': 'Max tool calls',
      'pipeline.budgetField.maxCost': 'Max cost',
      'pipeline.budgetField.turnsUsed': 'Turns',
      'pipeline.budgetField.freshTokensUsed': 'Fresh tokens',
      'pipeline.budgetField.cacheReadTokensUsed': 'Cache read',
      'pipeline.budgetField.cacheWriteTokensUsed': 'Cache write',
      'pipeline.budgetField.toolCallsUsed': 'Tool calls',
      'pipeline.budgetField.costUsed': 'Cost',
      'pipeline.budgetField.legacyTokensUsed': 'Legacy total',
      'pipeline.budgetField.pressure': 'Pressure',
      'pipeline.memberBase.execute': 'Worker',
      'pipeline.memberBase.validate': 'Read-only verifier',
      'pipeline.memberBase.orchestrate': 'Orchestrator',
      'pipeline.blockerEmpty': 'No members · recruit before advancing',
      'pipeline.blockerRetired': 'All members retired · recruit again',
      'pipeline.recruitCta': 'Recruit',
      'pipeline.recruitAgainCta': 'Recruit again',
      'pipeline.diagnosisChainTitle': 'Execution chain not started',
      'pipeline.diagnosisChainBody': 'Advance only prompts live members already in that lane; it does not create members or drive the whole pipeline. Recruit EXECUTE first, or send the goal to ORCHESTRATE.',
      'pipeline.diagnosisGoalSaved': 'The goal is saved but not dispatched.',
      'pipeline.diagnosisNoGoal': 'No goal configured yet.',
      'pipeline.recruitExecute': 'Recruit EXECUTE',
      'pipeline.openOrchestrator': 'Open ORCHESTRATE',
      'pipeline.configureGoal': 'Configure',
      'pipeline.launchTitle': 'Launch pipeline',
      'pipeline.launchGoalPlaceholder': 'Goal: what should the pool deliver?',
      'pipeline.launchTemplateLabel': 'Template',
      'pipeline.launchTemplate.coding': 'Coding',
      'pipeline.launchTemplate.frontend': 'Frontend',
      'pipeline.launchTemplate.research': 'Research',
      'pipeline.launchTemplateHint.coding': 'Runnable code + tests pass, read-only validation',
      'pipeline.launchTemplateHint.frontend': 'Visual implementation + vision-capable read-only validation',
      'pipeline.launchTemplateHint.research': 'Structured findings + source verification',
      'pipeline.launchOrchestrate': 'Launch (ORCHESTRATE decomposes)',
      'pipeline.launchDirect': 'Launch (direct EXECUTE)',
      'pipeline.launchSwitchDirect': 'Switch to direct EXECUTE',
      'pipeline.launchSwitchOrchestrate': 'Switch to ORCHESTRATE',
      'pipeline.launchModeHint': 'ORCHESTRATE decomposes the goal; direct spawns one EXECUTE member',
      'pipeline.launchNeeds': 'Needs',
      'pipeline.launchRequirements': 'Model needs',
      'pipeline.launchRequirementsHint': 'Frozen at launch as minimums; every recruit, dispatch, validation and model switch is mapped to a qualifying model.',
      'pipeline.launchRequirementsDefault': 'template default',
      'pipeline.launchModalities': 'Modalities',
      'pipeline.launchModalitiesHint': 'Pick modalities the model must prove; generic multimodal is a separate need',
      'pipeline.launchGrades': 'Min grades',
      'pipeline.launchGradesHint': '0 = no extra minimum',
      'pipeline.launchGradeAny': 'Any',
      'pipeline.launchTemplateDefaults': 'Template defaults: {summary}',
      'pipeline.launchTemplateDefaultsNone': 'Template defaults: no extra grade minimums',
      'pipeline.launchRequirementsSummary': 'Needs: {detail}',
      'pipeline.launchNoExtraNeeds': 'No extra minimums; template defaults still apply',
      'pipeline.cardRequirement': 'Req',
      'pipeline.cardRequirementHint': 'Frozen model needs: {detail} · route: {source}',
      'pipeline.launching': 'Launching…',
      'pipeline.launchDone': 'Pipeline launched',
      'pipeline.resumeExecute': '+ Continue EXECUTE',
      'pipeline.resumeExecuteWith': '+ Continue EXECUTE (bring {count} unread)',
      'pipeline.resumeExecuteHint': 'Spawn one fresh EXECUTE with its contract + unread messages; marks them delivered only after success',
      'pipeline.resumeDone': 'EXECUTE continued',
      'pipeline.lineageChild': 'child',
      'pipeline.lineageChildHint': 'Recruited child session under the pipeline root',
      'pipeline.lineageAssigned': 'assigned',
      'pipeline.lineageAssignedHint': 'Assigned existing session (not a recruit child)',
      'pipeline.deliverySummaryLabel': 'Last delivery',
      'pipeline.resumeFromVerdict': '+ Continue EXECUTE (R{round})',
      'pipeline.sendbackResumeHint': 'Recruit the next EXECUTE round with unread send-back messages and a round-tagged title; never adds advance',
      'pipeline.memberState.retired': 'retired',
      'pipeline.memberState.idle': 'idle',
      'pipeline.memberState.running': 'running',
      'pipeline.memberState.waiting': 'waiting',
      'pipeline.goalPlaceholder': 'Goal · type an instruction for ORCHESTRATE…',
      'pipeline.deliverAll': 'Deliver all ({count})',
      'pipeline.memberMenuHint': 'Add member: assign or recruit',
      'pipeline.pipe': 'Pipe',
      'pipeline.pipeEmpty': 'No messages between stages yet',
      'pipeline.undelivered': '{count} undelivered',
      'pipeline.deliver': 'Deliver',
      'pipeline.toolActive': 'Active tool calls',
      'pipeline.toolServers': 'MCP / sandbox',
      'pipeline.noTools': 'No tool activity',
      'pipeline.probe': 'Probe',
      'pipeline.restart': 'Restart',
      'pipeline.probed': 'MCP server probed',
      'pipeline.restarted': 'MCP server restarted',
      'pipeline.artifacts': 'Artifacts',
      'pipeline.noArtifacts': 'No artifacts',
      'pipeline.artifactDraft': 'draft v{version}',
      'pipeline.artifactCommitted': 'committed v{version}',
      'pipeline.commit': 'Commit',
      'pipeline.committed': 'Committed from the human lane',
      'pipeline.pendingDecisions': 'Pending decisions',
      'pipeline.activePipelines': 'Active pipelines',
      'pipeline.archivedPipelines': 'Archived pipelines',
      'pipeline.readOnly': 'read-only archive',
      'pipeline.pendingCount': '{count} pending',
      'pipeline.lastVerdict': 'last verdict: {verdict} · {age}',
      'pipeline.lastArtifact': 'last artifact: {title} v{version} · {age}',
      'pipeline.closeDrawer': 'Close',
      'pipeline.selectSession': 'Choose a session',
      'pipeline.noSession': 'No live session in this stage',
      'pipeline.advanced': 'Advance sent',
      'pipeline.provided': 'Info sent',
      'pipeline.assigned': 'Session assigned',
      'pipeline.released': 'Session removed',
      'pipeline.stageLabel': 'Stage',
      'pipeline.stage.state.idle': 'idle',
      'pipeline.stage.state.running': 'running',
      'pipeline.stage.state.waiting': 'waiting',
      'pipeline.stage.state.done': 'done',
      'pipeline.stage.state.cold': 'cold',
      'pipeline.chatHint': 'Chat stays above; each stage only advances, provides info, or answers.',
      'pipeline.contract': 'Contract',
      'pipeline.contractHint': 'Appended to every advance prompt as [stage contract].',
      'pipeline.contractInput': 'Input',
      'pipeline.contractOutput': 'Output',
      'pipeline.contractAcceptance': 'Acceptance',
      'pipeline.contractClear': 'Clear',
      'pipeline.contractSaved': 'Contract saved',
      'pipeline.verdictLabel': 'Verdict',
      'pipeline.verdictPass': 'passed',
      'pipeline.verdictSendBack': 'sent back',
      'pipeline.verdictRound': 'round {count}',
      'pipeline.artifactNew': 'New artifact',
      'pipeline.artifactTitle': 'Artifact title',
      'pipeline.artifactContent': 'Artifact content',
      'pipeline.artifactSaved': 'Artifact saved',
      'pipeline.edit': 'Edit',
      'pipeline.save': 'Save',
      'pipeline.clear': 'Clear',
      'pipeline.gatePass': 'Approve',
      'pipeline.gateSendBack': 'Send back',
      'pipeline.pipePass': 'validation passed',
      'pipeline.pipeSendBack': 'validation failed: revise the deliverable',
      'pipeline.provideDeliver': 'deliver now',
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
      'tools.offline': 'The ontos bus is unreachable.',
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
      'tools.decisionQueue': 'Pending decisions',
      'tools.decisionTool': 'Approval',
      'tools.decisionQuestion': 'Question',
      'tools.decisionOpen': 'Open',
      'tools.waitingFor': 'waiting {age}',
      'tools.approveEmpty': 'Nothing is waiting on you right now.',
      'tools.recentDecisions': 'Recent decisions',
      'tools.outcome.allowed': 'allowed',
      'tools.outcome.rejected': 'rejected',
      'tools.outcome.cancelled': 'cancelled',
      'tools.outcome.answered': 'answered',
      'tools.outcome.unavailable': 'unavailable',
      'tools.questionIndex': '{index}/{total}',
      'tools.questionCount': '{count} questions',
      'tools.remainingQuestions': '{count} left',
      'tools.cardActivityWaiting': 'waiting for your decision · {age}',
      'tools.clickToAnswer': 'click an option to answer',
      'tools.pickFirst': 'select or type an answer first',
      'tools.cancelConfirm': 'confirm cancel',
      'tools.offlineReason': 'ontos bus unreachable: {error}',
      'tools.decidedHere': 'decided here (the conversation card was closed)',
      'tools.hiddenArchived': '{count} archived session(s) hidden',
      'mention.section.add': 'Add',
      'mention.section.commands': 'Commands',
      'mention.section.files': 'Files & folders',
      'mention.section.subagents': 'Subagents',
      'mention.section.sessions': 'Sessions',
      'mention.group.command': 'Commands',
      'mention.group.skill': 'Skills',
      'mention.userOnly': 'user-only',
      'mention.noCwd': '(no cwd)',
      'mention.loading': 'Loading…',
      'mention.listAria': 'Trigger suggestions',
      'mention.crumbRoot': 'Workspace',
      'mention.crumbsAria': 'Folder navigation',
      'mention.drillHint': 'Browse folder',
      'mention.drillKey': 'Tab',
      'mention.drillAria': 'Browse folder',
      'mention.time.now': 'now',
      'mention.time.minutes': '{n}min',
      'mention.time.hours': '{n}h',
      'mention.time.days': '{n}d',
      'mention.time.months': '{n}mo',
      'mention.time.years': '{n}y',
      'mention.cmd.goal.label': 'Goal',
      'mention.cmd.goal.description': 'Set or view the goal for a long-running task',
      'mention.cmd.goal.token': 'goal',
      'mention.cmd.plan.label': 'Plan',
      'mention.cmd.plan.description': 'Enter or leave plan mode',
      'mention.cmd.plan.token': 'plan',
      'mention.cmd.feedback.label': 'Feedback',
      'mention.cmd.feedback.description': 'Record feedback about this session',
      'mention.cmd.feedback.token': 'feedback',
      'mention.cmd.compact.label': 'Compact',
      'mention.cmd.compact.description': 'Compact older conversation history',
      'mention.cmd.compact.token': 'compact',
      'mention.cmd.permission.label': 'Permission',
      'mention.cmd.permission.description': 'Switch the permission preset (sandbox mode + approval policy)',
      'mention.cmd.permission.token': 'permission',
      'mention.cmd.export.label': 'Export',
      'mention.cmd.export.description': 'Download this Session log as a ZIP archive',
      'mention.cmd.export.token': 'export',
      'mention.hint.goal': 'describe the objective for a long-running task',
      'mention.hint.plan': 'describe your task to generate plan',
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

      'tools.decisions': '{count} decisions',
      'panel.openTools': 'Tools',
      'panel.noLayout': 'the panel layout service is unavailable',
      'panel.detailClose': 'Close detail',

      // Workspace board (level 1 of the two-level panel).
      "board.title": "Workspace board",
      "board.goal": "Goal",
      "board.conflict": "Merge conflict",
      "board.taskLanes": "Task lanes",
      "board.taskDetail": "Task detail",
      "board.workspace": "Workspace",
      "board.newTask": "New task",
      "board.create": "Create task",
      "board.creating": "Creating…",
      "board.cancel": "Cancel",
      "board.save": "Save",
      "board.saving": "Saving…",
      "board.settings": "Settings",
      "board.titlePlaceholder": "Task title",
      "board.goalPlaceholder": "Goal — what must be true when this task is done",
      "board.priority": "Priority",
      "board.dependsOn": "Depends on",
      "board.template": "Template",
      "board.mode": "Mode",
      "board.inherit": "Inherit",
      "board.autopilot": "Autopilot",
      "board.wip": "WIP",
      "board.wipLimit": "WIP limit",
      "board.budgetCost": "Cost budget",
      "board.budgetTokens": "Fresh token budget",
      "board.budgetSummary": "Budget",
      "board.pauseAll": "Pause all",
      "board.resumeAll": "Resume all",
      "board.stopAll": "Emergency stop",
      "board.stopConfirm": "Confirm stop",
      "board.promote": "Promote ready",
      "board.gantt": "Gantt",
      "board.ganttPlanned": "Gantt view is planned for Phase 2",
      "board.pausedBanner": "Board is paused: {reason}",
      "board.emergencyBanner": "Emergency stop is active: {reason}",
      "board.budgetExceeded": "Workspace budget is exhausted — raise it or reset usage before starting more tasks.",
      "board.loading": "Loading workspace board…",
      "board.offline": "Workspace board is unavailable: {message}",
      "board.noBoards": "No workspaces are registered yet.",
      "board.start": "Start task",
      "board.accept": "Accept & merge",
      "board.archive": "Archive",
      "board.terminate": "Terminate",
      "board.delete": "Delete",
      "board.details": "Details",
      "board.legacy": "Legacy",
      "board.merged": "Merged",
      "board.queuedWip": "Queued · WIP limit",
      "board.queuedPaused": "Queued · paused",
      "board.queuedBudget": "Queued · budget",
      "board.queuedDeadline": "Queued · deadline missed",
      "board.deadline": "Deadline",
      "board.timeout": "Timeout",
      "board.dueAt": "Due",
      "board.overdue": "Overdue",
      "board.timedOut": "Timed out",
      "board.deadlineMissed": "Deadline missed",
      "board.timePolicy": "Time policy",
      "board.defaultTimeoutMs": "Default task timeout (ms)",
      "board.defaultDeadlineAt": "Default task deadline (ISO)",
      "board.boardDeadlineAt": "Workspace autopilot deadline (ISO)",
      "board.pauseOnTimeout": "Pause board when a task times out",
      "board.timePausedBanner": "Time limit paused the board: {reason}. Extend deadlines/timeouts or archive overdue tasks, then resume.",
      "board.taskTimeoutMs": "Task timeout (ms)",
      "board.taskDeadlineAt": "Task deadline (ISO, optional)",
      "board.ganttDeadline": "Deadline",
      "board.ganttOverdue": "Overdue",
      "board.created": "Task created.",
      "board.accepted": "Task accepted and merged.",
      "board.archived": "Task archived.",
      "board.terminated": "Task terminated.",
      "board.deleted": "Task deleted.",
      "board.started": "Task started.",
      "board.result": "Result",
      "board.runFailed": "Run failed",
      "board.promoted": "Ready tasks promoted.",
      "board.configured": "Board settings saved.",
      "board.paused": "All tasks paused.",
      "board.resumed": "Tasks resumed.",
      "board.stopped": "Emergency stop engaged.",
      "board.saved": "Saved.",
      "board.errorPrefix": "Action failed: {message}",
      "board.titleAndGoal": "Title and goal are required.",
      "board.noGoal": "No goal recorded",
      "board.deps": "Dependencies",
      "board.lock": "Lock",
      "board.unlock": "Unlock",
      "board.upstream": "Upstream",
      "board.downstream": "Downstream",
      "board.contract": "VALIDATE contract",
      "board.worktree": "Worktree",
      "board.branch": "Branch",
      "board.sharedFallback": "shared workspace (no worktree)",
      "board.createdBy": "Created by",
      "board.verdictPass": "Validation passed",
      "board.verdictFail": "Validation failed",
      "board.col.backlog": "Backlog",
      "board.col.ready_queued": "Ready / queued",
      "board.col.running": "Running",
      "board.col.validating": "Validating",
      "board.col.human_review": "Human review",
      "board.col.archived": "Archived",
      "board.viewLanes": "Lanes",
      "board.viewGantt": "Gantt",
      "board.viewbar": "Board views",
      "board.orchestrator": "Meta-Orchestrator",
      "board.orchestratorOpen": "Orchestrator",
      "board.orchestratorClose": "Close orchestrator",
      "board.orchestratorGoal": "Goal for the orchestrator",
      "board.orchestratorGoalPlaceholder": "Describe the outcome; the orchestrator decomposes it into task cards, dependencies and handoff contracts.",
      "board.orchestratorSubmit": "Send to orchestrator",
      "board.orchestratorSubmitting": "Sending…",
      "board.orchestratorIdle": "No goal has been dispatched from this drawer yet.",
      "board.orchestratorUnbound": "No orchestrator session is bound yet. Send a goal to bind one.",
      "board.orchestratorModel": "Orchestrator model",
      "board.orchestratorInherit": "Inherit from model routing",
      "board.orchestratorProvider": "Provider",
      "board.orchestratorModelId": "Model",
      "board.orchestratorReasoning": "Reasoning effort",
      "board.orchestratorPickModel": "Select a catalog model",
      "board.orchestratorModelDefault": "Model default",
      "board.orchestratorCustom": "custom route",
      "board.orchestratorCatalogEmpty": "No model catalog available; the route falls back to model routing.",
      "board.orchestratorRoute": "Route: {provider}/{model} ({source})",
      "board.orchestratorStatus": "Orchestrator: {status}",
      "board.orchestratorSession": "Session",
      "board.orchestratorEvents": "Orchestrator events",
      "board.orchestratorNoEvents": "No events recorded yet.",
      "board.orchestratorEvent": "{kind}: {message}",
      "board.orchestratorSuggestion": "Suggestion: {suggestion}",
      "board.plan": "Orchestrator plan",
      "board.planPending": "Orchestrator plan awaiting approval: {tasks} task cards · {edges} dependencies",
      "board.planPlanning": "Orchestrator is decomposing the goal…",
      "board.planApproved": "Plan approved: {tasks} task cards · {edges} dependencies",
      "board.planAutoStarted": "Autopilot started the plan: {tasks} task cards · {edges} dependencies",
      "board.planCompleted": "Plan finished: {tasks} task cards · {edges} dependencies",
      "board.planDismissed": "Plan dismissed by a human.",
      "board.planFailed": "Orchestrator failed: {message}",
      "board.planRetry": "Retry",
      "board.orchestratorError": "Error",
      "board.planRequested": "Goal sent to the orchestrator.",
      "board.planApprovedMsg": "Plan approved and started.",
      "board.planDismissedMsg": "Plan dismissed.",
      "board.approve": "Approve & start",
      "board.approving": "Approving…",
      "board.dismiss": "Dismiss",
      "board.dismissing": "Dismissing…",
      "board.planSummary": "Tasks {tasks} · Dependencies {edges} · Max parallelism {parallel} · Critical path {path}",
      "board.planRisks": "Risks",
      "board.planCritical": "Critical path",
      "board.planGateNote": "Meta-Orchestrator tasks start only after the plan is approved (or immediately under autopilot).",
      "board.goalLabel": "Goal",
      "board.noGoal": "No goal yet",
      "board.planningFor": "planning · {seconds}s",
      "board.planWaitingFor": "waiting for the plan · {seconds}s",
      "board.orchestratorPlanning": "Planning…",
      "board.orchestratorProgress": "The orchestrator is decomposing this goal; the board stays usable while the plan is prepared.",
      "board.orchestratorNeedGoal": "Enter a goal before sending it to the orchestrator.",
      "board.planCancel": "Cancel planning",
      "board.planCancelMsg": "Planning cancelled.",
      "board.planReplace": "Replace plan",
      "board.planReplaceHint": "A plan is already waiting; sending again replaces it.",
      "board.openGoalSession": "Open goal session",
      "board.orchestratorPickHint": "Takes effect on the next dispatch.",
      "board.orchestratorPickDirty": "Unsaved change",
      "board.openGoalSessionHint": "Dive into the pipeline that is working on this goal, even before any task starts.",
      "board.planOpenGoal": "Open goal",
      "board.planGoal": "Plan goal",
      "board.timeout": "The host did not answer within {seconds}s; retry.",
      "board.criticalPath": "Critical path: {path}",
      "board.criticalPathEmpty": "none",
      "board.ganttEmpty": "No tasks to plot.",
      "board.ganttHint": "Drag a tail connector onto another task row to link or unlink a dependency; click an arrow to edit its handoff contract.",
      "board.ganttZoom": "Time scale",
      "board.ganttCompact": "Compact",
      "board.ganttFine": "Fine",
      "board.ganttNow": "Now",
      "board.ganttLocate": "Locate now",
      "board.ganttCritical": "Highlight critical path",
      "board.ganttRows": "Gantt rows",
      "board.ganttTaskLabel": "Task",
      "board.ganttTimeline": "Timeline",
      "board.ganttTail": "Drag to connect {title}",
      "board.ganttEdgeHint": "Click to open the handoff contract",
      "board.ganttSlot": "Planned · level {level}",
      "board.ganttNoDeps": "No dependency contracts",
      "board.ganttDependsOn": "After: {tasks}",
      "board.ganttCriticalBadge": "critical",
      "board.stageOrchestrate": "Orchestrate",
      "board.stageExecute": "Execute",
      "board.stageValidate": "Validate",
      "board.stageHuman": "Human",
      "board.stageArchived": "Archived",
      "board.handoff": "Handoff contract",
      "board.handoffDeliverables": "Deliverables (one per line)",
      "board.handoffInterface": "Interface spec",
      "board.handoffVerify": "Verify criteria (one per line)",
      "board.handoffLock": "Lock contract",
      "board.handoffUnlock": "Unlock contract",
      "board.handoffSave": "Save contract",
      "board.handoffSaving": "Saving…",
      "board.handoffSaved": "Handoff contract saved.",
      "board.handoffLocked": "Locked by {by}",
      "board.handoffUnlocked": "Unlocked — editable by the orchestrator or a human",
      "board.contractClose": "Close contract",
      "board.contractDelete": "Delete dependency",
      "board.contractDeleted": "Dependency edge deleted.",
      "board.contractFrom": "From",
      "board.contractTo": "To",
      "board.ganttLinked": "Dependency edge created.",
      "board.ganttUnlinked": "Dependency edge removed.",
      "board.searchPlaceholder": "Search tasks… (/)",
      "board.searchLabel": "Search tasks",
      "board.searchCount": "{shown} of {total} tasks",
      "board.searchClear": "Clear search",
      "board.searchNoMatch": "No tasks match “{query}”. Clear the search to see all tasks.",
      "board.confirmDelete": "Confirm delete?",
      "board.confirmDeleteHint": "Click again to delete; press Esc to cancel.",
      "board.confirmDeleteEdge": "Confirm delete edge?",
      "palette.open": "Quick jump",
      "palette.title": "Quick jump",
      "palette.placeholder": "Jump to a view, workspace or task…",
      "palette.views": "Views",
      "palette.workspaces": "Workspaces",
      "palette.tasks": "Tasks",
      "palette.empty": "Nothing matches that search.",
      "palette.loading": "Loading workspaces and tasks…",
      "palette.hint": "↑↓ navigate · Enter open · Esc close · Ctrl/⌘ K toggle",
      "palette.viewBoardHint": "Task lanes, Gantt and meta-orchestrator",
      "palette.viewPipelineHint": "Five-stage task pipeline and transcripts",
      "palette.kbd": "Ctrl/⌘ K",
      "palette.workspaceHint": "Workspace · {id}",
      "palette.taskHint": "{column} · {workspace}",
      "board.noCap": "no cap",
      "board.idle": "Idle",
      "board.untitled": "Untitled task",
      "board.unpriced": "Unpriced",
      "board.freshUsed": "{tokens} new",
      "board.wipShort": "Concurrency {used}/{limit}",
      "board.budgetTip": "Spent / cap · click for cost and budget details",
      "board.budgetDrawerTitle": "Workspace cost & budget",
      "board.spent": "Spent",
      "board.costCap": "Cost cap",
      "board.tokenCap": "Fresh token cap",
      "board.budgetDrawerHint": "Set caps to bound spend; 0 means no cap.",
      "board.partialUnpriced": "Some routes are unpriced; cost is marked *.",
      "board.allUnpricedHint": "All participating routes are unpriced; cost cannot be estimated.",
      "board.defaultsInherited": "Inherited defaults",
      "board.budgetSaved": "Budget updated.",
      "board.orchestratorModelSaved": "Orchestrator model updated.",
      "board.close": "Close",
      "board.moreActions": "More actions",
      "board.confirmArchive": "Confirm archive",
      "board.confirmTerminate": "Confirm terminate",
      "board.confirmDeleteTask": "Confirm delete task",
      "board.confirmActionHint": "Click the same action again to confirm; Esc cancels.",
      "board.activeMembers": "{count} active",
      "board.activeCount": "{count} active",
      "board.retired": "Retired",
      "board.waitingMerge": "Waiting for “{title}” to merge",
      "board.waitingDeps": "Waiting for dependencies to merge",
      "board.noIsolation": "No isolation",
      "board.legacyBadge": "Legacy",
      "board.dependencyCount": "Dep {count}",
      "board.blockingCount": "Blocks {count}",
      "board.openConflict": "View conflicts",
      "board.openConflictFiles": "View conflicts ({count} files)",
      "board.spendFresh": "fresh {tokens}",
      "board.spendCacheRead": "cacheRead {tokens}",
      "board.spendLegacy": "legacy {tokens}",
      "board.dragPortHint": "Drag to another task to create a dependency",
      "board.conflictDrawerTitle": "Merge conflicts",
      "board.conflictDrawerHint": "Resolve these files in the task worktree before accepting.",
      "board.conflictNone": "No conflict files reported.",
      "board.emptyBacklog": "No queued tasks",
      "board.emptyRunning": "No task running",
      "board.emptyValidating": "Nothing validating",
      "board.emptyHuman": "No review waiting",
      "board.emptyArchived": "Archived tasks appear here",
      "board.foldArchived": "Collapse archived",
      "board.unfoldArchived": "Expand archived",
      "board.readyGroup": "Ready queue · {count}",
      "board.draftDrawerTitle": "Draft task",
      "board.draftDrawerHint": "Edit goal, template, dependencies and handoff contracts before starting.",
      "board.draftDeps": "Dependencies",
      "board.draftNoDeps": "No dependencies",
      "board.draftContracts": "Handoff contracts",
      "board.draftNoContracts": "No handoff contract",
      "board.draftEditContract": "Edit contract",
      "board.draftStart": "Start now",
      "board.draftSave": "Save changes",
      "board.draftSaving": "Saving…",
      "board.draftSaved": "Task draft saved.",
      "board.draftClose": "Close draft",
      "pipeline.backBoard": "← {title} board",
      "pipeline.backBoardHint": "Back to workspace board (restores view and filters)",
    }
    const zh = {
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
      'console.hint': 'ontos 控制台：输入脚本后按「执行」或回车。试试：status',
      'panel.title': 'ontos',
      'panel.open': '打开 ontos 面板',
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
      'pipeline.title': '五阶段管道',
      'pipeline.goal': '目标',
      'pipeline.noGoal': '未设置目标',
      'pipeline.budget': '预算',
      'pipeline.budgetTurns': '{used}/{max} 回合',
      'pipeline.budgetUnlimited': '无上限',
      'pipeline.budgetTerminate': '超限终止',
      'pipeline.workspaceAll': '全部工作区',
      'pipeline.workspaceUnassigned': '未归属工作区',
      'pipeline.untitledSession': '未命名会话',
      'pipeline.navSearchPlaceholder': '搜索标题、短 ID、工作区…',
      'pipeline.navActiveGroup': '活跃与待处理',
      'pipeline.navIdleGroup': '空闲会话',
      'pipeline.navNoMatch': '没有匹配的管道',
      'pipeline.navSearchClear': '清除搜索',
      'pipeline.templateInit': '模板初始化',
      'pipeline.templateHint': '为空管道填入目标、EXECUTE/VALIDATE 契约与 20 回合预算',
      'pipeline.templateBusy': '初始化中…',
      'pipeline.templateApplied': '模板已应用',
      'pipeline.template.code': '功能开发',
      'pipeline.template.bugfix': '缺陷排查与修复',
      'pipeline.template.research': '调研与文档',
      'pipeline.relayValidate': '送去验证',
      'pipeline.relayHint': '一次完成：记录交接消息 + 必要时招募验证体 + 推进 VALIDATE',
      'pipeline.relaySummary': 'EXECUTE 已完成一轮，请验证最近产出并给出判定。',
      'pipeline.relaySent': '交接消息已投递',
      'pipeline.cardDigestTools': '{count} 次调用',
      'pipeline.cardDigestTokens': '{tokens} tok',
      'pipeline.cruiseOff': '巡航关',
      'pipeline.cruiseOn': '巡航 {used}/{max}',
      'pipeline.cruiseToggled': '巡航已切换',
      'pipeline.cruiseHint': '有界半自动：EXECUTE→VALIDATE 自动接力 + 自动打回，受上限约束并在人工/R2/通过/预算处停下',
      'pipeline.cruiseStopped': '巡航已停止：{reason}',
      'pipeline.stop': '急停',
      'pipeline.stopConfirm': '确认急停',
      'pipeline.stopHint': '急停：终止管道并中断所有 live 成员的运行中回合',
      'pipeline.stopped': '管道已急停，运行中回合已中断',
      'pipeline.laneWidthHint': '在意图加权与等宽泳道之间切换',
      'pipeline.laneEqual': '等宽',
      'pipeline.laneWeights': '加权宽',
      'pipeline.motionFull': '动效：完整',
      'pipeline.motionReduced': '动效：精简',
      'pipeline.motionHint': '切换光学动效层（系统减少动效偏好仍然优先）',
      'pipeline.cardRole': '执行体',
      'pipeline.taskBar': '活跃任务',
      'pipeline.notifyTitle': 'ontos 需要你',
      'pipeline.notifyBody': '有管道在等待人工决策或已阻塞。',
      'pipeline.notifyHint': '允许对需要人工介入的管道发送桌面通知',
      'pipeline.notifyEnable': '开启通知',
      'tools.dockUpgrade': '转入泳道',
      'tools.dockUpgradeHint': '把这个对话初始化为管道并打开面板',
      'tools.dockUpgradeNoSession': '没有可升级的聚焦会话',
      'tools.dockUpgraded': '管道已初始化',
      'pipeline.sessionCapsules': '顶层会话',
      'pipeline.inspectorLive': '实时',
      'pipeline.inspectorReadOnly': '只读回放',
      'pipeline.inspectorReadOnlyHint': '该子会话已结束，以只读模式展示持久化对话记录。',
      'pipeline.inspectorRefresh': '重新加载对话',
      'pipeline.inspectorLoadOlder': '加载更早',
      'pipeline.inspectorLoading': '正在加载对话…',
      'pipeline.inspectorUser': '用户',
      'pipeline.inspectorAssistant': '助手',
      'pipeline.inspectorToolCall': '工具调用',
      'pipeline.inspectorToolResult': '工具结果',
      'pipeline.inspectorReasoning': '思考过程',
      'pipeline.inspectorClose': '关闭检视',
      'pipeline.inspectorState': '状态',
      'pipeline.inspectorModel': '模型',
      'pipeline.inspectorCwd': '目录',
      'pipeline.inspectorMeters': '用量',
      'pipeline.inspectorPromptHint': '给该会话排队一条指令',
      'pipeline.inspectorSend': '发送',
      'pipeline.inspectorSent': '指令已入队',
      'pipeline.inspectorNoEvents': '该会话还没有事件',
      'pipeline.inspectorContent': '内容',
      'pipeline.inspectorNoContent': '暂无内容',
      'pipeline.inspectorSession': '会话',
      'pipeline.inspectorPhase': '阶段',
      'pipeline.inspectorAge': '时间',
      'pipeline.inspectorRedacted': '工具入参已被 Host 事件桥脱敏；打开会话可查看完整日志。',
      'pipeline.inspectorOpenSession': '打开会话',
      'pipeline.inspectorOpen': '打开检视',
      'pipeline.toolsShared': '共享',
      'pipeline.toolsSharedHint': '全管道共享的运行时观测列，不是交接阶段。',
      'pipeline.pipeSend': '发送',
      'pipeline.pipeSendHint': '记录并注入一条跨阶段消息',
      'pipeline.cardTokens': '{tokens} tok',
      'pipeline.cardCalls': '{count} 次调用',
      'pipeline.cardInspect': '在 dock 中打开',
      'pipeline.retired': '已结束',
      'pipeline.pendingZone': '待决',
      'pipeline.workspaceActivity': '{running} 运行 · {waiting} 等待',
      'pipeline.budgetTokens': '{used}/{max} tok',
      'pipeline.budgetTokensUsed': '{used} tok',
      'pipeline.budgetTokensNoCap': '{used} tok · 未设上限',
      'pipeline.budgetFreshTokens': '{used}/{max} 新增',
      'pipeline.budgetFreshNoCap': '{used} 新增 tok',
      'pipeline.budgetCacheRead': '{tokens} 缓存读',
      'pipeline.costUnpriced': '未定价',
      'pipeline.legacyHint': '升级前旧管道只有聚合总账、没有 input/cache 分桶；这部分不计入新增 Token/金额压力，只能由升级后的新用量补齐分项。',
      'pipeline.legacyTokens': '旧账 {tokens}（未分桶）',
      'pipeline.budgetCost': '{cost} {currency}',
      'pipeline.costIncompleteHint': '该管道有未定价模型，金额账目不完整（标 *）；Token 计量是精确的。',
      'pipeline.budgetBreakdown': '明细',
      'pipeline.budgetBreakdownHint': '展开查看分阶段、分模型的新增/缓存 Token 与成本',
      'pipeline.budgetBreakdownStages': '分阶段（新增 · 缓存 · 成本）',
      'pipeline.budgetBreakdownModels': '分模型',
      'pipeline.modelPolicy': '模型策略',
      'pipeline.modelPolicyHint': '单管道阶段/角色模型覆写；优先级：recruit 显式 > 管道策略 > profile 矩阵 > 父会话',
      'pipeline.modelPolicySaved': '模型策略已保存',
      'pipeline.modelPolicyCleared': '模型策略已清除',
      'pipeline.modelPolicyNone': '无管道级路由覆写',
      'pipeline.modelRole': '角色',
      'pipeline.modelRoleHint': '角色，如 default/coding/frontend/art',
      'pipeline.modelProvider': '服务商',
      'pipeline.modelProviderHint': 'provider id',
      'pipeline.modelName': '模型',
      'pipeline.modelNameHint': 'model id',
      'pipeline.modelPolicyFrozen': '冻结要求',
      'pipeline.modelPolicyFrozenEmpty': '无额外下限',
      'pipeline.modelPolicyFrozenOrchestrate': 'ORCHESTRATE 沿用发起会话；要求冻结于 EXECUTE/VALIDATE',
      'pipeline.modelPolicyNotInCatalog': '不在能力目录中；无法校验资格',
      'pipeline.modelPolicyEligibleShort': '满足',
      'pipeline.modelPolicyFrozenNone': '尚未冻结；启动时写入',
      'pipeline.modelCatalog': '模型能力目录',
      'pipeline.modelCatalogHint': '多模态 · 图片/语音/音频/视频 · 等级 0–5；点选填入策略',
      'pipeline.modelCatalogColRoute': '模型',
      'pipeline.modelCatalogColCaps': '能力',
      'pipeline.modelCatalogColEligibility': '资格',
      'pipeline.modelCatalogEmpty': '当前 profile 未配置模型能力路由',
      'pipeline.modelPolicyEligibility': '资格检查',
      'pipeline.modelPolicyEligible': '满足 {stage} 冻结要求',
      'pipeline.modelPolicyMissing': '缺少：{missing}',
      'pipeline.modelPolicyPickModel': '选择目录模型以检查资格',
      'pipeline.modelMultimodal': '多模态',
      'pipeline.modelMultimodalShort': '多模',
      'pipeline.modelTextOnly': '纯文本',
      'pipeline.modelModalUnknown': '未分类',
      'pipeline.capability.image': '图片',
      'pipeline.capability.voice': '语音',
      'pipeline.capability.audio': '音频',
      'pipeline.capability.video': '视频',
      'pipeline.capabilityShort.image': '图',
      'pipeline.capabilityShort.voice': '语',
      'pipeline.capabilityShort.audio': '音',
      'pipeline.capabilityShort.video': '视',
      'pipeline.grade.coding': '编码',
      'pipeline.grade.reasoning': '推理',
      'pipeline.grade.aesthetic': '审美',
      'pipeline.grade.writing': '写作',
      'pipeline.grade.planning': '规划',
      'pipeline.grade.toolUse': '工具',
      'pipeline.gradeShort.coding': '编',
      'pipeline.gradeShort.reasoning': '推',
      'pipeline.gradeShort.aesthetic': '审',
      'pipeline.gradeShort.writing': '写',
      'pipeline.gradeShort.planning': '规',
      'pipeline.gradeShort.toolUse': '工',
      'pipeline.routeSource.pipeline-policy': '阶段策略',
      'pipeline.routeSource.profile': 'Profile 矩阵',
      'pipeline.routeSource.recruit': '招募',
      'pipeline.routeSource.inherit': '继承',
      'pipeline.routeSource.manual': '手动',
      'pipeline.budgetTools': '{used}/{max} 次调用',
      'pipeline.overflow': '环 {evicted} 淘汰 / {rejected} 拒绝',
      'pipeline.policyPreset': '预设：{preset}',
      'pipeline.policyEdit': '预设',
      'pipeline.policyPlaceholder': 'agent preset id',
      'pipeline.policySave': '保存',
      'pipeline.policyClear': '清除',
      'pipeline.policySaved': 'VALIDATE 预设已保存',
      'pipeline.policyCleared': 'VALIDATE 预设已清除',
      'pipeline.policyHint': '由 set_policy 固定的阶段执行策略（用于招募）。',
      'pipeline.advanceRetry': '推进被拒绝，正在重试（第 {count} 次）。',
      'pipeline.members': '成员',
      'pipeline.assignHint': '把 live 会话加入该阶段',
      'pipeline.emptyHint': '子智能体会自动挂载，或点上方添加。',
      'pipeline.pause': '暂停',
      'pipeline.resume': '恢复',
      'pipeline.paused': '已暂停',
      'pipeline.pausedOk': '管道已暂停',
      'pipeline.resumed': '管道已恢复',
      'pipeline.advanceCount': '推进 ({count})',
      'pipeline.advanceBlocked': '没有可推进的 live 空闲成员',
      'pipeline.advanceHint': '推进 {count} 个 live 空闲成员',
      'pipeline.breakdownRun': '{count} 运行',
      'pipeline.breakdownIdle': '{count} 空闲',
      'pipeline.breakdownWaiting': '{count} 等待',
      'pipeline.stageWaiting': '等待',
      'pipeline.laneUndelivered': '未投递 {count}',
      'pipeline.contractEmpty': '+ 添加阶段契约',
      'pipeline.gateLabel': '验证门禁',
      'pipeline.gateAuto': '自动推进',
      'pipeline.gateNeedMember': '分配验证会话后可记录判定',
      'pipeline.budgetEdit': '编辑回合预算',
      'pipeline.toolsEmpty': '未接入服务 · 无运行中调用',
      'pipeline.toolServersEmpty': '未接入 MCP / Sandbox 服务',
      'pipeline.recentCalls': '最近调用',
      'pipeline.thisRound': '本轮',
      'pipeline.policyNone': '预设：未设置',
      'pipeline.lastVerdictLabel': '最近判定',
      'pipeline.runningCalls': '运行中调用',
      'pipeline.noRunningCalls': '没有运行中的调用',
      'pipeline.recentHistory': '历史调用',
      'pipeline.healthLabel': '健康',
      'pipeline.health.ok': '正常',
      'pipeline.health.blocked': '阻塞',
      'pipeline.health.attention': '注意',
      'pipeline.health.terminated': '已终止',
      'pipeline.artifactHistory': '版本历史',
      'pipeline.pipeIn': '收 {count}',
      'pipeline.pipeExpand': '全部 {count}',
      'pipeline.pipeCollapse': '最近',
      'pipeline.pipeOut': '发 {count}',
      'pipeline.lastAdvance': '最近推进 {age}',
      'pipeline.terminate': '终止',
      'pipeline.terminateConfirm': '确认终止',
      'pipeline.terminated': '已终止',
      'pipeline.stage.orchestrate': '编排',
      'pipeline.stage.execute': '执行',
      'pipeline.stage.tools': '工具',
      'pipeline.stage.validate': '验证',
      'pipeline.stage.human': '人工',
      'pipeline.stage.hint.orchestrate': '意图 · 规划 · 路由 · 汇总',
      'pipeline.stage.hint.execute': '隔离上下文中生产交付物',
      'pipeline.stage.hint.tools': '确定性外部交互',
      'pipeline.stage.hint.validate': '独立校验与放行门',
      'pipeline.stage.hint.human': '审批 · 工件 · 提交',
      'pipeline.empty.orchestrate': '未分配编排会话',
      'pipeline.empty.execute': '未分配执行会话',
      'pipeline.empty.validate': '未分配验证会话',
      'pipeline.assign': '分配',
      'pipeline.release': '移出',
      'pipeline.advance': '推进',
      'pipeline.recruit': '派新成员',
      'pipeline.recruitHint': '该阶段没有 live 成员：按契约与未读消息派生一个新的子智能体',
      'pipeline.recruited': '已派新阶段成员',
      'pipeline.provide': '提供信息',
      'pipeline.send': '发送',
      'pipeline.from': '来自',
      'pipeline.to': '发往',
      'pipeline.navHint': '切换工作区 / 管道',
      'pipeline.settingsHint': '显示偏好与危险动作',
      'pipeline.configHint': '管道配置',
      'pipeline.budgetClickHint': '打开完整预算账本',
      'pipeline.budgetTitle': '预算账本',
      'pipeline.configTitle': '管道配置',
      'pipeline.configSummary': '当前生效配置',
      'pipeline.configSummaryGoal': '目标',
      'pipeline.configSummaryGoalNone': '尚未设定目标',
      'pipeline.configSummaryTemplate': '模板',
      'pipeline.configSummaryTemplateNone': '未指定',
      'pipeline.configSummaryModels': '冻结模型要求',
      'pipeline.configSummaryModelsNone': '尚未冻结',
      'pipeline.configSummaryContracts': '阶段契约',
      'pipeline.configSummaryContractsCount': '已设 {count} 个',
      'pipeline.configSummaryPreset': 'VALIDATE 预设',
      'pipeline.configSummaryPresetNone': '未指定',
      'pipeline.freezeUnfrozen': '未冻结',
      'pipeline.freezeLaunch': '启动冻结',
      'pipeline.freezeLocked': '已锁定',
      'pipeline.freezeBadgeTitle': '模型要求快照状态：{state}',
      'pipeline.configTabs': '阶段契约',
      'pipeline.configContractPanel': '契约详情',
      'pipeline.configContractEdit': '编辑契约',
      'pipeline.configContractEmpty': '该阶段尚未设置契约。',
      'pipeline.configContractToolsNone': '未显式限制工具',
      'pipeline.configUndoContract': '契约已清除。',
      'pipeline.configUndoPreset': 'VALIDATE 预设已清除。',
      'pipeline.configUndoPolicy': '模型覆盖已清除。',
      'pipeline.contractReadTools': '读工具',
      'pipeline.contractWriteTools': '写工具',
      'pipeline.contractToolsHint': '用逗号分隔工具名；留空表示不额外限制。',
      'pipeline.contractReadToolsPlaceholder': 'read, search',
      'pipeline.contractWriteToolsPlaceholder': 'edit, bash',
      'pipeline.clearConfirm': '确认清除',
      'pipeline.clearCancel': '取消',
      'pipeline.clearConfirmHint': '将移除已保存的值，清除后仍可立即撤销。',
      'pipeline.undo': '撤销',
      'pipeline.undoDismiss': '忽略',
      'pipeline.undoRestored': '已恢复',
      'pipeline.modelPolicyEditing': '当前编辑：{stage}',
      'pipeline.modelPolicyPicked': '已填入待保存：{route}',
      'pipeline.modelPolicyApplyAll': '应用到全部阶段',
      'pipeline.modelPolicyGoalRequired': '请先设置管道目标，再保存模型策略。',
      'pipeline.modelPolicyCurrent': '当前覆盖',
      'pipeline.templatePreview': '变更预览',
      'pipeline.templatePreviewGoal': '目标',
      'pipeline.templatePreviewContracts': '阶段契约',
      'pipeline.templatePreviewBudget': '轮次预算',
      'pipeline.templatePreviewPreset': '验证预设',
      'pipeline.templatePreviewTools': '工具权限',
      'pipeline.templatePreviewToolsKeep': '保持现有工具权限不变',
      'pipeline.templatePreviewApply': '应用预设',
      'pipeline.templatePreviewDismiss': '收起',
      'pipeline.templatePreviewTurns': '{count} 轮',
      'pipeline.templatePreviewKept': '保持不变',
      'pipeline.templatePreviewContractsHint': '将写入 EXECUTE 与 VALIDATE 契约；现有工具权限保持不动。',
      'pipeline.pipeTitle': '消息总线',
      'pipeline.config': '配置',
      'pipeline.laneWidth': '泳道宽度',
      'pipeline.motion': '动效',
      'pipeline.cruiseOnShort': '巡航开',
      'pipeline.cruiseOffShort': '巡航',
      'pipeline.pauseShort': '暂停',
      'pipeline.resumeShort': '恢复',
      'pipeline.stopShort': '急停',
      'pipeline.validatePreset': 'VALIDATE 只读预设',
      'pipeline.budgetSaved': '预算已保存',
      'pipeline.pipeFilterAll': '全部消息',
      'pipeline.pipeFilterUndelivered': '仅未投递',
      'pipeline.pipeHint': '打开完整消息总线',
      'pipeline.budgetField.maxTurns': '回合上限',
      'pipeline.budgetField.maxTokens': '新增 Token 上限',
      'pipeline.budgetField.maxToolCalls': '工具调用上限',
      'pipeline.budgetField.maxCost': '金额上限',
      'pipeline.budgetField.turnsUsed': '已用回合',
      'pipeline.budgetField.freshTokensUsed': '新增 Token',
      'pipeline.budgetField.cacheReadTokensUsed': '缓存读',
      'pipeline.budgetField.cacheWriteTokensUsed': '缓存写',
      'pipeline.budgetField.toolCallsUsed': '工具调用',
      'pipeline.budgetField.costUsed': '金额',
      'pipeline.budgetField.legacyTokensUsed': '旧账总量',
      'pipeline.budgetField.pressure': '压力',
      'pipeline.memberBase.execute': '执行体',
      'pipeline.memberBase.validate': '只读验收',
      'pipeline.memberBase.orchestrate': '编排',
      'pipeline.blockerEmpty': '本列暂无成员 · 先派成员才能推进',
      'pipeline.blockerRetired': '成员全部已退役 · 需重新派成员',
      'pipeline.recruitCta': '派成员',
      'pipeline.recruitAgainCta': '重新派成员',
      'pipeline.diagnosisChainTitle': '执行链未建立',
      'pipeline.diagnosisChainBody': '「推进」只向本列已有存活成员发继续提示，不会自动派成员或驱动整条流水线。请先派执行体，或把目标发给编排。',
      'pipeline.diagnosisGoalSaved': '目标目前仅存档，未下发。',
      'pipeline.diagnosisNoGoal': '尚未配置目标。',
      'pipeline.recruitExecute': '派执行体',
      'pipeline.openOrchestrator': '查看编排',
      'pipeline.configureGoal': '配置',
      'pipeline.launchTitle': '启动流水线',
      'pipeline.launchGoalPlaceholder': '目标：这次要让泳池交付什么？',
      'pipeline.launchTemplateLabel': '模板',
      'pipeline.launchTemplate.coding': '编码',
      'pipeline.launchTemplate.frontend': '前端',
      'pipeline.launchTemplate.research': '调研',
      'pipeline.launchTemplateHint.coding': '可运行代码 + 测试通过，只读验证',
      'pipeline.launchTemplateHint.frontend': '界面/视觉实现 + 视觉能力只读验收',
      'pipeline.launchTemplateHint.research': '结构化结论 + 来源核验',
      'pipeline.launchOrchestrate': '启动流水线（编排拆解）',
      'pipeline.launchDirect': '启动流水线（直派执行体）',
      'pipeline.launchSwitchDirect': '切为直派执行',
      'pipeline.launchSwitchOrchestrate': '切为编排拆解',
      'pipeline.launchModeHint': '编排拆解由根会话拆任务；直派会直接招募一个执行体',
      'pipeline.launchNeeds': '要求',
      'pipeline.launchRequirements': '模型要求',
      'pipeline.launchRequirementsHint': '启动时冻结为最低要求；后续招募、派发、验证与模型切换都必须映射到满足要求的模型。',
      'pipeline.launchRequirementsDefault': '模板默认',
      'pipeline.launchModalities': '模态',
      'pipeline.launchModalitiesHint': '勾选模型必须具备的细分能力；是否多模态可单独要求',
      'pipeline.launchGrades': '等级下限',
      'pipeline.launchGradesHint': '0 = 不额外加码',
      'pipeline.launchGradeAny': '不限',
      'pipeline.launchTemplateDefaults': '模板默认：{summary}',
      'pipeline.launchTemplateDefaultsNone': '模板默认：无额外等级下限',
      'pipeline.launchRequirementsSummary': '要求：{detail}',
      'pipeline.launchNoExtraNeeds': '未指定额外下限；仍按模板默认执行',
      'pipeline.cardRequirement': '要求',
      'pipeline.cardRequirementHint': '冻结的模型要求：{detail} · 路由：{source}',
      'pipeline.launching': '启动中…',
      'pipeline.launchDone': '流水线已启动',
      'pipeline.resumeExecute': '+ 续派执行体',
      'pipeline.resumeExecuteWith': '+ 续派执行体（带入 {count} 条未投递）',
      'pipeline.resumeExecuteHint': '按当前契约 + 未投递消息一次性拉起执行体；成功后才标记已投递',
      'pipeline.resumeDone': '执行体已续派',
      'pipeline.lineageChild': '子代理',
      'pipeline.lineageChildHint': '由根会话 recruit 派生的子会话',
      'pipeline.lineageAssigned': '外挂',
      'pipeline.lineageAssignedHint': '手动分配的外挂会话，不是 recruit 子会话',
      'pipeline.deliverySummaryLabel': '末轮交付',
      'pipeline.resumeFromVerdict': '+ 按打回意见续派执行体 (R{round})',
      'pipeline.sendbackResumeHint': '带入未投递打回意见一次性续派下一轮执行体，名称带轮次；不叠加 advance',
      'pipeline.memberState.retired': '已退役',
      'pipeline.memberState.idle': '空闲',
      'pipeline.memberState.running': '运行中',
      'pipeline.memberState.waiting': '等待',
      'pipeline.goalPlaceholder': '目标 · 向编排发送指令…',
      'pipeline.deliverAll': '投递全部 ({count})',
      'pipeline.memberMenuHint': '新增成员：分配已有会话 / 派新成员',
      'pipeline.pipe': '信息管道',
      'pipeline.pipeEmpty': '阶段之间还没有消息',
      'pipeline.undelivered': '{count} 条未投递',
      'pipeline.deliver': '投递',
      'pipeline.toolActive': '活动工具调用',
      'pipeline.toolServers': 'MCP / 沙箱',
      'pipeline.noTools': '暂无工具活动',
      'pipeline.probe': '探测',
      'pipeline.restart': '重启',
      'pipeline.probed': 'MCP 探测完成',
      'pipeline.restarted': 'MCP 已重启',
      'pipeline.artifacts': '工件',
      'pipeline.noArtifacts': '暂无工件',
      'pipeline.artifactDraft': '草稿 v{version}',
      'pipeline.artifactCommitted': '已提交 v{version}',
      'pipeline.commit': '提交',
      'pipeline.committed': '已在人工泳道提交',
      'pipeline.pendingDecisions': '待决事项',
      'pipeline.activePipelines': '进行中的管道',
      'pipeline.archivedPipelines': '已归档管道',
      'pipeline.readOnly': '只读归档',
      'pipeline.pendingCount': '待决 {count}',
      'pipeline.lastVerdict': '最近判定：{verdict} · {age}',
      'pipeline.lastArtifact': '最近工件：{title} v{version} · {age}',
      'pipeline.closeDrawer': '关闭',
      'pipeline.selectSession': '选择会话',
      'pipeline.noSession': '该阶段没有在线会话',
      'pipeline.advanced': '已发送推进',
      'pipeline.provided': '信息已发送',
      'pipeline.assigned': '已分配会话',
      'pipeline.released': '已移出会话',
      'pipeline.stageLabel': '阶段',
      'pipeline.stage.state.idle': '空闲',
      'pipeline.stage.state.running': '运行中',
      'pipeline.stage.state.waiting': '等待',
      'pipeline.stage.state.done': '完成',
      'pipeline.stage.state.cold': '冷',
      'pipeline.chatHint': '聊天栏保留；每个阶段只推进、提供信息或回答。',
      'pipeline.contract': '阶段契约',
      'pipeline.contractHint': '会以 [stage contract] 追加到每次推进的 prompt。',
      'pipeline.contractInput': '输入',
      'pipeline.contractOutput': '产出',
      'pipeline.contractAcceptance': '验收',
      'pipeline.contractClear': '清除',
      'pipeline.contractSaved': '契约已保存',
      'pipeline.verdictLabel': '验证结果',
      'pipeline.verdictPass': '放行',
      'pipeline.verdictSendBack': '已打回',
      'pipeline.verdictRound': '第 {count} 轮',
      'pipeline.artifactNew': '新建工件',
      'pipeline.artifactTitle': '工件标题',
      'pipeline.artifactContent': '工件内容',
      'pipeline.artifactSaved': '工件已保存',
      'pipeline.edit': '编辑',
      'pipeline.save': '保存',
      'pipeline.clear': '清除',
      'pipeline.gatePass': '放行',
      'pipeline.gateSendBack': '打回',
      'pipeline.pipePass': '验证通过',
      'pipeline.pipeSendBack': '验证未通过：请修改交付物',
      'pipeline.provideDeliver': '立即投递',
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
      'tools.offline': 'ontos 总线不可达。',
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
      'tools.decisionQueue': '待决事项',
      'tools.decisionTool': '审批',
      'tools.decisionQuestion': '提问',
      'tools.decisionOpen': '查看',
      'tools.waitingFor': '已等待 {age}',
      'tools.approveEmpty': '当前没有待决事项。',
      'tools.recentDecisions': '最近决定',
      'tools.outcome.allowed': '已批准',
      'tools.outcome.rejected': '已拒绝',
      'tools.outcome.cancelled': '已撤销',
      'tools.outcome.answered': '已回答',
      'tools.outcome.unavailable': '不可用',
      'tools.questionIndex': '{index}/{total}',
      'tools.questionCount': '{count} 个问题',
      'tools.remainingQuestions': '还剩 {count} 题',
      'tools.cardActivityWaiting': '等待你的决定 · {age}',
      'tools.clickToAnswer': '点击选项即回答',
      'tools.pickFirst': '请先选择或输入答案',
      'tools.cancelConfirm': '确认取消',
      'tools.offlineReason': 'ontos 总线不可达：{error}',
      'tools.decidedHere': '已在此决定（会话卡片已关闭）',
      'tools.hiddenArchived': '已隐藏 {count} 个归档会话',
      'mention.section.add': '添加',
      'mention.section.commands': '指令',
      'mention.section.files': '文件与文件夹',
      'mention.section.subagents': '子智能体',
      'mention.section.sessions': '对话',
      'mention.group.command': '指令',
      'mention.group.skill': '技能',
      'mention.userOnly': '仅用户',
      'mention.noCwd': '（无工作目录）',
      'mention.loading': '正在加载…',
      'mention.listAria': '触发候选建议',
      'mention.crumbRoot': '工作区',
      'mention.crumbsAria': '目录导航',
      'mention.drillHint': '进入目录',
      'mention.drillKey': 'Tab',
      'mention.drillAria': '进入目录',
      'mention.time.now': '刚刚',
      'mention.time.minutes': '{n}分钟',
      'mention.time.hours': '{n}小时',
      'mention.time.days': '{n}天',
      'mention.time.months': '{n}个月',
      'mention.time.years': '{n}年',
      'mention.cmd.goal.label': '目标',
      'mention.cmd.goal.description': '设置或查看长期任务目标',
      'mention.cmd.goal.token': '目标',
      'mention.cmd.plan.label': '计划',
      'mention.cmd.plan.description': '进入或退出计划模式',
      'mention.cmd.plan.token': '计划',
      'mention.cmd.feedback.label': '反馈',
      'mention.cmd.feedback.description': '发送关于当前会话的反馈',
      'mention.cmd.feedback.token': '反馈',
      'mention.cmd.compact.label': '压缩',
      'mention.cmd.compact.description': '压缩以上对话内容',
      'mention.cmd.compact.token': '压缩',
      'mention.cmd.permission.label': '权限',
      'mention.cmd.permission.description': '切换权限预设（沙箱模式与审批策略）',
      'mention.cmd.permission.token': '权限',
      'mention.cmd.export.label': '下载日志',
      'mention.cmd.export.description': '将当前会话内容导出为 ZIP',
      'mention.cmd.export.token': '导出',
      'mention.hint.goal': '输入目标，智能体将持续执行',
      'mention.hint.plan': '描述你的任务以生成计划',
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

      'tools.decisions': '{count} 个待决',
      'panel.openTools': '工具',
      'panel.noLayout': '面板布局服务不可用',
      'panel.detailClose': '关闭详情',

      // Workspace board (level 1 of the two-level panel).
      "board.title": "工作区看板",
      "board.goal": "目标",
      "board.conflict": "合并冲突",
      "board.taskLanes": "任务泳道",
      "board.taskDetail": "任务详情",
      "board.workspace": "工作区",
      "board.newTask": "新建任务",
      "board.create": "创建任务",
      "board.creating": "创建中…",
      "board.cancel": "取消",
      "board.save": "保存",
      "board.saving": "保存中…",
      "board.settings": "设置",
      "board.titlePlaceholder": "任务标题",
      "board.goalPlaceholder": "目标——任务完成时必须成立的结果",
      "board.priority": "优先级",
      "board.dependsOn": "依赖",
      "board.template": "模板",
      "board.mode": "模式",
      "board.inherit": "继承",
      "board.autopilot": "自动推进",
      "board.wip": "并发",
      "board.wipLimit": "并发上限",
      "board.budgetCost": "成本预算",
      "board.budgetTokens": "新增 token 预算",
      "board.budgetSummary": "预算",
      "board.pauseAll": "全部暂停",
      "board.resumeAll": "全部恢复",
      "board.stopAll": "紧急停止",
      "board.stopConfirm": "确认停止",
      "board.promote": "推进就绪任务",
      "board.gantt": "甘特图",
      "board.ganttPlanned": "甘特图视图将在第二阶段提供",
      "board.pausedBanner": "看板已暂停：{reason}",
      "board.emergencyBanner": "紧急停止生效中：{reason}",
      "board.budgetExceeded": "工作区预算已耗尽——请提高预算或重置用量后再启动任务。",
      "board.loading": "正在加载工作区看板…",
      "board.offline": "工作区看板不可用：{message}",
      "board.noBoards": "尚未注册任何工作区。",
      "board.start": "启动任务",
      "board.accept": "验收并合并",
      "board.archive": "归档",
      "board.terminate": "终止",
      "board.delete": "删除",
      "board.details": "详情",
      "board.legacy": "既有",
      "board.merged": "已合并",
      "board.queuedWip": "排队·并发上限",
      "board.queuedPaused": "排队·已暂停",
      "board.queuedBudget": "排队·预算",
      "board.queuedDeadline": "排队·已超期",
      "board.deadline": "截止时间",
      "board.timeout": "超时",
      "board.dueAt": "到期",
      "board.overdue": "已超期",
      "board.timedOut": "已超时",
      "board.deadlineMissed": "已错过截止",
      "board.timePolicy": "时间策略",
      "board.defaultTimeoutMs": "默认任务超时（毫秒）",
      "board.defaultDeadlineAt": "默认任务截止时间（ISO）",
      "board.boardDeadlineAt": "工作区自动托管截止时间（ISO）",
      "board.pauseOnTimeout": "任务超时时暂停看板",
      "board.timePausedBanner": "时间约束已暂停看板：{reason}。请延长截止时间/超时或归档超期任务，然后恢复。",
      "board.taskTimeoutMs": "任务超时（毫秒）",
      "board.taskDeadlineAt": "任务截止时间（ISO，可空）",
      "board.ganttDeadline": "截止",
      "board.ganttOverdue": "超期",
      "board.created": "任务已创建。",
      "board.accepted": "已验收并合并。",
      "board.archived": "任务已归档。",
      "board.terminated": "任务已终止。",
      "board.deleted": "任务已删除。",
      "board.started": "任务已启动。",
      "board.result": "结果",
      "board.runFailed": "运行失败",
      "board.promoted": "已推进就绪任务。",
      "board.configured": "看板设置已保存。",
      "board.paused": "已暂停全部任务。",
      "board.resumed": "任务已恢复。",
      "board.stopped": "已执行紧急停止。",
      "board.saved": "已保存。",
      "board.errorPrefix": "操作失败：{message}",
      "board.titleAndGoal": "标题和目标为必填项。",
      "board.noGoal": "未记录目标",
      "board.deps": "依赖关系",
      "board.lock": "锁定",
      "board.unlock": "解锁",
      "board.upstream": "上游",
      "board.downstream": "下游",
      "board.contract": "VALIDATE 契约",
      "board.worktree": "工作树",
      "board.branch": "分支",
      "board.sharedFallback": "共享工作区（无工作树）",
      "board.createdBy": "创建者",
      "board.verdictPass": "验证通过",
      "board.verdictFail": "验证未通过",
      "board.col.backlog": "待办",
      "board.col.ready_queued": "就绪/排队",
      "board.col.running": "执行中",
      "board.col.validating": "验证中",
      "board.col.human_review": "人工审核",
      "board.col.archived": "已归档",
      "board.viewLanes": "泳道看板",
      "board.viewGantt": "甘特视图",
      "board.viewbar": "看板视图",
      "board.orchestrator": "总管",
      "board.orchestratorOpen": "向总管下达目标",
      "board.orchestratorClose": "关闭总管抽屉",
      "board.orchestratorGoal": "交给总管的目标",
      "board.orchestratorGoalPlaceholder": "描述期望结果；总管会把它拆成任务卡、依赖关系与交接契约。",
      "board.orchestratorSubmit": "发送给总管",
      "board.orchestratorSubmitting": "发送中…",
      "board.orchestratorIdle": "还没有从这个抽屉下发过目标。",
      "board.orchestratorUnbound": "尚未绑定总管会话。发送一个目标即可自动创建并绑定。",
      "board.orchestratorModel": "总管模型",
      "board.orchestratorInherit": "继承模型路由",
      "board.orchestratorProvider": "Provider",
      "board.orchestratorModelId": "模型",
      "board.orchestratorReasoning": "推理强度",
      "board.orchestratorPickModel": "选择目录模型",
      "board.orchestratorModelDefault": "模型默认",
      "board.orchestratorCustom": "自定义路由",
      "board.orchestratorCatalogEmpty": "暂无模型目录；路由回退到模型策略。",
      "board.orchestratorRoute": "路由：{provider}/{model}（{source}）",
      "board.orchestratorStatus": "总管状态：{status}",
      "board.orchestratorSession": "会话",
      "board.orchestratorEvents": "总管事件",
      "board.orchestratorNoEvents": "还没有事件。",
      "board.orchestratorEvent": "{kind}：{message}",
      "board.orchestratorSuggestion": "建议：{suggestion}",
      "board.plan": "总管方案",
      "board.planPending": "总管方案待确认：{tasks} 张任务卡 · {edges} 条依赖",
      "board.planPlanning": "总管正在拆解目标…",
      "board.planApproved": "方案已批准：{tasks} 张任务卡 · {edges} 条依赖",
      "board.planAutoStarted": "自动驾驶已启动方案：{tasks} 张任务卡 · {edges} 条依赖",
      "board.planCompleted": "方案已完成：{tasks} 张任务卡 · {edges} 条依赖",
      "board.planDismissed": "方案已被人工驳回。",
      "board.planFailed": "编排失败：{message}",
      "board.planRetry": "重试",
      "board.orchestratorError": "出错",
      "board.planRequested": "目标已发送给总管。",
      "board.planApprovedMsg": "方案已批准并启动。",
      "board.planDismissedMsg": "方案已驳回。",
      "board.approve": "批准启动",
      "board.approving": "批准中…",
      "board.dismiss": "驳回",
      "board.dismissing": "驳回中…",
      "board.planSummary": "任务 {tasks} · 依赖 {edges} · 最大并行度 {parallel} · 关键路径 {path}",
      "board.planRisks": "风险",
      "board.planCritical": "关键路径",
      "board.planGateNote": "总管创建的任务只有在方案被批准后才会启动（自动驾驶模式则立即启动）。",
      "board.goalLabel": "目标",
      "board.noGoal": "尚未下发目标",
      "board.planningFor": "规划中 · {seconds}秒",
      "board.planWaitingFor": "等待方案 · {seconds}秒",
      "board.orchestratorPlanning": "规划中…",
      "board.orchestratorProgress": "总管正在拆解该目标，规划期间看板仍可正常使用。",
      "board.orchestratorNeedGoal": "请先填写要下发的目标。",
      "board.planCancel": "取消规划",
      "board.planCancelMsg": "已取消规划。",
      "board.planReplace": "重新下发",
      "board.planReplaceHint": "已有方案待处理，再次下发会替换它。",
      "board.openGoalSession": "进入目标会话",
      "board.orchestratorPickHint": "对下次下发生效。",
      "board.orchestratorPickDirty": "有未保存的改动",
      "board.openGoalSessionHint": "即使还没有任务启动，也可以进入处理该目标的流水线。",
      "board.planOpenGoal": "进入目标",
      "board.planGoal": "计划目标",
      "board.timeout": "宿主 {seconds} 秒内未响应，请重试。",
      "board.criticalPath": "关键路径：{path}",
      "board.criticalPathEmpty": "无",
      "board.ganttEmpty": "没有可绘制的任务。",
      "board.ganttHint": "把任务尾部连接点拖到另一任务行上可建立或删除依赖；点击箭头可编辑交接契约。",
      "board.ganttZoom": "时间刻度",
      "board.ganttCompact": "紧凑",
      "board.ganttFine": "精细",
      "board.ganttNow": "当前",
      "board.ganttLocate": "定位当前时刻",
      "board.ganttCritical": "高亮关键路径",
      "board.ganttRows": "甘特行",
      "board.ganttTaskLabel": "任务",
      "board.ganttTimeline": "时间线",
      "board.ganttTail": "拖动以连接 {title}",
      "board.ganttEdgeHint": "点击编辑交接契约",
      "board.ganttSlot": "计划中 · 层级 {level}",
      "board.ganttNoDeps": "无依赖契约",
      "board.ganttDependsOn": "前置：{tasks}",
      "board.ganttCriticalBadge": "关键",
      "board.stageOrchestrate": "编排",
      "board.stageExecute": "执行",
      "board.stageValidate": "验证",
      "board.stageHuman": "人工",
      "board.stageArchived": "归档",
      "board.handoff": "交接契约",
      "board.handoffDeliverables": "交付物（每行一项）",
      "board.handoffInterface": "接口说明",
      "board.handoffVerify": "验收标准（每行一项）",
      "board.handoffLock": "锁定契约",
      "board.handoffUnlock": "解锁契约",
      "board.handoffSave": "保存契约",
      "board.handoffSaving": "保存中…",
      "board.handoffSaved": "交接契约已保存。",
      "board.handoffLocked": "已由 {by} 锁定",
      "board.handoffUnlocked": "未锁定 — 总管或人工可编辑",
      "board.contractClose": "关闭契约抽屉",
      "board.contractDelete": "删除依赖",
      "board.contractDeleted": "依赖边已删除。",
      "board.contractFrom": "上游",
      "board.contractTo": "下游",
      "board.ganttLinked": "已建立依赖边。",
      "board.ganttUnlinked": "已删除依赖边。",
      "board.searchPlaceholder": "搜索任务…（/）",
      "board.searchLabel": "搜索任务",
      "board.searchCount": "显示 {shown} / {total} 个任务",
      "board.searchClear": "清除搜索",
      "board.searchNoMatch": "没有任务匹配“{query}”。清除搜索可查看全部任务。",
      "board.confirmDelete": "再次点击确认删除？",
      "board.confirmDeleteHint": "再次点击即可删除；按 Esc 取消。",
      "board.confirmDeleteEdge": "再次点击确认删除依赖？",
      "palette.open": "快速跳转",
      "palette.title": "快速跳转",
      "palette.placeholder": "跳转到视图、工作区或任务…",
      "palette.views": "视图",
      "palette.workspaces": "工作区",
      "palette.tasks": "任务",
      "palette.empty": "没有匹配的结果。",
      "palette.loading": "正在加载工作区与任务…",
      "palette.hint": "↑↓ 选择 · Enter 打开 · Esc 关闭 · Ctrl/⌘ K 切换",
      "palette.viewBoardHint": "任务泳道、甘特图与总管",
      "palette.viewPipelineHint": "五阶段任务流水线与会话记录",
      "palette.kbd": "Ctrl/⌘ K",
      "palette.workspaceHint": "工作区 · {id}",
      "palette.taskHint": "{column} · {workspace}",
      "board.noCap": "无上限",
      "board.idle": "空闲",
      "board.untitled": "未命名任务",
      "board.unpriced": "未定价",
      "board.freshUsed": "{tokens} 新增",
      "board.wipShort": "并发 {used}/{limit}",
      "board.budgetTip": "已消耗 / 上限 · 点击查看成本与预算明细",
      "board.budgetDrawerTitle": "工作区成本与预算",
      "board.spent": "已消耗",
      "board.costCap": "成本上限",
      "board.tokenCap": "新增 token 上限",
      "board.budgetDrawerHint": "设置上限以约束花费；0 表示不设上限。",
      "board.partialUnpriced": "部分模型路由未定价，成本以 * 标注。",
      "board.allUnpricedHint": "所有参与的模型路由均未定价，无法估算成本。",
      "board.defaultsInherited": "默认继承",
      "board.budgetSaved": "预算已更新。",
      "board.orchestratorModelSaved": "总管模型已更新。",
      "board.close": "关闭",
      "board.moreActions": "更多操作",
      "board.confirmArchive": "确认归档",
      "board.confirmTerminate": "确认终止",
      "board.confirmDeleteTask": "确认删除任务",
      "board.confirmActionHint": "再次点击同一操作以确认；按 Esc 取消。",
      "board.activeMembers": "{count} 成员",
      "board.activeCount": "{count} 活跃",
      "board.retired": "已退役",
      "board.waitingMerge": "等待「{title}」合并",
      "board.waitingDeps": "等待前置任务合并",
      "board.noIsolation": "无隔离",
      "board.legacyBadge": "存量",
      "board.dependencyCount": "依赖 {count}",
      "board.blockingCount": "阻塞 {count}",
      "board.openConflict": "查看冲突",
      "board.openConflictFiles": "查看冲突 ({count} 文件)",
      "board.spendFresh": "fresh {tokens}",
      "board.spendCacheRead": "cacheRead {tokens}",
      "board.spendLegacy": "legacy {tokens}",
      "board.dragPortHint": "拖至目标任务建立依赖",
      "board.conflictDrawerTitle": "合并冲突",
      "board.conflictDrawerHint": "请先在任务 worktree 中解决以下文件冲突，再验收合并。",
      "board.conflictNone": "未报告冲突文件。",
      "board.emptyBacklog": "暂无待办任务",
      "board.emptyRunning": "暂无执行中任务",
      "board.emptyValidating": "暂无验证中任务",
      "board.emptyHuman": "暂无待审核任务",
      "board.emptyArchived": "已归档任务会出现在这里",
      "board.foldArchived": "收起已归档",
      "board.unfoldArchived": "展开已归档",
      "board.readyGroup": "就绪排队 · {count}",
      "board.draftDrawerTitle": "草稿任务",
      "board.draftDrawerHint": "启动前可修改目标、模板、依赖与交接契约。",
      "board.draftDeps": "前置依赖",
      "board.draftNoDeps": "无前置依赖",
      "board.draftContracts": "交接契约",
      "board.draftNoContracts": "未设置交接契约",
      "board.draftEditContract": "编辑契约",
      "board.draftStart": "立即启动",
      "board.draftSave": "保存修改",
      "board.draftSaving": "保存中…",
      "board.draftSaved": "草稿已保存。",
      "board.draftClose": "关闭草稿",
      "pipeline.backBoard": "← {title} 看板",
      "pipeline.backBoardHint": "返回工作区看板（恢复视图与筛选）",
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
    function formatMoney(value) {
      const n = Number(value)
      return (Number.isFinite(n) && n > 0 ? n : 0).toFixed(2)
    }
    function formatCompact(value) {
      const n = Number(value)
      if (!Number.isFinite(n) || n <= 0) return '0'
      const scaled = (divisor, suffix) => {
        const text = (n / divisor).toFixed(1)
        return `${text.endsWith('.0') ? text.slice(0, -2) : text}${suffix}`
      }
      if (n >= 1e9) return scaled(1e9, 'B')
      if (n >= 1e6) return scaled(1e6, 'M')
      if (n >= 1e3) return scaled(1e3, 'K')
      return String(Math.round(n))
    }
    function budgetMetrics(budget, t) {
      const b = asRecord(budget)
      const maxCost = Math.max(0, Number(b.maxCost) || 0)
      const maxFresh = Math.max(0, Number(b.maxFreshTokens) || 0)
      const costUsed = Math.max(0, Number(b.costUsed) || 0)
      const freshUsed = Math.max(0, Number(b.freshTokensUsed) || 0)
      const costIncomplete = b.costIncomplete === true
      const anyPriced = b.anyPriced === true
      const allUnpriced = costIncomplete && !anyPriced
      const priceText = allUnpriced ? t('board.unpriced') : `$${formatMoney(costUsed)}${costIncomplete ? '*' : ''}`
      const costText = maxCost > 0 ? `${priceText} / $${formatMoney(maxCost)}` : `${priceText} · ${t('board.noCap')}`
      const freshText = t('board.freshUsed', { tokens: formatCompact(freshUsed) })
      const costRatio = maxCost > 0 ? Math.min(1, costUsed / maxCost) : 0
      const freshRatio = maxFresh > 0 ? Math.min(1, freshUsed / maxFresh) : 0
      return { costUsed, maxCost, freshUsed, maxFresh, costIncomplete, anyPriced, allUnpriced, priceText, costText, freshText, ratio: Math.max(costRatio, freshRatio) }
    }
    function cleanTaskTitle(status) {
      const record = asRecord(status)
      const explicit = asText(record.title)
      if (explicit !== undefined && explicit.trim() !== '') return explicit.replace(/\s+/g, ' ').trim()
      const goal = asText(record.goal) ?? ''
      const book = goal.match(/《([^《》]{1,40})》/)
      if (book !== null) return book[1].trim()
      const flattened = goal.replace(/```[\s\S]*?```/g, ' ').split('\n')[0].replace(/[#>*_`~\[\]()!-]+/g, ' ').replace(/\s+/g, ' ').trim()
      if (flattened === '') return translate('board.untitled')
      const plain = flattened.split(/[。！？!?]/)[0].split(/\.\s+/)[0].replace(/[。！？!?.]+$/, '').trim()
      return plain.length > 22 ? `${plain.slice(0, 22)}…` : plain
    }
    function shortIdOf(taskId) {
      const raw = String(taskId ?? '')
      const cleaned = raw
        .replace(/^legacy:/i, '')
        .replace(/^task-/i, '')
        .replace(/^session-/i, '')
        .replace(/[^a-zA-Z0-9]/g, '')
      return cleaned.slice(0, 6) || '------'
    }
    function shortBranchOf(status, t) {
      const branch = asText(asRecord(asRecord(asRecord(status).worktree)).branch)
      if (branch === undefined) return t('board.noIsolation')
      const match = branch.match(/^pm\/task-([a-zA-Z0-9]+)/)
      if (match !== null) return `task-${match[1].slice(0, 6)}`
      return branch.length > 20 ? `${branch.slice(0, 20)}…` : branch
    }
    function cardIsolationOf(status, t) {
      const worktree = asRecord(asRecord(status).worktree)
      const mode = asText(worktree.mode)
      const branch = asText(worktree.branch)
      const isolated = mode !== 'shared_fallback' && mode !== 'none' && branch !== undefined
      return {
        branch: branch ?? null,
        noIsolation: !isolated,
        badge: isolated ? `⎇ ${shortBranchOf(status, t)}` : `⚠ ${t('board.noIsolation')}`,
      }
    }
    function stageTextOf(status, t) {
      const record = asRecord(status)
      const active = asText(record.activeStage)
      const map = { ORCHESTRATE: 'board.stageOrchestrate', EXECUTE: 'board.stageExecute', VALIDATE: 'board.stageValidate', HUMAN: 'board.stageHuman' }
      if (active !== undefined && map[active] !== undefined) return t(map[active])
      const column = asText(record.column)
      if (column === 'running') return t('board.stageExecute')
      if (column === 'validating') return t('board.stageValidate')
      if (column === 'human_review') return t('board.stageHuman')
      if (column === 'archived') return t('board.stageArchived')
      return t('board.idle')
    }
    function activeMembersOf(status) {
      const record = asRecord(status)
      const recorded = Number(record.activeMemberCount)
      if (record.activeMemberCount !== undefined && Number.isFinite(recorded)) return Math.max(0, recorded)
      if (asText(record.sessionId) === undefined || record.merged === true || record.archived === true) return 0
      const stages = asRecord(record.stageStates)
      const running = Object.keys(stages).filter(key => asText(asRecord(stages[key]).state) === 'running').length
      return Math.max(1, running)
    }
    function conflictFilesOf(status) {
      return asArray(asRecord(asRecord(asRecord(status).worktree)).conflictFiles).map(item => String(item)).filter(Boolean)
    }
    const CARD_STAGE_ORDER = ['ORCHESTRATE', 'EXECUTE', 'VALIDATE', 'HUMAN']
    const CARD_STAGE_LABEL_KEYS = {
      ORCHESTRATE: 'board.stageOrchestrate',
      EXECUTE: 'board.stageExecute',
      VALIDATE: 'board.stageValidate',
      HUMAN: 'board.stageHuman',
    }
    function cardRunBadgeOf(status, t) {
      const record = asRecord(status)
      const column = asText(record.column) ?? 'backlog'
      const started = asText(record.sessionId) !== undefined
      const merged = record.merged === true
      const archived = record.archived === true
      const members = activeMembersOf(record)
      if (merged || archived || (started && members <= 0)) {
        return { tone: 'retired', text: t('board.retired'), stage: 'RETIRED', members }
      }
      const active = asText(record.activeStage)
      const stage = active ?? (column === 'running' ? 'EXECUTE' : column === 'validating' ? 'VALIDATE' : column === 'human_review' ? 'HUMAN' : undefined)
      if (stage === undefined || CARD_STAGE_LABEL_KEYS[stage] === undefined) {
        return { tone: 'idle', text: t('board.idle'), stage: 'IDLE', members }
      }
      const label = t(CARD_STAGE_LABEL_KEYS[stage])
      if (stage === 'VALIDATE' || stage === 'HUMAN') {
        const rawRound = Number(asRecord(record.validation).round)
        const round = Number.isFinite(rawRound) && rawRound > 0 ? Math.floor(rawRound) : 1
        return { tone: stage.toLowerCase(), text: `${label} · R${round}`, stage, members }
      }
      return { tone: stage.toLowerCase(), text: `${label} · ${t('board.activeCount', { count: String(members) })}`, stage, members }
    }
    function cardStageProgressOf(status) {
      const record = asRecord(status)
      const column = asText(record.column) ?? 'backlog'
      const archived = record.archived === true || record.merged === true || column === 'archived'
      const active = asText(record.activeStage)
      const stateMap = asRecord(record.stageStates)
      const derivedActive = active ?? (column === 'running' ? 'EXECUTE' : column === 'validating' ? 'VALIDATE' : column === 'human_review' ? 'HUMAN' : undefined)
      const activeIndex = derivedActive === undefined ? -1 : CARD_STAGE_ORDER.indexOf(derivedActive)
      return CARD_STAGE_ORDER.map((stage, index) => {
        if (archived) return { stage, state: 'done' }
        const rawEntry = stateMap[stage]
        const raw = asText(rawEntry) ?? asText(asRecord(rawEntry).state)
        let state
        if (raw === 'done' || raw === 'completed' || raw === 'passed') state = 'done'
        else if (raw === 'running' || raw === 'active' || raw === 'waiting') state = 'active'
        else state = activeIndex >= 0 ? (index < activeIndex ? 'done' : index === activeIndex ? 'active' : 'future') : 'future'
        return { stage, state }
      })
    }
    function cardSpendInfoOf(status, t) {
      const record = asRecord(status)
      const b = asRecord(record.pipelineBudget)
      const costUsed = Math.max(0, Number(b.costUsed) || 0)
      const freshUsed = Math.max(0, Number(b.freshTokensUsed) || 0)
      const cacheRead = Math.max(0, Number(b.cacheReadTokensUsed) || 0)
      const legacyTokens = Math.max(0, Number(b.legacyTokensUsed) || 0)
      const incomplete = b.costIncomplete === true
      if (costUsed <= 0 && freshUsed <= 0 && !incomplete) {
        return { text: '', costText: '', tokenText: '', tooltip: '', costUsed, freshUsed, cacheRead, legacyTokens }
      }
      const cost = incomplete && costUsed <= 0 ? t('board.unpriced') : `$${formatMoney(costUsed)}${incomplete ? '*' : ''}`
      const tokenText = freshUsed > 0 ? formatCompact(freshUsed) : ''
      const text = tokenText === '' ? cost : `${cost} · ${tokenText}`
      const tooltip = [
        t('board.spendFresh', { tokens: formatCompact(freshUsed) }),
        t('board.spendCacheRead', { tokens: formatCompact(cacheRead) }),
        t('board.spendLegacy', { tokens: formatCompact(legacyTokens) }),
      ].join(' · ')
      return { text, costText: cost, tokenText, tooltip, costUsed, freshUsed, cacheRead, legacyTokens }
    }
    function cardSpendTextOf(status, t) {
      return cardSpendInfoOf(status, t).text
    }
    function cardBlockingOf(status) {
      const record = asRecord(status)
      const upstream = asArray(record.upstream)
      if (record.depsReady === false) {
        const pending = upstream.filter(entry => asRecord(entry).done !== true)
        return pending.length > 0 ? pending : upstream
      }
      return upstream.filter(entry => asRecord(entry).done === false)
    }
    function linkCreatesCycle(edges, fromTaskId, toTaskId) {
      if (fromTaskId === '' || toTaskId === '' || fromTaskId === toTaskId) return true
      const adjacency = new Map()
      for (const edge of asArray(edges)) {
        const status = asRecord(asRecord(edge).status)
        const from = asText(status.fromTaskId) ?? ''
        const to = asText(status.toTaskId) ?? ''
        if (from === '' || to === '') continue
        if (!adjacency.has(from)) adjacency.set(from, [])
        adjacency.get(from).push(to)
      }
      const seen = new Set([toTaskId])
      const queue = [toTaskId]
      while (queue.length > 0) {
        const current = queue.shift()
        for (const next of adjacency.get(current) ?? []) {
          if (next === fromTaskId) return true
          if (!seen.has(next)) { seen.add(next); queue.push(next) }
        }
      }
      return false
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
        const lastValue = ReactRef.useRef(undefined)
        const hasLast = ReactRef.useRef(false)
        ReactRef.useEffect(() => {
          let alive = true
          let timer
          const stop = () => { if (timer !== undefined) { clearInterval(timer); timer = undefined } }
          const start = () => {
            stop()
            if (intervalMs > 0) timer = setInterval(run, intervalMs)
          }
          const run = async () => {
            const outcome = await loader()
            if (!alive) return
            if (outcome && outcome.ok) {
              let unchanged = false
              try { unchanged = hasLast.current === true && sameSnapshot(lastValue.current, outcome.value) } catch { unchanged = false }
              if (!unchanged) {
                lastValue.current = outcome.value
                hasLast.current = true
                setValue(outcome.value)
              }
              setFailed(false)
            } else {
              hasLast.current = false
              lastValue.current = undefined
              setFailed(true)
            }
          }
          const hidden = () => typeof document !== 'undefined' && document.hidden === true
          if (!hidden()) { run(); start() }
          const onVisibility = () => {
            if (hidden()) { stop(); return }
            run()
            start()
          }
          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibility)
          }
          return () => {
            alive = false
            stop()
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibility)
            }
          }
        }, [intervalMs])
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
        const status = useLoader(loadStatus, STATUS_POLL_MS)
        const controls = useLoader(loadControls, POLL_INTERVAL_MS)
        const approvals = useLoader(loadPendingApprovals, APPROVAL_POLL_MS)
        const pendingApprovals = Number(asRecord(approvals.value).pending) || 0
        const [events, setEvents] = ReactRef.useState(0)
        const [error, setError] = ReactRef.useState('')
        // Keep the dock's copy in the same language as the rest of the UI.
        useLocaleRefresh(ctx)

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
              const outcome = await applyControl(ctx, entry, sessionId, latest.current)
              await callHost(ctx, 'control/report', {
                id: entry.id,
                status: outcome.status ?? { error: outcome.error ?? null },
                appliedRevision: outcome.ok ? entry.revision : undefined,
              })
              if (!cancelled) setError(outcome.ok ? '' : `${entry.id}: ${outcome.error}`)
            }
          }
          run()
          return () => { cancelled = true }
        }, [pendingSignature, sessionId])

        const takeover = resolveTakeover(statusData, sessionId)
        const failed = status.failed || controls.failed || error !== ''
        const dot = failed ? 'var(--dsw-alias-state-warn-primary, #d97706)' : 'var(--dsw-alias-state-success-primary, #16a34a)'
        if (!status.value && !status.failed) return null
        // The composer dock carries one entry point and nothing else: a jump to
        // the panel for this conversation. All status detail lives in the hover
        // title; the panel itself owns the drawer surfaces.
        const jumpTitle = [
          translate('panel.open'),
          buildTitle(statusData, takeover, events, status.failed, controls.failed),
          error === '' ? undefined : error,
        ].filter(Boolean).join(' · ')
        return h('div', {
          key: 'dock',
          style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start' },
        }, [
          h('style', { key: 'motion', className: 'pmv2-motion' }, MOTION_CSS),
          h('button', {
            key: 'panel-jump',
            type: 'button',
            className: 'pmv2-dock pmv2-dock-jump',
            'data-pm-dock': 'status',
            'data-pm-dock-jump': '1',
            'data-pm-panel-open': '1',
            'data-pm-pending': String(pendingApprovals),
            title: jumpTitle,
            'aria-label': jumpTitle,
            onClick: () => { if (!showPanel(ctx, 'pipeline', sessionId)) setError(translate('panel.noLayout')) },
            style: {
              display: 'inline-flex', alignItems: 'center', gap: 6,
              maxWidth: '100%', font: 'inherit', fontSize: 11, lineHeight: '18px', cursor: 'pointer',
              color: pendingApprovals > 0 ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-label-secondary)',
              background: 'transparent', border: '1px solid var(--dsw-alias-border-l1)',
              borderRadius: 999, padding: '0 9px',
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
            },
          }, [
            h('span', { key: 'dot', style: { width: 6, height: 6, borderRadius: 999, background: dot, flex: 'none' } }),
            h('span', { key: 'label', style: { color: 'var(--dsw-alias-label-primary-dimmed)' } }, translate('panel.title')),
            h('span', { key: 'arrow', 'aria-hidden': 'true', style: { opacity: 0.65, fontSize: 10, lineHeight: '10px' } }, '↗'),
            pendingApprovals === 0 ? null : h('span', {
              key: 'pending',
              style: {
                minWidth: 14, padding: '0 4px', borderRadius: 999, textAlign: 'center',
                fontSize: 10, lineHeight: '14px', fontVariantNumeric: 'tabular-nums',
                background: 'var(--dsw-alias-interactive-bg-hover)',
              },
            }, String(pendingApprovals)),
          ]),
        ])
      }

      return StatusDock
    }


    // ── global panel ────────────────────────────────────────────────────────
    // The panel's only main view is the pipeline; the other names are drawers
    // (kept in the store so the dock shortcuts keep working).
    const PANEL_TABS = ['pipeline', 'overview', 'executions', 'console']
    const PANEL_DRAWERS = ['overview', 'executions', 'console']
    const TOOLS_ALIAS = 'tools'
    // Motion layer: one scoped stylesheet rendered inside our own subtree (unmount
    // removes it). Durations/easing follow the host's conventions (100–160 ms,
    // cubic-bezier(0.2, 0.8, 0.2, 1)) and honour prefers-reduced-motion.
    const MOTION_CSS = `
.pmv2-motion { display: none; }
.pmv2-body { animation: pmv2-fade 140ms ease both; flex: 1 1 auto; min-height: 0; }
.pmv2-body button, .pmv2-body input, .pmv2-tabs button,
.pmv2-dock button, .pmv2-dock input {
  transition: background-color 120ms ease-out, border-color 120ms ease-out, color 120ms ease-out,
    opacity 120ms ease-out;
}
.pmv2-body button:hover:not(:disabled), .pmv2-dock button:hover:not(:disabled) {
  filter: none;
  box-shadow: inset 0 0 0 1px var(--border-hover, rgba(255, 255, 255, 0.16));
}
.pmv2-body button:active:not(:disabled), .pmv2-dock button:active:not(:disabled) { transform: scale(0.98); }
.pmv2-body button:focus-visible, .pmv2-body input:focus-visible,
.pmv2-dock .pmv2-send {
  transition: transform 120ms ease-out, box-shadow 120ms ease-out;
  box-shadow: var(--specular-top, inset 0 1px 0 0 rgba(255, 255, 255, 0.06));
}
.pmv2-dock .pmv2-send:hover:not(:disabled) { filter: none; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.10); }
.pmv2-dock .pmv2-send:active:not(:disabled) { transform: scale(0.98); filter: none; }
.pmv2-dock .pmv2-dock-trigger {
  border-radius: 999px;
  transition: background-color 120ms ease, color 120ms ease;
}
.pmv2-dock .pmv2-dock-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.pmv2-dock .pmv2-dock-trigger[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover); }
.pmv2-dock .pmv2-mode-option { transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease; }
.pmv2-dock .pmv2-mode-option:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.pmv2-dock button:focus-visible, .pmv2-dock input:focus-visible {
  outline: 2px solid var(--accent-link, var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)));
  outline-offset: 2px;
}
.pmv2-body input:focus { border-color: var(--dsw-alias-state-business-primary); }
.pmv2-card { animation: pmv2-card-in 180ms ease-out both; }
.pmv2-card.pmv2-card-flash { animation: none; outline: 1px solid var(--dsw-alias-state-success-primary); outline-offset: -1px; }
.pmv2-count { display: inline-block; animation: pmv2-pop 180ms ease-out; }
.pmv2-approval { animation: pmv2-fade 180ms ease-out both; }
.pmv2-dot-run { animation: pmv2-pulse 2s ease-in-out infinite; }
.pmv2-dot-waiting { animation: pmv2-pulse 2s ease-in-out infinite; }
.pmv2-lane-alert { animation: none; }
.pmv2-card-actions { opacity: 0; transition: opacity 120ms ease-out; }
.pmv2-card:hover .pmv2-card-actions, .pmv2-card:focus-within .pmv2-card-actions { opacity: 1; }
.pmv2-waterfall-live { animation: pmv2-pulse 1.2s ease-in-out infinite; }
.pmv2-waterfall-live:hover { animation-play-state: paused; }
.pmv2-popover { animation: pmv2-popover-in 200ms cubic-bezier(0.16, 1, 0.3, 1) both; }
/* The shared dock floats up from the bottom while a card is focused. */
.pmv2-dock textarea::placeholder { color: var(--dsw-alias-label-caption); opacity: 1; }
.pmv2-dock[data-pm-dock-state="open"] { animation: pmv2-dock-in 220ms ease-out both; }
.pmv2-dock[data-pm-dock-state="closed"] { animation: pmv2-dock-out 150ms ease-in both; }
/* Focused card: a steady 2px lavender ring, no breathing glow. */
.pmv2-card-focused {
  outline: 2px solid var(--accent-link, var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)));
  outline-offset: 1px;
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
@keyframes pmv2-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
@keyframes pmv2-waterfall-pulse { 0%, 100% { opacity: 0.45; } 50% { opacity: 0.85; } }
@keyframes pmv2-popover-in { from { opacity: 0; transform: translateY(-2px) scale(0.96); } to { opacity: 1; transform: none; } }
@keyframes pmv2-dock-in { from { opacity: 0; transform: translateY(32px); } to { opacity: 1; transform: none; } }
@keyframes pmv2-dock-out { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateY(calc(100% + 32px)); } }
/* Compact send pill spinner while a prompt is in flight. */
.pmv2-send-spinner {
  width: 10px; height: 10px; border-radius: 999px; display: inline-block;
  border: 2px solid currentColor; border-top-color: transparent;
  animation: pmv2-spin 800ms linear infinite;
}
@keyframes pmv2-spin { to { transform: rotate(360deg); } }
/* ── Mention overlay: the Host's own candidate menu (ui-input-trigger MenuView) ── */
.pmv2-mention-menu {
  position: absolute;
  bottom: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 100;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  max-height: min(400px, calc(100dvh - 220px));
  overflow: hidden;
  padding: 4px;
  border: 0;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-menu-surface-fill, var(--dsw-alias-bg-layer-2));
  backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  /* The Host rebinds the elevation stroke to border-l1 on its menu surface;
     the per-element elevation token then resolves with that stroke. */
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  /* Elevated-surface scrollbar: the l2 thumb pair and the menu's quiet rail. */
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  --dsh-scrollbar-width: 6px;
  --dsh-scrollbar-thumb-border: 2px;
  --dsh-scrollbar-track-margin: 12px;
  box-shadow: var(--dsw-elevation-prominent);
  color: var(--dsw-alias-label-primary);
  animation: pmv2-menu-in 200ms cubic-bezier(0.16, 1, 0.3, 1) both;
  transform-origin: top left;
}
.pmv2-mention-rows { display: flex; flex-direction: column; min-height: 0; overflow-y: auto; }
.pmv2-mention-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 34px;
  padding: 6px 8px;
  border: none;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  cursor: pointer;
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  text-align: left;
}
.pmv2-mention-item-active { background: var(--dsw-alias-interactive-bg-hover); }
.pmv2-mention-icon {
  display: inline-flex;
  flex: none;
  width: 14px;
  height: 14px;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-menu-icon);
}
.pmv2-mention-icon svg { width: 14px; height: 14px; }
.pmv2-mention-name { flex: none; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pmv2-mention-alias {
  flex: none;
  max-width: 20%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.pmv2-mention-desc {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.pmv2-mention-section {
  flex: none;
  min-height: 23px;
  padding: 5px 8px 2px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-weight: 500;
  line-height: 16px;
}
.pmv2-mention-section:not(:first-child) { margin-top: 3px; }
.pmv2-mention-group { padding: 6px 8px; font-size: 11px; line-height: 15px; color: var(--dsw-alias-label-tertiary); }
.pmv2-mention-trailing { flex: none; display: inline-flex; align-items: center; gap: 3px; margin-left: auto; }
.pmv2-mention-drill-hint {
  display: none;
  color: var(--dsw-alias-label-caption);
  font-size: 10px;
  line-height: 16px;
  white-space: nowrap;
}
.pmv2-mention-drill-key {
  display: none;
  padding: 0 4px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-caption);
  font-family: inherit;
  font-size: 10px;
  line-height: 16px;
}
.pmv2-mention-item-active .pmv2-mention-drill-hint,
.pmv2-mention-item-active .pmv2-mention-drill-key { display: inline-flex; }
.pmv2-mention-drill {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: var(--dsw-radius-xs);
  color: var(--dsw-alias-menu-icon);
}
.pmv2-mention-skeleton-row { display: flex; align-items: center; box-sizing: border-box; min-height: 34px; padding: 6px 8px; }
.pmv2-mention-skeleton-bar {
  height: 18px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-skeleton);
  animation: pmv2-skeleton 2s cubic-bezier(0.36, 0, 0.64, 1) infinite;
}
.pmv2-mention-crumbs {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  padding: 3px 3px 5px;
  margin-bottom: 2px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
}
.pmv2-mention-crumb {
  flex: 0 1 auto;
  max-width: 40%;
  overflow: hidden;
  padding: 2px 5px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  font-family: inherit;
  font-size: 11px;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pmv2-mention-crumb-current { color: var(--dsw-alias-label-primary); cursor: default; }
.pmv2-mention-crumb-sep { flex: none; display: inline-flex; color: var(--dsw-alias-menu-icon); }
@media (hover: hover) {
  .pmv2-mention-crumb:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
  .pmv2-mention-drill:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
}
/* Chips over the composer text: typed command/skill spellings carry the
   reference ink alone; file, folder, and session chips carry the 14px glyph. */
.pmv2-ref-chip { user-select: none; }
@keyframes pmv2-menu-in { from { opacity: 0; transform: translateY(-2px) scale(0.96); } to { opacity: 1; transform: none; } }
@keyframes pmv2-skeleton { 0% { opacity: 1; } 40% { opacity: 0.6; } 80%, 100% { opacity: 1; } }

/* Pinned decision queue: every pending human decision across sessions. */
.pmv2-decision-queue {
  position: sticky;
  top: 0;
  z-index: 6;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-state-warn-primary);
  border-radius: 12px;
  background: var(--bg-l2, var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base)));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
  animation: pmv2-enter 200ms ease-out both;
}
.pmv2-decision-queue-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--dsw-alias-state-warn-primary);
}
.pmv2-decision-count {
  padding: 0 6px;
  border-radius: 999px;
  background: var(--dsw-alias-state-warn-primary);
  color: var(--dsw-alias-bg-base, white);
  font-size: 10px;
  line-height: 16px;
}
.pmv2-decision-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 4px 2px 0;
  border-top: 0.5px solid var(--dsw-alias-border-l1);
  cursor: pointer;
}
.pmv2-decision-badge {
  flex: none;
  padding: 0 6px;
  border-radius: var(--dsw-radius-xs);
  border: 1px solid var(--dsw-alias-state-warn-primary);
  color: var(--dsw-alias-state-warn-primary);
  font-size: 10px;
  line-height: 16px;
}
.pmv2-decision-session {
  flex: none;
  max-width: 26%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 500;
}
.pmv2-decision-detail {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}
.pmv2-decision-wait { flex: none; font-size: 10px; color: var(--dsw-alias-label-caption); }
.pmv2-decision-actions { flex: none; display: flex; align-items: center; gap: 4px; flex-wrap: nowrap; }
/* APPROVE lane empty state: purpose + the latest settled decisions. */
.pmv2-lane-empty {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px dashed var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-md);
}
.pmv2-lane-empty-title { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.pmv2-history { display: flex; flex-direction: column; gap: 3px; }
.pmv2-history-head {
  font-size: 10px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--dsw-alias-label-caption);
}
.pmv2-history-row { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 11px; }
.pmv2-history-outcome {
  flex: none;
  padding: 0 5px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
  line-height: 15px;
}
.pmv2-history-subject {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
}
.pmv2-history-age { flex: none; font-size: 10px; color: var(--dsw-alias-label-caption); }
.pmv2-decision-row:hover { background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2, transparent)); }
.pmv2-decision-row {
  transition: background 120ms ease-out;
}
.pmv2-approval {
  transition: border-color 160ms ease-out;
}
.pmv2-history-row:hover { color: var(--dsw-alias-label-primary); }
.pmv2-decision-row:focus-visible {
  outline: 2px solid var(--accent-link, var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)));
  outline-offset: 2px;
  border-radius: var(--dsw-radius-sm);
}
@media (prefers-reduced-motion: reduce) {
  .pmv2-body, .pmv2-card, .pmv2-card.pmv2-card-flash, .pmv2-count, .pmv2-approval, .pmv2-dot-run,
  .pmv2-waterfall-live, .pmv2-popover, .pmv2-filters, .pmv2-dock, .pmv2-card-focused, .pmv2-send-spinner,
  .pmv2-mention-menu, .pmv2-mention-skeleton-bar { animation: none; }
  .pmv2-icon-button:hover:not(:disabled), .pmv2-menu-item:hover:not(:disabled) { background: none !important; }
  .pmv2-body button, .pmv2-body input, .pmv2-tabs button, .pmv2-dock button, .pmv2-dock input { transition: none; }
  .pmv2-body button:active:not(:disabled), .pmv2-dock button:active:not(:disabled) { transform: none; }
}
/* ── S03 · Dark Precision Engineering materials ─────────────────────────── */
.pmv2-panel {
  --pmv2-l0: var(--bg-canvas, var(--dsw-alias-bg-base));
  --pmv2-l1: var(--bg-l1, var(--dsw-alias-bg-layer-1));
  --pmv2-l2: var(--bg-l2, var(--dsw-alias-bg-layer-2));
  --pmv2-l2r: var(--bg-l1, var(--dsw-alias-bg-layer-1));
  --pmv2-line: var(--border-hairline, var(--dsw-alias-border-l1));
  --pmv2-line-strong: var(--border-hover, var(--dsw-alias-border-l2));
  --pmv2-text-dim: var(--ink-muted, var(--dsw-alias-label-tertiary));
  position: relative;
  background-color: var(--bg-canvas, var(--dsw-alias-bg-base)) !important;
  background-image: none !important;
  border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1));
  border-radius: 12px !important;
  color: var(--ink-primary, var(--dsw-alias-label-primary));
  font-family: var(--s03-font-sans, var(--dsw-font-family, sans-serif));
  font-variant-numeric: tabular-nums;
  text-autospace: normal;
}
.pmv2-lane {
  position: relative;
  background: var(--bg-l1, var(--dsw-alias-bg-layer-1)) !important;
  border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)) !important;
  border-radius: 12px !important;
  box-shadow: var(--specular-top, inset 0 1px 0 0 rgba(255, 255, 255, 0.06));
  overflow: hidden;
}
.pmv2-lane::before,
.pmv2-lane::after { content: none; display: none; }
.pmv2-card {
  border-radius: 8px !important;
  border-color: var(--border-hairline, var(--dsw-alias-border-l1));
}
.pmv2-card-active {
  background: var(--bg-l2, var(--dsw-alias-bg-layer-2)) !important;
  border-color: var(--border-hover, var(--dsw-alias-border-l2)) !important;
  box-shadow: var(--specular-top, inset 0 1px 0 0 rgba(255, 255, 255, 0.06));
}
.pmv2-card-retired {
  background: var(--bg-l1, var(--dsw-alias-bg-layer-1)) !important;
  border-style: dashed !important;
  opacity: 0.55;
  filter: none;
}
.pmv2-tabular, .pmv2-tabular * { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; text-autospace: normal; }
.pmv2-card-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.pmv2-session-capsules { display: flex; gap: 4px; align-items: center; overflow-x: auto; overflow-y: hidden; scrollbar-width: thin; padding: 1px 14px; flex: none; scroll-behavior: smooth; mask-image: linear-gradient(to right, transparent 0, black 12px, black calc(100% - 12px), transparent 100%); -webkit-mask-image: linear-gradient(to right, transparent 0, black 12px, black calc(100% - 12px), transparent 100%); }
.pmv2-session-capsule { flex: 0 0 auto; max-width: 220px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; line-height: 18px; min-height: 20px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.pmv2-session-capsule:hover { background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); }
.pmv2-session-capsule-active { border-color: var(--accent-link, var(--dsw-alias-brand-primary)); color: var(--accent-link, var(--dsw-alias-brand-primary)); font-weight: 600; }
.pmv2-nav-row { transition: background-color 120ms ease-out; }
.pmv2-nav-row:hover { background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); }
.pmv2-nav-row:focus-visible { outline: 2px solid var(--accent-link, var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))); outline-offset: -2px; }
.pmv2-nav-row-active { background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); box-shadow: inset 2px 0 0 0 var(--accent-link, var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))); }
.pmv2-nav-row-cursor:not(.pmv2-nav-row-active) { background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); box-shadow: inset 0 0 0 1px var(--border-hairline, var(--dsw-alias-border-l1)); }
.pmv2-nav-indicator { pointer-events: none; }
.pmv2-nav-list { scrollbar-width: thin; }
.pmv2-link { transition: opacity 120ms ease-out; }
.pmv2-lane-head-row { display: flex; align-items: center; gap: 5px; min-width: 0; }
.pmv2-lane-head-meta { display: flex; align-items: center; gap: 6px; min-width: 0; }
.pmv2-session-badge { display: inline-flex; align-items: center; gap: 3px; flex: none; }
/* Running card: a static instrument stripe, never a travelling rainbow. */
.pmv2-card-running { position: relative; box-shadow: inset 2px 0 0 0 var(--accent-link, var(--dsw-alias-brand-primary)), var(--specular-top, inset 0 1px 0 0 rgba(255, 255, 255, 0.06)); }
.pmv2-card-running::before { content: none; display: none; animation: none; }
/* Motion mode: 精简 disables the optical layer; the OS preference wins too. */
.pmv2-motion-reduced .pmv2-dot-run { animation: none !important; }
@media (prefers-reduced-motion: reduce) {
  .pmv2-dot-run { animation: none !important; }
  .pmv2-card { animation: none !important; }
}
/* Responsive: five columns stay on one row; narrow widths scroll-snap. */
@media (max-width: 1023px) {
  .pmv2-stages-grid {
    grid-template-columns: repeat(5, 240px) !important;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    padding-bottom: 4px;
  }
  .pmv2-stages-grid > [data-pm-lane-surface] { scroll-snap-align: start; }
}

/* ── Neural link layer (Step 2) ─────────────────────────────────────────── */
.pmv2-neural {
  position: absolute; inset: 0; width: 100%; height: 100%;
  pointer-events: none; z-index: 30; overflow: visible;
}
.pmv2-link { fill: none; stroke-width: 1.2; stroke-linecap: round; opacity: 0.62; }
.pmv2-link-live { stroke-dasharray: 5 6; animation: pmv2-dash 1.4s linear infinite; }
.pmv2-link-flash { stroke-dasharray: 150; stroke-dashoffset: 150; animation: pmv2-beam 240ms ease-out forwards; }
.pmv2-link-lineage { stroke-dasharray: 2 4; opacity: 0.4; }
@keyframes pmv2-dash { to { stroke-dashoffset: -22; } }
@keyframes pmv2-beam { to { stroke-dashoffset: 0; } }
.pmv2-xray [data-pm-xray="dim"] { opacity: 0.3; filter: saturate(0.4); }
.pmv2-xray .pmv2-link { opacity: 0.9; }
/* Pipe + tool list micro-motion */
.pmv2-pipe-new { animation: pmv2-pipe-in 180ms ease-out both; }
@keyframes pmv2-pipe-in {
  from { opacity: 0; transform: translateX(-4px); }
  to { opacity: 1; transform: none; }
}
.pmv2-pipe-wait { box-shadow: inset 2px 0 0 0 var(--dsw-alias-state-warn-primary); }
.pmv2-deliver-ready { border-color: var(--dsw-alias-state-warn-primary) !important; }
.pmv2-tool-new { background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); }
.pmv2-budget-head, .pmv2-budget-head-warn { box-shadow: none; }
/* Narrow-screen mini rail: five state nodes replacing the cross-lane links. */
.pmv2-mini-rail { display: none; gap: 4px; align-items: center; }
@media (max-width: 1023px) { .pmv2-mini-rail { display: flex; } }
/* Emergency blackout: links cut to the error ink and die in 150ms. */
.pmv2-blackout .pmv2-link { stroke: var(--dsw-alias-state-error-primary) !important; animation: pmv2-blackout 150ms ease-out both; }
@keyframes pmv2-blackout { from { opacity: 1; } to { opacity: 0; } }

.pmv2-card-arrive { animation: pmv2-s03-arrive 180ms ease-out both; }
@keyframes pmv2-s03-arrive {
  from { opacity: 0; transform: translateY(2px); }
  to { opacity: 1; transform: none; }
}
.pmv2-card-bounce { animation: none; }
.pmv2-tool-pulse { animation: none; opacity: 1; }
.pmv2-human-pass { box-shadow: inset 0 0 0 1px var(--dsw-alias-state-warn-primary), var(--specular-top, inset 0 1px 0 0 rgba(255, 255, 255, 0.06)); }
.pmv2-motion-reduced .pmv2-link,
.pmv2-motion-reduced .pmv2-card-arrive,
.pmv2-motion-reduced .pmv2-card-bounce,
.pmv2-motion-reduced .pmv2-tool-pulse,
.pmv2-motion-reduced .pmv2-human-pass { animation: none !important; }

/* Dedicated 28px fibre corridor between the pipe strip and the lanes: one
   centred hairline, no scan-line texture. */
.pmv2-bus-channel {
  background-image: linear-gradient(to bottom, transparent 0, var(--dsw-alias-border-l1) 10%, var(--dsw-alias-border-l1) 90%, transparent 100%);
  background-size: 1px 100%;
  background-position: center;
  background-repeat: no-repeat;
  border-radius: 0;
  pointer-events: none;
}
.pmv2-pipe-row[data-pm-pipe-hover="1"], .pmv2-pipe-row:hover {
  background-color: var(--bg-l2, var(--dsw-alias-bg-layer-2));
  box-shadow: inset 2px 0 0 0 var(--dsw-alias-border-selected);
}
@media (prefers-reduced-motion: reduce) {
  .pmv2-link-live, .pmv2-link-flash, .pmv2-pipe-new, .pmv2-card-arrive, .pmv2-tool-new, .pmv2-blackout .pmv2-link { animation: none !important; }
}

`
    // Workspace board (level 1): six columns of task cards above the five-lane
    // task detail. Tokens only — no raw colours — so S03 stays the single skin.
    const BOARD_CSS = `
.pmv2-board { display: flex; flex-direction: column; gap: 8px; flex: 1 1 auto; min-height: 0; min-width: 0; font-variant-numeric: tabular-nums; }
.pmv2-board-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.pmv2-board-title { margin: 0; font-size: 14px; font-weight: 600; letter-spacing: -0.01em; color: var(--ink-primary, var(--dsw-alias-label-primary)); }
.pmv2-board-chip { display: inline-flex; align-items: center; gap: 3px; padding: 0 6px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: 999px; font-size: 10px; line-height: 17px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); white-space: nowrap; }
.pmv2-board-chip--warn { color: var(--dsw-alias-state-warn-primary); border-color: var(--dsw-alias-state-warn-primary); }
.pmv2-board-chip--good { color: var(--dsw-alias-state-success-primary); }
.pmv2-board-chip--error { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.pmv2-board-banner { display: flex; align-items: center; gap: 6px; padding: 5px 8px; border: 1px solid var(--dsw-alias-state-warn-primary); border-radius: var(--dsw-radius-md, 8px); font-size: 11px; line-height: 1.4; color: var(--dsw-alias-state-warn-primary); }
.pmv2-board-toolbar { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; min-width: 0; }
.pmv2-board-btn { font: inherit; font-size: 11px; line-height: 1.3; padding: 3px 8px; min-height: 24px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--ink-primary, var(--dsw-alias-label-primary)); cursor: pointer; white-space: nowrap; }
.pmv2-board-btn:hover:not(:disabled) { border-color: var(--border-hover, var(--dsw-alias-border-l2)); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); }
.pmv2-board-btn:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.pmv2-board-btn:disabled { opacity: 0.45; cursor: default; }
.pmv2-board-btn[aria-pressed="true"] { border-color: var(--accent-link, var(--dsw-alias-brand-primary)); color: var(--accent-link, var(--dsw-alias-brand-primary)); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); }
.pmv2-board-btn--primary { background: var(--cta-white-bg, var(--dsw-alias-button-primary-fill)); color: var(--cta-white-ink, var(--dsw-alias-label-primary-foreground)); border-color: var(--cta-white-bg, var(--dsw-alias-button-primary-fill)); font-weight: 600; }
.pmv2-board-btn--primary:hover:not(:disabled) { background: var(--cta-white-hover, var(--dsw-alias-button-primary-hover)); color: var(--cta-white-ink, var(--dsw-alias-label-primary-foreground)); }
.pmv2-board-btn--danger { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.pmv2-board-cols { display: flex; gap: 6px; align-items: flex-start; overflow-x: auto; flex: 1 1 auto; min-height: 0; padding-bottom: 4px; scrollbar-width: thin; }
.pmv2-board-col { flex: 1 1 0; min-width: 138px; display: flex; flex-direction: column; gap: 6px; padding: 6px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-lg, 12px); background: var(--bg-l1, var(--dsw-alias-bg-layer-1)); box-shadow: var(--specular-top, none); min-width: 0; }
.pmv2-board-col--archived { flex: 0.8 1 0; opacity: 0.85; }
.pmv2-board-colhead { display: flex; align-items: center; justify-content: space-between; gap: 4px; padding-bottom: 4px; border-bottom: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); font-size: 10px; font-weight: 600; letter-spacing: 0.02em; text-transform: uppercase; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-colhead [data-pm-board-colcount] { font-variant-numeric: tabular-nums; color: var(--ink-muted, var(--dsw-alias-label-secondary)); }
.pmv2-board-empty { padding: 6px 2px; font-size: 10px; color: var(--ink-muted, var(--dsw-alias-label-secondary)); }
.pmv2-board-card { position: relative; display: flex; flex-direction: column; gap: 4px; padding: 7px 7px 6px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-md, 8px); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); cursor: pointer; transition: border-color 120ms ease-out, background-color 120ms ease-out; min-width: 0; }
.pmv2-board-card:hover { border-color: var(--border-hover, var(--dsw-alias-border-l2)); background: var(--bg-l3, var(--dsw-alias-bg-layer-3)); }
.pmv2-board-card:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.pmv2-board-card[data-pm-column="running"] { box-shadow: inset 2px 0 0 0 var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)), var(--specular-top, none); }
.pmv2-board-card[data-pm-column="validating"] { box-shadow: inset 2px 0 0 0 var(--accent-link, var(--dsw-alias-brand-primary)), var(--specular-top, none); }
.pmv2-board-card[data-pm-column="human_review"] { box-shadow: inset 2px 0 0 0 var(--dsw-alias-state-warn-primary), var(--specular-top, none); }
.pmv2-board-card[data-pm-column="archived"] { box-shadow: inset 2px 0 0 0 var(--dsw-alias-state-success-primary, var(--dsw-alias-border-l1)), var(--specular-top, none); }
.pmv2-board-cardtitle { font-size: 11.5px; font-weight: 600; line-height: 1.35; color: var(--ink-primary, var(--dsw-alias-label-primary)); overflow-wrap: anywhere; }
.pmv2-board-cardmeta { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; font-size: 9.5px; color: var(--ink-muted, var(--dsw-alias-label-secondary)); }
.pmv2-board-cardactions { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 1px; }
.pmv2-board-cardactions .pmv2-board-btn { font-size: 10px; min-height: 21px; padding: 2px 5px; }
.pmv2-board-detail { display: flex; flex-direction: column; gap: 3px; padding: 5px 1px 1px; border-top: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); font-size: 10px; line-height: 1.45; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); overflow-wrap: anywhere; }
.pmv2-board-detail b { color: var(--ink-primary, var(--dsw-alias-label-primary)); font-weight: 600; }
.pmv2-board-form { display: flex; flex-direction: column; gap: 6px; padding: 8px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-lg, 12px); background: var(--bg-l1, var(--dsw-alias-bg-layer-1)); }
.pmv2-board-formrow { display: flex; gap: 6px; flex-wrap: wrap; align-items: flex-end; }
.pmv2-board-field { display: flex; flex-direction: column; gap: 2px; font-size: 10px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); min-width: 0; }
.pmv2-board-input { font: inherit; font-size: 11.5px; line-height: 1.4; padding: 4px 6px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-md, 8px); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); color: var(--ink-primary, var(--dsw-alias-label-primary)); min-width: 0; }
.pmv2-board-input:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.pmv2-board-checks { display: flex; flex-wrap: wrap; gap: 4px 8px; }
.pmv2-board-check { display: inline-flex; align-items: center; gap: 3px; font-size: 10.5px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-msg { font-size: 11px; line-height: 1.4; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-msg--error { color: var(--dsw-alias-state-error-primary); }
.pmv2-board-edges { display: flex; flex-wrap: wrap; gap: 4px 6px; align-items: center; padding-top: 4px; border-top: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); font-size: 10px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-edge { display: inline-flex; align-items: center; gap: 3px; padding: 2px 5px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-sm, 6px); background: var(--bg-l1, var(--dsw-alias-bg-layer-1)); }
.pmv2-board-edge .pmv2-board-btn { font-size: 9.5px; min-height: 19px; padding: 1px 4px; }
.pmv2-board-viewbar { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-sm, 6px); }
.pmv2-board-plan { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 5px 8px; border: 1px solid var(--dsw-alias-brand-primary); border-radius: var(--dsw-radius-md, 8px); font-size: 11px; line-height: 1.4; color: var(--ink-primary, var(--dsw-alias-label-primary)); }
.pmv2-board-plan--pending { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-primary); }
.pmv2-board-plan--failed { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.pmv2-board-plan--auto_started, .pmv2-board-plan--approved, .pmv2-board-plan--completed { border-color: var(--dsw-alias-state-success-primary); }
.pmv2-board-plan--dismissed { border-color: var(--dsw-alias-border-l2); color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-plan-risk { display: inline-flex; align-items: center; padding: 0 5px; border-radius: 999px; background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); font-size: 10px; }
.pmv2-board-drawer { position: fixed; top: 0; right: 0; bottom: 0; z-index: 40; width: 380px; max-width: 94vw; display: flex; flex-direction: column; gap: 8px; padding: 10px; overflow-y: auto; background: var(--bg-l1, var(--dsw-alias-bg-layer-1)); border-left: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); box-shadow: var(--shadow-overlay, 0 8px 30px rgba(0, 0, 0, 0.25)); font-variant-numeric: tabular-nums; }
.pmv2-board-drawerhead { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.pmv2-board-drawertitle { margin: 0; font-size: 13px; font-weight: 600; color: var(--ink-primary, var(--dsw-alias-label-primary)); }
.pmv2-board-drawerbody { display: flex; flex-direction: column; gap: 6px; font-size: 11px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-drawerbody b { color: var(--ink-primary, var(--dsw-alias-label-primary)); font-weight: 600; }
.pmv2-board-event { display: flex; flex-direction: column; gap: 1px; padding: 4px 6px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-sm, 6px); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); font-size: 10.5px; line-height: 1.4; }
.pmv2-gantt { display: flex; flex-direction: column; gap: 6px; flex: 1 1 auto; min-height: 0; min-width: 0; }
.pmv2-gantt-scroll { position: relative; flex: 1 1 auto; overflow: auto; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-lg, 12px); background: var(--bg-l1, var(--dsw-alias-bg-layer-1)); }
.pmv2-gantt-canvas { position: relative; min-width: 100%; }
.pmv2-gantt-row { position: absolute; left: 0; right: 0; display: flex; align-items: center; padding-top: 10px; box-sizing: border-box; border-bottom: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); cursor: pointer; }
.pmv2-gantt-row:hover { background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); }
.pmv2-gantt-row[data-pm-gantt-critical="true"] .pmv2-gantt-rowtitle { color: var(--dsw-alias-state-warn-primary); }
.pmv2-gantt-label { position: sticky; left: 0; z-index: 3; display: flex; flex-direction: column; gap: 1px; justify-content: center; height: 36px; max-height: 36px; padding: 0 8px; background: var(--bg-l1, var(--dsw-alias-bg-layer-1)); border-right: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); box-sizing: border-box; overflow: hidden; }
.pmv2-gantt-rowtitle { font-size: 11px; font-weight: 600; line-height: 1.25; color: var(--ink-primary, var(--dsw-alias-label-primary)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pmv2-gantt-rowmeta { display: flex; align-items: center; gap: 3px; min-height: 16px; font-size: 9.5px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); white-space: nowrap; overflow: hidden; }
.pmv2-gantt-rowmeta .pmv2-board-badge { height: 16px; padding: 0 4px; border-radius: 4px; font-size: 9px; }
.pmv2-gantt-rowmeta .pmv2-board-cardledger { margin-left: auto; padding-left: 4px; font-size: 9px; }
.pmv2-gantt-progress { flex: 0 0 2px; height: 2px; margin-top: 1px; }
.pmv2-gantt-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: rgba(255, 255, 255, 0.16); box-sizing: border-box; flex: 0 0 auto; }
.pmv2-gantt-dot--running { background: rgb(107, 115, 232); box-shadow: 0 0 0 2px rgba(107, 115, 232, 0.16); animation: pmv2-status-pulse 1.8s ease-in-out infinite; }
.pmv2-gantt-dot--validating { background: rgb(52, 211, 153); animation: pmv2-status-pulse 2.4s ease-in-out infinite; }
.pmv2-gantt-dot--human_review { background: rgb(251, 191, 36); animation: pmv2-status-pulse 2.6s ease-in-out infinite; }
.pmv2-gantt-dot--backlog, .pmv2-gantt-dot--ready_queued { background: transparent; box-shadow: inset 0 0 0 1.5px rgb(75, 85, 99); }
.pmv2-gantt-dot--archived { width: auto; height: auto; border-radius: 0; background: transparent; box-shadow: none; color: rgb(107, 114, 128); font-size: 11px; line-height: 1; }
.pmv2-gantt-row[data-pm-gantt-column="archived"] .pmv2-gantt-rowtitle { color: rgb(156, 163, 175); }
.pmv2-gantt-bar { position: absolute; top: calc(50% + 5px); transform: translateY(-50%); height: 20px; display: flex; overflow: hidden; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: 999px; background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); cursor: pointer; box-sizing: border-box; }
.pmv2-gantt-bar:hover { border-color: var(--border-hover, var(--dsw-alias-border-l2)); }
.pmv2-gantt-row[data-pm-gantt-critical="true"] .pmv2-gantt-bar { border-color: var(--dsw-alias-state-warn-primary); box-shadow: 0 0 0 1px var(--dsw-alias-state-warn-primary); }
.pmv2-gantt-seg { height: 100%; min-width: 1px; }
.pmv2-gantt-seg--orchestrate { background: rgb(107, 115, 232); }
.pmv2-gantt-seg--execute { background: rgb(56, 189, 248); }
.pmv2-gantt-seg--validate { background: rgb(52, 211, 153); }
.pmv2-gantt-seg--human { background: rgb(251, 191, 36); }
.pmv2-gantt-seg--archived { background: rgb(107, 114, 128); }
.pmv2-gantt-slot { position: absolute; top: calc(50% + 5px); transform: translateY(-50%); height: 18px; display: flex; align-items: center; justify-content: center; overflow: hidden; border: 1px dashed var(--border-strong, var(--dsw-alias-border-l2)); border-radius: 999px; background: transparent; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); font-size: 9.5px; white-space: nowrap; cursor: pointer; box-sizing: border-box; }
.pmv2-gantt-row[data-pm-gantt-critical="true"] .pmv2-gantt-slot { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-primary); }
.pmv2-gantt-nowline { position: absolute; top: 0; bottom: 0; width: 0; border-left: 1px dashed var(--dsw-alias-state-error-primary); pointer-events: none; z-index: 2; }
.pmv2-gantt-nowlabel { position: absolute; top: 1px; left: 3px; font-size: 9px; line-height: 1.2; color: var(--dsw-alias-state-error-primary); white-space: nowrap; }
.pmv2-gantt-deadline { position: absolute; top: 10px; bottom: 0; width: 0; border-left: 1.5px dashed var(--dsw-alias-state-warn-primary); pointer-events: none; z-index: 3; }
.pmv2-gantt-deadline--overdue { border-left-color: var(--dsw-alias-state-error-primary); }
.pmv2-gantt-deadlinelabel { position: absolute; top: 12px; left: 3px; font-size: 8.5px; line-height: 1.2; color: var(--dsw-alias-state-warn-primary); white-space: nowrap; }
.pmv2-gantt-deadline--overdue .pmv2-gantt-deadlinelabel { color: var(--dsw-alias-state-error-primary); }
.pmv2-gantt-head { position: absolute; left: 0; right: 0; top: 0; display: flex; align-items: center; font-size: 9.5px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); border-bottom: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); z-index: 1; }
.pmv2-gantt-head > span { position: absolute; top: 0; line-height: 24px; padding: 0 8px; white-space: nowrap; }
.pmv2-gantt-grid { position: absolute; pointer-events: none; background-image: linear-gradient(90deg, transparent 0, transparent 47px, var(--border-hairline, var(--dsw-alias-border-l1)) 47px, var(--border-hairline, var(--dsw-alias-border-l1)) 48px); background-repeat: no-repeat; }
.pmv2-gantt-detailwrap { flex: 0 0 auto; padding: 0 2px; }
.pmv2-board-btn--active { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); }
.pmv2-gantt-svg { position: absolute; top: 0; left: 0; overflow: visible; pointer-events: none; }
.pmv2-gantt-edge-hit { fill: none; stroke: transparent; stroke-width: 12; pointer-events: stroke; cursor: pointer; }
.pmv2-gantt-edge-path { fill: none; stroke: var(--ink-secondary, var(--dsw-alias-label-secondary)); stroke-width: 1.4; pointer-events: none; }
.pmv2-gantt-arrowhead { fill: var(--ink-secondary, var(--dsw-alias-label-secondary)); pointer-events: none; }
.pmv2-gantt-edge:hover .pmv2-gantt-edge-path { stroke: var(--dsw-alias-brand-primary); stroke-width: 2; }
.pmv2-gantt-edge:hover .pmv2-gantt-arrowhead { fill: var(--dsw-alias-brand-primary); }
.pmv2-gantt-edge[data-pm-gantt-edge-selected="true"] .pmv2-gantt-edge-path { stroke: var(--dsw-alias-brand-primary); stroke-width: 2.2; }
.pmv2-gantt-edge--critical .pmv2-gantt-edge-path { stroke: var(--dsw-alias-state-warn-primary); stroke-width: 2.2; }
.pmv2-gantt-edge--critical .pmv2-gantt-arrowhead { fill: var(--dsw-alias-state-warn-primary); }
.pmv2-gantt-tail { position: absolute; z-index: 4; width: 12px; height: 12px; border: 1.5px solid var(--dsw-alias-brand-primary); border-radius: 50%; background: var(--bg-l1, var(--dsw-alias-bg-layer-1)); cursor: crosshair; transform: translate(-50%, -50%); box-sizing: border-box; }
.pmv2-gantt-tail:hover { background: var(--dsw-alias-brand-primary); }
.pmv2-gantt-detail { display: flex; flex-wrap: wrap; gap: 5px 10px; padding: 5px 8px; margin: 0; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-md, 8px); font-size: 10.5px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-gantt-detail b { color: var(--ink-primary, var(--dsw-alias-label-primary)); }
.pmv2-gantt-bar[data-pm-gantt-critical="true"] { box-shadow: 0 0 0 1px var(--dsw-alias-state-warn-primary); }
.pmv2-board-toast { font-size: 10px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-search { position: relative; display: flex; align-items: center; flex: 0 1 200px; min-width: 130px; max-width: 260px; }
.pmv2-board-searchinput { width: 100%; box-sizing: border-box; min-height: 26px; padding: 3px 22px 3px 8px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-sm, 6px); background: var(--bg-l1, var(--dsw-alias-bg-layer-1)); color: var(--ink-primary, var(--dsw-alias-label-primary)); font-size: 11px; font-family: inherit; }
.pmv2-board-searchinput::placeholder { color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-searchinput:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.pmv2-board-searchclear { position: absolute; right: 3px; top: 50%; transform: translateY(-50%); display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); font-size: 12px; line-height: 1; cursor: pointer; }
.pmv2-board-searchclear:hover { background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); color: var(--ink-primary, var(--dsw-alias-label-primary)); }
.pmv2-board-searchcount { font-size: 10px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); white-space: nowrap; }
.pmv2-board-nomatch { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 6px 8px; border: 1px dashed var(--border-strong, var(--dsw-alias-border-l2)); border-radius: var(--dsw-radius-md, 8px); font-size: 11px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-btn--confirm { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.pmv2-board-kbd { display: inline-flex; align-items: center; padding: 0 4px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: 4px; background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); font-size: 9px; line-height: 14px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-shorthint { display: inline-flex; align-items: center; gap: 3px; font-size: 9.5px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); white-space: nowrap; }
.pmv2-palette-backdrop { position: fixed; inset: 0; z-index: 80; display: flex; align-items: flex-start; justify-content: center; padding-top: 12vh; background: var(--dsw-alias-bg-mask, rgba(15, 23, 42, 0.4)); }
.pmv2-palette { width: min(560px, 92vw); max-height: 70vh; display: flex; flex-direction: column; gap: 8px; padding: 10px; overflow: hidden; border: 1px solid var(--border-strong, var(--dsw-alias-border-l2)); border-radius: var(--dsw-radius-lg, 12px); background: var(--bg-l1, var(--dsw-alias-bg-layer-1)); box-shadow: var(--shadow-overlay, 0 12px 40px rgba(0, 0, 0, 0.3)); font-variant-numeric: tabular-nums; }
.pmv2-palette-full { display: flex; flex-direction: column; gap: 8px; width: 100%; min-height: 0; }
.pmv2-palette-title { margin: 0; font-size: 13px; font-weight: 600; color: var(--ink-primary, var(--dsw-alias-label-primary)); }
.pmv2-palette-input { width: 100%; box-sizing: border-box; min-height: 34px; padding: 6px 10px; border: 1px solid var(--dsw-alias-brand-primary); border-radius: var(--dsw-radius-md, 8px); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); color: var(--ink-primary, var(--dsw-alias-label-primary)); font-size: 13px; font-family: inherit; }
.pmv2-palette-input:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.pmv2-palette-list { display: flex; flex-direction: column; gap: 2px; overflow-y: auto; min-height: 0; padding: 2px; }
.pmv2-palette-group { display: flex; flex-direction: column; gap: 2px; }
.pmv2-palette-grouptitle { padding: 4px 6px 2px; font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-palette-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 5px 7px; border: 1px solid transparent; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--ink-primary, var(--dsw-alias-label-primary)); font-size: 12px; font-family: inherit; text-align: left; cursor: pointer; }
.pmv2-palette-item:hover, .pmv2-palette-item--active { background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); border-color: var(--dsw-alias-brand-primary); }
.pmv2-palette-itemtitle { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.pmv2-palette-itemhint { flex: 0 1 auto; max-width: 48%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-palette-footer { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; padding-top: 2px; font-size: 10px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-palette-empty { padding: 10px; font-size: 12px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-head { gap: 8px; min-height: 44px; padding: 5px 8px; flex-wrap: nowrap; overflow-x: auto; overflow-y: hidden; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-lg, 12px); background: linear-gradient(180deg, var(--bg-l2, var(--dsw-alias-bg-layer-2)), var(--bg-l1, var(--dsw-alias-bg-layer-1))); box-shadow: var(--specular-top, none); scrollbar-width: thin; }
.pmv2-board-ws { display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto; min-width: 0; }
.pmv2-board-wsicon { font-size: 12px; line-height: 1; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-wsselect { font: inherit; font-size: 11.5px; font-weight: 600; line-height: 1.3; max-width: 160px; padding: 4px 6px; border: 1px solid transparent; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--ink-primary, var(--dsw-alias-label-primary)); cursor: pointer; }
.pmv2-board-wsselect:hover, .pmv2-board-wsselect:focus-visible { border-color: var(--border-hover, var(--dsw-alias-border-l2)); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); outline: none; }
.pmv2-board-seg { display: inline-flex; align-items: center; gap: 2px; flex: 0 0 auto; padding: 2px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: var(--dsw-radius-sm, 6px); background: var(--bg-l1, var(--dsw-alias-bg-layer-1)); }
.pmv2-board-segbtn { font: inherit; font-size: 10.5px; line-height: 1.2; padding: 3px 8px; min-height: 23px; border: 0; border-radius: 4px; background: transparent; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); cursor: pointer; white-space: nowrap; }
.pmv2-board-segbtn:hover { color: var(--ink-primary, var(--dsw-alias-label-primary)); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); }
.pmv2-board-segbtn[aria-pressed="true"] { background: var(--bg-l3, var(--dsw-alias-bg-layer-3)); color: var(--ink-primary, var(--dsw-alias-label-primary)); font-weight: 600; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18); }
.pmv2-board-segbtn:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.pmv2-board-head .pmv2-board-search { flex: 0 1 160px; min-width: 96px; max-width: 220px; }
.pmv2-board-capsule { position: relative; display: inline-flex; align-items: center; gap: 6px; flex: 0 0 auto; max-width: 340px; min-height: 28px; padding: 4px 10px 5px; border: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); border-radius: 999px; background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); color: var(--ink-secondary, var(--dsw-alias-label-secondary)); font: inherit; font-size: 10.5px; line-height: 1.25; white-space: nowrap; cursor: pointer; overflow: hidden; font-variant-numeric: tabular-nums; }
.pmv2-board-capsule:hover { border-color: var(--border-hover, var(--dsw-alias-border-l2)); color: var(--ink-primary, var(--dsw-alias-label-primary)); }
.pmv2-board-capsule:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.pmv2-board-capsuleitem { display: inline-flex; align-items: center; gap: 3px; overflow: hidden; text-overflow: ellipsis; }
.pmv2-board-capsuleitem--warn { color: var(--dsw-alias-state-warn-primary); }
.pmv2-board-capsuleitem--error { color: var(--dsw-alias-state-error-primary); }
.pmv2-board-capsulesep { color: var(--ink-muted, var(--dsw-alias-label-secondary)); opacity: 0.6; }
.pmv2-board-capsulebar { position: absolute; left: 10px; right: 10px; bottom: 2px; height: 2px; border-radius: 2px; background: var(--border-hairline, var(--dsw-alias-border-l1)); overflow: hidden; }
.pmv2-board-capsulefill { display: block; height: 100%; border-radius: 2px; background: var(--dsw-alias-brand-primary); }
.pmv2-board-capsule--warn .pmv2-board-capsulefill { background: var(--dsw-alias-state-warn-primary); }
.pmv2-board-capsule--error .pmv2-board-capsulefill { background: var(--dsw-alias-state-error-primary); }

.pmv2-board-goalchip { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 300px; padding: 3px 10px; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 999px; background: rgb(18, 21, 28); color: rgba(226, 232, 240, 0.72); font-size: 11.5px; line-height: 1.5; cursor: pointer; overflow: hidden; }
.pmv2-board-goalchip:hover, .pmv2-board-goalchip:focus-visible { border-color: rgba(129, 140, 248, 0.6); color: rgb(243, 244, 246); }
.pmv2-board-goalchip.is-empty { color: rgba(148, 163, 184, 0.8); }
.pmv2-board-goalchip.is-planning { border-color: rgba(129, 140, 248, 0.45); color: rgb(199, 210, 254); }
.pmv2-board-goalchip.is-error { border-color: rgba(248, 113, 113, 0.45); color: rgb(252, 165, 165); }
.pmv2-board-goalchiplabel { flex: 0 0 auto; color: rgba(148, 163, 184, 0.9); font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.04em; }
.pmv2-board-goalchipvalue { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pmv2-board-goalchipclock { flex: 0 0 auto; color: rgb(165, 180, 252); font-variant-numeric: tabular-nums; }
.pmv2-board-spacer { flex: 1 1 auto; min-width: 2px; }
.pmv2-board-head .pmv2-board-btn { min-height: 28px; padding: 4px 9px; }
.pmv2-board-iconbtn { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; min-height: 28px; padding: 0 !important; font-size: 13px; line-height: 1; }
.pmv2-board-pausebtn { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-primary); }
.pmv2-board-resumebtn { border-color: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-state-success-primary); }
.pmv2-board-btn--cta { background: var(--cta-white-bg, var(--dsw-alias-button-primary-fill)); color: var(--cta-white-ink, var(--dsw-alias-label-primary-foreground)); border-color: var(--cta-white-bg, var(--dsw-alias-button-primary-fill)); font-weight: 600; }
.pmv2-board-btn--cta:hover:not(:disabled) { background: var(--cta-white-hover, var(--dsw-alias-button-primary-hover)); color: var(--cta-white-ink, var(--dsw-alias-label-primary-foreground)); }
.pmv2-board-btn--success { border-color: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-state-success-primary); font-weight: 600; }
.pmv2-board-btn--success:hover:not(:disabled) { background: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-label-primary-foreground); }
.pmv2-board-cols { align-items: stretch; gap: 8px; padding: 2px 2px 4px; overflow-x: auto; overflow-y: hidden; scrollbar-width: thin; }
.pmv2-board-col { --pm-rail: var(--border-strong, var(--dsw-alias-border-l2)); gap: 6px; padding: 8px; min-width: 156px; min-height: 0; max-height: 100%; overflow-y: auto; overflow-x: hidden; align-self: stretch; border-top: 2px solid var(--pm-rail); border-radius: 4px 4px var(--dsw-radius-lg, 12px) var(--dsw-radius-lg, 12px); background: linear-gradient(180deg, var(--bg-l1, var(--dsw-alias-bg-layer-1)), var(--bg-l2, var(--dsw-alias-bg-layer-2))); scrollbar-width: thin; }
.pmv2-board-col[data-pm-board-column="backlog"] { --pm-rail: var(--border-strong, var(--dsw-alias-border-l2)); }
.pmv2-board-col[data-pm-board-column="running"] { --pm-rail: var(--dsw-alias-state-info-primary, var(--dsw-alias-brand-primary)); }
.pmv2-board-col[data-pm-board-column="validating"] { --pm-rail: var(--dsw-alias-state-success-primary); }
.pmv2-board-col[data-pm-board-column="human_review"] { --pm-rail: var(--dsw-alias-state-warn-primary); }
.pmv2-board-col[data-pm-board-column="archived"] { --pm-rail: var(--border-strong, var(--dsw-alias-border-l2)); opacity: 0.88; }
.pmv2-board-col--folded { flex: 0 0 38px !important; min-width: 38px; max-width: 38px; padding: 8px 4px; overflow: hidden; align-items: center; cursor: pointer; }
.pmv2-board-rail { display: flex; flex-direction: column; align-items: center; gap: 8px; width: 100%; min-height: 0; border: 0; background: transparent; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); font: inherit; font-size: 10px; cursor: pointer; padding: 0; }
.pmv2-board-rail:hover { color: var(--ink-primary, var(--dsw-alias-label-primary)); }
.pmv2-board-railcount { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 4px; border-radius: 999px; background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); font-size: 9.5px; font-variant-numeric: tabular-nums; }
.pmv2-board-rail label { writing-mode: vertical-rl; letter-spacing: 0.08em; text-transform: uppercase; font-size: 9.5px; cursor: pointer; }
.pmv2-board-colhead { position: relative; padding-bottom: 6px; font-size: 9.5px; letter-spacing: 0.06em; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-coltitle { display: inline-flex; align-items: center; gap: 5px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pmv2-board-coldot { width: 6px; height: 6px; border-radius: 50%; background: var(--pm-rail); flex: 0 0 auto; }
.pmv2-board-colhead [data-pm-board-colcount] { display: inline-flex; align-items: center; justify-content: center; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 999px; background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); font-size: 9px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-empty { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: 10px 6px; border-radius: var(--dsw-radius-md, 8px); font-size: 10px; line-height: 1.45; color: var(--ink-muted, var(--dsw-alias-label-secondary)); }
.pmv2-board-addslot { width: 100%; padding: 12px 8px; border: 1px dashed var(--border-strong, var(--dsw-alias-border-l2)); border-radius: var(--dsw-radius-md, 8px); background: transparent; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); font: inherit; font-size: 10.5px; cursor: pointer; }
.pmv2-board-addslot:hover { border-color: var(--dsw-alias-brand-primary); color: var(--ink-primary, var(--dsw-alias-label-primary)); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); }
.pmv2-board-addslot:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.pmv2-board-readygroup { display: flex; flex-direction: column; gap: 6px; padding: 6px; border: 1px solid var(--dsw-alias-brand-primary); border-radius: var(--dsw-radius-md, 8px); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); }
.pmv2-board-readyhead { display: flex; align-items: center; gap: 5px; font-size: 9.5px; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-readyhead label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; letter-spacing: 0.03em; text-transform: uppercase; }
.pmv2-board-readyhead .pmv2-board-btn { font-size: 9.5px; min-height: 21px; padding: 2px 6px; }
.pmv2-board-groupsep { margin: 2px 0 0; padding-top: 6px; border-top: 1px dashed var(--border-hairline, var(--dsw-alias-border-l1)); font-size: 9px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--ink-muted, var(--dsw-alias-label-secondary)); }
.pmv2-board-card { gap: 10px; padding: 12px 14px; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 10px; background: rgb(18, 21, 28); transition: border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease, transform 150ms ease; }
.pmv2-board-card:hover { border-color: rgba(255, 255, 255, 0.18); background: rgb(23, 27, 36); box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35); transform: translateY(-1px); }
.pmv2-board-card[data-pm-column="running"] { box-shadow: none; }
.pmv2-board-card[data-pm-column="validating"] { box-shadow: none; }
.pmv2-board-card[data-pm-column="human_review"] { box-shadow: none; }
.pmv2-board-card[data-pm-column="archived"] { box-shadow: none; opacity: 0.65; }
.pmv2-board-card[data-pm-column="archived"]:hover { opacity: 1; box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35); }
.pmv2-board-card--conflict { border-color: rgba(248, 113, 113, 0.45) !important; background: rgba(248, 113, 113, 0.05) !important; }
.pmv2-board-cardhead { display: flex; align-items: flex-start; gap: 8px; min-width: 0; }
.pmv2-board-statuslight { flex: 0 0 auto; width: 7px; height: 7px; margin-top: 6px; border-radius: 50%; background: rgba(255, 255, 255, 0.16); box-sizing: border-box; }
.pmv2-board-card[data-pm-column="running"] .pmv2-board-statuslight { background: rgb(107, 115, 232); box-shadow: 0 0 0 3px rgba(107, 115, 232, 0.16); animation: pmv2-status-pulse 1.8s ease-in-out infinite; }
.pmv2-board-card[data-pm-column="validating"] .pmv2-board-statuslight { background: rgb(52, 211, 153); animation: pmv2-status-pulse 2.4s ease-in-out infinite; }
.pmv2-board-card[data-pm-column="human_review"] .pmv2-board-statuslight { background: rgb(251, 191, 36); animation: pmv2-status-pulse 2.6s ease-in-out infinite; }
.pmv2-board-card[data-pm-column="backlog"] .pmv2-board-statuslight, .pmv2-board-card[data-pm-column="ready_queued"] .pmv2-board-statuslight { background: transparent; box-shadow: inset 0 0 0 1.5px rgb(75, 85, 99); }
.pmv2-board-card[data-pm-column="archived"] .pmv2-board-statuslight, .pmv2-board-statuslight--done { width: auto; height: auto; margin-top: 5px; border-radius: 0; background: transparent; box-shadow: none; animation: none !important; color: rgb(107, 114, 128); font-size: 11px; line-height: 1; }
.pmv2-board-card--conflict .pmv2-board-statuslight { background: rgb(248, 113, 113) !important; box-shadow: 0 0 0 3px rgba(248, 113, 113, 0.16) !important; animation: none !important; }
.pmv2-board-card--queued .pmv2-board-statuslight { background: transparent; box-shadow: inset 0 0 0 1.5px rgb(75, 85, 99); }
.pmv2-board-cardtitle { flex: 1 1 auto; min-width: 0; font-size: 13.5px; font-weight: 600; line-height: 1.4; color: rgb(243, 244, 246); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; cursor: pointer; }
.pmv2-board-morebtn { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; min-height: 24px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: rgb(180, 186, 196); opacity: 0.45; line-height: 1; cursor: pointer; transition: opacity 150ms ease, background-color 150ms ease; }
.pmv2-board-card:hover .pmv2-board-morebtn, .pmv2-board-card:focus-within .pmv2-board-morebtn, .pmv2-board-morebtn[aria-expanded="true"] { opacity: 0.9; background: rgba(255, 255, 255, 0.08); color: rgb(243, 244, 246); }
.pmv2-board-morebtn:hover { opacity: 1; background: rgba(255, 255, 255, 0.08); }
.pmv2-board-morebtn:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.pmv2-board-cardschedule { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.pmv2-board-cardmeta { display: flex; align-items: center; gap: 5px; min-height: 20px; min-width: 0; overflow: hidden; }
.pmv2-board-badge { display: inline-flex; align-items: center; gap: 3px; height: 20px; padding: 0 6px; border-radius: 5px; font-size: 11px; font-weight: 500; line-height: 1; white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; box-sizing: border-box; flex: 0 0 auto; }
.pmv2-board-badge--branch { background: rgba(56, 189, 248, 0.10); color: rgb(125, 211, 252); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: -0.02em; }
.pmv2-board-badge--warn { background: rgba(245, 158, 11, 0.10); color: rgb(251, 191, 36); }
.pmv2-board-badge--run { background: rgba(255, 255, 255, 0.06); color: rgb(156, 163, 175); font-variant-numeric: tabular-nums; }
.pmv2-board-badge--execute { background: rgba(107, 115, 232, 0.10); color: rgb(165, 180, 252); }
.pmv2-board-badge--validate { background: rgba(52, 211, 153, 0.10); color: rgb(110, 231, 183); }
.pmv2-board-badge--human { background: rgba(251, 191, 36, 0.10); color: rgb(251, 191, 36); }
.pmv2-board-badge--retired, .pmv2-board-badge--idle { color: rgb(107, 114, 128); }
.pmv2-board-badge--dep { background: transparent; color: rgb(139, 148, 158); padding: 0 6px; font-variant-numeric: tabular-nums; }
.pmv2-board-badge--blocking { color: rgb(107, 114, 128); }
.pmv2-board-depcounts { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; flex: 0 0 auto; }
.pmv2-board-progress { display: flex; align-items: center; gap: 2px; width: 100%; height: 2px; }
.pmv2-board-progressseg { flex: 1 1 0; height: 2px; border-radius: 1px; background: rgba(255, 255, 255, 0.06); }
.pmv2-board-progressseg--done { background: rgb(156, 163, 175); }
.pmv2-board-progressseg--active[data-pm-task-stage-seg="ORCHESTRATE"] { background: rgb(107, 115, 232); }
.pmv2-board-progressseg--active[data-pm-task-stage-seg="EXECUTE"] { background: rgb(56, 189, 248); }
.pmv2-board-progressseg--active[data-pm-task-stage-seg="VALIDATE"] { background: rgb(52, 211, 153); }
.pmv2-board-progressseg--active[data-pm-task-stage-seg="HUMAN"] { background: rgb(251, 191, 36); }
.pmv2-board-cardid { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; color: rgb(107, 114, 128); letter-spacing: -0.02em; }
.pmv2-board-cardidentity { display: inline-flex; align-items: center; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: rgb(107, 114, 128); flex: 0 1 auto; }
.pmv2-board-legacytext { font-size: 10.5px; color: rgb(107, 114, 128); background: transparent; border: 0; padding: 0; }
.pmv2-board-cardprio { font-size: 10.5px; color: rgb(107, 114, 128); font-variant-numeric: tabular-nums; }
.pmv2-board-cardledger { display: inline-flex; align-items: center; margin-left: auto; flex: 0 0 auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.pmv2-board-cardcost { color: rgb(209, 213, 219); }
.pmv2-board-cardtokens { color: rgb(139, 148, 158); }
.pmv2-board-spendsep { color: rgb(107, 114, 128); }
.pmv2-board-cardfoot { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 8px; border-top: 1px solid rgba(255, 255, 255, 0.06); min-height: 0; margin-top: 0; box-sizing: border-box; }
.pmv2-board-cardactions { display: flex; align-items: center; gap: 8px; min-height: 0; margin-top: 0; }
.pmv2-board-cardprimary { font: inherit; font-size: 11px; line-height: 1.2; min-height: 26px; padding: 4px 10px; border-radius: 6px; cursor: pointer; white-space: nowrap; }
.pmv2-board-cardprimary:disabled { opacity: 0.45; cursor: default; }
.pmv2-board-cardprimary:focus-visible { outline: 2px solid rgb(107, 115, 232); outline-offset: 2px; }
.pmv2-board-cardprimary--next { border: 1px solid rgba(255, 255, 255, 0.12); background: rgba(255, 255, 255, 0.06); color: rgb(243, 244, 246); font-weight: 500; }
.pmv2-board-cardprimary--next:hover { border-color: rgba(107, 115, 232, 0.45); background: rgba(107, 115, 232, 0.16); }
.pmv2-board-cardprimary--accept { border: 1px solid rgb(52, 211, 153); background: rgb(52, 211, 153); color: rgb(11, 13, 18); font-weight: 600; }
.pmv2-board-cardprimary--accept:hover { filter: brightness(1.06); }
.pmv2-board-cardprimary--conflict { border: 1px solid rgb(248, 113, 113); background: transparent; color: rgb(248, 113, 113); font-weight: 600; }
.pmv2-board-cardprimary--conflict:hover { background: rgb(248, 113, 113); color: rgb(11, 13, 18); }
.pmv2-board-cardblocked { display: flex; align-items: center; gap: 6px; height: 28px; width: 100%; padding: 0 8px; border-radius: 6px; background: rgba(255, 255, 255, 0.03); color: rgb(139, 148, 158); font-size: 11px; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; box-sizing: border-box; }
.pmv2-board-cardblocked > span { overflow: hidden; text-overflow: ellipsis; }
.pmv2-board-cardchips { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.pmv2-board-cardchips .pmv2-board-chip { font-size: 10px; line-height: 16px; padding: 0 5px; }
.pmv2-board-cardtooltip { position: absolute; left: 8px; right: 8px; top: calc(100% + 4px); z-index: 30; padding: 8px 10px; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 8px; background: rgb(11, 13, 18); color: rgb(209, 213, 219); font-size: 11px; line-height: 1.45; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45); white-space: pre-wrap; overflow-wrap: anywhere; pointer-events: none; max-height: 180px; overflow: hidden; }
.pmv2-board-cardresult { margin: 0; padding: 6px 8px; border-radius: 6px; background: rgba(255, 255, 255, 0.04); color: rgb(209, 213, 219); font-size: 11px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
.pmv2-board-cardresult--error { color: rgb(248, 113, 113); background: rgba(248, 113, 113, 0.08); }
.pmv2-board-cardmenu { display: flex; flex-direction: column; gap: 2px; padding: 4px; border: 1px solid var(--border-hover, var(--dsw-alias-border-l2)); border-radius: var(--dsw-radius-md, 8px); background: var(--bg-l1, var(--dsw-alias-bg-layer-1)); box-shadow: var(--shadow-overlay, 0 8px 24px rgba(0, 0, 0, 0.25)); }
.pmv2-board-menuitem { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 5px 7px; border: 0; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--ink-primary, var(--dsw-alias-label-primary)); font: inherit; font-size: 10.5px; line-height: 1.3; text-align: left; cursor: pointer; }
.pmv2-board-menuitem:hover:not(:disabled) { background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); }
.pmv2-board-menuitem:disabled { opacity: 0.4; cursor: default; }
.pmv2-board-menuitem--danger { color: var(--dsw-alias-state-error-primary); }
.pmv2-board-menuitem--armed { background: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-label-primary-foreground); font-weight: 600; }
.pmv2-board-menuitem:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.pmv2-board-menuhint { padding: 3px 7px 1px; font-size: 9px; line-height: 1.4; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); border-top: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); margin-top: 2px; }
.pmv2-board-drawer--edit { z-index: 46; }
.pmv2-board-drawer--budget { z-index: 46; }
.pmv2-board-drawer--conflict { z-index: 46; }
.pmv2-board-formtitle { margin: 0; font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--ink-secondary, var(--dsw-alias-label-secondary)); }
.pmv2-board-drawersection { display: flex; flex-direction: column; gap: 5px; padding-top: 7px; border-top: 1px solid var(--border-hairline, var(--dsw-alias-border-l1)); }
.pmv2-board-drawerhint { font-size: 10px; line-height: 1.45; color: var(--ink-muted, var(--dsw-alias-label-secondary)); }
.pmv2-board-files { display: flex; flex-direction: column; gap: 3px; margin: 0; padding: 0; list-style: none; }
.pmv2-board-files li { padding: 4px 7px; border: 1px solid var(--dsw-alias-state-error-primary); border-radius: var(--dsw-radius-sm, 6px); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10px; color: var(--ink-primary, var(--dsw-alias-label-primary)); overflow-wrap: anywhere; }
.pmv2-board-kv { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 10.5px; }
.pmv2-board-kv b { font-weight: 600; color: var(--ink-primary, var(--dsw-alias-label-primary)); font-variant-numeric: tabular-nums; }

.pmv2-board:focus { outline: none; }
.pmv2-board-headleft { display: inline-flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; }
.pmv2-board-headright { display: inline-flex; align-items: center; gap: 5px; flex: 0 0 auto; margin-left: auto; }
.pmv2-board-capsulebar--warn .pmv2-board-capsulefill { background: var(--dsw-alias-state-warn-primary); }
.pmv2-board-capsulebar--error .pmv2-board-capsulefill { background: var(--dsw-alias-state-error-primary); }
.pmv2-board-capsuleitem.is-warn { color: var(--dsw-alias-state-warn-primary); }
.pmv2-board-capsuleitem.is-error { color: var(--dsw-alias-state-error-primary); }
.pmv2-board-cardmenu { position: absolute; top: 28px; right: 2px; z-index: 8; width: max-content; min-width: 136px; max-width: 210px; }
.pmv2-board-cardmenu[hidden] { display: none; }
.pmv2-board-menuitem { white-space: nowrap; }
.pmv2-board-port { position: absolute; top: 50%; width: 8px; height: 8px; box-sizing: border-box; transform: translateY(-50%); border: 1.5px solid rgb(129, 140, 248); border-radius: 50%; background: rgb(11, 13, 18); opacity: 0; pointer-events: none; z-index: 6; cursor: crosshair; transition: opacity 150ms ease, width 150ms ease, height 150ms ease, background-color 150ms ease, border-color 150ms ease; }
.pmv2-board-port--in { left: -4px; }
.pmv2-board-port--out { right: -4px; }
.pmv2-board-port[data-pm-port-state="edge"] { width: 6px; height: 6px; opacity: 1; border: 0; background: rgba(129, 140, 248, 0.55); box-shadow: 0 0 0 2px rgb(11, 13, 18); pointer-events: auto; }
.pmv2-board-port[data-pm-port-state="edge"].pmv2-board-port--in { left: -3px; }
.pmv2-board-port[data-pm-port-state="edge"].pmv2-board-port--out { right: -3px; }
.pmv2-board-card:hover .pmv2-board-port, .pmv2-board-card:focus-within .pmv2-board-port, .pmv2-board-card--xray .pmv2-board-port { opacity: 1; pointer-events: auto; width: 10px; height: 10px; background: rgb(11, 13, 18); border: 1.5px solid rgb(129, 140, 248); box-shadow: 0 0 0 2px rgb(11, 13, 18); }
.pmv2-board-card:hover .pmv2-board-port--in, .pmv2-board-card:focus-within .pmv2-board-port--in, .pmv2-board-card--xray .pmv2-board-port--in { left: -5px; }
.pmv2-board-card:hover .pmv2-board-port--out, .pmv2-board-card:focus-within .pmv2-board-port--out, .pmv2-board-card--xray .pmv2-board-port--out { right: -5px; }
.pmv2-board-card[data-pm-drag-state="valid"] .pmv2-board-port--in { opacity: 1; pointer-events: auto; width: 12px; height: 12px; left: -6px; background: rgb(11, 13, 18); border: 1.5px solid rgb(129, 140, 248); box-shadow: 0 0 0 3px rgba(129, 140, 248, 0.22); animation: pmv2-port-pulse 1.2s ease-in-out infinite; }
.pmv2-board-card[data-pm-drag-state="invalid"] .pmv2-board-port--in { opacity: 0.35; pointer-events: none; background: transparent; border-color: rgb(107, 114, 128); }
.pmv2-board-card[data-pm-drag-state="source"] .pmv2-board-port--out { opacity: 1; width: 10px; height: 10px; background: rgb(11, 13, 18); border: 1.5px solid rgb(129, 140, 248); }
.pmv2-board-card--dim { opacity: 0.35; }
.pmv2-board-card--xray { opacity: 1; }
.pmv2-board-card[data-pm-column].pmv2-board-card--xray { border-color: rgba(129, 140, 248, 0.75); box-shadow: 0 0 0 2px rgba(129, 140, 248, 0.16); }
.pmv2-board-edge--xray { border-color: var(--dsw-alias-brand-primary); background: var(--bg-l2, var(--dsw-alias-bg-layer-2)); color: var(--ink-primary, var(--dsw-alias-label-primary)); }
.pmv2-board-edge[data-pm-edge-xray="dim"] { opacity: 0.45; }
.pmv2-board-bodywrap { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; min-width: 0; }
.pmv2-board { background: rgb(11, 13, 18); color: rgb(243, 244, 246); }
.pmv2-board-head { background: rgb(18, 21, 28); border-color: rgba(255, 255, 255, 0.08); box-shadow: none; }
.pmv2-board-wsicon { color: rgb(156, 163, 175); }
.pmv2-board-wsselect { color: rgb(243, 244, 246); }
.pmv2-board-wsselect:hover, .pmv2-board-wsselect:focus-visible { background: rgba(255, 255, 255, 0.06); border-color: rgba(255, 255, 255, 0.12); }
.pmv2-board-seg { background: rgb(11, 13, 18); border-color: rgba(255, 255, 255, 0.08); }
.pmv2-board-segbtn { color: rgb(156, 163, 175); }
.pmv2-board-segbtn:hover { color: rgb(243, 244, 246); background: rgba(255, 255, 255, 0.06); }
.pmv2-board-segbtn[aria-pressed="true"] { background: rgba(255, 255, 255, 0.08); color: rgb(243, 244, 246); box-shadow: none; }
.pmv2-board-capsule { background: rgba(255, 255, 255, 0.04); border-color: rgba(255, 255, 255, 0.08); color: rgb(156, 163, 175); }
.pmv2-board-capsule:hover { border-color: rgba(255, 255, 255, 0.16); color: rgb(243, 244, 246); }
.pmv2-board-capsulefill { background: rgb(107, 115, 232); }
.pmv2-board-btn { background: rgba(255, 255, 255, 0.05); border-color: rgba(255, 255, 255, 0.10); color: rgb(229, 231, 235); }
.pmv2-board-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.09); border-color: rgba(255, 255, 255, 0.18); }
.pmv2-board-iconbtn { background: transparent; border-color: transparent; color: rgb(156, 163, 175); }
.pmv2-board-iconbtn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.08); color: rgb(243, 244, 246); }
.pmv2-board-btn--cta { background: rgb(107, 115, 232); border-color: rgb(107, 115, 232); color: rgb(255, 255, 255); }
.pmv2-board-btn--cta:hover:not(:disabled) { background: rgb(125, 133, 242); border-color: rgb(125, 133, 242); color: rgb(255, 255, 255); }
.pmv2-board-btn--success { background: rgba(52, 211, 153, 0.08); border-color: rgba(52, 211, 153, 0.45); color: rgb(110, 231, 183); }
.pmv2-board-pausebtn { background: rgba(251, 191, 36, 0.08); border-color: rgba(251, 191, 36, 0.40); color: rgb(251, 191, 36); }
.pmv2-board-btn--stop, .pmv2-board-btn--danger { background: rgba(248, 113, 113, 0.06); border-color: rgba(248, 113, 113, 0.45); color: rgb(248, 113, 113); }
.pmv2-board-btn--stop[data-pm-board-stop="confirm"], .pmv2-board-btn--danger[data-pm-board-stop="confirm"] { background: rgb(248, 113, 113); border-color: rgb(248, 113, 113); color: rgb(11, 13, 18); font-weight: 600; }
.pmv2-board-cols { background: transparent; }
.pmv2-board-col { background: rgb(18, 21, 28); border-color: rgba(255, 255, 255, 0.06); border-top: 2px solid var(--pm-rail); border-radius: 4px 4px 10px 10px; }
.pmv2-board-col[data-pm-board-column="backlog"] { --pm-rail: rgb(107, 114, 128); }
.pmv2-board-col[data-pm-board-column="running"] { --pm-rail: rgb(56, 189, 248); }
.pmv2-board-col[data-pm-board-column="validating"] { --pm-rail: rgb(52, 211, 153); }
.pmv2-board-col[data-pm-board-column="human_review"] { --pm-rail: rgb(251, 191, 36); }
.pmv2-board-col[data-pm-board-column="archived"] { --pm-rail: rgb(75, 85, 99); opacity: 0.88; }
.pmv2-board-colhead { color: rgb(156, 163, 175); border-bottom-color: rgba(255, 255, 255, 0.06); }
.pmv2-board-colhead [data-pm-board-colcount] { background: rgba(255, 255, 255, 0.06); color: rgb(156, 163, 175); }
.pmv2-board-empty { color: rgb(107, 114, 128); }
.pmv2-board-addslot { background: rgba(255, 255, 255, 0.02); border-color: rgba(255, 255, 255, 0.14); color: rgb(156, 163, 175); }
.pmv2-board-addslot:hover { border-color: rgba(107, 115, 232, 0.6); background: rgba(107, 115, 232, 0.08); color: rgb(243, 244, 246); }
.pmv2-board-readygroup { background: rgba(107, 115, 232, 0.06); border-color: rgba(107, 115, 232, 0.35); }
.pmv2-board-readyhead { color: rgb(165, 180, 252); }
.pmv2-board-readyhead .pmv2-board-btn { background: rgba(107, 115, 232, 0.16); border-color: rgba(107, 115, 232, 0.45); color: rgb(199, 210, 254); }
.pmv2-board-groupsep { color: rgb(107, 114, 128); border-top-color: rgba(255, 255, 255, 0.08); }
.pmv2-board-rail { color: rgb(156, 163, 175); }
.pmv2-board-railcount { background: rgba(255, 255, 255, 0.06); color: rgb(156, 163, 175); }
.pmv2-board-cardmenu { background: rgb(22, 27, 36); border-color: rgba(255, 255, 255, 0.12); box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45); }
.pmv2-board-menuitem { color: rgb(209, 213, 219); }
.pmv2-board-menuitem:hover:not(:disabled) { background: rgba(255, 255, 255, 0.08); color: rgb(243, 244, 246); }
.pmv2-board-menuitem--danger { color: rgb(248, 113, 113); }
.pmv2-board-menuitem--danger:hover:not(:disabled) { background: rgba(248, 113, 113, 0.12); color: rgb(252, 165, 165); }
.pmv2-board-menuitem[data-pm-card-action-armed="true"] { background: rgba(248, 113, 113, 0.16); border-color: rgba(248, 113, 113, 0.45); color: rgb(252, 165, 165); font-weight: 600; }
.pmv2-board-menuhint { color: rgb(107, 114, 128); }
.pmv2-board-drawer { background: rgb(18, 21, 28); border-color: rgba(255, 255, 255, 0.08); color: rgb(243, 244, 246); }
.pmv2-board-formtitle { color: rgb(243, 244, 246); }
.pmv2-board-drawerhint { color: rgb(107, 114, 128); }
.pmv2-board-drawersection { color: rgb(156, 163, 175); border-color: rgba(255, 255, 255, 0.08); }
.pmv2-board-picker { display: flex; flex-direction: column; gap: 6px; padding: 8px; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 8px; background: rgba(255, 255, 255, 0.02); }
.pmv2-board-pickertitle { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.pmv2-board-pickersource { font-size: 9.5px; line-height: 1.4; color: rgb(107, 114, 128); }
.pmv2-board-pickersource.is-dirty { color: rgb(251, 191, 36); }
.pmv2-board-pickerfield, .pmv2-board-pickerfoot .pmv2-board-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.pmv2-board-pickerfield .pmv2-board-input, .pmv2-board-pickerfoot .pmv2-board-input { width: 100%; min-width: 0; }
.pmv2-board-pickerfoot { display: flex; align-items: flex-end; gap: 6px; }
.pmv2-board-pickerfoot .pmv2-board-field { flex: 1 1 auto; }
.pmv2-board-pickerfoot .pmv2-board-btn { flex: 0 0 auto; }
.pmv2-board-orchsession { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.pmv2-board-orchsession .pmv2-board-msg { overflow-wrap: anywhere; }
.pmv2-board-plan { flex-wrap: wrap; }
@keyframes pmv2-status-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
@keyframes pmv2-port-pulse { 0%, 100% { box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.16); } 50% { box-shadow: 0 0 0 6px rgba(52, 211, 153, 0.04); } }
@media (max-width: 960px) {
  .pmv2-board-head { flex-wrap: wrap; overflow: visible; }
  .pmv2-board-head .pmv2-board-search { flex: 1 1 140px; max-width: none; }
}
@media (max-width: 720px) {
  .pmv2-board-search { flex: 1 1 100%; max-width: none; }
  .pmv2-board-col { min-width: 126px; }
  .pmv2-board-cols { scroll-snap-type: x proximity; }
  .pmv2-board-drawer { width: 100vw; max-width: 100vw; }
}
@media (prefers-reduced-motion: reduce) {
  .pmv2-board-card, .pmv2-board-btn { transition: none !important; }
}
`
    const LANES = ['IDLE', 'RUN', 'APPROVE']
    /**
     * The pipeline redesign: task stages in information-flow order. Each stage
     * owns sessions (or derived work) and communicates only through the stage
     * pipe; the chat dock remains the single input surface.
     */
    const STAGES = ['ORCHESTRATE', 'EXECUTE', 'TOOLS', 'VALIDATE', 'HUMAN']
    /** Stages a session may be assigned to (TOOLS/HUMAN are derived surfaces). */
    const ASSIGNABLE_STAGES = ['ORCHESTRATE', 'EXECUTE', 'VALIDATE']
    // Asymmetric lane widths: EXECUTE and HUMAN carry far more rows than the
    // others, so a strict 5-way split truncates them too early.
    const STAGE_WIDTHS = { ORCHESTRATE: 0.9, EXECUTE: 1.3, TOOLS: 1, VALIDATE: 1, HUMAN: 1.2 }
    // Pipeline playbooks: one click fills goal, stage contracts, budget and the
    // optional read-only VALIDATE policy for an empty pipeline.
    const PIPELINE_TEMPLATES = [
      {
        id: 'code',
        labelKey: 'pipeline.template.code',
        goal: '实现并验证当前工作区的功能变更',
        contracts: {
          EXECUTE: { output: '可运行的变更与变更说明', acceptance: '构建/测试通过，无回归' },
          VALIDATE: { input: '执行体的交付物与证据', output: '放行或打回理由', acceptance: '独立验证，不得自审' },
        },
        maxTurns: 20,
        readonly: true,
      },
      {
        id: 'bugfix',
        labelKey: 'pipeline.template.bugfix',
        goal: '复现并修复报告的缺陷，附带回归测试',
        contracts: {
          EXECUTE: { output: '根因说明、修复 diff 与回归测试', acceptance: '复现用例由红转绿，无新增回归' },
          VALIDATE: { input: '修复 diff 与测试结果', output: '放行或打回理由', acceptance: '只读验证：先复现再验证修复' },
        },
        maxTurns: 15,
        readonly: true,
      },
      {
        id: 'research',
        labelKey: 'pipeline.template.research',
        goal: '调研问题并产出带证据的结论文档',
        contracts: {
          EXECUTE: { output: '结构化调研笔记与引用来源', acceptance: '关键结论均有可核对来源' },
          VALIDATE: { input: '调研笔记', output: '事实核查结论', acceptance: '抽查引用，指出无依据的断言' },
        },
        maxTurns: 12,
        readonly: true,
      },
    ]
    // Tactical Obsidian Telemetry: five-lane optical spectrum. L0/L1/L2/L3
    // materials live in the panel stylesheet; these are the only lane hues.
    // S03 stage encodings stay inside the charcoal ladder: muted instrument
    // hues mark the five stages without turning the board into a rainbow.
    const STAGE_COLORS = {
      ORCHESTRATE: 'rgb(124, 136, 245)',
      EXECUTE: 'rgb(111, 168, 201)',
      TOOLS: 'rgb(156, 143, 224)',
      VALIDATE: 'rgb(111, 191, 154)',
      HUMAN: 'rgb(214, 164, 92)',
    }
    const STAGE_ACCENTS = {
      ORCHESTRATE: 'rgb(150, 160, 250)',
      EXECUTE: 'rgb(139, 190, 219)',
      TOOLS: 'rgb(180, 170, 236)',
      VALIDATE: 'rgb(140, 211, 177)',
      HUMAN: 'rgb(229, 187, 128)',
    }
    const STAGE_GLOWS = {
      ORCHESTRATE: 'rgba(124, 136, 245, 0.10)',
      EXECUTE: 'rgba(111, 168, 201, 0.10)',
      TOOLS: 'rgba(156, 143, 224, 0.10)',
      VALIDATE: 'rgba(111, 191, 154, 0.10)',
      HUMAN: 'rgba(214, 164, 92, 0.10)',
    }
    // A stable colour fingerprint per session: the same badge colour is used on
    // the member card and on every tool row that session produced.
    const SESSION_TAG_COLORS = [
      'rgb(124, 136, 245)', 'rgb(111, 191, 154)', 'rgb(214, 164, 92)', 'rgb(156, 143, 224)',
      'rgb(111, 168, 201)', 'rgb(224, 128, 128)', 'rgb(154, 164, 176)', 'rgb(200, 180, 120)',
    ]
    const TABULAR = { fontVariantNumeric: 'tabular-nums', fontFeatureSettings: '"tnum"' }
    function sessionTag(id) {
      const raw = String(id ?? '').replace(/^session-/, '')
      if (raw.length === 0) return '#0000'
      if (raw.length <= 12) return `#${raw}`
      return `#${raw.slice(-6)}`
    }
    function sessionTagColor(id) {
      const clean = String(id ?? '').replace(/[^0-9a-fA-F]/g, '')
      let hash = 0
      for (const char of clean) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
      return SESSION_TAG_COLORS[hash % SESSION_TAG_COLORS.length]
    }
    function sessionBadge(id) {
      return h('span', {
        key: 'tag', 'data-pm-session-badge': sessionTag(id),
        title: String(id ?? ''),
        style: {
          ...TABULAR, display: 'inline-flex', alignItems: 'center', gap: 3, flex: 'none',
          fontSize: 10, letterSpacing: '0.02em', color: 'var(--dsw-alias-label-secondary)',
        },
      }, [
        h('span', {
          key: 'dot', 'aria-hidden': 'true',
          style: { width: 6, height: 6, borderRadius: 999, background: sessionTagColor(id), flex: 'none' },
        }),
        sessionTag(id),
      ])
    }
    /** Strip the seeded system prompt from a card title; keep real titles. */
    function displayCardTitle(rawTitle, id, index) {
      const raw = String(rawTitle ?? '').trim()
      const stripped = raw
        .replace(/^You are (?:the )?[A-Za-z ]{0,40}(?:stage|agent)[^.]*\.?\s*/i, '')
        .replace(/^你(?:是|负责)[^，,。:：]{0,30}(?:执行体|验证体|编排|执行|验证)[^，,。:：]{0,20}[，,。:：]\s*/i, '')
        .replace(/^你(?:是|负责)[^，,。:：]{0,30}[，,。:：]\s*/i, '')
        .replace(/^(?:负责|请|需要)\s*/, '')
        .trim()
      if (stripped.length > 0 && stripped !== raw) return stripped
      if (stripped.length > 0) return stripped
      return `${translate('pipeline.cardRole')} #${Number(index) + 1}`
    }
    /** Strip the fixed recruit role template from a legacy title. */
    function sanitizeAgentTitle(rawTitle) {
      return String(rawTitle ?? '')
        .replace(/^You are (?:the )?(?:EXECUTE|VALIDATE|ORCHESTRATE) stage\b[:.,\-\s]*/i, '')
        .replace(/^You are (?:the )?[A-Za-z ]{0,40}(?:stage|agent)[^.]*\.?\s*/i, '')
        .replace(/^你(?:是|负责)[^，,。:：]{0,30}(?:执行体|验证体|编排|执行|验证)[^，,。:：]{0,20}[，,。:：]\s*/i, '')
        .replace(/^你(?:是|负责)[^，,。:：]{0,30}[，,。:：]\s*/i, '')
        .replace(/^(?:负责|请|需要)\s*/, '')
        .replace(/\s+of the pipeline rooted at\s+[0-9a-f-]+[.!]?\s*$/i, '')
        .replace(/\s*·\s*(?:idle|running|waiting|busy|空闲|运行中|等待|忙碌)\s*$/i, '')
        .replace(/[\s:：,，.。]+$/g, '')
        .trim()
    }

    /** Stable semantic card title: cleaned title > memberMeta > stage #seq. */
    function semanticMemberTitle({ rawTitle, id, index = 0, memberMeta, stage, seq, duplicate = false } = {}) {
      const cleaned = sanitizeAgentTitle(rawTitle)
      const fallback = sanitizeAgentTitle(memberMeta?.displayName)
      const stageBase = translate(stage === 'VALIDATE' ? 'pipeline.memberBase.validate'
        : stage === 'ORCHESTRATE' ? 'pipeline.memberBase.orchestrate' : 'pipeline.memberBase.execute')
      // memberMeta is the backend-authoritative semantic name; a live Host
      // title may still be the auto-generated task phrase, so prefer the PM
      // name whenever one exists.
      let title = fallback
      if (title === '') title = cleaned
      if (title === '' || title === String(id ?? '')) title = fallback
      if (title === '') title = `${stageBase} #${Math.max(1, Number(seq) || Number(index) + 1)}`
      if (duplicate === true && Array.from(title).length > 0
        && sanitizeAgentTitle(memberMeta?.displayName) !== title) {
        title = `${title} · #${Math.max(1, Number(seq) || Number(index) + 1)}`
      }
      return title
    }

    /** Compact model chip label: `v4-pro`, `v4.1-flash`, `qwen3.8`, `M4`. */
    function shortModelName(route) {
      const raw = String(route ?? '').replace(/^.*\//, '').trim()
      if (raw === '') return ''
      let name = raw
      if (/^deepseek-/i.test(name)) name = name.replace(/^deepseek-/i, '')
      else if (/^MiniMax-/i.test(name)) name = name.replace(/^MiniMax-/i, '')
      else if (/^qwen/i.test(name)) name = name.replace(/-(?:max|plus|flash)$/i, '')
      else if (/^gemini-/i.test(name)) name = name.replace(/-(?:argon|neon)$/i, '')
      const chars = Array.from(name)
      return chars.length <= 14 ? name : chars.slice(0, 14).join('')
    }

    /** Compact card cost label: zero never renders the clipped `0.00…` form. */
    function cardCostLabel(value, currency, incomplete, allUnpriced) {
      if (allUnpriced === true) return translate('pipeline.costUnpriced')
      const amount = Number(value) || 0
      const unit = asText(currency) ?? 'USD'
      const text = amount === 0 ? `0 ${unit}` : `${amount.toFixed(4)} ${unit}`
      return `${text}${incomplete === true ? ' *' : ''}`
    }

    const REQUIREMENT_MODALITY_KEYS = Object.freeze(['image', 'voice', 'audio', 'video'])
    const REQUIREMENT_GRADE_KEYS = Object.freeze(['coding', 'reasoning', 'aesthetic', 'writing', 'planning', 'toolUse'])

    /** Localized requirement tokens (`多模态`, `图片`, `编码 ≥4`/`编≥4`). */
    function requirementTokens(requirements, compact = false) {
      const record = asRecord(requirements)
      const modalities = asRecord(record.modalities)
      const grades = asRecord(record.grades)
      const tokens = []
      if (record.multimodal === true) {
        tokens.push(translate(compact ? 'pipeline.modelMultimodalShort' : 'pipeline.modelMultimodal'))
      }
      for (const key of REQUIREMENT_MODALITY_KEYS) {
        if (modalities[key] === true) tokens.push(translate(`pipeline.capability${compact ? 'Short' : ''}.${key}`))
      }
      for (const key of REQUIREMENT_GRADE_KEYS) {
        const min = Number(grades[key])
        if (Number.isInteger(min) && min > 0) {
          tokens.push(`${translate(`pipeline.grade${compact ? 'Short' : ''}.${key}`)}${compact ? '≥' : ' ≥'}${min}`)
        }
      }
      return tokens
    }

    function requirementSummaryText(requirements, compact = false) {
      return requirementTokens(requirements, compact).join(' · ')
    }

    /** Capability tokens of one catalog model, including every grade value. */
    function modelCapabilityTokens(model, compact = false) {
      const record = asRecord(model)
      const modalities = asRecord(record.modalities)
      const tokens = []
      if (record.multimodal === true) {
        tokens.push(translate(compact ? 'pipeline.modelMultimodalShort' : 'pipeline.modelMultimodal'))
      }
      let hasModality = record.multimodal === true
      for (const key of REQUIREMENT_MODALITY_KEYS) {
        if (modalities[key] === true) {
          hasModality = true
          tokens.push(translate(`pipeline.capability${compact ? 'Short' : ''}.${key}`))
        }
      }
      if (!hasModality) tokens.push(translate('pipeline.modelTextOnly'))
      const grades = asRecord(record.grades)
      for (const key of REQUIREMENT_GRADE_KEYS) {
        const value = Number(grades[key])
        if (Number.isInteger(value) && value >= 0) {
          tokens.push(`${translate(`pipeline.grade${compact ? 'Short' : ''}.${key}`)}${compact ? '' : ' '}${value}`)
        }
      }
      return tokens
    }

    /** Requirement tokens a catalog model misses; empty means eligible. */
    function modelMissingRequirements(model, requirements) {
      const record = asRecord(model)
      const req = asRecord(requirements)
      const modalities = asRecord(record.modalities)
      const grades = asRecord(record.grades)
      const missing = []
      if (req.multimodal === true && record.multimodal !== true) missing.push(translate('pipeline.modelMultimodal'))
      for (const key of REQUIREMENT_MODALITY_KEYS) {
        if (asRecord(req.modalities)[key] === true && modalities[key] !== true) missing.push(translate(`pipeline.capability.${key}`))
      }
      for (const key of REQUIREMENT_GRADE_KEYS) {
        const min = Number(asRecord(req.grades)[key])
        if (Number.isInteger(min) && min > 0 && !(Number(grades[key]) >= min)) {
          missing.push(`${translate(`pipeline.grade.${key}`)} ≥${min}`)
        }
      }
      return missing
    }

    function routeSourceLabel(source) {
      const raw = asText(source) ?? ''
      if (raw === '') return ''
      const key = `pipeline.routeSource.${raw}`
      const text = translate(key)
      return text === key ? raw : text
    }

    function memberStateKey(member, lane) {
      if (member?.live === false) return 'retired'
      const state = String(member?.state ?? '').toLowerCase()
      if (state === 'running' || lane === 'RUN') return 'running'
      if (state === 'waiting' || lane === 'APPROVE') return 'waiting'
      return 'idle'
    }

    /** Rounded orthogonal bus path used by the neural layer (no card crossing). */
    function roundedPolyline(points, radius = 6) {
      if (points.length < 2) return ''
      let path = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`
      for (let index = 1; index < points.length; index += 1) {
        const previous = points[index - 1]
        const current = points[index]
        if (index === points.length - 1) {
          path += ` L ${current.x.toFixed(1)} ${current.y.toFixed(1)}`
          break
        }
        const next = points[index + 1]
        const inLength = Math.hypot(current.x - previous.x, current.y - previous.y)
        const outLength = Math.hypot(next.x - current.x, next.y - current.y)
        const r = Math.max(1, Math.min(radius, inLength / 2, outLength / 2))
        const inX = current.x - (current.x - previous.x) / (inLength || 1) * r
        const inY = current.y - (current.y - previous.y) / (inLength || 1) * r
        const outX = current.x + (next.x - current.x) / (outLength || 1) * r
        const outY = current.y + (next.y - current.y) / (outLength || 1) * r
        path += ` L ${inX.toFixed(1)} ${inY.toFixed(1)} Q ${current.x.toFixed(1)} ${current.y.toFixed(1)} ${outX.toFixed(1)} ${outY.toFixed(1)}`
      }
      return path
    }

    /** Eased 400ms counter animation by mutating textContent; tests render settled text. */
    const counterPrev = new WeakMap()
    function animateCounter(node, target, format) {
      if (node === null || node === undefined) return
      const previous = counterPrev.get(node)
      counterPrev.set(node, target)
      if (previous === undefined || previous === target) return
      if (typeof node.textContent !== 'string' || target === undefined) return
      const from = previous
      const startedAt = Date.now()
      const step = () => {
        const progress = Math.min(1, (Date.now() - startedAt) / 400)
        const eased = 1 - Math.pow(1 - progress, 3)
        node.textContent = format(Math.round(from + (target - from) * eased))
        if (progress < 1 && typeof requestAnimationFrame === 'function') requestAnimationFrame(step)
        else node.textContent = format(target)
      }
      step()
    }
    const DOCK_MODES = ['queue', 'steer', 'inject']
    const LANE_POLL_MS = 4000
    const MONITOR_ROUTE = '/pm/monitor'
    const LANE_COLORS = {
      IDLE: 'var(--dsw-alias-state-idle-primary)',
      RUN: 'var(--dsw-alias-state-business-primary)',
      APPROVE: 'var(--dsw-alias-state-warn-primary)',
    }

    /** Which tab the panel opens on; shared by the dock shortcuts and the panel. */
    const panelStore = {
      tab: 'pipeline',
      pendingMainView: null,
      pendingSession: null,
      listeners: new Set(),
      get() { return this.tab },
      notify() {
        for (const listener of [...this.listeners]) {
          try { listener() } catch { /* a subscriber never blocks navigation */ }
        }
      },
      set(tab) {
        if (tab === TOOLS_ALIAS) tab = 'pipeline'
        if (!PANEL_TABS.includes(tab) || tab === this.tab) return
        this.tab = tab
        this.notify()
      },
      /** Explicit main-view request: only the dock's lanes shortcut sends it. */
      requestMainView(view) {
        this.pendingMainView = view === 'board' ? 'board' : 'pipeline'
        this.notify()
      },
      takeMainView() {
        const view = this.pendingMainView
        this.pendingMainView = null
        return view
      },
      /** Remember which conversation a dock shortcut was clicked from. */
      requestSession(rootSessionId) {
        const root = asText(rootSessionId)
        this.pendingSession = root === undefined ? null : root
      },
      takeSession() {
        const root = this.pendingSession
        this.pendingSession = null
        return root
      },
      subscribe(listener) {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      },
    }

    /**
     * Boot view for the main-view state: a shortcut that fired before the
     * panel was mounted left a pending request, which wins over the stored
     * preference (`showPanel` selects the panel after setting that request).
     */
    function resolveBootMainView(prefs, requested) {
      if (requested === 'pipeline' || requested === 'board') return requested
      return asRecord(prefs).mainView === 'pipeline' ? 'pipeline' : 'board'
    }

    /** Open the global panel on one tab; false when the shell has no panel slot. */
    function showPanel(ctx, tab, focusSession) {
      panelStore.set(tab)
      if (tab === 'tools' || tab === 'pipeline') panelStore.requestMainView('pipeline')
      if (focusSession !== undefined) panelStore.requestSession(focusSession)
      const layout = serviceOf(ctx, 'layout')
      if (layout && typeof layout.selectPanel === 'function') {
        layout.selectPanel(PANEL_ID)
        return true
      }
      return false
    }

    // ── Persisted UI preferences ──────────────────────────────────────────────
    // View, workspace, board mode, zoom and critical-path highlighting survive
    // reloads; every read and write tolerates an absent or locked localStorage.
    const UI_PREFS_KEY = 'ontos.uiPrefs.v1'
    const UI_PREF_DEFAULTS = { mainView: 'board', workspaceId: '', boardView: 'lanes', ganttZoom: 'compact', highlightCritical: false, query: '', archivedOpen: true, scrollLeft: 0, laneScroll: {} }
    function readUiPrefs() {
      const out = { ...UI_PREF_DEFAULTS }
      try {
        const raw = globalThis.localStorage?.getItem(UI_PREFS_KEY)
        if (raw === null || raw === undefined || raw === '') return out
        const parsed = JSON.parse(raw)
        if (parsed !== null && typeof parsed === 'object') {
          if (parsed.mainView === 'board' || parsed.mainView === 'pipeline') out.mainView = parsed.mainView
          if (typeof parsed.workspaceId === 'string') out.workspaceId = parsed.workspaceId
          if (parsed.boardView === 'lanes' || parsed.boardView === 'gantt') out.boardView = parsed.boardView
          if (parsed.ganttZoom === 'compact' || parsed.ganttZoom === 'fine') out.ganttZoom = parsed.ganttZoom
          if (typeof parsed.highlightCritical === 'boolean') out.highlightCritical = parsed.highlightCritical
          if (typeof parsed.query === 'string') out.query = parsed.query
          if (typeof parsed.archivedOpen === 'boolean') out.archivedOpen = parsed.archivedOpen
          if (Number.isFinite(parsed.scrollLeft) && parsed.scrollLeft >= 0) out.scrollLeft = parsed.scrollLeft
          if (parsed.laneScroll !== null && typeof parsed.laneScroll === 'object' && !Array.isArray(parsed.laneScroll)) {
            const laneScroll = {}
            for (const column of ['backlog', 'running', 'validating', 'human_review', 'archived']) {
              const value = Number(parsed.laneScroll[column])
              if (Number.isFinite(value) && value >= 0) laneScroll[column] = value
            }
            out.laneScroll = laneScroll
          }
        }
      } catch { /* unavailable storage falls back to defaults */ }
      return out
    }
    function writeUiPrefs(patch) {
      try {
        const next = { ...readUiPrefs(), ...(patch !== null && typeof patch === 'object' ? patch : {}) }
        globalThis.localStorage?.setItem(UI_PREFS_KEY, JSON.stringify(next))
        return next
      } catch { return readUiPrefs() }
    }
    function resetUiPrefs() {
      try { globalThis.localStorage?.removeItem(UI_PREFS_KEY) } catch { /* ignore locked storage */ }
    }


    // ── DSH-native mention vocabulary ────────────────────────────────────────
    // The composer's mention surface mirrors the Host's own client packages:
    // built-in commands carry a localized title, description, and claim
    // spelling (dsh-commands `builtinCommandTokens` + ui-commands
    // presentation), `@` groups files and sessions, and every chip uses the
    // native reference treatment (ui-conversation ReferenceChip/CommandChip).
    const BUILTIN_COMMAND_DEFINITIONS = {
      '@deepseek-ai/dsh-command-goal': 'goal',
      '@deepseek-ai/dsh-plan-mode': 'plan',
      '@deepseek-ai/dsh-command-feedback': 'feedback',
      '@deepseek-ai/dsh-command-compact': 'compact',
      '@deepseek-ai/dsh-permission-presets': 'permission',
      '@deepseek-ai/dsh-session-log-export': 'export',
    }
    const BUILTIN_COMMAND_ICONS = {
      goal: 'goal', plan: 'plan', feedback: 'paperPlane',
      compact: 'compact', permission: 'permission', export: 'download',
    }
    // Empty-query row order, mirroring ui-commands SECTION_ROWS. The client-only
    // `file` and `model` rows are contributions, not Host commands, so this
    // surface has no Host command to offer for them.
    const MENTION_ADD_ROWS = ['goal', 'plan', 'feedback']
    const MENTION_COMMAND_ROWS = ['compact', 'permission', 'export']

    const NATIVE_ICONS = {
      goal: {
        viewBox: "0 0 16 16",
        paths: [
        { d: "M14.5001 8C14.5 9.28552 14.1188 10.5422 13.4045 11.611C12.6903 12.6799 11.6752 13.5129 10.4875 14.0049C9.29982 14.4968 7.99295 14.6255 6.73212 14.3747C5.4713 14.124 4.31314 13.505 3.4041 12.596C2.49514 11.687 1.87614 10.5288 1.62537 9.26798C1.37459 8.00716 1.50331 6.70028 1.99525 5.51261C2.48719 4.32494 3.32025 3.30981 4.3891 2.59557C5.45795 1.88134 6.71458 1.50008 8.0001 1.5", stroke: "currentColor" },
        { d: "M11.5 8C11.5001 8.69227 11.2948 9.36901 10.9102 9.94463C10.5257 10.5202 9.97901 10.9689 9.33944 11.2338C8.69986 11.4987 7.99609 11.5681 7.31712 11.433C6.63816 11.2979 6.01449 10.9645 5.52501 10.475C5.03548 9.98552 4.70209 9.36185 4.56702 8.68289C4.43195 8.00392 4.50127 7.30015 4.76619 6.66057C5.03112 6.021 5.47976 5.47436 6.05538 5.08978C6.631 4.70519 7.30774 4.49995 8.00001 4.5", stroke: "currentColor" },
        { d: "M8.00024 7.99976L11.2 4.80005", stroke: "currentColor" },
        { d: "M12.4719 5.62245C12.4246 5.66972 12.3569 5.69025 12.2913 5.67715L10.7814 5.37555C10.7022 5.35972 10.6402 5.29781 10.6244 5.2186L10.3228 3.70866C10.3097 3.6431 10.3302 3.57533 10.3775 3.52806L12.1826 1.723C12.2863 1.61929 12.4627 1.65879 12.5122 1.79684L12.9271 2.95225C12.9472 3.00847 12.9915 3.05272 13.0477 3.07291L14.2031 3.48774C14.3412 3.5373 14.3807 3.71368 14.277 3.81739L12.4719 5.62245Z", stroke: "currentColor" },
        ],
      },
      plan: {
        viewBox: "0 0 16 16",
        paths: [
        { d: "M4.9375 5.90295H11.0625", stroke: "currentColor" },
        { d: "M4.9375 9.02991H8.27841", stroke: "currentColor" },
        { d: "M12.5 1.32617C13.3039 1.32617 14 1.95171 14 2.77637V7.61328L13 8.68164V2.77637C13 2.55186 12.8007 2.32617 12.5 2.32617H3.5C3.1993 2.32617 3 2.55186 3 2.77637V13.2246C3.00044 13.4489 3.19963 13.6738 3.5 13.6738H8.32812L7.39258 14.6738H3.5C2.69637 14.6738 2.00042 14.0489 2 13.2246V2.77637C2 1.95171 2.69613 1.32617 3.5 1.32617H12.5Z", fill: "currentColor" },
        { d: "M8.97212 14.3693C9.17511 14.5723 9.37811 14.7753 9.5811 14.9783C9.67012 14.8953 9.75914 14.8123 9.84815 14.7293C11.4505 13.2352 13.0528 11.7411 14.6551 10.247C14.7441 10.164 14.8331 10.081 14.9221 9.99803C14.5989 9.6748 14.2756 9.35157 13.9524 9.02834C13.8694 9.11736 13.7864 9.20637 13.7034 9.29539C12.2093 10.8977 10.7152 12.5 9.22113 14.1023C9.13813 14.1913 9.05513 14.2803 8.97212 14.3693Z", fill: "currentColor" },
        { d: "M11.6323 13.7841C11.6323 14.0395 11.6323 14.295 11.6323 14.5504C11.6812 14.5523 11.7301 14.5543 11.779 14.5562C12.659 14.5913 13.539 14.6263 14.419 14.6614C14.4679 14.6633 14.5168 14.6653 14.5657 14.6672C14.5657 14.3339 14.5657 14.0006 14.5657 13.6672C14.5168 13.6692 14.4679 13.6711 14.419 13.6731C13.539 13.7081 12.659 13.7432 11.779 13.7783C11.7301 13.7802 11.6812 13.7821 11.6323 13.7841Z", fill: "currentColor" },
        ],
      },
      paperPlane: {
        viewBox: "0 0 16 16",
        paths: [
        { d: "M4.74024 9.11029L1.82882 7.79865C1.75022 7.76323 1.75026 7.65161 1.82889 7.61626L12.9665 2.60943C13.0354 2.57846 13.1125 2.63213 13.1073 2.70749L12.3914 13.1388C12.3864 13.2117 12.3073 13.2548 12.2433 13.2194L6.12677 9.83657", stroke: "currentColor" },
        { d: "M8.44336 11.0825L6.2832 13.2843C6.22048 13.3482 6.11182 13.3038 6.11182 13.2143V9.86772C6.11182 9.84165 6.122 9.8166 6.1402 9.79793L12.972 2.78748", stroke: "currentColor" },
        ],
      },
      compact: {
        viewBox: "0 0 16 16",
        paths: [
        { d: "M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z", stroke: "currentColor", opacity: "0.35" },
        { d: "M8 1.5C8.85359 1.5 9.69883 1.66813 10.4874 1.99478C11.2761 2.32144 11.9926 2.80022 12.5962 3.40381C13.1998 4.00739 13.6786 4.72394 14.0052 5.51256C14.3319 6.30117 14.5 7.14641 14.5 8", stroke: "currentColor" },
        ],
      },
      download: {
        viewBox: "0 0 16 16",
        paths: [
        { d: "M8 1.95317V10.0469", stroke: "currentColor" },
        { d: "M4.25 6.29688L8 10.0469L11.75 6.29688", stroke: "currentColor" },
        { d: "M1.5 10.0469V13.158C1.5 13.3937 1.60536 13.6198 1.79289 13.7865C1.98043 13.9532 2.23478 14.0469 2.5 14.0469H13.5C13.7652 14.0469 14.0196 13.9532 14.2071 13.7865C14.3946 13.6198 14.5 13.3937 14.5 13.158V10.0469", stroke: "currentColor" },
        ],
      },
      skill: {
        viewBox: "0 0 17 17",
        paths: [
        { d: "M4.57788 5.77124H10.7029", stroke: "currentColor" },
        { d: "M4.57788 8.89819H7.91879", stroke: "currentColor" },
        { d: "M12.1404 1.19446C12.9442 1.19446 13.6404 1.81999 13.6404 2.64465V8.89856H12.6404V2.64465C12.6404 2.42015 12.4411 2.19446 12.1404 2.19446H3.14038C2.83968 2.19446 2.64038 2.42015 2.64038 2.64465V13.0929C2.64082 13.3172 2.84001 13.5421 3.14038 13.5421H8.88159V14.5421H3.14038C2.33675 14.5421 1.6408 13.9172 1.64038 13.0929V2.64465C1.64038 1.81999 2.33651 1.19446 3.14038 1.19446H12.1404Z", fill: "currentColor" },
        { d: "M12.0051 15.1056C12.0051 13.6395 10.8166 12.451 9.35059 12.451C10.8166 12.451 12.0051 11.2626 12.0051 9.79651C12.0051 11.2626 13.1936 12.451 14.6597 12.451C13.1936 12.451 12.0051 13.6395 12.0051 15.1056Z", stroke: "currentColor" },
        ],
      },
      file: {
        viewBox: "0 0 16 16",
        paths: [
        { d: "M4.9375 5.90295H11.0625", stroke: "currentColor" },
        { d: "M4.9375 9.02991H8.27841", stroke: "currentColor" },
        { d: "M12.5 1.32617C13.3039 1.32617 14 1.95171 14 2.77637V13.2246C13.9996 14.0489 13.3036 14.6738 12.5 14.6738H3.5C2.69637 14.6738 2.00042 14.0489 2 13.2246V2.77637C2 1.95171 2.69613 1.32617 3.5 1.32617H12.5ZM3.5 2.32617C3.1993 2.32617 3 2.55186 3 2.77637V13.2246C3.00044 13.4489 3.19963 13.6738 3.5 13.6738H12.5C12.8004 13.6738 12.9996 13.4489 13 13.2246V2.77637C13 2.55186 12.8007 2.32617 12.5 2.32617H3.5Z", fill: "currentColor" },
        ],
      },
      folder: {
        viewBox: "0 0 16 16",
        paths: [
        { d: "M1.50439 3.11059C1.50439 2.55831 1.95211 2.1106 2.50439 2.1106H5.43389C5.67773 2.1106 5.91318 2.19969 6.09593 2.36113L7.71649 3.79265C7.89924 3.95409 8.1347 4.04319 8.3785 4.04319H13.4958C14.0481 4.04319 14.4958 4.4909 14.4958 5.04319V12.8894C14.4958 13.4417 14.0481 13.8894 13.4958 13.8894H2.50439C1.95211 13.8894 1.50439 13.4417 1.50439 12.8894V4.04319V3.11059Z", stroke: "currentColor" },
        { d: "M3.63501 7.66614H12.3647", stroke: "currentColor" },
        ],
      },
      session: {
        viewBox: "0 0 16 16",
        paths: [
        { d: "M5 6.75H11", stroke: "currentColor" },
        { d: "M5 9H8", stroke: "currentColor" },
        { d: "M2.37067 11.2497C1.5872 9.89252 1.32042 8.29798 1.61945 6.7597C1.91847 5.22141 2.76317 3.84293 3.99801 2.87809C5.23285 1.91325 6.7747 1.427 8.33964 1.50888C9.90458 1.59076 11.3873 2.23526 12.5147 3.32369C13.6422 4.41232 14.3384 5.8717 14.4751 7.43304C14.6118 8.99438 14.1797 10.5525 13.2585 11.8205C12.3372 13.0885 10.9889 13.9809 9.4617 14.3334C8.18666 14.6277 6.8587 14.529 5.64964 14.0601C5.17095 13.8745 4.76937 13.4929 4.26509 13.3963C3.67389 13.2832 2.95232 13.5595 2.0377 14.3334", stroke: "currentColor" },
        ],
      },
      permission: {
        viewBox: "0 0 16 16",
        paths: [
        { d: "M6.59624 2.14853C7.50155 1.80917 8.49914 1.80919 9.40444 2.14859L13.9245 3.84317V7.11961C13.9245 11.6089 10.5565 13.5975 8.00035 14.5779C5.44423 13.5975 2.07544 11.6089 2.07544 7.11961V3.84317L6.59624 2.14853Z", stroke: "currentColor", join: "round" },
        { d: "M8 4.39209V9.89209", stroke: "currentColor" },
        { d: "M8 10.8081V11.8081", stroke: "currentColor" },
        ],
      },
      chevronRight: {
        viewBox: "0 0 16 16",
        paths: [
        { d: "M6 12L9.29289 8.70711C9.68342 8.31658 9.68342 7.68342 9.29289 7.29289L6 4", stroke: "currentColor" },
        ],
      },
    }

    /**
     * Render one native outline glyph at the menu/chip scale. The Host ships
     * its icon set as an SVG sprite; the path data is inlined here so the
     * surface keeps the exact glyphs without depending on the sprite ids.
     */
    function svgIcon(name, size = 16) {
      const def = NATIVE_ICONS[name]
      if (def === undefined) return null
      return h('svg', {
        key: `glyph-${name}`, width: size, height: size, viewBox: def.viewBox,
        fill: 'none', strokeWidth: 1, 'aria-hidden': 'true', focusable: 'false',
      }, def.paths.map((path, index) => h('path', {
        key: index,
        d: path.d,
        ...(path.fill === undefined ? { stroke: path.stroke ?? 'currentColor' } : { fill: path.fill }),
        ...(path.cap === undefined ? {} : { strokeLinecap: path.cap }),
        ...(path.join === undefined ? {} : { strokeLinejoin: path.join }),
        ...(path.opacity === undefined ? {} : { opacity: Number(path.opacity) }),
      })))
    }

    const WORD_CHAR_RE = /[\p{L}\p{N}_]/u
    const WHITESPACE_RE = /\s/u

    /**
     * Trigger word boundary (Host input-trigger core): a trigger opens at the
     * draft start, after whitespace, or after punctuation. Two URL carve-outs
     * keep `/` dead inside a URL.
     */
    function triggerBoundaryOk(draft, index, char) {
      if (index === 0) return true
      const prev = draft.charAt(index - 1)
      if (WHITESPACE_RE.test(prev)) return true
      if (WORD_CHAR_RE.test(prev)) return false
      if (char === '/') {
        if (prev === '/') return false
        if (prev === ':' && index >= 2 && WHITESPACE_RE.test(draft.charAt(index - 2)) === false) return false
      }
      return true
    }

    /**
     * Locate the live mention token at the caret, exactly as the Host's input
     * core detects it: `@` follows the shared file-reference grammar (quoted
     * paths included), `/` scans back to the first whitespace with the URL
     * carve-outs.
     */
    function mentionToken(text, caret) {
      const whole = String(text ?? '')
      const at = caret === undefined ? whole.length : Math.max(0, Math.min(Number(caret) || 0, whole.length))
      const before = whole.slice(0, at)
      const quoted = /(?:^|\s)(@"([^"]*))$/u.exec(before)
      if (quoted !== null) {
        const query = quoted[2] ?? ''
        return { kind: 'reference', query, quoted: true, start: at - query.length - 2 }
      }
      const plain = /(?:^|\s)(@([^\s]*))$/u.exec(before)
      if (plain !== null) {
        const query = plain[2] ?? ''
        return { kind: 'reference', query, quoted: false, start: at - query.length - 1 }
      }
      for (let index = at - 1; index >= 0; index -= 1) {
        const ch = whole.charAt(index)
        if (WHITESPACE_RE.test(ch)) return null
        if (ch !== '/') continue
        if (triggerBoundaryOk(whole, index, ch) === false) continue
        return { kind: 'slash', query: whole.slice(index + 1, at), quoted: false, start: index }
      }
      return null
    }

    /**
     * Format one picked file or directory the way the Host's shared grammar
     * does: whitespace uses the quoted form, a quoted directory keeps its
     * quote open after the trailing slash so completion can descend.
     */
    function fileMention(candidate, preserveQuote = false) {
      const record = asRecord(candidate)
      const path = asText(record.path)
      if (path === undefined) return undefined
      const directory = record.kind === 'directory'
      const suffix = directory ? `${path}/` : path
      if (/[\u0000-\u001f\u007f-\u009f"]/u.test(suffix)) return undefined
      const quoted = preserveQuote === true || /\s/u.test(suffix)
      if (quoted === false) return `@${suffix}`
      return directory ? `@"${suffix}` : `@"${suffix}"`
    }

    /**
     * Split composer text into plain runs and the tokens the DSH composer
     * expresses as references: wire session mentions, file/folder mentions,
     * and known `/command` or `/skill` spellings. The grammar mirrors the
     * Host's user-text rules, so the same spelling is sent and the same span
     * gets the native chip.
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
      // Wire session mentions; the label escapes `]` and `\` like the Host.
      collect(/@\[((?:\\.|[^\\\]\n])*)\]\(dsh-session:[A-Za-z0-9_-]+\)/gu, match => ({
        kind: 'session',
        raw: match[0],
        label: (match[1] ?? '').replace(/\\(.)/gu, '$1') || 'session',
      }))
      // `@path`, `@"quoted path"`, and the open quoted directory a drill leaves.
      collect(/(?<!\S)(@"[^"\n]*"?|@[^\s]+)/gu, match => {
        const token = match[0]
        if (token.startsWith('@"')) {
          const inner = token.slice(2)
          const closed = inner.endsWith('"')
          const path = closed ? inner.slice(0, -1) : inner
          const folder = path.endsWith('/')
          // An open quote without a trailing slash is a path still being typed.
          if (closed === false && folder === false) return undefined
          if (path === '') return undefined
          const stem = folder ? path.slice(0, -1) : path
          const name = stem.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
          return { kind: folder ? 'folder' : 'file', raw: token, label: folder ? `${name}/` : name }
        }
        const raw = token.replace(/[.,;:!?，。；：！？]+$/u, '')
        if (raw.length <= 1) return undefined
        const path = raw.slice(1)
        const folder = path.endsWith('/')
        const stem = folder ? path.slice(0, -1) : path
        const name = stem.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
        return { kind: folder ? 'folder' : 'file', raw, label: folder ? `${name}/` : name }
      })
      // `/name` tokens claim the reference treatment only when they name a
      // known command spelling or skill; prose slashes stay plain text.
      collect(/(?<!\S)\/([^\s/]+)(?=\s|$)/gu, match => {
        const token = String(match[1] ?? '')
        const lower = token.toLowerCase()
        if (commands.has(token) || commands.has(lower)) return { kind: 'command', raw: match[0], label: match[0] }
        if (skills.has(token) || skills.has(lower)) return { kind: 'skill', raw: match[0], label: match[0] }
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

    /**
     * Render one chip over the transparent composer text. The hidden raw token
     * reserves exactly the original spelling's width, so caret and wrapping stay
     * aligned with the native textarea underneath; the visible chip keeps the
     * native treatment (business ink, 14px reference glyph, truncating label).
     */
    function renderRefChip(key, segment) {
      const reference = segment.kind === 'file' || segment.kind === 'folder' || segment.kind === 'session'
      const glyph = segment.kind === 'folder' ? 'folder' : segment.kind === 'session' ? 'session' : 'file'
      return h('span', {
        key,
        // An inline (not inline-block) wrapper keeps the hidden raw token in the
        // normal line-breaking flow, exactly like the transparent textarea text,
        // so the caret never drifts even for very long session mentions.
        style: { position: 'relative', verticalAlign: 'baseline' },
      }, [
        h('span', { key: 'raw', 'aria-hidden': 'true', style: { visibility: 'hidden', whiteSpace: 'pre-wrap' } }, segment.raw),
        h('span', {
          key: 'chip',
          'data-pm-ref-chip': segment.kind,
          'data-pm-ref-token': reference ? undefined : '1',
          className: 'pmv2-ref-chip',
          title: segment.label,
          style: {
            position: 'absolute', left: 0, top: 0,
            display: 'inline-flex', alignItems: 'baseline', gap: 3,
            maxWidth: '100%', overflow: 'hidden',
            color: 'var(--dsw-alias-state-business-primary)',
            lineHeight: 'inherit', fontSize: 'inherit', verticalAlign: 'baseline',
          },
        }, [
          reference
            ? h('span', { key: 'icon', style: { display: 'inline-flex', flex: 'none', alignSelf: 'center' } }, svgIcon(glyph, 14))
            : null,
          h('span', {
            key: 'label',
            style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
          }, segment.label),
        ].filter(Boolean)),
      ])
    }

    /** Boundary weight of the shared `/` menu ranking (ui-primitives). */
    function boundaryBonus(name, index) {
      return index === 0 || name.charAt(index - 1) === '-' || name.charAt(index - 1) === '_' ? 8 : 0
    }

    /** Strongest ordered-subsequence alignment score; undefined when the query does not match. */
    function alignmentScore(name, query) {
      if (query.length > name.length) return undefined
      const noMatch = Number.NEGATIVE_INFINITY
      let previous = Array(name.length).fill(noMatch)
      for (let index = 0; index < name.length; index += 1) {
        if (name.charAt(index) === query.charAt(0)) previous[index] = 1 + boundaryBonus(name, index) - index
      }
      for (let queryIndex = 1; queryIndex < query.length; queryIndex += 1) {
        const current = Array(name.length).fill(noMatch)
        let left = noMatch
        let leftLeft = noMatch
        let bestGapped = noMatch
        for (const [index, prior] of previous.entries()) {
          if (leftLeft !== noMatch) bestGapped = Math.max(bestGapped, leftLeft + index - 2)
          if (name.charAt(index) === query.charAt(queryIndex)) {
            const bonus = 1 + boundaryBonus(name, index)
            let score = noMatch
            if (left !== noMatch) score = left + bonus + 4
            if (bestGapped !== noMatch) score = Math.max(score, bestGapped + bonus + 1 - index)
            current[index] = score
          }
          leftLeft = left
          left = prior
        }
        previous = current
      }
      let best = noMatch
      for (const score of previous) best = Math.max(best, score)
      return best === noMatch ? undefined : best
    }

    /**
     * Rank named rows the way the Host's `/` menu does: case-insensitive
     * ordered subsequence over name and label, prefix hits first.
     */
    function rankByName(items, rawQuery) {
      const query = String(rawQuery ?? '').toLowerCase()
      if (query === '') return items.slice()
      const ranked = []
      items.forEach((item, index) => {
        const keys = item.label === undefined ? [item.name] : [item.name, item.label]
        let prefix = false
        let score
        for (const key of keys) {
          const lower = String(key).toLowerCase()
          const keyScore = alignmentScore(lower, query)
          if (keyScore === undefined) continue
          prefix = prefix || lower.startsWith(query)
          score = score === undefined ? keyScore : Math.max(score, keyScore)
        }
        if (score !== undefined) ranked.push({ item, index, prefix, score })
      })
      ranked.sort((left, right) => Number(right.prefix) - Number(left.prefix) || right.score - left.score || left.index - right.index)
      return ranked.map(match => match.item)
    }

    /** Compact relative age bucket, localized through this plugin's dictionary. */
    function relativeAge(at, now = Date.now()) {
      const stamp = asNumber(at)
      if (stamp === undefined) return ''
      const MINUTE = 60000
      const HOUR = 3600000
      const DAY = 86400000
      const diff = Math.max(0, now - stamp)
      if (diff < MINUTE) return translate('mention.time.now')
      if (diff < HOUR) return translate('mention.time.minutes', { n: Math.floor(diff / MINUTE) })
      if (diff < DAY) return translate('mention.time.hours', { n: Math.floor(diff / HOUR) })
      if (diff < 30 * DAY) return translate('mention.time.days', { n: Math.floor(diff / DAY) })
      if (diff < 365 * DAY) return translate('mention.time.months', { n: Math.floor(diff / (30 * DAY)) })
      return translate('mention.time.years', { n: Math.floor(diff / (365 * DAY)) })
    }

    /** The built-in capability a Host command descriptor describes, if any. */
    function builtinCommandName(descriptor) {
      const definitionId = asText(asRecord(descriptor).definitionId)
      if (definitionId === undefined) return undefined
      return BUILTIN_COMMAND_DEFINITIONS[definitionId]
    }

    /** One `/` menu row from a Host command descriptor (native face when built-in). */
    function commandRowOf(descriptor) {
      const record = asRecord(descriptor)
      const name = asText(record.name)
      if (name === undefined) return undefined
      const builtin = builtinCommandName(record)
      const hint = asText(asRecord(record.input).hint)
      const label = builtin === undefined ? name : translate(`mention.cmd.${builtin}.label`)
      const description = builtin === undefined
        ? asText(record.description)
        : translate(`mention.cmd.${builtin}.description`)
      const token = builtin === undefined ? name : translate(`mention.cmd.${builtin}.token`)
      return {
        kind: 'command',
        name,
        builtin,
        label,
        alias: label.toLowerCase() === name.toLowerCase() ? undefined : name,
        description,
        token,
        icon: builtin === undefined ? undefined : BUILTIN_COMMAND_ICONS[builtin],
        mention: `/${token}`,
        canonical: name,
        claim: hint !== undefined,
        inputHint: hint,
      }
    }

    /**
     * `/` menu rows: the two native sections for an empty query (Add, then
     * Commands in usage order, then every other catalog row), or the shared
     * rank for a typed query. A claim command is only offered leading.
     */
    function slashMenuRows(descriptors, query, position) {
      const rows = asArray(descriptors).map(commandRowOf).filter(row => row !== undefined)
      const visible = position === 'inline' ? rows.filter(row => row.claim !== true) : rows
      if (String(query ?? '') !== '') return rankByName(visible, query).map(row => ({ ...row, group: 'command' }))
      const byName = new Map(visible.map(row => [row.name, row]))
      const pick = names => names.map(name => byName.get(name)).filter(row => row !== undefined)
      const listed = new Set([...MENTION_ADD_ROWS, ...MENTION_COMMAND_ROWS])
      const add = pick(MENTION_ADD_ROWS).map(row => ({ ...row, group: 'command', section: translate('mention.section.add') }))
      const commands = [...pick(MENTION_COMMAND_ROWS), ...visible.filter(row => listed.has(row.name) === false)]
        .map(row => ({ ...row, group: 'command', section: translate('mention.section.commands') }))
      return [...add, ...commands]
    }

    /** `/` skill group rows: the same ranking, with the user-only marker in front. */
    function skillMenuRows(skills, query) {
      const rows = asArray(skills).map(skill => {
        const record = asRecord(skill)
        const name = asText(record.name)
        if (name === undefined) return undefined
        const description = asText(record.description) ?? ''
        const userOnly = record.modelInvocable === false
        return {
          kind: 'skill',
          name,
          label: name,
          description: userOnly ? `${translate('mention.userOnly')} · ${description}` : description,
          mention: `/${name}`,
          canonical: name,
          group: 'skill',
        }
      }).filter(row => row !== undefined)
      return rankByName(rows, query)
    }

    /** Token index over the Host command catalog, used by chips and send-time claims. */
    function commandCatalogOf(descriptors) {
      const rows = asArray(descriptors).map(commandRowOf).filter(row => row !== undefined)
      const tokens = new Set()
      const byToken = new Map()
      for (const row of rows) {
        for (const spelling of [row.name, row.token]) {
          const text = asText(spelling)
          if (text === undefined) continue
          tokens.add(text)
          tokens.add(text.toLowerCase())
          if (byToken.has(text) === false) byToken.set(text, row)
          const lower = text.toLowerCase()
          if (byToken.has(lower) === false) byToken.set(lower, row)
        }
      }
      return { rows, tokens, byToken }
    }

    /** The command row one typed or claimed spelling names (canonical or localized). */
    function findCommandRow(rows, token) {
      const text = asText(token)
      if (text === undefined) return undefined
      const lower = text.toLowerCase()
      return asArray(rows).find(row => row.name === text || row.name === lower
        || row.token === text || String(row.token ?? '').toLowerCase() === lower)
    }

    /** The live claim a draft spells: the token, its separator, and no arguments after it. */
    function claimedCommandHint(draft, catalog) {
      const rows = catalog !== null && catalog !== undefined ? asArray(catalog.rows) : []
      // The Host enters the claimed phase on the token's argument separator,
      // so the hint starts after the first composing space and clears once
      // arguments follow.
      const match = /^\s*\/([^\s/]+)\s+$/u.exec(String(draft ?? ''))
      if (match === null) return undefined
      const token = String(match[1] ?? '')
      if (token === '') return undefined
      const lower = token.toLowerCase()
      const row = rows.find(candidate => candidate.claim === true
        && (candidate.name === token || candidate.name === lower || candidate.token === token))
      if (row === undefined) return undefined
      const key = `mention.hint.${row.name}`
      const translated = translate(key)
      return translated === key ? row.inputHint : translated
    }

    /** Latest client Session list snapshot (the `sessions` service), or null when that surface is absent. */
    function sessionsSnapshot(ctx) {
      const sessions = serviceOf(ctx, 'sessions')
      if (sessions === undefined || sessions === null) return null
      try {
        const list = sessions.list
        return list !== undefined && typeof list.getSnapshot === 'function' ? list.getSnapshot() : null
      } catch { return null }
    }

    /**
     * `@` menu rows, in the Host's native order: files and folders, then this
     * session's subagents, then the other sessions. Rows mirror the native
     * shape — a name, a trailing detail (parent folder, location · age), a
     * reference glyph, and a section heading.
     */
    function referenceMenuRows(input) {
      const options = asRecord(input)
      const quoted = options.quoted === true
      const drilled = options.drilled === true
      const sessionId = asText(options.sessionId)
      const archived = options.archived instanceof Set ? options.archived : new Set()
      const snapshot = options.snapshot
      const byId = snapshot !== null && typeof snapshot === 'object' ? asRecord(asRecord(snapshot).byId) : {}
      const files = []
      for (const candidate of asArray(options.files)) {
        const record = asRecord(candidate)
        const path = asText(record.path)
        if (path === undefined) continue
        const mention = fileMention(record, quoted)
        if (mention === undefined) continue
        const directory = record.kind === 'directory'
        const slash = path.lastIndexOf('/')
        const name = slash < 0 ? path : path.slice(slash + 1)
        const parent = slash < 0 ? '' : path.slice(0, slash)
        files.push({
          kind: directory ? 'folder' : 'file',
          name: `${name}${directory ? '/' : ''}`,
          label: `${name}${directory ? '/' : ''}`,
          description: drilled === true || parent === '' ? undefined : parent,
          icon: directory ? 'folder' : 'file',
          mention,
          path,
          drill: directory,
          group: 'reference',
          section: translate('mention.section.files'),
        })
      }
      const child = []
      const normal = []
      const now = Date.now()
      for (const candidate of asArray(options.sessions)) {
        const record = asRecord(candidate)
        const id = asText(record.sessionId)
        const mention = asText(record.mention)
        if (id === undefined || mention === undefined || archived.has(id)) continue
        const summary = asRecord(byId[id])
        const isChild = asText(summary.origin) === 'subagent' && asText(summary.parentSessionId) === sessionId
        const label = asText(record.displayTitle) ?? asText(record.label) ?? id
        const cwd = asText(record.cwd)
        const location = record.sameWorkspace === true ? undefined : (cwd ?? translate('mention.noCwd'))
        const age = relativeAge(asNumber(summary.updatedAt) ?? asNumber(record.createdAt), now)
        const row = {
          kind: 'session',
          name: label,
          label,
          mention,
          description: [location, age].filter(part => part !== undefined && part !== '').join(' · '),
          icon: 'session',
          group: 'reference',
          section: translate(isChild ? 'mention.section.subagents' : 'mention.section.sessions'),
        }
        if (isChild) child.push(row)
        else normal.push(row)
      }
      return [...files, ...child, ...normal]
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

    /** Semantic short label for the shell/top capsules: title + last-6 id. */
    function shortSessionLabel(title, id, maxTitle = 20) {
      const sid = String(id ?? '')
      const tail = sid.replace(/^session-/, '').replace(/[^0-9a-z]/gi, '').slice(-6) || sid.slice(-6)
      let name = String(title ?? '').trim()
      if (name === '' || name === sid || /^session-[0-9a-f-]{8,}$/i.test(name)) {
        name = sid.replace(/^session-/, '').slice(0, 8) || sid
      }
      name = name.replace(/^session-/, '').replace(/\s*·\s*(idle|running|waiting|busy|空闲|运行中|等待|忙碌)$/i, '')
      const chars = Array.from(name)
      if (chars.length > maxTitle) name = `${chars.slice(0, maxTitle).join('')}…`
      return { label: `${name} · #${tail}`, title: `${String(title ?? sid).trim() || sid} · ${sid}`, tail }
    }

    /** A title that only repeats a UUID / session id is not a human title. */
    function isBareSessionTitle(title, id, tail = '') {
      const raw = String(title ?? '').trim()
      if (raw === '') return true
      const sid = String(id ?? '')
      const short = String(tail ?? '')
      if (raw === sid || raw === `session-${sid.replace(/^session-/, '')}`) return true
      if (short !== '' && (raw === short || raw === `#${short}`)) return true
      return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw)
        || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){0,4}$/i.test(raw)
        || /^session-[0-9a-f-]{8,}$/i.test(raw)
    }

    /** Command-switcher row title: never print a bare truncated UUID beside its own id. */
    function navSessionTitle(title, id, tail = '') {
      const raw = String(title ?? '').trim()
      if (isBareSessionTitle(raw, id, tail)) return translate('pipeline.untitledSession')
      return raw
    }

    /** Command-switcher status light: running > waiting > paused > idle. */
    function navPipelineState(entry) {
      const status = asRecord(entry)
      if (status.terminated === true) return 'paused'
      if (status.paused === true) return 'paused'
      const stages = asRecord(status.stages)
      let running = false
      let waiting = false
      for (const stage of STAGES) {
        const state = asText(asRecord(stages[stage]).state)
        if (state === 'running') running = true
        else if (state === 'waiting') waiting = true
      }
      if (running) return 'running'
      if (waiting) return 'waiting'
      if (asText(asRecord(status.health).state) === 'blocked') return 'waiting'
      return 'idle'
    }

    /** Undelivered pipe messages belonging to one pipeline. */
    function navPipelineUndelivered(entry, pipes) {
      const root = asText(asRecord(entry).rootSessionId) ?? ''
      const pipe = asArray(pipes).find(item => asText(asRecord(item).rootSessionId) === root)
      if (pipe === undefined) return 0
      const count = Number(asRecord(pipe).undelivered)
      if (Number.isFinite(count)) return Math.max(0, count)
      return asArray(asRecord(pipe).messages).filter(message => asRecord(message).delivered !== true).length
    }

    /** True when the drawer must render a read-only replay (retired child). */
    function transcriptReadOnly({ live, readOnly, memberLive } = {}) {
      if (memberLive === false) return true
      if (readOnly === true) return true
      return live === false
    }

    /**
     * Merge transcript windows by row identity. `older` prepends, `newer`
     * appends; the result is seq-sorted and de-duplicated so the drawer's
     * incremental refresh can never print a message twice.
     */
    function transcriptMerge(current, incoming, direction = 'replace') {
      const map = new Map()
      const add = row => {
        if (row === null || typeof row !== 'object' || row.seq === undefined) return
        map.set(`${row.seq}:${row.type ?? ''}`, row)
      }
      if (direction === 'older') for (const row of asArray(incoming)) add(row)
      for (const row of asArray(current)) add(row)
      if (direction === 'newer' || direction === 'replace') for (const row of asArray(incoming)) add(row)
      return [...map.values()].sort((left, right) => Number(left.seq ?? 0) - Number(right.seq ?? 0))
    }

    /**
     * Bus route for non-adjacent lanes: verticals stay in column gutters, the
     * horizontal run stays strictly inside the dedicated corridor band. Returns
     * the polyline points so tests can assert the geometry contract.
     */
    function busRouteGeometry(from, to, fromLane, toLane, corridor, track = 0) {
      if (from === undefined || to === undefined || fromLane === undefined || toLane === undefined || corridor === undefined) return null
      const clampTrack = Number.isFinite(Number(track)) ? Number(track) : 0
      const top = Number(corridor.top)
      const bottom = Number(corridor.bottom)
      const center = Number.isFinite(Number(corridor.y)) ? Number(corridor.y) : (top + bottom) / 2
      const y = Math.min(bottom - 4, Math.max(top + 4, center + clampTrack * 5))
      const rightward = toLane.left > fromLane.left
      const fromGutter = rightward ? fromLane.right + 5 : fromLane.left - 5
      const toGutter = rightward ? toLane.left - 5 : toLane.right + 5
      // Cross-column flows are stage-level: they leave/enter at the top edge
      // midpoint of each lane, never from inside a card. The corridor run and
      // every vertical segment stay outside the lane bodies.
      const startX = (Number(fromLane.left) + Number(fromLane.right)) / 2
      const endX = (Number(toLane.left) + Number(toLane.right)) / 2
      return {
        y,
        fromGutter,
        toGutter,
        startX,
        endX,
        minX: Math.min(startX, endX),
        maxX: Math.max(startX, endX),
        inCorridor: y >= top && y <= bottom,
        points: [
          { x: startX, y: Number(fromLane.top) },
          { x: startX, y },
          { x: endX, y },
          { x: endX, y: Number(toLane.top) },
        ],
      }
    }

    /**
     * Adjacent-lane S curve whose control points live in the column gutter.
     *
     * The two anchors are chosen by the caller (caller.right ↔ tool.left for a
     * left-hand caller, caller.left ↔ tool.right for a right-hand caller). The
     * horizontal control offset is exactly half the anchor distance and is then
     * clamped inside [minEdge, maxEdge] — the two card-facing edges of the
     * gutter — so neither the controls nor the cubic curve can enter a card.
     */
    function adjacentRouteGeometry(from, to, fromLane, toLane) {
      if (from === undefined || to === undefined || fromLane === undefined || toLane === undefined) return null
      const rightward = Number(toLane.left) >= Number(fromLane.left)
      const gapLeft = rightward ? Number(fromLane.right) : Number(toLane.right)
      const gapRight = rightward ? Number(toLane.left) : Number(fromLane.left)
      const minEdge = Math.min(gapLeft, gapRight)
      const maxEdge = Math.max(gapLeft, gapRight)
      const x1 = Number(from.x)
      const x2 = Number(to.x)
      const dx = Math.abs(x2 - x1) * 0.5
      const direction = rightward ? 1 : -1
      const rawControlA = x1 + direction * dx
      const rawControlB = x2 - direction * dx
      // Strictly inside the gutter: never touch a card border. A degenerate
      // zero-width gutter collapses to its midpoint rather than drawing inward.
      const inset = maxEdge - minEdge > 1 ? 0.5 : 0
      const low = minEdge + inset
      const high = maxEdge - inset
      const clampControl = value => high <= low ? (minEdge + maxEdge) / 2 : Math.min(high, Math.max(low, value))
      const controlA = clampControl(rawControlA)
      const controlB = clampControl(rawControlB)
      return {
        start: from,
        end: to,
        controls: [
          { x: controlA, y: from.y },
          { x: controlB, y: to.y },
        ],
        dx,
        minEdge,
        maxEdge,
        controlA,
        controlB,
        inGutter: controlA >= minEdge && controlA <= maxEdge
          && controlB >= minEdge && controlB <= maxEdge,
        path: `M ${x1.toFixed(1)} ${Number(from.y).toFixed(1)} C ${controlA.toFixed(1)} ${Number(from.y).toFixed(1)}, ${controlB.toFixed(1)} ${Number(to.y).toFixed(1)}, ${x2.toFixed(1)} ${Number(to.y).toFixed(1)}`,
      }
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
     * Global central panel: a Ontos dashboard that lives outside the
     * conversation (registered on the `main` slot). Tabs: overview, the
     * multi-agent run lanes (tools), the execution ledger and the console.
     * Reads and writes go through the same authenticated channel as the dock.
     */
    function createGlobalPanel(ctx) {
      const ReactRef = React
      // Last successful board snapshot, kept across panel unmounts so reopening
      // the panel paints the lane board immediately and refreshes in place.
      let boardCache = null
      // The model catalog is polled together with the board; keep the last
      // good copy so one failed poll does not make the pickers blink between a
      // select and a free-text field.
      let modelCatalogCache = []

      function useLoader(loader, intervalMs, initial) {
        const [state, setState] = ReactRef.useState(() => initial !== undefined && initial !== null
          ? { value: initial, failed: false, error: '' }
          : { value: null, failed: false, error: '' })
        const [nonce, setNonce] = ReactRef.useState(0)
        const lastValue = ReactRef.useRef(initial !== undefined && initial !== null ? initial : undefined)
        const hasLast = ReactRef.useRef(initial !== undefined && initial !== null)
        ReactRef.useEffect(() => {
          let alive = true
          let inFlight = false
          let timer
          const stop = () => { if (timer !== undefined) { clearInterval(timer); timer = undefined } }
          const start = () => {
            stop()
            if (intervalMs > 0) timer = setInterval(run, intervalMs)
          }
          const run = async () => {
            // A slow poll must not land after a newer one and regress the view.
            if (inFlight) return
            inFlight = true
            let outcome
            try { outcome = await loader() } catch (error) { outcome = { ok: false, error: String(error) } }
            inFlight = false
            if (!alive) return
            if (outcome.ok) {
              let unchanged = false
              try { unchanged = hasLast.current === true && sameSnapshot(lastValue.current, outcome.value) } catch { unchanged = false }
              if (!unchanged) {
                lastValue.current = outcome.value
                hasLast.current = true
                setState({ value: outcome.value, failed: false, error: '' })
              }
            } else {
              hasLast.current = false
              lastValue.current = undefined
              setState(current => ({ value: current.value, failed: true, error: String(outcome.error ?? '') }))
            }
          }
          const hidden = () => typeof document !== 'undefined' && document.hidden === true
          if (!hidden()) { run(); start() }
          const onVisibility = () => {
            if (hidden()) { stop(); return }
            run()
            start()
          }
          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibility)
          }
          return () => {
            alive = false
            stop()
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibility)
            }
          }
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
          const active = locale === undefined || locale === null ? undefined : activeLocaleOf(locale)
          if (active !== undefined) language = String(active)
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
        const [agentsOutcome, eventsOutcome, approvalsOutcome, pipelinesOutcome, pipesOutcome, artifactsOutcome, stagesOutcome] = await Promise.all([
          callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/agent', view: 'full', limit: 200 } }),
          callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/event', view: 'status', limit: 200 } }),
          callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/approval', view: 'full', limit: 200 } }),
          callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/pipeline', view: 'full', limit: 200 } }),
          callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/pipe', view: 'full', limit: 200 } }),
          callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/artifact', view: 'full', limit: 200 } }),
          callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/stage', view: 'full', limit: 400 } }),
        ])
        if (!agentsOutcome.ok) return agentsOutcome
        const envelope = asRecord(agentsOutcome.value)
        if (envelope.ok === false) return { ok: false, error: `${envelope.code}: ${envelope.message ?? ''}` }
        const eventsEnvelope = eventsOutcome.ok ? asRecord(eventsOutcome.value) : {}
        const events = asRecord(eventsEnvelope).ok === false
          ? []
          : asArray(asRecord(asRecord(eventsEnvelope).data).items).map(matter => asRecord(asRecord(matter).status))
        const statusesOf = outcome => {
          if (outcome === undefined || outcome.ok !== true) return []
          const envelope = asRecord(outcome.value)
          if (asRecord(envelope).ok === false) return []
          return asArray(asRecord(asRecord(envelope).data).items).map(matter => asRecord(asRecord(matter).status))
        }
        const approvals = statusesOf(approvalsOutcome)
        const pipelines = statusesOf(pipelinesOutcome)
        const pipes = statusesOf(pipesOutcome)
        const artifacts = statusesOf(artifactsOutcome)
        const stages = statusesOf(stagesOutcome)
        return { ok: true, value: { ...asRecord(envelope.data), events, approvals, pipelines, pipes, artifacts, stages } }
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
            interaction.abort(new Error('answered in the Ontos panel'))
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
        // A theme's brand-primary can be near-white in dark themes; the primary
        // action then rendered white-on-white. Use a fixed high-contrast pair
        // so the main advance action is always legible.
        color: 'rgb(255, 255, 255)',
        background: 'rgb(37, 99, 235)',
        border: '1px solid rgb(37, 99, 235)',
        fontWeight: 600,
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
        const monitor = useLoader(loadMonitor, 10000)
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
        const ledger = useLoader(loadExecutions, 6000)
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
        return h('div', { key: 'console', 'data-pm-console': 'tab', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
          h('div', { key: 'row', style: { display: 'flex', gap: 6 } }, [
            h('input', {
              key: 'in', type: 'text', value: script, placeholder: translate('console.placeholder'),
              'data-pm-console-input': '1',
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
            'data-pm-console-log': '1',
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
      function ToolsTab({ initialRoot, initialWorkspace, breadcrumb, onBackBoard } = {}) {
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
        const [upgradeBusy, setUpgradeBusy] = ReactRef.useState(false)
        const [sendPhase, setSendPhase] = ReactRef.useState('idle')
        const [switchPending, setSwitchPending] = ReactRef.useState('')
        const [commandCatalog, setCommandCatalog] = ReactRef.useState({ rows: [], tokens: new Set(), byToken: new Map() })
        const [skillNames, setSkillNames] = ReactRef.useState([])
        const composerLayerRef = ReactRef.useRef(null)
        let sendTimer
        const dockInputRef = ReactRef.useRef(null)
        let dockTimer
        // One toolbar row: a primary-actions popover on the left and a filter
        // bar toggle on the right. The bar itself renders under the row.
        const [menuOpen, setMenuOpen] = ReactRef.useState(false)
        const [filtersOpen, setFiltersOpen] = ReactRef.useState(false)
        const [filters, setFilters] = ReactRef.useState({ stages: [...STAGES], subagents: true, query: '', activeOnly: false })
        // Pipeline interaction state: the assign picker, the provide-info
        // popover, and the terminate confirmation.
        const [assignStage, setAssignStage] = ReactRef.useState(null)
        // Selected pipeline when several live sessions have one (null = follow
        // the on-screen session, then the first live pipeline).
        const [rootOverride, setRootOverride] = ReactRef.useState(() => asText(initialRoot) ?? null)
        // Workspace split: '' means all workspaces, otherwise a workspace id.
        const [workspaceFilter, setWorkspaceFilter] = ReactRef.useState(() => asText(initialWorkspace) ?? '')
        // Inline goal editing in the pipeline header.
        const [goalEditing, setGoalEditing] = ReactRef.useState(false)
        const [goalText, setGoalText] = ReactRef.useState('')
        // Inline budget editing in the pipeline header.
        const [budgetEditing, setBudgetEditing] = ReactRef.useState(false)
        const [budgetDraft, setBudgetDraft] = ReactRef.useState('')
        // VALIDATE gate: send_back also nudges/recruits EXECUTE when checked.
        const [gateAutoAdvance, setGateAutoAdvance] = ReactRef.useState(true)
        // VALIDATE execution policy (agent preset used by recruits).
        const [policyEditing, setPolicyEditing] = ReactRef.useState(false)
        const [policyDraft, setPolicyDraft] = ReactRef.useState('')
        // Right-hand slide-over inspector: session / artifact / tool call.
        const [inspector, setInspector] = ReactRef.useState(null)
        const [inspectorPrompt, setInspectorPrompt] = ReactRef.useState('')
        // Full transcript is fetched on demand through the session provider,
        // never mixed into the 2s lane snapshot: the main poll stays lean.
        const [inspectorTranscript, setInspectorTranscript] = ReactRef.useState(null)
        const [templateBusy, setTemplateBusy] = ReactRef.useState(false)
        const [templateMenuOpen, setTemplateMenuOpen] = ReactRef.useState(false)
        const [confirmStop, setConfirmStop] = ReactRef.useState(false)
        const [laneWidthMode, setLaneWidthMode] = ReactRef.useState('asymmetric')
        const [motionMode, setMotionMode] = ReactRef.useState('full')
        const [xraySession, setXraySession] = ReactRef.useState(null)
        const [hoveredPipeSeq, setHoveredPipeSeq] = ReactRef.useState(null)
        const [budgetBreakdownOpen, setBudgetBreakdownOpen] = ReactRef.useState(false)
        // Compact IA (route B information architecture): nav/settings popovers,
        // drawer-side budget editor state.
        const [navOpen, setNavOpen] = ReactRef.useState(false)
        const [navQuery, setNavQuery] = ReactRef.useState('')
        const [navCursor, setNavCursor] = ReactRef.useState(0)
        const navSearchRef = ReactRef.useRef(null)
        const [memberMenuStage, setMemberMenuStage] = ReactRef.useState(null)
        const [launchMode, setLaunchMode] = ReactRef.useState('orchestrate')
        const [launchTemplate, setLaunchTemplate] = ReactRef.useState('coding')
        const [launchGoal, setLaunchGoal] = ReactRef.useState('')
        const [settingsOpen, setSettingsOpen] = ReactRef.useState(false)
        const [budgetForm, setBudgetForm] = ReactRef.useState({ maxTurns: '', maxTokens: '', maxToolCalls: '', maxCost: '' })
        const [modelPolicyOpen, setModelPolicyOpen] = ReactRef.useState(false)
        const [modelPolicyDraft, setModelPolicyDraft] = ReactRef.useState({ stage: 'EXECUTE', role: 'default', provider: '', model: '' })
        const [launchRequirementsOpen, setLaunchRequirementsOpen] = ReactRef.useState(false)
        const [launchRequirementDraft, setLaunchRequirementDraft] = ReactRef.useState({ multimodal: false, modalities: {}, grades: {} })
        // Pipeline configuration drawer: single stage-focused panel with frozen
        // summary, explicit edit states, preview-before-apply and undoable clears.
        const [configStage, setConfigStage] = ReactRef.useState('EXECUTE')
        const [pendingClear, setPendingClear] = ReactRef.useState(null)
        const [clearUndo, setClearUndo] = ReactRef.useState(null)
        const [templatePreview, setTemplatePreview] = ReactRef.useState(null)
        const [templatePicked, setTemplatePicked] = ReactRef.useState(null)
        const [modelPolicyPicked, setModelPolicyPicked] = ReactRef.useState(null)
        const [neuralGeometry, setNeuralGeometry] = ReactRef.useState({})
        const [motionEvents, setMotionEvents] = ReactRef.useState([])
        const [blackout, setBlackout] = ReactRef.useState(false)
        const panelRootRef = ReactRef.useRef(null)
        const prevSnapshotRef = ReactRef.useRef(null)
        const motionTimerRef = ReactRef.useRef(null)
        const xrayTimerRef = ReactRef.useRef(null)
        const [provide, setProvide] = ReactRef.useState(null)
        // Artifact form overlay: create a draft or edit an existing draft.
        const [artifactForm, setArtifactForm] = ReactRef.useState(null)
        // Stage contract form overlay (input/output/acceptance for a stage).
        const [contractForm, setContractForm] = ReactRef.useState(null)
        // Expanded artifact row (version history).
        const [artifactExpanded, setArtifactExpanded] = ReactRef.useState(null)
        // Pipe strip shows the last five messages by default; expanding reveals
        // the whole (bounded) ring in a scrollable list.
        const [pipeExpanded, setPipeExpanded] = ReactRef.useState(false)
        const [pipeUndeliveredOnly, setPipeUndeliveredOnly] = ReactRef.useState(false)
        const [confirmTerminate, setConfirmTerminate] = ReactRef.useState(false)
        const cardNodes = ReactRef.useRef(new Map())
        const cardRects = ReactRef.useRef(new Map())
        const workspace = serviceOf(ctx, 'uiWorkspace')
        ReactRef.useEffect(() => {
          if (navOpen !== true) return
          const input = navSearchRef.current
          if (input !== null && input !== undefined && typeof input.focus === 'function') {
            try { input.focus() } catch { /* autofocus is best effort */ }
          }
        }, [navOpen])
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
        /** Turn the focused conversation into a scaffolding pipeline, then open the panel. */
        const upgradeToPipeline = async () => {
          const sessionId = asText(dock?.sessionId)
          if (sessionId === undefined) { report('dock-upgrade', translate('tools.dockUpgradeNoSession'), true); return }
          if (upgradeBusy === true) return
          setUpgradeBusy(true)
          try {
            const uri = `pm://dsh/pipeline/${encodeURIComponent(sessionId)}`
            const outcome = await callHost(ctx, 'pm/verb', { verb: 'get', args: { uri, view: 'status' } })
            const envelope = asRecord(outcome.ok ? outcome.value : {})
            const status = asRecord(asRecord(envelope.data).status) ?? {}
            const invoke = (action, args) => callHost(ctx, 'pm/verb', { verb: 'invoke', args: { uri, action, args } })
            const template = PIPELINE_TEMPLATES[0]
            if (template !== undefined) {
              if (asText(status.goal) === undefined) {
                const title = asText(status.title) ?? sessionId
                await invoke('set_goal', { text: title.slice(0, 500) })
              }
              if (Object.keys(asRecord(status.contracts)).length === 0) {
                for (const [stage, contract] of Object.entries(template.contracts)) {
                  await invoke('set_contract', { stage, ...contract })
                }
              }
              if ((Number(asRecord(status.budget).maxTurns) || 0) === 0) {
                await invoke('set_budget', { maxTurns: template.maxTurns })
              }
              if (asText(asRecord(asRecord(status.stagePolicies).VALIDATE).preset) === undefined) {
                await invoke('set_policy', { stage: 'VALIDATE', preset: 'readonly' })
              }
            }
            showPanel(ctx, 'pipeline')
            report('dock-upgrade', translate('tools.dockUpgraded'), false)
          } catch (error) {
            report('dock-upgrade', String(error?.message ?? error), true)
          } finally {
            setUpgradeBusy(false)
          }
        }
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
          const warnings = asArray(envelope.warnings).map(String).filter(Boolean)
          if (warnings.length > 0) {
            // An ok envelope can still carry a no-op warning (e.g. advance with
            // no live sessions). Show it instead of reporting a false success.
            report(key, `${okText} · ${warnings.join(' · ')}`, true)
          } else {
            report(key, okText)
          }
          lanes.reload()
          return true
        }
        const cancel = (agent) => {
          setConfirming('')
          return invoke(asText(agent.id) ?? '', `pm://dsh/agent/${encodeURIComponent(asText(agent.id) ?? '')}`, 'cancel',
            { reason: 'stopped from the Ontos lane' }, translate('tools.cancelled'))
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
            // A workspace tab scopes the new conversation to that workspace.
            workspace.startSession(workspaceFilter === '' ? undefined : workspaceFilter)
            report('new-session', translate('tools.sessionStarted'), false)
          } catch (error) {
            report('new-session', String(error && error.message ? error.message : error), true)
          } finally {
            setBusy('')
          }
        }
        /**
         * Ask the Host's own discovery seams for mention candidates and build
         * the native menu groups: `/` splits into the Host command sections and
         * the skill group, `@` carries the file/folder and session sections.
         */
        const loadMentions = async (sessionId, query, kind = 'reference', options = {}) => {
          const seq = mentionSeq.current + 1
          mentionSeq.current = seq
          const signal = typeof AbortController === 'function' ? new AbortController().signal : undefined
          const position = asRecord(options).position === 'inline' ? 'inline' : 'leading'
          const quoted = asRecord(options).quoted === true
          const drilled = asRecord(options).drilled === true
          // The Host suppresses both sources for a subagent session: a subagent
          // is fed by its parent, so it has no composer command catalog.
          const subagent = isSubagentSession(sessionId)
          const fileCall = kind === 'reference' ? remoteMethod(ctx, 'fileReferences', 'list') : undefined
          const sessionCall = kind === 'reference' && quoted === false
            ? remoteMethod(ctx, 'sessionReferenceResolver', 'candidates')
            : undefined
          const skillCall = kind === 'slash' && subagent === false ? remoteMethod(ctx, 'skills', 'list') : undefined
          const commandView = kind === 'slash' && subagent === false
            ? await sessionCommands(ctx, sessionId)
            : { ok: false, descriptors: [] }
          const commandDescriptors = asArray(commandView.descriptors)
          if (kind === 'slash') setCommandCatalog(commandCatalogOf(commandDescriptors))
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
          const [files, sessions, skills] = await Promise.all([
            kind === 'reference' ? ask(fileCall, sessionId, query, signal) : Promise.resolve([]),
            kind === 'reference' ? ask(sessionCall, sessionId, query, signal) : Promise.resolve([]),
            kind === 'slash' ? askSkills() : Promise.resolve([]),
          ])
          if (mentionSeq.current !== seq) return
          if (kind === 'slash') {
            setSkillNames(asArray(skills).map(skill => asText(asRecord(skill).name)).filter(name => name !== undefined))
          }
          let groups
          if (kind === 'slash') {
            const commandRows = slashMenuRows(commandDescriptors, query, position)
            const skillRows = skillMenuRows(skills, query)
            groups = [
              {
                source: 'command',
                title: translate('mention.group.command'),
                showGroupTitle: commandRows.some(row => row.section !== undefined) === false,
                items: commandRows,
              },
              {
                source: 'skill',
                title: translate('mention.group.skill'),
                showGroupTitle: true,
                items: skillRows,
              },
            ]
          } else {
            // Archived sessions stay out of every grouping surface, lanes
            // included, so they are not offerable as mention targets either.
            const archived = archivedSessionIdsOf(ctx)
            for (const agent of asArray(asRecord(lanes.value).items)) {
              if (archivedOf(agent)) archived.add(String(asRecord(agent).id ?? ''))
            }
            groups = [{
              source: 'reference',
              showGroupTitle: false,
              items: referenceMenuRows({
                files, sessions, sessionId, quoted, drilled, archived,
                snapshot: sessionsSnapshot(ctx),
              }),
            }]
          }
          const items = groups.flatMap(group => group.items)
          // The Host auto-closes a menu whose every ready group is empty, so
          // typing into no match simply dismisses the overlay.
          if (items.length === 0) {
            setMention(current => (current === null || current.sessionId !== sessionId ? current : null))
            return
          }
          setMention(current => (current === null || current.sessionId !== sessionId
            ? current
            : {
              ...current, kind, groups, items,
              loading: false, unavailable: false, index: 0,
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

        /** Learn the session's Host command spellings so typed `/token`s chip natively. */
        const loadCommandCatalog = async (sessionId) => {
          const view = await sessionCommands(ctx, sessionId)
          setCommandCatalog(commandCatalogOf(view.descriptors))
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
          loadCommandCatalog(id)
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
          // A leading /token that names one of this session's Host commands is a
          // command, not prose. A localized menu claim spelling resolves to the
          // canonical name so the executor always parses the line.
          const leading = /^\/([^\s]+)(?:\s|$)/u.exec(text)
          const commandRow = leading === null ? undefined : findCommandRow(commandCatalog.rows, String(leading[1] ?? ''))
          if (commandRow !== undefined) {
            const line = `/${commandRow.name}${text.slice(1 + String(leading[1]).length)}`
            const outcome = await executeHostCommand(id, line)
            if (outcome !== undefined) {
              flashSendPhase(outcome, { sessionId: id, clearDraft: true, dismiss: true })
              return
            }
            // Unknown to the live agent (cold session): fall through to a prompt.
          }
          const ok = dockMode === 'inject'
            ? await invoke(id, `pm://dsh/agent/${enc}`, 'inject', { message: text }, translate('tools.injected'))
            : await invoke(id, `pm://dsh/session/${enc}`, 'prompt', { text, mode: dockMode === 'steer' ? 'steer' : 'queue' },
              dockMode === 'steer' ? translate('tools.steered') : translate('tools.sent'))
          flashSendPhase(ok === true ? { ok: true } : { ok: false }, { sessionId: id, clearDraft: true, dismiss: true })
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

        /** Whether one card's session is a subagent continuation (fed by its parent). */
        const isSubagentSession = (sessionId) => {
          for (const item of asArray(asRecord(lanes.value).items)) {
            if (String(asRecord(item).id ?? '') !== sessionId) continue
            const status = asRecord(asRecord(item).status)
            return status.origin === 'subagent' || asText(status.parentSession) !== undefined
          }
          return false
        }

        const focusComposer = () => {
          const input = dockInputRef.current
          if (input && typeof input.focus === 'function') input.focus()
        }

        /** Execute one canonical command line on the Host command registry. */
        const executeHostCommand = async (sessionId, line) => {
          try {
            const result = await callHost(ctx, 'pm/verb', {
              verb: 'invoke',
              args: { uri: `pm://dsh/session/${encodeURIComponent(sessionId)}`, action: 'execute_command', args: { line } },
            })
            const envelope = asRecord(result.ok ? result.value : {})
            if (result.ok !== true || asRecord(envelope).ok === false) {
              const code = asText(asRecord(envelope).code)
              if (code === 'NOT_FOUND') return undefined
              return { ok: false, error: `${code ?? 'error'}: ${asText(asRecord(envelope).message) ?? ''}` }
            }
            const value = asRecord(asRecord(envelope).data)
            const settled = asRecord(value.result)
            return asText(settled.kind) === 'success'
              ? { ok: true }
              : { ok: false, error: asText(settled.text) ?? 'command failed' }
          } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
        }

        /** Reflect one submission outcome in the send pill (the dock keeps its own feedback). */
        const flashSendPhase = (outcome, settings = {}) => {
          const options = asRecord(settings)
          if (outcome === undefined || outcome.ok === true) {
            const sessionId = asText(options.sessionId)
            if (options.clearDraft === true && sessionId !== undefined) {
              setDrafts(current => ({ ...current, [sessionId]: '' }))
            }
            setSendPhase('ok')
            try {
              clearTimeout(sendTimer)
              sendTimer = setTimeout(() => {
                setSendPhase('idle')
                if (options.dismiss === true) blurDock()
              }, 1000)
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

        /** Replace the live mention token with an insertion, keeping the Host separator rule. */
        const replaceMentionToken = (state, insertion, mode = 'reference') => {
          const sessionId = state.sessionId
          const text = typeof drafts[sessionId] === 'string' ? drafts[sessionId] : ''
          const tokenLength = (state.quoted === true ? 2 : 1) + String(state.query ?? '').length
          // A claim chip takes the leading seat: the Host drops the whitespace
          // prefix so the chip is the draft's first node.
          const from = mode === 'claim' && text.slice(0, state.start).trim() === '' ? 0 : state.start
          const end = state.start + tokenLength
          const tail = text.charAt(end)
          const separator = tail === ' ' || tail === '\n' ? '' : ' '
          const next = `${text.slice(0, from)}${insertion}${separator}${text.slice(end)}`
          setDrafts(current => ({ ...current, [sessionId]: next }))
          return next
        }

        /** Consume the live trigger token (a bare command pick leaves the rest of the draft). */
        const consumeMentionToken = (state) => {
          const sessionId = state.sessionId
          const text = typeof drafts[sessionId] === 'string' ? drafts[sessionId] : ''
          const tokenLength = (state.quoted === true ? 2 : 1) + String(state.query ?? '').length
          setDrafts(current => ({
            ...current,
            [sessionId]: `${text.slice(0, state.start)}${text.slice(state.start + tokenLength)}`,
          }))
        }

        /** Descend one directory in the reference menu (drill / breadcrumb pick). */
        const openReferencePath = (state, path) => {
          const sessionId = state.sessionId
          const text = typeof drafts[sessionId] === 'string' ? drafts[sessionId] : ''
          const nextQuery = path === '' ? '' : `${path}/`
          const quoted = state.quoted === true || /\s/u.test(path)
          const prefix = quoted ? '@"' : '@'
          const tokenLength = (state.quoted === true ? 2 : 1) + String(state.query ?? '').length
          const next = `${text.slice(0, state.start)}${prefix}${nextQuery}${text.slice(state.start + tokenLength)}`
          setDrafts(current => ({ ...current, [sessionId]: next }))
          setMention({
            sessionId, kind: 'reference', start: state.start, query: nextQuery,
            quoted, drilled: true, position: 'inline', index: 0, loading: true,
            groups: [{ source: 'reference', showGroupTitle: false, status: 'pending', items: [] }],
            items: [],
          })
          loadMentions(sessionId, nextQuery, 'reference', { quoted, drilled: true, position: 'inline' })
          focusComposer()
        }

        const drillMention = (row) => {
          if (mention === null) return
          const path = asText(asRecord(row).path)
          if (path === undefined || asRecord(row).drill !== true) return
          openReferencePath(mention, path)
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
          const position = value.slice(0, token.start).trim() === '' ? 'leading' : 'inline'
          const same = mention !== null && mention.sessionId === sessionId
          setMention({
            sessionId, kind: token.kind, start: token.start, query: token.query,
            quoted: token.quoted === true, drilled: false, position,
            index: 0, loading: true,
            groups: same
              ? mention.groups
              : (token.kind === 'slash'
                ? [
                  { source: 'command', title: translate('mention.group.command'), showGroupTitle: true, status: 'pending', items: [] },
                  { source: 'skill', title: translate('mention.group.skill'), showGroupTitle: true, status: 'pending', items: [] },
                ]
                : [{ source: 'reference', showGroupTitle: false, status: 'pending', items: [] }]),
            items: same ? mention.items : [],
          })
          loadMentions(sessionId, token.query, token.kind, { position, quoted: token.quoted === true })
        }

        const pickMention = (row, action = 'pick') => {
          if (mention === null || row === undefined || row === null) return
          // The native menu fences picks off while a refined query is still
          // pending; the rows on screen are the previous query's candidates.
          if (mention.loading === true) return
          const state = mention
          const record = asRecord(row)
          if (action === 'drill') { drillMention(record); return }
          if (record.kind === 'command') {
            setMention(null)
            const claim = record.claim === true && asText(record.mention) !== undefined
            if (claim) {
              // A claim command becomes the leading chip; Enter sends the
              // canonical line once the arguments are typed.
              replaceMentionToken(state, String(record.mention), 'claim')
              focusComposer()
              return
            }
            // A bare command runs detached, exactly like a native menu pick:
            // the trigger token is consumed and nothing lands in the draft.
            consumeMentionToken(state)
            focusComposer()
            if (sendPhase === 'sending') return
            setSendPhase('sending')
            void executeHostCommand(state.sessionId, `/${String(record.canonical ?? record.name)}`)
              .then(outcome => flashSendPhase(outcome === undefined ? { ok: true } : outcome))
            return
          }
          const insertion = asText(record.mention)
          if (insertion === undefined) return
          replaceMentionToken(state, insertion, 'reference')
          setMention(null)
          focusComposer()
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

        function renderQuestion(sessionId, approval, question, index = 0, total = 1) {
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
              total > 1 ? h('span', { key: 'i', style: { ...captionStyle, marginRight: 4 } }, translate('tools.questionIndex', { index: index + 1, total })) : null,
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
              waitingAge(approval.askedAt) === '' ? null : h('div', { key: 'waiting', style: captionStyle },
                translate('tools.waitingFor', { age: waitingAge(approval.askedAt) })),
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
          const answeredQuestions = questions.filter(question => {
            const pick = pickOf(id, question.id)
            return asArray(pick.selected).length > 0 || String(pick.custom ?? '').trim() !== ''
          }).length
          const answered = answeredQuestions > 0
          const remaining = Math.max(0, questions.length - answeredQuestions)
          const disabled = busy !== '' || !answered
          return h('div', {
            key: id, 'data-pm-approval': id, 'aria-busy': working, className: 'pmv2-approval',
            style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 8px', border: '1px solid var(--dsw-alias-state-warn-primary)', borderRadius: 'var(--dsw-radius-md)' },
          }, [
            h('div', { key: 'kind', style: captionStyle }, [
              translate('tools.question'),
              questions.length > 1 ? ` · ${translate('tools.questionCount', { count: questions.length })}` : '',
              waitingAge(approval.askedAt) === '' ? '' : ` · ${translate('tools.waitingFor', { age: waitingAge(approval.askedAt) })}`,
            ].join('')),
            ...questions.map((question, index) => renderQuestion(sessionId, approval, asRecord(question), index, questions.length)),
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
            immediate || !answered || remaining === 0 ? null : h('div', { key: 'remaining', style: captionStyle },
              translate('tools.remainingQuestions', { count: remaining })),
            workingNote,
            note,
          ].filter(Boolean))
        }

        function registerCard(id, node) {
          const nodes = cardNodes.current
          if (node) nodes.set(id, node)
          else nodes.delete(id)
        }

        /**
         * The mention overlay: the Host's own candidate menu. Groups render in
         * roster order (command section rows or the skill group for `/`, the
         * file/subagent/session sections for `@`), each row carrying the native
         * glyph, title, alias, and right-aligned detail; a drilled `@` listing
         * gains the breadcrumb header, a pending group its skeleton rows.
         */
        function renderMentionMenu(state) {
          const groups = state.groups instanceof Array ? state.groups : []
          const selected = state.items[state.index]
          const crumbs = state.kind === 'reference' && state.drilled === true ? mentionCrumbs(state) : []
          const rows = []
          let section
          for (const group of groups) {
            const groupRows = asArray(group.items)
            // A settled empty group renders nothing at all (the reducer drops
            // the whole menu once every ready group is empty).
            if (groupRows.length === 0 && group.status !== 'pending') continue
            if (group.showGroupTitle === true && group.title !== undefined) {
              rows.push(h('div', {
                key: `group-${group.source}`, 'data-pm-mention-group': group.source,
                className: 'pmv2-mention-group', role: 'presentation',
              }, group.title))
            }
            if (group.status === 'pending' && groupRows.length === 0) {
              rows.push(h('div', {
                key: `skeleton-${group.source}`, 'data-pm-mention-loading': group.source,
                className: 'pmv2-mention-skeleton', role: 'status',
                'aria-label': translate('mention.loading'),
              }, [
                h('div', { key: 'a', className: 'pmv2-mention-skeleton-row' },
                  [h('span', { key: 'bar', className: 'pmv2-mention-skeleton-bar', style: { width: '32%' } })]),
                h('div', { key: 'b', className: 'pmv2-mention-skeleton-row' },
                  [h('span', { key: 'bar', className: 'pmv2-mention-skeleton-bar', style: { width: '48%' } })]),
              ]))
              continue
            }
            for (const row of groupRows) {
              if (row.section !== undefined && row.section !== section) {
                section = row.section
                rows.push(h('div', {
                  key: `section-${group.source}-${section}`, 'data-pm-mention-section': section,
                  className: 'pmv2-mention-section', role: 'presentation',
                }, section))
              }
              const index = state.items.indexOf(row)
              const active = selected !== undefined && selected === row
              rows.push(h('button', {
                key: `${group.source}-${row.kind}-${index}-${row.name}`,
                id: `pm-mention-${state.sessionId}-${index}`,
                type: 'button',
                role: 'option',
                'aria-selected': active,
                'data-pm-mention': row.mention,
                'data-pm-mention-row': row.kind,
                'data-pm-mention-active': active ? '1' : undefined,
                className: active ? 'pmv2-mention-item pmv2-mention-item-active' : 'pmv2-mention-item',
                // mousedown, not click: the composer keeps focus (combobox pattern).
                onMouseDown: event => event.preventDefault(),
                onMouseMove: active ? undefined : () => setMention(current => (current === null ? current : { ...current, index })),
                onClick: () => pickMention(row),
              }, [
                row.icon === undefined
                  ? null
                  : h('span', { key: 'icon', className: 'pmv2-mention-icon', 'aria-hidden': 'true' }, svgIcon(row.icon, 14)),
                h('span', { key: 'name', className: 'pmv2-mention-name' }, row.label ?? row.name ?? ''),
                row.alias === undefined || String(row.alias).toLowerCase() === String(row.label ?? '').toLowerCase()
                  ? null
                  : h('span', { key: 'alias', className: 'pmv2-mention-alias' }, row.alias),
                row.description === undefined || row.description === ''
                  ? null
                  : h('span', { key: 'desc', className: 'pmv2-mention-desc' }, row.description),
                row.drill === true
                  ? h('span', { key: 'trailing', className: 'pmv2-mention-trailing' }, [
                    active ? h('span', { key: 'hint', className: 'pmv2-mention-drill-hint', 'aria-hidden': 'true' }, translate('mention.drillHint')) : null,
                    active ? h('kbd', { key: 'key', className: 'pmv2-mention-drill-key', 'aria-hidden': 'true' }, translate('mention.drillKey')) : null,
                    h('span', {
                      key: 'drill', role: 'button', 'aria-label': translate('mention.drillAria'),
                      'data-pm-mention-drill': row.mention, className: 'pmv2-mention-drill',
                      // mousedown so the composer keeps focus; stopPropagation keeps
                      // the row's settling pick out of the descent.
                      onMouseDown: event => { event.preventDefault(); event.stopPropagation(); drillMention(row) },
                    }, svgIcon('chevronRight', 12)),
                  ].filter(Boolean))
                  : null,
              ].filter(Boolean)))
            }
          }
          return h('div', {
            key: 'mentions',
            'data-pm-mention-menu': state.sessionId,
            'data-pm-mention-kind': state.kind,
            'data-pm-mention-count': String(state.items.length),
            className: 'pmv2-mention-menu',
          }, [
            crumbs.length === 0 ? null : h('nav', {
              key: 'crumbs', className: 'pmv2-mention-crumbs', 'data-pm-mention-crumbs': '1',
              'aria-label': translate('mention.crumbsAria'),
            }, crumbs.flatMap((crumb, index) => [
              index === 0 ? null : h('span', { key: `sep-${index}`, className: 'pmv2-mention-crumb-sep', 'aria-hidden': 'true' }, svgIcon('chevronRight', 12)),
              h('button', {
                key: `crumb-${index}`,
                type: 'button',
                className: crumb.current === true ? 'pmv2-mention-crumb pmv2-mention-crumb-current' : 'pmv2-mention-crumb',
                'data-pm-mention-crumb': crumb.path,
                'aria-current': crumb.current === true ? 'location' : undefined,
                disabled: crumb.current === true,
                onMouseDown: event => { event.preventDefault(); openReferencePath(state, crumb.path) },
              }, crumb.label),
            ].filter(Boolean))),
            h('div', {
              key: 'rows',
              className: 'pmv2-mention-rows',
              role: 'listbox',
              'aria-label': translate('mention.listAria'),
              'aria-activedescendant': selected === undefined ? undefined : `pm-mention-${state.sessionId}-${state.items.indexOf(selected)}`,
            }, rows),
          ].filter(Boolean))
        }

        /** Breadcrumb trail of a drilled reference listing (empty when not drilled). */
        function mentionCrumbs(state) {
          const query = String(state.query ?? '')
          const slash = query.lastIndexOf('/')
          if (slash < 0) return []
          const segments = query.slice(0, slash).split('/').filter(segment => segment !== '')
          const crumbs = [{ label: translate('mention.crumbRoot'), path: '' }]
          for (const [index, segment] of segments.entries()) {
            crumbs.push({ label: segment, path: segments.slice(0, index + 1).join('/') })
          }
          crumbs[crumbs.length - 1].current = true
          return crumbs
        }


        /**
         * The card's live activity strip: what this conversation is doing right
         * now, from the bridged event ring the lane poll already carries. A
         * running waterfall shows its current step and elapsed time; otherwise
         * the latest settled event is named. The ticks are the last events,
         * taller for slower calls — a one-line waterfall on the card itself.
         */
        function renderActivity(rows, waitingAgeText) {
          // Low-level lifecycle events (agent/status, session/turn, …) are not
          // business actions. Hide them instead of literally translating them
          // into `最近 · 代理状态`; only tools/approvals/pipe/subagent work show.
          const meaningful = rows.filter(row => {
            if (row.ok === false) return true
            const name = String(row.name ?? '').toLowerCase()
            if (/(^|\/)(agent|session|turn|step|message|reasoning|prompt|context|lifecycle|status)(\/|$)/.test(name)) return false
            return /(tool|approval|pipe|subagent|artifact|execute|command|mcp|sandbox|error)/.test(name)
          })
          const running = meaningful.find(row => row.running === true)
          const last = meaningful.length === 0 ? undefined : meaningful[meaningful.length - 1]
          const waiting = waitingAgeText !== undefined && waitingAgeText !== null
          if (running === undefined && last === undefined && !waiting) return null
          const ticks = meaningful.slice(-8)
          const elapsed = running === undefined ? 0 : Math.max(0, Date.now() - Number(running.startedAt ?? Date.now()))
          return h('div', {
            key: 'activity',
            'data-pm-card-activity': waiting ? 'waiting' : running === undefined ? 'recent' : 'running',
            title: JSON.stringify(meaningful.slice(-8).map(row => row.name)),
            style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 },
          }, [
            h('span', {
              key: 'dot',
              className: waiting ? 'pmv2-waterfall-live' : running === undefined ? undefined : 'pmv2-waterfall-live',
              style: {
                width: 5, height: 5, borderRadius: 999, flex: 'none',
                background: waiting
                  ? 'var(--dsw-alias-state-warn-primary)'
                  : running === undefined ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-brand-primary)',
              },
            }),
            h('span', {
              key: 'text',
              style: { ...captionStyle, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            }, waiting
              ? translate('tools.cardActivityWaiting', { age: waitingAgeText === '' ? '—' : waitingAgeText })
              : running === undefined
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

        /**
         * Pinned decision queue: every pending human decision across sessions,
         * with direct actions. A pending approval can no longer hide inside a
         * lane card the operator is not looking at — the queue is always at the
         * top of the lanes view, and the APPROVE surface stays reachable.
         */
        /** Format a token count compactly (1.2k / 3.4M / 1.2B). */
        function formatTokens(value) {
          const count = Number(value) || 0
          if (count >= 1_000_000_000) return `${(count / 1_000_000_000).toFixed(1)}B`
          if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`
          if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`
          return String(count)
        }

        function waitingAge(at) {
          // Pipe/tracker times arrive as epoch ms, locale-ish strings as ISO.
          const parsed = typeof at === 'number' && Number.isFinite(at) ? at : Date.parse(String(at ?? ''))
          return Number.isFinite(parsed) ? relativeAge(parsed) : ''
        }

        function renderDecisionQueue(rows) {
          if (rows.length === 0) return null
          const agentOf = sessionId => allAgents.find(candidate => asText(asRecord(candidate).id) === sessionId)
          const titleOf = (sessionId) => {
            const agent = agentOf(sessionId)
            return asText(asRecord(asRecord(agent).status).title) ?? sessionId
          }
          // A pending decision can outlive the card (an archived or filtered
          // session); focus the card when it is on screen, otherwise open the
          // session through the workspace so the queue never dead-ends.
          const focusOrOpen = (sessionId) => {
            const owner = visibleAgents.find(candidate => asText(asRecord(candidate).id) === sessionId)
            if (owner !== undefined) focusAgent(owner)
            else open(sessionId)
          }
          const action = (id, key, label, onClick, skin = 'normal') => h('button', {
            key, type: 'button', 'data-pm-decision-action': key, 'data-pm-decision-for': id,
            style: {
              ...(skin === 'primary' ? primaryButtonStyle : skin === 'danger' ? dangerButtonStyle : buttonStyle),
              flex: 'none', minHeight: 24, padding: '2px 8px', fontSize: 11,
            },
            onClick: event => { event.stopPropagation(); onClick() },
          }, label)
          return h('section', {
            key: 'decision-queue',
            'data-pm-decision-queue': String(rows.length),
            'data-pm-decision-queue-count': String(rows.length),
            className: 'pmv2-decision-queue',
            'aria-label': translate('tools.decisionQueue'),
          }, [
            h('div', { key: 'head', className: 'pmv2-decision-queue-head' }, [
              h('span', { key: 'label' }, translate('tools.decisionQueue')),
              h('span', { key: 'count', className: 'pmv2-decision-count', 'aria-live': 'polite' }, String(rows.length)),
            ]),
            ...rows.map(entry => {
              const id = asText(entry.id) ?? ''
              const kind = asText(entry.kind) === 'tool' ? 'tool' : 'question'
              const session = asText(entry.session) ?? ''
              const questions = asArray(entry.questions).map(question => asRecord(question))
              const question = asRecord(questions[0])
              const intent = asRecord(question.intent)
              const reason = localized(entry.displayReason) ?? asText(entry.reason)
              const detail = kind === 'tool'
                ? [asText(entry.toolName), reason].filter(value => value !== undefined && value !== '').join(' · ')
                : asText(question.question) ?? asText(question.header) ?? ''
              const quick = []
              if (kind === 'tool') {
                quick.push(action(id, 'approve', translate('tools.approve'),
                  () => decide(session, entry, 'approve', {}, translate('tools.approved')), 'primary'))
                quick.push(action(id, 'reject', translate('tools.reject'),
                  () => decide(session, entry, 'reject', {}, translate('tools.rejected')), 'danger'))
              } else if (questions.length === 1 && intent.kind !== undefined) {
                quick.push(action(id, 'approve', translate('tools.approve'),
                  () => decide(session, entry, 'approve', {}, translate('tools.approved')), 'primary'))
                quick.push(action(id, 'reject', translate('tools.reject'),
                  () => decide(session, entry, 'reject', {}, translate('tools.rejected')), 'danger'))
              } else if (questions.length === 1 && question.multiSelect !== true && asArray(question.options).length > 0) {
                asArray(question.options).slice(0, 3).forEach((option, index) => {
                  const label = asText(asRecord(option).label)
                  if (label === undefined) return
                  quick.push(action(id, `option-${index}`, label, () => decide(session, entry, 'answer',
                    { answers: [answerItem(question, [label])] }, translate('tools.answered'))))
                })
              }
              if (quick.length === 0) {
                quick.push(action(id, 'open', translate('tools.decisionOpen'), () => focusOrOpen(session)))
              }
              return h('div', {
                key: id,
                'data-pm-decision': id,
                'data-pm-decision-kind': kind,
                className: 'pmv2-decision-row',
                role: 'button',
                tabIndex: 0,
                'aria-label': `${translate(kind === 'tool' ? 'tools.decisionTool' : 'tools.decisionQuestion')} · ${titleOf(session)} · ${detail}`,
                onKeyDown: event => {
                  if (event?.key !== 'Enter' && event?.key !== ' ') return
                  if (typeof event.preventDefault === 'function') event.preventDefault()
                  focusOrOpen(session)
                },
                onClick: event => {
                  const target = event?.target
                  if (target !== undefined && target !== null && typeof target.closest === 'function'
                    && target.closest('button') !== null) return
                  focusOrOpen(session)
                },
              }, [
                h('span', { key: 'badge', className: 'pmv2-decision-badge' },
                  translate(kind === 'tool' ? 'tools.decisionTool' : 'tools.decisionQuestion')),
                h('span', { key: 'session', className: 'pmv2-decision-session', title: titleOf(session) }, titleOf(session)),
                h('span', { key: 'detail', className: 'pmv2-decision-detail', title: detail }, detail),
                h('span', { key: 'wait', className: 'pmv2-decision-wait' }, waitingAge(entry.askedAt)),
                h('span', { key: 'actions', className: 'pmv2-decision-actions' }, quick),
              ])
            }),
          ])
        }

        /**
         * APPROVE lane empty state: states the lane's purpose and, when the
         * tracker still holds settled decisions, shows the three most recent so
         * a quiet lane reads as live infrastructure instead of a dead column.
         */
        function renderApproveEmpty(history) {
          const subjectOf = (entry) => {
            if (asText(entry.kind) === 'tool') return asText(entry.toolName) ?? translate('tools.approval.tool', { tool: 'tool' })
            const question = asRecord(asArray(entry.questions)[0])
            return asText(question.header) ?? asText(question.question) ?? translate('tools.question')
          }
          return h('div', { key: 'approve-empty', 'data-pm-approve-empty': '1', className: 'pmv2-lane-empty' }, [
            h('div', { key: 'title', className: 'pmv2-lane-empty-title' }, translate('tools.approveEmpty')),
            history.length === 0 ? null : h('div', {
              key: 'history', 'data-pm-decision-history': String(history.length), className: 'pmv2-history',
            }, [
              h('div', { key: 'head', className: 'pmv2-history-head' }, translate('tools.recentDecisions')),
              ...history.map(entry => {
                const id = asText(entry.id) ?? ''
                const state = asText(entry.state) ?? 'unavailable'
                const outcome = asText(entry.decidedBy) === 'cancelled' ? 'cancelled' : state
                return h('div', {
                  key: id, 'data-pm-history-entry': id, 'data-pm-history-outcome': outcome, className: 'pmv2-history-row',
                }, [
                  h('span', { key: 'outcome', className: 'pmv2-history-outcome' }, translate(`tools.outcome.${outcome}`)),
                  h('span', { key: 'subject', className: 'pmv2-history-subject', title: subjectOf(entry) }, subjectOf(entry)),
                  h('span', { key: 'age', className: 'pmv2-history-age' }, waitingAge(entry.decidedAt)),
                ])
              }),
            ]),
          ])
        }

        // ── pipeline rendering ─────────────────────────────────────────────
        const pipelineUri = () => `pm://dsh/pipeline/${encodeURIComponent(pipelineRoot)}`
        const pipeUri = () => `pm://dsh/pipe/${encodeURIComponent(pipelineRoot)}`
        const pipelineAction = (key, action, args, okText) => invoke(key, pipelineUri(), action, args, okText)
        const pipeAction = (key, action, args, okText) => invoke(key, pipeUri(), action, args, okText)
        // Stage objects own the stage-scoped verbs: advance, provide, the
        // VALIDATE verdict, assignment and contracts are all addressed to
        // pm://dsh/stage/<root>:<STAGE> so the UI drives the object model.
        const stageUriOf = stage => `pm://dsh/stage/${encodeURIComponent(`${pipelineRoot}:${stage}`)}`
        const stageAction = (key, stage, action, args, okText) => invoke(key, stageUriOf(stage), action, args, okText)
        const stageLabel = stage => translate(`pipeline.stage.${stage.toLowerCase()}`)
        const stageStateColor = state => state === 'waiting'
          ? 'var(--dsw-alias-state-warn-primary)'
          : state === 'running' ? 'var(--dsw-alias-brand-primary)'
            : state === 'done' ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)'
        const stageStateText = state => {
          const key = `pipeline.stage.state.${state}`
          const copy = translate(key)
          return copy === key ? state : copy
        }
        const stageEntries = stage => stageSessions(stage).filter(entry => entry.agent === undefined || matchesFilters(entry.agent))
        const stageHint = (stage, state, meta) => {
          const base = translate(`pipeline.stage.hint.${stage.toLowerCase()}`)
          if (stage !== 'HUMAN') return base
          const pending = asArray(asRecord(meta).pending)
          if (pending.length === 0) return base
          const age = waitingAge(asRecord(pending[0]).askedAt)
          return age === '' ? base : `${base} · ${translate('tools.waitingFor', { age })}`
        }

        /** Apply a pipeline playbook: goal, contracts, budget and readonly preset. */
        const applyPipelineTemplate = async template => {
          if (template === undefined || templateBusy === true) return
          setTemplateBusy(true)
          setTemplateMenuOpen(false)
          const goal = asText(pipeline.goal)
          try {
            if (goal === undefined || goal === '') {
              await invoke('template', pipelineUri(), 'set_goal', { text: template.goal }, translate('pipeline.templateApplied'))
            }
            for (const [stage, contract] of Object.entries(template.contracts)) {
              await invoke('template', pipelineUri(), 'set_contract', { stage, ...contract }, translate('pipeline.templateApplied'))
            }
            if ((Number(asRecord(pipeline.budget).maxTurns) || 0) === 0) {
              await invoke('template', pipelineUri(), 'set_budget', { maxTurns: template.maxTurns }, translate('pipeline.templateApplied'))
            }
            if (template.readonly === true) {
              await invoke('template', pipelineUri(), 'set_policy', { stage: 'VALIDATE', preset: 'readonly' }, translate('pipeline.templateApplied'))
            }
          } finally {
            setTemplateBusy(false)
          }
        }
        /** Command Switcher: workspace tabs, autofocus search and grouped pipeline rows. */
        function renderNavPanel() {
          const query = navQuery.trim().toLowerCase()
          const pipes = asArray(asRecord(lanes.value).pipes)
          const shortOf = entry => {
            const id = asText(asRecord(entry).rootSessionId) ?? ''
            const line = shortSessionLabel(asText(asRecord(entry).title) ?? id, id, 22)
            return { id, short: line, title: navSessionTitle(asRecord(entry).title, id, line.tail) }
          }
          const workspaceOf = entry => workspaceTitleOf(entry) || translate('pipeline.workspaceUnassigned')
          const matches = entry => {
            if (query === '') return true
            const info = shortOf(entry)
            const haystack = [
              info.title, asText(asRecord(entry).title) ?? '', info.id, info.short.tail, `#${info.short.tail}`,
              workspaceOf(entry), asText(asRecord(entry).workspacePath) ?? '',
            ].join(' ').toLowerCase()
            return haystack.includes(query)
          }
          const stateOf = entry => navPipelineState(entry)
          const undeliveredOf = entry => navPipelineUndelivered(entry, pipes)
          const isActive = entry => {
            if (asRecord(entry).terminated === true) return false
            return stateOf(entry) !== 'idle' || undeliveredOf(entry) > 0
          }
          const activeRank = entry => {
            const state = stateOf(entry)
            if (state === 'running') return 0
            if (state === 'waiting') return 1
            if (state === 'paused') return 2
            return undeliveredOf(entry) > 0 ? 2.5 : 3
          }
          const scoped = visiblePipelineStatuses.filter(matches)
          const archived = scoped.filter(entry => asRecord(entry).terminated === true)
          const live = scoped.filter(entry => asRecord(entry).terminated !== true)
          const active = live.filter(isActive).sort((left, right) => activeRank(left) - activeRank(right))
          const idle = live.filter(entry => !isActive(entry))
          const selectable = [...active, ...idle, ...archived]
          const cursorIndex = selectable.length === 0 ? -1 : Math.min(Math.max(0, navCursor), selectable.length - 1)
          const cursorId = cursorIndex < 0 ? undefined : asText(asRecord(selectable[cursorIndex]).rootSessionId)
          const choose = id => {
            setRootOverride(id)
            setNavOpen(false)
            setNavQuery('')
            setNavCursor(0)
          }
          const onSearchKeyDown = event => {
            const key = event?.key
            if (key === 'Escape') {
              if (typeof event.preventDefault === 'function') event.preventDefault()
              setNavOpen(false); setNavQuery(''); setNavCursor(0)
              return
            }
            if (key === 'ArrowDown' || key === 'ArrowUp') {
              if (typeof event.preventDefault === 'function') event.preventDefault()
              if (selectable.length === 0) return
              setNavCursor(current => {
                const base = Math.min(Math.max(0, current), selectable.length - 1)
                return key === 'ArrowDown' ? Math.min(selectable.length - 1, base + 1) : Math.max(0, base - 1)
              })
              return
            }
            if (key === 'Enter') {
              if (typeof event.preventDefault === 'function') event.preventDefault()
              if (cursorIndex >= 0) choose(asText(asRecord(selectable[cursorIndex]).rootSessionId) ?? '')
            }
          }
          const pipelineRow = entry => {
            const info = shortOf(entry)
            const state = stateOf(entry)
            const undelivered = undeliveredOf(entry)
            const active = info.id === pipelineRoot
            const cursor = info.id === cursorId
            const workspace = workspaceOf(entry)
            const dotClass = state === 'running' ? 'pmv2-dot-run' : state === 'waiting' ? 'pmv2-dot-waiting' : undefined
            const dotStyle = {
              width: 7, height: 7, borderRadius: 999, flex: 'none', boxSizing: 'border-box',
              background: state === 'running' ? 'var(--dsw-alias-brand-primary)'
                : state === 'waiting' ? 'var(--dsw-alias-state-warn-primary)'
                  : state === 'paused' ? 'var(--dsw-alias-label-secondary)' : 'transparent',
              border: state === 'idle' ? '1px solid var(--dsw-alias-label-secondary)' : '0',
            }
            return h('button', {
              key: info.id, type: 'button', role: 'tab',
              'data-pm-nav-pipeline': info.id, 'data-pm-session-capsule': info.id, 'data-pm-session-capsule-tail': info.short.tail,
              'data-pm-nav-row': '1', 'data-pm-nav-state': state,
              'data-pm-nav-title': info.title, 'data-pm-nav-short-id': info.short.tail,
              'data-pm-nav-cursor': cursor ? '1' : undefined,
              'data-pm-nav-undelivered': undelivered > 0 ? String(undelivered) : undefined,
              'data-pm-nav-workspace-badge': workspaceFilter === '' ? workspace : undefined,
              'aria-selected': active,
              className: `pmv2-nav-row${active ? ' pmv2-nav-row-active' : ''}${cursor ? ' pmv2-nav-row-cursor' : ''}`,
              title: `${info.title} · ${info.id}${workspaceFilter === '' ? ` · ${workspace}` : ''}`,
              style: {
                position: 'relative', display: 'flex', alignItems: 'center', gap: 8,
                width: '100%', height: 36, minHeight: 36, padding: '0 10px', boxSizing: 'border-box',
                border: '0', borderRadius: 'var(--dsw-radius-lg, 10px)',
                ...(active ? { background: 'var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2, rgba(255,255,255,0.08)))' } : {}),
                color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', textAlign: 'left',
              },
              onClick: () => choose(info.id),
            }, [
              active
                ? h('span', {
                  key: 'indicator', 'aria-hidden': 'true', 'data-pm-nav-indicator': '1', className: 'pmv2-nav-indicator',
                  style: {
                    position: 'absolute', left: 0, top: 8, bottom: 8, width: 3,
                    borderRadius: 999, background: 'var(--dsw-alias-brand-primary)',
                  },
                })
                : null,
              h('span', { key: 'left', style: { display: 'flex', alignItems: 'center', gap: 7, flex: 1, minWidth: 0 } }, [
                h('span', {
                  key: 'dot', 'aria-hidden': 'true', 'data-pm-nav-dot': state, className: dotClass,
                  style: dotStyle,
                }),
                h('span', {
                  key: 'title', 'data-pm-nav-title-text': info.title,
                  style: {
                    flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    textAlign: 'left', fontSize: 12, fontWeight: active ? 600 : 500,
                  },
                }, info.title),
              ]),
              h('span', { key: 'right', style: { display: 'flex', alignItems: 'center', gap: 6, flex: 'none', minWidth: 0 } }, [
                workspaceFilter === ''
                  ? h('span', {
                    key: 'workspace', 'data-pm-nav-workspace-micro': workspace,
                    title: workspace,
                    style: {
                      flex: 'none', maxWidth: 84, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      padding: '1px 5px', borderRadius: 5, fontSize: 9, lineHeight: '14px',
                      background: 'var(--dsw-alias-bg-layer-2, transparent)',
                      color: 'var(--dsw-alias-label-secondary)', opacity: 0.82,
                    },
                  }, workspace)
                  : null,
                h('span', {
                  key: 'short-id', 'data-pm-nav-short-id-text': info.short.tail,
                  style: {
                    flex: 'none', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                    fontSize: 10, color: 'var(--dsw-alias-label-secondary)', opacity: 0.7,
                  },
                }, `#${info.short.tail}`),
              ]),
            ])
          }
          const group = (key, label, entries) => entries.length === 0 ? null : h('div', {
            key: `group-${key}`, 'data-pm-nav-group': key,
            style: { display: 'flex', flexDirection: 'column', gap: 2 },
          }, [
            h('span', {
              key: 'label', 'data-pm-nav-group-title': key,
              style: { ...captionStyle, fontWeight: 600, fontSize: 10, padding: '2px 8px', display: 'block' },
            }, label),
            ...entries.map(pipelineRow),
          ])
          return h('div', {
            key: 'nav-panel', 'data-pm-nav-panel': navOpen ? 'open' : 'closed',
            role: 'dialog', 'aria-label': translate('pipeline.navHint'),
            style: {
              position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 65,
              width: 380, maxWidth: '92vw', maxHeight: 'min(84vh, 620px)', overflow: 'auto',
              display: 'flex', flexDirection: 'column', gap: 7, padding: 8,
              background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
              color: 'var(--dsw-alias-label-primary)',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-lg, 12px)',
              boxShadow: '0 18px 44px rgba(0, 0, 0, 0.32)',
            },
          }, [
            h('div', {
              key: 'search', 'data-pm-nav-search-wrap': '1',
              style: {
                display: 'flex', alignItems: 'center', gap: 6, height: 34, flex: 'none',
                padding: '0 9px', borderRadius: 'var(--dsw-radius-md)',
                border: '1px solid var(--dsw-alias-border-l1)',
                background: 'var(--dsw-alias-bg-layer-1, transparent)',
              },
            }, [
              h('span', { key: 'icon', 'aria-hidden': 'true', style: { flex: 'none', color: 'var(--dsw-alias-label-secondary)', fontSize: 13 } }, '⌕'),
              h('input', {
                key: 'input', type: 'search', ref: navSearchRef, autoFocus: true,
                'data-pm-nav-search': '1',
                value: navQuery,
                placeholder: translate('pipeline.navSearchPlaceholder'),
                'aria-label': translate('pipeline.navSearchPlaceholder'),
                onChange: event => { setNavQuery(String(event?.target?.value ?? '')); setNavCursor(0) },
                onKeyDown: onSearchKeyDown,
                style: {
                  flex: 1, minWidth: 0, height: 28, border: 0, outline: 'none', background: 'transparent',
                  color: 'inherit', fontSize: 12,
                },
              }),
              navQuery === ''
                ? null
                : h('button', {
                  key: 'clear', type: 'button', 'data-pm-nav-search-clear': '1',
                  'aria-label': translate('pipeline.navSearchClear'),
                  style: { ...iconButtonStyle, flex: 'none', minHeight: 20, padding: '0 4px', fontSize: 11 },
                  onClick: () => { setNavQuery(''); setNavCursor(0) },
                }, '×'),
            ]),
            h('div', { key: 'workspaces', 'data-pm-nav-workspaces': '1' }, [renderWorkspaceTabs()]),
            h('div', {
              key: 'list', 'data-pm-nav-list': '1',
              style: {
                display: 'flex', flexDirection: 'column', gap: 6,
                maxHeight: 360, overflowY: 'auto', overflowX: 'hidden', minHeight: 0, paddingRight: 2,
              },
            }, [
              group('active', translate('pipeline.navActiveGroup'), active),
              group('idle', translate('pipeline.navIdleGroup'), idle),
              group('archived', translate('pipeline.archivedPipelines'), archived),
              selectable.length === 0
                ? h('span', { key: 'empty', 'data-pm-nav-empty': '1', style: { ...captionStyle, padding: '12px 8px' } }, translate('pipeline.navNoMatch'))
                : null,
            ]),
            (asText(pipeline.goal) === undefined || asText(pipeline.goal) === '') && Object.keys(asRecord(pipeline.contracts)).length === 0
              ? h('div', { key: 'template', 'data-pm-nav-template': '1', style: { display: 'flex', flexWrap: 'wrap', gap: 4, paddingTop: 5, borderTop: '1px solid var(--dsw-alias-border-l1)' } }, [
                h('span', { key: 'label', style: { ...captionStyle, flex: '1 0 100%' } }, translate('pipeline.templateHint')),
                ...PIPELINE_TEMPLATES.map(template => h('button', {
                  key: template.id, type: 'button', 'data-pm-template': template.id,
                  disabled: templateBusy === true || busy !== '',
                  style: withDisabled({ ...buttonStyle, minHeight: 22, padding: '1px 7px', fontSize: 10 }, templateBusy === true || busy !== ''),
                  onClick: () => applyPipelineTemplate(template),
                }, translate(template.labelKey))),
              ])
              : null,
          ])
        }

        /** Top-right preferences / dangerous actions popover. */
        function renderSettingsMenu() {
          return h('div', {
            key: 'settings-menu', 'data-pm-settings-menu': '1',
            role: 'menu', 'aria-label': translate('pipeline.settingsHint'),
            style: {
              position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 65,
              width: 240, display: 'flex', flexDirection: 'column', gap: 4, padding: 8,
              background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
              color: 'var(--dsw-alias-label-primary)',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
              boxShadow: '0 18px 44px rgba(0, 0, 0, 0.32)',
            },
          }, [
            h('button', {
              key: 'lane-width', type: 'button', 'data-pm-lane-width': laneWidthMode,
              title: translate('pipeline.laneWidthHint'),
              style: { ...buttonStyle, justifyContent: 'flex-start', minHeight: 24, padding: '0 7px', fontSize: 11 },
              onClick: () => setLaneWidthMode(current => current === 'equal' ? 'asymmetric' : 'equal'),
            }, `${translate('pipeline.laneWidth')}: ${laneWidthMode === 'equal' ? translate('pipeline.laneEqual') : translate('pipeline.laneWeights')}`),
            h('button', {
              key: 'motion-mode', type: 'button', 'data-pm-motion-toggle': motionMode,
              title: translate('pipeline.motionHint'),
              style: { ...buttonStyle, justifyContent: 'flex-start', minHeight: 24, padding: '0 7px', fontSize: 11 },
              onClick: () => setMotionMode(current => current === 'full' ? 'reduced' : 'full'),
            }, `${translate('pipeline.motion')}: ${motionMode === 'full' ? translate('pipeline.motionFull') : translate('pipeline.motionReduced')}`),
            h('button', {
              key: 'filters', type: 'button', 'data-pm-filter-toggle': filtersOpen ? 'open' : 'closed',
              style: { ...buttonStyle, justifyContent: 'flex-start', minHeight: 24, padding: '0 7px', fontSize: 11 },
              onClick: () => { setFiltersOpen(current => !current); setSettingsOpen(false) },
            }, translate('tools.filters')),
            typeof Notification !== 'undefined' && Notification.permission === 'default' && humanAttention === true
              ? h('button', {
                key: 'notify', type: 'button', 'data-pm-attention-enable': '1',
                style: { ...buttonStyle, justifyContent: 'flex-start', minHeight: 24, padding: '0 7px', fontSize: 11 },
                onClick: () => { try { Notification.requestPermission() } catch { /* ignore */ } setSettingsOpen(false) },
              }, translate('pipeline.notifyEnable'))
              : null,
            h('button', {
              key: 'close-panel', type: 'button', 'data-pm-panel-back': '1',
              style: { ...buttonStyle, justifyContent: 'flex-start', minHeight: 24, padding: '0 7px', fontSize: 11 },
              onClick: () => {
                const layout = serviceOf(ctx, 'layout')
                if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(null)
                setSettingsOpen(false)
              },
            }, translate('panel.back')),
            h('div', { key: 'danger', style: { paddingTop: 5, marginTop: 2, borderTop: '1px solid var(--dsw-alias-border-l1)' } },
              pipelineTerminated
                ? h('span', { style: { ...captionStyle, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('pipeline.terminated'))
                : h('button', {
                  key: 'terminate', type: 'button', 'data-pm-pipeline-terminate': '1',
                  title: translate('pipeline.terminate'),
                  style: {
                    ...buttonStyle, justifyContent: 'flex-start', minHeight: 24, padding: '0 7px', fontSize: 11, width: '100%',
                    color: 'var(--dsw-alias-state-error-primary)', borderColor: 'var(--dsw-alias-state-error-primary)',
                  },
                  onClick: () => {
                    if (confirmTerminate !== true) { setConfirmTerminate(true); return }
                    invoke('pipeline-terminate', pipelineUri(), 'terminate', { reason: 'panel' }, translate('pipeline.terminated'))
                  },
                }, confirmTerminate ? translate('pipeline.terminateConfirm') : translate('pipeline.terminate'))),
          ].filter(Boolean))
        }

        /**
         * Single compact launch row. It replaces the old multi-line yellow
         * diagnosis and the lane-level repeated warning:
         * [template] [goal] [launch via ORCHESTRATE] [switch to direct].
         */
        function renderLaunchBar() {
          if (loaded !== true || pipelineTerminated) return null
          const executeSessions = stageSessions('EXECUTE')
          const executeLive = executeSessions.filter(entry => entry.live !== false)
          const allRetired = executeSessions.length > 0 && executeLive.length === 0
          // Retired pipelines use the in-lane "续派执行体" action instead.
          if (allRetired) return null
          const dispatchedKnown = Object.prototype.hasOwnProperty.call(pipeline, 'goalDispatchedAt')
          const dispatchedAt = Number(pipeline.goalDispatchedAt)
          const goalDispatched = Number.isFinite(dispatchedAt) && dispatchedAt > 0
          if (executeSessions.length > 0 && goalDispatched) return null
          if (executeSessions.length > 0 && dispatchedKnown === false) return null
          const effectiveGoal = launchGoal !== '' ? launchGoal : (asText(pipeline.goal) ?? '')
          const launching = busy === 'pipeline-launch'
          const template = launchTemplate
          const submitLabel = launching
            ? translate('pipeline.launching')
            : launchMode === 'direct' ? translate('pipeline.launchDirect') : translate('pipeline.launchOrchestrate')
          const templateLabel = key => translate(`pipeline.launchTemplate.${key}`)
          const needsDraft = asRecord(launchRequirementDraft)
          const needsModalities = asRecord(needsDraft.modalities)
          const needsGrades = asRecord(needsDraft.grades)
          // Explicit minimums; launch always sends this document so the backend
          // freezes requirements (including template defaults) at build start.
          const requirementInput = () => {
            const modalities = {}
            for (const key of REQUIREMENT_MODALITY_KEYS) if (needsModalities[key] === true) modalities[key] = true
            const grades = {}
            for (const key of REQUIREMENT_GRADE_KEYS) {
              const min = Number(needsGrades[key])
              if (Number.isInteger(min) && min > 0 && min <= 5) grades[key] = min
            }
            return { multimodal: needsDraft.multimodal === true, modalities, grades }
          }
          const needsSummary = requirementSummaryText(requirementInput())
          const needsCount = requirementTokens(requirementInput()).length
          const launchTemplates = asRecord(pipeline.launchTemplates)
          const templateInfo = asRecord(launchTemplates[template])
          const templateRequirements = asRecord(templateInfo.requirements)
          const templateDefaultParts = ASSIGNABLE_STAGES
            .map(stage => {
              const summary = requirementSummaryText(templateRequirements[stage], true)
              return summary === '' ? undefined : `${stageLabel(stage)} ${summary}`
            })
            .filter(Boolean)
          const templateDefaultText = Object.keys(templateRequirements).length === 0
            ? ''
            : templateDefaultParts.length === 0
              ? translate('pipeline.launchTemplateDefaultsNone')
              : translate('pipeline.launchTemplateDefaults', { summary: templateDefaultParts.join(' · ') })
          const optionStyle = { display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 10, flex: 'none', cursor: 'pointer' }
          const toggleNeeds = () => setLaunchRequirementsOpen(open => open !== true)
          const needsPanel = launchRequirementsOpen !== true ? null : h('div', {
            key: 'launch-requirements', 'data-pm-launch-requirements-panel': '1', role: 'region',
            'aria-label': translate('pipeline.launchRequirements'),
            style: {
              display: 'flex', flexDirection: 'column', gap: 5, padding: '6px 8px',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
              background: 'var(--dsw-alias-bg-layer-1, transparent)', fontSize: 10,
            },
          }, [
            h('div', { key: 'head', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 6 } }, [
              h('span', { key: 'title', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.launchRequirements')),
              h('span', { key: 'hint', style: { ...captionStyle, opacity: 0.7, flex: '1 1 180px', minWidth: 0 } }, translate('pipeline.launchRequirementsHint')),
            ]),
            h('div', { key: 'modalities', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 } }, [
              h('span', { key: 'label', style: { ...captionStyle, fontWeight: 600, flex: 'none' } }, translate('pipeline.launchModalities')),
              h('label', { key: 'multimodal', style: optionStyle }, [
                h('input', {
                  key: 'input', type: 'checkbox', checked: needsDraft.multimodal === true,
                  'data-pm-launch-multimodal': '1',
                  style: { margin: 0, flex: 'none' },
                  onChange: event => {
                    const checked = event?.target?.checked === true
                    setLaunchRequirementDraft(current => ({ ...asRecord(current), multimodal: checked }))
                  },
                }),
                translate('pipeline.modelMultimodal'),
              ]),
              ...REQUIREMENT_MODALITY_KEYS.map(key => h('label', { key, style: optionStyle }, [
                h('input', {
                  key: 'input', type: 'checkbox', checked: needsModalities[key] === true,
                  'data-pm-launch-modality': key,
                  style: { margin: 0, flex: 'none' },
                  onChange: event => {
                    const checked = event?.target?.checked === true
                    setLaunchRequirementDraft(current => {
                      const record = asRecord(current)
                      return { ...record, modalities: { ...asRecord(record.modalities), [key]: checked } }
                    })
                  },
                }),
                translate(`pipeline.capability.${key}`),
              ])),
              h('span', { key: 'hint', style: { ...captionStyle, opacity: 0.65 } }, translate('pipeline.launchModalitiesHint')),
            ]),
            h('div', { key: 'grades', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 } }, [
              h('span', { key: 'label', style: { ...captionStyle, fontWeight: 600, flex: 'none' } }, translate('pipeline.launchGrades')),
              ...REQUIREMENT_GRADE_KEYS.map(key => h('label', { key, style: optionStyle }, [
                h('span', { key: 'label', style: { ...captionStyle, opacity: 0.85 } }, translate(`pipeline.grade.${key}`)),
                h('select', {
                  key: 'select', value: String(Number(needsGrades[key]) > 0 ? Number(needsGrades[key]) : 0),
                  'data-pm-launch-grade': key, 'aria-label': translate(`pipeline.grade.${key}`),
                  onChange: event => {
                    const min = Math.max(0, Math.min(5, Number.parseInt(event.target.value, 10) || 0))
                    setLaunchRequirementDraft(current => {
                      const record = asRecord(current)
                      return { ...record, grades: { ...asRecord(record.grades), [key]: min } }
                    })
                  },
                  style: { ...inputStyle, padding: '0 2px', fontSize: 10, minHeight: 20, flex: 'none' },
                }, [0, 1, 2, 3, 4, 5].map(min => h('option', { key: String(min), value: String(min) },
                  min === 0 ? translate('pipeline.launchGradeAny') : `≥${min}`))),
              ])),
              h('span', { key: 'hint', style: { ...captionStyle, opacity: 0.65 } }, translate('pipeline.launchGradesHint')),
            ]),
            h('div', { key: 'foot', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 6 } }, [
              h('span', { key: 'summary', 'data-pm-launch-requirements-summary': '1', style: { ...captionStyle, fontWeight: 600 } },
                needsSummary === ''
                  ? translate('pipeline.launchNoExtraNeeds')
                  : translate('pipeline.launchRequirementsSummary', { detail: needsSummary })),
              templateDefaultText === ''
                ? null
                : h('span', { key: 'template-defaults', 'data-pm-launch-template-defaults': template, style: { ...captionStyle, opacity: 0.72 } }, templateDefaultText),
            ]),
          ])
          return h('div', {
            key: 'pipeline-launch', 'data-pm-launch-wrapper': '1',
            style: { display: 'flex', flexDirection: 'column', gap: 4, flex: 'none', minWidth: 0 },
          }, [
            h('section', {
              key: 'pipeline-launchbar',
              'data-pm-pipeline-launchbar': launchMode,
              'data-pm-goal-dispatched': goalDispatched ? '1' : '0',
              role: 'region',
              'aria-label': translate('pipeline.launchTitle'),
              style: {
                display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'nowrap', minWidth: 0,
                padding: '3px 6px', flex: 'none', overflow: 'hidden',
                border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
                background: 'var(--dsw-alias-bg-layer-1, transparent)',
              },
            }, [
              h('span', { key: 'title', style: { fontSize: 11, fontWeight: 700, flex: 'none', color: 'var(--dsw-alias-brand-primary)' } },
                translate('pipeline.launchTitle')),
              h('select', {
                key: 'template', 'data-pm-launch-template': template,
                value: template, 'aria-label': translate('pipeline.launchTemplateLabel'),
                title: translate(`pipeline.launchTemplateHint.${template}`),
                onChange: event => setLaunchTemplate(event.target.value),
                style: { ...inputStyle, flex: 'none', width: 104, minHeight: 22, padding: '0 4px', fontSize: 10 },
              }, ['coding', 'frontend', 'research'].map(key => h('option', { key, value: key }, templateLabel(key)))),
              h('input', {
                key: 'goal', type: 'text', 'data-pm-launch-goal': '1',
                value: effectiveGoal,
                placeholder: translate('pipeline.launchGoalPlaceholder'),
                'aria-label': translate('pipeline.launchGoalPlaceholder'),
                onChange: event => setLaunchGoal(event.target.value),
                style: { ...inputStyle, flex: '1 1 180px', minWidth: 100, minHeight: 22, padding: '0 6px', fontSize: 11 },
              }),
              h('button', {
                key: 'needs', type: 'button',
                'data-pm-launch-requirements-toggle': launchRequirementsOpen === true ? 'open' : 'closed',
                'aria-expanded': launchRequirementsOpen === true ? 'true' : 'false',
                title: translate('pipeline.launchRequirementsHint'),
                style: {
                  ...buttonStyle, minHeight: 22, padding: '0 6px', fontSize: 10, flex: 'none',
                  ...(launchRequirementsOpen === true
                    ? { borderColor: 'var(--dsw-alias-brand-primary)', color: 'var(--dsw-alias-brand-primary)' }
                    : {}),
                },
                onClick: event => {
                  event?.stopPropagation?.()
                  toggleNeeds()
                },
              }, `${launchRequirementsOpen === true ? '▴' : '▾'} ${translate('pipeline.launchNeeds')}${needsCount > 0 ? ` ${needsCount}` : ''}`),
              h('button', {
                key: 'submit', type: 'button', 'data-pm-launch-submit': launchMode,
                'data-pm-launch-busy': launching ? '1' : '0',
                disabled: launching || busy !== '' || effectiveGoal.trim() === '',
                style: withDisabled({ ...primaryButtonStyle, minHeight: 22, padding: '0 8px', fontSize: 11, flex: 'none' }, launching || busy !== '' || effectiveGoal.trim() === ''),
                onClick: async event => {
                  event?.stopPropagation?.()
                  const goal = effectiveGoal.trim()
                  if (goal === '' || launching) return
                  const ok = await invoke('pipeline-launch', pipelineUri(), 'launch', {
                    goal, mode: launchMode, template, requirements: requirementInput(),
                  }, translate('pipeline.launchDone'))
                  if (ok) setLaunchGoal('')
                },
              }, submitLabel),
              h('button', {
                key: 'mode', type: 'button', 'data-pm-launch-toggle': launchMode,
                title: translate('pipeline.launchModeHint'),
                style: { ...buttonStyle, minHeight: 22, padding: '0 6px', fontSize: 10, flex: 'none' },
                onClick: () => setLaunchMode(current => current === 'orchestrate' ? 'direct' : 'orchestrate'),
              }, launchMode === 'orchestrate' ? '▾ ' + translate('pipeline.launchSwitchDirect') : '▾ ' + translate('pipeline.launchSwitchOrchestrate')),
            ]),
            needsPanel,
          ])
        }

        /** Pipeline header: goal, budget, termination state. */        /** Pipeline header: goal, budget, termination state. */
        function renderPipelineHeader() {
          const saveBudget = () => {
            const parsed = Number.parseInt(budgetDraft, 10)
            if (!Number.isFinite(parsed) || parsed < 0) return
            setBudgetEditing(false)
            pipelineAction('set-budget', 'set_budget', { maxTurns: parsed }, translate('pipeline.advanced'))
          }
          const goal = asText(pipeline.goal)
          const turnsUsed = Number(asRecord(pipeline.budget).turnsUsed) || 0
          const maxTurns = Number(asRecord(pipeline.budget).maxTurns) || 0
          const tokensUsed = Number(asRecord(pipeline.budget).tokensUsed) || 0
          const maxTokens = Number(asRecord(pipeline.budget).maxTokens) || 0
          const policy = asText(asRecord(pipeline.budget).onExceeded) === 'terminate'
            ? ` · ${translate('pipeline.budgetTerminate')}`
            : ''
          const maxToolCalls = Number(asRecord(pipeline.budget).maxToolCalls) || 0
          const toolCallsUsed = Number(asRecord(pipeline.budget).toolCallsUsed) || 0
          const freshTokensUsed = Number(asRecord(pipeline.budget).freshTokensUsed) || 0
          // Legacy payloads only carried an aggregate tokensUsed; keep the bar
          // and text honest rather than showing a zero fresh meter.
          const freshMeter = freshTokensUsed > 0 ? freshTokensUsed : tokensUsed
          const cacheReadTokensUsed = Number(asRecord(pipeline.budget).cacheReadTokensUsed) || 0
          const maxCost = Number(asRecord(pipeline.budget).maxCost) || 0
          const costUsed = Number(asRecord(pipeline.budget).costUsed) || 0
          const costIncomplete = asRecord(pipeline.budget).costIncomplete === true
          const pricedRoutes = Number(asRecord(pipeline.budget).pricedRoutes) || 0
          const unpricedRoutes = Number(asRecord(pipeline.budget).unpricedRoutes) || 0
          const legacyTokensUsed = Number(asRecord(pipeline.budget).legacyTokensUsed) || 0
          const costCurrency = asText(asRecord(pipeline.budget).costCurrency) ?? 'USD'
          // All participating routes unpriced => say "unpriced" instead of "0 *",
          // which reads like a free/zero bill at a glance.
          const allUnpriced = costIncomplete && unpricedRoutes > 0 && pricedRoutes === 0
          const costLabel = allUnpriced
            ? translate('pipeline.costUnpriced')
            : `${costUsed.toFixed(4)} ${costCurrency}${maxCost > 0 ? `/${maxCost}` : ''}${costIncomplete ? ' *' : ''}`
          const tokenText = maxTokens > 0
            ? ` · ${translate('pipeline.budgetFreshTokens', { used: formatTokens(freshMeter), max: formatTokens(maxTokens) })}`
            : freshMeter > 0
              ? ` · ${translate('pipeline.budgetFreshNoCap', { used: formatTokens(freshMeter) })}`
              : ''
          const toolText = maxToolCalls > 0
            ? ` · ${translate('pipeline.budgetTools', { used: toolCallsUsed, max: maxToolCalls })}`
            : ''
          // Turn and token/tool budgets are different units: label them
          // separately instead of folding every meter into "turns".
          const contractsEmpty = Object.keys(asRecord(pipeline.contracts)).length === 0
          const pipelineEmpty = (goal === undefined || goal === '') && contractsEmpty
          const budgetText = (maxTurns > 0
            ? translate('pipeline.budgetTurns', { used: turnsUsed, max: maxTurns })
            : translate('pipeline.budgetUnlimited')) + policy + tokenText + toolText
          // The Host already combines turn/fresh-token/tool/cost pressure with
          // the same thresholds as health; prefer it over a second formula.
          const hostPressure = Number(asRecord(pipeline.budget).pressure)
          const budgetRatios = [
            maxTurns > 0 ? turnsUsed / maxTurns : 0,
            maxTokens > 0 ? freshMeter / maxTokens : 0,
            maxToolCalls > 0 ? toolCallsUsed / maxToolCalls : 0,
            maxCost > 0 ? costUsed / maxCost : 0,
          ].filter(ratio => Number.isFinite(ratio) && ratio > 0)
          const budgetRatio = Number.isFinite(hostPressure)
            ? Math.min(1, Math.max(0, hostPressure / 100))
            : budgetRatios.length === 0 ? 0 : Math.min(1, Math.max(...budgetRatios))
          const budgetBarColor = budgetRatio >= 0.9
            ? 'var(--dsw-alias-state-error-primary)'
            : budgetRatio >= 0.7 ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-brand-primary)'
          const headingTitle = asText(pipeline.title) ?? pipelineRoot
          const headingWorkspace = asText(breadcrumb?.workspaceTitle) ?? asText(pipelineWorkspace?.title)
          const headingTail = shortSessionLabel(headingTitle, pipelineRoot, 18).tail
          const headingClean = navSessionTitle(headingTitle, pipelineRoot, headingTail)
          const headingChars = Array.from(headingClean)
          const triggerTitle = headingChars.length > 18 ? `${headingChars.slice(0, 18).join('')}…` : headingClean
          const compactCost = allUnpriced
            ? translate('pipeline.costUnpriced')
            : `${costCurrency === 'USD' ? '$' : ''}${costUsed.toFixed(2)}${costIncomplete ? '*' : ''}`
          const compactPercent = `${Math.round(budgetRatio * 100)}%`
          const health = asRecord(pipeline.health)
          const healthState = asText(health.state)
          const healthReasons = asArray(health.reasons).map(String)
          const healthColor = healthState === 'ok'
            ? 'var(--dsw-alias-state-success-primary)'
            : healthState === 'attention' ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-state-warn-primary)'
          const cruise = asRecord(pipeline.cruise)
          const cruiseEnabled = cruise.enabled === true
          const cruiseStopped = asText(cruise.stopped)
          const confirmStopNow = confirmStop === true
          return h('div', {
            key: 'head-wrap', 'data-pm-head-wrap': '1',
            style: { position: 'relative', flex: 'none', minWidth: 0 },
          }, [
            h('section', {
              key: 'pipeline-head',
              'data-pm-pipeline': pipelineRoot,
              'data-pm-pipeline-goal': goal ?? '',
              'data-pm-pipeline-terminated': String(pipelineTerminated),
              'data-pm-topbar': '1',
              className: 'pmv2-pipeline-head pmv2-topbar',
              style: {
                display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap',
                minHeight: 40, padding: '3px 7px',
                border: '1px solid var(--dsw-alias-border-l1)',
                borderRadius: 'var(--dsw-radius-md)',
                background: 'var(--dsw-alias-bg-layer-1, transparent)',
              },
            }, [
              h('div', { key: 'left', style: { display: 'flex', alignItems: 'center', gap: 5, flex: 1, minWidth: 0 } }, [
                onBackBoard !== undefined
                  ? h('button', {
                    key: 'back-board', type: 'button', 'data-pm-back-board': '1',
                    title: translate('pipeline.backBoardHint'),
                    style: {
                      ...buttonStyle, flex: '0 1 auto', minHeight: 24, padding: '0 7px', fontSize: 11,
                      display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: 320,
                      overflow: 'hidden', whiteSpace: 'nowrap',
                    },
                    onClick: () => { onBackBoard() },
                  }, breadcrumb === undefined || breadcrumb === null ? [
                    h('span', { key: 'ws', 'data-pm-back-workspace': headingWorkspace ?? '' }, `← ${translate('board.title')}`),
                  ] : [
                    h('span', { key: 'ws', 'data-pm-back-workspace': headingWorkspace ?? '' }, translate('pipeline.backBoard', { title: headingWorkspace ?? translate('pipeline.workspaceUnassigned') })),
                    h('span', { key: 'sep', style: { color: 'var(--dsw-alias-label-secondary)', opacity: 0.6 } }, '/'),
                    h('span', {
                      key: 'task', 'data-pm-back-task': cleanTaskTitle({ title: breadcrumb.title }),
                      style: { overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
                    }, cleanTaskTitle({ title: breadcrumb.title })),
                    breadcrumb.branch === null || breadcrumb.branch === undefined || breadcrumb.branch === ''
                      ? null
                      : h('span', {
                        key: 'branch', 'data-pm-back-branch': breadcrumb.branch,
                        style: { overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--dsw-alias-label-secondary)', fontFamily: 'var(--dsw-alias-font-family-mono, monospace)', fontSize: 10 },
                      }, `⎇ ${shortBranchOf({ worktree: { branch: breadcrumb.branch } }, translate)}`),
                  ])
                  : null,
                h('button', {
                  key: 'nav', type: 'button', 'data-pm-nav-toggle': navOpen ? 'open' : 'closed',
                  'aria-expanded': navOpen, 'aria-haspopup': 'dialog',
                  title: translate('pipeline.navHint'),
                  style: {
                    ...buttonStyle, minHeight: 24, padding: '0 7px', fontSize: 11, flex: 'none',
                    display: 'inline-flex', alignItems: 'center',
                    maxWidth: 286, overflow: 'hidden', whiteSpace: 'nowrap',
                  },
                  onClick: event => {
                    event?.stopPropagation?.()
                    setSettingsOpen(false)
                    if (navOpen) { setNavOpen(false); return }
                    setNavQuery(''); setNavCursor(0); setNavOpen(true)
                  },
                }, [
                  h('span', {
                    key: 'main',
                    style: { display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, overflow: 'hidden' },
                  }, [
                  h('span', { key: 'icon', 'aria-hidden': 'true', style: { flex: 'none', color: 'var(--dsw-alias-label-secondary)' } }, '☰'),
                  headingWorkspace === undefined
                    ? null
                    : h('span', {
                      key: 'workspace', 'data-pm-nav-trigger-workspace': headingWorkspace,
                      style: {
                        flex: 'none', maxWidth: 92, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        color: 'var(--dsw-alias-label-secondary)', fontWeight: 400, fontSize: 10, opacity: 0.82,
                      },
                    }, `${headingWorkspace} /`),
                  h('span', {
                    key: 'title', 'data-pm-nav-trigger-title': triggerTitle,
                    style: {
                      minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      color: 'var(--dsw-alias-label-primary)', fontWeight: 700, fontSize: 12,
                    },
                  }, triggerTitle),
                  h('span', {
                    key: 'id', 'data-pm-nav-trigger-id': headingTail,
                    style: {
                      flex: 'none', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                      color: 'var(--dsw-alias-label-secondary)', fontWeight: 400, fontSize: 10, opacity: 0.7,
                    },
                  }, `#${headingTail}`),
                  ]),
                  h('span', {
                    key: 'arrow', 'aria-hidden': 'true', 'data-pm-nav-trigger-arrow': '1',
                    style: { flex: 'none', marginLeft: 8, color: 'var(--dsw-alias-label-secondary)', fontSize: 10 },
                  }, '▾'),
                ]),
                h('div', { key: 'actions', style: { position: 'relative', flex: 'none' } }, [
                  h('button', {
                    key: 'actions-toggle', type: 'button',
                    'data-pm-actions-toggle': '1',
                    'aria-label': translate('tools.actions'), 'aria-haspopup': 'menu',
                    'aria-expanded': menuOpen, title: translate('tools.actions'),
                    className: 'pmv2-icon-button', style: iconButtonStyle,
                    onClick: () => setMenuOpen(current => current === false),
                  }, '···'),
                  renderActionsMenu(),
                ]),
                goalEditing
                  ? h('span', { key: 'goal-edit', style: { flex: 1, minWidth: 120, display: 'flex', alignItems: 'center', gap: 4 } }, [
                    h('input', {
                      key: 'input', type: 'text', value: goalText, 'data-pm-pipeline-goal-input': '1',
                      'aria-label': translate('pipeline.goal'), autoFocus: true,
                      placeholder: translate('pipeline.goalPlaceholder'),
                      onChange: event => setGoalText(event.target.value),
                      onKeyDown: event => {
                        if (event.key !== 'Enter') return
                        setGoalEditing(false)
                        if (goalText.trim() !== '') pipelineAction('set-goal', 'set_goal', { text: goalText.trim() }, translate('pipeline.advanced'))
                      },
                      style: { ...inputStyle, flex: 1, minWidth: 0, padding: '1px 6px', fontSize: 12 },
                    }),
                    h('button', {
                      key: 'save', type: 'button', 'data-pm-pipeline-goal-save': '1',
                      style: { ...buttonStyle, minHeight: 22, padding: '1px 7px', fontSize: 11, flex: 'none' },
                      onClick: () => {
                        setGoalEditing(false)
                        if (goalText.trim() !== '') pipelineAction('set-goal', 'set_goal', { text: goalText.trim() }, translate('pipeline.advanced'))
                      },
                    }, translate('pipeline.send')),
                  ])
                  : h('span', {
                    key: 'goal', 'data-pm-pipeline-goal-text': '1',
                    role: 'button', tabIndex: 0,
                    title: `${translate('pipeline.goal')}${goal === undefined ? '' : `: ${goal}`}`,
                    style: {
                      flex: 1, minWidth: 80, fontSize: 12, fontWeight: 500, minHeight: 24,
                      display: 'inline-flex', alignItems: 'center',
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer',
                      color: goal === undefined || goal === '' ? 'var(--dsw-alias-label-secondary)' : undefined,
                      opacity: goal === undefined || goal === '' ? 0.7 : 1,
                    },
                    onClick: () => { setGoalText(goal ?? ''); setGoalEditing(true) },
                    onKeyDown: event => {
                      if (event?.key !== 'Enter' && event?.key !== ' ') return
                      if (typeof event.preventDefault === 'function') event.preventDefault()
                      setGoalText(goal ?? '')
                      setGoalEditing(true)
                    },
                  }, goal === undefined || goal === '' ? translate('pipeline.goalPlaceholder') : goal),
              ]),
              h('div', { key: 'right', style: { display: 'flex', alignItems: 'center', gap: 4, flex: 'none' } }, [
                h('button', {
                  key: 'budget-capsule', type: 'button',
                  'data-pm-budget-capsule': '1',
                  'data-pm-pipeline-budget': `${turnsUsed}/${maxTurns}`,
                  'data-pm-budget-ratio': String(Math.round(budgetRatio * 100)),
                  'data-pm-budget-cost': costUsed.toFixed(6),
                  'data-pm-budget-cost-incomplete': costIncomplete ? '1' : '0',
                  'data-pm-budget-cost-unpriced': allUnpriced ? '1' : '0',
                  'data-pm-budget-cache': String(cacheReadTokensUsed),
                  ...legacyTokensUsed > 0 ? { 'data-pm-budget-legacy': String(legacyTokensUsed) } : {},
                  title: `${budgetText} · ${costLabel}${legacyTokensUsed > 0 ? ` · legacy ${formatTokens(legacyTokensUsed)}` : ''} · ${translate('pipeline.budgetClickHint')}`,
                  style: {
                    ...buttonStyle, minHeight: 24, padding: '0 7px', fontSize: 10, flex: 'none',
                    display: 'inline-flex', alignItems: 'center', gap: 5,
                    color: budgetRatio >= 0.7 ? budgetBarColor : undefined,
                  },
                  onClick: () => { setInspector({ kind: 'budget' }); setNavOpen(false); setSettingsOpen(false) },
                }, [
                  h('span', { key: 'text', className: 'pmv2-tabular' },
                    allUnpriced ? `${compactCost} · ${turnsUsed}/${maxTurns || '∞'}` : `${compactCost} · ${compactPercent}`),
                  h('span', {
                    key: 'bar', 'aria-hidden': 'true',
                    style: { position: 'relative', width: 34, height: 3, borderRadius: 2, background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', flex: 'none' },
                  }, [h('span', {
                    key: 'fill', 'data-pm-budget-fill': String(Math.round(budgetRatio * 100)),
                    style: { display: 'block', height: '100%', width: `${Math.max(4, Math.round(budgetRatio * 100))}%`, background: budgetBarColor },
                  }), h('span', {
                    key: 'head', 'data-pm-budget-head': String(Math.round(budgetRatio * 100)),
                    className: budgetRatio >= 0.7 ? 'pmv2-budget-head-warn' : 'pmv2-budget-head',
                    style: { position: 'absolute', right: 0, top: 0, width: 2, height: 3, borderRadius: 1, background: budgetBarColor },
                  })]),
                ]),
                healthState === undefined ? null : h('span', {
                  key: 'health', 'data-pm-pipeline-health': healthState,
                  title: healthReasons.join(' · '),
                  style: { ...captionStyle, flex: 'none', color: healthColor, fontWeight: 600, maxWidth: 74, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                }, `${translate('pipeline.healthLabel')}: ${(() => {
                  const key = `pipeline.health.${healthState}`
                  const copy = translate(key)
                  return copy === key ? healthState : copy
                })()}`),
                pipelinePaused
                  ? h('span', {
                    key: 'paused', 'data-pm-pipeline-paused': '1',
                    title: asText(pipeline.pausedReason) ?? '',
                    style: { ...captionStyle, flex: 'none', color: 'var(--dsw-alias-state-warn-primary)', fontWeight: 600 },
                  }, translate('pipeline.paused'))
                  : null,
                h('button', {
                  key: 'cruise', type: 'button',
                  'data-pm-pipeline-cruise': cruiseEnabled ? 'on' : 'off', 'aria-pressed': cruiseEnabled,
                  title: cruiseStopped === undefined ? translate('pipeline.cruiseHint') : translate('pipeline.cruiseStopped', { reason: cruiseStopped }),
                  style: {
                    ...buttonStyle, minHeight: 24, padding: '0 6px', fontSize: 10, flex: 'none',
                    color: cruiseEnabled ? 'var(--dsw-alias-state-success-primary)' : undefined,
                    borderColor: cruiseEnabled ? 'var(--dsw-alias-state-success-primary)' : undefined,
                  },
                  onClick: () => pipelineAction('cruise', 'set_cruise', { enabled: !cruiseEnabled }, translate('pipeline.cruiseToggled')),
                }, cruiseEnabled ? translate('pipeline.cruiseOnShort') : translate('pipeline.cruiseOffShort')),
                pipelineTerminated ? null : h('button', {
                  key: 'pause', type: 'button', 'data-pm-pipeline-pause': '1',
                  title: translate(pipelinePaused ? 'pipeline.resume' : 'pipeline.pause'),
                  style: { ...buttonStyle, minHeight: 24, padding: '0 6px', fontSize: 10, flex: 'none' },
                  onClick: () => invoke(
                    pipelinePaused ? 'pipeline-resume' : 'pipeline-pause',
                    pipelineUri(), pipelinePaused ? 'resume' : 'pause',
                    pipelinePaused ? {} : { reason: 'panel' },
                    translate(pipelinePaused ? 'pipeline.resumed' : 'pipeline.pausedOk'),
                  ),
                }, translate(pipelinePaused ? 'pipeline.resumeShort' : 'pipeline.pauseShort')),
                pipelineTerminated ? null : h('button', {
                  key: 'stop', type: 'button',
                  'data-pm-pipeline-stop': confirmStopNow ? 'confirm' : 'idle',
                  title: translate('pipeline.stopHint'),
                  style: {
                    ...buttonStyle, minHeight: 24, padding: '0 6px', fontSize: 10, flex: 'none',
                    color: 'var(--dsw-alias-state-error-primary)', borderColor: 'var(--dsw-alias-state-error-primary)',
                  },
                  onClick: () => {
                    if (!confirmStopNow) { setConfirmStop(true); return }
                    setConfirmStop(false)
                    setBlackout(true)
                    try {
                      const timer = setTimeout(() => setBlackout(false), 220)
                      timer?.unref?.()
                    } catch { /* ignore */ }
                    pipelineAction('stop', 'terminate', { reason: 'emergency stop', interrupt: true }, translate('pipeline.stopped'))
                  },
                }, confirmStopNow ? translate('pipeline.stopConfirm') : translate('pipeline.stopShort')),
                h('button', {
                  key: 'config', type: 'button', 'data-pm-config-open': '1',
                  title: translate('pipeline.configHint'),
                  style: { ...buttonStyle, minHeight: 24, padding: '0 7px', fontSize: 11, flex: 'none' },
                  onClick: () => { setInspector({ kind: 'config' }); setNavOpen(false); setSettingsOpen(false) },
                }, translate('pipeline.config')),
                h('button', {
                  key: 'settings', type: 'button', 'data-pm-settings-toggle': settingsOpen ? 'open' : 'closed',
                  'aria-expanded': settingsOpen, title: translate('pipeline.settingsHint'),
                  style: { ...buttonStyle, minHeight: 24, width: 26, padding: 0, fontSize: 13, flex: 'none', justifyContent: 'center' },
                  onClick: event => { event?.stopPropagation?.(); setSettingsOpen(current => !current); setNavOpen(false) },
                }, '⚙'),
                pipelineTerminated
                  ? h('span', {
                    key: 'terminated', 'data-pm-pipeline-terminated-badge': '1',
                    style: { ...captionStyle, color: 'var(--dsw-alias-state-warn-primary)', fontWeight: 600, flex: 'none' },
                  }, translate('pipeline.terminated'))
                  : null,
              ]),
              noteFor('pipeline-pause'),
              noteFor('pipeline-resume'),
              noteFor('stop'),
              noteFor('pipeline-terminate'),
            ].filter(Boolean)),
            navOpen ? renderNavPanel() : null,
            settingsOpen ? renderSettingsMenu() : null,
          ])

        }

        /** Information pipe: the stages' shared message channel. */
        function renderPipeStrip(mode = 'notice') {
          const messages = asArray(pipeStatus?.messages)
          const undelivered = Number(pipeStatus?.undelivered ?? messages.filter(message => asRecord(message).delivered !== true).length) || 0
          if (mode === 'notice') {
            // One-line notification only: it never expands the lanes. The full
            // ring lives in the right `pipe` drawer.
            const bySeqDesc = (left, right) => (Number(right.seq) || 0) - (Number(left.seq) || 0)
            const newestUndelivered = messages
              .map(asRecord)
              .filter(message => message.delivered !== true)
              .sort(bySeqDesc)[0]
            const newest = newestUndelivered ?? messages.map(asRecord).sort(bySeqDesc)[0]
            const summary = newest === undefined
              ? translate('pipeline.pipeEmpty')
              : `${memberLabelForStage(asText(newest.from) ?? 'EXECUTE')} → ${memberLabelForStage(asText(newest.to) ?? 'ORCHESTRATE')} · ${asText(newest.text) ?? ''}`
            return h('section', {
              key: 'pipe', 'data-pm-pipe': pipelineRoot, 'data-pm-pipe-notice': '1',
              'data-pm-pipe-count': String(messages.length), 'data-pm-pipe-undelivered': String(undelivered),
              className: 'pmv2-pipe pmv2-pipe-notice',
              role: 'button', tabIndex: 0,
              title: translate('pipeline.pipeHint'),
              style: {
                display: 'flex', alignItems: 'center', gap: 6, minHeight: 30, flex: 'none',
                padding: '1px 8px', cursor: 'pointer', minWidth: 0,
                border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
                background: 'var(--dsw-alias-bg-layer-1, transparent)',
              },
              onClick: () => { setInspector({ kind: 'pipe' }); setNavOpen(false); setSettingsOpen(false) },
              onKeyDown: event => {
                if (event?.key !== 'Enter' && event?.key !== ' ') return
                if (typeof event.preventDefault === 'function') event.preventDefault()
                setInspector({ kind: 'pipe' })
              },
            }, [
              h('span', { key: 'title', style: { ...captionStyle, fontWeight: 600, flex: 'none' } }, translate('pipeline.pipe')),
              h('span', { key: 'count', style: { ...captionStyle, ...TABULAR, flex: 'none' } }, `· ${messages.length}`),
              undelivered > 0
                ? h('span', {
                  key: 'undelivered', 'data-pm-pipe-undelivered-badge': String(undelivered),
                  style: { ...captionStyle, ...TABULAR, flex: 'none', color: 'var(--dsw-alias-state-warn-primary)', border: '1px solid var(--dsw-alias-state-warn-primary)', borderRadius: 999, padding: '0 5px' },
                }, translate('pipeline.undelivered', { count: undelivered }))
                : null,
              h('span', {
                key: 'summary', 'data-pm-pipe-notice-summary': '1',
                style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...captionStyle, opacity: 0.8 },
              }, summary),
              undelivered > 0
                ? h('button', {
                  key: 'deliver', type: 'button', 'data-pm-pipe-deliver': '1', 'data-pm-pipe-deliver-all': String(undelivered), disabled: busy !== '',
                  style: withDisabled({ ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10, flex: 'none' }, busy !== ''),
                  onClick: event => { event?.stopPropagation?.(); pipeAction('pipe-deliver', 'deliver', {}, translate('pipeline.provided')) },
                }, translate('pipeline.deliverAll', { count: undelivered }))
                : null,
              h('button', {
                key: 'all', type: 'button', 'data-pm-pipe-all': '1',
                style: { ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10, flex: 'none' },
                onClick: event => { event?.stopPropagation?.(); setInspector({ kind: 'pipe' }) },
              }, `${translate('pipeline.pipeExpand', { count: messages.length })} ▾`),
            ].filter(Boolean))
          }
          const newPipeSeqs = new Set(motionEvents
            .filter(event => asText(asRecord(event).kind) === 'pipe')
            .map(event => String(asRecord(event).seq ?? '')))
          // The drawer always shows the complete ring; the inline notice never
          // expands, so the lanes keep their height.
          const detail = mode === 'detail'
          const expanded = detail || (pipeExpanded && messages.length > 5)
          const displayedMessages = detail && pipeUndeliveredOnly
            ? [...messages].filter(message => asRecord(message).delivered !== true)
            : messages
          const orderedMessages = [...displayedMessages].sort((left, right) => {
            const leftDelivered = asRecord(left).delivered === true ? 1 : 0
            const rightDelivered = asRecord(right).delivered === true ? 1 : 0
            if (leftDelivered !== rightDelivered) return leftDelivered - rightDelivered
            return (Number(asRecord(right).seq) || 0) - (Number(asRecord(left).seq) || 0)
          })
          return h('section', {
            key: 'pipe',
            'data-pm-pipe': pipelineRoot,
            'data-pm-pipe-count': String(messages.length),
            'data-pm-pipe-undelivered': String(undelivered),
            ...detail ? { 'data-pm-pipe-detail': '1' } : {},
            className: detail ? 'pmv2-pipe pmv2-pipe-detail' : 'pmv2-pipe',
            style: {
              display: 'flex', flexDirection: 'column', gap: 3,
              // Empty pipes collapse to a single compact bar instead of eating
              // two rows of the first screen.
              padding: messages.length === 0 ? '3px 8px' : '5px 8px',
              border: '1px solid var(--dsw-alias-border-l1)',
              borderRadius: 'var(--dsw-radius-md)',
              background: 'var(--dsw-alias-bg-layer-1, transparent)',
            },
          }, [
            h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
              h('span', { key: 'title', style: { ...captionStyle, fontWeight: 600, flex: 'none' } }, translate('pipeline.pipe')),
              h('span', { key: 'count', style: { ...captionStyle, ...TABULAR } }, `· ${messages.length}`),
              h('span', { key: 'sep', style: { ...captionStyle, opacity: 0.4 } }, '·'),
              undelivered > 0
                ? h('span', {
                  key: 'undelivered', 'data-pm-pipe-undelivered-badge': String(undelivered),
                  style: {
                    ...captionStyle, ...TABULAR, flex: 'none', color: 'var(--dsw-alias-state-warn-primary)',
                    border: '1px solid var(--dsw-alias-state-warn-primary)', borderRadius: 999, padding: '0 6px',
                  },
                }, translate('pipeline.undelivered', { count: undelivered }))
                : null,
              (() => {
                const overflow = asRecord(pipeStatus?.overflow)
                const evicted = Number(overflow.evicted) || 0
                const rejected = Number(overflow.rejected) || 0
                if (evicted === 0 && rejected === 0) return null
                return h('span', {
                  key: 'overflow',
                  'data-pm-pipe-overflow': `${evicted}/${rejected}`,
                  title: asText(overflow.lastReason) ?? '',
                  style: { ...captionStyle, color: 'var(--dsw-alias-label-secondary)', flex: 'none' },
                }, translate('pipeline.overflow', { evicted, rejected }))
              })(),
              messages.length === 0
                ? h('span', { key: 'empty', 'data-pm-pipe-empty': '1', style: { ...captionStyle, flex: 1 } }, translate('pipeline.pipeEmpty'))
                : null,
              h('div', { key: 'spacer', style: { flex: 1 } }),
              detail
                ? h('button', {
                  key: 'filter', type: 'button', 'data-pm-pipe-filter': pipeUndeliveredOnly ? 'undelivered' : 'all',
                  style: { ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10 },
                  onClick: () => setPipeUndeliveredOnly(current => !current),
                }, translate(pipeUndeliveredOnly ? 'pipeline.pipeFilterAll' : 'pipeline.pipeFilterUndelivered'))
                : null,
              messages.length > 5 && detail === false
                ? h('button', {
                  key: 'expand', type: 'button',
                  'data-pm-pipe-expand': expanded ? 'open' : 'closed',
                  'aria-expanded': expanded,
                  style: { ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10 },
                  onClick: () => setPipeExpanded(current => !current),
                }, translate(expanded ? 'pipeline.pipeCollapse' : 'pipeline.pipeExpand', { count: messages.length }))
                : null,
              h('button', {
                key: 'send', type: 'button', 'data-pm-pipe-send': '1',
                title: translate('pipeline.pipeSendHint'),
                style: { ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10, flex: 'none' },
                onClick: () => setProvide({
                  from: stageOfSession(focused) ?? 'HUMAN',
                  to: 'ORCHESTRATE',
                  text: '',
                }),
              }, translate('pipeline.pipeSend')),
              undelivered > 0
                ? h('button', {
                  key: 'deliver', type: 'button', 'data-pm-pipe-deliver': '1', disabled: busy !== '',
                  style: { ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10 },
                  onClick: () => pipeAction('pipe-deliver', 'deliver', {}, translate('pipeline.provided')),
                }, translate('pipeline.deliver'))
                : null,
            ].filter(Boolean)),
            detail
              ? h('div', {
                key: 'stats', 'data-pm-pipe-stats': '1',
                style: { display: 'flex', flexWrap: 'wrap', gap: '2px 8px', ...captionStyle, opacity: 0.8 },
              }, STAGES.map(stage => {
                const inbound = messages.filter(message => asText(asRecord(message).to) === stage).length
                const outbound = messages.filter(message => asText(asRecord(message).from) === stage).length
                if (inbound === 0 && outbound === 0) return null
                return h('span', { key: stage, 'data-pm-pipe-stat': stage }, `${stageLabel(stage)} ${translate('pipeline.pipeIn', { count: inbound })} ${translate('pipeline.pipeOut', { count: outbound })}`)
              }).filter(Boolean))
              : null,
            messages.length === 0
              ? null
              : h('div', {
                key: 'list',
                'data-pm-pipe-list': expanded ? 'expanded' : 'recent',
                style: expanded
                  ? { display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 180, overflowY: 'auto', paddingRight: 2 }
                  : { display: 'flex', flexDirection: 'column', gap: 3 },
              }, (detail ? orderedMessages : orderedMessages.slice(0, 5)).map(message => {
                const seq = asRecord(message).seq
                const to = asText(asRecord(message).to) ?? ''
                const target = stageSessions(to)[0]
                return h('div', {
                  key: `m-${String(seq ?? '')}`,
                  'data-pm-pipe-message': String(seq ?? ''),
                  'data-pm-pipe-port-down': String(seq ?? ''),
                  'data-pm-pipe-port-up': String(seq ?? ''),
                  'data-pm-pipe-new': newPipeSeqs.has(String(seq ?? '')) ? '1' : undefined,
                  className: `pmv2-pipe-row${newPipeSeqs.has(String(seq ?? '')) ? ' pmv2-pipe-new' : ''}${asRecord(message).delivered !== true ? ' pmv2-pipe-wait' : ''}`,
                  'data-pm-pipe-from': asText(asRecord(message).from) ?? '',
                  'data-pm-pipe-to': to,
                  'data-pm-pipe-hover': String(hoveredPipeSeq ?? '') === String(seq ?? '') ? '1' : undefined,
                  onMouseEnter: () => setHoveredPipeSeq(String(seq ?? '')),
                  onMouseLeave: () => setHoveredPipeSeq(null),
                  role: target === undefined ? undefined : 'button',
                  tabIndex: target === undefined ? undefined : 0,
                  title: target === undefined ? '' : `${translate('pipeline.to')} ${memberLabelFor(target.sessionId)}`,
                  'data-pm-pipe-delivered': asRecord(message).delivered === true ? '1' : '0',
                  style: {
                    position: 'relative', display: 'flex', alignItems: 'baseline', gap: 5, fontSize: 11, minWidth: 0,
                    cursor: target === undefined ? 'default' : 'pointer',
                    padding: '2px 6px', borderRadius: 'var(--dsw-radius-sm)',
                    border: '1px solid var(--dsw-alias-border-l1)',
                    borderLeft: `2px solid ${asRecord(message).delivered === true
                      ? 'var(--dsw-alias-state-success-primary)'
                      : 'var(--dsw-alias-state-warn-primary)'}`,
                    background: 'var(--dsw-alias-bg-layer-2, transparent)',
                  },
                  onClick: event => {
                    if (target === undefined) return
                    const clicked = event?.target
                    if (clicked !== undefined && clicked !== null && typeof clicked.closest === 'function'
                      && clicked.closest('button') !== null) return
                    if (target.agent !== undefined) focusAgent(target.agent)
                    else open(target.sessionId)
                  },
                }, [
                  h('span', { key: 'from', style: { ...captionStyle, flex: 'none', color: 'var(--dsw-alias-brand-primary)' } },
                    `${memberLabelForStage(asText(asRecord(message).from) ?? 'EXECUTE')} → ${memberLabelForStage(to || 'ORCHESTRATE')}`),
                  h('span', { key: 'text', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    asText(asRecord(message).text) ?? ''),
                  asRecord(message).delivered === true
                    ? h('span', { key: 'delivered', style: { ...captionStyle, color: 'var(--dsw-alias-state-success-primary)' } }, '✓')
                    : h('button', {
                      key: 'deliver-one', type: 'button',
                      'data-pm-pipe-message-deliver': String(seq ?? ''), disabled: busy !== '',
                      className: asRecord(message).delivered !== true ? 'pmv2-deliver-ready' : undefined,
                      title: translate('pipeline.deliver'),
                      style: withDisabled({ ...buttonStyle, minHeight: 18, padding: '0 5px', fontSize: 10 }, busy !== ''),
                      onClick: () => pipeAction(`pipe-deliver-${String(seq ?? '')}`, 'deliver', { seq }, translate('pipeline.provided')),
                    }, translate('pipeline.deliver')),
                  h('span', {
                    key: 'port', 'data-port-key': `pipe:${String(seq ?? '')}`,
                    'data-port-edge': 'bottom', 'aria-hidden': 'true',
                    style: { position: 'absolute', left: '50%', bottom: -1, width: 2, height: 2, borderRadius: 999, background: 'var(--dsw-alias-border-l1)' },
                  }),
                ].filter(Boolean))
              }))
          ])
        }

        /** Shared framed sub-container used by the derived TOOLS/HUMAN lanes. */
        const ZONE_STYLE = { display: 'flex', flexDirection: 'column', gap: 3, padding: '5px 6px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)', background: 'var(--dsw-alias-bg-layer-2, transparent)' }

        /**
         * Which side of the TOOLS row faces a caller. Callers left of TOOLS
         * (ORCHESTRATE/EXECUTE) use the row's left edge; callers right of it
         * (VALIDATE) use the row's right edge. Dynamic so a VALIDATE→TOOLS
         * cable never starts on the wrong side and cuts back through the gate.
         */
        function toolPortSideFor(sessionId) {
          const stages = ['ORCHESTRATE', 'EXECUTE', 'TOOLS', 'VALIDATE', 'HUMAN']
          let stage = undefined
          for (const candidate of ['ORCHESTRATE', 'EXECUTE', 'VALIDATE']) {
            if (stageSessions(candidate).some(entry => entry.sessionId === sessionId)) { stage = candidate; break }
          }
          const fromIndex = stages.indexOf(stage)
          const toolsIndex = stages.indexOf('TOOLS')
          return fromIndex >= 0 && fromIndex > toolsIndex ? 'right' : 'left'
        }

        /** TOOLS stage: MCP/sandbox services first, then recent tool calls. */
        function renderToolsStage(meta) {
          const active = asArray(asRecord(meta).active)
          const newToolKeys = new Set(motionEvents
            .filter(event => asText(asRecord(event).kind) === 'tool')
            .map(event => `${asText(asRecord(event).sessionId) ?? ''}:${asText(asRecord(event).toolName) ?? ''}`))
          const servers = asArray(asRecord(meta).servers)
          const empty = active.length === 0 && servers.length === 0
          if (empty) {
            return h('div', {
              key: 'tools-empty', 'data-pm-tool-empty': '1', 'data-pm-tool-collapsed': '1',
              style: {
                ...captionStyle, padding: '3px 6px', border: '1px solid var(--dsw-alias-border-l1)',
                borderRadius: 'var(--dsw-radius-sm)', opacity: 0.72, minWidth: 0,
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              },
            }, translate('pipeline.toolsEmpty'))
          }
          const serverColor = state => state === 'ready' ? 'var(--dsw-alias-state-success-primary)'
            : state === 'fault' ? 'var(--dsw-alias-state-error-primary)'
              : 'var(--dsw-alias-state-warn-primary)'
          return h('div', {
            key: 'tools-stage', 'data-pm-tool-empty': empty ? '1' : undefined,
            style: { display: 'flex', flexDirection: 'column', gap: 8 },
          }, [
            // Upper zone: the tool runtime itself, always visible.
            h('div', {
              key: 'servers', 'data-pm-tool-zone': 'servers',
              style: {
                display: 'flex', flexDirection: 'column', gap: 3, padding: '5px 6px',
                border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)',
                background: 'var(--dsw-alias-bg-layer-2, transparent)',
              },
            }, [
              h('div', { key: 'title', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.toolServers')),
              servers.length === 0
                ? h('span', { key: 'none', style: { ...captionStyle, opacity: 0.8 } }, translate('pipeline.toolServersEmpty'))
                : null,
              ...servers.slice(0, 8).map((server, index) => {
                const serverId = asText(asRecord(server).id)
                const serverUri = serverId === undefined ? undefined : `pm://dsh/mcp/${encodeURIComponent(serverId)}`
                const serverState = asText(asRecord(server).state) ?? ''
                return h('div', {
                  key: `s-${index}`,
                  style: { display: 'flex', flexDirection: 'column', gap: 2 },
                }, [h('div', {
                  key: 'row',
                  'data-pm-tool-server': serverId ?? '',
                  style: {
                    display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, padding: '3px 6px',
                    border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)',
                  },
                }, [
                  h('span', {
                    key: 'dot', 'aria-hidden': 'true',
                    style: { width: 7, height: 7, borderRadius: 999, flex: 'none', background: serverColor(serverState) },
                  }),
                  h('span', { key: 'label', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    asText(asRecord(server).label) ?? serverId ?? 'server'),
                  h('span', { key: 'state', style: { ...captionStyle, flex: 'none' } }, serverState),
                  serverUri === undefined ? null : h('button', {
                    key: 'probe', type: 'button', 'data-pm-tool-server-action': 'probe', 'data-pm-tool-server-id': serverId,
                    disabled: busy !== '',
                    title: translate('pipeline.probe'),
                    style: withDisabled({ ...buttonStyle, minHeight: 18, padding: '0 5px', fontSize: 10 }, busy !== ''),
                    onClick: () => invoke(`mcp-probe-${serverId}`, serverUri, 'probe', {}, translate('pipeline.probed')),
                  }, translate('pipeline.probe')),
                  serverUri === undefined ? null : h('button', {
                    key: 'restart', type: 'button', 'data-pm-tool-server-action': 'restart', 'data-pm-tool-server-id': serverId,
                    disabled: busy !== '',
                    title: translate('pipeline.restart'),
                    style: withDisabled({ ...buttonStyle, minHeight: 18, padding: '0 5px', fontSize: 10 }, busy !== ''),
                    onClick: () => invoke(`mcp-restart-${serverId}`, serverUri, 'restart', {}, translate('pipeline.restarted')),
                  }, translate('pipeline.restart')),
                ].filter(Boolean)),
                // A rejected probe/restart surfaces inside the TOOLS column.
                serverUri === undefined ? null : noteFor(`mcp-probe-${serverId}`),
                serverUri === undefined ? null : noteFor(`mcp-restart-${serverId}`),
                ].filter(Boolean))
              }),
            ]),
            // Lower zone: recent calls (bounded ring, max 8 rows).
            h('div', {
              key: 'active', 'data-pm-tool-zone': 'active',
              style: {
                display: 'flex', flexDirection: 'column', gap: 3, padding: '5px 6px',
                border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)',
                background: 'var(--dsw-alias-bg-layer-2, transparent)',
              },
            }, [
              h('div', { key: 'title', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.runningCalls')),
              active.length === 0
                ? h('span', { key: 'none', style: { ...captionStyle, opacity: 0.8 } }, translate('pipeline.noRunningCalls'))
                : null,
              ...active.slice(0, 8).map((call, index) => h('div', {
                key: `a-${index}`,
                'data-pm-tool-active': `${asText(asRecord(call).sessionId) ?? ''}:${asText(asRecord(call).toolName) ?? ''}`,
                'data-pm-tool-port-left': asText(asRecord(call).sessionId) ?? '',
                'data-pm-tool-port-right': asText(asRecord(call).sessionId) ?? '',
                'data-pm-xray': xraySession !== null && xraySession !== (asText(asRecord(call).sessionId) ?? '') ? 'dim' : undefined,
                className: newToolKeys.has(`${asText(asRecord(call).sessionId) ?? ''}:${asText(asRecord(call).toolName) ?? ''}`) ? 'pmv2-tool-new' : undefined,
                onMouseEnter: () => enterXray(asText(asRecord(call).sessionId) ?? ''),
                onMouseLeave: () => leaveXray(),
                role: 'button', tabIndex: 0,
                title: translate('pipeline.inspectorOpen'),
                onClick: () => setInspector({ kind: 'tool', call }),
                onKeyDown: event => {
                  if (event?.key !== 'Enter' && event?.key !== ' ') return
                  if (typeof event.preventDefault === 'function') event.preventDefault()
                  setInspector({ kind: 'tool', call })
                },
                style: {
                  position: 'relative', display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, padding: '3px 6px', cursor: 'pointer',
                  border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)',
                },
              }, [
                (() => {
                  const sessionId = asText(asRecord(call).sessionId) ?? ''
                  const toolName = asText(asRecord(call).toolName) ?? ''
                  const side = toolPortSideFor(sessionId)
                  return h('span', {
                    key: 'port', 'data-port-key': `tool-${side}:${sessionId}:${toolName}`,
                    'data-port-edge': side, 'aria-hidden': 'true',
                    style: {
                      position: 'absolute', top: '50%', width: 2, height: 2, borderRadius: 999,
                      background: 'var(--dsw-alias-serial-border-l1, var(--dsw-alias-border-l1))',
                      [side]: -1,
                    },
                  })
                })(),
                h('span', {
                  key: 'tool', style: { fontWeight: 600, flex: 'none', color: 'var(--dsw-alias-state-business-primary)' },
                }, asText(asRecord(call).toolName) ?? 'tool'),
                h('span', {
                  key: 'pulse', 'aria-hidden': 'true', className: 'pmv2-tool-pulse',
                  style: { width: 4, height: 10, borderRadius: 2, background: STAGE_COLORS.TOOLS, flex: 'none' },
                }),
                h('span', {
                  key: 'member', 'data-pm-tool-member': asText(asRecord(call).sessionId) ?? '',
                  style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                }, memberLabelFor(asText(asRecord(call).sessionId) ?? '')),
                sessionBadge(asText(asRecord(call).sessionId) ?? ''),
                h('span', { key: 'age', className: 'pmv2-tabular', style: { ...captionStyle, flex: 'none', marginLeft: 'auto' } }, waitingAge(asRecord(call).at)),
              ])),
            ]),
            asArray(asRecord(meta).recent).length === 0 ? null : h('div', {
              key: 'history', 'data-pm-tool-zone': 'history',
              style: {
                display: 'flex', flexDirection: 'column', gap: 2, padding: '5px 6px',
                border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)',
                background: 'var(--dsw-alias-bg-layer-2, transparent)',
              },
            }, [
              h('div', { key: 'title', style: { ...captionStyle, fontWeight: 600, opacity: 0.75 } }, translate('pipeline.recentHistory')),
              asArray(asRecord(meta).recent).length === 0
                ? h('span', { key: 'none', style: { ...captionStyle, opacity: 0.6 } }, translate('pipeline.noTools'))
                : null,
              ...asArray(asRecord(meta).recent).slice(0, 6).map((call, index) => h('div', {
                key: `h-${index}`, 'data-pm-tool-recent': `${asText(asRecord(call).sessionId) ?? ''}:${asText(asRecord(call).toolName) ?? ''}`,
                style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, opacity: 0.55, padding: '1px 2px' },
              }, [
                h('span', { key: 'tool', style: { flex: 'none' } }, asText(asRecord(call).toolName) ?? 'tool'),
                h('span', {
                  key: 'member', 'data-pm-tool-member': asText(asRecord(call).sessionId) ?? '',
                  style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                }, memberLabelFor(asText(asRecord(call).sessionId) ?? '')),
                sessionBadge(asText(asRecord(call).sessionId) ?? ''),
                h('span', { key: 'age', className: 'pmv2-tabular', style: { flex: 'none', marginLeft: 'auto' } }, waitingAge(asRecord(call).at)),
              ])),
            ]),
          ])
        }

        /** Lightweight Markdown preview: headings, lists and fenced code only. */
        function renderPreviewBlocks(text) {
          const nodes = []
          const lines = String(text).split('\n')
          let index = 0
          while (index < lines.length) {
            const line = lines[index]
            const trimmed = line.trim()
            if (trimmed.startsWith('```')) {
              const code = []
              index += 1
              while (index < lines.length && lines[index].trim().startsWith('```') === false) {
                code.push(lines[index])
                index += 1
              }
              index += 1
              nodes.push(h('pre', {
                key: `code-${index}`, 'data-pm-preview-code': '1',
                style: {
                  margin: 0, padding: '3px 5px', borderRadius: 'var(--dsw-radius-sm)',
                  background: 'var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.12))',
                  fontFamily: 'var(--dsw-alias-font-family-mono, monospace)', fontSize: 10,
                  whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 48, overflow: 'hidden',
                },
              }, code.join('\n')))
              continue
            }
            if (/^#{1,3}\s+/.test(trimmed)) {
              nodes.push(h('div', {
                key: `h-${index}`, 'data-pm-preview-heading': '1',
                style: { fontWeight: 700, fontSize: 11 },
              }, trimmed.replace(/^#{1,3}\s+/, '')))
              index += 1
              continue
            }
            if (/^[-*]\s+/.test(trimmed)) {
              nodes.push(h('div', {
                key: `li-${index}`, 'data-pm-preview-li': '1',
                style: { display: 'flex', gap: 4, minWidth: 0 },
              }, [
                h('span', { key: 'bullet', style: { flex: 'none' } }, '•'),
                h('span', { key: 'text', style: { minWidth: 0, overflowWrap: 'anywhere' } }, trimmed.replace(/^[-*]\s+/, '')),
              ]))
              index += 1
              continue
            }
            if (trimmed === '') { index += 1; continue }
            nodes.push(h('div', { key: `p-${index}`, style: { overflowWrap: 'anywhere' } }, trimmed))
            index += 1
          }
          return nodes
        }

        /** HUMAN stage: pending approvals and versioned artifacts. */
        function renderHumanStage(meta) {
          const pendingIds = new Set(asArray(asRecord(meta).pending).map(entry => asText(entry.id)))
          const pending = approvalRows.filter(entry => pendingIds.size === 0 || pendingIds.has(asText(entry.id)))
          // No repeated summary rows: the pending and artifact zones below are
          // the authoritative content. Zero pending collapses to one quiet bar.
          const blocks = []
          if (pending.length === 0) {
            blocks.push(h('div', {
              key: 'pending-zero', 'data-pm-human-zone': 'pending', 'data-pm-human-collapsed': '1',
              style: {
                ...captionStyle, display: 'flex', alignItems: 'center', gap: 5, padding: '2px 6px',
                border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)', opacity: 0.72,
              },
            }, `${translate('pipeline.pendingZone')} · 0`))
          } else {
          const pendingZone = []
          if (pending.length === 0) {
            pendingZone.push(h('div', { key: 'p-none', style: captionStyle }, translate('tools.approveEmpty')))
          } else {
            for (const entry of pending.slice(0, 4)) {
              const sessionId = asText(entry.session) ?? ''
              pendingZone.push(h('div', {
                key: `p-${asText(entry.id)}`,
                'data-pm-human-pending': asText(entry.id) ?? '',
                style: { display: 'flex', flexDirection: 'column', gap: 3 },
              }, [
                h('div', { key: 'meta', style: captionStyle }, `${sessionId}`),
                renderApproval(sessionId, entry),
              ]))
            }
          }
            blocks.push(h('div', {
              key: 'pending-zone', 'data-pm-human-zone': 'pending',
              style: { ...ZONE_STYLE, position: 'relative', borderColor: 'var(--dsw-alias-state-warn-primary)' },
            }, [
              h('span', {
                key: 'port', 'data-port-key': 'human', 'data-port-edge': 'left', 'aria-hidden': 'true',
                style: { position: 'absolute', left: -1, top: '50%', width: 2, height: 2, borderRadius: 999, background: 'var(--dsw-alias-border-l1)' },
              }),
              h('div', { key: 'title', style: { ...captionStyle, fontWeight: 600, color: 'var(--dsw-alias-state-warn-primary)' } },
                `${translate('pipeline.pendingZone')} · ${pending.length}`),
              ...pendingZone,
            ]))
          }
          const artifactZone = [h('div', { key: 'a-title', style: { ...captionStyle, display: 'flex', alignItems: 'center', gap: 6 } }, [
            h('span', { key: 'label', style: { flex: 1 } }, translate('pipeline.artifacts')),
            h('button', {
              key: 'new', type: 'button', 'data-pm-artifact-new': '1', disabled: busy !== '' || pipelineTerminated,
              style: withDisabled({ ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10 }, busy !== '' || pipelineTerminated),
              onClick: () => setArtifactForm({ mode: 'create', title: '', content: '' }),
            }, translate('pipeline.artifactNew')),
          ])]
          if (artifactRows.length === 0) {
            artifactZone.push(h('div', { key: 'a-none', style: captionStyle }, translate('pipeline.noArtifacts')))
          } else {
            for (const artifact of artifactRows.slice(0, 8)) {
              const artifactId = asText(artifact.id) ?? ''
              const state = asText(artifact.state) ?? 'draft'
              const version = Number(artifact.version) || 0
              const expanded = artifactExpanded === artifactId
              const history = asArray(artifact.history).filter(item => asRecord(item).version !== undefined)
              artifactZone.push(h('div', {
                key: `a-${artifactId}`,
                'data-pm-human-artifact': artifactId,
                'data-pm-artifact-state': state,
                'data-pm-artifact-version': String(version),
                'data-pm-artifact-expanded': expanded ? 'true' : undefined,
                role: history.length > 0 ? 'button' : undefined,
                tabIndex: history.length > 0 ? 0 : undefined,
                'aria-expanded': history.length > 0 ? (expanded ? 'true' : 'false') : undefined,
                style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, padding: '2px 5px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)', cursor: history.length > 0 ? 'pointer' : 'default' },
                onKeyDown: event => {
                  if (history.length === 0) return
                  if (event?.key !== 'Enter' && event?.key !== ' ') return
                  if (typeof event.preventDefault === 'function') event.preventDefault()
                  setArtifactExpanded(current => current === artifactId ? null : artifactId)
                },
                onClick: event => {
                  const clicked = event?.target
                  if (clicked !== undefined && clicked !== null && typeof clicked.closest === 'function'
                    && clicked.closest('button') !== null) return
                  if (history.length === 0) return
                  setArtifactExpanded(current => current === artifactId ? null : artifactId)
                },
              }, [
                h('span', { key: 'title', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                  asText(artifact.title) ?? artifactId),
                h('span', { key: 'state', style: captionStyle }, state === 'committed'
                  ? translate('pipeline.artifactCommitted', { version })
                  : translate('pipeline.artifactDraft', { version })),
                state === 'committed' ? null : h('button', {
                  key: 'edit', type: 'button', 'data-pm-artifact-edit': artifactId, disabled: busy !== '' || pipelineTerminated,
                  style: withDisabled({ ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10 }, busy !== '' || pipelineTerminated),
                  onClick: () => setArtifactForm({
                    mode: 'edit', artifactId,
                    title: asText(artifact.title) ?? artifactId,
                    content: asText(artifact.content) ?? '',
                  }),
                }, translate('pipeline.edit')),
                state === 'committed' ? null : h('button', {
                  key: 'commit', type: 'button', 'data-pm-artifact-commit': artifactId, disabled: busy !== '' || pipelineTerminated,
                  style: withDisabled({ ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10 }, busy !== '' || pipelineTerminated),
                  onClick: () => invoke(`commit-${artifactId}`, `pm://dsh/artifact/${encodeURIComponent(`${pipelineRoot}:${artifactId}`)}`, 'commit', {}, translate('pipeline.committed')),
                }, translate('pipeline.commit')),
                h('button', {
                  key: 'inspect', type: 'button', 'data-pm-artifact-inspect': artifactId,
                  title: translate('pipeline.inspectorOpen'),
                  style: { ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10 },
                  onClick: event => {
                    if (typeof event?.stopPropagation === 'function') event.stopPropagation()
                    setInspector({ kind: 'artifact', id: artifactId })
                  },
                }, '↗'),
              ].filter(Boolean)))
              if (expanded) {
                const preview = (asText(artifact.content) ?? asText(artifact.preview) ?? '').trim()
                artifactZone.push(h('div', {
                  key: `a-${artifactId}-history`,
                  'data-pm-artifact-history': artifactId,
                  style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '2px 5px', fontSize: 10, color: 'var(--dsw-alias-label-secondary)' },
                }, [
                  preview === '' ? null : (() => {
                    const clipped = preview.length > 240 ? `${preview.slice(0, 240)}…` : preview
                    // Markdown-ish content renders as compact blocks; plain text
                    // keeps the exact pre-wrap preview (and its truncation rules).
                    const markdown = /(^|\n)\s*(#{1,3}\s|[-*]\s|```)/.test(clipped)
                    return h('div', {
                      key: 'preview', 'data-pm-artifact-preview': artifactId,
                      'data-pm-artifact-preview-md': markdown ? '1' : '0',
                      style: markdown
                        ? { display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 96, overflow: 'hidden', opacity: 0.9 }
                        : { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 64, overflow: 'hidden', opacity: 0.9 },
                    }, markdown ? renderPreviewBlocks(clipped) : [clipped])
                  })(),
                  h('div', { key: 'title', style: { fontWeight: 600 } }, translate('pipeline.artifactHistory')),
                  ...history.map((item, index) => {
                    const entry = asRecord(item)
                    const entryVersion = Number(entry.version) || 0
                    const entryState = asText(entry.state) ?? 'draft'
                    return h('div', {
                      key: `h-${index}`, 'data-pm-artifact-history-entry': String(entryVersion),
                      style: { display: 'flex', gap: 6, alignItems: 'baseline', minWidth: 0 },
                    }, [
                      h('span', { key: 'v', style: { flex: 'none', fontFamily: 'var(--dsw-alias-font-family-mono, monospace)' } }, `v${entryVersion}`),
                      h('span', { key: 's', style: { flex: 'none' } }, entryState),
                      h('span', { key: 'by', style: { flex: 'none', opacity: 0.75 } }, asText(entry.by) ?? ''),
                      h('span', { key: 'at', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                        asText(entry.note) ?? waitingAge(entry.at)),
                    ])
                  }),
                ]))
              }
            }
          }
          blocks.push(h('div', {
            key: 'artifact-zone', 'data-pm-human-zone': 'artifacts',
            style: ZONE_STYLE,
          }, artifactZone))
          return h('div', { key: 'human-stage', style: { display: 'flex', flexDirection: 'column', gap: 5 } }, blocks)
        }

        /** Assign picker: add a live session to a stage. */
        function renderAssignPicker(stage) {
          if (assignStage !== stage) return null
          const candidates = visibleAgents.filter(agent => {
            const id = asText(agent.id) ?? ''
            if (id === '') return false
            if (stage !== 'ORCHESTRATE' && assignedSessionIds.has(id)) return false
            return true
          })
          return h('div', {
            key: `assign-${stage}`,
            'data-pm-stage-assign-picker': stage,
            role: 'menu',
            style: {
              position: 'absolute', top: 28, left: 0, zIndex: 60,
              display: 'flex', flexDirection: 'column', gap: 2, padding: 6, minWidth: 200, maxWidth: 320,
              background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
              boxShadow: '0 14px 36px rgba(0, 0, 0, 0.28)', isolation: 'isolate',
            },
          }, [
            h('div', { key: 'head', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.selectSession')),
            candidates.length === 0
              ? h('div', { key: 'none', style: captionStyle }, translate('pipeline.noSession'))
              : candidates.slice(0, 12).map(agent => {
                const id = asText(agent.id) ?? ''
                return h('button', {
                  key: id, type: 'button', role: 'menuitem', 'data-pm-assign-session': id,
                  style: { ...buttonStyle, justifyContent: 'flex-start', textAlign: 'left', minHeight: 26, padding: '2px 8px', fontSize: 11 },
                  onClick: async () => {
                    await stageAction(`assign-${stage}-${id}`, stage, 'assign', { sessionId: id }, translate('pipeline.assigned'))
                    setAssignStage(null)
                  },
                }, `${asText(asRecord(agent.status).title) ?? id} · ${id}`)
              }),
          ])
        }

        /** Contract form overlay: input/output/tools/acceptance per assignable stage. */
        function contractDraftFor(stage, override) {
          const contract = asRecord(override ?? asRecord(pipeline.contracts)[stage])
          return {
            stage,
            input: asText(contract.input) ?? '',
            output: asText(contract.output) ?? '',
            acceptance: asText(contract.acceptance) ?? '',
            readTools: asArray(contract.readTools).map(item => String(item)).join(', '),
            writeTools: asArray(contract.writeTools).map(item => String(item)).join(', '),
          }
        }
        function contractToolList(value) {
          const seen = new Set()
          const tools = []
          for (const part of String(value ?? '').split(',')) {
            const name = part.trim()
            if (name === '' || seen.has(name)) continue
            seen.add(name)
            tools.push(name)
          }
          return tools
        }
        function contractRestoreArgs(stage) {
          const contract = asRecord(asRecord(pipeline.contracts)[stage])
          const args = { stage }
          for (const key of ['input', 'output', 'acceptance']) {
            const value = asText(contract[key])
            if (value !== undefined && value !== '') args[key] = value
          }
          for (const key of ['readTools', 'writeTools']) {
            const tools = asArray(contract[key]).map(item => String(item))
            if (tools.length > 0) args[key] = tools
          }
          return args
        }
        function renderContractForm(embedded = false) {
          if (contractForm === null) return null
          if (embedded !== true && (inspector?.kind === 'contract' || inspector?.kind === 'config')) return null
          const form = contractForm
          const stage = asText(form.stage) ?? 'EXECUTE'
          const field = (key, labelKey, rows) => h('textarea', {
            key, value: String(form[key] ?? ''), rows, ['data-pm-contract-' + key]: '1',
            'aria-label': translate(labelKey), placeholder: translate(labelKey),
            onChange: event => setContractForm(current => current === null ? current : ({ ...current, [key]: event.target.value })),
            style: { ...inputStyle, resize: 'vertical', minHeight: rows <= 2 ? 44 : 64, fontFamily: 'inherit' },
          })
          const lineField = (key, labelKey, placeholderKey) => h('input', {
            key, type: 'text', value: String(form[key] ?? ''),
            ['data-pm-contract-' + key]: '1',
            'aria-label': translate(labelKey), placeholder: translate(placeholderKey),
            onChange: event => setContractForm(current => current === null ? current : ({ ...current, [key]: event.target.value })),
            style: { ...inputStyle, fontSize: 11, padding: '2px 5px' },
          })
          const confirming = pendingClear === `contract-${stage}`
          return h('div', {
            key: 'contract-form',
            'data-pm-contract-form': stage,
            role: 'dialog',
            'aria-label': translate('pipeline.contract'),
            onKeyDown: event => {
              if (event?.key !== 'Escape') return
              if (typeof event.stopPropagation === 'function') event.stopPropagation()
              setPendingClear(null)
              setContractForm(null)
            },
            style: embedded === true
              ? { display: 'flex', flexDirection: 'column', gap: 7, flex: 1, minHeight: 0, overflow: 'auto' }
              : {
                position: 'absolute', inset: 0, zIndex: 72,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'rgba(0, 0, 0, 0.32)',
              },
          }, [h('div', {
            key: 'panel',
            style: embedded === true
              ? { display: 'flex', flexDirection: 'column', gap: 7, flex: 1, minHeight: 0 }
              : {
                display: 'flex', flexDirection: 'column', gap: 7, padding: 12, width: 440, maxWidth: '92%',
                background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
                border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
                boxShadow: '0 20px 48px rgba(0, 0, 0, 0.32)',
              },
          }, [
            h('div', { key: 'title', style: { fontSize: 12, fontWeight: 600 } },
              `${translate('pipeline.contract')} · ${stageLabel(stage)}`),
            h('div', { key: 'hint', style: captionStyle }, translate('pipeline.contractHint')),
            field('input', 'pipeline.contractInput', 2),
            field('output', 'pipeline.contractOutput', 2),
            h('div', { key: 'tools', style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 6 } }, [
              h('label', { key: 'read', style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } }, [
                h('span', { key: 'label', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.contractReadTools')),
                lineField('readTools', 'pipeline.contractReadTools', 'pipeline.contractReadToolsPlaceholder'),
              ]),
              h('label', { key: 'write', style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } }, [
                h('span', { key: 'label', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.contractWriteTools')),
                lineField('writeTools', 'pipeline.contractWriteTools', 'pipeline.contractWriteToolsPlaceholder'),
              ]),
            ]),
            h('div', { key: 'tools-hint', style: captionStyle }, translate('pipeline.contractToolsHint')),
            field('acceptance', 'pipeline.contractAcceptance', 2),
            noteFor(`contract-${stage}`),
            confirming
              ? h('div', { key: 'actions', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
                h('span', { key: 'confirm-hint', style: { ...captionStyle, flex: '1 1 180px', minWidth: 0 } }, translate('pipeline.clearConfirmHint')),
                h('button', {
                  key: 'cancel-clear', type: 'button', 'data-pm-contract-clear-cancel': '1',
                  style: { ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 10 },
                  onClick: () => setPendingClear(null),
                }, translate('pipeline.clearCancel')),
                h('button', {
                  key: 'confirm-clear', type: 'button', 'data-pm-contract-clear-confirm': '1', disabled: busy !== '',
                  style: withDisabled({ ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 10, color: 'var(--dsw-alias-state-warn-primary)' }, busy !== ''),
                  onClick: async () => {
                    const restore = contractRestoreArgs(stage)
                    const ok = await stageAction(`contract-${stage}`, stage, 'set_contract', { clear: true }, translate('pipeline.contractSaved'))
                    if (!ok) return
                    setPendingClear(null)
                    setContractForm(null)
                    if (Object.keys(restore).length > 1) {
                      setClearUndo({ kind: 'contract', stage, label: translate('pipeline.configUndoContract'), args: restore })
                    }
                  },
                }, translate('pipeline.clearConfirm')),
              ])
              : h('div', { key: 'actions', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
                h('button', {
                  key: 'clear', type: 'button', 'data-pm-contract-clear': '1', disabled: busy !== '',
                  style: withDisabled({ ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 10, color: 'var(--dsw-alias-state-warn-primary)', background: 'transparent', border: '1px solid transparent', opacity: 0.8 }, busy !== ''),
                  onClick: () => setPendingClear(`contract-${stage}`),
                }, translate('pipeline.contractClear')),
                h('div', { key: 'spacer', style: { flex: 1 } }),
                h('button', { key: 'cancel', type: 'button', style: buttonStyle, onClick: () => { setPendingClear(null); setContractForm(null) } },
                  translate('tools.cancel')),
                h('button', {
                  key: 'save', type: 'button', 'data-pm-contract-save': '1', disabled: busy !== '',
                  style: withDisabled(primaryButtonStyle, busy !== ''),
                  onClick: async () => {
                    const stageId = stage
                    const persisted = asRecord(asRecord(pipeline.contracts)[stageId])
                    const readTools = contractToolList(form.readTools)
                    const writeTools = contractToolList(form.writeTools)
                    const patch = {
                      input: String(form.input ?? ''),
                      output: String(form.output ?? ''),
                      acceptance: String(form.acceptance ?? ''),
                    }
                    if (readTools.length > 0 || asArray(persisted.readTools).length > 0) patch.readTools = readTools
                    if (writeTools.length > 0 || asArray(persisted.writeTools).length > 0) patch.writeTools = writeTools
                    const ok = await stageAction(`contract-${stageId}`, stageId, 'set_contract', patch, translate('pipeline.contractSaved'))
                    if (ok) {
                      setPendingClear(null)
                      setContractForm(null)
                    }
                  },
                }, translate('pipeline.save')),
              ]),
          ])])
        }

        /** Artifact form overlay: create a draft or edit one. */
        function renderArtifactForm() {
          if (artifactForm === null) return null
          const form = artifactForm
          const creating = form.mode === 'create'
          const title = String(form.title ?? '')
          const content = String(form.content ?? '')
          const save = async () => {
            if (title.trim() === '') return
            if (creating) {
              const ok = await pipelineAction('artifact-create', 'draft_artifact',
                { title: title.trim(), content }, translate('pipeline.artifactSaved'))
              if (ok) setArtifactForm(null)
              return
            }
            const artifactId = asText(form.artifactId) ?? ''
            const ok = await invoke(`artifact-write-${artifactId}`,
              `pm://dsh/artifact/${encodeURIComponent(`${pipelineRoot}:${artifactId}`)}`,
              'write', { title: title.trim(), content }, translate('pipeline.artifactSaved'))
            if (ok) setArtifactForm(null)
          }
          return h('div', {
            key: 'artifact-form',
            'data-pm-artifact-form': creating ? 'create' : `edit:${asText(form.artifactId) ?? ''}`,
            role: 'dialog',
            'aria-label': translate(creating ? 'pipeline.artifactNew' : 'pipeline.edit'),
            style: {
              position: 'absolute', inset: 0, zIndex: 72,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: 'rgba(0, 0, 0, 0.32)',
            },
          }, [h('div', {
            key: 'panel',
            style: {
              display: 'flex', flexDirection: 'column', gap: 8, padding: 12, width: 420, maxWidth: '92%',
              background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
              boxShadow: '0 20px 48px rgba(0, 0, 0, 0.32)',
            },
          }, [
            h('div', { key: 'title-label', style: { fontSize: 12, fontWeight: 600 } },
              translate(creating ? 'pipeline.artifactNew' : 'pipeline.edit')),
            h('input', {
              key: 'title', type: 'text', value: title, 'data-pm-artifact-title': '1',
              'aria-label': translate('pipeline.artifactTitle'), placeholder: translate('pipeline.artifactTitle'),
              onChange: event => setArtifactForm(current => current === null ? current : ({ ...current, title: event.target.value })),
              style: { ...inputStyle, padding: '3px 6px' },
            }),
            h('textarea', {
              key: 'content', value: content, rows: 6, 'data-pm-artifact-content': '1',
              'aria-label': translate('pipeline.artifactContent'), placeholder: translate('pipeline.artifactContent'),
              onChange: event => setArtifactForm(current => current === null ? current : ({ ...current, content: event.target.value })),
              style: { ...inputStyle, resize: 'vertical', minHeight: 96, fontFamily: 'inherit' },
            }),
            // A rejected save keeps the form open with the host error inside it.
            noteFor(creating ? 'artifact-create' : `artifact-write-${asText(form.artifactId) ?? ''}`),
            h('div', { key: 'actions', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
              h('div', { key: 'spacer', style: { flex: 1 } }),
              h('button', { key: 'cancel', type: 'button', style: buttonStyle, onClick: () => setArtifactForm(null) },
                translate('tools.cancel')),
              h('button', {
                key: 'save', type: 'button', disabled: title.trim() === '' || busy !== '',
                style: withDisabled(primaryButtonStyle, title.trim() === '' || busy !== ''),
                onClick: save,
              }, translate('pipeline.save')),
            ]),
          ])]) 
        }

        /** Provide-info overlay: stage-to-stage pipe message. */
        function renderProvideOverlay() {
          if (provide === null) return null
          const from = asText(provide.from) ?? 'EXECUTE'
          const to = asText(provide.to) ?? 'ORCHESTRATE'
          const text = String(provide.text ?? '')
          return h('div', {
            key: 'provide',
            'data-pm-provide': `${from}:${to}`,
            role: 'dialog',
            'aria-label': translate('pipeline.provide'),
            style: {
              position: 'absolute', inset: 0, zIndex: 70,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: 'rgba(0, 0, 0, 0.32)',
            },
          }, [h('div', {
            key: 'panel',
            style: {
              display: 'flex', flexDirection: 'column', gap: 8, padding: 12, width: 360, maxWidth: '90%',
              background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
              boxShadow: '0 20px 48px rgba(0, 0, 0, 0.32)',
            },
          }, [
            h('div', { key: 'title', style: { fontSize: 12, fontWeight: 600 } }, translate('pipeline.provide')),
            h('div', { key: 'route', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
              h('span', { key: 'from', style: captionStyle }, `${translate('pipeline.from')}: ${stageLabel(from)}`),
              h('span', { key: 'arrow', style: captionStyle }, '→'),
              h('select', {
                key: 'to', 'data-pm-provide-to': '1', value: to, 'aria-label': translate('pipeline.to'),
                style: { ...inputStyle, flex: 1, padding: '2px 4px' },
                onChange: event => setProvide(current => current === null ? current : ({ ...current, to: event.target.value })),
              }, STAGES.filter(stage => stage !== from).map(stage => h('option', { key: stage, value: stage }, stageLabel(stage)))),
            ]),
            h('textarea', {
              key: 'text', 'data-pm-provide-text': '1', value: text, rows: 3,
              'aria-label': translate('pipeline.provide'),
              placeholder: translate('tools.placeholder'),
              onChange: event => setProvide(current => current === null ? current : ({ ...current, text: event.target.value })),
              style: { ...inputStyle, resize: 'vertical', minHeight: 60, fontFamily: 'inherit' },
            }),
            h('label', { key: 'deliver', style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 } }, [
              h('input', {
                key: 'box', type: 'checkbox', 'data-pm-provide-deliver': '1',
                checked: provide.deliver !== false,
                onChange: event => setProvide(current => current === null ? current : ({ ...current, deliver: event.target.checked })),
              }),
              translate('pipeline.provideDeliver'),
            ]),
            noteFor(`provide-${from}-${to}`),
            h('div', { key: 'actions', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
              h('div', { key: 'spacer', style: { flex: 1 } }),
              h('button', {
                key: 'cancel', type: 'button', style: buttonStyle,
                onClick: () => setProvide(null),
              }, translate('tools.cancel')),
              h('button', {
                key: 'send', type: 'button', disabled: text.trim() === '' || busy !== '',
                style: withDisabled(primaryButtonStyle, text.trim() === '' || busy !== ''),
                onClick: async () => {
                  // One round-trip for record-and-deliver: the stage object
                  // appends the message (from is pinned to it) and injects it
                  // into the target stage's live agents.
                  const args = { to, text: text.trim(), ...provide.deliver === false ? {} : { deliver: true } }
                  const sent = await stageAction(`provide-${from}-${to}`, from, 'provide', args, translate('pipeline.provided'))
                  if (sent) setProvide(null)
                },
              }, translate('pipeline.send')),
            ]),
          ])]) 
        }

        /** One pipeline stage column. */
        function renderStage(stage) {
          const meta = asRecord(stageStatus[stage])
          const stageObject = asRecord(stageObjectOf(stage))
          const pipeMessages = asArray(pipeStatus?.messages)
          const inbound = pipeMessages.filter(message => asText(asRecord(message).to) === stage).length
          const outbound = pipeMessages.filter(message => asText(asRecord(message).from) === stage).length
          const state = asText(stageObject.state) ?? asText(meta.state) ?? 'idle'
          const derived = stage === 'TOOLS' || stage === 'HUMAN'
          const entries = derived ? [] : stageEntries(stage)
          const objectCount = Number(stageObject.count)
          const count = ASSIGNABLE_STAGES.includes(stage) && Number.isFinite(objectCount)
            ? objectCount
              : stage === 'TOOLS'
              ? asArray(meta.active).length + asArray(meta.servers).length + asArray(meta.recent).length
              : stage === 'HUMAN' ? asArray(meta.pending).length + artifactRows.length : entries.length
          // Compact right-aligned state breakdown instead of the tutorial hint.
          const breakdownCounts = { running: 0, waiting: 0, idle: 0 }
          for (const entry of entries) {
            const memberState = asText(entry.state) ?? 'idle'
            if (breakdownCounts[memberState] !== undefined) breakdownCounts[memberState] += 1
          }
          let memberBreakdown = entries.length === 0
            ? ''
            : [
              breakdownCounts.running > 0 ? translate('pipeline.breakdownRun', { count: breakdownCounts.running }) : undefined,
              breakdownCounts.waiting > 0 ? translate('pipeline.breakdownWaiting', { count: breakdownCounts.waiting }) : undefined,
              breakdownCounts.idle > 0 ? translate('pipeline.breakdownIdle', { count: breakdownCounts.idle }) : undefined,
            ].filter(Boolean).join(' · ')
          if (stage === 'HUMAN') {
            const humanPendingIds = new Set(asArray(meta.pending).map(entry => asText(asRecord(entry).id)))
            const oldestAsked = approvalRows
              .filter(entry => humanPendingIds.size === 0 || humanPendingIds.has(asText(asRecord(entry).id)))
              .map(entry => Date.parse(String(asText(asRecord(entry).askedAt) ?? '')))
              .filter(value => Number.isFinite(value))
              .sort((left, right) => left - right)[0]
            memberBreakdown = Number.isFinite(oldestAsked)
              ? `${translate('pipeline.stageWaiting')} ${waitingAge(oldestAsked)}`
              : ''
          }
          const laneUndelivered = pipeMessages.filter(message =>
            asText(asRecord(message).to) === stage && asRecord(message).delivered !== true).length
          // HUMAN with pending decisions gets an amber breathing border so the
          // operator notices the blocking lane without reading every row.
          const humanPendingCount = stage === 'HUMAN' ? asArray(meta.pending).length : 0
          const laneAlert = stage === 'HUMAN' && humanPendingCount > 0
          const advancable = ASSIGNABLE_STAGES.includes(stage)
            ? entries.filter(entry => entry.live !== false && entry.state !== 'running' && entry.state !== 'waiting').length
            : 0
          const liveEntries = entries.filter(entry => entry.live !== false)
          const hasLiveMember = liveEntries.length > 0
          const emptyLane = entries.length === 0
          const allRetired = entries.length > 0 && hasLiveMember === false
          const validateLive = stage === 'EXECUTE'
            ? stageSessions('VALIDATE').some(entry => entry.live !== false)
            : false
          const relayToValidate = async () => {
            await invoke('relay-send', pipeUri(), 'send', {
              from: 'EXECUTE',
              to: 'VALIDATE',
              text: translate('pipeline.relaySummary'),
              deliver: true,
            }, translate('pipeline.relaySent'))
            if (validateLive === false) {
              await invoke('relay-recruit', pipelineUri(), 'recruit', { stage: 'VALIDATE' }, translate('pipeline.recruited'))
            }
            await invoke('relay-advance', stageUriOf('VALIDATE'), 'advance', {}, translate('pipeline.advanced'))
          }
          const advanceDisabled = busy !== '' || pipelineTerminated || pipelinePaused || hasLiveMember === false
          const advanceStyle = advanceDisabled
            ? withDisabled({ ...buttonStyle, minHeight: 22, padding: '1px 8px', fontSize: 11 }, true)
            : advancable > 0
              ? { ...primaryButtonStyle, minHeight: 22, padding: '1px 10px', fontSize: 11 }
              : { ...buttonStyle, minHeight: 22, padding: '1px 8px', fontSize: 11 }
          const actions = []
          if (ASSIGNABLE_STAGES.includes(stage)) {
            actions.push(h('button', {
              key: 'advance', type: 'button', 'data-pm-stage-advance': stage,
              disabled: advanceDisabled,
              title: advanceDisabled
                ? pipelineTerminated ? translate('pipeline.terminated')
                  : pipelinePaused ? translate('pipeline.paused')
                    : hasLiveMember === false
                      ? translate(entries.length === 0 ? 'pipeline.blockerEmpty' : 'pipeline.blockerRetired')
                      : translate('pipeline.advanceBlocked')
                : pipeline.pendingAdvance !== null && pipeline.pendingAdvance !== undefined
                  && asText(asRecord(pipeline.pendingAdvance).stage) === stage
                  ? translate('pipeline.advanceRetry', { count: Number(asRecord(pipeline.pendingAdvance).attempts) || 1 })
                  : translate('pipeline.advanceHint', { count: advancable }),
              style: advanceStyle,
              onClick: () => stageAction(`advance-${stage}`, stage, 'advance', {}, translate('pipeline.advanced')),
            }, advancable > 0 ? translate('pipeline.advanceCount', { count: advancable }) : translate('pipeline.advance')))
            if (stage !== 'ORCHESTRATE' && allRetired) {
              // Retired is NOT a new task: continue the old EXECUTE chain with
              // its contract + unread messages in one spawn, and never advance.
              const resumeDisabled = busy !== '' || pipelineTerminated || pipelinePaused
              actions.push(h('button', {
                key: 'resume-execute', type: 'button', 'data-pm-stage-resume-execute': stage,
                'data-pm-stage-resume-undelivered': String(laneUndelivered),
                disabled: resumeDisabled,
                title: translate('pipeline.resumeExecuteHint'),
                style: withDisabled({ ...primaryButtonStyle, minHeight: 22, padding: '1px 9px', fontSize: 11 }, resumeDisabled),
                onClick: event => {
                  event?.stopPropagation?.()
                  stageAction('resume-execute', stage, 'recruit', { drainPipe: true }, translate('pipeline.resumeDone'))
                },
              }, laneUndelivered > 0
                ? translate('pipeline.resumeExecuteWith', { count: laneUndelivered })
                : translate('pipeline.resumeExecute')))
            }
          }
          if (stage === 'EXECUTE' && entries.length > 0 && validateLive === false) {
            // Keep the intent CTA after a single-round executor goes cold: the
            // completed deliverable should be handed to VALIDATE next, not
            // hidden behind a silent all-retired lane.

            actions.push(h('button', {
              key: 'relay', type: 'button', 'data-pm-stage-relay': 'VALIDATE',
              disabled: busy !== '' || pipelineTerminated || pipelinePaused,
              title: translate('pipeline.relayHint'),
              style: withDisabled({ ...buttonStyle, minHeight: 22, padding: '1px 8px', fontSize: 11, color: 'var(--dsw-alias-state-success-primary)', borderColor: 'var(--dsw-alias-state-success-primary)' }, busy !== '' || pipelineTerminated || pipelinePaused),
              onClick: relayToValidate,
            }, translate('pipeline.relayValidate')))
          }
          // Member management lives in the member section header, not the
          // action bar: one primary advance action, one secondary provide.
          const memberHeader = ASSIGNABLE_STAGES.includes(stage)
            ? h('div', {
              key: 'member-head', 'data-pm-member-head': stage,
              style: { display: 'flex', alignItems: 'center', gap: 5, padding: '2px 5px 2px 1px', minWidth: 0 },
            }, [
              h('span', { key: 'label', style: { ...captionStyle, fontWeight: 600, flex: 'none' } },
                `${translate('pipeline.members')} · ${entries.length}`),
              h('span', { key: 'buttons', 'data-pm-member-actions': stage, style: { marginLeft: 'auto', marginRight: 4, display: 'inline-flex', gap: 3, flex: 'none', position: 'relative', overflow: 'visible' } }, [
                h('button', {
                  key: 'member-menu', type: 'button', 'data-pm-stage-member-menu': stage,
                  'aria-haspopup': 'menu', 'aria-expanded': memberMenuStage === stage,
                  disabled: pipelineTerminated,
                  title: translate('pipeline.memberMenuHint'),
                  style: withDisabled({ ...buttonStyle, minHeight: 18, width: 20, padding: 0, fontSize: 11, justifyContent: 'center' }, pipelineTerminated),
                  onClick: event => {
                    event?.stopPropagation?.()
                    setMemberMenuStage(current => current === stage ? null : stage)
                  },
                }, '+'),
                h('button', {
                  key: 'more', type: 'button', 'data-pm-stage-provide': stage,
                  title: translate('pipeline.provide'),
                  style: { ...buttonStyle, minHeight: 18, width: 20, minWidth: 20, padding: 0, fontSize: 11, lineHeight: '18px', justifyContent: 'center', overflow: 'visible' },
                  onClick: event => { event?.stopPropagation?.(); setProvide({ from: stage, to: 'HUMAN', text: '' }) },
                }, '···'),
                memberMenuStage === stage
                  ? h('div', {
                    key: 'member-menu-pop', 'data-pm-member-menu': stage,
                    role: 'menu',
                    style: {
                      position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 62, minWidth: 148,
                      display: 'flex', flexDirection: 'column', gap: 2, padding: 4,
                      background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
                      border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
                      boxShadow: '0 12px 30px rgba(0, 0, 0, 0.3)',
                    },
                  }, [
                    h('button', {
                      key: 'assign', type: 'button', role: 'menuitem', 'data-pm-stage-assign': stage,
                      disabled: pipelineTerminated,
                      style: withDisabled({ ...buttonStyle, justifyContent: 'flex-start', minHeight: 24, padding: '0 7px', fontSize: 11, width: '100%' }, pipelineTerminated),
                      onClick: () => { setMemberMenuStage(null); setAssignStage(current => current === stage ? null : stage) },
                    }, translate('pipeline.assign')),
                    (stage === 'EXECUTE' || stage === 'VALIDATE') && hasLiveMember === false
                      ? h('button', {
                        key: 'recruit', type: 'button', role: 'menuitem', 'data-pm-stage-recruit': stage,
                        disabled: busy !== '' || pipelineTerminated || pipelinePaused,
                        style: withDisabled({ ...buttonStyle, justifyContent: 'flex-start', minHeight: 24, padding: '0 7px', fontSize: 11, width: '100%' }, busy !== '' || pipelineTerminated || pipelinePaused),
                        onClick: () => { setMemberMenuStage(null); stageAction(`recruit-${stage}`, stage, 'recruit', {}, translate('pipeline.recruited')) },
                      }, translate('pipeline.recruit'))
                      : null,
                  ].filter(Boolean))
                  : null,
              ].filter(Boolean)),
            ])
            : null
          return h('div', {
            key: stage,
            'data-pm-stage': stage,
            'data-pm-stage-state': state,
            'data-pm-stage-count': String(count),
            'data-pm-lane-surface': stage,
            'data-pm-lane-alert': laneAlert ? '1' : undefined,
            'data-pm-lane-accent': STAGE_COLORS[stage],
            className: `pmv2-lane${laneAlert ? ' pmv2-lane-alert' : ''}${stage === 'HUMAN' && asText(asRecord(pipeline.validation ?? stageObject.verdict).verdict) === 'pass' ? ' pmv2-human-pass' : ''}`,
            style: {
              display: 'flex', flexDirection: 'column', gap: 7, minWidth: 0, position: 'relative',
              // A full-height lane surface: the five columns read as tracks
              // instead of floating text over the page background.
              minHeight: 0, height: '100%', padding: 6,
              background: 'var(--bg-l1, var(--dsw-alias-bg-layer-1, #0F1012))',
              border: laneAlert
                ? '1px solid var(--dsw-alias-state-warn-primary)'
                : '1px solid var(--border-hairline, var(--dsw-alias-border-l1))',
              borderRadius: 12,
              boxShadow: 'var(--specular-top, inset 0 1px 0 0 rgba(255,255,255,0.06))',
              '--pmv2-lane-color': laneAlert ? 'var(--dsw-alias-state-warn-primary)' : STAGE_COLORS[stage],
              '--pmv2-lane-glow': STAGE_GLOWS[stage],
            },
          }, [
            h('div', { key: 'head', style: { display: 'flex', flexDirection: 'column', gap: 3, padding: '4px 2px', borderBottom: `2px solid ${STAGE_COLORS[stage]}` } }, [
              h('div', { key: 'row-top', className: 'pmv2-lane-head-row' }, [
              h('span', {
                key: 'name', title: stageHint(stage, state, meta),
                'data-pm-stage-hint': stageHint(stage, state, meta),
                style: { fontSize: 12, fontWeight: 700, letterSpacing: '0.04em', flex: 'none' },
              }, stageLabel(stage)),
              stage === 'TOOLS'
                ? h('span', {
                  key: 'shared', 'data-pm-lane-flow': 'shared',
                  title: translate('pipeline.toolsSharedHint'),
                  style: { ...captionStyle, flex: 'none', opacity: 0.7 },
                }, translate('pipeline.toolsShared'))
                : h('span', {
                  key: 'flow', 'data-pm-lane-flow': 'forward',
                  'aria-hidden': 'true',
                  style: { ...captionStyle, flex: 'none', opacity: 0.45 },
                }, '›'),
              h('span', {
                key: 'count', 'data-pm-stage-state-chip': state, className: 'pmv2-count',
                title: entries.length === 0 ? undefined : entries.map(entry => entry.title).join(' · '),
                style: { ...captionStyle, flex: 'none', color: stageStateColor(state) },
              }, state === 'idle' ? String(count) : `${count} · ${stageStateText(state)}`),
              h('span', {
                key: 'right',
                style: { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' },
              }, [
                stage === 'HUMAN'
                  ? h('button', {
                    key: 'provide', type: 'button', 'data-pm-stage-provide': stage,
                    title: translate('pipeline.provide'),
                    style: { ...buttonStyle, minHeight: 18, width: 20, padding: 0, fontSize: 11, flex: 'none', justifyContent: 'center' },
                    onClick: () => setProvide({ from: 'HUMAN', to: 'ORCHESTRATE', text: '' }),
                  }, '···')
                  : null,
                laneUndelivered === 0 ? null : h('button', {
                  key: 'undelivered', type: 'button', 'data-pm-stage-undelivered': String(laneUndelivered),
                  title: translate('pipeline.laneUndelivered', { count: laneUndelivered }),
                  style: {
                    ...buttonStyle, minHeight: 18, padding: '0 5px', fontSize: 10, flex: 'none',
                    color: 'var(--dsw-alias-state-warn-primary)',
                    borderColor: 'var(--dsw-alias-state-warn-primary)',
                  },
                  onClick: () => pipeAction(`lane-deliver-${stage}`, 'deliver', {}, translate('pipeline.provided')),
                }, translate('pipeline.laneUndelivered', { count: laneUndelivered })),
              ].filter(Boolean)),
              ]),
              h('div', { key: 'row-meta', className: 'pmv2-lane-head-meta' }, [
                memberBreakdown === '' ? null : h('span', {
                  key: 'members', 'data-pm-stage-members': memberBreakdown, className: 'pmv2-tabular', style: captionStyle,
                }, memberBreakdown),
                null,
              ].filter(Boolean)),
            ]),
            actions.length === 0 ? null : h('div', { key: 'actions', style: { display: 'flex', gap: 4, flexWrap: 'wrap' } }, actions),
            ASSIGNABLE_STAGES.includes(stage) && stage !== 'ORCHESTRATE' && allRetired
              ? h('div', {
                key: 'lane-blocker', 'data-pm-lane-blocker': 'retired',
                role: 'status',
                style: {
                  ...captionStyle, padding: '2px 6px', borderRadius: 'var(--dsw-radius-sm)',
                  border: '1px dashed var(--dsw-alias-border-l1)',
                  opacity: 0.72, whiteSpace: 'normal', lineHeight: 1.35,
                },
              }, translate('pipeline.blockerRetired'))
              : null,
            stage === 'EXECUTE' ? noteFor('relay-send') : null,
            stage === 'EXECUTE' ? noteFor('relay-recruit') : null,
            stage === 'EXECUTE' ? noteFor('relay-advance') : null,
            (stage === 'EXECUTE' || stage === 'VALIDATE') ? noteFor(`recruit-${stage}`) : null,
            (() => {
              const contract = asRecord(stageObject.contract ?? asRecord(pipeline.contracts)[stage])
              const parts = [
                asText(contract.output) === undefined ? undefined : `${translate('pipeline.contractOutput')}: ${asText(contract.output)}`,
                asText(contract.acceptance) === undefined ? undefined : `${translate('pipeline.contractAcceptance')}: ${asText(contract.acceptance)}`,
              ].filter(Boolean)
              const editContract = () => {
                setContractForm(contractDraftFor(stage, stageObjectOf(stage)?.contract ?? asRecord(pipeline.contracts)[stage]))
                setInspector({ kind: 'config', stage })
              }
              const readOnly = pipelineTerminated
              // The contract is the stage's operating spec: keep it visible.
              // Empty contracts become a dashed slot that opens the editor.
              if (parts.length === 0) {
                if (!ASSIGNABLE_STAGES.includes(stage)) return null
                return h('div', {
                  key: 'contract-empty', 'data-pm-stage-contract-empty': stage,
                  role: readOnly ? undefined : 'button', tabIndex: readOnly ? undefined : 0,
                  title: readOnly ? translate('pipeline.readOnly') : translate('pipeline.contract'),
                  style: {
                    ...captionStyle, padding: '3px 6px', borderRadius: 'var(--dsw-radius-sm)',
                    border: '1px dashed var(--dsw-alias-border-l1)', minWidth: 0,
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    cursor: readOnly ? 'default' : 'pointer', opacity: readOnly ? 0.7 : 0.85,
                  },
                  onClick: readOnly ? undefined : editContract,
                  onKeyDown: readOnly ? undefined : event => {
                    if (event?.key !== 'Enter' && event?.key !== ' ') return
                    if (typeof event.preventDefault === 'function') event.preventDefault()
                    editContract()
                  },
                }, translate('pipeline.contractEmpty'))
              }
              return h('div', {
                key: 'contract-summary', 'data-pm-stage-contract-summary': stage,
                'data-pm-stage-contract-chip': stage,
                role: readOnly ? undefined : 'button', tabIndex: readOnly ? undefined : 0,
                title: readOnly ? translate('pipeline.readOnly') : parts.join(' · '),
                style: {
                  ...captionStyle, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  cursor: readOnly ? 'default' : 'pointer',
                  opacity: readOnly ? 0.7 : 1,
                },
                onClick: readOnly ? undefined : editContract,
                onKeyDown: readOnly ? undefined : event => {
                  if (event?.key !== 'Enter' && event?.key !== ' ') return
                  if (typeof event.preventDefault === 'function') event.preventDefault()
                  editContract()
                },
              }, parts.join(' · '))
            })(),
            memberHeader,
            renderAssignPicker(stage),
            ...(derived
              ? [stage === 'TOOLS' ? renderToolsStage(meta) : renderHumanStage(meta)]
              : (entries.length === 0
                ? [(() => {
                  // A dispatched goal stays inspectable before anything runs:
                  // the placeholder carries the goal text and opens the config
                  // drawer (goal editing) instead of showing an anonymous slot.
                  const goalText = asText(pipeline.goal) ?? ''
                  // Only a goal that was actually dispatched becomes the slot:
                  // an unlaunched pipeline keeps the generic guidance (its launch
                  // bar already carries the goal).
                  const launchedAt = Number(pipeline.goalDispatchedAt)
                  const dispatched = Number.isFinite(launchedAt) && launchedAt > 0
                  const goalShown = dispatched === false || goalText.trim() === '' ? '' : goalText.trim().replace(/\s+/g, ' ')
                  const goalExcerpt = goalShown.length > 90 ? `${goalShown.slice(0, 90)}…` : goalShown
                  return h('div', {
                    key: 'empty', 'data-pm-stage-empty': stage,
                    'data-pm-stage-goal-visible': goalExcerpt === '' ? '0' : '1',
                    style: {
                      display: 'flex', flexDirection: 'column', gap: 5, padding: 8,
                      border: '1px dashed var(--dsw-alias-border-l1)',
                      borderRadius: 'var(--dsw-radius-sm)',
                      ...captionStyle,
                    },
                  }, [
                    h('span', { key: 'text' }, translate(`pipeline.empty.${stage.toLowerCase()}`)),
                    goalExcerpt === ''
                      ? h('span', { key: 'hint', style: { opacity: 0.75 } }, translate('pipeline.emptyHint'))
                      : h('div', { key: 'goal', 'data-pm-stage-goal': stage, style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 } }, [
                        h('span', { key: 'label', style: { opacity: 0.7, flex: 'none' } }, translate('pipeline.configSummaryGoal')),
                        h('span', {
                          key: 'text', title: goalShown,
                          style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-primary)' },
                        }, goalExcerpt),
                        h('button', {
                          key: 'open', type: 'button', 'data-pm-stage-goal-open': stage,
                          title: translate('pipeline.configHint'),
                          style: { ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10, flex: 'none' },
                          onClick: event => { event?.stopPropagation?.(); setInspector({ kind: 'config' }); setNavOpen(false) },
                        }, translate('pipeline.config')),
                      ]),
                  ])
                })()]
                : entries.map((entry, index) => entry.agent === undefined
                  ? h('div', {
                    key: entry.sessionId, 'data-pm-stage-card': stage, 'data-pm-session': entry.sessionId,
                    className: 'pmv2-card',
                    style: { ...captionStyle, padding: '6px 8px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)', display: 'flex', alignItems: 'center', gap: 6 },
                  }, [
                    h('span', { key: 'title', className: 'pmv2-card-title', title: asText(entry.title) ?? '', style: { flex: 1, minWidth: 0, fontSize: 12 } }, asText(entry.title) ?? ''),
                    h('span', {
                      key: 'state', 'data-pm-card-state': asText(entry.state) ?? 'idle',
                      style: { ...captionStyle, ...TABULAR, flex: 'none', opacity: 0.75 },
                    }, asText(entry.state) ?? 'idle'),
                  ])
                  : renderCard(entry.agent, index, stage)))),
            stage === 'VALIDATE' ? noteFor('gate-pass') : null,
            stage === 'VALIDATE' ? noteFor('gate-sendback') : null,
            stage === 'VALIDATE'
              ? (() => {
                const validation = asRecord(stageObject.verdict ?? pipeline.validation)
                const verdict = asText(validation.verdict)
                const round = Number(validation.round) || 0
                const verdictLabel = verdict === undefined ? translate('pipeline.gateNeedMember')
                  : verdict === 'pass' ? translate('pipeline.verdictPass') : translate('pipeline.verdictSendBack')
                return h('div', {
                  key: 'gate', 'data-pm-stage-gate': '1', 'data-pm-stage-verdict': verdict ?? 'none',
                  style: {
                    position: 'relative', display: 'flex', flexDirection: 'column', gap: 5, padding: '5px 7px',
                    border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)',
                    background: 'var(--dsw-alias-bg-layer-2, transparent)',
                  },
                }, [
                  h('span', {
                    key: 'gate-port', 'data-port-key': 'gate', 'data-port-edge': 'right', 'aria-hidden': 'true',
                    style: { position: 'absolute', right: -1, top: '50%', width: 2, height: 2, borderRadius: 999, background: 'var(--dsw-alias-border-l1)' },
                  }),
                  h('div', { key: 'head', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
                  h('div', { key: 'row-chips', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
                    h('span', { key: 'label', style: { ...captionStyle, fontWeight: 600, flex: 'none' } }, translate('pipeline.gateLabel')),
                    h('span', { key: 'round', 'data-pm-stage-gate-round': String(round), style: { ...captionStyle, flex: 'none' } },
                      translate('pipeline.verdictRound', { count: round })),
                    (() => {
                      const preset = asText(asRecord(asRecord(pipeline.stagePolicies).VALIDATE).preset)
                      return h('button', {
                        key: 'policy', type: 'button',
                        'data-pm-stage-policy': preset ?? 'none',
                        'data-pm-stage-policy-edit': '1',
                        title: translate('pipeline.policyHint'),
                        style: {
                          ...buttonStyle, minHeight: 18, padding: '0 6px', fontSize: 10, flex: '0 1 auto',
                          maxWidth: '100%', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          color: 'var(--dsw-alias-state-business-primary)',
                          borderColor: 'var(--dsw-alias-state-business-primary)',
                        },
                        onClick: () => {
                          setPolicyDraft(preset ?? '')
                          setPolicyEditing(current => !current)
                        },
                      }, (preset === undefined ? translate('pipeline.policyNone') : translate('pipeline.policyPreset', { preset })) + ' ✎')
                    })(),
                    policyEditing
                      ? h('span', { key: 'policy-editor', style: { display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none' } }, [
                        h('input', {
                          key: 'policy-input', type: 'text', value: policyDraft,
                          'data-pm-stage-policy-input': '1',
                          placeholder: translate('pipeline.policyPlaceholder'),
                          onChange: event => setPolicyDraft(event.target.value),
                          onKeyDown: event => {
                            if (event.key !== 'Enter') return
                            event.preventDefault()
                            const preset = policyDraft.trim()
                            if (preset.length === 0) return
                            setPolicyEditing(false)
                            pipelineAction('policy-VALIDATE', 'set_policy', { stage: 'VALIDATE', preset }, translate('pipeline.policySaved'))
                          },
                          style: {
                            width: 96, minHeight: 18, padding: '0 5px', fontSize: 10,
                            border: '1px solid var(--dsw-alias-border-l1)',
                            borderRadius: 'var(--dsw-radius-sm)',
                            background: 'var(--dsw-alias-bg-layer-1, transparent)',
                            color: 'inherit',
                          },
                        }),
                        h('button', {
                          key: 'policy-save', type: 'button', 'data-pm-stage-policy-save': '1',
                          disabled: policyDraft.trim().length === 0,
                          style: withDisabled({ ...buttonStyle, minHeight: 18, padding: '0 5px', fontSize: 10 }, policyDraft.trim().length === 0),
                          onClick: () => {
                            setPolicyEditing(false)
                            pipelineAction('policy-VALIDATE', 'set_policy', { stage: 'VALIDATE', preset: policyDraft.trim() }, translate('pipeline.policySaved'))
                          },
                        }, translate('pipeline.policySave')),
                        h('button', {
                          key: 'policy-clear', type: 'button', 'data-pm-stage-policy-clear': '1',
                          style: { ...buttonStyle, minHeight: 18, padding: '0 5px', fontSize: 10 },
                          onClick: () => {
                            setPolicyEditing(false)
                            pipelineAction('policy-VALIDATE', 'set_policy', { stage: 'VALIDATE', clear: true }, translate('pipeline.policyCleared'))
                          },
                        }, translate('pipeline.policyClear')),
                      ].filter(Boolean))
                      : null,
                    noteFor('policy-VALIDATE'),
                  ]),
                  h('div', { key: 'row-verdict', style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } }, [
                    h('span', {
                      key: 'last', 'data-pm-stage-gate-last': verdict ?? 'none',
                      title: asText(validation.note) ?? '',
                      style: {
                        ...captionStyle, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        color: verdict === undefined ? 'var(--dsw-alias-label-secondary)'
                          : verdict === 'pass' ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-warn-primary)',
                      },
                    }, `${translate('pipeline.lastVerdictLabel')}: ${verdictLabel}`),
                    h('label', {
                      key: 'auto', title: translate('pipeline.gateAuto'),
                      style: { ...captionStyle, display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none', cursor: 'pointer' },
                    }, [
                      h('span', {
                        key: 'track', 'aria-hidden': 'true',
                        style: {
                          position: 'relative', display: 'inline-block', width: 22, height: 12, borderRadius: 999, flex: 'none',
                          background: gateAutoAdvance ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-border-l1)',
                          transition: 'background 120ms ease',
                        },
                      }, [h('span', {
                        key: 'knob',
                        style: {
                          position: 'absolute', top: 2, left: gateAutoAdvance ? 12 : 2, width: 8, height: 8, borderRadius: 999,
                          background: 'var(--dsw-alias-bg-base, white)', transition: 'left 120ms ease',
                        },
                      })]),
                      h('input', {
                        key: 'cb', type: 'checkbox', 'data-pm-stage-gate-auto': '1',
                        checked: gateAutoAdvance,
                        onChange: event => setGateAutoAdvance(event.target.checked),
                        style: { position: 'absolute', opacity: 0, width: 1, height: 1, margin: 0, pointerEvents: 'none' },
                      }),
                      translate('pipeline.gateAuto'),
                    ]),
                  ]),
                  ]),
                  entries.length === 0
                    ? null
                    : h('div', { key: 'buttons', style: { display: 'flex', gap: 5, marginTop: 2 } }, [
                      h('button', {
                        key: 'pass', type: 'button', 'data-pm-stage-pass': '1',
                        disabled: busy !== '' || pipelineTerminated,
                        title: pipelineTerminated ? translate('pipeline.terminated') : translate('pipeline.gatePass'),
                        style: withDisabled({
                          ...buttonStyle, minHeight: 22, padding: '1px 9px', fontSize: 11, flex: 1, justifyContent: 'center',
                          color: 'var(--dsw-alias-state-success-primary)',
                          borderColor: 'var(--dsw-alias-state-success-primary)',
                        }, busy !== '' || pipelineTerminated),
                        onClick: async () => {
                          await stageAction('gate-pass', 'VALIDATE', 'verdict', { verdict: 'pass' }, translate('pipeline.verdictPass'))
                        },
                      }, translate('pipeline.gatePass')),
                      h('button', {
                        key: 'sendback', type: 'button', 'data-pm-stage-sendback': '1',
                        disabled: busy !== '' || pipelineTerminated,
                        title: pipelineTerminated ? translate('pipeline.terminated') : translate('pipeline.gateSendBack'),
                        style: withDisabled({
                          ...buttonStyle, minHeight: 22, padding: '1px 9px', fontSize: 11, flex: 1, justifyContent: 'center',
                          color: 'var(--dsw-alias-state-warn-primary)',
                          borderColor: 'var(--dsw-alias-state-warn-primary)',
                        }, busy !== '' || pipelineTerminated),
                        onClick: async () => {
                          // One call records the verdict and (optionally) nudges or
                          // recruits EXECUTE; the host keeps the gate result even
                          // when the nudge is budget-blocked.
                          await stageAction('gate-sendback', 'VALIDATE', 'verdict', {
                            verdict: 'send_back',
                            advance: gateAutoAdvance,
                            recruit: gateAutoAdvance,
                          }, translate('pipeline.verdictSendBack'))
                        },
                      }, translate('pipeline.gateSendBack')),
                      verdict === 'send_back'
                        ? h('button', {
                          key: 'sendback-resume', type: 'button',
                          'data-pm-stage-sendback-resume': String(round),
                          disabled: busy !== '' || pipelineTerminated,
                          title: translate('pipeline.sendbackResumeHint'),
                          style: withDisabled({
                            ...buttonStyle, minHeight: 22, padding: '1px 8px', fontSize: 10, flex: '1 1 100%', justifyContent: 'center',
                            color: 'var(--dsw-alias-state-warn-primary)', borderColor: 'var(--dsw-alias-state-warn-primary)',
                          }, busy !== '' || pipelineTerminated),
                          onClick: () => stageAction('sendback-resume', 'EXECUTE', 'recruit', {
                            drainPipe: true,
                            instruction: asText(validation.note) ?? 'address the validation defects',
                          }, translate('pipeline.resumeDone')),
                        }, translate('pipeline.resumeFromVerdict', { round: round + 1 }))
                        : null,
                    ]),
                ])
              })()
              : null,
          ])
        }

        const neuralDescriptors = () => {
          const laneOfSession = sessionId => {
            const stage = stageOfSession(sessionId)
            if (stage !== undefined) return stage
            return sessionId === pipelineRoot ? 'ORCHESTRATE' : 'EXECUTE'
          }
          // A cable must leave the card edge that faces its target; otherwise a
          // VALIDATE→TOOLS call would start on the right side and cut back
          // across the whole VALIDATE column (the reported green line through
          // the gate and auto-advance switch).
          const cardPortFacing = (sessionId, targetLane) => {
            const fromIndex = STAGES.indexOf(laneOfSession(sessionId))
            const toIndex = STAGES.indexOf(targetLane)
            if (fromIndex < 0 || toIndex < 0) return `card-right:${sessionId}`
            return toIndex >= fromIndex ? `card-right:${sessionId}` : `card-left:${sessionId}`
          }
          const cardPortFacingTools = sessionId => cardPortFacing(sessionId, 'TOOLS')
          const toolPortSide = sessionId => {
            const fromIndex = STAGES.indexOf(laneOfSession(sessionId))
            const toolsIndex = STAGES.indexOf('TOOLS')
            return fromIndex >= 0 && fromIndex > toolsIndex ? 'right' : 'left'
          }
          const toolPortKey = (sessionId, toolName) => `tool-${toolPortSide(sessionId)}:${sessionId}:${toolName}`
          const list = []
          const seen = new Set()
          const push = descriptor => {
            if (descriptor === null || descriptor === undefined) return
            if (seen.has(descriptor.key)) return
            seen.add(descriptor.key)
            list.push(descriptor)
          }
          const toolsMeta = asRecord(asRecord(pipeline.stages).TOOLS)
          const runningSessions = new Set()
          for (const agent of visibleAgents) {
            const id = asText(asRecord(agent).id)
            if (id !== undefined && asText(asRecord(asRecord(agent).status).lane) === 'RUN') runningSessions.add(id)
          }
          const activeCalls = asArray(toolsMeta.active).filter(call => {
            const sessionId = asText(asRecord(call).sessionId)
            if (sessionId === undefined) return false
            // Double gate: even a stale host payload can never paint an idle
            // session's history as a live cable.
            return runningSessions.has(sessionId)
          })
          for (const call of activeCalls) {
            const record = asRecord(call)
            const sessionId = asText(record.sessionId)
            const toolName = asText(record.toolName)
            if (sessionId === undefined || toolName === undefined) continue
            push({
              key: `live-tool:${sessionId}:${toolName}`, kind: 'tool', tone: 'exec-tool',
              from: cardPortFacingTools(sessionId), to: toolPortKey(sessionId, toolName), live: true,
              fromLane: laneOfSession(sessionId), toLane: 'TOOLS',
            })
          }
          // Transient events synthesized by the 2s snapshot diff.
          for (const event of motionEvents) {
            const record = asRecord(event)
            const kind = asText(record.kind)
            if (kind === 'dispatch') {
              const target = asText(record.target) ?? ''
              push({ key: `dispatch:${record.id}`, kind: 'dispatch', tone: 'orch-exec', from: `card-right:${pipelineRoot}`, to: `card-left:${target}`, fromLane: 'ORCHESTRATE', toLane: laneOfSession(target) })
            } else if (kind === 'tool') {
              const sessionId = asText(record.sessionId) ?? ''
              const toolName = asText(record.toolName) ?? ''
              push({ key: `pulse:${record.id}`, kind: 'tool', tone: 'exec-tool', from: cardPortFacingTools(sessionId), to: toolPortKey(sessionId, toolName), fromLane: laneOfSession(sessionId), toLane: 'TOOLS' })
            } else if (kind === 'pipe') {
              const seq = asText(record.seq) ?? ''
              const toStage = asText(record.to) ?? ''
              const targetSession = stageSessions(toStage).find(entry => entry.live !== false)?.sessionId
              const to = targetSession === undefined
                ? toStage === 'HUMAN' ? 'human' : 'gate'
                : `card-left:${targetSession}`
              const fromStage = asText(record.from) ?? ''
              const sourceSession = stageSessions(fromStage).find(entry => entry.live !== false)?.sessionId
              // Pipe messages are a vertical text list: never draw a cable from
              // inside a row. The corridor renderer below emits a horizontal
              // bus beam for hover/delivery instead.
            } else if (kind === 'tool-return') {
              const sessionId = asText(record.sessionId) ?? ''
              const toolName = asText(record.toolName) ?? ''
              push({ key: `return:${sessionId}:${toolName}:${record.id}`, kind: 'tool', tone: 'exec-tool', from: toolPortKey(sessionId, toolName), to: cardPortFacingTools(sessionId), fromLane: 'TOOLS', toLane: laneOfSession(sessionId) })
            } else if (kind === 'verdict') {
              const pass = asText(record.verdict) === 'pass'
              const targetSession = pass ? undefined : stageSessions('EXECUTE').find(entry => entry.live !== false)?.sessionId
              push({
                key: `verdict:${record.id}`, kind: 'verdict',
                tone: pass ? 'validate-human' : 'verdict-back',
                from: 'gate', to: pass ? 'human' : targetSession === undefined ? 'gate' : `card-right:${targetSession}`,
                fromLane: 'VALIDATE', toLane: pass ? 'HUMAN' : laneOfSession(targetSession ?? ''),
              })
            }
          }
          // Hover X-Ray: lineage + every live tool + pipe row of the hovered session.
          if (xraySession !== null) {
            // X-Ray is a local spotlight with at most two related edges. If the
            // hovered member already has live tool cables (case 1), do not add
            // a lineage edge on top of them: hover must never create a 3rd line.
            const calls = activeCalls
              .map(asRecord)
              .filter(record => asText(record.sessionId) === xraySession)
            if (calls.length === 0) {
              push({ key: `xray-lineage:${xraySession}`, kind: 'lineage', tone: 'orch-exec', from: `card-right:${pipelineRoot}`, to: `card-left:${xraySession}`, fromLane: 'ORCHESTRATE', toLane: laneOfSession(xraySession) })
            }
          }
          return list
        }

        /** Snapshot diff engine: turns 2s polls into discrete motion events. */
        ReactRef.useEffect(() => {
          const value = asRecord(lanes.value)
          if (value === undefined || lanes.value === null) return
          const toolsMeta = asRecord(asRecord(pipeline.stages).TOOLS)
          const toolKeys = asArray(toolsMeta.active)
            .map(call => `${asText(asRecord(call).sessionId)}:${asText(asRecord(call).toolName)}`)
            .filter(key => key !== 'undefined:undefined')
          const snapshot = {
            turns: Number(asRecord(pipeline.budget).turnsUsed) || 0,
            agents: asArray(asRecord(value).agents).map(agent => asText(asRecord(agent).id) ?? '').sort().join(','),
            tools: toolKeys.sort().join(','),
            pipes: asArray(pipeStatus?.messages)
              .map(message => `${String(asRecord(message).seq ?? '')}:${asRecord(message).delivered === true ? '1' : '0'}`)
              .join(','),
            verdictRound: Number(asRecord(asRecord(pipeline.validation).round)) || 0,
            verdict: asText(asRecord(pipeline.validation).verdict) ?? '',
          }
          const previous = prevSnapshotRef.current
          prevSnapshotRef.current = snapshot
          if (previous === null) return
          const events = []
          const now = Date.now()
          if (snapshot.turns > previous.turns) events.push({ id: `t-${now}`, kind: 'dispatch', at: now })
          const previousAgents = new Set(previous.agents.split(',').filter(Boolean))
          for (const id of snapshot.agents.split(',').filter(Boolean)) {
            if (previousAgents.has(id)) continue
            events.push({ id: `a-${id}-${now}`, kind: 'dispatch', target: id, at: now })
          }
          const previousTools = new Set(previous.tools.split(',').filter(Boolean))
          for (const key of snapshot.tools.split(',').filter(Boolean)) {
            if (previousTools.has(key)) continue
            const [sessionId, toolName] = key.split(':')
            events.push({ id: `tool-${key}-${now}`, kind: 'tool', sessionId, toolName, at: now })
          }
          const previousPipes = new Map(previous.pipes.split(',').filter(Boolean)
            .map(pair => {
              const [seq, delivered] = pair.split(':')
              return [seq, delivered === '1']
            }))
          for (const message of asArray(pipeStatus?.messages)) {
            const record = asRecord(message)
            const seq = String(record.seq ?? '')
            if (seq === '') continue
            const delivered = record.delivered === true
            const before = previousPipes.get(seq)
            if (before === undefined) {
              events.push({ id: `pipe-${seq}-${now}`, kind: 'pipe', seq, to: asText(record.to) ?? '', at: now })
              continue
            }
            if (before === false && delivered === true) {
              events.push({ id: `deliver-${seq}-${now}`, kind: 'pipe-deliver', seq, to: asText(record.to) ?? '', at: now })
            }
          }
          const previousToolsList = previous.tools.split(',').filter(Boolean)
          for (const key of previousToolsList) {
            if (snapshot.tools.split(',').includes(key)) continue
            const [sessionId, toolName] = key.split(':')
            events.push({ id: `return-${key}-${now}`, kind: 'tool-return', sessionId, toolName, at: now })
          }
          if (snapshot.verdictRound !== previous.verdictRound || snapshot.verdict !== previous.verdict) {
            events.push({ id: `verdict-${snapshot.verdictRound}-${now}`, kind: 'verdict', verdict: snapshot.verdict, at: now })
          }
          if (events.length === 0) return
          setMotionEvents(current => [...current.filter(event => now - Number(asRecord(event).at) < 2500), ...events].slice(-24))
          try { clearTimeout(motionTimerRef.current) } catch { /* ignore */ }
          motionTimerRef.current = setTimeout(() => {
            setMotionEvents(current => current.filter(event => Date.now() - Number(asRecord(event).at) < 2500))
          }, 2600)
          motionTimerRef.current?.unref?.()
        }, [lanes.value])

        /** Recompute anchor coordinates after every snapshot and on resize/scroll. */
        ReactRef.useEffect(() => {
          const compute = () => {
            const root = panelRootRef.current
            if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') return
            const base = root.getBoundingClientRect()
            const coords = {}
            // Ports only: every cable terminates on a dedicated edge element,
            // so it can never start in the middle of a label or a button.
            for (const node of root.querySelectorAll('[data-port-key]')) {
              const key = node.getAttribute('data-port-key')
              if (key === null) continue
              const rect = node.getBoundingClientRect()
              coords[key] = { x: rect.left - base.left + rect.width / 2, y: rect.top - base.top + rect.height / 2 }
            }
            const channel = root.querySelector('[data-pm-bus-channel]')
            if (channel !== null) {
              const rect = channel.getBoundingClientRect()
              coords.bus = {
                x: rect.left - base.left + rect.width / 2,
                y: rect.top - base.top + rect.height / 2,
                top: rect.top - base.top,
                bottom: rect.bottom - base.top,
                left: rect.left - base.left,
                right: rect.right - base.left,
                height: rect.height,
              }
            }
            for (const node of root.querySelectorAll('[data-pm-lane-surface]')) {
              const stage = node.getAttribute('data-pm-lane-surface')
              if (stage === null) continue
              const rect = node.getBoundingClientRect()
              coords[`lane:${stage}`] = {
                left: rect.left - base.left,
                right: rect.right - base.left,
                top: rect.top - base.top,
                bottom: rect.bottom - base.top,
              }
            }
            setNeuralGeometry(coords)
          }
          compute()
          if (typeof window === 'undefined') return undefined
          window.addEventListener('resize', compute)
          window.addEventListener('scroll', compute, true)
          const observer = typeof ResizeObserver === 'function'
            ? new ResizeObserver(() => compute())
            : null
          try {
            if (observer !== null && panelRootRef.current !== null) observer.observe(panelRootRef.current)
            for (const node of panelRootRef.current?.querySelectorAll?.('[data-pm-lane-surface]') ?? []) {
              observer?.observe(node)
            }
          } catch { /* ResizeObserver is best effort */ }
          return () => {
            window.removeEventListener('resize', compute)
            window.removeEventListener('scroll', compute, true)
            try { observer?.disconnect() } catch { /* ignore */ }
          }
        }, [lanes.value, xraySession, motionEvents])

        const enterXray = sessionId => {
          try { clearTimeout(xrayTimerRef.current) } catch { /* ignore */ }
          if (sessionId !== '') setXraySession(sessionId)
        }
        const leaveXray = () => {
          try { clearTimeout(xrayTimerRef.current) } catch { /* ignore */ }
          xrayTimerRef.current = setTimeout(() => setXraySession(null), 140)
          xrayTimerRef.current?.unref?.()
        }

        const neuralPath = descriptor => {
          const from = neuralGeometry[descriptor.from]
          const to = neuralGeometry[descriptor.to]
          if (from === undefined || to === undefined) return ''
          const laneRect = stage => neuralGeometry[`lane:${stage}`]
          const busChannel = neuralGeometry.bus
          const fromLane = laneRect(descriptor.fromLane)
          const toLane = laneRect(descriptor.toLane)
          const indexOf = stage => STAGES.indexOf(stage)
          const fromIndex = indexOf(descriptor.fromLane ?? '')
          const toIndex = indexOf(descriptor.toLane ?? '')
          const direct = () => {
            const dx = Math.max(24, Math.abs(to.x - from.x) * 0.4)
            return `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} C ${(from.x + dx).toFixed(1)} ${from.y.toFixed(1)}, ${(to.x - dx).toFixed(1)} ${to.y.toFixed(1)}, ${to.x.toFixed(1)} ${to.y.toFixed(1)}`
          }
          if (descriptor.from === 'bus') {
            const leftLane = laneRect(descriptor.fromLane)
            const rightLane = laneRect(descriptor.toLane)
            if (leftLane === undefined || rightLane === undefined) return ''
            const corridor = busChannel === undefined
              ? { y: Math.min(leftLane.top, rightLane.top) - 14, top: Math.min(leftLane.top, rightLane.top) - 28, bottom: Math.min(leftLane.top, rightLane.top) }
              : busChannel
            const top = Number(corridor.top)
            const bottom = Number(corridor.bottom)
            const center = Number.isFinite(Number(corridor.y)) ? Number(corridor.y) : (top + bottom) / 2
            const y = Math.min(bottom - 4, Math.max(top + 4, center + (Number(descriptor.busTrack) || 0) * 5))
            // Pipe/delivery beams are stage-level: enter from the source lane's
            // top midpoint and leave at the target lane's top midpoint.
            const x1 = (Number(leftLane.left) + Number(leftLane.right)) / 2
            const x2 = (Number(rightLane.left) + Number(rightLane.right)) / 2
            return roundedPolyline([
              { x: x1, y: Number(leftLane.top) },
              { x: x1, y },
              { x: x2, y },
              { x: x2, y: Number(rightLane.top) },
            ])
          }
          if (fromLane === undefined || toLane === undefined) return direct()
          const rightward = toLane.left > fromLane.left
          const gutterOf = (lane, side) => side === 'right' ? lane.right + 5 : lane.left - 5
          const fromGutter = rightward ? gutterOf(fromLane, 'right') : gutterOf(fromLane, 'left')
          const toGutter = rightward ? gutterOf(toLane, 'left') : gutterOf(toLane, 'right')
          // All cross-column links share the dedicated 28px corridor between
          // the pipe strip and the lanes. Verticals live in column gutters, so
          // no segment can enter a card or a pipe message.
          if (fromIndex >= 0 && toIndex >= 0 && Math.abs(fromIndex - toIndex) > 1) {
            const corridor = busChannel === undefined
              ? { y: Math.min(fromLane.top, toLane.top) - 14, top: Math.min(fromLane.top, toLane.top) - 28, bottom: Math.min(fromLane.top, toLane.top) }
              : busChannel
            const geometry = busRouteGeometry(from, to, fromLane, toLane, corridor, Number(descriptor.busTrack) || 0)
            return geometry === null ? direct() : roundedPolyline(geometry.points)
          }
          // Adjacent columns: the S curve's controls live strictly in the
          // column gutter between the two card frames.
          const adjacent = adjacentRouteGeometry(from, to, fromLane, toLane)
          return adjacent === null ? direct() : adjacent.path
        }

        const linkRouteKind = descriptor => {
          const fromIndex = STAGES.indexOf(descriptor.fromLane ?? '')
          const toIndex = STAGES.indexOf(descriptor.toLane ?? '')
          if (descriptor.from.startsWith('pipe:') || descriptor.to.startsWith('pipe:')) return 'pipe'
          if (fromIndex >= 0 && toIndex >= 0 && Math.abs(fromIndex - toIndex) > 1) return 'bus'
          return 'gutter'
        }

        /** Horizontal bus beams for pipe hover / delivery: corridor only. */
        const corridorDescriptors = () => {
          const beams = []
          const toneOf = stage => stage === 'EXECUTE' ? 'verdict-back' : stage === 'HUMAN' ? 'validate-human' : 'exec-validate'
          if (hoveredPipeSeq !== null) {
            const message = asArray(pipeStatus?.messages).map(asRecord)
              .find(record => String(record.seq ?? '') === String(hoveredPipeSeq))
            if (message !== undefined) {
              const fromStage = asText(message.from) ?? 'EXECUTE'
              const toStage = asText(message.to) ?? 'HUMAN'
              beams.push({
                key: `hover-pipe:${hoveredPipeSeq}`, kind: 'bus', tone: toneOf(toStage),
                fromLane: fromStage, toLane: toStage, busTrack: (Number(hoveredPipeSeq) || 0) % 5,
              })
            }
          }
          for (const event of motionEvents) {
            const record = asRecord(event)
            if (asText(record.kind) !== 'pipe-deliver') continue
            const toStage = asText(record.to) ?? 'HUMAN'
            const fromStage = asText(record.from) ?? 'EXECUTE'
            beams.push({
              key: `deliver-beam:${record.id}`, kind: 'bus', tone: toneOf(toStage),
              fromLane: fromStage, toLane: toStage, busTrack: (Number(record.seq) || 0) % 5, fresh: true,
            })
          }
          return beams
        }

        /** Transparent SVG link layer above the lanes, below popovers. */
        function renderNeuralOverlay() {
          const descriptors = neuralDescriptors()
          const transient = new Set(motionEvents.map(event => asText(asRecord(event).kind)))
          return h('svg', {
            key: 'neural', 'data-pm-neural-overlay': '1', 'aria-hidden': 'true',
            className: 'pmv2-neural',
          }, [
            h('defs', { key: 'defs' }, [
              h('linearGradient', { key: 'orch-exec', id: 'pmv2-grad-orch-exec', x1: '0', y1: '0', x2: '1', y2: '0' },
                [h('stop', { key: 'a', offset: '0%', stopColor: STAGE_COLORS.ORCHESTRATE }), h('stop', { key: 'b', offset: '100%', stopColor: STAGE_COLORS.EXECUTE })]),
              h('linearGradient', { key: 'exec-tool', id: 'pmv2-grad-exec-tool', x1: '0', y1: '0', x2: '1', y2: '0' },
                [h('stop', { key: 'a', offset: '0%', stopColor: STAGE_COLORS.EXECUTE }), h('stop', { key: 'b', offset: '100%', stopColor: STAGE_COLORS.TOOLS })]),
              h('linearGradient', { key: 'exec-validate', id: 'pmv2-grad-exec-validate', x1: '0', y1: '0', x2: '1', y2: '0' },
                [h('stop', { key: 'a', offset: '0%', stopColor: STAGE_COLORS.EXECUTE }), h('stop', { key: 'b', offset: '100%', stopColor: STAGE_COLORS.VALIDATE })]),
              h('linearGradient', { key: 'validate-human', id: 'pmv2-grad-validate-human', x1: '0', y1: '0', x2: '1', y2: '0' },
                [h('stop', { key: 'a', offset: '0%', stopColor: STAGE_COLORS.VALIDATE }), h('stop', { key: 'b', offset: '100%', stopColor: STAGE_COLORS.HUMAN })]),
              h('linearGradient', { key: 'verdict-back', id: 'pmv2-grad-verdict-back', x1: '0', y1: '0', x2: '1', y2: '0' },
                [h('stop', { key: 'a', offset: '0%', stopColor: STAGE_COLORS.HUMAN }), h('stop', { key: 'b', offset: '100%', stopColor: STAGE_COLORS.EXECUTE })]),
              h('filter', { key: 'glow', id: 'pmv2-glow', x: '-50%', y: '-50%', width: '200%', height: '200%' },
                [h('feGaussianBlur', { key: 'blur', stdDeviation: '2.5', result: 'blur' }), h('feMerge', { key: 'merge' }, [
                  h('feMergeNode', { key: 'b', in: 'blur' }), h('feMergeNode', { key: 's', in: 'SourceGraphic' }),
                ])]),
            ]),
            ...corridorDescriptors().map(beam => h('path', {
              key: beam.key,
              'data-pm-link': beam.key,
              'data-pm-bus-link': beam.key,
              'data-pm-link-kind': beam.kind,
              'data-pm-link-from-lane': beam.fromLane,
              'data-pm-link-to-lane': beam.toLane,
              'data-pm-link-route': 'bus',
              className: `pmv2-link pmv2-link-bus${beam.fresh === true ? ' pmv2-link-flash' : ' pmv2-link-live'}`,
              stroke: `url(#pmv2-grad-${beam.tone})`,
              d: neuralPath({ from: 'bus', to: '', fromLane: beam.fromLane, toLane: beam.toLane, busTrack: beam.busTrack }),
            })),
            ...descriptors.map(descriptor => h('path', {
              key: descriptor.key,
              'data-pm-link': descriptor.key,
              'data-pm-link-kind': descriptor.kind,
              'data-pm-link-from': descriptor.from,
              'data-pm-link-to': descriptor.to,
              'data-pm-link-from-lane': descriptor.fromLane,
              'data-pm-link-to-lane': descriptor.toLane,
              'data-pm-link-route': linkRouteKind(descriptor),
              'data-pm-link-live': descriptor.live === true ? '1' : undefined,
              className: `pmv2-link pmv2-link-${descriptor.kind}${descriptor.live === true ? ' pmv2-link-live' : ''}${transient.has(descriptor.kind) && descriptor.live !== true ? ' pmv2-link-flash' : ''}`,
              stroke: `url(#pmv2-grad-${descriptor.tone})`,
              d: neuralPath(descriptor),
            })),
          ])
        }

        /** Stage/role model override editor with frozen needs and catalog. */
        function renderModelPolicyForm() {
          if (modelPolicyOpen !== true) return null
          const draft = asRecord(modelPolicyDraft)
          const policies = asRecord(pipeline.modelPolicies)
          const stage = asText(draft.stage) ?? 'EXECUTE'
          const role = String(draft.role ?? '').trim() === '' ? 'default' : String(draft.role).trim()
          const provider = asText(draft.provider) ?? ''
          const model = asText(draft.model) ?? ''
          const goalMissing = asText(pipeline.goal) === undefined || String(pipeline.goal).trim() === ''
          const pickedRoute = asText(modelPolicyPicked)
          const plan = asRecord(pipeline.modelRequirements)
          const frozenAgent = asRecord(asRecord(plan.agents)[stage])
          const hasFrozen = stage !== 'ORCHESTRATE' && Object.keys(frozenAgent).length > 0
          const frozenRequirements = asRecord(frozenAgent.requirements)
          const frozenText = requirementSummaryText(frozenRequirements)
          const frozenRole = asText(frozenAgent.role)
          const frozenRoute = asRecord(frozenAgent.route)
          const frozenSource = asText(frozenAgent.source)
          const frozenRouteText = asText(frozenRoute.provider) !== undefined && asText(frozenRoute.model) !== undefined
            ? `${asText(frozenRoute.provider)}/${asText(frozenRoute.model)}`
            : ''
          const frozenParts = [frozenText === '' ? translate('pipeline.modelPolicyFrozenEmpty') : frozenText]
          if (frozenRole !== undefined) frozenParts.push(frozenRole)
          if (frozenRouteText !== '') frozenParts.push(frozenRouteText)
          else if (frozenSource !== undefined) frozenParts.push(routeSourceLabel(frozenSource))
          const catalog = asRecord(pipeline.modelCatalog)
          const models = asArray(catalog.models).map(asRecord).filter(entry => asText(entry.provider) !== undefined && asText(entry.model) !== undefined)
          const selectedModel = models.find(entry => asText(entry.provider) === provider && asText(entry.model) === model)
          const selectedMissing = selectedModel === undefined ? [] : modelMissingRequirements(selectedModel, frozenRequirements)
          const eligibleState = selectedModel === undefined ? 'unclassified' : selectedMissing.length === 0 ? 'eligible' : 'missing'
          const eligibility = !hasFrozen
            ? null
            : selectedModel === undefined
              ? (provider.trim() === '' || model.trim() === ''
                ? translate('pipeline.modelPolicyPickModel')
                : translate('pipeline.modelPolicyNotInCatalog'))
              : selectedMissing.length === 0
                ? translate('pipeline.modelPolicyEligible', { stage })
                : translate('pipeline.modelPolicyMissing', { missing: selectedMissing.join(' · ') })
          const eligibilityTone = hasFrozen && selectedModel !== undefined
            ? (selectedMissing.length === 0 ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-state-warn-primary)')
            : 'var(--dsw-alias-label-secondary)'
          const saveDisabled = provider.trim() === '' || model.trim() === '' || goalMissing || busy !== ''
          const field = (key, labelKey, valueKey, placeholder, extra = {}) => h('input', {
            key, type: 'text', value: String(draft[valueKey] ?? ''),
            [valueKey === 'role' ? 'data-pm-model-policy-role' : `data-pm-model-policy-${valueKey}`]: '1',
            placeholder: translate(placeholder),
            onChange: event => {
              setModelPolicyDraft(current => ({ ...current, [valueKey]: event.target.value }))
              setModelPolicyPicked(null)
              setPendingClear(null)
            },
            style: { ...inputStyle, minWidth: 64, padding: '1px 5px', fontSize: 11, flex: '1 1 88px', ...extra },
          })
          const catalogColumns = hasFrozen
            ? 'minmax(0, 1.35fr) minmax(0, 1.1fr) max-content'
            : 'minmax(0, 1.35fr) minmax(0, 1.1fr)'
          const catalogRow = entry => {
            const routeKey = asText(entry.routeKey) ?? `${asText(entry.provider)}/${asText(entry.model)}`
            const missing = hasFrozen ? modelMissingRequirements(entry, frozenRequirements) : []
            const rowEligible = hasFrozen ? missing.length === 0 : undefined
            const selected = asText(entry.provider) === provider && asText(entry.model) === model
            const picked = selected && pickedRoute !== undefined && pickedRoute === routeKey
            const capabilityText = modelCapabilityTokens(entry, true).join(' · ')
            const rowTitle = [
              routeKey,
              capabilityText,
              hasFrozen
                ? (rowEligible === true
                  ? translate('pipeline.modelPolicyEligible', { stage })
                  : translate('pipeline.modelPolicyMissing', { missing: missing.join(' · ') }))
                : '',
            ].filter(Boolean).join(' | ')
            return h('button', {
              key: routeKey, type: 'button',
              'data-pm-model-catalog-row': routeKey,
              'data-pm-model-catalog-eligible': rowEligible === undefined ? undefined : rowEligible ? '1' : '0',
              'data-pm-model-catalog-selected': selected ? '1' : undefined,
              'data-pm-model-catalog-picked': picked ? '1' : undefined,
              'aria-pressed': selected ? 'true' : 'false',
              title: rowTitle,
              style: {
                display: 'grid', gridTemplateColumns: catalogColumns, alignItems: 'center', columnGap: 6,
                width: '100%', minWidth: 0, boxSizing: 'border-box',
                padding: '3px 5px', fontSize: 10, textAlign: 'left', cursor: 'pointer',
                border: `1px solid ${selected ? 'var(--dsw-alias-brand-primary)' : 'transparent'}`,
                borderRadius: 'var(--dsw-radius-sm)',
                background: picked
                  ? 'var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2, transparent))'
                  : selected ? 'var(--dsw-alias-bg-layer-2, transparent)' : 'transparent',
                color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit',
              },
              onClick: () => {
                setModelPolicyDraft(current => ({
                  ...asRecord(current),
                  provider: asText(entry.provider) ?? '',
                  model: asText(entry.model) ?? '',
                }))
                setModelPolicyPicked(routeKey)
                setPendingClear(null)
              },
            }, [
              h('span', {
                key: 'route', className: 'pmv2-tabular',
                style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: selected ? 600 : 500 },
              }, routeKey),
              h('span', {
                key: 'caps', className: 'pmv2-tabular',
                style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.72 },
              }, capabilityText),
              hasFrozen
                ? h('span', {
                  key: 'elig', 'data-pm-model-catalog-missing': rowEligible === true ? undefined : missing.join(' · '),
                  style: {
                    justifySelf: 'end', whiteSpace: 'nowrap', fontSize: 9,
                    color: rowEligible === true ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-state-warn-primary)',
                  },
                }, rowEligible === true
                  ? `✓ ${translate('pipeline.modelPolicyEligibleShort')}`
                  : `✕ ${missing.join(' · ')}`)
                : null,
            ].filter(Boolean))
          }
          const currentOverrides = Object.entries(policies)
            .map(([policyStage, byRole]) => Object.entries(asRecord(byRole))
              .map(([policyRole, route]) => `${policyStage}${policyRole === 'default' ? '' : `:${policyRole}`} → ${asText(asRecord(route).provider)}/${asText(asRecord(route).model)}`)
              .join(' · '))
            .join(' · ')
          return h('section', {
            key: 'model-policy-form', 'data-pm-model-policy-form': '1',
            style: {
              display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 5, padding: '5px 8px',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
              background: 'var(--dsw-alias-bg-layer-1, transparent)', fontSize: 11, minWidth: 0,
            },
          }, [
            h('div', { key: 'row-edit', style: { display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flexWrap: 'wrap' } }, [
              h('span', { key: 'label', style: { ...captionStyle, fontWeight: 600, flex: 'none' } }, translate('pipeline.modelPolicy')),
              h('span', {
                key: 'editing', 'data-pm-model-policy-editing': stage,
                style: { ...captionStyle, fontWeight: 600, color: 'var(--dsw-alias-brand-primary)', flex: 'none', whiteSpace: 'nowrap' },
              }, translate('pipeline.modelPolicyEditing', { stage: `${stageLabel(stage)} (${stage})` })),
              h('select', {
                key: 'stage', value: String(draft.stage ?? 'EXECUTE'),
                'data-pm-model-policy-stage': '1',
                onChange: event => {
                  setModelPolicyDraft(current => ({ ...current, stage: event.target.value }))
                  setModelPolicyPicked(null)
                  setPendingClear(null)
                },
                style: { ...inputStyle, padding: '1px 4px', fontSize: 11, flex: 'none' },
              }, ASSIGNABLE_STAGES.map(name => h('option', { key: name, value: name }, stageLabel(name)))),
              field('role', 'pipeline.modelRole', 'role', 'pipeline.modelRoleHint', { flex: '0 1 72px' }),
              h('span', { key: 'spacer', style: { flex: 1 } }),
            ]),
            h('div', { key: 'row-fields', style: { display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flexWrap: 'nowrap' } }, [
              field('provider', 'pipeline.modelProvider', 'provider', 'pipeline.modelProviderHint'),
              field('model', 'pipeline.modelName', 'model', 'pipeline.modelNameHint'),
              h('button', {
                key: 'save', type: 'button', 'data-pm-model-policy-save': '1',
                disabled: saveDisabled,
                style: withDisabled({ ...buttonStyle, minHeight: 20, padding: '0 7px', fontSize: 10, flex: 'none' }, saveDisabled),
                onClick: async () => {
                  const ok = await pipelineAction('model-policy', 'set_model_policy', {
                    stage: String(draft.stage ?? 'EXECUTE'),
                    role: String(draft.role ?? '').trim() === '' ? 'default' : String(draft.role).trim(),
                    provider: String(draft.provider ?? '').trim(),
                    model: String(draft.model ?? '').trim(),
                  }, translate('pipeline.modelPolicySaved'))
                  if (ok) setModelPolicyPicked(null)
                },
              }, translate('pipeline.save')),
              pendingClear === 'model-policy'
                ? h('span', { key: 'clear-confirm', style: { display: 'flex', alignItems: 'center', gap: 3, flex: 'none' } }, [
                  h('button', {
                    key: 'cancel', type: 'button', 'data-pm-model-policy-clear-cancel': '1',
                    style: { ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10, flex: 'none' },
                    onClick: () => setPendingClear(null),
                  }, translate('pipeline.clearCancel')),
                  h('button', {
                    key: 'confirm', type: 'button', 'data-pm-model-policy-clear-confirm': '1', disabled: busy !== '',
                    style: withDisabled({ ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10, flex: 'none', color: 'var(--dsw-alias-state-warn-primary)' }, busy !== ''),
                    onClick: async () => {
                      const previous = asRecord(asRecord(policies[stage])[role])
                      const args = { stage, role, clear: true }
                      const ok = await pipelineAction('model-policy-clear', 'set_model_policy', args, translate('pipeline.modelPolicyCleared'))
                      if (!ok) return
                      setPendingClear(null)
                      if (asText(previous.provider) !== undefined && asText(previous.model) !== undefined) {
                        const restore = { stage, role, provider: asText(previous.provider), model: asText(previous.model) }
                        if (asText(previous.reasoningEffort) !== undefined) restore.reasoningEffort = asText(previous.reasoningEffort)
                        if (asArray(previous.fallback).length > 0) restore.fallback = previous.fallback
                        setClearUndo({ kind: 'model-policy', label: translate('pipeline.configUndoPolicy'), args: restore })
                      }
                    },
                  }, translate('pipeline.clearConfirm')),
                ])
                : h('button', {
                  key: 'clear', type: 'button', 'data-pm-model-policy-clear': '1',
                  style: { ...buttonStyle, minHeight: 20, padding: '0 7px', fontSize: 10, flex: 'none', background: 'transparent', border: '1px solid transparent', opacity: 0.78 },
                  onClick: () => setPendingClear('model-policy'),
                }, translate('pipeline.clear')),
              h('button', {
                key: 'apply-all', type: 'button', 'data-pm-model-policy-apply-all': '1',
                disabled: saveDisabled,
                title: translate('pipeline.modelPolicyApplyAll'),
                style: withDisabled({ ...buttonStyle, minHeight: 20, padding: '0 7px', fontSize: 10, flex: 'none' }, saveDisabled),
                onClick: async () => {
                  let allOk = true
                  for (const name of ASSIGNABLE_STAGES) {
                    const ok = await pipelineAction(`model-policy-${name.toLowerCase()}`, 'set_model_policy', {
                      stage: name, role, provider: String(draft.provider ?? '').trim(), model: String(draft.model ?? '').trim(),
                    }, translate('pipeline.modelPolicySaved'))
                    if (!ok) allOk = false
                  }
                  if (allOk) setModelPolicyPicked(null)
                },
              }, translate('pipeline.modelPolicyApplyAll')),
            ]),
            h('div', { key: 'notes', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2px 6px', minWidth: 0 } }, [
              pickedRoute === undefined
                ? null
                : h('span', {
                  key: 'picked', 'data-pm-model-policy-picked': pickedRoute,
                  style: { fontSize: 10, fontWeight: 600, color: 'var(--dsw-alias-brand-primary)', whiteSpace: 'nowrap' },
                }, translate('pipeline.modelPolicyPicked', { route: pickedRoute })),
              goalMissing
                ? h('span', {
                  key: 'goal-required', 'data-pm-model-policy-goal-required': '1',
                  style: { ...captionStyle, color: 'var(--dsw-alias-state-warn-primary)', whiteSpace: 'normal' },
                }, translate('pipeline.modelPolicyGoalRequired'))
                : null,
              noteFor('model-policy'),
              noteFor('model-policy-clear'),
          ].filter(Boolean)),
            h('div', {
              key: 'current-row', 'data-pm-model-policy-current-row': '1',
              style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflowX: 'auto', whiteSpace: 'nowrap', paddingBottom: 1, scrollbarWidth: 'thin' },
            }, [
              h('span', { key: 'label', style: { ...captionStyle, flex: 'none', fontWeight: 600 } }, translate('pipeline.modelPolicyCurrent')),
              Object.entries(policies).length === 0
                ? h('span', { key: 'none', style: { ...captionStyle, opacity: 0.7, flex: 'none' } }, translate('pipeline.modelPolicyNone'))
                : h('span', { key: 'current', 'data-pm-model-policy-current': '1', title: currentOverrides, style: { ...captionStyle, opacity: 0.8, flex: 'none', whiteSpace: 'nowrap' } }, currentOverrides),
            ]),
            h('div', {
              key: 'frozen', 'data-pm-model-policy-frozen': stage,
              style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 6px', fontSize: 10, lineHeight: 1.4, minWidth: 0 },
            }, [
              h('span', { key: 'label', style: { ...captionStyle, fontWeight: 600, flex: 'none' } }, translate('pipeline.modelPolicyFrozen')),
              h('span', {
                key: 'text', 'data-pm-model-policy-frozen-text': '1',
                style: { ...captionStyle, opacity: 0.85, minWidth: 0, overflowWrap: 'anywhere' },
              }, hasFrozen
                ? frozenParts.join(' · ')
                : stage === 'ORCHESTRATE'
                  ? translate('pipeline.modelPolicyFrozenOrchestrate')
                  : translate('pipeline.modelPolicyFrozenNone')),
              eligibility === null
                ? null
                : h('span', {
                  key: 'eligibility', 'data-pm-model-policy-eligibility': eligibleState,
                  style: { ...captionStyle, flex: '1 1 100%', color: eligibilityTone, minWidth: 0, overflowWrap: 'anywhere' },
                }, eligibility),
            ]),
            h('div', {
              key: 'catalog', 'data-pm-model-catalog': '1',
              style: {
                display: 'flex', flexDirection: 'column', gap: 2, paddingTop: 4, minWidth: 0,
                borderTop: '1px solid var(--dsw-alias-border-l1)',
              },
            }, [
              h('div', { key: 'head', style: { display: 'flex', flexWrap: 'wrap', gap: '2px 6px', alignItems: 'baseline' } }, [
                h('span', { key: 'label', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.modelCatalog')),
                h('span', { key: 'hint', style: { ...captionStyle, opacity: 0.65, flex: '1 1 160px', minWidth: 0 } }, translate('pipeline.modelCatalogHint')),
              ]),
              models.length === 0
                ? h('span', { key: 'empty', 'data-pm-model-catalog-empty': '1', style: { ...captionStyle, opacity: 0.7 } }, translate('pipeline.modelCatalogEmpty'))
                : [
                  h('div', {
                    key: 'columns', 'data-pm-model-catalog-columns': catalogColumns,
                    style: { display: 'grid', gridTemplateColumns: catalogColumns, columnGap: 6, alignItems: 'center', padding: '0 5px', ...captionStyle, fontSize: 9, opacity: 0.65 },
                  }, [
                    h('span', { key: 'route', style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, translate('pipeline.modelCatalogColRoute')),
                    h('span', { key: 'caps', style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, translate('pipeline.modelCatalogColCaps')),
                    hasFrozen
                      ? h('span', { key: 'elig', style: { justifySelf: 'end', whiteSpace: 'nowrap' } }, translate('pipeline.modelCatalogColEligibility'))
                      : null,
                  ].filter(Boolean)),
                  h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } }, models.map(catalogRow)),
                ],
            ]),
          ])
        }

        /**
         * Top session capsule strip: semantic short name + last-6 id, one row,
         * horizontally scrollable with edge fades. Subagent sessions never
         * appear here: pipelines are derived from top-level sessions only.
         */
        function renderSessionCapsuleStrip() {
          const live = visiblePipelineStatuses
            .filter(entry => asRecord(entry).terminated !== true)
            .map(asRecord)
          if (live.length <= 1) return null
          try {
            window.__pmSessionCapsules = Object.fromEntries(live.map(entry => {
              const id = asText(entry.rootSessionId) ?? ''
              return [id, shortSessionLabel(asText(entry.title), id)]
            }))
          } catch { /* cosmetic shell labels only */ }
          return h('div', {
            key: 'session-capsules', 'data-pm-session-capsules': '1',
            className: 'pmv2-session-capsules',
            role: 'tablist', 'aria-label': translate('pipeline.sessionCapsules'),
          }, live.map(entry => {
            const id = asText(entry.rootSessionId) ?? ''
            const short = shortSessionLabel(asText(entry.title), id)
            const active = id === pipelineRoot
            return h('button', {
              key: id, type: 'button', role: 'tab',
              'data-pm-session-capsule': id,
              'data-pm-session-capsule-tail': short.tail,
              'aria-selected': active,
              title: short.title,
              className: active ? 'pmv2-session-capsule pmv2-session-capsule-active' : 'pmv2-session-capsule',
              onClick: () => setRootOverride(id),
            }, short.label)
          }))
        }

        /** Compact task bar: active top-level pipelines, focus stage and attention. */
        function renderTaskBar() {
          const active = pipelineStatuses.filter(entry => asRecord(entry).terminated !== true)
          if (active.length < 2) return null
          return h('div', {
            key: 'task-bar', 'data-pm-task-bar': '1', role: 'list',
            'aria-label': translate('pipeline.taskBar'),
            style: { display: 'flex', alignItems: 'center', gap: 4, overflowX: 'auto', padding: '0 1px' },
          }, active.slice(0, 8).map(entry => {
            const record = asRecord(entry) ?? {}
            const id = asText(record.rootSessionId) ?? ''
            const stages = asRecord(record.stages) ?? {}
            const focus = ['HUMAN', 'VALIDATE', 'EXECUTE', 'ORCHESTRATE']
              .map(name => ({ name, status: asRecord(stages[name]) ?? {} }))
              .find(({ status }) => asArray(status.pending).length > 0
                || asArray(status.sessions).some(member => {
                  const state = asText(member.state)
                  return state === 'waiting' || state === 'running'
                }))
            const humanPending = asArray(asRecord(stages.HUMAN).pending).length > 0
            const attention = humanPending || asText(asRecord(record.health).state) === 'blocked'
            const selected = id === pipelineRoot
            const title = asText(record.title) ?? id
            return h('button', {
              key: id, type: 'button', role: 'listitem',
              'data-pm-task': id, 'data-pm-task-attention': attention ? 'human' : 'none',
              'aria-pressed': selected,
              title: `${title}${focus === undefined ? '' : ` · ${stageLabel(focus.name)}`}`,
              style: {
                ...buttonStyle, minHeight: 22, padding: '1px 8px', fontSize: 11, flex: 'none', maxWidth: 220,
                borderColor: attention
                  ? 'var(--dsw-alias-state-error-primary)'
                  : selected ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)',
                color: attention ? 'var(--dsw-alias-state-error-primary)' : undefined,
              },
              onClick: () => setRootOverride(id),
            }, [
              h('span', { key: 'title', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, title),
              focus === undefined ? null : h('span', { key: 'focus', style: { opacity: 0.72, flex: 'none' } },
                ` · ${stageLabel(focus.name)}`),
              attention ? h('span', {
                key: 'dot', 'aria-hidden': 'true',
                style: {
                  display: 'inline-block', width: 6, height: 6, marginLeft: 5, borderRadius: 999, flex: 'none',
                  background: 'var(--dsw-alias-state-error-primary)',
                },
              }) : null,
            ].filter(Boolean))
          }))
        }

        /** Full budget ledger inside the right drawer (opened by the capsule). */
        function renderBudgetDetail() {
          const budget = asRecord(pipeline.budget)
          const stageRows = asRecord(budget.stages)
          const byModel = asRecord(budget.byModel)
          const legacy = Number(budget.legacyTokensUsed) || 0
          const field = (key, value) => h('input', {
            key, type: 'number', min: 0, step: key === 'maxCost' ? '0.0001' : 1,
            value: String(asRecord(budgetForm)[key] ?? value),
            'data-pm-budget-edit': key,
            'aria-label': translate(`pipeline.budgetField.${key}`),
            onChange: event => setBudgetForm(current => ({ ...current, [key]: event.target.value })),
            style: { ...inputStyle, width: 92, padding: '1px 5px', fontSize: 11 },
          })
          const save = () => {
            const args = {}
            for (const key of ['maxTurns', 'maxTokens', 'maxToolCalls']) args[key] = Math.max(0, Number.parseInt(String(asRecord(budgetForm)[key] ?? '0'), 10) || 0)
            args.maxCost = Math.max(0, Number(asRecord(budgetForm).maxCost) || 0)
            pipelineAction('budget-drawer', 'set_budget', args, translate('pipeline.budgetSaved'))
          }
          return h('div', {
            key: 'budget-detail', 'data-pm-budget-detail': '1', 'data-pm-budget-breakdown': '1',
            style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 },
          }, [
            h('div', { key: 'totals', style: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 8px' } }, [
              ...[
                ['turnsUsed', `${Number(budget.turnsUsed) || 0} / ${Number(budget.maxTurns) || '∞'}`],
                ['freshTokensUsed', `${formatTokens(Number(budget.freshTokensUsed) || 0)} / ${Number(budget.maxTokens) ? formatTokens(Number(budget.maxTokens)) : '∞'}`],
                ['cacheReadTokensUsed', formatTokens(Number(budget.cacheReadTokensUsed) || 0)],
                ['cacheWriteTokensUsed', formatTokens(Number(budget.cacheWriteTokensUsed) || 0)],
                ['toolCallsUsed', `${Number(budget.toolCallsUsed) || 0} / ${Number(budget.maxToolCalls) || '∞'}`],
                ['costUsed', `${Number(budget.costUsed || 0).toFixed(6)} ${asText(budget.costCurrency) ?? 'USD'}${budget.costIncomplete === true ? ' *' : ''}${Number(budget.maxCost) > 0 ? ` / ${budget.maxCost}` : ''}`],
                ['legacyTokensUsed', formatTokens(legacy)],
                ['pressure', `${Number(budget.pressure) || 0}%`],
              ].map(([key, value]) => h('span', { key: `row-${key}`, 'data-pm-budget-row': key, style: { display: 'contents' } }, [
                h('span', { key: 'k', style: { ...captionStyle, opacity: 0.75 } }, translate(`pipeline.budgetField.${key}`)),
                h('span', { key: 'v', className: 'pmv2-tabular' }, String(value)),
              ])),
            ]),
            budget.costIncomplete === true
              ? h('span', { key: 'incomplete', style: { ...captionStyle, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('pipeline.costIncompleteHint'))
              : null,
            h('div', { key: 'edit', style: { display: 'flex', flexWrap: 'wrap', gap: 4, paddingTop: 4, borderTop: '1px solid var(--dsw-alias-border-l1)' } }, [
              ...[['maxTurns'], ['maxTokens'], ['maxToolCalls'], ['maxCost']].map(([key]) => h('label', { key: `edit-${key}`, style: { ...captionStyle, display: 'inline-flex', alignItems: 'center', gap: 3 } }, [
                h('span', { key: 'label' }, translate(`pipeline.budgetField.${key}`)),
                field(key, Number(budget[key]) || 0),
              ])),
              h('button', {
                key: 'save', type: 'button', 'data-pm-budget-save': '1', disabled: busy !== '',
                style: withDisabled({ ...buttonStyle, minHeight: 22, padding: '0 8px', fontSize: 11 }, busy !== ''),
                onClick: save,
              }, translate('pipeline.save')),
            ]),
            h('span', { key: 'stages-title', style: { ...captionStyle, fontWeight: 600, marginTop: 2 } }, translate('pipeline.budgetBreakdownStages')),
            ...STAGES.map(stage => {
              const meter = asRecord(stageRows[stage])
              if (Object.keys(meter).length === 0) return null
              return h('span', { key: `stage-${stage}`, 'data-pm-budget-stage-row': stage, style: { display: 'flex', gap: 6 } }, [
                h('span', { key: 'name', style: { flex: 'none', color: STAGE_COLORS[stage] } }, stageLabel(stage)),
                h('span', { key: 'fresh', className: 'pmv2-tabular', style: { flex: 'none' } }, `fresh ${formatTokens(Number(meter.freshTokens) || 0)}`),
                h('span', { key: 'cache', className: 'pmv2-tabular', style: { flex: 'none', opacity: 0.7 } }, `cache ${formatTokens(Number(meter.cacheReadTokens) || 0)}`),
                h('span', { key: 'cost', className: 'pmv2-tabular', style: { marginLeft: 'auto', flex: 'none' } },
                  meter.costIncomplete === true && Number(meter.pricedRoutes) === 0 && Number(meter.unpricedRoutes) > 0
                    ? translate('pipeline.costUnpriced')
                    : `${Number(meter.cost || 0).toFixed(4)} ${asText(meter.currency) ?? 'USD'}${meter.costIncomplete === true ? ' *' : ''}`),
              ])
            }).filter(Boolean),
            h('span', { key: 'models-title', style: { ...captionStyle, fontWeight: 600, marginTop: 2 } }, translate('pipeline.budgetBreakdownModels')),
            ...Object.entries(byModel).map(([route, usage]) => h('span', { key: `route-${route}`, 'data-pm-budget-model-row': route, style: { display: 'flex', gap: 6 } }, [
              h('span', { key: 'route', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, route),
              h('span', { key: 'fresh', className: 'pmv2-tabular', style: { flex: 'none' } }, `fresh ${formatTokens(Number(asRecord(usage).input) + Number(asRecord(usage).cacheWrite) + Number(asRecord(usage).output))}`),
              h('span', { key: 'cache', className: 'pmv2-tabular', style: { flex: 'none', opacity: 0.7 } }, `cache ${formatTokens(Number(asRecord(usage).cacheRead) || 0)}`),
            ])),
          ])
        }

        /** Undo strip after a confirmed clear, pinned in the configuration drawer. */
        function renderUndoStrip() {
          if (clearUndo === null) return null
          const undo = asRecord(clearUndo)
          const kind = asText(undo.kind) ?? 'contract'
          const label = asText(undo.label) ?? translate('pipeline.undoRestored')
          const restore = async () => {
            const args = asRecord(undo.args)
            let ok = false
            if (kind === 'contract') {
              const stage = asText(undo.stage) ?? asText(args.stage) ?? 'EXECUTE'
              const patch = { ...args }
              delete patch.stage
              ok = await stageAction(`undo-contract-${stage}`, stage, 'set_contract', patch, translate('pipeline.undoRestored'))
            } else if (kind === 'preset') {
              ok = await pipelineAction('undo-preset', 'set_policy', { stage: 'VALIDATE', preset: asText(args.preset) ?? 'readonly' }, translate('pipeline.undoRestored'))
            } else {
              ok = await pipelineAction('undo-policy', 'set_model_policy', args, translate('pipeline.undoRestored'))
            }
            if (ok) setClearUndo(null)
          }
          return h('div', {
            key: 'undo-strip', 'data-pm-undo-strip': kind,
            style: {
              display: 'flex', alignItems: 'center', gap: 5, flex: 'none', minWidth: 0,
              padding: '3px 6px', border: '1px dashed var(--dsw-alias-border-l1)',
              borderRadius: 'var(--dsw-radius-sm)', background: 'var(--dsw-alias-bg-layer-1, transparent)',
            },
          }, [
            h('span', { key: 'label', 'data-pm-undo-label': '1', style: { ...captionStyle, flex: 1, minWidth: 0, fontSize: 10 } }, label),
            h('button', {
              key: 'undo', type: 'button', 'data-pm-undo': '1', disabled: busy !== '',
              style: withDisabled({ ...buttonStyle, minHeight: 20, padding: '0 7px', fontSize: 10, flex: 'none', border: '1px solid var(--dsw-alias-brand-primary)', color: 'var(--dsw-alias-brand-primary)' }, busy !== ''),
              onClick: restore,
            }, translate('pipeline.undo')),
            h('button', {
              key: 'dismiss', type: 'button', 'data-pm-undo-dismiss': '1',
              style: { ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10, flex: 'none', background: 'transparent', border: '1px solid transparent', opacity: 0.75 },
              onClick: () => setClearUndo(null),
            }, translate('pipeline.undoDismiss')),
          ])
        }

        /** Pipeline configuration: effective summary, stage tabs, contract editor, policy, preset. */
        function renderConfigDetail() {
          const contracts = asRecord(pipeline.contracts)
          const preset = asText(asRecord(asRecord(pipeline.stagePolicies).VALIDATE).preset)
          const plan = asRecord(pipeline.modelRequirements)
          const agents = asRecord(plan.agents)
          const assignments = asRecord(plan.assignments)
          const freeze = asRecord(pipeline.freeze)
          const launchedAt = Number(pipeline.goalDispatchedAt)
          const freezeRaw = asText(freeze.state)
          const freezeState = ['unfrozen', 'launch-frozen', 'locked'].includes(freezeRaw)
            ? freezeRaw
            : pipeline.terminated === true ? 'locked'
              : (Number.isFinite(launchedAt) && launchedAt > 0) || Object.keys(agents).length > 0 || Object.keys(assignments).length > 0
                ? 'launch-frozen' : 'unfrozen'
          const freezeInfo = freezeState === 'locked'
            ? { label: translate('pipeline.freezeLocked'), color: 'var(--dsw-alias-state-warn-primary)' }
            : freezeState === 'launch-frozen'
              ? { label: translate('pipeline.freezeLaunch'), color: 'var(--dsw-alias-brand-primary)' }
              : { label: translate('pipeline.freezeUnfrozen'), color: 'var(--dsw-alias-label-secondary)' }
          const goalValue = asText(pipeline.goal)
          const goalEmpty = goalValue === undefined || goalValue.trim() === ''
          const templateKey = asText(pipeline.template)
          const templateLabel = templateKey === undefined
            ? translate('pipeline.configSummaryTemplateNone')
            : ['coding', 'frontend', 'research'].includes(templateKey)
              ? translate(`pipeline.launchTemplate.${templateKey}`)
              : templateKey
          const contractHasValue = contract => ['input', 'output', 'acceptance'].some(key => {
            const value = asText(contract[key])
            return value !== undefined && value !== ''
          }) || asArray(contract.readTools).length > 0 || asArray(contract.writeTools).length > 0
          const contractCount = ASSIGNABLE_STAGES.filter(stage => contractHasValue(asRecord(contracts[stage]))).length
          const agentKeys = ['EXECUTE', 'VALIDATE'].filter(stage => Object.keys(asRecord(agents[stage])).length > 0)
          const modelSummary = agentKeys.length === 0
            ? translate('pipeline.configSummaryModelsNone')
            : agentKeys.map(stage => `${stage}: ${requirementSummaryText(asRecord(asRecord(agents[stage]).requirements)) || translate('pipeline.modelPolicyFrozenEmpty')}`).join(' · ')
          const summaryItem = (key, labelKey, value, attr, extra = {}) => h('div', {
            key, style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, ...extra },
          }, [
            h('span', { key: 'label', style: { ...captionStyle, fontSize: 9, opacity: 0.65 } }, translate(labelKey)),
            h('span', {
              key: 'value', [attr]: '1', title: value,
              style: { fontSize: 10.5, lineHeight: '14px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
            }, value),
          ])
          const summary = h('div', {
            key: 'summary', 'data-pm-config-summary': '1',
            style: {
              display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 8px', flex: 'none', minWidth: 0,
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
              background: 'var(--dsw-alias-bg-layer-1, transparent)',
            },
          }, [
            h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } }, [
              h('span', { key: 'title', style: { ...captionStyle, fontWeight: 600, flex: 1, minWidth: 0 } }, translate('pipeline.configSummary')),
              h('span', {
                key: 'badge', 'data-pm-freeze-badge': freezeState,
                title: translate('pipeline.freezeBadgeTitle', { state: freezeInfo.label }),
                style: {
                  ...captionStyle, fontSize: 9, fontWeight: 600, color: freezeInfo.color,
                  padding: '1px 6px', border: `1px solid ${freezeInfo.color}`, borderRadius: 999,
                  flex: 'none', whiteSpace: 'nowrap',
                },
              }, freezeInfo.label),
            ]),
            h('div', { key: 'grid', style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '4px 10px', minWidth: 0 } }, [
              summaryItem('goal', 'pipeline.configSummaryGoal', goalEmpty ? translate('pipeline.configSummaryGoalNone') : goalValue, 'data-pm-config-summary-goal', { gridColumn: '1 / -1' }),
              summaryItem('template', 'pipeline.configSummaryTemplate', templateLabel, 'data-pm-config-summary-template'),
              summaryItem('preset', 'pipeline.configSummaryPreset', preset === undefined ? translate('pipeline.configSummaryPresetNone') : preset, 'data-pm-config-summary-preset'),
              summaryItem('models', 'pipeline.configSummaryModels', modelSummary, 'data-pm-config-summary-models', { gridColumn: '1 / -1' }),
              summaryItem('contracts', 'pipeline.configSummaryContracts', translate('pipeline.configSummaryContractsCount', { count: contractCount }), 'data-pm-config-summary-contracts'),
            ]),
          ])
          const templatesAvailable = goalEmpty && contractCount === 0
          const previewId = templatePreview ?? templatePicked
          const previewTemplate = templatesAvailable ? PIPELINE_TEMPLATES.find(template => template.id === previewId) : undefined
          const existingMaxTurns = Number(asRecord(pipeline.budget).maxTurns) || 0
          const templates = templatesAvailable
            ? h('div', { key: 'templates', 'data-pm-template-presets': '1', style: { display: 'flex', flexDirection: 'column', gap: 4, flex: 'none' } }, [
              h('span', { key: 'title', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.templateInit')),
              h('div', { key: 'row', style: { display: 'flex', flexWrap: 'wrap', gap: 4 } }, PIPELINE_TEMPLATES.map(template => {
                const picked = templatePicked === template.id
                const disabled = templateBusy === true || busy !== ''
                return h('button', {
                  key: template.id, type: 'button',
                  'data-pm-template-preset': template.id,
                  'data-pm-template-picked': picked ? '1' : undefined,
                  'aria-pressed': picked ? 'true' : 'false',
                  title: translate('pipeline.templateHint'),
                  disabled,
                  style: withDisabled({
                    ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 10, flex: 'none',
                    border: `1px solid ${picked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'}`,
                    background: picked ? 'var(--dsw-alias-bg-layer-2, transparent)' : 'transparent',
                    color: picked ? 'var(--dsw-alias-brand-primary)' : undefined,
                  }, disabled),
                  onMouseEnter: () => setTemplatePreview(template.id),
                  onMouseLeave: () => setTemplatePreview(current => current === template.id ? null : current),
                  onFocus: () => setTemplatePreview(template.id),
                  onBlur: () => setTemplatePreview(current => current === template.id ? null : current),
                  onClick: () => {
                    setTemplatePicked(template.id)
                    setTemplatePreview(template.id)
                  },
                }, translate(template.labelKey))
              })),
              previewTemplate === undefined
                ? null
                : h('div', {
                  key: 'preview', 'data-pm-template-preview': previewTemplate.id,
                  style: {
                    display: 'flex', flexDirection: 'column', gap: 3, padding: '5px 7px', minWidth: 0,
                    border: '1px dashed var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)',
                    background: 'var(--dsw-alias-bg-layer-1, transparent)', fontSize: 10, lineHeight: 1.4,
                  },
                }, [
                  h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 } }, [
                    h('span', { key: 'title', style: { ...captionStyle, fontWeight: 600, flex: 1, minWidth: 0 } }, `${translate('pipeline.templatePreview')} · ${translate(previewTemplate.labelKey)}`),
                    h('button', {
                      key: 'dismiss', type: 'button', 'data-pm-template-preview-dismiss': '1',
                      style: { ...buttonStyle, minHeight: 18, padding: '0 6px', fontSize: 9, flex: 'none', background: 'transparent', border: '1px solid transparent', opacity: 0.75 },
                      onClick: () => {
                        setTemplatePicked(null)
                        setTemplatePreview(null)
                      },
                    }, translate('pipeline.templatePreviewDismiss')),
                  ]),
                  h('div', { key: 'goal', 'data-pm-template-preview-goal': '1', style: { minWidth: 0, overflowWrap: 'anywhere' } },
                    `${translate('pipeline.templatePreviewGoal')}: ${previewTemplate.goal}`),
                  h('div', { key: 'contracts', 'data-pm-template-preview-contracts': '1', style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } }, [
                    h('span', { key: 'label', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.templatePreviewContracts')),
                    ...Object.entries(previewTemplate.contracts).map(([stage, contract]) => h('div', {
                      key: `preview-contract-${stage}`, 'data-pm-template-preview-contract': stage,
                      style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, lineHeight: 1.35 },
                    }, [
                      h('span', { key: 'stage', style: { fontWeight: 600 } }, stageLabel(stage)),
                      ...['input', 'output', 'acceptance'].map(field => {
                        const value = asText(contract[field])
                        if (value === undefined || value === '') return null
                        return h('span', { key: field, style: { minWidth: 0, overflowWrap: 'anywhere' } },
                          `${translate(`pipeline.contract${field.charAt(0).toUpperCase()}${field.slice(1)}`)}: ${value}`)
                      }).filter(Boolean),
                    ])),
                  ]),
                  h('div', { key: 'budget', 'data-pm-template-preview-budget': '1', style: { ...captionStyle, fontSize: 10, lineHeight: 1.35 } },
                    `${translate('pipeline.templatePreviewBudget')}: ${translate('pipeline.templatePreviewTurns', { count: previewTemplate.maxTurns })}${existingMaxTurns > 0 ? ` · ${translate('pipeline.templatePreviewKept')} (${existingMaxTurns})` : ''}`),
                  h('div', { key: 'preset', 'data-pm-template-preview-preset': '1', style: { ...captionStyle, fontSize: 10, lineHeight: 1.35 } },
                    `${translate('pipeline.templatePreviewPreset')}: ${previewTemplate.readonly === true ? 'readonly' : translate('pipeline.configSummaryPresetNone')}${preset !== undefined && preset !== 'readonly' ? ` · ${preset}` : ''}`),
                  h('div', { key: 'tools', 'data-pm-template-preview-tools': '1', style: { ...captionStyle, fontSize: 10, lineHeight: 1.35 } },
                    `${translate('pipeline.templatePreviewTools')}: ${translate('pipeline.templatePreviewToolsKeep')}`),
                  h('div', { key: 'actions', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 } }, [
                    h('button', {
                      key: 'apply', type: 'button', 'data-pm-template-preview-apply': previewTemplate.id,
                      disabled: templateBusy === true || busy !== '',
                      style: withDisabled({ ...primaryButtonStyle, minHeight: 20, padding: '0 7px', fontSize: 10, flex: 'none' }, templateBusy === true || busy !== ''),
                      onClick: async () => {
                        await applyPipelineTemplate(previewTemplate)
                        setTemplatePicked(null)
                        setTemplatePreview(null)
                      },
                    }, translate('pipeline.templatePreviewApply')),
                    h('span', { key: 'hint', style: { ...captionStyle, fontSize: 9, opacity: 0.7, minWidth: 0, flex: '1 1 140px' } }, translate('pipeline.templatePreviewContractsHint')),
                  ]),
                ]),
            ])
            : null
          const formStage = contractForm !== null && ASSIGNABLE_STAGES.includes(asText(contractForm.stage))
            ? asText(contractForm.stage) : undefined
          const stageTabs = h('div', {
            key: 'stage-tabs', role: 'tablist', 'aria-label': translate('pipeline.configTabs'),
            style: { display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap', flex: 'none' },
          }, ASSIGNABLE_STAGES.map(stage => {
            const active = (formStage ?? configStage) === stage
            const hasValue = contractHasValue(asRecord(contracts[stage]))
            return h('button', {
              key: stage, type: 'button', role: 'tab',
              'data-pm-config-stage': stage,
              'data-pm-config-stage-state': active ? 'active' : 'inactive',
              'aria-selected': active ? 'true' : 'false',
              style: {
                ...buttonStyle, minHeight: 22, padding: '0 8px', fontSize: 10, flex: 'none',
                display: 'inline-flex', alignItems: 'center', gap: 4,
                border: `1px solid ${active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'}`,
                background: active ? 'var(--dsw-alias-bg-layer-2, transparent)' : 'transparent',
                color: active ? 'var(--dsw-alias-brand-primary)' : undefined,
                opacity: active ? 1 : 0.85,
              },
              onClick: () => {
                setConfigStage(stage)
                setPendingClear(null)
                setTemplatePreview(null)
                setTemplatePicked(null)
                setContractForm(null)
              },
            }, [
              h('span', { key: 'label' }, stageLabel(stage)),
              hasValue ? h('span', {
                key: 'dot', 'data-pm-config-stage-dot': '1',
                style: { width: 5, height: 5, borderRadius: '50%', flex: 'none', background: active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)' },
              }) : null,
            ].filter(Boolean))
          }))
          const selectedStage = formStage ?? (ASSIGNABLE_STAGES.includes(configStage) ? configStage : 'EXECUTE')
          const selectedContract = asRecord(contracts[selectedStage])
          const selectedHasValue = contractHasValue(selectedContract)
          const editing = contractForm !== null && asText(contractForm.stage) === selectedStage
          const readTools = asArray(selectedContract.readTools).map(item => String(item))
          const writeTools = asArray(selectedContract.writeTools).map(item => String(item))
          const toolsSummary = readTools.length === 0 && writeTools.length === 0
            ? translate('pipeline.configContractToolsNone')
            : [
              readTools.length === 0 ? null : `${translate('pipeline.contractReadTools')}: ${readTools.join(', ')}`,
              writeTools.length === 0 ? null : `${translate('pipeline.contractWriteTools')}: ${writeTools.join(', ')}`,
            ].filter(Boolean).join(' · ')
          const contractValueRow = (key, labelKey) => {
            const value = asText(selectedContract[key])
            if (value === undefined || value === '') return null
            return h('div', { key: `value-${key}`, style: { display: 'flex', gap: 4, minWidth: 0, lineHeight: 1.4 } }, [
              h('span', { key: 'label', style: { ...captionStyle, flex: 'none', fontWeight: 600 } }, translate(labelKey)),
              h('span', { key: 'value', [`data-pm-config-contract-${key}`]: '1', style: { minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } }, value),
            ])
          }
          // The form renders only while editing; switching tabs drops stale input.
          const contractPanelChildren = [
            h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 } }, [
              h('span', { key: 'title', style: { ...captionStyle, fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                `${stageLabel(selectedStage)} · ${translate('pipeline.configContractPanel')}`),
              editing
                ? h('span', { key: 'editing', style: { ...captionStyle, fontSize: 9, color: 'var(--dsw-alias-brand-primary)', flex: 'none', whiteSpace: 'nowrap' } }, translate('pipeline.configContractEdit'))
                : h('button', {
                  key: 'edit', type: 'button', 'data-pm-config-contract-edit': selectedStage,
                  disabled: pipelineTerminated === true,
                  style: withDisabled({ ...buttonStyle, minHeight: 20, padding: '0 7px', fontSize: 10, flex: 'none' }, pipelineTerminated === true),
                  onClick: () => {
                    setPendingClear(null)
                    setContractForm(contractDraftFor(selectedStage))
                  },
                }, translate('pipeline.configContractEdit')),
            ]),
            ...(editing
              ? [renderContractForm(true)]
              : selectedHasValue
                ? [h('div', {
                  key: 'summary', 'data-pm-config-contract-summary': selectedStage,
                  style: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, fontSize: 10.5 },
                }, [
                  contractValueRow('input', 'pipeline.contractInput'),
                  contractValueRow('output', 'pipeline.contractOutput'),
                  contractValueRow('acceptance', 'pipeline.contractAcceptance'),
                  h('div', { key: 'tools-row', style: { display: 'flex', gap: 4, minWidth: 0, lineHeight: 1.4 } }, [
                    h('span', { key: 'label', style: { ...captionStyle, flex: 'none', fontWeight: 600 } }, translate('pipeline.templatePreviewTools')),
                    h('span', { key: 'value', 'data-pm-config-contract-tools': '1', style: { minWidth: 0, overflowWrap: 'anywhere' } }, toolsSummary),
                  ]),
                ])]
                : [h('span', { key: 'empty', 'data-pm-config-contract-empty': selectedStage, style: { ...captionStyle, opacity: 0.75 } }, translate('pipeline.configContractEmpty'))]),
          ]
          const presetConfirming = pendingClear === 'preset'
          return h('div', {
            key: 'config-detail', 'data-pm-config-detail': '1',
            style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11 },
          }, [
            renderUndoStrip(),
            summary,
            h('div', { key: 'goal-section', style: { display: 'flex', flexDirection: 'column', gap: 3, flex: 'none' } }, [
              h('span', { key: 'title', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.goal')),
              h('div', { key: 'row', style: { display: 'flex', gap: 4 } }, [
                h('input', {
                  key: 'goal', type: 'text', value: goalText, 'data-pm-config-goal': '1',
                  placeholder: translate('pipeline.noGoal'),
                  onChange: event => setGoalText(event.target.value),
                  style: { ...inputStyle, flex: 1, minWidth: 0, fontSize: 11 },
                }),
                h('button', {
                  key: 'save', type: 'button', 'data-pm-config-goal-save': '1',
                  disabled: goalText.trim() === '' || busy !== '',
                  style: withDisabled(buttonStyle, goalText.trim() === '' || busy !== ''),
                  onClick: () => pipelineAction('config-goal', 'set_goal', { text: goalText.trim() }, translate('pipeline.advanced')),
                }, translate('pipeline.save')),
              ]),
            ]),
            templates,
            h('div', { key: 'contracts', style: { display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 4, borderTop: '1px solid var(--dsw-alias-border-l1)', flex: 'none', minWidth: 0 } }, [
              h('span', { key: 'title', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.contract')),
              stageTabs,
              h('div', {
                key: 'contract-panel', 'data-pm-config-contract-panel': selectedStage,
                style: {
                  display: 'flex', flexDirection: 'column', gap: 4, padding: '5px 7px', minWidth: 0,
                  border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
                  background: 'var(--dsw-alias-bg-layer-1, transparent)',
                },
              }, contractPanelChildren),
            ]),
            h('div', { key: 'model-policy', style: { paddingTop: 4, borderTop: '1px solid var(--dsw-alias-border-l1)', flex: 'none' } }, [renderModelPolicyForm()]),
            h('div', { key: 'preset', style: { display: 'flex', flexDirection: 'column', gap: 3, paddingTop: 4, borderTop: '1px solid var(--dsw-alias-border-l1)', flex: 'none' } }, [
              h('span', { key: 'title', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.validatePreset')),
              h('div', { key: 'row', style: { display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' } }, [
                h('input', {
                  key: 'input', type: 'text', value: policyDraft, 'data-pm-config-preset': '1',
                  placeholder: preset ?? 'readonly',
                  onChange: event => setPolicyDraft(event.target.value),
                  style: { ...inputStyle, flex: '1 1 100px', minWidth: 0, fontSize: 11 },
                }),
                h('button', {
                  key: 'save', type: 'button', 'data-pm-config-preset-save': '1',
                  disabled: policyDraft.trim() === '' || busy !== '',
                  style: withDisabled(buttonStyle, policyDraft.trim() === '' || busy !== ''),
                  onClick: () => pipelineAction('config-preset', 'set_policy', { stage: 'VALIDATE', preset: policyDraft.trim() }, translate('pipeline.policySaved')),
                }, translate('pipeline.save')),
                presetConfirming
                  ? h('span', { key: 'clear-confirm', style: { display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none' } }, [
                    h('button', {
                      key: 'clear-cancel', type: 'button', 'data-pm-config-preset-clear-cancel': '1',
                      style: { ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 10 },
                      onClick: () => setPendingClear(null),
                    }, translate('pipeline.clearCancel')),
                    h('button', {
                      key: 'clear-confirm', type: 'button', 'data-pm-config-preset-clear-confirm': '1', disabled: busy !== '',
                      style: withDisabled({ ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 10, color: 'var(--dsw-alias-state-warn-primary)' }, busy !== ''),
                      onClick: async () => {
                        const previous = asText(asRecord(asRecord(pipeline.stagePolicies).VALIDATE).preset)
                        const ok = await pipelineAction('config-preset-clear', 'set_policy', { stage: 'VALIDATE', clear: true }, translate('pipeline.policyCleared'))
                        if (!ok) return
                        setPendingClear(null)
                        setPolicyDraft('')
                        if (previous !== undefined && previous !== '') {
                          setClearUndo({ kind: 'preset', label: translate('pipeline.configUndoPreset'), args: { stage: 'VALIDATE', preset: previous } })
                        }
                      },
                    }, translate('pipeline.clearConfirm')),
                  ])
                  : h('button', {
                    key: 'clear', type: 'button', 'data-pm-config-preset-clear': '1',
                    style: { ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 10, flex: 'none', background: 'transparent', border: '1px solid transparent', opacity: 0.78 },
                    onClick: () => setPendingClear('preset'),
                  }, translate('pipeline.clear')),
              ]),
              presetConfirming ? h('span', { key: 'clear-hint', 'data-pm-config-preset-clear-hint': '1', style: { ...captionStyle, fontSize: 10, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('pipeline.clearConfirmHint')) : null,
            ]),
          ])
        }

        /** Right slide-over inspector: deep-dive without leaving the five lanes. */
        function renderInspector() {
          if (inspector === null) return null
          const close = () => { setInspector(null); setContractForm(null) }
          const header = title => h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 8, flex: 'none' } }, [
            h('span', { key: 'title', style: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, title),
            h('button', {
              key: 'close', type: 'button', 'data-pm-inspector-close': '1',
              'aria-label': translate('pipeline.inspectorClose'),
              style: { ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 11, flex: 'none' },
              onClick: close,
            }, '✕'),
          ])
          const body = []
          if (inspector.kind === 'budget') {
            body.push(header(translate('pipeline.budgetTitle')))
            body.push(renderBudgetDetail())
          } else if (inspector.kind === 'config') {
            body.push(header(translate('pipeline.configTitle')))
            body.push(renderConfigDetail())
          } else if (inspector.kind === 'pipe') {
            body.push(header(translate('pipeline.pipeTitle')))
            body.push(h('div', {
              key: 'pipe-detail', 'data-pm-inspector-pipe': '1',
              style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' },
            }, [renderPipeStrip('detail')]))
          } else if (inspector.kind === 'contract') {
            body.push(header(`${translate('pipeline.contract')} · ${stageLabel(asText(inspector.stage) ?? 'EXECUTE')}`))
            body.push(renderUndoStrip())
            body.push(h('div', { key: 'form', style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } },
              contractForm === null ? [h('span', { key: 'hint', style: captionStyle }, translate('pipeline.contractHint'))] : [renderContractForm(true)]))
            return h('aside', {
              key: 'inspector', 'data-pm-inspector': 'contract',
              style: {
                position: 'absolute', top: 0, right: 0, bottom: 0, width: ['session', 'budget', 'config', 'pipe'].includes(inspector.kind) ? 520 : 460, maxWidth: '62%', zIndex: 45,
                display: 'flex', flexDirection: 'column', gap: 8, padding: 10, overflow: 'hidden',
                background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
                borderLeft: '1px solid var(--dsw-alias-border-l1)',
                boxShadow: '0 18px 48px rgba(0, 0, 0, 0.32)',
              },
            }, body)
          }
          if (inspector.kind === 'session') {
            const id = inspector.id
            const agent = agentById.get(id)
            const status = asRecord(agent?.status)
            const member = [...ASSIGNABLE_STAGES]
              .map(name => stageSessions(name).find(entry => entry.sessionId === id))
              .find(entry => entry !== undefined)
            const transcript = inspectorTranscript !== null && inspectorTranscript.sessionId === id ? inspectorTranscript : null
            const readOnly = transcriptReadOnly({
              live: transcript?.live,
              readOnly: transcript?.readOnly,
              memberLive: member?.live,
            })
            const rows = asArray(transcript?.rows)
            const fresh = Number(member?.freshTokens) || 0
            const cache = Number(member?.cacheReadTokens) || 0
            const cost = Number(member?.cost) || 0
            const displayName = memberLabelFor(id) || (asText(status.title) ?? asText(member?.title) ?? id)
            const lineage = memberLineageFor(id)
            const deliverySummary = deliverySummaryOf(member)
            body.push(header(displayName))
            body.push(h('div', { key: 'meta', style: { display: 'flex', flexDirection: 'column', gap: 2, ...captionStyle, flex: 'none' } }, [
              h('span', {
                key: 'member', 'data-pm-inspector-member-name': displayName,
                'data-pm-inspector-member-lineage': lineage,
                style: { fontWeight: 600 },
              }, `${displayName}${lineage === 'assigned' ? ` · ${translate('pipeline.lineageAssigned')}` : ''}`),
              h('span', { key: 'id', style: { fontFamily: 'var(--dsw-alias-font-family-mono, monospace)', overflowWrap: 'anywhere' } }, id),
              h('span', { key: 'state' }, `${translate('pipeline.inspectorState')}: ${asText(member?.state) ?? asText(status.lane) ?? 'unknown'}`),
              h('span', { key: 'model' }, `${translate('pipeline.inspectorModel')}: ${asText(status.model) ?? asText(asRecord(member).model) ?? '—'}`),
              h('span', { key: 'cwd' }, `${translate('pipeline.inspectorCwd')}: ${asText(status.cwd) ?? '—'}`),
              h('span', { key: 'meters' }, `${translate('pipeline.inspectorMeters')}: ${formatTokens(Number(member?.tokens) || fresh + cache)} tok · ${Number(member?.toolCalls) || 0} calls · ${formatTokens(fresh)} fresh · ${formatTokens(cache)} cached · ${cost.toFixed(4)} ${asText(member?.currency) ?? 'USD'}${member?.costIncomplete === true ? ' *' : ''}`),
              h('span', {
                key: 'mode', 'data-pm-inspector-readonly': readOnly ? '1' : '0',
                style: readOnly ? { color: 'var(--dsw-alias-state-warn-primary)' } : { color: 'var(--dsw-alias-state-success-primary)' },
              }, readOnly ? translate('pipeline.inspectorReadOnly') : translate('pipeline.inspectorLive')),
            ]))
            body.push(deliverySummary === ''
              ? null
              : h('div', {
                key: 'delivery', 'data-pm-inspector-delivery': '1', title: deliverySummary,
                style: {
                  ...captionStyle, flex: 'none', padding: '3px 6px', lineHeight: 1.4,
                  border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)',
                  maxHeight: 48, overflow: 'hidden', whiteSpace: 'normal', overflowWrap: 'anywhere', opacity: 0.9,
                },
              }, `${translate('pipeline.deliverySummaryLabel')}: ${deliverySummary}`))
            body.push(h('div', { key: 'actions', style: { display: 'flex', gap: 4, flexWrap: 'wrap', flex: 'none' } }, [
              h('button', {
                key: 'open', type: 'button', 'data-pm-inspector-open': id,
                style: { ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 11 },
                onClick: () => { focusAgent(agent ?? { id }); close() },
              }, translate('pipeline.cardInspect')),
              h('button', {
                key: 'full', type: 'button', 'data-pm-inspector-full': id,
                title: translate('pipeline.inspectorOpenSession'),
                style: { ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 11 },
                onClick: () => { open(id); close() },
              }, translate('pipeline.inspectorOpenSession')),
              h('button', {
                key: 'refresh', type: 'button', 'data-pm-inspector-refresh': id,
                disabled: transcript?.loading === true,
                style: withDisabled({ ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 11 }, transcript?.loading === true),
                onClick: () => { fetchInspectorTranscript(id, undefined, 'replace').catch(() => {}) },
              }, translate('pipeline.inspectorRefresh')),
              member?.stage === undefined || member.stage === 'ORCHESTRATE'
                ? null
                : h('button', {
                  key: 'release', type: 'button', 'data-pm-inspector-release': id,
                  style: { ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 11 },
                  onClick: () => stageAction(`release-${id}`, member.stage, 'release', { sessionId: id }, translate('pipeline.released')),
                }, translate('pipeline.release')),
            ].filter(Boolean)))
            body.push(readOnly
              ? h('div', {
                key: 'readonly', 'data-pm-inspector-readonly-banner': '1',
                style: { ...captionStyle, flex: 'none', padding: '3px 6px', border: '1px dashed var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)', opacity: 0.85 },
              }, translate('pipeline.inspectorReadOnlyHint'))
              : h('div', { key: 'prompt', style: { display: 'flex', gap: 4, flex: 'none' } }, [
                h('input', {
                  key: 'input', type: 'text', value: inspectorPrompt,
                  'data-pm-inspector-prompt': '1',
                  placeholder: translate('pipeline.inspectorPromptHint'),
                  onChange: event => setInspectorPrompt(event.target.value),
                  onKeyDown: event => { if (event.key === 'Enter') sendInspectorPrompt(id) },
                  style: { ...inputStyle, flex: 1, fontSize: 11 },
                }),
                h('button', {
                  key: 'send', type: 'button', 'data-pm-inspector-send': id,
                  disabled: inspectorPrompt.trim() === '' || busy !== '',
                  style: withDisabled(primaryButtonStyle, inspectorPrompt.trim() === '' || busy !== ''),
                  onClick: () => sendInspectorPrompt(id),
                }, translate('pipeline.inspectorSend')),
              ]))
            body.push(h('div', {
              key: 'transcript', 'data-pm-inspector-transcript': id, 'data-pm-inspector-timeline': '1',
              style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 3 },
            }, [
              transcript?.hasMore === true
                ? h('button', {
                  key: 'older', type: 'button', 'data-pm-inspector-older': '1',
                  disabled: transcript?.loading === true || transcript?.nextBefore === null,
                  style: withDisabled({ ...buttonStyle, minHeight: 20, padding: '0 7px', fontSize: 10, flex: 'none', alignSelf: 'flex-start' },
                    transcript?.loading === true || transcript?.nextBefore === null),
                  onClick: () => { fetchInspectorTranscript(id, transcript?.nextBefore, 'older').catch(() => {}) },
                }, translate('pipeline.inspectorLoadOlder'))
                : null,
              transcript?.error !== null && transcript?.error !== undefined
                ? h('span', { key: 'error', 'data-pm-inspector-error': '1', style: { ...captionStyle, color: 'var(--dsw-alias-state-error-primary)' } }, transcript.error)
                : null,
              transcript?.loading === true && rows.length === 0
                ? h('span', { key: 'loading', 'data-pm-inspector-loading': '1', style: captionStyle }, translate('pipeline.inspectorLoading'))
                : null,
              transcript !== null && transcript?.loading !== true && rows.length === 0 && transcript?.error === null
                ? h('span', { key: 'empty', style: captionStyle }, translate('pipeline.inspectorNoEvents'))
                : null,
              ...rows.map((row, index) => renderTranscriptRow(row, index)),
            ]))
          } else if (inspector.kind === 'artifact') {
            const artifact = artifactRows.find(entry => asText(entry.id) === inspector.id)
            const artifactId = inspector.id
            const state = asText(artifact?.state) ?? 'draft'
            const version = Number(artifact?.version) || 0
            const preview = (asText(artifact?.content) ?? asText(artifact?.preview) ?? '').trim()
            body.push(header(`${asText(artifact?.title) ?? artifactId} · v${version}`))
            body.push(h('div', { key: 'meta', style: { ...captionStyle, flex: 'none' } },
              `${state} · ${artifactId}`))
            body.push(h('div', { key: 'actions', style: { display: 'flex', gap: 4, flexWrap: 'wrap', flex: 'none' } }, [
              state === 'committed' ? null : h('button', {
                key: 'edit', type: 'button', 'data-pm-inspector-artifact-edit': artifactId,
                style: { ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 11 },
                onClick: () => setArtifactForm({ mode: 'edit', artifactId, title: asText(artifact?.title) ?? artifactId, content: asText(artifact?.content) ?? '' }),
              }, translate('pipeline.edit')),
              state === 'committed' ? null : h('button', {
                key: 'commit', type: 'button', 'data-pm-inspector-artifact-commit': artifactId,
                style: { ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 11 },
                onClick: () => invoke(`commit-${artifactId}`, `pm://dsh/artifact/${encodeURIComponent(`${pipelineRoot}:${artifactId}`)}`, 'commit', {}, translate('pipeline.committed')),
              }, translate('pipeline.commit')),
            ].filter(Boolean)))
            body.push(h('div', {
              key: 'content', 'data-pm-inspector-artifact': artifactId,
              style: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 },
            }, [
              h('div', { key: 'label', style: { ...captionStyle, fontWeight: 600 } }, translate('pipeline.inspectorContent')),
              h('div', { key: 'preview', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, preview === '' ? translate('pipeline.inspectorNoContent') : preview),
            ]))
          } else if (inspector.kind === 'tool') {
            const call = asRecord(inspector.call)
            body.push(header(`${asText(call.toolName) ?? 'tool'} · ${asText(call.sessionId) ?? ''}`))
            body.push(h('div', { key: 'meta', style: { display: 'flex', flexDirection: 'column', gap: 3, ...captionStyle, flex: 'none' } }, [
              h('span', { key: 'session' }, `${translate('pipeline.inspectorSession')}: ${asText(call.sessionId) ?? '—'}`),
              h('span', { key: 'phase' }, `${translate('pipeline.inspectorPhase')}: ${asText(call.phase) ?? '—'}`),
              h('span', { key: 'age' }, `${translate('pipeline.inspectorAge')}: ${waitingAge(call.at)}`),
              h('span', { key: 'call' }, `callId: ${asText(call.callId) ?? '—'}`),
              h('span', { key: 'note', style: { opacity: 0.75 } }, translate('pipeline.inspectorRedacted')),
            ]))
            body.push(h('div', { key: 'actions', style: { display: 'flex', gap: 4, flex: 'none' } }, [
              h('button', {
                key: 'session', type: 'button', 'data-pm-inspector-tool-session': asText(call.sessionId) ?? '',
                style: { ...buttonStyle, minHeight: 22, padding: '0 7px', fontSize: 11 },
                onClick: () => setInspector({ kind: 'session', id: asText(call.sessionId) ?? '' }),
              }, translate('pipeline.inspectorOpenSession')),
            ]))
          }
          return h('aside', {
            key: 'inspector', 'data-pm-inspector': inspector.kind,
            style: {
              position: 'absolute', top: 0, right: 0, bottom: 0, width: ['session', 'budget', 'config', 'pipe'].includes(inspector.kind) ? 520 : 460, maxWidth: '62%', zIndex: 45,
              display: 'flex', flexDirection: 'column', gap: 8, padding: 10, overflow: 'hidden',
              background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, white))',
              borderLeft: '1px solid var(--dsw-alias-border-l1)',
              boxShadow: '0 18px 48px rgba(0, 0, 0, 0.32)',
            },
          }, body)
        }

        function sendInspectorPrompt(sessionId) {
          const text = inspectorPrompt.trim()
          if (text === '' || sessionId === '') return
          setInspectorPrompt('')
          invoke(`inspector-prompt-${sessionId}`, `pm://dsh/session/${encodeURIComponent(sessionId)}`, 'prompt', { text, mode: 'queue' }, translate('pipeline.inspectorSent'))
        }

        function renderCard(agent, index = 0, stage) {
          const id = asText(agent.id) ?? ''
          const arrivedCards = new Set(motionEvents
            .filter(event => asText(asRecord(event).kind) === 'dispatch' && asText(asRecord(event).target) === id)
            .map(() => id))
          const bouncedCards = new Set(motionEvents
            .filter(event => asText(asRecord(event).kind) === 'pipe-deliver')
            .flatMap(event => stageSessions(asText(asRecord(event).to) ?? '').map(entry => entry.sessionId)))
          const bounce = bouncedCards.has(id)
          const status = asRecord(agent.status)
          // `lane` stays the agent's run lane (dot colour, RUN pulse); the
          // pipeline stage is a separate label carried by the card. A session
          // the pipeline knows is retired (member live:false) is idle even when
          // the Host's agent projection still says RUN.
          const pipelineMember = [...ASSIGNABLE_STAGES]
            .map(name => stageSessions(name).find(entry => entry.sessionId === id))
            .find(entry => entry !== undefined)
          const lane = pipelineMember?.live === false ? 'IDLE' : laneOf(agent)
          const stageAttr = stage ?? lane
          const rawTitle = asText(status.title) ?? id
          const memberMeta = asRecord(pipelineMember?.memberMeta ?? {})
          const memberSeq = Number(pipelineMember?.memberSeq ?? pipelineMember?.memberMeta?.spawnSeq) || index + 1
          const titleStage = stage ?? stageOfSession(id) ?? stageAttr
          const cleanRaw = sanitizeAgentTitle(rawTitle)
          const titleSiblings = ASSIGNABLE_STAGES.includes(titleStage) ? stageSessions(titleStage) : []
          const duplicateTitle = cleanRaw !== '' && titleSiblings.filter(entry => sanitizeAgentTitle(entry.title) === cleanRaw).length > 1
          const title = semanticMemberTitle({
            rawTitle, id, index, memberMeta, stage: titleStage, seq: memberSeq, duplicate: duplicateTitle,
          })
          const stateKey = memberStateKey(pipelineMember, lane)
          const stateText = translate(`pipeline.memberState.${stateKey}`)
          const memberLineage = memberLineageFor(id)
          const deliverySummary = deliverySummaryOf(pipelineMember)
          const modelRoute = asText(pipelineMember?.model) ?? asText(status.model)
          const modelShort = shortModelName(modelRoute)
          const modelEffort = asText(asRecord(pipelineMember?.modelInfo ?? status.modelInfo).reasoningEffort)
          const modelAssignment = asRecord(pipelineMember?.modelAssignment)
          const assignmentSource = asText(modelAssignment.source)
          const assignmentRole = asText(modelAssignment.role)
          const assignmentDetail = requirementSummaryText(asRecord(modelAssignment.requirements))
          const assignmentSourceText = routeSourceLabel(assignmentSource)
          const assignmentRequirementText = assignmentDetail === '' ? translate('pipeline.modelPolicyFrozenEmpty') : assignmentDetail
          const hasModelAssignment = assignmentSource !== undefined
          const subagent = status.origin === 'subagent'
          const queue = asRecord(status.queue)
          // A request decided here disappears at once; the next poll would
          // otherwise keep it on screen for up to 2s after the decision.
          const pending = pendingOf(agent).filter(approval => asRecord(resolved)[asText(approval.id) ?? ''] !== true)
          // The model appears exactly once, in the compact stats line. This
          // secondary meta line keeps only low-frequency context.
          const meta = [
            Number(queue.nextTurn) > 0 ? translate('tools.queued', { count: Number(queue.nextTurn) }) : undefined,
            Number(queue.nextStep) > 0 ? translate('tools.steering', { count: Number(queue.nextStep) }) : undefined,
          ].filter(Boolean).join(' · ')
          // The lane poll carries the bridged event ring, so every card can show
          // its own live activity without an extra request.
          const rows = timelineRows(eventsOfSession(asArray(asRecord(lanes.value).events), id))
          const timelineOpen = timeline !== null && timeline.sessionId === id
          const focusedCard = focused === id
          // IDLE cards stay quiet; RUN/APPROVE cards surface what is happening
          // now. APPROVE says what it is blocked on instead of the last event.
          const waitingEntry = pending.find(entry => asText(entry.askedAt) !== undefined) ?? pending[0]
          const activity = lane === 'IDLE'
            ? null
            : renderActivity(rows, pending.length === 0 ? undefined : waitingAge(waitingEntry?.askedAt))

          return h('article', {
            key: id,
            'data-pm-lane-card': stageAttr,
            'data-pm-stage-card': stageAttr,
            'data-pm-stage': stage,
            'data-pm-session': id,
            'data-pm-card-focused': focusedCard ? 'true' : undefined,
            'data-pm-card-open': timelineOpen ? 'true' : undefined,
            onClick: event => {
              // Clicks on the card's own controls keep their meaning.
              const target = event?.target
              if (target !== undefined && target !== null && typeof target.closest === 'function'
                && target.closest('button, input, textarea, select, [data-pm-approval]') !== null) return
              // Clicking a member opens/switches the transcript drawer while the
              // five lanes remain visible. It must not also slide up the bottom
              // dock: the dock is opened explicitly from the inspector/action.
              setInspector({ kind: 'session', id })
              setNavOpen(false)
              setSettingsOpen(false)
              if (dock !== null) blurDock()
            },
            ref: node => registerCard(id, node),
            tabIndex: 0,
            onKeyDown: event => {
              if (event?.key !== 'Enter' && event?.key !== ' ') return
              if (typeof event.preventDefault === 'function') event.preventDefault()
              setInspector({ kind: 'session', id })
              if (dock !== null) blurDock()
            },
            'data-pm-card-retired': pipelineMember?.live === false ? '1' : undefined,
            'data-pm-card-lineage': memberLineage,
            'data-pm-card-port-left': id,
            'data-pm-card-port-right': id,
            'data-pm-card-running': lane === 'RUN' ? '1' : undefined,
            'data-pm-xray': xraySession !== null && xraySession !== id ? 'dim' : undefined,
            onMouseEnter: () => enterXray(id),
            onMouseLeave: () => leaveXray(),
            className: `pmv2-card ${pipelineMember?.live === false ? 'pmv2-card-retired' : 'pmv2-card-active'}${lane === 'RUN' ? ' pmv2-card-running' : ''}${focusedCard ? ' pmv2-card-focused' : ''}${arrivedCards.has(id) ? ' pmv2-card-arrive' : ''}${bouncedCards.has(id) ? ' pmv2-card-bounce' : ''}${feedback !== null && feedback.key === id && feedback.error !== true ? ' pmv2-card-flash' : ''}`,
            style: {
              ...laneCardStyle,
              position: 'relative',
              cursor: 'pointer',
              animationDelay: `${Math.min(Number(index), 6) * 24}ms`,
              ...(pipelineMember?.live === false
                ? { borderStyle: 'dashed', opacity: 0.62, background: 'transparent' }
                : {}),
            },
          }, [
            h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } }, [
              h('span', {
                key: 'port-left', 'data-port-key': `card-left:${id}`, 'data-port-edge': 'left', 'aria-hidden': 'true',
                style: { position: 'absolute', left: -1, top: '50%', width: 2, height: 2, borderRadius: 999, background: 'var(--dsw-alias-border-l1)' },
              }),
              h('span', {
                key: 'dot',
                'data-pm-card-lane': lane,
                className: lane === 'RUN' ? 'pmv2-dot-run' : lane === 'APPROVE' ? 'pmv2-dot-waiting' : undefined,
                style: { width: 8, height: 8, borderRadius: 999, background: LANE_COLORS[lane], flex: 'none' },
              }),
              h('span', {
                key: 'seq', 'data-pm-card-seq': `#${memberSeq}`,
                style: { ...captionStyle, ...TABULAR, flex: 'none', opacity: 0.65 },
              }, `#${memberSeq}`),
              h('span', {
                key: 'title', title: rawTitle, className: 'pmv2-card-title',
                style: {
                  fontSize: 13, fontWeight: 600, minWidth: 0, flex: '1 1 auto',
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                },
              }, title),
              modelShort === undefined || modelShort === ''
                ? null
                : h('span', {
                  key: 'model', 'data-pm-card-model': modelShort,
                  title: [modelRoute, modelEffort === undefined ? undefined : `effort ${modelEffort}`].filter(Boolean).join(' · '),
                  style: {
                    ...captionStyle, ...TABULAR, flex: '0 0 auto', maxWidth: 72,
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)',
                    padding: '0 4px', fontSize: 9, opacity: 0.85,
                  },
                }, modelShort),
              h('span', {
                key: 'lineage', 'data-pm-card-lineage-badge': memberLineage,
                title: translate(memberLineage === 'assigned' ? 'pipeline.lineageAssignedHint' : 'pipeline.lineageChildHint'),
                style: {
                  ...captionStyle, flex: '0 0 auto', maxWidth: 34, overflow: 'hidden', textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap', fontSize: 8, opacity: 0.8, padding: '0 3px',
                  border: `1px ${memberLineage === 'assigned' ? 'dashed' : 'solid'} var(--dsw-alias-border-l1)`,
                  borderRadius: 'var(--dsw-radius-sm)',
                },
              }, translate(memberLineage === 'assigned' ? 'pipeline.lineageAssigned' : 'pipeline.lineageChild')),
              h('span', {
                key: 'state', 'data-pm-card-state': stateKey, 'data-pm-card-live': pipelineMember?.live === false ? 'false' : 'true',
                title: subagent ? translate('tools.subagent') : translate(`pipeline.memberState.${stateKey}`),
                style: {
                  ...captionStyle, ...TABULAR, flex: '0 0 auto', whiteSpace: 'nowrap',
                  maxWidth: 76, overflow: 'hidden', textOverflow: 'ellipsis',
                  opacity: stateKey === 'retired' ? 0.6 : 0.85,
                  padding: '0 5px', borderRadius: 999,
                  border: '1px solid var(--dsw-alias-border-l1)',
                  color: stateKey === 'retired' ? 'var(--dsw-alias-label-secondary)'
                    : stateKey === 'running' ? 'var(--dsw-alias-brand-primary)'
                      : stateKey === 'waiting' ? 'var(--dsw-alias-state-warn-primary)' : undefined,
                },
              }, stateText),
              h('span', {
                key: 'port-right', 'data-port-key': `card-right:${id}`, 'data-port-edge': 'right', 'aria-hidden': 'true',
                style: { position: 'absolute', right: -1, top: '50%', width: 2, height: 2, borderRadius: 999, background: 'var(--dsw-alias-border-l1)' },
              }),
            ].filter(Boolean)),
            hasModelAssignment
              ? h('div', {
                key: 'requirement', 'data-pm-card-requirement': assignmentDetail, 'data-pm-card-model-source': assignmentSource,
                'data-pm-card-model-role': assignmentRole ?? '',
                title: translate('pipeline.cardRequirementHint', { detail: assignmentRequirementText, source: assignmentSourceText }),
                style: {
                  ...captionStyle, fontSize: 9, opacity: 0.72, display: 'flex', alignItems: 'baseline', gap: 4,
                  minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap',
                },
              }, h('span', { key: 'text', style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } },
                `${translate('pipeline.cardRequirement')} ${assignmentRequirementText} → ${assignmentSourceText}${assignmentRole !== undefined && assignmentRole !== 'default' ? ` (${assignmentRole})` : ''}`))
              : null,
            meta === '' ? null : h('div', { key: 'meta', style: { ...captionStyle, fontSize: 11, opacity: 0.55, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, meta),
            timelineOpen && deliverySummary !== ''
              ? h('div', {
                key: 'delivery-summary', 'data-pm-card-delivery-summary': '1',
                title: deliverySummary,
                style: {
                  ...captionStyle, fontSize: 10, lineHeight: 1.35, opacity: 0.78, flex: 'none',
                  display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                  overflow: 'hidden', whiteSpace: 'normal', overflowWrap: 'anywhere',
                  padding: '2px 5px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)',
                },
              }, `${translate('pipeline.deliverySummaryLabel')}: ${deliverySummary}`)
              : null,
            (() => {
              const retired = pipelineMember?.live === false
              const tokens = Number(pipelineMember?.tokens) || 0
              const toolCalls = Number(pipelineMember?.toolCalls) || 0
              const lastRun = asRecord(pipelineMember?.lastRun)
              const lastRunAt = Number(lastRun.at)
              const hasLastRun = Number.isFinite(lastRunAt)
              const memberFresh = Number(pipelineMember?.freshTokens) || 0
              const memberCache = Number(pipelineMember?.cacheReadTokens) || 0
              const memberCost = Number(pipelineMember?.cost) || 0
              const memberCostIncomplete = pipelineMember?.costIncomplete === true
              const memberAllUnpriced = memberCostIncomplete && Number(pipelineMember?.pricedRoutes) === 0 && Number(pipelineMember?.unpricedRoutes) > 0
              const statsCost = hasLastRun
                ? (Number(lastRun.cost) > 0 || lastRun.costIncomplete === true
                  ? cardCostLabel(
                    lastRun.cost,
                    lastRun.currency,
                    lastRun.costIncomplete === true,
                    lastRun.costIncomplete === true && Number(lastRun.pricedRoutes) === 0 && Number(lastRun.unpricedRoutes) > 0,
                  )
                  : undefined)
                : (memberCost > 0 || memberCostIncomplete
                  ? cardCostLabel(memberCost, pipelineMember?.currency, memberCostIncomplete, memberAllUnpriced)
                  : undefined)
              const statsParts = hasLastRun
                ? [
                  translate('pipeline.thisRound'),
                  Number(lastRun.toolCalls) > 0 ? translate('pipeline.cardDigestTools', { count: Number(lastRun.toolCalls) }) : undefined,
                  Number(lastRun.freshTokens ?? lastRun.tokens) > 0
                    ? translate('pipeline.budgetFreshNoCap', { used: formatTokens(Number(lastRun.freshTokens ?? lastRun.tokens)) })
                    : undefined,
                  Number(lastRun.cacheReadTokens) > 0
                    ? translate('pipeline.budgetCacheRead', { tokens: formatTokens(Number(lastRun.cacheReadTokens)) })
                    : undefined,
                ].filter(Boolean)
                : [
                  (memberFresh > 0 || memberCache > 0)
                    ? (memberFresh > 0 ? translate('pipeline.budgetFreshNoCap', { used: formatTokens(memberFresh) }) : undefined)
                    : tokens > 0 ? translate('pipeline.cardTokens', { tokens: formatTokens(tokens) }) : undefined,
                  memberFresh > 0 && memberCache > 0
                    ? translate('pipeline.budgetCacheRead', { tokens: formatTokens(memberCache) })
                    : undefined,
                  toolCalls > 0 ? translate('pipeline.cardCalls', { count: toolCalls }) : undefined,
                ].filter(Boolean)
              const statsSummary = [...statsParts, statsCost].filter(Boolean).join(' · ')
              const statsText = statsParts.join(' · ')
              const statsAge = hasLastRun ? waitingAge(lastRunAt) : ''
              return h('div', {
                key: 'stats', 'data-pm-card-stats': retired ? 'retired' : 'live',
                'data-pm-card-digest': hasLastRun ? `${statsSummary}${statsAge === '' ? '' : ` · ${statsAge}`}` : undefined,
                // Full route + effort survive as the tooltip; the visible line
                // keeps the compact model name exactly once.
                title: [modelRoute, modelEffort === undefined ? undefined : `effort ${modelEffort}`, hasLastRun ? asText(lastRun.text) : undefined].filter(Boolean).join(' · '),
                className: 'pmv2-tabular',
                style: { ...captionStyle, opacity: retired ? 0.8 : 1, display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, overflow: 'hidden' },
              }, [
                h('span', { key: 'text', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, statsText),
                statsCost === undefined ? null : h('span', {
                  key: 'cost', 'data-pm-card-cost': statsCost,
                  title: statsCost,
                  className: 'pmv2-tabular',
                  style: { flex: 'none', whiteSpace: 'nowrap', overflow: 'visible', opacity: 0.9, paddingLeft: 2 },
                }, statsCost),
                statsAge === '' ? null : h('span', {
                  key: 'age', 'data-pm-card-age': statsAge,
                  style: { flex: 'none', whiteSpace: 'nowrap', opacity: 0.7, paddingLeft: 2 },
                }, statsAge),
                h('span', {
                  key: 'actions', className: 'pmv2-card-actions',
                  style: { display: 'inline-flex', gap: 3, flex: 'none' },
                }, [
                  h('button', {
                    key: 'inspect', type: 'button', 'data-pm-card-inspect': id,
                    title: translate('pipeline.cardInspect'),
                    style: { ...buttonStyle, minHeight: 16, padding: '0 4px', fontSize: 9 },
                    onClick: event => {
                      if (typeof event?.stopPropagation === 'function') event.stopPropagation()
                      setInspector({ kind: 'session', id })
                    },
                  }, '↗'),
                  stage !== undefined && stage !== 'ORCHESTRATE'
                    ? h('button', {
                      key: 'remove', type: 'button', 'data-pm-card-remove': id,
                      title: translate('pipeline.release'),
                      style: { ...buttonStyle, minHeight: 16, padding: '0 4px', fontSize: 9 },
                      onClick: event => {
                        if (typeof event?.stopPropagation === 'function') event.stopPropagation()
                        stageAction(`release-${id}`, stage, 'release', { sessionId: id }, translate('pipeline.released'))
                      },
                    }, '−')
                    : null,
                ].filter(Boolean)),
              ])
            })(),
            stage === 'ORCHESTRATE' && id === pipelineRoot
              && pipeline.lastAdvancedAt !== null && pipeline.lastAdvancedAt !== undefined
              && Number.isFinite(Number(pipeline.lastAdvancedAt))
              ? h('div', {
                key: 'advance', 'data-pm-stage-last-advance': String(pipeline.lastAdvancedAt),
                style: { ...captionStyle, marginTop: 2 },
              }, translate('pipeline.lastAdvance', { age: waitingAge(pipeline.lastAdvancedAt) }))
              : null,
            activity,
            // Pending decisions live in the HUMAN stage, not on each card.
            timelineOpen ? renderWaterfall(rows) : null,
          ].filter(Boolean))
        }

        const allAgents = asArray(asRecord(lanes.value).items)
        const sessionEvents = asArray(asRecord(lanes.value).events)
        const archivedCount = allAgents.filter(archivedOf).length
        const visibleAgents = allAgents.filter(agent => archivedOf(agent) === false)
        const agentById = new Map(visibleAgents.map(agent => [asText(agent.id) ?? '', agent]))

        // ── pipeline selection ────────────────────────────────────────────
        // The panel is the five-stage pipeline of the on-screen session (or the
        // first live pipeline when nothing is on screen). An older host without
        // the pipeline provider still renders by synthesizing the stages from
        // the live agents, so the panel never goes blank mid-upgrade.
        const onScreen = onScreenSession(ctx)
        const pipelineStatuses = asArray(asRecord(lanes.value).pipelines)
        const humanAttention = pipelineStatuses.some(entry => {
          const pipelineRecord = asRecord(entry) ?? {}
          if (pipelineRecord.terminated === true) return false
          const health = asRecord(pipelineRecord.health) ?? {}
          const stages = asRecord(pipelineRecord.stages) ?? {}
          const human = asRecord(stages.HUMAN) ?? {}
          const pending = asArray(human.pending)
          return pending.length > 0 || asText(health.state) === 'blocked'
        })
        ReactRef.useEffect(() => {
          if (typeof document === 'undefined') return undefined
          if (humanAttention !== true) return undefined
          const original = String(document.title ?? '')
          let on = false
          const timer = setInterval(() => {
            on = !on
            document.title = on ? `● ${original}` : original
          }, 1200)
          try {
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              new Notification(translate('pipeline.notifyTitle'), { body: translate('pipeline.notifyBody') })
            }
          } catch { /* notification is best effort */ }
          return () => { clearInterval(timer); document.title = original }
        }, [humanAttention])
        // Workspace split: group pipelines by their workspace registration so the
        // panel can be read one workspace at a time. Pipelines without a
        // workspace fall into the unassigned group.
        const workspaceIdOf = entry => asText(asRecord(entry).workspaceId) ?? ''
        const workspaceTitleOf = entry => asText(asRecord(entry).workspaceTitle) ?? translate('pipeline.workspaceUnassigned')
        const workspaceGroups = (() => {
          const groups = new Map()
          for (const entry of pipelineStatuses) {
            const id = workspaceIdOf(entry)
            if (!groups.has(id)) {
              groups.set(id, {
                id,
                title: workspaceTitleOf(entry),
                path: asText(asRecord(entry).workspacePath) ?? null,
                order: Number(asRecord(entry).workspaceOrder) || 0,
                pipelines: [],
              })
            }
            groups.get(id).pipelines.push(entry)
          }
          return [...groups.values()].sort((left, right) => (left.order - right.order) || left.title.localeCompare(right.title))
        })()
        const workspaceFilterMatches = entry => {
          if (workspaceFilter === '') return true
          const id = workspaceIdOf(entry)
          return workspaceFilter === 'unassigned' ? id === '' : id === workspaceFilter
        }
        const visiblePipelineStatuses = pipelineStatuses.filter(workspaceFilterMatches)
        const activePipeline = visiblePipelineStatuses.find(entry => asText(entry.rootSessionId) === onScreen)
          ?? visiblePipelineStatuses.find(entry => asRecord(entry).terminated !== true)
          ?? visiblePipelineStatuses[0]
        // A root override only survives while its pipeline is visible in the
        // selected workspace; switching workspaces falls back to the first one.
        // A board drill-down is the exception: keep the task's own root even if
        // that pipeline is archived, so Child B does not open Child A.
        const drilledRoot = asText(initialRoot)
        const overrideVisible = rootOverride !== null
          && (visiblePipelineStatuses.some(entry => asText(entry.rootSessionId) === rootOverride)
            || (drilledRoot !== undefined && rootOverride === drilledRoot))
        const pipelineRoot = overrideVisible
          ? rootOverride
          : asText(activePipeline?.rootSessionId)
          ?? onScreen
          ?? (asText(asRecord(visibleAgents.find(agent => asRecord(agent.status).origin !== 'subagent') ?? visibleAgents[0]).id) ?? '')
        const pipelineWorkspace = workspaceGroups.find(group => group.id === workspaceIdOf(activePipeline)) ?? null
        // Addressable stage objects (dsh/stage) are the authoritative view of
        // each lane when the host exposes them; the pipeline snapshot stays the
        // source for member cards and as a fallback on older hosts.
        const stageObjectRows = asArray(asRecord(lanes.value).stages)
          .filter(entry => asText(asRecord(entry).rootSessionId) === pipelineRoot)
        const stageObjectOf = stage => stageObjectRows.find(entry => asText(asRecord(entry).stage) === stage)
        const pipeStatus = asArray(asRecord(lanes.value).pipes)
          .find(entry => asText(asRecord(entry).rootSessionId) === pipelineRoot)
        const artifactRows = asArray(asRecord(lanes.value).artifacts)
          .filter(entry => asText(entry.rootSessionId) === pipelineRoot)
        /** Synthesized stages for a host that does not expose `dsh/pipeline`. */
        const synthesizeStages = () => {
          const root = visibleAgents.find(agent => asText(agent.id) === pipelineRoot)
          const others = visibleAgents.filter(agent => agent !== root)
          const sessionsOf = list => list.map(agent => ({
            sessionId: asText(agent.id) ?? '',
            title: asText(asRecord(agent.status).title) ?? asText(agent.id) ?? '',
            state: asText(asRecord(agent.status).lane) === 'APPROVE' ? 'waiting'
              : asText(asRecord(agent.status).lane) === 'RUN' ? 'running' : 'idle',
            origin: asText(asRecord(asRecord(agent).status).origin) ?? 'root',
          }))
          return {
            rootSessionId: pipelineRoot,
            goal: undefined,
            budget: {},
            terminated: false,
            stages: {
              ORCHESTRATE: { state: asText(asRecord(root?.status).lane) === 'RUN' ? 'running' : 'idle', sessions: root === undefined ? [] : sessionsOf([root]) },
              EXECUTE: { state: others.some(agent => asText(asRecord(agent.status).lane) === 'RUN') ? 'running' : 'idle', sessions: sessionsOf(others) },
              TOOLS: { state: 'idle', active: [], servers: [] },
              VALIDATE: { state: 'idle', sessions: [] },
              HUMAN: { state: 'idle', pending: [], artifacts: [] },
            },
          }
        }
        const selectedPipeline = pipelineStatuses.find(entry => asText(entry.rootSessionId) === pipelineRoot)
          ?? (drilledRoot !== undefined && pipelineRoot === drilledRoot ? undefined : activePipeline)
        const pipeline = selectedPipeline ?? synthesizeStages()
        const stageStatus = asRecord(pipeline.stages)
        /** Sessions pinned to one stage, joined with their live agent status. */
        const stageSessions = (stage) => {
          const list = asArray(asRecord(stageStatus[stage]).sessions)
          return list.map(entry => {
            const sessionId = asText(asRecord(entry).sessionId) ?? asText(entry.id) ?? ''
            return {
              sessionId,
              title: asText(asRecord(entry).title) ?? asText(asRecord(agentById.get(sessionId)?.status).title) ?? sessionId,
              state: asText(asRecord(entry).state) ?? 'idle',
              origin: asText(asRecord(entry).origin),
              live: asRecord(entry).live === false ? false : undefined,
              tokens: Number(asRecord(entry).tokens) || 0,
              freshTokens: Number(asRecord(entry).freshTokens) || 0,
              cacheReadTokens: Number(asRecord(entry).cacheReadTokens) || 0,
              cacheWriteTokens: Number(asRecord(entry).cacheWriteTokens) || 0,
              reasoningTokens: Number(asRecord(entry).reasoningTokens) || 0,
              cost: Number(asRecord(entry).cost) || 0,
              costIncomplete: asRecord(entry).costIncomplete === true,
              pricedRoutes: Number(asRecord(entry).pricedRoutes) || 0,
              unpricedRoutes: Number(asRecord(entry).unpricedRoutes) || 0,
              currency: asText(asRecord(entry).currency),
              toolCalls: Number(asRecord(entry).toolCalls) || 0,
              model: asText(asRecord(entry).model),
              modelInfo: asRecord(entry).modelInfo ?? null,
              modelAssignment: asRecord(asRecord(entry).modelAssignment),
              lastRun: asRecord(entry).lastRun ?? null,
              memberMeta: asRecord(entry).memberMeta ?? null,
              memberSeq: Number(asRecord(entry).memberSeq) || null,
              modelRoute: asText(asRecord(entry).model),
              agent: agentById.get(sessionId),
            }
          }).filter(entry => entry.sessionId !== '')
        }
        const stageOfSession = (sessionId) => {
          for (const stage of STAGES) {
            if (stage === 'TOOLS' || stage === 'HUMAN') continue
            if (stageSessions(stage).some(entry => entry.sessionId === sessionId)) return stage
          }
          return undefined
        }
        /** Authoritative display name for one member session across every surface. */
        const memberLabelFor = (sessionId) => {
          const id = asText(sessionId)
          if (id === undefined) return ''
          const member = [...ASSIGNABLE_STAGES]
            .map(stage => stageSessions(stage).find(entry => entry.sessionId === id))
            .find(entry => entry !== undefined)
          const meta = asRecord(member?.memberMeta)
          const raw = asText(meta.displayName) ?? asText(member?.title) ?? id
          const stage = stageOfSession(id) ?? 'EXECUTE'
          return semanticMemberTitle({
            rawTitle: raw,
            id,
            memberMeta: meta,
            stage,
            seq: Number(member?.memberSeq ?? meta.spawnSeq) || 1,
          })
        }
        const memberLabelForStage = (stage) => {
          const member = stageSessions(stage).find(entry => entry.live !== false) ?? stageSessions(stage)[0]
          if (member === undefined) return stageLabel(stage)
          return memberLabelFor(member.sessionId) || stageLabel(stage)
        }
        const memberLineageFor = (sessionId) => {
          const id = asText(sessionId)
          const member = [...ASSIGNABLE_STAGES]
            .map(stage => stageSessions(stage).find(entry => entry.sessionId === id))
            .find(entry => entry !== undefined)
          return asText(asRecord(member?.memberMeta).lineage) ?? (member?.origin === 'subagent' ? 'child' : 'assigned')
        }
        const deliverySummaryOf = (member) => {
          const meta = asRecord(member?.memberMeta)
          const summary = asRecord(meta.deliverySummary)
          const text = asText(summary.text) ?? asText(asRecord(member?.lastRun).text) ?? ''
          return text.slice(0, 240)
        }
        const assignedSessionIds = new Set()
        for (const stage of ASSIGNABLE_STAGES) for (const entry of stageSessions(stage)) assignedSessionIds.add(entry.sessionId)

        ReactRef.useEffect(() => {
          setLaunchMode('orchestrate')
          setLaunchGoal('')
          setLaunchRequirementsOpen(false)
          setLaunchRequirementDraft({ multimodal: false, modalities: {}, grades: {} })
          setLaunchTemplate(typeof pipeline.template === 'string' && ['coding', 'frontend', 'research'].includes(pipeline.template)
            ? pipeline.template : 'coding')
          setConfigStage('EXECUTE')
          setPendingClear(null)
          setClearUndo(null)
          setTemplatePreview(null)
          setTemplatePicked(null)
          setModelPolicyPicked(null)
          setContractForm(null)
        }, [pipelineRoot])

        ReactRef.useEffect(() => {
          if (inspector?.kind !== 'config') return
          setModelPolicyOpen(true)
          const preset = asText(asRecord(asRecord(pipeline.stagePolicies).VALIDATE).preset) ?? ''
          setPolicyDraft(preset)
          setGoalText(asText(pipeline.goal) ?? '')
          const requested = asText(inspector.stage)
          const stage = ASSIGNABLE_STAGES.includes(requested) ? requested : 'EXECUTE'
          setConfigStage(stage)
          setPendingClear(null)
          setTemplatePreview(null)
          setTemplatePicked(null)
          setModelPolicyPicked(null)
          setContractForm(requested === undefined ? null : contractDraftFor(stage))
        }, [inspector])

        ReactRef.useEffect(() => {
          if (inspector?.kind !== 'budget') return
          const budget = asRecord(pipeline.budget)
          setBudgetForm({
            maxTurns: String(Number(budget.maxTurns) || 0),
            maxTokens: String(Number(budget.maxTokens) || 0),
            maxToolCalls: String(Number(budget.maxToolCalls) || 0),
            maxCost: String(Number(budget.maxCost) || 0),
          })
        }, [inspector])

        const inspectorSessionId = inspector?.kind === 'session' ? asText(inspector.id) : undefined
        const inspectorMember = inspectorSessionId === undefined
          ? undefined
          : [...ASSIGNABLE_STAGES]
            .map(name => stageSessions(name).find(entry => entry.sessionId === inspectorSessionId))
            .find(entry => entry !== undefined)
        const inspectorAgent = inspectorSessionId === undefined ? undefined : agentById.get(inspectorSessionId)
        const inspectorActive = asText(asRecord(inspectorAgent?.status).lane) === 'RUN'
          || asText(inspectorMember?.state) === 'running'

        /** Fetch one transcript window for the drawer (never the lane poll). */
        const fetchInspectorTranscript = async (sessionId, before, direction) => {
          if (sessionId === undefined || sessionId === '') return
          const args = { limit: direction === 'older' ? 30 : 40 }
          if (before !== undefined && before !== null) args.before = before
          let outcome
          try {
            outcome = await callHost(ctx, 'pm/verb', {
              verb: 'invoke',
              args: { uri: `pm://dsh/session/${encodeURIComponent(sessionId)}`, action: 'transcript', args },
            })
          } catch (error) {
            outcome = { ok: false, error: String(error && error.message ? error.message : error) }
          }
          if (outcome.ok !== true) {
            setInspectorTranscript(current => current !== null && current.sessionId === sessionId
              ? { ...current, loading: false, error: String(outcome.error ?? 'transcript unavailable') }
              : current)
            return
          }
          const envelope = asRecord(outcome.value)
          const data = asRecord(envelope.data)
          if (envelope.ok === false) {
            setInspectorTranscript(current => current !== null && current.sessionId === sessionId
              ? { ...current, loading: false, error: asText(envelope.message) ?? asText(envelope.code) ?? 'transcript unavailable' }
              : current)
            return
          }
          const rows = asArray(data.rows).map(asRecord)
          setInspectorTranscript(current => {
            if (current === null || current.sessionId !== sessionId) return current
            const merged = direction === 'older'
              ? transcriptMerge(current.rows, rows, 'older')
              : direction === 'newer' ? transcriptMerge(current.rows, rows, 'newer') : transcriptMerge(current.rows, rows, 'replace')
            const first = merged.length === 0 ? null : Number(asRecord(merged[0]).seq)
            return {
              ...current,
              loading: false,
              error: null,
              rows: merged,
              live: data.live === true,
              readOnly: transcriptReadOnly({
                live: data.live,
                readOnly: data.readOnly,
                memberLive: inspectorMember?.live,
              }),
              hasMore: direction === 'older' ? data.hasMore === true : (direction === 'replace' ? data.hasMore === true : current.hasMore),
              nextBefore: first,
              seq: Number(data.seq) || current.seq,
              at: Date.now(),
            }
          })
        }

        ReactRef.useEffect(() => {
          if (inspectorSessionId === undefined) {
            setInspectorTranscript(null)
            return undefined
          }
          setInspectorTranscript({
            sessionId: inspectorSessionId, loading: true, rows: [], error: null,
            live: inspectorMember?.live !== false, readOnly: inspectorMember?.live === false,
            hasMore: false, nextBefore: null, seq: 0, at: Date.now(),
          })
          let cancelled = false
          ;(async () => {
            await fetchInspectorTranscript(inspectorSessionId, undefined, 'replace')
            if (cancelled) return
          })().catch(() => {})
          return () => { cancelled = true }
        }, [inspectorSessionId])

        // Light incremental refresh only while the drawer is open on a running
        // session; idle/retired drawers load once (retired is pure read-only).
        ReactRef.useEffect(() => {
          if (inspectorSessionId === undefined || inspectorActive !== true) return undefined
          let cancelled = false
          const timer = setInterval(() => {
            if (cancelled) return
            fetchInspectorTranscript(inspectorSessionId, undefined, 'newer').catch(() => {})
          }, 4000)
          timer?.unref?.()
          return () => { cancelled = true; clearInterval(timer) }
        }, [inspectorSessionId, inspectorActive])

        // Escape closes without stealing keys from the composer/inputs.
        ReactRef.useEffect(() => {
          if (inspector === null) return undefined
          const onKey = event => {
            if (event?.key !== 'Escape') return
            const target = event?.target
            if (target !== undefined && target !== null && typeof target.closest === 'function'
              && target.closest('input, textarea, [contenteditable="true"]') !== null) return
            setInspector(null)
            setContractForm(null)
          }
          window.addEventListener('keydown', onKey)
          return () => window.removeEventListener('keydown', onKey)
        }, [inspector])

        /** One transcript row (message / tool call / tool result). */
        function renderTranscriptRow(row, index) {
          const record = asRecord(row)
          const kind = asText(record.type) ?? 'event'
          const seq = Number(record.seq)
          const label = kind === 'user'
            ? translate('pipeline.inspectorUser')
            : kind === 'assistant' ? translate('pipeline.inspectorAssistant')
              : kind === 'tool-result' ? translate('pipeline.inspectorToolResult')
                : translate('pipeline.inspectorToolCall')
          const tone = kind === 'user'
            ? 'var(--dsw-alias-brand-primary)'
            : kind === 'assistant' ? 'var(--dsw-alias-label-primary)'
              : record.isError === true ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-warn-primary)'
          const pre = (key, value, extra = {}) => h('pre', {
            key, 'data-pm-transcript-pre': '1',
            style: {
              margin: 0, padding: '3px 5px', fontSize: 10, lineHeight: 1.45,
              fontFamily: 'var(--dsw-alias-font-family-mono, monospace)',
              whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 220, overflow: 'auto',
              background: 'var(--dsw-alias-bg-layer-1, transparent)',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-sm)',
              ...extra,
            },
          }, value)
          const children = [
            h('div', { key: 'head', style: { display: 'flex', gap: 6, alignItems: 'center', flex: 'none' } }, [
              h('span', { key: 'label', style: { ...captionStyle, fontWeight: 700, color: tone } }, label),
              asText(record.model) === undefined ? null : h('span', { key: 'model', style: { ...captionStyle, opacity: 0.7 } }, `${asText(record.provider) ?? ''}/${asText(record.model)}`),
              h('span', { key: 'seq', style: { ...captionStyle, marginLeft: 'auto', opacity: 0.5 } }, `#${seq}`),
            ]),
          ]
          if (asText(record.text) !== undefined && record.text !== '') children.push(pre('text', asText(record.text)))
          if (asText(record.reasoning) !== undefined) {
            children.push(h('details', { key: 'reasoning', style: { flex: 'none' } }, [
              h('summary', { key: 'summary', style: { ...captionStyle, cursor: 'pointer', opacity: 0.8 } }, translate('pipeline.inspectorReasoning')),
              pre('reasoning-text', asText(record.reasoning), { marginTop: 2 }),
            ]))
          }
          for (const [callIndex, call] of asArray(record.toolCalls).entries()) {
            const tool = asRecord(call)
            children.push(h('div', { key: `call-${callIndex}`, 'data-pm-transcript-tool': asText(tool.name) ?? 'tool', style: { display: 'flex', flexDirection: 'column', gap: 2, flex: 'none' } }, [
              h('span', { key: 'name', style: { ...captionStyle, color: 'var(--dsw-alias-state-warn-primary)' } },
                `↗ ${asText(tool.name) ?? 'tool'}${asText(tool.callId) === undefined ? '' : ` · ${asText(tool.callId)}`}`),
              pre('input', asText(tool.input) ?? '{}'),
            ]))
          }
          if (kind === 'tool-call') {
            children.push(h('span', { key: 'name', style: { ...captionStyle, color: 'var(--dsw-alias-state-warn-primary)', flex: 'none' } },
              `↗ ${asText(record.name) ?? 'tool'}${asText(record.callId) === undefined ? '' : ` · ${asText(record.callId)}`}`))
            children.push(pre('input', asText(record.input) ?? '{}'))
          }
          if (record.usage !== undefined && record.usage !== null) {
            const usage = asRecord(record.usage)
            children.push(h('span', { key: 'usage', style: { ...captionStyle, opacity: 0.55, flex: 'none' } },
              `in ${formatTokens(Number(usage.inputTokens) || 0)} · cache ${formatTokens(Number(usage.cacheReadTokens) || 0)} · out ${formatTokens(Number(usage.outputTokens) || 0)}`))
          }
          return h('article', {
            key: `${kind}-${seq}-${index}`,
            'data-pm-transcript-row': String(seq),
            'data-pm-transcript-kind': kind,
            style: {
              display: 'flex', flexDirection: 'column', gap: 2, flex: 'none',
              padding: '4px 5px', borderRadius: 'var(--dsw-radius-sm)',
              borderLeft: `2px solid ${tone}`,
              background: kind === 'user' ? 'transparent' : 'var(--dsw-alias-bg-layer-1, transparent)',
            },
          }, children)
        }

        const pipelineTerminated = pipeline.terminated === true
        const pipelinePaused = pipeline.paused === true
        const budget = asRecord(pipeline.budget)
        const matchesFilters = (agent) => {
          const status = asRecord(agent.status)
          const id = asText(agent.id) ?? ''
          const stage = stageOfSession(id) ?? 'EXECUTE'
          if (filters.stages.includes(stage) === false) return false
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
        // Settled decisions stay visible as a compact trail: the APPROVE lane
        // is otherwise just an empty column on a quiet day, and the operator
        // cannot tell whether it works or whether nothing is waiting.
        const decisionHistory = asArray(asRecord(lanes.value).approvals)
          .filter(entry => asText(asRecord(entry).state) !== 'pending')
          .sort((left, right) => {
            const a = Date.parse(String(asRecord(left).decidedAt ?? ''))
            const b = Date.parse(String(asRecord(right).decidedAt ?? ''))
            return (Number.isFinite(b) ? b : 0) - (Number.isFinite(a) ? a : 0)
          })
          .slice(0, 3)
        // Global decision queue: every pending decision, independent of lane
        // filters, because a blocked approval is the operator's highest-priority
        // work even when its card is filtered out of the visible lanes.
        const approvalRows = asArray(asRecord(lanes.value).approvals)
          .filter(entry => asText(asRecord(entry).state) === 'pending')
          .filter(entry => asRecord(resolved)[asText(asRecord(entry).id) ?? ''] !== true)
          .sort((left, right) => {
            const a = Date.parse(String(asRecord(left).askedAt ?? ''))
            const b = Date.parse(String(asRecord(right).askedAt ?? ''))
            return (Number.isFinite(a) ? a : 0) - (Number.isFinite(b) ? b : 0)
          })
        const loaded = lanes.value !== null
        const activeStages = STAGES.filter(stage => filters.stages.includes(stage))
        const decisions = approvalRows.length
        const decisionWait = approvalRows.length === 0 ? undefined : waitingAge(approvalRows[0].askedAt)
        const stageFiltersAll = filters.stages.length === STAGES.length
        const activeFilterCount = (stageFiltersAll ? 0 : 1)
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
            item('drawer-overview', translate('panel.tab.overview'), () => panelStore.set('overview')),
            item('drawer-executions', translate('panel.tab.executions'), () => panelStore.set('executions')),
            item('drawer-console', translate('panel.tab.console'), () => panelStore.set('console')),
          ].filter(Boolean))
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
            h('span', { key: 'lane-label', style: captionStyle }, translate('pipeline.stageLabel')),
            ...STAGES.map(stage => h('button', {
              key: `stage-${stage}`,
              type: 'button',
              'data-pm-filter-stage': stage,
              'aria-pressed': filters.stages.includes(stage),
              style: pressedStyle(filters.stages.includes(stage)),
              onClick: () => setFilters(current => ({
                ...current,
                stages: current.stages.includes(stage)
                  ? current.stages.filter(value => value !== stage)
                  : [...current.stages, stage],
              })),
            }, translate(`pipeline.stage.${stage.toLowerCase()}`))),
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
              onClick: () => setFilters({ stages: [...STAGES], subagents: true, query: '', activeOnly: false }),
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
         * Workspace split tabs: one lane board per workspace, with an "all"
         * tab that keeps the previous mixed view. Hidden when every pipeline
         * belongs to a single workspace.
         */
        function renderWorkspaceTabs() {
          if (workspaceGroups.length <= 1) return null
          const activityOf = group => {
            let running = 0
            let waiting = 0
            for (const entry of group.pipelines) {
              if (asRecord(entry).terminated === true) continue
              const stages = asRecord(asRecord(entry).stages)
              for (const stage of STAGES) {
                const state = asText(asRecord(stages[stage]).state)
                if (state === 'running') running += 1
                else if (state === 'waiting') waiting += 1
              }
            }
            return { running, waiting }
          }
          const tab = (key, filterValue, label, count, activity) => {
            const active = workspaceFilter === filterValue
            return h('button', {
              key,
              type: 'button',
              'data-pm-workspace-tab': key,
              'aria-pressed': active,
              title: label,
              style: {
                ...buttonStyle, minHeight: 24, padding: '2px 7px', fontSize: 11,
                display: 'inline-flex', alignItems: 'center', gap: 4,
                color: active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)',
                fontWeight: active ? 600 : 400,
                border: '1px solid transparent',
                borderRadius: 'var(--dsw-radius-md)',
                background: active ? 'var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2, rgba(255,255,255,0.08)))' : 'transparent',
              },
              onClick: () => {
                setWorkspaceFilter(filterValue)
                // Switching away from the current pipeline picks that
                // workspace's first pipeline instead of an invisible override.
                const currentWorkspace = workspaceIdOf(pipelineStatuses.find(entry => asText(entry.rootSessionId) === pipelineRoot) ?? {})
                const targetWorkspace = filterValue === 'unassigned' ? '' : filterValue
                if (filterValue !== '' && currentWorkspace !== targetWorkspace) setRootOverride(null)
              },
            }, [
              count > 0 ? `${label} · ${count}` : label,
              activity !== undefined && (activity.running > 0 || activity.waiting > 0)
                ? h('span', {
                  key: 'activity',
                  'data-pm-workspace-activity': `${activity.running}/${activity.waiting}`,
                  'data-pm-workspace-dot-size': '5',
                  title: translate('pipeline.workspaceActivity', { running: activity.running, waiting: activity.waiting }),
                  'aria-hidden': 'true',
                  className: activity.running > 0 ? 'pmv2-ws-dot pmv2-dot-run' : 'pmv2-ws-dot pmv2-dot-waiting',
                  style: {
                    display: 'inline-block', width: 5, height: 5, marginLeft: 2, borderRadius: 999, flex: 'none',
                    background: activity.running > 0
                      ? 'var(--dsw-alias-brand-primary)'
                      : 'var(--dsw-alias-state-warn-primary)',
                  },
                })
                : null,
            ].filter(Boolean))
          }
          return h('div', {
            key: 'workspace-tabs', 'data-pm-workspace-tabs': '1',
            role: 'group', 'aria-label': translate('pipeline.workspaceAll'),
            style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' },
          }, [
            tab('all', '', translate('pipeline.workspaceAll'), pipelineStatuses.length, undefined),
            ...workspaceGroups.map(group => tab(
              group.id === '' ? 'unassigned' : group.id,
              group.id === '' ? 'unassigned' : group.id,
              group.title,
              group.pipelines.length,
              activityOf(group),
            )),
          ])
        }

        /** The chip layer above the transparent textarea: native mention expression plus the claim ghost hint. */
        const renderComposerLayer = (value) => {
          const segments = mentionSegments(value, {
            commands: commandCatalog.tokens,
            skills: new Set(skillNames),
          })
          const nodes = segments.map((segment, index) => (segment.type === 'text'
            ? h('span', { key: `text-${index}` }, segment.text)
            : renderRefChip(`ref-${index}`, segment)))
          const hint = claimedCommandHint(value, commandCatalog)
          if (hint !== undefined) {
            nodes.push(h('span', {
              key: 'claim-hint', 'data-pm-dock-hint': '1',
              style: { color: 'var(--dsw-alias-label-caption)', whiteSpace: 'pre-wrap' },
            }, hint))
          }
          return nodes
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
            const stage = stageOfSession(dock.sessionId)
            if (action === 'advance') {
              if (stage !== undefined) stageAction(`advance-${dock.sessionId}`, stage, 'advance', {}, translate('pipeline.advanced'))
              return
            }
            if (action === 'provide') {
              setProvide({ from: stage ?? 'EXECUTE', to: 'ORCHESTRATE', text: '' })
              return
            }
            if (action === 'release') {
              if (stage !== undefined && ASSIGNABLE_STAGES.includes(stage) && stage !== 'ORCHESTRATE') {
                stageAction(`release-${dock.sessionId}`, stage, 'release', { sessionId: dock.sessionId }, translate('pipeline.released'))
              }
              return
            }
            if (action === 'cancel') {
              if (confirming === dock.sessionId) cancel(agent)
              else setConfirming(dock.sessionId)
            }
          }
          const pickMode = mode => {
            setDockMode(mode)
            setDockMenuOpen(false)
          }
          // Which pipeline stage owns the focused card (null for tool-less or
          // unassigned sessions); the chip keeps the composer stage-aware.
          const dockStage = stageOfSession(dock.sessionId)
          const dockContract = dockStage === undefined ? {} : asRecord(asRecord(pipeline.contracts)[dockStage])
          const dockContractParts = [
            asText(dockContract.output) === undefined ? undefined : `${translate('pipeline.contractOutput')}: ${asText(dockContract.output)}`,
            asText(dockContract.acceptance) === undefined ? undefined : `${translate('pipeline.contractAcceptance')}: ${asText(dockContract.acceptance)}`,
          ].filter(Boolean)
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
                }, renderComposerLayer(draft)),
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
                      if (event.key === 'Tab' && event.shiftKey !== true && picker.items.length > 0) {
                        // Tab drills the highlighted directory; every other row
                        // settles like Enter (the native drill-key contract).
                        event.preventDefault()
                        const row = picker.items[picker.index] ?? picker.items[0]
                        pickMention(row, asRecord(row).drill === true ? 'drill' : 'pick')
                        return
                      }
                      if (event.key === 'Enter' && picker.items.length > 0) {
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
              dockStage === undefined
                ? null
                : h('span', {
                  key: 'stage', 'data-pm-dock-stage': dockStage,
                  'aria-label': dockStage,
                  title: dockContractParts.join(' · '),
                  style: { ...captionStyle, flex: 'none', color: STAGE_COLORS[dockStage], fontWeight: 700, letterSpacing: '0.03em' },
                }, stageLabel(dockStage)),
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
              h('button', {
                key: 'upgrade', type: 'button', 'data-pm-dock-upgrade': upgradeBusy === true ? 'busy' : 'idle',
                disabled: upgradeBusy === true,
                title: translate('tools.dockUpgradeHint'),
                style: withDisabled({
                  ...buttonStyle, minHeight: 24, padding: '0 8px', fontSize: 10, flex: 'none',
                  color: 'var(--dsw-alias-brand-primary)',
                  border: '1px solid var(--dsw-alias-brand-primary)',
                }, upgradeBusy === true),
                onClick: upgradeToPipeline,
              }, translate('tools.dockUpgrade')),
              noteFor('dock-upgrade'),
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
                        h('button', {
                          key: 'stage-advance', type: 'button', role: 'menuitem',
                          'data-pm-dock-stage-action': 'advance', 'aria-label': translate('pipeline.advance'),
                          title: translate('pipeline.advance'),
                          disabled: pipelineTerminated || busy !== '',
                          style: withDisabled({
                            ...buttonStyle, width: 30, height: 30, flex: 'none', padding: 0,
                            justifyContent: 'center',
                          }, pipelineTerminated || busy !== ''),
                          onClick: () => runDockAction('advance'),
                        }, '↑'),
                        h('button', {
                          key: 'stage-provide', type: 'button', role: 'menuitem',
                          'data-pm-dock-stage-action': 'provide', 'aria-label': translate('pipeline.provide'),
                          title: translate('pipeline.provide'),
                          style: { ...buttonStyle, width: 30, height: 30, flex: 'none', padding: 0, justifyContent: 'center' },
                          onClick: () => runDockAction('provide'),
                        }, '⇄'),
                        stageOfSession(dock.sessionId) === undefined || stageOfSession(dock.sessionId) === 'ORCHESTRATE'
                          ? null
                          : h('button', {
                            key: 'stage-release', type: 'button', role: 'menuitem',
                            'data-pm-dock-stage-action': 'release', 'aria-label': translate('pipeline.release'),
                            title: translate('pipeline.release'),
                            style: { ...buttonStyle, width: 30, height: 30, flex: 'none', padding: 0, justifyContent: 'center' },
                            onClick: () => runDockAction('release'),
                          }, '−'),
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
          'data-pm-attention': humanAttention ? 'human' : 'none',
          'data-pm-motion': motionMode,
          className: `pmv2-panel${motionMode === 'reduced' ? ' pmv2-motion-reduced' : ''}${xraySession === null ? '' : ' pmv2-xray'}${blackout ? ' pmv2-blackout' : ''}`,
          ref: node => { panelRootRef.current = node },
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
            if (memberMenuStage !== null && closest('[data-pm-member-menu], [data-pm-stage-member-menu]') === null) setMemberMenuStage(null)
            if (navOpen === true && closest('[data-pm-nav-panel], [data-pm-nav-toggle]') === null) setNavOpen(false)
            if (settingsOpen === true && closest('[data-pm-settings-menu], [data-pm-settings-toggle]') === null) setSettingsOpen(false)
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
          !loaded ? null : renderPipelineHeader(),
          !loaded ? null : renderLaunchBar(),
          filtersOpen ? renderFilters() : null,
          !loaded ? null : renderPipeStrip(),
          !loaded ? null : h('div', {
            key: 'bus-channel', 'data-pm-bus-channel': '1', 'aria-hidden': 'true',
            className: 'pmv2-bus-channel',
            style: { height: 28, flex: 'none', position: 'relative' },
          }),
          lanes.failed && loaded
            ? h('p', { key: 'stale', role: 'status', style: { color: 'var(--dsw-alias-state-warn-primary)', margin: 0 } },
              translate('tools.offlineReason', { error: lanes.error === '' ? '?' : lanes.error }))
            : null,
          lanes.failed && !loaded
            ? h('p', { key: 'off', role: 'alert', style: { color: 'var(--dsw-alias-state-warn-primary)', margin: 0 } },
              translate('tools.offlineReason', { error: lanes.error === '' ? '?' : lanes.error }))
            : null,
          lanes.value === null && !lanes.failed ? h('p', { key: 'loading', role: 'status', style: captionStyle }, translate('tools.loading')) : null,
          !loaded ? null : h('div', { key: 'mini-rail', 'data-pm-mini-rail': '1', className: 'pmv2-mini-rail' },
            STAGES.map(stage => {
              const stageInfo = asRecord(asRecord(pipeline.stages)[stage])
              const stageState = asText(stageInfo.state) ?? 'idle'
              const count = stage === 'TOOLS'
                ? asArray(stageInfo.active).length + asArray(stageInfo.recent).length
                : asArray(stageInfo.sessions).length
              return h('button', {
                key: stage, type: 'button', 'data-pm-mini-node': stage,
                title: `${stageLabel(stage)} · ${stageStateText(stageState)}`,
                style: { ...buttonStyle, minHeight: 20, padding: '0 6px', fontSize: 10, flex: 'none' },
                onClick: () => {
                  const root = panelRootRef.current
                  if (root === null || root === undefined || typeof root.querySelector !== 'function') return
                  const lane = root.querySelector(`[data-pm-lane-surface="${stage}"]`)
                  lane?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'start' })
                },
              }, [
                h('span', { key: 'dot', 'aria-hidden': 'true', style: { width: 6, height: 6, borderRadius: 999, background: STAGE_COLORS[stage], display: 'inline-block', marginRight: 3 } }),
                `${stageLabel(stage)}${count > 0 ? ` ${count}` : ''}`,
              ])
            })),
          !loaded ? null : activeStages.length === 0 ? h('p', {
            key: 'lanes-hidden', 'data-pm-lanes-hidden': '1', role: 'status', style: captionStyle,
          }, translate('tools.filterAllHidden')) : h('div', {
            key: 'stages-wrap',
            'data-pm-stages-wrap': '1',
            // Narrow panels scroll the pipeline horizontally instead of
            // squeezing five columns into unreadable slivers.
            style: { overflowX: 'auto', overflowY: 'auto', paddingBottom: 2, flex: 1, minHeight: 0 },
          }, [h('div', {
            key: 'stages',
            'data-pm-stages': '1',
            className: 'pmv2-stages-grid',
            style: {
              display: 'grid',
              gridTemplateColumns: activeStages
                .map(name => laneWidthMode === 'equal' ? 'minmax(200px, 1fr)' : `minmax(200px, ${STAGE_WIDTHS[name] ?? 1}fr)`)
                .join(' '),
              gap: 10,
              alignItems: 'stretch',
              height: '100%',
              minHeight: 0,
              minWidth: activeStages.length * 200 + Math.max(0, activeStages.length - 1) * 10,
            },
          }, activeStages.map(stage => renderStage(stage)))]),
          provide === null ? null : renderProvideOverlay(),
          artifactForm === null ? null : renderArtifactForm(),
          contractForm === null ? null : renderContractForm(),
          ]),
          renderNeuralOverlay(),
          renderInspector(),
          renderDock(),
        ].filter(Boolean))
      }

      const BOARD_COLUMNS = ['backlog', 'ready_queued', 'running', 'validating', 'human_review', 'archived']
      const BOARD_LANES = ['backlog', 'running', 'validating', 'human_review', 'archived']
      const BOARD_TEMPLATES = ['coding', 'frontend', 'research']
      const BOARD_MODES = ['orchestrate', 'direct']

      /** Bucket task-card matters by board column, preferring the board's own order. */
      function boardBuckets(boardStatus, cards) {
        const byId = new Map()
        for (const card of cards) {
          const status = asRecord(asRecord(card).status)
          const id = asText(status.taskId)
          if (id !== undefined) byId.set(id, card)
        }
        const order = asRecord(asRecord(boardStatus).taskIdsByColumn)
        const out = {}
        for (const column of BOARD_COLUMNS) {
          const listed = asArray(order[column]).map(String).filter(id => byId.has(id))
          const seen = new Set(listed)
          for (const [id, card] of byId) {
            if (seen.has(id)) continue
            if ((asText(asRecord(asRecord(card).status).column) ?? 'backlog') === column) listed.push(id)
          }
          out[column] = listed.map(id => byId.get(id))
        }
        return out
      }

      function boardErrorText(outcome) {
        if (outcome === null || outcome === undefined || outcome.ok !== true) return String(outcome?.error ?? '?')
        const envelope = asRecord(outcome.value)
        if (envelope.ok === false) return `${asText(envelope.code) ?? 'ERROR'}: ${asText(envelope.message) ?? ''}`
        return ''
      }

      // ── Gantt / plan pure helpers (Phase 2) ─────────────────────────────────
      // Everything below is a pure function of the workspace snapshot so the
      // dual view (lanes | gantt) renders from one boardStatus + cards + edges.
      const GANTT_STAGES = ['orchestrate', 'execute', 'validate', 'human', 'archived']
      const GANTT_STAGE_LABELS = {
        orchestrate: 'board.stageOrchestrate', execute: 'board.stageExecute',
        validate: 'board.stageValidate', human: 'board.stageHuman', archived: 'board.stageArchived',
      }

      /** Parse an ISO timestamp or epoch-ms value into ms; undefined when absent/invalid. */
      function isoMsOf(value) {
        if (typeof value === 'number' && Number.isFinite(value)) return value
        const text = asText(value)
        if (text === undefined || text === '') return undefined
        const ms = Date.parse(text)
        return Number.isFinite(ms) ? ms : undefined
      }

      /** Short wall-clock display of an ISO timestamp (MM-DD HH:MM). */
      function shortIsoOf(value) {
        const text = asText(value)
        if (text === undefined || text === '') return ''
        return text.length >= 16 ? `${text.slice(5, 10)} ${text.slice(11, 16)}` : text
      }

      /** Split a textarea value into trimmed non-empty lines (for contract arrays). */
      function boardLines(text) {
        return String(text ?? '').split(/\r?\n/).map(line => line.trim()).filter(line => line !== '')
      }

      /** Render a list of [x,y] points with rounded orthogonal corners as an SVG path. */
      function boardRoundedPath(points, radius = 6) {
        if (!Array.isArray(points) || points.length === 0) return ''
        const num = value => Math.round(value * 100) / 100
        let d = `M ${num(points[0][0])} ${num(points[0][1])}`
        for (let i = 1; i < points.length - 1; i++) {
          const cur = points[i]
          const prev = points[i - 1]
          const next = points[i + 1]
          const v1x = prev[0] - cur[0], v1y = prev[1] - cur[1]
          const v2x = next[0] - cur[0], v2y = next[1] - cur[1]
          const len1 = Math.hypot(v1x, v1y) || 1
          const len2 = Math.hypot(v2x, v2y) || 1
          const r = Math.min(radius, len1 / 2, len2 / 2)
          const ax = cur[0] + (v1x / len1) * r, ay = cur[1] + (v1y / len1) * r
          const bx = cur[0] + (v2x / len2) * r, by = cur[1] + (v2y / len2) * r
          d += ` L ${num(ax)} ${num(ay)} Q ${num(cur[0])} ${num(cur[1])} ${num(bx)} ${num(by)}`
        }
        const last = points[points.length - 1]
        d += ` L ${num(last[0])} ${num(last[1])}`
        return d
      }

      /**
       * Timeline segments for one card. Dimensions are real wall-clock markers:
       * startedAt (start), validation.at (VALIDATE boundary), mergedAt / archivedAt
       * (end) and `now` for in-flight tasks. Missing boundaries fall back to fixed
       * fractions so every started bar still shows the five stage colours.
       */
      function boardStageSegments(card, now) {
        const status = asRecord(asRecord(card).status)
        const start = isoMsOf(status.startedAt)
        if (start === undefined) return []
        const mergedAt = isoMsOf(status.mergedAt)
        const archivedAt = isoMsOf(status.archivedAt)
        const worktree = asRecord(status.worktree)
        const worktreeMerged = isoMsOf(worktree.mergedAt)
        let end = mergedAt ?? worktreeMerged ?? archivedAt ?? now
        if (!Number.isFinite(end) || end < start) end = start
        const span = Math.max(1, end - start)
        const validation = asRecord(status.validation)
        const validateAt = isoMsOf(validation.at)
        let cuts
        if (validateAt !== undefined && validateAt > start && validateAt < end) {
          const pre = validateAt - start
          const post = end - validateAt
          cuts = [
            start, start + pre * 0.3, start + pre * 0.68, validateAt,
            validateAt + post * 0.68, end,
          ]
        } else {
          cuts = [
            start, start + span * 0.18, start + span * 0.55,
            start + span * 0.78, start + span * 0.92, end,
          ]
        }
        return GANTT_STAGES.map((stage, index) => ({
          stage, from: cuts[index], to: Math.max(cuts[index], cuts[index + 1]),
        }))
      }

      /**
       * Client-side DAG metrics: stable topological order (priority desc, then
       * createdAt asc, then id), longest-path levels, max parallelism and the
       * weighted critical path (weight = estimate > 0 ? estimate : 1).
       */
      function boardDagLayout(cards, edges) {
        const list = []
        for (const card of cards) {
          const status = asRecord(asRecord(card).status)
          const taskId = asText(status.taskId)
          if (taskId === undefined) continue
          const estimate = Number(status.estimate)
          list.push({
            taskId,
            card,
            status,
            priority: Number(status.priority) || 0,
            createdAt: asText(status.createdAt) ?? '',
            estimate: Number.isFinite(estimate) && estimate > 0 ? estimate : 1,
          })
        }
        const byId = new Map(list.map(entry => [entry.taskId, entry]))
        const incoming = new Map(list.map(entry => [entry.taskId, []]))
        const outgoing = new Map(list.map(entry => [entry.taskId, []]))
        for (const edge of edges) {
          const status = asRecord(asRecord(edge).status)
          const from = asText(status.fromTaskId)
          const to = asText(status.toTaskId)
          if (from === undefined || to === undefined || from === to) continue
          if (!byId.has(from) || !byId.has(to)) continue
          outgoing.get(from).push(to)
          incoming.get(to).push(from)
        }
        const cmp = (a, b) => (b.priority - a.priority)
          || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)
          || (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0)
        const indegree = new Map(list.map(entry => [entry.taskId, incoming.get(entry.taskId).length]))
        const ready = list.filter(entry => indegree.get(entry.taskId) === 0).sort(cmp)
        const order = []
        while (ready.length > 0) {
          const entry = ready.shift()
          order.push(entry.taskId)
          for (const next of [...outgoing.get(entry.taskId)].sort((x, y) => cmp(byId.get(x), byId.get(y)))) {
            indegree.set(next, indegree.get(next) - 1)
            if (indegree.get(next) === 0) {
              ready.push(byId.get(next))
              ready.sort(cmp)
            }
          }
        }
        // Cycle-safe: append any unresolved tasks in deterministic order.
        for (const entry of [...list].sort(cmp)) {
          if (!order.includes(entry.taskId)) order.push(entry.taskId)
        }
        const levels = {}
        for (const taskId of order) {
          let level = 0
          for (const pred of incoming.get(taskId)) {
            if (levels[pred] !== undefined) level = Math.max(level, levels[pred] + 1)
          }
          levels[taskId] = level
        }
        const levelCounts = {}
        for (const taskId of order) {
          const level = levels[taskId] ?? 0
          levelCounts[level] = (levelCounts[level] ?? 0) + 1
        }
        const maxParallelism = Math.max(0, ...Object.values(levelCounts))
        // Longest weighted path in topological order.
        const dp = {}
        const pred = {}
        const chainLen = {}
        for (const taskId of order) {
          const entry = byId.get(taskId)
          let bestPred
          let bestWeight = 0
          for (const up of incoming.get(taskId)) {
            const candidate = dp[up] ?? 0
            if (candidate > bestWeight) { bestWeight = candidate; bestPred = up }
          }
          dp[taskId] = bestWeight + entry.estimate
          pred[taskId] = bestPred
          chainLen[taskId] = (bestPred === undefined ? 0 : chainLen[bestPred]) + 1
        }
        let endId
        let bestTotal = 0
        for (const taskId of order) {
          if (dp[taskId] > bestTotal) { bestTotal = dp[taskId]; endId = taskId }
        }
        const taskIds = []
        let cursor = endId
        while (cursor !== undefined) {
          taskIds.unshift(cursor)
          cursor = pred[cursor]
        }
        return {
          order, levels, maxParallelism,
          criticalPath: { taskIds, totalWeight: bestTotal, length: taskIds.length },
          criticalSet: new Set(taskIds),
        }
      }

      /**
       * Gantt layout: real started tasks are horizontal bars positioned by wall
       * clock; backlog/queued/ready tasks become dashed planned slots placed to
       * the right of their latest predecessor (topology level), never overlapping.
       */
      function ganttLayout(cards, edges, options = {}) {
        const now = Number.isFinite(options.now) ? options.now : Date.now()
        const zoom = options.zoom === 'fine' ? 'fine' : 'compact'
        const highlight = options.highlightCritical === true
        const labelWidth = zoom === 'fine' ? 230 : 190
        const rowHeight = zoom === 'fine' ? 54 : 46
        const chartWidth = zoom === 'fine' ? 900 : 560
        const slotWidth = zoom === 'fine' ? 112 : 88
        const gap = 16
        const trackPad = 12
        const trackX = labelWidth + trackPad
        const dag = boardDagLayout(cards, edges)
        const backend = asRecord(options.criticalPath)
        const backendIds = asArray(backend.taskIds).map(String).filter(id => dag.order.includes(id))
        const criticalPath = backendIds.length > 0
          ? { taskIds: backendIds, totalWeight: Number(backend.totalWeight) || backendIds.length, length: Number(backend.length) || backendIds.length }
          : dag.criticalPath
        const criticalSet = new Set(criticalPath.taskIds)
        const byId = new Map()
        for (const card of cards) {
          const status = asRecord(asRecord(card).status)
          const taskId = asText(status.taskId)
          if (taskId !== undefined) byId.set(taskId, { card, status })
        }
        const startedEntries = dag.order.map((taskId, index) => ({ taskId, index, entry: byId.get(taskId) }))
        const startMs = new Map()
        const deadlineMs = new Map()
        let tMin = Infinity
        let tMax = -Infinity
        for (const { taskId, entry } of startedEntries) {
          const ms = isoMsOf(entry.status.startedAt)
          if (ms === undefined) continue
          startMs.set(taskId, ms)
          tMin = Math.min(tMin, ms)
          const end = isoMsOf(entry.status.mergedAt) ?? isoMsOf(entry.status.archivedAt)
            ?? isoMsOf(asRecord(entry.status.worktree).mergedAt) ?? now
          tMax = Math.max(tMax, end, ms)
        }
        for (const { taskId, entry } of startedEntries) {
          const ms = isoMsOf(entry.status.dueAt)
          if (ms === undefined) continue
          deadlineMs.set(taskId, ms)
          tMin = Math.min(tMin, ms)
          tMax = Math.max(tMax, ms)
        }
        const anyStarted = startMs.size > 0
        const anyTime = anyStarted || deadlineMs.size > 0
        const span = anyTime ? Math.max(1, tMax - tMin) : 1
        const xOfTime = ms => Math.max(0, Math.min(chartWidth, ((ms - tMin) / span) * chartWidth))
        const incoming = new Map(dag.order.map(id => [id, []]))
        for (const edge of edges) {
          const status = asRecord(asRecord(edge).status)
          const from = asText(status.fromTaskId)
          const to = asText(status.toTaskId)
          if (from !== undefined && to !== undefined && incoming.has(to) && byId.has(from)) incoming.get(to).push(from)
        }
        const geometry = new Map()
        const rows = []
        for (const { taskId, index, entry } of startedEntries) {
          const status = entry.status
          const column = asText(status.column) ?? 'backlog'
          const title = asText(status.title) ?? taskId
          const startedMs = startMs.get(taskId)
          const role = asText(status.role) ?? ''
          const modelRoutes = asArray(status.modelRoutes).map(route => asRecord(route))
          const routeLabel = modelRoutes.length === 0 ? '' : `${asText(modelRoutes[0].provider) ?? ''}/${asText(modelRoutes[0].model) ?? ''}`
          const worktree = asRecord(status.worktree)
          const branch = asText(worktree.branch) ?? ''
          let bar
          let slot
          let x
          let width
          if (startedMs !== undefined) {
            const endIso = isoMsOf(status.mergedAt) ?? isoMsOf(status.archivedAt)
              ?? isoMsOf(worktree.mergedAt) ?? now
            const endMs = Math.max(startedMs, endIso)
            x = xOfTime(startedMs)
            width = Math.max(8, ((endMs - startedMs) / span) * chartWidth)
            bar = { x, width, segments: boardStageSegments(entry.card, now) }
          } else {
            let latest = -1
            for (const pred of incoming.get(taskId)) {
              const geo = geometry.get(pred)
              if (geo !== undefined) latest = Math.max(latest, geo.x + geo.width)
            }
            x = latest >= 0 ? latest + gap : 0
            width = slotWidth
            slot = { x, width, level: dag.levels[taskId] ?? 0 }
          }
          const dueMs = deadlineMs.get(taskId)
          const deadline = dueMs === undefined ? null : {
            dueAt: asText(status.dueAt) ?? '',
            dueMs,
            x: xOfTime(dueMs),
            overdue: status.overdue === true
              || (dueMs < now && status.archived !== true && status.merged !== true),
            remainingMs: dueMs - now,
          }
          const centerY = index * rowHeight + rowHeight / 2 + 5
          const geo = { x, width, endX: x + width, centerY, kind: bar === undefined ? 'slot' : 'bar', bar, slot }
          geometry.set(taskId, geo)
          rows.push({
            taskId, index, title, column, started: startedMs !== undefined,
            role, routeLabel, branch, card: entry.card, status,
            level: dag.levels[taskId] ?? 0,
            critical: highlight && criticalSet.has(taskId),
            bar, slot, deadline,
            x, width, centerY,
          })
        }
        const maxEnd = rows.reduce((max, row) => Math.max(max, row.x + row.width), 0)
        const totalTrack = Math.max(chartWidth + 24, maxEnd + 24)
        const width = trackX + totalTrack
        const headerHeight = 24
        const height = headerHeight + rows.length * rowHeight + 6
        const nowX = trackX + (anyTime ? xOfTime(now) : 0)
        // Build dependency arrows in the shared canvas coordinate space.
        const outEdges = []
        for (const edge of edges) {
          const status = asRecord(asRecord(edge).status)
          const edgeId = asText(status.edgeId) ?? asText(asRecord(edge).id) ?? ''
          const from = asText(status.fromTaskId)
          const to = asText(status.toTaskId)
          if (from === undefined || to === undefined) continue
          const src = geometry.get(from)
          const dst = geometry.get(to)
          if (src === undefined || dst === undefined) continue
          const y1 = headerHeight + src.centerY
          const y2 = headerHeight + dst.centerY
          const x1 = trackX + src.endX + 4
          const x2 = trackX + dst.x - 6
          let bend
          if (x2 >= x1 + 10) bend = x1 + Math.max(10, Math.min(42, (x2 - x1) / 2))
          else bend = x1 + 16
          const points = [[x1, y1], [bend, y1], [bend, y2], [x2, y2]]
          const path = boardRoundedPath(points, 6)
          const dir = x2 >= bend ? 1 : -1
          const head = `M ${x2} ${y2} L ${x2 - 6 * dir} ${y2 - 4} L ${x2 - 6 * dir} ${y2 + 4} Z`
          const contract = asRecord(edgeContractOf(edge))
          const deliverables = asArray(contract.deliverables).map(String).filter(Boolean)
          const verify = asArray(contract.verifyCriteria).map(String).filter(Boolean)
          const iface = asText(contract.interfaceSpec) ?? ''
          const parts = []
          if (deliverables.length > 0) parts.push(`${translate('board.handoffDeliverables')}: ${deliverables.join(', ')}`)
          if (iface !== '') parts.push(`${translate('board.handoffInterface')}: ${iface}`)
          if (verify.length > 0) parts.push(`${translate('board.handoffVerify')}: ${verify.join(', ')}`)
          outEdges.push({
            edgeId, fromTaskId: from, toTaskId: to, raw: edge, status,
            locked: status.locked === true, lockedBy: asText(status.lockedBy) ?? '',
            critical: highlight && criticalSet.has(from) && criticalSet.has(to),
            x1, y1, x2, y2, bend, path, head,
            contractSummary: parts.join(' · '),
            contract: { deliverables, verifyCriteria: verify, interfaceSpec: iface },
          })
        }
        return {
          zoom, now, rowHeight, labelWidth, trackX, chartWidth, width, height, headerHeight,
          rows, edges: outEdges, criticalPath, criticalSet, nowX, nowY: headerHeight,
          criticalText: criticalPath.taskIds.map(id => asText(byId.get(id)?.status.title) ?? id).join(' → '),
        }
      }

      /** Read an edge's handoff contract: canonical spec field, with legacy status fallback. */
      function edgeContractOf(edge) {
        const spec = asRecord(asRecord(edge).spec)
        if (spec.handoffContract !== undefined) return spec.handoffContract
        return asRecord(asRecord(edge).status).handoffContract
      }

      /** Normalize an edge's handoffContract into editable drawer state. */
      function boardContractDraft(edge) {
        const contract = asRecord(edgeContractOf(edge))
        return {
          deliverables: asArray(contract.deliverables).map(String).join('\n'),
          interfaceSpec: asText(contract.interfaceSpec) ?? '',
          verifyCriteria: asArray(contract.verifyCriteria).map(String).join('\n'),
        }
      }

      /**
       * Workspace board (level 1 of the panel): task cards by column across the
       * selected workspace, with dependency, worktree, budget and pause state.
       * Clicking a started card drills into its five-lane pipeline (level 2).
       */
      function BoardTab({ onOpenTask, onOpenPalette, onOpenGoalSession, initialWorkspace, focusTask } = {}) {
        const initialPrefs = ReactRef.useMemo(() => readUiPrefs(), [])
        const loaded = useLoader(async () => {
          const [boardsOutcome, cardsOutcome, edgesOutcome, modelsOutcome] = await Promise.all([
            callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/workspace_board', view: 'full', limit: 50 } }),
            callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/task_card', view: 'full', limit: 200 } }),
            callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/task_edge', view: 'full', limit: 400 } }),
            callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/model', view: 'status', limit: 200 } }),
          ])
          if (boardsOutcome.ok !== true) return { ok: false, error: String(boardsOutcome.error ?? '?') }
          const envelope = asRecord(boardsOutcome.value)
          if (envelope.ok === false) return { ok: false, error: `${asText(envelope.code) ?? 'ERROR'}: ${asText(envelope.message) ?? ''}` }
          const mattersOf = outcome => {
            if (outcome.ok !== true) return []
            const inner = asRecord(outcome.value)
            if (inner.ok === false) return []
            return asArray(asRecord(inner.data).items).map(item => asRecord(item))
          }
          const modelItems = mattersOf(modelsOutcome)
          if (modelItems.length > 0) modelCatalogCache = modelItems
          const snapshot = {
            boards: mattersOf(boardsOutcome),
            cards: mattersOf(cardsOutcome),
            edges: mattersOf(edgesOutcome),
            models: modelItems.length > 0 ? modelItems : modelCatalogCache,
          }
          boardCache = snapshot
          return { ok: true, value: snapshot }
        }, 5000, boardCache)
        const value = asRecord(loaded.value)
        // Ignore stale/non-workspace board rows (for example a "null" board
        // persisted by an older build for a pipeline outside any workspace).
        const boards = asArray(value.boards).filter(matter => {
          const id = asText(asRecord(asRecord(matter).status).workspaceId) ?? ''
          return id !== '' && id !== 'null' && id !== 'undefined'
        })
        const allCards = asArray(value.cards)
        const allEdges = asArray(value.edges)
        // Launched orchestration models come from the live DSH catalog, so the
        // settings picker offers real routes instead of free-text guesses.
        // Memoise by a stable signature: polling must not re-create the option
        // list (a re-created <select> closes while the user is choosing).
        // Keep the last good catalog when a poll comes back empty, so the
        // picker never degrades from a select into a free-text field.
        const modelsFresh = asArray(value.models)
        if (modelsFresh.length > 0) modelCatalogCache = modelsFresh
        const modelsInUse = modelsFresh.length > 0 ? modelsFresh : modelCatalogCache
        const modelsSignature = asArray(modelsInUse).map(entry => {
          const status = asRecord(asRecord(entry).status)
          return `${asText(status.provider) ?? ''}::${asText(status.model) ?? ''}:${status.default === true ? 1 : 0}:${asArray(asRecord(status.reasoning).efforts).map(asRecord).map(effort => asText(effort.id) ?? '').join(',')}`
        }).join('|')
        const modelRoutes = ReactRef.useMemo(() => {
          const seen = new Set()
          return asArray(modelsInUse).map(entry => {
            const status = asRecord(asRecord(entry).status)
            const provider = asText(status.provider) ?? ''
            const model = asText(status.model) ?? ''
            if (provider === '' || model === '') return undefined
            const key = `${provider}::${model}`
            if (seen.has(key)) return undefined
            seen.add(key)
            return {
              key,
              provider,
              providerName: asText(status.providerName) ?? provider,
              model,
              label: `${asText(status.name) ?? model} · ${asText(status.providerName) ?? provider}`,
              default: status.default === true,
              efforts: asArray(asRecord(status.reasoning).efforts).map(asRecord)
                .map(effort => asText(effort.id) ?? '')
                .filter(id => id !== ''),
              defaultEffort: asText(asRecord(status.reasoning).defaultEffort) ?? '',
            }
          }).filter(Boolean).sort((left, right) => (
            left.providerName.localeCompare(right.providerName)
            || left.model.localeCompare(right.model)
            || left.key.localeCompare(right.key)
          ))
        }, [modelsSignature])
        const modelDefaults = modelRoutes.filter(route => route.default === true)
        const [picked, setPickedState] = ReactRef.useState(() => asText(initialWorkspace) ?? initialPrefs.workspaceId ?? '')
        const [formOpen, setFormOpen] = ReactRef.useState(false)
        const [form, setForm] = ReactRef.useState({ title: '', goal: '', template: '', mode: '', priority: '5', timeoutMs: '', deadlineAt: '', depends: [] })
        const [busy, setBusy] = ReactRef.useState('')
        const [note, setNote] = ReactRef.useState(null)
        const [confirmStop, setConfirmStop] = ReactRef.useState(false)
        const [confirmDelete, setConfirmDelete] = ReactRef.useState(null)
        const [expanded, setExpanded] = ReactRef.useState(() => asText(asRecord(focusTask).taskId) ?? '')
        const [menuTaskId, setMenuTaskId] = ReactRef.useState('')
        const [hoverTaskId, setHoverTaskId] = ReactRef.useState('')
        const [draft, setDraft] = ReactRef.useState(null)
        const [budgetOpen, setBudgetOpen] = ReactRef.useState(false)
        const [budgetDraft, setBudgetDraft] = ReactRef.useState({ maxCost: '0', maxFreshTokens: '0' })
        const [conflictTaskId, setConflictTaskId] = ReactRef.useState('')
        const [settingsOpen, setSettingsOpen] = ReactRef.useState(false)
        const [settings, setSettings] = ReactRef.useState({ wipLimit: '3', maxCost: '0', maxFreshTokens: '0', autopilot: false, metaProvider: '', metaModel: '', metaReasoning: '', defaultTimeoutMs: '0', defaultDeadlineAt: '', deadlineAt: '', pauseOnTimeout: true })
        const [boardView, setBoardViewState] = ReactRef.useState(() => initialPrefs.boardView === 'gantt' ? 'gantt' : 'lanes')
        const [selectedEdgeId, setSelectedEdgeId] = ReactRef.useState('')
        const [ganttZoom, setGanttZoomState] = ReactRef.useState(() => initialPrefs.ganttZoom === 'fine' ? 'fine' : 'compact')
        const [highlightCritical, setHighlightCriticalState] = ReactRef.useState(() => initialPrefs.highlightCritical === true)
        const [query, setQueryState] = ReactRef.useState(() => asText(initialPrefs.query) ?? '')
        const [archivedOpen, setArchivedOpenState] = ReactRef.useState(() => initialPrefs.archivedOpen !== false)
        const [archivedTouched, setArchivedTouched] = ReactRef.useState(false)
        const [nowTick, setNowTick] = ReactRef.useState(0)
        const [orchOpen, setOrchOpen] = ReactRef.useState(false)
        const [orchGoal, setOrchGoal] = ReactRef.useState('')
        const [orchPick, setOrchPick] = ReactRef.useState({ route: '', reasoning: '' })
        const [orchPickDirty, setOrchPickDirty] = ReactRef.useState(false)
        const [contractDraft, setContractDraft] = ReactRef.useState(null)
        const [dragSource, setDragSource] = ReactRef.useState('')
        const [hoverTipTaskId, setHoverTipTaskId] = ReactRef.useState('')
        const ganttScrollRef = ReactRef.useRef(null)
        const searchRef = ReactRef.useRef(null)
        const rootRef = ReactRef.useRef(null)
        const hoverTimerRef = ReactRef.useRef(null)
        const setPicked = value => { const next = String(value ?? ''); writeUiPrefs({ workspaceId: next }); setPickedState(next) }
        const setBoardView = value => { const next = value === 'gantt' ? 'gantt' : 'lanes'; writeUiPrefs({ boardView: next }); setBoardViewState(next) }
        const setGanttZoom = value => { const next = value === 'fine' ? 'fine' : 'compact'; writeUiPrefs({ ganttZoom: next }); setGanttZoomState(next) }
        const setHighlightCritical = next => {
          setHighlightCriticalState(current => {
            const value = typeof next === 'function' ? next(current) === true : next === true
            writeUiPrefs({ highlightCritical: value })
            return value
          })
        }
        const setQuery = value => { const next = String(value ?? ''); writeUiPrefs({ query: next }); setQueryState(next) }
        const setArchivedOpen = next => {
          setArchivedTouched(true)
          setArchivedOpenState(current => {
            const value = typeof next === 'function' ? next(current) === true : next === true
            writeUiPrefs({ archivedOpen: value })
            return value
          })
        }
        const clearHoverTip = () => {
          if (hoverTimerRef.current !== null) {
            clearTimeout(hoverTimerRef.current)
            hoverTimerRef.current = null
          }
          setHoverTipTaskId('')
        }
        const startHoverTip = taskId => {
          if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current)
          setHoverTipTaskId('')
          const timer = setTimeout(() => {
            hoverTimerRef.current = null
            setHoverTipTaskId(taskId)
          }, 400)
          if (typeof timer?.unref === 'function') timer.unref()
          hoverTimerRef.current = timer
        }
        ReactRef.useEffect(() => {
          if (expanded === '') return
          const root = rootRef.current
          if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') return
          for (const node of root.querySelectorAll('[data-pm-task-card]')) {
            if (node.getAttribute?.('data-pm-task-card') === expanded) { node.scrollIntoView?.({ block: 'nearest' }); break }
          }
        }, [expanded])
        const laneScrollRef = ReactRef.useRef(asRecord(initialPrefs.laneScroll))
        const saveLaneScroll = (column, offset) => {
          const value = Math.max(0, Number(offset) || 0)
          laneScrollRef.current = { ...laneScrollRef.current, [column]: value }
          writeUiPrefs({ laneScroll: laneScrollRef.current })
        }
        const workspaceOf = matter => asText(asRecord(asRecord(matter).status).workspaceId) ?? ''
        const chosen = boards.find(matter => workspaceOf(matter) === picked) ?? boards[0]
        const boardStatus = asRecord(asRecord(chosen).status)
        const workspaceId = asText(boardStatus.workspaceId) ?? ''
        ReactRef.useEffect(() => {
          const root = rootRef.current
          if (root === null || root === undefined || typeof root.querySelector !== 'function') return
          const cols = root.querySelector('[data-pm-board-cols]')
          if (cols !== null && cols !== undefined && Number(initialPrefs.scrollLeft) > 0) cols.scrollLeft = Number(initialPrefs.scrollLeft)
          if (boardView !== 'lanes') return
          const saved = asRecord(initialPrefs.laneScroll)
          for (const column of BOARD_LANES) {
            const section = root.querySelector(`[data-pm-board-column="${column}"]`)
            const top = Number(saved[column]) || 0
            if (section !== null && section !== undefined && top > 0) section.scrollTop = top
          }
        }, [boardView, workspaceId])
        const boardUri = asText(asRecord(chosen).uri) ?? `pm://dsh/workspace_board/${encodeURIComponent(workspaceId)}`
        const cards = allCards.filter(card => asText(asRecord(asRecord(card).status).workspaceId) === workspaceId)
        const edges = allEdges.filter(edge => asText(asRecord(asRecord(edge).status).workspaceId) === workspaceId)
        const searchTokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
        const visibleCards = searchTokens.length === 0 ? cards : cards.filter(card => {
          const status = asRecord(asRecord(card).status)
          const worktree = asRecord(status.worktree)
          const haystack = [cleanTaskTitle(status), status.title, status.goal, status.taskId, status.priority, status.column, worktree.branch].map(value => String(value ?? '')).join(' ').toLowerCase()
          return searchTokens.every(token => haystack.includes(token))
        })
        const queryActive = searchTokens.length > 0
        const xrayOf = (() => {
          if (hoverTaskId === '') return null
          const forward = new Map()
          const backward = new Map()
          for (const edge of edges) {
            const from = asText(asRecord(asRecord(edge).status).fromTaskId) ?? ''
            const to = asText(asRecord(asRecord(edge).status).toTaskId) ?? ''
            if (from === '' || to === '') continue
            if (!forward.has(from)) forward.set(from, [])
            if (!backward.has(to)) backward.set(to, [])
            forward.get(from).push(to)
            backward.get(to).push(from)
          }
          const seen = new Set([hoverTaskId])
          const walk = (start, map) => {
            const queue = [start]
            while (queue.length > 0) {
              const current = queue.shift()
              for (const next of map.get(current) ?? []) {
                if (seen.has(next)) continue
                seen.add(next)
                queue.push(next)
              }
            }
          }
          walk(hoverTaskId, forward)
          walk(hoverTaskId, backward)
          return seen
        })()
        const buckets = boardBuckets(boardStatus, visibleCards)
        const wipLimit = Number(boardStatus.wipLimit) || 0
        const wipCount = Number(boardStatus.wipCount) || 0
        const budget = asRecord(boardStatus.budget)
        const paused = boardStatus.paused === true
        const emergencyStopped = boardStatus.emergencyStopped === true
        const pausedReason = asText(boardStatus.pauseReason) ?? '—'
        const timePolicy = asRecord(boardStatus.timePolicy)
        const timePaused = boardStatus.timePaused === true
        const timeInfo = asRecord(boardStatus.time)
        const maxCost = Number(budget.maxCost) || 0
        const maxFreshTokens = Number(budget.maxFreshTokens) || 0
        const metrics = budgetMetrics(budget, translate)
        const hasRunning = cards.some(card => {
          const status = asRecord(asRecord(card).status)
          if (status.merged === true || status.archived === true) return false
          return status.column === 'running' || status.column === 'validating' || asText(status.sessionId) !== undefined
        })
        const showPause = paused !== true && hasRunning
        const titleOf = id => {
          const found = cards.find(card => asText(asRecord(asRecord(card).status).taskId) === id)
          return asText(asRecord(asRecord(found).status).title) ?? id
        }
        const cardUriOf = card => asText(asRecord(card).uri) ?? `pm://dsh/task_card/${encodeURIComponent(asText(asRecord(asRecord(card).status).taskId) ?? '')}`
        const edgeIdOf = edge => asText(asRecord(asRecord(edge).status).edgeId) ?? asText(asRecord(edge).id) ?? ''
        const edgeUriOf = edge => asText(asRecord(edge).uri) ?? `pm://dsh/task_edge/${encodeURIComponent(edgeIdOf(edge))}`
        const metaOrchestrator = asRecord(boardStatus.metaOrchestrator)
        const nowMsRaw = Date.now()
        const plan = asRecord(boardStatus.plan)
        const planStatus = asText(plan.status) ?? ''
        const planPending = planStatus === 'pending'
        const planSummary = asRecord(plan.summary)
        const planGoal = asText(plan.goal) ?? asText(metaOrchestrator.lastGoal) ?? ''
        const planningSince = asText(metaOrchestrator.planningSince) ?? asText(plan.requestedAt) ?? ''
        const planningSinceMs = planningSince === '' ? Number.NaN : new Date(planningSince).getTime()
        const planSeconds = Number.isFinite(planningSinceMs) ? Math.max(0, Math.round((nowMsRaw - planningSinceMs) / 1000)) : 0
        const planLabels = asArray(planSummary.criticalPathLabels).map(String).filter(Boolean)
        const orchestratorEvents = asArray(boardStatus.orchestratorEvents).map(asRecord)
        const selectedEdge = edges.find(edge => edgeIdOf(edge) === selectedEdgeId)
        const nowMs = Date.now() + nowTick * 0
        const gantt = boardView === 'gantt' ? ganttLayout(visibleCards, edges, { now: nowMs, zoom: ganttZoom, highlightCritical, criticalPath: boardStatus.criticalPath }) : null
        const ganttNowX = gantt === null ? 0 : gantt.nowX
        const orchRoute = asRecord(metaOrchestrator.model)
        const orchRouteText = asText(orchRoute.provider) === undefined ? '' : translate('board.orchestratorRoute', { provider: asText(orchRoute.provider) ?? '?', model: asText(orchRoute.model) ?? '?', source: asText(orchRoute.source) ?? 'default' })
        const orchStatusRaw = asText(metaOrchestrator.status) ?? 'unbound'
        const orchStatusText = orchStatusRaw === 'error' ? translate('board.orchestratorError') : translate('board.orchestratorStatus', { status: orchStatusRaw })
        const planPathText = ganttLayout(cards, edges, { now: nowMs, zoom: 'compact' }).criticalText
        const planPathLabel = planLabels.length > 0 ? planLabels.join(' → ') : (planPathText === '' ? translate('board.criticalPathEmpty') : planPathText)
        const planTaskCount = Number(plan.taskCount ?? asArray(plan.taskIds).length) || 0
        const planEdgeCount = Number(plan.edgeCount ?? asArray(plan.edgeIds).length) || 0
        const planParallel = Number(plan.maxParallelism ?? planSummary.maxParallelism ?? boardStatus.maxParallelism) || 0
        const planSummaryText = translate('board.planSummary', { tasks: String(planTaskCount), edges: String(planEdgeCount), parallel: String(planParallel), path: planPathLabel })
        const planRisks = asArray(planSummary.risks ?? plan.risks).map(String).filter(Boolean)
        const planErrorText = asText(metaOrchestrator.lastError) ?? asText(plan.summary) ?? ''
        const planBannerText = planStatus === 'pending' ? translate('board.planPending', { tasks: String(planTaskCount), edges: String(planEdgeCount) })
          : planStatus === 'planning' ? translate('board.planWaitingFor', { seconds: String(planSeconds) })
          : planStatus === 'approved' ? translate('board.planApproved', { tasks: String(planTaskCount), edges: String(planEdgeCount) })
          : planStatus === 'auto_started' ? translate('board.planAutoStarted', { tasks: String(planTaskCount), edges: String(planEdgeCount) })
          : planStatus === 'completed' ? translate('board.planCompleted', { tasks: String(planTaskCount), edges: String(planEdgeCount) })
          : planStatus === 'dismissed' ? translate('board.planDismissed')
          : planStatus === 'failed' ? translate('board.planFailed', { message: planErrorText === '' ? 'unknown' : planErrorText })
          : planStatus

        const run = async (key, successKey, invoke) => {
          if (busy !== '') return false
          setBusy(key)
          setNote(null)
          // A host call that never settles would leave every board control
          // disabled forever; bound it so the note surfaces a retryable error.
          let timer = null
          const timeout = new Promise(resolve => {
            timer = setTimeout(() => resolve({ ok: false, error: translate('board.timeout', { seconds: '120' }) }), 120000)
            if (typeof timer?.unref === 'function') timer.unref()
          })
          let outcome
          try { outcome = await Promise.race([invoke(), timeout]) } catch (error) { outcome = { ok: false, error: String(error?.message ?? error) } }
          if (timer !== null) clearTimeout(timer)
          setBusy('')
          if (outcome.ok !== true) {
            setNote({ text: translate('board.errorPrefix', { message: String(outcome.error ?? '?') }), error: true })
            return false
          }
          const envelope = asRecord(outcome.value)
          if (envelope.ok === false) {
            setNote({ text: translate('board.errorPrefix', { message: `${asText(envelope.code) ?? 'ERROR'}: ${asText(envelope.message) ?? ''}` }), error: true })
            return false
          }
          setNote({ text: translate(successKey), error: false })
          loaded.reload()
          return true
        }
        const invokeUri = (uri, action, args, key, successKey) => run(key, successKey, () => callHost(ctx, 'pm/verb', { verb: 'invoke', args: { uri, action, args: args ?? {} } }))
        const boardAction = (action, args, successKey) => invokeUri(boardUri, action, args, action, successKey)
        const isArmed = (kind, id) => confirmDelete !== null && confirmDelete.kind === kind && confirmDelete.id === id
        const armConfirmDelete = (kind, id) => {
          setConfirmDelete(current => current !== null && current.kind === kind && current.id === id ? null : { kind, id })
          setNote({ text: translate('board.confirmDeleteHint'), error: false })
        }
        const deleteTask = card => {
          const taskId = asText(asRecord(asRecord(card).status).taskId) ?? ''
          if (!isArmed('task', taskId)) { armConfirmDelete('task', taskId); return }
          setConfirmDelete(null)
          setMenuTaskId('')
          return run('delete', 'board.deleted', () => callHost(ctx, 'pm/verb', { verb: 'delete', args: { uri: cardUriOf(card) } }))
        }
        const archiveTask = card => {
          const taskId = asText(asRecord(asRecord(card).status).taskId) ?? ''
          if (!isArmed('archive', taskId)) { armConfirmDelete('archive', taskId); return }
          setConfirmDelete(null)
          setMenuTaskId('')
          return run('archive', 'board.archived', () => callHost(ctx, 'pm/verb', { verb: 'invoke', args: { uri: cardUriOf(card), action: 'archive', args: {} } }))
        }
        const terminateTask = card => {
          const taskId = asText(asRecord(asRecord(card).status).taskId) ?? ''
          if (!isArmed('terminate', taskId)) { armConfirmDelete('terminate', taskId); return }
          setConfirmDelete(null)
          setMenuTaskId('')
          return run('terminate', 'board.terminated', () => callHost(ctx, 'pm/verb', { verb: 'invoke', args: { uri: cardUriOf(card), action: 'terminate', args: {} } }))
        }
        const openDraft = card => {
          const status = asRecord(asRecord(card).status)
          const taskId = asText(status.taskId) ?? ''
          if (taskId === '') return
          const incoming = edges.filter(edge => asText(asRecord(asRecord(edge).status).toTaskId) === taskId)
          setDraft({
            taskId,
            title: cleanTaskTitle(status) === translate('board.untitled') ? '' : cleanTaskTitle(status),
            goal: asText(status.goal) ?? '',
            template: asText(status.template) ?? '',
            mode: asText(status.mode) ?? '',
            priority: String(Number(status.priority) || 0),
            depends: incoming.map(edge => asText(asRecord(asRecord(edge).status).fromTaskId) ?? '').filter(Boolean),
            contracts: incoming.map(edge => {
              const contractDraft = boardContractDraft(edge)
              const summary = [contractDraft.interfaceSpec, ...contractDraft.deliverables.split('\n'), ...contractDraft.verifyCriteria.split('\n')].map(item => String(item).trim()).filter(Boolean).join(' · ').slice(0, 90)
              return {
                edgeId: edgeIdOf(edge),
                fromTaskId: asText(asRecord(asRecord(edge).status).fromTaskId) ?? '',
                fromTitle: titleOf(asText(asRecord(asRecord(edge).status).fromTaskId) ?? ''),
                lockedBy: asRecord(asRecord(asRecord(edge).status).handoffContract).lockedBy ?? null,
                summary,
              }
            }),
          })
          setMenuTaskId('')
          setOrchOpen(false)
          setSelectedEdgeId('')
          setContractDraft(null)
          setFormOpen(false)
          setSettingsOpen(false)
          setBudgetOpen(false)
        }
        const closeDraft = () => { setDraft(null); setConfirmDelete(current => current !== null && current.kind === 'draft' ? null : current) }
        const saveDraft = async () => {
          if (draft === null || busy !== '') return
          const title = String(draft.title ?? '').trim()
          const goal = String(draft.goal ?? '').trim()
          if (title === '' || goal === '') {
            setNote({ text: translate('board.errorPrefix', { message: translate('board.titleAndGoal') }), error: true })
            return
          }
          const card = cards.find(item => asText(asRecord(asRecord(item).status).taskId) === draft.taskId)
          if (card === undefined) { setDraft(null); loaded.reload(); return }
          setBusy('draft-save')
          setNote(null)
          try {
            const spec = { title, goal, priority: Number(draft.priority) || 0 }
            if (String(draft.template ?? '') !== '') spec.template = String(draft.template)
            if (String(draft.mode ?? '') !== '') spec.mode = String(draft.mode)
            const updated = await callHost(ctx, 'pm/verb', { verb: 'update', args: { uri: cardUriOf(card), spec } })
            if (updated.ok !== true || asRecord(updated.value).ok === false) {
              const inner = asRecord(updated.value)
              const message = updated.ok !== true ? String(updated.error ?? '?') : `${asText(inner.code) ?? 'ERROR'}: ${asText(inner.message) ?? ''}`
              setNote({ text: translate('board.errorPrefix', { message }), error: true })
              return
            }
            const failures = []
            const current = edges.filter(edge => asText(asRecord(asRecord(edge).status).toTaskId) === draft.taskId)
            const wanted = new Set(asArray(draft.depends).map(String).filter(Boolean))
            for (const edge of current) {
              const fromId = asText(asRecord(asRecord(edge).status).fromTaskId) ?? ''
              if (wanted.has(fromId)) continue
              const removed = await callHost(ctx, 'pm/verb', { verb: 'delete', args: { uri: edgeUriOf(edge) } })
              if (removed.ok !== true || asRecord(removed.value).ok === false) {
                const inner = asRecord(removed.value)
                failures.push(`${fromId} → ${draft.taskId}: ${removed.ok !== true ? String(removed.error ?? '?') : `${asText(inner.code) ?? 'ERROR'}: ${asText(inner.message) ?? ''}`}`)
              }
            }
            const existingFroms = new Set(current.map(edge => asText(asRecord(asRecord(edge).status).fromTaskId) ?? ''))
            for (const fromId of wanted) {
              if (existingFroms.has(fromId)) continue
              const created = await callHost(ctx, 'pm/verb', { verb: 'create', args: { kind: 'dsh/task_edge', spec: { workspaceId, fromTaskId: fromId, toTaskId: draft.taskId, handoffContract: { deliverables: [], verifyCriteria: [], interfaceSpec: '' } } } })
              if (created.ok !== true || asRecord(created.value).ok === false) {
                const inner = asRecord(created.value)
                failures.push(`${fromId} → ${draft.taskId}: ${created.ok !== true ? String(created.error ?? '?') : `${asText(inner.code) ?? 'ERROR'}: ${asText(inner.message) ?? ''}`}`)
              }
            }
            loaded.reload()
            if (failures.length === 0) {
              setDraft(null)
              setNote({ text: translate('board.draftSaved'), error: false })
            } else {
              setNote({ text: translate('board.errorPrefix', { message: failures.join('; ') }), error: true })
            }
          } catch (error) {
            setNote({ text: translate('board.errorPrefix', { message: String(error?.message ?? error) }), error: true })
          } finally {
            setBusy('')
          }
        }
        const startDraft = async () => {
          if (draft === null || busy !== '') return
          const card = cards.find(item => asText(asRecord(asRecord(item).status).taskId) === draft.taskId)
          if (card === undefined) { setDraft(null); loaded.reload(); return }
          const done = await invokeUri(cardUriOf(card), 'start', {}, 'draft-start', 'board.started')
          if (done === true) setDraft(null)
        }
        const openBudget = () => {
          setBudgetDraft({ maxCost: String(maxCost), maxFreshTokens: String(maxFreshTokens) })
          setBudgetOpen(true)
          setMenuTaskId('')
          setSettingsOpen(false)
          setOrchOpen(false)
          setSelectedEdgeId('')
          setContractDraft(null)
          setFormOpen(false)
        }
        const saveBudget = () => {
          const nextMaxCost = Math.max(0, Number(budgetDraft.maxCost) || 0)
          const nextMaxFresh = Math.max(0, Number(budgetDraft.maxFreshTokens) || 0)
          return run('budget-save', 'board.budgetSaved', async () => {
            const outcome = await callHost(ctx, 'pm/verb', { verb: 'invoke', args: { uri: boardUri, action: 'configure', args: { workspaceBudget: { maxCost: nextMaxCost, maxFreshTokens: nextMaxFresh } } } })
            if (outcome.ok === true && asRecord(outcome.value).ok !== false) setBudgetOpen(false)
            return outcome
          })
        }
        const openConflict = card => {
          const taskId = asText(asRecord(asRecord(card).status).taskId) ?? ''
          if (taskId === '') return
          setConflictTaskId(taskId)
          setMenuTaskId('')
        }
        const deleteEdge = edge => {
          const edgeId = edgeIdOf(edge)
          if (!isArmed('edge', edgeId)) { armConfirmDelete('edge', edgeId); return }
          setConfirmDelete(null)
          return run('edge-delete', 'board.deleted', () => callHost(ctx, 'pm/verb', { verb: 'delete', args: { uri: edgeUriOf(edge) } }))
        }
        const closeContract = () => {
          setSelectedEdgeId('')
          setContractDraft(null)
          setConfirmDelete(current => current !== null && current.kind === 'contract' ? null : current)
        }
        const openContract = edge => {
          setSelectedEdgeId(edgeIdOf(edge))
          setContractDraft(boardContractDraft(edge))
          setOrchOpen(false)
        }
        const saveContract = async () => {
          if (selectedEdge === undefined || contractDraft === null) return
          await run('contract-save', 'board.handoffSaved', () => callHost(ctx, 'pm/verb', {
            verb: 'update',
            args: {
              uri: edgeUriOf(selectedEdge),
              spec: {
                handoffContract: {
                  deliverables: boardLines(contractDraft.deliverables),
                  interfaceSpec: String(contractDraft.interfaceSpec ?? '').trim(),
                  verifyCriteria: boardLines(contractDraft.verifyCriteria),
                },
              },
            },
          }))
        }
        const toggleContractLock = async () => {
          if (selectedEdge === undefined) return
          const locked = asRecord(asRecord(selectedEdge).status).locked === true
          await invokeUri(edgeUriOf(selectedEdge), locked ? 'unlock' : 'lock', {}, 'contract-lock', 'board.saved')
        }
        const deleteContractEdge = async () => {
          if (selectedEdge === undefined) return
          const edgeId = edgeIdOf(selectedEdge)
          if (!isArmed('contract', edgeId)) { armConfirmDelete('contract', edgeId); return }
          setConfirmDelete(null)
          const done = await run('contract-delete', 'board.contractDeleted', () => callHost(ctx, 'pm/verb', { verb: 'delete', args: { uri: edgeUriOf(selectedEdge) } }))
          if (done === true) { setSelectedEdgeId(''); setContractDraft(null) }
        }
        const requestPlan = async (goalOverride) => {
          const goal = String(typeof goalOverride === 'string' ? goalOverride : orchGoal).trim()
          if (goal === '') {
            setNote({ text: translate('board.errorPrefix', { message: translate('board.orchestratorNeedGoal') }), error: true })
            return
          }
          // Re-sending while a plan waits (or a turn is stuck) replaces it
          // instead of failing behind the old plan.
          const supersede = planStatus === 'pending' || planStatus === 'planning'
          const done = await run('request_plan', 'board.planRequested', () => callHost(ctx, 'pm/verb', { verb: 'invoke', args: { uri: boardUri, action: 'request_plan', args: { goal, supersede } } }))
          if (done === true) setOrchGoal('')
        }
        const cancelPlanning = () => boardAction('dismiss_plan', {}, 'board.planCancelMsg')
        const approvePlan = () => boardAction('approve_plan', {}, 'board.planApprovedMsg')
        const dismissPlan = () => boardAction('dismiss_plan', {}, 'board.planDismissedMsg')
        // The orchestrator drawer carries its own route picker so a model can be
        // switched without opening the full settings form.
        const openOrchestratorDrawer = () => {
          const override = asRecord(metaOrchestrator.overrideModel)
          const provider = asText(override.provider) ?? ''
          const model = asText(override.model) ?? ''
          setOrchPick({ route: provider !== '' && model !== '' ? `${provider}::${model}` : '', reasoning: asText(override.reasoningEffort) ?? '' })
          setOrchPickDirty(false)
          setOrchOpen(true)
        }
        // The override can change from another surface (settings form, meta
        // orchestrator fallback) while the drawer stays open: mirror it until a
        // human edits the picker locally.
        const orchOverrideKey = `${asText(asRecord(metaOrchestrator.overrideModel).provider) ?? ''}::${asText(asRecord(metaOrchestrator.overrideModel).model) ?? ''}::${asText(asRecord(metaOrchestrator.overrideModel).reasoningEffort) ?? ''}`
        ReactRef.useEffect(() => {
          if (orchOpen !== true || orchPickDirty === true) return
          const override = asRecord(metaOrchestrator.overrideModel)
          const provider = asText(override.provider) ?? ''
          const model = asText(override.model) ?? ''
          const route = provider !== '' && model !== '' ? `${provider}::${model}` : ''
          const reasoning = asText(override.reasoningEffort) ?? ''
          setOrchPick(current => (String(current.route ?? '') === route && String(current.reasoning ?? '') === reasoning ? current : { route, reasoning }))
        }, [orchOpen, orchPickDirty, orchOverrideKey])
        const applyOrchestratorModel = () => {
          const route = String(orchPick.route ?? '')
          const separator = route.indexOf('::')
          const provider = separator === -1 ? route : route.slice(0, separator)
          const model = separator === -1 ? '' : route.slice(separator + 2)
          const reasoning = String(orchPick.reasoning ?? '').trim()
          const next = provider !== '' && model !== '' ? { provider, model, ...(reasoning === '' ? {} : { reasoningEffort: reasoning }) } : null
          setOrchOpen(false)
          return boardAction('configure', { metaOrchestratorModel: next }, 'board.orchestratorModelSaved')
        }
        const dropOnGanttRow = async (event, toTaskId) => {
          event?.preventDefault?.()
          let fromTaskId = dragSource
          if (fromTaskId === '') {
            try { fromTaskId = String(event?.dataTransfer?.getData?.('text/plain') ?? '') } catch { fromTaskId = '' }
          }
          setDragSource('')
          if (fromTaskId === '' || fromTaskId === toTaskId) return
          const existing = edges.find(edge => {
            const st = asRecord(asRecord(edge).status)
            return asText(st.fromTaskId) === fromTaskId && asText(st.toTaskId) === toTaskId
          })
          if (existing !== undefined) {
            const done = await run('gantt-unlink', 'board.ganttUnlinked', () => callHost(ctx, 'pm/verb', { verb: 'delete', args: { uri: edgeUriOf(existing) } }))
            if (done === true && selectedEdgeId === edgeIdOf(existing)) closeContract()
            return
          }
          await run('gantt-link', 'board.ganttLinked', () => callHost(ctx, 'pm/verb', {
            verb: 'create',
            args: { kind: 'dsh/task_edge', spec: { workspaceId, fromTaskId, toTaskId, handoffContract: { deliverables: [], verifyCriteria: [], interfaceSpec: '' } } },
          }))
        }
        const dropOnCard = async (event, toTaskId) => {
          event?.preventDefault?.()
          event?.stopPropagation?.()
          let fromTaskId = dragSource
          if (fromTaskId === '') {
            try { fromTaskId = String(event?.dataTransfer?.getData?.('text/plain') ?? '') } catch { fromTaskId = '' }
          }
          setDragSource('')
          if (fromTaskId === '' || fromTaskId === toTaskId || linkCreatesCycle(edges, fromTaskId, toTaskId)) return
          const existing = edges.find(edge => {
            const st = asRecord(asRecord(edge).status)
            return asText(st.fromTaskId) === fromTaskId && asText(st.toTaskId) === toTaskId
          })
          if (existing !== undefined) return
          await run('port-link', 'board.ganttLinked', () => callHost(ctx, 'pm/verb', {
            verb: 'create',
            args: { kind: 'dsh/task_edge', spec: { workspaceId, fromTaskId, toTaskId, handoffContract: { deliverables: [], verifyCriteria: [], interfaceSpec: '' } } },
          }))
        }
        const locateNow = () => {
          setNowTick(tick => tick + 1)
          const scroller = ganttScrollRef.current
          if (scroller !== null && scroller !== undefined && typeof scroller.scrollTo === 'function') {
            scroller.scrollTo({ left: Math.max(0, ganttNowX - 160), behavior: 'smooth' })
          }
        }

        const createTask = async () => {
          if (busy !== '') return
          const title = form.title.trim()
          const goal = form.goal.trim()
          if (title === '' || goal === '') {
            setNote({ text: translate('board.errorPrefix', { message: translate('board.titleAndGoal') }), error: true })
            return
          }
          setBusy('create')
          setNote(null)
          try {
            const spec = { workspaceId, title, goal, priority: Number(form.priority) || 0 }
            if (form.template !== '') spec.template = form.template
            if (form.mode !== '') spec.mode = form.mode
            if (String(form.timeoutMs ?? '').trim() !== '') spec.timeoutMs = Number(form.timeoutMs)
            if (String(form.deadlineAt ?? '').trim() !== '') spec.deadlineAt = String(form.deadlineAt).trim()
            const created = await callHost(ctx, 'pm/verb', { verb: 'create', args: { kind: 'dsh/task_card', spec } })
            if (created.ok !== true || asRecord(created.value).ok === false) {
              const message = created.ok !== true
                ? String(created.error ?? '?')
                : `${asText(asRecord(created.value).code) ?? 'ERROR'}: ${asText(asRecord(created.value).message) ?? ''}`
              setNote({ text: translate('board.errorPrefix', { message }), error: true })
              return
            }
            const createdId = asText(asRecord(asRecord(created.value).data).taskId)
            const depFailures = []
            if (createdId !== undefined) {
              for (const fromId of form.depends) {
                const edge = await callHost(ctx, 'pm/verb', { verb: 'create', args: { kind: 'dsh/task_edge', spec: { workspaceId, fromTaskId: fromId, toTaskId: createdId, handoffContract: { deliverables: [], verifyCriteria: [], interfaceSpec: '' } } } })
                if (edge.ok !== true || asRecord(edge.value).ok === false) {
                  const inner = asRecord(edge.value)
                  depFailures.push(`${fromId} → ${createdId}: ${edge.ok !== true ? String(edge.error ?? '?') : `${asText(inner.code) ?? 'ERROR'}: ${asText(inner.message) ?? ''}`}`)
                }
              }
            }
            setForm({ title: '', goal: '', template: '', mode: '', priority: '5', timeoutMs: '', deadlineAt: '', depends: [] })
            setFormOpen(false)
            setNote(depFailures.length === 0
              ? { text: translate('board.created'), error: false }
              : { text: translate('board.errorPrefix', { message: depFailures.join('; ') }), error: true })
            loaded.reload()
          } catch (error) {
            setNote({ text: translate('board.errorPrefix', { message: String(error?.message ?? error) }), error: true })
          } finally {
            setBusy('')
          }
        }

        const openSettings = () => {
          const budgetConfig = asRecord(boardStatus.workspaceBudget)
          const override = asRecord(metaOrchestrator.overrideModel)
          setSettings({
            wipLimit: String(wipLimit || 3),
            maxCost: String(Number(budgetConfig.maxCost ?? budget.maxCost) || 0),
            maxFreshTokens: String(Number(budgetConfig.maxFreshTokens ?? budget.maxFreshTokens) || 0),
            autopilot: boardStatus.autopilot === true,
            metaProvider: asText(override.provider) ?? '',
            metaModel: asText(override.model) ?? '',
            metaReasoning: asText(override.reasoningEffort) ?? '',
            defaultTimeoutMs: String(Number(timePolicy.defaultTimeoutMs) || 0),
            defaultDeadlineAt: asText(timePolicy.defaultDeadlineAt) ?? '',
            deadlineAt: asText(timePolicy.deadlineAt) ?? '',
            pauseOnTimeout: timePolicy.pauseOnTimeout !== false,
          })
          setSettingsOpen(true)
          setFormOpen(false)
          setBudgetOpen(false)
          setOrchOpen(false)
          setSelectedEdgeId('')
          setContractDraft(null)
          setMenuTaskId('')
        }
        const saveSettings = async () => {
          const provider = settings.metaProvider.trim()
          const model = settings.metaModel.trim()
          const reasoning = settings.metaReasoning.trim()
          const ok = await boardAction('configure', {
            wipLimit: Math.max(1, Math.min(32, Number(settings.wipLimit) || 1)),
            workspaceBudget: { maxCost: Math.max(0, Number(settings.maxCost) || 0), maxFreshTokens: Math.max(0, Number(settings.maxFreshTokens) || 0) },
            autopilot: settings.autopilot === true,
            metaOrchestratorModel: provider !== '' && model !== '' ? { provider, model, ...(reasoning === '' ? {} : { reasoningEffort: reasoning }) } : null,
            timePolicy: {
              defaultTimeoutMs: Math.max(0, Number(settings.defaultTimeoutMs) || 0),
              defaultDeadlineAt: String(settings.defaultDeadlineAt ?? '').trim() === '' ? null : String(settings.defaultDeadlineAt).trim(),
              deadlineAt: String(settings.deadlineAt ?? '').trim() === '' ? null : String(settings.deadlineAt).trim(),
              pauseOnTimeout: settings.pauseOnTimeout === true,
            },
          }, 'board.configured')
          if (ok === true) setSettingsOpen(false)
        }
        const stopAll = async () => {
          if (confirmStop !== true) { setConfirmStop(true); return }
          await invokeUri(boardUri, 'emergency_stop_all', { reason: 'emergency stop from workspace board' }, 'emergency_stop_all', 'board.stopped')
          setConfirmStop(false)
        }
        const handleBoardKeyDown = event => {
          const key = String(event?.key ?? '')
          if (key === 'Escape') {
            if (selectedEdgeId !== '' || contractDraft !== null) { event?.preventDefault?.(); event?.stopPropagation?.(); closeContract(); return }
            if (draft !== null) { event?.preventDefault?.(); event?.stopPropagation?.(); closeDraft(); return }
            if (budgetOpen) { event?.preventDefault?.(); event?.stopPropagation?.(); setBudgetOpen(false); return }
            if (conflictTaskId !== '') { event?.preventDefault?.(); event?.stopPropagation?.(); setConflictTaskId(''); return }
            if (orchOpen) { event?.preventDefault?.(); event?.stopPropagation?.(); setOrchOpen(false); return }
            if (settingsOpen) { event?.preventDefault?.(); event?.stopPropagation?.(); setSettingsOpen(false); return }
            if (formOpen) { event?.preventDefault?.(); event?.stopPropagation?.(); setFormOpen(false); return }
            if (menuTaskId !== '') { event?.preventDefault?.(); event?.stopPropagation?.(); setMenuTaskId(''); setConfirmDelete(null); return }
            if (confirmDelete !== null) { event?.preventDefault?.(); event?.stopPropagation?.(); setConfirmDelete(null); setNote(null); return }
            if (confirmStop) { event?.preventDefault?.(); event?.stopPropagation?.(); setConfirmStop(false); return }
            if (query !== '') { event?.preventDefault?.(); event?.stopPropagation?.(); setQuery(''); return }
            return
          }
          if (key === '/' && event?.ctrlKey !== true && event?.metaKey !== true && event?.altKey !== true) {
            const tag = String(event?.target?.tagName ?? '').toLowerCase()
            if (tag === 'input' || tag === 'textarea' || tag === 'select' || event?.target?.isContentEditable === true) return
            if (formOpen || settingsOpen || orchOpen || selectedEdgeId !== '' || draft !== null || budgetOpen || conflictTaskId !== '' || menuTaskId !== '') return
            event?.preventDefault?.()
            searchRef.current?.focus?.()
          }
        }

        const field = (key, label, control) => h('label', { key, className: 'pmv2-board-field' }, [h('span', { key: 'label' }, label), control])
        const act = (key, label, onClick, { kind, disabled, armed } = {}) => h('button', {
          key, type: 'button',
          className: `pmv2-board-btn${kind === undefined ? '' : ` pmv2-board-btn--${kind}`}${armed === true ? ' pmv2-board-btn--confirm' : ''}`,
          'data-pm-card-action': key,
          'data-pm-card-action-armed': armed === true ? 'true' : 'false',
          disabled: busy !== '' || disabled === true,
          onClick: event => { event?.stopPropagation?.(); onClick() },
        }, label)

        const renderTaskDetail = (status, taskId) => {
          const legacy = status.legacy === true
          const merged = status.merged === true
          const archived = status.archived === true
          const verdict = asText(asRecord(status.validation).verdict)
          const worktree = asRecord(status.worktree)
          const createdBy = asText(status.createdBy) ?? 'human'
          const upstream = asArray(status.upstream).map(entry => asRecord(entry))
          const downstream = asArray(status.downstream).map(entry => asRecord(entry))
          const labelOf = entry => asText(entry.title) ?? asText(entry.taskId) ?? '?'
          const contract = asRecord(status.validateContract)
          const contractLines = ['output', 'acceptance', 'input'].map(name => asText(contract[name])).filter(line => line !== undefined && line !== '')
          const conflictFiles = asArray(worktree.conflictFiles).map(String)
          const worktreeMode = asText(worktree.mode) ?? ''
          const dueAt = asText(status.dueAt)
          const timeoutMs = Number(status.timeoutMs) || 0
          const timeBits = []
          if (dueAt !== undefined) timeBits.push(`${translate('board.dueAt')} ${dueAt}`)
          if (timeoutMs > 0) timeBits.push(`${translate('board.timeout')} ${timeoutMs}ms`)
          if (status.overdue === true) timeBits.push(`⚠ ${translate('board.overdue')}`)
          if (status.timedOut === true) timeBits.push(translate('board.timedOut'))
          if (asText(status.deadlineMissedAt) !== undefined) timeBits.push(translate('board.deadlineMissed'))
          return h('div', { key: 'detail', className: 'pmv2-board-detail', 'data-pm-task-detail': taskId, onClick: event => event?.stopPropagation?.() }, [
            h('span', { key: 'goal' }, [h('b', { key: 'b' }, translate('board.goal')), ` ${asText(status.goal) ?? translate('board.noGoal')}`]),
            h('span', { key: 'created' }, `${translate('board.createdBy')}: ${createdBy}`),
            asText(status.estimate) === undefined ? null : h('span', { key: 'estimate', 'data-pm-task-estimate': String(status.estimate) }, `${translate('board.estimate')}: ${status.estimate}`),
            timeBits.length === 0 ? null : h('span', { key: 'time', 'data-pm-task-time': '1' }, [h('b', { key: 'b' }, `${translate('board.deadline')}:`), ` ${timeBits.join(' · ')}`]),
            upstream.length === 0 ? null : h('span', { key: 'up', 'data-pm-task-upstream': '1' }, [h('b', { key: 'b' }, `${translate('board.upstream')}:`), ` ${upstream.map(labelOf).join(', ')}`]),
            downstream.length === 0 ? null : h('span', { key: 'down', 'data-pm-task-downstream': '1' }, [h('b', { key: 'b' }, `${translate('board.downstream')}:`), ` ${downstream.map(labelOf).join(', ')}`]),
            worktreeMode === '' ? null : h('span', { key: 'wt', 'data-pm-task-worktree': worktreeMode }, [h('b', { key: 'b' }, `${translate('board.worktree')}:`), ` ${worktreeMode === 'worktree' ? `${translate('board.branch')} ${asText(worktree.branch) ?? '?'}` : translate('board.sharedFallback')}${asText(worktree.status) === undefined ? '' : ` · ${asText(worktree.status)}`}`]),
            conflictFiles.length === 0 ? null : h('span', { key: 'cf', 'data-pm-task-conflict-files': '1' }, `⚠ ${conflictFiles.join(', ')}`),
            contractLines.length === 0 ? null : h('span', { key: 'contract', 'data-pm-task-contract': '1' }, [h('b', { key: 'b' }, `${translate('board.contract')}:`), ` ${contractLines.join(' · ')}`]),
            asText(status.result) === undefined ? null : h('span', { key: 'result', 'data-pm-task-result': '1' }, [h('b', { key: 'b' }, `${translate('board.result')}:`), ` ${asText(status.result)}`]),
            asText(status.launchError) === undefined ? null : h('span', { key: 'run-error', 'data-pm-task-run-error': '1' }, [h('b', { key: 'b' }, `${translate('board.runFailed')}:`), ` ${asText(status.launchError)}`]),
          ].filter(Boolean))
        }

        const renderCard = card => {
          const status = asRecord(asRecord(card).status)
          const taskId = asText(status.taskId) ?? ''
          const column = asText(status.column) ?? 'backlog'
          const title = cleanTaskTitle(status)
          const legacy = status.legacy === true
          const started = asText(status.sessionId) !== undefined
          const merged = status.merged === true
          const archived = status.archived === true
          const verdict = asText(asRecord(status.validation).verdict)
          const worktree = asRecord(status.worktree)
          const queueReason = asText(status.queueReason) ?? ''
          const createdBy = asText(status.createdBy) ?? 'human'
          const priority = Number(status.priority) || 0
          const isOpen = expanded === taskId
          const menuOpen = menuTaskId === taskId
          const rootId = asText(status.rootSessionId) ?? asText(status.sessionId)
          const canDraft = !started && !legacy && !merged && !archived
          const conflictFiles = conflictFilesOf(status)
          const hasConflict = conflictFiles.length > 0 || asText(worktree.status) === 'conflict'
          const headless = asText(status.scheduler) === 'dsh-headless'
          const openCard = event => {
            event?.stopPropagation?.()
            setMenuTaskId('')
            if (headless && started !== true) { setExpanded(current => current === taskId ? '' : taskId); return }
            if (started && rootId !== undefined && typeof onOpenTask === 'function') { onOpenTask(card, { workspaceTitle: asText(boardStatus.title) ?? '' }); return }
            if (canDraft) { openDraft(card); return }
            if (rootId !== undefined && typeof onOpenTask === 'function') { onOpenTask(card, { workspaceTitle: asText(boardStatus.title) ?? '' }); return }
            setExpanded(current => current === taskId ? '' : taskId)
          }
          const shortId = shortIdOf(taskId)
          const upstream = asArray(status.upstream)
          const downstream = asArray(status.downstream)
          const runBadge = cardRunBadgeOf(status, translate)
          const stageProgress = cardStageProgressOf(status)
          const spendInfo = cardSpendInfoOf(status, translate)
          const blocking = cardBlockingOf(status)
          const depsReady = status.depsReady !== false && blocking.length === 0
          const canStartHere = (column === 'backlog' || column === 'ready_queued') && canDraft && depsReady
          const canAcceptHere = started && !merged && !archived && legacy === false && column === 'human_review' && verdict === 'pass'
          const primary = []
          if (canStartHere) {
            primary.push(h('button', {
              key: 'start', type: 'button', className: 'pmv2-board-cardprimary pmv2-board-cardprimary--next',
              'data-pm-card-action': 'start', disabled: busy !== '',
              onClick: event => { event?.stopPropagation?.(); invokeUri(cardUriOf(card), 'start', {}, 'start', 'board.started') },
            }, translate('board.start')))
          }
          if (canAcceptHere) {
            const acceptLabel = asText(worktree.mode) === 'worktree' ? translate('board.accept') : translate('board.confirmArchive')
            if (hasConflict) {
              const conflictLabel = conflictFiles.length > 0 ? translate('board.openConflictFiles', { count: String(conflictFiles.length) }) : translate('board.openConflict')
              primary.push(h('button', {
                key: 'conflict', type: 'button', className: 'pmv2-board-cardprimary pmv2-board-cardprimary--conflict',
                'data-pm-card-action': 'open_conflict', 'data-pm-task-conflict-open': '1', disabled: busy !== '',
                title: conflictLabel,
                onClick: event => { event?.stopPropagation?.(); openConflict(card) },
              }, conflictLabel))
            } else {
              primary.push(h('button', {
                key: 'accept', type: 'button', className: 'pmv2-board-cardprimary pmv2-board-cardprimary--accept',
                'data-pm-card-action': 'accept_and_merge', 'data-pm-task-accept': '1', disabled: busy !== '',
                title: acceptLabel,
                onClick: event => { event?.stopPropagation?.(); invokeUri(cardUriOf(card), 'accept_and_merge', {}, 'accept_and_merge', 'board.accepted') },
              }, acceptLabel))
            }
          }
          const blockedRow = canDraft && !canStartHere && (blocking.length > 0 || status.depsReady === false)
            ? h('div', { key: 'blocked', className: 'pmv2-board-cardblocked', 'data-pm-task-blocked': '1' }, [
              h('span', { key: 'icon', 'aria-hidden': 'true' }, '🔒'),
              h('span', { key: 'text' }, blocking.length > 0
                ? translate('board.waitingMerge', { title: blocking.map(entry => cleanTaskTitle({ title: asText(asRecord(entry).title) ?? asText(asRecord(entry).taskId) ?? translate('board.untitled') })).join(', ') })
                : translate('board.waitingDeps')),
            ])
            : null
          const menuAction = (key, label, onClick, { danger, armed } = {}) => h('button', {
            key, type: 'button', role: 'menuitem',
            className: `pmv2-board-menuitem${danger === true ? ' pmv2-board-menuitem--danger' : ''}${armed === true ? ' pmv2-board-menuitem--armed' : ''}`,
            'data-pm-card-action': key, 'data-pm-card-action-armed': armed === true ? 'true' : 'false',
            disabled: busy !== '',
            onClick: event => { event?.stopPropagation?.(); onClick() },
          }, label)
          const menuItems = []
          if (!merged && !archived) {
            const armed = isArmed('archive', taskId)
            menuItems.push(menuAction('archive', translate(armed ? 'board.confirmArchive' : 'board.archive'), () => { archiveTask(card) }, { armed }))
          }
          if (started && !archived) {
            const armed = isArmed('terminate', taskId)
            menuItems.push(menuAction('terminate', translate(armed ? 'board.confirmTerminate' : 'board.terminate'), () => { terminateTask(card) }, { danger: true, armed }))
          }
          if (canDraft) {
            const armed = isArmed('task', taskId)
            menuItems.push(menuAction('delete', translate(armed ? 'board.confirmDeleteTask' : 'board.delete'), () => { deleteTask(card) }, { danger: true, armed }))
          }
          const menuHint = menuItems.some(item => item !== null) && (isArmed('archive', taskId) || isArmed('terminate', taskId) || isArmed('task', taskId))
          const chips = []
          if (merged) chips.push(h('span', { key: 'merged', className: 'pmv2-board-chip pmv2-board-chip--good' }, translate('board.merged')))
          if (status.queued === true) {
            const queueLabel = queueReason === 'budget' ? 'board.queuedBudget'
              : queueReason === 'paused' ? 'board.queuedPaused'
                : queueReason === 'deadline' ? 'board.queuedDeadline' : 'board.queuedWip'
            chips.push(h('span', { key: 'queued', className: 'pmv2-board-chip pmv2-board-chip--warn', 'data-pm-task-queued': queueReason || 'wip' }, translate(queueLabel)))
          }
          const dueAt = asText(status.dueAt)
          if (dueAt !== undefined) {
            const overdue = status.overdue === true || status.timedOut === true || asText(status.deadlineMissedAt) !== undefined
            chips.push(h('span', {
              key: 'deadline', className: `pmv2-board-chip${overdue ? ' pmv2-board-chip--error' : ' pmv2-board-chip--warn'}`,
              'data-pm-task-deadline': dueAt, 'data-pm-task-overdue': overdue ? 'true' : 'false',
              title: dueAt,
            }, `⏱ ${shortIsoOf(dueAt)}${overdue ? ` · ${translate('board.overdue')}` : ''}`))
          }
          if (status.timedOut === true) chips.push(h('span', { key: 'timedout', className: 'pmv2-board-chip pmv2-board-chip--error', 'data-pm-task-timed-out': '1' }, translate('board.timedOut')))
          if (verdict === 'pass') chips.push(h('span', { key: 'verdict', className: 'pmv2-board-chip pmv2-board-chip--good', 'data-pm-task-verdict': verdict }, translate('board.verdictPass')))
          else if (verdict === 'fail') chips.push(h('span', { key: 'verdict', className: 'pmv2-board-chip pmv2-board-chip--error', 'data-pm-task-verdict': verdict }, translate('board.verdictFail')))
          if (asText(worktree.mode) === 'shared_fallback') chips.push(h('span', { key: 'shared', className: 'pmv2-board-chip' }, translate('board.sharedFallback')))
          if (hasConflict) chips.push(h('span', { key: 'conflict', className: 'pmv2-board-chip pmv2-board-chip--error', 'data-pm-task-conflict': '1', 'data-pm-task-conflict-files': conflictFiles.join('\n') }, `${translate('board.conflict')}${conflictFiles.length > 0 ? ` · ${conflictFiles.length}` : ''}`))
          const isolation = cardIsolationOf(status, translate)
          const branch = isolation.branch
          const goalText = asText(status.goal) ?? ''
          const branchBadge = h('span', {
            key: 'branch', className: `pmv2-board-badge pmv2-board-badge--branch${isolation.noIsolation ? ' pmv2-board-badge--warn' : ''}`,
            'data-pm-task-branch': branch ?? 'no-isolation',
            'data-pm-task-no-isolation': isolation.noIsolation ? 'true' : 'false',
            title: branch ?? translate('board.noIsolation'),
          }, isolation.badge)
          const runBadgeNode = h('span', {
            key: 'run', className: `pmv2-board-badge pmv2-board-badge--run pmv2-board-badge--${runBadge.tone}`,
            'data-pm-task-members': String(runBadge.members), 'data-pm-task-stage': runBadge.stage,
            'data-pm-task-run-badge': runBadge.tone,
          }, runBadge.text)
          const depNodes = []
          if (upstream.length > 0) depNodes.push(h('span', {
            key: 'deps', className: 'pmv2-board-badge pmv2-board-badge--dep',
            'data-pm-task-deps': String(upstream.length), title: translate('board.dependencyCount', { count: String(upstream.length) }),
          }, `←${upstream.length}`))
          if (downstream.length > 0) depNodes.push(h('span', {
            key: 'blocking', className: 'pmv2-board-badge pmv2-board-badge--dep pmv2-board-badge--blocking',
            'data-pm-task-blocking': String(downstream.length), title: translate('board.blockingCount', { count: String(downstream.length) }),
          }, `${downstream.length}→`))
          const metaRow = h('div', { key: 'meta', className: 'pmv2-board-cardmeta', 'data-pm-task-meta': '1' }, [
            branchBadge,
            runBadgeNode,
            depNodes.length === 0 ? null : h('span', { key: 'depcounts', className: 'pmv2-board-depcounts', 'data-pm-task-depcounts': '1' }, depNodes),
          ].filter(Boolean))
          const progressBar = h('div', { key: 'progress', className: 'pmv2-board-progress', 'data-pm-task-progress': '1' }, stageProgress.map(seg => h('span', {
            key: seg.stage, className: `pmv2-board-progressseg pmv2-board-progressseg--${seg.state}`,
            'data-pm-task-stage-seg': seg.stage, 'data-pm-task-stage-state': seg.state,
            title: translate(CARD_STAGE_LABEL_KEYS[seg.stage]),
          })))
          const schedule = h('div', { key: 'schedule', className: 'pmv2-board-cardschedule', 'data-pm-task-schedule': '1' }, [
            metaRow,
            progressBar,
            chips.length === 0 ? null : h('div', { key: 'chips', className: 'pmv2-board-cardchips' }, chips),
          ].filter(Boolean))
          const identity = h('span', { key: 'identity', className: 'pmv2-board-cardidentity' }, [
            h('span', { key: 'id', 'data-pm-task-id': taskId, className: 'pmv2-board-cardid' }, `#${shortId}`),
            legacy ? h('span', { key: 'legacy', className: 'pmv2-board-legacytext', 'data-pm-legacy-tag': '1' }, ` · ${translate('board.legacyBadge')}`) : null,
            priority > 0 ? h('span', { key: 'prio', className: 'pmv2-board-cardprio', 'data-pm-task-priority': String(priority) }, ` · P${priority}`) : null,
          ].filter(Boolean))
          const ledger = spendInfo.text === '' ? null : h('span', {
            key: 'ledger', className: 'pmv2-board-cardledger', 'data-pm-task-spend': '1',
            'data-pm-task-spend-tip': spendInfo.tooltip, title: spendInfo.tooltip,
          }, [
            h('span', { key: 'cost', className: 'pmv2-board-cardcost', 'data-pm-task-spend-cost': '1' }, spendInfo.costText),
            spendInfo.tokenText === '' ? null : h('span', { key: 'sep', className: 'pmv2-board-spendsep' }, ' · '),
            spendInfo.tokenText === '' ? null : h('span', { key: 'tokens', className: 'pmv2-board-cardtokens', 'data-pm-task-spend-tokens': '1' }, spendInfo.tokenText),
          ].filter(Boolean))
          const foot = h('div', {
            key: 'foot', className: 'pmv2-board-cardfoot', 'data-pm-card-foot': '1',
            title: spendInfo.tooltip || undefined, 'data-pm-card-foot-tip': spendInfo.tooltip || undefined,
          }, [identity, ledger].filter(Boolean))
          const actions = primary.length > 0 || blockedRow !== null
            ? h('div', { key: 'actions', className: 'pmv2-board-cardactions', 'data-pm-card-actions': '1' }, primary.length > 0 ? primary : [blockedRow])
            : null
          const menu = menuItems.length === 0 ? null : h('div', {
            key: 'menu', className: 'pmv2-board-cardmenu', role: 'menu',
            'data-pm-card-menu': taskId, hidden: !menuOpen,
            onClick: event => { event?.stopPropagation?.() },
          }, [...menuItems, menuHint ? h('div', { key: 'hint', className: 'pmv2-board-menuhint', 'data-pm-card-action-hint': '1' }, translate('board.confirmActionHint')) : null].filter(Boolean))
          const more = menuItems.length === 0 ? null : h('button', {
            key: 'more', type: 'button', className: 'pmv2-board-morebtn',
            'data-pm-card-menu-toggle': taskId, 'aria-haspopup': 'menu', 'aria-expanded': menuOpen ? 'true' : 'false',
            'aria-label': translate('board.moreActions'), title: translate('board.moreActions'), disabled: busy !== '',
            onClick: event => {
              event?.stopPropagation?.()
              setConfirmDelete(null)
              setMenuTaskId(current => current === taskId ? '' : taskId)
            },
          }, h('svg', {
            key: 'icon', width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none',
            'aria-hidden': 'true', focusable: 'false', 'data-pm-icon': 'more',
          }, [
            h('circle', { key: 'a', cx: '2.5', cy: '7', r: '1.25', fill: 'currentColor' }),
            h('circle', { key: 'b', cx: '7', cy: '7', r: '1.25', fill: 'currentColor' }),
            h('circle', { key: 'c', cx: '11.5', cy: '7', r: '1.25', fill: 'currentColor' }),
          ]))
          const resultText = asText(status.result) ?? ''
          const runError = asText(status.launchError) ?? ''
          const resultNode = resultText === '' && runError === ''
            ? null
            : h('p', {
              key: 'result',
              className: `pmv2-board-cardresult${runError !== '' && resultText === '' ? ' pmv2-board-cardresult--error' : ''}`,
              'data-pm-task-result': resultText === '' ? 'error' : '1',
              title: resultText || runError,
            }, resultText || runError)
          const detail = !isOpen ? null : renderTaskDetail(status, taskId)
          const portState = side => {
            if (dragSource !== '') {
              if (dragSource === taskId) return side === 'out' ? 'source' : 'none'
              if (side === 'in') return linkCreatesCycle(edges, dragSource, taskId) ? 'invalid' : 'valid'
              return 'none'
            }
            if (side === 'in') return upstream.length > 0 ? 'edge' : 'none'
            return downstream.length > 0 ? 'edge' : 'none'
          }
          const port = side => h('span', {
            key: `port-${side}`, className: `pmv2-board-port pmv2-board-port--${side}`,
            'data-port': side, 'data-pm-port': side, 'data-pm-port-task': taskId,
            'data-pm-port-state': portState(side),
            title: translate('board.dragPortHint'), 'aria-hidden': 'true',
            draggable: side === 'out',
            onDragStart: side === 'out' ? event => {
              event?.stopPropagation?.()
              setDragSource(taskId)
              try {
                event?.dataTransfer?.setData?.('text/plain', taskId)
                if (event?.dataTransfer !== undefined) event.dataTransfer.effectAllowed = 'link'
              } catch { /* ignore */ }
            } : undefined,
            onDragEnd: side === 'out' ? () => { setDragSource('') } : undefined,
          })
          const xray = xrayOf !== null && xrayOf.has(taskId)
          const dragState = dragSource === '' ? undefined : dragSource === taskId ? 'source' : linkCreatesCycle(edges, dragSource, taskId) ? 'invalid' : 'valid'
          const tooltip = hoverTipTaskId === taskId && goalText !== ''
            ? h('div', { key: 'tooltip', className: 'pmv2-board-cardtooltip', role: 'tooltip', 'data-pm-card-tooltip': taskId }, goalText)
            : null
          return h('article', {
            key: taskId, 'data-pm-task-card': taskId, 'data-pm-column': column,
            'data-pm-task-created-by': createdBy,
            'data-pm-task-conflict': hasConflict ? '1' : '0',
            'data-pm-xray': xrayOf === null ? 'idle' : xray ? 'linked' : 'dim',
            'data-pm-drag-state': dragState,
            className: `pmv2-board-card${hasConflict ? ' pmv2-board-card--conflict' : ''}${status.queued === true ? ' pmv2-board-card--queued' : ''}${xray ? ' pmv2-board-card--xray' : ''}${xrayOf !== null && !xray ? ' pmv2-board-card--dim' : ''}`,
            role: 'button', tabIndex: 0,
            'aria-label': `${title} — ${translate(`board.col.${column}`)}`,
            onClick: openCard,
            onMouseEnter: () => { setHoverTaskId(taskId); startHoverTip(taskId) },
            onMouseLeave: () => {
              setHoverTaskId(current => current === taskId ? '' : current)
              clearHoverTip()
            },
            onDragOver: event => {
              if (dragSource === '' || dragSource === taskId) return
              event?.preventDefault?.()
              event?.stopPropagation?.()
              if (event?.dataTransfer !== undefined) event.dataTransfer.dropEffect = linkCreatesCycle(edges, dragSource, taskId) ? 'none' : 'link'
            },
            onDrop: event => { if (dragSource !== '') dropOnCard(event, taskId) },
            onKeyDown: event => {
              if (event?.target !== event?.currentTarget) return
              if (event?.key === 'Enter' || event?.key === ' ') { event.preventDefault?.(); openCard(event) }
            },
          }, [
            port('in'),
            h('div', { key: 'head', className: 'pmv2-board-cardhead' }, [
              h('span', { key: 'light', className: `pmv2-board-statuslight${archived ? ' pmv2-board-statuslight--done' : ''}`, 'aria-hidden': 'true' }, archived ? '✓' : ''),
              h('span', { key: 'title', className: 'pmv2-board-cardtitle', 'data-pm-card-title': taskId, 'data-pm-card-goal': goalText }, title),
              more,
            ].filter(Boolean)),
            schedule,
            resultNode,
            foot,
            actions,
            menu,
            tooltip,
            detail,
            port('out'),
          ].filter(Boolean))
        }

        const renderColumns = () => h('div', {
          key: 'cols', className: 'pmv2-board-cols', 'data-pm-board-cols': '1',
          onScroll: event => { const left = Number(event?.currentTarget?.scrollLeft) || 0; if (left >= 0) writeUiPrefs({ scrollLeft: left }) },
        }, BOARD_LANES.map(column => {
          const list = buckets[column] ?? []
          const readyList = column === 'backlog' ? (buckets.ready_queued ?? []) : []
          const total = list.length + readyList.length
          const label = translate(`board.col.${column}`)
          const folded = column === 'archived' && (archivedOpen === false || (!archivedTouched && list.length === 0))
          if (folded) {
            return h('section', {
              key: column, className: 'pmv2-board-col pmv2-board-col--folded',
              'data-pm-board-column': column, 'data-pm-board-count': String(total),
              'data-pm-board-folded': 'true', 'aria-label': label,
            }, [
              h('button', {
                key: 'rail', type: 'button', className: 'pmv2-board-rail', 'data-pm-board-unfold': '1',
                'aria-label': translate('board.unfoldArchived'), title: translate('board.unfoldArchived'),
                onClick: event => { event?.stopPropagation?.(); setArchivedOpen(true) },
              }, [
                h('span', { key: 'icon', 'aria-hidden': 'true' }, '»'),
                h('span', { key: 'count', className: 'pmv2-board-railcount', 'data-pm-board-colcount': String(total) }, String(total)),
              ]),
            ])
          }
          const body = []
          if (column === 'backlog') {
            if (readyList.length > 0) {
              body.push(h('div', { key: 'ready', className: 'pmv2-board-readygroup', 'data-pm-board-ready-group': '1' }, [
                h('div', { key: 'readyhead', className: 'pmv2-board-readyhead' }, [
                  h('label', { key: 'label' }, translate('board.readyGroup', { count: String(readyList.length) })),
                  h('button', {
                    key: 'promote', type: 'button', className: 'pmv2-board-btn', 'data-pm-board-promote': '1',
                    disabled: busy !== '',
                    onClick: event => { event?.stopPropagation?.(); boardAction('promote_ready', {}, 'board.promoted') },
                  }, translate('board.promote')),
                ]),
                ...readyList.map(renderCard),
              ]))
            }
            if (list.length > 0) {
              if (readyList.length > 0) body.push(h('div', { key: 'sep', className: 'pmv2-board-groupsep' }, translate('board.col.backlog')))
              body.push(...list.map(renderCard))
            }
            if (total === 0) {
              body.push(h('button', {
                key: 'addslot', type: 'button', className: 'pmv2-board-addslot', 'data-pm-board-addslot': '1',
                onClick: event => { event?.stopPropagation?.(); setFormOpen(true) },
              }, `+ ${translate('board.newTask')}`))
            }
          } else {
            body.push(...list.map(renderCard))
            if (list.length === 0) {
              const hintKey = column === 'running' ? 'board.emptyRunning'
                : column === 'validating' ? 'board.emptyValidating'
                  : column === 'human_review' ? 'board.emptyHuman' : 'board.emptyArchived'
              body.push(h('div', { key: 'empty', className: 'pmv2-board-empty', 'data-pm-board-empty': column, role: 'status' }, translate(hintKey)))
            }
          }
          const headRight = [
            h('span', { key: 'count', 'data-pm-board-colcount': String(total) }, String(total)),
            column === 'archived' ? h('button', {
              key: 'fold', type: 'button', className: 'pmv2-board-morebtn', 'data-pm-board-fold': '1',
              'aria-label': translate('board.foldArchived'), title: translate('board.foldArchived'),
              onClick: event => { event?.stopPropagation?.(); setArchivedOpen(false) },
            }, '»') : null,
          ].filter(Boolean)
          return h('section', {
            key: column, className: 'pmv2-board-col',
            'data-pm-board-column': column, 'data-pm-board-count': String(total),
            'aria-label': label,
            onScroll: event => { saveLaneScroll(column, event?.currentTarget?.scrollTop) },
          }, [
            h('div', { key: 'head', className: 'pmv2-board-colhead' }, [
              h('span', { key: 'label', className: 'pmv2-board-coltitle' }, [
                h('span', { key: 'dot', className: 'pmv2-board-coldot', 'aria-hidden': 'true' }),
                label,
              ]),
              ...headRight,
            ]),
            ...body,
          ])
        }))

        const renderEdges = () => edges.length === 0 ? null : h('div', { key: 'edges', className: 'pmv2-board-edges', 'data-pm-board-edges': '1' }, [
          h('span', { key: 'label' }, translate('board.deps')),
          ...edges.map(edge => {
            const edgeStatus = asRecord(asRecord(edge).status)
            const id = asText(edgeStatus.edgeId) ?? ''
            const edgeUri = asText(asRecord(edge).uri) ?? `pm://dsh/task_edge/${encodeURIComponent(id)}`
            const locked = edgeStatus.locked === true
            const fromId = asText(edgeStatus.fromTaskId) ?? ''
            const toId = asText(edgeStatus.toTaskId) ?? ''
            const inXray = xrayOf !== null && (xrayOf.has(fromId) || xrayOf.has(toId))
            return h('span', {
              key: id, className: `pmv2-board-edge${inXray ? ' pmv2-board-edge--xray' : ''}`,
              'data-pm-edge': id, 'data-pm-edge-locked': locked ? 'true' : 'false',
              'data-pm-edge-xray': xrayOf === null ? 'idle' : inXray ? 'linked' : 'dim',
              onMouseEnter: () => { setHoverTaskId(fromId) },
              onMouseLeave: () => { setHoverTaskId(current => current === fromId ? '' : current) },
            }, [
              h('span', { key: 'label' }, `${titleOf(asText(edgeStatus.fromTaskId) ?? '')} → ${titleOf(asText(edgeStatus.toTaskId) ?? '')}`),
              locked ? h('span', { key: 'by', 'data-pm-edge-locked-by': asText(edgeStatus.lockedBy) ?? '' }, `· ${asText(edgeStatus.lockedBy) ?? ''}`) : null,
              h('button', { key: 'lock', type: 'button', className: 'pmv2-board-btn', 'data-pm-edge-action': locked ? 'unlock' : 'lock', disabled: busy !== '', onClick: () => { invokeUri(edgeUri, locked ? 'unlock' : 'lock', {}, 'edge-lock', 'board.saved') } }, translate(locked ? 'board.unlock' : 'board.lock')),
              (() => {
                const armedEdge = isArmed('edge', id)
                return h('button', { key: 'delete', type: 'button', className: `pmv2-board-btn pmv2-board-btn--danger${armedEdge ? ' pmv2-board-btn--confirm' : ''}`, 'data-pm-edge-delete': armedEdge ? 'confirm' : 'idle', 'aria-label': `${translate('board.delete')} ${id}`, title: translate('board.confirmDeleteHint'), disabled: busy !== '', onClick: () => { deleteEdge(edge) } }, armedEdge ? translate('board.confirmDelete') : '×')
              })(),
            ].filter(Boolean))
          }),
        ])

        const renderGantt = () => {
          if (gantt === null) return null
          const tools = h('div', { key: 'gantt-tools', className: 'pmv2-board-toolbar', 'data-pm-gantt-toolbar': '1' }, [
            h('div', { key: 'zoom', className: 'pmv2-board-viewbar', 'data-pm-gantt-zoombar': '1', role: 'group', 'aria-label': translate('board.ganttZoom') }, [
              h('button', { key: 'compact', type: 'button', className: 'pmv2-board-btn', 'data-pm-gantt-zoom': 'compact', 'aria-pressed': ganttZoom === 'compact' ? 'true' : 'false', onClick: () => setGanttZoom('compact') }, translate('board.ganttCompact')),
              h('button', { key: 'fine', type: 'button', className: 'pmv2-board-btn', 'data-pm-gantt-zoom': 'fine', 'aria-pressed': ganttZoom === 'fine' ? 'true' : 'false', onClick: () => setGanttZoom('fine') }, translate('board.ganttFine')),
            ]),
            h('button', { key: 'critical', type: 'button', className: `pmv2-board-btn${highlightCritical ? ' pmv2-board-btn--active' : ''}`, 'data-pm-gantt-critical-toggle': '1', 'aria-pressed': highlightCritical ? 'true' : 'false', onClick: () => setHighlightCritical(value => !value) }, translate('board.ganttCritical')),
            h('button', { key: 'locate', type: 'button', className: 'pmv2-board-btn', 'data-pm-gantt-locate': '1', onClick: locateNow }, translate('board.ganttLocate')),
            h('span', { key: 'path', className: 'pmv2-board-chip', 'data-pm-gantt-critical-path': '1', title: gantt.criticalText }, `${translate('board.criticalPath', { path: gantt.criticalText === '' ? translate('board.criticalPathEmpty') : gantt.criticalText })}`),
            h('span', { key: 'hint', className: 'pmv2-board-msg', 'data-pm-gantt-hint': '1' }, translate('board.ganttHint')),
          ])
          if (gantt.rows.length === 0) {
            return h('div', { key: 'gantt', className: 'pmv2-gantt', 'data-pm-gantt': 'empty', 'data-pm-gantt-zoom-level': gantt.zoom }, [
              tools,
              h('p', { key: 'empty', className: 'pmv2-board-msg' }, translate('board.ganttEmpty')),
            ])
          }
          const rowNodes = gantt.rows.map(row => {
            const openRow = event => {
              event?.stopPropagation?.()
              const rootId = asText(row.status.rootSessionId) ?? asText(row.status.sessionId)
              if (rootId !== undefined && typeof onOpenTask === 'function') { onOpenTask(row.card, { workspaceTitle: asText(boardStatus.title) ?? '' }); return }
              const status = asRecord(row.status)
              if (!status.legacy && !status.merged && !status.archived) { openDraft(row.card); return }
              setExpanded(current => current === row.taskId ? '' : row.taskId)
            }
            const rowBar = row.bar === undefined ? null : (() => {
              const segments = row.bar.segments
              const total = Math.max(1, segments[segments.length - 1].to - segments[0].from)
              return h('div', {
                key: 'bar', className: 'pmv2-gantt-bar', 'data-pm-gantt-bar': row.taskId,
                'data-pm-gantt-critical': row.critical ? 'true' : 'false',
                style: { left: gantt.trackX + row.bar.x, width: row.bar.width },
                title: `${row.title} · ${translate('board.ganttCritical')}`,
                onClick: event => { event?.stopPropagation?.(); openRow(event) },
              }, segments.map(seg => h('span', {
                key: seg.stage, className: `pmv2-gantt-seg pmv2-gantt-seg--${seg.stage}`, 'data-pm-gantt-seg': seg.stage,
                title: translate(GANTT_STAGE_LABELS[seg.stage] ?? 'board.stageExecute'),
                style: { width: `${(Math.max(0, seg.to - seg.from) / total) * 100}%` },
              })))
            })()
            const rowSlot = row.slot === undefined ? null : h('div', {
              key: 'slot', className: 'pmv2-gantt-slot', 'data-pm-gantt-slot': row.taskId,
              'data-pm-gantt-slot-level': String(row.slot.level),
              style: { left: gantt.trackX + row.slot.x, width: row.slot.width },
              title: translate('board.ganttSlot', { level: String(row.slot.level) }),
              onClick: event => { event?.stopPropagation?.(); openRow(event) },
            }, translate('board.ganttSlot', { level: String(row.slot.level) }))
            const rowTail = row.started === true ? h('div', {
              key: 'tail', className: 'pmv2-gantt-tail', 'data-pm-gantt-tail': row.taskId,
              title: translate('board.ganttTail', { title: row.title }), draggable: true,
              style: { left: gantt.trackX + row.x + row.width, top: gantt.headerHeight + row.centerY },
              onClick: event => { event?.stopPropagation?.() },
              onDragStart: event => {
                setDragSource(row.taskId)
                try {
                  event?.dataTransfer?.setData?.('text/plain', row.taskId)
                  if (event?.dataTransfer !== undefined) event.dataTransfer.effectAllowed = 'link'
                } catch { /* ignore */ }
              },
            }) : null
            const rowDeadline = row.deadline === null ? null : h('div', {
              key: 'deadline', className: `pmv2-gantt-deadline${row.deadline.overdue ? ' pmv2-gantt-deadline--overdue' : ''}`,
              'data-pm-gantt-deadline': row.taskId,
              'data-pm-gantt-overdue': row.deadline.overdue ? 'true' : 'false',
              style: { left: gantt.trackX + row.deadline.x },
              title: `${translate('board.ganttDeadline')} ${row.deadline.dueAt}${row.deadline.overdue ? ` · ${translate('board.ganttOverdue')}` : ''}`,
            }, h('span', { key: 'label', className: 'pmv2-gantt-deadlinelabel' }, translate(row.deadline.overdue ? 'board.ganttOverdue' : 'board.ganttDeadline')))
            return h('div', {
              key: row.taskId, className: 'pmv2-gantt-row', 'data-pm-gantt-row': row.taskId,
              'data-pm-gantt-column': row.column,
              'data-pm-gantt-started': row.started ? 'true' : 'false',
              'data-pm-gantt-critical': row.critical ? 'true' : 'false',
              style: { top: gantt.headerHeight + row.index * gantt.rowHeight, height: gantt.rowHeight },
              onClick: openRow,
              onDragOver: event => { event?.preventDefault?.(); if (event?.dataTransfer !== undefined) event.dataTransfer.dropEffect = 'link' },
              onDrop: event => { dropOnGanttRow(event, row.taskId) },
            }, [
              h('div', { key: 'label', className: 'pmv2-gantt-label', 'data-pm-gantt-label': '1', style: { width: gantt.labelWidth } }, [
                (() => {
                  const rowStatus = asRecord(row.status)
                  const rowTitle = cleanTaskTitle(rowStatus)
                  const isolation = cardIsolationOf(rowStatus, translate)
                  const rowSpend = cardSpendInfoOf(rowStatus, translate)
                  const rowProgress = cardStageProgressOf(rowStatus)
                  const archivedRow = row.column === 'archived'
                  return [
                    h('span', { key: 'title', className: 'pmv2-gantt-rowtitle', 'data-pm-gantt-title': row.taskId, title: rowTitle }, rowTitle),
                    h('span', { key: 'meta', className: 'pmv2-gantt-rowmeta' }, [
                      h('span', {
                        key: 'dot', className: `pmv2-gantt-dot pmv2-gantt-dot--${row.column}`,
                        'data-pm-gantt-statuslight': row.column, 'aria-hidden': 'true',
                        style: archivedRow ? { width: 'auto', height: 'auto', borderRadius: '0', background: 'transparent' } : undefined,
                      }, archivedRow ? '✓' : ''),
                      h('span', { key: 'col', 'data-pm-gantt-col': row.column }, translate(`board.col.${row.column}`)),
                      row.routeLabel === '' ? null : h('span', { key: 'route', 'data-pm-gantt-route': '1' }, row.routeLabel),
                      h('span', {
                        key: 'branch', className: `pmv2-board-badge pmv2-board-badge--branch${isolation.noIsolation ? ' pmv2-board-badge--warn' : ''}`,
                        'data-pm-gantt-branch': isolation.branch ?? 'no-isolation',
                        'data-pm-gantt-no-isolation': isolation.noIsolation ? 'true' : 'false',
                        title: isolation.branch ?? translate('board.noIsolation'),
                      }, isolation.badge),
                      rowSpend.text === '' ? null : h('span', {
                        key: 'spend', className: 'pmv2-board-cardledger pmv2-gantt-ledger',
                        'data-pm-gantt-spend': '1', title: rowSpend.tooltip,
                      }, [
                        h('span', { key: 'cost', className: 'pmv2-board-cardcost', 'data-pm-gantt-spend-cost': '1' }, rowSpend.costText),
                        rowSpend.tokenText === '' ? null : h('span', { key: 'sep', className: 'pmv2-board-spendsep' }, ' · '),
                        rowSpend.tokenText === '' ? null : h('span', { key: 'tokens', className: 'pmv2-board-cardtokens', 'data-pm-gantt-spend-tokens': '1' }, rowSpend.tokenText),
                      ].filter(Boolean)),
                      row.deadline !== null && row.deadline.overdue ? h('span', { key: 'overdue', className: 'pmv2-board-chip pmv2-board-chip--error', 'data-pm-gantt-overdue-badge': '1' }, translate('board.ganttOverdue')) : null,
                      row.critical ? h('span', { key: 'crit', className: 'pmv2-board-chip pmv2-board-chip--warn', 'data-pm-gantt-critical-badge': '1' }, translate('board.ganttCriticalBadge')) : null,
                    ].filter(Boolean)),
                    h('div', {
                      key: 'progress', className: 'pmv2-board-progress pmv2-gantt-progress',
                      'data-pm-gantt-progress': '1', 'aria-hidden': 'true',
                    }, rowProgress.map(seg => h('span', {
                      key: seg.stage,
                      className: `pmv2-board-progressseg pmv2-board-progressseg--${seg.state}`,
                      'data-pm-task-stage-seg': seg.stage, 'data-pm-task-stage-state': seg.state,
                    }))),
                  ]
                })(),
              ]),
              rowBar, rowSlot, rowTail, rowDeadline,
            ].filter(Boolean))
          })
          const edgeNodes = gantt.edges.map(edge => h('g', {
            key: edge.edgeId,
            className: `pmv2-gantt-edge${edge.critical ? ' pmv2-gantt-edge--critical' : ''}${edge.edgeId === selectedEdgeId ? ' pmv2-gantt-edge--selected' : ''}`,
            'data-pm-gantt-edge': edge.edgeId, 'data-pm-gantt-edge-from': edge.fromTaskId, 'data-pm-gantt-edge-to': edge.toTaskId,
            'data-pm-gantt-edge-critical': edge.critical ? 'true' : 'false',
            'data-pm-gantt-edge-locked': edge.locked ? 'true' : 'false',
            'data-pm-gantt-edge-selected': edge.edgeId === selectedEdgeId ? 'true' : 'false',
            onClick: event => { event?.stopPropagation?.(); openContract(edge.raw) },
          }, [
            h('title', { key: 'title' }, `${titleOf(edge.fromTaskId)} → ${titleOf(edge.toTaskId)} · ${edge.contractSummary === '' ? translate('board.ganttNoDeps') : edge.contractSummary} · ${edge.locked ? translate('board.handoffLocked', { by: edge.lockedBy || '?' }) : translate('board.handoffUnlocked')} · ${translate('board.ganttEdgeHint')}`),
            h('path', { key: 'hit', className: 'pmv2-gantt-edge-hit', d: edge.path }),
            h('path', { key: 'path', className: 'pmv2-gantt-edge-path', d: edge.path }),
            h('path', { key: 'head', className: 'pmv2-gantt-arrowhead', d: edge.head }),
          ]))
          const canvas = h('div', { key: 'canvas', className: 'pmv2-gantt-canvas', 'data-pm-gantt-canvas': '1', style: { width: gantt.width, height: gantt.height } }, [
            h('div', { key: 'head', className: 'pmv2-gantt-head', style: { height: gantt.headerHeight } }, [
              h('span', { key: 'label', style: { width: gantt.labelWidth } }, translate('board.ganttTaskLabel')),
              h('span', { key: 'tl', 'data-pm-gantt-timeline': '1', style: { left: gantt.trackX } }, translate('board.ganttTimeline')),
            ]),
            h('div', { key: 'grid', className: 'pmv2-gantt-grid', 'data-pm-gantt-grid': '1', style: { left: gantt.trackX, top: gantt.headerHeight, width: Math.max(0, gantt.width - gantt.trackX), height: Math.max(0, gantt.height - gantt.headerHeight) } }),
            h('div', { key: 'now', className: 'pmv2-gantt-nowline', 'data-pm-gantt-now': '1', style: { left: gantt.nowX, top: 0, height: gantt.height } }, [
              h('span', { key: 'label', className: 'pmv2-gantt-nowlabel' }, translate('board.ganttNow')),
            ]),
            ...rowNodes,
            h('svg', { key: 'svg', className: 'pmv2-gantt-svg', width: gantt.width, height: gantt.height, viewBox: `0 0 ${gantt.width} ${gantt.height}`, 'aria-label': translate('board.ganttRows') }, edgeNodes),
          ])
          const detailRow = expanded === '' ? undefined : gantt.rows.find(row => row.taskId === expanded)
          return h('div', { key: 'gantt', className: `pmv2-gantt pmv2-gantt--${gantt.zoom}`, 'data-pm-gantt': 'true', 'data-pm-gantt-zoom-level': gantt.zoom }, [
            tools,
            detailRow === undefined ? null : h('div', { key: 'detail', className: 'pmv2-gantt-detailwrap' }, renderTaskDetail(detailRow.status, detailRow.taskId)),
            h('div', { key: 'scroll', className: 'pmv2-gantt-scroll', ref: ganttScrollRef, 'data-pm-gantt-scroll': '1' }, canvas),
          ].filter(Boolean))
        }

        const renderContractDrawer = () => {
          if (selectedEdge === undefined || contractDraft === null) return null
          const edgeStatus = asRecord(asRecord(selectedEdge).status)
          const locked = edgeStatus.locked === true
          const lockedBy = asText(edgeStatus.lockedBy) ?? ''
          const fromTitle = titleOf(asText(edgeStatus.fromTaskId) ?? '')
          const toTitle = titleOf(asText(edgeStatus.toTaskId) ?? '')
          const setField = (key, value) => setContractDraft(current => ({ ...(current ?? { deliverables: '', interfaceSpec: '', verifyCriteria: '' }), [key]: value }))
          return h('div', { key: 'contract', className: 'pmv2-board-drawer', 'data-pm-contract-drawer': '1', role: 'dialog', 'aria-label': translate('board.handoff') }, [
            h('div', { key: 'head', className: 'pmv2-board-drawerhead' }, [
              h('h3', { key: 't' }, translate('board.handoff')),
              h('span', { key: 'edge', className: 'pmv2-board-chip', 'data-pm-contract-edge': edgeIdOf(selectedEdge) }, `${fromTitle} → ${toTitle}`),
              h('button', { key: 'x', type: 'button', className: 'pmv2-board-btn', 'data-pm-contract-close': '1', 'aria-label': translate('board.contractClose'), onClick: closeContract }, '×'),
            ]),
            h('div', { key: 'lock', className: `pmv2-board-chip${locked ? ' pmv2-board-chip--warn' : ''}`, 'data-pm-contract-locked': locked ? 'true' : 'false' }, locked ? translate('board.handoffLocked', { by: lockedBy || '?' }) : translate('board.handoffUnlocked')),
            h('label', { key: 'deliverables', className: 'pmv2-board-field' }, [
              h('span', { key: 'l' }, translate('board.handoffDeliverables')),
              h('textarea', { key: 'i', className: 'pmv2-board-input', rows: 3, 'data-pm-contract-input': 'deliverables', value: contractDraft.deliverables, disabled: locked, onChange: event => setField('deliverables', String(event?.target?.value ?? '')) }),
            ]),
            h('label', { key: 'interface', className: 'pmv2-board-field' }, [
              h('span', { key: 'l' }, translate('board.handoffInterface')),
              h('input', { key: 'i', className: 'pmv2-board-input', type: 'text', 'data-pm-contract-input': 'interfaceSpec', value: contractDraft.interfaceSpec, disabled: locked, onChange: event => setField('interfaceSpec', String(event?.target?.value ?? '')) }),
            ]),
            h('label', { key: 'verify', className: 'pmv2-board-field' }, [
              h('span', { key: 'l' }, translate('board.handoffVerify')),
              h('textarea', { key: 'i', className: 'pmv2-board-input', rows: 3, 'data-pm-contract-input': 'verifyCriteria', value: contractDraft.verifyCriteria, disabled: locked, onChange: event => setField('verifyCriteria', String(event?.target?.value ?? '')) }),
            ]),
            h('div', { key: 'actions', className: 'pmv2-board-toolbar' }, [
              h('button', { key: 'save', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--primary', 'data-pm-contract-save': '1', disabled: busy !== '' || locked, onClick: saveContract }, translate(busy === 'contract-save' ? 'board.handoffSaving' : 'board.handoffSave')),
              h('button', { key: 'lock', type: 'button', className: 'pmv2-board-btn', 'data-pm-contract-lock': locked ? 'unlock' : 'lock', disabled: busy !== '', onClick: toggleContractLock }, translate(locked ? 'board.handoffUnlock' : 'board.handoffLock')),
              (() => {
                const armedContract = selectedEdge !== undefined && isArmed('contract', edgeIdOf(selectedEdge))
                return h('button', { key: 'del', type: 'button', className: `pmv2-board-btn pmv2-board-btn--danger${armedContract ? ' pmv2-board-btn--confirm' : ''}`, 'data-pm-contract-delete': armedContract ? 'confirm' : '1', title: translate('board.confirmDeleteHint'), disabled: busy !== '', onClick: deleteContractEdge }, translate(armedContract ? 'board.confirmDelete' : 'board.contractDelete'))
              })(),
            ]),
          ])
        }

        const renderOrchestratorDrawer = () => {
          if (orchOpen !== true) return null
          const status = asText(metaOrchestrator.status) ?? 'unbound'
          const bound = metaOrchestrator.bound === true
          const sessionId = asText(metaOrchestrator.sessionId) ?? ''
          const lastError = asText(metaOrchestrator.lastError) ?? ''
          const lastGoal = asText(metaOrchestrator.lastGoal) ?? ''
          return h('div', { key: 'orch', className: 'pmv2-board-drawer', 'data-pm-orchestrator-drawer': '1', role: 'dialog', 'aria-label': translate('board.orchestrator') }, [
            h('div', { key: 'head', className: 'pmv2-board-drawerhead' }, [
              h('h3', { key: 't' }, translate('board.orchestrator')),
              h('span', { key: 'status', className: 'pmv2-board-chip', 'data-pm-orchestrator-status': status }, orchStatusText),
              h('button', { key: 'x', type: 'button', className: 'pmv2-board-btn', 'data-pm-orchestrator-close': '1', 'aria-label': translate('board.orchestratorClose'), onClick: () => setOrchOpen(false) }, '×'),
            ]),
            h('div', { key: 'route', className: 'pmv2-board-chip', 'data-pm-orchestrator-route': '1' }, orchRouteText === '' ? translate('board.orchestratorInherit') : orchRouteText),
            planStatus === 'planning' ? h('p', { key: 'progress', className: 'pmv2-board-msg', 'data-pm-orchestrator-progress': '1', role: 'status' }, `${translate('board.planWaitingFor', { seconds: String(planSeconds) })} · ${translate('board.orchestratorProgress')}`) : null,
            (() => {
              const currentRoute = String(orchPick.route ?? '')
              const routeKnown = modelRoutes.some(route => route.key === currentRoute)
              const options = [
                { key: '', label: translate('board.orchestratorInherit') },
                ...modelRoutes.map(route => ({ key: route.key, label: `${route.label}${route.default ? ' ★' : ''}` })),
                ...currentRoute !== '' && routeKnown === false
                  ? [{ key: currentRoute, label: `${currentRoute} · ${translate('board.orchestratorCustom')}` }]
                  : [],
              ]
              const selectedRow = modelRoutes.find(route => route.key === currentRoute)
              const effortIds = selectedRow === undefined ? [] : selectedRow.efforts
              const reasoningKnown = String(orchPick.reasoning ?? '') === '' || effortIds.includes(String(orchPick.reasoning ?? ''))
              const effortOptions = [
                { key: '', label: translate('board.orchestratorModelDefault') },
                ...effortIds.map(id => ({ key: id, label: id })),
                ...reasoningKnown === false ? [{ key: String(orchPick.reasoning ?? ''), label: `${String(orchPick.reasoning ?? '')} · ${translate('board.orchestratorCustom')}` }] : [],
              ]
              const quietInput = 'pmv2-board-input'
              const modelChoice = modelRoutes.length === 0
                ? h('span', { key: 'empty', className: 'pmv2-board-drawerhint', 'data-pm-orchestrator-catalog-empty': '1' }, translate('board.orchestratorCatalogEmpty'))
                : field('orchPickModel', translate('board.orchestratorModelId'), h('select', {
                  key: 'i', className: quietInput, value: currentRoute,
                  'data-pm-orchestrator-model-select': '1', 'aria-label': translate('board.orchestratorPickModel'),
                  onChange: event => { setOrchPickDirty(true); setOrchPick(current => ({ ...current, route: String(event?.target?.value ?? ''), reasoning: '' })) },
                }, options.map(option => h('option', { key: option.key, value: option.key }, option.label))))
              let effortChoice = null
              if (modelRoutes.length > 0) {
                const reasoning = String(orchPick.reasoning ?? '')
                effortChoice = selectedRow === undefined
                  ? field('orchPickReasoning', translate('board.orchestratorReasoning'), h('input', {
                    key: 'i', className: quietInput, type: 'text', value: reasoning,
                    'data-pm-orchestrator-effort-select': '1', 'aria-label': translate('board.orchestratorReasoning'),
                    onChange: event => { setOrchPickDirty(true); setOrchPick(current => ({ ...current, reasoning: String(event?.target?.value ?? '') })) } }))
                  : field('orchPickReasoning', translate('board.orchestratorReasoning'), h('select', {
                    key: 'i', className: quietInput, value: reasoning,
                    'data-pm-orchestrator-effort-select': '1', 'aria-label': translate('board.orchestratorReasoning'),
                    onChange: event => { setOrchPickDirty(true); setOrchPick(current => ({ ...current, reasoning: String(event?.target?.value ?? '') })) } },
                  effortOptions.map(option => h('option', { key: option.key, value: option.key }, option.label))))
              }
              return h('div', { key: 'pick', className: 'pmv2-board-picker', 'data-pm-orchestrator-picker': '1' }, [
                h('div', { key: 'title', className: 'pmv2-board-pickertitle' }, [
                  h('span', { key: 't', className: 'pmv2-board-fieldtitle' }, translate('board.orchestratorModel')),
                  h('span', { key: 'src', className: `pmv2-board-pickersource${orchPickDirty === true ? ' is-dirty' : ''}` }, orchPickDirty === true ? translate('board.orchestratorPickDirty') : translate('board.orchestratorPickHint')),
                ]),
                h('div', { key: 'model', className: 'pmv2-board-pickerfield' }, [modelChoice]),
                h('div', { key: 'effort', className: 'pmv2-board-pickerfoot' }, [
                  effortChoice,
                  h('button', {
                    key: 'apply', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--primary',
                    'data-pm-orchestrator-model-apply': '1', disabled: busy !== '', onClick: applyOrchestratorModel,
                  }, translate(busy === 'configure' ? 'board.saving' : 'board.save')),
                ].filter(Boolean)),
              ])
            })(),
            bound ? h('div', { key: 'session', className: 'pmv2-board-orchsession', 'data-pm-orchestrator-session': sessionId }, [
              h('span', { key: 'l', className: 'pmv2-board-msg' }, `${translate('board.orchestratorSession')}: ${sessionId}`),
              h('button', {
                key: 'open', type: 'button', className: 'pmv2-board-btn', title: translate('board.openGoalSessionHint'),
                'data-pm-orchestrator-session-open': sessionId, disabled: busy !== '',
                onClick: () => onOpenGoalSession?.({ sessionId, title: planGoal || lastGoal, workspaceId }),
              }, translate('board.openGoalSession')),
            ]) : h('p', { key: 'unbound', className: 'pmv2-board-msg', 'data-pm-orchestrator-unbound': '1' }, translate('board.orchestratorUnbound')),
            lastGoal === '' ? null : h('div', { key: 'lastgoal', className: 'pmv2-board-msg', 'data-pm-orchestrator-last-goal': '1' }, `${translate('board.orchestratorGoal')}: ${lastGoal}`),
            lastError === '' ? null : h('p', { key: 'err', className: 'pmv2-board-msg pmv2-board-msg--error', 'data-pm-orchestrator-error': '1', role: 'alert' }, lastError),
            bound && lastGoal === '' && planStatus === '' ? h('p', { key: 'idle', className: 'pmv2-board-msg', 'data-pm-orchestrator-idle': '1' }, translate('board.orchestratorIdle')) : null,
            h('label', { key: 'goal', className: 'pmv2-board-field' }, [
              h('span', { key: 'l' }, translate('board.orchestratorGoal')),
              h('textarea', { key: 'i', className: 'pmv2-board-input', rows: 3, 'data-pm-orchestrator-goal': '1', value: orchGoal, placeholder: translate('board.orchestratorGoalPlaceholder'), onChange: event => setOrchGoal(String(event?.target?.value ?? '')) }),
            ]),
            h('div', { key: 'submit-row', className: 'pmv2-board-toolbar' }, [
              h('button', { key: 'submit', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--primary', 'data-pm-orchestrator-submit': '1', disabled: busy !== '', title: planStatus === 'pending' || planStatus === 'planning' ? translate('board.planReplaceHint') : undefined, onClick: requestPlan }, translate(busy === 'request_plan' ? 'board.orchestratorSubmitting' : planStatus === 'planning' ? 'board.planReplace' : planStatus === 'pending' ? 'board.planReplace' : 'board.orchestratorSubmit')),
              planStatus === 'planning' ? h('button', { key: 'cancel', type: 'button', className: 'pmv2-board-btn', 'data-pm-orchestrator-cancel': '1', disabled: busy !== '', onClick: cancelPlanning }, translate('board.planCancel')) : null,
            ].filter(Boolean)),
            planStatus === '' ? null : h('div', { key: 'plan', className: `pmv2-board-plan pmv2-board-plan--${planStatus}`, 'data-pm-orchestrator-plan': planStatus }, [
              h('span', { key: 'title', className: 'pmv2-board-planlabel' }, translate('board.plan')),
              h('span', { key: 'text', 'data-pm-orchestrator-plan-text': '1' }, planBannerText),
              planGoal === '' ? null : h('span', { key: 'goal', className: 'pmv2-board-msg', 'data-pm-orchestrator-plan-goal': '1' }, `${translate('board.planGoal')}: ${planGoal}`),
              planStatus === 'pending' || planStatus === 'approved' || planStatus === 'auto_started' || planStatus === 'completed'
                ? h('span', { key: 'summary', className: 'pmv2-board-chip', 'data-pm-orchestrator-plan-summary': '1' }, planSummaryText)
                : null,
              planStatus === 'failed' ? h('button', { key: 'retry', type: 'button', className: 'pmv2-board-btn', 'data-pm-orchestrator-plan-retry': '1', disabled: busy !== '', onClick: () => requestPlan(lastGoal) }, translate(busy === 'request_plan' ? 'board.orchestratorSubmitting' : 'board.planRetry')) : null,
              planStatus === 'pending' ? h('div', { key: 'decide', className: 'pmv2-board-toolbar' }, [
                h('button', { key: 'approve', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--primary', 'data-pm-orchestrator-approve': '1', disabled: busy !== '', onClick: approvePlan }, translate(busy === 'approve_plan' ? 'board.approving' : 'board.approve')),
                h('button', { key: 'dismiss', type: 'button', className: 'pmv2-board-btn', 'data-pm-orchestrator-dismiss': '1', disabled: busy !== '', onClick: dismissPlan }, translate(busy === 'dismiss_plan' ? 'board.dismissing' : 'board.dismiss')),
              ]) : null,
              planRisks.length === 0 ? null : h('span', { key: 'risks', 'data-pm-orchestrator-plan-risks': '1' }, `${translate('board.planRisks')}: ${planRisks.join(' · ')}`),
            ].filter(Boolean)),
            h('div', { key: 'events-head', className: 'pmv2-board-msg' }, translate('board.orchestratorEvents')),
            orchestratorEvents.length === 0
              ? h('p', { key: 'noevents', className: 'pmv2-board-msg', 'data-pm-orchestrator-no-events': '1' }, translate('board.orchestratorNoEvents'))
              : h('div', { key: 'events', className: 'pmv2-board-events', 'data-pm-orchestrator-events': '1' }, orchestratorEvents.map((event, index) => {
                const eventId = asText(event.eventId) ?? String(index)
                const kind = asText(event.kind) ?? 'event'
                const suggestion = asText(event.suggestion)
                return h('div', { key: eventId, className: 'pmv2-board-event', 'data-pm-orchestrator-event': eventId, 'data-pm-orchestrator-event-kind': kind }, [
                  h('span', { key: 'kind', className: 'pmv2-board-chip pmv2-board-chip--warn' }, kind),
                  h('span', { key: 'msg', className: 'pmv2-board-eventmsg' }, asText(event.message) ?? ''),
                  suggestion === undefined ? null : h('span', { key: 'sug', className: 'pmv2-board-msg', 'data-pm-orchestrator-suggestion': eventId }, translate('board.orchestratorSuggestion', { suggestion })),
                ].filter(Boolean))
              })),
          ].filter(Boolean))
        }

        const renderBudgetDrawer = () => {
          if (budgetOpen !== true) return null
          const defaults = asRecord(boardStatus.defaults)
          const override = asRecord(metaOrchestrator.overrideModel)
          return h('div', {
            key: 'budget-drawer', className: 'pmv2-board-drawer pmv2-board-drawer--budget',
            'data-pm-budget-drawer': '1', role: 'dialog', 'aria-label': translate('board.budgetDrawerTitle'),
          }, [
            h('div', { key: 'head', className: 'pmv2-board-drawerhead' }, [
              h('h3', { key: 't' }, translate('board.budgetDrawerTitle')),
              h('button', { key: 'x', type: 'button', className: 'pmv2-board-btn', 'data-pm-budget-close': '1', 'aria-label': translate('board.close'), onClick: () => setBudgetOpen(false) }, '×'),
            ]),
            h('p', { key: 'hint', className: 'pmv2-board-drawerhint', 'data-pm-budget-hint': '1' }, translate('board.budgetDrawerHint')),
            h('div', { key: 'kvs', className: 'pmv2-board-kvs' }, [
              h('div', { key: 'spent', className: 'pmv2-board-kv' }, [h('span', { key: 'k' }, translate('board.spent')), h('strong', { key: 'v', 'data-pm-budget-spent': '1' }, metrics.priceText)]),
              h('div', { key: 'cap', className: 'pmv2-board-kv' }, [h('span', { key: 'k' }, translate('board.costCap')), h('strong', { key: 'v', 'data-pm-budget-cap': '1' }, maxCost > 0 ? `$${formatMoney(maxCost)}` : translate('board.noCap'))]),
              h('div', { key: 'fresh', className: 'pmv2-board-kv' }, [h('span', { key: 'k' }, translate('board.tokenCap')), h('strong', { key: 'v', 'data-pm-budget-fresh-cap': '1' }, maxFreshTokens > 0 ? formatCompact(maxFreshTokens) : translate('board.noCap'))]),
              h('div', { key: 'fresh-used', className: 'pmv2-board-kv' }, [h('span', { key: 'k' }, translate('board.freshUsed', { tokens: formatCompact(budget.freshTokensUsed) })), h('strong', { key: 'v' }, `${formatCompact(budget.freshTokensUsed)} / ${maxFreshTokens > 0 ? formatCompact(maxFreshTokens) : translate('board.noCap')}`)]),
            ]),
            metrics.costIncomplete ? h('p', { key: 'unpriced', className: 'pmv2-board-drawerhint', 'data-pm-budget-unpriced': '1' }, translate(metrics.allUnpriced ? 'board.allUnpricedHint' : 'board.partialUnpriced')) : null,
            h('div', { key: 'inputs', className: 'pmv2-board-formrow' }, [
              field('maxCost', translate('board.costCap'), h('input', { key: 'i', className: 'pmv2-board-input', type: 'number', min: 0, step: '0.01', value: budgetDraft.maxCost, style: { width: 110 }, 'data-pm-budget-input': 'maxCost', onChange: event => setBudgetDraft(current => ({ ...current, maxCost: String(event?.target?.value ?? '') })) })),
              field('maxFreshTokens', translate('board.tokenCap'), h('input', { key: 'i', className: 'pmv2-board-input', type: 'number', min: 0, step: 1000, value: budgetDraft.maxFreshTokens, style: { width: 130 }, 'data-pm-budget-input': 'maxFreshTokens', onChange: event => setBudgetDraft(current => ({ ...current, maxFreshTokens: String(event?.target?.value ?? '') })) })),
            ]),
            h('button', { key: 'save', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--primary', 'data-pm-budget-save': '1', disabled: busy !== '', onClick: () => { saveBudget() } }, translate(busy === 'budget-save' ? 'board.saving' : 'board.save')),
            h('div', { key: 'defaults', className: 'pmv2-board-drawersection', 'data-pm-budget-defaults': '1' }, [
              h('h4', { key: 't' }, translate('board.defaultsInherited')),
              h('div', { key: 'kvs', className: 'pmv2-board-kvs' }, [
                h('div', { key: 'template', className: 'pmv2-board-kv' }, [h('span', { key: 'k' }, translate('board.template')), h('strong', { key: 'v' }, asText(defaults.template) ?? 'coding')]),
                h('div', { key: 'mode', className: 'pmv2-board-kv' }, [h('span', { key: 'k' }, translate('board.mode')), h('strong', { key: 'v' }, asText(defaults.mode) ?? 'orchestrate')]),
                h('div', { key: 'timeout', className: 'pmv2-board-kv' }, [h('span', { key: 'k' }, translate('board.defaultTimeoutMs')), h('strong', { key: 'v' }, String(Number(timePolicy.defaultTimeoutMs) || 0))]),
                h('div', { key: 'deadline', className: 'pmv2-board-kv' }, [h('span', { key: 'k' }, translate('board.defaultDeadlineAt')), h('strong', { key: 'v' }, asText(timePolicy.defaultDeadlineAt) ?? '—')]),
                override.model !== undefined ? h('div', { key: 'orch', className: 'pmv2-board-kv' }, [h('span', { key: 'k' }, translate('board.orchestratorModel')), h('strong', { key: 'v' }, `${asText(override.provider) ?? ''}/${asText(override.model) ?? ''}`)]) : null,
              ].filter(Boolean)),
              h('button', { key: 'settings', type: 'button', className: 'pmv2-board-btn', 'data-pm-budget-settings': '1', onClick: openSettings }, translate('board.settings')),
            ]),
          ])
        }

        const renderDraftDrawer = () => {
          if (draft === null) return null
          const setDraftField = (key, value) => setDraft(current => current === null ? current : { ...current, [key]: value })
          const depCandidates = cards.filter(card => {
            const status = asRecord(asRecord(card).status)
            const id = asText(status.taskId) ?? ''
            return id !== '' && id !== draft.taskId && status.archived !== true && status.merged !== true && status.legacy !== true
          })
          return h('div', {
            key: 'draft-drawer', className: 'pmv2-board-drawer pmv2-board-drawer--edit',
            'data-pm-draft-drawer': draft.taskId, role: 'dialog', 'aria-label': translate('board.draftDrawerTitle'),
          }, [
            h('div', { key: 'head', className: 'pmv2-board-drawerhead' }, [
              h('h3', { key: 't' }, translate('board.draftDrawerTitle')),
              h('button', { key: 'x', type: 'button', className: 'pmv2-board-btn', 'data-pm-draft-close': '1', 'aria-label': translate('board.draftClose'), title: translate('board.draftClose'), onClick: closeDraft }, '×'),
            ]),
            h('p', { key: 'hint', className: 'pmv2-board-drawerhint' }, translate('board.draftDrawerHint')),
            h('label', { key: 'title', className: 'pmv2-board-field' }, [
              h('span', { key: 'l' }, translate('board.titlePlaceholder')),
              h('input', { key: 'i', className: 'pmv2-board-input', type: 'text', value: draft.title, placeholder: translate('board.titlePlaceholder'), 'data-pm-draft-input': 'title', onChange: event => setDraftField('title', String(event?.target?.value ?? '')) }),
            ]),
            h('label', { key: 'goal', className: 'pmv2-board-field' }, [
              h('span', { key: 'l' }, translate('board.goalPlaceholder')),
              h('textarea', { key: 'i', className: 'pmv2-board-input', rows: 4, value: draft.goal, placeholder: translate('board.goalPlaceholder'), 'data-pm-draft-input': 'goal', onChange: event => setDraftField('goal', String(event?.target?.value ?? '')) }),
            ]),
            h('div', { key: 'row', className: 'pmv2-board-formrow' }, [
              field('priority', translate('board.priority'), h('input', { key: 'i', className: 'pmv2-board-input', type: 'number', min: 0, max: 99, value: draft.priority, style: { width: 64 }, 'data-pm-draft-input': 'priority', onChange: event => setDraftField('priority', String(event?.target?.value ?? '')) })),
              field('template', translate('board.template'), h('select', { key: 'i', className: 'pmv2-board-input', value: draft.template, 'data-pm-draft-input': 'template', onChange: event => setDraftField('template', String(event?.target?.value ?? '')) }, [
                h('option', { key: 'inherit', value: '' }, translate('board.inherit')),
                ...BOARD_TEMPLATES.map(template => h('option', { key: template, value: template }, template)),
              ])),
              field('mode', translate('board.mode'), h('select', { key: 'i', className: 'pmv2-board-input', value: draft.mode, 'data-pm-draft-input': 'mode', onChange: event => setDraftField('mode', String(event?.target?.value ?? '')) }, [
                h('option', { key: 'inherit', value: '' }, translate('board.inherit')),
                ...BOARD_MODES.map(mode => h('option', { key: mode, value: mode }, mode)),
              ])),
            ]),
            h('div', { key: 'deps', className: 'pmv2-board-drawersection', 'data-pm-draft-deps': '1' }, [
              h('h4', { key: 't' }, translate('board.draftDeps')),
              draft.depends.length === 0 ? null : h('div', { key: 'hint', className: 'pmv2-board-drawerhint' }, draft.depends.map(id => titleOf(id)).join(' · ')),
              depCandidates.length === 0 ? h('p', { key: 'none', className: 'pmv2-board-drawerhint' }, translate('board.draftNoDeps')) : h('div', { key: 'checks', className: 'pmv2-board-checks' }, depCandidates.map(card => {
                const status = asRecord(asRecord(card).status)
                const id = asText(status.taskId) ?? ''
                const checked = draft.depends.includes(id)
                return h('label', { key: id, className: 'pmv2-board-check' }, [
                  h('input', {
                    key: 'i', type: 'checkbox', 'data-pm-draft-dep': id, checked,
                    onChange: event => {
                      const on = event?.target?.checked === true
                      setDraft(current => current === null ? current : ({ ...current, depends: on ? [...current.depends.filter(value => value !== id), id] : current.depends.filter(value => value !== id) }))
                    },
                  }),
                  cleanTaskTitle(status),
                ])
              })),
            ]),
            h('div', { key: 'contracts', className: 'pmv2-board-drawersection', 'data-pm-draft-contracts': '1' }, [
              h('h4', { key: 't' }, translate('board.draftContracts')),
              draft.contracts.length === 0 ? h('p', { key: 'none', className: 'pmv2-board-drawerhint', 'data-pm-draft-no-contracts': '1' }, translate('board.draftNoContracts')) : h('div', { key: 'list', className: 'pmv2-board-files' }, draft.contracts.map(contract => {
                const edge = edges.find(item => edgeIdOf(item) === contract.edgeId)
                return h('div', { key: contract.edgeId, className: 'pmv2-board-contractrow', 'data-pm-draft-contract': contract.edgeId }, [
                  h('div', { key: 'body', className: 'pmv2-board-contractbody' }, [
                    h('strong', { key: 'from' }, contract.fromTitle),
                    contract.summary === '' ? null : h('span', { key: 'summary', className: 'pmv2-board-drawerhint' }, contract.summary),
                    contract.lockedBy === null || contract.lockedBy === undefined ? null : h('span', { key: 'lock', className: 'pmv2-board-chip pmv2-board-chip--warn' }, translate('board.handoffLocked', { by: String(contract.lockedBy) })),
                  ]),
                  h('button', {
                    key: 'edit', type: 'button', className: 'pmv2-board-btn', 'data-pm-draft-contract-edit': contract.edgeId,
                    disabled: edge === undefined, onClick: () => { if (edge !== undefined) openContract(edge) },
                  }, translate('board.draftEditContract')),
                ])
              })),
            ]),
            note !== null && note.error === true ? h('p', { key: 'err', className: 'pmv2-board-msg pmv2-board-msg--error', 'data-pm-draft-error': '1', role: 'alert' }, note.text) : null,
            h('div', { key: 'actions', className: 'pmv2-board-toolbar' }, [
              h('button', { key: 'start', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--primary', 'data-pm-draft-start': '1', disabled: busy !== '', onClick: () => { startDraft() } }, translate('board.draftStart')),
              h('button', { key: 'save', type: 'button', className: 'pmv2-board-btn', 'data-pm-draft-save': '1', disabled: busy !== '', onClick: () => { saveDraft() } }, translate(busy === 'draft-save' ? 'board.draftSaving' : 'board.draftSave')),
              h('button', { key: 'cancel', type: 'button', className: 'pmv2-board-btn', disabled: busy !== '', onClick: closeDraft }, translate('board.cancel')),
            ]),
          ])
        }

        const renderConflictDrawer = () => {
          if (conflictTaskId === '') return null
          const card = cards.find(item => asText(asRecord(asRecord(item).status).taskId) === conflictTaskId)
          const status = card === undefined ? {} : asRecord(asRecord(card).status)
          const files = conflictFilesOf(status)
          const worktree = asRecord(status.worktree)
          return h('div', {
            key: 'conflict-drawer', className: 'pmv2-board-drawer pmv2-board-drawer--conflict',
            'data-pm-conflict-drawer': conflictTaskId, role: 'dialog', 'aria-label': translate('board.conflictDrawerTitle'),
          }, [
            h('div', { key: 'head', className: 'pmv2-board-drawerhead' }, [
              h('h3', { key: 't' }, translate('board.conflictDrawerTitle')),
              h('button', { key: 'x', type: 'button', className: 'pmv2-board-btn', 'data-pm-conflict-close': '1', 'aria-label': translate('board.close'), onClick: () => setConflictTaskId('') }, '×'),
            ]),
            h('div', { key: 'task', className: 'pmv2-board-chip', 'data-pm-conflict-task': conflictTaskId }, cleanTaskTitle(status)),
            asText(worktree.branch) === undefined ? null : h('div', { key: 'branch', className: 'pmv2-board-msg' }, `⎇ ${asText(worktree.branch)}`),
            h('p', { key: 'hint', className: 'pmv2-board-drawerhint' }, translate('board.conflictDrawerHint')),
            files.length === 0 ? h('p', { key: 'none', className: 'pmv2-board-drawerhint', 'data-pm-conflict-none': '1' }, translate('board.conflictNone')) : h('div', { key: 'files', className: 'pmv2-board-files', 'data-pm-conflict-files': String(files.length) }, files.map(file => h('code', { key: file, className: 'pmv2-board-file', 'data-pm-conflict-file': file }, file))),
          ])
        }

        const planBanner = planStatus === '' ? null : h('div', { key: 'plan-banner', className: `pmv2-board-plan pmv2-board-plan--${planStatus}`, 'data-pm-board-plan': planStatus, role: 'status' }, [
          h('span', { key: 'label', className: 'pmv2-board-planlabel', 'data-pm-board-plan-text': '1' }, planBannerText),
          asText(metaOrchestrator.sessionId) === '' ? null : h('button', {
            key: 'open', type: 'button', className: 'pmv2-board-btn', 'data-pm-board-plan-open': '1',
            title: translate('board.openGoalSessionHint'), disabled: busy !== '',
            onClick: () => onOpenGoalSession?.({ sessionId: asText(metaOrchestrator.sessionId) ?? '', title: planGoal || (asText(metaOrchestrator.lastGoal) ?? ''), workspaceId }),
          }, translate('board.planOpenGoal')),
          planGoal === '' ? null : h('span', { key: 'goal', className: 'pmv2-board-chip', 'data-pm-board-plan-goal': '1' }, `${translate('board.planGoal')}: ${planGoal}`),
          planStatus === 'pending' || planStatus === 'approved' || planStatus === 'auto_started' || planStatus === 'completed'
            ? h('span', { key: 'summary', className: 'pmv2-board-chip', 'data-pm-board-plan-summary': '1' }, planSummaryText)
            : null,
          planStatus === 'failed' ? h('button', { key: 'retry', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--primary', 'data-pm-board-plan-retry': '1', disabled: busy !== '', onClick: () => requestPlan(asText(metaOrchestrator.lastGoal) ?? '') }, translate(busy === 'request_plan' ? 'board.orchestratorSubmitting' : 'board.planRetry')) : null,
          planStatus === 'pending' ? h('button', { key: 'dismiss', type: 'button', className: 'pmv2-board-btn', 'data-pm-board-dismiss': '1', disabled: busy !== '', onClick: dismissPlan }, translate(busy === 'dismiss_plan' ? 'board.dismissing' : 'board.dismiss')) : null,
          planStatus === 'pending' ? h('button', { key: 'approve', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--primary', 'data-pm-board-approve': '1', disabled: busy !== '', onClick: approvePlan }, translate(busy === 'approve_plan' ? 'board.approving' : 'board.approve')) : null,
          planRisks.length === 0 ? null : h('span', { key: 'risks', className: 'pmv2-board-msg', 'data-pm-board-plan-risks': '1' }, `${translate('board.planRisks')}: ${planRisks.join(' · ')}`),
          planStatus === 'pending' ? h('span', { key: 'gate', className: 'pmv2-board-msg', 'data-pm-board-plan-gate': '1' }, translate('board.planGateNote')) : null,
        ].filter(Boolean))

        if (boards.length === 0) {
          return h('div', { key: 'board', className: 'pmv2-board', 'data-pm-board': 'none' }, [
            loaded.failed ? h('p', { key: 'off', role: 'alert', className: 'pmv2-board-msg pmv2-board-msg--error' }, translate('board.offline', { message: loaded.error === '' ? '?' : loaded.error })) : null,
            loaded.value === null && !loaded.failed ? h('p', { key: 'loading', role: 'status', className: 'pmv2-board-msg' }, translate('board.loading')) : null,
            loaded.value !== null && loaded.failed === false ? h('p', { key: 'none', className: 'pmv2-board-msg' }, translate('board.noBoards')) : null,
          ].filter(Boolean))
        }

        const barPct = Math.max(0, Math.min(100, (Number(budget.ratio) || 0) * 100))
        const barState = budget.exceeded === true || budget.costExceeded === true || budget.tokensExceeded === true ? 'error' : (Number(budget.ratio) >= 0.8 ? 'warn' : '')
        return h('div', { key: 'board', ref: rootRef, tabIndex: -1, className: 'pmv2-board', 'data-pm-board': workspaceId || 'none', 'data-pm-board-mode': boardView, onKeyDown: handleBoardKeyDown }, [
          h('div', { key: 'head', className: 'pmv2-board-head' }, [
            h('div', { key: 'left', className: 'pmv2-board-headleft' }, [
              h('label', { key: 'ws-wrap', className: 'pmv2-board-ws' }, [
                h('span', { key: 'icon', className: 'pmv2-board-wsicon', 'aria-hidden': 'true' }, '▦'),
                h('select', {
                  key: 'ws', className: 'pmv2-board-wsselect', 'data-pm-board-workspace': '1', value: workspaceId,
                  'aria-label': translate('board.workspace'),
                  onChange: event => setPicked(String(event?.target?.value ?? '')),
                }, boards.map(matter => {
                  const status = asRecord(asRecord(matter).status)
                  const id = asText(status.workspaceId) ?? ''
                  return h('option', { key: id, value: id }, asText(status.title) ?? id)
                })),
              ]),
              h('div', { key: 'views', className: 'pmv2-board-seg', 'data-pm-board-viewbar': '1', role: 'group', 'aria-label': translate('board.viewbar') }, [
                h('button', { key: 'lanes', type: 'button', className: `pmv2-board-segbtn${boardView === 'lanes' ? ' is-active' : ''}`, 'data-pm-board-view': 'lanes', 'aria-pressed': boardView === 'lanes' ? 'true' : 'false', onClick: () => setBoardView('lanes') }, translate('board.viewLanes')),
                h('button', { key: 'gantt', type: 'button', className: `pmv2-board-segbtn${boardView === 'gantt' ? ' is-active' : ''}`, 'data-pm-board-view': 'gantt', 'aria-pressed': boardView === 'gantt' ? 'true' : 'false', onClick: () => setBoardView('gantt') }, translate('board.viewGantt')),
              ]),
              h('div', { key: 'search', className: 'pmv2-board-search' }, [
                h('input', {
                  key: 'input', ref: searchRef, type: 'search', className: 'pmv2-board-searchinput',
                  value: query, placeholder: translate('board.searchPlaceholder'),
                  'data-pm-board-search': '1', 'aria-label': translate('board.searchLabel'),
                  title: translate('board.searchPlaceholder'),
                  onChange: event => setQuery(String(event?.target?.value ?? '')),
                }),
                query === '' ? null : h('button', { key: 'clear', type: 'button', className: 'pmv2-board-searchclear', 'data-pm-board-search-clear': '1', 'aria-label': translate('board.searchClear'), title: translate('board.searchClear'), onClick: () => setQuery('') }, '×'),
              ].filter(Boolean)),
              queryActive ? h('span', { key: 'count', className: 'pmv2-board-searchcount', 'data-pm-board-search-count': '1' }, translate('board.searchCount', { shown: String(visibleCards.length), total: String(cards.length) })) : null,
            ]),
            h('button', {
              key: 'capsule', type: 'button', className: 'pmv2-board-capsule', 'data-pm-board-budget-capsule': '1',
              title: translate('board.budgetTip'), 'aria-label': translate('board.budgetTip'), onClick: openBudget,
            }, [
              h('span', { key: 'wip', className: 'pmv2-board-capsuleitem', 'data-pm-board-wip': `${wipCount}/${wipLimit}` }, translate('board.wipShort', { used: String(wipCount), limit: String(wipLimit) })),
              h('span', { key: 'sep1', className: 'pmv2-board-capsulesep', 'aria-hidden': 'true' }, '·'),
              h('span', { key: 'cost', className: `pmv2-board-capsuleitem${budget.costExceeded === true || Number(budget.ratio) >= 0.8 ? ' is-warn' : ''}`, 'data-pm-board-budget': 'cost' }, metrics.costText),
              h('span', { key: 'sep2', className: 'pmv2-board-capsulesep', 'aria-hidden': 'true' }, '·'),
              h('span', { key: 'tokens', className: `pmv2-board-capsuleitem${budget.tokensExceeded === true ? ' is-error' : ''}`, 'data-pm-board-budget': 'tokens' }, metrics.freshText),
              h('span', { key: 'bar', className: `pmv2-board-capsulebar${barState === '' ? '' : ` pmv2-board-capsulebar--${barState}`}`, 'aria-hidden': 'true' }, [
                h('span', { key: 'fill', className: 'pmv2-board-capsulefill', style: { width: `${barPct}%` } }),
              ]),
            ]),
            h('button', {
              key: 'goalchip', type: 'button',
              className: `pmv2-board-goalchip${planStatus === 'planning' ? ' is-planning' : ''}${planStatus === 'failed' ? ' is-error' : ''}${planGoal === '' ? ' is-empty' : ''}`,
              'data-pm-board-goal': planGoal === '' ? 'empty' : planStatus === 'planning' ? 'planning' : 'set',
              'data-pm-board-goal-seconds': planStatus === 'planning' ? String(planSeconds) : undefined,
              title: planGoal === '' ? translate('board.noGoal') : `${translate('board.goalLabel')}: ${planGoal}`,
              'aria-label': translate('board.goalLabel'), disabled: busy !== '',
              onClick: () => { openOrchestratorDrawer(); setSelectedEdgeId(''); setContractDraft(null); setBudgetOpen(false); setSettingsOpen(false); setFormOpen(false) },
            }, [
              h('span', { key: 'label', className: 'pmv2-board-goalchiplabel' }, translate('board.goalLabel')),
              h('span', { key: 'text', className: 'pmv2-board-goalchipvalue', 'data-pm-board-goal-text': '1' }, planGoal === '' ? translate('board.noGoal') : (planGoal.length > 36 ? `${planGoal.slice(0, 36)}…` : planGoal)),
              planStatus === 'planning' ? h('span', { key: 'clock', className: 'pmv2-board-goalchipclock', 'data-pm-board-planning': '1' }, translate('board.planningFor', { seconds: String(planSeconds) })) : null,
            ].filter(Boolean)),
            h('div', { key: 'right', className: 'pmv2-board-headright' }, [
              h('button', { key: 'new', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--cta', 'data-pm-board-new': '1', disabled: busy !== '', onClick: () => { setFormOpen(open => !open); setSettingsOpen(false); setBudgetOpen(false); setOrchOpen(false) } }, `+ ${translate('board.newTask')}`),
              h('button', { key: 'orch', type: 'button', className: 'pmv2-board-btn', 'data-pm-orchestrator-open': '1', 'aria-pressed': orchOpen ? 'true' : 'false', disabled: busy !== '', onClick: () => { if (orchOpen) setOrchOpen(false); else openOrchestratorDrawer(); setSelectedEdgeId(''); setContractDraft(null); setBudgetOpen(false); setSettingsOpen(false); setFormOpen(false) } }, translate('board.orchestratorOpen')),
              paused === true || emergencyStopped === true
                ? h('button', { key: 'resume', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--success', 'data-pm-board-resume': '1', disabled: busy !== '', onClick: () => { boardAction('resume_all', {}, 'board.resumed') } }, translate('board.resumeAll'))
                : showPause
                  ? h('button', { key: 'pause', type: 'button', className: 'pmv2-board-btn', 'data-pm-board-pause': '1', disabled: busy !== '', onClick: () => { boardAction('pause_all', { reason: 'paused from workspace board' }, 'board.paused') } }, translate('board.pauseAll'))
                  : null,
              h('button', { key: 'stop', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--danger', 'data-pm-board-stop': confirmStop === true ? 'confirm' : 'idle', disabled: busy !== '', onClick: () => { stopAll() } }, translate(confirmStop === true ? 'board.stopConfirm' : 'board.stopAll')),
              h('button', {
                key: 'palette', type: 'button', className: 'pmv2-board-iconbtn', 'data-pm-palette-open': '1',
                'aria-label': translate('palette.open'), title: `${translate('palette.open')} (${translate('palette.kbd')})`,
                disabled: busy !== '', onClick: event => { event?.stopPropagation?.(); if (typeof onOpenPalette === 'function') onOpenPalette() },
              }, '⌘'),
              h('button', { key: 'settings', type: 'button', className: 'pmv2-board-iconbtn', 'data-pm-board-settings': '1', 'aria-label': translate('board.settings'), title: translate('board.settings'), 'aria-pressed': settingsOpen ? 'true' : 'false', disabled: busy !== '', onClick: openSettings }, '⚙'),
            ].filter(Boolean)),
          ]),
          paused ? h('div', { key: 'banner', className: 'pmv2-board-banner', 'data-pm-board-paused': emergencyStopped ? 'emergency' : 'true', 'data-pm-board-time-paused': timePaused ? '1' : '0', role: 'status' },
            emergencyStopped ? translate('board.emergencyBanner', { reason: pausedReason })
              : timePaused ? translate('board.timePausedBanner', { reason: pausedReason })
                : translate('board.pausedBanner', { reason: pausedReason })) : null,
          budget.exceeded === true ? h('div', { key: 'budget-banner', className: 'pmv2-board-banner', 'data-pm-board-budget-exceeded': '1', role: 'status' }, translate('board.budgetExceeded')) : null,
          planBanner,
          note === null ? null : h('div', { key: 'note', role: note.error === true ? 'alert' : 'status', 'aria-live': note.error === true ? 'assertive' : 'polite', 'data-pm-board-note': note.error === true ? 'error' : 'ok', className: `pmv2-board-msg${note.error === true ? ' pmv2-board-msg--error' : ''}` }, note.text),
          formOpen ? h('div', { key: 'create-form', className: 'pmv2-board-form', 'data-pm-board-form': '1' }, [
            h('div', { key: 'row1', className: 'pmv2-board-formrow' }, [
              h('label', { key: 'title', className: 'pmv2-board-field', style: { flex: '1 1 220px' } }, [
                h('span', { key: 'label' }, translate('board.titlePlaceholder')),
                h('input', { key: 'input', className: 'pmv2-board-input', type: 'text', value: form.title, placeholder: translate('board.titlePlaceholder'), 'data-pm-board-input': 'title', onChange: event => setForm(current => ({ ...current, title: String(event?.target?.value ?? '') })) }),
              ]),
              field('priority', translate('board.priority'), h('input', { key: 'input', className: 'pmv2-board-input', type: 'number', min: 0, max: 99, value: form.priority, style: { width: 64 }, 'data-pm-board-input': 'priority', onChange: event => setForm(current => ({ ...current, priority: String(event?.target?.value ?? '') })) })),
            ]),
            h('label', { key: 'goal', className: 'pmv2-board-field' }, [
              h('span', { key: 'label' }, translate('board.goalPlaceholder')),
              h('textarea', { key: 'input', className: 'pmv2-board-input', rows: 2, value: form.goal, placeholder: translate('board.goalPlaceholder'), 'data-pm-board-input': 'goal', onChange: event => setForm(current => ({ ...current, goal: String(event?.target?.value ?? '') })) }),
            ]),
            h('div', { key: 'row2', className: 'pmv2-board-formrow' }, [
              field('template', translate('board.template'), h('select', { key: 'input', className: 'pmv2-board-input', value: form.template, 'data-pm-board-input': 'template', onChange: event => setForm(current => ({ ...current, template: String(event?.target?.value ?? '') })) }, [
                h('option', { key: 'inherit', value: '' }, translate('board.inherit')),
                ...BOARD_TEMPLATES.map(template => h('option', { key: template, value: template }, template)),
              ])),
              field('mode', translate('board.mode'), h('select', { key: 'input', className: 'pmv2-board-input', value: form.mode, 'data-pm-board-input': 'mode', onChange: event => setForm(current => ({ ...current, mode: String(event?.target?.value ?? '') })) }, [
                h('option', { key: 'inherit', value: '' }, translate('board.inherit')),
                ...BOARD_MODES.map(mode => h('option', { key: mode, value: mode }, mode)),
              ])),
              field('timeoutMs', translate('board.taskTimeoutMs'), h('input', { key: 'input', className: 'pmv2-board-input', type: 'number', min: 0, step: 1000, value: form.timeoutMs, placeholder: '0', style: { width: 116 }, 'data-pm-board-input': 'timeoutMs', onChange: event => setForm(current => ({ ...current, timeoutMs: String(event?.target?.value ?? '') })) })),
              field('deadlineAt', translate('board.taskDeadlineAt'), h('input', { key: 'input', className: 'pmv2-board-input', type: 'text', value: form.deadlineAt, placeholder: '2026-12-16T12:00:00Z', style: { width: 190 }, 'data-pm-board-input': 'deadlineAt', onChange: event => setForm(current => ({ ...current, deadlineAt: String(event?.target?.value ?? '') })) })),
            ]),
            cards.length === 0 ? null : h('div', { key: 'depends', className: 'pmv2-board-field' }, [
              h('span', { key: 'label' }, translate('board.dependsOn')),
              h('div', { key: 'checks', className: 'pmv2-board-checks' }, cards.filter(card => {
                const status = asRecord(asRecord(card).status)
                return status.archived !== true && status.merged !== true && status.legacy !== true
              }).map(card => {
                const status = asRecord(asRecord(card).status)
                const id = asText(status.taskId) ?? ''
                return h('label', { key: id, className: 'pmv2-board-check' }, [
                  h('input', {
                    key: 'input', type: 'checkbox', 'data-pm-board-dep': id, checked: form.depends.includes(id),
                    onChange: event => setForm(current => {
                      const on = event?.target?.checked === true
                      const next = on ? [...current.depends.filter(value => value !== id), id] : current.depends.filter(value => value !== id)
                      return { ...current, depends: next }
                    }),
                  }),
                  asText(status.title) ?? id,
                ])
              })),
            ]),
            h('div', { key: 'actions', className: 'pmv2-board-toolbar' }, [
              h('button', { key: 'submit', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--primary', 'data-pm-board-create': '1', disabled: busy !== '', onClick: () => { createTask() } }, translate(busy === 'create' ? 'board.creating' : 'board.create')),
              h('button', { key: 'cancel', type: 'button', className: 'pmv2-board-btn', disabled: busy !== '', onClick: () => setFormOpen(false) }, translate('board.cancel')),
            ]),
          ]) : null,
          settingsOpen ? h('div', { key: 'settings-form', className: 'pmv2-board-form', 'data-pm-board-settings-form': '1' }, [
            h('div', { key: 'row', className: 'pmv2-board-formrow' }, [
              field('wipLimit', translate('board.wipLimit'), h('input', { key: 'input', className: 'pmv2-board-input', type: 'number', min: 1, max: 32, value: settings.wipLimit, style: { width: 72 }, 'data-pm-board-input': 'wipLimit', onChange: event => setSettings(current => ({ ...current, wipLimit: String(event?.target?.value ?? '') })) })),
              field('maxCost', translate('board.budgetCost'), h('input', { key: 'input', className: 'pmv2-board-input', type: 'number', min: 0, step: '0.01', value: settings.maxCost, style: { width: 96 }, 'data-pm-board-input': 'maxCost', onChange: event => setSettings(current => ({ ...current, maxCost: String(event?.target?.value ?? '') })) })),
              field('maxFreshTokens', translate('board.budgetTokens'), h('input', { key: 'input', className: 'pmv2-board-input', type: 'number', min: 0, step: '1000', value: settings.maxFreshTokens, style: { width: 112 }, 'data-pm-board-input': 'maxFreshTokens', onChange: event => setSettings(current => ({ ...current, maxFreshTokens: String(event?.target?.value ?? '') })) })),
            ]),
            h('label', { key: 'autopilot', className: 'pmv2-board-check' }, [
              h('input', { key: 'input', type: 'checkbox', 'data-pm-board-input': 'autopilot', checked: settings.autopilot === true, onChange: event => setSettings(current => ({ ...current, autopilot: event?.target?.checked === true })) }),
              translate('board.autopilot'),
            ]),
            h('div', { key: 'time-policy', className: 'pmv2-board-formrow', 'data-pm-board-settings-time': '1' }, [
              h('span', { key: 'title', className: 'pmv2-board-fieldtitle' }, translate('board.timePolicy')),
              field('defaultTimeoutMs', translate('board.defaultTimeoutMs'), h('input', { key: 'input', className: 'pmv2-board-input', type: 'number', min: 0, step: 1000, value: settings.defaultTimeoutMs, style: { width: 116 }, 'data-pm-board-input': 'defaultTimeoutMs', onChange: event => setSettings(current => ({ ...current, defaultTimeoutMs: String(event?.target?.value ?? '') })) })),
              field('defaultDeadlineAt', translate('board.defaultDeadlineAt'), h('input', { key: 'input', className: 'pmv2-board-input', type: 'text', value: settings.defaultDeadlineAt, placeholder: '2026-12-16T12:00:00Z', style: { width: 190 }, 'data-pm-board-input': 'defaultDeadlineAt', onChange: event => setSettings(current => ({ ...current, defaultDeadlineAt: String(event?.target?.value ?? '') })) })),
              field('deadlineAt', translate('board.boardDeadlineAt'), h('input', { key: 'input', className: 'pmv2-board-input', type: 'text', value: settings.deadlineAt, placeholder: '2026-12-16T12:00:00Z', style: { width: 190 }, 'data-pm-board-input': 'deadlineAt', onChange: event => setSettings(current => ({ ...current, deadlineAt: String(event?.target?.value ?? '') })) })),
              h('label', { key: 'pauseOnTimeout', className: 'pmv2-board-check' }, [
                h('input', { key: 'input', type: 'checkbox', 'data-pm-board-input': 'pauseOnTimeout', checked: settings.pauseOnTimeout === true, onChange: event => setSettings(current => ({ ...current, pauseOnTimeout: event?.target?.checked === true })) }),
                translate('board.pauseOnTimeout'),
              ]),
            ]),
            (() => {
              const currentRoute = settings.metaProvider !== '' && settings.metaModel !== ''
                ? `${settings.metaProvider}::${settings.metaModel}`
                : ''
              // A hand-written route from an older build stays visible as a
              // custom option so saving it does not silently drop the override.
              const routeKnown = modelRoutes.some(route => route.key === currentRoute)
              const options = [
                { key: '', label: translate('board.orchestratorInherit') },
                ...modelRoutes.map(route => ({ key: route.key, label: `${route.label}${route.default ? ' ★' : ''}` })),
                ...currentRoute !== '' && routeKnown === false
                  ? [{ key: currentRoute, label: `${currentRoute} · ${translate('board.orchestratorCustom')}` }]
                  : [],
              ]
              const selectedRow = modelRoutes.find(route => route.key === currentRoute)
              const effortIds = selectedRow === undefined ? [] : selectedRow.efforts
              const reasoningKnown = settings.metaReasoning === '' || effortIds.includes(settings.metaReasoning)
              const effortOptions = [
                { key: '', label: translate('board.orchestratorModelDefault') },
                ...effortIds.map(id => ({ key: id, label: id })),
                ...reasoningKnown === false ? [{ key: settings.metaReasoning, label: `${settings.metaReasoning} · ${translate('board.orchestratorCustom')}` }] : [],
              ]
              return h('div', { key: 'orch-model', className: 'pmv2-board-formrow', 'data-pm-board-settings-orchestrator': '1' }, [
                h('span', { key: 'title', className: 'pmv2-board-fieldtitle' }, translate('board.orchestratorModel')),
                modelRoutes.length === 0
                  ? h('span', { key: 'empty', className: 'pmv2-board-drawerhint', 'data-pm-orchestrator-catalog-empty': '1' }, translate('board.orchestratorCatalogEmpty'))
                  : field('metaModel', translate('board.orchestratorModelId'), h('select', {
                    key: 'input', className: 'pmv2-board-input', value: currentRoute, style: { width: 260, minWidth: 180 },
                    'data-pm-board-input': 'metaModel', 'data-pm-orchestrator-model-picker': '1',
                    'aria-label': translate('board.orchestratorPickModel'),
                    onChange: event => {
                      const value = String(event?.target?.value ?? '')
                      if (value === '') {
                        setSettings(current => ({ ...current, metaProvider: '', metaModel: '', metaReasoning: '' }))
                        return
                      }
                      const separator = value.indexOf('::')
                      const provider = separator === -1 ? value : value.slice(0, separator)
                      const model = separator === -1 ? '' : value.slice(separator + 2)
                      setSettings(current => ({ ...current, metaProvider: provider, metaModel: model, metaReasoning: '' }))
                    },
                  }, options.map(option => h('option', { key: option.key, value: option.key }, option.label)))),
                selectedRow === undefined
                  // Custom routes are not in the catalog, so their effort has no
                  // known list; keep it free-form instead of dropping the field.
                  ? field('metaReasoning', translate('board.orchestratorReasoning'), h('input', {
                    key: 'input', className: 'pmv2-board-input', type: 'text', value: settings.metaReasoning, style: { width: 130 },
                    placeholder: translate('board.orchestratorModelDefault'),
                    'data-pm-board-input': 'metaReasoning', 'data-pm-orchestrator-effort-picker': '1',
                    'aria-label': translate('board.orchestratorReasoning'),
                    onChange: event => setSettings(current => ({ ...current, metaReasoning: String(event?.target?.value ?? '') })),
                  }))
                  : field('metaReasoning', translate('board.orchestratorReasoning'), h('select', {
                    key: 'input', className: 'pmv2-board-input', value: settings.metaReasoning, style: { width: 130 },
                    'data-pm-board-input': 'metaReasoning', 'data-pm-orchestrator-effort-picker': '1',
                    'aria-label': translate('board.orchestratorReasoning'),
                    onChange: event => setSettings(current => ({ ...current, metaReasoning: String(event?.target?.value ?? '') })),
                  }, effortOptions.map(option => h('option', { key: option.key, value: option.key }, option.label)))),
              ].filter(Boolean))
            })(),
            h('div', { key: 'actions', className: 'pmv2-board-toolbar' }, [
              h('button', { key: 'save', type: 'button', className: 'pmv2-board-btn pmv2-board-btn--primary', 'data-pm-board-save': '1', disabled: busy !== '', onClick: () => { saveSettings() } }, translate(busy === 'configure' ? 'board.saving' : 'board.save')),
              h('button', { key: 'cancel', type: 'button', className: 'pmv2-board-btn', disabled: busy !== '', onClick: () => setSettingsOpen(false) }, translate('board.cancel')),
            ]),
          ]) : null,
          queryActive && visibleCards.length === 0 ? h('div', { key: 'nomatch', className: 'pmv2-board-nomatch', 'data-pm-board-no-match': '1', role: 'status' }, [
            h('span', { key: 'text' }, translate('board.searchNoMatch', { query: query.trim() })),
            h('button', { key: 'clear', type: 'button', className: 'pmv2-board-btn', 'data-pm-board-no-match-clear': '1', onClick: () => setQuery('') }, translate('board.searchClear')),
          ]) : null,
          boardView === 'gantt' ? renderGantt() : renderColumns(),
          boardView === 'lanes' ? renderEdges() : null,
          renderDraftDrawer(),
          renderBudgetDrawer(),
          renderConflictDrawer(),
          renderContractDrawer(),
          renderOrchestratorDrawer(),
        ].filter(Boolean))
      }

      // Display name for debugging only; keeps the board out of parent shell
      // re-renders (dock heartbeat, pending badge, palette) when its props do
      // not change.
      const StableBoardTab = typeof ReactRef.memo === 'function' ? ReactRef.memo(BoardTab) : BoardTab

      function GlobalPanel() {
        const [tab, setTab] = ReactRef.useState(panelStore.get())
        ReactRef.useEffect(() => panelStore.subscribe(() => {
          setTab(panelStore.get())
          // The dock's lanes shortcut asks for the pipeline explicitly; closing
          // a drawer or switching tabs leaves the current main view alone.
          const requested = panelStore.takeMainView()
          if (requested === 'pipeline' || requested === 'board') setMainViewState(requested)
          // A dock click while the panel is already mounted pins the
          // conversation it came from, exactly like the boot path does.
          const focusSession = panelStore.takeSession()
          if (asText(focusSession) !== undefined) {
            setPinnedRoot(focusSession)
            setPinnedWorkspace(null)
            setDrill(null)
          }
        }), [])
        const monitor = useLoader(loadMonitor, 15000)
        const stableHandlersRef = ReactRef.useRef(null)
        if (stableHandlersRef.current === null) {
          stableHandlersRef.current = {
            openTask: (card, context) => openBoardTask(card, context),
            openPalette: () => openPalette(),
            openGoalSession: info => openGoalSession(info),
          }
        }
        const stableHandlers = stableHandlersRef.current
        // The panel, its tabs, and the dock follow a UI language switch.
        useLocaleRefresh(ctx)
        const pendingCount = Number(asRecord(asRecord(asRecord(monitor.value).metrics).approvals).pending) || 0
        // Two-level panel: level 1 is the workspace board, level 2 pins one
        // task's five-lane pipeline in ToolsTab.
        const initialPrefs = ReactRef.useMemo(() => readUiPrefs(), [])
        // A shortcut can ask for a specific view before the panel is mounted
        // (`showPanel` selects the panel last), so the boot view consumes that
        // pending request instead of replaying the stored preference.
        const bootMainView = ReactRef.useMemo(() => resolveBootMainView(initialPrefs, panelStore.takeMainView()), [])
        const [mainView, setMainViewState] = ReactRef.useState(bootMainView)
        const setMainView = view => {
          const next = view === 'board' ? 'board' : 'pipeline'
          writeUiPrefs({ mainView: next })
          setMainViewState(next)
        }
        // A dock shortcut from a conversation opens that conversation's own
        // five-lane pipeline instead of the first pipeline in the workspace.
        const bootSession = ReactRef.useMemo(() => panelStore.takeSession(), [])
        const [pinnedRoot, setPinnedRoot] = ReactRef.useState(bootSession ?? null)
        const [pinnedWorkspace, setPinnedWorkspace] = ReactRef.useState(null)
        const [boardKey, setBoardKey] = ReactRef.useState(0)
        const [boardFocus, setBoardFocus] = ReactRef.useState(null)
        const [drill, setDrill] = ReactRef.useState(null)
        const [paletteOpen, setPaletteOpen] = ReactRef.useState(false)
        const [paletteQuery, setPaletteQuery] = ReactRef.useState('')
        const [paletteActive, setPaletteActive] = ReactRef.useState(0)
        const [paletteData, setPaletteData] = ReactRef.useState({ boards: [], cards: [], loading: false, error: '', loaded: false })
        const paletteInputRef = ReactRef.useRef(null)
        const openBoardTask = (card, context) => {
          const status = asRecord(asRecord(card).status)
          const rootId = asText(status.rootSessionId) ?? asText(status.sessionId)
          if (rootId === undefined) return false
          setPinnedRoot(rootId)
          setPinnedWorkspace(asText(status.workspaceId) ?? null)
          setDrill({
            taskId: asText(status.taskId) ?? '',
            title: cleanTaskTitle(status),
            branch: asText(asRecord(status.worktree).branch) ?? null,
            workspaceTitle: asText(asRecord(context).workspaceTitle) ?? '',
          })
          setMainView('pipeline')
          return true
        }
        const goBoard = (nextWorkspace, focusTaskId) => {
          if (nextWorkspace !== undefined && nextWorkspace !== '') writeUiPrefs({ workspaceId: String(nextWorkspace) })
          writeUiPrefs({ mainView: 'board' })
          setPinnedRoot(null)
          setPinnedWorkspace(null)
          setDrill(null)
          setBoardFocus(focusTaskId === undefined || focusTaskId === null ? null : { taskId: focusTaskId, nonce: Date.now() })
          setBoardKey(current => current + 1)
          setMainViewState('board')
        }
        const closePalette = () => { setPaletteOpen(false); setPaletteQuery(''); setPaletteActive(0) }
        // Enter the pipeline that owns a dispatched goal, even while the plan is
        // still being prepared and no task card exists yet.
        const openGoalSession = (info = {}) => {
          const sessionId = asText(asRecord(info).sessionId) ?? ''
          if (sessionId === '') return false
          setPinnedRoot(sessionId)
          setPinnedWorkspace(asText(asRecord(info).workspaceId) ?? null)
          setDrill({
            taskId: sessionId,
            title: asText(asRecord(info).title) ?? translate('board.orchestrator'),
            branch: null,
            workspaceTitle: '',
            goal: true,
          })
          setMainView('pipeline')
          return true
        }
        const loadPalette = async () => {
          setPaletteData(current => ({ ...current, loading: true, error: '' }))
          const readItems = outcome => {
            if (outcome?.ok !== true) return null
            const inner = asRecord(outcome.value)
            if (inner.ok === false) return null
            return asArray(asRecord(inner.data).items).map(item => asRecord(item))
          }
          try {
            const [boardsOutcome, cardsOutcome] = await Promise.all([
              callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/workspace_board', view: 'full', limit: 50 } }),
              callHost(ctx, 'pm/verb', { verb: 'list', args: { kind: 'dsh/task_card', view: 'full', limit: 200 } }),
            ])
            const boards = readItems(boardsOutcome)
            if (boards === null) {
              const inner = asRecord(boardsOutcome?.value)
              setPaletteData({ boards: [], cards: [], loading: false, loaded: true, error: boardsOutcome?.ok !== true ? String(boardsOutcome?.error ?? '?') : `${asText(inner.code) ?? 'ERROR'}: ${asText(inner.message) ?? ''}` })
              return
            }
            const cards = readItems(cardsOutcome) ?? []
            setPaletteData({ boards: boards.filter(matter => {
              const id = asText(asRecord(asRecord(matter).status).workspaceId) ?? ''
              return id !== '' && id !== 'null' && id !== 'undefined'
            }), cards, loading: false, error: '', loaded: true })
          } catch (error) {
            setPaletteData({ boards: [], cards: [], loading: false, loaded: true, error: String(error?.message ?? error) })
          }
        }
        const openPalette = () => {
          setPaletteOpen(true)
          setPaletteQuery('')
          setPaletteActive(0)
          loadPalette()
        }
        ReactRef.useEffect(() => {
          if (paletteOpen === true) paletteInputRef.current?.focus?.()
        }, [paletteOpen])
        const viewButtonStyle = active => ({
          ...buttonStyle, padding: '2px 8px', fontSize: 11, minHeight: 22,
          ...(active ? { borderColor: 'var(--dsw-alias-brand-primary)', color: 'var(--dsw-alias-brand-primary)', background: 'var(--dsw-alias-bg-layer-2)' } : {}),
        })
        const layout = serviceOf(ctx, 'layout')
        const drawer = PANEL_DRAWERS.includes(tab) ? tab : null
        const drawerBody = drawer === 'overview' ? h(OverviewTab, { key: 'overview' })
          : drawer === 'executions' ? h(ExecutionsTab, { key: 'executions' })
          : drawer === 'console' ? h(ConsoleTab, { key: 'console' })
          : null
        const workspaceTitleOf = id => {
          const found = asArray(paletteData.boards).find(matter => asText(asRecord(asRecord(matter).status).workspaceId) === id)
          return found === undefined ? id : (asText(asRecord(asRecord(found).status).title) ?? id)
        }
        const allPaletteRows = (() => {
          if (paletteOpen !== true) return []
          const rows = [
            { id: 'view:board', section: 'palette.views', label: translate('board.title'), hint: translate('palette.viewBoardHint'), keywords: 'board workspace gantt 看板 甘特', run: () => { setBoardFocus(null); setMainView('board'); closePalette() } },
            { id: 'view:pipeline', section: 'palette.views', label: translate('board.taskLanes'), hint: translate('palette.viewPipelineHint'), keywords: 'pipeline lanes five stage 流水线', run: () => { setPinnedRoot(null); setPinnedWorkspace(null); setMainView('pipeline'); closePalette() } },
          ]
          const seen = new Set()
          for (const matter of asArray(paletteData.boards)) {
            const status = asRecord(asRecord(matter).status)
            const id = asText(status.workspaceId) ?? ''
            if (id === '' || seen.has(id)) continue
            seen.add(id)
            const title = asText(status.title) ?? id
            rows.push({ id: `ws:${id}`, section: 'palette.workspaces', label: title, hint: translate('palette.workspaceHint', { id }), keywords: `${title} ${id} workspace 工作区`, run: () => { goBoard(id); closePalette() } })
          }
          for (const card of asArray(paletteData.cards)) {
            const status = asRecord(asRecord(card).status)
            const taskId = asText(status.taskId) ?? ''
            if (taskId === '') continue
            const title = asText(status.title) ?? taskId
            const workspaceId = asText(status.workspaceId) ?? ''
            const column = asText(status.column) ?? 'backlog'
            const rootId = asText(status.rootSessionId) ?? asText(status.sessionId)
            rows.push({ id: `task:${taskId}`, section: 'palette.tasks', label: title, hint: translate('palette.taskHint', { column: translate(`board.col.${column}`), workspace: workspaceTitleOf(workspaceId) }), keywords: `${title} ${taskId} ${workspaceId} ${status.goal ?? ''}`, run: () => { closePalette(); if (rootId !== undefined) openBoardTask(card); else goBoard(workspaceId, taskId) } })
          }
          return rows
        })()
        const paletteTokens = paletteQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
        const paletteRows = paletteTokens.length === 0 ? allPaletteRows : allPaletteRows.filter(row => {
          const haystack = `${row.label} ${row.hint} ${row.keywords}`.toLowerCase()
          return paletteTokens.every(token => haystack.includes(token))
        })
        const paletteIndex = paletteRows.length === 0 ? 0 : Math.min(paletteActive, paletteRows.length - 1)
        const paletteGroups = []
        for (const row of paletteRows) {
          const last = paletteGroups[paletteGroups.length - 1]
          if (last !== undefined && last.section === row.section) last.rows.push(row)
          else paletteGroups.push({ section: row.section, rows: [row] })
        }
        const handlePanelKeyDown = event => {
          const key = String(event?.key ?? '')
          if ((event?.ctrlKey === true || event?.metaKey === true) && key.toLowerCase() === 'k') {
            event?.preventDefault?.(); event?.stopPropagation?.()
            if (paletteOpen) closePalette(); else openPalette()
            return
          }
          if (key === 'Escape' && paletteOpen) { event?.preventDefault?.(); event?.stopPropagation?.(); closePalette() }
        }
        const handlePaletteKeyDown = event => {
          const key = String(event?.key ?? '')
          if (key === 'ArrowDown') {
            event?.preventDefault?.(); event?.stopPropagation?.()
            if (paletteRows.length > 0) setPaletteActive((paletteIndex + 1) % paletteRows.length)
            return
          }
          if (key === 'ArrowUp') {
            event?.preventDefault?.(); event?.stopPropagation?.()
            if (paletteRows.length > 0) setPaletteActive((paletteIndex - 1 + paletteRows.length) % paletteRows.length)
            return
          }
          if (key === 'Enter') {
            event?.preventDefault?.(); event?.stopPropagation?.()
            paletteRows[paletteIndex]?.run?.()
            return
          }
          if (key === 'Escape') { event?.preventDefault?.(); event?.stopPropagation?.(); closePalette() }
        }
        const renderPalette = () => {
          if (paletteOpen !== true) return null
          return h('div', { key: 'palette', className: 'pmv2-palette-backdrop', 'data-pm-palette-backdrop': '1', onClick: closePalette }, [
            h('div', {
              key: 'dialog', className: 'pmv2-palette', 'data-pm-palette': '1', role: 'dialog', 'aria-modal': 'true', 'aria-label': translate('palette.title'),
              onClick: event => event?.stopPropagation?.(),
            }, [
              h('div', { key: 'full', className: 'pmv2-palette-full' }, [
                h('h3', { key: 'title', className: 'pmv2-palette-title' }, translate('palette.title')),
                h('input', {
                  key: 'input', ref: paletteInputRef, type: 'text', className: 'pmv2-palette-input',
                  value: paletteQuery, placeholder: translate('palette.placeholder'), 'data-pm-palette-input': '1',
                  'aria-label': translate('palette.placeholder'), role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'pm-palette-list',
                  onChange: event => { setPaletteQuery(String(event?.target?.value ?? '')); setPaletteActive(0) },
                  onKeyDown: handlePaletteKeyDown,
                }),
                paletteData.loading === true
                  ? h('div', { key: 'loading', className: 'pmv2-palette-empty', 'data-pm-palette-loading': '1', role: 'status' }, translate('palette.loading'))
                  : paletteData.error !== ''
                    ? h('div', { key: 'error', className: 'pmv2-palette-empty pmv2-board-msg--error', 'data-pm-palette-error': '1', role: 'alert' }, paletteData.error)
                    : paletteRows.length === 0
                      ? h('div', { key: 'empty', className: 'pmv2-palette-empty', 'data-pm-palette-empty': '1', role: 'status' }, translate('palette.empty'))
                      : h('div', { key: 'list', id: 'pm-palette-list', className: 'pmv2-palette-list', role: 'listbox', 'data-pm-palette-list': '1' }, paletteGroups.map(group => h('div', { key: group.section, className: 'pmv2-palette-group', role: 'group' }, [
                        h('div', { key: 'title', className: 'pmv2-palette-grouptitle' }, translate(group.section)),
                        ...group.rows.map(row => {
                          const index = paletteRows.indexOf(row)
                          const active = index === paletteIndex
                          return h('button', {
                            key: row.id, type: 'button', role: 'option', 'aria-selected': active ? 'true' : 'false',
                            className: `pmv2-palette-item${active ? ' pmv2-palette-item--active' : ''}`,
                            'data-pm-palette-item': row.id, 'data-pm-palette-index': String(index),
                            onClick: () => row.run(), onMouseEnter: () => setPaletteActive(index),
                          }, [
                            h('span', { key: 'label', className: 'pmv2-palette-itemtitle' }, row.label),
                            h('span', { key: 'hint', className: 'pmv2-palette-itemhint' }, row.hint),
                          ])
                        }),
                      ]))),
                h('div', { key: 'footer', className: 'pmv2-palette-footer' }, [
                  h('span', { key: 'hint' }, translate('palette.hint')),
                  h('span', { key: 'kbd', className: 'pmv2-board-kbd' }, translate('palette.kbd')),
                ]),
              ]),
            ]),
          ])
        }
        return h('section', {
          'data-pm-panel': 'global',
          'data-pm-tab': tab,
          'data-pm-main': mainView,
          onKeyDown: handlePanelKeyDown,
          style: {
            position: 'relative',
            display: 'flex', flexDirection: 'column', gap: 10,
            padding: '14px 18px', height: '100%', minHeight: 0, overflow: 'hidden',
            fontSize: 13, color: 'var(--dsw-alias-label-primary)',
          },
        }, [
          // The pipeline stage is intentionally chrome-free: one compact
          // topbar lives inside ToolsTab. Only secondary drawers keep a title row.
          drawer === null ? null : h('div', { key: 'header', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } }, [
            h('h2', { key: 't', style: { margin: 0, fontSize: 16, fontWeight: 600 } }, translate('panel.title')),
            h('span', { key: 'pipeline', style: { ...captionStyle, flex: 1 } }, translate('pipeline.title')),
            pendingCount > 0
              ? h('button', {
                key: 'pending', type: 'button', 'data-pm-panel-pending': String(pendingCount),
                style: { ...buttonStyle, color: 'var(--dsw-alias-state-warn-primary)', borderColor: 'var(--dsw-alias-state-warn-primary)' },
                onClick: () => panelStore.set('pipeline'),
              }, `${translate('pipeline.pendingDecisions')} · ${pendingCount}`)
              : null,
            drawer === null ? null : h('button', {
              key: 'drawer-close', type: 'button', 'data-pm-drawer-close': drawer, style: buttonStyle,
              onClick: () => panelStore.set('pipeline'),
            }, translate('pipeline.closeDrawer')),
            h('button', {
              key: 'back', type: 'button', style: buttonStyle,
              onClick: () => { if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(null) },
            }, translate('panel.back')),
          ]),
          h('div', {
            key: 'body', className: 'pmv2-body',
            style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'auto' },
          }, [
            h('style', { key: 'motion', className: 'pmv2-motion' }, MOTION_CSS + BOARD_CSS),
            mainView === 'board'
              ? h(StableBoardTab, { key: `board-${boardKey}`, onOpenTask: stableHandlers.openTask, onOpenPalette: stableHandlers.openPalette, onOpenGoalSession: stableHandlers.openGoalSession, focusTask: boardFocus ?? undefined })
              : h(ToolsTab, {
                key: `pipeline-${pinnedRoot ?? 'auto'}`,
                initialRoot: pinnedRoot ?? undefined,
                initialWorkspace: pinnedWorkspace ?? undefined,
                breadcrumb: drill ?? undefined,
                onBackBoard: () => { setPinnedRoot(null); setPinnedWorkspace(null); setDrill(null); setMainView('board') },
              }),
          ]),
          drawer === null ? null : h('div', {
            key: 'drawer',
            'data-pm-drawer': drawer,
            style: {
              position: 'absolute', inset: 0, zIndex: 40,
              display: 'flex', flexDirection: 'column', gap: 10,
              padding: '14px 18px', overflow: 'auto',
              background: 'var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, white))',
            },
          }, [
            h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
              h('h3', { key: 't', style: { margin: 0, fontSize: 14 } }, translate(`panel.tab.${drawer}`)),
              h('div', { key: 's', style: { flex: 1 } }),
              h('button', {
                key: 'close', type: 'button', 'data-pm-drawer-close': drawer, style: buttonStyle,
                onClick: () => panelStore.set('pipeline'),
              }, translate('pipeline.closeDrawer')),
            ]),
            drawerBody,
          ]),
          renderPalette(),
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
      const parts = ['ontos']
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

    let dictionary = en
    let localeFace
    /** Namespace dictionaries are registered at most once per plugin instance. */
    let localeRegistered = false
    /**
     * The local dictionary for the Host's current UI language. This surface
     * renders its own text, so it reads the locale snapshot directly instead of
     * borrowing a bound namespace translator: a namespace the Host face did not
     * register would otherwise paint raw i18n keys into the UI. Only en/zh are
     * carried; every other UI language falls back to English, like the Host
     * fallback chain would.
     */
    function localDictionary() {
      if (localeFace !== undefined && localeFace !== null) {
        try {
          const active = activeLocaleOf(localeFace)
          if (active !== undefined) return active.toLowerCase().startsWith('zh') ? zh : en
        } catch { /* keep the seeded dictionary */ }
      }
      return dictionary ?? en
    }

    function translate(key, params) {
      const table = localDictionary()[key] ?? (en[key] ?? key)
      if (params === undefined) return table
      return String(table).replace(/\{([a-z]+)\}/gi, (match, name) => (params[name] === undefined ? match : String(params[name])))
    }

    /** Active UI language id from the Host locale face (snapshot object, or a legacy string getter). */
    function activeLocaleOf(locale) {
      try {
        const snapshot = typeof locale.getSnapshot === 'function' ? locale.getSnapshot() : undefined
        const fromSnapshot = typeof snapshot === 'string' ? snapshot : asText(asRecord(snapshot).active)
        if (fromSnapshot !== undefined) return fromSnapshot
      } catch { /* fall through to the legacy getter */ }
      try {
        const raw = typeof locale.getLocale === 'function' ? locale.getLocale() : undefined
        if (typeof raw === 'string') return raw
        return asText(asRecord(raw).active)
      } catch { return undefined }
    }

    function installLocale(ctx) {
      // Optional services must go through ctx.get: reading ctx.<name> directly
      // requires an `inject` entry and throws for anything we do not inject.
      const locale = serviceOf(ctx, 'locale')
      if (!locale) return
      if (typeof locale.register === 'function' && localeRegistered === false) {
        try { locale.register(LOCALE_NS, { en, zh }) } catch { /* locale is optional */ }
        localeRegistered = true
      }
      // Keep the face itself: translate() re-reads its active language per call,
      // so a switch needs no re-registration. Registration is best-effort (it
      // lets the framework seat see our copy) and never gates rendering.
      localeFace = locale
      try {
        const active = activeLocaleOf(locale)
        dictionary = active !== undefined && active.toLowerCase().startsWith('zh') ? zh : en
      } catch { dictionary = en }
    }

    /**
     * Re-render one component tree when the Host UI language changes. The
     * translator itself reads the active locale at call time, so a render
     * after the locale snapshot changes updates every label in place.
     */
    function useLocaleRefresh(ctx) {
      const [version, setVersion] = React.useState(0)
      React.useEffect(() => {
        // Second chance to bind a locale service that appeared after activate;
        // repaint only when that actually changed the active dictionary (a
        // mount with the locale already bound needs no extra render pass).
        const before = localDictionary()
        try { installLocale(ctx) } catch { /* optional locale */ }
        if (localDictionary() !== before) setVersion(current => current + 1)
        const locale = serviceOf(ctx, 'locale')
        if (locale === undefined || locale === null || typeof locale.subscribe !== 'function') return undefined
        try {
          return locale.subscribe(() => { setVersion(current => current + 1) })
        } catch { return undefined }
      }, [])
      return version
    }

    // The DSH shell renders session buttons with full 36-char UUID labels; long
    // ids overlap in the session tab strip. This cosmetic guard truncates only
    // labels whose text starts with `session-`, preserving the full id in the
    // title attribute. It never changes structure or click handlers.
    function installUuidTruncation() {
      if (typeof document === 'undefined' || typeof NodeFilter === 'undefined') return
      if (installUuidTruncation.installed === true) return
      installUuidTruncation.installed = true
      const shorten = () => {
        try {
          const doc = document
          const body = doc.body
          if (body === null || body === undefined) return
          const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT)
          let node = walker.nextNode()
          const marked = new Set()
          while (node !== null) {
            const text = String(node.nodeValue ?? '')
            const clean = text.trim()
            if (/^session-[0-9a-f]{8}-/i.test(clean) && clean.length > 22) {
              const parent = node.parentElement
              if (parent !== null && parent.getAttribute('data-pm-uuid-short') !== '1') {
                parent.setAttribute('data-pm-uuid-short', '1')
                // The panel publishes semantic labels for top-level sessions;
                // otherwise keep the deterministic id compaction.
                let label
                try {
                  const capsule = window.__pmSessionCapsules?.[clean]
                  if (capsule !== undefined && capsule !== null) label = capsule.label
                } catch { /* cosmetic only */ }
                if (label === undefined) label = `${clean.slice(0, 15)}…${clean.slice(-4)}`
                parent.setAttribute('title', (() => {
                  try {
                    const capsule = window.__pmSessionCapsules?.[clean]
                    return capsule?.title ?? clean
                  } catch { return clean }
                })())
                parent.style.maxWidth = '220px'
                parent.style.overflow = 'hidden'
                parent.style.textOverflow = 'ellipsis'
                parent.style.whiteSpace = 'nowrap'
                parent.style.flexShrink = '0'
                node.nodeValue = text.replace(clean, label)
                marked.add(parent)
              }
            }
            node = walker.nextNode()
          }
          // Multi-tab shell strips: keep one scrollable row with edge fades so
          // capsules cannot overlap; single buttons keep their own ellipsis.
          const containers = new Set()
          for (const parent of marked) {
            const container = parent.parentElement
            if (container !== null) containers.add(container)
          }
          for (const container of containers) {
            const count = [...container.querySelectorAll('[data-pm-uuid-short="1"]')].length
            if (count < 2) continue
            container.setAttribute('data-pm-capsule-scroll', '1')
            container.style.overflowX = 'auto'
            container.style.overflowY = 'hidden'
            container.style.scrollbarWidth = 'thin'
            container.style.maskImage = 'linear-gradient(to right, transparent 0, black 12px, black calc(100% - 12px), transparent 100%)'
            container.style.webkitMaskImage = container.style.maskImage
          }
        } catch { /* cosmetic only */ }
      }
      shorten()
      try {
        const observer = new MutationObserver(() => {
          try { clearTimeout(installUuidTruncation.timer) } catch { /* ignore */ }
          installUuidTruncation.timer = setTimeout(shorten, 120)
        })
        const doc = document
        observer.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true })
      } catch { /* observer is optional */ }
    }

    // ── S03 · Dark Precision Engineering ────────────────────────────────
    // The whole-site theme is registered through the DSH theme service so
    // both the application shell and the Ontos panel read one
    // charcoal ladder, one lavender accent and one focus-ring contract.
    const S03_THEME_ID = 's03-dark-precision'
    const S03_FONT_SANS = "'Geist', 'Inter Tight', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif"
    const S03_FONT_MONO = "'Geist Mono', 'JetBrains Mono', ui-monospace, monospace"
    const S03_THEME_TOKENS = {
      '--bg-canvas': '#08090A',
      '--bg-l1': '#0F1012',
      '--bg-l2': '#16181C',
      '--bg-l3': '#1E2128',
      '--ink-primary': '#F4F5F6',
      '--ink-secondary': '#9A9FA8',
      '--ink-muted': '#858B94',
      '--cta-white-bg': '#F4F5F6',
      '--cta-white-ink': '#08090A',
      '--accent-bg': '#4F5BD5',
      '--accent-link': '#7C88F5',
      '--border-hairline': '#23262B',
      '--border-hover': 'rgba(255,255,255,0.16)',
      '--specular-top': 'inset 0 1px 0 0 rgba(255,255,255,0.06)',
      '--s03-font-sans': S03_FONT_SANS,
      '--s03-font-mono': S03_FONT_MONO,
      '--dsw-font-family': S03_FONT_SANS,
      '--ds-font-family-code': S03_FONT_MONO,
      '--dsw-font-family-brand': S03_FONT_SANS,
      '--dsw-radius-xs': '4px',
      '--dsw-radius-sm': '6px',
      '--dsw-radius-md': '8px',
      '--dsw-radius-lg': '12px',
      '--dsw-radius-xl': '12px',
      '--dsw-radius-panel': '12px',
      '--dsw-focus-ring-color': '#7C88F5',
      '--dsw-alias-bg-base': '#08090A',
      '--dsw-alias-bg-document-preview': '#08090A',
      '--dsw-alias-bg-layer-1': '#0F1012',
      '--dsw-alias-bg-layer-2': '#16181C',
      '--dsw-alias-bg-layer-3': '#1E2128',
      '--dsw-alias-bg-module-platform': '#0F1012',
      '--dsw-alias-bg-multi-select': '#16181C',
      '--dsw-alias-bg-overlay': 'rgba(4, 5, 6, 0.72)',
      '--dsw-alias-bg-skeleton': '#1E2128',
      '--dsw-alias-label-primary': '#F4F5F6',
      '--dsw-alias-label-secondary': '#9A9FA8',
      '--dsw-alias-label-tertiary': '#858B94',
      '--dsw-alias-label-caption': '#858B94',
      '--dsw-alias-label-dimmed': '#858B94',
      '--dsw-alias-label-primary-dimmed': '#C9CDD3',
      '--dsw-alias-label-primary-bluish': '#C7CBF9',
      '--dsw-alias-label-primary-foreground': '#08090A',
      '--dsw-alias-label-primary-inverted': '#08090A',
      '--dsw-alias-label-inverted': '#08090A',
      '--dsw-alias-label-on-color': '#F4F5F6',
      '--dsw-alias-label-deep-diving': '#B8BEF8',
      '--dsw-alias-label-deep-diving-shimmer': 'rgba(184, 190, 248, 0.55)',
      '--dsw-alias-label-shimmer': 'rgba(244, 245, 246, 0.45)',
      '--dsw-alias-brand-primary': '#7C88F5',
      '--dsw-alias-brand-primary-invert': '#08090A',
      '--dsw-alias-brand-primary-new-colorprimary-new-color': '#7C88F5',
      '--dsw-alias-brand-text': '#F4F5F6',
      '--dsw-alias-border-l1': '#23262B',
      '--dsw-alias-border-l2': '#2B2F36',
      '--dsw-alias-border-l3': '#363B44',
      '--dsw-alias-border-l4': '#454B56',
      '--dsw-alias-border-selected': '#7C88F5',
      '--dsw-alias-border-inverted': 'rgba(255, 255, 255, 0.16)',
      '--dsw-alias-border-inverted2': 'rgba(255, 255, 255, 0.24)',
      '--dsw-alias-button-primary-fill': '#F4F5F6',
      '--dsw-alias-button-primary-hover': '#E6E8EB',
      '--dsw-alias-button-primary-dimmed': 'rgba(244, 245, 246, 0.5)',
      '--dsw-alias-button-contrast-fill': '#F4F5F6',
      '--dsw-alias-button-elevated-fill': '#16181C',
      '--dsw-alias-button-floating-fill': '#0F1012',
      '--dsw-alias-button-floating-hover': '#16181C',
      '--dsw-alias-button-ghost-active-border': '#454B56',
      '--dsw-alias-button-ghost-active-fill': '#1E2128',
      '--dsw-alias-button-ghost-active-hover': '#23262B',
      '--dsw-alias-button-info-fill': '#4F5BD5',
      '--dsw-alias-button-info-hover': '#5E6AE0',
      '--dsw-alias-button-tool-bar-fill-invisible': 'rgba(8, 9, 10, 0.36)',
      '--dsw-alias-button-tool-bar-fill': 'rgba(22, 24, 28, 0.78)',
      '--dsw-alias-button-tool-bar-hover': 'rgba(30, 33, 40, 0.92)',
      '--dsw-alias-card-fill': '#0F1012',
      '--dsw-alias-card-fill-hover': '#16181C',
      '--dsw-alias-card-tile-fill': '#16181C',
      '--dsw-alias-settings-card-fill': '#0F1012',
      '--dsw-alias-settings-card-stroke': '#23262B',
      '--dsw-alias-interactive-bg-hover': 'rgba(255, 255, 255, 0.06)',
      '--dsw-alias-interactive-bg-active': 'rgba(255, 255, 255, 0.10)',
      '--dsw-alias-interactive-bg-hover-accent': 'rgba(124, 136, 245, 0.14)',
      '--dsw-alias-interactive-bg-hover-danger': 'rgba(224, 112, 112, 0.12)',
      '--dsw-alias-interactive-bg-hover-solid': '#1E2128',
      '--dsw-alias-link': '#7C88F5',
      '--dsw-alias-menu-icon': '#9A9FA8',
      '--dsw-alias-menu-group-header-fill': 'rgba(15, 16, 18, 0.94)',
      '--dsw-alias-markdown-citation': '#2B2F36',
      '--dsw-alias-markdown-code-block-banner': '#16181C',
      '--dsw-alias-markdown-code-block': '#0F1012',
      '--dsw-alias-markdown-code-segment-selected': '#1E2128',
      '--dsw-alias-markdown-code-segment-unselected': '#0F1012',
      '--dsw-alias-markdown-inline-code': '#1E2128',
      '--dsw-alias-markdown-placeholder': '#0F1012',
      '--dsw-alias-markdown-tag': '#16181C',
      '--dsw-alias-hovercard-bg': '#16181C',
      '--dsw-alias-hovercard-label-primary': '#F4F5F6',
      '--dsw-alias-hovercard-label-secondary': '#9A9FA8',
      '--dsw-alias-hovercard-label-tertiary': '#858B94',
      '--dsw-alias-hovercard-state-done': '#9C8FE0',
      '--dsw-alias-hovercard-state-error': '#E07070',
      '--dsw-alias-illustration-background': '#16181C',
      '--dsw-alias-illustration-backing': '#1E2128',
      '--dsw-alias-illustration-detail': '#2B2F36',
      '--dsw-alias-illustration-shadow': '#08090A',
      '--dsw-alias-illustration-surface': '#16181C',
      '--dsw-alias-illustration-inset': '#0F1012',
      '--dsw-alias-scrollbar-bg-l1': '#2A2E35',
      '--dsw-alias-scrollbar-bg-l2': '#3A3F48',
      '--dsw-alias-scrollbar-hover-l1': '#3A3F48',
      '--dsw-alias-scrollbar-hover-l2': '#4A505B',
      '--dsw-alias-state-business-primary': '#7C88F5',
      '--dsw-alias-state-business-tertiary': 'rgba(124, 136, 245, 0.16)',
      '--dsw-alias-state-success-primary': '#6FBF9A',
      '--dsw-alias-state-success-secondary': '#8FD4B3',
      '--dsw-alias-state-success-tertiary': 'rgba(111, 191, 154, 0.16)',
      '--dsw-alias-state-warn-primary': '#D6A45C',
      '--dsw-alias-state-warn-secondary': '#E0B372',
      '--dsw-alias-state-warn-tertiary': 'rgba(214, 164, 92, 0.16)',
      '--dsw-alias-state-warn-label': '#D6A45C',
      '--dsw-alias-state-error-primary': '#E07070',
      '--dsw-alias-state-error-secondary': '#F09A9A',
      '--dsw-alias-state-idle-primary': '#858B94',
      '--dsw-alias-state-done-primary': '#9C8FE0',
      '--dsw-alias-switch-thumb': '#F4F5F6',
      '--dsw-alias-toast-action': '#7C88F5',
      '--dsw-alias-toast-bg': '#1E2128',
      '--dsw-alias-toast-label': '#F4F5F6',
      '--dsw-alias-tooltip-bg': '#1E2128',
      '--dsw-alias-tooltip-key-bg': '#2B2F36',
      '--dsw-alias-tooltip-label': '#F4F5F6',
      '--dsw-alias-trajectory-accent': '#7C88F5',
      '--dsw-alias-turn-trigger-bg': '#0F1012',
      '--dsw-alias-turn-trigger-bg-hover': 'rgba(255, 255, 255, 0.06)',
      '--dsw-alias-chart-messages': '#7C88F5',
      '--dsw-alias-chart-system': '#9A9FA8',
      '--dsw-alias-chart-tools': '#9C8FE0',
      '--dsw-alias-json-tree-hover': 'rgba(255, 255, 255, 0.06)',
      '--dsw-alias-json-tree-icon': '#858B94',
      '--dsw-alias-json-tree-keyword': '#8FA3F7',
      '--dsw-alias-json-tree-number': '#C9A46B',
      '--dsw-alias-json-tree-property': '#9A9FA8',
      '--dsw-alias-json-tree-punctuation': '#858B94',
      '--dsw-alias-json-tree-string': '#6FBF9A',
      '--dsw-menu-surface-fill': 'rgba(22, 24, 28, 0.92)',
      '--dsw-specific-menu': 'rgba(22, 24, 28, 0.92)',
      '--dsw-specific-selector': '#1E2128',
      '--dsw-specific-sidebar-fill': '#0F1012',
      '--dsw-specific-sidebar-nav-item-active': '#16181C',
      '--dsw-specific-sidebar-nav-item-active-accent': '#7C88F5',
      '--dsw-specific-tip': '#16181C',
      '--dsw-specific-guide-hero': '#0F1012',
      '--dsw-specific-input-major': '#0F1012',
      '--dsw-specific-login-input': '#0F1012',
      '--dsw-specific-bubble': '#16181C',
      '--dsw-specific-bubble-highlight': '#1E2128',
      '--dsw-specific-file-upload-track': 'rgba(255, 255, 255, 0.08)',
      '--dsw-specific-sidebar-right-flash': 'rgba(124, 136, 245, 0.22)',
    }
    const S03_GLOBAL_CSS = `
html { color-scheme: dark; }
body {
  --dsh-content-font-size: 15px !important;
  font-family: var(--s03-font-sans), var(--dsw-font-family, sans-serif);
  font-variant-numeric: tabular-nums;
  text-autospace: normal;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  scrollbar-color: var(--dsw-alias-scrollbar-bg-l1, #2A2E35) transparent;
}
body {
  --dsw-shadow-lv1: 0 2px 8px rgba(0, 0, 0, 0.24);
  --dsw-shadow-lv2: 0 6px 18px rgba(0, 0, 0, 0.32);
  --dsw-shadow-lv3: 0 12px 32px rgba(0, 0, 0, 0.42);
  --dsw-menu-backdrop-filter: blur(12px) saturate(120%);
  --dsw-elevation-stroke-color: var(--border-hairline, #23262B);
  text-autospace: normal;
}
code, pre, kbd, samp { font-family: var(--s03-font-mono), var(--ds-font-family-code, monospace); }
::selection { background: rgba(79, 91, 213, 0.42); color: #F4F5F6; }
body :focus-visible {
  outline: 2px solid var(--accent-link, #7C88F5) !important;
  outline-offset: 2px !important;
}
body ::-webkit-scrollbar { width: 10px; height: 10px; }
body ::-webkit-scrollbar-thumb { background: var(--dsw-alias-scrollbar-bg-l1, #2A2E35); border-radius: 8px; border: 2px solid transparent; background-clip: content-box; }
body ::-webkit-scrollbar-thumb:hover { background: var(--dsw-alias-scrollbar-hover-l1, #3A3F48); border: 2px solid transparent; background-clip: content-box; }
`
    function installS03Theme(ctx) {
      let inject
      try { inject = ctx === undefined || ctx === null ? undefined : ctx.inject } catch { return }
      if (typeof inject !== 'function') return
      try {
        inject.call(ctx, ['theme'], scope => {
          const theme = serviceOf(scope, 'theme')
          let disposeTheme
          let previous
          let refreshLayer
          const refreshTimers = []
          const applyLayer = () => {
            try {
              if (typeof theme?.overrideTokens !== 'function') return false
              const pairs = {}
              for (const [name, value] of Object.entries(S03_THEME_TOKENS)) pairs[name] = { light: value, dark: value }
              try { refreshLayer?.() } catch { /* optional */ }
              refreshLayer = theme.overrideTokens('s03-dark-precision', pairs)
              return true
            } catch { return false }
          }
          if (theme !== undefined && theme !== null) {
            try { previous = asText(asRecord(theme.getTheme?.()).preference) } catch { /* optional */ }
            // Register the S03 definition so it is discoverable for inspection
            // and future pickers. The active appearance uses DSH's built-in
            // `dark` preference plus a token layer: a custom theme id is not a
            // durable preference, so the settings scope would adopt the stored
            // light/system value back over it on the first host sync.
            try {
              disposeTheme = theme.register({ id: S03_THEME_ID, colorScheme: 'dark', tokens: S03_THEME_TOKENS })
            } catch { /* an earlier fiber may still hold the id */ }
            try {
              if (theme.getTheme?.()?.preference !== 'dark' && typeof theme.setTheme === 'function') theme.setTheme('dark')
            } catch { /* older host: keep its theme */ }
            applyLayer()
            // Plugin activation can run before the layout presenter subscribes
            // to `theme/change`; re-assert the dark base and re-emit the token
            // layer once the presenter is listening so S03 lands in one boot.
            const ensureApplied = () => {
              try {
                if (typeof document === 'undefined') return
                const hostBody = document.querySelector('body')
                if (hostBody === null || hostBody.hasAttribute('data-ds-dark-theme')) return
                try { if (theme.getTheme?.()?.preference !== 'dark') theme.setTheme('dark') } catch { /* optional */ }
                applyLayer()
              } catch { /* optional */ }
            }
            if (typeof window !== 'undefined' && typeof document !== 'undefined') {
              for (const delay of [0, 120, 400]) {
                try { refreshTimers.push(setTimeout(ensureApplied, delay)) } catch { /* optional */ }
              }
            }
          }
          let style = null
          try {
            if (typeof document === 'undefined') throw new Error('no document')
            style = document.createElement('style')
            style.dataset.plugin = '@local/ontos'
            style.dataset.pluginCss = 's03/dark-precision.css'
            style.textContent = S03_GLOBAL_CSS
            document.head.appendChild(style)
          } catch { style = null }
          return () => {
            for (const timer of refreshTimers) { try { clearTimeout(timer) } catch { /* optional */ } }
            try { style?.remove() } catch { /* optional */ }
            try { refreshLayer?.() } catch { /* optional */ }
            try {
              if (theme !== undefined && theme !== null && previous !== undefined && previous !== 'dark' && previous !== S03_THEME_ID && typeof theme.setTheme === 'function') {
                theme.setTheme(previous)
              }
            } catch { /* optional */ }
            try { disposeTheme?.() } catch { /* optional */ }
          }
        })
      } catch { /* theme service is optional */ }
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        installLocale(ctx)
        installS03Theme(ctx)
        try { installUuidTruncation() } catch { /* cosmetic only */ }
        // The locale plugin awaits the native language bridge before it
        // provides the service, so activation order is not guaranteed: wait for
        // it optionally and bind the translator/dictionaries as soon as it
        // exists (the mount effect re-checks as a second safety net).
        try {
          if (ctx !== undefined && ctx !== null && typeof ctx.inject === 'function') {
            ctx.inject(['locale'], scope => {
              try { installLocale(scope) } catch { /* optional locale */ }
              return () => { /* the last binding stays valid for this closure */ }
            })
          }
        } catch { /* locale is optional */ }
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
            { name: DOCK_SLOT, id: 'ontos-status', order: 5, locale: LOCALE_NS },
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
                ({ size = 16 } = {}) => h('svg', {
                  viewBox: '0 0 24 24',
                  width: size,
                  height: size,
                  fill: 'none',
                  stroke: 'currentColor',
                  strokeWidth: 1.8,
                  strokeLinecap: 'round',
                  strokeLinejoin: 'round',
                  'aria-hidden': 'true',
                  focusable: 'false',
                },
                h('path', { d: 'M 15.38 4.75 A 8 8 0 1 0 19.72 14.1' }),
                h('path', { d: 'M 11.2 12.8 Q 14.8 11.2 18.2 6.8' }),
                h('circle', { cx: 11.2, cy: 12.8, r: 2.1, fill: 'currentColor', stroke: 'none' }),
                h('circle', { cx: 18.2, cy: 6.8, r: 2, fill: 'currentColor', stroke: 'none' })),
              ),
            )
          } catch { /* the sidebar list is optional too */ }
        }
      },
      // Test hooks: the loader ignores extra fields.
      __test: {
        applyControl, applyAction, fieldEntries, actionNames, optionsFor: () => [],
        resolveTakeover, translate, installLocale, callHost, CHANNEL,
        laneOf, groupLanes, pendingOf, answerItem, panelStore, showPanel, resolveBootMainView, PANEL_TABS, PANEL_DRAWERS, LANES,
        formatMoney, formatCompact, budgetMetrics, cleanTaskTitle, shortIdOf, shortBranchOf, stageTextOf,
        conflictFilesOf, cardSpendTextOf, cardSpendInfoOf, cardRunBadgeOf, cardStageProgressOf, cardBlockingOf, linkCreatesCycle, activeMembersOf,
        readUiPrefs, writeUiPrefs, resetUiPrefs, UI_PREFS_KEY,
        resetBoardCache: () => { boardCache = null },
        STAGES, ASSIGNABLE_STAGES, STAGE_COLORS, flipCards, motionAllowed,
        S03_THEME_ID, S03_THEME_TOKENS, S03_GLOBAL_CSS, S03_FONT_SANS, S03_FONT_MONO,
        archivedSessionIdsOf, eventLabel, formatOffset, timelineRows, timelineDetail, eventsOfSession,
        mentionSegments, renderRefChip, svgIcon, mentionToken, fileMention, triggerBoundaryOk,
        rankByName, alignmentScore, relativeAge, commandRowOf, slashMenuRows, skillMenuRows,
        commandCatalogOf, claimedCommandHint, referenceMenuRows, NATIVE_ICONS,
        shortSessionLabel, transcriptReadOnly, transcriptMerge, busRouteGeometry, adjacentRouteGeometry, navSessionTitle, isBareSessionTitle, navPipelineState, navPipelineUndelivered,
        sanitizeAgentTitle, semanticMemberTitle, shortModelName, memberStateKey,
      },
    }
  },
})
;
//# sourceMappingURL=??@local/ontos/client.js.map&rev=1980ed99fd18
