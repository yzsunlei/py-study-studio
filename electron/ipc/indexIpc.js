import { ipcMain } from 'electron'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'

/**
 * 代码索引与检索通道（06）：状态、检索、符号定位与重建。
 * 进度走事件 `index:progress`，不占用请求通道。
 * @param {{ services: any, logger: any }} context
 */
export function registerIndexIpc({ services, logger }) {
  const index = () => {
    if (!services?.index) throw new AppError(ErrorCodes.INTERNAL_ERROR, '索引服务未就绪')
    return services.index
  }

  registerHandle(
    ipcMain,
    'index:status',
    (_event, payload) => index().status({ projectId: payload?.projectId ?? null }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'index:search',
    (_event, payload) => {
      const query = typeof payload?.query === 'string' ? payload.query : ''
      if (query.trim() === '') {
        throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, '请输入检索关键词')
      }
      return index().search({
        projectId: payload?.projectId ?? null,
        query,
        path: payload?.path ?? null,
        lang: payload?.lang ?? null,
        limit: payload?.limit,
      })
    },
    { logger },
  )

  registerHandle(
    ipcMain,
    'index:symbol',
    (_event, payload) => {
      const name = typeof payload?.name === 'string' ? payload.name.trim() : ''
      if (name === '') throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, '请提供符号名')
      return index().lookupSymbol({
        projectId: payload?.projectId ?? null,
        name,
        path: payload?.path ?? null,
        lang: payload?.lang ?? null,
        limit: payload?.limit,
      })
    },
    { logger },
  )

  registerHandle(
    ipcMain,
    'project:reindex',
    (_event, payload) => {
      if (typeof payload?.projectId !== 'string' || payload.projectId === '') {
        throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '未提供项目编号')
      }
      return index().reindex({ projectId: payload.projectId })
    },
    { logger },
  )
}
