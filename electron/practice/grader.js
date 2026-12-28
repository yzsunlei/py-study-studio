/**
 * 判分：客观题规则判定，代码题以执行结果为准。
 * 模型只负责生成题目与解析，不参与最终判分。
 */

function normalize(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

/**
 * @param {{ kind: string, answer: any }} item
 * @param {any} answer
 * @param {{ runVerification?: ((input: any) => Promise<any>) | null }} [options]
 */
export async function grade(item, answer, options = {}) {
  if (item.kind === 'single_choice') {
    const expected = Array.isArray(item.answer?.correct)
      ? item.answer.correct.map((value) => String(value))
      : [String(item.answer?.correct ?? '')]
    const given = String(answer?.value ?? answer ?? '')
    const correct = expected.includes(given)
    return { correct, score: correct ? 1 : 0, feedback: correct ? '回答正确' : '回答不正确' }
  }

  if (item.kind === 'fill_blank') {
    const blanks = item.answer?.blanks ?? []
    const synonyms = item.answer?.synonyms ?? []
    if (blanks.length === 0) {
      return { correct: false, score: 0, feedback: '题目缺少标准答案，请编辑后重试' }
    }
    const given = Array.isArray(answer?.blanks)
      ? answer.blanks
      : String(answer?.value ?? '').split('|')
    let hits = 0
    blanks.forEach((blank, index) => {
      const accepted = [blank, ...(synonyms[index] ?? [])].map(normalize)
      if (accepted.includes(normalize(given[index]))) hits += 1
    })
    const correct = hits === blanks.length
    return {
      correct,
      score: hits / blanks.length,
      feedback: correct ? '全部填空正确' : `${blanks.length} 个空，答对 ${hits} 个`,
    }
  }

  if (item.kind === 'code_completion' || item.kind === 'lab') {
    if (typeof options.runVerification !== 'function') {
      return {
        unverified: true,
        correct: false,
        score: 0,
        feedback: '当前未配置执行验证，本次作答不计入掌握度',
      }
    }
    const result = await options.runVerification({ item, answer })
    const correct = result?.ok === true
    return {
      correct,
      score: correct ? 1 : 0,
      feedback: String(result?.output ?? (correct ? '验证通过' : '验证失败')),
    }
  }

  return { correct: false, score: 0, feedback: `未知题目类型：${String(item.kind)}` }
}
