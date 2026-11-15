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
  cacheDir: resolve("/tmp/tot-prompt-suggestion-vite"),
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
  assert.deepEqual(errors, []);
  console.log("prompt suggestion composer check passed");
} finally {
  await browser.close();
  await server.close();
}
