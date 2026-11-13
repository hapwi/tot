import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
const { chromium } = createRequire(
  new URL("../../backend/apps/server/package.json", import.meta.url),
)("playwright-core") as typeof import("../../backend/apps/server/node_modules/playwright-core");

const baseline = process.argv.includes("--baseline");
const directory = resolve(".tot/handoffs/question-answer");
await mkdir(directory, { recursive: true });
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  cacheDir: resolve(".tot/question-answer-vite"),
  optimizeDeps: { entries: ["test/fixtures/question-answer-browser.tsx"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "isolated-question-fixture",
      configureServer(vite) {
        vite.middlewares.use("/__question-answer", (_req, res, next) => {
          res.setHeader("content-type", "text/html");
          void vite
            .transformIndexHtml(
              "/__question-answer",
              '<!doctype html><html><body><div id="root"></div><script type="module" src="/test/fixtures/question-answer-browser.tsx"></script></body></html>',
            )
            .then((html) => res.end(html), next);
        });
      },
    },
  ],
  resolve: { alias: { "@": resolve("web/src") } },
  server: { host: "127.0.0.1", port: 5196, strictPort: true, watch: null },
});
await server.listen();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const runs: object[] = [];
const interactions: string[] = [];
try {
  for (let index = 0; index < 5; index++) {
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    let sends = 0;
    const release = Promise.withResolvers<void>();
    await page.route("**/api/pending-input/answer", async (route) => {
      sends++;
      assert.deepEqual(route.request().postDataJSON().answers, { answer: "Keep the scope." });
      await release.promise;
      await route.fulfill({ json: { status: "answered", sequence: 42 } });
    });
    await page.goto(`http://127.0.0.1:5196/__question-answer${baseline ? "?baseline" : ""}`);
    await page.getByRole("button", { name: "Send", exact: true }).waitFor();
    await page.evaluate(() => {
      const started = performance.now();
      document.documentElement.dataset.clicked = String(started);
      new MutationObserver(() => {
        const root = document.documentElement;
        if (document.querySelector("button[type=submit]:disabled") && !root.dataset.sending)
          root.dataset.sending = String(performance.now() - started);
        if (!document.querySelector("[data-question-card]") && !root.dataset.hidden)
          root.dataset.hidden = String(performance.now() - started);
      }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      const form = document.querySelector("[data-question-card] form") as HTMLFormElement;
      form.requestSubmit();
      if (!location.search.includes("baseline")) form.requestSubmit();
    });
    await page.getByRole("button", { name: "Sending…", exact: true }).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Sending…", exact: true }).isDisabled(),
      true,
    );
    assert.equal(
      await page.getByText("Answer sent.", { exact: true }).count(),
      0,
      "no success before native receipt",
    );
    await page
      .getByRole("textbox", { name: "Main chat draft" })
      .fill("Unrelated draft stays responsive");
    release.resolve();
    await page.waitForFunction(() => Boolean(document.documentElement.dataset.hidden));
    const timing = await page.evaluate(() => {
      const data = document.documentElement.dataset;
      return {
        sendingMs: Number(data.sending),
        receiptToHideMs:
          Number(data.hidden) - (Number(data.nativeAcknowledged) - Number(data.clicked)),
      };
    });
    if (!baseline) {
      assert.equal(sends, 1, "same-event submits must send once");
      assert.ok(timing.receiptToHideMs < 200, JSON.stringify(timing));
      assert.equal(await page.getByText("Answer sent.", { exact: true }).count(), 1);
    }
    runs.push({ ...timing, sends });
    if (index === 0)
      await page.screenshot({ path: resolve(directory, baseline ? "before.png" : "after.png") });
    await page.close();
  }
  if (!baseline) {
    for (const mode of ["send-error", "resolved", "refresh-error"]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(30000);
      let sends = 0;
      await page.route("**/api/pending-input/answer", async (route) => {
        sends++;
        await route.fulfill(
          mode === "send-error" && sends === 1
            ? { status: 503, json: { error: "Answer not confirmed. Your draft is kept." } }
            : { json: { status: mode === "resolved" ? "resolved" : "answered", sequence: 42 } },
        );
      });
      await page.goto(`http://127.0.0.1:5196/__question-answer?${mode}`);
      if (mode === "send-error")
        await page.getByRole("textbox", { name: "Your answer" }).fill("Edited answer to retry.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      if (mode === "send-error") {
        await page.getByRole("alert").waitFor();
        assert.equal(
          await page.getByRole("textbox", { name: "Your answer" }).inputValue(),
          "Edited answer to retry.",
        );
        await page.getByRole("button", { name: "Retry", exact: true }).click();
      }
      await page.locator("[data-question-card]").waitFor({ state: "detached" });
      if (mode === "refresh-error") {
        await page
          .getByText("Answer sent. Could not refresh other questions.", { exact: true })
          .waitFor();
        await page.waitForTimeout(3200);
        assert.equal(await page.getByRole("button", { name: "Dismiss answer status" }).count(), 1);
      }
      assert.equal(sends, mode === "send-error" ? 2 : 1);
      interactions.push(mode);
      await page.close();
    }
  }
  if (!baseline) {
    for (const mode of [
      "mouse",
      "keyboard",
      "number-key",
      "other",
      "multi",
      "flow",
      "choice-retry",
    ]) {
      console.log(`Question interaction ${mode}`);
      const page = await browser.newPage();
      page.setDefaultTimeout(30000);
      const payloads: unknown[] = [];
      const gate = Promise.withResolvers<void>();
      await page.route("**/api/pending-input/answer", async (route) => {
        payloads.push(route.request().postDataJSON().answers);
        await gate.promise;
        await route.fulfill(
          mode === "choice-retry" && payloads.length === 1
            ? { status: 503, json: { error: "Delivery unavailable" } }
            : { json: { status: "answered", sequence: 42 } },
        );
      });
      const question = mode === "multi" ? "multi" : mode === "flow" ? "flow" : "single";
      await page.goto(`http://127.0.0.1:5196/__question-answer?question=${question}`);
      await page.locator("[data-question-card]").waitFor();
      if (mode === "multi") {
        await page.getByText("One", { exact: true }).click();
        await page.getByText("Two", { exact: true }).click();
        assert.equal(payloads.length, 0, "multi-select waits for explicit submit");
        await page.getByRole("button", { name: "Send", exact: true }).click();
      } else if (mode === "other") {
        await page.getByRole("textbox", { name: "Type your own answer" }).fill("My own answer");
        await page.getByRole("textbox", { name: "Type your own answer" }).press("Enter");
      } else {
        assert.equal(
          await page.getByRole("button", { name: "Send", exact: true }).count(),
          0,
          "single-select has no separate send button",
        );
        if (mode === "keyboard" || mode === "number-key")
          await page
            .getByRole("radio", { name: "One", exact: true })
            .press(mode === "keyboard" ? "ArrowDown" : "2");
        else if (mode === "flow") {
          await page.getByText("One", { exact: true }).click();
          await page.getByText("And the second?", { exact: true }).waitFor();
          assert.equal(payloads.length, 0, "earlier questions advance without partial delivery");
          await page.getByRole("button", { name: "Back", exact: true }).click();
          await page.getByText("One", { exact: true }).click();
          await page.getByText("And the second?", { exact: true }).waitFor();
          await page.getByText("Two", { exact: true }).click();
        } else {
          await page.getByText("One", { exact: true }).waitFor();
          await page.evaluate(() => {
            const radio = document.querySelector('input[type="radio"]') as HTMLInputElement;
            radio.click();
            radio.click();
          });
        }
      }
      await page.getByText("Sending…", { exact: true }).waitFor();
      assert.equal(await page.locator('[data-question-card][aria-busy="true"]').count(), 1);
      assert.equal(await page.getByText("Answer sent.", { exact: true }).count(), 0);
      await page.getByRole("textbox", { name: "Main chat draft" }).fill("Chat is still usable");
      if (mode === "mouse")
        await page.screenshot({ path: resolve(directory, "choice-sending.png") });
      gate.resolve();
      if (mode === "choice-retry") {
        await page.getByRole("alert").waitFor();
        assert.equal(await page.getByRole("radio", { name: "One", exact: true }).isChecked(), true);
        await page.getByRole("button", { name: "Retry", exact: true }).click();
      }
      await page.getByText("Answer sent.", { exact: true }).waitFor();
      assert.equal(payloads.length, mode === "choice-retry" ? 2 : 1);
      assert.deepEqual(
        payloads[0],
        mode === "multi"
          ? { answer: ["one", "two"] }
          : mode === "flow"
            ? { first: "one", second: "two" }
            : {
                answer:
                  mode === "other"
                    ? "My own answer"
                    : mode === "keyboard" || mode === "number-key"
                      ? "two"
                      : "one",
              },
      );
      if (mode === "choice-retry") assert.deepEqual(payloads[1], payloads[0]);
      interactions.push(mode);
      await page.close();
    }
  }
  if (!baseline) {
    for (const mode of [
      "expires",
      "repeat",
      "stale-refresh",
      "late-refresh-error",
      "dismiss-late-refresh-error",
      "unconfirmed",
      "resolved-warning",
      "unmount",
    ]) {
      const page = await browser.newPage();
      await page.clock.install();
      let sends = 0;
      await page.route("**/api/pending-input/answer", async (route) => {
        sends++;
        await route.fulfill({
          json: {
            status:
              mode === "unconfirmed"
                ? "unconfirmed"
                : mode === "resolved-warning"
                  ? "resolved"
                  : "answered",
          },
        });
      });
      await page.goto(`http://127.0.0.1:5196/__question-answer?${mode}`);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      if (mode === "unconfirmed") {
        await page.getByRole("alert").waitFor();
        await page.clock.runFor(5000);
        assert.equal(
          await page.getByRole("alert").textContent(),
          "Answer not confirmed. Your draft is kept.",
        );
        assert.equal(await page.locator("[data-question-card]").count(), 1);
        assert.equal(await page.getByText("Answer sent.", { exact: true }).count(), 0);
      } else if (mode === "resolved-warning") {
        await page
          .getByText(
            "This question has already been resolved. Your draft is saved on this device.",
            { exact: true },
          )
          .waitFor();
        await page.clock.runFor(5000);
        assert.equal(await page.getByRole("button", { name: "Dismiss answer status" }).count(), 1);
      } else {
        await page.getByText("Answer sent.", { exact: true }).waitFor();
        if (mode === "repeat" || mode === "stale-refresh") {
          await page.clock.runFor(mode === "repeat" ? 2500 : 100);
          await page.getByRole("button", { name: "Send", exact: true }).click();
          await page.locator("[data-question-card]").waitFor({ state: "detached" });
          await page.clock.runFor(mode === "repeat" ? 600 : 1600);
          assert.equal(
            await page.getByText("Answer sent.", { exact: true }).count(),
            1,
            "new answer owns its own full confirmation lifecycle",
          );
          assert.equal(
            await page
              .getByText("Answer sent. Could not refresh other questions.", { exact: true })
              .count(),
            0,
            "old refresh cannot replace newer confirmation",
          );
          await page.clock.runFor(3000);
          assert.equal(sends, 2);
        } else if (mode === "dismiss-late-refresh-error") {
          await page.getByRole("button", { name: "Dismiss answer status" }).click();
          await page.clock.runFor(5000);
          assert.equal(
            await page.getByRole("button", { name: "Dismiss answer status" }).count(),
            0,
            "dismissal also owns late refresh results",
          );
        } else if (mode === "late-refresh-error") {
          await page.clock.runFor(3100);
          assert.equal(await page.getByText("Answer sent.", { exact: true }).count(), 0);
          await page.clock.runFor(1500);
          await page
            .getByText("Answer sent. Could not refresh other questions.", { exact: true })
            .waitFor();
          await page.clock.runFor(5000);
          assert.equal(
            await page.getByRole("button", { name: "Dismiss answer status" }).count(),
            1,
            "late warning persists after success expires",
          );
        } else if (mode === "unmount") {
          await page.getByRole("button", { name: "Toggle panel" }).click();
          await page.clock.runFor(5000);
          await page.getByRole("button", { name: "Toggle panel" }).click();
          assert.equal(
            await page.getByRole("region", { name: "Questions from your work" }).count(),
            0,
          );
        } else {
          await page.clock.runFor(3100);
        }
        assert.equal(await page.getByText("Answer sent.", { exact: true }).count(), 0);
        if (mode !== "late-refresh-error")
          assert.equal(
            await page.getByRole("region", { name: "Questions from your work" }).count(),
            0,
            "empty success panel disappears",
          );
      }
      interactions.push(mode);
      await page.close();
    }
  }
  if (!baseline) {
    for (const viewport of [
      { width: 1100, height: 800 },
      { width: 390, height: 660 },
    ]) {
      const page = await browser.newPage({ viewport });
      await page.goto("http://127.0.0.1:5196/__question-answer?question=multi");
      const card = page.locator("[data-question-card]");
      await card.waitFor();
      await page.getByText("Select all that apply, then send.", { exact: true }).waitFor();
      const bounds = await card.boundingBox();
      assert.ok(bounds && bounds.width <= viewport.width && bounds.height < viewport.height * 0.65);
      for (const row of await page.locator("[data-question-card] label").all()) {
        const box = await row.boundingBox();
        assert.ok(
          box && box.height >= (viewport.width < 768 ? 44 : 36),
          "compact rows retain touch targets",
        );
      }
      await page.screenshot({ path: resolve(directory, `compact-${viewport.width}.png`) });
      await page.getByRole("button", { name: "Minimize question" }).click();
      assert.equal(
        await page.getByText("Which option?", { exact: true }).count(),
        1,
        "collapsed header previews question",
      );
      assert.equal(await page.getByRole("checkbox").count(), 0);
      await page.getByRole("button", { name: "Show question" }).click();
      assert.equal(await page.getByRole("checkbox").count(), 2);
      await page.close();
      interactions.push(`compact-${viewport.width}`);
    }
  }
  await writeFile(
    resolve(directory, baseline ? "baseline.json" : "browser.json"),
    JSON.stringify({ baseline, refreshDelayMs: 500, runs, interactions }, null, 2),
  );
  console.log(JSON.stringify({ baseline, refreshDelayMs: 500, runs, interactions }));
} finally {
  await browser.close();
  await server.close();
}
