import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPathGuard } from '../electron/guard/pathGuard.js'
import { redactForProject } from '../electron/guard/redact.js'

/**
 * 用真实临时目录验证路径守卫：形态、范围、realpath、受保护目录与审计。
 */

function makeProject() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-guard-'))
  const project = path.join(base, 'project')
  fs.mkdirSync(path.join(project, 'src'), { recursive: true })
  fs.writeFileSync(path.join(project, 'src', 'index.ts'), 'export const a = 1\n')
  fs.mkdirSync(path.join(project, '.git'), { recursive: true })
  fs.writeFileSync(path.join(project, '.git', 'config'), '[core]\n')
  fs.mkdirSync(path.join(project, 'node_modules', 'pkg'), { recursive: true })
  fs.writeFileSync(path.join(project, 'node_modules', 'pkg', 'package.json'), '{}\n')
  fs.mkdirSync(path.join(project, '.pystudy', 'logs'), { recursive: true })
  fs.writeFileSync(path.join(project, '.pystudy', 'logs', '2026-01-01.log'), 'log\n')
  fs.mkdirSync(path.join(project, 'venv'))
  fs.mkdirSync(path.join(project, '__pycache__'))
  return { base, project }
}

function createGuard(project, extra = {}) {
  const records = []
  const guard = createPathGuard({
    getProjectRoot: () => project,
    audit: (record) => records.push(record),
    ...extra,
  })
  return { guard, records }
}

function codeOf(fn) {
  try {
    fn()
  } catch (error) {
    return error.code
  }
  return null
}

function tryCreateDirLink(target, linkPath) {
  try {
    fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
    // 某些受限环境会静默拦截链接创建，必须实际确认
    return fs.existsSync(linkPath)
  } catch {
    return false
  }
}

/**
 * 注入一个「realpath 会把 link/ 映射到项目外」的 fs，
 * 用于在无法创建真实符号链接的环境里验证逃逸判定。
 */
function createEscapingFs(project, outside) {
  const linkRoot = path.join(project, 'link')
  const realNative = (value) => fs.realpathSync.native(value)
  const native = (value) => {
    if (value === linkRoot || value.startsWith(`${linkRoot}${path.sep}`)) {
      return value.replace(linkRoot, outside)
    }
    return realNative(value)
  }

  return { ...fs, realpathSync: Object.assign((value) => native(value), { native }) }
}

function normalizeSeparators(value) {
  return value.replace(/\\/g, '/')
}

test('项目内相对路径解析为真实路径与 relPath', () => {
  const { project } = makeProject()
  const { guard } = createGuard(project)

  const result = guard.resolve('src/index.ts', { op: 'read', projectId: 'p1' })

  assert.equal(result.relPath, 'src/index.ts')
  assert.equal(result.display, 'src/index.ts')
  assert.equal(result.op, 'read')
  assert.ok(path.isAbsolute(result.realPath))
  assert.equal(result.realPath, fs.realpathSync.native(path.join(project, 'src', 'index.ts')))
})

test('项目内绝对路径被接受并给出相对路径', () => {
  const { project } = makeProject()
  const { guard } = createGuard(project)

  const result = guard.resolve(path.join(project, 'src', 'index.ts'), { op: 'read' })

  assert.equal(result.relPath, 'src/index.ts')
})

test('含 .. 段一律拒绝，即使归一化后仍在项目内', () => {
  const { project } = makeProject()
  const { guard } = createGuard(project)

  assert.equal(codeOf(() => guard.resolve('../../secrets.txt', { op: 'read' })), 'PATH_PARENT_SEGMENT')
  assert.equal(codeOf(() => guard.resolve('src/../../x', { op: 'read' })), 'PATH_PARENT_SEGMENT')
  assert.equal(
    codeOf(() => guard.resolve('src/../src/index.ts', { op: 'read' })),
    'PATH_PARENT_SEGMENT',
  )
})

test('空值、非字符串与非法字符返回 PATH_INVALID', () => {
  const { project } = makeProject()
  const { guard } = createGuard(project)

  for (const input of ['', '   ', null, undefined, 123, {}, 'a\u0000b']) {
    assert.equal(codeOf(() => guard.resolve(input, { op: 'read' })), 'PATH_INVALID', String(input))
  }
})

test('超长路径与超长片段返回 PATH_TOO_LONG', () => {
  const { project } = makeProject()
  const { guard } = createGuard(project)

  assert.equal(codeOf(() => guard.resolve('a'.repeat(4097), { op: 'read' })), 'PATH_TOO_LONG')
  assert.equal(
    codeOf(() => guard.resolve(`src/${'a'.repeat(300)}.ts`, { op: 'read' })),
    'PATH_TOO_LONG',
  )
})

test('项目外绝对路径被拒绝，错误与审计不含完整绝对路径', () => {
  const { base, project } = makeProject()
  fs.writeFileSync(path.join(base, 'outside.txt'), 'secret\n')
  const { guard, records } = createGuard(project)

  const outside = path.join(base, 'outside.txt')
  assert.equal(codeOf(() => guard.resolve(outside, { op: 'read', runId: 'run-1' })), 'PATH_OUTSIDE_PROJECT')

  assert.equal(records.length, 1)
  assert.equal(records[0].code, 'PATH_OUTSIDE_PROJECT')
  assert.equal(records[0].op, 'read')
  assert.equal(records[0].runId, 'run-1')
  assert.ok(!records[0].input.includes(base))
  assert.ok(records[0].input.includes('outside.txt'))

  try {
    guard.resolve(outside, { op: 'read' })
  } catch (error) {
    assert.equal(error.code, 'PATH_OUTSIDE_PROJECT')
    assert.ok(!error.message.includes(base))
  }

  // 跨平台绝对路径（Linux 下的 Windows 盘符 / Windows 下的 /etc）一律拒绝
  const foreign = process.platform === 'win32' ? '/etc/passwd' : 'C:\\Windows\\win.ini'
  assert.equal(codeOf(() => guard.resolve(foreign, { op: 'read' })), 'PATH_OUTSIDE_PROJECT')
})

test('没有项目上下文时拒绝', () => {
  const { project } = makeProject()

  const noRoot = createPathGuard({ getProjectRoot: () => null })
  assert.equal(
    codeOf(() => noRoot.resolve('src/index.ts', { op: 'read' })),
    'NO_PROJECT_CONTEXT',
  )

  const emptyRoot = createPathGuard({ getProjectRoot: () => '   ' })
  assert.equal(codeOf(() => emptyRoot.resolve('src/index.ts', { op: 'read' })), 'NO_PROJECT_CONTEXT')

  const missingRoot = createPathGuard({
    getProjectRoot: () => path.join(project, 'not-exists'),
  })
  assert.equal(
    codeOf(() => missingRoot.resolve('src/index.ts', { op: 'read' })),
    'NO_PROJECT_CONTEXT',
  )
})

test('不支持的操作返回 OP_UNSUPPORTED', () => {
  const { project } = makeProject()
  const { guard } = createGuard(project)

  assert.equal(codeOf(() => guard.resolve('src/index.ts', { op: 'chmod' })), 'OP_UNSUPPORTED')
  assert.equal(codeOf(() => guard.resolve('src/index.ts', {})), 'OP_UNSUPPORTED')
})

test('项目内 symlink 指向外部时读取与写入均被拒绝', (t) => {
  const { base, project } = makeProject()
  const outside = path.join(base, 'outside')
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret\n')

  if (!tryCreateDirLink(outside, path.join(project, 'link'))) {
    t.skip('当前环境不允许创建符号链接 / 目录联接')
    return
  }

  const { guard } = createGuard(project)

  assert.equal(
    codeOf(() => guard.resolve('link/secret.txt', { op: 'read' })),
    'PATH_REALPATH_ESCAPE',
  )
  assert.equal(
    codeOf(() => guard.resolve('link/new.txt', { op: 'write' })),
    'PATH_REALPATH_ESCAPE',
  )
  assert.equal(fs.existsSync(path.join(outside, 'new.txt')), false)
})

test('realpath 把项目内路径解析到项目外时一律拒绝（不依赖真实链接）', () => {
  const { base, project } = makeProject()
  const outside = path.join(base, 'mapped-outside')
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret\n')

  const records = []
  const guard = createPathGuard({
    getProjectRoot: () => project,
    fs: createEscapingFs(project, outside),
    audit: (record) => records.push(record),
  })

  assert.equal(
    codeOf(() => guard.resolve('link/secret.txt', { op: 'read' })),
    'PATH_REALPATH_ESCAPE',
  )
  assert.equal(
    codeOf(() => guard.resolve('link/new.txt', { op: 'write' })),
    'PATH_REALPATH_ESCAPE',
  )
  assert.equal(fs.existsSync(path.join(outside, 'new.txt')), false)
  assert.equal(records[0].code, 'PATH_REALPATH_ESCAPE')
  assert.ok(!records[0].input.includes(base))
})

test('写入尚不存在的文件时按最近存在的父目录判定且不创建目录', () => {
  const { project } = makeProject()
  const { guard } = createGuard(project)

  const result = guard.resolve('newdir/sub/file.txt', { op: 'write' })

  assert.equal(result.relPath, 'newdir/sub/file.txt')
  assert.equal(result.realPath, path.join(fs.realpathSync.native(project), 'newdir', 'sub', 'file.txt'))
  assert.equal(fs.existsSync(path.join(project, 'newdir')), false)
})

test('写删受保护目录被拒绝，读取 .git 允许但 .pystudy 一律拒绝', () => {
  const { project } = makeProject()
  const { guard } = createGuard(project)

  assert.equal(codeOf(() => guard.resolve('.git/config', { op: 'write' })), 'PATH_PROTECTED_DIR')
  assert.equal(
    codeOf(() => guard.resolve('node_modules/pkg/package.json', { op: 'write' })),
    'PATH_PROTECTED_DIR',
  )
  assert.equal(codeOf(() => guard.resolve('.pystudy/pystudy.db', { op: 'write' })), 'PATH_PROTECTED_DIR')
  assert.equal(
    codeOf(() => guard.resolve('.pystudy/logs/2026-01-01.log', { op: 'read' })),
    'PATH_PROTECTED_DIR',
  )
  assert.equal(codeOf(() => guard.resolve('venv/bin/python', { op: 'write' })), 'PATH_PROTECTED_DIR')
  assert.equal(codeOf(() => guard.resolve('__pycache__/x.pyc', { op: 'delete' })), 'PATH_PROTECTED_DIR')
  assert.equal(codeOf(() => guard.resolve('node_modules/pkg', { op: 'delete' })), 'PATH_PROTECTED_DIR')

  // 只读场景允许读依赖目录
  assert.equal(guard.resolve('.git/config', { op: 'read' }).relPath, '.git/config')
  assert.equal(
    guard.resolve('node_modules/pkg/package.json', { op: 'read' }).relPath,
    'node_modules/pkg/package.json',
  )
})

test('exec_cwd / exec_arg 走同一入口并受项目根约束', () => {
  const { base, project } = makeProject()
  const { guard } = createGuard(project)

  assert.equal(guard.resolve('.', { op: 'exec_cwd' }).relPath, '')
  assert.equal(guard.resolve('src', { op: 'exec_cwd' }).relPath, 'src')
  assert.equal(guard.resolve('--out=src/report.txt', { op: 'exec_arg' }).relPath, '--out=src/report.txt')
  assert.equal(codeOf(() => guard.resolve(base, { op: 'exec_cwd' })), 'PATH_OUTSIDE_PROJECT')
})

test('redact 把项目绝对路径改为相对路径并脱敏密钥', () => {
  const { project } = makeProject()
  const { guard } = createGuard(project)

  const text = `失败：${path.join(project, 'src', 'index.ts')} key=sk-abcdefghijklmnop`
  const output = guard.redact(text)

  assert.ok(normalizeSeparators(output).includes('src/index.ts'))
  assert.ok(!output.includes(project))
  assert.ok(output.includes('sk-***'))
})

test('redactForProject 支持工作区占位符与 home 缩写', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-redact-'))
  const workspaceRoot = path.join(base, 'ws')
  const projectRoot = path.join(workspaceRoot, 'projects', 'demo')
  const homeDir = path.join(base, 'home')
  fs.mkdirSync(projectRoot, { recursive: true })
  fs.mkdirSync(homeDir, { recursive: true })

  const text = [
    `项目=${path.join(projectRoot, 'src', 'a.ts')}`,
    `工作区=${path.join(workspaceRoot, 'notes', 'n.md')}`,
    `家目录=${path.join(homeDir, 'secret.txt')}`,
    'header=Authorization: Bearer abcdefgh12345678',
  ].join('\n')

  const output = normalizeSeparators(
    redactForProject(text, { projectRoot, workspaceRoot, homeDir: path.resolve(homeDir) }),
  )

  assert.ok(output.includes('项目=src/a.ts'))
  assert.ok(output.includes('工作区=<workspace>/notes/n.md'))
  assert.ok(output.includes('家目录=~/secret.txt'))
  assert.ok(output.includes('Bearer ***'))
  assert.ok(!output.includes(workspaceRoot))
})

test('受保护目录的判定大小写不敏感', () => {
  const { project } = makeProject()
  const { guard } = createGuard(project)

  assert.equal(codeOf(() => guard.resolve('.GIT/config', { op: 'write' })), 'PATH_PROTECTED_DIR')
  assert.equal(codeOf(() => guard.resolve('NODE_MODULES/x', { op: 'write' })), 'PATH_PROTECTED_DIR')
})
