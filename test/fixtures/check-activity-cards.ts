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
async function checkConnectionNotice(page: import("../../backend/apps/server/node_modules/playwright-core").Page, errors: string[]) {
  const workerNotice = "Could not refresh project activity. Showing the last reported activity.";
  const chatNotice = "Reconnecting to Tot. Showing the last reported conversation activity.";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://127.0.0.1:5209/__ui-redesign?activity&active");
  const assistant = page.getByRole("button", { name: "View Tot activity", exact: true });
  const project = page.getByRole("button", { name: "View Project 0 activity" });
  await page.route("**/api/agents", (route) => route.fulfill({ status: 503 }));
  await page.evaluate(() => (window as any).refreshFixtureAgents());
  await assistant.click();
  assert.equal(await page.getByRole("dialog").getByRole("status").count(), 0);
  await page.keyboard.press("Escape");
  await project.click();
  await page.getByText(workerNotice, { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.route("**/api/agents", (route) => route.fulfill({ json: {
    agents: [{
      ownedByTot: true, environmentId: "worker-env", projectId: "project-0",
      projectTitle: "Project 0", threadId: "worker-0", runId: "run-0",
      title: "Project task 0", status: "running",
    }],
    paused: [], errors: [], projectActivity: [],
  } }));
  await page.evaluate(() => (window as any).refreshFixtureAgents());
  await page.evaluate(() => (window as any).connectionFixture.offline());
  await project.click();
  await page.getByRole("dialog").getByRole("button", { name: "Project task 0", exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog").getByRole("status").count(), 0);
  await page.keyboard.press("Escape");
  await assistant.click();
  await page.getByText(chatNotice, { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS project activity errors and Tot conversation reconnect appear on their own cards");
}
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
  if (process.argv.includes("--connection-notice")) {
    await checkConnectionNotice(page, errors);
  } else await checkActivity(page, errors, pauses, projectBotOnly, timersOnly);
} finally {
  await browser.close();
  await server.close();
}

async function checkActivity(
  page: import("../../backend/apps/server/node_modules/playwright-core").Page,
  errors: string[],
  pauses: unknown[],
  projectBotOnly: boolean,
  timersOnly: boolean,
) {
  if (timersOnly) {
    const startedAt = new Date(Date.now() - 70_000).toISOString();
    await page.route("**/api/act-as", (route) => route.fulfill({ json: {
      personas: [{ id: "research", name: "Research", threadId: "research-thread", working: true, startedAt }],
      projectBots: [{ id: "lead", name: "Fixture lead", projectBot: true, threadId: "lead-thread", working: true, startedAt }],
    } }));
    await page.goto("http://127.0.0.1:5209/__ui-redesign?activity&active");
    const row = page.locator('[data-slot="composer-activity-row"]');
    const timer = /\b(?:\d+h\s+\d+m|\d+m\s+\d+s|\d+s)\b/;
    const trigger = row.getByRole("button", { name: "View Tot activity" });
    await trigger.waitFor();
    assert.doesNotMatch(await row.innerText(), timer);
    for (const name of ["Research", "Fixture lead"]) {
      await row.getByRole("button", { name: `View ${name} activity` }).click();
      const menu = page.getByRole("dialog", { name: `${name} activity` });
      await menu.getByRole("region", { name, exact: true }).getByText(timer).first().waitFor();
      await page.keyboard.press("Escape");
    }
    console.log("PASS each owner's card opens its own elapsed times");
  }
  if (projectBotOnly) {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000 - 10_000).toISOString();
    await page.route("**/api/act-as", (route) => route.fulfill({ json: {
      personas: [],
      projectBots: [{
        id: "project-bot", name: "Tot", projectId: "tot-project", projectBot: true,
        threads: [{ threadId: "lead", title: "Lead conversation", waitingForWorkers: true }],
        workers: [
          { threadId: "build", title: "Build customer view", startedAt: at(2), status: "running", driverKind: "codex" },
          { threadId: "review", title: "Review layout", startedAt: at(4), status: "running" },
        ],
      }, {
        id: "football-bot", name: "nfl-pickem", projectId: "football", projectBot: true,
        threads: [{ threadId: "football-lead", waitingForWorkers: true }],
        workers: [{ threadId: "poll", title: "Build mandatory admin poll", status: "running" }],
      }],
    } }));
    await page.route("**/api/project-icon?projectId=tot-project*", (route) => route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="8" fill="purple"/></svg>',
    }));
    await page.goto("http://127.0.0.1:5209/__ui-redesign?activity&project-only");
    const pill = page.getByRole("button", { name: "View Tot project activity" });
    await pill.getByText("Tot is working", { exact: true }).waitFor();
    assert.equal(await pill.locator("canvas").count(), 0, "the coordinator orb is absent");
    await pill.locator("img").waitFor({ state: "visible" });
    assert.doesNotMatch(await pill.innerText(), /\d+m/);
    await pill.click();
    const menu = page.getByRole("dialog", { name: "Tot project activity" });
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
    assert.equal(await pill.locator("img").getAttribute("src"), await menu.getByRole("button", { name: /Project bot/ }).locator("img").getAttribute("src"));
    assert.equal(await menu.getByText("Build mandatory admin poll").count(), 0);
    await page.keyboard.press("Escape");
    const football = page.getByRole("button", { name: "View nfl-pickem activity" });
    await football.getByText("nfl-pickem is working").waitFor();
    await football.click();
    const footballDetails = page.getByRole("dialog", { name: "nfl-pickem activity" });
    await footballDetails.getByText("Build mandatory admin poll").waitFor();
    assert.equal(await footballDetails.getByText("Build customer view").count(), 0);
    const assistant = page.getByRole("button", { name: "View Tot activity", exact: true });
    assert.equal(await assistant.count(), 0, "idle assistant has no card");
    await page.goto("http://127.0.0.1:5209/__ui-redesign?activity&project-only&active");
    await assistant.locator("canvas").waitFor();
    await pill.locator("img").waitFor();
    await football.waitFor();
    assert.equal(await page.getByText("Tot is working", { exact: true }).count(), 2);
    assert.deepEqual(errors, []);
    console.log("PASS project-owned activity uses its own name and icon, separates simultaneous projects and retains worker details");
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
        .locator('[data-slot="tot-working-card"]').first()
        .evaluate((el) => getComputedStyle(el).transitionDuration),
      "0s",
      "motion-enabled cards retain their entrance/exit transition",
    );
    const project = page.getByRole("button", { name: "View Project 0 activity" });
    await project.click();
    await page.getByRole("dialog", { name: "Project 0 activity" }).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Project task 0", exact: true }).count(),
      1,
    );
    await page.getByRole("button", { name: "Project task 0", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => (window as any).openedThread), {
      id: "worker-0",
      environmentId: "worker-env",
    });
    await page.getByRole("dialog", { name: "Project 0 activity" }).waitFor({ state: "hidden" });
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
    assert.equal(await row.getByRole("button").count(), 5, "the assistant and four project cards sit above the composer");
    if (width <= 390) assert.ok(await row.evaluate((el) => el.scrollWidth > el.clientWidth));
    await page.keyboard.press("Escape");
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
        .locator('[data-slot="tot-working-card"]').first()
        .evaluate((el) => getComputedStyle(el).transitionDuration),
      "0s",
    );
    assert.equal(await project.evaluate((el) => getComputedStyle(el).animationName), "none");
    await page.evaluate(() => (window as any).connectionFixture.offline());
    await own.click();
    await page.getByText("Reconnecting to Tot. Showing the last reported conversation activity.", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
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
}
