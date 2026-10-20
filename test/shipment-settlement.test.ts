import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  const release = {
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
  const thread = {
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
  const t3 = {
    connection: () => ({ environmentId: "env" }),
    call: async (name: string | undefined) => {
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
    },
  };
  store.set("discovery", { projects: [{ id: "project" }] });
  const controls = {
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
    settlement.readControls = async () => ({
      thread: controls,
      providerThreads: [{ pendingBackgroundTasks: controls.pendingBackgroundTasks }],
      subagents: [],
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
  assert.deepEqual(f.store.get("shipment-settlement:release").acknowledgement, { sequence: 17 });
  await new ShipmentSettlement(f.store, f.t3).settle(f.release);
  assert.equal(f.count(), 1);
  assert.equal(f.store.get("release-events")[0].status, "shipped");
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
      if (kind === "failed") f.release.status = "failed";
      assert.equal((await f.settlement.settle(f.release)).status, "deferred");
      assert.equal(f.count(), 0);
      assert.equal(f.thread.settled, false);
    });
});

test("lost settlement acknowledgement recovers through native state without another mutation", async (t) => {
  const f = fixture(t);
  f.lose();
  assert.equal((await f.settlement.settle(f.release)).status, "unconfirmed");
  assert.equal(f.store.get("release-events")[0].status, "shipped");
  assert.equal((await new ShipmentSettlement(f.store, f.t3).settle(f.release)).status, "settled");
  assert.equal(f.count(), 1);
});

test("native pins, explicit keep-active and background work preserve the thread", async (t) => {
  for (const patch of [
    { pinnedAt: "today" },
    { autoSettleDisabledAt: "today" },
    { settledOverride: "unsettled" },
    { settledOverride: "active" },
    { pendingBackgroundTasks: ["task"] },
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
  assert.equal(f.store.get("shipment-settlement:release").status, "deferred");
  f.store.set("assessment-source:owner", { workId: "followup-control" });
  f.store.put("work", { ...work, status: "completed" });
  await f.settlement.flush();
  assert.equal(f.store.get("shipment-settlement:release").status, "settled");
  assert.equal(f.store.get("shipment-settlement:release").reason, null);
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
  let resume: (value: unknown) => void;
  service.perform = async (release) => {
    const result = await original(release);
    if (result.status === "deferred" && !resume)
      await new Promise((resolve) => {
        resume = resolve;
      });
    return result;
  };
  service.start();
  t.after(() => service.close());
  await new Promise((resolve) => setImmediate(resolve));
  f.store.put("work", { ...work, status: "completed" });
  resume();
  await service.flush();
  assert.equal(f.store.get("shipment-settlement:release").status, "settled");
  assert.equal(f.count(), 1);
});
