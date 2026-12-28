import { BrowserWindow, dialog, ipcMain } from 'electron'
import fs from 'node:fs'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'

/**
 * 复盘通道（11）：日报、周报、时间线与 Markdown 导出。
 * 报告内容由服务生成，文件写入统一走系统保存对话框。
 */
export function registerReviewIpc({ services, logger }) {
  const review = () => {
    if (!services?.review) throw new AppError(ErrorCodes.INTERNAL_ERROR, '复盘服务未就绪')
    return services.review
  }

  registerHandle(ipcMain, 'review:daily', (_event, payload) => review().daily(payload ?? {}), {
    logger,
  })

  registerHandle(ipcMain, 'review:weekly', (_event, payload) => review().weekly(payload ?? {}), {
    logger,
  })

  registerHandle(ipcMain, 'review:list', (_event, payload) => review().list(payload ?? {}), {
    logger,
  })

  registerHandle(ipcMain, 'review:get', (_event, payload) => review().get(payload ?? {}), {
    logger,
  })

  registerHandle(ipcMain, 'review:timeline', (_event, payload) => review().timeline(payload ?? {}), {
    logger,
  })

  registerHandle(
    ipcMain,
    'review:export',
    async (event, payload) => {
      const report = review().markdown({ reportId: payload?.reportId })
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showSaveDialog(win, {
        title: '导出学习报告',
        defaultPath: report.filename,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      })
      if (result.canceled || !result.filePath) return { cancelled: true }

      try {
        await fs.promises.writeFile(result.filePath, report.content, 'utf8')
      } catch (error) {
        throw new AppError(ErrorCodes.REVIEW_EXPORT_FAILED, `报告导出失败：${error.message}`)
      }
      return { path: result.filePath }
    },
    { logger },
  )
}
