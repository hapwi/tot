import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { AUTOMATION_VIEWPORT, applyBrowserViewport, browserCaptureSize } from "../desktop/browser-viewport.ts";
import { macToolbarHoverContains } from "../desktop/browser-toolbar-geometry.ts";
import { captureBrowserSnapshot, cropEmulatedPreviewCapture, waitForBrowserCapturePaint } from "../desktop/capture.ts";
import type { PreviewTab } from "../web/src/lib/workbench-bridge.ts";
import {
  MAX_TABS,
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
const bindHide = (platform: "darwin" | "linux", window?: unknown) =>
  new Function(
    "process",
    "window",
    "cancelBrowserAnnotation",
    "syncMacToolbarHover",
    "syncBrowserShield",
    `${code};return hide`,
  )({ platform }, window, () => {}, () => {}, () => {});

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
  const snapshot: {
    workAreaSessionId: string;
    tabs: Pick<PreviewTab, "id" | "origin" | "projectId" | "retainedOnReload" | "revealRequestId">[];
  } = {
    workAreaSessionId: "first-session",
    tabs: [{ id: "automation", origin: "tot", projectId: null }],
  };
  const seen = { current: new Map<string, string | undefined>() };
  const areaSession = { current: undefined };
  const apply = new Function(
    "useEffect",
    "useRef",
    "useDesktop",
    "surfaces",
    `${functionCode}; return useOpenedPreviews`,
  )(
    (effect: () => void) => effect(),
    (initial: unknown) => (initial instanceof Map ? seen : areaSession),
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
  snapshot.tabs[0].revealRequestId = "explicit-preview";
  apply(dispatch);
  assert.equal(state.activeId, "browser:automation");
  state = workbenchReducer(state, { type: "open", surface: surfaces.file("project", "README.md") });
  apply(dispatch);
  assert.equal(state.activeId, active, "an acknowledged preview never steals focus again");
  snapshot.tabs.push({ id: "user-popup", origin: "popup", projectId: null });
  apply(dispatch);
  assert.equal(state.activeId, "browser:user-popup");
  state = initialWorkbench;
  seen.current.clear();
  snapshot.tabs = [
    { id: "personal", origin: "user", projectId: null, retainedOnReload: true },
    { id: "user-popup", origin: "popup", projectId: null, retainedOnReload: true },
  ];
  apply(dispatch);
  assert.equal(state.open, false, "restored tabs do not reopen the work area");
  assert.deepEqual(state.surfaces.map((item) => item.id), ["browser:personal", "browser:user-popup"]);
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

test("reloading the shell hides its browser layers and retains their tabs", () => {
  const a = { state: { id: "tab-a" } };
  const b = { state: { id: "tab-b" } };
  const tabs = new Map([[a.state.id, a], [b.state.id, b]]);
  const hidden: string[] = [];
  const restoredChrome: unknown[] = [];
  const start = source.indexOf("function retainBrowserTabsOnShellReload()");
  assert.notEqual(start, -1);
  const retain = new Function(
    "tabs",
    "hide",
    "reportChrome",
    `let macWorkbenchExpanded = true;
      const syncMacWindowControls = () => reportChrome(macWorkbenchExpanded);
      ${source.slice(start, source.indexOf("function current(", start))}
      return retainBrowserTabsOnShellReload;`,
  )(tabs, (tab: typeof a) => hidden.push(tab.state.id), (expanded: unknown) => restoredChrome.push(expanded));
  retain();
  assert.deepEqual(hidden, ["tab-a", "tab-b"]);
  assert.deepEqual(restoredChrome, [undefined], "reload releases the old renderer's expanded state");
  assert.deepEqual([...tabs.values()].map((tab) => tab.state), [
    { id: "tab-a", retainedOnReload: true },
    { id: "tab-b", retainedOnReload: true },
  ]);
});

test("a full work area keeps native browser tabs reachable as more surfaces open", () => {
  let state = initialWorkbench;
  const send = (action: WorkbenchAction) => {
    state = workbenchReducer(state, action);
  };
  for (let index = 0; index < MAX_TABS; index++)
    send({ type: "open", surface: surfaces.file("project", `file-${index}.md`) });
  const selected = state.activeId;
  const worker = surfaces.browser("preview-worker");
  send({ type: "register", surface: worker });
  assert.equal(state.activeId, selected);
  assert.equal(state.surfaces.at(-1), worker);
  assert.equal(state.surfaces.length, MAX_TABS + 1);

  send({ type: "move", id: worker.id, target: state.surfaces[0].id, after: false });
  send({ type: "open", surface: surfaces.file("project", "another.md") });
  assert.equal(state.surfaces[0], worker);
  assert.equal(state.surfaces.length, MAX_TABS + 1);
  send({ type: "activate", id: worker.id });
  assert.equal(state.activeId, worker.id);
  send({ type: "close", id: worker.id });
  assert.equal(state.surfaces.includes(worker), false);
});

test("covering a page preserves its bounds and emulation without selecting or showing it", () => {
  const calls: unknown[] = [];
  const window = {
    isDestroyed: () => false,
    contentView: { removeChildView: () => calls.push(["detach"]) },
  };
  for (const platform of ["darwin", "linux"] as const) {
    const hide = bindHide(platform, window);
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
      const clip = { setVisible: (value: boolean) => calls.push(["clip-visible", value]) };
      const tab = { clip, view, state: { viewport, videoPictureInPicture }, attached: true };
      hide(tab);
      assert.equal(tab.attached, false);
      assert.deepEqual(calls, [
        ["visible", false],
        ["clip-visible", false],
        ...(platform === "darwin" ? [["detach"]] : []),
        ["muted", !videoPictureInPicture],
      ]);
      calls.length = 0;
      hide(tab);
      assert.deepEqual(
        calls,
        [],
        "an already hidden guest must not be resized, reordered or reset by another overlay",
      );
    }
  }
});

test("user popups stay foreground and worker links can reuse the current tab", () => {
  const start = source.indexOf("const acceptsUserFocus = ");
  const until = source.indexOf('wc.ipc.on("tot:browser-password-field"', start);
  const handler = source.indexOf("wc.setWindowOpenHandler(", until);
  const focusStart = source.indexOf("function canUseBrowserHistory(");
  const focusEnd = source.indexOf("const recentHistoryInput", focusStart);
  assert.ok(
    start >= 0 && until > start && handler > until && focusStart >= 0 && focusEnd > focusStart,
  );
  const bind = new Function(
    "wc",
    "create",
    "tab",
    "activeTabId",
    "id",
    "browserAutomation",
    "randomUUID",
    "navigate",
    "privateLogin",
    source.slice(focusStart, focusEnd) +
      source.slice(start, until) +
      source.slice(handler, source.indexOf('wc.on("did-fail-load"', handler)),
  );
  for (const [attached, selected, controller, sourceUrl, foreground, reuse] of [
    [false, false, "tot", "https://other.example", false, false],
    [true, true, "tot", "https://example.com/earlier", false, true],
    [true, false, null, "https://example.com/earlier", false, false],
    [true, true, "you", "https://example.com/earlier", true, false],
    [true, true, null, "https://other.example", true, false],
  ] as const) {
    const opens: Record<string, unknown>[] = [];
    const navigations: unknown[] = [];
    const referrer = { url: sourceUrl, policy: "default" };
    bind(
      {
        getURL: () => sourceUrl,
        setWindowOpenHandler(open: (args: object) => unknown) {
          assert.deepEqual(
            open({ url: "https://example.com", disposition: "foreground-tab", referrer }),
            { action: "deny" },
          );
        },
      },
      async (input: Record<string, unknown>) => opens.push(input),
      { attached, state: { id: "tab", projectId: null } },
      selected ? "tab" : "other",
      "tab",
      { controlOf: () => controller },
      () => "popup-request-identity",
      async (_tab: unknown, url: string, options: unknown) => navigations.push([url, options]),
      false,
    );
    assert.deepEqual(navigations, reuse ? [["https://example.com", referrer]] : []);
    assert.deepEqual(
      opens,
      reuse
        ? []
        : [
            {
              url: "https://example.com",
              projectId: null,
              origin: foreground ? "popup" : "tot",
              activate: foreground,
              ...(foreground ? {} : { requestId: "popup-request-identity" }),
            },
          ],
    );
  }
});

test("full agent tab capacity leaves room for a personal browser tab", () => {
  const start = source.indexOf("const backgroundAgent = Boolean(browserKey");
  const end = source.indexOf("const id =", start);
  assert.ok(start >= 0 && end > start);
  const check = new Function(
    "tabs",
    "browserKey",
    "input",
    "MAX_AGENT_TABS",
    "MAX_BROWSER_TABS",
    source.slice(start, end),
  );
  const tabs = new Map(Array.from({ length: 8 }, (_, id) => [id, { backgroundAgent: true }]));
  assert.doesNotThrow(() => check(tabs, undefined, {}, 8, 24));
  assert.throws(() => check(tabs, {}, { origin: "tot" }, 8, 24), /eight background tabs/);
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

test("native toolbar hover uses the pane edge even when a frame reports its own origin", () => {
  const start = source.indexOf("function updateToolbarEdge(");
  const fn = source.slice(start, source.indexOf("function macToolbarTarget(", start));
  const content = { x: 200, y: 100, width: 1000, height: 800 };
  const hovered: boolean[] = [];
  const tab = {
    attached: true,
    watchToolbarEdge: true,
    toolbarInset: 0,
    state: { id: "tab" },
    pageBounds: { x: 320, y: 8, width: 600, height: 500 },
  };
  const update = new Function(
    "process",
    "activeTabId",
    "window",
    "publishToolbarEdge",
    `${fn}; return updateToolbarEdge`,
  )({ platform: "linux" }, "tab", {
    isDestroyed: () => false,
    getContentBounds: () => content,
  }, (_tab: unknown, inside: boolean) => hovered.push(inside));

  update(tab, { x: 12, y: 4, globalX: 700, globalY: 320 }); // Near the top of an embedded frame.
  update(tab, { x: 120, y: 2, globalX: 700, globalY: 110 }); // At the pane edge.
  update(tab, { x: 12, y: 4, globalX: 300, globalY: 110 }); // Outside the browser pane.
  update(tab, { x: 12, y: 4 }); // No window-relative position.
  content.x = 0;
  content.y = 0;
  update(tab, { x: 120, y: 2, globalX: 440, globalY: 10 }); // Wayland's window origin.
  tab.toolbarInset = 80;
  update(tab, { x: 120, y: 2, globalX: 440, globalY: 10 }); // Chrome is already showing.
  assert.deepEqual(hovered, [false, true, false, false, true, false]);
});

test("the revealed Mac toolbar has no native browser view above or over it", () => {
  const start = source.indexOf("function layoutBrowserPage(");
  assert.notEqual(start, -1);
  const layout = new Function(
    "process",
    `${source.slice(start, source.indexOf("async function bounds(", start))}; return layoutBrowserPage`,
  );
  const rectangle = { x: 320, y: 22, width: 600, height: 500 };
  const nativeView = (initial: typeof rectangle) => {
    let bounds = initial;
    return {
      getBounds: () => bounds,
      setBounds: (value: typeof rectangle) => { bounds = value; },
    };
  };
  for (const platform of ["darwin", "linux"]) {
    const view = nativeView({ ...rectangle, x: 0, y: 0 });
    const clip = nativeView(rectangle);
    const tab = { view, clip, pageBounds: rectangle, toolbarInset: 0 };
    const update = layout({ platform });
    update(tab, rectangle, 72);
    assert.deepEqual(clip.getBounds(), { ...rectangle, y: 94, height: 428 });
    assert.deepEqual(view.getBounds(), platform === "darwin"
      ? { x: 0, y: 0, width: 600, height: 428 }
      : { x: 0, y: -72, width: 600, height: 500 });
    assert.deepEqual(tab.pageBounds, rectangle);

    update(tab, rectangle, 0);
    assert.deepEqual(clip.getBounds(), rectangle);
    assert.deepEqual(view.getBounds(), { x: 0, y: platform === "darwin" ? 0 : -0, width: 600, height: 500 });
  }
});

test("Mac toolbar hover follows the chrome above a responsive page", () => {
  const start = source.indexOf("function macToolbarTarget(");
  const functions = source.slice(start, source.indexOf("function syncBrowserShield(", start));
  const content = { x: 200, y: 100 };
  const windowTop = 78;
  const pointer = { x: 700, y: windowTop };
  const tab = {
    attached: true,
    watchToolbarEdge: true,
    toolbarInset: 0,
    toolbarBounds: { x: 320, y: 8, width: 600, height: 0 },
    pageBounds: { x: 400, y: 80, width: 450, height: 500 },
    toolbarCovered: false,
  };
  let poll: (() => void) | undefined;
  const hovered: boolean[] = [];
  const sync = new Function(
    "process", "window", "tabs", "activeTabId", "screen", "setInterval", "publishToolbarEdge",
    "macToolbarHoverContains",
    `let macToolbarHover; ${functions}; return syncMacToolbarHover`,
  )(
    { platform: "darwin" },
    {
      isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
      getContentBounds: () => content, getBounds: () => ({ y: windowTop }),
    },
    new Map([["tab", tab]]), "tab", { getCursorScreenPoint: () => pointer },
    (callback: () => void) => { poll = callback; return 1; },
    (_tab: unknown, inside: boolean) => hovered.push(inside),
    macToolbarHoverContains,
  );
  sync();
  assert.ok(poll);
  poll();
  pointer.y = windowTop - 1;
  poll();
  pointer.y = content.y + tab.pageBounds.y;
  poll();
  tab.attached = false;
  tab.toolbarCovered = true;
  tab.toolbarBounds.height = 96;
  pointer.y = 192;
  poll();
  pointer.y = 300;
  poll();
  assert.deepEqual(hovered, [true, false, false, true, false]);
});

test("Mac repaints an attached responsive view after changing its bounds or metrics", async () => {
  const start = source.indexOf("async function applyViewport(");
  const bind = new Function(
    "process", "applyBrowserViewport",
    `${source.slice(start, source.indexOf("function layoutBrowserPage(", start))}; return applyViewport`,
  );
  const frames: string[] = [];
  let metricsChanged = false;
  const viewport = { width: 1092, height: 812 };
  const view = {
    webContents: { isDestroyed: () => false, invalidate: () => frames.push("repaint") },
    getBounds: () => ({ width: 795, height: 591 }),
  };
  const tab = { view, viewportReady: true, attached: true, state: { viewport } };
  const apply = bind({ platform: "darwin" }, async () => {
    frames.push("metrics");
    return metricsChanged;
  });
  await apply(tab);
  await apply(tab, true);
  metricsChanged = true;
  await apply(tab);
  tab.attached = false;
  await apply(tab, true);
  assert.deepEqual(frames, ["metrics", "metrics", "repaint", "metrics", "repaint", "metrics"]);
});

test("a failed native screenshot falls back only while the same tab is current", async () => {
  let current = true;
  const wc = {
    isDestroyed: () => false,
    capturePage: async () => { throw new Error("Preview capture timed out."); },
  };
  assert.equal(await captureBrowserSnapshot(wc, () => current, async () => "image"), "image");
  await assert.rejects(
    captureBrowserSnapshot(wc, () => current, async () => {
      current = false;
      return "stale";
    }),
    /closed or changed/,
  );
});

test("emulated preview capture crops to physical pixels on a Retina display", () => {
  const cropped = {};
  const crops: unknown[] = [];
  const image = {
    getSize: () => ({ width: 780, height: 1688 }),
    crop: (rect: unknown) => { crops.push(rect); return cropped; },
  } as unknown as Electron.NativeImage;
  assert.equal(cropEmulatedPreviewCapture(image, { width: 195, height: 422 }, 2), cropped);
  assert.deepEqual(crops, [{ x: 0, y: 0, width: 390, height: 844 }]);
  assert.equal(cropEmulatedPreviewCapture(image, { width: 390, height: 844 }, 2), image);
});

test("a desktop capture in a narrow pane waits for its applied viewport and removes backing pixels", async () => {
  const order: string[] = [];
  const wc = {
    isDestroyed: () => false,
    debugger: {
      on() {},
      isAttached: () => true,
      attach() {},
      sendCommand: async () => { order.push("metrics"); },
    },
    executeJavaScriptInIsolatedWorld: async () => { order.push("paint"); },
    capturePage: async () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 1280, height: 800 }),
      crop: (rect: Electron.Rectangle) => {
        assert.deepEqual(rect, { x: 0, y: 0, width: 390, height: 243 });
        return { toPNG: () => Buffer.from("cropped") };
      },
    } as unknown as Electron.NativeImage),
  };
  const resize = applyBrowserViewport(wc, { width: 1280, height: 800 }, { width: 390, height: 844 });
  await waitForBrowserCapturePaint(wc);
  await resize;
  assert.deepEqual(order, ["metrics", "paint"]);
  const size = browserCaptureSize(wc);
  assert.ok(size);
  const result = await captureBrowserSnapshot(wc, () => true, async () => "fallback", (image) =>
    cropEmulatedPreviewCapture(image, size, 1),
  );
  assert.equal(Buffer.from(result, "base64").toString(), "cropped");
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
    toolbarInset: 0,
    clip: {
      getBounds: () => rectangle,
      setBounds: (value: unknown) => calls.push(["clip", value]),
      setVisible: (value: boolean) => calls.push(["clip-visible", value]),
    },
    view: {
      webContents: wc,
      setBorderRadius: (radius: number) => radii.push(radius),
      getBounds: () => ({ ...rectangle, x: 0, y: 0 }),
      setBounds: (value: unknown) => calls.push(["bounds", value]),
      setVisible: (value: boolean) => calls.push(["visible", value]),
    },
  };
  const hide = bindHide("linux");
  const start = source.indexOf("function layoutBrowserPage(");
  const fn = source.slice(start, source.indexOf("async function start()", start));
  const applyViewport = () => applyBrowserViewport(wc, AUTOMATION_VIEWPORT, rectangle);
  await applyViewport();
  calls.length = 0;
  const update = new Function(
    "process",
    "current",
    "tabs",
    "window",
    "activeTabId",
    "previewBounds",
    "hide",
    "applyViewport",
    "syncComposerOverlay",
    "syncBrowserShield",
    "syncMacToolbarHover",
    `${fn}; return bounds`,
  )(
    { platform: "linux" },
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
      ["clip-visible", false],
      ["clip-visible", true],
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
    removed: unknown[] = [],
    floatingClosed: string[] = [];
  const tabs = new Map(
    ["first", "second"].map((id) => [
      id,
      {
        state: { id },
        clip: id,
        view: { webContents: { isDestroyed: () => false, close: () => closed.push(id) } },
        ...(id === "second" && {
          floatingWindow: { isDestroyed: () => false, close: () => floatingClosed.push(id) },
        }),
      },
    ]),
  );
  const start = source.indexOf("function closeWorkArea()");
  const fn = source.slice(start, source.indexOf("function current(", start));
  const closeStart = source.indexOf("function forgetNativeTab(");
  const close = source.slice(closeStart, source.indexOf("/**", closeStart));
  const run = new Function(
    "tabs",
    "window",
    "hide",
    "randomUUID",
    "emit",
    "syncBrowserShield",
    `let activeTabId = "first";let workAreaSessionId = "old";${fn}${close};closeWorkArea();return {activeTabId,workAreaSessionId}`,
  );
  const state = run(
    tabs,
    {
      isDestroyed: () => false,
      contentView: { removeChildView: (view: unknown) => removed.push(view) },
    },
    () => {},
    () => "new",
    () => {},
    () => {},
  );
  assert.deepEqual(closed, ["first", "second"]);
  assert.deepEqual(removed, ["first", "second"]);
  assert.deepEqual(floatingClosed, ["second"]);
  assert.equal(tabs.size, 0);
  assert.deepEqual(state, { activeTabId: null, workAreaSessionId: "new" });
});
