/**
 * 代码浏览服务（13）：文件树、只读读取、符号列表与文件引用关系。
 * 只读且限定在项目根内；大文件截断并明确返回。
 */

import fsDefault from 'node:fs'
import path from 'node:path'
import { AppError, ErrorCodes } from '../errors.js'

const IGNORED_DIRS = new Set([
  '.git',
  '.pystudy',
  'node_modules',
  'dist',
  'dist-electron',
  'release',
  'build',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  'target',
])

const MAX_READ_BYTES = 512 * 1024

function normalizeRelative(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
}

/**
 * @param {{ getDatabase: () => any, project: any, fs?: typeof fsDefault }} options
 */
export function createCodeService(options) {
  const { getDatabase, project, fs = fsDefault } = options
  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '代码浏览服务缺少数据库入口')

  function resolveRoot(projectId) {
    const root = project?.getProjectRoot?.(projectId ?? null) ?? null
    if (!root) throw new AppError(ErrorCodes.NO_PROJECT_CONTEXT, '当前没有项目，无法浏览代码')
    return path.resolve(root)
  }

  function resolveInside(projectId, relativePath, { allowRoot = false } = {}) {
    const root = resolveRoot(projectId)
    const rel = normalizeRelative(relativePath)
    if (!allowRoot && rel === '') throw new AppError(ErrorCodes.CODE_INVALID, '未提供文件路径')
    if (path.isAbsolute(rel) || rel.split('/').includes('..')) {
      throw new AppError(ErrorCodes.CODE_INVALID, `路径非法：${rel}`)
    }
    const abs = path.resolve(root, rel)
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      throw new AppError(ErrorCodes.CODE_INVALID, '路径超出项目范围')
    }
    return { root, rel, abs }
  }

  function tree(input = {}) {
    const projectId = input.projectId ?? null
    const { rel, abs } = resolveInside(projectId, input.dir ?? '', { allowRoot: true })
    if (!fs.existsSync(abs)) throw new AppError(ErrorCodes.CODE_NOT_FOUND, `目录不存在：${rel || '.'}`)
    const stat = fs.statSync(abs)
    if (!stat.isDirectory()) throw new AppError(ErrorCodes.CODE_INVALID, '目标不是目录')

    const entries = fs
      .readdirSync(abs, { withFileTypes: true })
      .filter((entry) => !IGNORED_DIRS.has(entry.name))
      .filter((entry) => !entry.name.startsWith('.DS_Store'))
      .map((entry) => {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name
        let size = 0
        try {
          size = entry.isDirectory() ? 0 : fs.statSync(path.join(abs, entry.name)).size
        } catch {
          size = 0
        }
        return {
          name: entry.name,
          path: childRel,
          type: entry.isDirectory() ? 'dir' : 'file',
          size,
        }
      })
      .sort((left, right) => {
        if (left.type !== right.type) return left.type === 'dir' ? -1 : 1
        return left.name.localeCompare(right.name)
      })

    return { path: rel, entries }
  }

  function read(input = {}) {
    const projectId = input.projectId ?? null
    const { rel, abs } = resolveInside(projectId, input.path)
    if (!fs.existsSync(abs)) throw new AppError(ErrorCodes.CODE_NOT_FOUND, `文件不存在：${rel}`)
    const stat = fs.statSync(abs)
    if (!stat.isFile()) throw new AppError(ErrorCodes.CODE_INVALID, '目标不是文件')
    if (stat.size > MAX_READ_BYTES) {
      const buffer = Buffer.alloc(MAX_READ_BYTES)
      const fd = fs.openSync(abs, 'r')
      try {
        fs.readSync(fd, buffer, 0, MAX_READ_BYTES, 0)
      } finally {
        fs.closeSync(fd)
      }
      return { path: rel, content: buffer.toString('utf8'), size: stat.size, truncated: true }
    }
    return { path: rel, content: fs.readFileSync(abs, 'utf8'), size: stat.size, truncated: false }
  }

  function symbols(input = {}) {
    const projectId = input.projectId ?? null
    const { rel } = resolveInside(projectId, input.path)
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法读取符号')
    const rows = db
      .prepare(
        `SELECT s.name, s.kind, s.start_line, s.end_line
         FROM index_symbols s JOIN index_files f ON f.id = s.file_id
         WHERE f.project_id = ? AND f.path = ?
         ORDER BY s.start_line ASC LIMIT 500`,
      )
      .all(projectId, rel)
    return rows.map((row) => ({
      name: row.name,
      kind: row.kind,
      startLine: row.start_line,
      endLine: row.end_line,
    }))
  }

  /** 文件级引用关系：谁引用我（incoming）与我引用谁（outgoing） */
  function callers(input = {}) {
    const projectId = input.projectId ?? null
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法读取引用关系')

    let targetPath = input.path ? resolveInside(projectId, input.path).rel : null
    if (!targetPath && input.symbol) {
      const row = db
        .prepare(
          `SELECT f.path FROM index_symbols s JOIN index_files f ON f.id = s.file_id
           WHERE s.name = ? AND f.project_id = ? LIMIT 1`,
        )
        .get(String(input.symbol), projectId)
      targetPath = row?.path ?? null
    }
    if (!targetPath) throw new AppError(ErrorCodes.CODE_NOT_FOUND, '未找到符号或文件')

    const incoming = db
      .prepare(
        `SELECT DISTINCT from_path AS path, kind FROM index_edges
         WHERE project_id = ? AND to_path = ? LIMIT 50`,
      )
      .all(projectId, targetPath)
    const outgoing = db
      .prepare(
        `SELECT DISTINCT to_path AS path, kind FROM index_edges
         WHERE project_id = ? AND from_path = ? AND to_path IS NOT NULL LIMIT 50`,
      )
      .all(projectId, targetPath)

    return {
      path: targetPath,
      symbol: input.symbol ?? null,
      incoming: incoming.map((row) => ({ path: row.path, kind: row.kind ?? null })),
      outgoing: outgoing.map((row) => ({ path: row.path, kind: row.kind ?? null })),
    }
  }

  return { tree, read, symbols, callers }
}
