import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { createModel } from '../runtime/modelFactory.js'
import {
  normalizeApiFormat,
  normalizeBaseUrl,
  normalizeMaxTokens,
  normalizeThinkingLevel,
} from '../runtime/modelFormats.js'
import { classifyModelError } from '../runtime/modelErrors.js'
import { createProviderRepository, createUsageRepository } from './providerRepository.js'

/**
 * 模型配置服务：provider 增删改查、场景默认、连通性测试与用量记录。
 * 密钥只经过 secretStore，任何返回值都不包含明文。
 */

const SCENARIOS = ['chat', 'artifact']
const DEFAULT_TEST_TIMEOUT_MS = 20000
const TEST_PROMPT = '请只回复 pong（两个字母）。'
const DB_REQUIRED_MESSAGE = '模型配置需要可用的本地数据库：请先选择工作区，并确认数据库正常。'

function isLocalEndpoint(baseUrl) {
  if (!baseUrl) return false
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)(:|\/|$)/i.test(
    baseUrl,
  )
}

function previewText(content) {
  if (typeof content === 'string') return content.slice(0, 80)
  if (!Array.isArray(content)) return ''
  const text = content
    .map((part) => (typeof part === 'string' ? part : part?.text ?? ''))
    .join('')
    .trim()
  return text.slice(0, 80)
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   secretStore: ReturnType<typeof import('./secretStore.js').createSecretStore>,
 *   logger?: { info: Function, warn: Function, error: Function },
 *   isOnline?: () => boolean,
 *   modelFactory?: typeof createModel,
 *   providerRepositoryFactory?: typeof createProviderRepository,
 *   usageRepositoryFactory?: typeof createUsageRepository,
 *   timeoutMs?: number,
 *   now?: () => number,
 * }} options
 */
export function createModelProviderService(options) {
  const {
    getDatabase,
    secretStore,
    logger,
    isOnline = () => true,
    modelFactory = createModel,
    providerRepositoryFactory = createProviderRepository,
    usageRepositoryFactory = createUsageRepository,
    timeoutMs = DEFAULT_TEST_TIMEOUT_MS,
    now = () => Date.now(),
  } = options

  /** @type {{ db: any, providers: any, usage: any }|null} */
  let cache = null

  function repositories(db) {
    if (!cache || cache.db !== db) {
      cache = {
        db,
        providers: providerRepositoryFactory(db),
        usage: usageRepositoryFactory(db),
      }
    }
    return cache
  }

  function currentDb() {
    try {
      return getDatabase?.() ?? null
    } catch {
      return null
    }
  }

  function requireRepository() {
    const db = currentDb()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, DB_REQUIRED_MESSAGE)
    return repositories(db).providers
  }

  function secretRefOf(id) {
    return `provider:${id}`
  }

  function decorate(row) {
    const ref = row.secretRef || secretRefOf(row.id)
    const masked = secretStore.mask(ref)
    return {
      id: row.id,
      name: row.name,
      apiFormat: row.apiFormat,
      baseUrl: row.baseUrl,
      model: row.model,
      maxTokens: row.maxTokens,
      thinking: row.thinking,
      isDefault: row.isDefault,
      updatedAt: row.updatedAt,
      secretMask: masked,
      secretPersisted: Boolean(masked) && secretStore.isPersisted(ref),
      secretSessionOnly: Boolean(masked) && !secretStore.isPersisted(ref),
    }
  }

  function list() {
    const db = currentDb()
    if (!db) {
      return {
        dbReady: false,
        reason: DB_REQUIRED_MESSAGE,
        secretAvailable: secretStore.isAvailable(),
        providers: [],
        defaults: { chat: null, artifact: null, general: null },
      }
    }

    const repo = repositories(db).providers
    const rows = repo.list()
    const scene = repo.getSceneDefaults()
    return {
      dbReady: true,
      reason: null,
      secretAvailable: secretStore.isAvailable(),
      providers: rows.map(decorate),
      defaults: {
        chat: scene.chat ?? null,
        artifact: scene.artifact ?? null,
        general: rows.find((row) => row.isDefault)?.id ?? null,
      },
    }
  }

  /**
   * 新增或更新配置；apiKey 为空表示保持不变（clearKey 才清除）
   * @param {Record<string, any>} input
   */
  function save(input = {}) {
    const repo = requireRepository()
    const id = typeof input.id === 'string' && input.id.trim() !== '' ? input.id.trim() : randomUUID()
    const existing = repo.get(id)

    const model = String(input.model ?? '').trim()
    if (!model) throw new AppError(ErrorCodes.MODEL_NOT_CONFIGURED, '请填写模型名称')

    const apiFormat = normalizeApiFormat(input.apiFormat)
    const baseUrl = normalizeBaseUrl(input.baseUrl, apiFormat)
    const name = String(input.name ?? '').trim() || existing?.name || model
    const maxTokens = normalizeMaxTokens(input.maxTokens)
    const thinking = normalizeThinkingLevel(input.thinking)
    const ref = secretRefOf(id)

    let persisted = existing ? secretStore.isPersisted(ref) : false
    if (input.clearKey) {
      secretStore.remove(ref)
      persisted = false
    } else if (typeof input.apiKey === 'string') {
      const key = input.apiKey.trim()
      if (key) persisted = secretStore.save(ref, key).persisted
    }

    repo.upsert({
      id,
      name,
      apiFormat,
      baseUrl,
      model,
      maxTokens,
      thinking,
      secretRef: persisted ? ref : null,
      isDefault: input.isDefault !== undefined ? Boolean(input.isDefault) : Boolean(existing?.isDefault),
    })

    if (input.isDefault) repo.setDefault(id)
    if (SCENARIOS.includes(input.defaultFor)) repo.setSceneDefault(input.defaultFor, id)

    logger?.info('模型配置已保存', {
      providerId: id,
      apiFormat,
      model,
      secretPersisted: persisted,
      secretAvailable: secretStore.isAvailable(),
    })

    return list()
  }

  function remove(id) {
    const repo = requireRepository()
    const target = String(id ?? '').trim()
    if (!target) throw new AppError(ErrorCodes.MODEL_NOT_CONFIGURED, '缺少要删除的配置')
    repo.remove(target)
    secretStore.remove(secretRefOf(target))
    logger?.info('模型配置已删除', { providerId: target })
    return list()
  }

  /**
   * @param {{ id?: string, scenario?: string }} payload
   */
  function setDefault(payload = {}) {
    const repo = requireRepository()
    const id = String(payload.id ?? '').trim()
    if (!id) throw new AppError(ErrorCodes.MODEL_NOT_CONFIGURED, '缺少要设为默认的配置')
    if (!repo.get(id)) throw new AppError(ErrorCodes.MODEL_NOT_CONFIGURED, '未找到该模型配置')

    if (SCENARIOS.includes(payload.scenario)) repo.setSceneDefault(payload.scenario, id)
    else repo.setDefault(id)

    return list()
  }

  /**
   * 合并「已保存配置」与「表单临时值」，用于未保存时的连通性测试
   * @param {Record<string, any>} input
   */
  function resolveConfig(input = {}) {
    const stored = input.id ? requireRepository().get(input.id) : null
    if (input.id && !stored) {
      throw new AppError(ErrorCodes.MODEL_NOT_CONFIGURED, '未找到该模型配置')
    }

    const pick = (key, fallback) => {
      if (input[key] !== undefined && input[key] !== null) return input[key]
      if (stored && stored[key] !== undefined && stored[key] !== null) return stored[key]
      return fallback
    }

    const apiFormat = normalizeApiFormat(pick('apiFormat', 'openai'))
    const typedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
    const storedKey = stored ? secretStore.get(secretRefOf(stored.id)) : null

    return {
      providerId: stored?.id ?? null,
      apiFormat,
      model: String(pick('model', '')).trim(),
      baseUrl: normalizeBaseUrl(pick('baseUrl', ''), apiFormat),
      maxTokens: normalizeMaxTokens(pick('maxTokens', null)),
      thinking: normalizeThinkingLevel(pick('thinking', 'off')),
      apiKey: typedKey || storedKey || '',
    }
  }

  /**
   * 按场景取默认模型（场景默认 → 通用默认）；未配置时抛出可操作错误
   * @param {string} [scenario]
   */
  function resolveForScenario(scenario = 'chat') {
    const repo = requireRepository()
    const sceneId = repo.getSceneDefault(scenario)
    const general = repo.list().find((item) => item.isDefault) ?? null
    const id = sceneId || general?.id || null

    if (!id) {
      throw new AppError(
        ErrorCodes.MODEL_NOT_CONFIGURED,
        '尚未配置可用模型：请先在「设置」里添加模型并设为默认',
      )
    }
    if (!repo.get(id)) {
      if (general?.id && general.id !== id) return resolveConfig({ id: general.id })
      throw new AppError(ErrorCodes.MODEL_NOT_CONFIGURED, '默认模型已被删除，请重新选择默认模型')
    }
    return resolveConfig({ id })
  }

  /**
   * 记录用量；端点未返回用量时标记 missing，不估算
   * @param {{ runId?: string|null, providerId?: string|null, model?: string|null, usage?: any }} entry
   */
  function recordUsage(entry = {}) {
    const db = currentDb()
    if (!db) return { missing: true, skipped: true }

    const usage = entry.usage ?? null
    try {
      return repositories(db).usage.record({
        runId: entry.runId ?? null,
        providerId: entry.providerId ?? null,
        model: entry.model ?? null,
        inputTokens: Number.isFinite(usage?.input_tokens) ? usage.input_tokens : null,
        outputTokens: Number.isFinite(usage?.output_tokens) ? usage.output_tokens : null,
      })
    } catch (error) {
      logger?.warn('用量记录失败', { message: error?.message })
      return { missing: true, failed: true }
    }
  }

  /**
   * 连通性测试：真实发起一次最小请求，超时 20s，失败返回分类后的可操作提示
   * @param {{ id?: string } & Record<string, any>} input
   */
  async function test(input = {}) {
    const config = resolveConfig(input)
    if (!config.model) {
      throw new AppError(ErrorCodes.MODEL_NOT_CONFIGURED, '请先填写模型名称')
    }

    // 离线且非本地端点时直接短路，避免把网络问题写成异常堆栈
    if (!isLocalEndpoint(config.baseUrl) && !isOnline()) {
      const info = classifyModelError(null, { offline: true })
      logger?.warn('模型连通性测试跳过：当前无网络', { providerId: config.providerId })
      throw new AppError(info.code, `${info.message} —— ${info.hint}`)
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const startedAt = now()

    try {
      const model = modelFactory({ ...config, timeoutMs })
      const response = await model.invoke(TEST_PROMPT, { signal: controller.signal })
      const latencyMs = now() - startedAt
      const usage = response?.usage_metadata ?? null
      const recorded = recordUsage({
        providerId: config.providerId,
        model: config.model,
        usage,
      })

      logger?.info('模型连通性测试成功', {
        providerId: config.providerId,
        apiFormat: config.apiFormat,
        model: config.model,
        latencyMs,
      })

      return {
        ok: true,
        latencyMs,
        model: config.model,
        apiFormat: config.apiFormat,
        reply: previewText(response?.content),
        usage: usage
          ? {
              inputTokens: Number.isFinite(usage.input_tokens) ? usage.input_tokens : null,
              outputTokens: Number.isFinite(usage.output_tokens) ? usage.output_tokens : null,
            }
          : null,
        usageMissing: Boolean(recorded?.missing),
      }
    } catch (error) {
      const info = classifyModelError(error)
      logger?.warn('模型连通性测试失败', {
        providerId: config.providerId,
        apiFormat: config.apiFormat,
        model: config.model,
        code: info.code,
        message: info.message,
      })
      throw new AppError(info.code, `${info.message} —— ${info.hint}`, { hint: info.hint })
    } finally {
      clearTimeout(timer)
    }
  }

  return { list, save, remove, setDefault, test, recordUsage, resolveConfig, resolveForScenario }
}
