import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { ActAs, actAsTools } from "../src/act-as.ts";
import { StateFeed, StateProjector } from "../src/state-feed.ts";
import { createPersonaCatalog } from "../web/src/lib/persona-catalog.ts";
import { personaSetupMessages } from "../web/src/lib/persona-setup.ts";
import { personaThreadsFixture } from "./fixtures/persona-threads.ts";

const persona = { id: "fantasy", name: "Fantasy Manager", instructions: "Review the team." };

test("persona briefs name native Tot browser tools and retain account-action boundaries", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-brief-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const saved = actAs.save(persona);
  // The thread receives a pointer; Tot's rules live in their own file it reads by path.
  const pointer = actAs.brief(saved);
  assert.ok(pointer.includes(join(directory, "act-as", "fantasy", "SKILL.md")));
  assert.ok(pointer.includes(actAs.rulesPath("fantasy")));
  assert.match(pointer, /Read both files before your first reply/);
  assert.ok(pointer.length < 800, "the skill and rules are not pasted inline");
  assert.doesNotMatch(pointer, /Review the team\./);
  const brief = actAs.rules(saved);
  assert.equal(readFileSync(actAs.rulesPath("fantasy"), "utf8"), `${brief}\n`);
  assert.match(
    actAs.briefUpdate(saved),
    /^Your skill or Tot's rules for personas changed\. Re-read /,
  );
  assert.match(brief, /Tot's native tot_browser_\*/);
  assert.match(brief, /connected apps, plugins and native web\/search tools first/);
  assert.match(brief, /default to native web\/search\/fetch/);
  assert.match(brief, /A crawler failure is not proof that the browser is blocked/);
  assert.match(
    brief,
    /open the relevant source page in your own Tot browser tab and inspect the rendered content/,
  );
  assert.match(brief, /Close tabs you created with tot_browser_close tabId/);
  assert.match(brief, /coverage checklist before researching/);
  assert.match(brief, /each requested category and each entity or side being compared/);
  assert.match(brief, /team records, team statistics and player statistics/);
  assert.match(brief, /source\/category evidence matrix/);
  assert.match(brief, /instead of calling partial research complete/);
  assert.match(
    brief,
    /Do not shorten the required workflow for a test, preview or untracked analysis/,
  );
  assert.match(
    brief,
    /answer simple follow-ups directly without unnecessarily rerunning a full analysis/,
  );
  assert.match(brief, /do not open a managed tab for routine research/);
  assert.match(brief, /A provider app connection and a website login are separate/);
  assert.doesNotMatch(brief, /browser tools whenever/);
  assert.doesNotMatch(brief, /native t3-code/);
  assert.match(brief, /never replace execution with instructions for the user/);
  assert.match(brief, /a quality bar .* is a request to do that work now/);
  assert.match(brief, /Never end a turn with only a plan, a design or a promise/);
  assert.match(brief, /do not repeat that answer in your final outcome/);
  assert.match(brief, /Report only new findings/);
  assert.match(brief, /Work with the others without being asked/);
  assert.match(brief, /consult it again when its answer raises a follow-up/);
  assert.match(brief, /message Tot with tot_message_tot; Tot answers in this thread/);
  assert.match(
    brief,
    /Editing your skill or notes records how you will work; it is not the work itself/,
  );
  assert.match(
    brief,
    /write, run and test scripts, programs or data pipelines in your notes folder/,
  );
  assert.match(brief, /your own managed Tot browser tab in the background/);
  assert.match(brief, /reuse your own tabId when available/);
  assert.match(brief, /reuseExistingTab:false only for a separate parallel tab/);
  assert.match(brief, /Do not navigate another persona's or the user's tab/);
  assert.match(brief, /Honor authority already granted by the user's request or your saved skill/);
  assert.match(brief, /perform it yourself in your managed tab after approval/);
  assert.match(brief, /Verify the resulting site state or tool receipt/);
  assert.match(brief, /Preserve all user permissions, stops and approval gates/);
  assert.match(brief, /Continue the user's conversation naturally/);
  assert.match(brief, /do not introduce yourself again or narrate a handoff back to Tot/);
  const guidance = actAsTools[0]!.description;
  assert.match(guidance, /Mere mentions of a persona, app or topic are not assignments/);
  assert.match(
    guidance,
    /questions about extensions, connections, settings or a persona's capabilities as Tot/,
  );
});
const create = {
  id: "create",
  type: "user_message",
  text: 'Manage my team\n<tot-act-as>{"create":true}</tot-act-as>',
};
const reply = (id: string, runId = "run") => ({
  id,
  type: "assistant_message",
  text: "A reply",
  runId,
});
const save = (output: unknown = { structuredContent: persona }) => ({
  id: "save",
  type: "dynamic_tool",
  toolName: "mcp__tot__tot_act_as",
  status: "completed",
  runId: "save-run",
  input: { action: "save", id: "fantasy" },
  output,
});

test("persona saves, edits and deletion publish a revision through the real state feed", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-personas-"));
  const store = new Store(directory);
  const actAs = new ActAs(directory, store);
  const projector = new StateProjector({ store } as never);
  const frames: { topics: string[] }[] = [];
  const feed = new StateFeed(
    { store, read: () => projector.read(["personas"]) } as never,
    (frame) => frames.push(frame),
  );
  t.after(() => {
    feed.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const initial = feed.rev;
  actAs.command({ action: "save", ...persona });
  feed.flush();
  assert.deepEqual(frames[0]?.topics, ["personas"]);
  const revision = feed.delta(initial).personasRevision;
  assert.equal(typeof revision, "string");
  assert.equal(actAs.list()[0]?.id, "fantasy");
  actAs.save({ ...persona, name: "Playoff Manager" });
  feed.flush();
  assert.notEqual(feed.value.personasRevision, revision);
  assert.equal(actAs.list()[0]?.name, "Playoff Manager");
  const beforeFailure = feed.value.personasRevision;
  assert.throws(() => actAs.save({ ...persona, name: "" }));
  feed.flush();
  assert.equal(feed.value.personasRevision, beforeFailure);
  actAs.delete("fantasy");
  feed.flush();
  assert.equal(frames.length, 3);
  assert.deepEqual(actAs.list(), []);
});

test("a save notification during a persona fetch triggers a trailing fetch without app reload", async () => {
  const reads: ((value: string[]) => void)[] = [];
  const catalog = createPersonaCatalog(
    () => new Promise<string[]>((resolve) => reads.push(resolve)),
  );
  const observations: string[][] = [];
  const stop = catalog.subscribe(() => observations.push(catalog.getSnapshot()));
  const first = catalog.refresh();
  const saved = catalog.refresh();
  assert.equal(first, saved);
  reads[0]!([]);
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  assert.equal(reads.length, 2);
  reads[1]!(["fantasy"]);
  await saved;
  assert.deepEqual(catalog.getSnapshot(), ["fantasy"]);
  assert.ok(observations.some((items) => items.length === 0));
  assert.deepEqual(observations.at(-1), ["fantasy"]);
  stop();
});

test("a late old-host persona fetch never replaces the selected host's list", async () => {
  const reads: ((value: string[]) => void)[] = [];
  const catalog = createPersonaCatalog(
    () => new Promise<string[]>((resolve) => reads.push(resolve)),
  );
  const old = catalog.refresh();
  catalog.reset();
  const current = catalog.refresh();
  reads[1]!(["current"]);
  await current;
  reads[0]!(["old"]);
  await old;
  assert.deepEqual(catalog.getSnapshot(), ["current"]);
});

test("creation, clarification and a confirmed save update one stable setup flow", () => {
  const setup = personaSetupMessages([
    create,
    reply("question"),
    { id: "answer", type: "user_message", text: "Daily" },
    reply("question2"),
    save(),
    reply("saved", "save-run"),
    { id: "next", type: "user_message", text: "Run it" },
    reply("normal", "next-run"),
  ]);
  assert.equal(setup.size, 3);
  for (const state of setup.values()) {
    assert.equal(state.anchorId, "question");
    assert.equal(state.contentId, "saved");
    assert.equal(state.flowId, "create");
    assert.equal(state.phase, "saved");
    assert.equal(state.id, "fantasy");
    assert.equal(state.name, "Fantasy Manager");
  }
  assert.equal(setup.has("normal"), false);
});

test("unrelated routine requests and background replies never inherit setup", () => {
  const setup = personaSetupMessages([
    { ...create, runId: "setup-run" },
    reply("setup-question", "setup-run"),
    { id: "background", type: "user_message", createdBy: "agent", text: "A worker finished" },
    reply("background-reply", "background-run"),
    {
      id: "routine",
      type: "user_message",
      text: 'Set up a routine in two minutes\n<tot-act-as>{"available":[]}</tot-act-as>',
    },
    reply("routine-reply", "routine-run"),
    { id: "routine-again", type: "user_message", text: "Set up a routine in two minutes" },
    reply("second-reply", "another-run"),
  ]);
  assert.deepEqual([...setup.keys()], ["setup-question"]);
});

test("reply prose and mismatched output cannot manufacture a saved persona", () => {
  for (const output of [
    null,
    { isError: true, structuredContent: persona },
    { ...persona, id: "other" },
  ]) {
    const setup = personaSetupMessages([
      create,
      save(output),
      { ...reply("claim", "save-run"), text: "Fantasy Manager is saved." },
    ]);
    assert.notEqual(setup.get("claim")?.phase, "saved");
  }
  const failed = personaSetupMessages([
    create,
    { ...save(), status: "failed" },
    reply("failed", "save-run"),
  ]);
  assert.equal(failed.get("failed")?.phase, "failed");
});

test("ordinary chat and persona invocations do not get setup framing", () => {
  assert.equal(personaSetupMessages([reply("ordinary")]).size, 0);
  assert.equal(
    personaSetupMessages([
      create,
      { id: "invoke", type: "user_message", text: '<tot-act-as>{"invoke":"fantasy"}</tot-act-as>' },
      reply("called"),
    ]).size,
    0,
  );
});

test("natural creation requests decode serialized native save receipts", () => {
  const items = [
    {
      id: "natural",
      type: "user_message",
      text: "Can you create any persona related to coding?",
      runId: "create-run",
    },
    { ...reply("progress", "create-run"), streaming: true },
    {
      ...save(),
      runId: "create-run",
      input: JSON.stringify({ action: "save", id: persona.id }),
      output: JSON.stringify({ content: [{ type: "text", text: JSON.stringify(persona) }] }),
    },
    { ...reply("done", "create-run"), text: "Created Fantasy Manager", streaming: false },
  ];
  const state = personaSetupMessages(items).get("progress")!;
  assert.equal(state.anchorId, "progress");
  assert.equal(state.contentId, "done");
  assert.equal(state.phase, "saved");
});

test("draft review, save and immediate refinement retain the same setup identity", () => {
  const review = {
    ...reply("draft", "first"),
    streaming: false,
    text: "Review this persona draft before I save it. Confirm?",
  };
  const start = { ...create, runId: "first" };
  const initial = personaSetupMessages([start, review]).get("draft")!;
  assert.equal(initial.phase, "review");
  const items = [
    start,
    review,
    { id: "confirm", type: "user_message", text: "Yes, save it", runId: "save-run" },
    save(),
    reply("saved", "save-run"),
    { id: "refine", type: "user_message", text: "No, improve it please", runId: "refine-run" },
    { ...reply("updating", "refine-run"), streaming: true },
  ];
  const updating = personaSetupMessages(items).get("draft")!;
  assert.equal(updating.flowId, initial.flowId);
  assert.equal(updating.anchorId, initial.anchorId);
  assert.equal(updating.contentId, "updating");
  assert.equal(updating.phase, "creating");
  assert.equal(updating.updating, true);
});

test("current saved inventory verifies hidden save receipts only for the matching creation period", () => {
  const items = [
    { ...create, startedAt: "2026-11-11T10:00:00Z" },
    { ...reply("done"), streaming: false, text: "Created Fantasy Manager" },
  ];
  const recent = [{ ...persona, updatedAt: "2026-11-11T10:01:00Z" }];
  assert.equal(personaSetupMessages(items, recent).get("done")?.phase, "saved");
  assert.equal(
    personaSetupMessages(items, [{ ...recent[0]!, updatedAt: "2026-11-10T10:00:00Z" }]).get("done")
      ?.phase,
    "draft",
  );
  assert.equal(
    personaSetupMessages(items, [{ ...recent[0]!, name: "Other persona", id: "other" }]).get("done")
      ?.phase,
    "draft",
  );
  const update = [
    ...items,
    {
      id: "edit",
      type: "user_message",
      text: "Improve this persona",
      startedAt: "2026-11-11T11:00:00Z",
    },
    { ...reply("editing"), streaming: true, text: "I’ll improve Fantasy Manager." },
  ];
  assert.equal(
    personaSetupMessages(update, recent).get("editing")?.phase,
    "creating",
    "an older saved version does not mark an edit finished",
  );
});

test("independent creations and unrelated later updates cannot collapse together", () => {
  const setup = personaSetupMessages([
    create,
    reply("first"),
    save(),
    reply("first-saved", "save-run"),
    { id: "second", type: "user_message", text: "Create another persona for coding" },
    reply("second-draft"),
    { id: "weather", type: "user_message", text: "What is the weather today?" },
    reply("weather-answer"),
    { id: "unrelated-edit", type: "user_message", text: "Improve it" },
    reply("ordinary-edit"),
  ]);
  assert.equal(setup.get("first")?.flowId, "create");
  assert.equal(setup.get("second-draft")?.flowId, "second");
  assert.equal(setup.has("weather-answer"), false);
  assert.equal(setup.has("ordinary-edit"), false);
});

test("a persona's saved provider and project select its thread, its turns and its acting-for request", async (t) => {
  const { actingFor } = await import("../src/acting-for.ts");
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-config-"));
  const store = new Store(directory);
  const actAs = new ActAs(directory, store);
  store.set("connection", { environmentId: "env", credentialId: "grant" } as never);
  store.set("discovery", { projects: [{ id: "client-site", workspaceRoot: "/client" }] } as never);
  actAs.save({
    ...persona,
    provider: { instanceId: "claude", model: "opus" },
    projectId: "client-site",
  });
  // The settings survive a reload of the saved skill.
  assert.deepEqual(new ActAs(directory, store).get("fantasy").provider, {
    instanceId: "claude",
    model: "opus",
  });
  assert.equal(new ActAs(directory, store).get("fantasy").projectId, "client-site");
  assert.throws(() => actAs.save({ ...persona, provider: { instanceId: "claude" } }), /model/);
  const commands: Record<string, unknown>[] = [];
  const session = {
    projectId: "scratch",
    environmentId: "env",
    selection: { runtimeMode: "approval-required" },
  };
  const main = {
    store,
    requireSession: () => session,
    modelSelection: () => ({ instanceId: "tot-provider", model: "tot-model" }),
    nativeMcp: { bindPersonaBrowser: () => {} },
    rpc: { request: async () => ({ turnItems: [], runs: [] }) },
    command: async (command: Record<string, unknown>) => void commands.push(command),
  };
  const threads = personaThreadsFixture(main, actAs);
  actAs.delivery = threads;
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await threads.send("fantasy", "Review my roster", "message-one", "request-one");
  const created = commands.find((command) => command.type === "thread.create")!;
  const dispatched = commands.find((command) => command.type === "message.dispatch")!;
  const model = { instanceId: "claude", model: "opus", options: [] };
  assert.equal(created.projectId, "client-site");
  assert.deepEqual(created.modelSelection, model);
  assert.deepEqual(dispatched.modelSelection, model);
  assert.equal(store.get(`act-as-thread-project:${created.threadId}`), "client-site");
  assert.equal(
    actingFor(store, {
      environmentId: "env",
      threadId: String(created.threadId),
      messageId: String(dispatched.messageId),
    })?.originId,
    "request-one",
  );
  // A project that is no longer authorized on this host is refused before any thread exists.
  store.set("discovery", { projects: [] } as never);
  await assert.rejects(
    threads.send("fantasy", "Separate job", "message-two", "request-two", [], { newThread: true }),
    /not an authorized project/,
  );
  assert.equal(commands.filter((command) => command.type === "thread.create").length, 1);
});

test("Tot and the user continue the same persona thread with separate request browser bindings", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-thread-"));
  const store = new Store(directory);
  const actAs = new ActAs(directory, store);
  actAs.save(persona);
  const commands: Record<string, unknown>[] = [];
  const bindings: unknown[][] = [];
  const items: { type: string; text: string }[] = [];
  const session = { projectId: "scratch", selection: { runtimeMode: "approval-required" } };
  const main = {
    store,
    requireSession: () => session,
    modelSelection: () => ({ instanceId: "provider", model: "model" }),
    nativeMcp: { bindPersonaBrowser: (...args: unknown[]) => bindings.push(args) },
    rpc: { request: async () => ({ turnItems: items, runs: [] }) },
    command: async (command: Record<string, unknown>) => {
      commands.push(command);
      if (command.type === "message.dispatch")
        items.push({ type: "user_message", text: String(command.text) });
    },
  };
  const threads = personaThreadsFixture(main, actAs);
  actAs.delivery = threads;
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await Promise.all([
    threads.send("fantasy", "Review my roster", "message-one", "request-one"),
    threads.send("fantasy", "Check playoff prospects", "message-two", "request-two"),
  ]);
  await actAs.command(
    { action: "send", id: "fantasy", message: "Which trade improves the team?" },
    "tot-request",
  );
  const read = (await actAs.command({ action: "read", id: "fantasy" })) as {
    threadId: string;
    messages: unknown[];
  };
  const created = commands.filter((command) => command.type === "thread.create");
  assert.equal(created.length, 1);
  assert.equal(created[0]?.runtimeMode, "approval-required");
  assert.equal(read.threadId, created[0]?.threadId);
  assert.equal(read.messages.length, 3);
  assert.ok(
    commands
      .filter((command) => command.type === "message.dispatch")
      .every((command) => command.threadId === read.threadId),
  );
  assert.deepEqual(
    bindings.map((binding) => binding[2]),
    ["request-one", "request-two", "tot-request"],
  );
});

test("persona settings stop loading on failure, retry, retain saved data and reset by host", async () => {
  let fail = true;
  const catalog = createPersonaCatalog(async () => {
    if (fail) throw new Error("Persona read timed out");
    return [{ id: "inbox" }];
  });
  assert.equal(catalog.getStatus().loaded, false);
  await catalog.refresh();
  assert.equal(catalog.getStatus().loading, false);
  assert.equal(catalog.getStatus().loaded, false);
  assert.equal(catalog.getStatus().error, "Persona read timed out");
  fail = false;
  await catalog.refresh();
  assert.deepEqual(catalog.getStatus(), {
    items: [{ id: "inbox" }],
    loaded: true,
    loading: false,
    error: null,
  });
  fail = true;
  await catalog.refresh();
  assert.deepEqual(catalog.getSnapshot(), [{ id: "inbox" }]);
  assert.equal(catalog.getStatus().loaded, true);
  assert.equal(catalog.getStatus().error, "Persona read timed out");
  catalog.reset();
  assert.deepEqual(catalog.getStatus(), { items: [], loaded: false, loading: false, error: null });
});

test("routine completion stays in the persona thread and retains the exact outcome", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-outcome-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save(persona);
  actAs.bindThread("fantasy", "persona-thread");
  store.set("act-as-pending:fantasy", [
    { threadId: "persona-thread", messageId: "scheduled-message", sourceMessageId: "routine:scheduled-run", at: new Date().toISOString() },
  ]);
  store.set("act-as-routine:scheduled-run", "scheduled-message");
  let mainFacts = 0,
    reply = "The review is blocked. No account changes were made.";
  let status = "completed",
    dispatches = 0;
  const main = {
    store,
    active: () => true,
    session: () => ({ id: "main", environmentId: "native" }),
    rpc: {
      request: async (_tag: string, { threadId }: { threadId: string }) => ({
        thread: { id: threadId },
        messages: reply ? [{
          id: "persona-reply", role: "assistant", runId: "native-run", text: reply,
          streaming: false, updatedAt: "2026-12-07T18:00:00Z",
        }] : [],
        subagents: [],
        runs: [{ id: "native-run", userMessageId: "scheduled-message", status }],
        turnItems: [
          { type: "assistant_message", runId: "native-run", messageId: "persona-reply", text: reply, streaming: false },
        ],
      }),
    },
    recordFact: async (fact: { messageId: string; text: string }) => {
      mainFacts++;
      return { messageId: fact.messageId };
    },
    command: async () => {
      dispatches++;
    },
  };
  const threads = personaThreadsFixture(main, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const check = () => (threads as unknown as { check: () => Promise<void> }).check();
  const run = { id: "scheduled-run" } as import("../src/routines.ts").RoutineRun;
  await check();
  assert.equal(mainFacts, 0);
  assert.equal(threads.routineRunner().inspect(run).status, "succeeded");
  assert.equal(threads.routineRunner().inspect(run).outcome?.text, reply);
  assert.equal(threads.routineRunner().inspect(run).outcome?.delivered, true);
  assert.equal(threads.routineRunner().inspect(run).outcome?.messageId, "persona-reply");
  assert.equal(threads.activity("fantasy").threads[0]?.latestReplyId, "persona-reply");
  assert.equal(threads.activity("fantasy").threads[0]?.unread, true);
  assert.equal(threads.markReplyRead("different-host", "persona-thread", "persona-reply"), false);
  assert.equal(threads.markReplyRead("native", "persona-thread", "older-reply"), false);
  assert.equal(threads.markReplyRead("native", "persona-thread", "persona-reply"), true);
  assert.equal(threads.activity("fantasy").threads[0]?.unread, false);
  assert.equal(threads.working("fantasy"), false);
  for (const terminal of ["failed", "interrupted", "cancelled", "completed"]) {
    store.set("act-as-pending:fantasy", [
      { threadId: "persona-thread", messageId: "scheduled-message", sourceMessageId: "routine:scheduled-run", at: new Date().toISOString() },
    ]);
    status = terminal;
    reply = "";
    await check();
    assert.equal(threads.routineRunner().inspect(run).status, "failed", terminal);
  }
  assert.equal(dispatches, 0);
});

test("persona activity publishes before slow thread creation and clears a rejected dispatch", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-start-"));
  const store = new Store(directory);
  const actAs = new ActAs(directory, store);
  actAs.save(persona);
  let reject!: (error: Error) => void;
  const main = {
    store,
    requireSession: () => ({ projectId: "scratch", selection: {} }),
    modelSelection: () => ({}),
    command: () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  };
  const threads = personaThreadsFixture(main, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const revision = store.get("act-as-revision");
  const send = threads.send("fantasy", "Check roster");
  assert.equal(threads.working("fantasy"), true);
  assert.notEqual(store.get("act-as-revision"), revision);
  assert.equal(
    threads.activity("fantasy").startedAt,
    null,
    "preparation is not provider execution",
  );
  reject(new Error("Dispatch rejected"));
  await assert.rejects(send, /Dispatch rejected/);
  assert.equal(threads.working("fantasy"), false);
});

test("persona feed publishes preparation, reported start and completion without resetting the timer", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-timing-"));
  const store = new Store(directory);
  const actAs = new ActAs(directory, store);
  actAs.save(persona);
  let run: { id: string; userMessageId?: string; status: string; startedAt?: string } = {
    id: "run",
    status: "queued",
  };
  const main = {
    store,
    requireSession: () => ({ projectId: "scratch", selection: {} }),
    modelSelection: () => ({}),
    nativeMcp: { bindPersonaBrowser() {} },
    command: async (command: Record<string, unknown>) => {
      if (command.type === "message.dispatch") run.userMessageId = String(command.messageId);
    },
    rpc: {
      request: async (_tag: string, { threadId }: { threadId: string }) => ({
        thread: { id: threadId }, runs: [run], turnItems: [],
      }),
    },
    recordFact: async () => ({ messageId: "reply" }),
  };
  const threads = personaThreadsFixture(main, actAs);
  const projector = new StateProjector({ store } as never);
  const feed = new StateFeed(
    { store, read: () => projector.read(["personas"]) } as never,
    () => {},
  );
  t.after(() => {
    feed.close();
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const personasRevision = () =>
    (feed.snapshot() as { personasRevision?: number }).personasRevision;
  const initial = personasRevision();
  const send = threads.send("fantasy", "Review roster");
  assert.notEqual(personasRevision(), initial);
  assert.equal(threads.activity("fantasy").working, true);
  assert.equal(threads.activity("fantasy").startedAt, null);
  await send;
  const check = () => (threads as unknown as { check(): Promise<void> }).check();
  run = { ...run, status: "running", startedAt: "2026-11-02T10:00:27Z" };
  await check();
  assert.equal(threads.activity("fantasy").working, true);
  assert.equal(threads.activity("fantasy").startedAt, run.startedAt);
  const started = personasRevision();
  await check();
  assert.equal(personasRevision(), started);
  run = { ...run, status: "completed" };
  await check();
  assert.equal(threads.activity("fantasy").working, false);
  assert.equal(threads.activity("fantasy").startedAt, null);
  assert.notEqual(personasRevision(), started);
});

test("persona progress arrives during work and final delivery excludes the opening acknowledgement", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-progress-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save(persona);
  actAs.bindThread("fantasy", "persona-thread");
  store.set("act-as-pending:fantasy", [
    { threadId: "persona-thread", messageId: "input", at: "2026-11-06" },
  ]);
  let status = "running";
  const items = [
    {
      id: "ack",
      type: "assistant_message",
      runId: "run",
      text: "I’ll inspect your roster.",
      streaming: false,
    },
    { id: "browser", type: "dynamic_tool", runId: "run", text: "", streaming: false },
  ];
  const facts: { messageId: string; text: string }[] = [];
  const threads = personaThreadsFixture(
    {
      store,
      rpc: {
        request: async (_tag: string, { threadId }: { threadId: string }) => ({
          thread: { id: threadId },
          runs: [{ id: "run", userMessageId: "input", status }],
          turnItems: items,
        }),
      },
      recordFact: async (fact: (typeof facts)[number]) => {
        facts.push(fact);
        return fact;
      },
    },
    actAs,
  );
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const check = () => (threads as unknown as { check(): Promise<void> }).check();
  await check();
  await check();
  assert.equal(facts.length, 1);
  assert.match(facts[0]!.messageId, /^act-as-progress:/);
  assert.equal(threads.working("fantasy"), true);
  items.push({
    id: "final",
    type: "assistant_message",
    runId: "run",
    text: "Sleeper is showing its sign-in page. Sign in in that browser, then tell me to continue.",
    streaming: false,
  });
  status = "completed";
  await check();
  assert.equal(facts.length, 2);
  assert.doesNotMatch(facts[1]!.text, /I’ll inspect/);
  assert.match(facts[1]!.text, /Sign in/);
});

test("persona activity distinguishes a provider approval from active work", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-approval-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save(persona);
  actAs.bindThread("fantasy", "persona-thread");
  store.set("act-as-pending:fantasy", [
    { threadId: "persona-thread", messageId: "input", at: "2026-11-06" },
  ]);
  let pending = true;
  const threads = personaThreadsFixture(
    {
      store,
      rpc: {
        request: async (_tag: string, { threadId }: { threadId: string }) => ({
          thread: { id: threadId },
          runs: [{ id: "run", userMessageId: "input", status: "running" }],
          turnItems: [],
          nodes: [{ id: "approval", runId: "run" }],
          runtimeRequests: pending
            ? [
                {
                  nodeId: "approval",
                  status: "pending",
                  kind: "command",
                  responseCapability: { type: "live" },
                },
              ]
            : [],
        }),
      },
    },
    actAs,
  );
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const check = () => (threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(threads.activity("fantasy").attention, "approval");
  assert.equal(threads.working("fantasy"), true);
  pending = false;
  await check();
  assert.equal(threads.activity("fantasy").attention, undefined);
});

test("persona replies follow native update continuations without losing the original outcome owner", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-restart-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save(persona);
  actAs.bindThread("fantasy", "persona-thread");
  store.set("act-as-pending:fantasy", [
    { threadId: "persona-thread", messageId: "input", at: "2026-11-06" },
  ]);
  store.set("chat-update-pause", {
    environmentId: "env",
    runs: [{ threadId: "persona-thread", runId: "source" }],
  } as never);
  const runs = [{ id: "source", userMessageId: "input", status: "cancelled" }] as {
    id: string;
    userMessageId: string;
    status: string;
    restartContinuationOfRunId?: string;
  }[];
  const items: { id: string; type: string; runId: string; text: string; streaming: boolean }[] = [];
  const facts: unknown[] = [];
  const threads = personaThreadsFixture(
    {
      store,
      rpc: {
        request: async (_tag: string, { threadId }: { threadId: string }) => ({
          thread: { id: threadId }, runs, turnItems: items,
        }),
      },
      recordFact: async (fact: unknown) => {
        facts.push(fact);
        return fact;
      },
    },
    actAs,
  );
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const check = () => (threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(facts.length, 0);
  assert.equal(threads.working("fantasy"), true);
  runs.push({
    id: "continued",
    userMessageId: "message:restart-continuation:source",
    status: "running",
    restartContinuationOfRunId: "source",
  });
  await check();
  assert.equal(facts.length, 0);
  runs[1]!.status = "completed";
  items.push({
    id: "answer",
    type: "assistant_message",
    runId: "continued",
    text: "The requested review is complete.",
    streaming: false,
  });
  await check();
  await check();
  assert.equal(facts.length, 1);
  assert.equal(store.get("act-as-outcome:input"), "completed");
  assert.equal(threads.working("fantasy"), false);
});

test("persona dispatch retries keep the same identity and image attachments after an uncertain acknowledgement", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-image-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save(persona);
  actAs.bindThread("fantasy", "persona-thread");
  store.set("act-as-skill:fantasy", actAs.get("fantasy").updatedAt);
  const commands: { messageId: string; attachments: unknown[]; text: string }[] = [];
  const threads = personaThreadsFixture(
    {
      store,
      requireSession: () => ({ selection: {} }),
      modelSelection: () => ({}),
      nativeMcp: { bindPersonaBrowser() {} },
      rpc: { request: async () => ({ runs: [], turnItems: [] }) },
      command: async (command: (typeof commands)[number]) => {
        commands.push(command);
        if (commands.length === 1) throw new Error("Connection lost after acceptance");
      },
    },
    actAs,
  );
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const image = {
    type: "image" as const,
    id: "uploaded-image",
    name: "roster.png",
    mimeType: "image/png",
    sizeBytes: 80,
  };
  await assert.rejects(
    threads.send("fantasy", "Review this", "source", "device-request", [image]),
    /Connection lost/,
  );
  const accepted = await threads.send("fantasy", "Review this", "source", "device-request", [
    image,
  ]);
  const duplicate = await threads.send("fantasy", "Review this", "source", "device-request", [
    image,
  ]);
  assert.equal(commands.length, 2);
  assert.equal(commands[0]!.messageId, commands[1]!.messageId);
  assert.deepEqual(commands[1]!.attachments, [image]);
  assert.equal(duplicate.messageId, accepted.messageId);
  // The retry still points the thread at Tot's rules (which cover sign-in recovery) by path.
  assert.ok(commands[1]!.text.includes(actAs.rulesPath("fantasy")));
  await threads.send("fantasy", "Continue", "next-source", "device-request");
  assert.equal(commands[2]!.text, "Continue", "unchanged recovery instructions are not repeated");
});

test("independent persona jobs retain registered roots, exact follow-ups and per-thread skill briefs", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-multiple-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save(persona);
  const commands: Record<string, unknown>[] = [],
    projections = new Map<string, { runs: unknown[]; turnItems: unknown[] }>();
  const main = {
    store,
    requireSession: () => ({
      projectId: "scratch",
      selection: { runtimeMode: "approval-required" },
    }),
    active: () => true,
    session: () => ({ id: "main", environmentId: "native" }),
    modelSelection: () => ({ instanceId: "provider", model: "model" }),
    nativeMcp: { bindPersonaBrowser() {} },
    rpc: {
      request: async (_: string, input: { threadId: string }) =>
        projections.get(input.threadId) ?? { runs: [], turnItems: [] },
    },
    command: async (command: Record<string, unknown>) => {
      commands.push(command);
    },
  };
  const threads = personaThreadsFixture(main, actAs);
  actAs.delivery = threads;
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const first = (await threads.send("fantasy", "Review roster", "first")) as { threadId: string };
  const second = (await actAs.command({
    action: "send",
    id: "fantasy",
    message: "Independent league review",
    newThread: true,
  })) as { threadId: string };
  assert.notEqual(first.threadId, second.threadId);
  assert.equal(
    actAs.threadOf("fantasy"),
    first.threadId,
    "the original root remains stable for existing callers",
  );
  assert.deepEqual(actAs.threadIdsOf("fantasy"), [first.threadId, second.threadId]);
  assert.equal(actAs.ownsThread(second.threadId), true);
  assert.equal(threads.activity("fantasy").threads.length, 2);
  assert.equal(
    threads.activity("fantasy").threads.every((thread) => thread.working),
    true,
  );
  for (const command of commands.filter((item) => item.type === "message.dispatch"))
    assert.ok(String(command.text).includes(join("fantasy", "SKILL.md")));
  await actAs.command({
    action: "send",
    id: "fantasy",
    message: "Continue the independent review",
    threadId: second.threadId,
  });
  assert.equal(commands.at(-1)?.threadId, second.threadId);
  assert.ok(
    !String(commands.at(-1)?.text).includes("SKILL.md"),
    "the same thread is already briefed",
  );
  await assert.rejects(
    async () =>
      actAs.command({
        action: "send",
        id: "fantasy",
        message: "Wrong owner",
        threadId: "not-owned",
      }),
    /does not belong/,
  );
  await assert.rejects(
    async () =>
      actAs.command({
        action: "send",
        id: "fantasy",
        message: "Ambiguous",
        threadId: first.threadId,
        newThread: true,
      }),
    /existing thread or start/,
  );
  const read = await threads.read("fantasy", 20, second.threadId);
  if (!("threads" in read)) assert.fail("The persona's threads were not read.");
  assert.equal(read.threadId, second.threadId);
  assert.equal(read.threads.length, 2);
});

test("persona routines run in the persona's one conversation without relaunching duplicate occurrences", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-routine-threads-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save(persona);
  const commands: Record<string, unknown>[] = [];
  const browserBindings: unknown[][] = [];
  const main = {
    store,
    requireSession: () => ({ projectId: "scratch", selection: {} }),
    active: () => true,
    session: () => ({ id: "main", environmentId: "native" }),
    modelSelection: () => ({ instanceId: "provider", model: "model" }),
    nativeMcp: { bindPersonaBrowser(...args: unknown[]) { browserBindings.push(args); } },
    rpc: { request: async () => ({ runs: [], turnItems: [] }) },
    command: async (command: Record<string, unknown>) => {
      commands.push(command);
    },
  };
  const threads = personaThreadsFixture(main, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const run = {
    id: "occurrence-one",
    routineId: "daily-review",
    sourceWorkId: "original-scheduling-input",
    browserClientId: "linux-rune",
    actAs: "fantasy",
    title: "Review",
    scheduledFor: "2026-11-11T16:00:00Z",
    timeZone: "UTC",
    prompt: "Review roster",
    status: "pending",
    error: null,
  } as const;
  await threads.routineRunner().start(run, () => true);
  await threads.send("fantasy", "Ongoing chat", "chat");
  await threads.routineRunner().start(run, () => true);
  await threads.routineRunner().start({ ...run, id: "occurrence-two" }, () => true);
  const dispatches = commands.filter((command) => command.type === "message.dispatch");
  assert.equal(dispatches.length, 3);
  assert.equal(dispatches[0].threadId, dispatches[1].threadId, "a routine run and chat share one conversation");
  assert.equal(dispatches[0].threadId, dispatches[2].threadId);
  assert.equal(commands.filter((command) => command.type === "thread.create").length, 1);
  assert.deepEqual(browserBindings.map((args) => args.slice(2)), [
    ["original-scheduling-input", "linux-rune"],
    [undefined, undefined],
    ["original-scheduling-input", "linux-rune"],
  ]);
});

test("persona routines keep their receipt after restart and cannot start if cancelled during thread preparation", async (t) => {
  const { personaMessageId } = await import("../src/chat/persona-threads.ts");
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-routine-race-"));
  const store = new Store(directory);
  const actAs = new ActAs(directory, store);
  actAs.save(persona);
  let current = true;
  const types: string[] = [];
  const session = { id: "main", epoch: "epoch", environmentId: "native", projectId: "scratch", selection: {} };
  const threads = personaThreadsFixture({
    store, active: () => true, requireSession: () => session, session: () => session,
    modelSelection: () => ({ instanceId: "provider", model: "model" }),
    nativeMcp: { bindPersonaBrowser() {} },
    rpc: { request: async () => ({ runs: [], turnItems: [] }) },
    command: async (command: { type: string }) => {
      types.push(command.type);
      if (command.type === "thread.create") current = false;
    },
  }, actAs);
  t.after(() => { threads.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  const run = {
    id: "r1", routineId: "schedule", actAs: "fantasy", title: "Review", prompt: "Review roster",
    scheduledFor: "2026-11-11T16:00:00Z", timeZone: "UTC", status: "pending", error: null,
  } as const;
  const runner = threads.routineRunner();
  await runner.start(run, () => current);
  assert.deepEqual(types, ["thread.create"]);
  assert.equal(runner.inspect(run).status, "pending");
  const messageId = personaMessageId("fantasy", "routine:r1");
  store.set("act-as-delivered:routine:r1", { messageId, threadId: "native-persona" });
  store.set(`act-as-outcome:${messageId}`, "completed");
  assert.equal(runner.inspect(run).status, "succeeded", "the original receipt survives a lost occurrence index");
});

test("persona attention remains attached to each active root when another request is queued", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-root-attention-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save(persona);
  actAs.bindThread("fantasy", "main-persona");
  actAs.bindThread("fantasy", "routine-persona", false);
  const pending = [
    { threadId: "main-persona", messageId: "main-message", at: "2026-11-11T12:00:00Z" },
    { threadId: "main-persona", messageId: "queued-message", at: "2026-11-11T12:00:01Z" },
    { threadId: "routine-persona", messageId: "routine-message", at: "2026-11-11T12:00:00Z" },
  ];
  store.set("act-as-pending:fantasy", pending);
  const main = {
    store,
    rpc: {
      request: async (_tag: string, { threadId }: { threadId: string }) => ({
        thread: { id: threadId },
        runs: pending
          .filter((item) => item.threadId === threadId)
          .map((item) => ({
            id: item.messageId,
            userMessageId: item.messageId,
            status: item.messageId === "queued-message" ? "queued" : "waiting",
          })),
        nodes: [
          {
            id: "question",
            runId: threadId === "main-persona" ? "main-message" : "routine-message",
          },
        ],
        runtimeRequests: [
          {
            id: "request",
            nodeId: "question",
            status: "pending",
            kind: threadId === "main-persona" ? "mcp-elicitation" : "user_input",
            responseCapability: { type: "live" },
          },
        ],
        turnItems: [],
      }),
    },
  };
  const threads = personaThreadsFixture(main, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await (threads as unknown as { check(): Promise<void> }).check();
  assert.deepEqual(
    threads.activity("fantasy").threads.map((thread) => [thread.threadId, thread.attention]),
    [
      ["main-persona", "approval"],
      ["routine-persona", "question"],
    ],
  );
  assert.equal(threads.activity("fantasy").attention, "approval");
});

test("concurrent duplicate independent persona delivery creates and dispatches only once", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-concurrent-send-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save(persona);
  const commands: Record<string, unknown>[] = [];
  const main = {
    store,
    requireSession: () => ({ projectId: "scratch", selection: {} }),
    modelSelection: () => ({}),
    nativeMcp: { bindPersonaBrowser() {} },
    rpc: { request: async () => ({ runs: [], turnItems: [] }) },
    command: async (command: Record<string, unknown>) => {
      commands.push(command);
    },
  };
  const threads = personaThreadsFixture(main, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const results = await Promise.all(
    [1, 2].map(() =>
      threads.send("fantasy", "Independent review", "same-source", "request", [], {
        newThread: true,
      }),
    ),
  );
  assert.equal(results[0].threadId, results[1].threadId);
  assert.equal(commands.filter((command) => command.type === "thread.create").length, 1);
  assert.equal(commands.filter((command) => command.type === "message.dispatch").length, 1);
});

test("persona review retains its exact native question request", () => {
  const setup = personaSetupMessages([
    { ...create, runId: "setup-run" },
    reply("setup-progress", "setup-run"),
    { id: "older", type: "user_input_request", runId: "other-run", requestId: "unrelated" },
    {
      id: "setup-input",
      type: "user_input_request",
      runId: "setup-run",
      requestId: "setup-request",
    },
    { ...reply("review", "setup-run"), text: "Review this persona draft before saving." },
  ]).get("review")!;
  assert.equal(setup.phase, "review");
  assert.equal(setup.requestId, "setup-request");
});

test("unchanged activity polls preserve chat snapshots and only replace changed rows", async () => {
  let running = false;
  const catalog = createPersonaCatalog(async () => [{ id: "main" }, { id: "project", running }]);
  await catalog.refresh();
  const first = catalog.getSnapshot();
  await catalog.refresh();
  assert.equal(catalog.getSnapshot(), first);
  running = true;
  await catalog.refresh();
  assert.equal(catalog.getSnapshot()[0], first[0]);
  assert.notEqual(catalog.getSnapshot()[1], first[1]);
  assert.equal(catalog.getSnapshot()[1]?.running, true);
});

test("a refresh queued immediately after a read is not lost during cleanup", async () => {
  let reads = 0;
  const catalog = createPersonaCatalog(async () => [++reads]);
  const first = catalog.refresh();
  await Promise.resolve();
  await Promise.all([first, catalog.refresh()]);
  assert.deepEqual(catalog.getSnapshot(), [2]);
});
