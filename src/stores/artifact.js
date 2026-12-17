import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

/**
 * 产物中心状态：列表、详情、验证与失败回灌。
 * 验证状态只来自主进程（退出码判定），这里不自行推断「通过」。
 */
export const useArtifactStore = defineStore('artifact', {
  state: () => ({
    loading: false,
    verifying: false,
    error: null,
    items: [],
    selectedId: null,
    detail: null,
    feedback: null,
    markdown: null,
    filters: { type: '', status: '' },
  }),
  getters: {
    selected: (state) => state.detail,
    isVerified: (state) => state.detail?.status === 'passed',
    canVerify: (state) => Boolean(state.detail?.verify?.command),
  },
  actions: {
    setFilter(key, value) {
      if (!(key in this.filters)) return
      this.filters[key] = value ?? ''
    },
    async refresh(projectId = null) {
      if (!bridge.isDesktop) return []
      this.loading = true
      this.error = null
      try {
        const items = await bridge.artifact.list({
          projectId,
          type: this.filters.type || null,
          status: this.filters.status || null,
        })
        this.items = Array.isArray(items) ? items : []
        if (this.selectedId && !this.items.some((item) => item.id === this.selectedId)) {
          this.selectedId = null
          this.detail = null
          this.feedback = null
          this.markdown = null
        }
        return this.items
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        return []
      } finally {
        this.loading = false
      }
    },
    async select(artifactId) {
      if (!bridge.isDesktop || !artifactId) return null
      this.loading = true
      this.error = null
      this.feedback = null
      this.markdown = null
      try {
        const detail = await bridge.artifact.get(artifactId)
        this.selectedId = artifactId
        this.detail = detail
        return detail
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        return null
      } finally {
        this.loading = false
      }
    },
    /** 验证会走执行层审批与进程执行，返回最新产物与验证附加信息 */
    async verify(artifactId) {
      this.verifying = true
      this.error = null
      try {
        const result = await bridge.artifact.verify(artifactId)
        if (this.detail?.id === artifactId) {
          this.detail = result
        }
        this.selectedId = artifactId
        return result
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      } finally {
        this.verifying = false
      }
    },
    async loadFeedback(artifactId) {
      try {
        const feedback = await bridge.artifact.feedback(artifactId)
        this.feedback = feedback
        return feedback
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        return null
      }
    },
    async loadMarkdown(artifactId) {
      try {
        const markdown = await bridge.artifact.markdown(artifactId)
        this.markdown = markdown
        return markdown
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        return null
      }
    },
  },
})
