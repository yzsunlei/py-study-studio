import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModelProviderService } from '../electron/model/providerService.js'
import { createSecretStore } from '../electron/model/secretStore.js'

const silentLogger = { info() {}, warn() {}, error() {} }

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer) => buffer.toString('utf8').replace(/^enc:/, ''),
  }
}

function createFakeRepository() {
  const rows = new Map()
  const scenes = new Map()

  return {
    rows,
    list() {
      return [...rows.values()]
    },
    get(id) {
      return rows.get(id) ?? null
    },
    upsert(provider) {
      const existing = rows.get(provider.id)
      const row = {
        ...provider,
        createdAt: existing?.createdAt ?? 1,
        updatedAt: 2,
      }
      rows.set(provider.id, row)
      return row
    },
    remove(id) {
      rows.delete(id)
      for (const [scenario, value] of scenes) {
        if (value === id) scenes.delete(scenario)
      }
    },
    setDefault(id) {
      for (const row of rows.values()) row.isDefault = row.id === id
    },
    setSceneDefault(scenario, id) {
      scenes.set(scenario, id)
    },
    getSceneDefaults() {
      return Object.fromEntries(scenes)
    },
  }
}

function createFakeUsage() {
  const calls = []
  return {
    calls,
    record(entry) {
      calls.push(entry)
      return { missing: entry.inputTokens === null && entry.outputTokens === null }
    },
  }
}

function setup(overrides = {}) {
  const db = { fake: true }
  const repository = createFakeRepository()
  const usage = createFakeUsage()
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-model-')), 'secrets.json')
  const secretStore = createSecretStore({ file, safeStorage: fakeSafeStorage() })

  const service = createModelProviderService({
    getDatabase: () => db,
    secretStore,
    logger: silentLogger,
    providerRepositoryFactory: () => repository,
    usageRepositoryFactory: () => usage,
    isOnline: () => true,
    now: () => 1000,
    ...overrides,
  })

  return { service, repository, usage, secretStore, file, db }
}

test('保存配置后列表返回掩码，且不返回密钥明文', () => {
  const { service, repository } = setup()

  const snapshot = service.save({
    name: '本地 Ollama',
    apiFormat: 'chat',
    baseUrl: 'http://127.0.0.1:11434/v1/',
    model: 'qwen2.5:7b',
    apiKey: 'sk-abcdefghijklmnop',
    maxTokens: '2048',
    thinking: 'auto',
  })

  assert.equal(snapshot.providers.length, 1)
  const provider = snapshot.providers[0]
  assert.equal(provider.apiFormat, 'openai')
  assert.equal(provider.baseUrl, 'http://127.0.0.1:11434/v1')
  assert.equal(provider.maxTokens, 2048)
  assert.equal(provider.thinking, 'auto')
  assert.equal(provider.secretMask, 'sk-****mnop')
  assert.equal(provider.secretPersisted, true)
  assert.equal(provider.secretSessionOnly, false)
  assert.equal(Object.hasOwn(provider, 'apiKey'), false)

  // 数据库只保存引用名
  assert.equal(repository.get(provider.id).secretRef, `provider:${provider.id}`)
})

test('编辑时不填密钥则保留原密钥，clearKey 才清除', () => {
  const { service, secretStore } = setup()
  const created = service.save({
    name: 'A',
    model: 'gpt-4o-mini',
    apiFormat: 'openai',
    apiKey: 'sk-abcdefghijklmnop',
  })
  const id = created.providers[0].id

  const updated = service.save({ id, name: 'A2', model: 'gpt-4o', apiFormat: 'openai' })
  assert.equal(updated.providers[0].name, 'A2')
  assert.equal(updated.providers[0].secretMask, 'sk-****mnop')

  const cleared = service.save({ id, model: 'gpt-4o', clearKey: true })
  assert.equal(cleared.providers[0].secretMask, '')
  assert.equal(secretStore.get(`provider:${id}`), null)
})

test('场景默认与通用默认分开保存', () => {
  const { service } = setup()
  const chat = service.save({ name: '对话', model: 'gpt-4o-mini', apiFormat: 'openai' })
  const chatId = chat.providers[0].id
  const artifact = service.save({ name: '产物', model: 'claude-3-7-sonnet', apiFormat: 'anthropic' })
  const artifactId = artifact.providers.find((row) => row.model === 'claude-3-7-sonnet').id

  service.setDefault({ id: chatId, scenario: 'chat' })
  const snapshot = service.setDefault({ id: artifactId, scenario: 'artifact' })

  assert.equal(snapshot.defaults.chat, chatId)
  assert.equal(snapshot.defaults.artifact, artifactId)
  assert.equal(snapshot.defaults.general, null)

  const general = service.setDefault({ id: artifactId })
  assert.equal(general.defaults.general, artifactId)
  assert.equal(general.providers.find((row) => row.id === artifactId).isDefault, true)
})

test('删除配置同时清理密钥与场景默认', () => {
  const { service, secretStore } = setup()
  const created = service.save({
    name: 'A',
    model: 'gpt-4o-mini',
    apiFormat: 'openai',
    apiKey: 'sk-abcdefghijklmnop',
  })
  const id = created.providers[0].id
  service.setDefault({ id, scenario: 'chat' })

  const snapshot = service.remove(id)

  assert.equal(snapshot.providers.length, 0)
  assert.equal(snapshot.defaults.chat, null)
  assert.equal(secretStore.get(`provider:${id}`), null)
})

test('无数据库时列表降级为空并给出原因，保存抛 DB_UNAVAILABLE', () => {
  const { service } = setup({ getDatabase: () => null })

  const snapshot = service.list()
  assert.equal(snapshot.dbReady, false)
  assert.equal(snapshot.providers.length, 0)
  assert.match(snapshot.reason, /数据库/)

  assert.throws(
    () => service.save({ model: 'gpt-4o-mini' }),
    (error) => error.code === 'DB_UNAVAILABLE',
  )
})

test('离线时云端点短路为 MODEL_OFFLINE，不调用模型', async () => {
  let called = false
  const { service } = setup({
    isOnline: () => false,
    modelFactory: () => {
      called = true
      return { invoke: async () => ({ content: 'pong' }) }
    },
  })
  const created = service.save({
    name: '云端',
    model: 'gpt-4o-mini',
    apiFormat: 'openai',
    baseUrl: 'https://api.openai.com/v1',
  })
  const id = created.providers[0].id

  await assert.rejects(
    service.test({ id }),
    (error) => error.code === 'MODEL_OFFLINE',
  )
  assert.equal(called, false)
})

test('离线时本地端点仍可测试', async () => {
  const { service } = setup({
    isOnline: () => false,
    modelFactory: () => ({ invoke: async () => ({ content: 'pong', usage_metadata: null }) }),
  })
  const created = service.save({
    name: '本地',
    model: 'qwen2.5:7b',
    apiFormat: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
  })
  const id = created.providers[0].id

  const result = await service.test({ id })
  assert.equal(result.ok, true)
  assert.equal(result.model, 'qwen2.5:7b')
})

test('测试成功记录用量并返回耗时', async () => {
  let received = null
  const { service, usage } = setup({
    modelFactory: (config) => {
      received = config
      return {
        invoke: async () => ({
          content: 'pong',
          usage_metadata: { input_tokens: 3, output_tokens: 2 },
        }),
      }
    },
  })
  const created = service.save({
    name: 'A',
    model: 'gpt-4o-mini',
    apiFormat: 'openai',
    apiKey: 'sk-abcdefghijklmnop',
  })
  const id = created.providers[0].id

  const result = await service.test({ id })

  assert.equal(result.ok, true)
  assert.equal(result.latencyMs, 0)
  assert.equal(result.reply, 'pong')
  assert.deepEqual(result.usage, { inputTokens: 3, outputTokens: 2 })
  assert.equal(result.usageMissing, false)
  assert.equal(received.apiKey, 'sk-abcdefghijklmnop')
  assert.equal(usage.calls.length, 1)
  assert.equal(usage.calls[0].inputTokens, 3)
})

test('端点不返回用量时记为 missing，不做估算', async () => {
  const { service, usage } = setup({
    modelFactory: () => ({ invoke: async () => ({ content: 'pong' }) }),
  })
  const created = service.save({ name: 'A', model: 'gpt-4o-mini', apiFormat: 'openai' })
  const id = created.providers[0].id

  const result = await service.test({ id })

  assert.equal(result.usageMissing, true)
  assert.equal(usage.calls[0].inputTokens, null)
  assert.equal(usage.calls[0].outputTokens, null)
})

test('测试失败返回分类后的错误码', async () => {
  const { service } = setup({
    modelFactory: () => ({
      invoke: async () => {
        const error = new Error('Unauthorized')
        error.status = 401
        throw error
      },
    }),
  })
  const created = service.save({ name: 'A', model: 'gpt-4o-mini', apiFormat: 'openai' })
  const id = created.providers[0].id

  await assert.rejects(
    service.test({ id }),
    (error) => error.code === 'MODEL_AUTH_FAILED' && error.message.includes('鉴权'),
  )
})

test('未保存的表单也能测试，并使用表单里的密钥', async () => {
  let received = null
  const { service } = setup({
    modelFactory: (config) => {
      received = config
      return { invoke: async () => ({ content: 'pong' }) }
    },
  })

  const result = await service.test({
    apiFormat: 'anthropic',
    model: 'claude-3-7-sonnet-latest',
    baseUrl: 'https://api.anthropic.com/v1',
    apiKey: 'sk-ant-abcdefghijklmnop',
    thinking: 'low',
  })

  assert.equal(result.ok, true)
  assert.equal(received.baseUrl, 'https://api.anthropic.com')
  assert.equal(received.apiKey, 'sk-ant-abcdefghijklmnop')
  assert.equal(received.thinking, 'low')
})
