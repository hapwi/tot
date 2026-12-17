import test from "node:test";
import assert from "node:assert/strict";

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
