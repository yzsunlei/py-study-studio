/**
 * 记忆服务（14）：受控写入、来源可追溯、可清空，并提供带预算的注入裁剪。
 * 只存本地数据库；敏感内容在写入前被拒绝。
 */

import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'

export const MEMORY_KINDS = ['fact', 'preference', 'summary']

const SENSITIVE_PATTERN = /(api[_-]?key|secret|password|passwd|token|sk-[a-z0-9]{10,})/i
const MIN_LENGTH = 8
const MAX_LENGTH = 500
const DAY = 86_400_000

function parseJson(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function toEntry(row) {
  if (!row) return null
  return {
    id: row.id,
    scope: row.scope ?? null,
    kind: row.kind,
    content: row.content,
    source: parseJson(row.source_json, null),
    confidence: row.confidence ?? 0.5,
    status: row.status ?? 'active',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function estimateTokens(text) {
  return Math.ceil(String(text ?? '').length / 2)
}

/**
 * @param {{ getDatabase: () => any, now?: () => number }} options
 */
export function createMemoryService(options) {
  const { getDatabase, now = () => Date.now() } = options
  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '记忆服务缺少数据库入口')

  let statements = null
  let statementsDb = null

  function stmt() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法读写记忆')
    if (!statements || statementsDb !== db) {
      statements = {
        insert: db.prepare(`
          INSERT INTO memory_entries
            (id, scope, kind, content, source_json, confidence, status, created_at, updated_at)
          VALUES
            (@id, @scope, @kind, @content, @source_json, @confidence, @status, @created_at, @updated_at)
        `),
        update: db.prepare(`
          UPDATE memory_entries
          SET scope = @scope, kind = @kind, content = @content, source_json = @source_json,
              confidence = @confidence, status = @status, updated_at = @updated_at
          WHERE id = @id
        `),
        get: db.prepare('SELECT * FROM memory_entries WHERE id = @id'),
        list: db.prepare(`
          SELECT * FROM memory_entries
          WHERE (@kind IS NULL OR kind = @kind) AND (@status IS NULL OR status = @status)
          ORDER BY updated_at DESC LIMIT @limit
        `),
        findActive: db.prepare(
          "SELECT * FROM memory_entries WHERE status = 'active' ORDER BY updated_at DESC LIMIT 500",
        ),
        duplicate: db.prepare(
          "SELECT * FROM memory_entries WHERE content = @content AND status = 'active' LIMIT 1",
        ),
        remove: db.prepare('DELETE FROM memory_entries WHERE id = @id'),
        clear: db.prepare('DELETE FROM memory_entries'),
        clearProfile: db.prepare('DELETE FROM learner_profile'),
      }
      statementsDb = db
    }
    return statements
  }

  function assertContent(content) {
    const text = String(content ?? '').trim()
    if (text.length < MIN_LENGTH) {
      throw new AppError(ErrorCodes.MEMORY_INVALID, `记忆内容太短（至少 ${MIN_LENGTH} 个字符）`)
    }
    if (text.length > MAX_LENGTH) {
      throw new AppError(ErrorCodes.MEMORY_INVALID, `记忆内容太长（最多 ${MAX_LENGTH} 个字符）`)
    }
    if (SENSITIVE_PATTERN.test(text)) {
      throw new AppError(ErrorCodes.MEMORY_INVALID, '记忆内容疑似包含密钥或口令，已拒绝写入')
    }
    return text
  }

  function list(input = {}) {
    return stmt()
      .list
      .all({
        kind: input.kind ?? null,
        status: input.status ?? null,
        limit: input.limit ?? 200,
      })
      .map(toEntry)
  }

  function save(input = {}) {
    const content = assertContent(input.content)
    const kind = MEMORY_KINDS.includes(input.kind) ? input.kind : 'fact'
    const timestamp = now()

    if (input.memoryId) {
      const current = stmt().get.get({ id: input.memoryId })
      if (!current) throw new AppError(ErrorCodes.MEMORY_NOT_FOUND, '记忆不存在')
      stmt().update.run({
        id: input.memoryId,
        scope: input.scope ?? current.scope ?? null,
        kind,
        content,
        source_json: JSON.stringify(input.source ?? parseJson(current.source_json, null)),
        confidence: Number.isFinite(input.confidence) ? input.confidence : current.confidence,
        status: input.status ?? current.status,
        updated_at: timestamp,
      })
      return toEntry(stmt().get.get({ id: input.memoryId }))
    }

    const duplicate = stmt().duplicate.get({ content })
    if (duplicate) return toEntry(duplicate)

    const id = randomUUID()
    stmt().insert.run({
      id,
      scope: input.scope ?? null,
      kind,
      content,
      source_json: JSON.stringify(input.source ?? null),
      confidence: Number.isFinite(input.confidence) ? input.confidence : 0.5,
      status: input.status ?? 'active',
      created_at: timestamp,
      updated_at: timestamp,
    })
    return toEntry(stmt().get.get({ id }))
  }

  /** 自动写入入口：过滤后以较低置信度落库，失败返回 null 而不打断主流程 */
  function remember(input = {}) {
    try {
      return save({ ...input, confidence: input.confidence ?? 0.4 })
    } catch {
      return null
    }
  }

  function remove(input = {}) {
    if (!input.memoryId) throw new AppError(ErrorCodes.MEMORY_INVALID, '未提供记忆编号')
    const current = stmt().get.get({ id: input.memoryId })
    if (!current) throw new AppError(ErrorCodes.MEMORY_NOT_FOUND, '记忆不存在')
    stmt().remove.run({ id: input.memoryId })
    return { removed: true, memoryId: input.memoryId }
  }

  function clear() {
    stmt().clear.run()
    stmt().clearProfile.run()
    return { cleared: true }
  }

  /**
   * 注入裁剪：相关性 + 置信度 + 时间衰减排序，超出 token 预算丢弃低分条目。
   */
  function selectForPrompt(input = {}) {
    const budgetTokens = Number.isFinite(input.budgetTokens) ? input.budgetTokens : 400
    const query = String(input.query ?? '').toLowerCase()
    const timestamp = now()
    const entries = stmt().findActive.all().map(toEntry)

    const scored = entries.map((entry) => {
      const relevance = query && entry.content.toLowerCase().includes(query) ? 1 : 0
      const age = timestamp - (entry.updatedAt ?? timestamp)
      const decay = age < DAY * 7 ? 1 : age < DAY * 30 ? 0.7 : 0.5
      return { entry, score: (0.6 * entry.confidence + 0.4 * relevance) * decay }
    })

    scored.sort((left, right) => right.score - left.score)
    const selected = []
    let usedTokens = 0
    for (const item of scored) {
      const cost = estimateTokens(item.entry.content)
      if (usedTokens + cost > budgetTokens) continue
      selected.push(item.entry)
      usedTokens += cost
    }
    return { entries: selected, usedTokens }
  }

  return { list, save, remember, remove, clear, selectForPrompt }
}
