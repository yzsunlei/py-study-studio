import { normalizeApiFormat, normalizeThinkingLevel } from '../runtime/modelFormats.js'

/**
 * 模型配置与用量的数据访问层。仅做 SQL 与字段映射，不含业务判断。
 * db 为 better-sqlite3 实例。
 */

function toProvider(row) {
  if (!row) return null
  return {
    id: row.id,
    name: row.name ?? '',
    apiFormat: normalizeApiFormat(row.api_format),
    baseUrl: row.base_url ?? '',
    model: row.model ?? '',
    maxTokens: row.max_tokens ?? null,
    thinking: normalizeThinkingLevel(row.thinking),
    secretRef: row.secret_ref ?? null,
    isDefault: Boolean(row.is_default),
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  }
}

/**
 * @param {any} db
 */
export function createProviderRepository(db) {
  const listStmt = db.prepare(
    'SELECT * FROM model_providers ORDER BY is_default DESC, updated_at DESC',
  )
  const getStmt = db.prepare('SELECT * FROM model_providers WHERE id = ?')
  const upsertStmt = db.prepare(`
    INSERT INTO model_providers (
      id, name, api_format, base_url, model, max_tokens, thinking, secret_ref,
      is_default, created_at, updated_at
    ) VALUES (
      @id, @name, @apiFormat, @baseUrl, @model, @maxTokens, @thinking, @secretRef,
      @isDefault, @createdAt, @updatedAt
    )
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      api_format = excluded.api_format,
      base_url = excluded.base_url,
      model = excluded.model,
      max_tokens = excluded.max_tokens,
      thinking = excluded.thinking,
      secret_ref = excluded.secret_ref,
      is_default = excluded.is_default,
      updated_at = excluded.updated_at
  `)
  const deleteStmt = db.prepare('DELETE FROM model_providers WHERE id = ?')
  const clearDefaultStmt = db.prepare('UPDATE model_providers SET is_default = 0')

  const settingsGetStmt = db.prepare('SELECT value FROM settings WHERE key = ?')
  const settingsUpsertStmt = db.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `)
  const settingsDeleteStmt = db.prepare('DELETE FROM settings WHERE key = ?')
  const settingsByPrefixStmt = db.prepare('SELECT key, value FROM settings WHERE key LIKE ?')
  const settingsDeleteByValueStmt = db.prepare(
    "DELETE FROM settings WHERE key LIKE 'model.default.%' AND value = ?",
  )

  const setDefaultTx = db.transaction((id) => {
    clearDefaultStmt.run()
    db.prepare('UPDATE model_providers SET is_default = 1 WHERE id = ?').run(id)
  })

  return {
    list() {
      return listStmt.all().map(toProvider)
    },
    get(id) {
      return toProvider(getStmt.get(id))
    },
    upsert(provider) {
      const now = provider.updatedAt ?? Date.now()
      const existing = getStmt.get(provider.id)
      upsertStmt.run({
        id: provider.id,
        name: provider.name,
        apiFormat: provider.apiFormat,
        baseUrl: provider.baseUrl ?? '',
        model: provider.model,
        maxTokens: provider.maxTokens ?? null,
        thinking: provider.thinking ?? 'off',
        secretRef: provider.secretRef ?? null,
        isDefault: provider.isDefault ? 1 : 0,
        createdAt: existing?.created_at ?? provider.createdAt ?? now,
        updatedAt: now,
      })
      return this.get(provider.id)
    },
    remove(id) {
      deleteStmt.run(id)
      settingsDeleteByValueStmt.run(id)
    },
    setDefault(id) {
      setDefaultTx(id)
    },
    getSceneDefault(scenario) {
      const row = settingsGetStmt.get(`model.default.${scenario}`)
      return row?.value ?? null
    },
    setSceneDefault(scenario, id) {
      if (!id) {
        settingsDeleteStmt.run(`model.default.${scenario}`)
        return
      }
      settingsUpsertStmt.run(`model.default.${scenario}`, id, Date.now())
    },
    getSceneDefaults() {
      const rows = settingsByPrefixStmt.all('model.default.%')
      const defaults = {}
      for (const row of rows) {
        const scenario = row.key.slice('model.default.'.length)
        if (scenario) defaults[scenario] = row.value
      }
      return defaults
    },
  }
}

/**
 * 用量记录：端点不返回用量时记为 missing，不做估算。
 * @param {any} db
 */
export function createUsageRepository(db) {
  const insertStmt = db.prepare(`
    INSERT INTO token_usage (run_id, provider_id, model, tokens_in, tokens_out, missing, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)

  return {
    record(entry = {}) {
      const input = Number.isFinite(entry.inputTokens) ? entry.inputTokens : null
      const output = Number.isFinite(entry.outputTokens) ? entry.outputTokens : null
      const missing = input === null && output === null ? 1 : 0
      insertStmt.run(
        entry.runId ?? null,
        entry.providerId ?? null,
        entry.model ?? null,
        input,
        output,
        missing,
        entry.createdAt ?? Date.now(),
      )
      return { missing: Boolean(missing) }
    },
  }
}
