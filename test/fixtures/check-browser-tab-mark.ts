import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
const { chromium } = createRequire(
  process.env.TOT_PLAYWRIGHT_PACKAGE ??
    new URL("../../backend/apps/server/package.json", import.meta.url),
)("playwright-core") as typeof import("../../backend/apps/server/node_modules/playwright-core");
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  cacheDir: resolve(".tot/browser-tab-mark-vite"),
  optimizeDeps: { entries: ["test/fixtures/browser-tab-mark-browser.tsx"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "browser-tab-mark-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__browser-tab-mark", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__browser-tab-mark",
              '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/browser-tab-mark-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 5195, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 640, height: 80 },
    deviceScaleFactor: 3,
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const theme of ["dark", "light"]) {
    await page.goto(`http://127.0.0.1:5195/__browser-tab-mark?theme=${theme}`);
    await page.locator('[data-tab="agent"]').waitFor();
    await page.waitForFunction(() =>
      document.querySelector('[data-tab="agent"]')?.textContent?.includes("Pick"),
    );
    assert.equal(
      await page.locator('[data-tab="agent"]').getAttribute("title"),
      "Opened by Dev Tot · http://localhost:3159/",
    );
    assert.equal(await page.locator('[data-tab="agent"] .bg-primary').count(), 1);
    assert.equal(await page.locator('[data-tab="user"] .bg-primary').count(), 0);
    await page.screenshot({
      path: `/tmp/claude-1000/-home-hapwi--t3-worktrees-tot-t3-9f6ed118-494a621bdcaff422/65798f20-575e-4a33-8ddb-f1385e9aa28e/scratchpad/tab-mark-${theme}.png`,
    });
  }
  assert.deepEqual(errors, []);
  console.log("browser tab mark check passed");
} finally {
  await browser.close();
  await server.close();
}
