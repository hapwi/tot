/**
 * Optional offline relay for one Tot webhook routine. Run it on an always-reachable machine; it
 * accepts authenticated webhook posts, stores each stable event id durably before acknowledging,
 * and forwards to the single Tot routine endpoint fixed in its private configuration. See
 * docs/routine-webhook-relay.md.
 *
 *   node scripts/routine-webhook-relay.ts serve   --config relay.json
 *   node scripts/routine-webhook-relay.ts status  --config relay.json
 *   node scripts/routine-webhook-relay.ts requeue --config relay.json (--all | <id>...)
 *   node scripts/routine-webhook-relay.ts drop    --config relay.json (--all | <id>...)
 *   node scripts/routine-webhook-relay.ts keygen
 */
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

/** Tot's routine webhook route accepts at most 32,000 bytes and ids up to 200 characters. */
const TOT_BODY_LIMIT = 32_000;
const ID_LIMIT = 200;
/** Tot may ask for a wait through its next local midnight, up to 25 hours. */
const RETRY_AFTER_CEILING_MS = 48 * 3_600_000;
/** Long waits sleep in chunks; the stored deadline, not the timer, decides when to send. */
const TIMER_CHUNK_MS = 3_600_000;
const ROUTINE_PATH = /^\/hooks\/routines\/[a-zA-Z0-9-]+$/;

export type RelayLimits = {
  maxBodyBytes: number;
  maxBacklog: number;
  maxBacklogBytes: number;
  maxAgeMs: number;
  retentionMs: number;
  maxReceipts: number;
  maxAttempts: number;
  minDelayMs: number;
  maxDelayMs: number;
};
export type RelayConfig = {
  listen: { host: string; port: number; tls?: { cert: string; key: string } };
  database: string;
  inboundKey: string;
  wakeKey?: string;
  upstream: { url: string; key: string; timeoutMs: number };
  limits: RelayLimits;
};

const DEFAULT_LIMITS: RelayLimits = {
  maxBodyBytes: TOT_BODY_LIMIT,
  maxBacklog: 1_000,
  maxBacklogBytes: 16 * 1_048_576,
  maxAgeMs: 7 * 86_400_000,
  retentionMs: 7 * 86_400_000,
  maxReceipts: 10_000,
  maxAttempts: 20,
  minDelayMs: 2_000,
  maxDelayMs: 15 * 60_000,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isLoopback = (host: string) =>
  host === "localhost" || host === "::1" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);

function secret(value: unknown, name: string, min: number, max = 512) {
  if (typeof value !== "string" || value.length < min || value.length > max || /\s/.test(value))
    throw new Error(`${name} must be a ${min}-${max} character key without whitespace.`);
  return value;
}
function count(value: unknown, name: string, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  return value;
}

/** Validates configuration. Error messages name fields, never secret values. */
export function parseRelayConfig(raw: unknown, baseDir: string): RelayConfig {
  if (!isRecord(raw)) throw new Error("The relay configuration must be a JSON object.");
  const listen = isRecord(raw.listen) ? raw.listen : {};
  const host = listen.host === undefined ? "127.0.0.1" : listen.host;
  if (typeof host !== "string" || !host) throw new Error("listen.host must be a host name.");
  const port = count(listen.port, "listen.port", 8787, 0, 65_535);
  let tls: RelayConfig["listen"]["tls"];
  if (listen.tls !== undefined) {
    if (
      !isRecord(listen.tls) ||
      typeof listen.tls.cert !== "string" ||
      typeof listen.tls.key !== "string"
    )
      throw new Error("listen.tls needs cert and key file paths.");
    tls = { cert: resolve(baseDir, listen.tls.cert), key: resolve(baseDir, listen.tls.key) };
  }
  if (!isLoopback(host) && !tls && listen.allowPlainHttp !== true)
    throw new Error(
      "Listening beyond loopback needs listen.tls, or listen.allowPlainHttp on an encrypted private network.",
    );

  const upstream = isRecord(raw.upstream) ? raw.upstream : {};
  let url: URL;
  try {
    url = new URL(String(upstream.url));
  } catch {
    throw new Error("upstream.url must be the Tot routine webhook URL.");
  }
  if (url.username || url.password || url.search || url.hash || !ROUTINE_PATH.test(url.pathname))
    throw new Error("upstream.url must be exactly https://<tot-host>/hooks/routines/<routine-id>.");
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && (isLoopback(url.hostname) || upstream.allowPlainHttp === true))
  )
    throw new Error(
      "upstream.url must use https, or set upstream.allowPlainHttp on a private network.",
    );
  // Tot rejects authorization headers over 200 characters.
  const upstreamKey = secret(upstream.key, "upstream.key", 16, 192);
  const inboundKey = secret(raw.inboundKey, "inboundKey", 32);
  const wakeKey = raw.wakeKey === undefined ? undefined : secret(raw.wakeKey, "wakeKey", 32);
  if (new Set([inboundKey, wakeKey ?? "", upstreamKey]).size !== 3)
    throw new Error("inboundKey, wakeKey and upstream.key must all be different.");

  const l = isRecord(raw.limits) ? raw.limits : {};
  const d = DEFAULT_LIMITS;
  const limits: RelayLimits = {
    maxBodyBytes: count(l.maxBodyBytes, "limits.maxBodyBytes", d.maxBodyBytes, 256, TOT_BODY_LIMIT),
    maxBacklog: count(l.maxBacklog, "limits.maxBacklog", d.maxBacklog, 1, 100_000),
    maxBacklogBytes: count(
      l.maxBacklogBytes,
      "limits.maxBacklogBytes",
      d.maxBacklogBytes,
      1_024,
      1 << 30,
    ),
    maxAgeMs: count(l.maxAgeMs, "limits.maxAgeMs", d.maxAgeMs, 1_000, 90 * 86_400_000),
    retentionMs: count(l.retentionMs, "limits.retentionMs", d.retentionMs, 0, 365 * 86_400_000),
    maxReceipts: count(l.maxReceipts, "limits.maxReceipts", d.maxReceipts, 1, 1_000_000),
    maxAttempts: count(l.maxAttempts, "limits.maxAttempts", d.maxAttempts, 1, 1_000),
    minDelayMs: count(l.minDelayMs, "limits.minDelayMs", d.minDelayMs, 1, 3_600_000),
    maxDelayMs: count(l.maxDelayMs, "limits.maxDelayMs", d.maxDelayMs, 1, 86_400_000),
  };
  if (limits.maxDelayMs < limits.minDelayMs)
    throw new Error("limits.maxDelayMs must be at least limits.minDelayMs.");
  const database =
    raw.database === undefined
      ? resolve(baseDir, "routine-webhook-relay.sqlite")
      : typeof raw.database === "string" && raw.database
        ? resolve(baseDir, raw.database)
        : (() => {
            throw new Error("database must be a file path.");
          })();
  return {
    listen: { host, port, ...(tls ? { tls } : {}) },
    database,
    inboundKey,
    ...(wakeKey ? { wakeKey } : {}),
    upstream: {
      url: url.href,
      key: upstreamKey,
      timeoutMs: count(upstream.timeoutMs, "upstream.timeoutMs", 10_000, 100, 60_000),
    },
    limits,
  };
}

/** Reads a private configuration file; refuses one other users can read. */
export function loadRelayConfig(path: string): RelayConfig {
  const file = resolve(path);
  if (process.platform !== "win32" && statSync(file).mode & 0o077)
    throw new Error(`${file} must be private to its owner (chmod 600).`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${file} is not valid JSON.`);
  }
  return parseRelayConfig(raw, dirname(file));
}

type Row = {
  seq: number;
  id: string;
  body: string;
  bytes: number;
  digest: string;
  received_at: number;
  expires_at: number;
  state: "pending" | "dead";
  attempts: number;
  next_attempt_at: number;
  last_status: number | null;
  last_error: string | null;
};
type Blocked = { status: number; at: number };
/** An explicit Retry-After is Tot's deadline; only backoff and pause gates yield to a wake. */
export type Gate = { until: number; kind: "retry-after" | "backoff" | "paused" };
export type RelayStatus = {
  pending: number;
  dead: number;
  delivered: number;
  backlogBytes: number;
  gate: Gate | null;
  blocked: Blocked | null;
  oldestPendingAt: number | null;
  deadItems: {
    id: string;
    receivedAt: number;
    lastStatus: number | null;
    lastError: string | null;
  }[];
};
export type AcceptResult = "accepted" | "duplicate" | "conflict" | "full";

/**
 * Durable relay records. Every write commits with synchronous=FULL before callers acknowledge it.
 * Unsettled items, with bodies, live in relay_queue, which the backlog limits keep small. A
 * delivered item leaves only a body-free receipt, capped by count and age.
 */
export class RelayStore {
  readonly db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const umask = process.umask(0o077);
    try {
      this.db = new DatabaseSync(path);
      this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000;
        CREATE TABLE IF NOT EXISTS relay_queue (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          body TEXT NOT NULL,
          bytes INTEGER NOT NULL,
          digest TEXT NOT NULL,
          received_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('pending','dead')),
          attempts INTEGER NOT NULL DEFAULT 0,
          next_attempt_at INTEGER NOT NULL,
          settled_at INTEGER,
          last_status INTEGER,
          last_error TEXT);
        CREATE INDEX IF NOT EXISTS relay_queue_due ON relay_queue(state, next_attempt_at, seq);
        CREATE TABLE IF NOT EXISTS relay_receipts (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          digest TEXT NOT NULL,
          settled_at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS relay_receipts_settled ON relay_receipts(settled_at);
        CREATE TABLE IF NOT EXISTS relay_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    } finally {
      process.umask(umask);
    }
    if (path !== ":memory:")
      for (const file of [path, `${path}-wal`, `${path}-shm`])
        if (existsSync(file)) chmodSync(file, 0o600);
  }
  private tx<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  getState<T>(key: string): T | null {
    const row = this.db.prepare("SELECT value FROM relay_state WHERE key=?").get(key) as
      | { value: string }
      | undefined;
    return row ? (JSON.parse(row.value) as T) : null;
  }
  setState(key: string, value: unknown) {
    if (value === null) this.db.prepare("DELETE FROM relay_state WHERE key=?").run(key);
    else
      this.db
        .prepare(
          "INSERT INTO relay_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        )
        .run(key, JSON.stringify(value));
  }
  /** Index lookups plus a sum over the bounded unsettled queue; receipts are never scanned. */
  accept(id: string, body: string, now: number, limits: RelayLimits): AcceptResult {
    const digest = createHash("sha256").update(body).digest("hex");
    const bytes = Buffer.byteLength(body);
    return this.tx(() => {
      const existing = (this.db.prepare("SELECT digest FROM relay_queue WHERE id=?").get(id) ??
        this.db.prepare("SELECT digest FROM relay_receipts WHERE id=?").get(id)) as
        | { digest: string }
        | undefined;
      if (existing) return existing.digest === digest ? "duplicate" : "conflict";
      const backlog = this.db
        .prepare("SELECT count(*) AS n, coalesce(sum(bytes),0) AS bytes FROM relay_queue")
        .get() as { n: number; bytes: number };
      if (backlog.n >= limits.maxBacklog || backlog.bytes + bytes > limits.maxBacklogBytes)
        return "full";
      this.db
        .prepare(
          "INSERT INTO relay_queue(id,body,bytes,digest,received_at,expires_at,state,next_attempt_at) VALUES(?,?,?,?,?,?,'pending',?)",
        )
        .run(id, body, bytes, digest, now, now + limits.maxAgeMs, now);
      return "accepted";
    });
  }
  /** Oldest due item, so an item waiting on its own backoff never holds the rest back. */
  due(now: number) {
    return this.db
      .prepare(
        "SELECT * FROM relay_queue WHERE state='pending' AND next_attempt_at<=? ORDER BY seq LIMIT 1",
      )
      .get(now) as Row | undefined;
  }
  nextDueAt() {
    const row = this.db
      .prepare("SELECT min(next_attempt_at) AS at FROM relay_queue WHERE state='pending'")
      .get() as { at: number | null };
    return row.at;
  }
  /** Replaces the item with a body-free receipt and trims receipts by age and count. */
  delivered(id: string, now: number, limits: RelayLimits) {
    this.tx(() => {
      const row = this.db
        .prepare("DELETE FROM relay_queue WHERE id=? AND state='pending' RETURNING digest")
        .get(id) as { digest: string } | undefined;
      if (!row) return;
      this.db
        .prepare("INSERT OR REPLACE INTO relay_receipts(id,digest,settled_at) VALUES(?,?,?)")
        .run(id, row.digest, now);
      this.db
        .prepare("DELETE FROM relay_receipts WHERE settled_at<?")
        .run(now - limits.retentionMs);
      this.db
        .prepare(
          "DELETE FROM relay_receipts WHERE seq<=(SELECT seq FROM relay_receipts ORDER BY seq DESC LIMIT 1 OFFSET ?)",
        )
        .run(limits.maxReceipts);
    });
  }
  dead(id: string, now: number, status: number | null, error: string) {
    this.db
      .prepare(
        "UPDATE relay_queue SET state='dead', settled_at=?, last_status=?, last_error=? WHERE id=? AND state='pending'",
      )
      .run(now, status, error, id);
  }
  note(id: string, status: number | null, error: string) {
    this.db
      .prepare("UPDATE relay_queue SET last_status=?, last_error=? WHERE id=?")
      .run(status, error, id);
  }
  retryLater(id: string, attempts: number, at: number, status: number, error: string) {
    this.db
      .prepare(
        "UPDATE relay_queue SET attempts=?, next_attempt_at=?, last_status=?, last_error=? WHERE id=?",
      )
      .run(attempts, at, status, error, id);
  }
  /** Expired items stay as dead letters for the operator; nothing accepted is discarded silently. */
  expire(now: number) {
    return Number(
      this.db
        .prepare(
          "UPDATE relay_queue SET state='dead', settled_at=?, last_error='Expired before Tot accepted it.' WHERE state='pending' AND expires_at<=?",
        )
        .run(now, now).changes,
    );
  }
  /** Makes pending items due now, except the one already in flight. */
  wakeAll(now: number, activeId: string | null) {
    this.db
      .prepare("UPDATE relay_queue SET next_attempt_at=? WHERE state='pending' AND id IS NOT ?")
      .run(now, activeId);
  }
  requeue(ids: string[] | "all", now: number, maxAgeMs: number) {
    const sql =
      "UPDATE relay_queue SET state='pending', attempts=0, next_attempt_at=?, expires_at=?, settled_at=NULL WHERE state='dead'";
    if (ids === "all") return Number(this.db.prepare(sql).run(now, now + maxAgeMs).changes);
    const statement = this.db.prepare(`${sql} AND id=?`);
    return this.tx(() =>
      ids.reduce((n, id) => n + Number(statement.run(now, now + maxAgeMs, id).changes), 0),
    );
  }
  drop(ids: string[] | "all") {
    if (ids === "all")
      return Number(this.db.prepare("DELETE FROM relay_queue WHERE state='dead'").run().changes);
    const statement = this.db.prepare("DELETE FROM relay_queue WHERE state='dead' AND id=?");
    return this.tx(() => ids.reduce((n, id) => n + Number(statement.run(id).changes), 0));
  }
  status(): RelayStatus {
    const counts = Object.fromEntries(
      (
        this.db
          .prepare(
            "SELECT state, count(*) AS n, coalesce(sum(bytes),0) AS bytes, min(received_at) AS oldest FROM relay_queue GROUP BY state",
          )
          .all() as { state: string; n: number; bytes: number; oldest: number }[]
      ).map((row) => [row.state, row]),
    );
    const receipts = this.db.prepare("SELECT count(*) AS n FROM relay_receipts").get() as {
      n: number;
    };
    const dead = this.db
      .prepare(
        "SELECT id, received_at, last_status, last_error FROM relay_queue WHERE state='dead' ORDER BY seq LIMIT 100",
      )
      .all() as Pick<Row, "id" | "received_at" | "last_status" | "last_error">[];
    const gate = this.getState<Gate>("gate");
    return {
      pending: counts.pending?.n ?? 0,
      dead: counts.dead?.n ?? 0,
      delivered: receipts.n,
      backlogBytes: (counts.pending?.bytes ?? 0) + (counts.dead?.bytes ?? 0),
      gate: gate && gate.until > Date.now() ? gate : null,
      blocked: this.getState<Blocked>("blocked"),
      oldestPendingAt: counts.pending?.oldest ?? null,
      deadItems: dead.map((row) => ({
        id: row.id,
        receivedAt: row.received_at,
        lastStatus: row.last_status,
        lastError: row.last_error,
      })),
    };
  }
  close() {
    this.db.close();
  }
}

type Outcome =
  | { kind: "delivered"; status: number }
  /** Destination or credential problem shared by every item: hold everything until fixed. */
  | { kind: "blocked"; status: number }
  /** Tot refused this payload itself; retrying the same bytes cannot succeed. */
  | { kind: "rejected"; status: number }
  /** The routine is paused; keep items and check back slowly or on wake. */
  | { kind: "paused"; status: number }
  | { kind: "busy"; status: number; retryAfterMs?: number }
  | { kind: "unreachable"; status: number | null; reason: string }
  /** Tot answered but could not handle this item; back off this item only. */
  | { kind: "failed"; status: number };

export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (!value) return undefined;
  const seconds = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
  if (!Number.isFinite(seconds)) return undefined;
  return Math.min(Math.max(seconds, 1_000), RETRY_AFTER_CEILING_MS);
}

function classify(status: number, retryAfterMs: number | undefined): Outcome {
  if (status >= 200 && status < 300) return { kind: "delivered", status };
  if (status >= 300 && status < 400) return { kind: "blocked", status };
  if ([401, 403, 404, 405, 410].includes(status)) return { kind: "blocked", status };
  if (status === 409) return { kind: "paused", status };
  if (status === 429 || (status === 503 && retryAfterMs !== undefined))
    return { kind: "busy", status, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
  if ([408, 425, 502, 503, 504].includes(status))
    return { kind: "unreachable", status, reason: `Tot answered ${status}.` };
  if (status >= 400 && status < 500) return { kind: "rejected", status };
  return { kind: "failed", status };
}

export type Relay = {
  url: string;
  status: () => RelayStatus;
  wake: () => { pending: number; blocked: boolean };
  close: () => Promise<void>;
};
export type RelayLog = (event: string, fields?: Record<string, unknown>) => void;

const digestKey = (key: string) => createHash("sha256").update(key).digest();
function bearer(header: string | undefined, expected: Buffer) {
  if (!header || header.length > 600 || !header.startsWith("Bearer ")) return false;
  return timingSafeEqual(digestKey(header.slice(7)), expected);
}
function reply(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(JSON.stringify(body));
}
function readBody(req: IncomingMessage, limit: number): Promise<Buffer | "too_large" | "aborted"> {
  if (Number(req.headers["content-length"] ?? 0) > limit) return Promise.resolve("too_large");
  return new Promise((done) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        req.removeAllListeners("data");
        done("too_large");
      } else chunks.push(chunk);
    });
    req.on("end", () => done(Buffer.concat(chunks)));
    req.on("error", () => done("aborted"));
    req.on("aborted", () => done("aborted"));
  });
}
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Starts the receiver and forwarder. Forwarding runs one request at a time, only while items are due. */
export async function startRelay(config: RelayConfig, log: RelayLog = () => {}): Promise<Relay> {
  const { limits, upstream } = config;
  const store = new RelayStore(config.database);
  const inboundDigest = digestKey(config.inboundKey);
  const wakeDigest = config.wakeKey ? digestKey(config.wakeKey) : null;
  // A restart may follow a configuration fix, so try held items again once.
  store.setState("blocked", null);

  let failures = store.getState<number>("failures") ?? 0;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | null = null;
  let again = false;
  let closed = false;
  /** The single delivery in flight; a wake never re-sends or reschedules it. */
  let activeId: string | null = null;
  const inflight = new AbortController();

  const backoff = (n: number) => {
    const base = Math.min(
      limits.maxDelayMs,
      limits.minDelayMs * 2 ** Math.min(Math.max(n - 1, 0), 30),
    );
    return Math.round(base * (0.8 + Math.random() * 0.4));
  };
  const gateFor = (ms: number, kind: Gate["kind"]) =>
    store.setState("gate", { until: Date.now() + ms, kind } satisfies Gate);
  const setFailures = (n: number) => {
    if (n !== failures) store.setState("failures", (failures = n));
  };
  const schedule = (at: number | null) => {
    clearTimeout(timer);
    timer = undefined;
    if (at === null || closed) return;
    timer = setTimeout(kick, Math.min(Math.max(0, at - Date.now()), TIMER_CHUNK_MS));
  };

  async function send(row: Row): Promise<Outcome> {
    try {
      const response = await fetch(upstream.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${upstream.key}`,
          "content-type": "application/json",
          "user-agent": "tot-routine-webhook-relay",
        },
        body: row.body,
        redirect: "manual",
        signal: AbortSignal.any([inflight.signal, AbortSignal.timeout(upstream.timeoutMs)]),
      });
      await response.body?.cancel().catch(() => {});
      return classify(
        response.status,
        parseRetryAfter(response.headers.get("retry-after"), Date.now()),
      );
    } catch (error) {
      // A timed-out request may have reached Tot; Tot deduplicates the retried stable id.
      const reason =
        error instanceof Error && error.name === "TimeoutError"
          ? "Timed out."
          : "Tot is unreachable.";
      return { kind: "unreachable", status: null, reason };
    }
  }

  async function pump() {
    while (!closed) {
      schedule(null);
      if (store.getState<Blocked>("blocked")) return;
      const now = Date.now();
      const expired = store.expire(now);
      if (expired) log("expired", { count: expired });
      const gate = store.getState<Gate>("gate");
      if (gate && gate.until > now) return schedule(gate.until);
      const row = store.due(now);
      if (!row) return schedule(store.nextDueAt());
      activeId = row.id;
      const outcome = await send(row).finally(() => (activeId = null));
      if (closed) return;
      const at = Date.now();
      switch (outcome.kind) {
        case "delivered":
          store.delivered(row.id, at, limits);
          setFailures(0);
          log("delivered", { id: row.id, status: outcome.status });
          continue;
        case "rejected":
          store.dead(row.id, at, outcome.status, `Tot rejected this payload (${outcome.status}).`);
          setFailures(0);
          log("rejected", { id: row.id, status: outcome.status });
          continue;
        case "failed": {
          setFailures(0);
          const attempts = row.attempts + 1;
          const error = `Tot could not handle this delivery (${outcome.status}).`;
          if (attempts >= limits.maxAttempts) {
            store.dead(row.id, at, outcome.status, `${error} Gave up after ${attempts} attempts.`);
            log("dead", { id: row.id, status: outcome.status, attempts });
          } else store.retryLater(row.id, attempts, at + backoff(attempts), outcome.status, error);
          continue;
        }
        case "blocked":
          store.note(
            row.id,
            outcome.status,
            `Tot refused the relay's destination or key (${outcome.status}).`,
          );
          store.setState("blocked", { status: outcome.status, at });
          log("blocked", { status: outcome.status, pending: store.status().pending });
          return;
        case "paused":
          store.note(row.id, outcome.status, "The routine is paused.");
          gateFor(limits.maxDelayMs, "paused");
          log("paused", { status: outcome.status });
          continue;
        case "busy":
          store.note(row.id, outcome.status, "Tot asked the relay to retry later.");
          if (outcome.retryAfterMs === undefined) setFailures(failures + 1);
          if (outcome.retryAfterMs === undefined) gateFor(backoff(failures), "backoff");
          else gateFor(outcome.retryAfterMs, "retry-after");
          log("busy", { status: outcome.status, retryAfterMs: outcome.retryAfterMs });
          continue;
        case "unreachable":
          store.note(row.id, outcome.status, outcome.reason);
          setFailures(failures + 1);
          gateFor(backoff(failures), "backoff");
          log("unreachable", { status: outcome.status, failures });
          continue;
      }
    }
  }
  function kick() {
    if (closed) return;
    if (running) {
      again = true;
      return;
    }
    running = pump()
      .catch((error: unknown) => {
        log("error", { message: error instanceof Error ? error.message : String(error) });
        if (!closed) schedule(Date.now() + limits.maxDelayMs);
      })
      .finally(() => {
        running = null;
        if (again && !closed) {
          again = false;
          kick();
        }
      });
  }
  /**
   * The host is reachable again: lift key holds, backoff and pause gates, and make items due now.
   * An unexpired explicit Retry-After stays, and the delivery in flight keeps its own outcome.
   */
  function wake() {
    const now = Date.now();
    store.setState("blocked", null);
    const gate = store.getState<Gate>("gate");
    const kept = gate?.kind === "retry-after" && gate.until > now ? gate : null;
    if (!kept) store.setState("gate", null);
    setFailures(0);
    store.wakeAll(now, activeId);
    kick();
    const status = store.status();
    return {
      pending: status.pending,
      blocked: status.blocked !== null,
      ...(kept ? { retryAt: new Date(kept.until).toISOString() } : {}),
    };
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/healthz" && req.method === "GET") return reply(res, 200, { ok: true });
    if (path === "/wake" && wakeDigest) {
      if (req.method !== "POST") return reply(res, 405, { error: "Use POST." });
      if (!bearer(req.headers.authorization, wakeDigest))
        return reply(res, 401, { error: "Invalid wake key." });
      return reply(res, 202, wake());
    }
    if (path !== "/hook") return reply(res, 404, { error: "Not found." });
    if (req.method !== "POST") return reply(res, 405, { error: "Use POST." });
    if (!bearer(req.headers.authorization, inboundDigest))
      return reply(res, 401, { error: "Invalid relay key." }, { connection: "close" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
      return reply(
        res,
        415,
        { error: "Send Content-Type: application/json." },
        { connection: "close" },
      );
    const raw = await readBody(req, limits.maxBodyBytes);
    if (raw === "aborted") return;
    if (raw === "too_large")
      return reply(
        res,
        413,
        { error: `Requests are limited to ${limits.maxBodyBytes} bytes.` },
        { connection: "close" },
      );
    let body: string;
    let input: unknown;
    try {
      body = utf8.decode(raw);
      input = JSON.parse(body);
    } catch {
      return reply(res, 400, { error: "Send a JSON object." });
    }
    if (!isRecord(input) || typeof input.id !== "string" || !input.id || input.id.length > ID_LIMIT)
      return reply(res, 400, { error: "Provide a stable event id for deduplication." });
    const now = Date.now();
    const result = store.accept(input.id, body, now, limits);
    if (result === "full")
      return reply(
        res,
        503,
        { error: "The relay backlog is full. Retry later." },
        { "retry-after": "60" },
      );
    if (result === "conflict")
      return reply(res, 409, {
        error: "This event id was already accepted with a different payload.",
      });
    if (result === "accepted") {
      log("accepted", { id: input.id });
      kick();
    }
    return reply(res, 202, { accepted: true, duplicate: result === "duplicate" });
  }

  const serverOptions = {
    maxHeaderSize: 8 * 1024,
    requestTimeout: 10_000,
    headersTimeout: 5_000,
    keepAliveTimeout: 5_000,
  };
  const listener = (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res).catch((error: unknown) => {
      log("error", { message: error instanceof Error ? error.message : String(error) });
      if (!res.headersSent) reply(res, 500, { error: "The relay could not store this request." });
      else res.destroy();
    });
  };
  const tls = config.listen.tls;
  const server = tls
    ? createHttpsServer(
        { ...serverOptions, cert: readFileSync(tls.cert), key: readFileSync(tls.key) },
        listener,
      )
    : createHttpServer(serverOptions, listener);
  server.maxHeadersCount = 50;
  server.maxConnections = 100;
  server.setTimeout(15_000, (socket) => socket.destroy());
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(config.listen.port, config.listen.host, () => {
      server.off("error", fail);
      done();
    });
  });
  const address = server.address() as AddressInfo;
  const host = address.family === "IPv6" ? `[${address.address}]` : address.address;
  const url = `${tls ? "https" : "http"}://${host}:${address.port}`;
  log("listening", { url, pending: store.status().pending });
  kick();

  return {
    url,
    status: () => store.status(),
    wake,
    async close() {
      closed = true;
      schedule(null);
      inflight.abort();
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      await running;
      store.close();
    },
  };
}

function cli(argv: string[]) {
  const [command, ...rest] = argv;
  if (command === "keygen") return console.log(randomBytes(32).toString("base64url"));
  const flag = rest.indexOf("--config");
  const path = flag >= 0 ? rest[flag + 1] : process.env.TOT_ROUTINE_RELAY_CONFIG;
  const args = rest.filter((_, index) => index !== flag && index !== flag + 1);
  if (!path || !["serve", "status", "requeue", "drop"].includes(command ?? "")) {
    console.error(
      "Usage: routine-webhook-relay.ts <serve|status|requeue|drop|keygen> --config <relay.json> [--all | <id>...]",
    );
    process.exitCode = 2;
    return;
  }
  const config = loadRelayConfig(isAbsolute(path) ? path : resolve(process.cwd(), path));
  const log: RelayLog = (event, fields) =>
    console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
  if (command === "serve") {
    void startRelay(config, log).then((relay) => {
      const stop = () => void relay.close().then(() => process.exit(0));
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return;
  }
  const store = new RelayStore(config.database);
  try {
    if (command === "status") return console.log(JSON.stringify(store.status(), null, 2));
    const ids = args.includes("--all")
      ? ("all" as const)
      : args.filter((arg) => !arg.startsWith("--"));
    if (ids !== "all" && ids.length === 0) throw new Error("Name dead-letter ids or pass --all.");
    const changed =
      command === "requeue"
        ? store.requeue(ids, Date.now(), config.limits.maxAgeMs)
        : store.drop(ids);
    console.log(
      command === "requeue"
        ? `Requeued ${changed} item(s). Send a wake or restart the relay to deliver them now.`
        : `Dropped ${changed} dead-letter item(s).`,
    );
  } finally {
    store.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    cli(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
