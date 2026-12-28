import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { AppError, ErrorCodes } from '../errors.js'

const require = createRequire(import.meta.url)

/**
 * 迁移按版本递增登记；新模块只追加，不修改已发布版本。
 */
export const MIGRATIONS = [
  {
    version: 1,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `)
    },
  },
  {
    version: 2,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS model_providers (
          id TEXT PRIMARY KEY,
          name TEXT,
          api_format TEXT,
          base_url TEXT,
          model TEXT,
          max_tokens INTEGER,
          thinking TEXT,
          secret_ref TEXT,
          is_default INTEGER DEFAULT 0,
          created_at INTEGER,
          updated_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_model_providers_default ON model_providers(is_default);

        CREATE TABLE IF NOT EXISTS token_usage (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT,
          provider_id TEXT,
          model TEXT,
          tokens_in INTEGER,
          tokens_out INTEGER,
          missing INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_token_usage_created ON token_usage(created_at);
      `)
    },
  },
  {
    version: 3,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS processes (
          id TEXT PRIMARY KEY,
          run_id TEXT,
          project_id TEXT,
          cmd TEXT,
          args_json TEXT,
          cwd TEXT,
          kind TEXT,
          pid INTEGER,
          status TEXT NOT NULL,
          exit_code INTEGER,
          port INTEGER,
          started_at INTEGER,
          ended_at INTEGER,
          log_path TEXT,
          error_code TEXT,
          error_message TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_processes_project ON processes(project_id, started_at);
        CREATE INDEX IF NOT EXISTS idx_processes_status ON processes(status);

        CREATE TABLE IF NOT EXISTS approvals (
          id TEXT PRIMARY KEY,
          run_id TEXT,
          process_id TEXT,
          kind TEXT,
          payload_json TEXT,
          risks_json TEXT,
          decision TEXT,
          reason TEXT,
          decided_at INTEGER,
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_approvals_process ON approvals(process_id);
      `)
    },
  },
  {
    version: 4,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          root_path TEXT NOT NULL UNIQUE,
          stack_json TEXT,
          index_status TEXT DEFAULT 'idle',
          created_at INTEGER,
          last_opened_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_projects_opened ON projects(last_opened_at);
      `)
    },
  },
  {
    version: 5,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
          title TEXT,
          scenario TEXT DEFAULT 'chat',
          created_at INTEGER,
          updated_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, updated_at);

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          content TEXT,
          thinking TEXT,
          status TEXT,
          meta_json TEXT,
          tokens_in INTEGER,
          tokens_out INTEGER,
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at);

        CREATE TABLE IF NOT EXISTS runs (
          id TEXT PRIMARY KEY,
          session_id TEXT,
          project_id TEXT,
          scenario TEXT,
          status TEXT,
          steps INTEGER,
          truncated INTEGER DEFAULT 0,
          tokens_in INTEGER,
          tokens_out INTEGER,
          error_code TEXT,
          started_at INTEGER,
          ended_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_runs_session ON runs(session_id, started_at);
      `)
    },
  },
  {
    version: 6,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS index_files (
          id INTEGER PRIMARY KEY,
          project_id TEXT NOT NULL,
          path TEXT NOT NULL,
          lang TEXT,
          size INTEGER,
          mtime INTEGER,
          sha1 TEXT,
          indexed_at INTEGER,
          UNIQUE(project_id, path)
        );
        CREATE INDEX IF NOT EXISTS idx_index_files_project ON index_files(project_id);

        CREATE TABLE IF NOT EXISTS index_symbols (
          id INTEGER PRIMARY KEY,
          file_id INTEGER NOT NULL REFERENCES index_files(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          kind TEXT,
          start_line INTEGER,
          end_line INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_symbols_name ON index_symbols(name);
        CREATE INDEX IF NOT EXISTS idx_symbols_file ON index_symbols(file_id);

        CREATE TABLE IF NOT EXISTS index_edges (
          id INTEGER PRIMARY KEY,
          project_id TEXT NOT NULL,
          from_path TEXT NOT NULL,
          to_path TEXT,
          spec TEXT,
          kind TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_edges_from ON index_edges(project_id, from_path);
        CREATE INDEX IF NOT EXISTS idx_edges_to ON index_edges(project_id, to_path);

        -- FTS5 不可用时的降级存储：tokens 以空格包裹，便于 LIKE '% token %' 匹配
        CREATE TABLE IF NOT EXISTS code_docs (
          file_id INTEGER PRIMARY KEY,
          project_id TEXT NOT NULL,
          path TEXT NOT NULL,
          lang TEXT,
          symbol TEXT,
          tokens TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_code_docs_project ON code_docs(project_id);
      `)

      // FTS5 是可选能力：建表失败不影响其余索引表，检索自动降级为 LIKE
      try {
        db.exec(`
          CREATE VIRTUAL TABLE IF NOT EXISTS code_fts USING fts5(
            path, lang, symbol, tokens,
            project_id UNINDEXED,
            file_id UNINDEXED,
            tokenize = 'unicode61 remove_diacritics 2'
          );
        `)
      } catch {
        // 忽略：由仓储层检测 code_fts 是否存在并选择降级实现
      }
    },
  },
  {
    version: 7,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS artifacts (
          id TEXT PRIMARY KEY,
          run_id TEXT,
          session_id TEXT,
          project_id TEXT,
          type TEXT NOT NULL,
          title TEXT,
          summary TEXT,
          body_json TEXT,
          verify_json TEXT,
          sources_json TEXT,
          status TEXT DEFAULT 'unverified',
          verify_count INTEGER NOT NULL DEFAULT 0,
          last_process_id TEXT,
          last_exit_code INTEGER,
          last_output TEXT,
          last_error TEXT,
          verified_at INTEGER,
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_artifacts_project ON artifacts(project_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_artifacts_status ON artifacts(status);
      `)
    },
  },
  {
    version: 8,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS notes (
          id TEXT PRIMARY KEY,
          folder TEXT,
          title TEXT NOT NULL,
          content TEXT,
          source_kind TEXT,
          source_ref TEXT,
          created_at INTEGER,
          updated_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_notes_folder ON notes(folder, updated_at);
        CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at);

        CREATE TABLE IF NOT EXISTS note_folders (
          id TEXT PRIMARY KEY,
          path TEXT NOT NULL UNIQUE,
          created_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS knowledge_pages (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          content TEXT,
          hash TEXT,
          created_at INTEGER,
          updated_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_knowledge_updated ON knowledge_pages(updated_at);

        CREATE TABLE IF NOT EXISTS knowledge_sources (
          id INTEGER PRIMARY KEY,
          page_id TEXT NOT NULL REFERENCES knowledge_pages(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          ref TEXT,
          path TEXT,
          start_line INTEGER,
          end_line INTEGER,
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_knowledge_sources_page ON knowledge_sources(page_id);

        CREATE TABLE IF NOT EXISTS knowledge_proposals (
          id TEXT PRIMARY KEY,
          page_id TEXT NOT NULL,
          title TEXT,
          content TEXT,
          base_hash TEXT,
          sources_json TEXT,
          diff TEXT,
          status TEXT DEFAULT 'pending',
          reason TEXT,
          decided_at INTEGER,
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_proposals_page ON knowledge_proposals(page_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_proposals_status ON knowledge_proposals(status);
      `)
    },
  },
  {
    version: 9,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS learning_goals (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT,
          project_id TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          target_date INTEGER,
          created_at INTEGER,
          updated_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_goals_status ON learning_goals(status, updated_at);

        CREATE TABLE IF NOT EXISTS learning_tasks (
          id TEXT PRIMARY KEY,
          goal_id TEXT REFERENCES learning_goals(id) ON DELETE SET NULL,
          title TEXT NOT NULL,
          kind TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'todo',
          due_at INTEGER,
          source_json TEXT,
          artifact_id TEXT,
          practice_item_id TEXT,
          completed_by TEXT,
          completed_at INTEGER,
          fail_count INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_tasks_goal ON learning_tasks(goal_id, due_at);
        CREATE INDEX IF NOT EXISTS idx_tasks_status ON learning_tasks(status, due_at);

        CREATE TABLE IF NOT EXISTS review_reports (
          id TEXT PRIMARY KEY,
          period TEXT NOT NULL,
          start_at INTEGER NOT NULL,
          end_at INTEGER NOT NULL,
          content TEXT,
          stats_json TEXT,
          created_at INTEGER
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_period ON review_reports(period, start_at);
      `)
    },
  },
  {
    version: 10,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS practice_items (
          id TEXT PRIMARY KEY,
          goal_id TEXT,
          project_id TEXT,
          task_id TEXT,
          kind TEXT NOT NULL,
          prompt TEXT NOT NULL,
          answer_json TEXT,
          explanation TEXT,
          sources_json TEXT,
          difficulty INTEGER DEFAULT 1,
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_practice_goal ON practice_items(goal_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_practice_task ON practice_items(task_id);

        CREATE TABLE IF NOT EXISTS practice_attempts (
          id TEXT PRIMARY KEY,
          item_id TEXT NOT NULL REFERENCES practice_items(id) ON DELETE CASCADE,
          answer_json TEXT,
          correct INTEGER NOT NULL,
          score REAL,
          feedback TEXT,
          duration_ms INTEGER,
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_attempts_item ON practice_attempts(item_id, created_at);

        CREATE TABLE IF NOT EXISTS review_schedules (
          item_id TEXT PRIMARY KEY REFERENCES practice_items(id) ON DELETE CASCADE,
          stability REAL,
          difficulty REAL,
          reps INTEGER DEFAULT 0,
          lapses INTEGER DEFAULT 0,
          due_at INTEGER,
          last_reviewed_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_schedules_due ON review_schedules(due_at);
      `)
    },
  },
  {
    version: 11,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS materials (
          id TEXT PRIMARY KEY,
          project_id TEXT,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          source_path TEXT,
          source_url TEXT,
          content_hash TEXT,
          status TEXT DEFAULT 'ready',
          meta_json TEXT,
          created_at INTEGER
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_materials_hash ON materials(content_hash);
        CREATE INDEX IF NOT EXISTS idx_materials_project ON materials(project_id, created_at);

        CREATE TABLE IF NOT EXISTS material_chunks (
          id INTEGER PRIMARY KEY,
          material_id TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
          ordinal INTEGER NOT NULL,
          content TEXT NOT NULL,
          tokens INTEGER,
          heading_path TEXT,
          page INTEGER,
          start_ms INTEGER,
          end_ms INTEGER,
          content_hash TEXT,
          embedding BLOB,
          dim INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_chunks_material ON material_chunks(material_id, ordinal);
        CREATE INDEX IF NOT EXISTS idx_chunks_hash ON material_chunks(content_hash);
      `)
    },
  },
  {
    version: 12,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS memory_entries (
          id TEXT PRIMARY KEY,
          scope TEXT,
          kind TEXT NOT NULL,
          content TEXT NOT NULL,
          source_json TEXT,
          confidence REAL DEFAULT 0.5,
          status TEXT DEFAULT 'active',
          created_at INTEGER,
          updated_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_memory_status ON memory_entries(status, kind);

        CREATE TABLE IF NOT EXISTS learner_profile (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS usage_daily (
          day TEXT NOT NULL,
          model TEXT NOT NULL,
          purpose TEXT NOT NULL,
          tokens_in INTEGER DEFAULT 0,
          tokens_out INTEGER DEFAULT 0,
          cost_micro INTEGER DEFAULT 0,
          PRIMARY KEY (day, model, purpose)
        );
      `)
    },
  },
]

/**
 * 迁移前备份：已有数据库且存在待执行迁移时，用 VACUUM INTO 生成一致性副本。
 * WAL 模式下比直接复制文件安全，失败则中止迁移以保护数据。
 */
function backupBeforeMigrate(db, file, pending, appliedMax) {
  if (!file || file === ':memory:' || pending.length === 0 || appliedMax === 0) return null
  const dir = path.join(path.dirname(file), 'backup')
  fs.mkdirSync(dir, { recursive: true })
  const target = path.join(dir, `pystudy-v${appliedMax}-${Date.now()}.db`)
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`)
  return target
}

/**
 * 初始化数据库结构（按 schema_migrations 逐版本执行）
 * @param {any} db
 * @param {string|null} file
 */
function migrate(db, file = null) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `)

  const applied = new Set(
    db
      .prepare('SELECT version FROM schema_migrations')
      .all()
      .map((row) => row.version),
  )

  const pending = MIGRATIONS.filter((migration) => !applied.has(migration.version))
  const appliedMax = applied.size > 0 ? Math.max(...applied) : 0
  backupBeforeMigrate(db, file, pending, appliedMax)

  for (const migration of pending) {
    const tx = db.transaction(() => {
      migration.up(db)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        migration.version,
        Date.now(),
      )
    })
    tx()
  }
}

let cachedCtor = null

/**
 * 原生模块按需加载：未构建（缺少 Python / 编译工具）时给出可操作的错误，
 * 而不是让整个应用启动失败。
 */
function loadDatabaseCtor() {
  if (cachedCtor) return cachedCtor
  try {
    cachedCtor = require('better-sqlite3')
  } catch (error) {
    throw new AppError(
      ErrorCodes.DB_UNAVAILABLE,
      '本地数据库模块不可用：better-sqlite3 未构建。请安装 Python 与 C++ 构建工具后重新安装依赖，或使用 CI 产出的预编译版本。',
      { cause: error?.message },
    )
  }
  return cachedCtor
}

/**
 * 打开数据库并完成基础迁移
 * @param {string} file
 */
export function openDatabase(file) {
  const Database = loadDatabaseCtor()
  let db
  try {
    db = new Database(file)
  } catch (error) {
    const message = String(error?.message ?? '')
    if (/bindings file|\.node/i.test(message)) {
      throw new AppError(
        ErrorCodes.DB_UNAVAILABLE,
        '本地数据库模块不可用：better-sqlite3 原生绑定未构建。请安装 Python 与 C++ 构建工具后重新安装依赖，或使用 CI 产出的预编译版本。',
      )
    }
    throw new AppError(ErrorCodes.DB_OPEN_FAILED, `数据库打开失败：${message}`)
  }

  try {
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    migrate(db, file)
  } catch (error) {
    db.close()
    throw new AppError(ErrorCodes.DB_OPEN_FAILED, `数据库初始化失败：${error.message}`)
  }

  return db
}
