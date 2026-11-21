import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
const { chromium } = createRequire(
  new URL("../../backend/apps/server/package.json", import.meta.url),
)("playwright-core") as typeof import("../../backend/apps/server/node_modules/playwright-core");
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  cacheDir: resolve(".tot/worker-activity-vite"),
  optimizeDeps: { entries: ["test/fixtures/worker-activity-browser.tsx"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "worker-activity-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__worker-activity", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__worker-activity",
              '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/test/fixtures/worker-activity-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 5198, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  for (const width of [1100, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      reducedMotion: "reduce",
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      errors.push(error.message);
      console.error(error.message);
    });
    page.setDefaultTimeout(8000);
    await page.goto("http://127.0.0.1:5198/__worker-activity");
    const header = page.getByRole("heading", { name: "Worker activity fixture" }).locator("..");
    const activity = header.locator("[data-worker-activity]");
    await header
      .getByText("Working", { exact: true })
      .waitFor()
      .catch(async (error) => {
        console.error(await page.locator("body").innerText());
        throw error;
      });
    assert.equal(await page.getByText("Working…", { exact: true }).count(), 0);
    for (const [status, type, label, connected] of [
      ["running", "reasoning", "Thinking…", true],
      ["running", "", "Syncing activity…", false],
      ["running", "file_search", "Searching files…", true],
    ] as const) {
      await page.evaluate(
        ([status, type, connected]) => (window as any).fixture.update(status, type, connected),
        [status, type, connected],
      );
      await activity.getByText(label, { exact: true }).waitFor();
    }
    const current = page.getByRole("button", { name: "Current activity", exact: true });
    await current.waitFor();
    assert.equal(await current.getAttribute("aria-expanded"), "true");
    await page.getByText("Searching files", { exact: true }).waitFor();
    assert.equal(await page.getByText("PRIVATE REASONING", { exact: true }).count(), 0);
    await current.click();
    assert.equal(await current.getAttribute("aria-expanded"), "false");
    await current.click();
    const labelBox = await activity.boundingBox();
    assert.ok(
      labelBox && labelBox.width > 40 && labelBox.y < 100,
      "live activity is readable near the title",
    );
    await mkdir(".tot/handoffs/worker-activity", { recursive: true });
    await page.screenshot({ path: `.tot/handoffs/worker-activity/working-${width}.png` });
    await page.evaluate(() => (window as any).fixture.update("waiting"));
    await header.getByText("Waiting for input", { exact: true }).waitFor();
    for (const status of ["completed", "failed", "interrupted", "cancelled"]) {
      await page.evaluate((status) => (window as any).fixture.update(status), status);
      await activity.waitFor({ state: "detached" });
    }
    assert.deepEqual(errors, []);
    console.log(
      `PASS worker viewer ${width}px: header status, expanded live work and settled runs`,
    );
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
