import {
  approvePreview,
  previewBoards,
  previewStatus,
  updatePreview,
} from "../foundry/preview.ts";
import { assertManagedCleanupOwners } from "../src/managed-worktree-cleanup.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, fork } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Store } from "../src/store.ts";
import {
  contributorKey,
  projectTeamActivity,
  projectTeamTitle,
  sharedProjectWork,
  teamDispatch,
  teamSummary,
} from "../foundry/workspace.ts";

type Actor = Parameters<typeof sharedProjectWork>[1];
type Args = Record<string, unknown>;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
function approveFixture(store: Store, actor: Actor, ids?: string[]) {
  const board = previewBoards(store, actor.environmentId, actor.projectId, [actor.parentId!]).find(
    (b) => b.owner === actor.threadId,
  )!;
  const current = updatePreview(
    store,
    board,
    actor.root,
    {
      revision: board.revision,
      previewVersion: previewStatus(store, board)?.version ?? 0,
      ...(ids ? { ids } : { whole: true }),
    },
    "fixture",
  );
  return approvePreview(store, board, current.version, current.current!.snapshot);
}
function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-team-")),
    root = join(dir, "repo"),
    checkout = join(dir, "team");
  const data = join(dir, "state");
  mkdirSync(root);
  git(root, "init", "-qb", "main");
  git(root, "config", "user.email", "fixture@example.invalid");
  git(root, "config", "user.name", "Fixture");
  writeFileSync(join(root, "first.js"), "export const first = 1;\n");
  writeFileSync(join(root, "second.js"), "export const second = 2;\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Fixture");
  git(root, "worktree", "add", "-qb", "team", checkout);
  writeFileSync(join(root, "first.js"), "unfinished user work");
  writeFileSync(join(checkout, "local.txt"), "unrelated staged work");
  git(checkout, "add", "local.txt");
  const actor: Actor = {
    environmentId: "local",
    originId: "request",
    projectId: "project",
    threadId: "integration-owner",
    runId: "lead-run",
    parentId: "tot-project-bot:project",
    checkout,
    root,
  };
  const store = new Store(data);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = (who: Actor, args: Args) => sharedProjectWork(store, who, args);
  const lead = (action: string, args: Args = {}) => call(actor, { action, ...args });
  const worker = (id: string): Actor => ({
    ...actor,
    parentId: actor.threadId,
    runId: id + "-run",
    threadId:
      "thread:delegated-task:command%3Amcp%3Acredential%3Adelegate-task%3A" +
      contributorKey(actor.threadId, checkout, id),
  });
  lead("open");
  const status = () => teamSummary(store, actor.environmentId, checkout)!;
  const assign = (id: string, paths: string[]) =>
    lead("assign", { id, title: "Work on " + id, brief: "Update the assigned files.", paths });
  const revision = () => status().revision;
  const integrate = (id: string) => lead("integrate", { id, revision: revision() });
  return {
    dir,
    data,
    root,
    checkout,
    actor,
    store,
    call,
    lead,
    worker,
    assign,
    revision,
    status,
    integrate,
  };
}

function managedSource(f: ReturnType<typeof setup>, id = "a") {
  const managedRoot = join(f.data, "source-teams");
  const checkout = join(managedRoot, id.repeat(64));
  mkdirSync(checkout, { recursive: true });
  const actor = { ...f.actor, managedRoot, checkout, threadId: "source-owner-" + id };
  const call = (action: string, args: Args = {}) => f.call(actor, { action, ...args });
  const board = () => teamSummary(f.store, actor.environmentId, checkout)!;
  return { actor, checkout, call, board };
}

test("workspace activity names owner-only teams and preserves pending reviews", (t) => {
  const f = setup(t);
  f.store.set("chat-t3-runtime", { environmentId: f.actor.environmentId } as never);
  const source = managedSource(f);
  f.call({ ...source.actor, ownerTitle: "Fix project activity" }, { action: "open", paths: [] });
  const activity = () => projectTeamActivity(f.store, f.actor.projectId, [f.actor.parentId!])
    .find((row) => row.owner === source.actor.threadId)!;
  assert.equal(activity().title, "Fix project activity");
  assert.deepEqual(activity().assignments, []);
  const scoped = managedSource(f, "b");
  f.call({ ...scoped.actor, ownerTitle: "Owner title" }, { action: "open", paths: [], title: "Selected title" });
  assert.equal(projectTeamTitle(scoped.board()), "Selected title");
  const legacy = managedSource(f, "c");
  legacy.call("open", { paths: [] });
  const legacyTitle = () => projectTeamTitle(legacy.board());
  assert.equal(legacyTitle(), "Workspace cccccccc");
  assert.equal(projectTeamTitle({ ...legacy.board(), owner: "thread:delegated-task:command%3Amcp%3Aid%3Adelegate-task%3Afix-chat-layout" }), "fix chat layout");
  legacy.call("assign", { id: "doc", title: "Repair navigation", brief: "Edit note.", paths: ["note"] });
  assert.equal(legacyTitle(), "Repair navigation");
  const task = { id: "edit", title: "Edit note", brief: "Edit the note.", paths: ["note"] };
  source.call("assign", task);
  assert.deepEqual(activity().assignments.map((a) => a.status), ["assigned"]);
  const worker = { ...source.actor, parentId: source.actor.threadId,
    threadId: "thread:delegated-task:command%3Amcp%3Acred%3Adelegate-task%3A" +
      contributorKey(source.actor.threadId, source.checkout, task.id) };
  f.call(worker, { action: "write", id: "edit", path: "note", version: null, text: "done" });
  assert.equal(activity().assignments[0]?.status, "editing");
  f.call(worker, { action: "handoff", id: "edit", evidence: "Review note." });
  assert.equal(activity().assignments[0]?.status, "ready");
  source.call("integrate", { id: "edit", revision: source.board().revision });
  assert.deepEqual(activity().assignments, []);
  source.call("assign", { ...task, id: "later" });
  source.call("withdraw", { id: "later", revision: source.board().revision, evidence: "Cancelled." });
  assert.deepEqual(activity().assignments, []);
  source.call("finish", { revision: source.board().revision, evidence: "Reviewed." });
  assert.equal(activity(), undefined);
});

test("a local-only Foundry workspace shares all tracked working files by default", (t) => {
  const f = setup(t);
  const source = managedSource(f);
  source.call("open");
  assert.deepEqual(Reflect.get(source.call("tree"), "files").map((f: {path: string}) => f.path), ["first.js", "second.js"]);
  assert.equal(Reflect.get(source.call("inspect", {path: "first.js"}), "text"), "unfinished user work");
  const initial = source.board();
  assert.deepEqual(source.call("open"), initial);
});

test("a new local folder imports app sources and resolves its own task runner without a Git repository", async (t) => {
  const f = setup(t);
  const team = managedSource(f);
  writeFileSync(join(f.root, ".gitignore"), "new-local-app/");
  const root = join(f.root, "new-local-app");
  mkdirSync(root);
  const actor = { ...team.actor, root };
  const { runProjectWork } = await import("../foundry/actions.ts");
  const call = (action: string, args: Args = {}) => runProjectWork(f.store, actor, { action, ...args });
  await call("open");
  const empty = team.board();
  await call("open", { source: "working-tree", revision: empty.revision });
  assert.deepEqual(team.board(), empty);
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "node_modules"));
  writeFileSync(join(root, "src/main.js"), "export default 42");
  writeFileSync(join(root, ".gitignore"), "local-only.txt");
  writeFileSync(join(root, "local-only.txt"), "ignored");
  writeFileSync(join(root, "node_modules", "large"), "ignored");
  writeFileSync(join(root, "bun.lock"), "");
  writeFileSync(join(root, "package.json"), JSON.stringify({
    packageManager: "bun@1.4.5", devDependencies: { "vite-plus": "1.8.0" }, scripts: { dev: "vp dev --host" },
  }));
  await call("open", { source: "working-tree", revision: team.board().revision });
  const tree = await call("tree");
  assert.deepEqual(Reflect.get(tree, "files").map((file: {path: string}) => file.path),
    [".gitignore", "bun.lock", "package.json", "src/main.js"]);
  const commands = Reflect.get(await call("commands"), "commands");
  assert.deepEqual(commands, [{ id: "script:dev", name: "dev", definition: "vp dev --host",
    launch: "vp run dev", origin: "package.json", port: 5173 }]);
  assert.equal(existsSync(join(root, ".git")), false);
});

test("package scripts respect declared managers, lockfiles, and explicitly configured commands", async (t) => {
  const f = setup(t);
  const { runProjectWork } = await import("../foundry/actions.ts");
  const cases = [
    { manager: "bun@1.4", locks: ["package-lock.json"], runner: "bun run dev" },
    { engines: { packageManager: { name: "bun", version: "1.4" } }, locks: [], runner: "bun run dev" },
    { manager: "custom-pm@2", locks: [], runner: "custom-pm run dev" },
    { locks: ["pnpm-lock.yaml"], runner: "pnpm run dev" },
    { locks: ["yarn.lock"], runner: "yarn run dev" },
    { locks: ["package-lock.json"], runner: "npm run dev" },
    { locks: [], runner: "node server.js" },
  ];
  for (const [index, fixture] of cases.entries()) {
    const team = managedSource(f, String(index));
    writeFileSync(join(f.root, "package.json"), JSON.stringify({
      packageManager: fixture.manager, devEngines: fixture.engines, scripts: { dev: "node server.js" },
    }));
    for (const file of fixture.locks) writeFileSync(join(f.root, file), "");
    team.call("open", { paths: ["package.json", ...fixture.locks] });
    const result = await runProjectWork(f.store, team.actor, {action: "commands"}, undefined,
      [{id: "explicit", name: "custom", command: "make serve"}]);
    assert.deepEqual(Reflect.get(result, "commands").map((cmd: {launch: string}) => cmd.launch),
      ["make serve", fixture.runner]);
  }
});

test("a working-tree import can widen to include the uncommitted app without replacing a saved file", (t) => {
  const f = setup(t);
  const team = managedSource(f);
  mkdirSync(join(f.root, "src"));
  writeFileSync(join(f.root, "src/main.tsx"), "export const game = true;");
  writeFileSync(join(f.root, ".gitignore"), "cache/\n");
  mkdirSync(join(f.root, "cache"));
  writeFileSync(join(f.root, "cache/temp"), "ignore");
  writeFileSync(join(f.root, ".env.local"), "ignore");
  team.call("open", { source: "working-tree", paths: ["first.js"] });
  const before = team.board();
  writeFileSync(join(f.root, "first.js"), "different");
  assert.throws(() => team.call("open", { source: "working-tree", revision: before.revision }), /retain every existing file/);
  assert.deepEqual(team.board(), before);
  writeFileSync(join(f.root, "first.js"), "unfinished user work");
  team.call("open", { source: "working-tree", revision: before.revision });
  const files = Reflect.get(team.call("tree"), "files").map((f: {path: string}) => f.path);
  assert.deepEqual(files, [".gitignore", "first.js", "second.js", "src/main.tsx"]);
  assert.deepEqual(team.call("open", { source: "working-tree" }), team.board());
});

test("explicit remote project work pins the remote default while in-flight work and local edits keep their source", async (t) => {
  const f = setup(t);
  const { runProjectWork } = await import("../foundry/actions.ts");
  const remote = join(f.dir, "remote");
  git(f.dir, "clone", "-q", "--no-local", f.root, remote);
  git(remote, "switch", "-qc", "trunk");
  git(remote, "config", "user.name", "Fixture");
  git(remote, "config", "user.email", "fixture@example.invalid");
  git(f.root, "remote", "add", "origin", remote);
  const publish = (text: string) => {
    writeFileSync(join(remote, "first.js"), text);
    git(remote, "commit", "-qam", text);
    return git(remote, "rev-parse", "HEAD");
  };
  const first = publish("remote revision one");
  const local = git(f.root, "rev-parse", "HEAD");
  const { freshProjectCommit } = await import("../backend/packages/shared/src/projectGitSource.ts");
  const base = await freshProjectCommit(f.root);
  assert.equal(base, first);
  const worker = join(f.dir, "fresh-worker");
  git(f.root, "worktree", "add", "--detach", worker, base!);
  assert.equal(readFileSync(join(worker, "first.js"), "utf8"), "remote revision one");
  const source = managedSource(f);
  const open = (team: typeof source, args: Args = {}) =>
    runProjectWork(f.store, team.actor, { action: "open", source: "remote-default", ...args });
  await open(source);
  assert.equal(source.board().source?.commit, first);
  assert.equal(Reflect.get(source.call("inspect", { path: "first.js" }), "text"), "remote revision one");

  const second = publish("remote revision two");
  await open(source);
  assert.equal(source.board().source?.commit, first);
  const next = managedSource(f, "b");
  await open(next);
  assert.equal(next.board().source?.commit, second);
  assert.equal(Reflect.get(next.call("inspect", { path: "first.js" }), "text"), "remote revision two");
  assert.equal(git(f.root, "rev-parse", "HEAD"), local);
  assert.equal(git(f.root, "status", "--porcelain"), "M first.js");

  const localTeam = managedSource(f, "c");
  await open(localTeam, { source: "working-tree" });
  assert.equal(Reflect.get(localTeam.call("inspect", { path: "first.js" }), "text"), "unfinished user work");
  git(f.root, "remote", "set-url", "origin", join(f.dir, "offline"));
  await open(source);
  const unavailable = managedSource(f, "d");
  await assert.rejects(open(unavailable), /Cannot verify/);
  assert.equal(unavailable.board(), null);
  await open(unavailable, { source: undefined, sourceCommit: first });
  assert.equal(unavailable.board().source?.commit, first);
});

test("managed source imports the pinned Git tree instead of stale, dirty registered files", (t) => {
  const f = setup(t);
  const source = managedSource(f);
  const preview = managedSource(f, "b");
  const narrow = managedSource(f, "c");
  const binary = Buffer.alloc(250_001, 255);
  mkdirSync(join(f.checkout, "foundry"));
  writeFileSync(join(f.checkout, "foundry", "launch"), "#!/bin/sh\nprintf foundry\n");
  chmodSync(join(f.checkout, "foundry", "launch"), 0o755);
  writeFileSync(join(f.checkout, "foundry", "bytes"), binary);
  writeFileSync(join(f.checkout, "foundry", "duplicate"), binary);
  writeFileSync(join(f.checkout, "first.js"), "exact pinned source");
  git(f.checkout, "add", "foundry");
  git(f.checkout, "commit", "-qm", "Add Foundry", "--", "foundry", "first.js");
  const commit = git(f.checkout, "rev-parse", "HEAD");
  const registeredHead = git(f.root, "rev-parse", "HEAD");
  git(f.root, "replace", commit, registeredHead);
  const registeredStatus = git(f.root, "status", "--porcelain");
  const isolatedIndex = git(f.checkout, "diff", "--cached");
  assert.throws(() => source.call("open", { sourceCommit: "main" }), /full Git commit ID/);
  assert.throws(
    () => source.call("open", { sourceCommit: "f".repeat(40) }),
    /pinned source commit is not available/,
  );
  assert.throws(
    () => source.call("open", { sourceCommit: commit, paths: ["foundry", "not-there"] }),
    /Source path not found/,
  );
  assert.equal(teamSummary(f.store, source.actor.environmentId, source.checkout), null);
  source.call("open", { sourceCommit: commit });
  const initial = source.board();
  assert.deepEqual(initial.source, { commit, paths: [] });
  assert.deepEqual(source.call("open", { sourceCommit: commit.toUpperCase() }), initial);
  assert.deepEqual(
    Reflect.get(source.call("tree"), "files").map((entry: { path: string }) => entry.path),
    ["first.js", "foundry/bytes", "foundry/duplicate", "foundry/launch", "second.js"],
  );
  narrow.call("open", { sourceCommit: commit, paths: ["foundry", "foundry/bytes"] });
  assert.deepEqual(
    Reflect.get(narrow.call("tree"), "files").map((entry: { path: string }) => entry.path),
    ["foundry/bytes", "foundry/duplicate", "foundry/launch"],
  );
  preview.call("open", { workspace: source.checkout, snapshot: initial.head });
  assert.equal(preview.board().head, initial.head);
  const result = Reflect.get(
    preview.call("materialize", { revision: preview.board().revision }),
    "path",
  );
  assert.equal(readFileSync(join(result, "first.js"), "utf8"), "exact pinned source");
  assert.equal(statSync(join(result, "foundry", "launch")).mode & 0o777, 0o755);
  assert.deepEqual(readFileSync(join(result, "foundry", "bytes")), binary);
  assert.deepEqual(readFileSync(join(result, "foundry", "duplicate")), binary);
  assert.equal(git(f.root, "rev-parse", "HEAD"), registeredHead);
  assert.equal(git(f.root, "status", "--porcelain"), registeredStatus);
  assert.equal(readFileSync(join(f.root, "first.js"), "utf8"), "unfinished user work");
  assert.equal(git(f.checkout, "diff", "--cached"), isolatedIndex);
});

test("managed source rejects Git symlinks without preventing regular file selection", (t) => {
  const f = setup(t);
  const source = managedSource(f);
  symlinkSync("first.js", join(f.checkout, "link"));
  git(f.checkout, "add", "link");
  git(f.checkout, "commit", "-qm", "Add symlink", "--", "link");
  const sourceCommit = git(f.checkout, "rev-parse", "HEAD");
  assert.throws(() => source.call("open", { sourceCommit }), /regular files only: link/);
  assert.equal(teamSummary(f.store, source.actor.environmentId, source.checkout), null);
  source.call("open", { sourceCommit, paths: ["first.js"] });
  assert.equal(
    Reflect.get(source.call("inspect", { path: "first.js" }), "text"),
    "export const first = 1;\n",
  );
});

test("managed source retry preserves a withdrawn seed and replays once across SQLite clients", async (t) => {
  const f = setup(t);
  const source = managedSource(f);
  source.call("open", { paths: ["first.js"] });
  const old = source.board();
  source.call("close", { revision: old.revision, evidence: "The old source is incomplete." });
  const closed = source.board();
  const reseed = { action: "open", paths: ["second.js"], revision: closed.revision };
  assert.throws(() => source.call("open", { ...reseed, revision: old.revision }), /team changed/);
  assert.throws(
    () => source.call("open", { ...reseed, paths: ["second.js", "missing.js"] }),
    /ENOENT/,
  );
  assert.deepEqual(source.board(), closed);
  const outcomes = await race(f.data, [
    { actor: source.actor, args: reseed },
    { actor: source.actor, args: reseed },
  ]);
  const recovered = source.board();
  const expected = JSON.parse(JSON.stringify(recovered));
  assert.deepEqual(outcomes, [{ value: expected }, { value: expected }]);
  assert.equal(recovered.revision, closed.revision + 1);
  assert.equal(recovered.completed, undefined);
  assert.deepEqual(recovered.withdrawalHistory, [closed.completed]);
  assert.deepEqual(
    Reflect.get(source.call("history"), "history").map((entry: { id: string }) => entry.id),
    [recovered.head, old.head],
  );
  const before = Reflect.get(
    source.call("materialize", { revision: recovered.revision, snapshot: old.head }),
    "path",
  );
  assert.equal(readFileSync(join(before, "first.js"), "utf8"), "unfinished user work");
  assert.equal(
    Reflect.get(source.call("inspect", { path: "second.js" }), "text"),
    "export const second = 2;\n",
  );
});

test("managed source retries an empty board but never replaces a board with withdrawn drafts", (t) => {
  const f = setup(t);
  const source = managedSource(f);
  const sourceCommit = git(f.root, "rev-parse", "HEAD");
  source.call("open", { paths: [] });
  assert.throws(() => source.call("open", { sourceCommit }), /team changed/);
  source.call("open", { sourceCommit, revision: source.board().revision });
  assert.equal(
    Reflect.get(source.call("inspect", { path: "first.js" }), "text"),
    "export const first = 1;\n",
  );
  source.call("assign", {
    id: "draft",
    title: "Keep draft",
    brief: "Record a version before withdrawal.",
    paths: ["first.js"],
  });
  const worker = {
    ...source.actor,
    parentId: source.actor.threadId,
    threadId:
      "thread:delegated-task:command%3Amcp%3Acred%3Adelegate-task%3A" +
      contributorKey(source.actor.threadId, source.checkout, "draft"),
  };
  const target = { id: "draft", path: "first.js" };
  const base = f.call(worker, { ...target, action: "read" });
  f.call(worker, {
    ...target,
    action: "write",
    version: Reflect.get(base, "version"),
    text: "keep me",
  });
  source.call("withdraw", {
    id: "draft",
    revision: source.board().revision,
    evidence: "Keep draft history.",
  });
  source.call("close", { revision: source.board().revision, evidence: "Withdraw this board." });
  const prior = source.board();
  assert.throws(
    () => source.call("open", { paths: ["second.js"], revision: prior.revision }),
    /Keep the existing source and recorded work/,
  );
  assert.deepEqual(source.board(), prior);
  assert.equal(Reflect.get(source.call("read", target), "text"), "keep me");
  assert.equal(readFileSync(join(f.root, "first.js"), "utf8"), "unfinished user work");
});

// Separate OS processes share the same checkout and persistent database. Release all callers
// only after each has opened its own connection. Use the same Store lock handling as the gateway.
async function race(
  data: string,
  calls: { actor: Actor; args: Args; crash?: boolean | "snapshot" }[],
) {
  const clients: ReturnType<typeof fork>[] = [];
  try {
    for (const _call of calls) {
      const client = fork(new URL("./fixtures/shared-work-client.ts", import.meta.url), [data], {
        silent: true,
        execArgv: [],
      });
      clients.push(client);
      await Promise.race([
        once(client, "message"),
        once(client, "exit").then(([code]) => {
          throw Error("Client exited before ready: " + code);
        }),
      ]);
    }
    return await Promise.all(
      clients.map(async (client, i) => {
        const outcome = new Promise<{ error?: string; value?: unknown; exit?: number | null }>(
          (resolve, reject) => {
            client.once("message", resolve);
            client.once("error", reject);
            client.once("exit", (exit) => resolve({ exit }));
          },
        );
        client.send(calls[i]);
        return await outcome;
      }),
    );
  } finally {
    clients.forEach((client) => client.kill());
  }
}

test("two processes share one checkout, see peer proposals, preserve the index, and integrate only on request", async (t) => {
  const f = setup(t),
    a = f.worker("a"),
    b = f.worker("b");
  f.assign("a", ["first.js"]);
  f.assign("b", ["second.js"]);
  const requests = [a, b].map((actor, i) => {
    const path = i ? "second.js" : "first.js",
      id = i ? "b" : "a";
    const draft = f.call(actor, { action: "read", id, path });
    assert.ok("version" in draft);
    return {
      actor,
      args: {
        action: "write",
        id,
        path,
        version: draft.version,
        text: i ? "export const second = 22;\n" : "export const first = 20;\n",
      },
    };
  });
  assert.deepEqual(
    (await race(f.data, requests)).map((r) => r.error),
    [undefined, undefined],
  );
  const seen = f.call(a, { action: "read", id: "b", path: "second.js" });
  assert.ok("text" in seen);
  assert.equal(seen.text, "export const second = 22;\n");
  assert.deepEqual(
    f.status().assignments.map((t) => t.threadId),
    [a.threadId, b.threadId],
  );
  assert.throws(() => f.call(a, { ...requests[1]!.args }), /Only the assigned/);
  f.call(a, { action: "handoff", id: "a", evidence: "Reviewed the first export." });
  f.call(b, { action: "handoff", id: "b", evidence: "Reviewed the second export." });
  const oldHead = git(f.checkout, "rev-parse", "HEAD"),
    oldIndex = git(f.checkout, "diff", "--cached");
  assert.equal(readFileSync(join(f.checkout, "first.js"), "utf8"), "export const first = 1;\n");
  assert.throws(() => f.lead("finish", { revision: f.revision(), evidence: "early" }), /Resolve/);
  const revision = f.revision();
  const choices = await race(
    f.data,
    ["a", "b"].map((id) => ({ actor: f.actor, args: { action: "integrate", id, revision } })),
  );
  assert.equal(choices.filter((r) => !r.error).length, 1);
  const remaining = f.status().assignments.find((t) => t.status === "ready")!;
  f.integrate(remaining.id);
  const result = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      "import {first} from './first.js'; import {second} from './second.js'; console.log(first+second)",
    ],
    { cwd: f.checkout, encoding: "utf8" },
  ).trim();
  assert.equal(result, "42");
  f.lead("finish", {
    revision: f.revision(),
    evidence: "Ran both integrated JavaScript modules. Output 42.",
  });
  assert.match(f.status().completed!.evidence, /42/);
  assert.equal(git(f.checkout, "diff", "--cached"), oldIndex);
  assert.equal(git(f.checkout, "rev-parse", "HEAD"), oldHead);
  assert.equal(readFileSync(join(f.root, "first.js"), "utf8"), "unfinished user work");
  assert.equal(git(f.checkout, "remote"), "");
});

test("overlap, stale edits, out-of-band changes and Git movement require explicit resolution", async (t) => {
  const f = setup(t);
  const paths = ["first.js"];
  const attempts = await race(
    f.data,
    ["left", "right"].map((id) => ({
      actor: f.actor,
      args: { action: "assign", id, title: id, brief: "Update the assigned files.", paths },
    })),
  );
  assert.equal(attempts.filter((r) => !r.error).length, 1);
  assert.match(attempts.find((r) => r.error)!.error!, /overlaps assignment/);
  const id = f.status().assignments[0]!.id,
    actor = f.worker(id);
  assert.throws(() => f.assign("case", ["FIRST.js"]), /overlaps/);
  assert.throws(() => f.assign("sub", ["first.js/child"]), /overlaps/);
  assert.throws(() => f.assign("git", [".git/config"]), /Git metadata/);
  symlinkSync(f.root, join(f.checkout, "outside"));
  assert.throws(() => f.assign("link", ["outside/first.js"]), /symlinks/);
  const original = f.status().assignments[0]!.files[0]!.version;
  const writes = await race(
    f.data,
    ["one", "two"].map((text) => ({
      actor,
      args: { action: "write", id, path: "first.js", version: original, text },
    })),
  );
  assert.equal(writes.filter((r) => !r.error).length, 1);
  assert.match(writes.find((r) => r.error)!.error!, /Stale/);
  f.call(actor, { action: "handoff", id, evidence: "Review proposed value." });
  const old = f.status().assignments[0]!.files[0]!.version;
  writeFileSync(join(f.checkout, "first.js"), "external edit");
  assert.throws(() => f.integrate(id), /Conflict/);
  const working = f.call(actor, { action: "inspect", path: "first.js" });
  assert.ok("blob" in working);
  const revise = { id, revision: f.revision(), evidence: "Keep the external edit." };
  assert.throws(() => f.lead("revise", revise), /working hash/);
  f.lead("revise", { ...revise, bases: { "first.js": working.blob } });
  const historical = f.call(actor, { action: "read", id, path: "first.js", version: old });
  assert.ok("text" in historical);
  assert.ok(["one", "two"].includes(historical.text!));
  f.call(actor, {
    action: "write",
    id,
    path: "first.js",
    version: working.blob,
    text: "external edit + " + historical.text,
  });
  f.call(actor, { action: "handoff", id, evidence: "Preserved the new base." });
  git(f.checkout, "switch", "-qc", "unexpected");
  assert.throws(() => f.integrate(id), /branch, HEAD or staged/);
  git(f.checkout, "switch", "-q", "team");
  git(f.checkout, "add", "first.js");
  assert.throws(() => f.integrate(id), /branch, HEAD or staged/);
  assert.equal(readFileSync(join(f.checkout, "first.js"), "utf8"), "external edit");
  git(f.checkout, "restore", "--staged", "first.js");
  f.integrate(id);
  assert.equal(
    readFileSync(join(f.checkout, "first.js"), "utf8"),
    "external edit + " + historical.text,
  );
});

test("process death after one file lands resumes the accepted handoff from disk", async (t) => {
  const f = setup(t),
    id = "pair",
    actor = f.worker(id);
  f.assign(id, ["foo.txt", "bar.txt"]);
  for (const path of ["foo.txt", "bar.txt"])
    f.call(actor, { action: "write", id, path, text: "new " + path, version: null });
  f.call(actor, { action: "handoff", id, evidence: "Both files ready." });
  const [crash] = await race(f.data, [
    { actor: f.actor, args: { action: "integrate", id, revision: f.revision() }, crash: true },
  ]);
  assert.equal(crash?.exit, 79);
  const recovered = new Store(f.data);
  try {
    assert.equal(teamSummary(recovered, "local", f.checkout)?.assignments[0]?.status, "applying");
    assert.equal(readFileSync(join(f.checkout, "foo.txt"), "utf8"), "new foo.txt");
    assert.throws(() => readFileSync(join(f.checkout, "bar.txt")), /ENOENT/);
    writeFileSync(join(f.checkout, "bar.txt"), "human intervened");
    assert.throws(
      () => sharedProjectWork(recovered, f.actor, { action: "integrate", id }),
      /paused at bar.txt/,
    );
    assert.equal(readFileSync(join(f.checkout, "bar.txt"), "utf8"), "human intervened");
    rmSync(join(f.checkout, "bar.txt")); // the fixture's human reconciles their own edit
    sharedProjectWork(recovered, f.actor, { action: "integrate", id });
    sharedProjectWork(recovered, f.actor, { action: "integrate", id });
    assert.equal(readFileSync(join(f.checkout, "bar.txt"), "utf8"), "new bar.txt");
    assert.equal(f.status().assignments[0]!.integrated!.runId, f.actor.runId);
  } finally {
    recovered.close();
  }
});

test("existing title-only assignments retain their original brief on replay", (t) => {
  const f = setup(t);
  f.assign("legacy", ["legacy.txt"]);
  f.store.db.exec(
    "UPDATE settings SET value=json_remove(value,'$.assignments[0].brief') WHERE key GLOB 'shared-project-work:*'",
  );
  const original = { id: "legacy", title: "Work on legacy", paths: ["legacy.txt"] };
  const revision = f.revision();
  const replay = f.lead("assign", original);
  assert.ok("assignment" in replay);
  assert.deepEqual(replay.assignment, { ...original, brief: original.title });
  assert.equal(f.revision(), revision);
  assert.deepEqual(f.call(f.worker("legacy"), { action: "read", id: "legacy" }), replay.assignment);
});

test("a team cannot adopt another checkout, worker, request key or pending dispatch", (t) => {
  const f = setup(t),
    id = "doc";
  f.assign(id, ["readme.txt"]);
  assert.throws(() => f.call({ ...f.actor, checkout: f.root }, { action: "open" }), /separate/);
  assert.throws(
    () => f.call({ ...f.worker(id), parentId: "another" }, { action: "status" }),
    /outside/,
  );
  assert.throws(
    () => f.call({ ...f.actor, projectId: "elsewhere" }, { action: "status" }),
    /Open a team/,
  );
  assert.throws(() => f.call(f.worker(id), { action: "integrate", id }), /Only the integration/);
  assert.throws(() => f.call({ ...f.actor, originId: "other" }, { action: "open" }), /Open a team/);
  f.store.set("chat-t3-runtime", { environmentId: f.actor.environmentId } as never);
  assert.throws(
    () =>
      assertManagedCleanupOwners(f.store, {
        projectId: f.actor.projectId,
        path: f.checkout,
        branch: "team",
        expectedHead: git(f.checkout, "rev-parse", "HEAD"),
        threadIds: [f.actor.threadId],
        deliveredCommit: "a".repeat(40),
      }),
    /open local review/,
  );
  const target = { model: "test" };
  teamDispatch(f.store, f.actor, id, "session-one", target);
  assert.throws(() => teamDispatch(f.store, f.actor, id, "session-two", target), /uncertain/);
  assert.throws(
    () => teamDispatch(f.store, f.actor, id, "session-one", { model: "different" }),
    /original worker selection/,
  );
  assert.throws(
    () =>
      teamDispatch(f.store, f.actor, id, "session-one", target, {
        threadId: "another",
        taskId: "task",
      }),
    /reserved contributor/,
  );
  const accepted = { threadId: f.worker(id).threadId, taskId: "task" };
  teamDispatch(f.store, f.actor, id, "session-one", target, accepted);
  const acceptedRevision = f.revision();
  assert.deepEqual(teamDispatch(f.store, f.actor, id, "session-two", target, accepted), accepted);
  assert.deepEqual(teamDispatch(f.store, f.actor, id, "session-two", target), accepted);
  assert.equal(f.revision(), acceptedRevision);
  f.lead("withdraw", { id, revision: f.revision(), evidence: "Scope moved to the replacement." });
  f.assign("replacement", ["readme.txt"]);
  assert.throws(
    () =>
      f.call(f.worker(id), {
        action: "write",
        id,
        path: "readme.txt",
        text: "late",
        version: null,
      }),
    /closed/,
  );
  const other = join(f.dir, "other");
  git(f.root, "worktree", "add", "-qb", "other", other);
  const second = { ...f.actor, threadId: "other-owner", checkout: other };
  f.call(second, { action: "open" });
  f.call(second, {
    action: "assign",
    id: "same-name",
    title: "Separate workspace",
    brief: "Edit the second workspace only.",
    paths: ["readme.txt"],
  });
  assert.equal(f.status().assignments.length, 2);
  f.lead("withdraw", { id: "replacement", revision: f.revision(), evidence: "Superseded." });
  f.lead("close", { revision: f.revision(), evidence: "All proposals retained and withdrawn." });
  assert.equal(f.status().completed?.outcome, "withdrawn");
  assert.throws(() => f.lead("finish"), /complete/);
});

test("a replacement contributor continues a stopped contributor's withdrawn proposals", (t) => {
  const f = setup(t);
  const paths = ["first.js", "second.js"];
  f.assign("design", ["design.md"]);
  f.lead("assign", { id: "ui", title: "UI", brief: "Finish the approved design.", paths, stream: "dialog", dependsOn: ["design"] });
  const stopped = f.worker("ui");
  const file = (id: string, path: string) =>
    f.status().assignments.find((a) => a.id === id)!.files.find((entry) => entry.path === path)!;
  f.call(stopped, {
    action: "write",
    id: "ui",
    path: "first.js",
    text: "export const first = 10;\n",
    version: file("ui", "first.js").version,
  });
  const saved = file("ui", "first.js").version;
  f.lead("withdraw", { id: "ui", revision: f.revision(), evidence: "Native task stopped before handoff." });
  const resume = (id: string, extra: Args = {}) =>
    f.lead("assign", { id, title: "Resume ui", paths, sourceId: "ui", ...extra });

  assert.throws(() => resume("partial", { paths: ["second.js"] }), /Include first\.js/);
  assert.throws(() => resume("self-loop", { sourceId: "self-loop" }), /withdrawn assignment/);
  writeFileSync(join(f.checkout, "first.js"), "out-of-band edit\n");
  assert.throws(() => resume("drift"), /first\.js changed after ui was withdrawn/);
  git(f.checkout, "checkout", "--", "first.js");
  assert.equal(f.status().assignments.length, 2);

  resume("ui-next");
  const next = f.status().assignments.find((a) => a.id === "ui-next")!;
  assert.equal(next.sourceId, "ui");
  assert.deepEqual(next.dependsOn, ["design"]);
  assert.equal(next.stream, "dialog");
  assert.match(JSON.stringify(f.lead("read", { id: "ui-next" })), /Finish the approved design/);
  assert.equal(next.dispatch, "not-started");
  assert.equal(file("ui-next", "first.js").version, saved);
  assert.equal(file("ui-next", "first.js").edits, 1);
  assert.equal(file("ui-next", "second.js").edits, 0);
  assert.equal(file("ui", "first.js").version, saved, "the withdrawn record keeps its versions");
  const revision = f.revision();
  resume("ui-next");
  assert.equal(f.revision(), revision, "an identical replay is idempotent");
  assert.throws(() => resume("again"), /overlaps assignment ui-next/);
  assert.throws(() => resume("chain", { sourceId: "ui-next", paths: ["third.js"] }), /withdrawn assignment/);

  assert.throws(
    () => f.call(stopped, { action: "handoff", id: "ui-next", evidence: "Late." }),
    /Only the assigned contributor/,
  );
  f.call(f.worker("ui-next"), { action: "handoff", id: "ui-next", evidence: "Verified the saved proposal." });
  f.lead("integrate", { id: "ui-next", revision: f.revision() });
  assert.equal(readFileSync(join(f.checkout, "first.js"), "utf8"), "export const first = 10;\n");
  assert.equal(file("ui-next", "first.js").version, saved);
});

test("signed project gateway assigns parallel siblings to the same checkout and enforces the contributor tool boundary", async (t) => {
  const { createServer } = await import("node:http");
  const { createHmac, randomBytes } = await import("node:crypto");
  const { appConnectionGateway } = await import("../src/chat/app-connection-gateway.ts");
  const { bindActingFor } = await import("../src/acting-for.ts");
  const f = setup(t),
    env = f.actor.environmentId;
  const secret = randomBytes(32).toString("base64url"),
    secretFile = join(f.dir, "gateway-secret");
  writeFileSync(secretFile, secret);
  bindActingFor(f.store, {
    environmentId: env,
    projectId: "project",
    threadId: f.actor.threadId,
    originId: "request",
    route: "child",
    dispatch: "project-bot-delegate:owner",
  });
  const modelSelection = {
    instanceId: "codex",
    model: "gpt-6.2-astra",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const projections = new Map<string, ReturnType<typeof projection>>();
  const claudeTarget = { providerInstanceId: "claudeAgent", model: "claude-sonnet-5-5" };
  const driverOf = (actor: Actor) =>
    actor.threadId === f.worker("b").threadId ? "claudeAgent" : "codex";
  function projection(actor: Actor) {
    return {
      thread: {
        id: actor.threadId,
        projectId: actor.projectId,
        worktreePath: actor.checkout,
        lineage: { parentThreadId: actor.parentId, relationshipToParent: "subagent" },
        activeProviderThreadId: "p",
        runtimeMode: "full-access",
        interactionMode: "default",
        modelSelection,
      },
      providerThreads: [
        {
          id: "p",
          providerSessionId: "runtime",
          providerInstanceId: driverOf(actor),
          driver: driverOf(actor),
        },
      ],
      subagents: [] as { origin: string; threadId: string; childThreadId: string; id: string }[],
      runs: [{ id: actor.runId, providerThreadId: "p", status: "running", modelSelection }],
    };
  }
  projections.set(f.actor.threadId, projection(f.actor));
  const received = new Set<string>(),
    wake = Promise.withResolvers<void>();
  const parentMessages: Record<string, unknown>[] = [];
  const payloads = new Map<string, { title: string; task: string }>();
  let nativeMutations = 0,
    supported = true;
  const native = {
    rpc: async (method: string, payload?: { name?: string; arguments?: Record<string, any> }) => {
      if (method === "ping") return {};
      if (method === "tools/list") return { tools: [{ name: "delegate_task" }] };
      if (payload?.name === "t3_thread_send") {
        parentMessages.push(payload.arguments!);
        return { structuredContent: { accepted: true } };
      }
      nativeMutations++;
      assert.equal(payload?.name, "delegate_task");
      const args = payload!.arguments!;
      assert.equal(args.isolation, "shared");
      assert.equal(args.mode, "async");
      assert.deepEqual(
        args.target,
        args.clientRequestId === contributorKey(f.actor.threadId, f.checkout, "b")
          ? claudeTarget
          : {
              providerInstanceId: "codex",
              model: modelSelection.model,
              options: modelSelection.options,
            },
      );
      const id = ["a", "b", "lost"].find(
        (id) => contributorKey(f.actor.threadId, f.checkout, id) === args.clientRequestId,
      )!;
      payloads.set(id, { title: args.title, task: args.task });
      const contributor = f.worker(id);
      projections.set(contributor.threadId, projection(contributor));
      received.add(id);
      if (received.size === 2) wake.resolve();
      await wake.promise;
      projections.get(f.actor.threadId)!.subagents.push({
        origin: "app_owned",
        threadId: f.actor.threadId,
        childThreadId: contributor.threadId,
        id: "task-" + id,
      });
      if (id === "lost") throw Error("Connection interrupted after native acceptance");
      return { structuredContent: { taskId: "task-" + id, childThreadId: contributor.threadId } };
    },
  };
  let advertised: string[] | undefined;
  const chat = {
    rpc: {
      runtime: () => ({ environmentId: env, secretFile }),
      descriptor: async () => ({
        capabilities: {
          totSharedProjectWork: supported,
          totSharedProjectDrivers: advertised,
        },
      }),
      projectSnapshot: async () => [{ id: "project", workspaceRoot: f.root }],
      shellSnapshot: async () => ({ threads: [] }),
      config: async () => ({
        providers: ["codex", "claudeAgent"].map((driver) => ({
          instanceId: driver,
          enabled: true,
          installed: true,
          driver,
        })),
      }),
      request: async (_: string, { threadId }: { threadId: string }) => projections.get(threadId),
    },
    store: f.store,
    nativeMcp: { client: () => native },
  };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    await appConnectionGateway(
      chat as unknown as Parameters<typeof appConnectionGateway>[0],
      { tools: () => [] } as unknown as Parameters<typeof appConnectionGateway>[1],
      req,
      res,
      JSON.parse(Buffer.concat(chunks).toString()),
      {
        call: () => {
          throw new Error("Unexpected worker tool");
        },
      },
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const request = async (
    actor: Actor,
    args: Args,
    tool = "tot_shared_work",
    method = "tools/call",
    credential = "credential",
  ) => {
    const claims = Buffer.from(
      JSON.stringify({
        kind: "project-apps",
        environmentId: env,
        threadId: actor.threadId,
        runtimeProviderSessionId: "runtime",
        providerInstanceId: driverOf(actor),
        mcpCredentialId: credential,
      }),
    ).toString("base64url");
    const response = await fetch(`http://127.0.0.1:${address.port}`, {
      method: "POST",
      headers: {
        authorization:
          "Bearer " +
          claims +
          "." +
          createHmac("sha256", secret).update(claims).digest("base64url"),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: { name: tool, arguments: args },
      }),
      signal: AbortSignal.timeout(5000),
    });
    return (await response.json()).result;
  };
  const briefs = {
    a: "Export exactly this binding, including its name.\n\n```js\nexport const alpha = 19;\n```\nEnd with a newline.",
    b: "Export a named constant beta with value 23.\nPreserve the other worker’s export.",
  };
  const launch = (id: keyof typeof briefs, path: string, brief = briefs[id]) =>
    request(f.actor, {
      action: "assign",
      id,
      title: "Edit " + path,
      paths: [path],
      brief,
      ...(id === "b" ? { target: claudeTarget } : {}),
    });
  assert.equal((await launch("b", "second.js")).isError, true);
  assert.equal(f.status().assignments.length, 0);
  assert.equal(nativeMutations, 0);
  advertised = ["codex", "claudeAgent"];
  const launches = await Promise.all([launch("a", "first.js"), launch("b", "second.js")]);
  for (const launch of launches) assert.ok(!launch.isError, JSON.stringify(launch));
  assert.equal(nativeMutations, 2);
  assert.ok(!(await launch("a", "first.js")).isError);
  assert.equal(nativeMutations, 2);
  for (const id of ["a", "b"] as const) {
    const payload = payloads.get(id)!;
    assert.ok(payload.task.includes(briefs[id]), "native task lost the complete assignment brief");
    assert.equal(payload.title, "Edit " + (id === "a" ? "first.js" : "second.js"));
    const stored = await request(f.worker(id), { action: "read", id });
    assert.equal(stored.structuredContent.brief, briefs[id]);
  }
  assert.equal((await launch("a", "first.js", "Export a different symbol.")).isError, true);
  assert.equal(
    (
      await request(f.actor, {
        action: "assign",
        id: "missing",
        title: "Short",
        paths: ["new.txt"],
      })
    ).isError,
    true,
  );
  assert.equal(nativeMutations, 2);
  const setupRequest = { action: "message-project", text: "Run bun install in the materialized folder.", threadId: "unrelated" };
  assert.ok((await request(f.actor, setupRequest)).structuredContent.accepted);
  assert.ok((await request(f.actor, setupRequest)).structuredContent.accepted);
  assert.ok((await request(f.worker("a"), setupRequest)).isError);
  assert.equal(parentMessages.length, 2);
  assert.equal(parentMessages[0]!.threadId, f.actor.parentId);
  assert.deepEqual(parentMessages[1], parentMessages[0]);
  const a = f.worker("a"),
    b = f.worker("b");
  for (const actor of [a, b]) {
    const list = await request(actor, {}, "", "tools/list");
    assert.deepEqual(
      list.tools.map((tool: { name: string }) => tool.name),
      ["tot_shared_work"],
    );
    for (const name of [
      "tot_terminal",
      "t3_worktree_handoff",
      "delegate_task",
      "link_pull_request",
    ])
      assert.equal((await request(actor, {}, name)).isError, true);
  }
  assert.equal(nativeMutations, 2);
  const message = { action: "discuss", id: "b", text: "The first export is named alpha." };
  assert.ok(!(await request(a, message)).isError);
  assert.ok(!(await request(a, message)).isError);
  const peerRead = await request(b, { action: "read", id: "a" });
  const [note] = peerRead.structuredContent.workspaceMessages;
  assert.equal(peerRead.structuredContent.workspaceMessages.length, 1);
  assert.deepEqual([note.from, note.assignment, note.to, note.text], [a.threadId, "a", "b", message.text]);
  assert.equal((await request(b, { action: "discuss", id: "unknown", text: "question" })).isError, true);
  for (let i = 0; i < 12; i++) {
    assert.ok(!(await request(b, { action: "discuss", text: "Update " + i })).isError);
  }
  const newest = (await request(f.actor, { action: "discussion" })).structuredContent;
  assert.equal(newest.messages.length, 12);
  assert.equal(newest.messages.at(-1).text, "Update 11");
  const older = (await request(a, { action: "discussion", before: newest.before })).structuredContent;
  assert.deepEqual(older.messages, [note]);
  assert.equal(older.before, null);
  const progress = await request(a, {
    action: "progress",
    id: "a",
    evidence: "Checking the first export.",
  });
  assert.ok(!progress.isError);
  const peer = await request(b, { action: "status" });
  assert.equal(peer.structuredContent.assignments[0].progress.text, "Checking the first export.");
  assert.equal(peer.structuredContent.checkout, f.checkout);
  assert.equal(
    (
      await request(a, {
        action: "write",
        id: "b",
        path: "second.js",
        version: null,
        text: "overwrite",
      })
    ).isError,
    true,
  );
  const lostArgs = {
    action: "assign",
    id: "lost",
    title: "Recover",
    brief: "Retain the exact requested output across recovery.",
    paths: ["lost.txt"],
  };
  assert.equal((await request(f.actor, lostArgs)).isError, true);
  assert.equal(f.status().assignments.find((a) => a.id === "lost")?.dispatch, "unconfirmed");
  const { brief: lostBrief, ...retry } = lostArgs;
  const recovered = await request(
    f.actor,
    retry,
    "tot_shared_work",
    "tools/call",
    "replacement-credential",
  );
  assert.ok(!recovered.isError, JSON.stringify(recovered));
  assert.equal(f.status().assignments.find((a) => a.id === "lost")?.taskId, "task-lost");
  assert.equal(
    (await request(f.worker("lost"), { action: "read", id: "lost" })).structuredContent.brief,
    lostBrief,
  );
  assert.equal(nativeMutations, 3);
  supported = false;
  assert.equal((await request(a, { action: "status" })).isError, true);
  supported = true;
  f.store.set("stop:request", true);
  assert.equal((await request(a, { action: "progress", id: "a", evidence: "late" })).isError, true);
  assert.equal(f.status().assignments[0]!.progress!.text, "Checking the first export.");
});

test("a live Git commit and a changed HEAD block integration until local reconciliation", async (t) => {
  const { spawn } = await import("node:child_process");
  const { chmodSync, existsSync } = await import("node:fs");
  const { setTimeout: delay } = await import("node:timers/promises");
  const f = setup(t),
    id = "draft",
    worker = f.worker(id);
  f.assign(id, ["result.txt"]);
  f.call(worker, { action: "write", id, path: "result.txt", version: null, text: "proposed" });
  f.call(worker, { action: "handoff", id, evidence: "Check the proposed result." });
  const hooks = join(f.dir, "hooks");
  mkdirSync(hooks);
  // Git supplies no stdin to hooks. Use two fixture files as an explicit interprocess barrier.
  writeFileSync(
    join(hooks, "pre-commit"),
    '#!/bin/sh\necho locked\nwhile test ! -f "$TEAM_TEST_RELEASE"; do sleep .02; done\nexit 1\n',
  );
  chmodSync(join(hooks, "pre-commit"), 0o755);
  const release = join(f.dir, "release-hook");
  const proc = spawn(
    "git",
    [
      "-C",
      f.checkout,
      "-c",
      "core.hooksPath=" + hooks,
      "commit",
      "--only",
      "-m",
      "Concurrent Git operation",
      "first.js",
    ],
    { env: { ...process.env, TEAM_TEST_RELEASE: release }, stdio: ["ignore", "pipe", "pipe"] },
  );
  const exited = once(proc, "exit");
  const lock = join(git(f.checkout, "rev-parse", "--absolute-git-dir"), "index.lock");
  try {
    for (let n = 0; n < 100 && !existsSync(lock); n++) await delay(10);
    assert.ok(existsSync(lock), "the Git process must actually hold the checkout index");
    assert.throws(() => f.integrate(id), /Git operation is in progress/);
    assert.ok(!existsSync(join(f.checkout, "result.txt")));
  } finally {
    writeFileSync(release, "ready");
    await exited;
  }
  git(f.checkout, "commit", "-qm", "Owner separately commits existing staged work");
  assert.throws(() => f.integrate(id), /branch, HEAD or staged/);
  const view = f.lead("status");
  assert.ok("git" in view);
  f.lead("reconcile", {
    revision: f.revision(),
    git: view.git,
    evidence: "Verified the separate local commit and reviewed the index.",
  });
  f.integrate(id);
  assert.equal(readFileSync(join(f.checkout, "result.txt"), "utf8"), "proposed");
});

test("non-Git teams recover streamed versions, fork and import reviewed handoffs, restore and export exact bytes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-snapshots-")),
    root = join(dir, "source"),
    managedRoot = join(dir, "workspaces"),
    data = join(dir, "state");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "original"), "uncommitted source\n");
  let store = new Store(data);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function owner(id: string): Actor {
    const checkout = join(managedRoot, id.repeat(64));
    mkdirSync(checkout, { recursive: true });
    return {
      environmentId: "env",
      originId: "request",
      projectId: "project",
      managedRoot,
      checkout,
      root,
      threadId: "owner-" + id,
      parentId: "tot-project-bot:project",
      runId: "run-" + id,
    };
  }
  function worker(actor: Actor, id: string): Actor {
    return {
      ...actor,
      parentId: actor.threadId,
      threadId:
        "thread:delegated-task:command%3Amcp%3Acred%3Adelegate-task%3A" +
        contributorKey(actor.threadId, actor.checkout, id),
    };
  }
  const one = owner("a"),
    two = owner("b");
  const call = (actor: Actor, action: string, args: Args = {}) =>
    sharedProjectWork(store, actor, { action, ...args });
  const board = (actor: Actor) => teamSummary(store, actor.environmentId, actor.checkout)!;
  const decide = (actor: Actor, action: string, args: Args = {}) =>
    call(actor, action, { revision: board(actor).revision, ...args });
  call(one, "open", { paths: ["src"], title: "Assembly" });
  call(two, "open", { workspace: one.checkout, title: "Separate design" });
  const initial = board(one).head;
  assert.equal(board(two).head, initial);
  const assign = (actor: Actor, id: string, paths: string[]) =>
    call(actor, "assign", {
      id,
      title: id,
      brief: "Save exact bytes, then report the check.",
      paths,
    });
  assign(one, "left", ["src/left"]);
  assign(one, "right", ["src/right"]);
  assert.throws(() => assign(one, "overlap", ["SRC/left/nested"]), /overlaps/);
  const writes = ["left", "right"].map((id) => ({
    actor: worker(one, id),
    args: { action: "write", id, path: "src/" + id, version: null, text: id },
  }));
  assert.deepEqual(
    (await race(data, writes)).map((result) => result.error),
    [undefined, undefined],
  );
  for (const id of ["left", "right"])
    call(worker(one, id), "handoff", { id, evidence: "Checked " + id });
  assert.equal(board(one).head, initial);
  const stopped = await race(data, [
    {
      actor: one,
      args: { action: "integrate", id: "left", revision: board(one).revision },
      crash: "snapshot",
    },
  ]);
  assert.equal(stopped[0]?.exit, 79);
  assert.equal(board(one).head, initial);
  assert.ok(board(one).assignments.every((a) => a.status === "ready"));
  const integrations = await race(
    data,
    ["left", "right"].map((id) => ({
      actor: one,
      args: { action: "integrate", id, revision: board(one).revision },
    })),
  );
  assert.equal(integrations.filter((r) => !r.error).length, 1);
  const pending = board(one).assignments.find((a) => a.status === "ready")!;
  decide(one, "integrate", { id: pending.id });
  const combined = board(one).head;
  decide(one, "restore", { snapshot: initial, evidence: "Recover the initial file set" });
  assert.notEqual(board(one).head, initial);
  assert.deepEqual(
    Reflect.get(call(one, "tree"), "files").map((f: { path: string }) => f.path),
    ["src/original"],
  );
  decide(one, "restore", { snapshot: combined, evidence: "Recover both reviewed edits" });
  assign(two, "binary", ["assets/image.bin", "src/original"]);
  const w = worker(two, "binary"),
    bytes = Buffer.alloc(971332);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37) % 251;
  const fragment = 150000;
  for (let offset = 0; offset < bytes.length; offset += fragment) {
    const args = {
      id: "binary",
      path: "assets/image.bin",
      version: null,
      offset,
      final: offset + fragment >= bytes.length,
      text: bytes.subarray(offset, offset + fragment).toString("base64"),
    };
    call(w, "chunk", args);
    if (offset === 0) {
      store.close();
      store = new Store(data);
      assert.equal(
        Reflect.get(call(w, "read", { id: "binary", path: args.path }), "upload").size,
        fragment,
      );
      assert.throws(() => call(w, "chunk", args), /offset/i);
      assert.throws(() => call(w, "handoff", { id: "binary", evidence: "early" }), /upload/);
    }
  }
  const base = Reflect.get(call(w, "read", { id: "binary", path: "src/original" }), "version");
  call(w, "remove", { id: "binary", path: "src/original", version: base });
  call(w, "handoff", { id: "binary", evidence: "Checked binary content and deletion." });
  const peer = call(worker(one, "right"), "read", {
    workspace: two.checkout,
    id: "binary",
    path: "assets/image.bin",
    offset: 900000,
  });
  assert.deepEqual(Buffer.from(Reflect.get(peer, "data"), "base64"), bytes.subarray(900000));
  assert.equal(Reflect.get(call(one, "workspaces"), "workspaces").length, 2);
  const importArgs = {
    workspace: two.checkout,
    sourceRevision: board(two).revision,
    sourceId: "binary",
    id: "incoming",
  };
  decide(one, "import-handoff", importArgs);
  assert.equal(board(one).assignments.at(-1)?.status, "ready");
  decide(one, "integrate", { id: "incoming" });
  assert.equal(board(two).head, initial);
  assert.equal(board(one).assignments.at(-1)?.imported?.workspace, two.checkout);
  assert.throws(() => decide(one, "import-handoff", { ...importArgs, id: "stale" }), /conflicts/);
  assert.ok(!board(one).assignments.some((a) => a.id === "stale"));
  const path = Reflect.get(decide(one, "materialize"), "path");
  assert.deepEqual(readFileSync(join(path, "assets/image.bin")), bytes);
  assert.equal(readFileSync(join(path, "src/right"), "utf8"), "right");
  writeFileSync(join(path, "src/right"), "external write");
  assert.equal(Reflect.get(call(one, "inspect", { path: "src/right" }), "text"), "right");
  assert.throws(() => decide(one, "export"), /Finish/);
  decide(one, "finish", { evidence: "Checked materialized bytes and recovered both edits." });
  approveFixture(store, one);
  const patch = Reflect.get(decide(one, "export"), "path");
  assert.equal(readFileSync(join(root, "src/original"), "utf8"), "uncommitted source\n");
  git(root, "init", "-qb", "main");
  git(root, "add", ".");
  git(root, "apply", "--check", "--index", patch);
  git(root, "apply", "--index", patch);
  assert.deepEqual(readFileSync(join(root, "assets/image.bin")), bytes);
  assert.equal(readFileSync(join(root, "src/right"), "utf8"), "right");
  const h = Reflect.get(call(one, "history"), "history");
  assert.equal(h.length, 6);
  assert.equal(h[0].actor, one.threadId);
  const next = { ...owner("c"), originId: "future-request" };
  assert.throws(() => call(next, "open", { workspace: one.checkout }), /outside/);
  call(next, "open", { workspace: one.checkout, snapshot: board(one).head });
  const batch = Array.from({ length: 64 }, (_, i) => `generated/${i}.ts`);
  assign(next, "batch", batch);
  assert.equal(board(next).assignments[0]!.files.length, 64);
  assert.throws(() => assign(next, "directory", ["generated"]), /overlaps assignment batch/);
  decide(next, "withdraw", { id: "batch", evidence: "Retain the reviewed snapshot for export." });
  decide(next, "finish", { evidence: "Rechecked the unchanged reviewed snapshot" });
  approveFixture(store, next);
  const later = decide(next, "export");
  assert.equal(Reflect.get(later, "base"), initial);
  assert.deepEqual(readFileSync(Reflect.get(later, "path")), readFileSync(patch));
});

test("review and publication survive local divergence and stale or conflicting remote tips without changing main", async (t) => {
  const { checkProjectSnapshot } = await import("../foundry/checks.ts");
  const { publicationStatus, preparePublication } = await import("../foundry/publication.ts");
  const { assertSeparateManagedWorkspace } =
    await import("../backend/packages/shared/src/totManagedWorkspace.ts");
  const f = setup(t),
    parent = join(f.data, "managed"),
    checkout = join(parent, "f".repeat(64));
  mkdirSync(checkout, { recursive: true });
  const actor = { ...f.actor, managedRoot: parent, checkout };
  const symlink = join(parent, "alias");
  symlinkSync(f.root, symlink);
  assert.throws(
    () => assertSeparateManagedWorkspace(f.root, join(symlink, "nested", "new")),
    /outside/,
  );
  const remote = join(f.data, "remote.git"),
    peer = join(f.data, "peer");
  git(f.root, "clone", "--bare", f.root, remote);
  git(f.root, "remote", "add", "origin", remote);
  git(f.root, "fetch", "origin");
  git(f.root, "branch", "--set-upstream-to=origin/main", "main");
  git(f.root, "clone", remote, peer);
  git(peer, "config", "user.name", "Peer");
  git(peer, "config", "user.email", "fixture@example.invalid");
  // Local-only history and staged, unstaged and untracked work must all survive.
  git(f.root, "commit", "--allow-empty", "-qm", "Local main only");
  writeFileSync(join(f.root, "pending"), "staged");
  git(f.root, "add", "pending");
  writeFileSync(join(f.root, "pending"), "unstaged");
  writeFileSync(join(f.root, "scratch"), "untracked");
  const mainState = () => [
    git(f.root, "show-ref"),
    git(f.root, "rev-parse", "HEAD"),
    readFileSync(join(f.root, ".git/index")).toString("hex"),
    ...["first.js", "pending", "scratch"].map((p) => readFileSync(join(f.root, p), "utf8")),
  ];
  const initial = mainState();
  const changeRemote = (path: string, text: string) => {
    writeFileSync(join(peer, path), text);
    git(peer, "add", path);
    git(peer, "commit", "-qm", "Remote " + text);
    git(peer, "push", "origin", "main");
    return git(peer, "rev-parse", "HEAD");
  };
  const owner = (action: string, args: Args = {}) =>
    sharedProjectWork(f.store, actor, { action, ...args });
  const board = () => teamSummary(f.store, actor.environmentId, checkout)!;
  const decide = (action: string, args: Args = {}) =>
    owner(action, { revision: board().revision, ...args });
  const prepare = async (token: string) => {
    const v = decide("prepare-publication", { token });
    assert.ok("publication" in v && v.publication?.kind === "prepare");
    const p = v.publication;
    return preparePublication(f.store, p.root, p.workspace, p.base, p.head, p.token);
  };
  const worker = {
    ...actor,
    parentId: actor.threadId,
    threadId:
      "thread:delegated-task:command%3Amcp%3Acred%3Adelegate-task%3A" +
      contributorKey(actor.threadId, checkout, "edit"),
  };
  owner("open", { paths: ["second.js"] });
  owner("assign", {
    id: "edit",
    title: "Export",
    brief: "Save the reviewed export.",
    paths: ["result.txt"],
  });
  sharedProjectWork(f.store, worker, {
    action: "write",
    id: "edit",
    path: "result.txt",
    version: null,
    text: "42\n",
  });
  sharedProjectWork(f.store, worker, { action: "handoff", id: "edit", evidence: "Checked export" });
  assert.equal(board().assignments[0]?.status, "ready");
  const base = await publicationStatus(f.root);
  await assert.rejects(prepare(base.token), /Finish/);
  decide("integrate", { id: "edit" });
  if (process.platform === "linux" && existsSync("/usr/bin/bwrap")) {
    const check = await checkProjectSnapshot(f.store, actor, {
      revision: board().revision,
      command: `test ! -e '${f.root}' && test ! -e .git && node -e 'if(+require("fs").readFileSync("result.txt") !== 42) process.exit(1)' && echo checked`,
    });
    assert.equal(check.passed, true, check.stderr);
    assert.equal(check.stdout.trim(), "checked");
    const failed = await checkProjectSnapshot(f.store, actor, {
      revision: board().revision,
      command: "exit 37",
    });
    assert.equal(failed.exitCode, 37);
    assert.equal(failed.passed, false);
    await assert.rejects(
      checkProjectSnapshot(f.store, worker, { revision: board().revision, command: "true" }),
      /owner/,
    );
  }
  decide("finish", { evidence: "Verified reviewed export and source isolation" });
  await assert.rejects(prepare(base.token), /Approve/);
  approveFixture(f.store, actor);
  const tip = changeRemote("other", "Independent change");
  await assert.rejects(prepare(base.token), /base changed/);
  const status = await publicationStatus(f.root);
  assert.equal(status.commit, tip);
  assert.notEqual(status.tracking, tip);
  assert.equal(status.localMatchesRemote, false);
  const prepared = await prepare(status.token);
  assert.equal(git(prepared.path, "branch", "--show-current"), prepared.branch);
  assert.match(prepared.branch, /^tot\/review-/);
  assert.equal(git(prepared.path, "branch", "--list", "main"), "");
  assert.equal(git(prepared.path, "rev-parse", "--git-common-dir"), ".git");
  assert.equal(git(prepared.path, "rev-parse", "HEAD"), tip);
  assert.equal(git(prepared.path, "diff", "--cached", "--name-only"), "result.txt");
  assert.equal(readFileSync(join(prepared.path, "result.txt"), "utf8"), "42\n");
  const collision = changeRemote("second.js", "Changed after import");
  await assert.rejects(
    prepare((await publicationStatus(f.root)).token),
    /Publication conflict in second.js/,
  );
  assert.equal(
    git(peer, "ls-remote", "--heads", "origin", "main"),
    collision + "\trefs/heads/main",
  );
  assert.equal(git(peer, "ls-remote", "--heads", "origin", "tot/review-*"), "");
  const snapshot = board().head;
  git(f.root, "remote", "set-url", "origin", join(f.data, "offline"));
  await assert.rejects(publicationStatus(f.root), /Cannot verify/);
  git(f.root, "remote", "set-url", "origin", remote);
  changeRemote("second.js", readFileSync(join(f.root, "second.js"), "utf8"));
  assert.equal((await prepare((await publicationStatus(f.root)).token)).snapshot, snapshot);
  assert.equal(board().head, snapshot);
  assert.deepEqual(mainState(), initial);
});

test("one workspace selects dependent and independent streams, checks each PR tree and recovers its release trace", async (t) => {
  const { runProjectWork } = await import("../foundry/actions.ts");
  const { recordGroupPreparation } = await import("../foundry/groups.ts");
  const f = setup(t),
    parent = join(f.data, "teams"),
    checkout = join(parent, "a".repeat(64));
  mkdirSync(checkout, { recursive: true });
  const actor = { ...f.actor, managedRoot: parent, checkout },
    remote = join(f.data, "fixture.git");
  git(f.root, "clone", "--bare", f.root, remote);
  git(f.root, "remote", "add", "origin", remote);
  const initialMain = git(f.root, "rev-parse", "main");
  const owner = (action: string, args: Args = {}) =>
    sharedProjectWork(f.store, actor, { action, ...args });
  const board = () => teamSummary(f.store, actor.environmentId, checkout)!;
  const run = (action: string, args: Args = {}) =>
    runProjectWork(f.store, actor, { action, revision: board().revision, ...args });
  owner("open", { paths: ["second.js"] });
  const propose = (
    id: string,
    path: string,
    text: string,
    stream: string,
    dependsOn: string[] = [],
  ) => {
    owner("assign", {
      id,
      title: id,
      brief: "Save exact content for " + id,
      paths: [path],
      stream,
      dependsOn,
    });
    const member = {
      ...actor,
      parentId: actor.threadId,
      runId: id + "-run",
      threadId:
        "thread:delegated-task:command%3Amcp%3Acred%3Adelegate-task%3A" +
        contributorKey(actor.threadId, checkout, id),
    };
    const seen = sharedProjectWork(f.store, member, { action: "read", id, path });
    sharedProjectWork(f.store, member, {
      action: "write",
      id,
      path,
      version: Reflect.get(seen, "version"),
      text,
    });
    sharedProjectWork(f.store, member, {
      action: "handoff",
      id,
      evidence: "Checked exact content for " + id,
    });
  };
  propose("core", "api.txt", "42", "API");
  propose("contract", "contract.txt", "42", "Contract", ["core"]);
  propose("docs", "guide.txt", "Guide", "Documentation");
  await assert.rejects(run("integrate", { id: "contract" }), /prerequisite/);
  for (const id of ["core", "docs", "contract"]) await run("integrate", { id });
  propose("amend", "api.txt", "43", "Correction");
  await run("integrate", { id: "amend" });
  propose("pending", "future.txt", "later", "Later");
  await assert.rejects(run("plan-publication", { ids: ["pending"] }), /integrated/);
  const planned = await run("plan-publication", { ids: ["docs", "contract", "amend"] });
  assert.ok("includedDependencies" in planned && planned.includedDependencies);
  assert.deepEqual(planned.includedDependencies, ["core"]);
  const groups = planned.groups;
  const api = groups.find((g) => g.assignments.includes("contract"))!,
    docs = groups.find((g) => g.assignments.includes("docs"))!;
  assert.deepEqual(api.assignments, ["core", "contract", "amend"]);
  assert.deepEqual(api.dependencies.amend, ["core"]);
  assert.deepEqual(docs.assignments, ["docs"]);
  assert.equal(groups.length, 2);
  const consolidated = await run("plan-publication", {
    ids: ["docs", "contract"],
    together: ["docs", "contract"],
    evidence: "Review contract and usage guide as one public change",
  });
  assert.ok("includedDependencies" in consolidated && consolidated.groups?.length === 1);
  assert.deepEqual(consolidated.groups[0]?.assignments, ["core", "docs", "contract"]);
  const observe = await run("publication-status");
  assert.ok("token" in observe);
  const prep = (group: string) => run("prepare-publication", { group, token: observe.token });
  await assert.rejects(prep(docs.id), /passing checks/);
  if (process.platform !== "linux" || !existsSync("/usr/bin/bwrap")) {
    t.diagnostic("Command checks and preparation require Linux bubblewrap");
    return;
  }
  for (const [id, command] of [
    [
      api.id,
      'test "$(cat api.txt)" = 43 && test "$(cat contract.txt)" = 42 && test ! -e guide.txt && test ! -e future.txt',
    ],
    [docs.id, 'test "$(cat guide.txt)" = Guide && test ! -e api.txt'],
  ]) {
    const result = await run("check", { group: id, command });
    assert.ok("passed" in result && result.passed, JSON.stringify(result));
  }
  await assert.rejects(prep(docs.id), /Approve/);
  const approved = approveFixture(f.store, actor, ["core", "contract", "amend", "docs"]);
  const regrouped = await run("plan-publication", {
    ids: ["docs", "contract", "amend"],
    together: ["docs", "contract"],
    evidence: "Review the final combined app together after preview approval",
  });
  assert.ok("groups" in regrouped && regrouped.groups?.length === 1);
  const regroupedId = regrouped.groups[0]!.id;
  const regroupCheck = await run("check", {
    group: regroupedId,
    command: 'test "$(cat api.txt)" = 43 && test "$(cat guide.txt)" = Guide',
  });
  assert.ok("passed" in regroupCheck && regroupCheck.passed);
  const combined = await prep(regroupedId);
  assert.ok(
    "preview" in combined &&
      combined.preview &&
      "snapshot" in combined.preview &&
      combined.preview.snapshot === approved.current?.snapshot,
  );
  // The earlier cut omits the reviewed amendment on the same file.
  const oldId = consolidated.groups[0]!.id;
  await run("check", { group: oldId, command: 'test "$(cat api.txt)" != 43' });
  await assert.rejects(prep(oldId), /Approve/);
  const [one, two] = await Promise.all([prep(api.id), prep(docs.id)]);
  assert.ok(
    "preview" in one &&
      one.preview &&
      "snapshot" in one.preview &&
      one.preview.snapshot === approved.current?.snapshot,
  );
  assert.ok(
    "tree" in one &&
      typeof one.tree === "string" &&
      "branch" in two &&
      "tree" in two &&
      typeof two.tree === "string",
  );
  assert.notEqual(one.branch, two.branch);
  assert.equal(git(one.path, "diff", "--cached", "--name-only"), "api.txt\ncontract.txt");
  assert.equal(git(two.path, "diff", "--cached", "--name-only"), "guide.txt");
  // Provider observations below are fixtures. Both candidate Git commits and their trees are real.
  git(two.path, "config", "user.name", "Fixture");
  git(two.path, "config", "user.email", "fixture@example.invalid");
  git(two.path, "commit", "-qm", "Selected guide");
  const commit = git(two.path, "rev-parse", "HEAD"),
    repository = "fixture/project";
  recordGroupPreparation(f.store, board(), docs.id, { ...two, repository });
  const now = new Date().toISOString(),
    url = "https://github.com/" + repository + "/pull/17",
    mergeCommit = "c".repeat(40);
  const card = {
    id: "fixture-pr",
    workId: "w",
    host: "github.com",
    repository,
    number: 17,
    url,
    headBranch: two.branch,
    baseBranch: two.baseBranch,
    headCommit: initialMain,
    source: "github_live" as const,
    state: "merged",
    mergeCommit,
    checkedAt: now,
  };
  f.store.set("pull-request-cards", [card]);
  const trace = async () => {
    const value = await run("trace-group", { group: docs.id });
    assert.ok("contributions" in value);
    return value;
  };
  assert.deepEqual((await trace()).links, []);
  f.store.set("pull-request-cards", [{ ...card, headCommit: commit }]);
  assert.equal((await trace()).links[0]?.commit, commit);
  assert.deepEqual((await trace()).releases, []);
  f.store.set("release-events", [
    {
      id: "r",
      workId: "w",
      projectId: actor.projectId,
      projectTitle: "Fixture",
      version: "1.0.0",
      status: "shipped",
      shippedAt: now,
      summary: "Fixture",
      changes: [],
      checks: [],
      repositoryUrl: "https://github.com/" + repository,
      commit: mergeCommit,
      commitUrl: "",
      verification: "github_default_branch_and_package_version",
    },
  ]);
  const recovered = new Store(f.data);
  try {
    const value = await runProjectWork(recovered, actor, { action: "trace-group", group: docs.id });
    assert.ok("contributions" in value);
    assert.equal(value.contributions[0]!.handoff?.runId, "docs-run");
    assert.match(value.contributions[0]!.brief, /exact content/);
    assert.equal(value.checks[0]?.passed, true);
    assert.equal(value.releases[0]?.version, "1.0.0");
    assert.equal(value.preparations[0]?.tree, two.tree);
  } finally {
    recovered.close();
  }
  await run("integrate", { id: "pending" });
  await assert.rejects(prep(docs.id), /changed/);
  assert.equal((await trace()).links[0]?.url, url);
  await run("finish", { evidence: "Reviewed integrated deliverables" });
  const next = {
    ...actor,
    checkout: join(parent, "b".repeat(64)),
    threadId: "new-lead",
    originId: "later",
  };
  mkdirSync(next.checkout);
  sharedProjectWork(f.store, next, { action: "open", workspace: checkout, snapshot: board().head });
  const prior = await runProjectWork(f.store, next, {
    action: "trace-group",
    workspace: checkout,
    group: docs.id,
  });
  assert.ok("contributions" in prior && prior.releases[0]?.id === "r");
  assert.equal(git(f.root, "rev-parse", "main"), initialMain);
  assert.equal(git(remote, "rev-parse", "main"), initialMain);
  assert.equal(readFileSync(join(f.root, "first.js"), "utf8"), "unfinished user work");
});

test("concurrent completed handoffs feed a stopped or running preview, preserve conflicts and run only declared project services", async (t) => {
  const { runProjectWork } = await import("../foundry/actions.ts");
  const { previewCommandAction } = await import("../foundry/commands.ts");
  const { storedBoard } = await import("../foundry/workspace.ts");
  const { previewQueue } = await import("../foundry/preview.ts");
  const { stopPreviewServer } = await import("../foundry/processes.ts");
  const f = setup(t),
    managedRoot = join(f.data, "managed"),
    checkout = join(managedRoot, "c".repeat(64));
  mkdirSync(checkout, { recursive: true });
  const actor = { ...f.actor, managedRoot, checkout },
    board = () => storedBoard(f.store, actor.environmentId, checkout);
  const frontend =
    'require("http").createServer(async(q,r)=>{const v=await fetch("http://127.0.0.1:6317");r.end(require("fs").readFileSync("title.txt","utf8")+":"+await v.text())}).listen(+process.env.PORT,"127.0.0.1")';
  const backend =
    'require("http").createServer((q,r)=>r.end("local")).listen(+process.env.PORT,"127.0.0.1")';
  writeFileSync(
    join(f.root, "package.json"),
    JSON.stringify({ scripts: { dev: "node frontend.cjs --port 6318" } }),
  );
  writeFileSync(join(f.root, ".aliases"), "alias CVX='node backend.cjs --port 6317'\n");
  writeFileSync(join(f.root, "frontend.cjs"), frontend);
  writeFileSync(join(f.root, "backend.cjs"), backend);
  sharedProjectWork(f.store, actor, {
    action: "open",
    paths: ["package.json", ".aliases", "frontend.cjs", "backend.cjs"],
  });
  const assign = (id: string, path: string, text: string) => {
    sharedProjectWork(f.store, actor, {
      action: "assign",
      id,
      title: id,
      brief: "Save exact " + text,
      paths: [path],
    });
    const worker = {
      ...actor,
      parentId: actor.threadId,
      threadId:
        "thread:delegated-task:command%3Amcp%3Acred%3Adelegate-task%3A" +
        contributorKey(actor.threadId, checkout, id),
      runId: id,
    };
    sharedProjectWork(f.store, worker, { action: "write", id, path, version: null, text });
    return { actor: worker, args: { action: "handoff", id, evidence: "Verified " + id } };
  };
  const drafts = [assign("title", "title.txt", "Preview"), assign("guide", "guide.txt", "Guide")];
  assign("not-ready", "debug.txt", "partial");
  const replies = await race(f.data, drafts);
  assert.ok(replies.every((r) => !r.error));
  const read = () => previewStatus(f.store, board())!;
  assert.deepEqual(read().current!.ids.toSorted(), ["guide", "title"]);
  const path = read().path;
  assert.equal(existsSync(join(path, "debug.txt")), false);
  assert.equal(board().assignments[0]?.status, "ready");
  assert.equal(board().head, board().initialSnapshot);
  if (process.platform !== "linux" || !existsSync("/usr/bin/bwrap")) return;
  const command = (action: string, name: string) =>
    previewCommandAction(f.store, board(), f.root, [], { action, command: name });
  t.after(() => stopPreviewServer(path));
  await assert.rejects(command("run-command", "unknown"), /No verified/);
  const settings = [{ id: "settings-alias", name: "CVX", command: "node backend.cjs --port 6317" }];
  await assert.rejects(
    previewCommandAction(f.store, board(), f.root, settings, {
      action: "run-command",
      command: "CVX",
    }),
    /distinguish/,
  );
  const configured = await previewCommandAction(
    f.store,
    board(),
    f.root,
    [{ id: "configured", name: "Worker", command: "node -e 'setInterval(()=>{},1000)'" }],
    { action: "run-command", command: "project:configured" },
  );
  assert.ok(
    "service" in configured &&
      configured.service?.state === "started" &&
      configured.origin === "Project settings",
  );
  await command("stop-command", "project:configured");
  const b = await command("run-command", "cvx"),
    front = await command("run-command", "dev");
  assert.ok("service" in b && b.service);
  assert.equal(b.origin, ".aliases");
  assert.ok("service" in front && front.service);
  assert.equal(await (await fetch(front.service.url)).text(), "Preview:local");
  await assert.rejects(command("run-command", "CVX"), /already running/);
  const later = assign("extra", "feature.txt", "ready");
  await runProjectWork(f.store, later.actor, later.args);
  assert.equal(readFileSync(join(path, "feature.txt"), "utf8"), "ready");
  assert.equal(read().current!.ids.length, 3);
  // A process using the stable directory edited the same new target before handoff.
  writeFileSync(join(path, "collision.txt"), "keep my change");
  const clash = assign("clash", "collision.txt", "proposal");
  await runProjectWork(f.store, clash.actor, clash.args);
  assert.match(previewQueue(f.store, board()).clash!.reason!, /conflict/i);
  assert.equal(readFileSync(join(path, "collision.txt"), "utf8"), "keep my change");
  assert.equal(board().assignments.at(-1)?.status, "ready");
  assert.throws(
    () => approvePreview(f.store, board(), read().version, read().current?.snapshot),
    /Finish updating/,
  );
  await assert.rejects(command("run-command", "npm:dev"), /interrupted/);
  await command("stop-command", "npm:dev");
  assert.equal(await (await fetch(b.service.url)).text(), "local");
  rmSync(join(path, "collision.txt"));
  await runProjectWork(f.store, actor, { action: "status" });
  assert.equal(readFileSync(join(path, "collision.txt"), "utf8"), "proposal");
  assert.equal(Object.keys(previewQueue(f.store, board())).length, 0);
  const interrupted = assign("interrupted", "interrupted.txt", "accepted before crash");
  const [crashed] = await race(f.data, [{ ...interrupted, crash: true }]);
  assert.equal(crashed?.exit, 79);
  assert.ok(read().pending);
  assert.equal(board().assignments.at(-1)?.status, "ready");
  assert.ok(previewQueue(f.store, board()).interrupted);
  await runProjectWork(f.store, actor, { action: "status" });
  assert.equal(read().pending, undefined);
  assert.equal(previewQueue(f.store, board()).interrupted, undefined);
  assert.equal(readFileSync(join(path, "interrupted.txt"), "utf8"), "accepted before crash");
  const credential = assign("dotenv", ".env.local", "FIXTURE_ONLY=sample");
  await runProjectWork(f.store, credential.actor, credential.args);
  assert.match(
    previewQueue(f.store, board()).dotenv!.reason!,
    /credential or environment configuration/,
  );
  assert.equal(existsSync(join(path, ".env.local")), false);
  assert.equal(read().current!.ids.includes("dotenv"), false);
  assert.equal(await (await fetch(b.service.url)).text(), "local");
  assert.equal(readFileSync(join(f.root, "first.js"), "utf8"), "unfinished user work");
});

test("Vite resolves private localhost and publishes its preview terminal through stop", async (t) => {
  if (process.platform !== "linux" || !existsSync("/usr/bin/bwrap")) {
    t.skip("Linux bubblewrap required");
    return;
  }
  const { previewCommandAction } = await import("../foundry/commands.ts");
  const { storedBoard } = await import("../foundry/workspace.ts");
  const { stopPreviewServer, previewTerminals, stopPreviewTerminal, watchPreviewTerminals } =
    await import("../foundry/processes.ts");
  const f = setup(t);
  const managed = managedSource(f);
  writeFileSync(join(f.root, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
  writeFileSync(join(f.root, "index.html"), "<title>Synthetic preview</title>");
  symlinkSync(join(process.cwd(), "node_modules"), join(f.root, "node_modules"), "dir");
  managed.call("open", { paths: ["package.json", "index.html"] });
  const board = storedBoard(f.store, f.actor.environmentId, managed.checkout);
  const owner = board.owner;
  assert.equal(previewStatus(f.store, board)?.current, undefined);
  const result = await previewCommandAction(f.store, board, f.root, [], {
    action: "run-command",
    command: "npm:dev",
  });
  assert.ok("service" in result && result.service);
  const service = result.service;
  const path = previewStatus(f.store, board)!.path;
  t.after(() => stopPreviewServer(path));
  assert.equal(service.state, "running");
  assert.match(await (await fetch(service.url)).text(), /Synthetic preview/);
  const row = previewTerminals().find((t) => t.cwd === path)!;
  assert.equal(row.threadId, owner);
  assert.equal(row.status, "running");
  assert.throws(() => stopPreviewTerminal("another-owner", row.terminalId), /no longer running/);
  const stopped = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Terminal did not close")), 5000);
    const unwatch = watchPreviewTerminals(() => {
      if (!previewTerminals().some((t) => t.terminalId === row.terminalId)) {
        clearTimeout(timer);
        unwatch();
        resolve();
      }
    });
    t.after(() => { unwatch(); });
  });
  stopPreviewTerminal(owner, row.terminalId);
  await stopped;
});

test("a managed owner adds, edits and deletes files in one assignment with guarded retries", (t) => {
  const f = setup(t), w = managedSource(f);
  const sourceCommit = git(f.root, "rev-parse", "HEAD");
  w.call("open", { sourceCommit });
  const id = "files", path = "first.js";
  w.call("assign", { id, title: "Update files", brief: "Revise", paths: [path, "new/added.txt", "second.js"], self: true });
  const version = Reflect.get(w.call("read", { id, path }), "version");
  const edit = { id, path, version, oldText: "first", newText: "updated" };
  w.call("edit", edit);
  const revision = w.board().revision;
  w.call("edit", edit);
  assert.equal(w.board().revision, revision);
  assert.throws(() => w.call("edit", { ...edit, newText: "different" }), /Stale/);
  w.call("write", { id, path: "new/added.txt", version: null, text: "abc abc" });
  const added = Reflect.get(w.call("read", { id, path: "new/added.txt" }), "version");
  assert.throws(() => w.call("edit", { id, path: "new/added.txt", version: added, oldText: "abc", newText: "" }), /exactly once/);
  w.call("remove", { id, path: "second.js", version: Reflect.get(w.call("read", { id, path: "second.js" }), "version") });
  w.call("handoff", { id, evidence: "Updated files" });
  w.call("integrate", { id, revision: w.board().revision });
  const copy = Reflect.get(w.call("materialize", { revision: w.board().revision }), "path");
  assert.match(readFileSync(join(copy, path), "utf8"), /updated/);
  assert.equal(readFileSync(join(copy, "new/added.txt"), "utf8"), "abc abc");
  assert.equal(existsSync(join(copy, "second.js")), false);
  assert.equal(readFileSync(join(f.root, path), "utf8"), "unfinished user work");
});

test("pinned imports stream large blobs, keep empty files and reject annotated tag objects", (t) => {
  const f = setup(t), w = managedSource(f);
  const bytes = Buffer.alloc(5 * 1024 * 1024 + 17, 0xa5);
  writeFileSync(join(f.checkout, "large.bin"), bytes);
  writeFileSync(join(f.checkout, "empty"), "");
  git(f.checkout, "add", "large.bin", "empty");
  git(f.checkout, "commit", "-qm", "Binary and empty files", "--", "large.bin", "empty");
  git(f.checkout, "tag", "-am", "fixture", "release-fixture");
  assert.throws(() => w.call("open", { sourceCommit: git(f.checkout, "rev-parse", "refs/tags/release-fixture") }), /exact Git commit/);
  w.call("open", { sourceCommit: git(f.checkout, "rev-parse", "HEAD") });
  const copy = Reflect.get(w.call("materialize", { revision: w.board().revision }), "path");
  assert.deepEqual(readFileSync(join(copy, "large.bin")), bytes);
  assert.equal(statSync(join(copy, "empty")).size, 0);
});
