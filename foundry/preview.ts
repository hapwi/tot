import { previewServices } from "./processes.ts";
import { historyArchive } from "./archive-record.ts";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  realpathSync,
  lstatSync,
  readdirSync,
  renameSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { assertSeparateManagedWorkspace } from "../backend/packages/shared/src/totManagedWorkspace.ts";
import type { Store } from "../src/store.ts";
import { projectTeamTitle, storedBoard, type Board } from "./workspace.ts";
import { groupRecord, planGroups } from "./groups.ts";
import {
  snapshotRecord,
  saveSnapshot,
  chunkSize,
  importFile,
  writeSnapshotFile,
  type ProjectSnapshot,
} from "./snapshots.ts";
type Entry = ProjectSnapshot["files"][number];
type Selection = {
  snapshot: string;
  ids: string[];
  groups: string[];
  queuedRuns?: Record<string, string>;
  handoffs?: Record<string, string>;
  whole: boolean;
  reconciled?: true;
  head: string;
  runId: string;
};
type Preview = {
  autoInclude?: boolean;
  version: number;
  path: string;
  current?: Selection;
  pending?: Selection;
  approved?: { snapshot: string; at: string; by: string };
};
const identity = (b: Pick<Board, "environmentId" | "projectId" | "checkout" | "originId">) =>
  createHash("sha256")
    .update(JSON.stringify([b.environmentId, b.projectId, b.checkout, b.originId]))
    .digest("hex");
export const previewKey = (b: Parameters<typeof identity>[0]) => "project-dev-preview:" + identity(b);
export const previewDirectory = (store: Store, board: Parameters<typeof identity>[0]) =>
  join(realpathSync(store.directory), "project-previews", identity(board));
export const previewStatus = (store: Store, board: Parameters<typeof identity>[0]) => store.get<Preview>(previewKey(board)) ?? null;
/** Even an idle preview or an interrupted write protects this board from retirement. */
export function hasRetainedPreview(store: Store, board: Board) {
  const prefix = previewKey(board);
  if (store.statement("SELECT 1 FROM settings WHERE key = ? OR key GLOB ? LIMIT 1")
    .get(prefix, prefix + ":*")) return true;
  const directory = previewDirectory(store, board);
  return Boolean(lstatSync(directory, { throwIfNoEntry: false })) ||
    previewServices(join(directory, "app")).length > 0;
}
const same = (a?: Entry, b?: Entry) => a?.blob === b?.blob && a?.mode === b?.mode;
const entries = (store: Store, id?: string) =>
  new Map((id ? snapshotRecord(store, id).files : []).map((f) => [f.path, f]));
const runtimeDirs = new Set(["node_modules", ".vite", ".next"]);
/** Apply before materialization as a running watcher can read new files immediately. */
export function assertPreviewInputs(files: readonly { path: string }[]) {
  for (const { path } of files) {
    if (
      path
        .split("/")
        .some(
          (name) =>
            (/^\.env(?:\..+)?$/.test(name) && !/(?:\.example|\.sample|\.template)$/.test(name)) ||
            [".npmrc", ".netrc", ".envrc"].includes(name),
        )
    )
      throw new Error(
        "Keep local credential or environment configuration outside the preview: " + path,
      );
  }
}
// Reuse validated bytes when this process observes the same inode and change time.
// Restarting the host rebuilds the cache from disk. SQLite remains authoritative.
const diskCache = new WeakMap<Store, Map<string, Map<string, { stamp: string; file: Entry }>>>();
function disk(store: Store, root: string) {
  if (realpathSync(root) !== root)
    throw new Error("The preview folder moved. Check its location before continuing.");
  const folders = diskCache.get(store) ?? new Map();
  diskCache.set(store, folders);
  const cached = folders.get(root) ?? new Map<string, { stamp: string; file: Entry }>();
  const next = new Map<string, { stamp: string; file: Entry }>();
  const files = new Map<string, Entry>();
  let buffer: Buffer | undefined;
  function scan(relative: string) {
    for (const child of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative ? relative + "/" + child.name : child.name;
      if (!relative && runtimeDirs.has(child.name)) continue;
      if (child.isDirectory()) scan(path);
      else if (child.isFile()) {
        const stat = lstatSync(join(root, path), { bigint: true });
        const stamp = [stat.dev, stat.ino, stat.ctimeNs, stat.size, stat.mode].join("/");
        const old = cached.get(path),
          file = old?.stamp === stamp ? old.file : importFile(null, root, path, buffer ??= Buffer.allocUnsafe(chunkSize));
        next.set(path, { stamp, file });
        files.set(path, file);
      } else throw new Error("Unexpected link or special file in preview: " + path);
    }
  }
  scan("");
  folders.set(root, next);
  return files;
}
export function verifyPreviewFiles(store: Store, preview: Preview) {
  if (!preview.current || preview.pending) throw new Error("Finish updating the preview first.");
  const expected = entries(store, preview.current.snapshot),
    actual = disk(store, preview.path);
  for (const path of new Set([...expected.keys(), ...actual.keys()]))
    if (!same(actual.get(path), expected.get(path)))
      throw new Error(
        "Preview changed outside Tot: " + path + ". Reconcile it before approval or publication.",
      );
}
export function previewBoards(store: Store, environment: string, project: string, bots: string[], includeArchived = false) {
  if (!bots.length) return [];
  return store
    .statement(`SELECT value FROM settings WHERE key GLOB 'shared-project-work:*'
      AND json_extract(value,'$.environmentId') = ? AND json_extract(value,'$.projectId') = ?
      AND json_extract(value,'$.projectBot') IN (SELECT value FROM json_each(?))
      AND json_extract(value,'$.initialSnapshot') IS NOT NULL ORDER BY rowid DESC`)
    .all(environment, project, JSON.stringify(bots))
    .map((row) => JSON.parse(String(row.value)) as Board)
    .filter((board) => includeArchived || !historyArchive(store, board));
}

function previewActivityState(store: Store, board: Board, preview: Preview | null) {
  if (preview?.pending) return "needs-recovery";
  if (!preview?.current && preview?.autoInclude !== false) {
    const eligible = board.assignments.filter((task) => task.status === "ready" || task.status === "integrated");
    if (eligible.length) {
      const jobs = previewQueue(store, board);
      if (eligible.some((task) => jobs[task.id]?.reason)) return "blocked";
    }
  }
  return null;
}

type ActivityCandidate = {
  owner: string; title: string; state: "needs-recovery" | "blocked" | null; path?: string;
};
type ActivityIndex = { hasWorkspacePreview: boolean; candidates: ActivityCandidate[] };
const activityCache = new WeakMap<Store, { stamp: string; projects: Map<string, ActivityIndex> }>();

export function projectPreviewActivity(
  store: Store,
  environment: string | undefined,
  project: string,
  bots: string[],
) {
  if (!environment || !bots.length) return { hasWorkspacePreview: false, workspacePreviewActivity: [] };
  // Raw SQL writes and other host connections can both change workspace history.
  // A read inside an open transaction may see changes that later roll back.
  let cache;
  if (!store.db.isTransaction) {
    const row = store.statement("SELECT total_changes() AS local, data_version AS remote FROM pragma_data_version").get()!;
    const stamp = `${row.local}/${row.remote}`;
    cache = activityCache.get(store);
    if (cache?.stamp !== stamp) {
      cache = { stamp, projects: new Map<string, ActivityIndex>() };
      activityCache.set(store, cache);
    }
  }
  const key = JSON.stringify([environment, project, bots]);
  let index = cache?.projects.get(key);
  if (!index) {
    const boards = previewBoards(store, environment, project, bots);
    const candidates: ActivityCandidate[] = [];
    for (const board of boards) {
      const preview = previewStatus(store, board);
      const state = previewActivityState(store, board, preview);
      if (state || preview) candidates.push({
        owner: board.owner, title: projectTeamTitle(board), state, path: preview?.path,
      });
    }
    index = { hasWorkspacePreview: boards.length > 0, candidates };
    if (cache && cache.projects.size < 128) cache.projects.set(key, index);
  }
  return {
    hasWorkspacePreview: index.hasWorkspacePreview,
    workspacePreviewActivity: index.candidates.flatMap(({ owner, title, state, path }) => {
      const live = state ?? (path && previewServices(path).some((s) => s.state === "running") ? "running" as const : null);
      return live ? [{ owner, title, state: live }] : [];
    }),
  };
}

export function preferredPreviewBoard(store: Store, boards: Board[]) {
  if (boards.length < 2) return boards[0];
  const choices = boards.map((board) => ({ board, preview: previewStatus(store, board) }));
  const selected =
    choices.find(({ preview }) => preview && previewServices(preview.path).some((s) => s.state === "running")) ??
    choices.find(({ board, preview }) => preview?.current && !board.completed) ??
    choices.find(({ preview }) => preview?.current) ??
    choices[0];
  return selected?.board;
}
export function previewCatalog(store: Store, boards: Board[]) {
  return boards.map((b) => {
    const preview = previewStatus(store, b);
    const group = preview?.current?.reconciled
      ? groupRecord(store, b, preview.current.groups[0]) : null;
    return {
      owner: b.owner,
      title: projectTeamTitle(b),
      workspaceRef: identity(b).slice(0, 8),
      revision: b.revision,
      reviewed: b.completed?.outcome === "reviewed",
      preview,
      waiting: previewQueue(store, b),
      assignments: group?.contributions?.map((a) => ({
        id: a.id,
        title: a.title,
        status: "integrated" as const,
        stream: a.stream,
        paths: a.files.map((f) => f.path),
      })) ?? b.assignments
        .filter((a) => a.status === "ready" || a.status === "integrated")
        .map((a) => ({
          id: a.id,
          title: a.title,
          status: a.status,
          stream: a.stream,
          paths: a.files.map((f) => f.path),
        })),
    };
  });
}
export function updatePreview(
  store: Store,
  board: Board,
  source: string,
  args: Record<string, unknown>,
  runId: string,
) {
  if (!board.initialSnapshot) throw new Error("Choose a managed workspace.");
  const path = join(previewDirectory(store, board), "app");
  assertSeparateManagedWorkspace(source, path);
  const version = args.previewVersion;
  store.transaction(() => {
    const preview = previewStatus(store, board) ?? { version: 0, path };
    if (version !== preview.version)
      throw new Error("Preview changed. Refresh the current selection.");
    if (preview.pending) {
      if (args.action !== "recover-preview")
        throw new Error("An interrupted preview update needs recovery.");
      return;
    }
    if (args.action === "recover-preview") throw new Error("There is no interrupted update.");
    if (
      args.revision !== storedBoard(store, board.environmentId, board.checkout).revision ||
      args.revision !== board.revision
    )
      throw new Error("Assignments changed. Review the selection again.");
    const group = args.group === undefined ? null : groupRecord(store, board, args.group, true);
    if (group && (!group.reconciledFrom || args.whole || args.ids !== undefined))
      throw new Error("Select only the reconciled publication group.");
    const whole = args.whole === true;
    if (whole && (board.completed?.outcome !== "reviewed" || args.ids !== undefined))
      throw new Error("Choose the finished workspace or select individual handoffs.");
    if (!whole && !group && (!Array.isArray(args.ids) || args.ids.some((id) => typeof id !== "string")))
      throw new Error("Explicitly select completed assignments.");
    const ids: string[] = group ? [...group.assignments] : whole
      ? board.assignments.filter((a) => a.status === "integrated").map((a) => a.id)
      : [...new Set(args.ids as string[])];
    const plan =
      group ? { groups: [group], includedDependencies: [] } :
      !whole && ids.length
        ? planGroups(store, board, ids, runId, args.together, args.evidence, true)
        : { groups: [], includedDependencies: [] };
    if (args.automatic === true) ids.push(...plan.includedDependencies);
    else if (plan.includedDependencies.length)
      throw new Error("Also select the prerequisites: " + plan.includedDependencies.join(", "));
    let snapshot = board.initialSnapshot!;
    if (whole) snapshot = board.head;
    else if (plan.groups.length === 1) snapshot = plan.groups[0]!.snapshot;
    else if (plan.groups.length) {
      const tree = entries(store, snapshot);
      for (const group of plan.groups) {
        const proposed = entries(store, group.snapshot);
        for (const id of group.assignments)
          for (const file of board.assignments.find((a) => a.id === id)!.files) {
            const next = proposed.get(file.path);
            if (next) tree.set(file.path, next);
            else tree.delete(file.path);
          }
      }
      snapshot = saveSnapshot(store, {
        parent: snapshot,
        actor: board.owner,
        runId,
        reason: "Combined development preview",
        files: [...tree.values()],
      }, board);
    }
    const files = snapshotRecord(store, snapshot).files;
    assertPreviewInputs(files);
    for (const f of files)
      if (runtimeDirs.has(f.path.split("/")[0]!))
        throw new Error("Keep runtime dependency and cache folders outside the source selection.");
    if (typeof args.autoInclude === "boolean") preview.autoInclude = args.autoInclude;
    preview.pending = {
      snapshot,
      ids,
      groups: plan.groups.map((g) => g.id),
      handoffs: Object.fromEntries(
        board.assignments
          .filter((a) => ids.includes(a.id))
          .map((a) => [a.id, JSON.stringify(a.handedOff)]),
      ),
      queuedRuns: Object.fromEntries(
        Object.entries(previewQueue(store, board))
          .filter(([id]) => ids.includes(id))
          .map(([id, job]) => [id, job.runId]),
      ),
      head: board.head,
      whole,
      ...(group && { reconciled: true }),
      runId,
    };
    preview.version++;
    delete preview.approved;
    store.set(previewKey(board), preview);
  });
  // The intent survives process death. Serialize filesystem replacement with other Tot writers.
  return store.transaction(() => {
    const p = previewStatus(store, board)!;
    if (!p.pending) return p;
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const before = entries(store, p.current?.snapshot),
      after = entries(store, p.pending.snapshot),
      actual = disk(store, path);
    assertPreviewInputs([...after.values()]);
    const paths = new Set([...before.keys(), ...after.keys(), ...actual.keys()]);
    for (const name of paths)
      if (!same(actual.get(name), before.get(name)) && !same(actual.get(name), after.get(name)))
        throw new Error(
          "Preview conflict in " +
            name +
            ". Preserve the external edit, reconcile it and retry recovery.",
        );
    for (const name of paths) {
      if (!after.has(name) && actual.has(name)) {
        unlinkSync(join(path, name));
        for (let dir = dirname(join(path, name)); dir !== path; dir = dirname(dir)) {
          if (readdirSync(dir).length) break;
          rmdirSync(dir);
        }
      }
    }
    for (const [name, file] of after) {
      if (same(actual.get(name), file)) continue;
      const dest = join(path, name);
      mkdirSync(dirname(dest), { recursive: true });
      if (realpathSync.native(dirname(dest)) !== dirname(dest))
        throw new Error("Preview path changed: " + name);
      const temp = join(dirname(path), ".write-" + randomUUID());
      try {
        writeSnapshotFile(store, file, temp);
        renameSync(temp, dest);
      } catch (error) {
        if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
        throw error;
      }
    }
    const jobs = previewQueue(store, board);
    for (const [id, runId] of Object.entries(p.pending.queuedRuns ?? {}))
      if (jobs[id]?.runId === runId) delete jobs[id];
    store.set(queueKey(board), jobs);
    p.current = p.pending;
    delete p.pending;
    p.version++;
    verifyPreviewFiles(store, p);
    store.set(previewKey(board), p);
    store.set(previewKey(board) + ":version:" + p.version, p.current);
    return p;
  });
}
export function approvePreview(store: Store, board: Board, version: unknown, snapshot: unknown) {
  return store.transaction(() => {
    const p = previewStatus(store, board);
    if (
      !p ||
      p.version !== version ||
      p.current?.snapshot !== snapshot ||
      (!p.current?.ids.length && !p.current?.whole)
    )
      throw new Error("Select and review the current preview before approving it.");
    verifyPreviewFiles(store, p);
    p.approved = { snapshot: p.current!.snapshot, by: "user", at: new Date().toISOString() };
    p.version++;
    store.set(previewKey(board), p);
    store.set(previewKey(board) + ":approval:" + p.version, { ...p.approved, selection: p.current });
    return p;
  });
}
export function approvedPreview(store: Store, board: Board, group?: string) {
  const p = previewStatus(store, board);
  if (
    !p?.approved ||
    p.approved.snapshot !== p.current?.snapshot ||
    (!group && (!p.current.whole || board.head !== p.current.snapshot))
  )
    throw new Error(
      "Approve this exact selection in Foundry preview before preparing publication.",
    );
  if (group && !p.current.groups.includes(group)) {
    const selection = p.current;
    const proposed = groupRecord(store, board, group);
    if (proposed.reconciledFrom || selection.groups.some((id) => groupRecord(store, board, id).reconciledFrom))
      throw new Error("Approve this exact selection in Foundry preview before preparing publication.");
    const reviewed = entries(store, selection.snapshot);
    const selected = entries(store, proposed.snapshot);
    // A new PR grouping may use only the same handed-off work and the same reviewed bytes.
    for (const id of proposed.assignments) {
      const task = board.assignments.find((a) => a.id === id);
      if (
        !task ||
        !selection.ids.includes(id) ||
        selection.handoffs?.[id] !== JSON.stringify(task.handedOff) ||
        task.files.some((f) => !same(selected.get(f.path), reviewed.get(f.path)))
      )
        throw new Error(
          "Approve this exact selection in Foundry preview before preparing publication.",
        );
    }
  }
  verifyPreviewFiles(store, p);
  return {
    snapshot: p.current.snapshot,
    version: p.version,
    approvedAt: p.approved.at,
    groups: p.current.groups,
  };
}

type WaitingOn = { id: string; title: string };
type Queue = Record<string, { runId: string; reason?: string; waitingOn?: WaitingOn }>;
const queueKey = (board: Board) => previewKey(board) + ":handoffs";
const storedQueue = (store: Store, board: Board) => store.get<Queue>(queueKey(board), {});
function unfinishedPrerequisite(board: Board, id: string): WaitingOn | undefined {
  const assignments = new Map(board.assignments.map((task) => [task.id, task]));
  const ids = [...(assignments.get(id)?.dependsOn ?? [])];
  const visited = new Set<string>();
  let waitingOn: WaitingOn | undefined;
  while (ids.length) {
    const dependency = ids.pop()!;
    if (visited.has(dependency)) continue;
    visited.add(dependency);
    const task = assignments.get(dependency);
    // Let the planner report an actual missing or withdrawn prerequisite.
    if (!task || task.status === "withdrawn") return;
    if (task.status !== "ready" && task.status !== "integrated")
      waitingOn ??= { id: task.id, title: task.title };
    ids.push(...(task.dependsOn ?? []));
  }
  return waitingOn;
}
export function previewQueue(store: Store, board: Board) {
  const queue = storedQueue(store, board);
  // Saved errors from before typed waits should not flash a false failure after upgrading.
  for (const [id, job] of Object.entries(queue)) {
    if (!job.reason?.startsWith("Resolve dependency ")) continue;
    const waitingOn = unfinishedPrerequisite(board, id);
    if (waitingOn && job.reason === `Resolve dependency ${waitingOn.id} before preparation.`)
      queue[id] = { runId: job.runId, waitingOn };
  }
  return queue;
}
/** Called in the transaction that accepts the handoff, before acknowledging the contributor. */
export function queuePreview(store: Store, board: Board, id: string, runId: string) {
  if (!board.initialSnapshot || previewStatus(store, board)?.autoInclude === false) return;
  store.set(queueKey(board), { ...previewQueue(store, board), [id]: { runId } });
}
export function advancePreview(store: Store, load: () => Board, source: string) {
  const board = load();
  for (const [id, job] of Object.entries(previewQueue(store, board))) {
    try {
      const latest = load();
      let current = previewStatus(store, latest);
      if (current?.autoInclude === false || current?.current?.reconciled || current?.pending?.reconciled)
        return;
      if (current?.pending)
        current = updatePreview(
          store,
          latest,
          source,
          { action: "recover-preview", previewVersion: current.version },
          job.runId,
        );
      if (previewQueue(store, board)[id]?.runId !== job.runId) continue;
      const task = latest.assignments.find((a) => a.id === id);
      if (task && ["ready", "integrated"].includes(task.status)) {
        const waitingOn = unfinishedPrerequisite(latest, id);
        if (waitingOn) {
          const pending = storedQueue(store, board);
          const currentJob = pending[id];
          if (currentJob?.runId === job.runId &&
              (currentJob.reason || currentJob.waitingOn?.id !== waitingOn.id ||
                currentJob.waitingOn.title !== waitingOn.title)) {
            pending[id] = { runId: job.runId, waitingOn };
            store.set(queueKey(board), pending);
          }
          continue;
        }
        const withdrawn = new Set(latest.assignments.filter((a) => a.status === "withdrawn").map((a) => a.id));
        const retained = (current?.current?.ids ?? []).filter((prior) => !withdrawn.has(prior));
        const ids = [...new Set([...retained, id])];
        // Another writer can move the preview between reads. Its revision check keeps that update.
        updatePreview(
          store,
          latest,
          source,
          {
            ids,
            automatic: true,
            revision: latest.revision,
            previewVersion: current?.version ?? 0,
          },
          job.runId,
        );
      }
      store.transaction(() => {
        const pending = previewQueue(store, board);
        if (pending[id]?.runId === job.runId) {
          delete pending[id];
          store.set(queueKey(board), pending);
        }
      });
    } catch (cause) {
      const interrupted = previewStatus(store, board)?.pending;
      const reason = cause instanceof Error ? cause.message : "Preview requires reconciliation.";
      const pending = storedQueue(store, board);
      if ((!interrupted || interrupted.queuedRuns?.[id] === job.runId) &&
          pending[id]?.runId === job.runId && pending[id].reason !== reason) {
        store.transaction(() => {
          const jobs = storedQueue(store, board);
          if (jobs[id]?.runId !== job.runId) return;
          jobs[id] = { runId: job.runId, reason };
          store.set(queueKey(board), jobs);
        });
      }
      // Every remaining handoff uses this same preview directory. Retry the write once
      // on the next advance, leaving unrelated jobs ready to run after recovery.
      if (interrupted) return;
    }
  }
}
