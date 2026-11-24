import assert from "node:assert/strict";
import test from "node:test";
import { AgentTerminals } from "../src/chat/agent-terminals.ts";
import type { T3ChatClient } from "../src/chat/t3-client.ts";
import type { ChatMethods } from "../src/shared/chat-contracts.ts";
import { previewRoutes } from "../src/private-network.ts";

test("live pages resolve private proxy and same-port links for running owners", async (t) => {
  const host = "workstation.example.ts.net";
  const routes = previewRoutes(host, {
    TCP: { 8443: { HTTPS: true }, 443: { HTTPS: true }, 3009: { HTTP: true } },
    Web: {
      [`${host}:8443`]: { Handlers: { "/dev": { Proxy: "http://127.0.0.1:3000" } } },
      [`${host}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3003" } } },
      [`${host}:3009`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3999" } } },
    },
    AllowFunnel: { [`${host}:443`]: true },
  });
  assert.deepEqual(
    routes.routes.map(({ url }) => url),
    [`https://${host}:8443/dev`, `http://${host}:3009/`],
  );
  const owner = (threadId: string, name: string, status = "running") => ({
    threadId,
    status,
    terminalId: `tot-agent:${name}:00000000-0000-0000-0000-000000000000`,
  });
  const next = owner("worker", "next-dev");
  const second = owner("bot", "preview");
  const stopped = owner("worker", "stopped", "exited");
  const listening = (port: number, terminal: typeof next | null) => ({
    url: `http://127.0.0.1:${port}/`,
    terminal,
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
          ? { type: "snapshot", terminals: [next, second, stopped] }
          : {
              servers: [
                listening(3000, next),
                listening(3001, second),
                listening(3002, stopped),
                listening(3003, next),
                listening(3004, null),
                listening(3009, next),
              ],
            },
      );
      return new Promise<void>((resolve) =>
        options.signal.addEventListener("abort", () => resolve()),
      );
    },
  );
  const fetch = t.mock.method(globalThis, "fetch", (url: URL) =>
    Promise.resolve(
      new Response(null, {
        status: 200,
        headers: { "content-type": url.port === "3001" ? "text/html" : "application/json" },
      }),
    ),
  );
  const service = new AgentTerminals({ request } as unknown as T3ChatClient, {
    previewRoutes: async () => routes,
  });
  const proxy = { name: "next-dev", url: `https://${host}:8443/dev` };
  const direct = { name: "preview", url: `http://${host}:3001/` };
  assert.deepEqual(
    await Promise.all([
      service.pages(),
      service.pages("worker"),
      service.pages(undefined, new Set(["bot"]), 3001),
    ]),
    [[proxy, direct], [proxy], [direct]],
  );
  assert.equal(request.mock.callCount(), 2);
  assert.deepEqual(
    fetch.mock.calls.map(({ arguments: [url] }) => new URL(String(url)).port),
    ["3001", "3003"],
  );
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

test("a named dev server starts once in the worker checkout and can be stopped by its owner or Tot", async () => {
  const rows: Record<string, unknown>[] = [];
  const calls: { name: string; arg: Record<string, unknown> }[] = [];
  let shellReads = 0;
  const rpc = {
    shellSnapshot: async () => {
      shellReads++;
      return {
        threads: [
          { id: "worker", projectId: "project" },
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
  await assert.rejects(invoke(start), /starting/);
  await first;
  await invoke(start);
  assert.equal(calls.filter((c) => c.name === "terminal.write").length, 1);
  assert.equal(rows[0]?.cwd, "/checkout");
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
  await assert.rejects(service.stop("worker", undefined), /managed terminal/);
});
