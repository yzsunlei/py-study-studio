import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createProjectService } from '../electron/project/projectService.js'

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function realDir(dir) {
  return fs.realpathSync(dir)
}

function createFakeRepository() {
  const projects = new Map()
  let currentId = null

  return {
    projects,
    list() {
      return [...projects.values()].sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
    },
    get(id) {
      return projects.get(id) ?? null
    },
    getByRoot(rootPath) {
      return [...projects.values()].find((item) => item.rootPath === rootPath) ?? null
    },
    insert(project) {
      const record = { indexStatus: 'idle', createdAt: Date.now(), lastOpenedAt: null, ...project }
      projects.set(record.id, record)
      return record
    },
    setName(id, name) {
      const record = projects.get(id)
      if (record) record.name = name
    },
    setStack(id, stack) {
      const record = projects.get(id)
      if (record) record.stack = stack
    },
    setIndexStatus(id, status) {
      const record = projects.get(id)
      if (record) record.indexStatus = status
    },
    touch(id) {
      const record = projects.get(id)
      if (record) record.lastOpenedAt = Date.now()
    },
    remove(id) {
      projects.delete(id)
    },
    getCurrentProjectId() {
      return currentId
    },
    setCurrentProjectId(id) {
      currentId = id
    },
  }
}

function createFakeExec(overrides = {}) {
  const stopped = []
  return {
    stopped,
    list: () => [],
    stop: (id) => stopped.push(id),
    run: async () => ({ processId: 'proc-1', status: 'running' }),
    waitForExit: async () => ({ id: 'proc-1', status: 'done', exitCode: 0 }),
    logs: () => ({ lines: [] }),
    ...overrides,
  }
}

function buildService(overrides = {}) {
  const repository = overrides.repository ?? createFakeRepository()
  const exec = overrides.exec ?? createFakeExec()
  const homeDir = overrides.homeDir ?? makeTempDir('pystudy-home-')
  const workspacePath = overrides.workspacePath ?? null
  const service = createProjectService({
    getDatabase: overrides.getDatabase ?? (() => ({})),
    createRepository: () => repository,
    workspace: {
      getWorkspacePath: () => workspacePath,
      getStatus: () => ({ dbError: null }),
    },
    exec,
    homeDir,
  })
  return { service, repository, exec, homeDir }
}

function makeProjectDir(files = { 'main.py': 'print(1)' }) {
  const dir = makeTempDir('pystudy-proj-')
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content, 'utf8')
  }
  return dir
}

test('目录不存在、不是目录、系统目录与用户主目录都被拒绝', () => {
  const { service } = buildService()
  assert.throws(() => service.importProject({ path: path.join(os.tmpdir(), 'pystudy-nope-xyz') }), {
    code: 'PROJECT_NOT_FOUND',
  })
  assert.throws(() => service.importProject({}), { code: 'PROJECT_INVALID' })

  const file = path.join(makeTempDir('pystudy-file-'), 'a.txt')
  fs.writeFileSync(file, 'x', 'utf8')
  assert.throws(() => service.importProject({ path: file }), { code: 'PROJECT_NOT_DIRECTORY' })

  const root = path.parse(makeTempDir('pystudy-root-')).root
  assert.throws(() => service.importProject({ path: root }), { code: 'PROJECT_FORBIDDEN_DIR' })

  const home = makeTempDir('pystudy-home-')
  const withHome = buildService({ homeDir: home })
  assert.throws(() => withHome.service.importProject({ path: home }), {
    code: 'PROJECT_FORBIDDEN_DIR',
  })
})

test('工作区自身与其 .pystudy/ 及其父目录不可登记', () => {
  const parent = makeTempDir('pystudy-parent-')
  const workspacePath = path.join(parent, 'ws')
  fs.mkdirSync(path.join(workspacePath, '.pystudy'), { recursive: true })
  const { service } = buildService({ workspacePath })

  assert.throws(() => service.importProject({ path: workspacePath }), {
    code: 'PROJECT_WORKSPACE_INSIDE',
  })
  assert.throws(() => service.importProject({ path: path.join(workspacePath, '.pystudy') }), {
    code: 'PROJECT_WORKSPACE_INSIDE',
  })
  assert.throws(() => service.importProject({ path: parent }), {
    code: 'PROJECT_WORKSPACE_INSIDE',
  })
})

test('导入项目：登记、识别技术栈、置 pending 并切换为当前项目', () => {
  const dir = makeProjectDir({ 'main.py': 'print(1)', 'util.py': 'x' })
  const { service, repository } = buildService()

  const result = service.importProject({ path: dir })

  assert.equal(result.switched, false)
  assert.equal(result.project.name, path.basename(dir))
  assert.equal(result.project.rootPath, realDir(dir))
  assert.equal(result.project.indexStatus, 'pending')
  assert.equal(result.status.currentProjectId, result.project.id)
  assert.equal(result.status.current.rootPath, realDir(dir))
  assert.equal(service.getProjectRoot(), realDir(dir))
  assert.equal(repository.list().length, 1)
  assert.ok(result.project.stack.languages.some((item) => item.name === 'Python'))
})

test('同一真实路径重复导入只切换，不新建记录', () => {
  const dir = makeProjectDir()
  const { service, repository } = buildService()

  const first = service.importProject({ path: dir })
  const second = service.importProject({ path: dir })

  assert.equal(second.switched, true)
  assert.equal(second.project.id, first.project.id)
  assert.equal(repository.list().length, 1)
})

test('重命名校验空值并更新名称', () => {
  const dir = makeProjectDir()
  const { service } = buildService()
  const { project } = service.importProject({ path: dir })

  const renamed = service.rename({ projectId: project.id, name: '  我的练习  ' })
  assert.equal(renamed.project.name, '我的练习')
  assert.throws(() => service.rename({ projectId: project.id, name: '   ' }), {
    code: 'PROJECT_INVALID',
  })
  assert.throws(() => service.rename({ projectId: 'missing', name: 'x' }), {
    code: 'PROJECT_NOT_FOUND',
  })
})

test('移除项目只删记录，源目录内容不变', () => {
  const dir = makeProjectDir({ 'main.py': 'x', 'pkg/data.json': '{}' })
  const before = fs.readdirSync(dir).sort()
  const { service, repository } = buildService()
  const { project } = service.importProject({ path: dir })

  const result = service.remove({ projectId: project.id })

  assert.equal(result.removed, project.id)
  assert.equal(repository.list().length, 0)
  assert.equal(service.status().currentProjectId, null)
  assert.deepEqual(fs.readdirSync(dir).sort(), before)
  assert.equal(fs.readFileSync(path.join(dir, 'main.py'), 'utf8'), 'x')
})

test('存在运行中进程时移除需要一并停止', () => {
  const dir = makeProjectDir()
  const repository = createFakeRepository()
  const exec = createFakeExec({
    list: () => {
      const [project] = [...repository.projects.values()]
      return project ? [{ id: 'proc-1', projectId: project.id }] : []
    },
  })
  const { service } = buildService({ exec, repository })
  const { project } = service.importProject({ path: dir })

  assert.equal(service.status().current.runningCount, 1)
  assert.throws(() => service.remove({ projectId: project.id }), { code: 'PROJECT_HAS_RUNNING' })
  assert.equal(repository.list().length, 1)

  const result = service.remove({ projectId: project.id, stopProcesses: true })
  assert.equal(result.stopped, 1)
  assert.deepEqual(exec.stopped, ['proc-1'])
  assert.equal(repository.list().length, 0)
})

test('重启后恢复上次打开的项目', () => {
  const dir = makeProjectDir()
  const repository = createFakeRepository()
  const first = buildService({ repository }).service
  const { project } = first.importProject({ path: dir })

  const second = buildService({ repository }).service
  const restored = second.restore()

  assert.equal(restored.currentProjectId, project.id)
  assert.equal(restored.current.rootPath, realDir(dir))
  assert.equal(restored.error, null)
})

test('上次项目目录不可访问时回到列表并给出原因', () => {
  const dir = makeProjectDir()
  const repository = createFakeRepository()
  const first = buildService({ repository }).service
  first.importProject({ path: dir })
  fs.rmSync(dir, { recursive: true, force: true })

  const second = buildService({ repository }).service
  const restored = second.restore()

  assert.equal(restored.currentProjectId, null)
  assert.equal(restored.error?.code, 'PROJECT_NOT_FOUND')
  assert.equal(restored.projects.length, 1)
})

test('上次项目记录不存在时清空当前项目', () => {
  const repository = createFakeRepository()
  repository.setCurrentProjectId('ghost')
  const { service } = buildService({ repository })

  const restored = service.restore()

  assert.equal(restored.currentProjectId, null)
  assert.equal(restored.error?.code, 'PROJECT_NOT_FOUND')
  assert.equal(repository.getCurrentProjectId(), null)
})

test('数据库不可用时给出状态但不阻塞界面', () => {
  const { service, repository } = buildService({ getDatabase: () => null })
  const status = service.status()

  assert.equal(status.dbReady, false)
  assert.equal(status.projects.length, 0)
  assert.throws(() => service.importProject({ path: makeProjectDir() }), {
    code: 'DB_UNAVAILABLE',
  })
  assert.equal(repository.list().length, 0)
  assert.equal(service.getProjectRoot(), null)
})

test('重识别技术栈会读取新增文件', () => {
  const dir = makeProjectDir({ 'main.py': 'x' })
  const { service } = buildService()
  const { project } = service.importProject({ path: dir })
  assert.equal(project.stack.languages[0].name, 'Python')

  fs.writeFileSync(path.join(dir, 'index.js'), 'x', 'utf8')
  const refreshed = service.refreshStack(project.id)

  const names = refreshed.project.stack.languages.map((item) => item.name)
  assert.ok(names.includes('JavaScript'))
})

test('克隆校验地址与目标父目录', async () => {
  const { service } = buildService()

  await assert.rejects(service.cloneRepo({ url: 'file:///tmp/repo', parentDir: os.tmpdir() }), {
    code: 'PROJECT_CLONE_INVALID',
  })
  await assert.rejects(
    service.cloneRepo({ url: 'https://github.com/user/repo.git', parentDir: '' }),
    { code: 'PROJECT_CLONE_INVALID' },
  )
  await assert.rejects(
    service.cloneRepo({ url: 'https://github.com/user/repo.git', parentDir: path.join(os.tmpdir(), 'pystudy-nope-clone') }),
    { code: 'PROJECT_NOT_FOUND' },
  )
})

test('克隆成功后自动登记，失败不登记', async () => {
  const parent = makeTempDir('pystudy-clone-')
  const target = path.join(parent, 'cloned')
  fs.mkdirSync(target)

  const okExec = createFakeExec({
    run: async () => {
      fs.writeFileSync(path.join(target, 'main.py'), 'x', 'utf8')
      return { processId: 'proc-ok', status: 'running' }
    },
    waitForExit: async () => ({ id: 'proc-ok', status: 'done', exitCode: 0 }),
  })
  const ok = buildService({ exec: okExec })
  const result = await ok.service.cloneRepo({
    url: 'https://github.com/user/repo.git',
    parentDir: parent,
    name: 'cloned',
  })

  assert.equal(result.project.name, 'cloned')
  assert.equal(result.status.currentProjectId, result.project.id)
  assert.equal(ok.repository.list().length, 1)

  const failExec = createFakeExec({
    waitForExit: async () => ({ id: 'proc-bad', status: 'done', exitCode: 128 }),
    logs: () => ({ lines: [{ text: 'fatal: repository not found' }] }),
  })
  const fail = buildService({ exec: failExec })

  await assert.rejects(
    fail.service.cloneRepo({ url: 'git@github.com:user/missing.git', parentDir: parent, name: 'missing' }),
    { code: 'PROJECT_CLONE_FAILED' },
  )
  assert.equal(fail.repository.list().length, 0)
})

test('克隆被审批拒绝时抛出拒绝原因且不登记', async () => {
  const parent = makeTempDir('pystudy-clone-')
  const exec = createFakeExec({
    run: async () => ({
      processId: 'proc-denied',
      status: 'rejected',
      code: 'EXEC_APPROVAL_REJECTED',
      reasons: ['已拒绝执行'],
    }),
  })
  const { service, repository } = buildService({ exec })

  await assert.rejects(
    service.cloneRepo({ url: 'https://github.com/user/repo.git', parentDir: parent }),
    { code: 'EXEC_APPROVAL_REJECTED', message: '已拒绝执行' },
  )
  assert.equal(repository.list().length, 0)
})
