import { T3, TotProjectBackendUnavailable } from "../src/t3.ts";
import { createServer } from "node:http";
import { Store } from "../src/store.ts";
import type { T3ToolInput } from "../src/shared/t3-contracts.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { readThreadWindow } from "../src/thread-window.ts";

test("supported recent window is bounded; explicit older pages include position zero without fetching all history", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-thread-window-"));
  const store = new Store(directory),
    t3 = new T3(store);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const calls: T3ToolInput<"t3_thread_read">[] = [];
  t.mock.method(t3, "call", async (name: string, input: T3ToolInput<"t3_thread_read">) => {
    assert.equal(name, "t3_thread_read");
    calls.push(input);
    const from = (input.afterPosition ?? -1) + 1;
    const items = Array.from(
      { length: Math.max(0, Math.min(input.limit ?? 50, 1816 - from)) },
      (_, i) => ({ position: from + i }),
    );
    return {
      thread: { itemCount: 1816 },
      items,
      hasMore: from + items.length < 1816,
      nextPosition: items.at(-1)?.position ?? null,
    };
  });
  const recent = await readThreadWindow(t3, "owner", { recent: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].limit, 1);
  assert.deepEqual(
    [recent.items[0].position, recent.items.at(-1)!.position, recent.historyBefore],
    [1766, 1815, 1766],
  );
  const earlier = await readThreadWindow(t3, "owner", {
    beforePosition: recent.historyBefore ?? undefined,
  });
  assert.deepEqual([earlier.items[0].position, earlier.items.at(-1)!.position], [1716, 1765]);
  const beginning = await readThreadWindow(t3, "owner", { beforePosition: 12 });
  assert.deepEqual(
    beginning.items.map((i) => i.position),
    Array.from({ length: 12 }, (_, i) => i),
  );
  assert.equal(beginning.historyBefore, null);
  await readThreadWindow(t3, "owner");
  assert.equal("afterPosition" in calls.at(-1)!, false);
  await readThreadWindow(t3, "owner", { afterPosition: 1810 });
  assert.equal(calls.at(-1)!.afterPosition, 1810);
  t.mock.method(t3, "connection", () => ({ owner: "tot" }));
  const count = calls.length;
  await readThreadWindow(t3, "owner", { recent: true, messagesOnly: true });
  assert.equal(calls.length, count + 1);
  assert.equal(calls.at(-1)?.recent, true);
  assert.equal(calls.at(-1)?.view, "messages");
  await readThreadWindow(t3, "worker", { recent: true, workerProgress: true });
  assert.equal(calls.at(-1)?.view, "worker-progress");
  await readThreadWindow(t3, "worker", { beforePosition: 40, workerProgress: true });
  assert.equal(calls.at(-1)?.view, "worker-progress");
  assert.equal(calls.at(-1)?.beforePosition, 40);
  await readThreadWindow(t3, "worker", { afterPosition: 49, workerProgress: true });
  assert.equal(calls.at(-1)?.view, "worker-progress");
  assert.equal(calls.at(-1)?.afterPosition, 49);
  await readThreadWindow(t3, "worker", { recent: true, workerProgress: true, workerMessages: true });
  assert.equal(calls.at(-1)?.view, "worker-messages");
  assert.equal(calls.at(-1)?.limit, 8);
  assert.equal(calls.at(-1)?.runLimit, 1);
  await readThreadWindow(t3, "worker", { beforePosition: 40, workerProgress: true, workerMessages: true });
  assert.equal(calls.at(-1)?.view, "worker-messages");
  assert.equal(calls.at(-1)?.beforePosition, 40);
  assert.equal(calls.at(-1)?.limit, 50);

  await readThreadWindow(t3, "project-bot", {
    recent: true, messagesOnly: true, projectConversation: true,
  });
  assert.equal(calls.at(-1)?.view, "project-conversation");
  await readThreadWindow(t3, "project-bot", {
    beforePosition: 40, beforeItemId: "stable-first-visible-item", projectConversation: true,
  });
  assert.equal(calls.at(-1)?.beforeItemId, "stable-first-visible-item");
  assert.equal(calls.at(-1)?.recent, true);
  await readThreadWindow(t3, "project-bot", {
    itemId: "queued-file-message", projectConversation: true,
  });
  assert.equal(calls.at(-1)?.view, "project-conversation", "queued attachments use the same stable row");
  await assert.rejects(
    readThreadWindow(t3, "owner", { beforePosition: -1 }),
    /Invalid thread position/,
  );
});

test("Tot project conversation history survives an owned engine restart and a stale MCP session", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-thread-reconnect-"));
  const store = new Store(directory);
  let dropRead = false;
  let generation = 1;
  let initialized = 0;
  let successfulReads = 0;
  const backend = createServer(async (req, res) => {
    if (req.url === "/.well-known/t3/environment") {
      res.end(JSON.stringify({ environmentId: "tot", orchestrationProtocolVersion: 2 }));
      return;
    }
    const request = JSON.parse(await Array.fromAsync(req).then((chunks) => Buffer.concat(chunks).toString()));
    assert.equal(req.headers.authorization, "Bearer test");
    const session = `fixture-session-${generation}`;
    if (request.method !== "initialize" && req.headers["mcp-session-id"] !== session) {
      res.writeHead(404).end();
      return;
    }
    if (request.method === "notifications/initialized") {
      res.writeHead(202).end();
      return;
    }
    if (request.method === "initialize") {
      initialized++;
      res.setHeader("mcp-session-id", session);
    }
    if (request.method === "tools/call" && dropRead) {
      req.socket.destroy();
      return;
    }
    const result = request.method === "initialize" ? {} : {
      structuredContent: {
        thread: { threadId: "project-bot", itemCount: 1 },
        items: [{ position: 0, text: `Reply ${++successfulReads}` }],
        hasMore: false,
      },
    };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
  });
  await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    backend.closeAllConnections();
    backend.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const address = backend.address();
  assert.ok(address && typeof address === "object");
  store.set("connection", {
    owner: "tot", endpoint: `http://127.0.0.1:${address.port}`, environmentId: "tot",
    token: "test", expiresAt: Date.now() + 60_000, credentialId: "test",
  });
  const client = new T3(store);
  const read = () => readThreadWindow(client, "project-bot", { recent: true, messagesOnly: true });
  assert.equal((await read()).items[0]?.text, "Reply 1");
  dropRead = true;
  const interrupted = performance.now();
  await assert.rejects(read(), (error) => {
    assert.ok(error instanceof TotProjectBackendUnavailable);
    assert.equal((error.cause as Error).message, "fetch failed");
    return true;
  });
  assert.equal(initialized, 1, "a dropped read does not replay the request");
  dropRead = false;
  generation++;
  assert.equal((await read()).items[0]?.text, "Reply 2");
  assert.equal(initialized, 2, "the replacement acknowledged one new session with the existing grant");
  t.diagnostic(`interrupted read to successful read on replacement session: ${Math.round(performance.now() - interrupted)} ms`);
});
