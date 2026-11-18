import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { taskIssueCommand } from "../src/task-issues.ts";
import { workSummary } from "../src/work-summary.ts";
import { taskInList, taskTab } from "../src/shared/task-presentation.ts";
import { coordinatorTools } from "../src/provider/coordinator.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-local-issues-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const scope = {
    sourceId: "input",
    environmentId: "local",
    threadId: "main",
    projectId: "proj",
    coordinator: true,
  };
  return {
    store,
    scope,
    call: (name: string, args: Record<string, unknown> = {}) =>
      taskIssueCommand(store, scope, name, args),
  };
}

test("local issues use canonical Tasks identity, comments and history without launching a worker", (t) => {
  const { store, scope, call } = fixture(t);
  const issue = call("create_issue", {
    title: "Fix stale status",
    body: "Status shows old workers",
    labels: ["bug"],
  });
  assert.ok("key" in issue && typeof issue.key === "string");
  const key = issue.key;
  assert.deepEqual(
    call("create_issue", {
      title: "Fix stale status",
      body: "Status shows old workers",
      labels: ["bug"],
    }),
    issue,
  );
  assert.equal(store.all("work").length, 1);
  const row = () => workSummary(store, [], Date.now(), true).items.find((i) => i.id === key)!;
  assert.equal(row().title, "Fix stale status");
  assert.equal(row().isWorking, false);
  assert.equal(taskTab(row()), "Up next");
  call("comment_on_issue", { key, body: "Reproduced on reconnect" });
  call("comment_on_issue", { key, body: "Reproduced on reconnect" });
  assert.equal(row().issue?.commentCount, 1);
  assert.equal(row().issue?.lastComment, "Reproduced on reconnect");
  const read = call("read_issue", { key });
  assert.ok("comments" in read && Array.isArray(read.comments) && read.comments.length === 1);
  assert.equal(coordinatorTools.filter((tool) => tool.name === "create_issue").length, 1);
  call("set_issue_state", { key, state: "closed" });
  assert.equal(taskTab(row()), "History");
  assert.equal(taskInList(row()), false);
  assert.equal(store.get("provider-outcome:" + key), null);
  call("set_issue_state", { key, state: "open" });
  assert.equal(taskTab(row()), "Up next");
  const child = { ...scope, coordinator: false, threadId: "project-thread" };
  assert.throws(
    () => taskIssueCommand(store, child, "comment_on_issue", { key, body: "change" }),
    /Ask Tot/,
  );
  assert.throws(
    () => taskIssueCommand(store, { ...child, projectId: "elsewhere" }, "read_issue", { key }),
    /No matching/,
  );
});

test("issue search is paged and thread associations respect the accepted project", (t) => {
  const { store, call } = fixture(t);
  let key = "";
  for (let i = 0; i < 12; i++) {
    const item = call("create_issue", { title: "UI " + i });
    if ("key" in item) key = item.key;
  }
  const first = call("list_issues", { query: "UI" });
  assert.ok("issues" in first && first.issues?.length === 10 && first.nextOffset === 10);
  const second = call("list_issues", { query: "UI", offset: 10 });
  assert.ok("issues" in second && second.issues?.length === 2 && second.nextOffset === null);
  assert.throws(() => call("link_issue", { key, threadId: "missing" }), /accepted worker/);
  store.set("workers:source", [{ threadId: "worker", environmentId: "local", projectId: "proj" }]);
  call("link_issue", { key, threadId: "worker" });
  call("link_issue", { key, threadId: "worker" });
  const linked = call("list_thread_issues", { threadId: "worker" });
  assert.ok("issues" in linked && linked.issues?.length === 1);
  call("unlink_issue", { key, threadId: "worker" });
  const remaining = call("list_thread_issues", { threadId: "worker" });
  assert.ok("issues" in remaining && remaining.issues?.length === 0);
});
