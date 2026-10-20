import { Store } from "../src/store.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectIcon } from "../src/project-icons.ts";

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
  assert.equal(projectIcon(store, "p")!.type, "image/x-icon");
  assert.equal(projectIcon(store, "other"), null);
  connect("https://remote.example.test");
  assert.equal(projectIcon(store, "p"), null);
  connect("http://127.0.0.1:3773");
  const outside = join(dir, "private.png");
  writeFileSync(outside, "private");
  const link = join(root, "link.png");
  symlinkSync(outside, link);
  project.faviconPath = link;
  discover();
  assert.equal(projectIcon(store, "p"), null);
  project.faviconPath = null;
  discover();
  assert.equal(projectIcon(store, "p"), null);
});
