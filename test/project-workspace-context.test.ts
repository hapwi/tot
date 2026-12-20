import test from "node:test";
import assert from "node:assert/strict";
import { editProjectContext, projectContext, projectContextBrief } from "../src/project-context.ts";
import { bindActingFor } from "../src/acting-for.ts";
import { associateRequest } from "../src/request-owner.ts";
import { projectWorkerJob, rememberProjectJob } from "../src/project-jobs.ts";
import type { Store } from "../src/store.ts";

function memory() {
  const values = new Map<string, unknown>();
  return {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: unknown) => values.set(key, value),
  } as unknown as Pick<Store, "get" | "set">;
}

test("an empty registered folder is a valid target for new files only within its project", () => {
  const store = memory();
  store.set("discovery", { environmentId: "host", projects: [
    { id: "notes", workspaceRoot: "/projects/notes", repositoryIdentity: null },
    { id: "git", workspaceRoot: "/projects/git", repositoryIdentity: { id: "repo" } },
  ] } as unknown as import("../src/shared/settings.ts").DiscoveryRecord);
  for (const selection of [undefined, { documents: undefined, followup: false }, { documents: undefined, followup: true }]) {
    const context = projectContextBrief(store, "host", "notes", selection);
    assert.match(context, /\/projects\/notes.*empty folder.*create and verify.*requires Git or isolation/);
    assert.equal(projectContextBrief(store, "other", "notes", selection), "");
    assert.equal(projectContextBrief(store, "host", "git", selection), "");
  }
});

test("project context stays within the exact project and host and rejects stale writes", () => {
  const store = memory();
  const edit = (change: unknown) => editProjectContext(store, "host", "project", change);
  assert.equal(projectContextBrief(store, "host", "project"), "");
  edit({ revision: 0, kind: "instructions", text: "Verify dark mode." });
  const { documents: [doc] } = edit({ revision: 1, kind: "add", name: "Brief.md", text: "Project facts" });
  assert.match(projectContextBrief(store, "host", "project"), /Verify dark mode\..*reference material.*Brief\.md.*Project facts/s);
  assert.equal(projectContextBrief(store, "other-host", "project"), "");
  assert.equal(projectContextBrief(store, "host", "other-project"), "");
  assert.throws(() => edit({ revision: 1, kind: "remove", id: doc!.id }), /changed/);
  assert.throws(() => edit({ revision: 2, kind: "add", name: "../Brief.md", text: "Invalid" }), /text document/);
  assert.throws(() => edit({ revision: 2, kind: "add", name: "large.txt", text: "大".repeat(9_000) }), /24 KiB/);
  edit({ revision: 2, kind: "remove", id: doc!.id });
  assert.equal(projectContext(store, "host", "project").documents.length, 0);
  assert.doesNotMatch(projectContextBrief(store, "host", "project"), /Project facts/);
});

test("jobs group exact accepted owners across follow-ups, without grouping unrelated requests", () => {
  const store = memory();
  const env = "host", project = "project";
  rememberProjectJob(store, env, project, "request", "  Review\n Live Voice  ");
  associateRequest(store, "followup", "request");
  rememberProjectJob(store, env, project, "followup", "A later detail");
  for (const [threadId, originId] of [["one", "request"], ["two", "followup"], ["unrelated", "other"]]) {
    bindActingFor(store, { threadId, originId, environmentId: env, projectId: project, route: "child", dispatch: threadId });
  }
  const job = projectWorkerJob(store, env, project, "one");
  assert.deepEqual(job, { id: "request", title: "Review Live Voice" });
  assert.deepEqual(projectWorkerJob(store, env, project, "two"), job);
  assert.notEqual(projectWorkerJob(store, env, project, "unrelated")?.id, job?.id);
  assert.equal(projectWorkerJob(store, env, "different-project", "one"), undefined);
});
