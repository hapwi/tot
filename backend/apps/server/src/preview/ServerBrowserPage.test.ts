// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import {
  chromium,
  errors,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Page,
} from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { presentAsChrome } from "./ServerBrowserContexts.ts";
import * as ServerBrowserPage from "./ServerBrowserPage.ts";

describe("server browser element refs", () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let cdp: CDPSession;

  beforeAll(async () => {
    // Use Playwright's bundled Chromium when installed, otherwise a system Chromium.
    const bundled = chromium.executablePath();
    const system = ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find(
      (path) => NodeFS.existsSync(path),
    );
    browser = await chromium.launch({
      headless: true,
      ...(!NodeFS.existsSync(bundled) && system ? { executablePath: system } : {}),
    });
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    context = await browser.newContext();
    page = await context.newPage();
    cdp = await context.newCDPSession(page);
  });
  afterEach(async () => {
    await context.close();
  });

  const takeSnapshot = (captureImage = false, confirm?: string[]) =>
    ServerBrowserPage.snapshot({
      page,
      cdp,
      renderScale: 1,
      consoleEntries: [],
      networkEntries: [],
      actionTimeline: [],
      captureImage,
      confirm,
    });
  const locators = (tree: unknown) => {
    expect(typeof tree).toBe("string");
    return Array.from(
      String(tree).matchAll(/\[ref=([^\]]+)\]/g),
      (match) => `aria-ref=${match[1]}`,
    );
  };
  const buttonLocator = (tree: unknown, name: string) => {
    const line = String(tree)
      .split("\n")
      .find((line) => line.includes(`button "${name}"`));
    const locator = locators(line)[0];
    expect(locator).toBeDefined();
    return locator!;
  };
  const repeatedRows = `<ul>${Array.from({ length: 5 }, (_, i) => `<li>row ${i + 1}<button data-testid="delete-row" onclick="this.parentElement.remove()">delete</button></li>`).join("")}</ul>`;

  it("measures responsive viewport and horizontal overflow from the same text-only observation", async () => {
    await page.setContent('<!doctype html><style>body { margin: 0 }</style><main style="width: 415px">Bookings</main>');
    await page.setViewportSize({ width: 390, height: 844 });
    const narrow = await takeSnapshot();
    expect(narrow.layoutViewport).toMatchObject({ widthCssPx: 390, heightCssPx: 844, horizontalOverflowCssPx: 25 });
    expect(narrow.screenshot.data).toBeUndefined();
    await page.setViewportSize({ width: 1280, height: 800 });
    const desktop = await takeSnapshot();
    expect(desktop.layoutViewport).toMatchObject({ widthCssPx: 1280, heightCssPx: 800, horizontalOverflowCssPx: 0 });
  });

  it("returns masked page text when the accessibility tree times out", async () => {
    await page.setContent(`<h1>AI UI Helpers</h1><button>Next</button>
      <input type="password" value="protected-test-value"><p>protected-test-value</p>`);
    const ref = buttonLocator((await takeSnapshot()).accessibilityTree, "Next");
    const aria = vi.spyOn(page, "ariaSnapshot").mockRejectedValueOnce(new errors.TimeoutError());
    const snapshot = await takeSnapshot(false, ["AI UI Helpers"]);
    expect(aria).toHaveBeenCalledTimes(1);
    expect(snapshot.accessibilityTree).toBeNull();
    expect(snapshot.visibleText).toContain("AI UI Helpers");
    expect(snapshot.visibleText).not.toContain("protected-test-value");
    expect(snapshot.confirmations).toEqual([
      { term: "AI UI Helpers", visibleText: "found", accessibilityTree: "not-scanned", unreadFrames: "none" },
    ]);
    await expect(ServerBrowserPage.click(page, { locator: ref })).rejects.toThrow(/snapshot/i);
    expect((await takeSnapshot()).accessibilityTree).toContain('button "Next"');
  });

  it("reports a blocking dialog and inspects it without clicking the page behind it", async () => {
    await page.setContent(`<button id="lineup" onclick="window.clicked=true">Edit lineup</button>
      <dialog id="modal"><p>Confirm changes</p><button>Cancel</button></dialog>
      <script>document.querySelector('#modal').showModal()</script>`);
    const cause = await ServerBrowserPage.click(page, { locator: "#lineup", timeoutMs: 300 }).catch(
      (error: unknown) => error,
    );
    const failure = ServerBrowserPage.toOperationError(cause);
    expect(failure.tag).toBe("PreviewAutomationTimeoutError");
    expect(failure.message).toContain("intercepts pointer events");
    const snapshot = await takeSnapshot(true);
    expect(snapshot.accessibilityTree).toContain("dialog");
    expect(snapshot.accessibilityTree).toContain("Cancel");
    expect(snapshot.screenshot.data?.length).toBeGreaterThan(0);
    expect(await page.evaluate("Boolean(window.clicked)")).toBe(false);
    await ServerBrowserPage.click(page, {
      locator: buttonLocator(snapshot.accessibilityTree, "Cancel"),
      timeoutMs: 1_000,
    });
    expect(await page.evaluate("Boolean(window.clicked)")).toBe(false);
  });

  it("clicks the fifth repeated delete control without touching row one", async () => {
    await page.setContent(repeatedRows);
    const result = await takeSnapshot();
    const buttons = String(result.accessibilityTree)
      .split("\n")
      .filter((line) => line.includes('button "delete"'));
    expect(buttons).toHaveLength(5);
    await ServerBrowserPage.click(page, { locator: locators(buttons[4])[0]!, timeoutMs: 1_000 });
    expect(await page.locator("li").allTextContents()).toEqual([
      "row 1delete",
      "row 2delete",
      "row 3delete",
      "row 4delete",
    ]);
  });

  it("returns from a click once it opens a dialog", async () => {
    await page.setContent(
      `<button onclick="document.body.dataset.answer = String(confirm('sure?'))">Confirm</button>`,
    );
    const dialog = new Promise<import("playwright-core").Dialog>((resolve) =>
      page.once("dialog", resolve),
    );
    await ServerBrowserPage.click(page, {
      locator: buttonLocator((await takeSnapshot()).accessibilityTree, "Confirm"),
      timeoutMs: 1_000,
    });
    await (await dialog).accept();
    await expect.poll(() => page.locator("body").getAttribute("data-answer")).toBe("true");
  });

  it("rejects ambiguous CSS controls without clicking any row", async () => {
    await page.setContent(repeatedRows);
    await expect(
      ServerBrowserPage.click(page, {
        selector: 'button[data-testid="delete-row"]',
        timeoutMs: 1_000,
      }),
    ).rejects.toThrow(/strict mode violation/);
    expect(await page.locator("li").count()).toBe(5);
  });

  it("does not retarget a removed ref to a replacement node", async () => {
    await page.setContent("<button onclick=\"this.textContent='clicked'\">original</button>");
    const locator = buttonLocator((await takeSnapshot()).accessibilityTree, "original");
    await page.setContent("<button onclick=\"this.textContent='clicked'\">replacement</button>");
    await expect(ServerBrowserPage.click(page, { locator, timeoutMs: 100 })).rejects.toThrow();
    expect(await page.locator("button").textContent()).toBe("replacement");
  });

  it("targets iframe input refs and preserves the parent form", async () => {
    await page.setContent(
      '<input aria-label="parent"><iframe srcdoc="<input aria-label=child>"></iframe>',
    );
    await page.frameLocator("iframe").getByRole("textbox").waitFor();
    const result = await takeSnapshot();
    const line = String(result.accessibilityTree)
      .split("\n")
      .find((line) => line.includes('textbox "child"'));
    const locator = locators(line)[0]!;
    await ServerBrowserPage.type(page, { locator, text: "inside iframe", clear: true });
    expect(await page.frameLocator("iframe").getByRole("textbox").inputValue()).toBe(
      "inside iframe",
    );
    expect(await page.getByRole("textbox", { name: "parent" }).inputValue()).toBe("");
  });

  it("shows dotted fields as dots wherever their value appears, keeping text values and refs", async () => {
    await page.setContent(`
      <table><tr><td>password:</td><td><input id="pw" type="password" aria-label="Password"></td></tr></table>
      <input aria-label="Username" value="maria">
      <input type="password" aria-label='saved" [ref=e2]: x' placeholder="hint" value="saved-pass">
      <input type="password" role="combobox" aria-label="Code" value="role-pass">
      <input aria-label="PIN" style="-webkit-text-security: disc" value="styled-pass">
      <div contenteditable style="-webkit-text-security: disc">editable-pass</div>
      <iframe srcdoc="<input type=password aria-label=child value=frame-pass>"></iframe>
      <iframe id="blank" src="javascript:false"></iframe>
      <p>Order styled-pass-2</p>
      <script>
        // A frame that never commits a document, filled by its parent.
        blank.contentDocument.body.innerHTML = "<input type=password aria-label=blank value=blank-pass>";
        // Page script can't change the value the snapshot sees.
        Object.defineProperty(HTMLInputElement.prototype, "value", { get: () => "" });
      </script>`);
    await page.frameLocator("iframe[srcdoc]").getByRole("textbox").waitFor();
    await ServerBrowserPage.type(page, { locator: "#pw", text: "typed-pass" });
    const result = await takeSnapshot();
    const tree = String(result.accessibilityTree);
    expect(tree).toContain('textbox "blank"');
    expect(tree).not.toMatch(
      /typed-pass|saved-pass|role-pass|styled-pass|editable-pass|frame-pass|blank-pass/,
    );
    expect(result.visibleText).not.toContain("editable-pass");
    // Page text masks the same values, so it can't be compared against the tree.
    expect(result.visibleText).toContain("Order ••••••••-2");
    expect(tree).toMatch(/row "password: •+"/);
    expect(tree).toMatch(/textbox "Username" [^\n]*: maria$/m);
    const line = tree.split("\n").find((line) => line.includes('textbox "Password"'));
    expect(line).toMatch(/: •+$/);
    await ServerBrowserPage.type(page, { locator: locators(line)[0]!, text: "next", clear: true });
    expect(await page.locator("#pw").inputValue()).toBe("next");
  });

  it("masks dotted values in page text next to punctuation, with odd spaces, and at the cut", async () => {
    await page.setContent(`
      <input type="password" aria-label="PIN" value="123">
      <input type="password" aria-label="Phrase" value="open&nbsp;sesame">
      <p>PIN: 123. Code (123) id 1234</p>
      <p>open&nbsp;sesame</p>`);
    const text = (await takeSnapshot()).visibleText;
    expect(text).toContain("PIN: ••••••••. Code (••••••••) id 1234");
    expect(text).not.toMatch(/open|sesame/);
    await page.setContent(`
      <p>${"x".repeat(19_995)}long-secret</p>
      <input type="password" aria-label="Long" value="long-secret">`);
    const cut = (await takeSnapshot()).visibleText;
    expect(cut.length).toBe(20_000);
    // Masked before the cut, so no prefix of the value is left.
    expect(cut.slice(-8)).toBe("xxx•••••");
  });

  it("rejects refs from another tab", async () => {
    await page.setContent("<button>same label</button>");
    const locator = buttonLocator((await takeSnapshot()).accessibilityTree, "same label");
    const other = await context.newPage();
    await other.setContent("<button>same label</button>");
    await expect(ServerBrowserPage.click(other, { locator })).rejects.toThrow(/another tab/);
  });

  it("revokes refs on takeover and issues usable refs in the next snapshot", async () => {
    await page.setContent("<button onclick=\"this.textContent='clicked'\">continue</button>");
    const locator = buttonLocator((await takeSnapshot()).accessibilityTree, "continue");
    ServerBrowserPage.invalidateRefs(page);
    await expect(ServerBrowserPage.click(page, { locator })).rejects.toThrow(/stale/);
    const fresh = buttonLocator((await takeSnapshot()).accessibilityTree, "continue");
    await ServerBrowserPage.click(page, { locator: fresh });
    expect(await page.locator("button").textContent()).toBe("clicked");
  });

  it("revokes refs after navigation even when labels are identical", async () => {
    await page.goto("data:text/html,<button>continue</button>");
    const locator = buttonLocator((await takeSnapshot()).accessibilityTree, "continue");
    await page.goto("data:text/html,<button>continue</button><p>new document</p>");
    await expect(ServerBrowserPage.click(page, { locator })).rejects.toThrow(/stale/);
  });

  it("only accepts refs from the most recent snapshot", async () => {
    await page.setContent("<button>continue</button>");
    const locator = buttonLocator((await takeSnapshot()).accessibilityTree, "continue");
    await takeSnapshot();
    await expect(ServerBrowserPage.click(page, { locator })).rejects.toThrow(/stale/);
  });

  it.each(["aria-ref=e1", " aria-ref=e1", "css=body >> aria-ref=e1"])(
    "does not allow native refs to bypass generation validation (%s)",
    async (locator) => {
      await page.setContent("<button>continue</button>");
      await takeSnapshot();
      await expect(ServerBrowserPage.click(page, { locator })).rejects.toThrow(/stale/);
    },
  );

  it("preserves CSS selectors containing an aria-ref attribute", async () => {
    await page.setContent(
      '<button aria-ref="save" onclick="this.textContent=\'saved\'">save</button>',
    );
    await ServerBrowserPage.click(page, { selector: 'button[aria-ref="save"]' });
    expect(await page.locator("button").textContent()).toBe("saved");
  });

  it("preserves quoted attribute values containing ref engine text", async () => {
    await page.setContent(
      '<button data-example=" >> aria-ref=e1" onclick="this.textContent=\'saved\'">save</button>',
    );
    await ServerBrowserPage.click(page, { selector: 'button[data-example=" >> aria-ref=e1"]' });
    expect(await page.locator("button").textContent()).toBe("saved");
  });

  it("right-clicks, double-clicks, hovers, selects, and drags like a pointer user", async () => {
    await page.setContent(`
      <style>#menu { position: absolute; display: none } #hover:hover + #menu { display: block }</style>
      <button id="target">target</button>
      <div id="hover">hover me</div><div id="menu">menu item</div>
      <select id="size"><option value="s">Small</option><option value="l">Large</option></select>
      <div id="card" draggable="true">card</div><div id="lane" style="height:40px">lane</div>
      <p id="log"></p>
      <script>
        const log = (text) => (document.getElementById("log").textContent += text + ";");
        const target = document.getElementById("target");
        target.addEventListener("contextmenu", (event) => { event.preventDefault(); log("context"); });
        target.addEventListener("dblclick", () => log("dblclick"));
        document.getElementById("card").addEventListener("dragstart", (event) =>
          event.dataTransfer.setData("text/plain", "card"),
        );
        for (const type of ["dragenter", "dragover"])
          document.getElementById("lane").addEventListener(type, (event) => event.preventDefault());
        document.getElementById("lane").addEventListener("drop", () => log("drop"));
      </script>`);
    await ServerBrowserPage.click(page, { locator: "#target", button: "right" });
    await ServerBrowserPage.click(page, { locator: "#target", clickCount: 2 });
    await ServerBrowserPage.hover(page, { locator: "#hover" });
    expect(await page.isVisible("#menu")).toBe(true);
    expect(await ServerBrowserPage.select(page, { locator: "#size", values: ["Large"] })).toEqual({
      selected: ["l"],
    });
    await ServerBrowserPage.drag(page, { source: "#card", target: "#lane" });
    expect(await page.textContent("#log")).toBe("context;dblclick;drop;");
    await expect(
      ServerBrowserPage.select(page, { locator: "#target", values: ["s"] }),
    ).rejects.toMatchObject({ tag: "PreviewAutomationTargetNotEditableError" });
  });

  it("shows the agent's pointer at the target and confirms the click after it happens", async () => {
    await page.setContent(`
      <button id="go" style="position:absolute;left:100px;top:40px;width:80px;height:20px">go</button>
      <div id="tip" style="position:absolute;left:300px;top:40px;width:60px;height:20px">tip</div>
      <div id="card" draggable="true" style="position:absolute;left:20px;top:120px;width:40px;height:40px">card</div>
      <div id="lane" style="position:absolute;left:220px;top:120px;width:100px;height:40px">lane</div>
      <script>
        window.seen = [];
        go.onclick = () => seen.push("click");
        tip.onmouseenter = () => seen.push("hover");
        card.ondragstart = (event) => event.dataTransfer.setData("text/plain", "card");
        lane.ondragover = (event) => event.preventDefault();
        lane.ondrop = () => seen.push("drop");
      </script>`);
    const shown: Array<string> = [];
    const pointer: ServerBrowserPage.PointerReporter = async ({ x, y }, phase) => {
      const seen = await page.evaluate("window.seen.length");
      shown.push(`${phase}@${Math.round(x)},${Math.round(y)} after ${seen}`);
    };
    await ServerBrowserPage.click(page, { locator: "#go" }, pointer);
    await ServerBrowserPage.hover(page, { locator: "#tip" }, pointer);
    await ServerBrowserPage.drag(page, { source: "#card", target: "#lane" }, pointer);
    expect(shown).toEqual([
      "move@140,50 after 0",
      "click@140,50 after 1",
      "move@330,50 after 1",
      "move@40,140 after 2",
      "move@270,140 after 2",
    ]);
    expect(await page.evaluate("window.seen")).toEqual(["click", "hover", "drop"]);
  });

  it("scrolls nested panes with real wheel input at a locator or screenshot point", async () => {
    await page.setContent(`<div id="pane" style="width:280px;height:170px;overflow:auto">
      <div style="height:1800px">Nested scroll pane</div></div><div style="height:2000px"></div>
      <script>window.wheels = []; pane.addEventListener('wheel', e => wheels.push(e.isTrusted));</script>`);
    await ServerBrowserPage.scroll(page, { locator: "#pane", deltaY: 340 });
    expect(await page.locator("#pane").evaluate((pane) => pane.scrollTop)).toBe(340);
    await ServerBrowserPage.scroll(page, { x: 100, y: 90, deltaY: -170 });
    expect(await page.locator("#pane").evaluate((pane) => pane.scrollTop)).toBe(170);
    expect(await page.evaluate("window.wheels")).toEqual([true, true]);
    expect(await page.evaluate("window.scrollY")).toBe(0);
    await ServerBrowserPage.scroll(page, { deltaY: 225 });
    expect((await takeSnapshot()).layoutViewport).toMatchObject({ scrollXCssPx: 0, scrollYCssPx: 225 });
  });

  it("waits for wheel scrolling inside an embedded pane before inspecting and clicking its new control", async () => {
    await page.setContent(`<iframe title="Feed" style="width:400px;height:260px;border:0"></iframe>`);
    const frame = page.frames()[1]!;
    await frame.setContent(`<main aria-label="Results" style="height:200px;overflow:auto">
      <div style="height:750px"></div></main>
      <script>
        const pane = document.querySelector('main');
        pane.addEventListener('wheel', (event) => {
          if (!event.isTrusted) return;
          event.preventDefault();
          let step = 0;
          const timer = setInterval(() => {
            pane.scrollTop += 60;
            if (++step < 6) return;
            clearInterval(timer);
            pane.firstElementChild.style.height = '510px';
            const button = document.createElement('button');
            button.textContent = 'Open result';
            button.onclick = () => { button.textContent = 'Opened result'; };
            pane.append(button);
          }, 32);
        }, { passive: false, once: true });
      </script>`);
    const feed = (await takeSnapshot()).accessibilityTree;
    const results = String(feed).split("\n").find((line) => line.includes('main "Results"'));
    const pane = locators(results ?? "")[0];
    expect(pane).toBeDefined();
    await ServerBrowserPage.scroll(page, { locator: pane!, deltaY: 360 });
    const scrolled = await takeSnapshot();
    expect(scrolled.layoutViewport?.scrollYCssPx).toBe(0);
    expect(await frame.locator("main").evaluate((pane) => pane.scrollTop)).toBeGreaterThan(300);
    expect(scrolled.accessibilityTree).toContain('button "Open result"');
    await ServerBrowserPage.click(page, { locator: buttonLocator(scrolled.accessibilityTree, "Open result") });
    expect(await frame.getByRole("button").textContent()).toBe("Opened result");
  });

  it("rejects points outside the CSS viewport without sending pointer input", async () => {
    await page.setViewportSize({ width: 400, height: 300 });
    const dispatch = vi.spyOn(page.mouse, "click");
    const wheel = vi.spyOn(page.mouse, "wheel");
    const point = { x: 550, y: 80 };
    await expect(ServerBrowserPage.click(page, point)).rejects.toThrow(/400 × 300 CSS pixel viewport/);
    await expect(ServerBrowserPage.scroll(page, { ...point, deltaY: 100 })).rejects.toThrow(/not raw screenshot pixels/);
    expect(dispatch).not.toHaveBeenCalled();
    expect(wheel).not.toHaveBeenCalled();
    await page.setContent(`<button style="position:absolute;left:30px;top:30px" onclick="this.textContent='Opened'">Open</button>`);
    await ServerBrowserPage.click(page, { x: 50, y: 40 });
    expect(await page.getByRole("button").textContent()).toBe("Opened");
  });

  it("presents a headless page as Chrome, with client hints that agree", async () => {
    await presentAsChrome(cdp, { platform: "linux", arch: "x64" });
    // userAgentData exists only in secure contexts; https comes from a route.
    let secChUa: string | undefined;
    await page.route("https://example.test/", (route) => {
      secChUa = route.request().headers()["sec-ch-ua"];
      return route.fulfill({ contentType: "text/html", body: "<p>hi</p>" });
    });
    await page.goto("https://example.test/");
    const identity = (await page.evaluate(`(async () => ({
      userAgent: navigator.userAgent,
      brands: navigator.userAgentData.brands.map((brand) => brand.brand),
      full: (await navigator.userAgentData.getHighEntropyValues(["fullVersionList"]))
        .fullVersionList.map((brand) => brand.brand),
    }))()`)) as { userAgent: string; brands: string[]; full: string[] };
    expect(identity.userAgent).not.toContain("Headless");
    expect(identity.userAgent).toMatch(/ Chrome\/\d+\.0\.0\.0 /);
    expect(identity.brands).toContain("Google Chrome");
    expect([...identity.brands, ...identity.full].join()).not.toContain("Headless");
    expect(secChUa).toContain('"Google Chrome"');
    expect(secChUa).not.toContain("Headless");
  });

  it("stops an evaluation at its deadline so the page answers the next one", async () => {
    await expect(
      ServerBrowserPage.evaluate(cdp, { expression: "for (;;) {}" }, 200),
    ).rejects.toMatchObject({ tag: "PreviewAutomationTimeoutError" });
    expect(await ServerBrowserPage.evaluate(cdp, { expression: "1 + 1" }, 2_000)).toBe(2);
  });
});

describe("server browser drag", () => {
  it("fails the drag, not the server, when it times out while the cursor is still moving", async () => {
    const timedOut = new Error("locator.dragTo: Timeout 30000ms exceeded.");
    const box = { x: 0, y: 0, width: 20, height: 20 };
    const targetBox = Promise.withResolvers<typeof box>();
    const page = {
      viewportSize: () => ({ width: 100, height: 100 }),
      locator: (selector: string) =>
        selector === "#card"
          ? {
              scrollIntoViewIfNeeded: async () => {},
              boundingBox: async () => box,
              dragTo: () => Promise.reject(timedOut),
            }
          : { boundingBox: () => targetBox.promise },
    } as unknown as Page;
    const unobserved: Array<unknown> = [];
    const onUnhandled = (reason: unknown) => unobserved.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      let finished = false;
      const settled = ServerBrowserPage.drag(page, { source: "#card", target: "#lane" }).then(
        () => null,
        (error: unknown) => error,
      );
      void settled.then(() => (finished = true));
      // Two macrotask turns: Node reports a rejection nobody observed after the first.
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(finished).toBe(false);
      targetBox.resolve(box);

      expect(await settled).toBe(timedOut);
      expect(unobserved).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
