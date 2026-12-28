import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

/**
 * 资料状态：列表、导入、删除、嵌入状态与混合检索结果。
 */
export const useMaterialStore = defineStore('material', {
  state: () => ({
    items: [],
    status: { embeddingMode: 'keyword', provider: null, model: null },
    query: '',
    results: [],
    loading: false,
    error: null,
  }),

  actions: {
    async refresh(projectId = null) {
      this.loading = true
      this.error = null
      try {
        const [items, status] = await Promise.all([
          bridge.material.list(projectId),
          bridge.material.status(),
        ])
        this.items = items
        this.status = status
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      } finally {
        this.loading = false
      }
    },

    async importResource(payload = {}) {
      const result = await bridge.material.import(payload)
      if (!result?.cancelled) await this.refresh(payload.projectId ?? null)
      return result
    },

    async remove(materialId, projectId = null) {
      await bridge.material.remove(materialId)
      await this.refresh(projectId)
    },

    async embedPending() {
      const result = await bridge.material.embed(32)
      await this.refresh()
      return result
    },

    async search(projectId = null) {
      const query = this.query.trim()
      if (!query) {
        this.results = []
        return []
      }
      this.loading = true
      this.error = null
      try {
        this.results = await bridge.search.hybrid({ projectId, query, limit: 15 })
        return this.results
      } catch (error) {
        this.error = { message: error.message, code: error.code }
        return []
      } finally {
        this.loading = false
      }
    },
  },
})
