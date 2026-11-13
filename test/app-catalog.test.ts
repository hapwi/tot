import test from "node:test";
import assert from "node:assert/strict";
import {
  appSlug,
  describeApp,
  filterApps,
  groupApps,
  reconcileCatalog,
} from "../web/src/lib/app-catalog.ts";

const entry = (id: string, state: "available" | "installed" = "available") => ({
  id,
  kind: "plugin" as const,
  scope: "user" as const,
  state,
  version: null,
  actions: ["install" as const],
});

test("opaque connected-app ids keep their identity and use known artwork by exact display name", () => {
  const app = describeApp(
    {
      ...entry("connector_opaque"),
      kind: "app",
      name: "Google Drive",
      icon: "https://example.com/drive.png",
    },
    0,
  );
  assert.equal(app.entry.id, "connector_opaque");
  assert.equal(app.name, "Google Drive");
  assert.equal(app.icon, "googledrive");
  assert.equal(app.nativeIcon, "https://example.com/drive.png");
  assert.equal(
    describeApp({ ...entry("opaque"), kind: "app", name: "Unknown service" }, 0).icon,
    null,
  );
});

test("action results update browse state without losing available apps or retaining removed installs", () => {
  const catalog = [entry("mail@m"), entry("drive@m"), entry("old@m", "installed")];
  const installed = [{ ...entry("mail@m", "installed"), actions: ["remove" as const] }];
  const reconciled = reconcileCatalog(catalog, installed);
  assert.deepEqual(reconciled, [catalog[1], installed[0]]);
  assert.equal(reconciled.find((app) => app.id === "mail@m")?.state, "installed");
  assert.deepEqual(reconciled.find((app) => app.id === "mail@m")?.actions, ["remove"]);
  assert.deepEqual(reconcileCatalog(reconciled, []), [catalog[1]]);
});

test("native ids resolve to one app slug", () => {
  assert.equal(appSlug("github@claude-plugins-official"), "github");
  assert.equal(appSlug("npm:@scope/notion-mcp@1.0.0"), "notion");
  assert.equal(appSlug("Google-Drive"), "google-drive");
});

test("only entries the provider reports appear, so Gmail is never invented", () => {
  const apps = [entry("github@m"), entry("custom-thing@m", "installed")].map(describeApp);
  assert.deepEqual(
    apps.map((a) => [a.name, a.category, a.recognized]),
    [
      ["GitHub", "Code", true],
      ["Custom Thing", "Other", false],
    ],
  );
  assert.equal(filterApps(apps, { query: "gmail", category: "all" }).length, 0);
  assert.deepEqual(
    filterApps(apps, { query: "", category: "added" }).map((a) => a.name),
    ["Custom Thing"],
  );
  assert.deepEqual(
    groupApps(apps).map((g) => g.category),
    ["Code", "Other"],
  );
});

test("a provider that lists Gmail shows it with its logo", () => {
  const [gmail] = [entry("gmail@m")].map(describeApp);
  assert.deepEqual(
    [gmail!.name, gmail!.icon, gmail!.category],
    ["Gmail", "gmail", "Communication"],
  );
});

test("provider presentation is preferred and searched without inventing catalog entries", () => {
  const app = describeApp(
    {
      ...entry("github@m"),
      name: "Provider GitHub",
      description: "Native repository search",
      icon: "https://assets.example/github.png",
    },
    0,
  );
  assert.equal(app.name, "Provider GitHub");
  assert.equal(app.description, "Native repository search");
  assert.equal(app.nativeIcon, "https://assets.example/github.png");
  assert.equal(filterApps([app], { query: "native repository", category: "all" }).length, 1);
});

test("an installed remote Codex app reads its name, summary, maker and site icon from the plugin cache", async (t) => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { cachedPluginPresentation } = await import("../src/provider-plugin-metadata.ts");
  const home = await mkdtemp(join(tmpdir(), "tot-codex-cache-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (const version of ["5.0.0", "6.0.0"]) {
    const dir = join(
      home,
      "plugins/cache/openai-curated-remote/app-123/",
      version,
      ".codex-plugin",
    );
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "plugin.json"),
      JSON.stringify({
        name: "app-123",
        interface: {
          displayName: version === "6.0.0" ? "Zillow" : "Old",
          shortDescription: "Buy, rent, and sell homes",
          category: "Other",
          developerName: "Zillow Inc.",
          websiteURL: "https://www.zillow.com",
        },
      }),
    );
  }
  assert.deepEqual(await cachedPluginPresentation(home, "openai-curated-remote", "app-123"), {
    name: "Zillow",
    description: "Buy, rent, and sell homes",
    icon: "https://www.zillow.com/favicon.ico",
    category: "Other",
    developer: "Zillow Inc.",
  });
  assert.deepEqual(await cachedPluginPresentation(home, "openai-curated-remote", "../escape"), {});
});

test("opaque package ids stay private to actions while unknown installed apps remain manageable", () => {
  const id = "app-68d579f7b0948191a7da3124a3b560f7@openai-curated-remote";
  const unnamed = describeApp(
    {
      ...entry(id, "installed"),
      name: "app-68d579f7b0948191a7da3124a3b560f7",
      actions: ["remove"],
    },
    0,
  );
  assert.equal(unnamed.name, "Unnamed app");
  assert.equal(unnamed.unnamed, true);
  assert.equal(unnamed.entry.id, id);
  assert.deepEqual(unnamed.entry.actions, ["remove"]);
  assert.equal(describeApp({ ...unnamed.entry, name: "Calendar" }, 0).unnamed, false);
});
