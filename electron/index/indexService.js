/**
 * 索引服务：对外的唯一入口（IPC、07 的 search_code / symbol_lookup、项目页都从这里取）。
 * 负责：索引任务排队（禁止并发）、状态流转、进度事件、检索与符号定位。
 */

import fsDefault from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { createIndexRepository } from '../db/repositories/IndexRepository.js'
import { createIndexer } from './indexer.js'
import { createSourceParser } from './parser.js'
import {
  buildMatcher,
  findHitLine,
  normalizeLang,
  parseQuery,
  selectSymbolAtLine,
  sliceSnippet,
} from '../search/query.js'

const MAX_LIMIT = 50
const DEFAULT_LIMIT = 10
/** 符号定位时片段半径更小，避免一次返回过多正文 */
const SYMBOL_SNIPPET_RADIUS = 8

function clampLimit(value) {
  const number = Number.isFinite(value) ? Math.floor(value) : DEFAULT_LIMIT
  return Math.max(1, Math.min(number, MAX_LIMIT))
}

function likePrefix(prefix) {
  return prefix ? `${prefix}%` : null
}

function scoreOf(row) {
  if (typeof row.score !== 'number') return 0.5
  // bm25 越小越相关，转成「越大越相关」的正数
  return Number((-row.score + 0.000001).toFixed(6))
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   logger?: any,
 *   project?: any,
 *   emit?: (channel: string, payload: Record<string, any>) => void,
 *   fs?: typeof fsDefault,
 *   parser?: ReturnType<typeof createSourceParser>,
 *   indexer?: ReturnType<typeof createIndexer>,
 *   createRepository?: (db: any) => any,
 *   now?: () => number,
 * }} options
 */
export function createIndexService(options) {
  const {
    getDatabase,
    logger = null,
    project = null,
    emit = () => {},
    fs = fsDefault,
    parser = createSourceParser(),
    createRepository = (db) => createIndexRepository(db),
    now = () => Date.now(),
  } = options

  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '索引服务缺少数据库入口')

  const indexer =
    options.indexer ??
    createIndexer({
      getDatabase,
      logger,
      parser,
      fs,
      now,
      emitProgress: (payload) => forwardProgress(payload),
    })

  /** 待执行队列：同一项目只排一次，执行严格串行 */
  const queue = []
  const queued = new Set()
  const cancelled = new Set()
  const progress = new Map()
  const errors = new Map()
  const lastResults = new Map()

  let running = false
  let currentProjectId = null
  let disposed = false
  /** 空闲等待者：whenIdle 用，退出与测试都依赖它 */
  const idleWaiters = []

  let repository = null
  let repositoryDb = null

  function repo() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法查询索引')
    if (!repository || repositoryDb !== db) {
      repository = createRepository(db)
      repositoryDb = db
    }
    return repository
  }

  function repoOrNull() {
    try {
      return repo()
    } catch {
      return null
    }
  }

  function resolveProjectId(projectId) {
    if (typeof projectId === 'string' && projectId !== '') return projectId
    try {
      const current = project?.currentProject?.()
      if (current?.id) return current.id
    } catch {
      // 项目服务未就绪时按无项目处理
    }
    try {
      return project?.status?.().currentProjectId ?? null
    } catch {
      return null
    }
  }

  function projectRecord(projectId) {
    try {
      return project?.status?.().projects.find((item) => item.id === projectId) ?? null
    } catch {
      return null
    }
  }

  function setStatus(projectId, status) {
    try {
      project?.setIndexStatus?.(projectId, status)
    } catch (error) {
      logger?.warn('索引状态写入失败', { projectId, status, message: error?.message })
    }
  }

  function recordProgress(payload) {
    progress.set(payload.projectId, payload)
  }

  /** 索引器与服务的进度都从这里出：先记到内存，再广播给渲染层 */
  function forwardProgress(payload) {
    recordProgress(payload)
    emit('index:progress', payload)
  }

  /**
   * 排队索引：返回 jobId；同一项目重复请求只排一次
   * @param {{ projectId?: string|null, reason?: string, force?: boolean }} [input]
   */
  function schedule(input = {}) {
    const projectId = resolveProjectId(input.projectId)
    if (!projectId) {
      throw new AppError(ErrorCodes.NO_PROJECT_CONTEXT, '当前没有项目，无法建立索引')
    }
    const root = project?.getProjectRoot?.(projectId) ?? null
    if (!root) {
      throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '项目目录不可访问，无法建立索引')
    }
    if (disposed) {
      throw new AppError(ErrorCodes.INTERNAL_ERROR, '索引服务已停止')
    }

    if (queued.has(projectId)) {
      return { projectId, jobId: null, queued: true, status: 'queued' }
    }

    const job = {
      projectId,
      jobId: randomUUID(),
      force: input.force === true,
      reason: input.reason ?? 'manual',
    }
    queue.push(job)
    queued.add(projectId)
    cancelled.delete(projectId)

    logger?.info('索引任务已排队', { projectId, reason: job.reason, force: job.force })
    void drain()

    return { projectId, jobId: job.jobId, queued: true, status: 'queued' }
  }

  async function drain() {
    if (running || disposed) return
    running = true
    try {
      while (queue.length > 0 && !disposed) {
        const job = queue.shift()
        queued.delete(job.projectId)

        if (cancelled.has(job.projectId)) {
          cancelled.delete(job.projectId)
          continue
        }

        const root = project?.getProjectRoot?.(job.projectId) ?? null
        if (!root) {
          setStatus(job.projectId, 'failed')
          errors.set(job.projectId, {
            code: ErrorCodes.PROJECT_NOT_FOUND,
            message: '项目目录不可访问，索引已停止',
          })
          forwardProgress({ projectId: job.projectId, done: 0, total: 0, phase: 'failed' })
          continue
        }

        currentProjectId = job.projectId
        setStatus(job.projectId, 'indexing')
        forwardProgress({ projectId: job.projectId, done: 0, total: 0, phase: 'walk' })

        let result
        try {
          result = await indexer.indexProject({
            projectId: job.projectId,
            rootPath: root,
            force: job.force,
          })
        } catch (error) {
          result = {
            status: 'failed',
            files: 0,
            symbols: 0,
            edges: 0,
            error: { code: ErrorCodes.INDEX_FAILED, message: error?.message ?? '索引失败' },
          }
        }

        lastResults.set(job.projectId, result)

        if (result.status === 'ready') {
          setStatus(job.projectId, 'ready')
          errors.delete(job.projectId)
          recordProgress({
            projectId: job.projectId,
            done: result.files,
            total: result.files,
            phase: 'ready',
          })
        } else {
          setStatus(job.projectId, 'failed')
          errors.set(job.projectId, result.error ?? { code: ErrorCodes.INDEX_FAILED, message: '索引失败' })
          forwardProgress({ projectId: job.projectId, done: 0, total: 0, phase: 'failed' })
        }

        currentProjectId = null
      }
    } finally {
      running = false
      currentProjectId = null
      while (idleWaiters.length > 0) {
        const resolve = idleWaiters.shift()
        resolve()
      }
    }
  }

  /** 等待当前队列清空（含正在执行的任务） */
  function whenIdle() {
    if (!running && queue.length === 0) return Promise.resolve()
    return new Promise((resolve) => idleWaiters.push(resolve))
  }

  /**
   * 索引状态与统计
   * @param {{ projectId?: string|null }} [input]
   */
  function status(input = {}) {
    const projectId = resolveProjectId(input.projectId)
    const engine = parser.engine

    if (!projectId) {
      return {
        projectId: null,
        status: 'idle',
        files: 0,
        symbols: 0,
        edges: 0,
        lastIndexedAt: null,
        engine,
        fts: false,
        degraded: engine !== 'tree-sitter',
        progress: null,
        error: null,
        running: false,
        queued: false,
      }
    }

    const record = projectRecord(projectId)
    const store = repoOrNull()
    const counts = store?.counts
      ? store.counts(projectId)
      : { files: 0, symbols: 0, edges: 0, lastIndexedAt: null }

    return {
      projectId,
      status: record?.indexStatus ?? 'idle',
      files: counts.files,
      symbols: counts.symbols,
      edges: counts.edges,
      lastIndexedAt: counts.lastIndexedAt ?? null,
      engine,
      fts: Boolean(store?.fts),
      degraded: engine !== 'tree-sitter' || !store?.fts,
      progress: progress.get(projectId) ?? null,
      error: errors.get(projectId) ?? null,
      running: running && currentProjectId === projectId,
      queued: queued.has(projectId),
    }
  }

  /** 重建索引（用户主动触发，强制重读文件） */
  function reindex(input = {}) {
    const projectId = resolveProjectId(input.projectId)
    if (!projectId) {
      throw new AppError(ErrorCodes.NO_PROJECT_CONTEXT, '当前没有项目，无法重建索引')
    }
    return schedule({ projectId, reason: 'reindex', force: true })
  }

  function ensureReady(projectId) {
    const record = projectRecord(projectId)
    if (!record) throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '项目记录不存在')
    if (record.indexStatus !== 'ready') {
      throw new AppError(
        ErrorCodes.INDEX_NOT_READY,
        record.indexStatus === 'indexing' ? '索引正在进行中，请稍后再检索' : '代码索引尚未就绪，请先建立索引',
      )
    }
    const root = project?.getProjectRoot?.(projectId) ?? null
    if (!root) throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '项目目录不可访问')
    return root
  }

  function readContent(root, relPath) {
    try {
      return fs.readFileSync(path.join(root, relPath), 'utf8')
    } catch {
      return ''
    }
  }

  function buildHit({ store, root, row, terms, fuzzy }) {
    const content = readContent(root, row.path)
    const hit = findHitLine(content, terms)
    const symbol = selectSymbolAtLine(store.symbolsForFile(row.file_id), hit.line)
    const slice = sliceSnippet({ content, hitLine: hit.line })

    return {
      path: row.path,
      startLine: slice.startLine,
      endLine: slice.endLine,
      line: hit.line,
      symbol: symbol?.name ?? null,
      kind: symbol?.kind ?? null,
      lang: row.lang ?? null,
      snippet: slice.snippet,
      score: scoreOf(row),
      fuzzy,
    }
  }

  /**
   * 代码检索：AND 优先，无结果降级 OR 并标记 fuzzy
   * @param {{ projectId?: string|null, query: string, path?: string|null, lang?: string|null, limit?: number }} input
   */
  function search(input = {}) {
    const projectId = resolveProjectId(input.projectId)
    if (!projectId) {
      throw new AppError(ErrorCodes.NO_PROJECT_CONTEXT, '当前没有项目，无法检索代码')
    }
    const root = ensureReady(projectId)
    const limit = clampLimit(input.limit)
    const parsed = parseQuery(input.query, { path: input.path, lang: input.lang, limit })

    if (parsed.filters.symbol) {
      return lookupSymbol({
        projectId,
        name: parsed.filters.symbol,
        limit,
        path: parsed.filters.path,
        lang: parsed.filters.lang,
      })
    }
    if (parsed.terms.length === 0) return []

    const store = repo()
    const base = {
      projectId,
      terms: parsed.terms,
      limit,
      pathPrefix: likePrefix(parsed.filters.path),
      lang: parsed.filters.lang,
    }

    let rows = store.searchDocuments({ ...base, match: buildMatcher(parsed.terms) })
    let fuzzy = false

    if (rows.length === 0 && parsed.terms.length > 1) {
      fuzzy = true
      rows = store.searchDocuments({
        ...base,
        match: buildMatcher(parsed.terms, { fuzzy: true }),
      })
      if (rows.length > 0) {
        logger?.info('AND 查询无结果，已降级为 OR', { projectId, query: parsed.text })
      }
    }

    return rows
      .map((row) => buildHit({ store, root, row, terms: parsed.terms, fuzzy }))
      .filter((hit) => hit !== null)
  }

  /**
   * 符号定位：只匹配符号名，不匹配正文
   * @param {{ projectId?: string|null, name: string, limit?: number, path?: string|null, lang?: string|null }} input
   */
  function lookupSymbol(input = {}) {
    const projectId = resolveProjectId(input.projectId)
    if (!projectId) {
      throw new AppError(ErrorCodes.NO_PROJECT_CONTEXT, '当前没有项目，无法定位符号')
    }
    const root = ensureReady(projectId)
    const name = String(input.name ?? '').trim()
    if (name === '') return []
    const limit = clampLimit(input.limit)

    const store = repo()
    const rows = store.searchSymbols({
      projectId,
      name,
      exact: name,
      limit,
      pathPrefix: likePrefix(input.path ? String(input.path).replace(/\\/g, '/').replace(/^\.\//, '') : null),
      lang: normalizeLang(input.lang),
    })

    return rows.map((row) => {
      const content = readContent(root, row.path)
      const slice = sliceSnippet({
        content,
        hitLine: row.start_line,
        radius: SYMBOL_SNIPPET_RADIUS,
      })
      return {
        path: row.path,
        startLine: row.start_line,
        endLine: row.end_line,
        line: row.start_line,
        symbol: row.name,
        kind: row.kind,
        lang: row.lang ?? null,
        snippet: slice.snippet,
        score: 1,
        fuzzy: false,
      }
    })
  }

  /** 项目移除：取消排队中的任务并清空索引数据 */
  function forgetProject(projectId) {
    if (!projectId) return
    cancelled.add(projectId)
    queued.delete(projectId)
    progress.delete(projectId)
    errors.delete(projectId)
    lastResults.delete(projectId)

    const store = repoOrNull()
    if (!store) return
    try {
      store.deleteProjectIndex(projectId)
    } catch (error) {
      logger?.warn('清理项目索引失败', { projectId, message: error?.message })
    }
  }

  function lastResult(projectId) {
    return lastResults.get(projectId) ?? null
  }

  function dispose() {
    disposed = true
    queue.length = 0
    queued.clear()
  }

  return {
    schedule,
    reindex,
    status,
    search,
    lookupSymbol,
    forgetProject,
    lastResult,
    whenIdle,
    dispose,
    isRunning: () => running,
  }
}
