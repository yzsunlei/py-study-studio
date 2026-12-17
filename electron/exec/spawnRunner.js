import { spawn } from 'node:child_process'
import { AppError, ErrorCodes } from '../errors.js'

/**
 * 短/构建/长驻命令执行器。
 * 解析分段用于判决，真正执行通过平台 shell 显式承载（Node 层 shell:false），
 * 这样 `&&`、管道与 npm.cmd 才能在两个平台一致工作；安全由策略 + 审批 + cwd 保证。
 */

export function buildShellCommand(command, platform = process.platform) {
  const text = typeof command === 'string' ? command : ''
  if (platform === 'win32') {
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', text] }
  }
  return { file: process.env.SHELL || '/bin/sh', args: ['-c', text] }
}

/**
 * 结束进程树：Windows 用 taskkill /T，POSIX 优先结束进程组。
 * @param {number|null} pid
 * @param {{ force?: boolean, platform?: string, spawnImpl?: typeof spawn, detached?: boolean, logger?: any }} [options]
 */
export function killProcessTree(pid, options = {}) {
  const {
    force = false,
    platform = process.platform,
    spawnImpl = spawn,
    detached = platform !== 'win32',
    logger = null,
  } = options

  if (!pid) return false

  try {
    if (platform === 'win32') {
      const args = ['/PID', String(pid), '/T']
      if (force) args.push('/F')
      const killer = spawnImpl('taskkill', args, { windowsHide: true, stdio: 'ignore' })
      killer.on?.('error', (error) => logger?.warn('结束进程树失败', { message: error?.message }))
      return true
    }

    const signal = force ? 'SIGKILL' : 'SIGTERM'
    try {
      process.kill(detached ? -pid : pid, signal)
      return true
    } catch (error) {
      if (error?.code === 'ESRCH') return false
      process.kill(pid, signal)
      return true
    }
  } catch (error) {
    logger?.warn('结束进程失败', { message: error?.message })
    return false
  }
}

/**
 * @param {{
 *   spawnImpl?: typeof spawn,
 *   platform?: string,
 *   now?: () => number,
 *   logger?: any,
 *   graceMs?: number,
 *   killTreeImpl?: (pid: number, options?: Record<string, any>) => boolean,
 *   setTimer?: typeof setTimeout,
 *   clearTimer?: typeof clearTimeout,
 *   env?: Record<string, string|undefined>,
 * }} [options]
 */
export function createSpawnRunner(options = {}) {
  const {
    spawnImpl = spawn,
    platform = process.platform,
    now = () => Date.now(),
    logger = null,
    graceMs = 5000,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    env = process.env,
  } = options

  const killTreeImpl =
    options.killTreeImpl ??
    ((pid, extra = {}) => killProcessTree(pid, { platform, spawnImpl, logger, ...extra }))

  /**
   * @param {{
   *   command: string,
   *   cwd: string,
   *   timeoutMs?: number,
   *   onSpawn?: (info: { pid: number }) => void,
   *   onOutput?: (stream: 'stdout'|'stderr', chunk: string) => void,
   *   onExit?: (info: Record<string, any>) => void,
   * }} request
   */
  function start(request) {
    const {
      command,
      cwd,
      timeoutMs = 0,
      onSpawn = () => {},
      onOutput = () => {},
      onExit = () => {},
    } = request

    const startedAt = now()
    const spec = buildShellCommand(command, platform)
    const state = {
      pid: null,
      exited: false,
      stopReason: null,
      timeoutTimer: null,
      graceTimer: null,
      forceTimer: null,
    }

    const finish = (code, signal, error) => {
      if (state.exited) return
      state.exited = true
      for (const timer of [state.timeoutTimer, state.graceTimer, state.forceTimer]) {
        if (timer) clearTimer(timer)
      }
      onExit({
        code: typeof code === 'number' ? code : null,
        signal: signal ?? null,
        error: error ?? null,
        reason: state.stopReason,
        timedOut: state.stopReason === 'timeout',
        stoppedByUser: state.stopReason === 'user',
        durationMs: now() - startedAt,
      })
    }

    let child
    try {
      child = spawnImpl(spec.file, spec.args, {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        // Windows 下必须原样传递命令行，否则参数里的引号会被转义破坏
        windowsVerbatimArguments: platform === 'win32',
        detached: platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      finish(null, null, error)
      return { pid: null, stop: () => false, isExited: () => true }
    }

    state.pid = child.pid ?? null

    child.on('error', (error) => {
      logger?.warn('命令启动失败', { message: error?.message })
      finish(null, null, error)
    })

    child.stdout?.on('data', (buffer) => onOutput('stdout', buffer.toString('utf8')))
    child.stderr?.on('data', (buffer) => onOutput('stderr', buffer.toString('utf8')))

    child.on('close', (code, signal) => finish(code, signal, null))

    if (state.pid) {
      try {
        onSpawn({ pid: state.pid })
      } catch (error) {
        logger?.warn('进程启动回调失败', { message: error?.message })
      }
    }

    function requestStop(reason = 'user') {
      if (state.exited || state.stopReason) return false
      state.stopReason = reason

      killTreeImpl(state.pid, { force: false, detached: platform !== 'win32' })

      state.graceTimer = setTimer(() => {
        if (state.exited) return
        killTreeImpl(state.pid, { force: true, detached: platform !== 'win32' })
        // 事件丢失兜底：强杀 1 秒后仍无退出则自行收尾
        state.forceTimer = setTimer(() => {
          if (!state.exited) finish(null, 'SIGKILL', null)
        }, 1000)
      }, graceMs)

      return true
    }

    if (timeoutMs > 0) {
      state.timeoutTimer = setTimer(() => requestStop('timeout'), timeoutMs)
    }

    return {
      pid: state.pid,
      stop: (reason = 'user') => requestStop(reason),
      isExited: () => state.exited,
    }
  }

  return { start }
}

/**
 * 统一抛出启动失败错误（供上层在 spawn 失败时使用）
 * @param {unknown} error
 */
export function spawnFailure(error) {
  return new AppError(ErrorCodes.EXEC_SPAWN_FAILED, `命令启动失败：${error?.message ?? '未知原因'}`, {
    cause: error?.message ?? null,
  })
}
