import test from "node:test";
import assert from "node:assert/strict";
import {
  workspaceGroups,
  workspaceSummary,
  workspaceThreads,
  workspaceTitle,
  type WorkerSignal,
  type WorkspaceTeam,
} from "../web/src/lib/chat/workspace-activity.ts";

const owner = "thread:delegated-task:reminders";
const team = (input: Partial<WorkspaceTeam> = {}): WorkspaceTeam => ({
  owner,
  title: "Refresh reminder copy",
  revision: 3,
  assignments: [
    { id: "copy", title: "Rewrite reminder copy", status: "editing", threadId: "copy-worker" },
    { id: "tests", title: "Test reminders", status: "assigned", threadId: "test-worker" },
  ],
  ...input,
});
const lookup = (entries: Record<string, WorkerSignal>) => (threadId: string) =>
  entries[threadId];
const running = (title = "Worker", startedAt = "2026-11-30T04:00:00Z"): WorkerSignal => ({
  status: "running",
  title,
  startedAt,
  provider: "claudeAgent",
});
const view = (
  teams: WorkspaceTeam[],
  workers: Record<string, WorkerSignal>,
  extra: Partial<Parameters<typeof workspaceGroups>[0]> = {},
) => workspaceGroups({ teams, worker: lookup(workers), live: true, projectName: "Calendar", ...extra });
const rows = (groups: ReturnType<typeof workspaceGroups>) =>
  groups.flatMap((group) => group.rows.map((row) => [row.title, row.label]));

test("a workspace moves from active to ready to idle and then leaves the card", () => {
  const active = view([team()], {
    [owner]: running("Coordinate reminder copy"),
    "copy-worker": running("Rewrite reminder copy"),
    "test-worker": { status: "queued" },
  });
  assert.equal(active.length, 1);
  assert.equal(active[0]!.title, "Refresh reminder copy");
  assert.deepEqual(rows(active), [
    ["Coordinate reminder copy", "Working"],
    ["Rewrite reminder copy", "Working"],
    ["Test reminders", "Queued"],
  ]);
  assert.equal(active[0]!.rows[0]!.kind, "owner", "the delegated request leads its workspace");
  assert.equal(active[0]!.rows[1]!.running, true);
  assert.equal(active[0]!.rows[2]!.running, undefined, "only a native running state spins");
  assert.deepEqual(workspaceSummary(active), {
    label: "2 workers active",
    working: true,
    attention: false,
  });

  // Contributors hand off and their native runs end; the live owner now reviews.
  const ready = view(
    [
      team({
        assignments: [
          { id: "copy", title: "Rewrite reminder copy", status: "ready", threadId: "copy-worker" },
          { id: "tests", title: "Test reminders", status: "ready", threadId: "test-worker" },
        ],
      }),
    ],
    { [owner]: { status: "waiting", title: "Coordinate reminder copy" } },
  );
  assert.deepEqual(rows(ready), [
    ["Coordinate reminder copy", "Waiting"],
    ["Rewrite reminder copy", "Ready for review"],
    ["Test reminders", "Ready for review"],
  ]);
  assert.equal(workspaceSummary(ready)?.label, "2 assignments ready for review");
  const reviewOnly = view([team({
    assignments: [{ id: "copy", title: "Rewrite reminder copy", status: "ready", threadId: "copy-worker" }],
  })], {});
  assert.deepEqual(workspaceSummary(reviewOnly), {
    label: "1 assignment ready for review",
    working: false,
    attention: false,
  });

  // Integrated and the owner finished: nothing is left to show.
  const idle = view(
    [
      team({
        assignments: [
          { id: "copy", title: "Rewrite reminder copy", status: "integrated", threadId: "copy-worker" },
          { id: "tests", title: "Test reminders", status: "withdrawn", threadId: "test-worker" },
        ],
      }),
    ],
    {},
  );
  assert.deepEqual(idle, []);
  assert.equal(workspaceSummary(idle), null);
});

test("assignment status never claims a running worker; native state decides", () => {
  const groups = view([team()], { "test-worker": running("Test reminders") });
  assert.deepEqual(rows(groups), [
    ["Rewrite reminder copy", "Run status unavailable"],
    ["Test reminders", "Working"],
  ]);
  assert.equal(groups[0]!.rows[0]!.tone, "unknown");
  assert.equal(workspaceSummary(groups)?.label, "1 worker active");
  for (const [status, label] of [
    ["queued", "Queued"],
    ["preparing", "Starting"],
    ["starting", "Starting"],
    ["waiting", "Waiting"],
    ["running", "Working"],
  ])
    assert.equal(
      view([team()], { "copy-worker": { status } })[0]!.rows[0]!.label,
      label,
      status,
    );
});

test("stale boards never create a card and unknown state is not reported as running", () => {
  assert.deepEqual(view([team()], {}), [], "editing assignments without a native run are history");
  const offline = view([team()], {}, { live: false });
  assert.deepEqual(offline, [], "unknown workers alone do not create activity");
  const partial = view([team({ ownerRun: { status: "running", title: "Coordinator" } })], {}, { live: false });
  assert.deepEqual(rows(partial), [
    ["Coordinator", "Working"], ["Rewrite reminder copy", "Status unknown"], ["Test reminders", "Status unknown"],
  ]);
  // Host-reported terminal runs are explicit and stay out of the dock.
  for (const [status, label] of [
    ["completed", "Worker finished"],
    ["failed", "Worker failed"],
    ["interrupted", "Worker stopped"],
    ["cancelled", "Worker stopped"],
    ["idle", "Worker not running"],
    ["closed", "Worker finished"],
    ["rolled_back", "Worker stopped"],
  ]) {
    const settled = team({
      assignments: [
        { id: "copy", title: "Rewrite reminder copy", status: "editing", threadId: "copy-worker", run: { status } },
        { id: "tests", title: "Test reminders", status: "editing", threadId: "test-worker" },
      ],
    });
    assert.deepEqual(view([settled], {}), [], status);
    assert.equal(view([settled], { "test-worker": running() })[0]!.rows[0]!.label, label);
  }
});

test("an empty board shows only while its owner's native run is live", () => {
  const empty = team({ assignments: [] });
  assert.deepEqual(view([empty], {}), [], "empty team alone is never active");
  const ownerOnly = view([empty], { [owner]: running("Plan reminder work") });
  assert.deepEqual(rows(ownerOnly), [["Plan reminder work", "Working"]]);
  assert.equal(ownerOnly[0]!.showTitle, true);
  assert.deepEqual(view([empty], { [owner]: { status: "completed" } }), []);
  const fromHost = view([{ ...empty, ownerRun: { status: "running", title: "Plan reminder work" } }], {});
  assert.equal(fromHost[0]!.rows[0]!.label, "Working");
  // Record and roster must agree on the complete native identifier.
  const bare = view([{ ...empty, owner: "delegated-task:reminders" }], { [owner]: running("Plan") });
  assert.deepEqual(bare, []);
  assert.deepEqual(view([empty], { "delegated-task:other": running() }), []);
});

test("an open handoff survives its owner run and applying needs actual execution", () => {
  const ready = team({
    assignments: [
      { id: "copy", title: "Rewrite reminder copy", status: "ready", threadId: "copy-worker" },
    ],
  });
  assert.equal(view([ready], {})[0]!.rows[0]!.tone, "review", "an unlisted owner may still review");
  const ownerEnded = view([{ ...ready, ownerRun: { status: "completed" } }], {});
  assert.equal(ownerEnded[0]!.rows[0]!.label, "Ready for review");
  const applying = { ...ready, assignments: [{ ...ready.assignments[0]!, status: "applying" }] };
  assert.deepEqual(workspaceSummary(view([applying], {})), {
    label: "Integration needs review", working: false, attention: false,
  });
  assert.equal(view([applying], { [owner]: running() })[0]!.rows[1]!.label, "Integrating");
});

test("user requests and pauses are actionable and surface on the card", () => {
  const groups = view([team()], {
    "copy-worker": { status: "running", attention: "approval" },
    "test-worker": { status: "interrupted", paused: true },
  });
  assert.deepEqual(rows(groups), [
    ["Rewrite reminder copy", "Needs your approval"],
    ["Test reminders", "Paused"],
  ]);
  assert.deepEqual(workspaceSummary(groups), {
    label: "Needs your approval",
    working: false,
    attention: true,
  });
  const ready = team({
    assignments: [
      { id: "copy", title: "Rewrite reminder copy", status: "ready", threadId: "copy-worker" },
    ],
  });
  assert.equal(
    view([ready], { "copy-worker": { status: "waiting", attention: "question" } })[0]!.rows[0]!
      .label,
    "Needs your answer",
    "a question after handoff still reaches the user",
  );
  assert.equal(
    workspaceSummary(view([team()], { "copy-worker": { status: "running", attention: "question" }, "test-worker": { status: "running", attention: "approval" } }))?.label,
    "2 items need you",
  );
});

test("each worker appears once beneath one workspace; generic rows can exclude them", () => {
  const second = team({
    owner: "thread:delegated-task:sync",
    title: "Fix calendar sync",
    assignments: [
      { id: "dup", title: "Rewrite reminder copy (old)", status: "editing", threadId: "copy-worker" },
      { id: "sync", title: "Repair sync", status: "editing", threadId: "sync-worker" },
    ],
  });
  const groups = view([team(), second], {
    [owner]: running("Coordinate reminder copy"),
    "copy-worker": running(),
    "sync-worker": running(),
  });
  assert.deepEqual(
    groups.map((group) => [group.title, group.rows.map((row) => row.threadId)]),
    [
      ["Refresh reminder copy", [owner, "copy-worker", "test-worker"]],
      ["Fix calendar sync", ["sync-worker"]],
    ],
  );
  assert.deepEqual(
    [...workspaceThreads(groups)].sort(),
    [owner, "copy-worker", "sync-worker", "test-worker"].sort(),
  );
});

test("workspaces use meaningful names and avoid repeating a lone task's title", () => {
  assert.deepEqual(workspaceTitle(team()), { title: "Refresh reminder copy", named: true });
  for (const title of ["", "Project workspace", "Workspace", "Calendar", "Calendar workspace"])
    assert.deepEqual(workspaceTitle(team({ title }), "Calendar"), {
      title: "Rewrite reminder copy",
      named: false,
    });
  const lone = view(
    [team({ title: "Project workspace", assignments: [team().assignments[0]!] })],
    { "copy-worker": running() },
  );
  assert.equal(lone[0]!.title, "Rewrite reminder copy");
  assert.equal(lone[0]!.showTitle, false, "the row already names the workspace");
});

test("a running preview is an entry point; recovery is an actionable status", () => {
  const previews = [
    { owner, title: "Refresh reminder copy", state: "running" as const },
    { owner: "thread:delegated-task:old", title: "Holiday theme", state: "needs-recovery" as const },
  ];
  const quiet = view([team({ assignments: [] })], {}, { previews: [previews[0]!] });
  assert.deepEqual(quiet, [], "a running preview alone never makes a card");
  const groups = view([team()], { "copy-worker": running() }, { previews });
  assert.equal(groups[0]!.preview, true);
  assert.deepEqual(groups[1], {
    id: "preview:thread:delegated-task:old",
    title: "Holiday theme",
    showTitle: true,
    preview: false,
    rows: [
      {
        id: "preview:thread:delegated-task:old",
        kind: "preview",
        title: "Preview",
        tone: "action",
        label: "Preview needs recovery",
      },
    ],
  });
  assert.deepEqual(workspaceSummary([groups[1]!]), {
    label: "Preview needs recovery",
    working: false,
    attention: true,
  });
  const blocked = view([], {}, { previews: [{ owner, title: "Refresh reminder copy", state: "blocked" }] });
  assert.equal(blocked[0]!.rows[0]!.label, "Preview blocked");
});

test("several projects keep their own workspaces from one native list", () => {
  const workers = {
    [owner]: running("Coordinate reminder copy"),
    "copy-worker": running(),
    "notes-worker": running(),
  };
  const calendar = view([team()], workers);
  const notes = view(
    [
      {
        owner: "thread:delegated-task:notes",
        title: "Tag search",
        revision: 1,
        assignments: [{ id: "tags", title: "Index tags", status: "editing", threadId: "notes-worker" }],
      },
    ],
    workers,
    { projectName: "Notes" },
  );
  const idle = view([team({ owner: "thread:delegated-task:billing", assignments: [] })], workers, {
    projectName: "Billing",
  });
  assert.deepEqual(
    [calendar, notes, idle].map((groups) => groups.map((group) => group.title)),
    [["Refresh reminder copy"], ["Tag search"], []],
  );
  assert.ok(!workspaceThreads(calendar).has("notes-worker"));
  assert.ok(!workspaceThreads(notes).has("copy-worker"));
});

test("the exact shell run reconciles roster state and prevents a stale spinner", () => {
  const board = team({
    ownerRun: { status: "waiting", title: "Coordinate" },
    assignments: [
      { id: "approval", title: "Review", status: "assigned", threadId: "reviewer",
        run: { status: "waiting", activeRunId: "new", attention: "approval" } },
      { id: "done", title: "Edit", status: "editing", threadId: "former", run: { status: "completed" } },
      { id: "future", title: "Sync", status: "assigned", run: { status: "unrecognized" } },
    ],
  });
  const grouped = view([board], { reviewer: { status: "running", runId: "old" }, former: running() });
  assert.deepEqual(rows(grouped), [
    ["Coordinate", "Waiting"], ["Review", "Needs your approval"], ["Edit", "Worker finished"], ["Sync", "Status unknown"],
  ]);
  assert.ok(grouped[0]!.rows.every((row) => !row.running));
  assert.equal(workspaceSummary(grouped)?.attention, true);
});

test("a stale workspace cannot hide the current assignment for the same thread", () => {
  const old = team({ assignments: [{
    id: "copy", title: "Former review", status: "editing", threadId: "reviewer", run: { status: "completed" },
  }] });
  const current = team({ owner: "sync", title: "Calendar sync", assignments: [{
    id: "sync", title: "Review sync", status: "editing", threadId: "reviewer", run: { status: "running" },
  }] });
  assert.deepEqual(rows(view([old, current], {})), [["Review sync", "Working"]]);
});
