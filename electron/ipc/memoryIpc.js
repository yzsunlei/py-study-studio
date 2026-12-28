import { BrowserWindow, dialog, ipcMain } from 'electron'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'

/**
 * 画像、记忆、用量与平台通道（14）。
 * 备份 / 恢复走系统对话框；恢复写入 .restore 文件，重启后生效。
 */
export function registerMemoryIpc({ services, logger }) {
  const memory = () => {
    if (!services?.memory) throw new AppError(ErrorCodes.INTERNAL_ERROR, '记忆服务未就绪')
    return services.memory
  }
  const profile = () => {
    if (!services?.profile) throw new AppError(ErrorCodes.INTERNAL_ERROR, '画像服务未就绪')
    return services.profile
  }
  const usage = () => {
    if (!services?.usage) throw new AppError(ErrorCodes.INTERNAL_ERROR, '用量服务未就绪')
    return services.usage
  }
  const platform = () => {
    if (!services?.platform) throw new AppError(ErrorCodes.INTERNAL_ERROR, '平台服务未就绪')
    return services.platform
  }

  registerHandle(ipcMain, 'memory:list', (_event, payload) => memory().list(payload ?? {}), {
    logger,
  })
  registerHandle(ipcMain, 'memory:save', (_event, payload) => memory().save(payload ?? {}), {
    logger,
  })
  registerHandle(
    ipcMain,
    'memory:remove',
    (_event, payload) => memory().remove({ memoryId: payload?.memoryId }),
    { logger },
  )
  registerHandle(ipcMain, 'memory:clear', () => memory().clear(), { logger })

  registerHandle(ipcMain, 'profile:get', () => profile().get(), { logger })
  registerHandle(ipcMain, 'profile:set', (_event, payload) => profile().set(payload ?? {}), {
    logger,
  })
  registerHandle(
    ipcMain,
    'profile:remove',
    (_event, payload) => profile().remove({ key: payload?.key }),
    { logger },
  )

  registerHandle(ipcMain, 'usage:summary', (_event, payload) => usage().summary(payload ?? {}), {
    logger,
  })
  registerHandle(ipcMain, 'usage:record', (_event, payload) => usage().record(payload ?? {}), {
    logger,
  })
  registerHandle(
    ipcMain,
    'usage:setBudget',
    (_event, payload) => usage().setBudget({ limitMicro: payload?.limitMicro }),
    { logger },
  )
  registerHandle(ipcMain, 'usage:check', () => usage().check(), { logger })

  registerHandle(
    ipcMain,
    'app:backup',
    async (event, payload) => {
      let dir = payload?.dir ?? null
      if (payload?.pick === true) {
        const win = BrowserWindow.fromWebContents(event.sender)
        const result = await dialog.showOpenDialog(win, {
          title: '选择备份目录',
          properties: ['openDirectory', 'createDirectory'],
        })
        if (result.canceled || result.filePaths.length === 0) return { cancelled: true }
        dir = result.filePaths[0]
      }
      return platform().backup({ dir })
    },
    { logger },
  )

  registerHandle(
    ipcMain,
    'app:restore',
    async (event, payload) => {
      let filePath = payload?.path ?? null
      if (payload?.pick === true) {
        const win = BrowserWindow.fromWebContents(event.sender)
        const result = await dialog.showOpenDialog(win, {
          title: '选择备份文件',
          properties: ['openFile'],
          filters: [{ name: 'SQLite 备份', extensions: ['db', 'sqlite', 'bak'] }],
        })
        if (result.canceled || result.filePaths.length === 0) return { cancelled: true }
        filePath = result.filePaths[0]
      }
      return platform().restore({ path: filePath })
    },
    { logger },
  )

  registerHandle(ipcMain, 'app:checkUpdate', () => platform().checkUpdate(), { logger })
}
