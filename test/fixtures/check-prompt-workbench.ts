import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { signInExpression } from "../../src/chat/browser-sign-in.ts";
import { REPLY_EVENT, replyRecord } from "../../web/src/lib/chat/reply-context.ts";
const workspaceActivity = process.argv.includes("--workspace-activity");
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  cacheDir: resolve("/tmp/tot-prompt-workbench-vite"),
  optimizeDeps: { entries: ["test/fixtures/prompt-workbench-browser.tsx"] },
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
              '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/test/fixtures/prompt-workbench-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: {
    host: "127.0.0.1",
    port: 5199,
    strictPort: true,
    watch: null,
    fs: { allow: [process.cwd(), realpathSync(resolve("node_modules")), dirname(dirname(createRequire(import.meta.url).resolve("vite/package.json")))] },
  },
});
await server.listen();
if (workspaceActivity) {
  try {
    await checkWorkspaceViewports();
  } finally {
    await server.close();
  }
} else await checkPromptWorkbench();

// The isolated preview includes ChromeDriver and Chromium alongside the project's Vite dependencies.
async function checkWorkspaceViewports() {
  const driver = spawn("/usr/bin/chromedriver", ["--port=0"], { stdio: ["ignore", "pipe", "inherit"] });
  const stopped = new Promise<never>((_, reject) => {
    driver.once("error", reject);
    driver.once("exit", (code) => reject(new Error(`ChromeDriver exited (${code})`)));
  });
  const ready = async () => {
    for await (const line of createInterface({ input: driver.stdout })) {
      const port = /started successfully on port (\d+)/.exec(line)?.[1];
      if (port) return `http://127.0.0.1:${port}`;
    }
    throw new Error("ChromeDriver did not report its port");
  };
  try {
    const origin = await Promise.race([ready(), stopped]);
    async function command(path: string, body?: unknown, method = "POST") {
      const response = await fetch(origin + path, {
        method, headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(45_000),
      });
      const { value } = await response.json();
      assert.ok(response.ok, value?.message ?? `ChromeDriver HTTP ${response.status}`);
      return value;
    }
    const { sessionId } = await command("/session", { capabilities: { alwaysMatch: {
      browserName: "chrome",
      "goog:chromeOptions": { binary: "/usr/bin/chromium", args: ["--headless", "--no-sandbox", "--disable-dev-shm-usage"] },
    } } });
    const session = `/session/${sessionId}`;
    try {
      await command(session + "/timeouts", { script: 30_000 });
      for (const [width, height] of [[390, 844], [1280, 800]]) {
        await command(session + "/goog/cdp/execute", { cmd: "Emulation.setDeviceMetricsOverride",
          params: { width, height, deviceScaleFactor: 1, mobile: false },
        });
        await command(session + "/url", { url: "http://127.0.0.1:5199/__ui-redesign?workspace-activity" });
        const report = await command(session + "/execute/async", {
          script: `const done = arguments[0]; const timer = setInterval(() => {
            if (window.__workspaceActivity) { clearInterval(timer); done(window.__workspaceActivity); }
          }, 50);`, args: [],
        });
        if (process.env.TOT_SCREENSHOT_DIR) {
          await mkdir(process.env.TOT_SCREENSHOT_DIR, { recursive: true });
          const png = await command(session + "/screenshot", undefined, "GET");
          await writeFile(resolve(process.env.TOT_SCREENSHOT_DIR, `workspace-activity-${width}.png`), Buffer.from(png, "base64"));
        }
        assert.equal(report.width, width);
        assert.deepEqual(report.failures, [], JSON.stringify(report));
        assert.ok(
          report.passed.includes("preview picker keeps stable labels and selection"),
          `The Foundry preview picker regression did not run at ${width}×${height}.`,
        );
        console.log(`PASS workspace activity ${width}×${height}: ${report.passed.join(", ")}`);
      }
    } finally {
      await command(session, undefined, "DELETE");
    }
  } finally {
    driver.kill();
  }
}

async function checkPromptWorkbench() {
const { chromium } = createRequire(
  process.env.TOT_PLAYWRIGHT_PACKAGE ??
    new URL("../../backend/apps/server/package.json", import.meta.url),
)("playwright-core") as typeof import("../../backend/apps/server/node_modules/playwright-core");
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  const context = await browser.newContext();
  let page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  const entries: any[] = [];
  const recipientsOnly = process.argv.includes("--recipients");
  const projectRoomOnly = process.argv.includes("--project-room");
  const recipientFixtures = recipientsOnly || projectRoomOnly;
  const signInOnly = process.argv.includes("--sign-in");
  if (signInOnly) {
    const site = await context.newPage();
    const loginUrl = "https://sign-in.example/login";
    const target = { url: loginUrl, kind: "password", secretSelector: "#pass", usernameSelector: "#email" } as const;
    await site.route(loginUrl, async (route) => {
      if (route.request().method() === "POST")
        await route.fulfill({ body: "Signed in" });
      else
        await route.fulfill({ contentType: "text/html", body:
          '<form method="post"><input type="email" id="email" name="email" required><input type="password" id="pass" name="pass" required></form>',
        });
    });
    await site.goto(loginUrl);
    const documentStart = await site.evaluate<number>(signInExpression(target));
    assert.equal(typeof documentStart, "number");
    const fakeValues = { username: "test@example.test", secret: "synthetic-private-password" };
    assert.equal(await site.evaluate(signInExpression({ ...target, url: loginUrl + "?different=1" }, fakeValues)), false);
    assert.equal(await site.evaluate(signInExpression({ ...target, documentStart: documentStart + 10 }, fakeValues)), false);
    await site.locator("form").evaluate((form) => form.setAttribute("action", "https://other.example/login"));
    assert.equal(await site.evaluate(signInExpression(target, fakeValues)), false);
    await site.locator("form").evaluate((form) => form.removeAttribute("action"));
    const sitePost = site.waitForRequest((request) => request.method() === "POST" && request.url() === loginUrl);
    void sitePost.catch(() => {});
    await page.route("**/api/browser-sign-in/answer", async (route) => {
      const input = route.request().postDataJSON();
      assert.deepEqual(input, { id: "fixture-login", action: "submit", ...fakeValues });
      const didSubmit = await site.evaluate(signInExpression({ ...target, documentStart }, fakeValues));
      assert.equal(didSubmit, true);
      await route.fulfill({ json: { status: "submitted" } });
    });
    await page.goto("http://127.0.0.1:5199/__ui-redesign?sign-in");
    const card = page.getByRole("form", { name: "Private browser sign-in" });
    const editor = page.getByTestId("composer-editor");
    await editor.fill("Keep this draft");
    await card.getByLabel("Username or email").fill(fakeValues.username);
    await card.getByLabel("Password").fill(fakeValues.secret);
    await card.getByRole("button", { name: "Sign in privately" }).click();
    assert.deepEqual(Object.fromEntries(new URLSearchParams((await sitePost).postData() ?? "")), {
      email: fakeValues.username, pass: fakeValues.secret,
    });
    await card.waitFor({ state: "hidden" });
    assert.equal(await editor.inputValue(), "Keep this draft");
    assert.equal((await page.locator("body").innerText()).includes(fakeValues.secret), false);
    assert.deepEqual(errors, []);
    console.log("PASS private sign-in sends only to the confirmed form and leaves the chat draft intact");
  }
  await context.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/prompt-stash") {
      if (route.request().method() === "POST")
        entries.push(...(route.request().postDataJSON().put ?? []));
      await route.fulfill({ json: { revision: entries.length, entries } });
    } else if (recipientFixtures && new URL(route.request().url()).pathname === "/api/act-as") {
      await route.fulfill({
        json: {
          personas: [
            { id: "reviewer", name: "Code Reviewer", description: "Review code" },
            { id: "designer", name: "Designer", description: "Review layouts" },
            ...Array.from({ length: 12 }, (_, index) => ({
              id: `specialist-${index + 1}`, name: `Specialist ${index + 1}`,
            })),
          ],
          projectBots: [
            {
              id: "project-bot-calendar",
              name: "Calendar Studio",
              icon: null,
              projectBot: true,
              projectId: "calendar",
              threadId: "project-bot-thread",
              threads: [{ threadId: "project-bot-thread", waitingForWorkers: true }],
            },
          ],
        },
      });
    } else if (
      recipientFixtures &&
      new URL(route.request().url()).pathname === "/api/workbench/client"
    ) {
      await route.fulfill({ json: { clientToken: "fixture-client" } });
    } else if (
      recipientFixtures &&
      new URL(route.request().url()).pathname === "/api/act-as/message"
    ) {
      await route.fulfill({ json: { ok: true } });
    } else if (
      recipientFixtures &&
      new URL(route.request().url()).pathname === "/api/provider-plugins"
    ) {
      await route.fulfill({
        json: {
          instanceId: "fixture-provider",
          profileKey: "fixture-profile",
          entries: [
            { kind: "app", id: "google-drive", name: "Google Drive", state: "configured" },
            { kind: "plugin", id: "review-notes", name: "Review Notes", state: "installed" },
          ],
        },
      });
    } else if (
      new URL(route.request().url()).pathname === "/api/fixture-image.png" ||
      (recipientFixtures && new URL(route.request().url()).pathname === "/api/project-icon")
    )
      await route.fulfill({
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8t8AAAAASUVORK5CYII=",
          "base64",
        ),
      });
    else await route.fulfill({ json: { personas: [], entries: [] } });
  });
  if (recipientsOnly) {
    await page.goto("http://127.0.0.1:5199/__ui-redesign?recipients");
    await page.locator('[data-tot-turn="head"] img').waitFor({ state: "visible" });
    const editor = page.getByTestId("composer-editor");
    await editor.fill("@cal");
    await page.getByText("No matching installed apps or plugins.").waitFor();
    assert.equal(await page.getByRole("option", { name: /Calendar Studio/ }).count(), 0);
    await editor.fill("@drive");
    await page.getByRole("option", { name: /Google Drive/ }).click();
    await editor.fill("@review");
    await page.getByRole("option", { name: /Review Notes/ }).click();
    await editor.fill("/");
    const commands = page.getByRole("listbox", { name: "Commands" });
    await commands.getByRole("option", { name: /Code Reviewer/ }).waitFor();
    const options = commands.getByRole("option");
    assert.match(await options.nth(0).innerText(), /Calendar Studio/);
    assert.match(await options.nth(1).innerText(), /Notes Studio/);
    assert.equal(await options.nth(0).getAttribute("aria-selected"), "true");
    const scroll = () => commands.evaluate((node) => node.parentElement!.scrollTop);
    assert.equal(await scroll(), 0);
    await editor.press("ArrowUp");
    assert.equal(await options.last().getAttribute("aria-selected"), "true");
    assert.equal(await editor.evaluate((node: HTMLTextAreaElement) => node.selectionStart), 1);
    const end = await scroll();
    assert.ok(end > 0, "the menu scrolls to the highlighted last option");
    await editor.press("ArrowDown");
    assert.equal(await options.first().getAttribute("aria-selected"), "true");
    assert.ok(await scroll() < end, "the menu scrolls back to the highlighted first option");
    assert.ok(await options.first().evaluate((row) =>
      row.getBoundingClientRect().top >= row.closest('[data-slot="popover-content"]')!.getBoundingClientRect().top,
    ));
    await editor.press("ArrowDown");
    assert.equal(await options.nth(1).getAttribute("aria-selected"), "true");
    await editor.fill("/studio");
    const project = page.getByRole("option", { name: /Calendar Studio/ });
    await project.locator("img").waitFor({ state: "visible" });
    await page.getByRole("option", { name: /Notes Studio/ }).locator("svg").waitFor({ state: "visible" });
    await project.click();
    const projectChip = page.getByRole("button", { name: "Remove Calendar Studio" });
    await projectChip.waitFor();
    await editor.fill("a");
    await editor.press("End");
    await editor.press("Backspace");
    assert.equal(await editor.inputValue(), "");
    await projectChip.waitFor();
    await editor.press("Backspace");
    await projectChip.waitFor({ state: "hidden" });
    assert.ok(await editor.evaluate((node) => document.activeElement === node));
    await editor.fill("/studio");
    await project.click();
    await editor.fill("/reviewer");
    await page.getByRole("option", { name: /Code Reviewer/ }).click();
    await page.getByRole("button", { name: "Remove Code Reviewer" }).waitFor();
    await editor.fill("/designer");
    await page.getByRole("option", { name: /Designer/ }).click();
    const designerChip = page.getByRole("button", { name: "Remove Designer" });
    await designerChip.waitFor();
    await editor.press("Backspace");
    await designerChip.waitFor({ state: "hidden" });
    await projectChip.waitFor();
    await page.getByRole("button", { name: "Remove Code Reviewer" }).waitFor();
    await editor.fill("/designer");
    await page.getByRole("option", { name: /Designer/ }).click();
    await designerChip.waitFor();
    assert.equal(await page.locator('[data-slot="composer-act-as"]').count(), 2);
    assert.equal(await page.locator('[data-slot="composer-project"]').count(), 1);
    await page.locator('[data-slot="composer-project"] img').waitFor({ state: "visible" });
    await editor.fill("Review the calendar from both perspectives.");
    const send = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/act-as/message",
    );
    await editor.press("Enter");
    const wire = (await send).postDataJSON();
    assert.match(wire.text, /Google Drive/);
    assert.match(wire.text, /Review Notes/);
    assert.equal(wire.id, "project:calendar");
    assert.deepEqual(wire.participants, ["reviewer", "designer"]);
    await page.reload();
    await editor.fill("/notes");
    await page.getByRole("option", { name: /Notes Studio/ }).click();
    await editor.fill("/designer");
    await page.getByRole("option", { name: /Designer/ }).click();
    await editor.fill("Could you check the notification layout?");
    await page.evaluate(({ event, record }) => window.dispatchEvent(
      new CustomEvent(event, { detail: record }),
    ), {
      event: REPLY_EVENT,
      record: replyRecord({
        environmentId: "fixture", threadId: "thread", messageId: "old-reply", runId: null,
        personaId: "designer", text: "A quote from the previous recipient.",
      }),
    });
    await page.getByText("A quote from the previous recipient.").waitFor();
    await page.getByRole("button", { name: "Message Calendar Studio" }).click();
    const recipients = page.getByLabel("Chat recipients");
    await recipients.getByRole("button", { name: "Remove Calendar Studio" }).waitFor();
    assert.equal(await recipients.getByRole("button").count(), 1);
    assert.equal(await page.getByText("A quote from the previous recipient.").count(), 0);
    assert.equal(await editor.inputValue(), "Could you check the notification layout?");
    assert.ok(await editor.evaluate((node) => document.activeElement === node));
    const switchedSend = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/act-as/message",
    );
    await editor.press("Enter");
    const switchedWire = (await switchedSend).postDataJSON();
    assert.equal(switchedWire.id, "project-bot-calendar");
    assert.equal(switchedWire.participants, undefined);
    assert.deepEqual(errors, []);
    console.log("PASS slash menu navigation, Backspace removal, and switching the recipient from chat");
  }
  if (projectRoomOnly) {
    if (recipientsOnly) await page.evaluate(() => localStorage.clear());
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await page.goto("http://127.0.0.1:5199/__ui-redesign?recipients&project-room");
      await page.locator('[data-tot-turn="head"] img').waitFor({ state: "visible" });
      const editor = page.getByTestId("composer-editor");
      assert.equal(await editor.getAttribute("placeholder"), "A suggestion for Tot");
      await editor.fill("/studio");
      await page.getByRole("option", { name: /Calendar Studio/ }).waitFor();
      await editor.press("ArrowUp");
      await editor.press("ArrowDown");
      await editor.press("Enter");
      await page.getByRole("textbox", { name: "Message Calendar Studio", exact: true }).waitFor();
      assert.equal(await editor.getAttribute("placeholder"), "Message Calendar Studio");
      await editor.fill("Tot, give me the overview.");
      await page.getByRole("textbox", { name: "Message Tot", exact: true }).waitFor();
      await editor.fill("");
      await page.getByRole("button", { name: "Remove Calendar Studio" }).click();
      assert.equal(await editor.getAttribute("placeholder"), "A suggestion for Tot");

      const activity = page.getByRole("button", {
        name: "View Calendar Studio activity",
      });
      await activity.waitFor();
      assert.equal(await activity.count(), 1);
      assert.equal(await page.locator(".tot-activity-card").count(), 0, "no duplicate worker pill");
      await activity.click();
      const projectActivity = page.getByRole("dialog", { name: "Calendar Studio activity" });
      await projectActivity.getByRole("button", { name: /Calendar Studio Project bot/ }).waitFor();
      await projectActivity.getByText("2 workers", { exact: true }).waitFor();
      await projectActivity.getByRole("button", { name: /Test reminders Working · claude-opus-5-5 · medium/ }).waitFor();
      assert.ok(
        await projectActivity.getByRole("button", { name: "Pause Test reminders" }).isEnabled(),
      );
      const shot = process.env.TOT_PROJECT_ROOM_SCREENSHOTS;
      if (shot) {
        await mkdir(shot, { recursive: true });
        await page.screenshot({
          path: resolve(shot, `project-room-${width}.png`),
          animations: "disabled",
        });
      }
      await projectActivity
        .getByRole("button", { name: /Review notification copy Needs your approval/ })
        .click();
      assert.equal(
        await page.locator("[data-opened-thread]").getAttribute("data-opened-thread"),
        "fixture:review-worker",
      );
      await page.getByRole("button", { name: "Message Calendar Studio" }).click();
      await editor.fill("Check the last reminder.");
      const send = page.waitForRequest(
        (request) => new URL(request.url()).pathname === "/api/act-as/message",
      );
      await editor.press("Enter");
      assert.equal((await send).postDataJSON().id, "project-bot-calendar");
      await page.evaluate(() => localStorage.clear());
    }
    assert.deepEqual(errors, []);
    console.log("PASS project recipients and grouped worker activity in the same conversation");
  }
  for (const [platform, shortcut] of recipientFixtures || signInOnly
    ? []
    : [
        ["MacIntel", "Meta+s"],
        ["Linux x86_64", "Control+s"],
      ]) {
    if (platform.startsWith("Linux")) {
      await page.close();
      page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on("pageerror", (error) => errors.push(error.message));
    }
    await page.addInitScript(
      (platform) => Object.defineProperty(navigator, "platform", { value: platform }),
      platform,
    );
    await page.goto("http://127.0.0.1:5199/__ui-redesign");
    const editor = page.getByTestId("composer-editor");
    await editor.fill(`Isolated ${platform} draft`);
    await editor.press(shortcut);
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="composer-editor"]') as HTMLTextAreaElement)
          ?.value === "",
    );
    await editor.fill(`Image ${platform} draft`);
    await page.locator('input[type="file"]').setInputFiles({
      name: "fixture.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8t8AAAAASUVORK5CYII=",
        "base64",
      ),
    });
    await page.getByRole("button", { name: /^Saved prompts/ }).click();
    await page.getByRole("button", { name: /Save draft/ }).click();
    await page.waitForTimeout(300);
    console.log(platform, "save error:", await page.locator("[data-error]").textContent());
    assert.equal(await editor.inputValue(), "", "image prompt saves and clears draft");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^Saved prompts/ }).click();
    await page
      .getByRole("button", { name: `Restore saved prompt: Image ${platform} draft` })
      .click();
    assert.equal(await editor.inputValue(), `Image ${platform} draft`);
    assert.equal(await page.locator('[data-slot="composer-image"]').count(), 1);
    await editor.press(shortcut);
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="composer-editor"]') as HTMLTextAreaElement)
          ?.value === "",
    );
    const chat = await page.locator("[data-chat-header-control]").boundingBox();
    const close = await page
      .getByRole("button", { name: "Hide work area", exact: true })
      .boundingBox();
    console.log("Header y", chat?.y, close?.y);
    assert.equal(chat?.y, close?.y, "chat and workbench buttons share top line");
    const imageEntry = entries.find((entry) => entry.prompt === `Image ${platform} draft`);
    assert.ok(
      imageEntry?.attachments[0]?.dataUrl.startsWith("data:image/png;base64,"),
      "saved image reaches fixture host",
    );
    await page.evaluate(() => document.documentElement.style.setProperty("--tot-safe-top", "24px"));
    const safeChat = await page.locator("[data-chat-header-control]").boundingBox();
    const safeClose = await page
      .getByRole("button", { name: "Hide work area", exact: true })
      .boundingBox();
    assert.equal(safeChat?.y, safeClose?.y, "safe-area alignment");
    await page.screenshot({ path: `/tmp/tot-prompt-workbench-${platform}.png` });
  }
  assert.deepEqual(errors, []);
  if (!recipientFixtures && !signInOnly)
    console.log(
      "PASS: Mac/Linux shortcuts, image save button and header alignment in isolated browser fixture",
    );
} finally {
  await browser.close();
  await server.close();
}
}
