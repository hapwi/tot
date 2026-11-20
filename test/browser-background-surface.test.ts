import { closeViewContents } from "../desktop/lifecycle.ts";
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
  const snapshot = {
    workAreaSessionId: "first-session",
    tabs: [{ id: "automation", origin: "tot", projectId: null }],
  };
  const seen = { current: new Set<string>() };
  const areaSession = { current: undefined };
  const apply = new Function(
    "useEffect",
    "useRef",
    "useDesktop",
    "surfaces",
    `${functionCode}; return useOpenedPreviews`,
  )(
    (effect: () => void) => effect(),
    (initial: unknown) => (initial instanceof Set ? seen : areaSession),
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
  snapshot.tabs = [];
  snapshot.workAreaSessionId = "next-session";
  apply(dispatch);
  assert.equal(state.open, false);
  assert.deepEqual(
    state.surfaces,
    [],
    "closing the desktop work area also removes project and agent surfaces",
  );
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
    "cancelBrowserAnnotation",
    "syncBrowserShield",
    `${code};return hide`,
  )(
    window,
    AUTOMATION_VIEWPORT,
    () => calls.push(["emulation"]),
    () => {},
    () => {},
  );
  for (const [viewport, videoPictureInPicture] of [
    [undefined, false],
    [{ width: 1920, height: 1080 }, false],
    [undefined, true],
  ]) {
    calls.length = 0;
    const view = {
      setVisible: (value: boolean) => calls.push(["visible", value]),
      setBounds: (value: unknown) => calls.push(["bounds", value]),
      webContents: { setAudioMuted: (value: boolean) => calls.push(["muted", value]) },
    };
    const tab = { view, state: { viewport, videoPictureInPicture }, attached: true };
    hide(tab);
    assert.equal(tab.attached, false);
    assert.deepEqual(calls, [
      ["visible", false],
      ["muted", !videoPictureInPicture],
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

test("only popups from a visible user-controlled tab open in the foreground", () => {
  const start = source.indexOf("const acceptsUserFocus = ");
  const until = source.indexOf('wc.on("before-input-event"', start);
  const handler = source.indexOf("wc.setWindowOpenHandler(({ url: target }) => {", until);
  assert.ok(start >= 0 && until > start && handler > until);
  const bind = new Function(
    "wc",
    "create",
    "tab",
    "activeTabId",
    "id",
    "browserAutomation",
    "randomUUID",
    source.slice(start, until) +
      source.slice(handler, source.indexOf('wc.on("did-fail-load"', handler)),
  );
  for (const [attached, selected, controller, foreground] of [
    [false, false, "tot", false],
    [true, true, "tot", false],
    [true, false, null, false],
    [true, true, "you", true],
    [true, true, null, true],
  ] as const) {
    const opens: Record<string, unknown>[] = [];
    bind(
      {
        setWindowOpenHandler(open: (args: { url: string }) => unknown) {
          assert.deepEqual(open({ url: "https://example.com" }), { action: "deny" });
        },
      },
      async (input: Record<string, unknown>) => opens.push(input),
      { attached, state: { projectId: null } },
      selected ? "tab" : "other",
      "tab",
      { controlOf: () => controller },
      () => "popup-request-identity",
    );
    assert.deepEqual(opens, [
      {
        url: "https://example.com",
        projectId: null,
        origin: foreground ? "popup" : "tot",
        activate: foreground,
        ...(foreground ? {} : { requestId: "popup-request-identity" }),
      },
    ]);
  }
});

test("hidden manual tabs emulate the default canvas, while visible manual tabs regain normal sizing", async () => {
  const start = source.indexOf("async function applyViewport(");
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
    debugger: {
      on() {},
      isAttached: () => true,
      attach() {},
      sendCommand: async (method: string, value?: unknown) =>
        calls.push(method === "Emulation.clearDeviceMetricsOverride" ? "disable" : value),
    },
  };
  const tab = {
    viewportReady: true,
    attached: false,
    state: { viewport: null },
    view: { webContents: wc, getBounds: () => AUTOMATION_VIEWPORT },
  };
  await apply(tab);
  assert.deepEqual(calls[0], {
    width: 1280,
    height: 800,
    screenWidth: 1280,
    screenHeight: 800,
    deviceScaleFactor: 0,
    mobile: false,
    scale: 1,
  });
  tab.attached = true;
  await apply(tab);
  assert.equal(calls[1], "disable");
});

test("repeated menu cover/reveal keeps a scaled page stable without reparenting", async () => {
  const calls: unknown[] = [];
  const radii: number[] = [];
  const rectangle = { x: 40, y: 100, width: 640, height: 400 };
  const wc = {
    setAudioMuted() {},
    invalidate() {},
    executeJavaScriptInIsolatedWorld: async () => {},
    debugger: {
      on() {},
      isAttached: () => true,
      attach() {},
      sendCommand: async (method: string, value?: unknown) => calls.push([method, value]),
    },
  };
  const tab = {
    attached: true,
    state: { id: "tab", viewport: AUTOMATION_VIEWPORT },
    view: {
      webContents: wc,
      setBorderRadius: (radius: number) => radii.push(radius),
      getBounds: () => rectangle,
      setBounds: (value: unknown) => calls.push(["bounds", value]),
      setVisible: (value: boolean) => calls.push(["visible", value]),
    },
  };
  const hide = new Function("cancelBrowserAnnotation", "syncBrowserShield", `${code}; return hide`)(
    () => {},
    () => {},
  );
  const start = source.indexOf("async function bounds(");
  const fn = source.slice(start, source.indexOf("async function start()", start));
  const applyViewport = () => applyBrowserViewport(wc, AUTOMATION_VIEWPORT, rectangle);
  await applyViewport();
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
    "syncBrowserShield",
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
    () => {},
  );
  for (let i = 0; i < 3; i++) {
    await update({ tabId: "tab", visible: false, bounds: rectangle });
    await update({ tabId: "tab", visible: true, bounds: rectangle, cornerRadius: 12 });
  }
  assert.deepEqual(radii, [12]);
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
    "connectionScreen",
    "composerRect",
    "previewBounds",
    `${fn};return syncComposerOverlay`,
  )(window, composer, true, null, rect, () => rect);
  for (let i = 0; i < 10; i++) sync();
  assert.deepEqual(calls, []);
});

test("browser annotation starts in the page and delivers the result without toggling mini chat", async () => {
  const calls: unknown[] = [];
  const wc = { id: 1 };
  const composer = {
    id: 2,
    isDestroyed: () => false,
    send: (...args: unknown[]) => calls.push(args),
    focus: () => calls.push("focus"),
  };
  const annotation = { id: "annotation" };
  const pending = new Map();
  const start = source.indexOf('case "pick":');
  const pick = source.slice(start, source.indexOf('case "updates":', start));
  const invoke = new Function(
    "current",
    "pickBrowserAnnotation",
    "window",
    "composerView",
    "composerRequested",
    "annotationQueue",
    `return async request => { switch (request.action) { ${pick} } }`,
  )(
    () => ({
      view: { webContents: wc, getBounds: () => ({ width: 400, height: 300 }) },
      state: {},
    }),
    async (...args: unknown[]) => {
      calls.push(args);
      return annotation;
    },
    { isDestroyed: () => false },
    { webContents: composer },
    true,
    pending,
  );
  assert.equal(await invoke({ action: "pick", input: { tabId: "page" } }), annotation);
  assert.deepEqual(calls, [[wc, undefined, 1], ["tot:browser-annotation"], "focus"]);
  assert.deepEqual(pending.get(composer.id), [annotation]);
});

test("closing the hosting window closes native pages and starts a new work-area session", () => {
  const closed: string[] = [],
    removed: unknown[] = [];
  const tabs = new Map(
    ["first", "second"].map((id) => [
      id,
      { view: { webContents: { isDestroyed: () => false, close: () => closed.push(id) } } },
    ]),
  );
  const start = source.indexOf("function closeWorkArea()");
  const fn = source.slice(start, source.indexOf("function current(", start));
  const run = new Function(
    "closeViewContents",
    "tabs",
    "window",
    "hide",
    "randomUUID",
    "emit",
    `let activeTabId = "first";let workAreaSessionId = "old";${fn};closeWorkArea();return {activeTabId,workAreaSessionId}`,
  );
  const state = run(
    closeViewContents,
    tabs,
    { contentView: { removeChildView: (view: unknown) => removed.push(view) } },
    () => {},
    () => "new",
    () => {},
  );
  assert.deepEqual(closed, ["first", "second"]);
  assert.equal(removed.length, 2);
  assert.equal(tabs.size, 0);
  assert.deepEqual(state, { activeTabId: null, workAreaSessionId: "new" });
});
