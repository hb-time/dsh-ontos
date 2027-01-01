/** Matter provider for DSH skills. */

import { fail, makeUri, meta, ok } from '@ontos/core/core.js'

const MAX_BODY = 12000

function toMatter(s) {
  return {
    uri: makeUri('skill', s.name),
    kind: 'dsh/skill',
    id: s.name,
    label: s.name,
    tags: ['dsh', 'skill', s.source],
    traits: ['Describable', 'Runnable'],
    spec: {},
    status: {
      description: s.description,
      whenToUse: s.whenToUse,
      source: s.source,
      provider: s.provider,
      modelInvocable: s.invocation?.modelInvocable,
      userInvocable: s.invocation?.userInvocable,
      path: s.path,
    },
    meta: meta(s.provider ?? 'dsh-skill', { version: 1, source: s.provider ?? 'dsh-skill' }),
    relations: [{ role: 'belongs_to', uri: 'pm://dsh/hub/self' }],
  }
}

export function skillsProvider(ctx) {
  return {
    kind: 'skill',
    title: 'DSH skill',
    description: 'A reusable instruction set in the DSH skill catalog. Load reads its full body.',
    traits: ['Describable', 'Runnable'],
    actionSpecs: {
      load: { risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result' },
    },
    intents: [{
      id: 'skill.load',
      patterns: ['load skill {name}', '加载技能 {name}', '读取技能 {name}'],
      params: { name: { type: 'string' } },
      plan: [{ verb: 'invoke', uri: 'pm://dsh/skill/$name', action: 'load' }],
      explain: 'Load skill $name into this turn',
    }],
    async list(hub, opts = {}) {
      if (ctx?.skills === undefined || typeof ctx.skills.list !== 'function') return []
      const skills = await ctx.skills.list({
        ...opts.agent === undefined ? {} : { scope: opts.agent },
        ...opts.signal === undefined ? {} : { signal: opts.signal },
      })
      return skills.map(toMatter)
    },
    async get(hub, id, opts = {}) {
      if (ctx?.skills === undefined || typeof ctx.skills.get !== 'function') return undefined
      const skill = await ctx.skills.get(id, {
        ...opts.agent === undefined ? {} : { scope: opts.agent },
        ...opts.signal === undefined ? {} : { signal: opts.signal },
      })
      return skill === undefined ? undefined : toMatter(skill)
    },
    async describe(hub, id, m) {
      return {
        version: '1.0.0',
        reconcile: 'direct',
        fields: {},
    actions: {
          load: { risk: 'R0', idempotent: true, allowedIn: ['ready'], returns: 'result', compensate: 'none' },
        },
        lifecycle: { states: ['ready'] },
        examples: [{ verb: 'invoke', uri: m.uri, action: 'load', args: {} }],
      }
    },
    kindDescribe() {
        return {
        reconcile: 'direct',
        actions: { load: { risk: 'R0', idempotent: true, returns: 'result', compensate: 'none' } },
        }
    },
        actions: {
      async load(hub, m, args, exec) {
        if (ctx?.skills === undefined || typeof ctx.skills.get !== 'function') {
          return fail('NOT_SUPPORTED', 'skill catalog is unavailable: this action needs DeepSeek Harness or the standalone bundled skill service')
        }
        const skill = await ctx.skills.get(m.id, {
          ...exec.agent === undefined ? {} : { scope: exec.agent },
          ...exec.signal === undefined ? {} : { signal: exec.signal },
        })
        if (skill === undefined) return fail('NOT_FOUND', `skill "${m.id}" is no longer available`)
        const body = skill.content
        const truncated = body.length > MAX_BODY
        return ok({
          name: skill.name,
          content: truncated ? `${body.slice(0, MAX_BODY)}\n… [truncated, ${body.length - MAX_BODY} more characters]` : body,
          resourceBase: skill.resourceBase,
          ...truncated ? { hint: 'Read the skill file directly for the complete body.' } : {},
        }, { uri: m.uri, warnings: truncated ? ['body truncated'] : undefined })
      },
    },
  }
}
