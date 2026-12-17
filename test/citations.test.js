import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { extractCitations, validateCitations } from '../electron/runtime/citations.js'

function makeTempProject(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-cite-'))
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content, 'utf8')
  }
  return root
}

test('从回答中提取 path:startLine-endLine 并去重', () => {
  const text = '入口在 src/app.py:10-20，配置在 `config/settings.py:3`，重复引用 src/app.py:10-20。'
  const citations = extractCitations(text)

  assert.equal(citations.length, 2)
  assert.deepEqual(
    citations.map((item) => `${item.path}:${item.startLine}-${item.endLine ?? item.startLine}`),
    ['src/app.py:10-20', 'config/settings.py:3-3'],
  )
})

test('普通文字与网址不会被误判为引用', () => {
  assert.deepEqual(extractCitations('没有引用的普通回答'), [])
  assert.deepEqual(extractCitations('见 https://example.com/a.py'), [])
})

test('引用校验标出不存在、越界与超出项目范围的路径', () => {
  const root = makeTempProject({
    'src/app.py': 'line1\nline2\nline3',
  })

  const citations = extractCitations(
    'src/app.py:1-2 src/missing.py:1 src/app.py:99 ../outside.py:1',
  )
  const result = validateCitations(citations, { projectRoot: root })
  const appFile = result.find((item) => item.path === 'src/app.py' && item.startLine === 1)
  const beyond = result.find((item) => item.path === 'src/app.py' && item.startLine === 99)
  const missing = result.find((item) => item.path === 'src/missing.py')
  const outside = result.find((item) => item.path === '../outside.py')

  assert.equal(appFile.exists, true)
  assert.match(beyond.reason, /行号超出/)
  assert.match(missing.reason, /不存在/)
  assert.match(outside.reason, /超出项目范围/)
})

test('存在的引用被标记为有效', () => {
  const root = makeTempProject({ 'a.py': 'one\ntwo' })
  const result = validateCitations(extractCitations('a.py:1-2'), { projectRoot: root })
  assert.equal(result[0].exists, true)
  assert.equal(result[0].reason, null)
})

test('无项目上下文时引用一律视为无效', () => {
  const result = validateCitations(extractCitations('a.py:1'), { projectRoot: null })
  assert.equal(result[0].exists, false)
})
