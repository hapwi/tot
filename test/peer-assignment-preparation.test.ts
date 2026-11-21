import { requestProgress } from "../src/request-owner.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { PeerAssignments } from "../src/chat/peer-assignments.ts";
import {
  prepareDeveloperBrief,
  preparedBriefId,
  preparedBriefForId,
} from "../src/chat/developer-brief.ts";
import { HostAssignments } from "../src/host-assignments.ts";
import { TotHostLinks } from "../src/host-links.ts";
import { PAIRING_SCOPES } from "../src/pairing.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import {
  nativeMessage,
  nativeProjection,
  nativeRun,
  nativeThread,
} from "./fixtures/native-projection.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { FleetRequest } from "../src/shared/host-links.ts";

function fixture(t: test.TestContext) {
  const f = coordinatorFixture(t, T3ChatCoordinator),
    chat = f.coordinator;
  const peer = coordinatorFixture(t, T3ChatCoordinator);
  f.store.set("coordinator-backend", "tot-t3");
  f.store.set("chat-current-session", "session");
  f.store.set("pairing:instanceId", "primary-host");
  f.store.set("chat-session:session", {
    backend: "tot-t3",
    id: "session",
    epoch: "epoch",
    environmentId: "main-env",
    threadId: "thread",
    state: "idle",
    createdAt: "2026-11-09",
    updatedAt: "2026-11-09",
    selection: {
      providerId: "fixture-provider",
      providerTitle: "Fixture",
      modelId: "fixture-model",
      modelTitle: "Fixture",
      runtimeMode: "full-access",
    },
  } as ChatProviderSession);
  f.store.set("connection", { owner: "tot", environmentId: "main-env" });
  f.store.set("discovery", { environmentId: "main-env", projects: [] });
  f.store.set("environment-registry", {
    remotes: [
      { slot: "env-peer", enabled: false, label: "Peer", endpoint: "https://peer.tailnet.ts.net" },
    ],
  });
  f.store.set("connection:env-peer", { owner: "tot", environmentId: "peer-env" });
  f.store.set("discovery:env-peer", {
    environmentId: "peer-env",
    projects: [{ id: "project", workspaceRoot: "/remote/project" }],
  });
  f.store.set("chat-native-client-since", "2026-10-20T00:00:00Z");
  t.mock.method(chat, "recover", () => {});
  t.mock.method(chat, "refreshInstructions", async () => {});
  t.mock.method(chat.rpc, "runtime", () => ({ environmentId: "main-env" }));
  chat.synchronized = true;
  const run = nativeRun("run", "thread", "running", { userMessageId: "A" });
  chat.receiveRun(run);
  chat.adoptNativeMessage(
    nativeMessage("A", {
      role: "user",
      createdBy: "user",
      creationSource: "web",
      runId: "run",
      text: "Inspect this project on the peer.",
    }),
  );
  f.store.set("goal:A", {
    workId: "A",
    projectId: "project",
    title: "Inspect",
    summary: "Inspect",
    done: [],
    next: [],
    revisions: [],
    version: 0,
    createdAt: "2026-11-09",
  });
  let projection = nativeProjection({
    thread: nativeThread("thread", { runtimeMode: "full-access" }),
    runs: [run],
  });
  t.mock.method(chat.rpc, "request", async (method: string) => {
    assert.equal(method, "orchestration.getThreadProjection");
    return projection;
  });
  const prepare = () =>
    prepareDeveloperBrief(f.store, chat.work("A")!, {
      projectId: "project",
      environmentId: "peer-env",
      feedbackIds: ["A"],
      intendedBehavior: "Inspect without changing project files",
      context: "Use its registered peer checkout",
      acceptanceCriteria: ["Report findings"],
      readOnly: true,
    });
  const link = {
    id: "peer",
    instanceId: "peer-instance",
    environmentId: "peer-env",
    label: "Peer",
    endpoint: "https://peer.tailnet.ts.net",
    origin: "https://main.tailnet.ts.net",
    deviceId: "primary-device",
    accessToken: "private-peer-grant",
    scopes: PAIRING_SCOPES,
    expiresAt: null,
  };
  f.store.set("tot-host-links", [link]);
  let during = (_operation: string) => {},
    workspace = "/remote/project";
  const requests: FleetRequest[] = [];
  const assignments = new HostAssignments(peer.store);
  const links = new TotHostLinks(
    f.store,
    () => link.origin,
    async (url, init) => {
      assert.equal(String(url), `${link.endpoint}/api/fleet`);
      const request = JSON.parse(String(init?.body)) as FleetRequest;
      requests.push(request);
      let result: object;
      if (request.operation === "projects")
        result = {
          environmentId: "peer-env",
          projects: [{ id: "project", workspaceRoot: workspace }],
        };
      else {
        assert.equal(
          request.operation,
          "reserve_assignment",
          "no provider execution operation may be called",
        );
        result = {
          environmentId: "peer-env",
          execution: false,
          reservation: assignments.reserve(
            "primary-device",
            "peer-env",
            request.clientRequestId,
            request.assignment,
          ),
        };
      }
      during(request.operation);
      return Response.json(result, { headers: { "x-tot-instance": "peer-instance" } });
    },
  );
  return {
    ...f,
    chat,
    peer,
    link,
    requests,
    prepare,
    controller: new PeerAssignments(chat, links),
    input: (brief = prepare()) => ({ hostId: "peer", briefId: preparedBriefId(brief) }),
    binding: { workId: "A", sourceWorkId: "A", coordinatorRunId: "run" },
    during: (callback: typeof during) => {
      during = callback;
    },
    project: (next: string) => {
      workspace = next;
    },
    projection: (next: typeof projection) => {
      projection = next;
    },
  };
}

test("canonical peer preparation retains its real source/scope without starting a worker or replacing an owner", async (t) => {
  const f = fixture(t),
    input = f.input();
  const brief = preparedBriefForId(f.store, input.briefId);
  assert.ok(brief.scopeBasis);
  const first = await f.controller.prepare(f.binding, input);
  const retry = await f.controller.prepare(f.binding, input);
  assert.deepEqual(first, retry);
  assert.equal(first.state, "prepared");
  assert.equal(first.intent.taskId, "A");
  assert.equal(first.intent.taskRevision, 0);
  assert.deepEqual(first.intent.source, {
    hostId: "primary-host",
    environmentId: "main-env",
    sessionId: "session",
    epoch: "epoch",
    workId: "A",
    runId: "run",
  });
  assert.match(first.intent.scopeBasis!, /^[a-f0-9]{64}$/);
  assert.deepEqual(f.store.get("workers:A", []), []);
  assert.equal(f.peer.store.all("work").length, 0);
  assert.ok(brief.message.includes("Inspect without changing project files"));
  assert.equal(
    JSON.stringify(f.requests).includes("Inspect without changing project files"),
    false,
    "preparation transfers identity, not the worker prompt",
  );
});

test("bookkeeping goal progress does not invalidate accepted task scope", async (t) => {
  const f = fixture(t),
    input = f.input();
  f.during((operation) => {
    if (operation === "reserve_assignment")
      f.store.set("goal:A", { ...requestProgress(f.store, "A"), version: 1, summary: "Progress changed" });
  });
  assert.equal((await f.controller.prepare(f.binding, input)).state, "prepared");
  assert.equal(requestProgress(f.store, "A")?.version, 1);
});

test("changed accepted scope needs a fresh brief, while legacy brief IDs remain readable locally", async (t) => {
  const f = fixture(t),
    brief = f.prepare(),
    input = f.input(brief);
  const legacy = { ...brief };
  delete legacy.scopeBasis;
  f.store.set(`developer-brief:ref:${input.briefId}`, legacy);
  assert.equal(preparedBriefForId(f.store, input.briefId).scopeBasis, undefined);
  assert.equal(preparedBriefForId(f.store, input.briefId).message, legacy.message);
  assert.equal(preparedBriefId(legacy), input.briefId);
  await assert.rejects(f.controller.prepare(f.binding, input), /no scope stamp/);
  f.prepare();
  f.store.put("work", { ...f.chat.work("A")!, request: "A new accepted scope" });
  await assert.rejects(f.controller.prepare(f.binding, input), /scope changed/);
  assert.equal(f.requests.length, 0);
  const fresh = f.input();
  assert.equal((await f.controller.prepare(f.binding, fresh)).state, "prepared");
});

test("a source stop during peer reservation never marks preparation ready", async (t) => {
  const f = fixture(t),
    input = f.input();
  f.during((operation) => {
    if (operation === "reserve_assignment") f.store.set("stop:A", { requestedAt: "now" });
  });
  await assert.rejects(f.controller.prepare(f.binding, input), /source is no longer|stopped/);
  const rows = f.store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'peer-assignment:*'")
    .all();
  assert.equal(rows.length, 1);
  assert.equal(JSON.parse(String(rows[0]!.value)).state, "preparing");
  assert.deepEqual(f.store.get("workers:A", []), []);
});

test("peer checkout mismatch and report-only sources cannot reserve a task", async (t) => {
  const f = fixture(t),
    input = f.input();
  f.project("/another/checkout");
  await assert.rejects(f.controller.prepare(f.binding, input), /registered checkout differs/);
  assert.deepEqual(
    f.requests.map((row) => row.operation),
    ["projects"],
  );
  f.store.set("report-only:A", true);
  await assert.rejects(f.controller.prepare(f.binding, input), /report-only/);
  assert.equal(f.requests.length, 1);
});

test("fresh native Plan mode is checked after a reservation returns", async (t) => {
  const f = fixture(t),
    input = f.input();
  f.during((operation) => {
    if (operation === "reserve_assignment")
      f.projection(
        nativeProjection({
          thread: nativeThread("thread", { runtimeMode: "full-access", interactionMode: "plan" }),
          runs: [nativeRun("run", "thread", "running", { userMessageId: "A" })],
        }),
      );
  });
  await assert.rejects(f.controller.prepare(f.binding, input), /outside Plan mode/);
  const rows = f.store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'peer-assignment:*'")
    .all();
  assert.equal(JSON.parse(String(rows[0]!.value)).state, "preparing");
});

test("an owner accepted during preflight prevents a second peer preparation", async (t) => {
  const f = fixture(t),
    input = f.input();
  f.during((operation) => {
    if (operation === "projects")
      f.store.set("workers:A", [
        {
          environmentId: "peer-env",
          threadId: "existing-worker",
          runId: "existing-run",
          status: "running",
        },
      ]);
  });
  await assert.rejects(f.controller.prepare(f.binding, input), /canonical task.*changed/);
  assert.deepEqual(
    f.requests.map((row) => row.operation),
    ["projects"],
  );
  assert.equal(f.store.get("workers:A")?.[0].threadId, "existing-worker");
});

test("a replaced source epoch during reservation cannot become prepared", async (t) => {
  const f = fixture(t),
    input = f.input();
  f.during((operation) => {
    if (operation === "reserve_assignment")
      f.chat.saveSession({ ...f.chat.requireSession(), epoch: "replacement" });
  });
  await assert.rejects(f.controller.prepare(f.binding, input), /source is no longer/);
  const rows = f.store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'peer-assignment:*'")
    .all();
  assert.equal(JSON.parse(String(rows[0]!.value)).state, "preparing");
});

test("a replaced current coordinator cannot reuse the former session even if its stored run still looks live", async (t) => {
  const f = fixture(t),
    input = f.input();
  f.during((operation) => {
    if (operation === "reserve_assignment") {
      f.chat.saveSession({ ...f.chat.requireSession(), id: "replacement", epoch: "new-epoch" });
      f.store.set("chat-current-session", "replacement");
    }
  });
  await assert.rejects(f.controller.prepare(f.binding, input), /former coordinator owner/);
  assert.equal(f.chat.session("session")?.state, "running");
  assert.equal(f.chat.session()?.id, "replacement");
});
