import { ipcMain } from 'electron'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'

/**
 * 学习产物通道（08）：列表、详情、验证、失败回灌与转 Markdown。
 * 验证过程复用执行层的审批与输出通道，不额外提供流式接口。
 * @param {{ services: any, logger: any }} context
 */
export function registerArtifactIpc({ services, logger }) {
  const artifacts = () => {
    if (!services?.artifact) throw new AppError(ErrorCodes.INTERNAL_ERROR, '产物服务未就绪')
    return services.artifact
  }

  registerHandle(
    ipcMain,
    'artifact:list',
    (_event, payload) =>
      artifacts().list({
        projectId: payload?.projectId ?? null,
        type: payload?.type ?? null,
        status: payload?.status ?? null,
        limit: payload?.limit ?? 100,
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'artifact:get',
    (_event, payload) => artifacts().get({ artifactId: payload?.artifactId }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'artifact:verify',
    (_event, payload) => artifacts().verify({ artifactId: payload?.artifactId }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'artifact:feedback',
    (_event, payload) => artifacts().feedback({ artifactId: payload?.artifactId }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'artifact:markdown',
    (_event, payload) => artifacts().markdown({ artifactId: payload?.artifactId }),
    { logger },
  )
}
