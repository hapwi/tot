import { Store } from "../src/store.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectIcon, projectIconVersion } from "../src/project-icons.ts";
import { Connections } from "../src/connections.ts";
import { StateFeed } from "../src/state-feed.ts";

test("project favicons use exact discovered metadata with a bounded root and fallback", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-icon-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "project");
  mkdirSync(root);
  const favicon = join(root, "favicon.ico");
  writeFileSync(favicon, "icon");
  const project: { id: string; workspaceRoot: string; faviconPath: string | null } = {
    id: "p",
    workspaceRoot: root,
    faviconPath: favicon,
  };
  const store = new Store(join(dir, "state"));
  t.after(() => store.close());
  const connect = (endpoint: string) =>
    store.set("connection", { endpoint, environmentId: "local" });
  const discover = () => store.set("discovery", { environmentId: "local", projects: [project] });
  connect("http://127.0.0.1:3773");
  discover();
  const connections = new Connections(store);
  const visibleVersion = () =>
    connections.discovery()?.projects.find((item) => item.id === "p")?.faviconVersion;
  assert.equal(projectIcon(store, "p")!.type, "image/x-icon");
  const version = projectIconVersion(store, "p", "local")!;
  assert.ok(version);
  assert.equal(visibleVersion(), version);
  assert.equal(projectIconVersion(store, "p", "local"), version);
  assert.equal(projectIcon(store, "p", "local", version)?.bytes.toString(), "icon");
  assert.equal(projectIcon(store, "p", "other", version), null);
  assert.equal(projectIconVersion(store, "p", "other"), null);
  writeFileSync(favicon, "updated icon");
  const changed = projectIconVersion(store, "p", "local")!;
  assert.notEqual(changed, version, "overwriting the same path invalidates its URL");
  assert.equal(
    visibleVersion(),
    changed,
    "fresh metadata publishes the new version without a path change",
  );
  assert.equal(
    projectIcon(store, "p", "local", version),
    null,
    "an old URL cannot cache new bytes",
  );
  assert.equal(projectIcon(store, "p", "local", changed)?.bytes.toString(), "updated icon");
  assert.equal(projectIcon(store, "other"), null);
  connect("https://remote.example.test");
  assert.equal(projectIcon(store, "p"), null);
  connect("http://127.0.0.1:3773");
  const outside = join(dir, "private.png");
  writeFileSync(outside, "private");
  const link = join(root, "link.png");
  symlinkSync(outside, link);
  rmSync(favicon);
  project.faviconPath = link;
  discover();
  assert.equal(projectIcon(store, "p"), null);
  project.faviconPath = null;
  discover();
  assert.equal(projectIcon(store, "p"), null);
  mkdirSync(join(root, "assets"));
  const asset = join(root, "assets", "hapstack-logo.png");
  writeFileSync(asset, "shipped icon");
  const manifest = (composerIcon: string) => writeFileSync(join(root, "plugin.json"),
    JSON.stringify({ extensions: { "com.openai": { interface: { composerIcon } } } }));
  manifest("./assets/hapstack-logo.png");
  project.faviconPath = join(root, "assets", "logo.png");
  discover();
  assert.equal(projectIcon(store, "p")?.bytes.toString(), "shipped icon");
  manifest("../private.png");
  assert.equal(projectIcon(store, "p"), null);
});

test("an open client's discovery can pick up a new icon, replace it and return to the folder", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-live-icon-"));
  const root = join(directory, "project");
  mkdirSync(root);
  const otherIcon = join(directory, "other-checkout.png");
  writeFileSync(otherIcon, "another project's icon");
  const store = new Store(join(directory, "state"));
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("connection", { endpoint: "http://127.0.0.1:3773", environmentId: "local" });
  store.set("discovery", {
    environmentId: "local",
    projects: [
      { id: "p", workspaceRoot: root, faviconPath: otherIcon },
      { id: "auto", workspaceRoot: root, faviconPath: null },
    ],
  });
  const connections = new Connections(store);
  const changes: string[][] = [];
  const feed = new StateFeed(
    {
      store,
      read: (topics = ["discovery"]) =>
        topics.includes("discovery") ? { discovery: connections.discovery() } : {},
    } as never,
    ({ topics }) => changes.push(topics),
  );
  t.after(() => feed.close());
  const published = () => connections.discovery()?.projects.find(({ id }) => id === "p");
  const tick = () => {
    feed.invalidate(["discovery"]);
    feed.flush();
  };
  assert.equal(published()?.faviconPath, null, "a foreign explicit path does not get served");
  assert.equal(projectIcon(store, "p"), null);
  tick();
  assert.deepEqual(changes, []);
  const favicon = join(root, "favicon.png");
  writeFileSync(favicon, "new icon");
  tick();
  const icon = published()!;
  assert.equal(icon.faviconPath, favicon);
  assert.ok(icon.faviconVersion);
  assert.equal(projectIcon(store, "p", "local", icon.faviconVersion)?.bytes.toString(), "new icon");
  assert.equal(projectIcon(store, "auto")?.bytes.toString(), "new icon");
  writeFileSync(favicon, "replacement icon");
  tick();
  assert.notEqual(published()?.faviconVersion, icon.faviconVersion);
  rmSync(favicon);
  tick();
  assert.equal(published()?.faviconPath, null);
  assert.deepEqual(changes, [["discovery"], ["discovery"], ["discovery"]]);
});
