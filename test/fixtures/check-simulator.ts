import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const { chromium } = createRequire(
  process.env.TOT_PLAYWRIGHT_PACKAGE ??
    new URL("../../backend/apps/server/package.json", import.meta.url),
)("playwright-core") as typeof import("../../backend/apps/server/node_modules/playwright-core");
const scratch = await mkdtemp(join(tmpdir(), "tot-simulator-fixture-"));
const vite = await createServer({
  configFile: false,
  root: process.cwd(),
  cacheDir: join(scratch, "vite"),
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "simulator-fixture",
      configureServer(server) {
        server.middlewares.use("/__simulator", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          const html =
            '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/simulator-browser.tsx"></script></body></html>';
          void server
            .transformIndexHtml("/__simulator", html)
            .then((content) => res.end(content), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 0, watch: null },
});
await vite.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  const origin = vite.resolvedUrls?.local[0];
  assert.ok(origin);
  const page = await browser.newPage({ viewport: { width: 900, height: 675 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => Reflect.deleteProperty(window, "VideoDecoder"));
  let peerOffers = 0;
  await page.route(/\/helper\/sim-17\/webrtc\/offer\?hostId=ssh-mac$/, (route) => {
    peerOffers++;
    return route.fulfill({ status: 503 });
  });
  let serveVideo = false;
  await page.route(/\/stream\.mjpeg\?hostId=ssh-mac$/, (route) =>
    !serveVideo
      ? route.fulfill({ status: 503 })
      : route.fulfill({
          contentType: "image/svg+xml",
          body: `<svg xmlns="http://www.w3.org/2000/svg" width="393" height="852">
      <rect width="393" height="852" fill="#f0f0f5"/><text x="32" y="40" font-family="sans-serif" font-size="16">9:41</text>
      <rect x="138" y="14" width="118" height="34" rx="17" fill="#141418"/>
      <text x="25" y="113" font-family="sans-serif" font-weight="700" font-size="34">Settings</text>
      <rect x="20" y="143" width="353" height="55" rx="14" fill="#fff"/>
      <rect x="20" y="218" width="353" height="212" rx="14" fill="#fff"/>
      <path d="M76 270h297M76 322h297M76 374h297" fill="none" stroke="#e5e5ed"/>
      <g font-family="sans-serif" font-size="20" fill="#191921">
        <text x="46" y="177">Apple Account</text><text x="76" y="252">Airplane Mode</text>
        <text x="76" y="304">Wi-Fi</text><text x="76" y="356">Bluetooth</text><text x="76" y="408">Cellular</text>
      </g>
      <rect x="132" y="835" width="128" height="6" rx="3" fill="#141418"/>
    </svg>`,
        }),
  );
  const nativePng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGXsAAAAASUVORK5CYII=",
    "base64",
  );
  const screenshots: Array<{ method: string; format: string | null }> = [];
  await page.route(/\/api\/screenshot\?hostId=ssh-mac&device=sim-17&format=png$/, (route) => {
    screenshots.push({
      method: route.request().method(),
      format: new URL(route.request().url()).searchParams.get("format"),
    });
    return route.fulfill({ contentType: "image/png", body: nativePng });
  });
  const outbound: number[] = [];
  const swipe = Promise.withResolvers<void>();
  const touches: Array<{ type: string; x: number; y: number }> = [];
  await page.routeWebSocket(/\/helper\/ws\?device=sim-17&hostId=ssh-mac$/, (socket) => {
    const screen = (orientation: string) =>
      socket.send(
        Buffer.concat([
          Buffer.from([0x82]),
          Buffer.from(JSON.stringify({ width: 393, height: 852, orientation })),
        ]),
      );
    socket.send(Buffer.from([0x83]));
    screen("portrait");
    socket.onMessage((message) => {
      if (typeof message === "string") return;
      outbound.push(message[0]!);
      if (message[0] === 0x03) {
        const touch = JSON.parse(
          Buffer.from(message.subarray(1)).toString("utf8"),
        ) as (typeof touches)[number];
        touches.push(touch);
        if (touch.type === "end") swipe.resolve();
      }
      if (message[0] === 0x07) screen("landscape_left");
    });
  });
  await page.goto(new URL("/__simulator", origin).href);
  await page.getByRole("button", { name: "Add to work area" }).click();
  const simulatorOption = page.getByRole("menuitem", { name: /Simulator/ });
  await simulatorOption.locator("svg").waitFor();
  await simulatorOption.click();
  await page.setViewportSize({ width: 360, height: 675 });
  const alias = page.getByRole("checkbox", { name: "Use an existing SSH alias on the Tot host" });
  await alias.check();
  await page.getByRole("textbox", { name: "SSH alias" }).fill("offline");
  await page.getByRole("button", { name: "Test & connect" }).click();
  await page.getByRole("alert").filter({ hasText: "Could not connect" }).waitFor();
  await alias.uncheck();
  await page
    .getByRole("textbox", { name: "Mac’s Tailscale hostname" })
    .fill("example-mac.example.ts.net");
  await page.getByRole("textbox", { name: "Mac username" }).fill("mac-user");
  await page.getByRole("button", { name: "Test & connect" }).click();
  await page.getByRole("button", { name: "Install iOS runtime" }).click();
  await page.getByText("Build Mac: Xcode is downloading or installing the runtime").waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("fixture-runtime-installed")));
  const picker = page.getByRole("combobox", { name: "iPhone simulator" });
  await picker.press("Space");
  const deviceOptions = page.getByRole("listbox");
  const wantedDevice = deviceOptions.getByRole("option", { name: /iPhone 17 Pro/ });
  await wantedDevice.waitFor();
  const menuBounds = await deviceOptions.boundingBox();
  assert.ok(menuBounds && menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= 360);
  await wantedDevice.press("Enter");
  await picker.filter({ hasText: "iPhone 17 Pro" }).waitFor();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.getByText("Showing the last screen image.", { exact: false }).waitFor();
  await page.getByRole("img", { name: "Last simulator screenshot" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Rotate" }).isDisabled(), true);
  serveVideo = true;
  await page.getByRole("button", { name: "Reconnect" }).click();
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll("button")].some(
          (button) => button.textContent?.trim() === "Rotate" && !button.disabled,
        ),
      undefined,
      { timeout: 8000 },
    )
    .catch(async (error: Error) => {
      await page.screenshot({ path: join(scratch, "failure.png") });
      throw new Error(
        `${error.message}\n${await page.locator("body").innerText()}\nFixture in ${scratch}`,
      );
    });
  const display = page.getByRole("group", { name: "iPhone 17 Pro simulator screen" });
  const portrait = await display.boundingBox();
  assert.ok(
    portrait &&
      portrait.width < portrait.height &&
      portrait.x >= 0 &&
      portrait.x + portrait.width <= 360,
  );
  await display.evaluate((screen) =>
    screen.addEventListener(
      "pointerdown",
      (event) => {
        screen.dataset.testPointer = String((event as PointerEvent).pointerId);
      },
      { once: true },
    ),
  );
  await page.mouse.move(portrait.x + portrait.width / 2, portrait.y + portrait.height / 2);
  await page.mouse.down();
  await display.evaluate((screen) => {
    const bounds = screen.getBoundingClientRect();
    for (let i = 1; i <= 40; i++) {
      screen.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          buttons: 1,
          pointerId: Number(screen.dataset.testPointer),
          clientX: bounds.x + bounds.width * (0.5 + i * 0.005),
          clientY: bounds.y + bounds.height / 2,
        }),
      );
    }
  });
  await page.mouse.up();
  await Promise.race([
    swipe.promise,
    delay(3_000, undefined, { ref: false }).then(() => assert.fail("Swipe did not finish")),
  ]);
  assert.deepEqual(
    touches.map((position) => position.type),
    ["begin", "move", "end"],
  );
  assert.ok(Math.abs(touches[1]!.x - 0.7) < 0.01);
  await page.keyboard.press("A");
  const screenshotsBeforeCapture = screenshots.length;
  await page.getByRole("button", { name: "Attach screenshot to chat" }).click();
  assert.equal(peerOffers, 0);
  await page.waitForFunction(
    (size) => Number(document.body.dataset.captureSize) === size,
    nativePng.length,
  );
  assert.ok(screenshotsBeforeCapture >= 1);
  assert.deepEqual(screenshots.slice(screenshotsBeforeCapture), [
    { method: "POST", format: "png" },
  ]);
  await page.screenshot({ path: join(scratch, "narrow.png") });
  await page.setViewportSize({ width: 1120, height: 790 });
  await page.getByRole("button", { name: "Rotate" }).click();
  await page.waitForFunction(() => {
    const frame = document.querySelector('[aria-label="iPhone 17 Pro simulator screen"]');
    const rect = frame?.getBoundingClientRect();
    return rect && rect.width > rect.height;
  });
  assert.ok(outbound.includes(0x03) && outbound.includes(0x06) && outbound.includes(0x07));
  await page.screenshot({ path: join(scratch, "wide.png") });
  assert.equal(await page.getByText("Live · control ready", { exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Close session", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Close Simulator", exact: true }).click();
  await page.waitForFunction(() => document.body.dataset.sessionClosed === "true");
  await page.getByRole("tab", { name: "Simulator", exact: true }).waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log(
    `Simulator setup, still fallback, reconnect, keyboard, touch, rotate, capture and close passed. Fixtures in ${scratch}`,
  );
} finally {
  await browser.close();
  await vite.close();
}
