import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  inlineSiteIcon,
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

test("inline site icons reject unsafe redirects, follow a short safe chain, and bound the cache", async (t) => {
  const nativeFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = nativeFetch;
  });
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const inline = `data:image/png;base64,${png.toString("base64")}`;
  const seen: string[] = [];
  const track = async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(init?.redirect, "manual");
    const url = input instanceof Request ? input.url : String(input);
    seen.push(url);
    return url;
  };

  seen.length = 0;
  globalThis.fetch = async (input, init) => {
    await track(input, init);
    return new Response(png);
  };
  assert.equal(await inlineSiteIcon("https://127.0.0.1/favicon.ico"), undefined);
  assert.equal(await inlineSiteIcon("http://icons.example/favicon.ico"), undefined);
  assert.deepEqual(seen, []);

  seen.length = 0;
  globalThis.fetch = async (input, init) => {
    const url = await track(input, init);
    if (url === "https://icons.example/favicon.ico") {
      return new Response(null, {
        status: 302,
        headers: { location: "https://127.0.0.1/secret.ico" },
      });
    }
    return new Response(png);
  };
  assert.equal(await inlineSiteIcon("https://icons.example/favicon.ico"), undefined);
  assert.deepEqual(seen, ["https://icons.example/favicon.ico"]);

  seen.length = 0;
  globalThis.fetch = async (input, init) => {
    const url = await track(input, init);
    if (url === "https://one.example/favicon.ico") {
      return new Response(null, {
        status: 302,
        headers: { location: "https://two.example/icon.png" },
      });
    }
    if (url === "https://two.example/icon.png") {
      return new Response(null, {
        status: 301,
        headers: { location: "https://three.example/icon.png" },
      });
    }
    assert.equal(url, "https://three.example/icon.png");
    return new Response(png);
  };
  assert.equal(await inlineSiteIcon("https://one.example/favicon.ico"), inline);
  assert.deepEqual(seen, [
    "https://one.example/favicon.ico",
    "https://two.example/icon.png",
    "https://three.example/icon.png",
  ]);

  seen.length = 0;
  const hops = [0, 1, 2, 3, 4].map((hop) => `https://hop${hop}.example/favicon.ico`);
  globalThis.fetch = async (input, init) => {
    const url = await track(input, init);
    const next = hops[hops.indexOf(url) + 1];
    if (next) return new Response(null, { status: 302, headers: { location: next } });
    return new Response(png);
  };
  assert.equal(await inlineSiteIcon(hops[0] ?? ""), undefined);
  assert.deepEqual(seen, hops.slice(0, 4));

  seen.length = 0;
  const urls = Array.from(
    { length: 65 },
    (_, index) => `https://icon-cache-${index}.example/favicon.ico`,
  );
  globalThis.fetch = async (input, init) => {
    await track(input, init);
    return new Response(png);
  };
  for (const url of urls) assert.equal(await inlineSiteIcon(url), inline);
  const filled = seen.length;
  const kept = urls[1];
  const dropped = urls[0];
  assert.ok(kept && dropped);
  await inlineSiteIcon(kept);
  assert.equal(seen.length, filled);
  await inlineSiteIcon(dropped);
  assert.equal(seen.at(-1), dropped);
  assert.equal(seen.length, filled + 1);
});
