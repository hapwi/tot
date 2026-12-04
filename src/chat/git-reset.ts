import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { localMain, projectGit, remoteBase } from "../../backend/packages/shared/src/projectGitSource.ts";
import type { Store } from "../store.ts";
import type { ResetScope } from "./project-reset-intent.ts";

/** A mount inside a worktree must never be removed with it. */
function containsMount(path: string) {
  if (process.platform === "linux") {
    return readFileSync("/proc/self/mountinfo", "utf8").split("\n").some((line) => {
      const mount = line.split(" ")[4]?.replace(/\\([0-7]{3})/g, (_, n: string) => String.fromCharCode(parseInt(n, 8)));
      return mount === path || mount?.startsWith(path + "/");
    });
  }
  const device = lstatSync(dirname(path)).dev;
  function mounted(dir: string): boolean {
    if (lstatSync(dir).dev !== device) return true;
    return readdirSync(dir, { withFileTypes: true }).some((entry) =>
      entry.isDirectory() && mounted(join(dir, entry.name)));
  }
  return mounted(path);
}

type Tree = { path: string; head?: string; branch?: string; locked?: boolean };
async function trees(root: string): Promise<Tree[]> {
  const out = await projectGit(root, ["worktree", "list", "--porcelain", "-z"], "");
  return out
    .split("\0\0")
    .filter(Boolean)
    .map((record) => {
      const [first, ...rest] = record.split("\0");
      const path = first?.slice("worktree ".length);
      if (!first?.startsWith("worktree ") || !path || !isAbsolute(path))
        throw new Error("Invalid Git worktree list.");
      return {
        path,
        head: rest.find((f) => f.startsWith("HEAD "))?.slice(5),
        branch: rest.find((f) => f.startsWith("branch "))?.slice(7),
        ...(rest.some((f) => f === "locked" || f.startsWith("locked ")) ? { locked: true } : {}),
      };
    });
}

const identity = (path: string) => {
  const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  return stat ? stat.dev + ":" + stat.ino : null;
};
const overlaps = (a: string, b: string) =>
  a === b || a.startsWith(b + sep) || b.startsWith(a + sep);
type Batch = {
  done?: string[];
  sync?: { commit: string; primary: Tree };
  trees: (Tree & { identity: string | null })[];
  branches: { name: string; tip: string }[];
};

// Inventory once per signed request, including through process restart or partial cleanup.
export async function resetGit(
  store: Store,
  key: string,
  root: string,
  scope: ResetScope,
  registered: readonly string[],
  guard: () => void,
  stop: (paths: string[]) => Promise<void>,
) {
  root = realpathSync(root);
  await localMain(root);
  const commonDir = realpathSync(
    (
      await projectGit(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], "")
    ).trimEnd(),
  );
  const listed = await trees(root);
  const primary = listed[0]?.path;
  if (!primary || !listed.some((tree) => tree.path === root))
    throw new Error("Select a registered Git checkout.");
  if (scope === "sync-main" && primary !== root)
    throw new Error("Sync to remote main must start from the registered primary checkout.");
  const foreign = registered.map((p) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  });
  if (scope === "sync-main" && foreign.some((path) => overlaps(path, primary)))
    throw new Error("Another project uses the primary checkout or a folder inside it.");
  const allowed = (tree: Tree) =>
    (scope !== "sync-main" || !tree.locked) &&
    tree.branch !== "refs/heads/main" &&
    tree.path !== primary &&
    tree.path !== root &&
    ![root, primary].some((p) => p === tree.path || p.startsWith(tree.path + sep)) &&
    !foreign.some((p) => overlaps(p, tree.path));
  let batch = store.get<Batch>(key);
  if (!batch) {
    let sync: Batch["sync"];
    if (scope === "sync-main") {
      const remote = await remoteBase(root);
      if (remote.remote !== "origin" || remote.branch !== "main")
        throw new Error("Cannot verify origin/main as this repository's remote default branch.");
      guard();
      await projectGit(root, ["fetch", "--no-tags", "--no-recurse-submodules", "--", "origin",
        "+refs/heads/main:refs/remotes/origin/main"]);
      const local = (await projectGit(root, ["rev-parse", "refs/remotes/origin/main^{commit}"], "")).trim();
      if (local !== remote.commit)
        throw new Error("Remote main moved while preparing cleanup. Retry against the new tip.");
      sync = { commit: remote.commit, primary: listed[0]! };
    }
    const refs =
      scope === "worktrees"
        ? ""
        : await projectGit(
            root,
            [
              "for-each-ref",
              "--format=%(refname:strip=2)%09%(objectname)%09%(symref)",
              "refs/heads/",
            ],
            "",
          );
    guard();
    batch = store.get<Batch>(key) ?? {
      ...(sync ? { sync } : {}),
      trees:
        scope === "branches"
          ? []
          : listed
              .slice(1)
              .filter((t) => t.branch !== "refs/heads/main")
              .map((t) => ({ ...t, identity: identity(t.path) })),
      branches: refs
        .trimEnd()
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("\t"))
        .filter(([name, , symref]) => name !== "main" && !symref)
        .map(([name, tip]) => ({ name: name!, tip: tip! })),
    };
    store.set(key, batch);
  }
  const retained: { target: string; reason: string }[] = [];
  const done = new Set(batch.done);
  const markDone = (id: string) => {
    done.add(id);
    store.set(key, { ...batch, done: [...done] });
  };
  const candidates = batch.trees.filter(
    (t) =>
      !done.has("tree:" + t.path) &&
      allowed(t) &&
      t.identity === identity(t.path) &&
      listed.some((cur) => cur.path === t.path && cur.head === t.head && cur.branch === t.branch),
  );
  guard();
  const sync = batch.sync;
  const syncing = sync && !done.has("primary:main");
  await stop([...(syncing ? [primary] : []), ...candidates.map((tree) => tree.path)]);
  if (syncing) {
    const current = await trees(root);
    const live = current[0];
    if (!live || live.path !== primary || live.head !== sync.primary.head || live.branch !== sync.primary.branch)
      throw new Error("The primary checkout changed while preparing cleanup.");
    if (current.slice(1).some((tree) => tree.branch === "refs/heads/main"))
      throw new Error("Main is in use in another Git worktree.");
    if (containsMount(primary))
      throw new Error("The primary checkout contains a mount. Cleanup did not touch its files.");
    guard();
    // Discard the index and tracked edits first. Keep ignored files and nested repositories
    // out of clean, and don't overwrite an ignored file to make the new checkout fit.
    await projectGit(root, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ":/"], "");
    guard();
    await projectGit(root, ["clean", "-fd", "--", ":/"], "");
    guard();
    await projectGit(root, ["switch", "--no-overwrite-ignore", "--no-recurse-submodules", "-C", "main", sync.commit], "");
    markDone("primary:main");
  }
  for (const tree of batch.trees) {
    const id = "tree:" + tree.path;
    if (done.has(id)) continue;
    const current = (await trees(root)).find((t) => t.path === tree.path);
    if (!current) {
      markDone(id);
      continue;
    }
    if (
      !allowed(current) ||
      current.branch !== tree.branch ||
      current.head !== tree.head ||
      tree.identity !== identity(tree.path)
    ) {
      retained.push({
        target: tree.path,
        reason: current.locked ? "This worktree is locked."
          : "This checkout is registered, or its identity or HEAD changed.",
      });
      continue;
    }
    try {
      if (tree.identity) {
        const dotGit = join(tree.path, ".git");
        const gitDir = (
          await projectGit(tree.path, ["rev-parse", "--absolute-git-dir"], "")
        ).trimEnd();
        if (
          realpathSync(tree.path) !== tree.path ||
          containsMount(tree.path) ||
          !lstatSync(dotGit).isFile() ||
          dirname(gitDir) !== join(commonDir, "worktrees") ||
          realpathSync(gitDir) !== gitDir ||
          resolve(gitDir, readFileSync(join(gitDir, "gitdir"), "utf8").trimEnd()) !== dotGit
        )
          throw new Error("The Git worktree registration changed.");
      }
    } catch {
      retained.push({
        target: tree.path,
        reason: "The folder is mounted, moved, or belongs to a different checkout.",
      });
      continue;
    }
    guard();
    try {
      await projectGit(root, ["worktree", "remove", "--force", ...(sync ? [] : ["--force"]), "--", tree.path], "");
      markDone(id);
    } catch {
      retained.push({ target: tree.path, reason: "Git could not remove this worktree." });
    }
  }
  const retainedTrees = retained.length;
  for (const branch of batch.branches) {
    const id = "branch:" + branch.name;
    if (done.has(id)) continue;
    const current = (
      await projectGit(
        root,
        [
          "for-each-ref",
          "--format=%(refname)%09%(objectname)%09%(symref)",
          "refs/heads/" + branch.name,
        ],
        "",
      )
    )
      .split("\n")
      .find((line) => line.startsWith("refs/heads/" + branch.name + "\t"));
    if (!current) {
      markDone(id);
      continue;
    }
    if (current !== "refs/heads/" + branch.name + "\t" + branch.tip + "\t") {
      retained.push({ target: branch.name, reason: "The branch changed during cleanup." });
      continue;
    }
    guard();
    try {
      await projectGit(root, ["branch", "-D", "--", branch.name], "");
      markDone(id);
    } catch {
      retained.push({
        target: branch.name,
        reason: "Git could not delete this branch. A checkout may still be using it.",
      });
    }
  }
  const retainedBranches = retained.length - retainedTrees;
  if (sync && (await projectGit(root, ["status", "--porcelain", "--untracked-files=normal"], "")).trim())
    retained.push({ target: primary, reason: "Local files remain in the primary checkout, such as a nested Git repository." });
  return {
    ...(sync ? { main: sync.commit } : {}),
    worktrees: batch.trees.length - retainedTrees,
    branches: batch.branches.length - retainedBranches,
    retained,
  };
}
