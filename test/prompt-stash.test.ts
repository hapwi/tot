import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { PromptStash } from "../src/prompt-stash.ts";
import {
  createPromptStashSync,
  type PromptStashSyncEntry,
} from "./fixtures/legacy-client-stash-sync.ts";

type Entry = PromptStashSyncEntry & { prompt: string; attachments: []; droppedImageNames: [] };
const entry = (id: string, minute: number, extra: Partial<Entry> = {}): Entry => ({
  id,
  createdAt: `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`,
  prompt: `prompt ${id}`,
  attachments: [],
  droppedImageNames: [],
  ...extra,
});

function instance(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-prompt-stash-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const stash = new PromptStash(store);
  const online = { value: true };
  const request = async (path: string, init?: RequestInit) => {
    if (!online.value) throw new TypeError("offline");
    const url = new URL(path, "http://tot.test");
    try {
      const body =
        init?.method === "POST"
          ? stash.apply(JSON.parse(String(init.body)))
          : stash.read(
              url.searchParams.has("revision") ? Number(url.searchParams.get("revision")) : null,
            );
      return Response.json(body);
    } catch (error) {
      return Response.json({ error: String(error) }, { status: 400 });
    }
  };
  return { stash, online, request };
}

function client(
  request: (path: string, init?: RequestInit) => Promise<Response>,
  local: Entry[],
  disk = new Map<string, string>(),
) {
  let entries = local;
  const sync = createPromptStashSync<Entry>({
    endpoint: "/api/prompt-stash",
    maxEntries: 20,
    storageKey: "sync",
    storage: {
      getItem: (key) => disk.get(key) ?? null,
      setItem: (key, value) => void disk.set(key, value),
    },
    request,
    getEntries: () => entries,
    replaceEntries: (next) => void (entries = next),
    decodeEntries: (next) => next as Entry[],
  });
  return {
    sync,
    disk,
    entries: () => entries,
    ids: () => entries.map(({ id }) => id),
    stash(value: Entry) {
      entries = [value, ...entries];
      sync.put(value.id);
    },
    take(id: string) {
      entries = entries.filter((value) => value.id !== id);
      sync.remove(id);
    },
    finalize(id: string) {
      entries = entries.map((value) =>
        value.id === id ? { ...value, pendingImageCount: 0 } : value,
      );
      sync.put(id);
    },
  };
}

test("two clients of one instance see saved, restored and deleted stashes", async (t) => {
  const { request } = instance(t);
  const desktop = client(request, []);
  const phone = client(request, []);
  desktop.stash(entry("a", 1));
  await desktop.sync.sync();
  await phone.sync.sync();
  assert.deepEqual(phone.ids(), ["a"]);
  phone.stash(entry("b", 2));
  await phone.sync.sync();
  await desktop.sync.sync();
  assert.deepEqual(desktop.ids(), ["b", "a"]);
  desktop.take("a");
  await desktop.sync.sync();
  await phone.sync.sync();
  assert.deepEqual(phone.ids(), ["b"]);
});

test("existing per-client stashes merge by id without loss or duplicates", async (t) => {
  const { request, stash } = instance(t);
  const shared = entry("shared", 3);
  const desktop = client(request, [shared, entry("desktop-only", 1)]);
  const browser = client(request, [shared, entry("browser-only", 2)]);
  await desktop.sync.sync();
  await browser.sync.sync();
  await desktop.sync.sync();
  const expected = ["shared", "browser-only", "desktop-only"];
  assert.deepEqual(desktop.ids(), expected);
  assert.deepEqual(browser.ids(), expected);
  const revision = stash.read(null).revision;
  await desktop.sync.sync();
  await browser.sync.sync();
  assert.equal(stash.read(null).revision, revision);
});

test("offline stashes stay local and sync once the instance is reachable", async (t) => {
  const { request, online, stash } = instance(t);
  const phone = client(request, []);
  online.value = false;
  phone.stash(entry("offline", 1));
  await phone.sync.sync();
  assert.deepEqual(phone.ids(), ["offline"]);
  online.value = true;
  await phone.sync.sync();
  assert.deepEqual(
    stash.read(null).entries?.map(({ id }) => id),
    ["offline"],
  );
});

test("a removed stash is not resurrected by a stale client and the list stays bounded", async (t) => {
  const { request, stash } = instance(t);
  const stale = client(request, [entry("gone", 1)]);
  stash.apply({ remove: ["gone"] });
  await stale.sync.sync();
  assert.deepEqual(stale.ids(), []);
  for (let minute = 0; minute < 25; minute++) stash.apply({ put: [entry(`n${minute}`, minute)] });
  const entries = stash.read(null).entries ?? [];
  assert.equal(entries.length, 20);
  assert.equal(entries.at(-1)?.id, "n5");
  stash.apply({ put: [entry("n0", 0)] });
  assert.equal(stash.read(null).entries?.length, 20);
  assert.ok(!stash.read(null).entries?.some(({ id }) => id === "n0"));
});

test("an entry still encoding images is shared only once finalized", async (t) => {
  const { request, stash } = instance(t);
  const desktop = client(request, []);
  desktop.stash(entry("img", 1, { pendingImageCount: 1 }));
  await desktop.sync.sync();
  assert.deepEqual(stash.read(null).entries, []);
  desktop.finalize("img");
  await desktop.sync.sync();
  assert.deepEqual(
    stash.read(null).entries?.map(({ id }) => id),
    ["img"],
  );
});

for (const status of [400, 413]) {
  test(`an entry the instance rejects with ${status} stays local and does not block valid entries`, async (t) => {
    const { request, stash } = instance(t);
    const posted: string[] = [];
    const rejecting: typeof request = async (path, init) => {
      if (init?.method === "POST") {
        const { put = [] } = JSON.parse(String(init.body)) as { put?: Entry[] };
        posted.push(...put.map(({ id }) => id));
        if (put.some(({ id }) => id === "bad")) return Response.json({}, { status });
      }
      return request(path, init);
    };
    const other = client(request, []);
    other.stash(entry("remote", 5));
    await other.sync.sync();

    // An existing local entry is migrated, rejected, and kept beside valid ones.
    const desktop = client(rejecting, [entry("good", 2), entry("bad", 1)]);
    await desktop.sync.sync();
    assert.deepEqual(desktop.ids(), ["remote", "good", "bad"]);
    assert.deepEqual(
      stash.read(null).entries?.map(({ id }) => id),
      ["remote", "good"],
    );

    // A valid stash saved afterwards still syncs and the rejected one is not resent.
    posted.length = 0;
    desktop.stash(entry("later", 6));
    other.stash(entry("other-later", 7));
    await other.sync.sync();
    await desktop.sync.sync();
    assert.deepEqual(desktop.ids(), ["other-later", "later", "remote", "good", "bad"]);
    assert.deepEqual(posted, ["later"]);
    assert.deepEqual(
      stash.read(null).entries?.map(({ id }) => id),
      ["other-later", "later", "remote", "good"],
    );

    // After a reload the rejected entry is still local and still not resent.
    posted.length = 0;
    const reloaded = client(rejecting, desktop.entries(), desktop.disk);
    other.stash(entry("after-reload", 8));
    await other.sync.sync();
    await reloaded.sync.sync();
    assert.deepEqual(reloaded.ids(), [
      "after-reload",
      "other-later",
      "later",
      "remote",
      "good",
      "bad",
    ]);
    assert.deepEqual(posted, []);

    // Deleting a rejected entry removes it for good; re-saving it tries again.
    reloaded.take("bad");
    await reloaded.sync.sync();
    assert.ok(!reloaded.ids().includes("bad"));
    reloaded.stash(entry("bad", 1));
    await reloaded.sync.sync();
    assert.deepEqual(
      posted.filter((id) => id === "bad"),
      ["bad"],
    );
    assert.ok(reloaded.ids().includes("bad"));
  });
}

test("the instance rejects malformed stashes and only returns entries when the client is stale", (t) => {
  const { stash } = instance(t);
  assert.throws(() => stash.apply({ put: [{ id: "x" }] }), /not valid/);
  const { revision } = stash.apply({ put: [entry("a", 1)] });
  assert.deepEqual(stash.read(revision), { revision });
  assert.equal(stash.read(revision - 1).entries?.length, 1);
});
