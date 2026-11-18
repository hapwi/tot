/** Uses a disposable Electron profile; never changes the installed app or OS theme. */
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
const { _electron } = createRequire(
  new URL("../../backend/apps/server/package.json", import.meta.url),
)("playwright-core") as typeof import("../../backend/apps/server/node_modules/playwright-core");
const directory = await mkdtemp(join(tmpdir(), "tot-browser-appearance-"));
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
try {
  await writeFile(
    join(directory, "main.cjs"),
    `
    const { app, BrowserWindow, nativeTheme } = require("electron");
    app.setPath("userData", require("node:path").join(__dirname, "profile"));
    app.disableHardwareAcceleration();
    app.whenReady().then(async () => {
      nativeTheme.themeSource = "dark";
      const window = new BrowserWindow({ show: false });
      await window.loadURL("data:text/html,<title>Appearance check</title>");
    });
  `,
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[0] !== "ELECTRON_RUN_AS_NODE" && entry[1] !== undefined,
    ),
  );
  app = await _electron.launch({
    executablePath: resolve(
      process.platform === "darwin"
        ? "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
        : "node_modules/electron/dist/electron",
    ),
    args: [
      ...(process.platform === "linux" ? ["--ozone-platform=x11"] : []),
      join(directory, "main.cjs"),
    ],
    env,
    timeout: 15000,
  });
  const page = await app.firstWindow();
  const dark = () => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
  await page.emulateMedia({ colorScheme: "light" });
  assert.equal(await dark(), false, "explicit light is honored");
  await page.emulateMedia({ colorScheme: null });
  assert.equal(
    await dark(),
    true,
    "System clears light emulation and restores Electron's OS appearance",
  );
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = "light";
  });
  await page.waitForFunction(() => matchMedia("(prefers-color-scheme: light)").matches);
  await page.emulateMedia({ colorScheme: "dark" });
  assert.equal(await dark(), true, "explicit dark overrides a light system");
  await page.reload();
  assert.equal(await dark(), true, "override survives navigation");
  await page.emulateMedia({ colorScheme: null });
  assert.equal(await dark(), false, "System follows the latest appearance after navigation");
  console.log("PASS: Electron System dark/light changes, explicit overrides, reset and reload.");
} finally {
  await app?.close();
  await rm(directory, { recursive: true, force: true });
}
