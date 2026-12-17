import { BrowserWindow, dialog, ipcMain } from 'electron'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'

/**
 * 项目空间通道：导入、切换、重命名、移除、刷新与克隆。
 * @param {{ services: any, logger: any }} context
 */
export function registerProjectIpc({ services, logger }) {
  const projects = () => {
    if (!services?.project) throw new AppError(ErrorCodes.INTERNAL_ERROR, '项目服务未就绪')
    return services.project
  }

  registerHandle(ipcMain, 'project:status', () => projects().status(), { logger })

  registerHandle(
    ipcMain,
    'project:choose',
    async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showOpenDialog(win, {
        title: '选择项目目录',
        buttonLabel: '导入此项目',
        properties: ['openDirectory'],
      })
      if (result.canceled || result.filePaths.length === 0) return { cancelled: true }
      return projects().importProject({ path: result.filePaths[0] })
    },
    { logger },
  )

  registerHandle(
    ipcMain,
    'project:import',
    (_event, payload) => projects().importProject({ path: payload?.path, name: payload?.name }),
    { logger },
  )

  registerHandle(ipcMain, 'project:open', (_event, payload) => projects().open(payload?.projectId), {
    logger,
  })

  registerHandle(
    ipcMain,
    'project:rename',
    (_event, payload) =>
      projects().rename({ projectId: payload?.projectId, name: payload?.name }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'project:remove',
    (_event, payload) => {
      if (typeof payload?.projectId !== 'string' || payload.projectId === '') {
        throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '未提供项目编号')
      }
      return projects().remove({
        projectId: payload.projectId,
        stopProcesses: payload.stopProcesses === true,
      })
    },
    { logger },
  )

  registerHandle(
    ipcMain,
    'project:refreshStack',
    (_event, payload) => projects().refreshStack(payload?.projectId),
    { logger },
  )

  registerHandle(
    ipcMain,
    'project:chooseCloneParent',
    async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showOpenDialog(win, {
        title: '选择克隆目标目录',
        buttonLabel: '克隆到此处',
        properties: ['openDirectory', 'createDirectory'],
      })
      if (result.canceled || result.filePaths.length === 0) return { cancelled: true }
      return { cancelled: false, path: result.filePaths[0] }
    },
    { logger },
  )

  registerHandle(
    ipcMain,
    'project:clone',
    (_event, payload) =>
      projects().cloneRepo({
        url: payload?.url,
        parentDir: payload?.parentDir,
        name: payload?.name,
      }),
    { logger },
  )
}
