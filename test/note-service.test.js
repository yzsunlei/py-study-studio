import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MIGRATIONS } from '../electron/db/database.js'
import { createNoteService, defaultFileName, normalizeFolder } from '../electron/note/noteService.js'
import { createWorkbenchRepository } from '../electron/workbench/sessionRepository.js'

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

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'py-study-note-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function createService(db, options = {}) {
  return createNoteService({
    getDatabase: () => db,
    now: options.now ?? (() => 1_700_000_000_000),
    fs,
    dialogs: options.dialogs ?? null,
    artifacts: options.artifacts ?? null,
  })
}

test('笔记服务：新建、列表、搜索与目录重命名真实可用', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db)

  const first = service.save({
    title: 'React 依赖数组',
    content: '把标题同步到 document.title，依赖数组要写全。',
    folder: 'React/Hooks',
  })
  service.save({ title: 'Python 虚拟环境', content: '用 venv 隔离依赖。', folder: 'Python' })

  assert.equal(first.folder, 'React/Hooks')
  const all = service.list({})
  assert.equal(all.notes.length, 2)
  assert.deepEqual(
    all.folders.map((folder) => folder.path),
    ['Python', 'React', 'React/Hooks'],
  )

  const searched = service.list({ query: '标题同步' })
  assert.equal(searched.notes.length, 1)
  assert.match(searched.notes[0].snippet, /标题同步/)
  assert.ok(searched.notes[0].matched.includes('标题'))

  service.renameFolder({ from: 'React', to: '前端' })
  const renamed = service.list({})
  assert.ok(renamed.folders.some((folder) => folder.path === '前端/Hooks'))
  assert.equal(renamed.notes.find((note) => note.id === first.id).folder, '前端/Hooks')

  service.remove({ noteId: first.id })
  assert.equal(service.list({}).notes.length, 1)
})

test('笔记目录重命名不会误伤带下划线的同前缀目录', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db)

  service.save({ title: '甲', content: 'a', folder: 'a_b/sub' })
  service.save({ title: '乙', content: 'b', folder: 'axb/sub' })

  service.renameFolder({ from: 'a_b', to: '重命名' })

  const notes = service.list({}).notes
  assert.equal(notes.find((note) => note.title === '甲').folder, '重命名/sub')
  assert.equal(notes.find((note) => note.title === '乙').folder, 'axb/sub')
})

test('笔记服务：会话转笔记包含引用，无引用时显式标注', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createService(db)
  const workbench = createWorkbenchRepository(db)

  workbench.createSession({ id: 's1', title: '为什么 useEffect 重复执行', scenario: 'chat', createdAt: 1 })
  workbench.addMessage({
    id: 'm1',
    sessionId: 's1',
    role: 'user',
    content: '为什么 useEffect 重复执行？',
    createdAt: 2,
  })
  workbench.addMessage({
    id: 'm2',
    sessionId: 's1',
    role: 'assistant',
    content: '依赖数组里放了新对象，每次渲染都是新引用。',
    meta: {
      citations: [{ path: 'src/App.tsx', startLine: 12, endLine: 18, raw: '12: ...', exists: true }],
    },
    createdAt: 3,
  })

  const withCitations = service.generateFromSession({ sessionId: 's1' })
  assert.match(withCitations.note.content, /## 引用/)
  assert.match(withCitations.note.content, /`src\/App\.tsx:12-18`/)
  assert.doesNotMatch(withCitations.note.content, /无代码来源/)
  assert.equal(withCitations.note.folder, '会话笔记')
  assert.equal(withCitations.note.sourceKind, 'session')

  workbench.createSession({ id: 's2', title: '纯聊天', scenario: 'chat', createdAt: 10 })
  workbench.addMessage({ id: 'm3', sessionId: 's2', role: 'user', content: '你好', createdAt: 11 })
  const without = service.generateFromSession({ sessionId: 's2' })
  assert.match(without.note.content, /无代码来源/)
  assert.equal(without.citations.length, 0)

  assert.throws(() => service.generateFromSession({ sessionId: 'missing' }), /会话不存在/)
})

test('笔记服务：产物转笔记复用产物 Markdown', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const artifacts = {
    markdown: ({ artifactId }) => ({
      artifactId,
      title: '用 useEffect 同步标题',
      markdown: '# 用 useEffect 同步标题\n\n## 步骤\n\n1. 写 effect',
    }),
    get: ({ artifactId }) => ({ id: artifactId, sources: [] }),
  }
  const service = createService(db, { artifacts })

  const result = service.generateFromArtifact({ artifactId: 'a1' })
  assert.equal(result.note.folder, '产物笔记')
  assert.equal(result.note.sourceKind, 'artifact')
  assert.match(result.note.content, /沉淀自产物：a1/)
  assert.match(result.note.content, /## 步骤/)
  assert.match(result.note.content, /无代码来源/)

  artifacts.get = ({ artifactId }) => ({ id: artifactId, sources: [{ path: 'src/App.tsx' }] })
  const withSources = service.generateFromArtifact({ artifactId: 'a2' })
  assert.doesNotMatch(withSources.note.content, /无代码来源/)
})

test('笔记服务：单篇与批量导出不改动原笔记', async (t) => {
  const db = createDatabase(t)
  if (!db) return
  const dir = tempDir(t)
  const service = createService(db, {
    dialogs: {
      saveFile: async () => path.join(dir, 'single.md'),
      pickDirectory: async () => dir,
    },
  })

  const note = service.save({ title: '导出测试', content: '正文内容', folder: '目录A' })
  const single = await service.exportOne({ noteId: note.id })
  assert.equal(single.cancelled, false)
  assert.equal(fs.readFileSync(path.join(dir, 'single.md'), 'utf8'), '正文内容')

  const batch = await service.exportAll()
  assert.equal(batch.cancelled, false)
  assert.equal(batch.files.length, 1)
  const exported = batch.files[0].path
  assert.equal(path.basename(path.dirname(exported)), '目录A')
  assert.match(path.basename(exported), /^导出测试-\d{8}-\d{6}\.md$/)
  assert.equal(fs.readFileSync(exported, 'utf8'), '正文内容')

  assert.equal(service.get({ noteId: note.id }).content, '正文内容')
})

test('笔记服务：文件名与目录归一化拒绝越界', () => {
  assert.equal(defaultFileName('a/b:c*d', 0).includes(':'), false)
  assert.equal(defaultFileName('   ', 0).startsWith('笔记-'), true)
  assert.equal(normalizeFolder('/React//Hooks/'), 'React/Hooks')
  assert.throws(() => normalizeFolder('../etc'), /不能包含/)
  assert.throws(() => normalizeFolder('C:/Windows'), /相对路径/)
})
