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
  cacheDir: resolve(".tot/work-status-vite"),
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
  server: { host: "127.0.0.1", port: 5198, strictPort: true, watch: null },
});
await server.listen();

try {
  for (const engine of process.env.TOT_WORK_STATUS_WEBKIT ? [webkit] : [chromium]) {
    const browser = await engine.launch({
      ...(engine === chromium
        ? { executablePath: "/usr/bin/chromium" }
        : process.env.TOT_WEBKIT_EXECUTABLE
          ? { executablePath: process.env.TOT_WEBKIT_EXECUTABLE }
          : {}),
      headless: true,
    });
    try {
      for (const mobile of [true, false]) {
        for (const state of ["working", "done"]) {
          for (const structured of process.env.TOT_EXPECT_WORK_STATUS_FAILURE
            ? [false]
            : [false, true]) {
            const page = await browser.newPage({
              viewport: { width: mobile ? 390 : 1280, height: 844 },
              isMobile: mobile,
              hasTouch: mobile,
            });
            const errors: string[] = [];
            page.on("pageerror", (error) => errors.push(error.message));
            await page.route("**/api/**", (route) => route.abort());
            const url = `http://127.0.0.1:5198/__worker-activity?state=${state}${structured ? "&structured" : ""}`;
            await page.goto(url);
            const pill = page.getByRole("button", { name: /^Ship the ready changes/ });
            await pill.waitFor();
            if (mobile) await pill.tap();
            else await pill.click();
            await page.waitForTimeout(100);
            if (process.env.TOT_EXPECT_WORK_STATUS_FAILURE) {
              assert.ok(errors.some((error) => error.includes("replaceAll")));
              assert.equal(await page.locator("#root").innerText(), "");
              console.log(
                `REPRO ${engine.name()} ${mobile ? "iPhone touch" : "desktop"} ${state}: replaceAll TypeError; React root blank; URL unchanged=${page.url() === url}`,
              );
              await page.close();
              continue;
            }
            assert.deepEqual(
              errors,
              [],
              `${engine.name()} ${mobile ? "iPhone" : "desktop"} ${state} runtime errors`,
            );
            const details = page.getByRole("article", { name: "Ship the ready changes" });
            await details.waitFor();
            await details.getByText("Repository or branch changed", { exact: true }).waitFor();
            if (structured)
              await details.getByText("Confirm the result", { exact: true }).waitFor();
            await mkdir(".tot/handoffs/work-status", { recursive: true });
            await page.screenshot({
              path: `.tot/handoffs/work-status/${engine.name()}-${mobile ? "iphone" : "desktop"}-${state}-${structured}-details.png`,
            });
            await details.getByRole("button", { name: /^Open Fixture worker/ }).click();
            const worker = page.getByRole("region", { name: /^Conversation:/ });
            await worker.waitFor();
            await worker
              .getByRole("status")
              .getByText(state === "working" ? "Working" : "Read-only", { exact: true })
              .waitFor();
            await page.getByRole("button", { name: "Hide work area", exact: true }).click();
            await pill.waitFor({ state: "visible" });
            await page.getByRole("button", { name: /^Tasks:/ }).click();
            await page.getByRole("dialog").waitFor();
            assert.equal(page.url(), url, "work navigation stays in the conversation document");
            assert.deepEqual(errors, []);
            await mkdir(".tot/handoffs/work-status", { recursive: true });
            await page.screenshot({
              path: `.tot/handoffs/work-status/${engine.name()}-${mobile ? "iphone" : "desktop"}-${state}-${structured}.png`,
            });
            console.log(
              `PASS ${engine.name()} ${mobile ? "iPhone touch" : "desktop"} ${state} ${structured ? "structured" : "legacy"}: pill, details, worker, return, tasks; no runtime errors or document navigation`,
            );
            await page.close();
          }
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
