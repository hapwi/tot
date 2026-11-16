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

/**
 * Isolated thread UX fixture: requests waiting on the user, persona setup and worker results.
 * `--serve` keeps the page up at http://127.0.0.1:5197/__thread-ux for manual inspection
 * (query: ?theme=light, ?setup=review, ?fail, ?no-worker, ?results). Without it, checks the behaviour
 * and writes desktop and mobile screenshots to .tot/handoffs/thread-ux.
 */
const serve = process.argv.includes("--serve");
const port = 5197;
const directory = resolve(".tot/handoffs/thread-ux");
await mkdir(directory, { recursive: true });
const persona = {
  id: "calendar-keeper",
  name: "Calendar Keeper",
  instructions: "Keep the calendar tidy.",
  threads: [{ threadId: "persona-thread", attention: "approval" }],
};
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  cacheDir: resolve(".tot/thread-ux-vite"),
  optimizeDeps: { entries: ["test/fixtures/thread-ux-browser.tsx"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "isolated-thread-ux-fixture",
      configureServer(vite) {
        vite.middlewares.use("/api/act-as", (_req, res) => {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ personas: [persona] }));
        });
        vite.middlewares.use("/api/pending-input", (_req, res) => {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ status: "answered" }));
        });
        vite.middlewares.use("/__thread-ux", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__thread-ux",
              '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/test/fixtures/thread-ux-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port, strictPort: true, watch: null },
});
await server.listen();
const url = `http://127.0.0.1:${port}/__thread-ux`;
if (serve) {
  console.log(`Thread UX fixture: ${url}`);
  await new Promise(() => {});
}

const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  for (const [name, viewport] of [
    ["desktop", { width: 1280, height: 1100 }],
    ["mobile", { width: 390, height: 844 }],
  ] as const) {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(30000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);

    // Every waiting request is visible at once, each naming who asks.
    await page.getByText("How should Code Reviewer sound when it flags a problem?").waitFor();
    await page.getByText("Which plan should the pricing page highlight?").waitFor();
    await page.getByText("Should the weekly review include tomorrow’s meetings?").waitFor();
    await page.getByRole("button", { name: "Allow once" }).waitFor();
    assert.equal(await page.locator(".tot-request").count(), 4);
    await page.locator(".tot-requests").getByText("4 requests waiting", { exact: true }).waitFor();
    assert.equal(
      await page.locator(".tot-request").first().getAttribute("data-question-thread"),
      "main-thread",
    );
    if (name === "mobile") {
      const next = page.getByRole("button", { name: "Next request", exact: true });
      assert.ok(await next.isVisible());
      // Cycle every request, including the last whose scroll position clamps, then wrap.
      const visited: string[] = [];
      for (let index = 0; index < 5; index++) {
        await next.click();
        visited.push(
          await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""),
        );
      }
      assert.equal(new Set(visited.slice(0, 4)).size, 4);
      assert.equal(visited[4], visited[0]);
      await page
        .locator(".tot-requests > div")
        .last()
        .evaluate((element) => element.scrollTo(0, 0));
    }
    assert.equal(await page.getByText("Calendar Keeper", { exact: true }).count(), 2);

    // Results read in place: the deployment card and report are visible with no disclosure.
    const shipped = page.locator('[data-slot="worker-update"]').first();
    await shipped.getByText("pricing-page preview").waitFor();
    assert.ok(await shipped.getByText("Vercel").isVisible());
    assert.equal(await shipped.getByRole("button", { name: /details/i }).count(), 0);
    assert.ok(await page.getByText("Signups rose 12% week over week").isVisible());
    assert.equal(
      await page
        .getByRole("button", { name: "Result details for Weekly analytics digest" })
        .count(),
      0,
    );
    await page.waitForTimeout(600);
    await page.screenshot({ path: resolve(directory, `${name}-thread.png`), fullPage: false });
    await page
      .locator(".tot-requests")
      .screenshot({ path: resolve(directory, `${name}-requests.png`) });

    // The persona card targets its own request and reopens it without losing attribution.
    const setupQuestion = page.locator('[data-question-request="setup-question"]');
    await setupQuestion.getByRole("button", { name: "Minimize question" }).click();
    assert.ok((await setupQuestion.textContent())?.includes("Tot: How should Code Reviewer"));
    await page.getByRole("button", { name: "Answer", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.activeElement?.closest<HTMLElement>("[data-question-card]")?.dataset
          .questionRequest === "setup-question",
    );
    assert.equal(await setupQuestion.getByRole("button", { name: "Minimize question" }).count(), 1);

    // A native answer reaches its own thread and the request leaves; the main draft is untouched.
    await page.getByText("Teaching", { exact: true }).click();
    await page.getByText("How should Code Reviewer sound").waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Allow once" }).click();
    await page.getByRole("button", { name: "Allow once" }).waitFor({ state: "detached" });
    const commands = await page.evaluate(
      () =>
        (window as unknown as { nativeRequestCommands: { threadId: string }[] })
          .nativeRequestCommands,
    );
    assert.deepEqual(
      commands.map((command) => command.threadId),
      ["main-thread", "persona-thread"],
    );
    assert.equal(
      await page.getByLabel("Main conversation draft").inputValue(),
      "Keep this unsent draft",
    );
    assert.deepEqual(errors, []);
    await page.close();
  }

  // The timeline alone, in both themes, for the result and persona presentation.
  for (const [name, viewport] of [
    ["desktop", { width: 1280, height: 1100 }],
    ["mobile", { width: 390, height: 1400 }],
  ] as const)
    for (const theme of ["dark", "light"]) {
      const page = await browser.newPage({ viewport });
      await page.goto(`${url}?results&theme=${theme}`);
      await page.getByText("pricing-page preview").waitFor();
      await page.waitForTimeout(600);
      await page.screenshot({ path: resolve(directory, `${name}-results-${theme}.png`) });
      await page.close();
    }

  // A native review question takes precedence over an older pending question on the same thread.
  const review = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await review.goto(`${url}?setup=review&older-question`);
  await review.getByRole("button", { name: "Reply", exact: true }).first().click();
  await review.waitForFunction(
    () =>
      document.activeElement?.closest<HTMLElement>("[data-question-card]")?.dataset
        .questionRequest === "setup-question",
  );
  // Without that native request, a review reply uses the main draft, not another question's field.
  await review.goto(`${url}?setup=review&no-main-question`);
  await review.getByRole("button", { name: "Reply", exact: true }).first().click();
  await review.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Main conversation draft",
  );
  await review.close();

  // A minimized text-only setup question puts the caret in its answer, ready to type.
  const textOnly = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await textOnly.goto(`${url}?free-text`);
  const textQuestion = textOnly.locator('[data-question-request="setup-question"]');
  await textQuestion.getByRole("button", { name: "Minimize question" }).click();
  await textOnly.getByRole("button", { name: "Answer", exact: true }).click();
  await textOnly.waitForFunction(
    () =>
      document.activeElement?.tagName === "TEXTAREA" &&
      document.activeElement?.closest<HTMLElement>("[data-question-card]")?.dataset
        .questionRequest === "setup-question",
  );
  await textOnly.keyboard.type("Be direct and explain the reason.");
  assert.equal(
    await textQuestion.getByRole("textbox").inputValue(),
    "Be direct and explain the reason.",
  );
  assert.equal(
    await textOnly.getByLabel("Main conversation draft").inputValue(),
    "Keep this unsent draft",
  );
  await textOnly.close();

  // An idle composer has neither an accessible empty request region nor a visible border band.
  const idle = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await idle.goto(`${url}?idle`);
  await idle.getByLabel("Main conversation draft").waitFor();
  assert.equal(await idle.getByRole("region", { name: "Requests waiting on you" }).count(), 0);
  assert.equal(await idle.locator(".tot-requests").isVisible(), false);
  assert.equal(await idle.locator('[role="status"][aria-live="polite"]').count(), 1);
  await idle.screenshot({ path: resolve(directory, "mobile-idle.png") });
  await idle.close();

  // A failed answer stays on its card with the choice retained.
  const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
  await page.goto(`${url}?fail`);
  await page.getByRole("button", { name: "Allow once" }).click();
  await page.getByRole("alert").filter({ hasText: "did not confirm" }).first().waitFor();
  assert.ok(await page.getByRole("button", { name: "Allow once" }).isEnabled());
  await page.locator(".tot-requests").screenshot({ path: resolve(directory, "desktop-error.png") });
  await page.close();
  console.log(`Thread UX checks passed. Screenshots: ${directory}`);
} finally {
  await browser.close();
  await server.close();
}
