/**
 * 复盘服务（11）：日报、周报、学习时间线与报告导出。
 * 报告数字全部来自原始记录并附引用标识，便于界面下钻；生成幂等（同日覆盖）。
 */

import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { createPlanRepository } from '../plan/repository.js'

const DAY = 86_400_000

function startOfDay(timestamp) {
  const date = new Date(timestamp)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function parseDate(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number)
    return new Date(year, month - 1, day).getTime()
  }
  return startOfDay(Date.now())
}

function formatDate(timestamp) {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function formatClock(timestamp) {
  const date = new Date(timestamp)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   now?: () => number,
 *   createRepository?: (db: any) => any,
 *   logger?: any,
 * }} options
 */
export function createReviewService(options) {
  const { getDatabase, now = () => Date.now() } = options
  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '复盘服务缺少数据库入口')

  const createRepository = options.createRepository ?? ((db) => createPlanRepository(db))
  let repository = null
  let repositoryDb = null

  function repo() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法生成复盘')
    if (!repository || repositoryDb !== db) {
      repository = createRepository(db)
      repositoryDb = db
    }
    return repository
  }

  /** 查询容错：模块未接入（如表尚未创建）时返回空数组，不影响报告生成 */
  function queryRows(db, sql, params) {
    try {
      return db.prepare(sql).all(...params)
    } catch (error) {
      options.logger?.warn?.('复盘查询跳过', { message: error?.message })
      return []
    }
  }

  function queryRow(db, sql, params) {
    try {
      return db.prepare(sql).get(...params) ?? null
    } catch {
      return null
    }
  }

  function collect(startAt, endAt) {
    const db = getDatabase()
    const doneTasks = queryRows(
      db,
      `SELECT id, title, kind, completed_by FROM learning_tasks
       WHERE status = 'done' AND completed_at >= ? AND completed_at <= ?
       ORDER BY completed_at ASC`,
      [startAt, endAt],
    )
    const failedTasks = queryRows(
      db,
      `SELECT id, title, kind, fail_count FROM learning_tasks
       WHERE fail_count > 0 AND status != 'done'
       ORDER BY fail_count DESC LIMIT 10`,
      [],
    )
    const overdueTasks = queryRows(
      db,
      `SELECT id, title, kind, due_at FROM learning_tasks
       WHERE status != 'done' AND due_at IS NOT NULL AND due_at < ?
       ORDER BY due_at ASC LIMIT 10`,
      [endAt],
    )
    const artifacts = queryRows(
      db,
      `SELECT id, type, title, status FROM artifacts
       WHERE created_at >= ? AND created_at <= ? ORDER BY created_at ASC`,
      [startAt, endAt],
    )
    const notes = queryRows(
      db,
      `SELECT id, title FROM notes
       WHERE updated_at >= ? AND updated_at <= ? ORDER BY updated_at ASC`,
      [startAt, endAt],
    )
    const runs = queryRow(
      db,
      `SELECT COUNT(*) AS count, SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out
       FROM runs WHERE started_at >= ? AND started_at <= ?`,
      [startAt, endAt],
    )
    const practice = queryRow(
      db,
      `SELECT COUNT(*) AS total, SUM(correct) AS correct FROM practice_attempts
       WHERE created_at >= ? AND created_at <= ?`,
      [startAt, endAt],
    )
    const goals = repo().listGoals()

    return {
      doneTasks,
      failedTasks,
      overdueTasks,
      artifacts,
      notes,
      runs: {
        count: Number(runs?.count ?? 0),
        tokensIn: Number(runs?.tokens_in ?? 0),
        tokensOut: Number(runs?.tokens_out ?? 0),
      },
      practice: {
        total: Number(practice?.total ?? 0),
        correct: Number(practice?.correct ?? 0),
      },
      goals,
    }
  }

  function buildMarkdown({ period, startAt, endAt, data }) {
    const title = period === 'weekly' ? '学习周报' : '学习日报'
    const lines = [`# ${title} · ${formatDate(startAt)}`, '']
    lines.push(
      `> 区间：${formatDate(startAt)} ${formatClock(startAt)} — ${formatDate(endAt)} ${formatClock(
        endAt,
      )} · 自动生成`,
      '',
    )

    lines.push('## 完成的任务', '')
    if (data.doneTasks.length === 0) lines.push('- 无')
    for (const task of data.doneTasks) {
      lines.push(`- [${task.kind}] ${task.title}（task:${task.id}）`)
    }
    lines.push('')

    lines.push('## 学习产出', '')
    if (data.artifacts.length === 0) lines.push('- 无')
    for (const artifact of data.artifacts) {
      lines.push(`- [${artifact.type}] ${artifact.title || '未命名产物'} · ${artifact.status}（artifact:${artifact.id}）`)
    }
    lines.push('')

    lines.push('## 笔记与沉淀', '')
    if (data.notes.length === 0) lines.push('- 无')
    for (const note of data.notes) {
      lines.push(`- ${note.title || '未命名笔记'}（note:${note.id}）`)
    }
    lines.push('')

    lines.push('## 卡点', '')
    if (data.failedTasks.length === 0 && data.overdueTasks.length === 0) lines.push('- 无')
    for (const task of data.failedTasks) {
      lines.push(`- 验证失败 ${task.fail_count} 次：${task.title}（task:${task.id}）`)
    }
    for (const task of data.overdueTasks) {
      lines.push(`- 已逾期：${task.title}（task:${task.id}）`)
    }
    lines.push('')

    if (period === 'weekly') {
      lines.push('## 目标进度', '')
      if (data.goals.length === 0) lines.push('- 暂无学习目标')
      for (const goal of data.goals) {
        lines.push(
          `- ${goal.title}：${goal.doneCount}/${goal.taskCount} 完成 · 状态 ${goal.status}（goal:${goal.id}）`,
        )
      }
      lines.push('')
    }

    lines.push('## 数据', '')
    lines.push(
      `- 会话运行 ${data.runs.count} 次 · token ${data.runs.tokensIn} / ${data.runs.tokensOut}`,
    )
    lines.push(
      `- 练习 ${data.practice.total} 题 · 正确 ${data.practice.correct} 题`,
    )
    lines.push('')

    return lines.join('\n')
  }

  function saveReport({ period, startAt, endAt, content, stats }) {
    const existing = repo().findReport(period, startAt)
    if (existing) {
      return repo().updateReport({ id: existing.id, endAt, content, stats })
    }
    return repo().insertReport({
      id: randomUUID(),
      period,
      startAt,
      endAt,
      content,
      stats,
      createdAt: now(),
    })
  }

  function build(period, startAt, endAt) {
    const data = collect(startAt, endAt)
    const content = buildMarkdown({ period, startAt, endAt, data })
    const stats = {
      doneTasks: data.doneTasks.length,
      artifacts: data.artifacts.length,
      notes: data.notes.length,
      failedTasks: data.failedTasks.length,
      overdueTasks: data.overdueTasks.length,
      runs: data.runs,
      practice: data.practice,
    }
    return saveReport({ period, startAt, endAt, content, stats })
  }

  function daily(input = {}) {
    const startAt = parseDate(input.date)
    const endAt = startAt + DAY - 1
    return build('daily', startAt, endAt)
  }

  function weekly(input = {}) {
    let startAt = startOfDay(Number.isFinite(input.weekStart) ? input.weekStart : now())
    const weekday = (new Date(startAt).getDay() + 6) % 7
    startAt -= weekday * DAY
    const endAt = startAt + DAY * 7 - 1
    return build('weekly', startAt, endAt)
  }

  function list(input = {}) {
    return repo().listReports(input.limit ?? 30)
  }

  function get(input = {}) {
    if (!input.reportId) throw new AppError(ErrorCodes.REVIEW_INVALID, '未提供报告 ID')
    const report = repo().getReport(input.reportId)
    if (!report) throw new AppError(ErrorCodes.REVIEW_REPORT_NOT_FOUND, '报告不存在')
    return report
  }

  /** 时间线：任务完成、产物、笔记、运行按时间倒序合并 */
  function timeline(input = {}) {
    const db = getDatabase()
    const to = Number.isFinite(input.to) ? input.to : now()
    const from = Number.isFinite(input.from) ? input.from : to - DAY * 14
    const events = []

    for (const task of queryRows(
      db,
      `SELECT id, title, completed_at FROM learning_tasks
       WHERE completed_at >= ? AND completed_at <= ?`,
      [from, to],
    )) {
      events.push({ at: task.completed_at, type: 'task', id: task.id, title: task.title })
    }
    for (const artifact of queryRows(
      db,
      `SELECT id, title, type, created_at FROM artifacts WHERE created_at >= ? AND created_at <= ?`,
      [from, to],
    )) {
      events.push({
        at: artifact.created_at,
        type: 'artifact',
        id: artifact.id,
        title: artifact.title || '未命名产物',
        subtype: artifact.type,
      })
    }
    for (const note of queryRows(
      db,
      `SELECT id, title, updated_at FROM notes WHERE updated_at >= ? AND updated_at <= ?`,
      [from, to],
    )) {
      events.push({ at: note.updated_at, type: 'note', id: note.id, title: note.title || '未命名笔记' })
    }
    for (const run of queryRows(
      db,
      `SELECT id, scenario, started_at FROM runs WHERE started_at >= ? AND started_at <= ?`,
      [from, to],
    )) {
      events.push({ at: run.started_at, type: 'run', id: run.id, title: run.scenario || '对话' })
    }

    return events
      .filter((event) => Number.isFinite(event.at))
      .sort((a, b) => b.at - a.at)
      .slice(0, 200)
  }

  /** 导出用：返回 Markdown 内容，文件写入由 IPC 层负责 */
  function markdown(input = {}) {
    const report = get(input)
    return { reportId: report.id, period: report.period, filename: `${report.period}-${formatDate(report.startAt)}.md`, content: report.content }
  }

  return { daily, weekly, list, get, timeline, markdown }
}
