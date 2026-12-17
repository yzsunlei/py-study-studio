import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

function makeLocalId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
}

function emptyUsage() {
  return { inputTokens: 0, outputTokens: 0 }
}

/**
 * 对话工作台状态：会话列表、消息流、运行事件、工具面与权限开关。
 * 运行事件在 init 时订阅一次，按 seq 去重、按 step index 覆盖。
 */
export const useWorkbenchStore = defineStore('workbench', {
  state: () => ({
    initialized: false,
    loading: false,
    sending: false,
    running: false,
    error: null,
    sessions: [],
    sessionId: null,
    scenario: 'chat',
    messages: [],
    steps: [],
    toolSelection: null,
    permissions: { allowWrite: false, allowExec: false },
    runId: null,
    usage: emptyUsage(),
    lastSeqByRun: {},
    unsubscribers: [],
    pendingPrompt: '',
    peek: { open: false, path: '', content: '', totalLines: 0, line: 1, loading: false, error: null },
  }),
  getters: {
    currentSession: (state) => state.sessions.find((item) => item.id === state.sessionId) ?? null,
    visibleTools: (state) => state.toolSelection?.visible ?? [],
    hiddenTools: (state) => state.toolSelection?.hidden ?? [],
    lastAssistant: (state) => {
      for (let index = state.messages.length - 1; index >= 0; index -= 1) {
        if (state.messages[index].role === 'assistant') return state.messages[index]
      }
      return null
    },
  },
  actions: {
    init() {
      if (this.initialized) return
      this.initialized = true
      this.unsubscribers = [bridge.events.onRunChunk((payload) => this.handleEvent(payload))]
      this.loadSessions()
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
    async loadSessions(projectId = null) {
      if (!bridge.isDesktop) return []
      try {
        const list = await bridge.workbench.sessions(projectId)
        this.sessions = Array.isArray(list) ? list : []
        return this.sessions
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        return []
      }
    },
    async refreshTools(projectId = null) {
      if (!bridge.isDesktop) return
      try {
        this.toolSelection = await bridge.workbench.tools({
          projectId,
          scenario: this.scenario,
          permissions: this.permissions,
        })
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
      }
    },
    setScenario(scenario, projectId = null) {
      this.scenario = scenario
      this.refreshTools(projectId)
    },
    setPermission(key, value, projectId = null) {
      if (!(key in this.permissions)) return
      this.permissions[key] = Boolean(value)
      this.refreshTools(projectId)
    },
    /** 新建会话只清空本地视图，真正落库发生在首次发送 */
    newSession(projectId = null) {
      this.sessionId = null
      this.messages = []
      this.steps = []
      this.usage = emptyUsage()
      this.runId = null
      this.running = false
      this.error = null
      this.pendingPrompt = ''
      this.refreshTools(projectId)
    },
    /** 产物失败回灌：预填到输入框，由用户确认后发送（不自动发起运行） */
    setPendingPrompt(text) {
      this.pendingPrompt = typeof text === 'string' ? text : ''
    },
    clearPendingPrompt() {
      this.pendingPrompt = ''
    },
    async selectSession(sessionId, projectId = null) {
      if (!bridge.isDesktop || !sessionId) return
      this.loading = true
      try {
        const result = await bridge.workbench.session(sessionId, 200)
        this.sessionId = result.session.id
        this.scenario = result.session.scenario ?? 'chat'
        this.messages = Array.isArray(result.messages) ? result.messages : []
        this.steps = []
        this.error = null
        await this.refreshTools(projectId ?? result.session.projectId ?? null)
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      } finally {
        this.loading = false
      }
    },
    async reloadSession() {
      if (!this.sessionId) return
      try {
        const result = await bridge.workbench.session(this.sessionId, 200)
        const localTools = this.lastAssistant?.toolCalls ?? []
        this.messages = Array.isArray(result.messages) ? result.messages : []
        const last = this.lastAssistant
        if (last && localTools.length > 0) last.toolCalls = localTools
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
      }
    },
    async send(input, projectId = null) {
      const text = String(input ?? '').trim()
      if (!bridge.isDesktop || text === '' || this.running) return null

      this.sending = true
      this.error = null
      const userMessage = { id: makeLocalId('user'), role: 'user', content: text, createdAt: Date.now() }
      const assistantMessage = {
        id: makeLocalId('assistant'),
        role: 'assistant',
        content: '',
        thinking: '',
        status: 'streaming',
        toolCalls: [],
        createdAt: Date.now(),
      }
      this.messages.push(userMessage, assistantMessage)
      this.usage = emptyUsage()

      try {
        const result = await bridge.workbench.start({
          sessionId: this.sessionId,
          input: text,
          projectId,
          scenario: this.scenario,
          permissions: this.permissions,
        })
        this.runId = result.runId
        this.running = true
        this.sessionId = result.sessionId
        this.pendingPrompt = ''
        if (result.tools) this.toolSelection = result.tools
        await this.loadSessions(projectId)
        return result
      } catch (error) {
        // 启动失败时不要留半截消息
        this.messages = this.messages.filter(
          (message) => message.id !== userMessage.id && message.id !== assistantMessage.id,
        )
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        throw error
      } finally {
        this.sending = false
      }
    },
    async cancel() {
      if (!this.runId) return
      try {
        await bridge.workbench.cancel(this.runId)
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
      }
    },
    handleEvent(payload) {
      if (!payload || typeof payload !== 'object') return
      const runId = payload.runId
      if (!runId) return

      if (!this.runId) this.runId = runId
      if (runId !== this.runId) return

      const lastSeq = this.lastSeqByRun[runId] ?? 0
      if (typeof payload.seq === 'number') {
        if (payload.seq <= lastSeq) return
        this.lastSeqByRun[runId] = payload.seq
      }

      const assistant = this.lastAssistant
      switch (payload.type) {
        case 'content':
          if (assistant && typeof payload.text === 'string') assistant.content += payload.text
          break
        case 'thinking':
          if (assistant && typeof payload.text === 'string') assistant.thinking += payload.text
          break
        case 'tool_start':
          if (assistant) {
            assistant.toolCalls = assistant.toolCalls ?? []
            assistant.toolCalls.push({
              id: payload.toolId,
              name: payload.name,
              input: payload.input,
              status: 'running',
            })
          }
          break
        case 'tool_end':
        case 'tool_error':
          if (assistant) {
            const target = (assistant.toolCalls ?? []).find((item) => item.id === payload.toolId)
            if (target) {
              target.status = payload.type === 'tool_end' ? 'ok' : 'error'
              if (payload.type === 'tool_end') target.result = payload.result
              else target.error = { code: payload.code, message: payload.message }
            }
          }
          break
        case 'step':
          if (Number.isInteger(payload.index)) this.steps[payload.index] = payload
          break
        case 'usage':
          this.usage = {
            inputTokens: payload.inputTokens ?? 0,
            outputTokens: payload.outputTokens ?? 0,
          }
          break
        case 'error':
          this.error = { code: payload.code, message: payload.message }
          break
        case 'done':
          this.running = false
          this.runId = null
          if (assistant) assistant.status = payload.reason ?? 'done'
          this.reloadSession()
          this.loadSessions()
          break
        default:
          break
      }
    },
    async openCitation(path, line = 1, projectId = null) {
      this.peek = { open: true, path, content: '', totalLines: 0, line, loading: true, error: null }
      try {
        const result = await bridge.workbench.readFile(path, projectId)
        this.peek = {
          open: true,
          path: result.path,
          content: result.content,
          totalLines: result.totalLines,
          line,
          loading: false,
          error: null,
        }
      } catch (error) {
        this.peek = {
          ...this.peek,
          loading: false,
          error: { code: error.code ?? 'INTERNAL_ERROR', message: error.message },
        }
      }
    },
    closePeek() {
      this.peek = { ...this.peek, open: false }
    },
  },
})
