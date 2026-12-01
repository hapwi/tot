import { projectGit, remoteBase } from "../backend/packages/shared/src/projectGitSource.ts";
import type { Store } from "../src/store.ts";
import { historyArchive } from "./archive-record.ts";
import { previewStatus } from "./preview.ts";
import { gitFileOid, projectPath, readTextVersion, snapshotRecord, type ProjectSnapshot } from "./snapshots.ts";
import { projectTeamTitle, type Board } from "./workspace.ts";

const hash = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const snapshotId = /^[0-9a-f]{64}$/;
const maxWorkspaces = 12;
type File = ProjectSnapshot["files"][number];
type GitEntry = { mode: string; oid: string };

async function commitTree(root: string, remote: string, commit: string, paths: string[]) {
  try {
    await projectGit(root, ["--no-replace-objects", "cat-file", "-e", commit + "^{commit}"], "");
  } catch {
    await projectGit(root, ["fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "--", remote, commit]);
  }
  const files = new Map<string, GitEntry>();
  for (let start = 0; start < paths.length; start += 128) {
    const result = await projectGit(root, ["--no-replace-objects", "--literal-pathspecs",
      "ls-tree", "-r", "-z", "--full-tree", commit, "--", ...paths.slice(start, start + 128)], "");
    for (const entry of result.split("\0").filter(Boolean)) {
      const tab = entry.indexOf("\t");
      const path = entry.slice(tab + 1);
      const [mode, , oid] = entry.slice(0, tab).split(" ");
      if (mode && oid) files.set(path, { mode, oid });
    }
  }
  return files;
}

/** Compare exact recorded bytes. This does not merge, archive, check out or edit projects. */
export async function auditWorkspaces(
  store: Store,
  root: string,
  boards: readonly Board[],
  args: Record<string, unknown>,
  guard: () => void,
) {
  const ids = args.snapshots ?? (args.snapshot === undefined ? undefined : [args.snapshot]);
  const tag = args.releaseTag;
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > maxWorkspaces ||
      ids.some((id) => typeof id !== "string" || !snapshotId.test(id))))
    throw new Error("Supply up to 12 exact Foundry snapshot IDs.");
  if (tag !== undefined && (typeof tag !== "string" ||
      !/^v?[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(tag) || tag.includes("..")))
    throw new Error("Supply an exact release tag, such as v0.73.7.");
  const path = args.path === undefined ? undefined : projectPath(args.path);
  if (path && (!Array.isArray(ids) || ids.length !== 1))
    throw new Error("Choose one exact saved snapshot when inspecting a changed file.");
  const selections = boards.flatMap((board) => {
    const p = previewStatus(store, board);
    return [
      { board, snapshot: board.head, kind: "workspace" },
      ...(p?.current && p.current.snapshot !== board.head
        ? [{ board, snapshot: p.current.snapshot, kind: "preview" }] : []),
    ];
  });
  const requested = Array.isArray(ids) ? [...new Set<string>(ids)] : undefined;
  const targets = requested ? requested.flatMap((id) => {
    const matches = selections.filter((selection) => selection.snapshot === id);
    // A snapshot can be inherited by a fork. Prefer its original workspace head.
    const match = matches.find(({ board, kind }) => kind === "workspace" && !board.forkedFrom) ?? matches[0];
    return match ? [match] : [];
  }) : selections.filter((selection) => selection.kind === "workspace").slice(0, maxWorkspaces);
  const changes = targets.flatMap(({ board, snapshot, kind }) => {
    let base: ProjectSnapshot, saved: ProjectSnapshot;
    try {
      base = snapshotRecord(store, (board.exportBase ?? board.initialSnapshot)!);
      saved = snapshotRecord(store, snapshot);
    } catch {
      return [];
    }
    const before = new Map(base.files.map((f) => [f.path, f]));
    const after = new Map(saved.files.map((f) => [f.path, f]));
    const paths = [...new Set([...before.keys(), ...after.keys()])].filter((path) => {
      const a = before.get(path), b = after.get(path);
      return a?.blob !== b?.blob || a?.mode !== b?.mode;
    });
    return [{ board, snapshot, kind, before, after, paths }];
  });
  const changedPaths = [...new Set(changes.flatMap((change) => change.paths))].sort();
  const remote = await remoteBase(root).catch(() => null);
  guard();
  type Target = { commit: string; files: Map<string, GitEntry> };
  let main: Target | undefined, release: Target | undefined;
  let releaseTagCommit: string | undefined;
  // Large histories can be inspected one workspace at a time. Avoid expensive unbounded scans.
  const bounded = changedPaths.length > 4096
    ? [...new Set([...(path && changedPaths.includes(path) ? [path] : []), ...changedPaths])].slice(0, 4096)
    : changedPaths;
  if (remote) {
    const read = async (commit: string) => ({
      commit, files: await commitTree(root, remote.remote, commit, bounded),
    });
    const readMain = read(remote.commit).catch(() => undefined);
    const readRelease = async () => {
      if (typeof tag !== "string") return;
      const ref = "refs/tags/" + tag;
      const refs = await projectGit(root, ["ls-remote", "--", remote.remote, ref, ref + "^{}"]);
      const lookup = new Map(refs.trim().split("\n").map((line) => {
        const [oid, name] = line.split("\t");
        return [name, oid];
      }));
      const commit = lookup.get(ref + "^{}") ?? lookup.get(ref);
      if (!commit || !hash.test(commit)) return;
      releaseTagCommit = commit;
      return commit === remote.commit ? readMain : read(commit);
    };
    [main, release] = await Promise.all([readMain, readRelease().catch(() => undefined)]);
    guard();
  }
  const seen = new Map<string, string>();
  function equals(file: File | undefined, entry: GitEntry | undefined, algorithm: "sha1" | "sha256") {
    if (!file || !entry) return !file && !entry;
    if (entry.mode !== (file.mode === 0o755 ? "100755" : "100644")) return false;
    const key = algorithm + ":" + file.blob;
    let oid = seen.get(key);
    if (!oid) seen.set(key, oid = gitFileOid(store, file.blob, algorithm));
    return entry.oid === oid;
  }
  const only = changes[0];
  const fileDetail = path && only?.paths.includes(path) ? await (async () => {
    const maxText = 12 * 1024;
    const text = (entry: File | undefined) => entry
      ? { present: true, text: readTextVersion(store, entry.blob, maxText) }
      : { present: false, text: null };
    async function readEntry(target: Target | undefined) {
      if (!target) return null;
      const entry = target.files.get(path!);
      if (!entry) return { present: false, text: null };
      if (!hash.test(entry.oid) || !["100644", "100755"].includes(entry.mode))
        return { present: true, text: null };
      const git = (mode: "-s" | "blob") =>
        projectGit(root, ["--no-replace-objects", "cat-file", mode, entry.oid], "");
      const size = Number(await git("-s"));
      const data = size <= maxText ? await git("blob") : null;
      return { present: true, text: data?.includes("\0") || data?.includes("\uFFFD") ? null : data };
    }
    const [defaultBranch, releaseFile] = await Promise.all([readEntry(main), readEntry(release)]);
    return { path, base: text(only.before.get(path)), saved: text(only.after.get(path)),
      defaultBranch, release: releaseFile };
  })() : undefined;
  guard();
  const compared = new Set(bounded);
  return {
    defaultBranch: remote ? { branch: remote.branch, commit: remote.commit, compared: !!main } : null,
    release: typeof tag === "string" ? { tag, commit: releaseTagCommit ?? null, compared: !!release } : undefined,
    file: fileDetail,
    workspaces: changes.map(({ board, snapshot, kind, before, after, paths }) => {
      function compare(target?: Target) {
        if (!target) return null;
        const algorithm = target.commit.length === 64 ? "sha256" : "sha1";
        const counts = { included: 0, notIncluded: 0, diverged: 0, notCompared: 0 };
        const examples: { path: string; status: string }[] = [];
        for (const path of paths) {
          if (!compared.has(path)) { counts.notCompared++; continue; }
          const entry = target.files.get(path);
          let status: "notIncluded" | "diverged";
          try {
            if (equals(after.get(path), entry, algorithm)) { counts.included++; continue; }
            status = equals(before.get(path), entry, algorithm) ? "notIncluded" : "diverged";
          } catch {
            counts.notCompared++;
            continue;
          }
          counts[status]++;
          if (examples.length < 20) examples.push({ path, status });
        }
        return { ...counts, examples };
      }
      return {
        owner: board.owner, title: projectTeamTitle(board), revision: board.revision, snapshot, kind,
        state: board.completed?.outcome ?? "open",
        archived: historyArchive(store, board) !== null,
        pendingAssignments: board.assignments.filter((a) => a.status !== "integrated" && a.status !== "withdrawn").length,
        changedPaths: paths.length,
        defaultBranch: compare(main), release: compare(release),
      };
    }),
    unavailableSnapshots: requested?.filter((id) => !changes.some((change) => change.snapshot === id)) ?? [],
    moreWorkspaces: requested === undefined && boards.length > maxWorkspaces,
  };
}
