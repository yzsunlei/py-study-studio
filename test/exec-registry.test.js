import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createProcessRegistry, canTransition } from '../electron/exec/processRegistry.js'

/**
 * 进程注册表单测：状态机、环形缓冲、全量日志与遗留标记（纯内存 + 临时日志目录）。
 */

function setup() {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-exec-'))
  let clock = 1_000
  const registry = createProcessRegistry({
    getDatabase: () => null,
    getLogDir: () => logDir,
    now: () => (clock += 10),
    ringLimit: 10,
  })
  return { registry, logDir }
}

test('合法状态链路可以走通并记录结束时间', () => {
  const { registry } = setup()
  const record = registry.create({ cmd: 'npm run build', cwd: '.', kind: 'build' })
  assert.equal(record.status, 'queued')

  registry.transition(record.id, 'policy_check')
  registry.transition(record.id, 'awaiting_approval')
  registry.transition(record.id, 'spawning')
  registry.transition(record.id, 'running', { pid: 4242 })
  const done = registry.transition(record.id, 'done', { exitCode: 0 })

  assert.equal(done.status, 'done')
  assert.equal(done.exitCode, 0)
  assert.ok(done.endedAt >= done.startedAt)
})

test('非法状态迁移被拒绝', () => {
  const { registry } = setup()
  const record = registry.create({ cmd: 'ls' })

  assert.throws(() => registry.transition(record.id, 'running'), /非法的状态迁移/)
  registry.transition(record.id, 'rejected', { errorCode: 'EXEC_POLICY_DENIED' })
  assert.throws(() => registry.transition(record.id, 'running'), /非法的状态迁移/)
  assert.equal(canTransition('done', 'running'), false)
  assert.equal(canTransition('running', 'timed_out'), true)
})

test('输出保留最近 N 行且全量写入日志文件', () => {
  const { registry, logDir } = setup()
  const record = registry.create({ cmd: 'long-task' })

  const text = Array.from({ length: 25 }, (_, index) => `line-${index}`).join('\n')
  registry.appendOutput(record.id, 'stdout', `${text}\n`)

  const recent = registry.recentOutput(record.id)
  assert.equal(recent.lines.length, 10)
  assert.equal(recent.dropped, 15)
  assert.equal(recent.total, 25)
  assert.equal(recent.lines[recent.lines.length - 1].text, 'line-24')

  const logPath = path.join(logDir, `${record.id}.log`)
  const content = fs.readFileSync(logPath, 'utf8')
  assert.ok(content.includes('line-0'))
  assert.ok(content.includes('line-24'))

  const tail = registry.readLog(record.id, { offset: -3, limit: 3 })
  assert.equal(tail.total, 25)
  assert.deepEqual(
    tail.lines.map((line) => line.text),
    ['line-22', 'line-23', 'line-24'],
  )
})

test('无换行输出不会无限增长', () => {
  const { registry } = setup()
  const record = registry.create({ cmd: 'progress' })
  registry.appendOutput(record.id, 'stdout', 'x'.repeat(5000))

  const recent = registry.recentOutput(record.id)
  assert.equal(recent.lines.length, 1)
  assert.equal(recent.lines[0].text.length, 4096)
})

test('启动扫描把未结束记录标记为 orphaned', () => {
  const { registry } = setup()
  const running = registry.create({ cmd: 'npm run dev', kind: 'daemon' })
  registry.transition(running.id, 'policy_check')
  registry.transition(running.id, 'spawning')
  registry.transition(running.id, 'running', { pid: 99 })

  const finished = registry.create({ cmd: 'ls' })
  registry.transition(finished.id, 'rejected')

  assert.equal(registry.markOrphaned(), 1)
  const list = registry.list({ limit: 10 })
  assert.equal(list.find((item) => item.id === running.id).status, 'orphaned')
  assert.equal(list.find((item) => item.id === finished.id).status, 'rejected')

  registry.remove(running.id)
  assert.equal(registry.get(running.id), null)
})
