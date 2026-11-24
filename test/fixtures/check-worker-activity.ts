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
  cacheDir: resolve(process.env.TOT_WORKER_VITE_CACHE ?? ".tot/worker-activity-vite"),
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
              '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/test/fixtures/worker-activity-browser.tsx"></script></body></html>',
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
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const output = resolve(process.env.TOT_WORKER_FIXTURE_OUTPUT ?? ".tot/handoffs/worker-activity");
try {
  for (const width of [1100, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      reducedMotion: "reduce",
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      errors.push(error.message);
      console.error(error.message);
    });
    page.setDefaultTimeout(8000);
    await page.goto("http://127.0.0.1:5198/__worker-activity?workbench");
    const header = page.locator('[data-slot="agent-thread-header"]');
    const activity = header.locator("[data-worker-activity]");
    await header
      .getByText("Working", { exact: true })
      .waitFor()
      .catch(async (error) => {
        console.error(await page.locator("body").innerText());
        throw error;
      });
    assert.equal(await page.getByText("Working…", { exact: true }).count(), 0);
    const edges = await header.evaluate((element) => {
      const pane = element.closest(".tot-workbench")!;
      const frame = pane.getBoundingClientRect();
      const header = element.getBoundingClientRect();
      return {
        left: header.left - frame.left - pane.clientLeft,
        right: frame.right - pane.clientLeft - header.right,
        height: header.height,
      };
    });
    assert.equal(edges.left, 0);
    assert.equal(edges.right, 0);
    assert.ok(edges.height <= 52, "the heading and status fit in a compact header");
    assert.doesNotMatch(await header.innerText(), /·/);
    assert.equal(await header.getByText("GPT-6.1 Terra", { exact: true }).count(), 1);
    for (const [status, type, label, connected] of [
      ["running", "reasoning", "Thinking…", true],
      ["running", "", "Syncing activity…", false],
      ["running", "file_search", "Searching files…", true],
    ] as const) {
      await page.evaluate(
        ([status, type, connected]) => (window as any).fixture.update(status, type, connected),
        [status, type, connected],
      );
      await activity.getByText(label, { exact: true }).waitFor();
    }
    const current = page.getByRole("button", { name: "Current activity", exact: true });
    await current.waitFor();
    assert.equal(await current.getAttribute("aria-expanded"), "true");
    await page.getByText("Searching files", { exact: true }).waitFor();
    assert.equal(await page.getByText("PRIVATE REASONING", { exact: true }).count(), 0);
    await current.click();
    assert.equal(await current.getAttribute("aria-expanded"), "false");
    await current.click();
    await page.evaluate(() => (window as any).fixture.update("running", "command_execution"));
    const commandLabel = page.getByText("Running command", { exact: true });
    await commandLabel.waitFor();
    const sizes = await commandLabel.evaluate((label) => {
      const command = label.nextElementSibling!;
      return {
        labelHeight: label.clientHeight,
        lineHeight: Number.parseFloat(getComputedStyle(label).lineHeight),
        commandWidth: command.clientWidth,
        commandTextWidth: command.scrollWidth,
      };
    });
    assert.ok(sizes.labelHeight <= sizes.lineHeight + 1, "command label stays on one line");
    assert.ok(
      sizes.commandWidth > 0 && sizes.commandTextWidth > sizes.commandWidth,
      "command truncates in its own space",
    );
    const labelBox = await activity.boundingBox();
    assert.ok(
      labelBox && labelBox.width > 40 && labelBox.y < 100,
      "live activity is readable near the title",
    );
    await mkdir(output, { recursive: true });
    await header.screenshot({ path: `${output}/working-${width}.png` });
    await page.evaluate(() => (window as any).fixture.update("waiting"));
    await header.getByText("Waiting for input", { exact: true }).waitFor();
    for (const status of ["completed", "failed", "interrupted", "cancelled"]) {
      await page.evaluate((status) => (window as any).fixture.update(status), status);
      await activity.waitFor({ state: "detached" });
    }
    const actions: string[] = [];
    await page.route("**/api/agent/native-control", async (route) => {
      const input = route.request().postDataJSON();
      assert.equal(input.threadId, "thread");
      if (input.action !== "read") actions.push(input.action);
      if (input.action === "pause") {
        assert.equal(input.runId, "run");
        await page.evaluate(() => (window as any).fixture.update("interrupted"));
      }
      if (input.action === "set-model") {
        assert.deepEqual(input.modelSelection, {
          instanceId: "fixture-provider",
          model: "gpt-6.2-sol",
        });
        await page.evaluate(() => (window as any).fixture.setWorkerModel("gpt-6.2-sol"));
      }
      if (input.action === "resume") {
        assert.equal(input.runId, "run");
        await page.evaluate(() => (window as any).fixture.update("running"));
      }
      await route.fulfill({
        json: {
          status: input.action === "resume" ? "running" : "paused",
          runId: "run",
        },
      });
    });
    await page.evaluate(() => (window as any).fixture.update("running"));
    await page.getByRole("button", { name: "Pause worker", exact: true }).click();
    await header.getByRole("status").getByText("Paused", { exact: true }).waitFor();
    await page.getByRole("combobox", { name: "Worker model for the next turn" }).click();
    await page.getByRole("option", { name: "GPT-6.2 Sol" }).click();
    await page
      .getByRole("combobox", { name: "Worker model for the next turn" })
      .getByText("GPT-6.2 Sol", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: "Resume worker", exact: true }).click();
    await header.getByText("Working", { exact: true }).waitFor();
    await header.getByText("GPT-6.1 Terra", { exact: true }).waitFor();
    assert.deepEqual(actions, ["pause", "set-model", "resume"]);
    if (width === 1100) {
      await page.route("**/api/project-icon?*", (route) =>
        route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><circle cx="4" cy="4" r="4"/></svg>',
        }),
      );
      const icons = await page.evaluate(async () => {
        const path = "/web/src/lib/project-icons.ts";
        const { peekProjectIcon, requestProjectIcon } = await import(path);
        const project = { id: "known-icon", faviconPath: "/icons/logo.svg", faviconVersion: "old" };
        requestProjectIcon(project);
        const deadline = Date.now() + 3000;
        while (peekProjectIcon(project).status !== "ready" && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 25));
        return [
          peekProjectIcon(project).status,
          peekProjectIcon({ ...project, faviconPath: null, faviconVersion: null }).status,
          peekProjectIcon({ ...project, faviconVersion: "new" }).status,
          peekProjectIcon({ ...project, environmentId: "another-host" }).status,
        ];
      });
      assert.deepEqual(icons, ["ready", "ready", "ready", "loading"]);
    }
    assert.deepEqual(errors, []);
    console.log(
      `PASS worker viewer ${width}px: header status, expanded live work and settled runs`,
    );
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
