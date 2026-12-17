/**
 * 增量索引：遍历 → 解析 → 依赖边 → 落库（含 FTS）。
 * mtime + sha1 双判定：内容未变只更新 mtime；文件删除时清理符号、边与文档。
 */

import fsDefault from 'node:fs'
import { createHash } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { loadIgnoreRules } from '../project/ignoreRules.js'
import { createIndexRepository } from '../db/repositories/IndexRepository.js'
import { tokenizeText } from '../search/tokenizer.js'
import { extractImports, resolveImports } from './edges.js'
import { createSourceParser, symbolNames } from './parser.js'
import { walk } from './walker.js'

/** 每批处理的文件数：同时决定进度推送粒度与事务大小 */
export const DEFAULT_BATCH_SIZE = 200

/**
 * 事务包装：兼容 better-sqlite3 的 transaction 与 node:sqlite 的显式 BEGIN
 * @param {any} db
 * @param {() => void} fn
 */
export function runInTransaction(db, fn) {
  if (typeof db?.transaction === 'function') return db.transaction(fn)()
  db.exec('BEGIN')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // 回滚失败不掩盖原始错误
    }
    throw error
  }
}

function sha1Of(buffer) {
  return createHash('sha1').update(buffer).digest('hex')
}

/** 二进制嗅探：文件头出现 0x00 即视为二进制（与 walker 判定一致） */
export function looksBinaryBuffer(buffer) {
  return buffer.subarray(0, 4096).includes(0)
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   logger?: any,
 *   emitProgress?: (payload: { projectId: string, done: number, total: number, phase: string }) => void,
 *   fs?: typeof fsDefault,
 *   loadIgnore?: typeof loadIgnoreRules,
 *   parser?: ReturnType<typeof createSourceParser>,
 *   createRepository?: (db: any) => any,
 *   batchSize?: number,
 *   maxFiles?: number,
 *   maxDepth?: number,
 *   now?: () => number,
 *   hash?: (buffer: Buffer) => string,
 * }} options
 */
export function createIndexer(options) {
  const {
    getDatabase,
    logger = null,
    emitProgress = () => {},
    fs = fsDefault,
    loadIgnore = loadIgnoreRules,
    parser = createSourceParser(),
    createRepository = (db) => createIndexRepository(db),
    batchSize = DEFAULT_BATCH_SIZE,
    maxFiles,
    maxDepth,
    now = () => Date.now(),
    hash = sha1Of,
  } = options

  let repository = null
  let repositoryDb = null

  function repo() {
    const db = getDatabase()
    if (!db) {
      throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法写入索引')
    }
    if (!repository || repositoryDb !== db) {
      repository = createRepository(db)
      repositoryDb = db
    }
    return repository
  }

  function chunks(items, size) {
    const result = []
    for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size))
    return result
  }

  /**
   * 索引单个项目（调用方保证不并发）
   * @param {{ projectId: string, rootPath: string, force?: boolean }} input
   */
  function indexProject(input) {
    const { projectId, rootPath, force = false } = input
    const startedAt = now()

    try {
      const store = repo()
      const rules = loadIgnore(rootPath, { fs })
      const walked = walk({
        root: rootPath,
        isIgnored: rules.isIgnored,
        fs,
        maxFiles,
        maxDepth,
        // 增量扫描不打开文件做二进制嗅探：只有真正要重建的文件才需要读内容
        checkBinary: false,
      })

      emitProgress({ projectId, done: 0, total: walked.files.length, phase: 'walk' })

      if (walked.status === 'too_large') {
        const message =
          walked.limit === 'files'
            ? '项目文件数超过上限（20 万），已停止索引，请配置忽略规则'
            : '项目目录层级超过上限（32 层），已停止索引，请配置忽略规则'
        logger?.warn('索引超限', { projectId, limit: walked.limit })
        return {
          status: 'failed',
          files: 0,
          symbols: 0,
          edges: 0,
          changed: 0,
          skipped: 0,
          deleted: 0,
          walk: walked,
          error: { code: ErrorCodes.INDEX_TOO_LARGE, message },
        }
      }

      const existingRows = store.listFiles(projectId)
      const existing = new Map(existingRows.map((row) => [row.path, row]))
      const currentPaths = new Set(walked.files.map((file) => file.path))

      let done = 0
      let changed = 0
      let skipped = 0
      let failedFiles = 0

      for (const batch of chunks(walked.files, batchSize)) {
        runInTransaction(getDatabase(), () => {
          for (const file of batch) {
            try {
              const row = existing.get(file.path)

              // mtime 未变：直接跳过，不读文件
              if (row && row.mtime === file.mtime && !force) {
                skipped += 1
                continue
              }

              const buffer = fs.readFileSync(file.absPath)

              // 二进制文件不进入索引；若历史上被索引过，一并清理
              if (looksBinaryBuffer(buffer)) {
                if (row) {
                  store.deleteDocument(row.id)
                  store.replaceSymbols(row.id, [])
                  store.replaceEdges(projectId, file.path, [])
                  store.deleteEdgesTo(projectId, file.path)
                  store.deleteFile(row.id)
                }
                skipped += 1
                continue
              }

              const checksum = hash(buffer)

              // mtime 变了但内容没变（touch）：只更新 mtime
              if (row && row.sha1 === checksum && !force) {
                store.touchFile(row.id, { mtime: file.mtime, indexedAt: now() })
                skipped += 1
                continue
              }

              const content = buffer.toString('utf8')
              const parsed = parser.extractSymbols({
                path: file.path,
                lang: file.lang,
                text: content,
              })
              const imports = extractImports({ lang: file.lang, text: content })
              const edges = resolveImports({
                fromPath: file.path,
                lang: file.lang,
                imports,
                exists: currentPaths,
              })

              const record = {
                projectId,
                path: file.path,
                lang: file.lang,
                size: file.size,
                mtime: file.mtime,
                sha1: checksum,
                indexedAt: now(),
              }

              let fileId
              if (row) {
                store.updateFile(row.id, record)
                fileId = row.id
              } else {
                fileId = store.insertFile(record)
              }

              store.replaceSymbols(fileId, parsed.symbols)
              store.replaceEdges(projectId, file.path, edges)

              const symbolColumn = symbolNames(parsed.symbols)
              const tokens = tokenizeText(`${content}\n${symbolColumn}`).join(' ')
              store.upsertDocument({
                fileId,
                projectId,
                path: file.path,
                lang: file.lang,
                symbol: symbolColumn,
                tokens: ` ${tokens} `,
              })

              if (parsed.degraded) {
                logger?.warn('文件语法解析失败，已降级为正则抽取', { path: file.path })
              }
              changed += 1
            } catch (error) {
              failedFiles += 1
              logger?.warn('单文件索引失败，已跳过', {
                projectId,
                path: file.path,
                message: error?.message,
              })
            } finally {
              done += 1
            }
          }
        })
        emitProgress({ projectId, done, total: walked.files.length, phase: 'parse' })
      }

      // 磁盘上已删除的文件：清理文档、符号与双向边
      const deletedPaths = existingRows
        .map((row) => row.path)
        .filter((relPath) => !currentPaths.has(relPath))
      let deleted = 0

      for (const batch of chunks(deletedPaths, batchSize)) {
        runInTransaction(getDatabase(), () => {
          for (const relPath of batch) {
            const row = existing.get(relPath)
            if (!row) continue
            store.deleteDocument(row.id)
            store.replaceSymbols(row.id, [])
            store.replaceEdges(projectId, relPath, [])
            store.deleteEdgesTo(projectId, relPath)
            store.deleteFile(row.id)
            deleted += 1
          }
        })
      }

      const counts = store.counts(projectId)
      emitProgress({ projectId, done: walked.files.length, total: walked.files.length, phase: 'ready' })

      logger?.info('索引完成', {
        projectId,
        files: counts.files,
        symbols: counts.symbols,
        edges: counts.edges,
        changed,
        skipped,
        deleted,
        failedFiles,
        engine: parser.engine,
        fts: Boolean(store.fts),
        ms: now() - startedAt,
      })

      return {
        status: 'ready',
        files: counts.files,
        symbols: counts.symbols,
        edges: counts.edges,
        changed,
        skipped,
        deleted,
        failedFiles,
        walk: walked,
        error: null,
      }
    } catch (error) {
      const isAppError = error instanceof AppError
      logger?.error('索引失败', { projectId, message: error?.message })
      emitProgress({ projectId, done: 0, total: 0, phase: 'failed' })
      return {
        status: 'failed',
        files: 0,
        symbols: 0,
        edges: 0,
        changed: 0,
        skipped: 0,
        deleted: 0,
        failedFiles: 0,
        walk: null,
        error: {
          code: isAppError ? error.code : ErrorCodes.INDEX_FAILED,
          message: error?.message ?? '索引失败',
        },
      }
    }
  }

  return { indexProject }
}
