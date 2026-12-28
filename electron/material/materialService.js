/**
 * 资料服务（13）：导入、解析、切块、去重、嵌入与删除。
 * 支持 PDF / Markdown / 网页 / 字幕；未配置嵌入时只做全文检索。
 */

import fsDefault from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { createMaterialRepository } from './repository.js'
import { chunkBlocks, parseHtml, parseMarkdown, parsePdf, parseSubtitle } from './chunker.js'

const MAX_BYTES = 50 * 1024 * 1024
const MARKDOWN_EXT = new Set(['.md', '.markdown', '.txt'])
const SUBTITLE_EXT = new Set(['.srt', '.vtt'])

function sha16(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex').slice(0, 16)
}

function normalizeUrl(value) {
  try {
    const url = new URL(String(value))
    if (!['http:', 'https:'].includes(url.protocol)) return null
    return url.toString()
  } catch {
    return null
  }
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   fs?: typeof fsDefault,
 *   fetchImpl?: typeof fetch,
 *   embed?: any,
 *   now?: () => number,
 *   emit?: ((event: any) => void) | null,
 *   loadPdf?: ((input: any) => Promise<any>) | null,
 *   createRepository?: (db: any) => any,
 * }} options
 */
export function createMaterialService(options) {
  const {
    getDatabase,
    fs = fsDefault,
    fetchImpl = globalThis.fetch,
    embed = null,
    now = () => Date.now(),
    emit = null,
    createRepository = (db) => createMaterialRepository(db),
  } = options

  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '资料服务缺少数据库入口')

  let repository = null
  let repositoryDb = null

  function repo() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法读写资料')
    if (!repository || repositoryDb !== db) {
      repository = createRepository(db)
      repositoryDb = db
    }
    return repository
  }

  function progress(payload) {
    if (!emit) return
    try {
      emit(payload)
    } catch {
      // 进度事件失败不影响导入
    }
  }

  function kindOfPath(filePath) {
    const extension = path.extname(filePath).toLowerCase()
    if (extension === '.pdf') return 'pdf'
    if (SUBTITLE_EXT.has(extension)) return 'subtitle'
    if (MARKDOWN_EXT.has(extension)) return 'markdown'
    return null
  }

  /** 统一解析：返回 blocks 与标题 */
  async function parseDocument(kind, { buffer, text, filePath }) {
    if (kind === 'pdf') {
      const parsed = await parsePdf(buffer, options.loadPdf ? { loadPdf: options.loadPdf } : {})
      return {
        title: path.basename(filePath, path.extname(filePath)),
        blocks: parsed.blocks,
        text: parsed.blocks.map((block) => block.text).join('\n'),
      }
    }
    if (kind === 'subtitle') {
      const blocks = parseSubtitle(text)
      return {
        title: path.basename(filePath, path.extname(filePath)),
        blocks,
        text: blocks.map((block) => block.text).join('\n'),
      }
    }
    if (kind === 'web') {
      const parsed = parseHtml(text)
      return { title: parsed.title, blocks: parsed.blocks, text: parsed.blocks.map((b) => b.text).join('\n') }
    }
    const blocks = parseMarkdown(text)
    return {
      title: path.basename(filePath, path.extname(filePath)),
      blocks,
      text: blocks.map((block) => block.text).join('\n'),
    }
  }

  async function importMaterial(input = {}) {
    const projectId = input.projectId ?? null
    let kind = null
    let filePath = null
    let url = null
    let buffer = null
    let text = ''

    if (input.url) {
      url = normalizeUrl(input.url)
      if (!url) throw new AppError(ErrorCodes.MATERIAL_INVALID, '仅支持 http/https 网页地址')
      if (typeof fetchImpl !== 'function') {
        throw new AppError(ErrorCodes.MATERIAL_PARSE_FAILED, '当前环境不支持网络抓取')
      }
      kind = 'web'
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 20_000)
      try {
        const response = await fetchImpl(url, { signal: controller.signal })
        if (!response.ok) {
          throw new AppError(ErrorCodes.MATERIAL_PARSE_FAILED, `网页抓取失败：HTTP ${response.status}`)
        }
        text = await response.text()
      } catch (error) {
        if (error instanceof AppError) throw error
        throw new AppError(ErrorCodes.MATERIAL_PARSE_FAILED, `网页抓取失败：${error.message}`)
      } finally {
        clearTimeout(timer)
      }
    } else {
      filePath = String(input.path ?? '').trim()
      if (!filePath) throw new AppError(ErrorCodes.MATERIAL_INVALID, '未提供资料文件或网址')
      const resolved = path.resolve(filePath)
      if (!fs.existsSync(resolved)) {
        throw new AppError(ErrorCodes.MATERIAL_NOT_FOUND, `文件不存在：${resolved}`)
      }
      const stat = fs.statSync(resolved)
      if (!stat.isFile()) throw new AppError(ErrorCodes.MATERIAL_INVALID, '请选择文件而不是目录')
      if (stat.size > MAX_BYTES) {
        throw new AppError(ErrorCodes.MATERIAL_INVALID, '文件超过 50 MB，暂不支持导入')
      }
      kind = kindOfPath(resolved)
      if (!kind) {
        throw new AppError(
          ErrorCodes.MATERIAL_UNSUPPORTED,
          '仅支持 PDF、Markdown（.md/.txt）与字幕（.srt/.vtt）',
        )
      }
      if (kind === 'pdf') buffer = fs.readFileSync(resolved)
      else text = fs.readFileSync(resolved, 'utf8')
    }

    let parsed = null
    try {
      parsed = await parseDocument(kind, { buffer, text, filePath })
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError(ErrorCodes.MATERIAL_PARSE_FAILED, `资料解析失败：${error.message}`)
    }
    if (!parsed.text.trim() && parsed.blocks.length === 0) {
      throw new AppError(ErrorCodes.MATERIAL_PARSE_FAILED, '未解析到文本内容，可能是空文件或扫描件')
    }

    const contentHash = sha16(parsed.text)
    const existing = repo().findMaterialByHash(contentHash)
    if (existing) {
      return { material: existing, chunks: existing.chunkCount, embedded: 0, duplicated: true }
    }

    const chunks = chunkBlocks(parsed.blocks).map((chunk) => ({
      ...chunk,
      contentHash: sha16(chunk.content),
    }))
    if (chunks.length === 0) {
      throw new AppError(ErrorCodes.MATERIAL_PARSE_FAILED, '切块结果为空，请检查文件内容')
    }

    const material = repo().insertMaterial({
      id: randomUUID(),
      projectId,
      kind,
      title: parsed.title || '未命名资料',
      sourcePath: filePath ? path.resolve(filePath) : null,
      sourceUrl: url,
      contentHash,
      status: 'ready',
      meta: {
        chars: parsed.text.length,
        blocks: parsed.blocks.length,
        origin: kind === 'pdf' ? 'local' : kind === 'web' ? 'url' : 'local',
      },
      createdAt: now(),
    })
    repo().insertChunks(material.id, chunks)
    progress({ materialId: material.id, phase: 'chunk', done: chunks.length, total: chunks.length })

    let embedded = 0
    if (embed?.isConfigured?.()) {
      try {
        embedded = await embedChunks(material.id, 16)
      } catch {
        embedded = 0
      }
    }

    return {
      material: repo().getMaterial(material.id),
      chunks: chunks.length,
      embedded,
      duplicated: false,
    }
  }

  async function embedChunks(materialId, limit = 16) {
    if (!embed?.isConfigured?.()) return 0
    const chunks = repo()
      .listChunks(materialId)
      .filter((chunk) => !chunk.embedding)
      .slice(0, limit)
    if (chunks.length === 0) return 0
    const vectors = await embed.embed(chunks.map((chunk) => chunk.content))
    if (!Array.isArray(vectors)) return 0
    let done = 0
    chunks.forEach((chunk, index) => {
      const vector = vectors[index]
      if (Array.isArray(vector) && vector.length > 0) {
        repo().setEmbedding(chunk.id, vector)
        done += 1
      }
    })
    progress({ materialId, phase: 'embed', done, total: chunks.length })
    return done
  }

  async function embedPending(limit = 32) {
    if (!embed?.isConfigured?.()) return { embedded: 0, remaining: 0, enabled: false }
    const pending = repo().listUnembedded(limit)
    if (pending.length === 0) return { embedded: 0, remaining: 0, enabled: true }
    const vectors = await embed.embed(pending.map((chunk) => chunk.content))
    let embedded = 0
    pending.forEach((chunk, index) => {
      const vector = vectors?.[index]
      if (Array.isArray(vector) && vector.length > 0) {
        repo().setEmbedding(chunk.id, vector)
        embedded += 1
      }
    })
    return { embedded, remaining: repo().listUnembedded(1).length, enabled: true }
  }

  function list(input = {}) {
    return repo().listMaterials({ projectId: input.projectId ?? null, limit: input.limit ?? 100 })
  }

  function get(input = {}) {
    if (!input.materialId) throw new AppError(ErrorCodes.MATERIAL_INVALID, '未提供资料编号')
    const material = repo().getMaterial(input.materialId)
    if (!material) throw new AppError(ErrorCodes.MATERIAL_NOT_FOUND, '资料不存在')
    return material
  }

  function chunksOf(input = {}) {
    const material = get(input)
    return repo().listChunks(material.id)
  }

  function remove(input = {}) {
    const material = get(input)
    repo().removeMaterial(material.id)
    return { removed: true, materialId: material.id }
  }

  function status() {
    const configured = Boolean(embed?.isConfigured?.())
    return {
      embeddingMode: configured ? 'hybrid' : 'keyword',
      provider: configured ? embed.provider?.() ?? null : null,
      model: configured ? embed.model?.() ?? null : null,
    }
  }

  return { import: importMaterial, list, get, chunks: chunksOf, remove, embedPending, status }
}
