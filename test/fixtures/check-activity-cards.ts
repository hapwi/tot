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
  cacheDir: resolve("/tmp/tot-activity-cards-vite"),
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
  server: { host: "127.0.0.1", port: 5209, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  const pauses: unknown[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", (route) => {
    if (new URL(route.request().url()).pathname === "/api/agent/stop") {
      pauses.push(route.request().postDataJSON());
      return route.fulfill({ json: { status: "confirmed" } });
    }
    return route.fulfill({ json: { personas: [], entries: [] } });
  });
  const artifacts = resolve("/tmp/tot-activity-cards");
  await mkdir(artifacts, { recursive: true });
  for (const [name, width, height] of [
    ["desktop", 1440, 920],
    ["phone", 390, 844],
    ["narrow", 320, 568],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("http://127.0.0.1:5209/__ui-redesign?activity&active&cold");
    const editor = page.getByRole("textbox", { name: "Message" });
    await editor.fill("Retained draft");
    await page.evaluate(() => (window as any).connectionFixture.snapshot());
    const sync = page.getByRole("status").filter({ hasText: "Syncing conversation" });
    await sync.waitFor();
    assert.equal(await sync.count(), 1, "one accessible sync announcement");
    assert.equal(
      await page.getByText("Syncing conversation", { exact: true }).count(),
      0,
      "no upper sync label",
    );
    assert.equal(
      await page
        .locator("form")
        .getByRole("status")
        .filter({ hasText: "Syncing conversation" })
        .count(),
      1,
    );
    await page.evaluate(() => (window as any).connectionFixture.synchronized());
    const own = page.getByRole("status", { name: "Tot: Tot is working" });
    await own.waitFor();
    await page.waitForTimeout(400);
    const row = page.locator('[data-slot="composer-activity-row"]');
    const ownBox = await own.boundingBox();
    const promptBox = await page.locator(".tot-composer-main").boundingBox();
    assert.ok(
      ownBox && promptBox && ownBox.height === 28 && ownBox.y + ownBox.height <= promptBox.y,
      "individual card above input",
    );
    assert.equal(await own.evaluate((el) => getComputedStyle(el).borderTopWidth), "1px");
    assert.notEqual(
      await page
        .locator('[data-slot="tot-working-card"]')
        .evaluate((el) => getComputedStyle(el).transitionDuration),
      "0s",
      "motion-enabled cards retain their entrance/exit transition",
    );
    const project = page.getByRole("button").filter({ hasText: "Working in Project 0" });
    await project.click();
    await page.getByRole("dialog", { name: "Project 0 threads" }).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Project task 0", exact: true }).count(),
      1,
    );
    await page.getByRole("button", { name: "Project task 0", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => (window as any).openedThread), {
      id: "worker-0",
      environmentId: "worker-env",
    });
    await page.getByRole("button", { name: "Pause Project task 0", exact: true }).first().click();
    await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
    assert.deepEqual(pauses.at(-1), {
      threadId: "worker-0",
      runId: "run-0",
      environmentId: "worker-env",
    });
    const overflow = await row.evaluate((el) => el.scrollWidth > el.clientWidth);
    if (width < 640) {
      assert.ok(overflow, "cards scroll within narrow row");
      await row.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
      });
      assert.ok(await row.evaluate((el) => el.scrollLeft > 0));
    }
    if (overflow) {
      await row.evaluate((el) => {
        el.scrollLeft = 0;
      });
      const bounds = (await row.boundingBox())!;
      await page.mouse.move(bounds.x + bounds.width - 15, bounds.y + bounds.height / 2);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width - 115, bounds.y + bounds.height / 2, {
        steps: 8,
      });
      await page.mouse.up();
      assert.ok(
        await row.evaluate((el) => el.scrollLeft > 0),
        "desktop pointer drag scrolls the row",
      );
      await row.evaluate((el) => {
        el.scrollLeft = 0;
      });
    }
    await page.evaluate(() => {
      const thread = document.querySelector<HTMLElement>('[aria-label="Messages"]')!;
      const dock = document.querySelector<HTMLElement>(".tot-composer-dock")!;
      thread.style.flex = "1 1 0%";
      thread.style.minHeight = "0";
      thread.style.overflowY = "auto";
      // Match the application's measured overlay inset when the row changes height.
      thread.style.paddingBottom = `${Math.ceil(dock.getBoundingClientRect().height)}px`;
      for (let i = 0; i < 30; i++) {
        const message = document.createElement("p");
        message.textContent = `Scrolling thread message ${i}`;
        thread.append(message);
      }
      thread.scrollTop = thread.scrollHeight;
    });
    const lastMessage = await page
      .getByText("Scrolling thread message 29", { exact: true })
      .boundingBox();
    const rowBox = await row.boundingBox();
    assert.ok(
      lastMessage && rowBox && lastMessage.y + lastMessage.height <= rowBox.y,
      "scrolled thread clears the measured activity dock",
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${artifacts}/${name}.png` });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(
      () =>
        document.querySelector('[data-slot="tot-working-card"]')?.getAttribute("data-motion") ===
        "off",
    );
    assert.equal(
      await page
        .locator('[data-slot="tot-working-card"]')
        .evaluate((el) => getComputedStyle(el).transitionDuration),
      "0s",
    );
    assert.equal(await project.evaluate((el) => getComputedStyle(el).animationName), "none");
    await page.evaluate(() => (window as any).connectionFixture.offline());
    await page.getByRole("status", { name: "Tot: Connection lost" }).waitFor();
    await page
      .locator("form")
      .getByRole("status")
      .filter({ hasText: "Reconnecting to Tot" })
      .waitFor();
    assert.equal(await editor.inputValue(), "Retained draft");
    console.log(
      `PASS ${name}: single sync, bordered cards, scrolling, controls, errors, retained draft and reduced motion`,
    );
  }
  assert.deepEqual(errors, []);
  console.log(`Screenshots ${artifacts}`);
} finally {
  await browser.close();
  await server.close();
}
