/**
 * 产物验证执行：命令 100% 经 04 执行层（策略 + 审批 + 输出流），不提供任何旁路。
 * 状态只由退出码决定；`expectContains` 仅作展示，不参与判定。
 */

import { AppError, ErrorCodes } from '../errors.js'
import { DEFAULT_VERIFY_TIMEOUT_MS } from './schema.js'

/** 回灌给会话的 stderr 尾部行数 */
export const FEEDBACK_LINES = 100
/** 读取日志时多扫一些行，避免只拿到 stdout */
const SCAN_LINES = 400
const MAX_OUTPUT_CHARS = 8000

function defaultDelay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer?.unref === 'function') timer.unref()
  })
}

function normalizeLines(result) {
  const lines = Array.isArray(result?.lines) ? result.lines : []
  return lines
    .map((line) =>
      typeof line === 'string'
        ? { stream: 'stdout', text: line }
        : { stream: line?.stream ?? 'stdout', text: line?.text ?? '' },
    )
    .filter((line) => line.text !== '')
}

/**
 * @param {{
 *   exec: any,
 *   guard?: any,
 *   logger?: any,
 *   now?: () => number,
 *   delay?: (ms: number) => Promise<unknown>,
 * }} options
 */
export function createArtifactVerifier(options = {}) {
  const { exec, guard = null, logger = null, now = () => Date.now(), delay = defaultDelay } = options

  if (!exec || typeof exec.run !== 'function') {
    throw new AppError(ErrorCodes.INTERNAL_ERROR, '产物验证缺少执行层')
  }

  /** 取输出尾部：优先 stderr，没有 stderr 时用全部输出 */
  function collectOutput(processId) {
    let result = null
    try {
      result = exec.logs({ processId, offset: -SCAN_LINES, limit: SCAN_LINES })
    } catch (error) {
      logger?.warn('读取验证输出失败', { processId, message: error?.message })
      return ''
    }
    const lines = normalizeLines(result)
    const stderr = lines.filter((line) => line.stream === 'stderr')
    const chosen = (stderr.length > 0 ? stderr : lines).slice(-FEEDBACK_LINES)
    const text = chosen.map((line) => line.text).join('\n')
    return text.length > MAX_OUTPUT_CHARS ? text.slice(-MAX_OUTPUT_CHARS) : text
  }

  /**
   * 执行一次验证
   * @param {{ artifact: any, projectId: string, onStart?: (processId: string) => void }} input
   * @returns {Promise<{
   *   status: 'passed'|'failed', reason: string|null, exitCode: number|null,
   *   processId: string|null, output: string, expectMatched: boolean|null,
   *   timedOut: boolean, startedAt: number, endedAt: number, code?: string|null,
   * }>}
   */
  async function verify(input) {
    const { artifact, projectId } = input
    const verifyConfig = artifact?.verify
    const startedAt = now()

    if (!verifyConfig || typeof verifyConfig.command !== 'string' || verifyConfig.command.trim() === '') {
      throw new AppError(
        ErrorCodes.ARTIFACT_VERIFY_REQUIRED,
        '该产物没有验证命令；review 类型允许无验证，其余类型请重新生成',
      )
    }

    const cwd = verifyConfig.cwdRel || '.'

    // 工作目录先过 03 路径守卫：越界直接失败，绝不执行
    if (guard && typeof guard.resolve === 'function') {
      try {
        guard.resolve(cwd, { op: 'exec_cwd', projectId })
      } catch (error) {
        return {
          status: 'failed',
          reason: `验证目录越界：${error?.message ?? cwd}`,
          exitCode: null,
          processId: null,
          output: '',
          expectMatched: null,
          timedOut: false,
          startedAt,
          endedAt: now(),
          code: ErrorCodes.ARTIFACT_CWD_OUTSIDE,
        }
      }
    }

    let started
    try {
      started = await exec.run({ command: verifyConfig.command, cwd, projectId })
    } catch (error) {
      return {
        status: 'failed',
        reason: error?.message ?? '验证命令启动失败',
        exitCode: null,
        processId: null,
        output: '',
        expectMatched: null,
        timedOut: false,
        startedAt,
        endedAt: now(),
        code: error?.code ?? ErrorCodes.EXEC_SPAWN_FAILED,
      }
    }

    const processId = started?.processId ?? null
    if (!processId) {
      return {
        status: 'failed',
        reason: '验证进程未能启动',
        exitCode: null,
        processId: null,
        output: '',
        expectMatched: null,
        timedOut: false,
        startedAt,
        endedAt: now(),
        code: ErrorCodes.EXEC_SPAWN_FAILED,
      }
    }

    if (started.status === 'rejected') {
      return {
        status: 'failed',
        reason: started.reasons?.[0] ?? started.code ?? '验证命令被拒绝执行',
        exitCode: null,
        processId,
        output: collectOutput(processId),
        expectMatched: null,
        timedOut: false,
        startedAt,
        endedAt: now(),
        code: started.code ?? ErrorCodes.EXEC_APPROVAL_REJECTED,
      }
    }

    input.onStart?.(processId)

    const timeoutMs = verifyConfig.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS
    const outcome = await Promise.race([
      Promise.resolve(exec.waitForExit(processId)).then((record) => ({ record })),
      delay(timeoutMs).then(() => ({ timeout: true })),
    ])

    if (outcome.timeout) {
      try {
        exec.stop(processId)
      } catch (error) {
        logger?.warn('验证超时后停止进程失败', { processId, message: error?.message })
      }
      const output = collectOutput(processId)
      return {
        status: 'failed',
        reason: `验证超时（${timeoutMs}ms），已终止进程`,
        exitCode: null,
        processId,
        output,
        expectMatched: verifyConfig.expectContains ? output.includes(verifyConfig.expectContains) : null,
        timedOut: true,
        startedAt,
        endedAt: now(),
        code: null,
      }
    }

    const record = outcome.record ?? {}
    const exitCode = Number.isInteger(record.exitCode) ? record.exitCode : null
    const output = collectOutput(processId)
    const expectMatched = verifyConfig.expectContains ? output.includes(verifyConfig.expectContains) : null

    let status = 'failed'
    let reason = null

    if (record.status === 'done' && exitCode === 0) {
      status = 'passed'
    } else if (record.status === 'stopped') {
      reason = '验证被停止'
    } else if (record.status === 'timed_out') {
      reason = '验证超时（执行层判定）'
    } else if (exitCode !== null && exitCode !== 0) {
      reason = `退出码 ${exitCode}`
    } else {
      reason = record.errorMessage || `进程状态 ${record.status ?? 'unknown'}`
    }

    logger?.info('产物验证结束', {
      artifactId: artifact?.id ?? null,
      processId,
      status,
      exitCode,
      expectMatched,
    })

    return {
      status,
      reason,
      exitCode,
      processId,
      output,
      expectMatched,
      timedOut: false,
      startedAt,
      endedAt: now(),
      code: null,
    }
  }

  return { verify }
}
