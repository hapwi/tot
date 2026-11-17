import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { AUTOMATION_VIEWPORT, applyBrowserViewport } from "../desktop/browser-viewport.ts";
import {
  initialWorkbench,
  surfaces,
  workbenchReducer,
  type WorkbenchAction,
} from "../web/src/lib/workbench.ts";

const source = stripTypeScriptTypes(
  readFileSync(new URL("../desktop/main.ts", import.meta.url), "utf8"),
  { mode: "strip" },
);
const from = source.indexOf("const hide = ");
assert.notEqual(from, -1);
const code = source.slice(from, source.indexOf("function current(", from));

test("automation tabs register without revealing or switching the work area", () => {
  const hook = stripTypeScriptTypes(
    readFileSync(
      new URL("../web/src/components/workbench/use-opened-previews.ts", import.meta.url),
      "utf8",
    ),
    { mode: "strip" },
  );
  const functionCode = hook
    .slice(hook.indexOf("export function useOpenedPreviews"))
    .replace("export function", "function");
  let state = initialWorkbench;
  const actions: WorkbenchAction[] = [];
  const snapshot = { tabs: [{ id: "automation", origin: "tot", projectId: null }] };
  const seen = { current: new Set<string>() };
  const apply = new Function(
    "useEffect",
    "useRef",
    "useDesktop",
    "surfaces",
    `${functionCode}; return useOpenedPreviews`,
  )(
    (effect: () => void) => effect(),
    () => seen,
    () => ({ snapshot }),
    surfaces,
  );
  const dispatch = (action: WorkbenchAction) => {
    actions.push(action);
    state = workbenchReducer(state, action);
  };
  apply(dispatch);
  assert.equal(state.open, false);
  assert.equal(state.activeId, null);
  assert.equal(state.surfaces[0].id, "browser:automation");
  assert.equal(actions[0].type, "register");
  state = workbenchReducer(state, { type: "open", surface: surfaces.file("project", "README.md") });
  const active = state.activeId;
  snapshot.tabs.push({ id: "another-background-tab", origin: "tot", projectId: null });
  apply(dispatch);
  assert.equal(state.activeId, active, "automation preserves the user's current surface");
  snapshot.tabs.push({ id: "user-popup", origin: "popup", projectId: null });
  apply(dispatch);
  assert.equal(state.activeId, "browser:user-popup");
});

test("covering a page preserves its bounds and emulation without selecting or showing it", () => {
  const calls: unknown[] = [];
  const window = {
    isDestroyed: () => false,
    contentView: { addChildView: (...values: unknown[]) => calls.push(["layer", ...values]) },
  };
  const hide = new Function(
    "window",
    "AUTOMATION_VIEWPORT",
    "applyViewport",
    `${code};return hide`,
  )(window, AUTOMATION_VIEWPORT, () => calls.push(["emulation"]));
  for (const viewport of [undefined, { width: 1920, height: 1080 }]) {
    calls.length = 0;
    const view = {
      setVisible: (value: boolean) => calls.push(["visible", value]),
      setBounds: (value: unknown) => calls.push(["bounds", value]),
      webContents: { setAudioMuted: (value: boolean) => calls.push(["muted", value]) },
    };
    const tab = { view, state: { viewport }, attached: true };
    hide(tab);
    assert.equal(tab.attached, false);
    assert.deepEqual(calls, [
      ["visible", false],
      ["muted", true],
    ]);
    calls.length = 0;
    hide({ ...tab, painting: true });
    assert.deepEqual(
      calls,
      [],
      "an already hidden guest must not be resized, reordered or reset by another overlay",
    );
    assert.equal(
      calls.some((call) => Array.isArray(call) && call[0] === "layer"),
      false,
    );
  }
});

test("popups follow their originating tab's visible state instead of opening a background worker", () => {
  const start = source.indexOf("wc.setWindowOpenHandler(({ url: target }) => {");
  assert.notEqual(start, -1);
  const handler = source.slice(start, source.indexOf('wc.on("did-fail-load"', start));
  const callbacks: ((input: { url: string }) => unknown)[] = [];
  const opens: Record<string, unknown>[] = [];
  const tab = { attached: false, state: { projectId: null } };
  new Function("wc", "create", "tab", "activeTabId", "id", handler)(
    {
      setWindowOpenHandler: (callback: (input: { url: string }) => unknown) =>
        callbacks.push(callback),
    },
    async (input: Record<string, unknown>) => opens.push(input),
    tab,
    "foreground",
    "background",
  );
  assert.deepEqual(callbacks[0]({ url: "https://example.com" }), { action: "deny" });
  assert.equal(opens[0].activate, false);
  assert.equal(
    opens[0].origin,
    "tot",
    "background page popups must not look like foreground user popups",
  );
  tab.attached = true;
  const foreground: ((input: { url: string }) => unknown)[] = [];
  new Function("wc", "create", "tab", "activeTabId", "id", handler)(
    {
      setWindowOpenHandler: (callback: (input: { url: string }) => unknown) =>
        foreground.push(callback),
    },
    async (input: Record<string, unknown>) => opens.push(input),
    tab,
    "visible",
    "visible",
  );
  foreground[0]({ url: "https://example.com" });
  assert.equal(opens[1].origin, "popup");
  assert.equal(opens[1].activate, true);
});

test("hidden manual tabs emulate the default canvas, while visible manual tabs regain normal sizing", () => {
  const start = source.indexOf("function applyViewport(");
  const end = source.indexOf("async function bounds(", start);
  assert.ok(start >= 0 && end > start);
  const apply = new Function(
    "AUTOMATION_VIEWPORT",
    "applyBrowserViewport",
    `${source.slice(start, end)};return applyViewport`,
  )(AUTOMATION_VIEWPORT, applyBrowserViewport);
  const calls: unknown[] = [];
  const wc = {
    isDestroyed: () => false,
    disableDeviceEmulation: () => calls.push("disable"),
    enableDeviceEmulation: (value: unknown) => calls.push(value),
  };
  const tab = {
    viewportReady: true,
    attached: false,
    state: { viewport: null },
    view: { webContents: wc, getBounds: () => AUTOMATION_VIEWPORT },
  };
  apply(tab);
  assert.deepEqual(calls[0], {
    screenPosition: "desktop",
    screenSize: AUTOMATION_VIEWPORT,
    viewPosition: { x: 0, y: 0 },
    deviceScaleFactor: 0,
    viewSize: AUTOMATION_VIEWPORT,
    scale: 1,
  });
  tab.attached = true;
  apply(tab);
  assert.equal(calls[1], "disable");
});

test("repeated menu cover/reveal keeps a scaled page stable without reparenting", async () => {
  const calls: unknown[] = [];
  const rectangle = { x: 40, y: 100, width: 640, height: 400 };
  const wc = {
    setAudioMuted() {},
    invalidate() {},
    executeJavaScriptInIsolatedWorld: async () => {},
    enableDeviceEmulation: (value: unknown) => calls.push(["emulation", value]),
    disableDeviceEmulation: () => calls.push(["native"]),
  };
  const tab = {
    attached: true,
    state: { id: "tab", viewport: AUTOMATION_VIEWPORT },
    view: {
      webContents: wc,
      getBounds: () => rectangle,
      setBounds: (value: unknown) => calls.push(["bounds", value]),
      setVisible: (value: boolean) => calls.push(["visible", value]),
    },
  };
  const hide = new Function(`${code}; return hide`)();
  const start = source.indexOf("async function bounds(");
  const fn = source.slice(start, source.indexOf("async function start()", start));
  const applyViewport = () => applyBrowserViewport(wc, AUTOMATION_VIEWPORT, rectangle);
  applyViewport();
  calls.length = 0;
  const update = new Function(
    "current",
    "tabs",
    "window",
    "activeTabId",
    "previewBounds",
    "hide",
    "applyViewport",
    "syncComposerOverlay",
    `${fn}; return bounds`,
  )(
    () => tab,
    new Map([["tab", tab]]),
    {
      isDestroyed: () => false,
      getContentSize: () => [1000, 800],
      webContents: { getZoomFactor: () => 1 },
      contentView: { addChildView: () => calls.push(["reparent"]) },
    },
    "tab",
    () => rectangle,
    hide,
    applyViewport,
    () => {},
  );
  for (let i = 0; i < 3; i++) {
    await update({ tabId: "tab", visible: false, bounds: rectangle });
    await update({ tabId: "tab", visible: true, bounds: rectangle });
  }
  assert.deepEqual(
    calls,
    Array.from({ length: 3 }, () => [
      ["visible", false],
      ["visible", true],
    ]).flat(),
  );
});

test("unchanged composer overlays do not rebuild native layers on browser updates", () => {
  const calls: unknown[] = [];
  const rect = { x: 10, y: 20, width: 400, height: 200 };
  const composer = {
    webContents: { isDestroyed: () => false },
    getBounds: () => rect,
    getVisible: () => true,
    setBounds: () => calls.push("bounds"),
    setVisible: () => calls.push("visible"),
  };
  const window = {
    isDestroyed: () => false,
    getContentSize: () => [1000, 800],
    webContents: { getZoomFactor: () => 1 },
    contentView: { children: [composer], addChildView: () => calls.push("reparent") },
  };
  const start = source.indexOf("function syncComposerOverlay()");
  const fn = source.slice(start, source.indexOf("async function setComposerOverlay", start));
  const sync = new Function(
    "window",
    "composerView",
    "composerRequested",
    "annotationPicking",
    "connectionScreen",
    "composerRect",
    "previewBounds",
    `${fn};return syncComposerOverlay`,
  )(window, composer, true, false, null, rect, () => rect);
  for (let i = 0; i < 10; i++) sync();
  assert.deepEqual(calls, []);
});
