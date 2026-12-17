import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyNativeModules } from '../scripts/verify-native-modules.mjs'
import { scanForTelemetry } from '../scripts/check-no-telemetry.mjs'
import { buildLicenseReport } from '../scripts/license-report.mjs'
import {
  ONBOARDING_STORAGE_KEY,
  TRY_COMMANDS,
  isOnboardingDone,
  markOnboardingDone,
  resetOnboarding,
  shouldAutoOpenOnboarding,
} from '../src/utils/onboarding.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function tempRoot(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-release-'))
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content), 'utf8')
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function readJson5(file) {
  const text = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
  return JSON.parse(text)
}

test('打包配置：四矩阵目标、asarUnpack 与文件范围', () => {
  const config = readJson5(path.join(root, 'electron-builder.json5'))
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

  assert.equal(config.appId, 'dev.pystudy.workbench')
  assert.equal(config.productName, 'PyStudy')
  assert.equal(config.directories.output, 'release/${version}')
  assert.equal(pkg.license, 'MIT')
  assert.match(pkg.scripts.postinstall, /scripts\/postinstall/)

  assert.deepEqual(config.win.target, [
    { target: 'nsis', arch: ['x64'] },
    { target: 'nsis', arch: ['arm64'] },
  ])
  assert.deepEqual(config.mac.target, [{ target: 'dmg', arch: ['x64', 'arm64'] }])
  assert.equal(config.nsis.oneClick, false)
  assert.equal(config.mac.identity, null)
  // 打包阶段不重建：缺少 Python/MSVC 的机器也能用已有 Electron ABI 二进制出包
  assert.equal(config.npmRebuild, false)

  for (const pattern of [
    '**/node_modules/better-sqlite3/**',
    '**/node_modules/node-pty/**',
    '**/node_modules/tree-sitter*/**',
    '**/*.node',
  ]) {
    assert.ok(config.asarUnpack.includes(pattern), `asarUnpack 缺少 ${pattern}`)
  }

  assert.ok(config.files.includes('dist/**/*'))
  assert.ok(config.files.includes('dist-electron/**/*'))
  assert.equal(config.files.some((item) => item.startsWith('test')), false)
})

test('原生模块校验：二进制存在时通过，缺失时报出模块名', (t) => {
  const pkg = {
    dependencies: {},
    optionalDependencies: { 'better-sqlite3': '^11.8.1', 'node-pty': '^1.0.0' },
  }
  const base = {
    'package.json': pkg,
    'node_modules/better-sqlite3/build/Release/better_sqlite3.node': 'binary',
  }
  const dir = tempRoot(t, base)

  const missingPty = verifyNativeModules({ root: dir })
  assert.equal(missingPty.ok, false)
  assert.deepEqual(
    missingPty.missing.map((item) => item.name),
    ['node-pty'],
  )
  assert.match(missingPty.missing[0].reason, /未安装/)
  assert.equal(missingPty.checked[0].name, 'better-sqlite3')

  fs.mkdirSync(path.join(dir, 'node_modules/node-pty/build/Release'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'node_modules/node-pty/build/Release/pty.node'), 'binary')
  const passed = verifyNativeModules({ root: dir })
  assert.equal(passed.ok, true)
  assert.equal(passed.checked.length, 2)

  // 未声明 tree-sitter 时不应要求它存在
  assert.equal(passed.checked.some((item) => item.name === 'tree-sitter'), false)
})

test('无遥测检查：命中 SDK 与自动更新都会报告', (t) => {
  const clean = tempRoot(t, {
    'package.json': { dependencies: { vue: '^3.5.0' } },
    'src/main.js': 'export const answer = 42\n',
    'electron/main.js': 'export const boot = true\n',
  })
  const cleanResult = scanForTelemetry({ root: clean })
  assert.equal(cleanResult.ok, true)
  assert.equal(cleanResult.scanned, 2)

  const dirty = tempRoot(t, {
    'package.json': { dependencies: { '@sentry/electron': '^5.0.0' } },
    'src/analytics.js': 'posthog.capture("open")\n',
    'electron/update.js': 'autoUpdater.checkForUpdates()\n',
  })
  const dirtyResult = scanForTelemetry({ root: dirty })
  assert.equal(dirtyResult.ok, false)
  const kinds = new Set(dirtyResult.findings.map((item) => item.kind))
  assert.ok(kinds.has('telemetry'))
  assert.ok(kinds.has('auto-update'))
  assert.ok(dirtyResult.findings.some((item) => item.file.includes('package.json')))
})

test('依赖许可：只接受 MIT / Apache / BSD / ISC', (t) => {
  const dir = tempRoot(t, {
    'package.json': {
      version: '0.1.0',
      dependencies: { alpha: '^1.0.0', beta: '^2.0.0' },
      devDependencies: { gamma: '^3.0.0' },
    },
    'node_modules/alpha/package.json': { name: 'alpha', license: 'MIT' },
    'node_modules/beta/package.json': { name: 'beta', license: 'Apache-2.0' },
    'node_modules/gamma/package.json': { name: 'gamma', license: 'BSD-3-Clause' },
  })
  const report = buildLicenseReport({ root: dir })
  assert.equal(report.ok, true)
  assert.equal(report.rows.length, 3)

  fs.writeFileSync(
    path.join(dir, 'node_modules/gamma/package.json'),
    JSON.stringify({ name: 'gamma', license: 'GPL-3.0' }),
    'utf8',
  )
  const blocked = buildLicenseReport({ root: dir })
  assert.equal(blocked.ok, false)
  assert.match(blocked.disallowed[0], /gamma/)

  // 本仓库的直接依赖也必须在白名单内
  const own = buildLicenseReport({ root })
  assert.equal(own.ok, true)
})

test('引导逻辑：完成标记、自动打开条件与三条命令', () => {
  const store = new Map()
  const storage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  }

  assert.equal(isOnboardingDone(storage), false)
  markOnboardingDone(storage)
  assert.equal(store.get(ONBOARDING_STORAGE_KEY), 'done')
  assert.equal(isOnboardingDone(storage), true)
  resetOnboarding(storage)
  assert.equal(isOnboardingDone(storage), false)

  assert.equal(shouldAutoOpenOnboarding({ done: false, accessible: false }), true)
  assert.equal(shouldAutoOpenOnboarding({ done: true, accessible: false }), false)
  assert.equal(shouldAutoOpenOnboarding({ done: false, accessible: true }), false)
  assert.equal(shouldAutoOpenOnboarding({ done: false, accessible: false, desktop: false }), false)

  assert.equal(TRY_COMMANDS.length, 3)
  assert.deepEqual(
    TRY_COMMANDS.map((item) => item.command),
    ['git status', 'npm test', 'npm run dev'],
  )
})
