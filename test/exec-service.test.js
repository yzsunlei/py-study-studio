import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createExecService } from '../electron/exec/execService.js'

/**
 * 执行服务集成单测：策略拒绝、审批闭环、真实子进程退出、端口识别与停止。
 * 使用内存注册表 + 临时日志目录，不依赖数据库与原生模块。
 */

function setup(overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-svc-'))
  const logDir = path.join(root, '.pystudy', 'logs')
  const workspace = {
    getWorkspacePath: () => root,
    getStatus: () => ({ dirs: { logs: logDir } }),
    getDatabase: () => null,
  }
  const service = createExecService({
    workspace,
    guard: null,
    emit: () => {},
    ...overrides,
  })
  return { root, logDir, service }
}

async function waitFor(fn, timeoutMs = 10_000) {
  const start = Date.now()
  for (;;) {
    const value = fn()
    if (value) return value
    if (Date.now() - start > timeoutMs) throw new Error('等待条件超时')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

function createFakeTimers() {
  let seq = 0
  const tasks = new Map()
  return {
    set(fn) {
      seq += 1
      tasks.set(seq, fn)
      return seq
    },
    clear(id) {
      tasks.delete(id)
    },
    fireAll() {
      const pending = [...tasks.values()]
      tasks.clear()
      for (const fn of pending) fn()
    },
  }
}

test('提权命令被直接拒绝，不产生子进程', async () => {
  const { service } = setup()
  const result = await service.run({ command: 'sudo ls' })

  assert.equal(result.status, 'rejected')
  assert.equal(result.code, 'EXEC_PRIVILEGE_DENIED')
  const record = service.list({}).find((item) => item.id === result.processId)
  assert.equal(record.status, 'rejected')
  assert.equal(record.pid, null)
})

test('工作目录越界被拒绝', async () => {
  const { service } = setup()
  const result = await service.run({ command: 'ls', cwd: '..' })
  assert.equal(result.status, 'rejected')
  assert.equal(result.code, 'EXEC_CWD_OUTSIDE')
})

test('拒绝审批后不执行命令', async () => {
  const { service } = setup()
  const pending = service.run({ command: 'my-unknown-cmd --flag' })

  const approval = await waitFor(() => service.pendingApprovals()[0] ?? null)
  assert.equal(approval.kind, 'command')

  service.approve({ approvalId: approval.approvalId, decision: 'deny' })
  const result = await pending

  assert.equal(result.status, 'rejected')
  assert.equal(result.code, 'EXEC_APPROVAL_REJECTED')
  const record = service.list({}).find((item) => item.id === result.processId)
  assert.equal(record.pid, null)
})

test('审批超时自动拒绝', async () => {
  const timers = createFakeTimers()
  const { service } = setup({ setTimer: timers.set, clearTimer: timers.clear })

  const pending = service.run({ command: 'my-unknown-cmd' })
  await waitFor(() => service.pendingApprovals()[0] ?? null)
  timers.fireAll()

  const result = await pending
  assert.equal(result.status, 'rejected')
  assert.equal(result.code, 'EXEC_APPROVAL_REJECTED')
  assert.match(result.reasons[0], /超时/)
})

test('安装类命令每次都要确认且超时为 900 秒', async () => {
  const { service } = setup()
  const pending = service.run({ command: 'npm install' })

  const approval = await waitFor(() => service.pendingApprovals()[0] ?? null)
  assert.equal(approval.payload.kind, 'install')
  assert.equal(approval.payload.timeoutMs, 900_000)
  assert.equal(approval.rememberable, false)
  assert.ok(approval.risks.includes('supply-chain'))

  service.approve({ approvalId: approval.approvalId, decision: 'deny' })
  await pending
})

test('真实短命令执行并记录退出码', async () => {
  const { service, logDir } = setup()
  const result = await service.run({ command: 'node -v' })

  assert.equal(result.verdict, 'allow')
  const record = await waitFor(() => {
    const item = service.list({}).find((row) => row.id === result.processId)
    return item && item.status === 'done' ? item : null
  })

  assert.equal(record.exitCode, 0)
  assert.ok(record.logPath.startsWith(logDir))
  const output = service.output(record.id)
  assert.ok(output.lines.some((line) => line.text.includes('v')))
  await service.dispose()
})

test('审批通过后执行并保留非 0 退出码', async () => {
  const { service } = setup()
  const pending = service.run({ command: 'node -e "process.exit(3)"' })

  const approval = await waitFor(() => service.pendingApprovals()[0] ?? null)
  service.approve({ approvalId: approval.approvalId, decision: 'approve' })

  const result = await pending
  const record = await waitFor(() => {
    const item = service.list({}).find((row) => row.id === result.processId)
    return item && item.status === 'done' ? item : null
  })
  assert.equal(record.exitCode, 3)
  await service.dispose()
})

test('长驻服务识别端口并可被停止', async () => {
  const { service } = setup()
  const port = 45173
  const pending = service.run({
    command: `node -e "console.log('http://localhost:${port}');setInterval(()=>{},1000)"`,
  })

  const approval = await waitFor(() => service.pendingApprovals()[0] ?? null)
  service.approve({ approvalId: approval.approvalId, decision: 'approve' })

  const result = await pending
  const running = await waitFor(() => {
    const item = service.list({}).find((row) => row.id === result.processId)
    return item && item.port === port ? item : null
  })
  assert.ok(running.pid)

  await service.stop(result.processId)
  const stopped = await waitFor(() => {
    const item = service.list({}).find((row) => row.id === result.processId)
    return item && item.status === 'stopped' ? item : null
  })
  assert.equal(stopped.status, 'stopped')

  // 停止后端口应被释放（不残留占用者）
  const start = Date.now()
  let owner = { pid: -1 }
  while (Date.now() - start < 5000) {
    owner = (await service.checkPort(port)).owner
    if (!owner) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.equal(owner, null)
  await service.dispose()
})

test('遗留清理在没有记录时安全返回', async () => {
  const { service } = setup()
  const marked = service.markOrphaned()
  assert.equal(marked.count, 0)

  const result = await service.cleanup({ mode: 'kill' })
  assert.equal(result.handled, 0)
  assert.deepEqual(result.failed, [])
})
