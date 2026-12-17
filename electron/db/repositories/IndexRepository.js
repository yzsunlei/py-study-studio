/**
 * 索引数据访问层：只做 SQL 与字段映射。
 * FTS5 是否可用在创建时探测一次，不可用时检索走 `code_docs` 的 LIKE 降级。
 */

/**
 * @param {any} db better-sqlite3 或 node:sqlite 实例
 */
export function createIndexRepository(db) {
  const fts = Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'code_fts'").get(),
  )

  const filesListStmt = db.prepare('SELECT * FROM index_files WHERE project_id = ? ORDER BY path')
  const fileGetStmt = db.prepare('SELECT * FROM index_files WHERE project_id = ? AND path = ?')
  const fileInsertStmt = db.prepare(`
    INSERT INTO index_files (project_id, path, lang, size, mtime, sha1, indexed_at)
    VALUES (@projectId, @path, @lang, @size, @mtime, @sha1, @indexedAt)
  `)
  const fileTouchStmt = db.prepare(
    'UPDATE index_files SET mtime = @mtime, indexed_at = @indexedAt WHERE id = @id',
  )
  const fileUpdateStmt = db.prepare(`
    UPDATE index_files
    SET lang = @lang, size = @size, mtime = @mtime, sha1 = @sha1, indexed_at = @indexedAt
    WHERE id = @id
  `)
  const fileDeleteStmt = db.prepare('DELETE FROM index_files WHERE id = ?')
  const projectFilesDeleteStmt = db.prepare('DELETE FROM index_files WHERE project_id = ?')

  const symbolsDeleteStmt = db.prepare('DELETE FROM index_symbols WHERE file_id = ?')
  const symbolInsertStmt = db.prepare(`
    INSERT INTO index_symbols (file_id, name, kind, start_line, end_line)
    VALUES (@fileId, @name, @kind, @startLine, @endLine)
  `)
  const symbolsByFileStmt = db.prepare(
    'SELECT name, kind, start_line, end_line FROM index_symbols WHERE file_id = ? ORDER BY start_line',
  )
  const symbolsByProjectStmt = db.prepare(`
    SELECT s.file_id, f.path, f.lang, s.name, s.kind, s.start_line, s.end_line
    FROM index_symbols s
    JOIN index_files f ON f.id = s.file_id
    WHERE f.project_id = @projectId
      AND (@pathPrefix IS NULL OR f.path LIKE @pathPrefix)
      AND (@lang IS NULL OR f.lang = @lang)
      AND lower(s.name) LIKE @name
    ORDER BY CASE WHEN s.name = @exact THEN 0 ELSE 1 END, f.path, s.start_line
    LIMIT @limit
  `)

  const edgesDeleteFromStmt = db.prepare(
    'DELETE FROM index_edges WHERE project_id = ? AND from_path = ?',
  )
  const edgesDeleteToStmt = db.prepare('DELETE FROM index_edges WHERE project_id = ? AND to_path = ?')
  const edgesDeleteProjectStmt = db.prepare('DELETE FROM index_edges WHERE project_id = ?')
  const edgeInsertStmt = db.prepare(`
    INSERT INTO index_edges (project_id, from_path, to_path, spec, kind)
    VALUES (@projectId, @fromPath, @toPath, @spec, @kind)
  `)

  const countsFilesStmt = db.prepare('SELECT COUNT(*) AS total FROM index_files WHERE project_id = ?')
  const countsSymbolsStmt = db.prepare(`
    SELECT COUNT(*) AS total
    FROM index_symbols s
    JOIN index_files f ON f.id = s.file_id
    WHERE f.project_id = ?
  `)
  const countsEdgesStmt = db.prepare('SELECT COUNT(*) AS total FROM index_edges WHERE project_id = ?')
  const lastIndexedStmt = db.prepare(
    'SELECT MAX(indexed_at) AS lastIndexedAt FROM index_files WHERE project_id = ?',
  )

  const docDeleteFtsStmt = fts ? db.prepare('DELETE FROM code_fts WHERE file_id = ?') : null
  const docInsertFtsStmt = fts
    ? db.prepare(`
        INSERT INTO code_fts (path, lang, symbol, tokens, project_id, file_id)
        VALUES (@path, @lang, @symbol, @tokens, @projectId, @fileId)
      `)
    : null
  const docDeletePlainStmt = db.prepare('DELETE FROM code_docs WHERE file_id = ?')
  const docInsertPlainStmt = db.prepare(`
    INSERT INTO code_docs (file_id, project_id, path, lang, symbol, tokens)
    VALUES (@fileId, @projectId, @path, @lang, @symbol, @tokens)
  `)
  const docsDeleteProjectStmt = db.prepare('DELETE FROM code_docs WHERE project_id = ?')

  const ftsSearchStmt = fts
    ? db.prepare(`
        SELECT file_id, path, lang, bm25(code_fts) AS score
        FROM code_fts
        WHERE code_fts MATCH @match
          AND project_id = @projectId
          AND (@pathPrefix IS NULL OR path LIKE @pathPrefix)
          AND (@lang IS NULL OR lang = @lang)
        ORDER BY bm25(code_fts)
        LIMIT @limit
      `)
    : null

  /** LIKE 降级语句按 token 数量缓存 */
  const likeStatements = new Map()
  function likeSearchStmt(termCount) {
    if (likeStatements.has(termCount)) return likeStatements.get(termCount)
    const clauses = Array.from({ length: termCount }, (_item, index) => `tokens LIKE @t${index}`)
    const sql = `
      SELECT file_id, path, lang, 0 AS score
      FROM code_docs
      WHERE project_id = @projectId
        AND (@pathPrefix IS NULL OR path LIKE @pathPrefix)
        AND (@lang IS NULL OR lang = @lang)
        AND ${clauses.join(' AND ')}
      ORDER BY path
      LIMIT @limit
    `
    const statement = db.prepare(sql)
    likeStatements.set(termCount, statement)
    return statement
  }

  return {
    fts,

    listFiles(projectId) {
      return filesListStmt.all(projectId)
    },
    getFile(projectId, filePath) {
      return fileGetStmt.get(projectId, filePath) ?? null
    },
    insertFile(record) {
      const info = fileInsertStmt.run({
        projectId: record.projectId,
        path: record.path,
        lang: record.lang,
        size: record.size,
        mtime: record.mtime,
        sha1: record.sha1,
        indexedAt: record.indexedAt,
      })
      return Number(info.lastInsertRowid)
    },
    touchFile(id, { mtime, indexedAt }) {
      fileTouchStmt.run({ id, mtime, indexedAt })
    },
    updateFile(id, record) {
      fileUpdateStmt.run({
        id,
        lang: record.lang,
        size: record.size,
        mtime: record.mtime,
        sha1: record.sha1,
        indexedAt: record.indexedAt,
      })
    },
    deleteFile(id) {
      fileDeleteStmt.run(id)
    },
    deleteProjectFiles(projectId) {
      projectFilesDeleteStmt.run(projectId)
    },

    replaceSymbols(fileId, symbols) {
      symbolsDeleteStmt.run(fileId)
      for (const symbol of symbols ?? []) {
        symbolInsertStmt.run({
          fileId,
          name: symbol.name,
          kind: symbol.kind ?? null,
          startLine: symbol.startLine,
          endLine: symbol.endLine,
        })
      }
    },
    symbolsForFile(fileId) {
      return symbolsByFileStmt.all(fileId)
    },
    searchSymbols({ projectId, name, limit, pathPrefix = null, lang = null }) {
      return symbolsByProjectStmt.all({
        projectId,
        name: `%${String(name ?? '').toLowerCase()}%`,
        exact: name,
        pathPrefix,
        lang,
        limit,
      })
    },

    replaceEdges(projectId, fromPath, edges) {
      edgesDeleteFromStmt.run(projectId, fromPath)
      for (const edge of edges ?? []) {
        edgeInsertStmt.run({
          projectId,
          fromPath: edge.fromPath,
          toPath: edge.toPath ?? null,
          spec: edge.spec ?? null,
          kind: edge.kind ?? null,
        })
      }
    },
    deleteEdgesTo(projectId, toPath) {
      edgesDeleteToStmt.run(projectId, toPath)
    },
    deleteProjectEdges(projectId) {
      edgesDeleteProjectStmt.run(projectId)
    },

    upsertDocument(document) {
      docDeleteFtsStmt?.run(document.fileId)
      docDeletePlainStmt.run(document.fileId)
      if (fts) {
        docInsertFtsStmt.run({
          path: document.path,
          lang: document.lang,
          symbol: document.symbol ?? '',
          tokens: document.tokens ?? '',
          projectId: document.projectId,
          fileId: document.fileId,
        })
      } else {
        docInsertPlainStmt.run({
          fileId: document.fileId,
          projectId: document.projectId,
          path: document.path,
          lang: document.lang ?? null,
          symbol: document.symbol ?? '',
          tokens: document.tokens ?? '',
        })
      }
    },
    deleteDocument(fileId) {
      docDeleteFtsStmt?.run(fileId)
      docDeletePlainStmt.run(fileId)
    },

    /**
     * 检索文档：FTS 走 bm25 排序，降级走 LIKE 全量过滤
     * @param {{ projectId: string, match?: string, terms?: string[], limit: number, pathPrefix?: string|null, lang?: string|null }} input
     */
    searchDocuments(input) {
      const { projectId, match = '', terms = [], limit, pathPrefix = null, lang = null } = input
      if (fts) {
        if (!match) return []
        return ftsSearchStmt.all({ match, projectId, pathPrefix, lang, limit })
      }

      const cleaned = [...new Set((terms ?? []).filter(Boolean))]
      if (cleaned.length === 0) return []
      const params = { projectId, pathPrefix, lang, limit }
      cleaned.forEach((term, index) => {
        params[`t${index}`] = `% ${term} %`
      })
      return likeSearchStmt(cleaned.length).all(params)
    },

    counts(projectId) {
      return {
        files: countsFilesStmt.get(projectId)?.total ?? 0,
        symbols: countsSymbolsStmt.get(projectId)?.total ?? 0,
        edges: countsEdgesStmt.get(projectId)?.total ?? 0,
        lastIndexedAt: lastIndexedStmt.get(projectId)?.lastIndexedAt ?? null,
      }
    },

    /** 移除项目时清空全部索引数据（不依赖外键级联是否开启） */
    deleteProjectIndex(projectId) {
      for (const row of filesListStmt.all(projectId)) {
        docDeleteFtsStmt?.run(row.id)
        docDeletePlainStmt.run(row.id)
        symbolsDeleteStmt.run(row.id)
      }
      docsDeleteProjectStmt.run(projectId)
      edgesDeleteProjectStmt.run(projectId)
      projectFilesDeleteStmt.run(projectId)
    },
  }
}
