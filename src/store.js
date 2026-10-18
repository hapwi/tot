import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { migratePersonalMemory } from './personal-memory.js';

export class Store {
  constructor(directory) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(directory, 'tot.sqlite'));
    chmodSync(join(directory, 'tot.sqlite'), 0o600);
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
    if (!this.db.prepare('PRAGMA table_info(knowledge)').all().some(column => column.name === 'details')) this.db.exec("ALTER TABLE knowledge ADD COLUMN details TEXT NOT NULL DEFAULT '{}'");
    migratePersonalMemory(this.db);
  }
  get(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  }
  set(key, value) {
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key, JSON.stringify(value));
  }
  all(table, where = '1', ...values) {
    if (!['messages', 'coordinators', 'work', 'knowledge'].includes(table)) throw new Error('Unknown table');
    return this.db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...values);
  }
  put(table, row) {
    if (!['messages', 'coordinators', 'work', 'knowledge'].includes(table)) throw new Error('Unknown table');
    const keys = Object.keys(row);
    this.db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})
      ON CONFLICT(${keys[0]}) DO UPDATE SET ${keys.slice(1).map(k => `${k}=excluded.${k}`).join(',')}`)
      .run(...keys.map(k => row[k] ?? null));
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  close() { this.db.close(); }
}
