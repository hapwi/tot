import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createServer } from "node:net";
import { createServer as httpServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, writeFile, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTerminalPreviewRelay } from "../src/chat/terminal-preview-relay.ts";
import { once } from "node:events";
import { AgentTerminals, previewEnvironment } from "../src/chat/agent-terminals.ts";
import type { T3ChatClient } from "../src/chat/t3-client.ts";
import type { ChatMethods } from "../src/shared/chat-contracts.ts";
import { previewRoutes } from "../src/private-network.ts";

test("live pages resolve private proxy and same-port links for running owners", async (t) => {
  const host = "workstation.example.ts.net";
  const ip = "100.64.0.7";
  const routes = previewRoutes(host, {
    TCP: {
      8443: { HTTPS: true },
      443: { HTTPS: true },
      3009: { HTTP: true },
      3407: { HTTPS: true },
    },
    Web: {
      [`${host}:8443`]: { Handlers: { "/dev": { Proxy: "http://127.0.0.1:3000" } } },
      [`${host}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3003" } } },
      [`${host}:3009`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3999" } } },
      [`${host}:3407`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3407" } } },
    },
    AllowFunnel: { [`${host}:443`]: true },
  }, ip);
  assert.deepEqual(
    routes.routes.map(({ url }) => url),
    [`https://${host}:8443/dev`, `http://${host}:3009/`, `https://${host}:3407/`],
  );
  const owner = (threadId: string, name: string, status = "running") => ({
    threadId,
    status,
    terminalId: `tot-agent:${name}:00000000-0000-0000-0000-000000000000`,
  });
  const next = owner("worker", "next-dev");
  const second = owner("bot", "preview");
  const thanksgiving = owner("bot", "thanksgiving-preview");
  const stopped = owner("worker", "stopped", "exited");
  const listening = (port: number, terminal: typeof next | null, pid: number | null = null) => ({
    url: `http://127.0.0.1:${port}/`,
    terminal,
    pid,
  });
  const request = t.mock.fn(
    (
      method: string,
      _input: unknown,
      options: {
        onItem: (value: unknown) => void;
        signal: AbortSignal;
      },
    ) => {
      options.onItem(
        method === "subscribeTerminalMetadata"
          ? { type: "snapshot", terminals: [next, second, thanksgiving, stopped] }
          : {
              servers: [
                listening(3000, next),
                listening(3001, second),
                listening(3002, stopped),
                listening(3003, next),
                listening(3004, null),
                listening(3005, thanksgiving),
                listening(3009, next),
                listening(3407, null, process.pid),
              ],
            },
      );
      return new Promise<void>((resolve) =>
        options.signal.addEventListener("abort", () => resolve()),
      );
    },
  );
  const fetch = t.mock.method(globalThis, "fetch", (url: URL) => {
    if (url.port === "3003" && url.hostname === host) return Promise.resolve(new Response(null, { status: 403 }));
    const titles: Record<string, string> = {
      "3001": "NFL Pick&#x27;em &amp; Picks | Home",
      "3005": "NFL Pick&#x27;em &amp; Picks | Home",
      "8443": "Project preview",
      "3407": "The Wellness Current",
    };
    return Promise.resolve(
      new Response(titles[url.port] ? `<title>${titles[url.port]}</title>` : null, {
        status: 200,
        headers: { "content-type": titles[url.port] ? "text/html" : "application/json" },
      }),
    );
  });
  const service = new AgentTerminals(
    {
      request,
      shellSnapshot: async () => ({
        projects: [
          { id: "wellness", title: "Wellness", workspaceRoot: "/unrelated" },
          { id: "nfl", title: "NFL Pick'em", workspaceRoot: "/nfl" },
        ],
        threads: [
          { id: "worktree", projectId: "wellness", worktreePath: process.cwd() },
          { id: "bot", projectId: "nfl" },
        ],
      }),
    } as unknown as T3ChatClient,
    {
      previewRoutes: async () => routes,
    },
  );
  const proxy = { name: "Project preview", url: `https://${host}:8443/dev` };
  const direct = { name: "NFL Pick'em & Picks", url: `http://${host}:3001/`, projectId: "nfl" };
  const preview = { name: "Thanksgiving preview", url: `http://${host}:3005/`, projectId: "nfl" };
  const configured = {
    name: "The Wellness Current",
    url: `https://${host}:3407/`,
    projectId: "wellness",
  };
  const worktreePages =
    process.platform === "linux" || process.platform === "darwin" ? [configured] : [];
  const raw =
    "Preview [open](http://localhost:3001/pool?q=1#picks). Keep `http://localhost:3001` and http://localhost.example.com.";
  assert.deepEqual(
    await Promise.all([
      service.pages(),
      service.pages("worker"),
      service.pages(undefined, new Set(["bot"]), 3001),
      service.pages("worktree"),
      service.sharePreviewLinks(raw, "bot"),
      service.sharePreviewLinks(raw, "another-thread", "nfl"),
      service.sharePreviewLinks(raw, "unrelated"),
      service.browserPreviewUrl("http://127.0.0.1:3001/pool?q=1#picks", "bot"),
      service.browserPreviewUrl("http://localhost:3001/preview", "different", "nfl"),
      service.browserPreviewUrl("http://127.0.0.1:3000/players", "worker"),
      service.browserPreviewUrl("http://192.0.2.4:3001/pool", "bot"),
      service.sharePreviewLinks(`http://${ip}:3001/game vs http://100.64.0.8:3001/game`, "bot"),
    ]),
    [
      [proxy, direct, preview, ...worktreePages],
      [proxy],
      [direct],
      worktreePages,
      raw.replace("http://localhost:3001/pool", `http://${host}:3001/pool`),
      raw.replace("http://localhost:3001/pool", `http://${host}:3001/pool`),
      raw,
      `http://${host}:3001/pool?q=1#picks`,
      `http://${host}:3001/preview`,
      `https://${host}:8443/dev/players`,
      "http://192.0.2.4:3001/pool",
      `http://${host}:3001/game vs http://100.64.0.8:3001/game`,
    ],
  );
  assert.equal(request.mock.callCount(), 2);
  assert.deepEqual(
    fetch.mock.calls.map(({ arguments: [url] }) => new URL(String(url)).port).sort(),
    ["3001", "3003", "3005", ...worktreePages.map(() => "3407"), "8443"],
  );
  await assert.rejects(service.browserPreviewUrl("http://localhost:6666/", "bot"), /no verified Tailnet link/);
});

test("a private terminal relay serves only the original process and closes with its terminal", async (t) => {
  let requests = 0;
  const server = httpServer((_request, response) => {
    requests++;
    response.end("fixture");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  let owned = true;
  const relay = await openTerminalPreviewRelay("127.0.0.1", "127.0.0.1", address.port,
    async (address) => owned && address === "127.0.0.1", 0);
  const url = `http://127.0.0.1:${relay.port}/`;
  try {
    const response = await fetch(url, { headers: { Connection: "close" } });
    assert.equal(await response.text(), "fixture");
    owned = false;
    await assert.rejects(fetch(url));
    assert.equal(requests, 1);
  } finally {
    relay.close();
  }
  await assert.rejects(fetch(url));
});

for (const [protocol, bind] of [["https+insecure", "127.0.0.1"], ["http", "0.0.0.0"]] as const) {
  test(`a private proxy lists only a working project page when discovery misses ${protocol} on ${bind}`, {
    skip: process.platform !== "linux" && process.platform !== "darwin",
  }, async (t) => {
    const listener = createServer();
    listener.listen(0, bind);
    await once(listener, "listening");
    t.after(() => listener.close());
    const address = listener.address();
    assert.ok(address && typeof address === "object");
    const host = "workstation.example.ts.net";
    const routes = previewRoutes(host, {
      TCP: { 9460: { HTTPS: true } },
      Web: { [`${host}:9460`]: { Handlers: { "/": { Proxy: `${protocol}://127.0.0.1:${address.port}` } } } },
    });
    const url = `https://${host}:9460/`;
    let status = 200;
    const fetch = t.mock.method(globalThis, "fetch", (_url: URL) =>
      Promise.resolve(new Response("<title>Pick’em</title>", { status, headers: { "content-type": "text/html" } })));
    let root = process.cwd();
    const service = new AgentTerminals({
      request: async (method: string, _input: unknown, { onItem }: { onItem: (data: unknown) => void }) =>
        onItem(method === "subscribeTerminalMetadata" ? { type: "snapshot", terminals: [] } : { servers: [] }),
      shellSnapshot: async () => ({ projects: [{ id: "nfl", title: "Pick’em", workspaceRoot: root }], threads: [] }),
    } as unknown as T3ChatClient, { previewRoutes: async () => routes });
    assert.deepEqual(await service.pages(), [{ name: "Pick’em", url, projectId: "nfl" }]);
    assert.deepEqual(await service.pages(undefined, new Set(), undefined, "other"), []);
    status = 500;
    assert.deepEqual(await service.pages(), []);
    assert.deepEqual(fetch.mock.calls.map(({ arguments: args }) => String(args[0])), [url, url, url]);
    root = "/unrelated-project";
    status = 200;
    assert.deepEqual(await service.pages(), []);
    assert.equal(fetch.mock.callCount(), 3);
  });
}

test("a registered project's own dev server is listed at its direct tailnet address without a route", {
  skip: process.platform !== "linux" && process.platform !== "darwin",
}, async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "tot-live-page-project-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  // A dev server started from the project's own shell, listening on every interface like Next.
  const child = spawn(
    process.execPath,
    ["-e", "const s=require('node:http').createServer((q,r)=>r.end('ok'));s.listen(0,'0.0.0.0',()=>console.log(s.address().port))"],
    { cwd: root, stdio: ["ignore", "pipe", "ignore"] },
  );
  t.after(() => child.kill());
  const [line] = (await once(child.stdout!, "data")) as [Buffer];
  const port = Number(String(line).trim());
  const host = "workstation.example.ts.net";
  // Configured routes elsewhere neither cover this port nor stop direct discovery.
  let routes = previewRoutes(host, {
    TCP: { 8443: { HTTPS: true } },
    Web: { [`${host}:8443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3999" } } } },
  }, "100.64.0.7");
  const url = `http://${host}:${port}/`;
  const fetch = t.mock.method(globalThis, "fetch", (target: URL) =>
    Promise.resolve(String(target) === url
      ? new Response("<title>2026 NFL Pick&#x27;em Pool</title>", { headers: { "content-type": "text/html" } })
      : new Response(null, { status: 404 })));
  let projectRoot = root;
  let servers = [{ url: `http://localhost:${port}`, pid: child.pid, terminal: null }];
  const service = new AgentTerminals({
    request: async (method: string, _input: unknown, { onItem }: { onItem: (data: unknown) => void }) =>
      onItem(method === "subscribeTerminalMetadata" ? { type: "snapshot", terminals: [] } : { servers }),
    shellSnapshot: async () => ({
      projects: [{ id: "nfl", title: "NFL Pick'em", workspaceRoot: projectRoot }],
      threads: [],
    }),
  } as unknown as T3ChatClient, { previewRoutes: async () => routes });

  assert.deepEqual(await service.pages(), [{ name: "2026 NFL Pick'em Pool", url, projectId: "nfl" }]);
  assert.deepEqual(fetch.mock.calls.map(({ arguments: args }) => String(args[0])), [url]);

  // An unregistered directory, Tot's own process, or a port Tailscale serves stays unlisted.
  projectRoot = "/unrelated-project";
  assert.deepEqual(await service.pages(), []);
  projectRoot = root;
  servers = [{ url: `http://localhost:${port}`, pid: process.pid, terminal: null }];
  assert.deepEqual(await service.pages(), []);
  servers = [{ url: `http://localhost:${port}`, pid: child.pid, terminal: null }];
  routes = { ...routes, ports: new Set([...routes.ports, String(port)]) };
  assert.deepEqual(await service.pages(), []);
  assert.equal(fetch.mock.callCount(), 1);
});

test("Live pages finds an interface-bound HTTP preview for its bot and worker, not another project", {
  skip: process.platform !== "linux",
}, async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "tot-live-page-interface-")));
  const launch = async (ip: string, title = "fixture") => {
    const child = spawn(process.execPath, ["-e",
      "const [ip,title]=process.argv.slice(1);process.title=title;const s=require('node:http').createServer((q,r)=>{r.setHeader('Content-Type','text/html');r.end('<title>Worker preview</title>')});s.listen(0,ip,()=>console.log(s.address().port))",
      ip, title,
    ], { cwd: root, stdio: ["ignore", "pipe", "ignore"] });
    t.after(async () => { child.kill(); await once(child, "exit"); });
    const [line] = (await once(child.stdout!, "data")) as [Buffer];
    return Number(String(line).trim());
  };
  const ip = "127.0.0.2";
  const port = await launch(ip);
  const loopbackPort = await launch("127.0.0.1");
  // Keep the closing parenthesis within Linux's 15-byte comm limit. Bookworm's
  // lsof skips processes whose truncated names have unmatched parentheses.
  const nextPort = await launch("0.0.0.0", "next-server (1)");
  const unknownPort = await launch("0.0.0.0");
  t.after(() => rm(root, { recursive: true, force: true }));
  const host = "fixture.example.ts.net";
  const fetchHttp = globalThis.fetch;
  const fetch = t.mock.method(globalThis, "fetch", (url: URL) => {
    assert.equal(url.hostname, host);
    assert.equal(url.protocol, "http:");
    const address = new URL(url);
    address.hostname = ip;
    return fetchHttp(address);
  });
  const service = new AgentTerminals({
    request: async (method: string, _input: unknown, { onItem }: { onItem: (data: unknown) => void }) =>
      onItem(method === "subscribeTerminalMetadata" ? { type: "snapshot", terminals: [] } : { servers: [] }),
    shellSnapshot: async () => ({
      projects: [{ id: "site", title: "Site", workspaceRoot: "/registered-site" }],
      threads: [{ id: "worker", projectId: "site", worktreePath: root }],
    }),
  } as unknown as T3ChatClient, {
    previewRoutes: async () => previewRoutes(host, {}, ip),
  });
  const link = { name: "Worker preview", url: `http://${host}:${port}/`, projectId: "site" };
  assert.deepEqual(await service.pages("worker", undefined, port), [link]);
  assert.deepEqual(await service.pages(undefined, new Set(["worker"]), port, "site"), [link]);
  assert.deepEqual(await service.pages("another-worker", undefined, port), []);
  assert.deepEqual(await service.pages(undefined, new Set(), port, "other-project"), []);
  assert.deepEqual(await service.pages("worker", undefined, loopbackPort), []);
  assert.equal(await service.browserPreviewUrl(`http://${ip}:${port}/tot`, "worker"),
    `http://${host}:${port}/tot`);
  const next = { ...link, url: `http://${host}:${nextPort}/` };
  assert.deepEqual(await service.pages("worker", undefined, nextPort), [next]);
  assert.deepEqual(await service.pages("worker", undefined, unknownPort), []);
  assert.deepEqual(new Set(fetch.mock.calls.map(({ arguments: [url] }) => String(url))), new Set([link.url, next.url]));
});

test("the terminal menu inventory follows one native lifecycle stream", async () => {
  type Event = ChatMethods["subscribeTerminalMetadata"]["event"];
  let receive!: (event: Event) => void;
  const calls: string[] = [];
  const rpc = {
    request: (
      method: string,
      _input: unknown,
      options: { onItem: typeof receive; signal: AbortSignal },
    ) => {
      calls.push(method);
      receive = options.onItem;
      return new Promise<void>((resolve) =>
        options.signal.addEventListener("abort", () => resolve()),
      );
    },
  };
  const service = new AgentTerminals(rpc as unknown as T3ChatClient);
  let updates = 0;
  const stop = service.watch(() => updates++);
  try {
    receive({ type: "snapshot", terminals: [] });
    const row = {
      threadId: "owner",
      terminalId: "tot-agent:dev:00000000-0000-0000-0000-000000000000",
      cwd: "/project",
      worktreePath: null,
      status: "starting" as const,
      exitCode: null,
      exitSignal: null,
      pid: null,
      hasRunningSubprocess: false,
      label: "dev",
      updatedAt: "",
    };
    receive({ type: "upsert", terminal: row });
    assert.equal(await service.runningCount(), 1);
    receive({ type: "upsert", terminal: { ...row, status: "exited", exitCode: 0 } });
    assert.equal(await service.runningCount(), 0);
    assert.equal(service.current()[0]?.exitCode, 0);
    receive({ type: "remove", threadId: row.threadId, terminalId: row.terminalId });
    assert.deepEqual(service.current(), []);
    assert.equal(updates, 4);
    assert.deepEqual(calls, ["subscribeTerminalMetadata"]);
  } finally {
    stop();
  }
});

test("a project bot can directly start its checkout server and manage same-project terminals", async () => {
  const rows: Record<string, unknown>[] = [];
  const calls: { name: string; arg: Record<string, unknown> }[] = [];
  let shellReads = 0;
  const rpc = {
    shellSnapshot: async () => {
      shellReads++;
      return {
        threads: [
          { id: "worker", projectId: "project" },
          { id: "project-bot", projectId: "project" },
          { id: "other", projectId: "other-project" },
        ],
        projects: [],
      };
    },
    projectSnapshot: async () => [{ id: "project", workspaceRoot: "/project" }],
    request: async (
      name: string,
      arg: Record<string, unknown>,
      opts: { onItem?: (v: unknown) => void },
    ) => {
      calls.push({ name, arg });
      if (name === "orchestration.getThreadProjection")
        return {
          thread: {
            id: arg.threadId,
            projectId: "project",
            worktreePath: "/integration",
            runtimeMode: arg.threadId === "reader" ? "approval-required" : "full-access",
            interactionMode: "default",
          },
        };
      if (name === "subscribeTerminalMetadata")
        opts.onItem?.({ type: "snapshot", terminals: rows });
      if (name === "terminal.open") rows.push({ ...arg, status: "running" });
      if (name === "terminal.close" || name === "terminal.observe") {
        const index = rows.findIndex(
          (r) => r.terminalId === arg.terminalId && r.threadId === arg.threadId,
        );
        if (index === -1) throw new Error("Terminal not found on this thread.");
        if (name === "terminal.close") rows.splice(index, 1);
        else
          opts.onItem?.({
            type: "snapshot",
            snapshot: { history: "ready", status: "running", exitCode: null },
          });
      }
    },
  };
  const service = new AgentTerminals(rpc as unknown as T3ChatClient);
  const session = (id: string, mode = "full-access") =>
    ({
      thread: {
        id,
        projectId: "project",
        worktreePath: "/checkout",
        runtimeMode: mode,
        interactionMode: "default",
      },
    }) as ChatMethods["orchestration.getThreadProjection"]["output"];
  const start = { action: "start", name: "Web preview", command: "npm run dev" };
  const invoke = (args: Record<string, unknown>, id = "worker", parent = false) =>
    service.call(session(id), args, parent, () => {});
  await assert.rejects(
    service.call(session("reader", "approval-required"), start, false, () => {}),
    /full-access/,
  );
  const first = invoke(start);
  await assert.rejects(invoke({ ...start, name: "Another title", command: "vp run dev --host 0.0.0.0" }), /starting/);
  await assert.rejects(invoke(start), /starting/);
  await first;
  await invoke(start);
  assert.equal(calls.filter((c) => c.name === "terminal.write").length, 1);
  assert.equal(rows[0]?.cwd, "/checkout");
  const renamed = await invoke({ ...start, name: "Daily Golf 3D preview", command: "vp run dev --host example.ts.net --port 5174" });
  assert.deepEqual(renamed, { threadId: "worker", terminalId: rows[0]?.terminalId, status: "running", reused: true });
  assert.equal(calls.filter((c) => c.name === "terminal.write").length, 1);
  rows.push({ terminalId: "user-shell", status: "running" }, { ...rows[0], status: "exited" });
  assert.equal(await service.runningCount(), 1);
  rows.splice(1);
  const target = { threadId: "worker", terminalId: rows[0]?.terminalId };
  assert.deepEqual(await invoke({ action: "list" }, "persona"), []);
  assert.equal((await service.list()).length, 1);
  assert.deepEqual(await invoke({ ...target, action: "read" }), {
    status: "running",
    output: "ready",
    exitCode: null,
  });
  const byId = { terminalId: target.terminalId };
  const read = { ...byId, action: "read" };
  assert.deepEqual(await invoke(read, "Tot", true), {
    status: "running",
    output: "ready",
    exitCode: null,
  });
  assert.deepEqual(calls.at(-1)?.arg, target);
  await assert.rejects(invoke(read, "persona"), /Terminal not found on this thread/);
  rows.push({ ...rows[0], threadId: "other" });
  await assert.rejects(invoke(read, "Tot", true), /matches more than one thread/);
  const fromBot = (args: Record<string, unknown>) =>
    service.call(session("project-bot"), args, false, () => {}, "project");
  assert.deepEqual(await fromBot({ ...start, name: "Shared app" }), renamed);
  assert.equal(calls.filter((c) => c.name === "terminal.write").length, 1);
  const bot = session("project-bot");
  bot.thread.worktreePath = null;
  const direct = await service.call(bot, { ...start, name: "Project app" }, false, () => {}, "project");
  assert.equal(rows.at(-1)?.cwd, "/project");
  assert.ok("terminalId" in direct);
  await service.call(bot, { action: "stop", threadId: bot.thread.id, terminalId: direct.terminalId }, false, () => {}, "project");
  const beforeList = shellReads;
  assert.equal(((await fromBot({ action: "list" })) as unknown[]).length, 1);
  assert.equal(shellReads - beforeList, 1);
  assert.deepEqual(await fromBot(read), { status: "running", output: "ready", exitCode: null });
  await assert.rejects(fromBot({ ...read, threadId: "other" }), /owned by this thread/);
  rows.pop();
  await assert.rejects(invoke({ ...target, action: "stop" }, "persona"), /owned by this thread/);
  const restart = { ...target, action: "restart", command: "dev-preview", interactiveShell: true };
  await assert.rejects(invoke(restart, "persona"), /owned by this thread/);
  await assert.rejects(
    service.call(session("Tot", "approval-required"), restart, true, () => {}),
    /full-access/,
  );
  await assert.rejects(invoke({ ...restart, threadId: "other" }, "Tot", true), /no longer exists/);
  const restarting = invoke({ ...restart, threadId: undefined }, "Tot", true);
  await assert.rejects(invoke(restart, "Tot", true), /restarting/);
  assert.deepEqual(await restarting, { ...target, status: "restarted" });
  assert.equal(calls.filter((call) => call.name === "terminal.restart").length, 1);
  assert.equal(calls.find((call) => call.name === "terminal.restart")?.arg.cwd, "/checkout");
  assert.deepEqual(calls.at(-1)?.arg, { ...target, data: `exec "$SHELL" -ic 'dev-preview'\r` });
  await assert.rejects(
    service.call(session("Tot", "approval-required"), { ...byId, action: "stop" }, true, () => {}),
    /full-access/,
  );
  assert.deepEqual(await invoke({ ...byId, action: "stop" }, "Tot", true), { closed: true });
  assert.equal(rows.length, 0);
  await assert.rejects(invoke(read, "Tot", true), /no longer exists/);
  await assert.rejects(
    invoke({ ...start, threadId: "preview" }, "persona"),
    /owned by this thread/,
  );
  await assert.rejects(invoke({ ...start, threadId: "reader" }, "Tot", true), /full-access/);
  await invoke({ ...start, threadId: "preview" }, "Tot", true);
  await invoke({ ...start, threadId: "preview" }, "Tot", true);
  assert.deepEqual(
    rows.map((row) => [row.threadId, row.cwd]),
    [["preview", "/integration"]],
  );
  rows[0]!.status = "exited";
  await invoke({ ...start, threadId: "preview", command: "vp run build" }, "Tot", true);
  assert.equal(calls.at(-2)?.name, "terminal.restart");
  assert.equal(calls.at(-1)?.arg.terminalId, rows[0]!.terminalId);
  assert.match(String(calls.at(-1)?.arg.data), /vp run build/);
  await assert.rejects(service.stop("worker", undefined), /managed terminal/);
});

test("a saved script starts in the exact worker checkout and Plan never runs it", async (t) => {
  const { execFileSync } = await import("node:child_process");
  const dir = await mkdtemp(join(tmpdir(), "tot-script-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const worktree = await realpath(dir);
  const thread = { id: "worker", projectId: "project", worktreePath: worktree,
    interactionMode: "default", runtimeMode: "full-access" };
  let cwd = "";
  let stdout = "";
  const terminal = new AgentTerminals({
    projectSnapshot: async () => [{ id: "project", workspaceRoot: "/registered" }],
    previewScripts: async () => [{ id: "check", name: "Check", command: "printf '%s:%s' ok \"$PWD\"" }],
    request: async (method: string, input: { cwd: string; data: string },
      options?: { onItem: (value: unknown) => void; signal: AbortSignal }) => {
      if (method === "subscribeTerminalMetadata") {
        options!.onItem({ type: "snapshot", terminals: [] });
        return;
      }
      if (method === "terminal.open") cwd = input.cwd;
      else if (method === "terminal.write")
        stdout = execFileSync("/bin/sh", ["-c", input.data.trim()], { encoding: "utf8", cwd });
      else assert.fail("Unexpected terminal RPC " + method);
    },
  } as unknown as T3ChatClient);
  const projection = { thread } as unknown as Parameters<AgentTerminals["call"]>[0];
  assert.deepEqual(await terminal.call(projection, { action: "scripts" }, false, () => {}), {
    threadId: "worker", scripts: [{ id: "check", name: "Check" }],
  });
  await terminal.call(projection, { action: "start", scriptId: "check" }, false, () => {});
  assert.equal(stdout, "ok:" + worktree);
  thread.interactionMode = "plan";
  await assert.rejects(terminal.call(projection, { action: "start", scriptId: "check" }, false, () => {}), /full-access execution/);
});

test("preview environment fills missing development settings only in the same repo", async t => {
  const root = await mkdtemp(join(tmpdir(), "tot-env-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", root]);
  const cwd = join(root, "preview");
  await mkdir(cwd);
  await writeFile(join(root, ".env.local"), "CONVEX_DEPLOYMENT=dev:test\nNEXT_PUBLIC_CONVEX_URL=https://test\nPATH=bad\nCONVEX_DEPLOY_KEY=private");
  await writeFile(join(cwd, ".env.local"), "NEXT_PUBLIC_CONVEX_URL=https://override");
  for (const command of ["cvx", "npm run dev", "npx convex dev"])
    assert.deepEqual(await previewEnvironment(root, cwd, command), { env: { CONVEX_DEPLOYMENT: "dev:test" } });
  assert.deepEqual(await previewEnvironment(root, cwd, "cvx && env"), {});
  execFileSync("git", ["init", "-q", cwd]);
  assert.deepEqual(await previewEnvironment(root, cwd, "cvx"), {});
});

test("passive live-page polling shares work and failures do not poison the cache", async (t) => {
  const service = new AgentTerminals({} as T3ChatClient);
  let scans = 0;
  let now = 1;
  t.mock.method(Date, "now", () => now);
  t.mock.method(service, "pages", async () => {
    if (++scans === 1) throw new Error("offline");
    return [];
  });
  await assert.rejects(service.livePages(), /offline/);
  await Promise.all([service.livePages(), service.livePages()]);
  await service.livePages();
  assert.equal(scans, 2);
  await service.pages("worker");
  assert.equal(scans, 3);
  now += 10_000;
  await service.livePages();
  assert.equal(scans, 4);
});

const idlePlatform = { skip: !["linux", "darwin"].includes(process.platform) };

async function previewFixture(t: TestContext, web = true) {
  const root = await mkdtemp(join(tmpdir(), "tot-idle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const child = spawn(process.execPath, ["-e", `
    const s = ${web
      ? 'require("node:http").createServer((req, res) => res.end("preview"))'
      : 'require("node:net").createServer(socket => socket.end("queue"))'};
    s.listen(0, "127.0.0.1", () => console.log(s.address().port));
  `]);
  t.after(() => { child.kill(); });
  const port = Number((await once(child.stdout, "data"))[0]);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const project = { active: false, queued: false, wakeAfterSnapshot: false };
  const rows: Record<string, unknown>[] = [];
  const closed: Record<string, unknown>[] = [];
  let starts = 0;
  const owner = { id: "worker", projectId: "p", runtimeMode: "full-access", interactionMode: "default" };
  const rpc = {
    shellSnapshot: async () => {
      const threads = [
        { ...owner, activeRunId: project.active ? "run" : null },
        { id: "sibling", projectId: "p", status: project.queued ? "queued" : "completed" },
      ];
      if (project.wakeAfterSnapshot) project.active = true;
      return { threads };
    },
    projectSnapshot: async () => [{ id: "p", workspaceRoot: root }],
    request: async (name: string, arg: Record<string, unknown>,
      opts: { onItem: (v: unknown) => void; signal: AbortSignal }) => {
      if (name === "subscribeTerminalMetadata") {
        opts.onItem({ type: "snapshot", terminals: rows });
        return new Promise<void>(resolve => opts.signal.addEventListener("abort", () => resolve()));
      }
      if (name === "terminal.open") {
        starts++;
        rows.push({ ...arg, status: "running", pid: child.pid, updatedAt: new Date().toISOString() });
      }
      if (name === "terminal.close") {
        closed.push(arg);
        rows.length = 0;
      }
    },
  };
  const terminals = new AgentTerminals(rpc as unknown as T3ChatClient);
  t.after(terminals.watch(() => {}));
  const start = (command = "vite", keepAlive = false) =>
    terminals.call({ thread: owner } as ChatMethods["orchestration.getThreadProjection"]["output"],
      { action: "start", name: "dev", command, keepAlive }, false, () => {});
  const sweep = async (minutes: number) => {
    t.mock.timers.tick(minutes * 60_000);
    await terminals.suspendIdlePreviews();
  };
  return { start, sweep, closed, project, port, root, now, pid: child.pid, get starts() { return starts; } };
}

test("idle previews require a quiet listener and project, keep logs and restart on demand", idlePlatform, async (t) => {
  const fixture = await previewFixture(t);
  const { start, sweep, closed, project, port, now, pid } = fixture;
  await start();
  await sweep(2);
  await sweep(44);
  assert.equal(closed.length, 0);
  project.active = true;
  await sweep(2);
  project.active = false;
  project.queued = true;
  await sweep(46);
  assert.equal(closed.length, 0);
  project.queued = false;
  const { connect } = await import("node:net");
  const client = connect(port, "127.0.0.1");
  t.after(() => { client.destroy(); });
  await once(client, "connect");
  await sweep(46);
  assert.equal(closed.length, 0);
  client.destroy();
  await once(client, "close");
  await sweep(46);
  assert.equal(closed.length, 0);
  await sweep(45);
  assert.deepEqual(closed, [{ threadId: "worker", terminalId: closed[0]?.terminalId,
    ifPid: pid, ifUpdatedAt: new Date(now).toISOString(), deleteHistory: false }]);
  await start("vite", true);
  assert.equal(fixture.starts, 2);
  await sweep(2);
  await sweep(60);
  assert.equal(closed.length, 1);
});

test("idle previews leave a non-web dev script running even with a single quiet TCP listener", idlePlatform, async (t) => {
  const { root, start, sweep, closed } = await previewFixture(t, false);
  await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { dev: "node queue.js" } }));
  await start("npm run dev");
  await sweep(2);
  await sweep(46);
  assert.equal(closed.length, 0);
});

test("idle previews recheck project work after inspecting the listener", idlePlatform, async (t) => {
  const { start, sweep, closed, project } = await previewFixture(t);
  await start();
  await sweep(2);
  project.wakeAfterSnapshot = true;
  await sweep(45);
  assert.equal(project.active, true);
  assert.equal(closed.length, 0);
  project.active = project.wakeAfterSnapshot = false;
  await sweep(45);
  assert.equal(closed.length, 1);
});

test("idle previews give completed HTTP traffic a new quiet window", idlePlatform, async (t) => {
  const { start, sweep, closed, root, port } = await previewFixture(t);
  await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { dev: "vite --host" } }));
  await start("npm run dev");
  await sweep(2);
  await sweep(44);
  const response = await fetch("http://127.0.0.1:" + port, { headers: { Connection: "close" } });
  assert.equal(await response.text(), "preview");
  await sweep(1);
  assert.equal(closed.length, 0);
  await sweep(44);
  assert.equal(closed.length, 0);
  await sweep(1);
  assert.equal(closed.length, 1);
});

test("a terminal change during discovery queues one fresh scan for all later callers", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let scans = 0;
  const service = new AgentTerminals({
    request: async (method: string, _: unknown, options: { onItem: (event: unknown) => void }) => {
      if (method === "subscribeTerminalMetadata") options.onItem({ type: "snapshot", terminals: [] });
    },
  } as unknown as T3ChatClient, {
    previewRoutes: async () => {
      if (++scans === 1) {
        started.resolve();
        await release.promise;
      }
      return null;
    },
  });
  const original = service.livePages();
  await started.promise;
  await service.stop("worker", "tot-agent:Web:00000000-0000-0000-0000-000000000000");
  const later = [service.livePages(), service.livePages(), service.pages("worker")];
  release.resolve();
  await Promise.all([original, ...later]);
  await service.livePages();
  assert.equal(scans, 2);
});
