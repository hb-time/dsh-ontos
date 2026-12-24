/**
 * Bridge from a PM `invoke` action to DSH's registered tools.
 *
 * The preferred path is `ctx.tools.execute` (the full policy pipeline). Under
 * the PTC executor a model-direct call naming a non-`run_code` tool is refused
 * before dispatch; in that case we invoke the visible definition with the
 * caller's own execution context, which is what a nested PTC call does.
 */

import { contentText, fail, mapToolError, ok } from '@ontos/core/core.js'

let callCounter = 0

/** Whether the batch outcome is the PTC transport's "only run_code" refusal. */
function isPtcDirectRefusal(batchResult) {
  const r = batchResult?.results?.[0]?.result
  if (r?.isError !== true) return false
  const text = contentText(r.content)
  const code = r.error?.info?.code ?? r.error?.code
  return code === 'UNKNOWN_TOOL' && /only .*run_code.* callable directly/i.test(text)
}

function fromDshResult(r) {
  if (r?.isError === true) {
    return fail(mapToolError(r.error), r.error?.message ?? (contentText(r.content) || 'tool call failed'), {
      details: r.error?.info === undefined ? undefined : { info: r.error.info },
    })
  }
  return ok(r?.value, { content: contentText(r.content), meta: r?.meta })
}

/**
 * Invoke a DSH tool by name.
 * @param ctx Cordis context (needs `ctx.tools`)
 * @param name registered tool name
 * @param args plain object arguments
 * @param exec the current PM tool execution context (agent, signal, toolSet)
 */
export async function invokeDshTool(ctx, name, args = {}, exec = {}) {
  if (typeof name !== 'string' || name.length === 0) return fail('INVALID_ARGUMENT', 'tool name is required')
  if (ctx?.tools === undefined || typeof ctx.tools.execute !== 'function') {
    return fail('NOT_SUPPORTED', 'DeepSeek Harness tool service is not available')
  }

  const agent = exec.agent
  const signal = exec.signal ?? new AbortController().signal
  callCounter += 1
  const callId = `pm-${Date.now()}-${callCounter}`

  try {
    const batch = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args ?? {}) }],
      signal,
      ...agent === undefined ? {} : { agent },
      ...exec.toolSet === undefined ? {} : { toolSet: exec.toolSet },
    })
    if (isPtcDirectRefusal(batch)) return invokeDefinition(ctx, name, args, exec)
    const first = batch.results?.[0]
    if (first === undefined) return fail('INTERNAL', `tool "${name}" returned no result`)
    const outcome = fromDshResult(first.result)
    return {
      ...outcome,
      ...outcome.content === undefined ? {} : { message: outcome.content },
      ...batch.additionalContexts?.length ? { warnings: [`${batch.additionalContexts.length} deferred context message(s)`] } : {},
    }
  } catch (error) {
    const code = mapToolError(error)
    if (code === 'NOT_SUPPORTED' && /only .*run_code/i.test(String(error?.message ?? ''))) {
      return invokeDefinition(ctx, name, args, exec)
    }
    return fail(code, String(error?.message ?? error))
  }
}

async function invokeDefinition(ctx, name, args, exec) {
  const definition = ctx.tools.executable(name, exec.agent, exec.toolSet)
  if (definition === undefined) {
    return fail('NOT_SUPPORTED', `tool "${name}" is not executable in this scope`)
  }
  try {
    const value = await definition.execute(args ?? {}, exec)
    return ok(value, { message: typeof value === 'string' ? value : undefined })
  } catch (error) {
    return fail(mapToolError(error), String(error?.message ?? error))
  }
}
