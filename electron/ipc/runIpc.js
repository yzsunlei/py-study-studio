import { ipcMain } from 'electron'
import { registerHandle } from './handle.js'
import { AppError, ErrorCodes } from '../errors.js'

/**
 * 对话工作台通道：会话、运行、可见工具与引用跳转所需的只读文件访问。
 * 运行过程不在这里推送，统一走 `run:chunk` 事件流。
 * @param {{ services: any, logger: any }} context
 */
export function registerRunIpc({ services, logger }) {
  const workbench = () => {
    if (!services?.workbench) throw new AppError(ErrorCodes.INTERNAL_ERROR, '工作台服务未就绪')
    return services.workbench
  }

  registerHandle(
    ipcMain,
    'session:create',
    (_event, payload) =>
      workbench().createSession({
        projectId: payload?.projectId ?? null,
        scenario: payload?.scenario,
        title: payload?.title,
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'session:list',
    (_event, payload) => workbench().listSessions({ projectId: payload?.projectId ?? null }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'session:get',
    (_event, payload) =>
      workbench().getSession({
        sessionId: payload?.sessionId,
        limit: payload?.limit ?? 200,
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'session:rename',
    (_event, payload) =>
      workbench().renameSession({
        sessionId: payload?.sessionId,
        title: payload?.title,
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'run:tools',
    (_event, payload) =>
      workbench().toolsPreview({
        projectId: payload?.projectId ?? null,
        scenario: payload?.scenario,
        permissions: payload?.permissions ?? {},
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'run:start',
    (_event, payload) =>
      workbench().startRun({
        sessionId: payload?.sessionId ?? null,
        input: payload?.input,
        projectId: payload?.projectId ?? null,
        scenario: payload?.scenario,
        permissions: payload?.permissions ?? {},
        context: payload?.context ?? {},
        budget: payload?.budget ?? {},
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'run:cancel',
    (_event, payload) => {
      if (typeof payload?.runId !== 'string' || payload.runId === '') {
        throw new AppError(ErrorCodes.RUN_NOT_FOUND, '未提供运行编号')
      }
      return workbench().cancelRun(payload.runId)
    },
    { logger },
  )

  registerHandle(
    ipcMain,
    'fs:read',
    (_event, payload) =>
      workbench().readFileForView({
        projectId: payload?.projectId ?? null,
        path: payload?.path,
      }),
    { logger },
  )
}
