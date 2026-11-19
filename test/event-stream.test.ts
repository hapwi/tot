import test from "node:test";
import assert from "node:assert/strict";
import { createServer, get } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { StateProjector } from "../src/state-feed.ts";
import { streamUserMessages, MAX_EVENT_STREAM_BYTES, writeEvent } from "../src/event-stream.ts";

test("slow event consumers are disconnected before their queued output exceeds its budget", async (t) => {
  let accepted = 0;
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    const frame = `data: ${"x".repeat(64 * 1024)}\n\n`;
    while (writeEvent(response, frame)) {
      accepted++;
      assert.ok(response.writableLength <= MAX_EVENT_STREAM_BYTES);
    }
    assert.ok(response.destroyed);
    assert.equal(writeEvent(response, "data: after close\n\n"), false);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  await new Promise<void>((resolve, reject) => {
    const request = get(`http://127.0.0.1:${address.port}`, (response) => {
      response.pause();
      response.on("close", resolve);
      response.on("error", resolve);
    });
    request.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNRESET") resolve();
      else reject(error);
    });
  });
  assert.ok(accepted > 1);
  assert.ok(accepted < 128);
});

test("a healthy event consumer receives the normal reconnect snapshot frame", async (t) => {
  const frame = 'event: change\ndata: {"rev":7}\n\n';
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    assert.equal(writeEvent(response, frame), true);
    response.end();
    assert.equal(writeEvent(response, frame), false);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}`);
  assert.equal(await response.text(), frame);
});

test("paired chat stream publishes committed user messages with their history metadata", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-chat-stream-"));
  const store = new Store(directory);
  const projector = new StateProjector({ store } as never);
  const chunks: string[] = [];
  const clients = new Set([
    {
      writableLength: 0,
      write: (chunk: string) => chunks.push(chunk),
    } as unknown as import("node:http").ServerResponse,
  ]);
  const stop = streamUserMessages(projector, clients);
  t.after(() => {
    stop();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const user = {
    id: "incoming",
    project_id: "local",
    text: "Hello",
    role: "user",
    created_at: "2026-11-19T00:00:00Z",
  } as const;
  assert.throws(() =>
    store.transaction(() => {
      store.put("messages", { ...user, id: "rolled-back" });
      throw new Error("roll back");
    }),
  );
  store.transaction(() => {
    store.put("messages", user);
    store.set("message-reply:incoming", "earlier");
    store.put("messages", { ...user, id: "assistant", role: "assistant" });
  });
  await Promise.resolve();
  assert.equal(chunks.length, 1);
  assert.match(chunks[0], /^event: user-message\n/);
  const message = JSON.parse(chunks[0].split("\n")[1].slice(6));
  assert.equal(message.id, "incoming");
  assert.equal(message.reply_to_message_id, "earlier");
});
