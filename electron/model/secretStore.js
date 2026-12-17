import fs from 'node:fs'
import path from 'node:path'

/**
 * 密钥安全存储：密文写入独立文件，数据库只保存引用名。
 * 系统安全存储不可用时降级为「仅本次会话」，绝不落明文。
 *
 * safeStorage 由调用方注入（Electron 主进程传 electron.safeStorage），便于单测。
 */

/**
 * 掩码：保留可辨识前缀与末四位，例如 sk-****abcd
 * @param {unknown} value
 * @returns {string}
 */
export function maskSecret(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return ''
  if (text.length <= 8) return '****'
  const prefix = text.startsWith('sk-') ? 'sk-' : text.slice(0, 2)
  return `${prefix}****${text.slice(-4)}`
}

/**
 * @param {{
 *   file: string,
 *   safeStorage?: { isEncryptionAvailable: () => boolean, encryptString: (v: string) => Buffer, decryptString: (v: Buffer) => string }|null,
 *   logger?: { warn: Function },
 * }} options
 */
export function createSecretStore(options) {
  const { file, safeStorage = null, logger } = options
  /** 安全存储不可用时的会话内明文，仅存在内存 */
  const sessionSecrets = new Map()

  function isAvailable() {
    try {
      return Boolean(safeStorage?.isEncryptionAvailable?.())
    } catch {
      return false
    }
  }

  function readEntries() {
    try {
      const raw = fs.readFileSync(file, 'utf8')
      const parsed = JSON.parse(raw)
      const entries = parsed?.entries
      return entries && typeof entries === 'object' ? entries : {}
    } catch {
      return {}
    }
  }

  function writeEntries(entries) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`, 'utf8')
    fs.renameSync(tmp, file)
  }

  /**
   * 保存密钥
   * @param {string} ref
   * @param {string} plaintext
   * @returns {{ persisted: boolean, masked: string }}
   */
  function save(ref, plaintext) {
    if (typeof ref !== 'string' || ref === '') throw new Error('缺少密钥引用名')
    if (typeof plaintext !== 'string' || plaintext.trim() === '') {
      throw new Error('密钥不能为空')
    }

    if (isAvailable()) {
      try {
        const encrypted = safeStorage.encryptString(plaintext)
        const entries = readEntries()
        entries[ref] = Buffer.from(encrypted).toString('base64')
        writeEntries(entries)
        sessionSecrets.delete(ref)
        return { persisted: true, masked: maskSecret(plaintext) }
      } catch (error) {
        logger?.warn('密钥加密失败，降级为仅本次会话', { message: error?.message })
      }
    }

    sessionSecrets.set(ref, plaintext)
    return { persisted: false, masked: maskSecret(plaintext) }
  }

  /**
   * @param {string} ref
   * @returns {string|null}
   */
  function get(ref) {
    if (sessionSecrets.has(ref)) return sessionSecrets.get(ref)
    if (!isAvailable()) return null
    const entry = readEntries()[ref]
    if (typeof entry !== 'string' || entry === '') return null
    try {
      return safeStorage.decryptString(Buffer.from(entry, 'base64'))
    } catch (error) {
      logger?.warn('密钥解密失败', { message: error?.message })
      return null
    }
  }

  /**
   * 是否可用（本次会话或已持久化）
   * @param {string} ref
   */
  function has(ref) {
    return sessionSecrets.has(ref) || typeof readEntries()[ref] === 'string'
  }

  /**
   * 是否已落盘（用于区分「仅本次会话」）
   * @param {string} ref
   */
  function isPersisted(ref) {
    return typeof readEntries()[ref] === 'string'
  }

  /**
   * @param {string} ref
   */
  function mask(ref) {
    const value = get(ref)
    return value ? maskSecret(value) : ''
  }

  /**
   * @param {string} ref
   */
  function remove(ref) {
    sessionSecrets.delete(ref)
    const entries = readEntries()
    if (entries[ref] !== undefined) {
      delete entries[ref]
      try {
        writeEntries(entries)
      } catch (error) {
        logger?.warn('删除密钥失败', { message: error?.message })
      }
    }
  }

  return { isAvailable, save, get, has, isPersisted, mask, remove }
}
