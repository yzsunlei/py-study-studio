import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createIndexer } from '../electron/index/indexer.js'
import { ErrorCodes } from '../electron/errors.js'

const ROOT = path.resolve('C:/fake/index-project')

/**
 * 可变内存文件系统：支持改内容、改 mtime、删除文件
 */
function createWorkspace(initial = {}) {
  const files = new Map()
  let clock = 1_700_000_000_000

  function write(relPath, content, mtimeMs) {
    clock += 1000
    files.set(relPath, { content, mtimeMs: mtimeMs ?? clock })
  }

  for (const [relPath, content] of Object.entries(initial)) write(relPath, content)

  function relOf(absPath) {
    const rel = path.relative(ROOT, absPath).split(path.sep).join('/')
    return rel === '.' ? '' : rel
  }

  function direntsFor(relDir) {
    const names = new Map()
    const prefix = relDir === '' ? '' : `${relDir}/`
    for (const relPath of files.keys()) {
      if (!relPath.startsWith(prefix)) continue
      const segments = relPath.slice(prefix.length).split('/')
      names.set(segments[0], segments.length > 1 ? 'dir' : 'file')
    }
    return [...names.entries()].map(([name, type]) => ({
      name,
      isDirectory: () => type === 'dir',
      isFile: () => type === 'file',
      isSymbolicLink: () => false,
    }))
  }

  const fs = {
    reads: 0,
    readdirSync(absPath) {
      return direntsFor(relOf(absPath))
    },
    statSync(absPath) {
      const file = files.get(relOf(absPath))
      if (!file) throw new Error('ENOENT')
      return { size: Buffer.byteLength(file.content), mtimeMs: file.mtimeMs }
    },
    readFileSync(absPath) {
      const file = files.get(relOf(absPath))
      if (!file) throw new Error('ENOENT')
      fs.reads += 1
      return Buffer.from(file.content)
    },
    openSync(absPath) {
      return relOf(absPath)
    },
    readSync(fd, buffer, offset, length) {
      const file = files.get(fd)
      const slice = Buffer.from(file.content).subarray(0, length)
      slice.copy(buffer, offset)
      return slice.length
    },
    closeSync() {},
  }

  return {
    fs,
    write,
    remove(relPath) {
      files.delete(relPath)
    },
    touch(relPath) {
      const file = files.get(relPath)
      if (!file) throw new Error('ENOENT')
      clock += 1000
      file.mtimeMs = clock
    },
    resetReads() {
      fs.reads = 0
    },
    list: () => [...files.keys()].sort(),
  }
}

function createFakeRepository() {
  const files = new Map()
  const symbols = new Map()
  const edges = new Map()
  const docs = new Map()
  const calls = { symbols: 0, documents: 0, deletedDocuments: 0 }
  let nextId = 1

  return {
    calls,
    fts: true,
    state: { files, symbols, edges, docs },
    listFiles: () => [...files.values()],
    getFile: (_projectId, filePath) => files.get(filePath) ?? null,
    insertFile(record) {
      const id = nextId
      nextId += 1
      files.set(record.path, { id, ...record })
      return id
    },
    updateFile(id, record) {
      for (const row of files.values()) {
        if (row.id === id) Object.assign(row, record)
      }
    },
    touchFile(id, patch) {
      for (const row of files.values()) {
        if (row.id === id) Object.assign(row, patch)
      }
    },
    deleteFile(id) {
      for (const [filePath, row] of files) {
        if (row.id === id) files.delete(filePath)
      }
    },
    replaceSymbols(fileId, list) {
      symbols.set(fileId, list)
      calls.symbols += 1
    },
    symbolsForFile: (fileId) => symbols.get(fileId) ?? [],
    replaceEdges(_projectId, fromPath, list) {
      edges.set(fromPath, list)
    },
    deleteEdgesTo(_projectId, toPath) {
      for (const [fromPath, list] of edges) {
        edges.set(
          fromPath,
          list.filter((edge) => edge.toPath !== toPath),
        )
      }
    },
    upsertDocument(document) {
      docs.set(document.fileId, document)
      calls.documents += 1
    },
    deleteDocument(fileId) {
      docs.delete(fileId)
      calls.deletedDocuments += 1
    },
    counts() {
      return {
        files: files.size,
        symbols: [...symbols.values()].reduce((sum, list) => sum + list.length, 0),
        edges: [...edges.values()].reduce((sum, list) => sum + list.length, 0),
        lastIndexedAt: null,
      }
    },
  }
}

function build(workspace, overrides = {}) {
  const repository = overrides.repository ?? createFakeRepository()
  const events = []
  const indexer = createIndexer({
    getDatabase: () => ({ exec() {}, transaction: (fn) => () => fn() }),
    emitProgress: (payload) => events.push(payload),
    fs: workspace.fs,
    createRepository: () => repository,
    ...overrides,
  })
  return { indexer, repository, events }
}

test('首次索引写入文件、符号、依赖边与检索文档', () => {
  const workspace = createWorkspace({
    'src/a.ts': 'export function alpha() {\n  return 1\n}\n',
    'src/dep.ts': "import { alpha } from './a'\nconsole.log(alpha())\n",
    'src/b.py': 'def beta(user_id):\n    return user_id\n',
  })
  const { indexer, repository, events } = build(workspace)

  const result = indexer.indexProject({ projectId: 'p1', rootPath: ROOT })

  assert.equal(result.status, 'ready')
  assert.equal(result.files, 3)
  assert.ok(result.symbols >= 2)
  assert.ok(events.some((event) => event.phase === 'walk'))
  assert.ok(events.some((event) => event.phase === 'parse'))
  assert.ok(events.some((event) => event.phase === 'ready'))
  assert.ok(events.every((event) => event.projectId === 'p1'))

  const depFile = repository.state.files.get('src/dep.ts')
  const depEdges = repository.state.edges.get('src/dep.ts')
  assert.ok(depEdges.some((edge) => edge.spec === './a' && edge.toPath === 'src/a.ts'))
  assert.ok(repository.state.docs.get(depFile.id).tokens.includes('alpha'))
})

test('mtime 未变时跳过读取，不重建任何文件', () => {
  const workspace = createWorkspace({ 'src/a.ts': 'export function alpha() {}\n' })
  const { indexer, repository } = build(workspace)

  indexer.indexProject({ projectId: 'p1', rootPath: ROOT })
  const symbolCalls = repository.calls.symbols
  workspace.resetReads()

  const second = indexer.indexProject({ projectId: 'p1', rootPath: ROOT })
  assert.equal(second.status, 'ready')
  assert.equal(second.changed, 0)
  assert.equal(second.skipped, 1)
  assert.equal(workspace.fs.reads, 0, 'mtime 未变时不应读文件')
  assert.equal(repository.calls.symbols, symbolCalls)
})

test('touch 改变 mtime 但内容不变时只更新 mtime', () => {
  const workspace = createWorkspace({ 'src/a.ts': 'export function alpha() {}\n' })
  const { indexer, repository } = build(workspace)

  indexer.indexProject({ projectId: 'p1', rootPath: ROOT })
  const before = repository.state.files.get('src/a.ts')
  const symbolCalls = repository.calls.symbols
  const oldMtime = before.mtime

  workspace.touch('src/a.ts')
  const second = indexer.indexProject({ projectId: 'p1', rootPath: ROOT })

  assert.equal(second.changed, 0)
  assert.equal(second.skipped, 1)
  assert.equal(repository.calls.symbols, symbolCalls, '内容未变不重建符号')
  assert.notEqual(repository.state.files.get('src/a.ts').mtime, oldMtime)
})

test('单文件修改只重建该文件', () => {
  const workspace = createWorkspace({
    'src/a.ts': 'export function alpha() {}\n',
    'src/b.ts': 'export function beta() {}\n',
  })
  const { indexer, repository } = build(workspace)

  indexer.indexProject({ projectId: 'p1', rootPath: ROOT })
  const symbolCalls = repository.calls.symbols
  const documents = repository.calls.documents

  workspace.write('src/a.ts', 'export function alpha() {}\nexport function gamma() {}\n')
  const second = indexer.indexProject({ projectId: 'p1', rootPath: ROOT })

  assert.equal(second.changed, 1)
  assert.equal(second.skipped, 1)
  assert.equal(repository.calls.symbols, symbolCalls + 1)
  assert.equal(repository.calls.documents, documents + 1)

  const aFile = repository.state.files.get('src/a.ts')
  const names = repository.state.symbols.get(aFile.id).map((symbol) => symbol.name)
  assert.ok(names.includes('gamma'))
})

test('删除文件后清理符号、文档与指向它的边', () => {
  const workspace = createWorkspace({
    'src/a.ts': 'export function alpha() {}\n',
    'src/dep.ts': "import { alpha } from './a'\n",
  })
  const { indexer, repository } = build(workspace)

  indexer.indexProject({ projectId: 'p1', rootPath: ROOT })
  const aFile = repository.state.files.get('src/a.ts')

  workspace.remove('src/a.ts')
  const second = indexer.indexProject({ projectId: 'p1', rootPath: ROOT })

  assert.equal(second.deleted, 1)
  assert.equal(repository.state.files.has('src/a.ts'), false)
  assert.equal((repository.state.symbols.get(aFile.id) ?? []).length, 0)
  assert.equal(repository.state.docs.has(aFile.id), false)

  const depEdges = repository.state.edges.get('src/dep.ts')
  assert.equal(
    depEdges.some((edge) => edge.toPath === 'src/a.ts'),
    false,
    '指向已删除文件的边应被清理',
  )
})

test('文件数超限时索引失败并给出可操作错误', () => {
  const workspace = createWorkspace({
    'src/a.ts': 'export function alpha() {}\n',
    'src/b.ts': 'export function beta() {}\n',
  })
  const { indexer } = build(workspace, { maxFiles: 1 })

  const result = indexer.indexProject({ projectId: 'p1', rootPath: ROOT })

  assert.equal(result.status, 'failed')
  assert.equal(result.error.code, ErrorCodes.INDEX_TOO_LARGE)
  assert.match(result.error.message, /忽略规则/)
})

test('索引异常时返回 failed 并带错误码', () => {
  const workspace = createWorkspace({ 'src/a.ts': 'export function alpha() {}\n' })
  const { indexer } = build(workspace, {
    createRepository: () => {
      throw new Error('db exploded')
    },
  })

  const result = indexer.indexProject({ projectId: 'p1', rootPath: ROOT })
  assert.equal(result.status, 'failed')
  assert.equal(result.error.code, ErrorCodes.INDEX_FAILED)
  assert.match(result.error.message, /db exploded/)
})
