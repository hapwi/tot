import test from "node:test";
import assert from "node:assert/strict";
import { callHostTool, hostTools } from "../src/chat/host-tools.ts";
import { projectBotId } from "../src/chat/project-bots.ts";
import { CoordinatorBase } from "../src/provider/coordinator-base.ts";
import type { T3ToolInput } from "../src/shared/t3-contracts.ts";

function fixture(size = 0) {
  const session = { id: "main", activeInputId: "input", projectId: "internal", environmentId: "env" };
  const connection = { owner: "tot", environmentId: "env" };
  const receipt = { kind: "user", workId: "work", phase: "accepted" };
  const projects = ["a", "b"].map(id => ({ id, title: "Project " + id, workspaceRoot: "/" + id }));
  const bot = "tot-project-bot:a";
  const settings = new Map<string, unknown>([
    ["provider-input:input", receipt], ["discovery", { projects }], ["work-worker-environment:work", "env"],
    ["project-bot-thread:" + bot, projectBotId("env", "a")], ["act-as-thread-project:" + bot, "a"],
    ["workers:work", [{ threadId: "worker", runId: "run", projectId: "a", environmentId: "env" }]],
  ]);
  const row = (id: string, projectId = "a", parentThreadId?: string) => ({
    id, projectId, title: "Work " + id, updatedAt: "2026-11-01T00:00:00Z", status: "completed",
    lineage: { parentThreadId }, branch: "fix/" + id,
  });
  const threads = [
    ...Array.from({ length: size }, (_, i) => row("example" + i, "b")),
    row(bot), row("worker", "a", bot), row("nested", "a", "worker"),
    row("tot-persona:private"), row("private-child", "a", "tot-persona:private"),
    row("foreign", "c"), row("tot-project-bot:unknown"), { ...row("gone"), deletedAt: "today" },
  ];
  const archivedThreads = [{ ...row("old", "b"), archivedAt: "today" }];
  const history = Array.from({ length: 37 }, (_, i) => ({
    itemId: "message-" + i, position: i, type: "assistant_message", runId: "run", status: "completed",
    updatedAt: "2026-11-01T00:00:00Z", text: "Step " + i + ". Checked the gallery and saved the results. ".repeat(6),
  }));
  const calls: T3ToolInput<"t3_thread_read">[] = [];
  let snapshots = 0;
  const hooks = { onRead() {}, hidden: false };
  const chat = {
    requireSession: () => session, session: () => session,
    work: () => ({ id: "work", run_id: "main-run" }),
    store: { get: (key: string, fallback: unknown) => settings.get(key) ?? fallback, all: () => [{}] },
    source: () => ({ assertCurrent() {}, async verify() {} }),
    rpc: {
      runtime: () => ({ environmentId: "env", workspace: "/internal", baseDir: "/tot" }),
      async shellSnapshot() { snapshots++; return { projects, threads, archivedThreads }; },
    },
    worker: {
      connection: () => connection,
      async call(name: string, args: T3ToolInput<"t3_thread_read">) {
        assert.equal(name, "t3_thread_read");
        calls.push(args);
        hooks.onRead();
        const { threadId, itemId, limit = 1, textOffset = 0, maxCharsPerItem = 1 } = args;
        const end = args.beforePosition ?? history.length;
        const start = args.recent ? Math.max(0, end - limit!) : (args.afterPosition ?? -1) + 1;
        const rows = itemId ? history.filter(item => item.itemId === itemId) : history.slice(start, Math.min(end, start + limit!));
        const items = rows.map(item => ({
          ...item, sourceThreadId: threadId,
          ...(hooks.hidden && item.position === 31 ? { workerContext: { thought: "thinking" } } : {}),
          ...(hooks.hidden && item.position === 32 ? { projectActivityOnly: true } : {}),
          text: item.text.slice(textOffset!, textOffset! + maxCharsPerItem!),
          textTruncated: item.text.length > textOffset! + maxCharsPerItem!,
          nextTextOffset: item.text.length > textOffset! + maxCharsPerItem! ? textOffset! + maxCharsPerItem! : null,
        }));
        return { items, hasMore: start > 0, nextPosition: items.at(-1)?.position, recentRuns: [],
          thread: { threadId, projectId: threadId === "old" ? "b" : "a", itemCount: history.length,
            status: "completed", latestRunId: "run", worktreePath: "/work/" + threadId } };
      },
    },
  };
  const read = async (input: object) => await callHostTool(chat as never, "tot_project_threads", input, {} as never) as {
    items: { text: string; textOffset?: number; itemId?: string }[]; older?: { beforePosition: number; beforeItemId?: string };
    threads: { threadId: string }[]; stop?: boolean; nextOffset?: number;
  };
  const baseline = () => CoordinatorBase.prototype.tool.call(chat as never, "main", "tot_worker_activity",
    { workId: "work", threadId: "worker", runId: "run", scope: "thread", recent: true });
  return { read, hooks, baseline, settings, session, receipt, connection, history, calls, bot, snapshots: () => snapshots };
}

test("Main reads complete registered bot, nested worker and archived project history without dispatch", async () => {
  const f = fixture();
  assert.ok(hostTools.some(tool => tool.name === "tot_project_threads"));
  assert.deepEqual((await f.read({})).threads.map(t => t.threadId).sort(), ["nested", "old", f.bot, "worker"]);
  assert.equal(f.calls.length, 0);
  for (const threadId of [f.bot, "worker", "nested", "old"]) {
    let cursor;
    const texts: string[] = [];
    do {
      const page = await f.read({ threadId, ...cursor });
      assert.equal(f.calls.at(-1)?.view, threadId === f.bot ? "project-conversation" : "worker-messages");
      texts.unshift(...page.items.map(i => i.text));
      cursor = page.older;
      if (cursor && threadId === f.bot) assert.equal(cursor.beforeItemId, "message-" + cursor.beforePosition);
      assert.ok(texts.length <= f.history.length);
    } while (cursor);
    assert.deepEqual(texts, f.history.map(i => i.text));
  }
  await f.read({ threadId: "old", activity: true });
  assert.equal(f.calls.at(-1)?.view, "worker-progress");
});

test("worker progress excludes private thinking and coordination notes", async () => {
  const f = fixture();
  f.hooks.hidden = true;
  const page = await f.read({ threadId: "worker", activity: true });
  assert.deepEqual(page.items.map(item => item.text), f.history.slice(-4).map(item => item.text));
});

test("a long message is recoverable without loading the rest, and sensitive text is withheld", async () => {
  const f = fixture();
  f.history.at(-1)!.text = "Long response ".repeat(800);
  f.history.at(-2)!.text = "password=example";
  const page = await f.read({ threadId: "worker" });
  assert.equal(page.items.at(-2)?.text, "[redacted]");
  let item = page.items.at(-1)!;
  let text = item.text;
  while (item.textOffset) {
    const next = await f.read({ threadId: "worker", itemId: item.itemId, textOffset: item.textOffset });
    assert.equal(next.items.length, 1);
    item = next.items[0]!;
    text += item.text;
    assert.ok(text.length <= f.history.at(-1)!.text.length);
  }
  assert.equal(text, f.history.at(-1)!.text);
});

test("one miss ends discovery, new inputs can search and page, exact reads still work", async () => {
  const f = fixture(30);
  for (const query of ["missing", "try again", "other"]) assert.equal((await f.read({ query })).stop, true);
  assert.equal(f.snapshots(), 1);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.read({ offset: 10 })).stop, true);
  assert.equal(f.snapshots(), 1);
  assert.ok((await f.read({ threadId: "worker" })).items.length);
  f.session.activeInputId = "next";
  f.settings.set("provider-input:next", f.receipt);
  const first = await f.read({ query: "EXAMPLE" });
  assert.equal(first.nextOffset, 10);
  assert.equal((await f.read({ query: "example", offset: first.nextOffset })).threads.length, 10);
});

test("private, deleted, cross-project, revoked, routine and foreign reads fail closed", async () => {
  const f = fixture();
  for (const threadId of ["gone", "foreign", "tot-persona:private", "private-child", "tot-project-bot:unknown"])
    assert.equal((await f.read({ threadId })).stop, true);
  assert.equal((await f.read({ projectId: "b", threadId: "worker" })).stop, true);
  assert.equal(f.calls.length, 0);
  f.settings.set("provider-input:input", { ...f.receipt, routineScope: { projectId: "a" } });
  await assert.rejects(f.read({}), /interactive/);
  f.settings.set("provider-input:input", f.receipt);
  f.receipt.kind = "tool-result";
  await assert.rejects(f.read({}), /interactive/);
  f.receipt.kind = "user";
  f.connection.owner = "external";
  await assert.rejects(f.read({}), /host changed/);
  f.connection.owner = "tot";
  const revoked = fixture();
  revoked.hooks.onRead = () => revoked.settings.set("discovery", { projects: [] });
  await assert.rejects(revoked.read({ threadId: "worker" }), /changed during/);
});

test("same latest answer with fewer history reads and smaller payload", async () => {
  const f = fixture(1000);
  const before = await f.baseline() as { items: { text: string }[] };
  assert.equal(f.calls.length, 2);
  const read = () => f.read({ threadId: "worker" });
  const after = await read();
  assert.equal(f.calls.length, 3);
  assert.deepEqual(after.items.map(i => i.text), before.items.slice(-6).map(i => i.text));
  assert.ok(JSON.stringify(after).length < JSON.stringify(before).length / 2);
  if (process.env.TOT_THREAD_BENCH) {
    for (const [name, run] of [["before", f.baseline], ["after", read]] as const) {
      const times = [];
      for (let i = 0; i < 220; i++) {
        const start = performance.now();
        JSON.stringify(await run());
        if (i >= 20) times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      console.log(name, "p50/p95 ms", times[99], times[189]);
    }
    console.log("payloads", JSON.stringify({ before, after }));
  }
});
