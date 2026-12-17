/**
 * 安装依赖后的原生模块处理：
 * 1. 已有 Electron ABI 二进制时跳过重建，避免 @electron/rebuild 清空目录后因缺工具链失败；
 * 2. 没有二进制时才尝试重建，失败只警告，不阻断安装。
 */

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const root = process.cwd()
const binary = path.join(root, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node')

if (fs.existsSync(binary)) {
  console.log('OK   已存在 better-sqlite3 二进制，跳过重建（需要时执行 npm run rebuild:electron）')
  process.exit(0)
}

const result = spawnSync('electron-builder install-app-deps', {
  stdio: 'inherit',
  shell: true,
})

if (result.status !== 0) {
  console.warn(
    '原生模块重建失败：缺少 Python / VS Build Tools 时应用无法打开数据库。\n' +
      '可安装构建工具链后执行 npm run rebuild:electron，或手动放置 Electron ABI 的 better_sqlite3.node。',
  )
}
process.exit(0)
