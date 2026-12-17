import test from 'node:test'
import assert from 'node:assert/strict'
import { DONE_REASONS, RUN_EVENT_TYPES, createEventStream } from '../electron/runtime/eventStream.js'

test('seq 严格递增且载荷带 runId', () => {
  const emitted = []
  const stream = createEventStream({
    runId: 'run-1',
    emit: (channel, payload) => emitted.push({ channel, payload }),
  })

  stream.push('content', { text: 'a' })
  stream.push('thinking', { text: 'b' })
  stream.push('tool_start', { toolId: 't1', name: 'read_file', input: {} })

  assert.equal(emitted.length, 3)
  assert.deepEqual(
    emitted.map((item) => item.payload.seq),
    [1, 2, 3],
  )
  for (const item of emitted) {
    assert.equal(item.channel, 'run:chunk')
    assert.equal(item.payload.runId, 'run-1')
  }
})

test('done 只推送一次，重复调用被忽略', () => {
  const stream = createEventStream({ runId: 'run-2' })

  const first = stream.done('ok')
  const second = stream.done('error')

  assert.equal(first.type, 'done')
  assert.equal(first.reason, 'ok')
  assert.equal(second, null)
  assert.equal(stream.closed, true)
})

test('非法事件类型与结束原因被拒绝', () => {
  const stream = createEventStream({ runId: 'run-3' })
  assert.throws(() => stream.push('unknown_type', {}))
  assert.throws(() => stream.done('whatever'))
  assert.ok(RUN_EVENT_TYPES.includes('done'))
  assert.deepEqual(DONE_REASONS, ['ok', 'cancelled', 'budget', 'error'])
})

test('snapshot 可按顺序回放', () => {
  const stream = createEventStream({ runId: 'run-4' })
  stream.push('content', { text: '1' })
  stream.push('content', { text: '2' })
  assert.deepEqual(
    stream.snapshot().map((item) => item.text),
    ['1', '2'],
  )
})
