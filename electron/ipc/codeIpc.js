import { ipcMain } from 'electron'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'

/**
 * 代码浏览通道（13）：文件树、只读读取、符号与引用关系。
 */
export function registerCodeIpc({ services, logger }) {
  const code = () => {
    if (!services?.code) throw new AppError(ErrorCodes.INTERNAL_ERROR, '代码浏览服务未就绪')
    return services.code
  }

  registerHandle(
    ipcMain,
    'code:tree',
    (_event, payload) => code().tree({ projectId: payload?.projectId ?? null, dir: payload?.dir ?? '' }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'code:read',
    (_event, payload) => code().read({ projectId: payload?.projectId ?? null, path: payload?.path }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'code:symbols',
    (_event, payload) => code().symbols({ projectId: payload?.projectId ?? null, path: payload?.path }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'code:callers',
    (_event, payload) =>
      code().callers({
        projectId: payload?.projectId ?? null,
        path: payload?.path ?? null,
        symbol: payload?.symbol ?? null,
      }),
    { logger },
  )
}
