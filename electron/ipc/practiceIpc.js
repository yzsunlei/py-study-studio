import { ipcMain } from 'electron'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'

/**
 * 练习通道（12）：列表、生成、编辑、作答、历史与掌握度。
 * 判分与调度在主进程完成，渲染层只提交作答内容。
 */
export function registerPracticeIpc({ services, logger }) {
  const practice = () => {
    if (!services?.practice) throw new AppError(ErrorCodes.INTERNAL_ERROR, '练习服务未就绪')
    return services.practice
  }

  registerHandle(
    ipcMain,
    'practice:list',
    (_event, payload) =>
      practice().list({
        goalId: payload?.goalId ?? null,
        due: payload?.due === true,
        weak: payload?.weak === true,
        limit: payload?.limit ?? 100,
      }),
    { logger },
  )

  registerHandle(ipcMain, 'practice:get', (_event, payload) => practice().get(payload ?? {}), {
    logger,
  })

  registerHandle(ipcMain, 'practice:save', (_event, payload) => practice().save(payload ?? {}), {
    logger,
  })

  registerHandle(
    ipcMain,
    'practice:remove',
    (_event, payload) => practice().remove({ itemId: payload?.itemId }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'practice:generate',
    (_event, payload) =>
      practice().generate({
        goalId: payload?.goalId ?? null,
        projectId: payload?.projectId ?? null,
        count: payload?.count ?? 5,
        kinds: payload?.kinds ?? null,
      }),
    { logger },
  )

  registerHandle(ipcMain, 'practice:answer', (_event, payload) => practice().answer(payload ?? {}), {
    logger,
  })

  registerHandle(
    ipcMain,
    'practice:attempts',
    (_event, payload) => practice().attempts(payload ?? {}),
    { logger },
  )

  registerHandle(ipcMain, 'practice:stats', (_event, payload) => practice().stats(payload ?? {}), {
    logger,
  })
}
