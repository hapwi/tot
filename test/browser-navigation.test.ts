import test from "node:test";
import assert from "node:assert/strict";
import { automationPageUrl, browserTabSiteChange, resolveBrowserAddress } from "../desktop/browser-address.ts";
import { browserUrl } from "../desktop/guards.ts";
import { browserPermission, mainWindowPermission } from "../desktop/browser-permissions.ts";
import { isDirectAdd, runDirect } from "../web/src/lib/workbench.ts";

test("browser tabs keep their identity for same-origin navigation and reset on a new origin", () => {
  const origin = "http://preview.example.test:3002";
  for (const route of ["/pool/picks", "/pool/leaderboard", "/pool/account?tab=profile#name"])
    assert.equal(browserTabSiteChange(`${origin}${route}`, origin), null);
  assert.deepEqual(browserTabSiteChange("https://preview.example.test/pool/picks", origin), {
    origin: "https://preview.example.test",
    title: "preview.example.test",
    favicon: null,
  });
  assert.deepEqual(browserTabSiteChange(`${origin}/pool/picks`, null), {
    origin,
    title: "preview.example.test:3002",
    favicon: null,
  });
});

test("Browser opens directly without selecting or inheriting a project", () => {
  const opened: unknown[] = [];
  assert.equal(isDirectAdd("browser"), true);
  runDirect("browser", {
    projectId: "selected-project",
    newBrowser: (project: string | null) => opened.push(project),
  } as unknown as Parameters<typeof runDirect>[1]);
  assert.deepEqual(opened, [null]);
});

test("address bar distinguishes searches, public sites and local servers while rejecting credentials and schemes", () => {
  assert.equal(
    resolveBrowserAddress("how to center a div"),
    "https://search.brave.com/search?q=how%20to%20center%20a%20div",
  );
  assert.equal(resolveBrowserAddress("weather"), "https://search.brave.com/search?q=weather");
  assert.equal(resolveBrowserAddress("example.com/path"), "https://example.com/path");
  assert.equal(resolveBrowserAddress("localhost:5173/path"), "http://localhost:5173/path");
  assert.equal(resolveBrowserAddress("[::1]:3000"), "http://[::1]:3000/");
  assert.equal(resolveBrowserAddress("https://example.com/a b"), "https://example.com/a%20b");
  for (const input of [
    "",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/plain,test",
    "mailto:someone@example.com",
    "ftp:21",
    "https://user:pass@example.com",
    "user:pass@example.com",
  ])
    assert.throws(() => resolveBrowserAddress(input), input);
});

test("debugger page navigation keeps http addresses and rejects local-file schemes", () => {
  assert.equal(automationPageUrl("https://example.com/path"), "https://example.com/path");
  assert.equal(automationPageUrl("about:blank"), "about:blank");
  for (const input of [
    "/local/path",
    "file:///etc/passwd",
    "FILE:///etc/passwd",
    "javascript:alert(1)",
    "chrome://settings",
    "devtools://devtools",
  ])
    assert.throws(() => automationPageUrl(input), /HTTP or HTTPS/);
});

test("a remote-connected browser can open this computer's explicit local page without embedding Tot", () => {
  assert.equal(
    browserUrl("http://localhost:5173", "https://tot.example.com"),
    "http://localhost:5173/",
  );
  assert.equal(
    browserUrl("http://127.0.0.1:3000", "https://tot.example.com"),
    "http://127.0.0.1:3000/",
  );
  assert.throws(() => browserUrl("https://tot.example.com", "https://tot.example.com"));
  assert.throws(() => browserUrl("http://localhost:4317", "http://127.0.0.1:4317"));
});

test("only the focused browser may write clipboard text; sites cannot read it or request devices", () => {
  assert.equal(browserPermission("clipboard-sanitized-write", true), true);
  assert.equal(browserPermission("clipboard-sanitized-write", false), false);
  for (const permission of [
    "clipboard-read",
    "media",
    "geolocation",
    "notifications",
    "display-capture",
  ])
    assert.equal(browserPermission(permission, true), false);
});

test("the main window allows notifications, sanitized clipboard writes, fullscreen, and media only", () => {
  for (const permission of ["notifications", "clipboard-sanitized-write", "fullscreen", "media"])
    assert.equal(mainWindowPermission(permission), true);
  for (const permission of [
    "display-capture",
    "clipboard-read",
    "geolocation",
    "midi",
    "midiSysex",
    "hid",
    "serial",
    "usb",
    "pointerLock",
    "mediaKeySystem",
    "fileSystem",
    "openExternal",
    "automatic-fullscreen",
    "unknown",
    "",
  ])
    assert.equal(mainWindowPermission(permission), false);
});
