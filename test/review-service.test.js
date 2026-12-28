import test from 'node:test'
import assert from 'node:assert/strict'
import { MIGRATIONS } from '../electron/db/database.js'
import { createReviewService } from '../electron/review/reviewService.js'

let DatabaseSync = null
try {
  ;({ DatabaseSync } = await import('node:sqlite'))
} catch {
  DatabaseSync = null
}

const NOW = new Date(2026, 11, 24, 10, 0, 0).getTime()

function createDatabase(t) {
  if (!DatabaseSync) {
    t.skip('当前 Node 未提供 node:sqlite，跳过真实 SQLite 校验')
    return null
  }
  const db = new DatabaseSync(':memory:')
  for (const migration of MIGRATIONS) migration.up(db)

  db.prepare(
    'INSERT INTO learning_goals (id, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run('g1', '示例目标', 'active', NOW, NOW)
  db.prepare(
    `INSERT INTO learning_tasks
      (id, goal_id, title, kind, status, completed_by, completed_at, fail_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('t1', 'g1', '读 README', 'read', 'done', 'manual', NOW, 0, NOW)
  db.prepare(
    `INSERT INTO learning_tasks
      (id, goal_id, title, kind, status, completed_by, completed_at, fail_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('t2', 'g1', '写一个示例', 'lab', 'doing', null, null, 2, NOW)
  db.prepare(
    `INSERT INTO artifacts (id, project_id, type, title, status, verify_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run('a1', 'p1', 'lab', '示例 lab', 'verified', 1, NOW)
  db.prepare(
    `INSERT INTO notes (id, folder, title, content, source_kind, source_ref, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('n1', '', '读书笔记', '内容', null, null, NOW, NOW)
  db.prepare(
    'INSERT INTO runs (id, scenario, tokens_in, tokens_out, started_at) VALUES (?, ?, ?, ?, ?)',
  ).run('r1', 'chat', 120, 80, NOW)

  return db
}

function createService(db) {
  return createReviewService({ getDatabase: () => db, now: () => NOW })
}

test('复盘服务：日报聚合任务、产物、笔记与数据，并幂等覆盖', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db)

  const report = service.daily({ date: '2026-12-24' })
  assert.equal(report.period, 'daily')
  assert.match(report.content, /# 学习日报 · 2026-12-24/)
  assert.match(report.content, /读 README（task:t1）/)
  assert.match(report.content, /示例 lab · verified（artifact:a1）/)
  assert.match(report.content, /读书笔记（note:n1）/)
  assert.match(report.content, /会话运行 1 次 · token 120 \/ 80/)
  assert.equal(report.stats.doneTasks, 1)
  assert.equal(report.stats.artifacts, 1)
  assert.equal(report.stats.notes, 1)
  assert.equal(report.stats.failedTasks, 1)
  assert.match(report.content, /验证失败 2 次/)

  const again = service.daily({ date: '2026-12-24' })
  assert.equal(again.id, report.id, '同一天重复生成应覆盖而不是新增')
  assert.equal(service.list({}).length, 1)
})

test('复盘服务：周报包含目标进度，时间线合并多类事件', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db)

  const weekly = service.weekly({ weekStart: NOW })
  assert.equal(weekly.period, 'weekly')
  assert.match(weekly.content, /# 学习周报/)
  assert.match(weekly.content, /## 目标进度/)
  assert.match(weekly.content, /示例目标：1\/2 完成/)

  const timeline = service.timeline({ from: NOW - 86_400_000, to: NOW + 86_400_000 })
  const types = new Set(timeline.map((event) => event.type))
  assert.ok(types.has('task'))
  assert.ok(types.has('artifact'))
  assert.ok(types.has('note'))
  assert.ok(types.has('run'))
})

test('复盘服务：导出返回文件名与内容，缺失报告给出明确错误', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db)
  const report = service.daily({ date: '2026-12-24' })

  const exported = service.markdown({ reportId: report.id })
  assert.equal(exported.filename, 'daily-2026-12-24.md')
  assert.equal(exported.content, report.content)

  assert.throws(() => service.get({ reportId: 'missing' }), /报告不存在/)
})
