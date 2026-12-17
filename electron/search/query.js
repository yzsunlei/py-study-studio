/**
 * 检索查询解析与结果组装（纯函数）。
 * 负责：前缀过滤（path/lang/symbol）、AND/OR 匹配表达式、命中行定位、片段截取。
 */

import { buildMatchExpression, hasCjk, tokenizeQuery } from './tokenizer.js'

/** 片段半径：命中行前后各 40 行 */
export const SNIPPET_RADIUS = 40

/** 单条片段最大字符数，避免整段长代码挤爆上下文 */
export const SNIPPET_MAX_CHARS = 8000

const LANG_ALIASES = {
  py: 'py',
  python: 'py',
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  js: 'js',
  javascript: 'js',
  jsx: 'jsx',
  mjs: 'js',
  cjs: 'js',
}

const FILTER_PATTERN = /(?:^|\s)(path|lang|symbol):("[^"]*"|\S+)/gi

/**
 * 规范化语言过滤值
 * @param {string} value
 * @returns {string|null}
 */
export function normalizeLang(value) {
  const text = String(value ?? '').trim().toLowerCase()
  if (text === '') return null
  return LANG_ALIASES[text] ?? text
}

function normalizePathPrefix(value) {
  const text = String(value ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
  return text === '' ? null : text
}

/**
 * 解析查询串：抽走 `path:` / `lang:` / `symbol:` 过滤，剩余部分分词
 * @param {string} query
 * @param {{ path?: string|null, lang?: string|null, limit?: number }} [options]
 */
export function parseQuery(query, options = {}) {
  const raw = String(query ?? '')
  const filters = {
    path: normalizePathPrefix(options.path),
    lang: normalizeLang(options.lang),
    symbol: null,
  }

  const text = raw.replace(FILTER_PATTERN, (_match, key, value) => {
    const cleaned = String(value ?? '').replace(/^"|"$/g, '').trim()
    if (key.toLowerCase() === 'path') filters.path = normalizePathPrefix(cleaned)
    else if (key.toLowerCase() === 'lang') filters.lang = normalizeLang(cleaned)
    else filters.symbol = cleaned === '' ? null : cleaned
    return ' '
  })

  return {
    raw,
    text: text.replace(/\s+/g, ' ').trim(),
    terms: tokenizeQuery(text),
    filters,
    limit: options.limit,
  }
}

/**
 * 生成匹配表达式；strict 为 AND，否则 OR（宽松匹配）
 * @param {string[]} terms
 * @param {{ fuzzy?: boolean }} [options]
 */
export function buildMatcher(terms, options = {}) {
  const fuzzy = options.fuzzy === true
  return buildMatchExpression(terms, fuzzy ? 'or' : 'and')
}

/**
 * 把行文本压成便于包含匹配的形式（去掉标点与大小写差异）
 * @param {string} line
 */
export function normalizeLine(line) {
  return String(line ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g, '')
}

/**
 * 在文件内容里定位命中行：优先「所有 token 都出现」的行，其次命中 token 最多的一行
 * @param {string} content
 * @param {string[]} terms
 * @returns {{ line: number, matchedTerms: number, all: boolean }}
 */
export function findHitLine(content, terms) {
  const lines = String(content ?? '').split(/\r?\n/)
  const wanted = [...new Set((terms ?? []).filter(Boolean))]
  if (wanted.length === 0) return { line: 1, matchedTerms: 0, all: false }

  let best = { line: 1, matchedTerms: 0, all: false }
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].toLowerCase()
    const squashed = normalizeLine(lines[i])
    let matched = 0
    for (const term of wanted) {
      if (raw.includes(term) || squashed.includes(term)) matched += 1
    }
    if (matched > best.matchedTerms) {
      best = { line: i + 1, matchedTerms: matched, all: matched === wanted.length }
      if (best.all) return best
    }
  }
  return best
}

/**
 * 以命中行为中心截取片段，行号从 1 开始且不越界
 * @param {{ content: string, hitLine: number, radius?: number, maxChars?: number }} input
 */
export function sliceSnippet(input) {
  const { content, radius = SNIPPET_RADIUS, maxChars = SNIPPET_MAX_CHARS } = input
  const lines = String(content ?? '').split(/\r?\n/)
  const total = lines.length
  if (total === 0) return { startLine: 1, endLine: 1, snippet: '', totalLines: 0 }

  const hitLine = Math.max(1, Math.min(Number(input.hitLine) || 1, total))
  const startLine = Math.max(1, hitLine - radius)
  const endLine = Math.min(total, hitLine + radius)
  let snippet = lines.slice(startLine - 1, endLine).join('\n')
  if (snippet.length > maxChars) snippet = `${snippet.slice(0, maxChars)}\n…（片段已截断）`

  return { startLine, endLine, snippet, totalLines: total }
}

/**
 * 选中覆盖该行的最内层符号（行号均为 1 起）
 * @param {{ name: string, kind?: string, start_line: number, end_line: number }[]} symbols
 * @param {number} line
 */
export function selectSymbolAtLine(symbols, line) {
  let found = null
  for (const symbol of symbols ?? []) {
    if (line < symbol.start_line || line > symbol.end_line) continue
    if (!found) {
      found = symbol
      continue
    }
    const span = symbol.end_line - symbol.start_line
    const bestSpan = found.end_line - found.start_line
    if (span < bestSpan) found = symbol
  }
  return found
}

/**
 * 查询是否值得走中文 bigram（用于结果显示提示）
 * @param {string} text
 */
export function isCjkQuery(text) {
  return hasCjk(text)
}
