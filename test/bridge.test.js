import test from 'node:test'
import assert from 'node:assert/strict'
import { reactive } from 'vue'

// 模拟 preload 暴露的桥：原样回显入参，便于断言真正送进 IPC 的数据形态
globalThis.window = {
  pystudy: {
    run: {
      tools: async (payload) => ({ ok: true, data: payload }),
    },
  },
}

const { bridge } = await import('../src/services/bridge.js')

test('响应式代理无法直接结构化克隆：这就是「An object could not be cloned.」的来源', () => {
  assert.throws(
    () => structuredClone(reactive({ allowWrite: false, allowExec: false })),
    /could not be cloned/i,
  )
})

test('bridge 调用会把响应式入参展开成可克隆的普通对象', async () => {
  const permissions = reactive({ allowWrite: true, allowExec: false })
  const data = await bridge.workbench.tools({
    projectId: 'p-1',
    scenario: 'chat',
    permissions,
  })

  assert.deepEqual(data, {
    projectId: 'p-1',
    scenario: 'chat',
    permissions: { allowWrite: true, allowExec: false },
  })
  assert.doesNotThrow(() => structuredClone(data))
})
