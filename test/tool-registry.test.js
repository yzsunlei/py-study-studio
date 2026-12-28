import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createToolRegistry } from '../electron/runtime/toolRegistry.js'
import { createPathGuard } from '../electron/guard/pathGuard.js'
import { AppError, ErrorCodes } from '../electron/errors.js'

function makeProject(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-tools-'))
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content, 'utf8')
  }
  return root
}

function createFakeExec(overrides = {}) {
  return {
    run: async () => ({ processId: 'proc-1', status: 'running', pid: 4321 }),
    waitForExit: async () => ({ status: 'done', exitCode: 0, pid: 4321 }),
    logs: () => ({ lines: [{ text: 'hello' }, { text: 'world' }] }),
    stop: () => {},
    requestApproval: async () => ({ approvalId: 'a-1', decision: 'approve' }),
    ...overrides,
  }
}

function build(overrides = {}) {
  const root = overrides.root ?? makeProject({ 'main.py': 'print(1)\nprint(2)\nprint(3)' })
  const guard = createPathGuard({ getProjectRoot: () => root })
  const emitted = []
  const exec = overrides.exec ?? createFakeExec()
  const registry = createToolRegistry({
    guard,
    exec,
    project: { getProjectRoot: () => root },
    requestApproval: overrides.requestApproval ?? exec.requestApproval,
    search: overrides.search ?? null,
    artifacts: overrides.artifacts ?? null,
    notes: overrides.notes ?? null,
    knowledge: overrides.knowledge ?? null,
    fs,
  })
  const context = {
    runId: 'run-1',
    sessionId: 's1',
    projectId: 'p1',
    processIds: new Set(),
    emit: (type, payload) => emitted.push({ type, payload }),
  }
  return { root, guard, exec, registry, context, emitted }
}

test('read_file 支持行范围且拒绝忽略目录', async () => {
  const root = makeProject({
    'main.py': 'a\nb\nc',
    'node_modules/pkg/index.js': 'x',
  })
  const { registry, context } = build({ root })

  const result = await registry.execute('read_file', { path: 'main.py', startLine: 2, endLine: 3 }, context)
  assert.equal(result.path, 'main.py')
  assert.equal(result.content, 'b\nc')
  assert.equal(result.totalLines, 3)

  await assert.rejects(registry.execute('read_file', { path: 'node_modules/pkg/index.js' }, context), {
    code: ErrorCodes.PATH_IGNORED,
  })
})

test('read_file 读不存在的文件给出可读错误码而不是原始异常', async () => {
  const { registry, context } = build()

  await assert.rejects(registry.execute('read_file', { path: 'missing.py' }, context), {
    code: ErrorCodes.PATH_INVALID,
    message: '文件不存在或不可读取',
  })
})

test('list_dir 不返回被忽略目录内容', async () => {
  const root = makeProject({
    'main.py': 'x',
    'src/app.py': 'y',
    'node_modules/a/index.js': 'z',
    'dist/bundle.js': 'w',
  })
  const { registry, context } = build({ root })

  const result = await registry.execute('list_dir', { path: '.', depth: 1 }, context)
  const names = result.entries.map((entry) => entry.name)
  assert.ok(names.includes('main.py'))
  assert.ok(names.includes('src'))
  assert.ok(!names.includes('node_modules'))
  assert.ok(!names.includes('dist'))
})

test('write_file 未获批准时不落盘', async () => {
  const root = makeProject({ 'main.py': 'old' })
  const { registry, context } = build({
    root,
    requestApproval: async () => ({ approvalId: 'a-2', decision: 'deny', reason: 'user' }),
  })

  await assert.rejects(
    registry.execute('write_file', { path: 'main.py', content: 'new' }, context),
    { code: ErrorCodes.EXEC_APPROVAL_REJECTED },
  )
  assert.equal(fs.readFileSync(path.join(root, 'main.py'), 'utf8'), 'old')
})

test('write_file 获批准后落盘并推送审批事件', async () => {
  const root = makeProject({ 'main.py': 'old' })
  const { registry, context, emitted } = build({ root })

  const result = await registry.execute(
    'write_file',
    { path: 'main.py', content: 'new', reason: '改一行' },
    context,
  )

  assert.equal(fs.readFileSync(path.join(root, 'main.py'), 'utf8'), 'new')
  assert.match(result.diff, /main\.py/)
  assert.ok(result.approvalId)
  assert.deepEqual(
    emitted.map((item) => item.type),
    ['approval_request', 'approval_resolved'],
  )
})

test('apply_patch 要求原文唯一匹配', async () => {
  const root = makeProject({ 'main.py': 'value = 1\nprint(value)' })
  const { registry, context } = build({ root })

  const result = await registry.execute(
    'apply_patch',
    { path: 'main.py', edits: [{ oldText: 'value = 1', newText: 'value = 2' }] },
    context,
  )
  assert.equal(fs.readFileSync(path.join(root, 'main.py'), 'utf8'), 'value = 2\nprint(value)')
  assert.equal(result.edits, 1)

  await assert.rejects(
    registry.execute(
      'apply_patch',
      { path: 'main.py', edits: [{ oldText: 'not-found', newText: 'x' }] },
      context,
    ),
    { code: ErrorCodes.TOOL_INVALID_ARGUMENT },
  )
})

test('run_command 走执行层并返回输出尾部', async () => {
  const { registry, context } = build()

  const result = await registry.execute('run_command', { command: 'ls' }, context)
  assert.equal(result.status, 'done')
  assert.equal(result.exitCode, 0)
  assert.match(result.output, /hello/)
  assert.ok(context.processIds.has('proc-1'))
})

test('stop_process 只允许停止本次运行创建的进程', async () => {
  const { registry, context } = build()

  await assert.rejects(registry.execute('stop_process', { processId: 'other' }, context), {
    code: ErrorCodes.EXEC_NOT_FOUND,
  })

  context.processIds.add('proc-1')
  const result = await registry.execute('stop_process', { processId: 'proc-1' }, context)
  assert.equal(result.status, 'stopped')
  assert.equal(context.processIds.has('proc-1'), false)
})

test('检索工具在索引未就绪时给出明确错误', async () => {
  const { registry, context } = build()
  await assert.rejects(registry.execute('search_code', { query: 'main' }, context), {
    code: ErrorCodes.INDEX_NOT_READY,
  })
})

test('参数校验失败返回结构化错误，非法工具不可执行', async () => {
  const { registry, context } = build()
  await assert.rejects(registry.execute('read_file', {}, context), {
    code: ErrorCodes.TOOL_INVALID_ARGUMENT,
  })
  await assert.rejects(registry.execute('unknown_tool', {}, context), {
    code: ErrorCodes.TOOL_NOT_AVAILABLE,
  })
})

test('toLangChainTools 只生成可见工具定义', () => {
  const { registry } = build()
  const tools = registry.toLangChainTools(['read_file', 'list_dir', 'not_exist'])
  assert.equal(tools.length, 2)
  assert.deepEqual(tools.map((item) => item.name).sort(), ['list_dir', 'read_file'])
})

test('未接入的能力给出可操作错误', async () => {
  const { registry, context } = build()
  await assert.rejects(
    registry.execute('note_write', { title: 't', content: 'c' }, context),
    (error) => error instanceof AppError && error.code === ErrorCodes.TOOL_NOT_AVAILABLE,
  )
  await assert.rejects(
    registry.execute(
      'knowledge_propose',
      { title: 't', content: 'c', sources: [{ kind: 'note', noteId: 'n1' }] },
      context,
    ),
    (error) => error instanceof AppError && error.code === ErrorCodes.TOOL_NOT_AVAILABLE,
  )
})

test('note_write 与 knowledge_propose 接入服务后按上下文转发', async () => {
  const saved = []
  const proposed = []
  const { registry, context } = build({
    notes: {
      save: (input) => {
        saved.push(input)
        return { id: 'n1', ...input }
      },
    },
    knowledge: {
      propose: (input, ctx) => {
        proposed.push({ input, ctx })
        return { id: 'kp1', status: 'pending' }
      },
    },
  })

  const note = await registry.execute(
    'note_write',
    { title: '结论', content: '正文', folder: '复盘' },
    context,
  )
  assert.equal(note.id, 'n1')
  assert.deepEqual(saved[0], {
    title: '结论',
    content: '正文',
    folder: '复盘',
    sourceKind: 'agent',
    sourceRef: 'run-1',
  })

  const proposal = await registry.execute(
    'knowledge_propose',
    {
      title: 'Hooks 规则',
      content: '提案正文',
      sources: [{ kind: 'file', path: 'main.py', startLine: 1, endLine: 2 }],
    },
    context,
  )
  assert.equal(proposal.status, 'pending')
  assert.equal(proposed[0].ctx.runId, 'run-1')
  assert.equal(proposed[0].ctx.projectId, 'p1')
  assert.deepEqual(proposed[0].input.sources, [
    { kind: 'file', path: 'main.py', startLine: 1, endLine: 2 },
  ])

  await assert.rejects(
    registry.execute('knowledge_propose', { content: 'x', sources: [] }, context),
    { code: ErrorCodes.TOOL_INVALID_ARGUMENT },
  )
})
