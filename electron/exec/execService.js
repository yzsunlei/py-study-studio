import path from 'node:path'
import { AppError, ErrorCodes } from '../errors.js'
import { evaluateCommand } from './commandPolicy.js'
import { APPROVAL_TIMEOUT_MS, createApprovalGate, createApprovalStore } from './approvalGate.js'
import { TERMINAL_STATUSES, createProcessRegistry } from './processRegistry.js'
import { createSpawnRunner, killProcessTree } from './spawnRunner.js'
import { createPortScanner, parsePortFromOutput } from './portScanner.js'
import { createPtyRunner } from './ptyRunner.js'

/** 长驻服务启动 10 秒后仍无端口输出时按 PID 反查 */
const PORT_FALLBACK_MS = 10_000
/** 退出清理：最多等 3 秒，随后强制结束 */
const DISPOSE_GRACE_MS = 3000

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isPidAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * 执行服务：策略 → 审批 → 进程注册 → 输出/端口 → 生命周期清理。
 * 所有依赖可注入，便于单测绕过 Electron、数据库与原生模块。
 */
export function createExecService(options = {}) {
  const {
    logger = null,
    lifecycle = null,
    workspace = null,
    guard = null,
    getProjectRoot = () => workspace?.getWorkspacePath?.() ?? null,
    getLogDir = () => workspace?.getStatus?.().dirs?.logs ?? null,
    getDatabase = () => workspace?.getDatabase?.() ?? null,
    emit = () => {},
    now = () => Date.now(),
    platform = process.platform,
    approvalTimeoutMs = APPROVAL_TIMEOUT_MS,
    ringLimit = 2000,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = options

  const registry =
    options.registry ??
    createProcessRegistry({ getDatabase, getLogDir, logger, now, ringLimit })
  const runner = options.spawnRunner ?? createSpawnRunner({ logger, platform, now, setTimer, clearTimer })
  const pty = options.ptyRunner ?? createPtyRunner({ logger, platform })
  const scanner = options.portScanner ?? createPortScanner({ platform })
  const approvalStore = options.approvalStore ?? createApprovalStore({ getDatabase, logger, now })

  const approval =
    options.approvalGate ??
    createApprovalGate({
      timeoutMs: approvalTimeoutMs,
      logger,
      now,
      setTimer,
      clearTimer,
      onRequest: (event) => {
        approvalStore.save(event)
        emit('approval:request', event)
      },
      onDecision: (event) => {
        approvalStore.decide(event)
        emit('approval:decision', event)
      },
    })

  /** @type {Map<string, { stop?: Function, kill?: Function, write?: Function, resize?: Function }>} */
  const active = new Map()
  /** @type {Map<string, any>} */
  const portTimers = new Map()
  /** @type {Map<string, ((record: any) => void)[]>} */
  const exitWaiters = new Map()
  let disposed = false

  function stateEvent(record) {
    return {
      processId: record.id,
      status: record.status,
      pid: record.pid ?? null,
      port: record.port ?? null,
      exitCode: record.exitCode ?? null,
      errorCode: record.errorCode ?? null,
    }
  }

  function emitState(record) {
    emit('exec:state', stateEvent(record))
    if (!record || !TERMINAL_STATUSES.has(record.status)) return
    const waiters = exitWaiters.get(record.id)
    if (!waiters) return
    exitWaiters.delete(record.id)
    for (const resolve of waiters) resolve(record)
  }

  /** 等待进程进入终态：克隆等需要退出码后再决定下一步的场景使用 */
  function waitForExit(processId) {
    const record = registry.get(processId)
    if (!record) return Promise.reject(new AppError(ErrorCodes.EXEC_NOT_FOUND, '进程记录不存在'))
    if (TERMINAL_STATUSES.has(record.status)) return Promise.resolve(record)
    return new Promise((resolve) => {
      const waiters = exitWaiters.get(processId) ?? []
      waiters.push(resolve)
      exitWaiters.set(processId, waiters)
    })
  }

  function clearPortTimer(id) {
    const timer = portTimers.get(id)
    if (timer) {
      clearTimer(timer)
      portTimers.delete(id)
    }
  }

  /**
   * 解析工作目录：优先走 03 的路径守卫；克隆等受控场景由调用方给定已校验的根
   */
  function resolveCwd(cwd, context) {
    const root = context.rootPath ?? getProjectRoot(context.projectId)
    if (!root) throw new AppError(ErrorCodes.EXEC_NO_PROJECT, '请先打开一个项目')

    if (!context.rootPath && guard && typeof guard.resolve === 'function') {
      return guard.resolve(cwd, { op: 'exec_cwd', projectId: context.projectId, runId: context.runId })
    }

    const target = path.resolve(root, cwd ?? '.')
    const rel = path.relative(root, target)
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new AppError(ErrorCodes.EXEC_CWD_OUTSIDE, '工作目录不在项目根内')
    }
    return { realPath: target, relPath: rel.split(path.sep).join('/') || '.', display: rel || '.' }
  }

  function summary(record, extra = {}) {
    return {
      processId: record.id,
      status: record.status,
      pid: record.pid ?? null,
      kind: record.kind ?? 'build',
      port: record.port ?? null,
      code: record.errorCode ?? null,
      verdict: extra.verdict ?? (record.status === 'rejected' ? 'deny' : 'allow'),
      risks: extra.risks ?? [],
      reasons: extra.reasons ?? (record.errorMessage ? [record.errorMessage] : []),
      timeoutMs: extra.timeoutMs ?? 0,
      ...(extra.owner ? { owner: extra.owner } : {}),
    }
  }

  function rejectRecord(id, code, reasons, verdict = 'deny', extra = {}) {
    const record = registry.transition(id, 'rejected', {
      errorCode: code,
      errorMessage: reasons.join('；'),
    })
    emitState(record)
    return summary(record, { verdict, risks: extra.risks ?? [], reasons, timeoutMs: extra.timeoutMs ?? 0, owner: extra.owner })
  }

  function detectPort(id, chunk) {
    const record = registry.get(id)
    if (!record || record.port || record.status !== 'running') return
    const port = parsePortFromOutput(chunk)
    if (!port) return
    const updated = registry.update(id, { port })
    emitState(updated)
  }

  function schedulePortFallback(id, pid, kind) {
    if (kind !== 'daemon' || !pid) return
    const timer = setTimer(async () => {
      portTimers.delete(id)
      const record = registry.get(id)
      if (!record || record.port || record.status !== 'running') return
      try {
        const ports = await scanner.findByPid(pid)
        if (ports.length === 0) return
        const current = registry.get(id)
        if (!current || current.port) return
        emitState(registry.update(id, { port: ports[0] }))
      } catch (error) {
        logger?.warn('端口反查失败', { message: error?.message })
      }
    }, PORT_FALLBACK_MS)
    portTimers.set(id, timer)
  }

  function finalize(id, info, evaluation) {
    clearPortTimer(id)
    active.delete(id)

    const record = registry.get(id)
    if (!record || TERMINAL_STATUSES.has(record.status)) {
      if (record) emitState(record)
      return
    }

    let status = 'done'
    if (info.timedOut) status = 'timed_out'
    else if (info.stoppedByUser) status = 'stopped'

    const patch = {
      exitCode: info.code ?? null,
      endedAt: now(),
    }
    if (info.error) {
      patch.errorCode = ErrorCodes.EXEC_SPAWN_FAILED
      patch.errorMessage = info.error?.message ?? '命令启动失败'
    }

    try {
      const updated = registry.transition(id, status, patch)
      emitState(updated)
    } catch (error) {
      logger?.warn('进程收尾状态写入失败', { processId: id, message: error?.message })
      emitState(registry.get(id))
    }

    logger?.info('进程结束', {
      processId: id,
      status,
      exitCode: info.code ?? null,
      durationMs: info.durationMs ?? null,
      timedOut: Boolean(info.timedOut),
    })
    if (evaluation) {
      // 保留判决信息在日志里，便于复盘被拒绝/超时的命令
      logger?.debug('进程判决', { processId: id, verdict: evaluation.verdict, risks: evaluation.risks })
    }
  }

  function startSpawn(id, command, cwd, evaluation) {
    const holder = {
      stop: (reason) => holder.handle?.stop?.(reason) ?? false,
      handle: null,
    }
    active.set(id, holder)

    holder.handle = runner.start({
      command,
      cwd,
      timeoutMs: evaluation.timeoutMs,
      onSpawn: ({ pid }) => {
        try {
          emitState(registry.transition(id, 'running', { pid }))
        } catch (error) {
          logger?.warn('进程状态写入失败', { processId: id, message: error?.message })
        }
        schedulePortFallback(id, pid, evaluation.kind)
      },
      onOutput: (stream, chunk) => {
        registry.appendOutput(id, stream, chunk)
        emit('exec:output', { processId: id, stream, chunk })
        detectPort(id, chunk)
      },
      onExit: (info) => finalize(id, info, evaluation),
    })
  }

  async function startPty(id, command, cwd, evaluation) {
    const holder = { handle: null, write: null, resize: null, stop: () => holder.handle?.kill?.() }

    try {
      const term = await pty.open({
        command,
        cwd,
        onData: (data) => {
          registry.appendOutput(id, 'stdout', data)
          emit('exec:output', { processId: id, stream: 'stdout', chunk: data })
          detectPort(id, data)
        },
        onExit: (info) =>
          finalize(
            id,
            {
              code: info.code,
              signal: info.signal,
              error: null,
              reason: null,
              timedOut: false,
              stoppedByUser: false,
              durationMs: 0,
            },
            evaluation,
          ),
      })
      holder.handle = term
      holder.write = term.write
      holder.resize = term.resize
      active.set(id, holder)
    } catch (error) {
      const record = registry.transition(id, 'done', {
        errorCode: error?.code ?? ErrorCodes.EXEC_PTY_UNAVAILABLE,
        errorMessage: error?.message ?? '交互式终端不可用',
      })
      emitState(record)
      return summary(record, { verdict: evaluation.verdict, risks: evaluation.risks, reasons: [record.errorMessage] })
    }

    const current = registry.get(id)
    if (current && !TERMINAL_STATUSES.has(current.status)) {
      try {
        emitState(registry.transition(id, 'running', { pid: holder.handle.pid ?? null }))
      } catch (error) {
        logger?.warn('PTY 状态写入失败', { processId: id, message: error?.message })
      }
      schedulePortFallback(id, holder.handle.pid ?? null, evaluation.kind)
    }

    return summary(registry.get(id), {
      verdict: evaluation.verdict,
      risks: evaluation.risks,
      reasons: evaluation.reasons,
      timeoutMs: evaluation.timeoutMs,
    })
  }

  /**
   * 执行一条命令：判决 →（必要时）审批 → 启动
   * @param {{ command: string, cwd?: string, projectId?: string|null, runId?: string|null, viaPty?: boolean, port?: number|null, rootPath?: string|null }} request
   */
  async function run(request = {}) {
    const command = typeof request.command === 'string' ? request.command.trim() : ''
    if (command === '') throw new AppError(ErrorCodes.EXEC_INVALID, '命令不能为空')
    if (command.length > 4000) throw new AppError(ErrorCodes.EXEC_INVALID, '命令过长')

    const projectId = request.projectId ?? null
    const runId = request.runId ?? null
    // rootPath 只供主进程内部受控场景（如克隆）使用，IPC 层会剥离
    const rootPath = typeof request.rootPath === 'string' && request.rootPath !== '' ? request.rootPath : null
    const projectRoot = rootPath ?? getProjectRoot(projectId)

    if (!projectRoot) {
      throw new AppError(ErrorCodes.EXEC_NO_PROJECT, '请先打开一个项目')
    }

    const record = registry.create({ cmd: command, cwd: '.', projectId, runId, kind: 'build' })
    const id = record.id
    emitState(record)

    let resolved
    try {
      resolved = resolveCwd(request.cwd ?? '.', { projectId, runId, rootPath })
    } catch (error) {
      return rejectRecord(id, ErrorCodes.EXEC_CWD_OUTSIDE, [error?.message ?? '工作目录不在项目根内'])
    }
    registry.update(id, { cwd: resolved.relPath || '.' })

    registry.transition(id, 'policy_check')

    const evaluation = evaluateCommand({
      command,
      cwd: resolved.relPath || '.',
      projectId,
      projectRoot,
    })
    registry.update(id, { kind: evaluation.kind })
    emitState(registry.get(id))

    if (evaluation.verdict === 'deny') {
      return rejectRecord(id, evaluation.code ?? 'EXEC_POLICY_DENIED', evaluation.reasons, 'deny', {
        risks: evaluation.risks,
      })
    }

    if (evaluation.verdict === 'ask') {
      registry.transition(id, 'awaiting_approval')
      emitState(registry.get(id))

      const decision = await approval.request({
        runId,
        processId: id,
        kind: 'command',
        risks: evaluation.risks,
        // 安装类命令始终逐次确认，不提供"本会话记住"
        rememberable: false,
        payload: {
          command,
          cwd: resolved.relPath || '.',
          kind: evaluation.kind,
          timeoutMs: evaluation.timeoutMs,
          risks: evaluation.risks,
          reasons: evaluation.reasons,
          viaPty: Boolean(request.viaPty),
        },
      })

      if (decision.decision !== 'approve') {
        const reason = decision.reason === 'timeout' ? '审批超时，已自动拒绝' : '已拒绝执行'
        return rejectRecord(id, ErrorCodes.EXEC_APPROVAL_REJECTED, [reason], 'ask', {
          risks: evaluation.risks,
          timeoutMs: evaluation.timeoutMs,
        })
      }
    }

    if (request.port) {
      try {
        const owner = await scanner.findOwner(Number(request.port))
        if (owner) {
          return rejectRecord(
            id,
            ErrorCodes.EXEC_PORT_IN_USE,
            [`端口 ${request.port} 已被占用`],
            'deny',
            { owner, risks: evaluation.risks },
          )
        }
      } catch (error) {
        logger?.warn('端口预检失败', { message: error?.message })
      }
    }

    registry.transition(id, 'spawning')
    emitState(registry.get(id))

    if (request.viaPty) return startPty(id, command, resolved.realPath, evaluation)

    startSpawn(id, command, resolved.realPath, evaluation)
    return summary(registry.get(id), {
      verdict: evaluation.verdict,
      risks: evaluation.risks,
      reasons: evaluation.reasons,
      timeoutMs: evaluation.timeoutMs,
    })
  }

  /**
   * 停止进程：用户主动停止优先立即置 stopped，不等待 exit 事件
   * @param {string} processId
   */
  function stop(processId) {
    const record = registry.get(processId)
    if (!record) throw new AppError(ErrorCodes.EXEC_NOT_FOUND, '进程记录不存在')
    if (TERMINAL_STATUSES.has(record.status)) return { ok: true, status: record.status }

    const handle = active.get(processId)
    try {
      if (handle?.stop) handle.stop('user')
      else if (record.pid) killProcessTree(record.pid, { force: true, platform, logger })
    } catch (error) {
      logger?.warn('停止进程失败', { processId, message: error?.message })
    }

    // 还在等审批的请求：撤销审批，run() 会把它记为 rejected
    if (record.status === 'awaiting_approval') {
      for (const item of approval.listPending()) {
        if (item.processId === processId) approval.decide(item.approvalId, 'deny')
      }
    }

    clearPortTimer(processId)

    if (['running', 'spawning'].includes(record.status)) {
      try {
        emitState(registry.transition(processId, 'stopped'))
      } catch (error) {
        logger?.warn('停止状态写入失败', { processId, message: error?.message })
      }
    }

    return { ok: true, status: 'stopped' }
  }

  function list(query = {}) {
    return registry.list({
      projectId: query.projectId ?? null,
      activeOnly: query.activeOnly === true,
      limit: query.limit ?? 50,
    })
  }

  function output(processId) {
    return registry.recentOutput(processId)
  }

  function logs(query = {}) {
    return registry.readLog(query.processId, { offset: query.offset ?? 0, limit: query.limit ?? 500 })
  }

  function pendingApprovals() {
    return approval.listPending()
  }

  /** 供上层（如写入工具）复用同一审批通道；resolve 为 {approvalId, decision, reason} */
  function requestApproval(request = {}) {
    return approval.request(request)
  }

  function approve(request = {}) {
    const ok = approval.decide(request.approvalId, request.decision)
    return { ok }
  }

  function orphans() {
    return registry.list({ limit: 200 }).filter((record) => record.status === 'orphaned')
  }

  /** 启动时调用：把上次会话未结束的记录标记为 orphaned */
  function markOrphaned() {
    const count = registry.markOrphaned()
    return { count, orphans: orphans() }
  }

  /**
   * 清理遗留记录：kill = 尽力结束残留 PID 再清记录；forget = 仅清除记录
   * @param {{ mode?: 'kill'|'forget' }} [request]
   */
  async function cleanup(request = {}) {
    const mode = request.mode === 'kill' ? 'kill' : 'forget'
    const targets = registry.list({ limit: 200 }).filter((record) => record.status === 'orphaned')
    const failed = []
    let handled = 0

    for (const record of targets) {
      if (mode === 'kill' && record.pid) {
        try {
          killProcessTree(record.pid, { force: true, platform, logger })
          await delay(300)
          if (isPidAlive(record.pid)) {
            failed.push({ id: record.id, pid: record.pid, reason: '进程仍存活或无权限结束，已仅清除记录' })
          }
        } catch (error) {
          failed.push({ id: record.id, pid: record.pid, reason: error?.message ?? '结束进程失败，已仅清除记录' })
        }
      }
      registry.remove(record.id)
      handled += 1
    }

    logger?.info('遗留进程清理完成', { mode, handled, failed: failed.length })
    return { mode, handled, failed }
  }

  async function checkPort(port) {
    return { owner: await scanner.findOwner(Number(port)) }
  }

  function stopPid(pid) {
    const target = Number(pid)
    if (!Number.isInteger(target) || target <= 0) {
      throw new AppError(ErrorCodes.EXEC_INVALID, '无效的 PID')
    }
    return { ok: killProcessTree(target, { force: true, platform, logger }) }
  }

  function ptyWrite(request = {}) {
    const handle = active.get(request.processId)
    if (!handle?.write) throw new AppError(ErrorCodes.EXEC_NOT_FOUND, '交互式终端不存在')
    handle.write(String(request.data ?? ''))
    return { ok: true }
  }

  function ptyResize(request = {}) {
    const handle = active.get(request.processId)
    if (!handle?.resize) throw new AppError(ErrorCodes.EXEC_NOT_FOUND, '交互式终端不存在')
    handle.resize(Number(request.cols) || 100, Number(request.rows) || 30)
    return { ok: true }
  }

  /** 退出清理：停止所有非终态进程，最多等 3 秒后强制结束 */
  async function dispose() {
    if (disposed) return
    disposed = true

    approval.dispose()
    for (const timer of portTimers.values()) clearTimer(timer)
    portTimers.clear()

    const records = registry.list({ activeOnly: true, limit: 200 })
    for (const record of records) {
      const handle = active.get(record.id)
      try {
        if (handle?.stop) handle.stop('user')
        else if (record.pid) killProcessTree(record.pid, { force: true, platform, logger })
      } catch (error) {
        logger?.warn('退出停止进程失败', { processId: record.id, message: error?.message })
      }
    }

    if (records.length > 0) {
      const deadline = now() + DISPOSE_GRACE_MS
      while (now() < deadline) {
        if (registry.list({ activeOnly: true, limit: 200 }).length === 0) break
        await delay(100)
      }
    }

    for (const record of registry.list({ activeOnly: true, limit: 200 })) {
      try {
        if (record.pid) killProcessTree(record.pid, { force: true, platform, logger })
        if (['running', 'spawning'].includes(record.status)) registry.transition(record.id, 'stopped')
        else registry.transition(record.id, 'rejected', { errorCode: ErrorCodes.EXEC_APPROVAL_REJECTED })
      } catch (error) {
        logger?.warn('退出清理记录失败', { processId: record.id, message: error?.message })
      }
    }

    // 退出时不能让等待退出码的调用方永远挂起
    for (const [id, waiters] of exitWaiters) {
      const record = registry.get(id) ?? { id, status: 'stopped', exitCode: null }
      for (const resolve of waiters) resolve(record)
    }
    exitWaiters.clear()

    active.clear()
  }

  if (lifecycle?.onCleanup) {
    lifecycle.onCleanup(() => dispose(), 'exec:stop-processes')
  }

  return {
    run,
    stop,
    list,
    output,
    logs,
    pendingApprovals,
    requestApproval,
    approve,
    orphans,
    markOrphaned,
    cleanup,
    checkPort,
    stopPid,
    ptyWrite,
    ptyResize,
    waitForExit,
    dispose,
    isDisposed: () => disposed,
  }
}
