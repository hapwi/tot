import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import {
  parseRelayConfig,
  parseRetryAfter,
  startRelay,
  type Relay,
} from "../scripts/routine-webhook-relay.ts";

const inboundKey = "inbound-key-0123456789abcdefghijklmnop";
const wakeKey = "wake-key-0123456789abcdefghijklmnopqrstu";
const upstreamKey = "tot-routine-key-0123456789";

type Seen = { at: number; answeredAt?: number; authorization?: string; body: string };
type Reply = { status: number; headers?: Record<string, string>; delayMs?: number };

/** A stand-in Tot routine endpoint that answers from a script, then 202. */
function fakeTot(replies: Reply[] = []) {
  const seen: Seen[] = [];
  const load = { active: 0, max: 0 };
  const server = createServer((req, res) => {
    load.max = Math.max(load.max, ++load.active);
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const entry: Seen = { at: Date.now(), authorization: req.headers.authorization, body };
      seen.push(entry);
      const next = replies.shift() ?? { status: 202 };
      setTimeout(() => {
        load.active--;
        entry.answeredAt = Date.now();
        res.writeHead(next.status, { "content-type": "application/json", ...next.headers });
        res.end("{}");
      }, next.delayMs ?? 0);
    });
  });
  return { seen, load, server };
}
const listen = (server: Server, port = 0) =>
  new Promise<number>((done) =>
    server.listen(port, "127.0.0.1", () => done((server.address() as AddressInfo).port)),
  );
const shut = (server: Server) => new Promise<void>((done) => server.close(() => done()));
async function freePort() {
  const probe = createServer();
  const port = await listen(probe);
  await shut(probe);
  return port;
}
async function until(check: () => boolean, label: string, ms = 5_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 20));
  }
}
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

function setup(
  t: { after: (fn: () => unknown) => void },
  port: number,
  limits: Record<string, number> = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "tot-routine-relay-"));
  const relays: Relay[] = [];
  t.after(async () => {
    for (const relay of relays) await relay.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });
  const config = parseRelayConfig(
    {
      listen: { port: 0 },
      inboundKey,
      wakeKey,
      upstream: {
        url: `http://127.0.0.1:${port}/hooks/routines/routine-1`,
        key: upstreamKey,
        timeoutMs: 1_000,
      },
      limits: { minDelayMs: 40, maxDelayMs: 200, ...limits },
    },
    dir,
  );
  return {
    async start() {
      const relay = await startRelay(config);
      relays.push(relay);
      return relay;
    },
  };
}
async function post(relay: Relay, path: string, body: unknown, key = inboundKey) {
  const response = await fetch(`${relay.url}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

test("relay stores an event before acknowledging and delivers it after Tot and the relay restart", async (t) => {
  const port = await freePort();
  const relays = setup(t, port);
  const event = { id: "build-41", repository: "owner/repo", data: { message: "Build failed" } };

  const offline = await relays.start();
  assert.equal(
    (await post(offline, "/hook", event, "wrong-key-0123456789abcdefghijklmn")).status,
    401,
  );
  assert.deepEqual(await post(offline, "/hook", event), {
    status: 202,
    json: { accepted: true, duplicate: false },
  });
  await until(
    () => offline.status().oldestPendingAt !== null && offline.status().gate !== null,
    "a failed attempt",
  );
  assert.equal(offline.status().pending, 1);
  await offline.close();

  const tot = fakeTot();
  await listen(tot.server, port);
  t.after(() => shut(tot.server));
  const restarted = await relays.start();
  await until(() => restarted.status().delivered === 1, "delivery after restart");
  assert.equal(tot.seen.length, 1);
  assert.equal(tot.seen[0].authorization, `Bearer ${upstreamKey}`);
  assert.deepEqual(JSON.parse(tot.seen[0].body), event);

  assert.deepEqual(await post(restarted, "/hook", event), {
    status: 202,
    json: { accepted: true, duplicate: true },
  });
  assert.equal((await post(restarted, "/hook", { ...event, data: "changed" })).status, 409);
  await pause(250);
  assert.equal(tot.seen.length, 1, "a duplicate id is never forwarded again");
  assert.equal(restarted.status().pending, 0);
});

test("parseRetryAfter keeps Tot's long waits instead of clamping them to the timer", () => {
  const now = Date.parse("2026-11-19T12:00:00Z");
  assert.equal(parseRetryAfter("86400", now), 86_400_000);
  assert.equal(parseRetryAfter("Fri, 20 Nov 2026 13:00:00 GMT", now), 25 * 3_600_000);
  assert.equal(parseRetryAfter("0", now), 1_000);
  assert.equal(parseRetryAfter("soon", now), undefined);
});

test("relay honors Retry-After through a wake without holding new events behind the wait", async (t) => {
  const tot = fakeTot([{ status: 429, headers: { "retry-after": "1" }, delayMs: 200 }]);
  const port = await listen(tot.server);
  t.after(() => shut(tot.server));
  const relay = await setup(t, port, { maxReceipts: 1 }).start();

  assert.equal((await post(relay, "/hook", { id: "first" })).status, 202);
  await until(() => tot.seen.length === 1, "the first attempt");
  assert.equal((await post(relay, "/wake", {}, wakeKey)).status, 202, "a wake during the attempt");
  await until(() => tot.seen[0].answeredAt !== undefined, "the 429 answer");

  const startedAt = Date.now();
  assert.equal((await post(relay, "/hook", { id: "second" })).status, 202);
  assert.ok(Date.now() - startedAt < 500, "intake answers while delivery waits");
  const woken = await post(relay, "/wake", {}, wakeKey);
  assert.equal(woken.status, 202);
  assert.equal(typeof woken.json.retryAt, "string", "a wake keeps Tot's explicit Retry-After");
  assert.equal(relay.status().gate?.kind, "retry-after");

  await until(
    () => tot.seen.length === 3 && relay.status().pending === 0,
    "both deliveries",
    4_000,
  );
  assert.deepEqual(
    tot.seen.map((seen) => JSON.parse(seen.body).id),
    ["first", "first", "second"],
  );
  assert.equal(tot.load.max, 1, "a wake never starts a second request beside the active one");
  assert.ok(tot.seen[1].at - tot.seen[0].answeredAt! >= 950, "the retry waits for Retry-After");
  assert.deepEqual(
    { delivered: relay.status().delivered, backlogBytes: relay.status().backlogBytes },
    { delivered: 1, backlogBytes: 0 },
    "delivered bodies are discarded and receipts are capped",
  );
});

test("relay holds items on a key error until woken and keeps refused items as dead letters", async (t) => {
  const tot = fakeTot([
    { status: 401 },
    { status: 202 },
    { status: 400 },
    { status: 500 },
    { status: 500 },
  ]);
  const port = await listen(tot.server);
  t.after(() => shut(tot.server));
  const relay = await setup(t, port, { maxAttempts: 2 }).start();

  await post(relay, "/hook", { id: "held" });
  await until(() => relay.status().blocked !== null, "the key error");
  await pause(300);
  assert.equal(tot.seen.length, 1, "a key error stops retries");
  assert.equal(relay.status().pending, 1);
  assert.equal(relay.status().blocked?.status, 401);

  assert.equal((await post(relay, "/wake", {}, inboundKey)).status, 401);
  assert.deepEqual(await post(relay, "/wake", {}, wakeKey), {
    status: 202,
    json: { pending: 1, blocked: false },
  });
  await until(() => relay.status().delivered === 1, "delivery after wake");

  await post(relay, "/hook", { id: "malformed-for-tot" });
  await post(relay, "/hook", { id: "keeps-failing" });
  await until(() => relay.status().dead === 2, "two dead letters");
  const dead = relay.status().deadItems.map(({ id, lastStatus }) => ({ id, lastStatus }));
  assert.deepEqual(dead, [
    { id: "malformed-for-tot", lastStatus: 400 },
    { id: "keeps-failing", lastStatus: 500 },
  ]);
  assert.equal(tot.seen.length, 5);
  assert.equal(relay.status().pending, 0);
});
