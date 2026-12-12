import test from "node:test";
import assert from "node:assert/strict";
import { DesktopUpdates, BACKGROUND_CHECK_MIN_AGE_MS } from "../desktop/updates.ts";
import {
  DesktopReleases,
  publishedRelease,
  interveningReleases,
  type DesktopRelease,
} from "../src/desktop-releases.ts";

const release = (version: string, extra = {}): DesktopRelease => ({
  id: 1,
  tag_name: `v${version}`,
  draft: false,
  prerelease: false,
  published_at: "2026-11-02",
  assets: [],
  body: `- Change ${version}`,
  ...extra,
});

test("an available offer expires and advances directly across multiple versions", async () => {
  let now = 1000;
  let target = "0.8.1";
  let calls = 0;
  const app = new DesktopUpdates({
    version: "0.8.0",
    origin: "http://fixture",
    automatic: false,
    now: () => now,
    emit: () => {},
    createUpdater: async () => {
      throw Error("unused");
    },
    fetch: async () => {
      calls++;
      return Response.json({
        available: true,
        version: target,
        releaseUrl: `https://github.com/hapwi/tot/releases/tag/v${target}`,
      });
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
  const releases = [
    release("0.8.1"),
    release("0.8.2"),
    release("0.9.0", { prerelease: true }),
    release("0.8.3", { draft: true }),
  ];
  assert.equal(publishedRelease(releases)?.tag_name, "v0.8.2");
  assert.deepEqual(
    interveningReleases(releases, "0.8.0", "0.8.2").map((r) => r.version),
    ["0.8.2", "0.8.1"],
  );
  assert.deepEqual(interveningReleases(releases, "0.8.2", "0.8.2"), []);
});

test("an explicit host refresh bypasses recent metadata and fetches all pages without caching", async (t) => {
  let target = "0.8.1";
  let calls = 0;
  t.mock.method(
    globalThis,
    "fetch",
    async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      calls++;
      assert.equal(init?.cache, "no-store");
      return Response.json([release(target)]);
    },
  );
  const host = new DesktopReleases("unused");
  assert.equal((await host.view("0.8.0")).version, "0.8.1");
  target = "0.8.2";
  assert.equal((await host.view("0.8.0")).version, "0.8.1");
  assert.equal((await host.view("0.8.0", { refresh: true })).version, "0.8.2");
  assert.equal((await host.view("0.8.2")).available, false);
  assert.equal(calls, 2);
});

test("release catalog paginates before selecting the newest version", async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0]) => {
    urls.push(String(input));
    return urls.length === 1
      ? Response.json([release("0.8.1")], {
          headers: { link: '<https://api.github.com/repos/hapwi/tot-releases/releases?page=2>; rel="next"' },
        })
      : Response.json([release("0.8.2")]);
  });
  const view = await new DesktopReleases("unused").view("0.8.0");
  assert.equal(view.version, "0.8.2");
  assert.deepEqual(
    view.releases?.map((r) => r.version),
    ["0.8.2", "0.8.1"],
  );
  assert.equal(urls.length, 2);
});

test("note groups tolerate malformed metadata, deduplicate, sort, and retain target fallback", async () => {
  const { updateReleaseNotes } = await import("../desktop/updates.ts");
  assert.deepEqual(
    updateReleaseNotes(
      [
        null,
        {},
        { version: "0.8.0", notes: "- Current" },
        { version: "0.9.0", notes: "- Future" },
        { version: "9.0.0-alpha.1" },
        { version: "0.8.1", notes: "- First" },
        { version: "0.8.1", notes: "- First" },
        { version: "0.8.2", notes: null },
      ],
      "0.8.0",
      "0.8.2",
      "- Latest",
    ),
    [
      { version: "0.8.2", notes: { items: ["Latest"], more: 0 } },
      { version: "0.8.1", notes: { items: ["First"], more: 0 } },
    ],
  );
  assert.deepEqual(updateReleaseNotes([], "0.8.0", "0.8.2", null), [
    { version: "0.8.2", notes: undefined },
  ]);
});

test("a stale or wrong-channel host offer cannot initialize an installer", async () => {
  for (const target of ["0.8.0", "0.7.0", "9.0.0-alpha.1"]) {
    const app = new DesktopUpdates({
      version: "0.8.0",
      origin: "http://fixture",
      automatic: true,
      emit: () => {},
      createUpdater: async () => assert.fail("invalid target must not create installer"),
      fetch: async () =>
        Response.json({
          available: true,
          version: target,
          releaseUrl: `https://github.com/hapwi/tot/releases/tag/v${target}`,
        }),
    });
    assert.equal((await app.check()).error, "The Tot host returned an invalid release identity.");
  }
});

test("one install click supersedes a downloaded offer and installs only the latest release", async () => {
  let target = "0.8.1";
  const downloaded: string[] = [];
  const installed: string[] = [];
  const app = new DesktopUpdates({
    version: "0.8.0",
    origin: "http://fixture",
    automatic: false,
    emit: () => {},
    createUpdater: async () => assert.fail("using Mac installer"),
    mac: {
      unavailable: null,
      create: (version) => ({
        download: async () => {
          downloaded.push(version);
        },
        install: async () => {
          installed.push(version);
        },
      }),
    },
    fetch: async () =>
      Response.json({
        available: true,
        version: target,
        releaseUrl: `https://github.com/hapwi/tot/releases/tag/v${target}`,
      }),
  });
  await app.check();
  await app.download();
  target = "0.8.3";
  await app.applyOffer("install");
  assert.deepEqual(downloaded, ["0.8.1", "0.8.3"]);
  assert.deepEqual(installed, ["0.8.3"]);
});

test("public feed supports both pre-migration and current Rune clients", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0]) => {
    assert.equal(String(url), "https://api.github.com/repos/hapwi/tot-releases/releases?per_page=100");
    return Response.json([release("2.20.0")]);
  });
  const catalog = new DesktopReleases("unused");
  assert.equal((await catalog.view("2.18.2")).releaseUrl, "https://github.com/hapwi/tot/releases/tag/v2.20.0");
  assert.equal((await catalog.view("2.19.0")).releaseUrl, "https://github.com/hapwi/tot-releases/releases/tag/v2.20.0");
});
