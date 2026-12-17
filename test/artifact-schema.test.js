import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { ErrorCodes } from '../electron/errors.js'
import {
  normalizeSources,
  normalizeVerify,
  validateArtifact,
} from '../electron/artifact/schema.js'

const ROOT = path.resolve('C:/fake/artifact-project')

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

const FILES = {
  'src/App.tsx': 'line1\nline2\nline3\nline4\nline5\n',
  'src/users.py': 'def get_user_by_id(user_id):\n    return user_id\n',
}

const context = { projectRoot: ROOT, fs: createFs(FILES) }

function labInput(overrides = {}) {
  return {
    type: 'lab',
    title: '用 useEffect 同步标题',
    summary: '理解 effect 依赖数组与清理函数',
    body: {
      goal: '让标题跟随状态变化',
      prerequisites: ['useState 基础'],
      steps: ['创建组件', { title: '加入 effect', detail: '监听 title 变化' }],
      pitfalls: ['忘记清理定时器'],
    },
    sources: [{ path: 'src/App.tsx', startLine: 1, endLine: 3 }],
    verify: { command: 'npm test -- --run', cwdRel: '.', timeoutMs: 60000 },
    ...overrides,
  }
}

test('合法 lab 产物通过校验并归一化默认值', () => {
  const result = validateArtifact(labInput(), context)
  assert.equal(result.type, 'lab')
  assert.equal(result.title, '用 useEffect 同步标题')
  assert.deepEqual(result.sources, [{ path: 'src/App.tsx', startLine: 1, endLine: 3 }])
  assert.equal(result.verify.command, 'npm test -- --run')
  assert.equal(result.verify.cwdRel, '.')
  assert.equal(result.verify.timeoutMs, 60000)
})

test('缺少来源直接拒绝', () => {
  assert.throws(() => validateArtifact(labInput({ sources: [] }), context), {
    code: ErrorCodes.ARTIFACT_SOURCE_INVALID,
  })
  assert.throws(() => validateArtifact(labInput({ sources: undefined }), context), {
    code: ErrorCodes.ARTIFACT_SOURCE_INVALID,
  })
})

test('来源文件必须真实存在且路径在项目内', () => {
  assert.throws(
    () => validateArtifact(labInput({ sources: [{ path: 'src/missing.ts' }] }), context),
    (error) => error.code === ErrorCodes.ARTIFACT_SOURCE_INVALID && error.details.field === 'sources[0].path',
  )
  assert.throws(
    () => validateArtifact(labInput({ sources: [{ path: '../outside.ts' }] }), context),
    { code: ErrorCodes.ARTIFACT_SOURCE_INVALID },
  )
  assert.throws(
    () => validateArtifact(labInput({ sources: [{ path: 'C:/windows/system.ini' }] }), context),
    { code: ErrorCodes.ARTIFACT_SOURCE_INVALID },
  )
})

test('来源行号不能越界或倒序', () => {
  assert.throws(
    () => validateArtifact(labInput({ sources: [{ path: 'src/users.py', startLine: 9 }] }), context),
    (error) => error.code === ErrorCodes.ARTIFACT_SOURCE_INVALID && /超出文件行数/.test(error.message),
  )
  assert.throws(
    () =>
      validateArtifact(
        labInput({ sources: [{ path: 'src/users.py', startLine: 2, endLine: 1 }] }),
        context,
      ),
    { code: ErrorCodes.ARTIFACT_SOURCE_INVALID },
  )
})

test('lab 必须有 summary 与验证命令', () => {
  assert.throws(() => validateArtifact(labInput({ summary: '' }), context), (error) => {
    return error.code === ErrorCodes.ARTIFACT_SCHEMA_INVALID && error.details.field === 'summary'
  })
  assert.throws(() => validateArtifact(labInput({ verify: undefined }), context), {
    code: ErrorCodes.ARTIFACT_VERIFY_REQUIRED,
  })
  assert.throws(() => validateArtifact(labInput({ verify: { command: '   ' } }), context), {
    code: ErrorCodes.ARTIFACT_VERIFY_REQUIRED,
  })
})

test('lab 步骤不能为空或全是空字符串', () => {
  assert.throws(() => validateArtifact(labInput({ body: { steps: [] } }), context), (error) => {
    return error.code === ErrorCodes.ARTIFACT_SCHEMA_INVALID && error.details.field === 'body.steps'
  })
  assert.throws(() => validateArtifact(labInput({ body: { steps: ['  '] } }), context), {
    code: ErrorCodes.ARTIFACT_SCHEMA_INVALID,
  })
})

test('exercise 必须有题干，review 每条问题必须有位置与建议', () => {
  assert.throws(
    () =>
      validateArtifact(
        {
          type: 'exercise',
          title: '实现分页',
          body: {},
          sources: [{ path: 'src/users.py' }],
          verify: { command: 'pytest -q' },
        },
        context,
      ),
    (error) => error.code === ErrorCodes.ARTIFACT_SCHEMA_INVALID && error.details.field === 'body.prompt',
  )

  const review = {
    type: 'review',
    title: '评审：用户查询',
    body: {
      summary: '改动集中在查询函数',
      risk: '中',
      issues: [{ path: 'src/users.py', startLine: 1, reason: '缺少参数校验', suggestion: '对 user_id 做类型检查' }],
    },
    sources: [{ path: 'src/users.py', startLine: 1, endLine: 2 }],
  }
  const valid = validateArtifact(review, context)
  assert.equal(valid.verify, null)

  assert.throws(
    () =>
      validateArtifact(
        {
          ...review,
          body: { issues: [{ reason: '缺少校验', suggestion: '加校验' }] },
        },
        context,
      ),
    (error) =>
      error.code === ErrorCodes.ARTIFACT_SCHEMA_INVALID &&
      /body\.issues\[0\]\.location/.test(error.message),
  )
  assert.throws(
    () =>
      validateArtifact(
        {
          ...review,
          body: { issues: [{ path: 'src/users.py', reason: '缺少校验' }] },
        },
        context,
      ),
    { code: ErrorCodes.ARTIFACT_SCHEMA_INVALID },
  )
})

test('scaffold 必须有文件清单，startCommand 可选', () => {
  const scaffold = {
    type: 'scaffold',
    title: 'FastAPI 骨架',
    body: {
      files: [{ path: 'app/main.py', purpose: '入口' }, 'app/routes/users.py'],
      startCommand: 'uvicorn app.main:app --reload',
    },
    sources: [{ path: 'src/users.py' }],
  }
  const normalized = validateArtifact(scaffold, context)
  assert.equal(normalized.verify, null)
  assert.throws(
    () => validateArtifact({ ...scaffold, body: { files: [] } }, context),
    (error) => error.code === ErrorCodes.ARTIFACT_SCHEMA_INVALID && error.details.field === 'body.files',
  )
})

test('verify 的 cwdRel 与超时受约束', () => {
  assert.throws(
    () => validateArtifact(labInput({ verify: { command: 'npm test', cwdRel: '../outside' } }), context),
    (error) => error.code === ErrorCodes.ARTIFACT_SCHEMA_INVALID && error.details.field === 'verify.cwdRel',
  )
  assert.throws(
    () => validateArtifact(labInput({ verify: { command: 'npm test', timeoutMs: 10 } }), context),
    (error) => error.code === ErrorCodes.ARTIFACT_SCHEMA_INVALID && error.details.field === 'verify.timeoutMs',
  )
  assert.throws(
    () => validateArtifact(labInput({ verify: { command: 'npm test', cwdRel: 'C:/windows' } }), context),
    { code: ErrorCodes.ARTIFACT_SCHEMA_INVALID },
  )
})

test('未知类型被拒绝', () => {
  assert.throws(() => validateArtifact(labInput({ type: 'slides' }), context), (error) => {
    return error.code === ErrorCodes.ARTIFACT_SCHEMA_INVALID && error.details.field === 'type'
  })
})

test('normalizeSources / normalizeVerify 可单独使用', () => {
  const sources = normalizeSources([{ path: './src/users.py' }], context)
  assert.deepEqual(sources, [{ path: 'src/users.py', startLine: 1, endLine: null }])

  const verify = normalizeVerify({ command: ' pytest -q ' })
  assert.deepEqual(verify, { command: 'pytest -q', cwdRel: '.', timeoutMs: 300000, expectContains: null })
  assert.equal(normalizeVerify(undefined, { required: false }), null)
})
