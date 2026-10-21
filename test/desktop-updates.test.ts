import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { DesktopUpdates } from "../desktop/updates.ts";
import {
  alphaVersion,
  newerVersion,
  publishedAlpha,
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

function fixture(automatic = true) {
  class Updater extends EventEmitter {
    autoDownload = true;
    autoInstallOnAppQuit = true;
    allowPrerelease = false;
    allowDowngrade = true;
    disableDifferentialDownload = false;
    channel = "latest";
    installed = false;
    async checkForUpdates() {
      return { updateInfo: { version: "0.4.0-alpha.11" } };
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
    version: "0.4.0-alpha.10",
    origin: "https://host.invalid",
    automatic,
    emit: (state) => states.push(state.phase),
    createUpdater: async (url) => {
      feed = url;
      return updater;
    },
    fetch: async () =>
      Response.json({
        available: true,
        version: "0.4.0-alpha.11",
        releaseUrl: "https://github.com/hapwi/tot/releases/tag/v0.4.0-alpha.11",
      }),
  });
  return { updater, updates, states, feed: () => feed };
}
test("Linux updates pin the selected release and require download before explicit restart", async () => {
  const f = fixture();
  assert.throws(() => f.updates.install());
  assert.equal((await f.updates.check()).phase, "available");
  assert.equal(f.feed(), "https://host.invalid/api/desktop-updates/v0.4.0-alpha.11/");
  assert.equal(f.updater.autoInstallOnAppQuit, false);
  assert.equal(f.updater.allowDowngrade, false);
  assert.equal(f.updater.autoDownload, false);
  assert.equal((await f.updates.download()).phase, "ready");
  assert.equal(f.updater.installed, false);
  f.updates.install();
  assert.equal(f.updater.installed, true);
  assert.deepEqual(f.states, ["checking", "available", "downloading", "downloading", "ready"]);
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
