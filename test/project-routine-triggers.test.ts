import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { assertProjectRoutineTarget } from "../src/chat/project-routines.ts";
import { RoutineChatRunner } from "../src/chat/routines.ts";
import { readGitHubRoutineEvent } from "../src/github-routine-ingress.ts";
import { admitAuthenticatedRoutineWebhook, githubRoutineSecretKey, rotateGitHubRoutineWebhook, rotateRoutineWebhook } from "../src/routine-events.ts";
import { RoutineScheduler, type Routine, type RoutineRun, type RoutineSchedule } from "../src/routines.ts";
import { Store } from "../src/store.ts";

const NOW = Date.parse("2026-12-05T00:01:00Z");
const minute = 60_000;
const fileWatch: RoutineSchedule = { type: "file_watch", paths: ["src/report.txt"], everyMs: minute, maxRunsPerDay: 2 };
const push: RoutineSchedule = { type: "event", event: "github-push", repository: "acme/shared", branch: "main", maxRunsPerDay: 2 };
const issues: RoutineSchedule = { type: "event", event: "github-issues", repository: "acme/shared", dataFilter: { field: "action", equals: "opened" }, maxRunsPerDay: 2 };

function fixture(t: test.TestContext) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "tot-project-triggers-")));
  const rows = new Map(["a", "b"].map((projectId) => {
    const workspaceRoot = join(temp, projectId);
    mkdirSync(join(workspaceRoot, "src"), { recursive: true });
    return [projectId, { workspaceRoot, projectId, title: projectId, environmentId: "owned", runtimeMode: "approval-required", interactionMode: "plan" }];
  }));
  let now = NOW, ready = false, wakes = 0, nextId = 0;
  const started: RoutineRun[] = [];
  const runner = {
    ready: () => ready,
    start: async (run: RoutineRun, allowed: () => boolean) => { assert(allowed()); started.push(run); },
    inspect: (run: RoutineRun) => ({ status: started.some(({ id }) => id === run.id) ? "succeeded" as const : "pending" as const, error: null }),
  };
  let store = new Store(join(temp, "store"));
  const scheduler = () => {
    const value = new RoutineScheduler(store, runner, () => now);
    value.liveProjectTarget = async (id) => {
      const target = rows.get(id);
      if (!target) throw new Error("Project missing");
      return { ...target };
    };
    value.onEventPending = () => { wakes += 1; };
    return value;
  };
  let routines = scheduler();
  t.after(() => { store.close(); rmSync(temp, { recursive: true, force: true }); });
  const command = async (args: Record<string, unknown>) => (await routines.prepareCommand(args, "test-request"))();
  return {
    temp, rows, started, command,
    get wakes() { return wakes; },
    get store() { return store; },
    get routines() { return routines; },
    file: (projectId: string) => join(rows.get(projectId)!.workspaceRoot, "src/report.txt"),
    create: async (schedule: RoutineSchedule, projectId: string | null = "a") => await command({
      action: "create", clientRequestId: String(++nextId), projectId, schedule,
      title: "Check changes", prompt: "Report only. Do not edit or send messages.", timeZone: "UTC",
    }) as Routine,
    ready: () => { ready = true; },
    tick: async (delay = minute) => { now += delay; await routines.tick(); },
    restart: () => { store.close(); store = new Store(join(temp, "store")); routines = scheduler(); },
  };
}

test("file watches save a quiet baseline, isolate same paths by project, and recover a pending change once", async (t) => {
  const f = fixture(t);
  const a = await f.create(fileWatch), b = await f.create(fileWatch, "b");
  writeFileSync(f.file("a"), "a original");
  writeFileSync(f.file("b"), "b original");
  await f.tick();
  f.restart();
  writeFileSync(f.file("a"), "a original");
  writeFileSync(join(f.temp, "a/unwatched.txt"), "noise");
  await f.tick();
  assert.deepEqual(f.routines.history(), []);
  assert.deepEqual(f.started, []);

  writeFileSync(f.file("a"), "a new private contents");
  await f.tick();
  const [run] = f.routines.history(a.id);
  assert.equal(run.status, "pending");
  assert.deepEqual(run.event?.data, { changes: [{ path: "src/report.txt", change: "modified" }] });
  assert(!run.prompt.includes("private contents"));
  assert.deepEqual(f.routines.history(b.id), []);
  f.restart();
  f.ready();
  await f.tick(0);
  await f.tick();
  assert.deepEqual(f.started.map(({ id, projectTarget }) => [id, projectTarget]), [[run.id, f.rows.get("a")]]);
  assert.equal(f.routines.history(a.id).length, 1);
});

test("file watches reject unsafe paths or rebinding, preserve the baseline on error, and respect pause and run limits", async (t) => {
  const f = fixture(t);
  f.ready();
  await assert.rejects(f.create(fileWatch, null), /registered local Tot project/);
  for (const path of ["/tmp/file", "src/../report.txt", "src/*.txt", ".git/config"])
    await assert.rejects(f.create({ ...fileWatch, paths: [path] }), /project-relative/);
  const watch = await f.create({ ...fileWatch, maxRunsPerDay: 1 });
  await f.tick();
  const external = join(f.temp, "b/src/report.txt");
  writeFileSync(external, "private");
  symlinkSync(external, f.file("a"));
  await f.tick();
  assert.match(f.routines.list()[0].lastError ?? "", /ordinary project files/);
  assert.equal(f.started.length, 0);
  rmSync(f.file("a"));
  linkSync(external, f.file("a"));
  await f.tick();
  assert.equal(f.started.length, 0);
  rmSync(f.file("a"));
  writeFileSync(f.file("a"), Buffer.alloc(256 * 1024 + 1));
  await f.tick();
  assert.match(f.routines.list()[0].lastError ?? "", /256 KiB/);
  writeFileSync(f.file("a"), "approved file");
  const target = f.rows.get("a")!;
  f.rows.set("a", { ...target, workspaceRoot: f.rows.get("b")!.workspaceRoot });
  await f.tick();
  assert.match(f.routines.list()[0].lastError ?? "", /saved project environment or folder/);
  assert.equal(f.started.length, 0);
  f.rows.set("a", target);
  await f.command({ action: "pause", id: watch.id });
  await f.tick();
  assert.equal(f.started.length, 0);
  await f.command({ action: "resume", id: watch.id });
  await f.tick();
  assert.deepEqual(f.started[0]?.event?.data, { changes: [{ path: "src/report.txt", change: "created" }] });
  rmSync(f.file("a"));
  await f.tick();
  assert.equal(f.started.length, 1);
  await f.tick(86_400_000);
  assert.deepEqual(f.started[1]?.event?.data, { changes: [{ path: "src/report.txt", change: "deleted" }] });
});

const delivery = (index: number) => `12345678-1234-1234-1234-${String(index).padStart(12, "0")}`;
const payload = {
  repository: { full_name: "Acme/Shared" }, ref: "refs/heads/main", before: "a".repeat(40), after: "b".repeat(40),
  created: false, deleted: false, forced: false, commits: [{ message: "Untrusted raw commit message" }],
};
function request(raw: Buffer, secret: string, event: string, id: number, overrides = {}) {
  return Object.assign(Readable.from([raw]), {
    method: "POST",
    headers: {
      "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`,
      "x-github-delivery": delivery(id), "x-github-event": event, ...overrides,
    },
  }) as unknown as IncomingMessage;
}

test("GitHub push ingress authenticates bytes, scopes delivery, and recovers signed replays and the queued bot wake", async (t) => {
  const f = fixture(t);
  await assert.rejects(f.create(push, null), /registered local Tot project/);
  await assert.rejects(f.create({ ...push, branch: undefined }), /exact branch/);
  await assert.rejects(f.create({ ...push, taskId: "existing-task" }), /no linked task/);
  const a = await f.create(push), b = await f.create(push, "b");
  const secret = rotateGitHubRoutineWebhook(f.store, a.id).secret;
  rotateGitHubRoutineWebhook(f.store, b.id);
  const input = Buffer.from(JSON.stringify(payload, null, 2));
  const parse = (req: IncomingMessage, id = a.id) => readGitHubRoutineEvent(req, () => f.store.get(githubRoutineSecretKey(id)));
  const send = async (data: unknown, id: number, type = "push", routineId = a.id) => {
    const observed = await parse(request(Buffer.from(JSON.stringify(data, null, 2)), secret, type, id), routineId);
    return "event" in observed ? f.routines.deliverGitHubWebhook(routineId, observed.event) : observed;
  };
  assert.deepEqual(await parse(request(input, "wrong", "push", 1)), { status: 401 });
  assert.deepEqual(await parse(request(input, secret, "push", 1, {
    "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(JSON.stringify(payload)).digest("hex")}`,
  })), { status: 401 });
  assert.deepEqual(await parse(request(input, secret, "push", 1, { "content-length": "1048577" })), { status: 413 });
  assert.deepEqual(await parse(request(Buffer.alloc(1048577), secret, "push", 1)), { status: 413 });
  assert.deepEqual(await send(payload, 1, "push", b.id), { status: 401 });
  assert.deepEqual(await send({ ...payload, ref: "refs/heads/other" }, 1), { outcome: "ignored" });
  assert.deepEqual(await send({ ...payload, repository: { full_name: "Acme/Other" } }, 1), { outcome: "ignored" });
  assert.deepEqual(await send({ ...payload, ref: "refs/tags/v1" }, 1), { status: 200 });
  assert.equal(f.wakes, 0);

  const accepted = await send(payload, 1);
  assert("outcome" in accepted && accepted.outcome === "accepted");
  assert.equal(accepted.status, "pending");
  assert.equal(f.wakes, 1);
  const distinct = await send({ ...payload, after: "c".repeat(40) }, 2);
  assert("outcome" in distinct && distinct.outcome === "accepted" && distinct.status === "queued");
  f.restart();
  for (const [body, id] of [[payload, 9], [{ ...payload, after: "d".repeat(40) }, 1]] as const) {
    const replay = await send(body, id);
    assert("outcome" in replay && replay.outcome === "accepted" && replay.duplicate);
    assert.equal(replay.runId, accepted.runId);
  }
  assert.deepEqual(await send({ ...payload, after: "e".repeat(40) }, 3), {
    outcome: "backpressure", reason: "daily_limit", retryAfterSeconds: 86_340,
  });
  f.ready();
  await f.tick(0);
  await f.tick(0);
  assert.deepEqual(f.started.map(({ id, projectId }) => [id, projectId]), [[accepted.runId, "a"], [distinct.runId, "a"]]);
  assert.deepEqual(f.routines.history(b.id), []);
  assert(!f.started[0].prompt.includes("Untrusted raw commit message"));
  assert(!JSON.stringify(f.routines.view(true)).includes(secret));
});

test("GitHub issue policy filters actions and rejects protocol confusion and stale secrets", async (t) => {
  const f = fixture(t);
  const routine = await f.create(issues);
  const { secret } = rotateGitHubRoutineWebhook(f.store, routine.id);
  const body = { repository: payload.repository, action: "opened", issue: { number: 22, state: "open", body: "Untrusted issue body" } };
  const send = async (data: unknown, kind = "issues", key = secret) => {
    const input = await readGitHubRoutineEvent(request(Buffer.from(JSON.stringify(data)), key, kind, 1), () => f.store.get(githubRoutineSecretKey(routine.id)));
    return "event" in input ? f.routines.deliverGitHubWebhook(routine.id, input.event) : input;
  };
  assert.deepEqual(await send(body, "push"), { status: 400 });
  assert.deepEqual(await send({ ...body, comment: { id: 1 } }), { status: 400 });
  assert.deepEqual(await send(payload, "push"), { outcome: "ignored" });
  assert.deepEqual(await send({ ...body, action: "closed" }), { outcome: "ignored" });
  await f.command({ action: "pause", id: routine.id });
  assert.deepEqual(await send(body), { outcome: "paused" });
  await f.command({ action: "resume", id: routine.id });
  const accepted = await send(body);
  assert("outcome" in accepted && accepted.outcome === "accepted");
  assert.deepEqual(f.routines.history(routine.id)[0].event?.data, { action: "opened", number: 22, state: "open" });
  assert(!f.routines.history(routine.id)[0].prompt.includes("Untrusted issue body"));
  await f.command({ action: "update", id: routine.id, schedule: { ...issues, repository: "acme/other" } });
  assert.equal(f.routines.history(routine.id)[0].status, "cancelled");
  assert.deepEqual(await send(body), { status: 401 });
  const rotated = rotateGitHubRoutineWebhook(f.store, routine.id).secret;
  assert.deepEqual(await send(body, "issues", rotated), { outcome: "accepted", duplicate: true, runId: accepted.runId, status: "cancelled" });
  assert.deepEqual(await send(body), { status: 401 });
  f.ready();
  await f.tick();
  assert.equal(f.started.length, 0);
});

test("all signed aliases for a cancelled waiting delivery report cancellation after restart", async (t) => {
  const f = fixture(t);
  const routine = await f.create(push);
  const { secret } = rotateGitHubRoutineWebhook(f.store, routine.id);
  const send = async (data: unknown, id: number) => {
    const input = await readGitHubRoutineEvent(request(Buffer.from(JSON.stringify(data)), secret, "push", id), () =>
      f.store.get(githubRoutineSecretKey(routine.id)));
    assert("event" in input);
    return f.routines.deliverGitHubWebhook(routine.id, input.event);
  };
  assert.equal((await send(payload, 1)).outcome, "accepted");
  const waiting = { ...payload, after: "c".repeat(40) };
  const second = await send(waiting, 2);
  assert(second.outcome === "accepted" && second.status === "queued");
  await f.command({ action: "pause", id: routine.id });
  f.restart();
  for (const id of [2, 3]) {
    assert.deepEqual(await send(waiting, id), {
      outcome: "accepted", duplicate: true, runId: second.runId, status: "cancelled",
    });
  }
  await f.command({ action: "resume", id: routine.id });
  f.ready();
  await f.tick();
  assert.deepEqual(f.started, []);
});

test("generic webhook rechecks its key when the body has arrived, before accepting a delivery", async (t) => {
  const f = fixture(t);
  const routine = await f.create({ type: "event", event: "webhook", maxRunsPerDay: 2 }, null);
  const { secret: oldKey } = rotateRoutineWebhook(f.store, routine.id);
  const input = { id: "fixture-delivery", data: { checks: "finished" } };
  const body = Promise.withResolvers<typeof input>();
  const receive = (key: string, read: () => Promise<typeof input>) => admitAuthenticatedRoutineWebhook(
    f.store, routine.id, `Bearer ${key}`, read, data => f.routines.deliverWebhook(routine.id, data));
  let reading = false;
  const incoming = receive(oldKey, () => { reading = true; return body.promise; });
  assert.equal(reading, true);
  const { secret: newKey } = rotateRoutineWebhook(f.store, routine.id);
  body.resolve(input);
  assert.deepEqual(await incoming, { authenticated: false });
  assert.deepEqual(f.routines.history(routine.id), []);
  assert.equal(f.wakes, 0);

  const accepted = await receive(newKey, () => Promise.resolve(input));
  assert(accepted.authenticated && accepted.value.outcome === "accepted" && !accepted.value.duplicate);
  assert.equal(f.routines.history(routine.id).length, 1);
  assert.equal(f.wakes, 1);
});

test("new triggers use Tot's project routine bot intake without widening the saved runtime", async (t) => {
  const f = fixture(t);
  const file = await f.create(fileWatch), github = await f.create(push, "b");
  await f.tick();
  writeFileSync(f.file("a"), "new report");
  await f.tick();
  const { secret } = rotateGitHubRoutineWebhook(f.store, github.id);
  const input = await readGitHubRoutineEvent(request(Buffer.from(JSON.stringify(payload)), secret, "push", 1), () => secret);
  assert("event" in input);
  assert.equal(f.routines.deliverGitHubWebhook(github.id, input.event).outcome, "accepted");
  const controls: unknown[] = [];
  const session = { id: "local", epoch: "epoch", environmentId: "owned", threadId: "tot", state: "idle" };
  const chat = {
    store: f.store, synchronized: true, active: () => true, session: () => session,
    requireSession: () => session, blockingPending: () => [],
    work: (id: string) => f.store.all("work", "id=?", id)[0] ?? null,
    dispatch: async (_work: unknown, batch: unknown[]) => { controls.push(...batch); },
  } as unknown as T3ChatCoordinator;
  const runner = new RoutineChatRunner(chat, async (id) => f.rows.get(id)!);
  for (const routine of [file, github]) {
    const [run] = f.routines.history(routine.id);
    await runner.start(run, () => true);
    const saved = f.rows.get(routine.projectId!)!;
    assertProjectRoutineTarget(f.store, run.id, { ...saved, owned: true });
    assert.throws(() => assertProjectRoutineTarget(f.store, run.id, { ...saved, runtimeMode: "full-access", owned: true }), /runtime ceiling/);
    assert.throws(() => assertProjectRoutineTarget(f.store, run.id, { ...saved, interactionMode: "default", owned: true }), /Plan mode/);
    assert.throws(() => assertProjectRoutineTarget(f.store, run.id, { ...saved, projectId: "other", owned: true }), /exact unstopped/);
    assert.deepEqual(controls.at(-1), {
      kind: "tot-routine", routineId: routine.id, runId: run.id, title: run.title,
      prompt: run.prompt, timeZone: run.timeZone, scheduledFor: run.scheduledFor,
      event: run.event, projectId: routine.projectId, projectTarget: saved,
    });
  }
  assert.equal(controls.length, 2);
});
