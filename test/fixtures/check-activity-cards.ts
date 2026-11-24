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
  cacheDir: resolve(process.env.TOT_ACTIVITY_FIXTURE_CACHE ?? "/tmp/tot-activity-cards-vite"),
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
  const projectBotOnly = process.argv.includes("--project-bot");
  const timersOnly = process.argv.includes("--timers");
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
  if (timersOnly) {
    const startedAt = new Date(Date.now() - 70_000).toISOString();
    await page.route("**/api/act-as", (route) => route.fulfill({ json: {
      personas: [{ id: "research", name: "Research", threadId: "research-thread", working: true, startedAt }],
      projectBots: [{ id: "lead", name: "Fixture lead", projectBot: true, threadId: "lead-thread", working: true, startedAt }],
    } }));
    await page.goto("http://127.0.0.1:5209/__ui-redesign?activity&active");
    const row = page.locator('[data-slot="composer-activity-row"]');
    const cases = [
      [row.getByRole("button", { name: "View Tot activity" }), "Tot activity"],
      [row.getByRole("button", { name: "View Research threads" }), "Research threads"],
      [row.getByRole("button", { name: "View Fixture lead threads" }), "Fixture lead threads"],
      [row.getByRole("button").filter({ hasText: "Working in Project 0" }), "Project 0 threads"],
    ] as const;
    const timer = /\b(?:\d+h\s+\d+m|\d+m\s+\d+s|\d+s)\b/;
    for (const [trigger, name] of cases) {
      await trigger.waitFor();
      assert.doesNotMatch(await row.innerText(), timer);
      await trigger.click();
      const menu = page.getByRole("dialog", { name });
      await menu.getByText(timer).waitFor();
      assert.doesNotMatch(await row.innerText(), timer);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
    }
    console.log("PASS elapsed time appears only in Tot, persona, project bot and worker popovers");
  }
  if (projectBotOnly) {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000 - 10_000).toISOString();
    await page.route("**/api/act-as", (route) => route.fulfill({ json: {
      personas: [],
      projectBots: [{
        id: "project-bot", name: "Fixture lead", projectBot: true,
        threads: [{ threadId: "lead", title: "Lead conversation", waitingForWorkers: true }],
        workers: [
          { threadId: "build", title: "Build customer view", startedAt: at(2), status: "running", driverKind: "codex" },
          { threadId: "review", title: "Review layout", startedAt: at(4), status: "running" },
        ],
      }],
    } }));
    await page.goto("http://127.0.0.1:5209/__ui-redesign?activity&active");
    const pill = page.getByRole("button", { name: "View Fixture lead threads" });
    await pill.getByText("Fixture lead is waiting for workers", { exact: true }).waitFor();
    assert.doesNotMatch(await pill.innerText(), /\d+m/);
    await pill.click();
    const menu = page.getByRole("dialog", { name: "Fixture lead threads" });
    await menu.getByText("Waiting for worker results", { exact: true }).waitFor();
    await menu.getByText("Project bot", { exact: true }).waitFor();
    const build = menu.getByRole("button", { name: /Build customer view/ });
    assert.match(await build.innerText(), /2m \d+s/);
    await build.getByRole("img", { name: "Codex" }).waitFor();
    const background = await build.evaluate((el) => getComputedStyle(el).backgroundColor);
    await build.hover();
    await page.waitForFunction((background) => {
      const hovered = document.querySelector("[role=dialog] button:hover");
      return hovered && getComputedStyle(hovered).backgroundColor !== background;
    }, background);
    assert.match(await menu.getByRole("button", { name: /Review layout/ }).innerText(), /4m \d+s/);
    assert.deepEqual(errors, []);
    console.log("PASS project bot waits and each worker has its own timer");
  }
  const artifacts = resolve(process.env.TOT_ACTIVITY_FIXTURE_OUTPUT ?? "/tmp/tot-activity-cards");
  await mkdir(artifacts, { recursive: true });
  const layouts = [
    ["desktop", 1440, 920],
    ["phone", 390, 844],
    ["narrow", 320, 568],
  ] as const;
  for (const [name, width, height] of projectBotOnly || timersOnly ? [] : layouts) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("http://127.0.0.1:5209/__ui-redesign?activity&active&cold");
    const editor = page.getByRole("textbox", { name: "Message" });
    await editor.fill("Retained draft");
    await page.evaluate(() => (window as any).connectionFixture.snapshot());
    // Once a snapshot is available, the outbox can accept a message during replay.
    await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
    assert.equal(await editor.inputValue(), "Retained draft");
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
    if (!(await page.getByRole("dialog", { name: "Project 0 threads" }).isVisible()))
      await project.click();
    await page.getByRole("button", { name: "Pause Project task 0", exact: true }).first().click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('button[aria-label="Pause Project task 0"]')
          ?.getAttribute("aria-busy") !== "true",
    );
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
    // Verify the actual virtualized transcript can scroll its last row above the dock.
    await page.evaluate(() => (window as any).connectionFixture.history());
    const lastMessage = page.getByText("Scrolling thread message 29", { exact: true });
    await lastMessage.scrollIntoViewIfNeeded();
    const list = page.locator('[data-timeline-surface="chat"] .overflow-x-hidden').first();
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.waitForFunction(() => {
      const last = [...document.querySelectorAll("p")].find(
        (el) => el.textContent === "Scrolling thread message 29",
      );
      const row = document.querySelector('[data-slot="composer-activity-row"]');
      return last && row && last.getBoundingClientRect().bottom <= row.getBoundingClientRect().top;
    });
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
    assert.equal(
      await page.getByRole("button", { name: "Send message", exact: true }).isEnabled(),
      true,
    );
    assert.equal(await editor.inputValue(), "Retained draft");
    console.log(
      `PASS ${name}: sendable draft during sync, activity cards, scrolling, controls, errors, retained draft and reduced motion`,
    );
  }
  assert.deepEqual(errors, []);
  console.log(`Screenshots ${artifacts}`);
} finally {
  await browser.close();
  await server.close();
}
