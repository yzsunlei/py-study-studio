/**
 * 生命周期清理总线：各模块把收尾动作注册进来，退出时按注册的逆序执行。
 * 执行层（04）将在此注册"停止所有非终态进程"。
 */
export function createLifecycle({ logger } = {}) {
  const hooks = []
  let ran = false
  let ranReason = null

  /**
   * @param {() => unknown | Promise<unknown>} fn
   * @param {string} label
   */
  function onCleanup(fn, label = 'anonymous') {
    if (typeof fn !== 'function') return () => {}
    const item = { fn, label }
    hooks.push(item)
    return () => {
      const index = hooks.indexOf(item)
      if (index >= 0) hooks.splice(index, 1)
    }
  }

  async function runCleanup(reason = 'quit') {
    if (ran) return { skipped: true, reason: ranReason }
    ran = true
    ranReason = reason

    const results = []
    for (const { fn, label } of [...hooks].reverse()) {
      try {
        await fn()
        results.push({ label, ok: true })
      } catch (error) {
        logger?.error('清理回调失败', { label, message: error?.message })
        results.push({ label, ok: false, message: error?.message })
      }
    }
    return { skipped: false, reason, results }
  }

  return {
    onCleanup,
    runCleanup,
    isRan: () => ran,
    size: () => hooks.length,
  }
}
