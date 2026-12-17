import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MIGRATIONS } from '../electron/db/database.js'
import { AppError } from '../electron/errors.js'
import { createKnowledgeService } from '../electron/knowledge/knowledgeService.js'
import { computeContentHash, normalizeSources } from '../electron/knowledge/pageService.js'
import { computeDiff } from '../electron/knowledge/proposalService.js'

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

function tempProject(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'py-study-kb-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'App.tsx'), 'line1\nline2\nline3\n', 'utf8')
  return root
}

function createFixture(t) {
  const db = createDatabase(t)
  if (!db) return null
  const root = tempProject(t)
  const notes = new Map()
  const artifacts = new Map()

  const service = createKnowledgeService({
    getDatabase: () => db,
    project: { getProjectRoot: () => root },
    notes: {
      get: ({ noteId }) => {
        if (!notes.has(noteId)) throw new AppError('NOTE_NOT_FOUND', '笔记不存在')
        return notes.get(noteId)
      },
    },
    artifacts: {
      get: ({ artifactId }) => {
        if (!artifacts.has(artifactId)) throw new AppError('ARTIFACT_NOT_FOUND', '产物不存在')
        return artifacts.get(artifactId)
      },
    },
    now: () => 1_700_000_000_000,
  })

  return { db, root, service, notes, artifacts }
}

test('知识页：v8 表与索引已建立', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name)
  for (const table of ['notes', 'note_folders', 'knowledge_pages', 'knowledge_sources', 'knowledge_proposals']) {
    assert.ok(tables.includes(table), `缺少表 ${table}`)
  }
})

test('知识页：人工编辑更新 hash，来源结构校验拒绝越界路径', (t) => {
  const fixture = createFixture(t)
  if (!fixture) return
  const { service } = fixture

  const page = service.createPage({
    title: 'React 渲染',
    content: '初稿',
    sources: [{ kind: 'file', path: 'src/App.tsx', startLine: 1, endLine: 2 }],
  })
  assert.equal(page.hash, computeContentHash('初稿'))
  assert.equal(page.sources.length, 1)
  assert.equal(page.sources[0].path, 'src/App.tsx')

  const updated = service.updatePage({ pageId: page.id, content: '二稿' })
  assert.notEqual(updated.hash, page.hash)
  assert.equal(updated.hash, computeContentHash('二稿'))
  assert.equal(updated.sources.length, 1)

  assert.throws(
    () => service.updatePage({ pageId: page.id, sources: [{ kind: 'file', path: 'src/missing.tsx' }] }),
    /来源失效/,
  )
  assert.throws(() => normalizeSources([{ kind: 'file', path: '/etc/passwd' }]), /相对路径/)
  assert.throws(() => normalizeSources([{ kind: 'file', path: 'src/../secret.ts' }]), /相对路径/)
  assert.throws(() => normalizeSources([{ kind: 'note' }]), /缺少 noteId/)
  assert.throws(() => normalizeSources([{ kind: 'chat', noteId: 'n1' }]), /kind/)
})

test('知识页提案：提交、应用成功并更新页面 hash', (t) => {
  const fixture = createFixture(t)
  if (!fixture) return
  const { service, notes } = fixture
  notes.set('n1', { id: 'n1', title: '笔记' })

  const page = service.createPage({ title: 'Hooks 规则', content: '旧内容' })
  const proposal = service.propose(
    {
      title: 'Hooks 规则',
      content: '新内容\n补充依赖数组说明',
      sources: [{ kind: 'note', noteId: 'n1' }],
    },
    { projectId: 'p1' },
  )
  assert.equal(proposal.status, 'pending')
  assert.equal(proposal.baseHash, page.hash)
  assert.match(proposal.diff, /^- 旧内容/)
  assert.match(proposal.diff, /^\+ 新内容/m)
  assert.equal(service.getPage({ pageId: page.id }).content, '旧内容')

  const applied = service.apply({ proposalId: proposal.id, projectId: 'p1' })
  assert.equal(applied.status, 'applied')
  assert.equal(applied.page.content, '新内容\n补充依赖数组说明')
  assert.equal(applied.page.hash, computeContentHash('新内容\n补充依赖数组说明'))
  assert.equal(service.getProposal({ proposalId: proposal.id }).status, 'applied')

  assert.throws(() => service.apply({ proposalId: proposal.id }), /不能再应用/)
})

test('知识页提案：页面被人工改过时进入 conflict 且不动页面', (t) => {
  const fixture = createFixture(t)
  if (!fixture) return
  const { service, notes } = fixture
  notes.set('n1', { id: 'n1' })

  const page = service.createPage({ title: '事件循环', content: '原始' })
  const proposal = service.propose(
    { pageId: page.id, content: 'Agent 改写', sources: [{ kind: 'note', noteId: 'n1' }] },
    {},
  )

  service.updatePage({ pageId: page.id, content: '用户手动改写' })
  const result = service.apply({ proposalId: proposal.id })
  assert.equal(result.status, 'conflict')
  assert.equal(result.page.content, '用户手动改写')
  assert.equal(service.getPage({ pageId: page.id }).content, '用户手动改写')
  assert.equal(service.getProposal({ proposalId: proposal.id }).status, 'conflict')
})

test('知识页提案：来源失效时 rejected 并保留原因，页面零变化', (t) => {
  const fixture = createFixture(t)
  if (!fixture) return
  const { service, notes } = fixture
  notes.set('n1', { id: 'n1' })

  const page = service.createPage({ title: '闭包', content: '不变' })
  const proposal = service.propose(
    { pageId: page.id, content: '变动', sources: [{ kind: 'note', noteId: 'n1' }] },
    {},
  )

  notes.delete('n1')
  const result = service.apply({ proposalId: proposal.id })
  assert.equal(result.status, 'rejected')
  assert.match(result.proposal.reason, /来源失效/)
  assert.equal(result.invalidSources.length, 1)
  assert.equal(service.getPage({ pageId: page.id }).content, '不变')
})

test('知识页提案：用户拒绝不改页面，找不到目标页要报错', (t) => {
  const fixture = createFixture(t)
  if (!fixture) return
  const { service, notes } = fixture
  notes.set('n1', { id: 'n1' })

  const page = service.createPage({ title: '模块化', content: '原样' })
  const proposal = service.propose(
    { pageId: page.id, content: '提议', sources: [{ kind: 'note', noteId: 'n1' }] },
    {},
  )
  const rejected = service.reject({ proposalId: proposal.id, reason: '暂时不需要' })
  assert.equal(rejected.status, 'rejected')
  assert.equal(rejected.reason, '暂时不需要')
  assert.equal(service.getPage({ pageId: page.id }).content, '原样')

  assert.throws(
    () => service.propose({ title: '不存在的页面', content: 'x', sources: [{ kind: 'note', noteId: 'n1' }] }, {}),
    /知识页不存在/,
  )
  assert.throws(
    () => service.propose({ pageId: page.id, content: 'x', sources: [] }, {}),
    /至少包含一条来源/,
  )
})

test('提案 diff：只展示变化区间', () => {
  const diff = computeDiff('a\nb\nc', 'a\nB\nc')
  assert.equal(diff, '- b\n+ B')
  assert.equal(computeDiff('same', 'same'), '')
})
