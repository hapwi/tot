import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect, createServer as tcpServer, type Socket } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import type { ChatThreadEvent } from "../src/chat/contracts.ts";
import { ThreadUpdates } from "../src/chat/thread-updates.ts";
import { readThreadWindow } from "../src/thread-window.ts";
import { nativeProjection } from "../test/fixtures/native-projection.ts";

const arms = ["invalidation", "content", "compact", "delta-floor"] as const;
type Arm = (typeof arms)[number];
const count = Number(process.env.TOT_DELIVERY_SAMPLES ?? 35);
const size = Number(process.env.TOT_DELIVERY_TEXT_BYTES ?? 512);
const initialSize = Number(process.env.TOT_DELIVERY_HISTORY_TEXT_BYTES ?? size);
assert.ok(Number.isSafeInteger(count) && count >= 7 && Number.isSafeInteger(size) && size > 0);
assert.ok(Number.isSafeInteger(initialSize) && initialSize > 0);
const threadId = "fixture";
const row = (position: number, bytes = size) => ({ id: `reply-${position}`, itemId: `reply-${position}`, role: "assistant", position, text: "x".repeat(bytes) });
const checkerPath = process.env.TOT_DELIVERY_T3_STATE;
const checker = checkerPath ? await import(pathToFileURL(resolve(checkerPath)).href) : null;
const timestamp = "2026-10-20T00:00:00Z";
const checkerMessage = (message: ReturnType<typeof row>) => ({ ...message, threadId, runId: null,
  nodeId: null, attachments: [], streaming: false, createdAt: timestamp, updatedAt: timestamp });
const chunk = (body: unknown) => JSON.stringify({ _tag: "Chunk", requestId: "1", values: [body] });
const rows = Array.from({ length: 60 }, (_, position) => row(position, initialSize));
const timers = new Set<ReturnType<typeof setTimeout>>();
const channels = new Set<Socket>();
let emit!: (item: ChatThreadEvent) => void;
let historyReads = 0;
let projectionMs = 0;
const feed = new ThreadUpdates({
  request: (_method, _payload, options) => {
    emit = options?.onItem as typeof emit;
    queueMicrotask(() => emit({ kind: "snapshot", snapshotSequence: rows.length,
      projection: { thread: { id: threadId } } } as ChatThreadEvent));
    return new Promise<never>((_, reject) => {
      options?.signal?.addEventListener("abort", () => reject(options.signal?.reason));
    });
  },
});
const snapshot = async () => {
  const start = performance.now();
  historyReads++;
  const page = await readThreadWindow({
    connection: () => ({ owner: "tot" }),
    call: () => ({ thread: { threadId, itemCount: rows.length }, items: rows.slice(-50),
      nextPosition: rows.at(-1)!.position, hasMore: true }),
  } as never, threadId, { recent: true });
  projectionMs += performance.now() - start;
  return page;
};
const host = createServer(async (req, res) => {
  if (req.url === "/recent") {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(await snapshot()));
    return;
  }
  if (req.url !== "/content" && req.url !== "/invalidation" && req.url !== "/compact") {
    res.writeHead(404).end();
    return;
  }
  assert.ok(feed.open("fixture", threadId, {
    response: res,
    authorized: () => true,
    ...(req.url !== "/invalidation" ? { content: { load: snapshot, compact: req.url === "/compact" } } : {}),
  }));
});
// The proxy may still be draining a shaped response after the origin has written its last byte.
host.keepAliveTimeout = 30_000;
const ws = new WebSocketServer({ server: host, path: "/delta-floor" });
ws.on("connection", (peer) => {
  if (!checker) { peer.send(JSON.stringify({ rows: rows.slice(-50) })); return; }
  const projection = nativeProjection();
  peer.send(chunk({ kind: "snapshot", snapshotSequence: rows.length, projection: {
    ...projection, thread: { ...projection.thread, id: threadId }, messages: rows.slice(-50).map(checkerMessage),
  } }));
});
const listen = async (server: typeof host | ReturnType<typeof tcpServer>) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return address.port;
};
const hostPort = await listen(host);
let oneWay = 0;
let bytesPerSecond = 0;
const proxy = tcpServer((peer) => {
  const upstream = connect(hostPort, "127.0.0.1");
  const forward = (source: Socket, destination: Socket) => {
    let availableAt = 0;
    channels.add(source);
    source.on("error", () => destination.destroy());
    source.on("close", () => { channels.delete(source); destination.destroy(); });
    source.on("data", (data) => {
      if (!oneWay && !bytesPerSecond) { destination.write(data); return; }
      const now = performance.now();
      availableAt = Math.max(availableAt, now + oneWay) + (bytesPerSecond ? data.length * 1000 / bytesPerSecond : 0);
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (!destination.destroyed) destination.write(data);
      }, availableAt - now);
      timers.add(timer);
    });
  };
  forward(peer, upstream);
  forward(upstream, peer);
});
const proxyPort = await listen(proxy);
const http = `http://127.0.0.1:${proxyPort}`;
const signal = AbortSignal.timeout(120_000);
let checkerState = checker?.initialThreadStreamState;
const exact = (frame: string) => JSON.parse(frame.split("\n").find((line) => line.startsWith("data: "))!.slice(6));
type RecentPage = { items: ReturnType<typeof row>[]; hasMore?: boolean; historyBefore?: number };
let compactPage: { sequence: number; page: RecentPage } | undefined;
let compactOpening: { verifiedMs: number; bytes: number; refetched: boolean } | undefined;
const recent = async (): Promise<RecentPage> => {
  const response = await fetch(`${http}/recent`, { signal });
  assert.equal(response.status, 200);
  return response.json();
};
const assertTail = ({ items, hasMore, historyBefore }: RecentPage) => {
  assert.ok(items.length > 0 && items.length <= 50);
  assert.deepEqual(items, rows.slice(-items.length));
  if (items.length < 50) {
    assert.equal(hasMore, true);
    assert.equal(historyBefore, items[0]!.position);
  }
};
const subscribe = async (arm: Arm) => {
  if (arm === "delta-floor") {
    const peer = new WebSocket(`ws://127.0.0.1:${proxyPort}/${arm}`);
    const pending = once(peer, "message", { signal });
    const [frame] = await pending;
    const opened = JSON.parse(frame.toString());
    if (checker) {
      checkerState = checker.applyThreadStreamItem(checker.initialThreadStreamState, opened.values[0]);
      assert.equal(checkerState.projection.messages.length, 50);
    } else assert.equal(opened.rows.length, 50);
    return { next: async () => String((await once(peer, "message", { signal }))[0]), close: () => peer.terminate() };
  }
  const started = performance.now();
  const response = await fetch(`${http}/${arm}`, { signal });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  const next = async () => {
    while (!buffered.includes("\n\n")) {
      const chunk = await reader.read();
      assert.ok(!chunk.done, `${arm} ended before a complete frame`);
      buffered += decoder.decode(chunk.value, { stream: true });
    }
    const end = buffered.indexOf("\n\n");
    const frame = buffered.slice(0, end);
    buffered = buffered.slice(end + 2);
    return frame;
  };
  const opening = await next();
  if (initialSize === size)
    assert.match(opening, arm === "compact" ? /event: thread-history-v1/ : arm === "content" ? /event: thread-history/ : /event: thread-changed/);
  if (arm === "compact") {
    compactPage = opening.includes("event: thread-history-v1") ? exact(opening) : undefined;
    const refetched = !compactPage;
    const page = compactPage?.page ?? await recent();
    assertTail(page);
    compactOpening = {
      verifiedMs: performance.now() - started,
      bytes: Buffer.byteLength(opening) + (refetched ? Buffer.byteLength(JSON.stringify(page)) : 0),
      refetched,
    };
  }
  return { next, close: () => reader.cancel() };
};
try {
  const links = process.env.TOT_DELIVERY_CONSTRAINED_ONLY ? [[75, 50_000]] : [[0, 0], [25, 0], [75, 0], [75, 50_000]];
  for (const [lag, rate] of links) {
    oneWay = lag;
    bytesPerSecond = rate;
    const readers = Object.fromEntries(await Promise.all(arms.map(async (arm) => [arm, await subscribe(arm)]))) as
      Record<Arm, Awaited<ReturnType<typeof subscribe>>>;
    assert.ok(compactOpening, "compact stream verified its initial window");
    assert.equal((await recent()).items.length, 50);
    const samples = [];
    for (let index = 0; index < count + 3; index++) {
      await delay(155);
      const message = row(rows.length);
      const before = historyReads;
      projectionMs = 0;
      const started = performance.now();
      const deliveries = [...arms.slice(index % arms.length), ...arms.slice(0, index % arms.length)].map(async (arm) => {
        const frame = await readers[arm].next();
        const arrived = performance.now();
        let received;
        let bytes = Buffer.byteLength(frame);
        const refetched = frame.startsWith("event: thread-changed");
        if (refetched) {
          const page = await recent();
          if (arm === "compact") compactPage = undefined;
          assertTail(page);
          received = page.items.at(-1);
          bytes += Buffer.byteLength(JSON.stringify(page));
        } else if (arm === "content") {
          received = exact(frame).items.at(-1);
        } else if (arm === "compact") {
          const delta = exact(frame);
          assert.equal(delta.v, 1);
          if (delta.page) {
            compactPage = { sequence: delta.sequence, page: delta.page };
          } else {
            assert.ok(compactPage);
            assert.equal(delta.base, compactPage.sequence);
            assert.ok(delta.sequence > delta.base && !delta.reset);
            const { items: old, ...meta } = compactPage.page;
            const items = [...old.slice(delta.drop, delta.drop + delta.keep), ...delta.items];
            compactPage = { sequence: delta.sequence, page: { ...(delta.meta ?? meta), items } };
          }
          assertTail(compactPage.page);
          received = compactPage.page.items.at(-1);
        } else if (checker) {
          checkerState = checker.applyThreadStreamItem(checkerState, JSON.parse(frame).values[0]);
          assert.equal(checkerState.sequence, message.position + 1);
          const { id, itemId, role, position, text } = checkerState.projection.messages.at(-1);
          received = { id, itemId, role, position, text };
        } else {
          received = JSON.parse(frame);
        }
        assert.deepEqual(received, message);
        return { arm, arrivalMs: arrived - started, verifiedMs: performance.now() - started, bytes, refetched };
      });
      rows.push(message);
      emit({ kind: "event", sequence: rows.length, event: { type: "message.updated", payload: {} } });
      const update = checker ? chunk({ kind: "event", sequence: rows.length, event: {
        id: `event-${rows.length}`, type: "message.updated", occurredAt: timestamp, threadId,
        payload: checkerMessage(message),
      } }) : JSON.stringify(message);
      for (const peer of ws.clients) peer.send(update);
      const delivery = await Promise.all(deliveries);
      assert.equal(historyReads - before, 2 + delivery.filter((sample) => sample.refetched).length);
      if (index >= 3) samples.push({ delivery, projectionMs });
    }
    console.log(JSON.stringify({ oneWayMs: lag, bytesPerSecond: rate, count, textBytes: size, initialTextBytes: initialSize,
      checkerReducer: Boolean(checker), failures: 0, compactOpening, samples }));
    await Promise.all(Object.values(readers).map((reader) => reader.close()));
    await delay(20);
  }
} finally {
  feed.close();
  for (const timer of timers) clearTimeout(timer);
  for (const peer of ws.clients) peer.terminate();
  for (const channel of channels) channel.destroy();
  proxy.close();
  host.closeAllConnections();
  host.close();
}
