import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import { createServer as unixServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { TotChatRuntime } from "../src/chat/runtime.ts";
import { Store } from "../src/store.ts";

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "tot-engine-ready-"));
  const previous = process.env.TOT_SUPERVISOR;
  process.env.TOT_SUPERVISOR = root;
  const abort = new AbortController();
  const store = new Store(root);
  let starts = 0;
  const supervisor = unixServer((socket) =>
    socket.once("data", (chunk) => {
      const request = JSON.parse(chunk.toString());
      if (request.action !== "start" || request.unit !== "tot-chat.service") {
        socket.end('{"ok":false,"error":"Unexpected fixture supervisor request"}\n');
        return;
      }
      starts++;
      socket.end('{"ok":true,"status":"active"}\n');
    }),
  ).listen(join(root, "supervisor.sock"));
  let mode: "offline" | "ready" | "wrong" | "denied" = "offline";
  let probes = 0;
  const probeEvents = new EventEmitter();
  const backend = httpServer((req, res) => {
    assert.equal(req.url, "/.well-known/t3/environment");
    assert.equal(req.headers.authorization, undefined);
    probes++;
    probeEvents.emit("probe");
    if (mode === "offline") return res.writeHead(503).end();
    if (mode === "denied") return res.writeHead(403).end();
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        environmentId: mode === "ready" ? "fixture-engine" : "unexpected-engine",
        orchestrationProtocolVersion: 2,
      }),
    );
  }).listen(0, "127.0.0.1");
  t.after(async () => {
    abort.abort();
    backend.closeAllConnections();
    await Promise.all(
      [supervisor, backend].map(
        (server) => new Promise<void>((resolve) => server.close(() => resolve())),
      ),
    );
    store.close();
    if (previous === undefined) delete process.env.TOT_SUPERVISOR;
    else process.env.TOT_SUPERVISOR = previous;
    await rm(root, { recursive: true, force: true });
  });
  await Promise.all([once(supervisor, "listening"), once(backend, "listening")]);
  const address = backend.address();
  assert.ok(address && typeof address === "object");
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const distribution = join(root, "runtime");
  await mkdir(distribution);
  const entry = join(distribution, "entry.mjs");
  const manifestPath = join(root, "manifest.json");
  const executable = join(root, "launcher");
  const unitPath = join(root, "tot-chat.service.json");
  const manifest = JSON.stringify({ files: { "entry.mjs": hash("export {};") }, links: {} });
  await Promise.all([
    writeFile(entry, "export {};"),
    writeFile(manifestPath, manifest),
    writeFile(executable, "synthetic launcher"),
    writeFile(unitPath, "synthetic spec"),
  ]);
  store.set("chat-t3-runtime", {
    phase: "ready",
    environmentId: "fixture-engine",
    endpoint: `http://127.0.0.1:${address.port}`,
    distribution,
    manifestPath,
    distributionSha256: hash(manifest),
    entry,
    entrySha256: hash("export {};"),
    executable,
    executableSha256: hash("synthetic launcher"),
    unitPath,
    unitSha256: hash("synthetic spec"),
  } as never);
  return {
    start: () => new TotChatRuntime(store, root, root).start(abort.signal),
    setMode: (value: typeof mode) => {
      mode = value;
    },
    stop: () => abort.abort(),
    counts: () => ({ starts, probes }),
    probe: () => once(probeEvents, "probe").then(() => performance.now()),
  };
}

test(
  "supervisor spawn is not authorization readiness during a slow engine startup",
  { timeout: 8000 },
  async (t) => {
    const engine = await fixture(t);
    const before = performance.now();
    const first = engine.probe();
    const ready = engine.start();
    const state = await Promise.race([ready.then(() => "ready"), first.then(() => "probing")]);
    t.diagnostic(
      `after ${Math.round(performance.now() - before)} ms: ${state}, ${JSON.stringify(engine.counts())}`,
    );
    assert.equal(state, "probing");
    assert.deepEqual(engine.counts(), { starts: 1, probes: 1 });
    engine.setMode("ready");
    await ready;
    t.diagnostic(`engine ready in ${Math.round(performance.now() - before)} ms`);
    assert.deepEqual(engine.counts(), { starts: 1, probes: 2 });
  },
);

test(
  "an offline engine backs off without more launches and stops probing on shutdown",
  { timeout: 8000 },
  async (t) => {
    const engine = await fixture(t);
    const first = engine.probe();
    const outcome = engine.start().then(
      () => "ready",
      (error: Error) => error.name,
    );
    const firstAt = await Promise.race([first, outcome]);
    assert.equal(typeof firstAt, "number", "the host waits for readiness");
    const secondAt = await engine.probe();
    const thirdAt = await engine.probe();
    t.diagnostic(`offline retry interval: ${Math.round(secondAt - Number(firstAt))} ms`);
    assert.ok(secondAt - Number(firstAt) >= 90, "the first retry waits 100ms");
    assert.ok(thirdAt - secondAt >= 190, "the next probe respects exponential backoff");
    engine.stop();
    assert.equal(await outcome, "AbortError");
    assert.deepEqual(engine.counts(), { starts: 1, probes: 3 });
  },
);

for (const mode of ["wrong", "denied"] as const) {
  test(`the host does not retry an engine with ${mode === "wrong" ? "the wrong identity" : "a denied descriptor"}`, async (t) => {
    const engine = await fixture(t);
    engine.setMode(mode);
    await assert.rejects(engine.start(), mode === "wrong" ? /identity changed/ : /HTTP 403/);
    assert.deepEqual(engine.counts(), { starts: 1, probes: 1 });
  });
}
