import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { TotHostLinks } from "../src/host-links.ts";
import { TotHostFleet } from "../src/host-fleet.ts";
import { Pairing, PAIRING_SCOPES } from "../src/pairing.ts";
import { pairingLink } from "../src/desktop-support/pairing-link.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { nativeThread, nativeProjection } from "./fixtures/native-projection.ts";
import type { WatchedThread } from "../src/chat/thread-watches.ts";
import type { FleetRequest } from "../src/shared/host-links.ts";
import { callHostTool } from "../src/chat/host-tools.ts";
import { serveHostWatch } from "../src/host-watch-stream.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import type { ChatMethods } from "../src/shared/chat-contracts.ts";
import type { FleetWatchEvent } from "../src/shared/host-links.ts";

const origin = "https://main.tailnet.ts.net";
const endpoint = "https://peer.tailnet.ts.net";
function fixture(t: test.TestContext) {
  const fixture = coordinatorFixture(t, T3ChatCoordinator);
  const chat = fixture.coordinator;
  fixture.store.set("connection", {
    owner: "tot",
    environmentId: "peer-environment",
    endpoint: "http://127.0.0.1:1",
    token: "fixture",
    credentialId: "fixture",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
  t.mock.method(chat.rpc, "runtime", () => ({
    environmentId: "peer-environment",
    workspace: "/private",
  }));
  t.mock.method(chat.rpc, "shellSnapshot", async () => ({
    schemaVersion: 1,
    snapshotSequence: 10,
    projects: [
      { id: "project", title: "Project", workspaceRoot: "/project" },
      { id: "private", title: "Private", workspaceRoot: "/private" },
    ],
    threads: [shell("thread", "project"), shell("coordinator", "private")],
    archivedThreads: [],
  }));
  const fleet = new TotHostFleet(chat);
  return { ...fixture, fleet, chat };
}
function shell(id: string, projectId: string): WatchedThread {
  return {
    ...nativeThread(id, { projectId, runtimeMode: "full-access" }),
    latestRunId: "run",
    activeRunId: null,
    status: "completed",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    settledOverride: null,
    settledAt: null,
  };
}
async function peer(t: test.TestContext, access = "control") {
  const { store, fleet, chat } = fixture(t);
  const pairing = new Pairing(store, { endpoint, localOrigins: new Set() });
  pairing.requireRemoteDevices = true;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", endpoint);
      const grant = await pairing.guard(req, res, url);
      if (!grant) return;
      if (url.pathname === "/api/fleet/events") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const subscription = serveHostWatch(
          chat,
          url.searchParams.get("environmentId")!,
          url.searchParams.has("afterSequence")
            ? Number(url.searchParams.get("afterSequence"))
            : undefined,
          (event) => {
            if (res.writableLength > 1_000_000) res.end();
            else res.write(`data: ${JSON.stringify(event)}\n\n`);
          },
          () => res.end(),
          () => {
            if (
              !pairing.active(
                pairing.devices().find((device) => device.deviceId === grant.device?.deviceId),
              )
            )
              throw new Error("Revoked watch grant");
          },
        );
        res.once("close", () => subscription.close());
        pairing.stream(grant.device, res);
        return;
      }
      let result: unknown;
      if (req.method === "GET" && url.pathname === "/api/fleet") result = fleet.descriptor();
      else {
        let body = "";
        for await (const bytes of req) body += bytes;
        result = await fleet.invoke(
          JSON.parse(body),
          grant.device?.deviceId ?? "host",
          Boolean(
            grant.device && PAIRING_SCOPES.every((scope) => grant.device!.scopes.includes(scope)),
          ),
          () => {
            if (
              !pairing.active(
                pairing.devices().find((device) => device.deviceId === grant.device?.deviceId),
              )
            )
              throw new Error("Revoked grant");
          },
        );
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead((error as { status?: number }).status ?? 400, {
        "content-type": "application/json",
      });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : "Request failed" }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
        pairing.close();
      }),
  );
  const port = (server.address() as AddressInfo).port;
  const fetchImpl: typeof fetch = (input, init) => {
    const target = new URL(String(input));
    assert.equal(target.origin, endpoint);
    return fetch(`http://127.0.0.1:${port}${target.pathname}${target.search}`, {
      ...init,
      headers: { ...init?.headers, Host: target.host },
    });
  };
  const primary = coordinatorFixture(t, T3ChatCoordinator);
  const links = new TotHostLinks(primary.store, () => origin, fetchImpl);
  const invitation = pairingLink(pairing.approve({ origin, label: "Peer host", access }));
  await links.connect(invitation);
  return { links, pairing, chat, fleet, invitation };
}

test("host updates verify the selected instance and require a control grant to install", async t => {
  const { links } = await peer(t);
  const { id, instanceId } = links.view().hosts[0]!;
  const requests: string[] = [];
  let identity = instanceId;
  t.mock.method(links, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, endpoint + "/api/host-app-update");
    requests.push(init.method!);
    return Response.json({instanceId, backendVersion: "0.82.0"}, {headers: {"x-tot-instance": identity}});
  });
  assert.equal((await links.hostUpdate(id)).backendVersion, "0.82.0");
  await assert.rejects(links.hostUpdate(id, {instanceId: "another", version: "0.83.0"}), /permissions/);
  await links.hostUpdate(id, {instanceId, version: "0.83.0"});
  identity = "another";
  await assert.rejects(links.hostUpdate(id), /verify/);
  assert.deepEqual(requests, ["GET", "POST", "GET"]);
  identity = instanceId;
  let statusReads = 0;
  t.mock.method(links, "fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "POST") throw new TypeError("connection reset");
    if (++statusReads === 1) return new Response(null, { status: 503 });
    return Response.json({ instanceId, backendVersion: "0.82.0", request: { version: "0.83.0", phase: "installing" } },
      { headers: { "x-tot-instance": identity } });
  });
  assert.deepEqual((await links.hostUpdate(id, { instanceId, version: "0.83.0" })).request,
    { version: "0.83.0", phase: "installing" });
  const reader = (await peer(t, "read")).links;
  const read = reader.view().hosts[0]!;
  await assert.rejects(reader.hostUpdate(read.id, {instanceId: read.instanceId, version: "0.83.0"}), /permissions/);
});

test("linked Latest only reconnects to the exact requested snapshot", async (t) => {
  const { links } = await peer(t);
  const { id, instanceId } = links.view().hosts[0]!;
  const snapshot = { version: "2.30.2", sourceCommit: "a".repeat(40), sequence: 2111 };
  const another = { ...snapshot, sourceCommit: "b".repeat(40), sequence: 2112 };
  let observed = another;
  t.mock.method(links, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, endpoint + "/api/host-app-update");
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body));
      assert.deepEqual(body.snapshot, snapshot);
      assert.equal(body.instanceId, instanceId);
      throw new TypeError("connection reset");
    }
    return Response.json({
      instanceId, backendVersion: snapshot.version, request: {
        version: observed.version, sourceCommit: observed.sourceCommit,
        snapshotSequence: observed.sequence, phase: "installing",
      },
    }, { headers: { "x-tot-instance": instanceId } });
  });
  await assert.rejects(links.hostUpdate(id, { instanceId, version: snapshot.version, snapshot }), /connection reset/);
  observed = snapshot;
  const response = await links.hostUpdate(id, { instanceId, version: snapshot.version, snapshot });
  assert.deepEqual(response.request, {
    version: snapshot.version, sourceCommit: snapshot.sourceCommit,
    snapshotSequence: snapshot.sequence, phase: "installing",
  });
});

test("preparing a linked host never falls back to the legacy install route", async (t) => {
  const { links } = await peer(t);
  const { id, instanceId } = links.view().hosts[0]!;
  const writes: string[] = [];
  t.mock.method(links, "fetch", async (url: string, init: RequestInit) => {
    writes.push(url);
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(String(init.body)), {
      action: "prepare", version: "1.15.0", instanceId,
    });
    return Response.json({ error: "Not found" }, {
      status: 404, headers: { "x-tot-instance": instanceId },
    });
  });
  await assert.rejects(links.hostUpdate(id, { action: "prepare", version: "1.15.0", instanceId }), /compatible Tot update/);
  await assert.rejects(links.hostUpdate(id, { action: "cancel", version: "1.15.0", instanceId: "different", requestId: "receipt" }), /permissions/);
  assert.deepEqual(writes, [endpoint + "/api/host-app-update-stage"]);
});

test("Tot hosts pair through the supported grant flow, keep credentials off views, and exclude private threads", async (t) => {
  const { links, pairing } = await peer(t);
  const host = links.view().hosts[0]!;
  assert.equal(host.control, true);
  assert.equal(host.environmentId, "peer-environment");
  assert.ok(!JSON.stringify(links.view()).includes(links.require(host.id).accessToken));
  await assert.rejects(
    links.call(host.id, { operation: "projects", projectId: "private" }),
    /registered project/,
  );
  assert.equal(pairing.devices()[0]?.origin, origin);
  assert.equal(
    (await links.call(host.id, { operation: "projects" })).projects instanceof Array,
    true,
  );
  const result = await links.call(host.id, { operation: "threads" });
  assert.deepEqual(
    (result.threads as { threadId: string }[]).map((thread) => thread.threadId),
    ["thread"],
  );
  await assert.rejects(links.call(host.id, { operation: "thread", threadId: "coordinator" }));
  await assert.rejects(
    links.call(host.id, { operation: "threads", environmentId: "different" }),
    /does not belong/,
  );
});

test("paired hosts reserve durable assignment identities without launching or exposing private projects", async (t) => {
  const { links, chat, fleet } = await peer(t);
  t.mock.method(chat, "command", async () => {
    assert.fail("reserving must not dispatch a native command");
  });
  t.mock.method(chat.worker, "call", async () => {
    assert.fail("reserving must not launch or call a provider tool");
  });
  const host = links.view().hosts[0]!;
  const assignment = {
    taskId: "canonical-task",
    taskRevision: 4,
    projectId: "project",
    source: {
      hostId: "main-host",
      environmentId: "main-env",
      sessionId: "main-session",
      epoch: "main-epoch",
      workId: "accepted-input",
      runId: "coordinator-run",
    },
  };
  const [first, retry] = await Promise.all([
    links.reserveAssignment(host.id, "assignment-request", assignment, () => {}),
    links.reserveAssignment(host.id, "assignment-request", assignment, () => {}),
  ]);
  assert.deepEqual(first, retry);
  assert.equal(first.state, "reserved");
  assert.equal(first.threadId, `tot-worker:${first.id}`);
  assert.equal("runId" in first, false);
  const read = await links.call(host.id, {
    operation: "assignment_reservation",
    clientRequestId: "assignment-request",
  });
  assert.deepEqual(read.reservation, first);
  assert.equal(read.execution, false);
  assert.equal(fleet.descriptor().execution, false);
  await assert.rejects(
    links.reserveAssignment(
      host.id,
      "assignment-request",
      { ...assignment, taskRevision: 5 },
      () => {},
    ),
    /different operation/,
  );
  await assert.rejects(
    links.reserveAssignment(host.id, "private", { ...assignment, projectId: "private" }, () => {}),
    /registered project/,
  );
  await assert.rejects(
    fleet.invoke(
      {
        operation: "reserve_assignment",
        environmentId: host.environmentId,
        assignment,
        clientRequestId: "read-only",
      },
      "read-actor",
      false,
    ),
    /reading only/,
  );
  chat.hostLinks = links;
  chat.hostFleet = fleet;
  await assert.rejects(
    callHostTool(chat, "tot_host_thread", {
      hostId: host.id,
      operation: "reserve_assignment",
      assignment,
      clientRequestId: "bypass",
    }),
    /canonical task tools/,
  );
  const snapshot = await chat.rpc.shellSnapshot();
  t.mock.method(chat.rpc, "shellSnapshot", async () => ({
    ...snapshot,
    projects: snapshot.projects.filter((project) => project.id !== "project"),
  }));
  await assert.rejects(
    links.reserveAssignment(host.id, "assignment-request", assignment, () => {}),
    /registered project/,
  );
  await assert.rejects(
    links.call(host.id, {
      operation: "assignment_reservation",
      clientRequestId: "assignment-request",
    }),
    /no longer visible/,
  );
});

test("reservation replies cannot rebind the primary task identity or export additional peer fields", async (t) => {
  const { links } = await peer(t);
  const host = links.view().hosts[0]!;
  const assignment = {
    taskId: "canonical-task",
    taskRevision: 1,
    scopeBasis: "b".repeat(64),
    projectId: "project",
    source: {
      hostId: "main",
      environmentId: "main-env",
      sessionId: "session",
      epoch: "epoch",
      workId: "input",
      runId: "run",
    },
  };
  let wrongTask = true,
    wrongScope = true;
  const altered = new TotHostLinks(
    links.store,
    () => origin,
    async (input, init) => {
      const response = await links.fetch(input, init);
      if (!String(input).endsWith("/api/fleet") || init?.method !== "POST") return response;
      const body = (await response.json()) as {
        reservation?: { taskId: string; scopeBasis?: string; extra?: string };
      };
      assert.ok(body.reservation);
      body.reservation.extra = "peer-private-config-must-not-propagate";
      if (wrongTask) body.reservation.taskId = "another-task";
      if (wrongScope) body.reservation.scopeBasis = "c".repeat(64);
      return Response.json(body, { status: response.status, headers: response.headers });
    },
  );
  await assert.rejects(
    altered.reserveAssignment(host.id, "request", assignment, () => {}),
    /reservation changed identity/,
  );
  wrongTask = false;
  await assert.rejects(
    altered.reserveAssignment(host.id, "request", assignment, () => {}),
    /reservation changed identity/,
  );
  wrongScope = false;
  const reservation = await altered.reserveAssignment(host.id, "request", assignment, () => {});
  assert.equal("extra" in reservation, false);
  assert.equal(reservation.taskId, assignment.taskId);
});

test("read-only peer watches authenticate, filter private activity, and close on grant revocation", async (t) => {
  type ShellEvent = ChatMethods["orchestration.subscribeShell"]["event"];
  const handlers: ((event: ShellEvent) => void)[] = [];
  t.mock.method(
    T3ChatClient.prototype,
    "request",
    async (_name: string, _input: unknown, options?: Parameters<T3ChatClient["request"]>[2]) => {
      handlers.push(options!.onItem!);
      return new Promise(() => {});
    },
  );
  const { links, pairing } = await peer(t, "read");
  const id = links.records()[0]!.id;
  const baseline = await links.watchSnapshot(id);
  assert.deepEqual(
    baseline.threads.map((thread) => thread.id),
    ["thread"],
  );
  assert.equal(baseline.snapshotSequence, 10);
  const frames: FleetWatchEvent[] = [];
  let ready!: () => void, changed!: () => void, ended!: () => void;
  const initial = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const update = new Promise<void>((resolve) => {
    changed = resolve;
  });
  const disconnected = new Promise<void>((resolve) => {
    ended = resolve;
  });
  const subscription = links.subscribe(
    id,
    baseline.snapshotSequence,
    (event) => {
      frames.push(event);
      if (event.kind === "snapshot-end") ready();
      if (event.kind === "thread") changed();
    },
    () => ended(),
  );
  t.after(() => subscription.close());
  await initial;
  handlers.at(-1)!({
    kind: "thread.updated",
    sequence: 11,
    location: "active",
    thread: shell("coordinator", "private"),
  });
  handlers.at(-1)!({
    kind: "thread.updated",
    sequence: 12,
    location: "active",
    thread: { ...shell("thread", "project"), status: "failed", lastError: "Worker failed" },
  });
  await update;
  assert.ok(!JSON.stringify(frames).includes("coordinator"));
  assert.ok(frames.some((frame) => frame.kind === "cursor" && frame.sequence === 11));
  assert.ok(
    frames.some((frame) => frame.kind === "thread" && frame.thread.lastError === "Worker failed"),
  );
  pairing.revoke(pairing.devices()[0]!.deviceId);
  await disconnected;
  await assert.rejects(links.watchSnapshot(id), /revoked or expired/);
});

test("read-only host links cannot mutate and revoked grants fail without fallback", async (t) => {
  const { links, pairing } = await peer(t, "read");
  const host = links.view().hosts[0]!;
  await assert.rejects(
    links.call(host.id, {
      operation: "organize",
      action: "pin",
      threadId: "thread",
      clientRequestId: "pin",
    }),
    /read-only/,
  );
  pairing.revoke(pairing.devices()[0]!.deviceId);
  await assert.rejects(links.call(host.id, { operation: "threads" }), /grant expired, was revoked/);
  assert.equal(links.records().length, 1, "failure retains the exact host reference");
});

test("large peer snapshots flush bounded chunks before the slow-client budget is exceeded", async (t) => {
  t.mock.method(T3ChatClient.prototype, "request", () => new Promise(() => {}));
  const { links, chat } = await peer(t, "read");
  const baseline = await chat.rpc.shellSnapshot();
  const threads = Array.from({ length: 1200 }, (_, index) => ({
    ...shell(`thread-${index}`, "project"),
    latestVisibleMessage: {
      id: `reply-${index}`,
      role: "assistant" as const,
      text: "x".repeat(1000),
      updatedAt: "2026-11-09T00:00:00Z",
    },
  }));
  t.mock.method(chat.rpc, "shellSnapshot", async () => ({ ...baseline, threads }));
  const snapshot = await links.watchSnapshot(links.records()[0]!.id);
  assert.equal(snapshot.threads.length, 1200);
  assert.equal(snapshot.threads.at(-1)?.id, "thread-1199");
});

test("removing a host revokes its grant on the peer", async (t) => {
  const { links, pairing } = await peer(t);
  await links.remove(links.records()[0]!.id);
  assert.equal(links.records().length, 0);
  assert.notEqual(pairing.devices()[0]?.revokedAt, null);
});

test("a pairing revoked by the local source before save cleans up its new peer grant", async (t) => {
  const { links, pairing } = await peer(t);
  const primary = coordinatorFixture(t, T3ChatCoordinator);
  const fresh = new TotHostLinks(primary.store, () => origin, links.fetch);
  const link = pairingLink(pairing.approve({ origin, label: "Another grant", access: "control" }));
  await assert.rejects(
    fresh.connect(link, () => {
      throw new Error("Local source revoked");
    }),
    /Local source revoked/,
  );
  assert.equal(fresh.records().length, 0);
  assert.notEqual(pairing.devices().at(-1)?.revokedAt, null);
});

test("host identity changes and locally removed grants invalidate replies already in flight", async (t) => {
  const { links } = await peer(t);
  const id = links.records()[0]!.id;
  const changedIdentity = new TotHostLinks(
    links.store,
    () => origin,
    async (input, init) => {
      const response = await links.fetch(input, init);
      const headers = new Headers(response.headers);
      headers.set("x-tot-instance", "replacement-host");
      return new Response(response.body, { status: response.status, headers });
    },
  );
  await assert.rejects(changedIdentity.call(id, { operation: "threads" }), /identity changed/);
  const removedGrant = new TotHostLinks(
    links.store,
    () => origin,
    async (input, init) => {
      const response = await links.fetch(input, init);
      links.store.set("tot-host-links", []);
      return response;
    },
  );
  await assert.rejects(removedGrant.call(id, { operation: "threads" }), /unavailable or expired/);
});

test("a pairing invitation for another origin is refused before consuming the grant", async (t) => {
  const { store } = fixture(t);
  const pairing = new Pairing(store, { endpoint, localOrigins: new Set() });
  t.after(() => pairing.close());
  const links = new TotHostLinks(
    store,
    () => origin,
    async () => {
      assert.fail("no request should leave this host");
    },
  );
  const link = pairingLink(
    pairing.approve({ origin: "https://other.tailnet.ts.net", access: "control" }),
  );
  await assert.rejects(links.connect(link), /exact address/);
});

test("fleet organization retries the same command, rejects payload reuse and never hides active work", async (t) => {
  const { chat, fleet } = fixture(t);
  const commands: unknown[] = [];
  t.mock.method(chat, "command", async (command: Parameters<typeof chat.command>[0]) => {
    commands.push(command);
    if (commands.length === 1) throw new Error("uncertain response");
    return { sequence: 20 };
  });
  const request: FleetRequest = {
    environmentId: "peer-environment",
    operation: "organize",
    threadId: "thread",
    action: "pin",
    clientRequestId: "pin-thread",
  };
  await assert.rejects(
    fleet.invoke({ operation: "launch", environmentId: "peer-environment" }, "paired-host", true),
    /supported Tot host operation/,
  );
  await assert.rejects(fleet.invoke(request, "paired-host", true), /uncertain response/);
  await fleet.invoke(request, "paired-host", true);
  await fleet.invoke(request, "paired-host", true);
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[0], commands[1]);
  await assert.rejects(
    fleet.invoke({ ...request, action: "unpin" }, "paired-host", true),
    /different operation/,
  );
  await assert.rejects(
    fleet.invoke(
      { ...request, clientRequestId: "narrow", callerMode: "auto-accept-edits" },
      "paired-host",
      true,
    ),
    /exceeds/,
  );
  const snapshot = await chat.rpc.shellSnapshot();
  t.mock.method(chat.rpc, "shellSnapshot", async () => ({
    ...snapshot,
    threads: [{ ...shell("thread", "project"), status: "running", activeRunId: "run" }],
  }));
  await assert.rejects(
    fleet.invoke(
      { ...request, clientRequestId: "archive", action: "archive" },
      "paired-host",
      true,
    ),
    /Keep active work/,
  );
  assert.equal(commands.length, 2);
});

test("question answers require a fresh schema and retain their acceptance receipt after resolution", async (t) => {
  const { chat, fleet } = fixture(t);
  let answered = 0;
  t.mock.method(chat.worker, "call", async (name: string) => {
    if (name === "t3_pending_request_list") return { requestIds: answered ? [] : ["question"] };
    if (name === "t3_pending_request_read")
      return {
        requestId: "question",
        questions: [{ id: "q", question: "Which branch?", options: [] }],
      };
    if (name === "t3_pending_request_respond") {
      answered++;
      return { sequence: 50 };
    }
    assert.fail("unexpected tool");
  });
  const base = { environmentId: "peer-environment", threadId: "thread", requestId: "question" };
  const question = (await fleet.invoke(
    { ...base, operation: "question" },
    "paired-host",
    false,
  )) as { schemaHash: string };
  const answer = {
    ...base,
    operation: "answer",
    schemaHash: question.schemaHash,
    answers: { q: "main" },
    clientRequestId: "answer-question",
  };
  await assert.rejects(
    fleet.invoke({ ...answer, schemaHash: "stale" }, "paired-host", true),
    /question changed/,
  );
  const [receipt, overlapping] = await Promise.all([
    fleet.invoke(answer, "paired-host", true),
    fleet.invoke(answer, "paired-host", true),
  ]);
  assert.deepEqual(overlapping, receipt);
  assert.deepEqual(await fleet.invoke(answer, "paired-host", true), receipt);
  assert.equal(answered, 1);
});

test("an uncertain question answer is never sent twice", async (t) => {
  const { chat, fleet } = fixture(t);
  let attempts = 0;
  t.mock.method(chat.worker, "call", async (name: string) => {
    if (name === "t3_pending_request_list") return { requestIds: ["question"] };
    if (name === "t3_pending_request_read") return { requestId: "question", questions: [] };
    attempts++;
    throw new Error("connection lost");
  });
  const base = { environmentId: "peer-environment", threadId: "thread", requestId: "question" };
  const question = (await fleet.invoke(
    { ...base, operation: "question" },
    "paired-host",
    true,
  )) as { schemaHash: string };
  const answer = {
    ...base,
    operation: "answer",
    schemaHash: question.schemaHash,
    answers: {},
    clientRequestId: "answer",
  };
  const overlapping = await Promise.allSettled([
    fleet.invoke(answer, "paired-host", true),
    fleet.invoke(answer, "paired-host", true),
  ]);
  assert.ok(
    overlapping.every(
      (row) => row.status === "rejected" && /connection lost/.test(row.reason.message),
    ),
  );
  await assert.rejects(
    new TotHostFleet(chat).invoke(answer, "paired-host", true),
    /acceptance is uncertain/,
  );
  assert.equal(attempts, 1);
});

test("overlapping host mutations keep each caller's grant and cannot rebind an in-flight request", async (t) => {
  const { chat, fleet } = fixture(t);
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  let commands = 0,
    joiningGrant = true;
  t.mock.method(chat, "command", async () => {
    commands++;
    started();
    await gate;
    return { sequence: 50 };
  });
  const request: FleetRequest = {
    environmentId: "peer-environment",
    operation: "organize",
    threadId: "thread",
    action: "pin",
    clientRequestId: "overlap-pin",
  };
  const results = Promise.allSettled([
    fleet.invoke(request, "paired-host", true),
    fleet.invoke(request, "paired-host", true, () => {
      if (!joiningGrant) throw new Error("The joining caller grant was revoked");
    }),
  ]);
  await entered;
  await assert.rejects(fleet.invoke(request, "paired-host", false), /reading only/);
  await assert.rejects(
    fleet.invoke({ ...request, action: "unpin" }, "paired-host", true),
    /different operation/,
  );
  joiningGrant = false;
  release();
  const [owner, joining] = await results;
  assert.equal(owner.status, "fulfilled");
  assert.equal(joining.status, "rejected");
  if (joining.status === "rejected")
    assert.match(joining.reason.message, /joining caller grant was revoked/);
  if (owner.status === "fulfilled")
    assert.deepEqual(await fleet.invoke(request, "paired-host", true), owner.value);
  assert.equal(commands, 1);
});

test("a host change after mutation acceptance withholds the reply and retains the original receipt", async (t) => {
  const { chat, fleet } = fixture(t);
  let environmentId = "peer-environment",
    commands = 0;
  t.mock.method(chat.rpc, "runtime", () => ({ environmentId, workspace: "/private" }));
  t.mock.method(chat, "command", async () => {
    commands++;
    environmentId = "changed-environment";
    return { sequence: 80 };
  });
  const request: FleetRequest = {
    environmentId: "peer-environment",
    operation: "organize",
    threadId: "thread",
    action: "pin",
    clientRequestId: "pin-before-change",
  };
  await assert.rejects(fleet.invoke(request, "paired-host", true), /operation environment changed/);
  environmentId = "peer-environment";
  assert.deepEqual(await fleet.invoke(request, "paired-host", true), {
    environmentId,
    threadId: "thread",
    sequence: 80,
  });
  assert.equal(commands, 1);
});

test("host tools enforce the coordinator's actual Plan/access modes before forwarding", async (t) => {
  const { chat, store, fleet } = fixture(t);
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "main");
  store.set("chat-session:main", {
    id: "main",
    epoch: "epoch",
    environmentId: "main-env",
    threadId: "coordinator",
    activeInputId: "input",
    selection: { runtimeMode: "full-access" },
  });
  store.set("provider-input:input", { workId: "request" });
  t.mock.method(chat, "work", () => ({ id: "request", run_id: "run" }));
  t.mock.method(chat, "source", () => ({ verify: async () => ({}), assertCurrent() {} }));
  chat.hostLinks = new TotHostLinks(store, () => origin);
  chat.hostFleet = fleet;
  t.mock.method(chat.hostLinks, "call", async () => {
    assert.fail("must not forward a blocked mutation");
  });
  const input = { hostId: "peer", operation: "answer", threadId: "thread", requestId: "question" };
  await assert.rejects(
    callHostTool(
      chat,
      "tot_host_thread",
      { ...input, operation: "respond", decision: "accept" },
      nativeProjection({
        thread: nativeThread("coordinator", { runtimeMode: "auto-accept-edits" }),
      }),
    ),
    /requires Full access/,
  );
  await assert.rejects(
    callHostTool(chat, "tot_host_thread", input, nativeProjection()),
    /Allow edits/,
  );
  await assert.rejects(
    callHostTool(
      chat,
      "tot_host_thread",
      input,
      nativeProjection({
        thread: nativeThread("coordinator", {
          runtimeMode: "full-access",
          interactionMode: "plan",
        }),
      }),
    ),
    /Plan mode/,
  );
});
