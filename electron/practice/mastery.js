/**
 * 掌握度：三项加权并给出分解，确保每个分数都能解释到具体记录。
 * mastery = 0.4 * 近期正确率 + 0.3 * 稳定性归一化 + 0.3 * 验证通过率
 */

export function computeMastery({ attempts = [], schedules = [], verifyAttempts = [] }) {
  const recent = attempts.slice(0, 10)
  const accuracy = recent.length
    ? recent.filter((attempt) => attempt.correct).length / recent.length
    : 0

  const stabilityValues = schedules
    .map((schedule) => Number(schedule?.stability ?? 0))
    .filter((value) => Number.isFinite(value) && value > 0)
  const averageStability = stabilityValues.length
    ? stabilityValues.reduce((sum, value) => sum + value, 0) / stabilityValues.length
    : 0
  const stability = Math.min(averageStability / 30, 1)

  const recentVerify = verifyAttempts.slice(0, 5)
  const verifyRate = recentVerify.length
    ? recentVerify.filter((attempt) => attempt.correct).length / recentVerify.length
    : 0

  const mastery = 0.4 * accuracy + 0.3 * stability + 0.3 * verifyRate

  return {
    mastery: Number(mastery.toFixed(3)),
    accuracy: Number(accuracy.toFixed(3)),
    stability: Number(stability.toFixed(3)),
    verifyRate: Number(verifyRate.toFixed(3)),
    attempts: attempts.length,
  }
}
