import test from 'node:test'
import assert from 'node:assert/strict'
import { MIGRATIONS } from '../electron/db/database.js'
import { createIndexRepository } from '../electron/db/repositories/IndexRepository.js'

let DatabaseSync = null
try {
  ;({ DatabaseSync } = await import('node:sqlite'))
} catch {
  DatabaseSync = null
}

function createDatabase(t) {
  if (!DatabaseSync) {
    t.skip('当前 Node 未提供 node:sqlite，跳过真实 SQLite 校验')
    return null
  }
  const db = new DatabaseSync(':memory:')
  for (const migration of MIGRATIONS) migration.up(db)
  return db
}

test('索引仓储：迁移建表、FTS5 检索与过滤真实可用', (t) => {
  const db = createDatabase(t)
  if (!db) return

  const repo = createIndexRepository(db)
  assert.equal(repo.fts, true, 'SQLite 应支持 FTS5')

  const tsFileId = repo.insertFile({
    projectId: 'p1',
    path: 'src/App.tsx',
    lang: 'tsx',
    size: 120,
    mtime: 1,
    sha1: 'aaa',
    indexedAt: 100,
  })
  repo.replaceSymbols(tsFileId, [
    { name: 'useEffectDemo', kind: 'function', startLine: 1, endLine: 3 },
  ])
  repo.upsertDocument({
    fileId: tsFileId,
    projectId: 'p1',
    path: 'src/App.tsx',
    lang: 'tsx',
    symbol: 'useEffectDemo',
    tokens: ' useEffect use effect useeffectdemo ',
  })

  const pyFileId = repo.insertFile({
    projectId: 'p1',
    path: 'src/user.py',
    lang: 'py',
    size: 80,
    mtime: 2,
    sha1: 'bbb',
    indexedAt: 101,
  })
  repo.replaceSymbols(pyFileId, [
    { name: 'get_user_by_id', kind: 'function', startLine: 1, endLine: 4 },
  ])
  repo.upsertDocument({
    fileId: pyFileId,
    projectId: 'p1',
    path: 'src/user.py',
    lang: 'py',
    symbol: 'get_user_by_id',
    tokens: ' get_user_by_id getuserbyid get user by id 用户 户信 信息 ',
  })

  const andRows = repo.searchDocuments({
    projectId: 'p1',
    match: '"use" AND "effect"',
    terms: ['use', 'effect'],
    limit: 10,
  })
  assert.equal(andRows.length, 1)
  assert.equal(andRows[0].path, 'src/App.tsx')

  const langRows = repo.searchDocuments({
    projectId: 'p1',
    match: '"用户"',
    terms: ['用户'],
    limit: 10,
    lang: 'py',
  })
  assert.equal(langRows.length, 1)
  assert.equal(langRows[0].path, 'src/user.py')

  const pathRows = repo.searchDocuments({
    projectId: 'p1',
    match: '"用户"',
    terms: ['用户'],
    limit: 10,
    pathPrefix: 'src/App%',
  })
  assert.equal(pathRows.length, 0)

  const snakeRows = repo.searchDocuments({
    projectId: 'p1',
    match: '"getuserbyid"',
    terms: ['getuserbyid'],
    limit: 10,
  })
  assert.equal(snakeRows.length, 1)

  const symbols = repo.searchSymbols({ projectId: 'p1', name: 'useEffect', limit: 10 })
  assert.equal(symbols.length, 1)
  assert.equal(symbols[0].name, 'useEffectDemo')
  assert.equal(symbols[0].path, 'src/App.tsx')

  const exactSymbols = repo.searchSymbols({ projectId: 'p1', name: 'get_user_by_id', limit: 10 })
  assert.equal(exactSymbols[0].name, 'get_user_by_id')

  const counts = repo.counts('p1')
  assert.equal(counts.files, 2)
  assert.equal(counts.symbols, 2)
  assert.equal(counts.lastIndexedAt, 101)

  repo.replaceEdges('p1', 'src/App.tsx', [
    { fromPath: 'src/App.tsx', toPath: 'src/user.py', spec: './user', kind: 'import' },
  ])
  assert.equal(repo.counts('p1').edges, 1)

  repo.deleteDocument(tsFileId)
  assert.equal(
    repo.searchDocuments({ projectId: 'p1', match: '"use"', terms: ['use'], limit: 10 }).length,
    0,
  )

  repo.deleteProjectIndex('p1')
  assert.equal(repo.counts('p1').files, 0)
  assert.equal(repo.counts('p1').edges, 0)

  db.close?.()
})

test('索引仓储：缺少 FTS5 时走 LIKE 降级', (t) => {
  const db = createDatabase(t)
  if (!db) return

  // 删掉迁移里建的 FTS 表，模拟 FTS5 不可用
  db.exec('DROP TABLE code_fts')
  const repo = createIndexRepository(db)
  assert.equal(repo.fts, false)

  const fileId = repo.insertFile({
    projectId: 'p2',
    path: 'src/main.py',
    lang: 'py',
    size: 10,
    mtime: 1,
    sha1: 'ccc',
    indexedAt: 1,
  })
  repo.upsertDocument({
    fileId,
    projectId: 'p2',
    path: 'src/main.py',
    lang: 'py',
    symbol: 'get_user_by_id',
    tokens: ' get_user_by_id getuserbyid get user by id ',
  })

  const rows = repo.searchDocuments({
    projectId: 'p2',
    terms: ['get', 'user', 'by', 'id'],
    limit: 10,
  })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].path, 'src/main.py')

  const filtered = repo.searchDocuments({
    projectId: 'p2',
    terms: ['get', 'user'],
    limit: 10,
    lang: 'ts',
  })
  assert.equal(filtered.length, 0)

  db.close?.()
})
