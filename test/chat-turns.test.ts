import assert from "node:assert/strict";
import test from "node:test";

const { timelineTurns, indexTurnWork, turnWorkSummary } = await import("../web/src/lib/chat/turns.ts");

const user = (id: string) =>
  ({ key: `user:${id}`, kind: "message", row: { item: { type: "user_message", id, messageId: id, text: "hi" } } }) as never;
const reply = (id: string, runId: string, text: string) =>
  ({
    key: id,
    kind: "message",
    row: { item: { type: "assistant_message", id, messageId: id, runId, text, streaming: false } },
  }) as never;
const run = (id: string, requestedAt: string, completedAt: string | null, status = "completed") => ({
  id,
  requestedAt,
  startedAt: requestedAt,
  completedAt,
  status,
});

test("Tot's rows after your message form one turn whose short first message is a lead", () => {
  const rows = [
    user("u1"),
    reply("a1", "r1", "I'll look into it."),
    reply("a2", "r1", "Here is what I found.\n\nTwo paragraphs."),
    user("u2"),
    reply("a3", "r2", "Done."),
  ];
  const { marks } = timelineTurns(rows, [] as never);
  assert.deepEqual(
    ["a1", "a2", "a3"].map((key) => [marks.get(key)!.head, marks.get(key)!.lead]),
    [
      [true, true],
      [false, false],
      [true, false],
    ],
  );
  assert.equal(marks.get("user:u1"), undefined);
});

test("a project reporting back much later starts its own turn", () => {
  const rows = [user("u1"), reply("a1", "r1", "Started it."), reply("a2", "r2", "It's finished.")];
  const runs = [
    run("r1", "2026-11-16T10:00:00Z", "2026-11-16T10:00:20Z"),
    run("r2", "2026-11-16T11:00:00Z", "2026-11-16T11:00:30Z"),
  ];
  const { marks } = timelineTurns(rows, runs as never);
  assert.equal(marks.get("a2")!.head, true);
});

test("turn work adds each run's own time and counts only visible work", () => {
  const runs = [
    run("r1", "2026-11-16T10:00:00Z", "2026-11-16T10:00:20Z"),
    run("r2", "2026-11-16T11:00:00Z", "2026-11-16T11:00:40Z"),
  ];
  const item = (type: string, extra: object = {}) => ({
    item: { id: type, type, runId: "r1", status: "completed", title: null, ...extra },
  });
  const items = [
    item("command_execution", { input: "ls", exitCode: 0 }),
    item("command_execution", { input: "vp test", exitCode: 1 }),
    item("file_change", { fileName: "a.ts", changes: [{}, {}] }),
    item("dynamic_tool", { toolName: "t3_tot_remember" }),
  ];
  const work = indexTurnWork(items as never, runs as never)(new Set(["r1", "r2"]))!;
  assert.equal(work.elapsedMs, 60_000);
  assert.equal(work.running, false);
  assert.equal(work.failedRuns, 0);
  assert.equal(turnWorkSummary(work), "ran 2 commands, changed 2 files");
});

test("one work index summarizes separate and overlapping turns without leaking activity", () => {
  const at = "2026-11-16T10:00:00Z";
  const runs = [run("r1", at, at), run("r2", at, null, "running")];
  const items = [
    { item: { type: "command_execution", runId: "r1" } },
    { item: { type: "file_change", runId: "r2", changes: [{}, {}] } },
    { item: { type: "web_search", runId: "partial" } },
  ];
  const workFor = indexTurnWork(items as never, runs as never);

  assert.equal(turnWorkSummary(workFor(new Set(["r1"]))!), "ran 1 command");
  assert.equal(turnWorkSummary(workFor(new Set(["r2"]))!), "changed 2 files");
  assert.equal(workFor(new Set(["r2"]))?.running, true);
  const combined = workFor(new Set(["r1", "r2", "partial"]))!;
  assert.equal(turnWorkSummary(combined), "searched once, ran 1 command, changed 2 files");
  assert.equal(workFor(new Set(["partial"])), null);
});

test("a successful routine retry clears the headline while an independent failed run stays visible", () => {
  const ended = "2026-11-16T10:00:20Z";
  const attempts = ["failed", "completed"].map((status) => ({
    item: { type: "dynamic_tool", runId: "routine", toolName: "tot_routine", status },
  }));
  const routines = [run("routine", ended, ended)];
  assert.equal(indexTurnWork(attempts as never, routines as never)(new Set(["routine"]))?.failedRuns, 0);
  const runs = [
    ...routines,
    run("other", ended, ended, "failed"),
    run("original", ended, ended, "failed"),
    { ...run("restart", ended, ended), restartContinuationOfRunId: "original" },
  ];
  assert.equal(indexTurnWork([], runs as never)(new Set(runs.map((r) => r.id)))?.failedRuns, 1);
});

test("finished turns exclude inherited work time and time queued before execution", () => {
  const inherited = "2026-11-17T19:55:50Z";
  const requested = "2026-11-18T01:00:05Z";
  const completed = "2026-11-18T01:00:32Z";
  const runs = [
    { ...run("wake", requested, completed), startedAt: "2026-11-18T01:00:07Z", workStartedAt: inherited },
    { ...run("cancelled", inherited, completed, "cancelled"), startedAt: null },
  ];
  const work = indexTurnWork([], runs as never)(new Set(["wake", "cancelled"]))!;
  assert.equal(work.elapsedMs, 25_000);
});

test("a persona's replies get their own header, shared across its consecutive messages", () => {
  const rows = [
    user("u1"),
    reply("a1", "r1", "Asking the analyst."),
    reply("p1", "r2", "[[act-as:nfl]] I'll check tonight's odds."),
    reply("p2", "r2", "[[act-as:nfl]] Chargers at Ravens.\n\nDetails."),
    reply("a2", "r3", "Anything else?"),
  ];
  const { marks } = timelineTurns(rows, [] as never);
  assert.deepEqual(
    ["a1", "p1", "p2", "a2"].map((key) => {
      const mark = marks.get(key)!;
      return [mark.head, mark.lead, mark.persona];
    }),
    [
      [true, false, null],
      [true, true, "nfl"],
      [false, false, "nfl"],
      [true, false, null],
    ],
  );
});

test("image activity has the generating bot's turn header", () => {
  const rows = [
    { key: "icon", kind: "image-generation", state: { status: "running" }, personaId: "hapstack" },
    { key: "another", kind: "image-generation", state: { status: "running" } },
  ] as const;
  const { marks } = timelineTurns(rows);
  assert.equal(marks.get("icon")?.persona, "hapstack");
  assert.equal(marks.get("another")?.persona, null);
  assert.equal(marks.get("another")?.head, true);
});
