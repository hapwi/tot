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
)("playwright-core") as typeof import("../../backend/apps/server/node_modules/playwright-core");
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
  await page.addInitScript(() => localStorage.clear());
  await page.route("**/api/**", (route) => {
    if (new URL(route.request().url()).pathname === "/api/fixture-image.png")
      return route.fulfill({
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8t8AAAAASUVORK5CYII=",
          "base64",
        ),
      });
    return route.fulfill({ json: { personas: [], entries: [] } });
  });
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
      assert.equal(await page.getByText("Conversation", { exact: true }).count(), 0);
      const dock = page.getByRole("region", { name: "Background activity" });
      if (state !== "active")
        assert.equal(await dock.isVisible(), false, "idle activity has no empty region");
      await editor.click();
      assert.equal(
        await page
          .locator(".tot-composer-main")
          .evaluate((el) => getComputedStyle(el).outlineStyle),
        "none",
      );
      const trayBorder = await page
        .locator(".tot-composer-tray")
        .evaluate((el) => getComputedStyle(el).borderColor);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      assert.equal(
        await editor.evaluate((el) => getComputedStyle(el).outlineStyle),
        "solid",
        "keyboard editor focus remains visible",
      );
      assert.equal(
        await page.locator(".tot-composer-tray").evaluate((el) => getComputedStyle(el).borderColor),
        trayBorder,
      );
      await editor.click();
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
      if (state === "active") {
        await page.locator('input[type="file"]').setInputFiles({
          name: "fixture.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8t8AAAAASUVORK5CYII=",
            "base64",
          ),
        });
        await page.locator('[data-slot="composer-image"]').waitFor();
        assert.equal(
          await page.locator('.tot-composer-main [data-slot="composer-image"]').count(),
          0,
          "preview stays outside the prompt surface",
        );
        const preview = await page.locator(".tot-composer-previews").boundingBox();
        const prompt = await page.locator(".tot-composer-main").boundingBox();
        assert.ok(
          preview && prompt && preview.height <= 160 && preview.y + preview.height <= prompt.y,
          "bounded preview above prompt",
        );
        await page.screenshot({ path: `.tot/handoffs/ui-redesign/${name}-attachments.png` });
      }
    }
  }
  await page.goto("http://127.0.0.1:5199/__ui-redesign?cold");
  const coldEditor = page.getByTestId("composer-editor");
  await coldEditor.fill("First draft stays here");
  await page.getByRole("status").filter({ hasText: "Connecting to Tot" }).waitFor();
  assert.ok(
    (await page.locator("form").innerText()).includes("Connecting to Tot"),
    "cold connection is not reconnecting",
  );
  await page.evaluate(() => (window as any).connectionFixture.snapshot());
  assert.ok((await page.locator("form").innerText()).includes("Syncing conversation"));
  await page.evaluate(() => (window as any).connectionFixture.synchronized());
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  await page.evaluate(() => (window as any).connectionFixture.offline());
  assert.ok((await page.locator("form").innerText()).includes("Reconnecting to Tot"));
  assert.equal(await coldEditor.inputValue(), "First draft stays here");
  assert.deepEqual(errors, []);
  console.log(
    "PASS: desktop/mobile idle, active, light, multiline cap, task access, settings, retained draft and no overflow. Screenshots in .tot/handoffs/ui-redesign.",
  );
} finally {
  await browser.close();
  await server.close();
}
