import test from "node:test";
import assert from "node:assert/strict";
import { DesktopUpdates, BACKGROUND_CHECK_MIN_AGE_MS } from "../desktop/updates.ts";
import { DesktopReleases, publishedRelease, interveningReleases, type DesktopRelease } from "../src/desktop-releases.ts";

const release = (version: string, extra = {}): DesktopRelease => ({
  id: 1, tag_name: `v${version}`, draft: false, prerelease: false,
  published_at: "2026-11-02", assets: [], body: `- Change ${version}`, ...extra,
});

test("an available offer expires and advances directly across multiple versions", async () => {
  let now = 1000;
  let target = "0.8.1";
  let calls = 0;
  const app = new DesktopUpdates({
    version: "0.8.0", origin: "http://fixture", automatic: false,
    now: () => now, emit: () => {}, createUpdater: async () => { throw Error("unused"); },
    fetch: async () => {
      calls++;
      return Response.json({ available: true, version: target,
        releaseUrl: `https://github.com/hapwi/tot/releases/tag/v${target}` });
    },
  });
  assert.equal((await app.check({ background: true })).version, "0.8.1");
  target = "0.8.3";
  await app.check({ background: true });
  assert.equal(calls, 1);
  now += BACKGROUND_CHECK_MIN_AGE_MS;
  assert.equal((await app.check({ background: true })).version, "0.8.3");
  assert.equal(calls, 2);
});

test("stable selection excludes prerelease flags and notes exclude other channels", () => {
  const releases = [release("0.8.1"), release("0.8.2"), release("0.9.0", { prerelease: true }), release("0.8.3", { draft: true })];
  assert.equal(publishedRelease(releases)?.tag_name, "v0.8.2");
  assert.deepEqual(interveningReleases(releases, "0.8.0", "0.8.2").map(r => r.version), ["0.8.2", "0.8.1"]);
  assert.deepEqual(interveningReleases(releases, "0.8.2", "0.8.2"), []);
});

test("an explicit host refresh bypasses recent metadata and fetches all pages without caching", async (t) => {
  let target = "0.8.1";
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_input, init) => {
    calls++;
    assert.equal(init.cache, "no-store");
    return Response.json([release(target)]);
  });
  const host = new DesktopReleases("unused");
  assert.equal((await host.view("0.8.0")).version, "0.8.1");
  target = "0.8.2";
  assert.equal((await host.view("0.8.0")).version, "0.8.1");
  assert.equal((await host.view("0.8.0", { refresh: true })).version, "0.8.2");
  assert.equal((await host.view("0.8.2")).available, false);
  assert.equal(calls, 2);
});
