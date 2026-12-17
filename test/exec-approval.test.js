import test from 'node:test'
import assert from 'node:assert/strict'
import { createApprovalGate } from '../electron/exec/approvalGate.js'

/**
 * 审批门单测：批准、拒绝、超时、安装类不可记住、退出统一拒绝。
 */

function createFakeTimers() {
  let seq = 0
  const tasks = new Map()
  return {
    set(fn, ms) {
      seq += 1
      tasks.set(seq, { fn, ms })
      return seq
    },
    clear(id) {
      tasks.delete(id)
    },
    fireAll() {
      const pending = [...tasks.values()]
      tasks.clear()
      for (const task of pending) task.fn()
    },
    size() {
      return tasks.size
    },
  }
}

function setup(options = {}) {
  const events = { requested: [], decided: [] }
  const timers = createFakeTimers()
  const gate = createApprovalGate({
    timeoutMs: 5 * 60 * 1000,
    onRequest: (event) => events.requested.push(event),
    onDecision: (event) => events.decided.push(event),
    setTimer: timers.set,
    clearTimer: timers.clear,
    now: () => 1000,
    ...options,
  })
  return { gate, events, timers }
}

test('批准后 resolve approve 并记录决策', async () => {
  const { gate, events } = setup()
  const promise = gate.request({ kind: 'command', payload: { command: 'npm install' } })

  assert.equal(events.requested.length, 1)
  const approvalId = events.requested[0].approvalId

  assert.equal(gate.decide(approvalId, 'approve'), true)
  const result = await promise
  assert.equal(result.decision, 'approve')
  assert.equal(result.reason, 'user')
  assert.equal(events.decided[0].reason, 'user')
})

test('5 分钟无响应自动拒绝并记录 timeout', async () => {
  const { gate, events, timers } = setup()
  const promise = gate.request({ kind: 'command', payload: {} })

  assert.equal(timers.size(), 1)
  timers.fireAll()

  const result = await promise
  assert.equal(result.decision, 'deny')
  assert.equal(result.reason, 'timeout')
  assert.equal(events.decided[0].reason, 'timeout')
})

test('安装类命令不能记住本次会话', () => {
  const { gate, events } = setup()
  gate.request({ kind: 'command', risks: ['supply-chain'], rememberable: true })
  assert.equal(events.requested[0].rememberable, false)
})

test('退出时拒绝所有未决请求', async () => {
  const { gate, events } = setup()
  const first = gate.request({ kind: 'command' })
  const second = gate.request({ kind: 'write' })

  gate.dispose()

  assert.equal((await first).reason, 'shutdown')
  assert.equal((await second).reason, 'shutdown')
  assert.equal(gate.listPending().length, 0)
  assert.equal(events.decided.length, 2)
})

test('未知审批编号返回 false，非法结论抛错', () => {
  const { gate } = setup()
  assert.equal(gate.decide('not-exist', 'approve'), false)
  assert.throws(() => gate.decide('a', 'maybe'), /不支持的审批结论/)
})
