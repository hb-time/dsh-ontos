/**
 * Loopback PM entry for scheduled DSH sessions.
 *
 * The standalone panel owns the board. A headless orchestrator must call that
 * same hub, and those calls stay on the AI role: this route never grants
 * humanVerified, even when the TCP peer is loopback.
 */

import { createPmTool } from './tool.js'

const MAX_BODY = 1024 * 1024

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function bearer(req) {
  const header = String(req.headers?.authorization ?? '')
  const match = header.match(/^Bearer\s+(\S+)$/i)
  return match === null ? '' : match[1]
}

/**
 * @param {ReturnType<import('./standalone-server.js').createStandaloneWebServer>} webServer
 * @param {object} hub
 * @param {string} token
 */
export function mountAgentRpc(webServer, hub, token) {
  const tool = createPmTool(undefined, hub)
  webServer.register({
    kind: 'exact',
    path: '/pm-agent',
    handler: async (req, res) => {
      const send = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(body))
      }
      if (req.method !== 'POST') {
        send(405, { ok: false, code: 'INVALID_ARGUMENT', message: 'POST required' })
        return
      }
      if (typeof token !== 'string' || token.length === 0 || bearer(req) !== token) {
        send(401, { ok: false, code: 'PERMISSION_DENIED', message: 'agent token required' })
        return
      }
      let text = ''
      try { text = await readBody(req) } catch {
        send(413, { ok: false, code: 'INVALID_ARGUMENT', message: 'body too large' })
        return
      }
      let args = {}
      try { args = text.length === 0 ? {} : JSON.parse(text) } catch {
        send(400, { ok: false, code: 'INVALID_ARGUMENT', message: 'body must be JSON' })
        return
      }
      if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        send(400, { ok: false, code: 'INVALID_ARGUMENT', message: 'body must be a pm argument object' })
        return
      }
      const envelope = await tool.execute({ ...args, actor: 'ai' }, {
        agent: { id: 'ontos-scheduler' },
        callId: `agent-${Date.now()}`,
      })
      send(200, envelope)
    },
  })
}

/** PM tool that forwards to the standalone hub named by the launch environment. */
export function createRemotePmTool(env = process.env) {
  const local = createPmTool(undefined, {
    recordCall() {},
  })
  return {
    ...local,
    async execute(args) {
      const base = String(env.ONTOS_AGENT_RPC ?? '').replace(/\/$/, '')
      const token = String(env.ONTOS_AGENT_TOKEN ?? '')
      if (base.length === 0 || token.length === 0) {
        return { ok: false, code: 'UNAVAILABLE', message: 'standalone Ontos agent RPC is not configured' }
      }
      try {
        const response = await fetch(`${base}/pm-agent`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ ...args, actor: 'ai' }),
        })
        const body = await response.json().catch(() => undefined)
        if (body !== null && typeof body === 'object') return body
        return { ok: false, code: 'UNAVAILABLE', message: `standalone Ontos agent RPC failed (${response.status})` }
      } catch (error) {
        return { ok: false, code: 'UNAVAILABLE', message: String(error?.message ?? error) }
      }
    },
  }
}

export function agentRpcConfigured(env = process.env) {
  return typeof env.ONTOS_AGENT_RPC === 'string' && env.ONTOS_AGENT_RPC.trim() !== ''
    && typeof env.ONTOS_AGENT_TOKEN === 'string' && env.ONTOS_AGENT_TOKEN.trim() !== ''
}
