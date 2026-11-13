import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
declare global {
  interface Window {
    fixture: {
      commands: unknown[];
      accept(): void;
      reject(unknown: boolean): void;
      offline(): void;
    };
  }
}
const { chromium } = createRequire(
  process.env.TOT_PLAYWRIGHT_PACKAGE ??
    new URL("../../backend/apps/server/package.json", import.meta.url),
)("playwright-core") as typeof import("../../backend/apps/server/node_modules/playwright-core");
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  cacheDir: resolve(".tot/follow-up-vite"),
  optimizeDeps: { entries: ["test/fixtures/follow-up-browser.tsx"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "follow-up-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__follow-up", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__follow-up",
              '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/follow-up-browser.tsx"></script></body></html>',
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
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.goto("http://127.0.0.1:5198/__follow-up");
  const editor = page.getByRole("textbox");
  await editor.waitFor();
  await editor.fill("First message");
  await page.evaluate(() => {
    const form = document.querySelector("form")!;
    form.requestSubmit();
    form.requestSubmit();
  });
  await editor.fill("Immediate follow-up");
  if (process.env.TOT_REPRO_BASELINE === "1") {
    assert.equal(await page.locator('[data-action="send"]').isDisabled(), true);
    console.log("REPRODUCED baseline composer disables the immediate follow-up before acceptance");
  } else {
    assert.equal(
      await page.getByRole("button", { name: "Queue follow-up", exact: true }).isEnabled(),
      true,
    );
    await editor.press("Enter");
    await editor.press("Enter");
    assert.equal(
      await page
        .getByRole("button", { name: "Waiting for message acceptance", exact: true })
        .getAttribute("aria-busy"),
      "true",
    );
    assert.equal(await editor.inputValue(), "Immediate follow-up");
    assert.equal(await editor.getAttribute("readonly"), "");
    assert.equal(await page.evaluate(() => window.fixture.commands.length), 1);
    await page.evaluate(() => window.fixture.accept());
    await page.waitForFunction(() => window.fixture.commands.length === 2);
    assert.equal(await editor.inputValue(), "");
    await page.evaluate(() => window.fixture.accept());
    await page.getByRole("button", { name: "Stop response", exact: true }).waitFor();
    await editor.fill("Next draft");
    assert.equal(
      await page.getByRole("button", { name: "Send message", exact: true }).isEnabled(),
      true,
    );
    assert.equal(await page.getByRole("textbox").count(), 1, "worker view has no composer");
    assert.ok(await page.getByText("Read-only worker thread.", { exact: false }).isVisible());
    assert.ok(await page.getByRole("status").filter({ hasText: "Working" }).count());
    await mkdir(".tot/handoffs/follow-up", { recursive: true });
    for (const width of [1100, 375]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(200);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await page.screenshot({ path: `.tot/handoffs/follow-up/${width}.png` });
    }
    await page.evaluate(() => window.fixture.offline());
    assert.equal(await editor.inputValue(), "Next draft");
    await page.waitForFunction(
      () => document.querySelector<HTMLButtonElement>('[data-action="send"]')?.disabled,
    );
    for (const unknown of [false, true]) {
      await page.goto("http://127.0.0.1:5198/__follow-up");
      await editor.fill("Original request");
      await page.getByRole("button", { name: "Send message", exact: true }).click();
      await editor.fill("Keep follow-up");
      await editor.press("Enter");
      await page.evaluate((value) => window.fixture.reject(value), unknown);
      await page.waitForFunction(
        () => !document.querySelector<HTMLTextAreaElement>("textarea")?.readOnly,
      );
      const retained = await editor.inputValue();
      assert.ok(retained.includes("Keep follow-up"));
      assert.equal(retained.includes("Original request"), !unknown);
      assert.equal(await page.evaluate(() => window.fixture.commands.length), 1);
    }
    assert.deepEqual(errors, []);
    console.log(
      "PASS rapid click/Enter follow-up, acceptance ordering, stop/send, preserved draft on reconnect, read-only worker status, responsive 1100/375 rendering",
    );
  }
} finally {
  await browser.close();
  await server.close();
}
