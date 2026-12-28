/**
 * 用量服务（14）：按日 / 模型 / 用途聚合 token 与费用，支持预算提醒。
 * 未知价格只统计 token，不虚报费用。
 */

import { AppError, ErrorCodes } from '../errors.js'

function localDay(timestamp) {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`
}

function monthStart(timestamp) {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`
}

/**
 * @param {{ getDatabase: () => any, now?: () => number }} options
 */
export function createUsageService(options) {
  const { getDatabase, now = () => Date.now() } = options
  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '用量服务缺少数据库入口')

  let statements = null
  let statementsDb = null

  function stmt() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法读写用量')
    if (!statements || statementsDb !== db) {
      statements = {
        upsert: db.prepare(`
          INSERT INTO usage_daily (day, model, purpose, tokens_in, tokens_out, cost_micro)
          VALUES (@day, @model, @purpose, @tokens_in, @tokens_out, @cost_micro)
          ON CONFLICT(day, model, purpose) DO UPDATE SET
            tokens_in = usage_daily.tokens_in + excluded.tokens_in,
            tokens_out = usage_daily.tokens_out + excluded.tokens_out,
            cost_micro = usage_daily.cost_micro + excluded.cost_micro
        `),
        list: db.prepare(`
          SELECT day, model, purpose, tokens_in, tokens_out, cost_micro
          FROM usage_daily WHERE day >= @from AND day <= @to
          ORDER BY day DESC, model ASC
        `),
        getProfile: db.prepare('SELECT value_json FROM learner_profile WHERE key = @key'),
        setProfile: db.prepare(`
          INSERT INTO learner_profile (key, value_json, updated_at)
          VALUES (@key, @value_json, @updated_at)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
        `),
      }
      statementsDb = db
    }
    return statements
  }

  function record(input = {}) {
    const model = String(input.model ?? '').trim()
    const purpose = String(input.purpose ?? '').trim()
    if (!model || !purpose) {
      throw new AppError(ErrorCodes.USAGE_INVALID, '用量记录缺少模型或用途')
    }
    const tokensIn = Number.isFinite(input.tokensIn) ? Math.max(0, input.tokensIn) : 0
    const tokensOut = Number.isFinite(input.tokensOut) ? Math.max(0, input.tokensOut) : 0
    const costMicro = Number.isFinite(input.costMicro) ? Math.max(0, input.costMicro) : 0
    const day = localDay(input.at ?? now())
    stmt().upsert.run({
      day,
      model,
      purpose,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
      cost_micro: costMicro,
    })
    return { day, model, purpose, tokensIn, tokensOut, costMicro }
  }

  function summary(input = {}) {
    const to = input.to ? localDay(input.to) : localDay(now())
    const from = input.from ? localDay(input.from) : monthStart(now())
    const rows = stmt().list.all({ from, to })
    const totals = rows.reduce(
      (accumulator, row) => ({
        tokensIn: accumulator.tokensIn + (row.tokens_in ?? 0),
        tokensOut: accumulator.tokensOut + (row.tokens_out ?? 0),
        costMicro: accumulator.costMicro + (row.cost_micro ?? 0),
      }),
      { tokensIn: 0, tokensOut: 0, costMicro: 0 },
    )
    return {
      from,
      to,
      rows: rows.map((row) => ({
        day: row.day,
        model: row.model,
        purpose: row.purpose,
        tokensIn: row.tokens_in ?? 0,
        tokensOut: row.tokens_out ?? 0,
        costMicro: row.cost_micro ?? 0,
      })),
      totals,
    }
  }

  function setBudget(input = {}) {
    const limit = Number.isFinite(input.limitMicro) ? Math.max(0, input.limitMicro) : 0
    stmt().setProfile.run({
      key: 'usage.budget',
      value_json: JSON.stringify({ limitMicro: limit }),
      updated_at: now(),
    })
    return { limitMicro: limit }
  }

  function budget() {
    const row = stmt().getProfile.get({ key: 'usage.budget' })
    try {
      return JSON.parse(row?.value_json ?? '{}').limitMicro ?? 0
    } catch {
      return 0
    }
  }

  function check() {
    const limit = budget()
    const current = summary({})
    const used = current.totals.costMicro
    return {
      limitMicro: limit,
      usedMicro: used,
      exceeded: limit > 0 && used > limit,
    }
  }

  return { record, summary, setBudget, budget, check }
}
