import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { readProjectActivity } from "../backend/apps/server/src/orchestration-v2/ProjectActivity.ts";
import {
  overviewDay,
  readOverviewPullRequests,
  readProjectOverview,
} from "../src/chat/project-overview.ts";
import type { ProjectPullRequestListPage } from "../src/chat/project-pull-requests.ts";
import type { T3ChatClient } from "../src/chat/t3-client.ts";

const day = overviewDay("America/Phoenix", "2026-11-27T15:00:00Z");
const past = "2026-11-25T22:00:00.000Z";
const within = "2026-11-26T15:00:00.000Z";
const later = "2026-11-28T15:00:00.000Z";
const providers = [{ host: "github.com", configured: true, detail: null, projectCount: 1 }];

test("yesterday is the local calendar day before the scheduled occurrence", () => {
  assert.deepEqual(day, {
    date: "2026-11-26",
    timeZone: "America/Phoenix",
    from: "2026-11-26T07:00:00.000Z",
    before: "2026-11-27T07:00:00.000Z",
  });
  const spring = overviewDay("America/New_York", "2026-03-09T09:00:00Z");
  const fall = overviewDay("America/New_York", "2026-11-02T09:00:00Z");
  assert.equal(Date.parse(spring.before) - Date.parse(spring.from), 23 * 3600000);
  assert.equal(Date.parse(fall.before) - Date.parse(fall.from), 25 * 3600000);
  assert.throws(() => overviewDay("America/Phoenix", later, "2026-02-30"), /real calendar/);
});

const pr = (number: number, row: Partial<ProjectPullRequestListPage["entries"][number]> = {}) => ({
  host: "github.com",
  repository: "owner/project",
  projectId: "p",
  projectTitle: "Project",
  number,
  url: "https://github.com/owner/project/pull/" + number,
  title: "Example " + number,
  state: "open",
  isDraft: false,
  headBranch: "work",
  baseBranch: "main",
  createdAt: past,
  updatedAt: later,
  ...row,
});

test("PR report uses merge time and keeps end-of-day and current status separate", async () => {
  const first = [
    pr(1, { state: "merged", mergedAt: day.from }),
    pr(2, { state: "merged", mergedAt: day.before, createdAt: within }),
    pr(3, { closedAt: within, state: "closed" }),
    pr(4, { updatedAt: within }),
  ];
  const result = await readOverviewPullRequests(
    day,
    async (cursors): Promise<ProjectPullRequestListPage> => {
      if (!cursors)
        return {
          entries: first,
          nextCursors: { repo: "next" },
          truncated: true,
          errors: [],
          providers,
        };
      assert.deepEqual(cursors, { repo: "next" });
      return {
        entries: [
          first[0]!,
          pr(5, { state: "merged", mergedAt: past, updatedAt: within }),
          pr(6, { state: "merged", mergedAt: within }),
          pr(7, { createdAt: day.before }),
          pr(8, { state: "merged" }),
        ],
        nextCursors: {},
        truncated: false,
        errors: [],
        providers,
      };
    },
  );
  assert.deepEqual(
    result.merged.map((row) => row.number),
    [6, 1],
  );
  assert.deepEqual(
    result.notMergedByEnd.map((row) => row.number),
    [2, 3, 4],
  );
  assert.equal(result.notMergedByEnd[0]?.stateNow, "merged");
  assert.equal(result.notMergedByEnd[1]?.closedAt, within);
  assert.match(result.gaps[0]!, /without its merge time/);
});

test("the report preserves other projects when a forge fails", async () => {
  const rpc = {
    runtime: () => ({ environmentId: "local", baseDir: "/tot", workspace: "/tot/chat" }),
    projectSnapshot: async () => [
      { id: "chat", title: "Main", workspaceRoot: "/tot/chat" },
      { id: "a", title: "First", workspaceRoot: "/a" },
      { id: "b", title: "Second", workspaceRoot: "/b" },
      { id: "c", title: "Third", workspaceRoot: "/c" },
    ],
    request: async (name: string, args: { projectIds: string[]; updatedSince?: string }) => {
      if (name === "orchestration.projectActivity") {
        assert.deepEqual(args.projectIds, ["a", "b", "c"]);
        return [];
      }
      assert.equal(args.updatedSince, day.from);
      if (args.projectIds[0] === "b") throw new Error("Forge sign-in unavailable.");
      return {
        entries: args.projectIds[0] === "a" ? [pr(1, { mergedAt: within, state: "merged" })] : [],
        errors: [],
        providers,
        nextCursors: {},
        truncated: false,
      };
    },
  } as unknown as T3ChatClient;
  const result = await readProjectOverview(rpc, day);
  assert.deepEqual(
    result.projects.map((project) => project.projectId),
    ["a", "b", "c"],
  );
  assert.equal(result.projects[0]?.pullRequests.mergedCount, 1);
  assert.deepEqual(result.projects[1]?.pullRequests.gaps, ["Forge sign-in unavailable."]);
  assert.equal(result.projects[2]?.work.runCount, 0);
  assert.deepEqual(result.projects[2]?.pullRequests.gaps, []);
  await assert.rejects(readProjectOverview(rpc, day, ["chat"]), /exact registered projects?/i);
});

test("native work query reads old runs of archived threads without paging transcripts", () => {
  using db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT, project_id TEXT, title TEXT, deleted_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_runs (
      thread_id TEXT, run_id TEXT, status TEXT, requested_at TEXT, completed_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT, run_id TEXT, thread_id TEXT, node_id TEXT, role TEXT, streaming INTEGER,
      created_at TEXT, payload_json TEXT
    );
    INSERT INTO orchestration_v2_projection_threads VALUES
      ('bot', 'p', 'Archived project bot', NULL, '{}'),
      ('child', 'p', 'Private helper', NULL, '{"lineage":{"parentThreadId":"bot"}}'),
      ('other', 'other', 'Other project', NULL, '{}');
  `);
  const run = db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?)");
  const metadata = JSON.stringify({ rootNodeId: "root", startedAt: past });
  run.run("bot", "yesterday", "completed", past, within, metadata);
  run.run("bot", "today", "completed", later, later, "{}");
  run.run("bot", "at-cutoff", "queued", day.before, null, "{}");
  run.run("bot", "carried-over", "running", past, null, metadata);
  run.run("child", "child", "completed", within, within, metadata);
  run.run("other", "other", "completed", within, within, metadata);
  db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run(
    "m",
    "yesterday",
    "bot",
    "root",
    "assistant",
    0,
    within,
    '{"text":"Fixed the draft."}',
  );

  // Use real SQLite for the production tagged query, with interpolation equivalent to SqlClient.
  const sql = Object.assign(
    (parts: TemplateStringsArray, ...values: (string | string[])[]) =>
      db
        .prepare(
          parts.reduce((text, part, i) => {
            const value = values[i - 1];
            return i === 0
              ? part
              : text + (Array.isArray(value) ? `(${value.map(() => "?").join(",")})` : "?") + part;
          }, ""),
        )
        .all(...values.flat()),
    { in: (values: string[]) => values },
  );
  const rows = readProjectActivity(
    sql as never,
    { projectIds: ["p"], from: day.from, before: day.before } as never,
  ) as unknown as { runId: string; count: number; summary: string | null }[];
  assert.deepEqual(
    rows.map(({ runId, count, summary }) => ({ runId, count, summary })),
    [
      { runId: "carried-over", count: 2, summary: null },
      { runId: "yesterday", count: 2, summary: "Fixed the draft." },
    ],
  );
});

test("a scheduled overview stays anchored to its occurrence and keeps offline peers visible", async () => {
  const { callHostTool } = await import("../src/chat/host-tools.ts");
  const session = { id: "session", epoch: "epoch", activeInputId: "input" };
  const routineScope = { timeZone: day.timeZone, scheduledFor: "2026-11-27T15:00:00Z" };
  const chat = {
    requireSession: () => session,
    session: () => session,
    store: {
      get: (key: string) =>
        key === "provider-input:input" ? { workId: "work", routineScope } : null,
    },
    work: () => ({ id: "work", run_id: "current" }),
    source: () => ({ verify: async () => {}, assertCurrent: () => {} }),
    rpc: {
      runtime: () => ({ environmentId: "local", baseDir: "/tot", workspace: "/tot/chat" }),
      projectSnapshot: async () => [],
    },
    hostLinks: {
      view: () => ({
        hosts: [
          { id: "mac", label: "Mac", available: true, environmentId: "mac" },
          { id: "offline", label: "Offline", available: false },
        ],
      }),
      call: async (_: string, request: { operation: string; reportDay: unknown }) => {
        assert.equal(request.operation, "project_overview");
        assert.deepEqual(request.reportDay, { date: day.date, timeZone: day.timeZone });
        return { projects: [] };
      },
    },
  };
  const report = await callHostTool(chat as never, "tot_project_overview", {}, {} as never);
  assert.ok(report && typeof report === "object" && "day" in report && "hostGaps" in report);
  assert.deepEqual(report.day, day);
  assert.deepEqual(report.hostGaps, [
    { host: "Offline", message: "This Tot host’s pairing grant is unavailable." },
  ]);
  Object.assign(routineScope, { projectId: "only" });
  await assert.rejects(
    callHostTool(chat as never, "tot_project_overview", { projectIds: ["other"] }, {} as never),
    /scoped to its saved project/,
  );
});
