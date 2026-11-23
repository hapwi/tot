import assert from "node:assert/strict";
import test from "node:test";
import { AgentTerminals } from "../src/chat/agent-terminals.ts";
import type { T3ChatClient } from "../src/chat/t3-client.ts";
import type { ChatMethods } from "../src/shared/chat-contracts.ts";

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
