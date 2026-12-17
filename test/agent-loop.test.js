import test from 'node:test'
import assert from 'node:assert/strict'
import { HumanMessage, ToolMessage } from '@langchain/core/messages'
import { runAgentLoop } from '../electron/runtime/agentLoop.js'
import { createEventStream } from '../electron/runtime/eventStream.js'
import { AppError, ErrorCodes } from '../electron/errors.js'

function makeEvents(runId = 'run-loop') {
  const stream = createEventStream({ runId, emit: () => {} })
  return stream
}

function toolChunk(id, name, args) {
  return {
    content: '',
    tool_call_chunks: [{ id, name, args, index: 0 }],
  }
}

test('模型无工具调用时结束并落一次 done', async () => {
  const model = {
    bindTools() {
      return this
    },
    async *stream() {
      yield { content: '好' }
      yield { content: '的' }
    },
  }
  const events = makeEvents()
  const result = await runAgentLoop({
    model,
    messages: [new HumanMessage('hi')],
    toolDefs: [],
    executeTool: async () => ({}),
    events,
  })

  assert.equal(result.reason, 'ok')
  assert.equal(result.content, '好的')
  assert.equal(result.steps, 1)
  assert.equal(events.snapshot().filter((item) => item.type === 'done').length, 1)
  assert.equal(events.snapshot().filter((item) => item.type === 'tool_start').length, 0)
})

test('工具调用逐个执行并以 ToolMessage 回填', async () => {
  let round = 0
  const model = {
    bindTools() {
      return this
    },
    async *stream() {
      round += 1
      if (round === 1) {
        yield toolChunk('call-1', 'read_file', '{"path":"main.py"}')
      } else {
        yield { content: '读完了' }
      }
    },
  }

  const calls = []
  const messages = [new HumanMessage('读一下 main.py')]
  const events = makeEvents()
  const result = await runAgentLoop({
    model,
    messages,
    toolDefs: [{ name: 'read_file' }],
    executeTool: async (name, args) => {
      calls.push({ name, args })
      return { path: args.path, content: 'print(1)' }
    },
    events,
  })

  assert.equal(result.reason, 'ok')
  assert.equal(result.content, '读完了')
  assert.deepEqual(calls, [{ name: 'read_file', args: { path: 'main.py' } }])

  const toolMessages = messages.filter((item) => item instanceof ToolMessage)
  assert.equal(toolMessages.length, 1)
  assert.match(String(toolMessages[0].content), /"source":"tool"/)

  const types = events.snapshot().map((item) => item.type)
  assert.ok(types.includes('tool_start'))
  assert.ok(types.includes('tool_input'))
  assert.ok(types.includes('tool_end'))
  assert.ok(types.includes('step'))
  assert.equal(types.filter((type) => type === 'done').length, 1)

  const seqs = events.snapshot().map((item) => item.seq)
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
})

test('工具抛错时以结构化错误回填且循环继续', async () => {
  let round = 0
  const model = {
    bindTools() {
      return this
    },
    async *stream() {
      round += 1
      if (round === 1) yield toolChunk('call-err', 'read_file', '{"path":"missing.py"}')
      else yield { content: '换个方式回答' }
    },
  }

  const messages = [new HumanMessage('读 missing.py')]
  const events = makeEvents()
  const result = await runAgentLoop({
    model,
    messages,
    toolDefs: [{ name: 'read_file' }],
    executeTool: async () => {
      throw new AppError(ErrorCodes.PATH_INVALID, '文件不存在')
    },
    events,
  })

  assert.equal(result.reason, 'ok')
  const errorEvents = events.snapshot().filter((item) => item.type === 'tool_error')
  assert.equal(errorEvents.length, 1)
  assert.equal(errorEvents[0].code, ErrorCodes.PATH_INVALID)

  const toolMessages = messages.filter((item) => item instanceof ToolMessage)
  assert.match(String(toolMessages[0].content), /PATH_INVALID/)
})

test('步数达到上限时终止并标记 truncated', async () => {
  const model = {
    bindTools() {
      return this
    },
    async *stream() {
      yield toolChunk('call-x', 'list_dir', '{"path":"."}')
    },
  }

  let executed = 0
  const events = makeEvents()
  const result = await runAgentLoop({
    model,
    messages: [new HumanMessage('列目录')],
    toolDefs: [{ name: 'list_dir' }],
    executeTool: async () => {
      executed += 1
      return { entries: [] }
    },
    events,
    budget: { maxSteps: 2 },
  })

  assert.equal(result.reason, 'budget')
  assert.equal(result.truncated, true)
  assert.match(result.notice, /步数上限/)
  assert.equal(executed, 2)
})

test('连续 3 轮相同工具与参数时提前终止', async () => {
  const model = {
    bindTools() {
      return this
    },
    async *stream() {
      yield toolChunk('call-same', 'read_file', '{"path":"main.py"}')
    },
  }

  let executed = 0
  const events = makeEvents()
  const result = await runAgentLoop({
    model,
    messages: [new HumanMessage('重复读')],
    toolDefs: [{ name: 'read_file' }],
    executeTool: async () => {
      executed += 1
      return { content: 'same' }
    },
    events,
  })

  assert.equal(result.reason, 'budget')
  assert.equal(result.truncated, true)
  assert.match(result.notice, /连续 3 轮/)
  assert.equal(executed, 2)
})

test('流式过程中取消会保留已产出内容', async () => {
  const controller = new AbortController()
  let notifyFirst

  const model = {
    bindTools() {
      return this
    },
    async *stream(_messages, { signal }) {
      yield { content: '部分回答' }
      notifyFirst?.()
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    },
  }

  const firstChunk = new Promise((resolve) => {
    notifyFirst = resolve
  })
  const events = makeEvents()
  const loop = runAgentLoop({
    model,
    messages: [new HumanMessage('讲一下')],
    toolDefs: [],
    executeTool: async () => ({}),
    events,
    signal: controller.signal,
  })

  await firstChunk
  controller.abort()
  const result = await loop

  assert.equal(result.reason, 'cancelled')
  assert.equal(result.content, '部分回答')
  assert.equal(events.snapshot().filter((item) => item.type === 'done').length, 1)
  assert.equal(events.snapshot().at(-1).reason, 'cancelled')
})

test('用量来自模型元数据并累计推送', async () => {
  const model = {
    bindTools() {
      return this
    },
    async *stream() {
      yield { content: 'a', usage_metadata: { input_tokens: 3, output_tokens: 4 } }
    },
  }
  const events = makeEvents()
  const result = await runAgentLoop({
    model,
    messages: [new HumanMessage('hi')],
    toolDefs: [],
    executeTool: async () => ({}),
    events,
  })

  assert.deepEqual(result.usage, { inputTokens: 3, outputTokens: 4 })
  const usage = events.snapshot().find((item) => item.type === 'usage')
  assert.deepEqual({ input: usage.inputTokens, output: usage.outputTokens }, { input: 3, output: 4 })
})
