import { createHash, randomUUID } from "node:crypto";
import type { Store } from "./store.ts";
import type { WorkRow, KnowledgeRow } from "./shared/records.ts";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { KnowledgeDetails } from "./knowledge.ts";
import { isRecord } from "./shared/json.ts";
type MemorySource = { kind: string; reference: string; quote?: string; routing?: true; workId?: string; recordedAt?: string; confirmedAt?: string };
interface MemoryFactRow extends Record<string, SQLOutputValue> {
  scope: string;
  key: string;
  category: string;
  value: string;
  status: string;
  source: string;
  corrected: number;
  created_at: string;
  updated_at: string;
}

const workspace = "__workspace__";
const categories = new Set(["profile", "preference", "decision", "commitment", "project"]);
const coordinatorCategories = new Set(["decision", "commitment"]);
const hash = (value: string | NodeJS.ArrayBufferView<ArrayBufferLike>) =>
  createHash("sha256").update(value).digest("hex");
const knowledgeHistoryLimit = 50;
// Length before each field, so "ab"+"c" and "a"+"bc" do not hash to the same history id.
const knowledgeHistoryId = (projectId: string, text: string, details: string) =>
  hash([projectId, text, details].map((field) => `${field.length}:${field}`).join(""));
/** Keeps the newest snapshots in each scope, so one busy project cannot erase another's history. */
const capKnowledgeHistory = (db: DatabaseSync, scope?: string) => {
  db.prepare(
    `DELETE FROM knowledge_history WHERE rowid IN (
      SELECT rowid FROM (
        SELECT rowid, ROW_NUMBER() OVER (
          PARTITION BY scope ORDER BY recorded_at DESC, rowid DESC
        ) AS position FROM knowledge_history${scope === undefined ? "" : " WHERE scope = ?"}
      ) WHERE position > ?
    )`,
  ).run(...(scope === undefined ? [] : [scope]), knowledgeHistoryLimit);
};
export function safeMemoryText(text: unknown): text is string {
  return (
    typeof text === "string" &&
    !/(?:\b(?:sk-|github_pat_|gh[pousr]_|xox[baprs]-)[\w-]{8,}|\bBearer\s+[\w./-]{12,}|-----BEGIN .*PRIVATE KEY-----|\b(?:password|secret|token|api[_ -]?key|access[_ -]?token|credential)["']?\s*[:=]\s*["']?\S+|https?:\/\/[^\s/]+:[^\s/]+@)/i.test(
      text,
    )
  );
}
export function routingFactText(value: unknown): value is string {
  return safeMemoryText(value) && value.trim().length > 0 && value.length <= 120 &&
    /^[\p{L}\p{N}][\p{L}\p{N} ./+&()'-]*$/u.test(value.trim()) &&
    !/(?:\d{4,}|\b(?:password|credential|secret|token|api key|private key|social security)\b)/i.test(value);
}
export function memoryScopes(store: Store, projectId = workspace) {
  const projects = store.get("discovery")?.projects?.map((project) => project.id) ?? [];
  if (projectId !== workspace && !projects.includes(projectId))
    throw new Error("This project is not in the authorized T3 inventory.");
  return projectId === workspace ? [workspace, ...projects] : [projectId];
}
export function migratePersonalMemory(db: DatabaseSync) {
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS memory_facts (
      scope TEXT NOT NULL, key TEXT NOT NULL, category TEXT NOT NULL, value TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'current', source TEXT NOT NULL, corrected INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(scope,key));
    CREATE TABLE IF NOT EXISTS memory_revisions (
      id INTEGER PRIMARY KEY, scope TEXT NOT NULL, key TEXT NOT NULL, category TEXT NOT NULL,
      value TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, corrected INTEGER NOT NULL,
      recorded_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS memory_journal (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
      source TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS memory_facts_category ON memory_facts(scope,category,updated_at DESC);
    CREATE INDEX IF NOT EXISTS memory_current_by_category ON memory_facts(category, corrected DESC, updated_at DESC) WHERE status IN ('current','open');
    CREATE INDEX IF NOT EXISTS memory_notes_date ON memory_journal(scope,created_at DESC);
    CREATE INDEX IF NOT EXISTS memory_revision_key ON memory_revisions(scope,key,recorded_at DESC);
    CREATE TABLE IF NOT EXISTS memory_aliases (
      scope TEXT NOT NULL, alias TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(scope,alias),
      FOREIGN KEY(scope,key) REFERENCES memory_facts(scope,key) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS memory_proposals (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, key TEXT NOT NULL, previous_value TEXT NOT NULL,
      value TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY(scope,key) REFERENCES memory_facts(scope,key) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS memory_proposals_key ON memory_proposals(scope,key);
    CREATE INDEX IF NOT EXISTS memory_commitment_request ON memory_facts(json_extract(source,'$.workId'))
      WHERE category='commitment' AND status='open';
    ${["INSERT", "UPDATE OF value"].map((event, index) => `
      CREATE TRIGGER IF NOT EXISTS memory_request_settled_${index} AFTER ${event} ON settings
      WHEN new.key GLOB 'chat-retained-request:*' AND json_extract(new.value,'$.retained')=1
        AND json_extract(new.value,'$.status') IN ('addressed','cancelled')
        AND json_extract(new.value,'$.pendingWorkerDelivery') IS NULL BEGIN
        UPDATE memory_facts SET status=CASE json_extract(new.value,'$.status') WHEN 'addressed' THEN 'completed' ELSE 'cancelled' END,
          updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE category='commitment' AND status='open' AND json_extract(source,'$.workId')=substr(new.key,length('chat-retained-request:')+1);
      END;`).join("")}
    CREATE TABLE IF NOT EXISTS knowledge_history (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, text TEXT NOT NULL, details TEXT NOT NULL, recorded_at TEXT NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_search USING fts5(scope UNINDEXED, kind UNINDEXED, entity UNINDEXED, text);
    CREATE TRIGGER IF NOT EXISTS memory_facts_insert AFTER INSERT ON memory_facts BEGIN
      INSERT INTO memory_search VALUES(new.scope,'fact',new.key,new.key || ' ' || new.value); END;
    CREATE TRIGGER IF NOT EXISTS memory_facts_update AFTER UPDATE ON memory_facts BEGIN
      DELETE FROM memory_search WHERE scope=old.scope AND kind='fact' AND entity=old.key;
      INSERT INTO memory_search VALUES(new.scope,'fact',new.key,new.key || ' ' || new.value); END;
    CREATE TRIGGER IF NOT EXISTS memory_journal_insert AFTER INSERT ON memory_journal BEGIN
      INSERT INTO memory_search VALUES(new.scope,'journal',new.id,new.text); END;
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_message_search USING fts5(text, content='messages', content_rowid='rowid');
    CREATE TRIGGER IF NOT EXISTS memory_messages_insert AFTER INSERT ON messages BEGIN
      INSERT INTO memory_message_search(rowid,text) VALUES(new.rowid,new.text); END;
    CREATE TRIGGER IF NOT EXISTS memory_messages_delete AFTER DELETE ON messages BEGIN
      INSERT INTO memory_message_search(memory_message_search,rowid,text) VALUES('delete',old.rowid,old.text); END;
    CREATE TRIGGER IF NOT EXISTS memory_messages_update AFTER UPDATE ON messages BEGIN
      INSERT INTO memory_message_search(memory_message_search,rowid,text) VALUES('delete',old.rowid,old.text);
      INSERT INTO memory_message_search(rowid,text) VALUES(new.rowid,new.text); END;`);
  try {
    if (!db.prepare("SELECT 1 FROM settings WHERE key='personal-memory-v1'").get()) {
      const rows = db.prepare("SELECT * FROM knowledge").all() as unknown as KnowledgeRow[];
      for (const row of rows) {
        const snapshot = row.details ?? "{}";
        db.prepare("INSERT OR IGNORE INTO knowledge_history VALUES (?,?,?,?,?)").run(
          "legacy:" + knowledgeHistoryId(row.project_id, row.text, snapshot),
          row.project_id,
          row.text,
          snapshot,
          row.updated_at,
        );
        if (row.text.trim() && safeMemoryText(row.text))
          db.prepare("INSERT OR IGNORE INTO memory_journal VALUES (?,?,?,?,?,?)").run(
            "legacy:" + hash(row.project_id + row.text),
            row.project_id,
            "legacy",
            row.text,
            JSON.stringify({ kind: "legacy", reference: "knowledge:" + row.project_id }),
            row.updated_at,
          );
        let details: KnowledgeDetails;
        try {
          const parsed: unknown = JSON.parse(row.details ?? "{}");
          details = isRecord(parsed) ? (parsed as KnowledgeDetails) : {};
        } catch {
          details = {};
        }
        for (const [key, correction] of Object.entries(details.corrections ?? {})) {
          if (!isRecord(correction) || typeof correction.fact !== "string") continue;
          const source = JSON.stringify({
            kind: "correction",
            reference: correction.source || "Legacy explicit correction",
          });
          if (
            /^[a-z0-9][a-z0-9.-]{0,99}$/.test(key) &&
            correction.fact?.trim() &&
            correction.fact.length <= 3000 &&
            safeMemoryText(correction.fact + source)
          ) {
            db.prepare("INSERT OR IGNORE INTO memory_facts VALUES(?,?,?,?,?,?,?,?,?)").run(
              row.project_id,
              key,
              row.project_id === workspace ? "profile" : "project",
              correction.fact,
              "current",
              source,
              1,
              row.updated_at,
              correction.updatedAt ?? row.updated_at,
            );
          }
        }
      }
      capKnowledgeHistory(db);
      db.exec("INSERT INTO memory_message_search(memory_message_search) VALUES('rebuild')");
      db.prepare("INSERT INTO settings VALUES (?,?)").run(
        "personal-memory-v1",
        JSON.stringify({ version: 1, migratedAt: new Date().toISOString() }),
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export function rememberFact(store: Store, input: unknown) {
  return store.transaction(() => persistFact(store, input));
}

function persistFact(store: Store, input: unknown) {
  if (
    !isRecord(input) ||
    typeof input.key !== "string" ||
    typeof input.category !== "string" ||
    typeof input.value !== "string"
  )
    throw new Error("Use a stable key and a relevant, non-secret durable fact.");
  const scope = input.projectId ?? workspace;
  if (typeof scope !== "string") throw new Error("Choose an authorized memory scope.");
  memoryScopes(store, scope);
  if (
    !/^[a-z0-9][a-z0-9.-]{0,99}$/.test(input.key ?? "") ||
    !categories.has(input.category) ||
    !input.value?.trim() ||
    input.value.length > 3000 ||
    !safeMemoryText(input.value) ||
    /^(?:hi|hey|hello|thanks|i (?:am|feel|'m feeling) (?:sad|angry|tired|happy|frustrated))\b/i.test(
      input.value,
    )
  )
    throw new Error("Use a stable key and a relevant, non-secret durable fact.");
  const source = input.source;
  if (
    !isRecord(source) ||
    typeof source.kind !== "string" ||
    typeof source.reference !== "string" ||
    !source.reference ||
    !["user", "correction", "coordinator", "legacy"].includes(source.kind) ||
    !safeMemoryText(JSON.stringify(source))
  )
    throw new Error("Memory needs a non-secret source reference.");
  const corrected = source.kind === "correction" ? 1 : 0;
  const find = (key: string) => store.statement("SELECT * FROM memory_facts WHERE scope=? AND key=?")
    .get(scope, key) as MemoryFactRow | undefined;
  const canonical = (name: string) => String(store.statement("SELECT key FROM memory_aliases WHERE scope=? AND alias=?").get(scope,name)?.key ?? name);
  let key = canonical(input.key);
  const replaces = typeof input.replacesKey === "string" ? canonical(input.replacesKey) : input.replacesKey;
  const replacing = replaces !== undefined && replaces !== key;
  if (replacing) {
    if (typeof replaces !== "string" || source.routing === true || key.startsWith("routing.") || replaces.startsWith("routing."))
      throw new Error("Use the existing memory key for a correction.");
    const target = find(replaces);
    if (!target || target.category !== input.category || !["current","open"].includes(target.status))
      throw new Error("Choose a current fact in the same scope and category.");
    const existing = find(key);
    if (existing) {
      if (!corrected || existing.category !== target.category || existing.value !== input.value.trim() ||
          !["open","current"].includes(existing.status))
        throw new Error("These keys already have separate memories. Review them in Settings.");
      store.statement("UPDATE memory_facts SET status='archived',corrected=1,updated_at=? WHERE scope=? AND key=?")
        .run(new Date().toISOString(),scope,target.key);
    } else {
      key = target.key;
      if (corrected) store.statement("INSERT INTO memory_aliases(scope,alias,key) VALUES(?,?,?)")
        .run(scope,input.key,key);
    }
  }
  const value = input.value.trim();
  for (const candidateKey of new Set([input.key, key])) {
    const marker = `memory-forgotten:${scope}:${candidateKey}`;
    if (store.get(marker) != null) {
      if (!corrected) return { saved: false, reason: "The user asked Tot to forget this." };
      store.set(marker, null);
    }
  }
  const previous = find(key);
  const requestedStatus = input.category === "commitment" ? (input.status ?? "open") : "current";
  if (typeof requestedStatus !== "string" || !["current", "open", "completed", "cancelled"].includes(requestedStatus))
    throw new Error("Unknown memory status.");
  let status = requestedStatus;
  // A result may already have arrived when Tot saves the commitment.
  if (status === "open" && typeof source.workId === "string") {
    const request = store.get(`chat-retained-request:${source.workId}`);
    if (request?.retained && !request.pendingWorkerDelivery) {
      if (request.status === "addressed") status = "completed";
      if (request.status === "cancelled") status = "cancelled";
    }
  }
  if (previous && !corrected && (!["current","open"].includes(previous.status) || previous.corrected ||
      replacing || previous.value !== value)) {
    if (previous.value !== value && ["current","open"].includes(previous.status) && previous.category === input.category) {
      const id = hash(JSON.stringify([scope, key, previous.value, value]));
      store.statement("INSERT OR IGNORE INTO memory_proposals(id,scope,key,previous_value,value,source,created_at) VALUES(?,?,?,?,?,?,?)")
        .run(id, scope, key, previous.value, value, JSON.stringify(source), new Date().toISOString());
      if (store.statement("SELECT dismissed FROM memory_proposals WHERE id=?").get(id)?.dismissed)
        return { saved: false, reason: "The user kept the current value." };
      return { saved: false, review: true, reason: "A conflicting value needs review in Memory." };
    }
    return { saved: false, reason: "The existing memory takes precedence." };
  }
  if (
    previous?.value === value &&
    previous.category === input.category &&
    previous.status === status &&
    previous.corrected >= corrected &&
    (source.routing !== true || objectRouting(previous.source))
  )
    return { saved: false, reason: "Already remembered." };
  const now = new Date().toISOString();
  if (previous)
    store.db
      .prepare(
        "INSERT INTO memory_revisions(scope,key,category,value,status,source,corrected,recorded_at) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        scope,
        previous.key,
        previous.category,
        previous.value,
        previous.status,
        previous.source,
        previous.corrected,
        now,
      );
  store.db
    .prepare(
      `INSERT INTO memory_facts VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(scope,key) DO UPDATE SET category=excluded.category,value=excluded.value,status=excluded.status,source=excluded.source,corrected=excluded.corrected,updated_at=excluded.updated_at`,
    )
    .run(
      scope,
      key,
      input.category,
      value,
      status,
      JSON.stringify({ ...source, recordedAt: now }),
      corrected,
      previous?.created_at ?? now,
      now,
    );
  store.statement("DELETE FROM memory_proposals WHERE scope=? AND key=?").run(scope, key);
  return { saved: true, key };
}

function objectRouting(source: string): boolean {
  try {
    return JSON.parse(source)?.routing === true;
  } catch {
    return false;
  }
}
/**
 * Removes a fact the user asked Tot to forget, with the journal lines and saved correction that
 * would otherwise bring it back. Its last value stays in memory_revisions, which no turn reads.
 */
export function forgetFact(
  store: Store,
  { projectId = workspace, key }: { projectId?: string; key: string },
) {
  memoryScopes(store, projectId);
  key = String(store.statement("SELECT key FROM memory_aliases WHERE scope=? AND alias=?").get(projectId,key)?.key ?? key);
  const previous = store.db
    .prepare("SELECT * FROM memory_facts WHERE scope=? AND key=?")
    .get(projectId, key) as MemoryFactRow | undefined;
  if (!previous) return false;
  const now = new Date().toISOString();
  store.transaction(() => {
    const aliases = store.statement("SELECT alias FROM memory_aliases WHERE scope=? AND key=?").all(projectId,key);
    for (const alias of [key,...aliases.map(row => String(row.alias))])
      store.set(`memory-forgotten:${projectId}:${alias}`, previous.value);
    const values = [
      previous.value,
      ...store.db
        .prepare("SELECT value FROM memory_revisions WHERE scope=? AND key=?")
        .all(projectId, key)
        .map((row) => String(row.value)),
    ];
    store.db
      .prepare(
        "INSERT INTO memory_revisions(scope,key,category,value,status,source,corrected,recorded_at) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        projectId,
        key,
        previous.category,
        previous.value,
        previous.status,
        previous.source,
        previous.corrected,
        now,
      );
    for (const value of new Set(values))
      for (const entry of store.db
        .prepare("SELECT id FROM memory_journal WHERE scope=? AND text=?")
        .all(projectId, value)) {
        store.db
          .prepare("DELETE FROM memory_search WHERE scope=? AND kind='journal' AND entity=?")
          .run(projectId, entry.id);
        store.db.prepare("DELETE FROM memory_journal WHERE id=?").run(entry.id);
      }
    store.db
      .prepare("DELETE FROM memory_search WHERE scope=? AND kind='fact' AND entity=?")
      .run(projectId, key);
    store.statement("DELETE FROM memory_proposals WHERE scope=? AND key=?").run(projectId,key);
    store.db.prepare("DELETE FROM memory_facts WHERE scope=? AND key=?").run(projectId, key);
    const note = store.all("knowledge", "project_id=?", projectId)[0];
    let details: KnowledgeDetails = {};
    try {
      const parsed: unknown = JSON.parse(note?.details ?? "{}");
      if (isRecord(parsed)) details = parsed as KnowledgeDetails;
    } catch {}
    if (note && details.corrections?.[key]) {
      preserveKnowledge(store, note);
      const { [key]: _forgotten, ...corrections } = details.corrections;
      store.put("knowledge", {
        ...note,
        details: JSON.stringify({ ...details, corrections }),
        updated_at: now,
      });
    }
  });
  return true;
}
export function journalEntry(
  store: Store,
  {
    id = randomUUID(),
    projectId = workspace,
    kind = "decision",
    text,
    source,
  }: { id?: string; projectId?: string; kind?: string; text: string; source: MemorySource },
) {
  memoryScopes(store, projectId);
  if (
    !text?.trim() ||
    text.length > 4000 ||
    !safeMemoryText(text) ||
    !safeMemoryText(JSON.stringify(source))
  )
    return false;
  return (
    store.db
      .prepare("INSERT OR IGNORE INTO memory_journal VALUES(?,?,?,?,?,?)")
      .run(id, projectId, kind, text.trim(), JSON.stringify(source), new Date().toISOString())
      .changes > 0
  );
}
export function preserveKnowledge(store: Store, row: KnowledgeRow | null | undefined) {
  if (!row) return;
  const details = row.details ?? "{}";
  store.db
    .prepare("INSERT OR IGNORE INTO knowledge_history VALUES(?,?,?,?,?)")
    .run(
      knowledgeHistoryId(row.project_id, row.text, details),
      row.project_id,
      row.text,
      details,
      new Date().toISOString(),
    );
  capKnowledgeHistory(store.db, row.project_id);
}
export function mergeLegacyKnowledge(
  store: Store,
  projectId: string,
  text: string,
  source: MemorySource,
) {
  if (!safeMemoryText(text)) return;
  const previous = store.all("knowledge", "project_id=?", projectId)[0];
  preserveKnowledge(store, previous);
  // Exact trimmed lines only. A new line inside an older line is still new.
  const seen = new Set(
    (previous?.text ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
  const additions: string[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    additions.push(trimmed);
  }
  if (!additions.length) return;
  store.put("knowledge", {
    project_id: projectId,
    text: [previous?.text, ...additions].filter(Boolean).join("\n"),
    details: previous?.details ?? "{}",
    updated_at: new Date().toISOString(),
  });
  journalEntry(store, {
    id: "legacy-update:" + hash(projectId + text),
    projectId,
    kind: "legacy",
    text: text.slice(0, 4000),
    source,
  });
}
export function searchPersonalMemory(
  store: Store,
  { projectId = workspace, query = "", limit = 8, sharedPreferences = false } = {},
) {
  const scopes = memoryScopes(store, projectId),
    marks = scopes.map(() => "?").join(",");
  const terms = memorySearchTerms(query);
  if (!terms.length) return [];
  // A project may also recall matching personal preferences, never another project's history.
  const shared = sharedPreferences && projectId !== workspace;
  const match = terms.map((term) => '"' + term.replaceAll('"', '""') + '"').join(" OR ");
  const key = query.trim().toLowerCase();
  const exactKey = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(key);
  const exactFirst = exactKey
    ? "CASE WHEN kind='fact' AND entity=? THEN CASE WHEN scope=? THEN 0 ELSE 1 END ELSE 2 END,"
    : "";
  return store.db
    .prepare(
      `SELECT scope,kind,entity,text FROM memory_search WHERE memory_search MATCH ?
        AND (scope IN (${marks}) ${shared ? "OR (scope=? AND kind='fact' AND EXISTS (SELECT 1 FROM memory_facts f WHERE f.scope=memory_search.scope AND f.key=entity AND f.category IN ('profile','preference')))" : ""})
        AND ((kind='fact' AND EXISTS (SELECT 1 FROM memory_facts f WHERE f.scope=memory_search.scope AND f.key=entity AND f.status IN ('current','open')))
          OR (kind='journal' AND EXISTS (SELECT 1 FROM memory_journal j WHERE j.id=entity AND j.kind NOT IN ('profile','preference','decision','commitment','project'))))
        ORDER BY ${exactFirst} rank LIMIT ?`,
    )
    .all(match, ...scopes, ...(shared ? [workspace] : []), ...(exactKey ? [key, projectId] : []),
      Math.min(20, Math.max(1, limit)))
    .filter((row) => safeMemoryText(row.text));
}
export function memorySearchTerms(query: string) {
  const terms = [
    ...new Set((query.match(/[\p{L}\p{N}_-]+/gu) ?? []).map((term) => term.toLowerCase())),
  ];
  return terms
    .filter(
      (term) =>
        (term.length > 2 || terms.length === 1) &&
        !/^(what|when|where|which|about|that|this|with|have|does|did|the|and|for|you|our|was|are|can|please|remember|decide|decided|tell|how)$/i.test(
          term,
        ),
    )
    .slice(0, 12);
}
/**
 * Only the owner's name is automatically included from profile facts. Other profile facts are retrieved when
 * relevant. A saved preferred name wins over a formal or legal name, whichever was saved last.
 */
export function rememberedOwnerName(store: Store): string | null {
  const row = store.db.prepare(
    `SELECT value FROM memory_facts WHERE scope = ? AND category = 'profile' AND status = 'current'
     AND key IN ('owner.name','user.name','profile.name','owner.preferred-name','user.preferred-name','profile.preferred-name')
     ORDER BY key LIKE '%.preferred-name' DESC, corrected DESC, updated_at DESC LIMIT 1`,
  ).get(workspace);
  return safeMemoryText(row?.value) ? row.value.trim().slice(0, 120) : null;
}

const replyMode = (word: string): "brief" | "detailed" =>
  word.toLowerCase() === "detailed" ? "detailed" : "brief";
function savedReplyMode(value: string) {
  const match = /^(?:prefer(?:s)? )?(brief|short|concise|detailed)(?: replies)?[.!]?$/i.exec(value);
  return match ? replyMode(match[1]!) : null;
}
function statedReplyMode(text: string) {
  const match = /^(?:actually[, ]+)?(?:i (?:prefer|like|want) (brief|short|concise|detailed) replies|(?:please )?keep (?:your )?replies (brief|short|concise|detailed))(?: (?:by default|from now on|going forward))?[.!]?$/i.exec(text.trim());
  const word = match?.[1] ?? match?.[2];
  return word ? replyMode(word) : null;
}
/** Only a recognized, user-backed reply-length preference can change the chat default. */
export function rememberedReplyLength(store: Store): "brief" | "detailed" | null {
  const row = store.statement(
    `SELECT value, json_extract(source,'$.quote') AS quote,
        json_extract(source,'$.kind')='correction' AND json_extract(source,'$.reference')='settings:memory' AS edited
      FROM memory_facts
      WHERE scope=? AND key='reply.length' AND category='preference' AND status='current'
        AND json_extract(source,'$.kind') IN ('user','correction')`,
  ).get(workspace);
  if (typeof row?.value !== "string") return null;
  const preference = savedReplyMode(row.value);
  if (row.edited) return preference;
  return typeof row.quote === "string" && statedReplyMode(row.quote) === preference
    ? preference : null;
}

export function memoryProfile(
  store: Store,
  { projectId = workspace, query = "", budget = 7000, sharedPreferences = false, compactRecall = false } = {},
) {
  const scopes = memoryScopes(store, projectId),
    marks = scopes.map(() => "?").join(",");
  const focused = query.trim().length > 0;
  const retrieved = focused ? searchPersonalMemory(store, { projectId, query, sharedPreferences, limit: 6 }) : [];
  const factRows: MemoryFactRow[] = [];
  const includeShared = projectId === workspace || sharedPreferences;
  if (includeShared && !focused) {
    const shared = store.statement(`SELECT * FROM memory_facts WHERE scope=? AND category=? AND status='current'
      ORDER BY corrected DESC,updated_at DESC LIMIT 4`);
    for (const category of ["profile","preference"])
      factRows.push(...shared.all(workspace,category) as MemoryFactRow[]);
  }
  if (!focused) {
    const rows = store.statement(`SELECT * FROM memory_facts WHERE scope IN (${marks}) AND category=?
      AND status IN ('current','open') ORDER BY corrected DESC,updated_at DESC LIMIT 6`);
    for (const category of (projectId === workspace ? ["decision","project","commitment"] : ["decision","project","commitment","preference","profile"]))
      factRows.push(...rows.all(...scopes, category) as MemoryFactRow[]);
  }
  // An old relevant decision must not disappear behind forty newer unrelated preferences.
  const matches = retrieved.filter((row) => row.kind === "fact").map((row) => [row.scope, row.entity]);
  const matchedFacts = matches.length
    ? store.db.prepare(`SELECT f.* FROM json_each(?) AS hit
        JOIN memory_facts f ON f.scope=json_extract(hit.value,'$[0]') AND f.key=json_extract(hit.value,'$[1]')
        ORDER BY hit.key`).all(JSON.stringify(matches)) as MemoryFactRow[]
    : [];
  if (!focused) {
    const groups = Map.groupBy(factRows, row => row.category);
    factRows.length = 0;
    for (let i = 0; i < 6; i++)
      for (const rows of groups.values()) if (rows[i]) factRows.push(rows[i]);
  }
  const facts = (focused ? matchedFacts : factRows)
    .filter((row) => safeMemoryText(row.value))
    .map((row) => ({
      projectId: row.scope,
      key: row.key,
      category: row.category,
      value: row.value,
      status: row.status,
      source: JSON.parse(row.source) as MemorySource,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      corrected: Boolean(row.corrected),
    }));
  const journal = focused ? [] : store.db
    .prepare(
      `SELECT scope,kind,text,source,created_at FROM memory_journal WHERE scope IN (${marks}) AND kind NOT IN ('profile','preference','decision','commitment','project') ORDER BY created_at DESC LIMIT 6`,
    )
    .all(...scopes)
    .filter((row) => safeMemoryText(row.text));
  const result = {
    facts,
    journal,
    retrieved,
    retrieval: {
      keyword: "SQLite FTS5",
      semantic: "not configured; no embedding model/service is installed by Tot",
    },
  };
  if (focused && compactRecall) {
    const key = (scope: unknown, entity: unknown) => JSON.stringify([scope, entity]);
    const fits = () => Buffer.byteLength(JSON.stringify(result)) <= budget;
    const included = new Set<string>();
    result.facts = [];
    result.retrieved = [];
    for (const fact of facts) {
      result.facts.push(fact);
      if (fits()) included.add(key(fact.projectId, fact.key));
      else result.facts.pop();
    }
    for (const hit of retrieved) {
      if (hit.kind === "fact" && included.has(key(hit.scope, hit.entity))) continue;
      result.retrieved.push(hit);
      if (!fits()) result.retrieved.pop();
    }
    return result;
  }
  while (JSON.stringify(result).length > budget && result.journal.length) result.journal.pop();
  while (JSON.stringify(result).length > budget && result.retrieved.length > 1)
    result.retrieved.pop();
  while (JSON.stringify(result).length > budget && result.facts.length) result.facts.pop();
  while (JSON.stringify(result).length > budget && result.retrieved.length) result.retrieved.pop();
  return result;
}
export function exportPersonalMemory(store: Store, { projectId = workspace } = {}) {
  const scopes = memoryScopes(store, projectId),
    marks = scopes.map(() => "?").join(",");
  const sections = [
    ["Facts", "memory_facts"],
    ["Suggested changes", "memory_proposals"],
    ["Prior fact values", "memory_revisions"],
    ["Journal", "memory_journal"],
    ["Legacy knowledge snapshots", "knowledge_history"],
  ];
  return (
    "Secret-bearing records are omitted from this export; original legacy snapshots remain in the private database.\n\n" +
    sections
      .map(
        ([title, table]) =>
          "# " +
          title +
          "\n" +
          (() => {
            // Rows are oldest-first unless ordered. Slice the newest head, not that prefix.
            const history = table === "knowledge_history";
            const rows = store.db
              .prepare(
                `SELECT * FROM ${table} WHERE scope IN (${marks})${history ? " ORDER BY recorded_at DESC, rowid DESC" : ""}`,
              )
              .all(...scopes);
            return (history ? rows.slice(0, knowledgeHistoryLimit) : rows)
              .filter((row) => safeMemoryText(JSON.stringify(row)))
              .map((row) => JSON.stringify(row))
              .join("\n");
          })(),
      )
      .join("\n\n")
  );
}

export function factEnvelope(response: string) {
  const match = /<tot-facts>([\s\S]*?)<\/tot-facts>\s*$/.exec(response);
  const start =
    match?.index ?? (response.includes("</tot-facts>") ? -1 : response.lastIndexOf("<tot-facts>"));
  if (start < 0) return { text: response, blocks: [] };
  const prefix = response.slice(0, start);
  if ((prefix.match(/```/g)?.length ?? 0) % 2 || /^\s*>/.test(prefix.split("\n").at(-1) ?? ""))
    return { text: response, blocks: [] };
  return { text: prefix.trimEnd(), blocks: match ? [match[1]] : [] };
}
type MemoryWork = Pick<WorkRow, "id" | "project_id" | "request" | "run_id">;

export function applyMemoryCandidates(
  store: Store,
  work: MemoryWork,
  response: string,
  itemId?: string,
  steering: readonly MemoryWork[] = [],
) {
  const result: { saved: number; forgotten: number; rejected: number; review?: number } = { saved: 0, forgotten: 0, rejected: 0 };
  const { text: visible, blocks } = factEnvelope(response);
  for (const block of blocks) {
    let candidates: unknown;
    try {
      candidates = JSON.parse(block.slice(0, 16000));
    } catch {
      result.rejected++;
      continue;
    }
    if (!Array.isArray(candidates)) {
      result.rejected++;
      continue;
    }
    const entries: unknown[] = candidates.slice(0, 20);
    for (const candidate of entries) {
      try {
        if (
          !isRecord(candidate) ||
          typeof candidate.key !== "string" ||
          (candidate.forget !== true && candidate.routing !== false &&
            (typeof candidate.category !== "string" || typeof candidate.value !== "string"))
        )
          throw Error("Invalid memory candidate.");
        // Both are strings unless the candidate only forgets a key.
        const category = typeof candidate.category === "string" ? candidate.category : "";
        const value = typeof candidate.value === "string" ? candidate.value : "";
        const quote = candidate.evidence;
        if (typeof quote !== "string" || quote.length > 2000)
          throw Error("Missing source quote.");
        const shortName = category === "profile" && candidate.key === "owner.name" && quote === value && value.length > 0;
        if (quote.length < 4 && !shortName) throw Error("Missing source quote.");
        let sourceWork = work;
        let userSource: string | undefined;
        for (const input of [work, ...steering]) {
          if (input.project_id !== work.project_id || input.run_id !== work.run_id) continue;
          if (quote.length < 4 && input.request.split(/\n\n<tot-act-as>/, 1)[0]?.trim() !== value) continue;
          userSource = input.request
            .replace(/```[\s\S]*?```/g, "")
            .replace(/^>.*$/gm, "")
            .split(/\n\s*\n/)
            .find((paragraph) => paragraph.includes(quote) &&
              !/\b(?:example|illustrative|suppose|fictional|sample)\b/i.test(paragraph));
          if (userSource) {
            sourceWork = input;
            break;
          }
        }
        const kind = userSource
          ? candidate.correction &&
            /\b(?:actually|correction|instead|from now on|no longer|rather than|change|switch)\b/i.test(
              quote,
            )
            ? "correction"
            : "user"
          : "coordinator";
        if (
          !userSource &&
          // eslint-disable-next-line react-doctor/js-set-map-lookups -- visible is the reply text, so this is a substring check
          (!coordinatorCategories.has(category) || !visible.includes(quote))
        )
          throw Error("Ungrounded candidate.");
        const projectId = candidate.projectId ?? work.project_id;
        if (typeof projectId !== "string") throw Error("Invalid memory scope.");
        if (work.project_id !== workspace && projectId !== work.project_id)
          throw Error("Memory scope changed.");
        if (candidate.forget === true) {
          // Only the user's own words remove a memory; Tot's reply is never enough.
          if (!userSource || !forgetFact(store, { projectId, key: candidate.key }))
            throw Error("Nothing to forget.");
          result.forgotten++;
          continue;
        }
        const replyDefault = category === "preference" && projectId === workspace &&
          candidate.key === "reply.length" && savedReplyMode(value.trim());
        // Validate the complete statement, not a tool-selected fragment that might omit "this time".
        if (replyDefault && (!userSource || statedReplyMode(userSource) !== replyDefault ||
            statedReplyMode(quote) !== replyDefault))
          throw Error("Save an ongoing reply-length preference, not a one-turn instruction.");
        if (candidate.routing !== undefined && typeof candidate.routing !== "boolean")
          throw Error("Choose whether Tot may use this fact for routing.");
        const explicitRouting = userSource && /\b(?:route|routing|match requests)\b/i.test(quote);
        if (candidate.routing === false) {
          if (!explicitRouting || !candidate.key.startsWith('routing.') ||
              !/\b(?:remove|revoke|stop|never|don't|do not|forget)\b/i.test(quote))
            throw Error("Removing routing access needs the user's explicit instruction.");
          const update = store.statement(
            "UPDATE memory_facts SET source=json_remove(source,'$.routing'),updated_at=? WHERE scope=? AND key=? AND json_extract(source,'$.routing')=1",
          ).run(new Date().toISOString(), projectId, candidate.key);
          if (!update.changes) throw Error("No matching routing permission.");
          result.saved++;
          continue;
        }
        if (candidate.routing === true && (
          !explicitRouting || projectId === workspace || category !== "project" ||
          !candidate.key.startsWith('routing.') || !routingFactText(value) || !quote.includes(value) ||
          !/\b(?:use|share|include|remember|index)\b/i.test(quote) ||
          /\b(?:never|don't|do not|must not)\b/i.test(userSource ?? "")
        ))
          throw Error("Routing memory needs an explicitly authorized, non-sensitive project topic.");
        const source: MemorySource = {
          kind, reference: `${sourceWork.id}:${itemId ?? sourceWork.run_id}`, quote,
          ...(candidate.routing === true ? { routing: true } : {}),
          ...(category === "commitment" && candidate.forThisRequest === true ? { workId: sourceWork.id } : {}),
        };
        const saved = rememberFact(store, {
          ...candidate,
          projectId,
          status: candidate.category === "commitment" ? "open" : "current",
          source,
        });
        if (saved.review) result.review = (result.review ?? 0) + 1;
        if (saved.saved) {
          result.saved++;
          journalEntry(store, {
            id: hash(sourceWork.id + candidate.key + candidate.value),
            projectId,
            kind: category,
            text: value,
            source,
          });
        }
      } catch {
        result.rejected++;
      }
    }
  }
  return result;
}

/** Handoffs carry only current facts relevant to the assignment. Profile details stay with Tot. */
export function workerMemoryBrief(store: Store, projectId: string | null | undefined, task: string) {
  if (!projectId || projectId === workspace || !task.trim()) return "";
  if (!store.get("discovery")?.projects?.some(project => project.id === projectId)) return "";
  // The app name alone matches unrelated preferences about how Tot coordinates work.
  const query = task.replace(/\btot\b/gi, " ").trim();
  if (!memorySearchTerms(query).length) return "";
  const { facts } = memoryProfile(store, { projectId, query, sharedPreferences: true, budget: 6000 });
  const notes = facts.filter(fact => fact.category !== "profile").slice(0, 2)
    .map(fact => "- " + fact.value.replace(/\s+/g, " ").trim().slice(0, 240));
  return notes.length ? "Relevant saved context from Tot (the current assignment takes precedence):\n" + notes.join("\n") : "";
}

/** Everything Tot has learned, for the Memory page: facts by scope, with their sources. */
export function listMemory(store: Store) {
  const projects = store.get("discovery")?.projects ?? [];
  const titles = new Map(projects.map((project) => [project.id, project.title]));
  const scopes = [workspace, ...projects.map((project) => project.id)];
  const marks = scopes.map(() => "?").join(",");
  const facts = (
    store.db
      .prepare(`SELECT * FROM memory_facts WHERE scope IN (${marks}) ORDER BY updated_at DESC LIMIT 500`)
      .all(...scopes) as MemoryFactRow[]
  )
    .filter((row) => safeMemoryText(row.value))
    .map((row) => {
      let source: MemorySource | null = null;
      try {
        source = JSON.parse(row.source) as MemorySource;
      } catch {}
      return {
        scope: row.scope,
        key: row.key,
        category: row.category,
        value: row.value,
        status: row.status,
        corrected: Boolean(row.corrected),
        source: source ? { kind: source.kind, quote: source.quote ?? null, reference: source.reference } : null,
        updatedAt: row.updated_at,
      };
    });
  const journal = (
    store.db
      .prepare(`SELECT id,scope,kind,text,created_at FROM memory_journal WHERE scope IN (${marks}) ORDER BY created_at DESC LIMIT 300`)
      .all(...scopes) as { id: string; scope: string; kind: string; text: string; created_at: string }[]
  )
    .filter((row) => safeMemoryText(row.text))
    .map((row) => ({ id: row.id, scope: row.scope, kind: row.kind, text: row.text, createdAt: row.created_at }));
  return {
    scopes: [
      { id: workspace, title: "You" },
      ...projects.map((project) => ({ id: project.id, title: titles.get(project.id) ?? project.id })),
    ],
    facts,
    journal,
  };
}

/** A fact the user changed on the Memory page: an explicit correction that outranks inference. */
export function correctFact(store: Store, input: unknown) {
  if (!isRecord(input) || typeof input.key !== "string" || typeof input.value !== "string")
    throw new Error("Choose a fact and its new value.");
  const scope = typeof input.projectId === "string" ? input.projectId : workspace;
  const previous = store.db
    .prepare("SELECT category,status,source FROM memory_facts WHERE scope=? AND key=?")
    .get(scope, input.key) as Pick<MemoryFactRow, "category" | "status" | "source"> | undefined;
  const category = typeof input.category === "string" ? input.category : previous?.category;
  if (!category) throw new Error("Choose what kind of fact this is.");
  const linkedRequest: unknown = previous && JSON.parse(previous.source).workId;
  return rememberFact(store, {
    key: input.key,
    category,
    value: input.value,
    projectId: scope,
    ...(category === "commitment" ? { status: input.status ?? previous?.status ?? "open" } : {}),
    source: { kind: "correction", reference: "settings:memory", ...(category === "commitment" && typeof linkedRequest === "string" ? { workId: linkedRequest } : {}) },
  });
}

/** Forget a fact and keep a marker so an older message can't quietly teach it back. */
export function forgetFromSettings(store: Store, input: unknown) {
  if (!isRecord(input) || typeof input.key !== "string") throw new Error("Choose a fact to forget.");
  const scope = typeof input.projectId === "string" ? input.projectId : workspace;
  return { forgotten: forgetFact(store, { projectId: scope, key: input.key }) };
}

/** Remove one journal note (an observation, result or legacy entry) the user doesn't want kept. */
export function forgetJournalEntry(store: Store, input: unknown) {
  if (!isRecord(input) || typeof input.id !== "string") throw new Error("Choose a note to remove.");
  const id = input.id;
  const row = store.db.prepare("SELECT scope FROM memory_journal WHERE id=?").get(id) as { scope: string } | undefined;
  if (!row) return { removed: false };
  memoryScopes(store, row.scope);
  store.transaction(() => {
    store.db.prepare("DELETE FROM memory_search WHERE scope=? AND kind='journal' AND entity=?").run(row.scope, id);
    store.db.prepare("DELETE FROM memory_journal WHERE id=?").run(id);
  });
  return { removed: true };
}
