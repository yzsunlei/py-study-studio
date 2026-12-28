import { ipcMain } from 'electron'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'

/**
 * 学习计划通道（11）：目标、任务、看板、草案生成与确认。
 * 生成与确认分两步，确认前不写库。
 */
export function registerPlanIpc({ services, logger }) {
  const plan = () => {
    if (!services?.plan) throw new AppError(ErrorCodes.INTERNAL_ERROR, '计划服务未就绪')
    return services.plan
  }

  registerHandle(ipcMain, 'plan:goals', () => plan().listGoals(), { logger })

  registerHandle(ipcMain, 'plan:goalSave', (_event, payload) => plan().saveGoal(payload ?? {}), {
    logger,
  })

  registerHandle(
    ipcMain,
    'plan:goalDelete',
    (_event, payload) =>
      plan().removeGoal({ goalId: payload?.goalId, keepTasks: payload?.keepTasks === true }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'plan:tasks',
    (_event, payload) =>
      plan().listTasks({
        goalId: payload?.goalId ?? null,
        status: payload?.status ?? null,
        from: payload?.from ?? null,
        to: payload?.to ?? null,
      }),
    { logger },
  )

  registerHandle(ipcMain, 'plan:taskSave', (_event, payload) => plan().saveTask(payload ?? {}), {
    logger,
  })

  registerHandle(
    ipcMain,
    'plan:taskDelete',
    (_event, payload) => plan().removeTask({ taskId: payload?.taskId }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'plan:board',
    (_event, payload) => plan().board({ from: payload?.from, to: payload?.to }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'plan:generate',
    (_event, payload) => plan().generate({ goalId: payload?.goalId }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'plan:confirm',
    (_event, payload) => plan().confirm({ goalId: payload?.goalId, tasks: payload?.tasks }),
    { logger },
  )
}
