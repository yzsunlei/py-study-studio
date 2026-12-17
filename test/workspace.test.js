import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWorkspaceService, DATA_DIR, DB_FILE, LOCK_FILE } from '../electron/workspace/workspaceService.js'

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function createFakeDbFactory() {
  const created = []
  const factory = (file) => {
    fs.writeFileSync(file, '', 'utf8')
    const db = {
      file,
      closed: false,
      close() {
        this.closed = true
      },
    }
    created.push(db)
    return db
  }
  factory.created = created
  return factory
}

function buildService(overrides = {}) {
  const appDir = overrides.appDir ?? makeTempDir('pystudy-app-')
  const bootstrapLogDir = path.join(appDir, 'logs')
  const dbFactory = overrides.dbFactory ?? createFakeDbFactory()
  const service = createWorkspaceService({
    appDir,
    bootstrapLogDir,
    dbFactory,
    forbiddenRoots: overrides.forbiddenRoots ?? [],
  })
  return { service, appDir, dbFactory }
}

test('空值与不存在的目录被拒绝', () => {
  const { service } = buildService()

  assert.throws(() => service.validate(''), { code: 'WORKSPACE_INVALID' })
  assert.throws(() => service.validate(path.join(os.tmpdir(), 'pystudy-not-exist-xyz')), {
    code: 'WORKSPACE_NOT_FOUND',
  })
})

test('文件路径被拒绝为不是目录', () => {
  const { service } = buildService()
  const file = path.join(makeTempDir('pystudy-file-'), 'a.txt')
  fs.writeFileSync(file, 'x', 'utf8')

  assert.throws(() => service.validate(file), { code: 'WORKSPACE_NOT_DIRECTORY' })
})

test('应用自身目录不可作为工作区', () => {
  const appDir = makeTempDir('pystudy-app-')
  const { service } = buildService({ appDir, forbiddenRoots: [appDir] })

  assert.throws(() => service.validate(appDir), { code: 'WORKSPACE_INSIDE_APP' })
})

test('打开工作区创建目录、数据库与配置', () => {
  const { service, appDir, dbFactory } = buildService()
  const workspacePath = makeTempDir('pystudy-ws-')

  const status = service.open(workspacePath)

  assert.equal(status.accessible, true)
  assert.equal(status.dbReady, true)
  assert.equal(status.workspacePath, workspacePath)
  assert.equal(status.previousSession, null)

  for (const sub of ['logs']) {
    assert.equal(fs.existsSync(path.join(workspacePath, DATA_DIR, sub)), true)
  }
  for (const sub of ['notes', 'artifacts', 'kb']) {
    assert.equal(fs.existsSync(path.join(workspacePath, sub)), true)
  }

  assert.equal(fs.existsSync(path.join(workspacePath, DATA_DIR, DB_FILE)), true)
  assert.equal(fs.existsSync(path.join(workspacePath, DATA_DIR, LOCK_FILE)), true)
  assert.equal(dbFactory.created.length, 1)

  const config = JSON.parse(fs.readFileSync(path.join(appDir, 'config.json'), 'utf8'))
  assert.equal(config.lastWorkspace, workspacePath)
})

test('上次会话未清理时标记为异常，正常结束后不再标记', () => {
  const appDir = makeTempDir('pystudy-app-')
  const workspacePath = makeTempDir('pystudy-ws-')

  const first = buildService({ appDir }).service
  first.open(workspacePath)
  // 模拟崩溃：不调用 endSession

  const second = buildService({ appDir }).service
  const restored = second.restore()

  assert.equal(restored.accessible, true)
  assert.equal(restored.previousSession?.abnormal, true)

  second.endSession()

  const third = buildService({ appDir }).service
  const afterClean = third.restore()

  assert.equal(afterClean.accessible, true)
  assert.equal(afterClean.previousSession, null)
  third.endSession()
})

test('取消绑定后保留磁盘内容并关闭数据库', () => {
  const { service, dbFactory } = buildService()
  const workspacePath = makeTempDir('pystudy-ws-')

  service.open(workspacePath)
  const db = dbFactory.created[0]
  const status = service.forget()

  assert.equal(status.workspacePath, null)
  assert.equal(status.accessible, false)
  assert.equal(db.closed, true)
  assert.equal(fs.existsSync(path.join(workspacePath, DATA_DIR, LOCK_FILE)), false)
  assert.equal(fs.existsSync(path.join(workspacePath, 'notes')), true)
})

test('数据库不可用时仍可打开工作区并给出原因', () => {
  const dbFactory = () => {
    const error = new Error('原生模块未构建')
    error.code = 'DB_UNAVAILABLE'
    throw error
  }
  const { service } = buildService({ dbFactory })
  const workspacePath = makeTempDir('pystudy-ws-')

  const status = service.open(workspacePath)

  assert.equal(status.accessible, true)
  assert.equal(status.dbReady, false)
  assert.equal(status.dbError?.code, 'DB_UNAVAILABLE')
  assert.equal(fs.existsSync(path.join(workspacePath, DATA_DIR, LOCK_FILE)), true)
  assert.equal(fs.existsSync(path.join(workspacePath, 'notes')), true)
})

test('恢复失败时给出错误码且不抛出', () => {
  const appDir = makeTempDir('pystudy-app-')
  const missing = path.join(os.tmpdir(), 'pystudy-gone-xyz')
  fs.mkdirSync(appDir, { recursive: true })
  fs.writeFileSync(path.join(appDir, 'config.json'), JSON.stringify({ lastWorkspace: missing }), 'utf8')

  const { service } = buildService({ appDir })
  const status = service.restore()

  assert.equal(status.accessible, false)
  assert.equal(status.error?.code, 'WORKSPACE_NOT_FOUND')
})

test('重复打开同一路径不重建数据库', () => {
  const { service, dbFactory } = buildService()
  const workspacePath = makeTempDir('pystudy-ws-')

  service.open(workspacePath)
  service.open(workspacePath)

  assert.equal(dbFactory.created.length, 1)
})
