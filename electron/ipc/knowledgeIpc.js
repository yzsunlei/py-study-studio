import { ipcMain } from 'electron'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'

/**
 * 知识页通道（09）：页面 CRUD、来源与提案审批。
 * Agent 没有直接改写页面的通道，只有 kb:proposals 里的提案可供人工处理。
 * @param {{ services: any, logger: any }} context
 */
export function registerKnowledgeIpc({ services, logger }) {
  const knowledge = () => {
    if (!services?.knowledge) throw new AppError(ErrorCodes.INTERNAL_ERROR, '知识页服务未就绪')
    return services.knowledge
  }

  registerHandle(
    ipcMain,
    'kb:list',
    (_event, payload) => knowledge().listPages({ query: payload?.query ?? null }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'kb:get',
    (_event, payload) => knowledge().getPage({ pageId: payload?.pageId }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'kb:create',
    (_event, payload) =>
      knowledge().createPage({
        title: payload?.title,
        content: payload?.content,
        sources: payload?.sources ?? [],
        projectId: payload?.projectId ?? null,
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'kb:update',
    (_event, payload) =>
      knowledge().updatePage({
        pageId: payload?.pageId,
        title: payload?.title,
        content: payload?.content,
        sources: payload?.sources,
        projectId: payload?.projectId ?? null,
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'kb:sources',
    (_event, payload) => knowledge().getPage({ pageId: payload?.pageId }).sources,
    { logger },
  )

  registerHandle(
    ipcMain,
    'kb:proposals',
    (_event, payload) =>
      knowledge().listProposals({
        pageId: payload?.pageId ?? null,
        status: payload?.status ?? null,
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'kb:apply',
    (_event, payload) =>
      knowledge().apply({ proposalId: payload?.proposalId, projectId: payload?.projectId ?? null }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'kb:reject',
    (_event, payload) =>
      knowledge().reject({ proposalId: payload?.proposalId, reason: payload?.reason }),
    { logger },
  )
}
