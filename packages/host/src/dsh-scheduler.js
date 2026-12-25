/**
 * Out-of-process DSH scheduler for hosts that do not mount the Harness
 * session controller. Each run is `dsh --profile headless --json` in the
 * requested workspace. Headless opens no ports. The bundled headless profile
 * loads `@local/ontos`, and the launch environment points `pm` at the
 * standalone panel hub.
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { DSH_MISSING_MESSAGE, dshAvailability } from './dsh-cli.js'
import { dshModelConfig } from './dsh-model.js'

const START_TIMEOUT_MS = 20_000
const MAX_EVENTS = 400
const MAX_OUTPUT = 256 * 1024

function nowIso() {
  return new Date().toISOString()
}

/** One-turn overlay so a session model selection reaches the next headless run. */
function writeModelPatch(model) {
  const provider = textOf(model?.provider, 200)
  const name = textOf(model?.model, 200)
  if (provider.length === 0 || name.length === 0) return undefined
  const dir = mkdtempSync(join(tmpdir(), 'ontos-model-'))
  const file = join(dir, 'model.yml')
  writeFileSync(file, [
    '- id: agent-default-model',
    '  config:',
    `    provider: ${JSON.stringify(provider)}`,
    `    model: ${JSON.stringify(name)}`,
    '',
  ].join('\n'))
  return { dir, file }
}

function dropModelPatch(job) {
  if (typeof job?.modelPatchDir !== 'string' || job.modelPatchDir.length === 0) return
  try { rmSync(job.modelPatchDir, { recursive: true, force: true }) } catch { /* best effort */ }
  job.modelPatchDir = undefined
}

function textOf(value, max = 20_000) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function appendOutput(job, chunk) {
  const text = String(chunk ?? '')
  if (text.length === 0) return
  job.output += text
  if (job.output.length > MAX_OUTPUT) job.output = job.output.slice(job.output.length - MAX_OUTPUT)
}

function parseJsonLine(line) {
  const trimmed = line.trim()
  if (trimmed.length === 0) return undefined
  try {
    const value = JSON.parse(trimmed)
    return value !== null && typeof value === 'object' ? value : undefined
  } catch {
    return undefined
  }
}

function sessionRecord(job) {
  return {
    id: job.sessionId,
    header: {
      id: job.sessionId,
      cwd: job.cwd,
      createdAt: job.startedAt,
      origin: 'ontos-scheduler',
    },
    live: job.status === 'running' || job.status === 'stopping',
    seq: job.events.length,
    events: job.events,
    title: job.label,
  }
}

function liveSession(record) {
  return {
    id: record.id,
    seq: record.seq,
    header: record.header,
    live: record.live === true,
    surface: { nodes: record.events.map((_, index) => index) },
    snapshotEvents(from = 0, to = record.seq) {
      const start = Math.max(0, Number(from) || 0)
      const end = Math.max(start, Number(to) || record.seq)
      return record.events.slice(start, end)
    },
  }
}

function jobView(job) {
  return {
    id: job.id,
    label: job.label,
    status: job.status,
    progress: job.status === 'running' ? (job.lastStatus ?? 'running') : undefined,
    detail: job.detail,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    output: { total: Buffer.byteLength(job.output, 'utf8') },
    owner: job.sessionId === undefined ? undefined : { session: { id: job.sessionId } },
  }
}

/**
 * @param {{ env?: NodeJS.ProcessEnv, startTimeoutMs?: number, spawn?: typeof spawn }} [options]
 */
export function createDshScheduler(options = {}) {
  const env = options.env ?? process.env
  const spawnProcess = options.spawn ?? spawn
  const startTimeoutMs = Math.max(50, Number(options.startTimeoutMs) || START_TIMEOUT_MS)
  const jobs = new Map()
  const sessions = new Map()
  const listeners = new Set()

  function availability() {
    const binary = dshAvailability(env)
    if (binary.available !== true) return binary
    const model = dshModelConfig(env)
    if (model.configured !== true) {
      return { available: false, binary: binary.binary, message: model.message, model }
    }
    return { ...binary, model }
  }

  function requireBinary() {
    const binary = dshAvailability(env)
    if (binary.available !== true) {
      const error = new Error(binary.message ?? DSH_MISSING_MESSAGE)
      error.code = 'DSH_MISSING'
      throw error
    }
    const model = dshModelConfig(env)
    if (model.configured !== true) {
      const error = new Error(model.message ?? 'DSH model config is missing')
      error.code = 'DSH_MODEL_MISSING'
      throw error
    }
    return binary.binary
  }

  function emitSettled(job) {
    for (const listener of listeners) {
      try { listener(snapshot(job)) } catch { /* observers must not break the run */ }
    }
  }

  function snapshot(job) {
    return {
      jobId: job.id,
      sessionId: job.sessionId ?? null,
      status: job.status,
      cwd: job.cwd,
      prompt: job.prompt,
      result: job.result ?? null,
      reason: job.reason ?? null,
      detail: job.detail ?? null,
      exitCode: job.exitCode ?? null,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt ?? null,
      taskId: job.taskId ?? null,
    }
  }

  function rememberSession(job) {
    if (typeof job.sessionId !== 'string' || job.sessionId.length === 0) return
    sessions.set(job.sessionId, sessionRecord(job))
  }

  function applyEvent(job, event) {
    job.events.push({
      seq: job.events.length,
      type: String(event.type ?? 'event'),
      time: Date.now(),
      data: event,
    })
    if (job.events.length > MAX_EVENTS) job.events.splice(0, job.events.length - MAX_EVENTS)
    if (event.type === 'session' && typeof event.sessionId === 'string' && event.sessionId.length > 0) {
      job.sessionId = event.sessionId
      if (typeof event.cwd === 'string' && event.cwd.length > 0) job.cwd = event.cwd
      job.ready = true
      job.readyWaiters.splice(0).forEach(resolveReady => resolveReady())
    } else if (event.type === 'status' && typeof event.status === 'string') {
      job.lastStatus = event.status
    } else if (event.type === 'text' && typeof event.text === 'string') {
      job.lastText = event.text
    } else if (event.type === 'final') {
      if (typeof event.sessionId === 'string' && event.sessionId.length > 0) job.sessionId = event.sessionId
      job.result = typeof event.text === 'string' ? event.text : (job.lastText ?? '')
      job.reason = event.reason ?? null
      job.ready = true
      job.readyWaiters.splice(0).forEach(resolveReady => resolveReady())
    } else if (event.type === 'error') {
      job.detail = typeof event.message === 'string' ? event.message : 'DSH headless run failed'
      job.ready = true
      job.readyWaiters.splice(0).forEach(resolveReady => resolveReady())
    }
    rememberSession(job)
  }

  function finishJob(job, { status, exitCode, detail }) {
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'killed') return
    job.status = status
    job.exitCode = exitCode
    job.finishedAt = nowIso()
    if (detail !== undefined) job.detail = detail
    if (job.result === undefined && typeof job.lastText === 'string') job.result = job.lastText
    if (job.status !== 'completed' && (job.detail === undefined || job.detail === null)) {
      job.detail = job.stderr.trim() || `DSH headless exited with code ${exitCode}`
    }
    rememberSession(job)
    dropModelPatch(job)
    job.ready = true
    job.readyWaiters.splice(0).forEach(resolveReady => resolveReady())
    job.doneWaiters.splice(0).forEach(resolveDone => resolveDone(snapshot(job)))
    emitSettled(job)
  }

  async function waitUntilReady(job) {
    if (job.ready === true) return snapshot(job)
    await new Promise((resolveReady, reject) => {
      const timer = setTimeout(() => {
        reject(Object.assign(new Error(`DSH headless did not report a session within ${startTimeoutMs}ms`), { code: 'PRECONDITION_FAILED' }))
      }, startTimeoutMs)
      job.readyWaiters.push(() => {
        clearTimeout(timer)
        resolveReady()
      })
    })
    if (typeof job.sessionId !== 'string' || job.sessionId.length === 0) {
      const message = job.detail || job.stderr.trim() || DSH_MISSING_MESSAGE
      throw Object.assign(new Error(message), { code: job.status === 'failed' ? 'PRECONDITION_FAILED' : 'PRECONDITION_FAILED' })
    }
    return snapshot(job)
  }

  function waitUntilDone(job) {
    if (job.status !== 'running' && job.status !== 'stopping') return Promise.resolve(snapshot(job))
    return new Promise(resolveDone => { job.doneWaiters.push(resolveDone) })
  }

  /**
   * Launch one headless DSH task.
   * @param {{ prompt: string, cwd?: string, sessionId?: string, taskId?: string, label?: string, wait?: boolean, model?: { provider?: string, model?: string } }} request
   */
  async function start(request = {}) {
    const prompt = textOf(request.prompt)
    if (prompt.length === 0) throw Object.assign(new Error('schedule requires a non-empty prompt'), { code: 'INVALID_ARGUMENT' })
    const cwd = resolve(textOf(request.cwd, 4000) || process.cwd())
    const binary = requireBinary()
    const job = {
      id: `job-${randomUUID()}`,
      label: textOf(request.label, 200) || prompt.slice(0, 80),
      prompt,
      cwd,
      taskId: textOf(request.taskId, 200) || null,
      sessionId: textOf(request.sessionId, 200) || undefined,
      status: 'running',
      startedAt: nowIso(),
      output: '',
      stderr: '',
      events: [],
      stdoutBuf: '',
      ready: false,
      readyWaiters: [],
      doneWaiters: [],
    }
    jobs.set(job.id, job)

    const args = ['--profile', 'headless', '--json', '--permission-mode', 'workspace-write', '--approval-policy', 'never']
    // Headless otherwise reapplies the profile default on every turn, including resume.
    const patch = writeModelPatch(request.model)
    if (patch !== undefined) {
      args.push('--patch', patch.file)
      job.modelPatchDir = patch.dir
    }
    if (job.sessionId !== undefined) args.push('--session-id', job.sessionId)
    args.push('-')

    let child
    try {
      child = spawnProcess(binary, args, {
        cwd,
        env: {
          ...env,
          ...typeof env.ONTOS_AGENT_RPC === 'string' && env.ONTOS_AGENT_RPC !== ''
            ? { ONTOS_AGENT_RPC: env.ONTOS_AGENT_RPC, ONTOS_AGENT_TOKEN: env.ONTOS_AGENT_TOKEN ?? '' }
            : {},
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      dropModelPatch(job)
      jobs.delete(job.id)
      throw Object.assign(new Error(`failed to start DSH: ${String(error?.message ?? error)}`), { code: 'PRECONDITION_FAILED' })
    }
    job.child = child
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      appendOutput(job, chunk)
      job.stdoutBuf += chunk
      const lines = job.stdoutBuf.split('\n')
      job.stdoutBuf = lines.pop() ?? ''
      for (const line of lines) {
        const event = parseJsonLine(line)
        if (event !== undefined) applyEvent(job, event)
      }
    })
    child.stderr.on('data', chunk => {
      job.stderr += String(chunk ?? '')
      if (job.stderr.length > MAX_OUTPUT) job.stderr = job.stderr.slice(job.stderr.length - MAX_OUTPUT)
    })
    child.on('error', error => {
      finishJob(job, { status: 'failed', exitCode: 1, detail: String(error?.message ?? error) })
    })
    child.on('close', (code, signal) => {
      if (job.stdoutBuf.trim().length > 0) {
        const event = parseJsonLine(job.stdoutBuf)
        if (event !== undefined) applyEvent(job, event)
        job.stdoutBuf = ''
      }
      if (job.status === 'stopping' || signal === 'SIGTERM' || signal === 'SIGKILL') {
        finishJob(job, { status: 'killed', exitCode: code ?? 1, detail: job.detail || 'killed' })
        return
      }
      const ok = code === 0 && job.result !== undefined
      finishJob(job, {
        status: ok ? 'completed' : 'failed',
        exitCode: code ?? 1,
        detail: ok ? null : (job.detail || job.stderr.trim() || `DSH headless exited with code ${code}`),
      })
    })
    child.stdin.on('error', error => {
      if (error?.code !== 'EPIPE') {
        finishJob(job, { status: 'failed', exitCode: 1, detail: String(error?.message ?? error) })
      }
    })
    child.stdin.end(prompt)

    const started = await waitUntilReady(job)
    if (request.wait === true) return waitUntilDone(job)
    return started
  }

  function getJob(id) {
    return jobs.get(String(id))
  }

  function collect(query = {}) {
    const jobId = textOf(query.jobId, 200)
    const sessionId = textOf(query.sessionId, 200)
    let job
    if (jobId.length > 0) job = jobs.get(jobId)
    else if (sessionId.length > 0) job = [...jobs.values()].find(item => item.sessionId === sessionId)
    if (job === undefined) return undefined
    return {
      ...snapshot(job),
      events: job.events.map(event => ({ seq: event.seq, type: event.type, data: event.data })),
      output: job.output,
      stderr: job.stderr,
    }
  }

  async function collectWait(query = {}) {
    const current = collect(query)
    if (current === undefined) return undefined
    const job = getJob(current.jobId)
    if (job === undefined) return current
    if (query.wait === true) await waitUntilDone(job)
    return collect({ jobId: job.id })
  }

  function kill(id, reason) {
    const job = typeof id === 'string' && jobs.has(id)
      ? jobs.get(id)
      : [...jobs.values()].find(item => item.sessionId === id)
    if (job === undefined) throw Object.assign(new Error(`job "${id}" is not mounted`), { code: 'NOT_FOUND' })
    if (job.status !== 'running' && job.status !== 'stopping') return 'already_stopped'
    job.status = 'stopping'
    job.detail = textOf(reason, 500) || 'killed'
    try { job.child?.kill('SIGTERM') } catch { /* process already gone */ }
    return 'killed'
  }

  const sessionsService = {
    list() {
      // Keep completed headless sessions visible: the Host sessions provider
      // treats `sessions.list()` rows as observable, and the persisted-query
      // cache can otherwise hide a run that finished inside the TTL window.
      return [...sessions.values()].map(liveSession)
    },
    get(id) {
      const record = sessions.get(String(id))
      return record === undefined ? undefined : liveSession(record)
    },
  }

  const sessionQuery = {
    async listSessions() {
      return [...sessions.values()].map(record => ({
        header: record.header,
        formatStatus: 'current',
      }))
    },
    async readSession(id) {
      const record = sessions.get(String(id))
      if (record === undefined) throw new Error(`session "${id}" is not readable`)
      return { header: record.header, events: record.events }
    },
  }

  const sessionController = {
    async create(request = {}) {
      requireBinary()
      const sessionId = textOf(request.sessionId, 200) || `session-${randomUUID()}`
      const cwd = resolve(textOf(request.cwd, 4000) || process.cwd())
      sessions.set(sessionId, {
        id: sessionId,
        header: { id: sessionId, cwd, createdAt: nowIso(), origin: 'ontos-scheduler' },
        live: true,
        seq: 0,
        events: [],
        title: sessionId,
        pending: true,
      })
      return { sessionId }
    },
    async prompt(request = {}) {
      const sessionId = textOf(request.sessionId, 200)
      const text = Array.isArray(request.content)
        ? request.content.filter(part => part?.type === 'text').map(part => part.text).join('\n')
        : textOf(request.text)
      const pending = sessions.get(sessionId)
      // Headless is one process per turn. A finished or placeholder session
      // cannot be resumed with --session-id, so the next prompt starts fresh.
      const resume = pending !== undefined && pending.pending !== true && pending.live === true
      const started = await start({
        prompt: text,
        cwd: pending?.header?.cwd,
        sessionId: resume ? sessionId : undefined,
      })
      if (pending !== undefined && started.sessionId !== sessionId) sessions.delete(sessionId)
      return { accepted: true, sessionId: started.sessionId, jobId: started.jobId }
    },
    async cancel(request = {}) {
      const sessionId = textOf(request.sessionId, 200)
      kill(sessionId, 'cancelled')
      return { accepted: true }
    },
  }

  const jobsService = {
    list() {
      return [...jobs.values()].map(jobView)
    },
    get(id) {
      const job = jobs.get(String(id))
      return job === undefined ? undefined : jobView(job)
    },
    readAt(id, from = 0) {
      const job = jobs.get(String(id))
      if (job === undefined) throw new Error(`job "${id}" is not mounted`)
      const buffer = Buffer.from(job.output, 'utf8')
      const startAt = Math.max(0, Math.min(buffer.length, Number(from) || 0))
      const slice = buffer.subarray(startAt)
      return {
        chunks: slice.length === 0 ? [] : [{ channel: 'stdout', text: slice.toString('utf8'), offset: startAt }],
        next: buffer.length,
        lossy: false,
      }
    },
    kill(id, _caller, reason) {
      return kill(String(id), reason)
    },
  }

  return {
    get available() { return availability().available },
    availability,
    start,
    collect,
    collectWait,
    kill,
    snapshot: id => {
      const job = getJob(id)
      return job === undefined ? undefined : snapshot(job)
    },
    onSettled(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose() {
      for (const job of jobs.values()) {
        if (job.status === 'running' || job.status === 'stopping') {
          try { job.child?.kill('SIGTERM') } catch { /* teardown only */ }
        }
      }
      listeners.clear()
    },
    services: {
      dshScheduler: undefined, // filled below
      sessionController,
      sessions: sessionsService,
      sessionQuery,
      jobs: jobsService,
    },
  }
}

/** Attach the scheduler onto its own service table after construction. */
export function mountDshScheduler(options = {}) {
  const scheduler = createDshScheduler(options)
  scheduler.services.dshScheduler = scheduler
  return scheduler
}
