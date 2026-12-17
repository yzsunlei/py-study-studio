import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSecretStore, maskSecret } from '../electron/model/secretStore.js'

function createFakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer) => buffer.toString('utf8').replace(/^enc:/, ''),
  }
}

function tempFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-secret-'))
  return path.join(dir, name)
}

test('掩码只保留可辨识部分', () => {
  assert.equal(maskSecret('sk-abcdefghijklmnop'), 'sk-****mnop')
  assert.equal(maskSecret('ghp_abcdefghijklmnop'), 'gh****mnop')
  assert.equal(maskSecret('short'), '****')
  assert.equal(maskSecret('12345678'), '****')
  assert.equal(maskSecret(''), '')
  assert.equal(maskSecret(null), '')
})

test('安全可用时密文落盘，文件不含明文', () => {
  const file = tempFile('model-secrets.json')
  const store = createSecretStore({ file, safeStorage: createFakeSafeStorage() })

  const saved = store.save('provider:1', 'sk-abcdefghijklmnop')
  assert.equal(saved.persisted, true)
  assert.equal(saved.masked, 'sk-****mnop')

  const raw = fs.readFileSync(file, 'utf8')
  assert.ok(!raw.includes('sk-abcdefghijklmnop'))
  assert.ok(raw.includes('provider:1'))

  assert.equal(store.get('provider:1'), 'sk-abcdefghijklmnop')
  assert.equal(store.mask('provider:1'), 'sk-****mnop')
  assert.equal(store.isPersisted('provider:1'), true)
  assert.equal(store.has('provider:1'), true)
})

test('重新创建实例后仍可解密（模拟应用重启）', () => {
  const file = tempFile('model-secrets.json')
  const safeStorage = createFakeSafeStorage()
  createSecretStore({ file, safeStorage }).save('provider:2', 'sk-zzzzzzzzzzzzzzzz')

  const restarted = createSecretStore({ file, safeStorage })
  assert.equal(restarted.get('provider:2'), 'sk-zzzzzzzzzzzzzzzz')
  assert.equal(restarted.mask('provider:2'), 'sk-****zzzz')
})

test('删除密钥后不再可读', () => {
  const file = tempFile('model-secrets.json')
  const store = createSecretStore({ file, safeStorage: createFakeSafeStorage() })
  store.save('provider:3', 'sk-abcdefghijklmnop')
  store.remove('provider:3')

  assert.equal(store.get('provider:3'), null)
  assert.equal(store.mask('provider:3'), '')
  assert.equal(store.has('provider:3'), false)
})

test('安全存储不可用时降级为仅本次会话，不落盘', () => {
  const file = tempFile('model-secrets.json')
  const store = createSecretStore({ file, safeStorage: null })

  const saved = store.save('provider:4', 'sk-sessiononlyvalue')

  assert.equal(saved.persisted, false)
  assert.equal(fs.existsSync(file), false)
  assert.equal(store.get('provider:4'), 'sk-sessiononlyvalue')
  assert.equal(store.isPersisted('provider:4'), false)

  // 新会话（内存清空）读不到旧密钥，且磁盘上没有任何明文
  const nextSession = createSecretStore({ file, safeStorage: null })
  assert.equal(nextSession.get('provider:4'), null)
  assert.equal(fs.existsSync(file), false)
})

test('加解密抛错时降级为会话存储而不是崩溃', () => {
  const file = tempFile('model-secrets.json')
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: () => {
      throw new Error('keychain locked')
    },
    decryptString: () => '',
  }
  const store = createSecretStore({ file, safeStorage })

  const saved = store.save('provider:5', 'sk-abcdefghijklmnop')
  assert.equal(saved.persisted, false)
  assert.equal(store.get('provider:5'), 'sk-abcdefghijklmnop')
})

test('空引用与空密钥被拒绝', () => {
  const file = tempFile('model-secrets.json')
  const store = createSecretStore({ file, safeStorage: createFakeSafeStorage() })
  assert.throws(() => store.save('', 'x'))
  assert.throws(() => store.save('provider:6', '   '))
})
