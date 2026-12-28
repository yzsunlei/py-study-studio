import { BrowserWindow, app, dialog, ipcMain } from 'electron'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'
import { registerModelIpc } from './modelIpc.js'
import { registerExecIpc } from './execIpc.js'
import { registerProjectIpc } from './projectIpc.js'
import { registerIndexIpc } from './indexIpc.js'
import { registerArtifactIpc } from './artifactIpc.js'
import { registerNoteIpc } from './noteIpc.js'
import { registerKnowledgeIpc } from './knowledgeIpc.js'
import { registerPlanIpc } from './planIpc.js'
import { registerPracticeIpc } from './practiceIpc.js'
import { registerMaterialIpc } from './materialIpc.js'
import { registerCodeIpc } from './codeIpc.js'
import { registerMemoryIpc } from './memoryIpc.js'
import { registerReviewIpc } from './reviewIpc.js'
import { registerRunIpc } from './runIpc.js'

/**
 * 注册全部 IPC 通道（M0 只有应用信息与工作区域）
 * @param {{ services: any, logger: any }} context
 */
export function registerIpc({ services, logger }) {
  registerHandle(
    ipcMain,
    'app:info',
    () => ({
      name: 'PyStudy',
      fullName: 'AI 全栈学习工作台',
      version: app.getVersion(),
      platform: process.platform,
      isDev: !app.isPackaged,
    }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'app:reportError',
    (_event, payload) => {
      logger?.error('渲染进程异常', {
        message: payload?.message ?? '未知',
        stack: payload?.stack ?? null,
        source: payload?.source ?? null,
      })
      return true
    },
    { logger },
  )

  registerHandle(ipcMain, 'workspace:status', () => services.workspace.getStatus(), { logger })

  registerHandle(
    ipcMain,
    'workspace:choose',
    async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showOpenDialog(win, {
        title: '选择工作区目录',
        buttonLabel: '使用此目录',
        properties: ['openDirectory', 'createDirectory'],
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { cancelled: true }
      }
      return services.workspace.open(result.filePaths[0])
    },
    { logger },
  )

  registerHandle(
    ipcMain,
    'workspace:open',
    (_event, payload) => {
      const target = payload?.path
      if (typeof target !== 'string' || target.trim() === '') {
        throw new AppError(ErrorCodes.WORKSPACE_INVALID, '未提供工作区路径')
      }
      return services.workspace.open(target)
    },
    { logger },
  )

  registerHandle(ipcMain, 'workspace:forget', () => services.workspace.forget(), { logger })

  registerModelIpc({ services, logger })
  registerExecIpc({ services, logger })
  registerProjectIpc({ services, logger })
  registerIndexIpc({ services, logger })
  registerArtifactIpc({ services, logger })
  registerNoteIpc({ services, logger })
  registerKnowledgeIpc({ services, logger })
  registerPlanIpc({ services, logger })
  registerPracticeIpc({ services, logger })
  registerMaterialIpc({ services, logger })
  registerCodeIpc({ services, logger })
  registerMemoryIpc({ services, logger })
  registerReviewIpc({ services, logger })
  registerRunIpc({ services, logger })
}
