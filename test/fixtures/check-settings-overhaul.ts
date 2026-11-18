// Visual and behavior check for the Settings dialog, routines and personas, on mocked APIs only.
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

const PORT = 5211;
const OUT = ".tot/handoffs/settings-overhaul";
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  cacheDir: resolve("/tmp/tot-settings-overhaul-vite"),
  optimizeDeps: { entries: ["test/fixtures/settings-overhaul-browser.tsx"] },
  define: { "import.meta.env.DEV": "false", __TOT_CLIENT_VERSION__: JSON.stringify("0.27.0") },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "settings-overhaul-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__settings", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__settings",
              '<!doctype html><html class="dark"><body><div id="root"></div><script type="module" src="/test/fixtures/settings-overhaul-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: PORT, strictPort: true, watch: null },
});
await server.listen();

const zone = "America/Phoenix";
const hour = 3_600_000;
const longPrompt =
  "Review my Sleeper fantasy football team according to your instructions, consider upcoming games, waivers and playoff outlook, make evidence-supported authorized lineup and waiver moves, then report what changed and why in a short summary with links to sources.";
const routines = [
  {
    id: "r-fantasy",
    title: "Daily fantasy football review",
    prompt: longPrompt,
    timeZone: zone,
    schedule: { type: "fixed_time", timeOfDay: "09:00" },
    enabled: true,
    nextRunAt: new Date(Date.now() + 5 * hour).toISOString(),
    lastRunAt: new Date(Date.now() - 19 * hour).toISOString(),
    lastRunStatus: "succeeded",
    lastError: null,
    actAs: "fantasy-manager",
  },
  {
    id: "r-overview",
    title: "Daily project overview",
    prompt:
      "Give me a daily overview across all my Tot projects. Review the full prior calendar day and current outstanding work.",
    timeZone: "Europe/London",
    schedule: { type: "interval", everyMs: 6 * hour },
    enabled: true,
    nextRunAt: new Date(Date.now() + hour).toISOString(),
    lastRunAt: null,
    lastRunStatus: "never",
    lastError: null,
    projectId: "p-tot",
    projectTarget: { projectId: "p-tot", title: "tot" },
  },
  {
    id: "r-ci",
    title: "Fix failing CI on main",
    prompt: "When CI fails on main, find the cause and open a focused fix.",
    timeZone: zone,
    schedule: { type: "event", event: "ci-failed", maxRunsPerDay: 3, repository: "hapwi/tot" },
    enabled: false,
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastError: null,
  },
  {
    id: "r-once",
    title: "One-time reminder",
    prompt: "Remind me to review my priorities.",
    timeZone: zone,
    schedule: { type: "once", runAt: new Date(Date.now() + 30 * hour).toISOString() },
    enabled: true,
    nextRunAt: new Date(Date.now() + 30 * hour).toISOString(),
    lastRunAt: null,
    lastRunStatus: "never",
    lastError: null,
  },
];
const personas = [
  {
    id: "fantasy-manager",
    name: "Fantasy Manager",
    description:
      "Checks my lineup every morning, watches the waiver wire for breakout players, weighs injury reports and matchup data, proposes trades with clear reasoning, and only makes roster moves I have approved in advance. It keeps a running log of decisions so I can audit why each move was made.",
    instructions: "## Role\nManage my team.\n".repeat(40),
    icon: "hi:football",
    color: "green",
    routineIds: ["r-fantasy"],
    updatedAt: new Date().toISOString(),
  },
  {
    id: "odds",
    name: "NFL Odds Analyst",
    description: "Short description.",
    instructions: "Analyze odds.",
    icon: "hi:acting",
    color: "violet",
    routineIds: [],
    updatedAt: new Date().toISOString(),
  },
];
const posts: Record<string, unknown>[] = [];
let readOnly = false;

const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === "/api/routines" && method === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      posts.push(body);
      if (body.title === "Fail please")
        return route.fulfill({ status: 400, json: { error: "The host refused this edit." } });
      const routine = routines.find((item) => item.id === body.id)!;
      if (body.action === "update") {
        const { id: _id, action: _action, ...fields } = body;
        Object.assign(routine, fields);
      }
      return route.fulfill({ json: routine });
    }
    if (url.pathname === "/api/routines")
      return route.fulfill({
        json: {
          owner: "tot",
          checkedAt: new Date().toISOString(),
          timezone: zone,
          histories: Object.fromEntries(
            routines.map((routine) => [
              routine.id,
              routine.lastRunStatus === "never"
                ? []
                : [
                    {
                      id: `${routine.id}-1`,
                      routineId: routine.id,
                      title: routine.title,
                      prompt: routine.prompt,
                      timeZone: routine.timeZone,
                      scheduledFor: routine.lastRunAt,
                      status: routine.lastRunStatus,
                      error: null,
                    },
                  ],
            ]),
          ),
          routines,
        },
      });
    if (url.pathname === "/api/act-as") return route.fulfill({ json: { personas } });
    if (url.pathname === "/api/machines")
      return route.fulfill({
        json: {
          host: { canManageDevices: !readOnly },
          devices: [],
        },
      });
    if (url.pathname === "/api/instruction-history")
      return route.fulfill({ json: { history: [] } });
    return route.fulfill({ json: {} });
  });
  await mkdir(OUT, { recursive: true });

  const open = async (query: string, width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await page.goto(`http://127.0.0.1:${PORT}/__settings?${query}`);
    await page.locator("[data-settings-dialog]").waitFor({ timeout: 20000 });
    await page.evaluate(() => document.fonts.ready);
  };
  const noHorizontalScroll = async (label: string) =>
    assert.equal(
      await page.evaluate(() => {
        const dialog = document.querySelector("[data-settings-dialog]")!;
        return [...dialog.querySelectorAll<HTMLElement>("*")].some(
          (el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === "auto",
        );
      }),
      false,
      `${label}: no horizontal scroll inside settings`,
    );

  // Routines list and version footer.
  for (const [name, width, height] of [
    ["desktop", 1280, 860],
    ["tablet", 760, 900],
    ["mobile", 390, 844],
  ] as const) {
    await open("tab=routines", width, height);
    await page.getByText("Daily fantasy football review").waitFor();
    await page.screenshot({ path: `${OUT}/routines-${name}.png` });
    await noHorizontalScroll(`routines ${name}`);
  }

  await open("tab=routines", 1280, 860);
  const version = page.locator("[data-slot=settings-version]");
  assert.equal((await version.textContent())?.trim(), "v0.27.0");
  const footer = await version.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const nav = el.closest("nav")!.getBoundingClientRect();
    const wrap = getComputedStyle(el.parentElement!);
    return {
      center: Math.abs(box.left + box.width / 2 - (nav.left + nav.width / 2)),
      border: wrap.borderTopWidth,
      bottom: nav.bottom - box.bottom,
    };
  });
  assert.ok(footer.center < 2, `version centered (${footer.center}px off)`);
  assert.equal(footer.border, "0px", "no divider above the version");
  assert.ok(footer.bottom < 24, "version sits at the footer");
  assert.equal(await page.getByText("Tot v0.27.0").count(), 0);

  // Edit a fixed-time routine: change the time and weekdays; owner stays.
  await page.getByRole("button", { name: "Edit Daily fantasy football review" }).click();
  const form = page.getByRole("form", { name: "Edit Daily fantasy football review" });
  await form.waitFor();
  assert.match((await form.textContent()) ?? "", /Fantasy Manager/);
  assert.equal(await form.getByRole("button", { name: "Save" }).isDisabled(), true);
  await form.locator('input[type="time"]').fill("07:30");
  await form
    .getByRole("radio", { name: "Sat" })
    .click()
    .catch(async () => {
      await form.getByRole("button", { name: "Sat" }).click();
    });
  await page.screenshot({ path: `${OUT}/routine-edit-fixed.png` });
  await form.getByRole("button", { name: "Save" }).click();
  await form.waitFor({ state: "detached" });
  const fixedSave = posts.at(-1)!;
  assert.deepEqual(fixedSave, {
    action: "update",
    id: "r-fantasy",
    schedule: { type: "fixed_time", timeOfDay: "07:30", weekdays: [0, 1, 2, 3, 4, 5] },
  });

  // Interval: whole units and unit changes; save error stays in the editor; cancel discards.
  await page.getByRole("button", { name: "Edit Daily project overview" }).click();
  const interval = page.getByRole("form", { name: "Edit Daily project overview" });
  assert.equal(await interval.getByLabel("Amount").inputValue(), "6");
  await interval.getByLabel("Unit").selectOption("day");
  await interval.getByLabel("Amount").fill("2");
  await interval.getByLabel("Name").fill("Fail please");
  await interval.getByRole("button", { name: "Save" }).click();
  await interval.getByRole("alert").filter({ hasText: "The host refused this edit." }).waitFor();
  assert.deepEqual(posts.at(-1), {
    action: "update",
    id: "r-overview",
    title: "Fail please",
    schedule: { type: "interval", everyMs: 2 * 24 * hour },
  });
  await page.screenshot({ path: `${OUT}/routine-edit-error.png` });
  await interval.getByRole("button", { name: "Cancel" }).click();
  await interval.waitFor({ state: "detached" });
  assert.equal(routines[1].title, "Daily project overview");

  // Event routine: kind, repository and branch; switching type is not offered.
  await page.getByRole("button", { name: "Edit Fix failing CI on main" }).click();
  const event = page.getByRole("form", { name: "Edit Fix failing CI on main" });
  assert.equal(await event.getByRole("group", { name: "Schedule type" }).count(), 0);
  await event.getByLabel("Branch (optional)").fill("main");
  await event.getByRole("button", { name: "Save" }).click();
  await event.waitFor({ state: "detached" });
  assert.deepEqual(posts.at(-1), {
    action: "update",
    id: "r-ci",
    schedule: {
      type: "event",
      event: "ci-failed",
      maxRunsPerDay: 3,
      repository: "hapwi/tot",
      branch: "main",
    },
  });

  // Once: past times are refused locally; invalid zones too.
  await page.getByRole("button", { name: "Edit One-time reminder" }).click();
  const once = page.getByRole("form", { name: "Edit One-time reminder" });
  await once.locator('input[type="datetime-local"]').fill("2020-01-01T09:00");
  const before = posts.length;
  await once.getByRole("button", { name: "Save" }).click();
  await once.getByRole("alert").filter({ hasText: "has passed" }).waitFor();
  assert.equal(posts.length, before);
  await page.screenshot({ path: `${OUT}/routine-edit-once.png` });
  await once.getByRole("button", { name: "Cancel" }).click();

  // Read-only devices see no edit control.
  readOnly = true;
  await open("tab=routines", 1280, 860);
  await page.getByText("Daily fantasy football review").waitFor();
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole("button", { name: /^Edit / }).count(), 0);
  readOnly = false;

  // Version mismatch: one line, both versions in the tooltip and label.
  await open("tab=routines&host=0.26.1", 1280, 860);
  const mismatch = page.locator("[data-slot=settings-version]");
  assert.equal((await mismatch.textContent())?.trim(), "v0.27.0");
  assert.match((await mismatch.getAttribute("aria-label")) ?? "", /v0\.27\.0.*Host v0\.26\.1/);
  await mismatch.hover();
  await page.getByRole("tooltip").waitFor();
  await page.screenshot({ path: `${OUT}/version-mismatch.png` });

  // Personas list and editor.
  for (const [name, width, height] of [
    ["desktop", 1280, 860],
    ["mobile", 390, 844],
  ] as const) {
    await open("tab=actas", width, height);
    await page.getByText("Fantasy Manager", { exact: true }).waitFor();
    await page.screenshot({ path: `${OUT}/personas-${name}.png` });
    await noHorizontalScroll(`personas ${name}`);
    await page.getByRole("button", { name: "Edit Fantasy Manager" }).click();
    const description = page.getByLabel("Persona description");
    await description.waitFor();
    const lines = await description.evaluate(
      (el) => el.scrollHeight / parseFloat(getComputedStyle(el).lineHeight),
    );
    assert.ok(lines >= 2, "long descriptions wrap");
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/persona-editor-${name}.png` });
    await page.getByRole("tab", { name: "Instructions" }).click();
    const save = page.getByRole("button", { name: "Save changes" });
    assert.ok(await save.isVisible(), "Save stays visible with long instructions");
    const box = await save.boundingBox();
    assert.ok(box && box.y + box.height <= height, "Save inside the viewport");
    const textarea = await page.getByLabel("Persona instructions").boundingBox();
    assert.ok(textarea && textarea.height >= 150, `instructions usable (${textarea?.height}px)`);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}/persona-instructions-${name}.png` });
    await page.getByRole("button", { name: "Cancel" }).click();
  }

  // Remaining pages at desktop and mobile for shared layout.
  for (const tab of ["instructions", "tot", "updates"]) {
    await open(`tab=${tab}`, 1280, 860);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}/page-${tab}.png` });
  }
  await open("tab=instructions", 390, 844);
  await page.screenshot({ path: `${OUT}/page-instructions-mobile.png` });
  await open("tab=instructions&light", 1280, 860);
  await page.screenshot({ path: `${OUT}/page-instructions-light.png` });

  assert.deepEqual(errors, []);
  console.log(`settings overhaul ok · screenshots in ${OUT}`);
} finally {
  await browser.close();
  await server.close();
}
