/**
 * In-process Harness services for the standalone host.
 *
 * Headless DSH is one process per turn. The pipeline still needs a stable
 * session id, a live agent, and a subagent recruit, so this harness keeps the
 * conversation open across turns and resumes the persisted DSH session when
 * the next prompt arrives.
 */

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const POLL_MS = 400

function textOf(value, max = 20_000) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function promptText(request = {}) {
  if (Array.isArray(request.content)) {
    return request.content
      .filter(part => part?.type === 'text' && typeof part.text === 'string')
      .map(part => part.text)
      .join('\n')
      .trim()
  }
  return textOf(request.text ?? request.prompt)
}

function sessionView(record) {
  return {
    id: record.id,
    seq: record.events.length,
    header: record.header,
    live: record.live === true,
    surface: { nodes: record.events.map((_, index) => index) },
    snapshotEvents(from = 0, to = record.events.length) {
      const start = Math.max(0, Number(from) || 0)
      const end = Math.max(start, Number(to) || record.events.length)
      return record.events.slice(start, end)
    },
  }
}

function pushEvent(record, type, data) {
  record.events.push({
    seq: record.events.length,
    type,
    time: Date.now(),
    data: data ?? {},
  })
}

function dshHome() {
  const home = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return home
}

function findSessionLog(sessionId) {
  const home = dshHome()
  if (home === '' || typeof sessionId !== 'string' || sessionId === '') return undefined
  const root = join(home, 'sessions')
  if (!existsSync(root)) return undefined
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === sessionId) {
          const log = join(path, 'session.v4.jsonl.zstd')
          if (existsSync(log)) return log
        }
        stack.push(path)
      }
    }
  }
  return undefined
}

function readSessionLog(sessionId) {
  const file = findSessionLog(sessionId)
  if (file === undefined) return []
  try {
    const raw = execFileSync('zstd', ['-dc', file], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
    const events = []
    for (const line of raw.split('\n')) {
      if (line.trim() === '') continue
      try { events.push(JSON.parse(line)) } catch { /* skip a torn line */ }
    }
    return events
  } catch {
    return []
  }
}

/** Headless --json omits tool calls. Copy them from the persisted DSH session. */
function importPersistedTools(record) {
  if (typeof record.dshSessionId !== 'string' || record.dshSessionId === '') return
  if (record.importedCalls === undefined) record.importedCalls = new Set()
  const events = readSessionLog(record.dshSessionId)
  for (const event of events) {
    const type = String(event?.type ?? '')
    const data = event?.data ?? {}
    if (type === 'tool/call') {
      const callId = typeof data.callId === 'string' ? data.callId : ''
      if (callId === '' || record.importedCalls.has(`call:${callId}`)) continue
      record.importedCalls.add(`call:${callId}`)
      pushEvent(record, 'tool/call', {
        callId,
        name: typeof data.name === 'string' ? data.name : 'tool',
        turn: data.turn,
        step: data.step,
      })
    } else if (type === 'tool/result') {
      const callId = typeof data.message?.toolCallId === 'string'
        ? data.message.toolCallId
        : typeof data.callId === 'string' ? data.callId : ''
      if (callId === '' || record.importedCalls.has(`result:${callId}`)) continue
      record.importedCalls.add(`result:${callId}`)
      pushEvent(record, 'tool/result', { callId, message: { toolCallId: callId } })
    } else if (type === 'request/header' && record.model === undefined) {
      const config = data.header?.config
      if (typeof config?.provider === 'string' && typeof config?.model === 'string') {
        record.observedModel = { provider: config.provider, model: config.model }
      }
    }
  }
}

function transcriptOf(record) {
  const lines = []
  for (const event of record.events) {
    const text = typeof event?.data?.text === 'string'
      ? event.data.text
      : typeof event?.data?.message?.content?.[0]?.text === 'string'
        ? event.data.message.content[0].text
        : ''
    if (text.trim() === '') continue
    if (event.type === 'user/message') lines.push(`User: ${text.trim()}`)
    else if (event.type === 'assistant/message' || event.type === 'text' || event.type === 'final') {
      lines.push(`Assistant: ${text.trim()}`)
    }
  }
  return lines.join('\n')
}

/**
 * @param {{ scheduler: object, schedulerSessions?: object, schedulerQuery?: object }} options
 */
export function mountStandaloneHarness(options = {}) {
  const scheduler = options.scheduler
  if (scheduler === undefined || typeof scheduler.start !== 'function') {
    throw new Error('standalone harness requires the DSH scheduler')
  }
  const records = new Map()
  const agents = new Map()
  const ownedJobs = new Set()
  const ownedDshSessions = new Set()
  let disposed = false

  function requireRecord(sessionId) {
    const record = records.get(String(sessionId))
    if (record === undefined) {
      throw Object.assign(new Error(`session "${sessionId}" is not mounted`), { code: 'NOT_FOUND' })
    }
    if (record.live !== true) {
      throw Object.assign(new Error(`session "${sessionId}" is not live`), { code: 'PRECONDITION_FAILED' })
    }
    return record
  }

  function agentOf(record) {
    let agent = agents.get(record.id)
    if (agent !== undefined) return agent
    agent = {
      id: record.id,
      get status() { return record.running === true ? 'running' : 'idle' },
      get session() { return sessionView(record) },
      inbox: record.inbox,
      model: {
        current() { return record.model ?? record.observedModel },
        select(selection = {}) {
          const provider = textOf(selection.provider, 200)
          const model = textOf(selection.model, 200)
          if (provider === '' || model === '') throw new Error('model selection requires provider and model')
          record.model = {
            provider,
            model,
            ...textOf(selection.reasoningEffort, 80) === '' ? {} : { reasoningEffort: textOf(selection.reasoningEffort, 80) },
          }
          return record.model
        },
      },
      inject(message) {
        const text = promptText(message) || textOf(message?.content?.[0]?.text) || textOf(message?.text)
        if (text === '') return
        record.inbox.nextStep.push({ text })
        if (record.running !== true && record.live === true) {
          void promptSession(record, text, { fromInbox: true }).catch(() => {})
        }
      },
    }
    agents.set(record.id, agent)
    return agent
  }

  function createRecord({ cwd, parentSession, title }) {
    const sessionId = `session-${randomUUID()}`
    const record = {
      id: sessionId,
      header: {
        id: sessionId,
        cwd: resolve(cwd || process.cwd()),
        createdAt: new Date().toISOString(),
        origin: 'ontos-standalone',
        ...parentSession === undefined ? {} : { parentSession, delegationDepth: 1 },
      },
      live: true,
      running: false,
      events: [],
      title: title ?? sessionId,
      dshSessionId: undefined,
      jobId: undefined,
      absorbed: 0,
      queue: [],
      inbox: { nextTurn: [], nextStep: [] },
      model: undefined,
      waiters: [],
    }
    records.set(sessionId, record)
    agentOf(record)
    return record
  }

  function absorb(record, collected) {
    const events = Array.isArray(collected?.events) ? collected.events : []
    for (const event of events.slice(record.absorbed)) {
      const data = event?.data ?? event ?? {}
      const type = String(event?.type ?? data.type ?? 'event')
      if (type === 'session' && typeof data.sessionId === 'string' && data.sessionId.length > 0) {
        record.dshSessionId = data.sessionId
        ownedDshSessions.add(data.sessionId)
      }
      if (type === 'text' && typeof data.text === 'string' && data.text.trim() !== '') {
        pushEvent(record, 'assistant/message', {
          text: data.text,
          message: { role: 'assistant', content: [{ type: 'text', text: data.text }] },
        })
      } else if (type === 'final') {
        if (typeof data.sessionId === 'string' && data.sessionId.length > 0) {
          record.dshSessionId = data.sessionId
          ownedDshSessions.add(data.sessionId)
        }
        const text = typeof data.text === 'string' ? data.text : ''
        if (text.trim() !== '') {
          pushEvent(record, 'assistant/message', {
            text,
            message: { role: 'assistant', content: [{ type: 'text', text }] },
          })
        }
        pushEvent(record, 'turn/end', { reason: data.reason ?? { kind: 'completed' }, text })
      } else {
        pushEvent(record, type, data)
      }
    }
    record.absorbed = events.length
  }

  async function follow(record, jobId) {
    while (!disposed && record.live === true) {
      const collected = scheduler.collect({ jobId })
      if (collected === undefined) break
      absorb(record, collected)
      importPersistedTools(record)
      if (collected.status !== 'running' && collected.status !== 'stopping') return collected
      await new Promise(resolveWait => setTimeout(resolveWait, POLL_MS))
    }
    return scheduler.collect({ jobId })
  }

  async function startTurn(record, text) {
    const history = record.dshSessionId === undefined ? transcriptOf(record) : ''
    const prompt = history === '' || history.includes(text)
      ? text
      : `${history}\n\nUser: ${text}`
    pushEvent(record, 'user/message', { text })
    pushEvent(record, 'turn/start', { text })
    record.running = true
    record.absorbed = 0
    let started
    try {
      started = await scheduler.start({
        prompt,
        cwd: record.header.cwd,
        label: record.title,
        ...record.dshSessionId === undefined ? {} : { sessionId: record.dshSessionId },
        ...record.model === undefined ? {} : { model: record.model },
      })
    } catch (error) {
      if (record.dshSessionId === undefined) throw error
      // The persisted session could not be resumed. Start a fresh turn and
      // carry the transcript so the next answer still sees the prior work.
      record.dshSessionId = undefined
      const retryPrompt = `${transcriptOf(record)}\n\nUser: ${text}`
      started = await scheduler.start({
        prompt: retryPrompt,
        cwd: record.header.cwd,
        label: record.title,
        ...record.model === undefined ? {} : { model: record.model },
      })
    }
    record.jobId = started.jobId
    if (typeof started.jobId === 'string') ownedJobs.add(started.jobId)
    if (typeof started.sessionId === 'string' && started.sessionId.length > 0) {
      record.dshSessionId = started.sessionId
      ownedDshSessions.add(started.sessionId)
    }
    const finished = await follow(record, started.jobId)
    if (finished !== undefined) absorb(record, finished)
    importPersistedTools(record)
    record.running = false
    record.jobId = undefined
    const waiters = record.waiters.splice(0)
    for (const resolveWait of waiters) resolveWait(finished)
    const next = record.queue.shift()
    if (next !== undefined && record.live === true) {
      void promptSession(record, next).catch(() => {})
    }
    return started
  }

  async function promptSession(record, text, options = {}) {
    if (record.running === true && options.fromInbox !== true) {
      record.queue.push(text)
      return { accepted: true, sessionId: record.id, queued: true }
    }
    if (record.running === true) {
      record.queue.push(text)
      return { accepted: true, sessionId: record.id, queued: true }
    }
    const started = await startTurn(record, text)
    return { accepted: true, sessionId: record.id, jobId: started.jobId }
  }

  const sessions = {
    list() {
      const own = [...records.values()].map(sessionView)
      const extra = []
      const listed = options.schedulerSessions?.list?.() ?? []
      for (const session of listed) {
        const id = String(session?.id ?? '')
        if (id === '' || records.has(id) || ownedDshSessions.has(id)) continue
        extra.push(session)
      }
      return [...own, ...extra]
    },
    get(id) {
      const record = records.get(String(id))
      if (record !== undefined) return sessionView(record)
      if (ownedDshSessions.has(String(id))) return undefined
      return options.schedulerSessions?.get?.(id)
    },
  }

  const sessionQuery = {
    async listSessions() {
      const own = [...records.values()].map(record => ({ header: record.header, formatStatus: 'current' }))
      const remote = await options.schedulerQuery?.listSessions?.() ?? []
      const seen = new Set(own.map(item => String(item.header?.id ?? '')))
      for (const record of remote) {
        const id = String(record?.header?.id ?? '')
        if (id === '' || seen.has(id) || ownedDshSessions.has(id)) continue
        own.push(record)
      }
      return own
    },
    async readSession(id) {
      const record = records.get(String(id))
      if (record !== undefined) return { header: record.header, events: record.events }
      if (typeof options.schedulerQuery?.readSession === 'function') return options.schedulerQuery.readSession(id)
      throw new Error(`session "${id}" is not readable`)
    },
  }

  const sessionController = {
    async create(request = {}) {
      if (scheduler.available !== true) {
        throw Object.assign(new Error(scheduler.availability?.().message ?? 'DSH binary is not available'), { code: 'DSH_MISSING' })
      }
      const record = createRecord({
        cwd: textOf(request.cwd, 4000) || process.cwd(),
        parentSession: textOf(request.parentSession, 200) || undefined,
        title: textOf(request.title, 200) || undefined,
      })
      return { sessionId: record.id }
    },
    async prompt(request = {}) {
      const record = requireRecord(request.sessionId)
      const text = promptText(request)
      if (text === '') throw Object.assign(new Error('prompt requires text'), { code: 'INVALID_ARGUMENT' })
      // Return once the turn is accepted. The headless process keeps running
      // so launch, recruit, and the panel are not blocked on the model.
      if (record.running === true) {
        record.queue.push(text)
        return { accepted: true, sessionId: record.id, queued: true }
      }
      void promptSession(record, text).catch(error => {
        record.running = false
        pushEvent(record, 'turn/end', { reason: { kind: 'error', error: { message: String(error?.message ?? error) } } })
      })
      const started = Date.now()
      while (record.running !== true && Date.now() - started < 20_000) {
        await new Promise(resolveWait => setTimeout(resolveWait, 20))
        if (record.events.some(event => event.type === 'turn/end' && event.data?.reason?.kind === 'error')) break
      }
      return { accepted: true, sessionId: record.id }
    },
    async cancel(request = {}) {
      const record = records.get(String(request.sessionId))
      if (record === undefined) return { accepted: false }
      record.queue.length = 0
      if (typeof record.jobId === 'string') scheduler.kill(record.jobId, 'cancelled')
      return { accepted: true }
    },
    async selectModel(request = {}) {
      const record = requireRecord(request.sessionId)
      const agent = agentOf(record)
      const selected = agent.model.select(request)
      return { selected }
    },
    close(request = {}) {
      const record = records.get(String(request.sessionId ?? request))
      if (record === undefined) return { closed: false }
      record.queue.length = 0
      if (typeof record.jobId === 'string') {
        try { scheduler.kill(record.jobId, 'closed') } catch { /* already settled */ }
      }
      record.running = false
      record.live = false
      agents.delete(record.id)
      return { closed: true, sessionId: record.id }
    },
  }

  const agentsService = {
    list() {
      return [...records.values()].filter(record => record.live === true).map(agentOf)
    },
    get(id) {
      const record = records.get(String(id))
      if (record === undefined || record.live !== true) return undefined
      return agentOf(record)
    },
  }

  const subagents = {
    async startActivation(spec = {}) {
      const parent = spec.parent
      const parentId = textOf(parent?.session?.id ?? parent?.id, 200)
      const parentRecord = parentId === '' ? undefined : records.get(parentId)
      const cwd = parentRecord?.header?.cwd ?? process.cwd()
      const blocks = Array.isArray(spec.prompt) ? spec.prompt : []
      const text = blocks
        .filter(block => block?.type === 'text' && typeof block.text === 'string')
        .map(block => block.text)
        .join('\n')
        .trim()
      if (text === '') throw new Error('subagent activation requires a prompt')
      const child = createRecord({
        cwd,
        parentSession: parentId || undefined,
        title: textOf(spec.label ?? spec.name, 200) || undefined,
      })
      if (spec.agentOptions?.provider && spec.agentOptions?.model) {
        child.model = {
          provider: String(spec.agentOptions.provider),
          model: String(spec.agentOptions.model),
          ...spec.agentOptions.reasoningEffort ? { reasoningEffort: String(spec.agentOptions.reasoningEffort) } : {},
        }
      }
      const result = promptSession(child, text).then(started => ({
        stopReason: 'completed',
        output: [{ type: 'text', text: child.events.filter(event => event.type === 'assistant/message').at(-1)?.data?.text ?? '' }],
        sessionId: child.id,
        jobId: started.jobId,
      }))
      // Wait until the child turn has started so recruit observes a live session.
      const startedAt = Date.now()
      while (child.running !== true && child.events.length === 0 && Date.now() - startedAt < 20_000) {
        await new Promise(resolveWait => setTimeout(resolveWait, 20))
      }
      return {
        childId: child.id,
        name: spec.name ?? child.id,
        messageId: `msg-${randomUUID()}`,
        result,
        dispose: async () => { sessionController.close({ sessionId: child.id }) },
      }
    },
    async listDescendants(sessionId) {
      const root = String(sessionId)
      return [...records.values()]
        .filter(record => record.header.parentSession === root)
        .map(record => ({
          sessionId: record.id,
          id: record.id,
          name: record.title,
          label: record.title,
          parentSession: root,
        }))
    },
  }

  return {
    sessions,
    sessionQuery,
    sessionController,
    agents: agentsService,
    subagents,
    dispose() {
      disposed = true
      for (const record of records.values()) {
        if (typeof record.jobId === 'string') {
          try { scheduler.kill(record.jobId, 'disposed') } catch { /* teardown only */ }
        }
      }
    },
  }
}
