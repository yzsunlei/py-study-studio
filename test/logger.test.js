import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLogger } from '../electron/logger.js'

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

test('日志落盘且写入前完成脱敏', () => {
  const dir = makeTempDir('pystudy-log-')
  const workspaceRoot = makeTempDir('pystudy-ws-')
  const logger = createLogger({ dir, workspaceRoot, homeDir: null, minLevel: 'debug' })

  logger.info('调用失败', {
    key: 'sk-abcdefghijklmnopqrstuvwxyz012345',
    file: path.join(workspaceRoot, 'src', 'a.ts'),
  })

  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.log'))
  assert.equal(files.length, 1)

  const content = fs.readFileSync(path.join(dir, files[0]), 'utf8')
  assert.ok(content.includes('sk-***'))
  assert.ok(!content.includes('abcdefghijklmnopqrstuvwxyz012345'))
  assert.ok(content.includes('<workspace>'))
  assert.ok(!content.includes(workspaceRoot))
})

test('超过大小上限时轮转为 .1', () => {
  const dir = makeTempDir('pystudy-rot-')
  const logger = createLogger({ dir, maxBytes: 80, minLevel: 'debug' })

  logger.info('a'.repeat(120))
  logger.info('b'.repeat(120))

  const files = fs.readdirSync(dir)
  assert.ok(files.some((name) => name.endsWith('.log')))
  assert.ok(files.some((name) => name.endsWith('.log.1')))
})

test('过期日志被清理', () => {
  const dir = makeTempDir('pystudy-clean-')
  const stale = path.join(dir, '2000-01-01.log')
  fs.writeFileSync(stale, 'old', 'utf8')
  const old = new Date('2000-01-01T00:00:00Z')
  fs.utimesSync(stale, old, old)

  const logger = createLogger({ dir, retentionDays: 7 })
  logger.cleanup()

  assert.equal(fs.existsSync(stale), false)
})

test('切换目录后写入新位置', () => {
  const first = makeTempDir('pystudy-log1-')
  const second = makeTempDir('pystudy-log2-')
  const logger = createLogger({ dir: first, minLevel: 'debug' })

  logger.info('before')
  logger.setDirectory(second)
  logger.info('after')

  assert.equal(fs.readdirSync(first).filter((n) => n.endsWith('.log')).length, 1)
  assert.equal(fs.readdirSync(second).filter((n) => n.endsWith('.log')).length, 1)
})
