import test from "node:test";
import assert from "node:assert/strict";
import {
  activityCaption,
  activityWorking,
  coordinatorActivityCaption,
  activityTitle,
  backgroundActivity,
  groupBackgroundActivity,
  personaThreadAgents,
  projectBotActivityAgents,
  waitingForDelegation,
} from "../web/src/lib/chat/background-activity.ts";
import type { ChatSubagent } from "../src/chat/contracts.ts";
import type { Agent } from "../web/src/lib/api.ts";

const child = (input: Partial<ChatSubagent> = {}): ChatSubagent => ({
  id: "child",
  threadId: "conversation",
  runId: "parent-run",
  parentNodeId: "parent",
  origin: "app_owned",
  createdBy: "agent",
  driver: "grok",
  providerInstanceId: "grok",
  providerThreadId: null,
  childThreadId: "private-thread",
  nativeTaskRef: null,
  prompt: "Private child instructions",
  title: "Research browser reliability",
  model: "grok-fast",
  status: "running",
  result: null,
  startedAt: null,
  completedAt: null,
  updatedAt: "2026-10-24T08:00:00Z",
  ...input,
});
const agent = (input: Partial<Agent> = {}): Agent => ({
  environmentId: "worker-env",
  threadId: "worker-thread",
  title: "Improve browser recovery",
  projectId: null,
  projectTitle: null,
  providerInstanceId: "claudeAgent",
  driverKind: "claudeAgent",
  model: "claude",
  status: "running",
  updatedAt: null,
  startedAt: null,
  requestedAt: null,
  runId: "worker-run",
  parentThreadId: "worker-parent",
  ownedByTot: true,
  ...input,
});
const input = {
  children: [child()],
  agents: [agent()],
  latestRunId: "parent-run",
  chatEnvironmentId: "chat-env",
  chatStatus: "live" as const,
  agentsLive: true,
};

test("persona work does not display Tot as working unless Tot has independent activity", () => {
  const personas = [{ working: true, threads: [{ threadId: "persona", working: true }] }];
  const idle = { foregroundWorking: false, rows: [], personas };
  assert.deepEqual(activityWorking(idle), { tot: false, personas: true });
  assert.deepEqual(activityWorking({ ...idle, foregroundWorking: true }), {
    tot: true,
    personas: true,
  });
  const rows = backgroundActivity({ ...input, children: [], agents: [agent()] });
  assert.deepEqual(activityWorking({ ...idle, rows }), { tot: false, personas: true });
  assert.deepEqual(activityWorking({ ...idle, rows, personas: [] }), {
    tot: false,
    personas: false,
  });
});

test("Tot rests after delegation while the child keeps its own working card", () => {
  const rows = backgroundActivity(input);
  assert.ok(rows.some((row) => row.spinning));
  assert.equal(activityWorking({ foregroundWorking: false, rows, personas: [] }).tot, false);
  assert.equal(activityWorking({ foregroundWorking: true, rows, personas: [] }).tot, true);
  assert.equal(
    waitingForDelegation({ status: "waiting", delegatedCompletion: { disposition: "open" } }),
    true,
  );
  assert.equal(
    waitingForDelegation({ status: "running", delegatedCompletion: { disposition: "open" } }),
    false,
  );
  assert.equal(
    waitingForDelegation({ status: "waiting" }),
    false,
    "an approval wait is a different state",
  );
});

test("persona attention does not animate work or hide independent Tot activity", () => {
  for (const persona of [
    { working: true, attention: "question" as const },
    {
      working: true,
      threads: [{ threadId: "persona", working: true, attention: "approval" as const }],
    },
  ]) {
    const waiting = { foregroundWorking: false, rows: [], personas: [persona] };
    assert.deepEqual(activityWorking(waiting), { tot: false, personas: false });
    assert.deepEqual(activityWorking({ ...waiting, foregroundWorking: true }), {
      tot: true,
      personas: false,
    });
  }
  assert.deepEqual(
    activityWorking({
      foregroundWorking: false,
      rows: [],
      personas: [{ working: true }],
    }),
    { tot: false, personas: true },
    "legacy persona summaries keep their own working status",
  );
});

test("persona thread links follow exact native descendants without crossing environments", () => {
  const root = agent({ threadId: "persona", parentThreadId: "child" });
  const child = agent({ threadId: "child", parentThreadId: "persona" });
  const grandchild = agent({ threadId: "grandchild", parentThreadId: "child" });
  const foreign = agent({
    threadId: "foreign",
    parentThreadId: "persona",
    environmentId: "elsewhere",
  });
  const unrelated = agent({ threadId: "unrelated", parentThreadId: "other" });
  const idle = agent({ threadId: "idle", parentThreadId: "persona", status: "completed" });
  assert.deepEqual(
    personaThreadAgents(
      [grandchild, foreign, unrelated, child, root, idle],
      "persona",
      "worker-env",
    )
      .map((value) => value.threadId)
      .sort(),
    ["child", "grandchild"],
  );
});

test("project bots group recorded and paused workers without absorbing other work", () => {
  const root = agent({ threadId: "bot" });
  const direct = agent({ threadId: "direct", parentThreadId: root.threadId });
  const paused = agent({
    threadId: "paused",
    parentThreadId: direct.threadId,
    status: "interrupted",
    resumable: true,
  });
  const remembered = agent({ threadId: "recorded", parentThreadId: null });
  const stopped = agent({ ...paused, threadId: "stopped", stopMode: "stop" });
  const foreign = agent({ ...direct, environmentId: "another-host" });
  const unrelated = agent({ threadId: "not-delegated", projectId: "same-project" });
  assert.deepEqual(
    projectBotActivityAgents(
      {
        threadId: root.threadId,
        workers: [
          { threadId: remembered.threadId, title: remembered.title, status: remembered.status },
        ],
      },
      [foreign, paused, root, direct, stopped, unrelated, remembered],
      "worker-env",
    ),
    [paused, root, direct, remembered],
  );
});

test("project activity distinguishes pausing from stopping while retaining resume identity", () => {
  const project = { id: "nicolette", title: "nicolette-0002", environmentId: "worker-env" };
  const worker = agent({
    projectId: project.id,
    title: "Nicolette: local pay-in-person fee demo",
    startedAt: "2026-10-26T11:00:00Z",
  });
  const running = backgroundActivity({
    ...input,
    children: [],
    projects: [project],
    agents: [worker],
  })[0]!;
  assert.equal(running.title, "local pay-in-person fee demo");
  assert.equal(running.agent, worker);
  assert.equal(running.startedAt, worker.startedAt);
  assert.equal(worker.title, "Nicolette: local pay-in-person fee demo");
  const paused = {
    ...worker,
    status: "interrupted",
    resumable: true,
    completedAt: "2026-10-26T11:03:00Z",
  };
  const pausedRows = backgroundActivity({
    ...input,
    children: [],
    projects: [project],
    agents: [paused],
  });
  assert.equal(pausedRows[0]?.label, "Paused in nicolette-0002");
  assert.equal(pausedRows[0]?.spinning, false);
  assert.equal(pausedRows[0]?.agent?.runId, worker.runId);
  assert.equal(paused.resumable, true, "the task can still be resumed from Tasks");
  assert.equal(paused.runId, worker.runId);
  for (const status of ["interrupted", "cancelled", "completed", "failed"]) {
    assert.deepEqual(
      backgroundActivity({
        ...input,
        children: [],
        agents: [{ ...paused, status, stopMode: "stop" }],
      }),
      [],
    );
  }
  const resumed = backgroundActivity({
    ...input,
    children: [],
    projects: [project],
    agents: [{ ...paused, status: "running" }],
  });
  assert.equal(resumed[0]?.label, "Working in nicolette-0002");
  assert.equal(
    backgroundActivity({
      ...input,
      children: [],
      agents: [{ ...worker, status: "interrupted", resumable: false }],
    }).length,
    0,
  );
  assert.equal(activityTitle("Stripe: test checkout", project), "Stripe: test checkout");
  assert.equal(activityTitle("Nicolette: test checkout"), "Nicolette: test checkout");
});

test("workers on one project share a card, keep every thread, and surface any pending question", () => {
  const project = { id: "nicolette", title: "Nicolette", environmentId: "worker-env" };
  const rows = backgroundActivity({
    ...input,
    projects: [project],
    agents: [
      agent({ projectId: project.id }),
      agent({ threadId: "second-thread", projectId: project.id, attention: "question" }),
      agent({
        threadId: "other-computer",
        environmentId: "another-env",
        projectId: project.id,
        projectTitle: project.title,
      }),
    ],
  });
  const groups = groupBackgroundActivity(rows);
  assert.equal(groups.length, 3);
  assert.equal(groups[0]!.members.length, 1);
  assert.equal(groups[1]!.members.length, 2);
  assert.deepEqual(
    groups[1]!.members.map((row) => row.id),
    ["agent:worker-env:worker-thread", "agent:worker-env:second-thread"],
  );
  assert.equal(groups[1]!.row.attention, true);
  assert.equal(groups[2]!.members.length, 1);
  assert.equal(groupBackgroundActivity([rows[1]!])[0]!.id, groups[1]!.id);
});

test("native research and owned T3 work remain visible after the parent finishes; settled children disappear", () => {
  const rows = backgroundActivity(input);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.label, "Looking into it");
  assert.equal(rows[1]!.label, "Working on details");
  assert.ok(rows.every((row) => row.spinning));
  assert.ok(!JSON.stringify(rows).includes("Private child instructions"));
  assert.equal(
    backgroundActivity({ ...input, children: [child({ status: "completed" })] }).length,
    1,
  );
});

test("T3 workers show their exact project while Tot's own children keep provider identity", () => {
  const project = {
    id: "nicolette",
    title: "Nicolette",
    environmentId: "worker-env",
    faviconPath: "favicon.svg",
  };
  const rows = backgroundActivity({
    ...input,
    projects: [project],
    agents: [agent({ projectId: project.id, projectTitle: project.title })],
  });
  assert.equal(rows[0]!.project, undefined);
  assert.equal(rows[0]!.driver, "grok");
  assert.equal(rows[1]!.project, project);
  assert.equal(rows[1]!.label, "Working in Nicolette");
  const waiting = backgroundActivity({
    ...input,
    children: [],
    projects: [project],
    agents: [agent({ projectId: project.id, attention: "question" })],
  });
  assert.equal(waiting[0]!.label, "Nicolette · Needs your answer");
});

test("project cards use reported project names before discovery and never borrow another environment's favicon", () => {
  const worker = agent({ projectId: "shared-id", projectTitle: "Worker project" });
  const rows = backgroundActivity({
    ...input,
    children: [],
    projects: [
      {
        id: "shared-id",
        title: "Other project",
        environmentId: "other-env",
        faviconPath: "wrong.svg",
      },
    ],
    agents: [worker],
  });
  assert.equal(rows[0]!.label, "Working in Worker project");
  assert.equal(rows[0]!.project?.faviconPath, undefined);
  const missing = backgroundActivity({ ...input, children: [], agents: [worker] });
  assert.equal(missing[0]!.label, "Working in Worker project");
  assert.equal(missing[0]!.project?.id, "shared-id");
});

test("each independent subagent keeps its own card even with the same provider and title", () => {
  const children = [child(), child({ id: "second-child", childThreadId: "second-private-thread" })];
  const rows = backgroundActivity({ ...input, children, agents: [] });
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0]!.id, rows[1]!.id);
  const settled = backgroundActivity({
    ...input,
    children: [child({ status: "completed" }), children[1]!],
    agents: [],
  });
  assert.deepEqual(
    settled.map((row) => row.id),
    ["child:second-child"],
  );
});

test("routine scheduling states keep the activity label without claiming active execution", () => {
  for (const status of ["pending", "waiting"] as const) {
    const rows = backgroundActivity({ ...input, children: [child({ status })], agents: [] });
    assert.equal(rows[0]!.label, "Looking into it");
    assert.equal(rows[0]!.spinning, false);
    assert.equal(rows[0]!.attention, false);
  }
  for (const status of ["queued", "preparing", "starting", "running", "waiting"]) {
    const rows = backgroundActivity({ ...input, children: [], agents: [agent({ status })] });
    assert.equal(rows[0]!.label, "Working on details");
    assert.equal(rows[0]!.attention, false);
  }
});

test("questions, interruptions, failures and disconnects remain explicit", () => {
  for (const status of ["waiting", "pending", "interrupted", "failed"] as const) {
    const rows = backgroundActivity({ ...input, children: [child({ status })], agents: [] });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.spinning, false);
  }
  const offline = backgroundActivity({ ...input, chatStatus: "disconnected", agentsLive: false });
  assert.deepEqual(
    offline.map((row) => [row.label, row.spinning]),
    [["Connection lost", false], ["Activity not up to date", false]],
  );
  const waiting = backgroundActivity({
    ...input,
    children: [],
    agents: [agent({ attention: "question" })],
  });
  assert.equal(waiting[0]!.label, "Needs your answer");
  assert.equal(waiting[0]!.spinning, false);
});

test("historical failures, cancelled children and unrelated project runs stay out of the dock", () => {
  assert.deepEqual(
    backgroundActivity({
      ...input,
      children: [
        child({ status: "failed", runId: "old-run" }),
        child({ id: "cancelled", status: "cancelled" }),
      ],
      agents: [agent({ ownedByTot: false })],
    }),
    [],
  );
});

test("native and T3 entries deduplicate only when environment and child thread both match", () => {
  const sameThread = agent({ threadId: "private-thread", environmentId: "chat-env" });
  assert.equal(backgroundActivity({ ...input, agents: [sameThread] }).length, 1);
  assert.equal(
    backgroundActivity({ ...input, agents: [{ ...sameThread, environmentId: "other-env" }] })
      .length,
    2,
  );
});

test("the main conversation and each background job keep independent activity cards", () => {
  const coordinator = {
    id: "parent-run",
    title: "Dev Tot",
    driver: "codex",
    model: "gpt-6.1-sol",
    status: "running",
  };
  const quiet = backgroundActivity({ ...input, children: [], agents: [], coordinator });
  assert.equal(quiet[0]!.label, "Dev Tot is working");
  for (const status of ["queued", "preparing", "starting", "waiting"]) {
    const rows = backgroundActivity({
      ...input,
      children: [],
      agents: [],
      coordinator: { ...coordinator, status },
    });
    assert.equal(rows[0]!.label, "Dev Tot is working");
  }
  const afterOutput = backgroundActivity({
    ...input,
    children: [],
    agents: [],
    coordinator: { ...coordinator, latest: { type: "assistant_message" } },
  });
  assert.deepEqual(
    afterOutput.map((row) => [row.id, row.label]),
    [["coordinator:parent-run", "Dev Tot is working"]],
    "an interim reply keeps the run's working row",
  );
  assert.deepEqual(
    backgroundActivity({ ...input, coordinator }).map((row) => row.id),
    ["coordinator:parent-run", "child:child", "agent:worker-env:worker-thread"],
  );
  assert.equal(
    backgroundActivity({ ...input, coordinator: { ...coordinator, status: "completed" } }).length,
    2,
  );
  assert.deepEqual(
    backgroundActivity({
      ...input,
      children: [],
      agents: [],
      coordinator: { ...coordinator, status: "completed" },
    }),
    [],
  );
});

test("captions keep job intent through tools, streaming and synthesis without artificial phase changes", () => {
  assert.equal(
    activityCaption({ request: "hey" }),
    activityCaption({ request: "hey", latest: { type: "assistant_message", status: "completed" } }),
  );
  assert.equal(activityCaption({ request: "Who are you?" }), "Introducing myself");
  assert.equal(
    activityCaption({ latest: { type: "web_search", status: "running" } }),
    "Working through it",
  );
  assert.equal(
    activityCaption({ latest: { type: "web_search", status: "completed" } }),
    "Working through it",
  );
  assert.equal(
    activityCaption({
      latest: { type: "dynamic_tool", status: "running", toolName: "tot_browser_snapshot" },
    }),
    "Working through it",
  );
  assert.equal(
    activityCaption({ title: "Research browser reliability", progress: "Combining findings" }),
    "Looking into it",
  );
  assert.equal(activityCaption({ latest: { type: "reasoning" } }), "Working through it");
});

test("activity phrases stay short enough for compact cards without cutting off words", () => {
  const labels = [
    activityCaption({}),
    ...[
      "Who are you?",
      "Research the browser",
      "Compare layouts",
      "Write a reply",
      "Fix this issue",
    ].map((request) => activityCaption({ request })),
    ...["assistant_message", "web_search", "file_search", "file_change", "command_execution"].map(
      (type) => activityCaption({ latest: { type, status: "running" } }),
    ),
    ...[
      "delegate_task",
      "tot_browser_snapshot",
      "tot_browser_open",
      "tot_browser_click",
      "search",
      "read",
    ].map((toolName) =>
      activityCaption({ latest: { type: "dynamic_tool", status: "running", toolName } }),
    ),
  ];
  for (const label of labels) {
    assert.ok(label.length <= 20, label);
    assert.ok(!label.includes("…") && !label.includes("..."), label);
  }
});

test("compaction preserves the user's activity caption without claiming saved memory is refreshing", () => {
  assert.equal(
    activityCaption({ request: "hey", latest: { type: "compaction", status: "running" } }),
    "Working through it",
  );
  assert.equal(
    activityCaption({ request: "hey", latest: { type: "compaction", status: "completed" } }),
    "Working through it",
  );
  assert.equal(
    activityCaption({ request: "hey", latest: { type: "reasoning", status: "running" } }),
    "Working through it",
  );
});

test("foreground activity reports observed provider work instead of guessing from the request", () => {
  assert.equal(coordinatorActivityCaption(), "Tot is working");
  assert.equal(coordinatorActivityCaption({ type: "reasoning", status: "running" }), "Thinking");
  assert.equal(
    coordinatorActivityCaption({ type: "reasoning", status: "completed" }),
    "Tot is working",
  );
  assert.equal(
    coordinatorActivityCaption({ type: "dynamic_tool", status: "running" }),
    "Tot is working",
  );
  assert.equal(
    coordinatorActivityCaption({ type: "compaction", status: "running" }),
    "Tot is working",
  );
  assert.equal(
    coordinatorActivityCaption({ type: "assistant_message", status: "running" }),
    "Tot is working",
  );
});

for (const chatStatus of ["connecting", "synchronizing", "disconnected"] as const) {
  test(`conversation activity distinguishes ${chatStatus} from transport loss`, () => {
    const rows = backgroundActivity({
      ...input,
      agents: [],
      chatStatus,
      coordinator: { id: "main", title: "Tot", driver: null, model: "test", status: "running" },
    });
    if (chatStatus === "synchronizing") {
      // The composer owns the sync announcement; rows keep their last known working state.
      assert.equal(rows.length, 2);
      assert.ok(rows.every((row) => !row.attention && !/sync/i.test(row.label)));
      return;
    }
    assert.equal(rows.length, 2);
    const expected = chatStatus === "connecting" ? "Connecting conversation" : "Connection lost";
    assert.deepEqual(
      rows.map((row) => row.label),
      [expected, expected],
    );
    assert.ok(rows.every((row) => row.attention === (chatStatus === "disconnected")));
  });
}

test("subagents and project work stay visible while the conversation synchronizes", () => {
  const rows = backgroundActivity({ ...input, chatStatus: "synchronizing" });
  assert.deepEqual(
    rows.map((row) => row.id),
    ["child:child", "agent:worker-env:worker-thread"],
  );
  assert.equal(rows[1].label, "Working on details");
  assert.ok(rows.every((row) => !row.attention));
});
