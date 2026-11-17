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

test("closing a panel retains a full desktop viewport without selecting or showing the tab", () => {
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
      ["bounds", { x: 0, y: 0, ...(viewport ?? AUTOMATION_VIEWPORT) }],
      ["emulation"],
      ["muted", true],
    ]);
    calls.length = 0;
    hide({ ...tab, painting: true });
    assert.deepEqual(calls[0], ["visible", false], "capture must not reveal the hidden guest");
    assert.equal(calls.some(call => Array.isArray(call) && call[0] === "layer"), false);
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
