import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MIGRATIONS } from '../electron/db/database.js'
import { createCodeService } from '../electron/code/codeService.js'

let DatabaseSync = null
try {
  ;({ DatabaseSync } = await import('node:sqlite'))
} catch {
  DatabaseSync = null
}

function createProject(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'py-study-code-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'src'))
  fs.mkdirSync(path.join(dir, 'node_modules'))
  fs.mkdirSync(path.join(dir, '.git'))
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n')
  fs.writeFileSync(path.join(dir, 'src', 'app.py'), 'def main():\n    print("hi")\n')
  fs.writeFileSync(path.join(dir, 'node_modules', 'x.js'), 'x')
  fs.writeFileSync(path.join(dir, '.git', 'config'), 'x')
  return dir
}

function createDatabase(t) {
  if (!DatabaseSync) {
    t.skip('当前 Node 未提供 node:sqlite，跳过真实 SQLite 校验')
    return null
  }
  const db = new DatabaseSync(':memory:')
  for (const migration of MIGRATIONS) migration.up(db)
  db.prepare(
    'INSERT INTO index_files (id, project_id, path, lang, size, mtime, sha1, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(1, 'p1', 'src/app.py', 'python', 30, 1, 'sha', 1)
  db.prepare(
    'INSERT INTO index_symbols (id, file_id, name, kind, start_line, end_line) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(1, 1, 'main', 'function', 1, 2)
  db.prepare(
    'INSERT INTO index_edges (project_id, from_path, to_path, spec, kind) VALUES (?, ?, ?, ?, ?)',
  ).run('p1', 'src/other.py', 'src/app.py', 'app', 'import')
  db.prepare(
    'INSERT INTO index_edges (project_id, from_path, to_path, spec, kind) VALUES (?, ?, ?, ?, ?)',
  ).run('p1', 'src/app.py', 'src/util.py', 'util', 'import')
  return db
}

test('代码浏览：文件树过滤忽略目录，读取内容与越界拦截', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const dir = createProject(t)
  const service = createCodeService({
    getDatabase: () => db,
    project: { getProjectRoot: () => dir },
  })

  const tree = service.tree({ projectId: 'p1', dir: '' })
  const names = tree.entries.map((entry) => entry.name)
  assert.ok(names.includes('src'))
  assert.ok(names.includes('README.md'))
  assert.ok(!names.includes('node_modules'))
  assert.ok(!names.includes('.git'))

  const read = service.read({ projectId: 'p1', path: 'src/app.py' })
  assert.match(read.content, /def main/)
  assert.equal(read.truncated, false)

  assert.throws(() => service.read({ projectId: 'p1', path: '../escape.py' }), /路径非法/)
  assert.throws(() => service.read({ projectId: 'p1', path: 'missing.py' }), /文件不存在/)
})

test('代码浏览：符号列表与文件引用关系', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const dir = createProject(t)
  const service = createCodeService({
    getDatabase: () => db,
    project: { getProjectRoot: () => dir },
  })

  const symbols = service.symbols({ projectId: 'p1', path: 'src/app.py' })
  assert.deepEqual(symbols, [{ name: 'main', kind: 'function', startLine: 1, endLine: 2 }])

  const refs = service.callers({ projectId: 'p1', path: 'src/app.py' })
  assert.equal(refs.path, 'src/app.py')
  assert.equal(refs.incoming[0].path, 'src/other.py')
  assert.equal(refs.outgoing[0].path, 'src/util.py')

  const bySymbol = service.callers({ projectId: 'p1', symbol: 'main' })
  assert.equal(bySymbol.path, 'src/app.py')
  assert.throws(() => service.callers({ projectId: 'p1', symbol: 'missing' }), /未找到符号或文件/)
})
