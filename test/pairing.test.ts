import { isRecord } from "../src/shared/json.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { Socket } from "node:net";
import { createServer, request, IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { PAIRING_SCOPES, Pairing, pairingCommand } from "../src/pairing.ts";
import { EventEmitter } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { connectBrowserDuplex } from "../src/shared/browser-duplex.ts";
import { RoutineScheduler } from "../src/routines.ts";
import { readHostUpdateNotice } from "../src/shared/host-update.ts";
import { stopIsolatedHost } from "./fixtures/stop-isolated-host.ts";

const frontend = "https://approved.example";

test("task event APIs enforce device grants and routine webhooks authenticate and dedupe", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-task-event-api-"));
  const store = new Store(directory);
  store.put("work", {
    id: "task",
    project_id: "fixture",
    coordinator_id: "tot",
    request: "Fix it",
    prompt: "",
    status: "waiting_for_workers",
    created_at: "2026-11-13",
    updated_at: "2026-11-13",
  });
  const scheduler = new RoutineScheduler(store, {
    ready: () => false,
    start: async () => {},
    inspect: () => ({ status: "pending", error: null }),
  });
  const routine = scheduler.command(
    {
      action: "create",
      clientRequestId: "webhook",
      title: "Webhook fixture",
      prompt: "Summarize the event; do not change anything.",
      timeZone: "America/Phoenix",
      schedule: { type: "event", event: "webhook", maxRunsPerDay: 2 },
    },
    "fixture",
  ) as { id: string };
  store.close();
  const host = await instance(directory, "events");
  t.after(async () => {
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { record: reader } = await pair(host, "read"),
    { record: owner } = await pair(host, "control");
  for (const path of [
    "/api/tasks",
    "/api/tasks/events?taskId=task",
    "/api/tasks/review?taskId=task",
  ])
    assert.equal((await call(host, path, { record: reader })).status, 200);
  const policy = {
    responses: { checks: "context", review: "react", conflict: "ignore", state: "context" },
    maxReactionsPerDay: 2,
  };
  assert.equal(
    (
      await call(host, "/api/tasks/events", {
        record: reader,
        method: "POST",
        body: { taskId: "task", policy },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(host, "/api/tasks/events", {
        record: owner,
        method: "POST",
        body: { taskId: "task", policy },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(host, "/api/routines/webhook", {
        record: reader,
        method: "POST",
        body: { id: routine.id },
      })
    ).status,
    403,
  );
  const response = await call(host, "/api/routines/webhook", {
    record: owner,
    method: "POST",
    body: { id: routine.id },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const { path, secret } = (await response.json()) as { path: string; secret: string };
  assert.equal((await call(host, "/api/routines/webhook", {
    record: owner, method: "POST", body: { id: routine.id, expectedEvent: "github-push" },
  })).status, 409);
  const summary = await call(host, "/api/routines?view=summary", { record: owner });
  const projected = await summary.text();
  assert.match(projected, /"webhookSetup":"webhook"/);
  assert.ok(!projected.includes(secret));
  const send = (authorization?: string, id = "delivery-1") =>
    call(host, path, {
      method: "POST",
      body: { id, data: { message: "A fictional failure" } },
      headers: authorization ? { Authorization: authorization } : {},
    });
  assert.equal((await send()).status, 401);
  assert.equal((await send("Bearer wrong")).status, 401);
  const first = await send(`Bearer ${secret}`);
  assert.equal(first.status, 202);
  const body = await first.json();
  assert.equal(body.duplicate, false);
  const replay = await (await send(`Bearer ${secret}`)).json();
  assert.equal(replay.duplicate, true);
  assert.equal(replay.runId, body.runId);
  assert.equal(replay.runs[0].id, body.runs[0].id);
  const second = await send(`Bearer ${secret}`, "delivery-2");
  assert.equal(second.status, 202);
  const capped = await send(`Bearer ${secret}`, "delivery-3");
  assert.equal(capped.status, 429);
  assert.ok(Number(capped.headers.get("retry-after")) > 0);
  assert.equal((await capped.json()).reason, "daily_limit");
  const list = await (await call(host, "/api/routines", { record: reader })).text();
  assert.ok(!list.includes(secret));
});
async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
async function instance(directory: string, name: string) {
  const store = new Store(directory);
  store.put("messages", {
    id: "fixture",
    project_id: "fixture",
    role: "assistant",
    text: `${name} isolated note`,
    created_at: "2026-10-17T00:00:00Z",
  });
  store.set("connection", {
    endpoint: "http://127.0.0.1:1",
    environmentId: name,
    label: name,
    expiresAt: 0,
  });
  const photo = join(directory, "fixture.png");
  writeFileSync(photo, "harmless image fixture");
  store.set("photo:fixture", { path: photo, mimeType: "image/png" });
  store.close();
  const port = await freePort();
  const endpoint = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--no-warnings", "src/server.ts"], {
    env: {
      ...process.env,
      TOT_APP_SERVICE_LEASE: "",
      TOT_DATA_DIR: directory,
      TOT_PORT: String(port),
      TOT_PUBLIC_ORIGIN: endpoint,
      TOT_ALLOWED_ORIGINS: "",
      TOT_T3_PUBLIC_ENDPOINT: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Isolated Tot did not start.")), 15000);
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Isolated Tot exited ${code}.`));
    });
    child.stdout.on("data", (data) => {
      if (data.toString().includes("Tot is ready")) {
        clearTimeout(timeout);
        resolve();
      }
    });
  });
  return {
    endpoint,
    directory,
    child,
    close: () => stopIsolatedHost(child),
  };
}
type Instance = Awaited<ReturnType<typeof instance>>;
interface PairedClient {
  accessToken: string;
  instanceId: string;
  deviceId: string;
}
function pairedClient(value: unknown): PairedClient {
  assert.ok(
    isRecord(value) &&
      typeof value.accessToken === "string" &&
      typeof value.instanceId === "string" &&
      typeof value.deviceId === "string",
  );
  return { accessToken: value.accessToken, instanceId: value.instanceId, deviceId: value.deviceId };
}
const call = (
  instance: Pick<Instance, "endpoint">,
  path: string,
  {
    record,
    origin = frontend,
    method = "GET",
    body,
    headers = {},
    signal,
  }: {
    record?: PairedClient;
    origin?: string;
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  } = {},
) =>
  fetch(`${instance.endpoint}${path}`, {
    method,
    signal,
    headers: {
      Origin: origin,
      Connection: "close",
      ...(record
        ? { Authorization: `Bearer ${record.accessToken}`, "X-Tot-Instance": record.instanceId }
        : {}),
      ...(body ? { "Content-Type": "application/json", "X-Tot-Request": "1" } : {}),
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
async function pair(instance: Pick<Instance, "endpoint" | "directory">, access = "read") {
  const invitation = await pairingCommand(instance.directory, {
    command: "grant",
    origin: frontend,
    label: "Fixture machine",
    access,
  });
  const exchange = () =>
    call(instance, "/pairing/exchange", {
      method: "POST",
      body: { code: invitation.code, deviceLabel: "Test browser" },
      headers: { "X-Tot-Instance": invitation.instanceId },
    });
  const response = await exchange();
  assert.equal(response.status, 201);
  return { record: pairedClient(await response.json()), exchange };
}

test("retired Groups routes are unavailable and saved group data survives host startup", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-retired-groups-"));
  let host: Instance | undefined;
  t.after(async () => {
    await host?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const store = new Store(directory);
  store.db.exec(`
      CREATE TABLE IF NOT EXISTS group_rooms (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT NOT NULL,
        createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, creationKey TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS group_members (
        groupId TEXT NOT NULL REFERENCES group_rooms(id), id TEXT NOT NULL, name TEXT NOT NULL,
        kind TEXT NOT NULL, projectId TEXT, scope TEXT, handle TEXT NOT NULL COLLATE NOCASE,
        joinedAfter INTEGER NOT NULL, PRIMARY KEY(groupId,id), UNIQUE(groupId,handle)
      );
      CREATE INDEX IF NOT EXISTS group_member_rooms ON group_members(id,groupId);
      CREATE TABLE IF NOT EXISTS group_entries (
        seq INTEGER PRIMARY KEY, groupId TEXT NOT NULL REFERENCES group_rooms(id), id TEXT NOT NULL,
        authorId TEXT NOT NULL, text TEXT NOT NULL, mentions TEXT NOT NULL, repliesTo TEXT,
        depth INTEGER NOT NULL, createdAt TEXT NOT NULL, UNIQUE(groupId,id)
      );
      CREATE INDEX IF NOT EXISTS group_entry_history ON group_entries(groupId,seq);
      CREATE TABLE IF NOT EXISTS group_deliveries (
        id TEXT PRIMARY KEY, groupId TEXT NOT NULL REFERENCES group_rooms(id), messageId TEXT NOT NULL,
        memberId TEXT NOT NULL, state TEXT NOT NULL, binding TEXT NOT NULL DEFAULT 'null',
        detail TEXT, nextAt INTEGER NOT NULL DEFAULT 0, UNIQUE(groupId,messageId,memberId)
      );
      CREATE INDEX IF NOT EXISTS group_delivery_pending ON group_deliveries(nextAt,id)
        WHERE state IN ('queued','running');

      INSERT INTO group_rooms VALUES ('fixture-group-room', 'Shared review', 'person:host', '2026-12-05', '2026-12-05', 'create');
      INSERT INTO group_members VALUES ('fixture-group-room', 'person:host', 'Host', 'person', NULL, NULL, 'host', 0);
      INSERT INTO group_members VALUES ('fixture-group-room', 'tot:main', 'Tot', 'tot', NULL, 'Main Tot', 'tot', 0);
      INSERT INTO group_entries VALUES (1, 'fixture-group-room', 'message', 'person:host', '@tot Shared notes.', '["tot:main"]', NULL, 0, '2026-12-05');
      INSERT INTO group_deliveries (id, groupId, messageId, memberId, state, binding)
        VALUES ('delivery', 'fixture-group-room', 'message', 'tot:main', 'queued', '{"workspace":"fixture"}');
  `);
  store.set("group-intent:fixture", { personId: "person:host", hash: "fixture" });
  const retained = (database: Store) => ({
    schema: database.statement("SELECT sql FROM sqlite_schema WHERE tbl_name GLOB 'group_*' ORDER BY name").all(),
    tables: ["group_rooms", "group_members", "group_entries", "group_deliveries"].map((table) =>
      database.statement(`SELECT * FROM ${table} ORDER BY rowid`).all(),
    ),
    intent: database.get("group-intent:fixture"),
  });
  const before = retained(store);
  store.close();

  host = await instance(directory, "retired-groups");
  const { record } = await pair(host, "control");
  const post = { method: "POST", body: { action: "post", groupId: "fixture-group-room", requestId: "fixture-post-group", text: "Do not save this" } };
  assert.equal((await call(host, "/api/groups?id=fixture-group-room", { origin: host.endpoint })).status, 404);
  const retiredPost = await call(host, "/api/groups", { ...post, origin: host.endpoint });
  assert.equal(retiredPost.status, 400);
  assert.equal((await retiredPost.json()).error, "Choose a group chat action.");
  assert.equal((await call(host, "/api/groups?id=fixture-group-room", { record })).status, 404);
  // Paired devices reach today's group chats, which know nothing of the retired rooms.
  assert.equal((await call(host, "/api/groups", { ...post, record })).status, 400);
  for (const path of ["/api/agent", "/api/workbench/thread"])
    assert.equal((await call(host, `${path}?threadId=tot-group:delivery`, { origin: host.endpoint })).status, 404);
  assert.equal((await call(host, "/api/messages?limit=1", { record })).status, 200);

  await host.close();
  host = undefined;
  const reopened = new Store(directory, { readOnly: true });
  try {
    assert.deepEqual(retained(reopened), before);
  } finally {
    reopened.close();
  }
});

test("attention API allows paired reads and requires full control for dismissal", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-attention-api-"));
  const store = new Store(directory);
  store.set("ordered-work", {
    version: 1, items: [{ id: "hold", title: "Fixture hold", gate: "deferred", completion: "outcome" }],
  });
  store.close();
  const host = await instance(directory, "attention");
  t.after(async () => {
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { record: reader } = await pair(host, "read");
  const started = performance.now();
  const read = await call(host, "/api/in-flight", { record: reader });
  assert.equal(read.status, 200);
  const snapshot = await read.json();
  assert.equal(snapshot.environmentId, null);
  assert.deepEqual(snapshot.projectIds, []);
  assert.equal(snapshot.items.length, 1);
  assert.equal(snapshot.items[0].title, "Fixture hold");
  assert.equal(snapshot.items[0].controls.dismiss.kind, "unavailable");
  t.diagnostic(`Isolated host GET /api/in-flight through payload decode: ${(performance.now() - started).toFixed(1)} ms`);
  const command = { id: "fixture", revision: "a".repeat(64), environmentId: "attention" };
  const send = (action: string, record?: PairedClient) =>
    call(host, "/api/in-flight", { record, ...(record ? {} : { origin: host.endpoint }),
      method: "POST", body: { ...command, action } });
  const { record: control } = await pair(host, "control");
  assert.equal((await send("dismiss", reader)).status, 403);
  assert.equal((await send("prepare-retry", reader)).status, 403);
  const blocked = await send("prepare-retry", control);
  assert.equal(blocked.status, 400);
  assert.match((await blocked.json()).error, /workspace changed/);
  assert.equal((await send("dismiss", control)).status, 400);
});

test("authenticated event streams broadcast a host update without installer details", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-fleet-update-"));
  const host = await instance(directory, "fleet update");
  const lifetime = new AbortController();
  t.after(async () => {
    lifetime.abort();
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { record } = await pair(host);
  const response = await call(host, "/api/events?native=1", {
    record,
    signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(8000)]),
  });
  assert.equal(response.status, 200);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  const notice = async () => {
    while (true) {
      const end = buffer.indexOf("\n\n");
      if (end < 0) {
        const { value, done } = await reader.read();
        assert.equal(done, false);
        buffer += value;
        continue;
      }
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (!frame.startsWith("event: host-update\ndata: ")) continue;
      const value = JSON.parse(frame.split("data: ")[1]!);
      assert.deepEqual(value, readHostUpdateNotice(value));
      return readHostUpdateNotice(value)!;
    }
  };
  const localController = (input: object) =>
    call(host, "/api/host-app-update", {
      origin: host.endpoint,
      method: "POST",
      body: { action: "controller", id: "fixture-owner", version: "0.66.0", ...input },
    });
  assert.deepEqual(await notice(), { instanceId: record.instanceId, request: null });
  assert.equal((await localController({ localTarget: "100.0.0" })).status, 200);
  const installing = await notice();
  assert.equal(installing.instanceId, record.instanceId);
  assert.equal(installing.request?.phase, "installing");
  assert.equal(
    (
      await localController({
        requestId: installing.request?.id,
        phase: "error",
        error: "private staging path",
      })
    ).status,
    200,
  );
  assert.deepEqual(await notice(), {
    instanceId: record.instanceId,
    request: { ...installing.request, phase: "error" },
  });
});

test("paired clients edit a live custom style with settings access and retain newer edits", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-paired-style-"));
  const host = await instance(directory, "Styles");
  t.after(async () => {
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { record: editor } = await pair(host, "control");
  const { record: reader } = await pair(host, "read");
  const snapshot = async () => (await call(host, "/api/state", { record: reader })).json();
  const write = (record: PairedClient, body: object) =>
    call(host, "/api/ui-theme", { record, method: "POST", body });
  const before = await snapshot();
  const css = ":root { --radius: 12px; }";
  const change = { action: "set", original: "", css };
  assert.equal((await write(reader, change)).status, 403);
  assert.equal((await write(editor, change)).status, 200);
  const delta = await (
    await call(host, `/api/state/delta?since=${before.rev}&patches=1`, { record: reader })
  ).json();
  assert.equal(delta.preferences.themeCss, css);
  assert.equal(delta.preferences.themeCssCanUndo, true);
  assert.equal((await write(editor, { ...change, css: "body { color: red }" })).status, 409);
  assert.equal((await snapshot()).preferences.themeCss, css);
  assert.equal((await write(editor, { action: "reset" })).status, 200);
  assert.equal((await snapshot()).preferences.themeCss, "");
  assert.equal((await write(editor, { action: "undo" })).status, 200);
  assert.equal((await snapshot()).preferences.themeCss, css);
});

test("paired devices retain shared color and name saves through snapshot and delta refreshes", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-paired-preferences-"));
  let host: Instance | undefined;
  t.after(async () => {
    await host?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  host = await instance(directory, "Shared Tot");
  const { record: mac } = await pair(host, "control");
  const { record: other } = await pair(host, "control");
  const snapshot = async (record: PairedClient, native = false) => {
    const response = await call(host!, `/api/state${native ? "?native=1" : ""}`, { record });
    assert.equal(response.status, 200);
    return response.json();
  };
  const before = await snapshot(mac);
  assert.equal(
    (
      await call(host, "/api/preferences", {
        record: mac,
        method: "POST",
        body: { color: "graphite" },
      })
    ).status,
    200,
  );
  const deltaResponse = await call(host, `/api/state/delta?since=${before.rev}&patches=1`, {
    record: mac,
  });
  assert.equal(deltaResponse.status, 200);
  assert.equal((await deltaResponse.json()).preferences.color, "graphite");
  assert.equal((await snapshot(other, true)).preferences.color, "graphite");
  assert.equal(
    (
      await call(host, "/api/preferences", {
        record: other,
        method: "POST",
        body: { nickname: "Shared Tot" },
      })
    ).status,
    200,
  );
  const saved = (await snapshot(mac)).preferences;
  assert.equal(saved.nickname, "Shared Tot");
  assert.equal(saved.color, "graphite", "a name change preserves the shared color");
  assert.equal((await snapshot(mac, true)).preferences.color, "graphite");
  const { record: reader } = await pair(host, "read");
  const readDelta = await call(host, `/api/state/delta?since=${before.rev}`, { record: reader });
  assert.equal(readDelta.status, 200);
  assert.equal((await readDelta.json()).preferences.color, "graphite");
  assert.equal(
    (
      await call(host, "/api/preferences", {
        record: reader,
        method: "POST",
        body: { color: "rose" },
      })
    ).status,
    403,
  );
  assert.equal((await snapshot(mac)).preferences.color, "graphite");
});

test(
  "paired native browser sockets require full control and close when access is revoked",
  { timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "tot-browser-socket-api-"));
    let host: Instance | undefined;
    t.after(async () => {
      await host?.close();
      rmSync(directory, { recursive: true, force: true });
    });
    host = await instance(directory, "Socket host");
    const { record: owner } = await pair(host, "control");
    const { record: reader } = await pair(host, "read");
    const register = (record: PairedClient) =>
      call(host!, "/api/desktop-browser", {
        record,
        method: "POST",
        body: { action: "register", instanceId: randomUUID(), label: "Mac fixture" },
      });
    assert.equal((await register(reader)).status, 403);
    const response = await register(owner);
    assert.equal(response.status, 200);
    const registration = await response.json();
    assert.equal(registration.transport, "websocket");
    const peer = await connectBrowserDuplex(
      `${host.endpoint}/api/desktop-browser/socket`,
      registration.ticket,
      {
        signal: new AbortController().signal,
        role: "device",
        onMessage: () => {},
      },
    );
    t.after(() => peer.close());
    await pairingCommand(directory, { command: "revoke", deviceId: owner.deviceId });
    await peer.closed;
    const pending = await register(reader);
    assert.equal(pending.status, 403);
  },
);

test("native PDF and Office viewers claim the exact attachment without a web chat client", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-native-preview-api-"));
  const { default: Zip } = await import("jszip");
  const pdf = readFileSync(new URL("./fixtures/documents/field-notes.pdf", import.meta.url));
  const office = await new Zip()
    .file("[Content_Types].xml", "<Types/>")
    .file("word/document.xml", "<document/>")
    .generateAsync({ type: "nodebuffer" });
  const store = new Store(directory);
  for (const [id, name, mimeType, bytes] of [
    ["native-pdf", "Field Notes.pdf", "application/pdf", pdf],
    ["native-office", "Notes.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", office],
  ] as const) {
    const path = join(directory, name);
    writeFileSync(path, bytes);
    store.set(`photo:${id}`, { id, type: "file", path, name, mimeType, sizeBytes: bytes.length, uploadedAt: 0 });
  }
  store.close();
  let host: Instance | undefined;
  t.after(async () => {
    await host?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const local = (host = await instance(directory, "native-preview"));
  const origin = local.endpoint;
  const issue = (id: string) =>
    call(local, `/api/photo?id=${id}`, {
      origin,
      headers: {
        "x-tot-request": "1",
        "x-tot-office-viewer": "1",
        "x-tot-document-preview": "1",
      },
    });
  const pdfTicket = await issue("native-pdf");
  assert.equal(pdfTicket.status, 200);
  const pdfGrant = await pdfTicket.json();
  assert.match(pdfGrant.token, /^[a-zA-Z0-9_-]{43}$/);
  assert.equal(pdfGrant.office, undefined);
  const claimPdf = (requestOrigin = origin) =>
    call(local, "/api/document-preview/open", {
      method: "POST",
      origin: requestOrigin,
      body: { token: pdfGrant.token },
    });
  assert.equal((await claimPdf("https://another.example")).status, 403);
  const opened = await claimPdf();
  assert.equal(opened.status, 200);
  assert.equal(opened.headers.get("content-type"), "application/pdf");
  assert.deepEqual(Buffer.from(await opened.arrayBuffer()), pdf);
  assert.equal((await claimPdf()).status, 404);

  const officeTicket = await issue("native-office");
  assert.equal(officeTicket.status, 200);
  const officeGrant = await officeTicket.json();
  assert.equal(officeGrant.office, true);
  assert.match(officeGrant.token, /^[a-zA-Z0-9_-]{43}$/);
  const claimOffice = (key: string, action = "open") =>
    call(local, `/api/office/${action}`, {
      method: "POST",
      origin,
      headers: { "x-tot-request": "1", "x-tot-office": key },
    });
  const openedOffice = await claimOffice(officeGrant.token);
  assert.equal(openedOffice.status, 200);
  assert.deepEqual(Buffer.from(await openedOffice.arrayBuffer()), office);
  const session = openedOffice.headers.get("x-tot-office");
  assert.ok(session);
  assert.notEqual(session, officeGrant.token);
  assert.equal((await claimOffice(officeGrant.token)).status, 403);
  assert.equal((await claimOffice(session, "save")).status, 403);
});

test("real Tot APIs isolate paired state and authenticate reads, mutations, media, and SSE", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tot-pairing-api-"));
  const instances: Instance[] = [];
  try {
    const a = await instance(join(directory, "a"), "Aster");
    instances.push(a);
    const b = await instance(join(directory, "b"), "Birch");
    instances.push(b);
    assert.equal((await call(a, "/api/state")).status, 403);
    const { record: deviceA, exchange } = await pair(a, "control");
    const { record: deviceB } = await pair(b);
    assert.equal((await call(a, "/api/projects", { record: deviceA })).status, 200);
    assert.equal((await call(b, "/api/projects", { record: deviceB })).status, 200);
    const readA = (path = "/api/state") => call(a, path, { record: deviceA });
    const previews = await call(b, "/api/workbench/servers?projectId=fixture", { record: deviceB });
    assert.notEqual(
      (await previews.json()).error,
      "This device has not been approved for this action.",
    );
    assert.notEqual(previews.status, 401);
    // A machine paired with full control can clear finished tasks; it only hides history.
    assert.equal(
      (await call(a, "/api/tasks/history", { record: deviceA, method: "POST", body: {} })).status,
      200,
    );
    assert.equal(
      (await call(b, "/api/tasks/history", { record: deviceB, method: "POST", body: {} })).status,
      403,
    );
    assert.equal(
      (
        await call(b, "/api/workbench/servers?projectId=fixture", {
          record: deviceB,
          origin: "https://wrong.example",
        })
      ).status,
      403,
    );
    // Paired read access includes pagination, with the same origin/device boundary as state.
    assert.equal((await call(b, "/api/messages?limit=1", { record: deviceB })).status, 200);
    assert.equal((await call(b, "/api/messages?limit=1")).status, 401);
    assert.equal(
      (await call(b, "/api/messages?limit=1", { record: deviceB, origin: "https://wrong.example" }))
        .status,
      403,
    );
    assert.equal((await exchange()).status, 401);
    assert.equal(
      (await call(a, "/api/state", { record: deviceA, origin: "https://wrong.example" })).status,
      403,
    );
    assert.equal((await call(b, "/api/state", { record: deviceA })).status, 401);
    assert.equal(
      (await call(a, "/api/state?token=not-a-real-secret", { record: deviceA })).status,
      400,
    );
    const hostStatus = await new Promise<number | undefined>((resolve) => {
      const req = request(
        `${a.endpoint}/api/state`,
        { headers: { Host: "rebound.example", Origin: frontend } },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      req.end();
    });
    assert.equal(hostStatus, 403);
    const stateA = await (await readA()).json();
    const stateB = await (await call(b, "/api/state", { record: deviceB })).json();
    assert.notEqual(stateA.instanceId, stateB.instanceId);
    assert.equal(stateA.messages[0].text, "Aster isolated note");
    assert.equal(stateB.messages[0].text, "Birch isolated note");
    assert.equal(stateA.connection.environmentId, "Aster");
    assert.equal(stateB.connection.environmentId, "Birch");
    assert.equal(
      (
        await call(a, "/api/preferences", {
          record: deviceA,
          method: "POST",
          body: { ...stateA.preferences, theme: "dark" },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await call(b, "/api/preferences", {
          record: deviceB,
          method: "POST",
          body: { ...stateB.preferences, theme: "light" },
        })
      ).status,
      403,
    );
    assert.equal((await (await readA()).json()).preferences.theme, "dark");
    assert.equal(
      (await (await call(b, "/api/state", { record: deviceB })).json()).preferences.theme,
      "system",
    );
    assert.equal((await call(a, "/api/photo?id=fixture")).status, 401);
    assert.equal(await (await readA("/api/photo?id=fixture")).text(), "harmless image fixture");
    const preflight = await call(a, "/api/events", {
      method: "OPTIONS",
      headers: {
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization,x-tot-instance",
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), frontend);
    const stream = await readA("/api/events");
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.ok(stream.body);
    const reader = stream.body.getReader();
    const initialData = /^data: (.+)$/m.exec(new TextDecoder().decode((await reader.read()).value));
    assert.ok(initialData);
    const initial: unknown = JSON.parse(initialData[1]);
    assert.ok(isRecord(initial));
    assert.ok(Number.isSafeInteger(initial.rev));
    assert.equal(initial.revision, initial.rev);
    assert.deepEqual(initial.topics, []);
    assert.deepEqual(initial.scopes, []);
    await pairingCommand(a.directory, { command: "revoke", deviceId: deviceA.deviceId });
    assert.equal((await reader.read()).done, true);
    assert.equal((await readA()).status, 401);
    assert.equal((await call(b, "/api/state", { record: deviceB })).status, 200);
    const disk = readFileSync(join(a.directory, "tot.sqlite"));
    assert.equal(disk.includes(Buffer.from(deviceA.accessToken)), false);
  } finally {
    await Promise.all(instances.map((value) => value.close()));
    rmSync(directory, { recursive: true, force: true });
  }
});

test("paired Settings and task reads use existing approval for bearer and cookie clients", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tot-pairing-reads-"));
  const store = new Store(directory);
  const endpoint = "https://private.example";
  const token = "r".repeat(43);
  try {
    const pairing = new Pairing(store, { endpoint, localOrigins: new Set() });
    pairing.requireRemoteDevices = true;
    store.set("pairing:devices", [
      {
        deviceId: "reader",
        instanceId: pairing.instanceId,
        endpoint,
        origin: endpoint,
        label: "Reader",
        deviceLabel: "Mac",
        scopes: ["read"],
        createdAt: Date.now(),
        expiresAt: null,
        revokedAt: null,
        tokenHash: createHash("sha256").update(token).digest("hex"),
      },
    ]);
    for (const cookie of [false, true]) {
      const req = Object.assign(new IncomingMessage(new Socket()), {
        method: "GET",
        headers: {
          host: "private.example",
          origin: endpoint,
          ...(cookie
            ? { cookie: `tot-device=${token}` }
            : {
                authorization: `Bearer ${token}`,
                "x-tot-instance": pairing.instanceId,
              }),
        },
      });
      const res = Object.assign(new ServerResponse(req), { req });
      for (const path of [
        "/api/projects",
        "/api/provider-plugins/detail",
        "/api/terminals",
        "/api/terminals?count=1",
        "/api/workbench/result-preview",
        "/api/work/task-id",
        "/api/worker-activity?threadId=worker&itemId=activity",
      ])
        assert.equal(
          (await pairing.guard(req, res, new URL(path, endpoint)))?.device?.deviceId,
          "reader",
        );
      for (const path of ["/api/private", "/api/work/task-id/delete", "/api/projects/add"])
        await assert.rejects(
          pairing.guard(req, res, new URL(path, endpoint)),
          (error: unknown) => isRecord(error) && error.status === 403,
        );
      req.method = "POST";
      await assert.rejects(
        pairing.guard(req, res, new URL("/api/terminals/stop", endpoint)),
        (error: unknown) => isRecord(error) && error.status === 403,
      );
      await assert.rejects(
        pairing.guard(req, res, new URL("/api/worker-activity", endpoint)),
        (error: unknown) => isRecord(error) && error.status === 403,
      );
      await assert.rejects(
        pairing.guard(req, res, new URL("/api/work/task-id", endpoint)),
        (error: unknown) => isRecord(error) && error.status === 403,
      );
      const devices = pairing.devices();
      for (const path of ["/api/projects/context", "/api/projects/create-workspace", "/api/projects/group"]) {
        const url = new URL(path, endpoint);
        await assert.rejects(pairing.guard(req, res, url), (e: unknown) => isRecord(e) && e.status === 403);
        store.set("pairing:devices", devices.map(device => ({ ...device, scopes: [...PAIRING_SCOPES] })));
        assert.equal((await pairing.guard(req, res, url))?.device?.deviceId, "reader");
        store.set("pairing:devices", devices);
      }
      req.method = "GET";
      req.headers.origin = "https://foreign.example";
      await assert.rejects(pairing.guard(req, res, new URL("/api/projects", endpoint)));
    }
    pairing.revoke("reader");
    assert.equal(pairing.cookieDevice({ headers: { cookie: `tot-device=${token}` } }), null);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("invitations expire while trusted pairings persist and revocation fails closed", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-pairing-expiry-"));
  const store = new Store(directory);
  let now = Date.now();
  try {
    const pairing = new Pairing(store, {
      endpoint: "https://private.example",
      localOrigins: new Set(),
      now: () => now,
    });
    const grant = pairing.approve({ origin: frontend });
    now += 300001;
    let body = "";
    const requestFor = (code: string) => {
      const req = new IncomingMessage(new Socket());
      req.method = "POST";
      req.headers = {
        origin: frontend,
        "x-tot-instance": pairing.instanceId,
        "content-type": "application/json",
      };
      req.push(JSON.stringify({ code, deviceLabel: "Disposable" }));
      req.push(null);
      return req;
    };
    const req = requestFor(grant.code);
    const response = () => {
      const reply = new ServerResponse(req);
      t.mock.method(reply, "end", (value?: string) => {
        body = value ?? "";
        return reply;
      });
      return reply;
    };
    await assert.rejects(
      pairing.guard(req, response(), new URL("https://private.example/pairing/exchange")),
      (error: unknown) => isRecord(error) && (error.status === 403 || error.status === 401),
    );
    assert.equal(body, "");
    const persisted = new Pairing(store, {
      endpoint: "https://private.example",
      localOrigins: new Set(),
    });
    assert.equal(persisted.instanceId, pairing.instanceId);
    assert.throws(() => pairing.approve({ origin: "http://public.example" }), /HTTPS origin/);
    const fresh = pairing.approve({ origin: frontend });
    await assert.rejects(
      pairing.guard(
        Object.assign(new IncomingMessage(new Socket()), {
          method: "OPTIONS",
          headers: { ...req.headers, "access-control-request-method": ["GET"] },
        }),
        response(),
        new URL("https://private.example/api/state"),
      ),
      /Preflight rejected/,
    );
    await pairing.guard(
      requestFor(fresh.code),
      response(),
      new URL("https://private.example/pairing/exchange"),
    );
    const paired = JSON.parse(body);
    assert.equal(paired.invitationId, fresh.invitationId);
    assert.notEqual(paired.invitationId, grant.invitationId);
    assert.equal(pairing.list().devices[0]?.invitationId, fresh.invitationId);
    assert.equal(JSON.stringify(pairing.list()).includes(fresh.code), false);
    const device = pairedClient(JSON.parse(body));
    const authenticated = Object.assign(new IncomingMessage(new Socket()), {
      method: "GET",
      headers: {
        origin: frontend,
        "x-tot-instance": device.instanceId,
        authorization: `Bearer ${device.accessToken}`,
      },
    });
    const access = await pairing.guard(
      authenticated,
      response(),
      new URL("https://private.example/api/state"),
    );
    assert.ok(access?.device);
    assert.equal(access.device.deviceId, device.deviceId);
    pairing.revoke(device.deviceId);
    await assert.rejects(
      persisted.guard(authenticated, response(), new URL("https://private.example/api/state")),
      (error: unknown) => isRecord(error) && error.status === 401,
    );
    const other = pairing.approve({ origin: frontend });
    await pairing.guard(
      requestFor(other.code),
      response(),
      new URL("https://private.example/pairing/exchange"),
    );
    authenticated.headers.authorization = `Bearer ${pairedClient(JSON.parse(body)).accessToken}`;
    assert.equal(JSON.parse(body).expiresAt, null);
    const stream = new EventEmitter() as EventEmitter & { end(): void };
    let ended = false;
    stream.end = () => {
      ended = true;
      stream.emit("close");
    };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    pairing.stream(pairing.devices().at(-1), stream);
    now += 365 * 86400000;
    t.mock.timers.tick(365 * 86400000);
    assert.equal(ended, false);
    assert.ok(
      (await pairing.guard(authenticated, response(), new URL("https://private.example/api/state")))
        ?.device,
    );
    pairing.revoke(pairing.devices().at(-1)!.deviceId);
    assert.equal(ended, true);
    await assert.rejects(
      pairing.guard(authenticated, response(), new URL("https://private.example/api/state")),
      (error: unknown) => isRecord(error) && error.status === 401,
    );
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a full-control connected client manages the host and pairs another device without taking over its updater", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tot-pair-from-client-"));
  const host = await instance(directory, "Fixture host");
  try {
    const { record: owner } = await pair(host, "control");
    const { record: viewer } = await pair(host, "read");
    // Missing instanceId reaches request validation only for a full-control device.
    for (const method of ["GET", "POST"]) {
      const path = "/api/providers/antigravity";
      const input = { method, ...(method === "POST" ? { body: { action: "sign-in" } } : {}) };
      const denied = await call(host, path, { ...input, record: viewer });
      assert.equal(denied.status, 403);
      const allowed = await call(host, path, { ...input, record: owner });
      assert.match((await allowed.json()).error, /Provide instanceId/);
    }
    const updateView = await (await call(host, "/api/host-app-update", { record: owner })).json();
    assert.equal(updateView.instanceId, owner.instanceId);
    assert.equal(updateView.available, false);
    assert.equal(
      (
        await call(host, "/api/host-app-update-policy", {
          record: viewer,
          method: "POST",
          body: { instanceId: owner.instanceId, enabled: true },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call(host, "/api/host-app-update-policy", {
          record: owner,
          method: "POST",
          body: { instanceId: "another-host", enabled: true },
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await call(host, "/api/host-app-update", {
          record: viewer,
          method: "POST",
          body: { version: "0.6.0-alpha.7" },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call(host, "/api/host-app-update", {
          record: owner,
          method: "POST",
          body: { action: "controller", id: "remote", version: "0.6.0-alpha.7" },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call(host, "/api/host-app-update", {
          origin: host.endpoint,
          method: "POST",
          body: { action: "controller", id: "owned", version: "0.6.0-alpha.7" },
        })
      ).status,
      200,
    );
    const machines = await (await call(host, "/api/machines", { record: owner })).json();
    assert.equal(machines.host.canManageDevices, true);
    assert.equal(machines.host.canManageHost, true);
    assert.ok(machines.host.network);
    const viewerMachines = await (await call(host, "/api/machines", { record: viewer })).json();
    assert.equal(viewerMachines.host.canManageDevices, false);
    assert.equal(viewerMachines.host.canManageHost, false);
    assert.equal(viewerMachines.host.network, null);
    for (const path of ["/api/providers/create", "/api/providers/remove", "/api/machines/network", "/api/provider-plugins/action"]) {
      assert.equal((await call(host, path, { record: viewer, method: "POST", body: {} })).status, 403);
    }
    const invite = (record: PairedClient) =>
      call(host, "/api/machines/invite", {
        record,
        method: "POST",
        body: { origin: frontend, label: "Another device", access: "control" },
      });
    assert.equal((await invite(viewer)).status, 403);
    const response = await invite(owner);
    assert.equal(response.status, 200);
    const invitation = await response.json();
    assert.equal(invitation.endpoint, host.endpoint);
    assert.equal(invitation.instanceId, owner.instanceId);
    const exchange = () =>
      call(host, "/pairing/exchange", {
        method: "POST",
        headers: { "X-Tot-Instance": invitation.instanceId },
        body: { code: invitation.code, deviceLabel: "New paired client" },
      });
    const accepted = await exchange();
    assert.equal(accepted.status, 201);
    const added = pairedClient(await accepted.json());
    assert.equal(added.instanceId, owner.instanceId);
    assert.equal((await exchange()).status, 401);
    assert.equal(
      (
        await call(host, "/api/machines/network", {
          record: owner,
          method: "POST",
          body: { enabled: true },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call(host, "/api/machines/revoke", {
          record: owner,
          method: "POST",
          body: { deviceId: added.deviceId },
        })
      ).status,
      200,
    );
    assert.equal((await call(host, "/api/state", { record: added })).status, 401);
  } finally {
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("upgrade preserves valid legacy credentials without reviving expired, revoked or foreign pairings", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tot-pairing-migration-"));
  let store = new Store(directory);
  let now = Date.now();
  const endpoint = "https://private.example";
  const token = "m".repeat(43);
  const options = { endpoint, localOrigins: new Set<string>(), now: () => now };
  try {
    const original = new Pairing(store, options);
    const device = {
      deviceId: "legacy",
      instanceId: original.instanceId,
      endpoint,
      origin: frontend,
      label: "Existing",
      deviceLabel: "Existing phone",
      scopes: ["read"],
      createdAt: now - 1000,
      expiresAt: now + 1000,
      revokedAt: null,
      tokenHash: createHash("sha256").update(token).digest("hex"),
    };
    const retained = [
      { ...device, deviceId: "expired", expiresAt: now },
      { ...device, deviceId: "revoked", revokedAt: now - 1 },
      { ...device, deviceId: "revoked-at-zero", revokedAt: 0 },
      { ...device, deviceId: "foreign-instance", instanceId: "another-instance" },
      { ...device, deviceId: "foreign-endpoint", endpoint: "https://other.example" },
    ];
    store.set("pairing:devices", [device, ...retained]);
    store.close();
    store = new Store(directory);
    const upgraded = new Pairing(store, options);
    assert.deepEqual(upgraded.devices(), [{ ...device, expiresAt: null }, ...retained]);
    now += 3650 * 86400000;
    store.close();
    store = new Store(directory);
    const restarted = new Pairing(store, options);
    assert.deepEqual(restarted.devices(), [{ ...device, expiresAt: null }, ...retained]);
    assert.ok(restarted.active(restarted.devices()[0]));
    for (const rejected of restarted.devices().slice(1))
      assert.equal(restarted.active(rejected), false);
    const req = Object.assign(new IncomingMessage(new Socket()), {
      method: "GET",
      headers: {
        origin: frontend,
        "x-tot-instance": restarted.instanceId,
        authorization: `Bearer ${token}`,
      },
    });
    const res = new ServerResponse(req);
    assert.equal(
      (await restarted.guard(req, res, new URL(`${endpoint}/api/state`)))?.device?.deviceId,
      "legacy",
    );
    await assert.rejects(
      restarted.guard(
        Object.assign(req, { method: "POST" }),
        res,
        new URL(`${endpoint}/api/message`),
      ),
      (error: unknown) => isRecord(error) && error.status === 403,
    );
    req.method = "GET";
    req.headers.origin = "https://unapproved.example";
    await assert.rejects(restarted.guard(req, res, new URL(`${endpoint}/api/state`)));
    req.headers.origin = frontend;
    restarted.revoke("legacy");
    const afterRevoke = new Pairing(store, options);
    await assert.rejects(
      afterRevoke.guard(req, res, new URL(`${endpoint}/api/state`)),
      (error: unknown) => isRecord(error) && error.status === 401,
    );
    assert.equal("tokenHash" in afterRevoke.list().devices[0], false);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
