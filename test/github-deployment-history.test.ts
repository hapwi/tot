import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GithubReadError,
  parseDeploymentCursor,
  parseGhResponse,
  parseGithubRemote,
  readDeploymentHistory,
  resolveGithubRepository,
  type DeploymentCursor,
  type GithubGet,
} from "../src/github-deployment-history.ts";

const repository = { owner: "acme", name: "site", fullName: "acme/site" };
const now = new Date("2026-11-19T12:00:00Z");
const sha = (n: number) => n.toString(16).padStart(40, "0");

type FakeDeployment = {
  id: number;
  environment: string;
  production?: boolean;
  transient?: boolean;
  created?: string;
  sha?: string;
};
type FakeStatus = {
  id: number;
  state: string;
  environment_url?: string;
  log_url?: string;
  target_url?: string;
  description?: string;
};

function fakeGithub(pageSize = 100) {
  const deployments: FakeDeployment[] = [];
  const statuses = new Map<number, FakeStatus[]>();
  const calls: string[] = [];
  let fail: ((path: string) => boolean) | null = null;
  const etagOf = (value: unknown) => `W/"${JSON.stringify(value).length}:${JSON.stringify(value)}"`;
  const page = (items: unknown[], path: string, base: string) => {
    const number = Number(new URLSearchParams(path.split("?")[1]).get("page") ?? 1);
    const body = items.slice((number - 1) * pageSize, number * pageSize);
    const next =
      number * pageSize < items.length ? `${base}?per_page=100&page=${number + 1}` : undefined;
    return { body, next };
  };
  const get: GithubGet = async (path, etag) => {
    calls.push(etag ? `${path} [etag]` : path);
    if (fail?.(path)) throw new GithubReadError("unavailable");
    const statusMatch = path.match(/deployments\/(\d+)\/statuses/);
    if (statusMatch) {
      const items = [...(statuses.get(Number(statusMatch[1])) ?? [])]
        .sort((a, b) => b.id - a.id)
        .map((status) => ({
          ...status,
          created_at: new Date(Date.UTC(2026, 10, 1) + status.id * 1000).toISOString(),
        }));
      const { body, next } = page(
        items,
        path,
        `repos/acme/site/deployments/${statusMatch[1]}/statuses`,
      );
      const tag = etagOf(body);
      if (etag === tag) return { status: 304 };
      return { status: 200, body, etag: tag, ...(next ? { next } : {}) };
    }
    const items = [...deployments]
      .sort((a, b) => b.id - a.id)
      .map((d) => ({
        id: d.id,
        sha: d.sha ?? sha(d.id),
        environment: d.environment,
        production_environment: d.production ?? d.environment === "production",
        transient_environment: d.transient ?? false,
        created_at: d.created ?? "2026-11-18T00:00:00Z",
      }));
    const { body, next } = page(items, path, "repos/acme/site/deployments");
    const tag = etagOf(body);
    if (etag === tag) return { status: 304 };
    return { status: 200, body, etag: tag, ...(next ? { next } : {}) };
  };
  return {
    get,
    calls,
    deploy(d: FakeDeployment, ...states: FakeStatus[]) {
      deployments.push(d);
      statuses.set(d.id, states);
    },
    status(id: number, status: FakeStatus) {
      statuses.get(id)!.push(status);
    },
    failWhen(predicate: ((path: string) => boolean) | null) {
      fail = predicate;
    },
  };
}

async function read(github: ReturnType<typeof fakeGithub>, cursor: DeploymentCursor | null) {
  const result = await readDeploymentHistory({ repository, cursor, get: github.get, now });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error("unreachable");
  // The cursor must survive a JSON round trip as the caller persists it.
  const restored = parseDeploymentCursor(
    JSON.parse(JSON.stringify(result.cursor)),
    repository.fullName,
  );
  assert.deepEqual(restored, result.cursor);
  return result;
}

test("strict GitHub remote parsing", () => {
  assert.deepEqual(parseGithubRemote("git@github.com:acme/site.git"), repository);
  assert.equal(parseGithubRemote("https://github.com/acme/site")?.fullName, "acme/site");
  assert.equal(parseGithubRemote("ssh://git@github.com/acme/site.git\n")?.fullName, "acme/site");
  for (const bad of [
    "https://token@github.com/acme/site.git",
    "https://github.com.evil.test/acme/site",
    "https://github.com/acme/site/tree/main",
    "https://gitlab.com/acme/site",
    "http://github.com/acme/site",
    "https://github.com/../site",
    "/srv/acme/site.git",
  ])
    assert.equal(parseGithubRemote(bad), null, bad);
});

test("resolves a checkout to its github.com repository with local git only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tot-deploy-remote-"));
  try {
    execFileSync("git", ["init", "-q", dir]);
    assert.equal(await resolveGithubRepository(dir), null);
    execFileSync("git", [
      "-C",
      dir,
      "remote",
      "add",
      "upstream",
      "https://github.com/other/fork.git",
    ]);
    assert.equal((await resolveGithubRepository(dir))?.fullName, "other/fork");
    execFileSync("git", ["-C", dir, "remote", "add", "origin", "git@github.com:acme/site.git"]);
    assert.deepEqual(await resolveGithubRepository(dir), repository);
    assert.equal(await resolveGithubRepository(join(dir, "missing")), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("first observation is a quiet baseline that still tracks pending production deploys", async () => {
  const github = fakeGithub();
  github.deploy({ id: 1, environment: "production" }, { id: 10, state: "success" });
  github.deploy({ id: 2, environment: "production" }, { id: 20, state: "failure" });
  github.deploy({ id: 3, environment: "Preview" }, { id: 30, state: "in_progress" });
  github.deploy({ id: 4, environment: "production" }, { id: 40, state: "in_progress" });
  github.deploy(
    { id: 5, environment: "production", created: "2026-10-01T00:00:00Z" },
    { id: 50, state: "pending" },
  );

  const first = await read(github, null);
  assert.equal(first.baseline, true);
  assert.deepEqual(first.facts, []);
  assert.deepEqual(
    first.cursor.pending.map((entry) => entry.id),
    [4],
  ); // abandoned and preview ignored
  assert.equal(first.cursor.highWater, 5);

  github.status(4, {
    id: 41,
    state: "success",
    environment_url: "https://acme.example/",
    log_url: "https://user:pw@logs.example/4",
    target_url: "https://ci.example/4",
    description: " Deployed\u0007 to\nproduction ",
  });
  const second = await read(github, first.cursor);
  assert.deepEqual(second.facts, [
    {
      id: "acme/site#4/41",
      repository: "acme/site",
      deploymentId: 4,
      statusId: 41,
      commit: sha(4),
      environment: "production",
      status: "success",
      at: new Date(Date.UTC(2026, 10, 1) + 41_000).toISOString(),
      live: true,
      url: "https://acme.example/",
      logUrl: "https://ci.example/4",
      description: "Deployed to production",
    },
  ]);
  assert.deepEqual(second.cursor.pending, []);
});

test("idle reads are conditional and return the same cursor", async () => {
  const github = fakeGithub();
  github.deploy({ id: 1, environment: "production" }, { id: 10, state: "queued" });
  const { cursor } = await read(github, null);
  github.calls.length = 0;
  const idle = await read(github, cursor);
  assert.deepEqual(idle.facts, []);
  assert.deepEqual(idle.cursor, cursor);
  assert.deepEqual(github.calls, [
    "repos/acme/site/deployments?per_page=100 [etag]",
    "repos/acme/site/deployments/1/statuses?per_page=100 [etag]",
  ]);
});

test("offline catch-up paginates, skips previews and marks only the newest success live", async () => {
  const github = fakeGithub(2);
  github.deploy({ id: 1, environment: "production" }, { id: 10, state: "success" });
  const { cursor } = await read(github, null);
  github.calls.length = 0;
  // While offline: five more deployments across three pages.
  github.deploy(
    { id: 2, environment: "production" },
    { id: 21, state: "in_progress" },
    { id: 22, state: "success" },
  );
  github.deploy({ id: 3, environment: "preview", production: false }, { id: 31, state: "success" });
  github.deploy(
    { id: 4, environment: "production" },
    { id: 41, state: "error", description: "Build failed" },
  );
  github.deploy(
    { id: 5, environment: "pr-12", production: true, transient: true },
    { id: 51, state: "success" },
  );
  github.deploy({ id: 6, environment: "production" }, { id: 61, state: "success" });

  const result = await read(github, cursor);
  assert.deepEqual(
    result.facts.map((fact) => [fact.id, fact.status, fact.live]),
    [
      ["acme/site#2/22", "success", false],
      ["acme/site#4/41", "error", false],
      ["acme/site#6/61", "success", true],
    ],
  );
  assert.equal(result.truncated, false);
  assert.equal(result.cursor.highWater, 6);
  assert.ok(github.calls.includes("repos/acme/site/deployments?per_page=100&page=3"));
  assert.ok(!github.calls.includes("repos/acme/site/deployments?per_page=100&page=4"));
});

test("an older deployment finishing after a newer success is stale, not live", async () => {
  const github = fakeGithub();
  github.deploy({ id: 1, environment: "production" }, { id: 10, state: "in_progress" });
  github.deploy({ id: 2, environment: "production" }, { id: 20, state: "success" });
  const { cursor } = await read(github, null);
  github.status(1, { id: 30, state: "success" });
  const result = await read(github, cursor);
  assert.deepEqual(
    result.facts.map((fact) => [fact.deploymentId, fact.live]),
    [[1, false]],
  );
});

test("pending deployments complete across several reads and each status reports once", async () => {
  const github = fakeGithub();
  const base = await read(github, null);
  github.deploy({ id: 7, environment: "production" });
  const queued = await read(github, base.cursor);
  assert.deepEqual(queued.facts, []);
  assert.deepEqual(
    queued.cursor.pending.map((entry) => entry.id),
    [7],
  );
  github.status(7, { id: 70, state: "in_progress" });
  const running = await read(github, queued.cursor);
  assert.deepEqual(running.facts, []);
  github.status(7, { id: 71, state: "failure" });
  const done = await read(github, running.cursor);
  assert.deepEqual(
    done.facts.map((fact) => fact.id),
    ["acme/site#7/71"],
  );
  // Restart replay: re-reading from the previous cursor yields the same stable identity.
  const replay = await read(github, running.cursor);
  assert.deepEqual(
    replay.facts.map((fact) => fact.id),
    ["acme/site#7/71"],
  );
  const after = await read(github, done.cursor);
  assert.deepEqual(after.facts, []);
});

test("errors return no progress and the next read from the old cursor catches up", async () => {
  const github = fakeGithub();
  github.deploy({ id: 1, environment: "production" }, { id: 10, state: "in_progress" });
  const { cursor } = await read(github, null);
  const snapshot = structuredClone(cursor);
  github.status(1, { id: 11, state: "success" });
  github.deploy({ id: 2, environment: "production" }, { id: 20, state: "success" });
  github.failWhen((path) => path.includes("/2/statuses"));
  assert.deepEqual(await readDeploymentHistory({ repository, cursor, get: github.get, now }), {
    ok: false,
    error: "unavailable",
  });
  assert.deepEqual(cursor, snapshot);
  github.failWhen(null);
  const result = await read(github, cursor);
  assert.deepEqual(
    result.facts.map((fact) => [fact.id, fact.live]),
    [
      ["acme/site#1/11", false],
      ["acme/site#2/20", true],
    ],
  );
});

test("rejects foreign or malformed cursors so the caller re-baselines", () => {
  const cursor = {
    version: 1,
    repository: "acme/site",
    highWater: 3,
    pending: [],
    latestSuccess: {},
  };
  assert.deepEqual(parseDeploymentCursor(cursor, "Acme/Site"), cursor);
  assert.equal(parseDeploymentCursor(cursor, "acme/other"), null);
  assert.equal(parseDeploymentCursor({ ...cursor, version: 2 }, "acme/site"), null);
  assert.equal(parseDeploymentCursor({ ...cursor, pending: [{ id: "x" }] }, "acme/site"), null);
  assert.equal(parseDeploymentCursor("{}", "acme/site"), null);
});

test("parses gh -i output including 304, pagination and rate limits", () => {
  const ok = parseGhResponse(
    [
      "HTTP/2.0 200 OK",
      'Etag: W/"abc"',
      'Link: <https://api.github.com/repositories/9/deployments?per_page=100&page=2>; rel="next", <https://api.github.com/repositories/9/deployments?per_page=100&page=5>; rel="last"',
      "",
      '[{"id":1}]',
    ].join("\r\n"),
  );
  assert.deepEqual(ok, {
    status: 200,
    body: [{ id: 1 }],
    etag: 'W/"abc"',
    next: "repositories/9/deployments?per_page=100&page=2",
  });
  assert.deepEqual(parseGhResponse("HTTP/2.0 304 Not Modified\nEtag: x\n\n"), { status: 304 });
  assert.throws(() => parseGhResponse("HTTP/2.0 403 Forbidden\nX-Ratelimit-Remaining: 0\n\n{}"), {
    kind: "rate_limited",
  });
  assert.throws(() => parseGhResponse("HTTP/2.0 404 Not Found\n\n{}"), { kind: "unavailable" });
  const foreign = parseGhResponse(
    'HTTP/2.0 200 OK\nLink: <https://evil.test/repos/a/b/deployments?page=2>; rel="next"\n\n[]',
  );
  assert.equal("next" in foreign, false);
});

test("a burst exceeding one status-read budget drains after restarting without skipping deployments", async () => {
  const github = fakeGithub(3);
  const baseline = await read(github, null);
  for (let id = 1; id <= 65; id++)
    github.deploy({ id, environment: "production" }, { id: id * 10, state: "success" });
  let cursor = baseline.cursor;
  const ids: number[] = [];
  for (let pass = 0; pass < 4; pass++) {
    const next = await read(github, JSON.parse(JSON.stringify(cursor)));
    ids.push(...next.facts.map((f) => f.deploymentId));
    cursor = next.cursor;
  }
  assert.deepEqual(
    ids,
    Array.from({ length: 65 }, (_, i) => i + 1),
  );
});
