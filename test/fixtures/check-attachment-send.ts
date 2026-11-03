import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
const { chromium } = createRequire(process.env.TOT_PLAYWRIGHT_PACKAGE ?? new URL("../../backend/apps/server/package.json", import.meta.url))("playwright-core");
const server = await createServer({
  configFile: false, root: process.cwd(), cacheDir: resolve("/tmp/tot-attachment-send-vite"),
  optimizeDeps: { entries: ["test/fixtures/attachment-send-browser.tsx"] },
  plugins: [react(), tailwindcss(), { name: "attachment-send-fixture", configureServer(vite) {
    vite.middlewares.use("/__attachment-send", (_req, res, next) => {
      res.setHeader("content-type", "text/html");
      void vite.transformIndexHtml("/__attachment-send", '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/attachment-send-browser.tsx"></script></body></html>').then(html => res.end(html), next);
    });
  } }], resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 5198, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  let finishUpload: (() => Promise<void>) | undefined;
  let uploadCount = 0;
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/photos" || path.startsWith("/api/attachments/upload/")) {
      uploadCount++;
      await new Promise<void>(resolve => { finishUpload = async () => { await route.fulfill({ status: 503, json: { error: "fixture upload interrupted" } }); resolve(); }; });
    } else if (path === "/api/act-as") await route.fulfill({ json: { personas: [] } });
    else if (path === "/api/prompt-stash") await route.fulfill({ json: { prompts: [] } });
    else await route.fulfill({ json: {} });
  });
  await page.goto("http://127.0.0.1:5198/__attachment-send");
  const editor = page.getByTestId("composer-editor");
  await editor.waitFor();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8t8AAAAASUVORK5CYII=", "base64");
  await editor.fill("Image fixture draft");
  await page.locator('input[type="file"]').setInputFiles({ name: "fixture.png", mimeType: "image/png", buffer: png });
  await page.waitForFunction(() => document.querySelector('[data-slot="composer-image"]'));
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Uploading attachments" }).waitFor();
  assert.equal(await editor.inputValue(), "", "sending clears the editor before the image upload finishes");
  assert.equal(await editor.getAttribute("readonly"), null, "the next draft can be typed during image upload");
  assert.equal(await page.locator('[data-slot="composer-image"]').count(), 0, "sent image belongs to the optimistic message");
  assert.equal(await page.evaluate(() => (window as any).sendFixture.requests.length), 0);
  await editor.fill("Follow-up typed during upload");
  assert.ok(finishUpload);
  await finishUpload!();
  await page.waitForFunction(() => document.querySelector('[data-error]')?.textContent);
  assert.equal(await editor.inputValue(), "Image fixture draft\n\nFollow-up typed during upload");
  assert.equal(await page.locator('[data-slot="composer-image"]').count(), 1, "failed upload retains the original image");
  assert.equal(await page.evaluate(() => (window as any).sendFixture.requests.length), 0, "upload failure never dispatches a message");
  assert.equal(uploadCount, 1, "one binary upload, no second private-draft/adoption hop");
  assert.deepEqual(errors, []);
  console.log("PASS immediate optimistic image, editable next draft, failure restoration and no dispatch");
} finally { await browser.close(); await server.close(); }
