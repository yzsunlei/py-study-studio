import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createModel } from '../electron/runtime/modelFactory.js'
import { ResponsesFormatError } from '../electron/runtime/modelAdapters.js'

/**
 * 用本地假端点验证三种 API 面的真实请求形状（不依赖外网与真实密钥）。
 */

function startServer(routes) {
  const requests = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      let body = null
      try {
        body = raw ? JSON.parse(raw) : null
      } catch {
        body = raw
      }
      requests.push({ path: req.url, body, headers: req.headers })

      const handler = routes[req.url]
      if (!handler) {
        res.setHeader('content-type', 'application/json')
        res.statusCode = 404
        res.end(JSON.stringify({ error: { message: `no route for ${req.url}` } }))
        return
      }

      const payload = handler(body)
      if (payload && payload.__sse) {
        res.setHeader('content-type', 'text/event-stream')
        res.setHeader('cache-control', 'no-cache')
        res.statusCode = 200
        res.write(payload.__sse.join(''))
        res.end()
        return
      }

      res.setHeader('content-type', 'application/json')
      res.statusCode = 200
      res.end(JSON.stringify(payload))
    })
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        requests,
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => server.close(done)),
      })
    })
  })
}

const chatCompletion = (content = 'pong') => ({
  id: 'chatcmpl-test',
  object: 'chat.completion',
  created: 1,
  model: 'test-model',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content },
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
})

test('Completions 面：请求带 reasoning_effort，返回文本与用量', async () => {
  const server = await startServer({
    '/v1/chat/completions': () => chatCompletion(),
  })

  try {
    const model = createModel({
      apiFormat: 'chat',
      model: 'gpt-5-mini',
      apiKey: 'sk-test-key-000001',
      baseUrl: `${server.url}/v1`,
      thinking: 'high',
      maxRetries: 0,
    })

    const response = await model.invoke('ping')

    assert.equal(response.content, 'pong')
    assert.equal(response.usage_metadata.input_tokens, 5)
    assert.equal(response.usage_metadata.output_tokens, 2)

    const request = server.requests[0]
    assert.equal(request.path, '/v1/chat/completions')
    assert.equal(request.body.model, 'gpt-5-mini')
    assert.equal(request.body.reasoning_effort, 'high')
    assert.equal(request.headers.authorization, 'Bearer sk-test-key-000001')
  } finally {
    await server.close()
  }
})

test('Responses 面：请求用 reasoning.effort，标准返回可解析', async () => {
  const server = await startServer({
    '/v1/responses': () => ({
      id: 'resp_test',
      model: 'gpt-5-mini',
      status: 'completed',
      output: [
        { type: 'message', content: [{ type: 'output_text', text: 'pong' }] },
      ],
      usage: { input_tokens: 4, output_tokens: 1, total_tokens: 5 },
    }),
  })

  try {
    const model = createModel({
      apiFormat: 'responses',
      model: 'gpt-5-mini',
      apiKey: 'sk-test-key-000002',
      baseUrl: `${server.url}/v1`,
      thinking: 'auto',
      maxRetries: 0,
    })

    const response = await model.invoke('ping')

    assert.equal(response.content, 'pong')
    assert.equal(response.usage_metadata.input_tokens, 4)
    assert.equal(response.response_metadata.derived_from_chat, false)

    const request = server.requests[0]
    assert.equal(request.path, '/v1/responses')
    assert.deepEqual(request.body.reasoning, { effort: 'medium' })
    assert.deepEqual(request.body.input, [{ role: 'user', content: 'ping' }])
    assert.equal(request.body.reasoning_effort, undefined)
  } finally {
    await server.close()
  }
})

test('Responses 面：端点返回 Chat 结构时反推成功', async () => {
  const server = await startServer({
    '/v1/responses': () => chatCompletion('反推成功'),
  })

  try {
    const model = createModel({
      apiFormat: 'openai_responses',
      model: 'compat-model',
      apiKey: 'sk-test-key-000003',
      baseUrl: `${server.url}/v1`,
      maxRetries: 0,
    })

    const response = await model.invoke('ping')

    assert.equal(response.content, '反推成功')
    assert.equal(response.response_metadata.derived_from_chat, true)
  } finally {
    await server.close()
  }
})

test('Responses 面：完全无法识别时抛出格式不支持', async () => {
  const server = await startServer({
    '/v1/responses': () => ({ unexpected: true }),
  })

  try {
    const model = createModel({
      apiFormat: 'responses',
      model: 'compat-model',
      apiKey: 'sk-test-key-000004',
      baseUrl: `${server.url}/v1`,
      maxRetries: 0,
    })

    await assert.rejects(
      () => model.invoke('ping'),
      (error) => error instanceof ResponsesFormatError || error.code === 'MODEL_FORMAT_UNSUPPORTED',
    )
  } finally {
    await server.close()
  }
})

test('Anthropic 面：baseUrl 去 /v1、思考换算为 budget_tokens', async () => {
  const server = await startServer({
    '/v1/messages': () => ({
      id: 'msg_test',
      type: 'message',
      role: 'assistant',
      model: 'claude-test',
      content: [{ type: 'text', text: 'pong' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 6, output_tokens: 2 },
    }),
  })

  try {
    const model = createModel({
      apiFormat: 'claude',
      model: 'claude-test',
      apiKey: 'sk-ant-test-key-000005',
      baseUrl: `${server.url}/v1`,
      maxTokens: 8192,
      thinking: 'low',
      maxRetries: 0,
    })

    const response = await model.invoke('ping')

    assert.equal(response.content, 'pong')
    assert.equal(response.usage_metadata.input_tokens, 6)

    const request = server.requests[0]
    assert.equal(request.path, '/v1/messages')
    assert.deepEqual(request.body.thinking, { type: 'enabled', budget_tokens: 2048 })
    assert.equal(request.body.max_tokens, 8192)
    assert.equal(request.body.temperature, undefined)
    assert.equal(request.headers['x-api-key'], 'sk-ant-test-key-000005')
  } finally {
    await server.close()
  }
})

test('Completions 面：缺 role 的流式增量仍能正常拼出正文', async () => {
  const chunk = (delta, finishReason) =>
    `data: ${JSON.stringify({
      id: 'chatcmpl-stream',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'gpt-4o-mini',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`

  const server = await startServer({
    '/v1/chat/completions': () => ({
      __sse: [
        chunk({ content: 'po' }, null),
        chunk({ content: 'ng' }, null),
        chunk({}, 'stop'),
        'data: [DONE]\n\n',
      ],
    }),
  })

  try {
    const model = createModel({
      apiFormat: 'openai',
      model: 'gpt-4o-mini',
      apiKey: 'sk-test-key-000006',
      baseUrl: `${server.url}/v1`,
      maxRetries: 0,
    })

    let text = ''
    for await (const part of await model.stream('ping')) {
      text += typeof part.content === 'string' ? part.content : ''
    }

    assert.equal(text, 'pong')
    assert.equal(server.requests[0].body.stream, true)
  } finally {
    await server.close()
  }
})
