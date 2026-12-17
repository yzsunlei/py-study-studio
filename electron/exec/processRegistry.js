import fsDefault from 'node:fs'
import pathDefault from 'node:path'
import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'

/**
 * 进程注册表：状态机校验 + 环形输出缓冲 + 全量日志落盘 + SQLite 持久化。
 * 数据库不可用时自动退化为纯内存模式，执行能力不受影响。
 */

export const PROCESS_STATUSES = [
  'queued',
  'policy_check',
  'awaiting_approval',
  'spawning',
  'running',
  'done',
  'stopped',
  'timed_out',
  'rejected',
  'orphaned',
]

export const TERMINAL_STATUSES = new Set(['done', 'stopped', 'timed_out', 'rejected', 'orphaned'])

/** 状态机白名单：非法迁移一律拒绝 */
const TRANSITIONS = {
  queued: ['policy_check', 'rejected'],
  policy_check: ['awaiting_approval', 'spawning', 'rejected'],
  awaiting_approval: ['spawning', 'rejected'],
  spawning: ['running', 'done', 'stopped', 'timed_out'],
  running: ['done', 'stopped', 'timed_out', 'orphaned'],
  done: [],
  stopped: [],
  timed_out: [],
  rejected: [],
  orphaned: ['stopped', 'done'],
}

const COLUMNS = [
  'id',
  'run_id',
  'project_id',
  'cmd',
  'args_json',
  'cwd',
  'kind',
  'pid',
  'status',
  'exit_code',
  'port',
  'started_at',
  'ended_at',
  'log_path',
  'error_code',
  'error_message',
]

const FIELD_MAP = {
  id: 'id',
  runId: 'run_id',
  projectId: 'project_id',
  cmd: 'cmd',
  argsJson: 'args_json',
  cwd: 'cwd',
  kind: 'kind',
  pid: 'pid',
  status: 'status',
  exitCode: 'exit_code',
  port: 'port',
  startedAt: 'started_at',
  endedAt: 'ended_at',
  logPath: 'log_path',
  errorCode: 'error_code',
  errorMessage: 'error_message',
}

export function canTransition(from, to) {
  if (!PROCESS_STATUSES.includes(from) || !PROCESS_STATUSES.includes(to)) return false
  return (TRANSITIONS[from] ?? []).includes(to)
}

function rowToRecord(row) {
  if (!row) return null
  return {
    id: row.id,
    runId: row.run_id ?? null,
    projectId: row.project_id ?? null,
    cmd: row.cmd ?? '',
    argsJson: row.args_json ?? '[]',
    cwd: row.cwd ?? '.',
    kind: row.kind ?? 'build',
    pid: row.pid ?? null,
    status: row.status,
    exitCode: row.exit_code ?? null,
    port: row.port ?? null,
    startedAt: row.started_at ?? null,
    endedAt: row.ended_at ?? null,
    logPath: row.log_path ?? null,
    errorCode: row.error_code ?? null,
    errorMessage: row.error_message ?? null,
  }
}

function recordToArgs(record) {
  return COLUMNS.map((column) => {
    const key = Object.keys(FIELD_MAP).find((field) => FIELD_MAP[field] === column)
    return record[key] ?? null
  })
}

/**
 * @param {{
 *   getDatabase?: () => any,
 *   getLogDir?: () => string|null,
 *   logger?: { warn: Function, info: Function }|null,
 *   now?: () => number,
 *   ringLimit?: number,
 *   fs?: typeof fsDefault,
 *   path?: typeof pathDefault,
 *   idFactory?: () => string,
 * }} [options]
 */
export function createProcessRegistry(options = {}) {
  const {
    getDatabase = () => null,
    getLogDir = () => null,
    logger = null,
    now = () => Date.now(),
    ringLimit = 2000,
    fs = fsDefault,
    path = pathDefault,
    idFactory = () => randomUUID(),
  } = options

  /** @type {Map<string, Record<string, any>>} */
  const memory = new Map()
  /** @type {Map<string, { lines: Record<string, any>[], partial: Record<string, string>, total: number, dropped: number }>} */
  const buffers = new Map()

  function db() {
    try {
      return getDatabase() ?? null
    } catch {
      return null
    }
  }

  function persist(record) {
    const database = db()
    if (!database) return
    try {
      database
        .prepare(
          `INSERT OR REPLACE INTO processes (${COLUMNS.join(', ')})
           VALUES (${COLUMNS.map(() => '?').join(', ')})`,
        )
        .run(...recordToArgs(record))
    } catch (error) {
      logger?.warn('进程记录写入失败', { message: error?.message })
    }
  }

  function bufferOf(id) {
    let buffer = buffers.get(id)
    if (!buffer) {
      buffer = { lines: [], partial: { stdout: '', stderr: '' }, total: 0, dropped: 0 }
      buffers.set(id, buffer)
    }
    return buffer
  }

  /**
   * @param {Record<string, any>} input
   */
  function create(input = {}) {
    const id = typeof input.id === 'string' && input.id !== '' ? input.id : idFactory()
    const logDir = getLogDir()
    const logPath = logDir ? path.join(logDir, `${id}.log`) : null

    if (logPath) {
      try {
        fs.mkdirSync(logDir, { recursive: true })
        fs.writeFileSync(logPath, '', { flag: 'a' })
      } catch (error) {
        logger?.warn('进程日志创建失败', { message: error?.message })
      }
    }

    const record = {
      id,
      runId: input.runId ?? null,
      projectId: input.projectId ?? null,
      cmd: String(input.cmd ?? input.command ?? ''),
      argsJson: JSON.stringify(input.args ?? []),
      cwd: String(input.cwd ?? '.'),
      kind: input.kind ?? 'build',
      pid: input.pid ?? null,
      status: input.status ?? 'queued',
      exitCode: null,
      port: null,
      startedAt: input.startedAt ?? now(),
      endedAt: null,
      logPath,
      errorCode: null,
      errorMessage: null,
    }

    memory.set(id, record)
    bufferOf(id)
    persist(record)
    return record
  }

  function get(id) {
    if (memory.has(id)) return memory.get(id) ?? null
    const database = db()
    if (!database) return null
    try {
      const row = database.prepare('SELECT * FROM processes WHERE id = ?').get(id)
      return rowToRecord(row)
    } catch {
      return null
    }
  }

  function list(query = {}) {
    const { projectId = null, activeOnly = false, limit = 50, status = null } = query
    const database = db()

    if (database) {
      try {
        const clauses = []
        const params = []
        if (projectId) {
          clauses.push('project_id = ?')
          params.push(projectId)
        }
        if (status) {
          clauses.push('status = ?')
          params.push(status)
        } else if (activeOnly) {
          clauses.push(`status NOT IN (${[...TERMINAL_STATUSES].map(() => '?').join(', ')})`)
          params.push(...TERMINAL_STATUSES)
        }
        const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
        const rows = database
          .prepare(`SELECT * FROM processes ${where} ORDER BY started_at DESC LIMIT ?`)
          .all(...params, Math.max(1, Math.min(Number(limit) || 50, 500)))
        const records = rows.map(rowToRecord)
        // 数据库写入失败的记录仍在内存里，一并合并返回
        const seen = new Set(records.map((record) => record.id))
        for (const record of memory.values()) {
          if (seen.has(record.id)) continue
          if (projectId && record.projectId !== projectId) continue
          if (status && record.status !== status) continue
          if (!status && activeOnly && TERMINAL_STATUSES.has(record.status)) continue
          records.push(record)
        }
        return records
          .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
          .slice(0, Math.max(1, Math.min(Number(limit) || 50, 500)))
      } catch (error) {
        logger?.warn('进程列表查询失败', { message: error?.message })
      }
    }

    let records = [...memory.values()]
    if (projectId) records = records.filter((record) => record.projectId === projectId)
    if (status) records = records.filter((record) => record.status === status)
    else if (activeOnly) records = records.filter((record) => !TERMINAL_STATUSES.has(record.status))
    return records.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)).slice(0, limit)
  }

  /**
   * 状态迁移：非法迁移抛 EXEC_STATE_INVALID
   * @param {string} id
   * @param {string} next
   * @param {Record<string, any>} [patch]
   */
  function transition(id, next, patch = {}) {
    const record = get(id)
    if (!record) throw new AppError(ErrorCodes.EXEC_NOT_FOUND, '进程记录不存在')
    if (!canTransition(record.status, next)) {
      throw new AppError(
        ErrorCodes.EXEC_STATE_INVALID,
        `非法的状态迁移：${record.status} → ${next}`,
        { from: record.status, to: next },
      )
    }

    return update(id, { ...patch, status: next })
  }

  /**
   * 更新非状态字段或已知合法状态
   * @param {string} id
   * @param {Record<string, any>} patch
   */
  function update(id, patch = {}) {
    const record = get(id)
    if (!record) throw new AppError(ErrorCodes.EXEC_NOT_FOUND, '进程记录不存在')

    const next = { ...record }
    for (const [key, value] of Object.entries(patch)) {
      if (!(key in FIELD_MAP) || key === 'id') continue
      next[key] = value
    }
    if (TERMINAL_STATUSES.has(next.status) && next.endedAt == null) next.endedAt = now()

    memory.set(id, next)
    persist(next)
    return next
  }

  /** 追加输出：全量写日志 + 环形内存缓冲 */
  function appendOutput(id, stream, chunk) {
    const text = typeof chunk === 'string' ? chunk : String(chunk ?? '')
    if (text === '') return

    const record = get(id)
    if (record?.logPath) {
      try {
        fs.appendFileSync(record.logPath, text, 'utf8')
      } catch (error) {
        logger?.warn('进程日志写入失败', { message: error?.message })
      }
    }

    const buffer = bufferOf(id)
    const label = stream === 'stderr' ? 'stderr' : 'stdout'
    const parts = `${buffer.partial[label] ?? ''}${text}`.split(/\r?\n/)
    buffer.partial[label] = parts.pop() ?? ''

    for (const line of parts) {
      buffer.lines.push({ stream: label, text: line })
      buffer.total += 1
    }

    // 长时间无换行的进度输出也不能无限增长
    if (buffer.partial[label].length > 4096) {
      buffer.lines.push({ stream: label, text: buffer.partial[label].slice(0, 4096) })
      buffer.partial[label] = ''
      buffer.total += 1
    }

    if (buffer.lines.length > ringLimit) {
      const drop = buffer.lines.length - ringLimit
      buffer.lines.splice(0, drop)
      buffer.dropped += drop
    }
  }

  function recentOutput(id) {
    const buffer = bufferOf(id)
    return {
      lines: buffer.lines.map((line) => ({ ...line })),
      total: buffer.total,
      dropped: buffer.dropped,
    }
  }

  /**
   * 读取全量日志（支持负 offset 取尾部）
   * @param {string} id
   * @param {{ offset?: number, limit?: number }} [query]
   */
  function readLog(id, query = {}) {
    const record = get(id)
    if (!record) throw new AppError(ErrorCodes.EXEC_NOT_FOUND, '进程记录不存在')

    const limit = Math.max(1, Math.min(Number(query.limit) || 500, ringLimit))
    const offset = Number(query.offset) || 0

    let text = null
    if (record.logPath) {
      try {
        text = fs.readFileSync(record.logPath, 'utf8')
      } catch {
        text = null
      }
    }

    if (text == null) {
      const recent = recentOutput(id)
      const start = offset < 0 ? Math.max(0, recent.lines.length + offset) : Math.min(offset, recent.lines.length)
      return {
        lines: recent.lines.slice(start, start + limit),
        total: recent.lines.length,
        source: 'memory',
        dropped: recent.dropped,
      }
    }

    const lines = text.split(/\r?\n/)
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
    const start = offset < 0 ? Math.max(0, lines.length + offset) : Math.min(offset, lines.length)
    return {
      lines: lines.slice(start, start + limit).map((line) => ({ stream: 'stdout', text: line })),
      total: lines.length,
      source: 'log',
      dropped: 0,
    }
  }

  /** 启动时把上次会话未结束的记录标为 orphaned */
  function markOrphaned() {
    const endedAt = now()
    let changed = 0
    const database = db()

    if (database) {
      try {
        const placeholders = [...TERMINAL_STATUSES].map(() => '?').join(', ')
        const info = database
          .prepare(`UPDATE processes SET status = 'orphaned', ended_at = ? WHERE status NOT IN (${placeholders})`)
          .run(endedAt, ...TERMINAL_STATUSES)
        changed += info?.changes ?? 0
      } catch (error) {
        logger?.warn('遗留进程标记失败', { message: error?.message })
      }
    }

    for (const record of memory.values()) {
      if (TERMINAL_STATUSES.has(record.status)) continue
      record.status = 'orphaned'
      record.endedAt = endedAt
      if (!database) changed += 1
    }

    if (changed > 0) logger?.warn('检测到上次会话遗留进程', { count: changed })
    return changed
  }

  function remove(id) {
    memory.delete(id)
    buffers.delete(id)
    const database = db()
    if (!database) return true
    try {
      database.prepare('DELETE FROM processes WHERE id = ?').run(id)
    } catch (error) {
      logger?.warn('进程记录删除失败', { message: error?.message })
    }
    return true
  }

  return {
    create,
    get,
    list,
    update,
    transition,
    appendOutput,
    recentOutput,
    readLog,
    markOrphaned,
    remove,
  }
}
