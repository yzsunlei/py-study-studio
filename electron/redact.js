/**
 * 脱敏：统一处理密钥与绝对路径，所有对外输出（日志、错误、工具结果）都必须经过这里。
 */

const SECRET_PATTERNS = [
  // 先匹配更具体的 sk-ant-，避免被通用 sk- 规则抢先
  { name: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g, mask: 'sk-ant-***' },
  { name: 'openai-key', re: /\bsk-(?!ant-)[A-Za-z0-9_-]{16,}/g, mask: 'sk-***' },
  { name: 'auth-header', re: /\bBearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, mask: 'Bearer ***' },
  { name: 'aws-key', re: /\bAKIA[0-9A-Z]{16}\b/g, mask: 'AKIA***' },
  { name: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, mask: 'gh*_***' },
  { name: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g, mask: 'xox*-***' },
  // 非 Bearer 形态的授权头（部分兼容端点用 x-api-key / api-key）
  { name: 'authorization-header', re: /(authorization\s*[:=]\s*)(?!Bearer\b)\S+/gi, mask: '$1***' },
  { name: 'x-api-key-header', re: /((?:x-)?api-key\s*[:=]\s*)\S+/gi, mask: '$1***' },
]

/**
 * 替换密钥类敏感串
 * @param {unknown} input
 * @returns {string}
 */
export function redactSecrets(input) {
  let text = typeof input === 'string' ? input : String(input ?? '')
  for (const { re, mask } of SECRET_PATTERNS) {
    text = text.replace(re, mask)
  }
  return text
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 把绝对路径替换为占位符，避免日志中出现用户真实目录结构
 * @param {unknown} input
 * @param {{ workspaceRoot?: string|null, homeDir?: string|null }} [options]
 * @returns {string}
 */
export function redactPaths(input, options = {}) {
  let text = typeof input === 'string' ? input : String(input ?? '')
  const roots = []

  if (options.workspaceRoot) roots.push({ root: options.workspaceRoot, placeholder: '<workspace>' })
  if (options.homeDir) roots.push({ root: options.homeDir, placeholder: '~' })

  // 以长度倒序，保证更深的根先被替换
  roots.sort((a, b) => b.root.length - a.root.length)

  for (const { root, placeholder } of roots) {
    const normalized = root.replace(/[\\/]+$/, '')
    if (!normalized) continue
    // 同一路径可能以原生分隔符、POSIX 分隔符、或 JSON 转义后的双反斜杠出现
    const variants = new Set([
      normalized,
      normalized.replace(/\\/g, '/'),
      normalized.replace(/\\/g, '\\\\'),
    ])
    for (const variant of variants) {
      const re = new RegExp(escapeRegExp(variant), process.platform === 'win32' ? 'gi' : 'g')
      text = text.replace(re, placeholder)
    }
  }

  return text
}

/**
 * 组合脱敏
 * @param {unknown} input
 * @param {{ workspaceRoot?: string|null, homeDir?: string|null }} [options]
 * @returns {string}
 */
export function redact(input, options = {}) {
  return redactPaths(redactSecrets(input), options)
}
