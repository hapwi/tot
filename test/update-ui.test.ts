import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { updateReleaseNotes, type UpdateState } from "../desktop/updates.ts";

test("update details render descending missed versions, stable channel and missing-note fallback", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "tot-update-ui-"));
  const server = await createServer({
    cacheDir,
    optimizeDeps: { noDiscovery: true, entries: [] },
    configFile: false,
    root: fileURLToPath(new URL("../web", import.meta.url)),
    resolve: { alias: { "@": fileURLToPath(new URL("../web/src", import.meta.url)) } },
    server: { middlewareMode: true, watch: null, ws: false },
    oxc: { jsx: { runtime: "automatic" } },
  });
  try {
    const { UpdateDetails } = await server.ssrLoadModule("/src/components/desktop-updates.tsx");
    const state: UpdateState = {
      currentVersion: "0.8.0",
      version: "0.8.2",
      phase: "available",
      mode: "download",
      track: "stable",
      releases: updateReleaseNotes(
        [
          { version: "0.8.1", notes: "- Earlier change" },
          { version: "0.8.2", notes: null },
        ],
        "0.8.0",
        "0.8.2",
        null,
      ),
    };
    const html = renderToStaticMarkup(createElement(UpdateDetails, { state, step: "release" }));
    assert.ok(html.indexOf("What’s new in v0.8.2") < html.indexOf("What’s new in v0.8.1"));
    assert.match(html, /Earlier change/);
    assert.match(html, /Release notes unavailable\./);
    assert.match(html, />Stable</);
    assert.doesNotMatch(html, />Alpha</);
    const fallback = renderToStaticMarkup(
      createElement(UpdateDetails, {
        state: { ...state, releases: [], notes: { items: ["Legacy host notes"], more: 0 } },
        step: "release",
      }),
    );
    assert.match(fallback, /What’s new in v0.8.2/);
    assert.match(fallback, /Legacy host notes/);
    assert.doesNotMatch(html, /Update steps/, "a manual download has no install phases");

    const automatic: UpdateState = { ...state, mode: "automatic", phase: "ready" };
    const ready = renderToStaticMarkup(
      createElement(UpdateDetails, { state: automatic, step: "install" }),
    );
    assert.match(ready, /Ready to install/);
    assert.match(ready, /Download<span class="sr-only">, done</);
    assert.match(
      ready,
      /aria-current="step"[^>]*>(?:(?!<\/li>).)*Install<span class="sr-only">, next</,
    );
    assert.match(ready, /Restart<span class="sr-only">, not started</);
    assert.doesNotMatch(ready, /aria-busy/);
    const pressed = renderToStaticMarkup(
      createElement(UpdateDetails, { state: automatic, step: "install", pending: "install" }),
    );
    assert.match(
      pressed,
      /aria-busy="true"/,
      "pressing Install is acknowledged before the updater answers",
    );
    assert.match(pressed, /Install<span class="sr-only">, in progress</);
    const downloading = renderToStaticMarkup(
      createElement(UpdateDetails, {
        state: { ...automatic, phase: "downloading", progress: 42, downloadStage: "downloading" },
        step: "downloading",
      }),
    );
    assert.match(downloading, /role="progressbar"[^>]*aria-valuenow="42"/);
    assert.match(downloading, /Download<span class="sr-only">, in progress</);
    const failed = renderToStaticMarkup(
      createElement(UpdateDetails, {
        state: { ...automatic, phase: "error", errorContext: "download", error: "Network lost" },
        step: "download",
      }),
    );
    assert.match(failed, /Download failed/);
    assert.match(failed, /role="alert"[^>]*>Network lost</);
    assert.match(failed, /Download<span class="sr-only">, failed</);
  } finally {
    await server.close();
    await rm(cacheDir, { recursive: true, force: true });
  }
});
