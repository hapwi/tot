import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const pathFile = join(root, "node_modules/electron/path.txt");
const executable = existsSync(pathFile)
  ? join(root, "node_modules/electron/dist", readFileSync(pathFile, "utf8").trim())
  : null;
const headless =
  process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;

// Mirrors desktop startup with real Electron windows: onboarding closes its only window and
// startup resumes with the selected connection before Electron reports that no windows
// remain. Startup then awaits the host check before it creates the main window.
const fixture = (lifecycle: string) => `
import { app, BrowserWindow, WebContentsView } from "electron";
import { closeViewContents, desktopLifecycle } from ${JSON.stringify(lifecycle)};
const events = [];
app.on("window-all-closed", () => events.push("window-all-closed"));
const lifecycle = desktopLifecycle(app);
app.on("will-quit", () => console.log("EVENTS " + JSON.stringify(events)));
function onboarding() {
  return new Promise((resolve) => {
    const setup = new BrowserWindow({ show: false });
    setup.on("closed", () => resolve({ mode: "remote", origin: "https://tot.example" }));
    setup.webContents.once("did-finish-load", () => setup.close());
    void setup.loadURL("data:text/html,onboarding");
  });
}
app.whenReady().then(async () => {
  const selected = await onboarding();
  events.push("selected " + selected.mode);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const main = new BrowserWindow({ show: false });
  const released = new WebContentsView();
  const remaining = new WebContentsView();
  main.contentView.addChildView(released);
  main.contentView.addChildView(remaining);
  released.webContents.close();
  main.once("closed", () => {
    closeViewContents(released);
    closeViewContents(remaining);
    closeViewContents(remaining);
  });
  lifecycle.mainWindowOpened();
  events.push("main window");
  main.webContents.once("did-finish-load", () => main.close());
  void main.loadURL("data:text/html,tot");
});
`;

test(
  "closing onboarding before the main window opens does not quit Tot",
  { skip: !executable ? "Electron is not installed" : headless && "No display for Electron" },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "tot-desktop-lifecycle-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const lifecycle = pathToFileURL(join(root, "desktop/lifecycle.ts")).href;
    await writeFile(join(directory, "main.mjs"), fixture(lifecycle));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(executable!, [join(directory, "main.mjs")], { env });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const code = await new Promise((resolve) => child.on("exit", resolve));
    assert.equal(code, 0, output);
    const events = output.match(/^EVENTS (.*)$/m);
    assert.ok(events, output);
    assert.deepEqual(JSON.parse(events[1]), [
      "selected remote",
      "window-all-closed",
      "main window",
      "window-all-closed",
    ]);
  },
);
