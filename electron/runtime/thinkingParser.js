/**
 * 思考内容解析：部分端点把思考塞进正文标签（如 `<thinking>...</thinking>`），
 * 且流式会把标签切成多块。这里按「正文 / 思考」分流，并对可能的半个标签做缓冲。
 */

export const DEFAULT_THINKING_TAGS = ['thinking', 'reasoning']

function possiblePrefixLength(buffer, tokens) {
  let max = 0
  for (const token of tokens) {
    const limit = Math.min(buffer.length, token.length - 1)
    for (let length = limit; length > 0; length -= 1) {
      if (buffer.endsWith(token.slice(0, length))) {
        if (length > max) max = length
        break
      }
    }
  }
  return max
}

/**
 * @param {{ tags?: string[], maxHold?: number }} [options]
 */
export function createThinkingParser(options = {}) {
  const tags = (options.tags ?? DEFAULT_THINKING_TAGS).filter((tag) => typeof tag === 'string' && tag)
  const openTokens = tags.map((tag) => `<${tag}>`)
  const closeTokens = tags.map((tag) => `</${tag}>`)
  const maxHold = options.maxHold ?? 32

  let mode = 'content'
  let currentClose = null
  let buffer = ''

  function consume(result) {
    for (;;) {
      if (mode === 'content') {
        let hit = null
        for (const token of openTokens) {
          const index = buffer.indexOf(token)
          if (index >= 0 && (!hit || index < hit.index)) hit = { index, token }
        }
        if (hit) {
          if (hit.index > 0) result.content += buffer.slice(0, hit.index)
          buffer = buffer.slice(hit.index + hit.token.length)
          mode = 'thinking'
          const tag = hit.token.slice(1, -1)
          currentClose = `</${tag}>`
          continue
        }

        const hold = possiblePrefixLength(buffer.slice(-maxHold), openTokens)
        if (hold > 0) {
          const cut = buffer.length - hold
          result.content += buffer.slice(0, cut)
          buffer = buffer.slice(cut)
        } else {
          result.content += buffer
          buffer = ''
        }
        return
      }

      const index = buffer.indexOf(currentClose)
      if (index >= 0) {
        if (index > 0) result.thinking += buffer.slice(0, index)
        buffer = buffer.slice(index + currentClose.length)
        mode = 'content'
        currentClose = null
        continue
      }

      const hold = possiblePrefixLength(buffer.slice(-maxHold), closeTokens)
      if (hold > 0) {
        const cut = buffer.length - hold
        result.thinking += buffer.slice(0, cut)
        buffer = buffer.slice(cut)
      } else {
        result.thinking += buffer
        buffer = ''
      }
      return
    }
  }

  /**
   * 输入一段模型正文增量，返回可立即渲染的正文与思考增量
   * @param {string} chunk
   * @returns {{ content: string, thinking: string }}
   */
  function push(chunk) {
    const result = { content: '', thinking: '' }
    if (typeof chunk !== 'string' || chunk === '') return result
    buffer += chunk
    consume(result)
    return result
  }

  /** 流结束时把缓冲内容按当前模式吐出 */
  function flush() {
    const result = { content: '', thinking: '' }
    if (buffer === '') return result
    if (mode === 'thinking') result.thinking = buffer
    else result.content = buffer
    buffer = ''
    return result
  }

  return {
    push,
    flush,
    get mode() {
      return mode
    },
    get pending() {
      return buffer
    },
  }
}
