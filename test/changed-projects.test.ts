import { Store } from "../src/store.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { changedProjects } from "../src/workbench.ts";

test("project inventory distinguishes changes, non-Git folders and unavailable folders without command dumps", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-changes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projects = [];
  for (const name of ["changed", "clean", "non-git", ".t3/scratch", "chat/backend-data/scratch"]) {
    const workspaceRoot = join(root, name);
    await mkdir(workspaceRoot, { recursive: true });
    projects.push({ id: name, title: name, workspaceRoot });
    if (!["changed", "clean"].includes(name)) continue;
    execFileSync("git", ["init", "-q", workspaceRoot]);
    await writeFile(join(workspaceRoot, "README.md"), "Before\n");
    execFileSync("git", ["-C", workspaceRoot, "add", "."]);
    execFileSync("git", [
      "-C",
      workspaceRoot,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@localhost",
      "commit",
      "-qm",
      "baseline",
    ]);
    if (name === "changed")
      await writeFile(join(workspaceRoot, "README.md"), "After\nAnother line\n");
  }
  projects.push({ id: "missing", title: "missing", workspaceRoot: join(root, "missing") });
  const store = new Store(join(root, "state"));
  t.after(() => store.close());
  store.set("connection", { environmentId: "env", endpoint: "http://127.0.0.1:3773" });
  store.set("discovery", { environmentId: "env", projects });
  const result = await changedProjects(store);
  assert.deepEqual(
    result.items.map((project) => [project.projectId, project.additions, project.deletions]),
    [["changed", 2, 1]],
  );
  assert.deepEqual(
    result.nonGit.map((project) => project.projectId),
    ["non-git"],
  );
  assert.deepEqual(
    result.unavailable.map((project) => project.projectId),
    ["missing"],
  );
  assert.doesNotMatch(JSON.stringify(result), /Command failed|git -C|GIT_DISCOVERY|\/scratch/);
});
