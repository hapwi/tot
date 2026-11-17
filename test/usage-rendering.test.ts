import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("the Usage section loads its real UI and handles a disconnected Tot host", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "tot-usage-render-"));
  const server = await createServer({
    cacheDir,
    configFile: false,
    root: fileURLToPath(new URL("../web", import.meta.url)),
    resolve: { alias: { "@": fileURLToPath(new URL("../web/src", import.meta.url)) } },
    optimizeDeps: { noDiscovery: true, entries: [] },
    server: { middlewareMode: true, watch: null, ws: false },
    oxc: { jsx: { runtime: "automatic" } },
  });
  try {
    const { UsageView } = await server.ssrLoadModule("/src/components/usage.tsx");
    const html = renderToStaticMarkup(createElement(UsageView, { rpc: null }));
    assert.match(html, /Provider limits/);
    assert.match(html, /Usage period/);
    assert.match(html, /Connect to Tot/);
    assert.match(html, /data-slot="select-trigger"/);
    assert.match(html, /data-slot="toggle-group"/);
    assert.doesNotMatch(html, /<select[^>]*aria-label="Usage (?:period|provider)"/);
    assert.doesNotMatch(html, /NaN|Infinity/);
  } finally {
    await server.close();
    await rm(cacheDir, { recursive: true, force: true });
  }
});
