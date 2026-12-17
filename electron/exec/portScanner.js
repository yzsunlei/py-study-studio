import { execFile } from 'node:child_process'

/**
 * 端口识别：优先从 stdout 解析，解析不到再按 PID 反查系统监听表。
 * 解析函数为纯函数，便于单测。
 */

const OUTPUT_PATTERNS = [
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[\w.-]+):(\d{2,5})/i,
  /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::\]|\[::1\]):(\d{2,5})\b/,
  /(?:listening|serving|running|started)[^\n\d]{0,24}?(?:on|at)?\s*(?:port\s+)?:?\s*(\d{2,5})\b/i,
  /\bport[:\s]+(\d{2,5})\b/i,
]

/**
 * @param {unknown} text
 * @returns {number|null}
 */
export function parsePortFromOutput(text) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  if (value === '') return null

  for (let index = 0; index < OUTPUT_PATTERNS.length; index += 1) {
    const match = value.match(OUTPUT_PATTERNS[index])
    if (!match) continue
    const port = Number(match[1])
    if (!Number.isInteger(port) || port <= 0 || port > 65535) continue
    // 弱提示词规则（listening / port 等）容易把行数误当端口，要求更像服务端口
    if (index >= 2 && port < 100) continue
    return port
  }
  return null
}

/**
 * 解析 `netstat -ano` 输出中的监听项
 * @param {string} stdout
 */
export function parseWindowsNetstat(stdout) {
  /** @type {{ port: number, pid: number }[]} */
  const entries = []
  const lines = String(stdout ?? '').split(/\r?\n/)
  for (const line of lines) {
    const match = line.match(/^\s*(?:TCP|UDP)\s+\S*[:.](\d{2,5})\s+\S+\s+LISTENING\s+(\d+)\s*$/i)
    if (!match) continue
    const port = Number(match[1])
    const pid = Number(match[2])
    if (port > 0 && port <= 65535 && Number.isInteger(pid)) entries.push({ port, pid })
  }
  return entries
}

/**
 * 解析 `lsof -nP -iTCP` 输出
 * @param {string} stdout
 */
export function parseLsof(stdout) {
  const entries = []
  const lines = String(stdout ?? '').split(/\r?\n/)
  for (const line of lines) {
    const portMatch = line.match(/TCP\s+\S*:(\d{2,5})(?:\s|$)/i)
    if (!portMatch) continue
    const columns = line.trim().split(/\s+/)
    const pid = Number(columns[1])
    if (!Number.isInteger(pid) || pid <= 0) continue
    const port = Number(portMatch[1])
    if (port <= 0 || port > 65535) continue
    entries.push({ port, pid, command: columns[0] ?? null })
  }
  return entries
}

/**
 * @param {{
 *   execFileImpl?: typeof execFile,
 *   platform?: string,
 *   logger?: any,
 *   timeoutMs?: number,
 * }} [options]
 */
export function createPortScanner(options = {}) {
  const {
    execFileImpl = execFile,
    platform = process.platform,
    timeoutMs = 3000,
  } = options

  function run(file, args) {
    return new Promise((resolve) => {
      try {
        execFileImpl(
          file,
          args,
          { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
          (error, stdout) => resolve({ error, stdout: stdout ?? '' }),
        )
      } catch (error) {
        resolve({ error, stdout: '' })
      }
    })
  }

  /**
   * 按 PID 反查监听端口
   * @param {number|null} pid
   * @returns {Promise<number[]>}
   */
  async function findByPid(pid) {
    if (!pid) return []
    if (platform === 'win32') {
      const { stdout } = await run('netstat', ['-ano'])
      return [...new Set(parseWindowsNetstat(stdout).filter((entry) => entry.pid === pid).map((entry) => entry.port))]
    }

    let { stdout } = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-a', '-p', String(pid)])
    if (!stdout.trim()) {
      const fallback = await run('lsof', ['-nP', '-iTCP', '-a', '-p', String(pid)])
      stdout = fallback.stdout
    }
    return [...new Set(parseLsof(stdout).filter((entry) => entry.pid === pid).map((entry) => entry.port))]
  }

  /**
   * 查询端口占用者
   * @param {number} port
   * @returns {Promise<{ pid: number, command: string|null }|null>}
   */
  async function findOwner(port) {
    const target = Number(port)
    if (!Number.isInteger(target) || target <= 0 || target > 65535) return null

    if (platform === 'win32') {
      const { stdout } = await run('netstat', ['-ano'])
      const entry = parseWindowsNetstat(stdout).find((item) => item.port === target)
      if (!entry) return null

      let command = null
      const task = await run('tasklist', ['/FI', `PID eq ${entry.pid}`, '/FO', 'CSV', '/NH'])
      const csv = task.stdout.trim().split(/\r?\n/)[0] ?? ''
      const match = csv.match(/^"([^"]+)"/)
      if (match) command = match[1]
      return { pid: entry.pid, command }
    }

    const { stdout } = await run('lsof', ['-nP', `-iTCP:${target}`, '-sTCP:LISTEN'])
    const entry = parseLsof(stdout).find((item) => item.port === target)
    if (!entry) return null
    return { pid: entry.pid, command: entry.command ?? null }
  }

  return { findByPid, findOwner }
}
