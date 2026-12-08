import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Store } from "../src/store.ts";
import {
  projectFiles,
  projectFile,
  projectContent,
  projectChanges,
  projectChangelogs,
  changedProjects,
} from "../src/workbench.ts";
import { browserUrl, serviceOrigin, trustedSender, previewBounds } from "../desktop/guards.ts";
import { macToolbarHoverContains } from "../desktop/browser-toolbar-geometry.ts";

test("project browser reads actual files and git changes and rejects escaped/secret/unauthorized paths", async () => {
  const parent = await mkdtemp(join(tmpdir(), "tot-workbench-"));
  const store = new Store(join(parent, "data"));
  try {
    const root = join(parent, "repo");
    await mkdir(root);
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/a.ts"), "export const x = 1;\n");
    await writeFile(join(root, ".env.local"), "TOKEN=hidden");
    await writeFile(join(parent, "outside"), "outside");
    await symlink(join(parent, "outside"), join(root, "escaped.txt"));
    await symlink(join(root, ".env.local"), join(root, "alias.txt"));
    execFileSync("git", ["init", "-q", root]);
    execFileSync("git", ["-C", root, "add", "src/a.ts"]);
    execFileSync("git", [
      "-C",
      root,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@localhost",
      "commit",
      "-qm",
      "baseline",
    ]);
    await writeFile(join(root, "src/a.ts"), "export const x = 2;\n");
    store.set("connection", { endpoint: "http://127.0.0.1:3773", environmentId: "local" });
    store.set("discovery", {
      environmentId: "local",
      projects: [{ id: "p", title: "Fixture", workspaceRoot: root }],
    });
    const listed = await projectFiles(store, "p");
    assert.deepEqual(
      listed.entries.map((x) => x.name),
      ["src"],
    );
    const file = await projectFile(store, "p", "src/a.ts");
    assert.equal(file.kind, "text");
    assert.equal(file.text, "export const x = 2;\n");
    for (const path of [
      "../outside",
      "/etc/passwd",
      ".env.local",
      "escaped.txt",
      "alias.txt",
      "C:\\secret",
    ])
      await assert.rejects(() => projectFile(store, "p", path));
    await assert.rejects(() => projectFiles(store, "unknown"));
    execFileSync("git", ["-C", root, "config", "diff.mnemonicPrefix", "true"]);
    const changes = await projectChanges(store, "p", "src/a.ts");
    assert.equal(changes.files.find((x) => x.path === "src/a.ts")?.status, "modified");
    assert.ok(typeof changes.diff === "string");
    assert.match(changes.diff, /^diff --git a\/src\/a\.ts b\/src\/a\.ts$/m);
    assert.match(changes.diff, /^-export const x = 1;$/m);
    assert.match(changes.diff, /\+export const x = 2/);
    // The owned-project import retains original IDs and a disabled local T3 catalog.
    const archive = "env-previous" as const;
    store.set("connection", { ...store.get("connection")!, owner: "tot" });
    store.set("environment-registry", {
      version: 1,
      remotes: [
        {
          slot: archive,
          endpoint: "http://127.0.0.1:3773",
          label: "Previous T3 work",
          enabled: false,
          addedAt: Date.now(),
        },
      ],
    });
    store.set(`connection:${archive}`, {
      endpoint: "http://127.0.0.1:3773",
      environmentId: "previous",
    });
    store.set(`discovery:${archive}`, {
      environmentId: "previous",
      projects: [{ id: "p", title: "Fixture", workspaceRoot: root }],
    });
    assert.equal(((await projectFile(store, "p", "src/a.ts")) as any).text, file.text);
    const inventory = await changedProjects(store);
    assert.equal(inventory.items[0]?.projectId, "p");
    assert.deepEqual(inventory.unavailable, []);
    store.set(`connection:${archive}`, {
      endpoint: "https://other.tail.ts.net",
      environmentId: "previous",
    });
    await assert.rejects(projectFiles(store, "p"), /another computer|ambiguous checkout/);
    store.set(`connection:${archive}`, {
      endpoint: "http://127.0.0.1:3773",
      environmentId: "previous",
    });
    store.set(`discovery:${archive}`, {
      environmentId: "previous",
      projects: [{ id: "p", title: "Fixture", workspaceRoot: parent }],
    });
    await assert.rejects(projectFiles(store, "p"), /another computer|ambiguous checkout/);
    assert.match((await changedProjects(store)).unavailable[0]?.error ?? "", /another computer/);
    store.set("environment-registry", { version: 1, remotes: [] });
    await writeFile(join(root, "src/a.ts"), "export const x = 1;\n");
    assert.deepEqual((await changedProjects(store)).items, []);
    await writeFile(join(root, "src/a.ts"), "export const x = 3;\nexport const y = 2;\n");
    assert.deepEqual((await changedProjects(store)).items, [
      { projectId: "p", title: "Fixture", additions: 2, deletions: 1, truncated: false },
    ]);

    await writeFile(join(root, "CHANGELOG.md"), "# Primary\n");
    await writeFile(join(root, "HISTORY.md"), "# Secondary\n");
    const listedChangelogs = await projectChangelogs(store, "p");
    assert.deepEqual(listedChangelogs.files, ["CHANGELOG.md", "HISTORY.md"]);
    assert.ok(!("file" in listedChangelogs));
    const bundled = await projectChangelogs(store, "p", {
      includeFile: true,
      preferredPath: "HISTORY.md",
    });
    assert.ok("file" in bundled && bundled.file?.kind === "text");
    assert.equal(bundled.file.path, "HISTORY.md");
    assert.equal(bundled.file.text, "# Secondary\n");
    const fallback = await projectChangelogs(store, "p", {
      includeFile: true,
      preferredPath: "../outside",
    });
    assert.ok("file" in fallback && fallback.file?.kind === "text");
    assert.equal(fallback.file.path, "CHANGELOG.md");
    assert.ok(changes.files.every((x) => !x.path.startsWith(".env")));
    await assert.rejects(() => projectChanges(store, "p", "--output=outside"));
    await writeFile(join(root, "binary"), Buffer.from([1, 0, 2]));
    assert.equal((await projectFile(store, "p", "binary")).kind, "unsupported");
    await writeFile(join(root, "large.txt"), "x".repeat(1024 * 1024 + 5));
    const large = await projectFile(store, "p", "large.txt");
    assert.equal(large.kind, "text");
    assert.equal(large.text.length, 1024 * 1024);
    assert.equal(large.truncated, true);
    await assert.rejects(() => projectContent(store, "p", "src/a.ts"));
  } finally {
    store.close();
    await rm(parent, { recursive: true, force: true });
  }
});

test("desktop controls reject guest/subframe IPC and unsafe navigation; clamp guest to app window", () => {
  const frame = { url: "http://127.0.0.1:4317/" },
    wc = { mainFrame: frame };
  assert.doesNotThrow(() =>
    trustedSender({ sender: wc, senderFrame: frame }, wc, "http://127.0.0.1:4317"),
  );
  assert.throws(() =>
    trustedSender({ sender: {}, senderFrame: frame }, wc, "http://127.0.0.1:4317"),
  );
  assert.throws(() =>
    trustedSender({ sender: wc, senderFrame: { url: frame.url } }, wc, "http://127.0.0.1:4317"),
  );
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://u:p@example.com",
    "http://127.0.0.1:4317",
    "http://localhost:4317",
  ])
    assert.throws(() => browserUrl(url, "http://127.0.0.1:4317"));
  assert.equal(browserUrl("localhost:5173"), "http://localhost:5173/");
  assert.equal(serviceOrigin("https://example.com"), "https://example.com");
  for (const origin of [
    "http://example.com",
    "https://u:p@example.com",
    "https://example.com/path",
    "https://example.com/?query=1",
    "https://example.com/#fragment",
  ])
    assert.throws(() => serviceOrigin(origin));
  assert.equal(serviceOrigin("http://127.0.0.1:4317"), "http://127.0.0.1:4317");
  assert.deepEqual(previewBounds({ x: -3, y: 50, width: 4000, height: 4000 }, [1000, 700]), {
    x: 0,
    y: 50,
    width: 1000,
    height: 650,
  });
  assert.throws(() => previewBounds({ x: 0, y: 0, width: NaN, height: 10 }, [1000, 700]));
});

test("Mac browser bounds snap inward at fractional zoom instead of crossing the frame", () => {
  const frame = { x: 13.75, y: 8.75, width: 100.5, height: 120.25 };
  assert.deepEqual(previewBounds(frame, [900, 700], 1.25, "inside"), {
    x: 18, y: 11, width: 124, height: 150,
  });
  assert.deepEqual(previewBounds(frame, [900, 700], 1.25), {
    x: 17, y: 11, width: 126, height: 150,
  });
});

test("Mac toolbar hover covers the titlebar gutter but stops at the window top and browser sides", () => {
  const toolbar = { x: 250, y: -70, width: 550, height: 0 };
  const windowTop = -94;
  assert.equal(macToolbarHoverContains({ x: 250, y: -94 }, toolbar, windowTop), true);
  assert.equal(macToolbarHoverContains({ x: 799, y: -88 }, toolbar, windowTop), true);
  assert.equal(macToolbarHoverContains({ x: 799, y: -95 }, toolbar, windowTop), false);
  assert.equal(macToolbarHoverContains({ x: 249, y: -88 }, toolbar, windowTop), false);
  assert.equal(macToolbarHoverContains({ x: 800, y: -88 }, toolbar, windowTop), false);
  assert.equal(macToolbarHoverContains({ x: 799, y: -52 }, toolbar, windowTop), false);
  const revealed = { ...toolbar, height: 106 };
  assert.equal(macToolbarHoverContains({ x: 799, y: 35 }, revealed, windowTop), true);
  assert.equal(macToolbarHoverContains({ x: 799, y: 36 }, revealed, windowTop), false);
});
