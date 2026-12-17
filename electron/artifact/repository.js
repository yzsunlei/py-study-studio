/**
 * 产物数据访问层：只做 SQL 与字段映射。
 * `body_json` / `verify_json` 原样保存，读取时解析；验证历史记录次数、最近进程与输出尾部。
 */

function parseJson(value) {
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function toArtifact(row) {
  if (!row) return null
  return {
    id: row.id,
    runId: row.run_id ?? null,
    sessionId: row.session_id ?? null,
    projectId: row.project_id ?? null,
    type: row.type,
    title: row.title ?? '',
    summary: row.summary ?? null,
    body: parseJson(row.body_json),
    verify: parseJson(row.verify_json),
    sources: parseJson(row.sources_json) ?? [],
    status: row.status ?? 'unverified',
    verifyCount: row.verify_count ?? 0,
    lastProcessId: row.last_process_id ?? null,
    lastExitCode: row.last_exit_code ?? null,
    lastOutput: row.last_output ?? null,
    lastError: row.last_error ?? null,
    verifiedAt: row.verified_at ?? null,
    createdAt: row.created_at ?? null,
  }
}

/**
 * @param {any} db
 */
export function createArtifactRepository(db) {
  const insertStmt = db.prepare(`
    INSERT INTO artifacts (
      id, run_id, session_id, project_id, type, title, summary,
      body_json, verify_json, sources_json, status, verify_count, created_at
    ) VALUES (
      @id, @runId, @sessionId, @projectId, @type, @title, @summary,
      @bodyJson, @verifyJson, @sourcesJson, @status, @verifyCount, @createdAt
    )
  `)
  const getStmt = db.prepare('SELECT * FROM artifacts WHERE id = ?')
  const listStmt = db.prepare(`
    SELECT * FROM artifacts
    WHERE (@projectId IS NULL OR project_id = @projectId)
      AND (@type IS NULL OR type = @type)
      AND (@status IS NULL OR status = @status)
    ORDER BY created_at DESC
    LIMIT @limit
  `)
  const updateVerifyStmt = db.prepare(`
    UPDATE artifacts
    SET status = @status,
        verify_count = @verifyCount,
        last_process_id = @processId,
        last_exit_code = @exitCode,
        last_output = @output,
        last_error = @error,
        verified_at = @verifiedAt
    WHERE id = @id
  `)
  const deleteProjectStmt = db.prepare('DELETE FROM artifacts WHERE project_id = ?')

  return {
    insert(record) {
      insertStmt.run({
        id: record.id,
        runId: record.runId ?? null,
        sessionId: record.sessionId ?? null,
        projectId: record.projectId ?? null,
        type: record.type,
        title: record.title,
        summary: record.summary ?? null,
        bodyJson: record.body ? JSON.stringify(record.body) : null,
        verifyJson: record.verify ? JSON.stringify(record.verify) : null,
        sourcesJson: JSON.stringify(record.sources ?? []),
        status: record.status ?? 'unverified',
        verifyCount: record.verifyCount ?? 0,
        createdAt: record.createdAt ?? Date.now(),
      })
      return this.get(record.id)
    },
    get(id) {
      return toArtifact(getStmt.get(id))
    },
    list(query = {}) {
      return listStmt
        .all({
          projectId: query.projectId ?? null,
          type: query.type ?? null,
          status: query.status ?? null,
          limit: Math.max(1, Math.min(Number(query.limit) || 100, 500)),
        })
        .map(toArtifact)
    },
    updateVerification(record) {
      updateVerifyStmt.run({
        id: record.id,
        status: record.status,
        verifyCount: record.verifyCount,
        processId: record.processId ?? null,
        exitCode: record.exitCode ?? null,
        output: record.output ?? null,
        error: record.error ?? null,
        verifiedAt: record.verifiedAt ?? null,
      })
      return this.get(record.id)
    },
    deleteByProject(projectId) {
      deleteProjectStmt.run(projectId)
    },
  }
}
