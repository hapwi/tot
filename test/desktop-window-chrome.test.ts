import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { macWindowButtonPosition, macWindowChromeCss, windowChrome } from "../desktop/window-chrome.ts";

test("only the macOS window drops its title bar", () => {
  assert.deepEqual(windowChrome("darwin"), {
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 24, y: 28 },
  });
  assert.deepEqual(windowChrome("linux"), {});
  assert.deepEqual(windowChrome("win32"), {});
  assert.deepEqual(macWindowButtonPosition(1.25), { x: 30, y: 37 });
});

test("the injected macOS chrome still targets the shell's header and sidebar", async () => {
  const app = await readFile(new URL("../web/src/app.tsx", import.meta.url), "utf8");
  const sidebar = await readFile(
    new URL("../web/src/components/ui/sidebar.tsx", import.meta.url),
    "utf8",
  );
  // Only the floating shell header is a pointer-events-none <header>.
  const headers = [...app.matchAll(/<header\b[^>]*?\sclassName=(?:"([^"]*)"|\{cn\(\s*"([^"]*)")/g)].map(
    (match) => match[1] ?? match[2],
  );
  assert.equal(headers.filter((name) => name.split(" ").includes("pointer-events-none")).length, 1);
  for (const marker of [
    'data-slot="sidebar-inner"',
    'data-sidebar="header"',
    'data-mobile="true"',
    "ref={setMobileTriggerContainer}",
  ])
    assert.ok(sidebar.includes(marker), marker);
  assert.match(macWindowChromeCss, /header\.pointer-events-none/);
  assert.match(
    macWindowChromeCss,
    /\[data-slot="workbench-header"\] :is\(button,[^}]+-webkit-app-region: no-drag/,
  );
  assert.match(
    macWindowChromeCss,
    /\[data-slot="workbench-header"\] > \* \{\s*align-self: center;\s*padding-top: 0;/,
  );
  assert.match(macWindowChromeCss, /\[role="tablist"\]/);
});
