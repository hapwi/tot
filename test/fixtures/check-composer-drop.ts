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
  cacheDir: resolve(".tot/composer-drop-vite"),
  optimizeDeps: { entries: ["test/fixtures/composer-drop-browser.tsx"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "composer-drop-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__composer-drop", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__composer-drop",
              '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/composer-drop-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 5197, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 480 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/photo*", (route) =>
    route.fulfill({
      json: { id: "uploaded", name: "notes.txt", type: "file", url: "/fixture/notes.txt" },
    }),
  );
  await page.goto("http://127.0.0.1:5197/__composer-drop");
  await page.getByRole("textbox").waitFor();
  const form = page.locator("form"),
    editor = page.getByRole("textbox"),
    toolbar = page.locator("[data-toolbar]");
  const files = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["notes"], "notes.txt", { type: "text/plain" }));
    return transfer;
  });
  const text = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", "dragged text");
    return transfer;
  });
  const visible = () => page.locator(".tot-composer-drop-target").count();
  const drag = async (target: typeof form, type: string, dataTransfer = files) =>
    target.dispatchEvent(type, { dataTransfer });
  await drag(form, "dragenter", text);
  assert.equal(await visible(), 0, "text drags do not advertise attachments");
  assert.equal(
    await form.evaluate((element) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData("text/plain", "text");
      return element.dispatchEvent(
        new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }),
      );
    }),
    true,
    "text dragover keeps native behavior",
  );
  assert.equal(
    await form.evaluate((element) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(["file"], "file.txt"));
      return element.dispatchEvent(
        new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }),
      );
    }),
    false,
    "file dragover accepts the drop",
  );
  await editor.fill("Preserved draft");
  const before = await form.boundingBox();
  await drag(form, "dragenter");
  assert.equal(await visible(), 1);
  assert.equal(
    await page.locator(".tot-composer-drop-status").innerText(),
    "Drop file or image here",
  );
  await drag(editor, "dragenter");
  await drag(form, "dragleave");
  assert.equal(await visible(), 1, "nested transitions with null relatedTarget keep feedback");
  await drag(toolbar, "dragenter");
  await drag(editor, "dragleave");
  assert.equal(await visible(), 1);
  const styles = await page.locator(".tot-composer-drop-target").evaluate((element) => {
    const style = getComputedStyle(element);
    return { border: style.borderStyle, radius: style.borderRadius, pointer: style.pointerEvents };
  });
  assert.equal(styles.border, "dotted");
  assert.notEqual(styles.radius, "0px");
  assert.equal(styles.pointer, "none");
  assert.ok(before && before.y >= 0 && before.y + before.height < 480);
  assert.deepEqual(await form.boundingBox(), before, "feedback does not move composer");
  await mkdir(".tot/handoffs/composer-drop", { recursive: true });
  await page.screenshot({ path: ".tot/handoffs/composer-drop/light.png" });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({ path: ".tot/handoffs/composer-drop/dark.png" });
  await drag(toolbar, "dragleave");
  assert.equal(await visible(), 0);
  await drag(form, "dragenter");
  await drag(form, "drop");
  assert.equal(await visible(), 0);
  await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "1");
  assert.equal(await editor.inputValue(), "Preserved draft");
  const image = await page.evaluateHandle(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 2;
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], "image.png", { type: "image/png" }));
    return transfer;
  });
  await drag(form, "dragenter", image);
  assert.equal(await visible(), 1);
  await drag(form, "drop", image);
  assert.equal(await visible(), 0);
  await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "2");
  const empty = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([], "empty.txt"));
    return transfer;
  });
  await drag(form, "dragenter", empty);
  await drag(form, "drop", empty);
  assert.equal(await visible(), 0);
  await page.waitForFunction(() =>
    document.querySelector("[data-error]")?.textContent?.includes("nonempty"),
  );
  assert.equal(
    await page.locator("[data-count]").innerText(),
    "2",
    "invalid attachment stays rejected",
  );
  await drag(form, "dragenter");
  await drag(form, "dragend");
  assert.equal(await visible(), 0);
  await editor.fill("Normal typing still works");
  assert.equal(await editor.inputValue(), "Normal typing still works");
  assert.deepEqual(errors, []);
  console.log(
    "PASS file feedback, nested transitions, leave/cancel/drop reset, dotted light/dark UI, draft preservation, attachment handoff and invalid-file validation",
  );
} finally {
  await browser.close();
  await server.close();
}
