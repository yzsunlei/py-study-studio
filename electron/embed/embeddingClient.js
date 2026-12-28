/**
 * 嵌入客户端：OpenAI 兼容 / Ollama 两种端点。
 * 未配置时 isConfigured() 为 false，检索自动降级为全文 + 符号，不阻塞对话。
 */

function trimTrailingSlash(value) {
  return String(value ?? '').replace(/\/+$/, '')
}

/** 从环境变量解析嵌入配置；未配置返回 null */
export function resolveEmbeddingConfigFromEnv(env = process.env) {
  const baseUrl = trimTrailingSlash(env.PYSTUDY_EMBEDDING_BASE_URL)
  const model = String(env.PYSTUDY_EMBEDDING_MODEL ?? '').trim()
  if (!baseUrl || !model) return null
  return {
    provider: env.PYSTUDY_EMBEDDING_PROVIDER === 'ollama' ? 'ollama' : 'openai',
    baseUrl,
    model,
    apiKey: String(env.PYSTUDY_EMBEDDING_API_KEY ?? ''),
    timeoutMs: 20_000,
  }
}

/**
 * @param {{ resolveConfig?: () => any, fetchImpl?: typeof fetch }} options
 */
export function createEmbeddingClient(options = {}) {
  const resolveConfig = options.resolveConfig ?? (() => resolveEmbeddingConfigFromEnv())
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  function currentConfig() {
    const config = resolveConfig()
    if (!config?.baseUrl || !config?.model) return null
    return config
  }

  function isConfigured() {
    return Boolean(currentConfig())
  }

  async function embed(texts) {
    const config = currentConfig()
    if (!config) return null
    const inputs = (texts ?? []).map((text) => String(text ?? '')).filter((text) => text !== '')
    if (inputs.length === 0) return []

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 20_000)
    try {
      if (config.provider === 'ollama') {
        const vectors = []
        for (const input of inputs) {
          const response = await fetchImpl(`${config.baseUrl}/api/embeddings`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ model: config.model, prompt: input }),
            signal: controller.signal,
          })
          if (!response.ok) throw new Error(`Ollama 嵌入失败：HTTP ${response.status}`)
          const payload = await response.json()
          if (!Array.isArray(payload?.embedding)) throw new Error('Ollama 嵌入返回格式不正确')
          vectors.push(payload.embedding)
        }
        return vectors
      }

      const headers = { 'content-type': 'application/json' }
      if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`
      const response = await fetchImpl(`${config.baseUrl}/v1/embeddings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: config.model, input: inputs }),
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`嵌入接口失败：HTTP ${response.status}`)
      const payload = await response.json()
      const data = Array.isArray(payload?.data) ? payload.data : []
      const vectors = data.map((entry) => entry.embedding)
      if (vectors.length !== inputs.length) throw new Error('嵌入返回数量与输入不一致')
      return vectors
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    isConfigured,
    embed,
    provider: () => currentConfig()?.provider ?? null,
    model: () => currentConfig()?.model ?? null,
  }
}

/** 余弦相似度（未归一化向量也可用） */
export function cosineSimilarity(left, right) {
  if (!left || !right || left.length !== right.length) return 0
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index]
    leftNorm += left[index] * left[index]
    rightNorm += right[index] * right[index]
  }
  if (leftNorm === 0 || rightNorm === 0) return 0
  return dot / Math.sqrt(leftNorm * rightNorm)
}
