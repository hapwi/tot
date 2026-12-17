import { InterruptedRpc } from "../src/t3.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { ActAs } from "../src/act-as.ts";
import { bindActingFor } from "../src/acting-for.ts";
import { projectBotBinding } from "../src/chat/project-bots.ts";
import {
  PersonaCollaboration,
  personaConsultationResults,
} from "../src/chat/persona-collaboration.ts";
import {
  nativeMessage,
  nativeProjection,
  nativeRun,
  nativeThread,
} from "./fixtures/native-projection.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-consultation-"));
  const store = new Store(directory);
  const actAs = new ActAs(directory, store);
  for (const id of ["lead", "calendar", "finance", "travel", "health"])
    actAs.save({
      id,
      name: id,
      description: `${id} job`,
      instructions: `${id} saved instructions`,
    });
  actAs.bindThread("lead", "persona");
  const session = { id: "session", epoch: "epoch", environmentId: "native" };
  const projection = nativeProjection({
    thread: nativeThread("persona", {
      projectId: "scratch",
      creationSource: "server",
      activeProviderThreadId: "provider",
    }),
    runs: [
      nativeRun("run", "persona", "running", {
        userMessageId: "request",
        providerThreadId: "provider",
        modelSelection: { instanceId: "fixture", model: "fixture-model" },
      }),
    ],
    providerThreads: [
      {
        id: "provider",
        providerInstanceId: "fixture",
        providerSessionId: "session-provider",
      } as ChatProjection["providerThreads"][number],
    ],
  });
  store.set("persona-browser-input:persona:request", { sourceWorkId: "original-work" });
  const claims = {
    environmentId: "native",
    threadId: "persona",
    providerInstanceId: "fixture",
    runtimeProviderSessionId: "session-provider",
  };
  const calls: Record<string, unknown>[] = [];
  const result = {
    content: [],
    structuredContent: {
      taskId: "task",
      childThreadId: "helper",
      status: "completed",
      summary: "Peer advice",
    },
  };
  const nativeMcp = {
    childScope: async () => projection,
    catalog: async () => [{ name: "delegate_task" }],
    client: () => ({
      rpc: async (_method: string, input: Record<string, unknown>) => {
        calls.push(input);
        return result;
      },
    }),
  };
  const chat = {
    store,
    actAs,
    nativeMcp,
    requireSession: () => session,
    rpc: { request: async () => projection },
  };
  const collaboration = new PersonaCollaboration(chat as never);
  const call = (args: Record<string, unknown>) =>
    collaboration.call(claims, args, projection, () => {});
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    store,
    actAs,
    session,
    projection,
    claims,
    calls,
    result,
    nativeMcp,
    chat,
    collaboration,
    call,
  };
}

test("server-queued worker blockers retain only their accepted project request", (t) => {
  const { store } = fixture(t);
  const threadId = "tot-project-bot:project";
  const workerId = "worker";
  const parent = nativeRun("origin", threadId, "completed", { userMessageId: "request" });
  const followUp = nativeRun("report", threadId, "running", {
    ordinal: 2,
    userMessageId: "report-input",
  });
  bindActingFor(store, {
    threadId, messageId: "request", projectId: "project", environmentId: "native",
    originId: "genuine-request", route: "persona", dispatch: "accepted",
  });
  const projection = nativeProjection({
    thread: nativeThread(threadId, { projectId: "project" }),
    runs: [parent, followUp],
    subagents: [{
      id: "task", runId: parent.id, threadId, childThreadId: workerId, origin: "app_owned",
    }] as ChatProjection["subagents"],
    messages: [nativeMessage("report-input", {
      threadId, runId: followUp.id, createdBy: "agent", creationSource: "server",
      senderThreadId: workerId,
      notification: { source: { kind: "delegated_task", taskIds: ["task"] }, outcome: "updated", summary: "Worker message" },
    })],
  });
  const owner = () => projectBotBinding(store, "native", projection, followUp.id)?.originId;
  assert.equal(owner(), "genuine-request");
  projection.messages[0]!.senderThreadId = "different-worker";
  assert.equal(owner(), undefined);
});

test("persona discovery shares only names/jobs; consultation applies the saved peer skill and retains exact ownership", async (t) => {
  const f = fixture(t);
  const list = await f.call({ action: "list" });
  assert.equal(JSON.stringify(list).includes("saved instructions"), false);
  assert.equal(JSON.stringify(list).includes('"id":"lead"'), false);
  const directory = list.structuredContent as {
    personas: { id: string; name: string; job: string }[];
  };
  assert.deepEqual(directory.personas[0], {
    id: "calendar",
    name: "calendar",
    job: "calendar job",
  });
  const args = { action: "consult", id: "calendar", task: "Compare these two meeting times." };
  assert.deepEqual(await f.call(args), f.result);
  const forwarded = f.calls[0]!.arguments as Record<string, unknown>;
  assert.match(String(forwarded.task), /calendar saved instructions/);
  assert.match(String(forwarded.task), /Do not delegate.*change accounts/);
  assert.match(String(forwarded.task), /Compare these two meeting times/);
  assert.equal(forwarded.mode, "wait");
  assert.equal(forwarded.runtimeMode, "approval-required", "consultation never inherits edit-enabled modes");
  assert.deepEqual(
    forwarded.target,
    { providerInstanceId: "fixture", model: "fixture-model" },
    "a peer skill cannot switch the originating provider account",
  );
  assert.equal(forwarded.forkContext, undefined);
  const receipts = f.store.get<any[]>("persona-consultations:persona")!;
  assert.equal(receipts[0].runId, "run");
  assert.equal(receipts[0].messageId, "request");
  assert.equal(receipts[0].sourceWorkId, "original-work");
  assert.equal(receipts[0].taskId, "task");
  assert.equal(receipts[0].childThreadId, "helper");
  assert.equal(
    personaConsultationResults(f.chat as never, "persona", f.projection)[0]?.peerId,
    "calendar",
  );
});

test("concurrent/restarted retries reuse native receipts and never change a peer's accepted task", async (t) => {
  const f = fixture(t);
  const args = { action: "consult", id: "calendar", task: "Give one recommendation." };
  await Promise.all([f.call(args), f.call(args)]);
  const restarted = new PersonaCollaboration(f.chat as never);
  await restarted.call(f.claims, args, f.projection, () => {});
  assert.equal(f.calls.length, 1);
  // A follow-up with a new task is its own consultation: personas can go back and forth.
  await f.call({ ...args, task: "Follow up on that recommendation." });
  assert.equal(f.calls.length, 2);
  await assert.rejects(f.call({ ...args, runId: "forged" }), /derives the request identity/);
});

test("an interrupted consultation automatically recovers once with the original receipt", async (t) => {
  const f = fixture(t);
  t.mock.method(f.nativeMcp, "client", () => ({
    rpc: async (_method: string, input: Record<string, unknown>) => {
      f.calls.push(input);
      if (f.calls.length === 1) throw new InterruptedRpc("disconnected");
      return f.result;
    },
  }));
  await f.call({ action: "consult", id: "calendar", task: "One bounded task." });
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[0], f.calls[1]);
});

test("stopping a consultation during a transport interruption prevents replay", async (t) => {
  const f = fixture(t);
  let stopped = false;
  t.mock.method(f.nativeMcp, "client", () => ({
    rpc: async (_method: string, input: Record<string, unknown>) => {
      f.calls.push(input);
      stopped = true;
      throw new InterruptedRpc("disconnected");
    },
  }));
  const args = { action: "consult", id: "calendar", task: "One bounded task." };
  await assert.rejects(f.collaboration.call(f.claims, args, f.projection, () => {
    if (stopped) throw new Error("stopped");
  }), /stopped/);
  assert.equal(f.calls.length, 1);
});

test("uncertain native dispatch replays the persisted brief and deterministic native request key", async (t) => {
  const f = fixture(t);
  let attempts = 0;
  t.mock.method(f.nativeMcp, "client", () => ({
    rpc: async (_method: string, input: Record<string, unknown>) => {
      f.calls.push(input);
      if (++attempts === 1) throw new Error("Response lost after native acceptance");
      return f.result;
    },
  }));
  const args = { action: "consult", id: "calendar", task: "One bounded task." };
  await assert.rejects(f.call(args), /Response lost/);
  await new PersonaCollaboration(f.chat as never).call(f.claims, args, f.projection, () => {});
  assert.deepEqual(f.calls[0], f.calls[1]);
});

test("a lost reply is recovered from its own projected child, without borrowing another result or redispatching", async (t) => {
  const f = fixture(t);
  t.mock.method(f.nativeMcp, "client", () => ({
    rpc: async (_method: string, input: Record<string, unknown>) => {
      f.calls.push(input);
      throw new Error("Lost native reply");
    },
  }));
  const args = { action: "consult", id: "calendar", task: "One known question." };
  await assert.rejects(f.call(args), /Lost native reply/);
  const projected = {
    id: "not-this-task", runId: "other-run", status: "completed", result: "Not this result",
  } as ChatProjection["subagents"][number];
  f.projection.subagents.push(projected);
  assert.equal(personaConsultationResults(f.chat as never, "persona", f.projection)[0]?.result, null);
  const sent = f.calls[0]?.arguments as { task: string };
  f.projection.subagents.push({
    id: "this-task", childThreadId: "this-child", runId: "run", origin: "app_owned",
    prompt: sent.task, status: "completed", result: "The exact recovered result",
  } as ChatProjection["subagents"][number]);
  const restarted = new PersonaCollaboration(f.chat as never);
  const recovered = await restarted.call(f.claims, args, f.projection, () => {});
  assert.equal(recovered.structuredContent?.taskId, "this-task");
  assert.equal(recovered.structuredContent?.result, "The exact recovered result");
  assert.equal(f.calls.length, 1);
});

test("failed child reports stay inspectable and the parent can ask an alternate specialist", async (t) => {
  const f = fixture(t);
  let n = 0;
  t.mock.method(f.nativeMcp, "client", () => ({
    rpc: async (_method: string, input: Record<string, unknown>) => {
      f.calls.push(input);
      n++;
      return { structuredContent: {
        taskId: `consult-${n}`, childThreadId: `child-${n}`,
        status: n === 1 ? "failed" : "completed", summary: n === 1 ? "Unavailable" : "Alternate result",
      } };
    },
  }));
  const args = { action: "consult", id: "calendar", task: "Check the supplied plans." };
  await f.call(args);
  const result = await f.call({ action: "status", taskId: "consult-1" });
  assert.deepEqual(result.structuredContent, {
    taskId: "consult-1", childThreadId: "child-1", status: "failed", result: "Unavailable",
  });
  await f.call({ ...args, task: "Check the supplied\nplans." });
  await f.call({ ...args, id: "finance" });
  assert.equal(f.calls.length, 2);
  assert.equal(f.store.get("stop:original-work"), null);
});

test("two outstanding handoffs bound the request across retries", async (t) => {
  const f = fixture(t);
  t.mock.method(f.nativeMcp, "client", () => ({
    rpc: async (_method: string, input: Record<string, unknown>) => {
      f.calls.push(input);
      return { structuredContent: {
        taskId: `task-${f.calls.length}`, childThreadId: `child-${f.calls.length}`,
        status: "running",
      } };
    },
  }));
  await f.call({ action: "consult", id: "calendar", task: "Check the schedule." });
  await f.call({ action: "consult", id: "travel", task: "Check the travel plan." });
  await assert.rejects(f.call({ action: "consult", id: "finance", task: "Check the budget." }), /Two specialist handoffs/);
  assert.equal(f.calls.length, 2);
});

test("self consultation, a fourth follow-up to one peer and a seventh consultation are rejected", async (t) => {
  const f = fixture(t);
  await assert.rejects(f.call({ action: "consult", id: "lead", task: "Help" }), /itself/);
  for (const task of ["Help", "Follow-up one", "Follow-up two"])
    await f.call({ action: "consult", id: "calendar", task });
  await assert.rejects(
    f.call({ action: "consult", id: "calendar", task: "Follow-up three" }),
    /three times/,
  );
  for (const [id, task] of [
    ["finance", "Help"],
    ["travel", "Help"],
    ["finance", "Again"],
  ])
    await f.call({ action: "consult", id, task });
  await assert.rejects(f.call({ action: "consult", id: "health", task: "Help" }), /six-consultation/);
  assert.equal(f.calls.length, 6);
  f.projection.messages.push(
    nativeMessage("request", {
      role: "user",
      delegatedCompletion: { parentRunId: "prior", generation: 1, taskIds: ["prior-task"] },
    }),
  );
  await assert.rejects(
    f.call({ action: "consult", id: "health", task: "Help" }),
    /completion turn/,
  );
});

test("catalog gaps cannot continue a stopped/deleted/stale consultation source", async (t) => {
  for (const change of ["stop", "source-stop", "delete", "provider", "epoch"]) {
    await t.test(change, async (t) => {
      const f = fixture(t);
      t.mock.method(f.nativeMcp, "catalog", async () => {
        if (change === "stop") f.store.set("stopped-run:run", { requestedAt: "now" });
        if (change === "source-stop") f.store.set("stop:original-work", true);
        if (change === "delete") f.actAs.delete("calendar");
        if (change === "provider")
          f.projection.providerThreads[0]!.providerSessionId = "replacement";
        if (change === "epoch") f.session.epoch = "replacement";
        return [{ name: "delegate_task" }];
      });
      await assert.rejects(
        f.call({ action: "consult", id: "calendar", task: "Help" }),
        /active|stopped|changed|deleted|old session/,
      );
      assert.equal(f.calls.length, 0);
    });
  }
});

test("a native helper is recognized before dispatch returns, and inherits original stops/deletion", async (t) => {
  const f = fixture(t);
  await f.call({ action: "consult", id: "calendar", task: "Help" });
  const saved = f.store.get<any[]>("persona-consultations:persona")![0]!;
  f.store.set("persona-consultations:persona", [
    { ...saved, childThreadId: undefined, result: undefined },
  ]);
  f.projection.subagents.push({
    id: "task",
    childThreadId: "early-child",
    prompt: saved.forwarded.task,
  } as ChatProjection["subagents"][number]);
  const child = nativeProjection({
    thread: nativeThread("early-child", {
      projectId: "scratch",
      lineage: {
        parentThreadId: "persona",
        relationshipToParent: "subagent",
        rootThreadId: "persona",
      },
    }),
  });
  const receipt = await f.collaboration.childReceipt(child);
  assert.equal(receipt?.requesterId, "lead");
  f.collaboration.assertChild(receipt!);
  f.store.set("stopped-run:run", { requestedAt: "now" });
  assert.throws(() => f.collaboration.assertChild(receipt!), /stopped/);
  f.store.set("stopped-run:run", null);
  f.actAs.delete("calendar");
  assert.throws(() => f.collaboration.assertChild(receipt!), /deleted/);
});
