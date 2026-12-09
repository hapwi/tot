import test from "node:test";
import assert from "node:assert/strict";
import { cleanupRemoteBranch } from "../src/remote-branch-cleanup.ts";

for (const scenario of [
  "remove",
  "absent",
  "pushurls",
  "destinations",
  "changed",
  "fork",
  "unmerged",
  "default",
  "dependent",
  "protected",
  "rules",
  "rewritten-default",
  "local",
  "checkout",
  "stale",
  "raced",
] as const) {
  test(`remote cleanup verifies every deletion precondition (${scenario})`, async () => {
    const calls: string[][] = [];
    let deleted = scenario === "absent";
    const head = "a".repeat(40);
    const run = async (command: string, args: string[]) => {
      calls.push([command, ...args]);
      if (command === "gh") {
        assert.notEqual(scenario, "absent", "a never-pushed branch needs no PR lookup");
        if (args[0] === "api")
          return args[1]?.includes("/rules/")
            ? JSON.stringify(scenario === "rules" ? [{ type: "deletion" }] : [])
            : JSON.stringify({ protected: scenario === "protected" });
        if (args.includes("merged"))
          return JSON.stringify(
            scenario === "unmerged"
              ? []
              : [
                  {
                    headRefOid: head,
                    headRefName: "feature",
                    baseRefName: "main",
                    isCrossRepository: scenario === "fork",
                    mergeCommit: { oid: head },
                  },
                ],
          );
        return JSON.stringify(scenario === "dependent" ? [{ number: 2 }] : []);
      }
      if (args.includes("get-url")) {
        if (scenario === "pushurls" && args.includes("--push"))
          return "https://github.com/owner/repo.git\nhttps://github.com/other/repo.git";
        if (scenario === "destinations" && !args.includes("--push"))
          return "https://github.com/other/repo.git";
        return "https://github.com/owner/repo.git";
      }
      if (args.includes("--symref"))
        return `ref: refs/heads/${scenario === "default" ? "feature" : "main"}\tHEAD\n${head}\tHEAD\n${deleted ? "" : `${scenario === "changed" ? "b".repeat(40) : head}\trefs/heads/feature`}`;
      if (args.includes("merge-base") && scenario === "rewritten-default")
        throw Error("Merge result is not in the default branch history");
      if (args.includes("worktree"))
        return scenario === "checkout" ? "branch refs/heads/feature\0" : "";
      if (args.includes("for-each-ref")) return scenario === "local" ? "refs/heads/feature" : "";
      if (args.includes("push")) {
        assert.ok(args.includes(`--force-with-lease=refs/heads/feature:${head}`));
        assert.ok(args.includes(":refs/heads/feature"));
        if (scenario === "raced") throw Error("lease rejected");
        deleted = true;
      }
      return deleted ? "" : `${head}\trefs/heads/feature`;
    };
    const action = () =>
      cleanupRemoteBranch(
        "/repo",
        "feature",
        head,
        () => {
          if (scenario === "stale") throw Error("source changed");
        },
        run,
      );
    if (scenario === "absent") assert.equal((await action()).status, "absent");
    else if (scenario === "remove") assert.equal((await action()).status, "removed");
    else await assert.rejects(action());
    assert.equal(
      calls.filter((call) => call.includes("push")).length,
      ["remove", "raced"].includes(scenario) ? 1 : 0,
    );
  });
}

test("a real expected-head lease preserves a remote branch changed during cleanup", async (t) => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const exec = promisify(execFile);
  const dir = await mkdtemp(join(tmpdir(), "tot-remote-cleanup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "repo"),
    remote = join(dir, "remote.git");
  const git = async (...args: string[]) => (await exec("git", args, { cwd: root })).stdout.trim();
  await exec("git", ["init", "-b", "main", root]);
  await exec("git", ["init", "--bare", "-b", "main", remote]);
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.test");
  await writeFile(join(root, "file"), "base");
  await git("add", "file");
  await git("commit", "-m", "base");
  const head = await git("rev-parse", "HEAD");
  await git("remote", "add", "origin", remote);
  await git("push", "origin", "main", "main:feature");
  await git("commit", "--allow-empty", "-m", "new work");
  await git("push", "origin", "main");
  const changed = await git("rev-parse", "HEAD");
  const run = async (command: string, args: string[]) => {
    if (command === "gh")
      return args.includes("merged")
        ? JSON.stringify([
            {
              headRefOid: head,
              headRefName: "feature",
              baseRefName: "main",
              isCrossRepository: false,
              mergeCommit: { oid: head },
            },
          ])
        : args[0] === "api" && !args[1]?.includes("/rules/")
          ? '{"protected":false}'
          : "[]";
    if (args.includes("get-url")) return "https://github.com/owner/repo.git";
    if (args.includes("push"))
      await exec("git", ["--git-dir", remote, "update-ref", "refs/heads/feature", changed]);
    return (await exec(command, args)).stdout.trim();
  };
  await assert.rejects(
    cleanupRemoteBranch(root, "feature", head, () => {}, run),
    /stale info|rejected/,
  );
  assert.equal((await git("ls-remote", "origin", "refs/heads/feature")).split("\t")[0], changed);
});

test("release-line branches stay protected while merged release-record PR branches can be retired", async () => {
  const head = "a".repeat(40);
  const run = async (_command: string, args: string[]) => {
    if (args.includes("get-url")) return "https://github.com/owner/repo.git";
    if (args.includes("--symref")) return `ref: refs/heads/main\tHEAD\n${head}\tHEAD`;
    return "";
  };
  for (const branch of ["release", "release/2.0", "release-v3.1"])
    await assert.rejects(
      cleanupRemoteBranch("/repo", branch, head, () => {}, run),
      /Preserve the live default and release branches/,
      branch,
    );
  const record = await cleanupRemoteBranch(
    "/repo",
    "release/record-1.17.0-publication",
    head,
    () => {},
    run,
  );
  assert.equal(record.status, "absent");
});
