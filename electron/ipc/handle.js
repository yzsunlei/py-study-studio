import { AppError, ErrorCodes } from '../errors.js'

/**
 * 统一注册 IPC 请求处理器：成功返回 { ok:true, data }，异常返回 { ok:false, error }。
 * 渲染进程任何能力调用都必须经过这里，避免裸抛异常导致页面白屏。
 *
 * @param {import('electron').IpcMain} ipcMain
 * @param {string} channel
 * @param {(event: import('electron').IpcMainInvokeEvent, ...args: any[]) => unknown} fn
 * @param {{ logger?: { error: Function } }} [options]
 */
export function registerHandle(ipcMain, channel, fn, options = {}) {
  const { logger } = options
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const data = await fn(event, ...args)
      return { ok: true, data: data === undefined ? null : data }
    } catch (error) {
      const isAppError = error instanceof AppError
      const code = isAppError ? error.code : ErrorCodes.INTERNAL_ERROR
      const message = error?.message ?? '未知错误'

      if (code !== ErrorCodes.OPERATION_CANCELLED) {
        logger?.error(`IPC 处理失败：${channel}`, { code, message })
      }

      return { ok: false, error: { code, message } }
    }
  })
}

/**
 * 事件广播：只发给未销毁的窗口
 * @param {import('electron').BrowserWindow[]} windows
 * @param {string} channel
 * @param {unknown} payload
 */
export function broadcast(windows, channel, payload) {
  for (const win of windows) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
}
