import { DatabaseSync, type StatementSync, type SQLInputValue } from "node:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import type { Tables } from "./shared/records.ts";
import type { Settings, WorkerRecord } from "./shared/settings.ts";
import { mergeRetained, supersededRuns } from "./accepted-runs.ts";
import type { JsonValue } from "./shared/json.ts";
import { projectHandoffNarration } from "./chat/project-handoff-narration.ts";
import { migratePersonalMemory, safeMemoryText } from "./personal-memory.ts";

type Change = [table: string, key: string | undefined];
type ChangeListener = (...change: Change) => void;
type WritableRows = {
  [K in keyof Tables]: Partial<Tables[K]> &
    (K extends "knowledge" ? { project_id: string } : { id: string });
};
export type ReadStore = Pick<Store, "db" | "get" | "all">;

const tableFor = (key: string) => {
  if (key.startsWith("worker-wake:")) return "worker_wakes";
  return "settings";
};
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
  const legacy = db
    .prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'worker-wake:*'")
    .get() as { n: number };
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
/** Keys no current code reads: the private background thread (removed in #540) and retired flags. */
const RETIRED_KEYS = [
  "chat-background-control:*",
  "chat-background-visible:*",
  "chat-background-parent",
  "chat-background-error",
  "chat-background-create:*",
  "chat-native-client-ready",
  "hapstack-pin",
];
/** Deletes retired records. It finds nothing after the first run, so it is cheap at every start. */
export function removeRetiredKeys(db: DatabaseSync) {
  const remove = db.prepare("DELETE FROM settings WHERE key GLOB ?");
  let removed = 0;
  for (const pattern of RETIRED_KEYS) removed += Number(remove.run(pattern).changes);
  return removed;
}
export class Store {
  readRevision = 0;
  taskReadRevision = 0;
  readonly db: DatabaseSync;
  readonly directory: string;
  private statements: Map<string, StatementSync>;
  private listeners: Set<ChangeListener>;
  private pendingChanges: Change[] | null;
  private savepointCounter = 0;
  constructor(directory: string, { readOnly = false } = {}) {
    this.statements = new Map();
    this.listeners = new Set();
    this.pendingChanges = null;
    this.directory = directory;
    if (!readOnly) mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(directory, "tot.sqlite"), { readOnly });
    this.db.function("project_handoff_narration", { deterministic: true }, (text, name) =>
      Number(typeof text === "string" && typeof name === "string" && projectHandoffNarration(text, name)));
    this.db.function("safe_memory_text", { deterministic: true }, (text) => Number(safeMemoryText(text)));
    if (readOnly) return;
    chmodSync(join(directory, "tot.sqlite"), 0o600);
    // WAL with NORMAL avoids synchronous main-thread fsync() on every commit, matching the backend.
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000; PRAGMA foreign_keys=ON;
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
    // Dispatch, stream updates and recovery read a few active rows among years of history.
    this.db.exec(`CREATE INDEX IF NOT EXISTS work_run ON work(run_id);
      CREATE INDEX IF NOT EXISTS work_status ON work(status);
      CREATE INDEX IF NOT EXISTS work_project_recent ON work(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS settings_brief_fingerprint ON settings(json_extract(value,'$.fingerprint'))
        WHERE key GLOB 'developer-brief:*';
      CREATE INDEX IF NOT EXISTS settings_pending_task_wake ON settings(json_extract(value,'$.workId'), key)
        WHERE key GLOB 'task-wake:*' AND json_extract(value,'$.phase') IS NOT 'obsolete'
        AND json_extract(value,'$.phase') IS NOT 'accepted';`);
    this.db.exec("CREATE INDEX IF NOT EXISTS messages_work ON messages(work_id)");
    this.db.exec("CREATE INDEX IF NOT EXISTS messages_timeline ON messages(created_at)");
    // Task settlement finds a worker run's report by its run on every state refresh. Without this
    // index each lookup parses every stored report, which stalled the host for seconds at a time.
    this.db.exec(`CREATE INDEX IF NOT EXISTS settings_worker_report_run ON settings(
      json_extract(value,'$.event.environmentId'), json_extract(value,'$.event.threadId'),
      json_extract(value,'$.event.runId')) WHERE key GLOB 'worker-report:*'`);
    if (
      !this.db
        .prepare("PRAGMA table_info(knowledge)")
        .all()
        .some((column) => column.name === "details")
    )
      this.db.exec("ALTER TABLE knowledge ADD COLUMN details TEXT NOT NULL DEFAULT '{}'");
    migratePersonalMemory(this.db);
    migrateWorkerWakes(this.db);
    removeRetiredKeys(this.db);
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
    // Transport cursors and notification delivery receipts do not change task membership,
    // decisions or report evidence. Push polling must not invalidate every task read cache.
    if (table !== "settings" || !/^(chat-cursor:|worker-stream-cursor:|push-)/.test(key ?? ""))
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
  delete(key: string) {
    const result = this.statement(`DELETE FROM ${tableFor(key)} WHERE key=?`).run(key);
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
    let value: T;
    try {
      value = fn();
      this.db.exec("COMMIT");
    } catch (error) {
      this.pendingChanges = null;
      this.db.exec("ROLLBACK");
      this.readRevision++;
      this.taskReadRevision++;
      throw error;
    }
    // Committed. A listener error past this point must not reach the rollback path.
    const changes = this.pendingChanges;
    this.pendingChanges = null;
    for (const [table, key] of changes) this.changed(table, key);
    return value;
  }
  close() {
    this.db.close();
  }
}
