import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import type { Locator, Page } from "../../backend/apps/server/node_modules/playwright-core";
import { macWindowChromeCss, windowChrome } from "../../desktop/window-chrome.ts";
const { chromium } = createRequire(
  process.env.TOT_PLAYWRIGHT_PACKAGE ??
    new URL("../../backend/apps/server/package.json", import.meta.url),
)("playwright-core") as typeof import("../../backend/apps/server/node_modules/playwright-core");
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  cacheDir: resolve(process.env.TOT_PANE_VITE_CACHE ?? ".tot/workbench-pane-vite"),
  optimizeDeps: { entries: ["test/fixtures/workbench-pane-browser.tsx"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "pane-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__pane", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__pane",
              '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body><div id="root"></div><script type="module" src="/test/fixtures/workbench-pane-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 5201, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const output = resolve(process.env.TOT_PANE_OUTPUT ?? ".tot/handoffs/workbench-pane");
await mkdir(output, { recursive: true });
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8t8AAAAASUVORK5CYII=";
const composerStyleOnly = process.argv.includes("--composer-style");
const miniChatScrollOnly = process.argv.includes("--mini-chat-scroll-behind");
const miniChatPopoversOnly = process.argv.includes("--mini-chat-popovers");
const sendButtonOnly = process.argv.includes("--send-button");
const browserOverlayOnly = process.argv.includes("--browser-overlay-stability");
const emptyWorkAreaOnly = process.argv.includes("--empty-work-area");
const miniChatOnly =
  emptyWorkAreaOnly || browserOverlayOnly || composerStyleOnly || miniChatScrollOnly ||
  miniChatPopoversOnly || sendButtonOnly || process.env.TOT_PANE_MINI_CHAT_ONLY === "1";
const browserToolbarOnly = process.argv.includes("--browser-toolbar");
const browserRecentPagesOnly = process.argv.includes("--browser-recent-pages");
const browserTabStabilityOnly = process.argv.includes("--browser-tab-stability");
const browserErrorsOnly = process.argv.includes("--browser-errors");
const projectPullRequestsOnly = process.argv.includes("--project-pull-requests");
const singleWorkbenchMode = browserRecentPagesOnly || browserTabStabilityOnly || browserErrorsOnly || projectPullRequestsOnly;
const focusedWorkbench = browserToolbarOnly || singleWorkbenchMode;
const livePage = { name: "Thanksgiving preview", url: "http://workstation.example.ts.net:3001/", projectId: "fixture" };
try {
  for (const mode of miniChatOnly ? [] : singleWorkbenchMode ? ["linux"] : browserToolbarOnly ? ["linux", "linux-light", "mac", "mac-expanded"] : [
    "linux",
    "mac",
    "mac-expanded",
    "mac-fullscreen",
    "phone",
    "phone-landscape",
  ]) {
    const expanded = mode === "mac-expanded" || mode === "mac-fullscreen";
    const mac = mode.startsWith("mac"),
      phone = mode.startsWith("phone");
    const edgeToEdge = mode === "phone";
    const page = await browser.newPage({
      viewport: {
        width:
          mode === "phone-landscape" ? 844 : phone ? 390 : mode === "mac-fullscreen" ? 1920 : 1440,
        height: mode === "phone-landscape" ? 390 : mode === "mac-fullscreen" ? 1080 : 900,
      },
      hasTouch: phone,
      isMobile: phone,
    });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(
      ({ mac, png, browserToolbarOnly, browserErrorsOnly, recentPages }) => {
        Object.defineProperty(navigator, "platform", { value: mac ? "MacIntel" : "Linux x86_64" });
        if (recentPages)
          localStorage.setItem("tot:preview-recent:v1", JSON.stringify({ __all__: recentPages }));
        const snapshot = {
          version: 2,
          revision: 1,
          platform: mac ? "darwin" : "linux",
          nativePreview: true,
          capabilities: recentPages || browserErrorsOnly ? ["totControl"] : browserToolbarOnly ? ["annotate", "capture"] : [],
          tabs: [
            {
              id: "fixture-browser",
              projectId: null,
              url: recentPages ? "about:blank" : "https://example.test",
              title: "Fixture page",
              origin: "user" as "user" | "tot",
              controlledBy: null as "tot" | "you" | null,
              viewport: null as { width: number; height: number } | null,
              loading: false,
              canGoBack: false,
              canGoForward: false,
              error: null,
            },
          ],
          activeTabId: "fixture-browser",
        };
        const calls: unknown[] = [];
        const expansions: boolean[] = [];
        const listeners = new Set<(snapshot: unknown) => void>();
        const shortcuts = new Set<(shortcut: string) => void>();
        const toolbarEdges = new Set<(tabId: string, hovered: boolean) => void>();
        let captures = 0;
        let picks = 0;
        Object.assign(window, {
          paneFixture: {
            calls,
            expansions,
            shortcut: (shortcut: string) => shortcuts.forEach((fn) => fn(shortcut)),
            toolbarEdge: (hovered: boolean) =>
              toolbarEdges.forEach((fn) => fn("fixture-browser", hovered)),
            captures: () => captures,
            picks: () => picks,
            setTab: (change: Partial<(typeof snapshot.tabs)[number]>) => {
              Object.assign(snapshot.tabs[0]!, change);
              snapshot.revision++;
              listeners.forEach((listener) => listener(structuredClone(snapshot)));
            },
          },
          totDesktop: {
            getState: async () => structuredClone(snapshot),
            subscribe: (listener: (snapshot: unknown) => void) => {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
            command: async (input: { type: string }) => {
              if (browserErrorsOnly && input.type === "reload") {
                calls.push(input);
                throw new Error("Error invoking remote method 'tot:desktop': Error: Tot is using this tab. Take over to use it, or open your own tab.");
              }
              if (recentPages && input.type === "navigate") calls.push(input);
              return snapshot;
            },
            ...(browserToolbarOnly
              ? {
                  subscribeBrowserToolbarEdge: (listener: (tabId: string, hovered: boolean) => void) => {
                    toolbarEdges.add(listener);
                    return () => toolbarEdges.delete(listener);
                  },
                  setWorkbenchExpanded: async (expanded: boolean) => { expansions.push(expanded); },
                  subscribeWorkbenchShortcut: (listener: (shortcut: string) => void) => {
                    shortcuts.add(listener);
                    return () => shortcuts.delete(listener);
                  },
                }
              : {}),
            setPreviewBounds: async (input: unknown) => {
              calls.push(input);
            },
            capturePreview: async () => {
              captures++;
              return { dataUrl: `data:image/png;base64,${png}` };
            },
            pickPreview: async () => { picks++; },
          },
        });
      },
      {
        mac, png, browserToolbarOnly, browserErrorsOnly,
        recentPages: browserRecentPagesOnly
          ? ["https://preview.example.test/admin", `https://search.example.test/search?q=${"a".repeat(512)}`]
          : null,
      },
    );
    await page.route("**/api/**", (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (projectPullRequestsOnly && path === "/api/workbench/pull-requests") {
        assert.equal(url.searchParams.get("projectId"), "fixture");
        const state = url.searchParams.get("state");
        const more = url.searchParams.has("cursors");
        if (more) assert.equal(url.searchParams.get("cursors"), '{"fixture":"next"}');
        return route.fulfill({ json: {
          pullRequests: [{
            host: "github.com", repository: "example/project", number: more ? 22 : 21,
            title: more ? "Earlier review" : state === "merged" ? "Shipped settings" : "Improve settings",
            state, isDraft: !more && state === "open", baseBranch: "main", headBranch: "tot/settings",
            url: `https://github.com/example/project/pull/${more ? 22 : 21}`,
          }],
          errors: [], providers: [{ host: "github.com", configured: true }], coverageIssues: [],
          complete: more || state !== "open", nextCursors: !more && state === "open" ? { fixture: "next" } : {},
        } });
      }
      if (browserRecentPagesOnly && path === "/api/project-icon")
        return route.fulfill({ contentType: "image/png", body: Buffer.from(png, "base64") });
      if (browserRecentPagesOnly && path === "/api/act-as")
        return route.fulfill({ json: { personas: [], projectBots: [{
          id: "fixture-project", name: "Demo project", projectBot: true,
          threadId: "tot-project-bot:fixture",
          workers: [{ threadId: "fixture-worker", title: "Add Thanksgiving celebration" }],
        }] } });
      const json =
        path === "/api/workbench/files"
          ? {
              projectId: "fixture",
              path: "",
              entries: [{ name: "README.md", path: "README.md", kind: "file", sizeBytes: 200 }],
              truncated: false,
            }
          : path === "/api/workbench/targets"
            ? { targets: [] }
            : path === "/api/workbench/live-pages"
              ? browserRecentPagesOnly ? [livePage] : []
              : { personas: [] };
      return route.fulfill({ json });
    });
    if (projectPullRequestsOnly) {
      await page.goto("http://127.0.0.1:5201/__pane");
      await page.getByRole("tab", { name: "Demo project", exact: true }).click();
      await page.getByRole("tab", { name: "Pull requests", exact: true }).click();
      const row = page.getByRole("link", { name: /Improve settings/ });
      assert.equal(await row.getAttribute("href"), "https://github.com/example/project/pull/21");
      await row.getByText("Draft", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Load more", exact: true }).click();
      await page.getByRole("link", { name: /Earlier review/ }).waitFor();
      await row.waitFor();
      await page.getByRole("button", { name: "Merged", exact: true }).click();
      await page.getByRole("link", { name: /Shipped settings/ }).waitFor();
      assert.equal(await row.count(), 0);
      assert.deepEqual(errors, []);
      console.log("PASS: project PR tab scopes requests, renders draft state, paginates, and switches filters");
      await page.close();
      continue;
    }
    if (browserErrorsOnly) {
      await page.clock.install();
      await page.goto("http://127.0.0.1:5201/__pane");
      await page.getByRole("tab", { name: "Fixture page", exact: true }).click();
      const reload = page.getByRole("button", { name: "Reload page" });
      const dismiss = page.getByRole("button", { name: "Dismiss browser error" });
      const commandError = page.getByRole("alert").getByText(
        "Tot is using this tab. Take over to use it, or open your own tab.", { exact: true },
      );
      await reload.click();
      await commandError.waitFor();
      await dismiss.click();
      await commandError.waitFor({ state: "hidden" });
      await reload.click();
      await commandError.waitFor();
      await page.clock.fastForward(8000);
      await commandError.waitFor({ state: "hidden" });
      await page.evaluate(() => (window as any).paneFixture.setTab({
        error: "ERR_CONNECTION_REFUSED", origin: "tot", controlledBy: "tot",
      }));
      const failure = page.getByRole("alert").getByText("ERR_CONNECTION_REFUSED");
      await failure.waitFor();
      assert.ok(await reload.isDisabled());
      assert.equal(await page.getByRole("button", { name: "Retry", exact: true }).count(), 0);
      await page.evaluate(() => (window as any).paneFixture.setTab({ controlledBy: "you" }));
      await page.getByRole("button", { name: "Retry", exact: true }).waitFor();
      await dismiss.click();
      await failure.waitFor({ state: "hidden" });
      await page.evaluate(() => (window as any).paneFixture.setTab({ error: null }));
      await page.evaluate(() => (window as any).paneFixture.setTab({ error: "ERR_CONNECTION_REFUSED" }));
      await failure.waitFor();
      assert.deepEqual(errors, []);
      console.log("PASS: Desktop browser warnings dismiss and expire, and worker-owned tabs cannot reload");
      await page.close();
      continue;
    }
    if (browserTabStabilityOnly) {
      await page.goto("http://127.0.0.1:5201/__pane");
      const browserTab = page.getByRole("tab", { name: "Fixture page", exact: true });
      const projectTab = page.getByRole("tab", { name: /Demo project/ });
      const surfaceId = await browserTab.getAttribute("data-surface-id");
      const tab = page.locator(`[data-surface-id="${surfaceId}"]`);
      await tab.click();
      const tabPosition = await tab.boundingBox();
      const neighborPosition = await projectTab.boundingBox();
      assert.ok(tabPosition && neighborPosition);
      for (const [path, title, loading] of [
        ["/pool/picks", "Picks", true],
        ["/pool/standings", "2026 NFL Pick’em Pool – Full season standings and results", false],
      ]) {
        await page.evaluate((change) => (window as any).paneFixture.setTab(change), {
          url: `https://example.test${path}`, title, loading,
        });
        await tab.getByText(String(title), { exact: true }).waitFor();
        assert.equal(await tab.getAttribute("aria-selected"), "true");
        assert.deepEqual(await tab.boundingBox(), tabPosition);
        assert.deepEqual(await projectTab.boundingBox(), neighborPosition);
      }
      await page.setViewportSize({ width: 1896, height: 1024 });
      const separator = page.getByRole("separator", { name: "Resize work area" });
      await page.waitForFunction(() =>
        Number(document.querySelector('[aria-label="Resize work area"]')?.getAttribute("aria-valuemin")) > 500,
      );
      const min = Number(await separator.getAttribute("aria-valuemin"));
      const mouseResize = async (to: number) => {
        const handle = (await separator.boundingBox())!;
        await page.mouse.move(handle.x + handle.width / 2, handle.y + 100);
        await page.mouse.down();
        await page.mouse.move(to, handle.y + 100);
        await page.mouse.up();
      };
      await mouseResize(1880);
      assert.equal(await separator.getAttribute("aria-valuenow"), String(min));
      await separator.press("ArrowRight");
      assert.equal(await separator.getAttribute("aria-valuenow"), String(min));
      await mouseResize(16);
      const conversation = (await page.locator(".tot-conversation-pane").boundingBox())!;
      assert.ok(Math.abs(conversation.width - min) <= 2, `both panes have the same minimum, got ${conversation.width} and ${min}`);
      assert.deepEqual(errors, []);
      console.log("PASS: Browser tabs stay steady and both panes have the same minimum width");
      await page.close();
      continue;
    }
    if (browserRecentPagesOnly) {
      const prefetched = page.waitForResponse("**/api/workbench/live-pages");
      await page.goto("http://127.0.0.1:5201/__pane?agent-terminals&live-page-icon");
      await prefetched;
      await page.getByRole("tab", { name: "Fixture page", exact: true }).click();
      const recent = page.getByRole("region", { name: "Recent pages" });
      const live = page.getByRole("region", { name: "Live pages" });
      const liveRow = live.getByRole("button", { name: /Thanksgiving preview/ });
      assert.equal(await liveRow.getAttribute("title"), livePage.url);
      await liveRow.locator("img").waitFor();
      assert.ok((await live.boundingBox())!.y < (await recent.boundingBox())!.y);
      const shortRow = recent.getByRole("button").first();
      const longRow = recent.getByRole("button").last();
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForFunction((narrow) =>
          document.querySelector("#workbench")?.hasAttribute("data-overlay") === narrow, width < 640);
        await shortRow.hover();
        assert.equal(await recent.evaluate((section) => section.scrollWidth), await recent.evaluate((section) => section.clientWidth));
        assert.equal(await live.evaluate((section) => section.scrollWidth), await live.evaluate((section) => section.clientWidth));
        assert.equal((await liveRow.boundingBox())!.height, (await shortRow.boundingBox())!.height);
        const list = (await recent.getByRole("list").boundingBox())!;
        for (const row of [shortRow, longRow]) {
          const bounds = (await row.boundingBox())!;
          assert.ok(bounds.x > list.x && bounds.x + bounds.width < list.x + list.width,
            "the row and its hover background stay within the list padding");
        }
        assert.ok(await longRow.locator("span").last().evaluate((span) =>
          span.scrollWidth > span.clientWidth && getComputedStyle(span).textOverflow === "ellipsis"),
        "the long query is visually truncated");
      }
      await liveRow.click();
      assert.deepEqual(await page.evaluate(() => (window as any).paneFixture.calls.at(-1)),
        { type: "navigate", tabId: "fixture-browser", url: livePage.url });
      const url = await longRow.getAttribute("title");
      await longRow.click();
      const navigation = await page.evaluate(() => (window as any).paneFixture.calls.at(-1));
      assert.deepEqual(navigation, { type: "navigate", tabId: "fixture-browser", url });
      await page.evaluate(() => (window as any).paneFixture.setTab({
        url: "https://preview.example.test/admin", agentThreadId: "fixture-worker",
        origin: "tot", controlledBy: "tot",
      }));
      await page.getByText("A worker is using this tab. Take over to click or type here.").waitFor();
      await page.evaluate(() => (window as any).paneFixture.setTab({ controlledBy: "you" }));
      await page.getByText("You are using this tab. Hand it back to the worker when you’re done.").waitFor();
      await page.evaluate(() => (window as any).paneFixture.setTab({
        url: "about:blank", origin: "user", controlledBy: null,
      }));
      await page.evaluate(() => {
        const set = (window as any).setAgentTerminals;
        const row = { terminalId: "test", threadId: "worker", name: "next-dev", cwd: "/fixture" };
        set({ canStop: true, terminals: [
          { ...row, status: "running", exitCode: null },
          { ...row, terminalId: "check", name: "port-check", status: "exited", exitCode: 0 },
        ] });
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole("button", { name: "Agent terminals, 1 running" }).click();
      const menu = page.getByRole("dialog", { name: "Agent terminals" });
      await menu.getByRole("button", { name: "Stop next-dev" }).waitFor();
      assert.equal(await menu.getByText("port-check").count(), 0);
      await page.evaluate(() => {
        (window as any).setAgentTerminals({ canStop: true, terminals: [{
          terminalId: "test", threadId: "worker", name: "next-dev", cwd: "/fixture",
          status: "exited", exitCode: 0,
        }] });
      });
      await menu.getByText("No running agent terminals").waitFor();
      assert.equal(await menu.getByText("next-dev").count(), 0);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      const workbench = page.getByRole("complementary", { name: "Work area" });
      const closeTabs = workbench.getByRole("button", { name: /^Close / });
      const initialTabs = await closeTabs.count();
      for (let index = 0; index < initialTabs; index++) await closeTabs.first().click();
      await workbench.getByRole("heading", { name: "Work area" }).waitFor();
      assert.equal(await workbench.getByRole("tab").count(), 0);
      let resumeRefresh!: () => void;
      const heldRefresh = new Promise<void>((resolve) => { resumeRefresh = resolve; });
      const nextPage = { ...livePage, name: "Newly started preview", url: "http://workstation.example.ts.net:3002/" };
      let failedOnce = false;
      await page.route("**/api/workbench/live-pages", async (route) => {
        await heldRefresh;
        if (!failedOnce) {
          failedOnce = true;
          await route.fulfill({ status: 503, json: { error: "Preview discovery is warming up." } });
        } else {
          await route.fulfill({ json: [livePage, nextPage] });
        }
      });
      await workbench.getByRole("button", { name: "New tab", exact: true }).click();
      await liveRow.waitFor();
      const warmingUp = page.waitForResponse((response) =>
        response.url().endsWith("/api/workbench/live-pages") && response.status() === 503,
      );
      resumeRefresh();
      await warmingUp;
      assert.ok(await liveRow.isVisible(), "a failed refresh keeps already verified live pages");
      await live.getByRole("button", { name: /Newly started preview/ }).waitFor({ timeout: 4_000 });
      await closeTabs.first().click();
      await workbench.getByRole("button", { name: "Open project", exact: true }).click();
      await page.getByRole("option", { name: "Demo project", exact: true }).click();
      await workbench.getByRole("tab", { name: /Demo project/ }).waitFor();
      assert.deepEqual(errors, []);
      console.log("PASS: Live pages icons, compact rows and fast reopening, worker banner, and empty work area");
      await page.close();
      continue;
    }
    if (browserToolbarOnly) {
      await page.route("**/api/act-as", (route) => route.fulfill({
        json: {
          personas: [{ id: "fixture-persona", name: "Researcher", threadId: "persona:fixture" }],
          projectBots: [{
            id: "fixture-project", name: "Demo project", projectBot: true,
            threadId: "tot-project-bot:fixture", workers: [{ threadId: "fixture-worker", title: "Verify layout" }],
          }],
        },
      }));
      await page.goto(`http://127.0.0.1:5201/__pane?${expanded ? "expanded" : mode === "linux-light" ? "light" : mode === "mac" ? "agent-terminals" : ""}`);
      if (mac) await page.addStyleTag({ content: macWindowChromeCss });
      await page.getByRole("tab", { name: "Fixture page", exact: true }).click();
      const chrome = page.locator("#workbench-browser-chrome");
      const pane = page.locator(".tot-workbench");
      const pageSurface = page.getByLabel("Native page preview", { exact: true });
      const chromeStyle = () => chrome.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          background: style.backgroundColor,
          corners: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius],
          shadow: style.boxShadow,
        };
      });
      const pinnedChrome = await chrome.boundingBox();
      const pinnedPage = await pageSurface.boundingBox();
      await page.getByRole("button", { name: "Hide browser toolbar" }).click();
      const edge = page.getByRole("button", { name: "Reveal browser toolbar" });
      const waitForInset = (min: number, max: number) => page.waitForFunction(({ min, max }) => {
        const inset = ((window as any).paneFixture.calls as any[])
          .filter((request) => request.visible).at(-1)?.toolbar?.inset;
        return typeof inset === "number" && inset >= min && inset <= max;
      }, { min, max });
      await waitForInset(0, 0);
      if (mac) {
        await page.waitForFunction((expanded) => (window as any).paneFixture.expansions.at(-1) === expanded, expanded);
      }
      const rect = await edge.boundingBox();
      assert.equal(rect?.height, 6);
      assert.equal(await edge.locator("span").count(), 0, "hidden chrome has no grip");
      assert.ok(await page.evaluate(() => {
        const chrome = document.getElementById("workbench-browser-chrome")!.parentElement!.getBoundingClientRect();
        const edge = (window as any).paneFixture.calls.filter((request: any) => request.visible)
          .at(-1)?.toolbar?.edge;
        return edge?.x === chrome.x && edge.y === chrome.y && edge.width === chrome.width &&
          edge.height === chrome.height;
      }), "native hover uses the renderer's toolbar position");
      assert.deepEqual(await edge.evaluate((element) => ({
        background: getComputedStyle(element).backgroundColor,
        grip: getComputedStyle(element, "::after").content,
      })), { background: "rgba(0, 0, 0, 0)", grip: "none" }, "the hover target is invisible");
      assert.equal(await pane.evaluate((el) => getComputedStyle(el).borderTopWidth), mac ? "1px" : "0px");
      const hiddenPageBounds = await pageSurface.boundingBox();
      const paneBounds = (await pane.boundingBox())!;
      const border = mac ? 1 : 0;
      assert.deepEqual(hiddenPageBounds, {
        x: paneBounds.x + border,
        y: paneBounds.y + border,
        width: paneBounds.width - 2 * border,
        height: paneBounds.height - 2 * border,
      }, "hidden chrome reserves no space");
      assert.equal(
        await pane.locator(".tot-workbench-content").evaluate((el) => getComputedStyle(el).borderTopLeftRadius),
        mac ? "11px" : "12px",
        "the outer page container follows the toolbar layout",
      );
      assert.equal(
        await page.evaluate(() => (window as any).paneFixture.calls.filter((request: any) => request.visible).at(-1)?.cornerRadius),
        mac ? 11 : 12,
        "the native surface keeps the same rounded corners when the toolbar is hidden",
      );
      const gutterPoint = { x: paneBounds.x + paneBounds.width / 2, y: paneBounds.y / 2 };
      if (mac) await page.mouse.move(gutterPoint.x, gutterPoint.y);
      else await edge.hover();
      await chrome.waitFor({ state: "visible" });
      const hoverStyle = await chromeStyle();
      if (mac) {
        assert.equal(hoverStyle.background, await pane.evaluate((el) => getComputedStyle(el).backgroundColor));
        assert.deepEqual(hoverStyle.corners, ["0px", "0px", "0px", "0px"], "the shared clip rounds the opaque toolbar fill");
        assert.deepEqual(await chrome.boundingBox(), pinnedChrome);
        assert.deepEqual(await pageSurface.boundingBox(), hiddenPageBounds);
        assert.ok(hiddenPageBounds!.y < pinnedPage!.y, "the page stays behind the revealed toolbar");
        await page.waitForFunction(() => {
          const native = (window as any).paneFixture.calls.at(-1);
          return native?.visible === false && native.toolbar?.inset === 0 && native.toolbar.edge.height > 0;
        });
        await page.getByAltText("Browser page behind the open menu").waitFor();
        assert.equal(
          await pane.locator("[data-browser-frame]").evaluate((element) => getComputedStyle(element).overflow),
          "clip",
          "the floating toolbar and captured page share a rounded clip",
        );
        const assertCoveredLayout = async (expectedExpanded: boolean) => {
          await page.waitForFunction((value) => {
            const workbench = document.getElementById("workbench")!;
            const toolbar = document.getElementById("workbench-browser-chrome")!.getBoundingClientRect();
            const page = workbench.querySelector('[aria-label="Native page preview"]')!.getBoundingClientRect();
            const native = (window as any).paneFixture.calls.at(-1);
            return workbench.hasAttribute("data-overlay") === value && native?.visible === false &&
              native.bounds.x === page.x && native.bounds.width === page.width &&
              native.toolbar?.edge.x === toolbar.x && native.toolbar?.edge.width === toolbar.width;
          }, expectedExpanded);
        };
        const hoverPoint = { x: pinnedChrome!.x + pinnedChrome!.width - 5, y: pinnedChrome!.y + 45 };
        await page.mouse.move(hoverPoint.x, hoverPoint.y);
        const captures = await page.evaluate(() => (window as any).paneFixture.captures());
        await page.keyboard.press("Meta+Shift+B");
        await assertCoveredLayout(!expanded);
        await page.waitForFunction((count) => (window as any).paneFixture.captures() > count, captures);
        await page.keyboard.press("Meta+Shift+B");
        await assertCoveredLayout(expanded);
        assert.ok(await chrome.isVisible(), "pointer over either layout keeps the whole toolbar open");
        await page.mouse.move(gutterPoint.x, gutterPoint.y);
        await page.waitForTimeout(200);
        assert.equal(await edge.getAttribute("aria-expanded"), "true", "moving back up stays inside the hover area");
      } else {
        assert.notEqual(hoverStyle.background, "rgba(0, 0, 0, 0)");
        assert.notEqual(hoverStyle.background, await pane.evaluate((el) => getComputedStyle(el).backgroundColor));
        assert.deepEqual(hoverStyle.corners, ["12px", "12px", "0px", "0px"]);
        assert.match(hoverStyle.shadow, /0px -1px 0px 0px inset/);
      }
      await pageSurface.hover();
      await chrome.waitFor({ state: "hidden" });
      await waitForInset(0, 0);
      await edge.hover();
      await chrome.waitFor({ state: "visible" });
      await chrome.getByRole("textbox", { name: "Search or enter address" }).click();
      await waitForInset(mac ? 0 : 51, mac ? 0 : 200);
      assert.deepEqual(await pageSurface.boundingBox(), hiddenPageBounds);
      if (mac) {
        assert.equal(await page.evaluate(() => (window as any).paneFixture.expansions.at(-1)), expanded);
      }
      await chrome.getByRole("button", { name: "Show browser toolbar" }).click();
      assert.equal(await page.evaluate(() => localStorage.getItem("tot:browser-toolbar-hidden")), "false");
      assert.equal(await pane.evaluate((el) => getComputedStyle(el).borderTopWidth), "1px");
      assert.equal(await chrome.evaluate((el) => getComputedStyle(el).boxShadow), "none");
      if (expanded) {
        await page.getByRole("tab", { name: "New tab", exact: true }).click();
        assert.equal(await page.evaluate(() => (window as any).paneFixture.expansions.at(-1)), true);
        await page.getByRole("tab", { name: "Fixture page", exact: true }).click();
        await page.getByRole("button", { name: "Restore beside the conversation" }).click();
        await page.waitForFunction(() => (window as any).paneFixture.expansions.at(-1) === false);
        await page.getByRole("button", { name: "Expand over the conversation" }).click();
        await page.waitForFunction(() => (window as any).paneFixture.expansions.at(-1) === true);
      }
      const modifier = mac ? "Meta" : "Control";
      await page.keyboard.press(`${modifier}+Shift+L`);
      await chrome.waitFor({ state: "hidden" });
      await page.keyboard.press(`${modifier}+Shift+L`);
      await page.getByRole("button", { name: "Hide browser toolbar" }).waitFor();
      await page.keyboard.press(`${modifier}+Shift+B`);
      await page.getByRole("button", { name: expanded ? "Expand over the conversation" : "Restore beside the conversation" }).waitFor();
      await page.evaluate(() => (window as any).paneFixture.shortcut("toggle-workbench-size"));
      await page.getByRole("button", { name: expanded ? "Restore beside the conversation" : "Expand over the conversation" }).waitFor();
      await page.keyboard.press(`${modifier}+Shift+A`);
      await page.waitForFunction(() => (window as any).paneFixture.picks() === 1);
      const beforeScreenshot = await page.evaluate(() => (window as any).paneFixture.captures());
      await page.evaluate(() => (window as any).paneFixture.shortcut("attach-browser-screenshot"));
      await page.waitForFunction((before) => (window as any).paneFixture.captures() === before + 1, beforeScreenshot);
      await page.getByRole("button", { name: "Hide browser toolbar" }).click();
      await page.evaluate(() => (window as any).paneFixture.shortcut("show-browser-toolbar"));
      await page.getByRole("button", { name: "Hide browser toolbar" }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("tot:browser-toolbar-hidden")), "false");
      if (mode === "mac") {
        const terminalButton = page.getByRole("button", { name: /Agent terminals,/ });
        const before = await page.evaluate(() => (window as any).paneFixture.captures());
        await terminalButton.click();
        const terminals = page.getByRole("dialog", { name: "Agent terminals" });
        await terminals.waitFor();
        const menu = (await terminals.boundingBox())!;
        assert.ok(menu.x + menu.width < hiddenPageBounds!.x);
        assert.equal(await page.evaluate(() => (window as any).paneFixture.captures()), before);
        await terminalButton.click();
        await terminals.waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "Hide browser toolbar" }).click();
        await chrome.waitFor({ state: "hidden" });
        await page.evaluate(() => (window as any).paneFixture.setTab({ origin: "tot", controlledBy: "you" }));
        await chrome.waitFor({ state: "visible" });
        assert.equal(await edge.count(), 0);
        assert.equal(await page.getByRole("button", { name: "Show browser toolbar" }).count(), 0);
        await page.evaluate(() => (window as any).paneFixture.setTab({ origin: "user", controlledBy: "tot" }));
        assert.equal(await edge.count(), 0);
        await page.evaluate(() => (window as any).paneFixture.setTab({ controlledBy: "you" }));
        await chrome.waitFor({ state: "hidden" });
        assert.equal(await edge.count(), 1);
        await page.evaluate(() => (window as any).paneFixture.setTab({ viewport: { width: 390, height: 844 } }));
        await page.getByRole("button", { name: "Resize browser viewport from right edge" }).waitFor();
        const responsive = await pageSurface.boundingBox();
        await edge.hover();
        await chrome.waitFor({ state: "visible" });
        assert.deepEqual(await pageSurface.boundingBox(), responsive, "responsive preview keeps its bounds");
        await waitForInset(0, 0);
        if (mode === "mac") {
          await page.evaluate(() => (window as any).paneFixture.setTab({
            origin: "tot", controlledBy: "you", viewport: { width: 390, height: 500 },
          }));
          const lastBounds = () => page.evaluate(() => (window as any).paneFixture.calls
            .filter((request: any) => request.visible).at(-1)?.bounds);
          await page.waitForFunction(() => {
            const bounds = (window as any).paneFixture.calls
              .filter((request: any) => request.visible).at(-1)?.bounds;
            return bounds?.width === 390 && bounds.height === 500;
          });
          const before = await lastBounds();
          await page.getByRole("separator", { name: "Resize work area" }).press("ArrowLeft");
          await page.waitForFunction((oldX) => (window as any).paneFixture.calls
            .filter((request: any) => request.visible).at(-1)?.bounds.x !== oldX, before.x);
          const after = await lastBounds();
          assert.equal(after.width, before.width, "moving a fitted preview does not resize its viewport");
          assert.equal(after.height, before.height);
          assert.equal(after.x, Math.round((await pageSurface.boundingBox())!.x));
        }
      }
      if (mode === "linux") {
        const tab = page.getByRole("tab", { name: /^Fixture page/ });
        const badge = tab.locator('[data-slot="badge"]');
        for (const [agentThreadId, name] of [
          ["tot-chat:fixture", /Tot$/],
          ["tot-project-bot:fixture", "Demo project"],
          ["persona:fixture", "Researcher"],
          ["fixture-worker", "Worker"],
        ]) {
          await page.evaluate((id) => (window as any).paneFixture.setTab({
            agentThreadId: id, origin: "tot", controlledBy: "tot",
          }), agentThreadId);
          await badge.getByText(name, { exact: true }).waitFor();
        }
        assert.match((await tab.getAttribute("title")) ?? "", /Controlled by Verify layout/);
        const activeColor = await badge.evaluate((el) => getComputedStyle(el).backgroundColor);
        assert.notEqual(activeColor, "rgba(0, 0, 0, 0)");
        await page.getByRole("tab", { name: "New tab", exact: true }).click();
        assert.equal(await badge.evaluate((el) => getComputedStyle(el).backgroundColor), activeColor);
        await tab.click();
        await page.evaluate(() => (window as any).paneFixture.setTab({ controlledBy: "you" }));
        await badge.getByText("You", { exact: true }).waitFor();
        await page.evaluate(() => (window as any).paneFixture.setTab({ controlledBy: "tot" }));
        await badge.getByText("Worker", { exact: true }).waitFor();
        assert.equal(await badge.evaluate((el) => getComputedStyle(el).backgroundColor), activeColor);
      }
      assert.deepEqual(errors, []);
      console.log(`PASS: ${mode} rounded browser edge, floating address, and toolbar recovery`);
      await page.close();
      continue;
    }
    for (const light of [false, true]) {
      await page.goto(
        `http://127.0.0.1:5201/__pane?${expanded ? "expanded&" : ""}${light ? "light" : ""}`,
      );
      if (mac) {
        await page.addStyleTag({ content: macWindowChromeCss });
        await page.evaluate((pos) => {
          const lights = document.createElement("div");
          lights.setAttribute("aria-label", "Simulated native window buttons");
          lights.style.cssText = `position:fixed;left:${pos.x}px;top:${pos.y}px;display:flex;gap:6px;z-index:100;pointer-events:none`;
          for (const color of ["#ff5f57", "#febc2e", "#28c840"]) {
            const dot = document.createElement("span");
            dot.style.cssText = `width:14px;height:14px;border-radius:50%;background:${color}`;
            lights.append(dot);
          }
          document.body.append(lights);
        }, windowChrome("darwin").trafficLightPosition!);
      }
      await page.getByRole("heading", { name: "Work area", exact: true }).waitFor();
      await page.waitForTimeout(150);
      const metrics = await page.evaluate(() => {
        const pane = (selector: string) => {
          const el = document.querySelector(selector)!;
          const r = el.getBoundingClientRect(),
            s = getComputedStyle(el);
          return {
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
            bg: s.backgroundColor,
            radius: s.borderTopLeftRadius,
            border: s.borderTopWidth,
          };
        };
        return { chat: pane(".tot-conversation-pane"), work: pane(".tot-workbench") };
      });
      console.log(mode, light ? "light" : "dark", JSON.stringify(metrics));
      await page.screenshot({ path: `${output}/${mode}-${light ? "light" : "dark"}-launcher.png` });
      if (process.env.TOT_PANE_BASELINE === "1") {
        if (mac) {
          const c = await page
            .getByRole("button", { name: "Hide work area", exact: true })
            .boundingBox();
          console.log(
            "baseline Mac web center",
            c!.y + c!.height / 2,
            "native center",
            windowChrome("darwin").trafficLightPosition!.y + 7,
          );
        }
        continue;
      }
      assert.equal(metrics.work.y, edgeToEdge ? 0 : 8, "pane top inset");
      assert.equal(metrics.work.radius, metrics.chat.radius, "matching corner radius");
      assert.equal(metrics.work.bg, metrics.chat.bg, "matching pane background");
      assert.equal(metrics.work.border, metrics.chat.border, "matching pane border");
      assert.equal(metrics.work.height, metrics.chat.height, "matching pane height");
      if (!phone && !expanded)
        assert.equal(
          metrics.work.x - (metrics.chat.x + metrics.chat.width),
          8,
          "one shared gutter",
        );
      const hide = page.getByRole("button", { name: "Hide work area", exact: true });
      assert.equal(
        await hide.evaluate((button) => {
          const r = button.getBoundingClientRect();
          return (
            document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("button") ===
            button
          );
        }),
        true,
        "controls receive pointer hits",
      );
      if (mac)
        assert.equal(
          await hide.evaluate((button) =>
            getComputedStyle(button).getPropertyValue("-webkit-app-region"),
          ),
          "no-drag",
          "controls excluded from native drag region",
        );
      if (phone)
        assert.ok(
          await hide.evaluate(
            (button) => parseFloat(getComputedStyle(button, "::after").minWidth) >= 44,
          ),
          "coarse pointer target is 44px",
        );
      if (mac) {
        const control = await page
          .getByRole("button", { name: "Hide work area", exact: true })
          .boundingBox();
        const pos = windowChrome("darwin").trafficLightPosition!;
        assert.equal(
          control!.y + control!.height / 2,
          pos.y + 7,
          "native traffic lights and web controls share center",
        );
        if (expanded) {
          const tab = await page.getByRole("tab", { name: "New tab", exact: true }).boundingBox();
          assert.ok(tab!.x >= pos.x + 60, "tabs clear native lights");
        }
      }
      const openToggle = await hide.boundingBox();
      await hide.click();
      const show = page.getByRole("button", { name: "Show work area", exact: true });
      const closedToggle = await show.boundingBox();
      assert.equal(
        openToggle!.x,
        closedToggle!.x,
        "work area toggle keeps its horizontal position",
      );
      assert.equal(openToggle!.y, closedToggle!.y, "work area toggle keeps its vertical position");
      await show.click();
      await page.getByRole("tab", { name: "Fixture page", exact: true }).click();
      await page.getByLabel("Native page preview", { exact: true }).waitFor();
      await page.waitForFunction(() =>
        ((window as any).paneFixture.calls as any[]).some((c) => c.visible),
      );
      const { bounds, cornerRadius } = await page.evaluate(() =>
        ((window as any).paneFixture.calls as any[]).filter((c) => c.visible).at(-1),
      );
      assert.equal(cornerRadius, edgeToEdge ? 0 : 11, "native clip matches pane corners");
      const paneBorder = Number.parseFloat(metrics.work.border);
      assert.ok(Math.abs(bounds.x - metrics.work.x - paneBorder) <= 1, "page meets left edge");
      assert.ok(
        Math.abs(bounds.x + bounds.width - (metrics.work.x + metrics.work.width - paneBorder)) <= 1,
        "page meets right edge",
      );
      assert.ok(
        Math.abs(bounds.y + bounds.height - (metrics.work.y + metrics.work.height - paneBorder)) <=
          1,
        "page meets bottom edge",
      );
      await page.screenshot({ path: `${output}/${mode}-${light ? "light" : "dark"}-browser.png` });
      if (!phone && !expanded) {
        const separator = page.getByRole("separator", { name: "Resize work area" });
        const before = await page.locator(".tot-workbench").boundingBox();
        await separator.focus();
        await page.keyboard.press("ArrowLeft");
        const after = await page.locator(".tot-workbench").boundingBox();
        assert.equal(after!.width, before!.width + 24, "keyboard resize");
        const bar = await separator.boundingBox();
        await page.mouse.move(bar!.x + bar!.width / 2, bar!.y + 100);
        await page.mouse.down();
        await page.mouse.move(bar!.x - 40, bar!.y + 100);
        await page.mouse.up();
        const dragged = await page.locator(".tot-workbench").boundingBox();
        assert.ok(dragged!.width > after!.width, "pointer resize");
        // The handle sits in the middle of the gutter between the two cards, not on one edge.
        const cards = async () => ({
          conversation: (await page.locator(".tot-conversation-pane").boundingBox())!,
          work: (await page.locator(".tot-workbench").boundingBox())!,
        });
        const { conversation, work } = await cards();
        const handle = (await separator.boundingBox())!;
        const gutterCenter = (conversation.x + conversation.width + work.x) / 2;
        assert.ok(
          Math.abs(handle.x + handle.width / 2 - gutterCenter) <= 1,
          `handle centered in the gutter (${handle.x + handle.width / 2} vs ${gutterCenter})`,
        );
        // Double-click splits the row evenly.
        await separator.dblclick();
        const even = await cards();
        assert.ok(
          Math.abs(even.conversation.width - even.work.width) <= 2,
          `double-click splits evenly (${even.conversation.width} vs ${even.work.width})`,
        );
        // Enter does the same from the keyboard.
        await separator.focus();
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("Enter");
        const keyed = await cards();
        assert.ok(
          Math.abs(keyed.conversation.width - keyed.work.width) <= 2,
          "Enter splits evenly",
        );
        await page
          .getByRole("button", { name: "Expand over the conversation", exact: true })
          .click();
        assert.equal(
          (await page.locator(".tot-workbench").boundingBox())!.x,
          8,
          "expanded pane inset",
        );
        await page
          .getByRole("button", { name: "Restore beside the conversation", exact: true })
          .click();
      }
      await page.getByRole("tab", { name: "Demo project", exact: true }).click();
      await page.getByText("README.md", { exact: true }).waitFor();
      await page.screenshot({ path: `${output}/${mode}-${light ? "light" : "dark"}-project.png` });
      if (!phone) {
        const original = page.viewportSize()!;
        await page.setViewportSize({ width: 900, height: 700 });
        const openToggle = await hide.boundingBox();
        await hide.click();
        const show = page.getByRole("button", { name: "Show work area", exact: true });
        const closedToggle = await show.boundingBox();
        assert.equal(
          openToggle!.x,
          closedToggle!.x,
          "work area toggle keeps its horizontal position",
        );
        assert.equal(
          openToggle!.y,
          closedToggle!.y,
          "work area toggle keeps its vertical position",
        );
        await show.click();
        await page.getByRole("tab", { name: "Fixture page", exact: true }).click();
        await page.waitForFunction(() => {
          const host = document
            .querySelector('[aria-label="Native page preview"]')
            ?.getBoundingClientRect();
          const sent = ((window as any).paneFixture.calls as any[])
            .filter((c) => c.visible)
            .at(-1)?.bounds;
          return (
            host &&
            sent &&
            Math.round(host.width) === sent.width &&
            Math.round(host.height) === sent.height
          );
        });
        await page.screenshot({
          path: `${output}/${mode}-${light ? "light" : "dark"}-resized.png`,
        });
        await page.setViewportSize(original);
      }
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        "no horizontal overflow",
      );
    }
    assert.deepEqual(errors, [], "no page errors");
    await page.close();
  }
  miniChatChecks: if (!focusedWorkbench && process.env.TOT_PANE_BASELINE !== "1") {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const activity = {
      agents: [
        {
          threadId: "fixture-worker",
          runId: "fixture-run",
          environmentId: "local",
          ownedByTot: true,
          status: "running",
          title: "Check sidebar spacing",
          projectId: "fixture-project",
          projectTitle: "Fixture project",
          startedAt: new Date().toISOString(),
          driverKind: "codex",
        },
      ],
      paused: [],
      errors: [],
      projectActivity: [],
    };
    await context.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/agents") return route.fulfill({ json: activity });
      if (path === "/api/terminals") return route.fulfill({ json:
        new URL(route.request().url()).searchParams.has("count")
          ? { runningCount: 2 }
          : { terminals: [], canStop: true }
      });
      if (path === "/api/state")
        return route.fulfill({
          json: {
            agents: activity,
            ...(route.request().frame().url().includes("directFixture=1") && {
              coordinator: { backend: "tot-t3", session: { environmentId: "local", threadId: "chat" } },
            }),
            connection: {
              endpoint: "http://fixture.invalid",
              environmentId: "local",
              expiresAt: Date.now() + 60000,
            },
            selection: { providerId: "fixture", modelId: "fixture" },
            discovery: { projects: [], providers: [{ providerInstanceId: "fixture", driverKind: "codex", canRunChildTask: true, models: [{ id: "fixture", label: "Fixture model" }] }] },
            preferences: { motion: false },
            pendingInputs: [
              {
                key: "mini-input",
                requestId: "request",
                threadId: "worker",
                environmentId: "local",
                title: "Fixture worker",
                questions: [
                  {
                    id: "q",
                    header: "Choice",
                    question: "Which project should I open?",
                    options: [{ label: "Sample" }],
                  },
                ],
                status: "pending",
                firstSeenAt: new Date().toISOString(),
              },
            ],
            messages: [
              ...Array.from({ length: 32 }, (_, index) => ({
                id: `history-${index}`,
                role: "user",
                text: `Earlier fixture message ${index}`,
                created_at: new Date(Date.now() - (32 - index) * 60000).toISOString(),
              })),
              {
                id: "sample",
                role: "assistant",
                text: "Changes ready to review.",
                created_at: new Date().toISOString(),
              },
            ],
          },
        });
      if (path === "/api/state/delta") return route.fulfill({ status: 404 });
      if (path === "/api/photos") {
        const name = decodeURIComponent(route.request().headers()["x-tot-file-name"] ?? "compact.png");
        const mimeType = route.request().headers()["content-type"] ?? "image/png";
        return route.fulfill({
          status: 201,
          json: {
            id: name,
            name,
            type: mimeType.startsWith("image/") ? "image" : "file",
            mimeType,
            sizeBytes: route.request().postDataBuffer()?.length,
            url: mimeType.startsWith("image/") ? `data:image/png;base64,${png}` : "/fixture/notes.txt",
          },
        });
      }
      return route.fulfill({
        json: {
          agents: [],
          paused: [],
          errors: [],
          projectActivity: [],
          personas: [],
          entries: [],
          items: [],
          unavailable: [],
        },
      });
    });
    const openFullscreen = async () => {
      await page.getByRole("button", { name: "Show work area" }).click();
      await page.getByRole("button", { name: "Expand over the conversation" }).click();
      await page.keyboard.press("Control+m");
    };
    await page.goto("http://127.0.0.1:5201/__pane/mini-chat");
    if (sendButtonOnly) {
      let releaseSend: (() => void) | undefined;
      await page.route("**/api/message", (route) =>
        new Promise<void>((resolve) => {
          releaseSend = () => void route.abort().finally(resolve);
        }),
      );
      const editor = page.locator("[data-tot-composer-editor]");
      await editor.fill("Send a test message");
      const send = page.locator('[data-action="send"]');
      const arrow = await send.locator("svg").innerHTML();
      const before = (await send.boundingBox())!;
      await send.hover();
      await page.mouse.down();
      assert.equal(await send.evaluate((node) => getComputedStyle(node).translate), "0px");
      await page.mouse.up();
      await page.locator('[data-action="send"][aria-busy="true"]:disabled').waitFor();
      assert.equal(await send.locator("svg").innerHTML(), arrow);
      assert.deepEqual(await send.boundingBox(), before);
      releaseSend?.();
      console.log("PASS: Send keeps its position and arrow during submission");
      await context.close();
      break miniChatChecks;
    }
    if (emptyWorkAreaOnly) {
      const show = page.getByRole("button", { name: "Show work area", exact: true });
      const workArea = page.getByRole("complementary", { name: "Work area" });
      const launcher = workArea.getByRole("heading", { name: "Work area", exact: true });
      await show.click();
      await launcher.waitFor();
      assert.equal(await workArea.getByRole("tab").count(), 0);
      await workArea.getByRole("button", { name: "Hide work area" }).click();
      await workArea.waitFor({ state: "detached" });
      await page.keyboard.press("Control+b");
      await launcher.waitFor();
      assert.equal(await workArea.getByRole("tab").count(), 0);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator("#workbench[data-overlay]").waitFor();
      await workArea.getByRole("button", { name: "Show mini chat" }).click();
      await page.getByRole("region", { name: "Mini chat" }).waitFor();
      await workArea.getByRole("button", { name: "Hide work area" }).click();
      await show.waitFor();
      console.log("PASS: the app opens and reopens an empty work area with the button and shortcut");
      await context.close();
      break miniChatChecks;
    }
    if (!browserOverlayOnly && !miniChatScrollOnly && !miniChatPopoversOnly)
      await page.getByRole("button", { name: "Agent terminals, 2 running" }).waitFor();
    const composerStyle = (node: Element) => {
      const style = getComputedStyle(node);
      const editor = node.querySelector('textarea[data-slot="input-group-control"]')!;
      return {
        background: style.backgroundColor,
        border: style.borderTopColor,
        radius: style.borderRadius,
        shadow: style.boxShadow,
        placeholder: getComputedStyle(editor, "::placeholder").color,
      };
    };
    const mainTray = page.locator(".tot-composer-tray");
    await mainTray.locator('textarea[data-slot="input-group-control"]').waitFor();
    const mainComposerStyle = await mainTray.evaluate(composerStyle);
    const chat = page.getByRole("region", { name: "Mini chat" });
    const assertComposerStyle = async (mini: typeof chat) => {
      const tray = mini.locator(".tot-composer-tray");
      await tray.waitFor();
      assert.deepEqual(
        await tray.evaluate(composerStyle),
        mainComposerStyle,
        "the mini chat and main composer share the same styling",
      );
    };
    const readHistory = async (target: typeof page, mini: typeof chat) => {
      await mini.locator("[data-mini-chat-stage]").hover({ position: { x: 24, y: 16 } });
      await target.mouse.wheel(0, -650);
      await mini.getByRole("button", { name: /jump to latest/i }).waitFor();
    };
    const atLatest = async (target: typeof page) => {
      await target.waitForFunction(() => {
        const stage = document.querySelector(".tot-mini-chat [data-mini-chat-stage]");
        const list = Array.from(stage?.querySelectorAll<HTMLElement>("*") ?? []).find(
          (node) =>
            node.clientHeight > 0 &&
            node.scrollHeight > node.clientHeight + 200 &&
            /auto|scroll/.test(getComputedStyle(node).overflowY),
        );
        return list && list.scrollHeight - list.clientHeight - list.scrollTop < 4;
      });
    };
    const checkPinnedComposer = async (target: typeof page, mini: typeof chat) => {
      const input = mini.locator("[data-mini-chat-input] textarea");
      const dock = mini.locator(".tot-composer-dock");
      const stage = mini.locator("[data-mini-chat-stage]");
      await assertComposerStyle(mini);
      const stageBounds = (await stage.boundingBox())!;
      const dockBounds = (await dock.boundingBox())!;
      assert.ok(stageBounds.y + stageBounds.height > dockBounds.y + 48,
        "the timeline continues behind the activity and composer dock");
      assert.equal(await dock.evaluate((node) => getComputedStyle(node).backgroundColor),
        "rgba(0, 0, 0, 0)", "the dock does not paint a full-width background");
      await input.fill("Keep the spacing consistent across the navigation. ".repeat(18));
      await mini.getByLabel("Upload photos or files").setInputFiles({
        name: "expanded.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      });
      await mini.getByRole("img", { name: "expanded.png" }).waitFor();
      const send = mini.getByRole("button", { name: "Send message" });
      const button = (await send.boundingBox())!;
      const frame = (await mini.boundingBox())!;
      const editor = (await input.boundingBox())!;
      assert.ok(editor.y >= frame.y && editor.y + editor.height <= frame.y + frame.height);
      assert.ok(button.y + button.height <= frame.y + frame.height, "the entire send button fits");
      assert.equal(
        await mini.locator(".tot-composer-stack").evaluate((node) => {
          node.scrollTop = 100;
          return node.scrollTop;
        }),
        0,
        "the dock cannot scroll",
      );
      const jump = mini.getByRole("button", { name: /jump to latest/i });
      if (await jump.isVisible()) await jump.click();
      await atLatest(target);
      const last = (await mini.getByText("Changes ready to review.").boundingBox())!;
      assert.ok(last.y + last.height <= (await dock.boundingBox())!.y,
        "the scroll inset leaves the latest message clear of the dock");
      await readHistory(target, mini);
      assert.deepEqual(
        await send.boundingBox(),
        button,
        "scrolling the messages leaves the toolbar in place",
      );
      await mini.getByRole("button", { name: "Remove expanded.png" }).click();
      await input.fill("");
    };
    const checkCompactAttachment = async (target: typeof page, mini: typeof chat) => {
      const frame = (await mini.boundingBox())!;
      const upload = mini.getByLabel("Upload photos or files");
      const editor = mini.locator("[data-mini-chat-input] textarea");
      await upload.setInputFiles({
        name: "compact.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      });
      const attachment = mini.getByRole("list", { name: "Attachments" });
      const image = attachment.getByRole("img", { name: "compact.png" });
      await image.waitFor();
      const waitForAnchor = () =>
        target.waitForFunction((bottom) => {
          const panel = document.querySelector(".tot-mini-chat[data-minimized]");
          return panel && Math.abs(panel.getBoundingClientRect().bottom - bottom) <= 1;
        }, frame.y + frame.height);
      await waitForAnchor();
      const withAttachment = (await mini.boundingBox())!;
      assert.ok(withAttachment.height > frame.height, "compact PiP makes room for the image");
      assert.ok((await image.boundingBox())!.y < (await editor.boundingBox())!.y);
      assert.equal(await editor.evaluate((element) => getComputedStyle(element).scrollbarWidth), "none");
      assert.equal(
        await mini.locator(".tot-composer-stack").evaluate((element) => getComputedStyle(element).overflowY),
        "visible",
      );
      await upload.setInputFiles({
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("notes"),
      });
      const details = mini.getByRole("button", { name: "View attachments and references" });
      await details.waitFor();
      assert.deepEqual(await mini.boundingBox(), withAttachment, "additional files use the same row");
      await details.click();
      await target
        .getByRole("dialog", { name: "Draft attachments and references" })
        .getByRole("list", { name: "Attachments" })
        .getByRole("button", { name: "Remove notes.txt" })
        .click();
      await details.waitFor({ state: "hidden" });
      await waitForAnchor();
      assert.deepEqual(await mini.boundingBox(), withAttachment);
      await attachment.getByRole("button", { name: "Remove compact.png" }).click();
      await attachment.waitFor({ state: "hidden" });
      await waitForAnchor();
      assert.deepEqual(await mini.boundingBox(), frame, "removing the last file restores the footprint");
    };

    const checkCompactPopover = async (target: Page, mini: Locator, name: RegExp, host?: Page) => {
      await mini.getByRole("button", { name: "Expand mini chat" }).waitFor();
      const trigger = mini.getByRole("button", { name });
      await trigger.waitFor();
      const panel = (await mini.boundingBox())!;
      const editor = await mini.locator("[data-mini-chat-input] textarea").elementHandle();
      const anchor = (await trigger.boundingBox())!;
      await trigger.click();
      const popup = target.locator('[data-slot="popover-content"]');
      await popup.waitFor();
      if (host) await host.waitForFunction((height) =>
        (window as unknown as { composerOverlayHeight: number }).composerOverlayHeight > height,
        Math.ceil(panel.height),
      );
      assert.ok(await popup.evaluate((node) => !node.closest(".tot-mini-chat")));
      assert.ok((await popup.boundingBox())!.y < anchor.y, "the popup opens upward from its trigger");
      assert.deepEqual(await mini.boundingBox(), panel, "opening a popup leaves the card in place");
      await target.keyboard.press("Escape");
      await popup.waitFor({ state: "hidden" });
      if (host) await host.waitForFunction((height) =>
        (window as unknown as { composerOverlayHeight: number }).composerOverlayHeight === height,
        Math.ceil(panel.height),
      );
      assert.deepEqual(await mini.boundingBox(), panel, "closing a popup leaves the card in place");
      assert.ok(await editor!.evaluate((node) => node.isConnected));
    };

    if (miniChatPopoversOnly) {
      await openFullscreen();
      await chat.getByRole("button", { name: "Minimize mini chat" }).click();
      await checkCompactPopover(page, chat, /Model that leads Tot/);
      console.log("PASS: inline compact PiP keeps its shape while the model picker opens");
    } else if (miniChatScrollOnly) {
      await openFullscreen();
      await checkPinnedComposer(page, chat);
      await chat.getByRole("button", { name: "Minimize mini chat" }).click();
      await chat.locator("[data-mini-chat-stage]").waitFor({ state: "hidden" });
      console.log("PASS: inline PiP timeline runs behind the pinned dock and clears it at the end");
    } else if (!browserOverlayOnly) {
      await openFullscreen();
      await assertComposerStyle(chat);
      if (composerStyleOnly) {
        await chat.getByRole("button", { name: "Minimize mini chat" }).click();
        await assertComposerStyle(chat);
        console.log("PASS: main, expanded PiP and compact PiP composer styles match");
        await context.close();
        break miniChatChecks;
      }
      const message = chat.getByText("Changes ready to review.");
      const request = chat.locator("[data-question-card]");
      await request.waitFor();
      const editor = chat.locator("[data-mini-chat-input] textarea");
      await message.waitFor();
      await atLatest(page);
      await readHistory(page, chat);
      await checkPinnedComposer(page, chat);
      await page.setViewportSize({ width: 1200, height: 390 });
      await page.waitForFunction(() =>
        (document.querySelector(".tot-mini-chat")?.clientHeight ?? 460) < 330,
      );
      await checkPinnedComposer(page, chat);
      await page.setViewportSize({ width: 1200, height: 800 });
      await page.waitForFunction(() =>
        (document.querySelector(".tot-mini-chat")?.clientHeight ?? 0) > 400,
      );
      await editor.fill("Draft to keep");
      const moveHandle = chat.getByRole("button", { name: /Move .* mini chat/ });
      await moveHandle.press("ArrowUp");
      const expanded = (await chat.boundingBox())!;
      const minimize = chat.getByRole("button", { name: "Minimize mini chat" });
      assert.equal(
        await minimize.evaluate((button) => getComputedStyle(button).backgroundColor),
        await chat.getByRole("button", { name: "Hide mini chat" }).evaluate((button) =>
          getComputedStyle(button).backgroundColor,
        ),
      );
      await minimize.click();
      assert.ok(!(await message.isVisible()));
      assert.ok(!(await chat.locator('[data-slot="work-summary"]').isVisible()));
      assert.ok(!(await request.isVisible()), "pending card is hidden while compact");
      const compact = (await chat.boundingBox())!;
      assert.ok(compact.height < expanded.height / 2);
      assert.ok(Math.abs(compact.y + compact.height - expanded.y - expanded.height) <= 1);
      await checkCompactAttachment(page, chat);
      await moveHandle.press("ArrowUp");
      assert.equal(await editor.inputValue(), "Draft to keep");
      await chat.getByRole("button", { name: "Expand mini chat" }).click();
      await message.waitFor();
      await atLatest(page);
      assert.ok(await request.isVisible(), "expanding restores the pending card");
      await chat.getByRole("button", { name: /Move .* mini chat/ }).press("ArrowLeft");
      const moved = (await chat.boundingBox())!;
      assert.equal(moved.x, expanded.x - 16);
      assert.equal(moved.y, expanded.y - 16);
      await editor.press("Control+Shift+m");
      assert.ok(await chat.isVisible(), "retired shortcut leaves PiP alone");
      await editor.press("Control+m");
      await chat.waitFor({ state: "hidden" });
      await page.keyboard.press("Control+m");
      await atLatest(page);
      await readHistory(page, chat);
      await editor.press("Control+m");
      await chat.waitFor({ state: "hidden" });
      await page.keyboard.press("Control+m");
      await atLatest(page);
      await page.reload();
      await openFullscreen();
      await chat.waitFor();
      assert.deepEqual(await chat.boundingBox(), moved);
      assert.equal(await editor.inputValue(), "Draft to keep");
      console.log(
        "PASS: fullscreen mini chat, minimize/expand, keyboard toggle, retained draft and position",
      );
    }

    if (browserOverlayOnly) {
      const mainEditor = mainTray.locator("[data-tot-composer-editor]");
      await mainEditor.fill("Main composer draft");
      const mainSendIcon = mainTray.locator('[data-action="send"] svg path').first();
      assert.match((await mainSendIcon.getAttribute("d")) ?? "", /^M8\.87038/);
      await mainEditor.fill("");
    }

    const native = await context.newPage();
    await native.addInitScript((image) => {
      let snapshot = {
        version: 2,
        revision: 1,
        platform: "linux",
        nativePreview: true,
        capabilities: ["composerOverlay", "totControl", "capture", "annotate", "browserMenu"],
        activeTabId: "native",
        tabs: [
          {
            id: "native",
            origin: "popup",
            projectId: null,
            url: "about:blank",
            title: "Native fixture",
            controlledBy: null as "tot" | "you" | null,
            loading: false,
            canGoBack: false,
            canGoForward: false,
          },
        ],
      };
      const composerPlacements: boolean[] = [];
      const previewActions: string[] = [];
      const fixtureWindow = Object.assign(window, {
        composerPlacements,
        composerOverlayHeight: 0,
        previewActions,
        totDesktop: {
          getState: async () => snapshot,
          subscribe: () => () => {},
          createPreview: async (input: {
            url: string;
            origin: string;
            projectId: null;
            activate: boolean;
          }) => {
            if (!input.activate || input.origin !== "user") throw new Error("Expected a user tab");
            snapshot = {
              ...snapshot,
              revision: snapshot.revision + 1,
              activeTabId: "user-copy",
              tabs: [
                ...snapshot.tabs,
                {
                  ...snapshot.tabs[0],
                  id: "user-copy",
                  title: "My copy",
                  url: input.url,
                  origin: input.origin,
                  controlledBy: null,
                },
              ],
            };
            return snapshot;
          },
          command: async (input: { type: string; url?: string; tabId?: string }) => {
            if (input.type === "navigate" && input.url) {
              snapshot = {
                ...snapshot,
                revision: snapshot.revision + 1,
                tabs: [{ ...snapshot.tabs[0], url: input.url, controlledBy: "tot" }],
              };
            }
            if (input.type === "close")
              snapshot = {
                ...snapshot,
                revision: snapshot.revision + 1,
                tabs: snapshot.tabs.filter((tab) => tab.id !== input.tabId),
              };
            if (input.type === "takeOver" || input.type === "handBack") {
              snapshot = {
                ...snapshot,
                revision: snapshot.revision + 1,
                tabs: [
                  { ...snapshot.tabs[0], controlledBy: input.type === "takeOver" ? "you" : "tot" },
                ],
              };
            }
            return snapshot;
          },
          setPreviewBounds: async ({ visible }: { visible: boolean }) => {
            previewActions.push(visible ? "show" : "hide");
          },
          openBrowserMenu: async ({ tabId }: { tabId: string }) => {
            throw new Error(`Unexpected native menu for ${tabId}`);
          },
          capturePreview: async () => {
            previewActions.push("capture");
            return { dataUrl: "data:image/png;base64," + image, url: "https://example.test" };
          },
          pickPreview: async () => null,
          setComposerOverlay: async ({ visible, bounds }: { visible: boolean; bounds: { height: number } }) => {
            composerPlacements.push(visible);
            fixtureWindow.composerOverlayHeight = visible ? bounds.height : 0;
          },
        },
      });
    }, png);
    const placements = () =>
      (window as unknown as { composerPlacements: boolean[] }).composerPlacements;
    const url = "http://127.0.0.1:5201/__pane/mini-chat";
    await native.goto(url);
    const centerSearch = native.getByRole("textbox", { name: "Search the web or enter an address" });
    const addressBar = native.getByRole("textbox", { name: "Search or enter address" });
    await centerSearch.waitFor();
    await addressBar.fill("fixture toolbar search");
    await addressBar.press("Enter");
    await centerSearch.waitFor({ state: "hidden" });
    assert.equal(
      await addressBar.inputValue(),
      "https://search.brave.com/search?q=fixture%20toolbar%20search",
    );
    await native.getByRole("button", { name: "Expand over the conversation" }).click();
    await native.waitForFunction(() =>
      (window as unknown as { composerPlacements: boolean[] }).composerPlacements.length > 0,
    );
    assert.deepEqual(await native.evaluate(placements), [false], "the native overlay loads hidden");

    const guest = await context.newPage();
    await guest.goto(`${url}?tot-composer-overlay=1`);
    const stagedMessage = guest.getByText("Changes ready to review.");
    await stagedMessage.waitFor({ state: "attached" });
    assert.ok(!(await stagedMessage.isVisible()), "the transcript is laid out before reveal");
    const guestEditor = guest.locator("[data-mini-chat-input] textarea");
    assert.equal(await guestEditor.count(), 0, "the warm guest has no draft writer");
    const stage = guest.locator("[data-mini-chat-stage]");
    await stage.evaluate((element) => element.setAttribute("data-original-stage", ""));

    await native.keyboard.press("Control+m");
    await guestEditor.waitFor();
    const guestChat = guest.getByRole("region", { name: "Mini chat" });
    if (miniChatPopoversOnly) {
      await guestChat.getByRole("button", { name: "Minimize mini chat" }).click();
      await checkCompactPopover(guest, guestChat, /Model that leads Tot/, native);
      await guest.goto(`${url}?tot-composer-overlay=1&directFixture=1`);
      await checkCompactPopover(guest, guestChat, /Saved prompts/, native);
      console.log("PASS: native-overlay compact PiP keeps its shape while model and saved prompt popovers open");
      await context.close();
      break miniChatChecks;
    }
    if (miniChatScrollOnly) {
      await checkPinnedComposer(guest, guestChat);
      await guestChat.getByRole("button", { name: "Minimize mini chat" }).click();
      await stage.waitFor({ state: "hidden" });
      console.log("PASS: native-overlay PiP keeps the same scroll-behind and compact layout");
      await context.close();
      break miniChatChecks;
    }
    if (browserOverlayOnly) {
      await guestEditor.fill("Draft while using browser controls");
      const draftEditor = await guestEditor.elementHandle();
      await native.waitForFunction(() =>
        (window as unknown as { composerPlacements: boolean[] }).composerPlacements.at(-1),
      );
      const beforeToolbar = await native.evaluate(placements);
      const pageActions = () => (window as unknown as { previewActions: string[] }).previewActions;
      const beforeTooltip = await native.evaluate(pageActions);
      await native.getByRole("button", { name: "Add to work area", exact: true }).hover();
      const tooltip = native.locator('[data-slot="tooltip-content"]').filter({ hasText: "Add to work area" });
      await tooltip.waitFor();
      await native.evaluate(() =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
      );
      assert.deepEqual(await native.evaluate(pageActions), beforeTooltip, "hover never hides the browser");
      const sendIcon = guestChat
        .getByRole("button", { name: "Send message", exact: true })
        .locator("svg path")
        .first();
      assert.match((await sendIcon.getAttribute("d")) ?? "", /^M8\.87038/);
      await native.getByRole("button", { name: "More browser controls", exact: true }).click();
      const browserMenu = native.getByRole("menu").filter({ hasText: "Advanced" });
      await browserMenu.waitFor();
      assert.equal(await browserMenu.getAttribute("data-slot"), "dropdown-menu-content");
      const advanced = browserMenu.getByRole("menuitem", { name: "Advanced", exact: true });
      assert.equal(await browserMenu.getByRole("menuitem", { name: "Developer tools", exact: true }).count(), 0);
      await advanced.focus();
      await native.keyboard.press("ArrowRight");
      await native.getByRole("menuitem", { name: "Developer tools", exact: true }).waitFor();
      await native.keyboard.press("Escape");
      await native.keyboard.press("Escape");
      await browserMenu.waitFor({ state: "hidden" });
      for (const [trigger, item] of [
        ["Add to work area", "Browser"],
        ["Screenshot options", "Attach to composer"],
      ]) {
        await native.getByRole("button", { name: trigger, exact: true }).click();
        await native.getByRole("menuitem", { name: item, exact: true }).waitFor();
        assert.equal(await native.locator(".tot-mini-chat").count(), 0);
        assert.ok(await draftEditor!.evaluate((node) => node.isConnected), trigger);
        if (trigger === "Screenshot options") {
          const indicator = await native.getByRole("menuitem", { name: item, exact: true }).evaluate((element) => {
            element.focus();
            return getComputedStyle(element).boxShadow;
          });
          assert.equal(indicator, "none", "the camera menu uses its row highlight instead of an outline");
          await native.getByRole("menuitem", { name: item, exact: true }).click();
          await guestChat.getByRole("img", { name: /^preview-example\.test-/ }).waitFor();
        } else await native.keyboard.press("Escape");
        await native.getByRole("menuitem", { name: item, exact: true }).waitFor({ state: "hidden" });
      }
      const cameraButton = native.getByRole("button", { name: "Screenshot options", exact: true });
      const cameraIcon = await cameraButton.locator("svg").innerHTML();
      await native.evaluate(() => {
        navigator.clipboard.write = async ([item]) => {
          await item.getType("image/png");
        };
      });
      await cameraButton.click();
      await native.getByRole("menuitem", { name: "Copy image", exact: true }).click();
      await native.getByText("Screenshot copied", { exact: true }).waitFor({ state: "attached" });
      assert.notEqual(await cameraButton.locator("svg").innerHTML(), cameraIcon);
      await native.locator('button[aria-label="Screenshot options"][title="Screenshot options"]').waitFor();
      assert.equal(await cameraButton.locator("svg").innerHTML(), cameraIcon);
      console.log("PASS: the screenshot checkmark returns to the camera after copying");
      await native
        .getByRole("button", { name: "Annotate elements, regions, and drawings", exact: true })
        .click();
      assert.ok(await draftEditor!.evaluate((node) => node.isConnected));
      assert.deepEqual(await native.evaluate(placements), beforeToolbar);
      assert.equal(await guestEditor.inputValue(), "Draft while using browser controls");
      await guestChat.getByRole("button", { name: /^Remove preview-example\.test-/ }).click();
      console.log("PASS: browser, add, screenshot and annotation controls retain floating chat ownership");
      await native.evaluate(() => {
        const dialog = document.createElement("div");
        dialog.id = "fixture-overlapping-dialog";
        dialog.setAttribute("role", "dialog");
        dialog.setAttribute("aria-modal", "true");
        document.body.append(dialog);
      });
      await guestEditor.waitFor({ state: "detached" });
      await native.locator(".tot-mini-chat [data-tot-composer-editor]").waitFor();
      await native.locator("#fixture-overlapping-dialog").evaluate((dialog) => dialog.remove());
      await guestEditor.waitFor();
      assert.equal(await guestEditor.inputValue(), "Draft while using browser controls");
      console.log("PASS: a modal can cover the floating chat without losing the draft");
      await guest.goto(`${url}?tot-composer-overlay=1&directFixture=1`);
      await guestEditor.waitFor();
      const expanded = (await guestChat.boundingBox())!;
      await guestChat.getByRole("button", { name: "Minimize mini chat" }).click();
      await guestChat.getByRole("button", { name: "Expand mini chat" }).waitFor();
      await guestEditor.fill("");
      await guest.waitForFunction((bottom) => {
        const chat = document.querySelector(".tot-mini-chat[data-minimized]");
        return chat && Math.abs(chat.getBoundingClientRect().bottom - bottom) <= 2;
      }, expanded.y + expanded.height);
      const editor = await guestEditor.elementHandle();
      const panel = (await guestChat.boundingBox())!;
      await guestEditor.press("/");
      const commands = guest.getByRole("listbox", { name: "Commands" });
      await commands.waitFor();
      assert.equal(await guestChat.locator('[aria-label="Commands"]').count(), 0);
      assert.deepEqual(await guestChat.boundingBox(), panel);
      assert.ok((await commands.boundingBox())!.y < panel.y);
      assert.ok(await editor!.evaluate((node) => node.isConnected && node === document.activeElement));
      await guestEditor.press("Escape");
      await commands.waitFor({ state: "hidden" });
      assert.deepEqual(await guestChat.boundingBox(), panel);
      console.log("PASS: the slash menu opens above compact mini chat without moving its composer");
      await context.close();
      break miniChatChecks;
    }
    await atLatest(guest);
    await readHistory(guest, guest.getByRole("region", { name: "Mini chat" }));
    await guestEditor.fill("Draft from the native overlay");
    await native.evaluate(() =>
      window.dispatchEvent(new CustomEvent("tot-compose", { detail: "Discuss the release" })),
    );
    await guest.waitForFunction(
      () =>
        document.querySelector<HTMLTextAreaElement>("[data-mini-chat-input] textarea")?.value ===
        "Draft from the native overlay Discuss the release",
    );
    assert.ok(await addressBar.isVisible(), "a contextual prompt keeps the native browser tab open");
    await guestEditor.fill("Draft from the native overlay");
    await native.keyboard.press("Control+m");
    await guestEditor.waitFor({ state: "detached" });
    await native.keyboard.press("Control+m");
    await guestEditor.waitFor();
    await atLatest(guest);
    assert.equal(await guestEditor.inputValue(), "Draft from the native overlay");
    assert.equal(await stage.getAttribute("data-original-stage"), "");
    assert.ok((await native.evaluate(placements)).includes(true), "the native overlay was revealed");
    const card = guestChat.getByRole("button", { name: /Working in Fixture project/i });
    const placementsBeforeCard = await native.evaluate(placements);
    const latestBeforeCard = await stagedMessage.elementHandle();
    const editorBeforeCard = await guestEditor.elementHandle();
    await card.click();
    const threadList = guestChat
      .locator("[data-slot=popover-content]")
      .filter({ hasText: "1 thread" });
    await threadList.waitFor();
    await threadList.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.deepEqual(
      await native.evaluate(placements),
      placementsBeforeCard,
      "activity list stays inside the guest without touching native window bounds",
    );
    assert.ok(
      await latestBeforeCard!.evaluate((node) => node.isConnected),
      "the message remains mounted",
    );
    assert.ok(
      await editorBeforeCard!.evaluate((node) => node.isConnected),
      "the draft editor remains mounted",
    );
    await atLatest(guest);
    console.log(
      "PASS: opening a project card keeps the transcript, editor and native window in place",
    );
    await guest.keyboard.press("Escape");
    await threadList.waitFor({ state: "hidden" });
    const checkPicker = async (name: RegExp) => {
      const before = await native.evaluate(placements);
      const editor = await guestEditor.elementHandle();
      await guestChat.getByRole("button", { name }).click();
      const popup = guestChat.locator("[data-slot=popover-content]");
      await popup.waitFor();
      const bounds = (await popup.boundingBox())!;
      const panelBounds = (await guestChat.boundingBox())!;
      assert.ok(bounds.width <= panelBounds.width && bounds.height <= panelBounds.height);
      await guest.keyboard.press("Escape");
      await popup.waitFor({ state: "hidden" });
      assert.deepEqual(await native.evaluate(placements), before);
      assert.ok(await editor!.evaluate((node) => node.isConnected));
    };
    await checkPicker(/Model that leads Tot/);
    for (const name of ["Restore beside the conversation", "Hide work area"]) {
      const button = native.getByRole("button", { name });
      await button.hover();
      assert.ok(await button.getAttribute("title"));
    }
    assert.deepEqual(await native.evaluate(placements), placementsBeforeCard);
    assert.ok(await editorBeforeCard!.evaluate((node) => node.isConnected));
    assert.ok(await latestBeforeCard!.evaluate((node) => node.isConnected));
    console.log("PASS: model picker and toolbar hovers preserve mini chat and the native preview");
    await checkPinnedComposer(guest, guestChat);
    const guestExpanded = (await guestChat.boundingBox())!;
    await guestChat.getByRole("button", { name: "Minimize mini chat" }).click();
    await guestChat.getByRole("button", { name: "Expand mini chat" }).waitFor();
    await guest.waitForFunction((bottom) => {
      const compact = document.querySelector(".tot-mini-chat[data-minimized]");
      return compact && Math.abs(compact.getBoundingClientRect().bottom - bottom) <= 2;
    }, guestExpanded.y + guestExpanded.height);
    await checkCompactAttachment(guest, guestChat);
    const heldId = await native.getByRole("tab", { selected: true }).getAttribute("id");
    const heldTab = native.locator(`[id="${heldId}"]`);
    await native.getByRole("button", { name: "Take over", exact: true }).click();
    await native.getByRole("button", { name: "Hand back", exact: true }).click();
    await native.getByRole("button", { name: "Open my own tab", exact: true }).click();
    await native.getByRole("tab", { name: "My copy", selected: true }).waitFor();
    assert.equal(
      await addressBar.inputValue(),
      "https://search.brave.com/search?q=fixture%20toolbar%20search",
    );
    assert.match((await heldTab.getAttribute("title")) ?? "", /Controlled by/);
    assert.doesNotMatch(
      (await native.getByRole("tab", { selected: true }).getAttribute("title")) ?? "",
      /Controlled by|Opened by/,
    );
    await heldTab
      .locator("..")
      .getByRole("button", { name: /^Close / })
      .click();
    await heldTab.waitFor({ state: "detached" });
    console.log("PASS: a Tot-controlled tab can be closed alongside the user's tab");
    await guestChat.getByRole("button", { name: "Expand mini chat" }).click();
    await guest.goto(`${url}?tot-composer-overlay=1&directFixture=1`);
    await guestChat.getByRole("button", { name: /Saved prompts/ }).waitFor();
    await checkPicker(/Saved prompts/);
    console.log("PASS: saved prompts stay in the direct chat guest above the native preview");
    await context.close();

    console.log(
      "PASS: native mini chat loads hidden, retains its transcript and mounts one draft writer on demand",
    );
  }
  if (!miniChatOnly && !focusedWorkbench)
    console.log(
      process.env.TOT_PANE_BASELINE === "1"
        ? "BASELINE recorded without acceptance assertions"
        : "PASS: inset/background/radii, Mac native row and clearance, browser bounds, projects/tabs, pointer/keyboard resize, expand/restore and phone in both themes",
    );
} finally {
  await browser.close();
  await server.close();
}
