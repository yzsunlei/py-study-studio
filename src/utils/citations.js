/**
 * 渲染端引用切分：把 `path:startLine-endLine` 从正文里拆出来，便于渲染成可点击片段。
 * 与主进程 citations.js 使用同一条正则，保证校验与展示一致。
 */

const CITATION_PATTERN = /(?:^|[\s(（【`])((?:[\w.@-]+\/)*[\w.@-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?/g

/**
 * @param {string} text
 * @returns {({ type: 'text', text: string }|{ type: 'citation', text: string, path: string, startLine: number, endLine: number|null })[]}
 */
export function splitCitations(text) {
  if (typeof text !== 'string' || text === '') return []
  const segments = []
  let lastIndex = 0
  let match

  CITATION_PATTERN.lastIndex = 0
  while ((match = CITATION_PATTERN.exec(text)) !== null) {
    const leading = match[0].slice(0, match[0].indexOf(match[1]))
    const start = match.index + leading.length
    if (start > lastIndex) segments.push({ type: 'text', text: text.slice(lastIndex, start) })

    segments.push({
      type: 'citation',
      text: `${match[1]}:${match[2]}${match[3] ? `-${match[3]}` : ''}`,
      path: match[1].replace(/\\/g, '/'),
      startLine: Number(match[2]),
      endLine: match[3] ? Number(match[3]) : null,
    })
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < text.length) segments.push({ type: 'text', text: text.slice(lastIndex) })
  return segments
}
