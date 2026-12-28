/**
 * 资料解析与切块（纯函数）：
 * Markdown / 网页 / 字幕 / PDF 统一转成 blocks，再按长度切块并保留定位信息。
 */

export const CHUNK_LIMITS = { maxChars: 3200, overlap: 320 }

function decodeEntities(value) {
  return String(value ?? '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

function stripTags(value) {
  return String(value ?? '').replace(/<[^>]+>/g, ' ')
}

/** Markdown：按标题层级切分 block，保留 headingPath */
export function parseMarkdown(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const blocks = []
  let headings = []
  let buffer = []

  const flush = () => {
    const content = buffer.join('\n').trim()
    if (content) blocks.push({ text: content, headingPath: headings.join(' > ') || null })
    buffer = []
  }

  for (const line of lines) {
    const match = /^(#{1,6})\s+(.*)$/.exec(line)
    if (match) {
      flush()
      const level = match[1].length
      headings = headings.slice(0, level - 1)
      headings[level - 1] = match[2].trim()
      continue
    }
    buffer.push(line)
  }
  flush()

  if (blocks.length === 0 && String(text ?? '').trim()) {
    blocks.push({ text: String(text).trim(), headingPath: null })
  }
  return blocks
}

function toMilliseconds(value) {
  const [hours, minutes, seconds] = value.split(':')
  const secondValue = Number(String(seconds).replace(',', '.'))
  return Math.round((Number(hours) * 3600 + Number(minutes) * 60 + secondValue) * 1000)
}

/** 字幕：解析 SRT / VTT 时间轴，相邻短句合并到 1200 字符以内 */
export function parseSubtitle(text) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n')
  const entries = []
  let current = null

  for (const line of lines) {
    const time = /(\d{1,2}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{3})/.exec(line)
    if (time) {
      if (current) entries.push(current)
      current = {
        startMs: toMilliseconds(time[1]),
        endMs: toMilliseconds(time[2]),
        text: '',
      }
      continue
    }
    if (!current) continue
    const trimmed = line.trim()
    if (trimmed === '' || /^\d+$/.test(trimmed) || /^WEBVTT/i.test(trimmed)) continue
    current.text += current.text ? ` ${trimmed}` : trimmed
  }
  if (current) entries.push(current)

  const merged = []
  for (const entry of entries) {
    if (!entry.text) continue
    const last = merged[merged.length - 1]
    const sameSpan = last && last.endMs - last.startMs < 60_000
    if (sameSpan && last.text.length + entry.text.length < 1200) {
      last.text += ` ${entry.text}`
      last.endMs = entry.endMs
    } else {
      merged.push({ ...entry })
    }
  }
  return merged
}

/** 网页：去脚本样式，保留 h1–h3 作为标题层级，复用 Markdown 切分 */
export function parseHtml(html) {
  const source = String(html ?? '')
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(source)
  const title = titleMatch ? decodeEntities(stripTags(titleMatch[1])).trim() : ''

  let body = source
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi, (_all, level, inner) => {
      return `\n${'#'.repeat(Number(level))} ${stripTags(inner).trim()}\n`
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|section|article)>/gi, '\n')

  const text = decodeEntities(stripTags(body)).replace(/\n{3,}/g, '\n\n').trim()
  return { title: title || '网页资料', blocks: parseMarkdown(text) }
}

/** PDF：按页提取文本；整份无文本时判定为扫描件并抛错 */
export async function parsePdf(buffer, options = {}) {
  const loadPdf =
    options.loadPdf ?? (async () => import('pdfjs-dist/legacy/build/pdf.mjs'))
  const pdfjs = await loadPdf()
  const document = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    disableFontFace: true,
    isEvalSupported: false,
  }).promise

  const blocks = []
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber)
    const content = await page.getTextContent()
    const text = content.items
      .map((item) => item.str ?? '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (text) blocks.push({ text, page: pageNumber })
  }
  await document.destroy()

  if (blocks.length === 0) {
    const error = new Error('PDF 未提取到文本，可能是扫描件（暂不支持 OCR）')
    error.code = 'MATERIAL_PARSE_FAILED'
    throw error
  }
  return { title: null, blocks }
}

/** 切块：按长度窗口切分，保留 heading、页码与时间区间 */
export function chunkBlocks(blocks, limits = CHUNK_LIMITS) {
  const maxChars = limits.maxChars ?? CHUNK_LIMITS.maxChars
  const overlap = limits.overlap ?? CHUNK_LIMITS.overlap
  const chunks = []
  let ordinal = 0

  for (const block of blocks ?? []) {
    const text = String(block.text ?? '').trim()
    if (!text) continue
    let start = 0
    while (start < text.length) {
      let end = Math.min(text.length, start + maxChars)
      if (end < text.length) {
        const window = text.slice(start, end)
        const lastBreak = Math.max(
          window.lastIndexOf('\n'),
          window.lastIndexOf('。'),
          window.lastIndexOf('. '),
        )
        if (lastBreak > maxChars * 0.5) end = start + lastBreak + 1
      }
      const content = text.slice(start, end).trim()
      if (content) {
        chunks.push({
          ordinal,
          content,
          headingPath: block.headingPath ?? null,
          page: block.page ?? null,
          startMs: block.startMs ?? null,
          endMs: block.endMs ?? null,
          tokens: Math.ceil(content.length / 2),
        })
        ordinal += 1
      }
      if (end >= text.length) break
      start = Math.max(end - overlap, start + 1)
    }
  }
  return chunks
}
