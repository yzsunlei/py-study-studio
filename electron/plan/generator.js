/**
 * 规则计划生成器：不依赖模型，基于项目常见文件产出可执行任务。
 * 模型可用时可替换为 planner 注入实现，接口保持一致。
 */

import path from 'node:path'
import { AppError, ErrorCodes } from '../errors.js'

const DAY = 86_400_000

const READ_CANDIDATES = [
  'README.md',
  'readme.md',
  'README.rst',
  'pyproject.toml',
  'requirements.txt',
  'package.json',
  'main.py',
  'app.py',
  'manage.py',
  'src/main.ts',
  'src/index.js',
]

const ENTRY_CANDIDATES = ['main.py', 'app.py', 'manage.py', 'src/main.ts', 'src/index.js', 'index.js']

/**
 * @param {{ getProjectRoot: (projectId: string|null) => string|null, fs: any }} options
 */
export function createRulePlanner({ getProjectRoot, fs }) {
  return function plan({ goal }) {
    const root = getProjectRoot(goal.projectId ?? null)
    if (!root) {
      throw new AppError(ErrorCodes.PLAN_NO_PROJECT, '该目标未关联项目，无法生成计划')
    }

    const exists = (name) => {
      try {
        return fs.existsSync(path.join(root, name))
      } catch {
        return false
      }
    }

    const readable = READ_CANDIDATES.filter(exists).slice(0, 3)
    const entry = ENTRY_CANDIDATES.find(exists) ?? null
    const base = goal.createdAt ?? Date.now()
    const tasks = []
    const warnings = []

    if (readable.length === 0) {
      tasks.push({
        title: '浏览项目结构，记录入口与模块划分',
        kind: 'read',
        dueAt: base + DAY,
        source: null,
      })
      warnings.push('项目内未识别到常见入口文件，已生成结构浏览任务')
    }

    for (const [index, name] of readable.entries()) {
      tasks.push({
        title: `阅读 ${name}，写下三条要点`,
        kind: 'read',
        dueAt: base + DAY * (index + 1),
        source: { kind: 'file', path: name },
      })
    }

    if (entry) {
      tasks.push({
        title: `用自己的话解释 ${entry} 的执行流程`,
        kind: 'practice',
        dueAt: base + DAY * (readable.length + 1),
        source: { kind: 'file', path: entry },
      })
      tasks.push({
        title: `为 ${entry} 写一个最小可运行示例或测试`,
        kind: 'lab',
        dueAt: base + DAY * (readable.length + 2),
        source: { kind: 'file', path: entry },
      })
    }

    tasks.push({
      title: '复盘本阶段：完成了什么、卡在哪里、下一步学什么',
      kind: 'review',
      dueAt: goal.targetDate ?? base + DAY * 7,
      source: null,
    })

    warnings.push('当前为规则生成；配置模型后可获得更贴合项目的分阶段计划')

    return { mode: 'rule', tasks, warnings }
  }
}
