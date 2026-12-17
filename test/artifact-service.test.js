import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { ErrorCodes } from '../electron/errors.js'
import { createArtifactService } from '../electron/artifact/artifactService.js'

const ROOT = path.resolve('C:/fake/artifact-service')

function createFs(files) {
  const root = path.resolve(ROOT)
  function relOf(absPath) {
    return path.relative(root, absPath).split(path.sep).join('/')
  }
  return {
    statSync(absPath) {
      const content = files[relOf(absPath)]
      if (content === undefined) throw new Error('ENOENT')
      return { isFile: () => true, size: Buffer.byteLength(content) }
    },
    readFileSync(absPath) {
      const content = files[relOf(absPath)]
      if (content === undefined) throw new Error('ENOENT')
      return content
    },
  }
}

const FILES = { 'src/users.py': 'def get_user_by_id(user_id):\n    return user_id\n' }

function createFakeProject() {
  const state = { currentId: 'p1', roots: new Map([['p1', ROOT]]) }
  return {
    state,
    getProjectRoot(projectId) {
      return state.roots.get(projectId) ?? null
    },
    currentProject() {
      return state.currentId ? { id: state.currentId } : null
    },
    status() {
      return { currentProjectId: state.currentId, current: null, projects: [] }
    },
  }
}

function createFakeRepository() {
  const rows = new Map()
  return {
    rows,
    insert(record) {
      const row = { verifyCount: 0, status: 'unverified', ...record }
      rows.set(row.id, row)
      return { ...row }
    },
    get(id) {
      const row = rows.get(id)
      return row ? { ...row } : null
    },
    list(query = {}) {
      return [...rows.values()]
        .filter((row) => !query.projectId || row.projectId === query.projectId)
        .filter((row) => !query.type || row.type === query.type)
        .filter((row) => !query.status || row.status === query.status)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, query.limit ?? 100)
        .map((row) => ({ ...row }))
    },
    updateVerification(record) {
      const row = rows.get(record.id)
      Object.assign(row, {
        status: record.status,
        verifyCount: record.verifyCount,
        lastProcessId: record.processId ?? null,
        lastExitCode: record.exitCode ?? null,
        lastOutput: record.output ?? null,
        lastError: record.error ?? null,
        verifiedAt: record.verifiedAt ?? null,
      })
      return { ...row }
    },
    deleteByProject(projectId) {
      for (const [id, row] of [...rows.entries()]) {
        if (row.projectId === projectId) rows.delete(id)
      }
    },
  }
}

function labInput(overrides = {}) {
  return {
    type: 'lab',
    title: '用 useEffect 同步标题',
    summary: '理解依赖数组',
    body: { steps: ['创建组件', '加入 effect'] },
    sources: [{ path: 'src/users.py', startLine: 1, endLine: 2 }],
    verify: { command: 'pytest -q' },
    ...overrides,
  }
}

function reviewInput(overrides = {}) {
  return {
    type: 'review',
    title: '评审：用户查询',
    body: {
      issues: [{ path: 'src/users.py', startLine: 1, reason: '缺少校验', suggestion: '加类型检查' }],
    },
    sources: [{ path: 'src/users.py', startLine: 1 }],
    ...overrides,
  }
}

const failedResult = {
  status: 'failed',
  reason: '退出码 1',
  exitCode: 1,
  processId: 'proc-1',
  output: 'FAILED test_users.py::test_get_user',
  expectMatched: null,
  timedOut: false,
  endedAt: 123,
  code: null,
}

function build(overrides = {}) {
  const repository = overrides.repository ?? createFakeRepository()
  const project = overrides.project ?? createFakeProject()
  const calls = []
  const verifier =
    overrides.verifier ??
    {
      calls,
      verify: async (input) => {
        calls.push(input)
        return overrides.result ?? failedResult
      },
    }
  const stopped = []
  const service = createArtifactService({
    getDatabase: () => ({ prepare: () => ({ get: () => null }) }),
    project,
    verifier,
    fs: createFs(overrides.files ?? FILES),
    createRepository: () => repository,
    now: () => 1_000,
    exec: overrides.exec ?? { stop: (processId) => stopped.push(processId) },
  })
  return { service, repository, project, verifier, stopped }
}

test('提交产物写入运行/会话/项目关联与未验证状态', () => {
  const { service, repository } = build()

  const artifact = service.submit(labInput(), { runId: 'r1', sessionId: 's1', projectId: 'p1' })

  assert.ok(artifact.id)
  assert.equal(artifact.runId, 'r1')
  assert.equal(artifact.sessionId, 's1')
  assert.equal(artifact.projectId, 'p1')
  assert.equal(artifact.status, 'unverified')
  assert.equal(artifact.verifyCount, 0)
  assert.deepEqual(artifact.body.steps, ['创建组件', '加入 effect'])
  assert.equal(repository.rows.size, 1)
})

test('来源不合法时拒绝入库', () => {
  const { service, repository } = build()
  assert.throws(() => service.submit(labInput({ sources: [{ path: 'src/missing.py' }] })), {
    code: ErrorCodes.ARTIFACT_SOURCE_INVALID,
  })
  assert.equal(repository.rows.size, 0)
})

test('没有当前项目时拒绝提交', () => {
  const project = createFakeProject()
  project.state.currentId = null
  project.state.roots.clear()
  const { service } = build({ project })

  assert.throws(() => service.submit(labInput()), { code: ErrorCodes.NO_PROJECT_CONTEXT })
})

test('列表支持按类型、状态与项目过滤', async () => {
  const { service } = build()
  service.submit(labInput(), { sessionId: 's1' })
  service.submit(reviewInput(), { sessionId: 's2' })

  assert.equal(service.list({ projectId: 'p1' }).length, 2)
  assert.equal(service.list({ projectId: 'p1', type: 'review' }).length, 1)
  assert.equal(service.list({ projectId: 'p2' }).length, 0)

  const lab = service.list({ type: 'lab' })[0]
  await service.verify({ artifactId: lab.id })

  assert.equal(service.list({ status: 'failed' }).length, 1)
  assert.equal(service.list({ status: 'unverified' }).length, 1)
})

test('验证失败写回状态、次数、输出与失败原因', async () => {
  const { service, verifier } = build()
  const artifact = service.submit(labInput(), { sessionId: 's1' })

  const result = await service.verify({ artifactId: artifact.id })

  assert.equal(verifier.calls.length, 1)
  assert.equal(verifier.calls[0].projectId, 'p1')
  assert.equal(verifier.calls[0].artifact.id, artifact.id)
  assert.equal(result.status, 'failed')
  assert.equal(result.verifyCount, 1)
  assert.equal(result.lastExitCode, 1)
  assert.equal(result.lastError, '退出码 1')
  assert.ok(result.lastOutput.includes('FAILED test_users'))
  assert.equal(result.verification.reason, '退出码 1')

  const second = await service.verify({ artifactId: artifact.id })
  assert.equal(second.verifyCount, 2)
  assert.equal(verifier.calls.length, 2)
})

test('同一产物的并发验证复用同一进程', async () => {
  let resolveVerify
  const verifier = {
    calls: [],
    verify: () =>
      new Promise((resolve) => {
        verifier.calls.push(1)
        resolveVerify = resolve
      }),
  }
  const { service } = build({ verifier })
  const artifact = service.submit(labInput())

  const first = service.verify({ artifactId: artifact.id })
  const second = service.verify({ artifactId: artifact.id })
  assert.equal(first, second)

  await new Promise((resolve) => setImmediate(resolve))
  resolveVerify(failedResult)
  const result = await first

  assert.equal(verifier.calls.length, 1)
  assert.equal(result.verifyCount, 1)
})

test('review 允许无验证命令，验证时明确拒绝', async () => {
  const { service, verifier } = build()
  const review = service.submit(reviewInput())

  await assert.rejects(service.verify({ artifactId: review.id }), {
    code: ErrorCodes.ARTIFACT_VERIFY_REQUIRED,
  })
  assert.equal(verifier.calls.length, 0)
})

test('修正后重新验证可由 failed 转为 passed', async () => {
  const results = [
    failedResult,
    { ...failedResult, status: 'passed', reason: null, exitCode: 0, output: '2 passed' },
  ]
  const calls = []
  const { service } = build({
    verifier: {
      calls,
      verify: async () => results[calls.push(1) - 1],
    },
  })
  const artifact = service.submit(labInput())

  const first = await service.verify({ artifactId: artifact.id })
  assert.equal(first.status, 'failed')
  assert.equal(first.verifyCount, 1)

  const second = await service.verify({ artifactId: artifact.id })
  assert.equal(second.status, 'passed')
  assert.equal(second.verifyCount, 2)
  assert.equal(second.lastError, null)
  assert.equal(second.lastExitCode, 0)
})

test('失败回灌包含退出码、stderr 尾部与会话信息', async () => {
  const { service } = build()
  const artifact = service.submit(labInput(), { sessionId: 's1', runId: 'r1' })
  await service.verify({ artifactId: artifact.id })

  const feedback = service.feedback({ artifactId: artifact.id })
  assert.equal(feedback.sessionId, 's1')
  assert.equal(feedback.projectId, 'p1')
  assert.equal(feedback.exitCode, 1)
  assert.match(feedback.content, /验证失败：用 useEffect 同步标题/)
  assert.match(feedback.content, /退出码 1/)
  assert.match(feedback.content, /FAILED test_users\.py/)
  assert.match(feedback.content, /pytest -q/)
})

test('未失败产物不回灌', () => {
  const { service } = build()
  const artifact = service.submit(labInput())
  assert.throws(() => service.feedback({ artifactId: artifact.id }), {
    code: ErrorCodes.ARTIFACT_STATE_INVALID,
  })
})

test('产物可转 Markdown（来源、验证命令与状态）', async () => {
  const { service } = build()
  const artifact = service.submit(labInput(), { sessionId: 's1' })
  await service.verify({ artifactId: artifact.id })

  const { markdown } = service.markdown({ artifactId: artifact.id })
  assert.match(markdown, /^# 用 useEffect 同步标题/m)
  assert.match(markdown, /src\/users\.py:1-2/)
  assert.match(markdown, /pytest -q/)
  assert.match(markdown, /验证失败/)
  assert.match(markdown, /FAILED test_users\.py/)
})

test('查询不存在的产物返回明确错误', () => {
  const { service } = build()
  assert.throws(() => service.get({ artifactId: 'missing' }), {
    code: ErrorCodes.ARTIFACT_NOT_FOUND,
  })
  assert.throws(() => service.markdown({ artifactId: '' }), {
    code: ErrorCodes.ARTIFACT_NOT_FOUND,
  })
})

test('移除项目时清理产物索引数据', () => {
  const { service, repository } = build()
  service.submit(labInput())
  service.submit(reviewInput())
  assert.equal(repository.rows.size, 2)

  service.forgetProject('p1')
  assert.equal(repository.rows.size, 0)
})

test('退出时停止仍在执行的验证进程', async () => {
  const verifier = {
    calls: 0,
    verify: (input) => {
      verifier.calls += 1
      input.onStart('proc-1')
      return new Promise(() => {})
    },
  }
  const { service, stopped } = build({ verifier })
  const artifact = service.submit(labInput())

  service.verify({ artifactId: artifact.id })
  await new Promise((resolve) => setImmediate(resolve))
  service.dispose()

  assert.deepEqual(stopped, ['proc-1'])
})
