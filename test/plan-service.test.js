import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MIGRATIONS } from '../electron/db/database.js'
import { createPlanService } from '../electron/plan/planService.js'

let DatabaseSync = null
try {
  ;({ DatabaseSync } = await import('node:sqlite'))
} catch {
  DatabaseSync = null
}

const NOW = 1_700_000_000_000
const DAY = 86_400_000

function createDatabase(t) {
  if (!DatabaseSync) {
    t.skip('当前 Node 未提供 node:sqlite，跳过真实 SQLite 校验')
    return null
  }
  const db = new DatabaseSync(':memory:')
  for (const migration of MIGRATIONS) migration.up(db)
  return db
}

function createProjectDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'py-study-plan-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'README.md'), '# 示例项目\n')
  fs.writeFileSync(path.join(dir, 'app.py'), 'print("hi")\n')
  return dir
}

function createService(db, root) {
  return createPlanService({
    getDatabase: () => db,
    project: { getProjectRoot: (projectId) => (projectId === 'p1' ? root : null) },
    fs,
    now: () => NOW,
  })
}

test('计划服务：目标与任务增删改查，状态切换保留手动来源', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db, createProjectDir(t))

  const goal = service.saveGoal({ title: '读懂示例项目', projectId: 'p1', targetDate: NOW + DAY * 7 })
  assert.equal(goal.status, 'active')
  assert.equal(goal.projectId, 'p1')

  const task = service.saveTask({ goalId: goal.id, title: '读 README', kind: 'read', dueAt: NOW + DAY })
  assert.equal(task.status, 'todo')

  const done = service.saveTask({ taskId: task.id, status: 'done' })
  assert.equal(done.status, 'done')
  assert.equal(done.completedBy, 'manual')
  assert.equal(done.completedAt, NOW)

  const undone = service.saveTask({ taskId: task.id, status: 'todo' })
  assert.equal(undone.status, 'todo')
  assert.equal(undone.completedAt, null)

  assert.throws(() => service.saveTask({ goalId: 'missing', title: 'x' }), /学习目标不存在/)

  const paused = service.saveGoal({ goalId: goal.id, status: 'paused' })
  assert.equal(paused.status, 'paused')
  assert.equal(paused.title, '读懂示例项目')
})

test('计划服务：草案不落库，确认后才写入，且再次校验来源', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db, createProjectDir(t))
  const goal = service.saveGoal({ title: '读懂示例项目', projectId: 'p1' })

  const before = service.listTasks({}).length
  const draft = service.generate({ goalId: goal.id })
  assert.ok(draft.tasks.length >= 3)
  assert.equal(draft.mode, 'rule')
  assert.equal(service.listTasks({}).length, before, '生成阶段不应写入任务')

  const result = service.confirm({ goalId: goal.id, tasks: draft.tasks })
  assert.equal(result.created.length, draft.tasks.length)
  assert.equal(service.listTasks({ goalId: goal.id }).length, draft.tasks.length)

  const invalid = service.confirm({
    goalId: goal.id,
    tasks: [{ title: '坏任务', kind: 'read', source: { kind: 'file', path: 'missing.py' } }],
  })
  assert.equal(invalid.created.length, 0)
  assert.match(invalid.warnings[0], /文件不存在/)
})

test('计划服务：来源校验拦截越界路径、缺失文件与未接入资料', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db, createProjectDir(t))

  assert.equal(service.validateSource({ kind: 'file', path: 'README.md' }, 'p1').valid, true)
  assert.equal(service.validateSource({ kind: 'file', path: '../escape.py' }, 'p1').valid, false)
  assert.equal(service.validateSource({ kind: 'file', path: 'missing.py' }, 'p1').valid, false)
  assert.equal(service.validateSource({ kind: 'material', ref: 'm1' }, 'p1').valid, false)
  assert.equal(service.validateSource(null, 'p1').valid, true)
})

test('计划服务：产物验证通过完成任务，验证失败只累加次数', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db, createProjectDir(t))
  const goal = service.saveGoal({ title: '练习项目', projectId: 'p1' })

  const lab = service.saveTask({ goalId: goal.id, title: '写一个示例', kind: 'lab' })
  const verified = service.handleArtifactEvent({
    type: 'verified',
    artifact: { id: 'a1', status: 'verified' },
  })
  assert.equal(verified.updated, true)
  assert.equal(verified.status, 'done')

  const finished = service.listTasks({ goalId: goal.id }).find((task) => task.id === lab.id)
  assert.equal(finished.status, 'done')
  assert.equal(finished.completedBy, 'artifact')
  assert.equal(finished.artifactId, 'a1')

  const lab2 = service.saveTask({ goalId: goal.id, title: '再写一个示例', kind: 'lab' })
  const failed = service.handleArtifactEvent({
    type: 'failed',
    artifact: { id: 'a2', status: 'failed' },
  })
  assert.equal(failed.updated, true)

  const retried = service.listTasks({ goalId: goal.id }).find((task) => task.id === lab2.id)
  assert.equal(retried.status, 'doing')
  assert.equal(retried.failCount, 1)
})

test('计划服务：练习完成回流、看板分组与逾期统计、删除目标保留任务', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db, createProjectDir(t))
  const goal = service.saveGoal({ title: '练习项目', projectId: 'p1' })

  const practice = service.saveTask({
    goalId: goal.id,
    title: '解释入口流程',
    kind: 'practice',
    dueAt: NOW - DAY,
  })
  service.handlePracticeCompleted({ taskId: practice.id, itemId: 'item-1' })
  const finished = service.listTasks({ goalId: goal.id })[0]
  assert.equal(finished.completedBy, 'practice')
  assert.equal(finished.practiceItemId, 'item-1')

  service.saveTask({ goalId: goal.id, title: '逾期任务', kind: 'read', dueAt: NOW - DAY })
  const board = service.board({ from: NOW - DAY * 7, to: NOW + DAY * 7 })
  assert.equal(board.overdue, 1)
  assert.equal(board.goals.length, 1)
  assert.equal(board.goals[0].tasks.length, 2)

  service.removeGoal({ goalId: goal.id, keepTasks: true })
  const kept = service.listTasks({})
  assert.equal(kept.length, 2)
  assert.ok(kept.every((task) => task.goalId === null))
  assert.equal(service.listGoals().length, 0)
})
