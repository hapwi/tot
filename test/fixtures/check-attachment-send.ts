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
  cacheDir: resolve("/tmp/tot-attachment-send-vite"),
  optimizeDeps: { entries: ["test/fixtures/attachment-send-browser.tsx"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "attachment-send-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__attachment-send", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__attachment-send",
              '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/attachment-send-browser.tsx"></script></body></html>',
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
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let finishUpload: (() => Promise<void>) | undefined;
  let uploadCount = 0;
  let legacyCount = 0;
  let uploadStatus = 503;
  let onUpload: (() => void) | undefined;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/photos" || path.startsWith("/api/attachments/upload/")) {
      uploadCount++;
      if (path === "/api/photos") legacyCount++;
      await new Promise<void>((resolve) => {
        finishUpload = async () => {
          await route.fulfill({
            status: uploadStatus,
            json: { error: "fixture upload interrupted" },
          });
          resolve();
        };
        onUpload?.();
        onUpload = undefined;
      });
    } else if (path === "/api/act-as") await route.fulfill({ json: { personas: [] } });
    else if (path === "/api/prompt-stash") await route.fulfill({ json: { prompts: [] } });
    else await route.fulfill({ json: {} });
  });
  await page.route("**/fixture/image.png", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8t8AAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );
  await page.goto("http://127.0.0.1:5198/__attachment-send");
  const editor = page.getByTestId("composer-editor");
  await editor.waitFor();
  // Failed byte storage must also fail verification of the newly minted asset.
  await page.evaluate(() => {
    (window as any).sendFixture.failPreview(true);
  });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8t8AAAAASUVORK5CYII=",
    "base64",
  );
  await editor.fill("Image fixture draft");
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: "fixture.png", mimeType: "image/png", buffer: png });
  await page.waitForFunction(() => document.querySelector('[data-slot="composer-image"]'));
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Uploading attachments" }).waitFor();
  assert.equal(
    await editor.inputValue(),
    "",
    "sending clears the editor before the image upload finishes",
  );
  assert.equal(
    await editor.getAttribute("readonly"),
    null,
    "the next draft can be typed during image upload",
  );
  assert.equal(
    await page.locator('[data-slot="composer-image"]').count(),
    0,
    "sent image belongs to the optimistic message",
  );
  assert.equal(await page.evaluate(() => (window as any).sendFixture.requests.length), 0);
  await editor.fill("Follow-up typed during upload");
  await page.screenshot({ path: "/tmp/tot-attachment-send.png" });
  assert.ok(finishUpload);
  await finishUpload!();
  await page.waitForFunction(() => document.querySelector("[data-error]")?.textContent);
  assert.equal(await editor.inputValue(), "Image fixture draft\n\nFollow-up typed during upload");
  assert.equal(
    await page.locator('[data-slot="composer-image"]').count(),
    1,
    "failed upload retains the original image",
  );
  assert.equal(
    await page.evaluate(() => (window as any).sendFixture.requests.length),
    0,
    "upload failure never dispatches a message",
  );
  assert.equal(uploadCount, 1, "one binary upload, no second private-draft/adoption hop");
  uploadStatus = 200;
  await page.evaluate(() => {
    (window as any).sendFixture.failPreview(false);
  });
  await page.getByRole("button", { name: "Retry fixture.png", exact: true }).click();
  await page.waitForFunction(
    () => !document.querySelector('[data-slot="composer-image"] [role="alert"]'),
  );
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Uploading attachments" }).waitFor();
  await editor.fill("Next draft survives acceptance");
  await page.evaluate(() => {
    (window as any).sendFixture.offline();
    (window as any).sendFixture.reconnect();
  });
  await page.waitForFunction(() => (window as any).sendFixture.state().status === "live");
  await finishUpload!();
  await page.waitForFunction(() => (window as any).sendFixture.requests.length === 1);
  const submitted = await page.evaluate(() => (window as any).sendFixture.requests[0]);
  assert.equal(submitted.attachments.length, 1);
  assert.equal(submitted.attachments[0].type, "image");
  assert.equal(await editor.inputValue(), "Next draft survives acceptance");
  assert.equal(await page.locator('[data-slot="composer-image"]').count(), 0);
  await page.evaluate(() => (window as any).sendFixture.loseAcknowledgement());
  await page.waitForFunction(() => !(window as any).sendFixture.state().pending);
  assert.equal(
    await page.evaluate(() => (window as any).sendFixture.requests.length),
    1,
    "accepted lost-ack image is observed without resending",
  );
  assert.equal(await editor.inputValue(), "Next draft survives acceptance");
  assert.equal(legacyCount, 0, "native attachments bypass the private host draft upload");
  assert.equal(
    uploadCount,
    2,
    "failed upload plus explicit retry, one binary transfer per attempt",
  );
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.waitForFunction(() => (window as any).sendFixture.requests.length === 2);
  assert.equal(await editor.inputValue(), "", "text-only sends remain immediate");
  await page.evaluate(() => (window as any).sendFixture.accept());
  await page.waitForFunction(() => !(window as any).sendFixture.state().pending);
  const commands = await page.evaluate(() => (window as any).sendFixture.requests);
  assert.notEqual(commands[0].commandId, commands[1].commandId);
  assert.equal(commands[1].attachments.length, 0);

  const pastedUpload = new Promise<void>((resolve) => {
    onUpload = resolve;
  });
  await editor.fill("Pasted image survives a preview disconnect");
  await page.evaluate(() => {
    (window as any).sendFixture.failPreview(true);
    const bytes = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8t8AAAAASUVORK5CYII=",
      ),
      (value) => value.charCodeAt(0),
    );
    const file = new File([bytes], "mac-paste.png", { type: "image/png" });
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        files: [],
        items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
        getData: () => "",
      },
    });
    document.querySelector('[data-testid="composer-editor"]')!.dispatchEvent(event);
  });
  await page
    .getByRole("button", { name: "Remove mac-paste.png", exact: true })
    .waitFor({ timeout: 5000 });
  await pastedUpload;
  await finishUpload!();
  await page.waitForFunction(
    () => !document.querySelector('[data-slot="composer-image"] [role="status"]'),
  );
  assert.equal(
    await page.locator('[data-slot="composer-image"] [role="alert"]').count(),
    0,
    "preview failure must not fail a completed binary upload",
  );
  assert.equal(await editor.inputValue(), "Pasted image survives a preview disconnect");
  assert.match(
    (await page.locator('[data-slot="composer-image"] img').getAttribute("src")) ?? "",
    /^blob:/,
    "the pasted preview stays visible after preview RPC failure",
  );
  const pastedUploadCount = uploadCount;
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.waitForFunction(() => (window as any).sendFixture.requests.length === 3);
  assert.equal(
    uploadCount,
    pastedUploadCount,
    "sending a preview-less upload must reuse its binary transfer",
  );
  assert.equal(
    await page.evaluate(() => (window as any).sendFixture.requests[2].attachments.length),
    1,
  );
  await page.evaluate(() => {
    (window as any).sendFixture.accept();
    (window as any).sendFixture.failPreview(false);
  });
  await page.waitForFunction(() => !(window as any).sendFixture.state().pending);

  await editor.fill("Reload recovers unsent image text");
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: "reload.png", mimeType: "image/png", buffer: png });
  await page.locator('[data-slot="composer-image"]').waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Uploading attachments" }).waitFor();
  await editor.fill("New draft after staged image");
  await editor.blur();
  await page.reload();
  await editor.waitFor();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="composer-editor"]')?.getAttribute("readonly") === null,
  );
  assert.equal(
    await editor.inputValue(),
    "Reload recovers unsent image text\n\nNew draft after staged image",
  );
  assert.equal(await page.locator('[data-slot="composer-image"]').count(), 1);
  assert.equal(
    await page.evaluate(() => (window as any).sendFixture.requests.length),
    0,
    "reload cannot dispatch an unfinished upload without its image",
  );
  await page.waitForFunction(
    () =>
      !document.querySelector('[data-slot="composer-image"]')?.textContent?.includes("Reattach"),
  );
  await page.waitForFunction(
    () => !document.querySelector('button[aria-label="Send message"]')?.hasAttribute("disabled"),
    undefined,
    { timeout: 3000 },
  );
  assert.equal(
    await page.getByRole("button", { name: "Send message", exact: true }).isDisabled(),
    false,
    "retained image bytes can upload after reload without reattachment",
  );
  const retained = await page.evaluate(async () => {
    // Served by the fixture's Vite server; the browser resolves this path, not TypeScript.
    const { draftFile } = (await import(
      /* @vite-ignore */ "/web/src/lib/chat/draft-files.ts" as string
    )) as typeof import("../../web/src/lib/chat/draft-files.ts");
    const scope = Object.keys(localStorage).find(
      (key) => key.includes("fixture:thread") && key.endsWith(":photos"),
    )!;
    const [item] = JSON.parse(localStorage.getItem(scope)!);
    const file = await draftFile(scope, item.id, "read");
    return {
      bytes: Array.from(new Uint8Array(await file!.arrayBuffer())),
      otherScope: Boolean(await draftFile("another-conversation", item.id, "read")),
    };
  });
  assert.deepEqual(retained.bytes, Array.from(png), "reload retains the original file bytes");
  assert.equal(
    retained.otherScope,
    false,
    "another conversation cannot recover this draft's bytes",
  );
  await finishUpload!();
  await page.waitForFunction(
    () => !document.querySelector('[data-slot="composer-image"] [role="status"]'),
  );
  assert.equal(
    await editor.inputValue(),
    "Reload recovers unsent image text\n\nNew draft after staged image",
  );
  await page.getByRole("button", { name: "Remove reload.png", exact: true }).click();
  await editor.fill("Two attachment message");
  await page.locator('input[type="file"]').setInputFiles([
    { name: "pair.png", mimeType: "image/png", buffer: png },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("attachment note") },
  ]);
  await page.locator('[data-slot="composer-image"]').waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Uploading attachments" }).waitFor();
  await editor.fill("Next draft after two attachments");
  const secondUpload = new Promise<void>((resolve) => {
    onUpload = resolve;
  });
  await finishUpload!();
  await secondUpload;
  await finishUpload!();
  await page.waitForFunction(() => (window as any).sendFixture.requests.length === 1);
  const pair = await page.evaluate(() => (window as any).sendFixture.requests[0]);
  assert.deepEqual(
    pair.attachments.map((value: { type: string }) => value.type),
    ["image", "file"],
  );
  assert.equal(await editor.inputValue(), "Next draft after two attachments");
  await page.evaluate(() => (window as any).sendFixture.accept());
  await page.waitForFunction(() => !(window as any).sendFixture.state().pending);
  assert.equal(await page.evaluate(() => (window as any).sendFixture.requests.length), 1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS item-only paste, preview disconnect without reupload, local image retention, immediate optimistic images, editable next draft, failure restoration, native upload, reconnect, lost-ack no replay, text send, reload recovery and mixed attachments",
  );
} finally {
  await browser.close();
  await server.close();
}
