import path from 'node:path'
import { redactSecrets } from '../redact.js'

/**
 * 守卫专用脱敏：把项目根下的绝对路径改写为项目相对路径，
 * 工作区根与用户目录改写为占位符，并统一替换密钥类敏感串。
 */

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function rootVariants(root) {
  const normalized = root.replace(/[\\/]+$/, '')
  if (!normalized) return []
  return [...new Set([normalized, normalized.replace(/\\/g, '/'), normalized.replace(/\\/g, '\\\\')])]
}

/**
 * 替换单个根：先替换「根 + 分隔符」，再处理只有根本身的情况
 * @param {string} text
 * @param {string} root
 * @param {string} placeholder 空字符串表示替换为相对路径
 */
function replaceRoot(text, root, placeholder) {
  const variants = rootVariants(root).sort((a, b) => b.length - a.length)
  let output = text

  for (const variant of variants) {
    const separatorRe = new RegExp(`(${escapeRegExp(variant)})[\\\\/]`, 'g')
    output = output.replace(separatorRe, placeholder === '' ? '' : `${placeholder}/`)
  }

  for (const variant of variants) {
    output = output.split(variant).join(placeholder === '' ? '.' : placeholder)
  }

  return output
}

/**
 * @param {unknown} input
 * @param {{ projectRoot?: string|null, workspaceRoot?: string|null, homeDir?: string|null }} [options]
 * @returns {string}
 */
export function redactForProject(input, options = {}) {
  let text = redactSecrets(typeof input === 'string' ? input : String(input ?? ''))

  if (options.projectRoot) {
    text = replaceRoot(text, path.resolve(options.projectRoot), '')
  }
  if (options.workspaceRoot) {
    text = replaceRoot(text, path.resolve(options.workspaceRoot), '<workspace>')
  }
  if (options.homeDir) {
    text = replaceRoot(text, path.resolve(options.homeDir), '~')
  }

  return text
}
