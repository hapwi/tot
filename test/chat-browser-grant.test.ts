import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";

test("browser grant requests suppress CLI maintenance logs before parsing JSON", async (t) => {
  const f = coordinatorFixture(t, T3ChatCoordinator);
  const executable = join(f.directory, "grant-cli");
  const script = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[args.indexOf('--log-level') + 1] !== 'error') console.log('[11:06:59.665] INFO (#1): Removed expired pairing links');
console.log(JSON.stringify({ credential: 'fixture-credential' }));
`;
  await writeFile(executable, script, { mode: 0o700 });
  t.mock.method(f.coordinator.rpc, "runtime", () => ({
    executable,
    executableSha256: createHash("sha256").update(script).digest("hex"),
    baseDir: f.directory,
    endpoint: "http://127.0.0.1:4319",
  }));
  t.mock.method(f.coordinator.rpc, "descriptor", async () => ({}));
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: Parameters<typeof fetch>[0], input?: RequestInit) => {
      assert.deepEqual(JSON.parse(String(input?.body)), { credential: "fixture-credential" });
      return Response.json(
        { authenticated: true, expiresAt: "2099-01-01T00:00:00Z" },
        { headers: { "set-cookie": "fixture=browser; HttpOnly" } },
      );
    },
  );
  assert.deepEqual(await f.coordinator.rpc.browserSession(), {
    cookies: ["fixture=browser; HttpOnly"],
    expiresAt: "2099-01-01T00:00:00Z",
  });
});
