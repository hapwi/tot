import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { assertSeparateManagedWorkspace } from "../backend/packages/shared/src/totManagedWorkspace.ts";
import { join, resolve, sep } from "node:path";
import type { Store } from "../src/store.ts";
import {
  localCheckpointKey,
  localCheckpointStatus,
  listLocalCheckpointSnapshotIds,
} from "./local-checkpoints.ts";
import { localMain } from "../backend/packages/shared/src/projectGitSource.ts";
import { stopWorkspaceChecks, workspaceCheckInUse } from "./derived-copies.ts";
import { containsMount, discardTarget, discardWorkspace, type DiscardTarget } from "./discard.ts";
import { previewDirectory } from "./preview.ts";
import { previewServices, stopPreviewServer } from "./processes.ts";
import { resetBaseKey, storedSnapshotEntries } from "./snapshots.ts";
import { boardKey, isManagedTeamRoot, type Board } from "./workspace.ts";

const snapshotPrefix = "project-version:snapshot:";
const filePrefix = "project-version:file:";
function hashes(record: string, into: Set<string>) {
  for (const match of record.matchAll(/"([0-9a-f]{64})"/g)) into.add(match[1]!);
}

// File contents are shared across projects. Sweep only objects attributed to the deleted
// boards, after tracing all surviving boards, manifests, partial uploads and parent chains.
function reclaim(store: Store, snapshotIds: string[], draftHashes: string[]) {
  if (!snapshotIds.length && !draftHashes.length) return { snapshots: 0, bytes: 0 };
  const protectedHashes = new Set<string>();
  const candidates = new Set(draftHashes);
  const removing = new Set(snapshotIds);
  for (const row of store
    .statement(`SELECT key,value FROM settings WHERE key GLOB 'shared-project-work:*'
    OR key GLOB 'project-pr-group:*' OR key GLOB 'project-dev-preview:*' OR key GLOB 'foundry-local-checkpoint:*'`)
    .iterate()) {
    hashes(String(row.value), protectedHashes);
  }
  const records = new Map<string, string | null>();
  for (const row of store
    .statement(
      `SELECT key,json_extract(value,'$.parent') AS parent FROM project_versions WHERE key GLOB 'project-version:snapshot:*'`,
    )
    .iterate()) {
    records.set(
      String(row.key).slice(snapshotPrefix.length),
      row.parent ? String(row.parent) : null,
    );
  }
  const keep = new Set<string>();
  for (const id of records.keys()) {
    if (removing.has(id) && !protectedHashes.has(id)) continue;
    for (
      let parent: string | null = id;
      parent && !keep.has(parent);
      parent = records.get(parent) ?? null
    )
      keep.add(parent);
  }
  for (const id of records.keys()) {
    const set = keep.has(id) ? protectedHashes : candidates;
    for (const file of storedSnapshotEntries(store, id)) set.add(file.blob);
  }
  let snapshots = 0;
  for (const id of records.keys())
    if (!keep.has(id)) {
      store.delete(snapshotPrefix + id);
      snapshots++;
    }
  for (const row of store
    .statement("SELECT key,value FROM project_versions WHERE key GLOB 'project-version:file:*'")
    .all()) {
    const key = String(row.key),
      id = key.slice(filePrefix.length);
    const remove = candidates.has(id) && !protectedHashes.has(id);
    hashes(String(row.value), remove ? candidates : protectedHashes);
    if (remove) store.delete(key);
  }
  let bytes = 0;
  for (const id of candidates) {
    if (protectedHashes.has(id)) continue;
    const chunk = store
      .statement("SELECT length(bytes) AS size FROM project_file_chunks WHERE hash=?")
      .get(id);
    if (!chunk) continue;
    store.statement("DELETE FROM project_file_chunks WHERE hash=?").run(id);
    bytes += Number(chunk.size);
  }
  return { snapshots, bytes };
}
type Target = { board: DiscardTarget; drafts: string[] };
type Result = {
  workspaces: number;
  retained: string[];
  snapshots: number;
  bytes: number;
  base: string | null;
};
type Orphan = { path: string; identity: string };
function orphanIdentity(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat?.isDirectory() && realpathSync(path) === path
    ? [stat.dev, stat.ino, stat.birthtimeNs].join(":")
    : null;
}

type LocalLane = { key: string; threadId: string; taskId: string };
type Batch = {
  workers?: LocalLane[];
  checkpoint?: { revision: number; head: string } | null;
  orphans: Orphan[];
  snapshots: string[];
  targets: Target[];
  result?: Result;
};

export async function resetFoundry(
  store: Store,
  key: string,
  actor: {
    environmentId: string;
    projectId: string;
    managedRoot: string;
    otherProjects?: string[];
    root: string;
  },
  guard: () => void,
  stop: (paths: string[], owners: string[]) => Promise<void>,
) {
  const previous = store.get<Batch>(key);
  if (previous?.result) return previous.result;
  const base = lstatSync(join(actor.root, ".git"), { throwIfNoEntry: false })
    ? await localMain(actor.root).catch(() => null)
    : null;
  const checkpoint = () => localCheckpointStatus(store, actor.environmentId, actor.projectId);
  const current = checkpoint();
  guard();
  const boards = store
    .statement(`SELECT value FROM settings WHERE key GLOB 'shared-project-work:*'
    AND json_extract(value,'$.projectId')=? AND json_extract(value,'$.environmentId')=?`)
    .all(actor.projectId, actor.environmentId)
    .map((r) => JSON.parse(String(r.value)) as Board)
    .filter((b) => isManagedTeamRoot(actor.managedRoot, b.checkout));
  const candidates = () =>
    store
      .statement(`SELECT key FROM project_versions WHERE key GLOB 'project-version:snapshot:*' AND (
    (json_extract(value,'$.projectId')=? AND json_extract(value,'$.environmentId')=?) OR
    (json_extract(value,'$.projectId') IS NULL AND json_extract(value,'$.actor') IN (SELECT value FROM json_each(?))))`)
      .all(actor.projectId, actor.environmentId, JSON.stringify(boards.map((b) => b.owner)))
      .map((r) => String(r.key).slice(snapshotPrefix.length));
  const knownWorkspace = (path: string) =>
    store
      .statement(
        "SELECT 1 FROM settings WHERE key GLOB 'shared-project-work:*' AND json_extract(value,'$.checkout')=? LIMIT 1",
      )
      .get(path);
  const privateRoot = actor.managedRoot;
  const orphanFolders = () => {
    if (!lstatSync(privateRoot, { throwIfNoEntry: false })) return [];
    if (realpathSync(privateRoot) !== privateRoot)
      throw new Error("The project's private workspace folder moved.");
    assertSeparateManagedWorkspace(actor.root, privateRoot);
    return readdirSync(privateRoot).flatMap((name) => {
      const path = join(privateRoot, name);
      if (!isManagedTeamRoot(privateRoot, path) || knownWorkspace(path)) return [];
      const identity = orphanIdentity(path);
      return identity ? [{ path, identity }] : [];
    });
  };
  const localWorkers = (): LocalLane[] =>
    store
      .statement(`SELECT key, json_extract(value,'$.taskId') AS taskId FROM settings
      WHERE key GLOB 'foundry-local-worker:*' AND json_extract(value,'$.projectId')=? AND json_extract(value,'$.root')=?`)
      .all(actor.projectId, actor.root)
      .flatMap((row) => {
        const key = String(row.key);
        const [environment, threadId] = JSON.parse(key.slice("foundry-local-worker:".length));
        return environment === actor.environmentId &&
          typeof threadId === "string" &&
          typeof row.taskId === "string"
          ? [{ key, threadId, taskId: row.taskId }]
          : [];
      });
  const batch = store.get<Batch>(key) ?? {
    workers: localWorkers(),
    checkpoint: current ? { revision: current.revision, head: current.headSnapshotId } : null,
    orphans: orphanFolders(),
    snapshots: [
      ...new Set([
        ...candidates(),
        ...listLocalCheckpointSnapshotIds(store, actor.environmentId, actor.projectId),
      ]),
    ],
    targets: boards.map((b) => {
      const drafts = new Set<string>();
      for (const task of b.assignments)
        for (const file of task.files) {
          for (const version of [file, ...(file.previous ?? [])]) {
            if (version.base) drafts.add(version.base);
            for (const { blob } of version.versions) if (blob) drafts.add(blob);
          }
          for (const part of file.upload?.parts ?? []) drafts.add(part);
        }
      return { board: discardTarget(b), drafts: [...drafts] };
    }),
  };
  store.set(key, batch);
  const overlapsProject = (path: string) =>
    (actor.otherProjects ?? []).some((p) => {
      // A registered path can outlive a removable drive.
      const other = resolve(p);
      if (path === other || path.startsWith(other + sep) || other.startsWith(path + sep))
        return true;
      if (!lstatSync(other, { throwIfNoEntry: false })) return false;
      try {
        assertSeparateManagedWorkspace(p, path);
        return false;
      } catch {
        return true;
      }
    });
  const selected = boards.filter(
    (b) =>
      !overlapsProject(b.checkout) &&
      !overlapsProject(previewDirectory(store, b)) &&
      batch.targets.some(
        ({ board }) =>
          b.checkout === board.checkout &&
          board.owner === b.owner &&
          board.revision === b.revision &&
          board.head === b.head,
      ),
  );
  await stop(
    [
      ...selected.map((b) => b.checkout),
      ...batch.orphans
        .filter(
          (o) =>
            !overlapsProject(o.path) &&
            !knownWorkspace(o.path) &&
            orphanIdentity(o.path) === o.identity,
        )
        .map((o) => o.path),
    ],
    [
      ...(batch.workers ?? [])
        .filter((w) => store.get<{ taskId: string }>(w.key)?.taskId === w.taskId)
        .map((w) => w.threadId),
      ...selected.flatMap((b) => [
        b.owner,
        ...b.assignments.flatMap((a) => (a.threadId ? [a.threadId] : [])),
      ]),
    ],
  );
  guard();
  const previews = selected.map((b) => join(previewDirectory(store, b), "app"));
  for (const board of selected) stopWorkspaceChecks(board.checkout);
  for (const path of previews) stopPreviewServer(path);
  for (
    let i = 0;
    i < 50 &&
    (selected.some((b) => workspaceCheckInUse(b.checkout)) ||
      previews.some((p) => previewServices(p).some((s) => s.state !== "stopped")));
    i++
  )
    await new Promise((resolve) => setTimeout(resolve, 100));
  // References between workspaces in this reset may form a cycle. Foreign or newer
  // boards still protect every snapshot and workspace they depend on.
  guard();
  const resetting = selected.map((board) => boardKey(board.environmentId, board.checkout));
  const retained: string[] = [];
  for (const orphan of batch.orphans) {
    guard();
    const { path, identity } = orphan;
    if (!lstatSync(path, { throwIfNoEntry: false })) continue;
    if (
      knownWorkspace(path) ||
      orphanIdentity(path) !== identity ||
      overlapsProject(path) ||
      containsMount(path) ||
      workspaceCheckInUse(path) ||
      realpathSync(privateRoot) !== privateRoot ||
      containsMount(privateRoot)
    ) {
      retained.push("A private workspace folder moved or is in use.");
      continue;
    }
    rmSync(path, { recursive: true });
  }
  for (const { board } of batch.targets) {
    if (overlapsProject(board.checkout) || overlapsProject(previewDirectory(store, board))) {
      retained.push("Another project uses this checkout.");
      continue;
    }
    const outcome = discardWorkspace(store, board, actor.root, actor.managedRoot, guard, resetting);
    if (outcome.status === "retained") retained.push(outcome.reason);
  }
  guard();
  return store.transaction(() => {
    const latest = checkpoint();
    if (
      latest &&
      (latest.revision !== batch.checkpoint?.revision ||
        latest.headSnapshotId !== batch.checkpoint.head)
    ) {
      retained.push("New local work was checkpointed during cleanup.");
    }
    if (!retained.length) {
      if (latest) store.delete(localCheckpointKey(actor.environmentId, actor.projectId));
      for (const worker of batch.workers ?? []) {
        if (store.get<{ taskId: string }>(worker.key)?.taskId === worker.taskId)
          store.delete(worker.key);
      }
    }
    const { snapshots, bytes } = retained.length
      ? { snapshots: 0, bytes: 0 }
      : reclaim(
          store,
          batch.snapshots,
          batch.targets.flatMap((t) => t.drafts),
        );
    const result = {
      workspaces:
        batch.targets.filter((t) => !store.get(boardKey(actor.environmentId, t.board.checkout)))
          .length +
        batch.orphans.filter((o) => !lstatSync(o.path, { throwIfNoEntry: false })).length,
      retained,
      snapshots,
      bytes,
      base,
    };
    if (!retained.length) {
      if (base) store.set(resetBaseKey(actor.environmentId, actor.projectId), key);
      else store.delete(resetBaseKey(actor.environmentId, actor.projectId));
      store.set(key, { result, targets: [], snapshots: [], orphans: [] });
    }
    return result;
  });
}
