import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("desktop browser surfaces bypass the streamed viewer and web retains its host browser", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "tot-device-surface-"));
  const server = await createServer({
    cacheDir,
    configFile: false,
    root: fileURLToPath(new URL("../web", import.meta.url)),
    optimizeDeps: { noDiscovery: true, entries: [] },
    resolve: { alias: { "@": fileURLToPath(new URL("../web/src", import.meta.url)) } },
    server: { middlewareMode: true, watch: null, ws: false },
    oxc: { jsx: { runtime: "automatic" } },
  });
  try {
    const { SharedBrowserProvider, useSharedBrowsers } = await server.ssrLoadModule(
      "/src/components/workbench/shared-browser-context.tsx",
    );
    const session = { environmentId: "linux-backend", thread: { threadId: "tot", rpc: {} } };
    const Probe = () =>
      createElement(
        "span",
        null,
        useSharedBrowsers() ? "streamed viewer" : "immediate native interaction",
      );
    Reflect.set(globalThis, "window", { totDesktop: {} });
    const native = renderToStaticMarkup(
      createElement(SharedBrowserProvider, { session }, createElement(Probe)),
    );
    assert.match(native, /immediate native interaction/);
    assert.doesNotMatch(native, /streamed viewer|Take control/);
    Reflect.set(globalThis, "window", {});
    const web = renderToStaticMarkup(
      createElement(SharedBrowserProvider, { session }, createElement(Probe)),
    );
    assert.match(web, /streamed viewer/);
  } finally {
    Reflect.deleteProperty(globalThis, "window");
    await server.close();
    await rm(cacheDir, { recursive: true, force: true });
  }
});
