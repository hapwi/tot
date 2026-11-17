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
  cacheDir: resolve(".tot/mobile-dialogs-vite"),
  optimizeDeps: { entries: ["test/fixtures/mobile-dialogs-browser.tsx"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "mobile-dialogs-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__mobile-dialogs", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__mobile-dialogs",
              '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body><div id="root"></div><script type="module" src="/test/fixtures/mobile-dialogs-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 5188, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  for (const [width, height, touch] of [
    [390, 844, true],
    [320, 568, true],
    [844, 390, true],
    [1280, 800, false],
  ] as const) {
    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: touch,
      isMobile: touch,
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/projects/browse")
        return route.fulfill({
          json: {
            path: "/work/demo",
            home: "/work",
            parent: "/work",
            repository: true,
            machine: "Fixture host",
            folders: Array.from({ length: 30 }, (_, i) => ({
              name: `Project ${i}`,
              path: `/work/${i}`,
              repository: true,
            })),
          },
        });
      if (url.pathname === "/api/provider-plugins/detail")
        return route.fulfill({
          json: {
            id: "fixture",
            name: "Fixture plugin",
            installed: false,
            capabilities: [],
            apps: [],
            skills: [],
            prompts: [],
            setup: {
              state: "required",
              detail: "Fixture setup",
              instructions: Array.from({ length: 20 }, (_, i) => `Setup step ${i}`),
              links: [],
            },
            longDescription: "End of plugin details",
            warning: null,
          },
        });
      throw Error(`Unexpected API request: ${url.pathname}`);
    });
    await page.goto("http://127.0.0.1:5188/__mobile-dialogs");
    if (width === 390) {
      const notify = (thread: string) =>
        page.evaluate((id) => {
          navigator.serviceWorker.dispatchEvent(
            new MessageEvent("message", {
              data: {
                type: "tot-push-open",
                url: `/?pushThread=${id}&pushEnvironment=fixture-environment&pushInstance=fixture-instance`,
              },
            }),
          );
        }, thread);
      await page.getByRole("button", { name: "Connect host" }).waitFor();
      await notify("while-reconnecting");
      const openedThreads = page.getByTestId("opened-threads");
      assert.equal(await openedThreads.textContent(), "");
      await page.getByRole("button", { name: "Connect host" }).click();
      await openedThreads.getByText("while-reconnecting", { exact: true }).waitFor();
      await notify("while-connected");
      await openedThreads.getByText("while-reconnecting, while-connected", { exact: true }).waitFor();
      console.log("PASS notification navigation during and after host reconnect");
    }
    await page.getByRole("button", { name: "Open projects", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const path = page.getByRole("textbox", { name: "Folder path" });
    await path.waitFor();
    await page.waitForFunction(
      () =>
        (document.querySelector('input[aria-label="Folder path"]') as HTMLInputElement)?.value ===
        "~/demo",
    );
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Retained project name");
    const contained = async (top: number, bottom: number) => {
      await page.waitForTimeout(200);
      const box = await dialog.boundingBox();
      assert.ok(
        box && box.y >= top && box.y + box.height <= bottom + 1,
        JSON.stringify({ width, height, box, top, bottom }),
      );
      assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    };
    await contained(0, height);
    if (touch) {
      for (const control of [
        path,
        name,
        page.getByRole("button", { name: "Up one folder" }),
        page.getByRole("button", { name: "Project 0", exact: false }),
      ]) {
        assert.ok(
          (await control.boundingBox())!.height >= 44,
          "project controls have 44px touch targets",
        );
      }
      await page.evaluate(() => {
        Object.defineProperties(visualViewport!, {
          height: { configurable: true, value: 240 },
          offsetTop: { configurable: true, value: 20 },
        });
        visualViewport!.dispatchEvent(new Event("resize"));
      });
      await contained(20, 260);
      // Model iOS's floating keyboard controls independently of the browser running this fixture.
      await page.evaluate(() => {
        document.documentElement.setAttribute("data-keyboard-accessory", "");
      });
      await contained(20, 212);
      await page.getByRole("button", { name: "Add “demo”", exact: true }).scrollIntoViewIfNeeded();
      const add = await page.getByRole("button", { name: "Add “demo”", exact: true }).boundingBox();
      assert.ok(
        add && add.y >= 20 && add.y + add.height <= 213,
        "Add remains reachable above the keyboard toolbar",
      );
      assert.equal(await name.inputValue(), "Retained project name");
      await page.evaluate(() => {
        document.documentElement.removeAttribute("data-keyboard-accessory");
        Object.defineProperties(visualViewport!, {
          height: { configurable: true, value: innerHeight },
          offsetTop: { configurable: true, value: 0 },
        });
        visualViewport!.dispatchEvent(new Event("resize"));
      });
      await contained(0, height);
      assert.equal(await name.inputValue(), "Retained project name");
      await page.evaluate(() => {
        document.documentElement.style.setProperty("--tot-safe-top", "24px");
        document.documentElement.style.setProperty("--tot-safe-bottom", "20px");
      });
      await contained(24, height - 20);
      await page.evaluate(() => {
        document.documentElement.style.removeProperty("--tot-safe-top");
        document.documentElement.style.removeProperty("--tot-safe-bottom");
      });
      if (width > height) {
        for (const [left, right] of [[59, 0], [0, 59]]) {
          await page.evaluate(([left, right]) => {
            document.documentElement.style.setProperty("--tot-safe-left", `${left}px`);
            document.documentElement.style.setProperty("--tot-safe-right", `${right}px`);
          }, [left, right]);
          const box = await dialog.boundingBox();
          assert.ok(box && box.x >= left + 7 && box.x + box.width <= width - right - 7);
          assert.ok(
            Math.abs(box.x + box.width / 2 - (left + width - right) / 2) < 1,
            "dialog is centered between the landscape safe areas",
          );
        }
      }
    }
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Open plugin", exact: true }).click();
    await page.getByText("Setup step 19", { exact: true }).waitFor();
    await contained(0, height);
    await page.getByText("End of plugin details", { exact: true }).scrollIntoViewIfNeeded();
    assert.ok(
      (await dialog.evaluate((element) => element.scrollTop)) > 0,
      "long plugin details scroll",
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await dialog.count(), 0);
    assert.equal(
      await page
        .getByRole("button", { name: "Open plugin", exact: true })
        .evaluate((element) => element === document.activeElement),
      true,
      "close restores focus",
    );
    assert.deepEqual(errors, []);
    console.log(
      `PASS ${width}x${height}: dialog bounds, scrolling, draft retention, touch targets and focus`,
    );
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
