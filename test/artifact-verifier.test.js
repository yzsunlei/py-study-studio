import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCodes } from '../electron/errors.js'
import { createArtifactVerifier } from '../electron/artifact/verifier.js'

function createExec(overrides = {}) {
  const calls = { run: [], stop: [], wait: [] }
  const exec = {
    calls,
    async run(input) {
      calls.run.push(input)
      return overrides.run ? overrides.run(input) : { processId: 'proc-1', status: 'started' }
    },
    async waitForExit(processId) {
      calls.wait.push(processId)
      return overrides.waitForExit ? overrides.waitForExit(processId) : { status: 'done', exitCode: 0 }
    },
    logs(input) {
      calls.logs = input
      return overrides.logs ? overrides.logs(input) : { lines: [] }
    },
    stop(processId) {
      calls.stop.push(processId)
      return { processId, status: 'stopped' }
    },
  }
  return exec
}

const artifact = {
  id: 'a1',
  projectId: 'p1',
  verify: { command: 'npm test -- --run', cwdRel: '.', timeoutMs: 60000, expectContains: null },
}

test('退出码 0 判定为通过', async () => {
  const exec = createExec({
    logs: () => ({ lines: [{ stream: 'stdout', text: '2 passed' }] }),
  })
  const verifier = createArtifactVerifier({ exec })

  const result = await verifier.verify({ artifact, projectId: 'p1' })
  assert.equal(result.status, 'passed')
  assert.equal(result.exitCode, 0)
  assert.equal(result.reason, null)
  assert.equal(result.processId, 'proc-1')
  assert.ok(result.output.includes('2 passed'))
  assert.equal(exec.calls.run[0].cwd, '.')
  assert.equal(exec.calls.run[0].projectId, 'p1')
})

test('非 0 退出码判定为失败，回灌只取 stderr 尾部', async () => {
  const exec = createExec({
    waitForExit: () => ({ status: 'done', exitCode: 1 }),
    logs: () => ({
      lines: [
        { stream: 'stdout', text: '> vite build' },
        { stream: 'stderr', text: 'TS2304: Cannot find name useEffect' },
        { stream: 'stderr', text: 'error Command failed with exit code 1.' },
      ],
    }),
  })
  const verifier = createArtifactVerifier({ exec })

  const result = await verifier.verify({ artifact, projectId: 'p1' })
  assert.equal(result.status, 'failed')
  assert.equal(result.reason, '退出码 1')
  assert.ok(result.output.includes('TS2304'))
  assert.equal(result.output.includes('> vite build'), false, '有 stderr 时不应混入 stdout')
})

test('expectContains 只展示，不影响判定', async () => {
  const exec = createExec({
    waitForExit: () => ({ status: 'done', exitCode: 0 }),
    logs: () => ({ lines: [{ stream: 'stdout', text: 'all good' }] }),
  })
  const verifier = createArtifactVerifier({ exec })

  const hit = await verifier.verify({
    artifact: { ...artifact, verify: { ...artifact.verify, expectContains: 'all good' } },
    projectId: 'p1',
  })
  assert.equal(hit.status, 'passed')
  assert.equal(hit.expectMatched, true)

  const missed = await verifier.verify({
    artifact: { ...artifact, verify: { ...artifact.verify, expectContains: 'missing' } },
    projectId: 'p1',
  })
  assert.equal(missed.status, 'passed', '输出不匹配不改变退出码判定')
  assert.equal(missed.expectMatched, false)

  // 输出匹配但退出码非 0，仍必须是 failed
  const failingWithMatch = createArtifactVerifier({
    exec: createExec({
      waitForExit: () => ({ status: 'done', exitCode: 2 }),
      logs: () => ({ lines: [{ stream: 'stdout', text: 'expected text' }] }),
    }),
  })
  const matchedButFailed = await failingWithMatch.verify({
    artifact: { ...artifact, verify: { ...artifact.verify, expectContains: 'expected text' } },
    projectId: 'p1',
  })
  assert.equal(matchedButFailed.status, 'failed')
  assert.equal(matchedButFailed.expectMatched, true)
  assert.equal(matchedButFailed.reason, '退出码 2')
})

test('命令被策略拒绝时直接失败，不进入等待', async () => {
  const exec = createExec({
    run: () => ({ processId: 'proc-9', status: 'rejected', code: 'EXEC_APPROVAL_REJECTED', reasons: ['需要审批'] }),
    logs: () => ({ lines: [{ stream: 'stderr', text: '命令被拒绝' }] }),
  })
  const verifier = createArtifactVerifier({ exec })

  const result = await verifier.verify({ artifact, projectId: 'p1' })
  assert.equal(result.status, 'failed')
  assert.equal(result.reason, '需要审批')
  assert.equal(result.exitCode, null)
  assert.equal(exec.calls.wait.length, 0)
})

test('cwd 越出项目根时拒绝执行', async () => {
  const exec = createExec()
  const guard = {
    resolve() {
      throw new Error('路径越出项目根')
    },
  }
  const verifier = createArtifactVerifier({ exec, guard })

  const result = await verifier.verify({
    artifact: { ...artifact, verify: { ...artifact.verify, cwdRel: '../outside' } },
    projectId: 'p1',
  })
  assert.equal(result.status, 'failed')
  assert.equal(result.code, ErrorCodes.ARTIFACT_CWD_OUTSIDE)
  assert.equal(exec.calls.run.length, 0)
  assert.match(result.reason, /验证目录越界/)
})

test('超时后终止进程并标记失败', async () => {
  const exec = createExec({
    waitForExit: () => new Promise(() => {}),
    logs: () => ({ lines: [{ stream: 'stderr', text: 'still running' }] }),
  })
  const verifier = createArtifactVerifier({ exec, delay: () => Promise.resolve() })

  const result = await verifier.verify({
    artifact: { ...artifact, verify: { ...artifact.verify, timeoutMs: 1000 } },
    projectId: 'p1',
  })
  assert.equal(result.status, 'failed')
  assert.equal(result.timedOut, true)
  assert.match(result.reason, /验证超时/)
  assert.deepEqual(exec.calls.stop, ['proc-1'])
})

test('进程被停止或异常状态都判失败', async () => {
  const stopped = createArtifactVerifier({
    exec: createExec({ waitForExit: () => ({ status: 'stopped', exitCode: null }) }),
  })
  const result = await stopped.verify({ artifact, projectId: 'p1' })
  assert.equal(result.status, 'failed')
  assert.equal(result.reason, '验证被停止')

  const crashed = createArtifactVerifier({
    exec: createExec({ waitForExit: () => ({ status: 'failed', exitCode: null, errorMessage: 'spawn ENOENT' }) }),
  })
  const crashedResult = await crashed.verify({ artifact, projectId: 'p1' })
  assert.equal(crashedResult.status, 'failed')
  assert.equal(crashedResult.reason, 'spawn ENOENT')
})

test('没有验证命令的产物不允许验证', async () => {
  const exec = createExec()
  const verifier = createArtifactVerifier({ exec })

  await assert.rejects(
    verifier.verify({ artifact: { ...artifact, verify: null }, projectId: 'p1' }),
    { code: ErrorCodes.ARTIFACT_VERIFY_REQUIRED },
  )
  assert.equal(exec.calls.run.length, 0)
})
