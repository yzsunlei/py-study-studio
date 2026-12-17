/**
 * 开发启动包装：Windows 控制台默认代码页是 GBK，直接把 UTF-8 中文日志写进去会乱码。
 * 先切换到 65001 再启动 Vite（Electron 子进程会继承同一控制台代码页）。
 */

import { spawn } from 'node:child_process'

const isWindows = process.platform === 'win32'
const command = isWindows ? 'chcp 65001>nul && vite' : 'vite'

const child = spawn(command, { stdio: 'inherit', shell: true, env: process.env })

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 0)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal))
}
