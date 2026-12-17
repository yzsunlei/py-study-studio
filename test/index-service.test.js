import test from 'node:test'
import assert from 'node:assert/strict'
import { createIndexService } from '../electron/index/indexService.js'
import { ErrorCodes } from '../electron/errors.js'

const ROOT = 'C:/fake/service-project'

function createFakeProject(options = {}) {
  const statuses = new Map(Object.entries(options.statuses ?? { p1: 'pending' }))
  const calls = []

  return {
    statuses,
    calls,
    roots: { p1: ROOT },
    getProjectRoot(projectId) {
      return this.roots[projectId] ?? null
    },
    currentProject() {
      return { id: 'p1', rootPath: ROOT, indexStatus: statuses.get('p1') ?? 'idle' }
    },
    status() {
      return {
        currentProjectId: 'p1',
        current: { id: 'p1', indexStatus: statuses.get('p1') ?? 'idle' },
        projects: [...statuses.entries()].map(([id, indexStatus]) => ({ id, indexStatus })),
      }
    },
    setIndexStatus(projectId, status) {
      statuses.set(projectId, status)
      calls.push([projectId, status])
    },
  }
}

function createFakeRepository(options = {}) {
  const calls = { search: [], deletedProjects: [] }
  return {
    calls,
    fts: options.fts ?? true,
    counts: () => options.counts ?? { files: 2, symbols: 3, edges: 1, lastIndexedAt: 123 },
    searchDocuments: (input) => {
      calls.search.push(input.match)
      if (options.searchDocuments) return options.searchDocuments(input)
      return []
    },
    searchSymbols: (input) => (options.searchSymbols ? options.searchSymbols(input) : []),
    symbolsForFile: () => options.symbolsForFile ?? [],
    deleteProjectIndex(projectId) {
      calls.deletedProjects.push(projectId)
    },
  }
}

function createFakeFs(content = 'const value = useEffect(() => {})\n') {
  return {
    readFileSync: () => content,
  }
}

function build(overrides = {}) {
  const events = []
  const project = overrides.project ?? createFakeProject()
  const repository = overrides.repository ?? createFakeRepository()
  const service = createIndexService({
    getDatabase: () => ({ prepare: () => ({ get: () => null }) }),
    project,
    emit: (channel, payload) => events.push({ channel, payload }),
    fs: overrides.fs ?? createFakeFs(),
    indexer: overrides.indexer,
    createRepository: () => repository,
  })
  return { service, project, repository, events }
}

test('索引任务串行执行，重复触发只排队一次', async () => {
  let active = 0
  let maxActive = 0
  const runs = []
  const indexer = {
    indexProject: async ({ projectId }) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      runs.push(projectId)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return { status: 'ready', files: 1, symbols: 1, edges: 0, error: null }
    },
  }
  const { service, project } = build({ indexer })

  const first = service.schedule({ projectId: 'p1', reason: 'import' })
  const second = service.schedule({ projectId: 'p1', reason: 'open' })

  assert.equal(first.queued, true)
  assert.equal(second.queued, true)
  assert.ok(second.jobId, '运行中再次触发应排入队列而不是并发执行')

  await service.whenIdle()

  assert.equal(maxActive, 1, '索引不允许并发')
  assert.equal(runs.length, 2)
  assert.equal(project.statuses.get('p1'), 'ready')
  assert.deepEqual(project.calls[0], ['p1', 'indexing'])
  assert.deepEqual(project.calls.at(-1), ['p1', 'ready'])
})

test('索引失败时状态落为 failed 并记录错误', async () => {
  const indexer = {
    indexProject: async () => ({
      status: 'failed',
      files: 0,
      symbols: 0,
      edges: 0,
      error: { code: ErrorCodes.INDEX_TOO_LARGE, message: '项目过大，请配置忽略规则' },
    }),
  }
  const { service, project, events } = build({ indexer })

  service.schedule({ projectId: 'p1' })
  await service.whenIdle()

  assert.equal(project.statuses.get('p1'), 'failed')
  const status = service.status({ projectId: 'p1' })
  assert.equal(status.status, 'failed')
  assert.equal(status.error.code, ErrorCodes.INDEX_TOO_LARGE)
  assert.ok(events.some((event) => event.payload?.phase === 'failed'))
})

test('索引器抛异常时服务兜底为 failed，不产生未捕获拒绝', async () => {
  const indexer = {
    indexProject: async () => {
      throw new Error('boom')
    },
  }
  const { service, project } = build({ indexer })

  service.schedule({ projectId: 'p1' })
  await service.whenIdle()

  assert.equal(project.statuses.get('p1'), 'failed')
  assert.equal(service.status({ projectId: 'p1' }).error.code, ErrorCodes.INDEX_FAILED)
})

test('项目根不可访问时拒绝建立索引', () => {
  const project = createFakeProject()
  project.roots = {}
  const { service } = build({ project })

  assert.throws(() => service.schedule({ projectId: 'p1' }), {
    code: ErrorCodes.PROJECT_NOT_FOUND,
  })
  assert.equal(project.statuses.get('p1'), 'pending')
})

test('检索：AND 无结果时降级 OR 并标记 fuzzy', () => {
  const repository = createFakeRepository({
    searchDocuments: (input) =>
      input.match.includes(' OR ')
        ? [{ file_id: 1, path: 'src/App.tsx', lang: 'tsx', score: -0.25 }]
        : [],
    symbolsForFile: [{ name: 'App', kind: 'function', start_line: 1, end_line: 3 }],
  })
  const { service } = build({ repository, project: createFakeProject({ statuses: { p1: 'ready' } }) })

  const hits = service.search({ projectId: 'p1', query: 'useEffect' })

  assert.equal(repository.calls.search.length, 2)
  assert.match(repository.calls.search[0], /AND/)
  assert.match(repository.calls.search[1], /OR/)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].fuzzy, true)
  assert.equal(hits[0].path, 'src/App.tsx')
  assert.equal(hits[0].symbol, 'App')
  assert.equal(hits[0].line, 1)
  assert.ok(hits[0].snippet.includes('useEffect'))
  assert.ok(hits[0].score > 0)
})

test('检索：索引未就绪时抛出明确错误', () => {
  const { service } = build({ project: createFakeProject({ statuses: { p1: 'indexing' } }) })

  assert.throws(() => service.search({ projectId: 'p1', query: 'useEffect' }), {
    code: ErrorCodes.INDEX_NOT_READY,
  })
})

test('检索：symbol: 过滤只查符号表', () => {
  const repository = createFakeRepository({
    searchSymbols: () => [
      {
        file_id: 1,
        path: 'src/user.py',
        lang: 'py',
        name: 'get_user_by_id',
        kind: 'function',
        start_line: 1,
        end_line: 2,
      },
    ],
    searchDocuments: () => {
      throw new Error('symbol 过滤不应检索正文')
    },
  })
  const { service } = build({ repository, project: createFakeProject({ statuses: { p1: 'ready' } }) })

  const hits = service.search({ projectId: 'p1', query: 'symbol:get_user_by_id' })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].symbol, 'get_user_by_id')
  assert.equal(hits[0].startLine, 1)
  assert.equal(hits[0].kind, 'function')
})

test('检索：空查询或空结果返回空数组，不伪造命中', () => {
  const { service } = build({ project: createFakeProject({ statuses: { p1: 'ready' } }) })

  assert.deepEqual(service.search({ projectId: 'p1', query: '   ' }), [])
  assert.deepEqual(service.search({ projectId: 'p1', query: 'req.body' }), [])
})

test('状态汇总：统计、引擎、FTS 与降级标记', () => {
  const { service } = build({
    repository: createFakeRepository({ fts: false }),
    project: createFakeProject({ statuses: { p1: 'ready' } }),
  })

  const status = service.status({ projectId: 'p1' })
  assert.equal(status.status, 'ready')
  assert.equal(status.files, 2)
  assert.equal(status.symbols, 3)
  assert.equal(status.edges, 1)
  assert.equal(status.lastIndexedAt, 123)
  assert.equal(status.engine, 'regex')
  assert.equal(status.fts, false)
  assert.equal(status.degraded, true)
})

test('项目移除时取消排队并清空索引数据', () => {
  const { service, repository } = build()
  service.forgetProject('p1')
  assert.deepEqual(repository.calls.deletedProjects, ['p1'])
})

test('重建索引强制重读文件', async () => {
  const seen = []
  const indexer = {
    indexProject: (input) => {
      seen.push(input.force)
      return { status: 'ready', files: 1, symbols: 0, edges: 0, error: null }
    },
  }
  const { service } = build({ indexer })

  const result = service.reindex({ projectId: 'p1' })
  assert.ok(result.jobId)
  await service.whenIdle()
  assert.deepEqual(seen, [true])
})
