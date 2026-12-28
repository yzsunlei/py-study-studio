import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

/**
 * 代码浏览状态：按目录浏览（面包屑式），当前文件内容、符号与引用关系。
 */
export const useCodeStore = defineStore('code', {
  state: () => ({
    projectId: null,
    path: '',
    entries: [],
    current: null,
    symbols: [],
    references: null,
    loading: false,
    error: null,
  }),

  getters: {
    breadcrumb: (state) => (state.path ? state.path.split('/') : []),
  },

  actions: {
    async openDir(projectId, dir = '') {
      this.projectId = projectId
      this.path = dir
      this.loading = true
      this.error = null
      try {
        const tree = await bridge.code.tree(projectId, dir)
        this.entries = tree.entries
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      } finally {
        this.loading = false
      }
    },

    async goUp() {
      if (!this.path) return
      const parent = this.path.split('/').slice(0, -1).join('/')
      await this.openDir(this.projectId, parent)
    },

    async toggle(projectId, entry) {
      if (entry.type === 'dir') {
        await this.openDir(projectId, entry.path)
        return
      }
      await this.openFile(projectId, entry.path)
    },

    async openFile(projectId, filePath) {
      this.projectId = projectId
      this.loading = true
      this.error = null
      this.references = null
      try {
        this.current = await bridge.code.read(projectId, filePath)
        this.symbols = await bridge.code.symbols(projectId, filePath)
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      } finally {
        this.loading = false
      }
    },

    async loadReferences(symbol = null) {
      if (!this.current) return
      try {
        this.references = await bridge.code.callers({
          projectId: this.projectId,
          path: this.current.path,
          symbol,
        })
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      }
    },
  },
})
