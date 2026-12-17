/**
 * 服务注册表：主进程内所有单例集中在此，IPC 层只从这里取，避免全局变量散落。
 * 后续模块（执行层、索引、运行时）在此追加，并在 dispose 中登记收尾。
 *
 * @param {Record<string, any>} initial
 */
export function createServices(initial) {
  const services = { ...initial }

  services.list = () => Object.keys(services).filter((key) => key !== 'list' && key !== 'dispose')

  services.dispose = () => {
    try {
      services.workspace?.endSession?.()
    } catch {
      // 收尾失败不应阻塞退出
    }
  }

  return services
}
