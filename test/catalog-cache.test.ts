import test from "node:test";
import assert from "node:assert/strict";
import { CatalogMemory } from "../src/chat/catalog-memory.ts";

test("warm discovery removes backend round trips and refreshes on expiry, credential changes and fresh", async () => {
  let now = 0, calls = 0, revision = 1, fail = false;
  const cache = new CatalogMemory(10_000, () => now);
  const load = async () => {
    calls++;
    return fail ? { isError: true, content: [] } : { structuredContent: { revision }, content: [] };
  };
  const read = (fresh = false, scope = "native:credential") => cache.read(scope, "run", {}, fresh, load);
  assert.deepEqual((await read()).structuredContent, { revision: 1 });
  for (let i = 0; i < 9; i++) assert.equal(((await read()).structuredContent as any)?.unchanged, true);
  assert.equal(calls, 1, "10 warm reads use one backend call instead of ten");
  revision = 2;
  now = 10_000;
  assert.deepEqual((await read()).structuredContent, { revision: 2 });
  assert.equal(calls, 2);
  await read(false, "native:new-credential");
  assert.equal(calls, 3);
  fail = true;
  assert.equal(((await read(true)) as any).isError, true);
  fail = false;
  assert.deepEqual((await read()).structuredContent, { revision: 2 });
  assert.equal(calls, 5, "errors invalidate the cached result");
});
