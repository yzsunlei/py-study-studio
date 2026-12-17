/**
 * 打包包装：默认走国内镜像下载 Electron 发行包与 electron-builder 二进制，
 * 避免直连 GitHub 超时。需要切换源时显式设置 ELECTRON_MIRROR 即可覆盖。
 */

import { spawn } from 'node:child_process'

const env = { ...process.env }
env.ELECTRON_MIRROR ||= 'https://npmmirror.com/mirrors/electron/'
env.ELECTRON_BUILDER_BINARIES_MIRROR ||= 'https://npmmirror.com/mirrors/electron-builder-binaries/'

const args = process.argv.slice(2).join(' ')
const command = `electron-builder ${args}`.trim()

const child = spawn(command, { stdio: 'inherit', shell: true, env })

child.on('exit', (code) => process.exit(code ?? 0))
