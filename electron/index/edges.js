/**
 * 依赖边：抽取文件级 import / require / from 关系，并解析到项目内真实文件。
 * 解析不到项目内目标时保留 spec、to_path 为空（第三方包或缺失文件）。
 */

import path from 'node:path'

/** 相对导入补全时尝试的扩展名（顺序即优先级） */
const JS_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']

const IMPORT_FROM_PATTERN =
  /(?:^|\n)\s*import\s+(?:type\s+)?(?:[\w$*{}\s,]+?\s+from\s+)?['"]([^'"]+)['"]/g
const EXPORT_FROM_PATTERN = /(?:^|\n)\s*export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/g
const REQUIRE_PATTERN = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g
const DYNAMIC_IMPORT_PATTERN = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g

function collect(text, pattern, kind, into) {
  pattern.lastIndex = 0
  let match
  while ((match = pattern.exec(text)) !== null) {
    into.push({ spec: match[1], kind })
  }
}

/**
 * 抽取原始导入声明（未解析路径）
 * @param {{ lang: string, text: string }} input
 * @returns {{ spec: string, kind: string, module?: string, level?: number }[]}
 */
export function extractImports(input) {
  const { lang, text } = input
  const source = String(text ?? '')
  const imports = []

  if (lang === 'py') {
    for (const line of source.split(/\r?\n/)) {
      if (line.trim() === '') continue

      const fromMatch = /^\s*from\s+(\.*)([\w.]*)\s+import\s+(.+)$/.exec(line)
      if (fromMatch) {
        const level = fromMatch[1].length
        const module = fromMatch[2].replace(/\.$/, '')
        if (level > 0 || module !== '') {
          imports.push({
            spec: `${'.'.repeat(level)}${module}`,
            kind: 'from',
            module,
            level,
          })
        }
        continue
      }

      const importMatch = /^\s*import\s+(.+)$/.exec(line)
      if (importMatch) {
        for (const raw of importMatch[1].split(',')) {
          const module = raw.trim().split(/\s+as\s+/)[0].trim()
          if (/^[\w.]+$/.test(module)) imports.push({ spec: module, kind: 'import', module, level: 0 })
        }
      }
    }
    return imports
  }

  collect(source, IMPORT_FROM_PATTERN, 'import', imports)
  collect(source, EXPORT_FROM_PATTERN, 'export', imports)
  collect(source, REQUIRE_PATTERN, 'require', imports)
  collect(source, DYNAMIC_IMPORT_PATTERN, 'dynamic', imports)
  return imports
}

function toExists(exists) {
  if (typeof exists === 'function') return exists
  if (exists instanceof Set) return (candidate) => exists.has(candidate)
  return () => false
}

/**
 * 解析 JS/TS 的相对导入（含扩展名与 index.* 补全）
 * @param {string} fromPath
 * @param {string} spec
 * @param {(candidate: string) => boolean} exists
 * @returns {string|null}
 */
export function resolveJsImport(fromPath, spec, exists) {
  if (!spec.startsWith('.')) return null

  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromPath), spec))
  if (base.startsWith('..')) return null

  const extension = path.posix.extname(base)
  const candidates = []
  if (extension !== '') {
    candidates.push(base)
    // TS 项目里常见 `import './a.js'` 实际指向 a.ts
    if (extension === '.js' || extension === '.jsx') {
      const stem = base.slice(0, -extension.length)
      for (const alt of ['.ts', '.tsx', '.jsx', '.js']) candidates.push(`${stem}${alt}`)
    }
  } else {
    for (const ext of JS_EXTENSIONS) candidates.push(`${base}${ext}`)
    for (const ext of JS_EXTENSIONS) candidates.push(`${base}/index${ext}`)
  }

  return candidates.find((candidate) => exists(candidate)) ?? null
}

/**
 * 解析 Python 模块到项目内文件（相对导入按层级回溯目录）
 * @param {{ fromPath: string, module?: string, level?: number }} input
 * @param {(candidate: string) => boolean} exists
 * @returns {string|null}
 */
export function resolvePythonImport(input, exists) {
  const { fromPath, module = '', level = 0 } = input
  const parts = String(module ?? '')
    .split('.')
    .filter(Boolean)

  let baseDir = ''
  if (level > 0) {
    baseDir = path.posix.dirname(fromPath)
    for (let i = 1; i < level; i += 1) {
      if (baseDir === '.' || baseDir === '') return null
      baseDir = path.posix.dirname(baseDir)
    }
  }
  if (baseDir.startsWith('..')) return null

  const candidates = []
  if (parts.length > 0) {
    const base = path.posix.join(baseDir === '.' ? '' : baseDir, ...parts)
    candidates.push(`${base}.py`, `${base}/__init__.py`)
  } else {
    candidates.push(path.posix.join(baseDir === '' ? '.' : baseDir, '__init__.py'))
  }

  return candidates.find((candidate) => exists(candidate)) ?? null
}

/**
 * 把导入声明解析成依赖边
 * @param {{ fromPath: string, lang: string, imports?: any[], text?: string, exists: Set<string>|((candidate: string) => boolean) }} input
 * @returns {{ fromPath: string, toPath: string|null, spec: string, kind: string }[]}
 */
export function resolveImports(input) {
  const { fromPath, lang } = input
  const exists = toExists(input.exists)
  const imports = input.imports ?? extractImports({ lang, text: input.text ?? '' })

  const edges = []
  const seen = new Set()

  for (const item of imports) {
    let toPath = null
    if (lang === 'py') {
      toPath = resolvePythonImport({ fromPath, module: item.module ?? item.spec, level: item.level ?? 0 }, exists)
    } else {
      toPath = resolveJsImport(fromPath, item.spec, exists)
    }

    const key = `${item.spec}:${item.kind}:${toPath ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    edges.push({ fromPath, toPath, spec: item.spec, kind: item.kind })
  }

  return edges
}
