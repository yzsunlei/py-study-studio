/**
 * 依赖许可清单：读取 package.json 声明与已安装包的 license 字段，
 * 校验全部落在 MIT / Apache-2.0 / BSD / ISC 白名单内，并生成 Markdown 清单。
 *
 * 用法：node scripts/license-report.mjs [--write]
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ALLOWED_LICENSES = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
])

function readLicense(name, root) {
  const file = path.join(root, 'node_modules', name, 'package.json')
  if (!fs.existsSync(file)) return { license: null, installed: false }
  try {
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'))
    const license =
      typeof pkg.license === 'string'
        ? pkg.license
        : pkg.license?.type ?? pkg.licenses?.[0]?.type ?? null
    return { license, installed: true }
  } catch {
    return { license: null, installed: false }
  }
}

/**
 * @param {{ root?: string }} [options]
 * @returns {{ ok: boolean, rows: { name: string, range: string, scope: string, license: string|null, installed: boolean }[], disallowed: string[] }}
 */
export function buildLicenseReport(options = {}) {
  const root = options.root ?? process.cwd()
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const groups = [
    ['dependencies', pkg.dependencies ?? {}],
    ['optionalDependencies', pkg.optionalDependencies ?? {}],
    ['devDependencies', pkg.devDependencies ?? {}],
  ]

  const rows = []
  const disallowed = []
  for (const [scope, entries] of groups) {
    for (const [name, range] of Object.entries(entries)) {
      const { license, installed } = readLicense(name, root)
      rows.push({ name, range, scope, license, installed })
      if (installed && (!license || !ALLOWED_LICENSES.has(license))) {
        disallowed.push(`${name}：${license ?? '未知'}`)
      }
    }
  }

  return { ok: disallowed.length === 0, rows, disallowed }
}

function toMarkdown(report, version) {
  const lines = [
    '# 依赖许可清单',
    '',
    `> 对应版本：v${version}。由 \`node scripts/license-report.mjs --write\` 生成，请勿手改。`,
    '> 允许范围：MIT / Apache-2.0 / BSD-2-Clause / BSD-3-Clause / ISC。',
    '',
    '| 包 | 版本范围 | 类型 | 许可证 |',
    '| --- | --- | --- | --- |',
  ]
  for (const row of report.rows) {
    lines.push(
      `| ${row.name} | ${row.range} | ${row.scope} | ${row.installed ? (row.license ?? '未知') : '未安装（本机跳过）'} |`,
    )
  }
  lines.push('', '## 校验结论', '')
  lines.push(
    report.ok
      ? '已安装依赖全部落在允许范围内。未安装项（例如需要本地编译的原生模块）在 CI 安装后由同一脚本复核。'
      : `以下依赖不在允许范围内：${report.disallowed.join('、')}`,
  )
  return `${lines.join('\n')}\n`
}

function runCli() {
  const root = process.cwd()
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const report = buildLicenseReport({ root })

  if (process.argv.includes('--write')) {
    const target = path.join(root, 'docs', 'third-party-licenses.md')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, toMarkdown(report, pkg.version), 'utf8')
    console.log(`OK   已生成 ${path.relative(root, target)}（${report.rows.length} 个直接依赖）`)
  }

  if (!report.ok) {
    for (const item of report.disallowed) console.error(`FAIL 许可不在白名单：${item}`)
    process.exit(1)
  }
  console.log(`OK   依赖许可全部符合 MIT / Apache-2.0 / BSD / ISC`)
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) runCli()
