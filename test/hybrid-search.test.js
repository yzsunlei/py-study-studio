import test from 'node:test'
import assert from 'node:assert/strict'
import { MIGRATIONS } from '../electron/db/database.js'
import { createMaterialRepository } from '../electron/material/repository.js'
import { createHybridSearch, diversify, rankFusion } from '../electron/search/hybridSearch.js'

let DatabaseSync = null
try {
  ;({ DatabaseSync } = await import('node:sqlite'))
} catch {
  DatabaseSync = null
}

function seedMaterials(t) {
  if (!DatabaseSync) {
    t.skip('当前 Node 未提供 node:sqlite，跳过真实 SQLite 校验')
    return null
  }
  const db = new DatabaseSync(':memory:')
  for (const migration of MIGRATIONS) migration.up(db)
  const repo = createMaterialRepository(db)

  const material = repo.insertMaterial({
    id: 'm1',
    projectId: 'p1',
    kind: 'markdown',
    title: '事件循环笔记',
    contentHash: 'hash-1',
    createdAt: 1,
  })
  repo.insertChunks(material.id, [
    { ordinal: 0, content: '事件循环负责调度任务', tokens: 10 },
    { ordinal: 1, content: '微任务与宏任务的执行顺序', tokens: 12 },
  ])
  return { db, repo }
}

test('RRF 融合与多样性限制', () => {
  const fused = rankFusion([
    { kind: 'code', items: [{ kind: 'code', path: 'a.py', startLine: 1 }] },
    {
      kind: 'material',
      items: [
        { kind: 'material', materialId: 'm1', ordinal: 0 },
        { kind: 'material', materialId: 'm1', ordinal: 1 },
      ],
    },
  ])
  assert.equal(fused.length, 3)
  assert.equal(fused[0].kind, 'code')
  assert.ok(fused[0].fusedScore >= fused[1].fusedScore)

  const diversified = diversify(
    [
      { kind: 'code', path: 'a.py', startLine: 1 },
      { kind: 'code', path: 'a.py', startLine: 2 },
      { kind: 'code', path: 'a.py', startLine: 3 },
      { kind: 'code', path: 'a.py', startLine: 4 },
    ],
    3,
  )
  assert.equal(diversified.length, 3)
})

test('混合检索：无嵌入时降级为全文，代码与资料同时返回', async (t) => {
  const seeded = seedMaterials(t)
  if (!seeded) return

  const index = {
    search: () => [
      { path: 'src/app.py', startLine: 3, endLine: 8, snippet: '事件循环', symbol: 'main' },
    ],
  }
  const embed = { isConfigured: () => false }
  const search = createHybridSearch({ index, embed, materials: () => seeded.repo })

  const results = await search.search({ projectId: 'p1', query: '事件循环', limit: 10 })
  assert.equal(search.embeddingMode(), 'keyword')
  assert.ok(results.some((item) => item.kind === 'code'))
  assert.ok(results.some((item) => item.kind === 'material'))
  assert.ok(results.every((item) => Array.isArray(item.matchedBy)))
})

test('混合检索：配置嵌入后按向量召回', async (t) => {
  const seeded = seedMaterials(t)
  if (!seeded) return

  const chunks = seeded.repo.listChunks('m1')
  seeded.repo.setEmbedding(chunks[0].id, [1, 0])
  seeded.repo.setEmbedding(chunks[1].id, [0, 1])

  const embed = {
    isConfigured: () => true,
    embed: async () => [[1, 0]],
    provider: () => 'openai',
    model: () => 'test-model',
  }
  const search = createHybridSearch({ embed, materials: () => seeded.repo })
  const results = await search.search({ query: '完全是别的词', kinds: ['material'], limit: 5 })

  assert.equal(search.embeddingMode(), 'hybrid')
  assert.equal(results.length, 1)
  assert.equal(results[0].ordinal, 0)
  assert.ok(results[0].fusedScore > 0)
})
