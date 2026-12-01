import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readdirSync, realpathSync, rmSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertSeparateManagedWorkspace } from "../backend/packages/shared/src/totManagedWorkspace.ts";
import type { Store } from "../src/store.ts";
import { unarchiveHistory } from "./archive-record.ts";
import { listGroups, reviewGroupPrefix } from "./groups.ts";
import { previewDirectory, previewKey, previewStatus } from "./preview.ts";
import { previewServices } from "./processes.ts";
import { boardKey, discussionPrefix, isManagedTeamRoot, type Board } from "./workspace.ts";

export type DiscardAuthority = {
  intent: { all: true } | { selection: string };
  requestKey: string;
  assertCurrent: () => void;
};

export type DiscardTarget = Pick<Board,
  "checkout" | "projectId" | "environmentId" | "owner" | "projectBot" | "originId" | "head" | "revision">;

export const discardTarget = (board: Board): DiscardTarget => {
  const { checkout, projectId, environmentId, owner, projectBot, originId, head, revision } = board;
  return { checkout, projectId, environmentId, owner, projectBot, originId, head, revision };
};

type Receipt = { workspaceIdentity: string; previewIdentity: string | null; deleted: boolean };
const retained = (reason: string) => ({ status: "retained" as const, reason });
const directory = (path: string) => {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isDirectory() || realpathSync(path) !== path)
    throw new Error("A managed folder moved or was replaced. Nothing was deleted.");
  return `${stat.dev}:${stat.ino}`;
};

const discardReceiptKey = (target: DiscardTarget) => "foundry-discard:" + createHash("sha256")
  .update(JSON.stringify([
    boardKey(target.environmentId, target.checkout), target.projectId, target.owner, target.revision, target.head,
  ])).digest("hex");

export const alreadyDiscarded = (store: Store, target: DiscardTarget) =>
  store.get<Receipt>(discardReceiptKey(target))?.deleted === true;

/** Delete only the Foundry workspace, draft records and private preview, never the registered project. */
export function discardWorkspace(
  store: Store,
  workspace: DiscardTarget,
  root: string,
  managedRoot: string,
  guard: () => void,
) {
  if (!isManagedTeamRoot(managedRoot, workspace.checkout))
    return retained("Only a Tot-managed workspace can be discarded.");
  const key = boardKey(workspace.environmentId, workspace.checkout);
  const receiptKey = discardReceiptKey(workspace);
  const old = store.get<Receipt>(receiptKey);
  if (old?.deleted) return { status: "deleted" as const };
  const board = store.get<Board>(key);
  if (!board || board.checkout !== workspace.checkout || board.owner !== workspace.owner ||
      board.projectId !== workspace.projectId || board.environmentId !== workspace.environmentId ||
      board.projectBot !== workspace.projectBot || board.originId !== workspace.originId ||
      board.head !== workspace.head || board.revision !== workspace.revision)
    return retained("The workspace changed. Read its current name and snapshot before discarding.");
  const groups = listGroups(store, board);
  if (groups.some((group) => group.preparations > 0 || group.pullRequests.length))
    return retained("This workspace has a prepared or linked pull request.");
  if (store.statement(`SELECT 1 FROM settings
    WHERE key GLOB 'shared-project-work:*' AND key <> ? AND (
      json_extract(value, '$.forkedFrom.workspace') = ?
      OR EXISTS (SELECT 1 FROM json_each(settings.value, '$.assignments') a
        WHERE json_extract(a.value, '$.imported.workspace') = ?)
    ) LIMIT 1`).get(key, board.checkout, board.checkout))
    return retained("Another workspace still uses work from this one.");

  const previewRoot = previewDirectory(store, board);
  const previewPath = join(previewRoot, "app");
  const preview = previewStatus(store, board);
  if (preview?.pending) return retained("An interrupted preview update still needs recovery.");
  if (preview && preview.path !== previewPath)
    return retained("The saved preview does not match the private workspace folder.");
  if (previewServices(previewPath).some((service) => service.state !== "stopped"))
    return retained("A preview service is still in use.");
  try {
    assertSeparateManagedWorkspace(root, board.checkout);
    assertSeparateManagedWorkspace(root, previewRoot);
    const checkoutIdentity = directory(board.checkout);
    const previewIdentity = directory(previewRoot);
    if (realpathSync(managedRoot) !== managedRoot || dirname(board.checkout) !== managedRoot ||
        (checkoutIdentity ? checkoutIdentity !== board.directoryIdentity : !old) ||
        (old && (old.workspaceIdentity !== board.directoryIdentity ||
          (previewIdentity && old.previewIdentity !== previewIdentity))))
      return retained("The private workspace location changed. Nothing was deleted.");
    if (checkoutIdentity && readdirSync(board.checkout).length)
      return retained("The workspace directory contains files outside Foundry's saved drafts.");
    guard();
    if (!old) store.set(receiptKey, {
      workspaceIdentity: board.directoryIdentity, previewIdentity, deleted: false,
    } satisfies Receipt);
    if (previewIdentity) rmSync(previewRoot, { recursive: true });
    if (checkoutIdentity) rmdirSync(board.checkout);
    store.transaction(() => {
      store.statement("DELETE FROM settings WHERE key GLOB ? OR key GLOB ? OR key = ? OR key GLOB ?")
        .run(discussionPrefix(board.environmentId, board.checkout) + "*", reviewGroupPrefix(board) + "*",
          previewKey(board), previewKey(board) + ":*");
      unarchiveHistory(store, board);
      store.delete(key);
      store.set(receiptKey, { workspaceIdentity: board.directoryIdentity,
        previewIdentity: old?.previewIdentity ?? previewIdentity, deleted: true } satisfies Receipt);
      store.set("act-as-revision", randomUUID());
    });
    return { status: "deleted" as const };
  } catch {
    return retained("Could not finish deleting the private workspace. No project files were removed.");
  }
}
