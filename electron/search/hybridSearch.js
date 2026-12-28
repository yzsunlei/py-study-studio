/**
 * 混合检索：代码（全文 + 符号）与资料（全文 / 向量）三路召回，
 * 用 RRF 融合并做同文件多样性限制；无嵌入配置时自动降级。
 */

import { tokenizeQuery } from '../search/tokenizer.js'
import { bufferToVector } from '../material/repository.js'
import { cosineSimilarity } from '../embed/embeddingClient.js'

function refOf(item) {
  if (item.kind === 'code') return `code:${item.path}:${item.startLine}`
  return `material:${item.materialId}#${item.ordinal}`
}

/** RRF 融合：列表顺序即排名，k 默认 60 */
export function rankFusion(lists, k = 60) {
  const merged = new Map()
  for (const list of lists) {
    list.items.forEach((item, index) => {
      const key = refOf(item)
      const entry = merged.get(key) ?? { item, score: 0, sources: [] }
      entry.score += 1 / (k + index + 1)
      entry.sources.push(list.kind)
      merged.set(key, entry)
    })
  }
  return [...merged.values()]
    .sort((left, right) => right.score - left.score)
    .map((entry) => ({ ...entry.item, fusedScore: Number(entry.score.toFixed(5)), matchedBy: entry.sources }))
}

/** 同一文件 / 资料最多保留 N 条，避免单一来源刷屏 */
export function diversify(items, perSource = 3) {
  const counts = new Map()
  const result = []
  for (const item of items) {
    const key = item.kind === 'code' ? item.path : item.materialId
    const count = counts.get(key) ?? 0
    if (count >= perSource) continue
    counts.set(key, count + 1)
    result.push(item)
  }
  return result
}

/**
 * @param {{ index: any, embed: any, materials: any, logger?: any }} options
 */
export function createHybridSearch(options) {
  const { index = null, embed = null, materials = null, logger = null } = options

  /** materials 可以是仓储实例，也可以是延迟取仓储的函数（数据库切换后自动重建） */
  function materialRepo() {
    if (!materials) return null
    return typeof materials === 'function' ? materials() : materials
  }

  function materialByKeyword(query, limit) {
    const repo = materialRepo()
    if (!repo) return []
    const tokens = tokenizeQuery(query)
    let chunks = repo.searchChunks(tokens, limit * 3)
    if (chunks.length === 0 && tokens.length > 1) {
      chunks = repo.searchChunks(tokens.slice(0, 1), limit * 3)
    }
    return chunks.map((chunk) => ({ ...chunk, kind: 'material' }))
  }

  async function materialByVector(query, projectId, limit) {
    const repo = materialRepo()
    if (!repo || !embed?.isConfigured()) return []
    const vectors = await embed.embed([query])
    const queryVector = vectors?.[0]
    if (!Array.isArray(queryVector) && !(queryVector instanceof Float32Array)) return []

    const chunks = repo.listEmbedded(projectId, 5000)
    return chunks
      .map((chunk) => {
        const vector = bufferToVector(chunk.embedding)
        return { ...chunk, kind: 'material', score: vector ? cosineSimilarity(queryVector, vector) : 0 }
      })
      .filter((chunk) => chunk.score > 0)
      .sort((left, right) => right.score - left.score)
      .slice(0, limit * 3)
  }

  /**
   * @param {{ projectId: string|null, query: string, kinds?: string[], limit?: number }} input
   */
  async function search(input = {}) {
    const query = String(input.query ?? '').trim()
    if (!query) return []
    const kinds = Array.isArray(input.kinds) && input.kinds.length ? input.kinds : ['code', 'material']
    const limit = Math.min(50, Math.max(1, input.limit ?? 10))
    const lists = []

    if (kinds.includes('code') && index) {
      let items = []
      try {
        items = index.search({ projectId: input.projectId, query, limit })
      } catch (error) {
        logger?.warn?.('代码检索失败，混合检索降级', { message: error?.message })
      }
      lists.push({
        kind: 'code',
        items: items.map((hit) => ({ ...hit, kind: 'code' })),
      })
    }

    if (kinds.includes('material') && materialRepo()) {
      let items = materialByKeyword(query, limit)
      if (embed?.isConfigured()) {
        try {
          const vectorItems = await materialByVector(query, input.projectId, limit)
          if (vectorItems.length > 0) items = vectorItems
        } catch (error) {
          logger?.warn?.('向量检索失败，已降级为全文', { message: error?.message })
        }
      }
      lists.push({ kind: 'material', items })
    }

    return diversify(rankFusion(lists), 3).slice(0, limit)
  }

  return {
    search,
    embeddingMode: () => (embed?.isConfigured() ? 'hybrid' : 'keyword'),
  }
}
