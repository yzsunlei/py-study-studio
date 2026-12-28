/**
 * 资料仓储：资料与切块的读写、去重、关键词检索与向量存储。
 * 向量以 Float32 BLOB 保存，与业务表同库，删除资料时级联清理。
 */

function parseJson(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

export function vectorToBuffer(values) {
  const vector = Float32Array.from(values ?? [])
  return Buffer.from(vector.buffer.slice(0))
}

export function bufferToVector(blob) {
  if (!blob) return null
  const source = Buffer.isBuffer(blob) ? blob : Buffer.from(blob)
  const copy = Buffer.from(source)
  const arrayBuffer = copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength)
  return new Float32Array(arrayBuffer)
}

function toMaterial(row) {
  if (!row) return null
  return {
    id: row.id,
    projectId: row.project_id ?? null,
    kind: row.kind,
    title: row.title,
    sourcePath: row.source_path ?? null,
    sourceUrl: row.source_url ?? null,
    contentHash: row.content_hash ?? null,
    status: row.status ?? 'ready',
    meta: parseJson(row.meta_json, {}),
    createdAt: row.created_at,
    chunkCount: row.chunk_count ?? 0,
  }
}

function toChunk(row) {
  if (!row) return null
  return {
    id: row.id,
    materialId: row.material_id,
    ordinal: row.ordinal,
    content: row.content,
    tokens: row.tokens ?? 0,
    headingPath: row.heading_path ?? null,
    page: row.page ?? null,
    startMs: row.start_ms ?? null,
    endMs: row.end_ms ?? null,
    title: row.title ?? null,
    kind: row.kind ?? null,
    sourcePath: row.source_path ?? null,
    sourceUrl: row.source_url ?? null,
    embedding: row.embedding ?? null,
    dim: row.dim ?? null,
  }
}

export function createMaterialRepository(db) {
  const insertMaterialStmt = db.prepare(`
    INSERT INTO materials
      (id, project_id, kind, title, source_path, source_url, content_hash, status, meta_json, created_at)
    VALUES
      (@id, @project_id, @kind, @title, @source_path, @source_url, @content_hash, @status, @meta_json, @created_at)
  `)
  const getMaterialStmt = db.prepare(`
    SELECT m.*,
      (SELECT COUNT(*) FROM material_chunks c WHERE c.material_id = m.id) AS chunk_count
    FROM materials m WHERE m.id = @id
  `)
  const findMaterialStmt = db.prepare(`
    SELECT m.*,
      (SELECT COUNT(*) FROM material_chunks c WHERE c.material_id = m.id) AS chunk_count
    FROM materials m WHERE m.content_hash = @content_hash LIMIT 1
  `)
  const listMaterialsStmt = db.prepare(`
    SELECT m.*,
      (SELECT COUNT(*) FROM material_chunks c WHERE c.material_id = m.id) AS chunk_count
    FROM materials m
    WHERE (@project_id IS NULL OR m.project_id = @project_id)
    ORDER BY m.created_at DESC LIMIT @limit
  `)
  const removeMaterialStmt = db.prepare('DELETE FROM materials WHERE id = @id')

  const insertChunkStmt = db.prepare(`
    INSERT INTO material_chunks
      (material_id, ordinal, content, tokens, heading_path, page, start_ms, end_ms, content_hash)
    VALUES
      (@material_id, @ordinal, @content, @tokens, @heading_path, @page, @start_ms, @end_ms, @content_hash)
  `)
  const listChunksStmt = db.prepare(
    `SELECT c.*, m.title, m.kind, m.source_path, m.source_url
     FROM material_chunks c JOIN materials m ON m.id = c.material_id
     WHERE c.material_id = @material_id ORDER BY c.ordinal ASC`,
  )
  const listEmbeddedStmt = db.prepare(`
    SELECT c.*, m.title, m.kind, m.source_path, m.source_url
    FROM material_chunks c JOIN materials m ON m.id = c.material_id
    WHERE c.embedding IS NOT NULL AND (@project_id IS NULL OR m.project_id = @project_id)
    ORDER BY c.id ASC LIMIT @limit
  `)
  const listUnembeddedStmt = db.prepare(`
    SELECT c.*, m.title, m.kind, m.source_path, m.source_url
    FROM material_chunks c JOIN materials m ON m.id = c.material_id
    WHERE c.embedding IS NULL ORDER BY c.id ASC LIMIT @limit
  `)
  const setEmbeddingStmt = db.prepare(
    'UPDATE material_chunks SET embedding = @embedding, dim = @dim WHERE id = @id',
  )

  return {
    insertMaterial(record) {
      insertMaterialStmt.run({
        id: record.id,
        project_id: record.projectId ?? null,
        kind: record.kind,
        title: record.title,
        source_path: record.sourcePath ?? null,
        source_url: record.sourceUrl ?? null,
        content_hash: record.contentHash ?? null,
        status: record.status ?? 'ready',
        meta_json: JSON.stringify(record.meta ?? {}),
        created_at: record.createdAt,
      })
      return this.getMaterial(record.id)
    },
    getMaterial(id) {
      return toMaterial(getMaterialStmt.get({ id }))
    },
    findMaterialByHash(contentHash) {
      return toMaterial(findMaterialStmt.get({ content_hash: contentHash }))
    },
    listMaterials(query = {}) {
      return listMaterialsStmt
        .all({ project_id: query.projectId ?? null, limit: query.limit ?? 100 })
        .map(toMaterial)
    },
    removeMaterial(id) {
      removeMaterialStmt.run({ id })
    },
    insertChunks(materialId, chunks) {
      for (const chunk of chunks) {
        insertChunkStmt.run({
          material_id: materialId,
          ordinal: chunk.ordinal,
          content: chunk.content,
          tokens: chunk.tokens ?? 0,
          heading_path: chunk.headingPath ?? null,
          page: chunk.page ?? null,
          start_ms: chunk.startMs ?? null,
          end_ms: chunk.endMs ?? null,
          content_hash: chunk.contentHash ?? null,
        })
      }
      return this.listChunks(materialId)
    },
    listChunks(materialId) {
      return listChunksStmt.all({ material_id: materialId }).map(toChunk)
    },
    listEmbedded(projectId = null, limit = 5000) {
      return listEmbeddedStmt.all({ project_id: projectId, limit }).map(toChunk)
    },
    listUnembedded(limit = 64) {
      return listUnembeddedStmt.all({ limit }).map(toChunk)
    },
    setEmbedding(chunkId, values) {
      setEmbeddingStmt.run({
        id: chunkId,
        embedding: vectorToBuffer(values),
        dim: values.length,
      })
    },
    /** 关键词检索：多个 token 之间按 AND 组合，最多取前 6 个 token */
    searchChunks(tokens, limit = 20) {
      const terms = (tokens ?? []).filter(Boolean).slice(0, 6)
      if (terms.length === 0) return []
      const where = terms.map((_term, index) => `lower(c.content) LIKE @t${index}`).join(' AND ')
      const params = {}
      terms.forEach((term, index) => {
        params[`t${index}`] = `%${String(term).toLowerCase()}%`
      })
      params.limit = limit
      const sql = `
        SELECT c.*, m.title, m.kind, m.source_path, m.source_url
        FROM material_chunks c JOIN materials m ON m.id = c.material_id
        WHERE ${where}
        ORDER BY c.id ASC LIMIT @limit
      `
      return db.prepare(sql).all(params).map(toChunk)
    },
  }
}
