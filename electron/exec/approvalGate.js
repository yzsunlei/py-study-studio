import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'

/**
 * 审批门：所有 ask 级请求必须经人工批准，5 分钟无响应视为拒绝（fail-closed）。
 * 本模块不依赖 Electron：请求通过 onRequest 推给渲染层，决策由 decide 回填。
 */

export const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000
export const APPROVAL_DECISIONS = ['approve', 'deny']

/**
 * @param {{
 *   timeoutMs?: number,
 *   onRequest?: (event: Record<string, any>) => void,
 *   onDecision?: (event: Record<string, any>) => void,
 *   now?: () => number,
 *   logger?: { warn: Function, info: Function }|null,
 *   setTimer?: typeof setTimeout,
 *   clearTimer?: typeof clearTimeout,
 * }} [options]
 */
export function createApprovalGate(options = {}) {
  const {
    timeoutMs = APPROVAL_TIMEOUT_MS,
    onRequest = () => {},
    onDecision = () => {},
    now = () => Date.now(),
    logger = null,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = options

  /** @type {Map<string, { event: Record<string, any>, resolve: Function, timer: any }>} */
  const pending = new Map()

  function finish(approvalId, decision, reason) {
    const entry = pending.get(approvalId)
    if (!entry) return null
    pending.delete(approvalId)
    if (entry.timer) clearTimer(entry.timer)

    const event = {
      approvalId,
      decision,
      reason,
      decidedAt: now(),
      kind: entry.event.kind,
      processId: entry.event.processId ?? null,
      runId: entry.event.runId ?? null,
    }

    try {
      onDecision(event)
    } catch (error) {
      logger?.warn('审批决策回调失败', { message: error?.message })
    }

    entry.resolve({ approvalId, decision, reason, decidedAt: event.decidedAt })
    return event
  }

  /**
   * 发起审批，resolve 为 { decision, reason, decidedAt }
   * @param {{ id?: string, runId?: string|null, processId?: string|null, kind?: 'command'|'write'|'delete', payload?: Record<string, any>, risks?: string[], rememberable?: boolean }} request
   */
  function request(request = {}) {
    const approvalId = request.id ?? randomUUID()
    const kind = request.kind ?? 'command'
    // 安装类命令始终逐次确认，不提供"本会话记住"
    const rememberable = request.rememberable === true && kind === 'command' && !(request.risks ?? []).includes('supply-chain')

    const event = {
      approvalId,
      kind,
      processId: request.processId ?? null,
      runId: request.runId ?? null,
      payload: request.payload ?? {},
      risks: Array.isArray(request.risks) ? request.risks : [],
      rememberable,
      createdAt: now(),
      timeoutMs,
    }

    return new Promise((resolve) => {
      const timer =
        timeoutMs > 0
          ? setTimer(() => {
              logger?.warn('审批超时自动拒绝', { approvalId, kind })
              finish(approvalId, 'deny', 'timeout')
            }, timeoutMs)
          : null

      pending.set(approvalId, { event, resolve, timer })

      try {
        onRequest(event)
      } catch (error) {
        logger?.warn('审批请求推送失败', { message: error?.message })
      }
    })
  }

  /**
   * @param {string} approvalId
   * @param {'approve'|'deny'} decision
   */
  function decide(approvalId, decision) {
    if (typeof approvalId !== 'string' || approvalId === '') {
      throw new AppError(ErrorCodes.EXEC_INVALID, '未提供审批编号')
    }
    if (!APPROVAL_DECISIONS.includes(decision)) {
      throw new AppError(ErrorCodes.EXEC_INVALID, `不支持的审批结论：${String(decision)}`)
    }
    return finish(approvalId, decision, 'user') !== null
  }

  function listPending() {
    return [...pending.values()].map((entry) => entry.event)
  }

  /** 退出时拒绝所有未决请求，不留下悬挂 Promise */
  function dispose() {
    for (const approvalId of [...pending.keys()]) {
      finish(approvalId, 'deny', 'shutdown')
    }
  }

  return { request, decide, listPending, dispose, size: () => pending.size }
}

/**
 * 审批记录持久化：失败只记日志，不阻塞执行主流程。
 * @param {{ getDatabase?: () => any, logger?: any, now?: () => number }} options
 */
export function createApprovalStore(options = {}) {
  const { getDatabase = () => null, logger = null, now = () => Date.now() } = options

  function db() {
    try {
      return getDatabase() ?? null
    } catch {
      return null
    }
  }

  /**
   * @param {{ approvalId: string, kind: string, processId?: string|null, runId?: string|null, payload?: any, risks?: string[] }} event
   */
  function save(event) {
    const database = db()
    if (!database) return
    try {
      database
        .prepare(
          `INSERT OR REPLACE INTO approvals
             (id, run_id, process_id, kind, payload_json, risks_json, decision, reason, decided_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
        )
        .run(
          event.approvalId,
          event.runId ?? null,
          event.processId ?? null,
          event.kind,
          JSON.stringify(event.payload ?? {}),
          JSON.stringify(event.risks ?? []),
          now(),
        )
    } catch (error) {
      logger?.warn('审批记录写入失败', { message: error?.message })
    }
  }

  /**
   * @param {{ approvalId: string, decision: string, reason?: string, decidedAt?: number }} event
   */
  function decide(event) {
    const database = db()
    if (!database) return
    try {
      database
        .prepare('UPDATE approvals SET decision = ?, reason = ?, decided_at = ? WHERE id = ?')
        .run(event.decision, event.reason ?? null, event.decidedAt ?? now(), event.approvalId)
    } catch (error) {
      logger?.warn('审批结果写入失败', { message: error?.message })
    }
  }

  return { save, decide }
}
