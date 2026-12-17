import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { T3 } from "../src/t3.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";
import type { ReleaseEvent } from "../native-viewers/src/lib/api.ts";
import {
  nativeProjection,
  nativeThread,
  nativeProviderThread,
} from "./fixtures/native-projection.ts";
import { Store } from "../src/store.ts";
import { ShipmentSettlement } from "../src/shipment-settlement.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-settlement-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.put("work", {
    id: "owner",
    project_id: "project",
    coordinator_id: "c",
    request: "Ship",
    prompt: "",
    status: "completed",
    activity: "[]",
    created_at: "today",
    updated_at: "today",
  });
  store.set("work-worker-environment:owner", "env");
  store.set("workers:owner", [
    {
      environmentId: "env",
      threadId: "worker",
      runId: "shipped-run",
      projectId: "project",
      status: "completed",
    },
  ]);
  const release: ReleaseEvent = {
    projectTitle: "Project",
    shippedAt: "2026-10-19T00:00:00Z",
    summary: "Shipped",
    changes: ["Fixture"],
    checks: ["Fixture"],
    repositoryUrl: "https://github.com/owner/repo",
    commitUrl: `https://github.com/owner/repo/commit/${"a".repeat(40)}`,
    id: "release",
    workId: "owner",
    projectId: "project",
    status: "shipped",
    commit: "a".repeat(40),
    version: "0.5.1",
  };
  store.set("release-events", [release]);
  store.set("release-source:release", {
    environmentId: "env",
    threadId: "worker",
    runId: "shipped-run",
    itemId: "result",
    verification: "github_default_branch_and_package_version",
  });
  const thread: {
    threadId: string;
    projectId: string;
    activeRunId: string | null;
    latestRunId: string;
    pendingRequestCount: number;
    settled: boolean;
    settledAt: string | null;
  } = {
    threadId: "worker",
    projectId: "project",
    activeRunId: null,
    latestRunId: "shipped-run",
    pendingRequestCount: 0,
    settled: false,
    settledAt: null,
  };
  let pending: string[] = [],
    queue: { queuedRunId: string }[] = [],
    lose = false,
    settlements = 0;
  const t3 = new T3(store);
  store.set("connection", { environmentId: "env" });
  t.mock.method(t3, "call", async (name: T3ToolName) => {
    if (name === "t3_thread_read")
      return {
        thread: { ...thread },
        recentRuns: [{ runId: "shipped-run", status: "completed" }],
        items: [
          {
            itemId: "result",
            runId: "shipped-run",
            sourceThreadId: "worker",
            visibility: "local",
            createdBy: "agent",
            type: "assistant_message",
            text: `Shipped 0.5.1 ${release.commit}`,
          },
        ],
      };
    if (name === "t3_pending_request_list") return { requestIds: pending };
    if (name === "t3_queue_list") return { items: queue, nextCursor: null };
    if (name === "t3_thread_organize") {
      settlements++;
      thread.settled = true;
      thread.settledAt = "2026-10-19T12:00:00Z";
      if (lose) throw Error("Acknowledgement lost");
      return { sequence: 17 };
    }
    throw Error(name);
  });
  store.set("discovery", { projects: [{ id: "project" }] });
  const controls: {
    id: string;
    projectId: string;
    pinnedAt: string | null;
    autoSettleDisabledAt: string | null;
    settledOverride: ChatProjection["thread"]["settledOverride"];
    pendingRuntimeRequest: null;
    pendingBackgroundTasks: NonNullable<
      ChatProjection["providerThreads"][number]["pendingBackgroundTasks"]
    >;
    activeRunId: string | null;
    latestRunId: string;
  } = {
    id: "worker",
    projectId: "project",
    pinnedAt: null,
    autoSettleDisabledAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    activeRunId: null,
    latestRunId: "shipped-run",
  };
  const create = () => {
    const settlement = new ShipmentSettlement(store, t3);
    settlement.readControls = async () =>
      nativeProjection({
        thread: nativeThread("worker", controls),
        providerThreads: [
          nativeProviderThread("provider-thread", {
            pendingBackgroundTasks: controls.pendingBackgroundTasks,
          }),
        ],
      });
    return settlement;
  };
  return {
    store,
    release,
    thread,
    controls,
    t3,
    settlement: create(),
    create,
    count: () => settlements,
    pending: () => {
      pending = ["question"];
    },
    queue: () => {
      queue = [{ queuedRunId: "follow-up" }];
    },
    lose: () => {
      lose = true;
    },
  };
}

test("verified shipment settles once, records acknowledgement and preserves delivery", async (t) => {
  const f = fixture(t);
  assert.equal((await f.settlement.settle(f.release)).status, "settled");
  assert.deepEqual(f.store.get("shipment-settlement:release")?.acknowledgement, { sequence: 17 });
  await new ShipmentSettlement(f.store, f.t3).settle(f.release);
  assert.equal(f.count(), 1);
  assert.equal(f.store.get("release-events", [])[0].status, "shipped");
});

test("pending input, queued follow-up, newer active run, unfinished scope and failed delivery preserve their worker", async (t) => {
  for (const kind of ["pending", "queued", "new-run", "scope", "failed"])
    await t.test(kind, async (t) => {
      const f = fixture(t);
      if (kind === "pending") f.pending();
      if (kind === "queued") f.queue();
      if (kind === "new-run") {
        f.thread.latestRunId = "new-run";
        f.thread.activeRunId = "new-run";
      }
      if (kind === "scope")
        f.store.set("goal:owner", { parts: [{ id: "next", state: "running" }] });
      if (kind === "failed") Object.assign(f.release, { status: "failed" });
      assert.equal((await f.settlement.settle(f.release)).status, "deferred");
      assert.equal(f.count(), 0);
      assert.equal(f.thread.settled, false);
    });
});

test("an already settled cleanup acknowledgement does not invalidate the earlier shipment receipt", async (t) => {
  const f = fixture(t);
  f.store.put("work", { ...f.store.all("work")[0], status: "waiting_for_workers" });
  f.thread.settled = true;
  f.thread.latestRunId = "cleanup-ack";
  const call = f.t3.call.bind(f.t3);
  t.mock.method(f.t3, "call", async (name: string, input: unknown) => {
    const page = (await call(name as never, input as never)) as Record<string, unknown>;
    return name === "t3_thread_read"
      ? {
          ...page,
          recentRuns: [
            { runId: "shipped-run", ordinal: 2, status: "completed" },
            { runId: "cleanup-ack", ordinal: 3, status: "completed" },
          ],
        }
      : page;
  });
  const result = await f.settlement.settle(f.release);
  assert.equal(result.status, "settled");
  assert.equal(result.runId, "shipped-run");
  assert.equal(f.count(), 0, "native settlement is already acknowledged");
});

test("registered delivery verification recovers on startup without another worker turn", async (t) => {
  const f = fixture(t),
    source = f.store.get("release-source:release")!;
  f.store.set("shipment-closeouts", [
    {
      delivery: { ...f.release, status: "unverified" },
      source,
      registeredAt: new Date().toISOString(),
      error: "Readiness was stale",
    },
  ]);
  f.store.set("release-events", []);
  f.store.set("release-source:release", null);
  f.store.put("work", { ...f.store.all("work")[0], status: "waiting_for_workers" });
  let verified = 0;
  t.mock.method(
    f.settlement,
    "recordDelivery",
    async (
      store: Parameters<typeof f.settlement.recordDelivery>[0],
      _t3: unknown,
      input: unknown,
    ) => {
      assert.deepEqual(input, {
        workId: "owner",
        projectId: "project",
        threadId: "worker",
        runId: "shipped-run",
        itemId: "result",
        repository: "owner/repo",
        commit: f.release.commit,
        version: f.release.version,
        summary: f.release.summary,
        changes: f.release.changes,
        checks: f.release.checks,
      });
      verified++;
      store.set("release-events", [f.release]);
      store.set("release-source:release", source);
      return f.release;
    },
  );
  f.settlement.start();
  t.after(() => f.settlement.close());
  await f.settlement.flush();
  assert.equal(verified, 1);
  assert.equal(f.count(), 1);
  assert.equal(f.store.get("shipment-settlement:release")?.status, "settled");
  assert.equal(f.store.get("shipment-settlement-due:release")?.pending, false);
});

test("lost settlement acknowledgement recovers through native state without another mutation", async (t) => {
  const f = fixture(t);
  f.lose();
  assert.equal((await f.settlement.settle(f.release)).status, "unconfirmed");
  assert.equal(f.store.get("release-events", [])[0].status, "shipped");
  assert.equal((await new ShipmentSettlement(f.store, f.t3).settle(f.release)).status, "settled");
  assert.equal(f.count(), 1);
});

test("an unchanged delivery failure parks without a reconciliation loop or invented release", async (t) => {
  const f = fixture(t),
    source = f.store.get("release-source:release")!;
  f.store.set("shipment-closeouts", [
    {
      delivery: { ...f.release, status: "unverified" },
      source,
      registeredAt: new Date().toISOString(),
      error: "Stale readiness",
    },
  ]);
  f.store.set("release-events", []);
  f.store.set("release-source:release", null);
  let attempts = 0;
  t.mock.method(
    f.settlement,
    "recordDelivery",
    async (store: Parameters<typeof f.settlement.recordDelivery>[0]) => {
      assert.ok(++attempts < 4, "a saved error must not keep waking its own retry");
      store.set(
        "shipment-closeouts",
        store
          .get<Record<string, unknown>[]>("shipment-closeouts", [])
          .map((entry: Record<string, unknown>) => ({
            ...entry,
            error: "Verification unavailable",
          })),
      );
      throw new Error("Verification unavailable");
    },
  );
  f.settlement.start();
  t.after(() => f.settlement.close());
  await f.settlement.flush();
  assert.equal(attempts, 2);
  assert.deepEqual(f.store.get("release-events", []), []);
  assert.equal(f.store.get("shipment-closeouts", [])[0].error, "Verification unavailable");
  assert.equal(f.store.get("shipment-settlement-due:release")?.pending, false);
  assert.equal(f.count(), 1, "delivery failure must not prevent independently safe settlement");
  f.store.set("goal:owner", {});
  await f.settlement.flush();
  assert.equal(attempts, 3, "a later relevant event can retry the unresolved exact receipt");
});

test("native pins, explicit keep-active and background work preserve the thread", async (t) => {
  for (const patch of [
    { pinnedAt: "today" },
    { autoSettleDisabledAt: "today" },
    { settledOverride: "unsettled" },
    { settledOverride: "active" },
    { pendingBackgroundTasks: [{ taskId: "task", kind: "background_task" }] },
  ]) {
    const f = fixture(t);
    Object.assign(f.controls, patch);
    assert.equal((await f.settlement.settle(f.release)).status, "deferred");
    assert.equal(f.count(), 0);
  }
});

test("a deferred shipment settles on the exact assignment completion event without polling or another run", async (t) => {
  const f = fixture(t),
    work = f.store.all("work")[0];
  f.store.put("work", { ...work, status: "running" });
  f.settlement.start();
  t.after(() => f.settlement.close());
  await f.settlement.flush();
  assert.equal(f.store.get("shipment-settlement:release")?.status, "deferred");
  f.store.set("assessment-source:owner", { workId: "followup-control" });
  f.store.put("work", { ...work, status: "completed" });
  await f.settlement.flush();
  assert.equal(f.store.get("shipment-settlement:release")?.status, "settled");
  assert.equal(f.store.get("shipment-settlement:release")?.reason, null);
  assert.equal(f.count(), 1);
  const recovered = f.create();
  recovered.start();
  t.after(() => recovered.close());
  await recovered.flush();
  assert.equal(f.count(), 1);
});

test("a completion arriving during an in-flight deferral is not lost", async (t) => {
  const f = fixture(t),
    work = f.store.all("work")[0],
    service = f.settlement;
  f.store.put("work", { ...work, status: "running" });
  const original = service.perform.bind(service);
  const deferred: { resume?: () => void } = {};
  service.perform = async (release) => {
    const result = await original(release);
    if (result.status === "deferred" && !deferred.resume)
      await new Promise<void>((resolve) => {
        deferred.resume = resolve;
      });
    return result;
  };
  service.start();
  t.after(() => service.close());
  await new Promise<void>((resolve) => setImmediate(resolve));
  f.store.put("work", { ...work, status: "completed" });
  assert.ok(deferred.resume);
  deferred.resume();
  await service.flush();
  assert.equal(f.store.get("shipment-settlement:release")?.status, "settled");
  assert.equal(f.count(), 1);
});

test("rejected tracking does not prevent separately verified idle thread settlement", async (t) => {
  const f = fixture(t);
  const source = f.store.get("release-source:release")!;
  f.store.set("shipment-closeouts", [
    {
      delivery: { ...f.release, status: "unverified" },
      source: {
        environmentId: source.environmentId,
        threadId: source.threadId,
        runId: source.runId,
        itemId: source.itemId,
      },
      registeredAt: new Date().toISOString(),
      error: "Tracking unavailable",
    },
  ]);
  f.store.set("release-events", []);
  f.store.set("release-source:release", null);
  assert.equal((await f.settlement.reconcile("release"))[0].status, "settled");
  assert.equal(f.count(), 1);
  assert.deepEqual(f.store.get("release-events", []), []);
});

test("completing a task without releases reads no unrelated shipment thread", async (t) => {
  const f = fixture(t),
    calls: string[] = [];
  f.store.put("work", { ...f.store.all("work")[0], id: "local", status: "completed" });
  f.t3.call = (async (name: string) => {
    calls.push(name);
    throw Error(name);
  }) as typeof f.t3.call;
  assert.deepEqual(f.settlement.scheduleTask("local"), []);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await f.settlement.flush();
  assert.deepEqual(calls, []);
  assert.equal(f.store.get("shipment-settlement-due:release"), null);
  assert.equal(f.store.get("shipment-settlement:release"), null);
});

test("unrelated work writes do not queue a historic shipment", async (t) => {
  const f = fixture(t);
  f.store.put("work", { ...f.store.all("work")[0], status: "running" });
  f.settlement.start();
  t.after(() => f.settlement.close());
  await f.settlement.flush();
  const revision = f.store.get("shipment-settlement-due:release")?.revision;
  f.store.set("assessment-source:other", { workId: "other-control" });
  f.store.put("work", { ...f.store.all("work")[0], id: "other", status: "completed" });
  f.store.set("workers:other", []);
  await f.settlement.flush();
  assert.equal(f.store.get("shipment-settlement-due:release")?.revision, revision);
  assert.equal(f.count(), 0);
});

test("a task's completion settles its own release behind the caller and survives restart", async (t) => {
  const f = fixture(t),
    reads: string[] = [];
  const call = f.t3.call.bind(f.t3);
  f.t3.call = (async (name: string, input: never) => {
    reads.push(name);
    return call(name as never, input);
  }) as unknown as typeof f.t3.call;
  assert.deepEqual(f.settlement.scheduleTask("owner"), ["release"]);
  assert.deepEqual(reads, [], "scheduling makes no external call");
  assert.deepEqual(f.store.get("shipment-settlement-due:release"), { revision: 1, pending: true });
  f.settlement.close();
  const recovered = f.create();
  recovered.start();
  t.after(() => recovered.close());
  await recovered.flush();
  assert.equal(f.store.get("shipment-settlement:release")?.status, "settled");
  assert.equal(f.store.get("shipment-settlement-due:release")?.pending, false);
  assert.equal(f.count(), 1);
});

test("a contributing revision's completion is scoped to the shared task release", (t) => {
  const f = fixture(t);
  f.store.set("work-goal:revision", "owner");
  assert.deepEqual(f.settlement.scheduleTask("revision"), ["release"]);
  f.settlement.close();
});

test("irrelevant writes never walk release history", async (t) => {
  const f = fixture(t);
  f.settlement.start();
  t.after(() => f.settlement.close());
  await f.settlement.flush();
  let walks = 0;
  const subjects = f.settlement.subjects.bind(f.settlement);
  f.settlement.subjects = () => {
    walks++;
    return subjects();
  };
  f.store.set("worker-stream-cursor:worker" as never, { cursor: 1 } as never);
  f.store.set("shipment-settlement-due:other", { revision: 1, pending: false });
  f.store.set("preferences" as never, {} as never);
  f.store.set("workers:", [] as never);
  assert.equal(walks, 0);
  f.store.set("assessment-source:owner", { workId: "followup-control" });
  assert.equal(walks, 1);
  await f.settlement.flush();
});
