import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { UpdateState } from "../desktop/updates.ts";

test("Settings reports the desktop install failure and waits for the same host update", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "tot-settings-update-"));
  const fixture = {
    state: {
      currentVersion: "0.15.4",
      version: "0.16.0",
      phase: "error",
      mode: "automatic",
      errorContext: "install",
      error: "The current host could not confirm its chat update boundary.",
    } as UpdateState,
  };
  Reflect.set(globalThis, "__totSettingsUpdate", fixture);
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Reflect.set(globalThis, "window", {});
  const server = await createServer({
    cacheDir,
    optimizeDeps: { noDiscovery: true, entries: [] },
    configFile: false,
    root: fileURLToPath(new URL("../web", import.meta.url)),
    resolve: { alias: { "@": fileURLToPath(new URL("../web/src", import.meta.url)) } },
    server: { middlewareMode: true, watch: null, ws: false },
    oxc: { jsx: { runtime: "automatic" } },
    plugins: [
      {
        name: "settings-desktop-update-fixture",
        load(id) {
          const hook = fileURLToPath(
            new URL("../web/src/hooks/use-desktop-updates.ts", import.meta.url),
          );
          if (id === hook)
            return `export * from ${JSON.stringify(`${hook}?actual`)};
            export function useDesktopUpdates() { return {supported:true,state:globalThis.__totSettingsUpdate.state,error:null,run:async()=>{}}; }`;
        },
      },
    ],
  });
  try {
    const { AppUpdateSection } = await server.ssrLoadModule("/src/components/settings-dialog.tsx");
    const render = () => renderToStaticMarkup(createElement(AppUpdateSection, { active: true }));
    const failed = render();
    assert.match(failed, /The current host could not confirm its chat update boundary\./);
    assert.match(failed, /Try again/);
    assert.doesNotMatch(failed, /ready to install/);
    fixture.state = {
      ...fixture.state,
      hostUpdate: {
        phase: "waiting",
        version: "0.16.0",
        reason: "Waiting for the hosting computer to restart.",
      },
    };
    const waiting = render();
    assert.match(waiting, /Waiting for the hosting computer to restart\./);
    assert.match(waiting, /disabled=""/);
    assert.match(waiting, /Updating Tot…/);
    assert.doesNotMatch(waiting, /could not confirm/);
    // The header offers the host retry for a failed host update; Settings offers the same action.
    fixture.state = {
      ...fixture.state,
      hostUpdate: {
        phase: "error",
        version: "0.16.0",
        reason: "The host app and backend did not confirm the requested version.",
      },
    };
    const hostFailed = render();
    assert.match(hostFailed, /did not confirm the requested version/);
    assert.match(hostFailed, /Retry Tot update/);
    assert.doesNotMatch(hostFailed, /disabled=""/);
    const { updateControl } = await server.ssrLoadModule("/src/hooks/use-desktop-updates.ts");
    assert.deepEqual(updateControl(fixture.state), { action: "host", label: "Retry Tot update" });
    assert.deepEqual(updateControl({ ...fixture.state, hostUpdate: undefined }), {
      action: "install",
      label: "Try again",
    });
  } finally {
    Reflect.deleteProperty(globalThis, "__totSettingsUpdate");
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else Reflect.deleteProperty(globalThis, "window");
    await server.close();
    await rm(cacheDir, { recursive: true, force: true });
  }
});
