/**
 * 练习仓储：题目、作答与复习调度。
 * 判分与调度规则在 grader / scheduler / practiceService，这里只做映射。
 */

function parseJson(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function toItem(row) {
  if (!row) return null
  return {
    id: row.id,
    goalId: row.goal_id ?? null,
    projectId: row.project_id ?? null,
    taskId: row.task_id ?? null,
    kind: row.kind,
    prompt: row.prompt,
    answer: parseJson(row.answer_json, {}),
    explanation: row.explanation ?? '',
    sources: parseJson(row.sources_json, []),
    difficulty: row.difficulty ?? 1,
    createdAt: row.created_at,
    schedule: row.due_at === undefined
      ? null
      : {
          dueAt: row.due_at ?? null,
          stability: row.stability ?? null,
          difficulty: row.schedule_difficulty ?? null,
          reps: row.reps ?? 0,
          lapses: row.lapses ?? 0,
          lastReviewedAt: row.last_reviewed_at ?? null,
        },
  }
}

function toAttempt(row) {
  if (!row) return null
  return {
    id: row.id,
    itemId: row.item_id ?? null,
    answer: parseJson(row.answer_json, null),
    correct: row.correct === 1,
    score: row.score ?? 0,
    feedback: row.feedback ?? '',
    durationMs: row.duration_ms ?? null,
    createdAt: row.created_at,
  }
}

function toSchedule(row) {
  if (!row) return null
  return {
    itemId: row.item_id,
    stability: row.stability,
    difficulty: row.difficulty,
    reps: row.reps ?? 0,
    lapses: row.lapses ?? 0,
    dueAt: row.due_at ?? null,
    lastReviewedAt: row.last_reviewed_at ?? null,
  }
}

export function createPracticeRepository(db) {
  const insertItemStmt = db.prepare(`
    INSERT INTO practice_items
      (id, goal_id, project_id, task_id, kind, prompt, answer_json, explanation, sources_json, difficulty, created_at)
    VALUES
      (@id, @goal_id, @project_id, @task_id, @kind, @prompt, @answer_json, @explanation, @sources_json, @difficulty, @created_at)
  `)
  const updateItemStmt = db.prepare(`
    UPDATE practice_items
    SET goal_id = @goal_id, project_id = @project_id, task_id = @task_id, kind = @kind,
        prompt = @prompt, answer_json = @answer_json, explanation = @explanation,
        sources_json = @sources_json, difficulty = @difficulty
    WHERE id = @id
  `)
  const getItemStmt = db.prepare(`
    SELECT i.*, s.due_at, s.stability, s.difficulty AS schedule_difficulty,
           s.reps, s.lapses, s.last_reviewed_at
    FROM practice_items i
    LEFT JOIN review_schedules s ON s.item_id = i.id
    WHERE i.id = @id
  `)
  const removeItemStmt = db.prepare('DELETE FROM practice_items WHERE id = @id')

  const listItemsStmt = db.prepare(`
    SELECT i.*, s.due_at, s.stability, s.difficulty AS schedule_difficulty,
           s.reps, s.lapses, s.last_reviewed_at
    FROM practice_items i
    LEFT JOIN review_schedules s ON s.item_id = i.id
    WHERE (@goal_id IS NULL OR i.goal_id = @goal_id)
      AND (@due = 0 OR (s.due_at IS NOT NULL AND s.due_at <= @now))
      AND (@weak = 0 OR EXISTS (
        SELECT 1 FROM practice_attempts a WHERE a.item_id = i.id AND a.correct = 0
      ))
    ORDER BY COALESCE(s.due_at, i.created_at) ASC
    LIMIT @limit
  `)

  const insertAttemptStmt = db.prepare(`
    INSERT INTO practice_attempts
      (id, item_id, answer_json, correct, score, feedback, duration_ms, created_at)
    VALUES
      (@id, @item_id, @answer_json, @correct, @score, @feedback, @duration_ms, @created_at)
  `)
  const listAttemptsStmt = db.prepare(
    'SELECT * FROM practice_attempts WHERE item_id = @item_id ORDER BY created_at DESC LIMIT @limit',
  )
  const recentAttemptsStmt = db.prepare(
    'SELECT * FROM practice_attempts ORDER BY created_at DESC LIMIT @limit',
  )

  const getScheduleStmt = db.prepare('SELECT * FROM review_schedules WHERE item_id = @item_id')
  const upsertScheduleStmt = db.prepare(`
    INSERT INTO review_schedules (item_id, stability, difficulty, reps, lapses, due_at, last_reviewed_at)
    VALUES (@item_id, @stability, @difficulty, @reps, @lapses, @due_at, @last_reviewed_at)
    ON CONFLICT(item_id) DO UPDATE SET
      stability = excluded.stability,
      difficulty = excluded.difficulty,
      reps = excluded.reps,
      lapses = excluded.lapses,
      due_at = excluded.due_at,
      last_reviewed_at = excluded.last_reviewed_at
  `)
  const listSchedulesStmt = db.prepare('SELECT * FROM review_schedules')

  return {
    insertItem(record) {
      insertItemStmt.run({
        id: record.id,
        goal_id: record.goalId ?? null,
        project_id: record.projectId ?? null,
        task_id: record.taskId ?? null,
        kind: record.kind,
        prompt: record.prompt,
        answer_json: JSON.stringify(record.answer ?? {}),
        explanation: record.explanation ?? '',
        sources_json: JSON.stringify(record.sources ?? []),
        difficulty: record.difficulty ?? 1,
        created_at: record.createdAt,
      })
      return this.getItem(record.id)
    },
    updateItem(record) {
      updateItemStmt.run({
        id: record.id,
        goal_id: record.goalId ?? null,
        project_id: record.projectId ?? null,
        task_id: record.taskId ?? null,
        kind: record.kind,
        prompt: record.prompt,
        answer_json: JSON.stringify(record.answer ?? {}),
        explanation: record.explanation ?? '',
        sources_json: JSON.stringify(record.sources ?? []),
        difficulty: record.difficulty ?? 1,
      })
      return this.getItem(record.id)
    },
    getItem(id) {
      return toItem(getItemStmt.get({ id }))
    },
    removeItem(id) {
      removeItemStmt.run({ id })
    },
    listItems(query = {}) {
      return listItemsStmt
        .all({
          goal_id: query.goalId ?? null,
          due: query.due === true ? 1 : 0,
          now: query.now ?? Date.now(),
          weak: query.weak === true ? 1 : 0,
          limit: query.limit ?? 100,
        })
        .map(toItem)
    },
    insertAttempt(record) {
      insertAttemptStmt.run({
        id: record.id,
        item_id: record.itemId,
        answer_json: JSON.stringify(record.answer ?? null),
        correct: record.correct ? 1 : 0,
        score: record.score ?? 0,
        feedback: record.feedback ?? '',
        duration_ms: record.durationMs ?? null,
        created_at: record.createdAt,
      })
      return toAttempt(listAttemptsStmt.get({ item_id: record.itemId, limit: 1 }))
    },
    listAttempts(itemId, limit = 20) {
      return listAttemptsStmt.all({ item_id: itemId, limit }).map(toAttempt)
    },
    listRecentAttempts(limit = 500) {
      return recentAttemptsStmt.all({ limit }).map(toAttempt)
    },
    getSchedule(itemId) {
      return toSchedule(getScheduleStmt.get({ item_id: itemId }))
    },
    upsertSchedule(record) {
      upsertScheduleStmt.run({
        item_id: record.itemId,
        stability: record.stability,
        difficulty: record.difficulty,
        reps: record.reps ?? 0,
        lapses: record.lapses ?? 0,
        due_at: record.dueAt ?? null,
        last_reviewed_at: record.lastReviewedAt ?? null,
      })
      return this.getSchedule(record.itemId)
    },
    listSchedules() {
      return listSchedulesStmt.all().map(toSchedule)
    },
  }
}
