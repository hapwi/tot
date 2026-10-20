import assert from "node:assert/strict";
import test from "node:test";
import { peekProjectIcon, prefetchProjectIcons } from "../web/src/lib/project-icons.ts";

const png = new Uint8Array([137, 80, 78, 71]);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const urlOf = (entry: ReturnType<typeof peekProjectIcon>) =>
  entry.status === "ready" ? entry.url : null;

test("icons are fetched once per project and asset, and never shared across projects", async () => {
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    return url.includes("missing")
      ? new Response("{}", { status: 404 })
      : new Response(url.includes("projectId=b") ? new Uint8Array([1, 2, 3]) : png, {
          headers: { "content-type": "image/png" },
        });
  }) as typeof fetch;
  try {
    const a = { id: "a", title: "A", faviconPath: "/a/favicon.png" };
    const b = { id: "b", title: "B", faviconPath: "/b/favicon.png" };
    const missing = { id: "missing", title: "M", faviconPath: "/m/favicon.png" };
    const bare = { id: "bare", title: "Bare", faviconPath: null };

    assert.equal(peekProjectIcon(a).status, "loading");
    prefetchProjectIcons([a, b, a, missing, bare]);
    prefetchProjectIcons([a]);
    assert.equal(peekProjectIcon(a).status, "loading");
    await settle();

    assert.equal(calls.length, 3);
    assert.ok(urlOf(peekProjectIcon(a)));
    assert.ok(urlOf(peekProjectIcon(b)));
    assert.notEqual(urlOf(peekProjectIcon(a)), urlOf(peekProjectIcon(b)));
    assert.equal(peekProjectIcon(missing).status, "missing");
    assert.equal(peekProjectIcon(bare).status, "missing");

    const moved = { ...a, faviconPath: "/a/new.png" };
    assert.equal(peekProjectIcon(moved).status, "loading");
    prefetchProjectIcons([moved]);
    await settle();
    assert.equal(calls.length, 4);
    assert.equal(peekProjectIcon(moved).status, "ready");
  } finally {
    globalThis.fetch = realFetch;
  }
});
