import test from 'node:test'
import assert from 'node:assert/strict'
import { MIGRATIONS } from '../electron/db/database.js'
import { createArtifactRepository } from '../electron/artifact/repository.js'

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

function sample(overrides = {}) {
  return {
    id: overrides.id ?? 'a1',
    runId: 'r1',
    sessionId: 's1',
    projectId: 'p1',
    type: 'lab',
    title: '用 useEffect 同步标题',
    summary: '理解依赖数组',
    body: { steps: ['创建组件', '加入 effect'] },
    verify: { command: 'npm test', cwdRel: '.', timeoutMs: 60000, expectContains: null },
    sources: [{ path: 'src/App.tsx', startLine: 1, endLine: 3 }],
    status: 'unverified',
    verifyCount: 0,
    createdAt: 100,
    ...overrides,
  }
}

test('产物仓储：JSON 落库、列表过滤与验证回写真实可用', (t) => {
  const db = createDatabase(t)
  if (!db) return

  const repo = createArtifactRepository(db)
  repo.insert(sample())
  repo.insert(
    sample({
      id: 'a2',
      projectId: 'p1',
      type: 'review',
      title: '评审：用户查询',
      body: { issues: [{ path: 'src/users.py', reason: '缺少校验', suggestion: '加校验' }] },
      verify: null,
      createdAt: 200,
    }),
  )
  repo.insert(sample({ id: 'a3', projectId: 'p2', type: 'lab', createdAt: 300 }))

  const all = repo.list({ projectId: 'p1' })
  assert.equal(all.length, 2)
  assert.equal(all[0].id, 'a2', '按创建时间倒序')

  const detail = repo.get('a1')
  assert.deepEqual(detail.body.steps, ['创建组件', '加入 effect'])
  assert.deepEqual(detail.sources, [{ path: 'src/App.tsx', startLine: 1, endLine: 3 }])
  assert.equal(detail.verify.command, 'npm test')
  assert.equal(detail.verifyCount, 0)

  const reviews = repo.list({ projectId: 'p1', type: 'review' })
  assert.equal(reviews.length, 1)
  assert.equal(reviews[0].verify, null)

  const updated = repo.updateVerification({
    id: 'a1',
    status: 'failed',
    verifyCount: 1,
    processId: 'proc-1',
    exitCode: 1,
    output: 'FAILED test',
    error: '退出码 1',
    verifiedAt: 999,
  })
  assert.equal(updated.status, 'failed')
  assert.equal(updated.verifyCount, 1)
  assert.equal(updated.lastProcessId, 'proc-1')
  assert.equal(updated.lastExitCode, 1)
  assert.equal(updated.lastOutput, 'FAILED test')
  assert.equal(updated.lastError, '退出码 1')
  assert.equal(updated.verifiedAt, 999)

  assert.equal(repo.list({ projectId: 'p1', status: 'failed' }).length, 1)

  repo.deleteByProject('p1')
  assert.equal(repo.list({ projectId: 'p1' }).length, 0)
  assert.equal(repo.list({ projectId: 'p2' }).length, 1)

  db.close?.()
})
