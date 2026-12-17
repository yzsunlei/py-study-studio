import { BrowserWindow, app, net, safeStorage, shell } from 'electron'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { createLogger } from './logger.js'
import { createLifecycle } from './lifecycle.js'
import { createWorkspaceService } from './workspace/workspaceService.js'
import { openDatabase } from './db/database.js'
import { registerIpc } from './ipc/index.js'
import { createServices } from './services.js'
import { createSecretStore } from './model/secretStore.js'
import { createModelProviderService } from './model/providerService.js'
import { createPathGuard } from './guard/pathGuard.js'
import { createExecService } from './exec/execService.js'
import { createProjectService } from './project/projectService.js'
import { createIndexService } from './index/indexService.js'
import { createArtifactService } from './artifact/artifactService.js'
import { createNoteService } from './note/noteService.js'
import { createKnowledgeService } from './knowledge/knowledgeService.js'
import { createWorkbenchService } from './workbench/workbenchService.js'
import { broadcast } from './ipc/handle.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const isSmoke = process.argv.includes('--smoke')
const devServerUrl = process.env.VITE_DEV_SERVER_URL || null

app.setName('PyStudy')

/** @type {BrowserWindow|null} */
let mainWindow = null
/** @type {ReturnType<typeof createServices>|null} */
let services = null
let cleanupStarted = false
let smokeTimer = null

const hasLock = app.requestSingleInstanceLock()

if (!hasLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

  app.on('before-quit', handleBeforeQuit)

  app
    .whenReady()
    .then(bootstrap)
    .catch((error) => {
      // 启动失败时兜底退出，避免留下无窗口进程
      console.error('[PyStudy] 启动失败', error)
      app.exit(1)
    })
}

/**
 * 启动装配顺序固定：工作区 → 数据库 → 服务 → IPC → 窗口。
 * 业务逻辑不写在这里。
 */
async function bootstrap() {
  const userData = app.getPath('userData')
  const bootstrapLogDir = path.join(userData, 'logs')

  const logger = createLogger({ dir: bootstrapLogDir, homeDir: os.homedir() })
  logger.cleanup()

  const lifecycle = createLifecycle({ logger })

  const workspace = createWorkspaceService({
    appDir: userData,
    bootstrapLogDir,
    dbFactory: openDatabase,
    logger,
    homeDir: os.homedir(),
    forbiddenRoots: [app.getAppPath()],
  })

  // 恢复失败不阻塞启动，原因通过 workspace:status 交给渲染层提示
  workspace.restore()

  // 密钥密文放在 userData/secrets，与工作区数据库分离
  const secretStore = createSecretStore({
    file: path.join(userData, 'secrets', 'model-secrets.json'),
    safeStorage,
    logger,
  })

  const model = createModelProviderService({
    getDatabase: () => workspace.getDatabase(),
    secretStore,
    logger,
    isOnline: () => net.isOnline(),
  })

  // 03 路径守卫与 04 执行层都通过同一函数取项目根；05 装配后由项目服务决定
  let projectService = null
  /** @type {ReturnType<typeof createIndexService>|null} */
  let indexService = null
  /** @type {ReturnType<typeof createArtifactService>|null} */
  let artifactService = null
  const resolveProjectRoot = (projectId) => projectService?.getProjectRoot(projectId ?? null) ?? null

  const guard = createPathGuard({ getProjectRoot: resolveProjectRoot, logger })

  const exec = createExecService({
    logger,
    lifecycle,
    workspace,
    guard,
    getProjectRoot: resolveProjectRoot,
    emit: (channel, payload) => broadcast(BrowserWindow.getAllWindows(), channel, payload),
  })

  projectService = createProjectService({
    getDatabase: () => workspace.getDatabase(),
    workspace,
    exec,
    logger,
    homeDir: os.homedir(),
    onIndexRequest: (projectId, reason) => indexService?.schedule({ projectId, reason }),
    onProjectRemoved: (projectId) => {
      indexService?.forgetProject(projectId)
      artifactService?.forgetProject(projectId)
    },
  })

  // 恢复失败不阻塞启动：原因通过 project:status 交给渲染层提示
  const projectStatus = projectService.restore()
  if (projectStatus.error) logger.warn('项目恢复失败', projectStatus.error)

  indexService = createIndexService({
    getDatabase: () => workspace.getDatabase(),
    logger,
    project: projectService,
    emit: (channel, payload) => broadcast(BrowserWindow.getAllWindows(), channel, payload),
  })
  lifecycle.onCleanup(() => indexService?.dispose(), 'index-service')

  artifactService = createArtifactService({
    getDatabase: () => workspace.getDatabase(),
    project: projectService,
    guard,
    exec,
    logger,
  })
  lifecycle.onCleanup(() => artifactService?.dispose(), 'artifact-service')

  const noteService = createNoteService({
    getDatabase: () => workspace.getDatabase(),
    artifacts: artifactService,
    logger,
  })

  // 知识页来源校验同时依赖笔记与产物，必须先于工作台装配
  const knowledgeService = createKnowledgeService({
    getDatabase: () => workspace.getDatabase(),
    project: projectService,
    notes: noteService,
    artifacts: artifactService,
    logger,
  })

  // 启动时补建未就绪的索引（pending/idle/failed），避免用户每次都要手动点重建
  const restoredProject = projectStatus.current ?? null
  if (restoredProject && restoredProject.indexStatus !== 'ready') {
    try {
      indexService.schedule({ projectId: restoredProject.id, reason: 'restore' })
    } catch (error) {
      logger.warn('启动索引排队失败', { message: error?.message })
    }
  }

  services = createServices({
    logger,
    lifecycle,
    workspace,
    model,
    guard,
    exec,
    project: projectService,
    index: indexService,
    artifact: artifactService,
    note: noteService,
    knowledge: knowledgeService,
    workbench: createWorkbenchService({
      getDatabase: () => workspace.getDatabase(),
      logger,
      lifecycle,
      model,
      exec,
      guard,
      project: projectService,
      search: indexService,
      artifacts: artifactService,
      notes: noteService,
      knowledge: knowledgeService,
      isOnline: () => net.isOnline(),
      emit: (channel, payload) => broadcast(BrowserWindow.getAllWindows(), channel, payload),
    }),
  })
  registerIpc({ services, logger })

  // 异常退出后遗留的进程记录在启动时统一标记，交给渲染层提示清理
  const orphans = exec.markOrphaned()
  if (orphans.count > 0) {
    logger.warn('存在上次会话遗留进程', { count: orphans.count })
  }

  createWindow()

  logger.info('应用已启动', {
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    workspace: workspace.getStatus().accessible ? '已恢复' : '未选择',
  })
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: 'PyStudy',
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })

  // 外链一律交给系统浏览器，禁止在应用内打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowed = devServerUrl ? url.startsWith(devServerUrl) : url.startsWith('file://')
    if (!allowed) event.preventDefault()
  })

  if (isSmoke) {
    smokeTimer = setTimeout(() => {
      services?.logger.error('SMOKE_TIMEOUT', { stage: 'did-finish-load' })
      app.exit(2)
    }, 25000)

    mainWindow.webContents.once('did-finish-load', () => {
      clearTimeout(smokeTimer)
      console.log('SMOKE_OK')
      setTimeout(() => app.quit(), 500)
    })
  }

  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

async function handleBeforeQuit(event) {
  if (cleanupStarted) return
  event.preventDefault()
  cleanupStarted = true

  try {
    await services?.lifecycle.runCleanup('quit')
    services?.workspace.endSession()
  } catch (error) {
    services?.logger.error('退出清理失败', { message: error?.message })
  }

  app.exit(0)
}
