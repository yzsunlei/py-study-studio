import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isReasoningModel,
  normalizeApiFormat,
  normalizeBaseUrl,
  normalizeThinkingLevel,
  resolveThinking,
} from '../electron/runtime/modelFormats.js'

test('apiFormat 归一化覆盖常见别名', () => {
  const cases = [
    ['openai', 'openai'],
    ['chat', 'openai'],
    ['openai-chat', 'openai'],
    ['chat_completions', 'openai'],
    ['completions', 'openai'],
    ['responses', 'openai_responses'],
    ['openai-responses', 'openai_responses'],
    ['Responses-API', 'openai_responses'],
    ['anthropic', 'anthropic'],
    ['claude', 'anthropic'],
    ['anthropic_messages', 'anthropic'],
    ['  OPENAI  ', 'openai'],
    ['unknown-format', 'openai'],
    [undefined, 'openai'],
    [null, 'openai'],
    [42, 'openai'],
  ]

  for (const [input, expected] of cases) {
    assert.equal(normalizeApiFormat(input), expected, `输入 ${String(input)}`)
  }
})

test('Anthropic 端点地址去尾 /v1 与多余斜杠', () => {
  assert.equal(normalizeBaseUrl('https://api.anthropic.com/v1/', 'anthropic'), 'https://api.anthropic.com')
  assert.equal(normalizeBaseUrl('https://api.anthropic.com/v1', 'anthropic'), 'https://api.anthropic.com')
  assert.equal(normalizeBaseUrl('https://api.anthropic.com', 'anthropic'), 'https://api.anthropic.com')
  assert.equal(
    normalizeBaseUrl('https://proxy.example.com/anthropic/v1', 'anthropic'),
    'https://proxy.example.com/anthropic',
  )
  // 非 Anthropic 面保留 /v1
  assert.equal(normalizeBaseUrl('https://api.openai.com/v1/', 'openai'), 'https://api.openai.com/v1')
  assert.equal(normalizeBaseUrl('   ', 'openai'), '')
  assert.equal(normalizeBaseUrl(null, 'openai'), '')
})

test('思考等级归一化', () => {
  assert.equal(normalizeThinkingLevel(true), 'auto')
  assert.equal(normalizeThinkingLevel(false), 'off')
  assert.equal(normalizeThinkingLevel(undefined), 'off')
  assert.equal(normalizeThinkingLevel('HIGH'), 'high')
  assert.equal(normalizeThinkingLevel('不认识的'), 'off')
})

test('推理模型判定', () => {
  assert.equal(isReasoningModel('o1-mini'), true)
  assert.equal(isReasoningModel('o3'), true)
  assert.equal(isReasoningModel('gpt-5-mini'), true)
  assert.equal(isReasoningModel('gpt-4o-mini'), false)
  assert.equal(isReasoningModel('claude-3-7-sonnet-latest'), false)
})

test('OpenAI 面显式思考下发 reasoning_effort', () => {
  const result = resolveThinking({ thinking: 'high', apiFormat: 'openai', model: 'gpt-4o-mini' })
  assert.equal(result.enabled, true)
  assert.equal(result.effort, 'high')
  assert.equal(result.budgetTokens, null)

  const responses = resolveThinking({
    thinking: 'low',
    apiFormat: 'openai_responses',
    model: 'gpt-5',
  })
  assert.equal(responses.effort, 'low')
})

test('auto 只对 OpenAI 推理模型生效', () => {
  const hit = resolveThinking({ thinking: 'auto', apiFormat: 'openai', model: 'o3-mini' })
  assert.equal(hit.enabled, true)
  assert.equal(hit.effort, 'medium')

  const nonReasoning = resolveThinking({ thinking: 'auto', apiFormat: 'openai', model: 'gpt-4o' })
  assert.equal(nonReasoning.enabled, false)

  const anthropic = resolveThinking({ thinking: 'auto', apiFormat: 'anthropic', model: 'o3-mini' })
  assert.equal(anthropic.enabled, false)

  const responsesHit = resolveThinking({
    thinking: 'auto',
    apiFormat: 'openai_responses',
    model: 'gpt-5-mini',
  })
  assert.equal(responsesHit.enabled, true)
  assert.equal(responsesHit.effort, 'medium')
})

test('Anthropic 思考预算按等级映射且不超过 maxTokens - 256', () => {
  const low = resolveThinking({ thinking: 'low', apiFormat: 'anthropic', model: 'claude', maxTokens: 8192 })
  assert.equal(low.budgetTokens, 2048)

  const medium = resolveThinking({
    thinking: 'medium',
    apiFormat: 'anthropic',
    model: 'claude',
    maxTokens: 32000,
  })
  assert.equal(medium.budgetTokens, 10240)

  const capped = resolveThinking({
    thinking: 'high',
    apiFormat: 'anthropic',
    model: 'claude',
    maxTokens: 4096,
  })
  assert.equal(capped.budgetTokens, 3840)

  const defaulted = resolveThinking({ thinking: 'high', apiFormat: 'anthropic', model: 'claude' })
  assert.equal(defaulted.budgetTokens, 3840)

  // 预算低于 Anthropic 最小 1024 时视为关闭，避免必然 400
  const tooSmall = resolveThinking({
    thinking: 'low',
    apiFormat: 'anthropic',
    model: 'claude',
    maxTokens: 1200,
  })
  assert.equal(tooSmall.enabled, false)
})
