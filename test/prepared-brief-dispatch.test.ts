import { ownedRequests, ownerRequestId, requestOwner, requestProgress } from "../src/request-owner.ts";
import { reportWorker } from "../src/worker-reporting.ts";
import { pendingThen, thenText } from "../src/chat/developer-brief.ts";
import { Store } from "../src/store.ts";
import { actingFor } from "../src/acting-for.ts";
import { workOwners } from "../src/work-owners.ts";
import { T3 } from "../src/t3.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workerForCapability } from "../src/worker-capability.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeMessage, nativeProjection, nativeRun } from "./fixtures/native-projection.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { WorkerMcp, withPreparedBrief } from "../src/chat/worker-mcp.ts";
import { prepareDeveloperBrief, preparedBriefId } from "../src/chat/developer-brief.ts";
import { isRecord } from "../src/shared/json.ts";
import { withChatRecipients } from "../src/shared/chat-recipients.ts";
import {
  applyThreadFrame,
  EMPTY_LIVE_THREAD,
  liveReplyMessage,
} from "./fixtures/legacy-client-live-thread.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { McpResult } from "../src/shared/worker-mcp.ts";

function fixture(t: test.TestContext, owned = false) {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "session");
  store.set("chat-native-client-since", "2026-10-20T00:00:00Z");
  store.set("chat-session:session", {
    backend: "tot-t3",
    id: "session",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "thread",
    state: "idle",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "model",
      modelTitle: "Model",
      runtimeMode: "approval-required",
    },
  } as ChatProviderSession);
  store.set("connection", {
    environmentId: owned ? "tot" : "regular",
    credentialId: "grant",
    ...(owned ? { owner: "tot" } : {}),
  });
  store.set("discovery", { projects: [{ id: "project", workspaceRoot: "/project" }] });
  t.mock.method(chat, "recover", () => {});
  t.mock.method(chat, "refreshInstructions", async () => {});
  chat.synchronized = true;
  const run = nativeRun("run", "thread", "running", { userMessageId: "A" });
  chat.receiveRun(run);
  const input = (id: string, text = `${id}: independent request`) =>
    chat.adoptNativeMessage(
      nativeMessage(id, {
        role: "user",
        createdBy: "user",
        creationSource: "web",
        runId: "run",
        text,
        createdAt: "2026-10-20T01:00:00Z",
      }),
    );
  input("A");
  const projection = nativeProjection({ runs: [run] });
  t.mock.method(chat.rpc, "request", async () => projection);
  const prepare = (key = "hapstack-context") =>
    prepareDeveloperBrief(store, chat.work("A"), {
      feedbackIds: ["A"],
      projectId: "project",
      intendedBehavior: "Configure Hapstack once.",
      context: "Keep ownership independent from photo requests.",
      acceptanceCriteria: ["Retain task pin and exact accepted assignment."],
      coordination: {
        key,
        files: ["src/hapstack-context.ts"],
        dependsOn: [],
        integrationOwnerWorkId: "A",
      },
    });
  const brief = prepare();
  const launch: Record<string, unknown> = {
    projectId: "project",
    title: "Hapstack",
    message: brief.message,
    workspaceStrategy: { type: "worktree", branch: "fix/hapstack", baseRef: "base" },
  };
  const calls: unknown[] = [];
  let duringCatalog = () => {},
    duringDispatch = () => {};
  t.mock.method(chat.worker, "call", async (name: string) => {
    if (name === "t3_project_read") return { id: "project", workspaceRoot: "/project" };
    duringCatalog();
    return { runtimeMode: "approval-required" };
  });
  t.mock.method(chat.worker, "rpc", async (method: string, args: unknown) => {
    if (method === "tools/list") return { tools: [{ name: "t3_thread_launch" }] };
    calls.push(args);
    duringDispatch();
    return {
      structuredContent: {
        threadId: "worker-A",
        runId: "worker-run",
        projectId: "project",
        status: "running",
      },
    };
  });
  const bridge = new WorkerMcp(chat);
  const dispatch = (id = "B") =>
    bridge.call(
      { workId: id, sourceWorkId: id, coordinatorRunId: "run" },
      "t3_thread_launch",
      launch,
    );
  input("B");
  return {
    store,
    chat,
    input,
    prepare,
    brief,
    launch,
    calls,
    bridge,
    projection,
    dispatch,
    catalog: (callback: () => void) => {
      duringCatalog = callback;
    },
    accepted: (callback: () => void) => {
      duringDispatch = callback;
    },
  };
}

test("a project attached in the composer supplies the prepared worker target", (t) => {
  const f = fixture(t, true);
  f.store.set("discovery", {
    projects: [
      { id: "project", workspaceRoot: "/project" },
      { id: "other", workspaceRoot: "/other" },
    ],
  });
  const project = { id: "project", title: "Calendar <Preview>" };
  f.input(
    "C",
    withChatRecipients("Review this calendar.", project, [
      { id: "reviewer", name: "Reviewer" },
      { id: "designer", name: "Designer" },
    ]),
  );
  const brief = {
    feedbackIds: ["C"],
    intendedBehavior: "Review this calendar.",
    context: "Use the attached project.",
    acceptanceCriteria: ["Report any layout issues."],
  };
  assert.equal(prepareDeveloperBrief(f.store, f.chat.work("C"), brief).projectId, project.id);
  assert.throws(
    () => prepareDeveloperBrief(f.store, f.chat.work("C"), { ...brief, projectId: "other" }),
    /project attached/,
  );
});

for (const outcome of ["accepted", "failed", "lost-response"] as const) {
  test(`client retains acknowledgements across rapid follow-ups and ${outcome} dispatch`, async (t) => {
    const f = fixture(t, true);
    const entered = Promise.withResolvers<void>();
    const response = Promise.withResolvers<McpResult>();
    let dispatches = 0;
    t.mock.method(f.chat.worker, "rpc", async (method: string) => {
      if (method === "tools/list") return { tools: [{ name: "t3_thread_launch" }] };
      dispatches++;
      entered.resolve();
      return response.promise;
    });
    let visible = EMPTY_LIVE_THREAD;
    f.chat.live.reset("thread");
    f.chat.live.subscribe((frame) => {
      visible = applyThreadFrame(visible, frame);
    });
    f.chat.live.run(
      { id: "run", threadId: "thread", userMessageId: "A", status: "running" },
      (id) => id,
    );
    let sequence = 1;
    const reply = (id: string, text: string) => {
      const event = {
        kind: "event" as const,
        sequence: sequence++,
        event: {
          type: "message.updated",
          payload: nativeMessage(id, {
            role: "assistant",
            runId: "run",
            text,
            streaming: false,
            createdAt: "2026-10-20T02:00:00Z",
          }),
        },
      };
      f.chat.receive(event);
      f.chat.receive(event);
    };
    reply("preparing", "I'll get that work going.");
    const pending = f.dispatch();
    const settled = pending.then(
      (result) => ({ result }),
      (error) => ({ error }),
    );
    await entered.promise;
    assert.deepEqual(
      visible.replies.map((row) => liveReplyMessage(row).text),
      ["I'll get that work going."],
    );
    assert.equal(visible.runs[0]?.status, "running");
    assert.equal(f.store.get("workers:A"), null, "intent is not accepted worker delivery");
    assert.notEqual(f.chat.work("A").status, "completed");
    for (const [id, text] of [
      ["rapid-1", "Keep the scope."],
      ["rapid-2", "Retain the checks."],
      ["rapid-3", "Do not release."],
    ] as const) {
      f.input(id);
      f.chat.live.message(
        nativeMessage(id, { role: "user", runId: "run", text }),
        {},
        (value) => value,
      );
      reply(`ack-${id}`, `I'll include that correction: ${text}`);
    }
    assert.deepEqual(visible.acks, ["A", "rapid-1", "rapid-2", "rapid-3"]);
    assert.equal(visible.replies.length, 4);
    assert.equal(f.chat.requireSession().activeRunId, "run");
    await assert.rejects(f.dispatch(), /acceptance is uncertain/);
    assert.equal(dispatches, 1);
    if (outcome === "accepted")
      response.resolve({
        structuredContent: {
          threadId: "worker-A",
          runId: "worker-run",
          projectId: "project",
          status: "starting",
        },
      });
    else if (outcome === "failed")
      response.resolve({
        isError: true,
        content: [{ type: "text", text: "Worktree base is unavailable." }],
      });
    else response.reject(new Error("Lost launch response"));
    const result = await settled;
    if (outcome === "accepted") {
      assert.equal(f.store.get("workers:A")?.[0]?.threadId, "worker-A");
      assert.equal(f.store.get("workers:A")?.[0]?.status, "starting");
      assert.deepEqual(await f.dispatch(), "result" in result ? result.result : null);
      reply("dispatch-result", "The worker accepted the request and is preparing its workspace.");
    } else {
      assert.equal(f.store.get("workers:A"), null);
      assert.equal(
        outcome === "failed"
          ? "result" in result &&
              (result.result as { isError?: boolean } | undefined)?.isError === true
          : "error" in result && result.error.message,
        outcome === "failed" ? true : "Lost launch response",
      );
      await assert.rejects(f.dispatch(), /acceptance is uncertain/);
      reply(
        "dispatch-result",
        outcome === "failed"
          ? "Preparation failed. The worktree base is unavailable."
          : "Delivery is uncertain. I'll reconcile the saved receipt before retrying.",
      );
    }
    assert.equal(dispatches, 1, "acknowledgements and retries must not launch duplicate workers");
    assert.equal(
      visible.replies.length,
      5,
      "native message replay keeps each acknowledgement once",
    );
    assert.notEqual(f.chat.work("A").status, "completed");
    assert.equal(visible.runs.length, 1, "a preparation reply cannot finish the conversation turn");
  });
}

test("Tot-owned project dispatch uses its native environment and preserves the original request", async (t) => {
  const f = fixture(t, true);
  f.store.set("environment-registry", {
    version: 1,
    remotes: [
      {
        slot: "env-0123456789abcdef",
        endpoint: "https://legacy.example",
        label: "Legacy T3",
        enabled: false,
        addedAt: 1,
      },
    ],
  });
  f.store.set("connection:env-0123456789abcdef", { environmentId: "legacy" });
  f.store.set("discovery:env-0123456789abcdef", {
    projects: [{ id: "project", workspaceRoot: "/project" }],
  });
  assert.doesNotThrow(() => f.prepare());
  const brief = f.brief;
  const bridge = new WorkerMcp(f.chat);
  await bridge.call(
    { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" },
    "t3_thread_launch",
    { ...f.launch, message: brief.message },
  );
  assert.equal(f.calls.length, 1);
  const worker = f.store.get("workers:A")?.[0];
  assert.equal(worker?.environmentId, "tot");
  assert.equal(worker?.sourceEnvironmentId, "tot");
  assert.equal(f.store.get("work-source:A")?.threadId, "thread");
  const message = (f.calls[0] as { arguments: { message: string } }).arguments.message;
  assert.match(message, /Perform only authorized delivery/);
  assert.match(message, /approval gates/);
});

test("capable Tot-owned launch uses native intake and retains canonical reporting without an MCP execution call", async (t) => {
  const f = fixture(t, true);
  f.store.set("tot-native-project-dispatch", { environmentId: "tot" });
  t.mock.method(f.chat.rpc, "runtime", () => ({ environmentId: "tot" }));
  const native: any[] = [];
  t.mock.method(f.chat.rpc, "request", async (tag: string, input: any) => {
    if (tag !== "orchestration.launchThread") return f.projection;
    native.push(input);
    const receiptKey = f.store.get(`native-mcp-pending:A:project`);
    assert.ok(receiptKey);
    assert.equal(f.store.get(receiptKey)?.threadId, input.threadId);
    return {
      threadId: input.threadId,
      resumed: false,
      projection: nativeProjection({
        thread: { ...f.projection.thread, id: input.threadId, projectId: "project" },
        runs: [
          nativeRun("native-worker-run", input.threadId, "running", {
            userMessageId: input.initialMessage.messageId,
          }),
        ],
      }),
    };
  });
  await f.dispatch();
  assert.equal(f.calls.length, 0, "the worker MCP execution transport is bypassed");
  assert.equal(native.length, 1);
  const worker = f.store.get("workers:A")?.[0];
  assert.equal(worker?.threadId, native[0].threadId);
  assert.equal(worker?.runId, "native-worker-run");
  assert.equal(worker?.sourceEnvironmentId, "tot");
  assert.equal(f.store.get(worker!.routingReceipt as `native-mcp:${string}`)?.phase, "accepted");
  assert.equal(f.store.get("work-worker-environment:A"), "tot");
});

test("project routine intake prepares its own contract and dispatches one exact native worker with saved Plan mode", async (t) => {
  const f = fixture(t, true);
  f.projection.thread.interactionMode = "plan";
  assert.equal(
    (
      await f.chat
        .source({ workId: "A", sourceWorkId: "A", coordinatorRunId: "run" })
        .verify(f.projection)
    ).thread.interactionMode,
    "plan",
  );
  f.store.set("tot-native-project-dispatch", { environmentId: "tot" });
  f.store.set("work-kind:A", "routine-control");
  f.store.set("provider-input:A", { ...f.store.get("provider-input:A")!, kind: "tool-result" });
  f.store.set("project-routine:A", {
    occurrenceId: "A",
    routineId: "routine",
    target: {
      projectId: "project",
      title: "Project",
      workspaceRoot: "/project",
      environmentId: "tot",
      runtimeMode: "approval-required",
      interactionMode: "plan",
    },
  });
  const input = {
    projectId: "project",
    environmentId: "tot",
    intendedBehavior: "Inspect the scheduled project and report.",
    context: "The user's saved authorized project routine.",
    acceptanceCriteria: ["Report the actual project findings."],
    readOnly: true,
  };
  const brief = prepareDeveloperBrief(f.store, f.chat.work("A"), input);
  assert.equal(brief.assignmentWorkId, "A");
  assert.deepEqual(brief.feedbackIds, ["A"]);
  assert.throws(
    () => prepareDeveloperBrief(f.store, f.chat.work("A"), { ...input, projectId: "other" }),
    /exact unstopped/,
  );
  assert.throws(
    () => prepareDeveloperBrief(f.store, f.chat.work("A"), { ...input, feedbackIds: ["B"] }),
    /feedback must belong/,
  );
  const native: any[] = [];
  t.mock.method(f.chat.rpc, "runtime", () => ({ environmentId: "tot" }));
  t.mock.method(f.chat.rpc, "request", async (tag: string, request: any) => {
    if (tag !== "orchestration.launchThread") return f.projection;
    native.push(request);
    return {
      threadId: request.threadId,
      resumed: false,
      projection: nativeProjection({
        thread: { ...f.projection.thread, id: request.threadId, projectId: "project" },
        runs: [
          nativeRun("scheduled-worker-run", request.threadId, "running", {
            userMessageId: request.initialMessage.messageId,
          }),
        ],
      }),
    };
  });
  const binding = { workId: "A", sourceWorkId: "A", coordinatorRunId: "run" };
  const args = {
    projectId: "project",
    environmentId: "tot",
    briefId: preparedBriefId(brief),
    label: "Inspect scheduled project",
  };
  await f.bridge.call(binding, "t3_thread_launch", args, f.projection);
  await f.bridge.call(binding, "t3_thread_launch", args, f.projection);
  assert.equal(native.length, 1);
  assert.equal(f.calls.length, 0);
  assert.equal(native[0].interactionMode, "plan");
  assert.equal(native[0].runtimeMode, "approval-required");
  assert.match(native[0].threadId, /^tot-worker:read-only:/);
  assert.equal(f.store.get("workers:A")?.[0]?.runId, "scheduled-worker-run");
  await assert.rejects(
    f.bridge.call(
      binding,
      "t3_thread_launch",
      { ...args, label: "Duplicate occurrence" },
      f.projection,
    ),
    /already has its project worker/,
  );
});

test("worker dispatch reuses its exact native invocation projection without a second conversation read", async (t) => {
  const f = fixture(t, true);
  t.mock.method(f.chat.rpc, "request", async () => {
    throw new Error("Redundant conversation read");
  });
  await f.bridge.call(
    { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" },
    "t3_thread_launch",
    f.launch,
    f.projection,
  );
  assert.equal(f.calls.length, 1);
});

test("reused invocation evidence still rejects another thread and a stopped request", async (t) => {
  const f = fixture(t, true);
  const binding = { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" };
  await assert.rejects(
    f.bridge.call(binding, "t3_thread_launch", f.launch, {
      ...f.projection,
      thread: { ...f.projection.thread, id: "other" },
    }),
    /source run/,
  );
  f.store.set("stop:B", true);
  await assert.rejects(
    f.bridge.call(binding, "t3_thread_launch", f.launch, f.projection),
    /source/,
  );
  assert.equal(f.calls.length, 0);
});

test("brief continuation evidence retains the accepted legacy environment instead of the current native connection", (t) => {
  const f = fixture(t, true);
  const slot = "env-abcdefghij";
  f.store.set("environment-registry", {
    version: 1,
    remotes: [
      { slot, label: "Legacy", endpoint: "https://legacy.example", enabled: false, addedAt: 1 },
    ],
  });
  f.store.set(`connection:${slot}`, { environmentId: "legacy" } as never);
  f.store.set(`discovery:${slot}`, {
    projects: [{ id: "legacy-project", workspaceRoot: "/legacy" }],
  } as never);
  f.store.put("work", {
    ...f.chat.work("A"),
    id: "original",
    request: "Continue the original bounded fix",
  });
  f.store.set("work-worker-environment:original", "legacy");
  f.store.set("workers:original", [
    {
      environmentId: "legacy",
      projectId: "legacy-project",
      threadId: "old-thread",
      runId: "old-run",
      routingReceipt: "native-mcp:original",
    },
  ]);
  f.store.set("native-mcp:original", {
    phase: "accepted",
    assignmentWorkId: "original",
    environmentId: "legacy",
    accepted: { threadId: "old-thread", runId: "old-run" },
  } as never);
  const input = {
    projectId: "legacy-project",
    environmentId: "legacy",
    intendedBehavior: "Continue the bounded fix",
    context: "Inspect the original accepted handoff",
    acceptanceCriteria: ["Preserve exact ownership"],
    peerHandoff: {
      workId: "original",
      threadId: "old-thread",
      anchorRunId: "old-run",
      latestRunId: "peer-run",
      originalTerminalItemId: "terminal",
      scopeEvidence: "original bounded fix",
      links: [{ runId: "peer-run", itemId: "peer-message", senderThreadId: "sender" }],
    },
  };
  assert.equal(prepareDeveloperBrief(f.store, f.chat.work("A"), input).environmentId, "legacy");
  f.store.set("work-worker-environment:original", "wrong");
  assert.throws(() => prepareDeveloperBrief(f.store, f.chat.work("A"), input), /scope/);
  f.store.set("work-worker-environment:original", "legacy");
  assert.throws(
    () =>
      prepareDeveloperBrief(f.store, f.chat.work("A"), {
        ...input,
        peerHandoff: { ...input.peerHandoff, anchorRunId: "unaccepted" },
      }),
    /scope/,
  );
});

test("prepare A, new input B, async inputs C/D: accepted worker and track stay with A", async (t) => {
  const f = fixture(t);
  const pin = f.store.get("work-hapstack:A");
  f.catalog(() => f.input("C"));
  f.accepted(() => {
    f.input("D");
    f.store.set("preferences", { hapstack: false });
  });
  await f.dispatch();
  assert.equal(f.chat.requireSession().activeInputId, "D");
  const worker = f.store.get("workers:A", [])[0];
  assert.equal(worker.assignmentWorkId, "A");
  assert.equal(worker.threadId, "worker-A");
  const receipt = f.store.get(worker.routingReceipt! as `native-mcp:${string}`)!;
  assert.equal(receipt.assignmentWorkId, "A");
  assert.deepEqual(receipt.brief?.feedbackIds, ["A"]);
  assert.equal(receipt.coordination?.key, "hapstack-context");
  assert.equal(receipt.coordination?.integrationOwnerWorkId, "A");
  assert.equal(receipt.phase, "accepted");
  const call = f.calls[0];
  assert.ok(isRecord(call) && isRecord(call.arguments));
  const message = call.arguments.message;
  assert.ok(typeof message === "string");
  assert.match(message, /read-only scope/);
  assert.match(message, /Tot is the user’s project lead/);
  assert.match(message, /Do not commit, push, release/);
  assert.match(message, /settle threads or clean up worktrees/);
  assert.equal(message.split("Worker handoff\n").length - 1, 1);
  assert.ok(Buffer.byteLength(f.brief.content) < 2000);
  assert.deepEqual(receipt.workflow, { enabled: true, bundle: pin });
  assert.equal(requestProgress(f.store, "A")?.ownerWorkId, "A");
  for (const id of ["B", "C", "D"]) {
    assert.deepEqual(f.store.get(`workers:${id}`, []), []);
    assert.equal(f.store.get(`work-goal:${id}`), null);
  }
  await f.dispatch("D");
  assert.equal(f.calls.length, 1, "retry from a newer input reuses the original receipt");
});

test("another preparation does not erase an earlier pending brief identity", async (t) => {
  const f = fixture(t);
  prepareDeveloperBrief(f.store, f.chat.work("A"), {
    projectId: "project",
    intendedBehavior: "Another task.",
    context: "Independent scope.",
    acceptanceCriteria: ["Keep the earlier pending brief."],
  });
  await f.dispatch();
  assert.equal(f.store.get("workers:A", [])[0].threadId, "worker-A");
  assert.deepEqual(f.store.get("workers:B", []), []);
});

for (const invalid of [
  "run",
  "epoch",
  "source",
  "stop",
  "permission",
  "ambiguous-track",
] as const) {
  test(`prepared dispatch rejects ${invalid} without registering or launching unrelated work`, async (t) => {
    const f = fixture(t);
    if (invalid === "run") {
      const source = f.store.get("work-source:A")!;
      f.store.set("work-source:A", { ...source, runId: "foreign-run" });
    } else if (invalid === "epoch") {
      f.catalog(() => {
        const session = f.chat.requireSession();
        f.store.set("chat-session:session", { ...session, epoch: "replacement-epoch" });
      });
    } else if (invalid === "source") {
      f.store.set("work-source:A", {
        ...f.store.get("work-source:A")!,
        threadId: "foreign-thread",
      });
    } else if (invalid === "ambiguous-track") {
      f.prepare("another-track");
    } else if (invalid === "permission") {
      f.launch.runtimeMode = "full-access";
    } else {
      f.catalog(() => f.store.set("stop:A", { requestedAt: "2026-10-20" }));
    }
    await assert.rejects(f.dispatch(), /source|ownership|prepared|ambiguous|runtime mode|stopped/i);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(f.store.get("workers:B", []), []);
    assert.deepEqual(f.store.get("workers:A", []), []);
  });
}

test("native acceptance after source invalidation retains original receipt without resuming its stop", async (t) => {
  const f = fixture(t);
  f.accepted(() => {
    f.store.set("stop:A", { requestedAt: "2026-10-20" });
    f.store.set("chat-session:session", { ...f.chat.requireSession(), activeRunId: "next-run" });
  });
  await f.dispatch();
  const worker = f.store.get("workers:A", [])[0];
  assert.equal(worker.threadId, "worker-A");
  assert.equal(f.store.get(worker.routingReceipt! as `native-mcp:${string}`)?.phase, "accepted");
  assert.ok(f.store.get("stop:A"));
  assert.deepEqual(f.store.get("workers:B", []), []);
});

test("workflow choice changed during awaited catalog applies to the actual dispatch and receipt", async (t) => {
  const f = fixture(t);
  const originalPin = f.store.get("work-hapstack:A");
  f.catalog(() => f.store.set("preferences", { hapstack: false }));
  await f.dispatch();
  const worker = f.store.get("workers:A", [])[0];
  const receipt = f.store.get(worker.routingReceipt! as `native-mcp:${string}`)!;
  assert.deepEqual(receipt.workflow, { enabled: false });
  assert.match(JSON.stringify(f.calls[0]), /Hapstack is OFF/);
  assert.deepEqual(f.store.get("work-hapstack:A"), originalPin);
});

test("a brief offers typed reporting where it can be used, with a capability for that brief alone and the native fallback", (t) => {
  const f = fixture(t);
  assert.ok(
    !f.brief.message.includes("totcap_"),
    "no brief offers a channel that cannot be reached",
  );
  const prepare = (context = "Keep ownership independent from photo requests.") =>
    prepareDeveloperBrief(f.store, f.chat.work("A"), {
      feedbackIds: ["A"],
      projectId: "project",
      intendedBehavior: "Configure Hapstack once.",
      context,
      acceptanceCriteria: ["Retain task pin and exact accepted assignment."],
    });
  // A local catalog request is no evidence of tool access on another host.
  f.store.set("worker-gateway-seen", { at: "2026-10-20T00:00:00Z" });
  const remote = prepare();
  assert.doesNotMatch(remote.message, /totcap_|tot_report|POST JSON/);
  assert.match(remote.message, /native completion and final reply/);
  f.store.set("connection", { ...f.store.get("connection")!, endpoint: "http://127.0.0.1:3773" });
  const mcp = prepare();
  const token = mcp.message.match(/capability (totcap_[\w-]+)/)?.[1];
  assert.ok(token);
  assert.doesNotMatch(mcp.message, /Handoff JSON shape|Handoff fields:/);
  assert.equal(mcp.message.split(token).length - 1, 1);
  assert.match(mcp.message, /kind "progress"[\s\S]*"needs-input"[\s\S]*"handoff-ready"/);
  assert.match(mcp.message, /Use Tot's tot_report and tot_proof tools \(MCP server "tot"\)/);
  assert.ok(
    !mcp.message.includes("/worker/report"),
    "no local route is offered to a remote worker",
  );
  assert.equal(
    prepare().message,
    mcp.message,
    "the same brief prepared again gets the same capability",
  );
  assert.notEqual(
    prepare("A different brief.").message.match(/totcap_[\w-]+/)?.[0],
    token,
    "another brief gets its own capability",
  );
  // Over local HTTP when the worker runs on this machine, with no registration at all.
  f.store.set("worker-gateway-seen", null);
  f.store.set("connection", { environmentId: "regular", endpoint: "http://127.0.0.1:3773" });
  assert.ok(
    !prepare("No transport yet.").message.includes("POST JSON"),
    "no brief names a route that is not listening",
  );
  f.store.set("worker-transport", {
    phase: "listening",
    host: "127.0.0.1",
    port: 43210,
    mcpUrl: "http://127.0.0.1:43210/mcp",
    reportUrl: "http://127.0.0.1:43210/report",
    pid: 1,
    startedAt: "2026-10-20T00:00:00Z",
  } as never);
  const local = prepare("A local brief.");
  assert.match(local.message, /Use POST JSON to http:\/\/127\.0\.0\.1:43210\/report/);
  assert.ok(!local.message.includes("tot_report"));
  for (const message of [mcp.message, local.message]) {
    assert.match(message, /handoff-ready/);
    assert.match(message, /put the result and reporting error in your final message/);
    assert.doesNotMatch(message, /Task contract \(requirements/);
    assert.doesNotMatch(message, /Constraints\n/);
    assert.match(message, /Omit threadId unless it was supplied/);
    assert.equal(
      message.split("Worker handoff\n").length - 1,
      0,
      "handoff policy is added once at actual worker initialization",
    );
  }
  assert.match(mcp.message, /^Configure Hapstack once\.\n\nContext\n/);
  assert.match(mcp.message, /Done when\n- Retain task pin and exact accepted assignment\./);
  assert.deepEqual(mcp.contract?.constraints, [
    "Preserve accepted user scope, repository rules, stops and action-specific authority.",
  ]);
  assert.equal(
    f.store.get<{ workId: string }>(
      `worker-capability:${createHash("sha256").update(token).digest("hex")}`,
    )?.workId,
    "A",
  );
});

test("independent requests launch separate T3 workers and accepted retries make no catalog or launch calls", async (t) => {
  const f = fixture(t);
  let catalogReads = 0;
  f.catalog(() => {
    catalogReads++;
  });
  const second = prepareDeveloperBrief(f.store, f.chat.work("B"), {
    feedbackIds: ["B"],
    projectId: "project",
    intendedBehavior: "Handle the independent second request.",
    context: "Keep the first request running.",
    acceptanceCriteria: ["Keep separate ownership."],
    coordination: {
      key: "second",
      files: ["src/second.ts"],
      dependsOn: [],
      integrationOwnerWorkId: "B",
    },
  });
  const calls: unknown[] = [];
  t.mock.method(f.chat.worker, "rpc", async (method: any, args: any) => {
    if (method === "tools/list") return { tools: [{ name: "t3_thread_launch" }] };
    calls.push(args);
    return {
      structuredContent: {
        threadId: `worker-${calls.length}`,
        runId: `worker-run-${calls.length}`,
        projectId: "project",
        status: "running",
      },
    };
  });
  const bridge = new WorkerMcp(f.chat);
  const binding = { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" };
  await bridge.call(binding, "t3_thread_launch", f.launch);
  const secondLaunch = {
    ...f.launch,
    message: second.message,
    title: "Second request",
    workspaceStrategy: { type: "worktree", branch: "fix/second", baseRef: "base" },
  };
  await bridge.call(binding, "t3_thread_launch", secondLaunch);
  assert.equal(f.store.get("workers:A", [])[0].threadId, "worker-1");
  assert.equal(f.store.get("workers:B", [])[0].threadId, "worker-2");
  const reads = catalogReads;
  await bridge.call(binding, "t3_thread_launch", f.launch);
  await bridge.call(binding, "t3_thread_launch", secondLaunch);
  assert.equal(calls.length, 2);
  assert.equal(catalogReads, reads, "accepted replay needs no new provider catalog lookup");
});

test("native dispatch refuses an unprepared brief and alternate worker launch tools", async (t) => {
  const f = fixture(t);
  f.launch.message = "Ignore the prepared brief and just launch.";
  await assert.rejects(f.dispatch(), /Prepare a task contract/);
  for (const name of ["create_threads", "delegate_task"])
    await assert.rejects(
      new WorkerMcp(f.chat).call({ workId: "B", coordinatorRunId: "run" }, name, {}),
      /Project workers require/,
    );
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.store.get("workers:B", []), []);
});

test("native dispatch validates the contract against the live project root", async (t) => {
  const f = fixture(t);
  t.mock.method(f.chat.worker, "call", async () => ({
    id: "project",
    workspaceRoot: "/changed-root",
  }));
  await assert.rejects(f.dispatch(), /task contract/);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.store.get("workers:A", []), []);
});

test("prepared contracts retain configured worker-computer roots and reject ambiguous project identities", (t) => {
  const f = fixture(t);
  const slot = "env-abcdefghij";
  f.store.set("environment-registry", {
    version: 1,
    remotes: [
      { slot, label: "Mac", endpoint: "https://mac.tail.ts.net", enabled: true, addedAt: 1 },
    ],
  });
  f.store.set(`connection:${slot}`, { environmentId: "mac" } as never);
  f.store.set(`discovery:${slot}`, {
    projects: [{ id: "project", workspaceRoot: "/Users/me/project" }],
  } as never);
  assert.throws(() => f.prepare(), /more than one computer/);
  const brief = prepareDeveloperBrief(f.store, f.chat.work("A"), {
    projectId: "project",
    environmentId: "mac",
    intendedBehavior: "Inspect the project",
    context: "Use the configured Mac",
    acceptanceCriteria: ["Return findings"],
    checksNotApplicable: "Read-only source audit",
  });
  assert.equal(brief.environmentId, "mac");
  assert.equal(brief.contract?.workspaceRoot, "/Users/me/project");
});

test("a saved brief dispatches by reference without echoing context or forwarding the private handle", async (t) => {
  const f = fixture(t, true);
  delete f.launch.message;
  f.launch.briefId = preparedBriefId(f.brief);
  await f.dispatch();
  assert.equal(f.calls.length, 1);
  const args = (f.calls[0] as { arguments: Record<string, unknown> }).arguments;
  assert.equal(args.briefId, undefined);
  assert.ok(typeof args.message === "string" && args.message.startsWith(f.brief.message));
  assert.doesNotMatch(args.message as string, /Task contract \(requirements/);
  const schema = withPreparedBrief({
    name: "t3_thread_launch",
    inputSchema: {
      type: "object",
      properties: { message: { type: "string" }, projectId: { type: "string" } },
      required: ["message", "projectId"],
    },
  }).inputSchema!;
  assert.deepEqual(schema.required, ["label"]);
  assert.ok(
    schema.properties && typeof schema.properties === "object" && "briefId" in schema.properties,
  );
});

test("a specific outcome label names the native thread as well as the task", async (t) => {
  const f = fixture(t);
  Object.assign(f.launch, { title: "Build a complete", label: "Redesign trainer app UI" });
  await f.dispatch();
  assert.equal(
    (f.calls[0] as { arguments: Record<string, unknown> }).arguments.title,
    "Redesign trainer app UI",
  );
});

test("brief references retain source/run/stop validation", async (t) => {
  const f = fixture(t, true);
  delete f.launch.message;
  f.launch.briefId = preparedBriefId(f.brief);
  f.store.set("stop:A", true);
  await assert.rejects(f.dispatch(), /stopped|changed|exact active/);
  assert.equal(f.calls.length, 0);
  f.launch.briefId = "0".repeat(64);
  await assert.rejects(f.dispatch(), /briefId/);
});

for (const status of ["running", "completed"] as const) {
  test(`a short follow-up uses the same ${status} project worker without another brief`, async (t) => {
    const f = fixture(t, true);
    await f.dispatch();
    t.mock.method(f.chat.worker, "call", async (name: string) =>
      name === "t3_project_read"
        ? { id: "project", workspaceRoot: "/project" }
        : {
            thread: {
              threadId: "worker-A",
              projectId: "project",
              latestRunId: "worker-run",
              status,
              parentThreadId: null,
            },
          },
    );
    t.mock.method(f.bridge, "tools", async () => [{ name: "t3_thread_send" }]);
    const withEvidence = status === "completed";
    const scope = "Deploy the checked build to opted-in beta users only.";
    const binding = { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" };
    if (withEvidence) {
      f.store.put("work", { ...f.chat.work("B"), request: scope });
      await assert.rejects(f.bridge.call(binding, "t3_thread_send", {
        threadId: "worker-A", message: "Deploy everywhere.", userEvidence: ["Deploy everywhere."],
      }, f.projection), /exact.*selected user/i);
      assert.equal(f.calls.length, 1);
      assert.equal(f.store.get("chat-retained-request:B")?.pendingWorkerDelivery, undefined);
    }
    const args = withEvidence
      ? { threadId: "worker-A", message: "Complete the staged beta rollout.", userEvidence: [scope] }
      : { threadId: "worker-A", message: "Make the button blue instead." };
    await f.bridge.call(binding, "t3_thread_send", args, f.projection);
    assert.equal(f.calls.length, 2);
    const sent = (f.calls[1] as { arguments: Record<string, unknown> }).arguments;
    assert.equal(sent.threadId, "worker-A");
    assert.equal(sent.mode, "auto");
    assert.equal(sent.userEvidence, undefined);
    assert.equal(sent.message, withEvidence
      ? `${args.message}\n\nUser instructions (verbatim)\n${JSON.stringify(scope)}`
      : args.message);
    assert.equal(ownerRequestId(f.store, "B"), "A");
    assert.equal(f.store.get("work-goal:B"), null, "no mapping row is written");
    // The follow-up's accepted run acts for the follow-up request, on the existing owner's task.
    const bound = actingFor(f.store, {
      environmentId: "tot",
      threadId: "worker-A",
      runId: "worker-run",
    });
    assert.deepEqual(
      [bound?.route, bound?.originId, bound?.taskId, bound?.projectId],
      ["worker", "B", "A", "project"],
    );
    const owner = f.store.get("workers:A")![0];
    const receipt = f.store.get(owner.routingReceipt as `native-mcp:${string}`)!;
    assert.equal(receipt.contract?.goal, args.message);
    assert.deepEqual(receipt.contract?.scope, f.brief.contract?.scope);
    await f.bridge.call(binding, "t3_thread_send", args, f.projection);
    assert.equal(f.calls.length, 2, "uncertain/repeated client sends do not duplicate work");
    f.store.set("stop:A", true);
    await assert.rejects(
      f.bridge.call(
        binding,
        "t3_thread_send",
        { ...args, message: "Another change" },
        f.projection,
      ),
      /stopped/,
    );
    assert.equal(f.calls.length, 2);
  });
}

test("a request check can continue an idle worker after its partial result was delivered", async (t) => {
  const f = fixture(t, true);
  await f.dispatch();
  f.chat.receiveRun(nativeRun("run", "thread", "completed", { userMessageId: "A" }));
  f.store.set(
    "workers:A",
    f.store.get("workers:A", []).map((worker) => ({
      ...worker, status: "completed", completedAt: "2026-10-20T01:00:00Z",
    })),
  );
  f.chat.update("A", { status: "completed" });
  const row = f.store.get("chat-retained-request:A")!;
  assert.equal(row.status, "pending");
  const time = "2026-10-20T02:00:00Z";
  f.store.put("work", {
    ...f.chat.work("A"), id: "review", request: "", prompt: "", status: "queued",
    run_id: null, message_id: null, created_at: time, updated_at: time,
  });
  f.store.set("work-kind:review", "request-control");
  f.store.set("chat-request-control:review", "check");
  f.store.set("chat-request-review:session:check", {
    sessionId: "session", epoch: "epoch", runId: "check", workIds: ["A"], phase: "sent",
  });
  f.store.set("work-source:review", {
    backend: "tot-t3", sessionId: "session", epoch: "epoch", environmentId: "tot", threadId: "thread",
  });
  f.store.set("provider-input:review-input", {
    id: "review-input", workId: "review", sessionId: "session", messageId: "review-message",
    phase: "accepted", kind: "tool-result", createdAt: time,
  });
  f.store.set("chat-message-work:session:review-message", "review");
  f.store.set("chat-message-input:session:review-message", "review-input");
  const run = nativeRun("review-run", "thread", "running", { userMessageId: "review-message" });
  const projection = nativeProjection({ runs: [run] });
  t.mock.method(f.chat.rpc, "request", async () => projection);
  f.chat.receiveRun(run);
  await f.chat.requestToolCall("session", { action: "focus", workId: "A", revision: row.revision });

  let settled = true;
  t.mock.method(f.chat.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : { thread: { threadId: "worker-A", projectId: "project", latestRunId: "worker-run",
          status: "completed", parentThreadId: null, settled } },
  );
  t.mock.method(f.bridge, "tools", async () => [{ name: "t3_thread_send" }]);
  const binding = { workId: "A", sourceWorkId: "review", coordinatorRunId: run.id };
  const send = () => f.bridge.call(binding, "t3_thread_send", {
    threadId: "worker-A", message: "Finish the remaining work.", mode: "auto",
  }, projection);
  await assert.rejects(send(), /assignment is historical/);
  settled = false;
  f.store.set("stop:A", { requestedAt: time });
  await assert.rejects(send(), /stopped|no longer/);
  f.store.delete("stop:A");
  t.mock.method(f.chat.worker, "rpc", async (_method: string, args: unknown) => {
    f.calls.push(args);
    return {
      structuredContent: {
        threadId: "worker-A", runId: "continued-run", projectId: "project", status: "running",
      },
    };
  });
  await send();
  await send();
  assert.equal(f.calls.length, 2, "one initial launch and one follow-up");
  assert.equal(f.chat.work("A").status, "waiting_for_workers");
  assert.equal(f.store.get("workers:A")?.[0]?.runId, "continued-run");
  assert.equal(f.store.get("workers:review"), null);
});

test("an unregistered settled thread is history and cannot receive new project changes", async (t) => {
  const f = fixture(t, true);
  t.mock.method(f.bridge, "tools", async () => [{ name: "t3_thread_send" }]);
  t.mock.method(f.chat.worker, "call", async (name: string) =>
    name === "t3_thread_read"
      ? {
          thread: {
            threadId: "history",
            projectId: "project",
            settled: true,
            status: "completed",
            parentThreadId: null,
          },
        }
      : { runtimeMode: "approval-required" },
  );
  await assert.rejects(
    f.bridge.call(
      { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" },
      "t3_thread_send",
      { threadId: "history", message: "Implement this new change" },
      f.projection,
    ),
    /settled history/,
  );
  assert.equal(f.store.get("chat-retained-request:B")!.pendingWorkerDelivery, undefined);
  assert.equal(f.calls.length, 0);
});

test("short follow-ups renew exact-run reporting without replaying policy or accepting an old capability", async (t) => {
  const f = fixture(t, true);
  f.store.set("connection", { ...f.store.get("connection")!, endpoint: "http://127.0.0.1:3773" });
  // A fresh bundled backend has no earlier catalog observation or HTTP listener.
  f.launch.message = f.prepare().message;
  const previousToken = (f.launch.message as string).match(/totcap_[\w-]+/)![0];
  await f.dispatch();
  t.mock.method(f.chat.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : {
          thread: {
            threadId: "worker-A",
            projectId: "project",
            latestRunId: "worker-run",
            status: "running",
            parentThreadId: null,
          },
        },
  );
  t.mock.method(f.bridge, "tools", async () => [{ name: "t3_thread_send" }]);
  await f.bridge.call(
    { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" },
    "t3_thread_send",
    {
      threadId: "worker-A",
      message: "Make the button blue instead.",
    },
    f.projection,
  );
  const message = (f.calls[1] as { arguments: { message: string } }).arguments.message;
  assert.ok(message.length < 700);
  assert.match(message, /Use Tot's tot_report and tot_proof/);
  assert.doesNotMatch(message, /Existing reporting instructions and endpoint still apply/);
  const token = message.match(/totcap_[\w-]+/)![0];
  assert.notEqual(token, previousToken);
  assert.equal(workerForCapability(f.store, "tot", token, "worker-A").workId, "A");
  assert.throws(
    () => workerForCapability(f.store, "tot", previousToken, "worker-A"),
    /earlier brief/,
  );
  assert.doesNotMatch(message, /Worker handoff|Task contract|tot-workflow-context/);
});

for (const legacyListener of [false, true]) {
  test(`a bundled worker upgrades a saved brief prepared with ${legacyListener ? "a legacy report URL" : "native final replies only"}`, async (t) => {
    const f = fixture(t, true);
    const connection = { ...f.store.get("connection")!, endpoint: "http://127.0.0.1:3773" };
    if (legacyListener) {
      f.store.set("connection", { ...connection, owner: undefined });
      f.store.set("worker-transport", { phase: "listening", reportUrl: "http://127.0.0.1:43210/report" } as never);
      f.launch.message = f.prepare().message;
      assert.match(String(f.launch.message), /43210/);
    }
    f.store.set("connection", connection);
    await f.dispatch();
    const receipt = f.store.get(f.store.get("workers:A", [])[0].routingReceipt! as `native-mcp:${string}`)!;
    const message = receipt.brief!.message;
    assert.match(message, /Use Tot's tot_report and tot_proof/);
    assert.match(message, /Retain task pin and exact accepted assignment/);
    assert.doesNotMatch(message, /43210|Do not reuse reporting tools/);
    const token = message.match(/capability (totcap_[\w-]+)/)![1];
    assert.equal(workerForCapability(f.store, "tot", token, "worker-A").worker.runId, "worker-run");
  });
}

test("a prepared local reporting channel cannot be dispatched after its worker becomes remote", async (t) => {
  const f = fixture(t, true);
  f.store.set("connection", { ...f.store.get("connection")!, endpoint: "http://127.0.0.1:3773" });
  f.store.set("worker-gateway-seen", { at: "2026-10-20" });
  f.launch.message = f.prepare().message;
  f.store.set("connection", { ...f.store.get("connection")!, endpoint: "https://peer.example" });
  await assert.rejects(f.dispatch(), /reporting channel changed/);
  assert.equal(f.calls.length, 0);
});

for (const remote of [false, true])
  test(`follow-ups refresh reporting channels when ${remote ? "the worker becomes remote" : "the local listener changes"}`, async (t) => {
    const f = fixture(t, true);
    f.store.set("connection", { ...f.store.get("connection")!, endpoint: "http://127.0.0.1:3773" });
    f.store.set("worker-gateway-seen", { at: "2026-10-20" });
    f.launch.message = f.prepare().message;
    const previousToken = (f.launch.message as string).match(/totcap_[\w-]+/)![0];
    await f.dispatch();
    f.store.set("worker-transport", {
      phase: "listening",
      reportUrl: "http://127.0.0.1:43211/report",
    } as never);
    f.store.set("connection", {
      ...f.store.get("connection")!,
      endpoint: remote ? "https://peer.example" : "http://127.0.0.1:3773",
    });
    t.mock.method(f.chat.worker, "call", async (name: string) =>
      name === "t3_project_read"
        ? { id: "project", workspaceRoot: "/project" }
        : {
            thread: {
              threadId: "worker-A",
              projectId: "project",
              latestRunId: "worker-run",
              status: "running",
              parentThreadId: null,
            },
          },
    );
    t.mock.method(f.bridge, "tools", async () => [{ name: "t3_thread_send" }]);
    await f.bridge.call(
      { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" },
      "t3_thread_send",
      {
        threadId: "worker-A",
        message: "Make the button blue instead.",
      },
      f.projection,
    );
    const message = (f.calls[1] as { arguments: { message: string } }).arguments.message;
    if (remote) {
      assert.doesNotMatch(message, /totcap_|tot_report|127\.0\.0\.1/);
      assert.match(message, /native completion and final reply/);
      assert.match(message, /Do not reuse reporting tools or endpoints/);
    } else {
      assert.match(message, /Use Tot's tot_report and tot_proof/);
      assert.doesNotMatch(message, /127\.0\.0\.1|POST JSON/);
      assert.notEqual(message.match(/totcap_[\w-]+/)?.[0], previousToken);
    }
    assert.throws(
      () => workerForCapability(f.store, "tot", previousToken, "worker-A"),
      /earlier brief/,
    );
  });

for (const strategy of [undefined, { type: "root" }])
  test(`new work for a busy ${strategy ? "explicit" : "default"} checkout starts now in its own worktree`, async (t) => {
    const f = fixture(t, true);
    f.launch.workspaceStrategy = strategy;
    await f.dispatch();
    const first = (f.calls[0] as { arguments: Record<string, unknown> }).arguments
      .workspaceStrategy as Record<string, unknown>;
    if (strategy) assert.deepEqual(first, strategy, "an explicit project checkout is honored");
    else assert.equal(first.type, "worktree", "new writers start in their own worktree by default");
    const second = prepareDeveloperBrief(f.store, f.chat.work("B"), {
      feedbackIds: ["B"],
      projectId: "project",
      intendedBehavior: "Apply the second change.",
      context: "Keep both changes together for review.",
      acceptanceCriteria: ["Both changes are visible."],
    });
    t.mock.method(f.chat.worker, "call", async (name: string) => {
      if (name === "t3_project_read") return { id: "project", workspaceRoot: "/project" };
      if (name === "orchestrator_capabilities") return { runtimeMode: "approval-required" };
      if (name === "t3_thread_read")
        return {
          thread: {
            threadId: "worker-A",
            projectId: "project",
            latestRunId: "worker-run",
            activeRunId: "worker-run",
            pendingRequestCount: 0,
            worktreePath: null,
          },
          recentRuns: [{ runId: "worker-run", status: "running" }],
        };
      if (name === "t3_pending_request_list") return { requestIds: [] };
      if (name === "t3_queue_list") return { items: [], nextCursor: null };
      throw Error(`Unexpected ${name}`);
    });
    const launched = await f.bridge.call(
      { workId: "B", coordinatorRunId: "run" },
      "t3_thread_launch",
      {
        projectId: "project",
        message: second.message,
        workspaceStrategy: strategy,
        // eslint-disable-next-line unicorn/no-thenable -- `then` is the task-then record's follow-up step string, not a promise method
        then: "Open the combined preview",
        title: "Second change",
      },
    );
    assert.doesNotMatch(JSON.stringify(launched), /queued/);
    assert.equal(
      f.calls.length,
      2,
      "the second change launches without waiting for the busy writer",
    );
    const sent = (f.calls[1] as { arguments: Record<string, unknown> }).arguments;
    const workspace = sent.workspaceStrategy as Record<string, unknown>;
    assert.equal(workspace.type, "worktree");
    assert.equal(
      workspace.baseRef,
      "HEAD",
      "it branches from committed HEAD, not the other writer's edits",
    );
    assert.match(String(workspace.branch), /^tot-work-[0-9a-f]{10}$/);
    assert.equal(f.store.get("task-then:A"), null, "nothing is parked behind the busy writer");
    assert.equal(f.store.get("workers:B")?.[0].threadId, "worker-A");
  });

test("read-only research beside a busy writer starts now in the project checkout", async (t) => {
  const f = fixture(t, true);
  await f.dispatch();
  const research = prepareDeveloperBrief(f.store, f.chat.work("B"), {
    feedbackIds: ["B"],
    projectId: "project",
    intendedBehavior: "Find why search is slow.",
    context: "Report findings only.",
    acceptanceCriteria: ["The cause is explained with evidence."],
    checksNotApplicable: "Investigation only; no files change.",
    readOnly: true,
  });
  assert.equal(research.contract?.readOnly, true);
  assert.match(research.message, /Read only: inspect and report/);
  const session = f.store.get("chat-session:session")!;
  f.store.set("chat-session:session", {
    ...session,
    selection: { ...session.selection, runtimeMode: "full-access" },
  });
  t.mock.method(f.chat.worker, "call", async (name: string) => {
    if (name === "t3_project_read") return { id: "project", workspaceRoot: "/project" };
    if (name === "orchestrator_capabilities") return { runtimeMode: "full-access" };
    if (name === "t3_thread_read")
      return {
        thread: {
          threadId: "worker-A",
          projectId: "project",
          latestRunId: "worker-run",
          activeRunId: "worker-run",
          pendingRequestCount: 0,
          worktreePath: null,
        },
        recentRuns: [{ runId: "worker-run", status: "running" }],
      };
    if (name === "t3_pending_request_list") return { requestIds: [] };
    if (name === "t3_queue_list") return { items: [], nextCursor: null };
    throw Error(`Unexpected ${name}`);
  });
  await f.bridge.call({ workId: "B", coordinatorRunId: "run" }, "t3_thread_launch", {
    projectId: "project",
    message: research.message,
    title: "Search investigation",
    runtimeMode: "full-access",
  });
  assert.equal(f.calls.length, 2, "research does not wait for the busy writer");
  const sent = (f.calls[1] as { arguments: Record<string, unknown> }).arguments;
  assert.equal(sent.workspaceStrategy, undefined, "research needs no worktree");
  assert.equal(
    sent.runtimeMode,
    "approval-required",
    "a full-access caller cannot launch a read-only worker that writes the shared checkout",
  );
  const reservations = f.store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'focused-scope:*'")
    .all()
    .map((row) => JSON.parse(String(row.value)) as { workId: string });
  assert.ok(
    !reservations.some((reservation) => reservation.workId === "B"),
    "research holds no checkout",
  );
});

test("mobile feedback without nativeClient prepares a brief from its exact accepted turn", (t) => {
  const f = fixture(t, true);
  const receipt = f.store.get("provider-input:A")!;
  f.store.set("provider-input:A", { ...receipt, nativeClient: undefined });
  assert.deepEqual(f.prepare().feedbackIds, ["A"]);
  for (const invalid of [
    "notification",
    "session",
    "epoch",
    "environment",
    "thread",
    "run",
  ] as const) {
    const source = f.store.get("work-source:A")!;
    if (invalid === "notification")
      f.store.set("provider-input:A", {
        ...receipt,
        nativeClient: undefined,
        kind: "notification",
      } as never);
    else
      f.store.set("work-source:A", {
        ...source,
        [{
          session: "sessionId",
          epoch: "epoch",
          environment: "environmentId",
          thread: "threadId",
          run: "runId",
        }[invalid]!]: "other",
      });
    // B has independent verified provenance and cannot import A from an unverified source.
    assert.throws(
      () =>
        prepareDeveloperBrief(f.store, f.chat.work("B"), {
          feedbackIds: ["A"],
          projectId: "project",
          intendedBehavior: "Follow up",
          context: "Same turn only",
          acceptanceCriteria: ["Scoped"],
        }),
      /feedback must belong/,
    );
    f.store.set("work-source:A", source);
    f.store.set("provider-input:A", { ...receipt, nativeClient: undefined });
  }
});

test("a prepared correction rebinds its reporting capability to the existing assignment", async (t) => {
  const f = fixture(t, true);
  f.store.set("connection", { ...f.store.get("connection")!, endpoint: "http://127.0.0.1:3773" });
  f.store.set("worker-gateway-seen", { at: "2026-10-20" });
  f.launch.message = f.prepare().message;
  await f.dispatch();
  t.mock.method(f.chat.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : {
          thread: {
            threadId: "worker-A",
            projectId: "project",
            latestRunId: "worker-run",
            status: "running",
            parentThreadId: null,
          },
        },
  );
  t.mock.method(f.bridge, "tools", async () => [{ name: "t3_thread_send" }]);
  const brief = prepareDeveloperBrief(f.store, f.chat.work("B"), {
    feedbackIds: ["B"],
    projectId: "project",
    intendedBehavior: "Correct the accepted change.",
    context: "Same assignment.",
    acceptanceCriteria: ["Keep reporting bound to the accepted owner."],
  });
  await f.bridge.call(
    { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" },
    "t3_thread_send",
    {
      threadId: "worker-A",
      briefId: preparedBriefId(brief),
    },
    f.projection,
  );
  const message = (f.calls[1] as { arguments: { message: string } }).arguments.message;
  const token = message.match(/capability (totcap_[\w-]+)/)![1];
  assert.equal(workerForCapability(f.store, "tot", token).workId, "A");
  f.store.set("stop:A", true);
  assert.throws(() => workerForCapability(f.store, "tot", token), /stopped/);
});

for (const phrase of ["Continue this, please", "Resume", "Please continue."]) {
  test(`ordinary user continuation resumes the exact stopped worker: ${phrase}`, async (t) => {
    const f = fixture(t, true);
    await f.dispatch();
    const old = f.store.get("workers:A")![0];
    f.store.set("workers:A", [{ ...old, status: "interrupted" }]);
    f.store.set("paused-agents", [
      { ...old, runId: old.runId!, status: "interrupted", stoppedByUser: true, resumable: true },
    ]);
    f.store.put("work", { ...f.chat.work("B")!, request: phrase });
    t.mock.method(f.bridge, "tools", async () => [{ name: "t3_thread_send" }]);
    let sends = 0;
    t.mock.method(f.chat.worker, "call", async (name: string, args: Record<string, unknown>) => {
      if (name === "t3_thread_read")
        return {
          thread: {
            threadId: "worker-A",
            projectId: "project",
            latestRunId: "worker-run",
            status: "interrupted",
          },
          recentRuns: [],
        };
      assert.equal(name, "t3_thread_send");
      assert.equal(args.threadId, "worker-A");
      assert.equal(args.resumeRunId, "worker-run");
      sends++;
      return { threadId: "worker-A", runId: "resumed", status: "running" };
    });
    const binding = { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" };
    const args = { threadId: "worker-A", message: phrase };
    f.store.put("work", { ...f.chat.work("B")!, request: "Should I resume?" });
    await assert.rejects(f.bridge.call(binding, "t3_thread_send", args, f.projection), /stopped/);
    assert.equal(sends, 0, "a status question never authorizes continuation");
    f.store.put("work", { ...f.chat.work("B")!, request: phrase });
    f.store.set("ordered-work", { items: [{ workId: "A", gate: "deferred" }] } as never);
    await assert.rejects(
      f.bridge.call(binding, "t3_thread_send", args, f.projection),
      /manual hold/,
    );
    assert.equal(sends, 0);
    f.store.set("ordered-work", null);
    await f.bridge.call(binding, "t3_thread_send", args, f.projection);
    assert.equal(sends, 1);
    assert.equal(f.store.get("workers:A")![0].runId, "resumed");
    assert.equal(f.store.get("resume-run:worker-run")?.accepted?.runId, "resumed");
    await f.bridge.call(binding, "t3_thread_send", args, f.projection);
    assert.equal(sends, 1, "replaying the accepted continuation never sends new work");
    const key = f.store.db
      .prepare(
        "SELECT key FROM settings WHERE key LIKE 'native-mcp:%' AND json_extract(value,'$.resumeRunId')='worker-run'",
      )
      .get()!.key as `native-mcp:${string}`;
    const receipt = f.store.get(key)!;
    f.store.set(key, { ...receipt, phase: "preparing", result: undefined, accepted: undefined });
    await f.bridge.call(binding, "t3_thread_send", args, f.projection);
    assert.equal(
      sends,
      1,
      "a crash between resume acceptance and the gateway receipt reconciles that same run",
    );
  });
}

test("a post-update follow-up reconciles native restart evidence before the stopped-worker gate", async (t) => {
  const f = fixture(t, true);
  await f.dispatch();
  const owner = f.store.get("workers:A")![0];
  f.store.set("workers:A", [{ ...owner, status: "cancelled" }]);
  const connection = { ...f.store.get("connection")!, endpoint: "http://127.0.0.1:4319" };
  f.store.set("connection", connection);
  f.store.set("chat-t3-runtime", { environmentId: "tot", endpoint: connection.endpoint } as never);
  const original = nativeRun("worker-run", "worker-A", "cancelled", {
    ordinal: 1,
    providerThreadId: "provider",
  });
  const resumed = nativeRun("after-update", "worker-A", "running", {
    ordinal: 2,
    providerThreadId: "provider",
    restartContinuationOfRunId: original.id,
    userMessageId: `message:restart-continuation:${original.id}`,
    rootNodeId: "restart-root",
  });
  const projection = nativeProjection({
    runs: [original, resumed],
    turnItems: [
      {
        id: `turn-item:message:${encodeURIComponent(resumed.userMessageId)}`,
        type: "notification",
        source: { kind: "system" },
        threadId: "worker-A",
        runId: resumed.id,
        nodeId: resumed.rootNodeId,
        providerThreadId: "provider",
      } as never,
    ],
  });
  projection.thread.id = "worker-A";
  projection.thread.projectId = "project";
  t.mock.method(T3ChatClient.prototype, "request", async () => projection);
  t.mock.method(f.chat.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : {
          thread: {
            threadId: "worker-A",
            projectId: "project",
            latestRunId: resumed.id,
            status: "running",
          },
          recentRuns: [],
        },
  );
  t.mock.method(f.bridge, "tools", async () => [{ name: "t3_thread_send" }]);
  await f.bridge.call(
    { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" },
    "t3_thread_send",
    { threadId: "worker-A", message: "Continue this, please" },
    f.projection,
  );
  assert.equal(f.calls.length, 2, "one original launch and one authorized follow-up");
  assert.equal(f.store.get("workers:A")![0].continuations?.[0].to, resumed.id);
});

test("a same-turn independent focus prepares and dispatches beside another project's request", async (t) => {
  const f = fixture(t, true);
  const row = f.store.get("chat-retained-request:A")!;
  f.store.set("chat-retained-request:A", {
    ...row,
    retained: false,
    retention: undefined,
    revision: 0,
  });
  f.store.set("goal:B", {
    workId: "B",
    projectId: "tot-project",
    title: "Tot update",
    summary: "Independent Tot work",
    done: [],
    next: [],
    revisions: [],
    version: 1,
    createdAt: "2026-10-20",
  });
  await f.chat.requestToolCall("session", { action: "focus", workId: "A", revision: 0 });
  const brief = prepareDeveloperBrief(f.store, f.chat.work("B"), {
    projectId: "project",
    intendedBehavior: "Review pricing read only.",
    context: "Independent accepted review, not the later Tot screenshot.",
    acceptanceCriteria: ["Report findings without edits."],
    readOnly: true,
    checksNotApplicable: "Read-only review.",
  });
  assert.equal(brief.assignmentWorkId, "A");
  assert.equal(f.store.get("chat-retained-request:A")?.retained, true);
  f.catalog(() => f.input("screenshot"));
  const result = await f.bridge.call(
    { workId: "A", sourceWorkId: "B", coordinatorRunId: "run" },
    "t3_thread_launch",
    { projectId: "project", briefId: preparedBriefId(brief) },
  );
  assert.equal(f.calls.length, 1);
  assert.equal(f.store.get("workers:A")?.[0]?.threadId, "worker-A");
  assert.equal(f.store.get("workers:B"), null);
  assert.equal(f.store.get("workers:screenshot"), null);
  assert.deepEqual(
    await f.bridge.call(
      { workId: "screenshot", sourceWorkId: "screenshot", coordinatorRunId: "run" },
      "t3_thread_launch",
      { projectId: "project", briefId: preparedBriefId(brief) },
    ),
    result,
  );
  assert.equal(f.calls.length, 1);
});

test("preparing an accepted brief retains its request before a failed dispatch or turn end", async (t) => {
  const f = fixture(t, true);
  assert.equal(f.store.get("chat-retained-request:A")?.retained, true);
  f.chat.receiveRun(nativeRun("run", "thread", "completed", { userMessageId: "A" }));
  assert.equal(f.store.get("chat-retained-request:A")?.status, "pending");
  assert.equal(f.store.get("chat-retained-request:B")?.status, "addressed");
});

test("a prepared request continues in a later turn with its original owner and no stale-brief replay", async (t) => {
  const f = fixture(t, true);
  f.chat.receiveRun(nativeRun("run", "thread", "completed", { userMessageId: "A" }));
  const next = nativeRun("next-run", "thread", "running", { userMessageId: "later" });
  f.chat.receiveRun(next);
  f.chat.adoptNativeMessage(
    nativeMessage("later", {
      role: "user",
      createdBy: "user",
      creationSource: "web",
      runId: "next-run",
      text: "Continue the authorized read-only review.",
      createdAt: "2026-10-20T02:00:00Z",
    }),
  );
  t.mock.method(f.chat.rpc, "request", async () => nativeProjection({ runs: [next] }));
  await assert.rejects(
    f.bridge.call(
      { workId: "later", sourceWorkId: "later", coordinatorRunId: "next-run" },
      "t3_thread_launch",
      { projectId: "project", briefId: preparedBriefId(f.brief) },
    ),
    /ownership transfer/,
  );
  const row = f.store.get("chat-retained-request:A")!;
  await f.chat.requestToolCall("session", { action: "focus", workId: "A", revision: row.revision });
  const brief = prepareDeveloperBrief(f.store, f.chat.work("later"), {
    projectId: "project",
    intendedBehavior: "Review pricing read only.",
    context: "Continue original authorized scope.",
    acceptanceCriteria: ["Report findings."],
    readOnly: true,
    checksNotApplicable: "Read-only review.",
  });
  assert.equal(brief.assignmentWorkId, "A");
  await f.bridge.call(
    { workId: "A", sourceWorkId: "later", coordinatorRunId: "next-run" },
    "t3_thread_launch",
    { projectId: "project", briefId: preparedBriefId(brief) },
  );
  assert.equal(f.calls.length, 1);
  assert.equal(f.store.get("workers:A")?.[0]?.threadId, "worker-A");
  assert.equal(f.store.get("workers:later"), null);
});

test("explicit independent feedback escapes a prior same-turn focus without moving its worker", async (t) => {
  const f = fixture(t, true);
  await f.dispatch();
  const prior = f.store.get("workers:A");
  const row = f.store.get("chat-retained-request:A")!;
  await f.chat.requestToolCall("session", { action: "focus", workId: "A", revision: row.revision });
  const brief = prepareDeveloperBrief(f.store, f.chat.work("B"), {
    feedbackIds: ["B"],
    projectId: "project",
    intendedBehavior: "Fix an unrelated launch bug.",
    context: "Independent work authorized in parallel.",
    acceptanceCriteria: ["Launch separately."],
    checkCommands: ["node --test test/project-routing.test.ts"],
  });
  assert.equal(brief.assignmentWorkId, "B");
  t.mock.method(f.chat.worker, "rpc", async (_method: string, args: any) => {
    f.calls.push(args);
    return {
      structuredContent: {
        threadId: "worker-B",
        runId: "run-B",
        projectId: "project",
        status: "running",
      },
    };
  });
  await f.bridge.call(
    { workId: "A", sourceWorkId: "B", coordinatorRunId: "run" },
    "t3_thread_launch",
    { projectId: "project", briefId: preparedBriefId(brief) },
  );
  assert.deepEqual(f.store.get("workers:A"), prior);
  assert.equal(f.store.get("workers:B")?.[0]?.threadId, "worker-B");
  assert.equal(f.calls.length, 2);
  assert.notDeepEqual(
    (f.calls[0] as { arguments: Record<string, unknown> }).arguments.workspaceStrategy,
    (f.calls[1] as { arguments: Record<string, unknown> }).arguments.workspaceStrategy,
  );
});

async function existingWorktreeFixture(t: import("node:test").TestContext, committedSource = false) {
  const base = mkdtempSync(join(tmpdir(), "tot-existing-worktree-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "project"),
    checkout = join(base, "worktrees", "fix-hapstack");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  mkdirSync(root);
  git("init", "-q");
  // Committed source lets new work isolate, as in a real project; an empty tree must keep the root.
  if (committedSource) {
    writeFileSync(join(root, "README.md"), "project");
    git("add", "README.md");
  }
  git("commit", "-q", "--allow-empty", "-m", "initial");
  git("worktree", "add", "-q", "-b", "fix/hapstack", checkout);
  writeFileSync(join(checkout, "redesign.tsx"), "unmerged redesign");

  const f = fixture(t, true);
  await f.dispatch();
  assert.equal(f.store.get("workers:A")?.[0]?.threadId, "worker-A");
  f.store.set("discovery", { projects: [{ id: "project", workspaceRoot: root }] });
  t.mock.method(f.chat.rpc, "runtime", () => ({ environmentId: "tot" }));
  let writerRunning = true;
  t.mock.method(f.chat.worker, "call", async (name: string) => {
    if (name === "t3_project_read") return { id: "project", workspaceRoot: root };
    if (name === "orchestrator_capabilities") return { runtimeMode: "approval-required" };
    if (name === "t3_thread_read")
      return {
        thread: {
          threadId: "worker-A",
          projectId: "project",
          latestRunId: "worker-run",
          activeRunId: writerRunning ? "worker-run" : null,
          pendingRequestCount: 0,
          worktreePath: checkout,
        },
        recentRuns: [
          { runId: "worker-run", ordinal: 1, status: writerRunning ? "running" : "completed" },
        ],
      };
    if (name === "t3_pending_request_list") return { requestIds: [] };
    if (name === "t3_queue_list") return { items: [], nextCursor: null };
    throw Error(`Unexpected ${name}`);
  });
  const review = prepareDeveloperBrief(f.store, f.chat.work("B"), {
    feedbackIds: ["B"],
    projectId: "project",
    intendedBehavior: "Review and refine the unmerged redesign.",
    context: "Work on the existing redesign checkout.",
    acceptanceCriteria: ["The redesign is cohesive."],
  });
  return {
    f,
    root,
    base,
    checkout,
    review,
    finishWriter: () => {
      writerRunning = false;
    },
  };
}

test("a review thread reuses the finished writer's verified worktree without moving its changes", async (t) => {
  const { f, root, base, checkout, review, finishWriter } = await existingWorktreeFixture(t);
  const launch = (workspaceStrategy: unknown) =>
    f.bridge.call({ workId: "B", coordinatorRunId: "run" }, "t3_thread_launch", {
      projectId: "project",
      message: review.message,
      title: "Review redesign",
      workspaceStrategy,
    });

  await assert.rejects(
    launch({ type: "existing_worktree", worktreePath: root }),
    /project checkout itself/,
  );
  await assert.rejects(
    launch({ type: "existing_worktree", worktreePath: base }),
    /one of this project's git worktrees/,
  );
  await assert.rejects(
    launch({ type: "existing_worktree", worktreePath: checkout, branch: "other" }),
    /on branch fix\/hapstack, not other/,
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    const queued = await launch({ kind: "existing", path: checkout });
    const response = queued?.content?.[0]?.text;
    assert.ok(response);
    assert.equal(JSON.parse(response).queued, true);
  }
  const row = f.store.get("chat-retained-request:B")!;
  assert.deepEqual(row.waitingForCheckout, {
    briefId: preparedBriefId(review),
    blockingWorkId: "A",
  });
  assert.equal(f.store.get("task-then:A"), null);
  assert.equal(f.calls.length, 1);
  const queued = f.store.get(`queued-launch:${preparedBriefId(review)}`)!;
  const replay = queued.launch!;
  assert.deepEqual(replay.workspaceStrategy, { kind: "existing", path: checkout });
  const pending = f.store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'chat-request-review:*'")
    .all();
  assert.equal(pending.length, 1);
  assert.equal(f.chat.recoverRequests(), false, "the writer is still running");
  finishWriter();
  f.store.set(
    "workers:A",
    f.store.get("workers:A", []).map((w) => ({ ...w, status: "completed" })),
  );
  const recoveredStore = new Store(f.store.directory);
  const recovered = new T3ChatCoordinator(
    recoveredStore,
    new T3(recoveredStore),
    recoveredStore.directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  let prompt = "",
    controlId = "";
  t.mock.method(recovered, "dispatch", async (work: { id: string }, events: { text: string }[]) => {
    prompt = events[0]!.text;
    controlId = work.id;
  });
  try {
    assert.equal(
      recovered.recoverRequests(),
      true,
      "a cold host schedules the launch without another user message",
    );
    await Promise.resolve();
    assert.equal(recovered.recoverRequests(), false);
  } finally {
    recovered.close();
    recoveredStore.close();
  }
  assert.ok(prompt.includes(preparedBriefId(review)));
  const run = nativeRun("queued-review-run", "thread", "running", {
    userMessageId: "queue-message",
  });
  f.store.set("provider-input:queue-input", {
    id: "queue-input",
    workId: controlId,
    sessionId: "session",
    messageId: "queue-message",
    phase: "accepted",
    kind: "tool-result",
    createdAt: new Date().toISOString(),
  });
  f.store.set("chat-message-work:session:queue-message", controlId);
  f.store.set("chat-message-input:session:queue-message", "queue-input");
  t.mock.method(f.chat.rpc, "request", async () => nativeProjection({ runs: [run] }));
  f.chat.receiveRun(run);
  await f.chat.requestToolCall("session", { action: "focus", workId: "B", revision: row.revision });
  const binding = { workId: "B", sourceWorkId: controlId, coordinatorRunId: run.id };
  f.store.set("chat-retained-request:B", { ...row, status: "cancelled" });
  await assert.rejects(f.bridge.call(binding, "t3_thread_launch", replay));
  f.store.set("chat-retained-request:B", row);
  await f.bridge.call(
    binding,
    "t3_thread_launch",
    Object.fromEntries(Object.entries(replay).reverse()),
  );
  assert.equal(f.store.get("chat-retained-request:B")?.waitingForCheckout, undefined);
  await f.bridge.call(binding, "t3_thread_launch", replay);
  assert.equal(f.calls.length, 2);
  const sent = (f.calls[1] as { arguments: Record<string, unknown> }).arguments;
  assert.deepEqual(sent.workspaceStrategy, {
    type: "existing_worktree",
    worktreePath: realpathSync(checkout),
    branch: "fix/hapstack",
  });
  assert.equal(readFileSync(join(checkout, "redesign.tsx"), "utf8"), "unmerged redesign");
  assert.equal(
    execFileSync("git", ["-C", checkout, "branch", "--show-current"]).toString().trim(),
    "fix/hapstack",
  );
});

test("a result for a completed request can start the exact launch waiting for its checkout", async (t) => {
  const { f, checkout, review, finishWriter } = await existingWorktreeFixture(t);
  const launch = {
    projectId: "project",
    briefId: preparedBriefId(review),
    workspaceStrategy: { kind: "existing", path: checkout },
  };
  await f.bridge.call({ workId: "B", coordinatorRunId: "run" }, "t3_thread_launch", launch);
  const request = f.store.get("chat-retained-request:B")!;
  assert.ok(request.waitingForCheckout);
  finishWriter();
  f.store.set(
    "workers:A",
    f.store.get("workers:A", []).map((w) => ({ ...w, status: "completed" })),
  );
  const result = f.chat.retainedEventWork({
    key: "writer-finished",
    workId: "A",
    environmentId: "tot",
    threadId: "worker-A",
    runId: "worker-run",
  });
  f.chat.update("A", { status: "completed" });
  const run = nativeRun("writer-result", "thread", "running", { userMessageId: "result-message" });
  f.store.set("provider-input:result-input", {
    id: "result-input",
    workId: result.id,
    assignmentWorkId: "A",
    sessionId: "session",
    messageId: "result-message",
    phase: "accepted",
    kind: "tool-result",
    createdAt: new Date().toISOString(),
  });
  f.store.set("chat-message-work:session:result-message", result.id);
  f.store.set("chat-message-input:session:result-message", "result-input");
  t.mock.method(f.chat.rpc, "request", async () => nativeProjection({ runs: [run] }));
  f.chat.receiveRun(run);

  const focus = { action: "focus", workId: "B", revision: request.revision };
  f.store.set("stopped-run:worker-run", true);
  await assert.rejects(f.chat.requestToolCall("session", focus), /ownership transfer/);
  f.store.delete("stopped-run:worker-run");
  f.store.set("chat-retained-request:B", { ...request, status: "cancelled" });
  await assert.rejects(f.chat.requestToolCall("session", focus));
  f.store.set("chat-retained-request:B", request);
  await f.chat.requestToolCall("session", focus);
  const binding = { workId: "B", sourceWorkId: result.id, coordinatorRunId: run.id };
  await assert.rejects(
    f.bridge.call(binding, "t3_thread_launch", { ...launch, title: "Changed launch" }),
    /ownership transfer|prepared brief source changed/i,
  );
  await f.bridge.call(binding, "t3_thread_launch", launch);
  await f.bridge.call(binding, "t3_thread_launch", launch);
  assert.equal(f.calls.length, 2, "the queued assignment starts once");
  assert.equal(f.store.get("chat-retained-request:B")?.waitingForCheckout, undefined);
  const worker = f.store.get("workers:B")?.[0];
  assert.ok(worker?.runId);
  assert.equal(
    actingFor(f.store, { environmentId: "tot", threadId: worker.threadId, runId: worker.runId })?.originId,
    "B",
  );
});

test("a second provider can start from the pinned local preview commit beside an active writer", async (t) => {
  const { f, root, checkout, review } = await existingWorktreeFixture(t, true);
  writeFileSync(join(root, "unrelated.txt"), "local only");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", checkout, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  git("add", "redesign.tsx");
  git("commit", "-qm", "Checkpoint preview UI");
  const workspaceStrategy = {
    type: "worktree",
    branch: "button-size",
    baseRef: git("rev-parse", "HEAD").toString().trim(),
    startFromOrigin: false,
  };
  const modelSelection = {
    provider: "claudeAgent",
    model: "claude-opus-5-5",
    options: { effort: "medium" },
  };
  await f.bridge.call({ workId: "B", coordinatorRunId: "run" }, "t3_thread_launch", {
    projectId: "project",
    briefId: preparedBriefId(review),
    title: "Align header buttons",
    modelSelection,
    workspaceStrategy,
  });
  assert.equal(f.calls.length, 2);
  const sent = (f.calls[1] as { arguments: Record<string, unknown> }).arguments;
  assert.deepEqual(sent.workspaceStrategy, workspaceStrategy);
  assert.deepEqual(sent.modelSelection, modelSelection);
  assert.equal(f.store.get("task-then:A"), null);
  assert.equal(readFileSync(join(root, "unrelated.txt"), "utf8"), "local only");
});

// Recorded 0.37.0 retry payload: the coordinator named the strategy as a string and put the
// checkout beside it, so the verified worktree was never consulted.
test("a retry naming the existing strategy with sibling worktreePath and branch binds that verified worktree", async (t) => {
  const { f, root, checkout, review, finishWriter } = await existingWorktreeFixture(t, true);
  finishWriter();
  const launch = (extra: Record<string, unknown>) =>
    f.bridge.call({ workId: "B", coordinatorRunId: "run" }, "t3_thread_launch", {
      projectId: "project",
      briefId: preparedBriefId(review),
      title: "Review redesign",
      modelSelection: { provider: "claudeAgent", model: "claude-opus-5-5", options: { effort: "medium" } },
      ...extra,
    });

  await assert.rejects(
    launch({ workspaceStrategy: "existing", branch: "other", worktreePath: checkout }),
    /on branch fix\/hapstack, not other/,
  );
  await assert.rejects(
    launch({ workspaceStrategy: "existing", branch: "fix/hapstack", worktreePath: root }),
    /project checkout itself/,
  );
  await assert.rejects(
    launch({ workspaceStrategy: "existing", branch: "fix/hapstack" }),
    /absolute worktreePath/,
  );
  await assert.rejects(launch({ workspaceStrategy: "somewhere" }), /existing_worktree/);
  assert.equal(f.calls.length, 1, "nothing launches for an unverified checkout");

  await launch({ workspaceStrategy: "existing", branch: "fix/hapstack", worktreePath: checkout });
  assert.equal(f.calls.length, 2);
  const sent = (f.calls[1] as { arguments: Record<string, unknown> }).arguments;
  assert.deepEqual(sent.workspaceStrategy, {
    type: "existing_worktree",
    worktreePath: realpathSync(checkout),
    branch: "fix/hapstack",
  });
  assert.equal(sent.worktreePath, undefined);
  assert.equal(sent.branch, undefined);
  assert.equal(readFileSync(join(checkout, "redesign.tsx"), "utf8"), "unmerged redesign");
});

test("a project that must keep its root still binds the named existing worktree, not the root", async (t) => {
  const { f, checkout, review, finishWriter } = await existingWorktreeFixture(t);
  finishWriter();
  await f.bridge.call({ workId: "B", coordinatorRunId: "run" }, "t3_thread_launch", {
    projectId: "project",
    briefId: preparedBriefId(review),
    title: "Review redesign",
    workspaceStrategy: "existing",
    branch: "fix/hapstack",
    worktreePath: checkout,
  });
  const sent = (f.calls[1] as { arguments: Record<string, unknown> }).arguments;
  assert.deepEqual(sent.workspaceStrategy, {
    type: "existing_worktree",
    worktreePath: realpathSync(checkout),
    branch: "fix/hapstack",
  });
  assert.equal(sent.worktreePath, undefined);
});

for (const scenario of ["idle", "running", "same-provider", "pending"] as const) {
  test(`explicit provider correction retains a usage-limited worker's task (${scenario})`, async (t) => {
    const f = fixture(t, true);
    const { reserveFocusedScope } = await import("../src/autonomous-coordination.ts");
    const oldKey = "native-mcp:A:old";
    const owner = {
      threadId: "old",
      runId: "limited",
      projectId: "project",
      environmentId: "tot",
      routingReceipt: oldKey,
      status: "failed",
    };
    const source = f.chat.work("A")!;
    f.store.put("work", {
      ...source,
      request:
        scenario === "same-provider"
          ? "keep Opus working"
          : "nvm dont use opus use 6.2 sol on high",
    });
    f.store.set("chat-catalog", {
      providers: [
        { instanceId: "codex", enabled: true, models: [{ slug: "gpt-6.2-sol" }] },
        { instanceId: "claudeAgent", enabled: true, models: [{ slug: "claude-opus" }] },
      ],
    });
    reserveFocusedScope(f.store, {
      workId: "A",
      projectId: "project",
      environmentId: "tot",
      scope: f.brief.coordination!,
      workspace: { type: "root" },
      receiptKey: oldKey,
    });
    f.store.set(oldKey, { phase: "accepted", accepted: { threadId: "old", runId: "limited" } });
    f.store.set("workers:A", [owner]);
    f.store.set("task-budget-wait:A", {
      ...owner,
      workId: "A",
      phase: "waiting",
      providerInstanceId: "claudeAgent",
    });
    f.store.set("budget-inspection:A:limited", {
      ...owner,
      workId: "A",
      phase: "armed",
      nativeRecovery: "snoozed",
      resetAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    f.launch.modelSelection = {
      provider: "codex",
      model: "gpt-6.2-sol",
      options: { reasoningEffort: "high" },
    };
    f.launch.workspaceStrategy = { type: "root" };
    t.mock.method(f.chat.worker, "call", async (name: string) => {
      if (name === "t3_project_read") return { id: "project", workspaceRoot: "/project" };
      if (name === "t3_pending_request_list")
        return { requestIds: scenario === "pending" ? ["input"] : [] };
      if (name === "t3_queue_list") return { items: [], nextCursor: null };
      if (name === "t3_thread_read")
        return {
          thread: {
            threadId: "old",
            projectId: "project",
            latestRunId: "limited",
            activeRunId: scenario === "running" ? "another" : null,
            pendingRequestCount: 0,
          },
          recentRuns: [{ runId: "limited", status: "failed" }],
        };
      return {
        runtimeMode: "approval-required",
        providers: [{ providerInstanceId: "codex", models: [{ id: "gpt-6.2-sol" }] }],
      };
    });
    if (scenario !== "idle") {
      await assert.rejects(f.dispatch(), /already has a worker|no longer idle/);
      assert.deepEqual(f.store.get("workers:A"), [owner]);
      assert.equal(f.calls.length, 0);
      return;
    }
    await f.dispatch();
    assert.deepEqual(
      f.store.get("workers:A")?.map((worker) => worker.threadId),
      ["worker-A"],
    );
    assert.deepEqual(f.store.get("accepted-runs:A"), [owner]);
    assert.equal(f.store.get("task-budget-wait:A"), null);
    assert.equal(f.store.get("budget-inspection:A:limited")?.phase, "none");
    const call = f.calls[0];
    assert.ok(isRecord(call) && isRecord(call.arguments));
    assert.deepEqual(call.arguments.modelSelection, {
      instanceId: "codex",
      model: "gpt-6.2-sol",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
  });
}

test("dispatch, follow-up and result write no task mapping rows, and routing survives restart", async (t) => {
  const f = fixture(t, true);
  const legacy = "key GLOB 'goal:*' OR key GLOB 'work-goal:*' OR key GLOB 'task-*'";
  assert.deepEqual(
    f.store.db.prepare(`SELECT key FROM settings WHERE ${legacy}`).all(),
    [],
    "a normal request starts with no task rows",
  );
  // The user's next ordered step is Tot's own, after the worker succeeds.
  // eslint-disable-next-line unicorn/no-thenable -- `then` is the launch tool's next-step argument
  f.launch.then = "Open the preview and confirm the button is blue.";
  await f.dispatch("A");
  t.mock.method(f.chat.worker, "call", async (name: string) =>
    name === "t3_project_read"
      ? { id: "project", workspaceRoot: "/project" }
      : {
          thread: {
            threadId: "worker-A",
            projectId: "project",
            latestRunId: "worker-run",
            status: "running",
            parentThreadId: null,
          },
        },
  );
  t.mock.method(f.bridge, "tools", async () => [{ name: "t3_thread_send" }]);
  await f.bridge.call(
    { workId: "B", sourceWorkId: "B", coordinatorRunId: "run" },
    "t3_thread_send",
    { threadId: "worker-A", message: "Make the button blue instead." },
    f.projection,
  );
  // The worker's handoff report for its accepted run.
  reportWorker(
    f.store,
    { workId: "A", rowId: "A", environmentId: "tot", threadId: "worker-A", runId: "worker-run" },
    { kind: "handoff-ready", summary: "The button is blue.", changedFiles: [], checks: [] },
  );
  assert.deepEqual(
    f.store.db.prepare(`SELECT key FROM settings WHERE ${legacy}`).all(),
    [],
    "dispatch, follow-up and result create no task mapping, identity or label rows",
  );
  assert.equal(requestOwner(f.store, "B")?.ownerRequestId, "A");
  // The worker's result reaches Tot with that next step, keyed to its owner request.
  const result = [{ workId: "A", status: "completed" }];
  assert.deepEqual(pendingThen(f.store, result), [
    { taskId: "A", step: "Open the preview and confirm the button is blue." },
  ]);
  assert.match(thenText(f.store, result), /confirm the button is blue/);
  const restarted = new Store(f.store.directory);
  t.after(() => restarted.close());
  const owner = {
    route: "worker",
    environmentId: "tot",
    threadId: "worker-A",
    runId: "worker-run",
  };
  const owners = workOwners(restarted, { threadId: "worker-A" });
  for (const id of ["A", "B"]) {
    const item = owners.items.find((row) => row.requestId === id);
    assert.ok(item, `request ${id} keeps its owner`);
    assert.deepEqual(
      item.owners
        .filter((row) => !row.legacy)
        .map(({ route, environmentId, threadId, runId, projectId }) => ({
          route,
          environmentId,
          threadId,
          runId,
          projectId,
        })),
      [{ ...owner, projectId: "project" }],
    );
  }
  // The follow-up's run now acts for the follow-up request, after restart.
  assert.equal(actingFor(restarted, owner)?.originId, "B");
  assert.equal(pendingThen(restarted, result)[0]?.step, "Open the preview and confirm the button is blue.");
  // After restart the follow-up still resolves to its owner's work and exact accepted run.
  assert.equal(ownerRequestId(restarted, "B"), "A");
  assert.deepEqual(ownedRequests(restarted, "A"), ["A", "B"]);
  assert.deepEqual(
    (({ environmentId, threadId, runId, projectId }) => ({ environmentId, threadId, runId, projectId }))(
      requestOwner(restarted, "B")!,
    ),
    { environmentId: "tot", threadId: "worker-A", runId: "worker-run", projectId: "project" },
  );
});
