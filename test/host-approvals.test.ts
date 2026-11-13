import test from "node:test";
import assert from "node:assert/strict";
import { TotHostFleet } from "../src/host-fleet.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeProjection, nativeThread, nativeRun } from "./fixtures/native-projection.ts";
import type { ChatCommand } from "../src/chat/contracts.ts";

const environmentId = "host";
function fixture(t: test.TestContext) {
  const { coordinator: chat, store } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("connection", {
    owner: "tot",
    environmentId,
    endpoint: "http://127.0.0.1:1",
    token: "fixture",
    credentialId: "fixture",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
  t.mock.method(chat.rpc, "runtime", () => ({ environmentId, workspace: "/private" }));
  t.mock.method(chat.rpc, "shellSnapshot", async () => ({
    snapshotSequence: 1,
    projects: [{ id: "project", title: "Project", workspaceRoot: "/project" }],
    threads: [
      {
        id: "thread",
        projectId: "project",
        runtimeMode: "full-access",
        lineage: { parentThreadId: null },
      },
    ],
    archivedThreads: [],
  }));
  let projection = nativeProjection({
    thread: nativeThread("thread", { runtimeMode: "full-access" }),
    runs: [nativeRun("run", "thread", "waiting")],
    runtimeRequests: [
      {
        id: "approval",
        nodeId: "node",
        kind: "command",
        status: "pending",
        createdAt: "2026-11-09T00:00:00Z",
        resolvedAt: null,
        providerTurnId: "turn",
        nativeRequestRef: null,
        responseCapability: { type: "live", providerSessionId: "session" },
      },
    ],
    turnItems: [
      {
        id: "item",
        threadId: "thread",
        runId: "run",
        type: "approval_request",
        requestId: "approval",
        requestKind: "command",
        prompt: "Run the focused checks?",
        title: "Run checks",
        status: "pending",
        options: [
          { decision: "accept", label: "Approve once" },
          { decision: "decline", label: "Decline" },
        ],
      },
    ] as never,
  });
  t.mock.method(chat.rpc, "request", async () => projection);
  const commands: ChatCommand[] = [];
  t.mock.method(chat, "command", async (command: Parameters<typeof chat.command>[0]) => {
    commands.push(command);
    return { sequence: 30 };
  });
  const fleet = new TotHostFleet(chat);
  const base = {
    environmentId,
    threadId: "thread",
    requestId: "approval",
    callerMode: "full-access",
  };
  return {
    chat,
    store,
    fleet,
    commands,
    base,
    projection: () => projection,
    update: (next: typeof projection) => {
      projection = next;
    },
  };
}

test("one-time approval replies retain receipts after resolution and reject permanent permissions", async (t) => {
  const f = fixture(t);
  const request = (await f.fleet.invoke({ ...f.base, operation: "request" }, "peer", false)) as {
    schemaHash: string;
    respondable: boolean;
  };
  assert.equal(request.respondable, true);
  const response = {
    ...f.base,
    operation: "respond",
    decision: "accept",
    schemaHash: request.schemaHash,
    clientRequestId: "approve",
  };
  await assert.rejects(
    f.fleet.invoke({ ...response, decision: "acceptAlways" }, "peer", true),
    /permanent grants/,
  );
  await assert.rejects(
    f.fleet.invoke({ ...response, callerMode: "auto-accept-edits" }, "peer", true),
    /requires Full access/,
  );
  await assert.rejects(f.fleet.invoke(response, "peer", false), /reading only/);
  const [receipt, overlapping] = await Promise.all([
    f.fleet.invoke(response, "peer", true),
    f.fleet.invoke(response, "peer", true),
  ]);
  assert.deepEqual(overlapping, receipt);
  f.update({ ...f.projection(), runtimeRequests: [] });
  assert.deepEqual(await f.fleet.invoke(response, "peer", true), receipt);
  assert.equal(f.commands.length, 1);
  assert.equal(f.commands[0]?.type, "runtime-request.respond");
});

test("a changed approval prompt is not approved with an earlier fingerprint", async (t) => {
  const f = fixture(t);
  const request = (await f.fleet.invoke({ ...f.base, operation: "request" }, "peer", false)) as {
    schemaHash: string;
  };
  f.update({
    ...f.projection(),
    turnItems: f
      .projection()
      .turnItems.map((item) => ({ ...item, prompt: "Delete the working directory?" })),
  });
  await assert.rejects(
    f.fleet.invoke(
      {
        ...f.base,
        operation: "respond",
        decision: "accept",
        schemaHash: request.schemaHash,
        clientRequestId: "stale",
      },
      "peer",
      true,
    ),
    /approval request changed/,
  );
  assert.equal(f.commands.length, 0);
});

test("uncertain approval responses retry the exact native receipt even after the request resolves", async (t) => {
  const f = fixture(t);
  t.mock.method(f.chat, "command", async (command: Parameters<typeof f.chat.command>[0]) => {
    f.commands.push(command);
    if (f.commands.length === 1) throw new Error("lost response");
    return { sequence: 30 };
  });
  const request = (await f.fleet.invoke({ ...f.base, operation: "request" }, "peer", false)) as {
    schemaHash: string;
  };
  const response = {
    ...f.base,
    operation: "respond",
    decision: "accept",
    schemaHash: request.schemaHash,
    clientRequestId: "retry",
  };
  await assert.rejects(f.fleet.invoke(response, "peer", true), /lost response/);
  f.update({ ...f.projection(), runtimeRequests: [] });
  await f.fleet.invoke(response, "peer", true);
  assert.deepEqual(f.commands[1], f.commands[0]);
  assert.equal(f.commands.length, 2);
});

test("ended runs and non-live response channels cannot be resumed through approvals", async (t) => {
  for (const change of ["ended", "message", "not_resumable"] as const) {
    const f = fixture(t);
    const projection = f.projection();
    f.update(
      change === "ended"
        ? { ...projection, runs: [nativeRun("run", "thread", "completed")] }
        : {
            ...projection,
            runtimeRequests: projection.runtimeRequests.map((request) => ({
              ...request,
              responseCapability:
                change === "message"
                  ? { type: "message" }
                  : { type: "not_resumable", reason: "Provider ended" },
            })),
          },
    );
    const request = (await f.fleet.invoke({ ...f.base, operation: "request" }, "peer", false)) as {
      schemaHash: string;
      respondable: boolean;
    };
    assert.equal(request.respondable, false);
    await assert.rejects(
      f.fleet.invoke(
        {
          ...f.base,
          operation: "respond",
          decision: "accept",
          schemaHash: request.schemaHash,
          clientRequestId: change,
        },
        "peer",
        true,
      ),
      /not resumed/,
    );
    assert.equal(f.commands.length, 0);
  }
});

test("auth refresh requests remain user-only and report the sign-in action", async (t) => {
  const f = fixture(t);
  f.update({
    ...f.projection(),
    runtimeRequests: f
      .projection()
      .runtimeRequests.map((request) => ({ ...request, kind: "auth_refresh" })),
  });
  const request = (await f.fleet.invoke({ ...f.base, operation: "request" }, "peer", false)) as {
    schemaHash: string;
    respondable: boolean;
    prompt: string;
    reason: string;
  };
  assert.equal(request.respondable, false);
  assert.equal(request.prompt, "");
  assert.match(request.reason, /Sign in/);
  await assert.rejects(
    f.fleet.invoke(
      {
        ...f.base,
        operation: "respond",
        decision: "accept",
        schemaHash: request.schemaHash,
        clientRequestId: "login",
      },
      "peer",
      true,
    ),
    /Login secrets stay user-only/,
  );
  assert.equal(f.commands.length, 0);
});

test("oversized or unavailable approval prompts require the owning Tot controls", async (t) => {
  for (const prompt of ["x".repeat(12001), "", "🦊".repeat(6000)]) {
    const f = fixture(t);
    f.update({
      ...f.projection(),
      turnItems: f.projection().turnItems.map((item) => ({ ...item, prompt })),
    });
    const request = (await f.fleet.invoke({ ...f.base, operation: "request" }, "peer", false)) as {
      respondable: boolean;
      prompt: string;
      reason: string;
    };
    assert.equal(request.respondable, false);
    assert.ok(Buffer.byteLength(request.prompt) <= 12000);
    assert.match(request.reason, /full approval prompt/);
  }
});

test("a connection to the separate T3 app cannot service a Tot host operation", async (t) => {
  const f = fixture(t);
  f.store.set("connection", {
    environmentId,
    endpoint: "http://127.0.0.1:1",
    token: "fixture",
    credentialId: "external",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
  t.mock.method(f.chat.worker, "call", async () =>
    assert.fail("must not call an external backend"),
  );
  await assert.rejects(
    f.fleet.invoke({ environmentId, operation: "capabilities" }, "peer", false),
    /separate T3 app was not used/,
  );
  assert.equal(f.commands.length, 0);
});

test("capability discovery pages actual models/options and excludes provider configuration secrets", async (t) => {
  const { chat, fleet } = fixture(t);
  const models = Array.from({ length: 7 }, (_, id) => ({
    id: `model-${id}`,
    label: `Model ${id}`,
    options: [
      {
        id: "effort",
        label: "Effort",
        type: "select",
        options: [{ value: "high", label: "High" }],
      },
    ],
  }));
  t.mock.method(chat.worker, "call", async (name: string) => {
    assert.equal(name, "orchestrator_capabilities");
    return {
      providers: [
        {
          providerInstanceId: "codex",
          driverKind: "codex",
          displayName: "Codex",
          canRunChildTask: true,
          constraints: [],
          models,
        },
      ],
    };
  });
  t.mock.method(chat.rpc, "config", async () => ({
    environment: { environmentId },
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        config: {
          homePath: "/private/cli",
          launchArgs: "private-value",
          environment: [{ key: "API_TOKEN", value: "private-token" }],
        },
      },
    ],
  }));
  t.mock.method(chat.rpc, "shellSnapshot", async () => {
    assert.fail("capability reads do not load thread history");
  });
  const providers = (await fleet.invoke(
    { environmentId, operation: "capabilities" },
    "peer",
    false,
  )) as { providers: { authStatus: string }[] };
  assert.equal(providers.providers[0]?.authStatus, "authenticated");
  assert.ok(!JSON.stringify(providers).includes("private"));
  const first = (await fleet.invoke(
    { environmentId, operation: "capabilities", providerId: "codex" },
    "peer",
    false,
  )) as { models: typeof models; nextCursor: number };
  assert.deepEqual(first.models[0]?.options, models[0]?.options);
  assert.equal(first.models.length, 5);
  assert.equal(first.nextCursor, 5);
  const last = (await fleet.invoke(
    { environmentId, operation: "capabilities", providerId: "codex", cursor: first.nextCursor },
    "peer",
    false,
  )) as { models: typeof models; nextCursor: null };
  assert.equal(last.models.length, 2);
  assert.equal(last.nextCursor, null);
});
