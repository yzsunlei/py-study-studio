import test from 'node:test'
import assert from 'node:assert/strict'
import { createLifecycle } from '../electron/lifecycle.js'

test('清理回调按注册逆序执行', async () => {
  const lifecycle = createLifecycle({})
  const order = []

  lifecycle.onCleanup(() => order.push('first'), 'first')
  lifecycle.onCleanup(() => order.push('second'), 'second')
  lifecycle.onCleanup(async () => order.push('third'), 'third')

  const result = await lifecycle.runCleanup('test')

  assert.deepEqual(order, ['third', 'second', 'first'])
  assert.equal(result.skipped, false)
  assert.equal(result.results.length, 3)
})

test('重复调用只执行一次', async () => {
  const lifecycle = createLifecycle({})
  let count = 0
  lifecycle.onCleanup(() => {
    count += 1
  }, 'counter')

  await lifecycle.runCleanup('first')
  const second = await lifecycle.runCleanup('second')

  assert.equal(count, 1)
  assert.equal(second.skipped, true)
})

test('单个回调抛错不影响其余回调', async () => {
  const lifecycle = createLifecycle({})
  const order = []

  lifecycle.onCleanup(() => order.push('a'), 'a')
  lifecycle.onCleanup(() => {
    throw new Error('boom')
  }, 'b')
  lifecycle.onCleanup(() => order.push('c'), 'c')

  const result = await lifecycle.runCleanup('test')

  assert.deepEqual(order, ['c', 'a'])
  assert.equal(result.results.find((item) => item.label === 'b').ok, false)
})

test('注销回调后不再执行', async () => {
  const lifecycle = createLifecycle({})
  let count = 0
  const off = lifecycle.onCleanup(() => {
    count += 1
  }, 'temporary')

  off()
  await lifecycle.runCleanup('test')

  assert.equal(count, 0)
  assert.equal(lifecycle.size(), 0)
})
