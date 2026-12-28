/**
 * 学习画像（14）：可读、可改的键值，只允许白名单键，值大小受限。
 */

import { AppError, ErrorCodes } from '../errors.js'

export const PROFILE_KEYS = ['preferences', 'weak_points', 'mastered', 'rhythm']

const MAX_VALUE_CHARS = 4000

function parseJson(value, fallback = null) {
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

/**
 * @param {{ getDatabase: () => any, now?: () => number }} options
 */
export function createProfileService(options) {
  const { getDatabase, now = () => Date.now() } = options
  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '画像服务缺少数据库入口')

  let statements = null
  let statementsDb = null

  function stmt() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法读写画像')
    if (!statements || statementsDb !== db) {
      statements = {
        list: db.prepare('SELECT * FROM learner_profile ORDER BY key ASC'),
        upsert: db.prepare(`
          INSERT INTO learner_profile (key, value_json, updated_at)
          VALUES (@key, @value_json, @updated_at)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
        `),
        remove: db.prepare('DELETE FROM learner_profile WHERE key = @key'),
      }
      statementsDb = db
    }
    return statements
  }

  function get() {
    const profile = {}
    for (const row of stmt().list.all()) {
      profile[row.key] = parseJson(row.value_json, null)
    }
    return profile
  }

  function set(input = {}) {
    const key = String(input.key ?? '').trim()
    if (!PROFILE_KEYS.includes(key)) {
      throw new AppError(ErrorCodes.MEMORY_INVALID, `不支持的画像键：${key}`)
    }
    const serialized = JSON.stringify(input.value ?? null)
    if (serialized.length > MAX_VALUE_CHARS) {
      throw new AppError(ErrorCodes.MEMORY_INVALID, '画像条目过大，请拆分或精简')
    }
    stmt().upsert.run({ key, value_json: serialized, updated_at: now() })
    return get()
  }

  function remove(input = {}) {
    const key = String(input.key ?? '').trim()
    if (!PROFILE_KEYS.includes(key)) {
      throw new AppError(ErrorCodes.MEMORY_INVALID, `不支持的画像键：${key}`)
    }
    stmt().remove.run({ key })
    return get()
  }

  return { get, set, remove }
}
