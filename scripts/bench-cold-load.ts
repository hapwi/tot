/**
 * Repeatable Focus Area 1 benchmark: Cold Load (app + companion host + backend startup to first usable screen).
 * Uses isolated temporary directories only; never touches live user data or running services.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Store } from "../src/store.ts";

const root = resolve(import.meta.dirname, "..");
const trials = Number(process.env.BENCH_TRIALS ?? 5);
const backendTrials = Number(process.env.BENCH_BACKEND_TRIALS ?? 3);

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    medianMs: Number(median(sorted).toFixed(2)),
    minMs: Number(sorted[0]!.toFixed(2)),
    maxMs: Number(sorted.at(-1)!.toFixed(2)),
  };
}

async function freePort(): Promise<number> {
  const s = createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const { port } = s.address() as { port: number };
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

function seedCompanion(dataDir: string) {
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
      text: `Synthetic step ${i}: ` + "detail ".repeat(16),
    })),
  );
  store.db.exec("BEGIN");
  for (let i = 0; i < 5000; i++) {
    insertMsg.run(
      `reply-${i}`,
      i % 2 ? "assistant" : "user",
      `Synthetic update ${i}: ` + "**Decision**. ".repeat(48),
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

const tempRoot = await mkdtemp(join(tmpdir(), "tot-bench-cold-load-"));
try {
  // 1. Companion host cold start -> first usable screen
  const hostResults: {
    listeningMs: number;
    identityMs: number;
    catalogMs: number;
    historyMs: number;
    nativeStateMs: number;
    firstUsableMs: number;
    nativeStateBytes: number;
    historyBytes: number;
  }[] = [];

  for (let t = 0; t < trials; t++) {
    const data = join(tempRoot, `host-${t}`, "data");
    const home = join(tempRoot, `host-${t}`, "home");
    await mkdir(home, { recursive: true });
    seedCompanion(data);
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const start = performance.now();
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
    host.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    try {
      const lines = createInterface({ input: host.stdout });
      const listeningMs = await Promise.race([
        (async () => {
          for await (const line of lines) {
            if (line === `Tot is ready at ${origin}`) return performance.now() - start;
          }
          throw new Error(`Host exited before listening: ${stderr}`);
        })(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Host readiness timed out: ${stderr}`)), 15_000).unref(),
        ),
      ]);

      const read = async (path: string) => {
        const at = performance.now();
        const res = await fetch(origin + path, {
          headers: { origin, "accept-encoding": "gzip" },
          signal: AbortSignal.timeout(10_000),
        });
        assert.equal(res.status, 200, `${path} returned ${res.status}`);
        const text = await res.text();
        return { json: JSON.parse(text), bytes: Buffer.byteLength(text), ms: performance.now() - at };
      };

      const identity = await read("/api/machines?identity=1");
      assert.equal(typeof identity.json.instanceId, "string");
      const [catalog, history, nativeState] = await Promise.all([
        read("/api/act-as"),
        read("/api/messages?limit=50&view=native"),
        read("/api/state?native=1"),
      ]);
      const firstUsableMs = performance.now() - start;
      assert.equal(catalog.json.latestReplyId, "reply-4999");
      assert.equal(history.json.messages.length, 50);
      assert.equal(history.json.messages.at(-1).id, "reply-4999");
      assert.ok(Array.isArray(nativeState.json.work));

      hostResults.push({
        listeningMs,
        identityMs: identity.ms,
        catalogMs: catalog.ms,
        historyMs: history.ms,
        nativeStateMs: nativeState.ms,
        firstUsableMs,
        nativeStateBytes: nativeState.bytes,
        historyBytes: history.bytes,
      });
    } finally {
      host.kill("SIGTERM");
      await Promise.race([finished, new Promise((r) => setTimeout(r, 2000))]);
      if (host.exitCode === null) host.kill("SIGKILL");
    }
  }

  // 2. Backend server cold boot (isolated base-dir)
  const backendBootSamples: number[] = [];
  for (let t = 0; t < backendTrials; t++) {
    const runtime = join(tempRoot, `backend-${t}`);
    const home = join(runtime, "home");
    await mkdir(home, { recursive: true });
    const port = await freePort();
    const start = performance.now();
    const child = spawn(
      process.execPath,
      [
        join(root, "backend/apps/server/src/bin.ts"),
        "serve",
        "--port",
        String(port),
        "--host",
        "127.0.0.1",
        "--base-dir",
        runtime,
        "--no-browser",
      ],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          XDG_DATA_HOME: join(home, "data"),
          XDG_CONFIG_HOME: join(home, "config"),
          XDG_CACHE_HOME: join(home, "cache"),
          XDG_RUNTIME_DIR: home,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const finished = once(child, "exit");
    let log = "";
    child.stdout.on("data", (d) => (log += String(d)));
    child.stderr.on("data", (d) => (log += String(d)));
    try {
      let bootedMs = 0;
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`Backend exited ${child.exitCode}: ${log}`);
        try {
          const res = await fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`, {
            signal: AbortSignal.timeout(500),
          });
          if (res.status === 200) {
            await res.json();
            bootedMs = performance.now() - start;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.ok(bootedMs > 0, `Backend did not boot in time: ${log}`);
      backendBootSamples.push(bootedMs);
    } finally {
      child.kill("SIGTERM");
      await Promise.race([finished, new Promise((r) => setTimeout(r, 2000))]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }

  const report = {
    area: "cold-load",
    trials,
    backendTrials,
    companionHost: {
      listening: stats(hostResults.map((r) => r.listeningMs)),
      identity: stats(hostResults.map((r) => r.identityMs)),
      catalog: stats(hostResults.map((r) => r.catalogMs)),
      history: stats(hostResults.map((r) => r.historyMs)),
      nativeState: stats(hostResults.map((r) => r.nativeStateMs)),
      firstUsable: stats(hostResults.map((r) => r.firstUsableMs)),
      nativeStateBytes: hostResults[0]!.nativeStateBytes,
      historyBytes: hostResults[0]!.historyBytes,
    },
    backendServer: {
      bootToReady: stats(backendBootSamples),
    },
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
