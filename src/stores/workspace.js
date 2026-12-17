import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

const emptyStatus = {
  workspacePath: null,
  accessible: false,
  dbReady: false,
  dbFile: null,
  dbError: null,
  dirs: null,
  error: null,
  previousSession: null,
}

export const useWorkspaceStore = defineStore('workspace', {
  state: () => ({
    loaded: false,
    loading: false,
    ...emptyStatus,
  }),
  getters: {
    ready: (state) => state.accessible && state.dbReady,
    displayPath: (state) => state.workspacePath ?? '未选择工作区',
    abnormalLastSession: (state) => Boolean(state.previousSession?.abnormal),
  },
  actions: {
    apply(status) {
      const next = status && typeof status === 'object' ? status : emptyStatus
      this.workspacePath = next.workspacePath ?? null
      this.accessible = Boolean(next.accessible)
      this.dbReady = Boolean(next.dbReady)
      this.dbFile = next.dbFile ?? null
      this.dbError = next.dbError ?? null
      this.dirs = next.dirs ?? null
      this.error = next.error ?? null
      this.previousSession = next.previousSession ?? null
    },
    async refresh() {
      this.loading = true
      try {
        this.apply(await bridge.workspace.status())
      } catch (error) {
        this.error = { code: error.code, message: error.message }
      } finally {
        this.loading = false
        this.loaded = true
      }
    },
    async choose() {
      this.loading = true
      try {
        const result = await bridge.workspace.choose()
        if (result?.cancelled) return false
        this.apply(result)
        this.loaded = true
        return true
      } catch (error) {
        this.error = { code: error.code, message: error.message }
        throw error
      } finally {
        this.loading = false
      }
    },
    async forget() {
      this.loading = true
      try {
        this.apply(await bridge.workspace.forget())
      } catch (error) {
        this.error = { code: error.code, message: error.message }
        throw error
      } finally {
        this.loading = false
      }
    },
    /** 重新打开同一工作区：数据库上次打开失败时用于重试 */
    async reopen(targetPath) {
      if (!targetPath) return false
      this.loading = true
      try {
        this.apply(await bridge.workspace.open(targetPath))
        this.loaded = true
        this.error = null
        return this.dbReady
      } catch (error) {
        this.error = { code: error.code, message: error.message }
        return false
      } finally {
        this.loading = false
      }
    },
  },
})
