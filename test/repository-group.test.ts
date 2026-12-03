import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { createRepositoryGroup, groupWorkerFolder } from "../backend/packages/shared/src/repositoryGroup.ts";
import { projectGit } from "../backend/packages/shared/src/projectGitSource.ts";

test("a grouped worker edits two repositories independently and resumes its original checkouts", async t => {
  const dir = await mkdtemp(join(tmpdir(), "tot-group-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projects: { id: string; workspaceRoot: string }[] = [];
  for (const id of ["api", "client"]) {
    const workspaceRoot = join(dir, id);
    await mkdir(workspaceRoot);
    await projectGit(workspaceRoot, ["init", "-b", "main"]);
    await writeFile(join(workspaceRoot, "source"), id);
    await projectGit(workspaceRoot, ["add", "source"]);
    await projectGit(workspaceRoot, ["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "initial"]);
    await projectGit(workspaceRoot, ["remote", "add", "origin", "https://example.org/company/" + id + ".git"]);
    projects.push({ id, workspaceRoot });
  }
  const group = await createRepositoryGroup(join(dir, "one"), "host", projects);
  const other = await createRepositoryGroup(join(dir, "two"), "another host", [...projects].reverse());
  assert.equal(group.projectId, other.projectId);
  const lookup = async (id: string) => projects.find(p => p.id === id)?.workspaceRoot;
  const root = dirname(group.workspaceRoot);
  const [a, b] = await Promise.all(["worker-a", "worker-b"].map(id => groupWorkerFolder(root, id, lookup)));
  for (const p of projects) {
    await writeFile(join(a, p.id, "source"), "worker A edited " + p.id);
    assert.match(await projectGit(join(a, p.id), ["status", "--porcelain"]), /M source/);
    assert.equal(await readFile(join(b, p.id, "source"), "utf8"), p.id);
    assert.equal(await readFile(join(p.workspaceRoot, "source"), "utf8"), p.id);
  }
  assert.equal(await groupWorkerFolder(root, "worker-a", lookup), a);
  assert.equal(await readFile(join(a, "api/source"), "utf8"), "worker A edited api");
  await assert.rejects(groupWorkerFolder(root, "new", async id => id === "api" ? undefined : lookup(id)), /no longer registered/);
  await assert.rejects(groupWorkerFolder(root, "worker-a", async () => undefined), /no longer registered/);
  assert.ok(await groupWorkerFolder(root, "new", lookup));
});
