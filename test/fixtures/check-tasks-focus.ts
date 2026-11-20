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
  cacheDir: resolve(".tot/tasks-focus-vite"),
  optimizeDeps: { entries: ["test/fixtures/tasks-browser.tsx"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "tasks-focus-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__tasks-focus", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__tasks-focus",
              '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/tasks-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 5196, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:5196/__tasks-focus");
  const trigger = page.getByRole("button", { name: /^Tasks:/ });
  await trigger.waitFor();
  const outlined = () =>
    page
      .waitForFunction(() => {
        const panel = document.querySelector('[data-slot="popover-content"]');
        return panel?.contains(document.activeElement) ?? false;
      })
      .then(() => page.waitForTimeout(150))
      .then(() =>
        page.evaluate(() => {
          const panel = document.querySelector('[data-slot="popover-content"]');
          const focused = document.activeElement;
          return {
            open: Boolean(panel),
            focusedIsPanel: focused === panel,
            focusVisibleInside: [...(panel?.querySelectorAll("*") ?? [])].some((node) =>
              node.matches(":focus-visible"),
            ),
          };
        }),
      );
  // Keyboard opening is when the browser shows focus rings.
  await trigger.focus();
  await page.keyboard.press("Enter");
  await page.locator('[data-slot="popover-content"]').waitFor();
  assert.deepEqual(await outlined(), {
    open: true,
    focusedIsPanel: true,
    focusVisibleInside: false,
  });
  // Tab still reaches the panel's controls for keyboard users.
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() =>
      Boolean(
        document.querySelector('[data-slot="popover-content"]')?.contains(document.activeElement),
      ),
    ),
    true,
  );
  await page.keyboard.press("Escape");
  // A pointer opening outlines nothing either, inside the panel or out.
  await trigger.click();
  await page.locator('[data-slot="popover-content"]').waitFor();
  await page.waitForTimeout(300);
  assert.equal(
    await page.evaluate(() =>
      [...document.querySelectorAll("*")].some((node) => node.matches(":focus-visible")),
    ),
    false,
  );
  await page.evaluate(() => {
    const attached: string[] = [];
    Reflect.set(window, "attachedTasks", attached);
    window.addEventListener("tot-task-reference", (event) => {
      attached.push((event as CustomEvent).detail.taskId);
      document.getElementById("draft")?.focus();
    });
  });
  const draft = page.getByLabel("Task draft");
  await page.getByRole("button", { name: /Improve keyboard navigation.*Add to chat/ }).click();
  await page.locator('[data-slot="popover-content"]').waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => Reflect.get(window, "attachedTasks")), ["working"]);
  assert.equal(await draft.evaluate((element) => document.activeElement === element), true);
  await trigger.click();
  await page.getByRole("button", { name: "Open Improve keyboard navigation in work area" }).click();
  await page.getByRole("button", { name: "Back to conversation" }).waitFor();
  assert.deepEqual(await page.evaluate(() => Reflect.get(window, "attachedTasks")), ["working"]);
  assert.deepEqual(errors, []);
  console.log("tasks focus check passed");
} finally {
  await browser.close();
  await server.close();
}
