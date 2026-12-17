/**
 * 模型配置的纯函数层：apiFormat 归一、端点地址处理、思考参数解析。
 * 不依赖任何 SDK，便于单测与复用（数据层也会用到归一化）。
 */

export const API_FORMATS = ['openai', 'openai_responses', 'anthropic']

export const API_FORMAT_LABELS = {
  openai: 'Chat Completions',
  openai_responses: 'Responses',
  anthropic: 'Anthropic Messages',
}

const FORMAT_ALIASES = {
  openai: 'openai',
  chat: 'openai',
  chats: 'openai',
  completions: 'openai',
  completion: 'openai',
  'openai-chat': 'openai',
  'chat-completions': 'openai',
  'chat-completion': 'openai',
  'openai-compatible': 'openai',
  'openai-completions': 'openai',

  responses: 'openai_responses',
  response: 'openai_responses',
  'openai-responses': 'openai_responses',
  'openai-response': 'openai_responses',
  'responses-api': 'openai_responses',

  anthropic: 'anthropic',
  claude: 'anthropic',
  messages: 'anthropic',
  'anthropic-messages': 'anthropic',
  'claude-messages': 'anthropic',
}

export const THINKING_LEVELS = ['off', 'auto', 'low', 'medium', 'high']

export const ANTHROPIC_BUDGETS = { low: 2048, medium: 10240, high: 32768 }
export const ANTHROPIC_MIN_BUDGET = 1024
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 4096
export const REASONING_MODEL_PATTERN = /^(o\d|gpt-5)/i

/**
 * apiFormat 归一：接受常见别名，未知值回落为 openai（技术文档默认值）
 * @param {unknown} value
 * @returns {'openai'|'openai_responses'|'anthropic'}
 */
export function normalizeApiFormat(value) {
  if (typeof value !== 'string') return 'openai'
  const key = value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
  return FORMAT_ALIASES[key] ?? 'openai'
}

export function isOpenAIFormat(apiFormat) {
  const format = normalizeApiFormat(apiFormat)
  return format === 'openai' || format === 'openai_responses'
}

/**
 * Anthropic 端点地址去尾 /v1，避免出现 /v1/v1/messages 的 404
 * @param {unknown} baseUrl
 * @param {unknown} apiFormat
 * @returns {string}
 */
export function normalizeBaseUrl(baseUrl, apiFormat) {
  if (typeof baseUrl !== 'string') return ''
  let value = baseUrl.trim().replace(/\/+$/, '')
  if (!value) return ''
  if (normalizeApiFormat(apiFormat) === 'anthropic') {
    value = value.replace(/\/v1$/i, '')
  }
  return value
}

/**
 * @param {unknown} value
 * @returns {number|null}
 */
export function normalizeMaxTokens(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return null
  return Math.floor(num)
}

/**
 * @param {unknown} value
 * @returns {'off'|'auto'|'low'|'medium'|'high'}
 */
export function normalizeThinkingLevel(value) {
  if (value === true) return 'auto'
  if (value === false || value === null || value === undefined || value === '') return 'off'
  const text = String(value).trim().toLowerCase()
  return THINKING_LEVELS.includes(text) ? text : 'off'
}

/**
 * @param {unknown} model
 */
export function isReasoningModel(model) {
  return REASONING_MODEL_PATTERN.test(String(model ?? '').trim())
}

/**
 * 按 API 面解析思考参数：Completions 用 reasoning_effort，Responses 用 reasoning.effort，
 * Anthropic 用 budget_tokens（且不超过 maxTokens - 256）。
 *
 * @param {{ thinking?: unknown, apiFormat?: unknown, model?: unknown, maxTokens?: unknown }} input
 * @returns {{ enabled: boolean, level: string, effort: 'low'|'medium'|'high'|null, budgetTokens: number|null }}
 */
export function resolveThinking(input = {}) {
  const level = normalizeThinkingLevel(input.thinking)
  const apiFormat = normalizeApiFormat(input.apiFormat)
  const disabled = { enabled: false, level, effort: null, budgetTokens: null }

  if (level === 'off') return disabled

  if (level === 'auto') {
    // auto 只对 OpenAI 两类接口的推理模型下发，其余情况静默关闭，不报错
    if (!isOpenAIFormat(apiFormat)) return disabled
    if (!isReasoningModel(input.model)) return disabled
  }

  const effective = level === 'auto' ? 'medium' : level

  if (apiFormat === 'anthropic') {
    const maxTokens = normalizeMaxTokens(input.maxTokens) ?? ANTHROPIC_DEFAULT_MAX_TOKENS
    const budgetTokens = Math.min(ANTHROPIC_BUDGETS[effective], maxTokens - 256)
    if (budgetTokens < ANTHROPIC_MIN_BUDGET) return disabled
    return { enabled: true, level: effective, effort: null, budgetTokens }
  }

  return { enabled: true, level: effective, effort: effective, budgetTokens: null }
}
