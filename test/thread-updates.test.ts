import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocketServer } from "ws";
import { ThreadUpdates } from "../src/chat/thread-updates.ts";
import { boundedRecentHistory } from "../src/chat/thread-history-delta.ts";
import type { ChatThreadEvent } from "../src/chat/contracts.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import { streamUserMessages, writeEvent } from "../src/event-stream.ts";
import { Pairing } from "../src/pairing.ts";
import { StateProjector } from "../src/state-feed.ts";
import { Store } from "../src/store.ts";
import { readThreadWindow } from "../src/thread-window.ts";

test("visible main windows share one presence stream and release it when hidden", () => {
  const signals: AbortSignal[] = [];
  const feed = new ThreadUpdates({
    request: (method, payload, options) => {
      assert.equal(method, "orchestration.subscribeThread");
      assert.equal((payload as {viewer?: string}).viewer, "presence");
      signals.push(options!.signal!);
      return new Promise<never>(() => {});
    },
  });
  feed.setMainView("main");
  feed.setMainView("main");
  assert.equal(signals.length, 1);
  feed.setMainView("replacement");
  assert.equal(signals[0]?.aborted, true);
  assert.equal(signals[1]?.aborted, false);
  feed.setMainView(null);
  assert.equal(signals[1]?.aborted, true);
});

test("thread updates wake idle readers immediately and coalesce the rest of a burst", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const frames: string[] = [];
  const response = Object.assign(new EventEmitter(), {
    writableLength: 0,
    writeHead() {},
    write(frame: string) {
      frames.push(frame);
    },
    end(this: EventEmitter) {
      this.emit("close");
    },
  });
  let emit!: (frame: ChatThreadEvent) => void;
  const feed = new ThreadUpdates({
    request: (_method, payload, options) => {
      assert.equal((payload as {viewer?: string}).viewer, "visible");
      emit = options?.onItem as typeof emit;
      return new Promise<never>((_, reject) => {
        options?.signal?.addEventListener("abort", () => reject(options.signal?.reason));
      });
    },
  });
  t.after(() => feed.close());
  assert.equal(
    feed.open("fixture", "worker", {
      response: response as unknown as ServerResponse,
      authorized: () => true,
    }),
    true,
  );
  emit({
    kind: "snapshot",
    snapshotSequence: 1,
    projection: { thread: { id: "worker" } },
  } as ChatThreadEvent);
  assert.equal(frames.length, 1);

  const event = (sequence: number) =>
    emit({ kind: "event", sequence, event: { type: "message.updated", payload: {} } });
  event(2);
  assert.equal(frames.length, 2, "the first change does not wait for the coalescing interval");
  event(3);
  event(4);
  t.mock.timers.tick(149);
  assert.equal(frames.length, 2);
  t.mock.timers.tick(1);
  assert.equal(frames.length, 3, "the most recent changes get a trailing notification");
  event(4);
  t.mock.timers.tick(150);
  assert.equal(frames.length, 3, "duplicates and a quiet interval do not wake readers");
  event(5);
  assert.equal(frames.length, 4, "the next isolated update is immediate too");
  event(6);
  feed.close();
  t.mock.timers.tick(150);
  assert.equal(frames.length, 4, "closing the feed cancels the trailing notification");
});

test("paired peers reconcile accepted messages and replies over real HTTP streams", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-thread-updates-"));
  const store = new Store(directory);
  const main = new StateProjector({ store } as never);
  const rpc = new T3ChatClient(store);
  const feed = new ThreadUpdates(rpc);
  const sockets = new WebSocketServer({ noServer: true });
  const rows = new Map<string, { id: string; role: string; text?: string }[]>();
  const blocked = Promise.withResolvers<void>();
  const loading = Promise.withResolvers<void>();
  let stallPeer = false;
  const upstream = new Map<string, (event: ChatThreadEvent) => void>();
  const opens = new Map<string, number>();
  const mainPhone = new Set<ServerResponse>();
  const mainDesktop = new Set<ServerResponse>();
  const emit = (threadId: string, sequence: number) =>
    upstream.get(threadId)?.({
      kind: "event",
      sequence,
      event: { type: "message.updated", payload: { privateBody: "never on SSE" } },
    });
  const stopMain = streamUserMessages(main, mainPhone, () => {
    for (const res of mainDesktop) writeEvent(res, "data: main\n\n");
  });
  sockets.on("connection", (socket) => {
    const requests = new Map<string, string>();
    const clear = (id: string) => {
      const threadId = requests.get(id);
      if (threadId) upstream.delete(threadId);
      requests.delete(id);
    };
    socket.on("close", () => {
      for (const id of requests.keys()) clear(id);
    });
    socket.on("message", (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame._tag === "Interrupt") return clear(frame.requestId);
      if (frame._tag !== "Request") return;
      const {
        id,
        tag,
        payload: { threadId, acceptBoundedSnapshot },
      } = frame;
      assert.equal(tag, "orchestration.subscribeThread");
      assert.equal(acceptBoundedSnapshot, true);
      assert.equal(upstream.has(threadId), false);
      requests.set(id, threadId);
      const send = (item: ChatThreadEvent) =>
        socket.send(JSON.stringify({ _tag: "Chunk", requestId: id, values: [item] }));
      upstream.set(threadId, send);
      opens.set(threadId, (opens.get(threadId) ?? 0) + 1);
      send({
        kind: "snapshot",
        snapshotSequence: rows.get(threadId)?.length ?? 0,
        projection: { thread: { id: threadId } },
      } as ChatThreadEvent);
    });
  });
  const t3 = {
    connection: () => ({ owner: "tot" }),
    call(
      _name: string,
      input: {
        threadId: string;
        limit: number;
        recent?: boolean;
        afterPosition?: number;
        beforePosition?: number;
      },
    ) {
      const items = (rows.get(input.threadId) ?? []).map((row, position) => ({ ...row, itemId: row.id, position }));
      const from = (input.afterPosition ?? -1) + 1;
      const end = input.beforePosition ?? items.length;
      const first = input.recent ? Math.max(from, end - input.limit) : from;
      const page = items.slice(first, Math.min(end, first + input.limit));
      return {
        thread: { itemCount: items.length },
        items: page,
        nextPosition: page.at(-1)?.position ?? null,
        hasMore: input.recent ? first > from : first + page.length < end,
      };
    },
  };
  let pairing: Pairing;
  let endpoint: string;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url!, endpoint);
      if (url.pathname === "/.well-known/t3/environment")
        return res.end(
          JSON.stringify({ environmentId: "fixture-env", orchestrationProtocolVersion: 2 }),
        );
      if (url.pathname === "/api/auth/websocket-ticket") {
        assert.equal(req.headers.authorization, "Bearer native-fixture");
        return res.end(JSON.stringify({ ticket: "reader-fixture" }));
      }
      const access = await pairing.guard(req, res, url);
      if (!access) return;
      const threadId = url.searchParams.get("threadId") ?? "";
      if (req.method === "POST") {
        const { id, reject } = JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString());
        if (reject) return res.writeHead(409).end();
        if (url.pathname === "/api/message") {
          if (!store.all("messages", "id = ?", id).length) {
            store.transaction(() => {
              store.put("messages", {
                id,
                role: "user",
                text: id,
                project_id: "local",
                created_at: new Date().toISOString(),
              });
              store.set(`message-reply:${id}`, "prior");
            });
          }
        } else {
          const messages = rows.get(threadId)!;
          if (!messages.some((message) => message.id === id)) {
            messages.push({ id, role: "user" });
            emit(threadId, messages.length);
            messages.push({ id: "reply-" + id, role: "assistant" });
            emit(threadId, messages.length);
            emit(threadId, messages.length - 1);
          }
        }
        return res.writeHead(202).end();
      } else if (url.pathname === "/api/events") {
        const clients = url.searchParams.has("chatUpdates") ? mainDesktop : mainPhone;
        res.writeHead(200, { "content-type": "text/event-stream" });
        clients.add(res);
        res.once("close", () => clients.delete(res));
        pairing.stream(access.device, res);
        writeEvent(res, "data: ready\n\n");
      } else if (url.pathname === "/api/messages") {
        res.end(JSON.stringify(main.messages(50, null)));
      } else if (!rows.has(threadId)) {
        res.writeHead(404).end();
      } else if (url.searchParams.has("updates")) {
        const content = url.searchParams.get("content") === "recent";
        assert.equal(
          feed.open("fixture-env", threadId, {
            response: res,
            authorized: () =>
              pairing.active(
                pairing.devices().find((device) => device.deviceId === access.device?.deviceId),
              ),
            ...(content ? { content: { compact: url.searchParams.has("delta"), load: async () => {
              if (stallPeer && access.device?.deviceId === "peer") {
                loading.resolve();
                await blocked.promise;
              }
              return readThreadWindow(t3 as never, threadId, { recent: true });
            } } } : {}),
          }),
          true,
        );
        pairing.stream(access.device, content
          ? { end: () => res.destroy(), once: (event, callback) => res.once(event, callback) }
          : res);
      } else {
        const after = url.searchParams.get("afterPosition");
        const before = url.searchParams.get("beforePosition");
        const recent = url.searchParams.get("window") === "recent";
        const page = await readThreadWindow(t3 as never, threadId, {
          recent,
          ...(after === null ? {} : { afterPosition: Number(after) }),
          ...(before === null ? {} : { beforePosition: Number(before) }),
        });
        res.end(JSON.stringify((recent ? boundedRecentHistory(page) : null) ?? page));
      }
    } catch (error) {
      res.writeHead((error as { status?: number }).status ?? 500).end();
    }
  });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url!, endpoint);
    assert.equal(url.pathname, "/ws");
    assert.equal(url.searchParams.get("wsTicket"), "reader-fixture");
    sockets.handleUpgrade(req, socket, head, (upgraded) => sockets.emit("connection", upgraded));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  endpoint = `http://127.0.0.1:${address.port}`;
  store.set("chat-t3-runtime", { environmentId: "fixture-env", endpoint } as never);
  store.set("chat-t3-auth", {
    environmentId: "fixture-env",
    endpoint,
    accessToken: "native-fixture",
    expiresAt: Date.now() + 60_000,
    scopes: [
      "orchestration:read",
      "orchestration:operate",
      "settings:write",
      "providers:manage",
      "filesystem:read",
      "filesystem:write",
      "preview:operate",
      "terminal:read",
      "terminal:operate",
    ],
  } as never);
  pairing = new Pairing(store, { endpoint, localOrigins: new Set([endpoint]) });
  const callers = ["ios", "desktop", "peer"].map((deviceId) => {
    const token = randomBytes(32).toString("base64url");
    store.set("pairing:devices", [
      ...pairing.devices(),
      {
        deviceId,
        instanceId: pairing.instanceId,
        endpoint,
        origin: endpoint,
        label: deviceId,
        deviceLabel: deviceId,
        scopes: deviceId === "peer" ? ["read"] : ["read", "chat:write", "agents:operate"],
        createdAt: Date.now(),
        expiresAt: null,
        revokedAt: null,
        tokenHash: createHash("sha256").update(token).digest("hex"),
      },
    ]);
    return (path: string, input?: { id: string; reject?: boolean }) =>
      fetch(endpoint + path, {
        ...(input ? { method: "POST", body: JSON.stringify(input) } : {}),
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: endpoint,
          "X-Tot-Instance": pairing.instanceId,
          ...(input ? { "Content-Type": "application/json" } : {}),
        },
        signal: AbortSignal.timeout(8000),
      });
  });
  t.after(() => {
    feed.close();
    rpc.close();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    stopMain();
    server.closeAllConnections();
    server.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  async function subscribe(response: Promise<Response>) {
    const opened = await response;
    assert.equal(opened.status, 200);
    const reader = opened.body!.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    return {
      async next() {
        while (!pending.includes("\n\n")) {
          const chunk = await reader.read();
          if (chunk.done) return null;
          pending += decoder.decode(chunk.value, { stream: true });
        }
        const end = pending.indexOf("\n\n");
        const frame = pending.slice(0, end);
        pending = pending.slice(end + 2);
        return frame;
      },
      close: () => reader.cancel(),
    };
  }
  const durations = { main: [] as number[], project: [] as number[], persona: [] as number[], worker: [] as number[] };
  const [ios, desktop, peer] = callers;
  const phoneMain = await subscribe(ios("/api/events?userMessages=1"));
  const desktopMain = await subscribe(desktop("/api/events?chatUpdates=1"));
  assert.equal(await phoneMain.next(), "data: ready");
  assert.equal(await desktopMain.next(), "data: ready");
  assert.equal((await peer("/api/message", { id: "unauthorized" })).status, 403);
  assert.equal((await ios("/api/message", { id: "not-accepted", reject: true })).status, 409);
  for (let index = 0; index < 6; index++) {
    const id = "accepted-main-" + index;
    const started = performance.now();
    const send = index % 2 ? ios : desktop;
    assert.equal((await send("/api/message", { id })).status, 202);
    assert.equal((await send("/api/message", { id })).status, 202);
    assert.match((await phoneMain.next())!, new RegExp(id));
    assert.equal(await desktopMain.next(), "data: main");
    for (const caller of callers) {
      const history = await (await caller("/api/messages")).json();
      assert.equal(
        history.messages.filter((message: { id: string }) => message.id === id).length,
        1,
      );
    }
    durations.main.push(performance.now() - started);
  }
  assert.equal(store.all("messages").length, 6, "rejects and retries do not add chat rows");
  store.put("messages", {
    id: "main-assistant",
    role: "assistant",
    text: "Reply",
    project_id: "local",
    created_at: new Date().toISOString(),
  });
  assert.equal(await desktopMain.next(), "data: main");
  for (const caller of callers)
    assert.equal(
      (await (await caller("/api/messages")).json()).messages.filter(
        (row: { id: string }) => row.id === "main-assistant",
      ).length,
      1,
    );
  const dirty = "event: thread-changed\ndata: threads";
  const readDirect = (frame: string | null) => {
    assert.ok(frame);
    assert.match(frame, /^id: \d+\nevent: thread-history\ndata: /);
    assert.doesNotMatch(frame, /never on SSE/);
    const [line, , data] = frame.split("\n");
    return { sequence: Number(line.slice(4)), ...JSON.parse(data.slice(6)) };
  };
  for (const threadId of ["project", "persona", "worker"] as const) {
    rows.set(threadId, []);
    const path = `/api/agent?threadId=${threadId}`;
    const [phone, other] = await Promise.all([
      subscribe(ios(path + "&updates=1&content=recent")),
      subscribe(desktop(path + "&updates=1")),
    ]);
    let snapshot = readDirect(await phone.next());
    assert.deepEqual(snapshot.items, []);
    assert.equal(await other.next(), dirty);
    assert.equal(opens.get(threadId), 1, "peers share the exact upstream subscription");
    const intake =
      (threadId === "worker" ? "/api/agent/native-control" : `/api/${threadId}-chat/message`) +
      "?threadId=" +
      threadId;
    assert.equal((await peer(intake, { id: "unauthorized" })).status, 403);
    assert.equal((await desktop(intake, { id: "not-accepted", reject: true })).status, 409);
    for (let index = 0; index < 6; index++) {
      const started = performance.now();
      const messages = rows.get(threadId)!;
      const send = index % 2 ? ios : desktop;
      const id = "accepted-" + index;
      assert.equal((await send(intake, { id })).status, 202);
      assert.equal((await send(intake, { id })).status, 202);
      assert.equal(messages.length, (index + 1) * 2);
      let next = readDirect(await phone.next());
      if (next.items.at(-1)?.id === id) next = readDirect(await phone.next());
      assert.ok(next.sequence > snapshot.sequence);
      snapshot = next;
      assert.equal(snapshot.items.at(-1)?.id, "reply-" + id);
      assert.equal(await other.next(), dirty);
      const histories = await Promise.all(
        callers.map(async (caller) => (await caller(path + "&window=recent")).json()),
      );
      for (const history of histories)
        assert.deepEqual(
          history.items.map(({ id, role }: { id: string; role: string }) => ({ id, role })),
          messages,
        );
      assert.deepEqual(snapshot.items, histories[0].items);
      durations[threadId].push(performance.now() - started);
    }
    await phone.close();
    const previous = rows.get(threadId)!.length - 1;
    const messages = rows.get(threadId)!;
    for (let index = 0; index < 55; index++)
      messages.push({ id: "offline-" + index, role: "user" });
    emit(threadId, messages.length);
    const resumed = await subscribe(ios(path + "&updates=1&content=recent"));
    assert.equal(readDirect(await resumed.next()).items.at(-1)?.id, "offline-54");
    const forward = await (await ios(path + "&afterPosition=" + previous)).json();
    assert.equal(forward.hasMore, true);
    const tail = await (await ios(path + "&afterPosition=" + forward.nextPosition)).json();
    assert.deepEqual(
      [...forward.items, ...tail.items].map((row) => row.id),
      messages.slice(previous + 1).map((row) => row.id),
    );
    const recent = await (await ios(path + "&window=recent")).json();
    const older = await (await ios(path + "&beforePosition=" + recent.historyBefore)).json();
    assert.deepEqual(
      [...older.items, ...recent.items].map((row) => row.id),
      messages.map((row) => row.id),
    );
    for (const socket of sockets.clients) socket.terminate();
    assert.equal(await resumed.next(), null);
    while ((await other.next()) !== null) {}
    const replacement = await subscribe(desktop(path + "&updates=1"));
    assert.equal(await replacement.next(), dirty);
    assert.equal(opens.get(threadId), 2, "backend loss forces a fresh bounded subscription");
    await replacement.close();
  }
  const workerPath = "/api/agent?threadId=worker&updates=1&content=recent";
  const compactPath = workerPath + "&delta=1";
  const revoked = await subscribe(peer(compactPath));
  const healthy = await subscribe(ios(workerPath));
  const compactFrame = (frame: string | null) => {
    assert.ok(frame);
    assert.match(frame, /^id: \d+\nevent: thread-history-v1\ndata: /);
    assert.doesNotMatch(frame, /never on SSE/);
    return JSON.parse(frame.split("\n")[2].slice(6));
  };
  const base = compactFrame(await revoked.next());
  assert.equal(base.v, 1);
  assert.equal(base.page.items.length, 50);
  readDirect(await healthy.next());
  const workerRows = rows.get("worker")!;
  let sequence = workerRows.length;
  workerRows.push({ id: "compact-reply", role: "assistant" });
  emit("worker", ++sequence);
  const patch = compactFrame(await revoked.next());
  assert.equal(patch.base, base.sequence);
  assert.equal(patch.items.at(-1)?.itemId, "compact-reply");
  assert.equal(patch.drop, 1);
  assert.equal(patch.keep, 49);
  assert.equal(readDirect(await healthy.next()).items.at(-1)?.id, "compact-reply");
  workerRows.pop();
  emit("worker", ++sequence);
  const rolledBack = compactFrame(await revoked.next());
  assert.equal(rolledBack.reset, true);
  assert.equal(rolledBack.page.items.at(-1).itemId, "offline-54");
  assert.equal(readDirect(await healthy.next()).items.at(-1)?.id, "offline-54");
  const reconnected = await subscribe(desktop(compactPath));
  assert.equal(compactFrame(await reconnected.next()).base, undefined);
  await reconnected.close();
  stallPeer = true;
  workerRows.push({ id: "never-delivered-to-revoked-peer", role: "assistant" });
  emit("worker", ++sequence);
  await loading.promise;
  assert.equal(readDirect(await healthy.next()).items.at(-1)?.id, workerRows.at(-1)?.id);
  pairing.revoke("peer");
  blocked.resolve();
  await assert.rejects(revoked.next(), /terminated/);
  for (let index = 0; index < 50; index++)
    workerRows.push({ id: "long-" + index, role: "assistant", text: "界".repeat(2000) });
  const wide = await subscribe(desktop(compactPath));
  const wideBase = compactFrame(await wide.next());
  assert.equal(wideBase.page.items.at(-1)?.itemId, "long-49");
  assert.ok(wideBase.page.items.length < 50, "long histories open with a byte-bounded tail");
  assert.equal(wideBase.page.historyBefore, wideBase.page.items[0].position);
  assert.equal(wideBase.page.hasMore, true);
  const widePrefetch = await (await desktop("/api/agent?threadId=worker&window=recent")).json();
  assert.deepEqual(widePrefetch, wideBase.page, "initial HTTP prefetch and the live stream agree on the tail");
  const wideOlder = await (await desktop("/api/agent?threadId=worker&beforePosition=" + wideBase.page.historyBefore)).json();
  assert.equal(wideOlder.items.at(-1).position + 1, wideBase.page.historyBefore);
  workerRows.push({ id: "new-wide-reply", role: "assistant", text: "The next reply." });
  emit("worker", ++sequence);
  const widePatch = compactFrame(await wide.next());
  assert.equal(widePatch.base, wideBase.sequence);
  assert.equal(widePatch.items.at(-1).itemId, "new-wide-reply");
  assert.deepEqual(
    [...wideBase.page.items.slice(widePatch.drop, widePatch.drop + widePatch.keep), ...widePatch.items]
      .map(({ itemId }: { itemId: string }) => itemId),
    workerRows.slice(-(widePatch.keep + widePatch.items.length)).map(({ id }) => id),
  );
  assert.equal(await healthy.next(), dirty, "the legacy stream retains its authorized fallback");
  await wide.close();
  workerRows.push({ id: "x".repeat(130 * 1024), role: "assistant" });
  emit("worker", ++sequence);
  assert.equal(await healthy.next(), dirty, "oversized history falls back to the same authorized GET");
  const fallbackPage = await (await ios("/api/agent?threadId=worker&window=recent")).json();
  assert.equal(fallbackPage.items.at(-1)?.id, workerRows.at(-1)?.id);
  await healthy.close();
  assert.equal((await peer("/api/agent?threadId=worker&updates=1")).status, 401);
  assert.equal((await ios("/api/agent?threadId=other-project&updates=1")).status, 404);
  await phoneMain.close();
  await desktopMain.close();
  for (const [scope, samples] of Object.entries(durations)) {
    const sorted = samples.sort((a, b) => a - b);
    t.diagnostic(
      `${scope}: ${samples.length}/${samples.length} deliveries, median ${((sorted[2] + sorted[3]) / 2).toFixed(1)} ms, range ${sorted[0].toFixed(1)}–${sorted.at(-1)!.toFixed(1)} ms (fixture send and exact retry to all HTTP history reads)`,
    );
  }
});

test("prompt suggestions share a scoped stream and only reach opted-in readers", (t) => {
  let emit!: (item: { runId: string; text: string } | null) => void;
  let subscriptions = 0;
  let signal: AbortSignal | undefined;
  const feed = new ThreadUpdates({
    request: (method, payload, options) => {
      if (method === "orchestration.subscribePromptSuggestion") {
        assert.deepEqual(payload, { threadId: "project" });
        subscriptions++;
        emit = options?.onItem as typeof emit;
        signal = options?.signal;
      }
      return new Promise<never>(() => {});
    },
  });
  t.after(() => feed.close());
  function open(suggestions: boolean) {
    const frames: string[] = [];
    const response = Object.assign(new EventEmitter(), {
      writableLength: 0,
      writeHead() {},
      write(frame: string) { frames.push(frame); },
      end(this: EventEmitter) { this.emit("close"); },
    });
    feed.open("local", "project", {
      response: response as unknown as ServerResponse, authorized: () => true, suggestions,
    });
    return { frames, response };
  }
  const history = open(false);
  assert.equal(subscriptions, 0);
  const first = open(true);
  emit({ runId: "latest", text: "  Run the checks  " });
  const second = open(true);
  assert.equal(subscriptions, 1);
  assert.deepEqual(first.frames, ['event: prompt-suggestion\ndata: {"threadId":"project","runId":"latest","text":"Run the checks"}\n\n']);
  assert.deepEqual(second.frames, first.frames);
  emit(null);
  assert.equal(second.frames.at(-1), "event: prompt-suggestion\ndata: null\n\n");
  assert.deepEqual(history.frames, []);
  history.response.end();
  first.response.end();
  assert.equal(signal?.aborted, false);
  second.response.end();
  assert.equal(signal?.aborted, true);
});
