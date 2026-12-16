/**
 * Repeatable Focus Area 2 benchmark: Host & paired-device connect and reconnect (loopback + Tailscale profiles).
 * Uses isolated temporary directories and real sockets + a real TCP latency/bandwidth shaper.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { connect as tcpConnect, createServer as createTcpServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { Store } from "../src/store.ts";

const root = resolve(import.meta.dirname, "..");
const runs = Number(process.env.BENCH_RUNS ?? 5);

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    medianMs: Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(2)),
    minMs: Number(sorted[0]!.toFixed(2)),
    maxMs: Number(sorted.at(-1)!.toFixed(2)),
  };
}

async function freePort(): Promise<number> {
  const s = createTcpServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const { port } = s.address() as { port: number };
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

function seedFixture(dataDir: string) {
  const store = new Store(dataDir);
  store.set("preferences", { hapstack: false });
  const insertMsg = store.db.prepare(
    "INSERT INTO messages (id, project_id, role, text, created_at) VALUES (?, 'synthetic', ?, ?, ?)",
  );
  const insertWork = store.db.prepare(
    "INSERT INTO work (id, project_id, coordinator_id, request, prompt, status, thread_id, run_id, message_id, credential_id, result, error, activity, created_at, updated_at) VALUES (?, '__workspace__', 'tot', ?, '', 'done', ?, ?, ?, NULL, ?, NULL, ?, ?, ?)",
  );
  const activity = JSON.stringify(
    Array.from({ length: 40 }, (_, i) => ({
      at: "2026-10-20T00:00:00.000Z",
      kind: "progress",
      text: `Step ${i}: ` + "detail ".repeat(12),
    })),
  );
  store.db.exec("BEGIN");
  for (let i = 0; i < 5000; i++) {
    insertMsg.run(
      `reply-${i}`,
      i % 2 ? "assistant" : "user",
      `Synthetic update ${i}: ` + "**Decision**. ".repeat(40),
      new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
    );
  }
  for (let i = 0; i < 150; i++) {
    const at = new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
    insertWork.run(
      `work-${i}`,
      `Synthetic assignment ${i}`,
      `thread-${i}`,
      `run-${i}`,
      `reply-${i * 2}`,
      `Completed assignment ${i}`,
      activity,
      at,
      at,
    );
    store.set(`work-kind:work-${i}`, "assignment");
  }
  store.db.exec("COMMIT");
  store.close();
}

async function createShaper(targetPort: number, oneWayMs: number, bytesPerSec: number) {
  const sockets = new Set<Socket>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const server = createTcpServer((client) => {
    const peer = tcpConnect(targetPort, "127.0.0.1");
    sockets.add(client);
    sockets.add(peer);
    for (const [src, dst] of [
      [client, peer],
      [peer, client],
    ] as const) {
      let next = 0;
      src.on("data", (data: Buffer | string) => {
        const buf = typeof data === "string" ? Buffer.from(data) : data;
        if (!oneWayMs && !bytesPerSec) {
          if (!dst.destroyed) dst.write(buf);
          return;
        }
        for (let off = 0; off < buf.length; off += 1400) {
          const chunk = buf.subarray(off, off + 1400);
          const now = performance.now();
          next =
            Math.max(next, now + oneWayMs) +
            (bytesPerSec > 0 ? (chunk.length * 1000) / bytesPerSec : 0);
          const delay = Math.max(0, next - now);
          const timer = setTimeout(() => {
            timers.delete(timer);
            if (!dst.destroyed) dst.write(chunk);
          }, delay);
          timers.add(timer);
        }
      });
      src.on("end", () => {
        const delay = Math.max(0, next - performance.now()) + 1;
        const timer = setTimeout(() => {
          timers.delete(timer);
          if (!dst.destroyed) dst.end();
        }, delay);
        timers.add(timer);
      });
      src.on("error", () => {
        if (!dst.destroyed) dst.destroy();
      });
      src.on("close", (hadError) => {
        sockets.delete(src);
        if (hadError && !dst.destroyed) dst.destroy();
      });
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  return {
    port,
    close: async () => {
      for (const t of timers) clearTimeout(t);
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

function getJson(
  port: number,
  hostOrigin: string,
  path: string,
  headers: Record<string, string> = {},
  keepAliveAgent?: import("node:http").Agent,
) {
  return new Promise<{
    status: number;
    etag: string | undefined;
    json: any;
    wireBytes: number;
    rawBytes: number;
    ms: number;
  }>((resolveReq, rejectReq) => {
    const start = performance.now();
    const hostHeader = new URL(hostOrigin).host;
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: "GET",
        agent: keepAliveAgent ?? false,
        headers: {
          host: hostHeader,
          origin: hostOrigin,
          accept: "application/json",
          "accept-encoding": "gzip",
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("error", rejectReq);
        res.on("end", () => {
          const encoded = Buffer.concat(chunks);
          const enc = res.headers["content-encoding"];
          const decoded =
            encoded.length === 0
              ? encoded
              : enc === "br"
                ? brotliDecompressSync(encoded)
                : enc === "gzip"
                  ? gunzipSync(encoded)
                  : encoded;
          resolveReq({
            status: res.statusCode ?? 0,
            etag: typeof res.headers.etag === "string" ? res.headers.etag : undefined,
            json: decoded.length ? JSON.parse(decoded.toString("utf8")) : null,
            wireBytes: encoded.length,
            rawBytes: decoded.length,
            ms: performance.now() - start,
          });
        });
      },
    );
    req.on("error", rejectReq);
    req.end();
  });
}

function openSseFirstEvent(
  port: number,
  hostOrigin: string,
  path: string,
  headers: Record<string, string> = {},
) {
  return new Promise<{ event: string; ms: number; bytes: number }>((resolveSse, rejectSse) => {
    const start = performance.now();
    const hostHeader = new URL(hostOrigin).host;
    let buf = "";
    let settled = false;
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: "GET",
        agent: false,
        headers: {
          host: hostHeader,
          origin: hostOrigin,
          accept: "text/event-stream",
          ...headers,
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          req.destroy();
          rejectSse(new Error(`SSE ${path} status ${res.statusCode}`));
          return;
        }
        res.on("data", (chunk: Buffer) => {
          if (settled) return;
          buf += chunk.toString("utf8");
          const sep = buf.indexOf("\n\n");
          if (sep !== -1) {
            settled = true;
            const frame = buf.slice(0, sep);
            res.destroy();
            req.destroy();
            resolveSse({
              event: frame,
              ms: performance.now() - start,
              bytes: Buffer.byteLength(frame),
            });
          }
        });
        res.on("error", (err) => {
          if (!settled) rejectSse(err);
        });
      },
    );
    req.on("error", (err) => {
      if (!settled) rejectSse(err);
    });
    req.end();
  });
}

const tempRoot = await mkdtemp(join(tmpdir(), "tot-bench-connect-"));
try {
  const data = join(tempRoot, "data");
  const home = join(tempRoot, "home");
  await mkdir(home, { recursive: true });
  seedFixture(data);

  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const host = spawn(process.execPath, ["src/server.ts"], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      XDG_DATA_HOME: join(home, "data"),
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_CACHE_HOME: join(home, "cache"),
      XDG_RUNTIME_DIR: home,
      TOT_PORT: String(port),
      TOT_DATA_DIR: data,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const finished = once(host, "exit");
  let stderr = "";
  host.stderr.on("data", (c) => (stderr += String(c)));
  try {
    const lines = createInterface({ input: host.stdout });
    await Promise.race([
      (async () => {
        for await (const line of lines) if (line === `Tot is ready at ${origin}`) return;
        throw new Error(`Host exited: ${stderr}`);
      })(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Timeout waiting for host: ${stderr}`)), 15_000).unref(),
      ),
    ]);

    const profiles = [
      { name: "loopback", oneWayMs: 0, bytesPerSec: 0 },
      { name: "tailscale-typical", oneWayMs: 30, bytesPerSec: 1_250_000 }, // 60ms RTT, 10 Mbps
      { name: "tailscale-relay", oneWayMs: 100, bytesPerSec: 50_000 }, // 200ms RTT, 400 kbps
    ] as const;

    const results: Record<string, unknown> = {};

    // Let async post-listen host warmup (e.g. source identity digest) settle before steady-state connect trials.
    await new Promise((r) => setTimeout(r, 250));

    for (const profile of profiles) {
      const shaper =
        profile.oneWayMs || profile.bytesPerSec
          ? await createShaper(port, profile.oneWayMs, profile.bytesPerSec)
          : null;
      const targetPort = shaper ? shaper.port : port;
      try {
        const coldSamples: number[] = [];
        const coldBrSamples: number[] = [];
        const pairedConnectSamples: number[] = [];
        const reconnectQuietSamples: number[] = [];
        const reconnectFullSamples: number[] = [];
        const reconnectEtag304Samples: number[] = [];
        let wireBytes = {
          machines: 0,
          actAs: 0,
          messages: 0,
          nativeState: 0,
          nativeStateBr: 0,
          nativeStateRaw: 0,
          sseEvent: 0,
        };

        const sampleCount = profile.name === "tailscale-relay" ? Math.min(runs, 3) : runs;
        for (let r = 0; r < sampleCount; r++) {
          // A. Local / paired cold connect:
          // Current paired Rune client does synchronous verify_paired (/api/machines) THEN opens window
          // and fetches /api/act-as + /api/messages + SSE /api/events?chatUpdates=1&live=1
          const tPaired = performance.now();
          const machines = await getJson(targetPort, origin, "/api/machines");
          assert.equal(machines.status, 200);
          const [actAs, messages, sse] = await Promise.all([
            getJson(targetPort, origin, "/api/act-as"),
            getJson(targetPort, origin, "/api/messages?limit=50&view=native"),
            openSseFirstEvent(targetPort, origin, "/api/events?chatUpdates=1&live=1"),
          ]);
          const pairedMs = performance.now() - tPaired;
          assert.equal(actAs.status, 200);
          assert.equal(messages.status, 200);
          pairedConnectSamples.push(pairedMs);

          // B. Native web / PWA cold connect: /api/state?native=1 + SSE /api/events?native=1
          const tCold = performance.now();
          const [nativeState, nativeSse] = await Promise.all([
            getJson(targetPort, origin, "/api/state?native=1"),
            openSseFirstEvent(targetPort, origin, "/api/events?native=1"),
          ]);
          const coldMs = performance.now() - tCold;
          assert.equal(nativeState.status, 200);
          const rev = Number(nativeState.json?.rev ?? 0);
          coldSamples.push(coldMs);

          // B2. Native web / PWA cold connect with Brotli (accept-encoding: br, gzip)
          const tColdBr = performance.now();
          const [nativeStateBr, nativeSseBr] = await Promise.all([
            getJson(targetPort, origin, "/api/state?native=1", { "accept-encoding": "br, gzip" }),
            openSseFirstEvent(targetPort, origin, "/api/events?native=1"),
          ]);
          coldBrSamples.push(performance.now() - tColdBr);
          assert.equal(nativeStateBr.status, 200);
          assert.ok(nativeSseBr.bytes > 0);

          // C. Reconnect quiet (with valid lastEventId / afterRev -> delta or empty catchup)
          const tQuiet = performance.now();
          const quietSse = await openSseFirstEvent(
            targetPort,
            origin,
            `/api/events?native=1&afterRev=${rev}`,
            { "last-event-id": String(rev) },
          );
          reconnectQuietSamples.push(performance.now() - tQuiet);
          assert.ok(quietSse.bytes > 0);

          // D. Reconnect full resync (stale cursor -> /api/state?native=1 + /api/act-as + /api/messages)
          const tFull = performance.now();
          const [s2, a2, m2] = await Promise.all([
            getJson(targetPort, origin, "/api/state?native=1"),
            getJson(targetPort, origin, "/api/act-as"),
            getJson(targetPort, origin, "/api/messages?limit=50&view=native"),
          ]);
          reconnectFullSamples.push(performance.now() - tFull);
          assert.equal(s2.status, 200);
          assert.equal(a2.status, 200);
          assert.equal(m2.status, 200);

          // E. Conditional reconnect using ETag / If-None-Match -> 304 Not Modified
          const stateEtag = s2.etag ?? nativeState.etag;
          assert.ok(stateEtag, "expected /api/state ETag");
          const tEtag = performance.now();
          const s304 = await getJson(targetPort, origin, "/api/state?native=1", {
            "if-none-match": stateEtag,
          });
          reconnectEtag304Samples.push(performance.now() - tEtag);
          assert.equal(
            s304.status,
            304,
            `expected 304 on ${profile.name} r=${r} (sent=${stateEtag}, got=${s304.etag})`,
          );
          assert.equal(s304.wireBytes, 0);

          wireBytes = {
            machines: machines.wireBytes,
            actAs: actAs.wireBytes,
            messages: messages.wireBytes,
            nativeState: nativeState.wireBytes,
            nativeStateBr: nativeStateBr.wireBytes,
            nativeStateRaw: nativeState.rawBytes,
            sseEvent: sse.bytes + nativeSse.bytes,
          };
        }

        results[profile.name] = {
          oneWayMs: profile.oneWayMs,
          bytesPerSec: profile.bytesPerSec,
          pairedConnect: stats(pairedConnectSamples),
          nativeStateConnect: stats(coldSamples),
          nativeStateConnectBr: stats(coldBrSamples),
          reconnectQuiet: stats(reconnectQuietSamples),
          reconnectFull: stats(reconnectFullSamples),
          reconnectEtag304: stats(reconnectEtag304Samples),
          wireBytes,
        };
      } finally {
        if (shaper) await shaper.close();
      }
    }

    console.log(JSON.stringify({ area: "connect", runs, profiles: results }, null, 2));
  } finally {
    host.kill("SIGTERM");
    await Promise.race([finished, new Promise((r) => setTimeout(r, 2000))]);
    if (host.exitCode === null) host.kill("SIGKILL");
  }
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
