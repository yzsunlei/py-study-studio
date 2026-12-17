import test from 'node:test'
import assert from 'node:assert/strict'
import {
  extractImports,
  resolveImports,
  resolveJsImport,
  resolvePythonImport,
} from '../electron/index/edges.js'

test('JS/TS 抽取静态导入、再导出、require 与动态导入', () => {
  const text = [
    "import { a } from './a'",
    "import type { B } from '../types/b'",
    "import React from 'react'",
    "import './styles.css'",
    "export { c } from './c'",
    "export * from './d'",
    "const e = require('./e')",
    "const f = await import('./f')",
  ].join('\n')

  const imports = extractImports({ lang: 'ts', text })
  const specs = imports.map((item) => item.spec)
  assert.ok(specs.includes('./a'))
  assert.ok(specs.includes('../types/b'))
  assert.ok(specs.includes('react'))
  assert.ok(specs.includes('./styles.css'))
  assert.ok(specs.includes('./c'))
  assert.ok(specs.includes('./d'))
  assert.ok(specs.includes('./e'))
  assert.ok(specs.includes('./f'))
  assert.equal(imports.find((item) => item.spec === './e').kind, 'require')
  assert.equal(imports.find((item) => item.spec === './f').kind, 'dynamic')
})

test('相对导入可解析到真实文件（含扩展名与 index.* 补全）', () => {
  const existing = new Set(['src/a.ts', 'src/api/index.ts', 'src/util.js'])

  assert.equal(resolveJsImport('src/main.ts', './a', (p) => existing.has(p)), 'src/a.ts')
  assert.equal(resolveJsImport('src/main.ts', './api', (p) => existing.has(p)), 'src/api/index.ts')
  assert.equal(resolveJsImport('src/main.ts', './util.js', (p) => existing.has(p)), 'src/util.js')
  assert.equal(resolveJsImport('src/main.ts', './missing', (p) => existing.has(p)), null)
})

test('第三方包保留 spec 且 to_path 为空', () => {
  const edges = resolveImports({
    fromPath: 'src/main.ts',
    lang: 'ts',
    imports: [{ spec: 'react', kind: 'import' }],
    exists: new Set(['src/main.ts']),
  })
  assert.deepEqual(edges, [
    { fromPath: 'src/main.ts', toPath: null, spec: 'react', kind: 'import' },
  ])
})

test('Python from pkg.mod import x 映射到 pkg/mod.py 或 __init__.py', () => {
  const existing = new Set(['pkg/mod.py', 'pkg/other/__init__.py', 'app/services/user.py'])

  assert.equal(
    resolvePythonImport({ fromPath: 'app/main.py', module: 'pkg.mod', level: 0 }, (p) =>
      existing.has(p),
    ),
    'pkg/mod.py',
  )
  assert.equal(
    resolvePythonImport({ fromPath: 'app/main.py', module: 'pkg.other', level: 0 }, (p) =>
      existing.has(p),
    ),
    'pkg/other/__init__.py',
  )
  assert.equal(
    resolvePythonImport({ fromPath: 'app/routes.py', module: 'services.user', level: 1 }, (p) =>
      existing.has(p),
    ),
    'app/services/user.py',
  )
  assert.equal(
    resolvePythonImport({ fromPath: 'app/routes.py', module: 'json', level: 0 }, (p) =>
      existing.has(p),
    ),
    null,
  )
})

test('Python 相对导入按层级回溯目录', () => {
  const existing = new Set(['app/__init__.py', 'app/user.py', 'app/user/mod.py', 'app/user/__init__.py'])

  assert.equal(
    resolvePythonImport({ fromPath: 'app/user/service.py', module: '', level: 1 }, (p) =>
      existing.has(p),
    ),
    'app/user/__init__.py',
  )
  assert.equal(
    resolvePythonImport({ fromPath: 'app/user/service.py', module: 'mod', level: 1 }, (p) =>
      existing.has(p),
    ),
    'app/user/mod.py',
  )
  assert.equal(
    resolvePythonImport({ fromPath: 'app/user/service.py', module: 'user', level: 2 }, (p) =>
      existing.has(p),
    ),
    'app/user.py',
  )
})

test('Python 导入声明能解析成边并去重', () => {
  const text = ['import os', 'from pkg.mod import x', 'from .service import y'].join('\n')
  const edges = resolveImports({
    fromPath: 'app/main.py',
    lang: 'py',
    text,
    exists: new Set(['app/main.py', 'pkg/mod.py', 'app/service.py']),
  })

  assert.ok(edges.some((edge) => edge.spec === 'pkg.mod' && edge.toPath === 'pkg/mod.py'))
  assert.ok(edges.some((edge) => edge.spec === 'os' && edge.toPath === null))
  assert.ok(edges.some((edge) => edge.spec === '.service' && edge.toPath === 'app/service.py'))
  assert.equal(new Set(edges.map((edge) => `${edge.spec}:${edge.toPath}`)).size, edges.length)
})
