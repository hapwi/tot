import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
const { chromium } = createRequire(
  process.env.TOT_PLAYWRIGHT_PACKAGE ??
    new URL("../../backend/apps/server/package.json", import.meta.url),
)("playwright-core");
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  cacheDir: resolve("/tmp/tot-ui-redesign-vite"),
  optimizeDeps: { entries: ["test/fixtures/ui-redesign-browser.tsx"] },
  define: { "import.meta.env.DEV": "false" },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "ui-redesign-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__ui-redesign", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__ui-redesign",
              '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/ui-redesign-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 5199, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  await page.route("**/api/**", (route) => route.fulfill({ json: { personas: [], entries: [] } }));
  await mkdir(".tot/handoffs/ui-redesign", { recursive: true });
  for (const [name, width, height] of [
    ["desktop", 1440, 920],
    ["mobile", 390, 844],
    ["narrow", 320, 568],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const state of ["idle", "active", "light"] as const) {
      await page.goto(
        `http://127.0.0.1:5199/__ui-redesign?${state === "active" ? "active" : state === "light" ? "light" : ""}`,
      );
      const editor = page.getByRole("textbox", { name: "Message" });
      await editor.waitFor({ timeout: 15000 });
      await page.mouse.move(0, 0);
      await page.waitForTimeout(250);
      await page.screenshot({ path: `.tot/handoffs/ui-redesign/${name}-${state}.png` });
      const input = await page.locator(".tot-composer-main").boundingBox();
      assert.ok(
        input && input.height <= 110,
        `compact composer ${name} ${state}: ${input?.height}`,
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        "no horizontal overflow",
      );
      if (state === "active") {
        const working = page.getByRole("status", { name: "Tot: Tot is working" });
        const status = await working.boundingBox();
        assert.ok(
          status && input && status.y + status.height <= input.y,
          "working status is outside input",
        );
        await page.getByRole("button", { name: /Tasks:/ }).click();
        await page.getByRole("button", { name: /Refine Tot composer/ }).waitFor();
        await page.screenshot({ path: `.tot/handoffs/ui-redesign/${name}-tasks.png` });
        await page.keyboard.press("Escape");
      } else assert.equal(await page.locator('[data-slot="tot-working-card"]').count(), 0);
      if (state === "active")
        await page.getByRole("button", { name: "Stop response", exact: true }).waitFor();
      await editor.fill("Keep this draft while opening controls");
      await page.getByRole("button", { name: "Run settings", exact: true }).click();
      await page.getByRole("dialog", { name: "Run settings" }).waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await editor.inputValue(), "Keep this draft while opening controls");
      await editor.fill("A longer prompt\n".repeat(25));
      const expanded = await editor.boundingBox();
      assert.ok(expanded && expanded.height <= 195, "prompt capped to eight lines");
      await page.screenshot({ path: `.tot/handoffs/ui-redesign/${name}-${state}-expanded.png` });
      await editor.fill("");
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: desktop/mobile idle, active, light, multiline cap, task access, settings, retained draft and no overflow. Screenshots in .tot/handoffs/ui-redesign.",
  );
} finally {
  await browser.close();
  await server.close();
}
