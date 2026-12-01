import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readdirSync, realpathSync, rmdirSync } from "node:fs";
import { assertSeparateManagedWorkspace } from "../backend/packages/shared/src/totManagedWorkspace.ts";
import type { Store } from "../src/store.ts";
import { copyName, reclaimDerivedCopies } from "./derived-copies.ts";
import { listGroups } from "./groups.ts";
import { hasRetainedPreview } from "./preview.ts";
import { snapshotRecord } from "./snapshots.ts";
import { isManagedTeamRoot, workspaceDiscussion, type Board, type WorkspaceActor } from "./workspace.ts";

type Retirement = { retirement: "removed" } | { retirement: "retained"; reason: string };
type Receipt = { directoryIdentity: string; removed: boolean; evidence: string };
const retained = (reason: string): Retirement => ({ retirement: "retained", reason });

function retainedWork(store: Store, key: string, board: Board) {
  if (!board.initialSnapshot || (board.completed && board.completed.outcome !== "withdrawn"))
    return "This board is linked or has a completed review.";
  if (board.assignments.some((a) => a.status !== "withdrawn"))
    return "There is an active, reviewed or integrated assignment.";
  if (board.forkedFrom || board.exportBase)
    return "This workspace has a fork or publication base.";
  if (board.assignments.some((a) => a.imported || a.integrated || a.handedOff || a.evidence ||
    a.progress || a.files.some((f) => f.versions.length || f.upload || f.previous?.length)))
    return "Assignment work, an upload or proposal history remains.";
  if (board.assignments.some((a) => a.dispatchSession || a.threadId || a.taskId))
    return "A contributor dispatch or thread is still associated with this workspace.";
  if (board.head !== board.initialSnapshot || board.gitHistory?.length || board.withdrawalHistory?.length)
    return "This workspace has recorded history.";
  const seed = board.source;
  const snapshot = snapshotRecord(store, board.head);
  if (snapshot.parent !== null || snapshot.actor !== board.owner)
    return "This workspace has snapshot history or an external source.";
  // A tracked import can represent local deletion even with an empty manifest.
  if (!seed || !Array.isArray(seed.paths) || (seed.commit
    ? !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(seed.commit) ||
      snapshot.reason !== "Initial import from " + seed.commit
    : seed.tracked || seed.paths.length || snapshot.files.length || snapshot.reason !== "Initial import"))
    return "The initial source may contain working-tree edits.";
  if (workspaceDiscussion(store, board.environmentId, board.checkout).messages.length)
    return "This workspace has a recorded discussion.";
  if (hasRetainedPreview(store, board))
    return "Preview data, a service or a handoff queue remains.";
  if (listGroups(store, board).length)
    return "This workspace has a publication group.";
  const reference = store.statement(`SELECT 1 FROM settings
    WHERE key GLOB 'shared-project-work:*' AND key <> ? AND (
      json_extract(value, '$.checkout') = ? OR json_extract(value, '$.forkedFrom.workspace') = ?
      OR ? IN (json_extract(value, '$.head'), json_extract(value, '$.initialSnapshot'),
               json_extract(value, '$.exportBase'), json_extract(value, '$.forkedFrom.snapshot'))
      OR EXISTS (SELECT 1 FROM json_each(settings.value, '$.assignments') a
        WHERE json_extract(a.value, '$.imported.workspace') = ?
           OR json_extract(a.value, '$.integrated.snapshot') = ?)
    ) LIMIT 1`).get(key, board.checkout, board.checkout, board.head, board.checkout, board.head);
  return reference ? "Another workspace refers to this checkout or snapshot." : null;
}

export function managedCloseout(store: Store, key: string, board: Board) {
  // Exact review copies are reclaimed by the retirement itself.
  const reason = readdirSync(board.checkout).some((name) => !copyName.test(name))
    ? "The managed directory contains files or other entries."
    : retainedWork(store, key, board);
  if (reason) return { retirement: "retained" as const, reason };
  return { closeout: {
    action: "close", retire: true, revision: board.revision, snapshot: board.head,
    evidence: board.completed!.evidence,
  } };
}

export function retireWorkspace(store: Store, actor: WorkspaceActor, args: Record<string, unknown>,
  boardKey: string, evidence: string): Retirement {
  const { checkout, managedRoot } = actor;
  if (!isManagedTeamRoot(managedRoot, checkout) || realpathSync(managedRoot!) !== managedRoot)
    return retained("Only an exact managed workspace directory can be retired.");
  if (typeof args.snapshot !== "string" || !/^[0-9a-f]{64}$/.test(args.snapshot) ||
      !Number.isSafeInteger(args.revision) || !actor.parentId?.startsWith("tot-project-bot:"))
    throw new Error("Use the owner's current board revision and exact snapshot to retire a workspace.");
  const receiptKey = "shared-project-retirement:" + createHash("sha256").update(JSON.stringify([
    boardKey, actor.projectId, actor.originId, actor.parentId, actor.threadId, args.snapshot, args.revision,
  ])).digest("hex");

  // Commit the exact directory identity before rmdir. A process dying after rmdir can finish
  // its interrupted SQLite transaction on replay. An unrelated missing directory stays protected.
  function attempt(remove: boolean): Retirement | null {
    const receipt = store.get<Receipt>(receiptKey);
    if (receipt?.removed) return { retirement: "removed" };
    const board = store.get<Board>(boardKey);
    if (!board || board.checkout !== checkout || board.environmentId !== actor.environmentId ||
        board.projectId !== actor.projectId || board.originId !== actor.originId ||
        board.projectBot !== actor.parentId || board.owner !== actor.threadId)
      throw new Error("Only the exact workspace owner can retire this board.");
    if (board.revision !== args.revision || board.head !== args.snapshot)
      throw new Error("The team changed. Read its current revision and snapshot.");
    const stat = lstatSync(checkout, { bigint: true, throwIfNoEntry: false });
    if (stat ? !stat.isDirectory() || board.directoryIdentity !== `${stat.dev}:${stat.ino}`
             : receipt?.directoryIdentity !== board.directoryIdentity)
      return retained("The managed directory is missing or its identity changed.");
    assertSeparateManagedWorkspace(actor.root, checkout);
    if (stat && readdirSync(checkout).length)
      return retained("The managed directory contains files or other entries.");
    const reason = retainedWork(store, boardKey, board);
    if (reason) return retained(reason);
    if (!remove) {
      store.set(receiptKey, { directoryIdentity: board.directoryIdentity, removed: false, evidence });
      return null;
    }
    if (stat) {
      try {
        rmdirSync(checkout);
      } catch (error) {
        if (["ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? ""))
          return retained("The managed directory contains files or other entries.");
        throw error;
      }
    }
    store.delete(boardKey);
    store.set(receiptKey, { directoryIdentity: board.directoryIdentity, removed: true, evidence });
    store.set("act-as-revision", randomUUID());
    return { retirement: "removed" };
  }
  const current = store.get<Board>(boardKey);
  if (current && current.checkout === checkout && current.owner === actor.threadId &&
      current.projectBot === actor.parentId && current.environmentId === actor.environmentId &&
      current.projectId === actor.projectId && current.originId === actor.originId &&
      current.revision === args.revision && current.head === args.snapshot &&
      !retainedWork(store, boardKey, current)) {
    assertSeparateManagedWorkspace(actor.root, checkout);
    const { kept } = reclaimDerivedCopies(store, current);
    if (kept.length) return retained(kept[0]!.reason);
  }
  return store.transaction(() => attempt(false)) ?? store.transaction(() => attempt(true))!;
}
