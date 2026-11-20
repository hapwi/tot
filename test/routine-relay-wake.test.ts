import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { routineRelayWake } from "../src/routine-relay-wake.ts";

test("host readiness coalesces into one authenticated relay wake", { timeout: 5000 }, async (t) => {
  const seen = Promise.withResolvers<void>();
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    res.writeHead(204).end();
    try {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/wake");
      assert.equal(req.headers.authorization, "Bearer test-only-wake-token");
      seen.resolve();
    } catch (error) {
      seen.reject(error);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const dir = mkdtempSync(join(tmpdir(), "tot-hook-wake-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, "relays.json");
  writeFileSync(
    file,
    JSON.stringify([
      {
        url: `http://127.0.0.1:${address.port}/wake`,
        token: "test-only-wake-token",
      },
    ]),
    { mode: 0o600 },
  );
  const relay = routineRelayWake(file);
  t.after(() => relay.close());
  relay.online();
  relay.online();
  await seen.promise;
  assert.equal(calls, 1);
});
