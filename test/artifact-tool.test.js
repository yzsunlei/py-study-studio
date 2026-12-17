import test from 'node:test'
import assert from 'node:assert/strict'
import { createToolRegistry } from '../electron/runtime/toolRegistry.js'
import { ErrorCodes } from '../electron/errors.js'

const VALID_ARGS = {
  type: 'lab',
  title: '用 useEffect 同步标题',
  summary: '理解依赖数组',
  body: { steps: ['创建组件', '加入 effect'] },
  sources: [{ path: 'src/App.tsx', startLine: 1, endLine: 3 }],
  verify: { command: 'npm test -- --run' },
}

function build(artifacts) {
  return createToolRegistry({
    guard: { resolve: (target) => target },
    exec: { run: async () => ({ processId: 'proc-1', status: 'started' }) },
    artifacts,
  })
}

test('artifact_emit 经产物服务提交并透传运行上下文', async () => {
  const calls = []
  const registry = build({
    submit(input, context) {
      calls.push({ input, context })
      return { id: 'art-1', type: input.type, title: input.title, status: 'unverified' }
    },
  })

  const result = await registry.execute('artifact_emit', VALID_ARGS, {
    runId: 'run-1',
    sessionId: 'session-1',
    projectId: 'project-1',
  })

  assert.equal(result.id, 'art-1')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].context, {
    runId: 'run-1',
    sessionId: 'session-1',
    projectId: 'project-1',
  })
  assert.deepEqual(calls[0].input.sources, [{ path: 'src/App.tsx', startLine: 1, endLine: 3 }])
  assert.deepEqual(calls[0].input.verify, { command: 'npm test -- --run' })
})

test('artifact_emit 缺少来源时在工具层就被拒绝', async () => {
  const registry = build({ submit: () => ({ id: 'unexpected' }) })

  await assert.rejects(
    registry.execute('artifact_emit', { ...VALID_ARGS, sources: [] }, { runId: 'run-1' }),
    { code: ErrorCodes.TOOL_INVALID_ARGUMENT },
  )
})

test('产物服务未接入时给出明确错误', async () => {
  const registry = build(null)

  await assert.rejects(registry.execute('artifact_emit', VALID_ARGS, {}), {
    code: ErrorCodes.TOOL_NOT_AVAILABLE,
  })
})
