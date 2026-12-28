import { BrowserWindow, dialog, ipcMain } from 'electron'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'

/**
 * 资料通道（13）：导入（可选文件选择）、列表、块、删除、嵌入与状态。
 * 混合检索也在这里注册，供工作台与代码浏览共用。
 */
export function registerMaterialIpc({ services, logger }) {
  const material = () => {
    if (!services?.material) throw new AppError(ErrorCodes.INTERNAL_ERROR, '资料服务未就绪')
    return services.material
  }

  registerHandle(ipcMain, 'material:list', (_event, payload) => material().list(payload ?? {}), {
    logger,
  })

  registerHandle(
    ipcMain,
    'material:import',
    async (event, payload) => {
      let filePath = payload?.path ?? null
      if (payload?.pick === true) {
        const win = BrowserWindow.fromWebContents(event.sender)
        const result = await dialog.showOpenDialog(win, {
          title: '选择资料文件',
          properties: ['openFile'],
          filters: [
            { name: '资料文件', extensions: ['pdf', 'md', 'markdown', 'txt', 'srt', 'vtt'] },
            { name: '全部文件', extensions: ['*'] },
          ],
        })
        if (result.canceled || result.filePaths.length === 0) return { cancelled: true }
        filePath = result.filePaths[0]
      }
      return material().import({
        path: filePath,
        url: payload?.url ?? null,
        projectId: payload?.projectId ?? null,
      })
    },
    { logger },
  )

  registerHandle(ipcMain, 'material:chunks', (_event, payload) => material().chunks(payload ?? {}), {
    logger,
  })

  registerHandle(
    ipcMain,
    'material:remove',
    (_event, payload) => material().remove({ materialId: payload?.materialId }),
    { logger },
  )

  registerHandle(ipcMain, 'material:status', () => material().status(), { logger })

  registerHandle(
    ipcMain,
    'material:embed',
    (_event, payload) => material().embedPending(payload?.limit ?? 32),
    { logger },
  )

  registerHandle(
    ipcMain,
    'search:hybrid',
    (_event, payload) => {
      if (!services?.search) throw new AppError(ErrorCodes.INTERNAL_ERROR, '检索服务未就绪')
      return services.search.search({
        projectId: payload?.projectId ?? null,
        query: payload?.query ?? '',
        kinds: payload?.kinds ?? null,
        limit: payload?.limit ?? 10,
      })
    },
    { logger },
  )
}
