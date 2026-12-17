/**
 * 构建前校验原生模块二进制：CI 四矩阵里任一架构缺失就失败，并指出模块名。
 * 只校验 package.json 里声明的模块，未声明 tree-sitter 的项目不会被要求安装。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 各模块可能放置二进制的相对路径 */
const MODULE_LAYOUTS = {
  'better-sqlite3': ['build/Release/better_sqlite3.node', 'prebuilds'],
  'node-pty': ['build/Release/pty.node', 'build/Release/pty.node', 'prebuilds'],
  'tree-sitter': ['build/Release/tree_sitter_runtime_binding.node', 'prebuilds'],
}

const SCAN_DEPTH = 3

function findNodeBinary(directory, depth = 0) {
  if (depth > SCAN_DEPTH) return null
  let entries = []
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const target = path.join(directory, entry.name)
    if (entry.isFile() && entry.name.endsWith('.node')) return target
    if (entry.isDirectory()) {
      const found = findNodeBinary(target, depth + 1)
      if (found) return found
    }
  }
  return null
}

/**
 * @param {{ root?: string, packageJson?: any }} [options]
 * @returns {{ ok: boolean, checked: { name: string, path: string }[], missing: { name: string, reason: string }[] }}
 */
export function verifyNativeModules(options = {}) {
  const root = options.root ?? process.cwd()
  const pkg =
    options.packageJson ??
    JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const declared = { ...(pkg.dependencies ?? {}), ...(pkg.optionalDependencies ?? {}) }

  const checked = []
  const missing = []

  for (const [name, layouts] of Object.entries(MODULE_LAYOUTS)) {
    if (!declared[name]) continue
    const moduleDir = path.join(root, 'node_modules', name)
    if (!fs.existsSync(moduleDir)) {
      missing.push({ name, reason: '模块未安装（node_modules 中不存在）' })
      continue
    }
    const matched = layouts
      .map((rel) => path.join(moduleDir, rel))
      .find((target) => fs.existsSync(target))
    if (matched) {
      checked.push({ name, path: path.relative(root, matched) })
      continue
    }
    const binary = findNodeBinary(moduleDir)
    if (binary) {
      checked.push({ name, path: path.relative(root, binary) })
      continue
    }
    missing.push({ name, reason: '未找到 .node 二进制，可能未执行 electron-builder install-app-deps' })
  }

  return { ok: missing.length === 0, checked, missing }
}

function runCli() {
  const root = process.cwd()
  const result = verifyNativeModules({ root })

  for (const item of result.checked) {
    console.log(`OK   原生模块 ${item.name} · ${item.path}`)
  }
  for (const item of result.missing) {
    console.error(`FAIL 原生模块缺失：${item.name}（${item.reason}）`)
  }

  if (result.checked.length === 0 && result.missing.length === 0) {
    console.log('OK   未声明原生模块，跳过校验')
  }

  if (!result.ok) {
    console.error('构建终止：先执行 npm run postinstall（electron-builder install-app-deps）再打包。')
    process.exit(1)
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) runCli()
