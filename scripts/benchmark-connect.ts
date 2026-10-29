import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, readFile, readdir, writeFile, symlink } from "node:fs/promises";
import { createServer, request } from "node:http";
import { createServer as createTcpServer, connect } from "node:net";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import WebSocket from "ws";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { Pairing } from "../src/pairing.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { NativeWebClient } from "../src/chat/web-client.ts";
import { nativeThread, nativeRun } from "../test/fixtures/native-projection.ts";

const root = resolve(import.meta.dirname, "..");
const base = process.env.BENCH_BASE ?? "cfb8770dee7f5be9bda4b4629d55561e70d0a937";
const directory = resolve(process.env.BENCH_DIR ?? join(root, "out/connect-performance"));
const temporary = await mkdtemp(join(tmpdir(), "tot-connect-bench-"));
const runs = Number(process.env.BENCH_RUNS ?? 5);
const shaped = process.env.BENCH_SHAPED === "1";
const baselineOnly = process.env.BENCH_BASELINE_ONLY === "1";
assert.ok(Number.isSafeInteger(runs) && runs >= 1);
await mkdir(directory, { recursive: true });
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const at = "2026-10-20T00:00:00.000Z";
const body = (key: string, bytes = 8192) => {
  let text = `Synthetic command output ${key}\n`;
  for (let n = 0; text.length < bytes; n++)
    text += `${key} line ${n} ${hash(`${key}:${n}`).slice(0, 40)}\n`;
  return text.slice(0, bytes);
};
const workload = {
  threads: 300,
  turns: 1,
  toolsPerTurn: 900,
  outputBytes: 8192,
  assignments: 150,
  activityPerAssignment: 40,
};
const children: ReturnType<typeof spawn>[] = [];
const servers: ReturnType<typeof createServer>[] = [];
const closeables: (() => void)[] = [];
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function freePort() {
  const server = createTcpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}
function launch(args: string[], env: NodeJS.ProcessEnv, logName: string) {
  const child = spawn(
    process.execPath,
    [
      ...(process.env.BENCH_PROFILE === "1" ? ["--cpu-prof", `--cpu-prof-dir=${directory}`] : []),
      ...args,
    ],
    { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  children.push(child);
  let log = "";
  child.stdout!.on("data", (chunk) => {
    log += chunk;
  });
  child.stderr!.on("data", (chunk) => {
    log += chunk;
  });
  child.on("exit", () => {
    void writeFile(join(directory, logName), log);
  });
  return child;
}
async function ready(port: number, child: ReturnType<typeof spawn>, path = "/api/device-access") {
  for (let n = 0; n < 300; n++) {
    if (child.exitCode !== null) throw new Error(`Fixture server exited ${child.exitCode}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, {
        signal: AbortSignal.timeout(1000),
      });
      await r.arrayBuffer();
      if (r.status < 500) return;
    } catch {}
    await sleep(100);
  }
  throw new Error("Fixture server did not start");
}
async function baselineSource() {
  const dest = join(directory, "baseline");
  await mkdir(join(dest, "src"), { recursive: true });
  for (const name of await readdir(join(root, "src"))) {
    if (["server.ts", "state-feed.ts"].includes(name)) {
      await writeFile(
        join(dest, "src", name),
        execFileSync("git", ["show", `${base}:src/${name}`], { cwd: root }),
      );
    } else {
      try {
        await symlink(join(root, "src", name), join(dest, "src", name));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
  }
  for (const name of ["package.json", "node_modules", "vendor", "public", "docs"]) {
    try {
      await symlink(join(root, name), join(dest, name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  for (const name of ["thread", "rpc"]) {
    const source = execFileSync("git", ["show", `${base}:web/src/lib/chat/${name}.ts`], {
      cwd: root,
      encoding: "utf8",
    });
    const patched = source.replace(
      /from "(\.[^"]+)"/g,
      (_all, path) =>
        `from ${JSON.stringify(pathToFileURL(resolve(root, "web/src/lib/chat", path)).href)}`,
    );
    await writeFile(join(dest, `${name}.ts`), patched);
  }
  return dest;
}
function seedHarness(path: string) {
  const store = new Store(path);
  store.set("coordinator-backend", "tot-t3");
  store.set("preferences", { hapstack: false, motion: false });
  for (let i = 0; i < workload.assignments; i++) {
    const id = `assignment:${i}`;
    const activity = Array.from({ length: workload.activityPerAssignment }, (_, n) => ({
      type: "tool",
      text: body(`${i}:${n}`, 600),
      itemId: `item:${i}:${n}`,
      createdAt: at,
    }));
    store.db
      .prepare(
        "INSERT OR REPLACE INTO work (id,project_id,coordinator_id,request,prompt,status,result,activity,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        "project",
        "fixture",
        `Accepted assignment ${i}`,
        "",
        "completed",
        "Completed synthetic outcome",
        JSON.stringify(activity),
        at,
        at,
      );
    store.set(`work-source:${id}`, { backend: "tot-t3", sessionId: "fixture", threadId: "thread" });
    store.set(`workers:${id}`, [
      { threadId: `worker:${i}`, runId: `run:${i}`, projectId: "project" },
    ]);
  }
  store.close();
}
function seedBackend(path: string) {
  const db = new DatabaseSync(path);
  const project = db.prepare("SELECT project_id FROM projection_projects LIMIT 1").get() as {
    project_id: string;
  };
  assert.ok(project);
  const threadInsert = db.prepare(
    "INSERT OR REPLACE INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,provider_instance_id,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES (?,?,?,?,?,?,?,?,?,?)",
  );
  db.exec("BEGIN");
  const eventInsert = db.prepare(
    "INSERT INTO orchestration_events (event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json,application_event_version) VALUES (?,'thread',?,?,?,?,'server',?,?,2)",
  );
  const versions = new Map<string, number>();
  const append = (type: string, payload: object, threadId = "thread") => {
    const version = versions.get(threadId) ?? 0;
    versions.set(threadId, version + 1);
    eventInsert.run(
      `benchmark:${threadId}:${version}`,
      threadId,
      version,
      type,
      at,
      JSON.stringify(payload),
      JSON.stringify({ applicationEventVersion: 2 }),
    );
  };
  for (let i = 0; i < workload.threads; i++) {
    const id = i === 0 ? "thread" : `settled:${i}`;
    const thread = nativeThread(id, {
      projectId: project.project_id,
      settledAt: i ? at : null,
      settledOverride: i ? "settled" : "active",
      autoSettleDisabledAt: at,
      snoozedUntil: null,
      snoozedAt: null,
      lastVisitedAt: null,
    });
    threadInsert.run(
      id,
      project.project_id,
      thread.title,
      "codex",
      "fixture-provider",
      "approval-required",
      "default",
      at,
      at,
      JSON.stringify(thread),
    );
    append("thread.created", thread, id);
  }
  const runInsert = db.prepare(
    "INSERT OR REPLACE INTO orchestration_v2_projection_runs (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,completed_at,payload_json) VALUES (?,?,?,?,?,?,?,?,?)",
  );
  const itemInsert = db.prepare(
    "INSERT OR REPLACE INTO orchestration_v2_projection_turn_items (turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json) VALUES (?,?,?,?,?,?,?,?)",
  );
  const messageInsert = db.prepare(
    "INSERT OR REPLACE INTO orchestration_v2_projection_messages (message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json) VALUES (?,?,?,?,?,?,?,?)",
  );
  let ordinal = 0;
  for (let turn = 0; turn < workload.turns; turn++) {
    const runId = `run:${turn}`;
    const run = nativeRun(runId, "thread", "completed", { ordinal: turn + 1 });
    runInsert.run(
      runId,
      "thread",
      turn + 1,
      "codex",
      "fixture-provider",
      "completed",
      at,
      at,
      JSON.stringify(run),
    );
    append("run.created", run);
    for (let n = 0; n < workload.toolsPerTurn + 2; n++) {
      const role = n === 0 ? "user" : "assistant";
      const message = n === 0 || n === workload.toolsPerTurn + 1;
      const id = `item:${turn}:${n}`;
      const common = {
        id,
        createdBy: "user",
        creationSource: "web",
        attachments: [],
        threadId: "thread",
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: ++ordinal,
        status: "completed",
        title: id,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
      };
      const payload = message
        ? {
            ...common,
            type: role === "user" ? "user_message" : "assistant_message",
            messageId: id,
            text: body(id, 400),
            streaming: false,
            ...(role === "user" ? { inputIntent: "turn_start" } : {}),
          }
        : {
            ...common,
            type: "command_execution",
            input: `cat fixture-${n}`,
            output: body(id),
            exitCode: 0,
          };
      itemInsert.run(
        id,
        "thread",
        runId,
        ordinal,
        payload.type,
        "completed",
        at,
        JSON.stringify(payload),
      );
      if (message) {
        const record = {
          id,
          threadId: "thread",
          runId,
          nodeId: null,
          createdBy: "user",
          creationSource: "web",
          role,
          text: "text" in payload ? String(payload.text) : "",
          streaming: false,
          attachments: [],
          createdAt: at,
          updatedAt: at,
        };
        append("message.updated", record);
        messageInsert.run(id, "thread", runId, role, 0, at, at, JSON.stringify(record));
      }
      append("turn-item.updated", payload);
      db.prepare(
        "INSERT OR REPLACE INTO orchestration_v2_turn_item_positions (thread_id,turn_item_id,ordinal) VALUES ('thread',?,?)",
      ).run(id, ordinal);
    }
  }
  db.prepare(
    "UPDATE orchestration_v2_projection_metadata SET last_sequence=(SELECT max(sequence) FROM orchestration_events WHERE application_event_version=2 AND aggregate_kind='thread') WHERE projection_name='thread-projections'",
  ).run();
  db.exec("COMMIT");
  const rows = db
    .prepare("SELECT count(*) AS count FROM orchestration_v2_projection_turn_items")
    .get() as { count: number };
  assert.equal(rows.count, workload.turns * (workload.toolsPerTurn + 2));
  const sequence = (
    db
      .prepare(
        "SELECT max(sequence) AS sequence FROM orchestration_events WHERE stream_id='thread'",
      )
      .get() as { sequence: number }
  ).sequence;
  db.close();
  return sequence;
}
async function http(
  port: number,
  path: string,
  cookie = "",
  method = "GET",
  payload?: string,
  hostPort = port,
) {
  return new Promise<{
    status: number;
    bytes: Buffer;
    headers: import("node:http").IncomingHttpHeaders;
    wire: number;
  }>((done, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method,
        agent: false,
        headers: {
          host: `127.0.0.1:${hostPort}`,
          cookie,
          "accept-encoding": "gzip",
          "x-tot-request": "1",
          "x-t3-orchestration-protocol": "2",
          "content-type": "application/json",
          ...(payload ? { "content-length": Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () =>
          done({
            status: res.statusCode!,
            bytes: Buffer.concat(chunks),
            headers: res.headers,
            wire: res.socket?.bytesRead ?? 0,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}
async function shapedPort(target: number) {
  const port = await freePort();
  const sockets = new Set<import("node:net").Socket>();
  const server = createTcpServer((client) => {
    const peer = connect(target, "127.0.0.1");
    sockets.add(client);
    sockets.add(peer);
    for (const [input, output] of [
      [client, peer],
      [peer, client],
    ]) {
      let next = 0;
      const timers = new Set<ReturnType<typeof setTimeout>>();
      input.on("data", (data: Buffer | string) => {
        const bytes = typeof data === "string" ? Buffer.from(data) : data;
        for (let offset = 0; offset < bytes.length; offset += 1250) {
          const chunk = bytes.subarray(offset, offset + 1250);
          next = Math.max(next, performance.now() + 200) + chunk.length / 50;
          const timer = setTimeout(
            () => {
              timers.delete(timer);
              if (!output.destroyed) output.write(chunk);
            },
            Math.max(0, next - performance.now()),
          );
          timers.add(timer);
        }
      });
      input.on("end", () => {
        const timer = setTimeout(
          () => {
            timers.delete(timer);
            output.end();
          },
          Math.max(0, next - performance.now()) + 1,
        );
        timers.add(timer);
      });
      input.on("close", () => {
        sockets.delete(input);
        const timer = setTimeout(
          () => {
            timers.delete(timer);
            output.destroy();
          },
          Math.max(0, next - performance.now()) + 2,
        );
        timers.add(timer);
      });
      input.on("error", () => output.destroy());
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  closeables.push(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });
  return port;
}

try {
  const baseline = await baselineSource();
  const cleanEnv = { ...process.env };
  for (const key of Object.keys(cleanEnv))
    if (/^(T3_|T3CODE_|TOT_)/.test(key)) delete cleanEnv[key];
  cleanEnv.HOME = join(temporary, "home");
  for (const key of [
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "XDG_STATE_HOME",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
  ])
    cleanEnv[key] = join(temporary, key.toLowerCase());
  await mkdir(cleanEnv.HOME, { recursive: true });
  async function backendTransport(name: string) {
    const backend = join(directory, name === "before" ? "backend" : "backend-after");
    const backendPort = await freePort();
    const runtime = join(temporary, `${name}-backend`);
    const backendChild = launch(
      [
        join(backend, "apps/server/src/bin.ts"),
        "--port",
        String(backendPort),
        "--host",
        "127.0.0.1",
        "--base-dir",
        runtime,
        "--no-browser",
        "--auto-bootstrap-project-from-cwd",
        directory,
      ],
      cleanEnv,
      `${name}-backend.log`,
    );
    await ready(backendPort, backendChild, "/.well-known/t3/environment");
    console.error("Backend ready; seeding synthetic workload");
    const sequence = seedBackend(join(runtime, "userdata/statev2.sqlite"));
    const descriptor = await (
      await fetch(`http://127.0.0.1:${backendPort}/.well-known/t3/environment`)
    ).json();
    const grant = JSON.parse(
      execFileSync(
        process.execPath,
        [
          join(backend, "apps/server/src/bin.ts"),
          "auth",
          "pairing",
          "create",
          "--base-dir",
          runtime,
          "--ttl",
          "1h",
          "--json",
        ],
        { cwd: root, env: cleanEnv, encoding: "utf8" },
      ),
    );
    console.error("Pairing fixture browser");
    const session = await http(
      backendPort,
      "/api/auth/browser-session",
      "",
      "POST",
      JSON.stringify({ credential: grant.credential }),
    );
    assert.equal(session.status, 200);
    const cookie = session.headers["set-cookie"]!.map((entry) => entry.split(";")[0]).join("; ");
    const proxyStore = new Store(join(temporary, `${name}-proxy`));
    closeables.push(() => proxyStore.close());
    proxyStore.set("chat-t3-runtime", {
      endpoint: `http://127.0.0.1:${backendPort}`,
      environmentId: descriptor.environmentId,
    } as never);
    for (const part of cookie.split("; "))
      proxyStore.set(`chat-browser:${hash(part)}`, {
        environmentId: descriptor.environmentId,
        deviceId: null,
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      });
    const coordinator = new T3ChatCoordinator(
      proxyStore,
      new T3(proxyStore),
      directory,
      "http://127.0.0.1",
      () => {},
    );
    const native = new NativeWebClient(
      proxyStore,
      coordinator,
      new Pairing(proxyStore, { endpoint: "http://127.0.0.1", localOrigins: new Set() }),
      new Set(),
    );
    closeables.push(() => {
      native.close();
      coordinator.close();
    });
    const proxy = createServer((req, res) => native.http(req, res));
    proxy.on("upgrade", (req, socket, head) => native.upgrade(req, socket, head));
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    servers.push(proxy);
    const proxyPort = (proxy.address() as { port: number }).port;
    const transportPort = shaped ? await shapedPort(proxyPort) : proxyPort;
    return { transportPort, cookie, sequence };
  }
  // The two builds' chat modules are loaded dynamically, so their classes are untyped here.
  const sides: Array<{
    name: string;
    port: number;
    hostPort: number;
    Thread: any;
    Rpc: any;
    transportPort: number;
    cookie: string;
    sequence: any;
  }> = [];
  for (const name of baselineOnly ? ["before"] : ["before", "after"]) {
    const port = await freePort();
    const data = join(temporary, name);
    seedHarness(data);
    const child = launch(
      [join(name === "before" ? baseline : root, "src/server.ts")],
      { ...cleanEnv, TOT_PORT: String(port), TOT_DATA_DIR: data },
      `${name}.log`,
    );
    await ready(port, child);
    console.error(`${name} Tot service ready`);
    const shellPort = shaped ? await shapedPort(port) : port;
    const threadModule = await import(
      pathToFileURL(
        name === "before" ? join(baseline, "thread.ts") : join(root, "web/src/lib/chat/thread.ts"),
      ).href
    );
    const rpcModule = await import(
      pathToFileURL(
        name === "before" ? join(baseline, "rpc.ts") : join(root, "web/src/lib/chat/rpc.ts"),
      ).href
    );
    sides.push({
      name,
      port: shellPort,
      hostPort: port,
      Thread: threadModule.ChatThreadStore,
      Rpc: rpcModule.ChatRpc,
      ...(await backendTransport(name)),
    });
  }
  const cached = new Map();
  async function conversation(side: (typeof sides)[number], resume: "snapshot" | "replay" | null) {
    const { transportPort, cookie, sequence } = side;
    let jsonBytes = 0,
      wsWireBytes = 0,
      parseMs = 0,
      workMs = 0,
      frames = 0;
    let opened: WebSocket | undefined;
    const payloads: string[] = [];
    const origin = `http://127.0.0.1:${transportPort}`;
    const rpc = new side.Rpc({
      origin,
      timeoutMs: 120000,
      fetch: async (url: URL, options: RequestInit) => {
        const result = await http(
          transportPort,
          new URL(url).pathname,
          cookie,
          String(options.method),
          undefined,
        );
        assert.equal(result.status, 200);
        return new Response(new Uint8Array(result.bytes), {
          status: result.status,
          headers: { "content-type": "application/json" },
        });
      },
      socket: (url: string) => {
        const socket = new WebSocket(url, { headers: { cookie }, perMessageDeflate: true });
        opened = socket;
        socket.on("open", () => {
          assert.match(socket.extensions, /permessage-deflate/);
          (socket as WebSocket & { _socket: import("node:net").Socket })._socket.on(
            "data",
            (bytes: Buffer) => {
              wsWireBytes += bytes.length;
            },
          );
        });
        socket.addEventListener("message", (event) => {
          frames++;
          jsonBytes += Buffer.byteLength(String(event.data));
          payloads.push(String(event.data));
        });
        return socket;
      },
    });
    const store = new side.Thread("thread", rpc);
    if (resume) {
      store.receive({
        kind: "snapshot",
        snapshotSequence: resume === "replay" ? sequence - 2 : 0,
        projection:
          resume === "replay"
            ? {
                ...cached.get(side.name).projection,
                messages: cached
                  .get(side.name)
                  .projection.messages.filter(
                    (row: { id: string }) =>
                      row.id !== `item:${workload.turns - 1}:${workload.toolsPerTurn + 1}`,
                  ),
                turnItems: cached
                  .get(side.name)
                  .projection.turnItems.filter(
                    (row: { id: string }) =>
                      row.id !== `item:${workload.turns - 1}:${workload.toolsPerTurn + 1}`,
                  ),
                visibleTurnItems: cached
                  .get(side.name)
                  .projection.visibleTurnItems.filter(
                    (row: { sourceItemId: string }) =>
                      row.sourceItemId !==
                      `item:${workload.turns - 1}:${workload.toolsPerTurn + 1}`,
                  ),
              }
            : cached.get(side.name).projection,
        historyCursor: cached.get(side.name).history.cursor,
        hasMoreHistory: cached.get(side.name).history.hasMore,
        latestLocalTurnOrdinal: cached.get(side.name).history.latestLocalTurnOrdinal,
      });
    }
    const receive = store.receive;
    store.receive = (item: unknown) => {
      const start = performance.now();
      receive(item);
      workMs += performance.now() - start;
    };
    const started = performance.now();
    const live = new Promise<void>((done, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Conversation failed to synchronize")),
        120000,
      );
      const off = store.subscribe(() => {
        if (store.getState().status === "live") {
          clearTimeout(timeout);
          off();
          done();
        }
        if (store.getState().status === "disconnected") {
          clearTimeout(timeout);
          off();
          reject(new Error(store.getState().error));
        }
      });
    });
    store.start();
    try {
      await live;
      const synchronizedAt = performance.now();
      const ms = synchronizedAt - started;
      const parseStart = performance.now();
      for (const payload of payloads) JSON.parse(payload);
      parseMs = performance.now() - parseStart;
      const state = store.getState();
      assert.equal(state.sequence, sequence);
      if (resume !== "replay") {
        assert.ok(state.projection.turnItems.length > 0);
        if (side.name === "after") assert.ok(state.history.hasMore);
        assert.equal(
          state.projection.visibleTurnItems.at(-1).sourceItemId,
          `item:${workload.turns - 1}:${workload.toolsPerTurn + 1}`,
        );
      } else
        assert.equal(
          state.projection.visibleTurnItems.at(-1).sourceItemId,
          `item:${workload.turns - 1}:${workload.toolsPerTurn + 1}`,
        );
      if (resume === null) cached.set(side.name, state);
      const received = payloads.flatMap((payload) => JSON.parse(payload).values ?? []);
      const snapshots = received.filter((item) => item.kind === "snapshot").length;
      const events = received.filter((item) => item.kind === "event").length;
      assert.equal(snapshots, resume === "replay" ? 0 : 1);
      if (resume === "replay") assert.equal(events, 2);
      let historyItems = 0;
      let historyMs = 0;
      if (resume === null && state.history.cursor) {
        const historyStart = performance.now();
        const response = await http(
          transportPort,
          `/api/orchestration/threads/thread/history?cursor=${encodeURIComponent(state.history.cursor)}`,
          cookie,
        );
        assert.equal(response.status, 200);
        const raw =
          response.headers["content-encoding"] === "gzip"
            ? gunzipSync(response.bytes)
            : response.bytes;
        const page = JSON.parse(raw.toString());
        store.prependHistory(state.history.cursor, page);
        historyMs = performance.now() - historyStart;
        historyItems = page.items.length;
        assert.ok(historyItems > 0);
        assert.ok(
          store.getState().projection.visibleTurnItems.length >
            state.projection.visibleTurnItems.length,
        );
        while (store.getState().history.cursor) {
          const cursor = store.getState().history.cursor;
          const response = await http(
            transportPort,
            `/api/orchestration/threads/thread/history?cursor=${encodeURIComponent(cursor)}`,
            cookie,
          );
          assert.equal(response.status, 200);
          const raw =
            response.headers["content-encoding"] === "gzip"
              ? gunzipSync(response.bytes)
              : response.bytes;
          const page = JSON.parse(raw.toString());
          assert.ok(page.items.length > 0);
          assert.notEqual(page.nextCursor, cursor);
          store.prependHistory(cursor, page);
        }
        const recovered = store.getState().projection.visibleTurnItems;
        assert.equal(recovered.length, workload.turns * (workload.toolsPerTurn + 2));
        assert.equal(
          new Set(recovered.map((row: { sourceItemId: string }) => row.sourceItemId)).size,
          recovered.length,
        );
        assert.equal(recovered[0].sourceItemId, "item:0:0");
      }
      return {
        ms,
        synchronizedAt,
        jsonBytes,
        wsWireBytes,
        parseMs,
        workMs,
        frames,
        visibleItems: state.projection.visibleTurnItems.length,
        cursor: state.history.cursor,
        historyItems,
        historyMs,
        snapshots,
        events,
        newestItem: hash(JSON.stringify(state.projection.visibleTurnItems.at(-1)?.item ?? null)),
      };
    } finally {
      store.close();
      opened?.terminate();
    }
  }
  const output: Record<string, unknown>[] = [];
  for (let run = 0; run < runs; run++)
    for (const side of sides) {
      const start = performance.now();
      const response = await http(
        side.port,
        "/api/state?native=1",
        "",
        "GET",
        undefined,
        side.hostPort,
      );
      assert.equal(response.status, 200);
      const shellTransferMs = performance.now() - start;
      const raw =
        response.headers["content-encoding"] === "gzip"
          ? gunzipSync(response.bytes)
          : response.bytes;
      const parseStart = performance.now();
      const shell = JSON.parse(raw.toString());
      const shellParseMs = performance.now() - parseStart;
      assert.equal(shell.work.length, workload.assignments);
      const cold = await conversation(side, null);
      const coldMs = cold.synchronizedAt - start;
      const reconnectStart = performance.now();
      const reload = await http(
        side.port,
        "/api/state?native=1",
        "",
        "GET",
        undefined,
        side.hostPort,
      );
      assert.equal(reload.status, 200);
      const reloadRaw =
        reload.headers["content-encoding"] === "gzip" ? gunzipSync(reload.bytes) : reload.bytes;
      assert.equal(JSON.parse(reloadRaw.toString()).work.length, workload.assignments);
      const reset = await conversation(side, "snapshot");
      const reconnectMs = reset.synchronizedAt - reconnectStart;
      const replay = await conversation(side, "replay");
      const entry = {
        side: side.name,
        run,
        shellJsonBytes: raw.length,
        shellEncodedBytes: response.bytes.length,
        shellTransferMs,
        shellParseMs,
        coldMs,
        reconnectMs,
        cold,
        reset,
        replay,
      };
      output.push(entry);
      console.log(JSON.stringify(entry));
    }
  if (!baselineOnly) {
    const before = output.find((entry) => entry.side === "before")! as {
      cold: { newestItem: string };
    };
    const after = output.find((entry) => entry.side === "after")! as {
      cold: { newestItem: string };
    };
    assert.equal(before.cold.newestItem, after.cold.newestItem);
  }
  const sourceSha256 = Object.fromEntries(
    await Promise.all(
      [
        "src/state-feed.ts",
        "web/src/lib/chat/thread.ts",
        "backend/apps/server/src/orchestration-v2/ProjectionStore.ts",
        "backend/apps/server/src/orchestration-v2/threadHistoryPaging.ts",
        "backend/apps/server/src/orchestration-v2/ThreadStream.ts",
        "backend/apps/server/src/ws.ts",
        "scripts/benchmark-connect.ts",
        "scripts/prepare-connect-benchmark.ts",
      ].map(async (path) => [path, hash(await readFile(join(root, path)))]),
    ),
  );
  const result = {
    base,
    sourceSha256,
    fixtureSha256: hash(JSON.stringify(workload)),
    head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    node: process.version,
    cores: availableParallelism(),
    load: loadavg(),
    workload,
    shaped,
    runs,
    errors: 0,
    output,
  };
  await writeFile(
    join(
      directory,
      process.env.BENCH_PROFILE === "1"
        ? "profile-run.json"
        : shaped
          ? "shaped.json"
          : baselineOnly
            ? "baseline.json"
            : "comparison.json",
    ),
    JSON.stringify(result, null, 2) + "\n",
  );
} finally {
  for (const close of closeables.reverse()) close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  for (const child of children) child.kill("SIGTERM");
  await Promise.all(
    children.map((child) => (child.exitCode !== null ? undefined : once(child, "exit"))),
  );
  await rm(temporary, { recursive: true, force: true });
}
