/**
 * 首次启动引导的纯逻辑：完成标记、自动打开条件与三条可试命令。
 * 标记放在 localStorage：此时工作区与数据库尚未就绪，无法写入工作区配置。
 */

export const ONBOARDING_STORAGE_KEY = 'pystudy.onboarding.v1'

export const ONBOARDING_STEPS = [
  { key: 'workspace', title: '选择工作区', hint: '数据写入所选目录下的 .pystudy/' },
  { key: 'model', title: '配置模型', hint: '云端 Key 或本地端点，先测试再保存' },
  { key: 'project', title: '导入项目', hint: '本地目录或 Git 克隆' },
  { key: 'try', title: '三条可试命令', hint: '从只读命令开始，确认环境可用' },
]

export const TRY_COMMANDS = [
  {
    title: '看仓库状态',
    command: 'git status',
    hint: '只读命令直接执行，用来确认项目根与 Git 可用。',
  },
  {
    title: '跑一次测试',
    command: 'npm test',
    hint: '执行类命令会先经过策略判决与审批，输出在进程面板可见。',
  },
  {
    title: '启动开发服务',
    command: 'npm run dev',
    hint: '长驻进程会登记到进程表，停止后端口释放。',
  },
]

function read(storage) {
  try {
    return storage?.getItem?.(ONBOARDING_STORAGE_KEY) ?? null
  } catch {
    return null
  }
}

export function isOnboardingDone(storage) {
  return read(storage) === 'done'
}

export function markOnboardingDone(storage) {
  try {
    storage?.setItem?.(ONBOARDING_STORAGE_KEY, 'done')
  } catch {
    // 隐私模式下 localStorage 可能不可写，忽略即可，下次仍会展示引导
  }
}

export function resetOnboarding(storage) {
  try {
    storage?.removeItem?.(ONBOARDING_STORAGE_KEY)
  } catch {
    // 同上
  }
}

/**
 * 仅在桌面端、未完成引导且尚未选择工作区时自动进入引导。
 * @param {{ done: boolean, accessible: boolean, desktop?: boolean }} input
 */
export function shouldAutoOpenOnboarding({ done, accessible, desktop = true }) {
  return Boolean(desktop) && !done && !accessible
}
