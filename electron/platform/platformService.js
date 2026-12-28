/**
 * 平台服务（14）：全量备份、恢复与手动检查更新。
 * 备份使用 VACUUM INTO 生成一致性副本；恢复先写 .restore 文件，重启后生效。
 */

import fsDefault from 'node:fs'
import path from 'node:path'
import { AppError, ErrorCodes } from '../errors.js'

const SQLITE_HEADER = 'SQLite format 3'

function compareVersions(left, right) {
  const normalize = (value) =>
    String(value ?? '')
      .replace(/^v/i, '')
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0)
  const a = normalize(left)
  const b = normalize(right)
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   getDatabasePath: () => string|null,
 *   fs?: typeof fsDefault,
 *   now?: () => number,
 *   currentVersion: string,
 *   manifestUrl?: string|null,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export function createPlatformService(options) {
  const {
    getDatabase,
    getDatabasePath,
    fs = fsDefault,
    now = () => Date.now(),
    currentVersion = '0.0.0',
    manifestUrl = null,
    fetchImpl = globalThis.fetch,
  } = options

  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '平台服务缺少数据库入口')

  function backup(input = {}) {
    const dir = String(input.dir ?? '').trim()
    if (!dir) throw new AppError(ErrorCodes.BACKUP_FAILED, '未指定备份目录')
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.BACKUP_FAILED, '数据库不可用，无法备份')
    try {
      fs.mkdirSync(dir, { recursive: true })
      const target = path.join(dir, `pystudy-backup-${now()}.db`)
      db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`)
      const size = fs.statSync(target).size
      return { path: target, size, createdAt: now() }
    } catch (error) {
      throw new AppError(ErrorCodes.BACKUP_FAILED, `备份失败：${error.message}`)
    }
  }

  function restore(input = {}) {
    const sourcePath = String(input.path ?? '').trim()
    if (!sourcePath) throw new AppError(ErrorCodes.RESTORE_FAILED, '未指定备份文件')
    if (!fs.existsSync(sourcePath)) {
      throw new AppError(ErrorCodes.RESTORE_FAILED, '备份文件不存在')
    }
    const header = Buffer.alloc(15)
    const fd = fs.openSync(sourcePath, 'r')
    try {
      fs.readSync(fd, header, 0, 15, 0)
    } finally {
      fs.closeSync(fd)
    }
    if (header.toString('utf8') !== SQLITE_HEADER) {
      throw new AppError(ErrorCodes.RESTORE_FAILED, '不是有效的 SQLite 备份文件')
    }

    const dbPath = getDatabasePath()
    if (!dbPath) throw new AppError(ErrorCodes.RESTORE_FAILED, '当前没有打开的工作区数据库')
    const target = `${dbPath}.restore`
    try {
      fs.copyFileSync(sourcePath, target)
    } catch (error) {
      throw new AppError(ErrorCodes.RESTORE_FAILED, `写入恢复文件失败：${error.message}`)
    }
    return { path: target, needsRestart: true }
  }

  async function checkUpdate() {
    const url = String(manifestUrl ?? '').trim()
    if (!url) {
      return { configured: false, currentVersion, hasUpdate: false }
    }
    try {
      const response = await fetchImpl(url, {
        headers: { accept: 'application/json' },
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      const latest = String(payload?.version ?? '').trim()
      if (!latest) throw new Error('版本信息缺失')
      return {
        configured: true,
        currentVersion,
        latest,
        hasUpdate: compareVersions(latest, currentVersion) > 0,
        url: payload?.url ?? null,
        notes: payload?.notes ?? '',
      }
    } catch (error) {
      throw new AppError(ErrorCodes.UPDATE_CHECK_FAILED, `检查更新失败：${error.message}`)
    }
  }

  return { backup, restore, checkUpdate }
}
