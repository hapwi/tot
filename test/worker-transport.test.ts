import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { WorkerGateway } from "../src/worker-gateway.ts";
import { WorkerTransport } from "../src/worker-transport.ts";
import { mintWorkerCapability, workerReportingInstructions } from "../src/worker-capability.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-transport-"));
  const store = new Store(join(directory, "state")),
    t3 = new T3(store);
  mkdirSync(join(directory, "data"));
  store.set("connection", { environmentId: "regular", endpoint: "http://127.0.0.1:3773" });
  store.set("discovery", { projects: [{ id: "project", title: "Tot" }] } as never);
  store.put("work", {
    id: "A",
    project_id: "project",
    coordinator_id: "tot",
    request: "Do A",
    prompt: "",
    status: "waiting_for_workers",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
  });
  store.set("work-worker-environment:A", "regular");
  const token = mintWorkerCapability(store, {
    workId: "A",
    projectId: "project",
    environmentId: "regular",
    scope: "brief-A",
  });
  store.set(
    "native-mcp:brief-A" as never,
    {
      phase: "accepted",
      environmentId: "regular",
      source: null,
      tool: "t3_thread_launch",
      assignmentWorkId: "A",
      workspaceStrategy: null,
      coordination: null,
      brief: { message: `capability ${token}` },
      createdAt: "2026-10-20",
      accepted: { threadId: "thread-A", runId: "run-A" },
    } as never,
  );
  store.set("workers:A", [
    {
      environmentId: "regular",
      threadId: "thread-A",
      runId: "run-A",
      projectId: "project",
      status: "running",
      routingReceipt: "native-mcp:brief-A",
    },
  ]);
  t3.connection = () => ({ environmentId: "regular" }) as never;
  const gateway = new WorkerGateway(store, t3, join(directory, "data"), () => null);
  const transport = new WorkerTransport(store, gateway, join(directory, "data"));
  t.after(async () => {
    await transport.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { store, transport, token, directory: join(directory, "data") };
}
const send = (
  port: number,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
  method = "POST",
) =>
  new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: { "content-type": "application/json", ...headers },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : {} }),
        );
      },
    );
    req.on("error", reject);
    req.end(method === "GET" ? undefined : JSON.stringify(body));
  });

test("the private transport listens on loopback only, publishes its real address, and removes it on shutdown", async (t) => {
  const f = fixture(t);
  await f.transport.start();
  const address = f.transport.address()!;
  assert.deepEqual(
    [address.phase, address.host, address.pid],
    ["listening", "127.0.0.1", process.pid],
  );
  assert.equal((f.transport.server!.address() as { address: string }).address, "127.0.0.1");
  assert.equal(address.reportUrl, `http://127.0.0.1:${address.port}/report`);
  assert.equal(address.mcpUrl, `http://127.0.0.1:${address.port}/mcp`);
  const file = join(f.directory, "worker-transport.json");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).port, address.port);
  assert.equal((await import("node:fs")).statSync(file).mode & 0o777, 0o600);
  await f.transport.close();
  assert.equal(existsSync(file), false);
  assert.equal(f.store.get<{ phase: string }>("worker-transport")?.phase, "closed");
  assert.equal(f.transport.address(), null);
});

test("it serves the one reporting operation over HTTP and MCP, and every gate holds on the real listener", async (t) => {
  const f = fixture(t);
  await f.transport.start();
  const port = f.transport.address()!.port!;
  const report = {
    capability: f.token,
    threadId: "thread-A",
    kind: "progress",
    summary: "Halfway.",
  };
  const first = await send(port, "/report", report);
  assert.equal(first.status, 200);
  assert.deepEqual((await send(port, "/report", report)).body.receiptId, first.body.receiptId);
  const mcp = await send(port, "/mcp", {
    id: 1,
    method: "tools/call",
    params: { name: "tot_report", arguments: report },
  });
  assert.equal(
    (mcp.body.result as { structuredContent: { receiptId: string } }).structuredContent.receiptId,
    first.body.receiptId,
  );
  assert.equal((await send(port, "/report", { ...report, threadId: "thread-B" })).status, 422);
  assert.equal(
    (await send(port, "/report", { ...report, capability: "totcap_" + "x".repeat(43) })).status,
    422,
  );
  assert.equal(
    (await send(port, "/report", report, { origin: "https://tot.example.com" })).status,
    403,
    "a browser origin",
  );
  assert.equal(
    (await send(port, "/report", report, { host: "tot.example.com" })).status,
    403,
    "a non-loopback host",
  );
  assert.equal(
    (await send(port, "/worker/report", report)).status,
    404,
    "no old shared-listener path",
  );
  assert.equal((await send(port, "/report", report, {}, "GET")).status, 405);
  assert.equal((await send(port, "/other", report)).status, 404);
});

test("it recovers after the listener stops, keeps its port when free, and replaces a stale address file", async (t) => {
  const f = fixture(t);
  writeFileSync(
    join(f.directory, "worker-transport.json"),
    JSON.stringify({ phase: "listening", port: 1, pid: 999999 }),
  );
  await f.transport.start();
  const first = f.transport.address()!;
  assert.equal(
    JSON.parse(readFileSync(join(f.directory, "worker-transport.json"), "utf8")).pid,
    process.pid,
  );
  await new Promise<void>((resolve) => f.transport.server!.close(() => resolve()));
  assert.equal(f.transport.address(), null, "stopped: no address is offered");
  f.transport.recover();
  await f.transport.starting;
  assert.equal(f.transport.address()?.port, first.port, "same port, so earlier briefs still work");
  // A busy preferred port falls back to a free one and publishes the real address.
  await f.transport.close();
  const blocker = createServer().listen(first.port!, "127.0.0.1");
  await new Promise((resolve) => blocker.once("listening", resolve));
  t.after(() => blocker.close());
  f.transport.closed = false;
  await f.transport.start();
  assert.notEqual(f.transport.address()?.port, first.port);
  assert.equal(f.transport.address()?.phase, "listening");
});

test("a failed publish closes the listener so recovery can publish again", async (t) => {
  const f = fixture(t);
  const directory = f.transport.directory;
  const blocked = join(directory, "not-a-directory");
  writeFileSync(blocked, "x");
  f.transport.directory = blocked;
  let port = 0;
  try {
    await f.transport.start();
    assert.equal(f.transport.server, null, "the listening socket is not kept");
    assert.equal(f.transport.address(), null);
    assert.equal(existsSync(join(directory, "worker-transport.json")), false);
    const failed = f.store.get<{ phase: string; error?: string }>("worker-transport");
    assert.equal(failed?.phase, "failed");
    assert.match(failed?.error ?? "", /not a directory/);
    port = f.transport.preferredPort;
    const probe = createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen({ host: "127.0.0.1", port }, () => probe.close(() => resolve()));
    });
  } finally {
    f.transport.directory = directory;
  }
  f.transport.recover();
  await f.transport.starting;
  assert.equal(f.transport.address()?.phase, "listening");
  assert.equal(f.transport.address()?.port, port, "the released port can be published again");
  assert.equal(
    JSON.parse(readFileSync(join(directory, "worker-transport.json"), "utf8")).port,
    port,
  );
});

test("the browser-facing service has no worker control route, and browsers are never given the credentials", () => {
  const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.equal(/["'`]\/worker\//.test(server), false, "no /worker route on the shared listener");
  const feed = readFileSync(new URL("../src/state-feed.ts", import.meta.url), "utf8");
  const exposed = feed.match(/\^\(task-wake:[^)]*\)/)?.[0] ?? "";
  for (const key of [
    "worker-capability:",
    "worker-capability-secret",
    "worker-transport",
    "worker-handoff:",
  ])
    assert.equal(exposed.includes(key), false, `${key} is not published to browsers`);
});

test("HTTP-only worker guidance supplies a valid handoff shape and exact evidence rules", async (t) => {
  const f = fixture(t);
  await f.transport.start();
  const port = f.transport.address()!.port!;
  const instructions = workerReportingInstructions(f.token, {
    mcp: false,
    url: f.transport.address()!.reportUrl,
  });
  assert.match(instructions, /result must be "passed", "failed" or "not-run"/);
  assert.match(instructions, /posted.*tot_proof/);
  assert.match(instructions, /proof: \[\]/);
  assert.match(instructions, /native command item.id/);
  const example = instructions.match(/Handoff JSON shape: (\{[^\n]+\})/);
  assert.ok(example, "HTTP workers need a copyable JSON shape without MCP discovery");
  const toolsReply = await send(port, "/mcp", { id: 1, method: "tools/list" });
  const tools = (toolsReply.body.result as { tools: { name: string; description: string }[] })
    .tools;
  const routine = (toolsReply.body.result as { tools: { name: string; inputSchema: { properties: { apps?: { items?: { type: string } } } } }[] }).tools.find(tool => tool.name === "tot_routine");
  assert.equal(routine?.inputSchema.properties.apps?.items?.type, "object");
  assert.match(
    tools.find((tool) => tool.name === "tot_report")!.description,
    /result must be "passed", "failed" or "not-run"/,
  );
  const body = JSON.parse(example[1]);
  const accepted = await send(port, "/report", body);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.state, "handoff-ready");
  assert.equal((await send(port, "/report", body)).body.receiptId, accepted.body.receiptId);
  assert.equal(f.store.get("task-lifecycle:A"), null, "a handoff cannot complete a task");
});

test("HTTP handoffs trace check-result and proof-reference 422s without losing accepted evidence", async (t) => {
  const f = fixture(t);
  await f.transport.start();
  const port = f.transport.address()!.port!;
  const report = { capability: f.token, kind: "handoff-ready", summary: "Investigation complete." };
  assert.equal((await send(port, "/report", { ...report, kind: "progress" })).status, 200);
  const badCheck = await send(port, "/report", {
    ...report,
    checks: [{ command: "node --test", result: "pass" }],
  });
  assert.equal(badCheck.status, 422);
  assert.equal(badCheck.body.error, "Each check result is passed, failed or not-run.");
  const badProof = await send(port, "/report", { ...report, proof: ["screenshot.png"] });
  assert.equal(badProof.status, 422);
  assert.equal(
    badProof.body.error,
    "Proof references must be proof you already showed for this task.",
  );
  const proof = "tot-proof:already-posted";
  f.store.set(`proof-attachment:${proof}`, { taskId: "A", phase: "posted" });
  const checks = [
    { command: "node --test", result: "passed", evidenceItemId: "native-command-item" },
  ];
  const good = await send(port, "/report", { ...report, checks, proof: [proof] });
  assert.equal(good.status, 200);
  const saved = f.store.get(`worker-handoff:${good.body.receiptId}`);
  assert.deepEqual(saved?.handoff.checks, checks);
  assert.deepEqual(saved?.handoff.proof, [proof]);
  f.store.set(`proof-attachment:${proof}`, { taskId: "B", phase: "posted" });
  assert.equal((await send(port, "/report", { ...report, proof: [proof] })).status, 422);
  assert.deepEqual(f.store.get(`worker-handoff:${good.body.receiptId}`), saved);
  assert.equal(f.store.get("task-lifecycle:A"), null);
});
