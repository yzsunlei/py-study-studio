import { ipcMain } from 'electron'
import { registerHandle } from './handle.js'

/**
 * 模型配置通道：读取、保存、删除、场景默认与连通性测试。
 * @param {{ services: any, logger: any }} context
 */
export function registerModelIpc({ services, logger }) {
  registerHandle(ipcMain, 'model:list', () => services.model.list(), { logger })

  registerHandle(ipcMain, 'model:save', (_event, payload) => services.model.save(payload ?? {}), {
    logger,
  })

  registerHandle(ipcMain, 'model:remove', (_event, payload) => services.model.remove(payload?.id), {
    logger,
  })

  registerHandle(
    ipcMain,
    'model:setDefault',
    (_event, payload) => services.model.setDefault(payload ?? {}),
    { logger },
  )

  registerHandle(ipcMain, 'model:test', (_event, payload) => services.model.test(payload ?? {}), {
    logger,
  })
}
