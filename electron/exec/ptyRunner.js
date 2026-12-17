import { AppError, ErrorCodes } from '../errors.js'
import { buildShellCommand } from './spawnRunner.js'

/**
 * 交互式终端：node-pty 是原生模块，按需懒加载。
 * 未安装或无法编译时给出可操作错误，而不是影响应用启动。
 * 只有渲染层（用户输入）能写入；工具层不暴露写入口，AI 不得代填。
 */
export function createPtyRunner(options = {}) {
  const {
    logger = null,
    platform = process.platform,
    env = process.env,
    loadPty = () => import('node-pty'),
  } = options

  /** @type {Promise<any>|null} */
  let loading = null

  function ensureModule() {
    if (!loading) {
      loading = Promise.resolve()
        .then(() => loadPty())
        .then((mod) => mod?.default ?? mod)
        .catch((error) => {
          loading = null
          logger?.warn('node-pty 不可用', { message: error?.message })
          throw new AppError(
            ErrorCodes.EXEC_PTY_UNAVAILABLE,
            '交互式终端不可用：node-pty 未构建。请安装本机编译工具后重新安装依赖。',
            { cause: error?.message ?? null },
          )
        })
    }
    return loading
  }

  /**
   * @param {{
   *   command: string,
   *   cwd: string,
   *   cols?: number,
   *   rows?: number,
   *   onData?: (data: string) => void,
   *   onExit?: (info: { code: number|null, signal: string|null }) => void,
   * }} request
   */
  async function open(request) {
    const { command, cwd, cols = 100, rows = 30, onData = () => {}, onExit = () => {} } = request
    const pty = await ensureModule()

    if (typeof pty?.spawn !== 'function') {
      throw new AppError(ErrorCodes.EXEC_PTY_UNAVAILABLE, '交互式终端不可用：node-pty 接口异常')
    }

    const spec = buildShellCommand(command, platform)
    const term = pty.spawn(spec.file, spec.args, {
      name: 'xterm-color',
      cols,
      rows,
      cwd,
      env,
    })

    term.onData((data) => onData(data))
    term.onExit(({ exitCode, signal }) => onExit({ code: exitCode ?? null, signal: signal ?? null }))

    return {
      pid: term.pid ?? null,
      write: (data) => term.write(data),
      resize: (nextCols, nextRows) => term.resize(nextCols, nextRows),
      kill: () => {
        try {
          term.kill()
        } catch {
          // 已退出时忽略
        }
      },
    }
  }

  return { open }
}
