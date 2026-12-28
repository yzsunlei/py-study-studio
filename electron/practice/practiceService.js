/**
 * 练习服务（12）：题目生成、作答判分、复习调度、错题与掌握度。
 * 客观题规则判分；代码题以执行验证为准，未配置执行时标记未验证且不污染掌握度。
 */

import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { createPracticeRepository } from './repository.js'
import { createRulePracticeGenerator } from './generator.js'
import { grade } from './grader.js'
import { computeMastery } from './mastery.js'
import { nextSchedule } from './scheduler.js'

export const PRACTICE_KINDS = ['single_choice', 'fill_blank', 'code_completion', 'lab']

function knowledgeKey(item) {
  const source = (item.sources ?? []).find((entry) => entry.kind === 'knowledge')
  if (source?.pageId ?? source?.ref) return `knowledge:${source.pageId ?? source.ref}`
  const symbol = (item.sources ?? []).find((entry) => entry.kind === 'symbol')
  if (symbol?.name) return `symbol:${symbol.name}`
  return '未归类'
}

/** 列表与详情不下发标准答案，避免在作答前暴露答案 */
function publicItem(item) {
  return {
    id: item.id,
    goalId: item.goalId,
    projectId: item.projectId,
    taskId: item.taskId,
    kind: item.kind,
    prompt: item.prompt,
    options: Array.isArray(item.answer?.options) ? item.answer.options : null,
    difficulty: item.difficulty,
    sources: item.sources,
    schedule: item.schedule,
    createdAt: item.createdAt,
  }
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   plan?: any,
 *   now?: () => number,
 *   runVerification?: ((input: any) => Promise<any>) | null,
 *   generator?: ((input: any) => any) | null,
 *   createRepository?: (db: any) => any,
 * }} options
 */
export function createPracticeService(options) {
  const {
    getDatabase,
    plan = null,
    now = () => Date.now(),
    runVerification = null,
    createRepository = (db) => createPracticeRepository(db),
  } = options

  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '练习服务缺少数据库入口')

  let repository = null
  let repositoryDb = null

  const generator =
    options.generator ?? createRulePracticeGenerator({ getDatabase })

  function repo() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法读写练习')
    if (!repository || repositoryDb !== db) {
      repository = createRepository(db)
      repositoryDb = db
    }
    return repository
  }

  function requireItem(itemId) {
    if (typeof itemId !== 'string' || itemId === '') {
      throw new AppError(ErrorCodes.PRACTICE_ITEM_NOT_FOUND, '未提供题目编号')
    }
    const item = repo().getItem(itemId)
    if (!item) throw new AppError(ErrorCodes.PRACTICE_ITEM_NOT_FOUND, '题目不存在或已被删除')
    return item
  }

  function hasKnowledgePage(pageId) {
    const db = getDatabase()
    if (!db) return false
    try {
      return Boolean(db.prepare('SELECT id FROM knowledge_pages WHERE id = ?').get(pageId))
    } catch {
      return false
    }
  }

  function save(input = {}) {
    const current = input.itemId ? requireItem(input.itemId) : null
    const prompt = String(input.prompt ?? current?.prompt ?? '').trim()
    if (!prompt) throw new AppError(ErrorCodes.PRACTICE_ITEM_INVALID, '题干不能为空')
    const kind = PRACTICE_KINDS.includes(input.kind) ? input.kind : current?.kind ?? 'single_choice'
    const answer = input.answer === undefined ? current?.answer ?? {} : input.answer
    if (!answer || typeof answer !== 'object') {
      throw new AppError(ErrorCodes.PRACTICE_ITEM_INVALID, '题目答案格式不正确')
    }

    if (current) {
      return repo().updateItem({
        ...current,
        prompt,
        kind,
        answer,
        explanation:
          input.explanation === undefined ? current.explanation : String(input.explanation ?? ''),
        sources: input.sources === undefined ? current.sources : input.sources,
        goalId: input.goalId === undefined ? current.goalId : input.goalId,
        taskId: input.taskId === undefined ? current.taskId : input.taskId,
      })
    }

    return repo().insertItem({
      id: randomUUID(),
      goalId: input.goalId ?? null,
      projectId: input.projectId ?? null,
      taskId: input.taskId ?? null,
      kind,
      prompt,
      answer,
      explanation: String(input.explanation ?? ''),
      sources: Array.isArray(input.sources) ? input.sources : [],
      difficulty: Number.isFinite(input.difficulty) ? input.difficulty : 1,
      createdAt: now(),
    })
  }

  /** 生成并入库：来源失效的题目直接丢弃，返回告警 */
  function generate(input = {}) {
    const planned = generator({
      goalId: input.goalId ?? null,
      projectId: input.projectId ?? null,
      count: Number.isFinite(input.count) ? Math.min(20, Math.max(1, input.count)) : 5,
      kinds: input.kinds ?? null,
    })
    const created = []
    const warnings = [...(planned?.warnings ?? [])]

    for (const draft of planned?.items ?? []) {
      if (input.kinds && Array.isArray(input.kinds) && !input.kinds.includes(draft.kind)) continue
      const pageSource = (draft.sources ?? []).find((source) => source.kind === 'knowledge')
      if (pageSource && !hasKnowledgePage(pageSource.pageId ?? pageSource.ref)) {
        warnings.push('已丢弃一道来源失效的题目')
        continue
      }
      created.push(
        save({
          goalId: input.goalId ?? null,
          projectId: input.projectId ?? null,
          kind: draft.kind,
          prompt: draft.prompt,
          answer: draft.answer,
          explanation: draft.explanation,
          sources: draft.sources,
        }),
      )
    }

    return { created, warnings }
  }

  /** 作答：判分 → 写作答记录 → 更新调度 → 回流任务 */
  async function answer(input = {}) {
    const item = requireItem(input.itemId)
    if (input.answer === undefined || input.answer === null) {
      throw new AppError(ErrorCodes.PRACTICE_ANSWER_INVALID, '未提供作答内容')
    }

    const graded = await grade(item, input.answer, { runVerification })
    const timestamp = now()
    const attempt = repo().insertAttempt({
      id: randomUUID(),
      itemId: item.id,
      answer: input.answer,
      correct: graded.correct === true,
      score: graded.score ?? 0,
      feedback: graded.feedback ?? '',
      durationMs: Number.isFinite(input.durationMs) ? input.durationMs : null,
      createdAt: timestamp,
    })

    if (graded.unverified === true) {
      return {
        attempt,
        correct: false,
        score: 0,
        feedback: graded.feedback,
        unverified: true,
        dueAt: item.schedule?.dueAt ?? null,
      }
    }

    const existing = repo().getSchedule(item.id) ?? item.schedule
    const scheduled = nextSchedule(existing, graded.correct === true, timestamp)
    repo().upsertSchedule({ itemId: item.id, ...scheduled })

    if (item.taskId) {
      plan?.handlePracticeCompleted?.({ taskId: item.taskId, itemId: item.id })
    }

    return {
      attempt,
      correct: graded.correct === true,
      score: graded.score ?? 0,
      feedback: graded.feedback,
      explanation: item.explanation ?? '',
      unverified: false,
      dueAt: scheduled.dueAt,
      intervalDays: scheduled.intervalDays,
    }
  }

  function remove(input = {}) {
    const item = requireItem(input.itemId)
    repo().removeItem(item.id)
    return { removed: true, itemId: item.id }
  }

  function list(input = {}) {
    return repo()
      .listItems({
        goalId: input.goalId ?? null,
        due: input.due === true,
        weak: input.weak === true,
        now: now(),
        limit: input.limit ?? 100,
      })
      .map(publicItem)
  }

  function get(input = {}) {
    return publicItem(requireItem(input.itemId))
  }

  function attempts(input = {}) {
    const item = requireItem(input.itemId)
    return repo().listAttempts(item.id, input.limit ?? 20)
  }

  /** 掌握度按知识点聚合，返回可解释的三项分解 */
  function stats(input = {}) {
    const items = repo().listItems({ goalId: input.goalId ?? null, limit: 500 })
    const attempts = repo().listRecentAttempts(1000)
    const schedules = repo().listSchedules()
    const itemIds = new Set(items.map((item) => item.id))

    const groups = new Map()
    for (const item of items) {
      const key = knowledgeKey(item)
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(item)
    }

    const result = []
    for (const [key, groupItems] of groups.entries()) {
      const ids = new Set(groupItems.map((item) => item.id))
      const groupAttempts = attempts.filter((attempt) => ids.has(attempt.itemId))
      const groupVerify = groupAttempts.filter((attempt) => {
        const item = groupItems.find((entry) => entry.id === attempt.itemId)
        return item?.kind === 'code_completion' || item?.kind === 'lab'
      })
      const groupSchedules = schedules.filter((schedule) => ids.has(schedule.itemId))
      result.push({
        key,
        itemCount: groupItems.length,
        ...computeMastery({
          attempts: groupAttempts,
          schedules: groupSchedules,
          verifyAttempts: groupVerify,
        }),
      })
    }

    const allAttempts = attempts.filter((attempt) => itemIds.has(attempt.itemId))
    const allVerify = allAttempts.filter((attempt) => {
      const item = items.find((entry) => entry.id === attempt.itemId)
      return item?.kind === 'code_completion' || item?.kind === 'lab'
    })
    const overall = computeMastery({
      attempts: allAttempts,
      schedules: schedules.filter((schedule) => itemIds.has(schedule.itemId)),
      verifyAttempts: allVerify,
    })

    return {
      groups: result.sort((a, b) => b.mastery - a.mastery),
      overall,
      dueCount: items.filter((item) => Number.isFinite(item.schedule?.dueAt) && item.schedule.dueAt <= now()).length,
    }
  }

  return { list, get, save, remove, generate, answer, attempts, stats }
}
