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
  cacheDir: resolve(".tot/prompt-suggestion-vite"),
  optimizeDeps: { entries: ["test/fixtures/prompt-suggestion-browser.tsx"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "prompt-suggestion-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__prompt-suggestion", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__prompt-suggestion",
              '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/prompt-suggestion-browser.tsx"></script></body></html>',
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
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const editor = page.locator("#composer");

  // Shown as the empty composer's placeholder after the latest completed run.
  await page.goto("http://127.0.0.1:5199/__prompt-suggestion");
  await editor.waitFor();
  await page.waitForFunction(
    () =>
      document.querySelector("#composer")?.getAttribute("placeholder") ===
      "Go ahead and implement it.",
  );
  assert.equal(await editor.inputValue(), "");
  const keyHint = page.locator('kbd[data-slot="kbd"]').filter({ hasText: /^Tab$/ });
  await keyHint.waitFor();
  assert.notEqual(await keyHint.evaluate((el) => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
  // Tab fills it in for editing; it is not sent.
  await editor.focus();
  await page.keyboard.press("Tab");
  assert.equal(await editor.inputValue(), "Go ahead and implement it.");
  // Typed text hides it; clearing brings it back, and Escape dismisses it for this run.
  await editor.fill("");
  await page.waitForFunction(
    () =>
      document.querySelector("#composer")?.getAttribute("placeholder") ===
      "Go ahead and implement it.",
  );
  await page.keyboard.press("Escape");
  await page.waitForFunction(() =>
    /^Ask .+ anything$/.test(
      document.querySelector("#composer")?.getAttribute("placeholder") ?? "",
    ),
  );
  await page.keyboard.press("Tab");
  assert.equal(await editor.inputValue(), "");

  // Off in Settings, or about an older run: never shown.
  for (const query of ["?enabled=0", "?run=run-0"]) {
    await page.goto(`http://127.0.0.1:5199/__prompt-suggestion${query}`);
    await editor.waitFor();
    await page.waitForTimeout(300);
    assert.match((await editor.getAttribute("placeholder")) ?? "", /^Ask .+ anything$/, query);
  }
  // A desktop pointer uses Tab, so there is no extra button.
  await page.goto("http://127.0.0.1:5199/__prompt-suggestion");
  await editor.waitFor();
  assert.equal(await page.getByRole("button", { name: "Use suggestion" }).count(), 0);

  // Shift+Tab moves focus on without taking the suggestion.
  await editor.focus();
  await page.keyboard.press("Shift+Tab");
  assert.equal(await editor.inputValue(), "");
  assert.notEqual(await page.evaluate(() => document.activeElement?.id), "composer");

  // A long suggestion in a narrow desktop composer clamps its text and keeps
  // the key hint whole, on the first line and inside the editor.
  const long = "Thanks, now go ahead and implement the remaining composer changes, update the changelog and run only the focused browser check before reporting back with the exact files you edited";
  const narrow = await browser.newPage({ viewport: { width: 320, height: 600 } });
  narrow.on("pageerror", (error) => errors.push(error.message));
  await narrow.goto(`http://127.0.0.1:5199/__prompt-suggestion?text=${encodeURIComponent(long)}`);
  const hint = narrow.locator('[data-slot="composer-suggestion"]');
  await hint.waitFor();
  const layout = await hint.evaluate((overlay) => {
    const editor = document.querySelector<HTMLTextAreaElement>("#composer")!;
    const text = overlay.querySelector("span")!.getBoundingClientRect();
    const key = overlay.querySelector("kbd")!.getBoundingClientRect();
    const box = editor.getBoundingClientRect();
    const style = getComputedStyle(editor);
    const line = parseFloat(getComputedStyle(overlay).lineHeight);
    return {
      key: { left: key.left, right: key.right, top: key.top, bottom: key.bottom, width: key.width },
      text: { left: text.left, right: text.right, top: text.top, height: text.height },
      box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
      caret: { left: box.left + parseFloat(style.paddingLeft), top: box.top + parseFloat(style.paddingTop) },
      line,
      keyText: overlay.querySelector("kbd")!.textContent,
      fonts: [style.fontSize, getComputedStyle(overlay).fontSize, style.lineHeight, getComputedStyle(overlay).lineHeight],
    };
  });
  assert.equal(layout.keyText, "Tab");
  assert.ok(Math.abs(layout.text.left - layout.caret.left) < 1, "suggestion starts at the caret");
  assert.ok(Math.abs(layout.text.top - layout.caret.top) < 1, "suggestion shares the caret's first line");
  assert.ok(layout.text.height <= layout.line * 3 + 1, `clamped to three lines: ${layout.text.height}`);
  assert.ok(layout.key.left >= layout.text.right, "key hint never overlaps the text");
  assert.ok(layout.key.right <= layout.box.right && layout.key.bottom <= layout.box.bottom, "key hint stays inside the editor");
  assert.equal(layout.fonts[0], layout.fonts[1], "suggestion uses the editor's text size");
  assert.equal(layout.fonts[2], layout.fonts[3], "suggestion uses the editor's line height");
  const keyMiddle = (layout.key.top + layout.key.bottom) / 2;
  assert.ok(Math.abs(keyMiddle - (layout.caret.top + layout.line / 2)) < 1.5, "key hint is centered on the first line");
  assert.ok(layout.key.width > 20, "key hint is not squeezed");
  await narrow.locator("#composer").focus();
  await narrow.keyboard.press("Tab");
  assert.equal(await narrow.locator("#composer").inputValue(), long);
  await narrow.close();

  // Phones have no Tab key: a tap target fills the suggestion in.
  const phone = await browser.newPage({
    viewport: { width: 390, height: 700 },
    isMobile: true,
    hasTouch: true,
  });
  phone.on("pageerror", (error) => errors.push(error.message));
  await phone.goto("http://127.0.0.1:5199/__prompt-suggestion");
  const use = phone.getByRole("button", { name: "Use suggestion" });
  await use.waitFor();
  await use.tap();
  assert.equal(await phone.locator("#composer").inputValue(), "Go ahead and implement it.");
  assert.equal(await use.count(), 0);
  assert.deepEqual(errors, []);
  console.log("prompt suggestion composer check passed");
} finally {
  await browser.close();
  await server.close();
}
