import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MAX_INDEX_BYTES,
  createIgnoreRules,
  loadIgnoreRules,
  parseIgnoreFile,
} from '../electron/project/ignoreRules.js'

test('内置忽略目录在任何层级都被跳过', () => {
  const rules = createIgnoreRules()
  for (const rel of ['node_modules', 'src/node_modules', 'dist', 'a/b/.git', '__pycache__', '.pystudy']) {
    assert.equal(rules.isIgnored(rel, { isDir: true }), true, rel)
    assert.equal(rules.isIgnored(`${rel}/x.js`), true, rel)
  }
  assert.equal(rules.isIgnored('src/app.py'), false)
})

test('内置忽略文件与大文件上限', () => {
  const rules = createIgnoreRules()
  assert.equal(rules.isIgnored('assets/app.min.js'), true)
  assert.equal(rules.isIgnored('assets/app.js.map'), true)
  assert.equal(rules.shouldIndex('assets/logo.png', 10), false)
  assert.equal(rules.shouldIndex('src/app.py', MAX_INDEX_BYTES + 1), false)
  assert.equal(rules.shouldIndex('src/app.py', 2048), true)
})

test('解析 gitignore 语法：注释、取反、目录、锚定与 **', () => {
  const rules = createIgnoreRules({
    ignoreContent: [
      '# 注释行不生效',
      '',
      '*.log',
      '!keep.log',
      'temp/',
      '/root-only.txt',
      'docs/**/*.md',
    ].join('\n'),
  })

  assert.equal(rules.isIgnored('debug.log'), true)
  assert.equal(rules.isIgnored('logs/debug.log'), true)
  assert.equal(rules.isIgnored('logs/keep.log'), false)
  assert.equal(rules.isIgnored('temp', { isDir: true }), true)
  assert.equal(rules.isIgnored('temp/a.txt'), true)
  assert.equal(rules.isIgnored('sub/temp', { isDir: true }), true)
  assert.equal(rules.isIgnored('root-only.txt'), true)
  assert.equal(rules.isIgnored('sub/root-only.txt'), false)
  assert.equal(rules.isIgnored('docs/a/b.md'), true)
  assert.equal(rules.isIgnored('docs/readme.md'), true)
  assert.equal(rules.isIgnored('docs/readme.txt'), false)
})

test('parseIgnoreFile 输出去重后的规则元信息', () => {
  const rules = parseIgnoreFile('!build/\n/root.txt\n')
  assert.equal(rules.length, 2)
  assert.equal(rules[0].negated, true)
  assert.equal(rules[0].dirOnly, true)
  assert.equal(rules[1].anchored, true)
})

test('读取项目根 .pystudyignore，被忽略目录内的取反不生效', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-ignore-'))
  fs.writeFileSync(path.join(root, '.pystudyignore'), 'generated/\n!generated/keep.js\n', 'utf8')

  const rules = loadIgnoreRules(root)
  assert.equal(rules.isIgnored('generated', { isDir: true }), true)
  assert.equal(rules.isIgnored('generated/keep.js'), true)
  assert.equal(rules.isIgnored('src/main.js'), false)
})

test('未提供 .pystudyignore 时只使用内置规则', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-ignore-'))
  const rules = loadIgnoreRules(root)
  assert.equal(rules.isIgnored('node_modules/a.js'), true)
  assert.equal(rules.isIgnored('custom/whatever.txt'), false)
})
