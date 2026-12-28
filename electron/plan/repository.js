/**
 * 学习计划的仓储：目标、任务与复盘报告。
 * 只做 SQL 映射，状态校验与业务规则在 planService / reviewService。
 */

function parseJson(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function toGoal(row) {
  if (!row) return null
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? '',
    projectId: row.project_id ?? null,
    status: row.status,
    targetDate: row.target_date ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    taskCount: row.task_count ?? 0,
    doneCount: row.done_count ?? 0,
  }
}

function toTask(row) {
  if (!row) return null
  return {
    id: row.id,
    goalId: row.goal_id ?? null,
    title: row.title,
    kind: row.kind,
    status: row.status,
    dueAt: row.due_at ?? null,
    source: parseJson(row.source_json, null),
    artifactId: row.artifact_id ?? null,
    practiceItemId: row.practice_item_id ?? null,
    completedBy: row.completed_by ?? null,
    completedAt: row.completed_at ?? null,
    failCount: row.fail_count ?? 0,
    createdAt: row.created_at,
  }
}

function toReport(row) {
  if (!row) return null
  return {
    id: row.id,
    period: row.period,
    startAt: row.start_at,
    endAt: row.end_at,
    content: row.content ?? '',
    stats: parseJson(row.stats_json, {}),
    createdAt: row.created_at,
  }
}

export function createPlanRepository(db) {
  const insertGoalStmt = db.prepare(`
    INSERT INTO learning_goals (id, title, description, project_id, status, target_date, created_at, updated_at)
    VALUES (@id, @title, @description, @project_id, @status, @target_date, @created_at, @updated_at)
  `)
  const updateGoalStmt = db.prepare(`
    UPDATE learning_goals
    SET title = @title, description = @description, project_id = @project_id,
        status = @status, target_date = @target_date, updated_at = @updated_at
    WHERE id = @id
  `)
  const getGoalStmt = db.prepare('SELECT * FROM learning_goals WHERE id = @id')
  const listGoalsStmt = db.prepare(`
    SELECT g.*,
      (SELECT COUNT(*) FROM learning_tasks t WHERE t.goal_id = g.id) AS task_count,
      (SELECT COUNT(*) FROM learning_tasks t WHERE t.goal_id = g.id AND t.status = 'done') AS done_count
    FROM learning_goals g
    ORDER BY CASE g.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, g.updated_at DESC
  `)
  const removeGoalStmt = db.prepare('DELETE FROM learning_goals WHERE id = @id')

  const insertTaskStmt = db.prepare(`
    INSERT INTO learning_tasks
      (id, goal_id, title, kind, status, due_at, source_json, artifact_id, practice_item_id,
       completed_by, completed_at, fail_count, created_at)
    VALUES
      (@id, @goal_id, @title, @kind, @status, @due_at, @source_json, @artifact_id, @practice_item_id,
       @completed_by, @completed_at, @fail_count, @created_at)
  `)
  const updateTaskStmt = db.prepare(`
    UPDATE learning_tasks
    SET goal_id = @goal_id, title = @title, kind = @kind, status = @status, due_at = @due_at,
        source_json = @source_json, artifact_id = @artifact_id, practice_item_id = @practice_item_id,
        completed_by = @completed_by, completed_at = @completed_at, fail_count = @fail_count
    WHERE id = @id
  `)
  const getTaskStmt = db.prepare('SELECT * FROM learning_tasks WHERE id = @id')
  const removeTaskStmt = db.prepare('DELETE FROM learning_tasks WHERE id = @id')
  const listTasksStmt = db.prepare(`
    SELECT * FROM learning_tasks
    WHERE (@goal_id IS NULL OR goal_id = @goal_id)
      AND (@status IS NULL OR status = @status)
      AND (@from IS NULL OR (due_at IS NOT NULL AND due_at >= @from))
      AND (@to IS NULL OR (due_at IS NOT NULL AND due_at <= @to))
    ORDER BY COALESCE(due_at, 0) ASC, created_at ASC
  `)
  const listBoardTasksStmt = db.prepare(`
    SELECT * FROM learning_tasks
    WHERE status != 'done' OR (@from IS NOT NULL AND completed_at >= @from)
    ORDER BY COALESCE(due_at, 0) ASC, created_at ASC
  `)
  const detachGoalTasksStmt = db.prepare('UPDATE learning_tasks SET goal_id = NULL WHERE goal_id = @goal_id')
  const removeGoalTasksStmt = db.prepare('DELETE FROM learning_tasks WHERE goal_id = @goal_id')
  const findArtifactTaskStmt = db.prepare(`
    SELECT * FROM learning_tasks
    WHERE status IN ('todo', 'doing') AND kind IN ('lab', 'practice')
    ORDER BY CASE status WHEN 'doing' THEN 0 ELSE 1 END, COALESCE(due_at, 0) ASC, created_at ASC
    LIMIT 1
  `)

  const getReportStmt = db.prepare('SELECT * FROM review_reports WHERE id = @id')
  const findReportStmt = db.prepare(
    'SELECT * FROM review_reports WHERE period = @period AND start_at = @start_at',
  )
  const insertReportStmt = db.prepare(`
    INSERT INTO review_reports (id, period, start_at, end_at, content, stats_json, created_at)
    VALUES (@id, @period, @start_at, @end_at, @content, @stats_json, @created_at)
  `)
  const updateReportStmt = db.prepare(`
    UPDATE review_reports SET end_at = @end_at, content = @content, stats_json = @stats_json
    WHERE id = @id
  `)
  const listReportsStmt = db.prepare(
    'SELECT * FROM review_reports ORDER BY start_at DESC LIMIT @limit',
  )

  return {
    insertGoal(record) {
      insertGoalStmt.run({
        id: record.id,
        title: record.title,
        description: record.description ?? '',
        project_id: record.projectId ?? null,
        status: record.status ?? 'active',
        target_date: record.targetDate ?? null,
        created_at: record.createdAt,
        updated_at: record.updatedAt,
      })
      return this.getGoal(record.id)
    },
    updateGoal(record) {
      updateGoalStmt.run({
        id: record.id,
        title: record.title,
        description: record.description ?? '',
        project_id: record.projectId ?? null,
        status: record.status ?? 'active',
        target_date: record.targetDate ?? null,
        updated_at: record.updatedAt,
      })
      return this.getGoal(record.id)
    },
    getGoal(id) {
      return toGoal(getGoalStmt.get({ id }))
    },
    listGoals() {
      return listGoalsStmt.all().map(toGoal)
    },
    removeGoal(id) {
      removeGoalStmt.run({ id })
    },

    insertTask(record) {
      insertTaskStmt.run({
        id: record.id,
        goal_id: record.goalId ?? null,
        title: record.title,
        kind: record.kind,
        status: record.status ?? 'todo',
        due_at: record.dueAt ?? null,
        source_json: record.source ? JSON.stringify(record.source) : null,
        artifact_id: record.artifactId ?? null,
        practice_item_id: record.practiceItemId ?? null,
        completed_by: record.completedBy ?? null,
        completed_at: record.completedAt ?? null,
        fail_count: record.failCount ?? 0,
        created_at: record.createdAt,
      })
      return this.getTask(record.id)
    },
    updateTask(record) {
      updateTaskStmt.run({
        id: record.id,
        goal_id: record.goalId ?? null,
        title: record.title,
        kind: record.kind,
        status: record.status ?? 'todo',
        due_at: record.dueAt ?? null,
        source_json: record.source ? JSON.stringify(record.source) : null,
        artifact_id: record.artifactId ?? null,
        practice_item_id: record.practiceItemId ?? null,
        completed_by: record.completedBy ?? null,
        completed_at: record.completedAt ?? null,
        fail_count: record.failCount ?? 0,
      })
      return this.getTask(record.id)
    },
    getTask(id) {
      return toTask(getTaskStmt.get({ id }))
    },
    removeTask(id) {
      removeTaskStmt.run({ id })
    },
    listTasks(query = {}) {
      return listTasksStmt
        .all({
          goal_id: query.goalId ?? null,
          status: query.status ?? null,
          from: query.from ?? null,
          to: query.to ?? null,
        })
        .map(toTask)
    },
    listBoardTasks(from) {
      return listBoardTasksStmt.all({ from: from ?? null }).map(toTask)
    },
    detachGoalTasks(goalId) {
      detachGoalTasksStmt.run({ goal_id: goalId })
    },
    removeGoalTasks(goalId) {
      removeGoalTasksStmt.run({ goal_id: goalId })
    },
    findArtifactTask() {
      return toTask(findArtifactTaskStmt.get())
    },

    getReport(id) {
      return toReport(getReportStmt.get({ id }))
    },
    findReport(period, startAt) {
      return toReport(findReportStmt.get({ period, start_at: startAt }))
    },
    insertReport(record) {
      insertReportStmt.run({
        id: record.id,
        period: record.period,
        start_at: record.startAt,
        end_at: record.endAt,
        content: record.content ?? '',
        stats_json: JSON.stringify(record.stats ?? {}),
        created_at: record.createdAt,
      })
      return this.getReport(record.id)
    },
    updateReport(record) {
      updateReportStmt.run({
        id: record.id,
        end_at: record.endAt,
        content: record.content ?? '',
        stats_json: JSON.stringify(record.stats ?? {}),
      })
      return this.getReport(record.id)
    },
    listReports(limit = 30) {
      return listReportsStmt.all({ limit }).map(toReport)
    },
  }
}
