/**
 * 仓库遍历：按 05 的忽略规则产出待索引文件清单。
 * 忽略判定全部委托给 isIgnored，禁止在这里另写一套规则。
 */

import fsDefault from 'node:fs'
import path from 'node:path'
import { MAX_INDEX_BYTES } from '../project/ignoreRules.js'

/** 目录层级上限 */
export const MAX_DEPTH = 32
/** 单项目文件数上限 */
export const MAX_FILES = 200_000
/** 二进制嗅探字节数 */
const BINARY_SNIFF_BYTES = 4096
/** 记录符号链接的上限（只记录，不跟随） */
const MAX_SYMLINKS = 1000

/** 扩展名 → 语言；只索引这四类，其余文件留给文件树 */
export const LANG_BY_EXT = {
  '.ts': 'ts',
  '.mts': 'ts',
  '.cts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js',
  '.mjs': 'js',
  '.cjs': 'js',
  '.jsx': 'jsx',
  '.py': 'py',
  '.pyi': 'py',
}

/**
 * 按扩展名识别语言
 * @param {string} filePath
 * @returns {string|null}
 */
export function detectLanguage(filePath) {
  const ext = path.extname(String(filePath ?? '')).toLowerCase()
  return LANG_BY_EXT[ext] ?? null
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/')
}

/**
 * 二进制嗅探：文件头出现 0x00 即视为二进制
 * @param {string} absPath
 * @param {typeof fsDefault} fs
 */
function looksBinary(absPath, fs) {
  let fd = null
  try {
    fd = fs.openSync(absPath, 'r')
    const buffer = Buffer.alloc(BINARY_SNIFF_BYTES)
    const read = fs.readSync(fd, buffer, 0, BINARY_SNIFF_BYTES, 0)
    if (read <= 0) return false
    return buffer.subarray(0, read).includes(0)
  } catch {
    return false
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // 关闭失败不影响遍历
      }
    }
  }
}

/**
 * 遍历项目根，返回待索引文件与跳过统计
 * @param {{
 *   root: string,
 *   isIgnored: (relPath: string, context?: { isDir?: boolean }) => boolean,
 *   fs?: typeof fsDefault,
 *   maxDepth?: number,
 *   maxFiles?: number,
 *   maxBytes?: number,
 *   shouldIndex?: (relPath: string, size: number) => boolean,
 *   checkBinary?: boolean,
 * }} options
 */
export function walk(options) {
  const {
    root,
    isIgnored,
    fs = fsDefault,
    maxDepth = MAX_DEPTH,
    maxFiles = MAX_FILES,
    maxBytes = MAX_INDEX_BYTES,
    checkBinary = true,
  } = options

  if (typeof isIgnored !== 'function') {
    throw new TypeError('walk 需要 isIgnored 回调')
  }

  const files = []
  const symlinks = []
  const skipped = { ignored: 0, binary: 0, tooLarge: 0, unsupported: 0, unreadable: 0 }
  let limitHit = null
  let depthReached = 0

  /** @type {{ abs: string, rel: string, depth: number }[]} */
  const stack = [{ abs: root, rel: '', depth: 0 }]

  while (stack.length > 0) {
    const current = stack.pop()
    let dirents
    try {
      dirents = fs.readdirSync(current.abs, { withFileTypes: true })
    } catch {
      skipped.unreadable += 1
      continue
    }

    dirents.sort((a, b) => a.name.localeCompare(b.name))

    for (const dirent of dirents) {
      const rel = toPosix(current.rel === '' ? dirent.name : path.join(current.rel, dirent.name))
      const abs = path.join(current.abs, dirent.name)

      if (dirent.isSymbolicLink()) {
        if (symlinks.length < MAX_SYMLINKS) symlinks.push(rel)
        continue
      }

      if (dirent.isDirectory()) {
        if (isIgnored(rel, { isDir: true })) {
          skipped.ignored += 1
          continue
        }
        if (current.depth + 1 > maxDepth) {
          limitHit = 'depth'
          break
        }
        depthReached = Math.max(depthReached, current.depth + 1)
        stack.push({ abs, rel, depth: current.depth + 1 })
        continue
      }

      if (!dirent.isFile()) continue

      if (isIgnored(rel, { isDir: false })) {
        skipped.ignored += 1
        continue
      }

      const lang = detectLanguage(rel)
      if (!lang) {
        skipped.unsupported += 1
        continue
      }

      let stat
      try {
        stat = fs.statSync(abs)
      } catch {
        skipped.unreadable += 1
        continue
      }

      if (stat.size > maxBytes) {
        skipped.tooLarge += 1
        continue
      }

      // 二进制嗅探需要打开文件：索引链路在处理文件时再判定，避免增量扫描重复读盘
      if (checkBinary && looksBinary(abs, fs)) {
        skipped.binary += 1
        continue
      }
      if (files.length >= maxFiles) {
        limitHit = 'files'
        break
      }

      files.push({
        path: rel,
        absPath: abs,
        lang,
        size: stat.size,
        mtime: Math.floor(stat.mtimeMs),
      })
    }

    if (limitHit) break
  }

  files.sort((a, b) => a.path.localeCompare(b.path))

  return {
    files,
    symlinks,
    skipped,
    status: limitHit ? 'too_large' : 'ok',
    limit: limitHit,
    depthReached,
    counts: {
      indexed: files.length,
      skipped: Object.values(skipped).reduce((sum, value) => sum + value, 0),
    },
  }
}
