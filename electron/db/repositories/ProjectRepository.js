/**
 * 项目登记的数据访问层：仅做 SQL 与字段映射，不含校验与业务判断。
 * `stack_json` 原样保存技术栈识别结果，读取时解析为对象。
 */

/** 项目状态与 06 索引模块共用同一枚举 */
export const PROJECT_STATUSES = ['idle', 'pending', 'indexing', 'ready', 'failed']

/** 「上次打开的项目」存于 settings，重启后按它恢复 */
const CURRENT_KEY = 'project.current'

function toProject(row) {
  if (!row) return null
  let stack = null
  try {
    stack = row.stack_json ? JSON.parse(row.stack_json) : null
  } catch {
    stack = null
  }
  return {
    id: row.id,
    name: row.name ?? '',
    rootPath: row.root_path,
    stack,
    indexStatus: PROJECT_STATUSES.includes(row.index_status) ? row.index_status : 'idle',
    createdAt: row.created_at ?? null,
    lastOpenedAt: row.last_opened_at ?? null,
  }
}

/**
 * @param {any} db better-sqlite3 实例
 */
export function createProjectRepository(db) {
  const listStmt = db.prepare(
    'SELECT * FROM projects ORDER BY last_opened_at DESC, created_at DESC',
  )
  const getStmt = db.prepare('SELECT * FROM projects WHERE id = ?')
  const byRootStmt = db.prepare('SELECT * FROM projects WHERE root_path = ?')
  const insertStmt = db.prepare(`
    INSERT INTO projects (id, name, root_path, stack_json, index_status, created_at, last_opened_at)
    VALUES (@id, @name, @rootPath, @stackJson, @indexStatus, @createdAt, @lastOpenedAt)
  `)
  const renameStmt = db.prepare('UPDATE projects SET name = ? WHERE id = ?')
  const stackStmt = db.prepare('UPDATE projects SET stack_json = ? WHERE id = ?')
  const statusStmt = db.prepare('UPDATE projects SET index_status = ? WHERE id = ?')
  const touchStmt = db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?')
  const deleteStmt = db.prepare('DELETE FROM projects WHERE id = ?')

  const settingGetStmt = db.prepare('SELECT value FROM settings WHERE key = ?')
  const settingUpsertStmt = db.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `)
  const settingDeleteStmt = db.prepare('DELETE FROM settings WHERE key = ?')

  return {
    list() {
      return listStmt.all().map(toProject)
    },
    get(id) {
      return toProject(getStmt.get(id))
    },
    getByRoot(rootPath) {
      return toProject(byRootStmt.get(rootPath))
    },
    insert(project) {
      const now = Date.now()
      insertStmt.run({
        id: project.id,
        name: project.name,
        rootPath: project.rootPath,
        stackJson: project.stack ? JSON.stringify(project.stack) : null,
        indexStatus: PROJECT_STATUSES.includes(project.indexStatus) ? project.indexStatus : 'idle',
        createdAt: project.createdAt ?? now,
        lastOpenedAt: project.lastOpenedAt ?? null,
      })
      return this.get(project.id)
    },
    setName(id, name) {
      renameStmt.run(name, id)
    },
    setStack(id, stack) {
      stackStmt.run(stack ? JSON.stringify(stack) : null, id)
    },
    setIndexStatus(id, status) {
      statusStmt.run(PROJECT_STATUSES.includes(status) ? status : 'idle', id)
    },
    touch(id) {
      touchStmt.run(Date.now(), id)
    },
    remove(id) {
      deleteStmt.run(id)
    },
    getCurrentProjectId() {
      return settingGetStmt.get(CURRENT_KEY)?.value ?? null
    },
    setCurrentProjectId(id) {
      if (!id) {
        settingDeleteStmt.run(CURRENT_KEY)
        return
      }
      settingUpsertStmt.run(CURRENT_KEY, id, Date.now())
    },
  }
}
