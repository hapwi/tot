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
              '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/prompt-workbench-browser.tsx"></script></body></html>',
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
  await context.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/prompt-stash") {
      if (route.request().method() === "POST")
        entries.push(...(route.request().postDataJSON().put ?? []));
      await route.fulfill({ json: { revision: entries.length, entries } });
    } else if (recipientsOnly && new URL(route.request().url()).pathname === "/api/act-as") {
      await route.fulfill({
        json: {
          personas: [
            { id: "reviewer", name: "Code Reviewer", description: "Review code" },
            { id: "designer", name: "Designer", description: "Review layouts" },
          ],
        },
      });
    } else if (recipientsOnly && new URL(route.request().url()).pathname === "/api/provider-plugins") {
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
      (recipientsOnly && new URL(route.request().url()).pathname === "/api/project-icon")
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
    const editor = page.getByTestId("composer-editor");
    await editor.fill("@cal");
    await page.getByText("No matching installed apps or plugins.").waitFor();
    assert.equal(await page.getByRole("option", { name: /Calendar Studio/ }).count(), 0);
    await editor.fill("@drive");
    await page.getByRole("option", { name: /Google Drive/ }).click();
    await editor.fill("@review");
    await page.getByRole("option", { name: /Review Notes/ }).click();
    await editor.fill("/studio");
    const project = page.getByRole("option", { name: /Calendar Studio/ });
    await project.locator("img").waitFor({ state: "visible" });
    await page.getByRole("option", { name: /Notes Studio/ }).locator("svg").waitFor({ state: "visible" });
    await project.click();
    await editor.fill("/reviewer");
    await page.getByRole("option", { name: /Code Reviewer/ }).click();
    await editor.fill("/designer");
    await page.getByRole("option", { name: /Designer/ }).click();
    assert.equal(await page.locator('[data-slot="composer-act-as"]').count(), 2);
    assert.equal(await page.locator('[data-slot="composer-project"]').count(), 1);
    await page.locator('[data-slot="composer-project"] img').waitFor({ state: "visible" });
    await editor.fill("Review the calendar from both perspectives.");
    await editor.press("Enter");
    const message = await page.waitForFunction(() => (window as any).sent?.text);
    const wire = (await message.jsonValue()) as string;
    assert.match(wire, /Google Drive/);
    assert.match(wire, /Review Notes/);
    assert.deepEqual(JSON.parse(/<tot-act-as>(.+)<\/tot-act-as>$/.exec(wire)?.[1] ?? ""), {
      project: { id: "calendar", title: "Calendar Studio" },
      participants: [
        { id: "reviewer", name: "Code Reviewer" },
        { id: "designer", name: "Designer" },
      ],
    });
    assert.deepEqual(errors, []);
    console.log("PASS slash recipients and app mentions send in one message");
  }
  for (const [platform, shortcut] of (recipientsOnly ? [] : [
    ["MacIntel", "Meta+s"],
    ["Linux x86_64", "Control+s"],
  ])) {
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
  if (!recipientsOnly) console.log(
    "PASS: Mac/Linux shortcuts, image save button and header alignment in isolated browser fixture",
  );
} finally {
  await browser.close();
  await server.close();
}
