import { ChatAnthropic } from '@langchain/anthropic'
import { AppError, ErrorCodes } from '../errors.js'
import { ChatOpenAICompat, ChatOpenAIResponses } from './modelAdapters.js'
import {
  ANTHROPIC_DEFAULT_MAX_TOKENS,
  normalizeApiFormat,
  normalizeBaseUrl,
  normalizeMaxTokens,
  resolveThinking,
} from './modelFormats.js'

export {
  ANTHROPIC_BUDGETS,
  ANTHROPIC_DEFAULT_MAX_TOKENS,
  ANTHROPIC_MIN_BUDGET,
  API_FORMAT_LABELS,
  API_FORMATS,
  THINKING_LEVELS,
  isOpenAIFormat,
  isReasoningModel,
  normalizeApiFormat,
  normalizeBaseUrl,
  normalizeMaxTokens,
  normalizeThinkingLevel,
  resolveThinking,
} from './modelFormats.js'

/**
 * 模型工厂：把「供应商 + API 面 + 思考参数」收敛成一个可调用的 ChatModel。
 * 业务模块只拿到模型对象，不接触任何 SDK 细节。
 *
 * @param {{
 *   providerId?: string,
 *   apiKey?: string,
 *   baseUrl?: string,
 *   model?: string,
 *   apiFormat?: string,
 *   thinking?: unknown,
 *   maxTokens?: number|string|null,
 *   temperature?: number,
 *   timeoutMs?: number,
 *   maxRetries?: number,
 * }} config
 * @returns {import('@langchain/core/language_models/chat_models').BaseChatModel}
 */
export function createModel(config = {}) {
  const apiFormat = normalizeApiFormat(config.apiFormat)
  const model = String(config.model ?? '').trim()
  if (!model) {
    throw new AppError(ErrorCodes.MODEL_NOT_CONFIGURED, '未填写模型名称')
  }

  const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
  const baseUrl = normalizeBaseUrl(config.baseUrl, apiFormat)
  const maxTokens = normalizeMaxTokens(config.maxTokens)
  const thinking = resolveThinking({
    thinking: config.thinking,
    apiFormat,
    model,
    maxTokens,
  })
  const timeout = Number.isFinite(Number(config.timeoutMs)) ? Number(config.timeoutMs) : undefined
  const maxRetries = Number.isFinite(Number(config.maxRetries)) ? Number(config.maxRetries) : 1
  const temperature = Number.isFinite(Number(config.temperature))
    ? Number(config.temperature)
    : undefined

  let instance
  if (apiFormat === 'anthropic') {
    instance = new ChatAnthropic({
      model,
      apiKey: apiKey || 'pystudy-local',
      maxTokens: maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
      // 开启思考时 Anthropic 要求 temperature=1，这里直接不下发
      temperature: thinking.budgetTokens ? undefined : temperature,
      maxRetries,
      ...(baseUrl ? { anthropicApiUrl: baseUrl } : {}),
      ...(thinking.budgetTokens
        ? { thinking: { type: 'enabled', budget_tokens: thinking.budgetTokens } }
        : {}),
    })
  } else if (apiFormat === 'openai_responses') {
    instance = new ChatOpenAIResponses({
      model,
      apiKey,
      baseUrl,
      maxTokens: maxTokens ?? undefined,
      temperature: thinking.effort ? undefined : temperature,
      reasoningEffort: thinking.effort ?? undefined,
      timeout,
      maxRetries,
    })
  } else {
    instance = new ChatOpenAICompat({
      model,
      apiKey: apiKey || 'pystudy-local',
      maxTokens: maxTokens ?? undefined,
      temperature: thinking.effort ? undefined : temperature,
      maxRetries,
      ...(timeout ? { timeout } : {}),
      ...(baseUrl ? { configuration: { baseURL: baseUrl } } : {}),
      ...(thinking.effort ? { reasoningEffort: thinking.effort } : {}),
    })
  }

  // 供用量记录与日志使用，不参与 SDK 请求
  instance.__pystudy = {
    apiFormat,
    model,
    providerId: config.providerId ?? null,
    thinking,
  }

  return instance
}
