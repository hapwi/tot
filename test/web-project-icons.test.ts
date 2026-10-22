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

test("queued icons keep their machine and persisted icons paint before revalidation", async () => {
  const { selectMachine } = await import("../web/src/lib/machines.ts");
  const storage = new Map<string, string>();
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  const realFetch = globalThis.fetch;
  const calls: { url: string; instance: string | null; credentials?: RequestCredentials }[] = [];
  const pending: (() => void)[] = [];
  globalThis.fetch = (async (input, init) => {
    const instance = new Headers(init?.headers).get("X-Tot-Instance");
    calls.push({ url: String(input), instance, credentials: init?.credentials });
    return new Promise<Response>((resolve) => {
      pending.push(() =>
        resolve(
          new Response(png, {
            headers: {
              "content-type": "image/png",
              ...(instance ? { "x-tot-instance": instance } : {}),
            },
          }),
        ),
      );
    });
  }) as typeof fetch;
  const machine = (id: string) => ({
    instanceId: id,
    endpoint: "http://localhost:5197",
    origin: "http://localhost:5197",
    label: id,
    deviceLabel: "Fixture",
    deviceId: id,
    accessToken: "fixture-only",
    scopes: [],
    expiresAt: Date.now() + 60000,
  });
  const projects = Array.from({ length: 5 }, (_, index) => ({
    id: `machine-${index}`,
    title: "Fixture",
    faviconPath: "/icon.png",
  }));
  try {
    const icons: typeof import("../web/src/lib/project-icons.ts") = await import(
      new URL("../web/src/lib/project-icons.ts?machine-boundary", import.meta.url).href
    );
    selectMachine(machine("A"));
    icons.prefetchProjectIcons(projects);
    assert.equal(calls.length, 4);
    selectMachine(machine("B"));
    for (const finish of pending.splice(0)) finish();
    await settle();
    assert.equal(calls.length, 4, "the queued A request must not fetch from B");
    assert.equal(icons.peekProjectIcon(projects[0]).status, "loading");
    selectMachine(machine("A"));
    icons.prefetchProjectIcons([projects[4]]);
    assert.equal(calls.at(-1)?.instance, "A");
    assert.equal(calls.at(-1)?.credentials, "omit");
    for (const finish of pending.splice(0)) finish();
    await settle();
    assert.equal(icons.peekProjectIcon(projects[4]).status, "ready");
    const refreshed: typeof import("../web/src/lib/project-icons.ts") = await import(
      new URL("../web/src/lib/project-icons.ts?persisted-refresh", import.meta.url).href
    );
    assert.equal(refreshed.peekProjectIcon(projects[4]).status, "ready");
    assert.equal(calls.length, 5, "the refresh cache is ready before any fetch");
    selectMachine(null);
    assert.equal(refreshed.peekProjectIcon(projects[4]).status, "loading");
    icons.prefetchProjectIcons([projects[4]]);
    assert.equal(calls.at(-1)?.url, "/api/project-icon?projectId=machine-4");
    assert.equal(calls.at(-1)?.instance, null);
    assert.equal(calls.at(-1)?.credentials, undefined);
    for (const finish of pending.splice(0)) finish();
    await settle();
  } finally {
    selectMachine(null);
    globalThis.fetch = realFetch;
    if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("a remote project's icon never reads a host icon with the same project id", () => {
  const remote = {
    id: "a",
    title: "Remote A",
    faviconPath: "/a/favicon.png",
    environmentId: "remote",
    location: "remote" as const,
  };
  prefetchProjectIcons([remote]);
  assert.equal(peekProjectIcon(remote).status, "missing");
});
