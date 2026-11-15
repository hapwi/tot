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
  cacheDir: resolve(".tot/worker-header-vite"),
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
              '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/worker-activity-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 5194, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  for (const [width, theme] of [
    [820, "dark"],
    [390, "dark"],
    [820, "light"],
  ] as const) {
    const page = await browser.newPage({
      viewport: { width, height: 260 },
      deviceScaleFactor: 2,
      colorScheme: theme,
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("http://127.0.0.1:5194/__worker-activity");
    const header = page.locator("header").first();
    await header.waitFor();
    await page.waitForTimeout(1200);
    // No footer: everything about the worker lives in the header.
    assert.equal(await page.locator("footer").count(), 0);
    assert.match((await header.innerText()).replace(/\s+/g, " "), /Read-only/);
    await page.screenshot({
      path: `/tmp/claude-1000/-home-hapwi--t3-worktrees-tot-t3-9f6ed118-494a621bdcaff422/65798f20-575e-4a33-8ddb-f1385e9aa28e/scratchpad/worker-header-${width}-${theme}.png`,
    });
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("worker header check passed");
} finally {
  await browser.close();
  await server.close();
}
