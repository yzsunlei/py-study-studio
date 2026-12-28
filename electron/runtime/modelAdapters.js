import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessage, AIMessageChunk } from '@langchain/core/messages'
import { ChatGenerationChunk } from '@langchain/core/outputs'
import { ChatOpenAI } from '@langchain/openai'
import { OpenAI } from 'openai'
import { ErrorCodes } from '../errors.js'

/**
 * 供应商差异只允许出现在本文件：对外暴露的都是「已经收敛过」的模型或纯函数。
 */

export const ASSISTANT_ROLE = 'assistant'

/** 思考增量改写用的标签，与 thinkingParser 的默认标签保持一致 */
const REASONING_TAG = 'thinking'

const FORMAT_HINT = '该端点不支持 Responses 格式，请改用 Chat 格式'

/**
 * Responses 端点返回体无法识别时抛出，便于上层分类为「格式不支持」
 */
export class ResponsesFormatError extends Error {
  constructor(message = FORMAT_HINT) {
    super(message)
    this.name = 'ResponsesFormatError'
    this.code = ErrorCodes.MODEL_FORMAT_UNSUPPORTED
  }
}

/**
 * 把消息内容统一压成纯文本（兼容字符串与多段数组）
 * @param {unknown} content
 * @returns {string}
 */
export function contentToText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object' && typeof part.text === 'string') return part.text
      return ''
    })
    .join('')
}

/**
 * 兼容端点流式增量常缺 role：按 assistant 处理，避免上游消息类型判定失败
 * @param {any} delta
 * @returns {any}
 */
export function ensureAssistantRole(delta) {
  if (!delta || typeof delta !== 'object') return delta
  if (typeof delta.role === 'string' && delta.role.length > 0) return delta
  return { ...delta, role: ASSISTANT_ROLE }
}

/**
 * 归一化 Chat Completions 流式 chunk：补 role，并把思考增量转成标签正文。
 *
 * - 兼容端点流式增量常缺 role：按 assistant 处理，避免上游消息类型判定失败
 * - 思考模型的 `reasoning_content` 会被 langchain 的消息转换丢弃，这里改写成
 *   `<thinking>…</thinking>` 塞进正文，交给 thinkingParser 分流，思考内容才不会丢
 * @param {any} chunk
 * @returns {any}
 */
export function normalizeCompletionChunk(chunk) {
  if (!chunk || !Array.isArray(chunk.choices)) return chunk
  let changed = false
  const choices = chunk.choices.map((choice) => {
    const delta = choice?.delta
    const next = ensureAssistantRole(delta)
    const reasoning = typeof next?.reasoning_content === 'string' ? next.reasoning_content : ''
    if (reasoning !== '') {
      const moved = { ...next }
      delete moved.reasoning_content
      const content = typeof next.content === 'string' ? next.content : ''
      moved.content = `<${REASONING_TAG}>${reasoning}</${REASONING_TAG}>${content}`
      changed = true
      return { ...choice, delta: moved }
    }
    if (next === delta) return choice
    changed = true
    return { ...choice, delta: next }
  })
  return changed ? { ...chunk, choices } : chunk
}

/**
 * 给任意异步可迭代对象套一层转换（用于包裹 openai SDK 的流）
 * @template T
 * @param {AsyncIterable<T>} source
 * @param {(item: T) => T} transform
 * @returns {AsyncGenerator<T>}
 */
export async function* mapAsyncIterable(source, transform) {
  for await (const item of source) {
    yield transform(item)
  }
}

/**
 * Chat Completions 适配器：在 ChatOpenAI 之上补两件事
 * 1. 流式 role 兜底，并把思考增量转成标签正文
 * 2. 把 assistant 消息的 reasoning_content 原样回传（思考模式下的工具循环要求）
 */
export class ChatOpenAICompat extends ChatOpenAI {
  static lc_name() {
    return 'ChatOpenAICompat'
  }

  /**
   * @param {any} fields
   */
  constructor(fields = {}) {
    super(fields)
    /** 本次请求的原始消息：langchain 转换会丢掉 reasoning_content，回传时要用 */
    this.outboundMessages = null
  }

  async _generate(messages, options, runManager) {
    this.outboundMessages = messages
    try {
      return await super._generate(messages, options, runManager)
    } finally {
      this.outboundMessages = null
    }
  }

  async *_streamResponseChunks(messages, options, runManager) {
    this.outboundMessages = messages
    try {
      yield* super._streamResponseChunks(messages, options, runManager)
    } finally {
      this.outboundMessages = null
    }
  }

  /**
   * 思考模式下（尤其带 tool_calls 时）服务端要求把 reasoning_content 回传，
   * 否则第二轮起直接 400：The `reasoning_content` in the thinking mode must be passed back to the API.
   * @param {any} request
   */
  attachReasoning(request) {
    const originals = this.outboundMessages
    const target = request?.messages
    if (!Array.isArray(originals) || !Array.isArray(target)) return
    // langchain 对 system/human/ai/tool 是逐条一对一转换，长度不一致时宁可不注入
    if (target.length !== originals.length) return

    for (let index = 0; index < target.length; index += 1) {
      const reasoning = originals[index]?.additional_kwargs?.reasoning_content
      const message = target[index]
      if (typeof reasoning !== 'string' || reasoning === '') continue
      if (!message || message.role !== ASSISTANT_ROLE) continue
      message.reasoning_content = reasoning
    }
  }

  /**
   * @param {any} request
   * @param {any} options
   */
  async completionWithRetry(request, options) {
    this.attachReasoning(request)
    const result = await super.completionWithRetry(request, options)
    if (request?.stream && result && typeof result[Symbol.asyncIterator] === 'function') {
      return mapAsyncIterable(result, normalizeCompletionChunk)
    }
    return result
  }
}

function safeParseJson(text) {
  if (typeof text !== 'string' || text.trim() === '') return {}
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * 用量字段归一：Responses 用 input/output_tokens，Completions 用 prompt/completion_tokens
 * @param {any} usage
 * @returns {{ input_tokens: number, output_tokens: number, total_tokens: number }|null}
 */
export function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null
  const input = usage.input_tokens ?? usage.prompt_tokens
  const output = usage.output_tokens ?? usage.completion_tokens
  if (!Number.isFinite(input) && !Number.isFinite(output)) return null
  const inputTokens = Number.isFinite(input) ? input : 0
  const outputTokens = Number.isFinite(output) ? output : 0
  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: Number.isFinite(usage.total_tokens)
      ? usage.total_tokens
      : inputTokens + outputTokens,
  }
}

function parseStandardOutput(payload) {
  let text = ''
  let reasoning = ''
  const toolCalls = []

  for (const item of payload.output) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 'message' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (part?.type === 'output_text' && typeof part.text === 'string') text += part.text
        if (part?.type === 'text' && typeof part.text === 'string') text += part.text
      }
    }
    if (item.type === 'reasoning') {
      const summary = Array.isArray(item.summary) ? item.summary : []
      for (const part of summary) {
        if (typeof part?.text === 'string') reasoning += part.text
      }
    }
    if (item.type === 'function_call') {
      toolCalls.push({
        id: item.call_id ?? item.id ?? `call_${toolCalls.length}`,
        name: item.name,
        args: safeParseJson(item.arguments),
      })
    }
  }

  return {
    text,
    reasoning,
    toolCalls,
    finishReason: payload.status === 'incomplete' ? payload.incomplete_details?.reason ?? 'incomplete' : 'stop',
    usage: normalizeUsage(payload.usage),
    derived: false,
  }
}

function deriveFromChatCompletion(payload) {
  const choice = Array.isArray(payload?.choices) ? payload.choices[0] : null
  if (!choice || typeof choice !== 'object') return null

  const message = choice.message && typeof choice.message === 'object' ? choice.message : null
  const text = message ? contentToText(message.content) : typeof choice.text === 'string' ? choice.text : ''
  const toolCalls = Array.isArray(message?.tool_calls)
    ? message.tool_calls.map((call, index) => ({
        id: call?.id ?? `call_${index}`,
        name: call?.function?.name,
        args: safeParseJson(call?.function?.arguments),
      }))
    : []

  if (!message && !text && toolCalls.length === 0) return null

  return {
    text,
    reasoning: typeof message?.reasoning_content === 'string' ? message.reasoning_content : '',
    toolCalls,
    finishReason: choice.finish_reason ?? 'stop',
    usage: normalizeUsage(payload.usage),
    derived: true,
  }
}

/**
 * Responses 返回体适配：标准 output[] → 结构；非标准返回尝试从 choices[0].message 反推。
 * @param {any} payload
 */
export function adaptResponsesResult(payload) {
  if (!payload || typeof payload !== 'object') throw new ResponsesFormatError()

  if (Array.isArray(payload.output)) {
    return parseStandardOutput(payload)
  }

  const derived = deriveFromChatCompletion(payload)
  if (derived) return derived

  if (typeof payload.output_text === 'string' && payload.output_text.length > 0) {
    return {
      text: payload.output_text,
      reasoning: '',
      toolCalls: [],
      finishReason: 'stop',
      usage: normalizeUsage(payload.usage),
      derived: true,
    }
  }

  throw new ResponsesFormatError()
}

/**
 * langchain 消息 → Responses input 项
 * @param {any[]} messages
 */
export function toResponsesInput(messages) {
  const input = []
  for (const message of messages ?? []) {
    const type = message?.getType?.() ?? message?._getType?.() ?? 'human'
    const text = contentToText(message?.content)

    if (type === 'system') {
      input.push({ role: 'system', content: text })
    } else if (type === 'human') {
      input.push({ role: 'user', content: text })
    } else if (type === 'ai') {
      if (text) input.push({ role: 'assistant', content: text })
      for (const call of message.tool_calls ?? []) {
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call.name,
          arguments: JSON.stringify(call.args ?? {}),
        })
      }
    } else if (type === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id,
        output: text,
      })
    } else {
      input.push({ role: 'user', content: text })
    }
  }
  return input
}

/**
 * langchain 工具定义 → Responses tools
 * @param {any[]} tools
 */
export function toResponsesTools(tools) {
  return (tools ?? [])
    .map((tool) => {
      const fn = tool?.function && typeof tool.function === 'object' ? tool.function : tool
      if (!fn?.name) return null
      return {
        type: 'function',
        name: fn.name,
        description: fn.description ?? undefined,
        parameters: fn.parameters ?? fn.schema ?? { type: 'object', properties: {} },
      }
    })
    .filter(Boolean)
}

function toToolCalls(rawCalls) {
  return rawCalls.map((call, index) => ({
    id: call.id ?? `call_${index}`,
    name: call.name,
    args: call.args,
    type: 'tool_call',
  }))
}

/**
 * Responses API 适配器：官方 ChatOpenAI 0.3.x 不覆盖该 API 面，这里用 openai SDK 直连。
 */
export class ChatOpenAIResponses extends BaseChatModel {
  static lc_name() {
    return 'ChatOpenAIResponses'
  }

  /**
   * @param {{
   *   model: string,
   *   apiKey?: string,
   *   baseUrl?: string,
   *   maxTokens?: number,
   *   temperature?: number,
   *   reasoningEffort?: 'low'|'medium'|'high',
   *   timeout?: number,
   *   maxRetries?: number,
   * }} fields
   */
  constructor(fields = {}) {
    super(fields)
    this.model = fields.model
    this.reasoningEffort = fields.reasoningEffort
    this.maxTokens = fields.maxTokens
    this.temperature = fields.temperature
    this.client = new OpenAI({
      apiKey: fields.apiKey || 'pystudy-local',
      baseURL: fields.baseUrl || undefined,
      timeout: fields.timeout,
      maxRetries: fields.maxRetries ?? 0,
    })
  }

  _llmType() {
    return 'openai-responses'
  }

  /**
   * @param {any[]} tools
   * @param {Record<string, any>} [kwargs]
   */
  bindTools(tools, kwargs = {}) {
    return this.bind({ tools, ...kwargs })
  }

  _buildParams(messages, options = {}) {
    const params = {
      model: this.model,
      input: toResponsesInput(messages),
    }
    if (this.maxTokens) params.max_output_tokens = this.maxTokens
    if (this.temperature !== undefined) params.temperature = this.temperature

    // 思考参数在 Responses 面必须用 reasoning.effort，混用 reasoning_effort 会被严格端点 400
    const effort = options.reasoning_effort ?? options.reasoning?.effort ?? this.reasoningEffort
    if (effort) params.reasoning = { effort }

    if (Array.isArray(options.tools) && options.tools.length > 0) {
      params.tools = toResponsesTools(options.tools)
    }
    return params
  }

  async _generate(messages, options = {}, runManager) {
    const response = await this.client.responses.create(this._buildParams(messages, options), {
      signal: options.signal,
    })
    const adapted = adaptResponsesResult(response)
    const usage = adapted.usage ?? normalizeUsage(response?.usage)

    const message = new AIMessage({
      content: adapted.text,
      tool_calls: toToolCalls(adapted.toolCalls),
      additional_kwargs: adapted.reasoning ? { reasoning_content: adapted.reasoning } : {},
      response_metadata: {
        model: response?.model ?? this.model,
        finish_reason: adapted.finishReason,
        id: response?.id,
        derived_from_chat: adapted.derived,
      },
      usage_metadata: usage ?? undefined,
    })

    void runManager
    return {
      generations: [{ text: adapted.text, message }],
      llmOutput: usage ? { tokenUsage: { ...usage, model: this.model } } : {},
    }
  }

  async *_streamResponseChunks(messages, options = {}, runManager) {
    const stream = await this.client.responses.create(
      { ...this._buildParams(messages, options), stream: true },
      { signal: options.signal },
    )

    /** @type {{ id: string, name: string, args: string }[]} */
    const pendingCalls = []
    let usage = null

    for await (const event of stream) {
      if (!event || typeof event !== 'object') continue

      if (event.type === 'response.output_text.delta') {
        const text = event.delta ?? ''
        if (!text) continue
        runManager?.handleLLMNewToken(text)
        yield new ChatGenerationChunk({ text, message: new AIMessageChunk({ content: text }) })
      } else if (event.type === 'response.reasoning_summary_text.delta') {
        const text = event.delta ?? ''
        if (!text) continue
        yield new ChatGenerationChunk({
          text: '',
          message: new AIMessageChunk({
            content: '',
            additional_kwargs: { reasoning_content: text },
          }),
        })
      } else if (event.type === 'response.output_item.added' && event.item?.type === 'function_call') {
        pendingCalls.push({
          id: event.item.call_id ?? event.item.id ?? `call_${pendingCalls.length}`,
          name: event.item.name,
          args: '',
        })
      } else if (event.type === 'response.function_call_arguments.delta') {
        const target = pendingCalls[pendingCalls.length - 1]
        if (target) target.args += event.delta ?? ''
      } else if (event.type === 'response.completed') {
        usage = normalizeUsage(event.response?.usage)
      } else if (event.type === 'response.failed') {
        throw new Error(event.response?.error?.message ?? 'Responses 调用失败')
      } else if (event.type === 'error') {
        throw new Error(event.message ?? 'Responses 流式错误')
      }
    }

    if (pendingCalls.length > 0) {
      yield new ChatGenerationChunk({
        text: '',
        message: new AIMessageChunk({
          content: '',
          tool_calls: pendingCalls.map((call, index) => ({
            id: call.id,
            name: call.name,
            args: safeParseJson(call.args),
            type: 'tool_call',
            index,
          })),
        }),
      })
    }

    if (usage) {
      yield new ChatGenerationChunk({
        text: '',
        message: new AIMessageChunk({ content: '', usage_metadata: usage }),
      })
    }
  }
}
