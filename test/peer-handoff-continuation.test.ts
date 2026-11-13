import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import {
  nativeMessage,
  nativeProjection,
  nativeRun,
  nativeThread,
} from "./fixtures/native-projection.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { WorkerMcp } from "../src/chat/worker-mcp.ts";
import { prepareDeveloperBrief } from "../src/chat/developer-brief.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { T3ToolOutput } from "../src/shared/t3-contracts.ts";
import type { PeerHandoffSelection } from "../src/shared/routing.ts";

type Read = T3ToolOutput<"t3_thread_read">;
async function fixture(t: test.TestContext) {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "s");
  store.set("chat-native-client-since", "2026-10-20T00:00:00Z");
  store.set("chat-session:s", {
    backend: "tot-t3",
    id: "s",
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
      runtimeMode: "full-access",
    },
  } as ChatProviderSession);
  store.set("connection", { environmentId: "regular", credentialId: "grant" });
  store.set("discovery", { projects: [{ id: "project", workspaceRoot: "/project" }] });
  t.mock.method(chat, "recover", () => {});
  t.mock.method(chat, "refreshInstructions", async () => {});
  chat.synchronized = true;
  const run = nativeRun("coordinator-run", "thread", "running", { userMessageId: "original" });
  chat.receiveRun(run);
  const input = (id: string, text: string) =>
    chat.adoptNativeMessage(
      nativeMessage(id, {
        role: "user",
        createdBy: "user",
        creationSource: "web",
        runId: run.id,
        text,
        createdAt: "2026-10-20T01:00:00Z",
      }),
    );
  input("original", "Finish UI acceptance, then await integration.");
  t.mock.method(chat.rpc, "request", async () =>
    nativeProjection({
      runs: [run],
      thread: nativeThread("thread", { runtimeMode: "full-access" }),
    }),
  );
  const thread = {
    threadId: "owner",
    projectId: "project",
    latestRunId: "r3",
    activeRunId: null,
    status: "completed",
    pendingRequestCount: 0,
    parentThreadId: null,
    archived: false,
    settled: false,
    providerInstanceId: "codex",
    model: "model",
    runtimeMode: "full-access",
  } as Read["thread"];
  const runs = [1, 2, 3].map((ordinal) => ({
    runId: `r${ordinal}`,
    ordinal,
    status: "completed",
    providerInstanceId: "codex",
    model: "model",
    requestedAt: `2026-10-20T02:00:0${ordinal}Z`,
  })) as Read["recentRuns"];
  const item = (ordinal: number, type: string, text: string): Read["items"][number] => ({
    itemId: `item${ordinal}`,
    runId: `r${ordinal}`,
    type,
    text,
    createdBy: "agent",
    creationSource: ordinal === 1 ? "provider" : "mcp",
    ...(ordinal === 1 ? {} : { senderThreadId: "peer" }),
    sourceThreadId: "owner",
    visibility: "local",
    status: "completed",
    messageId: `message${ordinal}`,
    position: ordinal * 10,
    updatedAt: runs[ordinal - 1]!.requestedAt,
    textTruncated: false,
    title: null,
  });
  const items = [
    item(1, "assistant_message", "Original UI acceptance remains unfinished."),
    item(2, "user_message", "Peer acknowledgment: files reclaimed."),
    item(3, "user_message", "Peer handoff: integrate the accepted fix."),
  ];
  let pending: string[] = [];
  let afterPending = () => {};
  t.mock.method(chat.worker, "call", async (name: string, args: Record<string, unknown>) => {
    if (name === "t3_project_read") return { id: "project", workspaceRoot: "/project" };
    if (name === "orchestrator_capabilities") return { runtimeMode: "full-access" };
    if (name === "t3_pending_request_list") {
      afterPending();
      return { requestIds: pending };
    }
    assert.equal(name, "t3_thread_read");
    if (args.threadId === "peer")
      return { thread: { ...thread, threadId: "peer" }, items: [], recentRuns: [] };
    assert.equal(args.threadId, "owner");
    return {
      thread: { ...thread },
      recentRuns: runs,
      hasMore: false,
      nextPosition: null,
      items: args.itemId
        ? items.filter((item) => item.itemId === args.itemId)
        : args.view === "messages"
          ? items.filter((item) => item.position > Number(args.afterPosition))
          : [],
    };
  });
  const sends: Record<string, unknown>[] = [];
  t.mock.method(
    chat.worker,
    "rpc",
    async (method: string, input: { name?: string; arguments?: Record<string, unknown> }) => {
      if (method === "tools/list")
        return { tools: [{ name: "t3_thread_launch" }, { name: "t3_thread_send" }] };
      if (input.name === "t3_thread_send") sends.push(input.arguments!);
      return {
        structuredContent: {
          threadId: "owner",
          runId: input.name === "t3_thread_launch" ? "r1" : "r4",
          projectId: "project",
          status: "running",
        },
      };
    },
  );
  const bridge = new WorkerMcp(chat);
  await bridge.call({ workId: "original", coordinatorRunId: run.id }, "t3_thread_launch", {
    projectId: "project",
    title: "UI",
    message: prepareDeveloperBrief(store, chat.work("original"), {
      projectId: "project",
      intendedBehavior: "Finish the authorized UI acceptance.",
      context: "Original task",
      acceptanceCriteria: ["Return the accepted UI result."],
    }).message,
  });
  const originalWorker = store.get("workers:original", [])[0]!;
  const originalReceipt = store.get(originalWorker.routingReceipt! as `native-mcp:${string}`);
  const scope = "Finish the remaining UI acceptance after inspected peer handoffs.";
  input("current", scope);
  const selection: PeerHandoffSelection = {
    workId: "original",
    threadId: "owner",
    anchorRunId: "r1",
    latestRunId: "r3",
    originalTerminalItemId: "item1",
    scopeEvidence: scope,
    links: [
      { runId: "r2", itemId: "item2", senderThreadId: "peer" },
      { runId: "r3", itemId: "item3", senderThreadId: "peer" },
    ],
  };
  const dispatch = (inspect = true) => {
    const brief = prepareDeveloperBrief(store, chat.work("current"), {
      projectId: "project",
      intendedBehavior: "Finish the original UI acceptance.",
      context: "No independent task or new scope.",
      acceptanceCriteria: ["Retain original ownership and stop/permission gates."],
      ...(inspect ? { peerHandoff: selection } : {}),
    });
    return bridge.call({ workId: "current", coordinatorRunId: run.id }, "t3_thread_send", {
      threadId: "owner",
      message: brief.message,
      clientRequestId: "finish-original-v1",
    });
  };
  return {
    store,
    chat,
    thread,
    runs,
    items,
    selection,
    originalReceipt,
    originalWorker,
    dispatch,
    sends,
    pending: (ids: string[]) => {
      pending = ids;
    },
    onPending: (callback: () => void) => {
      afterPending = callback;
    },
  };
}

test("accepted original, peer ack/handoff, explicit inspection and continuation retain original proof", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.dispatch(false), /owner has moved/);
  await f.dispatch();
  assert.equal(f.sends.length, 1);
  const saved = f.store.get("workers:original", [])[0]!;
  assert.equal(saved.runId, "r4", "only the new native acceptance advances the anchor");
  const receipt = f.store.get(saved.routingReceipt! as `native-mcp:${string}`)!;
  assert.equal(receipt.peerHandoff?.anchorRunId, "r1");
  assert.equal(receipt.peerHandoff?.latestRunId, "r3");
  assert.deepEqual(receipt.peerHandoff?.links, f.selection.links);
  assert.deepEqual(
    f.store.get(f.originalWorker.routingReceipt! as `native-mcp:${string}`),
    f.originalReceipt,
  );
  assert.equal(f.originalReceipt?.accepted?.runId, "r1");
  assert.equal(receipt.assignmentWorkId, "original");
  assert.deepEqual(receipt.workflow, f.originalReceipt?.workflow);
  await f.dispatch();
  assert.equal(f.sends.length, 1, "the accepted continuation is idempotent");
});

for (const invalid of [
  "foreign-peer",
  "independent-input",
  "gap",
  "stale",
  "stop",
  "hold",
  "pending",
  "permission",
  "foreign-owner",
  "wrong-anchor",
  "source-scope",
  "late-permission",
] as const) {
  test(`peer handoff continuation rejects ${invalid} without changing original acceptance`, async (t) => {
    const f = await fixture(t);
    if (invalid === "foreign-peer") f.items[1]!.senderThreadId = "stranger";
    if (invalid === "independent-input")
      f.items.push({
        ...f.items[2]!,
        itemId: "unrelated",
        position: 31,
        createdBy: "user",
        creationSource: "web",
      });
    if (invalid === "gap") f.runs.splice(1, 1);
    if (invalid === "stale")
      f.onPending(() => {
        f.thread.latestRunId = "r4";
      });
    if (invalid === "stop") f.store.set("stopped-run:r2", true);
    if (invalid === "hold")
      f.store.set("ordered-work", {
        items: [{ workId: "original", gate: "check", title: "Await approval" }],
      });
    if (invalid === "pending") f.pending(["question"]);
    if (invalid === "permission")
      f.chat.saveSession({
        ...f.chat.requireSession(),
        selection: { ...f.chat.requireSession().selection, runtimeMode: "approval-required" },
      });
    if (invalid === "wrong-anchor") f.selection.anchorRunId = "foreign-run";
    if (invalid === "source-scope") f.selection.scopeEvidence = "Unrelated work in thread owner";
    if (invalid === "late-permission")
      f.onPending(() =>
        f.chat.saveSession({
          ...f.chat.requireSession(),
          selection: { ...f.chat.requireSession().selection, runtimeMode: "approval-required" },
        }),
      );
    if (invalid === "foreign-owner") {
      f.store.put("work", { ...f.chat.work("current"), id: "unrelated" });
      f.store.set("workers:unrelated", [{ ...f.originalWorker }]);
    }
    await assert.rejects(async () => f.dispatch(), /handoff|owner|approval|hold|scope/i);
    assert.equal(f.sends.length, 0);
    assert.equal(f.store.get("workers:original", [])[0]?.runId, "r1");
    assert.deepEqual(
      f.store.get(f.originalWorker.routingReceipt! as `native-mcp:${string}`),
      f.originalReceipt,
    );
  });
}

test("original accepted task scope authorizes peer recovery without new user IDs or scope", async (t) => {
  const f = await fixture(t);
  f.selection.scopeEvidence = "Finish UI acceptance, then await integration.";
  await f.dispatch();
  assert.equal(f.sends.length, 1);
  assert.equal(f.store.get("workers:original", [])[0]?.runId, "r4");
  assert.deepEqual(
    f.store.get(f.originalWorker.routingReceipt! as `native-mcp:${string}`),
    f.originalReceipt,
  );
});

test("an unverified original task cannot supply scope evidence", async (t) => {
  const f = await fixture(t);
  f.selection.scopeEvidence = "Finish UI acceptance, then await integration.";
  // Isolated fixture: a foreign receipt is not proof of this task's acceptance.
  const key = f.originalWorker.routingReceipt! as `native-mcp:${string}`;
  f.store.set(key, { ...f.originalReceipt!, assignmentWorkId: "another-task" });
  await assert.rejects(async () => f.dispatch(), /verified original task/);
  assert.equal(f.sends.length, 0);
});
