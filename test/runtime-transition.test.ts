import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { Connections } from "../src/connections.ts";
import { RuntimeTransition, validateSelection } from "../src/runtime-transition.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-quiescence-"));
  const store = new Store(directory),
    roles = new Connections(store);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("connection", {
    endpoint: "http://127.0.0.1:3773",
    environmentId: "original",
    credentialId: "same-grant",
    token: "fixture",
    expiresAt: Date.now() + 60000,
  });
  const work = {
    id: "original-work",
    project_id: "project",
    coordinator_id: "coordinator",
    request: "Retain this accepted task",
    prompt: "",
    status: "waiting_for_workers",
    thread_id: "source",
    run_id: "source-run",
    message_id: "user-message",
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    created_at: "2026-10-20T00:00:00Z",
    updated_at: "2026-10-20T00:00:00Z",
  };
  store.put("work", work);
  store.set("work-worker-environment:original-work", "original");
  store.set("workers:original-work", [
    {
      environmentId: "original",
      projectId: "project",
      threadId: "worker",
      runId: "worker-run",
      status: "completed",
    },
  ]);
  const calls: string[] = [];
  let activeChild = false;
  t.mock.method(roles.worker, "call", async (name: string, input: { threadId?: string }) => {
    calls.push(name);
    if (name === "t3_thread_read")
      return {
        thread: {
          threadId: input.threadId,
          projectId: "project",
          latestRunId: `${input.threadId}-run`,
          activeRunId: null,
          status: "completed",
          pendingRequestCount: 0,
        },
        recentRuns: [
          {
            runId: `${input.threadId}-run`,
            status: "completed",
            completedAt: "2026-10-20T01:00:00Z",
          },
        ],
      };
    if (name === "t3_pending_request_list") return { requestIds: [] };
    if (name === "t3_thread_list")
      return {
        threads: activeChild
          ? [
              {
                threadId: "child",
                parentThreadId: "worker",
                activeRunId: "child-run",
                status: "running",
              },
            ]
          : [],
        nextCursor: null,
      };
    throw new Error(`Unexpected mutation or read: ${name}`);
  });
  const source = {
    coordinatorId: "coordinator",
    environmentId: "original",
    projectId: "project",
    threadId: "source",
  };
  return {
    store,
    roles,
    calls,
    work,
    source,
    inspector: new RuntimeTransition(store, roles),
    activeChild() {
      activeChild = true;
    },
  };
}

test("handoff snapshots retain exact original cursors and accepted workers using read-only native calls", async (t) => {
  const f = fixture(t);
  const snapshot = await f.inspector.quiescent({ from: [f.source] });
  assert.equal(snapshot.sources[0].latestRunId, "source-run");
  assert.equal(snapshot.cursors[0].messageId, "user-message");
  assert.equal(snapshot.cursors[0].runId, "source-run");
  assert.equal(snapshot.workers[0].runId, "worker-run");
  assert.equal(snapshot.workers[0].completedAt, "2026-10-20T01:00:00Z");
  assert.deepEqual({ ...f.store.all("work")[0] }, f.work);
  assert.ok(
    f.calls.every((name) =>
      ["t3_thread_read", "t3_pending_request_list", "t3_thread_list"].includes(name),
    ),
  );
  f.activeChild();
  await assert.rejects(f.inspector.quiescent({ from: [f.source] }), /active or waiting children/);
  await assert.rejects(
    f.inspector.quiescent({ from: [{ coordinatorId: "missing-source" }] }),
    /identity is incomplete/,
  );
});

test("coordinator selection keeps the exact environment, model and permission ceiling", (t) => {
  const f = fixture(t);
  t.mock.method(f.roles.worker, "catalog", () => ({
    environmentId: "original",
    runtimeMode: "approval-required",
    projects: [],
    providers: [
      {
        providerInstanceId: "configured",
        driverKind: "codex",
        canRunChildTask: true,
        models: [{ id: "exact-model", label: "Exact model", options: [] }],
      },
    ],
  }));
  const input = { providerId: "configured", modelId: "exact-model" };
  assert.equal(validateSelection(f.roles.worker, input).environmentId, "original");
  assert.throws(
    () => validateSelection(f.roles.worker, { ...input, environmentId: "different" }),
    /another environment/,
  );
  assert.throws(
    () => validateSelection(f.roles.worker, { ...input, runtimeMode: "full-access" }),
    /exceeds/,
  );
  assert.throws(
    () => validateSelection(f.roles.worker, { ...input, modelId: "substitute" }),
    /exact provider instance and model/,
  );
  assert.equal(f.calls.length, 0);
});
