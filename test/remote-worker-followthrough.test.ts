import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { Connections } from "../src/connections.ts";
import { WorkArea } from "../src/work-area.ts";
import { syncPullRequests } from "../src/pull-requests.ts";
import { recordRelease, releaseEvents } from "../src/releases.ts";
import { TaskLifecycle } from "../src/task-lifecycle.ts";
import { ShipmentSettlement } from "../src/shipment-settlement.ts";
import { workerEnvironmentIds } from "../src/shipment-closeout.ts";
import type { T3 } from "../src/t3.ts";

const connection = (environmentId: string, endpoint: string) => ({
  endpoint,
  token: "secret-token",
  expiresAt: Date.now() + 3600_000,
  credentialId: `credential-${environmentId}`,
  environmentId,
  label: environmentId,
});
const at = "2026-10-20T00:00:00Z";

// One Tot conversation whose only enabled worker is a remote computer, with local work turned off.
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-remote-followthrough-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("connection", connection("local-env", "http://127.0.0.1:3773"));
  store.set("discovery", {
    environmentId: "local-env",
    providers: [],
    projects: [{ id: "p-local", title: "Local", workspaceRoot: "/home/me/app" }],
    checkedAt: at,
  } as never);
  const roles = new Connections(store);
  const { slot } = roles.addEnvironment({ endpoint: "https://mac.tail.ts.net", label: "Mac" });
  store.set(`connection:${slot}` as never, connection("remote-env", "https://mac.tail.ts.net"));
  store.set(
    `discovery:${slot}` as never,
    {
      environmentId: "remote-env",
      providers: [{ providerInstanceId: "codex", driverKind: "codex", models: [] }],
      projects: [{ id: "p-remote", title: "Remote", workspaceRoot: "/Users/me/app" }],
      checkedAt: at,
    } as never,
  );
  roles.setLocalEnabled(false);
  const remote = roles.remotes.get(slot)!;
  const calls: { client: "primary" | "remote"; name: string }[] = [];
  const answer =
    (
      client: "primary" | "remote",
      respond: (name: string, args: Record<string, unknown>) => unknown,
    ) =>
    async (name: string, args: Record<string, unknown>) => {
      calls.push({ client, name });
      return respond(name, args);
    };
  store.put("work", {
    id: "remote-work",
    project_id: "p-remote",
    coordinator_id: "tot",
    request: "Work on the Mac",
    prompt: "",
    status: "completed",
    thread_id: null,
    run_id: "chat-run",
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    created_at: at,
    updated_at: at,
  } as never);
  store.set("work-worker-environment:remote-work", "remote-env");
  store.set("workers:remote-work", [
    {
      environmentId: "remote-env",
      threadId: "remote-thread",
      runId: "remote-run",
      projectId: "p-remote",
      status: "completed",
    },
  ]);
  return { store, roles, remote, calls, answer, primary: roles.worker as T3 };
}

test("a remote assignment opens in the work area while its files and Git stay unavailable", async (t) => {
  const f = fixture(t);
  const area = new WorkArea(f.store, f.primary, "http://127.0.0.1:4317");
  assert.deepEqual(await area.target({ kind: "assignment", workId: "remote-work" }), {
    kind: "assignment",
    workId: "remote-work",
  });
  for (const kind of ["project", "file", "changelog"])
    await assert.rejects(
      area.target({ kind, projectId: "p-remote", view: "files", path: "a.ts" }),
      /on another computer.*not available/,
    );
  t.mock.method(
    f.remote,
    "call",
    f.answer("remote", () => ({
      thread: {
        threadId: "remote-thread",
        projectId: "p-remote",
        title: "Remote task",
        status: "completed",
        latestRunId: "remote-run",
        providerInstanceId: "codex",
        model: "m",
        updatedAt: at,
        parentThreadId: null,
      },
      recentRuns: [{ runId: "remote-run" }],
    })) as never,
  );
  const worker = await area.target({
    kind: "worker",
    threadId: "remote-thread",
    environmentId: "remote-env",
  });
  assert.equal(worker.kind === "worker" && worker.agent.ownedByTot, true);
  assert.deepEqual(
    f.calls.map((call) => call.client),
    ["remote"],
  );
  await assert.rejects(
    area.target({ kind: "worker", threadId: "remote-thread", environmentId: "unknown" }),
    /another or unverified/,
  );
});

test("remote pull requests are read through the worker's own connection", async (t) => {
  const f = fixture(t);
  t.mock.method(
    f.primary,
    "call",
    f.answer("primary", () =>
      assert.fail("The primary T3 must not read a remote thread."),
    ) as never,
  );
  t.mock.method(
    f.remote,
    "call",
    f.answer("remote", () => ({
      pullRequests: [
        {
          host: "git.example.com",
          repository: "me/app",
          number: 4,
          url: "https://git.example.com/me/app/pull/4",
        },
      ],
    })) as never,
  );
  const work = f.store.all("work")[0];
  await syncPullRequests(f.store, f.primary, work);
  const [card] = f.store.get("pull-request-cards", []);
  assert.equal(card.linkedEnvironmentId, "remote-env");
  assert.equal(card.linkedThreadId, "remote-thread");
  assert.deepEqual(
    f.calls.map((call) => call.client),
    ["remote"],
  );
});

test("a remote shipment is refused before any closeout obligation is registered", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    recordRelease(f.store, f.primary, {
      workId: "remote-work",
      threadId: "remote-thread",
      runId: "remote-run",
      itemId: "item",
      projectId: "p-remote",
      repository: "me/app",
      commit: "a".repeat(40),
      version: "1.0.0",
      summary: "Shipped",
      changes: ["Change"],
      checks: ["Check"],
    } as never),
    /another computer/,
  );
  assert.deepEqual(f.store.get("shipment-closeouts", []), []);
  assert.equal(f.calls.length, 0);
});

test("releases from every connected computer are listed with their own catalogs", (t) => {
  const f = fixture(t);
  f.store.set("release-events", [
    { id: "release-remote", workId: "remote-work", projectId: "p-remote", status: "shipped" },
  ] as never);
  f.store.set("release-source:release-remote", {
    environmentId: "remote-env",
    threadId: "remote-thread",
    runId: "remote-run",
    itemId: "item",
    verifiedAt: at,
    verification: "github_default_branch_and_package_version",
  });
  assert.deepEqual(workerEnvironmentIds(f.primary), ["local-env", "remote-env"]);
  assert.equal(releaseEvents(f.store, "local-env").length, 0);
  assert.equal(releaseEvents(f.store, workerEnvironmentIds(f.primary)).length, 1);
});

test("task lifecycle verifies a remote worker through its own connection with local work off", async (t) => {
  const f = fixture(t);
  t.mock.method(
    f.primary,
    "call",
    f.answer("primary", () =>
      assert.fail("The primary T3 must not read a remote thread."),
    ) as never,
  );
  t.mock.method(
    f.remote,
    "call",
    f.answer("remote", (name) =>
      name === "t3_pending_request_list"
        ? { requestIds: [] }
        : name === "t3_queue_list"
          ? { items: [], nextCursor: null }
          : {
              thread: {
                threadId: "remote-thread",
                projectId: "p-remote",
                latestRunId: "remote-run",
                activeRunId: null,
                pendingRequestCount: 0,
              },
              recentRuns: [{ runId: "remote-run", status: "completed" }],
              items: [],
            },
    ) as never,
  );
  const service = new TaskLifecycle(f.store, f.primary);
  t.after(() => service.close());
  assert.deepEqual(await service.verify("remote-work"), []);
  assert.ok(f.calls.length > 0 && f.calls.every((call) => call.client === "remote"));
  f.store.set("workers:remote-work", [
    {
      environmentId: "unconnected-env",
      threadId: "remote-thread",
      runId: "remote-run",
      projectId: "p-remote",
      status: "completed",
    },
  ]);
  await assert.rejects(service.verify("remote-work"), /environment changed/);
});

test("shipment settlement reads and settles a remote thread through its computer", async (t) => {
  const f = fixture(t);
  const commit = "b".repeat(40);
  f.store.set("release-events", [
    {
      id: "release-remote",
      workId: "remote-work",
      projectId: "p-remote",
      status: "shipped",
      version: "1.0.0",
      commit,
    },
  ] as never);
  f.store.set("release-source:release-remote", {
    environmentId: "remote-env",
    threadId: "remote-thread",
    runId: "remote-run",
    itemId: "item",
    verifiedAt: at,
    verification: "github_default_branch_and_package_version",
  });
  let settled = false;
  t.mock.method(
    f.primary,
    "call",
    f.answer("primary", () =>
      assert.fail("The primary T3 must not settle a remote thread."),
    ) as never,
  );
  t.mock.method(
    f.remote,
    "call",
    f.answer("remote", (name) => {
      if (name === "t3_pending_request_list") return { requestIds: [] };
      if (name === "t3_queue_list") return { items: [], nextCursor: null };
      if (name === "t3_thread_organize") {
        settled = true;
        return { sequence: 1 };
      }
      return {
        thread: {
          threadId: "remote-thread",
          projectId: "p-remote",
          latestRunId: "remote-run",
          activeRunId: null,
          pendingRequestCount: 0,
          settled,
          settledAt: settled ? at : undefined,
        },
        recentRuns: [{ runId: "remote-run", status: "completed" }],
        items: [
          {
            itemId: "item",
            runId: "remote-run",
            type: "assistant_message",
            createdBy: "agent",
            sourceThreadId: "remote-thread",
            visibility: "local",
            text: `Shipped 1.0.0 at ${commit}`,
          },
        ],
      };
    }) as never,
  );
  const settlement = new ShipmentSettlement(f.store, f.primary);
  const environments: (string | undefined)[] = [];
  settlement.readControls = async (threadId, environmentId) => {
    environments.push(environmentId);
    return {
      thread: { id: threadId, projectId: "p-remote" },
      providerThreads: [],
      subagents: [],
    } as never;
  };
  const [record] = await settlement.reconcile();
  assert.equal(record.status, "settled");
  assert.deepEqual(environments, ["remote-env"]);
  assert.ok(f.calls.length > 0 && f.calls.every((call) => call.client === "remote"));
});
