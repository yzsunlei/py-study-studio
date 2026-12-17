import fsDefault from 'node:fs'
import path from 'node:path'

/**
 * 忽略规则：内置集合 + 项目根 `.pystudyignore`（gitignore 语法）。
 * 纯函数实现，遍历（05 技术栈识别）与索引（06）共用同一判定。
 */

export const IGNORE_FILE = '.pystudyignore'

/** 内置忽略目录：与 03 路径守卫的受保护目录保持一致，并补齐构建产物与缓存 */
export const BUILTIN_IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  'venv',
  '.venv',
  '__pycache__',
  '.pystudy',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  'target',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  '.cache',
  'coverage',
  '.idea',
  '.vscode',
])

/** 内置忽略文件：压缩产物、映射文件与二进制/图片 */
export const BUILTIN_IGNORE_FILE_PATTERNS = [
  /\.min\.(?:js|css)$/i,
  /\.map$/i,
  /\.(?:png|jpe?g|gif|webp|ico|bmp|svg|pdf|zip|gz|tgz|7z|rar|exe|dll|so|dylib|bin|woff2?|ttf|eot|mp4|mp3|wav|sqlite|db|lockb)$/i,
]

/** 单文件索引上限：超过只跳过索引，文件树仍可见 */
export const MAX_INDEX_BYTES = 1024 * 1024

function escapeRegExp(ch) {
  return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch
}

/**
 * 把 gitignore 风格的 glob 转成正则（支持 `*`、`**`、`?`）
 * @param {string} glob
 */
export function globToRegExp(glob) {
  let out = ''
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i]
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        i += 1
        if (glob[i + 1] === '/') {
          i += 1
          out += '(?:.*/)?'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
      continue
    }
    if (ch === '?') {
      out += '[^/]'
      continue
    }
    out += escapeRegExp(ch)
  }
  return new RegExp(`^${out}$`)
}

/**
 * 解析 `.pystudyignore` 文本
 * @param {string} content
 * @returns {{ negated: boolean, dirOnly: boolean, anchored: boolean, regex: RegExp, source: string }[]}
 */
export function parseIgnoreFile(content) {
  const rules = []
  for (const rawLine of String(content ?? '').split(/\r?\n/)) {
    if (rawLine.trim() === '') continue
    if (rawLine.trimStart().startsWith('#')) continue

    let line = rawLine.trim()
    let negated = false
    if (line.startsWith('!')) {
      negated = true
      line = line.slice(1)
    } else if (line.startsWith('\\!') || line.startsWith('\\#')) {
      line = line.slice(1)
    }
    let dirOnly = false
    if (line.endsWith('/')) {
      dirOnly = true
      line = line.replace(/\/+$/, '')
    }
    let anchored = false
    if (line.startsWith('/')) {
      anchored = true
      line = line.replace(/^\/+/, '')
    }
    if (line === '') continue

    const hasSlash = line.includes('/')
    const regex = anchored || hasSlash ? globToRegExp(line) : globToRegExp(`**/${line}`)
    rules.push({ negated, dirOnly, anchored, regex, source: rawLine.trim() })
  }
  return rules
}

/**
 * @param {{ negated: boolean, dirOnly: boolean, regex: RegExp }[]} rules
 */
function createMatcher(rules) {
  /** @returns {boolean|null} null 表示没有命中任何规则 */
  return (relPath, isDir) => {
    let verdict = null
    for (const rule of rules) {
      if (rule.dirOnly && !isDir) continue
      if (rule.regex.test(relPath)) verdict = !rule.negated
    }
    return verdict
  }
}

function normalizeRel(relPath) {
  return String(relPath ?? '')
    .split(/[\\/]+/)
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/')
}

/**
 * 创建忽略规则实例
 * @param {{ ignoreContent?: string }} [options]
 */
export function createIgnoreRules(options = {}) {
  const { ignoreContent = '' } = options
  const patterns = parseIgnoreFile(ignoreContent)
  const userVerdict = createMatcher(patterns)

  /**
   * @param {string} relPath 项目根相对路径（posix 或平台分隔符均可）
   * @param {{ isDir?: boolean }} [context]
   */
  function isIgnored(relPath, context = {}) {
    const isDir = context.isDir === true
    const normalized = normalizeRel(relPath)
    if (normalized === '') return false

    const segments = normalized.split('/')
    for (let i = 0; i < segments.length - 1; i += 1) {
      if (BUILTIN_IGNORE_DIRS.has(segments[i].toLowerCase())) return true
    }
    const base = segments[segments.length - 1]
    if (isDir && BUILTIN_IGNORE_DIRS.has(base.toLowerCase())) return true
    if (!isDir && BUILTIN_IGNORE_FILE_PATTERNS.some((regex) => regex.test(base))) return true

    // 被忽略目录内的文件无法再被 `!` 取回（与 git 语义一致）
    for (let i = 1; i <= segments.length; i += 1) {
      const prefix = segments.slice(0, i).join('/')
      const prefixIsDir = i < segments.length || isDir
      if (userVerdict(prefix, prefixIsDir) === true) return true
    }
    return false
  }

  /** 索引判定：忽略规则 + 单文件 1MB 上限 */
  function shouldIndex(relPath, size) {
    if (isIgnored(relPath, { isDir: false })) return false
    return typeof size !== 'number' || size <= MAX_INDEX_BYTES
  }

  return { patterns, isIgnored, shouldIndex }
}

/**
 * 读取项目根下的 `.pystudyignore`（不存在时只用内置规则）
 * @param {string} projectRoot
 * @param {{ fs?: typeof fsDefault }} [options]
 */
export function loadIgnoreRules(projectRoot, options = {}) {
  const { fs = fsDefault } = options
  let content = ''
  try {
    content = fs.readFileSync(path.join(projectRoot, IGNORE_FILE), 'utf8')
  } catch {
    content = ''
  }
  return createIgnoreRules({ ignoreContent: content })
}
