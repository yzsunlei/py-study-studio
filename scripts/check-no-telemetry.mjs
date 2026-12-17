/**
 * 无遥测检查：确认交付物不含统计 SDK、上报端点与自动更新。
 * 只扫描源码与依赖声明，不联网；抓包验证见 docs/release.md。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 常见遥测/崩溃上报 SDK 与端点特征 */
export const TELEMETRY_PATTERNS = [
  'google-analytics',
  'googletagmanager',
  'gtag(',
  'sentry',
  'posthog',
  'mixpanel',
  'segment.io',
  'bugsnag',
  'datadog',
  'amplitude',
  'umami',
  'hm.baidu.com',
  'navigator.sendbeacon',
]

/** 自动更新相关 API：本产品只在用户手动操作时访问 Releases */
export const AUTO_UPDATE_PATTERNS = ['autoupdater', 'checkforupdates']

const SCAN_DIRS = ['electron', 'src']
const SCAN_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.vue'])
const MAX_FILE_BYTES = 512 * 1024

function walk(directory, files = []) {
  let entries = []
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true })
  } catch {
    return files
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) walk(target, files)
    else if (SCAN_EXTS.has(path.extname(entry.name))) files.push(target)
  }
  return files
}

/**
 * @param {{ root?: string }} [options]
 * @returns {{ ok: boolean, findings: { file: string, pattern: string, kind: string }[], scanned: number }}
 */
export function scanForTelemetry(options = {}) {
  const root = options.root ?? process.cwd()
  const findings = []
  let scanned = 0

  const packageFile = path.join(root, 'package.json')
  if (fs.existsSync(packageFile)) {
    const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'))
    const declared = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.optionalDependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
    }
    for (const name of Object.keys(declared)) {
      const lower = name.toLowerCase()
      for (const pattern of TELEMETRY_PATTERNS) {
        if (lower.includes(pattern)) findings.push({ file: 'package.json', pattern, kind: 'telemetry' })
      }
    }
  }

  for (const dir of SCAN_DIRS) {
    for (const file of walk(path.join(root, dir))) {
      let stat = null
      try {
        stat = fs.statSync(file)
      } catch {
        continue
      }
      if (stat.size > MAX_FILE_BYTES) continue
      const text = fs.readFileSync(file, 'utf8').toLowerCase()
      scanned += 1
      for (const pattern of TELEMETRY_PATTERNS) {
        if (text.includes(pattern)) {
          findings.push({ file: path.relative(root, file), pattern, kind: 'telemetry' })
        }
      }
      for (const pattern of AUTO_UPDATE_PATTERNS) {
        if (text.includes(pattern)) {
          findings.push({ file: path.relative(root, file), pattern, kind: 'auto-update' })
        }
      }
    }
  }

  return { ok: findings.length === 0, findings, scanned }
}

function runCli() {
  const result = scanForTelemetry({ root: process.cwd() })
  if (result.ok) {
    console.log(`OK   未发现遥测 SDK、上报端点或自动更新（扫描 ${result.scanned} 个源文件）`)
    return
  }
  for (const item of result.findings) {
    console.error(`FAIL [${item.kind}] ${item.file} 命中 ${item.pattern}`)
  }
  console.error('发布检查失败：交付物必须无遥测、无自动更新。')
  process.exit(1)
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) runCli()
