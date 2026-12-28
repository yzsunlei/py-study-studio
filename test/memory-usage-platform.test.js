import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MIGRATIONS } from '../electron/db/database.js'
import { createMemoryService } from '../electron/memory/memoryService.js'
import { createProfileService } from '../electron/memory/profileService.js'
import { createUsageService } from '../electron/usage/usageService.js'
import { createPlatformService } from '../electron/platform/platformService.js'

let DatabaseSync = null
try {
  ;({ DatabaseSync } = await import('node:sqlite'))
} catch {
  DatabaseSync = null
}

const NOW = new Date(2026, 11, 24, 10, 0, 0).getTime()

function createDatabase(t) {
  if (!DatabaseSync) {
    t.skip('当前 Node 未提供 node:sqlite，跳过真实 SQLite 校验')
    return null
  }
  const db = new DatabaseSync(':memory:')
  for (const migration of MIGRATIONS) migration.up(db)
  return db
}

function createTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'py-study-profile-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('记忆：写入过滤、去重、清空与预算裁剪', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createMemoryService({ getDatabase: () => db, now: () => NOW })

  const entry = service.save({ kind: 'preference', content: '偏好用 Python 示例讲解' })
  assert.equal(entry.kind, 'preference')

  assert.throws(() => service.save({ content: '短' }), /太短/)
  assert.throws(() => service.save({ content: '我的 api_key 是 sk-abcdefghijk' }), /密钥/)
  assert.throws(() => service.save({ content: 'x'.repeat(600) }), /太长/)

  const duplicate = service.save({ content: '偏好用 Python 示例讲解' })
  assert.equal(duplicate.id, entry.id)
  assert.equal(service.list({}).length, 1)

  assert.equal(service.remember({ content: '短' }), null)

  service.save({ content: '正在学习 FastAPI 的依赖注入与路由分层设计' })
  service.save({ content: '已完成事件循环与协程调度相关的练习' })
  const selected = service.selectForPrompt({ query: 'FastAPI', budgetTokens: 40 })
  assert.ok(selected.entries.length <= 3)
  assert.ok(selected.usedTokens <= 40)

  const profile = createProfileService({ getDatabase: () => db, now: () => NOW })
  profile.set({ key: 'preferences', value: { depth: 'deep' } })
  service.clear()
  assert.equal(service.list({}).length, 0)
  assert.deepEqual(profile.get(), {})
})

test('画像：白名单键、读写与删除', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createProfileService({ getDatabase: () => db, now: () => NOW })

  service.set({ key: 'weak_points', value: ['生成器', '装饰器'] })
  assert.deepEqual(service.get().weak_points, ['生成器', '装饰器'])
  assert.throws(() => service.set({ key: 'secret', value: 1 }), /不支持的画像键/)
  service.remove({ key: 'weak_points' })
  assert.deepEqual(service.get(), {})
})

test('用量：同日累加、汇总与预算提醒', (t) => {
  const db = createDatabase(t)
  if (!db) return
  const service = createUsageService({ getDatabase: () => db, now: () => NOW })

  service.record({ model: 'gpt-4o-mini', purpose: 'chat', tokensIn: 100, tokensOut: 50 })
  service.record({ model: 'gpt-4o-mini', purpose: 'chat', tokensIn: 20, tokensOut: 10 })
  service.record({ model: 'local', purpose: 'embed', tokensIn: 300, tokensOut: 0, costMicro: 500 })

  const summary = service.summary({})
  assert.equal(summary.totals.tokensIn, 420)
  assert.equal(summary.totals.tokensOut, 60)
  assert.equal(summary.totals.costMicro, 500)
  assert.equal(summary.rows.length, 2)

  service.setBudget({ limitMicro: 100 })
  const checked = service.check()
  assert.equal(checked.exceeded, true)
  assert.equal(checked.usedMicro, 500)

  assert.throws(() => service.record({ tokensIn: 1 }), /缺少模型或用途/)
})

test('平台：备份、恢复文件与检查更新', async (t) => {
  const db = createDatabase(t)
  if (!db) return
  const dir = createTempDir(t)
  const dbPath = path.join(dir, 'pystudy.db')
  const backupDir = path.join(dir, 'backup')

  const service = createPlatformService({
    getDatabase: () => db,
    getDatabasePath: () => dbPath,
    now: () => NOW,
    currentVersion: '2.0.0',
    manifestUrl: null,
  })

  const backup = service.backup({ dir: backupDir })
  assert.ok(fs.existsSync(backup.path))
  const header = fs.readFileSync(backup.path).subarray(0, 15).toString('utf8')
  assert.equal(header, 'SQLite format 3')

  const restored = service.restore({ path: backup.path })
  assert.equal(restored.needsRestart, true)
  assert.ok(fs.existsSync(`${dbPath}.restore`))

  const badFile = path.join(dir, 'bad.db')
  fs.writeFileSync(badFile, 'not a database')
  assert.throws(() => service.restore({ path: badFile }), /不是有效的 SQLite/)
  assert.throws(() => service.backup({ dir: '' }), /未指定备份目录/)

  const notConfigured = await service.checkUpdate()
  assert.equal(notConfigured.configured, false)

  const configured = createPlatformService({
    getDatabase: () => db,
    getDatabasePath: () => dbPath,
    currentVersion: '2.0.0',
    manifestUrl: 'https://example.com/version.json',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ version: '2.1.0', url: 'https://example.com/download', notes: '新功能' }),
    }),
  })
  const update = await configured.checkUpdate()
  assert.equal(update.hasUpdate, true)
  assert.equal(update.latest, '2.1.0')
})
