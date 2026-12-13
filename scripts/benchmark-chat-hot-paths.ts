/** Local fixture only. No provider, network, or live user data. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActAs } from "../src/act-as.ts";
import { projectBotId } from "../src/chat/project-bots.ts";
import { RoutineScheduler, nextRoutineAt } from "../src/routines.ts";
import { StateProjector } from "../src/state-feed.ts";
import { Store } from "../src/store.ts";
import { personaThreadsFixture } from "../test/fixtures/persona-threads.ts";

function measure(run: () => unknown, count = 101) {
  const expected = run();
  for (let i = 0; i < 5; i++) assert.deepEqual(run(), expected);
  const samples = Array.from({ length: count }, () => {
    const start = performance.now();
    const result = run();
    const ms = performance.now() - start;
    assert.deepEqual(result, expected);
    return ms;
  }).sort((a, b) => a - b);
  return { median: samples[Math.floor(count / 2)], p95: samples[Math.floor(count * .95)], count };
}

const directory = mkdtempSync(join(tmpdir(), "tot-hot-paths-"));
const store = new Store(directory);
try {
  const projector = new StateProjector({ store } as never);
  const actAs = new ActAs(directory, store);
  const threads = personaThreadsFixture({ store }, actAs);
  const scheduler = new RoutineScheduler(store, {
    ready: () => false, start: async () => {}, inspect: (run) => run,
  });
  const personas = Array.from({ length: 8 }, (_, i) => "persona-" + i);
  const projects = Array.from({ length: 25 }, (_, i) => projectBotId("fixture", String(i)));
  const owners = [...projects, ...personas];
  for (const id of personas) {
    const folder = join(directory, "act-as", id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), "---\ntitle: " + id + "\n---\n" + "Instructions. ".repeat(100));
  }
  store.transaction(() => {
    store.set("connection", { owner: "tot", environmentId: "fixture" });
    store.set("chat-t3-runtime", { environmentId: "fixture" });
    store.set("discovery", { projects: projects.map((_, i) => ({ id: String(i), title: "Project " + i })) });
    for (const id of projects) store.set("project-bot-thread:" + id, id);
    for (const id of owners) store.set("act-as-thread:" + id, id);
    for (let i = 0; i < 48; i++) {
      const id = "routine-" + i;
      store.statement("INSERT INTO tot_routines VALUES (?,?)").run(id,
        JSON.stringify({ id, actAs: personas[i % personas.length], prompt: "Check. ".repeat(150) }));
    }
    for (let i = 0; i < 300; i++) {
      const id = "message-" + i;
      store.put("messages", { id, project_id: "__workspace__", role: i % 2 ? "assistant" : "user",
        work_id: "work-" + Math.floor(i / 2), text: "Example reply. ".repeat(30), created_at: new Date(i * 1000).toISOString() });
      store.set("message-source:" + id, { runId: "run-" + i });
    }
  });
  const workers = Array.from({ length: 1010 }, (_, i) => ({
    threadId: "worker-" + i, parentThreadId: owners[i % owners.length]!, title: "Example task",
    status: i < 1000 ? "completed" : "running", activeRunId: i < 1000 ? null : String(i),
  }));
  Object.assign(threads, {
    titles: new Map(owners.map(id => [id, id])),
    workspaceWorkers: new Map(workers.map(run => [run.threadId, { parent: run.parentThreadId, projectId: String(projects.indexOf(run.parentThreadId)), run }])),
    liveProjectWorkers: new Map(workers.slice(1000).map(run => [run.threadId, run])),
  });
  const sidebar = () => {
    const catalog = { bots: actAs.projectBots(), personas: actAs.list() };
    const activityWorkers = threads.composerWorkers(undefined, actAs.threadOwnerLookup(catalog));
    const snapshot = threads.activitySnapshot?.();
    const ids = scheduler.personaRoutineIds?.();
    const bots = projects.map(id => threads.activity(id, undefined, snapshot));
    const people = catalog.personas.map(({ id }) => ({
      activity: threads.activity(id, undefined, snapshot),
      routines: ids ? ids.get(id) : scheduler.list().filter(r => r.actAs === id).map(r => r.id),
    }));
    return { activityWorkers, bots, people };
  };
  const weekly = () => nextRoutineAt({ type: "fixed_time", weekdays: [1], timeOfDay: "09:00" },
    "America/Phoenix", Date.parse("2026-12-07T16:01:00Z"));
  assert.equal(weekly(), "2026-12-14T16:00:00.000Z");
  assert.equal(projector.messages().messages.length, 150);
  assert.equal(sidebar().people.flatMap(p => p.routines).length, 48);
  assert.equal(sidebar().activityWorkers?.length, 10);
  assert.equal(sidebar().bots.flatMap(bot => bot.workers).length, 10);
  console.log(JSON.stringify({
    messages: measure(() => projector.messages()), sidebar: measure(sidebar),
    weekly: measure(weekly, 31),
  }));
} finally {
  store.close();
  rmSync(directory, { recursive: true, force: true });
}
