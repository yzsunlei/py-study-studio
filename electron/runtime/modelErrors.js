import { ErrorCodes } from '../errors.js'
import { redactSecrets } from '../redact.js'

/**
 * 供应商原始错误 → 可操作分类。日志与界面都只使用这里的结果，避免各写一套。
 */

const NETWORK_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
])

const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'])

const PATTERNS = [
  {
    re: /model.*(not\s*found|does not exist|doesn't exist|不存在|unknown model)|no such model/i,
    code: ErrorCodes.MODEL_NOT_FOUND,
    hint: '请检查模型名称是否与端点提供的一致；OpenAI 兼容端点常用「供应商前缀/模型名」。',
  },
  {
    re: /invalid.*(api[\s_-]?key|token)|unauthorized|authentication|鉴权失败|api key/i,
    code: ErrorCodes.MODEL_AUTH_FAILED,
    hint: '鉴权失败：请重新填写 API Key，并确认该 Key 有权限访问所填模型。',
  },
  {
    re: /rate limit|too many requests|quota|insufficient_quota|限流/i,
    code: ErrorCodes.MODEL_RATE_LIMITED,
    hint: '请求过于频繁或额度不足，请稍后重试或检查账户余额。',
  },
  {
    re: /reasoning_effort|reasoning\.effort|unsupported.*(parameter|format)|not support.*(parameter|format)|does not support/i,
    code: ErrorCodes.MODEL_FORMAT_UNSUPPORTED,
    hint: '该端点不接受当前接口格式或思考参数，请切换 API 格式（Chat / Responses / Anthropic）后重试。',
  },
]

const STATUS_MAP = {
  400: {
    code: ErrorCodes.MODEL_UNKNOWN_ERROR,
    hint: '端点拒绝了请求，请检查模型名称、思考参数与最大输出长度。',
  },
  401: {
    code: ErrorCodes.MODEL_AUTH_FAILED,
    hint: '鉴权失败，请重新填写 API Key。',
  },
  403: {
    code: ErrorCodes.MODEL_AUTH_FAILED,
    hint: '该 Key 无权访问此模型，请检查账户权限或区域限制。',
  },
  404: {
    code: ErrorCodes.MODEL_NOT_FOUND,
    hint: '端点或模型不存在，请检查 baseUrl 是否填到 /v1 一级、模型名是否正确。',
  },
  408: {
    code: ErrorCodes.MODEL_TIMEOUT,
    hint: '端点响应超时，请检查网络或改用本地模型。',
  },
  429: {
    code: ErrorCodes.MODEL_RATE_LIMITED,
    hint: '触发限流或额度不足，请稍后重试。',
  },
}

function result(code, message, hint) {
  return { code, message: redactSecrets(message), hint }
}

function statusOf(error) {
  const status = error?.status ?? error?.statusCode ?? error?.response?.status ?? error?.cause?.status
  return Number.isFinite(status) ? status : null
}

function messageOf(error) {
  if (typeof error === 'string') return error
  const parts = [error?.message, error?.cause?.message, error?.response?.data?.error?.message]
    .filter((item) => typeof item === 'string' && item.length > 0)
  return parts[0] ?? '未知错误'
}

/**
 * @param {unknown} error
 * @param {{ offline?: boolean }} [options]
 * @returns {{ code: string, message: string, hint: string }}
 */
export function classifyModelError(error, options = {}) {
  if (options.offline) {
    return result(
      ErrorCodes.MODEL_OFFLINE,
      '当前无网络，无法连接云端模型',
      '请检查网络连接；如果使用 Ollama / LM Studio 等本地端点，请确认服务已启动。',
    )
  }

  const message = messageOf(error)
  const codeName = String(error?.code ?? error?.cause?.code ?? '')
  const status = statusOf(error)

  if (error?.code === ErrorCodes.MODEL_FORMAT_UNSUPPORTED) {
    return result(
      ErrorCodes.MODEL_FORMAT_UNSUPPORTED,
      message,
      '该端点不支持所选 API 格式，请改用 Chat（openai）格式。',
    )
  }

  if (error?.name === 'AbortError' || TIMEOUT_CODES.has(codeName)) {
    return result(ErrorCodes.MODEL_TIMEOUT, message, '请求超时，请检查网络或缩短超时设置后重试。')
  }

  if (NETWORK_CODES.has(codeName)) {
    return result(
      ErrorCodes.MODEL_NETWORK_ERROR,
      message,
      '无法连接端点，请检查 baseUrl、代理与本地服务是否运行。',
    )
  }

  for (const pattern of PATTERNS) {
    if (pattern.re.test(message)) {
      return result(pattern.code, message, pattern.hint)
    }
  }

  if (status && STATUS_MAP[status]) {
    // 端点根本没有 /responses 路由时，报错通常是 404 + 路径提示，归一为「格式不支持」
    if (status === 404 && /\/responses\b/i.test(message)) {
      return result(
        ErrorCodes.MODEL_FORMAT_UNSUPPORTED,
        message,
        '该端点没有 Responses 接口，请把 API 格式切换为 Chat（openai）后重试。',
      )
    }
    return result(STATUS_MAP[status].code, message, STATUS_MAP[status].hint)
  }

  if (status === 400 || status === 422) {
    return result(
      ErrorCodes.MODEL_UNKNOWN_ERROR,
      message,
      '端点拒绝了请求，请检查模型名称、思考参数与最大输出长度。',
    )
  }

  return result(
    ErrorCodes.MODEL_UNKNOWN_ERROR,
    message,
    '调用失败，请查看日志中的分类信息并检查配置。',
  )
}
