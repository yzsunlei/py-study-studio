import fs from 'node:fs'
import path from 'node:path'
import { AppError, ErrorCodes } from '../errors.js'

export const DATA_DIR = '.pystudy'
export const LOCK_FILE = 'session.lock'
export const DB_FILE = 'pystudy.db'

/** 工作区根下的用户可见内容目录 */
const CONTENT_DIRS = ['notes', 'artifacts', 'kb']
/** 应用数据区内的子目录 */
const DATA_SUB_DIRS = ['logs']

function nowIso() {
  return new Date().toISOString()
}

function isInside(parent, child) {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * 工作区服务：选择、校验、初始化、恢复、会话锁。
 * 不依赖 Electron，便于单测（注入 dbFactory 与目录）。
 *
 * @param {{
 *   appDir: string,
 *   bootstrapLogDir: string,
 *   dbFactory: (file: string) => any,
 *   logger?: { info: Function, warn: Function, error: Function, setDirectory: Function, setRoots?: Function },
 *   homeDir?: string|null,
 *   forbiddenRoots?: string[],
 * }} options
 */
export function createWorkspaceService(options) {
  const { appDir, bootstrapLogDir, dbFactory, logger, homeDir = null } = options
  const forbiddenRoots = (options.forbiddenRoots ?? []).filter(Boolean)

  const state = {
    current: null,
    statusError: null,
    lastPath: null,
    previousSession: null,
  }

  const configFile = path.join(appDir, 'config.json')

  function readConfig() {
    try {
      const raw = fs.readFileSync(configFile, 'utf8')
      const parsed = JSON.parse(raw)
      return typeof parsed === 'object' && parsed ? parsed : {}
    } catch {
      return {}
    }
  }

  function writeConfig(patch) {
    const next = { ...readConfig(), ...patch }
    fs.mkdirSync(appDir, { recursive: true })
    fs.writeFileSync(configFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    return next
  }

  function getLastWorkspacePath() {
    const value = readConfig().lastWorkspace
    return typeof value === 'string' && value.length > 0 ? value : null
  }

  function dataDirOf(workspacePath) {
    return path.join(workspacePath, DATA_DIR)
  }

  function validate(targetPath) {
    if (typeof targetPath !== 'string' || targetPath.trim() === '') {
      throw new AppError(ErrorCodes.WORKSPACE_INVALID, '未选择工作区目录')
    }

    const resolved = path.resolve(targetPath)
    let stat
    try {
      stat = fs.statSync(resolved)
    } catch {
      throw new AppError(ErrorCodes.WORKSPACE_NOT_FOUND, '工作区目录不存在')
    }
    if (!stat.isDirectory()) {
      throw new AppError(ErrorCodes.WORKSPACE_NOT_DIRECTORY, '所选路径不是目录')
    }

    try {
      fs.accessSync(resolved, fs.constants.R_OK)
    } catch {
      throw new AppError(ErrorCodes.WORKSPACE_NO_PERMISSION, '没有读取该目录的权限')
    }

    for (const root of forbiddenRoots) {
      if (isInside(path.resolve(root), resolved)) {
        throw new AppError(ErrorCodes.WORKSPACE_INSIDE_APP, '不能把应用自身目录作为工作区')
      }
    }

    // 写权限探测：真正建目录并写入再删除，比 access(W_OK) 可靠
    const probeDir = dataDirOf(resolved)
    try {
      fs.mkdirSync(probeDir, { recursive: true })
      const probeFile = path.join(probeDir, '.write-probe')
      fs.writeFileSync(probeFile, 'ok', 'utf8')
      fs.unlinkSync(probeFile)
    } catch {
      throw new AppError(ErrorCodes.WORKSPACE_UNWRITABLE, '该目录不可写，请换一个位置')
    }

    return resolved
  }

  function ensureDirs(workspacePath) {
    const dataDir = dataDirOf(workspacePath)
    for (const sub of DATA_SUB_DIRS) fs.mkdirSync(path.join(dataDir, sub), { recursive: true })
    for (const sub of CONTENT_DIRS) fs.mkdirSync(path.join(workspacePath, sub), { recursive: true })
    return {
      data: dataDir,
      logs: path.join(dataDir, 'logs'),
      notes: path.join(workspacePath, 'notes'),
      artifacts: path.join(workspacePath, 'artifacts'),
      kb: path.join(workspacePath, 'kb'),
    }
  }

  function lockPathOf(workspacePath) {
    return path.join(dataDirOf(workspacePath), LOCK_FILE)
  }

  function readPreviousSession(workspacePath) {
    const lockFile = lockPathOf(workspacePath)
    try {
      const raw = fs.readFileSync(lockFile, 'utf8')
      const info = JSON.parse(raw)
      return { abnormal: true, info }
    } catch {
      return null
    }
  }

  function beginSession(workspacePath) {
    const lockFile = lockPathOf(workspacePath)
    try {
      fs.writeFileSync(
        lockFile,
        `${JSON.stringify({ pid: process.pid, startedAt: nowIso() }, null, 2)}\n`,
        'utf8',
      )
    } catch (error) {
      logger?.warn('会话锁写入失败', { message: error?.message })
    }
  }

  function endSession() {
    const current = state.current
    if (!current) return
    try {
      fs.rmSync(lockPathOf(current.path), { force: true })
    } catch {
      // 忽略
    }
    try {
      current.db?.close?.()
    } catch {
      // 忽略
    }
    state.current = null
  }

  /**
   * 打开并初始化工作区
   * @param {string} targetPath
   */
  function open(targetPath) {
    const resolved = validate(targetPath)

    // 同一路径且数据库已就绪才算重复打开；上次 db 打开失败时允许重试
    if (state.current?.path === resolved && state.current.db) return getStatus()

    if (state.current) endSession()

    const dirs = ensureDirs(resolved)
    const previousSession = readPreviousSession(resolved)
    const dbFile = path.join(dirs.data, DB_FILE)

    // 数据库不可用不阻塞工作区打开：应用可运行，但功能受限并在界面明示原因
    let db = null
    let dbError = null
    try {
      db = dbFactory(dbFile)
    } catch (error) {
      dbError = {
        code: error?.code ?? ErrorCodes.DB_OPEN_FAILED,
        message: error?.message ?? '数据库初始化失败',
      }
      logger?.error('数据库不可用', dbError)
    }

    beginSession(resolved)
    writeConfig({ lastWorkspace: resolved, configVersion: 1 })

    state.current = { path: resolved, dirs, db, dbFile, dbError }
    state.statusError = null
    state.lastPath = resolved
    state.previousSession = previousSession

    logger?.info('工作区已打开', { workspaceRoot: resolved })
    if (logger?.setDirectory) logger.setDirectory(dirs.logs)
    if (logger?.setRoots) logger.setRoots({ workspaceRoot: resolved, homeDir })

    return getStatus()
  }

  /**
   * 尝试恢复上次工作区；失败不抛错，把原因放到 status 里
   */
  function restore() {
    const last = getLastWorkspacePath()
    state.lastPath = last
    if (!last) {
      state.statusError = null
      return getStatus()
    }
    try {
      return open(last)
    } catch (error) {
      state.statusError = {
        code: error?.code ?? ErrorCodes.INTERNAL_ERROR,
        message: error?.message ?? '工作区恢复失败',
      }
      state.lastPath = last
      logger?.warn('工作区恢复失败', { code: state.statusError.code, message: state.statusError.message })
      return getStatus()
    }
  }

  function forget() {
    endSession()
    writeConfig({ lastWorkspace: null })
    state.lastPath = null
    state.statusError = null
    if (logger?.setDirectory) logger.setDirectory(bootstrapLogDir)
    return getStatus()
  }

  function getStatus() {
    const current = state.current
    return {
      workspacePath: current?.path ?? state.lastPath ?? null,
      accessible: Boolean(current),
      dbReady: Boolean(current?.db),
      dbFile: current?.dbFile ?? null,
      dbError: current?.dbError ?? null,
      dirs: current?.dirs ?? null,
      error: state.statusError,
      previousSession: state.previousSession,
    }
  }

  function getDatabase() {
    return state.current?.db ?? null
  }

  function getWorkspacePath() {
    return state.current?.path ?? null
  }

  return {
    getStatus,
    restore,
    open,
    forget,
    endSession,
    validate,
    getDatabase,
    getWorkspacePath,
    getLastWorkspacePath,
    dataDirOf,
  }
}
