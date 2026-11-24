/** Uses a disposable Electron profile; never changes the installed app or OS theme. */
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { stripTypeScriptTypes } from "node:module";
const { _electron } = createRequire(
  new URL("../../backend/apps/server/package.json", import.meta.url),
)("playwright-core") as typeof import("../../backend/apps/server/node_modules/playwright-core");
const directory = await mkdtemp(join(tmpdir(), "tot-browser-appearance-"));
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
try {
  const preloadPath = join(directory, "browser-input-preload.cjs");
  for (const [source, name] of [
    ["browser-input-preload.cts", "browser-input-preload.cjs"],
    ["browser-session.ts", "browser-session.mjs"],
  ]) {
    const contents = await readFile(new URL(`../../desktop/${source}`, import.meta.url), "utf8");
    await writeFile(join(directory, name), stripTypeScriptTypes(contents));
  }
  await writeFile(
    join(directory, "main.cjs"),
    `
    const { app, BrowserWindow, nativeTheme } = require("electron");
    app.setPath("userData", require("node:path").join(__dirname, "profile"));
    app.disableHardwareAcceleration();
    app.whenReady().then(async () => {
      globalThis.applyBrowserAppearance = (await import("./browser-session.mjs")).applyBrowserAppearance;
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
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = "dark";
  });
  const canvases = await app.evaluate(
    async ({ BrowserWindow, WebContentsView, nativeTheme, session }, path) => {
      const { applyBrowserAppearance } = globalThis as typeof globalThis & {
        applyBrowserAppearance: typeof import("../../desktop/browser-session.ts").applyBrowserAppearance;
      };
      const profile = session.fromPartition("tot-test-search-appearance");
      await profile.protocol.handle("https", (request) => {
        const pinnedLight = new URL(request.url).pathname === "/light";
        return new Response(
          `<!doctype html><html><head><style>html{background:Canvas}</style>
              <script>window.earlyCanvas = getComputedStyle(document.documentElement).backgroundColor</script>
              <meta name="color-scheme" content="${pinnedLight ? "light" : ""}">
              ${pinnedLight ? "<style>:root{color-scheme:light}</style>" : ""}
              <script>window.initialDark = matchMedia("(prefers-color-scheme: dark)").matches</script></head>
              <body style="background:Canvas">Search fixture</body></html>`,
          { headers: { "content-type": "text/html" } },
        );
      });
      const window = BrowserWindow.getAllWindows()[0]!;
      const view = new WebContentsView({
        webPreferences: { session: profile, preload: path, sandbox: true },
      });
      window.contentView.addChildView(view);
      view.setBounds({ x: 0, y: 0, width: 400, height: 300 });
      const canvas = async (url: string) => {
        await view.webContents.loadURL(url);
        return view.webContents.executeJavaScript(`({
          background: getComputedStyle(document.body).backgroundColor,
          earlyCanvas: window.earlyCanvas,
          dark: window.initialDark,
        })`);
      };
      try {
        await view.webContents.loadURL("about:blank");
        await applyBrowserAppearance(view, "system", nativeTheme.shouldUseDarkColors);
        const initial = await canvas("https://search.brave.com/search?q=fixture");
        const siteOverride = await canvas("https://search.brave.com/light");
        const otherSite = await canvas("https://example.test/");
        nativeTheme.themeSource = "light";
        await applyBrowserAppearance(view, "system", nativeTheme.shouldUseDarkColors);
        const systemLight = await canvas("https://search.brave.com/search?q=fixture");
        return { initial, siteOverride, otherSite, systemLight };
      } finally {
        view.webContents.close();
      }
    },
    preloadPath,
  );
  assert.equal(canvases.initial.dark, true, "the first search document sees system dark");
  assert.notEqual(canvases.initial.earlyCanvas, "rgb(255, 255, 255)", "the canvas is dark before Brave adds its theme metadata");
  assert.notEqual(canvases.initial.background, "rgb(255, 255, 255)", "the initial canvas is dark");
  assert.equal(canvases.siteOverride.background, "rgb(255, 255, 255)", "site styles take precedence");
  assert.equal(canvases.otherSite.background, "rgb(255, 255, 255)", "other origins own their canvas");
  assert.equal(canvases.systemLight.dark, false, "the next search sees system light");
  assert.equal(canvases.systemLight.background, "rgb(255, 255, 255)", "the light canvas stays light");
  console.log("PASS: first search canvas, system appearance, site choice, and explicit tab overrides.");
} finally {
  await app?.close();
  await rm(directory, { recursive: true, force: true });
}
