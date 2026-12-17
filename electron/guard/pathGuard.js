import fs from 'node:fs'
import path from 'node:path'
import { AppError, ErrorCodes } from '../errors.js'
import { redactForProject } from './redact.js'

/**
 * 路径守卫：所有文件 / 命令路径访问的唯一入口。
 * 规则顺序固定为「形态 → 项目根 → 词法范围 → realpath → 受保护目录」，
 * 绝不先归一化再判断 `..`。
 */

export const GUARD_OPS = ['read', 'write', 'delete', 'exec_cwd', 'exec_arg']

const MAX_PATH_LENGTH = 4096
const MAX_SEGMENT_LENGTH = 255
const SAFE_INPUT_LIMIT = 120

/** 任何操作都不可见（应用数据区：数据库与日志） */
const ALWAYS_PROTECTED_DIRS = new Set(['.pystudy'])
/** 写与删额外排除 */
const WRITE_PROTECTED_DIRS = new Set(['.git', 'node_modules', 'venv', '.venv', '__pycache__'])
const WRITE_OPS = new Set(['write', 'delete'])

function isAbsoluteAny(value) {
  return path.isAbsolute(value) || path.win32.isAbsolute(value)
}

/** 非当前平台的绝对路径（如 Linux 下的 C:\x），一律按项目外处理 */
function isForeignAbsolute(value) {
  if (process.platform === 'win32') {
    return path.posix.isAbsolute(value) && !path.win32.isAbsolute(value)
  }
  return path.win32.isAbsolute(value) && !path.posix.isAbsolute(value)
}

function splitSegments(value) {
  return value.split(/[\\/]+/).filter(Boolean)
}

function hasParentSegment(value) {
  return value.split(/[\\/]/).some((segment) => segment === '..')
}

function toPosix(value) {
  return value.split(path.sep).join('/')
}

function isInside(root, target) {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function truncate(text) {
  return text.length > SAFE_INPUT_LIMIT ? `${text.slice(0, SAFE_INPUT_LIMIT - 3)}...` : text
}

/**
 * 错误与审计中只允许出现相对路径或"项目外 + 文件名"
 * @param {unknown} input
 */
function safeInput(input) {
  const text = typeof input === 'string' ? input : String(input ?? '')
  if (text === '') return '<空>'
  if (isAbsoluteAny(text)) {
    const base = path.basename(text.replace(/[\\/]+$/, '')) || '.'
    return truncate(`<outside>/${base}`)
  }
  return truncate(text.replace(/\\/g, '/'))
}

/**
 * 找到最近存在的父目录并 realpath，再把剩余段拼回去。
 * 目标不存在时不允许创建任何目录，只做判定。
 * @param {string} target
 * @param {typeof fs} fsImpl
 * @returns {string|null}
 */
function realpathAllowingMissing(target, fsImpl) {
  let current = target
  /** @type {string[]} */
  const missing = []

  for (;;) {
    try {
      const nativeRealpath = fsImpl.realpathSync.native ?? fsImpl.realpathSync
      const real = nativeRealpath(current)
      return missing.length > 0 ? path.join(real, ...missing.reverse()) : real
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      const parent = path.dirname(current)
      if (parent === current) return null
      missing.push(path.basename(current))
      current = parent
    }
  }
}

function findProtectedDir(relPath, op) {
  const segments = splitSegments(relPath).map((segment) => segment.toLowerCase())
  for (const segment of segments) {
    if (ALWAYS_PROTECTED_DIRS.has(segment)) return segment
    if (WRITE_OPS.has(op) && WRITE_PROTECTED_DIRS.has(segment)) return segment
  }
  return null
}

/**
 * @param {{
 *   getProjectRoot?: (projectId?: string) => string|null|undefined,
 *   logger?: { warn: Function }|null,
 *   audit?: ((record: Record<string, any>) => void)|null,
 *   fs?: typeof fs,
 *   now?: () => Date,
 * }} [options]
 */
export function createPathGuard(options = {}) {
  const {
    getProjectRoot = () => null,
    logger = null,
    audit = null,
    fs: fsImpl = fs,
    now = () => new Date(),
  } = options

  /**
   * @param {string} code
   * @param {string} message
   * @param {{ op?: string, input?: unknown, runId?: string|null, projectId?: string|null }} context
   * @returns {never}
   */
  function reject(code, message, context) {
    const record = {
      at: now().toISOString(),
      op: context.op ?? null,
      input: safeInput(context.input),
      code,
      runId: context.runId ?? null,
      projectId: context.projectId ?? null,
    }

    try {
      audit?.(record)
    } catch {
      // 审计失败不能掩盖真正的拒绝原因
    }
    logger?.warn('路径访问被拒绝', record)

    throw new AppError(code, message, { code })
  }

  /**
   * @param {unknown} inputPath
   * @param {{ op?: string, projectId?: string|null, runId?: string|null }} [resolveOptions]
   * @returns {{ realPath: string, relPath: string, display: string, op: string }}
   */
  function resolve(inputPath, resolveOptions = {}) {
    const op = resolveOptions.op
    const context = {
      op: typeof op === 'string' ? op : null,
      input: inputPath,
      projectId: resolveOptions.projectId ?? null,
      runId: resolveOptions.runId ?? null,
    }

    if (!GUARD_OPS.includes(op)) {
      return reject(ErrorCodes.OP_UNSUPPORTED, `不支持的操作：${String(op ?? '')}`, context)
    }

    const rawRoot = getProjectRoot(resolveOptions.projectId)
    if (typeof rawRoot !== 'string' || rawRoot.trim() === '') {
      return reject(ErrorCodes.NO_PROJECT_CONTEXT, '当前没有可用的项目根，已拒绝路径访问', context)
    }
    const projectRoot = path.resolve(rawRoot)

    let projectRootReal
    try {
      const nativeRealpath = fsImpl.realpathSync.native ?? fsImpl.realpathSync
      projectRootReal = nativeRealpath(projectRoot)
    } catch {
      projectRootReal = null
    }
    if (!projectRootReal) {
      return reject(ErrorCodes.NO_PROJECT_CONTEXT, '项目根不可用，已拒绝路径访问', context)
    }

    if (typeof inputPath !== 'string') {
      return reject(ErrorCodes.PATH_INVALID, '路径必须是字符串', context)
    }
    if (inputPath.trim() === '' || inputPath.includes('\u0000')) {
      return reject(ErrorCodes.PATH_INVALID, '路径为空或包含非法字符', context)
    }
    if (hasParentSegment(inputPath)) {
      return reject(
        ErrorCodes.PATH_PARENT_SEGMENT,
        `路径不允许包含 ..：${safeInput(inputPath)}`,
        context,
      )
    }
    if (inputPath.length > MAX_PATH_LENGTH) {
      return reject(ErrorCodes.PATH_TOO_LONG, `路径过长：${safeInput(inputPath)}`, context)
    }
    if (splitSegments(inputPath).some((segment) => segment.length > MAX_SEGMENT_LENGTH)) {
      return reject(ErrorCodes.PATH_TOO_LONG, `路径片段过长：${safeInput(inputPath)}`, context)
    }
    if (isForeignAbsolute(inputPath)) {
      return reject(
        ErrorCodes.PATH_OUTSIDE_PROJECT,
        `路径超出项目范围：${safeInput(inputPath)}`,
        context,
      )
    }

    const absolute = isAbsoluteAny(inputPath)
    const candidate = absolute ? path.resolve(inputPath) : path.resolve(projectRoot, inputPath)

    if (!isInside(projectRoot, candidate)) {
      return reject(
        ErrorCodes.PATH_OUTSIDE_PROJECT,
        `路径超出项目范围：${safeInput(inputPath)}`,
        context,
      )
    }

    let realPath
    try {
      realPath = realpathAllowingMissing(candidate, fsImpl)
    } catch {
      realPath = null
    }
    if (!realPath || !isInside(projectRootReal, realPath)) {
      return reject(
        ErrorCodes.PATH_REALPATH_ESCAPE,
        `路径经符号链接指向项目外：${safeInput(inputPath)}`,
        context,
      )
    }

    const relPath = toPosix(path.relative(projectRootReal, realPath))
    const protectedDir = findProtectedDir(relPath, op)
    if (protectedDir) {
      return reject(
        ErrorCodes.PATH_PROTECTED_DIR,
        `该目录受保护（${protectedDir}）：${relPath || '.'}`,
        context,
      )
    }

    return { realPath, relPath, display: relPath || '.', op }
  }

  /**
   * 供工具结果、错误对外输出使用：项目内路径转相对路径，密钥与工作区路径脱敏
   * @param {unknown} input
   * @param {{ projectRoot?: string|null, workspaceRoot?: string|null, homeDir?: string|null }} [redactOptions]
   */
  function redact(input, redactOptions = {}) {
    return redactForProject(input, {
      projectRoot: redactOptions.projectRoot ?? getProjectRoot(redactOptions.projectId ?? null),
      workspaceRoot: redactOptions.workspaceRoot ?? null,
      homeDir: redactOptions.homeDir ?? null,
    })
  }

  return { resolve, redact }
}
