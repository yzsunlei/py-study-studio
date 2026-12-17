import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildMatcher,
  findHitLine,
  normalizeLang,
  parseQuery,
  selectSymbolAtLine,
  sliceSnippet,
} from '../electron/search/query.js'

test('查询串解析出 path / lang / symbol 过滤', () => {
  const parsed = parseQuery('useEffect path:src/api lang:tsx')
  assert.ok(parsed.terms.includes('useeffect'))
  assert.equal(parsed.filters.path, 'src/api')
  assert.equal(parsed.filters.lang, 'tsx')
  assert.equal(parsed.filters.symbol, null)

  const symbolOnly = parseQuery('symbol:get_user_by_id')
  assert.equal(symbolOnly.filters.symbol, 'get_user_by_id')
  assert.deepEqual(symbolOnly.terms, [])

  const aliased = parseQuery('foo lang:python path:"./src"')
  assert.equal(aliased.filters.lang, 'py')
  assert.equal(aliased.filters.path, 'src')
})

test('扩展过滤参数与查询串合并', () => {
  const parsed = parseQuery('req.body', { path: 'src', lang: 'javascript' })
  assert.deepEqual(parsed.terms, ['req', 'body'])
  assert.equal(parsed.filters.path, 'src')
  assert.equal(parsed.filters.lang, 'js')
})

test('语言别名归一化', () => {
  assert.equal(normalizeLang('python'), 'py')
  assert.equal(normalizeLang('TypeScript'), 'ts')
  assert.equal(normalizeLang(''), null)
})

test('AND 与 OR（宽松）匹配表达式', () => {
  assert.equal(buildMatcher(['use', 'effect']), '"use" AND "effect"')
  assert.equal(buildMatcher(['use', 'effect'], { fuzzy: true }), '"use" OR "effect"')
})

test('命中行定位：优先所有 token 都出现的行', () => {
  const content = ['const a = 1', 'const value = useEffect(cb)', '// req.body 示例'].join('\n')
  const hit = findHitLine(content, ['effect', 'use'])
  assert.equal(hit.line, 2)
  assert.equal(hit.all, true)

  const anyHit = findHitLine(content, ['req', 'body'])
  assert.equal(anyHit.line, 3)
})

test('片段以命中行为中心截取，行号不越界', () => {
  const lines = Array.from({ length: 120 }, (_item, index) => `line ${index + 1}`)
  const content = lines.join('\n')

  const middle = sliceSnippet({ content, hitLine: 60 })
  assert.equal(middle.startLine, 20)
  assert.equal(middle.endLine, 100)
  assert.equal(middle.totalLines, 120)

  const first = sliceSnippet({ content, hitLine: 1 })
  assert.equal(first.startLine, 1)
  assert.equal(first.endLine, 41)

  const last = sliceSnippet({ content, hitLine: 120 })
  assert.equal(last.startLine, 80)
  assert.equal(last.endLine, 120)

  const over = sliceSnippet({ content, hitLine: 999 })
  assert.equal(over.endLine, 120)
})

test('片段超长时截断并给出提示', () => {
  const content = Array.from({ length: 80 }, () => 'x'.repeat(200)).join('\n')
  const slice = sliceSnippet({ content, hitLine: 40, maxChars: 500 })
  assert.ok(slice.snippet.length < 600)
  assert.ok(slice.snippet.endsWith('…（片段已截断）'))
})

test('选中覆盖命中行的最内层符号', () => {
  const symbols = [
    { name: 'outer', kind: 'function', start_line: 1, end_line: 40 },
    { name: 'inner', kind: 'function', start_line: 10, end_line: 20 },
  ]
  assert.equal(selectSymbolAtLine(symbols, 15).name, 'inner')
  assert.equal(selectSymbolAtLine(symbols, 30).name, 'outer')
  assert.equal(selectSymbolAtLine(symbols, 80), null)
})
