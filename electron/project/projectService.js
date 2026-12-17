import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { createProjectRepository } from '../db/repositories/ProjectRepository.js'
import { DATA_DIR } from '../workspace/workspaceService.js'
import { detectStack } from './stackDetector.js'

/**
 * 项目服务：登记、切换、技术栈、克隆、移除。
 * 依赖全部可注入，单测可用临时目录与假仓储，无需 better-sqlite3。
 */

/** 克隆地址只接受常见的远端仓库形式，避免把任意命令拼进 git */
const REPO_URL_PATTERN = /^(?:https?|ssh|git):\/\/\S+$|^git@[^\s:]+:\S+$/i

function isInside(parent, child) {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function realpathOf(target) {
  try {
    const native = fs.realpathSync.native ?? fs.realpathSync
    return native(target)
  } catch {
    return null
  }
}

function isAccessibleDirectory(target) {
  try {
    return fs.statSync(target).isDirectory()
  } catch {
    return false
  }
}

/** 系统目录与用户主目录根部不能作为项目 */
function isForbiddenDir(target, homeDir) {
  const resolved = path.resolve(target)
  if (resolved === path.parse(resolved).root) return true

  const lowered = resolved.toLowerCase()
  const windowsForbidden = [
    'c:\\windows',
    'c:\\program files',
    'c:\\program files (x86)',
    'c:\\programdata',
    'c:\\users',
    'c:\\$recycle.bin',
  ]
  if (process.platform === 'win32') {
    if (windowsForbidden.includes(lowered)) return true
  } else {
    const posixForbidden = ['/system', '/usr', '/etc', '/bin', '/sbin', '/var', '/tmp', '/library', '/applications', '/dev', '/proc']
    if (posixForbidden.includes(lowered)) return true
  }

  if (homeDir && resolved === path.resolve(homeDir)) return true
  return false
}

function normalizeName(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text === '' ? null : text.slice(0, 80)
}

function shellQuote(value) {
  if (process.platform === 'win32') return `"${value.replace(/"/g, '\\"')}"`
  return `'${value.replace(/'/g, "'\\''")}'`
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   workspace?: any,
 *   exec?: any,
 *   logger?: { info: Function, warn: Function, error: Function }|null,
 *   homeDir?: string|null,
 *   appDir?: string|null,
 *   createRepository?: (db: any) => any,
 *   onIndexRequest?: ((projectId: string, reason: string) => void)|null,
 *   onProjectRemoved?: ((projectId: string) => void)|null,
 * }} options
 */
export function createProjectService(options) {
  const {
    getDatabase,
    workspace = null,
    exec = null,
    logger = null,
    homeDir = null,
    onIndexRequest = null,
    onProjectRemoved = null,
  } = options
  const createRepository = options.createRepository ?? ((db) => createProjectRepository(db))

  const state = {
    currentId: null,
    error: null,
  }

  let repository = null
  let repositoryDb = null

  function repo() {
    const db = getDatabase()
    if (!db) {
      throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法管理项目')
    }
    if (!repository || repositoryDb !== db) {
      repository = createRepository(db)
      repositoryDb = db
    }
    return repository
  }

  function hasDatabase() {
    try {
      return Boolean(getDatabase())
    } catch {
      return false
    }
  }

  function runningCountByProject() {
    const counts = {}
    if (!exec?.list) return counts
    for (const record of exec.list({ activeOnly: true, limit: 200 })) {
      if (record.projectId) counts[record.projectId] = (counts[record.projectId] ?? 0) + 1
    }
    return counts
  }

  function decorate(project, runningCounts) {
    return {
      ...project,
      accessible: isAccessibleDirectory(project.rootPath),
      runningCount: runningCounts[project.id] ?? 0,
    }
  }

  /**
   * 校验一个本地目录能否登记为项目
   * @param {unknown} inputPath
   * @returns {string} realpath
   */
  function validateDirectory(inputPath) {
    if (typeof inputPath !== 'string' || inputPath.trim() === '') {
      throw new AppError(ErrorCodes.PROJECT_INVALID, '未选择项目目录')
    }

    const resolved = path.resolve(inputPath)
    let stat
    try {
      stat = fs.statSync(resolved)
    } catch {
      throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '目录不存在或不可访问')
    }
    if (!stat.isDirectory()) {
      throw new AppError(ErrorCodes.PROJECT_NOT_DIRECTORY, '请选择具体项目目录')
    }
    try {
      fs.accessSync(resolved, fs.constants.R_OK)
    } catch {
      throw new AppError(ErrorCodes.PROJECT_NO_PERMISSION, '没有读取该目录的权限')
    }
    if (isForbiddenDir(resolved, homeDir)) {
      throw new AppError(ErrorCodes.PROJECT_FORBIDDEN_DIR, '这是系统目录或用户主目录，请选择具体项目目录')
    }

    const workspacePath = workspace?.getWorkspacePath?.() ?? null
    if (workspacePath) {
      const wsResolved = path.resolve(workspacePath)
      const dataDir = path.join(wsResolved, DATA_DIR)
      if (isInside(dataDir, resolved) || resolved === wsResolved) {
        throw new AppError(
          ErrorCodes.PROJECT_WORKSPACE_INSIDE,
          '不能把工作区自身或其 .pystudy/ 作为项目，请选择具体项目目录',
        )
      }
      if (isInside(resolved, dataDir)) {
        throw new AppError(ErrorCodes.PROJECT_WORKSPACE_INSIDE, '不能把工作区所在目录作为项目，请选择具体项目目录')
      }
    }

    return realpathOf(resolved) ?? resolved
  }

  function status() {
    if (!hasDatabase()) {
      return {
        dbReady: false,
        dbError: workspace?.getStatus?.().dbError ?? null,
        currentProjectId: null,
        current: null,
        projects: [],
        error: state.error,
      }
    }

    const store = repo()
    const runningCounts = runningCountByProject()
    const projects = store.list().map((project) => decorate(project, runningCounts))
    const current = projects.find((item) => item.id === state.currentId) ?? null

    return {
      dbReady: true,
      dbError: null,
      currentProjectId: current?.id ?? null,
      current,
      projects,
      error: state.error,
    }
  }

  function setCurrent(projectId) {
    state.currentId = projectId
    repo().setCurrentProjectId(projectId)
  }

  /** 主动请求索引（06 注册进来）；失败只记录日志，不影响项目操作本身 */
  function requestIndex(projectId, reason) {
    if (!projectId || typeof onIndexRequest !== 'function') return
    try {
      onIndexRequest(projectId, reason)
    } catch (error) {
      logger?.warn('触发索引失败', { projectId, reason, message: error?.message })
    }
  }

  /**
   * 导入本地目录；同一真实路径已登记时直接切换
   * @param {{ path?: string, name?: string }} [input]
   */
  function importProject(input = {}) {
    const rootPath = validateDirectory(input.path)
    const store = repo()

    const existing = store.getByRoot(rootPath)
    if (existing) {
      open(existing.id)
      return { cancelled: false, switched: true, project: store.get(existing.id), status: status() }
    }

    const stack = detectStack({ root: rootPath })
    const project = store.insert({
      id: randomUUID(),
      name: normalizeName(input.name) ?? path.basename(rootPath),
      rootPath,
      stack,
      indexStatus: 'pending',
    })
    store.touch(project.id)
    setCurrent(project.id)
    state.error = null

    logger?.info('项目已导入', {
      projectId: project.id,
      name: project.name,
      recognized: stack.recognized,
      languages: stack.languages.map((item) => item.name),
    })

    requestIndex(project.id, 'import')

    return { cancelled: false, switched: false, project: store.get(project.id), status: status() }
  }

  /** 切换当前项目（无写入，只更新最近打开时间） */
  function open(projectId) {
    const store = repo()
    const project = store.get(projectId)
    if (!project) throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '项目记录不存在')
    if (!isAccessibleDirectory(project.rootPath)) {
      throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '项目目录不可访问，请检查磁盘或重新导入')
    }

    store.touch(project.id)
    setCurrent(project.id)
    state.error = null
    logger?.info('项目已切换', { projectId: project.id, name: project.name })

    // 首次打开或上次索引失败时补建索引；已就绪的项目按需增量重建走 index:reindex
    if (project.indexStatus !== 'ready') requestIndex(project.id, 'open')

    return { project: store.get(project.id), status: status() }
  }

  function rename(input = {}) {
    const store = repo()
    const project = store.get(input.projectId)
    if (!project) throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '项目记录不存在')

    const name = normalizeName(input.name)
    if (!name) throw new AppError(ErrorCodes.PROJECT_INVALID, '项目名称不能为空')

    store.setName(project.id, name)
    logger?.info('项目已重命名', { projectId: project.id })
    return { project: store.get(project.id), status: status() }
  }

  /** 重新识别技术栈（`.pystudyignore` 变更后也会在这里重新读取） */
  function refreshStack(projectId) {
    const store = repo()
    const project = store.get(projectId)
    if (!project) throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '项目记录不存在')
    if (!isAccessibleDirectory(project.rootPath)) {
      throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '项目目录不可访问，请检查磁盘或重新导入')
    }

    const stack = detectStack({ root: project.rootPath })
    store.setStack(project.id, stack)
    logger?.info('项目技术栈已刷新', { projectId: project.id, filesScanned: stack.filesScanned })

    // 忽略规则可能随 `.pystudyignore` 变化，刷新后重新建索引
    requestIndex(project.id, 'refreshStack')

    return { project: store.get(project.id), status: status() }
  }

  /**
   * 移除登记：只删数据库记录，绝不删除源目录内容
   * @param {{ projectId?: string, stopProcesses?: boolean }} [input]
   */
  function remove(input = {}) {
    const store = repo()
    const project = store.get(input.projectId)
    if (!project) throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '项目记录不存在')

    const active = exec?.list ? exec.list({ projectId: project.id, activeOnly: true, limit: 100 }) : []
    if (active.length > 0) {
      if (input.stopProcesses !== true) {
        throw new AppError(
          ErrorCodes.PROJECT_HAS_RUNNING,
          `该项目还有 ${active.length} 个未结束的进程，请先停止或选择一并停止`,
          { processes: active.map((record) => record.id) },
        )
      }
      for (const record of active) {
        try {
          exec.stop(record.id)
        } catch (error) {
          logger?.warn('移除项目时停止进程失败', { processId: record.id, message: error?.message })
        }
      }
    }

    store.remove(project.id)
    if (state.currentId === project.id) setCurrent(null)
    try {
      onProjectRemoved?.(project.id)
    } catch (error) {
      logger?.warn('清理项目索引失败', { projectId: project.id, message: error?.message })
    }
    logger?.info('项目已移除（仅删除登记，源目录未改动）', { projectId: project.id, stopped: active.length })

    return { removed: project.id, stopped: active.length, status: status() }
  }

  /** 启动时恢复上次打开的项目；不可访问时回到列表并给出原因 */
  function restore() {
    if (!hasDatabase()) {
      state.error = workspace?.getStatus?.().dbError ?? null
      return status()
    }

    const store = repo()
    const lastId = store.getCurrentProjectId()
    if (!lastId) return status()

    const project = store.get(lastId)
    if (!project) {
      setCurrent(null)
      state.error = { code: ErrorCodes.PROJECT_NOT_FOUND, message: '上次打开的项目记录已不存在，请重新导入' }
      return status()
    }
    if (!isAccessibleDirectory(project.rootPath)) {
      setCurrent(null)
      state.error = {
        code: ErrorCodes.PROJECT_NOT_FOUND,
        message: `上次打开的项目「${project.name}」目录不可访问，已回到项目列表`,
      }
      logger?.warn('上次项目不可访问', { projectId: project.id })
      return status()
    }

    store.touch(project.id)
    state.currentId = project.id
    state.error = null
    logger?.info('已恢复上次项目', { projectId: project.id, name: project.name })

    if (project.indexStatus !== 'ready') requestIndex(project.id, 'restore')

    return status()
  }

  /**
   * 项目根：供 03 路径守卫与执行层使用；传空时取当前项目
   * @param {string|null} [projectId]
   * @returns {string|null}
   */
  function getProjectRoot(projectId = null) {
    if (!hasDatabase()) return null
    const store = repo()
    const id = projectId ?? state.currentId
    if (!id) return null
    const project = store.get(id)
    if (!project || !isAccessibleDirectory(project.rootPath)) return null
    return project.rootPath
  }

  function currentProject() {
    if (!hasDatabase()) return null
    return state.currentId ? repo().get(state.currentId) : null
  }

  /** 索引状态由 06 驱动写回（pending → indexing → ready/failed） */
  function setIndexStatus(projectId, status) {
    if (!projectId || !hasDatabase()) return
    repo().setIndexStatus(projectId, status)
  }

  function validateCloneParent(input) {
    if (typeof input !== 'string' || input.trim() === '') {
      throw new AppError(ErrorCodes.PROJECT_CLONE_INVALID, '未选择克隆目标目录')
    }
    const resolved = path.resolve(input)
    if (!isAccessibleDirectory(resolved)) {
      throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '克隆目标目录不存在')
    }
    try {
      fs.accessSync(resolved, fs.constants.W_OK)
    } catch {
      throw new AppError(ErrorCodes.PROJECT_NO_PERMISSION, '没有写入克隆目标目录的权限')
    }
    return resolved
  }

  function deriveCloneName(inputName, url) {
    const name = normalizeName(inputName)
    if (name) {
      if (/[\\/]/.test(name) || name === '.' || name === '..') {
        throw new AppError(ErrorCodes.PROJECT_CLONE_INVALID, '目标目录名不能包含路径分隔符')
      }
      return name
    }
    const cleaned = url.replace(/[?#].*$/, '').replace(/[/\\]+$/, '')
    const base = cleaned.split(/[/\\:]/).filter(Boolean).pop() ?? ''
    const derived = base.replace(/\.git$/i, '')
    if (derived === '') throw new AppError(ErrorCodes.PROJECT_CLONE_INVALID, '无法从仓库地址推导目录名，请手动填写')
    return derived
  }

  function tailOf(processId, limit = 20) {
    try {
      const result = exec.logs({ processId, offset: -limit, limit })
      const lines = Array.isArray(result?.lines) ? result.lines : []
      return lines
        .map((line) => (typeof line === 'string' ? line : line?.text ?? ''))
        .filter((text) => text !== '')
        .slice(-limit)
        .join('\n')
    } catch {
      return ''
    }
  }

  /**
   * 经执行层克隆仓库：策略 → 审批 → 超时全部复用 04，成功后自动登记
   * @param {{ url?: string, parentDir?: string, name?: string }} [input]
   */
  async function cloneRepo(input = {}) {
    const url = typeof input.url === 'string' ? input.url.trim() : ''
    if (!REPO_URL_PATTERN.test(url)) {
      throw new AppError(ErrorCodes.PROJECT_CLONE_INVALID, '仅支持 https://、ssh:// 或 git@ 形式的仓库地址')
    }

    const parentDir = validateCloneParent(input.parentDir)
    const name = deriveCloneName(input.name, url)
    const target = path.join(parentDir, name)

    if (fs.existsSync(target)) {
      let empty = false
      try {
        empty = fs.readdirSync(target).length === 0
      } catch {
        empty = false
      }
      if (!empty) throw new AppError(ErrorCodes.PROJECT_CLONE_INVALID, '目标目录已存在且非空，请换一个名称')
    }

    if (!exec?.run) throw new AppError(ErrorCodes.INTERNAL_ERROR, '执行服务未就绪')

    const started = await exec.run({
      command: `git clone ${shellQuote(url)} ${shellQuote(target)}`,
      cwd: parentDir,
      rootPath: parentDir,
    })

    if (started?.status === 'rejected') {
      throw new AppError(
        started.code ?? ErrorCodes.EXEC_APPROVAL_REJECTED,
        started.reasons?.[0] ?? '克隆请求被拒绝',
      )
    }
    if (!started?.processId) {
      throw new AppError(ErrorCodes.PROJECT_CLONE_FAILED, '克隆进程未能启动')
    }

    const final = await exec.waitForExit(started.processId)
    if (final.status !== 'done' || final.exitCode !== 0) {
      const tail = tailOf(started.processId)
      throw new AppError(
        ErrorCodes.PROJECT_CLONE_FAILED,
        `git clone 失败：${tail || `退出码 ${final.exitCode ?? '未知'}`}`,
        { processId: started.processId },
      )
    }

    const imported = importProject({ path: target })
    logger?.info('仓库克隆完成并已登记', { projectId: imported.project?.id, processId: started.processId })
    return { ...imported, processId: started.processId }
  }

  return {
    status,
    restore,
    importProject,
    open,
    rename,
    refreshStack,
    remove,
    cloneRepo,
    validateDirectory,
    getProjectRoot,
    currentProject,
    setIndexStatus,
  }
}
