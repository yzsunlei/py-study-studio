/**
 * 规则练习生成器：从知识页与索引符号生成可确定判分的题目。
 * 不依赖模型；模型生成可作为后续增强，接口保持一致。
 */

function safeAll(db, sql, params) {
  try {
    return db.prepare(sql).all(...params)
  } catch {
    return []
  }
}

/**
 * @param {{ getDatabase: () => any }} options
 */
export function createRulePracticeGenerator({ getDatabase }) {
  return function generate({ count = 5, projectId = null } = {}) {
    const db = getDatabase()
    const items = []
    const warnings = []
    if (!db) return { items, warnings: ['数据库不可用'] }

    const pages = safeAll(
      db,
      'SELECT id, title FROM knowledge_pages ORDER BY updated_at DESC LIMIT 20',
      [],
    )
    const symbols = safeAll(
      db,
      `SELECT s.name AS name, f.path AS path
       FROM index_symbols s JOIN index_files f ON f.id = s.file_id
       WHERE (? IS NULL OR f.project_id = ?)
       ORDER BY s.name ASC LIMIT 30`,
      [projectId, projectId],
    )

    const choiceCount = Math.min(3, pages.length)
    for (let index = 0; index < choiceCount && items.length < count; index += 1) {
      const page = pages[index]
      const others = pages
        .filter((item) => item.id !== page.id)
        .map((item) => item.title)
        .slice(0, 2)
      const options = [page.title, ...others, '以上都不是']
      items.push({
        kind: 'single_choice',
        prompt: `根据知识页内容，以下哪一项是它的主题？`,
        answer: { options, correct: page.title },
        explanation: `本题来自知识页《${page.title}》。`,
        sources: [{ kind: 'knowledge', pageId: page.id, ref: page.id }],
      })
    }

    for (const symbol of symbols) {
      if (items.length >= count) break
      items.push({
        kind: 'fill_blank',
        prompt: `符号 \`${symbol.name}\` 定义在哪个文件？填写相对路径。`,
        answer: { blanks: [symbol.path] },
        explanation: `符号 ${symbol.name} 来自索引记录。`,
        sources: [
          { kind: 'symbol', name: symbol.name },
          { kind: 'file', path: symbol.path },
        ],
      })
    }

    if (items.length === 0) {
      warnings.push('没有可用于生成题目的知识页或索引符号，请先建立索引或创建知识页')
    } else if (items.length < count) {
      warnings.push(`可用来源不足，本次生成 ${items.length} 题`)
    }

    return { items, warnings }
  }
}
