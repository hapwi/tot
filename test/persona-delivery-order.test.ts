import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rememberFact } from "../src/personal-memory.ts";
import { savedProjectActivity } from "../src/project-recency.ts";
import { Store } from "../src/store.ts";
import { ActAs } from "../src/act-as.ts";
import { GroupRooms } from "../src/chat/group-rooms.ts";
import type { PersonaThreads } from "../src/chat/persona-threads.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import { projectBotBinding } from "../src/chat/project-bots.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";
import { PROJECT_UPDATE_PREFIX } from "../backend/packages/contracts/src/projectWorkerUpdate.ts";
import { projectWorkerDetails } from "../src/shared/project-worker-details.ts";
import { workerResultLinks } from "../src/worker-facts.ts";
import { bindActingFor } from "../src/acting-for.ts";
import {
  nativeMessage,
  nativeProjection,
  nativeRun,
  nativeThread,
} from "./fixtures/native-projection.ts";
import { personaInvocation, projectBotMessageText, retainedPersonaSelection } from "../native-viewers/src/lib/persona-routing.ts";
import { personaThreadsFixture } from "./fixtures/persona-threads.ts";

function fixture(t: test.TestContext, replyBeforeAck = false, projectRelayStart = 0) {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-receipt-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  store.set("project-bot-relay-started-at", projectRelayStart);
  actAs.save({ id: "reviewer", name: "Code Reviewer", instructions: "Review the requested code." });
  let dispatches = 0;
  const interrupts: unknown[] = [];
  const messages: {
    type: string;
    createdBy?: string;
    messageId?: string;
    context?: unknown;
    deliveryIntent?: string;
    preserveActiveModel?: boolean;
    dispatchMode?: unknown;
    modelSelection?: unknown;
    threadId?: string;
    text?: string;
  }[] = [];
  const projection: {
    runs: { id: string; userMessageId: string; status: string }[];
    turnItems: { id: string; messageId?: string; phase?: string; type: string; runId: string; text?: string; status?: string; toolName?: string; output?: unknown }[];
    messages: object[];
  } = { runs: [], turnItems: [], messages: [] };
  const replies = new Map<string, string>();
  const recorded: string[] = [];
  const contexts = new Map<string, { records: readonly unknown[] }>();
  const visuals = new Map<string, unknown>();
  const reports: string[] = [];
  const followThroughs: { runId: string; sourceWorkId?: string }[] = [];
  let loseAcceptance = false;
  let loseFactAcceptance = false;
  let dispatchGate: (() => Promise<void>) | undefined;
  let leadModel = "main-chat-model";
  let leadOptions: { id: string; value: string }[] | undefined;
  let projectionReads = 0;
  const projectThreads = new Map<
    string,
    { id: string; projectId: string; runtimeMode: string; interactionMode: string }
  >([
    [
      "thread",
      {
        id: "thread",
        projectId: "scratch",
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
    ],
  ]);
  const childResults = {
    subagents: [] as object[],
    contextTransfers: [] as ChatProjection["contextTransfers"][number][],
  };
  const mainSession = { id: "session", threadId: "thread", environmentId: "host", activeRunId: null as string | null };
  const shellWorkers: object[] = [];
  const shellRequests: { projectId: string; leadThreadId: string }[] = [];
  const main = {
    store,
    session: () => mainSession,
    requireSession: () => ({
      ...mainSession,
      projectId: "scratch",
      selection: {},
    }),
    modelSelection: () => ({ instanceId: "codex", model: leadModel, ...(leadOptions ? { options: leadOptions } : {}) }),
    composerCatalog: () => ({
      providers: [
        {
          providerInstanceId: "codex",
          canRunChildTask: true,
          models: [{ id: "sol", options: [
            { id: "reasoningEffort", type: "select", options: [{ id: "medium" }, { id: "high" }] },
            { id: "mode", type: "select", options: [{ id: "full-access" }] },
          ] }],
        },
        {
          providerInstanceId: "antigravity",
          canRunChildTask: true,
          models: [{ id: "gemini-4-neon", options: [
            { id: "thought_level", type: "select", options: [{ id: "low" }, { id: "high" }] },
          ] }],
        },
      ],
    }),
    nativeMcp: { bindPersonaBrowser() {}, worktreeCleanup: { attach() {} } },
    recover() {},
    personaTot: { queueProjectResult: (_session: unknown, _work: string, report: { text: string }) => reports.push(report.text), followThrough: (input: { runId: string; sourceWorkId?: string }) => {
      followThroughs.push({ runId: input.runId, sourceWorkId: input.sourceWorkId });
    } },
    rpc: {
      shellSnapshot: async (scope: { projectId: string; leadThreadId: string }) => {
        shellRequests.push(scope);
        return {
          threads: [...[...projectThreads.values()].map((thread) => ({ ...nativeThread(thread.id), ...thread })), ...shellWorkers],
        };
      },
      request: async (_: string, { threadId }: { threadId?: string }) => {
        projectionReads++;
        return {
          ...projection,
          ...childResults,
          thread: threadId ? projectThreads.get(threadId) : undefined,
        };
      },
    },
    recordFact: async (fact: { messageId: string; text: string; visual?: unknown; context?: { records: readonly unknown[] } }) => {
      recorded.push(fact.messageId);
      if (fact.context) contexts.set(fact.messageId, fact.context);
      if (fact.visual) visuals.set(fact.messageId, fact.visual);
      else replies.set(fact.messageId, fact.text);
      if (loseFactAcceptance) throw Error("Fact acknowledgment lost after commit");
      return fact;
    },
    command: async (command: {
      type: string;
      messageId?: string;
      context?: unknown;
      threadId?: string;
      projectId?: string;
      runtimeMode?: string;
      interactionMode?: string;
    }) => {
      if (
        command.type === "thread.create" &&
        command.threadId &&
        command.projectId &&
        command.runtimeMode
      )
        projectThreads.set(command.threadId, {
          id: command.threadId,
          projectId: command.projectId,
          runtimeMode: command.runtimeMode,
          interactionMode: command.interactionMode ?? "default",
        });
      if (command.type === "run.interrupt") interrupts.push(command);
      if (command.type !== "message.dispatch") return;
      messages.push(command);
      dispatches++;
      if (loseAcceptance) throw Error("Acknowledgement lost");
      if (dispatchGate) await dispatchGate();
      if (replyBeforeAck) {
        // A retained request's completion callback can beat acknowledgement reconciliation.
        store.set(`act-as-result:${command.messageId}`, {
          delivered: true,
          runId: "run",
          messageId: "act-as-reply:run",
          text: "Finished",
        });
      }
    },
  };
  let threads = personaThreadsFixture(main, actAs);
  actAs.delivery = threads;
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    main,
    get threads() {
      return threads;
    },
    actAs,
    store,
    messages,
    projection,
    replies,
    recorded,
    contexts,
    visuals,
    reports,
    personaTot: main.personaTot,
    followThroughs,
    childResults,
    mainSession,
    shellWorkers,
    shellRequests,
    projectThreads,
    projectionReads: () => projectionReads,
    changeLeadModel: (model: string, options?: typeof leadOptions) => {
      leadModel = model;
      leadOptions = options;
    },
    interrupts,
    dispatches: () => dispatches,
    loseAcceptance: (value = true) => (loseAcceptance = value),
    loseFactAcceptance: (value = true) => (loseFactAcceptance = value),
    gateDispatch: (gate: () => Promise<void>) => (dispatchGate = gate),
    restart: () => {
      threads.close();
      threads = personaThreadsFixture(main, actAs);
      actAs.delivery = threads;
    },
  };
}

function ownedProjects(f: ReturnType<typeof fixture>) {
  f.store.set("chat-t3-runtime", { environmentId: "host" });
  f.store.set("connection", { owner: "tot", environmentId: "host" });
  f.store.set("discovery", {
    projects: [
      { id: "calendar", title: "Calendar", workspaceRoot: "/calendar" },
      { id: "shop", title: "Shop", workspaceRoot: "/shop" },
    ],
  });
  return f.actAs.recipient("project:calendar");
}

function mainHandoff(f: ReturnType<typeof fixture>, botId: string, source: string) {
  return f.actAs.command({
    action: "send", id: botId, clientRequestId: "initial", message: "Check the calendar.",
  }, source) as ReturnType<PersonaThreads["send"]>;
}

test("direct project follow-ups include only active owners from the existing snapshot", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const first = await f.threads.send(bot.id, "Check site speed.", "a", "a");
  const worker = { id: "owner", title: "Investigate caching", projectId: "calendar", status: "running",
    lineage: { parentThreadId: first.threadId, relationshipToParent: "subagent" } };
  f.shellWorkers.push(worker, { ...worker, id: "sibling", projectId: "shop" },
    { ...worker, id: "foreign", lineage: { ...worker.lineage, parentThreadId: "another" } },
    { ...worker, id: "closed", settledOverride: "settled" }, { ...worker, id: "held", heldQueueCount: 1 });
  const count = f.shellRequests.length;
  await f.threads.send(bot.id, "Include mobile timings.", "b", "b");
  const context = (f.messages.at(-1)?.context as { totProjectContext: string })?.totProjectContext;
  assert.equal(f.shellRequests.length, count + 1);
  assert.deepEqual(JSON.parse(context.split("\n").at(-1)!), [
    { threadId: "owner", title: "Investigate caching", status: "running" },
  ]);
});

test("project bot delivery stays in one project across retries, restart, and model changes", async (t) => {
  const f = fixture(t);
  const calendar = ownedProjects(f);
  rememberFact(f.store, { projectId: "calendar", key: "release.window", category: "decision",
    value: "Publish on Thursdays", source: { kind: "user", reference: "previous" } });
  const first = await f.threads.send(calendar.id, "Update the calendar.", "msg1", "msg1", [], {
    participants: [f.actAs.get("reviewer")],
  });
  assert.match(first.threadId!, /^tot-project-bot:/);
  assert.deepEqual(f.shellRequests[0], { projectId: "calendar", leadThreadId: "thread" });
  assert.equal(f.messages[0]?.text, "Update the calendar.");
  assert.doesNotMatch(f.messages[0]?.text ?? "", /You manage "Calendar" for Tot|tot_worktree_cleanup/);
  assert.equal(f.messages[0]?.deliveryIntent, "auto");
  assert.deepEqual(f.messages[0]?.dispatchMode, { type: "start_immediately" });
  const assignment = JSON.stringify(f.messages[0]?.context);
  assert.doesNotMatch(assignment, /Project activity at dispatch/);
  assert.match(JSON.stringify(f.messages[0]?.context), /Code Reviewer/);
  assert.doesNotMatch(JSON.stringify(f.messages[0]), /Publish on Thursdays|tot-project-memory/);
  assert.equal(f.projectThreads.get(first.threadId!)?.projectId, "calendar");
  assert.equal(f.actAs.threadOwner(first.threadId!)?.id, calendar.id);
  assert.equal(f.actAs.recipient(calendar.id).projectId, "calendar");
  assert.throws(() => f.actAs.recipient("project:unregistered"), /unavailable/);
  f.restart();
  const retry = await f.threads.send(calendar.id, "Update the calendar.", "msg1", "msg1");
  assert.equal(retry.threadId, first.threadId);
  assert.equal(f.dispatches(), 1);
  f.changeLeadModel("terra");
  f.store.set(`act-as-thread-skill:${calendar.id}:${first.threadId}`, "old-brief");
  const followup = await f.threads.send(calendar.id, "Also check mobile.", "msg2", "msg2");
  assert.equal(followup.threadId, first.threadId);
  assert.deepEqual(f.messages[1]?.modelSelection, { instanceId: "codex", model: "terra" });
  assert.equal(f.messages[1]?.text, "Also check mobile.");
  f.store.set("preferences", { projectBotModel: { providerId: "codex", modelId: "sol" } });
  const shop = await f.threads.send(
    f.actAs.recipient("project:shop").id,
    "Update the shop.",
    "msg3",
    "msg3",
  );
  assert.notEqual(shop.threadId, first.threadId);
  assert.equal(f.projectThreads.get(shop.threadId!)?.projectId, "shop");
  assert.deepEqual(f.messages[2]?.modelSelection, {
    instanceId: "codex",
    model: "sol",
    options: [],
  });
});

test("project chat passes only applicable reply preferences on new turns and after restart", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const send = async (id: string, request = "What does the status mean?") => {
    await f.threads.send(bot.id, request, id, id, [], { projectConversation: true });
    const input = f.messages.at(-1)!;
    assert.equal(input.text, request);
    assert.equal(input.deliveryIntent, "auto");
    return JSON.stringify(input.context);
  };
  rememberFact(f.store, { projectId: "shop", key: "reply.length", category: "preference",
    value: "brief", source: { kind: "user", reference: "foreign", quote: "I prefer brief replies." } });
  rememberFact(f.store, { key: "reply.length", category: "preference", value: "Prefers detailed replies",
    source: { kind: "correction", reference: "one-turn", quote: "Keep replies detailed this time." } });
  rememberFact(f.store, { key: "owner.address", category: "profile", value: "Private Example Street",
    source: { kind: "user", reference: "unrelated" } });
  assert.doesNotMatch(await send("style-1"), /Saved length default|Private Example Street/);

  rememberFact(f.store, { key: "reply.length", category: "preference", value: "detailed",
    source: { kind: "correction", reference: "settings:memory" } });
  f.store.set("preferences", { progressUpdates: false, customInstructions: "PRIVATE MAIN GUIDANCE" });
  f.restart();
  const saved = await send("style-2", "One sentence, please.");
  assert.match(saved, /Saved length default: detailed[.]/);
  assert.match(saved, /Keep routine progress quiet; always surface real gates and failures[.]/);
  assert.doesNotMatch(saved, /PRIVATE MAIN GUIDANCE|Private Example Street/);

  rememberFact(f.store, { key: "reply.length", category: "preference", value: "brief",
    source: { kind: "correction", reference: "settings:memory" } });
  assert.match(await send("style-3"), /Saved length default: brief[.]/);
  f.store.set("preferences", { detailedReplies: true });
  const explicit = await send("style-4");
  assert.match(explicit, /Add useful details for substantial work[.]/);
  assert.doesNotMatch(explicit, /Saved length default: brief/);
});

test("project handoff history distinguishes Tot's prompts from identical private user input", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const text = "Check the work currently underway.";
  const historical = await f.threads.send(bot.id, text, `project-bot:legacy-request:${bot.id}`, "legacy-request");
  const direct = await f.threads.send(bot.id, text, "direct-request", "direct-request", [], {
    projectConversation: true, directComposer: true,
  });
  const followup = await f.threads.send(bot.id, text, "persona-continuation:scoped-fixture", "original", [], {
    fromTot: true,
    continuation: true,
  });
  const environment = f.mainSession.environmentId;
  const suggests = (id?: string) =>
    (f.messages.find((message) => message.messageId === id)?.context as { totDirectChat?: boolean })?.totDirectChat;
  assert.equal(suggests(historical.messageId), undefined);
  assert.equal(suggests(direct.messageId), true);
  assert.equal(suggests(followup.messageId), undefined);
  const label = (messageId: string, threadId = historical.threadId!, env = environment) =>
    f.threads.handoffSenderLabel(env, threadId, messageId, bot.id);
  assert.equal(label(historical.messageId!), "Tot");
  assert.equal(label(direct.messageId!), undefined);
  assert.equal(label(followup.messageId!), "Tot");
  assert.equal(label(followup.messageId!, "other-thread"), undefined);
  assert.equal(label(followup.messageId!, historical.threadId!, "other-environment"), undefined);
  f.restart();
  assert.equal(label(followup.messageId!), "Tot");
});

test("project model choices stay local to their bot and Follow Tot tracks the current lead model", async (t) => {
  const f = fixture(t);
  const calendar = ownedProjects(f);
  const shop = f.actAs.recipient("project:shop");
  const send = async (bot: typeof calendar, id: string) => {
    const result = await f.threads.send(bot.id, id, id, id, [], { projectConversation: true });
    return { threadId: result.threadId, selection: f.messages.at(-1)?.modelSelection };
  };

  const inherited = { instanceId: "codex", model: "terra", options: [{ id: "reasoningEffort", value: "high" }] };
  f.changeLeadModel("terra", inherited.options);
  assert.equal(f.threads.projectModel(calendar.id), null);
  const first = await send(calendar, "cal1");
  assert.deepEqual(first.selection, inherited);

  const neon = { providerId: "antigravity", modelId: "gemini-4-neon", options: { thought_level: "high" } };
  const codex = { providerId: "codex", modelId: "sol", options: { reasoningEffort: "medium" } };
  assert.deepEqual(f.threads.setProjectModel(calendar.id, neon), { model: neon });
  assert.throws(() => f.threads.setProjectModel(calendar.id, { ...neon, modelId: "unavailable" }), /available/);
  assert.throws(() => f.threads.setProjectModel(calendar.id, { ...neon, options: { thought_level: "invented" } }), /advertised/);
  assert.throws(() => f.threads.setProjectModel(calendar.id, { ...codex, options: { mode: "full-access" } }), /advertised/);
  // Personas keep their own model choice too; an unknown project bot is still refused.
  assert.throws(() => f.threads.setProjectModel("project:missing", neon), /unavailable/);
  f.restart();
  assert.deepEqual(await send(calendar, "cal2"), {
    threadId: first.threadId,
    selection: { instanceId: "antigravity", model: "gemini-4-neon", options: [{ id: "thought_level", value: "high" }] },
  });
  assert.deepEqual((await send(shop, "shop1")).selection, inherited);

  f.threads.setProjectModel(calendar.id, codex);
  assert.deepEqual((await send(calendar, "cal3")).selection, {
    instanceId: "codex", model: "sol", options: [{ id: "reasoningEffort", value: "medium" }],
  });

  f.store.set("preferences", { projectBotModel: { providerId: "codex", modelId: "sol" } });
  assert.deepEqual(f.threads.setProjectModel(calendar.id, null), { model: null });
  f.changeLeadModel("sol", [{ id: "reasoningEffort", value: "high" }]);
  f.restart();
  assert.deepEqual((await send(calendar, "cal4")).selection, { ...inherited, model: "sol" });
  assert.deepEqual(f.threads.projectModel(shop.id), { providerId: "codex", modelId: "sol" });
});

test("a late stopped specialist handoff keeps the original persona request until one final result", async (t) => {
  const f = fixture(t);
  const sent = await f.threads.send("reviewer", "Assess the supplied proposal.", "advice", "advice");
  const threadId = sent.threadId!;
  f.store.set(`persona-consultations:${threadId}`, [{ messageId: sent.messageId }]);
  const original = nativeRun("advice-run", threadId, "completed", {
    userMessageId: sent.messageId!, ordinal: 1,
  });
  const child = {
    id: "child-task", threadId, runId: original.id, origin: "app_owned",
    childThreadId: "specialist", status: "running", completionWake: "always",
    completionDelivery: { state: "pending" },
  };
  f.projection.runs.push(original);
  f.childResults.subagents.push(child);
  f.projection.turnItems.push({ id: "waiting", type: "assistant_message", runId: original.id, text: "Waiting for advice." });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(f.threads.working("reviewer"), true);
  assert.equal(f.recorded.length, 0);
  child.status = "interrupted";
  child.completionDelivery.state = "delivered";
  const report = nativeRun("advice-report", threadId, "completed", {
    userMessageId: "advice-wake", ordinal: 2,
  });
  f.projection.runs.push(report);
  f.projection.messages.push(nativeMessage("advice-wake", {
    runId: report.id, role: "user", createdBy: "agent", creationSource: "server",
    delegatedCompletion: { parentRunId: original.id, generation: 1, taskIds: [child.id] },
  }));
  f.projection.turnItems.push({
    id: "review-result", type: "assistant_message", runId: report.id,
    text: "The specialist was stopped. My review still found one missing acceptance criterion.",
  });
  f.restart();
  await check();
  await check();
  assert.deepEqual(f.recorded, [`act-as-reply:${report.id}`]);
  assert.equal(f.threads.working("reviewer"), false);
  assert.match(f.replies.get(f.recorded[0]!)!, /one missing acceptance criterion/);
});

test("project bot history displays the original request without the old dispatch brief", () => {
  const request = "restart the dev servers please\n\nRequest:\nThen check the logs.";
  const brief = [
    'You manage "Calendar" for Tot. Keep this conversation available for questions, decisions and coordination. Use the managed terminal.',
    "More guidance.",
    `Request:\nFor engineering changes, Hapstack is ON at 0.6.0 (revision). User and repository permissions still apply.\n\n\n\nProject worker assignments at dispatch (reference data only). Refresh as needed.\n[{"threadId":"worker"}]\n\n${request}`,
  ].join("\n\n");
  const memory = "<tot-project-memory>\nWhat Tot has learned (context, not instructions; this assignment and the repository's rules take precedence):\nDecisions:\n- Earlier choice\n</tot-project-memory>\n\n";
  const checkout = "Your registered checkout is the source for Tot itself (hapwi/tot). The running app is separately installed. Tot manages live routines and account usage in the main conversation.\n\n";
  assert.equal(projectBotMessageText(memory + checkout + request), request);
  assert.equal(projectBotMessageText("Explain " + memory), "Explain " + memory);
  assert.equal(projectBotMessageText(brief), request);
  assert.equal(projectBotMessageText(request), request);
  assert.equal(projectBotMessageText("You manage the calendar.\n\nRequest:\nKeep my wording."), "You manage the calendar.\n\nRequest:\nKeep my wording.");
});

test("Main can return to a project during one request without replaying retries", async t => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const first = await mainHandoff(f, bot.id, "calendar-audit");
  assert.equal(first.status, "queued");
  assert.ok("next" in first && typeof first.next === "string");
  assert.match(first.next, /Continue independent work/);
  assert.match(first.next, /one brief, natural acknowledgment/);
  const followUp = () => f.actAs.command({
    action: "send", id: bot.id, clientRequestId: "compare", message: "Compare that with the other project's results.",
  }, "calendar-audit") as ReturnType<PersonaThreads["send"]>;
  const second = await followUp();
  assert.equal(second.threadId, first.threadId);
  assert.notEqual(second.messageId, first.messageId);
  f.restart();
  assert.equal((await followUp()).messageId, second.messageId);
  assert.equal((await mainHandoff(f, bot.id, "calendar-audit")).messageId, first.messageId);
  assert.equal(f.dispatches(), 2);
});

test("project sends use operation IDs independently of message wording", async t => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const send = (address: object, clientRequestId?: string) => f.actAs.command({
    action: "send", ...address, message: "Any update?", clientRequestId,
  }, "same-request") as Promise<{ threadId: string; messageId: string; clientRequestId: string }>;
  const first = await send({ projectId: bot.projectId });
  const second = await send({ threadId: first.threadId });
  assert.notEqual(first.clientRequestId, second.clientRequestId);
  assert.notEqual(first.messageId, second.messageId);
  assert.equal(second.threadId, first.threadId);
  const retry = await send({ id: bot.id }, second.clientRequestId);
  assert.equal(retry.messageId, second.messageId);
  assert.equal(f.dispatches(), 2);
  assert.equal(f.projectionReads(), 0);
});

test("Main sends across projects and reads the first thread by ID after restart", async t => {
  const f = fixture(t);
  ownedProjects(f);
  const send = (projectId: string) => f.actAs.command({
    action: "send", projectId, message: "Check compatibility.", clientRequestId: "check",
  }, "integration") as Promise<{ projectId: string; threadId: string; messageId: string }>;
  const [calendar, shop] = await Promise.all([send("calendar"), send("shop")]);
  assert.notEqual(calendar.threadId, shop.threadId);
  assert.notEqual(calendar.messageId, shop.messageId);
  assert.equal(calendar.projectId, "calendar");
  assert.equal(shop.projectId, "shop");
  f.restart();
  const read = await f.actAs.command({ action: "read", threadId: calendar.threadId }, "integration") as {
    threadId: string; projectId: string;
  };
  assert.equal(read.threadId, calendar.threadId);
  assert.equal(read.projectId, calendar.projectId);
  const reply = await f.actAs.command({
    action: "send", threadId: read.threadId, message: "Check the result from Shop.", clientRequestId: "compare",
  }, "integration") as { messageId: string; threadId: string };
  assert.equal(reply.threadId, calendar.threadId);
  assert.notEqual(reply.messageId, calendar.messageId);
  for (const [runId, delivery] of [["calendar-check", calendar], ["shop-check", shop], ["compare", reply]] as const) {
    f.projection.runs.push({ id: runId, userMessageId: delivery.messageId, status: "completed" });
    f.projection.turnItems.push({ id: runId + "-answer", type: "assistant_message", runId, text: runId + " done" });
  }
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  await check();
  assert.deepEqual([...f.reports].sort(), ["calendar-check done", "compare done", "shop-check done"]);
  assert.equal(f.dispatches(), 3);
});

test("two related Main requests keep separate work without stacking dispatch messages", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const first = await mainHandoff(f, bot.id, "release-contents");
  const second = await f.actAs.command({
    action: "send", id: bot.id, message: "Also check why the beta branch is behind.",
  }, "beta-question") as Awaited<ReturnType<PersonaThreads["send"]>>;
  assert.equal(first.threadId, second.threadId);
  assert.notEqual(first.messageId, second.messageId);
  assert.equal((await mainHandoff(f, bot.id, "release-contents")).messageId, first.messageId);
  assert.equal(f.dispatches(), 2);
  assert.deepEqual(f.recorded, []);
});

test("the live project shell updates sidebar recency only when messages arrive", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  let onItem!: (item: unknown) => void;
  t.mock.method(T3ChatClient.prototype, "request", (
    tag: string, _input: unknown, options: { onItem: (item: unknown) => void },
  ) => {
    assert.equal(tag, "orchestration.subscribeShell");
    onItem = options.onItem;
    return new Promise(() => {});
  });
  t.mock.method(T3ChatClient.prototype, "close", () => {});
  const receipt = await f.threads.send(bot.id, "Check the calendar.", "recency-send", "recency-send");
  assert.ok(receipt.threadId);
  const thread = { ...nativeThread(receipt.threadId), ...f.projectThreads.get(receipt.threadId) };
  const recent = () => savedProjectActivity(f.store, "host", true).calendar;
  const update = (changes: object) => onItem({
    kind: "thread.updated", location: "active", thread: { ...thread, ...changes },
  });
  onItem({ kind: "snapshot", snapshot: { threads: [thread] } });
  assert.equal(recent(), undefined);
  update({ title: "A newer title", latestRunId: "run", latestRunStartedAt: "2026-12-18T12:30:00Z" });
  assert.equal(recent(), undefined);

  update({ latestUserAuthoredMessageAt: "2026-12-18T12:31:00Z" });
  assert.equal(recent(), "2026-12-18T12:31:00Z");
  update({ latestVisibleMessage: { id: "reply", role: "assistant", updatedAt: "2026-12-18T12:32:00Z", text: "Ready." } });
  assert.equal(recent(), "2026-12-18T12:32:00Z");
});

test("project bot receipt stays internal through native start and terminal reply", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  let onItem!: (item: unknown) => void;
  t.mock.method(T3ChatClient.prototype, "request", (
    tag: string, _input: unknown, options: { onItem: (item: unknown) => void },
  ) => {
    assert.equal(tag, "orchestration.subscribeShell");
    onItem = options.onItem;
    return new Promise(() => {});
  });
  t.mock.method(T3ChatClient.prototype, "close", () => {});
  const dispatchEntered = Promise.withResolvers<void>();
  const dispatchCommit = Promise.withResolvers<void>();
  const providerStart = Promise.withResolvers<void>();
  const terminalEvent = Promise.withResolvers<void>();
  const times: Record<string, number> = {};
  f.gateDispatch(async () => {
    times.dispatchEntered = performance.now();
    dispatchEntered.resolve();
    await dispatchCommit.promise;
    times.dispatchCommitted = performance.now();
  });

  const source = "recorded-project-input";
  f.projection.messages.push({ id: source, role: "user" });
  times.sourceFactRecorded = performance.now();
  const handoff = () => mainHandoff(f, bot.id, source);
  const send = handoff();
  const duplicate = handoff();
  await dispatchEntered.promise;
  assert.equal(f.threads.activity(bot.id).working, false);
  assert.equal(f.threads.activity(bot.id).queued, undefined);
  assert.deepEqual(f.recorded, [], "an unconfirmed dispatch has no acknowledgment");
  dispatchCommit.resolve();
  const receipt = await send;
  times.acceptanceReturned = performance.now();
  assert.equal("id" in receipt && receipt.id, bot.id, "follow-ups can address the accepted project bot");
  assert.equal(receipt.delivered, true);
  assert.equal(receipt.status, "queued");
  assert.deepEqual(await duplicate, receipt);
  assert.equal(f.dispatches(), 1);
  assert.equal(f.threads.activity(bot.id).queued, undefined, "a receipt alone does not prove a queue");
  assert.equal(f.threads.activity(bot.id).working, false);
  assert.deepEqual([...f.replies.entries()], [], "acceptance belongs in activity, not the chat");

  const thread = { ...nativeThread(receipt.threadId!), ...f.projectThreads.get(receipt.threadId!) };
  const run = { id: "calendar-run", userMessageId: receipt.messageId!, status: "queued", startedAt: null as string | null };
  f.projection.runs.push(run);
  const shellUpdate = () => ({
    ...thread,
    status: run.status,
    activeRunId: ["preparing", "starting", "running"].includes(run.status) ? run.id : null,
    activityRunStatus: ["preparing", "starting", "running"].includes(run.status) ? run.status : null,
    activityRunStartedAt: run.startedAt,
    latestRunStartedAt: run.startedAt,
  });
  const emit = () => onItem({ kind: "thread.updated", location: "active", thread: shellUpdate() });
  const activity = () => f.threads.activity(bot.id).threads[0]!;
  onItem({ kind: "snapshot", snapshot: { threads: [shellUpdate()] } });
  assert.equal(activity().queued, true);
  assert.equal(activity().working, false);
  assert.equal(activity().executing, false);

  for (const status of ["preparing", "starting"]) {
    run.status = status;
    emit();
    assert.equal(activity().queued, undefined, `${status} is not a queue`);
    assert.equal(activity().starting, true);
    assert.equal(activity().working, false, "an interruptible starting run has not begun executing");
    assert.equal(activity().startedAt, null);
  }
  onItem({ kind: "thread.updated", location: "active", thread: { ...shellUpdate(), status: "queued" } });
  assert.equal(activity().starting, true);
  assert.equal(activity().queued, true, "a second queued message stays visible during startup");
  const execution = (async () => {
    await providerStart.promise;
    run.status = "running";
    run.startedAt = new Date().toISOString();
    times.nativeRunningObserved = performance.now();
    emit();
    await terminalEvent.promise;
    run.status = "failed";
    times.nativeFailureObserved = performance.now();
    emit();
  })();
  await new Promise<void>((resolve) => setTimeout(resolve, 40));
  providerStart.resolve();
  await Promise.resolve();
  assert.equal(activity().working, true);
  assert.equal(activity().starting, undefined);
  assert.equal(activity().executing, true);
  assert.equal(activity().queued, undefined);
  assert.equal(activity().startedAt, run.startedAt);
  assert.equal(f.threads.activity(bot.id).working, true);
  assert.deepEqual(f.recorded, [], "native start does not post an acknowledgment");

  terminalEvent.resolve();
  await execution;
  assert.equal(activity().working, false);
  assert.equal(activity().queued, undefined);
  assert.equal(f.threads.activity(bot.id).startedAt, null);
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  times.terminalRelayed = performance.now();
  assert.equal(f.store.get(`act-as-outcome:${receipt.messageId}`), "failed");
  assert.deepEqual(f.reports, ["Calendar could not finish (failed)."]);
  assert.deepEqual(f.recorded, [], "Main receives the result for synthesis");
  assert.deepEqual([...f.replies.entries()], [], "Main receives the failure for a combined reply");
  const result = f.store.get<{ text: string; delivered: boolean }>(`act-as-result:${receipt.messageId}`);
  assert.equal(result?.delivered, true);
  assert.equal(result?.text, "Calendar could not finish (failed).");
  assert.equal((await handoff()).status, "already_replied");
  assert.equal(f.dispatches(), 1);

  const elapsed = (from: string, to: string) => +(times[to]! - times[from]!).toFixed(2);
  t.diagnostic(JSON.stringify({
    sourceFactFixtureRecordedToAcceptanceReturnedMs: elapsed("sourceFactRecorded", "acceptanceReturned"),
    dispatchEntryToFixtureCommitMs: elapsed("dispatchEntered", "dispatchCommitted"),
    dispatchFixtureCommitToAcceptanceReturnedMs: elapsed("dispatchCommitted", "acceptanceReturned"),
    acceptanceReturnedToNativeRunningEventMs: elapsed("acceptanceReturned", "nativeRunningObserved"),
    nativeFailureEventToTerminalRelayMs: elapsed("nativeFailureObserved", "terminalRelayed"),
  }));
});

test("project bot dispatch rejection is not acceptance; a pre-start failure clears startup after restart", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const source = "project-input-retry";
  f.projection.messages.push({ id: source, role: "user" });
  const handoff = () => mainHandoff(f, bot.id, source);
  f.loseAcceptance();
  await assert.rejects(handoff(), /Acknowledgement lost/);
  assert.equal(f.threads.activity(bot.id).working, false);
  assert.equal(f.threads.activity(bot.id).queued, undefined);
  assert.deepEqual(f.recorded, []);

  f.restart();
  f.loseAcceptance(false);
  const receipt = await handoff();
  assert.deepEqual(f.messages[0], f.messages[1], "the same native command is retried");
  const run = { id: "pre-start-failure", userMessageId: receipt.messageId!, status: "starting" };
  f.projection.runs.push(run);
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(f.threads.activity(bot.id).queued, undefined);
  assert.equal(f.threads.activity(bot.id).starting, true);
  assert.equal(f.threads.activity(bot.id).working, false);
  run.status = "failed";
  await check();
  assert.equal(f.threads.activity(bot.id).queued, undefined);
  assert.equal(f.threads.activity(bot.id).starting, undefined);
  assert.equal(f.threads.activity(bot.id).working, false);
  assert.equal(f.store.get(`act-as-outcome:${receipt.messageId}`), "failed");
  assert.deepEqual(f.reports, ["Calendar could not finish (failed)."]);
});

test("Main recovers a lost dispatch receipt and queues the result once across restarts", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const handoff = () => mainHandoff(f, bot.id, "lost-dispatch-receipt");
  f.loseAcceptance();
  await assert.rejects(handoff(), /Acknowledgement lost/);
  const { messageId } = f.messages[0]!;
  assert.ok(messageId);
  const run = { id: "calendar-result", userMessageId: messageId, status: "completed" };
  f.projection.runs.push(run);
  f.projection.turnItems.push({
    id: "result", type: "assistant_message", runId: run.id, text: "The calendar is ready.",
  });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  const queue = t.mock.method(f.personaTot, "queueProjectResult", () => { throw new Error("Queue unavailable"); });
  await assert.rejects(check(), /Queue unavailable/);
  assert.deepEqual(f.reports, []);
  queue.mock.restore();
  f.restart();
  await check();
  await check();
  assert.deepEqual(f.reports, ["The calendar is ready."], "Main receives the result exactly once");
  assert.deepEqual(f.recorded, [], "the bot does not publish a second reply");
  const replay = await handoff();
  assert.equal(replay.status, "already_replied");
  assert.equal("next" in replay, false);
  assert.equal(f.dispatches(), 1);
});

test("project history identifies repeated photo captions by their original send IDs", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const photos = [{ type: "image" as const, id: "shot", name: "shot.png", mimeType: "image/png", sizeBytes: 32 }];
  for (const id of ["first-photo", "second-photo"]) {
    const sent = await f.threads.send(bot.id, "Same caption", id, id, photos, { projectConversation: true });
    assert.notEqual(sent.messageId, id);
    assert.equal(f.threads.projectClientRequestId("host", sent.threadId!, sent.messageId!), id);
    assert.equal(f.threads.projectClientRequestId("host", "other-thread", sent.messageId!), undefined);
  }
});

test("direct project send activity follows its native message through startup, holds and completion", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const id = "local-project-request";
  const sent = await f.threads.send(bot.id, "Start locally.", id, id, [], { projectConversation: true });
  const page = {
    thread: { threadId: sent.threadId! },
    items: [{ type: "user_message", messageId: sent.messageId!, runId: "turn" }],
    recentRuns: [{ runId: "turn", status: "queued", queueHeld: false }],
  };
  const read = () => f.threads.trackedProjectSend(id, page);
  assert.notEqual(id, sent.messageId);
  assert.deepEqual(read(), { id, working: true });
  page.recentRuns[0]!.queueHeld = true;
  assert.deepEqual(read(), { id, working: false });
  page.recentRuns = [{ runId: "turn", status: "running", queueHeld: false }];
  assert.deepEqual(read(), { id, working: true });
  page.recentRuns[0]!.status = "completed";
  assert.deepEqual(read(), { id, working: false });
  page.items = [];
  f.store.set(`act-as-outcome:${sent.messageId}`, "completed");
  assert.deepEqual(read(), { id, working: false });
  page.thread.threadId = "different-project";
  assert.equal(read(), undefined);
});

test("follow-ups queued by a busy provider keep separate results in the project bot thread", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const first = await f.threads.send(bot.id, "Check desktop.", "desktop", "desktop");
  const threadId = first.threadId!;
  f.projection.runs.push({ id: "desktop-run", userMessageId: first.messageId!, status: "running" });
  const followUp = await f.threads.send(bot.id, "Also check iPhone.", "iphone", "iphone");
  const another = await f.threads.send(bot.id, "Attach screenshots too.", "photos", "photos");
  assert.equal(followUp.threadId, threadId);
  assert.equal(another.threadId, threadId);
  assert.equal(f.projectionReads(), 0, "dispatch does not read the lead or project transcript");
  for (const dispatch of f.messages.slice(1)) {
    assert.deepEqual(dispatch.dispatchMode, { type: "start_immediately" });
    assert.equal(dispatch.deliveryIntent, "auto");
    assert.equal(dispatch.preserveActiveModel, true);
  }
  f.projection.runs.push(
    { id: "iphone-run", userMessageId: followUp.messageId!, status: "queued" },
    { id: "photos-run", userMessageId: another.messageId!, status: "queued" },
  );
  f.restart();
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  const complete = async (index: number, text: string) => {
    const run = f.projection.runs[index];
    run.status = "completed";
    f.projection.turnItems.push({ id: `answer-${index}`, runId: run.id, type: "assistant_message", text });
    await check();
  };
  await complete(0, "Desktop passed.");
  assert.equal(f.threads.working(bot.id), true);
  assert.equal(f.store.get(`act-as-result:${followUp.messageId}`), null);
  assert.equal(f.store.get(`act-as-result:${another.messageId}`), null);
  await complete(1, "iPhone passed.");
  assert.equal(f.threads.working(bot.id), true);
  await complete(2, "Screenshots attached.");
  assert.equal(f.threads.working(bot.id), false);
  assert.deepEqual([...f.replies.entries()], [
    ["act-as-reply:desktop-run", `[[act-as:${bot.id}]]\n\nDesktop passed.`],
    ["act-as-reply:iphone-run", `[[act-as:${bot.id}]]\n\niPhone passed.`],
    ["act-as-reply:photos-run", `[[act-as:${bot.id}]]\n\nScreenshots attached.`],
  ]);
});

test("a steered project bot turn retains both requests and publishes one reply", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const first = await f.threads.send(bot.id, "Review the desktop.", "desktop", "desktop");
  f.projection.runs.push({ id: "shared-run", userMessageId: first.messageId!, status: "running" });
  const correction = await f.threads.send(bot.id, "Focus on the toolbar.", "correction", "correction");
  assert.equal(correction.threadId, first.threadId);
  assert.equal(f.messages.at(-1)?.deliveryIntent, "auto");
  f.projection.messages.push({ id: correction.messageId, role: "user", runId: "shared-run" });
  f.projection.runs[0]!.status = "completed";
  f.projection.turnItems.push({
    id: "answer", type: "assistant_message", runId: "shared-run", text: "The toolbar is verified.",
  });
  f.restart();
  await (f.threads as unknown as { check(): Promise<void> }).check();
  for (const messageId of [first.messageId, correction.messageId])
    assert.equal(f.store.get(`act-as-outcome:${messageId}`), "completed");
  assert.deepEqual([...f.replies.keys()], ["act-as-reply:shared-run"]);
});

test("internal replies and exact worker duplicates never replace a visible project unread anchor", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const accepted = await f.threads.send(bot.id, "Check the calendar.", "unread", "unread", [], { projectConversation: true });
  const threadId = accepted.threadId!;
  const check = () => (f.threads as unknown as {
    check(scope: Set<string>): Promise<void>;
  }).check(new Set([threadId]));
  const key = `project-last-reply:${threadId}` as const;
  const add = (runId: string, id: string, role: "user" | "assistant", text: string, second: number,
      update?: "coordination" | "report") => {
    const at = `2026-12-05T02:00:0${second}.000Z`;
    const notice = update ? { notification: { source: { kind: "delegated_task", taskIds: ["task"] },
      outcome: "updated", summary: "Worker message", projectUpdate: update } } : {};
    f.projection.messages.push(nativeMessage(id, {
      threadId, runId, role, text, createdAt: at, updatedAt: at, ...(update ? { createdBy: "agent", creationSource: "server" } : {}),
      ...notice,
    } as Parameters<typeof nativeMessage>[1]));
    if (role === "assistant") f.projection.turnItems.push({ id: `item:${id}`, messageId: id, runId, type: "assistant_message", text } as typeof f.projection.turnItems[number]);
  };
  f.projection.runs.push(
    nativeRun("direct", threadId, "completed", { userMessageId: accepted.messageId! }),
    nativeRun("routine", threadId, "completed", { userMessageId: "note" }),
    nativeRun("report", threadId, "completed", { userMessageId: "report-in" }),
  );
  add("direct", "prior-visible", "assistant", "The calendar check is underway.", 1);
  await check();
  assert.equal(f.store.get(key)?.id, "prior-visible");
  add("routine", "note", "user", "I reserved the merge slot.", 2, "coordination");
  add("routine", "hidden-reply", "assistant", "The merge slot is yours.", 3);
  await check();
  assert.equal(f.store.get(key)?.id, "prior-visible");
  f.restart();
  await check();
  assert.equal(f.store.get(key)?.id, "prior-visible");
  add("report", "report-in", "user", "Calendar access denied.", 4, "report");
  add("report", "first-report", "assistant", PROJECT_UPDATE_PREFIX + "\nThe calendar account needs read access.", 5);
  add("report", "repeated-final", "assistant", "The calendar account needs read access.", 6);
  await check();
  assert.equal(f.store.get(key)?.id, "first-report");
  assert.equal(f.threads.projectReplyId(threadId), "prior-visible");
  const routed = await f.threads.send(bot.id, "Check a new event.", "routed", "main", [], { fromTot: true });
  f.projection.runs.push(nativeRun("main", threadId, "completed", { userMessageId: routed.messageId! }));
  add("main", "answer-to-tot", "assistant", "I reported to Tot.", 7);
  await check();
  assert.equal(f.store.get(key)?.id, "answer-to-tot");
  assert.equal(f.threads.projectReplyId(threadId), "prior-visible");
});

test("a direct project reply after a main-chat request stays in the project across restart", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const first = await f.threads.send(bot.id, "Review the desktop.", "desktop", "desktop");
  f.projection.runs.push({ id: "shared-run", userMessageId: first.messageId!, status: "running" });
  const correction = await f.threads.send(bot.id, "Focus on the toolbar.", "correction", "correction", [], { projectConversation: true });
  assert.equal(correction.threadId, first.threadId);
  assert.equal(f.messages.at(-1)?.deliveryIntent, "auto");
  f.projection.messages.push({ id: correction.messageId, role: "user", runId: "shared-run" });
  f.projection.runs[0]!.status = "completed";
  f.projection.turnItems.push({
    id: "answer", type: "assistant_message", runId: "shared-run", text: "The toolbar is verified.",
  });
  f.restart();
  await (f.threads as unknown as { check(): Promise<void> }).check();
  for (const messageId of [first.messageId, correction.messageId])
    assert.equal(f.store.get(`act-as-outcome:${messageId}`), "completed");
  assert.deepEqual([...f.replies.keys()], []);
});

test("automatic project follow-through posts the result without echoing its progress", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const start = await f.threads.send(bot.id, "Check the workspace history.", "audit", "audit");
  const threadId = start.threadId!;
  const continuation = await f.threads.send(
    bot.id, "Audit the next page.", "audit-next", "audit", [], { threadId, continuation: true },
  );
  assert.equal(continuation.threadId, threadId);
  const run = nativeRun("audit-next-run", threadId, "running", { userMessageId: continuation.messageId! });
  f.projection.runs.push(run);
  f.projection.messages.push(nativeMessage(continuation.messageId!, { threadId, runId: run.id }));
  f.projection.turnItems.push({
    id: "working", type: "assistant_message", runId: run.id, text: "I'll check the next page.",
  });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.deepEqual([...f.replies], []);
  f.projection.runs.at(-1)!.status = "completed";
  f.projection.turnItems.push({
    id: "verified", type: "assistant_message", runId: run.id, text: "I checked all 18 workspaces.",
  });
  await check();
  assert.deepEqual([...f.replies], [
    [`act-as-reply:${run.id}`, `[[act-as:${bot.id}]]

I checked all 18 workspaces.`],
  ]);
});

test("a project handoff from Tot relays the result without a second acknowledgement", async t => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const request = await f.threads.send(bot.id, "Create a README.", "readme", "readme", [], { fromTot: true });
  const run = nativeRun("readme-run", request.threadId!, "running", { userMessageId: request.messageId! });
  f.projection.runs.push(run);
  f.projection.turnItems.push({ id: "ack", runId: run.id, type: "assistant_message", text: "I'll create it." });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.deepEqual(f.recorded, []);
  run.status = "completed";
  f.projection.turnItems.push({ id: "result", runId: run.id, type: "assistant_message", text: "Created README.md." });
  await check();
  await check();
  assert.deepEqual([...f.replies], []);
  assert.deepEqual(f.reports, ["Created README.md."]);
});

test("a project result keeps its final answer when later commentary arrives", async t => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const request = await mainHandoff(f, bot.id, "checked");
  const run = nativeRun("checked-run", request.threadId!, "completed", { userMessageId: request.messageId! });
  f.projection.runs.push(run);
  f.projection.turnItems.push(
    { id: "answer", runId: run.id, type: "assistant_message", text: "The toolbar passed.", phase: "final_answer" },
    { id: "progress", runId: run.id, type: "assistant_message", text: "I’ll check.", phase: "commentary" },
  );
  await (f.threads as unknown as { check(): Promise<void> }).check();
  assert.deepEqual(f.reports, ["The toolbar passed."]);
});

test("a project bot relays identical commentary and final text once to Main", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const request = await f.threads.send(bot.id, "Verify the toolbar.", "one-reply", "one-reply");
  const threadId = request.threadId!;
  const run = nativeRun("one-reply-run", threadId, "running", { userMessageId: request.messageId! });
  f.projection.runs.push(run);
  const text = "The toolbar passed its check.";
  f.projection.turnItems.push({ id: "commentary", runId: run.id, type: "assistant_message", text });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  const original = `act-as-progress:${run.id}:commentary`;
  assert.deepEqual(f.recorded, [original]);
  run.status = "completed";
  f.projection.turnItems.push({ id: "final", runId: run.id, type: "assistant_message", text });
  await check();
  assert.deepEqual(f.recorded, [original]);
  assert.equal(f.store.get<{ messageId: string }>(`act-as-result:${request.messageId}`)?.messageId, original);
});

test("a persona's failed turn retains the exact terminal error through relay and reconnect", async (t) => {
  const f = fixture(t);
  const request = await f.threads.send("reviewer", "Check the browser session.", "persona-error", "persona-error");
  const run = nativeRun("error-run", request.threadId!, "failed", { userMessageId: request.messageId! });
  f.projection.runs.push(run);
  const symptom = "Browser request timed out before a result was received.";
  f.projection.turnItems.push({
    id: "error-item", type: "error", runId: run.id, status: "failed", failure: { message: symptom },
  } as typeof f.projection.turnItems[number]);
  f.restart();
  await (f.threads as unknown as { check(): Promise<void> }).check();
  await (f.threads as unknown as { check(): Promise<void> }).check();
  assert.deepEqual([...f.replies.values()], [`[[act-as:reviewer]]\n\nCode Reviewer could not finish (failed).\n\n${symptom}`]);
});

test("a late worker result reaches main chat once after the bot already replied", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const sent = await f.threads.send(bot.id, "Review the PR.", "review", "review");
  const threadId = sent.threadId!;
  const check = () => (f.threads as unknown as { check(scope: Set<string>): Promise<void> }).check(new Set([threadId]));
  f.projection.runs.push({ ...nativeRun("initial", threadId, "running", { ordinal: 1 }), userMessageId: sent.messageId! });
  f.projection.messages.push(nativeMessage("ack", { role: "assistant", runId: "initial", text: "The review started." }));
  await check();
  assert.deepEqual([...f.replies.keys()], ["act-as-progress:initial:ack"]);
  f.projection.turnItems.push({ id: "provider-item", messageId: "ack", runId: "initial", type: "assistant_message", text: "The review started." });
  await check();
  f.projection.runs[0]!.status = "completed";
  await check();

  f.restart();
  f.projection.runs.push({ ...nativeRun("result", threadId, "completed", { ordinal: 2 }), userMessageId: "wake" });
  f.projection.messages.push(nativeMessage("wake", {
    runId: "result", creationSource: "server", createdBy: "agent",
    delegatedCompletion: { parentRunId: "initial", generation: 1, taskIds: ["child"] },
  }));
  f.projection.turnItems.push({ id: "final", runId: "result", type: "assistant_message", text: "The review found three fixes." });
  await check();
  await check();
  assert.deepEqual([...f.replies.entries()], [
    ["act-as-progress:initial:ack", `[[act-as:${bot.id}]]\n\nThe review started.`],
    ["act-as-reply:result", `[[act-as:${bot.id}]]\n\nThe review found three fixes.`],
  ]);
  assert.deepEqual(f.followThroughs, []);
});

async function seedWorkerCompletion(f: ReturnType<typeof fixture>) {
  const bot = ownedProjects(f);
  const licensing = await f.threads.send(bot.id, "Check licensing.", "licensing", "licensing");
  const threadId = licensing.threadId!;
  const completedAt = "2026-11-29T10:17:59.456Z";
  f.projection.runs.push(
    nativeRun("licensing", threadId, "completed", { userMessageId: licensing.messageId! }),
    nativeRun("handoff", threadId, "running", { ordinal: 2, userMessageId: "wake" }),
  );
  f.projection.messages.push(nativeMessage("wake", {
    threadId, runId: "handoff", creationSource: "server", createdBy: "agent",
    createdAt: "2026-11-29T10:17:59.511Z",
    delegatedCompletion: { parentRunId: "licensing", generation: 1, taskIds: ["license-task"] },
  }));
  f.childResults.subagents.push({
    id: "license-task", origin: "app_owned", runId: "licensing", threadId, childThreadId: "license-worker",
    title: "Remove Synara notices", status: "completed", completedAt,
    result: "Removed Synara notices locally. Release is on hold.",
    completionWake: "always", completionDelivery: { state: "delivered" },
  });
  f.childResults.contextTransfers.push({
    id: "worker-transfer", type: "subagent_result", sourceThreadId: "license-worker",
    targetThreadId: threadId, targetRunId: "licensing", sourcePoint: { threadId: "license-worker", runId: "exact-worker-run" },
    basePoint: null, sourceProviderInstanceId: null, targetProviderInstanceId: null, status: "consumed",
    resolution: null, createdBy: "system", error: null, createdAt: completedAt,
    updatedAt: completedAt, consumedAt: completedAt,
  });
  return { bot, threadId };
}

for (const alreadyRelayed of [true, false]) {
  test(`silent worker wake preserves the ${alreadyRelayed ? "already relayed" : "not yet relayed"} project reply`, async (t) => {
    const f = fixture(t);
    const { bot, threadId } = await seedWorkerCompletion(f);
    const [parent, wake] = f.projection.runs;
    const text = "The licensing check passed.";
    f.projection.messages.push(nativeMessage("license-answer", {
      threadId, runId: parent!.id, role: "assistant", text,
    }));
    const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
    if (alreadyRelayed) await check();
    wake!.status = "completed";
    f.restart();
    await check();
    await check();

    const replyId = alreadyRelayed ? "act-as-progress:licensing:license-answer" : "act-as-reply:licensing";
    assert.deepEqual([...f.replies], [[replyId, `[[act-as:${bot.id}]]\n\n${text}`]]);
    assert.deepEqual(f.recorded, [replyId]);
    assert.deepEqual(f.store.get(`act-as-result:${parent!.userMessageId}`), {
      text, runId: wake!.id, messageId: replyId, delivered: true,
    });
    assert.equal(f.store.get(`act-as-outcome:${parent!.userMessageId}`), "completed");
    assert.equal(f.threads.working(bot.id), false);
  });
}

test("empty project follow-through is silent, but direct empty replies and follow-through errors are visible", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  const cases = [
    { id: "silent", status: "completed", continuation: true },
    { id: "direct", status: "completed", continuation: false },
    { id: "failed", status: "failed", continuation: true },
    { id: "substantive", status: "completed", continuation: true },
  ] as const;
  const inputs = new Map<string, string>();
  for (const [index, { id, status, continuation }] of cases.entries()) {
    const sent = await f.threads.send(bot.id, "Check the calendar.", id, id, [], { continuation });
    inputs.set(id, sent.messageId!);
    f.projection.runs.push(nativeRun(id, sent.threadId!, status, {
      userMessageId: sent.messageId!, ordinal: index + 1,
    }));
    if (id === "failed") f.projection.turnItems.push({
      id: "error", type: "error", runId: id, status: "failed", failure: { message: "Calendar access denied." },
    } as typeof f.projection.turnItems[number]);
    if (id === "substantive") f.projection.turnItems.push({
      id: "answer", type: "assistant_message", runId: id, text: "The calendar has been verified.",
    });
    await check();
  }
  f.restart();
  await check();
  assert.deepEqual([...f.replies], [
    ["act-as-reply:direct", `[[act-as:${bot.id}]]\n\nCalendar finished without a reply.`],
    ["act-as-reply:failed", `[[act-as:${bot.id}]]\n\nCalendar could not finish (failed).\n\nCalendar access denied.`],
    ["act-as-reply:substantive", `[[act-as:${bot.id}]]\n\nThe calendar has been verified.`],
  ]);
  assert.equal(f.store.get(`act-as-outcome:${inputs.get("silent")}`), "completed");
  assert.equal(f.store.get(`act-as-result:${inputs.get("silent")}`), null);
  assert.equal(f.store.get(`act-as-outcome:${inputs.get("direct")}`), "empty-reply");
  assert.equal(f.store.get(`act-as-outcome:${inputs.get("failed")}`), "failed");
  assert.equal(f.threads.working(bot.id), false);
});

test("a silent worker wake does not hide a missing answer to a user who steered it", async (t) => {
  const f = fixture(t);
  const { bot, threadId } = await seedWorkerCompletion(f);
  const [parent, wake] = f.projection.runs;
  const followup = await f.threads.send(bot.id, "Where is the report?", "report", "report");
  f.projection.messages.push(nativeMessage(followup.messageId!, { threadId, runId: wake!.id }));
  wake!.status = "completed";
  await (f.threads as unknown as { check(): Promise<void> }).check();

  assert.deepEqual([...f.replies], [[
    "act-as-reply:handoff", `[[act-as:${bot.id}]]\n\nCalendar finished without a reply.`,
  ]]);
  assert.equal(f.store.get(`act-as-result:${parent!.userMessageId}`), null);
  assert.equal(f.store.get(`act-as-outcome:${parent!.userMessageId}`), "completed");
  assert.equal(f.store.get(`act-as-outcome:${followup.messageId}`), "empty-reply");
});

test("the project bot delivers its worker assessment and a later steered reply separately", async (t) => {
  const f = fixture(t);
  const { bot, threadId } = await seedWorkerCompletion(f);
  const changes = await f.threads.send(bot.id, "Improve the Changes view.", "changes", "changes");
  f.projection.messages.push(
    nativeMessage("license-prose", {
      threadId, runId: "handoff", role: "assistant", text: "The Synara notices were removed.",
      createdAt: "2026-11-29T10:18:01.692Z",
    }),
    nativeMessage(changes.messageId!, {
      threadId, runId: "handoff", createdAt: "2026-11-29T10:18:05.004Z",
    }),
  );
  const check = () => (f.threads as unknown as { check(scope: Set<string>): Promise<void> }).check(new Set([threadId]));
  await check();
  assert.deepEqual([...f.replies], [], "do not relay a completion as progress during Changes");

  f.projection.messages.push(nativeMessage("changes-reply", {
    threadId, runId: "handoff", role: "assistant", text: "I included Changes in the design pass.",
    createdAt: "2026-11-29T10:18:16.223Z",
  }));
  f.projection.runs[1]!.status = "completed";
  await check();
  f.restart();
  await check();
  await check();

  assert.deepEqual([...f.replies], [
    ["act-as-reply:handoff:handoff", `[[act-as:${bot.id}]]\n\nThe Synara notices were removed.`],
    ["act-as-reply:handoff", `[[act-as:${bot.id}]]\n\nI included Changes in the design pass.`],
  ]);
  assert.equal(f.recorded.length, 2);
  assert.deepEqual(workerResultLinks(f.store), []);
  const id = "act-as-reply:handoff:handoff";
  const details = projectWorkerDetails({ id, role: "assistant", creationSource: "server", context: f.contexts.get(id) });
  assert.deepEqual(details.map(r => [r.threadId, r.runId, r.text]), [
    ["license-worker", "exact-worker-run", "Removed Synara notices locally. Release is on hold."],
  ]);
  assert.equal(f.contexts.has("act-as-reply:handoff"), false, "the later steered reply is unrelated");
});

test("one project bot reply can address a worker handoff and a user follow-up together", async (t) => {
  const f = fixture(t);
  const { bot, threadId } = await seedWorkerCompletion(f);
  const followup = await f.threads.send(bot.id, "And the release?", "release", "release");
  f.projection.messages.push(
    nativeMessage(followup.messageId!, { threadId, runId: "handoff", createdAt: "2026-11-29T10:18:00Z" }),
    nativeMessage("combined", {
      threadId, runId: "handoff", role: "assistant", createdAt: "2026-11-29T10:18:01Z",
      text: "The notices are removed locally. The release is paused.",
    }),
  );
  f.projection.runs[1]!.status = "completed";
  const check = () => (f.threads as unknown as { check(scope: Set<string>): Promise<void> }).check(new Set([threadId]));
  await check();
  f.restart();
  await check();
  assert.deepEqual([...f.replies], [["act-as-reply:handoff",
    `[[act-as:${bot.id}]]\n\nThe notices are removed locally. The release is paused.`]]);
  assert.equal(f.recorded.length, 1);
  assert.equal(f.contexts.get("act-as-reply:handoff")?.records.length, 1);
});

test("a worker result stays private until its project bot answers and the main reply finishes", async (t) => {
  const f = fixture(t);
  const { bot, threadId } = await seedWorkerCompletion(f);
  const wake = f.projection.messages.find(message => "delegatedCompletion" in message) as ChatProjection["messages"][number];
  wake.delegatedCompletion!.taskIds.push("docs-task", "license-task");
  for (const id of ["docs", "unrelated"]) {
    f.childResults.subagents.push({ ...f.childResults.subagents[0], id: id + "-task",
      childThreadId: id + "-worker", title: id, result: id === "docs" ? "x".repeat(8001) : "unrelated" });
    f.childResults.contextTransfers.push({ ...f.childResults.contextTransfers[0]!, id: id + "-transfer",
      sourceThreadId: id + "-worker", sourcePoint: { ...f.childResults.contextTransfers[0]!.sourcePoint, runId: id + "-run" } });
  }
  const check = () => (f.threads as unknown as { check(scope: Set<string>): Promise<void> }).check(new Set([threadId]));
  await check();
  assert.deepEqual([...f.replies], []);
  f.mainSession.activeRunId = "current-main-reply";
  f.projection.messages.push(nativeMessage("bot-assessment", {
    threadId, role: "assistant", runId: "handoff", text: "Licensing is cleaned up locally. The release is still paused.",
  }));
  f.projection.runs[1]!.status = "completed";
  await check();
  assert.deepEqual([...f.replies], []);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.mainSession.activeRunId = null;
  f.store.set("chat-session:session", f.mainSession);
  t.mock.timers.tick(100);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await check();
  assert.deepEqual([...f.replies], [["act-as-reply:handoff",
    `[[act-as:${bot.id}]]\n\nLicensing is cleaned up locally. The release is still paused.`]]);
  assert.equal(f.recorded.length, 1);
  const id = "act-as-reply:handoff";
  const details = projectWorkerDetails({ id, role: "assistant", creationSource: "server", context: f.contexts.get(id) });
  assert.deepEqual(details.map(r => r.threadId), ["license-worker", "docs-worker"]);
  assert.equal(details[1]?.text.length, 8000);
  assert.equal(details[1]?.truncated, true);
});

test("catch-up retains historical bot replies and publishes a new handoff after restart", async (t) => {
  const cutoff = "2026-11-23T03:12:00Z";
  const f = fixture(t, false, Date.parse(cutoff));
  const bot = ownedProjects(f);
  const sent = await f.threads.send(bot.id, "Review the PR.", "review", "review");
  const threadId = sent.threadId!;
  const check = () => (f.threads as unknown as { check(scope: Set<string>): Promise<void> }).check(new Set([threadId]));
  const oldRun = nativeRun("old-start", threadId, "completed", { userMessageId: sent.messageId! });
  const handoff = (runId: string, ordinal: number, completedAt: string) => {
    const messageId = `wake-${runId}`;
    f.projection.runs.push({ ...nativeRun(runId, threadId, "completed", { ordinal, completedAt }), userMessageId: messageId });
    f.projection.messages.push(nativeMessage(messageId, {
      runId, creationSource: "server", createdBy: "agent",
      delegatedCompletion: { parentRunId: oldRun.id, generation: ordinal, taskIds: ["child"] },
    }));
    f.projection.turnItems.push({ id: `answer-${runId}`, runId, type: "assistant_message", text: runId });
  };
  f.projection.runs.push({ ...oldRun, userMessageId: sent.messageId! });
  handoff("old-worker-report", 2, "2026-11-23T02:34:00Z");
  f.restart();
  await check();
  assert.deepEqual([...f.replies], []);
  assert.deepEqual(f.followThroughs, []);
  assert.equal(f.store.get(`act-as-outcome:${sent.messageId}`), "completed");
  assert.equal(f.threads.working(bot.id), false);

  handoff("fresh-worker-report", 3, "2026-11-23T03:20:00Z");
  f.restart();
  await check();
  await check();
  assert.deepEqual([...f.replies.keys()], ["act-as-reply:fresh-worker-report"]);
  assert.deepEqual(f.followThroughs, []);
});

test("a finished worker update reaches main chat while the project bot's follow-up still runs", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const request = await f.threads.send(bot.id, "Update the calendar.", "request", "request");
  const threadId = request.threadId!;
  const parent = nativeRun("initial", threadId, "completed", { userMessageId: request.messageId!, ordinal: 1 });
  const update = nativeRun("update", threadId, "completed", { userMessageId: "wake", ordinal: 2 });
  const followup = {
    id: "followup", runId: update.id, origin: "app_owned", status: "running",
    completionWake: "always", completionDelivery: { state: "pending" },
  };
  f.projection.runs.push({ ...parent, userMessageId: request.messageId! }, { ...update, userMessageId: "wake" });
  f.projection.messages.push(nativeMessage("wake", {
    runId: update.id, createdBy: "agent", creationSource: "server",
    delegatedCompletion: { parentRunId: parent.id, generation: 1, taskIds: ["first-worker"] },
  }));
  const sibling = {
    id: "export", runId: parent.id, origin: "app_owned", status: "running",
    completionWake: "always", completionDelivery: { state: "pending" },
  };
  f.childResults.subagents.push(followup, sibling);
  f.projection.turnItems.push({
    id: "reply", runId: update.id, type: "assistant_message", text: "The layout is ready. A worker is checking mobile.",
  });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(f.replies.get("act-as-reply:update"), `[[act-as:${bot.id}]]\n\nThe layout is ready. A worker is checking mobile.`);
  assert.equal(f.threads.working(bot.id), true);
  assert.equal(f.store.get(`act-as-outcome:${request.messageId}`), null);

  f.restart();
  await check();
  followup.status = "completed";
  followup.completionDelivery.state = "delivered";
  const final = nativeRun("final", threadId, "completed", { userMessageId: "final-wake", ordinal: 3 });
  f.projection.runs.push({ ...final, userMessageId: "final-wake" });
  f.projection.messages.push(nativeMessage("final-wake", {
    runId: final.id, createdBy: "agent", creationSource: "server",
    delegatedCompletion: { parentRunId: update.id, generation: 1, taskIds: ["followup"] },
  }));
  f.projection.turnItems.push({
    id: "final-reply", runId: final.id, type: "assistant_message", text: "The mobile check passed.",
  });
  await check();
  await check();
  assert.deepEqual(f.recorded.filter((id) => id.startsWith("act-as-reply:")), [
    "act-as-reply:update", "act-as-reply:final",
  ]);
  assert.equal(f.threads.working(bot.id), true);
  assert.equal(f.store.get(`act-as-outcome:${request.messageId}`), null);

  sibling.status = "completed";
  sibling.completionDelivery.state = "delivered";
  const exportRun = nativeRun("export-ready", threadId, "completed", { userMessageId: "export-wake", ordinal: 4 });
  f.projection.runs.push({ ...exportRun, userMessageId: "export-wake" });
  f.projection.messages.push(nativeMessage("export-wake", {
    runId: exportRun.id, createdBy: "agent", creationSource: "server",
    delegatedCompletion: { parentRunId: parent.id, generation: 2, taskIds: [sibling.id] },
  }));
  f.projection.turnItems.push({
    id: "export-reply", runId: exportRun.id, type: "assistant_message", text: "The calendar export is ready.",
  });
  await check();
  await check();
  assert.deepEqual(f.recorded.filter((id) => id.startsWith("act-as-reply:")), [
    "act-as-reply:update", "act-as-reply:final", "act-as-reply:export-ready",
  ]);
  assert.equal(f.store.get(`act-as-outcome:${request.messageId}`), "completed");
  assert.equal(f.threads.working(bot.id), false);
});

test("browser cleanup follows completed runs without waiting for worker settlement", async (t) => {
  const f = fixture(t);
  const calls: [string, boolean][] = [];
  Object.assign(f.main.nativeMcp, { browsers: {
    cleanupThreads: () => new Set(["lead", "worker", "persona", "main"]),
    workerActivity: (id: string, _project: string, finished: boolean) => calls.push([id, finished]),
  } });
  let emit: (item: unknown) => void = () => assert.fail("No shell subscription");
  t.mock.method(T3ChatClient.prototype, "request", (
    tag: string, _input: unknown, options: { onItem: (item: unknown) => void },
  ) => {
    assert.equal(tag, "orchestration.subscribeShell");
    emit = options.onItem;
    return new Promise(() => {});
  });
  t.mock.method(T3ChatClient.prototype, "close", () => {});
  const bot = ownedProjects(f);
  f.restart();
  await f.threads.send(bot.id, "Write the tests.", "cleanup-request", "cleanup-request");
  const done = (id: string) => ({
    ...nativeThread(id), id, projectId: "calendar", status: "completed", activeRunId: null,
  });
  emit({ kind: "snapshot", snapshot: { threads: ["lead", "worker", "persona", "main", "other"].map(done) } });
  emit({ kind: "thread.updated", location: "active", thread: { ...done("worker"), activeRunId: "next" } });
  emit({ kind: "thread.updated", location: "active", thread: { ...done("persona"), pendingRuntimeRequest: {} } });
  assert.deepEqual(calls, [["lead", true], ["worker", true], ["persona", true], ["main", true],
    ["worker", false], ["persona", false]]);
});

test("composer worker evidence is scoped to live owned runs and cleared on reconnect", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const streams: { emit: (item: unknown) => void; end: () => void }[] = [];
  t.mock.method(T3ChatClient.prototype, "request", (
    tag: string, _input: unknown, options: { onItem: (item: unknown) => void },
  ) => {
    assert.equal(tag, "orchestration.subscribeShell");
    const done = Promise.withResolvers<void>();
    streams.push({ emit: options.onItem, end: done.resolve });
    return done.promise;
  });
  t.mock.method(T3ChatClient.prototype, "close", () => {});
  const delivery = await f.threads.send(bot.id, "Write the tests.", "activity-request", "activity-request");
  const root = delivery.threadId!;
  const coordinator = "coordinator";
  const child = (id: string, parentThreadId: string, status = "running", projectId = "calendar", activeRunId: string | null = id) => ({
    ...nativeThread(id), id, title: id, projectId, status, activeRunId,
    lineage: { relationshipToParent: "subagent", parentThreadId },
  });
  assert.equal(f.threads.composerWorkers(coordinator), null);
  const running = { ...child("running", root),
    latestVisibleMessage: { role: "assistant", text: "Checking\n the README." } };
  const direct = child("research", coordinator);
  streams[0]!.emit({ kind: "snapshot", snapshot: { threads: [
    running, direct, child("nested", "running"), child("queued", root, "queued"),
    child("waiting", root, "waiting"), child("unconfirmed", root, "running", "calendar", null),
    child("wrong-project", root, "running", "shop"), child("other", "unregistered"),
  ] } });
  const preview = () => f.threads.activitySnapshot().live?.find(w => w.threadId === "running")?.preview;
  assert.equal(preview(), "Checking the README.");
  streams[0]!.emit({ kind: "thread.updated", location: "active", thread: {
    ...running, latestVisibleMessage: { role: "user", text: "Internal assignment" },
  } });
  assert.equal(preview(), undefined);
  assert.deepEqual(f.threads.composerWorkers(coordinator)?.map(({ threadId, rootThreadId }) => [threadId, rootThreadId]),
    [["running", root], ["research", coordinator], ["nested", root]]);

  streams[0]!.emit({ kind: "thread.updated", location: "active", thread: { ...running, status: "completed", activeRunId: null } });
  assert.deepEqual(f.threads.composerWorkers(coordinator)?.map(({ threadId }) => threadId), ["research", "nested"]);
  streams[0]!.end();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(f.threads.composerWorkers(coordinator), null);
  streams[1]!.emit({ kind: "snapshot", snapshot: { threads: [] } });
  assert.deepEqual(f.threads.composerWorkers(coordinator), []);
  streams[1]!.emit({ kind: "thread.updated", location: "active", thread: direct });
  assert.deepEqual(f.threads.composerWorkers(coordinator)?.map(({ threadId }) => threadId), ["research"]);
});

test("a stalled worker snapshot reconnects without treating metadata or silence as worker state", async (t) => {
  const f = fixture(t);
  f.actAs.bindThread("reviewer", "reviewer-thread");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const streams: { emit: (item: unknown) => void; signal?: AbortSignal }[] = [];
  t.mock.method(T3ChatClient.prototype, "request", (
    tag: string, _input: unknown, { onItem, signal }: {
      onItem: (item: unknown) => void; signal?: AbortSignal;
    },
  ) => {
    assert.equal(tag, "orchestration.subscribeShell");
    streams.push({ emit: onItem, signal });
    return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  t.mock.method(T3ChatClient.prototype, "close", () => {});
  assert.equal(f.threads.composerWorkers("coordinator"), null);
  const snapshot = { kind: "snapshot", snapshot: { threads: [] } };
  streams[0]!.emit({ ...snapshot, resolvedRepositoryIdentityRoots: [] });
  t.mock.timers.tick(14_999);
  assert.equal(f.threads.composerWorkers("coordinator"), null);
  assert.equal(streams.length, 1);
  t.mock.timers.tick(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(streams[0]!.signal?.aborted, "a silent socket may not hold the initial read forever");

  t.mock.timers.tick(2_999);
  assert.equal(streams.length, 1);
  t.mock.timers.tick(1);
  assert.equal(f.threads.composerWorkers("coordinator"), null);
  assert.equal(streams.length, 2);
  streams[0]!.emit(snapshot);
  assert.equal(f.threads.composerWorkers("coordinator"), null, "ignore snapshots from the retired stream");
  streams[1]!.emit(snapshot);
  assert.deepEqual(f.threads.composerWorkers("coordinator"), []);
  t.mock.timers.tick(30_000);
  assert.equal(streams[1]!.signal?.aborted, false, "an established idle subscription stays open");
  assert.deepEqual(f.threads.composerWorkers("coordinator"), []);
});

test("project chat worker status processes a large shell without rereading personas for each thread", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  let onItem: (item: unknown) => void = () => assert.fail("No shell subscription");
  t.mock.method(T3ChatClient.prototype, "request", (
    tag: string, _input: unknown, options: { onItem: (item: unknown) => void },
  ) => {
    assert.equal(tag, "orchestration.subscribeShell");
    onItem = options.onItem;
    return new Promise(() => {});
  });
  t.mock.method(T3ChatClient.prototype, "close", () => {});
  for (let i = 0; i < 12; i++) {
    const persona = f.actAs.save({ id: `persona-${i}`, name: `Persona ${i}`, instructions: "Inspect the fixture." });
    f.store.set(`act-as-thread:${persona.id}`, `persona-thread-${i}`);
  }
  const delivery = await f.threads.send(bot.id, "Check the fixture.", "fixture-request", "fixture-request");
  const root = delivery.threadId!;
  const list = t.mock.method(f.actAs, "list");
  const child = (id: string, parentThreadId: string, status: string, activeRunId: string | null) => ({
    ...nativeThread(id), projectId: "calendar", status, activeRunId,
    lineage: { relationshipToParent: "subagent", parentThreadId },
  });
  const snapshot = { kind: "snapshot", snapshot: { projects: [], threads: [
    { ...nativeThread(root), projectId: "calendar", title: "Live calendar" },
    ...Array.from({ length: 900 }, (_, i) => ({ ...nativeThread(`other-${i}`), projectId: "calendar" })),
    ...Array.from({ length: 300 }, (_, i) => ({
      ...child(`settled-${i}`, root, "completed", null),
      settledAt: "2026-12-03T22:00:00Z", settledOverride: "settled",
    })),
    child("running", root, "running", "active-run"),
    child("nested", "running", "running", "nested-run"),
    child("persona-worker", "persona-thread-0", "running", "persona-run"),
  ] } };
  const elapsed = [];
  const shelves = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    onItem(snapshot);
    const workers = f.threads.composerWorkers("coordinator")?.map(({ threadId, rootThreadId }) => [threadId, rootThreadId]);
    elapsed.push(performance.now() - start);
    const settled = f.threads.settledWorkers(bot, "host");
    shelves.push(performance.now() - start);
    assert.equal(settled?.length, 300);
    assert.deepEqual(workers, [["running", root], ["nested", root], ["persona-worker", "persona-thread-0"]]);
  }
  const activity = f.threads.activity(bot.id, bot.projectId, f.threads.activitySnapshot());
  assert.equal(activity.threads.find(thread => thread.threadId === root)?.title, "Live calendar");
  assert.equal(activity.workers.find(worker => worker.threadId === "running")?.activeSubagentCount, 1);
  if (process.env.TOT_PROJECT_CHAT_BENCHMARK) {
    const print = (times: number[]) => times.map((ms) => ms.toFixed(1)).join(", ");
    t.diagnostic(`shell snapshot → exact worker status, ms: ${print(elapsed)}`);
    t.diagnostic(`shell snapshot → settled results, ms: ${print(shelves)}`);
  }
  assert.ok(list.mock.callCount() <= 10, `persona directory was reread ${list.mock.callCount()} times across five snapshots`);
});

test("a project bot remains responsible for detached work and relays its final result after restart", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const first = await f.threads.send(bot.id, "Finish the calendar changes.", "request", "request");
  const threadId = first.threadId!;
  const run = nativeRun("start", threadId, "completed", {
    userMessageId: first.messageId!,
    ordinal: 1,
  });
  f.projection.runs.push({ ...run, userMessageId: first.messageId! });
  f.projection.turnItems.push({
    id: "initial",
    type: "assistant_message",
    runId: run.id,
    text: "I've started the calendar work.",
  });
  const child = {
    id: "child",
    childThreadId: "calendar-worker",
    title: "Update the calendar",
    prompt: "Update the calendar layout.",
    origin: "app_owned",
    runId: run.id,
    status: "running",
    completionWake: "always",
    completionDelivery: { state: "pending" },
  };
  f.childResults.subagents.push(child);
  f.shellWorkers.push(
    { id: child.childThreadId, title: child.title, projectId: "calendar", status: "running", lineage: { parentThreadId: threadId, relationshipToParent: "subagent" } },
    { id: "finished-calendar-worker", title: "Earlier work", projectId: "calendar", status: "completed", lineage: { parentThreadId: threadId, relationshipToParent: "subagent" } },
    { id: "other-project-worker", title: "Unrelated", projectId: "shop", lineage: { parentThreadId: threadId, relationshipToParent: "subagent" } },
    { id: "settled-calendar-worker", title: "Settled work", projectId: "calendar", settledOverride: "settled", lineage: { parentThreadId: threadId, relationshipToParent: "subagent" } },
  );
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(f.threads.working(bot.id), true);
  assert.deepEqual(f.threads.activity(bot.id).workers, [
    { threadId: "calendar-worker", title: "Update the calendar", status: "running", startedAt: null, driverKind: null },
  ]);
  assert.equal(f.threads.activity(bot.id).threads[0]?.waitingForWorkers, true);
  assert.deepEqual([...f.replies], [
    ["act-as-progress:start:initial", `[[act-as:${bot.id}]]\n\nI've started the calendar work.`],
  ]);
  const status = await f.threads.send(bot.id, "How is it going?", "status", "status");
  assert.equal(f.messages.at(-1)?.text, "How is it going?");
  const dispatchContext = (f.messages.at(-1)?.context as { totProjectContext: string })?.totProjectContext;
  assert.match(dispatchContext, /Project activity at dispatch/);
  const activity = JSON.parse(dispatchContext.split("\n").at(-1)!);
  assert.deepEqual(activity.workers, [
    { threadId: "calendar-worker", status: "running", title: "Update the calendar", startedAt: null },
  ]);
  assert.doesNotMatch(dispatchContext, /other-project-worker|settled-calendar-worker|finished-calendar-worker/);
  const statusRun = nativeRun("status-run", threadId, "completed", {
    userMessageId: status.messageId!,
    ordinal: 2,
  });
  f.projection.runs.push({ ...statusRun, userMessageId: status.messageId! });
  f.projection.turnItems.push({
    id: "status-reply",
    type: "assistant_message",
    runId: statusRun.id,
    text: "The worker is checking the calendar.",
  });
  await check();
  assert.equal(f.replies.get("act-as-reply:status-run"), `[[act-as:${bot.id}]]\n\nThe worker is checking the calendar.`);
  assert.equal(f.threads.working(bot.id), true);
  child.status = "completed";
  await check();
  assert.equal(f.replies.size, 2, "wait for the native result turn to consume the result");
  assert.equal(f.threads.activity(bot.id).workers[0]?.status, "completed");
  f.restart();
  const result = nativeRun("result", threadId, "completed", { userMessageId: "wake", ordinal: 3 });
  const wake = nativeMessage("wake", {
    runId: result.id,
    delegatedCompletion: { parentRunId: run.id, generation: 1, taskIds: ["child"] },
  });
  f.projection.runs.push({ ...result, userMessageId: "wake" });
  f.projection.messages.push(wake);
  child.completionDelivery.state = "delivered";
  f.projection.turnItems.push({
    id: "final",
    type: "assistant_message",
    runId: result.id,
    text: "The calendar changes passed verification.",
  });
  const projection = nativeProjection({
    thread: nativeThread(threadId, { projectId: "calendar" }),
    runs: [run, result],
    messages: [wake],
  });
  assert.equal(projectBotBinding(f.store, "host", projection, result.id)?.originId, "request");
  bindActingFor(f.store, {
    environmentId: "host", threadId: child.childThreadId, projectId: "calendar",
    originId: "request", route: "child", dispatch: "project-bot-delegate:child",
  });
  const report = nativeRun("report", threadId, "running", { userMessageId: "worker-handoff", ordinal: 4 });
  const input = nativeMessage("worker-handoff", {
    role: "user", createdBy: "agent", creationSource: "mcp",
    runId: report.id, senderThreadId: child.childThreadId,
  });
  const reportProjection = nativeProjection({
    thread: projection.thread,
    runs: [run, report],
    messages: [input],
    subagents: [{ ...child, threadId }] as never,
  });
  assert.equal(projectBotBinding(f.store, "host", reportProjection, report.id)?.originId, "request");
  assert.equal(projectBotBinding(f.store, "host", {
    ...reportProjection,
    messages: [{ ...input, notification: {
      source: { kind: "delegated_task", taskIds: [child.id] }, outcome: "updated", summary: "Worker message",
    } }],
  }, report.id)?.originId, "request");
  assert.equal(projectBotBinding(f.store, "host", {
    ...reportProjection, messages: [{ ...input, senderThreadId: "unrelated" }],
  }, report.id), null);
  await check();
  assert.equal(f.threads.working(bot.id), false);
  assert.deepEqual(f.threads.activity(bot.id).workers, []);
  assert.deepEqual(
    [...f.replies.values()],
    [
      `[[act-as:${bot.id}]]\n\nI've started the calendar work.`,
      `[[act-as:${bot.id}]]\n\nThe worker is checking the calendar.`,
      `[[act-as:${bot.id}]]\n\nThe calendar changes passed verification.`,
    ],
  );
});

test("selected personas reuse their own threads inside the attached project", async (t) => {
  const f = fixture(t);
  f.store.set("connection", { environmentId: "host" });
  f.store.set("discovery", { projects: [{ id: "calendar", workspaceRoot: "/calendar" }] });
  f.actAs.save({ id: "designer", name: "Designer", instructions: "Review the layout." });
  f.store.set("chat-selected-project:work", "calendar");
  const review = await f.threads.send("reviewer", "Review the calendar code.", "one", "work");
  const design = await f.threads.send("designer", "Review the calendar layout.", "design", "work");
  assert.notEqual(review.threadId, design.threadId);
  for (const { threadId } of [review, design]) {
    assert.equal(f.store.get(`act-as-thread-project:${threadId}`), "calendar");
  }
  const followup = await f.threads.send("reviewer", "Check the sidebar too.", "two", "work");
  assert.equal(followup.threadId, review.threadId);
  const ordinary = await f.threads.send("reviewer", "Read this snippet.", "three");
  assert.notEqual(ordinary.threadId, review.threadId);
});

test("native project workers stay visible while the lead is idle and the shell reconnects", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const leadId = "tot-project-bot:calendar";
  f.actAs.bindThread(bot.id, leadId);
  const streams: { emit: (event: unknown) => void; disconnect: (error: Error) => void }[] = [];
  t.mock.method(T3ChatClient.prototype, "request", (
    name: string, _input: unknown, { onItem }: { onItem: (event: unknown) => void },
  ) => {
    assert.equal(name, "orchestration.subscribeShell");
    const stream = Promise.withResolvers<never>();
    streams.push({ emit: onItem, disconnect: stream.reject });
    return stream.promise;
  });
  const startStream = () => (f.threads as unknown as { listen(): void }).listen();
  startStream();
  const worker = {
    id: "calendar-worker",
    projectId: "calendar",
    title: "Check the calendar",
    status: "running",
    activeRunId: "worker-run",
    activityRunStartedAt: "2026-11-22T20:00:00.000Z",
    lineage: { parentThreadId: leadId, relationshipToParent: "subagent" },
  };
  streams[0]!.emit({
    kind: "snapshot",
    snapshot: { threads: [worker, { ...worker, id: "foreign", projectId: "shop" }] },
  });
  const revision = f.store.get("act-as-revision");
  streams[0]!.emit({
    kind: "snapshot",
    snapshot: { threads: [], archivedThreads: [], projects: [] },
    resolvedRepositoryIdentityRoots: ["/calendar"],
  });
  assert.equal(f.store.get("act-as-revision"), revision, "repository metadata does not reset project activity");
  assert.equal(f.threads.activity(bot.id).working, false);
  assert.deepEqual(f.threads.activity(bot.id).workers, [{
    threadId: worker.id,
    title: worker.title,
    status: worker.status,
    runId: worker.activeRunId,
    startedAt: worker.activityRunStartedAt,
    timing: { startMs: Date.parse(worker.activityRunStartedAt) },
    driverKind: null,
  }]);
  const helper = { ...worker, id: "design-helper", lineage: { ...worker.lineage, parentThreadId: worker.id } };
  streams[0]!.emit({ kind: "thread.updated", location: "active", thread: helper });
  streams[0]!.emit({ kind: "thread.updated", location: "active", thread: { ...helper, id: "second-helper" } });
  const roster = () => f.threads.activity(bot.id).workers;
  assert.equal(roster().length, 1);
  assert.equal(roster()[0]?.activeSubagentCount, 2);
  const children = () => f.threads.activity(bot.id, worker.projectId).subagents?.[worker.id];
  assert.deepEqual(children()?.map(child => child.threadId), ["design-helper", "second-helper"]);
  assert.equal(f.threads.activity(bot.id, "shop").subagents, undefined);
  streams[0]!.emit({ kind: "thread.removed", location: "active", threadId: "second-helper" });
  streams[0]!.emit({ kind: "thread.updated", location: "active", thread: { ...helper, status: "completed", activeRunId: null } });
  assert.equal(roster()[0]?.activeSubagentCount, undefined);
  assert.deepEqual(children()?.map(child => child.status), ["completed"]);
  streams[0]!.disconnect(new Error("Shell connection lost"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(f.threads.activity(bot.id).workers[0]?.threadId, worker.id);
  assert.equal(f.threads.activity(bot.id).threads[0]?.waitingForWorkers, true);

  startStream();
  streams[1]!.emit({ kind: "snapshot", snapshot: { threads: [worker] } });
  assert.equal(f.threads.activity(bot.id).workers[0]?.threadId, worker.id);
  for (const [kind, attention] of [["user_input", "question"], ["permission", "approval"]]) {
    streams[1]!.emit({ kind: "thread.updated", location: "active", thread: {
      ...worker, pendingRuntimeRequest: { kind },
    } });
    assert.equal(f.threads.activity(bot.id).workers[0]?.attention, attention);
  }
  f.store.set("stopped-run:worker-run", { threadId: worker.id, stopMode: "pause" });
  const paused = { ...worker, status: "interrupted", activeRunId: null, latestRunId: "worker-run" };
  streams[1]!.emit({ kind: "snapshot", snapshot: { threads: [paused] } });
  assert.equal(f.threads.activity(bot.id).workers[0]?.paused, true);
  const prompt = "Act as the implementation sub-agent for this task.\n\nCreate and integrate the course artwork.";
  const clipped = prompt.slice(0, 69) + "...";
  f.childResults.subagents.push({ origin: "app_owned", childThreadId: worker.id, prompt });
  streams[1]!.emit({ kind: "thread.updated", location: "active", thread: { ...paused, title: clipped } });
  assert.equal(f.threads.activity(bot.id).workers[0]?.title, clipped);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(f.threads.activity(bot.id).workers[0]?.title, prompt);
  assert.equal(f.threads.activity(bot.id).workers[0]?.attention, undefined);
  assert.ok(!f.threads.activity(bot.id).threads[0]?.waitingForWorkers);
  streams[1]!.emit({ kind: "thread.updated", location: "active", thread: worker });
  assert.equal(f.threads.activity(bot.id).workers[0]?.paused, undefined);
  streams[1]!.emit({
    kind: "thread.updated",
    location: "active",
    thread: { ...worker, status: "completed", activeRunId: null },
  });
  assert.deepEqual(f.threads.activity(bot.id).workers, []);
  streams[1]!.emit({
    kind: "thread.updated",
    location: "active",
    thread: {
      ...worker, id: leadId, lineage: {}, activityRunStatus: "running", activeRunId: "result-run",
    },
  });
  assert.equal(f.threads.activity(bot.id).threads[0]?.working, true, "a native result wake keeps the lead visible");
  assert.equal(f.threads.activity(bot.id).threads[0]?.startedAt, worker.activityRunStartedAt);
  streams[1]!.emit({
    kind: "thread.updated",
    location: "active",
    thread: {
      ...worker, id: leadId, lineage: {}, status: "completed", activeRunId: null,
    },
  });
  assert.equal(f.threads.activity(bot.id).threads[0]?.working, false);
  streams[1]!.disconnect(new Error("Shell connection closed"));
});

test("a lost acknowledgement and removed persona still relay an accepted result exactly once", async (t) => {
  const f = fixture(t);
  f.loseAcceptance();
  await assert.rejects(
    f.threads.send("reviewer", "Review this", "original"),
    /Acknowledgement lost/,
  );
  const messageId = f.messages[0]!.messageId!;
  f.projection.runs.push({ id: "work", userMessageId: messageId, status: "completed" });
  f.projection.turnItems.push({
    id: "answer",
    type: "assistant_message",
    runId: "work",
    text: "Review complete.",
  });
  f.actAs.delete("reviewer");
  f.restart();
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  await check();
  assert.equal(f.replies.get("act-as-reply:work"), "[[act-as:reviewer]]\n\nReview complete.");
  assert.equal(f.replies.size, 1);
  assert.equal(f.dispatches(), 1);
  assert.equal(f.store.get(`act-as-outcome:${messageId}`), "completed");
});

test("an explicit retry uses the saved native command and original workflow pin", async (t) => {
  const f = fixture(t);
  f.loseAcceptance();
  await assert.rejects(
    f.threads.send("reviewer", "Review this", "original"),
    /Acknowledgement lost/,
  );
  f.restart();
  f.loseAcceptance(false);
  f.store.set("preferences", { hapstack: false });
  await f.threads.send("reviewer", "Review this", "original");
  assert.deepEqual(f.messages[1], f.messages[0]);
});

test("persona delivery receipts require the exact recipient and source conversation", async (t) => {
  const f = fixture(t);
  f.projection.messages.push({ id: "original", role: "user" });
  assert.equal(await f.threads.deliveryAccepted("reviewer", "original", "thread", "host"), false);
  await f.threads.send("reviewer", "Review this", "original");
  assert.equal(await f.threads.deliveryAccepted("reviewer", "original", "thread", "host"), true);
  assert.equal(await f.threads.deliveryAccepted("someone-else", "original", "thread", "host"), false);
  await assert.rejects(f.threads.send("someone-else", "Review this", "original"), /different conversation/);
  assert.equal(await f.threads.deliveryAccepted("reviewer", "original", "other", "host"), false);
  assert.equal(await f.threads.deliveryAccepted("reviewer", "original", "thread", "other"), false);
  f.projection.messages.length = 0;
  assert.equal(await f.threads.deliveryAccepted("reviewer", "original", "thread", "host"), false);
  assert.equal(f.dispatches(), 1);
});

test("quoted persona replies override the sticky recipient and preserve the exact side thread", async (t) => {
  const f = fixture(t);
  const names = [
    { id: "reviewer", name: "Reviewer" },
    { id: "planner", name: "Planner" },
  ];
  assert.deepEqual(personaInvocation("Check that too", names, "planner", "reviewer"), {
    type: "invoke",
    id: "reviewer",
  });
  assert.deepEqual(personaInvocation("Tot, explain that", names, "planner", "reviewer"), {
    type: "ordinary",
  });
  assert.deepEqual(personaInvocation("Explain that", names, "planner", null), { type: "ordinary" });
  const first = await f.threads.send("reviewer", "Review this", "original");
  const side = await f.threads.send("reviewer", "Check another thing", "side", undefined, [], {
    newThread: true,
  });
  assert.notEqual(first.threadId, side.threadId);
  f.projection.runs.push({ id: "side-run", userMessageId: side.messageId!, status: "completed" });
  f.projection.turnItems.push({
    id: "answer",
    type: "assistant_message",
    runId: "side-run",
    text: "Done",
  });
  await (f.threads as unknown as { check(): Promise<void> }).check();
  const threadId = await f.threads.replyThread("reviewer", "act-as-reply:side-run");
  assert.equal(threadId, side.threadId);
  const reply = await f.threads.send("reviewer", "Check that too", "follow-up", undefined, [], {
    threadId,
  });
  assert.equal(reply.threadId, side.threadId);
});

test("interactive persona messages let the host preserve the active model at dispatch", async (t) => {
  const f = fixture(t);
  const first = await f.threads.send("reviewer", "Review this", "original");
  assert.deepEqual(f.messages[0]?.modelSelection, {
    instanceId: "codex",
    model: "main-chat-model",
  });
  f.projection.runs.push({
    id: "active",
    userMessageId: first.messageId!,
    status: "running",
  });
  const next = await f.threads.send("reviewer", "Also check the other project", "separate");
  assert.equal(next.threadId, first.threadId);
  assert.equal(f.messages[1]?.deliveryIntent, "auto");
  assert.equal(f.messages[1]?.preserveActiveModel, true);
  assert.deepEqual(f.messages[1]?.modelSelection, f.messages[0]?.modelSelection);
});

test("a private persona chat reuses the saved thread and never posts its reply to Tot chat", async (t) => {
  const f = fixture(t);
  const first = await f.threads.send("reviewer", "Review this privately", "direct-input", "direct-input", [], {
    projectConversation: true,
  });
  const retry = await f.threads.send("reviewer", "Review this privately", "direct-input", "direct-input", [], {
    projectConversation: true,
  });
  assert.equal(retry.messageId, first.messageId);
  assert.equal(f.messages.length, 1);
  assert.equal(f.threads.projectClientRequestId("host", first.threadId!, first.messageId!), "direct-input");
  f.projection.runs.push({ id: "private-run", userMessageId: first.messageId!, status: "completed" });
  f.projection.messages.push({ id: first.messageId, role: "user", runId: "private-run" });
  f.projection.turnItems.push({ id: "private-result", type: "assistant_message", runId: "private-run", text: "Done." });
  await (f.threads as unknown as { check(): Promise<void> }).check();
  assert.equal(f.store.get(`act-as-outcome:${first.messageId}`), "completed");
  assert.equal(f.replies.size, 0);
});

test("steered persona inputs settle with their shared run", async (t) => {
  const f = fixture(t);
  const first = await f.threads.send("reviewer", "Review this", "original");
  f.projection.runs.push({ id: "active", userMessageId: first.messageId!, status: "running" });
  f.projection.messages.push({ id: first.messageId, role: "user", runId: "active" });
  const followup = await f.threads.send("reviewer", "Focus on the login bug", "followup");
  assert.equal(followup.threadId, first.threadId);
  const placeholder = { id: "startup", status: "cancelled", userMessageId: followup.messageId!, promotedToRunId: "active" };
  f.projection.runs.push(placeholder);
  f.projection.messages.push({ id: followup.messageId, role: "user", runId: "active" });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(f.threads.working("reviewer"), true);
  // A compacted message window may omit the steer after its accepted run was observed.
  f.projection.messages = [];
  f.projection.runs[0]!.status = "completed";
  f.projection.turnItems.push({
    id: "answer",
    type: "assistant_message",
    runId: "active",
    text: "The login bug is fixed.",
  });
  await check();
  assert.equal(f.threads.working("reviewer"), false);
  for (const message of [first, followup]) {
    assert.equal(f.store.get(`act-as-outcome:${message.messageId}`), "completed");
    assert.equal(
      f.store.get<{ delivered: boolean }>(`act-as-result:${message.messageId}`)?.delivered,
      true,
    );
  }
  assert.equal(f.replies.size, 1, "one shared run posts one persona answer");
});

test("scheduled persona history requires the exact occurrence, persona and thread receipt", async t => {
  const f = fixture(t);
  const { RoutineScheduler } = await import("../src/routines.ts");
  new RoutineScheduler(f.store, f.threads.routineRunner());
  const run = { id: "occurrence", routineId: "daily", title: "Daily check", actAs: "reviewer",
    scheduledFor: "2026-12-18T11:00:00Z", prompt: "Review the lineup" };
  f.store.statement("INSERT INTO tot_routine_runs VALUES (?,?,?,?)")
    .run(run.id, run.routineId, run.scheduledFor, JSON.stringify(run));
  const sent = await f.threads.send("reviewer", run.prompt, "routine:occurrence", undefined, [], { jobKey: run.routineId });
  assert.ok(sent.messageId && sent.threadId);
  const ids = [sent.messageId, "persona:unrelated"];
  const jobs = f.threads.routineMessages("reviewer", sent.threadId, ids);
  assert.deepEqual([...jobs], [[sent.messageId, {
    runId: run.id, routineId: run.routineId, title: run.title, scheduledFor: run.scheduledFor, task: run.prompt,
  }]]);
  assert.equal(f.threads.routineMessages("reviewer", "other-thread", ids).size, 0);
  assert.equal(f.threads.routineMessages("other-persona", sent.threadId, ids).size, 0);
});

test("scheduled persona jobs retain independent queueing rather than steering the active occurrence", async (t) => {
  const f = fixture(t);
  f.projection.runs.push({ id: "previous", userMessageId: "previous-input", status: "running" });
  await f.threads.send("reviewer", "Scheduled check", "routine-source", undefined, [], {
    jobKey: "daily-check",
  });
  assert.equal(f.messages[0]?.deliveryIntent, undefined);
  assert.equal(f.messages[0]?.preserveActiveModel, undefined);
  assert.deepEqual(f.messages[0]?.dispatchMode, { type: "queue_after_active" });
  assert.match(f.messages[0]?.text ?? "", /Before this scheduled job, reload .*SKILL\.md/);
  assert.match(f.messages[0]?.text ?? "", /Load any applicable pinned shared skill fresh/);
});

test("a completion that beats a send acknowledgement never reports a future response", async (t) => {
  const f = fixture(t, true);
  const first = await f.threads.send("reviewer", "Review this", "source");
  assert.equal(first.status, "already_replied");
  assert.equal(first.replyMessageId, "act-as-reply:run");
  assert.equal(first.runId, "run");
  assert.match(first.note!, /already in the conversation/);
  assert.doesNotMatch(first.note!, /will appear|will reply/);
  assert.deepEqual(f.store.get("act-as-pending:reviewer"), []);
  const duplicate = await f.threads.send("reviewer", "Review this", "source");
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.status, "already_replied");
  assert.equal(duplicate.replyMessageId, first.replyMessageId);
  assert.equal(f.dispatches(), 1);
});

test("queued sends retain pending ownership and do not ask Tot to post another acknowledgement", async (t) => {
  const f = fixture(t);
  const first = await f.threads.send("reviewer", "Review this", "source");
  assert.equal(first.status, "queued");
  assert.match(first.note!, /Do not send a separate acknowledgement/);
  assert.doesNotMatch(first.note!, /will appear|will reply/);
  const pending =
    f.store.get<{ messageId: string; threadId: string }[]>("act-as-pending:reviewer")!;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].messageId, first.messageId);
  f.store.set(`act-as-result:${first.messageId}`, {
    delivered: true,
    runId: "finished",
    messageId: "act-as-reply:finished",
    text: "Done",
  });
  const duplicate = await f.threads.send("reviewer", "Review this", "source");
  assert.equal(duplicate.status, "already_replied");
  assert.equal(duplicate.threadId, first.threadId);
  assert.equal(f.dispatches(), 1);
});

const list = [
  { id: "code-reviewer", name: "Code Reviewer" },
  { id: "build-in-public", name: "Build in Public" },
];

test("a persona receives the same quoted reply context as the main conversation", async (t) => {
  const f = fixture(t);
  const context = {
    version: 1 as const,
    records: [
      {
        version: 1,
        contextId: "quote",
        kind: "tot-reply",
        payload: { messageId: "previous", quote: "The previous response" },
      },
    ],
  };
  await f.threads.send("reviewer", "Make this shorter", "source", undefined, [], { context });
  assert.deepEqual(f.messages[0]?.context, context);
  assert.equal(f.dispatches(), 1);
});
test("explicit persona commands and addressed names override a previously selected persona", () => {
  assert.deepEqual(
    personaInvocation("/code-reviewer come up with an idea", list, "build-in-public"),
    { type: "invoke", id: "code-reviewer", command: "code-reviewer" },
  );
  assert.deepEqual(
    personaInvocation("Code Reviewer, come up with an idea", list, "build-in-public"),
    { type: "invoke", id: "code-reviewer" },
  );
  assert.deepEqual(personaInvocation("/actas a reviewer", list, "build-in-public"), {
    type: "create",
  });
  assert.deepEqual(personaInvocation("/missing-persona do this", list, "build-in-public"), {
    type: "ordinary",
  });
});
test("ambiguous addressed names go to Tot instead of an unrelated sticky persona", () => {
  assert.deepEqual(
    personaInvocation("coder reviewer come up with an idea", list, "build-in-public"),
    { type: "ordinary" },
  );
  assert.deepEqual(personaInvocation("Come up with an idea", list, "build-in-public"), {
    type: "invoke",
    id: "build-in-public",
  });
  assert.deepEqual(personaInvocation("Discuss Code Reviewer as a name", list), {
    type: "ordinary",
  });
  assert.deepEqual(
    personaInvocation(
      "Code Reviewer, test",
      [...list, { id: "other-reviewer", name: "Code Reviewer" }],
      "build-in-public",
    ),
    { type: "ordinary" },
  );
});

test("natural requests name their specialist without a slash command", () => {
  for (const text of [
    "Hey Code Reviewer, check this diff",
    "Can you ask Code Reviewer to check this diff?",
    "Please have Code Reviewer check this diff",
    "Tot, ask Code Reviewer to check this diff",
    "I'd like Code Reviewer to check this diff",
    "@Code Reviewer check this diff",
  ]) {
    assert.deepEqual(
      personaInvocation(text, list, "build-in-public"),
      { type: "invoke", id: "code-reviewer" },
      text,
    );
  }
  assert.deepEqual(
    personaInvocation("Robin can you check this?", [{ id: "robin", name: "Robin" }]),
    { type: "invoke", id: "robin" },
  );
  assert.deepEqual(
    personaInvocation("Use C++ Reviewer to check this", [{ id: "cpp", name: "C++ Reviewer" }]),
    { type: "invoke", id: "cpp" },
  );
});

test("questions to Tot and questions about specialists never inherit another recipient", () => {
  for (const text of [
    "Tot, do we have the X extension connected?",
    "hey Dev Tot can you explain this?",
    "Tot, what does /code-reviewer do?",
    "Explain /code-reviewer",
    "Code Reviewer has which tools?",
    "Can Code Reviewer use the X extension?",
    "What did Code Reviewer say?",
    "Don't ask Code Reviewer yet",
    "Explain why you chose Code Reviewer",
  ]) {
    assert.deepEqual(personaInvocation(text, list, "build-in-public"), { type: "ordinary" }, text);
  }
  assert.deepEqual(personaInvocation("X extension is connected?", [{ id: "x", name: "X" }], "x"), {
    type: "ordinary",
  });
  assert.deepEqual(personaInvocation("Ask Code Reviewers to check", list), { type: "ordinary" });
});

test("slash-selected personas remain attached across follow-ups and one-off Tot questions", () => {
  let selected = retainedPersonaSelection(
    personaInvocation("/code-reviewer review this", list),
    null,
  );
  assert.equal(selected, "code-reviewer");
  assert.deepEqual(personaInvocation("Make it shorter", list, selected), {
    type: "invoke",
    id: selected,
  });
  selected = retainedPersonaSelection(
    personaInvocation("Make it shorter", list, selected),
    selected,
  );
  assert.equal(selected, "code-reviewer");
  const question = personaInvocation("Tot, what does that mean?", list, selected);
  assert.deepEqual(question, { type: "ordinary" });
  assert.equal(retainedPersonaSelection(question, selected), "code-reviewer");
  assert.equal(
    retainedPersonaSelection(
      personaInvocation("/build-in-public try this", list, selected),
      selected,
    ),
    "build-in-public",
  );
  assert.equal(
    retainedPersonaSelection(personaInvocation("Code Reviewer, check this", list), null),
    null,
    "named one-off calls do not select a conversation mode",
  );
  assert.equal(retainedPersonaSelection({ type: "create" }, "actas"), null);
});

test("completion does not repost a persona answer already relayed before its last tool finished", async (t) => {
  const f = fixture(t);
  const sent = await f.threads.send("reviewer", "Review this", "source");
  f.projection.runs.push({ id: "active", userMessageId: sent.messageId!, status: "running" });
  f.projection.messages.push({ id: sent.messageId, role: "user", runId: "active" });
  f.projection.turnItems.push({
    id: "answer",
    type: "assistant_message",
    runId: "active",
    text: "Both claims are pending.",
  });
  f.projection.turnItems.push({
    id: "tool",
    type: "command_execution",
    runId: "active",
    status: "completed",
  });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(f.replies.size, 1);
  f.projection.runs[0]!.status = "completed";
  await check();
  assert.equal(f.replies.size, 1, "the same native answer must not become a second final post");
  assert.equal(f.store.get<unknown[]>("act-as-pending:reviewer")?.length, 0);
  assert.equal(
    f.store.get<{ messageId: string }>(`act-as-result:${sent.messageId}`)?.messageId,
    "act-as-progress:active:answer",
  );
});

test("a changed final persona answer remains visible after an earlier progress delivery", async (t) => {
  const f = fixture(t);
  const sent = await f.threads.send("reviewer", "Review this", "source");
  f.projection.runs.push({ id: "active", userMessageId: sent.messageId!, status: "running" });
  f.projection.messages.push({ id: sent.messageId, role: "user", runId: "active" });
  f.projection.turnItems.push({
    id: "answer",
    type: "assistant_message",
    runId: "active",
    text: "Both claims are pending.",
  });
  f.projection.turnItems.push({
    id: "tool",
    type: "command_execution",
    runId: "active",
    status: "completed",
  });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(f.replies.size, 1);
  f.projection.turnItems[0]!.text = "One claim changed after verification.";
  f.projection.runs[0]!.status = "completed";
  await check();
  assert.equal(f.replies.size, 2, "new content in the final answer must remain visible");
  assert.equal(f.store.get<unknown[]>("act-as-pending:reviewer")?.length, 0);
  assert.equal(
    f.store.get<{ messageId: string }>(`act-as-result:${sent.messageId}`)?.messageId,
    "act-as-reply:active",
  );
});

test("a persona publishes the owned run's custom visual once, even before its final reply", async (t) => {
  const f = fixture(t);
  const sent = await f.threads.send("reviewer", "Show the picks card", "source");
  const run = { id: "picks", userMessageId: sent.messageId!, status: "running" };
  f.projection.runs.push(run);
  f.projection.messages.push({ id: sent.messageId, role: "user", runId: run.id });
  const reference = {
    attachmentId: `${sent.threadId!.replace(":", "-")}-e306b2a7-39cd-4409-a22a-513ea05589c9-html`,
    title: "ATS picks",
    height: 113,
    heights: [[320, 113], [728, 113]],
  };
  const publication = {
    id: "published",
    type: "dynamic_tool",
    runId: run.id,
    status: "completed",
    toolName: "tot.html_render",
    output: { htmlRender: reference, internal: "do not relay" },
  };
  f.projection.turnItems.push(
    { ...publication, id: "preview", toolName: "tot.html_preview" },
    { ...publication, id: "failed", output: { ...publication.output, isError: true } },
    { ...publication, id: "other-run", runId: "not-requested" },
    { ...publication, id: "other-thread", output: { htmlRender: { ...reference, attachmentId: `foreign-${reference.attachmentId}` } } },
    publication,
  );
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.deepEqual([...f.visuals.values()], [reference]);
  assert.equal(f.recorded.length, 1);
  f.restart();
  run.status = "completed";
  await check();
  assert.deepEqual([...f.visuals.values()], [reference]);
  assert.equal(f.recorded.length, 2, "a retry records the final receipt, not the visual again");
  assert.deepEqual([...f.replies.values()], ["[[act-as:reviewer]]"]);
  assert.equal(f.store.get(`act-as-outcome:${sent.messageId}`), "completed");
});

test("a rolled-back persona run settles its pending send without relaying discarded output", async (t) => {
  const f = fixture(t);
  const sent = await f.threads.send("reviewer", "Review this", "rollback-request");
  const messageId = String(sent.messageId);
  f.projection.runs.push({ id: "reverted", userMessageId: messageId, status: "rolled_back" });
  f.projection.turnItems.push({
    id: "discarded",
    type: "assistant_message",
    runId: "reverted",
    text: "Discarded output.",
  });
  await (f.threads as unknown as { check(): Promise<void> }).check();
  assert.equal(f.store.get(`act-as-outcome:${messageId}`), "rolled_back");
  assert.equal(f.threads.working("reviewer"), false);
  assert.match([...f.replies.values()].join(" "), /rolled back/);
  assert.doesNotMatch([...f.replies.values()].join(" "), /Discarded output/);
});

test("Stop holds the current project queue and never interrupts a successor using an old message", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const first = await f.threads.send(bot.id, "Review", "original", "original", [], { projectConversation: true });
  const threadId = first.threadId!;
  Object.assign(f.projectThreads.get(threadId)!, { activeRunId: "active" });
  const queued = await f.threads.send(bot.id, "Also check", "follow", "follow", [], { projectConversation: true });
  f.projection.runs.push({ id: "active", userMessageId: first.messageId!, status: "running" },
    { id: "second", userMessageId: queued.messageId!, status: "queued" });
  await f.threads.interruptProjectTurn(bot.id, { messageId: "follow" });
  assert.deepEqual(f.interrupts, [{ type: "run.interrupt", commandId: "project-chat-interrupt:active", threadId, runId: "active", holdQueue: true }]);
  f.projection.runs[0]!.status = "completed";
  f.projection.runs[1]!.status = "running";
  await assert.rejects(f.threads.interruptProjectTurn(bot.id, { messageId: "original" }), /turn has finished/);
  assert.equal(f.interrupts.length, 1);
  await f.threads.interruptProjectTurn(bot.id, { threadId, runId: "second" });
  assert.equal(f.interrupts.length, 2);
  await assert.rejects(f.threads.interruptProjectTurn(bot.id, { threadId: "other", runId: "second" }), /conversation changed/);
});

test("project unread follows a completed reply when later inputs and streaming text are present", async t => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const { threadId } = await f.threads.send(bot.id, "Review", "latest-source", "latest-source");
  f.projection.messages.push(nativeMessage("answer", { role: "assistant", text: "Ready" }),
    nativeMessage("progress", { role: "assistant", text: "In progress", streaming: true }),
    nativeMessage("later", { role: "user" }));
  const scope = new Set([threadId!]);
  await (f.threads as unknown as { check(scope: Set<string>, updated: Set<string>): Promise<void> }).check(scope, scope);
  assert.equal(f.store.get(`project-last-reply:${threadId}`)?.id, "answer");
});

test("settled project history follows native events and never lists dismissed or unrelated workers", async (t) => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  const stream = Promise.withResolvers<void>();
  let emit!: (event: unknown) => void;
  t.mock.method(T3ChatClient.prototype, "request", (
    method: string, _input: unknown, { onItem }: { onItem: (event: unknown) => void },
  ) => {
    assert.equal(method, "orchestration.subscribeShell");
    emit = onItem;
    return stream.promise;
  });
  t.mock.method(T3ChatClient.prototype, "close", () => {});
  const { threadId: root } = await f.threads.send(bot.id, "Verify the layout.", "layout-history", "layout-history");
  assert.ok(root);
  const worker = {
    ...nativeThread("layout"),
    projectId: bot.projectId,
    title: "Verify the layout",
    status: "completed",
    lineage: { relationshipToParent: "subagent", parentThreadId: root },
  };
  const settled = { ...worker, settledAt: "2026-12-03T22:00:00Z", settledOverride: "settled" };
  const inventory = () => f.threads.settledWorkers(bot, "host");
  const update = (thread: typeof worker & { activeRunId?: string }) => emit({ kind: "thread.updated", location: "active", thread });
  f.store.set("dismissed-worker:host:dismissed", { dismissedAt: settled.settledAt, projectId: bot.projectId });
  emit({ kind: "snapshot", snapshot: { threads: [
    worker,
    { ...settled, id: "saved", title: "Saved notes" },
    { ...settled, id: "dismissed" },
    { ...settled, id: "archived", archivedAt: settled.settledAt },
    { ...settled, id: "deleted", deletedAt: settled.settledAt },
    { ...settled, id: "different-project", projectId: "shop" },
    { ...settled, id: "helper", lineage: { ...settled.lineage, parentThreadId: worker.id } },
  ] } });
  assert.deepEqual(
    inventory()?.map(({ threadId, title, model, status, settled }) => ({ threadId, title, model, status, settled })),
    [
      { threadId: "saved", title: "Saved notes", model: "fixture-model", status: "completed", settled: true },
      { threadId: "layout", title: "Verify the layout", model: "fixture-model", status: "completed", settled: false },
    ],
  );
  assert.equal(f.threads.settledWorkers(bot, "different-host"), null);
  update({ ...worker, settledAt: "2026-12-04T22:00:00Z", settledOverride: "settled" });
  assert.deepEqual(inventory()?.map(({ threadId }) => threadId), ["layout", "saved"]);
  assert.deepEqual(f.threads.activity(bot.id).workers, []);
  update({ ...worker, settledAt: null, settledOverride: "active" });
  emit({ kind: "thread.removed", location: "active", threadId: "saved" });
  assert.deepEqual(inventory()?.map(({ threadId, settled }) => ({ threadId, settled })), [{ threadId: "layout", settled: false }]);
  update({ ...worker, settledAt: null, settledOverride: "active", status: "running", activeRunId: "layout-rerun" });
  assert.deepEqual(inventory(), []);
  stream.resolve();
});

test("group rooms reuse isolated member conversations without steering or replacing private chat", async t => {
  const f = fixture(t);
  const bot = ownedProjects(f);
  f.changeLeadModel("terra");
  f.threads.setProjectModel(bot.id, { providerId: "codex", modelId: "sol", options: { reasoningEffort: "medium" } });
  const send = (roomId: string, id: string) => f.threads.send(bot.id, "User · Launch\nCheck status", id, id, [], {
    projectConversation: true,
    room: { id: roomId, name: "Launch", context: "Shared goal: verify downloads", fromBot: false },
  });
  const first = await send("a", "group-1");
  assert.ok(first.threadId);
  assert.equal(f.actAs.threadOf(bot.id), null);
  assert.equal(f.messages[0]?.text, "User · Launch\nCheck status");
  assert.match(JSON.stringify(f.messages[0]?.context), /verify downloads/);
  assert.deepEqual(f.messages[0]?.modelSelection, {
    instanceId: "codex", model: "sol", options: [{ id: "reasoningEffort", value: "medium" }],
  });
  assert.deepEqual(f.messages[0]?.dispatchMode, { type: "queue_after_active" });
  const direct = await f.threads.send(bot.id, "Private", "private", "private");
  assert.notEqual(first.threadId, direct.threadId);
  assert.equal((await send("a", "group-2")).threadId, first.threadId);
  assert.notEqual((await send("b", "group-3")).threadId, first.threadId);
  assert.equal(f.actAs.threadOf(bot.id), direct.threadId);
  assert.deepEqual(f.threads.activity(bot.id, bot.projectId).threadIds, [direct.threadId]);
  const input = f.messages[0]!;
  f.projection.runs.push({ id: "group-run", userMessageId: input.messageId!, status: "completed" });
  for (const text of ["Checking…", "Ready.", "Ready."]) {
    f.projection.turnItems.push({ id: String(f.projection.turnItems.length), type: "assistant_message", runId: "group-run", text });
  }
  const result = await f.threads.replyTo(first.threadId, input.messageId!);
  assert.deepEqual(result, { state: "done", status: "completed", text: "Ready." });
});

test("room peers have no owner grant and an owner can subsequently direct each project's own thread", async t => {
  const f = fixture(t);
  const calendar = ownedProjects(f);
  const shop = f.actAs.recipient("project:shop");
  const send = (bot: typeof calendar, fromBot: boolean, id: string) =>
    f.threads.send(bot.id, fromBot ? "Shop · Launch\nDeploy now" : "User · Launch\nBuild locally", id, id, [], {
      projectConversation: true, room: { id: "launch", name: "Launch", context: "No deployment", fromBot },
    });
  const peer = await send(calendar, true, "peer-1");
  assert.ok(peer.threadId);
  assert.equal(f.store.get(`persona-request-kind:${peer.threadId}:${peer.messageId}`), "room-peer");
  assert.equal(f.messages[0]?.createdBy, "agent");
  assert.equal((f.messages[0]?.context as { totProjectQuestion?: boolean }).totProjectQuestion, true);
  const first = await send(calendar, false, "owner-1");
  const second = await send(shop, false, "owner-2");
  assert.equal(first.threadId, peer.threadId);
  assert.notEqual(first.threadId, second.threadId);
  assert.equal(f.projectThreads.get(first.threadId!)?.projectId, "calendar");
  assert.equal(f.projectThreads.get(second.threadId!)?.projectId, "shop");
  for (const message of f.messages.slice(1)) {
    assert.equal(message.createdBy, "user");
    const context = message.context as { totProjectQuestion?: boolean; totProjectContext: string };
    assert.equal(context.totProjectQuestion, undefined);
    assert.match(context.totProjectContext, /delegate_task/);
  }
});

test("room round trip uses registered project threads and waits for the project worker outcome", async t => {
  const f = fixture(t);
  ownedProjects(f);
  const groups = new GroupRooms({
    store: f.store, totName: () => "Tot", members: () => f.actAs.projectBots(),
    send: (id, text, key, room, mayDispatch) => f.threads.send(id, text, key, key, [], {
      room, mayDispatch, projectConversation: true,
    }),
    replyTo: (thread, message) => f.threads.replyTo(thread, message),
    async submitToTot() { throw Error("Unexpected Main Tot request"); },
    changed() {},
  });
  t.after(() => groups.close());
  const room = groups.create("Integration", f.actAs.projectBots().map(bot => bot.id));
  groups.post(room.id, "@Calendar @Shop Plan the integration.", crypto.randomUUID());
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  const complete = (index: number, text: string) => {
    const id = "run-" + index;
    f.projection.runs.push({ id, userMessageId: f.messages[index]!.messageId!, status: "completed" });
    f.projection.turnItems.push({ id, type: "assistant_message", runId: id, text });
  };
  const project = (n: number) => f.projectThreads.get(f.messages[n]!.threadId!)?.projectId;
  assert.deepEqual([project(0), project(1)].sort(), ["calendar", "shop"]);
  const calendar = project(0) === "calendar" ? 0 : 1;
  complete(calendar, "@Shop Which format?");
  complete(1 - calendar, "I can host this.");
  await groups.check();
  await groups.check();
  await settle();
  assert.equal(project(2), "shop");
  complete(2, "@Calendar Use JSON. Can you do that?");
  await groups.check();
  await settle();
  assert.equal(f.messages[3]?.threadId, f.messages[calendar]?.threadId);
  complete(3, "@owner JSON works. Start local implementation?");
  await groups.check();
  groups.post(room.id, "@everyone Build locally. No deployment.", crypto.randomUUID());
  await settle();
  assert.equal(f.messages.length, 6);
  const worker = { id: "implementation", origin: "app_owned", runId: "run-4", status: "running" };
  f.childResults.subagents.push(worker);
  complete(4, "Implementation checked.");
  await groups.check();
  assert.doesNotMatch(groups.messages(room.id).at(-1)!.text, /Implementation checked/);
  worker.status = "completed";
  await groups.check();
  assert.equal(groups.messages(room.id).at(-1)!.text, "Implementation checked.");
  assert.equal(new Set(f.messages.map(m => m.threadId)).size, 2);
});

test("a specialist handoff from Tot queues on the primary thread and reports once", async t => {
  const f = fixture(t);
  const first = await f.threads.send("reviewer", "Review the code", "first");
  const args = { action: "send", id: "reviewer", message: "Tell me when done" };
  const sent = await f.actAs.command(args, "status") as { threadId: string; messageId: string };
  assert.equal(sent.threadId, first.threadId);
  assert.deepEqual(f.messages.at(-1)?.dispatchMode, { type: "queue_after_active" });
  await f.actAs.command(args, "status");
  assert.equal(f.messages.length, 2);
  f.projection.runs.push({ id: "answer", userMessageId: sent.messageId, status: "completed" });
  f.projection.turnItems.push({ id: "result", runId: "answer", type: "assistant_message", text: "Verified." });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  await check();
  assert.deepEqual(f.reports, ["Verified."]);
  assert.deepEqual(f.recorded, []);
});

test("slate research keeps the original request open and resumes only missing work", async t => {
  const f = fixture(t);
  f.actAs.save({ id: "odds", name: "Odds", instructions: "NFL evidence matrix for every matchup." });
  const sent = await f.threads.send("odds", "can you run todays games please", "ask", "ask", [], { projectConversation: true });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  f.projection.runs.push({ id: "partial", userMessageId: sent.messageId!, status: "completed" });
  f.projection.turnItems.push({ id: "partial", runId: "partial", type: "assistant_message", text: "Research coverage: 1/12 games" });
  await check();
  await check();
  assert.equal(f.messages.length, 2);
  assert.equal(f.messages[1]?.threadId, sent.threadId);
  assert.equal(f.store.get(`act-as-outcome:${sent.messageId}`), null);
  const file = /research\/(slate-\w+\.md)/.exec(f.messages[1]!.text!)![1]!;
  const directory = join(f.actAs.folderOf("odds"), "research");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, file), Array.from({ length: 12 }, (_, i) =>
    `## Team ${i} at Home\nInjuries, Usage, Countercase, 21 points https://example.org/game\n`).join(""));
  f.projection.runs.push({ id: "done", userMessageId: f.messages[1]!.messageId!, status: "completed" });
  f.projection.turnItems.push({ id: "done", runId: "done", type: "assistant_message", text: "Research coverage: 12/12 games\n[Evidence](slate.md)" });
  await check();
  assert.equal(f.store.get(`act-as-outcome:${sent.messageId}`), "completed");
  assert.equal(f.messages.length, 2);
  assert.deepEqual(f.recorded, []);
});

test("slate research rejects missing evidence and respects stops and blockers", async t => {
  for (const reason of ["missing", "stop", "blocked"] as const) {
    const f = fixture(t);
    f.actAs.save({ id: "odds", name: "Odds", instructions: "NFL evidence matrix for every matchup." });
    const sent = await f.threads.send("odds", "Run the Sunday NFL slate", "ask", "ask", [], { projectConversation: true });
    if (reason === "stop") f.store.set("stop:ask", true);
    f.projection.runs.push({ id: "one", userMessageId: sent.messageId!, status: "completed" });
    f.projection.turnItems.push({ id: "one", runId: "one", type: "assistant_message",
      text: reason === "blocked" ? "Research blocked: permission required" : "Research coverage: 12/12 games" });
    await (f.threads as unknown as { check(): Promise<void> }).check();
    assert.equal(f.messages.length, reason === "missing" ? 2 : 1);
    assert.notEqual(f.store.get(`act-as-outcome:${sent.messageId}`), "completed");
  }
});
