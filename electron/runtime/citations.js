/**
 * 引用规则的工具函数：从回答中提取 `path:startLine-endLine`，
 * 并在运行结束后校验路径是否真实存在于当前项目。
 */

import fsDefault from 'node:fs'
import path from 'node:path'

/** 允许的引用形式：相对路径（可含目录）+ 行号，可选结束行 */
const CITATION_PATTERN = /(?:^|[\s(（【`])((?:[\w.@-]+\/)*[\w.@-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?/g

/**
 * @param {string} text
 * @returns {{ path: string, startLine: number, endLine: number|null, raw: string }[]}
 */
export function extractCitations(text) {
  if (typeof text !== 'string' || text === '') return []
  const found = new Map()
  let match
  CITATION_PATTERN.lastIndex = 0
  while ((match = CITATION_PATTERN.exec(text)) !== null) {
    const relPath = match[1].replace(/\\/g, '/')
    const startLine = Number(match[2])
    const endLine = match[3] ? Number(match[3]) : null
    if (!Number.isFinite(startLine) || startLine <= 0) continue
    if (endLine !== null && endLine < startLine) continue
    const key = `${relPath}:${startLine}-${endLine ?? startLine}`
    if (!found.has(key)) {
      found.set(key, {
        path: relPath,
        startLine,
        endLine,
        raw: match[0].trim().replace(/^[\s(（【`]+/, ''),
      })
    }
  }
  return [...found.values()]
}

function isInside(root, target) {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * 校验引用路径是否存在于当前项目
 * @param {{ path: string, startLine: number, endLine: number|null }[]} citations
 * @param {{ projectRoot?: string|null, fs?: typeof fsDefault }} [options]
 */
export function validateCitations(citations, options = {}) {
  const { projectRoot = null, fs = fsDefault } = options
  return (citations ?? []).map((citation) => {
    if (!projectRoot) return { ...citation, exists: false, reason: '无项目上下文' }

    let exists = false
    let reason = null
    try {
      const candidate = path.resolve(projectRoot, citation.path)
      if (!isInside(path.resolve(projectRoot), candidate)) {
        reason = '路径超出项目范围'
      } else {
        const stat = fs.statSync(candidate)
        exists = stat.isFile()
        if (!exists) reason = '不是文件'
        else {
          const total = fs.readFileSync(candidate, 'utf8').split(/\r?\n/).length
          if (citation.startLine > total) {
            exists = false
            reason = `行号超出文件范围（共 ${total} 行）`
          }
        }
      }
    } catch {
      reason = '文件不存在'
    }
    return { ...citation, exists, reason }
  })
}
