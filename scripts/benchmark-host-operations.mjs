// Run against a clean baseline directory and the candidate. No live store or provider.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const roots = process.argv.slice(2);
assert.equal(roots.length, 2, "Pass the before and after source roots");
const temp = mkdtempSync(join(tmpdir(), "tot-operations-"));
const hash = data => createHash("sha256").update(data).digest("hex");
const stores = [];
try {
  const repo = join(temp, "repo");
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("-c", "user.name=Fixture", "-c", "user.email=test@localhost", "commit", "--allow-empty", "-qm", "base");
  const threads = Array.from({ length: 12 }, (_, i) => {
    const worktreePath = join(temp, "tree-" + i);
    git("worktree", "add", "-q", "-b", "worker-" + i, worktreePath);
    return { threadId: String(i), status: "running", projectId: "p", title: "Worker", worktreePath };
  });
  const t3 = { call: async (method, args) => method === "t3_thread_list"
    ? { threads, nextCursor: null } : { thread: threads[Number(args.threadId)] } };
  const projects = Array.from({ length: 50 }, (_, i) => ({
    id: i ? "p" + i : "p", title: "Project " + i, workspaceRoot: repo,
  }));
  const shell = { projects, threads: Array.from({ length: 50 }, (_, i) => ({
    id: "child-" + i, projectId: "p", status: "running", activeRunId: "r-" + i,
    lineage: { parentThreadId: "parent", relationshipToParent: "subagent" },
  })) };
  const message = "Implement fixture 999";
  const operations = [];
  for (const [side, root] of roots.entries()) {
    const load = name => import(pathToFileURL(resolve(root, "src", name + ".ts")));
    const { Store } = await load("store");
    const { StateProjector } = await load("state-feed");
    const { preparedBriefForMessage } = await load("chat/developer-brief");
    const { activeProjectWork } = await load("chat/project-bots");
    const { projectBrief } = await load("project-brief");
    const { projectTargets } = await load("workbench");
    const store = new Store(join(temp, "data-" + side));
    stores.push(store);
    store.transaction(() => {
      store.set("connection", { endpoint: "http://127.0.0.1:3773", environmentId: "local" });
      store.set("discovery", { environmentId: "local", projects, providers: [] });
      for (let i = 0; i < 6000; i++) {
        const id = "a" + i, at = new Date(i * 1000).toISOString();
        store.put("work", { id, project_id: projects[i % 50].id, coordinator_id: "main", request: id,
          prompt: "fixture ".repeat(80), status: i === 5999 ? "sending" : "completed",
          thread_id: "main", run_id: "run-" + i, created_at: at, updated_at: at });
        if (i % 50 === 0) {
          store.set("work-environment:" + id, "local");
          store.set("workers:" + id, [{ environmentId: "local", projectId: "p", threadId: id, status: "running" }]);
        }
        if (i < 1000) {
          const text = "Implement fixture " + i;
          store.set("developer-brief:ref:" + i, { message: text, fingerprint: hash(text), context: "fixture ".repeat(80) });
          store.put("messages", { id, role: i % 2 ? "assistant" : "user", text, project_id: "p", created_at: at });
        }
      }
    });
    const projector = new StateProjector({ store });
    operations.push({
      dispatch: () => store.all("work", "status='sending' ORDER BY created_at,rowid"),
      run: () => store.all("work", "run_id=?", "run-5999"),
      brief: () => preparedBriefForMessage(store, message),
      context: () => projectBrief(store, "p"),
      inventory: () => activeProjectWork(store, shell),
      history: () => JSON.stringify(projector.messages(150)),
      targets: async () => (await projectTargets(store, t3, "p")).targets.map(({ workspace, ...target }) =>
        [target, workspace.scope, workspace.threadId]),
    });
  }
  for (const [name, count] of Object.entries({dispatch: 1, run: 1, brief: 1, context: 6, inventory: 50, history: 150, targets: 13})) {
    const times = [[], []];
    let expected;
    for (let i = 0; i < 13; i++) {
      for (const side of i % 2 ? [1, 0] : [0, 1]) {
        const start = performance.now();
        const result = await operations[side][name]();
        const ms = performance.now() - start;
        if (i >= 2) times[side].push(ms);
        const check = name === "history" ? JSON.parse(result).messages : name === "context" ? result.goals :
          name === "brief" ? [result.message] : result;
        assert.equal(check.length, count);
        const digest = hash(JSON.stringify(result));
        expected ??= digest;
        assert.equal(digest, expected);
      }
    }
    console.log(name, ...times.map(t => t.sort((a, b) => a - b)[5].toFixed(4)), expected);
  }
} finally {
  for (const store of stores) store.close();
  rmSync(temp, { recursive: true, force: true });
}
