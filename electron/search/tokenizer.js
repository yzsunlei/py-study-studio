/**
 * 标识符感知分词（06 代码索引与检索）。
 * 纯函数：索引写入与查询解析共用同一套规则，保证「写进去什么词、就用什么词查」。
 *
 * 规则：
 * - 先按非字母数字边界切分；
 * - 再拆 camelCase / snake_case / kebab-case / SCREAMING_CASE；
 * - 同时保留原标识符（小写）作为整体 token，避免拆词后丢失整体匹配；
 * - 中文按 bigram 兜底（unicode61 会把整段中文当成一个词，必须先自行切分）。
 */

/** 单文件最多保留的 token 数，避免超大文件把索引撑爆 */
export const MAX_TOKENS_PER_FILE = 20000

/** 单次查询最多拆出的 token 数 */
export const MAX_QUERY_TOKENS = 16

const CJK_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const CJK_RUN_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g
const IDENTIFIER_PATTERN = /[A-Za-z_$][A-Za-z0-9_$]*/g
const WORD_PATTERN = /[A-Z]+(?![a-z])|[A-Z][a-z]+|[a-z]+|\d+/g

/** token 只保留字母数字与中文，避免破坏 FTS5 查询语法 */
const SAFE_TOKEN_PATTERN = /[^a-z0-9\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g

/**
 * 判断是否包含中文（含扩展 A 区与兼容区）
 * @param {string} value
 */
export function hasCjk(value) {
  return CJK_PATTERN.test(String(value ?? ''))
}

/**
 * 把单个标识符拆成小写词
 * @param {string} value
 * @returns {string[]}
 */
export function splitIdentifier(value) {
  const parts = String(value ?? '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)

  const words = []
  for (const part of parts) {
    const matches = part.match(WORD_PATTERN) ?? []
    for (const match of matches) words.push(match.toLowerCase())
  }
  return words
}

/**
 * 中文 bigram：单字保留单字，多字切成相邻两字
 * @param {string} run
 * @returns {string[]}
 */
export function cjkBigrams(run) {
  const text = String(run ?? '')
  if (text === '') return []
  if (text.length === 1) return [text]
  const grams = []
  for (let i = 0; i < text.length - 1; i += 1) grams.push(text.slice(i, i + 2))
  return grams
}

/**
 * 把一段文本切成检索 token
 * @param {string} text
 * @param {{ maxTokens?: number }} [options]
 * @returns {string[]}
 */
export function tokenizeText(text, options = {}) {
  const { maxTokens = MAX_TOKENS_PER_FILE } = options
  const source = String(text ?? '')
  const tokens = new Set()

  for (const run of source.match(CJK_RUN_PATTERN) ?? []) {
    for (const gram of cjkBigrams(run)) tokens.add(gram)
  }

  for (const word of source.match(IDENTIFIER_PATTERN) ?? []) {
    const lowered = word.toLowerCase()
    const parts = splitIdentifier(word)
    if (parts.length > 1) {
      tokens.add(lowered)
      tokens.add(parts.join(''))
      for (const part of parts) tokens.add(part)
    } else {
      tokens.add(lowered)
    }
    if (tokens.size >= maxTokens) break
  }

  return [...tokens].slice(0, maxTokens)
}

/**
 * 查询串分词：先按标点切段，再套用标识符规则；中文走 bigram
 * @param {string} query
 * @returns {string[]}
 */
export function tokenizeQuery(query) {
  const source = String(query ?? '')
  const tokens = new Set()

  for (const run of source.match(CJK_RUN_PATTERN) ?? []) {
    for (const gram of cjkBigrams(run)) tokens.add(gram)
  }

  for (const segment of source.split(/[^A-Za-z0-9_$]+/)) {
    if (segment === '') continue
    const lowered = segment.toLowerCase()
    const parts = splitIdentifier(segment)
    tokens.add(lowered)
    if (parts.length > 1) tokens.add(parts.join(''))
    for (const part of parts) tokens.add(part)
    if (tokens.size >= MAX_QUERY_TOKENS) break
  }

  return [...tokens].filter(Boolean).slice(0, MAX_QUERY_TOKENS)
}

/**
 * 规范化单个 token：只保留安全字符，查询与写入两侧一致
 * @param {string} token
 */
export function normalizeToken(token) {
  return String(token ?? '')
    .toLowerCase()
    .replace(SAFE_TOKEN_PATTERN, '')
}

/**
 * 生成 FTS5 的 MATCH 表达式（每个 token 加引号，避免 OR/NEAR 等被当成语法）
 * @param {string[]} tokens
 * @param {'and'|'or'} [mode]
 */
export function buildMatchExpression(tokens, mode = 'and') {
  const cleaned = [...new Set((tokens ?? []).map(normalizeToken).filter(Boolean))]
  if (cleaned.length === 0) return ''
  const joiner = mode === 'or' ? ' OR ' : ' AND '
  return cleaned.map((token) => `"${token}"`).join(joiner)
}

/**
 * 生成 LIKE 降级模式（FTS5 不可用时使用）
 * @param {string[]} tokens
 */
export function buildLikePatterns(tokens) {
  return [...new Set((tokens ?? []).map(normalizeToken).filter(Boolean))].map(
    (token) => `% ${token} %`,
  )
}
