/**
 * 笔记服务：Markdown 增删改查、目录树、关键词检索、会话/产物转笔记与导出。
 *
 * 笔记由人主导：Agent 只能通过 note_write 新增或覆盖「自己写的」笔记，
 * 知识页则必须走提案（见 knowledge 模块）。
 */

import fsDefault from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { createNoteRepository } from './repository.js'
import { createWorkbenchRepository } from '../workbench/sessionRepository.js'
import { tokenizeQuery } from '../search/tokenizer.js'

const MAX_NOTE_CONTENT = 200_000
const SNIPPET_RADIUS = 60
const SESSION_FOLDER = '会话笔记'
const ARTIFACT_FOLDER = '产物笔记'

const UNSAFE_FILENAME = /[\\/:*?"<>|]/g

function pad(value) {
  return String(value).padStart(2, '0')
}

/**
 * 默认导出文件名：标题 + 时间戳
 * @param {string} title
 * @param {number} at
 */
export function defaultFileName(title, at = Date.now()) {
  const date = new Date(at)
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  const safe = String(title ?? '')
    .replace(UNSAFE_FILENAME, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  return `${safe === '' ? '笔记' : safe}-${stamp}.md`
}

/**
 * 目录归一化：统一 / 分隔、去掉首尾斜杠；拒绝绝对路径与 ..
 * @param {unknown} value
 */
export function normalizeFolder(value) {
  const raw = String(value ?? '').trim()
  if (raw === '') return ''
  const unified = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (path.isAbsolute(unified) || /^[a-zA-Z]:/.test(unified)) {
    throw new AppError(ErrorCodes.NOTE_INVALID, '笔记目录必须是相对路径')
  }
  const segments = unified.split('/').filter(Boolean)
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new AppError(ErrorCodes.NOTE_INVALID, '笔记目录不能包含 .. 或 .')
  }
  return segments.join('/')
}

function normalizeTitle(value) {
  const title = String(value ?? '').trim()
  if (title === '') throw new AppError(ErrorCodes.NOTE_INVALID, '笔记标题不能为空')
  return title.slice(0, 200)
}

function normalizeContent(value) {
  const text = typeof value === 'string' ? value : ''
  return text.length > MAX_NOTE_CONTENT ? text.slice(0, MAX_NOTE_CONTENT) : text
}

function slim(note) {
  return {
    id: note.id,
    title: note.title,
    folder: note.folder,
    sourceKind: note.sourceKind,
    sourceRef: note.sourceRef,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  }
}

function firstIndexOf(text, needle) {
  if (!needle) return -1
  return text.toLowerCase().indexOf(needle.toLowerCase())
}

function buildSnippet(note, tokens, rawQuery) {
  const content = note.content ?? ''
  const candidates = [rawQuery, ...tokens].filter(Boolean)
  let index = -1
  let matched = ''
  for (const candidate of candidates) {
    index = firstIndexOf(content, candidate)
    if (index >= 0) {
      matched = candidate
      break
    }
  }
  if (index < 0) return ''

  const start = Math.max(0, index - SNIPPET_RADIUS)
  const end = Math.min(content.length, index + matched.length + SNIPPET_RADIUS)
  const text = content.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${text}${end < content.length ? '…' : ''}`
}

function matchedTerms(note, tokens) {
  const haystack = `${note.title}\n${note.content ?? ''}`.toLowerCase()
  return tokens.filter((token) => haystack.includes(token.toLowerCase()))
}

function uniquePath(directory, fileName, fs) {
  const ext = path.extname(fileName)
  const stem = fileName.slice(0, fileName.length - ext.length)
  let candidate = path.join(directory, fileName)
  let counter = 1
  while (fs.existsSync(candidate)) {
    candidate = path.join(directory, `${stem}(${counter})${ext}`)
    counter += 1
  }
  return candidate
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   project?: any,
 *   artifacts?: any,
 *   logger?: any,
 *   fs?: typeof fsDefault,
 *   now?: () => number,
 *   dialogs?: { saveFile?: Function, pickDirectory?: Function }|null,
 *   createRepository?: (db: any) => any,
 *   createSessionRepository?: (db: any) => any,
 * }} options
 */
export function createNoteService(options) {
  const {
    getDatabase,
    logger = null,
    fs = fsDefault,
    now = () => Date.now(),
    dialogs = null,
    createRepository = (db) => createNoteRepository(db),
    createSessionRepository = (db) => createWorkbenchRepository(db),
    artifacts = null,
  } = options

  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '笔记服务缺少数据库入口')

  let repository = null
  let repositoryDb = null
  let sessionRepository = null
  let sessionRepositoryDb = null

  function repo() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法读写笔记')
    if (!repository || repositoryDb !== db) {
      repository = createRepository(db)
      repositoryDb = db
    }
    return repository
  }

  function sessionRepo() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法读取会话')
    if (!sessionRepository || sessionRepositoryDb !== db) {
      sessionRepository = createSessionRepository(db)
      sessionRepositoryDb = db
    }
    return sessionRepository
  }

  function ensureFolder(folder) {
    if (!folder) return
    const segments = folder.split('/')
    for (let i = 1; i <= segments.length; i += 1) {
      repo().ensureFolder(segments.slice(0, i).join('/'), now())
    }
  }

  function folders() {
    return repo()
      .listFolders()
      .map((folder) => {
        const segments = folder.path.split('/')
        return { path: folder.path, name: segments[segments.length - 1], depth: segments.length - 1 }
      })
  }

  /**
   * 列表 / 搜索：返回轻量字段 + 高亮片段
   * @param {{ folder?: string|null, query?: string|null }} [input]
   */
  function list(input = {}) {
    const folder = input.folder ? normalizeFolder(input.folder) : null
    const rawQuery = String(input.query ?? '').trim()
    const tokens = rawQuery === '' ? [] : tokenizeQuery(rawQuery)

    const notes =
      tokens.length > 0
        ? repo().search({ tokens, folder, limit: 200 })
        : repo().list({ folder, limit: 200 })

    return {
      folders: folders(),
      notes: notes.map((note) => ({
        ...slim(note),
        snippet: rawQuery === '' ? '' : buildSnippet(note, tokens, rawQuery),
        matched: rawQuery === '' ? [] : matchedTerms(note, tokens),
      })),
    }
  }

  function get(input = {}) {
    if (typeof input.noteId !== 'string' || input.noteId === '') {
      throw new AppError(ErrorCodes.NOTE_NOT_FOUND, '未提供笔记编号')
    }
    const note = repo().get(input.noteId)
    if (!note) throw new AppError(ErrorCodes.NOTE_NOT_FOUND, '笔记不存在或已被删除')
    return note
  }

  /**
   * 新建或保存笔记（UI 自动保存与 note_write 共用）
   * @param {{ noteId?: string|null, title: string, content?: string, folder?: string|null, sourceKind?: string, sourceRef?: string|null }} input
   */
  function save(input = {}) {
    const title = normalizeTitle(input.title)
    const content = normalizeContent(input.content)
    const folder = normalizeFolder(input.folder)
    ensureFolder(folder)

    if (input.noteId) {
      const existing = get({ noteId: input.noteId })
      const updated = repo().update({
        id: existing.id,
        title,
        content,
        folder,
        updatedAt: now(),
      })
      logger?.info('笔记已保存', { noteId: updated.id })
      return updated
    }

    const note = repo().insert({
      id: randomUUID(),
      title,
      content,
      folder,
      sourceKind: input.sourceKind ?? 'manual',
      sourceRef: input.sourceRef ?? null,
      createdAt: now(),
      updatedAt: now(),
    })
    logger?.info('笔记已创建', { noteId: note.id, folder, sourceKind: note.sourceKind })
    return note
  }

  function move(input = {}) {
    const note = get(input)
    return save({
      noteId: note.id,
      title: note.title,
      content: note.content,
      folder: input.folder,
    })
  }

  function remove(input = {}) {
    const note = get(input)
    repo().remove(note.id)
    logger?.info('笔记已删除', { noteId: note.id })
    return { removed: note.id }
  }

  function createFolder(input = {}) {
    const folder = normalizeFolder(input.path)
    if (folder === '') throw new AppError(ErrorCodes.NOTE_INVALID, '目录名不能为空')
    ensureFolder(folder)
    return { folders: folders() }
  }

  function renameFolder(input = {}) {
    const from = normalizeFolder(input.from)
    const to = normalizeFolder(input.to)
    if (from === '' || to === '') throw new AppError(ErrorCodes.NOTE_INVALID, '目录名不能为空')
    if (to === from || to.startsWith(`${from}/`)) {
      throw new AppError(ErrorCodes.NOTE_INVALID, '不能把目录移动到自身或其子目录')
    }
    const parent = to.split('/').slice(0, -1).join('/')
    if (parent !== '') ensureFolder(parent)
    repo().renameFolder(from, to, now())
    logger?.info('笔记目录已重命名', { from, to })
    return { folders: folders() }
  }

  /**
   * 会话转笔记：问题、结论、引用位置；无引用时头部标注
   * @param {{ sessionId: string, runId?: string|null }} input
   */
  function generateFromSession(input = {}) {
    if (typeof input.sessionId !== 'string' || input.sessionId === '') {
      throw new AppError(ErrorCodes.NOTE_INVALID, '未提供会话编号')
    }
    const store = sessionRepo()
    const session = store.getSession(input.sessionId)
    if (!session) throw new AppError(ErrorCodes.NOTE_INVALID, '会话不存在或已被删除')

    const messages = store.listMessages(session.id, 200)
    const question = messages.find((message) => message.role === 'user' && message.content?.trim())
    const conclusion = [...messages]
      .reverse()
      .find((message) => message.role === 'assistant' && message.content?.trim())

    const citations = []
    const seen = new Set()
    for (const message of messages) {
      for (const citation of message.meta?.citations ?? []) {
        const key = `${citation.path}:${citation.startLine}-${citation.endLine ?? citation.startLine}`
        if (seen.has(key)) continue
        seen.add(key)
        citations.push(citation)
      }
    }

    const lines = [
      `# ${session.title?.trim() || `会话笔记 ${new Date(now()).toLocaleString()}`}`,
      '',
      `> 来源：会话 ${session.id}${input.runId ? ` · 运行 ${input.runId}` : ''}`,
      `> 生成时间：${new Date(now()).toLocaleString()}`,
    ]

    if (citations.length === 0) {
      lines.push('> 无代码来源：本次会话没有引用项目文件。', '')
    }

    lines.push('## 问题', '', question?.content?.trim() || '（会话中没有用户提问）', '')
    lines.push('## 结论', '', (conclusion?.content ?? '（会话没有产生结论）').slice(0, 20000), '')

    lines.push('## 引用')
    if (citations.length === 0) lines.push('- 无')
    else {
      for (const citation of citations) {
        const suffix = citation.endLine ? `-${citation.endLine}` : ''
        lines.push(`- \`${citation.path}:${citation.startLine}${suffix}\``)
      }
    }

    const note = save({
      title: session.title?.trim() || `会话笔记 ${new Date(now()).toLocaleString()}`,
      content: lines.join('\n'),
      folder: SESSION_FOLDER,
      sourceKind: 'session',
      sourceRef: input.runId ?? session.id,
    })

    return { note, citations }
  }

  /**
   * 产物转笔记：直接复用产物的 Markdown（含步骤、验证结果与来源）
   * @param {{ artifactId: string }} input
   */
  function generateFromArtifact(input = {}) {
    if (!artifacts || typeof artifacts.markdown !== 'function') {
      throw new AppError(ErrorCodes.TOOL_NOT_AVAILABLE, '产物模块未就绪，无法沉淀产物笔记')
    }
    const result = artifacts.markdown({ artifactId: input.artifactId })
    let detail = null
    try {
      detail = artifacts.get?.({ artifactId: input.artifactId }) ?? null
    } catch {
      detail = null
    }

    const header = [`> 沉淀自产物：${input.artifactId}`]
    if (detail && Array.isArray(detail.sources) && detail.sources.length === 0) {
      header.push('> 无代码来源：该产物没有引用项目文件。')
    }

    const note = save({
      title: result.title,
      content: `${header.join('\n')}\n\n${result.markdown}`,
      folder: ARTIFACT_FOLDER,
      sourceKind: 'artifact',
      sourceRef: input.artifactId,
    })

    return { note, artifactId: input.artifactId }
  }

  async function exportOne(input = {}) {
    const note = get(input)
    const saveFile = input.saveFile ?? dialogs?.saveFile
    if (typeof saveFile !== 'function') {
      throw new AppError(ErrorCodes.NOTE_EXPORT_FAILED, '导出对话框不可用，请检查运行环境')
    }
    const defaultPath = defaultFileName(note.title, note.updatedAt ?? note.createdAt ?? now())
    const target = await saveFile({
      title: '导出笔记',
      defaultPath,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
    if (!target) return { cancelled: true, noteId: note.id, path: null }

    try {
      fs.writeFileSync(target, note.content ?? '', 'utf8')
    } catch (error) {
      throw new AppError(ErrorCodes.NOTE_EXPORT_FAILED, `导出失败：${error?.message ?? '写入文件失败'}`)
    }
    logger?.info('笔记已导出', { noteId: note.id, path: target })
    return { cancelled: false, noteId: note.id, path: target }
  }

  async function exportAll(input = {}) {
    const pickDirectory = input.pickDirectory ?? dialogs?.pickDirectory
    if (typeof pickDirectory !== 'function') {
      throw new AppError(ErrorCodes.NOTE_EXPORT_FAILED, '导出对话框不可用，请检查运行环境')
    }
    const directory = await pickDirectory({ title: '选择导出目录' })
    if (!directory) return { cancelled: true, directory: null, files: [] }

    const notes = repo().list({ limit: 1000 })
    const files = []
    try {
      for (const note of notes) {
        const folder = normalizeFolder(note.folder)
        const segments = folder === '' ? [] : folder.split('/')
        const targetDirectory = path.join(directory, ...segments)
        fs.mkdirSync(targetDirectory, { recursive: true })
        const fileName = defaultFileName(note.title, note.updatedAt ?? note.createdAt ?? now())
        const target = uniquePath(targetDirectory, fileName, fs)
        fs.writeFileSync(target, note.content ?? '', 'utf8')
        files.push({ noteId: note.id, path: target })
      }
    } catch (error) {
      throw new AppError(ErrorCodes.NOTE_EXPORT_FAILED, `导出失败：${error?.message ?? '写入文件失败'}`)
    }

    logger?.info('笔记已批量导出', { directory, count: files.length })
    return { cancelled: false, directory, files }
  }

  return {
    list,
    get,
    save,
    move,
    remove,
    createFolder,
    renameFolder,
    generateFromSession,
    generateFromArtifact,
    exportOne,
    exportAll,
    folders,
  }
}
