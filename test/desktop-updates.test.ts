import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { DesktopUpdates, releaseNotes } from "../desktop/updates.ts";
import {
  interveningReleases,
  DesktopReleases,
  alphaVersion,
  newerVersion,
  publishedAlpha,
  publishedRelease,
  releaseAsset,
  type DesktopRelease,
} from "../src/desktop-releases.ts";

test("release selection ignores drafts and unrelated channels, and compares alpha counters numerically", () => {
  const release = (version: string, draft = false): DesktopRelease => ({
    id: 1,
    tag_name: `v${version}`,
    draft,
    prerelease: true,
    published_at: "2026-10-21",
    assets: [],
  });
  assert.equal(
    publishedAlpha([
      release("0.4.0-alpha.9"),
      release("0.4.0-alpha.10"),
      release("0.4.0-alpha.11", true),
      release("1.0.0-beta.1"),
    ])?.tag_name,
    "v0.4.0-alpha.10",
  );
  assert.equal(newerVersion("0.4.0-alpha.9", "0.4.0-alpha.10"), false);
  assert.equal(newerVersion("0.4.0-alpha.10", "0.4.0-alpha.10"), false);
  assert.equal(alphaVersion("0.4.0-alpha.01"), null);
  const unflagged = { ...release("0.5.0-alpha.10"), prerelease: false };
  assert.equal(publishedAlpha([release("0.5.0-alpha.9"), unflagged]), unflagged);
  assert.equal(publishedAlpha([{ ...unflagged, draft: true }]), null);
  assert.equal(publishedAlpha([{ ...unflagged, published_at: null }]), null);
  assert.equal(publishedAlpha([{ ...unflagged, tag_name: "v0.5.0" }]), null);
  const r = release("0.4.0-alpha.10");
  r.assets = [{ id: 2, name: "Tot-0.4.0-alpha.10-linux-x64.AppImage", size: 10 }];
  assert.equal(releaseAsset(r, r.assets[0].name).id, 2);
  for (const invalid of [
    "../secret",
    "install.sh",
    "Tot-0.4.0-alpha.9-linux-x64.AppImage",
    "https://foreign.invalid/file",
  ])
    assert.throws(() => releaseAsset(r, invalid));
});

function fixture(
  automatic = true,
  beforeInstall?: (version: string) => Promise<void>,
  targetVersion = "0.4.0-alpha.11",
  currentVersion = "0.4.0-alpha.10",
  afterInstallFailure?: (version: string) => Promise<void>,
  prepareInstall?: (file: string) => Promise<void>,
) {
  class Updater extends EventEmitter {
    autoDownload = true;
    autoInstallOnAppQuit = true;
    allowPrerelease = false;
    allowDowngrade = true;
    disableDifferentialDownload = false;
    channel = "latest";
    installed = false;
    async checkForUpdates() {
      return { updateInfo: { version: targetVersion } };
    }
    async downloadUpdate() {
      this.emit("download-progress", { percent: 55.5 });
      this.emit("update-downloaded");
    }
    quitAndInstall(silent: boolean, runAfter: boolean) {
      assert.equal(silent, false);
      assert.equal(runAfter, true);
      this.installed = true;
    }
  }
  const updater = new Updater();
  const states: string[] = [];
  let feed = "";
  const updates = new DesktopUpdates({
    version: currentVersion,
    origin: "https://host.invalid",
    automatic,
    beforeInstall,
    prepareInstall,
    afterInstallFailure,
    emit: (state) => states.push(state.phase),
    createUpdater: async (url) => {
      feed = url;
      return updater;
    },
    fetch: async () =>
      Response.json({
        available: true,
        version: targetVersion,
        releaseUrl: `https://github.com/hapwi/tot/releases/tag/v${targetVersion}`,
        notes:
          "- First [change](https://x.invalid) with `code`\nInstall the app.\n- Second <b>change</b>",
      }),
  });
  return { updater, updates, states, feed: () => feed };
}
test("Linux updates pin the selected release and require download before explicit restart", async () => {
  const f = fixture();
  assert.throws(() => f.updates.install());
  assert.equal((await f.updates.check()).phase, "available");
  assert.equal(f.feed(), "0.4.0-alpha.11");
  assert.equal(f.updater.disableDifferentialDownload, false);
  assert.equal(f.updater.autoInstallOnAppQuit, false);
  assert.equal(f.updater.allowDowngrade, false);
  assert.equal(f.updater.autoDownload, false);
  assert.equal((await f.updates.download()).phase, "ready");
  assert.equal(f.updater.installed, false);
  f.updates.install();
  assert.equal(f.updater.installed, true);
  // Install reports its steps right away instead of waiting silently for the restart.
  assert.equal(f.updates.state.installStage, "restarting");
  assert.deepEqual(f.states, [
    "checking",
    "available",
    "downloading",
    "downloading",
    "downloading",
    "ready",
    "ready",
    "ready",
  ]);
});
test("the host stays available until AppImage extraction is finished", async () => {
  const order: string[] = [];
  let finishExtraction!: () => void;
  const f = fixture(
    true,
    async () => {
      order.push("save host");
    },
    undefined,
    undefined,
    undefined,
    async () => {
      order.push("extract");
      await new Promise<void>((resolve) => {
        finishExtraction = resolve;
      });
    },
  );
  f.updater.downloadUpdate = async () => {
    f.updater.emit("update-downloaded", { downloadedFile: "Tot.AppImage" });
  };
  await f.updates.check();
  await f.updates.download();
  const installed = f.updates.install();
  assert.deepEqual(order, ["extract"]);
  assert.equal(f.updates.state.installStage, "preparing");
  assert.equal(f.updater.installed, false);
  finishExtraction();
  await installed;
  assert.deepEqual(order, ["extract", "save host"]);
  assert.equal(f.updater.installed, true);
});
test("download progress broadcasts visible changes and ignores events after completion", async () => {
  const { updater, updates, states } = fixture();
  updater.downloadUpdate = async () => {
    const count = states.length;
    for (const percent of [55, 55.1, 55.4, NaN, 99.8, 100, 100])
      updater.emit("download-progress", { percent });
    assert.equal(states.length - count, 3, "55%, rounded 100%, then verifying");
    assert.equal(updates.state.downloadStage, "verifying");
    updater.emit("update-downloaded");
    const ready = updates.state;
    updater.emit("download-progress", { percent: 12 });
    assert.equal(updates.state, ready);
  };
  await updates.check();
  assert.equal((await updates.download()).phase, "ready");
});

test("local host waiting state survives independent app-update checks", async () => {
  const { updates } = fixture();
  const hostUpdate = {
    phase: "waiting" as const,
    version: "0.6.0-alpha.4",
    reason: "Waiting for current turn",
  };
  updates.setHostUpdate(hostUpdate);
  await updates.check();
  assert.deepEqual(updates.state.hostUpdate, hostUpdate);
  updates.setHostUpdate(undefined);
  assert.equal(updates.state.hostUpdate, undefined);
  assert.equal(updates.state.phase, "available");
});
test("unsigned Mac updates remain manual and a mismatched feed cannot install", async () => {
  const f = fixture(false);
  assert.equal((await f.updates.check()).mode, "download");
  assert.equal(f.feed(), "");
  await assert.rejects(f.updates.download());
  assert.throws(() => f.updates.install());
  const mismatch = fixture();
  mismatch.updater.checkForUpdates = async () => ({ updateInfo: { version: "0.4.0-alpha.12" } });
  assert.equal((await mismatch.updates.check()).phase, "error");
  assert.throws(() => mismatch.updates.install());
});
test("background checks retry errors even when a recent answer is cached", async () => {
  let calls = 0;
  const updates = new DesktopUpdates({
    version: "0.17.2",
    origin: "http://127.0.0.1:4317",
    automatic: false,
    now: () => 1000,
    emit: () => {},
    createUpdater: async () => {
      throw new Error("No update offered");
    },
    fetch: async () => {
      calls++;
      if (calls === 2) throw new TypeError("fetch failed");
      return Response.json({ available: false });
    },
  });
  await updates.check({ background: true });
  assert.equal((await updates.check()).phase, "error");
  assert.equal((await updates.check({ background: true })).phase, "current");
  assert.equal(calls, 3);
});

test("background checks reuse offered and recent answers; failed downloads retry without a new check", async () => {
  let now = 0;
  let calls = 0;
  const f = fixture();
  const updates = new DesktopUpdates({
    version: "0.4.0-alpha.10",
    origin: "https://host.invalid",
    automatic: true,
    now: () => now,
    emit: () => {},
    createUpdater: async () => f.updater,
    fetch: async () => {
      calls++;
      return Response.json({
        available: calls === 1 ? false : true,
        version: "0.4.0-alpha.11",
        releaseUrl: "https://github.com/hapwi/tot/releases/tag/v0.4.0-alpha.11",
      });
    },
  });
  assert.equal((await updates.check({ background: true })).phase, "current");
  now = 9 * 60 * 1000;
  await updates.check({ background: true });
  assert.equal(calls, 1);
  now = 11 * 60 * 1000;
  assert.equal((await updates.check({ background: true })).phase, "available");
  await updates.check({ background: true });
  assert.equal(calls, 2);
  f.updater.downloadUpdate = async () => {
    throw new Error("network");
  };
  assert.equal((await updates.download()).errorContext, "download");
  f.updater.downloadUpdate = async () => {
    f.updater.emit("update-downloaded");
  };
  assert.equal((await updates.download()).phase, "ready");
  assert.equal(calls, 2);
});
test("release notes keep only bounded plain bullets", () => {
  assert.deepEqual(
    releaseNotes(
      "Intro\n- [A](http://x.invalid) **b**\n* <img src=x> c\u202e\n  \n- <script>alert(1)</script>d",
    ),
    { items: ["A b", "c", "d"], more: 0 },
  );
  assert.equal(releaseNotes("No bullets here."), undefined);
  assert.equal(releaseNotes(null), undefined);
  assert.deepEqual(
    releaseNotes(Array.from({ length: 50 }, (_, i) => `- n${i}`).join("\n"))?.more,
    10,
  );
});
test("release notes keep full ordinary bullets and cap extremes at a word", () => {
  const ordinary = `${"word ".repeat(70)}end`;
  assert.equal(releaseNotes(`- ${ordinary}`)?.items[0], ordinary);
  const extreme = releaseNotes(`- ${"word ".repeat(1000)}`)?.items[0] ?? "";
  assert.ok(extreme.endsWith("word…") && extreme.length < 1201);
});
test("release notes select only the offered version from a full changelog", () => {
  const changelog = [
    "# Changelog",
    "## Unreleased",
    "Candidate: 0.5.0-alpha.8",
    "- Eight",
    "## 0.5.0-alpha.7 - 2026-10-22",
    "- Seven",
    "## 0.5.0-alpha.6 - 2026-10-22",
    "- Six",
  ].join("\n");
  assert.deepEqual(releaseNotes(changelog, "0.5.0-alpha.7"), { items: ["Seven"], more: 0 });
  assert.deepEqual(releaseNotes(changelog, "0.5.0-alpha.8"), { items: ["Eight"], more: 0 });
  assert.equal(releaseNotes(changelog, "0.5.0-alpha.9"), undefined);
  assert.deepEqual(releaseNotes("- Flat release", "0.5.0-alpha.7"), {
    items: ["Flat release"],
    more: 0,
  });
});
function macUpdates(unavailable: string | null, installer: { failDownload?: boolean } = {}) {
  const log: string[] = [];
  const requested: string[] = [];
  const updates = new DesktopUpdates({
    version: "0.4.0-alpha.10",
    origin: "https://host.invalid",
    automatic: false,
    emit: (state) => log.push(state.phase),
    createUpdater: async () => assert.fail("Mac must not use electron-updater"),
    mac: {
      unavailable,
      create: (version) => ({
        async download(progress) {
          assert.equal(version, "0.4.0-alpha.11");
          progress(40);
          if (installer.failDownload) {
            installer.failDownload = false;
            throw new Error("host unreachable");
          }
        },
        async install() {
          log.push("install");
        },
      }),
    },
    fetch: async (input) =>
      (requested.push(String(input)), String(input)).includes("/v0.4.0-alpha.11/")
        ? new Response("")
        : Response.json({
            available: true,
            version: "0.4.0-alpha.11",
            releaseUrl: "https://github.com/hapwi/tot/releases/tag/v0.4.0-alpha.11",
          }),
  });
  return { updates, log };
}
test("Mac updates download first and install only on the second explicit action", async () => {
  const { updates, log } = macUpdates(null, { failDownload: true });
  assert.equal(updates.state.mode, "automatic");
  assert.throws(() => updates.install());
  assert.equal((await updates.check()).phase, "available");
  assert.equal((await updates.download()).errorContext, "download");
  assert.equal(updates.state.version, "0.4.0-alpha.11");
  assert.equal((await updates.download()).phase, "ready");
  assert.equal(log.includes("install"), false);
  await updates.install();
  assert.equal(log.at(-1), "install");
});
test("a Mac that cannot replace itself opens the release page and says why", async () => {
  const { updates } = macUpdates("Move Tot.app to Applications.");
  assert.equal(updates.state.mode, "download");
  assert.equal(updates.state.manualReason, "Move Tot.app to Applications.");
  assert.equal((await updates.check()).phase, "available");
  await assert.rejects(updates.download());
});

test("version notes prefer the release heading and drop multiline script content", () => {
  assert.deepEqual(
    releaseNotes(
      "## Unreleased\nCandidate: 1.0.0-alpha.1\n- Pending\n## 1.0.0-alpha.1\n- Published\n<script>\n- Hidden\n</script>",
      "1.0.0-alpha.1",
    ),
    { items: ["Published"], more: 0 },
  );
});

test("update notes include every published intervening alpha in version order", async (t) => {
  const release = (n: number, extra = {}) => ({
    id: n,
    tag_name: `v0.6.0-alpha.${n}`,
    draft: false,
    prerelease: true,
    published_at: "2026-10-22",
    assets: [],
    body: `## 0.6.0-alpha.${n}\n- Change ${n}\n## 0.6.0-alpha.1\n- Old`,
    ...extra,
  });
  const releases = [
    release(2),
    release(3),
    release(4, { body: null }),
    release(5, { draft: true }),
    release(6, { published_at: null }),
    release(7, { tag_name: "v0.6.0-beta.7" }),
  ];
  assert.deepEqual(
    interveningReleases(releases, "0.6.0-alpha.2", "0.6.0-alpha.4").map((r) => r.version),
    ["0.6.0-alpha.4", "0.6.0-alpha.3"],
  );
  t.mock.method(globalThis, "fetch", async () => Response.json(releases));
  const host = new DesktopReleases("unused");
  const view = await host.view("0.6.0-alpha.2");
  const app = new DesktopUpdates({
    version: "0.6.0-alpha.2",
    origin: "http://fixture",
    automatic: false,
    emit: () => {},
    createUpdater: async () => {
      throw Error("No installer");
    },
    fetch: async () => Response.json(view),
  });
  const state = await app.check();
  assert.deepEqual(state.releases, [
    { version: "0.6.0-alpha.4", notes: undefined },
    { version: "0.6.0-alpha.3", notes: { items: ["Change 3"], more: 0 } },
  ]);
});

test("app replacement waits for durable coordinated authorization and refuses if it cannot be saved", async () => {
  let release!: () => void;
  let calls = 0;
  const f = fixture(true, async (version) => {
    assert.equal(version, "0.4.0-alpha.11");
    calls++;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  await f.updates.check();
  await f.updates.download();
  const installing = f.updates.install();
  const duplicate = f.updates.install();
  assert.equal(f.updater.installed, false);
  assert.equal(calls, 1);
  release();
  await Promise.all([installing, duplicate]);
  assert.equal(f.updater.installed, true);
  const failed = fixture(true, async () => {
    throw Error("Cannot save update intent");
  });
  await failed.updates.check();
  await failed.updates.download();
  assert.equal((await failed.updates.install()).phase, "error");
  assert.equal(failed.updater.installed, false);
});

test("stale host offer requires a fresh check and cannot retry the superseded installer", async () => {
  const { hostUpdateTransport } = await import("../desktop/host-update-client.ts");
  const { changedUpdateOffer } = await import("../desktop/update-offer.ts");
  const transport = hostUpdateTransport("http://fixture", async () =>
    Response.json({ error: changedUpdateOffer }, { status: 409 }),
  );
  const f = fixture(true, async () => {
    await transport({ version: "0.4.0-alpha.11" });
  });
  await f.updates.check();
  await f.updates.download();
  const state = await f.updates.install();
  assert.equal(state.phase, "error");
  assert.equal(state.errorContext, "check");
  assert.equal(f.updater.installed, false);
  assert.throws(() => f.updates.install(), /Download the Tot update/);
  assert.equal((await f.updates.check()).phase, "available");
  assert.equal(f.updater.installed, false);
});

test("refused preparation does not replace the app and restores the host exactly once", async () => {
  const events: string[] = [];
  const f = fixture(
    true,
    async () => {
      events.push("pause");
      throw Error("Automatic continuation is disabled for active work.");
    },
    undefined,
    undefined,
    async () => {
      events.push("restore");
    },
  );
  await f.updates.check();
  await f.updates.download();
  const first = f.updates.install(),
    second = f.updates.install();
  const state = await first;
  await second;
  assert.deepEqual(events, ["pause", "restore"]);
  assert.equal(f.updater.installed, false);
  assert.equal(state.errorContext, "install");
  assert.match(state.error!, /continuation is disabled/);
});

test("a failed restart keeps the verified download; later checks do not discard it", async () => {
  let attempts = 0;
  const f = fixture(true, async () => {
    if (++attempts === 1)
      throw Error("The current host could not confirm its chat update boundary.");
  });
  await f.updates.check();
  await f.updates.download();
  const failed = await f.updates.install();
  assert.equal(failed.phase, "error");
  assert.equal(failed.errorContext, "install");
  assert.equal(f.updates.installable, true);
  const checked = await f.updates.check();
  assert.equal(checked.phase, "error");
  assert.equal(checked.errorContext, "install");
  assert.equal(checked.version, "0.4.0-alpha.11");
  const restarted = await f.updates.install();
  assert.equal(restarted.phase, "ready");
  assert.equal(restarted.installStage, "restarting");
  assert.equal(restarted.error, undefined);
  assert.equal(attempts, 2);
  assert.equal(f.updater.installed, true);
});

test("app replacement failure restores a paused host and retains both failures if recovery fails", async () => {
  for (const restoreFails of [false, true]) {
    const events: string[] = [];
    const f = fixture(
      true,
      async () => {
        events.push("sealed");
      },
      undefined,
      undefined,
      async () => {
        events.push("restore");
        if (restoreFails) throw Error("Previous host did not start");
      },
    );
    f.updater.quitAndInstall = () => {
      assert.deepEqual(events, ["sealed"]);
      events.push("replace");
      throw Error("App replacement refused");
    };
    await f.updates.check();
    await f.updates.download();
    const state = await f.updates.install();
    assert.deepEqual(events, ["sealed", "replace", "restore"]);
    assert.match(state.error!, /App replacement refused/);
    assert.equal(state.error!.includes("Previous host did not start"), restoreFails);
  }
});

test("a committed app replacement is not repeated and a later updater error restores the host", async () => {
  let prepares = 0,
    restores = 0;
  const f = fixture(
    true,
    async () => {
      prepares++;
    },
    undefined,
    undefined,
    async () => {
      restores++;
    },
  );
  await f.updates.check();
  await f.updates.download();
  await f.updates.install();
  await f.updates.install();
  assert.equal(prepares, 1);
  f.updater.emit("error", Error("Delayed install failure"));
  await f.updates.install(); // Await recovery without reinstalling or resending authorization.
  assert.equal(restores, 1);
  assert.equal(prepares, 1);
  assert.match(f.updates.state.error!, /Delayed install failure/);
});

test("stable releases supersede the historical alpha series without permitting stable downgrades", async () => {
  assert.equal(newerVersion("0.1.0", "0.6.0-alpha.37"), true);
  assert.equal(newerVersion("0.6.0-alpha.38", "0.1.0"), false);
  assert.equal(newerVersion("0.1.1", "0.1.0"), true);
  assert.equal(newerVersion("0.1.0", "0.1.1"), false);
  const release = (version: string): DesktopRelease => ({
    id: 1,
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    published_at: "2026-11-02",
    assets: [],
  });
  assert.equal(publishedRelease([release("0.6.0-alpha.37"), release("0.1.0")])?.tag_name, "v0.1.0");
  assert.equal(
    publishedRelease([{ ...release("0.1.1"), draft: true }, release("0.1.0")])?.tag_name,
    "v0.1.0",
  );
  for (const [current, target, transition] of [
    ["0.6.0-alpha.37", "0.1.0", true],
    ["0.1.0", "0.1.1", false],
  ] as const) {
    const f = fixture(true, undefined, target, current);
    assert.equal((await f.updates.check()).phase, "available");
    assert.equal(f.updater.channel, "latest");
    assert.equal(f.updater.allowDowngrade, transition);
    assert.equal(f.updater.installed, false);
    await f.updates.download();
    assert.equal(f.updates.state.phase, "ready");
    assert.equal(f.updater.installed, false);
  }
});

test("exact published release notes do not include drafts, mismatched tags or build metadata", async (t) => {
  const requests: string[] = [];
  const release = {
    id: 1, tag_name: "v2.1.3", draft: false, prerelease: false,
    published_at: "2026-12-07", assets: [],
    body: "### Desktop\n\n- Faster history.\n\nSource: build hash\nAttempt: local run",
  };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return Response.json(release);
  });
  const releases = new DesktopReleases("/unused/voice-notes");
  const published = { version: "2.1.3", notes: "### Desktop\n\n- Faster history." };
  assert.deepEqual(await releases.publishedNotes("2.1.3"), published);
  assert.deepEqual(await releases.publishedNotes("latest"), published);
  assert.equal(await releases.publishedNotes("2.1.4"), null);
  release.draft = true;
  assert.equal(await releases.publishedNotes("2.1.3"), null);
  assert.equal(await releases.publishedNotes("latest"), null);
  assert.equal(await releases.publishedNotes("../latest"), null);
  assert.deepEqual(requests.map((url) => new URL(url).pathname.split("/").at(-1)), ["v2.1.3", "latest", "v2.1.4", "v2.1.3", "latest"]);
});
