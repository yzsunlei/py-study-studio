import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

const emptyStatus = {
  dbReady: false,
  dbError: null,
  currentProjectId: null,
  current: null,
  projects: [],
  error: null,
}

/**
 * 项目空间状态：列表、当前项目、技术栈与克隆进度。
 * 切换项目后，执行层与索引查询都按 currentProjectId 取项目根。
 */
export const useProjectStore = defineStore('project', {
  state: () => ({
    loaded: false,
    loading: false,
    cloning: false,
    cloneParent: '',
    indexByProject: {},
    indexProgress: {},
    ...emptyStatus,
  }),
  getters: {
    hasProject: (state) => Boolean(state.currentProjectId),
    currentName: (state) => state.current?.name ?? '未选择项目',
    projectById: (state) => (id) => state.projects.find((item) => item.id === id) ?? null,
    indexInfo: (state) => (id) => state.indexByProject[id] ?? null,
    currentIndex: (state) => state.indexByProject[state.currentProjectId] ?? null,
    progressOf: (state) => (id) => state.indexProgress[id] ?? null,
  },
  actions: {
    apply(status) {
      const next = status && typeof status === 'object' ? status : emptyStatus
      this.dbReady = Boolean(next.dbReady)
      this.dbError = next.dbError ?? null
      this.currentProjectId = next.currentProjectId ?? null
      this.current = next.current ?? null
      this.projects = Array.isArray(next.projects) ? next.projects : []
      this.error = next.error ?? null
    },
    async refresh() {
      this.loading = true
      try {
        this.apply(await bridge.project.status())
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
      } finally {
        this.loading = false
        this.loaded = true
      }
    },
    async choose() {
      this.loading = true
      try {
        const result = await bridge.project.choose()
        if (result?.cancelled) return null
        this.apply(result.status)
        this.loaded = true
        if (this.currentProjectId) this.loadIndex(this.currentProjectId)
        return result.project ?? null
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      } finally {
        this.loading = false
      }
    },
    async open(projectId) {
      this.loading = true
      try {
        const result = await bridge.project.open(projectId)
        this.apply(result.status)
        if (this.currentProjectId) this.loadIndex(this.currentProjectId)
        return result.project ?? null
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      } finally {
        this.loading = false
      }
    },
    async rename(projectId, name) {
      try {
        const result = await bridge.project.rename(projectId, name)
        this.apply(result.status)
        return result.project ?? null
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      }
    },
    async remove(projectId, stopProcesses) {
      try {
        const result = await bridge.project.remove(projectId, stopProcesses)
        this.apply(result.status)
        return result
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      }
    },
    async refreshStack(projectId) {
      try {
        const result = await bridge.project.refreshStack(projectId)
        this.apply(result.status)
        return result.project ?? null
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      }
    },
    async chooseCloneParent() {
      const result = await bridge.project.chooseCloneParent()
      if (result?.cancelled) return ''
      this.cloneParent = result.path
      return result.path
    },
    async clone({ url, name }) {
      this.cloning = true
      try {
        const result = await bridge.project.clone({
          url,
          name,
          parentDir: this.cloneParent,
        })
        this.apply(result.status)
        return result.project ?? null
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      } finally {
        this.cloning = false
      }
    },
    /** 索引状态（06）：文件/符号/边统计、引擎与是否降级 */
    async loadIndex(projectId) {
      const id = projectId ?? this.currentProjectId
      if (!id) return null
      try {
        const info = await bridge.index.status(id)
        this.indexByProject = { ...this.indexByProject, [id]: info }
        return info
      } catch (error) {
        this.indexByProject = {
          ...this.indexByProject,
          [id]: { projectId: id, status: 'failed', error: { code: error.code, message: error.message } },
        }
        return null
      }
    },
    /** index:progress 事件：实时进度；终态时刷新列表与统计 */
    applyIndexProgress(payload) {
      if (!payload?.projectId) return
      this.indexProgress = { ...this.indexProgress, [payload.projectId]: payload }
      if (payload.phase === 'ready' || payload.phase === 'failed') {
        this.loadIndex(payload.projectId)
        this.refresh()
      }
    },
    async reindex(projectId) {
      const id = projectId ?? this.currentProjectId
      if (!id) throw new Error('当前没有项目')
      const result = await bridge.index.reindex(id)
      await this.loadIndex(id)
      return result
    },
    async searchCode(payload) {
      return bridge.index.search({ ...payload, projectId: payload?.projectId ?? this.currentProjectId })
    },
  },
})
