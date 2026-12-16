import { resolve } from "node:path";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { Store } from "../src/store.ts";
import { StateFeed, StateProjector } from "../src/state-feed.ts";

const { chromium } = createRequire(
  new URL("../backend/apps/server/package.json", import.meta.url),
)("playwright-core") as typeof import("../backend/apps/server/node_modules/playwright-core");

async function runWebAudit() {
  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    cacheDir: resolve(".tot/state-audit-vite"),
    optimizeDeps: { entries: ["scripts/bench-state-browser.tsx"] },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "state-audit-fixture",
        configureServer(vite) {
          vite.middlewares.use("/__state-audit", (_req, res, next) => {
            res.setHeader("content-type", "text/html");
            void vite
              .transformIndexHtml(
                "/__state-audit",
                '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/scripts/bench-state-browser.tsx"></script></body></html>',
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

  const personasPayload = {
    personas: [
      { id: "designer", name: "Designer", description: "UI polish", icon: null, updatedAt: "2026-06-01T10:00:00Z", working: true },
    ],
    projectBots: [
      { id: "proj-bot-1", name: "Tot", description: "Tot project", projectBot: true, projectId: "proj-1", icon: null, updatedAt: "2026-06-01T10:00:00Z", working: false },
      { id: "proj-bot-2", name: "Rune", description: "Rune project", projectBot: true, projectId: "proj-2", icon: null, updatedAt: "2026-06-01T10:00:00Z", working: false },
    ],
  };

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.clear());
    await page.route("**/api/**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/act-as") return route.fulfill({ json: personasPayload });
      if (url.pathname === "/api/agent/native-control") return route.fulfill({ json: { status: "running" } });
      return route.fulfill({ json: {} });
    });

    await page.goto("http://127.0.0.1:5197/__state-audit");
    await page.getByRole("textbox", { name: "Message" }).waitFor({ timeout: 20000 });
    await page.waitForTimeout(600);

    const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // Scenario A: 50 streamed assistant tokens on main chat (1 per RAF to simulate real 60fps streaming)
    await page.evaluate(() => (window as any).auditHarness.resetMetrics());
    for (let i = 0; i < 50; i++) {
      await page.evaluate((idx) => (window as any).auditHarness.pushMainToken(` token${idx}`), i);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    }
    await settle();
    const scenarioA = await page.evaluate(() => (window as any).auditHarness.getSnapshot());

    // Scenario B: 50 streamed assistant tokens on open worker thread (NativeAgentThread)
    await page.evaluate(() => (window as any).auditHarness.resetMetrics());
    for (let i = 0; i < 50; i++) {
      await page.evaluate((idx) => (window as any).auditHarness.pushWorkerToken(` wtok${idx}`), i);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    }
    await settle();
    const scenarioB = await page.evaluate(() => (window as any).auditHarness.getSnapshot());

    // Scenario C: Typing 20 characters in DirectComposer
    await page.evaluate(() => (window as any).auditHarness.resetMetrics());
    const editor = page.getByRole("textbox", { name: "Message" });
    await editor.click();
    await editor.pressSequentially("hello performance!!", { delay: 10 });
    await settle();
    const scenarioC = await page.evaluate(() => (window as any).auditHarness.getSnapshot());

    // Scenario D: 20 TotStore updates (10 work/agent updates + 10 message updates)
    await page.evaluate(() => (window as any).auditHarness.resetMetrics());
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => (window as any).auditHarness.pushTotStoreUpdate("work"));
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    }
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => (window as any).auditHarness.pushTotStoreUpdate("message"));
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    }
    await settle();
    const scenarioD = await page.evaluate(() => (window as any).auditHarness.getSnapshot());

    // Scenario E: 5 unchanged persona catalog background polls
    await page.evaluate(() => (window as any).auditHarness.resetMetrics());
    for (let i = 0; i < 5; i++) {
      await page.evaluate(() => (window as any).auditHarness.refreshPersonas());
      await settle();
    }
    const scenarioE = await page.evaluate(() => (window as any).auditHarness.getSnapshot());

    return { errors, scenarioA, scenarioB, scenarioC, scenarioD, scenarioE };
  } finally {
    await browser.close();
    await server.close();
  }
}

function runServerAudit() {
  const dir = mkdtempSync(join(tmpdir(), "tot-state-audit-"));
  try {
    const store = new Store(join(dir, "tot.db"));
    // Seed 2 work items and a queue outcome for work-2
    for (const id of ["work-1", "work-2", "work-3"]) {
      store.db
        .prepare(
          `INSERT INTO work (id, project_id, coordinator_id, request, prompt, status, activity, created_at, updated_at)
           VALUES (?, 'proj-1', 'coord-1', ?, '', 'completed', '[]', ?, ?)`,
        )
        .run(id, `Request for ${id}`, `2026-06-01T10:00:0${id.slice(-1)}Z`, `2026-06-01T10:00:0${id.slice(-1)}Z`);
    }
    store.set("queue", [{ workId: "work-2", summary: "Initial outcome" }]);

    const projector = new StateProjector({
      store,
      t3: { connection: () => null, selectionKey: "selection", catalog: () => null } as never,
      engine: { policy: () => ({ hash: "h", reminderHash: null }) } as never,
      pendingInputs: { view: () => [] } as never,
      pairing: { instanceId: "inst-1" } as never,
      hapstack: { view: () => ({}) } as never,
      serviceVersion: "1.0.0",
      serviceIdentity: { sourceCommit: "abc", sourceDirty: false, sourceDigest: "def" } as never,
      dataDir: dir,
      provider: { active: () => false, view: () => null, chat: { view: () => null } } as never,
      workerStream: { view: () => ({}) } as never,
      local: () => ({}) as never,
      t3PublicEndpoint: null,
      agents: () => ({ agents: [], paused: [], errors: [], checkedAt: "", projectActivity: { environmentId: null, latestByProject: {} } }) as never,
    });

    const frames: unknown[] = [];
    const feed = new StateFeed(projector, (f) => frames.push(f));

    // Read 1: populates workCache for work-3, work-2, work-1 (DESC order: work-3 is row #1!)
    const snap1 = feed.snapshot() as Record<string, unknown>;
    const w2Before = (snap1.work as { id: string; outcome: unknown }[]).find((w) => w.id === "work-2")?.outcome;

    // Now update settings:queue — change work-2's outcome!
    store.set("queue", [{ workId: "work-2", summary: "UPDATED outcome after dismissal/edit" }]);
    feed.flush();
    const snap2 = feed.snapshot() as Record<string, unknown>;
    const w2After = (snap2.work as { id: string; outcome: unknown }[]).find((w) => w.id === "work-2")?.outcome;

    const staleOutcomeBugReproduced = JSON.stringify(w2Before) === JSON.stringify(w2After);

    // Also benchmark StateFeed flush cost across 20 message updates with 150 messages + 50 work items
    for (let i = 0; i < 150; i++) {
      store.db
        .prepare(
          `INSERT INTO messages (id, project_id, role, text, work_id, created_at)
           VALUES (?, 'proj-1', ?, ?, 'work-1', ?)`,
        )
        .run(
          `msg-${i}`,
          i % 2 === 0 ? "user" : "assistant",
          `Message body ${i} `.repeat(20),
          new Date(Date.UTC(2026, 5, 1, 11, 0, i)).toISOString(),
        );
    }
    feed.invalidate(["messages"]);
    feed.flush();

    const flushTimes: number[] = [];
    for (let i = 0; i < 20; i++) {
      store.db
        .prepare("UPDATE messages SET text = ? WHERE id = 'msg-149'")
        .run(`Streaming update ${i} `.repeat(25));
      store.set("message-source:msg-149", { streaming: true, runId: "r1" });
      const t0 = performance.now();
      feed.invalidate(["messages"]);
      feed.flush();
      flushTimes.push(performance.now() - t0);
    }
    feed.close();
    store.close();
    flushTimes.sort((a, b) => a - b);
    const medianFlushMs = flushTimes[Math.floor(flushTimes.length / 2)]!;
    const p95FlushMs = flushTimes[Math.floor(flushTimes.length * 0.95)]!;
    return {
      staleOutcomeBugReproduced,
      w2Before,
      w2After,
      framesPublishedOnQueueUpdate: frames.length,
      stateFeedFlushMedianMs: Number(medianFlushMs.toFixed(3)),
      stateFeedFlushP95Ms: Number(p95FlushMs.toFixed(3)),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const outArg = process.argv.indexOf("--out");
const outPath = outArg >= 0 ? process.argv[outArg + 1]! : "out/state-audit/after.json";
const serverResult = runServerAudit();
const webResult = await runWebAudit();
const out = { serverResult, webResult };
writeFileSync(outPath, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
