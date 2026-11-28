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
  assert.notEqual(
    await keyHint.evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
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

  // The hint follows the last word, including when the suggestion wraps.
  const wrapped = "so does it use the favicon or the project icon ?";
  const long =
    "Thanks, now go ahead and implement the remaining composer changes, update the changelog and run only the focused browser check before reporting back with the exact files you edited";
  const narrow = await browser.newPage({ viewport: { width: 320, height: 600 } });
  narrow.on("pageerror", (error) => errors.push(error.message));
  for (const suggestion of [wrapped, long]) {
    await narrow.goto(
      `http://127.0.0.1:5199/__prompt-suggestion?text=${encodeURIComponent(suggestion)}`,
    );
    const hint = narrow.locator('[data-slot="composer-suggestion"]');
    await hint.waitFor();
    const layout = await hint.evaluate((overlay) => {
      const editor = document.querySelector<HTMLTextAreaElement>("#composer")!;
      const text = overlay.querySelector("span")!.firstChild as Text;
      const first = document.createRange();
      first.setStart(text, 0);
      first.setEnd(text, 1);
      const last = document.createRange();
      last.setStart(text, text.length - 1);
      last.setEnd(text, text.length);
      const key = overlay.querySelector("kbd")!.getBoundingClientRect();
      const box = editor.getBoundingClientRect();
      const style = getComputedStyle(editor);
      const middle = (rect: DOMRect) => (rect.top + rect.bottom) / 2;
      return {
        first: first.getBoundingClientRect().left,
        lastRight: last.getBoundingClientRect().right,
        wrapped: last.getBoundingClientRect().top > first.getBoundingClientRect().top,
        keyCenterDelta: Math.abs(middle(key) - middle(last.getBoundingClientRect())),
        key: { left: key.left, right: key.right, bottom: key.bottom, width: key.width },
        box: { right: box.right, bottom: box.bottom },
        caret: box.left + parseFloat(style.paddingLeft),
        fonts: [
          style.fontSize,
          getComputedStyle(overlay).fontSize,
          style.lineHeight,
          getComputedStyle(overlay).lineHeight,
        ],
      };
    });
    assert.ok(layout.wrapped, "the suggestion uses more than one line");
    assert.ok(Math.abs(layout.first - layout.caret) < 1, "suggestion starts at the caret");
    assert.ok(layout.keyCenterDelta < 5, "key hint sits on the last line");
    assert.ok(layout.key.left > layout.lastRight, "key hint follows the final character");
    assert.ok(
      layout.key.right <= layout.box.right && layout.key.bottom <= layout.box.bottom,
      "key hint stays inside the editor",
    );
    assert.equal(layout.fonts[0], layout.fonts[1], "suggestion uses the editor's text size");
    assert.equal(layout.fonts[2], layout.fonts[3], "suggestion uses the editor's line height");
    assert.ok(layout.key.width > 20, "key hint is not squeezed");
  }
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
