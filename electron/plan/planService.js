/**
 * 学习计划服务（11）：目标、任务、看板、计划生成与任务回流。
 * 生成阶段只返回草案，人工确认后才写库；回头写库时再次校验来源。
 */

import path from 'node:path'
import fsDefault from 'node:fs'
import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { createPlanRepository } from './repository.js'
import { createRulePlanner } from './generator.js'

export const GOAL_STATUSES = ['active', 'paused', 'completed', 'archived']
export const TASK_STATUSES = ['todo', 'doing', 'done', 'skipped']
export const TASK_KINDS = ['read', 'practice', 'lab', 'review']

const DAY = 86_400_000

function startOfDay(timestamp) {
  const date = new Date(timestamp)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   project?: any,
 *   search?: any,
 *   fs?: typeof fsDefault,
 *   now?: () => number,
 *   planner?: (input: any) => any,
 *   createRepository?: (db: any) => any,
 * }} options
 */
export function createPlanService(options) {
  const {
    getDatabase,
    project = null,
    search = null,
    fs = fsDefault,
    now = () => Date.now(),
    createRepository = (db) => createPlanRepository(db),
  } = options

  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '计划服务缺少数据库入口')

  let repository = null
  let repositoryDb = null
  let knowledgeStmt = null
  let knowledgeStmtDb = null

  const rulePlanner = createRulePlanner({
    getProjectRoot: (projectId) => project?.getProjectRoot?.(projectId ?? null) ?? null,
    fs,
  })
  const planner = options.planner ?? rulePlanner

  function repo() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法读写学习计划')
    if (!repository || repositoryDb !== db) {
      repository = createRepository(db)
      repositoryDb = db
    }
    return repository
  }

  function requireGoal(goalId) {
    if (typeof goalId !== 'string' || goalId.trim() === '') {
      throw new AppError(ErrorCodes.PLAN_GOAL_INVALID, '未提供学习目标')
    }
    const goal = repo().getGoal(goalId)
    if (!goal) throw new AppError(ErrorCodes.PLAN_GOAL_NOT_FOUND, '学习目标不存在')
    return goal
  }

  function requireTask(taskId) {
    const task = repo().getTask(taskId)
    if (!task) throw new AppError(ErrorCodes.PLAN_TASK_NOT_FOUND, '任务不存在')
    return task
  }

  function hasKnowledgePage(pageId) {
    const db = getDatabase()
    if (!db) return false
    if (!knowledgeStmt || knowledgeStmtDb !== db) {
      knowledgeStmt = db.prepare('SELECT id FROM knowledge_pages WHERE id = ?')
      knowledgeStmtDb = db
    }
    return Boolean(knowledgeStmt.get(pageId))
  }

  /** 来源校验：文件必须存在且位于项目内；否则逐项给出可读原因 */
  function validateSource(source, projectId) {
    if (!source) return { valid: true, reason: null }
    const kind = source.kind

    if (kind === 'file') {
      const rel = String(source.path ?? '')
      if (!rel) return { valid: false, reason: '缺少文件路径' }
      if (path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) {
        return { valid: false, reason: `文件路径非法：${rel}` }
      }
      const root = project?.getProjectRoot?.(projectId ?? null) ?? null
      if (!root) return { valid: false, reason: '项目未就绪，无法校验文件来源' }
      const rootPath = path.resolve(root)
      const absPath = path.resolve(rootPath, rel)
      if (absPath !== rootPath && !absPath.startsWith(rootPath + path.sep)) {
        return { valid: false, reason: `文件在项目外：${rel}` }
      }
      if (!fs.existsSync(absPath)) return { valid: false, reason: `文件不存在：${rel}` }
      return { valid: true, reason: null }
    }

    if (kind === 'knowledge') {
      const pageId = source.pageId ?? source.ref
      if (!pageId) return { valid: false, reason: '缺少知识页 ID' }
      if (!hasKnowledgePage(pageId)) return { valid: false, reason: `知识页不存在：${pageId}` }
      return { valid: true, reason: null }
    }

    if (kind === 'symbol') {
      if (!source.name) return { valid: false, reason: '缺少符号名' }
      if (!search?.search) return { valid: true, reason: null }
      const hits = search.search({ projectId, query: source.name, limit: 1 })
      if (!Array.isArray(hits) || hits.length === 0) {
        return { valid: false, reason: `符号未命中：${source.name}` }
      }
      return { valid: true, reason: null }
    }

    if (kind === 'material') {
      return { valid: false, reason: '资料库尚未接入（模块 13），暂不支持资料来源' }
    }

    return { valid: false, reason: `未知来源类型：${String(kind)}` }
  }

  function saveGoal(input = {}) {
    const current = input.goalId ? requireGoal(input.goalId) : null
    const title = String(input.title ?? current?.title ?? '').trim()
    if (!title) throw new AppError(ErrorCodes.PLAN_GOAL_INVALID, '目标标题不能为空')

    const status = GOAL_STATUSES.includes(input.status) ? input.status : current?.status ?? 'active'
    const timestamp = now()
    const targetDate = Number.isFinite(input.targetDate) ? input.targetDate : null

    if (current) {
      return repo().updateGoal({
        ...current,
        title,
        description: String(input.description ?? current.description ?? '').trim(),
        projectId: input.projectId === undefined ? current.projectId : input.projectId || null,
        status,
        targetDate: input.targetDate === undefined ? current.targetDate : targetDate,
        updatedAt: timestamp,
      })
    }

    return repo().insertGoal({
      id: randomUUID(),
      title,
      description: String(input.description ?? '').trim(),
      projectId: input.projectId || null,
      status,
      targetDate,
      createdAt: timestamp,
      updatedAt: timestamp,
    })
  }

  function removeGoal(input = {}) {
    const goal = requireGoal(input.goalId)
    const keepTasks = input.keepTasks === true
    if (keepTasks) repo().detachGoalTasks(goal.id)
    else repo().removeGoalTasks(goal.id)
    repo().removeGoal(goal.id)
    return { removed: true, goalId: goal.id, keptTasks: keepTasks }
  }

  function saveTask(input = {}) {
    const current = input.taskId ? requireTask(input.taskId) : null
    const title = String(input.title ?? current?.title ?? '').trim()
    if (!title) throw new AppError(ErrorCodes.PLAN_TASK_INVALID, '任务标题不能为空')

    const kind = TASK_KINDS.includes(input.kind) ? input.kind : current?.kind ?? 'read'
    const status = TASK_STATUSES.includes(input.status) ? input.status : current?.status ?? 'todo'
    const goalId = input.goalId === undefined ? current?.goalId ?? null : input.goalId
    if (goalId) requireGoal(goalId)

    const timestamp = now()
    if (current) {
      return repo().updateTask({
        ...current,
        goalId,
        title,
        kind,
        status,
        dueAt: input.dueAt === undefined ? current.dueAt : input.dueAt,
        source: input.source === undefined ? current.source : input.source,
        completedBy:
          status === 'done' ? input.completedBy ?? current.completedBy ?? 'manual' : null,
        completedAt: status === 'done' ? current.completedAt ?? timestamp : null,
      })
    }

    return repo().insertTask({
      id: randomUUID(),
      goalId,
      title,
      kind,
      status,
      dueAt: input.dueAt ?? null,
      source: input.source ?? null,
      createdAt: timestamp,
    })
  }

  function removeTask(input = {}) {
    const task = requireTask(input.taskId)
    repo().removeTask(task.id)
    return { removed: true, taskId: task.id }
  }

  function listGoals() {
    return repo().listGoals()
  }

  function listTasks(query = {}) {
    return repo().listTasks(query)
  }

  /** 生成计划草案：不写库，返回可编辑的任务与告警 */
  function generate(input = {}) {
    const goal = requireGoal(input.goalId)
    const planned = planner({ goal })
    const warnings = [...(planned?.warnings ?? [])]
    const tasks = []

    for (const task of planned?.tasks ?? []) {
      const title = String(task?.title ?? '').trim()
      if (!title) {
        warnings.push('已丢弃一个缺少标题的任务')
        continue
      }
      const check = validateSource(task.source ?? null, goal.projectId)
      if (!check.valid) {
        warnings.push(`已丢弃「${title}」：${check.reason}`)
        continue
      }
      tasks.push({
        id: `draft-${randomUUID()}`,
        title,
        kind: TASK_KINDS.includes(task.kind) ? task.kind : 'read',
        dueAt: Number.isFinite(task.dueAt) ? task.dueAt : null,
        source: task.source ?? null,
      })
    }

    return { mode: planned?.mode ?? 'rule', tasks, warnings }
  }

  /** 确认草案：逐项再次校验来源，事务内批量写入 */
  function confirm(input = {}) {
    const goal = requireGoal(input.goalId)
    const drafts = Array.isArray(input.tasks) ? input.tasks : []
    const created = []
    const warnings = []
    const timestamp = now()

    const database = getDatabase()
    if (!database) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用')

    // 显式事务：兼容 better-sqlite3 与 node:sqlite（后者不提供 db.transaction）
    database.exec('BEGIN')
    try {
      for (const draft of drafts) {
        const title = String(draft?.title ?? '').trim()
        if (!title) {
          warnings.push('已跳过一个缺少标题的任务')
          continue
        }
        const check = validateSource(draft.source ?? null, goal.projectId)
        if (!check.valid) {
          warnings.push(`已跳过「${title}」：${check.reason}`)
          continue
        }
        const record = repo().insertTask({
          id: randomUUID(),
          goalId: goal.id,
          title,
          kind: TASK_KINDS.includes(draft.kind) ? draft.kind : 'read',
          status: 'todo',
          dueAt: Number.isFinite(draft.dueAt) ? draft.dueAt : null,
          source: draft.source ?? null,
          createdAt: timestamp,
        })
        created.push(record)
      }
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }

    return { created, warnings }
  }

  /** 看板：按目标分组，含未完成任务与区间内完成任务 */
  function board(input = {}) {
    const from = Number.isFinite(input.from) ? input.from : startOfDay(now())
    const to = Number.isFinite(input.to) ? input.to : from + DAY * 7
    const goals = repo().listGoals()
    const tasks = repo().listBoardTasks(from)
    const grouped = goals.map((goal) => ({
      goal,
      tasks: tasks.filter((task) => task.goalId === goal.id),
    }))
    const unassigned = tasks.filter((task) => !task.goalId)
    const overdue = tasks.filter(
      (task) => task.status !== 'done' && Number.isFinite(task.dueAt) && task.dueAt < now(),
    ).length
    return { from, to, goals: grouped, unassigned, overdue }
  }

  /**
   * 产物事件回流：验证通过则完成候选任务，失败只累加失败次数。
   * 候选任务取最近的 doing/todo 练习类任务，符合"练习—验证—完成"的闭环。
   */
  function handleArtifactEvent(event = {}) {
    const artifact = event.artifact ?? null
    if (!artifact) return { updated: false }

    const current = repo()
    let task = null
    if (artifact.id) {
      task = current.listTasks().find((item) => item.artifactId === artifact.id) ?? null
    }
    if (!task) task = current.findArtifactTask()
    if (!task) return { updated: false }

    if (event.type === 'verified' && artifact.status === 'verified') {
      current.updateTask({
        ...task,
        status: 'done',
        artifactId: artifact.id ?? task.artifactId,
        completedBy: 'artifact',
        completedAt: now(),
      })
      return { updated: true, taskId: task.id, status: 'done' }
    }

    if (event.type === 'failed') {
      current.updateTask({
        ...task,
        status: task.status === 'todo' ? 'doing' : task.status,
        artifactId: artifact.id ?? task.artifactId,
        failCount: task.failCount + 1,
      })
      return { updated: true, taskId: task.id, status: 'doing' }
    }

    return { updated: false }
  }

  function handlePracticeCompleted(input = {}) {
    if (!input.taskId) return { updated: false }
    const task = repo().getTask(input.taskId)
    if (!task || task.status === 'done') return { updated: false }
    repo().updateTask({
      ...task,
      status: 'done',
      practiceItemId: input.itemId ?? task.practiceItemId,
      completedBy: 'practice',
      completedAt: now(),
    })
    return { updated: true, taskId: task.id }
  }

  return {
    listGoals,
    saveGoal,
    removeGoal,
    listTasks,
    saveTask,
    removeTask,
    generate,
    confirm,
    board,
    handleArtifactEvent,
    handlePracticeCompleted,
    validateSource,
  }
}
