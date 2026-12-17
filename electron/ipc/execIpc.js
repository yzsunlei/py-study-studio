import { ipcMain } from 'electron'
import { registerHandle } from './handle.js'
import { AppError, ErrorCodes } from '../errors.js'

/**
 * 执行层通道：命令执行、审批回执、进程面板、日志与遗留清理。
 * @param {{ services: any, logger: any }} context
 */
export function registerExecIpc({ services, logger }) {
  const exec = () => {
    if (!services?.exec) throw new AppError(ErrorCodes.INTERNAL_ERROR, '执行服务未就绪')
    return services.exec
  }

  // rootPath 只允许主进程内部传入（克隆），渲染进程一律剥离，避免绕过路径守卫
  registerHandle(
    ipcMain,
    'exec:run',
    (_event, payload) => {
      const input = payload ?? {}
      return exec().run({
        command: input.command,
        cwd: input.cwd,
        projectId: input.projectId ?? null,
        runId: input.runId ?? null,
        viaPty: input.viaPty === true,
        port: input.port ?? null,
      })
    },
    { logger },
  )

  registerHandle(ipcMain, 'exec:list', (_event, payload) => exec().list(payload ?? {}), { logger })

  registerHandle(
    ipcMain,
    'exec:stop',
    (_event, payload) => {
      if (typeof payload?.processId !== 'string' || payload.processId === '') {
        throw new AppError(ErrorCodes.EXEC_NOT_FOUND, '未提供进程编号')
      }
      return exec().stop(payload.processId)
    },
    { logger },
  )

  registerHandle(ipcMain, 'exec:output', (_event, payload) => exec().output(payload?.processId), {
    logger,
  })

  registerHandle(ipcMain, 'exec:logs', (_event, payload) => exec().logs(payload ?? {}), { logger })

  registerHandle(ipcMain, 'exec:pending', () => exec().pendingApprovals(), { logger })

  registerHandle(ipcMain, 'exec:approve', (_event, payload) => exec().approve(payload ?? {}), {
    logger,
  })

  // 与 11.1 契约中的 run:approve 保持同一实现
  registerHandle(ipcMain, 'run:approve', (_event, payload) => exec().approve(payload ?? {}), {
    logger,
  })

  registerHandle(ipcMain, 'exec:orphans', () => exec().orphans(), { logger })

  registerHandle(ipcMain, 'exec:cleanup', (_event, payload) => exec().cleanup(payload ?? {}), {
    logger,
  })

  registerHandle(ipcMain, 'exec:portCheck', (_event, payload) => exec().checkPort(payload?.port), {
    logger,
  })

  registerHandle(ipcMain, 'exec:killPid', (_event, payload) => exec().stopPid(payload?.pid), {
    logger,
  })

  registerHandle(ipcMain, 'exec:ptyWrite', (_event, payload) => exec().ptyWrite(payload ?? {}), {
    logger,
  })

  registerHandle(ipcMain, 'exec:ptyResize', (_event, payload) => exec().ptyResize(payload ?? {}), {
    logger,
  })
}
