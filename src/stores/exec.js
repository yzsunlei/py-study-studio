import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

const RING_LIMIT = 2000
const TERMINAL = new Set(['done', 'stopped', 'timed_out', 'rejected', 'orphaned'])

function emptyOutput() {
  return { lines: [], buffer: '', total: 0 }
}

/**
 * 执行层状态：进程列表、审批队列、流式输出与遗留清理。
 * 事件订阅在 init 时建立，组件卸载不解除（应用级单例），dispose 时统一释放。
 */
export const useExecStore = defineStore('exec', {
  state: () => ({
    initialized: false,
    loading: false,
    running: false,
    error: null,
    processes: [],
    approvals: [],
    orphans: [],
    outputs: {},
    cleanupResult: null,
    lastRun: null,
    unsubscribers: [],
  }),
  getters: {
    activeProcesses: (state) => state.processes.filter((item) => !TERMINAL.has(item.status)),
    endedProcesses: (state) => state.processes.filter((item) => TERMINAL.has(item.status)),
    processById: (state) => (id) => state.processes.find((item) => item.id === id) ?? null,
    outputOf: (state) => (id) => state.outputs[id] ?? emptyOutput(),
    orphanCount: (state) => state.orphans.length,
  },
  actions: {
    init() {
      if (this.initialized) return
      this.initialized = true
      this.unsubscribers = [
        bridge.events.onExecState((payload) => this.handleState(payload)),
        bridge.events.onExecOutput((payload) => this.handleOutput(payload)),
        bridge.events.onApprovalRequest((payload) => this.handleApproval(payload)),
      ]
      this.load()
      this.loadPending()
      this.loadOrphans()
    },
    dispose() {
      for (const off of this.unsubscribers) {
        try {
          off?.()
        } catch {
          // 解除订阅失败不影响退出
        }
      }
      this.unsubscribers = []
      this.initialized = false
    },
    async load() {
      if (!bridge.isDesktop) return
      this.loading = true
      try {
        const list = await bridge.exec.list({})
        this.processes = Array.isArray(list) ? list : []
        this.error = null
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
      } finally {
        this.loading = false
      }
    },
    async loadPending() {
      if (!bridge.isDesktop) return
      try {
        const list = await bridge.exec.pending()
        this.approvals = Array.isArray(list) ? list : []
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
      }
    },
    async loadOrphans() {
      if (!bridge.isDesktop) return
      try {
        const list = await bridge.exec.orphans()
        this.orphans = Array.isArray(list) ? list : []
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
      }
    },
    handleState(payload) {
      if (!payload?.processId) return
      const index = this.processes.findIndex((item) => item.id === payload.processId)
      if (index >= 0) {
        this.processes[index] = { ...this.processes[index], ...payload, id: payload.processId }
      } else {
        // 新进程（含审批前创建）不在列表里时整体刷新
        this.load()
      }
    },
    handleOutput(payload) {
      if (!payload?.processId) return
      this.appendChunk(payload.processId, payload.stream, payload.chunk)
    },
    handleApproval(payload) {
      if (!payload?.approvalId) return
      if (this.approvals.some((item) => item.approvalId === payload.approvalId)) return
      this.approvals.push(payload)
    },
    /** 流式输出按行切分并保留最近 2000 行 */
    appendChunk(id, stream, chunk) {
      const entry = this.outputs[id] ?? emptyOutput()
      const text = `${entry.buffer}${typeof chunk === 'string' ? chunk : ''}`
      const parts = text.split(/\r?\n/)
      const buffer = parts.pop() ?? ''
      const lines = entry.lines.slice()

      for (const line of parts) lines.push({ stream, text: line })
      if (lines.length > RING_LIMIT) lines.splice(0, lines.length - RING_LIMIT)

      this.outputs[id] = { lines, buffer, total: entry.total + parts.length }
    },
    async run(request) {
      if (!bridge.isDesktop) throw new Error('执行功能仅在桌面端可用')
      this.running = true
      try {
        const result = await bridge.exec.run(request)
        this.lastRun = result
        await this.load()
        return result
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      } finally {
        this.running = false
      }
    },
    async stop(processId) {
      try {
        await bridge.exec.stop(processId)
        await this.load()
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      }
    },
    async approve(approvalId, decision) {
      this.approvals = this.approvals.filter((item) => item.approvalId !== approvalId)
      try {
        return await bridge.exec.approve(approvalId, decision)
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      }
    },
    async loadOutput(processId) {
      if (!bridge.isDesktop || !processId) return
      try {
        const result = await bridge.exec.output(processId)
        const lines = Array.isArray(result?.lines) ? result.lines : []
        this.outputs[processId] = { lines, buffer: '', total: result?.total ?? lines.length }
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
      }
    },
    async loadLogs(processId, options = {}) {
      if (!bridge.isDesktop) return null
      return bridge.exec.logs({
        processId,
        offset: options.offset ?? -500,
        limit: options.limit ?? 500,
      })
    },
    async cleanup(mode) {
      if (!bridge.isDesktop) return null
      try {
        this.cleanupResult = await bridge.exec.cleanup(mode)
        await this.loadOrphans()
        return this.cleanupResult
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      }
    },
    async killPid(pid) {
      return bridge.exec.killPid(pid)
    },
  },
})
