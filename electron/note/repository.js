/**
 * 笔记数据访问层：notes 增删改查、目录表与检索 SQL。
 * 检索用 LIKE + 分词 token（中文 bigram），FTS 留给项目代码索引，笔记量级不需要单独虚表。
 */

function toNote(row) {
  if (!row) return null
  return {
    id: row.id,
    folder: row.folder ?? '',
    title: row.title ?? '',
    content: row.content ?? '',
    sourceKind: row.source_kind ?? 'manual',
    sourceRef: row.source_ref ?? null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  }
}

/**
 * @param {any} db
 */
export function createNoteRepository(db) {
  const insertStmt = db.prepare(`
    INSERT INTO notes (id, folder, title, content, source_kind, source_ref, created_at, updated_at)
    VALUES (@id, @folder, @title, @content, @sourceKind, @sourceRef, @createdAt, @updatedAt)
  `)
  const updateStmt = db.prepare(`
    UPDATE notes
    SET folder = @folder, title = @title, content = @content, updated_at = @updatedAt
    WHERE id = @id
  `)
  const getStmt = db.prepare('SELECT * FROM notes WHERE id = ?')
  const deleteStmt = db.prepare('DELETE FROM notes WHERE id = ?')
  const listAllStmt = db.prepare(
    'SELECT id, folder, title, content, source_kind, source_ref, created_at, updated_at FROM notes ORDER BY updated_at DESC LIMIT @limit',
  )
  const listFolderStmt = db.prepare(`
    SELECT id, folder, title, content, source_kind, source_ref, created_at, updated_at
    FROM notes WHERE folder = @folder ORDER BY updated_at DESC LIMIT @limit
  `)

  /** 关键词检索语句按 token 数缓存 */
  const searchStatements = new Map()
  function searchStmt(tokenCount) {
    if (searchStatements.has(tokenCount)) return searchStatements.get(tokenCount)
    const clauses = Array.from(
      { length: tokenCount },
      (_item, index) => `(lower(title) LIKE @t${index} OR lower(content) LIKE @t${index})`,
    )
    const sql = `
      SELECT id, folder, title, content, source_kind, source_ref, created_at, updated_at
      FROM notes
      WHERE (@folder IS NULL OR folder = @folder)
        AND ${clauses.join(' AND ')}
      ORDER BY updated_at DESC
      LIMIT @limit
    `
    const statement = db.prepare(sql)
    searchStatements.set(tokenCount, statement)
    return statement
  }

  const insertFolderStmt = db.prepare(`
    INSERT OR IGNORE INTO note_folders (id, path, created_at) VALUES (@id, @path, @createdAt)
  `)
  const listFoldersStmt = db.prepare('SELECT * FROM note_folders ORDER BY path')

  const renameFolderStmt = db.prepare(
    'UPDATE note_folders SET path = @to WHERE path = @from',
  )
  const renameFolderChildrenStmt = db.prepare(`
    UPDATE note_folders SET path = @to || substr(path, length(@from) + 1)
    WHERE path LIKE @prefix ESCAPE '\\'
  `)
  const moveNotesFolderStmt = db.prepare('UPDATE notes SET folder = @to WHERE folder = @from')
  const moveNotesFolderChildrenStmt = db.prepare(`
    UPDATE notes SET folder = @to || substr(folder, length(@from) + 1)
    WHERE folder LIKE @prefix ESCAPE '\\'
  `)

  return {
    insert(record) {
      insertStmt.run({
        id: record.id,
        folder: record.folder ?? '',
        title: record.title,
        content: record.content ?? '',
        sourceKind: record.sourceKind ?? 'manual',
        sourceRef: record.sourceRef ?? null,
        createdAt: record.createdAt ?? Date.now(),
        updatedAt: record.updatedAt ?? record.createdAt ?? Date.now(),
      })
      return this.get(record.id)
    },
    update(record) {
      updateStmt.run({
        id: record.id,
        folder: record.folder ?? '',
        title: record.title,
        content: record.content ?? '',
        updatedAt: record.updatedAt ?? Date.now(),
      })
      return this.get(record.id)
    },
    get(id) {
      return toNote(getStmt.get(id))
    },
    remove(id) {
      deleteStmt.run(id)
    },
    list({ folder = null, limit = 200 } = {}) {
      if (folder) return listFolderStmt.all({ folder, limit }).map(toNote)
      return listAllStmt.all({ limit }).map(toNote)
    },
    search({ tokens, folder = null, limit = 200 }) {
      if (!Array.isArray(tokens) || tokens.length === 0) return this.list({ folder, limit })
      const params = { folder, limit }
      tokens.forEach((token, index) => {
        params[`t${index}`] = `%${token}%`
      })
      return searchStmt(tokens.length).all(params).map(toNote)
    },

    ensureFolder(path, at = Date.now()) {
      insertFolderStmt.run({ id: `folder:${path}`, path, createdAt: at })
      return path
    },
    listFolders() {
      return listFoldersStmt.all().map((row) => ({ path: row.path, createdAt: row.created_at }))
    },
    renameFolder(from, to, at = Date.now()) {
      // 目录名可能含 _ 或 %，必须转义后用于 LIKE，避免误改同前缀的其他目录
      const prefix = `${String(from).replace(/[\\%_]/g, (ch) => `\\${ch}`)}/%`
      renameFolderStmt.run({ from, to })
      renameFolderChildrenStmt.run({ from, to, prefix })
      moveNotesFolderStmt.run({ from, to })
      moveNotesFolderChildrenStmt.run({ from, to, prefix })
      this.ensureFolder(to, at)
    },
  }
}
