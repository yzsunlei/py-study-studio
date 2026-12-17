/**
 * 知识页数据访问层：页面、来源、提案。
 * 来源统一存放在 knowledge_sources，提案里的来源以 JSON 快照保存，便于冲突排查。
 */

function toPage(row) {
  if (!row) return null
  return {
    id: row.id,
    title: row.title ?? '',
    content: row.content ?? '',
    hash: row.hash ?? '',
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  }
}

function toSource(row) {
  if (!row) return null
  return {
    id: row.id,
    pageId: row.page_id,
    kind: row.kind,
    ref: row.ref ?? null,
    path: row.path ?? null,
    startLine: row.start_line ?? null,
    endLine: row.end_line ?? null,
  }
}

function parseJson(value, fallback) {
  if (!value) return fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function toProposal(row) {
  if (!row) return null
  return {
    id: row.id,
    pageId: row.page_id,
    title: row.title ?? '',
    content: row.content ?? '',
    baseHash: row.base_hash ?? '',
    sources: parseJson(row.sources_json, []),
    diff: row.diff ?? '',
    status: row.status ?? 'pending',
    reason: row.reason ?? null,
    decidedAt: row.decided_at ?? null,
    createdAt: row.created_at ?? null,
  }
}

/**
 * @param {any} db
 */
export function createKnowledgeRepository(db) {
  const insertPageStmt = db.prepare(`
    INSERT INTO knowledge_pages (id, title, content, hash, created_at, updated_at)
    VALUES (@id, @title, @content, @hash, @createdAt, @updatedAt)
  `)
  const updatePageStmt = db.prepare(`
    UPDATE knowledge_pages
    SET title = @title, content = @content, hash = @hash, updated_at = @updatedAt
    WHERE id = @id
  `)
  const getPageStmt = db.prepare('SELECT * FROM knowledge_pages WHERE id = ?')
  const findPageByTitleStmt = db.prepare(
    'SELECT * FROM knowledge_pages WHERE title = ? ORDER BY updated_at DESC LIMIT 1',
  )
  const listPagesStmt = db.prepare(
    'SELECT * FROM knowledge_pages ORDER BY updated_at DESC LIMIT @limit',
  )
  const searchPagesStmt = db.prepare(`
    SELECT * FROM knowledge_pages
    WHERE lower(title) LIKE @query OR lower(content) LIKE @query
    ORDER BY updated_at DESC LIMIT @limit
  `)

  const deleteSourcesStmt = db.prepare('DELETE FROM knowledge_sources WHERE page_id = ?')
  const insertSourceStmt = db.prepare(`
    INSERT INTO knowledge_sources (page_id, kind, ref, path, start_line, end_line, created_at)
    VALUES (@pageId, @kind, @ref, @path, @startLine, @endLine, @createdAt)
  `)
  const listSourcesStmt = db.prepare(
    'SELECT * FROM knowledge_sources WHERE page_id = ? ORDER BY id ASC',
  )

  const insertProposalStmt = db.prepare(`
    INSERT INTO knowledge_proposals (
      id, page_id, title, content, base_hash, sources_json, diff, status, reason, decided_at, created_at
    ) VALUES (
      @id, @pageId, @title, @content, @baseHash, @sourcesJson, @diff, @status, @reason, @decidedAt, @createdAt
    )
  `)
  const getProposalStmt = db.prepare('SELECT * FROM knowledge_proposals WHERE id = ?')
  const listProposalsStmt = db.prepare(`
    SELECT * FROM knowledge_proposals
    WHERE (@pageId IS NULL OR page_id = @pageId)
      AND (@status IS NULL OR status = @status)
    ORDER BY created_at DESC
    LIMIT @limit
  `)
  const updateProposalStmt = db.prepare(`
    UPDATE knowledge_proposals
    SET status = @status, reason = @reason, decided_at = @decidedAt
    WHERE id = @id
  `)

  return {
    insertPage(record, sources = []) {
      insertPageStmt.run({
        id: record.id,
        title: record.title,
        content: record.content ?? '',
        hash: record.hash,
        createdAt: record.createdAt ?? Date.now(),
        updatedAt: record.updatedAt ?? record.createdAt ?? Date.now(),
      })
      this.replaceSources(record.id, sources)
      return this.getPage(record.id)
    },
    updatePage(record, sources) {
      updatePageStmt.run({
        id: record.id,
        title: record.title,
        content: record.content ?? '',
        hash: record.hash,
        updatedAt: record.updatedAt ?? Date.now(),
      })
      if (Array.isArray(sources)) this.replaceSources(record.id, sources)
      return this.getPage(record.id)
    },
    getPage(id) {
      const page = toPage(getPageStmt.get(id))
      if (!page) return null
      page.sources = this.listSources(id)
      return page
    },
    findPageByTitle(title) {
      const page = toPage(findPageByTitleStmt.get(title))
      if (!page) return null
      page.sources = this.listSources(page.id)
      return page
    },
    listPages({ query = null, limit = 200 } = {}) {
      const rows = query
        ? searchPagesStmt.all({ query: `%${String(query).toLowerCase()}%`, limit })
        : listPagesStmt.all({ limit })
      return rows.map((row) => {
        const page = toPage(row)
        page.sources = this.listSources(page.id)
        return page
      })
    },
    replaceSources(pageId, sources) {
      deleteSourcesStmt.run(pageId)
      for (const source of sources ?? []) {
        insertSourceStmt.run({
          pageId,
          kind: source.kind,
          ref: source.kind === 'file' ? null : source.noteId ?? source.artifactId ?? null,
          path: source.kind === 'file' ? source.path : null,
          startLine: source.kind === 'file' ? source.startLine ?? null : null,
          endLine: source.kind === 'file' ? source.endLine ?? null : null,
          createdAt: Date.now(),
        })
      }
    },
    listSources(pageId) {
      return listSourcesStmt.all(pageId).map((row) => {
        const source = toSource(row)
        if (source.kind === 'note') source.noteId = source.ref
        if (source.kind === 'artifact') source.artifactId = source.ref
        return source
      })
    },

    insertProposal(record) {
      insertProposalStmt.run({
        id: record.id,
        pageId: record.pageId,
        title: record.title ?? '',
        content: record.content ?? '',
        baseHash: record.baseHash ?? '',
        sourcesJson: JSON.stringify(record.sources ?? []),
        diff: record.diff ?? '',
        status: record.status ?? 'pending',
        reason: record.reason ?? null,
        decidedAt: record.decidedAt ?? null,
        createdAt: record.createdAt ?? Date.now(),
      })
      return this.getProposal(record.id)
    },
    getProposal(id) {
      return toProposal(getProposalStmt.get(id))
    },
    listProposals({ pageId = null, status = null, limit = 100 } = {}) {
      return listProposalsStmt.all({ pageId, status, limit }).map(toProposal)
    },
    updateProposalStatus(id, { status, reason = null, decidedAt = null }) {
      updateProposalStmt.run({ id, status, reason, decidedAt })
      return this.getProposal(id)
    },
  }
}
