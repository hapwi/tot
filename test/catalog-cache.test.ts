import test from "node:test";
import assert from "node:assert/strict";
import { CatalogMemory } from "../src/chat/catalog-memory.ts";

test("warm discovery removes backend round trips and refreshes on expiry, credential changes and fresh", async () => {
  let now = 0,
    calls = 0,
    revision = 1,
    fail = false;
  const cache = new CatalogMemory(10_000, () => now);
  const load = async () => {
    calls++;
    return fail ? { isError: true, content: [] } : { structuredContent: { revision }, content: [] };
  };
  const read = (fresh = false, scope = "native:credential") =>
    cache.read(scope, "run", {}, fresh, load);
  assert.deepEqual((await read()).structuredContent, { revision: 1 });
  for (let i = 0; i < 9; i++)
    assert.equal(((await read()).structuredContent as any)?.unchanged, true);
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

test("interleaved runs reuse only their own catalog observation", async (t) => {
  let fetches = 0;
  const cache = new CatalogMemory();
  const read = (run: string, fresh = false, scope = "native:fixture") => cache.read(
    scope, run, {}, fresh, async () => {
      fetches++;
      return { structuredContent: { models: Array.from({ length: 40 }, (_, i) => `fixture-model-${i}`) } };
    },
  );
  const results = [];
  for (const run of ["a", "b", "a", "b"]) results.push(await read(run));
  const repeats = results.map(({ structuredContent }) =>
    (structuredContent as { unchanged?: boolean }).unchanged === true,
  );
  t.diagnostic(`Full catalog replies: ${repeats.filter((repeat) => !repeat).length}/4, fetches: ${fetches}`);
  assert.deepEqual(repeats, [false, false, true, true]);
  assert.equal(fetches, 2);
  assert.ok(Array.isArray(((await read("a", true)).structuredContent as { models?: unknown }).models));
  assert.ok(Array.isArray(((await read("a", false, "native:new")).structuredContent as { models?: unknown }).models));
});

test("identical cold discovery calls share one in-flight read without losing caller isolation", async () => {
  const cache = new CatalogMemory();
  let calls = 0;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const load = async () => {
    calls++;
    await gate;
    return { structuredContent: { revision: calls }, content: [] };
  };
  const burst = Array.from({ length: 10 }, () =>
    cache.read("native:credential", "run", {}, false, load),
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  const separate = [
    cache.read("native:other-credential", "run", {}, false, load),
    cache.read("native:credential", "other-run", {}, false, load),
    cache.read("native:credential", "run", { search: "different" }, false, load),
  ];
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 4, "credentials, runs and exact searches never join each other");
  finish();
  const results = await Promise.all(burst);
  assert.equal(
    results.filter((result) => (result.structuredContent as { unchanged?: boolean }).unchanged)
      .length,
    9,
  );
  await Promise.all(separate);
});

test("fresh discovery supersedes an older flight and late results cannot replace the fresh cache", async () => {
  const cache = new CatalogMemory();
  let finish!: (value: { structuredContent: { revision: number }; content: [] }) => void;
  const old = cache.read(
    "native:credential",
    "run",
    {},
    false,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  let freshCalls = 0;
  const fresh = await cache.read("native:credential", "run", {}, true, async () => {
    freshCalls++;
    return { structuredContent: { revision: 2 }, content: [] };
  });
  assert.deepEqual(fresh.structuredContent, { revision: 2 });
  finish({ structuredContent: { revision: 1 }, content: [] });
  assert.deepEqual((await old).structuredContent, { revision: 1 });
  const warm = await cache.read("native:credential", "run", {}, false, async () => {
    throw Error("unexpected read");
  });
  assert.equal(
    (warm.structuredContent as { unchanged?: boolean }).unchanged,
    true,
    "late old result did not reset the fresh observation",
  );
  assert.equal(freshCalls, 1);
});

test("failed shared reads are retried once by the next burst", async () => {
  const cache = new CatalogMemory();
  let calls = 0;
  const load = async () => {
    calls++;
    throw Error("unavailable fixture");
  };
  const first = await Promise.allSettled(
    Array.from({ length: 10 }, () => cache.read("native:credential", "run", {}, false, load)),
  );
  assert.equal(calls, 1);
  assert.ok(first.every((result) => result.status === "rejected"));
  const second = await Promise.allSettled(
    Array.from({ length: 10 }, () => cache.read("native:credential", "run", {}, false, load)),
  );
  assert.equal(calls, 2);
  assert.ok(second.every((result) => result.status === "rejected"));
});

test("a late failed observation cannot invalidate a successful explicit refresh", async () => {
  const cache = new CatalogMemory();
  let fail!: (error: Error) => void;
  const old = cache.read(
    "native:credential",
    "run",
    {},
    false,
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
  );
  const rejected = assert.rejects(old, /old fixture/);
  await new Promise((resolve) => setImmediate(resolve));
  await cache.read("native:credential", "run", {}, true, async () => ({
    structuredContent: { revision: 2 },
    content: [],
  }));
  fail(new Error("old fixture"));
  await rejected;
  const warm = await cache.read("native:credential", "run", {}, false, async () => {
    throw Error("unexpected read");
  });
  assert.equal((warm.structuredContent as { unchanged?: boolean }).unchanged, true);
});

test("idle catalogs release payloads without another request and retain the digest", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const cache = new CatalogMemory();
  const read = () => cache.read("native", "run", {}, false, async () => ({ content: [] }));
  await read();
  const entries = Reflect.get(cache, "cached");
  assert.equal(entries.size, 1);
  t.mock.timers.tick(10_000);
  assert.equal(entries.size, 0);
  assert.equal(((await read()).structuredContent as any).unchanged, true);
});
