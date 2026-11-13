import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { Connections, recordWorkerEnvironment, workerEnvironment } from "../src/connections.ts";
import { T3 } from "../src/t3.ts";
import { validateRemoteEndpoint } from "../src/shared/environments.ts";

type Project = { id: string; title: string; workspaceRoot: string };
const connection = (environmentId: string, endpoint: string) => ({
  endpoint,
  token: "secret-token",
  expiresAt: Date.now() + 3600_000,
  credentialId: `credential-${environmentId}`,
  environmentId,
  label: environmentId,
});
const catalog = (environmentId: string, projects: Project[]) =>
  ({
    environmentId,
    providers: [],
    projects,
    checkedAt: new Date().toISOString(),
  }) as never;
const project = (id: string, root: string): Project => ({ id, title: id, workspaceRoot: root });

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-environments-"));
  const store = new Store(directory);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  store.set("connection", connection("local-env", "http://127.0.0.1:3773"));
  store.set("discovery", catalog("local-env", [project("p-local", "/home/me/app")]));
  const connections = new Connections(store);
  const addRemote = (environmentId: string, projects: Project[], label = "Mac") => {
    const { slot } = connections.addEnvironment({
      endpoint: `https://${environmentId}.tail.ts.net`,
      label,
    });
    store.set(
      `connection:${slot}` as never,
      connection(environmentId, `https://${environmentId}.tail.ts.net`),
    );
    store.set(`discovery:${slot}` as never, catalog(environmentId, projects));
    return slot;
  };
  return { store, connections, addRemote };
}

test("remote endpoints must be exact HTTPS addresses that are not this computer", () => {
  assert.equal(validateRemoteEndpoint("https://mac.tail.ts.net/"), "https://mac.tail.ts.net");
  for (const bad of [
    "http://mac.tail.ts.net",
    "https://127.0.0.1",
    "https://localhost",
    "https://169.254.169.254",
    "https://user:pw@mac.tail.ts.net",
    "https://mac.tail.ts.net/path",
    "https://my-mac.local",
    "https://intranet",
  ])
    assert.throws(() => validateRemoteEndpoint(bad), /./, bad);
});

test("a saved continuation cannot be reused for a different worker computer", async (t) => {
  const { resumeAgent } = await import("../src/job-control.ts");
  const { store, connections } = fixture(t);
  store.set("resume-run:r1", {
    environmentId: "mac-env",
    threadId: "t-mac",
    runId: "r1",
    clientRequestId: "fixture",
    accepted: { runId: "r2" } as never,
  });
  await assert.rejects(
    resumeAgent(store, connections.worker, {
      threadId: "t-mac",
      runId: "r1",
      environmentId: "local-env",
    }),
    /another worker environment/,
  );
});

test("worker settings require full control and leave the Tot conversation intact", async (t) => {
  const { handleEnvironmentRequest } = await import("../src/environment-api.ts");
  const { store, connections } = fixture(t);
  store.set("chat-current-session", "same-conversation");
  const context = {
    connections,
    manage: false,
    redirectOrigin: "http://127.0.0.1:4317",
    changed() {},
  };
  const denied = await handleEnvironmentRequest(
    "POST",
    "/api/environments/local",
    { enabled: false },
    new URLSearchParams(),
    context,
  );
  assert.ok(denied && "status" in denied);
  assert.equal(denied.status, 403);
  assert.equal(connections.localEnabled(), true);
  const accepted = await handleEnvironmentRequest(
    "POST",
    "/api/environments/local",
    { enabled: false },
    new URLSearchParams(),
    { ...context, manage: true },
  );
  assert.ok(accepted && "status" in accepted);
  assert.equal(accepted.status, 200);
  assert.equal(connections.localEnabled(), false);
  assert.equal(store.get("chat-current-session"), "same-conversation");
});

test("an existing install keeps its local worker on with no registry", (t) => {
  const { connections } = fixture(t);
  assert.equal(connections.localEnabled(), true);
  const view = connections.environmentsView();
  assert.equal(view.local?.enabled, true);
  assert.deepEqual(
    view.environments.map((environment) => [
      environment.key,
      environment.kind,
      environment.enabled,
    ]),
    [["primary", "local", true]],
  );
  const discovery = connections.discovery();
  assert.equal(connections.resolveProject("p-local").environmentId, "local-env");
  assert.equal(discovery?.projectEnvironmentId, "local-env");
  assert.equal((discovery!.projects[0] as Record<string, unknown>).workspaceRoot, "/home/me/app");
});

test("local off stops new work but keeps existing local work reachable", (t) => {
  const { store, connections, addRemote } = fixture(t);
  addRemote("mac-env", [project("p-mac", "/Users/me/app")]);
  connections.setLocalEnabled(false);
  assert.equal(connections.localEnabled(), false);
  assert.throws(() => connections.resolveProject("p-local"), /turned off/);
  assert.throws(() => connections.forNewWork("local-env"), /Local work is turned off/);
  assert.equal(connections.resolveProject("p-mac").environmentId, "mac-env");
  // Live runs, stops and reconciliation use the stored catalog and the environment's own client.
  assert.equal(connections.forEnvironment("local-env"), connections.worker);
  assert.equal(connections.workerEnvironmentClient("local-env"), connections.worker);
  assert.equal(store.get("discovery")?.projects[0].id, "p-local");
  assert.equal(connections.environmentsView().environments[0].unavailable, "Off for new work.");
  connections.setLocalEnabled(true);
  assert.equal(connections.resolveProject("p-local").environmentId, "local-env");
});

test("ambiguous project ids need an exact environment and remote roots are not host paths", (t) => {
  const { connections, addRemote } = fixture(t);
  addRemote("mac-env", [project("p-local", "/Users/me/other"), project("p-mac", "/Users/me/app")]);
  assert.throws(() => connections.resolveProject("p-local"), /more than one connected computer/);
  assert.equal(connections.resolveProject("p-local", "mac-env").environmentId, "mac-env");
  assert.equal(connections.resolveProject("p-local", "local-env").environmentId, "local-env");
  assert.throws(() => connections.resolveProject("missing"), /authorized by a connected/);
  const coordinator = { environmentId: "coord", providers: [], projects: [], checkedAt: "" };
  connections.managed.store.set("connection:managed", connection("coord", "http://127.0.0.1:1"));
  connections.store.set("discovery:managed", coordinator as never);
  connections.store.set("runtime-coordinator-role", "managed");
  const projects = connections.discovery()!.projects as Record<string, unknown>[];
  const remote = projects.find((item) => item.id === "p-mac")!;
  assert.equal(remote.workspaceRoot, undefined);
  assert.equal(remote.remoteWorkspaceRoot, "/Users/me/app");
  assert.equal(remote.location, "remote");
  assert.equal(
    projects.find((item) => item.id === "p-local" && item.location === "local")?.workspaceRoot,
    "/home/me/app",
  );
});

test("remote project paths never select a host checkout with the same project id", async (t) => {
  const { projectFiles } = await import("../src/workbench.ts");
  const { store, addRemote } = fixture(t);
  addRemote("mac-env", [project("p-local", "/Users/me/app")]);
  await assert.rejects(projectFiles(store, "p-local"), /another computer|ambiguous checkout/);
});

test("thread tabs from different computers keep separate identities", async () => {
  const { surfaces } = await import("../web/src/lib/workbench.ts");
  const agent = {
    threadId: "shared-thread",
    title: "Worker",
  } as import("../web/src/lib/api.ts").Agent;
  assert.notEqual(
    surfaces.agent({ ...agent, environmentId: "local-env" }).id,
    surfaces.agent({ ...agent, environmentId: "mac-env" }).id,
  );
});

test("a turned-off remote keeps its work reachable and cannot be removed while work references it", (t) => {
  const { store, connections, addRemote } = fixture(t);
  const slot = addRemote("mac-env", [project("p-mac", "/Users/me/app")]);
  const stamp = new Date().toISOString();
  store.put("work", {
    id: "w1",
    project_id: "p-mac",
    coordinator_id: "c1",
    request: "r",
    prompt: "p",
    status: "running",
    thread_id: null,
    run_id: null,
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "",
    created_at: stamp,
    updated_at: stamp,
  });
  store.set("work-worker-environment:w1", "mac-env");
  connections.setEnvironmentEnabled(slot, false);
  assert.throws(() => connections.resolveProject("p-mac"), /turned off or unavailable/);
  assert.throws(() => connections.forNewWork("mac-env"), /turned off for new work/);
  assert.equal(connections.forEnvironment("mac-env"), connections.remotes.get(slot));
  assert.equal(connections.workIn("mac-env").active, 1);
  assert.throws(() => connections.removeEnvironment(slot), /still reference/);
  store.delete("work-worker-environment:w1");
  store.set("work-environment:w1", null);
  connections.removeEnvironment(slot);
  assert.equal(connections.remotes.size, 0);
  assert.equal(store.get(`connection:${slot}` as never), null);
  assert.deepEqual(connections.registry().remotes, []);
});

test("an absent worker environment falls back, and new writes do not store JSON null", (t) => {
  const { store } = fixture(t);
  const raw = (key: string) =>
    store.statement("SELECT value FROM settings WHERE key=?").get(key) as
      | { value: string }
      | undefined;
  store.set("work-environment:w-absent", "local-env");
  assert.equal(workerEnvironment(store, "w-absent"), "local-env");
  assert.equal(raw("work-worker-environment:w-absent"), undefined);

  store
    .statement("INSERT INTO settings (key,value) VALUES (?,?)")
    .run("work-worker-environment:w-legacy", "null");
  store.set("work-environment:w-legacy", "mac-env");
  assert.equal(store.get("work-worker-environment:w-legacy"), null);
  assert.equal(workerEnvironment(store, "w-legacy"), "mac-env");
  store.set("unrelated-setting", null);
  assert.equal(store.get("unrelated-setting", "fallback"), null);

  recordWorkerEnvironment(store, "w-legacy", null);
  assert.equal(raw("work-worker-environment:w-legacy"), undefined);
  assert.notEqual(raw("work-worker-environment:w-legacy")?.value, "null");
  assert.equal(workerEnvironment(store, "w-legacy"), "mac-env");
  recordWorkerEnvironment(store, "w-absent", undefined);
  assert.equal(raw("work-worker-environment:w-absent"), undefined);
  recordWorkerEnvironment(store, "w-bound", "mac-env");
  assert.equal(raw("work-worker-environment:w-bound")?.value, JSON.stringify("mac-env"));
});

test("a remote can be neither this host's T3, Tot's runtime, nor a second copy of a worker", (t) => {
  const { connections, addRemote, store } = fixture(t);
  assert.throws(
    () => connections.addEnvironment({ endpoint: "https://127.0.0.1" }),
    /reachable HTTPS/,
  );
  const slot = addRemote("mac-env", []);
  assert.throws(
    () => connections.addEnvironment({ endpoint: "https://mac-env.tail.ts.net" }),
    /already connected/,
  );
  const client = connections.remotes.get(slot)!;
  assert.throws(
    () => connections.assertDistinctEnvironment(client, "local-env"),
    /already connected/,
  );
  store.set("chat-t3-runtime", { environmentId: "chat-env" } as never);
  assert.throws(() => connections.assertDistinctEnvironment(client, "chat-env"), /own runtime/);
  connections.assertDistinctEnvironment(client, "mac-env");
});

test("an additional worker only talks to the address the host authorized", async (t) => {
  const { connections, addRemote } = fixture(t);
  const slot = addRemote("mac-env", []);
  const client = connections.remotes.get(slot)!;
  await assert.rejects(
    client.beginAuth("https://evil.tail.ts.net", "https://tot.example/auth"),
    /address you authorized/,
  );
  await assert.rejects(
    client.beginAuth("http://127.0.0.1:3773", "https://tot.example/auth"),
    /exact HTTPS/,
  );
  assert.throws(
    () => new T3(connections.store, { role: "env-abcdefghij0123456789" }),
    /authorized endpoint/,
  );
});

test("a request binds to one computer; a second is refused before dispatch", async (t) => {
  const { store, connections, addRemote } = fixture(t);
  addRemote("mac-env", [project("p-mac", "/Users/me/app")]);
  const { ProjectRouter } = await import("../src/project-routing.ts");
  const router = new ProjectRouter(store, connections.worker);
  const route = (workId: string, projectId: string) =>
    router.workerFor({ workId, projectId, intent: "new" } as never);
  assert.equal(route("w-fresh", "p-mac").connection()?.environmentId, "mac-env");
  assert.equal(store.get("work-worker-environment:w-fresh"), "mac-env");
  store.set("workers:w-fresh", [
    { threadId: "t1", runId: "r1", status: "running", environmentId: "mac-env" },
  ] as never);
  assert.throws(() => route("w-fresh", "p-local"), /another computer/);
  assert.equal(store.get("work-worker-environment:w-fresh"), "mac-env");
  assert.equal(connections.forEnvironment("mac-env"), connections.remotes.values().next().value);
  assert.equal(route("w-fresh", "p-mac").connection()?.environmentId, "mac-env");
});

function remoteWork(store: Store, id = "w-mac") {
  const stamp = new Date().toISOString();
  store.put("work", {
    id,
    project_id: "p-mac",
    coordinator_id: "c1",
    request: "r",
    prompt: "p",
    status: "waiting_for_workers",
    thread_id: null,
    run_id: null,
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "",
    created_at: stamp,
    updated_at: stamp,
  });
  store.set(`work-worker-environment:${id}` as never, "mac-env");
  store.set(
    `workers:${id}` as never,
    [
      {
        threadId: "t-mac",
        runId: "r1",
        status: "running",
        environmentId: "mac-env",
        projectId: "p-mac",
        title: "Mac task",
      },
    ] as never,
  );
}
const stub = (client: T3, handler: (name: string, args: Record<string, unknown>) => unknown) => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  (client as unknown as { call: unknown }).call = async (
    name: string,
    args: Record<string, unknown> = {},
  ) => {
    calls.push({ name, args });
    return handler(name, args);
  };
  return calls;
};

test("with local off and its T3 stopped, a remote worker's question is found and answered through that remote", async (t) => {
  const { PendingInputConnections } = await import("../src/pending-input.ts");
  const { store, connections, addRemote } = fixture(t);
  const slot = addRemote("mac-env", [project("p-mac", "/Users/me/app")]);
  remoteWork(store);
  connections.setLocalEnabled(false);
  const local = stub(connections.worker, () => {
    throw new Error("The local T3 is stopped.");
  });
  const remote = stub(connections.remotes.get(slot)!, (name) => {
    if (name === "t3_pending_request_list") return { requestIds: ["q1"] };
    if (name === "t3_thread_read") return { thread: { title: "Mac task", projectId: "p-mac" } };
    if (name === "t3_pending_request_read")
      return {
        requestId: "q1",
        questions: [{ id: "a", header: "h", question: "Ship it?", options: [{ label: "Yes" }] }],
      };
    throw new Error(`unexpected ${name}`);
  });
  const inputs = new PendingInputConnections(store, connections, undefined);
  await inputs.refresh();
  const [question] = inputs.view();
  assert.equal(question.environmentId, "mac-env");
  assert.equal(question.threadId, "t-mac");
  assert.equal(question.requestId, "q1");
  assert.deepEqual(local, [], "the stopped local T3 is never asked");
  // An answer is verified against, and routed to, the remote that owns the question.
  remote.length = 0;
  await assert.rejects(
    inputs.respond({ key: question.key, schemaHash: "stale", answers: {} }),
    /questions changed/,
  );
  assert.ok(remote.some((call) => call.name === "t3_pending_request_read"));
  assert.deepEqual(local, []);
});

test("ordered follow-through verifies a remote task through its own computer, not the local T3", async (t) => {
  const { store, connections, addRemote } = fixture(t);
  const slot = addRemote("mac-env", [project("p-mac", "/Users/me/app")]);
  remoteWork(store);
  connections.setLocalEnabled(false);
  const local = stub(connections.worker, () => {
    throw new Error("The local T3 is stopped.");
  });
  const remote = stub(connections.remotes.get(slot)!, () => ({}));
  assert.equal(connections.workerEnvironmentClient("mac-env"), connections.remotes.get(slot));
  const { workerClient, workerEnvironmentIds, projectAuthorized } =
    await import("../src/connections.ts");
  assert.equal(
    workerClient(store, connections.worker, "w-mac").client,
    connections.remotes.get(slot),
  );
  assert.deepEqual(workerEnvironmentIds(store).sort(), ["local-env", "mac-env"]);
  assert.equal(projectAuthorized(store, "p-mac"), true);
  assert.equal(projectAuthorized(store, "nope"), false);
  assert.deepEqual([local.length, remote.length], [0, 0]);
});

test("a remote run's completion is captured by that computer's stream, never the local one", async (t) => {
  const { WorkerStream } = await import("../src/provider/worker-stream.ts");
  const { store, connections, addRemote } = fixture(t);
  const slot = addRemote("mac-env", [project("p-mac", "/Users/me/app")]);
  remoteWork(store);
  connections.setLocalEnabled(false);
  store.set("worker-wake:mac-done" as never, {
    key: "worker-wake:mac-done",
    workId: "w-mac",
    environmentId: "mac-env",
    threadId: "t-mac",
    runId: "r1",
    status: "completed",
    phase: "pending",
    sequence: 1,
    observedAt: new Date().toISOString(),
  });
  const local = stub(connections.worker, () => {
    throw new Error("The local T3 is stopped.");
  });
  const remote = stub(connections.remotes.get(slot)!, () => {
    throw new Error("marker: asked the remote");
  });
  const coordinator = { work: () => ({ id: "w-mac" }) } as never;
  const primary = new WorkerStream(store, connections.worker, undefined, () => {});
  await primary.settleResults(coordinator);
  assert.deepEqual([local.length, remote.length], [0, 0], "another computer's wake is not ours");
  const mac = new WorkerStream(
    store,
    connections.remotes.get(slot)!,
    undefined,
    () => {},
    slot as never,
  );
  assert.equal(mac.authKey, `worker-stream-auth:${slot}`);
  await mac.settleResults(coordinator);
  assert.ok(remote.some((call) => call.name === "t3_thread_read"));
  assert.equal(local.length, 0);
  primary.close();
  mac.close();
});

test("the launch schema names an environment only when additional computers are configured", async (t) => {
  const { WorkerMcp } = await import("../src/chat/worker-mcp.ts");
  const { store, connections, addRemote } = fixture(t);
  const base = {
    name: "t3_thread_launch",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { projectId: { type: "string" } },
    },
  };
  stub(connections.worker, () => ({ tools: [base] }));
  (connections.worker as unknown as { rpc: unknown }).rpc = async () => ({ tools: [base] });
  const mcp = new WorkerMcp({ worker: connections.worker, store } as never);
  const [single] = await mcp.tools();
  assert.deepEqual(Object.keys(single.inputSchema!.properties as Record<string, unknown>), [
    "projectId",
    "briefId",
    "label",
    "then",
    "project",
    "brief",
    "specialistId",
  ]);
  assert.deepEqual(
    Object.keys(base.inputSchema.properties),
    ["projectId"],
    "the T3 schema is not mutated",
  );
  addRemote("mac-env", [project("p-mac", "/Users/me/app")]);
  const [launch] = await mcp.tools();
  const schema = launch.inputSchema as {
    additionalProperties: boolean;
    properties: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(schema.properties), [
    "projectId",
    "briefId",
    "label",
    "then",
    "project",
    "brief",
    "specialistId",
    "environmentId",
  ]);
  assert.equal(schema.additionalProperties, false);
  assert.equal(
    (base.inputSchema.properties as Record<string, unknown>).environmentId,
    undefined,
    "the T3 schema is not mutated",
  );
  // Ambiguous ids need the exact selector; the selector is routed, then stripped before T3 sees it.
  addRemote("other-env", [project("p-local", "/Users/me/other")]);
  assert.throws(() => mcp.target("t3_thread_launch", { projectId: "p-local" }), /more than one/);
  assert.equal(
    mcp.target("t3_thread_launch", { projectId: "p-local", environmentId: "local-env" }),
    connections.worker,
  );
  assert.throws(() => mcp.target("t3_thread_send", { threadId: "x" }), /Several computers/);
});
