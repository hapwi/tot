import { reviewNotice, reviewResult } from "../src/chat/outcome-review.ts";
import { outcomePrompt, outcomeWake } from "../backend/packages/shared/src/totOutcome.ts";
import { nativeTotToolName, totToolName } from "../backend/packages/shared/src/totToolNames.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { isRecord } from "../src/shared/json.ts";
import { providerInstructions } from "../src/provider/instructions.ts";
import { effectiveWorkflow, readPinnedWorkflow } from "../src/hapstack-context.ts";
import { HapstackUpdates } from "../src/hapstack-updates.ts";
import { GitHubPullRequests } from "../src/github-pull-requests.ts";
import { rememberFact } from "../src/personal-memory.ts";
import { associateRequest } from "../src/request-owner.ts";
import { ActAs } from "../src/act-as.ts";
import { RoutineScheduler } from "../src/routines.ts";
import { personaMessageId, PersonaThreads } from "../src/chat/persona-threads.ts";
import { DesktopBrowsers } from "../src/desktop-browser.ts";
import { VoiceCallThreads } from "../src/voice/call-thread.ts";
import { mainVoiceChat } from "../src/voice/main-chat.ts";
import { browserScreenshotDirectory } from "../src/artifacts.ts";
import { actingFor, bindActingFor } from "../src/acting-for.ts";
import { controlProjectWorker, dismissProjectWorker, pausedForDiscard, projectWorkerQuestions } from "../src/chat/project-worker-control.ts";
import { rememberStoppedAgent } from "../src/job-control.ts";
import {
  isTotConversationThread,
  totChatApplicationInstructions,
} from "../backend/packages/provider-core/src/server/runtimeInstructions.ts";
import { once } from "node:events";
import { createServer } from "node:http";
import { PendingInputs } from "../src/pending-input.ts";
import { InterruptedRpc, type T3 } from "../src/t3.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { TaskLifecycle } from "../src/task-lifecycle.ts";
import { taskAcceptanceScope } from "../src/task-acceptance.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import { ProjectWorkFeed } from "../src/chat/project-work-feed.ts";
import { StateProjector, changeTopics } from "../src/state-feed.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { PersonaTotMessages, type PersonaTotMessage } from "../src/chat/persona-tot-messages.ts";
import type { ChatCommand, ChatProjection, ChatSubagent } from "../src/chat/contracts.ts";
import type { AppConnections, ConnectionIdentity } from "../src/app-connections.ts";
import { taskIssueCommand } from "../src/task-issues.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { appConnectionGateway } from "../src/chat/app-connection-gateway.ts";
import {
  nativeMessage,
  nativeProjection,
  nativeProviderThread,
  nativeRun,
  nativeThread,
} from "./fixtures/native-projection.ts";

function fixture(t: test.TestContext, mainThreadId = "thread") {
  const { store, directory, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  const session: ChatProviderSession = {
    id: "session",
    backend: "tot-t3",
    epoch: "epoch",
    environmentId: "native",
    threadId: mainThreadId,
    projectId: "scratch",
    state: "running",
    activeInputId: "input",
    activeRunId: "run",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: {
      providerId: "fixture-provider",
      providerTitle: "Fixture",
      modelId: "model",
      modelTitle: "Model",
    },
  };
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "session");
  store.set("chat-session:session", session);
  store.set("chat-native-client-since", "2026-10-19");
  store.put("work", {
    id: "input",
    project_id: "__workspace__",
    coordinator_id: "tot-t3:session",
    request: "Ask Grok to research this",
    prompt: "",
    status: "running",
    thread_id: mainThreadId,
    run_id: "run",
    message_id: "input",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
  });
  store.set("work-source:input", {
    backend: "tot-t3",
    sessionId: "session",
    epoch: "epoch",
    environmentId: "native",
    threadId: mainThreadId,
    runId: "run",
    messageId: "input",
  });
  store.set("provider-input:input", {
    id: "input",
    workId: "input",
    backend: "tot-t3",
    sessionId: "session",
    messageId: "input",
    phase: "accepted",
    kind: "user",
    runId: "run",
    createdAt: "2026-10-20",
  });
  store.set("chat-message-work:session:input", "input");
  store.set("chat-message-input:session:input", "input");
  chat.synchronized = true;
  t.mock.method(chat, "recover", () => {});
  const parent = nativeProjection({
    thread: nativeThread(mainThreadId),
    runs: [
      nativeRun("run", mainThreadId, "running", {
        userMessageId: "input",
        providerThreadId: "provider-thread",
      }),
    ],
    providerThreads: [
      {
        id: "provider-thread",
        providerInstanceId: "fixture-provider",
        providerSessionId: "provider-session",
      } as ChatProjection["providerThreads"][number],
    ],
  });
  const projections = new Map([[mainThreadId, parent]]);
  t.mock.method(chat.rpc, "request", async (_tag: any, input: any) => {
    const projection = projections.get((input as { threadId: string }).threadId);
    if (!projection) throw Error("Unknown conversation");
    return projection;
  });
  const secret = "fixture-only-signing-key";
  const secretFile = join(directory, "gateway-secret");
  writeFileSync(secretFile, secret);
  t.mock.method(chat.rpc, "runtime", () => ({
    environmentId: "native",
    baseDir: directory,
    secretFile,
    workspace: directory,
  }));
  const names = [
    "orchestrator_capabilities",
    "delegate_task",
    "task_status",
    "task_cancel",
    "t3_thread_launch",
    "t3_project_create",
    "t3_project_delete",
    "t3_project_update",
    "preview_open",
    "preview_evaluate",
    "preview_snapshot",
    "preview_navigate",
    "preview_click",
    "device_list",
    "request_secret",
    "t3_thread_send",
    "t3_thread_wait",
    "t3_pending_request_list",
    "t3_pending_request_read",
    "t3_pending_request_respond",
    "t3_thread_send_attachments",
    "t3_thread_organize",
    "t3_worktree_handoff",
    "schedule_task",
    "link_pull_request",
    "link_pull_requests",
  ];
  const nativeCalls: { name: string; arguments: unknown; timeout: number | undefined }[] = [];
  const catalog = { revision: "v1", fail: false, listFail: false, projectFail: false, preview: true, delegationThreadId: "child" };
  t.mock.method(chat.nativeMcp, "client", () => ({
    rpc: async (method: any, input: any, timeout: any) => {
      if (method === "tools/list" && catalog.listFail) throw Error("Fixture discovery unavailable");
      if (method === "tools/list")
        return {
          tools: names.filter((name) => catalog.preview || !name.startsWith("preview_")).map((name) => ({
            name,
            inputSchema: {
              type: "object",
              properties:
                name === "orchestrator_capabilities" ? { search: { type: "string" } } : {},
              additionalProperties: false,
            },
          })),
        };
      nativeCalls.push({ ...(input as { name: string; arguments: unknown }), timeout });
      if ((input as { name: string }).name === "t3_project_create")
        return catalog.projectFail
          ? { isError: true, content: [{ type: "text", text: "Native project permission denied" }] }
          : {
              structuredContent: {
                id: "created-project",
                ...(input as { arguments: object }).arguments,
              },
              content: [],
            };
      if ((input as { name: string }).name === "orchestrator_capabilities")
        return catalog.fail
          ? { isError: true, content: [{ type: "text", text: "T3 unavailable" }] }
          : {
              structuredContent: { providers: ["codex", "claude"], revision: catalog.revision },
              content: [],
            };
      return {
        structuredContent: {
          taskId: "task",
          childThreadId: catalog.delegationThreadId,
          ...((input as { name: string }).name === "task_status"
            ? {
                status: "completed",
                summary: "The original Grok result",
                hasPendingChildRuns: false,
                hasPendingQuestion: false,
                sourceWorkId: "input",
              }
            : {}),
          ...(input as { arguments: object }).arguments,
          // The native send contract returns the accepted run and delivery.
          ...((input as { name: string }).name === "t3_thread_send"
            ? { runId: "child-send-run", messageId: "child-send-message",
                ...((input as { arguments: { mode?: string } }).arguments.mode === "queue"
                  ? { status: "queued", delivery: "queued" } : { status: "running", delivery: "started" }) }
            : {}),
        },
      };
    },
  }));
  const workerCalls: { name: string; input: unknown }[] = [];
  t.mock.method(chat.workerMcp, "tools", async () => [
    {
      name: "t3_thread_launch",
      description: "Launch project work",
      inputSchema: { type: "object" },
    },
  ]);
  t.mock.method(chat.workerMcp, "call", async (_binding: any, name: any, input: any) => {
    workerCalls.push({ name, input });
    return { structuredContent: { accepted: true } };
  });
  const invoke = async (
    name?: string,
    args: Record<string, unknown> = {},
    overrides: Record<string, unknown> = {},
    method = name ? "tools/call" : "tools/list",
  ) => {
    const claims = Buffer.from(
      JSON.stringify({
        environmentId: "native",
        threadId: mainThreadId,
        providerInstanceId: "fixture-provider",
        runtimeProviderSessionId: "provider-session",
        nativeAuthorizationHeader: "fixture",
        ...overrides,
      }),
    ).toString("base64url");
    const signature = createHmac("sha256", secret).update(claims).digest("base64url");
    let result: any;
    const req = { method: "POST", headers: { authorization: `Bearer ${claims}.${signature}` } };
    const res = {
      writeHead: () => {},
      end: (text: string) => {
        result = JSON.parse(text);
      },
    };
    const request = req as Parameters<typeof chat.handleMcp>[0];
    const response = res as unknown as Parameters<typeof chat.handleMcp>[1];
    const body = { id: 1, method, params: { name, arguments: args } };
    if (overrides.kind === "project-apps")
      await appConnectionGateway(chat, { tools: () => [] } as never, request, response, body, {} as never);
    else await chat.handleMcp(request, response, body);
    return result;
  };
  return {
    chat,
    store,
    session,
    parent,
    projections,
    invoke,
    nativeCalls,
    workerCalls,
    catalog,
    directory,
  };
}

test("a continued engineering request gets the same pin from workflow, guide and actual skill reads", async (t) => {
  const f = fixture(t);
  const prior = effectiveWorkflow(f.store);
  assert.ok(prior.enabled);
  f.store.set("work-hapstack-state:accepted-original", prior);
  associateRequest(f.store, "input", "accepted-original");
  const root = join(f.directory, "new-bundle");
  const entryPath = join(root, "skills/hap-mode/SKILL.md");
  const next = { ...prior.bundle, source: "app-managed" as const, root, entryPath, version: "0.7.0", commit: "b".repeat(40) };
  for (const file of ["SKILL.md", "references/runtime.md", "playbooks/bug-fix.md"]) {
    const path = join(root, "skills/hap-mode", file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `Contents of the new pin's ${file}`);
  }
  f.store.set("hapstack-effective", next);
  // The latest input could already have observed the new install before its owner was linked.
  f.store.set("work-hapstack-state:input", { enabled: true, bundle: next });
  const context = async (kind: string, query?: string) => {
    const response = await f.invoke("tot_context", { kind, ...(query ? { query } : {}) });
    return JSON.parse(response.result.content[0].text);
  };
  const read = async (file?: string) =>
    (await f.invoke("tot_skills", { action: "read", id: "hapstack:hap-mode", ...(file ? { file } : {}) })).result;
  const entry = await read();
  const runtime = await read("references/runtime.md");
  const playbook = await read("playbooks/bug-fix.md");
  const workflow = await context("workflow");
  const guide = await context("guide", "workers");
  assert.deepEqual(
    [...[entry, runtime, playbook].map((result) => result.structuredContent?.revision), workflow.commit],
    Array(4).fill(prior.bundle.commit),
  );
  assert.equal(entry.structuredContent.path, prior.bundle.entryPath);
  const catchUp = (await f.invoke("tot_skills", { action: "invoke", id: "catchup" })).result;
  assert.equal(catchUp.structuredContent?.revision, prior.bundle.commit);
  assert.equal(catchUp.structuredContent?.id, "hapstack:catch-up");
  assert.equal(catchUp.structuredContent?.local, true);
  assert.match(catchUp.content[1].text, /# Catch Up/);

  assert.match(runtime.content[1].text, /project/i);
  assert.match(playbook.content[1].text, /reproduc/i);
  assert.ok(guide.guidance.includes(prior.bundle.commit));
  assert.ok(!guide.guidance.includes(next.commit));
  assert.ok(providerInstructions(f.store).text.includes(next.commit));

  f.store.set("preferences", { hapstack: false });
  assert.equal((await context("workflow")).enabled, false);
  assert.match((await context("guide", "workers")).guidance, /Hapstack is OFF/);
  assert.equal((await read()).isError, true);
  assert.equal((await f.invoke("tot_skills", { action: "invoke", id: "catchup" })).result.isError, true);
  assert.equal((await f.invoke("tot_skills", { action: "read", id: "builtin:shadcn" })).result.structuredContent.id, "builtin:shadcn");

  f.store.set("preferences", { hapstack: true });
  f.store.delete("request-association:input");
  assert.equal((await context("workflow")).commit, next.commit, "independent input uses its own pin");
  assert.equal((await read()).content[1].text, "Contents of the new pin's SKILL.md");

  f.store.put("work", { ...f.chat.work("input")!, id: "accepted-original", status: "completed" });
  f.store.set("work-source:accepted-original", {
    ...f.store.get("work-source:input")!, runId: "previous-run", messageId: "accepted-original",
  });
  f.store.set("provider-input:input", { ...f.store.get("provider-input:input")!, nativeClient: true });
  f.store.set("chat-retained-request:accepted-original", {
    workId: "accepted-original",
    sessionId: f.session.id,
    epoch: f.session.epoch,
    threadId: f.session.threadId,
    runId: "previous-run",
    retained: true,
    status: "pending",
    revision: 1,
  });
  const focus = await f.invoke("tot_requests", { action: "focus", workId: "accepted-original", revision: 1 });
  assert.ok(!focus.result.isError, JSON.stringify(focus.result));
  assert.equal(JSON.parse(focus.result.content[0].text).focused, true);
  assert.equal((await context("workflow")).commit, prior.bundle.commit);
  assert.equal((await read()).structuredContent.revision, prior.bundle.commit);
  f.store.set("stop:accepted-original", true);
  assert.equal((await read()).isError, true);
});

test("Tot and its native workers recall only findings in their own conversation", async (t) => {
  const f = fixture(t);
  const findings = "The calendar guide is https://example.org/calendar and uses a UTC clock.";
  f.parent.messages.push(
    nativeMessage("tot-findings", { role: "assistant", text: findings }),
    nativeMessage("streaming-findings", { role: "assistant", streaming: true, text: "calendar draft" }),
    nativeMessage("other-findings", { threadId: "other", role: "assistant", text: "calendar elsewhere" }),
    nativeMessage("user-mention", { text: "Check the calendar" }),
  );
  const { result } = await f.invoke("tot_thread_findings", { query: "calendar" });
  assert.deepEqual(result.structuredContent.matches.map((match: { messageId: string }) => match.messageId), ["tot-findings"]);
  assert.equal(result.structuredContent.matches[0].excerpt, findings);
  assert.ok(result.structuredContent.matches[0].observedAt);
  const worker = nativeProjection({
    thread: nativeThread("worker", {
      lineage: { parentThreadId: "thread", relationshipToParent: "subagent", rootThreadId: "thread" },
    }),
    messages: [nativeMessage("worker-findings", {
      threadId: "worker", role: "assistant", text: "The calendar test uses a fixed clock.",
    })],
    runs: [nativeRun("worker-run", "worker", "running", { providerThreadId: "worker-provider" })],
    providerThreads: [{
      id: "worker-provider",
      providerInstanceId: "fixture-provider",
      providerSessionId: "worker-session",
    } as ChatProjection["providerThreads"][number]],
  });
  f.projections.set("worker", worker);
  const claims = { threadId: "worker", runtimeProviderSessionId: "worker-session" };
  const scoped = await f.invoke("tot_thread_findings", { query: "calendar" }, claims);
  assert.equal(scoped.result.structuredContent.matches[0].messageId, "worker-findings");
  assert.equal(scoped.result.structuredContent.matches.length, 1);
  assert.equal((await f.invoke("tot_thread_findings", { query: "calendar", threadId: "thread" }, claims)).result.isError, true);
  assert.equal((await f.invoke("tot_thread_findings", { query: "calendar" }, { ...claims, runtimeProviderSessionId: "old" })).result.isError, true);
});

test("persona handoffs retry before dispatch and reconcile an interrupted send with its exact command", async (t) => {
  const f = fixture(t);
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  t.mock.method(actAs, "threadIdsOf", () => ["tot-project-bot:calendar"]);
  f.store.set("chat-session:session", { ...f.session, state: "idle", activeInputId: null, activeRunId: null });
  const key = "persona-tot-message:calendar";
  const message: PersonaTotMessage = {
    id: "calendar", sessionId: "session", epoch: "epoch", environmentId: "native",
    personaId: "calendar", personaName: "Calendar", threadId: "tot-project-bot:calendar",
    runId: "bot-run", sourceWorkId: "input", kind: "blocked", message: "Need the verified timezone.",
    createdAt: "2026-10-20", phase: "pending",
  };
  f.store.set(key, message);
  let refreshes = 0;
  t.mock.method(f.chat, "refreshInstructions", async () => {
    if (++refreshes === 1) throw new Error("Connection dropped before dispatch");
  });
  const commands: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    const input = f.store.get(`provider-input:${f.chat.requireSession().activeInputId}`);
    assert.deepEqual(input?.command, command, "command is saved before the native dispatch");
    commands.push(command);
    if (commands.length === 1) throw new Error("Connection dropped after native dispatch");
    return { sequence: 8 };
  });
  const finish = () => new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(f.chat.personaTot.deliverNext(), true);
  await finish();
  const pending = f.store.get<PersonaTotMessage>(key)!;
  assert.equal(pending.phase, "pending");
  assert.equal(commands.length, 0);
  assert.equal(f.chat.personaTot.deliverNext(), false, "retry has backoff");
  f.store.set(key, { ...pending, nextAttemptAt: Date.now() - 1 });
  assert.equal(f.chat.personaTot.deliverNext(), true);
  await finish();
  const interrupted = f.store.get<PersonaTotMessage>(key)!;
  const active = f.chat.requireSession();
  assert.equal(interrupted.phase, "dispatching");
  assert.equal(f.store.get(`provider-input:${active.activeInputId}`)?.phase, "uncertain");
  f.chat.personaTot.close();
  const restarted = new PersonaTotMessages(f.chat);
  t.after(() => restarted.close());
  f.store.set(key, { ...interrupted, nextAttemptAt: Date.now() - 1 });
  f.store.set("stop:input", { completed: true });
  restarted.recoverActive(active);
  await finish();
  assert.equal(commands.length, 1, "the stopped request cannot replay its command");
  f.store.set("stop:input", null);
  const receiptKey = `provider-input:${active.activeInputId}` as const;
  const receipt = f.store.get(receiptKey)!;
  f.store.set(receiptKey, { ...receipt, recovery: "observe-only" });
  restarted.recoverActive(active);
  await finish();
  assert.equal(commands.length, 1, "an update-retained receipt is only observed");
  assert.equal(f.store.get<PersonaTotMessage>(key)?.phase, "dispatching");
  f.store.set(receiptKey, receipt);
  restarted.recoverActive(active);
  restarted.recoverActive(active);
  await finish();
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[1], commands[0], "the saved receipt is read with the same command");
  assert.equal(f.store.get<PersonaTotMessage>(key)?.phase, "sent");
  assert.equal(f.store.get(`provider-input:${active.activeInputId}`)?.commandSequence, 8);
});

test("a /customize chat request reads, edits and undoes the live host style through Tot's native tools", async (t) => {
  const f = fixture(t);
  const policy = providerInstructions(f.store);
  assert.match(
    policy.text,
    /\/customize changes Tot’s own interface\. Use tot_ui_theme in the current chat/,
  );
  assert.ok(Buffer.byteLength(policy.text) <= 12000);
  const request = "/customize make chat text larger";
  f.store.put("work", { ...f.chat.work("input")!, request });
  const listed = await f.invoke();
  assert.ok(listed.result.tools.some((tool: { name: string }) => tool.name === "tot_ui_theme"));
  const call = async (args: Record<string, unknown>) => {
    const { result } = await f.invoke("tot_ui_theme", args);
    assert.notEqual(result.isError, true, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const read = await call({ action: "read" });
  const css = '[data-slot="message-content"] { font-size: 18px; }';
  const denied = await f.invoke("tot_ui_theme", {
    action: "append",
    css,
    revision: read.revision,
    evidence: "a different request",
  });
  assert.equal(denied.result.isError, true);
  assert.equal(f.store.get("ui-theme"), null);
  await call({ action: "append", css, revision: read.revision, evidence: request });
  assert.equal((await call({ action: "read" })).css, css);
  const undo = "/customize undo the last change";
  f.store.put("work", { ...f.chat.work("input")!, request: undo });
  await call({ action: "undo", evidence: undo });
  assert.equal((await call({ action: "read" })).css, "");
});

function projectFixture(t: test.TestContext) {
  const f = fixture(t);
  f.store.set("connection", { owner: "tot", environmentId: "native" });
  const discovery = t.mock.method(f.chat.worker, "discover", async () => {
    f.store.set("discovery", {
      environmentId: "native",
      projects: [
        {
          id: "created-project",
          title: "Matt",
          workspaceRoot: "/projects/matt-0003",
        },
      ],
    });
    return f.store.get("discovery");
  });
  return {
    ...f,
    discovery,
    args: {
      title: "Matt",
      workspaceRoot: "/projects/matt-0003",
      createWorkspaceRootIfMissing: true,
    },
  };
}

test("routine cleanup is advertised and callable through the signed conversation gateway after a follow-up", async (t) => {
  const f = fixture(t);
  f.store.set("connection", { owner: "tot", environmentId: "native" });
  f.store.set("chat-t3-runtime", { environmentId: "native" } as never);
  const work = f.store.all("work", "id=?", "input")[0]!;
  f.store.put("work", { ...work, request: "Are you sure?" });
  f.store.set("workers:input", [
    {
      environmentId: "native",
      projectId: "project",
      threadId: "owner",
      runId: "finished-run",
      status: "completed",
    },
  ]);
  const target = {
    projectId: "project",
    path: "/managed/feature",
    branch: "feature",
    expectedHead: "a".repeat(40),
    deliveredCommit: "b".repeat(40),
    threadIds: ["owner"],
  };
  const calls: unknown[] = [];
  t.mock.method(T3ChatClient.prototype, "descriptor", async () => ({
    capabilities: { totManagedWorktreeProvenance: true },
  }));
  t.mock.method(T3ChatClient.prototype, "request", async (...args: unknown[]) => {
    calls.push(args);
    return { entries: [{ path: target.path, outcome: "removed", reason: "Closed out" }] };
  });
  const tools = (await f.invoke()).result.tools;
  const cleanup = tools.find((tool: { name: string }) => tool.name === "tot_cleanup");
  assert.ok(cleanup.inputSchema.properties.target);
  assert.ok(!cleanup.inputSchema.required.includes("evidence"));
  const result = (await f.invoke("tot_cleanup", { target })).result;
  assert.equal(result.isError, undefined, JSON.stringify(result));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [
    "server.runStorageCleanup",
    { worktree: target },
    { mutation: true, timeoutMs: 300000 },
  ]);
  assert.equal(f.workerCalls.length, 0);
});

test("project registration is advertised and uses the signed native path, then refreshes Tot's list", async (t) => {
  const f = projectFixture(t);
  const tools = (await f.invoke()).result.tools;
  const create = tools.find((tool: { name: string }) => tool.name === "tot_project_create");
  assert.ok(create);
  assert.ok(create.inputSchema.required.includes("workspaceRoot"));
  assert.match(create.description, /not browser-only HTTP/);
  for (const name of ["t3_project_delete", "t3_project_update", "worker_t3_project_create"])
    assert.ok(!tools.some((tool: { name: string }) => tool.name === name));
  const changed = t.mock.method(f.chat, "notify", () => {});
  const result = (await f.invoke("t3_project_create", f.args)).result;
  assert.equal(result.structuredContent.id, "created-project");
  assert.equal(result.structuredContent.workspaceRoot, f.args.workspaceRoot);
  assert.deepEqual(
    f.nativeCalls.map((call) => ({ name: call.name, arguments: call.arguments })),
    [{ name: "t3_project_create", arguments: f.args }],
  );
  assert.equal(f.workerCalls.length, 0);
  assert.equal(f.discovery.mock.callCount(), 1);
  assert.equal(f.store.get("discovery")?.projects[0]?.id, "created-project");
  assert.deepEqual(changed.mock.calls.at(-1)?.arguments, [["discovery", "agents"]]);
});

test("project registration requires an explicit host folder and preserves environment and stop boundaries", async (t) => {
  const f = projectFixture(t);
  for (const workspaceRoot of [undefined, "relative/matt", f.chat.rpc.runtime().workspace]) {
    assert.equal(
      (await f.invoke("t3_project_create", { ...f.args, workspaceRoot })).result.isError,
      true,
    );
  }
  f.store.set("connection", { owner: "tot", environmentId: "other" });
  assert.equal((await f.invoke("t3_project_create", f.args)).result.isError, true);
  f.store.set("connection", { owner: "tot", environmentId: "native" });
  f.store.set("stop:input", { requestedAt: "2026-10-27" });
  assert.equal((await f.invoke("t3_project_create", f.args)).result.isError, true);
  assert.equal(f.nativeCalls.length, 0);
  assert.equal(f.discovery.mock.callCount(), 0);
});

test("project registration retains backend permission errors without refreshing or retrying", async (t) => {
  const f = projectFixture(t);
  f.catalog.projectFail = true;
  const result = (await f.invoke("t3_project_create", f.args)).result;
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /permission denied/);
  assert.equal(f.nativeCalls.length, 1);
  assert.equal(f.discovery.mock.callCount(), 0);
});

test("project registration success survives a list refresh outage without another create", async (t) => {
  const f = projectFixture(t);
  t.mock.method(f.chat.worker, "discover", async () => {
    throw Error("Offline");
  });
  const result = (await f.invoke("t3_project_create", f.args)).result;
  assert.ok(!result.isError);
  assert.equal(result.structuredContent.id, "created-project");
  assert.match(result.content.at(-1).text, /registered.*do not create it again/);
  assert.equal(f.nativeCalls.length, 1);
});

test("private setup children register projects without a browser session, retaining exact child authority", async (t) => {
  const f = projectFixture(t);
  const child = nativeProjection({
    thread: nativeThread("child", {
      lineage: {
        parentThreadId: "thread",
        relationshipToParent: "subagent",
        rootThreadId: "thread",
      },
    }),
    runs: [nativeRun("child-run", "child", "running", { providerThreadId: "child-provider" })],
    providerThreads: [
      {
        id: "child-provider",
        providerInstanceId: "grok",
        providerSessionId: "grok-session",
      } as ChatProjection["providerThreads"][number],
    ],
  });
  f.projections.set("child", child);
  const claims = {
    threadId: "child",
    providerInstanceId: "grok",
    runtimeProviderSessionId: "grok-session",
  };
  f.store.set("desktop-browser-thread:child", { binding: "unresolved" });
  const tools = (await f.invoke(undefined, {}, claims)).result.tools;
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_project_create"));
  assert.ok(!tools.some((tool: { name: string }) => tool.name.startsWith("worker_")));
  assert.equal(
    (await f.invoke("t3_project_create", f.args, claims)).result.structuredContent.id,
    "created-project",
  );
  assert.equal(f.discovery.mock.callCount(), 1);
  assert.ok(
    !(await f.invoke("orchestrator_capabilities", {}, claims)).result.isError,
    "non-browser tools must not require a browser device either",
  );
  assert.equal(
    (await f.invoke("t3_project_create", f.args, { ...claims, runtimeProviderSessionId: "wrong" }))
      .result.isError,
    true,
  );
  f.store.set("stopped-run:child-run", { requestedAt: "2026-10-27" });
  assert.equal((await f.invoke("t3_project_create", f.args, claims)).result.isError, true);
  assert.equal(f.nativeCalls.length, 2);
});

test("a legacy child receipt keeps its requesting device when the main chat changes computers", async (t) => {
  const f = fixture(t);
  f.projections.set("child", nativeProjection({
    thread: nativeThread("child", {
      lineage: { parentThreadId: "thread", relationshipToParent: "subagent", rootThreadId: "thread" },
    }),
    runs: [nativeRun("child-run", "child", "running", { providerThreadId: "child-provider" })],
    providerThreads: [
      { id: "child-provider", providerInstanceId: "fixture-provider", providerSessionId: "child-session" },
    ] as ChatProjection["providerThreads"],
  }));
  f.store.set("work-client:input", {
    clientId: "mac-window", bootId: "fixture", browserClientId: "mac", nativePreview: true,
  });
  f.store.set("desktop-browser-thread:thread", { binding: "device", clientId: "linux" });
  f.store.set("chat-child-receipt:task", {
    taskId: "task", childThreadId: "child", sessionId: "session", environmentId: "native",
    threadId: "thread", sourceWorkId: "input", accepted: true,
  });
  const routed: string[] = [];
  f.chat.nativeMcp.browsers = {
    call: async (client: string) => {
      routed.push(client);
      return { content: [] };
    },
  } as never;
  const open = () => f.invoke("tot_browser_open", {}, {
    threadId: "child", runtimeProviderSessionId: "child-session",
  });
  assert.notEqual((await open()).result.isError, true);
  assert.deepEqual(routed, ["mac"]);
  f.store.set("work-client:input", null);
  assert.match((await open()).result.content[0].text, /device binding/);
  assert.deepEqual(routed, ["mac"]);
});

test("Main starts named dev servers in separate registered project terminals", async (t) => {
  const f = fixture(t);
  f.parent.thread.runtimeMode = "full-access";
  const projects = ["site", "pool"].map(id => ({ id, title: id, workspaceRoot: join(f.directory, id) }));
  f.store.set("connection", { environmentId: "native", owner: "tot" });
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("discovery", { projects });
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  const threads = projects.map(({ id }) => {
    const bot = actAs.recipient(`project:${id}`);
    const thread = nativeThread(`tot-project-bot:${id}`, { projectId: id, runtimeMode: "full-access" });
    actAs.bindThread(bot.id, thread.id);
    f.store.set(`act-as-thread-project:${thread.id}`, id);
    f.projections.set(thread.id, nativeProjection({ thread }));
    return thread;
  });
  const rows: Record<string, unknown>[] = [];
  const writes: string[] = [];
  t.mock.method(f.chat.rpc, "projectSnapshot", async () => projects);
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({ threads, projects }));
  const request = f.chat.rpc.request.bind(f.chat.rpc);
  t.mock.method(f.chat.rpc, "request", async (tag: string, args: any, options: any) => {
    if (tag === "subscribeTerminalMetadata") return options.onItem({ type: "snapshot", terminals: rows });
    if (tag === "terminal.open") return rows.push({ ...args, status: "running" });
    if (tag === "terminal.write") return writes.push(args.data);
    return request(tag as never, args as never);
  });
  const start = (projectId: string) => f.invoke("tot_terminal", {
    action: "start", name: "Dev", command: "vp run dev", projectId,
  });
  const results = await Promise.all(projects.map(p => start(p.id)));
  for (const [i, result] of results.entries()) {
    assert.equal(JSON.parse(result.result.content[0].text).threadId, threads[i]!.id);
    assert.equal(rows.find(row => row.threadId === threads[i]!.id)?.cwd, projects[i]!.workspaceRoot);
  }
  assert.equal(await f.chat.terminals.runningCount(), 2);
  assert.equal(JSON.parse((await start("site")).result.content[0].text).reused, true);
  assert.equal((await start("unregistered")).result.isError, true);
  assert.equal(writes.length, 2);
  assert.ok(writes.every(line => line.includes("vp run dev")));
});

test("project bots and workers can use the request browser and workers can attach screenshots", async (t) => {
  const f = fixture(t);
  f.store.set("connection", { environmentId: "native", owner: "tot" });
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("discovery", {
    projects: [{ id: "project", title: "Calendar", workspaceRoot: f.directory }],
  });
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  const bot = actAs.recipient("project:project");
  const threadId = "tot-project-bot:calendar";
  actAs.bindThread(bot.id, threadId);
  f.store.set(`act-as-thread-project:${threadId}`, "project");
  bindActingFor(f.store, {
    environmentId: "native",
    originId: "input",
    dispatch: "bot-message",
    threadId,
    messageId: "bot-message",
    route: "persona",
    projectId: "project",
  });
  f.projections.set(
    threadId,
    nativeProjection({
      thread: nativeThread(threadId, { projectId: "project", creationSource: "server" }),
      runs: [
        nativeRun("bot-run", threadId, "running", {
          userMessageId: "bot-message",
          providerThreadId: "bot-provider",
        }),
      ],
      providerThreads: [
        {
          id: "bot-provider",
          providerSessionId: "bot-session",
          providerInstanceId: "fixture-provider",
        },
      ] as ChatProjection["providerThreads"],
    }),
  );
  const claims = { threadId, runtimeProviderSessionId: "bot-session" };
  const listed = await f.invoke(undefined, {}, claims);
  for (const name of ["tot_browser_open", "tot_browser_snapshot", "tot_browser_screenshot"])
    assert.ok(listed.result.tools.some((tool: { name: string }) => tool.name === name), name);
  const open = () => f.invoke("tot_browser_open", { url: "https://example.com" }, claims);
  assert.match((await open()).result.content[0].text, /device binding/);
  f.store.set("work-client:input", { browserClientId: "request-desktop" });
  const routed: unknown[][] = [];
  f.chat.nativeMcp.browsers = {
    call: async (client: string, owner: string, tool: string, input: unknown) => {
      routed.push([client, owner, tool, input]);
      return { structuredContent: { tabId: "bot-tab" }, content: [] };
    },
  } as never;
  assert.equal((await open()).result.structuredContent?.tabId, "bot-tab");
  assert.deepEqual(routed, [["request-desktop", threadId, "preview_open", { url: "https://example.com" }]]);
  const pins: unknown[][] = [];
  Object.assign(f.chat.nativeMcp.browsers, {
    workerTabClient: (owner: string, tab: string) =>
      owner === threadId && tab === "bot-tab" ? "request-desktop" : undefined,
    pin: async (client: string, owner: string, tab: string) => {
      pins.push([client, owner, tab]);
      return { tabId: tab, run: async () => ({ content: [] }) };
    },
  });
  f.store.set("work-client:input", { browserClientId: "other-desktop" });
  const act = () => f.invoke("tot_browser_act", {
    action: { kind: "click", input: { tabId: "bot-tab" } },
    observation: { tabId: "bot-tab" },
  }, claims);
  const actionCatalog = f.chat.nativeMcp.tools.bind(f.chat.nativeMcp);
  t.mock.method(f.chat.nativeMcp, "tools", async (scope: unknown) =>
    (await actionCatalog(scope)).map((tool) =>
      ["preview_click", "preview_snapshot"].includes(tool.name)
        ? { ...tool, inputSchema: { type: "object", properties: { tabId: { type: "string" } } } }
        : tool,
    ),
  );
  assert.notEqual((await act()).result.isError, true);
  assert.deepEqual(pins, [["request-desktop", threadId, "bot-tab"]]);
  f.store.set("stop:input", true);
  assert.equal((await open()).result.isError, true);
  assert.equal((await act()).result.isError, true);
  assert.equal(pins.length, 1);
  f.store.set("stop:input", null);
  assert.equal(routed.length, 1);
  const workerId = "calendar-worker";
  const workerRun = "calendar-worker-run";
  bindActingFor(f.store, {
    environmentId: "native", originId: "input", dispatch: "worker-assignment",
    threadId: workerId, runId: workerRun, route: "child", projectId: "project",
  });
  const worker = nativeProjection({
    thread: nativeThread(workerId, { projectId: "project" }),
    runs: [nativeRun(workerRun, workerId, "running")],
  });
  const call = (name: string, args: Record<string, unknown>) => f.chat.nativeMcp.projectBrowserCall(
    { nativeAuthorizationHeader: "fixture", threadId: workerId }, worker, name, { ...args, browserComputer: "workerHost" },
    () => {}, async () => {}, workerRun,
  );
  const captures = browserScreenshotDirectory(f.directory);
  const screenshotPath = join(captures, "browser-screenshot-preview-a1-abcdef12.png");
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  mkdirSync(captures, { recursive: true });
  writeFileSync(screenshotPath, png);
  let stopDuringCapture = false;
  f.chat.nativeMcp.browsers = {
    ownsCreatedTab: (device: string | null, owner: string, tabId: string) =>
      device === null && owner === workerId && tabId === "preview",
    callHost: async (owner: string, tool: string, input: unknown) => {
      assert.equal(owner, workerId);
      assert.equal(tool, "preview_snapshot");
      if (stopDuringCapture) f.store.set(`stopped-run:${workerRun}`, true);
      if (isRecord(input) && input.save === true)
        assert.deepEqual(input, { tabId: "preview", save: true, includeImage: false });
      return { structuredContent: { screenshotPath }, content: [] };
    },
  } as never;
  const attachment = {
    id: "stored-image",
    name: "Payments.png",
    mimeType: "image/png",
    type: "image",
    sizeBytes: png.length,
  };
  const upload = t.mock.method(
    f.chat.rpc,
    "upload",
    async (...[photo, sessionId]: Parameters<T3ChatClient["upload"]>) => {
      assert.equal(sessionId, f.session.id);
      assert.deepEqual(readFileSync(photo.path), png);
      return attachment;
    },
  );
  const request = f.chat.rpc.request.bind(f.chat.rpc);
  const facts: Record<string, unknown>[] = [];
  t.mock.method(f.chat.rpc, "request", async (method: any, input: any) => {
    if (input.type !== "tot.fact.record") return request(method, input);
    facts.push(input);
    return {};
  });
  const inspection: import("../src/shared/worker-mcp.ts").McpResult = await call("tot_browser_snapshot", { tabId: "preview" });
  assert.notEqual(inspection.isError, true);
  assert.equal(upload.mock.callCount(), 0);
  const screenshot = { tabId: "preview", caption: "Payments" };
  const published: import("../src/shared/worker-mcp.ts").McpResult = await call("tot_browser_screenshot", screenshot);
  assert.equal(
    published.structuredContent?.attached,
    true,
    JSON.stringify(published.content),
  );
  assert.equal(facts.length, 1);
  assert.equal(facts[0].threadId, f.session.threadId);
  assert.equal(facts[0].text, "Payments");
  assert.deepEqual(facts[0].attachments, [attachment]);
  assert.equal(published.structuredContent?.messageId, facts[0].messageId);

  stopDuringCapture = true;
  await assert.rejects(call("tot_browser_screenshot", screenshot), /stopped/);
  assert.equal(upload.mock.callCount(), 1);
  assert.equal(facts.length, 1);
});

test("a user's workspace activity question reaches the registered bot's read-only inventory", (t) =>
  workspaceQuestion(t, false));

test("a project update keeps the original evidence after a same-run project clarification", (t) =>
  workspaceQuestion(t, true));

for (const mode of ["accepted", "completed target", "stopped", "corrected"] as const) {
  test(`project update keeps host-steered evidence only when authorized: ${mode}`, (t) =>
    workspaceQuestion(t, true, mode));
}

async function workspaceQuestion(t: test.TestContext, clarify: boolean, host?: "accepted" | "completed target" | "stopped" | "corrected") {
  const f = fixture(t);
  const question = "Why do these workspaces show activity? What is active?";
  f.store.put("work", { ...f.store.all("work", "id=?", "input")[0]!, request: question });
  f.store.set("connection", { environmentId: "native", owner: "tot" });
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("discovery", { environmentId: "native",
    projects: [{ id: "project", title: "Calendar", workspaceRoot: f.directory }] });
  const actAs = f.chat.actAs = new ActAs(f.directory, f.store);
  const bot = actAs.recipient("project:project");
  const current = "tot-project-bot:current", retained = "tot-project-bot:retained";
  for (const id of [current, retained]) {
    actAs.bindThread(bot.id, id);
    f.store.set(`act-as-thread-project:${id}`, "project");
  }
  f.store.set(`act-as-project-thread:${bot.id}:project`, current);
  const thread = nativeThread(current, { creationSource: "server" });
  const row = (id: string, parent: string, status: string) => ({
    ...nativeThread(id), lineage: { parentThreadId: parent, relationshipToParent: "subagent" },
    status, activeRunId: status === "running" ? `run:${id}` : null,
  });
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({
    threads: [thread, f.parent.thread, row("child", retained, "running")],
  }));
  t.mock.method(T3ChatClient.prototype, "request", () => new Promise(() => {}));
  const delivery = new PersonaThreads(f.chat, actAs);
  t.after(() => delivery.close());
  actAs.delivery = delivery;
  let context = "";
  const project = nativeProjection({ thread, providerThreads: [{
    id: "bot-provider", providerSessionId: "bot-session", providerInstanceId: "fixture-provider",
  }] as ChatProjection["providerThreads"] });
  f.projections.set(current, project);
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    assert.equal(command.type, "message.dispatch");
    if (command.type !== "message.dispatch") throw Error("Unexpected dispatch");
    assert.equal(command.text, question);
    context = String(command.context?.totProjectContext);
    project.messages.push(nativeMessage(command.messageId, { runId: "inspect", threadId: current,
      creationSource: "server", text: command.text }));
    project.runs.push(nativeRun("inspect", current, "running", {
      userMessageId: command.messageId, providerThreadId: "bot-provider",
    }));
    return { sequence: 1 };
  });
  if (host) {
    const text = host === "corrected" ? "Don't ask the project" : "the project";
    const createdAt = "2026-10-20T00:00:01Z";
    f.store.put("work", { ...f.store.all("work", "id=?", "input")[0]!, id: "steer",
      message_id: "steer", request: text, created_at: createdAt });
    f.store.set("work-source:steer", { ...f.store.get("work-source:input")!, messageId: "steer" });
    f.store.set("chat-message-work:session:steer", "steer");
    f.store.set("chat-message-input:session:steer", "steer");
    f.parent.messages.push(nativeMessage("input", { runId: "run", text: question }),
      nativeMessage("steer", { runId: "run", text, createdAt }));
    f.chat.receiveRun(f.parent.runs[0]!);
    for (const message of f.parent.messages) {
      f.store.set(`provider-input:${message.id}`, { ...f.store.get("provider-input:input")!,
        id: message.id, messageId: message.id, workId: message.id, delivery: "steer", targetRunId: "previous",
        createdAt: message.createdAt, nativeMessageSha256: undefined });
      f.chat.receiveMessage(message);
    }
    assert.equal(f.chat.requireSession().activeInputId, "steer");
    if (host === "completed target") {
      f.parent.runs.unshift(nativeRun("previous", "thread", "completed", { ordinal: 0 }));
      f.store.set("chat-run:session:previous", { id: "previous", ordinal: 0, status: "completed" });
      f.chat.saveSession({ ...f.session, activeRunId: "previous", activeInputId: "previous-input" });
    }
    if (host === "stopped") f.store.set("stop:input", { requestedAt: "now" });
  } else if (clarify) {
    f.store.set("provider-input:input", { ...f.store.get("provider-input:input")!, nativeClient: true });
    const { observeRequest } = await import("../src/chat/requests.ts");
    observeRequest(f.store, f.session, "input", "run");
    f.parent.messages.push(
      nativeMessage("input", { runId: "run", text: question }),
      nativeMessage("steer", { runId: "run", text: "the project", createdAt: "2026-10-20T00:00:01Z" }),
    );
    await f.invoke("tot_act_as", { action: "get", id: bot.id });
    assert.equal(f.chat.requireSession().activeInputId, "steer");
  }
  const dispatched = await f.invoke("tot_act_as", {
    action: "send", id: bot.id, message: question, evidence: question,
    ...(clarify ? { threadId: current, userEvidence: [question] } : {}),
  });
  if (host === "stopped" || host === "corrected") {
    assert.equal(dispatched.result.isError, true);
    assert.equal(project.runs.length, 0);
    return;
  }
  assert.notEqual(dispatched.result.isError, true, dispatched.result.content[0].text);
  assert.equal(project.runs.length, 1);
  assert.match(context, /"activeRunId":"run:child"/);
  const claims = { threadId: current, runtimeProviderSessionId: "bot-session" };
  const inspect = () => f.invoke("tot_project_workers", { view: "activity" }, claims);
  const inventory = await inspect();
  const [worker] = inventory.result.structuredContent.workers;
  assert.equal(worker.threadId, "child");
  assert.equal(worker.activeRunId, "run:child");
  assert.equal((await f.invoke("tot_project_workers", { owner: "owner" }, claims)).result.isError, true);
  assert.equal((await f.invoke("tot_project_workers", { view: "activity" }, {
    ...claims, runtimeProviderSessionId: "obsolete",
  })).result.isError, true);
  const messageId = project.runs[0]!.userMessageId!;
  const bindingKey = `acting-for:native:${current}:message:${messageId}`;
  const binding = f.store.get(bindingKey);
  assert.equal(binding?.originId, "input");
  f.store.delete(bindingKey);
  assert.equal((await inspect()).result.isError, true);
  assert.equal((await f.invoke("delegate_task", { task: "Start another worker" }, claims)).result.isError, true);
  f.store.set(bindingKey, binding);
  f.store.set("ordered-work", { items: [{ workId: "input", gate: "check", title: "Hold" }] });
  assert.equal((await inspect()).result.isError, true);
  assert.equal((await f.invoke("delegate_task", { task: "Start another worker" }, claims)).result.isError, true);
  assert.deepEqual(f.nativeCalls, []);
}

function voiceThreads(chat: T3ChatCoordinator, synthesize?: ConstructorParameters<typeof VoiceCallThreads>[3]) {
  return new VoiceCallThreads(chat.store, () => chat.session(), (binding, messageId, text) =>
    chat.recordFact({ messageId, text, attempt: 1 }, undefined, binding.threadId), synthesize);
}

function voiceFixture(chat: T3ChatCoordinator) {
  return mainVoiceChat(chat, voiceThreads(chat), () => {}, () => true);
}

test("chat and voice share the running project activity feed without opening a second lookup", async (t) => {
  const f = fixture(t, "tot-chat:session");
  const feed = f.chat.projectWorkFeed = new ProjectWorkFeed();
  const source = {};
  type FeedSnapshot = Extract<Parameters<typeof feed.update>[2], { kind: "snapshot" }>;
  type Activity = { availability: string; activeCount: number | null; active: { kind: string }[] };
  const project = {
    id: "tot-source", title: "Tot", workspaceRoot: "/tot", defaultModelSelection: null, scripts: [],
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  };
  const shell = {
    status: "running", activityRunStatus: "running", pendingRuntimeRequest: null,
    latestVisibleMessage: null, latestUserMessageAt: null, hasActionableProposedPlan: false,
    itemCount: 0, visibleItemCount: 0, settledOverride: null, settledAt: null,
  } as const;
  const worker = {
    ...nativeThread("worker-running", { projectId: project.id, title: "Compare Hermes", status: "running" }),
    ...shell, latestRunId: "worker-run", activeRunId: "worker-run",
  };
  const bot = {
    ...nativeThread("tot-project-bot:fixture", { projectId: project.id, title: "Tot project bot", status: "running" }),
    ...shell, latestRunId: "bot-run", activeRunId: "bot-run",
  };
  feed.update(source, "native", { kind: "snapshot", snapshot: { schemaVersion: 1, snapshotSequence: 1, archivedThreads: [], projects: [project], threads: [worker, bot] } } satisfies FeedSnapshot);
  feed.update(source, "native", { kind: "snapshot", resolvedRepositoryIdentityRoots: ["/somewhere"],
    snapshot: { schemaVersion: 1, snapshotSequence: 1, archivedThreads: [], projects: [project], threads: [] } } satisfies FeedSnapshot);
  feed.update(source, "native", { kind: "snapshot", snapshot: { threads: [] } } as never);
  const fetch = t.mock.method(f.chat.rpc, "shellSnapshot", async () => {
    throw new Error("Another status lookup should be unnecessary");
  });
  const activity = await f.chat.tool("session", "tot_context", { kind: "active-workers" }) as Activity;
  assert.equal(activity.availability, "live");
  assert.equal(activity.activeCount, 2);
  assert.deepEqual(activity.active.map((row) => row.kind).sort(), ["project-bot", "worker"]);
  const voice = voiceFixture(f.chat)!;
  assert.match(await voice.runningWork!(), /2 project threads are running in Tot/);
  assert.equal(fetch.mock.callCount(), 0);

  // A lost socket cannot turn a positive inventory into an idle answer.
  feed.disconnect(source);
  const stale = await f.chat.tool("session", "tot_context", { kind: "active-workers" }) as Activity;
  assert.equal(stale.availability, "last-observed");
  assert.equal(stale.activeCount, null);
  assert.equal(stale.active.length, 2);
  assert.match(await voice.runningWork!(), /last host update showed Compare Hermes/);

  // A replacement stream replaces (rather than merges with) the disconnected inventory.
  feed.update({}, "native", { kind: "snapshot", snapshot: { schemaVersion: 1, snapshotSequence: 1, archivedThreads: [], projects: [project], threads: [] } } satisfies FeedSnapshot);
  assert.match(await voice.runningWork!(), /no project work running/);
  assert.equal(feed.view("other-environment"), null);
});

test("a cold work status read retries once and recovers without citing an empty list", async (t) => {
  const f = fixture(t, "tot-chat:session");
  const worker = nativeThread("worker", { title: "Check the current project" });
  let attempts = 0;
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => {
    if (++attempts === 1) throw new Error("Socket reconnected");
    return {
      projects: [{ id: worker.projectId, title: "Tot" }],
      threads: [{ ...worker, activeRunId: null, status: "starting" }],
    };
  });
  const voice = voiceFixture(f.chat)!;
  assert.match(await voice.runningWork!(), /running in Tot.*Check the current project/);
  assert.equal(attempts, 2);
});

test("Live Voice reads running project work from the current native inventory", async (t) => {
  const f = fixture(t, "tot-chat:session");
  const worker = nativeThread("w", { title: "Make preview snow smoother" });
  const mock = t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({
    projects: [{ id: worker.projectId, title: "NFL Pick'em" }],
    threads: [
      { ...worker, activeRunId: "r", activityRunStatus: "running" },
      { ...worker, id: "old", deletedAt: "2026-12-04T00:00:00Z", activeRunId: "old-run", activityRunStatus: "running" },
    ],
  }));
  const voice = voiceFixture(f.chat)!;
  const result = await voice.runningWork!();
  assert.match(result, /One project thread is running in NFL Pick'em/);
  assert.match(result, /Make preview snow smoother/);
  assert.equal(mock.mock.callCount(), 1);
});

test("Live Voice distinguishes a named project's completed run from active work elsewhere", async (t) => {
  const f = fixture(t, "tot-chat:session");
  const worker = nativeThread("completed-worker", {
    title: "Mark the current week", projectId: "pickem", status: "completed",
    activeRunId: null, latestRunId: "done",
    latestRunCompletedAt: "2026-12-04T09:00:00.000Z",
    lineage: { rootThreadId: "tot-project-bot:pickem", parentThreadId: "tot-project-bot:pickem", relationshipToParent: "subagent" },
  });
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({
    projects: [{ id: "pickem", title: "NFL Pick'em" }, { id: "other", title: "Other work" }],
    threads: [worker, { ...worker, id: "other-worker", projectId: "other", activeRunId: "other-run", status: "running" }],
  }));
  const voice = voiceFixture(f.chat)!;
  const result = await voice.runningWork!("nfl pickem");
  assert.match(result, /Nothing is running in NFL Pick'em/);
  assert.match(result, /“Mark the current week,” completed/);
  assert.doesNotMatch(result, /other work|shipped|deployed/i);
  assert.match(await voice.runningWork!("unknown"), /couldn’t match/);
});

test("explicit Live Voice sends use the registered project bot without starting or steering Main Tot", async (t) => {
  const f = fixture(t, "tot-chat:session");
  const botThreadId = "tot-project-bot:fixture";
  f.store.set("connection", { environmentId: "native", owner: "tot" });
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  const calendar = { id: "project", title: "Calendar", workspaceRoot: "/fixtures/calendar-web" };
  const other = { id: "other", title: "Calendar", workspaceRoot: "/fixtures/calendar-ios" };
  f.store.set("discovery", { environmentId: "native", projects: [calendar, other] });
  const actAs = f.chat.actAs = new ActAs(f.directory, f.store);
  const bot = actAs.recipient("project:project");
  const project = nativeProjection({ thread: nativeThread(botThreadId, { creationSource: "server" }) });
  f.projections.set(botThreadId, project);
  actAs.bindThread(bot.id, botThreadId);
  f.store.set(`act-as-thread-project:${botThreadId}`, "project");
  f.store.set(`act-as-project-thread:${bot.id}:project`, botThreadId);
  let callOpen = true;
  let endDuringSnapshot = false;
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => {
    if (endDuringSnapshot) callOpen = false;
    return { threads: [f.parent.thread, project.thread] };
  });
  t.mock.method(T3ChatClient.prototype, "request", () => new Promise(() => {}));
  const delivery = new PersonaThreads(f.chat, actAs);
  t.after(() => delivery.close());
  actAs.delivery = delivery;
  const saved: { messageId: string; text: string; role?: string }[] = [];
  t.mock.method(f.chat, "recordFact", async (fact: (typeof saved)[number], assertCurrent: () => void) => {
    assertCurrent();
    saved.push(fact);
    return { messageId: fact.messageId };
  });
  let response: "accept" | "reject" | "unknown" = "accept";
  const commands: Extract<ChatCommand, { type: "message.dispatch" }>[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    if (command.type !== "message.dispatch") throw Error("Unexpected command");
    commands.push(command);
    if (response === "reject")
      throw Object.assign(Error("The project bot's queue is held."), { publicTag: "OrchestrationV2DispatchCommandError" });
    if (response === "unknown") throw Error("Native command acceptance timed out.");
    return { sequence: commands.length };
  });

  const voice = voiceFixture(f.chat)!;
  const request = (text: string, id: string) => voice.projectRequest!(text, id, () => callOpen);
  const text = "Please ask Calendar Web to fix the date picker.";
  assert.deepEqual(await request("Which projects are registered?", "list-projects"),
    { answer: "The registered projects are Calendar and Calendar." });
  assert.deepEqual(await request("Ask Calendar to fix the date picker.", "ambiguous-project"),
    { answer: "I found more than one project with that name. Did you mean calendar-web or calendar-ios?" });
  assert.equal(request("If I ask Calendar Web to fix it, what would it do?", "hypothetical"), null);
  assert.equal(request("Ask Scope to fix the date picker.", "unregistered-bot-or-persona"), null);
  assert.deepEqual(await request("Ask the Scope project to fix the date picker.", "unregistered-project"),
    { answer: "I couldn’t match that name to a registered project. What’s the registered project name?" });
  assert.equal(request("Ask Calendar Web to do that again.", "contextual-request"), null);
  assert.equal(request("Ask Calendar Web to fix login and tell Calendar iOS to fix logout.", "two-requests"), null);
  assert.equal(saved.length + commands.length, 0);

  const now = performance.now();
  assert.deepEqual(await request(text, "explicit-voice-request"), { id: "explicit-voice-request" });
  const acceptedAt = performance.now();
  assert.deepEqual(saved, [], "the project request is never recorded in Main");
  assert.deepEqual(commands.map(({ threadId, text }) => [threadId, text]), [[botThreadId, text]]);
  assert.ok(f.store.get(`project-conversation:${commands[0]!.messageId}`));
  const accepted = voice.reply("explicit-voice-request")!;
  const messageId = commands[0]!.messageId;
  assert.deepEqual(accepted.handoffs, [{ id: messageId, bot: "Calendar", result: null }]);
  assert.deepEqual(await request(text, "explicit-voice-request"), { id: "explicit-voice-request" });
  assert.equal(commands.length, 1, "a replay reuses the accepted request");
  if (process.env.TOT_VOICE_FIXTURE_TIMING === "1") console.log(JSON.stringify({
    phase: "explicit_fixture_host_to_receipt", ms: Math.round((acceptedAt - now) * 100) / 100,
    projectDispatches: 1, mainDispatches: 0,
  }));

  response = "reject";
  await request("Send a message to Calendar Web: check the date picker.", "blocked-voice-request");
  assert.equal(voice.reply("blocked-voice-request")?.handoffs, undefined);
  assert.equal(voice.reply("blocked-voice-request")?.messages[0]?.text, "The project bot's queue is held.");
  response = "unknown";
  await request(text, "unconfirmed-voice-request");
  assert.match(voice.reply("unconfirmed-voice-request")?.messages[0]?.text ?? "", /couldn’t confirm.*Check the project chat/);
  assert.equal(voice.reply("unconfirmed-voice-request")?.handoffs, undefined);
  await request(text, "unconfirmed-voice-request");
  assert.equal(commands.length, 3, "lost acceptance is never retried as a new send");

  f.store.set(`chat-automation:${f.session.id}`, { at: new Date().toISOString(), paused: true });
  assert.match((await request(text, "stopped-voice-request") as { answer: string }).answer, /Tot is stopped/);
  f.store.delete(`chat-automation:${f.session.id}`);
  endDuringSnapshot = true;
  await request(text, "ended-voice-request");
  assert.equal(voice.reply("ended-voice-request")?.messages[0]?.text, "The call ended before I could send that.");
  assert.equal(commands.length, 3, "stop and End during preparation do not dispatch");

  // Realtime tool delegation and live web search enforce the same stop, disambiguation, credential and device guards.
  endDuringSnapshot = false;
  callOpen = true;
  response = "accept";
  let deviceAllowed = true;
  const searchQueries: string[] = [];
  const toolVoice = mainVoiceChat(f.chat, voiceThreads(f.chat), () => {}, () => deviceAllowed, undefined, {
    async searchWeb(query) {
      searchQueries.push(query);
      return { ok: true, text: `Verified result for ${query}`, sources: [] };
    },
  })!;
  assert.deepEqual(
    await toolVoice.projectDelegate!("Calendar", "Have Calendar fix the date picker.", "tool-ambiguous", () => true),
    { answer: "I found more than one project with that name. Did you mean calendar-web or calendar-ios?" },
  );
  assert.deepEqual(
    await toolVoice.projectDelegate!("Scope", "Have Scope check the build.", "tool-unknown", () => true),
    { answer: "I couldn’t match that name to a registered project. What’s the registered project name?" },
  );
  assert.deepEqual(
    await toolVoice.projectDelegate!("calendar-web", "Have Calendar Web fix the date picker.", "tool-delegated", () => true),
    { id: "tool-delegated" },
  );
  assert.deepEqual(
    await toolVoice.projectDelegate!("calendar-web", "Have Calendar Web fix the date picker.", "tool-delegated", () => true),
    { id: "tool-delegated" },
  );
  assert.equal(commands.length, 4, "tool delegation is idempotent on replay");
  assert.match(JSON.stringify(await toolVoice.shippingOwner!("Calendar", "ambiguous-shipping", () => true)), /more than one/);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await toolVoice.shippingOwner!("Calendar Web", "shipping", () => true), { id: "shipping" });
  assert.equal(commands.length, 5);
  assert.equal(commands[4]!.threadId, botThreadId);
  assert.match(JSON.stringify(commands[4]), /deployment evidence and recent merged pull requests/);
  assert.deepEqual(await toolVoice.searchWeb!("latest Node.js LTS"), {
    ok: true,
    text: "Verified result for latest Node.js LTS",
    sources: [],
  });
  const secretSearch = await toolVoice.searchWeb!("token sk-proj-1234567890abcdefghijklmnop");
  assert.equal(secretSearch.ok, false);
  assert.deepEqual(searchQueries, ["latest Node.js LTS"]);
  deviceAllowed = false;
  await assert.rejects(toolVoice.searchWeb!("current weather"), /no longer connected/);
});

test("Live Voice reads a named published release or exact PR details without asking for approval", async (t) => {
  const f = fixture(t, "tot-chat:session");
  const projects = [
    { id: "project-tot", title: "Tot", workspaceRoot: join(f.directory, "tot"),
      repositoryIdentity: { canonicalKey: "github.com/hapwi/tot" } },
    { id: "project-other", title: "Atlas-0002", workspaceRoot: join(f.directory, "atlas-0002"),
      repositoryIdentity: { canonicalKey: "github.com/example/atlas-0002" } },
  ];
  f.store.set("connection", { environmentId: "native", owner: "tot", endpoint: "http://127.0.0.1:4100" });
  f.store.set("chat-t3-runtime", { environmentId: "native", workspace: join(f.directory, "workspace"), baseDir: f.directory });
  f.store.set("discovery", { environmentId: "native", projects });
  t.mock.method(f.chat.rpc, "projectSnapshot", async () => projects);
  let hasPublishedRelease = true;
  const reads: string[] = [];
  t.mock.method(f.chat.rpc, "request", async (method: string, input: { projectIds?: string[]; projectId?: string; number?: number }) => {
    reads.push(method);
    const pr = { host: "github.com", repository: "example/atlas-0002", projectId: "project-other",
      projectTitle: "Atlas-0002", number: 42, title: "Offline drafts", body: "Saves drafts without a connection.",
      updatedAt: "2026-12-07T14:00:00Z", mergedAt: "2026-12-07T14:00:00Z", state: "merged",
      isDraft: false, baseBranch: "main", headBranch: "admin",
      url: "https://github.com/example/atlas/pull/42" };
    if (method === "pullRequests.list") {
      assert.deepEqual(input.projectIds, ["project-other"]);
      return { entries: [pr], errors: [], providers: [], truncated: false, nextCursors: {} };
    }
    assert.equal(method, "pullRequests.detail");
    assert.equal(input.projectId, "project-other");
    assert.equal(input.number, 42);
    return pr;
  });
  const voice = mainVoiceChat(f.chat, voiceThreads(f.chat), () => {}, () => true, undefined, {
    projectId: "project-tot",
    async releaseNotes() { return "Tot published worker replay."; },
    async projectRelease(locator) {
      assert.equal(locator, "github.com/example/atlas-0002");
      return hasPublishedRelease ? { tag: "0.9.1", body: "Fixes payment retries." } : null;
    },
  })!;
  assert.deepEqual(await voice.shippedUpdate!("Tot"), { ok: true, result: "Tot published worker replay." });
  assert.deepEqual(await voice.shippedUpdate!("Atlas"), {
    ok: true, result: "Atlas published 0.9.1. Fixes payment retries.",
  });
  assert.match(JSON.stringify(await voice.shippedUpdate!()), /Atlas published 0.9.1/);
  assert.deepEqual(reads, []);
  assert.equal((await voice.shippedUpdate!("no matching project")).ok, false);
  assert.equal((await voice.shippedUpdate!()).ok, false, "An unmatched correction doesn't reuse the old project.");
  assert.equal((await voice.pullRequestDetail!("Atlas", 42)).ok, false, "No authorized list receipt yet.");
  hasPublishedRelease = false;
  const result = await voice.shippedUpdate!("Atlas");
  assert.ok(result.ok);
  assert.match(result.result, /couldn’t verify a published release for Atlas.*Offline drafts.*Saves drafts without a connection/);
  assert.deepEqual(reads, ["pullRequests.list", "pullRequests.detail"]);
  assert.equal((await voice.pullRequestDetail!("Tot", 42)).ok, false, "Cannot reuse another project's receipt.");
  projects.push({
    id: "project-next", title: "Atlas-0003", workspaceRoot: join(f.directory, "atlas-0003"),
    repositoryIdentity: { canonicalKey: "github.com/example/atlas-0003" },
  });
  f.store.set("discovery", { environmentId: "native", projects });
  assert.match(JSON.stringify(await voice.shippedUpdate!("Atlas")), /more than one project/);
  assert.deepEqual(reads, ["pullRequests.list", "pullRequests.detail"], "An ambiguous short name reads neither repository.");

});

test("mainVoiceChat direct Tot capabilities enforce scope, verbatim evidence, secrets, stops, approvals, and idempotency", async (t) => {
  const f = fixture(t, "tot-chat:session");
  const repoDir = join(f.directory, "cal-repo");
  mkdirSync(repoDir, { recursive: true });
  writeFileSync(join(repoDir, "README.md"), "# Calendar App\nLocal scheduling assistant.\n", "utf8");
  writeFileSync(join(repoDir, ".env"), "OPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop\n", "utf8");

  f.store.set("connection", { environmentId: "native", owner: "tot", endpoint: "http://127.0.0.1:4100" });
  f.store.set("chat-t3-runtime", {
    environmentId: "native",
    workspace: join(f.directory, "workspace"),
    baseDir: f.directory,
  });
  f.store.set("discovery", {
    environmentId: "native",
    projects: [{ id: "project-cal", title: "Calendar", workspaceRoot: repoDir }],
  });

  const actAs = f.chat.actAs = new ActAs(f.directory, f.store);
  actAs.save({
    id: "coach",
    name: "Coach",
    description: "Daily planning coach.",
    instructions: "Help the user plan their day.",
  });
  const personaSends: { id: string; text: string; sourceMessageId?: string }[] = [];
  actAs.delivery = {
    async send(id, text, sourceMessageId) {
      personaSends.push({ id, text, sourceMessageId });
      return { delivered: true, threadId: `persona:${id}`, messageId: sourceMessageId ?? "m1" };
    },
    async read(id) {
      if (id === actAs.projectBots()[0]?.id) return { messages: [
        { from: "to persona", text: "Do not read other prompts." },
        { from: "Calendar", text: "The date picker is fixed." },
      ] };
      return { id, messages: [{ role: "assistant", text: "Focus on the PR first." }] };
    },
    working: () => false,
  };

  const routines = f.chat.routines = new RoutineScheduler(
    f.store,
    {
      ready: () => true,
      inspect: () => ({ status: "pending", error: null }),
      start: async () => {},
    },
    () => Date.parse("2026-12-07T15:00:00Z"),
  );
  routines.personaExists = (id) => actAs.list().some((p) => p.id === id);

  t.mock.method(f.chat.rpc, "projectSnapshot", async () => [
    { id: "project-cal", title: "Calendar", workspaceRoot: repoDir, deletedAt: null },
  ]);
  t.mock.method(f.chat.rpc, "request", async (method: string) => {
    if (method === "pullRequests.list") {
      return {
        entries: [{
          host: "github.com",
          repository: "hapwi/calendar",
          projectId: "project-cal",
          projectTitle: "Calendar",
          number: 42,
          title: "Fix date picker",
          url: "https://github.com/hapwi/calendar/pull/42",
          state: "open",
          isDraft: false,
          baseBranch: "main",
          headBranch: "fix/date-picker",
          updatedAt: "2026-12-07T14:00:00Z",
        }],
        errors: [],
        providers: [{ host: "github.com", configured: true, detail: null, projectCount: 1 }],
        truncated: false,
        nextCursors: {},
      };
    }
    if (method === "server.getConfig") {
      return { providers: [], usageLimitSources: [] };
    }
    return {};
  });

  let deviceAllowed = true;
  const voice = mainVoiceChat(f.chat, voiceThreads(f.chat), () => {}, () => deviceAllowed, undefined, {
    searchWeb: async () => ({ ok: false, error: "fixture" }),
  })!;
  const near = await voice.projectUpdate!("the Calender project");
  assert.ok(!near.ok);
  assert.match(near.error, /Closest registered project: Calendar/);
  const report = await voice.projectUpdate!("the Calendar project");
  assert.ok(report.ok);
  assert.deepEqual(JSON.parse(report.result), {
    project: "Calendar", latestReport: "The date picker is fixed.", working: false, needsBriefing: false,
  });
  assert.equal((await voice.projectUpdate!("other")).ok, false);

  // 1. Personal memory save + recall + verbatim evidence & secret guards.
  const savedLoc = await voice.rememberFact!(
    { key: "weather.location", category: "preference", value: "Denver, CO", evidence: "default weather location is Denver, CO" },
    "voice-mem-1",
    "Remember my default weather location is Denver, CO.",
    () => true,
  );
  assert.equal(savedLoc.ok, true);
  assert.equal(voice.weatherLocation!(), "Denver, CO");
  const savedName = await voice.rememberFact!(
    { key: "owner.name", category: "profile", value: "Alex", evidence: "My name is Alex" },
    "voice-mem-2",
    "My name is Alex.",
    () => true,
  );
  assert.equal(savedName.ok, true);
  if (savedName.ok) assert.equal(savedName.callerName, "Alex");

  const fabricated = await voice.rememberFact!(
    { key: "weather.location", category: "preference", value: "Miami, FL", evidence: "default weather location is Miami" },
    "voice-mem-3",
    "What time is it?",
    () => true,
  );
  assert.equal(fabricated.ok, false, "ungrounded evidence not in caller speech is rejected");

  const secretMem = await voice.rememberFact!(
    { key: "api.key", category: "preference", value: "sk-proj-1234567890abcdefghijklmnop", evidence: "sk-proj-1234567890abcdefghijklmnop" },
    "voice-mem-4",
    "Save sk-proj-1234567890abcdefghijklmnop",
    () => true,
  );
  assert.equal(secretMem.ok, false, "credential-like memory is refused");

  const recalled = await voice.recallMemory!({ query: "weather.location" });
  assert.equal(recalled.ok, true);
  if (recalled.ok) {
    assert.match(recalled.result, /Denver, CO/);
    assert.match(recalled.result, /"ownerName":"Alex"/);
  }

  // 2. Read-only registered project files: allows README, blocks .env secret and unregistered projects.
  const listed = await voice.readProjectFile!({ action: "list", project: "Calendar" });
  assert.equal(listed.ok, true);
  if (listed.ok) assert.match(listed.result, /README\.md/);

  const readme = await voice.readProjectFile!({ action: "read", project: "Calendar", path: "README.md" });
  assert.equal(readme.ok, true);
  if (readme.ok) assert.match(readme.result, /Local scheduling assistant/);

  const envFile = await voice.readProjectFile!({ action: "read", project: "Calendar", path: ".env" });
  assert.equal(envFile.ok, false, "secret-bearing project file is not read aloud");

  const unknownProj = await voice.readProjectFile!({ action: "read", project: "OtherRepo", path: "README.md" });
  assert.equal(unknownProj.ok, false);

  // 3. Registered project pull requests.
  const prs = await voice.listPullRequests!({ project: "Calendar", state: "open" });
  assert.equal(prs.ok, true, prs.ok ? "" : prs.error);
  if (prs.ok) assert.match(prs.result, /Fix date picker/);

  // 4. Routines: create with verbatim evidence + idempotent retry, pause, resume, reject missing evidence.
  const badRoutine = await voice.manageRoutine!(
    {
      action: "create",
      title: "Check deploy",
      prompt: "Check the staging deploy.",
      scheduleType: "once",
      runAt: "2026-12-08T16:00:00Z",
      evidence: "fabricated quote",
    },
    "voice-rt-bad",
    "Remind me tomorrow at 9 AM to check the staging deploy.",
    () => true,
  );
  assert.equal(badRoutine.ok, false, "routine mutation rejects non-verbatim evidence");

  const created = await voice.manageRoutine!(
    {
      action: "create",
      title: "Check deploy",
      prompt: "Check the staging deploy.",
      scheduleType: "once",
      runAt: "2026-12-08T16:00:00Z",
      evidence: "Remind me tomorrow at 9 AM to check the staging deploy.",
    },
    "voice-rt-1",
    "Remind me tomorrow at 9 AM to check the staging deploy.",
    () => true,
  );
  assert.equal(created.ok, true);
  // Idempotent replay with same turn ID does not create a duplicate routine.
  const replayed = await voice.manageRoutine!(
    {
      action: "create",
      title: "Check deploy",
      prompt: "Check the staging deploy.",
      scheduleType: "once",
      runAt: "2026-12-08T16:00:00Z",
      evidence: "Remind me tomorrow at 9 AM to check the staging deploy.",
    },
    "voice-rt-1",
    "Remind me tomorrow at 9 AM to check the staging deploy.",
    () => true,
  );
  assert.equal(replayed.ok, true);
  assert.equal(routines.list().length, 1, "routine creation is idempotent on replay");

  const paused = await voice.manageRoutine!(
    { action: "pause", title: "Check deploy", evidence: "Pause Check deploy" },
    "voice-rt-2",
    "Pause Check deploy.",
    () => true,
  );
  assert.equal(paused.ok, true);
  assert.equal(routines.list()[0]?.enabled, false);

  const listedRoutines = await voice.listRoutines!({});
  assert.equal(listedRoutines.ok, true);
  if (listedRoutines.ok) assert.match(listedRoutines.result, /Check deploy/);

  // 5. Personas: list, read, delegate to saved persona, refuse project bot via persona tool.
  const personas = await voice.listPersonas!({});
  assert.equal(personas.ok, true);
  if (personas.ok) assert.match(personas.result, /Coach/);

  const personaRead = await voice.listPersonas!({ persona: "Coach" });
  assert.equal(personaRead.ok, true);
  if (personaRead.ok) assert.match(personaRead.result, /Focus on the PR first/);

  const delegated = await voice.delegatePersona!("Coach", "Ask Coach for my top priority.", "voice-p-1", () => true);
  assert.deepEqual(delegated, { id: "voice-p-1" });
  assert.equal(personaSends.length, 1);
  assert.equal(personaSends[0]?.id, "coach");
  assert.equal(personaSends[0]?.sourceMessageId, "voice-persona:voice-p-1:coach");

  const wrongTarget = await voice.delegatePersona!("Calendar", "Ask Calendar to fix it.", "voice-p-2", () => true);
  assert.ok("answer" in wrongTarget, "project bot is rejected by send_to_persona");
  assert.match(wrongTarget.answer, /send_to_project/i);

  // 6. Provider usage limits read.
  const usage = await voice.usageLimits!({});
  assert.equal(usage.ok, true);
  if (usage.ok) assert.match(usage.result, /Missing windows or expired snapshots|Missing or expired/);

  // 7. Pending permission request, stopped host, and revoked device block ALL voice mutations & delegations.
  let pendingApproval = true;
  t.mock.method(f.chat, "blockingPending", () =>
    (pendingApproval ? [{ key: "perm-1", kind: "permission", status: "pending", blocking: true }] : []) as ReturnType<T3ChatCoordinator["blockingPending"]>,
  );
  const blockedByApproval = await voice.manageRoutine!(
    { action: "resume", title: "Check deploy", evidence: "Resume Check deploy" },
    "voice-rt-blocked",
    "Resume Check deploy.",
    () => true,
  );
  assert.equal(blockedByApproval.ok, false);
  if (!blockedByApproval.ok) assert.match(blockedByApproval.error, /pending question or permission/i);
  const blockedMem = await voice.rememberFact!(
    { key: "owner.note", category: "preference", value: "Likes tea", evidence: "I like tea" },
    "voice-mem-blocked",
    "I like tea.",
    () => true,
  );
  assert.equal(blockedMem.ok, false);
  pendingApproval = false;

  // Stopped/paused Tot blocks mutations too.
  f.store.set(`chat-automation:${f.session.id}`, { at: new Date().toISOString(), paused: true });
  const blockedByStop = await voice.manageRoutine!(
    { action: "resume", title: "Check deploy", evidence: "Resume Check deploy" },
    "voice-rt-stopped",
    "Resume Check deploy.",
    () => true,
  );
  assert.equal(blockedByStop.ok, false);
  if (!blockedByStop.ok) assert.match(blockedByStop.error, /stopped/i);
  f.store.set(`chat-automation:${f.session.id}`, null);

  // Revoked device blocks further calls.
  deviceAllowed = false;
  const revokedDelegation = await voice.delegatePersona!("Coach", "Ask Coach again.", "voice-p-3", () => true);
  assert.ok("answer" in revokedDelegation);
  assert.match(revokedDelegation.answer, /no longer connected/i);
  await assert.rejects(voice.recallMemory!({ query: "weather.location" }), /no longer connected/);
});

test("mainVoiceChat lists all authorized projects without scratch or Channels noise, resolves aliases honestly, and chunks large PR queries", async (t) => {
  const f = fixture(t, "tot-chat:session");
  f.store.set("connection", { environmentId: "native", owner: "tot", endpoint: "http://127.0.0.1:4100" });
  f.store.set("chat-t3-runtime", {
    environmentId: "native",
    workspace: join(f.directory, "workspace"),
    baseDir: f.directory,
  });
  const manyProjects = [
    { id: "proj-scratch", title: "No project", workspaceRoot: join(f.directory, "scratch") },
    { id: "proj-atlas", title: "atlas-0002", workspaceRoot: "/fixtures/atlas-0002", repositoryIdentity: { canonicalKey: "github.com/example/atlas-0002" } },
    { id: "proj-swift", title: "swiftbuild", workspaceRoot: "/fixtures/swiftbuild", repositoryIdentity: { canonicalKey: "github.com/example/swiftbuild" } },
    ...Array.from({ length: 18 }, (_, i) => ({
      id: `proj-extra-${i + 1}`,
      title: `service-${String(i + 1).padStart(2, "0")}`,
      workspaceRoot: `/fixtures/service-${String(i + 1).padStart(2, "0")}`,
      repositoryIdentity: { canonicalKey: `github.com/example/service-${String(i + 1).padStart(2, "0")}` },
    })),
    { id: "proj-tot", title: "tot", workspaceRoot: "/fixtures/tot", repositoryIdentity: { canonicalKey: "github.com/hapwi/tot" } },
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `proj-tail-${i + 1}`,
      title: i === 0 ? "Tot Releases" : `tail-${i + 1}`,
      workspaceRoot: `/fixtures/tail-${i + 1}`,
      repositoryIdentity: { canonicalKey: `github.com/example/tail-${i + 1}` },
    })),
  ];
  f.store.set("discovery", { environmentId: "native", projects: manyProjects });
  f.chat.actAs = new ActAs(f.directory, f.store);

  const prRequests: { projectIds?: string[]; limit?: number; state?: string }[] = [];
  t.mock.method(f.chat.rpc, "projectSnapshot", async () =>
    manyProjects.map((project) => ({ ...project, deletedAt: null })),
  );
  t.mock.method(f.chat.rpc, "request", async (method: string, params: Record<string, unknown>) => {
    if (method === "pullRequests.list") {
      const ids = (params.projectIds as string[] | undefined) ?? [];
      const limit = Number(params.limit ?? 15);
      prRequests.push({ projectIds: ids, limit, state: String(params.state ?? "open") });
      const entries = ids.flatMap((id) => {
        const proj = manyProjects.find((p) => p.id === id)!;
        return Array.from({ length: limit }, (_, idx) => ({
          host: "github.com",
          repository: `example/${proj.title}`,
          projectId: id,
          projectTitle: proj.title,
          number: 100 + idx,
          title: `${proj.title} PR ${100 + idx} with descriptive release summary text`,
          url: `https://github.com/example/${proj.title}/pull/${100 + idx}`,
          state: String(params.state ?? "open"),
          isDraft: false,
          baseBranch: "main",
          headBranch: `feat/${proj.title}-${idx}`,
          updatedAt: id === "proj-atlas" && idx === 0 ? "2026-12-07T01:00:00Z" : `2026-12-01T0${idx}:00:00Z`,
          mergedAt: id === "proj-tot" && idx === 0
            ? "2026-12-07T06:00:00Z"
            : id === "proj-atlas" && idx === 0
              ? "2026-12-01T18:00:00Z"
              : `2026-11-${String(20 + idx).padStart(2, "0")}T12:00:00Z`,
        }));
      });
      return {
        entries,
        errors: [],
        providers: [{ host: "github.com", configured: true, detail: null, projectCount: ids.length }],
        truncated: false,
        nextCursors: {},
      };
    }
    return {};
  });
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({
    projects: manyProjects,
    threads: [nativeThread("atlas-task", {
      projectId: "proj-atlas", title: "Fix the Atlas date picker", activeRunId: "atlas-run", status: "running",
    })],
  }));

  const voice = mainVoiceChat(f.chat, voiceThreads(f.chat), () => {}, () => true)!;

  const listed = await voice.listProjects!({});
  assert.equal(listed.ok, true);
  if (listed.ok) {
    assert.doesNotMatch(listed.result, /Channels|No project/);
    const data = JSON.parse(listed.result) as { total: number; returned: number; hasMore: boolean; projects: { name: string }[] };
    assert.equal(data.total, 26);
    assert.equal(data.returned, 26);
    assert.equal(data.hasMore, false);
    assert.ok(data.projects.some((p) => p.name === "tot"), "project past index 8 is visible in list_projects");
    assert.ok(data.projects.some((p) => p.name === "atlas-0002"));
  }
  const paged = await voice.listProjects!({ offset: 10, limit: 5 });
  assert.equal(paged.ok, true);
  if (paged.ok) {
    const data = JSON.parse(paged.result) as { total: number; offset: number; returned: number; hasMore: boolean; nextOffset?: number };
    assert.equal(data.total, 26);
    assert.equal(data.offset, 10);
    assert.equal(data.returned, 5);
    assert.equal(data.hasMore, true);
    assert.equal(data.nextOffset, 15);
  }
  const filtered = await voice.listProjects!({ query: "the main Tot app" });
  assert.equal(filtered.ok, true);
  if (filtered.ok) {
    const data = JSON.parse(filtered.result) as { matched: number; projects: { name: string }[] };
    assert.equal(data.matched, 1);
    assert.equal(data.projects[0]?.name, "tot");
  }
  const inventory = await voice.projectRequest!("Which projects are registered?", "inv-26", () => true);
  assert.ok(inventory && "answer" in inventory);
  assert.doesNotMatch(inventory.answer, /Channels|No project/);
  assert.match(inventory.answer, /26 registered projects/);

  const totPrs = await voice.listPullRequests!({ project: "the main Tot app", state: "merged" });
  assert.equal(totPrs.ok, true, totPrs.ok ? "" : totPrs.error);
  if (totPrs.ok) {
    const data = JSON.parse(totPrs.result) as { project: string; entries: { project: string }[] };
    assert.equal(data.project, "tot");
    assert.equal(data.entries[0]?.project, "tot");
  }
  const compactPrs = await voice.listPullRequests!({ project: "swift build", state: "open" });
  assert.equal(compactPrs.ok, true, compactPrs.ok ? "" : compactPrs.error);

  const spoken = await voice.listProjects!({ query: "Atlas zero zero zero two" });
  assert.deepEqual(spoken.ok && JSON.parse(spoken.result).projects.map((row: { name: string }) => row.name), ["atlas-0002"]);
  const spokenPrs = await voice.listPullRequests!({ project: "Atlas zero zero zero two", state: "merged" });
  assert.equal(spokenPrs.ok && JSON.parse(spokenPrs.result).entries[0]?.project, "atlas-0002");
  prRequests.length = 0;
  assert.deepEqual(await voice.listPullRequests!({ state: "merged" }), {
    ok: false,
    error: "Which registered project should I check pull requests for?",
  });
  assert.equal(prRequests.length, 0);

  const partial = await voice.listPullRequests!({ project: "Atl", state: "merged" });
  assert.equal(partial.ok, false, "a partial word does not silently pick a project");
  if (!partial.ok) assert.match(partial.error, /atlas-0002/);
  const shortName = await voice.listPullRequests!({ project: "Atlas", state: "merged" });
  assert.equal(shortName.ok && JSON.parse(shortName.result).entries[0]?.project, "Atlas");
  const runningTot = await voice.runningWork!("the Tot project");
  assert.match(runningTot, /Nothing is running in tot/i);
  assert.match(await voice.runningWork!("Atlas"), /running in Atlas\./i);
  assert.equal(await voice.openTasks!("the Tot project"), "I found no open work in the host’s current task view in tot.");
  assert.equal(await voice.openTasks!("Atlas zero zero zero two"),
    "I found 1 open task in Atlas. Fix the Atlas date picker.");
  const runningMissing = await voice.runningWork!("NonexistentRepo");
  assert.doesNotMatch(runningMissing, /Channels/);

  prRequests.length = 0;
  const allMerged = await voice.listPullRequests!({ allProjects: true, state: "merged", limit: 5 });
  assert.equal(allMerged.ok, true, allMerged.ok ? "" : allMerged.error);
  if (allMerged.ok) {
    const data = JSON.parse(allMerged.result) as { count: number; entries: { project: string; mergedAt?: string }[]; complete: boolean };
    assert.equal(data.entries.length, 5);
    assert.equal(data.entries[0]?.project, "tot", "latest merged PR sorts by mergedAt (Dec 7 06:00), not stale updatedAt");
    assert.equal(data.complete, true);
    assert.ok(prRequests.length >= 2, "multi-project PR lookup batches across chunks to avoid 23 KB page overflow");
  }
});

test("Live Voice delegation matches text chat project ownership, routing conflict, evidence, approval, and persona readback rules without duplicates", async (t) => {
  const f = fixture(t, "tot-chat:session");
  f.store.set("connection", { environmentId: "native", owner: "tot", endpoint: "http://127.0.0.1:4100" });
  f.store.set("chat-t3-runtime", { environmentId: "native", workspace: join(f.directory, "workspace"), baseDir: f.directory });
  f.store.set("discovery", {
    environmentId: "native",
    projects: [
      { id: "proj-cal", title: "atlas-0002", workspaceRoot: "/fixtures/atlas-0002", repositoryIdentity: { canonicalKey: "github.com/example/atlas-0002" } },
      { id: "proj-sol", title: "Sol", workspaceRoot: "/fixtures/sol", repositoryIdentity: { canonicalKey: "github.com/hapwi/sol" } },
      { id: "proj-tot", title: "Tot", workspaceRoot: "/fixtures/tot", repositoryIdentity: { canonicalKey: "github.com/hapwi/tot" } },
      { id: "proj-t3c", title: "t3 tot checker", workspaceRoot: "/fixtures/t3-tot-checker", repositoryIdentity: { canonicalKey: "github.com/hapwi/t3-tot-checker" } },
    ],
  });
  f.store.set("project-bot-relay-started-at", 0);

  const actAs = f.chat.actAs = new ActAs(f.directory, f.store);
  actAs.save({
    id: "coach",
    name: "Coach",
    description: "Daily planning coach.",
    instructions: "Help the user prioritize their day.",
  });
  const calBot = actAs.recipient("project:proj-cal");
  const calThreadId = "tot-project-bot:proj-cal";
  const coachThreadId = "tot-persona:coach";
  const calProjection = nativeProjection({ thread: nativeThread(calThreadId, { projectId: "proj-cal", creationSource: "server" }) });
  const coachProjection = nativeProjection({ thread: nativeThread(coachThreadId, { creationSource: "server" }) });
  f.projections.set(calThreadId, calProjection);
  f.projections.set(coachThreadId, coachProjection);
  actAs.bindThread(calBot.id, calThreadId);
  f.store.set(`act-as-thread-project:${calThreadId}`, "proj-cal");
  f.store.set(`act-as-project-thread:${calBot.id}:proj-cal`, calThreadId);
  actAs.bindThread("coach", coachThreadId);

  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({
    threads: [f.parent.thread, calProjection.thread, coachProjection.thread],
  }));
  t.mock.method(T3ChatClient.prototype, "request", () => new Promise(() => {}));
  const delivery = actAs.delivery = new PersonaThreads(f.chat, actAs);
  t.after(() => delivery.close());
  const check = () => (delivery as unknown as { check(): Promise<void> }).check();

  const dispatched: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    dispatched.push(command);
    return { sequence: dispatched.length };
  });
  t.mock.method(f.chat, "recordFact", async () => ({ messageId: "fact-1", sequence: 1 }));

  const voice = mainVoiceChat(f.chat, voiceThreads(f.chat), () => {}, () => true)!;

  // 1. Self-source app-control guard matches text chat: never route Tot routine/quota requests to hapwi/tot source bot.
  const selfAppControl = await voice.projectDelegate!("Tot", "Ask Tot to pause my daily routine.", "v-self-1", () => true);
  assert.ok("answer" in selfAppControl);
  assert.match(selfAppControl.answer, /handle Tot routines, usage limits/i);
  assert.equal(dispatched.length, 0);

  // 2. Named-project conflict and near-name guards match text chat's projectHandoffConflict.
  const wrongRepo = await voice.projectDelegate!("Atlas", "Ask Atlas to fix github.com/hapwi/other.", "v-conflict-1", () => true);
  assert.ok("answer" in wrongRepo);
  assert.match(wrongRepo.answer, /No handoff was sent/i);

  const nearNameConflict = await voice.projectDelegate!("t3 tot checker", "Ask yogi tot checker to inspect the renderer.", "v-conflict-2", () => true);
  assert.ok("answer" in nearNameConflict);
  assert.match(nearNameConflict.answer, /No handoff was sent/i);

  const combinedProjects = await voice.projectDelegate!("Atlas", "Ask Atlas to check the build and ask Sol to review the PR.", "v-conflict-3", () => true);
  assert.ok("answer" in combinedProjects);
  assert.match(combinedProjects.answer, /both Atlas and Sol/i);
  assert.equal(dispatched.length, 0, "conflicting or combined requests never dispatch");

  actAs.save({ id: "sol-persona", name: "Sol", description: "Planning", instructions: "Prioritize tasks." });
  assert.deepEqual(await voice.projectRequest!("Ask Sol to review the plan.", "v-ambiguous", () => true), {
    answer: "I found both a registered project and a persona named Sol. Did you mean the project or the persona?",
  });
  assert.equal(dispatched.length, 0, "disambiguation happens before either recipient gets a message");

  // 3. Authorized project delegation forwards verified userEvidence identically to text chat and is idempotent.
  const calText = "Ask Atlas to fix the timezone offset without deploying.";
  const calSent = await voice.projectRequest!(calText, "v-cal-1", () => true);
  assert.deepEqual(calSent, { id: "v-cal-1" });
  assert.equal(dispatched.length, 1);
  assert.equal(voice.reply("v-cal-1")?.handoffs?.[0]?.bot, "Atlas");
  const calCmd = dispatched[0] as unknown as {
    type: string;
    threadId: string;
    text: string;
    context?: { totVoice?: boolean; totProjectHandoff?: { userEvidence?: string } };
  };
  assert.equal(calCmd.type, "message.dispatch");
  assert.equal(calCmd.threadId, calThreadId);
  assert.equal(calCmd.text, calText);
  assert.equal(calCmd.context?.totVoice, true);
  assert.equal(calCmd.context?.totProjectHandoff?.userEvidence, calText);
  // Idempotent replay does not dispatch a second command.
  assert.deepEqual(await voice.projectDelegate!("Atlas", calText, "v-cal-1", () => true), { id: "v-cal-1" });
  assert.equal(dispatched.length, 1);

  // 4. Authorized Act As persona delegation runs through real PersonaThreads, binds actingFor, and speaks settled reply back.
  const coachText = "Ask Coach to prioritize my day.";
  const coachSent = await voice.projectRequest!(coachText, "v-coach-1", () => true);
  assert.deepEqual(coachSent, { id: "v-coach-1" });
  assert.equal(dispatched.length, 2);
  // Idempotent replay does not dispatch again.
  assert.deepEqual(await voice.delegatePersona!("Coach", coachText, "v-coach-1", () => true), { id: "v-coach-1" });
  assert.equal(dispatched.length, 2);

  const pendingReply = voice.reply("v-coach-1");
  assert.equal(pendingReply?.status, "waiting_for_workers");
  assert.equal(pendingReply?.handoffs?.length, 1);
  assert.equal(pendingReply?.handoffs?.[0]?.bot, "Coach");
  assert.equal(pendingReply?.handoffs?.[0]?.result, null);

  // Settle Coach's run inside real PersonaThreads and verify correlated readback.
  const coachCmd = dispatched[1] as unknown as { messageId: string };
  coachProjection.runs = [{
    id: "run-coach-1",
    ordinal: 1,
    status: "completed",
    userMessageId: coachCmd.messageId,
    createdAt: "2026-12-07T15:00:00Z",
    startedAt: "2026-12-07T15:00:01Z",
    completedAt: "2026-12-07T15:00:05Z",
  } as unknown as ChatProjection["runs"][number]];
  coachProjection.messages = [
    { id: coachCmd.messageId, role: "user", text: coachText, runId: "run-coach-1", threadId: coachThreadId, createdAt: "2026-12-07T15:00:00Z" } as ChatProjection["messages"][number],
    { id: "coach-reply-1", role: "assistant", text: "Ship the auth fix first, then review PR 42.", runId: "run-coach-1", threadId: coachThreadId, createdAt: "2026-12-07T15:00:04Z" } as ChatProjection["messages"][number],
  ];
  await check();

  const settledReply = voice.reply("v-coach-1");
  assert.equal(settledReply?.handoffs?.[0]?.result, "Ship the auth fix first, then review PR 42.");

  // Stopped persona run reports stopped instead of leaking output.
  f.store.set("stopped-run:run-coach-1", true);
  assert.equal(voice.reply("v-coach-1")?.handoffs?.[0]?.result, "The request to Coach was stopped.");
  f.store.set("stopped-run:run-coach-1", null);

  // Credential-bearing persona reply is never spoken aloud.
  f.store.set(`act-as-result:${coachCmd.messageId}`, {
    text: "Use token sk-proj-1234567890abcdefghijklmnop",
    runId: "run-coach-1",
    messageId: "act-as-reply:run-coach-1",
    delivered: true,
  });
  assert.match(voice.reply("v-coach-1")?.handoffs?.[0]?.result ?? "", /credential/i);

  // 5. Ambiguity between a project bot and a persona sharing the same name asks instead of guessing.
  actAs.save({
    id: "calendar-persona",
    name: "Atlas",
    description: "Personal calendar planner.",
    instructions: "Help schedule personal events.",
  });
  const ambiguous = await voice.projectRequest!("Ask Atlas to plan Friday.", "v-ambig-1", () => true);
  assert.ok(ambiguous && "answer" in ambiguous);
  assert.match(ambiguous.answer, /both a registered project and a persona/i);
  assert.equal(dispatched.length, 2, "ambiguous project/persona name never dispatches");
});

async function verifyVoiceProjectResult(
  t: test.TestContext,
  mode: "bot reply" | "worker result" | "unavailable worker result" | "mixed request",
) {
  const f = fixture(t, "tot-chat:session");
  const threadId = "tot-project-bot:calendar";
  f.store.set("connection", { environmentId: "native", owner: "tot" });
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("discovery", { environmentId: "native", projects: [
    { id: "project", title: "Atlas", workspaceRoot: "/fixtures/calendar" },
  ] });
  f.store.set("project-bot-relay-started-at", 0);
  const actAs = f.chat.actAs = new ActAs(f.directory, f.store);
  const bot = actAs.recipient("project:project");
  const project = nativeProjection({ thread: nativeThread(threadId, { creationSource: "server" }) });
  f.projections.set(threadId, project);
  actAs.bindThread(bot.id, threadId);
  f.store.set(`act-as-thread-project:${threadId}`, "project");
  f.store.set(`act-as-project-thread:${bot.id}:project`, threadId);
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({ threads: [f.parent.thread, project.thread] }));
  t.mock.method(T3ChatClient.prototype, "request", () => new Promise(() => {}));
  const delivery = actAs.delivery = new PersonaThreads(f.chat, actAs);
  t.after(() => delivery.close());
  const check = () => (delivery as unknown as { check(): Promise<void> }).check();
  const dispatches: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    dispatches.push(command);
    return { sequence: dispatches.length };
  });
  const relays: string[] = [];
  t.mock.method(f.chat, "recordFact", async (fact: { messageId: string; text: string }, guard?: () => void) => {
    guard?.();
    relays.push(fact.text);
    return { messageId: fact.messageId };
  });
  let deviceAllowed = true;
  const voice = mainVoiceChat(f.chat, voiceThreads(f.chat), () => {}, () => deviceAllowed)!;
  const workId = "voice-calendar-fixture";
  const request = "Ask Main to verify Atlas's build and report back.";
  await voice.submit(request, workId);
  const send = () => actAs.command({ action: "send", id: bot.id, message: request }, workId);
  const sent = await send() as { messageId: string; threadId: string; delivered: boolean };
  assert.equal(sent.threadId, threadId);
  assert.equal(sent.delivered, true);

  project.runs.push(nativeRun("project-start", threadId, "completed", { userMessageId: sent.messageId }));
  project.messages.push(nativeMessage(sent.messageId, { threadId, runId: "project-start", text: request }));
  const worker = { id: "fixture-task", origin: "app_owned", threadId, runId: "project-start",
    childThreadId: "calendar-worker", status: "running", completionWake: "always",
    completionDelivery: { state: "pending" } } as ChatSubagent;
  project.subagents.push(worker);
  await check();
  assert.deepEqual(voice.reply(workId)?.handoffs, [{ id: sent.messageId, bot: "Atlas", result: null }]);

  worker.status = "completed";
  worker.completionDelivery = { ...worker.completionDelivery!, state: "delivered" };
  const result = "Atlas verified build 7426 locally. Nothing was deployed.";
  const completedAt = "2026-10-20T12:00:00.000Z";
  Object.assign(worker, { result, completedAt });
  if (mode !== "bot reply") project.contextTransfers!.push({
    id: "calendar-worker-transfer", type: "subagent_result", status: "consumed",
    sourceThreadId: mode === "unavailable worker result" ? "unrelated-worker" : "calendar-worker",
    targetThreadId: threadId, targetRunId: "project-start",
    sourcePoint: { runId: "calendar-worker-run" }, createdAt: completedAt,
  } as NonNullable<ChatProjection["contextTransfers"]>[number]);
  const outcome = nativeRun("project-wake", threadId, "running", { ordinal: 2, userMessageId: "worker-wake" });
  project.runs.push(outcome);
  project.messages.push(
    nativeMessage("worker-wake", { threadId, runId: outcome.id, createdBy: "agent", creationSource: "server",
      delegatedCompletion: { parentRunId: "project-start", generation: 1, taskIds: [worker.id] } }),
    nativeMessage("progress", { threadId, runId: outcome.id, role: "assistant", text: "The verification is underway." }),
  );
  await check();
  assert.equal(voice.reply(workId)?.handoffs?.[0]?.result, null, "worker completion and bot progress are not the bot result");

  outcome.status = "completed";
  const posted = mode === "bot reply" ? result : "See the project conversation for the result.";
  if (mode === "mixed request") project.messages.push(nativeMessage("separate-project-request", {
    threadId, runId: "project-start", text: "Look up something separate from the call.",
  }));
  project.messages.push(nativeMessage("verified-answer", { threadId, runId: outcome.id, role: "assistant", text: posted }));
  await check();
  assert.deepEqual(relays, [], "a newer Main turn still owns Main's posting order");
  const readback = mode === "bot reply" || mode === "worker result"
    ? result : "I don’t have a project result I can read aloud.";
  assert.deepEqual(voice.reply(workId)?.handoffs, [{ id: sent.messageId, bot: "Atlas", result: readback }],
    "the active call can speak the exact completed project reply without waiting for Main");
  f.store.set("stopped-run:project-wake", { requestedAt: new Date().toISOString() });
  assert.equal(voice.reply(workId)?.handoffs?.[0]?.result, "The project request was stopped.");
  f.store.delete("stopped-run:project-wake");
  if (mode === "worker result") {
    f.store.set("stopped-run:calendar-worker-run", { requestedAt: new Date().toISOString() });
    assert.equal(voice.reply(workId)?.handoffs?.[0]?.result, "The project request was stopped.");
    f.store.delete("stopped-run:calendar-worker-run");
  }
  const discovery = f.store.get("discovery")!;
  f.store.set("discovery", { ...discovery, projects: [] });
  assert.equal(voice.reply(workId)?.handoffs, undefined, "a removed project cannot supply a cached result");
  f.store.set("discovery", discovery);
  assert.equal(voiceFixture(f.chat)!.reply(workId), null, "a different call cannot borrow the receipt");
  deviceAllowed = false;
  assert.equal(voice.reply(workId), null, "a revoked device cannot read the result");

  f.store.set("chat-session:session", { ...f.session, activeRunId: null, activeInputId: null, state: "idle" });
  await check();
  await check();
  await send();
  assert.deepEqual(relays, [`[[act-as:${bot.id}]]\n\n${posted}`]);
  assert.equal(dispatches.filter((command) => command.type === "message.dispatch" && command.threadId === threadId).length, 1);
}

for (const mode of ["bot reply", "worker result", "unavailable worker result", "mixed request"] as const)
  test(`a voice project result is readable before its ordered Main relay (${mode})`,
    (t) => verifyVoiceProjectResult(t, mode));

test("voice overview keeps safe sections and never posts rejected lines or provider errors", async (t) => {
  const f = fixture(t, "tot-chat:session");
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  const facts: string[] = [];
  t.mock.method(f.chat, "recordFact", async ({ text, messageId }: Parameters<typeof f.chat.recordFact>[0]) => { facts.push(text); return { messageId }; });
  const caller = "Please find the latest published build and confirm which devices can install it.";
  for (const scenario of ["partial", "invalid", "timeout"]) {
    const threads = voiceThreads(f.chat, async () => {
      if (scenario === "timeout") throw new Error("timed out: private provider response");
      return { summary: scenario === "invalid" ? caller : "Discussed build availability.",
        decisions: [caller, "Keep staging separate."], takeaways: ["x".repeat(200)], openItems: ["password: secret"] };
    });
    const voice = mainVoiceChat(f.chat, threads, () => {}, () => true)!;
    await voice.record!({ id: scenario, caller });
    assert.equal(await voice.end!(false), scenario === "partial" ? "posted" : "failed");
  }
  assert.match(facts[0]!, /Discussed build availability.*Keep staging separate/s);
  assert.match(facts[1]!, /privacy checks/);
  assert.match(facts[2]!, /timed out/);
  assert.doesNotMatch(facts.join(" "), /latest published build|private provider response|secret|xxx/);
});

test("voice exchanges stay local until End and only one passive overview survives a lost receipt", async (t) => {
  const f = fixture(t, "tot-chat:session");
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  const facts = new Map<string, string>();
  const attempts: string[] = [];
  let responseLost = true;
  t.mock.method(f.chat, "recordFact", async (...[{ messageId, text, role }, _guard, threadId]: Parameters<typeof f.chat.recordFact>) => {
    assert.equal(threadId, f.session.threadId);
    assert.equal(role, undefined);
    attempts.push(messageId);
    facts.set(messageId, text);
    if (responseLost) throw new Error("Receipt missing after commit");
    return { messageId };
  });
  t.mock.method(f.chat, "submit", () => assert.fail("a call overview must not wake Main"));
  const threads = voiceThreads(f.chat, async (_id, _binding, transcript, assertGrant) => {
    assertGrant();
    assert.match(transcript, /Bundle 7426/);
    assert.doesNotMatch(transcript, /don't-share-this/);
    return { summary: "Bundle 7426 is ready.", takeaways: [], decisions: [], openItems: [] };
  });
  const turns: unknown[] = [];
  const voice = mainVoiceChat(f.chat, threads, (snapshot) => turns.push(snapshot), () => true)!;
  const exchange = {
    id: "voice-fixture", caller: "Did the Phoenix build finish?",
    tot: "The build passed locally. Bundle 7426 is ready.",
  };
  await voice.record!(exchange);
  await voice.record!(exchange);
  await voice.record!({ id: "private", caller: "My password: don't-share-this" });
  assert.deepEqual(turns[0], [exchange]);
  assert.equal(turns.length, 2, "replayed transcript is not appended twice");
  assert.equal(facts.size, 0);
  const end = voice.end!(false);
  assert.equal(voice.end!(false), end);
  assert.equal(await end, "queued");
  assert.equal(facts.size, 1);
  assert.equal(attempts.length, 1);
  const text = [...facts.values()][0]!;
  assert.match(text, /Voice call overview.*Bundle 7426/s);
  assert.doesNotMatch(text, /don't-share-this/);

  const restarted = voiceThreads(f.chat);
  responseLost = false;
  f.store.set("chat-session:session", { ...f.session, epoch: "replacement-epoch" });
  await restarted.flush();
  assert.equal(attempts.length, 1, "the overview cannot be routed to a different conversation binding");
  f.store.set("chat-session:session", f.session);
  await restarted.flush();
  await restarted.flush();
  assert.equal(facts.size, 1);
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
});

test("an explicit voice handoff uses Main's intake without moving the call history", async (t) => {
  const f = fixture(t, "tot-chat:session");
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  const commands: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    commands.push(command);
    return { sequence: commands.length };
  });
  const voice = voiceFixture(f.chat)!;
  const messageId = "voice-fixture-main-handoff";
  const text = "Could you ask Main Tot to check whether iOS supports location access?";
  await voice.record!({ id: "caller-only", caller: "Phoenix is the city for this forecast." });
  await voice.submit(text, messageId);
  await voice.submit(text, messageId);
  const sends = commands.filter((command) => command.type === "message.dispatch");
  assert.deepEqual(sends.map(({ messageId, threadId, text }) => ({ messageId, threadId, text })),
    [{ messageId, threadId: f.session.threadId, text }]);
  assert.equal(sends[0]?.dispatchMode?.type, "queue_after_active");
  assert.equal(f.store.all("messages", "role='user'").some((message) => message.text.includes("Phoenix")), false);
  await assert.rejects(voice.submit("Ask Main to do something else.", messageId), /different/i);
  f.store.set(`chat-automation:${f.session.id}`, { at: new Date().toISOString(), paused: true });
  await assert.rejects(voice.submit("Ask Main to review again.", "voice-fixture-paused"), /Tot is stopped/);
  assert.equal(commands.length, 1, "the stopped guard admits no new send");
  f.store.delete(`chat-automation:${f.session.id}`);
  const earlier = { caller: "We were talking about Atlas.", tot: "The latest item was offline drafts." };
  await voice.record!({ id: "atlas-topic", ...earlier });
  const follow = "What was the latest in that project?";
  await voice.submit(follow, "voice-atlas-follow");
  const followSend = commands.find((command) => command.messageId === "voice-atlas-follow");
  assert.equal(followSend?.text, follow);
  assert.equal(f.chat.work("voice-atlas-follow")?.request, follow);
  assert.deepEqual((followSend?.context as { totVoiceContext?: unknown } | undefined)?.totVoiceContext, earlier);
  const named = "What was the latest in the Atlas project?";
  await voice.submit(named, "voice-atlas-named");
  const namedSend = commands.find((command) => command.messageId === "voice-atlas-named");
  assert.equal(namedSend?.text, named);
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    commands.push(command);
    throw new Error("Fixture lost the Main delivery receipt");
  });
  await voice.record!({ id: "reference-topic", caller: "The iOS permission prompt is the topic." });
  const lostId = "voice-fixture-lost-main-receipt";
  const lostText = "Send that to Main.";
  await voice.submit(lostText, lostId);
  await voice.submit(lostText, lostId);
  const lostSends = commands.filter((command) => command.type === "message.dispatch" && command.messageId === lostId);
  assert.equal(lostSends.length, 1);
  assert.equal(lostSends[0]!.text, lostText);
  assert.deepEqual((lostSends[0]!.context as { totVoiceContext?: unknown } | undefined)?.totVoiceContext, { caller: "The iOS permission prompt is the topic." });
  assert.equal(voice.reply(lostId)?.status, "recovering");
  assert.match(voice.reply(lostId)?.messages[0]?.text ?? "", /hasn’t confirmed delivery.*won’t send/);
});

test("a natural voice project question can use Main tools but its call transcript cannot", async (t) => {
  const f = fixture(t, "tot-chat:session");
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("connection", { environmentId: "native", owner: "tot" });
  f.store.set("discovery", { environmentId: "native",
    projects: [{ id: "project", title: "Calendar", workspaceRoot: f.directory }] });
  const actAs = f.chat.actAs = new ActAs(f.directory, f.store);
  const bot = actAs.recipient("project:project");
  const projectThread = "tot-project-bot:calendar";
  actAs.bindThread(bot.id, projectThread);
  f.store.set(`act-as-thread-project:${projectThread}`, "project");
  f.store.set(`act-as-project-thread:${bot.id}:project`, projectThread);
  const project = nativeProjection({
    thread: nativeThread(projectThread, { creationSource: "server", projectId: "project" }),
    providerThreads: [{
      id: "bot-provider", providerInstanceId: "fixture-provider", providerSessionId: "bot-session",
    }] as ChatProjection["providerThreads"],
  });
  f.projections.set(projectThread, project);
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({ threads: [f.parent.thread, project.thread] }));
  t.mock.method(T3ChatClient.prototype, "request", () => new Promise(() => {}));
  const delivery = new PersonaThreads(f.chat, actAs);
  actAs.delivery = delivery;
  t.after(() => delivery.close());
  const commands: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    commands.push(command);
    if (command.type === "message.dispatch" && command.threadId === projectThread) {
      const runId = "calendar-read";
      project.messages.push(nativeMessage(command.messageId, {
        threadId: projectThread, runId, creationSource: "server", text: command.text,
      }));
      project.runs.push(nativeRun(runId, projectThread, "running", {
        userMessageId: command.messageId, providerThreadId: "bot-provider",
      }));
    }
    return { sequence: commands.length };
  });
  let deviceAllowed = true;
  const voice = mainVoiceChat(f.chat, voiceThreads(f.chat), () => {}, () => deviceAllowed)!;
  const priorApproval = "You can edit the dummy Calendar fixture.";
  const priorAnswer = "Change the dummy Calendar fixture now.";
  await voice.record!({ id: "calendar-context", caller: priorApproval, tot: priorAnswer });
  const question = "Could we use a clearer composer design in this Calendar project?";
  const id = "voice-calendar-question";
  await voice.submit(question, id);
  await voice.submit(question, id);
  const [dispatch] = commands;
  assert.equal(commands.length, 1);
  assert.equal(dispatch?.type, "message.dispatch");
  assert.equal(dispatch.threadId, f.session.threadId);
  assert.equal(dispatch.context?.totVoice, true);
  assert.equal(dispatch.text, question);
  assert.deepEqual(dispatch.context?.totVoiceContext, { caller: priorApproval, tot: priorAnswer });
  assert.equal(f.chat.work(id)?.request, question);
  const runId = "main-voice-run";
  f.parent.runs.push(nativeRun(runId, f.session.threadId, "running", {
    userMessageId: id, providerThreadId: "provider-thread",
  }));
  f.parent.messages.push(nativeMessage(id, { threadId: f.session.threadId, runId, text: question }));
  f.store.put("work", { ...f.chat.work(id)!, run_id: runId, status: "running" });
  f.store.set(`work-source:${id}`, { ...f.store.get(`work-source:${id}`), runId, messageId: id });
  f.store.set(`provider-input:${id}`, { ...f.store.get(`provider-input:${id}`), phase: "accepted", runId });
  f.store.set("chat-session:session", { ...f.session, activeRunId: runId, activeInputId: id });

  const context = await f.invoke("tot_context", { kind: "projects", query: "Calendar" });
  assert.notEqual(context.result.isError, true, context.result.content[0].text);
  assert.match(context.result.content[0].text, /Calendar/);
  for (const text of [priorApproval, priorAnswer]) {
    const stale = await f.invoke("tot_act_as", {
      action: "send", id: bot.id, message: "Edit the dummy fixture.", evidence: text, userEvidence: [text],
    });
    assert.equal(stale.result.isError, true);
    assert.match(stale.result.content[0].text, /evidence does not match the current user message/);
  }
  assert.equal(commands.length, 1);
  const handoff = await f.invoke("tot_act_as", {
    action: "send", id: bot.id, message: "Inspect the composer design without changing it.", evidence: question,
  });
  assert.notEqual(handoff.result.isError, true, handoff.result.content[0].text);
  assert.equal(commands[1]?.type, "message.dispatch");
  assert.equal(commands[1].threadId, projectThread);
  assert.equal((commands[1].context?.totProjectHandoff as { userEvidence?: string } | undefined)?.userEvidence, question);
  assert.equal(voice.reply(id)?.handoffs?.[0]?.bot, "Calendar");

  const claims = { threadId: "tot-voice-call:legacy", runtimeProviderSessionId: "voice-session" };
  assert.match((await f.invoke("tot_context", { kind: "projects", query: "Calendar" }, claims)).result.content[0].text,
    /Call transcripts do not have Tot tool access/);
  assert.equal((await f.invoke("t3_thread_send", { text: "send" }, claims)).result.isError, true);
  t.mock.method(f.chat, "blockingPending", () => [{}] as ReturnType<T3ChatCoordinator["blockingPending"]>);
  await assert.rejects(voice.submit("Check the Calendar project.", "pending-gate"), /pending question or permission/);
  deviceAllowed = false;
  await assert.rejects(voice.submit("Check the Calendar project.", "revoked-gate"), /no longer connected/);
  assert.equal(commands.length, 2, "the pending decision and revoked device admit no dispatch");
  assert.deepEqual(f.nativeCalls, [], "a transcript cannot invoke a native tool by borrowing Main access");
});

const naturalProjectReset = "we can get rid of anything thats not accounted for. we dont need any local work. just get everything in sync please with remote main. so the remaining things just get rid of them please";

const projectCloseout = "and also yeah everything is shipped so dothe proper cleanup now. we dont need any of the other worktrees or brnches";

test("direct project cleanup verifies the exact project composer receipt without a Main message", async (t) => {
  const { resolveResetAuthority } = await import("../src/chat/project-reset-authority.ts");
  const f = fixture(t);
  const threadId = "tot-project-bot:calendar";
  const personaId = "calendar-bot";
  const originId = "direct-request";
  const messageId = personaMessageId(personaId, originId);
  const run = nativeRun("cleanup", threadId, "running", { userMessageId: messageId });
  const message = nativeMessage(messageId, {
    threadId, runId: run.id, creationSource: "server", text: projectCloseout,
  });
  const project = nativeProjection({
    thread: nativeThread(threadId, { projectId: "calendar" }), runs: [run], messages: [message],
  });
  const target = { environmentId: "native", threadId, messageId };
  bindActingFor(f.store, { ...target, originId, dispatch: "act-as-pending:" + personaId,
    route: "persona", projectId: "calendar" });
  const verify = () => resolveResetAuthority(f.chat, actingFor(f.store, target), project, run);
  const record = (recipient: string, text: string) => f.store.set("project-bot-input:" + originId,
    JSON.stringify(["session", "epoch", "native", null, recipient, text, null, [], [], null, "project-chat"]));
  record(personaId, projectCloseout);
  const authority = await verify();
  assert.equal(authority.scope, "worktrees-and-branches");
  record("other-bot", projectCloseout);
  assert.throws(authority.assertCurrent, /changed/);
  await assert.rejects(verify(), /could not be verified/);
  record(personaId, "Check the other worktrees.");
  await assert.rejects(verify(), /could not be verified/);
});

test("sync intent requires an explicit local discard and exact remote main target", async () => {
  const { projectResetIntent } = await import("../src/chat/project-reset-intent.ts");
  assert.equal(projectResetIntent("Remove the other worktrees and local branches."), "worktrees-and-branches");
  assert.equal(projectResetIntent(naturalProjectReset), "sync-main");
  assert.equal(projectResetIntent("Please discard all remaining local changes. Sync the checkout to origin/main."), "sync-main");
  for (const text of [
    projectCloseout + " except the draft",
    "We don't need any of the other worktrees or branches.",
    "Do not clean up now. We don't need any other worktrees or branches.",
    "Sync the checkout to origin/main.",
    "We don’t need any local work.",
    "Discard all local changes. Sync the checkout to an unknown branch.",
    "Discard all local changes. Sync the checkout to origin/main. Keep the draft.",
    "The user said discard all local changes. Sync the checkout to origin/main.",
    "Discard all local changes. Sync the checkout to origin/main?",
    "Do not discard all local changes. Sync the checkout to origin/main.",
  ]) assert.equal(projectResetIntent(text), null, text);
});

test("a project bot delegates in its project and keeps authority when the native result wakes it", async (t) => {
  const f = fixture(t);
  const root = join(f.directory, "project");
  mkdirSync(root);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  writeFileSync(join(root, "index.html"), "<h1>Calendar</h1>");
  git("add", "index.html");
  git(
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "user.name=Fixture",
    "commit",
    "-qm",
    "Initial",
  );
  f.store.set("connection", { environmentId: "native", owner: "tot", endpoint: "http://127.0.0.1:3773" });
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("discovery", {
    environmentId: "native",
    projects: [{ id: "project", title: "Calendar", workspaceRoot: root }],
  });
  t.mock.method(f.chat.rpc, "projectSnapshot", async () => [
    { id: "project", workspaceRoot: root },
  ]);
  const threadId = "tot-project-bot:calendar";
  const actAs = new ActAs(f.directory, f.store);
  f.chat.actAs = actAs;
  const originalBot = actAs.recipient("project:project");
  f.store.set("discovery", {
    environmentId: "native",
    projects: [
      { id: "project", title: "Calendar", workspaceRoot: root },
      { id: "new-project", title: "New project", workspaceRoot: join(root, "new-project") },
    ],
  });
  const newBot = actAs.recipient("project:new-project");
  assert.equal(newBot.projectBot, true);
  assert.equal(actAs.threadOf(newBot.id), null);
  assert.equal(actAs.recipient("project:project").id, originalBot.id);
  actAs.bindThread(actAs.recipient("project:project").id, threadId);
  f.store.set(`act-as-thread-project:${threadId}`, "project");
  bindActingFor(f.store, {
    environmentId: "native",
    originId: "calendar-request",
    dispatch: "project-message",
    threadId,
    messageId: "project-message",
    route: "persona",
    projectId: "project",
  });
  const project = nativeProjection({
    thread: nativeThread(threadId, { projectId: "project", creationSource: "server", runtimeMode: "full-access" }),
    runs: [
      nativeRun("start", threadId, "completed", { userMessageId: "project-message", ordinal: 1 }),
      nativeRun("wake", threadId, "running", {
        userMessageId: "wake-message",
        providerThreadId: "bot-provider",
        ordinal: 2,
      }),
    ],
    messages: [
      nativeMessage("previous-calendar-findings", {
        threadId, role: "assistant", text: "The calendar endpoint was verified against the guide.",
      }),
      nativeMessage("wake-message", {
        runId: "wake",
        delegatedCompletion: { parentRunId: "start", generation: 1, taskIds: ["prior-task"] },
      }),
    ],
    providerThreads: [
      {
        id: "bot-provider",
        providerSessionId: "bot-session",
        providerInstanceId: "fixture-provider",
      },
    ] as ChatProjection["providerThreads"],
    subagents: [
      {
        id: "prior-task",
        origin: "app_owned",
        threadId,
        childThreadId: "prior-thread",
        runId: "start",
        title: "Calendar layout",
        prompt: "Adjust the calendar layout.",
        updatedAt: "2026-10-20T00:00:00Z",
        status: "completed",
        result: "Verified the calendar integration.",
      },
    ] as ChatSubagent[],
  });
  f.projections.set(threadId, project);
  const claims = { threadId, runtimeProviderSessionId: "bot-session" };
  assert.equal(isTotConversationThread(threadId, root), true);
  const instructions = totChatApplicationInstructions(root, threadId);
  assert.match(instructions, /persistent lead for this project/);
  assert.match(instructions, /tot:project-operations/);
  assert.match(instructions, /Steer related unfinished work with tot_thread_send/);
  assert.ok(Buffer.byteLength(instructions) < 11000);
  assert.doesNotMatch(instructions, /Cut eyebrows|For an ordinary project checkout/);
  const operations = await f.invoke("tot_skills", { action: "read", id: "tot:project-operations" }, claims);
  const guide = operations.result.content[0].text;
  assert.match(guide, /Steer the current unfinished worker/);
  assert.match(guide, /okay do it.*targeted Git commands in tot_terminal/);
  assert.match(guide, /delegate_task with a stable clientRequestId and its own model selection/);
  assert.match(guide, /After dispatching all ready assignments/);
  assert.match(guide, /A settled, dismissed, or fully completed and merged assignment is read-only history/);
  assert.match(instructions, /Keep verification, PR updates, conflict resolution and an authorized PR merge with the owning worker/);
  assert.match(guide, /For an ordinary project checkout, list existing project terminals with tot_terminal/);
  assert.match(guide, /close out its worktree with tot_worktree_cleanup auto/);
  assert.match(instructions, /Opening or updating a PR needs no approval/);
  const tools = (await f.invoke(undefined, {}, claims)).result.tools;
  assert.ok(tools.some((tool: { name: string }) => tool.name === "delegate_task"));
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_shadcn_skill"));
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_shadcn_registry"));
  const shadcn = await f.invoke("tot_shadcn_skill", { document: "rules/composition.md" }, claims);
  assert.match(shadcn.result.content[0].text, /Component Composition/);
  const leadSkill = await f.invoke("tot_shadcn_skill");
  assert.match(leadSkill.result.content[0].text, /name: shadcn/);
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_message_tot"));
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_thread_findings"));
  const botFindings = await f.invoke("tot_thread_findings", { query: "calendar endpoint" }, claims);
  assert.equal(botFindings.result.structuredContent.matches[0].messageId, "previous-calendar-findings");
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_project_workers"));
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_project_dev_server"));
  assert.doesNotMatch(instructions, /Foundry|tot_shared_work|tot_foundry_review/);
  assert.ok(!tools.some((tool: { name: string }) => ["tot_foundry_review", "tot_project_preview", "tot_shared_work"].includes(tool.name)));
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_project_reset"));
  assert.equal((await f.invoke("tot_project_reset", { scope: "branches" }, claims)).result.isError, true);
  git("branch", "-M", "main");
  const expendable = join(f.directory, "scratch-tree");
  git("worktree", "add", "-q", "-b", "unused", expendable);
  writeFileSync(join(expendable, "draft.txt"), "in progress");
  const resetActive = nativeRun("draft-run", "draft-worker", "running");
  const resetPending = nativeRun("draft-next", "draft-worker", "queued");
  const workerThread = nativeThread("draft-worker", { projectId: "project", worktreePath: expendable });
  f.projections.set(workerThread.id, nativeProjection({ thread: workerThread, runs: [resetActive, resetPending] }));
  const resetRoster = t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({ threads: [workerThread] }));
  const resetStop = t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    if (command.type === "queued-run.cancel") { assert.equal(command.runId, resetPending.id); resetPending.status = "cancelled"; }
    else if (command.type === "run.interrupt") { assert.equal(command.runId, resetActive.id); resetActive.status = "interrupted"; }
    else throw new Error("Unexpected reset command");
  });
  f.parent.messages.push(nativeMessage("calendar-request", { threadId: f.parent.thread.id, role: "user",
    createdBy: "user", creationSource: "web", text: "okay do it" }));
  const reviewed = await f.invoke("tot_project_reset", {}, claims);
  assert.equal(reviewed.result.isError, true);
  assert.match(JSON.stringify(reviewed.result.content), /targeted Git commands in tot_terminal/);
  assert.equal(resetStop.mock.callCount(), 0);
  assert.equal(readFileSync(join(expendable, "draft.txt"), "utf8"), "in progress");
  f.parent.messages.at(-1)!.text = "Remove all Git worktrees and local branches except main.";
  f.store.set("chat-access-ceiling", "approval-required");
  assert.equal((await f.invoke("tot_project_reset", {}, claims)).result.isError, true);
  assert.match(git("branch", "--list", "unused").toString(), /unused/);
  f.store.set("chat-access-ceiling", "full-access");
  const reset = await f.invoke("tot_project_reset", {}, claims);
  assert.deepEqual(reset.result.structuredContent, { worktrees: 1, branches: 1, retained: [] }, JSON.stringify(reset));
  assert.equal(resetActive.status, "interrupted");
  assert.equal(resetPending.status, "cancelled");
  resetRoster.mock.restore();
  resetStop.mock.restore();
  assert.equal(git("branch", "--list", "unused").toString().trim(), "");
  git("branch", "unused");
  assert.deepEqual((await f.invoke("tot_project_reset", {}, claims)).result.structuredContent, reset.result.structuredContent);
  assert.equal(git("branch", "--list", "unused").toString().trim(), "unused");
  const remote = join(f.directory, "remote.git");
  const originalMain = git("rev-parse", "HEAD").toString().trim();
  writeFileSync(join(root, ".git", "info", "exclude"), ".env.local\n");
  git("-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "--allow-empty", "-qm", "Remote update");
  const remoteMain = git("rev-parse", "HEAD").toString().trim();
  git("clone", "--bare", ".", remote);
  git("remote", "add", "origin", remote);
  git("branch", "remote-only", remoteMain);
  git("push", "origin", "remote-only");
  git("switch", "-qc", "local-draft");
  git("branch", "-f", "main", originalMain);
  git("worktree", "add", "-q", expendable, "unused");
  writeFileSync(join(expendable, "draft.txt"), "older draft");
  writeFileSync(join(root, "index.html"), "tracked local edit");
  writeFileSync(join(root, "draft.txt"), "untracked local edit");
  writeFileSync(join(root, ".env.local"), "ignored project settings");
  const signedReset = f.parent.messages.find((message) => message.id === "calendar-request")!;
  signedReset.text = naturalProjectReset;
  const roster = t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({ threads: [] }));
  const synchronized = await f.invoke("tot_project_reset", {}, claims);
  roster.mock.restore();
  assert.deepEqual(synchronized.result.structuredContent, { main: remoteMain, worktrees: 1, branches: 3, retained: [] }, JSON.stringify(synchronized));
  assert.equal(git("branch", "--show-current").toString().trim(), "main");
  assert.equal(git("rev-parse", "HEAD").toString().trim(), remoteMain);
  assert.equal(git("status", "--porcelain").toString(), "");
  assert.equal(git("for-each-ref", "--format=%(refname:short)", "refs/heads").toString().trim(), "main");
  assert.match(git("ls-remote", "--heads", "origin").toString(), /refs\/heads\/remote-only/);
  assert.equal(readFileSync(join(root, ".env.local"), "utf8"), "ignored project settings");
  assert.throws(() => readFileSync(join(expendable, "draft.txt")), { code: "ENOENT" });

  {
    writeFileSync(join(root, "package.json"), JSON.stringify({
      packageManager: "bun@1.4.5", devDependencies: { "vite-plus": "1.8.0" }, scripts: { dev: "vp dev" },
    }));
    const empty=await f.invoke("tot_project_dev_server",{action:"commands"},claims);
    assert.equal(empty.result.structuredContent?.checkout?.terminal, "tot_terminal");
    assert.equal(empty.result.structuredContent?.checkout?.devCommand, "vp run dev");
    assert.equal(empty.result.structuredContent?.checkout?.packageManager, "bun");
    rmSync(join(root, "package.json"));
  }
  assert.ok(!tools.some((tool: { name: string }) => tool.name === "t3_thread_wait"));
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_worktree_cleanup"));
  const directText = "use high reasoning for the coupon thing please";
  f.parent.messages.push(nativeMessage("direct-main", {
    role: "user", createdBy: "user", creationSource: "server", text: directText,
  }));
  bindActingFor(f.store, {
    environmentId: "native", threadId, messageId: "direct-project", originId: "direct-main",
    route: "persona", projectId: "project", dispatch: "direct-address",
  });
  f.store.set(`persona-request-kind:${threadId}:direct-project`, "user");
  const botRun = project.runs[1]!;
  botRun.userMessageId = "direct-project";
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_project_files"));
  const files = (args: Record<string, unknown>) => f.invoke("tot_project_files", args, claims);
  const listing = await files({ action: "list" });
  assert.deepEqual(listing.result.structuredContent.entries.map((entry: {name: string}) => entry.name), ["index.html"]);
  assert.equal((await files({ action: "read", path: "index.html" })).result.structuredContent.text, "<h1>Calendar</h1>");
  assert.equal((await files({ action: "read", path: "../outside" })).result.isError, true);
  const imagesRoot = join(homedir(), ".codex", "generated_images");
  mkdirSync(imagesRoot, { recursive: true });
  const imageDir = mkdtempSync(join(imagesRoot, "tot-test-"));
  t.after(() => rmSync(imageDir, { recursive: true, force: true }));
  project.providerThreads[0]!.nativeThreadRef = { nativeId: basename(imageDir), strength: "strong", driver: "codex" };
  const source = join(imageDir, "result.png");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1LkAAAAASUVORK5CYII=", "base64");
  writeFileSync(source, png);
  const edit = { action: "write", path: "label.txt", text: "Calendar" };
  assert.equal((await files(edit)).result.structuredContent?.bytesWritten, 8);
  f.store.set("chat-access-ceiling", "approval-required");
  assert.equal((await files(edit)).result.isError, true);
  f.store.set("chat-access-ceiling", "auto-accept-edits");
  f.store.set("chat-session:session", { ...f.session, selection: { ...f.session.selection, runtimeMode: "auto-accept-edits" } });
  assert.equal((await files(edit)).result.structuredContent.bytesWritten, 8);
  assert.equal(readFileSync(join(root, "label.txt"), "utf8"), "Calendar");
  mkdirSync(join(root, "assets"));
  const saved = await files({ action: "write", path: "assets/logo.png", generatedImage: source });
  assert.equal(saved.result.structuredContent?.bytesWritten, png.length, JSON.stringify(saved.result));
  assert.deepEqual(readFileSync(join(root, "assets/logo.png")), png);
  const remove = { action: "delete", path: "assets/logo.png" };
  assert.equal((await files(remove)).result.structuredContent?.deleted, true);
  assert.throws(() => readFileSync(join(root, "assets/logo.png")), { code: "ENOENT" });
  assert.equal((await files(remove)).result.structuredContent?.deleted, false);
  assert.equal((await files({ ...remove, path: "../outside" })).result.isError, true);
  assert.equal((await files({ ...remove, path: "assets" })).result.isError, true);
  assert.equal((await files({ ...edit, path: "../outside" })).result.isError, true);
  assert.equal((await files({ ...edit, path: ".git/config" })).result.isError, true);
  assert.equal((await files({ action: "write", path: "icon.png", generatedImage: join(root, "label.txt") })).result.isError, true);
  f.store.set("stop:direct-main", { reason: "User stopped" });
  assert.equal((await files({ ...edit, text: "stopped" })).result.isError, true);
  assert.equal(readFileSync(join(root, "label.txt"), "utf8"), "Calendar");
  f.store.delete("stop:direct-main");
  f.store.set("chat-session:session", f.session);
  f.store.delete("chat-access-ceiling");
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_pull_requests"));
  const rpcRequest = f.chat.rpc.request.bind(f.chat.rpc);
  const lookups: unknown[] = [];
  const prLookup = t.mock.method(f.chat.rpc, "request", async (method: string, input: any) => {
    if (method !== "pullRequests.list") return rpcRequest(method as never, input as never);
    lookups.push(input.projectIds);
    return { entries: [], errors: [], providers: [], truncated: false, nextCursors: {} };
  });
  const projectPrList = await f.invoke("tot_pull_requests", {}, claims);
  assert.deepEqual(projectPrList.result.structuredContent.pullRequests, []);
  assert.equal(projectPrList.result.structuredContent.complete, true);
  assert.equal((await f.invoke("tot_pull_requests", { projectIds: ["another"] }, claims)).result.isError, true);
  assert.deepEqual(lookups, [["project"]]);
  prLookup.mock.restore();
  const routes = t.mock.method(f.chat.terminals, "pages", async () => [{name: "Calendar", url: "https://calendar.test:9460", projectId: "project"}]);
  f.store.set("work-client:direct-main", { browserClientId: "desktop" });
  const opened: unknown[] = [];
  f.chat.nativeMcp.browsers = { call: async (client: string, thread: string, name: string, args: unknown) => {
    opened.push({client, thread, name, args});
    return { content: [] };
  } } as never;
  const open = (url: string) => f.invoke("tot_project_dev_server", {action: "open", url}, claims);
  assert.equal((await open("https://other.test/")).result.isError, true);
  const preview = await open("https://calendar.test:9460/schedule");
  assert.notEqual(preview.result.isError, true, JSON.stringify(preview.result));
  assert.deepEqual(opened, [{ client: "desktop", thread: threadId, name: "preview_open",
    args: { url: "https://calendar.test:9460/schedule", open: true } }]);
  routes.mock.restore();
  const directControl = (evidence: string) =>
    f.invoke("tot_worker_control", { action: "set-model", evidence }, claims);
  assert.match((await directControl(directText)).result.content[0].text, /Choose an exact Tot worker thread/);
  assert.match((await directControl("user approved some other change")).result.content[0].text, /current user's exact instruction/);
  const queuedReport = nativeRun("queued-report", threadId, "queued", {
    userMessageId: "queued-worker-message",
    providerThreadId: "bot-provider",
    ordinal: 3,
  });
  project.runs.push(queuedReport);
  let starts = 0;
  t.mock.method(f.chat.terminals, "call", async (
    projection: ChatProjection, _args: unknown, coordinator: boolean, guard: () => void, projectId?: string,
  ) => {
    guard();
    assert.equal(projection.thread.id, threadId);
    assert.equal(projectId, "project");
    assert.equal(coordinator, false);
    starts++;
    return { status: "started" };
  });
  const startTerminal = () => f.invoke("tot_terminal", {
    action: "start", command: "npm run dev", name: "Preview",
  }, claims);
  const started = await startTerminal();
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_terminal"));
  assert.deepEqual(JSON.parse(started.result.content[0].text), { status: "started" });
  f.store.set("stop:direct-main", true);
  assert.equal((await startTerminal()).result.isError, true);
  f.store.delete("stop:direct-main");
  botRun.status = "completed";
  assert.equal((await startTerminal()).result.isError, true);
  assert.equal(starts, 1);
  botRun.status = "running";
  project.runs.pop();
  botRun.userMessageId = "wake-message";
  f.parent.messages.pop();
  const workerPath = join(f.directory, "worker");
  git("worktree", "add", "-qb", "calendar-worker", workerPath);
  const workerProjection = nativeProjection({
    thread: nativeThread("prior-thread", { projectId: "project", worktreePath: workerPath }),
    runs: [nativeRun("worker-result", "prior-thread", "completed")],
  });
  workerProjection.thread.lineage.parentThreadId = threadId;
  workerProjection.thread.lineage.relationshipToParent = "subagent";
  f.projections.set("prior-thread", workerProjection);
  bindActingFor(f.store, {
    environmentId: "native", projectId: "project", threadId: "prior-thread", originId: "prior-calendar-request",
    route: "child", taskId: "prior-task", dispatch: "project-bot-delegate:prior-task",
  });
  t.mock.method(f.chat.rpc, "descriptor", async () => ({
    capabilities: { totProjectBotWorktreeCleanup: true },
  }));
  t.mock.method(T3ChatClient.prototype, "descriptor", async () => ({
    capabilities: { totManagedWorktreeProvenance: true },
  }));
  let workerRunning = true;
  let workerId = "prior-thread";
  let workerSettled = false;
  let sharedCheckoutBusy = false;
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({
    projects: [{ id: "project", workspaceRoot: root }],
    threads: [
      {
        id: workerId,
        projectId: "project",
        worktreePath: workerPath,
        branch: "calendar-worker",
        title: "Calendar layout",
        lineage: { parentThreadId: threadId, relationshipToParent: "subagent" },
        status: workerRunning ? "running" : "completed",
        activeRunId: workerRunning ? "layout-running" : null,
        settledAt: workerSettled ? "2026-10-31" : null,
        latestRunId: "layout-running",
      },
      {
        id: "unrelated-worker",
        projectId: "project",
        status: "running",
        worktreePath: sharedCheckoutBusy ? null : join(f.directory, "another-worktree"),
        lineage: { parentThreadId: "another-project-bot", relationshipToParent: "subagent" },
      },
      {
        id: "settled-worker",
        projectId: "project",
        settledOverride: "settled",
        lineage: { parentThreadId: threadId, relationshipToParent: "subagent" },
      },
    ],
    archivedThreads: [],
  }));
  const historyArgs = { action: "delivery", projectId: "project", requestId: "prior-calendar-request" };
  const leadHistory = (await f.invoke("tot_project_board", historyArgs, claims)).result;
  const mainHistory = (await f.invoke("tot_project_board", historyArgs)).result;
  assert.equal(leadHistory.structuredContent?.workers?.[0]?.threadId, "prior-thread", JSON.stringify(leadHistory));
  assert.deepEqual(mainHistory.structuredContent ?? JSON.parse(mainHistory.content[0].text), leadHistory.structuredContent);
  const inventory = await f.invoke("tot_project_workers", {}, claims);
  const shipSkill = await f.invoke("tot_skills", { action: "read", id: "hapstack:ship" }, claims);
  assert.equal(shipSkill.result.structuredContent?.id, "hapstack:ship");
  assert.match(shipSkill.result.content[1]?.text, /Resolve the delivery remote/);
  assert.deepEqual(inventory.result.structuredContent.workers, [{
    threadId: "prior-thread", title: "Calendar layout", status: "running",
    activeRunId: "layout-running", latestRunId: "layout-running", branch: "calendar-worker", worktreePath: workerPath,
    assignments: [{
      taskId: "prior-task", status: "completed", title: "Calendar layout",
      request: "Adjust the calendar layout.",
    }],
  }]);
  assert.equal((await f.invoke("t3_thread_wait", { threadId: "prior-thread" }, claims)).result.isError, true);
  // Use a separate completed owner for the closeout cases. Its checkout is retired
  // before the later steering cases return to the still-live original assignment.
  const liveTask = project.subagents[0]!;
  workerId = "cleanup-thread";
  project.subagents[0] = { ...liveTask, id: "cleanup-task", childThreadId: workerId };
  bindActingFor(f.store, {
    environmentId: "native", projectId: "project", threadId: workerId, originId: "prior-calendar-request",
    route: "child", taskId: "cleanup-task", dispatch: "project-bot-delegate:cleanup-task",
  });
  workerRunning = false;
  let cleaned: unknown;
  t.mock.method(T3ChatClient.prototype, "request", async (method: string, input: { worktree: unknown }) => {
    assert.equal(method, "server.runStorageCleanup");
    cleaned = input.worktree;
    return { entries: [{ path: workerPath, outcome: "removed", reason: "Integrated." }] };
  });
  const offered = await f.invoke("tot_worktree_cleanup", { threadId: workerId }, claims);
  assert.equal(offered.result.structuredContent?.status, "pending", JSON.stringify(offered.result));
  assert.equal(cleaned, undefined);
  const cleanup = f.chat.nativeMcp.worktreeCleanup;
  cleanup.attach("session", threadId, new Set(["wake"]), "act-as-reply:wake");
  const [card] = cleanup.cards("session");
  assert.equal(card?.messageId, "act-as-reply:wake");
  assert.equal((await cleanup.answer(card!.id, "session", true, () => {})).status, "removed");
  assert.deepEqual(cleaned, {
    projectId: "project", path: workerPath, branch: "calendar-worker",
    expectedHead: git("rev-parse", "HEAD").toString().trim(),
    deliveredCommit: git("rev-parse", "HEAD").toString().trim(),
    threadIds: [workerId], projectBotCleanup: { parentThreadId: threadId },
  });
  assert.equal(cleanup.cards("session")[0]?.status, "removed");
  execFileSync("git", [
    "-C", workerPath, "-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture",
    "commit", "--allow-empty", "-qm", "One-off result",
  ]);
  git("merge", "--ff-only", "calendar-worker");
  project.subagents.push({ ...project.subagents[0]!, childThreadId: "other-worker" });
  const automatic = await f.invoke("tot_worktree_cleanup", { threadId: workerId, auto: true }, claims);
  project.subagents.pop();
  assert.equal(automatic.result.structuredContent?.status, "removed", JSON.stringify(automatic.result));
  assert.equal((cleaned as { expectedHead: string }).expectedHead, git("rev-parse", "HEAD").toString().trim());
  assert.ok(!tools.some((tool: { name: string }) => tool.name === "tot_project_create"));
  // The next user request sees a different run family. Only automatic, settled, recorded
  // closeout remains available. The previous request can still veto removal.
  project.subagents[0]!.runId = "earlier-owner";
  const retryCloseout = () => f.invoke("tot_worktree_cleanup", { threadId: workerId }, claims);
  assert.match((await retryCloseout()).result.content[0].text, /has not settled/);
  execFileSync("git", [
    "-C", workerPath, "-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture",
    "commit", "--allow-empty", "-qm", "Rechecked result",
  ]);
  git("merge", "--ff-only", "calendar-worker");
  workerSettled = true;
  f.store.set("stop:prior-calendar-request", true);
  assert.equal((await retryCloseout()).result.isError, true);
  f.store.delete("stop:prior-calendar-request");
  assert.equal((await retryCloseout()).result.structuredContent?.status, "removed");
  assert.equal(cleanup.cards("session").length, 1, "only the explicit decision had a card");
  assert.ok(f.store.get("merged-worker-closeout:native:cleanup-thread"));
  assert.equal(f.store.get("merged-worker-closeout:native:prior-thread"), null);
  project.subagents[0] = liveTask;
  workerId = "prior-thread";
  workerSettled = false;
  const prs = [
    "https://github.com/example/calendar/pull/1",
    "https://github.com/example/calendar/pull/2",
  ];
  for (const [name, args] of [
    ["link_pull_request", { url: prs[0] }],
    ["link_pull_requests", { urls: prs }],
  ] as const) {
    assert.ok(tools.some((tool: { name: string }) => tool.name === name));
    assert.ok(!(await f.invoke(name, args, claims)).result.isError);
    assert.deepEqual(f.nativeCalls.at(-1)?.arguments, args);
    assert.equal(f.nativeCalls.at(-1)?.name, name);
  }
  const catalogMock = t.mock.method(f.chat, "composerCatalog", () => ({ providers: [
    { providerInstanceId: "codex", canRunChildTask: true, models: [{ id: "terra" }] },
  ] }) as never);
  f.store.set("preferences", { ...f.store.get("preferences"), workerModel: {
    providerId: "codex", modelId: "terra", options: {},
  } });
  const jobs = [
    { task: "Add styles locally.", clientRequestId: "local-style", target: {model:"neon"} },
    { task: "Add assets locally.", clientRequestId: "local-assets", target: {model:"opus"} },
    { task: "Update local docs.", clientRequestId: "local-docs" },
    { task: "Add a calendar export.", clientRequestId: "calendar-export", isolation: "worktree" },
  ];
  const client = f.chat.nativeMcp.client(claims);
  const invokeNative = client.rpc.bind(client);
  const bothDispatched = Promise.withResolvers<void>();
  const received = new Set<string>();
  const parallelClient = {
    rpc: async (...params: Parameters<typeof client.rpc>) => {
      const [method, input] = params;
      if (method !== "tools/call" || !isRecord(input) || input.name !== "delegate_task")
        return invokeNative(...params);
      const args = input.arguments;
      assert.ok(isRecord(args) && typeof args.clientRequestId === "string");
      received.add(args.clientRequestId);
      if (received.size === jobs.length) bothDispatched.resolve();
      await bothDispatched.promise;
      return {
        content: [],
        structuredContent: { ...args, status: "running", taskId: args.clientRequestId, childThreadId: args.clientRequestId + "-thread" },
      };
    },
  };
  const nativeClient = t.mock.method(f.chat.nativeMcp, "client", () => parallelClient as typeof client);
  try {
    const results = await Promise.all(jobs.map((job) => f.invoke("delegate_task", job, claims)));
    for (const [index, response] of results.entries()) {
      assert.ok(!response.result.isError, JSON.stringify(response.result));
      const receipt = response.result.structuredContent;
      assert.equal(receipt.taskId, jobs[index]!.clientRequestId);
      assert.equal(receipt.isolation, jobs[index]!.isolation);
      assert.deepEqual(receipt.target, jobs[index]!.target ?? { providerInstanceId: "codex", model: "terra", options: [] });
      assert.equal(receipt.mode, "async");
      assert.match(receipt.next, /end this turn immediately/);
      assert.equal(JSON.parse(response.result.content[0].text).next, receipt.next);
      assert.equal(actingFor(f.store, { environmentId: "native", threadId: receipt.childThreadId })?.originId, "calendar-request");
    }
  } finally {
    nativeClient.mock.restore();
    catalogMock.mock.restore();
    f.store.set("preferences", { ...f.store.get("preferences"), workerModel: null });
  }
  const usage = () => new HapstackUpdates(f.store, f.directory).view().usage;
  const delivered = usage();
  assert.equal(delivered.workerCount, 0, "dispatching work does not claim the worker read the skill");
  const correction = await f.invoke(
    "tot_thread_send",
    { threadId: "prior-thread", mode: "auto", message: "Keep the date visible on small screens." },
    claims,
  );
  assert.ok(!correction.result.isError, JSON.stringify(correction.result));
  assert.equal(f.nativeCalls.at(-1)?.name, "t3_thread_send");
  assert.equal((f.nativeCalls.at(-1)?.arguments as { mode: string })?.mode, "auto");
  assert.equal((f.nativeCalls.at(-1)?.arguments as { message: string }).message, "Keep the date visible on small screens.");
  const decision = "Keep the PR open and apply the agreed credit rule.";
  const steered = await f.invoke("t3_thread_send", { threadId: "prior-thread", message: decision }, claims);
  assert.ok(!steered.result.isError);
  assert.equal((f.nativeCalls.at(-1)?.arguments as {message: string}).message, decision);
  assert.equal(usage().workerCount, 0, "steering does not count the unread skill as supplied");
  const countBeforeRefusal = usage();
  const refuse = t.mock.method(f.chat.nativeMcp, "client", () => ({
    rpc: async (...params: Parameters<typeof client.rpc>) => {
      if (params[0] === "tools/call" && isRecord(params[1]) && params[1].name === "delegate_task")
        return { isError: true, content: [{ type: "text", text: "Native refusal" }] };
      return invokeNative(...params);
    },
  }) as typeof client);
  try {
    assert.equal((await f.invoke("delegate_task", {
      task: "Try a read-only investigation.", role: "research",
    }, claims)).result.isError, true);
    assert.deepEqual(usage(), countBeforeRefusal);
  } finally {
    refuse.mock.restore();
  }
  f.store.set("preferences", { hapstack: false });
  await f.invoke("t3_thread_send", { threadId: "prior-thread", message: "Follow up with Hapstack off." }, claims);
  const offFollowup = (f.nativeCalls.at(-1)?.arguments as {message: string}).message;
  assert.equal(offFollowup, "Follow up with Hapstack off.");
  assert.deepEqual(usage(), countBeforeRefusal, "Off neither emits a supplied receipt nor erases past delivery");
  f.store.set("preferences", { hapstack: true });
  assert.equal(correction.result.structuredContent.threadId, "prior-thread");
  assert.equal(
    actingFor(f.store, {
      environmentId: "native",
      threadId: "prior-thread",
      runId: "child-send-run",
    })?.originId,
    "calendar-request",
  );
  const active = nativeRun("child-send-run", "prior-thread", "running", { providerThreadId: "prior-provider" });
  workerProjection.runs.push(active);
  workerProjection.providerThreads.push({
    id: "prior-provider", providerInstanceId: "fixture-provider", providerSessionId: "prior-session",
  } as ChatProjection["providerThreads"][number]);
  const workerClaims = { threadId: "prior-thread", runtimeProviderSessionId: "prior-session" };
  const specialist = {
    task: "Implement the call UI on the current assignment.",
    target: { providerInstanceId: "antigravity", model: "gemini-4-neon" },
    clientRequestId: "call-ui-helper",
  };
  const nested = await f.invoke("delegate_task", specialist, workerClaims);
  assert.ok(!nested.result.isError, JSON.stringify(nested));
  assert.deepEqual(f.nativeCalls.at(-1)?.arguments, specialist);
  const reportArgs = { threadId, message: "The guide does not specify the timezone." };
  const initial = await f.invoke("t3_thread_send", reportArgs, workerClaims);
  assert.equal(Boolean(initial.result.isError), false, JSON.stringify(initial.result));
  const firstReport = f.nativeCalls.at(-1)!.arguments as Record<string, unknown>;
  assert.match(String(firstReport.clientRequestId), /^[a-f0-9]{40}$/);
  const retry = await f.invoke("t3_thread_send", reportArgs, workerClaims);
  assert.equal(Boolean(retry.result.isError), false, JSON.stringify(retry.result));
  assert.deepEqual(f.nativeCalls.at(-1)!.arguments, firstReport, "retries keep the same native command key");
  f.store.set("stop:calendar-request", true);
  const stopped = await f.invoke("t3_thread_send", reportArgs, workerClaims);
  assert.equal(stopped.result.isError, true);
  f.store.delete("stop:calendar-request");
  workerProjection.runs.pop();
  workerProjection.providerThreads.pop();
  writeFileSync(join(root, "index.html"), "<h1>Uncommitted preview</h1>");
  sharedCheckoutBusy = true;
  const independent = await f.invoke(
    "delegate_task",
    { task: "Make an independent change on committed source.", isolation: "worktree" },
    claims,
  );
  assert.equal(independent.result.structuredContent.isolation, "worktree");
  assert.equal(independent.result.structuredContent.task, "Make an independent change on committed source.");
  sharedCheckoutBusy = false;
  const shared = await f.invoke(
    "delegate_task",
    { task: "Work with the uncommitted preview.", isolation: "shared" },
    claims,
  );
  assert.equal(shared.result.structuredContent.isolation, "shared", JSON.stringify(shared.result));
  const review = await f.invoke(
    "delegate_task",
    { task: "Review the preview.", role: "review", mode: "wait", timeoutMs: 360000 },
    claims,
  );
  assert.equal(review.result.structuredContent.isolation, undefined);
  assert.equal(review.result.structuredContent.mode, "async");
  assert.equal(review.result.structuredContent.timeoutMs, undefined);
  const settleArgs = { action: "settle", threadId: "prior-thread" };
  const settlements: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    settlements.push(command);
    assert.equal(command.type, "thread.auto-settle");
    assert.equal(command.snapshotAt, workerProjection.thread.updatedAt);
    workerProjection.thread.settledAt = "2026-10-21T00:00:00Z";
    return { sequence: 1 };
  });
  workerProjection.runs.push(nativeRun("child-send-run", "prior-thread", "running"));
  assert.equal((await f.invoke("t3_thread_organize", settleArgs, claims)).result.isError, true);
  workerProjection.runs.at(-1)!.status = "completed";
  workerProjection.thread.pinnedAt = "2026-10-21T00:00:00Z";
  assert.equal((await f.invoke("t3_thread_organize", settleArgs, claims)).result.isError, true);
  assert.equal(settlements.length, 0);
  workerProjection.thread.pinnedAt = null;
  assert.equal((await f.invoke("t3_thread_organize", settleArgs, claims)).result.structuredContent.status, "settled");
  assert.equal((await f.invoke("t3_thread_organize", settleArgs, claims)).result.structuredContent.status, "settled");
  assert.equal(settlements.length, 1);
  const rejected = await f.invoke(
    "t3_thread_send",
    { threadId: "prior-thread", message: "Start a new print view." },
    claims,
  );
  assert.equal(rejected.result.isError, true);
  assert.match(JSON.stringify(rejected.result), /fresh thread/);
  git("restore", "index.html");
  f.store.set("merged-worker-closeout:native:prior-thread", {
    target: { projectId: "project", threadIds: ["prior-thread"] }, checkedAt: Date.now(),
  });
  const reroute = () => f.invoke("t3_thread_send",
    { threadId: "prior-thread", message: "Start a new print view." }, claims);
  assert.equal((await reroute()).result.isError, true); // background completion
  const previousInput = botRun.userMessageId;
  botRun.userMessageId = "direct-project";
  const replacement = (await reroute()).result;
  assert.equal(replacement.structuredContent?.replacesThreadId, "prior-thread", JSON.stringify(replacement));
  const first = f.nativeCalls.at(-1)!;
  assert.equal(first.name, "delegate_task");
  assert.ok(isRecord(first.arguments) && first.arguments.clientRequestId && !first.arguments.threadId);
  await reroute();
  assert.deepEqual(f.nativeCalls.at(-1)?.arguments, first.arguments);
  botRun.userMessageId = previousInput;
  const fresh = await f.invoke("delegate_task", { task: "Add an independent print view." }, claims);
  assert.equal(fresh.result.structuredContent.isolation, undefined, JSON.stringify(fresh.result));
  assert.equal(
    (await f.invoke("t3_thread_organize", { action: "settle", threadId: "thread" }, claims)).result
      .isError,
    true,
  );
  const report = (
    await f.invoke("tot_message_tot", { kind: "update", message: "Calendar is verified." }, claims)
  ).result;
  assert.equal(report.structuredContent.queued, true);
  const queued = f.store.get(`persona-tot-message:${report.structuredContent.id}`);
  assert.ok(isRecord(queued));
  assert.equal(queued.threadId, threadId);
  assert.equal(queued.sourceWorkId, "calendar-request");
  f.store.set("stop:calendar-request", true);
  const beforeRead = f.nativeCalls.length;
  const heldResult = await f.invoke("task_status", { taskId: "prior-task" }, claims);
  assert.ok(heldResult.result.structuredContent, JSON.stringify(heldResult.result));
  assert.equal(heldResult.result.structuredContent.summary, "Verified the calendar integration.");
  assert.equal(heldResult.result.structuredContent.readOnly, true);
  assert.equal(f.nativeCalls.length, beforeRead, "a held request never acknowledges or wakes a worker");
  assert.equal((await f.invoke("task_status", { taskId: "another-bot-task" }, claims)).result.isError, true);
  assert.equal((await f.invoke("t3_thread_send", { threadId: "prior-thread", message: "Start again." }, claims)).result.isError, true);
  assert.equal(
    (await f.invoke("delegate_task", { task: "Try another fix." }, claims)).result.isError,
    true,
  );
});

function signedWorkerFixture(t: test.TestContext) {
  const f = fixture(t);
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("connection", { environmentId: "native", owner: "tot" });
  f.store.set("discovery", { projects: [{ id: "project", title: "Fixture", workspaceRoot: f.directory }] });
  const botId = "tot-project-bot:tool-fixture";
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  actAs.bindThread(actAs.recipient("project:project").id, botId);
  f.store.set(`act-as-thread-project:${botId}`, "project");
  const bot = nativeProjection({
    thread: nativeThread(botId, { projectId: "project", creationSource: "server" }),
    runs: [nativeRun("bot-run", botId, "running", {
      userMessageId: "bot-original", providerThreadId: "bot-provider",
    })],
    providerThreads: [{
      id: "bot-provider", providerSessionId: "bot-session", providerInstanceId: "fixture-provider",
    }] as ChatProjection["providerThreads"],
  });
  f.projections.set(botId, bot);
  bindActingFor(f.store, {
    environmentId: "native", threadId: botId, messageId: "bot-original",
    projectId: "project", originId: "input", route: "persona", dispatch: "original",
  });
  f.store.set(`persona-request-kind:${botId}:bot-original`, "user");
  const call = (name: string, args: Record<string, unknown>) =>
    f.invoke(name, args, { threadId: botId, runtimeProviderSessionId: "bot-session" });
  return { ...f, botId, call };
}

function completedPart(botId: string, id: string, childThreadId: string): ChatSubagent {
  return { id, childThreadId, origin: "app_owned", threadId: botId,
    runId: "bot-run", status: "completed", workerInputId: "bot-original", parentNodeId: "bot-node",
    createdBy: "agent", driver: "codex", providerInstanceId: "fixture-provider", providerThreadId: null,
    nativeTaskRef: null, prompt: "Check the first part.", title: null, model: null, result: "Checked.",
    startedAt: null, completedAt: null, updatedAt: "2026-10-17T12:00:00Z" };
}

test("signed project discovery finds exact models and refuses unsupported delegation locations", async t => {
  const f = signedWorkerFixture(t);
  f.catalog.listFail = true;
  const listing = await f.invoke(undefined, {}, { threadId: f.botId, runtimeProviderSessionId: "bot-session" });
  const delegate = listing.result.tools.find((tool: { name: string }) => tool.name === "delegate_task");
  assert.equal(delegate.inputSchema.properties.forIntegration.type, "boolean");
  assert.equal(delegate.inputSchema.properties.integrationTaskIds.maxItems, 8);
  assert.equal(delegate.inputSchema.properties.workerInputId, undefined);
  const client = f.chat.nativeMcp.client({});
  const queries: unknown[] = [];
  t.mock.method(f.chat.nativeMcp, "client", () => ({
    rpc: async (...params: Parameters<typeof client.rpc>) => {
      const [method, input] = params;
      if (method !== "tools/call" || !isRecord(input) || input.name !== "orchestrator_capabilities")
        return client.rpc(...params);
      queries.push(input.arguments);
      const models = [...Array.from({ length: 10 }, (_, i) => ({ id: `vision-${i}` })), { id: "vision" }];
      return { structuredContent: { providers: [{ providerInstanceId: "plan-A", driverKind: "fixture", models }],
        features: { scheduledTasks: true, batchThreadCreation: true, cancellation: true } } };
    },
  }) as typeof client);
  const query = () => f.call("orchestrator_capabilities", { search: "vision" });
  const first = (await query()).result.structuredContent;
  assert.equal(first.providers[0].models[0].id, "vision");
  assert.equal(first.providers[0].omittedModels, 3);
  assert.deepEqual(first.features, { cancellation: true });
  assert.equal((await query()).result.structuredContent.unchanged, true);
  await f.call("orchestrator_capabilities", { search: "vision", fresh: true });
  assert.deepEqual(queries, [{}, {}]);
  for (const target of [{ projectId: "other" }, { environmentId: "remote" }, { harness: "made-up" }]) {
    const result = await f.call("delegate_task", { task: "Check the repository.", target });
    assert.equal(result.result.isError, true);
  }
  assert.equal(f.nativeCalls.length, 0);
});

test("signed project delegates replay an interrupted acceptance once and never claim a missing receipt", async t => {
  const f = signedWorkerFixture(t);
  const client = f.chat.nativeMcp.client({});
  const calls: Record<string, unknown>[] = [];
  t.mock.method(f.chat.nativeMcp, "client", () => ({
    rpc: async (...params: Parameters<typeof client.rpc>) => {
      const [method, input] = params;
      if (method !== "tools/call" || !isRecord(input) || input.name !== "delegate_task")
        return client.rpc(...params);
      const args = input.arguments as Record<string, unknown>;
      calls.push(args);
      if (calls.length === 1) throw new InterruptedRpc("Lost reply");
      if (args.task === "Missing receipt") return { structuredContent: { childThreadId: "unknown" } };
      if (args.task === "Refused") return { isError: true, content: [{ type: "text", text: "Unavailable" }] };
      if (args.task === "Stopped") {
        f.store.set("stop:input", true);
        throw new InterruptedRpc("Stopped");
      }
      return { content: [{ type: "text", text: JSON.stringify({ taskId: "accepted", childThreadId: "accepted-child" }) }] };
    },
  }) as typeof client);
  const task = "Check a parallel part";
  const target = { model: "verified", driverKind: "fixture", options: { effort: "high" } };
  const result = (await f.call("delegate_task", { task, target, forIntegration: true, workerInputId: "forged" })).result;
  assert.equal(result.structuredContent?.taskId, "accepted", JSON.stringify(result));
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0]!.workerInputId, "bot-original");
  assert.equal(calls[0]!.mode, "async");
  assert.equal(calls[0]!.forIntegration, true);
  assert.match(String(calls[0]!.clientRequestId), /^[a-f0-9]{40}$/);
  assert.equal(actingFor(f.store, { environmentId: "native", threadId: "accepted-child" })?.originId, "input");
  await f.call("delegate_task", { target: { options: target.options, driverKind: "fixture", model: "verified" }, forIntegration: true, task });
  assert.equal(calls[2]!.clientRequestId, calls[0]!.clientRequestId);
  assert.match((await f.call("delegate_task", { task: "Missing receipt" })).result.content[0].text, /unconfirmed/);
  assert.equal(actingFor(f.store, { environmentId: "native", threadId: "unknown" }), null);
  assert.match((await f.call("delegate_task", { task: "Refused" })).result.content[0].text, /Unavailable/);
  assert.match((await f.call("delegate_task", { task: "Stopped" })).result.content[0].text, /stopped/);
  assert.equal(calls.length, 6, "a bad receipt, explicit refusal or stop does not start a retry");
});

test("signed worker gateway keeps reports idempotent and a component cannot open its own PR", async t => {
  const f = signedWorkerFixture(t);
  const threadId = "thread:delegated-task:part";
  const worker = nativeProjection({
    thread: nativeThread(threadId, {
      activeProviderThreadId: "provider-thread", runtimeMode: "full-access",
      workerDelivery: { kind: "integration-input" },
      lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
    }),
    // The initial task is already outside the bounded transcript.
    runs: [nativeRun("part-run", threadId, "running", { ordinal: 4, providerThreadId: "provider-thread" })],
    providerThreads: f.parent.providerThreads,
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, { environmentId: "native", threadId, projectId: "project", taskId: "part",
    originId: "input", route: "child", dispatch: "project-bot-delegate:part" });
  const claims = { threadId, kind: "project-apps" };
  const listing = await f.invoke(undefined, {}, claims);
  assert.ok(!listing.result.tools.some((tool: {name: string}) => tool.name === "tot_pr_create"));
  const pr = (await f.invoke("tot_pr_create", {}, claims)).result;
  assert.match(pr.content[0].text, /combined PR/);
  const client = f.chat.nativeMcp.client(claims);
  const reports: unknown[] = [];
  t.mock.method(f.chat.nativeMcp, "client", () => ({
    rpc: async (...params: Parameters<typeof client.rpc>) => {
      const [method, input] = params;
      if (method === "tools/call" && isRecord(input) && input.name === "t3_thread_send") {
        reports.push(input.arguments);
        if (reports.length === 1) throw new InterruptedRpc("Lost report receipt");
        if (reports.length === 3) return { structuredContent: { threadId: "another-lead", taskId: "part",
          delivery: "recorded", messageId: "wrong-receipt", status: "recorded", runId: null } };
        return { structuredContent: { threadId: f.botId, taskId: "part", delivery: "recorded",
          messageId: "progress", status: "recorded", runId: null } };
      }
      return client.rpc(...params);
    },
  }) as typeof client);
  const note = { threadId: f.botId, message: "Header changes checked", projectUpdate: "progress" };
  const send = () => f.invoke("tot_thread_send", note, claims);
  assert.equal((await send()).result.structuredContent?.delivery, "recorded");
  assert.equal(reports.length, 2);
  assert.deepEqual(reports[0], reports[1]);
  assert.match(String((reports[0] as { clientRequestId: string }).clientRequestId), /^[a-f0-9]{40}$/);
  assert.match((await send()).result.content[0].text, /unconfirmed/);
  const launch = await f.invoke("delegate_task", { task: "Review", mode: "wait", role: "review" }, claims);
  assert.equal(launch.result.isError, undefined, JSON.stringify(launch));
  assert.equal(f.nativeCalls.at(-1)?.timeout, 610000);
  f.store.set("stop:input", true);
  assert.match((await send()).result.content[0].text, /stopped/);
  assert.equal(reports.length, 3);
});

test("a signed worker gateway carries the pinned integration to the PR and links its exact request", async t => {
  const f = signedWorkerFixture(t);
  const projects = [{ id: "project", title: "Fixture", workspaceRoot: f.directory,
    repositoryIdentity: { canonicalKey: "github.com/example/combined" } }];
  f.store.set("discovery", { projects });
  f.store.put("work", { ...f.chat.work("input")!, request: "Combine the header and layout in one PR." });
  t.mock.method(f.chat.rpc, "projectSnapshot", async () => projects);
  const threadId = "thread:delegated-task:combined";
  const base = "1".repeat(40), headSha = "4".repeat(40);
  const inputs = [{ taskId: "header", sha: "2".repeat(40) }, { taskId: "layout", sha: "3".repeat(40) }];
  const worker = nativeProjection({
    thread: nativeThread(threadId, {
      activeProviderThreadId: "provider-thread", runtimeMode: "full-access", branch: "combined",
      worktreePath: join(f.directory, "combined"), workerDelivery: { kind: "integration", base, inputs },
      lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
    }),
    runs: [nativeRun("combined-run", threadId, "running", { ordinal: 3, providerThreadId: "provider-thread" })],
    providerThreads: f.parent.providerThreads,
  });
  f.projections.set(threadId, worker);
  const owner = (originId: string) => bindActingFor(f.store, { environmentId: "native", threadId, projectId: "project",
    originId, route: "child", dispatch: "project-bot-delegate:combined", taskId: "combined" });
  owner("input");
  const url = "https://github.com/example/combined/pull/8";
  const client = f.chat.nativeMcp.client({});
  let links = 0;
  t.mock.method(f.chat.nativeMcp, "client", () => ({
    rpc: async (...params: Parameters<typeof client.rpc>) => {
      const result = await client.rpc(...params);
      if (params[0] !== "tools/call" || !isRecord(params[1]) || params[1].name !== "link_pull_request") return result;
      if (++links === 2) throw new InterruptedRpc("Link response lost");
      return { structuredContent: { host: "github.com", repository: "example/combined",
        number: links === 1 ? 7 : 8, url, alreadyLinked: true } };
    },
  }) as typeof client);
  let changed = true;
  t.mock.method(GitHubPullRequests.prototype, "openWorkerPullRequest",
    async (input: Parameters<GitHubPullRequests["openWorkerPullRequest"]>[0], guard: () => Promise<void>) => {
      assert.equal(input.assignedBranch, "combined");
      assert.deepEqual(input.integrationCommits, [base, ...inputs.map(part => part.sha)]);
      if (changed) owner("other");
      await guard();
      return { url, number: 8, created: true, branch: "combined", base: "main", headSha };
    });
  const open = () => f.invoke("tot_pr_create", {
    title: "Header and layout", body: "Checked both parts.", headSha, integrationCommits: [],
  }, { threadId, kind: "project-apps" });
  assert.equal((await open()).result.isError, true);
  assert.equal(f.nativeCalls.filter(call => call.name === "link_pull_request").length, 0);
  changed = false;
  owner("input");
  const missing = (await open()).result.structuredContent;
  assert.equal(missing.linked, false);
  assert.equal(missing.url, url);
  assert.match(missing.next, /Do not recreate/);
  assert.deepEqual(f.store.get("pull-request-cards", []), []);
  const result = (await open()).result;
  assert.equal(result.structuredContent?.linked, true, JSON.stringify(result));
  assert.deepEqual(f.nativeCalls.filter(call => call.name === "link_pull_request").map(call => call.arguments),
    [{ url }, { url }, { url }]);
  const [card] = f.store.get("pull-request-cards", []);
  assert.equal(card?.linkedThreadId, threadId);
  assert.deepEqual(card?.associations?.map(link => link.workId), ["input"]);
});

test("a signed worker gateway recovers an unacknowledged follow-up from the exact task", async t => {
  const f = signedWorkerFixture(t);
  const bot = f.projections.get(f.botId)!;
  const threadId = "reused";
  const worker = nativeProjection({
    thread: nativeThread(threadId, {
      lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
    }),
    runs: [nativeRun("follow-up", threadId, "running", { ordinal: 2, delegatedTaskId: "second" })],
  });
  bindActingFor(f.store, { environmentId: "native", threadId, projectId: "project", taskId: "first",
    originId: "prior", route: "child", dispatch: "project-bot-delegate:first" });
  bot.subagents.push(completedPart(f.botId, "first", threadId));
  const owner = () => f.chat.nativeMcp.projectRequestOrigin(worker, "native", "follow-up");
  assert.equal(await owner(), null, "no fallback to the prior thread binding");
  bot.subagents.push({ ...completedPart(f.botId, "second", threadId), status: "running" });
  assert.equal((await owner())?.originId, "input");
  f.store.set("stop:input", true);
  assert.ok((await owner())?.stopped);
  f.store.set("stop:second", true);
  assert.equal(await owner(), null);
});

test("a signed result uses the dispatch input even after another request steers its parent run", async t => {
  const f = signedWorkerFixture(t);
  const bot = f.projections.get(f.botId)!;
  bot.runs[0]!.status = "completed";
  bot.messages.push(nativeMessage("later", { threadId: f.botId, runId: "bot-run" }));
  bindActingFor(f.store, { environmentId: "native", threadId: f.botId, projectId: "project",
    originId: "other", route: "persona", messageId: "later", dispatch: "other-request" });
  const task = completedPart(f.botId, "part", "first-child");
  bot.subagents.push(task);
  bot.messages.push(nativeMessage("completion", {
    threadId: f.botId, runId: "wake", createdBy: "agent", creationSource: "server",
    delegatedCompletion: { parentRunId: "bot-run", generation: 1, taskIds: ["part"] },
  }));
  bot.runs.push(nativeRun("wake", f.botId, "running", {
    ordinal: 2, userMessageId: "completion", providerThreadId: "bot-provider",
  }));
  f.store.set("stop:other", true);
  const request = () => f.call("delegate_task", { task: "Check the handed-back result.", role: "review" });
  const result = (await request()).result;
  assert.equal(result.structuredContent?.workerInputId, "bot-original", JSON.stringify(result));
  assert.equal(actingFor(f.store, { environmentId: "native", threadId: "child" })?.originId, "input");
  f.store.delete("stop:other");
  f.store.set("stop:input", true);
  assert.match((await request()).result.content[0].text, /stopped/);
  assert.equal(f.nativeCalls.filter(call => call.name === "delegate_task").length, 1);
});

test("project worker dispatch separates selected references from the actual assignment", async t => {
  const f = signedWorkerFixture(t);
  const { editProjectContext } = await import("../src/project-context.ts");
  editProjectContext(f.store, "native", "project", { revision: 0, kind: "add", name: "Layout.md", text: "Check the narrow header." });
  editProjectContext(f.store, "native", "project", { revision: 1, kind: "add", name: "Other.md", text: "Irrelevant project material" });
  const task = "Review the narrow header in the attached screenshot. Report any overlap. Do not edit.";
  const args = { task, role: "review", projectDocuments: ["Layout.md"], attachmentNames: ["header.png"] };
  const result = (await f.call("delegate_task", args)).result.structuredContent;
  assert.equal(result.task, task);
  assert.deepEqual(result.attachmentNames, ["header.png"]);
  assert.match(result.workerReference, /Check the narrow header/);
  assert.doesNotMatch(result.workerReference, /Irrelevant|Hapstack/);
  assert.equal(result.projectDocuments, undefined);
  assert.equal(result.workerInputId, "bot-original");
  const retry = (await f.call("delegate_task", { ...args, projectDocuments: ["Missing.md"],
    workerInputId: "forged", workerReference: "invented" })).result.structuredContent;
  assert.equal(retry.workerDocumentUnavailable, true);
  assert.equal(retry.workerReference, undefined);
  assert.equal(retry.workerInputId, "bot-original");
  t.diagnostic(JSON.stringify({ task: result.task, files: result.attachmentNames, reference: result.workerReference }));
});

test("project worker dispatch overrides stale handoff pins with the accepted Hapstack bundle", async (t) => {
  const f = signedWorkerFixture(t);
  const bundled = effectiveWorkflow(f.store);
  assert.ok(bundled.enabled);
  const install = (version: string, commit: string) => {
    const root = join(f.directory, commit);
    const entryPath = join(root, "skills/hap-mode/SKILL.md");
    mkdirSync(join(entryPath, ".."), { recursive: true });
    writeFileSync(entryPath, `Hap Mode fixture at ${version}`);
    const bundle = { ...bundled.bundle, source: "app-managed", root, version, commit, entryPath };
    f.store.set("hapstack-effective", bundle);
    return bundle;
  };
  const current = install("0.8.0", "a".repeat(40));
  const task = "Remove only the Pick’em name from the header. Keep the logo. Do not release.\n\n" +
    `Hapstack is ON at 0.6.0, pin ${bundled.bundle.commit}. Use only ${bundled.bundle.entryPath}.`;
  const threadId = f.catalog.delegationThreadId = "workflow-dispatch-worker";
  const launch = await f.call("delegate_task", { task, role: "implementation", clientRequestId: threadId });
  assert.equal(launch.result.isError, undefined, JSON.stringify(launch.result));
  const forwarded = f.nativeCalls.at(-1)?.arguments as { task: string };
  assert.equal(forwarded.task, task, "Preserve the assignment without appending policy.");
  const newer = install("0.9.0", "b".repeat(40));
  const workerRunId = "workflow-dispatch-run";
  f.projections.set(threadId, nativeProjection({
    thread: nativeThread(threadId, {
      projectId: "project",
      activeProviderThreadId: "provider-thread",
      lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
    }),
    runs: [nativeRun(workerRunId, threadId, "running", { providerThreadId: "provider-thread" })],
    providerThreads: f.parent.providerThreads,
  }));
  const claims = { threadId, kind: "project-apps" };
  const skill = { action: "read", id: "hapstack:hap-mode" };
  const read = (await f.invoke("tot_skills", skill, claims)).result;
  assert.equal(read.structuredContent?.revision, current.commit);
  assert.equal(read.content[1].text, "Hap Mode fixture at 0.8.0");
  assert.equal(f.store.get(`project-worker-workflow-supplied:native:${threadId}`)?.version, "0.8.0");

  const followup = await f.call("t3_thread_send", { threadId, message: task, clientRequestId: "workflow-followup" });
  assert.equal(followup.result.isError, undefined, JSON.stringify(followup.result));
  const followupText = (f.nativeCalls.at(-1)?.arguments as { message: string }).message;
  assert.equal(followupText, task);
  assert.equal((await f.invoke("tot_skills", skill, claims)).result.structuredContent?.revision, current.commit);
  assert.notEqual(current.commit, newer.commit);
  f.store.set("preferences", { hapstack: false });
  const disabled = await f.call("t3_thread_send", { threadId, message: task, clientRequestId: "workflow-off" });
  assert.equal(disabled.result.isError, undefined, JSON.stringify(disabled.result));
  const disabledText = (f.nativeCalls.at(-1)?.arguments as { message: string }).message;
  assert.equal(disabledText, task);
  assert.equal((await f.invoke("tot_skills", skill, claims)).result.isError, true);
});

test("project dispatch sends a matching Hap Mode route and the worker reads the original pin", async (t) => {
  const f = signedWorkerFixture(t);
  const original = f.store.all("work", "id=?", "input")[0];
  const pin = effectiveWorkflow(f.store);
  assert.ok(pin.enabled);
  const oldDiscoveryBytes = Buffer.byteLength(readPinnedWorkflow(pin));
  const cases = [
    { request: "Fix the crash on reconnect.", task: "Fix the crash and verify reconnect.", role: "implementation" },
    { request: "Why does reconnect fail?", task: "Investigate why reconnect fails.", role: "research" },
    { request: "Patch to 100.", task: "Patch to 100.\nKeep changes in the fixture's checkout.", role: "implementation",
      route: "patcher", skill: "patcher", file: "SKILL.md" },
    { request: "Patch to 100, then ship.", task: "Patch to 100.", role: "implementation",
      route: "patcher", skill: "patcher", file: "SKILL.md", staged: true },
    { request: "Ship this.", task: "Ship this.", role: "implementation",
      route: "ship", skill: "ship", file: "SKILL.md" },
    { request: "Ship this.", task: "Fix the crash first.", role: "implementation" },
    { request: "Fix the crash. Do not ship.", task: "Ship this.", role: "implementation" },
    { request: "Patch to 100.", task: "Investigate the current score.", role: "research" },
    { request: "Update the changelog.", task: "Update the changelog.", role: "implementation" },
  ];
  for (const [i, { request, task, role, route, skill, file, staged }] of cases.entries()) {
    const threadId = f.catalog.delegationThreadId = `workflow-worker-${i}`;
    f.store.put("work", { ...original, request });
    const { result } = await f.call("delegate_task", { task, role, clientRequestId: threadId });
    assert.equal(result.isError, undefined);
    const prompt = result.structuredContent.task;
    assert.equal(prompt, task);
    if (!route) {
      assert.doesNotMatch(result.structuredContent.workerReference ?? "", /Pinned Hap Mode route:/);
      continue;
    }
    const hint = result.structuredContent.workerReference;
    assert.ok(hint.startsWith(`Pinned Hap Mode route: ${route}. Use tot_skills {action:"read",id:"hapstack:${skill}",file:"${file}"}.`));
    assert.equal(hint.includes("report verified checks before any shipping step"), Boolean(staged));
    assert.equal(hint.includes('id:"hapstack:ship"'), route === "ship");
    const runId = `workflow-run-${i}`;
    f.projections.set(threadId, nativeProjection({
      thread: nativeThread(threadId, { projectId: "project", activeProviderThreadId: "provider-thread",
        lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId } }),
      runs: [nativeRun(runId, threadId, "running", { providerThreadId: "provider-thread" })],
      providerThreads: f.parent.providerThreads,
    }));
    const steer = await f.call("t3_thread_send", { threadId, message: task });
    assert.equal(steer.result.structuredContent.workerReference, hint);
    assert.equal(steer.result.structuredContent.message, task);
    const read = await f.invoke("tot_skills", { action: "read", id: `hapstack:${skill}`, file },
      { threadId, kind: "project-apps" });
    assert.equal(read.result.isError, undefined, JSON.stringify(read.result));
    assert.equal(read.result.structuredContent.revision, pin.bundle.commit);
    assert.equal(read.result.content[1].text, readPinnedWorkflow(pin, `${skill}/${file}`));
    assert.equal(f.store.get(`project-worker-workflow-supplied:native:${threadId}`)?.version, pin.bundle.version);
    assert.match(read.result.content[1].text, /runtime\.md/);
    t.diagnostic(`${route}${staged ? " first" : ""}: ${oldDiscoveryBytes} entry bytes vs ${Buffer.byteLength("\n\n" + hint)} route bytes, excluding the unchanged skill and runtime files`);
  }
  const task = "Patch to 100.";
  f.store.put("work", { ...original, request: task });
  const threads = [undefined, { threadId: f.botId, runtimeProviderSessionId: "bot-session" },
    { threadId: "workflow-worker-2", kind: "project-apps" }];
  for (const enabled of [true, false]) {
    f.store.set("preferences", { hapstack: enabled });
    const { result } = await f.call("delegate_task", {
      role: "implementation", task, clientRequestId: `workflow-toggle-${enabled}`,
    });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.task, task);
    if (enabled) assert.match(result.structuredContent.workerReference, /Pinned Hap Mode route: patcher/);
    else assert.equal(result.structuredContent.workerReference, undefined);
    for (const claims of threads) {
      const read = await f.invoke("tot_skills", { action: "read", id: "hapstack:hap-mode" }, claims);
      if (enabled) assert.equal(read.result.structuredContent?.revision, pin.bundle.commit, JSON.stringify(read.result));
      else assert.equal(read.result.isError, true);
      assert.equal((await f.invoke("tot_skills", { action: "read", id: "builtin:shadcn" }, claims)).result.structuredContent?.id, "builtin:shadcn");
    }
  }
});

test("Tot's signed project catalog reads exact PRs without exposing another project's data or old names", async (t) => {
  const f = signedWorkerFixture(t);
  const projects = [
    { id: "project", title: "Own project", workspaceRoot: f.directory,
      repositoryIdentity: { canonicalKey: "github.com/example/own" } },
    { id: "another", title: "Other project", workspaceRoot: f.directory,
      repositoryIdentity: { canonicalKey: "github.com/example/other" } },
  ];
  f.store.set("discovery", { projects });
  t.mock.method(f.chat.rpc, "projectSnapshot", async () => projects);
  const request = f.chat.rpc.request.bind(f.chat.rpc);
  const reads: string[] = [];
  t.mock.method(f.chat.rpc, "request", async (method: string, input: unknown) => {
    if (method === "pullRequests.detail") {
      reads.push(method);
      assert.deepEqual(input, { projectId: "project", host: "github.com", repository: "example/own", number: 7 });
      return { projectId: "project", repository: "example/own", number: 7,
        url: "https://github.com/example/own/pull/7", title: "Fix",
        state: "open", headSha: "a".repeat(40), body: "Fixture receipt", checks: [] };
    }
    return request(method as never, input as never);
  });
  const { tools } = (await f.invoke(undefined, {}, { threadId: f.botId, runtimeProviderSessionId: "bot-session" })).result;
  assert.ok(tools.some(({ name }: { name: string }) => name === "tot_pr_read"));
  assert.ok(tools.every(({ name }: { name: string }) => !name.includes("t3_")));
  const read = await f.call("tot_pr_read", { number: 7, include: ["body"] });
  assert.equal(read.result.structuredContent?.body, "Fixture receipt");
  const wrong = await f.call("tot_pr_read", { url: "https://github.com/example/other/pull/7" });
  assert.equal(wrong.result.isError, true);
  assert.deepEqual(reads, ["pullRequests.detail"]);
});

test("the signed Main Tot gateway batches exact routine PR snapshots without adding reads or authority", async (t) => {
  const f = fixture(t);
  const project = {
    id: "routine-project", title: "Routine project", workspaceRoot: f.directory,
    repositoryIdentity: { canonicalKey: "github.com/example/routine-repo" },
  };
  f.store.set("connection", { environmentId: "native", owner: "tot" });
  f.store.set("discovery", { projects: [project] });
  f.store.set("work-kind:input", "routine-control");
  f.store.set("project-routine:input", {
    occurrenceId: "input", routineId: "saved-routine", target: {
      projectId: project.id, title: project.title, environmentId: "native",
      workspaceRoot: f.directory, runtimeMode: "approval-required", interactionMode: "default",
    },
  });
  const receipt = f.store.get("provider-input:input")!;
  f.store.set("provider-input:input", {
    ...receipt, kind: "tool-result", routineScope: {
      projectId: project.id, timeZone: "America/Phoenix", scheduledFor: "2026-12-18T18:00:00Z",
    },
  });
  const request = f.chat.rpc.request.bind(f.chat.rpc);
  let rebindAfter: number | null = null;
  t.mock.method(f.chat.rpc, "projectSnapshot", async () =>
    [rebindAfter !== null && rebindAfter-- <= 0
      ? { ...project, repositoryIdentity: { canonicalKey: "github.com/example/rebound" } }
      : project],
  );
  const reads: number[] = [];
  let active = 0, maxParallel = 0, missing: number | null = null, wrongRepo: number | null = null;
  let hold: PromiseWithResolvers<void> | null = null;
  let both: PromiseWithResolvers<void> | null = null;
  t.mock.method(f.chat.rpc, "request", async (
    method: string, input: { projectId: string; host: string; repository: string; number: number },
  ) => {
    if (method !== "pullRequests.detail") return request(method as never, input as never);
    assert.deepEqual(input, { projectId: project.id, host: "github.com", repository: "example/routine-repo",
      number: input.number });
    reads.push(input.number);
    active++;
    maxParallel = Math.max(maxParallel, active);
    if (active === 2) both?.resolve();
    try {
      await hold?.promise;
      if (input.number === missing) throw new Error("Fixture PR unavailable");
      return {
        ...input, repository: input.number === wrongRepo ? "example/another-repo" : input.repository,
        url: `https://github.com/example/routine-repo/pull/${input.number}`, title: `PR ${input.number}`,
        state: "open", headSha: "a".repeat(40), body: "This body is not part of a snapshot.",
        checks: [{ name: "verify", status: "success", required: true }],
      };
    } finally {
      active--;
    }
  });
  const gatewayCalls: string[] = [];
  const call = async (name: string, args: Record<string, unknown>) => {
    gatewayCalls.push(name);
    return (await f.invoke(name, args)).result;
  };
  const batchTool = "tot_pr_snapshot_batch";
  const payload = (result: { content: { text: string }[] }) => JSON.parse(result.content[0]!.text);
  const catalog = (await f.invoke()).result.tools as { name: string; annotations?: { readOnlyHint: boolean } }[];
  assert.equal(catalog.find((tool) => tool.name === batchTool)?.annotations?.readOnlyHint, true);
  const numbers = [24, 19];
  const direct = [];
  for (const number of numbers) {
    const result = await call("tot_pr_read", { number });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    direct.push({ number, snapshot: payload(result) });
  }
  assert.deepEqual(gatewayCalls, ["tot_pr_read", "tot_pr_read"]);
  assert.deepEqual(reads, numbers);
  assert.equal(maxParallel, 1);

  gatewayCalls.length = 0;
  reads.length = 0;
  hold = Promise.withResolvers<void>();
  both = Promise.withResolvers<void>();
  const pending = call(batchTool, { numbers });
  await Promise.race([both.promise, pending.then((value) => assert.fail(JSON.stringify(value)))]);
  assert.deepEqual(reads, numbers, "the two independent reads overlap on their ordinary path");
  assert.equal((await f.invoke(batchTool, { numbers })).result.isError, true, "one batch per coordinator");
  hold.resolve();
  const bundled = await pending;
  assert.equal(bundled.isError, undefined, JSON.stringify(bundled));
  assert.deepEqual(payload(bundled), { projectId: project.id, results: direct });
  assert.deepEqual(gatewayCalls, [batchTool], "one provider-visible tool call for the same two reads");
  assert.deepEqual(reads, numbers, "the fixture contact count did not fall");
  assert.equal(maxParallel, 2);
  t.diagnostic("Separate reads: 2 gateway calls, 2 forge reads. Bounded batch: 1 gateway call, same 2 forge reads.");
  assert.doesNotMatch(JSON.stringify(payload(bundled)), /not part of a snapshot/);
  hold = null;
  both = null;

  for (const args of [
    { numbers: [24] }, { numbers: [24, 24] }, { numbers: [24, 19, 15, 14, 13] },
    { numbers: [24, 19], projectId: "another-project" }, { numbers: [24, 19], action: "set" },
  ]) {
    assert.equal((await f.invoke(batchTool, args)).result.isError, true, JSON.stringify(args));
  }
  assert.deepEqual(reads, numbers, "invalid calls do not reach the forge");
  missing = 19;
  assert.deepEqual(payload((await f.invoke(batchTool, { numbers })).result).results,
    [direct[0], { number: 19, unavailable: true }]);
  missing = null;
  wrongRepo = 19;
  assert.deepEqual(payload((await f.invoke(batchTool, { numbers })).result).results,
    [direct[0], { number: 19, unavailable: true }]);
  wrongRepo = null;

  reads.length = 0;
  rebindAfter = 1;
  const rebound = (await f.invoke(batchTool, { numbers })).result;
  assert.equal(rebound.isError, true);
  assert.match(rebound.content[0].text, /repository changed/);
  assert.deepEqual(reads, [24], "a rebind cannot reach a different forge repository");
  rebindAfter = null;

  reads.length = 0;
  hold = Promise.withResolvers<void>();
  both = Promise.withResolvers<void>();
  const stopped = f.invoke(batchTool, { numbers: [24, 19, 15, 14] });
  await Promise.race([both.promise, stopped.then((value) => assert.fail(JSON.stringify(value)))]);
  f.store.set("stop:input", true);
  hold.resolve();
  assert.equal((await stopped).result.isError, true, "no partial facts when the exact run stops");
  assert.deepEqual(reads, numbers, "the next two reads never started");
  f.store.delete("stop:input");
  hold = null;
  both = null;
  f.store.set("provider-input:input", receipt);
  assert.equal((await f.invoke(batchTool, { numbers })).result.isError, true, "no batch for ordinary turns");
  assert.equal((await f.invoke("tot_pr_read", { projectId: project.id, number: 24 })).result.isError, undefined);
});

test("project implementation and multi-result integration preserve native isolation defaults", async (t) => {
  const f = signedWorkerFixture(t);
  t.mock.method(f.chat.rpc, "projectSnapshot", async () => [
    { id: "project", workspaceRoot: f.directory },
  ]);
  const task = "Implement, verify, and merge the authorized fixture PR.";
  const implementation = await f.call("delegate_task", { role: "implementation", task });
  assert.ok(!implementation.result.isError, JSON.stringify(implementation.result));
  assert.equal(implementation.result.structuredContent.isolation, undefined);
  assert.ok(implementation.result.structuredContent.task.startsWith(task));
  assert.equal(implementation.result.structuredContent.task, task);
  assert.doesNotMatch(implementation.result.structuredContent.task, /The bot owns integration/);

  const integrationTaskIds = ["worker-a", "worker-b"];
  for (const id of integrationTaskIds) {
    const threadId = "child-" + id;
    f.projections.get(f.botId)!.subagents.push(completedPart(f.botId, id, threadId));
    f.projections.set(threadId, nativeProjection({
      thread: nativeThread(threadId, {
        lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
      }),
      runs: [nativeRun("run-" + id, threadId, "completed", { delegatedTaskId: id })],
    }));
    bindActingFor(f.store, { environmentId: "native", threadId, projectId: "project", taskId: id,
      originId: "input", route: "child", dispatch: "project-bot-delegate:" + id });
  }
  f.store.set("stop:worker-b", true);
  const blocked = await f.call("delegate_task", { task: "Combine", integrationTaskIds });
  assert.match(blocked.result.content[0].text, /stopped, held/);
  assert.equal(f.nativeCalls.length, 1);
  f.store.delete("stop:worker-b");
  const integration = await f.call("delegate_task", {
    role: "implementation", task: "Combine the checked commits locally.", integrationTaskIds,
  });
  assert.ok(!integration.result.isError, JSON.stringify(integration.result));
  assert.deepEqual(integration.result.structuredContent.integrationTaskIds, integrationTaskIds);
  assert.equal(integration.result.structuredContent.isolation, undefined);

  const shared = await f.call("delegate_task", { role: "implementation", task, isolation: "shared" });
  assert.equal(shared.result.structuredContent.isolation, "shared");
});

test("Main and its project bot share scoped evidence with the worker, without counting a relay twice", async (t) => {
  const f = signedWorkerFixture(t);
  const { botId, store } = f;
  const original = "Keep held follow-ups paused when their owner reports progress.";
  store.put("work", { ...store.all("work", "id=?", "input")[0], request: original });
  store.set("discovery", { projects: [{ id: "project", title: "Fixture" }, { id: "other", title: "Other" }] });
  const bot = f.projections.get(botId)!;
  bot.subagents.push({ id: "unrelated-worker", childThreadId: "sibling", origin: "app_owned", threadId: botId,
    runId: "bot-run", status: "running", title: "Unrelated sibling sentinel" } as ChatSubagent);
  bot.messages.push(nativeMessage("bot-original", {
    threadId: botId, runId: "bot-run", role: "user", createdBy: "user", creationSource: "server",
    text: "A model-written brief that does not contain the original correction.",
  }));
  store.set(`tot-handoff-sender:native:${botId}:bot-original`, true);
  const tool = "tot_project_evidence";
  const correction = {
    action: "record-correction", feature: "follow-ups", key: "hold-on-progress",
    lesson: "A worker progress report must not start held follow-ups.", evidence: original,
  };
  const mainRecord = await f.invoke(tool, { ...correction, projectId: "project" });
  assert.equal(mainRecord.result.structuredContent?.saved, true, JSON.stringify(mainRecord.result));
  const relayed = await f.call(tool, correction);
  assert.deepEqual(relayed.result.structuredContent, { saved: false, key: "hold-on-progress", recurring: false });
  const invented = await f.call(tool, { ...correction, evidence: bot.messages[0].text });
  assert.equal(invented.result.isError, true);
  const mapped = await f.call(tool, {
    action: "map-feature", key: "follow-ups", title: "Held follow-ups", entry: "Chat → queued follow-ups",
    transitions: ["Held → held on worker progress", "Held → runnable on explicit release"],
    source: "src/chat/request-state.ts",
  });
  assert.equal(mapped.result.structuredContent?.saved, true, JSON.stringify(mapped.result));
  assert.equal((await f.call(tool, { action: "recall", projectId: "other" })).result.isError, true);
  const mainOther = await f.invoke(tool, { action: "recall", projectId: "other" });
  assert.deepEqual(mainOther.result.structuredContent?.features, []);
  const mainRecall = await f.invoke(tool, { action: "recall", projectId: "project", query: "follow-ups" });
  assert.equal(mainRecall.result.structuredContent?.corrections[0].occurrences, 1);
  const worker = await f.call("delegate_task", { role: "implementation", task: "Fix held follow-ups." });
  assert.equal(worker.result.structuredContent?.task, "Fix held follow-ups.");
  const brief = worker.result.structuredContent?.workerReference;
  assert.match(brief, /Held → held on worker progress/);
  assert.match(brief, /A worker progress report must not start held follow-ups/);
  assert.doesNotMatch(brief, /model-written brief|Unrelated sibling sentinel/);
  store.set("stop:input", { requestedAt: "2026-10-25" });
  assert.equal((await f.call(tool, { action: "recall" })).result.isError, true);
});

test("project worker dispatch keeps the exact PR, verification, authority and holds without saved release notes", async (t) => {
  const f = signedWorkerFixture(t);
  t.mock.method(f.chat.rpc, "projectSnapshot", async () => [
    { id: "project", workspaceRoot: f.directory },
  ]);
  for (const [key, value] of [
    ["release.rollout", "Release 0.4.0 queued PR integration on a backstage branch. Verify the old publication notes before any merge and restart the archived host once the release is live."],
    ["release.readme", "Keep the old README PR outside the December release. Integration belongs to the historical worker until release checks and the changelog are verified."],
    ["release.bootstrap", "PR merge approval for the retired bootstrap was a one-time release exception. Restart that backend after its source integration."],
  ] as const) {
    const saved = rememberFact(f.store, { key, value, projectId: "project", category: "decision",
      source: { kind: "user", reference: "synthetic-historical-request" } });
    assert.equal(saved.saved, true);
  }
  const briefs = [
    "Finish PR #42. Run the fixture check. The user explicitly authorized merging this PR after checks pass. No release or restart.",
    "Update PR #57. Run the fixture check. Keep this PR open until the user lifts the merge hold. No release or restart.",
  ];
  const prompts = [];
  for (const [index, task] of briefs.entries()) {
    const result = await f.call("delegate_task", {
      role: "implementation", task, clientRequestId: `compact-fixture-${index}`,
    });
    assert.equal(result.result.isError, undefined, JSON.stringify(result.result));
    const forwarded = result.result.structuredContent.task;
    assert.equal(typeof forwarded, "string");
    prompts.push(forwarded);
    t.diagnostic(`PR fixture ${index + 1}: ${Buffer.byteLength(forwarded)} UTF-8 bytes`);

  }
  for (const [index, prompt] of prompts.entries()) {
    assert.equal(prompt, briefs[index], "preserve the assignment without unrelated notes");
    assert.doesNotMatch(prompt, /backstage branch|December release|retired bootstrap/);
  }
});

test("an authorized merge queues on its current owner and settles only after that task finishes", async (t) => {
  const f = signedWorkerFixture(t);
  const projectBot = f.projections.get(f.botId)!;
  const threadId = "source-owner";
  const run = nativeRun("implementation-run", threadId, "running", { delegatedTaskId: "implementation" });
  const worker = nativeProjection({
    thread: nativeThread(threadId, {
      lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
      worktreePath: "/fixture/source-owner",
    }),
    runs: [run],
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, {
    environmentId: "native", threadId, projectId: "project",
    originId: "implementation-request", route: "child", taskId: "implementation", dispatch: "original",
  });
  projectBot.subagents.push({
    id: "implementation", origin: "app_owned", threadId: f.botId, childThreadId: threadId,
    runId: "earlier-bot-run", status: "running",
  } as ChatSubagent);
  const merge = () => f.call("t3_thread_send", {
    threadId, message: "The user authorized merging PR 42 after its required checks pass.",
    afterCurrent: true, clientRequestId: "fixture-pr-42",
  });
  f.store.set("ordered-work", { items: [{ workId: "implementation-request", gate: "check" }] });
  assert.match((await merge()).result.content[0].text, /held/);
  f.store.delete("ordered-work");
  const receipt = (await merge()).result.structuredContent;
  assert.equal(receipt.delivery, "queued");
  assert.equal(receipt.threadId, threadId);
  assert.equal(f.nativeCalls.length, 1);
  assert.equal(f.nativeCalls[0]?.name, "t3_thread_send");
  assert.equal(actingFor(f.store, { environmentId: "native", threadId, runId: receipt.runId })?.originId, "input");

  const task = {
    id: receipt.taskId, origin: "app_owned", threadId: f.botId, childThreadId: threadId,
    runId: "bot-run", status: "pending",
  } as ChatSubagent;
  projectBot.subagents[0]!.status = "completed";
  projectBot.subagents.push(task);
  run.status = "completed";
  const mergeRun = nativeRun(receipt.runId, threadId, "queued", { ordinal: 2, delegatedTaskId: task.id });
  worker.runs.push(mergeRun);
  const organize = (action: string) => f.call("t3_thread_organize", { action, threadId });
  const settle = () => organize("settle");
  assert.equal((await settle()).result.isError, true);
  task.status = "completed";
  mergeRun.status = "completed";
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    assert.equal(command.type, "thread.auto-settle");
    worker.thread.settledAt = new Date().toISOString();
    return { sequence: 1 };
  });
  assert.equal((await settle()).result.structuredContent.status, "settled");
  assert.match((await merge()).result.content[0].text, /settled or unavailable/);
  assert.match((await organize("pin")).result.content[0].text, /read-only history/);
  worker.thread.settledAt = null;
  f.store.set(`closed-worker:native:${threadId}`, { dismissedByUser: true });
  assert.match((await merge()).result.content[0].text, /stopped or unavailable/);
  assert.match((await organize("pin")).result.content[0].text, /dismissed/);
  assert.equal(f.nativeCalls.length, 1);
});

test("local integration applies the existing owner's latest verified task, not its first result", async (t) => {
  const f = signedWorkerFixture(t);
  const bot = f.projections.get(f.botId)!;
  bot.thread.runtimeMode = "full-access";
  const root = join(f.directory, "source-project");
  const workerPath = join(f.directory, "source-worktree");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  git(f.directory, "init", "-b", "main", root);
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.com");
  git(root, "config", "commit.gpgsign", "false");
  git(root, "commit", "--allow-empty", "-m", "Base");
  const expectedHead = git(root, "rev-parse", "HEAD");
  git(root, "worktree", "add", "-b", "source-owner", workerPath);
  writeFileSync(join(workerPath, "verified.txt"), "Verified in the original worktree\n");
  git(workerPath, "add", "verified.txt");
  git(workerPath, "commit", "-m", "Owner result");
  const workerCommit = git(workerPath, "rev-parse", "HEAD");
  const threadId = "source-owner";
  f.projections.set(threadId, nativeProjection({
    thread: nativeThread(threadId, {
      lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
      worktreePath: workerPath,
    }),
    runs: [
      nativeRun("first", threadId, "completed", { delegatedTaskId: "first-task" }),
      nativeRun("verified", threadId, "completed", { ordinal: 2, delegatedTaskId: "verified-task" }),
    ],
  }));
  for (const id of ["first-task", "verified-task"])
    bot.subagents.push({
      id, origin: "app_owned", threadId: f.botId, childThreadId: threadId, runId: "bot-run", status: "completed",
    } as ChatSubagent);
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({
    projects: [{ id: "project", workspaceRoot: root }], threads: [],
  }));
  const apply = () => f.call("tot_project_apply_worker", {
    threadId, expectedBranch: "refs/heads/main", expectedHead, workerCommit,
  });
  f.store.set("ordered-work", { items: [{ workId: "input", gate: "check" }] });
  assert.equal((await apply()).result.isError, true);
  assert.equal(git(root, "rev-parse", "HEAD"), expectedHead);
  f.store.delete("ordered-work");
  const accepted = await apply();
  assert.equal(accepted.result.structuredContent?.status, "applied", JSON.stringify(accepted.result));
  assert.equal(git(root, "rev-parse", "HEAD"), workerCommit);
  assert.equal(readFileSync(join(root, "verified.txt"), "utf8"), "Verified in the original worktree\n");
});

function workerQuestionFixture(t: test.TestContext) {
  const f = signedWorkerFixture(t);
  const threadId = "asking-worker";
  const requestId = "request:async-question";
  const taskId = "delegation";
  const workerRun = nativeRun("worker-run", threadId, "running", { rootNodeId: "worker-root" });
  const question: ChatProjection["runtimeRequests"][number] = {
    id: requestId, nodeId: "worker-root", providerTurnId: null, nativeRequestRef: null,
    kind: "user_input", status: "pending", responseCapability: { type: "message" },
    createdAt: "2026-10-20T00:00:00Z", resolvedAt: null,
  };
  const target = { threadId, requestId };
  const worker = nativeProjection({
    thread: nativeThread(threadId, {
      lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
    }),
    runs: [workerRun],
    runtimeRequests: [question],
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, {
    environmentId: "native", threadId, projectId: "project",
    originId: "input", route: "child", taskId, dispatch: `project-bot-delegate:${taskId}`,
  });
  const bot = f.projections.get(f.botId)!;
  bot.subagents.push({
    id: taskId, origin: "app_owned", threadId: f.botId, childThreadId: threadId,
    runId: "bot-run", status: "running",
  } as ChatSubagent);
  const wake = nativeMessage(`message:delegated-task-question:${f.botId}:${requestId}`, {
    threadId: f.botId, runId: "question-wake", createdBy: "agent", creationSource: "server",
    notification: {
      source: { kind: "delegated_task", taskIds: [taskId], childThreadId: threadId },
      outcome: "updated", summary: "The delegated task has a question",
    },
  });
  const startWake = () => {
    bot.runs[0]!.status = "completed";
    bot.messages.push(wake);
    bot.runs.push(nativeRun("question-wake", f.botId, "running", {
      ordinal: 2, userMessageId: wake.id, providerThreadId: "bot-provider",
    }));
  };
  let nativeRespondAvailable = true;
  const questions = [{ id: "url", header: "Site", question: "Which URL should I open?", options: [] }];
  const client = f.chat.nativeMcp.client({});
  t.mock.method(f.chat.nativeMcp, "client", () => ({
    rpc: async (...params: Parameters<typeof client.rpc>) => {
      const result = await client.rpc(...params);
      if (params[0] === "tools/list")
        return nativeRespondAvailable ? result : {
          ...result, tools: result.tools?.filter((tool: { name: string }) => tool.name !== "t3_pending_request_respond"),
        };
      const operation = isRecord(params[1]) ? params[1].name : undefined;
      if (operation === "t3_pending_request_read")
        return { structuredContent: { requestId, questions } };
      if (operation === "t3_pending_request_respond") {
        if (!nativeRespondAvailable)
          return { isError: true, content: [{ type: "text", text: "Native pending question responses are disabled." }] };
        question.status = "resolved";
        return { structuredContent: { sequence: 42 } };
      }
      return result;
    },
  }));
  return { ...f, bot, target, worker, question, wake, startWake, questions,
    disableNativeResponse: () => { nativeRespondAvailable = false; } };
}

test("a server question wake reads the exact worker question under the original request", async (t) => {
  const f = workerQuestionFixture(t);
  f.startWake();
  const read = () => f.call("t3_pending_request_read", f.target);
  const opened = await read();
  assert.deepEqual(opened.result.structuredContent, {
    requestId: f.target.requestId, questions: f.questions,
  }, opened.result.content?.[0]?.text);

  const notice = f.wake.notification!;
  f.wake.notification = { ...notice, source: { ...notice.source, childThreadId: "other-worker" } };
  assert.match((await read()).result.content[0].text, /original request is unavailable/);
  f.wake.notification = notice;
  f.wake.creationSource = "mcp";
  assert.match((await read()).result.content[0].text, /original request is unavailable/);
  f.wake.creationSource = "server";
  f.store.set("stopped-run:bot-run", { stopMode: "pause" });
  assert.match((await read()).result.content[0].text, /original request is unavailable, stopped or held/);
  f.store.delete("stopped-run:bot-run");
  f.store.set("ordered-work", { items: [{ workId: "input", gate: "check", title: "Hold" }] });
  assert.match((await read()).result.content[0].text, /original request is unavailable, stopped or held/);
  assert.equal(f.nativeCalls.length, 1);
});

test("a server question wake answers its exact pending question after worker ownership advances", async (t) => {
  const f = workerQuestionFixture(t);
  f.startWake();
  const [first] = f.worker.runs;
  first!.status = "completed";
  f.worker.runs.push(nativeRun("worker-follow-up", f.target.threadId, "running", {
    ordinal: 2, rootNodeId: "follow-up-root",
  }));
  f.question.nodeId = "follow-up-root";
  bindActingFor(f.store, {
    environmentId: "native", threadId: f.target.threadId, runId: "worker-follow-up", projectId: "project",
    originId: "separate-follow-up", route: "child", dispatch: "project-bot-delegate:worker-follow-up",
  });
  const answer = () => f.call("t3_pending_request_respond", {
    ...f.target, answers: { url: "https://example.com/" },
  });
  const notice = f.wake.notification!;
  f.wake.notification = { ...notice, source: { ...notice.source, childThreadId: "other-worker" } };
  assert.equal((await answer()).result.isError, true);
  f.wake.notification = notice;
  const other = { ...f.question, id: "another-request" };
  f.worker.runtimeRequests.push(other);
  assert.equal((await f.call("t3_pending_request_respond", {
    threadId: f.target.threadId, requestId: other.id, answers: { url: "https://example.com/" },
  })).result.isError, true);
  f.store.set("stop:separate-follow-up", true);
  assert.match((await answer()).result.content[0].text, /stopped, held or unavailable/);
  f.store.delete("stop:separate-follow-up");
  f.question.kind = "command";
  assert.match((await answer()).result.content[0].text, /pending user question/);
  f.question.kind = "user_input";
  assert.deepEqual(f.nativeCalls, []);
  const response = (await answer()).result;
  assert.deepEqual(response.structuredContent, { sequence: 42 }, response.content?.[0]?.text);
  assert.deepEqual(f.nativeCalls.map(({ name, arguments: args }) => ({ name, args })), [{
    name: "t3_pending_request_respond", args: { ...f.target, answers: { url: "https://example.com/" } },
  }]);
  assert.equal(other.status, "pending");
});

test("opening an asking Project team worker finds and answers its native question without a legacy work row", async (t) => {
  const f = workerQuestionFixture(t);
  const { threadId, requestId } = f.target;
  const questions = [
    { id: "scope", header: "Scope", question: "Which scope?", options: [{ label: "Narrow", value: "narrow" }], allowCustomAnswer: false },
    ...f.questions,
  ];
  const replies: unknown[] = [];
  let accept!: () => void;
  const receipt = new Promise<void>((resolve) => { accept = resolve; });
  let dispatched!: () => void;
  const sent = new Promise<void>((resolve) => { dispatched = resolve; });
  const t3 = {
    connection: () => ({ environmentId: "native" }),
    call: async (name: string, input: { threadId: string; requestId: string; answers?: unknown }) => {
      assert.equal(input.threadId, threadId);
      assert.equal(input.requestId, requestId);
      if (name === "t3_pending_request_read") return { requestId, questions };
      assert.equal(name, "t3_pending_request_respond");
      replies.push(input.answers);
      dispatched();
      await receipt;
      f.question.status = "resolved";
      return { sequence: 42 };
    },
  } as unknown as T3;
  const pending = new PendingInputs(f.store, t3, undefined, (environment, thread) =>
    projectWorkerQuestions(f.chat, environment, thread));
  assert.ok(!pending.targets().some((target) => target.threadId === threadId));
  assert.deepEqual(await pending.refreshThread("another-worker"), []);
  assert.equal(await projectWorkerQuestions(f.chat, "another-host", threadId), null);
  assert.deepEqual(pending.view(), []);
  pending.observeNativeQuestions("another-host", [threadId]);
  await pending.refresh();
  assert.deepEqual(pending.view(), []);
  pending.observeNativeQuestions("native", [threadId, "another-worker"]);
  await pending.refresh();
  const [card] = pending.view();
  assert.equal(card?.requestId, requestId);
  assert.equal(card.nativeRunId, "worker-run");
  assert.deepEqual(card.questions, questions);
  // After a host restart the persisted card is hidden until the original run is verified again.
  const recovered = new PendingInputs(f.store, t3, () => {}, (environment, thread) =>
    projectWorkerQuestions(f.chat, environment, thread),
  );
  assert.deepEqual(recovered.view(), []);
  await recovered.refresh();
  assert.equal(recovered.view()[0]?.key, card.key);
  assert.deepEqual(pending.view().map((item) => item.threadId), [threadId]);
  const response = { key: card.key, schemaHash: card.schemaHash!, answers: { scope: "narrow", url: "https://example.com/" } };

  f.store.set("stopped-run:worker-run", { stopMode: "pause" });
  await assert.rejects(pending.respond(response), /no longer open on its authorized run/);
  f.store.delete("stopped-run:worker-run");
  f.question.kind = "command";
  await assert.rejects(pending.respond(response), /no longer open on its authorized run/);
  f.question.kind = "user_input";
  f.question.nodeId = "other-run";
  await assert.rejects(pending.respond(response), /no longer open on its authorized run/);
  f.question.nodeId = "worker-root";
  assert.deepEqual(replies, []);
  const main = pending.respond(response);
  await sent;
  assert.equal(pending.view()[0]?.responding, true);
  const project = pending.respond(response);
  assert.throws(() => pending.respond({ ...response, answers: { ...response.answers, url: "https://example.org/" } }), /earlier answer/i);
  assert.deepEqual(structuredClone(replies), [response.answers]);
  accept();
  const confirmed = { status: "answered", sequence: 42 };
  assert.deepEqual(await Promise.all([main, project]), [confirmed, confirmed]);
  assert.deepEqual(await pending.respond(response), confirmed, "replay returns the existing receipt");
  assert.deepEqual(pending.view(), []);
  assert.deepEqual(await pending.refreshThread(threadId), []);
  assert.equal(replies.length, 1);
});

test("the project bot can answer its pending worker question without exposing raw mutations", async (t) => {
  const f = workerQuestionFixture(t);
  const name = "t3_pending_request_respond";
  const list = async () => (await f.invoke(undefined, {}, {
    threadId: f.botId, runtimeProviderSessionId: "bot-session",
  })).result.tools.map((tool: { name: string }) => tool.name);
  const args = { ...f.target, answers: { url: "https://example.com/" } };
  const send = await f.call("t3_thread_send", { threadId: f.target.threadId, message: args.answers.url });
  assert.match(send.result.content[0].text, /pending decision/);
  assert.ok((await list()).includes(totToolName(name)), "project bot catalog advertises the backend question response");
  assert.ok(!(await f.invoke()).result.tools.some((tool: { name: string }) => tool.name === totToolName(name)));
  assert.match((await f.invoke(name, args)).result.content[0].text, /unavailable through this gateway/);
  f.startWake();
  const answer = () => f.call(name, args);
  assert.deepEqual((await answer()).result.structuredContent, { sequence: 42 });
  assert.deepEqual(f.nativeCalls.map(({ name, arguments: input }) => ({ name, input })), [{ name, input: args }]);

  const checkDenied = async (pattern: RegExp) =>
    assert.match((await answer()).result.content[0].text, pattern);
  await checkDenied(/pending user question/);
  f.question.status = "pending";
  f.question.kind = "command";
  await checkDenied(/pending user question/);
  f.question.kind = "user_input";
  const lineage = f.worker.thread.lineage;
  f.worker.thread.lineage = { ...lineage, parentThreadId: "different-bot" };
  await checkDenied(/owned worker/);
  f.worker.thread.lineage = lineage;
  f.store.set("stopped-run:worker-run", { stopMode: "pause" });
  await checkDenied(/stopped, held or unavailable/);
  f.store.delete("stopped-run:worker-run");

  f.bot.runs.at(-1)!.status = "completed";
  f.bot.runs.push(nativeRun("answer-run", f.botId, "running", {
    ordinal: 3, userMessageId: "new-input", providerThreadId: "bot-provider",
  }));
  bindActingFor(f.store, {
    environmentId: "native", threadId: f.botId, messageId: "new-input",
    projectId: "project", originId: "answer", route: "persona", dispatch: "answer",
  });
  f.store.set(`persona-request-kind:${f.botId}:new-input`, "routine");
  await checkDenied(/only questions from its own assignment/);
  f.store.set(`persona-request-kind:${f.botId}:new-input`, "user");
  assert.deepEqual((await answer()).result.structuredContent, { sequence: 42 });
  f.question.status = "pending";
  f.disableNativeResponse();
  assert.ok(!(await list()).includes(name));
  await checkDenied(/Native pending question responses are disabled/);
  assert.equal(f.question.status, "pending");
  assert.equal(f.nativeCalls.length, 3);
});

test("an earlier completed run's coordination question does not block an authorized worker follow-up", async (t) => {
  const f = workerQuestionFixture(t);
  const [first] = f.worker.runs;
  first!.status = "completed";
  first!.completedAt = "2026-10-20T00:01:00Z";
  const latest = nativeRun("continued-worker", f.target.threadId, "completed", {
    ordinal: 2, rootNodeId: "continued-root", completedAt: "2026-10-20T00:02:00Z",
  });
  f.worker.runs.push(latest);
  const input = {
    action: "follow-up", threadId: f.target.threadId, runId: latest.id,
    message: "Continue the worker's existing assignment.",
    evidence: "Ask Grok to research this", clientRequestId: "continue-existing",
  };
  const rpc = f.chat.rpc.request.bind(f.chat.rpc);
  const sends: unknown[] = [];
  t.mock.method(f.chat.rpc, "request", async (method: string, args: Record<string, unknown>) => {
    if (method !== "orchestration.sendToThread") return rpc(method as never, args as never);
    sends.push(args.text);
    return { threadId: args.threadId, messageId: args.messageId, runId: "follow-up-run", delivery: "started" };
  });
  const answer = await f.call("t3_pending_request_respond", {
    ...f.target, answers: { url: "https://example.com/" },
  });
  assert.equal(answer.result.content[0].text, "Choose a pending user question on the worker's current run.");
  for (const [kind, nodeId] of [
    ["user_input", "continued-root"], ["permission", "worker-root"], ["user_input", "unknown"],
  ] as const) {
    Object.assign(f.question, { kind, nodeId });
    const blocked = await f.call("tot_worker_control", input);
    assert.match(blocked.result.content[0].text, /pending decision/);
  }
  Object.assign(f.question, { kind: "user_input", nodeId: "earlier-question-node" });
  f.worker.turnItems.push({
    type: "user_input_request", requestId: f.question.id, runId: first!.id, nodeId: f.question.nodeId,
  } as ChatProjection["turnItems"][number]);
  const sent = await f.call("t3_thread_send", {
    threadId: input.threadId, message: input.message, clientRequestId: "send-existing",
  });
  assert.equal(sent.result.structuredContent?.delivery, "started", sent.result.content?.[0]?.text);
  const continued = await f.call("tot_worker_control", input);
  assert.equal(continued.result.structuredContent?.runId, "follow-up-run", continued.result.content?.[0]?.text);
  assert.deepEqual(sends, [input.message]);
});

test("a project bot discovers and calls shared connections granted to its exact session", async (t) => {
  const f = signedWorkerFixture(t);
  const bot = f.projections.get(f.botId)!;
  (bot.providerThreads[0] as { driver?: string }).driver = "cursor";
  const identity = { environmentId: "native", threadId: f.botId, providerInstanceId: "fixture-provider" };
  let allowed = true, calls = 0;
  t.mock.method(f.chat.rpc, "config", async () =>
    ({ providers: [{ instanceId: "fixture-provider", driver: "cursor", enabled: true, installed: true }] }) as never);
  f.chat.appConnections = {
    tools: (source: ConnectionIdentity) =>
      allowed && JSON.stringify(source) === JSON.stringify(identity)
        ? [{ name: "app_fixture_lookup", inputSchema: { type: "object" } }] : [],
    call: async (source: ConnectionIdentity, _name: string, _args: unknown, guard: () => Promise<void>) => {
      assert.deepEqual(source, identity);
      if (!allowed) throw new Error("No project bot grant.");
      await guard();
      calls++;
      return { content: [{ type: "text", text: "project service result" }] };
    },
  } as unknown as AppConnections;
  const list = async () => (await f.invoke(undefined, {}, { threadId: f.botId, runtimeProviderSessionId: "bot-session" }))
    .result.tools.map((tool: { name: string }) => tool.name);
  assert.ok((await list()).includes("app_fixture_lookup"));
  assert.equal((await f.call("app_fixture_lookup", {})).result.content[0].text, "project service result");
  allowed = false;
  assert.ok(!(await list()).includes("app_fixture_lookup"));
  assert.equal((await f.call("app_fixture_lookup", {})).result.isError, true);
  allowed = true;
  f.store.set("stopped-run:bot-run", { requestedAt: "now" });
  assert.equal((await f.call("app_fixture_lookup", {})).result.isError, true);
  f.store.set("stopped-run:bot-run", null);
  assert.equal(calls, 1);
  // Execution tools stay with the project's workers.
  assert.match((await f.call("device_open", {})).result.content[0].text, /owning worker thread/);
});

test("a project bot reads its own project's local issues but cannot change them or read others", async (t) => {
  const f = signedWorkerFixture(t);
  const coordinator = { sourceId: "seed", environmentId: "native", threadId: "tot-chat:main", coordinator: true };
  const own = taskIssueCommand(f.store, { ...coordinator, projectId: "project" }, "create_issue",
    { title: "Calendar sync drops events" }) as { key: string };
  const other = taskIssueCommand(f.store, { ...coordinator, projectId: "elsewhere" }, "create_issue",
    { projectId: "elsewhere", title: "Unrelated" }) as { key: string };
  const tools = (await f.invoke(undefined, {}, { threadId: f.botId, runtimeProviderSessionId: "bot-session" }))
    .result.tools.map((tool: { name: string }) => tool.name);
  for (const name of ["list_issues", "read_issue", "list_thread_issues"]) assert.ok(tools.includes(name), name);
  for (const name of ["create_issue", "comment_on_issue", "set_issue_state", "link_issue"]) assert.ok(!tools.includes(name), name);
  const listed = JSON.parse((await f.call("list_issues", {})).result.content[0].text);
  assert.deepEqual(listed.issues.map((issue: { key: string }) => issue.key), [own.key]);
  assert.equal(JSON.parse((await f.call("read_issue", { key: own.key })).result.content[0].text).key, own.key);
  assert.match((await f.call("read_issue", { key: other.key })).result.content[0].text, /No matching local issue/);
  assert.match((await f.call("list_issues", { projectId: "elsewhere" })).result.content[0].text, /registered with Tot/);
  assert.match((await f.call("create_issue", { title: "Bot filed" })).result.content[0].text, /Ask Tot|unavailable/);
  f.store.set("stopped-run:bot-run", { requestedAt: "now" });
  assert.equal((await f.call("list_issues", {})).result.isError, true);
});

test("a project worker can classify an exact note without bypassing its request's stop", async (t) => {
  const f = workerQuestionFixture(t);
  const { threadId } = f.target;
  f.worker.runs[0]!.providerThreadId = "worker-provider";
  f.worker.providerThreads.push({
    id: "worker-provider", providerSessionId: "worker-session", providerInstanceId: "fixture-provider",
  } as ChatProjection["providerThreads"][number]);
  const claims = { threadId, runtimeProviderSessionId: "worker-session" };
  const sibling = nativeThread("unrelated-sibling", {
    projectId: "project", lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
  });
  f.projections.set(sibling.id, nativeProjection({ thread: sibling }));
  const beforeSibling = f.nativeCalls.length;
  assert.match((await f.invoke("t3_thread_send", { threadId: sibling.id, message: "Unrelated progress" }, claims)).result.content[0].text,
    /only to your owning project bot/);
  assert.equal(f.nativeCalls.length, beforeSibling);
  const args = { threadId: f.botId, message: "I will use the isolated checkout.", projectUpdate: "coordination" };
  const send = () => f.invoke("t3_thread_send", args, claims);
  assert.ok(!(await send()).result.isError);
  const sent = f.nativeCalls.at(-1);
  assert.deepEqual(sent?.arguments, { ...args, clientRequestId: (sent?.arguments as Record<string, unknown> | undefined)?.clientRequestId });
  assert.ok(!(await send()).result.isError);
  assert.deepEqual(f.nativeCalls.at(-1)?.arguments, sent?.arguments);
  const before = f.nativeCalls.length;
  f.store.set("stop:input", true);
  assert.match((await send()).result.content[0].text, /unavailable|stopped/);
  assert.equal(f.nativeCalls.length, before);
});

test("a later project-bot worker report can steer and stop only its owned, unheld workers", async (t) => {
  const f = signedWorkerFixture(t);
  const bot = f.projections.get(f.botId)!;
  bot.runs[0]!.status = "completed";
  const senderThreadId = "reporting-worker";
  const taskId = "worker-to-control";
  const workerId = "active-worker";
  const run = nativeRun("active-worker-run", workerId, "running");
  const worker = nativeProjection({
    thread: nativeThread(workerId, {
      lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
    }),
    runs: [run],
  });
  f.projections.set(workerId, worker);
  bindActingFor(f.store, {
    environmentId: "native", threadId: workerId, projectId: "project",
    originId: "older-worker-request", route: "child", taskId, dispatch: `project-bot-delegate:${taskId}`,
  });
  for (const [id, childThreadId] of [["sender-task", senderThreadId], [taskId, workerId]]) {
    bot.subagents.push({ id, childThreadId, origin: "app_owned", threadId: f.botId,
      runId: "bot-run", status: "running" } as ChatSubagent);
  }
  const report = nativeMessage("worker-report", {
    threadId: f.botId, runId: "report-wake", createdBy: "agent", creationSource: "server",
    senderThreadId,
    notification: { source: { kind: "delegated_task", taskIds: ["sender-task"] },
      outcome: "updated", summary: "Worker message" },
  });
  bot.messages.push(report);
  bot.runs.push(nativeRun("report-wake", f.botId, "running", {
    ordinal: 40, userMessageId: report.id, providerThreadId: "bot-provider",
  }));
  const steer = () => f.call("t3_thread_send", { threadId: workerId, message: "Keep the verified local scope." });
  const stop = () => f.call("task_cancel", { taskId, reason: "Stop the active assignment." });
  const beforeSteer = f.nativeCalls.filter((call) => call.name === "t3_thread_send").length;
  assert.ok(!(await steer()).result.isError);
  const sends = f.nativeCalls.filter((call) => call.name === "t3_thread_send").slice(beforeSteer);
  assert.deepEqual(sends.map((call) => (call.arguments as { threadId?: string }).threadId), [workerId]);
  assert.equal((f.nativeCalls.at(-1)?.arguments as { mode: string })?.mode, "auto");
  assert.ok(!(await stop()).result.isError);
  assert.equal(f.nativeCalls.at(-1)?.name, "task_cancel");
  worker.runs.push(nativeRun("queued-successor", workerId, "queued", { ordinal: 2, delegatedTaskId: "later-task" }));
  assert.match((await stop()).result.content[0].text, /another assignment/);
  worker.runs.pop();
  bindActingFor(f.store, {
    environmentId: "native", threadId: senderThreadId, projectId: "project",
    originId: "reporting-assignment", route: "child", taskId: "sender-task",
    dispatch: "project-bot-delegate:sender-task",
  });
  f.store.set("stop:input", true);
  assert.equal((await steer()).result.isError, undefined, "the report retains its worker's exact request");
  f.store.delete("stop:input");
  f.store.set("stop:reporting-assignment", true);
  assert.match((await steer()).result.content[0].text, /original request was stopped/);
  f.store.delete("stop:reporting-assignment");
  const before = f.nativeCalls.length;
  const deniesBoth = async (pattern: RegExp) => {
    assert.match((await steer()).result.content[0].text, pattern);
    assert.match((await stop()).result.content[0].text, pattern);
    assert.equal(f.nativeCalls.length, before);
  };
  worker.thread.projectId = "different-project";
  await deniesBoth(/unavailable|owned/);
  worker.thread.projectId = "project";
  f.store.set("stop:older-worker-request", true);
  await deniesBoth(/stopped/);
  f.store.delete("stop:older-worker-request");
  f.store.set("ordered-work", { items: [{ workId: "older-worker-request", gate: "check" }] });
  await deniesBoth(/held/);
  f.store.delete("ordered-work");
  f.store.set("stopped-run:report-wake", { stopMode: "stop" });
  await deniesBoth(/stopped|no longer active/);
});

test("a new exact project input controls its worker during a handoff with missing old history", async (t) => {
  const f = workerQuestionFixture(t);
  f.startWake();
  f.bot.runs.shift();
  const send = () => f.call("t3_thread_send", {
    threadId: f.target.threadId, message: "Keep the current checkout.", afterCurrent: true,
  });
  f.question.status = "resolved";
  assert.match((await send()).result.content[0].text, /original request is unavailable/);

  for (const [index, originId] of ["first-correction", "second-correction"].entries()) {
    const messageId = `input:${originId}`;
    f.bot.messages.push(nativeMessage(messageId, {
      threadId: f.botId, runId: "question-wake", createdBy: "user",
      creationSource: "server", createdAt: "2026-10-20T00:00:01Z",
    }));
    f.bot.turnItems.push({
      type: "user_message", runId: "question-wake", messageId, ordinal: index + 1,
    } as ChatProjection["turnItems"][number]);
    bindActingFor(f.store, {
      environmentId: "native", threadId: f.botId, messageId,
      projectId: "project", originId, route: "persona", dispatch: messageId,
    });
    f.store.set(`persona-request-kind:${f.botId}:${messageId}`, "user");
  }
  f.bot.messages.reverse();
  f.store.set("stop:first-correction", true);
  const accepted = (await send()).result.structuredContent;
  assert.equal(accepted?.delivery, "queued");
  assert.equal(actingFor(f.store, {
    environmentId: "native", threadId: f.target.threadId, runId: accepted.runId,
  })?.originId, "second-correction");

  f.store.set("ordered-work", { items: [{ workId: "second-correction", gate: "check", title: "Waiting" }] });
  assert.match((await send()).result.content[0].text, /original request is unavailable, stopped or held/);
  f.store.delete("ordered-work");
  f.store.set("stop:input", true);
  assert.match((await send()).result.content[0].text, /worker's assignment is stopped/);
  assert.equal(f.nativeCalls.filter((call) => call.name === "t3_thread_send").length, 1);
});

test("a later project chat message can queue a next step on its existing worker", async (t) => {
  const f = signedWorkerFixture(t);
  const threadId = "neon-worker";
  const run = nativeRun("neon-run", threadId, "running");
  f.projections.set(threadId, nativeProjection({
    thread: nativeThread(threadId, {
      lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
    }),
    runs: [run],
  }));
  bindActingFor(f.store, {
    environmentId: "native", threadId, projectId: "project",
    originId: "original-ui-assignment", route: "child", dispatch: "start-neon",
  });
  const next = { threadId, message: "Refresh the Mac dev app after the UI work.", afterCurrent: true };
  const send = () => f.call("t3_thread_send", next);
  const response = await send();
  assert.equal(response.result.structuredContent.delivery, "queued");
  const args = f.nativeCalls.at(-1)?.arguments as { mode: string; clientRequestId: string };
  assert.equal(args.mode, "queue");
  assert.ok(args.clientRequestId);
  assert.equal(actingFor(f.store, { environmentId: "native", threadId, runId: response.result.structuredContent.runId })?.originId, "input");
  assert.equal(actingFor(f.store, { environmentId: "native", threadId })?.originId, "original-ui-assignment");

  f.store.set(`persona-request-kind:${f.botId}:bot-original`, "routine");
  assert.match((await send()).result.content[0].text, /own assignment/);
  f.store.set(`persona-request-kind:${f.botId}:bot-original`, "user");
  f.store.set("stop:original-ui-assignment", true);
  assert.match((await send()).result.content[0].text, /stopped/);
});

test("a direct project bot can continue its worker during native catalog failure", async (t) => {
  const f = workerQuestionFixture(t);
  const claims = { threadId: f.botId, runtimeProviderSessionId: "bot-session" };
  const readTool = "t3_pending_request_read";
  const answerTool = "t3_pending_request_respond";
  const sendTool = "t3_thread_send";
  const answer = { ...f.target, answers: { url: "https://example.com/" } };
  const send = { threadId: f.target.threadId, message: "Use the verified URL and keep this checkout.",
    clientRequestId: "keep-existing-worker", afterCurrent: true };
  f.catalog.listFail = true;
  const { tools } = (await f.invoke(undefined, {}, claims)).result;
  const question = (await f.call(readTool, f.target)).result;
  const answered = (await f.call(answerTool, answer)).result;
  const continued = (await f.call(sendTool, send)).result;
  assert.deepEqual({
    available: tools.map((tool: { name: string }) => nativeTotToolName(tool.name))
      .filter((tool: string) => [readTool, answerTool, sendTool].includes(tool)).sort(),
    question: question.structuredContent ?? question.content?.[0]?.text,
    answer: answered.structuredContent ?? answered.content?.[0]?.text,
    continuation: continued.structuredContent?.delivery ?? continued.content?.[0]?.text,
  }, { available: [readTool, answerTool, sendTool], question: { requestId: f.target.requestId, questions: f.questions },
    answer: { sequence: 42 }, continuation: "queued" });
  const forwarded = f.nativeCalls.at(-1);
  assert.equal(forwarded?.name, sendTool);
  const input = forwarded?.arguments as { message: string };
  assert.deepEqual(input, { threadId: send.threadId, message: send.message,
    clientRequestId: send.clientRequestId, workerInputId: "bot-original", mode: "queue" });
  const followup = tools.find((tool: { name: string }) => tool.name === totToolName(sendTool));
  assert.deepEqual(Object.keys(followup.inputSchema.properties).sort(),
    ["afterCurrent", "attachmentNames", "clientRequestId", "message", "outcome", "projectDocuments", "threadId", "userEvidence"]);

  const before = f.nativeCalls.length;
  f.question.status = "pending";
  f.question.kind = "command";
  assert.match((await f.call(answerTool, answer)).result.content[0].text, /pending user question/);
  f.question.status = "resolved";
  f.store.set("stop:input", true);
  assert.match((await f.call(sendTool, send)).result.content[0].text, /stopped/);
  assert.equal(f.nativeCalls.length, before);
});

test("automatic worker follow-ups reuse a retry identity without collapsing distinct instructions", async t => {
  const f = workerQuestionFixture(t);
  f.question.status = "resolved";
  const send = (message: string) => f.call("t3_thread_send", { threadId: f.target.threadId, message });
  await send("Keep the failing fixture.");
  await send("Keep the failing fixture.");
  await send("Also check its idle case.");
  const calls = f.nativeCalls.filter(call => call.name === "t3_thread_send");
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map(call => (call.arguments as { mode: string }).mode), ["auto", "auto", "auto"]);
  const ids = calls.map(call => (call.arguments as { clientRequestId: string }).clientRequestId);
  assert.ok(ids[0]);
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[0], ids[2]);
});

test("signed project bot send distinguishes queued work, native refusal and verified acceptance", async (t) => {
  const f = signedWorkerFixture(t);
  const threadId = "delivery-fixture";
  const run = nativeRun("delivery-run", threadId, "queued", { startedAt: null });
  const worker = nativeProjection({
    thread: nativeThread(threadId, {
      lineage: { parentThreadId: f.botId, relationshipToParent: "subagent", rootThreadId: f.botId },
    }),
    runs: [run],
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, {
    environmentId: "native", threadId, runId: run.id, projectId: "project",
    originId: "input", route: "child", dispatch: "queued-worker",
  });
  const send = (clientRequestId = "title-fix") =>
    f.call("t3_thread_send", { threadId, message: "Keep the title visible.", clientRequestId });
  const control = (args: Record<string, unknown>) =>
    f.call("tot_worker_control", { ...args, threadId, runId: run.id });
  const startedAt = performance.now();
  assert.equal((await control({ action: "read" })).result.structuredContent.status, "queued");
  const instruction = {
    action: "follow-up", evidence: "Ask Grok to research this", message: "Keep the title visible.",
    clientRequestId: "queued-follow-up",
  };
  assert.match((await control(instruction)).result.content[0].text, /already has queued work/);
  assert.match((await control({ ...instruction, mode: "queue" })).result.content[0].text, /Choose auto, steer or restart/);
  const queuedStart = performance.now();
  const queued = await send();
  const queuedMs = performance.now() - queuedStart;
  assert.equal(queued.result.isError, true);
  assert.match(queued.result.content[0].text, /held or queued work/);
  assert.equal(f.nativeCalls.length, 0);

  const mode = () => {
    const native = f.nativeCalls.at(-1)?.arguments as Record<string, unknown>;
    return { mode: native.mode, id: native.clientRequestId };
  };
  const client = f.chat.nativeMcp.client({});
  const nativeCall = client.rpc.bind(client);
  const entered = Promise.withResolvers<void>();
  const resolveRefusal = Promise.withResolvers<void>();
  let response = "refusal";
  const calls: string[] = [];
  t.mock.method(f.chat.nativeMcp, "client", () => ({
    rpc: async (...params: Parameters<typeof client.rpc>) => {
      const reply = await nativeCall(...params);
      if (params[0] !== "tools/call") return reply;
      calls.push(response);
      if (response === "refusal") {
        entered.resolve();
        await resolveRefusal.promise;
        return { isError: true, content: [{ type: "text", text: "This worker cannot take steering in its current state. Nothing was queued." }] };
      }
      assert.ok(isRecord(reply.structuredContent));
      if (response === "unverified")
        return { ...reply, structuredContent: { ...reply.structuredContent, threadId: "mismatched-worker" } };
      return { content: [{ type: "text", text: JSON.stringify({
        ...reply.structuredContent, taskId: "accepted-native-task", delivery: "started",
      }) }] };
    },
  }));
  run.status = "starting";
  const activeStart = performance.now();
  const pending = send();
  await Promise.race([
    entered.promise,
    pending.then(({ result }) => assert.fail(JSON.stringify(result))),
  ]);
  const activeEntered = performance.now();
  assert.equal(actingFor(f.store, { environmentId: "native", threadId, runId: "child-send-run" }), null);
  resolveRefusal.resolve();
  const rejected = await pending;
  const activeMs = performance.now() - activeStart;
  assert.equal(rejected.result.isError, true);
  assert.match(rejected.result.content[0].text, /Nothing was queued/);
  assert.deepEqual(calls, ["refusal"]);
  assert.deepEqual(mode(), { mode: "auto", id: "title-fix" });
  assert.equal(actingFor(f.store, { environmentId: "native", threadId, runId: "child-send-run" }), null);

  run.status = "completed";
  response = "unverified";
  const unverified = await send("unverified-title-fix");
  assert.equal(unverified.result.isError, true);
  assert.match(unverified.result.content[0].text, /acceptance is unconfirmed/);
  assert.equal(actingFor(f.store, { environmentId: "native", threadId, runId: "child-send-run" }), null);
  response = "accepted";
  assert.equal((await send("idle-title-fix")).result.structuredContent.delivery, "started");
  assert.deepEqual(mode(), { mode: "auto", id: "idle-title-fix" });
  assert.equal(actingFor(f.store, { environmentId: "native", threadId, runId: "child-send-run" })?.taskId, "accepted-native-task");

  const beforeRejections = calls.length;
  run.status = "interrupted";
  f.store.set(`stopped-run:${run.id}`, { threadId, stopMode: "pause", requestedAt: new Date().toISOString() });
  assert.match((await send()).result.content[0].text, /worker is paused/);
  assert.match((await f.call("t3_thread_send", { threadId, message: "Resume.", resumeRunId: run.id })).result.content[0].text, /exact resume instruction/);
  f.store.delete(`stopped-run:${run.id}`);
  worker.runtimeRequests.push({ status: "pending" } as ChatProjection["runtimeRequests"][number]);
  assert.match((await send()).result.content[0].text, /pending decision/);
  worker.runtimeRequests.pop();
  worker.runs.push(nativeRun("held-delivery", threadId, "queued", { queueHeld: true }));
  assert.match((await send()).result.content[0].text, /held or queued work/);
  worker.runs.pop();
  worker.thread.projectId = "other-project";
  assert.equal((await send()).result.isError, true);
  worker.thread.projectId = "project";
  worker.thread.settledAt = new Date().toISOString();
  assert.match((await send()).result.content[0].text, /settled or unavailable/);
  assert.equal(calls.length, beforeRejections);
  assert.deepEqual(calls, ["refusal", "unverified", "accepted"]);
  t.diagnostic(JSON.stringify({ queuedRefusalMs: queuedMs, nativeActiveEntryMs: activeEntered - activeStart,
    activeRefusalMs: activeMs, fixtureTotalMs: performance.now() - startedAt, nativeCalls: calls }));
});

test("a worker completion asks for a choice and an explicit reset choice arms the same worker", async (t) => {
  const f = fixture(t);
  f.store.set("connection", { environmentId: "native", owner: "tot" });
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("discovery", { projects: [{ id: "project", title: "Calendar", workspaceRoot: f.directory }] });
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  const botId = "tot-project-bot:calendar";
  actAs.bindThread(actAs.recipient("project:project").id, botId);
  f.store.set(`act-as-thread-project:${botId}`, "project");
  f.projections.set(botId, nativeProjection({
    thread: nativeThread(botId, { projectId: "project", creationSource: "server" }),
    runs: [
      nativeRun("bot-original", botId, "completed", { userMessageId: "project-message" }),
      nativeRun("bot-wake", botId, "running", {
        userMessageId: "wake-message", providerThreadId: "bot-provider", ordinal: 2,
      }),
    ],
    messages: [nativeMessage("wake-message", {
      delegatedCompletion: { parentRunId: "bot-original", generation: 1, taskIds: ["failed-task"] },
    })],
    providerThreads: [{ id: "bot-provider", providerSessionId: "bot-session", providerInstanceId: "fixture-provider" }] as ChatProjection["providerThreads"],
  }));
  bindActingFor(f.store, {
    environmentId: "native", threadId: botId, messageId: "project-message",
    projectId: "project", originId: "input", route: "persona", dispatch: "project-message",
  });
  const threadId = "limited-worker";
  const run = nativeRun("limited-run", threadId, "failed", {
    rootNodeId: "root",
    completedAt: new Date().toISOString(),
  });
  const resetAt = new Date(Date.now() + 60_000).toISOString();
  const worker = nativeProjection({
    thread: nativeThread(threadId, { projectId: "project", modelSelection: run.modelSelection }),
    runs: [run],
    turnItems: [{
      id: "limit", type: "error", threadId, runId: run.id, nodeId: run.rootNodeId,
      providerThreadId: null, providerTurnId: null, nativeItemRef: null, parentItemId: null,
      ordinal: 1, status: "failed", title: "Usage limit", startedAt: run.startedAt,
      completedAt: run.completedAt, updatedAt: run.completedAt!,
      failure: { class: "usage_limit", resetAt, message: "Usage limit", code: null, retryable: null },
    }],
  });
  worker.thread.lineage.parentThreadId = botId;
  worker.thread.lineage.relationshipToParent = "subagent";
  f.projections.set(threadId, worker);
  bindActingFor(f.store, {
    environmentId: "native", threadId, runId: run.id, projectId: "project",
    originId: "input", route: "child", dispatch: "project-bot-delegate:failed-task",
  });
  const commands: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    commands.push(command);
    if (command.type === "thread.metadata.update" && command.limitRecovery) {
      worker.thread.limitRecovery = {
        runId: command.limitRecovery.runId, resetAt: command.limitRecovery.resetAt,
        autoResume: true,
      };
    }
    return { sequence: commands.length };
  });
  const input = { action: "wait-for-reset", threadId, runId: run.id };
  const first = await f.invoke("tot_worker_control", input, { threadId: botId, runtimeProviderSessionId: "bot-session" });
  assert.equal(first.result.isError, true);
  assert.equal(commands.length, 0);
  const bot = f.projections.get(botId)!;
  const direct = nativeMessage("direct-choice", {
    threadId: botId, runId: "bot-wake", createdBy: "user", creationSource: "server",
    text: "resume at reset",
  });
  bot.messages.push(direct);
  bindActingFor(f.store, { environmentId: "native", threadId: botId, messageId: direct.id,
    projectId: "project", originId: "phone-choice", route: "persona", dispatch: "accepted" });
  f.store.set(`persona-request-kind:${botId}:${direct.id}`, "user");
  f.store.set(`project-conversation:${direct.id}`, true);
  const invoke = (args: Record<string, unknown>) => f.invoke("tot_worker_control", args,
    { threadId: botId, runtimeProviderSessionId: "bot-session" });
  const confirmed = await invoke({ ...input, evidence: direct.text });
  assert.equal(JSON.parse(confirmed.result.content[0].text).status, "waiting-for-reset");
  assert.equal((await controlProjectWorker(f.chat, input)).status, "waiting-for-reset");
  assert.equal(commands.length, 1);
  assert.equal(commands[0]?.type, "thread.metadata.update");
  assert.deepEqual(worker.thread.limitRecovery, { runId: run.id, resetAt, autoResume: true });
  // Choosing another model starts a continuation bound to the failed run itself.
  const modelSelection = { instanceId: "codex", model: "gpt-6.2-sol", options: [] };
  t.mock.method(f.chat, "composerCatalog", () => ({providers: [{providerInstanceId: "codex",
    canRunChildTask: true, models: [{id: modelSelection.model}]}]}) as never);
  const rpc = f.chat.rpc.request.bind(f.chat.rpc);
  const sends: any[] = [];
  t.mock.method(f.chat.rpc, "request", async (method: string, args: any) => {
    if (method !== "orchestration.sendToThread") return rpc(method as never, args as never);
    sends.push(args);
    return {threadId, runId: "continued", messageId: args.messageId, delivery: "started"};
  });
  direct.text = "use 6.2 sol";
  const switched = await invoke({action: "set-model", threadId, runId: run.id, modelSelection, evidence: direct.text});
  assert.notEqual(switched.result.isError, true, switched.result.content[0].text);
  assert.equal(sends.length, 1);
  assert.deepEqual([sends[0].threadId, sends[0].resumeRunId, sends[0].modelSelection.model],
    [threadId, run.id, modelSelection.model]);
  worker.runs.push(nativeRun("held-follow-up", threadId, "queued", { queueHeld: true }));
  await assert.rejects(controlProjectWorker(f.chat, input), /on hold/);
  assert.equal(commands.length, 1);
});

test("discard requires the same pause request or its exact selected idle owner", () => {
  const stop = { threadId: "owner", stopMode: "pause", pauseOriginId: "cleanup", pausedQueueRunIds: [] };
  const worker = { id: "owner", status: "interrupted" };
  const legacy = { ...stop, pauseOriginId: undefined };
  assert.ok(pausedForDiscard(legacy, worker, "new", "owner"));
  assert.equal(pausedForDiscard(legacy, worker, "new", "other"), false);
  assert.equal(pausedForDiscard(legacy, { ...worker, status: "running" }, "new", "owner"), false);
  assert.equal(pausedForDiscard({ ...legacy, pausedQueueRunIds: ["q"] }, worker, "new", "owner"), false);
  assert.ok(pausedForDiscard(stop, worker, "cleanup"));
  assert.equal(pausedForDiscard(stop, worker, "other"), false);
  assert.equal(pausedForDiscard(stop, { ...worker, activeRunId: "new" }, "cleanup"), false);
  assert.equal(pausedForDiscard(stop, { ...worker, pendingRuntimeRequest: {} }, "cleanup"), false);
  assert.equal(pausedForDiscard({ ...stop, pausedQueueRunIds: ["queued"] }, worker, "cleanup"), false);
  assert.equal(pausedForDiscard(stop, { ...worker, id: "another" }, "cleanup"), false);
});

test("Send now only promotes the selected queue entry into the verified live worker run", async (t) => {
  const f = fixture(t);
  const threadId = "worker";
  const environmentId = "native";
  const active = nativeRun("active", threadId, "running", {
    providerThreadId: "provider-thread", activeAttemptId: "attempt", rootNodeId: "root",
  });
  const queued = nativeRun("queued", threadId, "queued", { ordinal: 2, startedAt: null });
  const turns = { supportsActiveSteering: true, activeSteeringInterruptsTools: false };
  const view = nativeProjection({
    thread: nativeThread(threadId),
    runs: [active, queued],
    messages: [nativeMessage(queued.userMessageId!, {
      threadId, runId: queued.id, createdBy: "agent", creationSource: "mcp", text: "Extend review to implementation.",
    })],
    providerThreads: [nativeProviderThread("provider-thread", { providerSessionId: "session" })],
    providerSessions: [{ id: "session", capabilities: { turns } }] as ChatProjection["providerSessions"],
    providerTurns: [{ runAttemptId: "attempt", nodeId: "root", status: "running" }] as ChatProjection["providerTurns"],
  });
  f.projections.set(threadId, view);
  bindActingFor(f.store, {
    environmentId, threadId, runId: active.id, projectId: "project",
    originId: "input", route: "worker", dispatch: "accepted",
  });
  const handle = (input: Record<string, unknown>) => controlProjectWorker(
    f.chat, { threadId, environmentId, ...input }, undefined, undefined, undefined, { deviceId: null },
  );
  const commands: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => { commands.push(command); });
  const request = { action: "send-queued-now", runId: queued.id, targetRunId: active.id };
  const first = await handle({ action: "read" });
  assert.ok("queue" in first && Array.isArray(first.queue));
  assert.equal(first.queue[0]?.sendNowTargetRunId, active.id);
  await assert.rejects(handle({ ...request, targetRunId: "stale" }), /active run changed/);
  turns.activeSteeringInterruptsTools = true;
  await assert.rejects(handle(request), /without interrupting/);
  turns.activeSteeringInterruptsTools = false;
  queued.queueHeld = true;
  await assert.rejects(handle(request), /hold or decision/);
  queued.queueHeld = false;
  assert.equal(commands.length, 0);
  assert.equal((await handle(request)).status, "confirmed");
  assert.equal((await handle(request)).status, "confirmed");
  assert.deepEqual(commands, Array.from({ length: 2 }, () => ({
    type: "queued-message.promote-to-steer", commandId: commands[0]?.commandId, threadId,
    queuedRunId: queued.id, targetRunId: active.id, expectedMessageId: queued.userMessageId,
  })));
});

test("native owner retires an exact pause and cancels only an exact queued message", async (t) => {
  const f = fixture(t);
  const threadId = "worker";
  const environmentId = "native";
  const paused = nativeRun("current", threadId, "interrupted", { ordinal: 4 });
  const queued = nativeRun("selected", threadId, "queued", { ordinal: 6, queueHeld: true, startedAt: null });
  const other = nativeRun("other-held", threadId, "queued", { ordinal: 7, queueHeld: true });
  const worker = nativeProjection({
    thread: nativeThread(threadId, { projectId: "project" }),
    runs: [paused, queued, other],
    messages: [nativeMessage(queued.userMessageId!, { threadId, runId: queued.id })],
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, {
    environmentId, threadId, runId: paused.id, projectId: "project",
    originId: "input", route: "worker", dispatch: "accepted",
  });
  f.store.set(`stopped-run:${paused.id}`, { threadId, stopMode: "pause" });
  const saved = { environmentId, threadId, runId: paused.id, status: "interrupted" };
  f.store.set("paused-agents", [saved, { ...saved, environmentId: "another-environment" }]);
  const commands: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    commands.push(command);
    if (command.type === "queued-run.cancel" && command.runId === queued.id) {
      queued.status = "cancelled";
      throw new Error("The acceptance response timed out.");
    }
    throw new Error("Unexpected command");
  });
  const target = { environmentId, threadId };
  await assert.rejects(controlProjectWorker(f.chat,
    { ...target, action: "stop", runId: queued.id }), /no longer the worker’s paused run/);
  await assert.rejects(controlProjectWorker(f.chat, {
    ...target, action: "cancel-queued", runId: paused.id,
  }), /no longer queued/);
  await assert.rejects(controlProjectWorker(f.chat, {
    ...target, action: "cancel-queued", runId: other.id,
  }), /not an independently cancellable queued message/);
  await assert.rejects(controlProjectWorker(f.chat, {
    ...target, environmentId: "another-environment", action: "cancel-queued", runId: queued.id,
  }), /current Tot host/);
  await assert.rejects(controlProjectWorker(f.chat, {
    ...target, action: "cancel-queued", runId: queued.id,
  }, undefined, "project-bot"), /supported worker action/);
  assert.equal(commands.length, 0);

  assert.equal((await controlProjectWorker(f.chat, {
    ...target, action: "cancel-queued", runId: queued.id,
  })).status, "confirmed");
  assert.equal(commands.length, 1);
  assert.deepEqual(commands[0], {
    type: "queued-run.cancel",
    commandId: commands[0]?.commandId,
    threadId,
    runId: queued.id,
    expectedMessageId: queued.userMessageId,
  });
  assert.equal(other.status, "queued");
  assert.equal(other.queueHeld, true);
  assert.equal((await controlProjectWorker(f.chat, {
    ...target, action: "read",
  })).status, "paused");
  assert.equal((await controlProjectWorker(f.chat, {
    ...target, action: "stop", runId: paused.id,
  })).status, "confirmed");
  assert.equal((await controlProjectWorker(f.chat, {
    ...target, action: "read",
  })).status, "interrupted");
  rememberStoppedAgent(f.store, saved, "pause");
  assert.deepEqual(f.store.get("paused-agents"), [{ ...saved, environmentId: "another-environment" }]);
  assert.equal(commands.length, 1, "stopping an already-paused run must not restart, re-interrupt or release others");
});

test("exact queue cancellation trusts a committed receipt even when bounded history drops the run", async (t) => {
  const f = fixture(t);
  const threadId = "worker";
  const environmentId = "native";
  const finished = nativeRun("finished", threadId, "completed");
  const held = nativeRun("held", threadId, "queued", { ordinal: 2, queueHeld: true });
  const neighbor = nativeRun("neighbor", threadId, "queued", { ordinal: 3 });
  const worker = nativeProjection({
    thread: nativeThread(threadId, { projectId: "project" }),
    runs: [finished, held, neighbor],
    messages: [nativeMessage(held.userMessageId!, { threadId, runId: held.id })],
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, {
    environmentId, threadId, runId: finished.id, projectId: "project",
    originId: "input", route: "worker", dispatch: "accepted",
  });
  const commands: ChatCommand[] = [];
  const target = { action: "cancel-queued", environmentId, threadId, runId: held.id };
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    commands.push(command);
    if (commands.length === 1) throw new Error("The connection dropped.");
    worker.runs = [finished, neighbor];
    return { sequence: 42 };
  });

  await assert.rejects(controlProjectWorker(f.chat, target), /Cancellation could not be confirmed/);
  assert.deepEqual(worker.runs, [finished, held, neighbor]);
  assert.deepEqual(await controlProjectWorker(f.chat, target), {
    environmentId, threadId, runId: held.id, status: "confirmed",
  });
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[0], commands[1]);
  const view = await controlProjectWorker(f.chat, { action: "read", threadId });
  assert.ok("queue" in view && Array.isArray(view.queue));
  assert.equal(view.queue.map((entry) => entry.runId).join(), neighbor.id);
});

test("an exact settled cancellation is inspectable but cannot be resumed", async (t) => {
  const { f, sender, post, source, claims, steer, delivery } = contextualAssignmentFixture(t);
  f.store.put("work", { ...f.store.all("work", "id=?", "input")[0]!, request: "yeah" });
  const relayed = await delivery.send(
    sender.id, "Resume the release worker to finish the publication record only.", "release-approval",
    "input", [], { fromTot: true, workerControlEvidence: "yeah", workerBriefEvidence: "yeah" },
  );
  assert.equal(relayed.delivered, true);
  steer();
  await post("other-task", "The send button is slow.");
  const threadId = "cancelled-release";
  const runId = "cancelled-release-run";
  f.projections.set(threadId, nativeProjection({
    thread: nativeThread(threadId, {
      projectId: "sender", settledAt: "2026-01-01T00:00:00.000Z",
      lineage: { parentThreadId: source.thread.id, rootThreadId: source.thread.id, relationshipToParent: "subagent" },
    }),
    runs: [nativeRun(runId, threadId, "cancelled")],
  }));
  bindActingFor(f.store, {
    environmentId: "native", threadId, runId, projectId: "sender", originId: "release",
    route: "child", dispatch: "accepted",
  });
  const read = await f.invoke("tot_worker_control", { action: "read", threadId, runId }, claims);
  assert.equal(read.result.structuredContent?.status, "cancelled", read.result.content[0].text);
  assert.equal(read.result.structuredContent?.supportsExactControl, false);
  const resume = await f.invoke("tot_worker_control", { action: "resume", threadId, runId, evidence: "yeah" }, claims);
  assert.match(resume.result.content[0].text, /cancelled and settled.*cannot be resumed/);
  assert.deepEqual(f.nativeCalls, []);
  const missing = await f.invoke("tot_worker_control", { action: "read", threadId, runId: "other" }, claims);
  assert.equal(missing.result.isError, true);
});

for (const status of ["completed", "interrupted"] as const)
test(`signed worker continuation keeps its exact same-run instruction when the worker run is ${status}`, async (t) => {
  const { f, post, source, claims, steer } = contextualAssignmentFixture(t);
  const approval = await post("resume-approval", "Yeah, don't stop working. Fix the conflicts and keep working until it is done.");
  const threadId = "long-history-worker";
  const runId = "worker-ordinal-7";
  const runs = Array.from({ length: 7 }, (_, index) => nativeRun(
    index === 6 ? runId : `old-${index + 1}`, threadId, index === 6 ? status : "completed",
    { ordinal: index + 1 },
  ));
  const held = nativeRun("held-with-pause", threadId, "queued", { ordinal: 8, queueHeld: true });
  const neighbor = nativeRun("unrelated-held", threadId, "queued", { ordinal: 9, queueHeld: true });
  const worker = nativeProjection({
    thread: nativeThread(threadId, {
      projectId: "sender",
      lineage: { parentThreadId: source.thread.id, rootThreadId: source.thread.id, relationshipToParent: "subagent" },
    }),
    runs: status === "interrupted" ? [...runs, held, neighbor] : runs,
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, {
    environmentId: "native", threadId, runId, projectId: "sender", originId: "history",
    route: "child", dispatch: "accepted",
  });
  const pause = { threadId, stopMode: "pause" as const, pausedQueueRunIds: [held.id] };
  if (status === "interrupted") f.store.set(`stopped-run:${runId}`, pause);
  const rpc = f.chat.rpc.request.bind(f.chat.rpc);
  const sends: Record<string, unknown>[] = [];
  t.mock.method(f.chat.rpc, "request", async (method: string, input: Record<string, unknown>) => {
    if (method !== "orchestration.sendToThread") return rpc(method as never, input as never);
    sends.push(input);
    return { threadId, messageId: input.messageId, runId: "continued-history", delivery: "started" };
  });
  const call = async (args: Record<string, unknown>) =>
    (await f.invoke("tot_worker_control", { threadId, runId, ...args }, claims)).result;
  const continueWork = (args?: Record<string, unknown>) => call({
    action: status === "completed" ? "follow-up" : "resume",
    evidence: approval.text, message: "Resolve the conflicts and verify the worker history.",
    clientRequestId: "continue-history", ...args,
  });
  assert.equal((await call({ action: "read" })).structuredContent?.status, status === "completed" ? "completed" : "paused");
  steer();
  const later = await post("unrelated-mobile", "Yeah, for mobile we want live streams as well.");
  assert.equal(later.runId, approval.runId);
  if (status === "completed")
    assert.match((await continueWork({ action: "resume" })).content[0].text, /This run completed. Use follow-up/);

  assert.match((await continueWork({ evidence: "words the user never sent" })).content[0].text, /exact instruction/);
  assert.match((await continueWork({ evidence: "Fix the conflicts" })).content[0].text, /exact instruction/);
  assert.equal((await continueWork({ runId: runs[5]!.id })).isError, true);
  assert.equal((await continueWork({ modelSelection: { instanceId: "other", model: "other" } })).isError, true);
  const laterText = later.text;
  later.text = "Wait. Keep the history worker paused.";
  assert.match((await continueWork()).content[0].text, /exact instruction/);
  later.text = laterText;
  approval.createdBy = "agent";
  assert.match((await continueWork()).content[0].text, /exact instruction/);
  approval.createdBy = "user";
  f.store.set("stop:resume-approval", true);
  assert.match((await continueWork()).content[0].text, /exact instruction/);
  f.store.delete("stop:resume-approval");
  f.store.set(`stopped-run:${runId}`, { ...pause, stopMode: "stop" });
  assert.equal((await continueWork()).isError, true);
  if (status === "interrupted") f.store.set(`stopped-run:${runId}`, pause);
  else f.store.delete(`stopped-run:${runId}`);
  worker.runtimeRequests.push({ kind: "command", status: "pending" } as ChatProjection["runtimeRequests"][number]);
  assert.match((await continueWork()).content[0].text, /pending decision/);
  worker.runtimeRequests.pop();
  f.store.set("ordered-work", { items: [{ workId: "history", gate: "check", title: "On hold" }] });
  assert.match((await continueWork()).content[0].text, /request is still on hold/);
  f.store.delete("ordered-work");
  assert.equal(sends.length, 0);
  const response = await continueWork();
  assert.equal(response.structuredContent?.runId, "continued-history", response.content?.[0]?.text);
  assert.deepEqual(sends.map(({ threadId, resumeRunId, resumeQueuedRunIds, text }) =>
    ({ threadId, resumeRunId, resumeQueuedRunIds, text })), [
      status === "completed"
        ? { threadId, resumeRunId: undefined, resumeQueuedRunIds: undefined, text: "Resolve the conflicts and verify the worker history." }
        : { threadId, resumeRunId: runId, resumeQueuedRunIds: [held.id],
            text: "Resume the remaining work from the paused run in this checkout. Keep existing changes and the original scope.\n\nResolve the conflicts and verify the worker history." },
  ]);
});

test("project bot keeps a failed worker model change across an unrelated question", async (t) => {
  const { f, post, source, claims, steer } = contextualAssignmentFixture(t);
  const approval = await post("model-request", "use astra 6.3 on high");
  const threadId = "failed-worker";
  const runId = "worker-1";
  const worker = nativeProjection({
    thread: nativeThread(threadId, {
      projectId: "sender",
      lineage: { parentThreadId: source.thread.id, rootThreadId: source.thread.id, relationshipToParent: "subagent" },
    }),
    runs: [nativeRun(runId, threadId, "failed")],
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, {
    environmentId: "native", threadId, runId, projectId: "sender", originId: "history",
    route: "child", dispatch: "accepted",
  });
  const modelSelection = { instanceId: "codex", model: "gpt-6.3-astra", options: { reasoningEffort: "high" } };
  t.mock.method(f.chat, "composerCatalog", () => ({ providers: [{ providerInstanceId: "codex", canRunChildTask: true,
    models: [{ id: modelSelection.model, options: [{ id: "reasoningEffort", type: "select", label: "Reasoning",
      options: [{ id: "low" }, { id: "high" }] }] }] }] }) as never);
  const command = f.chat.command.bind(f.chat);
  t.mock.method(f.chat, "command", async (input: ChatCommand) => {
    if (input.type !== "thread.model-selection.set") return command(input);
    worker.thread.modelSelection = input.modelSelection;
    return { sequence: 2 };
  });
  const rpc = f.chat.rpc.request.bind(f.chat.rpc);
  const sends: Record<string, unknown>[] = [];
  t.mock.method(f.chat.rpc, "request", async (method: string, input: Record<string, unknown>) => {
    if (method !== "orchestration.sendToThread") return rpc(method as never, input as never);
    sends.push(input);
    return { threadId, messageId: input.messageId, runId: "continued", delivery: "started" };
  });
  const call = async (args: Record<string, unknown>) =>
    (await f.invoke("tot_worker_control", { threadId, runId, ...args }, claims)).result;
  await call({ action: "read" });
  const saved = await call({ action: "set-model", modelSelection, evidence: approval.text });
  assert.equal(saved.structuredContent?.nextAction, "follow-up", saved.content[0].text);
  steer();
  const later = await post("question", "whats the tailnet link?");
  const retry = { action: "follow-up", clientRequestId: "retry", message: "Continue the assignment.", modelSelection, evidence: approval.text };
  assert.equal((await call({ ...retry, modelSelection: { ...modelSelection, options: { reasoningEffort: "low" } } })).isError, true);
  const text = later.text;
  later.text = "Wait, stop working.";
  assert.equal((await call(retry)).isError, true);
  later.text = text;
  assert.equal(sends.length, 0);
  const result = await call(retry);
  assert.equal(result.structuredContent?.runId, "continued", result.content[0].text);
  assert.equal(sends.length, 1);
});

test("worker delete preserves held work and retries only after a confirmed native rejection", async (t) => {
  const f = fixture(t);
  const threadId = "pending-worker";
  const run = nativeRun("worker-done", threadId, "completed");
  const held = nativeRun("worker-held", threadId, "queued", { queueHeld: true });
  const projection = nativeProjection({
    thread: nativeThread(threadId, {
      projectId: "project",
      lineage: { parentThreadId: "tot-project-bot:fixture", rootThreadId: "tot-project-bot:fixture", relationshipToParent: "subagent" },
    }),
    runs: [run, held],
  });
  const attempts: string[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    assert.fail(`Delete must never send ${command.type} through the interrupt path`);
  });
  t.mock.method(f.chat.rpc, "request", async (method: string, command: ChatCommand) => {
    if (method === "orchestration.getThreadProjection") return projection;
    assert.equal(method, "orchestration.dispatchCommand");
    assert.equal(command.type, "thread.delete");
    if (command.type !== "thread.delete") assert.fail("Expected delete");
    attempts.push(command.commandId);
    if (attempts.length === 1) {
      projection.runs[1]!.status = "queued";
      throw Object.assign(new Error("Worker deletion blocked. The worker changed."), { publicTag: "OrchestrationV2DispatchCommandError", rejectedBeforeCommit: true });
    }
    if (attempts.length === 2) throw new Error("Lost response");
    projection.thread.deletedAt = "2026-01-01T00:00:00.000Z";
    return { sequence: 3 };
  });
  const dismiss = () => dismissProjectWorker(f.chat, { threadId });
  await assert.rejects(dismiss, /held messages.*queued-message controls/i);
  assert.deepEqual(attempts, []);
  assert.equal(f.store.get(`stopped-run:${held.id}`), null);
  assert.equal(f.store.get(`closed-worker:native:${threadId}`), null);

  held.status = "completed";
  await assert.rejects(dismiss, /held messages.*queued-message controls/i);
  assert.equal(attempts.length, 1);
  held.status = "completed";
  await assert.rejects(dismiss, /deletion is unconfirmed/i);
  assert.equal(f.store.get(`closed-worker:native:${threadId}`), null);
  assert.equal((await dismiss()).ok, true);
  assert.equal((await dismiss()).ok, true);
  assert.equal(attempts.length, 3);
  assert.notEqual(attempts[0], attempts[1]);
  assert.equal(attempts[1], attempts[2]);
  assert.ok(f.store.get(`closed-worker:native:${threadId}`));
});

test("desktop resume waits for a shared checkout and continues the paused child once as the user", async (t) => {
  const { f, source } = contextualAssignmentFixture(t);
  const threadId = "paused-child";
  const runId = "interrupted-run";
  const thread = nativeThread(threadId, { projectId: "sender",
    lineage: { parentThreadId: source.thread.id, rootThreadId: source.thread.id, relationshipToParent: "subagent" } });
  f.projections.set(threadId, nativeProjection({ thread, runs: [nativeRun(runId, threadId, "interrupted")] }));
  bindActingFor(f.store, {
    environmentId: "native", threadId, runId, projectId: "sender", originId: "history",
    route: "child", dispatch: "accepted",
  });
  f.store.set(`stopped-run:${runId}`, { threadId, stopMode: "pause", pausedQueueRunIds: [] });
  let shared = true;
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({
    projects: [{ id: "sender", workspaceRoot: process.cwd() }],
    threads: [{ ...thread, id: "writer", activeRunId: "running", worktreePath: shared ? null : process.cwd() + "/src" }],
  }));
  const rpc = f.chat.rpc.request.bind(f.chat.rpc);
  const sends: Record<string, unknown>[] = [];
  t.mock.method(f.chat.rpc, "request", async (method: string, input: Record<string, unknown>) => {
    if (method !== "orchestration.sendToThread") return rpc(method as never, input as never);
    sends.push(input);
    return { threadId, messageId: input.messageId, runId: "continued", delivery: "started" };
  });
  const resume = () => controlProjectWorker(f.chat, { action: "resume", environmentId: "native", threadId, runId },
    undefined, undefined, undefined, { deviceId: null });
  assert.equal((await resume()).status, "waiting-for-checkout");
  assert.equal(sends.length, 0);
  shared = false;
  await resume();
  await resume();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].resumeRunId, runId);
  assert.equal(sends[0].senderThreadId, undefined);
  assert.match(String(sends[0].commandId), /^tot-user-resume:/);
});

test("native worker controls pause, save Sol and resume the same thread without a project connection", async (t) => {
  const f = fixture(t);
  const threadId = "worker";
  const terra = { instanceId: "codex", model: "gpt-6.1-terra", options: [] };
  const first = nativeRun("worker-run", threadId, "running", { modelSelection: terra });
  const alternate = { instanceId: "claude", model: "opus", options: [] };
  const sol = { instanceId: "codex", model: "gpt-6.2-sol", options: [{ id: "effort", value: "xhigh" }] };
  const worker = nativeProjection({
    thread: nativeThread(threadId, { projectId: "project", modelSelection: terra }),
    runs: [first,
      nativeRun("queued-by-pause", threadId, "queued"),
      nativeRun("held-before-pause", threadId, "queued", { queueHeld: true }),
    ],
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, {
    environmentId: "native", threadId, runId: first.id, projectId: "project",
    originId: "input", route: "worker", dispatch: "accepted",
  });
  t.mock.method(f.chat, "composerCatalog", () => ({
    providers: [{
      providerInstanceId: "codex", canRunChildTask: true,
      models: [{ id: terra.model, options: [{
        id: "effort", label: "Reasoning effort", type: "select", options: [{ id: "high", label: "High" }],
      }] }, { id: sol.model, options: [{
        id: "effort", label: "Reasoning effort", type: "select", options: [{ id: "xhigh", label: "Extra high" }],
      }] }],
    }, { providerInstanceId: alternate.instanceId, canRunChildTask: true, models: [{ id: alternate.model }] }],
  }));
  const commands: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    commands.push(command);
    if (command.type === "run.interrupt") {
      assert.equal(command.runId, first.id);
      assert.equal(command.holdQueue, true);
      first.status = "interrupted";
    }
    if (command.type === "thread.model-selection.set")
      worker.thread.modelSelection = command.modelSelection;
    return { sequence: commands.length };
  });
  const request = f.chat.rpc.request.bind(f.chat.rpc);
  let sentFollowups = 0;
  t.mock.method(f.chat.rpc, "request", async (method: string, input: any) => {
    if (method !== "orchestration.sendToThread") return request(method as never, input as never);
    assert.equal(input.threadId, threadId);
    if (!input.resumeRunId) {
      assert.equal(input.mode, "restart");
      assert.equal(input.targetRunId, first.id);
      if (input.text === "Apply the current reference.") {
        sentFollowups++;
        assert.deepEqual(input.modelSelection, sol);
      } else {
        assert.deepEqual(input.modelSelection, alternate);
      }
      return { threadId, messageId: input.messageId, runId: "handed-off", delivery: "restarted", status: "running" };
    }
    assert.equal(input.resumeRunId, first.id);
    assert.deepEqual(input.resumeQueuedRunIds, ["queued-by-pause"]);
    assert.match(input.text, /Apply the reference/);
    assert.deepEqual(worker.thread.modelSelection, sol);
    return { threadId, messageId: input.messageId, runId: "resumed", delivery: "started", status: "running" };
  });
  const run = { threadId, runId: first.id };
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({
    threads: [
      { ...worker.thread, activeRunId: first.id, status: "running" },
      { ...worker.thread, id: "unrelated", activeRunId: "other", status: "running" },
    ],
  }));
  const list = await f.invoke("tot_worker_control", { action: "list" });
  assert.deepEqual(JSON.parse(list.result.content[0].text).workers, [{
    threadId, runId: first.id, title: worker.thread.title, projectId: "project",
    status: "running", modelSelection: terra,
  }]);
  await assert.rejects(controlProjectWorker(f.chat, { ...run, action: "pause", runId: "stale" }), /moved to another run/);
  await assert.rejects(controlProjectWorker(f.chat, { ...run, action: "follow-up", message: "Continue", clientRequestId: "held" }), /held messages/);
  worker.runs[2]!.queueHeld = false;
  const followUp = {
    ...run, action: "follow-up", message: "Apply the current reference.",
    modelSelection: sol, clientRequestId: "sol-follow-up", evidence: "Ask Grok to research this",
  };
  const accepted = await f.invoke("tot_worker_control", followUp);
  assert.equal(JSON.parse(accepted.result.content[0].text).delivery, "restarted");
  await f.invoke("tot_worker_control", followUp);
  assert.equal(sentFollowups, 1);
  const handoff = await controlProjectWorker(f.chat, {
    ...run, action: "follow-up", mode: "restart", modelSelection: alternate,
    message: "Continue the review.", clientRequestId: "provider-handoff",
  });
  assert.equal("delivery" in handoff && handoff.delivery, "restarted");
  assert.equal(actingFor(f.store, { environmentId: "native", threadId, runId: "handed-off" })?.originId, "input");
  const modelOnly = await controlProjectWorker(f.chat, {
    ...run, action: "set-model", modelSelection: alternate,
  });
  assert.equal("delivery" in modelOnly && modelOnly.delivery, "restarted");
  worker.runs[2]!.queueHeld = true;
  assert.equal((await controlProjectWorker(f.chat, { ...run, action: "pause" })).status, "paused");
  await controlProjectWorker(f.chat, { ...run, action: "set-model", modelSelection: sol });
  const resumed = await controlProjectWorker(f.chat, { ...run, action: "resume", message: "Apply the reference." });
  assert.ok("runId" in resumed);
  assert.equal(resumed.runId, "resumed");
  assert.equal(actingFor(f.store, { environmentId: "native", threadId, runId: "resumed" })?.originId, "input");
  assert.deepEqual(commands.map((command) => [command.type, command.threadId]), [
    ["run.interrupt", threadId], ["thread.model-selection.set", threadId],
  ]);
});

test("missing worktree recovery requires the user and preserves worker holds and the selected binding", async (t) => {
  const f = fixture(t);
  const threadId = "missing-worktree-worker";
  const worktreePath = "/managed/project/chosen";
  const branch = "chosen";
  const run = nativeRun("missing-worktree-run", threadId, "failed", { rootNodeId: "root" });
  const worker = nativeProjection({
    thread: nativeThread(threadId, { projectId: "project", worktreePath, branch }),
    runs: [run],
    turnItems: [{
      id: "missing-worktree-error", type: "error", threadId, runId: run.id,
      nodeId: run.rootNodeId, status: "failed", ordinal: 1, updatedAt: run.requestedAt,
      failure: { class: "provider_error", code: "t3_workspace_missing",
        message: `Worktree folder is missing: ${worktreePath}`, retryable: null },
    } as ChatProjection["turnItems"][number]],
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, { environmentId: "native", threadId, runId: run.id,
    projectId: "project", originId: "input", route: "worker", dispatch: "accepted" });
  const commands: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => { commands.push(command); });
  const request = { action: "recover-worktree", environmentId: "native", threadId, runId: run.id, worktreePath };
  const fromClient = (input = request) =>
    controlProjectWorker(f.chat, input, undefined, undefined, undefined, { deviceId: null });
  await assert.rejects(controlProjectWorker(f.chat, request), /from the worker thread/);
  await assert.rejects(fromClient({ ...request, worktreePath: "/different" }), /no longer has/);
  await assert.rejects(fromClient({ ...request, environmentId: "other" }), /current Tot host/);
  f.store.set("stop:input", true);
  await assert.rejects(fromClient(), /no longer has/);
  f.store.delete("stop:input");
  worker.runs.push(nativeRun("held-message", threadId, "queued", { queueHeld: true }));
  await assert.rejects(fromClient(), /no longer has/);
  worker.runs.pop();
  assert.equal(commands.length, 0);

  assert.equal((await fromClient()).status, "confirmed");
  assert.equal(commands.length, 1);
  const [command] = commands;
  assert.deepEqual({ ...command, commandId: undefined }, {
    type: "thread.metadata.update", commandId: undefined, threadId,
    recoverMissingWorktreeRunId: run.id, expectedWorktreePath: worktreePath, expectedBranch: branch,
    worktreePath: null, branch: null,
  });
});

test("clients cannot send worker messages, attachments, or instructions disguised as resume", async (t) => {
  const f = fixture(t);
  const threadId = "read-only-worker";
  const runId = "worker-run";
  const client = { deviceId: "device" };
  const send = (input: Record<string, unknown>) =>
    controlProjectWorker(f.chat, { environmentId: "native", threadId, ...input },
      undefined, undefined, undefined, client);
  const rpc = t.mock.method(f.chat.rpc, "request", async () => { throw new Error("No client mutation should reach the runner."); });
  for (const input of [
    { action: "follow-up", message: "Check mobile too." },
    { action: "follow-up", runId, photos: ["pick"] },
    { action: "resume", runId, message: "Do more work." },
  ]) await assert.rejects(send(input), /Worker conversations are read-only/);
  assert.equal(rpc.mock.callCount(), 0);
});

test("settling a paused worker preserves its transcript and refuses queued or newer work", async (t) => {
  const f = fixture(t);
  const environmentId = "native";
  const threadId = "settle-paused-worker";
  const paused = nativeRun("paused-run", threadId, "interrupted");
  const queued = nativeRun("held-run", threadId, "queued", { queueHeld: true });
  const message = nativeMessage("original-message", { threadId, runId: paused.id });
  const worker = nativeProjection({
    thread: nativeThread(threadId, { projectId: "project" }),
    runs: [paused, queued], messages: [message],
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, { environmentId, threadId, runId: paused.id, projectId: "project",
    originId: "input", route: "worker", dispatch: "accepted" });
  f.store.set(`stopped-run:${paused.id}`, { threadId, stopMode: "pause" });
  const saved = { environmentId, threadId, runId: paused.id, status: "interrupted" };
  const unrelated = { ...saved, environmentId: "another-environment" };
  f.store.set("paused-agents", [saved, unrelated]);
  const commands: ChatCommand[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    commands.push(command);
    if (command.type === "thread.auto-settle") worker.thread.settledAt = command.settledAt;
  });
  const settle = (runId = paused.id) =>
    controlProjectWorker(f.chat, { action: "settle", environmentId, threadId, runId },
      undefined, undefined, undefined, { deviceId: "device" });
  await assert.rejects(settle(), /queued messages/);
  queued.status = "cancelled";
  await assert.rejects(settle("stale-run"), /worker changed/i);
  assert.equal(commands.length, 0);
  assert.equal((await settle()).status, "confirmed");
  assert.equal((await settle()).status, "confirmed");
  assert.deepEqual(commands.map((x) => x.type), ["thread.auto-settle"]);
  assert.equal(worker.messages[0]?.id, message.id);
  assert.equal(worker.runs[0]?.status, "interrupted");
  assert.deepEqual(f.store.get("paused-agents"), [unrelated]);
});

test("an effort change confirms the pause before saving and resuming the same worker", async (t) => {
  const f = fixture(t);
  const threadId = "effort-worker";
  const low = { instanceId: "codex", model: "sol", options: [{ id: "reasoningEffort", value: "low" }] };
  const high = { ...low, options: [{ id: "reasoningEffort", value: "high" }] };
  const first = nativeRun("low-run", threadId, "running", { modelSelection: low });
  const worker = nativeProjection({
    thread: nativeThread(threadId, { projectId: "project", modelSelection: low }),
    runs: [first, nativeRun("queued", threadId, "queued"), nativeRun("held", threadId, "queued", { queueHeld: true })],
  });
  f.projections.set(threadId, worker);
  bindActingFor(f.store, { environmentId: "native", threadId, runId: first.id, projectId: "project", originId: "input", route: "worker", dispatch: "accepted" });
  t.mock.method(f.chat, "composerCatalog", () => ({
    providers: [{ providerInstanceId: "codex", canRunChildTask: true, models: [
      { id: "sol", options: [{ id: "reasoningEffort", label: "Reasoning", type: "select", options: [{ id: "high", label: "High" }] }] },
    ] }],
  }));
  const steps: string[] = [];
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    steps.push(command.type);
    if (command.type === "run.interrupt") assert.equal(command.holdQueue, true);
    if (command.type === "thread.model-selection.set") {
      assert.equal(first.status, "interrupted");
      assert.deepEqual(command.modelSelection, high);
      worker.thread.modelSelection = command.modelSelection;
    }
    return { sequence: steps.length };
  });
  const request = f.chat.rpc.request.bind(f.chat.rpc);
  t.mock.method(f.chat.rpc, "request", async (method: string, input: any, options: any) => {
    if (method === "orchestration.subscribeThread") {
      steps.push("pause-confirmed");
      assert.equal(input.threadId, threadId);
      first.status = "interrupted";
      options.onItem({ kind: "event", event: { type: "run.updated", payload: first } });
      return;
    }
    if (method !== "orchestration.sendToThread") return request(method as never, input as never);
    steps.push("resume");
    assert.equal(input.threadId, threadId);
    assert.equal(input.resumeRunId, first.id);
    assert.deepEqual(input.resumeQueuedRunIds, ["queued"]);
    assert.deepEqual(worker.thread.modelSelection, high);
    assert.deepEqual(input.modelSelection, high);
    assert.match(input.text, /Check the coupon scope/);
    return { threadId, messageId: input.messageId, runId: "high-run", delivery: "started", status: "running" };
  });
  const input = {
    threadId, runId: first.id, action: "follow-up", mode: "restart", modelSelection: high,
    message: "Check the coupon scope.", clientRequestId: "high-effort",
  };
  const result = await controlProjectWorker(f.chat, input);
  assert.equal("runId" in result && result.runId, "high-run");
  assert.deepEqual(await controlProjectWorker(f.chat, input), result);
  assert.deepEqual(steps, ["run.interrupt", "pause-confirmed", "thread.model-selection.set", "resume"]);
  assert.equal(actingFor(f.store, { environmentId: "native", threadId, runId: "high-run" })?.originId, "input");
});

test("shared connections use the exact main conversation gateway and preserve native tools", async (t) => {
  const f = fixture(t);
  let driver = "codex",
    enabled = true;
  const calls: ConnectionIdentity[] = [];
  f.parent.providerThreads[0]!.driver = driver;
  t.mock.method(
    f.chat.rpc,
    "config",
    async () =>
      ({
        providers: [{ instanceId: "fixture-provider", driver, enabled, installed: true }],
      }) as never,
  );
  f.chat.appConnections = {
    tools: (identity: ConnectionIdentity) =>
      identity.threadId === "thread"
        ? [{ name: "app_fixture_lookup", inputSchema: { type: "object" } }]
        : [],
    call: async (
      identity: ConnectionIdentity,
      _name: string,
      _args: unknown,
      guard: () => void | Promise<void>,
    ) => {
      await guard();
      calls.push(identity);
      return { content: [{ type: "text", text: "shared result" }] };
    },
  } as unknown as AppConnections;
  const tools = (await f.invoke()).result.tools.map((tool: { name: string }) => tool.name);
  assert.ok(tools.includes("app_fixture_lookup"));
  assert.ok(tools.includes("delegate_task"));
  assert.ok(tools.includes("tot_worker_thread_launch"));
  assert.equal((await f.invoke("app_fixture_lookup")).result.content[0].text, "shared result");
  assert.deepEqual(calls, [
    { environmentId: "native", threadId: "thread", providerInstanceId: "fixture-provider" },
  ]);
  for (const supported of [
    "claudeAgent",
    "opencode",
    "cursor",
    "pi",
    "muse",
    "grok",
    "antigravity",
    "acpRegistry",
  ]) {
    driver = supported;
    f.parent.providerThreads[0]!.driver = driver;
    assert.ok(
      (await f.invoke()).result.tools.some(
        (tool: { name: string }) => tool.name === "app_fixture_lookup",
      ),
      supported,
    );
    assert.equal(
      (await f.invoke("app_fixture_lookup")).result.content[0].text,
      "shared result",
      supported,
    );
  }
  enabled = false;
  assert.ok(
    !(await f.invoke()).result.tools.some(
      (tool: { name: string }) => tool.name === "app_fixture_lookup",
    ),
  );
  assert.equal((await f.invoke("app_fixture_lookup")).result.isError, true);
  enabled = true;
  driver = "unknown";
  f.parent.providerThreads[0]!.driver = driver;
  assert.ok(
    !(await f.invoke()).result.tools.some(
      (tool: { name: string }) => tool.name === "app_fixture_lookup",
    ),
  );
  assert.equal((await f.invoke("app_fixture_lookup")).result.isError, true);
  assert.equal(
    (await f.invoke("app_fixture_lookup", {}, { runtimeProviderSessionId: "old-session" })).result
      .isError,
    true,
  );
  assert.equal(calls.length, 9);
});

test("Tot owns the full native catalog and delegates exact provider/model/options without a project connection", async (t) => {
  const f = fixture(t);
  const list = await f.invoke();
  assert.ok(list.result.tools.some((tool: { name: string }) => tool.name === "delegate_task"));
  assert.ok(!list.result.tools.some((tool: { name: string }) => tool.name === "tot_specialists"));
  assert.ok(
    list.result.tools.some((tool: { name: string }) => tool.name === "tot_worker_thread_launch"),
  );
  const args = {
    task: "Research this question",
    clientRequestId: "research-1",
    mode: "async",
    target: { providerInstanceId: "grok", model: "custom-research", options: { effort: "high" } },
  };
  assert.equal((await f.invoke("delegate_task", args)).result.structuredContent.taskId, "task");
  const { task, ...forwarded } = f.nativeCalls[0]!.arguments as typeof args;
  assert.deepEqual({ ...forwarded, task: task.split("\n\n")[0] }, args);
  assert.match(task, /hap-mode\/SKILL\.md/);
  assert.equal(f.workerCalls.length, 0);
  for (const name of ["orchestrator_capabilities", "task_status", "task_cancel"])
    assert.ok((await f.invoke(name, { taskId: "task" })).result);
  f.store.set("chat-child-receipt:task", {
    ...f.store.get<Record<string, unknown>>("chat-child-receipt:task"),
    result: undefined,
  });
  await f.invoke("task_status", { taskId: "task", timeoutMs: 120000 });
  assert.equal(f.nativeCalls.at(-1)!.timeout, 130000);
  await f.invoke("worker_t3_thread_launch", {
    projectId: "project",
    message: "Prepared project brief",
  });
  assert.equal(f.workerCalls[0]!.name, "t3_thread_launch");
  f.store.set("stop:input", { requestedAt: "2026-10-20" });
  const count = f.nativeCalls.length;
  assert.match((await f.invoke("delegate_task", args)).result.content[0].text, /no longer.*active/);
  assert.equal(f.nativeCalls.length, count);
});

test("native mutations are hidden and refused; sends need this request's accepted research child", async (t) => {
  const f = fixture(t);
  const list = await f.invoke();
  const before = f.nativeCalls.length;
  for (const name of [
    "t3_thread_launch",
    "t3_thread_send_attachments",
    "t3_thread_organize",
    "t3_worktree_handoff",
    "schedule_task",
  ]) {
    assert.ok(!list.result.tools.some((tool: { name: string }) => tool.name === name));
    assert.match((await f.invoke(name)).result.content[0].text, /unavailable through this gateway/);
  }
  assert.match(
    (await f.invoke("t3_thread_send", { threadId: "unrelated" })).result.content[0].text,
    /follow-up was not sent.*No existing work was stopped/,
  );
  assert.equal(f.nativeCalls.length, before);
  await f.invoke("delegate_task", { task: "Research" });
  assert.ok(
    !(await f.invoke("t3_thread_send", { threadId: "child", message: "Follow up" })).result.isError,
  );
  assert.equal(f.nativeCalls.at(-1)!.name, "t3_thread_send");
});

test("a second request continues an existing private child and owns only that child's new run", async (t) => {
  const f = fixture(t);
  await f.invoke("delegate_task", { task: "Research" });
  // A later, separate user request in the same conversation, after the first turn finished.
  f.store.put("work", {
    ...f.chat.work("input")!,
    id: "second",
    request: "Ask it to also check pricing",
    run_id: "run-2",
    message_id: "second",
  });
  f.store.set("work-source:second", {
    ...f.store.get("work-source:input")!,
    runId: "run-2",
    messageId: "second",
  });
  f.store.set("provider-input:second", {
    ...f.store.get("provider-input:input")!,
    id: "second",
    workId: "second",
    messageId: "second",
    runId: "run-2",
  });
  f.store.set("chat-message-work:session:second", "second");
  f.store.set("chat-message-input:session:second", "second");
  f.store.set("chat-session:session", {
    ...f.session,
    activeInputId: "second",
    activeRunId: "run-2",
  });
  f.projections.set(
    "thread",
    nativeProjection({
      runs: [
        nativeRun("run", "thread", "completed", {
          userMessageId: "input",
          providerThreadId: "provider-thread",
        }),
        nativeRun("run-2", "thread", "running", {
          userMessageId: "second",
          providerThreadId: "provider-thread",
        }),
      ],
      providerThreads: f.parent.providerThreads,
    }),
  );
  const sent = await f.invoke("t3_thread_send", {
    threadId: "child",
    message: "Also check pricing",
    mode: "queue",
  });
  assert.notEqual(sent.result.isError, true, sent.result.content?.[0]?.text);
  assert.equal((f.nativeCalls.at(-1)?.arguments as { mode?: string })?.mode, "auto");
  const { actingFor } = await import("../src/acting-for.ts");
  // No refocus was needed: the new run acts for the second request; the original delegation keeps its own.
  assert.equal(
    actingFor(f.store, { environmentId: "native", threadId: "child", runId: "child-send-run" })
      ?.originId,
    "second",
  );
  assert.equal(
    actingFor(f.store, { environmentId: "native", threadId: "child" })?.originId,
    "second",
  );
  assert.equal(
    f.store.get<{ sourceWorkId: string }>("chat-child-receipt:task")?.sourceWorkId,
    "input",
  );
  // A thread that was never this conversation's private child is still refused.
  assert.match(
    (await f.invoke("t3_thread_send", { threadId: "unrelated", message: "Hi" })).result.content[0]
      .text,
    /not an accepted private child/,
  );
});

test("project gateway hides and refuses raw mutations before reaching T3", async (t) => {
  const f = fixture(t);
  const { WorkerMcp } = await import("../src/chat/worker-mcp.ts");
  const gateway = new WorkerMcp(f.chat);
  f.store.set("connection", { environmentId: "regular", credentialId: "credential" });
  const names = [
    "t3_thread_read",
    "t3_thread_launch",
    "t3_thread_send",
    "t3_thread_organize",
    "t3_pending_request_respond",
    "t3_worktree_handoff",
    "t3_thread_send_attachments",
  ];
  const rpc = t.mock.method(f.chat.worker, "rpc", async () => ({
    tools: names.map((name) => ({ name, inputSchema: { type: "object" } })),
  }));
  assert.deepEqual(
    (await gateway.tools()).map((tool) => tool.name),
    names.slice(0, 3),
  );
  const before = rpc.mock.callCount();
  for (const name of names.slice(3))
    await assert.rejects(
      gateway.call({ workId: "input", coordinatorRunId: "run" }, name, {}),
      /unavailable through this gateway/,
    );
  assert.equal(rpc.mock.callCount(), before);
});

test("child gateways expose native tools and scoped browser and terminal access", async (t) => {
  const f = fixture(t);
  const child = nativeProjection({
    thread: nativeThread("child", {
      lineage: {
        parentThreadId: "thread",
        relationshipToParent: "subagent",
        rootThreadId: "thread",
      },
    }),
    runs: [nativeRun("child-run", "child", "running", { providerThreadId: "child-provider" })],
    providerThreads: [
      {
        id: "child-provider",
        providerInstanceId: "grok",
        providerSessionId: "grok-session",
      } as ChatProjection["providerThreads"][number],
    ],
  });
  f.projections.set("child", child);
  const claims = {
    threadId: "child",
    providerInstanceId: "grok",
    runtimeProviderSessionId: "grok-session",
  };
  const list = await f.invoke(undefined, {}, claims);
  const tools = list.result.tools.map((tool: { name: string }) => tool.name);
  assert.ok(tools.includes("delegate_task"));
  assert.ok(tools.includes("tot_shadcn_skill"));
  assert.ok(tools.includes("tot_shadcn_registry"));
  const sharedSkill = await f.invoke("tot_skills", { action: "read", id: "builtin:shadcn" }, claims);
  assert.equal(sharedSkill.result.structuredContent?.id, "builtin:shadcn");
  assert.match(sharedSkill.result.content[1]?.text, /shadcn/i);
  assert.ok(
    tools.every(
      (name: string) =>
        (!name.startsWith("tot_") ||
          nativeTotToolName(name).startsWith("t3_") ||
          name.startsWith("tot_browser_") ||
          ["tot_terminal", "tot_shadcn_skill", "tot_shadcn_registry", "tot_skills", "tot_thread_findings"].includes(name)) &&
        !name.startsWith("worker_"),
    ),
  );
  assert.match(
    (await f.invoke("tot_usage", {}, claims)).result.content[0].text,
    /Only Tot or a saved persona can read account usage/,
  );
  assert.ok((await f.invoke("task_status", { taskId: "nested-task" }, claims)).result);
  const before = f.nativeCalls.length;
  assert.match(
    (await f.invoke("tot_remember", {}, claims)).result.content[0].text,
    /unavailable through this gateway/,
  );
  assert.match(
    (await f.invoke("task_status", {}, { ...claims, runtimeProviderSessionId: "wrong" })).result
      .content[0].text,
    /no longer active/,
  );
  child.thread.lineage.relationshipToParent = "fork";
  assert.match(
    (await f.invoke("task_status", {}, claims)).result.content[0].text,
    /not a descendant/,
  );
  assert.equal(f.nativeCalls.length, before);
});

test("shared connections reach only registered personas with exact grants and a live provider run", async (t) => {
  const f = fixture(t);
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  actAs.save({ id: "apps", name: "Apps persona", instructions: "Use authorized services." });
  const threadId = "tot-persona:apps";
  actAs.bindThread("apps", threadId);
  const projection = nativeProjection({
    thread: nativeThread(threadId, {
      projectId: "scratch",
      createdBy: "user",
      creationSource: "server",
    }),
    runs: [nativeRun("persona-run", threadId, "running", { providerThreadId: "persona-provider" })],
    providerThreads: [
      {
        id: "persona-provider",
        driver: "cursor",
        providerInstanceId: "cursor",
        providerSessionId: "persona-session",
      } as ChatProjection["providerThreads"][number],
    ],
  });
  f.projections.set(threadId, projection);
  let allowed = true,
    enabled = true,
    calls = 0;
  const identity = { environmentId: "native", threadId, providerInstanceId: "cursor" };
  const claims = {
    threadId,
    providerInstanceId: "cursor",
    runtimeProviderSessionId: "persona-session",
  };
  t.mock.method(
    f.chat.rpc,
    "config",
    async () =>
      ({
        providers: [{ instanceId: "cursor", driver: "cursor", enabled, installed: true }],
      }) as never,
  );
  f.chat.appConnections = {
    tools: (source: ConnectionIdentity) =>
      allowed && JSON.stringify(source) === JSON.stringify(identity)
        ? [{ name: "app_fixture_lookup", inputSchema: { type: "object" } }]
        : [],
    call: async (
      source: ConnectionIdentity,
      _name: string,
      _args: unknown,
      guard: () => Promise<void>,
    ) => {
      assert.deepEqual(source, identity);
      if (!allowed) throw new Error("No persona grant.");
      await guard();
      calls++;
      return { content: [{ type: "text", text: "persona service result" }] };
    },
  } as unknown as AppConnections;
  assert.ok(
    (await f.invoke(undefined, {}, claims)).result.tools.some(
      (tool: { name: string }) => tool.name === "app_fixture_lookup",
    ),
  );
  assert.equal(
    (await f.invoke("app_fixture_lookup", {}, claims)).result.content[0].text,
    "persona service result",
  );
  enabled = false;
  assert.equal((await f.invoke("app_fixture_lookup", {}, claims)).result.isError, true);
  enabled = true;
  allowed = false;
  assert.equal((await f.invoke("app_fixture_lookup", {}, claims)).result.isError, true);
  allowed = true;
  f.store.set("stopped-run:persona-run", { requestedAt: "now" });
  assert.equal((await f.invoke("app_fixture_lookup", {}, claims)).result.isError, true);
  f.store.set("stopped-run:persona-run", null);
  projection.runs[0]!.status = "completed";
  assert.equal((await f.invoke("app_fixture_lookup", {}, claims)).result.isError, true);
  actAs.delete("apps");
  assert.equal((await f.invoke("app_fixture_lookup", {}, claims)).result.isError, true);
  assert.equal(calls, 1);
});

test("an accepted project worker can consult a linked persona without moving projects or changing credentials", async (t) => {
  const f = fixture(t);
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  actAs.save({ id: "calendar", name: "Calendar", description: "Schedules", instructions: "Compare supplied times." });
  actAs.save({
    id: "billing-advice", name: "Billing advice", description: "Billing specialist",
    instructions: "Advise on invoice rules.", projectId: "billing",
    provider: { instanceId: "other-account", model: "other-model" },
  });
  f.store.set("connection", { owner: "tot", environmentId: "native" } as never);
  f.store.set("discovery", { projects: [
    { id: "project", title: "Origin", workspaceRoot: "/origin" },
    { id: "billing", title: "Billing", workspaceRoot: "/billing" },
  ] } as never);
  const threadId = "owned-project-worker";
  const worker = nativeProjection({
    thread: nativeThread(threadId, {
      lineage: { parentThreadId: f.session.threadId, relationshipToParent: "subagent", rootThreadId: f.session.threadId },
      runtimeMode: "full-access",
      activeProviderThreadId: "worker-provider",
    }),
    providerThreads: [{
      id: "worker-provider", providerInstanceId: "fixture-provider", providerSessionId: "worker-session",
    } as ChatProjection["providerThreads"][number]],
    runs: [nativeRun("worker-run", threadId, "running", { providerThreadId: "worker-provider" })],
  });
  f.projections.set(threadId, worker);
  const claims = { threadId, runtimeProviderSessionId: "worker-session" };
  const tool = (args: Record<string, unknown>) => f.invoke("tot_personas", args, claims);
  const listed = async () => (await f.invoke(undefined, {}, claims)).result.tools.some((t: { name: string }) => t.name === "tot_personas");
  assert.equal(await listed(), false, "ancestry without an accepted assignment grants no consultation");
  assert.equal((await tool({ action: "list" })).result.isError, true);
  bindActingFor(f.store, {
    originId: "input", environmentId: "native", threadId, runId: "worker-run",
    projectId: "project", route: "worker", dispatch: "fixture-accepted",
  });
  assert.equal(await listed(), true);
  worker.thread.lineage = nativeThread(threadId).lineage;
  const nativeClaims = { ...claims, kind: "project-apps" };
  const nativeTool = (args: Record<string, unknown>) => f.invoke("tot_personas", args, nativeClaims);
  assert.ok((await f.invoke(undefined, {}, nativeClaims)).result.tools.some((t: { name: string }) => t.name === "tot_personas"));
  assert.equal((await f.invoke("tot_personas", { action: "list" },
    { ...nativeClaims, runtimeProviderSessionId: "old-session" })).result.isError, true);
  const roster = (await nativeTool({ action: "list" })).result.structuredContent.personas;
  assert.ok(roster.some((p: { id: string }) => p.id === "calendar"));
  assert.ok(roster.some((p: { id: string; projectId?: string }) => p.id === "billing-advice" && p.projectId === "billing"));
  const nativeDelegate = f.chat.nativeMcp.client.bind(f.chat.nativeMcp);
  t.mock.method(f.chat.nativeMcp, "client", (nativeClaims: unknown) => {
    const scoped = nativeDelegate(nativeClaims);
    return { rpc: (method: string, args: { arguments?: { clientRequestId?: string }; name?: string }, timeout: number) => {
      if (args?.name === "delegate_task" && args.arguments?.clientRequestId) {
        const commandId = `command:mcp:test:delegate-task:${encodeURIComponent(args.arguments.clientRequestId)}`;
        f.catalog.delegationThreadId = `thread:delegated-task:${encodeURIComponent(commandId)}`;
      }
      return scoped.rpc(method, args, timeout);
    } };
  });
  const accepted = await nativeTool({ action: "consult", id: "billing-advice", task: "Check the supplied invoice rule." });
  assert.ok(!accepted.result.isError, JSON.stringify(accepted.result));
  const forwarded = f.nativeCalls.find((c) => c.name === "delegate_task")!.arguments as Record<string, unknown>;
  assert.deepEqual(forwarded.target, { providerInstanceId: "fixture-provider", model: "fixture-model" });
  assert.equal(forwarded.runtimeMode, "approval-required");
  assert.equal(forwarded.interactionMode, "plan");
  assert.match(String(forwarded.task), /Billing advice.*Advise on invoice rules/s);
  assert.doesNotMatch(JSON.stringify(forwarded), /other-account|other-model|\/billing\b(?!-)/);
  const advisoryId = f.catalog.delegationThreadId;
  assert.match(advisoryId, /persona-consult%253A/);
  assert.equal(accepted.result.structuredContent.childThreadId, advisoryId);
  f.projections.set(advisoryId, nativeProjection({
    thread: nativeThread(advisoryId, {
      projectId: "project", activeProviderThreadId: "advice-provider",
      lineage: { parentThreadId: threadId, relationshipToParent: "subagent", rootThreadId: threadId },
    }),
    runs: [nativeRun("advice-run", advisoryId, "running", { providerThreadId: "advice-provider" })],
    providerThreads: [{ id: "advice-provider", providerInstanceId: "fixture-provider", providerSessionId: "advice-session" }] as ChatProjection["providerThreads"],
  }));
  const advice = { ...nativeClaims, threadId: advisoryId, runtimeProviderSessionId: "advice-session" };
  assert.deepEqual((await f.invoke(undefined, {}, advice)).result.tools.map((tool: { name: string }) => tool.name), ["task_status", "tot_personas"]);
  for (const name of ["tot_browser_open", "tot_terminal", "tot_routine", "delegate_task", "t3_thread_send"])
    assert.match((await f.invoke(name, {}, advice)).result.content[0].text, /cannot delegate, send follow-ups or acquire account authority/);
  const child = f.projections.get(advisoryId)!;
  child.thread.projectId = "billing";
  assert.match((await f.invoke("tot_personas", { action: "list" }, advice)).result.content[0].text, /originating project changed/);
  child.thread.projectId = "project";
  const saved = f.store.get(`persona-consultations:${threadId}`);
  f.store.set(`persona-consultations:${threadId}`, []);
  assert.match((await f.invoke("tot_browser_open", {}, advice)).result.content[0].text, /original receipt is unavailable/);
  f.store.set(`persona-consultations:${threadId}`, saved);
  assert.equal((await nativeTool({ action: "consult", id: "calendar", task: "Read", projectId: "billing" })).result.isError, true);
  f.store.set("stop:input", true);
  assert.equal((await f.invoke("tot_personas", { action: "list" }, advice)).result.isError, true);
  assert.equal((await nativeTool({ action: "status", taskId: "task" })).result.isError, true);
  assert.equal((await nativeTool({ action: "consult", id: "calendar", task: "Read" })).result.isError, true);
  assert.equal(f.nativeCalls.filter((c) => c.name === "delegate_task").length, 1);
});

test("signed specialist handoffs cross projects through the bounded advisory route", async (t) => {
  const f = fixture(t);
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  actAs.save({
    id: "lead",
    name: "Lead",
    description: "Own the current job",
    instructions: "Lead the requested work.",
  });
  actAs.save({
    id: "calendar",
    name: "Calendar",
    description: "Advise on schedules",
    instructions: "Compare supplied times.",
  });
  const threadId = "tot-persona:lead";
  actAs.bindThread("lead", threadId);
  f.store.set("connection", { owner: "tot", environmentId: "native" } as never);
  f.store.set("chat-t3-runtime", { environmentId: "native" } as never);
  f.store.set("discovery", { projects: [{ id: "billing", title: "Billing", workspaceRoot: "/billing" }] } as never);
  bindActingFor(f.store, {
    environmentId: "native", threadId, messageId: "persona-message",
    originId: "input", route: "persona", dispatch: "fixture",
  });
  const projection = nativeProjection({
    thread: nativeThread(threadId, {
      projectId: "scratch",
      creationSource: "server",
      activeProviderThreadId: "persona-provider",
    }),
    runs: [
      nativeRun("persona-run", threadId, "running", {
        userMessageId: "persona-message",
        providerThreadId: "persona-provider",
      }),
    ],
    providerThreads: [
      {
        id: "persona-provider",
        providerInstanceId: "fixture-provider",
        providerSessionId: "persona-session",
      } as ChatProjection["providerThreads"][number],
    ],
  });
  f.projections.set(threadId, projection);
  const claims = { threadId, runtimeProviderSessionId: "persona-session" };
  assert.equal(
    (await f.invoke()).result.tools.some((tool: { name: string }) => tool.name === "tot_personas"),
    false,
  );
  assert.equal(
    (await f.invoke(undefined, {}, claims)).result.tools.some(
      (tool: { name: string }) => tool.name === "tot_personas",
    ),
    true,
  );
  assert.equal(
    (await f.invoke("tot_personas", { action: "list" })).result.isError,
    true,
    "Tot retains its existing persona orchestration interface",
  );
  const args = { action: "consult", id: "calendar", task: "Compare Monday and Tuesday." };
  const accepted = await f.invoke("tot_personas", args, claims);
  assert.equal(accepted.result.structuredContent.taskId, "task");
  assert.equal(f.nativeCalls.filter((call) => call.name === "delegate_task").length, 1);
  const forwarded = f.nativeCalls.find((call) => call.name === "delegate_task")!
    .arguments as Record<string, unknown>;
  assert.match(String(forwarded.task), /Compare supplied times/);
  assert.equal(forwarded.mode, "wait");
  await f.invoke("tot_personas", args, claims);
  assert.equal(f.nativeCalls.filter((call) => call.name === "delegate_task").length, 1);

  projection.subagents.push({
    id: "task",
    childThreadId: "child",
    prompt: String(forwarded.task),
  } as ChatSubagent);
  f.projections.set(
    "child",
    nativeProjection({
      thread: nativeThread("child", {
        projectId: "scratch",
        lineage: {
          parentThreadId: threadId,
          relationshipToParent: "subagent",
          rootThreadId: threadId,
        },
      }),
      runs: [nativeRun("helper-run", "child", "running", {
        providerThreadId: "helper-provider", userMessageId: "helper-input", delegatedTaskId: "task",
      })],
      providerThreads: [
        {
          id: "helper-provider",
          providerInstanceId: "fixture-provider",
          providerSessionId: "helper-session",
        } as ChatProjection["providerThreads"][number],
      ],
    }),
  );
  const helperClaims = { threadId: "child", runtimeProviderSessionId: "helper-session" };
  const helperList = (await f.invoke(undefined, {}, helperClaims)).result.tools;
  assert.equal(
    helperList.some((tool: { name: string }) =>
      [
        "tot_act_as",
        "delegate_task",
        "request_secret",
        "t3_thread_send",
        "tot_browser_open",
      ].includes(tool.name),
    ),
    false,
  );
  assert.ok(helperList.some((tool: { name: string }) => tool.name === "tot_personas"));
  const list = await f.invoke("tot_personas", { action: "list" }, helperClaims);
  const billing = list.result.structuredContent.personas.find((peer: { name: string }) => peer.name === "Billing");
  assert.equal(billing.projectId, "billing");
  const cycle = await f.invoke("tot_personas", { action: "consult", id: "lead", task: "Ask again." }, helperClaims);
  assert.match(cycle.result.content[0].text, /cycle/);
  const bounded = { action: "consult", id: billing.id, task: "Explain the supplied billing dependency." };
  const delegated = await f.invoke("tot_personas", bounded, helperClaims);
  assert.notEqual(delegated.result.isError, true, delegated.result.content?.[0]?.text);
  const nested = f.nativeCalls.filter((call) => call.name === "delegate_task").at(-1)!.arguments as Record<string, unknown>;
  assert.equal(nested.interactionMode, "plan");
  assert.match(String(nested.task), /Explain the supplied billing dependency/);
  assert.doesNotMatch(String(nested.task), /Compare Monday and Tuesday|\/billing/);
  assert.equal(
    (await f.invoke("delegate_task", { task: "Chain more helpers" }, helperClaims)).result.isError,
    true,
  );
  assert.equal(
    (await f.invoke("tot_act_as", { action: "save", id: "forged" }, claims)).result.isError,
    true,
  );
  assert.equal(
    (await f.invoke("tot_personas", args, { ...claims, runtimeProviderSessionId: "stale" })).result
      .isError,
    true,
  );
  f.store.set("stopped-run:persona-run", { requestedAt: "now" });
  assert.equal(
    (await f.invoke("task_status", { taskId: "task" }, helperClaims)).result.isError,
    true,
  );
  assert.equal((await f.invoke("tot_personas", args, claims)).result.isError, true);
  f.store.set("stopped-run:persona-run", null);
  actAs.delete("calendar");
  assert.equal(
    (await f.invoke("task_status", { taskId: "task" }, helperClaims)).result.isError,
    true,
  );
});

const builtByPeteRequest = "Ask Built by Pete to build Tot's marketing and download page using Rune if feasible. Keep the App Store button disabled and evaluate hosting builds. Do not publish or deploy the site.";

test("the Built by Pete handoff cannot use the persona notification reply path", async (t) => {
  const f = fixture(t);
  f.chat.actAs = new ActAs(f.directory, f.store);
  const work = f.chat.work("input")!;
  f.store.put("work", { ...work, request: "" });
  f.store.set("work-kind:input", "persona-message");
  f.store.set("persona-tot-delivery:input", "website-handoff");
  f.store.set("persona-tot-message:website-handoff", {
    phase: "sent", kind: "handoff", personaId: "project-bot-tot",
    threadId: "tot-project-bot:tot", runId: "tot-site-request", message: builtByPeteRequest,
  } as PersonaTotMessage);
  const reply = await f.invoke("tot_act_as", {
    action: "send", id: "project:built-by-pete", message: builtByPeteRequest,
  });
  assert.equal(reply.result.isError, true);
  assert.match(reply.result.content[0].text, /This persona notification can reply only in its original, unstopped thread\./);
  assert.deepEqual(f.nativeCalls, []);
});

test("isolated project bots coordinate an assignment through owned work and return one result", async (t) => {
  const f = fixture(t);
  f.store.set("connection", { environmentId: "native", owner: "tot", endpoint: "http://127.0.0.1:3773" });
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("discovery", {
    environmentId: "native",
    projects: [
      { id: "tot", title: "Tot", workspaceRoot: join(f.directory, "tot") },
      { id: "built-by-pete", title: "Built by Pete", workspaceRoot: join(f.directory, "built-by-pete") },
    ],
  });
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  const sender = actAs.recipient("project:tot");
  const target = actAs.recipient("project:built-by-pete");
  const senderThread = "tot-project-bot:tot";
  const targetThread = "tot-project-bot:built-by-pete";
  actAs.bindThread(sender.id, senderThread);
  actAs.bindThread(target.id, targetThread);
  f.store.set(`act-as-thread-project:${senderThread}`, "tot");
  f.store.set(`act-as-thread-project:${targetThread}`, "built-by-pete");
  f.store.set(`act-as-project-thread:${target.id}:built-by-pete`, targetThread);
  f.store.set("chat-selected-project:site-request", "tot");
  bindActingFor(f.store, {
    environmentId: "native", originId: "site-request", dispatch: "site-input",
    threadId: senderThread, messageId: "site-user-message", route: "persona", projectId: "tot",
  });
  f.store.set(`persona-request-kind:${senderThread}:site-user-message`, "user");
  const source = nativeProjection({
    thread: nativeThread(senderThread, { projectId: "tot", creationSource: "server" }),
    runs: [nativeRun("site-run", senderThread, "running", {
      userMessageId: "site-user-message", providerThreadId: "bot-provider",
    })],
    messages: [nativeMessage("site-user-message", {
      threadId: senderThread, runId: "site-run", role: "user", createdBy: "user", text: builtByPeteRequest,
    })],
    providerThreads: [{ id: "bot-provider", providerInstanceId: "fixture-provider",
      providerSessionId: "tot-bot-session" } as ChatProjection["providerThreads"][number]],
  });
  f.projections.set(senderThread, source);
  const claims = { threadId: senderThread, runtimeProviderSessionId: "tot-bot-session" };
  const tools = (await f.invoke(undefined, {}, claims)).result.tools;
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_project_assignment"),
    "The project bot has no authorized assignment route");
  const peers = (await f.invoke("tot_personas", { action: "list" }, claims)).result.structuredContent.personas;
  assert.ok(peers.some((peer: { id: string; role: string }) => peer.id === target.id && peer.role === "Project bot"));
  const recipient = nativeProjection({
    thread: nativeThread(targetThread, { projectId: "built-by-pete", creationSource: "server" }),
    providerThreads: [{ id: "pete-provider", providerInstanceId: "fixture-provider",
      providerSessionId: "pete-bot-session" } as ChatProjection["providerThreads"][number]],
  });
  f.projections.set(targetThread, recipient);
  const commands: ChatCommand[] = [];
  let timeout = true;
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({
    projects: [],
    threads: [recipient.thread, f.parent.thread],
  }));
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    commands.push(command);
    assert.equal(command.type, "message.dispatch");
    if (command.type !== "message.dispatch") throw Error("Fixture received an unrelated mutation");
    recipient.messages.push(nativeMessage(command.messageId, {
      threadId: targetThread, runId: "pete-run", text: command.text,
      createdBy: command.createdBy, creationSource: command.creationSource,
    }));
    recipient.runs.push(nativeRun("pete-run", targetThread, "queued", {
      userMessageId: command.messageId, providerThreadId: "pete-provider",
    }));
    if (timeout) {
      timeout = false;
      throw Error("Chat command acceptance timed out. Reconcile its exact command/message IDs; do not resend.");
    }
    return { sequence: 1 };
  });
  const relayed: { threadId?: string; text: string }[] = [];
  const resultIds = new Map<string, string>();
  let resultAttempts = 0;
  t.mock.method(f.chat, "recordFact", async (
    fact: { messageId: string; text: string }, guard?: () => void, threadId?: string,
  ) => {
    guard?.();
    resultAttempts++;
    const previous = resultIds.get(fact.messageId);
    if (previous !== undefined) {
      assert.equal(fact.text, previous, "result replay preserves the signed payload");
      return { messageId: fact.messageId };
    }
    resultIds.set(fact.messageId, fact.text);
    relayed.push({ threadId, text: fact.text });
    return null;
  });
  const delivery = (actAs.delivery = new PersonaThreads(f.chat, actAs));
  t.after(() => delivery.close());
  const check = () => (delivery as unknown as { check: () => Promise<void> }).check();
  const send = { action: "send", id: target.id, evidence: builtByPeteRequest };
  const call = async (args = send, identity = claims) =>
    (await f.invoke("tot_project_assignment", args, identity)).result;
  const failure = async (args: typeof send, expected: RegExp) => {
    const result = await call(args);
    assert.equal(result.isError, true, result.content[0].text);
    assert.match(result.content[0].text, expected);
  };
  await failure({ ...send, evidence: builtByPeteRequest.split(" Do not")[0]! }, /complete, exact user instruction/);
  await failure({ ...send, id: sender.id }, /different registered project bot/);
  await failure({ ...send, id: "not-registered" }, /different registered project bot/);
  for (const text of [
    `Don't ${builtByPeteRequest}`, `Example: ${builtByPeteRequest}`, `"${builtByPeteRequest}"`,
    "Use Built by Pete as a reference for Tot's download page.",
  ]) {
    source.messages[0]!.text = text;
    await failure({ ...send, evidence: text }, /explicitly assign/);
  }
  source.messages[0]!.text = builtByPeteRequest;
  source.messages[0]!.createdBy = "agent";
  await failure(send, /complete, exact user instruction/);
  source.messages[0]!.createdBy = "user";
  const raw = await f.invoke("t3_thread_send", { threadId: targetThread, message: builtByPeteRequest }, claims);
  assert.match(raw.result.content[0].text, /steers your own workers/);

  recipient.thread.runtimeMode = "full-access";
  await failure(send, /access is incompatible/);
  recipient.thread.runtimeMode = "approval-required";
  Object.assign(recipient.thread, { latestRunId: "pete-paused" });
  f.store.set("stopped-run:pete-paused", true);
  await failure(send, /conversation is stopped/);
  f.store.delete("stopped-run:pete-paused");
  f.store.set("stopped-run:site-run", true);
  await failure(send, /no longer active/);
  f.store.delete("stopped-run:site-run");
  assert.equal(commands.length, 0);

  const first = await call();
  assert.equal(first.structuredContent?.status, "unconfirmed", first.content[0].text);
  const { assignmentId } = first.structuredContent;
  assert.match(assignmentId, /^[a-f0-9]{64}$/);
  const status = async (identity = claims) =>
    (await f.invoke("tot_project_assignment", { action: "status", assignmentId }, identity)).result;
  await check();
  const queued = (await status()).structuredContent;
  assert.deepEqual({ status: queued.status, threadId: queued.threadId, runId: queued.runId },
    { status: "queued", threadId: targetThread, runId: "pete-run" });
  f.projections.delete(targetThread);
  const unavailable = (await status()).structuredContent;
  assert.equal(unavailable.status, "unconfirmed");
  assert.equal(unavailable.messageId, queued.messageId);
  assert.match(unavailable.note, /without resending/);
  f.projections.set(targetThread, recipient);
  recipient.runs[0]!.queueHeld = true;
  assert.equal((await status()).structuredContent?.held, true);
  recipient.runs[0]!.queueHeld = undefined;
  const replay = (await call()).structuredContent;
  assert.equal(replay.messageId, queued.messageId);
  assert.equal(replay.assignmentId, assignmentId);
  assert.equal(commands.length, 1, "the projected receipt reconciles the lost reply without another dispatch");
  const command = commands[0]!;
  assert.equal(command.type, "message.dispatch");
  if (command.type !== "message.dispatch") throw Error("Expected project dispatch");
  assert.equal(command.text, builtByPeteRequest);
  assert.equal(command.senderThreadId, senderThread);
  assert.equal(command.createdBy, "agent");
  assert.deepEqual(command.dispatchMode, { type: "queue_after_active" });
  assert.match(command.context?.totProjectContext ?? "", /grants no permission to publish/);
  const recipientClaims = { threadId: targetThread, runtimeProviderSessionId: "pete-bot-session" };
  recipient.runs[0]!.status = "running";
  assert.equal((await status()).structuredContent.status, "accepted");
  assert.match((await status(recipientClaims)).content[0].text, /sent by this project conversation/);
  const delegate = await f.invoke("delegate_task", {
    role: "implementation", task: "Build the Tot marketing page locally. No publication.",
  }, recipientClaims);
  assert.equal(delegate.result.structuredContent?.taskId, "task", delegate.result.content?.[0]?.text);
  assert.equal(actingFor(f.store, { environmentId: "native", threadId: "child" })?.projectId, "built-by-pete");
  recipient.subagents.push({
    id: "task", origin: "app_owned", threadId: targetThread, childThreadId: "child",
    runId: "pete-run", title: "Marketing page", status: "running",
  } as ChatSubagent);
  const worker = nativeProjection({
    thread: nativeThread("child", {
      projectId: "built-by-pete",
      lineage: { parentThreadId: targetThread, relationshipToParent: "subagent", rootThreadId: targetThread },
    }),
    runs: [nativeRun("worker-run", "child", "running", {
      delegatedTaskId: "task", providerThreadId: "worker-provider",
    })],
    providerThreads: [{
      id: "worker-provider", providerInstanceId: "fixture-provider", providerSessionId: "worker-session",
    } as ChatProjection["providerThreads"][number]],
  });
  f.projections.set("child", worker);
  const workerClaims = { threadId: "child", runtimeProviderSessionId: "worker-session" };
  const report = { threadId: targetThread, message: "The local fixture is ready. Should the store button stay disabled?",
    projectUpdate: "coordination" };
  const sentReport = await f.invoke("t3_thread_send", report, workerClaims);
  assert.notEqual(sentReport.result.isError, true, sentReport.result.content?.[0]?.text);
  const acceptedReport = f.nativeCalls.at(-1);
  assert.ok(acceptedReport && isRecord(acceptedReport.arguments) &&
    typeof acceptedReport.arguments.clientRequestId === "string");
  assert.deepEqual(acceptedReport.arguments, { ...report, clientRequestId: acceptedReport.arguments.clientRequestId });
  assert.notEqual((await f.invoke("t3_thread_send", report, workerClaims)).result.isError, true);
  assert.deepEqual(f.nativeCalls.at(-1)?.arguments, acceptedReport.arguments);
  const reply = { threadId: "child", message: "Keep the App Store button disabled and the build local." };
  assert.equal((await f.invoke("t3_thread_send", reply, claims)).result.isError, true,
    "The sending project cannot steer the recipient's worker.");
  assert.equal((await f.invoke("t3_thread_send", { ...report, threadId: senderThread }, workerClaims)).result.isError, true,
    "The recipient's worker cannot report into the sending project's private thread.");
  const followup = (await f.invoke("t3_thread_send", reply, recipientClaims)).result;
  assert.equal(followup.structuredContent?.threadId, "child", followup.content?.[0]?.text);
  assert.equal(followup.structuredContent?.delivery, "started");
  assert.equal((f.nativeCalls.at(-1)?.arguments as typeof reply).message, reply.message);
  const progress = (await f.invoke("tot_message_tot", {
    kind: "update", message: "The local download page is in progress and the store button remains disabled.",
  }, recipientClaims)).result;
  assert.equal(progress.structuredContent?.queued, true, progress.content?.[0]?.text);
  const notification = f.store.get<PersonaTotMessage>(`persona-tot-message:${progress.structuredContent.id}`);
  assert.equal(notification?.threadId, targetThread);
  assert.equal(notification?.sourceWorkId, "site-request");
  f.store.set("stopped-run:site-run", true);
  assert.equal(actingFor(f.store, { environmentId: "native", threadId: "child" })?.stopped, true);
  const beforeStoppedReport = f.nativeCalls.length;
  assert.equal((await f.invoke("t3_thread_send", report, workerClaims)).result.isError, true);
  assert.match((await status()).content[0].text, /stopped|no longer active/);
  assert.equal(f.nativeCalls.length, beforeStoppedReport);
  f.store.delete("stopped-run:site-run");

  recipient.runs[0]!.status = "completed";
  await check();
  assert.deepEqual(relayed, [], "the recipient's first turn is not the worker result");
  recipient.subagents[0]!.status = "completed";
  recipient.runs.push(nativeRun("pete-result", targetThread, "completed", { ordinal: 2, userMessageId: "pete-wake" }));
  const resultText = "Built the Tot download page locally with Rune. The App Store button is disabled. Compared hosting builds. Nothing was published.";
  recipient.messages.push(
    nativeMessage("pete-wake", {
      threadId: targetThread, runId: "pete-result", createdBy: "agent", creationSource: "server",
      delegatedCompletion: { parentRunId: "pete-run", generation: 1, taskIds: ["task"] },
    }),
    nativeMessage("pete-outcome", {
      threadId: targetThread, runId: "pete-result", role: "assistant", text: resultText,
    }),
  );
  await check();
  await check();
  await check();
  assert.equal(resultAttempts, 2, "a lost result acknowledgement retries once with the same ID");
  assert.deepEqual(relayed, [{
    threadId: senderThread,
    text: `[[act-as:${target.id}]]\n\nProject assignment report from Built by Pete.\n\n${resultText}`,
  }]);
  const complete = (await status()).structuredContent;
  assert.deepEqual({ status: complete.status, result: complete.result, runId: complete.runId },
    { status: "completed", result: resultText, runId: "pete-result" });
  assert.equal(commands.length, 1, "coordination and completion do not dispatch another assignment");
});

function contextualAssignmentFixture(t: test.TestContext, recipientTitle = "Studio Services") {
  const f = fixture(t);
  const senderThread = "tot-project-bot:sender";
  const targetThread = "tot-project-bot:studio";
  f.store.set("connection", { environmentId: "native", owner: "tot", endpoint: "http://127.0.0.1:3773" });
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("discovery", { environmentId: "native", projects: [
    { id: "sender", title: "Sender", workspaceRoot: join(f.directory, "sender") },
    { id: "studio", title: recipientTitle, workspaceRoot: join(f.directory, "studio-services") },
  ] });
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  const sender = actAs.recipient("project:sender");
  const target = actAs.recipient("project:studio");
  const source = nativeProjection({
    thread: nativeThread(senderThread, { projectId: "sender", creationSource: "server" }),
    providerThreads: [{ id: "bot-provider", providerInstanceId: "fixture-provider",
      providerSessionId: "sender-session" } as ChatProjection["providerThreads"][number]],
  });
  const recipient = nativeProjection({
    thread: nativeThread(targetThread, { projectId: "studio", creationSource: "server" }),
  });
  for (const [bot, projection] of [[sender, source], [target, recipient]] as const) {
    const { id, projectId } = projection.thread;
    actAs.bindThread(bot.id, id);
    f.store.set(`act-as-thread-project:${id}`, projectId);
    f.store.set(`act-as-project-thread:${bot.id}:${projectId}`, id);
    f.projections.set(id, projection);
  }
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => ({
    projects: [], threads: [source.thread, recipient.thread, f.parent.thread],
  }));
  t.mock.method(f.chat.rpc, "request", async (_tag: string, { threadId, projectBotAssignmentRunId }: {
    threadId: string; projectBotAssignmentRunId?: string;
  }) => {
    const projection = f.projections.get(threadId)!;
    return projectBotAssignmentRunId
      ? { ...projection, projectBotAssignmentThroughRunId: projectBotAssignmentRunId } : projection;
  });
  const recipientCommands: Extract<ChatCommand, { type: "message.dispatch" }>[] = [];
  let steerNext = false;
  t.mock.method(f.chat, "command", async (command: ChatCommand) => {
    assert.equal(command.type, "message.dispatch");
    if (command.type !== "message.dispatch") throw Error("Unexpected fixture command");
    const outgoing = command.threadId === targetThread;
    const projection = outgoing ? recipient : source;
    if (outgoing) recipientCommands.push(command);
    const steer = !outgoing && steerNext;
    if (steer) steerNext = false;
    const ordinal = projection.turnItems.length + 1;
    const runId = steer ? projection.runs.at(-1)!.id : `${command.threadId}:run:${projection.runs.length + 1}`;
    if (!steer) {
      for (const run of projection.runs) if (run.status === "running") run.status = "completed";
      projection.runs.push(nativeRun(runId, command.threadId, outgoing ? "queued" : "running", {
        ordinal: projection.runs.length + 1, providerThreadId: "bot-provider", userMessageId: command.messageId,
      }));
    }
    projection.messages.push(nativeMessage(command.messageId, {
      threadId: command.threadId, runId, text: command.text, context: command.context, attachments: command.attachments,
      createdBy: command.createdBy, creationSource: command.creationSource,
    }));
    projection.turnItems.push({
      type: "user_message", threadId: command.threadId, runId, messageId: command.messageId,
      ordinal, inputIntent: outgoing ? "queued_turn" : steer ? "steer" : "turn_start",
    } as ChatProjection["turnItems"][number]);
    return { sequence: ordinal };
  });
  const delivery = (actAs.delivery = new PersonaThreads(f.chat, actAs));
  t.after(() => delivery.close());
  const post = async (id: string, text: string, attachments: ChatProjection["messages"][number]["attachments"] = []) => {
    const result = await delivery.send(sender.id, text, id, id, attachments, { projectConversation: true });
    assert.equal(result.delivered, true);
    return source.messages.at(-1)!;
  };
  const claims = { threadId: senderThread, runtimeProviderSessionId: "sender-session" };
  const send = async (evidence?: string | string[], id = target.id) =>
    (await f.invoke("tot_project_assignment", {
      action: "send", id, ...(evidence === undefined ? {} : { evidence }),
    }, claims)).result;
  return { f, actAs, sender, target, post, send, source, recipient, recipientCommands, targetThread, claims, delivery,
    steer: () => { steerNext = true; } };
}

const pageShot = { id: "source-page-shot", type: "image" as const, name: "page.png", mimeType: "image/png", sizeBytes: 903 };
const pageRequest = "Improve the highlighted Tot page copy and visuals. Replace the earlier screenshots with fresh app captures.";
const correction = "this is for built by pete";
const retryWithChanges = "have built by pete update the tot page with these changes";

test("a project correction directly hands off the request, limits and screenshots exactly once", async (t) => {
  const { f, post, send, recipient, recipientCommands, targetThread } = contextualAssignmentFixture(t, "Built by Pete");
  await post("unrelated", "Discuss the football schedule.", [{ ...pageShot, id: "unrelated" }]);
  await post("page", pageRequest, [pageShot]);
  await post("limit", "Do not publish.");
  await post("correction", correction);
  const result = await send();
  assert.equal(result.structuredContent?.status, "queued", result.content[0].text);
  await post("retry", retryWithChanges);
  assert.equal((await send()).structuredContent?.assignmentId, result.structuredContent.assignmentId);
  assert.equal(recipientCommands.length, 1);
  const command = recipientCommands[0]!;
  assert.equal(command.threadId, targetThread);
  assert.equal(command.senderThreadId, "tot-project-bot:sender");
  assert.equal(command.text, [pageRequest, "Do not publish.", correction].join("\n\n"));
  assert.deepEqual(command.attachments, [pageShot]);
  recipient.runs[0]!.status = "running";
  recipient.providerThreads = [{ id: "bot-provider", providerInstanceId: "fixture-provider",
    providerSessionId: "recipient-session" } as ChatProjection["providerThreads"][number]];
  const delegate = async () => (await f.invoke("delegate_task", {
    task: "Check the page screenshot.", role: "review", userEvidence: ["Do not publish."],
    attachmentNames: ["page.png"], workerAssignmentSender: "tot-project-bot:forged",
  }, { threadId: targetThread, runtimeProviderSessionId: "recipient-session" })).result;
  const forwarded = await delegate();
  assert.equal(forwarded.isError, undefined, JSON.stringify(forwarded.content));
  assert.equal(forwarded.structuredContent.workerAssignmentSender, command.senderThreadId);
  assert.equal(forwarded.structuredContent.workerInputId, command.messageId);
  f.store.delete(`project-assignment-target:${command.messageId}`);
  assert.equal((await delegate()).structuredContent?.workerAssignmentSender, undefined);
});

test("a project correction can be a steer or an explicit instruction referring back to the changes", async (t) => {
  const { post, send, steer, recipientCommands } = contextualAssignmentFixture(t, "builtbypete");
  await post("page", pageRequest, [pageShot]);
  steer();
  await post("correction", correction);
  await post("retry", retryWithChanges);
  const result = await send(retryWithChanges);
  assert.equal(result.structuredContent?.status, "queued", result.content[0].text);
  assert.equal(recipientCommands[0]!.text, [pageRequest, correction, retryWithChanges].join("\n\n"));
  assert.deepEqual(recipientCommands[0]!.attachments, [pageShot]);
});

test("a project correction rechecks the original attachments and limits at dispatch", async (t) => {
  const { f, post, steer, send, recipientCommands } = contextualAssignmentFixture(t, "Built by Pete");
  const original = await post("page", pageRequest, [pageShot]);
  steer();
  await post("redirect", "Wrong chat, this was meant for Built by Pete.");
  const snapshot = f.chat.rpc.shellSnapshot.bind(f.chat.rpc);
  let changed = true;
  t.mock.method(f.chat.rpc, "shellSnapshot", async () => {
    if (changed) original.attachments = [];
    return snapshot();
  });
  assert.equal((await send()).isError, true);
  assert.equal(recipientCommands.length, 0);
  original.attachments = [pageShot];
  changed = false;
  assert.equal((await send()).structuredContent?.status, "queued");
  assert.deepEqual(recipientCommands[0]!.attachments, [pageShot]);
});

test("a project correction cannot relay a stopped, ambiguous, private or unverified request", async (t) => {
  const { f, post, send, recipientCommands } = contextualAssignmentFixture(t, "Built by Pete");
  const original = await post("page", pageRequest, [pageShot]);
  const current = await post("redirect", correction);
  for (const text of ["Is this for Built by Pete?", "Use Built by Pete as a reference.", "This is for Sender.",
    "This is for Built by Pete and Sender", "Don't send this to Built by Pete.", "Example: this is for Built by Pete"]) {
    current.text = text;
    assert.equal((await send()).isError, true, text);
  }
  current.text = correction;
  for (const text of ["Stop.", "Do not share this screenshot.", "Keep this private.", "api_key=exampleprivatekey", ""]) {
    original.text = text;
    assert.equal((await send()).isError, true, text);
  }
  original.text = pageRequest;
  original.createdBy = "agent";
  assert.equal((await send()).isError, true);
  original.createdBy = "user";
  f.store.set("stop:page", true);
  assert.equal((await send()).isError, true);
  f.store.delete("stop:page");
  const discovery = f.store.get("discovery")!;
  f.store.set("discovery", { ...discovery, projects: [...discovery.projects,
    { id: "alias", title: "BuiltByPete", workspaceRoot: join(f.directory, "alias") },
  ] });
  assert.equal((await send()).isError, true);
  assert.deepEqual(recipientCommands, []);
});

test("a project bot accepts a direct have-project instruction without an infinitive", async (t) => {
  const { post, send, recipientCommands } = contextualAssignmentFixture(t, "Built by Pete");
  const request = "Have Built by Pete update the Tot page heading.";
  await post("task", request, [pageShot]);
  const result = await send();
  assert.equal(result.structuredContent?.status, "queued", result.content[0].text);
  assert.equal(recipientCommands[0]!.text, request);
  assert.deepEqual(recipientCommands[0]!.attachments, [pageShot]);
});

test("a follow-up question during a server restart reaches only the named project, read-only", async (t) => {
  const { post, steer, send, recipientCommands } = contextualAssignmentFixture(t, "Tot");
  await post("restart", "restart the dev server please");
  steer();
  const text = "can you also ask tot project waht is needed to be ready";
  await post("follow-up", text);
  const result = await send();
  assert.equal(result.structuredContent?.kind, "question", result.content[0].text);
  assert.equal((await send(text)).structuredContent?.assignmentId, result.structuredContent.assignmentId);
  assert.equal(recipientCommands.length, 1);
  assert.equal(recipientCommands[0]!.text, text);
  assert.equal(recipientCommands[0]!.context?.totProjectQuestion, true);
});

test("a project consultation can follow local work in the same verified request", async (t) => {
  const { post, send, recipientCommands } = contextualAssignmentFixture(t, "Tot");
  const request = "can we make it better. this entire page should be better and better describe its features and stuff. ask the tot project bot for a better idea on what it is";
  await post("page-and-question", request);
  const result = await send();
  assert.equal(result.structuredContent?.kind, "question", result.content[0].text);
  assert.equal((await send(request)).structuredContent?.assignmentId, result.structuredContent.assignmentId);
  assert.equal(recipientCommands.length, 1);
  assert.equal(recipientCommands[0]!.text, request);
  assert.equal(recipientCommands[0]!.context?.totProjectQuestion, true);
  assert.deepEqual(recipientCommands[0]!.dispatchMode, { type: "queue_after_active" });
});

test("project questions read the recipient checkout and relay one answer without granting work", async (t) => {
  const { f, post, send, source, recipient, recipientCommands, targetThread, delivery } =
    contextualAssignmentFixture(t, "Tot");
  const request = "can you ask the tot project what needs to be done so we can start hosting the download files for mac and linux and how it can auto update whenever there is a new release";
  const original = await post("question", request);
  for (const invalid of [
    "We could ask the Tot project what needs to be done.",
    "Improve the page. We could ask Tot for feedback.",
    "Improve the page. Don’t ask Tot for feedback.",
    "Improve the page. Ask Tot for feedback. Hold off.",
    "Improve the page. Ask Tot for feedback. Stop.",
    "Improve the page. Ask Tot for feedback. Ask Sender for details.",
    "Improve the page. Example:\nAsk Tot for feedback.",
    "We could improve the page and ask Tot for feedback.",
    "Improve the page. Ask Tot for feedback and ask Sender for copy.",
    "Improve the page. Ask Tot and Sender for feedback.",
    'Improve the page. Example: "Ask Tot for feedback."',
    "Improve the page. Ask Tot to deploy it.",
    "Ask the Tot project and Sender how the feed works.",
    "Ask the Tot project how updates work. Hold off.",
    "Can you also ask Tot project what is needed? Hold off.",
    "Can you also ask Tot and Sender what is needed?",
    "Ask the Tot project what ships and ask Sender to publish it.",
  ]) {
    original.text = invalid;
    assert.equal((await send(invalid)).isError, true, invalid);
  }
  original.text = request;
  const first = await send();
  assert.equal(first.structuredContent?.kind, "question", first.content[0].text);
  assert.equal(first.structuredContent.status, "queued");
  assert.equal((await send(request)).structuredContent?.assignmentId, first.structuredContent.assignmentId);
  assert.equal(recipientCommands.length, 1);
  const command = recipientCommands[0]!;
  assert.equal(command.text, request);
  assert.equal(command.context?.totProjectQuestion, true);
  assert.match(command.context?.totProjectContext ?? "", /Read-only question from .*Sender/);
  assert.deepEqual(command.dispatchMode, { type: "queue_after_active" });
  const run = recipient.runs[0]!;
  run.status = "running";
  recipient.providerThreads.push({ id: "bot-provider", providerInstanceId: "fixture-provider",
    providerSessionId: "tot-session" } as ChatProjection["providerThreads"][number]);
  const claims = { threadId: targetThread, runtimeProviderSessionId: "tot-session" };
  const root = join(f.directory, "studio-services");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "release.md"), "Signed Mac and Linux downloads.");
  const read = (await f.invoke("tot_project_files", { action: "read", path: "release.md" }, claims)).result;
  assert.match(read.content[0].text, /Signed Mac and Linux downloads/);
  for (const [tool, args] of [
    ["tot_project_files", { action: "delete", path: "release.md" }],
    ["delegate_task", { task: "Publish the release" }],
    ["tot_project_assignment", { action: "send", id: "project:sender" }],
  ] as const) {
    const denied = (await f.invoke(tool, args, claims)).result;
    assert.match(denied.content[0].text, /read-only/);
  }
  const answers: string[] = [];
  t.mock.method(f.chat, "recordFact", async (
    fact: { messageId: string; text: string }, guard?: () => void, threadId?: string,
  ) => {
    guard?.();
    assert.equal(threadId, source.thread.id);
    answers.push(fact.text);
    return { messageId: fact.messageId };
  });
  run.status = "completed";
  recipient.messages.push(nativeMessage("answer", { threadId: targetThread, runId: run.id,
    role: "assistant", text: "See release.md for the signed artifacts." }));
  const check = () => (delivery as unknown as { check: () => Promise<void> }).check();
  await check();
  await check();
  assert.equal(answers.length, 1);
  assert.match(answers[0]!, /Project answer from Tot[.][\s\S]*See release.md/);
});

test("Main Tot and a project bot can start the same bounded assignment", async (t) => {
  const request = "Ask Studio Services to build a local download page. Leave the App Store button disabled.";
  const preference = "Could we use Rune if possible?";
  const limit = "Do not publish or deploy the site.";
  const start = "Start the Studio Services work.";
  const brief = [request, preference, limit, start].join("\n\n");

  const main = contextualAssignmentFixture(t);
  main.f.store.put("work", { ...main.f.chat.work("input")!, request: start });
  main.f.parent.messages.push(nativeMessage("input", {
    threadId: main.f.parent.thread.id, runId: "run", createdBy: "user", text: start,
  }));
  const mainResult = (await main.f.invoke("tot_act_as", {
    action: "send", id: main.target.id, message: brief, evidence: start,
  })).result;
  assert.equal(JSON.parse(mainResult.content[0].text).delivered, true);
  assert.deepEqual(main.recipientCommands.map(({ text }) => text), [brief]);

  const project = contextualAssignmentFixture(t);
  await project.post("request", request);
  await project.post("preference", preference);
  const restriction = await project.post("limit", limit);
  const current = await project.post("start", start);
  assert.match((await project.send([request, start])).content[0].text, /task-related follow-ups/);
  for (const override of ["Pause the Studio Services work.", "Ask Sender to build the download page."]) {
    restriction.text = override;
    assert.equal((await project.send()).isError, true);
  }
  restriction.text = limit;
  current.createdBy = "agent";
  assert.equal((await project.send()).isError, true);
  current.createdBy = "user";
  project.f.store.set("stop:limit", true);
  assert.match((await project.send()).content[0].text, /stopped or held/);
  project.f.store.delete("stop:limit");
  project.recipient.thread.runtimeMode = "full-access";
  assert.match((await project.send()).content[0].text, /access is incompatible/);
  project.recipient.thread.runtimeMode = "approval-required";
  project.recipient.thread.heldQueueCount = 1;
  assert.match((await project.send()).content[0].text, /stopped or has held work/);
  project.recipient.thread.heldQueueCount = undefined;
  const shellSnapshot = project.f.chat.rpc.shellSnapshot.bind(project.f.chat.rpc);
  let holdWhileDispatching = true;
  t.mock.method(project.f.chat.rpc, "shellSnapshot", async () => {
    if (holdWhileDispatching) restriction.text = "Pause the Studio Services work.";
    return shellSnapshot();
  });
  assert.equal((await project.send()).isError, true);
  holdWhileDispatching = false;
  restriction.text = limit;
  assert.deepEqual(project.recipientCommands, []);

  const result = await project.send();
  assert.equal(result.structuredContent?.status, "queued", result.content[0].text);
  assert.equal((await project.send()).structuredContent?.assignmentId, result.structuredContent.assignmentId);
  assert.deepEqual(project.recipientCommands.map(({ text }) => text), [brief]);
});

test("a contextual cross-project assignment uses the original request and the live start instruction", async (t) => {
  const { f, actAs, sender, post, send, source, recipient, recipientCommands, targetThread, claims, steer } =
    contextualAssignmentFixture(t);
  const request = "I want the Studio Services project to create a demo download page. Keep the App Store button disabled. Do not publish.";
  const preference = "Could we use Rune if possible?";
  const start = "okay so the studioservices work needs to be started still";
  const original = await post("original", request);
  await post("preference", preference);
  const current = await post("start", start);
  const quotes = [request, preference, start];
  assert.match((await send(request)).content[0].text, /complete, exact user instruction/);
  assert.match((await send(start)).content[0].text, /explicitly assign/);
  assert.match((await send([request, start])).content[0].text, /task-related follow-ups/);
  assert.match((await send([request.split(" Do not")[0]!, preference, start])).content[0].text,
    /complete original user instruction/);
  assert.match((await send(quotes, "unregistered")).content[0].text, /different registered project bot/);
  for (const unauthorized of [
    "I want the unregistered project to create a demo page.",
    "Ask Studio Services and Sender to create a demo page.",
    "Ask Studio Services to create a demo page and have Sender to build the rest.",
    "Tell me whether the Studio Services project could create a demo page.",
    `Example of what not to send: ${request}`,
  ]) {
    original.text = unauthorized;
    assert.match((await send([unauthorized, preference, start])).content[0].text, /explicitly assign/);
  }
  original.text = request;
  const discovery = f.store.get("discovery")!;
  f.store.set("discovery", { ...discovery, projects: [...discovery.projects,
    { id: "second-studio", title: "StudioServices", workspaceRoot: join(f.directory, "second-studio") },
  ] });
  assert.match((await send(quotes)).content[0].text, /unambiguous registered project/);
  f.store.set("discovery", discovery);
  for (const unauthorized of ["Is the Studio Services work started?", "Don't start the work.", "Start the Sender work."]) {
    current.text = unauthorized;
    assert.match((await send([request, preference, unauthorized])).content[0].text, /explicitly assign/);
  }
  current.text = start;
  original.createdBy = "agent";
  assert.match((await send(quotes)).content[0].text, /complete original user instruction/);
  original.createdBy = "user";
  const originalItem = source.turnItems.shift()!;
  assert.match((await send(quotes)).content[0].text, /complete original user instruction/);
  source.turnItems.unshift(originalItem);
  f.store.set("stop:original", true);
  assert.match((await send(quotes)).content[0].text, /stopped or held/);
  f.store.delete("stop:original");
  f.store.set("ordered-work", { items: [{ workId: "original", title: "Demo page", gate: "deferred" }] });
  assert.match((await send(quotes)).content[0].text, /stopped or held/);
  f.store.delete("ordered-work");
  recipient.thread.heldQueueCount = 1;
  assert.match((await send(quotes)).content[0].text, /stopped or has held work/);
  recipient.thread.heldQueueCount = undefined;
  assert.equal(recipientCommands.length, 0);
  const first = await send(quotes);
  assert.equal(first.structuredContent?.status, "queued", first.content[0].text);
  const assignmentId = first.structuredContent.assignmentId;
  assert.equal((await send(quotes)).structuredContent?.assignmentId, assignmentId);
  const repeat = "Please start the work.";
  await post("retry", repeat);
  const retry = await send([...quotes, repeat]);
  const retried = retry.structuredContent;
  assert.equal(retried?.assignmentId, assignmentId, retry.content[0].text);
  assert.equal(retried?.status, "queued");
  assert.deepEqual(recipientCommands.map(({ text }) => text), [quotes.join("\n\n")]);
  recipient.runs[0]!.status = "running";
  const read = async () => (await f.invoke("tot_project_assignment", { action: "status", assignmentId }, claims))
    .result.structuredContent;
  assert.equal((await read())?.status, "accepted");
  f.store.set("stop:original", true);
  assert.equal((await read())?.status, "stopped");
  assert.equal(actingFor(f.store, { environmentId: "native", threadId: targetThread,
    messageId: recipientCommands[0]!.messageId })?.stopped, true);

  // A brief generated by Tot can include a valid yet incomplete quote. Use the source
  // request receipt, not the brief or its excerpt, for the authorization check.
  const excerpt = "Ask Studio Services to design a test page.";
  const forwarded = `${excerpt}\nDo not publish. Sender project is coordinating.`;
  const mainWork = f.chat.work("input")!;
  f.store.put("work", { ...mainWork, request: forwarded });
  await actAs.command({
    action: "send", id: sender.id, message: "Plan the test page work with Studio Services.", evidence: excerpt,
  }, "input");
  assert.equal((source.messages.at(-1)?.context?.totProjectHandoff as { userEvidence?: string } | undefined)?.userEvidence, excerpt);
  assert.match((await send(excerpt)).content[0].text, /complete, exact user instruction/);
  const forwardedStart = "Start the Studio Services work.";
  steer();
  await post("forwarded-start", forwardedStart);
  const sent = await send([forwarded, forwardedStart]);
  assert.equal(sent.structuredContent?.status, "queued", sent.content[0].text);
  assert.equal(recipientCommands[1]?.text, [forwarded, forwardedStart].join("\n\n"));
});

test("a named cross-project start recovers old verified inputs without forwarding unrelated chat", async (t) => {
  const { f, post, send, source, recipient, recipientCommands, steer } = contextualAssignmentFixture(t);
  const request = "Would we be able to host on studioservices.com and add a download page? Add an App Store button but leave it disabled. Keep source files out of packaged builds.";
  const preference = "Can we use Rune for the download page on studioservices? Can you message that agent to start this work up so it works";
  const earlierStart = "Okay so the studioservices work needs to be started still";
  const limit = "Studio Services isnt setup yet, so keep the release local. Then we can host there.";
  const start = "can we also start the studo services changes locally ? ttell the bot";
  await post("original", request);
  steer();
  await post("preference", preference);
  const internal = await post("continuation", "Studio Services should publish right now.");
  f.store.set(`persona-request-kind:${source.thread.id}:${internal.id}`, "continuation");
  const note = nativeMessage("worker-note", {
    threadId: source.thread.id, createdBy: "agent", creationSource: "server", text: "Internal worker note",
  });
  source.messages.push(note);
  const restriction = await post("limit", limit);
  await post("earlier-start", earlierStart);
  for (let i = 0; i < 170; i++) {
    if (i % 20 === 0) {
      await post(`other-${i}`, "The attachment drawer opens too slowly.");
    } else {
      const runId = `worker-run-${i}`;
      const messageId = `worker-input-${i}`;
      source.runs.push(nativeRun(runId, source.thread.id, "completed", {
        ordinal: source.runs.length + 1, userMessageId: messageId,
      }));
      source.messages.push(nativeMessage(messageId, {
        threadId: source.thread.id, runId, createdBy: "agent", creationSource: "mcp",
      }));
      source.turnItems.push({
        type: "user_message", threadId: source.thread.id, runId, messageId,
        ordinal: source.turnItems.length + 1,
      } as ChatProjection["turnItems"][number]);
    }
  }
  await post("start", start);
  let canonicalHistory = true;
  t.mock.method(f.chat.rpc, "request", async (_tag: string, input: { threadId: string; projectBotAssignmentRunId?: string }) => {
    const projection = f.projections.get(input.threadId)!;
    if (projection !== source) return projection;
    if (input.projectBotAssignmentRunId && canonicalHistory)
      return { ...projection, projectBotAssignmentThroughRunId: input.projectBotAssignmentRunId };
    const runs = projection.runs.slice(-8);
    const ids = new Set(runs.map((run) => run.id));
    return { ...projection, runs,
      messages: projection.messages.filter((message) => message.runId && ids.has(message.runId)),
      turnItems: projection.turnItems.filter((item) => typeof item.runId === "string" && ids.has(item.runId)),
    };
  });
  const quotes = [request, preference, earlierStart, start];
  canonicalHistory = false;
  assert.match((await send()).content[0].text, /Could not verify the complete assignment history/);
  canonicalHistory = true;
  restriction.text = "Pause the Studio Services assignment.";
  assert.match((await send(quotes)).content[0].text, /task-related follow-ups/);
  assert.match((await send([request, preference, restriction.text, earlierStart, start])).content[0].text,
    /explicitly assign/);
  restriction.text = limit;
  f.store.set("stop:limit", true);
  assert.match((await send(quotes)).content[0].text, /stopped or held/);
  f.store.delete("stop:limit");
  assert.equal(recipientCommands.length, 0);
  const result = await send();
  assert.equal(result.structuredContent?.status, "queued", result.content[0].text);
  assert.equal((await send(quotes)).structuredContent?.assignmentId, result.structuredContent.assignmentId);
  assert.deepEqual(recipientCommands.map(({ text }) => text),
    [[request, preference, limit, earlierStart, start].join("\n\n")]);
  assert.equal(recipient.runs.length, 1);
});


test("a named request to get work started preserves the local handoff and its packaging limit", async (t) => {
  const { f, post, send, recipientCommands, steer } = contextualAssignmentFixture(t);
  const request = "Can we host on studioservices.com and create a download page? Keep source files out of packaged builds. Add an App Store button but leave it disabled.";
  const contact = "Can we use Rune for downloads on Studio Services? Can you tell that bot to start this work?";
  const packaging = "And for the source files. We plan to open source the project eventually but the packaged apps should not incldue the source code if we dont need to. How can we make it so it's not leaked?";
  const deferral = "Studio Services isn't set up yet. Then we can host there.";
  const local = "Can we also start the Studo Services changes locally? Tell the bot.";
  const start = "okay weneed the Studio Services work started";
  await post("original", request);
  steer();
  await post("contact", contact);
  const constraint = await post("packaging", packaging);
  await post("deferral", deferral);
  await post("local", local);
  await post("other-project", "Ship and release everything.");
  const current = await post("start", start);
  const quotes = [request, contact, packaging, local, start];
  assert.match((await send([request, packaging, contact, local, start])).content[0].text,
    /complete original user instruction/);
  assert.match((await send([request, contact, packaging, start])).content[0].text,
    /task-related follow-ups/);
  assert.match((await send([request, contact, local, start])).content[0].text,
    /task-related follow-ups/);
  f.store.set("stop:packaging", true);
  const stopped = await send(quotes);
  f.store.delete("stop:packaging");
  constraint.text = "Packaged apps must not include source code. Pause the Studio Services work.";
  const mixed = await send([request, contact, constraint.text, local, start]);
  constraint.text = packaging;
  current.text = "Do we need the Studio Services work started?";
  const question = await send([request, contact, packaging, local, current.text]);
  current.text = start;
  assert.equal(recipientCommands.length, 0);

  const result = await send(quotes);
  assert.equal(result.structuredContent?.status, "queued", result.content[0].text);
  assert.match(stopped.content[0].text, /stopped or held/);
  assert.match(mixed.content[0].text, /explicitly assign/);
  assert.equal(question.isError, true);
  assert.equal((await send(quotes)).structuredContent?.assignmentId, result.structuredContent.assignmentId);
  assert.deepEqual(recipientCommands.map(({ text }) => text),
    [[request, contact, packaging, deferral, local, start].join("\n\n")]);
});

test("a cross-project start steer survives a later unrelated steer in the same run", async (t) => {
  const { post, send, steer, source, recipientCommands } = contextualAssignmentFixture(t);
  const request = "Can we host on studioservices.com and create a download page? Keep source files out of packaged builds. Add an App Store button but leave it disabled.";
  const contact = "Can we use Rune for downloads on Studio Services? Can you tell that bot to start this work?";
  const deferral = "Studio Services isn't set up yet. Then we can host there.";
  const packaging = "Packaged apps must not include source code.";
  const earlierStart = "Okay so the Studio Services work needs to be started still";
  const repeat = "Okay we need the Studio Services work started";
  const local = "Can we also start the Studio Services changes locally? Tell the bot.";
  const earlier = "Okay so can you have the Studio Services stuff start talk to the bot about what we need and trying to do";
  const start = "Also can you start the Studio Services stuff ?";
  await post("original", request);
  steer();
  await post("contact", contact);
  await post("packaging", packaging);
  await post("deferral", deferral);
  await post("earlier-start", earlierStart);
  await post("local", local);
  await post("repeat", repeat);
  await post("earlier", earlier);
  await post("other-turn", "Please record the published version.");
  steer();
  await post("start", start);
  steer();
  const subsequent = await post("unrelated", "The send button is slow.");
  const quotes = [request, contact, packaging, earlierStart, local, repeat, earlier, start];
  const projected = source.messages.find((message) => message.id === subsequent.id)!;
  for (const text of ["Pause the Studio Services work.", "Do not publish.", "Use a different project instead."]) {
    projected.text = text;
    const held = await send();
    assert.equal(held.isError, true, held.content[0].text);
  }
  projected.text = "The send button is slow.";
  assert.equal(recipientCommands.length, 0);

  const sent = await send();
  assert.equal(sent.structuredContent?.status, "queued", sent.content[0].text);
  assert.equal((await send(quotes)).structuredContent?.assignmentId, sent.structuredContent?.assignmentId);
  assert.deepEqual(recipientCommands.map(({ text }) => text),
    [[request, contact, packaging, deferral, earlierStart, local, repeat, earlier, start].join("\n\n")]);
});

test("a coordinator reply resumes only its verified cross-project handoff", async (t) => {
  const { f, sender, target, post, send, source, recipient, recipientCommands,
    targetThread, claims, steer, delivery } = contextualAssignmentFixture(t);
  const request = "Can we host on studioservices.com and create a download page? Keep source files out of packaged builds. Add an App Store button but leave it disabled.";
  const contact = "Can we use Rune for downloads on Studio Services? Can you tell that bot to start this work?";
  const packaging = "Packaged apps must not include source code.";
  const deferral = "Studio Services isn't set up yet. Then we can host there.";
  const earlier = "Okay so the Studio Services work needs to be started still";
  const local = "Can we also start the Studio Services changes locally? Tell the bot.";
  const repeat = "Okay we need the Studio Services work started";
  const start = "Okay so can you have the Studio Services stuff start talk to the bot about what we need and trying to do";
  await post("original", request);
  steer();
  await post("contact", contact);
  await post("packaging", packaging);
  await post("deferral", deferral);
  await post("earlier", earlier);
  await post("local", local);
  await post("repeat", repeat);
  await post("other-ui", "Move the attachment counter. What if we put it in the composer instead?");
  const releaseQuestion = "Also I really need the next version shipped and released so I can start the work in Studio Services. Did you test this to make sure project bots can message other bots?";
  await post("release-question", releaseQuestion);
  await post("start", start);
  const quotes = [request, contact, packaging, earlier, local, repeat, start];
  const note = await f.invoke("tot_message_tot", { kind: "handoff", message: "Help the project bot resume this handoff." }, claims);
  const id = note.result.structuredContent?.id;
  assert.equal(note.result.structuredContent?.queued, true, note.result.content?.[0]?.text);
  await post("unrelated", "The send button is slow.");

  t.mock.method(f.chat, "dispatch", async (work: Parameters<typeof f.chat.dispatch>[0]) => {
    f.store.set("chat-session:session", { ...f.session, activeInputId: work.id });
    f.store.set(`provider-input:${work.id}`, {
      ...f.store.get("provider-input:input"), id: work.id, workId: work.id, messageId: work.id, kind: "notification",
    });
    f.store.set(`chat-message-input:session:${work.id}`, work.id);
    f.store.set(`chat-message-work:session:${work.id}`, work.id);
    f.parent.runs[0]!.userMessageId = work.id;
    f.parent.messages.push(nativeMessage(work.id, { role: "user", createdBy: "agent", runId: "run" }));
  });
  assert.equal(f.chat.personaTot.deliverNext(), true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const reply = "Retry the verified handoff and report the actual receipt.";
  const answered = await f.invoke("tot_act_as", { action: "send", id: sender.id, threadId: source.thread.id, message: reply });
  assert.equal(JSON.parse(answered.result.content[0].text).delivered, true);
  const wake = source.messages.at(-1)!;
  assert.equal(wake.text, reply);
  assert.equal(wake.createdBy, "user", "the transport uses a user-role envelope for Tot's reply");
  assert.equal(f.store.get(`persona-request-kind:${source.thread.id}:${wake.id}`), "continuation");
  assert.match((await send([request, contact, reply])).content[0].text, /complete original user instruction/);
  const noteKey = `persona-tot-message:${id}`;
  const saved = f.store.get<PersonaTotMessage>(noteKey)!;
  assert.equal(saved.sourceWorkId, "start");
  f.store.set(noteKey, { ...saved, sourceWorkId: "unrelated" });
  assert.equal((await send()).isError, true);
  f.store.set(noteKey, saved);
  const replyReceipt = `act-as-delivered:persona-continuation:${id}`;
  const receipt = f.store.get(replyReceipt);
  f.store.delete(replyReceipt);
  assert.equal((await send(quotes)).isError, true);
  f.store.set(replyReceipt, receipt);
  f.store.set(`stop:persona-message-${id}`, true);
  assert.equal((await send(quotes)).isError, true);
  f.store.delete(`stop:persona-message-${id}`);
  f.store.set(`stopped-run:${saved.runId}`, true);
  assert.equal((await send(quotes)).isError, true);
  f.store.delete(`stopped-run:${saved.runId}`);
  const other = source.messages.find((message) => message.text === "The send button is slow.")!;
  for (const changed of ["Pause the Studio Services work.", "What if we deploy instead?", releaseQuestion]) {
    other.text = changed;
    assert.equal((await send(quotes)).isError, true);
  }
  other.text = "The send button is slow.";
  assert.equal(recipientCommands.length, 0);
  const sent = await send();
  assert.equal(sent.structuredContent?.status, "queued", sent.content[0].text);
  const { assignmentId } = sent.structuredContent;
  assert.equal((await send(quotes)).structuredContent?.assignmentId, assignmentId);
  assert.deepEqual(recipientCommands.map(({ text }) => text),
    [[request, contact, packaging, deferral, earlier, local, repeat, start].join("\n\n")]);

  const recipientRun = recipient.runs[0]!;
  recipientRun.status = "running";
  recipient.providerThreads.push({ id: "bot-provider", providerInstanceId: "fixture-provider",
    providerSessionId: "recipient-session" } as ChatProjection["providerThreads"][number]);
  const recipientClaims = { threadId: targetThread, runtimeProviderSessionId: "recipient-session" };
  const status = async () =>
    (await f.invoke("tot_project_assignment", { action: "status", assignmentId }, claims)).result.structuredContent;
  assert.equal((await status())?.status, "accepted");
  const task = { role: "implementation",
    task: "Build a local Rune download page with the App Store button disabled. Defer hosting." };
  f.store.set(`stopped-run:${saved.runId}`, true);
  assert.equal((await status())?.status, "stopped");
  const stopped = await f.invoke("delegate_task", task, recipientClaims);
  assert.match(stopped.result.content?.[0]?.text ?? "", /assignment.*stopped/);
  f.store.delete(`stopped-run:${saved.runId}`);
  const child = await f.invoke("delegate_task", task, recipientClaims);
  assert.equal(child.result.structuredContent?.childThreadId, "child", child.result.content?.[0]?.text);
  assert.equal(actingFor(f.store, { environmentId: "native", threadId: "child" })?.projectId, "studio");
  recipient.subagents.push({
    id: "task", origin: "app_owned", threadId: targetThread, childThreadId: "child",
    runId: recipientRun.id, title: "Local page", status: "running",
  } as ChatSubagent);
  f.projections.set("child", nativeProjection({
    thread: nativeThread("child", { projectId: "studio",
      lineage: { parentThreadId: targetThread, relationshipToParent: "subagent", rootThreadId: targetThread } }),
    runs: [nativeRun("child-run", "child", "running", { delegatedTaskId: "task" })],
  }));
  const followup = { threadId: "child", message: "Keep hosting deferred." };
  assert.equal((await f.invoke("t3_thread_send", followup, claims)).result.isError, true);
  f.store.set("stop:packaging", true);
  const held = await f.invoke("t3_thread_send", followup, recipientClaims);
  assert.match(held.result.content?.[0]?.text ?? "", /assignment.*stopped or held/);
  f.store.delete("stop:packaging");
  assert.equal((await f.invoke("t3_thread_send", followup, recipientClaims)).result.structuredContent?.delivery, "started");
  recipientRun.status = "completed";
  const reports: string[] = [];
  t.mock.method(f.chat, "recordFact", async (fact: { text: string; messageId: string }, guard?: () => void, threadId?: string) => {
    guard?.();
    assert.equal(threadId, source.thread.id);
    reports.push(fact.text);
    return { messageId: fact.messageId };
  });
  const check = () => (delivery as unknown as { check: () => Promise<void> }).check();
  await check();
  assert.deepEqual(reports, []);
  recipient.subagents[0]!.status = "completed";
  recipient.runs.push(nativeRun("recipient-result", targetThread, "completed", { ordinal: 2, userMessageId: "wake" }));
  const outcome = "The local download page is ready. The App Store button is disabled. Nothing was hosted.";
  recipient.messages.push(nativeMessage("wake", {
    threadId: targetThread, runId: "recipient-result", createdBy: "agent", creationSource: "server",
    delegatedCompletion: { parentRunId: recipientRun.id, generation: 1, taskIds: ["task"] },
  }), nativeMessage("outcome", {
    threadId: targetThread, runId: "recipient-result", role: "assistant", text: outcome,
  }));
  await check();
  await check();
  assert.deepEqual(reports, [`[[act-as:${target.id}]]\n\nProject assignment report from Studio Services.\n\n${outcome}`]);
  assert.equal((await status())?.result, outcome);
});

test("persona handoff can recover with a quote from the current user message", async (t) => {
  const f = fixture(t);
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  actAs.save({ id: "research", name: "Research", instructions: "Research the given topic." });
  const delivered = t.mock.fn(async () => ({ delivered: true, threadId: "tot-persona:research" }));
  actAs.delivery = { send: delivered, read: async () => ({ messages: [] }), working: () => false };
  const handoff = { action: "send", id: "research", message: "Research this topic." };
  const missing = await f.invoke("tot_act_as", handoff);
  assert.equal(missing.result.isError, true);
  assert.match(
    missing.result.content[0].text,
    /evidence is missing.*retry with a contiguous quote/,
  );
  const mismatched = await f.invoke("tot_act_as", { ...handoff, evidence: "Previous request" });
  assert.equal(mismatched.result.isError, true);
  assert.match(
    mismatched.result.content[0].text,
    /evidence does not match the current user message/,
  );
  assert.equal(delivered.mock.callCount(), 0);
  const accepted = await f.invoke("tot_act_as", {
    ...handoff,
    evidence: "Ask Grok to research this",
  });
  assert.notEqual(accepted.result.isError, true, accepted.result.content[0].text);
  assert.equal(delivered.mock.callCount(), 1);
});

test("a persona instruction save works after a read-only steer and still needs a current run", async (t) => {
  const f = fixture(t);
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  const saved = actAs.save({
    id: "fantasy", name: "Fantasy Manager", description: "Reviews rosters.",
    instructions: "Use Sleeper.", capabilities: ["Fantasy football"],
  });
  const request = "Use Covers for player stats. Keep using Sleeper.";
  f.store.put("work", { ...f.chat.work("input")!, request });
  f.store.set("provider-input:input", { ...f.store.get("provider-input:input")!, nativeClient: true });
  const { observeRequest } = await import("../src/chat/requests.ts");
  observeRequest(f.store, f.session, "input", "run");
  f.parent.messages.push(
    nativeMessage("input", { runId: "run", text: request }),
    nativeMessage("steer", { runId: "run", text: "What are the full instructions?", createdAt: "2026-10-20T00:00:01Z" }),
  );
  const change = {
    action: "save", id: saved.id, name: saved.name, description: saved.description,
    instructions: "Use Sleeper and Covers.", evidence: request,
  };

  await f.invoke("tot_act_as", { action: "get", id: saved.id });
  assert.equal(f.chat.requireSession().activeInputId, "steer");
  const result = await f.invoke("tot_act_as", change);
  assert.notEqual(result.result.isError, true, result.result.content[0].text);
  assert.equal(actAs.get(saved.id).instructions, change.instructions);
  assert.deepEqual(actAs.get(saved.id).capabilities, saved.capabilities);

  // Tot may save a persona without quoting the request; deleting one still needs the user's words.
  assert.notEqual((await f.invoke("tot_act_as", { ...change, evidence: "Use Covers for team stats." })).result.isError, true);
  assert.equal((await f.invoke("tot_act_as", { ...change, action: "delete" })).result.isError, true);
  const differentRun = { ...change, instructions: "Do not save." };
  f.store.set("stop:input", { requestedAt: "now" });
  assert.equal((await f.invoke("tot_act_as", differentRun)).result.isError, true);
  assert.equal(actAs.get(saved.id).instructions, change.instructions);
});

test("a rewritten project handoff retains its verified user wording for worker control", async (t) => {
  const f = fixture(t);
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  f.store.set("connection", { environmentId: "native", owner: "tot" });
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("discovery", {
    projects: [{ id: "project", title: "Calendar", workspaceRoot: f.directory }],
  });
  const delivered = t.mock.fn<NonNullable<typeof actAs.delivery>["send"]>(async () => ({
    delivered: true, threadId: "tot-project-bot:calendar",
  }));
  actAs.delivery = { send: delivered, read: async () => ({ messages: [] }), working: () => false };
  await actAs.command({
    action: "send",
    id: "project:project",
    message: "Run the assigned investigation, preserving scope.",
    evidence: "Ask Grok to research this",
  }, "input");
  assert.equal(delivered.mock.calls[0]?.arguments[5]?.workerControlEvidence, "Ask Grok to research this");
  assert.equal(delivered.mock.calls[0]?.arguments[5]?.workerBriefEvidence, "Ask Grok to research this");
  await actAs.command({
    action: "send",
    id: "project:project",
    message: "Run the assigned investigation, preserving scope.",
    evidence: "I authorize a different change",
  }, "input");
  assert.equal(delivered.mock.calls[1]?.arguments[5]?.workerControlEvidence, undefined);
  assert.equal(delivered.mock.calls[1]?.arguments[5]?.workerBriefEvidence, undefined);
  await actAs.command({
    action: "send",
    id: "project:project",
    message: "Run the assigned investigation, preserving scope.",
    evidence: "research this",
  }, "input");
  assert.equal(delivered.mock.calls[2]?.arguments[5]?.workerControlEvidence, "research this");
  assert.equal(delivered.mock.calls[2]?.arguments[5]?.workerBriefEvidence, undefined);

  const approvals = ["Open a PR for this fix.", "Do not merge or release."];
  f.store.put("work", {
    ...f.store.all("work", "id=?", "input")[0]!,
    request: [approvals[0], "Unrelated chat about another project.", approvals[1]].join("\n"),
  });
  const send = { action: "send", id: "project:project", message: "Fix the total and verify the preview.", evidence: approvals[0] };
  await actAs.command({ ...send, userEvidence: approvals }, "input");
  assert.equal(delivered.mock.calls[3]?.arguments[1], send.message);
  assert.deepEqual(delivered.mock.calls[3]?.arguments[5]?.workerBriefEvidence, approvals);
  assert.equal(delivered.mock.calls[3]?.arguments[5]?.workerControlEvidence, undefined);
  assert.throws(() => actAs.command({ ...send, userEvidence: [approvals.join("\n")] }, "input"), /exact complete lines/);
  await actAs.command({ ...send, userEvidence: [] }, "input");
  assert.equal(delivered.mock.calls[4]?.arguments[5]?.workerBriefEvidence, undefined);
  assert.equal(delivered.mock.calls[4]?.arguments[5]?.workerControlEvidence, undefined);
  f.store.put("work", { ...f.store.all("work", "id=?", "input")[0]!, request: "1 more" });
  const nextBatch = { action: "send", id: "project:project", message: "Create three additional stories." };
  await actAs.command(nextBatch, "input");
  const options = delivered.mock.calls[5]?.arguments[5];
  assert.equal(options?.currentUserRequest, true);
  assert.equal(options?.workerControlEvidence, undefined);
  assert.equal(options?.workerBriefEvidence, undefined);
  await actAs.command(nextBatch, "background");
  assert.equal(delivered.mock.calls[6]?.arguments[5]?.currentUserRequest, undefined);
});

test("the native Tot gateway routes an authorized specialist request and honors explicit choice", async (t) => {
  const f = fixture(t);
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  actAs.save({ id: "analyst", name: "Analyst", capabilities: ["risk analysis"], instructions: "Analyze." });
  actAs.save({ id: "designer", name: "Designer", capabilities: ["accessibility"], instructions: "Review UI." });
  const request = "Review the accessibility of this dialog.";
  f.store.put("work", { ...f.store.all("work", "id=?", "input")[0]!, request });
  const send = t.mock.fn(async (_id: string, _message: string) => ({ delivered: true }));
  actAs.delivery = { send, read: async () => ({ messages: [] }), working: () => false };
  const automatic = await f.invoke("tot_act_as", { action: "send", message: request, evidence: request });
  assert.notEqual(automatic.result.isError, true, automatic.result.content?.[0]?.text);
  assert.deepEqual(send.mock.calls[0]?.arguments.slice(0, 2), ["designer", request]);
  const explicit = await f.invoke("tot_act_as", { action: "send", id: "analyst", message: request, evidence: request });
  assert.notEqual(explicit.result.isError, true, explicit.result.content?.[0]?.text);
  assert.equal(send.mock.calls[1]?.arguments[0], "analyst");
  actAs.delete("designer");
  await f.invoke("tot_act_as", { action: "send", message: request, evidence: request });
  assert.equal(send.mock.callCount(), 2, "an inconclusive route does not dispatch");
});

test("routine tools survive a failed external catalog in Main Tot and registered personas", async (t) => {
  const f = fixture(t);
  f.chat.routines = {} as never;
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  actAs.save({ id: "analyst", name: "Analyst", instructions: "Inspect my routines." });
  const threadId = "tot-persona:analyst";
  actAs.bindThread("analyst", threadId);
  f.chat.appConnections = { tools: () => { throw new Error("Apps discovery disconnected"); } } as never;
  t.mock.method(f.chat.nativeMcp, "catalog", async () => {
    throw new Error("Native discovery disconnected");
  });
  t.mock.method(f.chat.workerMcp, "tools", async () => {
    throw new Error("Project discovery disconnected");
  });
  for (const claims of [{}, { threadId }]) {
    const { result } = await f.invoke(undefined, {}, claims);
    const names = result.tools.map((tool: { name: string }) => tool.name);
    assert.ok(names.includes("tot_routine"));
    assert.ok(!names.includes("delegate_task"), "missing equipment is not advertised as available");
    assert.equal(names.includes("tot_requests"), !claims.threadId, "persona gains no Main Tot scope");
  }
});

test("registered personas have native browser tools with exact per-request device and session scope", async (t) => {
  const f = fixture(t);
  f.chat.routines = {} as never;
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  actAs.save({ id: "fantasy", name: "Fantasy Manager", instructions: "Review the team." });
  const threadId = "tot-persona:fantasy";
  actAs.bindThread("fantasy", threadId);
  const projection = nativeProjection({
    thread: nativeThread(threadId, {
      projectId: "scratch",
      createdBy: "user",
      creationSource: "server",
    }),
    runs: [
      nativeRun("persona-run", threadId, "running", {
        userMessageId: "persona-message",
        providerThreadId: "persona-provider",
      }),
    ],
    providerThreads: [
      {
        id: "persona-provider",
        providerInstanceId: "grok",
        providerSessionId: "persona-session",
      } as ChatProjection["providerThreads"][number],
    ],
  });
  f.projections.set(threadId, projection);
  const claims = {
    threadId,
    providerInstanceId: "grok",
    runtimeProviderSessionId: "persona-session",
  };
  const routed: unknown[][] = [];
  const managed: unknown[][] = [];
  let controlGeneration = 1;
  let secretCalls = 0;
  f.chat.nativeMcp.browsers = {
    ownsCreatedTab: (client: string, thread: string, tabId: string, owner: string) =>
      client === "device-one" && thread === threadId && tabId === "persona-tab" && owner === threadId,
    pin: async (client: string, thread: string, tabId: string) => {
      assert.deepEqual([client, thread, tabId], ["device-one", threadId, "persona-tab"]);
      return {
        run: async (name: string, args: { expression?: string }) => {
          if (name === "preview_status") return {
            structuredContent: {
              url: "https://example.test/login", loading: false,
              control: { owner: "agent", ownedByCaller: true, generation: controlGeneration },
            },
          };
          if (args.expression?.includes("fixture-password")) secretCalls++;
          return { structuredContent: { value: 123 } };
        },
      };
    },
    manage: async (...args: unknown[]) => {
      managed.push(args.slice(0, 4));
      return { content: [] };
    },
    call: async (...args: unknown[]) => {
      routed.push(args.slice(0, 4));
      return { content: [], structuredContent: { tabId: "persona-tab" } };
    },
    callHost: async () => {
      throw new Error("A persona must never fall back to the host browser.");
    },
  } as never;
  actAs.delivery = {
    read: async () => ({
      threadId,
      messages: [{ from: "Fantasy Manager", text: "Roster reviewed." }],
    }),
    send: async () => ({ delivered: true, threadId }),
    working: () => false,
  };
  const read = await f.invoke("tot_act_as", { action: "read", id: "fantasy" });
  assert.notEqual(
    read.result.isError,
    true,
    "Tot can inspect a persona's work without write evidence",
  );
  f.store.set("work-client:input", { browserClientId: "device-one" });
  f.chat.nativeMcp.bindPersonaBrowser(threadId, "persona-message", "input");
  const listed = await f.invoke(undefined, {}, claims);
  assert.notEqual(
    listed.result.isError,
    true,
    "The backend's user-created persona record must retain its tools",
  );
  const tools = listed.result.tools;
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_browser_open"));
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_browser_request_sign_in"));
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_routine"));
  assert.ok(!tools.some((tool: { name: string }) => tool.name === "tot_remember"));
  const card = Promise.withResolvers<void>();
  t.mock.method(f.chat, "notify", () => {
    if (f.chat.nativeMcp.browserSignIns.view().length) card.resolve();
  });
  const signIn = f.invoke("tot_browser_request_sign_in", {
    tabId: "persona-tab", kind: "password", secretSelector: "input[type=password]",
  }, claims);
  await Promise.race([card.promise, signIn.then(({ result }) => {
    throw new Error(JSON.stringify(result));
  })]);
  const [request] = f.chat.nativeMcp.browserSignIns.view();
  assert.equal(request.origin, "https://example.test");
  controlGeneration++;
  await f.chat.nativeMcp.browserSignIns.answer({
    id: request.id, action: "submit", secret: "fixture-password",
  }, () => {});
  assert.equal(secretCalls, 0, "a tab whose control changed never receives a credential");
  assert.deepEqual(JSON.parse((await signIn).result.content[0].text), { status: "unavailable" });
  projection.thread.createdBy = "system";
  const systemTools = (await f.invoke(undefined, {}, claims)).result.tools;
  assert.ok(systemTools.some((tool: { name: string }) => tool.name === "tot_browser_open"));
  projection.thread.createdBy = "user";
  assert.notEqual(
    (await f.invoke("tot_browser_open", { url: "https://sleeper.com" }, claims)).result.isError,
    true,
  );
  assert.deepEqual(routed[0], [
    "device-one",
    threadId,
    "preview_open",
    { url: "https://sleeper.com" },
  ]);
  await f.invoke("tot_browser_list", {}, claims);
  await f.invoke(
    "tot_browser_close",
    { tabRef: "fresh-mac-reference", userAuthorized: true },
    claims,
  );
  assert.deepEqual(
    managed.map((call) => call.slice(0, 3)),
    [
      ["device-one", threadId, "preview_list"],
      ["device-one", threadId, "preview_close"],
    ],
  );
  // Routine occurrences retain the exact device even after the old request binding expires.
  f.store.set("work-client:input", null);
  f.chat.nativeMcp.bindPersonaBrowser(threadId, "persona-message", "input");
  await f.invoke("tot_browser_open", {}, claims);
  assert.equal(routed.at(-1)?.[0], "device-one");
  routed.pop();
  // A queued request from another computer must not redirect the currently running persona.
  f.store.set("work-client:other-input", { browserClientId: "device-two" });
  f.chat.nativeMcp.bindPersonaBrowser(threadId, "queued-message", "other-input");
  await f.invoke("tot_browser_open", { url: "https://sleeper.com" }, claims);
  assert.equal(routed[1]?.[0], "device-one");
  Object.assign(f.chat.nativeMcp.browsers!, {
    workerTabClient: (_thread: string, tab: string) =>
      tab === "persona-tab" ? "device-one" : undefined,
  });
  // Only an accepted steer in this same run may select the follow-up's device.
  projection.messages.push(nativeMessage("queued-message", { threadId, runId: "persona-run" }));
  await f.invoke("tot_browser_open", { url: "https://sleeper.com" }, claims);
  assert.equal(routed.at(-1)?.[0], "device-two");
  await f.invoke("tot_browser_open", { tabId: "persona-tab" }, claims);
  assert.equal(routed.at(-1)?.[0], "device-one");
  projection.messages.pop();
  // A phone/PWA has no local native browser; its persona can use a connected workstation.
  f.store.set("work-client:input", { nativePreview: false });
  let availableBrowser = "linux-host";
  Object.assign(f.chat.nativeMcp.browsers!, { backgroundClientId: () => availableBrowser });
  f.chat.nativeMcp.bindPersonaBrowser(threadId, "persona-message", "input");
  assert.notEqual(
    (await f.invoke("tot_browser_open", { url: "https://sleeper.com" }, claims)).result.isError,
    true,
  );
  assert.equal(routed.at(-1)?.[0], "linux-host");
  availableBrowser = "other-desktop";
  await f.invoke("tot_browser_status", {}, claims);
  assert.equal(
    routed.at(-1)?.[0],
    "linux-host",
    "the same persona request retains its chosen background browser",
  );
  // A recurring background request can outlive the desktop registration it cached.
  f.store.set(`persona-request-kind:${threadId}:persona-message`, "routine");
  let connected = true;
  Object.assign(f.chat.nativeMcp.browsers!, {
    available: (id: string) => id === "linux-host" && connected,
    backgroundClientId: (hostOnly: boolean) => {
      assert.equal(hostOnly, true);
      return "replacement-host";
    },
  });
  assert.notEqual((await f.invoke("tot_browser_open", {}, claims)).result.isError, true);
  assert.equal(routed.at(-1)?.[0], "linux-host");
  connected = false;
  await f.invoke("tot_browser_open", { url: "https://example.test" }, claims);
  assert.equal(routed.at(-1)?.[0], "replacement-host");
  assert.deepEqual(f.store.get("background-browser-route:input"), { binding: "device", clientId: "replacement-host" });
  f.store.set(`persona-request-kind:${threadId}:persona-message`, "user");
  Object.assign(f.chat.nativeMcp.browsers!, { available: () => true });
  // Missing provenance fails closed; a late input link repairs this same request without a restart.
  f.chat.nativeMcp.bindPersonaBrowser(threadId, "persona-message", "late-input");
  assert.equal((await f.invoke("tot_browser_open", {}, claims)).result.isError, true);
  f.store.set("work-client:late-input", { browserClientId: "device-two" });
  await f.invoke("tot_browser_open", {}, claims);
  assert.equal(routed.at(-1)?.[0], "device-two");
  f.store.set("work-client:late-input", { browserClientId: "disconnected:device-two" });
  assert.equal((await f.invoke("tot_browser_open", {}, claims)).result.isError, true);
  assert.equal(
    (await f.invoke("tot_browser_open", {}, { ...claims, runtimeProviderSessionId: "wrong" }))
      .result.isError,
    true,
  );
  f.store.set("stopped-run:persona-run", { requestedAt: "fixture" });
  assert.equal((await f.invoke("tot_browser_open", {}, claims)).result.isError, true);
  f.store.set("stopped-run:persona-run", null);
  projection.thread.projectId = "foreign-project";
  assert.equal((await f.invoke("tot_browser_open", {}, claims)).result.isError, true);
  projection.thread.projectId = "scratch";
  actAs.delete("fantasy");
  assert.equal((await f.invoke("tot_browser_open", {}, claims)).result.isError, true);
});

test("a scheduled persona keeps its stale browser until explicitly rebound to the Linux host", async (t) => {
  const f = fixture(t);
  const actAs = f.chat.actAs = new ActAs(f.directory, f.store);
  actAs.save({ id: "reviewer", name: "Reviewer", instructions: "Read the fixture page." });
  const threadId = "tot-persona:reviewer";
  actAs.bindThread("reviewer", threadId);
  const run = nativeRun("routine-run", threadId, "running", {
    userMessageId: "routine-input", providerThreadId: "persona-provider",
  });
  f.projections.set(threadId, nativeProjection({
    thread: nativeThread(threadId, { projectId: "scratch", creationSource: "server" }),
    runs: [run],
    providerThreads: [
      { id: "persona-provider", providerInstanceId: "fixture-provider", providerSessionId: "persona-session" },
    ] as ChatProjection["providerThreads"],
  }));
  const claims = { threadId, providerInstanceId: "fixture-provider", runtimeProviderSessionId: "persona-session" };
  const browsers = f.chat.nativeMcp.browsers = new DesktopBrowsers(f.store, f.chat, true);
  const host = browsers.register({
    instanceId: "11111111-1111-4111-8111-111111111111", label: "Linux host", hosting: true, engine: "rune-webkit",
  }, {}, true);
  browsers.register({
    instanceId: "22222222-2222-4222-8222-222222222222", label: "Paired Mac", engine: "rune-webkit",
  }, { device: { deviceId: "mac" } } as never);
  t.mock.method(browsers, "workerTabClient", (_thread: string, tabId?: string) =>
    tabId === "other-request-tab" ? host.clientId : "retired-linux-electron");
  t.mock.method(browsers, "call", async (clientId: string, _thread: string, action: string, { url }: { url: string }) => {
    assert.equal(action, "preview_open");
    const page = { device: browsers.client(clientId).label, url };
    return { content: [{ type: "text", text: JSON.stringify(page) }], structuredContent: page };
  });
  const source = { clientId: "old-window", bootId: "old-boot", browserClientId: "retired-linux-electron" };
  f.store.set("work-client:original-schedule", source);
  f.store.set(`persona-request-kind:${threadId}:routine-input`, "routine");
  f.chat.nativeMcp.bindPersonaBrowser(threadId, "routine-input", "original-schedule");
  const url = "https://example.test/routine";
  const open = async (tabId?: string) => (await f.invoke("tot_browser_open", { url, tabId }, claims)).result;
  assert.match((await open()).content[0].text, /not registered with the host/);
  assert.match((await open("other-request-tab")).content[0].text, /not registered with the host/,
    "a legacy routine cannot select another request's browser through an owned tab");

  run.userMessageId = "rebound-occurrence";
  f.store.set(`persona-request-kind:${threadId}:rebound-occurrence`, "routine");
  f.chat.nativeMcp.bindPersonaBrowser(threadId, "rebound-occurrence", "original-schedule", host.clientId);
  assert.deepEqual((await open()).structuredContent, { device: "Linux host", url });
  assert.deepEqual((await open("saved-electron-tab")).structuredContent, { device: "Linux host", url },
    "an old tab ID cannot route the rebound occurrence back to its retired profile");
  assert.deepEqual(f.store.get("work-client:original-schedule"), source);
  run.userMessageId = "unbound-occurrence";
  f.store.set(`persona-request-kind:${threadId}:unbound-occurrence`, "routine");
  f.store.set(`desktop-browser-thread:${threadId}`, { binding: "device", clientId: host.clientId });
  assert.match((await open("other-request-tab")).content[0].text, /no usable device binding/);
  run.userMessageId = "routine-input";
  assert.match((await open()).content[0].text, /not registered with the host/);
});

test("native child activity does not quarantine the parent or prevent steering", async (t) => {
  const f = fixture(t);
  f.chat.receiveNativeChildren([
    {
      id: "task",
      threadId: "thread",
      runId: "run",
      origin: "provider_native",
      status: "running",
    } as ChatSubagent,
  ]);
  assert.equal(f.chat.requireSession().state, "running");
  assert.notEqual(f.chat.requireSession().nativeChildGate, true);
  const steer = t.mock.method(f.chat, "sendSteering", async () => {});
  assert.equal(
    (await f.chat.submit("Correct the research focus", "steering-correction-001")).status,
    "sending",
  );
  assert.equal(steer.mock.callCount(), 1);
});

test("only a verified V2 completion receipt can resume Tot tools, and original stops survive", async (t) => {
  const f = fixture(t);
  const delivery = { generation: 1, messageId: "completion", taskIds: ["task"] };
  f.chat.receiveRun(
    nativeRun("run", "thread", "completed", {
      userMessageId: "input",
      delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery },
    }),
  );
  const message = nativeMessage("completion", {
    id: "completion",
    role: "user",
    createdBy: "agent",
    creationSource: "server",
    threadId: "thread",
    runId: "result-run",
    text: "Delegated task completed.",
    delegatedCompletion: { parentRunId: "run", generation: 1, taskIds: ["task"] },
  });
  f.chat.adoptNativeMessage({
    ...message,
    delegatedCompletion: { ...message.delegatedCompletion!, generation: 2 },
  });
  assert.equal(f.store.get("chat-message-work:session:completion"), null);
  f.chat.receive({
    kind: "event",
    sequence: 1,
    event: { type: "message.updated", payload: message },
  });
  assert.equal(f.store.get("chat-native-completion:completion")?.sourceWorkId, "input");
  assert.equal(f.store.get("chat-cursor:session"), 1);
  const resumed = nativeRun("result-run", "thread", "running", {
    userMessageId: "completion",
    providerThreadId: "provider-thread",
  });
  f.parent.runs.push(resumed);
  f.chat.receiveRun(resumed);
  assert.ok((await f.invoke("task_status", { taskId: "task" })).result);
  f.store.set("stop:input", { requestedAt: "2026-10-20" });
  assert.match(
    (await f.invoke("delegate_task", { task: "Unrelated" })).result.content[0].text,
    /original request is stopped/,
  );
});

test("a delegated completion carries promised preview work until the final coordinator turn succeeds", (t) => {
  const f = fixture(t);
  // eslint-disable-next-line unicorn/no-thenable -- `then` is the task-then record's follow-up step string, not a promise method
  const receipt = {
    // Persisted follow-through text, never a Promise callback.
    // oxlint-disable-next-line unicorn/no-thenable
    then: "Open the combined local preview",
    sourceWorkId: "input",
    recordedAt: "today",
  };
  // Persisted follow-through text, never a Promise callback.
  // oxlint-disable-next-line unicorn/no-thenable
  f.store.set("task-then:input", receipt);
  f.store.set("provider-input:input", {
    ...f.store.get("provider-input:input"),
    promisedSteps: [{ taskId: "input", receipt }],
  });
  const delivery = { generation: 1, messageId: "completion", taskIds: ["task"] };
  f.chat.receiveRun(
    nativeRun("run", "thread", "completed", {
      userMessageId: "input",
      delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery },
    }),
  );
  // Persisted follow-through text, never a Promise callback.
  // oxlint-disable-next-line unicorn/no-thenable
  assert.deepEqual(f.store.get("task-then:input"), receipt);
  f.chat.adoptNativeMessage(
    nativeMessage("completion", {
      role: "user",
      createdBy: "agent",
      creationSource: "server",
      threadId: "thread",
      runId: "run",
      text: "Delegated result",
      delegatedCompletion: { parentRunId: "run", generation: 1, taskIds: ["task"] },
    }),
  );
  assert.deepEqual(f.store.get("provider-input:completion")?.promisedSteps, [
    { taskId: "input", receipt },
  ]);
  f.chat.receiveRun(
    nativeRun("result-run", "thread", "completed", { userMessageId: "completion" }),
  );
  // Persisted follow-through text, never a Promise callback.
  // oxlint-disable-next-line unicorn/no-thenable
  assert.equal(f.store.get("task-then:input"), null);
});

test("retained child result reads survive a request check and restart without reopening execution", async (t) => {
  const f = fixture(t);
  f.store.set("chat-run:session:run", { id: "run", userMessageId: "input", status: "completed" });
  f.chat.receiveNativeChildren([
    {
      id: "task",
      origin: "app_owned",
      threadId: "thread",
      runId: "run",
      childThreadId: "child",
      status: "completed",
      result: "The original Grok result",
    } as ChatSubagent,
  ]);
  f.store.set("work-kind:input", "request-control");
  // Reproduce the authority mismatch: the original request belongs to a prior run.
  f.chat.saveSession({ ...f.session, activeRunId: "continuation" });
  f.parent.runs[0]!.status = "completed";
  f.store.set("provider-input:input", {
    ...f.store.get("provider-input:input")!,
    runId: "continuation",
  });
  f.parent.runs.push(
    nativeRun("continuation", "thread", "running", {
      userMessageId: "input",
      providerThreadId: "provider-thread",
    }),
  );
  const read = await f.invoke("task_status", { taskId: "task" });
  assert.notEqual(read.result.isError, true, JSON.stringify(read));
  assert.equal(read.result.structuredContent.summary, "The original Grok result");
  assert.equal(read.result.structuredContent.sourceWorkId, "input");
  assert.equal(f.nativeCalls.length, 1);
  f.store.set("stop:input", { requestedAt: "fixture" });
  const Native = f.chat.nativeMcp
    .constructor as typeof import("../src/chat/native-mcp.ts").NativeMcp;
  f.chat.nativeMcp = new Native(f.chat);
  const again = await f.invoke("task_status", { taskId: "task" });
  assert.equal(again.result.structuredContent.summary, "The original Grok result");
  assert.ok(f.store.get("stop:input"));
  const denied = await f.invoke("delegate_task", { task: "Do new work" });
  assert.equal(denied.result.isError, true);
  assert.equal((await f.invoke("task_status", { taskId: "foreign-task" })).result.isError, true);
  assert.ok(
    (await f.invoke("task_status", { taskId: "task" }, { environmentId: "foreign" })).error,
  );
});

test("disconnected regular T3 blocks project work while Tot native research remains usable", async (t) => {
  const f = fixture(t);
  const { WorkerMcp } = await import("../src/chat/worker-mcp.ts");
  f.chat.workerMcp = new WorkerMcp(f.chat);
  assert.equal(f.chat.worker.connection(), null);
  const launch = await f.invoke("worker_t3_thread_launch", {
    projectId: "project",
    message: "Do work",
  });
  assert.equal(launch.result.isError, true);
  assert.match(launch.result.content[0].text, /T3 Code is not connected/);
  const research = await f.invoke("delegate_task", {
    task: "Research only",
    clientRequestId: "research-after-disconnect",
    target: { providerInstanceId: "grok", model: "grok-4.7" },
  });
  assert.notEqual(research.result.isError, true);
  assert.equal(research.result.structuredContent.taskId, "task");
});

test("an unready Tot project backend does not blame external T3 Code", async (t) => {
  const f = fixture(t);
  const { Connections } = await import("../src/connections.ts");
  const { WorkerMcp } = await import("../src/chat/worker-mcp.ts");
  f.chat.worker.roles = new Connections(f.chat.store, { ownedProjects: true });
  f.chat.workerMcp = new WorkerMcp(f.chat);
  const launch = await f.invoke("worker_t3_thread_launch", {
    projectId: "project",
    message: "Do work",
  });
  assert.equal(launch.result.isError, true);
  assert.equal(
    launch.result.content[0].text,
    "Tot’s project backend is not ready. Check Tot on the host and try again.",
  );
});

const full = (revision: string) => ({ providers: ["codex", "claude"], revision });

test("a repeated native catalog read returns one small marker, and fresh, a new run, a change or an error return the full catalog", async (t) => {
  const f = fixture(t);
  const list = await f.invoke();
  const advertised = list.result.tools.find(
    (tool: { name: string }) => tool.name === "orchestrator_capabilities",
  );
  assert.deepEqual(Object.keys(advertised.inputSchema.properties), ["search", "fresh"]);
  assert.match(advertised.description, /fresh:true/);
  assert.equal(
    list.result.tools.find((tool: { name: string }) => tool.name === "delegate_task").inputSchema
      .properties.fresh,
    undefined,
  );
  const read = async (args: Record<string, unknown> = {}) =>
    (await f.invoke("orchestrator_capabilities", args)).result.structuredContent;
  assert.deepEqual(await read(), full("v1"));
  const marker = await read();
  assert.equal(marker.unchanged, true);
  assert.equal(marker.providers, undefined);
  assert.ok(JSON.stringify(marker).length < 400);
  assert.deepEqual(await read({ fresh: true }), full("v1"));
  assert.deepEqual(
    f.nativeCalls.map((call) => call.arguments),
    [{}, {}],
    "a warm repeat makes no backend call; fresh is never forwarded",
  );
  assert.deepEqual(
    await read({ search: "other" }),
    full("v1"),
    "other arguments are their own read",
  );
  assert.equal((await read()).unchanged, true);
  f.catalog.revision = "v2";
  assert.deepEqual(
    await read({ fresh: true }),
    full("v2"),
    "fresh explicitly recovers a changed catalog",
  );
  assert.equal((await read()).unchanged, true);
  f.catalog.fail = true;
  const failed = (await f.invoke("orchestrator_capabilities", { fresh: true })).result;
  assert.equal(failed.isError, true);
  f.catalog.fail = false;
  assert.deepEqual(await read(), full("v2"), "an error does not leave a marker behind");
  assert.equal((await read()).unchanged, true);
  f.session.activeRunId = "run-2";
  f.projections.set("thread", {
    ...f.parent,
    runs: [
      nativeRun("run-2", "thread", "running", {
        userMessageId: "input",
        providerThreadId: "provider-thread",
      }),
    ],
  });
  f.store.set("chat-session:session", f.session);
  f.chat.update("input", { run_id: "run-2" });
  f.store.set("work-source:input", { ...f.store.get("work-source:input")!, runId: "run-2" });
  f.store.set("provider-input:input", { ...f.store.get("provider-input:input")!, runId: "run-2" });
  assert.deepEqual(await read(), full("v2"), "a new run starts with the full catalog");
});

test("regular T3 and native catalogs are separate scopes behind the real worker_ route", async (t) => {
  const f = fixture(t);
  const { WorkerMcp } = await import("../src/chat/worker-mcp.ts");
  f.chat.workerMcp = new WorkerMcp(f.chat);
  f.store.set("connection", { environmentId: "regular", credentialId: "credential" });
  f.store.set("discovery", { projects: [{ id: "project", workspaceRoot: "/project" }] });
  const regular = { revision: "r1", seen: [] as unknown[] };
  let lists = 0;
  t.mock.method(f.chat.worker, "rpc", async (method: string, input: Record<string, unknown>) => {
    if (method === "tools/list") {
      lists++;
      return {
        tools: [
          {
            name: "orchestrator_capabilities",
            description: "Regular catalog",
            inputSchema: { type: "object", properties: { search: { type: "string" } } },
          },
        ],
      };
    }
    regular.seen.push(input.arguments);
    return {
      structuredContent: { providers: ["regular"], revision: regular.revision },
      content: [],
    };
  });
  const list = await f.invoke();
  const worker = list.result.tools.find(
    (tool: { name: string }) => tool.name === "worker_orchestrator_capabilities",
  );
  assert.ok(worker.inputSchema.properties.fresh);
  assert.ok(
    list.result.tools.some((tool: { name: string }) => tool.name === "orchestrator_capabilities"),
  );
  const readWorker = async (args: Record<string, unknown> = {}) =>
    (await f.invoke("worker_orchestrator_capabilities", args)).result.structuredContent;
  const readNative = async () =>
    (await f.invoke("orchestrator_capabilities")).result.structuredContent;
  assert.deepEqual(await readNative(), full("v1"));
  assert.deepEqual(
    await readWorker(),
    { providers: ["regular"], revision: "r1" },
    "a native read never stands in for the regular catalog",
  );
  assert.equal((await readWorker()).unchanged, true);
  assert.equal((await readNative()).unchanged, true);
  assert.deepEqual(await readWorker({ fresh: true }), { providers: ["regular"], revision: "r1" });
  assert.deepEqual(regular.seen, [{}, {}]);
  regular.revision = "r2";
  assert.deepEqual(await readWorker({ fresh: true }), { providers: ["regular"], revision: "r2" });
  assert.equal(
    (await readNative()).unchanged,
    true,
    "a regular change leaves the native scope alone",
  );
  const beforeSearch = lists;
  assert.deepEqual(await readWorker({ search: "fixture" }), { providers: ["regular"], revision: "r2" });
  assert.deepEqual(regular.seen.at(-1), { search: "fixture" });
  assert.equal(lists - beforeSearch, 0, "search reuses the already verified current backend schema");
});

test("Main cannot infer persona browser availability from an unbound notification", async (t) => {
  const f = fixture(t);
  f.chat.nativeMcp.browsers = new DesktopBrowsers(f.store, f.chat, true);
  f.store.set("work-kind:input", "persona-message");
  const status = await f.invoke("tot_browser_open", {});
  assert.match(status.result.content[0].text, /notification has no browser of its own/);
});

test("main-chat routine browsing uses the creation device until a future occurrence is explicitly rebound", async (t) => {
  const f = fixture(t);
  f.store.set("work-kind:input", "routine-control");
  f.store.set("routine-browser:input", { sourceWorkId: "schedule-creation" });
  f.store.set("work-client:schedule-creation", {
    clientId: "mac-window", bootId: "fixture", browserClientId: "mac", nativePreview: true,
  });
  const routed: string[] = [];
  f.chat.nativeMcp.browsers = {
    call: async (client: string) => {
      routed.push(client);
      return { content: [] };
    },
    callHost: async () => assert.fail("an unrelated host profile is not a fallback"),
  } as never;
  const open = () => f.invoke("tot_browser_open", {});
  assert.notEqual((await open()).result.isError, true);
  assert.deepEqual(routed, ["mac"]);
  f.store.set("routine-browser:input", { sourceWorkId: "schedule-creation", browserClientId: "linux" });
  assert.notEqual((await open()).result.isError, true);
  assert.deepEqual(routed, ["mac", "linux"]);
});

test("native browser calls and delegated children retain the requesting desktop", async (t) => {
  const f = fixture(t);
  f.store.set("work-client:input", { browserClientId: "mac-device" });
  const routes: { client: string; thread: string; name: string }[] = [];
  f.chat.nativeMcp.browsers = {
    call: async (client: string, thread: string, name: string) => {
      routes.push({ client, thread, name });
      return { content: [] };
    },
    callHost: async () => {
      throw new Error("Must not use the Linux host browser");
    },
  } as unknown as import("../src/desktop-browser.ts").DesktopBrowsers;
  const opened = await f.invoke("preview_open", { url: "https://example.com" });
  assert.notEqual(opened.result.isError, true, JSON.stringify(opened));
  assert.deepEqual(routes, [{ client: "mac-device", thread: "thread", name: "preview_open" }]);
  await f.invoke("delegate_task", {
    task: "Inspect the page",
    clientRequestId: "browser-child",
    mode: "async",
  });
  assert.deepEqual(f.store.get("desktop-browser-thread:child"), {
    binding: "device",
    clientId: "mac-device",
  });
});

test("background delegation retains the request after its turn and returns the original owner", async (t) => {
  const { observeRequest, settleRequests } = await import("../src/chat/requests.ts");
  const f = fixture(t);
  observeRequest(f.store, f.session, "input", "run");
  const accepted = await f.invoke("delegate_task", {
    task: "Research a bounded question",
    mode: "async",
    clientRequestId: "background-1",
  });
  assert.equal(accepted.result.structuredContent.sourceWorkId, "input");
  assert.equal(f.store.get("chat-retained-request:input")?.retained, true);
  settleRequests(f.store, f.session, "run", "completed");
  assert.equal(f.store.get("chat-retained-request:input")?.status, "pending");
  assert.equal(
    f.store.get("chat-request-review:session:run"),
    null,
    "native completion wakes Tot; do not schedule a polling turn",
  );
  assert.deepEqual(f.chat.nativeMcp.requestChildren("input"), {
    items: [{ taskId: "task", childThreadId: "child" }],
    hasMore: false,
  });
  assert.deepEqual(f.chat.nativeMcp.requestChildren("unrelated").items, []);
  assert.equal(
    (await f.invoke("task_status", { taskId: "task" })).result.structuredContent.sourceWorkId,
    "input",
  );
});

test("two in-flight accepted children keep their original owner through a new user message and router restart", async (t) => {
  const { observeRequest } = await import("../src/chat/requests.ts");
  const f = fixture(t);
  observeRequest(f.store, f.session, "input", "run");
  const original = f.chat.nativeMcp.client({});
  const releases: (() => void)[] = [];
  let bothStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    bothStarted = resolve;
  });
  const client = {
    rpc: async (method: string, input: any, timeout?: number) => {
      if (method !== "tools/call" || input.name !== "delegate_task")
        return original.rpc(method, input, timeout);
      await new Promise<void>((resolve) => {
        releases.push(resolve);
        if (releases.length === 2) bothStarted();
      });
      const id = input.arguments.clientRequestId;
      return {
        structuredContent: {
          taskId: `task-${id}`,
          childThreadId: `child-${id}`,
          status: "running",
        },
      };
    },
  };
  t.mock.method(f.chat.nativeMcp, "client", () => client);
  const first = f.invoke("delegate_task", {
    task: "First research",
    mode: "async",
    clientRequestId: "first",
  });
  const second = f.invoke("delegate_task", {
    task: "Second research",
    mode: "async",
    clientRequestId: "second",
  });
  await started;
  f.chat.receiveMessage(
    nativeMessage("question", {
      threadId: "thread",
      runId: "run",
      role: "user",
      createdBy: "user",
      creationSource: "web",
      text: "A quick unrelated question",
    }),
  );
  for (const release of releases) release();
  for (const result of await Promise.all([first, second]))
    assert.equal(result.result.structuredContent.sourceWorkId, "input");
  const Native = f.chat.nativeMcp
    .constructor as typeof import("../src/chat/native-mcp.ts").NativeMcp;
  f.chat.nativeMcp = new Native(f.chat);
  assert.deepEqual(
    f.chat.nativeMcp
      .requestChildren("input")
      .items.map((child) => child.taskId)
      .sort(),
    ["task-first", "task-second"],
  );
  assert.deepEqual(f.chat.nativeMcp.requestChildren("question").items, []);
  assert.equal(releases.length, 2, "two accepted dispatches, with no replay after restart");
});

test("request tools reuse the gateway projection instead of fetching authority twice", async (t) => {
  const { observeRequest } = await import("../src/chat/requests.ts");
  const f = fixture(t);
  f.store.set("provider-input:input", {
    ...f.store.get("provider-input:input"),
    nativeClient: true,
  });
  observeRequest(f.store, f.session, "input", "run");
  const reads = t.mock.method(f.chat.rpc, "request");
  const reconcile = f.chat.requestToolCall.bind(f.chat);
  const oldPath = t.mock.method(f.chat, "requestToolCall", (sessionId: string, args: unknown) =>
    reconcile(sessionId, args),
  );
  assert.notEqual((await f.invoke("tot_requests", { action: "read" })).result.isError, true);
  assert.equal(reads.mock.callCount(), 2, "baseline without projection reuse");
  oldPath.mock.restore();
  const before = reads.mock.callCount();
  const result = await f.invoke("tot_requests", {
    action: "retain",
    reason: "Deliver the requested investigation.",
  });
  assert.notEqual(result.result.isError, true, JSON.stringify(result));
  assert.equal(reads.mock.callCount() - before, 1);
  assert.equal(f.store.get("chat-retained-request:input")?.retained, true);
});

test("focused child ownership supersedes early projections but cannot be reassigned by a later request", async (t) => {
  const f = fixture(t);
  f.store.set("chat-child-receipt:task", {
    taskId: "task",
    childThreadId: "child",
    sessionId: "session",
    environmentId: "native",
    threadId: "thread",
    sourceWorkId: "early-projection-owner",
  });
  await f.invoke("delegate_task", {
    task: "First request",
    mode: "async",
    clientRequestId: "first",
  });
  assert.equal(
    f.store.get<Record<string, unknown>>("chat-child-receipt:task")?.sourceWorkId,
    "input",
  );
  t.mock.method(f.chat, "source", () => ({ verify: async () => {}, assertCurrent: () => {} }));
  await assert.rejects(
    f.chat.nativeMcp.call(
      { workId: "second-request", sourceWorkId: "input", coordinatorRunId: "run" },
      { nativeAuthorizationHeader: "fixture" },
      "delegate_task",
      { task: "Different request", clientRequestId: "first" },
    ),
    /ownership changed/,
  );
  assert.equal(
    f.store.get<Record<string, unknown>>("chat-child-receipt:task")?.sourceWorkId,
    "input",
  );
  assert.deepEqual(f.chat.nativeMcp.completionWorkIds(["task", "unknown"]), ["input"]);
});

test("verified child completion can reconcile only its original retained request", async (t) => {
  const { observeRequest } = await import("../src/chat/requests.ts");
  const f = fixture(t);
  observeRequest(f.store, f.session, "input", "run");
  f.store.set("work-source:other", { ...f.store.get("work-source:input")!, messageId: "other" });
  observeRequest(f.store, f.session, "other", "run");
  f.store.set("chat-retained-request:other", {
    ...f.store.get("chat-retained-request:other")!,
    retained: true,
    retention: "explicit",
    reason: "Unfinished independent work",
    revision: 1,
  });
  await f.invoke("delegate_task", { task: "Research", mode: "async", clientRequestId: "research" });
  const delivery = { generation: 1, messageId: "completion", taskIds: ["task"] };
  f.chat.receiveRun(
    nativeRun("run", "thread", "completed", {
      userMessageId: "input",
      delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery },
    }),
  );
  f.chat.adoptNativeMessage(
    nativeMessage("completion", {
      id: "completion",
      role: "user",
      createdBy: "agent",
      creationSource: "server",
      threadId: "thread",
      runId: "result-run",
      text: "Background result ready.",
      delegatedCompletion: { parentRunId: "run", generation: 1, taskIds: ["task"] },
    }),
  );
  const resumed = nativeRun("result-run", "thread", "running", {
    userMessageId: "completion",
    providerThreadId: "provider-thread",
  });
  f.parent.runs.push(resumed);
  f.chat.receiveRun(resumed);
  await assert.rejects(
    f.chat.requestToolCall("session", {
      action: "addressed",
      workId: "other",
      revision: 1,
      reason: "Wrong request",
    }),
    /own original requests/,
  );
  await f.chat.requestToolCall("session", {
    action: "addressed",
    workId: "input",
    revision: 1,
    reason: "Reported the verified research result.",
  });
  assert.equal(f.store.get("chat-retained-request:input")?.status, "addressed");
  assert.equal(f.store.get("chat-retained-request:other")?.status, "pending");
  f.chat.receiveRun({ ...resumed, status: "completed" });
  assert.deepEqual(f.store.get("chat-request-review:session:result-run")?.workIds, ["other"]);
  f.store.set("chat-request-review:session:result-run", {
    ...f.store.get("chat-request-review:session:result-run")!,
    phase: "sent",
  });
  f.chat.receiveRun({ ...resumed, status: "completed" });
  assert.equal(f.store.get("chat-request-review:session:result-run")?.phase, "sent");
});

test("a gateway projection can reconcile steering before pinning its invocation", async (t) => {
  const f = fixture(t);
  f.parent.messages.push(nativeMessage("steer", { runId: "run", text: "Also answer this" }));
  const result = await f.invoke("orchestrator_capabilities");
  assert.notEqual(result.result?.isError, true, JSON.stringify(result));
  assert.equal(f.chat.requireSession().activeInputId, "steer");
  assert.deepEqual(result.result.structuredContent.providers, ["codex", "claude"]);
});

test("a project bot call can catch up to its first live run during the source read", async (t) => {
  const f = fixture(t);
  const live = f.chat.requireSession();
  f.chat.saveSession({ ...live, state: "idle", activeInputId: null, activeRunId: null });
  t.mock.method(f.chat.rpc, "request", async () => {
    f.chat.saveSession(live);
    f.chat.adoptNativeMessage(nativeMessage("steer", { runId: "run", text: "the project" }));
    return f.parent;
  });
  const dispatch = t.mock.method(f.chat, "tool", async () => ({ sent: true }));
  const result = await f.invoke("tot_act_as", { action: "send", message: "Check the latest" });
  assert.notEqual(result.result.isError, true, JSON.stringify(result));
  assert.equal(dispatch.mock.callCount(), 1);
});

test("an idle gateway cannot transfer a project bot call to a later run", async (t) => {
  const f = fixture(t);
  const live = f.chat.requireSession();
  f.chat.saveSession({ ...live, state: "idle", activeInputId: null, activeRunId: null });
  t.mock.method(f.chat.rpc, "request", async () => {
    f.chat.saveSession(live);
    return { ...f.parent, runs: f.parent.runs.map((run) => ({
      ...run, startedAt: new Date(Date.now() + 1000).toISOString(),
    })) };
  });
  const dispatch = t.mock.method(f.chat, "tool", async () => ({ sent: true }));
  const result = await f.invoke("tot_act_as", { action: "send", message: "Check the latest" });
  assert.equal(result.result.isError, true);
  assert.equal(dispatch.mock.callCount(), 0);
});

for (const timing of ["stream", "projection"]) {
  for (const scenario of ["missed steer", "unrelated run", "later run", "idle", "pending mismatch"]) {
    test(`gateway handoff ${scenario} via ${timing}`, async (t) => {
      const f = fixture(t);
      const live = f.chat.requireSession();
      const stale = scenario === "missed steer" || scenario === "unrelated run";
      f.chat.saveSession({
        ...live, state: stale ? "running" : "idle",
        activeRunId: stale ? "previous" : null,
        activeInputId: stale ? "previous-input" : scenario === "pending mismatch" ? "pending" : null,
      });
      if (stale) {
        f.parent.runs.unshift(nativeRun("previous", live.threadId, "completed", { ordinal: 0 }));
        f.store.set("chat-run:session:previous", { id: "previous", ordinal: 0, status: "running" });
      }
      if (scenario === "missed steer") {
        f.store.set("provider-input:input", { ...f.store.get("provider-input:input")!,
          delivery: "steer", targetRunId: "previous" });
      }
      if (scenario === "later run") f.parent.runs[0] = {
        ...f.parent.runs[0]!, startedAt: new Date(Date.now() + 60000).toISOString(),
      };
      t.mock.method(f.chat.rpc, "request", async () => {
        if (timing === "stream") {
          if (stale) f.chat.receiveRun(f.parent.runs[0]!);
          f.chat.receiveRun(f.parent.runs.at(-1)!);
        }
        return f.parent;
      });
      const dispatch = t.mock.method(f.chat, "tool", async () => ({ sent: true }));
      const result = await f.invoke("tot_act_as", { action: "send", message: "Check the latest" });
      const expected = scenario === "missed steer" || scenario === "idle";
      assert.equal(dispatch.mock.callCount(), expected ? 1 : 0, JSON.stringify(result));
      assert.equal(result.result.isError === true, !expected);
    });
  }
}

test("a session change during gateway projection still rejects before native dispatch", async (t) => {
  const f = fixture(t);
  t.mock.method(f.chat.rpc, "request", async () => {
    f.chat.saveSession({ ...f.chat.requireSession(), epoch: "different-epoch" });
    return f.parent;
  });
  const result = await f.invoke("delegate_task", { task: "Do not dispatch" });
  assert.equal(result.result?.isError, true);
  assert.match(result.result.content[0].text, /invocation session changed/);
  assert.equal(f.nativeCalls.length, 0);
});

test("same-run steering during a source read preserves an already arriving tool's original owner", async (t) => {
  const f = fixture(t);
  t.mock.method(f.chat.rpc, "request", async () => {
    f.chat.adoptNativeMessage(
      nativeMessage("steer", { runId: "run", text: "Also check yesterday's work" }),
    );
    return f.parent;
  });
  const result = await f.invoke("delegate_task", { task: "Review the original project activity" });
  assert.notEqual(result.result?.isError, true, JSON.stringify(result));
  assert.equal(f.chat.requireSession().activeInputId, "steer");
  assert.equal(result.result.structuredContent.sourceWorkId, "input");
});

test("same-run steering does not override an explicit stop on the original tool request", async (t) => {
  const f = fixture(t);
  t.mock.method(f.chat.rpc, "request", async () => {
    f.chat.adoptNativeMessage(nativeMessage("steer", { runId: "run", text: "A follow-up" }));
    f.store.set("stop:input", { requestedAt: "now" });
    return f.parent;
  });
  assert.equal((await f.invoke("delegate_task", { task: "Do not dispatch" })).result.isError, true);
  assert.equal(f.nativeCalls.length, 0);
});

test("a launch keeps its entry owner when its projection imports a later steering message", async (t) => {
  const f = fixture(t);
  f.parent.messages.push(nativeMessage("steer", { runId: "run", text: "Quick follow-up" }));
  const result = await f.invoke("delegate_task", { task: "Original authorized background work" });
  assert.notEqual(result.result?.isError, true, JSON.stringify(result));
  assert.equal(result.result.structuredContent.sourceWorkId, "input");
  assert.equal((f.store.get("chat-child-receipt:task") as any)?.sourceWorkId, "input");
  assert.equal(f.chat.requireSession().activeInputId, "steer");
});

test("a waiting earlier run does not take the live source from a newer turn", async (t) => {
  const f = fixture(t);
  const waiting = nativeRun("run", "thread", "waiting", {
    userMessageId: "input",
    providerThreadId: "provider-thread",
    ordinal: 1,
  });
  f.parent.runs.splice(0, 1, waiting);
  f.chat.receiveRun(waiting);
  f.chat.adoptNativeMessage(
    nativeMessage("follow-up", {
      runId: "run2",
      text: "Open a PR for this change",
      createdAt: "2026-10-21T00:00:00Z",
    }),
  );
  const live = nativeRun("run2", "thread", "running", {
    userMessageId: "follow-up",
    providerThreadId: "provider-thread",
    ordinal: 2,
  });
  f.parent.runs.push(live);
  f.chat.receiveRun(live);
  // A later update for the parked run, such as its delegated work progressing.
  f.chat.receiveRun({ ...waiting, delegatedCompletion: null });
  const session = f.chat.requireSession();
  assert.equal(session.activeRunId, "run2");
  assert.equal(session.activeInputId, "follow-up");
  assert.equal(session.state, "running");
  assert.doesNotThrow(() =>
    f.chat.source({ workId: "follow-up", coordinatorRunId: "run2" }).assertCurrent(),
  );
  const result = await f.invoke("worker_t3_thread_launch", {
    projectId: "project",
    message: "Open the PR",
  });
  assert.notEqual(result.result?.isError, true, JSON.stringify(result));
  assert.equal(f.workerCalls.length, 1);
});

test("a request check queued behind a genuine user turn cannot take that turn's tools", async (t) => {
  const f = fixture(t);
  const { observeRequest } = await import("../src/chat/requests.ts");
  f.store.set("provider-input:input", { ...f.store.get("provider-input:input"), nativeClient: true });
  observeRequest(f.store, f.session, "input", "run");
  f.store.set("chat-retained-request:input", {
    ...f.store.get("chat-retained-request:input")!,
    retained: true,
    retention: "explicit",
    reason: "The requested research is unfinished.",
    revision: 1,
  });
  const first = nativeRun("run", "thread", "completed", {
    userMessageId: "input",
    providerThreadId: "provider-thread",
    ordinal: 1,
  });
  f.parent.runs.splice(0, 1, first);
  f.chat.receiveRun(first);
  assert.equal(f.store.get("chat-request-review:session:run")?.phase, "pending");
  // The genuine message is observed before its run, so the conversation still looks idle.
  f.chat.adoptNativeMessage(
    nativeMessage("new", {
      runId: "run2",
      text: "Ask Opus to review the admin and start dev with hot reload",
      createdAt: "2026-10-21T00:00:00Z",
    }),
  );
  const commands: any[] = [];
  t.mock.method(f.chat, "refreshInstructions", async () => {});
  t.mock.method(f.chat, "command", async (command: any) => {
    commands.push(command);
    return { sequence: 1 };
  });
  assert.equal(f.chat.recoverRequests(), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(commands.length, 1);
  const live = nativeRun("run2", "thread", "running", {
    userMessageId: "new",
    providerThreadId: "provider-thread",
    ordinal: 2,
  });
  f.parent.runs.push(live);
  f.chat.receiveRun(live);
  assert.equal(commands[0].dispatchMode.type, "queue_after_active");
  // V2 records the background check as a queued run on the same provider thread.
  const queued = nativeRun("review-run", "thread", "queued", {
    userMessageId: commands[0].messageId,
    providerThreadId: "provider-thread",
    ordinal: 3,
  });
  f.parent.runs.push(queued);
  f.chat.receiveRun(queued);
  assert.equal(f.chat.requireSession().activeRunId, "run2");
  assert.equal(f.chat.requireSession().activeInputId, "new");
  const bindings: any[] = [];
  t.mock.method(f.chat.workerMcp, "call", async (binding: any) => {
    bindings.push(binding);
    return { structuredContent: { accepted: true } };
  });
  const launch = await f.invoke("worker_t3_thread_launch", {
    projectId: "project",
    message: "Review the admin UI inspiration",
  });
  assert.notEqual(launch.result?.isError, true, JSON.stringify(launch));
  assert.deepEqual(bindings, [{ workId: "new", sourceWorkId: "new", coordinatorRunId: "run2" }]);
  // After the user turn, the queued check owns the conversation, scoped and focus-guarded.
  f.chat.receiveRun({ ...live, status: "completed" });
  const between = f.chat.requireSession();
  assert.equal(between.state, "sending");
  assert.equal(f.store.get(`provider-input:${between.activeInputId}`)?.runId, "review-run");
  const started = { ...queued, status: "running" as const };
  f.parent.runs.splice(0, f.parent.runs.length, first, { ...live, status: "completed" }, started);
  f.chat.receiveRun(started);
  const controlWork = f.store.get(`provider-input:${f.chat.requireSession().activeInputId}`)!.workId;
  assert.equal(f.store.get(`work-kind:${controlWork}`), "request-control");
  const refused = await f.invoke("worker_t3_thread_launch", { projectId: "project", message: "x" });
  assert.equal(refused.result?.isError, true);
  assert.match(refused.result.content[0].text, /tot_requests focus/);
  const read = await f.invoke("tot_requests", { action: "read" });
  assert.deepEqual(
    JSON.parse(read.result.content[0].text).items.map((row: { workId: string }) => row.workId),
    ["input"],
  );
});

async function researchReturn(t: test.TestContext) {
  const { observeRequest } = await import("../src/chat/requests.ts");
  const f = fixture(t);
  observeRequest(f.store, f.session, "input", "run");
  await f.invoke("delegate_task", {
    task: "Research the accepted change",
    mode: "async",
    clientRequestId: "research",
  });
  f.chat.receiveRun(
    nativeRun("run", "thread", "completed", {
      userMessageId: "input",
      delegatedCompletion: {
        disposition: "open",
        nextGeneration: 2,
        delivery: { generation: 1, messageId: "completion", taskIds: ["task"] },
      },
    }),
  );
  f.chat.adoptNativeMessage(
    nativeMessage("completion", {
      id: "completion",
      role: "user",
      createdBy: "agent",
      creationSource: "server",
      threadId: "thread",
      runId: "result-run",
      text: "Research is ready.",
      delegatedCompletion: { parentRunId: "run", generation: 1, taskIds: ["task"] },
    }),
  );
  const resumed = nativeRun("result-run", "thread", "running", {
    userMessageId: "completion",
    providerThreadId: "provider-thread",
  });
  f.parent.runs.push(resumed);
  f.chat.receiveRun(resumed);
  f.store.set("connection", { owner: "tot", environmentId: "native", credentialId: "fixture" });
  f.store.set("discovery", { projects: [{ id: "project", workspaceRoot: "/project" }] });
  return {
    ...f,
    briefInput: {
      projectId: "project",
      intendedBehavior: "Continue only the originally accepted change.",
      context: "Use the completed research findings as context, without new scope.",
      acceptanceCriteria: ["Keep the original accepted request as owner."],
      checksNotApplicable: "Research handoff only.",
    },
  };
}

test("a verified research return prepares its original pending request across completed model turns", async (t) => {
  const f = await researchReturn(t);
  const brief = await f.chat.tool("session", "tot_prepare_brief", f.briefInput);
  assert.ok(isRecord(brief));
  assert.equal(brief.sourceWorkId, "completion");
  assert.equal(brief.assignmentWorkId, "input");
  assert.deepEqual(brief.feedbackIds, ["input"]);
  assert.equal(brief.runId, "result-run");
  assert.equal(f.store.get("chat-request-focus:completion")?.workId, "input");
  f.chat
    .source({ workId: "input", sourceWorkId: "completion", coordinatorRunId: "result-run" })
    .assertCurrent();
  // The old feedback remains accepted evidence, not a fabricated new user message.
  assert.equal(f.store.get("provider-input:completion")?.kind, "tool-result");
  f.store.set("stop:input", { requestedAt: "2026-10-20" });
  assert.throws(
    () =>
      f.chat.source({
        workId: "input",
        sourceWorkId: "completion",
        coordinatorRunId: "result-run",
      }),
    /stopped/,
  );
});

for (const gate of ["foreign", "addressed", "stopped", "hold", "session"] as const) {
  test(`research handoff preserves ${gate} ownership and gates`, async (t) => {
    const f = await researchReturn(t);
    const retained = f.store.get("chat-retained-request:input")!;
    if (gate === "addressed")
      f.store.set("chat-retained-request:input", { ...retained, status: "addressed" });
    if (gate === "stopped") f.store.set("stop:input", { requestedAt: "2026-10-20" });
    if (gate === "session")
      f.store.set("chat-retained-request:input", { ...retained, epoch: "old" });
    if (gate === "hold")
      f.store.set("ordered-work", {
        version: 1,
        items: [
          {
            id: "hold",
            title: "Wait for review",
            request: "Keep paused",
            finishCriteria: "User resumes",
            completion: "outcome",
            revision: 0,
            delivery: null,
            gate: "deferred",
            workId: "input",
          },
        ],
      });
    await assert.rejects(
      f.chat.tool("session", "tot_prepare_brief", {
        ...f.briefInput,
        ...(gate === "foreign" ? { feedbackIds: ["other"] } : {}),
      }),
    );
    assert.equal(f.workerCalls.length, 0);
    assert.equal(f.store.get("chat-request-focus:completion"), null);
  });
}

test("public conversation facts reach native history once without a worker assignment", (t) => {
  const f = fixture(t);
  for (const [id, text] of [
    ["act-as-reply:fantasy-run", "[[act-as:fantasy]]\n\nYour latest team review."],
    ["background-result:run", "The requested phone check is finished."],
    ["tot-proof:proof", "**Proof** · Phone checks\n\n- screenshot.png"],
  ]) {
    const message = nativeMessage(id, {
      threadId: "thread",
      runId: null,
      role: "assistant",
      text,
      streaming: false,
    });
    f.chat.receiveMessage(message);
    f.chat.receiveMessage(message);
    const rows = f.store.all("messages", "id=?", `tot-chat-message:native:${id}`);
    assert.equal(rows.length, 1, `${id} must exist once in native history`);
    assert.equal(rows[0]?.text, text);
    assert.equal(rows[0]?.work_id, null);
    assert.equal(rows[0]?.created_at, message.createdAt);
  }
  assert.equal(f.store.all("work").length, 1, "Public facts never create execution work");
});

test("public conversation facts exclude private threads and partial facts", (t) => {
  const f = fixture(t);
  f.chat.receiveMessage(
    nativeMessage("private", {
      threadId: "private-child",
      runId: null,
      role: "assistant",
      text: "Private worker internals",
      streaming: false,
    }),
  );
  f.chat.receiveMessage(
    nativeMessage("partial", {
      threadId: "thread",
      runId: null,
      role: "assistant",
      text: "Partial fact",
      streaming: true,
    }),
  );
  assert.equal(f.store.all("messages").length, 0);
});

test("public conversation facts backfill after upgrade and retry without dispatching work", async (t) => {
  const f = fixture(t);
  let reads = 0;
  const addressed = nativeMessage("original-outbox-id", {creationSource: "server",
    createdAt: "2026-10-19T00:00:00Z", text: 'Hello\n\n<tot-act-as>{"invoke":"fantasy"}</tot-act-as>'});
  const persona = nativeMessage("act-as-reply:existing", {
    threadId: "thread",
    runId: null,
    role: "assistant",
    streaming: false,
    text: "[[act-as:fantasy]]\n\nExisting team review",
  });
  t.mock.method(f.chat.rpc, "request", async (method: string, { after }: { after: string | null }) => {
    assert.equal(
      method,
      "orchestration.mainPublicFacts",
      "Backfill must never dispatch or replay work",
    );
    reads++;
    if (reads === 1) throw new Error("Temporary read failure");
    return after === null
      ? { threadId: "thread", messages: [addressed], next: addressed.id }
      : { threadId: "thread", messages: [persona], next: null };
  });
  await assert.rejects(f.chat.syncPublicFacts(), /Temporary read failure/);
  await Promise.all([f.chat.syncPublicFacts(), f.chat.syncPublicFacts()]);
  await f.chat.syncPublicFacts();
  assert.equal(f.store.all("messages", "id=?", addressed.id)[0]?.created_at, addressed.createdAt);
  assert.equal(reads, 3, "Reads coalesce and successful backfill is once per session identity");
  assert.equal(
    f.store.all("messages", "id=?", "tot-chat-message:native:act-as-reply:existing")[0]?.text,
    persona.text,
  );
  assert.equal(f.store.all("work").length, 1);
});

test("assistant images survive the iPhone feed and are fetched only for their published message", async (t) => {
  const f = fixture(t);
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const attachment = {
    type: "image" as const,
    id: "image-id",
    name: "Dashboard.png",
    mimeType: "image/png" as const,
    sizeBytes: png.length,
  };
  const fact = nativeMessage("published-image", {
    threadId: "thread", runId: null, role: "assistant", text: "",
    attachments: [attachment],
  });
  const live = nativeMessage("live-image", {
    threadId: "thread", runId: "run", role: "assistant", text: "A screenshot",
    attachments: [attachment],
  });
  const relativeUrl = "/api/assets/signed/dashboard.png";
  const server = createServer((req, res) => {
    assert.equal(req.url, relativeUrl);
    res.writeHead(200, { "Content-Type": "image/png" }).end(png);
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}`;
  t.mock.method(f.chat.rpc, "runtime", () => ({ endpoint, environmentId: "native" }));
  let grants = 0;
  t.mock.method(f.chat.rpc, "request", async (method: string, input: Record<string, unknown>) => {
    if (method === "orchestration.mainPublicFacts") return ({ threadId: "thread", messages: [fact], next: null });
    assert.equal(method, "assets.createUrl");
    assert.deepEqual(input.resource, {
      _tag: "attachment", attachmentId: attachment.id, fileName: attachment.name,
      mimeType: attachment.mimeType, disposition: "inline",
    });
    grants++;
    return { relativeUrl };
  });
  await f.chat.syncPublicFacts();
  f.chat.receiveMessage(live);
  const projector = new StateProjector({ store: f.store } as never);
  const id = "tot-chat-message:native:published-image";
  for (const messageId of [id, "tot-chat-message:native:live-image"]) {
    const row = f.store.all("messages", "id=?", messageId)[0]!;
    const image = projector.message(row).photos[0]!;
    assert.deepEqual({ ...image, url: undefined }, { ...attachment, url: undefined });
    const loc = new URL(image.url, endpoint);
    assert.equal(loc.pathname, "/api/media");
    assert.equal(loc.searchParams.get("messageId"), messageId);
    assert.equal(loc.searchParams.get("attachmentId"), attachment.id);
  }
  await assert.rejects(f.chat.readPublishedAttachment("other-message", attachment.id), /not published/);
  await assert.rejects(f.chat.readPublishedAttachment(id, "other-image"), /not published/);
  assert.equal(grants, 0);
  assert.deepEqual(await f.chat.readPublishedAttachment(id, attachment.id), {
    bytes: png, mimeType: "image/png", name: attachment.name, declaredType: attachment.mimeType, type: "image",
  });
  assert.equal(grants, 1);
});

test("published documents survive history reload and require the exact message attachment", async (t) => {
  const f = fixture(t);
  const bytes = Buffer.from("Milestone,Status\nPlan,Ready\n");
  const attachment = { id: "generated-csv", type: "file" as const, name: "notes.csv", mimeType: "text/csv", sizeBytes: bytes.length };
  const fact = nativeMessage("published-document", {
    threadId: "thread", runId: null, role: "assistant", text: "", attachments: [attachment],
  });
  t.mock.method(f.chat.rpc, "request", async () => ({ threadId: "thread", messages: [fact], next: null }));
  const read = t.mock.method(f.chat.rpc, "readThreadAttachment", async () => ({
    bytes, mimeType: "application/octet-stream",
  }));
  await f.chat.syncPublicFacts();
  const id = "tot-chat-message:native:published-document";
  const row = f.store.all("messages", "id=?", id)[0]!;
  const projector = new StateProjector({ store: f.store } as never);
  const [document] = projector.message(row).photos;
  assert.deepEqual(document, { ...attachment, url: `/api/media?messageId=${encodeURIComponent(id)}&attachmentId=${attachment.id}` });
  await assert.rejects(f.chat.readPublishedAttachment(id, "other-file"), /not published/);
  await assert.rejects(f.chat.readPublishedAttachment("other-message", attachment.id), /not published/);
  assert.equal(read.mock.callCount(), 0);
  assert.deepEqual(await f.chat.readPublishedAttachment(id, attachment.id), {
    bytes, mimeType: "application/octet-stream", name: attachment.name, declaredType: attachment.mimeType, type: "file",
  });
  assert.deepEqual(read.mock.calls[0]?.arguments, [attachment, "native"]);
});

test("an accepted browser request never follows a window that reconnects as another device instance", async (t) => {
  const f = fixture(t);
  f.store.set("work-client:input", { browserClientId: "mac-original" });
  f.chat.engine = {
    workArea: { clientFor: () => ({ browserClientId: "linux-other", nativePreview: true }) },
  } as never;
  const seen: string[] = [];
  f.chat.nativeMcp.browsers = {
    call: async (client: string) => {
      seen.push(client);
      return { content: [] };
    },
    callHost: async () => {
      throw Error("No host fallback");
    },
  } as never;
  const result = await f.invoke("tot_browser_open", { url: "https://example.com" });
  assert.notEqual(result.result.isError, true);
  assert.deepEqual(seen, ["mac-original"]);
  const pending = {
    clientId: "same-window", nativePreview: true, browserClientId: "disconnected:same-window",
    pendingBrowser: { id: "mac-original", deviceId: "mac" },
  };
  f.store.set("work-client:input", pending);
  f.chat.engine = {
    workArea: { clientFor: () => ({ clientId: "same-window", browserClientId: "linux-other", nativePreview: true }) },
  } as never;
  Object.assign(f.chat.nativeMcp.browsers, { registeredOnDevice: () => false });
  const unavailable = (await f.invoke("tot_browser_open", {})).result;
  assert.equal(unavailable.isError, true, "an exact pending browser cannot follow another instance");
  assert.match(unavailable.content[0].text, /unresolved/);
  assert.deepEqual(f.store.get("work-client:input"), pending);
  Object.assign(f.chat.nativeMcp.browsers, {
    registeredOnDevice: (id: string, device: string) => id === "mac-original" && device === "mac",
  });
  assert.notEqual((await f.invoke("tot_browser_open", {})).result.isError, true);
  assert.deepEqual(seen, ["mac-original", "mac-original"]);
  f.store.set("work-client:input", {});
  assert.equal(
    (await f.invoke("tot_browser_open", {})).result.isError,
    true,
    "an old host binding cannot borrow a newly registered desktop or fall back to Linux",
  );
  assert.deepEqual(seen, ["mac-original", "mac-original"]);
  f.chat.engine = { workArea: { clientFor: () => null } } as never;
  assert.equal(
    (await f.invoke("tot_browser_open", {})).result.isError,
    true,
    "an expired legacy binding with unknown device provenance stays unresolved",
  );
});

test("signed conversation and worker browser calls wait for the same exact native input link", async (t) => {
  for (const role of ["main", "project bot", "worker", "persona"] as const) {
    await t.test(role, async (t) => {
      const f = fixture(t);
      const projectId = "project";
      const threadId = role === "main" ? f.session.threadId :
        role === "project bot" ? "tot-project-bot:browser-fixture" :
        role === "persona" ? "tot-persona:browser-fixture" : "fixture-worker";
      const runId = role === "main" ? "run" : `${threadId}:run`;
      if (role !== "main") {
        f.store.set("connection", { environmentId: "native", owner: "tot" });
        f.store.set("chat-t3-runtime", { environmentId: "native" });
        f.store.set("discovery", { projects: [{ id: projectId, title: "Fixture", workspaceRoot: f.directory }] });
        const actAs = f.chat.actAs = new ActAs(f.directory, f.store);
        if (role === "persona") actAs.save({ id: "browser-fixture", name: "Fixture", instructions: "Read the fixture." });
        if (role !== "worker") {
          const owner = role === "project bot" ? actAs.recipient(`project:${projectId}`).id : "browser-fixture";
          actAs.bindThread(owner, threadId);
          f.store.set(`act-as-thread-project:${threadId}`, projectId);
        }
        const thread = nativeThread(threadId, { projectId, creationSource: "server", activeProviderThreadId: "fixture-thread" });
        f.projections.set(threadId, nativeProjection({
          thread,
          runs: [nativeRun(runId, threadId, "running", { providerThreadId: "fixture-thread", userMessageId: "accepted-message" })],
          providerThreads: [{ id: "fixture-thread", providerInstanceId: "fixture-provider", providerSessionId: "provider-session" }] as ChatProjection["providerThreads"],
        }));
        bindActingFor(f.store, {
          environmentId: "native", threadId, originId: "input", dispatch: "fixture-accepted", projectId,
          ...(role === "worker" ? { route: "child", runId } : { route: "persona", messageId: "accepted-message" }),
        });
        if (role === "persona") f.chat.nativeMcp.bindPersonaBrowser(threadId, "accepted-message", "input");
      }
      f.store.set("provider-input:input", {
        ...f.store.get("provider-input:input")!, nativeClient: true, observedAt: new Date().toISOString(),
      });
      const routes: unknown[][] = [];
      f.chat.nativeMcp.browsers = {
        call: async (client: string, thread: string, method: string) => {
          routes.push([client, thread, method]);
          return { structuredContent: { tabId: "synthetic-tab" }, content: [] };
        },
        callHost: async () => assert.fail("No host fallback for a desktop input"),
      } as never;
      const claims = { threadId, ...(role === "worker" && { kind: "project-apps" }) };
      const listed = (await f.invoke(undefined, {}, claims)).result.tools;
      assert.ok(listed.some((tool: { name: string }) => tool.name === "tot_browser_open"));
      assert.equal(listed.some((tool: { name: string }) => tool.name === "device_list"), role !== "project bot");
      if (role === "project bot") {
        const simulator = (await f.invoke("device_list", {}, claims)).result;
        assert.match(simulator.content[0].text, /owning worker thread/);
      }
      const lateLink = setTimeout(() => {
        f.store.set("work-client:input", { browserClientId: "exact-desktop", nativePreview: true });
      }, 35);
      try {
        const result = await f.invoke("tot_browser_open", { url: "https://fixture.test/" }, claims);
        assert.equal(result.result?.structuredContent?.tabId, "synthetic-tab", JSON.stringify(result));
      } finally {
        clearTimeout(lateLink);
      }
      assert.deepEqual(routes, [["exact-desktop", threadId, "preview_open"]]);
      const foreign = await f.invoke("tot_browser_open", {}, { ...claims, environmentId: "separate-host" });
      assert.ok(foreign.result?.isError || foreign.error, "another environment cannot borrow this route");
      f.catalog.preview = false;
      const denied = (await f.invoke(undefined, {}, claims)).result.tools;
      assert.equal(denied.some((tool: { name: string }) => tool.name.startsWith("tot_browser_")), false);
      for (const name of ["tot_browser_open", "preview_open"]) {
        const result = (await f.invoke(name, {}, claims)).result;
        assert.equal(result.isError, true, `${name} has no native preview grant`);
      }
      f.catalog.preview = true;
      f.store.set("stop:input", true);
      const stopped = await f.invoke("tot_browser_open", { url: "https://fixture.test/" }, claims);
      assert.match(stopped.result?.content?.[0]?.text ?? stopped.error?.message ?? "", /stopped|no longer the exact active/i);
      assert.equal(routes.length, 1, "a stop cannot dispatch another browser command");
    });
  }
});

test("a signed project worker reads the same shared skills as its accepted request", async (t) => {
  const f = fixture(t);
  const threadId = "shared-skill-worker";
  const runId = "shared-skill-run";
  const projectId = "fixture-project";
  const projection = nativeProjection({
    thread: nativeThread(threadId, { projectId, activeProviderThreadId: "provider-thread" }),
    runs: [nativeRun(runId, threadId, "running", { providerThreadId: "provider-thread", userMessageId: "worker-input" })],
    providerThreads: f.parent.providerThreads,
  });
  f.projections.set(threadId, projection);
  const claims = { threadId, kind: "project-apps" };
  const args = { action: "read", id: "builtin:shadcn" };
  const expected = (await f.invoke("tot_skills", args)).result;
  assert.equal(expected.isError, undefined);
  assert.match(expected.content[0].text, /shadcn/);
  assert.ok((await f.invoke(undefined, {}, claims)).result.tools.some((tool: { name: string }) => tool.name === "tot_skills"));
  assert.match((await f.invoke("tot_skills", args, claims)).result.content[0].text, /accepted request/);
  bindActingFor(f.store, { environmentId: "native", threadId, runId, projectId, route: "worker", originId: "input", dispatch: "fixture-accepted" });
  assert.deepEqual((await f.invoke("tot_skills", args, claims)).result, expected);
  const skillRoot = join(f.directory, ".agents", "skills", "worker-only");
  mkdirSync(skillRoot, { recursive: true });
  writeFileSync(join(skillRoot, "SKILL.md"), "---\nname: worker-only\n---\nFor this project.");
  t.mock.method(f.chat.rpc, "projectSnapshot", async () => [{ id: projectId, workspaceRoot: f.directory }]);
  t.mock.method(f.chat.rpc, "config", async () => ({ providers: [] }));
  const scoped = { action: "invoke", id: "project:worker-only" };
  assert.equal((await f.invoke("tot_skills", scoped, claims)).result.structuredContent?.id, scoped.id);
  assert.equal((await f.invoke("tot_skills", scoped)).result.isError, true);
  const catchUpArgs = { action: "invoke", id: "catchup" };
  const workerCatchUp = (await f.invoke("tot_skills", catchUpArgs, claims)).result;
  assert.equal(workerCatchUp.structuredContent?.id, "hapstack:catch-up");
  const workerPin = effectiveWorkflow(f.store);
  assert.ok(workerPin.enabled);
  assert.equal(workerCatchUp.structuredContent?.revision, workerPin.bundle.commit);
  assert.match(workerCatchUp.content[1].text, /# Catch Up/);

  assert.equal(f.store.get("request-shared-skills:worker-input"), null, "lookups use the original request's pin");
  f.store.set("ordered-work", { items: [{ workId: "input", title: "Fixture", gate: "deferred" }] });
  assert.match((await f.invoke("tot_skills", catchUpArgs, claims)).result.content[0].text, /was held/);
  f.store.delete("ordered-work");
  f.store.set("stop:input", true);
  assert.match((await f.invoke("tot_skills", catchUpArgs, claims)).result.content[0].text, /stopped/);
});

test("persona browser discovery does not wait for its provider projection during MCP startup", async (t) => {
  const f = fixture(t);
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  actAs.save({ id: "fantasy", name: "Fantasy", instructions: "Review the team." });
  const threadId = "tot-persona:startup";
  actAs.bindThread("fantasy", threadId);
  let appsEnabled = true;
  t.mock.method(
    f.chat.rpc,
    "config",
    async () =>
      ({
        providers: [
          {
            instanceId: "fixture-provider",
            driver: "codex",
            enabled: appsEnabled,
            installed: true,
          },
        ],
      }) as never,
  );
  f.chat.appConnections = {
    tools: () => [{ name: "app_fixture_lookup", inputSchema: { type: "object" } }],
  } as unknown as AppConnections;
  let projectionReads = 0;
  t.mock.method(f.chat.rpc, "request", async () => {
    projectionReads++;
    throw new Error("Provider resume is waiting for MCP initialization.");
  });
  const claims = { threadId };
  assert.equal(
    (await f.invoke(undefined, {}, claims, "initialize")).result.serverInfo.name,
    "tot-chat",
  );
  const listed = await f.invoke(undefined, {}, claims);
  assert.ok(listed.result.tools.some((tool: { name: string }) => tool.name === "tot_browser_open"));
  assert.ok(
    listed.result.tools.some((tool: { name: string }) => tool.name === "app_fixture_lookup"),
  );
  assert.equal(
    projectionReads,
    0,
    "startup cannot reenter the provider-backed conversation reader",
  );
  appsEnabled = false;
  const disabled = await f.invoke(undefined, {}, claims);
  assert.equal(
    disabled.result.tools.some((tool: { name: string }) => tool.name === "app_fixture_lookup"),
    false,
  );
  assert.ok(
    disabled.result.tools.some((tool: { name: string }) => tool.name === "tot_browser_open"),
  );
  assert.equal(projectionReads, 0);
  assert.equal(
    (await f.invoke("tot_browser_open", { url: "https://sleeper.com" }, claims)).result.isError,
    true,
  );
  assert.equal(projectionReads, 1, "an actual action still requires live scope verification");
  actAs.delete("fantasy");
  assert.equal((await f.invoke(undefined, {}, claims)).result.isError, true);
});

test("concurrent discovery shares only catalog I/O, while every signed call rechecks authority", async (t) => {
  const f = fixture(t);
  const original = f.chat.nativeMcp.client({ nativeAuthorizationHeader: "fixture" });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.after(() => release());
  let catalogReads = 0;
  let entered!: () => void;
  const catalogEntered = new Promise<void>((resolve) => {
    entered = resolve;
  });
  t.mock.method(f.chat.nativeMcp, "client", () => ({
    rpc: async (method: string, input: { name?: string }, timeout?: number) => {
      if (method === "tools/call" && input.name === "orchestrator_capabilities") {
        catalogReads++;
        entered();
        await gate;
      }
      return original.rpc(method, input, timeout);
    },
  }));
  const read = f.chat.rpc.request.bind(f.chat.rpc);
  let projectionReads = 0;
  let allSources!: () => void;
  const sources = new Promise<void>((resolve) => {
    allSources = resolve;
  });
  t.mock.method(f.chat.rpc, "request", async (...args: Parameters<typeof read>) => {
    projectionReads++;
    if (projectionReads === 10) allSources();
    return read(...args);
  });
  const calls = Array.from({ length: 10 }, () => f.invoke("orchestrator_capabilities"));
  let deadline: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all([catalogEntered, sources]),
    new Promise((_, reject) => {
      deadline = setTimeout(
        () => reject(new Error("Catalog burst did not reach its expected source boundary")),
        5000,
      );
    }),
  ]).finally(() => clearTimeout(deadline));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(projectionReads, 10, "each signed invocation validates its live source");
  assert.equal(catalogReads, 1, "only identical catalog observations join in flight");
  release();
  for (const result of await Promise.all(calls))
    assert.notEqual(result.result?.isError, true, JSON.stringify(result));
  const before = projectionReads;
  for (let index = 0; index < 10; index++) await f.invoke("orchestrator_capabilities");
  assert.equal(catalogReads, 1, "warm discovery adds no backend catalog requests");
  assert.equal(projectionReads - before, 10, "warm observations do not cache authority");
});

test("app reference discovery uses the signed live provider binding without mutating extensions", async (t) => {
  const f = fixture(t);
  const reference = {
    instanceId: "fixture-provider",
    profileKey: "personal",
    kind: "app",
    id: "calendar",
    name: "Calendar",
  };
  let reads = 0;
  f.chat.appCatalog = async (query) => {
    reads++;
    assert.equal(query, "calendar");
    return { apps: [{ reference }], available: true };
  };
  const result = await f.invoke("tot_context", { kind: "apps", query: "calendar" });
  assert.notEqual(result.result?.isError, true, JSON.stringify(result));
  assert.ok(JSON.stringify(result.result).includes("personal"));
  assert.equal(reads, 1);
  assert.equal(f.nativeCalls.length, 0);
  f.parent.providerThreads[0]!.providerSessionId = "replaced-provider-session";
  assert.equal(
    (await f.invoke("tot_context", { kind: "apps", query: "calendar" })).result?.isError,
    true,
  );
  assert.equal(reads, 1, "a replaced provider session cannot discover the old profile");
});

test("resolved native async answers preserve the live tool source and original browser request", async (t) => {
  const f = fixture(t);
  const id = "async-answer:question";
  const request = {
    id: "question",
    nodeId: "question-node",
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "user_input",
    status: "resolved",
    responseCapability: { type: "message" },
    createdAt: "2026-10-20T00:00:00Z",
    resolvedAt: "2026-10-20T00:00:01Z",
    answers: { detail: "The requested detail\n\nOn a separate line.", scope: "Only this screen" },
  } as ChatProjection["runtimeRequests"][number];
  f.store.set("work-client:input", {
    clientId: "web",
    bootId: "boot",
    browserClientId: "desktop",
    nativePreview: true,
  });
  f.store.set("chat-retained-request:input", {
    workId: "input",
    sessionId: "session",
    epoch: "epoch",
    threadId: "thread",
    runId: "run",
    retained: true,
    status: "pending",
    reason: "Waiting for the requested detail.",
    revision: 1,
  });
  f.parent.runs[0] = { ...f.parent.runs[0]!, status: "completed" };
  f.parent.runs.push(
    nativeRun("answer-run", "thread", "running", {
      ordinal: 2,
      userMessageId: id,
      providerThreadId: "provider-thread",
    }),
  );
  f.parent.runtimeRequests.push(request);
  f.parent.turnItems.push({
    type: "user_input_request",
    requestId: "question",
    runId: "run",
    nodeId: "question-node",
    threadId: "thread",
    questions: [
      { id: "detail", question: "What detail?" },
      { id: "scope", question: "Which screen?" },
      { id: "optional", question: "Anything else?", required: false },
    ],
  } as unknown as ChatProjection["turnItems"][number]);
  f.parent.messages.push(
    nativeMessage(id, {
      id,
      text: "What detail?\nThe requested detail\n\nOn a separate line.\n\nWhich screen?\nOnly this screen",
      role: "user",
      createdBy: "user",
      creationSource: "server",
      threadId: "thread",
      runId: "answer-run",
      createdAt: "2026-10-20T00:00:02Z",
    }),
  );
  const result = await f.invoke("tot_requests", { action: "read" });
  assert.equal(result.result.isError, undefined, JSON.stringify(result));
  assert.equal(f.chat.requireSession().activeRunId, "answer-run");
  assert.equal(f.store.get(`provider-input:${id}`)?.nativeClient, true);
  assert.deepEqual(f.store.get(`work-client:${id}`), {
    clientId: "web",
    bootId: "boot",
    browserClientId: "desktop",
    nativePreview: true,
  });
  assert.equal(f.store.get(`chat-request-focus:${id}`)?.workId, "input");
  const row = f.store.all("messages", "id=?", id)[0]!;
  const projector = new StateProjector({ store: f.store } as never);
  assert.equal(
    projector.message(row).text,
    "What detail?\nThe requested detail\n\nOn a separate line.\n\nWhich screen?\nOnly this screen",
  );
  assert.deepEqual(projector.message(row).questionAnswers, [
    { question: "What detail?", answer: "The requested detail\n\nOn a separate line." },
    { question: "Which screen?", answer: "Only this screen" },
  ]);
  assert.equal(projector.message({ ...row, text: "Unrelated text" }).questionAnswers, undefined);
  assert.equal(
    (f.chat as any).nativeAnswerRequest(
      nativeMessage("Other instructions", {
        id,
        role: "user",
        createdBy: "user",
        creationSource: "server",
        threadId: "thread",
        createdAt: "2026-10-20T00:00:02Z",
      }),
    ),
    null,
  );
});

test("arbitrary server messages cannot impersonate a resolved native answer", (t) => {
  const f = fixture(t);
  for (const creationSource of ["server", "provider"] as const) {
    f.chat.adoptNativeMessage(
      nativeMessage("Continue", {
        id: "async-answer:missing",
        role: "user",
        createdBy: "user",
        creationSource,
        threadId: "thread",
        runId: "unexpected",
      }),
    );
    assert.equal(f.store.get("provider-input:async-answer:missing"), null);
  }
});

function reconcileAllFixture(t: test.TestContext, request = "Reconcile All the tasks.") {
  const f = fixture(t);
  f.store.put("work", { ...f.chat.work("input")!, request });
  f.store.set("provider-input:input", {
    ...f.store.get("provider-input:input")!,
    nativeClient: true,
  });
  const delivery = { generation: 1, messageId: "completion", taskIds: ["task"] };
  f.chat.receiveRun(
    nativeRun("run", "thread", "completed", {
      userMessageId: "input",
      delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery },
    }),
  );
  f.store.set("chat-retained-request:input", {
    workId: "input",
    sessionId: "session",
    epoch: "epoch",
    threadId: "thread",
    runId: "run",
    retained: true,
    retention: "delegated",
    status: "pending",
    reason: "Background work accepted; awaiting its result.",
    revision: 1,
  });
  // ~485 history records: the finished backlog stays out of reconciliation reads.
  for (let index = 0; index < 476; index++) {
    const id = `done-${index}`;
    f.store.put("work", {
      ...f.chat.work("input")!,
      id,
      request: `Finished request ${index}`,
      status: "completed",
      run_id: `done-run-${index}`,
      message_id: id,
    });
    f.store.set(`workers:${id}`, [
      {
        threadId: `${id}-worker`,
        runId: `${id}-worker-run`,
        status: "completed",
        projectId: "project",
        environmentId: "native",
      },
    ] as never);
    f.store.set(`task-user-acceptance:${id}`, {
      taskId: id,
      scopeBasis: taskAcceptanceScope(f.store, id),
      reason: "Delivered.",
      recordedAt: "2026-11-01",
      source: "host-user",
      evidence: "looks good",
    } as never);
  }
  // Visible cards: two delivered by workers, one held, and one Tot delivered directly.
  const card = (id: string, text: string, worker: boolean) => {
    f.store.put("work", {
      ...f.chat.work("input")!,
      id,
      request: text,
      status: "awaiting_request_review",
      run_id: `${id}-run`,
      message_id: id,
    });
    f.store.set(`work-source:${id}`, {
      backend: "tot-t3",
      sessionId: "session",
      epoch: "epoch",
      environmentId: "native",
      threadId: "thread",
      runId: `${id}-run`,
      messageId: id,
    });
    if (worker)
      f.store.set(`workers:${id}`, [
        {
          threadId: `${id}-worker`,
          runId: `${id}-worker-run`,
          status: "completed",
          projectId: "project",
          environmentId: "native",
        },
      ] as never);
  };
  card("fix-buttons", "Fix the booking buttons", true);
  card("fast-refresh", "Keep the preview hot reloaded", true);
  card("held-review", "Restyle the overview", true);
  f.store.set("stop:held-review", { requestedAt: "2026-11-20" } as never);
  card("open-browser", "okay well open your browser ?", false);
  f.chat.taskLifecycle = new TaskLifecycle(f.store, f.chat.worker);
  // The accepted delegate_task receipt, as recorded when the reviewer was dispatched.
  f.store.set("chat-child-receipt:task", {
    taskId: "task",
    childThreadId: "child",
    sessionId: "session",
    environmentId: "native",
    threadId: "thread",
    sourceWorkId: "input",
    parentRunId: "run",
    accepted: true,
  });
  const completion = nativeMessage("completion", {
    id: "completion",
    role: "user",
    createdBy: "agent",
    creationSource: "server",
    threadId: "thread",
    runId: "result-run",
    text: "Delegated task reached a terminal state.",
    delegatedCompletion: { parentRunId: "run", generation: 1, taskIds: ["task"] },
  });
  f.chat.receive({
    kind: "event",
    sequence: 1,
    event: { type: "message.updated", payload: completion },
  });
  const resumed = nativeRun("result-run", "thread", "running", {
    userMessageId: "completion",
    providerThreadId: "provider-thread",
  });
  f.parent.runs.push(resumed);
  f.chat.receiveRun(resumed);
  assert.equal(f.store.get("work-kind:completion"), "native-child-result");
  const call = async (name: string, args: Record<string, unknown>) => {
    const { result } = await f.invoke(name, args);
    if (result.isError) throw new Error(result.content[0].text);
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  return { ...f, call };
}

test("request and thread commands replace the retired task tools and keep their authority gates", async (t) => {
  const f = reconcileAllFixture(t);
  // Discovery: the retired task tools are gone; their genuine operations are on request/thread tools.
  const tools = (await f.invoke()).result.tools as { name: string; inputSchema: any }[];
  const names = tools.map((tool) => tool.name);
  for (const retired of [
    "tot_task_activity",
    "tot_lifecycle",
    "tot_followthrough",
    "tot_task_update",
    "tot_task_pr",
  ]) {
    assert.ok(!names.includes(retired), retired);
    await assert.rejects(f.call(retired, { action: "read" }), /unavailable through this gateway/);
  }
  assert.ok(names.includes("tot_result"));
  const actions = (name: string) =>
    tools.find((tool) => tool.name === name)!.inputSchema.properties.action.enum as string[];
  assert.ok(actions("tot_agent_control").includes("amend"));
  assert.ok(actions("tot_agent_control").includes("release-hold"));
  for (const action of ["order", "close-out", "supersede", "bind-hold", "assign-cleanup", "authorize-resume"])
    assert.ok(actions("tot_requests").includes(action), action);
  assert.deepEqual(actions("tot_result"), ["report", "link-pr", "unlink-pr", "read-prs"]);
  // Routing: ordering reads the saved plan through its guarded implementation.
  assert.ok(await f.call("tot_requests", { action: "order" }));
  // A lifecycle command needs a stable command ID and the current user's exact words.
  await assert.rejects(
    f.call("tot_requests", { action: "close-out", workId: "fast-refresh", reason: "Done.", evidence: "x" }),
    /stable commandId/,
  );
  await assert.rejects(
    f.call("tot_requests", {
      action: "close-out",
      commandId: "close",
      workId: "fast-refresh",
      reason: "Delivered.",
      evidence: "Reconcile All the tasks.",
    }),
    /exact current user authority/,
  );
  // Releasing a hold reaches the guarded resume, which still needs genuine user words.
  await assert.rejects(
    f.call("tot_agent_control", {
      action: "release-hold",
      requestId: "held-review",
      commandId: "release",
      reason: "The user asked to continue.",
      evidence: "words the user never sent",
    }),
    /evidence|user/,
  );
  f.store.set("stop:input", { requestedAt: "2026-11-20" } as never);
  await assert.rejects(
    f.call("tot_requests", {
      action: "close-out",
      commandId: "stopped",
      workId: "fast-refresh",
      reason: "Delivered.",
      evidence: "Reconcile All the tasks.",
    }),
    /stopped|exact current user authority/,
  );
});

test("a child result keeps the request's browser profile and checks it before blaming sign-in", async (t) => {
  const f = reconcileAllFixture(t);
  f.store.put("work", {
    ...f.chat.work("input")!,
    id: "admin-check",
    request: "Check the admin page",
    status: "awaiting_request_review",
    run_id: "admin-run",
    message_id: "admin-check",
  });
  f.store.set("work-source:admin-check", {
    backend: "tot-t3",
    sessionId: "session",
    epoch: "epoch",
    environmentId: "native",
    threadId: "thread",
    runId: "admin-run",
    messageId: "admin-check",
  });
  f.store.set("chat-retained-request:admin-check", {
    workId: "admin-check",
    sessionId: "session",
    epoch: "epoch",
    threadId: "thread",
    runId: "admin-run",
    retained: true,
    status: "pending",
    reason: null,
    revision: 1,
  });
  const blocked = {
    action: "blocked",
    workId: "admin-check",
    revision: 1,
    reason: "Needs a signed-in browser check of the admin page.",
  };
  // Without a reachable browser, Tot can only report the blocker.
  assert.equal(f.chat.nativeMcp.browserReachable("completion"), false);
  f.chat.nativeMcp.browsers = {} as never;
  f.store.set("work-client:input", {
    clientId: "desktop",
    nativePreview: true,
    browserClientId: "desktop-browser",
  } as never);
  assert.equal(
    f.chat.nativeMcp.browserReachable("completion"),
    true,
    "the result turn uses the original request's attached browser",
  );
  await assert.rejects(f.call("tot_requests", blocked), /Check access before reporting a sign-in/);
  f.store.set("browser-check:result-run", {
    at: "2026-11-20T20:30:00Z",
    operation: "preview_navigate",
    error: null,
  });
  assert.equal((await f.call("tot_requests", blocked)).status, "blocked");
});

test("private secret requests bind the live card to its originating run and never return the value", async t => {
  const f = fixture(t);
  const { nativeMcp } = f.chat;
  const threadId = f.parent.thread.id;
  const waiting = Promise.withResolvers<void>();
  const shown = Promise.withResolvers<void>();
  t.mock.method(f.chat, "notify", () => {
    if (nativeMcp.privateCards().length) shown.resolve();
  });
  t.mock.method(f.chat.rpc, "request", async (tag: string, args: any) => {
    if (tag === "secrets.answerRequest") {
      assert.deepEqual(args, { threadId, turnItemId: "item", answer: { type: "save", secret: "fixture-value" } });
      waiting.resolve();
    }
    return f.parent;
  });
  t.mock.method(nativeMcp, "client", () => ({
    rpc: async (method: string) => {
      if (method === "tools/list") return { tools: [{ name: "request_secret", inputSchema: { type: "object" } }] };
      f.parent.turnItems.push({ type: "secret_request", threadId, id: "item", runId: "run",
        secretStatus: "pending", label: "API key", reason: "Configure a test" });
      await waiting.promise;
      return { structuredContent: { status: "saved", secretRef: "one-use-reference" }, content: [] };
    },
  }) as never);
  const call = f.invoke("request_secret", { label: "API key", reason: "Configure a test" });
  await Promise.race([shown.promise, call.then(r => assert.fail(JSON.stringify(r)))]);
  const [card] = nativeMcp.privateCards();
  assert.equal(card.main, true);
  assert.equal(card.id, "item");
  const input = { id: card.id, threadId, action: "save", secret: "fixture-value" };
  await assert.rejects(nativeMcp.answerSecret({ ...input, threadId: "other" }, () => {}));
  await assert.rejects(nativeMcp.answerSecret(input, () => { throw Error("revoked"); }));
  await nativeMcp.answerSecret(input, () => {});
  const reply = await call;
  assert.ok(!JSON.stringify(reply).includes("fixture-value"));
  assert.equal(reply.result.structuredContent.secretRef, "one-use-reference");
  assert.deepEqual(nativeMcp.privateCards(), []);
  await assert.rejects(nativeMcp.answerSecret(input, () => {}));
});

test("a server handoff can finish its own restart once without reauthorizing or changing scope", async t => {
  const f = signedWorkerFixture(t);
  const lead = f.projections.get(f.botId)!;
  lead.runs[0]!.status = "completed";
  lead.runs.push(nativeRun("wake", f.botId, "running", {
    ordinal: 2, userMessageId: "handoff", providerThreadId: "bot-provider",
  }));
  lead.messages.push(nativeMessage("handoff", { threadId: f.botId, runId: "wake", createdBy: "agent",
    creationSource: "server", delegatedCompletion: { parentRunId: "bot-run", generation: 1, taskIds: ["task"] } }));
  const task = { id: "task", threadId: f.botId, childThreadId: "child", runId: "bot-run",
    origin: "app_owned", prompt: "Finish release", status: "completed" } as ChatSubagent;
  lead.subagents.push(task);
  const worker = nativeProjection({
    thread: nativeThread("child", { projectId: "project",
      lineage: { parentThreadId: f.botId, rootThreadId: f.botId, relationshipToParent: "subagent" } }),
    runs: [nativeRun("before", "child", "cancelled"), nativeRun("after", "child", "completed",
      { ordinal: 2, delegatedTaskId: "task", restartContinuationOfRunId: "before" })],
  });
  f.projections.set("child", worker);
  bindActingFor(f.store, { environmentId: "native", threadId: "child", runId: "after", projectId: "project",
    originId: "input", route: "child", dispatch: "accepted" });
  const rpc = f.chat.rpc.request.bind(f.chat.rpc);
  const sends: Record<string, unknown>[] = [];
  t.mock.method(f.chat.rpc, "request", async (method: string, input: Record<string, unknown>) => {
    if (method !== "orchestration.sendToThread") return rpc(method as never, input as never);
    sends.push(input);
    return { threadId: "child", messageId: input.messageId, runId: "continued", delivery: "started" };
  });
  const follow = async (args = {}) => (await f.call("tot_worker_control", { action: "follow-up",
    threadId: "child", runId: "after", message: "Change the scope", ...args })).result;
  assert.equal((await follow({ mode: "restart" })).isError, true);
  assert.equal((await follow({ modelSelection: { model: "other" } })).isError, true);
  f.store.set("stopped-run:before", true);
  assert.equal((await follow()).isError, true);
  f.store.delete("stopped-run:before");
  worker.runs[1]!.delegatedTaskId = "other";
  assert.equal((await follow()).isError, true);
  worker.runs[1]!.delegatedTaskId = "task";
  assert.equal(sends.length, 0);
  const result = await follow();
  assert.ok(!result.isError, JSON.stringify(result));
  worker.runs.push(nativeRun("continued", "child", "running", { ordinal: 3 }));
  assert.equal((await follow({ mode: "restart" })).isError, true);
  assert.equal((await follow({ modelSelection: { model: "other" } })).isError, true);
  f.store.set("stopped-run:before", true);
  assert.equal((await follow()).isError, true);
  f.store.delete("stopped-run:before");
  const retry = await follow({ clientRequestId: "another-retry" });
  assert.ok(!retry.isError, JSON.stringify(retry));
  assert.deepEqual(retry.structuredContent, result.structuredContent);
  assert.equal(sends.length, 1);
  assert.match(String(sends[0]!.text), /remaining authorized work/);
  assert.doesNotMatch(String(sends[0]!.text), /Change the scope/);
});

test("outcome reviews inspect the exact native result, correct twice and require direct proof", async t => {
  const f = signedWorkerFixture(t);
  const threadId = f.botId;
  const lead = f.projections.get(threadId)!;
  const claims = { threadId, runtimeProviderSessionId: "bot-session" };
  const call = async (name: string, args: Record<string, unknown>) => (await f.call(name, args)).result;
  const tools = (await f.invoke(undefined, {}, claims)).result.tools;
  assert.ok(tools.some((tool: { name: string }) => tool.name === "tot_project_review"));
  assert.ok(tools.find((tool: { name: string }) => tool.name === "delegate_task").inputSchema.required.includes("outcome"));
  const outcome = { goal: "Show how the app works", context: "Use the real app", criteria: ["Real interaction", "Readable at phone size"],
    inspect: "Watch the demo on mobile", risk: "Slideshow", effort: "high", proof: "direct" };
  rememberFact(f.store, { projectId: "__workspace__", key: "style.demo", category: "preference",
    value: "Use realistic demo interactions", source: { kind: "user", reference: "original" } });
  const launch = await call("delegate_task", { task: "Make a launch demo", clientRequestId: "film", outcome });
  assert.ok(!launch.isError, JSON.stringify(launch));
  const sent = f.nativeCalls.at(-1)!.arguments as { task: string; workerReference: string };
  assert.equal("outcome" in sent, false);
  assert.match(sent.workerReference, /Use realistic demo interactions/);
  assert.doesNotMatch(sent.task, /Use realistic demo interactions/);
  assert.match(outcomeWake(sent.task, "task"), /tot_project_review/);
  assert.equal(outcomeWake("Edit button text", "quick"), "");
  const worker = nativeProjection({ thread: nativeThread("child", { projectId: "project" }) });
  worker.thread.lineage.parentThreadId = threadId;
  worker.thread.lineage.relationshipToParent = "subagent";
  f.projections.set("child", worker);
  let prompt = sent.task;
  for (let i = 0; i <= 2; i++) {
    const taskId = i ? "task" + i : "task";
    const runId = "run" + i;
    const owner = lead.runs.at(-1)!;
    owner.status = "completed";
    lead.subagents.push({ id: taskId, threadId, childThreadId: "child", runId: owner.id, origin: "app_owned",
      prompt, status: "completed", result: "Looks perfect.", startedAt: String(i) } as ChatSubagent);
    const wake = "wake" + i;
    lead.runs.push(nativeRun(wake, threadId, "running", { ordinal: i + 2, userMessageId: wake, providerThreadId: "bot-provider" }));
    lead.messages.push(nativeMessage(wake, { threadId, runId: wake, createdBy: "agent", creationSource: "server",
      delegatedCompletion: { parentRunId: owner.id, generation: 1, taskIds: [taskId] } }));
    worker.runs.push(nativeRun(runId, "child", "completed", { ordinal: i + 1, delegatedTaskId: taskId }));
    worker.turnItems.push(...[
      { type: "command_execution", id: "probe" + i, input: "probe demo", output: "25 seconds", exitCode: 0 },
      { type: "command_execution", id: "private", input: "config", output: "password=hidden", exitCode: 0 },
    ].map(item => ({ ...item, status: "completed", threadId: "child", runId })) as ChatProjection["turnItems"]);
    const review = (action: string, args = {}) => call("tot_project_review", { action, taskId, runId, ...args });
    assert.match(reviewNotice(f.store, "native", lead, wake), /needs verification/);
    if (!i) {
      worker.thread.lineage.parentThreadId = "different-lead";
      assert.equal((await review("inspect")).isError, true);
      worker.thread.lineage.parentThreadId = threadId;
      assert.equal((await review("accept", { evidenceIds: ["probe0"], findings: ["yes", "yes"] })).isError, true);
    }
    lead.turnItems.push({ type: "dynamic_tool", status: "completed", id: "old-browser" + i, threadId, runId: wake,
      toolName: "tot_browser_snapshot", ordinal: 10 } as ChatProjection["turnItems"][number]);
    // A result without a sequence number must neither count as fresh nor invalidate the cutoff.
    lead.turnItems.push({ type: "dynamic_tool", status: "completed", id: "undated" + i, threadId, runId: wake,
      toolName: "tot_browser_snapshot" } as ChatProjection["turnItems"][number]);
    const inspect = await review("inspect");
    assert.ok(!inspect.isError, JSON.stringify(inspect));
    assert.deepEqual(inspect.structuredContent.plan, outcome);
    assert.equal(inspect.structuredContent.remaining, 2 - i);
    assert.deepEqual(inspect.structuredContent.evidence, [], "direct inspection skips worker logs");
    assert.doesNotMatch(JSON.stringify(inspect), /Looks perfect|password|hidden|old-browser/);
    const findings = ["Saw the form submit.", "Text fits at 375px."];
    assert.equal((await review("accept", { findings, evidenceIds: ["probe" + i] })).isError, true);
    const missingRead = await review("accept", { findings, evidenceIds: ["latest-read"] });
    assert.equal(missingRead.isError, true);
    assert.match(JSON.stringify(missingRead), /tot_project_files action read/);
    assert.equal((await call("tot_thread_send", { threadId: "child", message: "Try again" })).isError, true);
    const reason = "The composer is static. Animate the send and replay at phone width.";
    assert.equal((await review("revise", { reason, runId: "stale" })).isError, true);
    f.store.set(`stopped-run:${runId}`, true);
    assert.equal((await review("revise", { reason })).isError, true);
    f.store.delete(`stopped-run:${runId}`);
    const revise = await review("revise", { reason });
    if (i < 2) {
      assert.ok(!revise.isError, JSON.stringify(revise));
      const last = f.nativeCalls.at(-1)!;
      assert.equal(last.name, "t3_thread_send");
      const correction = last.arguments as { message: string; threadId: string };
      assert.equal(correction.threadId, "child");
      assert.ok(correction.message.includes(reason));
      prompt = correction.message;
    } else {
      assert.match(JSON.stringify(revise), /two correction rounds/);
      lead.turnItems.push({ type: "dynamic_tool", status: "completed", id: "browser", threadId, runId: wake,
        toolName: "tot_browser_snapshot", ordinal: 12 } as ChatProjection["turnItems"][number]);
      assert.equal((await review("accept", { findings, evidenceIds: ["latest-read"] })).structuredContent.action, "accept");
      assert.equal(reviewNotice(f.store, "native", lead, wake), "");
    }
  }
  assert.equal(f.nativeCalls.filter(item => item.name === "t3_thread_send").length, 2);
});

test("execution review keeps just the latest safe diff and check and accepts them in one pass", t => {
  const f = signedWorkerFixture(t);
  const parent = f.projections.get(f.botId)!;
  const plan = { goal: "Fix totals", context: "Imported amounts", criteria: ["Numeric sum"],
    risk: "Strings concatenate", inspect: "Check the mixed import", proof: "execution", effort: "medium" } as const;
  const task = { id: "total", threadId: f.botId, childThreadId: "worker",
    prompt: outcomePrompt({ ...plan, criteria: [...plan.criteria] }, "Fix totals") } as ChatSubagent;
  const items = Array.from({length: 30}, (_, i) => [
    { type: "file_change", id: "edit" + i, fileName: "ledger.js", diffStr: "x".repeat(3000) },
    { type: "command_execution", id: "test" + i, input: "node --test", exitCode: 0,
      output: i === 29 ? "password=hidden" : "y".repeat(3000) + " 12.5 + 1 = 13.5" },
  ]).flat().map(item => ({ ...item, runId: "current", threadId: "worker", status: "completed" }));
  const worker = nativeProjection({ thread: nativeThread("worker"), turnItems: items as ChatProjection["turnItems"] });
  const check = (args: Record<string, unknown>) =>
    reviewResult(f.store, "native", task, worker, "current", parent, "bot-run", args).result;
  const data = JSON.stringify(check({ action: "inspect" }));
  assert.match(data, /edit29/);
  assert.match(data, /13.5/);
  assert.doesNotMatch(data, /password|edit28|test27/);
  assert.ok(data.length < 1800);
  assert.equal(check({ action: "accept", runId: "current", findings: ["Mixed input returned 13.5"],
    evidenceIds: ["edit29", "test28"] })?.runId, "current");
});

test("generated Main attachment waits for its exact run without changing recorded photos", (t) => {
  const f = fixture(t);
  const projector = new StateProjector({ store: f.store } as never);
  const run = { id: "run", userMessageId: "input", status: "running" };
  f.store.set("chat-run:session:run", run);
  const media = {
    type: "image" as const, id: "generated", name: "Generated.png",
    mimeType: "image/png" as const, sizeBytes: 8,
  };
  const generated = nativeMessage("generated:public-images", {
    threadId: "thread", runId: "run", role: "assistant", text: "", streaming: false, attachments: [media],
  });
  f.chat.receiveMessage(generated);
  const read = () => projector.messages().messages.find(({ id }) => id === "tot-chat-message:native:generated:public-images")!;
  assert.equal(read().attachmentRunPending, true);
  assert.equal(read().streaming, false);
  assert.equal(read().sourceThreadId, "thread");
  const photos = read().photos;
  assert.equal(photos[0]?.id, media.id);

  f.store.set("chat-run:another-session:run", { ...run, status: "completed" });
  f.store.set("chat-run:session:other-run", { ...run, id: "other-run", status: "queued" });
  assert.equal(read().attachmentRunPending, true, "neither another session nor another run can release this row");

  const statusTopics: string[][] = [];
  const stop = f.store.subscribe((table, key) => statusTopics.push(changeTopics(table, key)));
  try {
    f.store.set("chat-run:session:run", { ...run, status: "completed" });
    assert.ok(statusTopics.some((topics) => topics.includes("messages")), "a run-only transition wakes Main history");
    assert.equal(read().attachmentRunPending, undefined);
    assert.deepEqual(read().photos, photos, "terminal status releases the unchanged attachment-only message");
    f.store.set("chat-run:session:run", { ...run, status: "interrupted" });
    assert.equal(read().attachmentRunPending, undefined, "an interrupted run is no longer revealing");
  } finally {
    stop();
  }
});

test("Main routes a verified named project ask without making the model retype evidence", async t => {
  const f = fixture(t);
  const actAs = (f.chat.actAs = new ActAs(f.directory, f.store));
  f.store.set("connection", { environmentId: "native", owner: "tot" });
  f.store.set("chat-t3-runtime", { environmentId: "native" });
  f.store.set("discovery", { projects: [
    { id: "calendar", title: "Calendar", workspaceRoot: join(f.directory, "calendar") },
    { id: "other", title: "Calendar Mobile", workspaceRoot: join(f.directory, "calendar-mobile") },
  ] });
  const delivered = t.mock.fn<NonNullable<typeof actAs.delivery>["send"]>(async () => ({
    delivered: true, threadId: "tot-project-bot:calendar",
  }));
  actAs.delivery = { send: delivered, read: async () => ({}), working: () => false };
  const setRequest = (request: string) =>
    f.store.put("work", { ...f.store.all("work", "id=?", "input")[0]!, request });
  const request = "Fix the timezone picker in Calendar. Keep it local and do not merge.";
  setRequest(request);
  const send = { action: "send", message: "Fix the timezone picker." };
  const response = await f.invoke("tot_act_as", send);
  assert.notEqual(response.result.isError, true, response.result.content[0]?.text);
  assert.equal(delivered.mock.calls[0]?.arguments[0], actAs.recipient("project:calendar").id);
  assert.equal(delivered.mock.calls[0]?.arguments[3], "input");
  assert.equal(delivered.mock.calls[0]?.arguments[5]?.workerBriefEvidence, request);
  await f.invoke("tot_act_as", { ...send, evidence: "Please publish this everywhere." });
  await f.invoke("tot_act_as", { ...send, id: "project:other" });
  setRequest("Check Calendar and Calendar Mobile separately.");
  await f.invoke("tot_act_as", send);
  f.store.set("chat-selected-project:input", "calendar");
  await f.invoke("tot_act_as", send);
  setRequest("Investigate Calendar. token=example-sensitive-value");
  await f.invoke("tot_act_as", send);
  assert.equal(delivered.mock.callCount(), 1, "no implicit handoff of sensitive or multi-project input");
  setRequest("Fix the timezone picker.");
  await f.invoke("tot_act_as", send);
  assert.equal(delivered.mock.calls[1]?.arguments[0], actAs.recipient("project:calendar").id);
  setRequest("okay do it");
  const approval = await f.invoke("tot_act_as", { action: "send", id: "project:calendar",
    message: "Proceed with the reviewed cleanup. Recheck the three clean worktrees and five merged branches." });
  assert.notEqual(approval.result.isError, true, JSON.stringify(approval.result));
  assert.equal(delivered.mock.calls[2]?.arguments[0], actAs.recipient("project:calendar").id);
  assert.equal(delivered.mock.calls[2]?.arguments[5]?.workerControlEvidence, "okay do it");
  assert.equal(delivered.mock.calls[2]?.arguments[5]?.workerBriefEvidence, "okay do it");
  f.store.delete("chat-selected-project:input");
  setRequest("Add a regression check in Calendar Mobile.");
  await f.invoke("tot_act_as", send);
  assert.equal(delivered.mock.calls[3]?.arguments[0], actAs.recipient("project:other").id);
  f.store.set("stop:input", true);
  await f.invoke("tot_act_as", send);
  assert.equal(delivered.mock.callCount(), 4);
});
