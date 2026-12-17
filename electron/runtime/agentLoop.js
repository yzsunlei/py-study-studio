/**
 * 单层工具循环：`invoke/stream → tool_calls → 逐个执行 → 回填 ToolMessage → 下一轮`。
 * 有界（步数、token、超时）、可取消，并把全过程推入单通道事件流。
 */

import { AIMessage, ToolMessage } from '@langchain/core/messages'
import { createThinkingParser } from './thinkingParser.js'

export const DEFAULT_BUDGET = {
  maxSteps: 12,
  maxTokens: null,
  timeoutMs: 3_600_000,
}

const MAX_TOOL_TEXT = 20_000

function safeJson(value) {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function parseArgs(text) {
  if (typeof text !== 'string' || text.trim() === '') return {}
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function clipToolText(text) {
  if (typeof text !== 'string') return ''
  return text.length > MAX_TOOL_TEXT ? `${text.slice(0, MAX_TOOL_TEXT)}…（已截断）` : text
}

/**
 * @param {{
 *   model: any,
 *   messages: any[],
 *   toolDefs?: any[],
 *   executeTool: (name: string, args: Record<string, any>, meta: { step: number }) => Promise<any>,
 *   events: ReturnType<typeof import('./eventStream.js').createEventStream>,
 *   budget?: { maxSteps?: number, maxTokens?: number|null, timeoutMs?: number },
 *   signal?: AbortSignal|null,
 *   redact?: (text: string) => string,
 *   onFinish?: (result: Record<string, any>) => Promise<void>|void,
 * }} options
 */
export async function runAgentLoop(options) {
  const {
    model,
    messages,
    toolDefs = [],
    executeTool,
    events,
    budget = {},
    signal = null,
    redact = (text) => text,
    onFinish = null,
  } = options

  const maxSteps = Number.isInteger(budget.maxSteps) ? budget.maxSteps : DEFAULT_BUDGET.maxSteps
  const maxTokens = Number.isFinite(budget.maxTokens) ? budget.maxTokens : DEFAULT_BUDGET.maxTokens
  const timeoutMs = Number.isFinite(budget.timeoutMs) ? budget.timeoutMs : DEFAULT_BUDGET.timeoutMs

  const controller = new AbortController()
  const abortFromCaller = () => controller.abort(signal?.reason ?? 'cancelled')
  if (signal?.aborted) abortFromCaller()
  else signal?.addEventListener?.('abort', abortFromCaller, { once: true })
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort('timeout'), timeoutMs) : null

  const aborted = () => controller.signal.aborted

  let stepIndex = 0
  let truncated = false
  let content = ''
  let thinking = ''
  let usage = { inputTokens: 0, outputTokens: 0 }
  let finished = false
  let notice = null
  let previousSignature = null
  let repeatStreak = 0

  const bound =
    toolDefs.length > 0 && typeof model?.bindTools === 'function'
      ? model.bindTools(toolDefs)
      : model

  function cleanup() {
    if (timer) clearTimeout(timer)
    signal?.removeEventListener?.('abort', abortFromCaller)
  }

  /**
   * 模型单轮：流式累积正文、思考与 tool_calls
   */
  async function runTurn() {
    const parser = createThinkingParser()
    const contentParts = []
    const thinkingParts = []
    const callAcc = new Map()
    let directCalls = null
    let turnUsage = null

    function emitContent(text) {
      if (!text) return
      contentParts.push(text)
      events.push('content', { text })
    }

    function emitThinking(text) {
      if (!text) return
      thinkingParts.push(text)
      events.push('thinking', { text })
    }

    function consumeText(text) {
      if (typeof text !== 'string' || text === '') return
      const parsed = parser.push(text)
      emitThinking(parsed.thinking)
      emitContent(parsed.content)
    }

    function consumeReasoning(text) {
      if (typeof text === 'string' && text !== '') emitThinking(text)
    }

    function consumeCallFragment(fragment) {
      if (!fragment || typeof fragment !== 'object') return
      const index = Number.isInteger(fragment.index) ? fragment.index : callAcc.size
      const current = callAcc.get(index) ?? { id: null, name: '', args: '' }
      if (typeof fragment.id === 'string' && fragment.id !== '') current.id = fragment.id
      if (typeof fragment.name === 'string' && fragment.name !== '') current.name = fragment.name
      if (typeof fragment.args === 'string' && fragment.args !== '') {
        current.args += fragment.args
        events.push('tool_input', { toolId: current.id ?? `call_${index}`, partial: fragment.args })
      }
      callAcc.set(index, current)
    }

    function consumeUsage(source) {
      const value = source?.usage_metadata
      if (!value) return
      const input = Number(value.input_tokens ?? value.inputTokens)
      const output = Number(value.output_tokens ?? value.outputTokens)
      if (Number.isFinite(input) || Number.isFinite(output)) {
        turnUsage = {
          inputTokens: Number.isFinite(input) ? input : 0,
          outputTokens: Number.isFinite(output) ? output : 0,
        }
      }
    }

    function consumeContent(content) {
      if (typeof content === 'string') {
        consumeText(content)
        return
      }
      if (!Array.isArray(content)) return
      for (const part of content) {
        if (typeof part === 'string') consumeText(part)
        else if (part?.type === 'text' && typeof part.text === 'string') consumeText(part.text)
        else if (part?.type === 'thinking' || part?.type === 'reasoning') {
          consumeReasoning(part.thinking ?? part.text ?? '')
        }
      }
    }

    if (typeof bound?.stream === 'function') {
      const stream = await bound.stream(messages, { signal: controller.signal })
      for await (const chunk of stream) {
        if (aborted()) break
        consumeContent(chunk?.content)
        consumeReasoning(chunk?.additional_kwargs?.reasoning_content)
        for (const fragment of chunk?.tool_call_chunks ?? []) consumeCallFragment(fragment)
        if (Array.isArray(chunk?.tool_calls) && chunk.tool_calls.length > 0) {
          directCalls = chunk.tool_calls.map((call, index) => ({
            id: call.id ?? `call_${index}`,
            name: call.name,
            args: call.args ?? {},
            type: 'tool_call',
          }))
        }
        consumeUsage(chunk)
      }
    } else {
      const message = await bound.invoke(messages, { signal: controller.signal })
      consumeContent(message?.content)
      consumeReasoning(message?.additional_kwargs?.reasoning_content)
      consumeUsage(message)
      if (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0) {
        directCalls = message.tool_calls.map((call, index) => ({
          id: call.id ?? `call_${index}`,
          name: call.name,
          args: call.args ?? {},
          type: 'tool_call',
        }))
      }
    }

    const flushed = parser.flush()
    emitThinking(flushed.thinking)
    emitContent(flushed.content)

    const toolCalls =
      directCalls ??
      [...callAcc.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([index, acc]) => ({
          id: acc.id ?? `call_${index}`,
          name: acc.name,
          args: parseArgs(acc.args),
          type: 'tool_call',
        }))
        .filter((call) => typeof call.name === 'string' && call.name !== '')

    return {
      content: contentParts.join(''),
      thinking: thinkingParts.join(''),
      toolCalls,
      usage: turnUsage,
    }
  }

  async function finalize(reason) {
    if (finished) return null
    finished = true
    cleanup()

    const result = {
      reason,
      steps: stepIndex + 1,
      truncated,
      notice,
      content,
      thinking,
      usage,
      error: reason === 'error' ? notice : null,
    }

    try {
      await onFinish?.(result)
    } catch (error) {
      // 落库失败不能吞掉结束事件，但要在事件流里留下痕迹
      events.push('error', {
        code: error?.code ?? 'INTERNAL_ERROR',
        message: error?.message ?? '运行收尾失败',
      })
    }

    events.done(reason)
    return result
  }

  try {
    for (stepIndex = 0; stepIndex < maxSteps; stepIndex += 1) {
      if (aborted()) return finalize('cancelled')

      const turn = await runTurn()
      content = turn.content
      thinking = turn.thinking
      if (aborted()) return finalize('cancelled')

      if (turn.usage) {
        usage = {
          inputTokens: usage.inputTokens + turn.usage.inputTokens,
          outputTokens: usage.outputTokens + turn.usage.outputTokens,
        }
        events.push('usage', usage)
      }

      messages.push(
        new AIMessage({
          content: turn.content,
          tool_calls: turn.toolCalls,
          ...(turn.thinking ? { additional_kwargs: { reasoning_content: turn.thinking } } : {}),
        }),
      )

      if (turn.toolCalls.length === 0) return finalize('ok')

      // 连续 3 轮完全相同的工具 + 参数视为无进展
      const signature = safeJson(turn.toolCalls.map((call) => [call.name, call.args]))
      if (signature === previousSignature) repeatStreak += 1
      else {
        repeatStreak = 0
        previousSignature = signature
      }
      if (repeatStreak >= 2) {
        truncated = true
        notice = '检测到连续 3 轮相同工具调用且无新增信息，已停止本次运行。'
        return finalize('budget')
      }

      /** @type {{ id: string, name: string, input: any, ok: boolean, result?: any }[]} */
      const stepCalls = []

      for (const call of turn.toolCalls) {
        if (aborted()) return finalize('cancelled')
        events.push('tool_start', { toolId: call.id, name: call.name, input: call.args })

        try {
          const result = await executeTool(call.name, call.args, { step: stepIndex })
          const text = clipToolText(
            redact(safeJson({ source: 'tool', tool: call.name, data: result })),
          )
          events.push('tool_end', { toolId: call.id, name: call.name, ok: true, result })
          messages.push(
            new ToolMessage({ content: text, tool_call_id: call.id, name: call.name }),
          )
          stepCalls.push({ id: call.id, name: call.name, input: call.args, ok: true })
        } catch (error) {
          const code = error?.code ?? 'TOOL_ERROR'
          const message = error?.message ?? '工具执行失败'
          const text = clipToolText(
            redact(safeJson({ source: 'tool', tool: call.name, error: { code, message } })),
          )
          events.push('tool_error', { toolId: call.id, name: call.name, code, message })
          messages.push(
            new ToolMessage({ content: text, tool_call_id: call.id, name: call.name }),
          )
          stepCalls.push({
            id: call.id,
            name: call.name,
            input: call.args,
            ok: false,
            error: { code, message },
          })
        }
      }

      if (aborted()) return finalize('cancelled')

      events.push('step', {
        index: stepIndex,
        thinking: turn.thinking,
        content: turn.content,
        toolCalls: stepCalls,
      })

      if (maxTokens && usage.inputTokens + usage.outputTokens >= maxTokens) {
        truncated = true
        notice = `已达到 token 预算上限（${maxTokens}），已停止本次运行。`
        return finalize('budget')
      }

      if (stepIndex + 1 >= maxSteps) {
        truncated = true
        notice = `因步数上限（${maxSteps}）提前结束，已保留当前结果。`
        return finalize('budget')
      }
    }

    truncated = true
    notice = `因步数上限（${maxSteps}）提前结束，已保留当前结果。`
    return finalize('budget')
  } catch (error) {
    if (aborted()) return finalize('cancelled')
    notice = error?.message ?? '运行失败'
    events.push('error', {
      code: error?.code ?? 'INTERNAL_ERROR',
      message: notice,
    })
    return finalize('error')
  }
}
