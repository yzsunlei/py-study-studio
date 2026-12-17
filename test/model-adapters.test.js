import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ResponsesFormatError,
  adaptResponsesResult,
  ensureAssistantRole,
  mapAsyncIterable,
  normalizeCompletionChunk,
  normalizeUsage,
  toResponsesInput,
  toResponsesTools,
} from '../electron/runtime/modelAdapters.js'

test('流式增量缺 role 时补 assistant', () => {
  assert.deepEqual(ensureAssistantRole({ content: '你' }), { content: '你', role: 'assistant' })
  assert.deepEqual(ensureAssistantRole({ role: 'user', content: 'x' }), { role: 'user', content: 'x' })
  assert.equal(ensureAssistantRole(null), null)
})

test('整块流式 chunk 的每个 choice 都补齐 role', () => {
  const chunk = {
    id: 'c1',
    choices: [
      { index: 0, delta: { content: 'a' } },
      { index: 1, delta: { role: 'assistant', content: 'b' } },
    ],
  }

  const normalized = normalizeCompletionChunk(chunk)

  assert.equal(normalized.choices[0].delta.role, 'assistant')
  assert.equal(normalized.choices[1].delta.role, 'assistant')
  assert.equal(normalized.choices[1], chunk.choices[1])

  const bare = { id: 'x' }
  assert.equal(normalizeCompletionChunk(bare), bare)
  assert.equal(normalizeCompletionChunk(null), null)
})

test('异步可迭代对象逐项转换', async () => {
  async function* source() {
    yield { choices: [{ index: 0, delta: { content: '1' } }] }
    yield { choices: [{ index: 0, delta: { content: '2' } }] }
  }

  const values = []
  for await (const item of mapAsyncIterable(source(), normalizeCompletionChunk)) {
    values.push(item)
  }

  assert.equal(values.length, 2)
  assert.equal(values[0].choices[0].delta.role, 'assistant')
  assert.equal(values[1].choices[0].delta.role, 'assistant')
})

test('Responses 标准返回体解析出正文、思考、工具调用与用量', () => {
  const payload = {
    id: 'resp_1',
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [{ type: 'summary_text', text: '先想一下' }] },
      { type: 'message', content: [{ type: 'output_text', text: '你好，' }, { type: 'output_text', text: '世界' }] },
      { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.py"}' },
    ],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  }

  const result = adaptResponsesResult(payload)

  assert.equal(result.text, '你好，世界')
  assert.equal(result.reasoning, '先想一下')
  assert.equal(result.toolCalls.length, 1)
  assert.deepEqual(result.toolCalls[0], { id: 'call_1', name: 'read_file', args: { path: 'a.py' } })
  assert.equal(result.usage.total_tokens, 15)
  assert.equal(result.derived, false)
})

test('Responses 返回非标准结构时从 choices[0].message 反推', () => {
  const payload = {
    id: 'compat',
    choices: [
      {
        message: { role: 'assistant', content: '反推出来的回答' },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 7, completion_tokens: 3 },
  }

  const result = adaptResponsesResult(payload)

  assert.equal(result.text, '反推出来的回答')
  assert.equal(result.derived, true)
  assert.equal(result.usage.input_tokens, 7)
  assert.equal(result.usage.total_tokens, 10)
})

test('Responses 完全无法识别时抛出格式不支持', () => {
  assert.throws(
    () => adaptResponsesResult({ foo: 'bar' }),
    (error) => error instanceof ResponsesFormatError && error.code === 'MODEL_FORMAT_UNSUPPORTED',
  )
  assert.throws(() => adaptResponsesResult(null), ResponsesFormatError)
})

test('用量字段兼容两种命名，缺失返回 null', () => {
  assert.equal(normalizeUsage(undefined), null)
  assert.equal(normalizeUsage({}), null)
  assert.deepEqual(normalizeUsage({ prompt_tokens: 2, completion_tokens: 4 }), {
    input_tokens: 2,
    output_tokens: 4,
    total_tokens: 6,
  })
})

test('langchain 消息转换为 Responses input', () => {
  const messages = [
    { getType: () => 'system', content: '你是助手' },
    { getType: () => 'human', content: [{ type: 'text', text: '读取 a.py' }] },
    {
      getType: () => 'ai',
      content: '',
      tool_calls: [{ id: 'call_1', name: 'read_file', args: { path: 'a.py' } }],
    },
    { getType: () => 'tool', content: 'print(1)', tool_call_id: 'call_1' },
  ]

  assert.deepEqual(toResponsesInput(messages), [
    { role: 'system', content: '你是助手' },
    { role: 'user', content: '读取 a.py' },
    { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.py"}' },
    { type: 'function_call_output', call_id: 'call_1', output: 'print(1)' },
  ])
})

test('工具定义转换为 Responses tools', () => {
  const tools = [
    { type: 'function', function: { name: 'read_file', description: '读文件', parameters: { type: 'object' } } },
    { name: 'list_dir', description: '列目录' },
    { nope: true },
  ]

  const converted = toResponsesTools(tools)

  assert.equal(converted.length, 2)
  assert.deepEqual(converted[0], {
    type: 'function',
    name: 'read_file',
    description: '读文件',
    parameters: { type: 'object' },
  })
  assert.equal(converted[1].name, 'list_dir')
  assert.deepEqual(converted[1].parameters, { type: 'object', properties: {} })
})
