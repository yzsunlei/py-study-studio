/**
 * 会话、消息与运行记录的数据访问层。只做 SQL 与字段映射，不含业务判断。
 * db 为 better-sqlite3 实例；单测通过注入假仓储绕过原生模块。
 */

function parseJson(text, fallback) {
  if (typeof text !== 'string' || text === '') return fallback
  try {
    const parsed = JSON.parse(text)
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

function toSession(row) {
  if (!row) return null
  return {
    id: row.id,
    projectId: row.project_id ?? null,
    title: row.title ?? '',
    scenario: row.scenario ?? 'chat',
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  }
}

function toMessage(row) {
  if (!row) return null
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content ?? '',
    thinking: row.thinking ?? '',
    status: row.status ?? null,
    meta: parseJson(row.meta_json, {}),
    tokensIn: row.tokens_in ?? null,
    tokensOut: row.tokens_out ?? null,
    createdAt: row.created_at ?? null,
  }
}

function toRun(row) {
  if (!row) return null
  return {
    id: row.id,
    sessionId: row.session_id ?? null,
    projectId: row.project_id ?? null,
    scenario: row.scenario ?? 'chat',
    status: row.status ?? null,
    steps: row.steps ?? 0,
    truncated: Boolean(row.truncated),
    tokensIn: row.tokens_in ?? null,
    tokensOut: row.tokens_out ?? null,
    errorCode: row.error_code ?? null,
    startedAt: row.started_at ?? null,
    endedAt: row.ended_at ?? null,
  }
}

/**
 * @param {any} db
 */
export function createWorkbenchRepository(db) {
  const insertSessionStmt = db.prepare(`
    INSERT INTO sessions (id, project_id, title, scenario, created_at, updated_at)
    VALUES (@id, @projectId, @title, @scenario, @createdAt, @updatedAt)
  `)
  const getSessionStmt = db.prepare('SELECT * FROM sessions WHERE id = ?')
  const listSessionsStmt = db.prepare(
    'SELECT * FROM sessions WHERE project_id IS ? ORDER BY updated_at DESC LIMIT ?',
  )
  const listAllSessionsStmt = db.prepare('SELECT * FROM sessions ORDER BY updated_at DESC LIMIT ?')
  const touchSessionStmt = db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
  const renameSessionStmt = db.prepare('UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?')

  const insertMessageStmt = db.prepare(`
    INSERT INTO messages (
      id, session_id, role, content, thinking, status, meta_json, tokens_in, tokens_out, created_at
    ) VALUES (
      @id, @sessionId, @role, @content, @thinking, @status, @metaJson, @tokensIn, @tokensOut, @createdAt
    )
  `)
  const listMessagesStmt = db.prepare(
    'SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ?',
  )
  const getMessageStmt = db.prepare('SELECT * FROM messages WHERE id = ?')
  const finishMessageStmt = db.prepare(`
    UPDATE messages
    SET content = ?, thinking = ?, status = ?, meta_json = ?, tokens_in = ?, tokens_out = ?
    WHERE id = ?
  `)

  const insertRunStmt = db.prepare(`
    INSERT INTO runs (
      id, session_id, project_id, scenario, status, steps, truncated,
      tokens_in, tokens_out, error_code, started_at, ended_at
    ) VALUES (
      @id, @sessionId, @projectId, @scenario, @status, 0, 0, NULL, NULL, NULL, @startedAt, NULL
    )
  `)
  const finishRunStmt = db.prepare(`
    UPDATE runs
    SET status = ?, steps = ?, truncated = ?, tokens_in = ?, tokens_out = ?, error_code = ?, ended_at = ?
    WHERE id = ?
  `)
  const getRunStmt = db.prepare('SELECT * FROM runs WHERE id = ?')
  const listRunsStmt = db.prepare(
    'SELECT * FROM runs WHERE session_id = ? ORDER BY started_at DESC LIMIT ?',
  )

  return {
    createSession(session) {
      insertSessionStmt.run({
        id: session.id,
        projectId: session.projectId ?? null,
        title: session.title ?? '',
        scenario: session.scenario ?? 'chat',
        createdAt: session.createdAt ?? Date.now(),
        updatedAt: session.updatedAt ?? session.createdAt ?? Date.now(),
      })
      return this.getSession(session.id)
    },
    getSession(id) {
      return toSession(getSessionStmt.get(id))
    },
    listSessions(projectId = null, limit = 50) {
      const rows = projectId
        ? listSessionsStmt.all(projectId, limit)
        : listAllSessionsStmt.all(limit)
      return rows.map(toSession)
    },
    touchSession(id, at = Date.now()) {
      touchSessionStmt.run(at, id)
    },
    renameSession(id, title, at = Date.now()) {
      renameSessionStmt.run(title, at, id)
    },

    addMessage(message) {
      insertMessageStmt.run({
        id: message.id,
        sessionId: message.sessionId,
        role: message.role,
        content: message.content ?? '',
        thinking: message.thinking ?? '',
        status: message.status ?? null,
        metaJson: JSON.stringify(message.meta ?? {}),
        tokensIn: message.tokensIn ?? null,
        tokensOut: message.tokensOut ?? null,
        createdAt: message.createdAt ?? Date.now(),
      })
      return this.getMessage(message.id)
    },
    getMessage(id) {
      return toMessage(getMessageStmt.get(id))
    },
    listMessages(sessionId, limit = 200) {
      return listMessagesStmt.all(sessionId, limit).map(toMessage)
    },
    finishMessage(patch) {
      finishMessageStmt.run(
        patch.content ?? '',
        patch.thinking ?? '',
        patch.status ?? 'done',
        JSON.stringify(patch.meta ?? {}),
        patch.tokensIn ?? null,
        patch.tokensOut ?? null,
        patch.id,
      )
      return this.getMessage(patch.id)
    },

    createRun(run) {
      insertRunStmt.run({
        id: run.id,
        sessionId: run.sessionId ?? null,
        projectId: run.projectId ?? null,
        scenario: run.scenario ?? 'chat',
        status: run.status ?? 'running',
        startedAt: run.startedAt ?? Date.now(),
      })
      return this.getRun(run.id)
    },
    finishRun(patch) {
      finishRunStmt.run(
        patch.status ?? 'done',
        patch.steps ?? 0,
        patch.truncated ? 1 : 0,
        patch.tokensIn ?? null,
        patch.tokensOut ?? null,
        patch.errorCode ?? null,
        patch.endedAt ?? Date.now(),
        patch.id,
      )
      return this.getRun(patch.id)
    },
    getRun(id) {
      return toRun(getRunStmt.get(id))
    },
    listRuns(sessionId, limit = 20) {
      return listRunsStmt.all(sessionId, limit).map(toRun)
    },
  }
}
