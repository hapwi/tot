import { associateRequest, requestProgress } from "../src/request-owner.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { T3 } from "../src/t3.ts";
import type { TotToolArguments } from "../src/shared/tool-contracts.ts";
import type { T3ToolOutput } from "../src/shared/t3-contracts.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { TaskLifecycle, taskCleanups, taskLifecycle } from "../src/task-lifecycle.ts";
import { workSummary } from "../src/work-summary.ts";
import { ensureGoal, goalView } from "../src/goal-progress.ts";
import { syncPullRequests } from "../src/pull-requests.ts";
import { recordReleaseCoverage } from "../src/release-coverage.ts";
import { selectShipmentTarget } from "../src/task-target.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-lifecycle-")),
    store = new Store(directory);
  type Page = {
    thread: Pick<
      T3ToolOutput<"t3_thread_read">["thread"],
      | "threadId"
      | "projectId"
      | "latestRunId"
      | "activeRunId"
      | "pendingRequestCount"
      | "pullRequests"
    >;
    recentRuns: { runId: string; status: string; ordinal?: number }[];
    items: {
      itemId: string;
      runId: string;
      sourceThreadId: string;
      createdBy: string;
      type: string;
      visibility: string;
      text: string;
      textTruncated: boolean;
      nextTextOffset: null;
    }[];
  };
  const calls: { name: string; threadId?: unknown }[] = [],
    pages = new Map<string, Page>();
  const at = new Date().toISOString();
  const t3 = new T3(store);
  store.set("connection", { environmentId: "regular" });
  t.mock.method(t3, "call", async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, ...args });
    const page = typeof args.threadId === "string" ? pages.get(args.threadId) : undefined;
    if (name === "t3_pending_request_list") return { requestIds: [] };
    if (name === "t3_queue_list") return { items: [], nextCursor: null };
    if (name === "list_thread_pull_requests")
      return {
        pullRequests: [
          {
            host: "github.com",
            repository: "owner/repo",
            number: 1,
            url: "https://github.com/owner/repo/pull/1",
            state: "merged",
          },
        ],
      };
    return structuredClone(page);
  });
  store.set("discovery", {
    projects: [
      { id: "tot", title: "Tot" },
      { id: "other", title: "Other" },
    ],
  });
  function accepted(id: string, status = "completed", projectId = "tot") {
    const runStatus = status === "blocked" ? "completed" : status;
    store.put("work", {
      id,
      project_id: "__workspace__",
      coordinator_id: "chat",
      request: id,
      prompt: "",
      status,
      thread_id: "chat",
      run_id: "chat-run",
      activity: "[]",
      created_at: at,
      updated_at: at,
    });
    store.set(`work-source:${id}`, { backend: "tot-t3" });
    store.set(`work-worker-environment:${id}`, "regular");
    store.set(`workers:${id}`, [
      {
        threadId: id,
        runId: `run-${id}`,
        projectId,
        environmentId: "regular",
        status: runStatus,
        title: id,
      },
    ]);
    seedTaskEvidence(store, id, store.get(`workers:${id}`)![0]);
    store.set(`provider-outcome:${id}`, { status, evidence: `Assessed ${id}`, assessedAt: at });
    pages.set(id, {
      thread: {
        threadId: id,
        projectId,
        latestRunId: `run-${id}`,
        activeRunId: null,
        pendingRequestCount: 0,
      },
      recentRuns: [{ runId: `run-${id}`, status: runStatus }],
      items: [
        {
          itemId: `item-${id}`,
          runId: `run-${id}`,
          sourceThreadId: id,
          createdBy: "agent",
          type: "assistant_message",
          visibility: "local",
          text: `Exact ${id} result`,
          textTruncated: false,
          nextTextOffset: null,
        },
      ],
    });
  }
  const service = new TaskLifecycle(store, t3);
  t.after(() => {
    service.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const command = (
    id: string,
    extra: Partial<TotToolArguments["tot_lifecycle"]> = {},
  ): TotToolArguments["tot_lifecycle"] => ({
    requestId: id,
    action: "complete",
    workId: id,
    reason: "Verified delivery of this scoped task, without device acceptance.",
    evidence: "Synthetic exact-run result fixture.",
    results: [{ threadId: id, runId: `run-${id}`, itemId: `item-${id}` }],
    ...extra,
  });
  const summary = () => workSummary(store).items;
  const release = (id: string) => {
    store.set("release-events", [
      { id: "release", workId: id, projectId: "tot", status: "shipped", version: "0.4.0-alpha.6" },
    ]);
    store.set("release-source:release", {
      environmentId: "regular",
      threadId: id,
      runId: `run-${id}`,
      verification: "github_default_branch_and_package_version",
    });
  };
  return { store, directory, service, t3, calls, pages, accepted, command, summary, release };
}

test("historical releases gain no new cleanup obligation until explicitly tracked", (t) => {
  const f = fixture(t);
  f.accepted("historical");
  f.release("historical");
  f.store.set("shipment-closeouts", []);
  assert.equal(f.summary().find((item) => item.id === "historical")!.state, "shipped");
  assert.equal(f.store.get("shipment-cleanup:release"), null);
  f.store.set("shipment-cleanup:release", {
    releaseId: "release",
    required: true,
    status: "pending",
    candidates: [],
    reason: "Explicit cleanup requested.",
    nextAction: "Inspect its exact scope.",
  });
  // Verified delivery stays shipped; the explicit closeout is tracked on its own.
  assert.equal(f.summary().find((item) => item.id === "historical")!.state, "shipped");
  assert.equal(taskCleanups(f.store, "historical")[0]?.reason, "Explicit cleanup requested.");
});

test("a registered delivery attempt keeps cleanup required even without an inventory receipt", (t) => {
  const f = fixture(t);
  f.accepted("new-delivery");
  f.release("new-delivery");
  f.store.set("shipment-closeouts", [
    {
      delivery: f.store.get("release-events")![0],
      source: {
        environmentId: "regular",
        threadId: "new-delivery",
        runId: "run-new-delivery",
        itemId: "item-new-delivery",
      },
      registeredAt: new Date().toISOString(),
    },
  ]);
  assert.equal(f.summary().find((item) => item.id === "new-delivery")!.state, "shipped");
  assert.match(taskCleanups(f.store, "new-delivery")[0]?.reason ?? "", /Cleanup inventory pending/);
  assert.equal(f.store.get("shipment-cleanup:release"), null);
});

test("shipment closes assessed scope only after cleanup and survives restart without a duplicate receipt", (t) => {
  const f = fixture(t);
  f.accepted("ship");
  f.release("ship");
  f.store.set("shipment-cleanup:release", {
    releaseId: "release",
    required: true,
    status: "pending",
    candidates: [],
    reason: "Explicit cleanup requested.",
    nextAction: "Inspect its exact scope.",
  });
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "ship"), null);
  f.store.set("shipment-cleanup:release", {
    releaseId: "release",
    required: true,
    status: "completed",
    inventoryComplete: true,
    checkedAt: new Date().toISOString(),
    candidates: [],
    reason: "Verified absent",
    nextAction: "",
  });
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "ship")!.status, "shipped");
  const before = f.store.get("task-lifecycle:ship");
  f.service.refresh();
  assert.deepEqual(f.store.get("task-lifecycle:ship"), before);
  const reopened = new Store(f.directory);
  t.after(() => reopened.close());
  new TaskLifecycle(reopened, f.t3).refresh();
  assert.deepEqual(reopened.get("task-lifecycle:ship"), before);
  assert.equal(f.summary().find((item) => item.id === "ship")!.state, "shipped");
});

test("partial shipment never closes cleanup and one canonical owner retains it across restart", async (t) => {
  const f = fixture(t);
  f.accepted("ship");
  f.accepted("cleanup", "blocked");
  f.release("ship");
  f.store.set("shipment-cleanup:release", {
    required: true,
    status: "blocked",
    reason: "Scoped managed removal is unavailable.",
    nextAction: "Keep exact worktrees until supported removal.",
  });
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "ship"), null);
  assert.equal(f.summary().find((item) => item.id === "ship")!.state, "shipped");
  assert.equal(taskCleanups(f.store, "ship")[0]?.reason, "Scoped managed removal is unavailable.");
  await f.service.command(
    f.command("cleanup", { action: "assign-cleanup", releaseIds: ["release"] }),
  );
  f.service.refresh();
  assert.equal(f.summary().find((item) => item.id === "ship")!.state, "shipped");
  assert.equal(
    f.summary().find((item) => item.id === "cleanup")!.reason,
    "Scoped managed removal is unavailable.",
  );
  await assert.rejects(
    f.service.command(f.command("cleanup", { requestId: "close-cleanup" })),
    /required terminal result|Scoped managed removal|cleanup/i,
  );
  assert.equal(f.store.get("shipment-cleanup:release")!.status, "blocked");
});

test("deferred Claude outranks failed history and a verified native hold restores project metadata", async (t) => {
  const f = fixture(t);
  f.accepted("claude", "failed");
  f.accepted("native");
  f.store.set("ordered-work", {
    version: 7,
    items: [
      { id: "claude-remains", gate: "deferred", workId: "claude" },
      { id: "mac", gate: "deferred", workId: null, revision: 1 },
    ],
  });
  await f.service.command(
    f.command("native", { action: "bind-hold", planItemId: "mac", planVersion: 7 }),
  );
  assert.deepEqual(
    f
      .summary()
      .filter((item) => ["claude", "native"].includes(item.id))
      .map((item) => [item.id, item.state, item.project]),
    [
      ["claude", "held", "Tot"],
      ["native", "held", "Tot"],
    ],
  );
  assert.equal(f.store.get("provider-outcome:claude")!.status, "failed");
  assert.equal(f.store.get("ordered-work")!.items[1].gate, "deferred");
  await assert.rejects(
    f.service.command(f.command("native", { requestId: "close-native" })),
    /Explicit holds/,
  );
});

test("routine delivery is done while a generic local-review report does not invent a required user test", async (t) => {
  const f = fixture(t);
  f.accepted("install");
  f.accepted("test");
  f.store.set("worker-report:install", {
    event: { workId: "install" },
    status: "local-review",
    phase: "prepared",
  });
  f.store.set("worker-report:test", {
    event: { workId: "test" },
    status: "local-review",
    phase: "delivered",
  });
  await f.service.command(f.command("install"));
  f.service.refresh();
  assert.equal(f.summary().find((item) => item.id === "install")!.state, "done");
  const installed = taskLifecycle(f.store, "install");
  assert.ok(installed && installed.status === "done");
  assert.equal(installed.completion, "delivery");
  f.store.set("worker-report:install", {
    event: { workId: "install" },
    status: "local-review",
    phase: "delivered",
  });
  assert.equal(
    f.summary().find((item) => item.id === "install")!.state,
    "done",
    "report acknowledgement must not reopen delivered installation",
  );
  assert.equal(f.summary().find((item) => item.id === "test")!.state, "done");
  f.store.set("worker-report:test", {
    event: { workId: "test" },
    status: "completed",
    phase: "prepared",
  });
  f.service.refresh();
  assert.equal(f.summary().find((item) => item.id === "test")!.state, "done");
  f.store.set("worker-report:test", {
    event: { workId: "test" },
    status: "completed",
    phase: "delivered",
  });
  f.service.refresh();
  assert.equal(f.summary().find((item) => item.id === "test")!.state, "done");
});

test("superseded blockers retire durably without rewriting failures and retain canonical contribution links", async (t) => {
  const f = fixture(t);
  f.accepted("old", "failed");
  f.accepted("owner", "blocked");
  const command = f.command("old", {
    action: "supersede",
    successorWorkId: "owner",
    transfers: [{ workId: "owner", scope: "Remaining exact cleanup obligation." }],
  });
  const first = await f.service.command(command),
    count = f.calls.length;
  assert.deepEqual(await f.service.command(command), first);
  assert.equal(f.calls.length, count);
  assert.equal(
    f.summary().some((item) => item.id === "old"),
    false,
  );
  assert.deepEqual(
    f
      .summary()
      .find((item) => item.id === "owner")!
      .threads.map((thread) => thread.threadId),
    ["owner", "old"],
  );
  assert.equal(f.store.get("provider-outcome:old")!.status, "failed");
  await assert.rejects(f.service.command({ ...command, reason: "Changed" }), /different content/);
  f.store.set("workers:old", [
    { ...f.store.get("workers:old")![0], runId: "new", status: "running" },
  ]);
  assert.equal(f.summary().find((item) => item.id === "old")!.state, "working");
});

test("an interrupted predecessor is superseded by a successor that continued past its recorded run", async (t) => {
  const f = fixture(t);
  f.accepted("old", "interrupted");
  f.accepted("owner");
  const owner = f.pages.get("owner")!;
  owner.thread.latestRunId = "run-owner-later";
  owner.recentRuns.unshift({ runId: "run-owner-later", status: "completed" });
  const command = f.command("old", {
    action: "supersede",
    successorWorkId: "owner",
    transfers: [{ workId: "owner", scope: "Delivered and verified by the successor." }],
    results: [{ threadId: "old", runId: "run-old" }],
  });

  owner.thread.pendingRequestCount = 1;
  await assert.rejects(f.service.command(command), /active, changed, pending input/);
  owner.thread.pendingRequestCount = 0;
  owner.thread.projectId = "other";
  await assert.rejects(f.service.command(command), /active, changed, pending input/);
  owner.thread.projectId = "tot";
  owner.recentRuns.shift();
  await assert.rejects(f.service.command(command), /active, changed, pending input/);
  owner.recentRuns.unshift({ runId: "run-owner-later", status: "completed" });
  assert.equal(f.store.get("task-lifecycle:old"), null);

  f.store.set("ordered-work", {
    version: 1,
    items: [{ id: "hold", gate: "deferred", workId: "old" }],
  });
  await assert.rejects(f.service.command(command), /holds, stops and user checks/);
  f.store.set("ordered-work", { version: 2, items: [] });

  const receipt = await f.service.command(command);
  assert.equal(receipt.status, "superseded");
  assert.equal(f.store.get("provider-outcome:old")!.status, "interrupted");
  assert.equal(f.store.get("workers:old")![0].status, "interrupted");
  assert.equal(
    f.summary().some((item) => item.id === "old"),
    false,
  );
});

test("pending questions, changed native runs and unknown terminal items prevent retirement", async (t) => {
  const f = fixture(t);
  f.accepted("task");
  f.pages.get("task")!.thread.pendingRequestCount = 1;
  await assert.rejects(f.service.command(f.command("task")), /active, changed, pending input/);
  f.pages.get("task")!.thread.pendingRequestCount = 0;
  f.pages.get("task")!.thread.latestRunId = "newer";
  await assert.rejects(f.service.command(f.command("task")), /active, changed, pending input/);
  f.pages.get("task")!.thread.latestRunId = "run-task";
  await assert.rejects(
    f.service.command(
      f.command("task", { results: [{ threadId: "task", runId: "run-task", itemId: "invented" }] }),
    ),
    /complete exact/,
  );
  assert.equal(f.store.get("task-lifecycle:task"), null);
});

test("one accepted goal preserves workers and repeated PR associations across projects", async (t) => {
  const f = fixture(t);
  f.accepted("task");
  f.accepted("other", "completed", "other");
  ensureGoal(f.store, "task", "tot", "task", true);
  ensureGoal(f.store, "other", "other", "task", true);
  // Accepted follow-up work records which request owns it.
  associateRequest(f.store, "other", "task");
  assert.deepEqual(requestProgress(f.store, "task")!.projectIds, ["tot", "other"]);
  for (const id of ["task", "other"])
    await syncPullRequests(f.store, f.t3, f.store.all("work", "id=?", id)[0], {
      readGithub: async () => ({ url: "https://github.com/owner/repo/pull/1", state: "MERGED" }),
    });
  const associations = f.store.get("pull-request-cards")?.[0].associations;
  assert.ok(associations);
  assert.deepEqual(
    associations.map((link) => [link.workId, link.threadId, link.projectId]),
    [
      ["task", "task", "tot"],
      ["other", "other", "other"],
    ],
  );
  const task = f.summary().find((item) => item.id === "task");
  assert.ok(task?.projects);
  assert.deepEqual(
    task.projects.map((project) => project.id),
    ["tot", "other"],
  );
  assert.equal(task.pullRequests.length, 1);
  assert.equal(task.threads.length, 2);
});

test("resume authorization preserves the failed Claude owner and unrelated holds without dispatching", async (t) => {
  const f = fixture(t);
  f.accepted("claude", "failed");
  f.store.set("ordered-work", {
    version: 8,
    items: [
      { id: "claude", gate: "deferred", workId: "claude" },
      { id: "iphone", gate: "deferred" },
      { id: "readme", gate: "deferred" },
    ],
  });
  const before = f.store.get("ordered-work");
  f.service.readControls = async () => ({
    thread: { id: "claude", projectId: "tot", providerInstanceId: "claudeAgent" },
    runs: [{ id: "run-claude", status: "failed", ordinal: 1 }],
    turnItems: [
      {
        runId: "run-claude",
        type: "error",
        failure: { class: "usage_limit", resetAt: "2026-10-20T10:00:00Z" },
      },
    ],
  });
  const receipt = await f.service.command(
    f.command("claude", {
      action: "authorize-resume",
      threadId: "claude",
      runId: "run-claude",
      providerInstanceId: "claudeAgent",
    }),
  );
  assert.ok("armed" in receipt);
  assert.deepEqual(
    [receipt.armed, receipt.status, receipt.resetAt, receipt.providerInstanceId],
    [false, "awaiting-native-control", "2026-10-20T10:00:00Z", "claudeAgent"],
  );
  assert.deepEqual(f.store.get("ordered-work"), before);
  assert.ok(
    f.calls.every((call) =>
      ["t3_thread_read", "t3_pending_request_list", "t3_queue_list"].includes(call.name),
    ),
  );
});

test("routine assessed delivery retires without a test queue while explicit device scope states what remains", (t) => {
  const f = fixture(t);
  f.accepted("routine");
  f.accepted("device");
  f.store.set("provider-outcome:routine", {
    status: "completed",
    runtimeAssessment: 2,
    completion: "delivery",
    review: null,
  });
  f.store.set("provider-outcome:device", {
    status: "completed",
    runtimeAssessment: 2,
    review: { kind: "device", needs: "Check keyboard reopening on the physical iPhone." },
  });
  f.service.refresh();
  const routine = f.summary().find((item) => item.id === "routine"),
    device = f.summary().find((item) => item.id === "device");
  assert.ok(routine && device);
  assert.deepEqual(
    [routine.state, routine.targetVersion, routine.versionState, routine.shippedVersion],
    ["done", null, "Unreleased", null],
  );
  assert.deepEqual(
    [device.state, device.reason],
    ["ready-to-test", "Check keyboard reopening on the physical iPhone."],
  );
  assert.equal(f.store.get("provider-outcome:routine")!.completion, "delivery");
});

test("exact contribution ancestry records release versions while a later run remains unshipped", async (t) => {
  const f = fixture(t);
  f.accepted("ship");
  f.accepted("contribution");
  f.release("ship");
  const release = {
    ...f.store.get("release-events")![0],
    repositoryUrl: "https://github.com/owner/repo",
    commit: "a".repeat(40),
  };
  f.store.set("release-events", [release]);
  f.pages.get("contribution")!.items[0].text = "Implemented commit bbbbbbbb with focused checks.";
  f.pages.get("contribution")!.thread.pullRequests = [
    {
      host: "github.com",
      source: "manual",
      state: "merged",
      repository: "owner/repo",
      number: 1,
      url: "https://github.com/owner/repo/pull/1",
    },
  ];
  const input = {
    releaseId: "release",
    workId: "contribution",
    threadId: "contribution",
    runId: "run-contribution",
    itemId: "item-contribution",
    commit: "b".repeat(40),
    reason: "Exact contribution included in this release.",
  };
  const readGithub = async (path: string) =>
    path.includes("/pulls/")
      ? {
          html_url: "https://github.com/owner/repo/pull/1",
          merged_at: "2026-10-20T00:00:00Z",
          merge_commit_sha: "c".repeat(40),
        }
      : {
          status: "ahead",
          merge_base_commit: {
            sha: path.includes("b".repeat(40)) ? "b".repeat(40) : "c".repeat(40),
          },
        };
  await assert.rejects(
    recordReleaseCoverage(f.store, f.t3, input, {
      readGithub: async () => ({ status: "diverged" }),
    }),
    /not covered/,
  );
  const coverage = await recordReleaseCoverage(f.store, f.t3, input, { readGithub });
  assert.deepEqual([coverage.version, coverage.pullRequests[0].number], ["0.4.0-alpha.6", 1]);
  f.service.refresh();
  assert.equal(
    f.summary().find((item) => item.id === "contribution")!.shippedVersion,
    "0.4.0-alpha.6",
  );
  f.store.set("workers:contribution", [
    { ...f.store.get("workers:contribution")![0], runId: "new-run", status: "running" },
  ]);
  const updated = f.summary().find((item) => item.id === "contribution");
  assert.ok(updated);
  assert.deepEqual(
    [updated.state, updated.shippedVersion, updated.targetVersion],
    ["working", null, null],
  );
  assert.ok(updated.releaseCoverage);
  assert.equal(updated.releaseCoverage[0].version, "0.4.0-alpha.6");
});

test("recommended version selection requires an authorized shipment and never follows installed metadata", (t) => {
  const f = fixture(t);
  f.accepted("ship");
  assert.throws(
    () =>
      selectShipmentTarget(
        f.store,
        "ship",
        "tot",
        "0.4.0-alpha.7",
        { id: "user", request: "Ship the tested scope" },
        "Inspected policy and remote version inventory.",
      ),
    /already-authorized/,
  );
  f.store.set("ordered-work", {
    version: 1,
    items: [{ id: "ship", workId: "ship", gate: "continue", completion: "shipment" }],
  });
  selectShipmentTarget(
    f.store,
    "ship",
    "tot",
    "0.4.0-alpha.7",
    { id: "user", request: "Ship the tested scope" },
    "Inspected policy and remote version inventory.",
  );
  assert.deepEqual(
    [
      f.summary().find((item) => item.id === "ship")!.targetVersion,
      f.summary().find((item) => item.id === "ship")!.shippedVersion,
    ],
    ["0.4.0-alpha.7", null],
  );
});

test("cleanup assignment accepts only inspected later completion and preserves original acceptance", async (t) => {
  const f = fixture(t);
  f.accepted("ship");
  f.accepted("cleanup");
  f.release("ship");
  const original = f.store.get("workers:cleanup");
  const page = f.pages.get("cleanup")!;
  Object.assign(page.recentRuns[0], { ordinal: 4 });
  page.recentRuns.push({ runId: "later", status: "completed", ordinal: 9 });
  page.thread.latestRunId = "later";
  page.items[0] = { ...page.items[0], runId: "later", itemId: "later-final" };
  const input = f.command("cleanup", {
    action: "assign-cleanup",
    releaseIds: ["release"],
    results: [{ threadId: "cleanup", runId: "later", itemId: "later-final" }],
  });
  await assert.rejects(f.service.command({ ...input, results: [] }), /inspected latest/);
  await assert.rejects(
    f.service.command({
      ...input,
      results: [{ threadId: "cleanup", runId: "foreign", itemId: "later-final" }],
    }),
    /inspected latest/,
  );
  page.thread.activeRunId = "active";
  await assert.rejects(f.service.command(input), /exact accepted owner/);
  page.thread.activeRunId = null;
  f.store.set("stop:cleanup", { reason: "User stop" });
  await assert.rejects(f.service.command(input), /holds and stops/);
  f.store.set("stop:cleanup", null);
  const receipt = await f.service.command(input);
  assert.equal(receipt.status, "cleanup-required");
  assert.deepEqual(f.store.get("workers:cleanup"), original);
  assert.deepEqual(await f.service.command(input), receipt);
  assert.equal(page.thread.latestRunId, "later");
});

test("supersession keeps original and later terminal proofs without adopting later acceptance", async (t) => {
  const f = fixture(t);
  f.accepted("old");
  f.accepted("implementation");
  f.accepted("cleanup");
  const original = f.store.get("workers:old");
  const page = f.pages.get("old")!;
  Object.assign(page.recentRuns[0], { ordinal: 4 });
  page.recentRuns.push({ runId: "later", status: "completed", ordinal: 9 });
  page.thread.latestRunId = "later";
  page.items.push({ ...page.items[0], runId: "later", itemId: "later-final" });
  const input = f.command("old", {
    action: "supersede",
    successorWorkId: "implementation",
    results: [
      { threadId: "old", runId: "run-old", itemId: "item-old" },
      { threadId: "old", runId: "later", itemId: "later-final" },
    ],
    transfers: [
      { workId: "implementation", scope: "Verified finished implementation" },
      { workId: "cleanup", scope: "Remaining managed cleanup" },
    ],
  });
  const receipt = await f.service.command(input);
  assert.equal(receipt.status, "superseded");
  assert.deepEqual(f.store.get("workers:old"), original);
  assert.equal((receipt as any).results?.length, 2);
});

test("goal details retain their canonical title after a native thread rename", (t) => {
  const f = fixture(t);
  f.accepted("task");
  ensureGoal(f.store, "task", "tot");
  const work = f.store.all("work", "id=?", "task")[0];
  const before = goalView(f.store, work)?.title;
  f.store.set("workers:task", [
    { ...f.store.get("workers:task")![0], title: "Changed thread name" },
  ]);
  assert.equal(goalView(f.store, work)?.title, before);
  assert.equal(before, "Task");
});

test("verified coordinator cleanup closes its blocked task without rewriting assessment or acceptance", async (t) => {
  const f = fixture(t);
  f.accepted("ship");
  f.accepted("cleanup", "blocked");
  f.release("ship");
  f.store.set("task-cleanup-owner:release", { workId: "cleanup", releaseIds: ["release"] });
  const workers = f.store.get("workers:cleanup");
  const assessment = f.store.get("provider-outcome:cleanup");
  const close = () => f.service.command(f.command("cleanup"));
  await assert.rejects(close(), /cleanup|assessment/i);
  f.store.set("shipment-cleanup:release", {
    required: true,
    status: "completed",
    inventoryComplete: true,
    checkedAt: new Date().toISOString(),
    candidates: [],
  });
  f.store.set("ordered-work", { items: [{ workId: "cleanup", gate: "deferred" }] });
  await assert.rejects(close(), /holds/);
  f.store.set("ordered-work", { items: [] });
  assert.equal((await close()).status, "done");
  assert.deepEqual(f.store.get("workers:cleanup"), workers);
  assert.deepEqual(f.store.get("provider-outcome:cleanup"), assessment);
  assert.equal(f.summary().find((item) => item.id === "cleanup")!.state, "done");
});

test("shipment attempts cannot close through default or explicit completion until every closing check passes", async (t) => {
  const f = fixture(t);
  f.accepted("ship");
  f.release("ship");
  const release = f.store.get("release-events", [])[0];
  const source = f.store.get("release-source:release")!;
  f.store.set("shipment-closeouts", [
    {
      delivery: { ...release, status: "unverified" },
      source,
      registeredAt: new Date().toISOString(),
      error: "Recording rejected",
    },
  ]);
  f.store.set("release-events", []);
  f.store.set("release-source:release", null);
  f.store.set("shipment-cleanup:release", {
    required: true,
    status: "completed",
    inventoryComplete: true,
    checkedAt: new Date().toISOString(),
    candidates: [],
  });
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "ship"), null);
  assert.equal(f.summary().find((item) => item.id === "ship")!.state, "blocked");
  await assert.rejects(f.service.command(f.command("ship")), /Recording rejected/);
  f.release("ship");
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "ship"), null);
  await assert.rejects(
    f.service.command(f.command("ship", { requestId: "still-pending" })),
    /Thread settlement: pending/,
  );
  f.store.set("shipment-settlement:release", { releaseId: "release", status: "settled" });
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "ship")!.status, "shipped");
});

test("a worker handoff the coordinator has not taken keeps an assessed task from reconciling as done", (t) => {
  const f = fixture(t);
  f.accepted("handoff");
  f.accepted("plain");
  for (const id of ["handoff", "plain"])
    f.store.set(`provider-outcome:${id}`, {
      status: "completed",
      evidence: `Assessed ${id}`,
      assessedAt: new Date().toISOString(),
      runtimeAssessment: 2,
    });
  const wake = "worker-wake:report-handoff" as const;
  f.store.set("worker-report:handoff", {
    key: wake,
    phase: "pending",
    event: { workId: "handoff", update: { kind: "worker-handoff" } },
  } as never);
  f.store.set(wake, { key: wake, workId: "handoff", phase: "pending" } as never);
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "handoff"), null, "an unsent handoff is unfinished");
  assert.equal(taskLifecycle(f.store, "plain")?.status, "done");
  f.store.set(wake, { key: wake, workId: "handoff", phase: "accepted" } as never);
  f.service.refresh();
  assert.equal(
    taskLifecycle(f.store, "handoff")?.status,
    "done",
    "once the coordinator took it, its own retry path owns delivery",
  );
});

function completionAuthority(f: ReturnType<typeof fixture>) {
  const source = {
    backend: "tot-t3",
    sessionId: "chat",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "main",
    runId: "genuine-run",
    messageId: "genuine-message",
  };
  f.store.put("work", {
    ...f.store.all("work")[0],
    id: "genuine-message",
    request: "close this out",
  });
  f.store.set("work-source:genuine-message", source);
  f.store.set("provider-input:genuine-message", {
    id: "genuine-message",
    workId: "genuine-message",
    sessionId: "chat",
    kind: "user",
    nativeClient: true,
    phase: "accepted",
    runId: source.runId,
    messageId: source.messageId,
  });
  return { workId: "genuine-message", evidence: "close this out", source };
}

test("queued completion survives restart, keeps its exact owner and executes once", async (t) => {
  const f = fixture(t);
  f.accepted("original");
  const authority = completionAuthority(f);
  const input = f.command("original");
  assert.equal(f.service.enqueueCompletion(input, authority).status, "queued");
  assert.equal(f.service.enqueueCompletion(input, authority).status, "queued");
  assert.equal(f.calls.length, 0);
  const queued = f.store.get("task-lifecycle-command:original")!;
  f.store.set("task-lifecycle-command:original", {
    ...queued,
    receipt: { ...queued.receipt, status: "running" },
  });
  const reopened = new Store(f.directory);
  const recovered = new TaskLifecycle(reopened, f.t3);
  try {
    await recovered.reconcileCommands();
    const receipt = reopened.get("task-lifecycle-command:original")!.receipt;
    assert.equal(receipt.status, "done");
    assert.equal(receipt.workId, "original");
    assert.equal(receipt.authority!.workId, "genuine-message");
    const calls = f.calls.length;
    await recovered.reconcileCommands();
    assert.equal(f.calls.length, calls);
    assert.equal(recovered.enqueueCompletion(input, authority).status, "done");
  } finally {
    recovered.close();
    reopened.close();
  }
});

for (const gate of ["deferred", "stopped", "check"] as const) {
  test(`background reconciliation preserves the ${gate} gate and never resumes its owner`, async (t) => {
    const f = fixture(t);
    f.accepted("original");
    const authority = completionAuthority(f);
    f.store.set("ordered-work", {
      version: 1,
      items: [{ id: "held-owner", workId: "original", gate }],
    });
    const plan = f.store.get("ordered-work");
    const workers = f.store.get("workers:original");
    assert.throws(
      () => f.service.enqueueCompletion(f.command("original"), authority),
      /holds, stops and user checks must remain unfinished/,
    );
    await f.service.reconcileCommands();
    assert.equal(f.store.get("task-lifecycle-command:original"), null);
    assert.equal(f.store.get("task-lifecycle:original"), null);
    assert.deepEqual(f.store.get("ordered-work"), plan);
    assert.deepEqual(f.store.get("workers:original"), workers);
    assert.equal(f.calls.length, 0);
    await f.service.reconcileCommands();
    assert.equal(f.calls.length, 0);
  });
}

for (const change of ["owner", "source-stop", "pending-permission"] as const) {
  test(`background completion stays blocked after a ${change} change`, async (t) => {
    const f = fixture(t);
    f.accepted("original");
    const authority = completionAuthority(f);
    f.service.enqueueCompletion(f.command("original"), authority);
    if (change === "owner")
      f.store.set("workers:original", [
        { ...f.store.get("workers:original")![0], runId: "another-run" },
      ]);
    if (change === "source-stop")
      f.store.set("stop:genuine-message", { requestedAt: "2026-10-25" });
    if (change === "pending-permission") {
      const call = f.t3.call.bind(f.t3);
      t.mock.method(f.t3, "call", async (name: string, args: any) =>
        name === "t3_pending_request_list"
          ? { requestIds: ["permission-unchanged"] }
          : (call as any)(name, args),
      );
    }
    await f.service.reconcileCommands();
    assert.equal(f.store.get("task-lifecycle-command:original")!.receipt.status, "blocked");
    assert.equal(f.store.get("task-lifecycle:original"), null);
    assert.equal(
      f.calls.some((call) => /respond|send|resume|organize/.test(call.name)),
      false,
    );
  });
}

test("background completion has a bounded backlog and interrupted verification resumes without redispatching work", async (t) => {
  const f = fixture(t);
  f.accepted("original");
  const authority = completionAuthority(f);
  for (let i = 0; i < 20; i++)
    f.service.enqueueCompletion(f.command("original", { requestId: `bounded-${i}` }), authority);
  assert.throws(
    () => f.service.enqueueCompletion(f.command("original", { requestId: "overflow" }), authority),
    /full/,
  );
  const first = f.store.get("task-lifecycle-command:bounded-0")!;
  f.store.set("task-lifecycle-command:bounded-0", {
    ...first,
    receipt: { ...first.receipt, status: "running" },
  });
  await f.service.reconcileCommands();
  assert.equal(f.store.get("task-lifecycle-command:bounded-0")!.receipt.status, "done");
  assert.equal(f.store.get("task-lifecycle-command:bounded-1")!.receipt.status, "queued");
  assert.ok(f.calls.length > 0);
  assert.equal(
    f.calls.some((call) => /respond|send|resume|organize/.test(call.name)),
    false,
  );
});

test("a stop arriving during background verification prevents completion and concurrent recovery does not duplicate reads", async (t) => {
  const f = fixture(t);
  f.accepted("original");
  const authority = completionAuthority(f);
  f.service.enqueueCompletion(f.command("original"), authority);
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const call = f.t3.call.bind(f.t3);
  let reads = 0;
  t.mock.method(f.t3, "call", async (name: string, args: any) => {
    if (name === "t3_thread_read") {
      reads++;
      entered.resolve();
      await gate.promise;
    }
    return (call as any)(name, args);
  });
  const background = f.service.reconcileCommands();
  await entered.promise;
  try {
    await f.service.reconcileCommands();
    assert.equal(reads, 1);
    f.store.set("stop:genuine-message", { requestedAt: "2026-10-25" });
  } finally {
    gate.resolve();
    await background;
  }
  assert.equal(f.store.get("task-lifecycle-command:original")!.receipt.status, "blocked");
  assert.equal(f.store.get("task-lifecycle:original"), null);
  assert.equal(f.store.get("stop:genuine-message")?.requestedAt, "2026-10-25");
});

test("a background result rearms one exact request report after an earlier check was consumed", async (t) => {
  const f = fixture(t);
  f.accepted("original");
  const authority = completionAuthority(f);
  f.store.set("chat-session:chat", {
    id: "chat",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "main",
  });
  f.store.set("chat-retained-request:genuine-message", {
    workId: "genuine-message",
    sessionId: "chat",
    epoch: "epoch",
    threadId: "main",
    runId: "genuine-run",
    retained: false,
    status: "pending",
    revision: 0,
  });
  f.service.enqueueCompletion(f.command("original"), authority);
  assert.equal(f.store.get("chat-retained-request:genuine-message")!.retained, true);
  f.store.set("chat-run:chat:genuine-run", {
    id: "genuine-run",
    status: "completed",
    userMessageId: "genuine-message",
  });
  f.store.set("chat-request-review:chat:genuine-run", {
    sessionId: "chat",
    epoch: "epoch",
    runId: "genuine-run",
    workIds: ["genuine-message", "other-request"],
    phase: "sent",
  });
  await f.service.reconcileCommands();
  const review = f.store.get("chat-request-review:chat:genuine-run")!;
  assert.deepEqual(review.workIds, ["genuine-message"]);
  assert.equal(review.phase, "pending");
  assert.equal(review.revision, 1);
  await f.service.reconcileCommands();
  assert.deepEqual(f.store.get("chat-request-review:chat:genuine-run"), review);
});

test("a finished worker handoff closes ordinary work without another assessment", async (t) => {
  const f = fixture(t);
  f.accepted("local");
  f.store.set("provider-outcome:local", null);
  const completion = await f.service.command(f.command("local", {results: []}));
  assert.equal(completion.status, "done");
  f.store.delete("task-lifecycle:local");
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "local")?.status, "done");
  assert.equal(f.store.get("provider-outcome:local"), null);
  f.store.set("provider-outcome:local", {
    status: "blocked",
    assessedAt: "2020-01-01T00:00:00Z",
    evidence: "Waiting for the result",
  });
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "local")?.status, "done");
});

test("a matching merged PR settles delivered code without a second generic check", (t) => {
  const f = fixture(t);
  f.accepted("merged");
  const card = {
    id: "pr",
    workId: "merged",
    host: "github.com",
    repository: "owner/repo",
    number: 1,
    url: "https://github.com/owner/repo/pull/1",
    source: "github_live" as const,
    linkedThreadId: "merged",
    linkedEnvironmentId: "regular",
    state: "open",
    headCommit: "a".repeat(40),
    checkedAt: new Date().toISOString(),
  };
  f.store.set("pull-request-cards", [card]);
  f.store.set("provider-outcome:merged", null);
  seedTaskEvidence(f.store, "merged", f.store.get("workers:merged")![0], []);
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "merged"), null);
  f.store.set("pull-request-cards", [{ ...card, state: "merged" }]);
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "merged")?.status, "done");
  f.store.set("pull-request-cards", [{ ...card, state: "merged", headCommit: "b".repeat(40) }]);
  assert.equal(taskLifecycle(f.store, "merged"), null);
  f.store.set("pull-request-cards", [{ ...card, state: "merged" }]);
  seedTaskEvidence(f.store, "merged", f.store.get("workers:merged")![0], [], {
    checks: "required",
    commands: ["verify-preview"],
  });
  f.service.refresh();
  assert.equal(taskLifecycle(f.store, "merged"), null);
});
