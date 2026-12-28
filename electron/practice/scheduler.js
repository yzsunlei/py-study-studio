/**
 * 简化 FSRS 调度：参数少、可解释，后续可整体替换为完整 FSRS。
 * 答对间隔单调不减并封顶 180 天；答错在 24 小时内重排。
 */

export const DAY = 86_400_000

export const INITIAL_SCHEDULE = { stability: 2.5, difficulty: 5, reps: 0, lapses: 0 }

/**
 * @param {{ stability?: number, difficulty?: number, reps?: number, lapses?: number }|null} schedule
 * @param {boolean} correct
 * @param {number} [at]
 */
export function nextSchedule(schedule, correct, at = Date.now()) {
  const current = { ...INITIAL_SCHEDULE, ...(schedule ?? {}) }
  let { stability, difficulty, reps, lapses } = current
  let intervalDays

  if (correct) {
    stability = stability * (1 + 0.9 * (1 - difficulty / 10))
    difficulty = Math.max(1, difficulty - 0.3)
    reps += 1
    intervalDays = Math.min(180, Math.max(1, stability * 0.9))
  } else {
    lapses += 1
    stability = Math.max(1, stability * 0.5)
    difficulty = Math.min(10, difficulty + 0.5)
    intervalDays = 1
  }

  return {
    stability,
    difficulty,
    reps,
    lapses,
    intervalDays,
    dueAt: at + intervalDays * DAY,
    lastReviewedAt: at,
  }
}
