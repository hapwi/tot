import test from "node:test";
import assert from "node:assert/strict";
import { outcomeSchema } from "../src/chat/outcome-review.ts";
import { Store } from "../src/store.ts";
import { Pairing } from "../src/pairing.ts";
import { WorkArea } from "../src/work-area.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { isRecord } from "../src/shared/json.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { prepareDeveloperBrief, trackedQuestionText } from "../src/chat/developer-brief.ts";
import { NativeMcp } from "../src/chat/native-mcp.ts";
import { NativeWebClient } from "../src/chat/web-client.ts";
import { nativeProjection, nativeRun, nativeThread } from "./fixtures/native-projection.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";

test("brief compiler combines accepted feedback, selects independent subsets and rejects unrelated sources, and keeps concrete criteria", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  for (const [id, created_at] of [
    ["first", "1"],
    ["second", "2"],
  ]) {
    store.put("work", {
      id,
      project_id: "__workspace__",
      coordinator_id: "tot",
      thread_id: "tot",
      run_id: "run",
      request: "Fix feedback",
      prompt: "",
      status: "running",
      created_at,
      updated_at: created_at,
    });
    store.set(`provider-input:${id}`, { nativeClient: true });
  }
  const feedback = store.all("work");
  const input = {
    intendedBehavior: "Keep completed work durations.",
    context: "Simple greetings must not move the timeline.",
    acceptanceCriteria: [
      "A greeting reserves no timer row.",
      "Real completed work retains its duration.",
    ],
  };
  const brief = prepareDeveloperBrief(store, feedback[1], {
    ...input,
    feedbackIds: ["first", "second"],
  });
  assert.deepEqual(brief.feedbackIds, ["first", "second"]);
  assert.match(brief.message, /Done when\n- A greeting/);
  assert.equal(
    prepareDeveloperBrief(store, feedback[1], { ...input, feedbackIds: ["first"] })
      .assignmentWorkId,
    "first",
  );
  assert.throws(
    () => prepareDeveloperBrief(store, feedback[1], { ...input, feedbackIds: ["other", "second"] }),
    /exact accepted Tot turn/,
  );
});

test("Tot exposes its native V2 catalog and retains live-source and credential checks", async (t) => {
  let live = true,
    sent = 0;
  const { coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  t.mock.method(chat, "requireSession", () => ({ threadId: "thread" }) as ChatProviderSession);
  t.mock.method(chat, "source", () => ({
    verify: async () => {
      if (!live) throw Error("stopped");
      return {
        thread: {
          threadId: "thread",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        provenance: { workId: "work", environmentId: "tot", threadId: "thread", runId: "run" },
      };
    },
    assertCurrent: () => {
      if (!live) throw Error("stopped");
    },
  }));
  const bridge = new NativeMcp(chat);
  t.mock.method(bridge, "client", () => ({
    rpc: async (method: string, input: Record<string, unknown>) => {
      if (method === "tools/list")
        return {
          tools: [
            { name: "preview_open" },
            { name: "html_preview" },
            { name: "html_render" },
            { name: "t3_thread_launch" },
          ],
        };
      sent++;
      return { structuredContent: input };
    },
  }));
  const binding = { workId: "work", coordinatorRunId: "run" };
  const claims = { nativeAuthorizationHeader: "private" };
  assert.deepEqual(
    (await bridge.tools(claims)).map((tool) => tool.name),
    ["preview_open", "html_preview", "html_render", "t3_thread_launch"],
  );
  await assert.rejects(
    bridge.call(binding, claims, "unadvertised_tool", {}),
    /unavailable through this gateway/,
  );
  assert.equal(sent, 0);
  const result = await bridge.call(binding, claims, "html_preview", {
    url: "http://localhost:5173",
  });
  assert.ok(isRecord((result as any).structuredContent));
  assert.equal((result as any).structuredContent.name, "html_preview");
  assert.equal(sent, 1);
  live = false;
  await assert.rejects(bridge.call(binding, claims, "preview_open", {}), /stopped/);
  assert.equal(sent, 1);
  const { coordinator: otherChat } = coordinatorFixture(t, T3ChatCoordinator);
  t.mock.method(otherChat.rpc, "runtime", () => ({ environmentId: "native" }));
  const isolated = new NativeMcp(otherChat);
  assert.throws(
    () => isolated.client({ environmentId: "regular", nativeAuthorizationHeader: "Bearer secret" }),
    /unavailable/,
  );
  assert.throws(
    () =>
      isolated.client({
        environmentId: "native",
        nativeAuthorizationHeader: `Bearer ${"x".repeat(32)}`,
      }),
    /unavailable/,
  );
});

test("project bots can dispatch a scoped subagent when native tool discovery fails", async (t) => {
  const { coordinator: chat, store } = coordinatorFixture(t, T3ChatCoordinator);
  const threadId = "tot-project-bot:catalog-fixture";
  const claims = {
    environmentId: "native", threadId, providerInstanceId: "parent-provider",
    runtimeProviderSessionId: "parent-session", nativeAuthorizationHeader: "fixture",
  };
  const projection = nativeProjection({
    thread: nativeThread(threadId),
    providerThreads: [{
      id: "provider-thread", providerInstanceId: claims.providerInstanceId,
      providerSessionId: claims.runtimeProviderSessionId,
    } as ChatProjection["providerThreads"][number]],
    runs: [nativeRun("run", threadId, "running", { providerThreadId: "provider-thread" })],
  });
  t.mock.method(chat, "requireSession", () => ({ environmentId: "native", threadId: "lead" }));
  t.mock.method(chat.personaCollaboration, "owner", () => ({ run: projection.runs[0] }));
  let lists = 0;
  let catalogReady = false;
  const calls: Record<string, unknown>[] = [];
  const bridge = new NativeMcp(chat);
  const client = {
    rpc: async (method: string, input: Record<string, unknown>) => {
      if (method === "tools/list") {
        lists++;
        if (!catalogReady) throw new Error("optional catalog unavailable");
        return { tools: [{ name: "delegate_task", inputSchema: { type: "object", required: ["task"] } }] };
      }
      calls.push(input);
      return { structuredContent: { taskId: "eval-task", childThreadId: "eval-thread" } };
    },
  };
  t.mock.method(bridge, "client", (claim: typeof claims) => {
    assert.equal(claim, claims, "forward with the exact project bot credential");
    return client;
  });
  const available = await bridge.catalog(claims);
  for (const name of ["orchestrator_capabilities", "delegate_task", "task_status", "task_cancel"])
    assert.equal(available.filter((tool) => tool.name === name).length, 1);
  assert.ok(!available.some((tool) => tool.name === "t3_thread_launch"));
  const schema = available.find((tool) => tool.name === "delegate_task")?.inputSchema;
  const properties = schema?.properties as Record<string, unknown>;
  assert.ok(properties?.worktreeBase);
  assert.ok(properties?.userEvidence);
  assert.equal(lists, 1);
  const invocation = { claims, projection, assertCurrent: () => {} };
  const target = { providerInstanceId: "judge", model: "judge-model", options: { effort: "medium" } };
  const args = { task: "Grade these anonymized diffs", role: "review", isolation: "worktree",
    clientRequestId: "blinded-judge-evaluation", target,
    worktreeBase: { type: "origin", ref: "main" },
    userEvidence: ["Grade these anonymized diffs."],
  };
  await bridge.childCall(claims, "orchestrator_capabilities", {}, invocation);
  const result = await bridge.childCall(claims, "delegate_task", args, invocation);
  assert.ok("structuredContent" in result);
  assert.equal((result.structuredContent as { taskId: string }).taskId, "eval-task");
  assert.deepEqual(calls.map((call) => call.name), ["orchestrator_capabilities", "delegate_task"]);
  const forwarded = calls[1].arguments as typeof args;
  assert.equal(forwarded.isolation, "worktree");
  assert.equal(forwarded.clientRequestId, args.clientRequestId);
  assert.deepEqual(forwarded.target, target);
  assert.deepEqual(forwarded.worktreeBase, args.worktreeBase);
  assert.deepEqual(forwarded.userEvidence, args.userEvidence);
  assert.equal(lists, 1, "calling built-ins must not depend on rediscovery");
  store.set("stopped-run:run", true);
  await assert.rejects(bridge.childCall(claims, "delegate_task", args, invocation), /no longer active/);
  assert.equal(calls.length, 2);

  catalogReady = true;
  const restored = (await bridge.catalog(claims)).filter((tool) => tool.name === "delegate_task");
  assert.equal(restored.length, 1);
  assert.deepEqual(restored[0].inputSchema, {
    type: "object", required: ["task", "outcome"], properties: { outcome: outcomeSchema },
  });
});

test("native input connects to its originating authorized client without dispatching; older and wrong-thread inputs are rejected", (t) => {
  const { store, worker, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  const receipt = { nativeClient: true, sessionId: "session", observedAt: "2026-10-19T10:00:01Z" };
  store.set("provider-input:message", receipt);
  const session: ChatProviderSession = {
    id: "session",
    backend: "tot-t3",
    epoch: "fixture",
    environmentId: "tot",
    threadId: "main",
    projectId: "project",
    state: "idle",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: {
      providerId: "fixture",
      providerTitle: "Fixture",
      modelId: "fixture",
      modelTitle: "Fixture",
    },
  };
  t.mock.method(chat, "session", () => session);
  store.put("work", {
    id: "message",
    project_id: "project",
    coordinator_id: "tot",
    request: "Question",
    prompt: "",
    status: "running",
    created_at: session.createdAt,
    updated_at: session.updatedAt,
  });
  const pairing = new Pairing(store, {
    endpoint: "http://127.0.0.1:4317",
    localOrigins: new Set(["http://127.0.0.1:4317"]),
  });
  const client = new NativeWebClient(store, chat, pairing, new Set());
  t.after(() => client.close());
  t.mock.method(client, "check", () => ({
    environmentId: "tot",
    deviceId: null,
    expiresAt: "2099-01-01T00:00:00Z",
  }));
  let bound = 0;
  const workArea = new WorkArea(store, worker, "http://127.0.0.1:4317");
  const registered = workArea.register({}, {});
  workArea.session(registered.clientToken, {}).registeredAt = Date.parse("2026-10-19T10:00:00Z");
  t.mock.method(workArea, "bind", () => {
    bound++;
  });
  const input = {
    id: "message",
    environmentId: "tot",
    threadId: "main",
    clientToken: registered.clientToken,
  };
  assert.deepEqual(client.associateInput({ headers: {} }, input, { device: null }, workArea), {
    associated: true,
  });
  assert.equal(bound, 1);
  assert.throws(
    () =>
      client.associateInput(
        { headers: {} },
        { ...input, threadId: "other" },
        { device: null },
        workArea,
      ),
    /another conversation/,
  );
  receipt.observedAt = "2026-10-19T09:59:59Z";
  store.set("provider-input:message", receipt);
  assert.deepEqual(client.associateInput({ headers: {} }, input, { device: null }, workArea), {
    associated: false,
    workId: "message",
  });
  assert.equal(bound, 1);
});

test("all provider compatibility artifacts are generated from one backend policy, including deliverable formatting and optional workflow state", async (t) => {
  const { mkdtemp, mkdir, readFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { providerInstructions } = await import("../src/provider/instructions.ts");
  const { writeSessionInstructions } = await import("../src/chat/session-instructions.ts");
  const directory = await mkdtemp(join(tmpdir(), "tot-instructions-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runtime = {
    workspace: join(directory, "internal"),
    instructionsFile: join(directory, "instructions.txt"),
  };
  await mkdir(runtime.workspace);
  const settings = new Store(join(directory, "data"));
  t.after(() => settings.close());
  settings.set("coordinator-backend", "tot-t3");
  settings.set("preferences", {
    nickname: "Tot",
    hapstack: false,
    customInstructions: "Keep my project constraints.",
  });
  settings.set("connection", { token: "DO_NOT_INCLUDE_THIS_CREDENTIAL" });
  const policy = providerInstructions(settings);
  await writeSessionInstructions(runtime, policy);
  assert.equal(await readFile(runtime.instructionsFile, "utf8"), policy.text);
  for (const file of ["AGENTS.md", "CLAUDE.md"]) {
    const generated = await readFile(join(runtime.workspace, file), "utf8");
    assert.match(generated, /Generated by Tot/);
    assert.ok(Buffer.byteLength(generated) < 500);
    assert.ok(!generated.includes(policy.text));
  }
  const representatives = [
    ["prompt request", /complete self-contained prompt in one fenced text block/],
    ["just the prompt", /output only that fenced block/],
    [
      "prompt revision",
      /preserve its established format and provide the complete revised deliverable/,
    ],
    ["ordinary conversation", /concise prose for ordinary conversation/],
    ["native results", /return verified evidence and links using native thread presentation/],
  ] as const;
  const guidance = [policy.text, ...Object.values(policy.guides)].join("\n");
  for (const [request, expected] of representatives) assert.match(guidance, expected, request);
  assert.doesNotMatch(policy.text, /tot_show_results|tot_show_preview/);
  assert.match(policy.text, /Hapstack is OFF/);
  // Native Tot Chat gets the inline-visual rule from the backend INLINE_VISUALS block.
  assert.doesNotMatch(policy.text, /html_preview then html_render themed HTML in this turn/);
  assert.doesNotMatch(policy.text, /DO_NOT_INCLUDE_THIS_CREDENTIAL/);
  assert.ok(Buffer.byteLength(policy.text) <= 12000);
  settings.set("preferences", { hapstack: true });
  const enabled = providerInstructions(settings);
  assert.notEqual(enabled.hash, policy.hash);
  assert.ok(Buffer.byteLength(enabled.text) <= 12000);
  assert.match(
    [enabled.text, ...Object.values(enabled.guides)].join("\n"),
    /An explicit full resumption of held work uses tot_agent_control release-hold/,
  );
  await writeSessionInstructions(runtime, enabled);
  assert.equal(await readFile(runtime.instructionsFile, "utf8"), enabled.text);
});

test("a brief tracks the user's questions apart from the change and returns them with every worker event", (t) => {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  store.put("work", {
    id: "policy",
    project_id: "__workspace__",
    coordinator_id: "tot",
    thread_id: "tot",
    run_id: "run",
    request:
      "Use a two-hour class window. Can admins change the fee? Are cards charged automatically?",
    prompt: "",
    status: "running",
    created_at: "1",
    updated_at: "1",
  });
  store.set("provider-input:policy", { nativeClient: true });
  const source = store.all("work")[0]!;
  const input = {
    intendedBehavior: "Classes use a two-hour cancellation window.",
    context: "Private sessions keep their current policy.",
    acceptanceCriteria: ["A class cancelled inside two hours is late."],
    feedbackIds: ["policy"],
  };
  const questions = [
    "Can an admin change the fee amount?",
    "Are card charges automatic for late cancellations?",
  ];
  const brief = prepareDeveloperBrief(store, source, { ...input, questions });
  // The worker answers current behavior first and reports answers while it implements.
  assert.match(brief.message, /^Classes use a two-hour cancellation window\./);
  assert.match(brief.message, /Questions about current behavior\n- Can an admin change the fee amount\?/);
  assert.match(
    brief.message,
    /Report evidence for each answer as you find it\. Continue independent work while checking/,
  );
  assert.deepEqual(store.get("task-questions:policy")?.questions, questions);
  assert.throws(
    () => prepareDeveloperBrief(store, source, { ...input, questions: Array(9).fill("Why?") }),
    /at most 8/,
  );

  // An answer arriving in a progress event while implementation continues is relayed, not skipped.
  const progress = trackedQuestionText(store, [
    { workId: "policy", status: "activity", update: { kind: "progress" } },
  ]);
  assert.match(progress, /Can an admin change the fee amount\?/);
  assert.match(progress, /where current behavior differs from what the user assumed/);
  assert.match(progress, /A progress report that answers one is not routine/);
  assert.equal(
    trackedQuestionText(store, [{ workId: "unrelated" }]),
    "",
    "other tasks carry no questions",
  );

  // A change-only brief tracks nothing.
  store.set("task-questions:policy", null as never);
  prepareDeveloperBrief(store, source, input);
  assert.equal(store.get("task-questions:policy") ?? null, null);
});
