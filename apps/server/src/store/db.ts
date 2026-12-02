import { Kysely, SqliteDialect, sql } from "kysely";
import type { Generated } from "kysely";
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface DbSchema {
  sessions: {
    id: string;
    title: string;
    mode: "interview" | "coach";
    created_at: string;
    status: string;
    duration_min: number;
    plan: string | null;
    /** Candidate-provided brief from setup (p3 scenario cards). */
    prompt: string | null;
    /** JSON Record<toolId, variant> — the session's dock toolset (p3). */
    tools: string;
    /** Persona label for history grouping; null on pre-persona rows. */
    persona: string | null;
    /** warm | direct | adversarial; null on pre-tone rows. */
    tone: string | null;
    /** ISO 8601, set on the transition to `interviewing`. */
    started_at: string | null;
  };
  turns: {
    id: string;
    session_id: string;
    seq: number;
    speaker: "user" | "agent";
    text: string;
    created_at: string;
    source: "voice" | "text";
    /** ms offset from session start when the turn's span began; null = untimed. */
    started_ms: number | null;
    ended_ms: number | null;
  };
  events: {
    id: Generated<number>;
    session_id: string;
    type: string;
    payload: string | null;
    at: string;
  };
  reports: {
    session_id: string;
    overall_score: number;
    coverage_pct: number;
    data: string;
    generated_at: string;
  };
  tool_states: {
    session_id: string;
    tool: string;
    state: string;
    updated_at: string;
  };
  provider_settings: {
    /** singleton row; always 1 */
    id: number;
    /** JSON ServerProviderSettings (internal write-only secrets shape). */
    settings: string;
    created_at: string;
    updated_at: string;
  };
  documents: {
    id: string;
    session_id: string;
    name: string;
    kind: "pdf" | "md" | "txt" | "docx";
    size_bytes: number;
    status: "pending" | "processing" | "ready" | "failed";
    error: string | null;
    chunk_count: number | null;
    created_at: string;
  };
  chunks: {
    id: string;
    document_id: string;
    session_id: string;
    seq: number;
    text: string;
    embedding: Uint8Array;
  };
}

export type Db = Kysely<DbSchema>;

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    mode TEXT NOT NULL,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'created',
    duration_min INTEGER NOT NULL,
    plan TEXT,
    prompt TEXT,
    tools TEXT NOT NULL DEFAULT '{}',
    persona TEXT,
    tone TEXT,
    started_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS turns (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    seq INTEGER NOT NULL,
    speaker TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    source TEXT NOT NULL,
    started_ms INTEGER,
    ended_ms INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    type TEXT NOT NULL,
    payload TEXT,
    at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tool_states (
    session_id TEXT NOT NULL REFERENCES sessions(id),
    tool TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (session_id, tool)
  )`,
  `CREATE TABLE IF NOT EXISTS provider_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    settings TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS reports (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id),
    overall_score INTEGER NOT NULL,
    coverage_pct INTEGER NOT NULL,
    data TEXT NOT NULL,
    generated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    chunk_count INTEGER,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chunks (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id),
    session_id TEXT NOT NULL REFERENCES sessions(id),
    seq INTEGER NOT NULL,
    text TEXT NOT NULL,
    embedding BLOB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chunks_session ON chunks(session_id)`,
];

/**
 * bun:sqlite almost satisfies the better-sqlite3 surface Kysely's
 * SqliteDialect consumes, except its Statement has no `reader` property,
 * so Kysely can't tell selects from writes and drops result rows. Wrap
 * prepare() to add it. No better-sqlite3 native dep.
 */
function bunSqliteForKysely(path: string): Database {
  const sqlite = new Database(path);
  sqlite.exec("pragma journal_mode = WAL;");
  const rawPrepare = sqlite.prepare.bind(sqlite);
  // @ts-expect-error augmenting statements with the `reader` flag kysely needs
  sqlite.prepare = (query: string) => {
    const stmt = rawPrepare(query);
    return Object.defineProperty(stmt, "reader", {
      value: /^\s*(select|with|returning|pragma)/i.test(query),
    });
  };
  return sqlite;
}

export function createDatabase(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  return new Kysely<DbSchema>({
    dialect: new SqliteDialect({ database: bunSqliteForKysely(path) as never }),
  });
}

export async function migrate(db: Db): Promise<void> {
  const tables = await db.introspection.getTables();
  const names = new Set(tables.map((t) => t.name));
  for (const m of MIGRATIONS) {
    if (/^CREATE INDEX/i.test(m)) {
      await sql.raw(m).execute(db);
      continue;
    }
    const table = m.match(/CREATE TABLE IF NOT EXISTS (\w+)/)![1]!;
    if (names.has(table)) continue;
    await sql.raw(m).execute(db);
  }
  // sessions.tools: added with the p3 ToolSpec registry; CREATE TABLE above
  // only covers fresh DBs.
  if (names.has("sessions")) {
    const cols = await sql<{ name: string }>`pragma table_info(sessions)`.execute(db);
    if (!cols.rows.some((c) => c.name === "tools")) {
      await sql.raw(`ALTER TABLE sessions ADD COLUMN tools TEXT NOT NULL DEFAULT '{}'`).execute(db);
    }
    // sessions.prompt: the setup "custom prompt" brief (p3 scenario cards).
    if (!cols.rows.some((c) => c.name === "prompt")) {
      await sql.raw("ALTER TABLE sessions ADD COLUMN prompt TEXT").execute(db);
    }
    // sessions.persona/tone/started_at: history grouping + ongoing-session probe.
    for (const col of ["persona", "tone", "started_at"] as const) {
      if (!cols.rows.some((c) => c.name === col)) {
        await sql.raw(`ALTER TABLE sessions ADD COLUMN ${col} TEXT`).execute(db);
      }
    }
  }
  // turns.started_ms/ended_ms: per-turn pipeline timing for the moments
  // minimap and the debug turn log. CREATE TABLE above covers fresh DBs.
  if (names.has("turns")) {
    const turnCols = await sql<{ name: string }>`pragma table_info(turns)`.execute(db);
    for (const col of ["started_ms", "ended_ms"] as const) {
      if (!turnCols.rows.some((c) => c.name === col)) {
        await sql.raw(`ALTER TABLE turns ADD COLUMN ${col} INTEGER`).execute(db);
      }
    }
  }
  // tool_state -> tool_states: the p3 record-shaped tool store. Copy the
  // legacy editor/whiteboard columns as rows, then drop the old table.
  if (names.has("tool_state")) {
    await sql
      .raw(
        `INSERT OR IGNORE INTO tool_states (session_id, tool, state, updated_at)
         SELECT id, 'editor', editor, updated_at FROM tool_state`,
      )
      .execute(db);
    await sql
      .raw(
        `INSERT OR IGNORE INTO tool_states (session_id, tool, state, updated_at)
         SELECT id, 'whiteboard', whiteboard, updated_at FROM tool_state`,
      )
      .execute(db);
    await sql.raw(`DROP TABLE tool_state`).execute(db);
  }
}

export async function ping(db: Db): Promise<boolean> {
  try {
    await sql`select 1`.execute(db);
    return true;
  } catch {
    return false;
  }
}
