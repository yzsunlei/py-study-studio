import fs from 'node:fs'
import path from 'node:path'
import { redact } from './redact.js'

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 }

function formatDateKey(date) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function safeStringify(value) {
  if (value === undefined) return ''
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * 本地日志：按天分文件、超限轮转、过期清理，写入前统一脱敏。
 * 本模块不依赖 Electron，便于单测。
 *
 * @param {{
 *   dir: string,
 *   workspaceRoot?: string|null,
 *   homeDir?: string|null,
 *   maxBytes?: number,
 *   retentionDays?: number,
 *   clock?: () => Date,
 *   minLevel?: keyof typeof LEVELS,
 * }} options
 */
export function createLogger(options) {
  const state = {
    dir: options.dir,
    workspaceRoot: options.workspaceRoot ?? null,
    homeDir: options.homeDir ?? null,
    maxBytes: options.maxBytes ?? 10 * 1024 * 1024,
    retentionDays: options.retentionDays ?? 7,
    clock: options.clock ?? (() => new Date()),
    minLevel: LEVELS[options.minLevel ?? 'debug'] ?? LEVELS.debug,
  }

  function ensureDir() {
    try {
      fs.mkdirSync(state.dir, { recursive: true })
    } catch {
      // 日志失败不影响主流程
    }
  }

  function rotateIfNeeded(filePath) {
    try {
      const stat = fs.statSync(filePath)
      if (stat.size >= state.maxBytes) {
        fs.renameSync(filePath, `${filePath}.1`)
      }
    } catch {
      // 文件不存在或无权访问，忽略
    }
  }

  function write(level, message, meta) {
    if ((LEVELS[level] ?? LEVELS.info) < state.minLevel) return

    const now = state.clock()
    const payload = meta === undefined ? '' : ` ${safeStringify(meta)}`
    const raw = `[${now.toISOString()}] ${level.toUpperCase()} ${String(message)}${payload}`
    const line = `${redact(raw, { workspaceRoot: state.workspaceRoot, homeDir: state.homeDir })}\n`

    ensureDir()
    const filePath = path.join(state.dir, `${formatDateKey(now)}.log`)
    rotateIfNeeded(filePath)

    try {
      fs.appendFileSync(filePath, line, 'utf8')
    } catch {
      // 忽略写入失败
    }

    if (process.env.NODE_ENV !== 'production') {
      console.log(line.trimEnd())
    }
  }

  /**
   * 切换日志目录（工作区选定后从引导目录切到工作区目录）
   * @param {string} dir
   */
  function setDirectory(dir) {
    state.dir = dir
    ensureDir()
  }

  function setRoots({ workspaceRoot, homeDir } = {}) {
    if (workspaceRoot !== undefined) state.workspaceRoot = workspaceRoot
    if (homeDir !== undefined) state.homeDir = homeDir
  }

  function cleanup() {
    ensureDir()
    const now = state.clock().getTime()
    const maxAge = state.retentionDays * 24 * 60 * 60 * 1000
    let entries = []
    try {
      entries = fs.readdirSync(state.dir)
    } catch {
      return
    }
    for (const name of entries) {
      if (!name.endsWith('.log') && !name.endsWith('.log.1')) continue
      const full = path.join(state.dir, name)
      try {
        const stat = fs.statSync(full)
        if (now - stat.mtimeMs > maxAge) fs.unlinkSync(full)
      } catch {
        // 忽略单个文件错误
      }
    }
  }

  return {
    debug: (message, meta) => write('debug', message, meta),
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
    setDirectory,
    setRoots,
    cleanup,
    getDirectory: () => state.dir,
  }
}
