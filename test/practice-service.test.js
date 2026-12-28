import test from 'node:test'
import assert from 'node:assert/strict'
import { MIGRATIONS } from '../electron/db/database.js'
import { createPracticeService } from '../electron/practice/practiceService.js'
import { grade } from '../electron/practice/grader.js'
import { nextSchedule, DAY } from '../electron/practice/scheduler.js'
import { computeMastery } from '../electron/practice/mastery.js'

let DatabaseSync = null
try {
  ;({ DatabaseSync } = await import('node:sqlite'))
} catch {
  DatabaseSync = null
}

const NOW = 1_700_000_000_000

function createDatabase(t) {
  if (!DatabaseSync) {
    t.skip('当前 Node 未提供 node:sqlite，跳过真实 SQLite 校验')
    return null
  }
  const db = new DatabaseSync(':memory:')
  for (const migration of MIGRATIONS) migration.up(db)

  db.prepare(
    'INSERT INTO knowledge_pages (id, title, content, hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('k1', '事件循环', '事件循环负责调度任务。', 'h1', NOW, NOW)
  db.prepare(
    'INSERT INTO index_files (id, project_id, path, lang, size, mtime, sha1, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(1, 'p1', 'src/app.py', 'python', 10, NOW, 'sha', NOW)
  db.prepare(
    'INSERT INTO index_symbols (id, file_id, name, kind, start_line, end_line) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(1, 1, 'get_user', 'function', 1, 2)

  return db
}

function createService(db, options = {}) {
  return createPracticeService({
    getDatabase: () => db,
    now: () => NOW,
    ...options,
  })
}

test('判分：单选、填空归一化与未配置执行', async () => {
  const choice = await grade(
    { kind: 'single_choice', answer: { options: ['a', 'b'], correct: 'b' } },
    { value: 'b' },
  )
  assert.equal(choice.correct, true)
  assert.equal(choice.score, 1)

  const fill = await grade(
    { kind: 'fill_blank', answer: { blanks: ['React', 'Hooks'], synonyms: [['react']] } },
    { blanks: [' react ', 'hooks'] },
  )
  assert.equal(fill.correct, true)

  const partial = await grade(
    { kind: 'fill_blank', answer: { blanks: ['React', 'Hooks'] } },
    { blanks: ['react', 'Vue'] },
  )
  assert.equal(partial.correct, false)
  assert.equal(partial.score, 0.5)

  const code = await grade({ kind: 'lab', answer: {} }, { code: 'print(1)' })
  assert.equal(code.unverified, true)
  assert.equal(code.correct, false)

  const executed = await grade(
    { kind: 'lab', answer: {} },
    { code: 'print(1)' },
    { runVerification: async () => ({ ok: true, output: 'ok' }) },
  )
  assert.equal(executed.correct, true)
})

test('调度：答对间隔延长，答错 24 小时内重排', () => {
  const first = nextSchedule(null, true, NOW)
  assert.ok(first.intervalDays >= 1)
  assert.ok(first.dueAt > NOW)

  const longer = nextSchedule(first, true, NOW)
  assert.ok(longer.intervalDays >= first.intervalDays)

  const wrong = nextSchedule(first, false, NOW)
  assert.equal(wrong.lapses, 1)
  assert.ok(wrong.dueAt - NOW <= DAY)
  assert.ok(wrong.stability <= first.stability)

  const capped = nextSchedule({ stability: 1000, difficulty: 1, reps: 10, lapses: 0 }, true, NOW)
  assert.ok(capped.intervalDays <= 180)
})

test('掌握度：三项分解与无记录时的零值', () => {
  const empty = computeMastery({})
  assert.equal(empty.mastery, 0)

  const result = computeMastery({
    attempts: [{ correct: true }, { correct: false }],
    schedules: [{ stability: 30 }],
    verifyAttempts: [{ correct: true }],
  })
  assert.equal(result.accuracy, 0.5)
  assert.equal(result.stability, 1)
  assert.equal(result.verifyRate, 1)
  assert.equal(result.mastery, 0.8)
})

test('练习服务：生成题目、作答判分、调度与掌握度真实可用', async (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db)

  const generated = service.generate({ count: 5, projectId: 'p1' })
  assert.equal(generated.created.length, 2)
  assert.ok(generated.warnings.length >= 1)
  assert.equal(service.list({}).length, 2)

  const choice = generated.created.find((item) => item.kind === 'single_choice')
  const publicChoice = service.get({ itemId: choice.id })
  assert.equal(publicChoice.answer, undefined)
  assert.deepEqual(publicChoice.options, choice.answer.options)

  const correct = await service.answer({
    itemId: choice.id,
    answer: { value: choice.answer.correct },
  })
  assert.equal(correct.correct, true)
  assert.ok(correct.dueAt > NOW)

  const wrong = await service.answer({ itemId: choice.id, answer: { value: '以上都不是' } })
  assert.equal(wrong.correct, false)
  assert.ok(wrong.dueAt - NOW <= DAY)

  const stats = service.stats({})
  assert.equal(stats.overall.attempts, 2)
  assert.ok(stats.overall.mastery > 0)
  assert.ok(stats.groups.length >= 1)
  assert.equal(stats.dueCount, 0)

  const attempts = service.attempts({ itemId: choice.id })
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0].correct, false)
})

test('练习服务：代码题未配置执行时标记未验证且不排期；删除级联', async (t) => {
  const db = createDatabase(t)
  if (!db) return
  const plan = {
    calls: [],
    handlePracticeCompleted(input) {
      this.calls.push(input)
    },
  }
  const service = createService(db, { plan })

  const item = service.save({
    kind: 'lab',
    prompt: '写一个 print',
    answer: { code: 'print(1)' },
    taskId: 't1',
  })
  const result = await service.answer({ itemId: item.id, answer: { code: 'print(1)' } })
  assert.equal(result.unverified, true)
  assert.equal(plan.calls.length, 0)

  const stored = service.list({}).find((entry) => entry.id === item.id)
  assert.equal(stored.schedule?.dueAt ?? null, null)

  service.remove({ itemId: item.id })
  assert.equal(service.list({}).length, 0)
  assert.throws(() => service.attempts({ itemId: item.id }), /题目不存在/)
})

test('练习服务：答对后回流计划任务', async (t) => {
  const db = createDatabase(t)
  if (!db) return
  const plan = {
    calls: [],
    handlePracticeCompleted(input) {
      this.calls.push(input)
    },
  }
  const service = createService(db, { plan })

  const item = service.save({
    kind: 'single_choice',
    prompt: '选一个',
    answer: { options: ['a', 'b'], correct: 'a' },
    taskId: 'task-1',
  })
  await service.answer({ itemId: item.id, answer: { value: 'a' } })
  assert.equal(plan.calls.length, 1)
  assert.equal(plan.calls[0].taskId, 'task-1')
})
