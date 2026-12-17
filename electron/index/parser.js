/**
 * 符号抽取：TS/TSX/JS 与 Python。
 *
 * 默认使用「正则 + 括号/缩进配对」的降级引擎，接口与 tree-sitter 版保持一致：
 * 传入 `treeSitter.extractSymbols` 即可换成 AST 解析，失败时自动回落到正则并标记 degraded。
 * 行号统一从 1 开始。
 */

/** 当前默认引擎；tree-sitter grammar 不可用时如实暴露，界面会标注「降级索引」 */
export const PARSER_ENGINE = 'regex'

const JS_KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'function',
  'class',
  'const',
  'let',
  'var',
  'new',
  'else',
  'do',
  'try',
  'finally',
  'typeof',
  'await',
  'yield',
  'import',
  'export',
  'super',
  'this',
  'with',
  'case',
  'default',
])

/**
 * 逐行计算花括号深度（跳过字符串与注释），供行范围配对
 * @param {string[]} lines
 */
export function computeDepths(lines) {
  const before = new Array(lines.length)
  const after = new Array(lines.length)
  let depth = 0
  let inBlockComment = false

  for (let i = 0; i < lines.length; i += 1) {
    before[i] = depth
    const line = lines[i]
    let j = 0
    while (j < line.length) {
      const ch = line[j]
      const next = line[j + 1]

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false
          j += 2
          continue
        }
        j += 1
        continue
      }
      if (ch === '/' && next === '/') break
      if (ch === '/' && next === '*') {
        inBlockComment = true
        j += 2
        continue
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch
        j += 1
        while (j < line.length) {
          if (line[j] === '\\') {
            j += 2
            continue
          }
          if (line[j] === quote) {
            j += 1
            break
          }
          j += 1
        }
        continue
      }
      if (ch === '{') depth += 1
      else if (ch === '}') depth = Math.max(0, depth - 1)
      j += 1
    }
    after[i] = depth
  }

  return { before, after }
}

/**
 * 声明块的行范围：括号深度回到声明前即结束；单行声明返回自身
 */
function blockEndLine(before, after, startIdx) {
  const startDepth = after[startIdx]
  if (startDepth <= before[startIdx]) return startIdx
  for (let j = startIdx + 1; j < after.length; j += 1) {
    if (after[j] < startDepth) return j
  }
  return after.length - 1
}

/**
 * TS/TSX/JS 符号抽取
 * @param {string} text
 * @returns {{ name: string, kind: string, startLine: number, endLine: number }[]}
 */
export function extractJsSymbols(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const { before, after } = computeDepths(lines)

  const symbols = []
  const seen = new Set()
  const classes = []

  function add(name, kind, startLine, endLine) {
    const key = `${kind}:${name}:${startLine}`
    if (seen.has(key)) return
    seen.add(key)
    symbols.push({ name, kind, startLine, endLine: Math.max(startLine, endLine) })
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.trim() === '') continue

    let match

    if ((match = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(line))) {
      add(match[1], 'function', i + 1, blockEndLine(before, after, i) + 1)
      continue
    }

    if ((match = /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(line))) {
      const end = blockEndLine(before, after, i)
      add(match[1], 'class', i + 1, end + 1)
      classes.push({ start: i, end, depth: before[i] })
      continue
    }

    if ((match = /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/.exec(line))) {
      add(match[1], 'interface', i + 1, blockEndLine(before, after, i) + 1)
      continue
    }

    if ((match = /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]/.exec(line))) {
      add(match[1], 'type', i + 1, blockEndLine(before, after, i) + 1)
      continue
    }

    if (
      (match = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(
        line,
      ))
    ) {
      add(match[1], 'function', i + 1, blockEndLine(before, after, i) + 1)
      continue
    }

    if ((match = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(line))) {
      add(match[1], 'variable', i + 1, i + 1)
      continue
    }

    if ((match = /^\s*export\s*\{([^}]*)\}/.exec(line))) {
      for (const rawName of match[1].split(',')) {
        const name = rawName.trim().split(/\s+as\s+/).pop().trim()
        if (name !== '') add(name, 'export', i + 1, i + 1)
      }
    }
  }

  // 方法：只认类体内一层深度的 `name(...) {`
  for (const cls of classes) {
    for (let i = cls.start + 1; i < cls.end; i += 1) {
      const trimmed = lines[i].trim()
      if (trimmed === '' || trimmed.startsWith('//') || trimmed.startsWith('*')) continue
      if (before[i] !== cls.depth + 1) continue

      const match =
        /^(?:(?:public|private|protected|static|async|readonly|override|get|set|\*)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/.exec(
          trimmed,
        )
      if (!match) continue
      const name = match[1]
      if (JS_KEYWORDS.has(name)) continue
      add(name, 'method', i + 1, blockEndLine(before, after, i) + 1)
    }
  }

  return symbols.sort((a, b) => a.startLine - b.startLine)
}

function indentWidth(line) {
  const match = /^[ \t]*/.exec(line)
  if (!match) return 0
  let width = 0
  for (const ch of match[0]) width += ch === '\t' ? 4 : 1
  return width
}

/**
 * Python 代码块结束行：缩进回到定义行即结束
 */
function pythonBlockEnd(lines, startIdx, indent) {
  let last = startIdx
  for (let j = startIdx + 1; j < lines.length; j += 1) {
    const raw = lines[j]
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue
    if (indentWidth(raw) <= indent) break
    last = j
  }
  return last
}

const ROUTE_DECORATORS = new Set(['get', 'post', 'put', 'patch', 'delete', 'route', 'websocket', 'api_route'])

/**
 * Python 符号抽取：def / class / 装饰器（路由） / 顶层赋值
 * @param {string} text
 * @returns {{ name: string, kind: string, startLine: number, endLine: number }[]}
 */
export function extractPythonSymbols(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const symbols = []
  const seen = new Set()

  function add(name, kind, startLine, endLine) {
    const key = `${kind}:${name}:${startLine}`
    if (seen.has(key)) return
    seen.add(key)
    symbols.push({ name, kind, startLine, endLine: Math.max(startLine, endLine) })
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.trim() === '') continue
    const indent = indentWidth(line)

    const def = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(line)
    if (def) {
      const end = pythonBlockEnd(lines, i, indent)
      add(def[2], indent > 0 ? 'method' : 'function', i + 1, end + 1)
      continue
    }

    const cls = /^(\s*)class\s+([A-Za-z_]\w*)/.exec(line)
    if (cls) {
      const end = pythonBlockEnd(lines, i, indent)
      add(cls[2], 'class', i + 1, end + 1)
      continue
    }

    const decorator = /^(\s*)@([A-Za-z_][\w.]*)/.exec(line)
    if (decorator) {
      const expression = decorator[2]
      const segments = expression.split('.')
      const last = segments[segments.length - 1]
      const isRoute = ROUTE_DECORATORS.has(last) || segments.includes('route')
      let name = expression
      let endLine = i + 1

      // 装饰器通常紧跟被装饰的 def/class，名字取被装饰对象，行范围覆盖整个函数
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j += 1) {
        const next = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/.exec(lines[j])
        if (next) {
          name = next[1]
          endLine = pythonBlockEnd(lines, j, indentWidth(lines[j])) + 1
          break
        }
        const nextClass = /^\s*class\s+([A-Za-z_]\w*)/.exec(lines[j])
        if (nextClass) {
          name = nextClass[1]
          endLine = pythonBlockEnd(lines, j, indentWidth(lines[j])) + 1
          break
        }
        if (!/^\s*@/.test(lines[j])) break
      }

      add(name, isRoute ? 'route' : 'decorator', i + 1, endLine)
      continue
    }

    if (indent === 0) {
      const assignment = /^([A-Za-z_]\w*)\s*(?::[^=]+)?=(?!=)/.exec(line)
      if (assignment) add(assignment[1], 'variable', i + 1, i + 1)
    }
  }

  return symbols.sort((a, b) => a.startLine - b.startLine)
}

/**
 * 创建解析器；传入 tree-sitter 适配器即可切换到 AST 引擎
 * @param {{ treeSitter?: { extractSymbols: (input: { path?: string, lang: string, text: string }) => { symbols?: any[] }|null }|null }} [options]
 */
export function createSourceParser(options = {}) {
  const treeSitter = options.treeSitter ?? null
  const engine = typeof treeSitter?.extractSymbols === 'function' ? 'tree-sitter' : 'regex'

  /**
   * @param {{ path?: string, lang: string, text: string }} input
   * @returns {{ engine: string, symbols: { name: string, kind: string, startLine: number, endLine: number }[], degraded: boolean }}
   */
  function extractSymbols(input) {
    const { path: filePath = null, lang, text } = input

    if (engine === 'tree-sitter') {
      try {
        const parsed = treeSitter.extractSymbols({ path: filePath, lang, text })
        const symbols = parsed?.symbols
        if (Array.isArray(symbols) && symbols.length > 0) {
          return { engine, symbols, degraded: false }
        }
      } catch {
        // 语法错误或 grammar 缺失：降级为正则抽取，不中断整体索引
      }
    }

    let symbols = []
    if (lang === 'py') symbols = extractPythonSymbols(text)
    else if (lang === 'ts' || lang === 'tsx' || lang === 'js' || lang === 'jsx') {
      symbols = extractJsSymbols(text)
    }

    return { engine, symbols, degraded: engine === 'tree-sitter' }
  }

  return { engine, extractSymbols }
}

/**
 * 符号名列表：写入 FTS 的 symbol 列，便于按符号名直接命中
 * @param {{ name: string }[]} symbols
 * @param {number} [limit]
 */
export function symbolNames(symbols, limit = 200) {
  return [...new Set((symbols ?? []).map((symbol) => symbol.name).filter(Boolean))]
    .slice(0, limit)
    .join(' ')
}
