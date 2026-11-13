/** Isolated, invisible-window acceptance entry. Never run against an installed Tot profile. */
import { app, BrowserWindow, WebContentsView } from "electron";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceBrowser } from "./device-browser.ts";
import { AUTOMATION_VIEWPORT } from "./browser-viewport.ts";

export async function verifyBackgroundBrowser() {
  if (!["wayland", "x11"].includes(app.commandLine.getSwitchValue("ozone-platform")))
    throw new Error(
      "Choose Wayland or X11 for this fixture; native headless windows are not supported here.",
    );
  const capture = process.env.TOT_VERIFY_BROWSER_CAPTURE === "1";
  if (capture && process.env.TOT_VERIFY_BROWSER_MAPPED_DISPLAY !== "1")
    throw new Error("Native capture needs an explicitly permitted isolated mapped display.");
  const directory = await mkdtemp(join(tmpdir(), "tot-native-browser-"));
  app.setPath("userData", directory);
  const retainUntilCleanup = () => {};
  app.on("window-all-closed", retainUntilCleanup);
  await app.whenReady();
  const window = new BrowserWindow({
    show: false,
    focusable: false,
    width: 1400,
    height: 950,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const pages = new Map<string, WebContentsView>();
  const bridge = new DeviceBrowser({
    origin: "https://fixture.invalid",
    identityFile: join(directory, "identity"),
    label: "Headless acceptance",
    fetchHost: async () => {
      throw new Error("This acceptance check must not contact a Tot host.");
    },
    create: async () => {
      throw new Error("Only isolated fixture tabs may be opened.");
    },
    pages: () => [...pages].map(([id, view]) => ({ id, wc: view.webContents })),
    closePage: async (id) => {
      pages.get(id)?.webContents.close();
    },
    changed() {},
    painting: (id, enabled) => {
      const view = pages.get(id)!;
      if (enabled) window.contentView.addChildView(view, 0);
      view.setVisible(enabled);
    },
  });
  bridge.connection = new AbortController();
  let sequence = 0;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  bridge.send = (event) => {
    if (event.type !== "cdp") return;
    const packet = JSON.parse(String(event.message));
    const waiter = pending.get(packet.id);
    if (!waiter) return;
    pending.delete(packet.id);
    if (packet.error) waiter.reject(new Error(packet.error.message));
    else waiter.resolve(packet.result);
  };
  const send = async <T>(
    id: string,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> => {
    const command = ++sequence;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<T>((resolve, reject) => {
        timer = setTimeout(() => {
          pending.delete(command);
          reject(new Error(`Native ${method} timed out`));
        }, 10000);
        pending.set(command, { resolve: (value) => resolve(value as T), reject });
        bridge
          .relay(bridge.attached.get(id)!)
          .receive(JSON.stringify({ id: command, sessionId: "t3-preview-page", method, params }));
      });
    } finally {
      clearTimeout(timer);
    }
  };
  const evaluate = async (id: string, expression: string) =>
    (
      await send<{ result: { value: unknown } }>(id, "Runtime.evaluate", {
        expression,
        returnByValue: true,
      })
    ).result.value;
  try {
    await window.loadURL(
      "data:text/html,<body style='background:black;color:white'>Tot acceptance shell</body>",
    );
    if (capture) window.showInactive();
    for (const id of ["one", "two"]) {
      const view = new WebContentsView({
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      });
      pages.set(id, view);
      window.contentView.addChildView(view);
      view.setVisible(false);
      view.setBounds({ x: 0, y: 0, ...AUTOMATION_VIEWPORT });
      await view.webContents.loadURL(
        `data:text/html,<body style='margin:32px;background:white;color:black'><h1>${id}</h1><input style='width:200px;height:40px'><button onclick='this.textContent="Clicked"'>Fixture button</button></body>`,
      );
      view.webContents.enableDeviceEmulation({
        screenPosition: "desktop",
        screenSize: AUTOMATION_VIEWPORT,
        viewPosition: { x: 0, y: 0 },
        deviceScaleFactor: 0,
        viewSize: AUTOMATION_VIEWPORT,
        scale: 1,
      });
      bridge.attach({ id, wc: view.webContents }, { threadId: `persona-${id}`, tabId: id });
      assert.deepEqual(
        await evaluate(id, "({width:innerWidth,height:innerHeight})"),
        AUTOMATION_VIEWPORT,
      );
    }
    assert.equal(
      await evaluate("one", "document.querySelector('input').focus();document.hasFocus()"),
      true,
    );
    await send("one", "Input.insertText", { text: "Local background input" });
    assert.equal(
      await evaluate("one", "document.querySelector('input').value"),
      "Local background input",
    );
    assert.equal(await evaluate("two", "document.querySelector('input').value"), "");
    for (const id of capture ? ["one", "two"] : []) {
      const result = await send<{ data: string }>(id, "Page.captureScreenshot", {
        format: "png",
        fromSurface: false,
      });
      const png = Buffer.from(result.data, "base64");
      assert.deepEqual(
        { width: png.readUInt32BE(16), height: png.readUInt32BE(20) },
        AUTOMATION_VIEWPORT,
      );
      assert.equal(
        pages.get(id)?.getVisible(),
        false,
        "a completed screenshot leaves the guest hidden",
      );
    }
    assert.notEqual(
      BrowserWindow.getFocusedWindow(),
      window,
      "automation never focuses the operating-system window",
    );
    assert.equal(pages.size, 2);
    assert.equal(window.isVisible(), capture, "DOM-only mode never shows the test window");
    console.log(
      JSON.stringify({
        backgroundTabs: 2,
        independentInput: true,
        viewport: AUTOMATION_VIEWPORT,
        nativePngs: capture ? 2 : 0,
        captureVerified: capture,
        foregroundFocus: false,
        mappedWindow: capture,
      }),
    );
  } finally {
    bridge.stop();
    for (const view of pages.values())
      if (!view.webContents.isDestroyed()) view.webContents.close();
    window.destroy();
    await rm(directory, { recursive: true, force: true });
    app.off("window-all-closed", retainUntilCleanup);
  }
}
if (process.env.TOT_VERIFY_BROWSER_BACKGROUND === "1") {
  verifyBackgroundBrowser().then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
}
