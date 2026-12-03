import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { ChatIntakeOrder } from "../src/chat/intake-order.ts";

test("reordered arrivals await acceptance even when a started predecessor is slow", async () => {
  const order = new ChatIntakeOrder(10);
  const b = order.start("B", "conversation", "A");
  const second = order.wait("A", "conversation").then(() => b(true));
  const third = order.wait("B", "conversation");
  const a = order.start("A", "conversation");
  await delay(30);
  a(true);
  await Promise.all([second, third]);
  await assert.rejects(order.wait("A", "new conversation"), /conversation changed/);
  await assert.rejects(order.wait("missing", "conversation"), /no confirmed delivery/);
  order.start("rejected", "conversation")(false);
  await assert.rejects(order.wait("rejected", "conversation"), /no confirmed delivery/);
  order.start("rejected", "conversation")(true);
  await order.wait("rejected", "conversation");
});

test("an invalid cycle cannot hold another intake indefinitely", () => {
  const order = new ChatIntakeOrder();
  const end = order.start("A", "session", "B");
  assert.throws(() => order.start("B", "session", "A"), /circular/);
  end(false);
});

test("an HTTP client disconnecting after intake starts does not reject its successor", async (t) => {
  const { createServer, request } = await import("node:http");
  const { once } = await import("node:events");
  const order = new ChatIntakeOrder(10);
  const received = Promise.withResolvers<void>();
  const disconnected = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const server = createServer(async (req, res) => {
    const first = req.url === "/A";
    const finish = order.start(first ? "A" : "B", "thread", first ? undefined : "A");
    let accepted = false;
    try {
      if (first) {
        res.once("close", disconnected.resolve);
        received.resolve();
        await release.promise;
      } else {
        await order.wait("A", "thread");
      }
      accepted = true;
      res.end("accepted");
    } finally {
      finish(accepted);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { release.resolve(); server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const first = request(origin + "/A");
  first.on("error", () => {});
  first.end();
  await received.promise;
  first.destroy();
  await disconnected.promise;
  const second = fetch(origin + "/B");
  await delay(30);
  release.resolve();
  assert.equal(await (await second).text(), "accepted");
});
