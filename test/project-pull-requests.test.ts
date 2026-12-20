import assert from "node:assert/strict";
import test from "node:test";
import {
  readProjectPullRequests,
  readRegisteredProjectPullRequests,
  type ProjectPullRequestListPage,
} from "../src/chat/project-pull-requests.ts";

const window = { from: "2026-11-23T00:00:00-07:00", before: "2026-11-24T00:00:00-07:00" };
const cursor = { "github.com acme/web": "2026-11-23T14:00:00Z|15|22" };
const pr = {
  host: "github.com",
  repository: "acme/web",
  projectId: "web",
  projectTitle: "Web",
  number: 22,
  title: "Merged work",
  url: "https://github.com/acme/web/pull/22",
  state: "merged",
  isDraft: false,
  baseBranch: "main",
  headBranch: "fix/work",
  updatedAt: "2026-11-23T14:00:00Z",
  mergedAt: "2026-11-23T13:00:00Z",
};
const page: ProjectPullRequestListPage = {
  entries: [pr],
  errors: [],
  providers: [],
  truncated: false,
  nextCursors: {},
};

test("Tot limits PR reads to current, user-added projects and never falls back to all repositories", async () => {
  type Client = Parameters<typeof readRegisteredProjectPullRequests>[0];
  const calls: unknown[] = [];
  const runtime = { environmentId: "tot", workspace: "/data/private", baseDir: "/data" };
  const projects = [
    { id: "web", workspaceRoot: "/projects/web" },
    { id: "chat", workspaceRoot: "/data/private" },
    { id: "scratch", workspaceRoot: "/data/scratch" },
    { id: "gone", workspaceRoot: "/projects/gone", deletedAt: "2026-11-25" },
  ];
  const rpc = {
    runtime: () => runtime,
    projectSnapshot: async () => projects,
    request: async (_tag: string, request: { projectIds?: string[] }) => {
      calls.push(request.projectIds);
      return page;
    },
  } as unknown as Client;
  assert.deepEqual((await readRegisteredProjectPullRequests(rpc, {})).pullRequests, [pr]);
  for (const projectId of ["chat", "scratch", "gone", "not-registered"])
    await assert.rejects(readRegisteredProjectPullRequests(rpc, { projectIds: [projectId] }), /already added to Tot/);
  projects.shift();
  assert.deepEqual((await readRegisteredProjectPullRequests(rpc, {})).pullRequests, []);
  assert.deepEqual(calls, [["web"]]);
});

test("only the observation-aware projection returns the forge timestamp and head-check rollup", async () => {
  const observed = { ...pr, createdAt: "2026-11-22T12:00:00Z", observedAt: 1_797_600_000_000, checksState: "failing" as const };
  const read = async () => ({ ...page, entries: [observed] });
  assert.deepEqual((await readProjectPullRequests({ state: "all" }, read)).pullRequests, [pr]);
  assert.deepEqual((await readProjectPullRequests({ state: "all" }, read, { includeObservation: true })).pullRequests, [observed]);
});

test("merge reports read all registered repositories and continue after an empty filtered page", async () => {
  let calls = 0;
  const result = await readProjectPullRequests({ mergedBetween: window }, async (input) => {
    assert.equal(input.projectIds, undefined);
    assert.equal(input.state, "merged");
    assert.deepEqual(input.mergedBetween, {
      from: "2026-11-23T07:00:00.000Z",
      before: "2026-11-24T07:00:00.000Z",
    });
    if (++calls === 1) {
      assert.equal(input.cursors, undefined);
      return { ...page, entries: [], truncated: true, nextCursors: cursor };
    }
    assert.deepEqual(input.cursors, cursor);
    return page;
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.pullRequests, [pr]);
  assert.equal(result.complete, true);
});

test("a failed later forge read keeps verified PRs and the retry cursor", async () => {
  const result = await readProjectPullRequests({ mergedBetween: window }, async (input) => {
    if (input.cursors) throw new Error("Forge unavailable");
    return { ...page, nextCursors: cursor, truncated: true };
  });
  assert.deepEqual(result.pullRequests, [pr]);
  assert.deepEqual(result.nextCursors, cursor);
  assert.equal(result.complete, false);
  assert.match(result.coverageIssues[0]!, /could not be read/);
});
