import { BrowserWindow, dialog, ipcMain } from 'electron'
import { AppError, ErrorCodes } from '../errors.js'
import { registerHandle } from './handle.js'

function parentWindow(event) {
  return BrowserWindow.fromWebContents(event.sender)
}

/**
 * 笔记通道（09）：CRUD、目录、检索、会话/产物生成与导出。
 * 导出必须走系统对话框，写入位置由用户选择。
 * @param {{ services: any, logger: any }} context
 */
export function registerNoteIpc({ services, logger }) {
  const notes = () => {
    if (!services?.note) throw new AppError(ErrorCodes.INTERNAL_ERROR, '笔记服务未就绪')
    return services.note
  }

  registerHandle(
    ipcMain,
    'note:list',
    (_event, payload) =>
      notes().list({ folder: payload?.folder ?? null, query: payload?.query ?? null }),
    { logger },
  )

  registerHandle(ipcMain, 'note:get', (_event, payload) => notes().get({ noteId: payload?.noteId }), {
    logger,
  })

  registerHandle(
    ipcMain,
    'note:save',
    (_event, payload) =>
      notes().save({
        noteId: payload?.noteId ?? null,
        title: payload?.title,
        content: payload?.content,
        folder: payload?.folder,
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'note:delete',
    (_event, payload) => notes().remove({ noteId: payload?.noteId }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'note:createFolder',
    (_event, payload) => notes().createFolder({ path: payload?.path }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'note:renameFolder',
    (_event, payload) => notes().renameFolder({ from: payload?.from, to: payload?.to }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'note:move',
    (_event, payload) => notes().move({ noteId: payload?.noteId, folder: payload?.folder }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'note:generateFromSession',
    (_event, payload) =>
      notes().generateFromSession({
        sessionId: payload?.sessionId,
        runId: payload?.runId ?? null,
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'note:generateFromArtifact',
    (_event, payload) => notes().generateFromArtifact({ artifactId: payload?.artifactId }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'note:exportOne',
    (event, payload) =>
      notes().exportOne({
        noteId: payload?.noteId,
        saveFile: async (options) => {
          const result = await dialog.showSaveDialog(parentWindow(event), options)
          return result?.canceled || !result?.filePath ? null : result.filePath
        },
      }),
    { logger },
  )

  registerHandle(
    ipcMain,
    'note:exportAll',
    (event) =>
      notes().exportAll({
        pickDirectory: async (options) => {
          const result = await dialog.showOpenDialog(parentWindow(event), {
            ...options,
            properties: ['openDirectory', 'createDirectory'],
          })
          return result?.canceled || !result?.filePaths?.length ? null : result.filePaths[0]
        },
      }),
    { logger },
  )
}
