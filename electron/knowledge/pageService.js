/**
 * 知识页服务：页面 CRUD、内容哈希与来源校验。
 * 人工编辑直接更新 hash；Agent 只能通过提案服务改动页面。
 */

import fsDefault from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { createKnowledgeRepository } from './repository.js'

export const SOURCE_KINDS = ['note', 'artifact', 'file']
const MAX_PAGE_CONTENT = 400_000
const MAX_SOURCE_BYTES = 2 * 1024 * 1024

/**
 * 内容哈希：页面冲突检测的唯一依据
 * @param {string} content
 */
export function computeContentHash(content) {
  return createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex').slice(0, 16)
}

function isUnsafeRel(value) {
  if (value === '') return true
  if (path.isAbsolute(value) || /^[a-zA-Z]:/.test(value)) return true
  return value.split('/').some((segment) => segment === '..')
}

function optionalPositiveInt(value, field) {
  if (value === undefined || value === null) return null
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1) {
    throw new AppError(ErrorCodes.KNOWLEDGE_PAGE_INVALID, `来源字段不合法：${field} 必须是正整数`)
  }
  return number
}

/**
 * 结构校验：只校验形状，不校验存在性
 * @param {unknown} sources
 */
export function normalizeSources(sources) {
  if (sources === undefined || sources === null) return []
  if (!Array.isArray(sources)) {
    throw new AppError(ErrorCodes.KNOWLEDGE_PAGE_INVALID, '来源必须是数组')
  }

  return sources.map((source, index) => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      throw new AppError(ErrorCodes.KNOWLEDGE_PAGE_INVALID, `来源不合法：sources[${index}] 必须是对象`)
    }
    const kind = String(source.kind ?? '')
    if (!SOURCE_KINDS.includes(kind)) {
      throw new AppError(
        ErrorCodes.KNOWLEDGE_PAGE_INVALID,
        `来源不合法：sources[${index}].kind 必须是 ${SOURCE_KINDS.join(' / ')}`,
      )
    }

    if (kind === 'file') {
      const relPath = String(source.path ?? '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\.\//, '')
      if (isUnsafeRel(relPath)) {
        throw new AppError(
          ErrorCodes.KNOWLEDGE_PAGE_INVALID,
          `来源不合法：sources[${index}].path 必须是项目内相对路径`,
        )
      }
      const startLine = optionalPositiveInt(source.startLine, `sources[${index}].startLine`)
      const endLine = optionalPositiveInt(source.endLine, `sources[${index}].endLine`)
      if (startLine && endLine && endLine < startLine) {
        throw new AppError(
          ErrorCodes.KNOWLEDGE_PAGE_INVALID,
          `来源不合法：sources[${index}].endLine 不能小于 startLine`,
        )
      }
      return { kind, path: relPath, startLine: startLine ?? 1, endLine }
    }

    const ref = String(source.noteId ?? source.artifactId ?? source.ref ?? '').trim()
    if (ref === '') {
      throw new AppError(
        ErrorCodes.KNOWLEDGE_PAGE_INVALID,
        `来源不合法：sources[${index}] 缺少 ${kind === 'note' ? 'noteId' : 'artifactId'}`,
      )
    }
    return kind === 'note' ? { kind, noteId: ref } : { kind, artifactId: ref }
  })
}

function sourceKey(source) {
  if (source.kind === 'file') {
    return `file:${source.path}:${source.startLine ?? 1}-${source.endLine ?? source.startLine ?? 1}`
  }
  return `${source.kind}:${source.noteId ?? source.artifactId ?? source.ref}`
}

function describeSource(source) {
  if (source.kind === 'file') {
    const suffix = source.endLine ? `-${source.endLine}` : ''
    return `${source.path}:${source.startLine ?? 1}${suffix}`
  }
  return `${source.kind}:${source.noteId ?? source.artifactId}`
}

/**
 * 来源存在性校验：文件必须在项目内且行号有效，笔记与产物必须存在
 * @param {{ project?: any, notes?: any, artifacts?: any, fs?: typeof fsDefault }} deps
 */
export function createSourceValidator(deps = {}) {
  const { project = null, notes = null, artifacts = null, fs = fsDefault } = deps

  function projectRoot(projectId) {
    try {
      return project?.getProjectRoot?.(projectId ?? null) ?? null
    } catch {
      return null
    }
  }

  return function validateSources(sources, context = {}) {
    const valid = []
    const invalid = []
    const seen = new Set()

    for (const source of sources ?? []) {
      if (seen.has(sourceKey(source))) continue
      seen.add(sourceKey(source))

      if (source.kind === 'file') {
        const root = projectRoot(context.projectId)
        if (!root) {
          invalid.push({ source, reason: '当前没有项目，无法校验文件来源' })
          continue
        }
        const absPath = path.resolve(root, source.path)
        const relative = path.relative(root, absPath)
        if (relative.startsWith('..') || path.isAbsolute(relative)) {
          invalid.push({ source, reason: '路径越出项目根' })
          continue
        }
        try {
          const stat = fs.statSync(absPath)
          if (!stat.isFile()) {
            invalid.push({ source, reason: '不是文件' })
            continue
          }
          const startLine = source.startLine ?? 1
          if (stat.size <= MAX_SOURCE_BYTES) {
            const total = fs.readFileSync(absPath, 'utf8').split(/\r?\n/).length
            if (startLine > total || (source.endLine && source.endLine > total)) {
              invalid.push({ source, reason: `行号超出文件范围（共 ${total} 行）` })
              continue
            }
          }
          valid.push(source)
        } catch {
          invalid.push({ source, reason: '文件不存在' })
        }
        continue
      }

      if (source.kind === 'note') {
        try {
          const note = notes?.get?.({ noteId: source.noteId })
          if (!note) throw new Error('missing')
          valid.push(source)
        } catch {
          invalid.push({ source, reason: '笔记不存在' })
        }
        continue
      }

      try {
        const artifact = artifacts?.get?.({ artifactId: source.artifactId })
        if (!artifact) throw new Error('missing')
        valid.push(source)
      } catch {
        invalid.push({ source, reason: '产物不存在' })
      }
    }

    return {
      valid,
      invalid,
      describeInvalid: () => invalid.map((item) => `${describeSource(item.source)}（${item.reason}）`).join('、'),
    }
  }
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   project?: any,
 *   notes?: any,
 *   artifacts?: any,
 *   logger?: any,
 *   fs?: typeof fsDefault,
 *   now?: () => number,
 *   createRepository?: (db: any) => any,
 * }} options
 */
export function createPageService(options) {
  const {
    getDatabase,
    logger = null,
    fs = fsDefault,
    now = () => Date.now(),
    createRepository = (db) => createKnowledgeRepository(db),
  } = options

  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '知识页服务缺少数据库入口')

  const validateSources = createSourceValidator({
    project: options.project,
    notes: options.notes,
    artifacts: options.artifacts,
    fs,
  })

  let repository = null
  let repositoryDb = null

  function repo() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法读写知识页')
    if (!repository || repositoryDb !== db) {
      repository = createRepository(db)
      repositoryDb = db
    }
    return repository
  }

  function normalizeTitle(value) {
    const title = String(value ?? '').trim()
    if (title === '') throw new AppError(ErrorCodes.KNOWLEDGE_PAGE_INVALID, '知识页标题不能为空')
    return title.slice(0, 200)
  }

  function normalizeContent(value) {
    const content = typeof value === 'string' ? value : ''
    return content.length > MAX_PAGE_CONTENT ? content.slice(0, MAX_PAGE_CONTENT) : content
  }

  function assertSourcesValid(sources, projectId) {
    const result = validateSources(sources, { projectId })
    if (result.invalid.length > 0) {
      throw new AppError(
        ErrorCodes.KNOWLEDGE_SOURCE_INVALID,
        `来源失效：${result.describeInvalid()}`,
        { invalid: result.invalid.map((item) => item.source) },
      )
    }
    return result.valid
  }

  function list(input = {}) {
    const query = String(input.query ?? '').trim()
    return repo().listPages({ query: query === '' ? null : query, limit: input.limit ?? 200 })
  }

  function get(input = {}) {
    if (typeof input.pageId !== 'string' || input.pageId === '') {
      throw new AppError(ErrorCodes.KNOWLEDGE_PAGE_NOT_FOUND, '未提供知识页编号')
    }
    const page = repo().getPage(input.pageId)
    if (!page) throw new AppError(ErrorCodes.KNOWLEDGE_PAGE_NOT_FOUND, '知识页不存在')
    return page
  }

  function create(input = {}) {
    const title = normalizeTitle(input.title)
    const content = normalizeContent(input.content)
    const sources = normalizeSources(input.sources)
    const validSources = sources.length > 0 ? assertSourcesValid(sources, input.projectId) : []

    const page = repo().insertPage(
      {
        id: randomUUID(),
        title,
        content,
        hash: computeContentHash(content),
        createdAt: now(),
        updatedAt: now(),
      },
      validSources,
    )
    logger?.info('知识页已创建', { pageId: page.id, sources: page.sources.length })
    return page
  }

  /** 人工编辑：直接保存并更新 hash，不要求走提案 */
  function update(input = {}) {
    const page = get(input)
    const title = input.title === undefined ? page.title : normalizeTitle(input.title)
    const content = input.content === undefined ? page.content : normalizeContent(input.content)

    let validSources
    if (input.sources !== undefined) {
      const sources = normalizeSources(input.sources)
      validSources = sources.length === 0 ? [] : assertSourcesValid(sources, input.projectId)
    }

    const updated = repo().updatePage(
      {
        id: page.id,
        title,
        content,
        hash: computeContentHash(content),
        updatedAt: now(),
      },
      validSources,
    )
    logger?.info('知识页已更新', { pageId: page.id })
    return updated
  }

  /** 供提案服务复用 */
  function applyContent(pageId, { title, content, sources }) {
    const page = get({ pageId })
    return repo().updatePage(
      {
        id: page.id,
        title: title ?? page.title,
        content,
        hash: computeContentHash(content),
        updatedAt: now(),
      },
      sources,
    )
  }

  return {
    list,
    get,
    create,
    update,
    applyContent,
    validateSources,
    computeHash: computeContentHash,
  }
}
