import { createHash } from "node:crypto";
import { projectGit, remoteBase } from "../backend/packages/shared/src/projectGitSource.ts";
import type { Store } from "../src/store.ts";
import { historyArchive } from "./archive-record.ts";
import { previewStatus } from "./preview.ts";
import { gitFileOid, projectPath, readTextVersion, snapshotRecord, type ProjectSnapshot } from "./snapshots.ts";
import { projectTeamTitle, type Board } from "./workspace.ts";

const hash = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const snapshotId = /^[0-9a-f]{64}$/;
const maxWorkspaces = 12;
const inventoryCursor = (board: Board) => createHash("sha256")
  .update(JSON.stringify([board.environmentId, board.projectId, board.checkout, board.owner])).digest("hex");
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
  const cursor = args.cursor;
  let start = 0;
  if (cursor !== undefined) {
    if (typeof cursor !== "string" || !snapshotId.test(cursor) || ids !== undefined)
      throw new Error("Use the previous audit's nextCursor to continue the workspace inventory.");
    const index = boards.findIndex((board) => inventoryCursor(board) === cursor);
    if (index === -1) throw new Error("This workspace inventory changed. Start a new audit without a cursor.");
    start = index + 1;
  }
  const offset = args.fileOffset ?? 0;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
      (args.fileOffset !== undefined && !path))
    throw new Error("Use a nonnegative fileOffset with one exact changed path.");
  const requested = Array.isArray(ids) ? [...new Set<string>(ids)] : undefined;
  const summary = args.summary === true && !requested;
  const page = requested ? [] : boards.slice(start, start + (summary ? 48 : maxWorkspaces));
  const nextCursor = start + page.length < boards.length && page.length
    ? inventoryCursor(page.at(-1)!) : null;
  const selections = (requested ? boards : page).flatMap((board) => {
    const head = { board, snapshot: board.head, kind: "workspace" };
    if (!requested) return [head];
    const p = previewStatus(store, board);
    return [head, ...(p?.current && p.current.snapshot !== board.head
      ? [{ board, snapshot: p.current.snapshot, kind: "preview" }] : [])];
  });
  const targets = requested ? requested.flatMap((id) => {
    const matches = selections.filter((selection) => selection.snapshot === id);
    // A snapshot can be inherited by a fork. Prefer its original workspace head.
    const match = matches.find(({ board, kind }) => kind === "workspace" && !board.forkedFrom) ?? matches[0];
    return match ? [match] : [];
  }) : selections;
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
    const maxText = 256 * 1024, pageCharacters = 12 * 1024;
    const absent = { present: false, text: null, nextOffset: null };
    const unavailable = { present: true, text: null, nextOffset: null,
      reason: "Not a supported text file or larger than 256 KiB." };
    const pageText = (data: string | null) => {
      if (data === null || data.includes("\0") || data.includes("\uFFFD")) return unavailable;
      let end = Math.min(data.length, offset + pageCharacters);
      if (end < data.length && /[\uD800-\uDBFF]/.test(data.charAt(end - 1))) end--;
      return { present: true, text: data.slice(offset, end), nextOffset: end < data.length ? end : null };
    };
    const text = (entry: File | undefined) =>
      entry ? pageText(readTextVersion(store, entry.blob, maxText)) : absent;
    async function readEntry(target: Target | undefined) {
      if (!target) return null;
      const entry = target.files.get(path!);
      if (!entry) return absent;
      if (!hash.test(entry.oid) || !["100644", "100755"].includes(entry.mode)) return unavailable;
      const git = (mode: "-s" | "blob") =>
        projectGit(root, ["--no-replace-objects", "cat-file", mode, entry.oid], "");
      const size = Number(await git("-s"));
      return size <= maxText ? pageText(await git("blob")) : unavailable;
    }
    const [defaultBranch, releaseFile] = await Promise.all([readEntry(main), readEntry(release)]);
    return { path, offset, base: text(only.before.get(path)), saved: text(only.after.get(path)),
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
          if (!summary && examples.length < 20) examples.push({ path, status });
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
    unavailableSnapshots: targets.filter((target) => !changes.some((change) => change.snapshot === target.snapshot))
      .map((target) => target.snapshot).concat(requested?.filter((id) => !targets.some((target) => target.snapshot === id)) ?? []),
    moreWorkspaces: nextCursor !== null,
    nextCursor,
    nextAudit: nextCursor ? { action: "audit", cursor: nextCursor,
      ...(summary ? { summary: true } : {}),
      ...(typeof args.owner === "string" ? { owner: args.owner } : {}),
      ...(typeof tag === "string" ? { releaseTag: tag } : {}) } : null,
  };
}
