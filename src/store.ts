import { DatabaseSync, type StatementSync, type SQLInputValue } from "node:sqlite";
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import type { Tables } from "./shared/records.ts";
import type { Settings, WorkerRecord } from "./shared/settings.ts";
import { mergeRetained, supersededRuns } from "./accepted-runs.ts";
import type { JsonValue } from "./shared/json.ts";
import { migratePersonalMemory } from "./personal-memory.ts";

type Change = [table: string, key: string | undefined];
type ChangeListener = (...change: Change) => void;
type WritableRows = {
  [K in keyof Tables]: Partial<Tables[K]> &
    (K extends "knowledge" ? { project_id: string } : { id: string });
};
export type ReadStore = Pick<Store, "db" | "get" | "all">;

/** Worker wakes live in their own indexed table, like T3's effect outbox; all other keys in settings. */
const tableFor = (key: string) => (key.startsWith("worker-wake:") ? "worker_wakes" : "settings");
/**
 * Creates the worker wake table and moves existing wake records out of settings, once. Columns the
 * scheduler filters on are derived from the stored JSON and indexed, so finding due work is a lookup
 * rather than a JSON scan of every setting.
 */
export function migrateWorkerWakes(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS worker_wakes (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      phase TEXT GENERATED ALWAYS AS (json_extract(value,'$.phase')) STORED,
      work_id TEXT GENERATED ALWAYS AS (json_extract(value,'$.workId')) STORED,
      run_id TEXT GENERATED ALWAYS AS (json_extract(value,'$.runId')) STORED,
      environment_id TEXT GENERATED ALWAYS AS (json_extract(value,'$.environmentId')) STORED,
      next_attempt_at TEXT GENERATED ALWAYS AS (json_extract(value,'$.nextAttemptAt')) STORED,
      observed_at TEXT GENERATED ALWAYS AS (json_extract(value,'$.observedAt')) STORED);
    CREATE INDEX IF NOT EXISTS worker_wakes_phase ON worker_wakes(phase, next_attempt_at);
    CREATE INDEX IF NOT EXISTS worker_wakes_work ON worker_wakes(work_id);
    CREATE INDEX IF NOT EXISTS worker_wakes_run ON worker_wakes(run_id);`);
  const legacy = db.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'worker-wake:*'").get() as { n: number };
  if (!legacy.n) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`INSERT OR IGNORE INTO worker_wakes (key,value) SELECT key,value FROM settings WHERE key GLOB 'worker-wake:*';
      DELETE FROM settings WHERE key GLOB 'worker-wake:*';`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
/** WAL sidecars are created with the process umask. Keep the database and both sidecars owner-only. */
function restrictSqlite(databasePath: string) {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      chmodSync(databasePath + suffix, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export class Store {
  readRevision = 0;
  taskReadRevision = 0;
  readonly db: DatabaseSync;
  private statements: Map<string, StatementSync>;
  private listeners: Set<ChangeListener>;
  private pendingChanges: Change[] | null;
  private savepointCounter = 0;
  constructor(directory: string) {
    this.statements = new Map();
    this.listeners = new Set();
    this.pendingChanges = null;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const databasePath = join(directory, "tot.sqlite");
    try {
      closeSync(openSync(databasePath, "wx", 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    chmodSync(databasePath, 0o600);
    this.db = new DatabaseSync(databasePath);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, role TEXT NOT NULL,
        text TEXT NOT NULL, work_id TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS coordinators (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, selection TEXT NOT NULL,
        title TEXT NOT NULL, thread_id TEXT, launch_state TEXT NOT NULL DEFAULT 'new');
      CREATE TABLE IF NOT EXISTS work (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, coordinator_id TEXT NOT NULL,
        request TEXT NOT NULL, prompt TEXT NOT NULL, status TEXT NOT NULL,
        thread_id TEXT, run_id TEXT, message_id TEXT, credential_id TEXT,
        result TEXT, error TEXT, activity TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS knowledge (
        project_id TEXT PRIMARY KEY, text TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS messages_project ON messages(project_id, created_at);`);
    this.db.exec("CREATE INDEX IF NOT EXISTS messages_timeline ON messages(created_at)");
    if (
      !this.db
        .prepare("PRAGMA table_info(knowledge)")
        .all()
        .some((column) => column.name === "details")
    )
      this.db.exec("ALTER TABLE knowledge ADD COLUMN details TEXT NOT NULL DEFAULT '{}'");
    migratePersonalMemory(this.db);
    migrateWorkerWakes(this.db);
    restrictSqlite(databasePath);
  }
  statement(sql: string) {
    if (!this.statements.has(sql)) {
      if (this.statements.size >= 128) this.statements.delete(this.statements.keys().next().value!);
      this.statements.set(sql, this.db.prepare(sql));
    }
    return this.statements.get(sql)!;
  }
  subscribe(listener: ChangeListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  changed(table: string, key?: string) {
    // Advance before deferred transaction notifications so reads within a transaction
    // cannot reuse state from before its writes. Rollbacks safely invalidate it too.
    this.readRevision++;
    // Transport cursors do not change task membership, decisions, or report evidence.
    if (table !== "settings" || !/^(chat-cursor:|worker-stream-cursor:)/.test(key ?? ""))
      this.taskReadRevision++;
    if (this.pendingChanges) {
      this.pendingChanges.push([table, key]);
      return;
    }
    for (const listener of this.listeners) listener(table, key);
  }
  get<K extends keyof Settings>(key: K, fallback: Settings[K]): Settings[K];
  get<K extends keyof Settings>(key: K): Settings[K] | null;
  get<T>(key: string, fallback: T): T;
  get<T = JsonValue>(key: string): T | null;
  get<T = JsonValue>(key: string, fallback: T | null = null): T | null {
    const row = this.statement(`SELECT value FROM ${tableFor(key)} WHERE key=?`).get(key);
    return row ? (JSON.parse(String(row.value)) as T) : fallback;
  }
  set(key: string, value: unknown) {
    if (key.startsWith("workers:") && Array.isArray(value)) this.retainSuperseded(key, value);
    const table = tableFor(key);
    const result = this.statement(
      `INSERT INTO ${table} (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value IS NOT excluded.value`,
    ).run(key, JSON.stringify(value));
    // Listeners keep seeing one settings namespace; the wake table is a storage detail.
    if (result.changes) this.changed("settings", key);
  }
  private retainSuperseded(key: string, next: WorkerRecord[]) {
    const previous = this.get<WorkerRecord[]>(key, []) ?? [];
    const added = supersededRuns(previous, next);
    if (!added.length) return;
    const retainedKey = `accepted-runs:${key.slice("workers:".length)}`;
    this.set(retainedKey, mergeRetained(this.get<WorkerRecord[]>(retainedKey, []) ?? [], added));
  }
  all<K extends keyof Tables>(table: K, where = "1", ...values: SQLInputValue[]): Tables[K][] {
    if (!["messages", "coordinators", "work", "knowledge"].includes(table))
      throw new Error("Unknown table");
    return this.statement(`SELECT * FROM ${table} WHERE ${where}`).all(
      ...values,
    ) as unknown as Tables[K][];
  }
  put<K extends keyof Tables>(table: K, row: WritableRows[K]) {
    if (!["messages", "coordinators", "work", "knowledge"].includes(table))
      throw new Error("Unknown table");
    const keys = Object.keys(row) as (keyof Tables[K] & string)[];
    const primary = table === "knowledge" ? "project_id" : "id";
    const updated = keys.filter((key) => key !== primary);
    const result =
      this.statement(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})
      ON CONFLICT(${primary}) ${
        updated.length
          ? `DO UPDATE SET ${updated.map((k) => `${k}=excluded.${k}`).join(",")} WHERE ${updated
              .map((k) => `${k} IS NOT excluded.${k}`)
              .join(" OR ")}`
          : "DO NOTHING"
      }`).run(...keys.map((k) => (row[k] as SQLInputValue) ?? null));
    if (result.changes) this.changed(table, String(row[primary as keyof typeof row]));
  }
  transaction<T>(fn: () => T): T {
    if (this.pendingChanges !== null) {
      const name = `tot_nested_${++this.savepointCounter}`;
      const offset = this.pendingChanges.length;
      this.db.exec(`SAVEPOINT ${name}`);
      try {
        const value = fn();
        this.db.exec(`RELEASE SAVEPOINT ${name}`);
        return value;
      } catch (error) {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${name}`);
        this.db.exec(`RELEASE SAVEPOINT ${name}`);
        this.pendingChanges.length = offset;
        this.readRevision++;
        this.taskReadRevision++;
        throw error;
      }
    }
    this.db.exec("BEGIN IMMEDIATE");
    this.pendingChanges = [];
    try {
      const value = fn();
      this.db.exec("COMMIT");
      const changes = this.pendingChanges;
      this.pendingChanges = null;
      for (const [table, key] of changes) this.changed(table, key);
      return value;
    } catch (error) {
      this.pendingChanges = null;
      this.db.exec("ROLLBACK");
      this.readRevision++;
      this.taskReadRevision++;
      throw error;
    }
  }
  close() {
    this.db.close();
  }
}
