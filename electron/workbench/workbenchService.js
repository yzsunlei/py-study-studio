import fsDefault from 'node:fs'
import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { createEventStream } from '../runtime/eventStream.js'
import { createToolRegistry } from '../runtime/toolRegistry.js'
import { runAgentLoop } from '../runtime/agentLoop.js'
import { buildMessages, DEFAULT_CONTEXT_BUDGET } from '../runtime/contextBuilder.js'
import { selectTools } from '../runtime/toolPolicy.js'
import { extractCitations, validateCitations } from '../runtime/citations.js'
import { createModel } from '../runtime/modelFactory.js'
import { createWorkbenchRepository } from './sessionRepository.js'

/**
 * 对话工作台：会话、运行、工具面、上下文与事件流的装配层。
 * 所有重活都在 runtime/ 的纯模块里，这里只负责串联、落库与取消。
 */

export const SCENARIOS = ['chat', 'review', 'lab', 'retro']
export const RUN_TIMEOUT_MS = 3_600_000
export const DEFAULT_MAX_STEPS = 12

const RUN_STATUS_BY_REASON = {
  ok: 'done',
  cancelled: 'cancelled',
  budget: 'budget_exceeded',
  error: 'error',
}

const MESSAGE_STATUS_BY_REASON = {
  ok: 'done',
  cancelled: 'cancelled',
  budget: 'truncated',
  error: 'error',
}

function isLocalEndpoint(baseUrl) {
  if (!baseUrl) return false
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)(:|\/|$)/i.test(
    baseUrl,
  )
}

function normalizeScenario(value) {
  return SCENARIOS.includes(value) ? value : 'chat'
}

function normalizeTitle(input) {
  const text = String(input ?? '').replace(/\s+/g, ' ').trim()
  return text.length > 24 ? `${text.slice(0, 24)}…` : text
}

function toHistory(messages) {
  return (messages ?? [])
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .filter((message) => typeof message.content === 'string' && message.content.trim() !== '')
    .map((message) => ({ role: message.role, content: message.content }))
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   logger?: any,
 *   lifecycle?: any,
 *   model: any,
 *   exec?: any,
 *   guard: any,
 *   project?: any,
 *   search?: any,
 *   artifacts?: any,
 *   isOnline?: () => boolean,
 *   emit?: (channel: string, payload: Record<string, any>) => void,
 *   modelFactory?: typeof createModel,
 *   runLoop?: typeof runAgentLoop,
 *   createRepository?: (db: any) => any,
 *   createRegistry?: typeof createToolRegistry,
 *   fs?: typeof fsDefault,
 *   now?: () => number,
 *   maxSteps?: number,
 *   timeoutMs?: number,
 *   hasArtifacts?: boolean,
 *   hasNotes?: boolean,
 *   hasKnowledge?: boolean,
 * }} options
 */
export function createWorkbenchService(options) {
  const {
    getDatabase,
    logger = null,
    lifecycle = null,
    model,
    exec = null,
    guard,
    project = null,
    search = null,
    artifacts = null,
    notes = null,
    knowledge = null,
    isOnline = () => true,
    emit = () => {},
    modelFactory = createModel,
    runLoop = runAgentLoop,
    fs = fsDefault,
    now = () => Date.now(),
    maxSteps = DEFAULT_MAX_STEPS,
    timeoutMs = RUN_TIMEOUT_MS,
    hasArtifacts = null,
    hasNotes = null,
    hasKnowledge = null,
  } = options

  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '工作台缺少数据库入口')
  if (!guard) throw new AppError(ErrorCodes.INTERNAL_ERROR, '工作台缺少路径守卫')

  const createRepository = options.createRepository ?? ((db) => createWorkbenchRepository(db))
  const createRegistry = options.createRegistry ?? createToolRegistry
  const artifactsAvailable = hasArtifacts ?? Boolean(artifacts)
  const notesAvailable = hasNotes ?? Boolean(notes)
  const knowledgeAvailable = hasKnowledge ?? Boolean(knowledge)

  /** @type {{ db: any, store: any }|null} */
  let cache = null
  /** @type {Map<string, any>} */
  const activeRuns = new Map()

  function hasDatabase() {
    try {
      return Boolean(getDatabase())
    } catch {
      return false
    }
  }

  function repository() {
    const db = getDatabase()
    if (!db) {
      throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法保存会话与运行记录')
    }
    if (!cache || cache.db !== db) {
      cache = { db, store: createRepository(db) }
    }
    return cache.store
  }

  /** 项目记录：优先按项目编号取，取不到时回落到当前项目 */
  function projectRecord(projectId) {
    if (!projectId) return null
    try {
      const list = project?.status?.().projects ?? []
      const found = list.find((item) => item.id === projectId)
      if (found) return found
    } catch {
      // 忽略项目服务异常，按未绑定处理
    }
    try {
      const current = project?.currentProject?.()
      return current?.id === projectId ? current : null
    } catch {
      return null
    }
  }

  function projectRootOf(projectId) {
    if (!projectId) return null
    try {
      return project?.getProjectRoot?.(projectId) ?? null
    } catch {
      return null
    }
  }

  function contextFlags(projectId, record) {
    const root = projectRootOf(projectId)
    return {
      hasProject: Boolean(root),
      hasIndex: Boolean(root && record?.indexStatus === 'ready' && search),
      hasArtifacts: artifactsAvailable,
      hasNotes: notesAvailable,
      hasKnowledge: knowledgeAvailable,
    }
  }

  function mapPermissions(input) {
    return {
      allowWrite: input?.allowWrite === true,
      allowExec: input?.allowExec === true,
    }
  }

  function listSessions(query = {}) {
    const projectId =
      typeof query.projectId === 'string' && query.projectId !== '' ? query.projectId : null
    return repository().listSessions(projectId, query.limit ?? 50)
  }

  function createSession(input = {}) {
    const scenario = normalizeScenario(input.scenario)
    const projectId =
      typeof input.projectId === 'string' && input.projectId !== '' ? input.projectId : null
    const session = repository().createSession({
      id: randomUUID(),
      projectId,
      scenario,
      title: normalizeTitle(input.title) || '新会话',
      createdAt: now(),
      updatedAt: now(),
    })
    logger?.info('会话已创建', { sessionId: session.id, projectId, scenario })
    return session
  }

  function getSession(input = {}) {
    const store = repository()
    const sessionId = input.sessionId
    if (typeof sessionId !== 'string' || sessionId === '') {
      throw new AppError(ErrorCodes.SESSION_NOT_FOUND, '未提供会话编号')
    }
    const session = store.getSession(sessionId)
    if (!session) throw new AppError(ErrorCodes.SESSION_NOT_FOUND, '会话不存在或已删除')

    return {
      session,
      messages: store.listMessages(sessionId, input.limit ?? 200),
      runs: store.listRuns(sessionId, 10),
    }
  }

  function renameSession(input = {}) {
    const store = repository()
    const session = store.getSession(input.sessionId)
    if (!session) throw new AppError(ErrorCodes.SESSION_NOT_FOUND, '会话不存在或已删除')
    const title = normalizeTitle(input.title)
    if (!title) throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, '会话标题不能为空')
    store.renameSession(session.id, title, now())
    return store.getSession(session.id)
  }

  /** 会话信息里的工具清单：可预先查看，不必真跑一次 */
  function toolsPreview(input = {}) {
    const scenario = normalizeScenario(input.scenario)
    const record = projectRecord(input.projectId)
    const flags = contextFlags(input.projectId, record)
    return selectTools({ scenario, permissions: mapPermissions(input.permissions), context: flags })
  }

  /**
   * 读文件供引用跳转使用（只读、走守卫、限流大小）
   */
  function readFileForView(input = {}) {
    const projectId = input.projectId ?? null
    if (typeof input.path !== 'string' || input.path.trim() === '') {
      throw new AppError(ErrorCodes.PATH_INVALID, '未提供文件路径')
    }
    const resolved = guard.resolve(input.path, { op: 'read', projectId })
    let stat
    try {
      stat = fs.statSync(resolved.realPath)
    } catch {
      throw new AppError(ErrorCodes.PATH_INVALID, '文件不存在或不可读取')
    }
    if (!stat.isFile()) throw new AppError(ErrorCodes.PATH_INVALID, '目标不是文件')
    if (stat.size > 512 * 1024) {
      throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, '文件超过 512KB，暂不支持预览')
    }
    const content = fs.readFileSync(resolved.realPath, 'utf8')
    return {
      path: resolved.relPath,
      content,
      totalLines: content.split(/\r?\n/).length,
    }
  }

  /**
   * 发起一次运行：同步返回运行编号，模型与工具在后台执行
   */
  function startRun(input = {}) {
    const text = typeof input.input === 'string' ? input.input.trim() : ''
    if (text === '') throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, '请输入要问的内容')
    if (text.length > 20_000) {
      throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, '单次输入过长，请拆分后再提问')
    }

    const store = repository()
    const scenario = normalizeScenario(input.scenario)

    let session = null
    if (typeof input.sessionId === 'string' && input.sessionId !== '') {
      session = store.getSession(input.sessionId)
      if (!session) throw new AppError(ErrorCodes.SESSION_NOT_FOUND, '会话不存在或已删除')
      if (scenario !== session.scenario) session = { ...session, scenario }
    }

    const requestedProjectId =
      typeof input.projectId === 'string' && input.projectId !== '' ? input.projectId : null
    const projectId = requestedProjectId ?? session?.projectId ?? null

    if (!session) {
      session = store.createSession({
        id: randomUUID(),
        projectId,
        scenario,
        title: normalizeTitle(text) || '新会话',
        createdAt: now(),
        updatedAt: now(),
      })
    } else {
      store.touchSession(session.id, now())
    }

    // 模型与网络检查放在落库之前，避免留下半截运行
    const modelConfig = model.resolveForScenario(scenario)
    if (!isLocalEndpoint(modelConfig.baseUrl) && !isOnline()) {
      throw new AppError(
        ErrorCodes.MODEL_OFFLINE,
        '当前无网络，模型不可用；请恢复网络或改用本地端点。',
      )
    }

    const record = projectRecord(projectId)
    const flags = contextFlags(projectId, record)
    const permissions = mapPermissions(input.permissions)
    const toolSelection = selectTools({ scenario, permissions, context: flags })

    const history = toHistory(store.listMessages(session.id, 200))
    const budget = {
      maxSteps: Number.isInteger(input.budget?.maxSteps) ? input.budget.maxSteps : maxSteps,
      maxTokens: Number.isFinite(input.budget?.maxTokens) ? input.budget.maxTokens : null,
      timeoutMs,
    }

    const built = buildMessages({
      scenario,
      userInput: text,
      project: flags.hasProject ? record : null,
      hasIndex: flags.hasIndex,
      indexHits: [],
      selection: input.context?.selection ?? {},
      notes: [],
      history,
      budgetTokens: Number.isFinite(input.budget?.contextTokens)
        ? input.budget.contextTokens
        : DEFAULT_CONTEXT_BUDGET,
    })

    const runId = randomUUID()
    const assistantId = randomUUID()

    store.createRun({
      id: runId,
      sessionId: session.id,
      projectId,
      scenario,
      startedAt: now(),
    })
    store.addMessage({
      id: randomUUID(),
      sessionId: session.id,
      role: 'user',
      content: text,
      status: 'done',
      createdAt: now(),
    })
    store.addMessage({
      id: assistantId,
      sessionId: session.id,
      role: 'assistant',
      content: '',
      thinking: '',
      status: 'streaming',
      createdAt: now() + 1,
    })

    if (!session.title || session.title === '新会话') {
      store.renameSession(session.id, normalizeTitle(text) || '新会话', now())
    }

    const registry = createRegistry({
      guard,
      exec,
      project,
      search,
      artifacts,
      notes,
      knowledge,
      requestApproval: exec?.requestApproval ?? null,
      logger,
      fs,
    })
    const toolDefs = registry.toLangChainTools(toolSelection.ids)
    const chatModel = modelFactory({ ...modelConfig, timeoutMs })
    const events = createEventStream({ runId, emit, now })
    const controller = new AbortController()

    const active = {
      runId,
      sessionId: session.id,
      projectId,
      scenario,
      controller,
      processIds: new Set(),
      assistantId,
      startedAt: now(),
    }
    activeRuns.set(runId, active)

    const executeTool = async (name, args) => {
      if (controller.signal.aborted) {
        throw new AppError(ErrorCodes.RUN_CANCELLED, '运行已取消')
      }
      try {
        return await registry.execute(name, args, {
          runId,
          sessionId: session.id,
          projectId,
          processIds: active.processIds,
          signal: controller.signal,
          emit: (type, payload) => events.push(type, payload),
        })
      } catch (error) {
        // 工具失败要能事后定位：记下工具名、错误码与关键参数
        logger?.warn('工具调用失败', {
          runId,
          tool: name,
          code: error?.code ?? 'TOOL_ERROR',
          message: error?.message ?? '工具执行失败',
          target: args?.path ?? args?.query ?? args?.name ?? null,
        })
        throw error
      }
    }

    const persist = async (result) => {
      const root = projectRootOf(projectId)
      const citations = validateCitations(extractCitations(result.content), {
        projectRoot: root,
        fs,
      })
      const notice = result.notice ? `\n\n> ${result.notice}` : ''
      const status = MESSAGE_STATUS_BY_REASON[result.reason] ?? 'error'

      try {
        store.finishMessage({
          id: assistantId,
          content: `${result.content}${notice}`,
          thinking: result.thinking,
          status,
          meta: {
            runId,
            scenario,
            steps: result.steps,
            truncated: result.truncated,
            reason: result.reason,
            notice: result.notice ?? null,
            citations,
            tools: toolSelection.ids,
          },
          tokensIn: result.usage?.inputTokens || null,
          tokensOut: result.usage?.outputTokens || null,
        })
        store.finishRun({
          id: runId,
          status: RUN_STATUS_BY_REASON[result.reason] ?? 'error',
          steps: result.steps,
          truncated: result.truncated,
          tokensIn: result.usage?.inputTokens || null,
          tokensOut: result.usage?.outputTokens || null,
          errorCode: result.error?.code ?? null,
          endedAt: now(),
        })
      } catch (error) {
        logger?.warn('运行结果落库失败', { runId, message: error?.message })
      }

      if (result.usage && (result.usage.inputTokens || result.usage.outputTokens)) {
        model.recordUsage?.({
          runId,
          providerId: modelConfig.providerId,
          model: modelConfig.model,
          usage: {
            input_tokens: result.usage.inputTokens,
            output_tokens: result.usage.outputTokens,
          },
        })
      }

      if (result.notice) events.push('content', { text: notice })
      logger?.info('运行结束', {
        runId,
        reason: result.reason,
        steps: result.steps,
        truncated: result.truncated,
      })
    }

    Promise.resolve()
      .then(() =>
        runLoop({
          model: chatModel,
          messages: built.messages,
          toolDefs,
          executeTool,
          events,
          budget,
          signal: controller.signal,
          redact: (target) => guard.redact(target, { projectId }),
          onFinish: persist,
        }),
      )
      .catch((error) => {
        logger?.error('运行异常退出', { runId, message: error?.message })
        events.push('error', {
          code: error?.code ?? 'INTERNAL_ERROR',
          message: error?.message ?? '运行异常',
        })
        events.done('error')
      })
      .finally(() => {
        activeRuns.delete(runId)
      })

    return {
      runId,
      sessionId: session.id,
      scenario,
      tools: toolSelection,
      context: {
        tokens: built.tokens,
        dropped: built.dropped,
        projectBound: built.projectBound,
      },
      model: {
        providerId: modelConfig.providerId ?? null,
        model: modelConfig.model,
        apiFormat: modelConfig.apiFormat,
      },
    }
  }

  /** 取消运行：立即中断模型流，并停止本次运行创建的子进程 */
  function cancelRun(runId) {
    const active = activeRuns.get(runId)
    if (!active) return { ok: true, alreadyFinished: true }

    active.controller.abort('cancelled')

    // 还在等审批的工具：撤销审批，避免运行被挂起到审批超时
    try {
      for (const item of exec?.pendingApprovals?.() ?? []) {
        if (item.runId !== runId) continue
        try {
          exec.approve({ approvalId: item.approvalId, decision: 'deny' })
        } catch {
          // 单个审批取消失败不影响其余收尾
        }
      }
    } catch (error) {
      logger?.warn('取消运行时撤销审批失败', { runId, message: error?.message })
    }

    for (const processId of active.processIds) {
      try {
        exec?.stop?.(processId)
      } catch (error) {
        logger?.warn('取消运行时停止进程失败', { processId, message: error?.message })
      }
    }
    active.processIds.clear()
    logger?.info('运行已取消', { runId })
    return { ok: true, alreadyFinished: false }
  }

  function activeRunCount() {
    return activeRuns.size
  }

  /** 退出清理：中断全部运行，不阻塞退出 */
  function dispose() {
    for (const runId of [...activeRuns.keys()]) {
      try {
        cancelRun(runId)
      } catch {
        // 退出阶段忽略
      }
    }
  }

  if (lifecycle?.onCleanup) {
    lifecycle.onCleanup(() => dispose(), 'workbench:cancel-runs')
  }

  return {
    hasDatabase,
    listSessions,
    createSession,
    getSession,
    renameSession,
    toolsPreview,
    startRun,
    cancelRun,
    readFileForView,
    activeRunCount,
    dispose,
  }
}
