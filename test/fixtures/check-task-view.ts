import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
const { chromium, webkit } = createRequire(
  process.env.TOT_PLAYWRIGHT_PACKAGE ??
    new URL("../../backend/apps/server/package.json", import.meta.url),
)("playwright-core") as typeof import("../../backend/apps/server/node_modules/playwright-core");
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  cacheDir: resolve(".tot/task-view-vite"),
  optimizeDeps: { entries: ["test/fixtures/work-status-browser.tsx"] },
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
              '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body><div id="root"></div><script type="module" src="/test/fixtures/work-status-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 5193, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  for (const state of ["working", "done"]) {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1.5,
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/**", (route) => route.abort());
    await page.goto(`http://127.0.0.1:5193/__worker-activity?state=${state}&structured`);
    const pill = page.getByRole("button", { name: /^Ship the ready changes/ });
    await pill.waitFor();
    await pill.click();
    await page.getByRole("heading", { level: 1, name: "Ship the ready changes" }).waitFor();
    // The worker's own name is kept when it is complete.
    await page.getByText("Fixture worker", { exact: true }).waitFor();
    await page
      .locator("#workbench")
      .screenshot({
        path: `/tmp/claude-1000/-home-hapwi--t3-worktrees-tot-t3-9f6ed118-494a621bdcaff422/65798f20-575e-4a33-8ddb-f1385e9aa28e/scratchpad/task-view-${state}.png`,
      });
    if (state === "done") {
      await page.getByTitle("Tasks").click();
      await page.getByRole("tab", { name: /^Done/ }).click();
      await page.getByText("Recently finished").waitFor();
      await page.getByRole("button", { name: "Clear all" }).waitFor();
      await page.waitForTimeout(400);
      await page
        .locator('[data-slot="popover-content"]')
        .screenshot({
          path: `/tmp/claude-1000/-home-hapwi--t3-worktrees-tot-t3-9f6ed118-494a621bdcaff422/65798f20-575e-4a33-8ddb-f1385e9aa28e/scratchpad/tasks-done.png`,
        });
    }
    if (errors.length) throw new Error(errors.join("\n"));
    await page.close();
  }
  console.log("task view check passed");
} finally {
  await browser.close();
  await server.close();
}
