import { bindActingFor } from "../src/acting-for.ts";
import { taskMatches } from "../src/shared/task-presentation.ts";
import { taskAcceptanceScope } from "../src/task-acceptance.ts";
import { retainTaskIdentity } from "../src/task-identity.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { workSummary } from "../src/work-summary.ts";
import { inFlightSnapshot, manageInFlight, unfinishedWork } from "../src/in-flight-work.ts";
import { taskVisible } from "../src/shared/task-presentation.ts";
import type { PendingInput } from "../native-viewers/src/lib/api.ts";

const now = Date.parse("2026-10-20T05:00:00Z");
test("verified full shipment stays delivered while stale verification and closeout remain separate", (t) => {
  const { store } = fixture(t);
  store.set("provider-outcome:login", { status: "blocked", evidence: "Old verification failed" });
  store.set("release-events", [
    { id: "release", workId: "login", projectId: "app", status: "shipped", version: "1.2.0" },
  ] as never);
  store.set("release-source:release", {
    environmentId: "regular",
    threadId: "login-thread",
    runId: "r2",
    verification: "github_default_branch_and_package_version",
  } as never);
  store.set("shipment-cleanup:release", {
    releaseId: "release",
    required: true,
    status: "pending",
    reason: "Checkout still in use",
  } as never);
  const item = workSummary(store, [], now).items.find((item) => item.id === "login")!;
  assert.equal(item.state, "shipped");
  assert.equal(item.blocked, false);
  assert.equal(store.get("shipment-cleanup:release")?.status, "pending");
  store.set("stop:login", { requestedAt: "2026-10-20" } as never);
  assert.equal(
    workSummary(store, [], now).items.find((item) => item.id === "login")?.state,
    "held",
  );
});
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-work-summary-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const work = (id: string, request: string, at: string, project = "tot") =>
    store.put("work", {
      id,
      project_id: project,
      coordinator_id: "tot-t3:chat",
      request,
      prompt: "",
      status: "completed",
      thread_id: "main",
      run_id: `run-${id}`,
      activity: "[]",
      created_at: at,
      updated_at: at,
    });
  store.set("discovery", {
    projects: [
      { id: "tot", title: "Tot" },
      { id: "app", title: "Other app" },
    ],
  });
  work("chat", "What do you think about SwiftUI?", "2026-10-20T04:00:00Z");
  work("fix", "The send button is too big on desktop, please fix it", "2026-10-20T04:10:00Z");
  store.set("workers:fix", [
    {
      environmentId: "regular",
      threadId: "fix-thread",
      runId: "r1",
      projectId: "tot",
      status: "running",
      title: "Tot: Compact desktop send button [tot:abc-r1]",
    },
  ]);
  work("fix-steer", "Also keep it big on phones", "2026-10-20T04:12:00Z");
  store.set("work-goal:fix-steer", "fix");
  work("login", "Fix login", "2026-10-20T04:20:00Z", "app");
  store.set("workers:login", [
    {
      environmentId: "regular",
      threadId: "login-thread",
      runId: "r2",
      projectId: "app",
      status: "completed",
      title: "Fix login",
    },
  ]);
  store.set("ordered-work", {
    version: 1,
    items: [
      { id: "fix", workId: "fix", title: "Fix", gate: "continue", completion: "outcome" },
      { id: "iphone", title: "Install Tot on iPhone", gate: "deferred", completion: "outcome" },
    ],
  });
  for (const row of store.all("work")) retainTaskIdentity(store, row.id);
  return { store, directory };
}
const lines = (summary: ReturnType<typeof workSummary>) =>
  summary.items.map((item) => [item.title, item.project, item.label]);
const task = (store: Store, id: string) => {
  const item = workSummary(store, [], now).items.find((item) => item.id === id);
  assert.ok(item, `Expected task ${id}`);
  return item;
};

test("working tasks lead blocked direct work, which shows its reason until verified closed", (t) => {
  const { store } = fixture(t);
  store.set("chat-session:s", { epoch: "e", threadId: "main" } as never);
  store.set("chat-retained-request:chat", {
    workId: "chat",
    sessionId: "s",
    epoch: "e",
    threadId: "main",
    runId: "run-chat",
    retained: true,
    retention: "explicit",
    status: "blocked",
    reason: "Waiting for a signed-in preview.",
    revision: 1,
  });
  const items = workSummary(store, [], now).items;
  assert.equal(items[0]?.id, "fix");
  const blocked = task(store, "chat");
  assert.equal(blocked.state, "blocked");
  assert.equal(blocked.reason, "Waiting for a signed-in preview.");
  store.set("task-user-acceptance:chat", {
    taskId: "chat",
    scopeBasis: taskAcceptanceScope(store, "chat"),
    source: "host-user",
    sourceWorkId: null,
    runId: null,
    evidence: "I checked it",
    reason: "Verified in the preview",
    recordedAt: new Date(now).toISOString(),
  });
  assert.equal(task(store, "chat").state, "done");
  assert.equal(task(store, "chat").blocked, false);
});

test("only a delivered Tot summary accompanies its exact visible result card", (t) => {
  const { store } = fixture(t);
  const presented = (id: string) =>
    workSummary(store, [], now, false, true).items.find((item) => item.id === id)!;
  const messageId = `tot-fact:${"c".repeat(40)}`;
  const report = {
    key: "result",
    event: {
      workId: "login",
      threadId: "login-thread",
      runId: "r2",
      update: { kind: "completed" },
    },
    phase: "prepared",
    status: "completed",
    summary: "You can sign in again. The login check passed.",
    fact: { phase: "visible", messageId, visibleAt: "2026-10-20T04:30:00Z" },
  };
  store.set("worker-report:result", report as never);
  assert.equal(
    presented("login").resultSummaries,
    undefined,
    "unacknowledged prose is not delivered",
  );
  store.set("worker-report:result", { ...report, phase: "delivered" } as never);
  assert.deepEqual(presented("login").resultSummaries, [{ messageId, summary: report.summary }]);
  assert.equal(
    task(store, "login").resultSummaries,
    undefined,
    "UI prose is not repeated in the model's task inventory",
  );
  assert.equal(presented("fix").resultSummaries, undefined, "other tasks never borrow the summary");
  store.set("worker-report:result", { ...report, phase: "delivered", status: "blocked" } as never);
  assert.equal(
    presented("login").resultSummaries,
    undefined,
    "a current task blocker does not rewrite a historical successful result",
  );
});

test("a stale delivery retry cannot keep assessed finished work in the task list", (t) => {
  const { store } = fixture(t);
  store.set("worker-wake:late-login", {
    key: "late-login",
    workId: "login",
    phase: "retry-blocked",
    environmentId: "regular",
    threadId: "login-thread",
    runId: "r2",
    error: "The worker notification no longer matches its accepted source.",
  });
  assert.equal(task(store, "login").state, "blocked");
  store.set("workers:login", [{ ...store.get("workers:login", [])[0], runId: "r3" }]);
  assert.equal(task(store, "login").state, "checking");
  assert.equal(task(store, "login").blocked, false);
  store.set("workers:login", [{ ...store.get("workers:login", [])[0], runId: "r2" }]);
  const finishedAt = "2026-10-20T04:59:00Z";
  store.set("provider-outcome:login", { status: "completed", assessedAt: finishedAt });
  const finished = task(store, "login");
  assert.deepEqual(
    [finished.state, finished.blocked, finished.reason, finished.finishedAt],
    ["done", false, null, finishedAt],
  );
  assert.equal(taskVisible(finished, Date.parse(finishedAt)), false);
  assert.equal(taskVisible(finished, Date.parse(finishedAt) + 120_001), false);
});

test("direct worker facts keep exact outcome hosts after delivery without marking unchecked work done", (t) => {
  const { store } = fixture(t);
  const first = `tot-fact:${"a".repeat(40)}`,
    second = `tot-fact:${"b".repeat(40)}`;
  for (const [key, workId, messageId, phase, factPhase] of [
    ["first", "login", first, "dismissed", "visible"],
    ["second", "login", second, "delivered", "visible"],
    ["duplicate", "login", second, "pending", "visible"],
    ["unsent", "login", `tot-fact:${"c".repeat(40)}`, "pending", "pending"],
    ["foreign", "fix", `tot-fact:${"d".repeat(40)}`, "dismissed", "visible"],
  ])
    store.set(`worker-report:${key}`, {
      event: { workId },
      phase,
      fact: { phase: factPhase, messageId, visibleAt: "2026-10-20T04:59:00Z" },
    } as never);
  assert.deepEqual(new Set(task(store, "login").chatMessages), new Set([first, second]));
  assert.equal(
    task(store, "login").state,
    "checking",
    "visible worker evidence does not assess completion",
  );
});

test("the summary lists requested T3 work once per request with readable states", (t) => {
  const { store } = fixture(t);
  assert.deepEqual(lines(workSummary(store, [], now)), [
    ["Compact desktop send button", "Tot", "Working"],
    ["Fix login", "Other app", "Checking result"],
    ["Install Tot on iPhone", "", "On hold"],
  ]);
});

test("a worker question, an assessed outcome, a completed report and a shipment move the state", (t) => {
  const { store } = fixture(t);
  assert.equal(
    workSummary(
      store,
      [
        {
          status: "pending",
          threadId: "fix-thread",
          environmentId: "regular",
          requestId: "question",
          key: "regular:fix-thread:question",
          title: "Question",
          questions: [],
          firstSeenAt: "2026-10-20T04:59:00Z",
        },
      ],
      now,
    ).items.find((item) => item.id === "fix")?.label,
    "Needs your input",
  );
  store.set("provider-outcome:login", { status: "completed" });
  assert.equal(task(store, "login").label, "Done");
  store.set("worker-report:a", {
    event: { workId: "login" },
    phase: "delivered",
    status: "completed",
    deliveredAt: "2026-10-20T04:30:00Z",
  });
  assert.equal(task(store, "login").label, "Done");
  store.set("release-events", [
    { id: "release", workId: "login", projectId: "app", status: "shipped", version: "1.2.0" },
  ]);
  store.set("release-source:release", {
    environmentId: "regular",
    threadId: "login-thread",
    runId: "r2",
    verification: "github_default_branch_and_package_version",
  });
  assert.equal(task(store, "login").label, "Shipped in 1.2.0");
});

test("the summary is rebuilt from durable records after a restart and drops stale settled work", (t) => {
  const { store, directory } = fixture(t);
  const reopened = new Store(directory);
  t.after(() => reopened.close());
  assert.deepEqual(lines(workSummary(reopened, [], now)), lines(workSummary(store, [], now)));
  assert.deepEqual(lines(workSummary(store, [], now + 13 * 60 * 60 * 1000)), [
    ["Compact desktop send button", "Tot", "Working"],
    ["Install Tot on iPhone", "", "On hold"],
  ]);
});

test("a concrete blocker stays yellow independently from active worker activity and exposes stable friendly wake data", (t) => {
  const { store } = fixture(t);
  store.set("goal:fix", {
    version: 1,
    parts: [
      {
        id: "device",
        label: "Mobile keyboard",
        state: "blocked",
        blocker: "Physical phone check is pending.",
        next: "Check the keyboard on the phone.",
      },
    ],
  });
  const item = task(store, "fix");
  assert.deepEqual(
    [item.isWorking, item.blocked, item.state, item.reason, item.next],
    [true, true, "working", "Physical phone check is pending.", "Check the keyboard on the phone."],
  );
  assert.equal(item.threads[0].link, "t3-thread://v1/fix-thread");
  const projection = () => unfinishedWork(store, [], "regular", new Set(["tot", "app"]), now)
    .find((row) => row.id === "fix");
  assert.equal(projection()?.reason, "Physical phone check is pending.");
  store.set("workers:fix", store.get("workers:fix", []).map((worker) => ({ ...worker, status: "completed" })));
  store.set("provider-outcome:fix", { status: "completed", evidence: "Desktop fix is ready." });
  assert.equal(task(store, "fix").state, "partial");
  assert.equal(task(store, "fix").isWorking, false);
  assert.deepEqual([projection()?.status, projection()?.reason], ["Blocked", "Physical phone check is pending."]);
});

test("related owner handoff removes stale checking rows and routine completion has an authoritative finish time", (t) => {
  const { store } = fixture(t);
  store.set("workers:fix", [
    {
      environmentId: "regular",
      threadId: "fix-thread",
      runId: "old-run",
      projectId: "tot",
      status: "completed",
    },
  ]);
  store.set("workers:fix-steer", [
    {
      environmentId: "regular",
      threadId: "fix-thread",
      runId: "new-run",
      projectId: "tot",
      status: "completed",
    },
  ]);
  store.set("provider-outcome:fix-steer", {
    status: "completed",
    runtimeAssessment: 2,
    evidence: "Delivered the requested button changes.",
    assessedAt: "2026-10-20T04:59:00Z",
  });
  const item = task(store, "fix");
  assert.deepEqual(
    [item.id, item.state, item.isWorking, item.finishedAt, item.result, item.versionState],
    [
      "fix",
      "done",
      false,
      "2026-10-20T04:59:00Z",
      "Delivered the requested button changes.",
      "Unreleased",
    ],
  );
  assert.equal(item.threads.length, 1);
});

test("a task lists every chat run that spoke about it, including steering, control inputs and reports", (t) => {
  const { store } = fixture(t);
  store.set("work-source:control-1", {
    backend: "tot-t3",
    runId: "run-control",
    assignmentWorkId: "fix",
  });
  store.put("work", {
    id: "control-9",
    project_id: "tot",
    coordinator_id: "tot-t3:chat",
    request: "",
    prompt: "",
    status: "completed",
    thread_id: "main",
    run_id: "run-wake",
    activity: "[]",
    created_at: "2026-10-20T04:30:00Z",
    updated_at: "2026-10-20T04:30:00Z",
  });
  store.set("work-kind:control-9", "provider-control");
  store.set("worker-control:control-9", { workId: "fix", threadId: "fix-thread", runId: "r1" });
  store.set("worker-report:fix-report", {
    key: "fix-report",
    event: { workId: "fix", update: {} },
    phase: "prepared",
    status: "completed",
    source: { sessionId: "chat", runId: "run-report" },
  });
  store.set("workers:fix", [
    {
      environmentId: "regular",
      threadId: "fix-thread",
      runId: "r1",
      sourceRunId: "run-start",
      projectId: "tot",
      status: "running",
      title: "Tot: Compact desktop send button",
    },
  ]);
  assert.deepEqual(
    new Set(task(store, "fix").chatRuns),
    new Set(["run-fix", "run-fix-steer", "run-control", "run-wake", "run-report", "run-start"]),
  );
  assert.deepEqual(task(store, "login").chatRuns, ["run-login"]);
});

test("canonical title and hold survive thread rename and settlement", (t) => {
  const { store } = fixture(t);
  const before = task(store, "fix").title;
  const worker = store.get("workers:fix")![0];
  store.set("workers:fix", [{ ...worker, title: "Renamed native thread", status: "completed" }]);
  assert.equal(task(store, "fix").title, before);
  const plan = store.get("ordered-work")!;
  plan.items[0].gate = "deferred";
  store.set("ordered-work", plan);
  assert.equal(task(store, "fix").state, "held");
  assert.equal(
    store.get("task-identity:fix")?.request,
    "The send button is too big on desktop, please fix it",
  );
});

test("a clipped legacy title uses its own outcome label through completion and preserves explicit renames", (t) => {
  const { store } = fixture(t);
  store.set("task-identity:fix", { ...store.get("task-identity:fix"), title: "Build a complete" });
  store.set("task-current:fix", {
    label: "Redesign trainer app UI",
    threadId: "fix-thread",
    recordedAt: "today",
  });
  assert.equal(task(store, "fix").title, "Redesign trainer app UI");
  store.set("workers:fix", [{ ...store.get("workers:fix")![0], status: "completed" }]);
  assert.equal(task(store, "fix").title, "Redesign trainer app UI");
  store.set("task-title:fix", { title: "Build a complete" });
  assert.equal(task(store, "fix").title, "Build a complete");
  assert.equal(
    store.get("task-identity:fix")?.title,
    "Build a complete",
    "display repair keeps historical evidence intact",
  );
});

test("task lookup matches the label and blocker shown in the task bar", () => {
  const item = {
    id: "task-1",
    title: "Desktop layout",
    project: "Tot",
    label: "Result saved; delivery needs attention",
    reason: "Coordinator failed",
    next: "Inspect failed input",
    activity: "Worker finished",
  };
  assert.equal(taskMatches(item, "delivery needs attention"), true);
  assert.equal(taskMatches(item, "coordinator failed"), true);
  assert.equal(taskMatches(item, "task-1"), true);
  assert.equal(taskMatches(item, "missing"), false);
});

test("a completed run whose result is showing in chat is done without a separate review", (t) => {
  const { store } = fixture(t);
  assert.equal(task(store, "login").state, "checking");
  store.set("worker-report:answered", {
    event: { workId: "login", update: { kind: "completed" } },
    phase: "dismissed",
    acknowledgement: { kind: "answered-result", acknowledgedAt: "2026-10-20T04:59:00Z" },
  } as never);
  const answered = task(store, "login");
  assert.deepEqual([answered.state, answered.label], ["done", "Done"]);
  store.set("provider-outcome:login", { status: "failed", assessedAt: "2026-10-20T04:59:30Z" });
  assert.equal(task(store, "login").state, "failed", "a recorded outcome still decides the task");
});

test("a merged pull request marks its task done unless work is still live", (t) => {
  const { store } = fixture(t);
  const card = (workId: string, state: string, number: number) => ({
    id: `github.com/acme/app#${number}`,
    url: `https://github.com/acme/app/pull/${number}`,
    host: "github.com",
    repository: "acme/app",
    number,
    state,
    workId,
    linkedThreadId: `${workId}-thread`,
    source: "github_live",
  });
  assert.equal(task(store, "login").state, "checking");
  store.set("pull-request-cards", [card("login", "open", 1)] as never);
  assert.equal(task(store, "login").state, "checking", "an open pull request changes nothing");
  store.set("pull-request-cards", [card("login", "merged", 1), card("fix", "merged", 2)] as never);
  assert.deepEqual([task(store, "login").state, task(store, "login").label], ["done", "Merged"]);
  assert.equal(task(store, "fix").state, "working", "a running thread keeps its task working");
  store.set("pull-request-cards", [card("login", "merged", 1), card("login", "open", 3)] as never);
  assert.equal(
    task(store, "login").state,
    "checking",
    "another open pull request keeps the task open",
  );
});

test("a task whose worker run was stopped shows Stopped instead of waiting on a result", (t) => {
  const { store } = fixture(t);
  assert.equal(task(store, "login").label, "Checking result");
  for (const status of ["cancelled", "interrupted"]) {
    store.set(
      "workers:login",
      (store.get("workers:login") ?? []).map((worker) => ({ ...worker, status })) as never,
    );
    assert.equal(task(store, "login").state, "held", status);
    assert.equal(task(store, "login").label, "Stopped", status);
  }
});

test("cleanup-pending tasks retain structured remaining scope", (t) => {
  const { store } = fixture(t);
  store.set("pull-request-cards", [
    { id: "merged", workId: "login", state: "merged", source: "github_live" },
  ] as never);
  store.set("managed-closeout-worker-status:regular:login-thread", {
    outcome: "retained",
    reason: "Repository or branch changed",
  } as never);
  const item = task(store, "login");
  assert.equal(item.label, "Merged; cleanup pending");
  assert.deepEqual(item.remaining, [{ title: "Repository or branch changed", gate: "cleanup" }]);
});

test("In flight shows explicit holds and blockers, not an open PR on its own", (t) => {
  const { store } = fixture(t);
  const projectIds = new Set(["app", "tot"]);
  const items = () => unfinishedWork(store, [], "regular", projectIds, now);
  const url = "https://github.com/example/app/pull/17";
  const card = {
    id: "github.com/example/app#17", workId: "login", repository: "example/app",
    host: "github.com", number: 17, url, state: "open", source: "t3_snapshot", checkedAt: new Date(now).toISOString(),
    associations: [{ workId: "login", threadId: "login-thread", environmentId: "regular", projectId: "app" }],
  } as const;
  store.set("pull-request-cards", [{ ...card, associations: [...card.associations] }]);
  store.set("provider-outcome:login", { status: "completed", evidence: "Ready for review." });
  assert.deepEqual(items(), [{
    id: "ordered:iphone", title: "Install Tot on iPhone", status: "On hold",
    reason: "Waiting for you to resume it",
  }]);

  // A recorded blocker remains visible even after a quiet day or its worker run ends.
  store.set("provider-outcome:login", { status: "blocked", evidence: "Waiting for integration to resolve a conflict." });
  assert.deepEqual(items().find((item) => item.id === "login"), {
    id: "login", title: "Fix login", projectId: "app", status: "Blocked",
    reason: "Waiting for integration to resolve a conflict.",
    target: { kind: "pull-request", url },
  });
  assert.equal(unfinishedWork(store, [], "another-host", projectIds, now).some((item) => item.id === "login"), false);
  assert.equal(unfinishedWork(store, [], "regular", new Set(["tot"]), now).some((item) => item.id === "login"), false);

  store.set("pull-request-cards", [{
    ...card,
    associations: [{ ...card.associations[0], environmentId: "another-host" }],
  }]);
  assert.deepEqual(items().find((item) => item.id === "login")?.target, { kind: "worker", threadId: "login-thread" });
  store.set("pull-request-cards", [{ ...card, state: "merged", associations: [...card.associations] }]);
  assert.equal(items().some((item) => item.id === "login"), false, "the existing task projection recognizes the merge");
});

test("In flight keeps a recorded task blocker beside execution and respects dismissals", (t) => {
  const { store } = fixture(t);
  const items = () => unfinishedWork(store, [], "regular", new Set(["tot", "app"]), now);
  store.set("task-status:fix", {
    taskId: "fix", state: "blocked", recordedAt: new Date(now).toISOString(), reason: "Needs a device to verify the fix.",
  } as never);
  assert.deepEqual(items().find((item) => item.id === "fix"), {
    id: "fix", projectId: "tot", title: task(store, "fix").title, status: "Blocked",
    reason: "Needs a device to verify the fix.", target: { kind: "worker", threadId: "fix-thread" },
  });
  assert.equal(task(store, "fix").isWorking, true, "the display does not pause execution");
  store.set("dismissed-worker:regular:fix-thread", { dismissedAt: new Date(now).toISOString() });
  assert.deepEqual(items().map((item) => item.id), ["ordered:iphone"]);

  store.set("task-dismissal:ordered:iphone", {
    recordedAt: new Date(now).toISOString(), scopeBasis: taskAcceptanceScope(store, "ordered:iphone"),
  } as never);
  assert.deepEqual(items(), []);
});

test("In flight dismisses exact idle attention durably and only drafts a retry in the recorded project chat", (t) => {
  const { store, directory } = fixture(t);
  store.set("provider-outcome:login", { status: "blocked", evidence: "Resolve the integration conflict." });
  const routes = [
    { projectId: "tot", botId: "tot-bot", threadId: "tot-chat" },
    { projectId: "app", botId: "app-bot", threadId: "app-chat" },
  ];
  const pending: PendingInput[] = [];
  const args = [pending, "regular", routes] as const;
  const snapshot = () => inFlightSnapshot(store, ...args, now);
  const item = snapshot().items.find((item) => item.id === "login")!;
  assert.equal(item.category, "blocked");
  const controls = item.controls!;
  assert.deepEqual(controls.retry, { kind: "project-chat", botId: "app-bot", threadId: "app-chat" });
  const cmd = { id: item.id, revision: controls.revision, environmentId: "regular" };
  const before = store.all("work");
  const retry = manageInFlight(store, ...args, { ...cmd, action: "prepare-retry" }, now);
  assert.equal(retry.kind, "project-chat");
  if (retry.kind !== "project-chat") throw new Error("Expected a project chat draft.");
  assert.equal(retry.threadId, "app-chat");
  assert.match(retry.draft, /Saved item: login/);
  assert.deepEqual(store.all("work"), before);

  const moved = [{ ...routes[0]! }, { ...routes[1]!, threadId: "different-app-chat" }];
  assert.throws(() => manageInFlight(store, [], "regular", moved, { ...cmd, action: "prepare-retry" }, now), /changed/);
  assert.throws(() => manageInFlight(store, [], "other", routes, { ...cmd, action: "dismiss" }, now), /workspace changed/);
  assert.deepEqual(manageInFlight(store, ...args, { ...cmd, action: "dismiss" }, now), { kind: "dismissed", id: "login" });
  assert.deepEqual(manageInFlight(store, ...args, { ...cmd, action: "dismiss" }, now), { kind: "dismissed", id: "login" });
  const reopened = new Store(directory);
  try {
    assert.equal(inFlightSnapshot(reopened, ...args, now).items.some((item) => item.id === "login"), false);
    assert.deepEqual(reopened.all("work"), before);
    assert.equal(reopened.get("workers:login")?.[0]?.runId, "r2");
    assert.equal(inFlightSnapshot(reopened, ...args, now).items.some((item) => item.id === "ordered:iphone"), true);
    reopened.set("workers:login", [{
      environmentId: "regular", projectId: "app", threadId: "login-thread", runId: "new", status: "completed", title: "Fix login",
    }]);
    assert.equal(inFlightSnapshot(reopened, ...args, now).items.some((item) => item.id === "login"), true);
  } finally {
    reopened.close();
  }
});

test("In flight does not retry ambiguous ownership or clear holds, stops, decisions, and live work", (t) => {
  const { store } = fixture(t);
  store.set("provider-outcome:login", { status: "blocked", evidence: "Resolve the integration conflict." });
  store.set("task-status:fix", {
    taskId: "fix", state: "blocked", recordedAt: new Date(now).toISOString(), reason: "Needs verification.",
  } as never);
  const routes = [
    { projectId: "tot", botId: "tot-bot", threadId: "tot-chat" },
    { projectId: "app", botId: "app-bot", threadId: "app-chat" },
    { projectId: "app", botId: "other-bot", threadId: "other-chat" },
  ];
  const snapshot = () => inFlightSnapshot(store, [], "regular", routes, now);
  const find = (id: string) => snapshot().items.find((item) => item.id === id)!.controls!;
  assert.match((find("login").retry as {reason: string}).reason, /No single project chat/);
  for (const [id, reason] of [["fix", /still active/], ["ordered:iphone", /hold or wait/]] as const) {
    const controls = find(id);
    for (const action of ["dismiss", "prepare-retry"] as const)
      assert.throws(() => manageInFlight(store, [], "regular", routes, {
        action, id, revision: controls.revision, environmentId: "regular",
      }, now), reason);
  }
  const command = { id: "login", revision: find("login").revision, environmentId: "regular", action: "dismiss" } as const;
  const decision = {
    key: "decision", requestId: "decision", title: "Approve the merge", environmentId: "regular",
    threadId: "login-thread", status: "pending", questions: [], firstSeenAt: new Date(now).toISOString(),
  } as const;
  assert.throws(() => manageInFlight(store, [{ ...decision, questions: [] }], "regular", routes, command, now), /changed/);
  store.set("stop:login", { requestedAt: new Date(now).toISOString() } as never);
  assert.throws(() => manageInFlight(store, [], "regular", routes, command, now), /changed/);
  assert.ok(store.get("stop:login"));
  assert.equal(store.get("task-dismissal:login"), null);
});

test("a merged request shows its own project bot cleanup across follow-ups without borrowing another task's branch", t => {
  const { store } = fixture(t);
  bindActingFor(store, { originId: "login", environmentId: "regular", threadId: "child", route: "child",
    taskId: "project-task", projectId: "app", dispatch: "project-bot-delegate:project-task" });
  store.set("pull-request-cards", [{
    id: "merged", state: "merged", source: "github_live", workId: "login", linkedThreadId: "fix-thread",
    associations: [{ workId: "login", threadId: "child", environmentId: "regular", projectId: "app" }],
  }] as never);
  store.set("managed-closeout-worker-status:regular:child",
    { outcome: "kept", reason: "Untracked draft", target: { projectId: "app" } });
  const item = task(store, "login");
  assert.equal(item.label, "Merged; cleanup pending");
  assert.deepEqual(item.remaining, [{ title: "Untracked draft", gate: "cleanup" }]);
  assert.equal(task(store, "fix").pullRequests.length, 0);
  store.set("managed-closeout-worker-status:regular:child",
    { outcome: "removed", reason: "Verified", target: { projectId: "app" } });
  assert.equal(task(store, "login").label, "Merged");
});

test("a summary leaves its caller's transaction open and respects rollback", (t) => {
  const { store } = fixture(t);
  const before = workSummary(store, [], now, true);
  assert.equal(store.db.isTransaction, false);
  assert.throws(() => store.transaction(() => {
    store.set("task-name:login", { title: "Temporary", request: "login", attempts: 1, triedAt: new Date(now).toISOString() });
    workSummary(store, [], now, true);
    assert.equal(store.db.isTransaction, true);
    throw new Error("rollback");
  }), /rollback/);
  assert.deepEqual(workSummary(store, [], now, true), before);
});
