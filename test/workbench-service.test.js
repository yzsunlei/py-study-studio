import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWorkbenchService } from '../electron/workbench/workbenchService.js'
import { createPathGuard } from '../electron/guard/pathGuard.js'

function createFakeStore() {
  const sessions = new Map()
  const messages = new Map()
  const runs = new Map()

  return {
    sessions,
    messages,
    runs,
    createSession(session) {
      const record = { updatedAt: session.createdAt, ...session }
      sessions.set(record.id, record)
      return record
    },
    getSession(id) {
      return sessions.get(id) ?? null
    },
    listSessions(projectId = null) {
      return [...sessions.values()]
        .filter((item) => (projectId ? item.projectId === projectId : true))
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    },
    touchSession(id, at) {
      const record = sessions.get(id)
      if (record) record.updatedAt = at
    },
    renameSession(id, title, at) {
      const record = sessions.get(id)
      if (record) {
        record.title = title
        record.updatedAt = at
      }
    },
    addMessage(message) {
      const record = { thinking: '', status: null, meta: {}, ...message }
      messages.set(record.id, record)
      return record
    },
    getMessage(id) {
      return messages.get(id) ?? null
    },
    listMessages(sessionId) {
      return [...messages.values()]
        .filter((item) => item.sessionId === sessionId)
        .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
    },
    finishMessage(patch) {
      const record = messages.get(patch.id)
      if (record) Object.assign(record, patch)
      return record ?? null
    },
    createRun(run) {
      const record = { status: 'running', steps: 0, truncated: false, ...run }
      runs.set(record.id, record)
      return record
    },
    finishRun(patch) {
      const record = runs.get(patch.id)
      if (record) Object.assign(record, patch)
      return record ?? null
    },
    getRun(id) {
      return runs.get(id) ?? null
    },
    listRuns(sessionId) {
      return [...runs.values()].filter((item) => item.sessionId === sessionId)
    },
  }
}

function createFakeRegistry() {
  return {
    toLangChainTools: () => [],
    execute: async () => ({ ok: true }),
  }
}

function build(options = {}) {
  const store = options.store ?? createFakeStore()
  const emitted = []
  const modelConfig = options.modelConfig ?? {
    providerId: 'provider-1',
    model: 'demo-model',
    apiFormat: 'openai',
    baseUrl: '',
    apiKey: 'k',
  }
  const usageCalls = []

  const service = createWorkbenchService({
    getDatabase: () => (options.noDatabase ? null : {}),
    guard:
      options.guard ??
      createPathGuard({ getProjectRoot: () => options.root ?? null }),
    model: {
      resolveForScenario: () => {
        if (options.modelError) throw options.modelError
        return modelConfig
      },
      recordUsage: (entry) => usageCalls.push(entry),
    },
    exec: {
      requestApproval: async () => ({ approvalId: 'a-1', decision: 'approve' }),
      stop: () => {},
      list: () => [],
    },
    project: options.project ?? {
      status: () => ({ projects: [] }),
      currentProject: () => null,
      getProjectRoot: () => options.root ?? null,
    },
    search: options.search ?? null,
    isOnline: options.isOnline ?? (() => true),
    modelFactory: () => options.chatModel ?? {
      bindTools() {
        return this
      },
      async *stream() {
        yield { content: '引用见 src/main.py:1-2' }
      },
    },
    runLoop: options.runLoop,
    createRegistry: options.createRegistry ?? createFakeRegistry,
    createRepository: () => store,
    emit: (channel, payload) => {
      emitted.push({ channel, payload })
      options.onEmit?.(payload)
    },
    now: () => Date.now(),
  })

  return { service, store, emitted, usageCalls }
}

function waitForDone(options = {}) {
  let resolveDone
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  return {
    done,
    onEmit: (payload) => {
      if (payload.type === 'done') resolveDone(payload)
      options.onEmit?.(payload)
    },
  }
}

test('会话创建、列表与详情可用', () => {
  const { service, store } = build()
  const session = service.createSession({ projectId: 'p1', scenario: 'chat', title: '第一个会话' })

  assert.equal(session.title, '第一个会话')
  assert.equal(service.listSessions({ projectId: 'p1' }).length, 1)

  store.addMessage({
    id: 'm1',
    sessionId: session.id,
    role: 'user',
    content: '问题',
    createdAt: 1,
  })
  const detail = service.getSession({ sessionId: session.id })
  assert.equal(detail.messages.length, 1)
  assert.equal(detail.messages[0].content, '问题')
})

test('发起运行会落库用户消息、助手回答与运行状态', async () => {
  const waiter = waitForDone()
  const { service, store, usageCalls } = build({ onEmit: waiter.onEmit })

  const started = service.startRun({ input: '看看入口', scenario: 'chat' })
  assert.ok(started.runId)
  assert.ok(started.sessionId)

  const done = await waiter.done
  assert.equal(done.reason, 'ok')

  const messages = store.listMessages(started.sessionId)
  assert.equal(messages.length, 2)
  assert.equal(messages[0].role, 'user')
  assert.equal(messages[0].content, '看看入口')

  const answer = messages[1]
  assert.equal(answer.role, 'assistant')
  assert.match(answer.content, /src\/main\.py:1-2/)
  assert.equal(answer.status, 'done')
  assert.equal(answer.meta.citations.length, 1)
  assert.equal(answer.meta.citations[0].exists, false)

  const run = store.getRun(started.runId)
  assert.equal(run.status, 'done')
  assert.equal(run.truncated, false)

  const session = store.getSession(started.sessionId)
  assert.equal(session.title, '看看入口')
  assert.equal(usageCalls.length, 0)
})

test('离线且非本地端点时不产生运行与消息记录', () => {
  const { service, store } = build({ isOnline: () => false })
  assert.throws(
    () => service.startRun({ input: '你好', modelConfig: {} }),
    (error) => error.code === 'MODEL_OFFLINE',
  )
  assert.equal(store.runs.size, 0)
  assert.equal(store.messages.size, 0)
})

test('未配置模型时给出可操作错误', () => {
  const { service } = build({ modelError: Object.assign(new Error('尚未配置'), { code: 'MODEL_NOT_CONFIGURED' }) })
  assert.throws(() => service.startRun({ input: '你好' }), { code: 'MODEL_NOT_CONFIGURED' })
})

test('取消运行后状态为 cancelled 且保留已产出内容', async () => {
  const chatModel = {
    bindTools() {
      return this
    },
    async *stream(_messages, { signal }) {
      yield { content: '部分回答' }
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    },
  }

  let notifyContent
  const contentReady = new Promise((resolve) => {
    notifyContent = resolve
  })

  const waiter = waitForDone({
    onEmit: (payload) => {
      if (payload.type === 'content') notifyContent()
    },
  })

  const { service, store } = build({
    chatModel,
    onEmit: waiter.onEmit,
    runLoop: undefined,
  })

  const started = service.startRun({ input: '慢慢讲' })
  await contentReady
  service.cancelRun(started.runId)
  const done = await waiter.done

  assert.equal(done.reason, 'cancelled')
  const run = store.getRun(started.runId)
  assert.equal(run.status, 'cancelled')

  const messages = store.listMessages(started.sessionId)
  assert.equal(messages[1].status, 'cancelled')
  assert.equal(messages[1].content, '部分回答')
})

test('工具清单按项目、索引与权限收敛', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-wb-'))
  const project = {
    status: () => ({
      projects: [
        {
          id: 'p1',
          name: 'demo',
          rootPath: root,
          indexStatus: 'ready',
          stack: { languages: [], frameworks: [], entries: [] },
        },
      ],
    }),
    currentProject: () => null,
    getProjectRoot: (id) => (id === 'p1' ? root : null),
  }
  const { service } = build({ project, root, search: {} })

  const preview = service.toolsPreview({ projectId: 'p1', scenario: 'chat', permissions: {} })
  assert.ok(preview.ids.includes('read_file'))
  assert.ok(preview.ids.includes('search_code'))
  assert.ok(!preview.ids.includes('run_command'))

  const withExec = service.toolsPreview({
    projectId: 'p1',
    scenario: 'chat',
    permissions: { allowExec: true },
  })
  assert.ok(withExec.ids.includes('run_command'))
})

test('只读文件接口走路径守卫并拒绝越界路径', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-wb-file-'))
  fs.writeFileSync(path.join(root, 'main.py'), 'print(1)\n', 'utf8')
  const guard = createPathGuard({ getProjectRoot: () => root })
  const { service } = build({ guard, root })

  const result = service.readFileForView({ projectId: null, path: 'main.py' })
  assert.equal(result.path, 'main.py')
  assert.equal(result.totalLines, 2)

  assert.throws(() => service.readFileForView({ path: '../outside.py' }), {
    code: 'PATH_PARENT_SEGMENT',
  })
})

test('完整链路：真实工具注册表读取项目文件并回填', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-wb-e2e-'))
  fs.writeFileSync(path.join(root, 'main.py'), 'print(1)\nprint(2)\n', 'utf8')

  const project = {
    status: () => ({
      projects: [
        {
          id: 'p1',
          name: 'demo',
          rootPath: root,
          indexStatus: 'pending',
          stack: { languages: [{ name: 'Python', percent: 100 }], frameworks: [], entries: ['main.py'] },
        },
      ],
    }),
    currentProject: () => null,
    getProjectRoot: (id) => (id === 'p1' ? root : null),
  }

  let round = 0
  const chatModel = {
    bindTools() {
      return this
    },
    async *stream() {
      round += 1
      if (round === 1) {
        yield { tool_call_chunks: [{ id: 'c1', name: 'read_file', args: '{"path":"main.py"}', index: 0 }] }
      } else {
        yield { content: '入口在 main.py:1-2。' }
      }
    },
  }

  const waiter = waitForDone()
  const { service, store, emitted } = build({
    project,
    root,
    chatModel,
    onEmit: waiter.onEmit,
    createRegistry: undefined,
  })

  const started = service.startRun({ input: '入口在哪', projectId: 'p1' })
  const done = await waiter.done
  assert.equal(done.reason, 'ok')

  const types = emitted.map((item) => item.payload.type)
  assert.ok(types.includes('tool_start'))
  assert.ok(types.includes('tool_end'))
  assert.ok(types.includes('step'))

  const messages = store.listMessages(started.sessionId)
  const answer = messages[1]
  assert.match(answer.content, /main\.py:1-2/)
  assert.equal(answer.meta.citations[0].exists, true)

  const assistant = store.listMessages(started.sessionId).at(-1)
  assert.equal(assistant.status, 'done')
})

test('数据库不可用时工具预览报错而不是静默失败', () => {
  const { service } = build({ noDatabase: true })
  assert.throws(() => service.listSessions({}), { code: 'DB_UNAVAILABLE' })
  assert.throws(() => service.startRun({ input: 'hi' }), { code: 'DB_UNAVAILABLE' })
})
