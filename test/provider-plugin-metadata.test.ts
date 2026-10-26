import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  marketplacePresentation,
  packagePresentation,
  pluginPresentation,
} from "../src/provider-plugin-metadata.ts";
import { pluginFixture } from "./fixtures/provider-plugins.ts";

test("only bounded presentation and public credential-free icons leave native metadata", () => {
  assert.deepEqual(
    pluginPresentation({
      name: "Native app",
      description: "Actual description",
      token: "secret",
      icon: "https://logos.example/icon.png",
    }),
    {
      name: "Native app",
      description: "Actual description",
      icon: "https://logos.example/icon.png",
    },
  );
  for (const icon of [
    "file:///private/key",
    "https://localhost/x",
    "https://127.0.0.1/x",
    "https://example.com/a?token=secret",
    "https://u:p@example.com/a",
    "data:image/svg+xml,unsafe",
  ])
    assert.equal(pluginPresentation({ icon }).icon, undefined);
});

test("provider marketplace package manifests supply names and confined raster logos", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-native-metadata-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packageRoot = join(root, "plugins/sample");
  await mkdir(join(root, ".agents/plugins"), { recursive: true });
  await mkdir(join(packageRoot, ".codex-plugin"), { recursive: true });
  await writeFile(
    join(root, ".agents/plugins/marketplace.json"),
    JSON.stringify({
      plugins: [{ name: "sample", source: { source: "local", path: "./plugins/sample" } }],
    }),
  );
  await writeFile(
    join(packageRoot, ".codex-plugin/plugin.json"),
    JSON.stringify({
      name: "sample",
      interface: {
        displayName: "Sample Native",
        shortDescription: "Provider maintained",
        logo: "./icon.png",
      },
      secret: "never returned",
    }),
  );
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  await writeFile(join(packageRoot, "icon.png"), png);
  const meta = (await marketplacePresentation(root)).get("sample");
  assert.deepEqual(meta, {
    name: "Sample Native",
    description: "Provider maintained",
    icon: `data:image/png;base64,${png.toString("base64")}`,
  });
  await rm(join(packageRoot, "icon.png"));
  await writeFile(join(root, "outside.png"), png);
  await symlink(join(root, "outside.png"), join(packageRoot, "icon.png"));
  assert.equal((await packagePresentation(packageRoot)).icon, undefined);
});

test("native catalog enriches only provider-reported entries and preserves their actions", async (t) => {
  const f = await pluginFixture("codex");
  t.after(f.cleanup);
  const native = f.manager.host.run!;
  const root = join(f.home, "market");
  await mkdir(join(root, ".agents/plugins"), { recursive: true });
  await writeFile(
    join(root, ".agents/plugins/marketplace.json"),
    JSON.stringify({
      plugins: [
        {
          name: "sample",
          interface: { displayName: "Native Sample", shortDescription: "Catalog description" },
        },
        { name: "invented", description: "Must not appear" },
      ],
    }),
  );
  f.manager.host.run = async (command) =>
    command.args.join(" ") === "plugin marketplace list --json"
      ? JSON.stringify({ marketplaces: [{ name: "fixture", root }] })
      : native(command);
  const view = await f.manager.list("fixture", true);
  const entry = view.entries.find((e) => e.id === "sample@fixture")!;
  assert.equal(entry.name, "Native Sample");
  assert.equal(entry.description, "Catalog description");
  assert.deepEqual(entry.actions, ["install"]);
  assert.equal(
    view.entries.some((e) => e.id.includes("invented")),
    false,
  );
});

test("catalog failure keeps the installed native list and management actions", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  f.setInstalled(true);
  const native = f.manager.host.run!;
  f.manager.host.run = async (command) => {
    if (command.args.includes("--available") && !command.args.includes("--help"))
      throw new Error("catalog unavailable");
    return native(command);
  };
  const view = await f.manager.list("fixture", true);
  assert.equal(view.entries[0]?.state, "installed");
  assert.ok(view.entries[0]?.actions.includes("remove"));
  assert.match(view.notice, /discovery is unavailable/);
});
