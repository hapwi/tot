/**
 * Repeatable Focus Area 3 benchmark: Threads (opening, switching, streaming, scrolling long threads,
 * backend SQLite projection & replay, companion projection & SSE delivery).
 * Uses isolated temporary directories only; never touches live user data or running services.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { Store } from "../src/store.ts";
import { StateProjector, nativeStateView } from "../src/state-feed.ts";
import { ThreadUpdates } from "../src/chat/thread-updates.ts";
import { readThreadWindow } from "../src/thread-window.ts";
import type { ChatThreadEvent } from "../src/chat/contracts.ts";

const root = resolve(import.meta.dirname, "..");

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    medianMs: Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(3)),
    p95Ms: Number(sorted[Math.floor(sorted.length * 0.95)]!.toFixed(3)),
    minMs: Number(sorted[0]!.toFixed(3)),
    maxMs: Number(sorted.at(-1)!.toFixed(3)),
  };
}

// Part A: Backend SQLite ProjectionStore & replay
const backendRaw = execFileSync(
  process.execPath,
  [join(root, "backend/apps/server/bench-threads.ts")],
  { cwd: join(root, "backend/apps/server"), encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
);
const jsonLine = backendRaw.split("\n").find((l) => l.startsWith("__BENCH_JSON__"));
assert.ok(jsonLine, "backend benchmark did not emit JSON");
const backendBench = JSON.parse(jsonLine.slice("__BENCH_JSON__".length));

// Part B: Companion StateProjector & Streaming ThreadUpdates SSE
const tempRoot = await mkdtemp(join(tmpdir(), "tot-bench-threads-"));
try {
  const compDir = join(tempRoot, "companion");
  const compStore = new Store(compDir);
  try {
    const insertMsg = compStore.db.prepare(
      "INSERT INTO messages (id, project_id, role, text, created_at) VALUES (?, '__workspace__', ?, ?, ?)",
    );
    const insertWork = compStore.db.prepare(
      "INSERT INTO work (id, project_id, coordinator_id, request, prompt, status, thread_id, run_id, message_id, credential_id, result, error, activity, created_at, updated_at) VALUES (?, '__workspace__', 'tot', ?, '', 'done', ?, ?, ?, NULL, ?, NULL, ?, ?, ?)",
    );
    const activity = JSON.stringify(
      Array.from({ length: 40 }, (_, i) => ({
        at: "2026-10-20T00:00:00.000Z",
        kind: "progress",
        text: `Activity ${i}: ` + "step details ".repeat(12),
      })),
    );
    compStore.db.exec("BEGIN");
    for (let i = 0; i < 5000; i++) {
      insertMsg.run(
        `msg-${i}`,
        i % 2 ? "assistant" : "user",
        `Message ${i}: ` + "**Status** updated. ".repeat(32),
        new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
      );
      if (i % 4 === 0) compStore.set(`message-source:msg-${i}`, { runId: `run-${i}` });
    }
    for (let i = 0; i < 150; i++) {
      const at = new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
      insertWork.run(
        `work-${i}`,
        `Assignment ${i}`,
        `thread-${i}`,
        `run-${i}`,
        `msg-${i * 2}`,
        `Result ${i}`,
        activity,
        at,
        at,
      );
      compStore.set(`work-kind:work-${i}`, "assignment");
      compStore.set(`workers:work-${i}`, [{ threadId: `thread-${i}`, runId: `run-${i}`, status: "completed" }]);
    }
    compStore.db.exec("COMMIT");

    const projector = new StateProjector({ store: compStore } as never);
    const msgPageSamples: number[] = [];
    for (let i = 0; i < 45; i++) {
      const t0 = performance.now();
      const page = projector.messages(50);
      const dt = performance.now() - t0;
      assert.equal(page.messages.length, 50);
      if (i >= 5) msgPageSamples.push(dt);
    }

    const workProjSamples: number[] = [];
    let nativeWorkGzipBytes = 0;
    for (let i = 0; i < 25; i++) {
      // Force fresh projection (uncached) on each sample by toggling a setting key or measuring cold read
      const freshProjector = new StateProjector({ store: compStore } as never);
      const t0 = performance.now();
      const { work } = freshProjector.read(["work"]) as { work: { id: string; kind?: string; threadActivity?: unknown[] }[] };
      const native = nativeStateView({ rev: 1, work });
      const json = JSON.stringify(native);
      const gz = gzipSync(json);
      const dt = performance.now() - t0;
      assert.equal(native.work.length, 150);
      nativeWorkGzipBytes = gz.length;
      if (i >= 5) workProjSamples.push(dt);
    }

    // Streaming burst through ThreadUpdates SSE (200 token deltas on a 60-item thread)
    const rows = Array.from({ length: 60 }, (_, position) => ({
      id: `reply-${position}`,
      itemId: `reply-${position}`,
      role: "assistant",
      position,
      text: "x".repeat(512),
    }));
    let emit!: (item: ChatThreadEvent) => void;
    let windowReads = 0;
    const feed = new ThreadUpdates({
      request: (_method, _payload, options) => {
        emit = options?.onItem as typeof emit;
        queueMicrotask(() =>
          emit({
            kind: "snapshot",
            snapshotSequence: rows.length,
            projection: { thread: { id: "stream-thread" } },
          } as ChatThreadEvent),
        );
        return new Promise<never>((_, reject) => {
          options?.signal?.addEventListener("abort", () => reject(options.signal?.reason));
        });
      },
    });
    const loadPage = async () => {
      windowReads++;
      return readThreadWindow(
        {
          connection: () => ({ owner: "tot" }),
          call: () => ({
            thread: { threadId: "stream-thread", itemCount: rows.length },
            items: rows.slice(-50).map((r) => ({ ...r })),
            nextPosition: rows.at(-1)!.position,
            hasMore: true,
          }),
        } as never,
        "stream-thread",
        { recent: true },
      );
    };
    const sseServer = createServer((req, res) => {
      feed.open("fixture", "stream-thread", {
        response: res,
        authorized: () => true,
        content: { load: loadPage, compact: true },
      });
    });
    sseServer.listen(0, "127.0.0.1");
    await once(sseServer, "listening");
    const ssePort = (sseServer.address() as { port: number }).port;
    let streamBurstMs = 0;
    let streamBurstFrames = 0;
    let streamBurstBytes = 0;
    let streamBurstReads = 0;
    try {
      const res = await fetch(`http://127.0.0.1:${ssePort}/stream`);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const nextFrame = async () => {
        while (!buf.includes("\n\n")) {
          const chunk = await reader.read();
          assert.ok(!chunk.done);
          buf += decoder.decode(chunk.value, { stream: true });
        }
        const idx = buf.indexOf("\n\n");
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        return frame;
      };
      await nextFrame(); // initial snapshot
      const readsBefore = windowReads;
      const streamingRow = {
        id: "reply-60",
        itemId: "reply-60",
        role: "assistant",
        position: 60,
        text: "",
      };
      rows.push(streamingRow);
      const tBurst = performance.now();
      let lastFrame = "";
      const readerDone = Promise.race([
        (async () => {
          while (true) {
            const frame = await nextFrame();
            lastFrame = frame;
            streamBurstFrames++;
            streamBurstBytes += Buffer.byteLength(frame);
            if (frame.includes("delta-199")) break;
          }
        })(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`SSE burst timed out; frames=${streamBurstFrames} last=${lastFrame.slice(0, 300)}`)), 5000).unref(),
        ),
      ]);
      for (let d = 0; d < 200; d++) {
        streamingRow.text += `delta-${d} `;
        emit({ kind: "event", sequence: 61 + d, event: { type: "message.updated", payload: {} } });
        if (d % 20 === 19) await new Promise((r) => setTimeout(r, 5));
      }
      await readerDone;
      streamBurstMs = performance.now() - tBurst;
      streamBurstReads = windowReads - readsBefore;
      await reader.cancel();
    } finally {
      feed.close();
      sseServer.closeAllConnections();
      await new Promise<void>((r) => sseServer.close(() => r()));
    }

    const report = {
      area: "threads",
      backend: backendBench,
      companion: {
        messagesPage50From5000: stats(msgPageSamples),
        workProjectionNativeGzip150: stats(workProjSamples),
        nativeWorkGzipBytes,
        sseStreamBurst200: {
          elapsedMs: Number(streamBurstMs.toFixed(2)),
          frames: streamBurstFrames,
          wireBytes: streamBurstBytes,
          windowReads: streamBurstReads,
        },
      },
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    compStore.close();
  }
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
