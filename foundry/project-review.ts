import type { Store } from "../src/store.ts";
import { runProjectWork } from "./actions.ts";
import { checkedGroup, groupRecord, listGroups, recordGroupPullRequest } from "./groups.ts";
import { previewBoards, previewStatus } from "./preview.ts";
import { publicationStatus, type PreparedPublication, type TrustedHostPublicationRequest } from "./publication.ts";
import { openPreparedPullRequest } from "./pull-request.ts";
import { isManagedTeamRoot, projectTeamTitle, storedBoard } from "./workspace.ts";

type ReviewActor = {
  environmentId: string;
  projectId: string;
  threadId: string;
  runId: string;
  root: string;
  managedRoot: string;
  botThreads: readonly string[];
};
const actions = new Map([
  ["reconcile", "reconcile-publication"], ["check", "check"],
  ["preview", "update-preview"], ["prepare", "prepare-publication"], ["open-pr", "prepare-publication"],
]);

/** The bot acts on an exact saved group, not as its worker or as a new workspace owner. */
export async function projectReview(
  store: Store,
  actor: ReviewActor,
  args: Record<string, unknown>,
  assertCurrent: (originId?: string) => void,
  refresh?: () => Promise<void>,
  resolveShipment?: () => Promise<{ request: TrustedHostPublicationRequest; assertCurrent: () => void } | null>,
) {
  assertCurrent();
  const { action, group, owner, snapshot } = args;
  if (!actor.botThreads.includes(actor.threadId) ||
      (owner !== undefined && typeof owner !== "string") ||
      (group !== undefined && typeof group !== "string"))
    throw new Error("Choose an exact review from this project's Foundry workspace.");
  const boards = previewBoards(store, actor.environmentId, actor.projectId, [...actor.botThreads])
    .filter((board) => isManagedTeamRoot(actor.managedRoot, board.checkout) &&
      (owner === undefined || owner === board.owner));
  const candidates = boards.flatMap((board) => listGroups(store, board).reverse()
    .filter((item) => (group === undefined || item.id === group) &&
      (board.completed?.outcome === "reviewed" || item.reconciledFrom))
    .map((item) => ({ board, item })));
  if (action === "list")
    return {
      reviews: candidates.slice(0, 24).map(({ board, item }) => {
        const p = previewStatus(store, board);
        const selection = p?.current?.groups.includes(item.id) ? p.current : undefined;
        return {
          owner: board.owner,
          title: projectTeamTitle(board),
          group: item.id,
          snapshot: item.snapshot,
          checks: item.checks,
          reconciledFrom: item.reconciledFrom?.group,
          preview: selection?.snapshot,
          approved: !!selection && p?.approved?.snapshot === selection.snapshot,
          pullRequests: item.pullRequests,
        };
      }),
      more: candidates.length > 24,
    };
  const operation = typeof action === "string" && actions.get(action);
  if (!operation || typeof group !== "string" || typeof owner !== "string" ||
      typeof snapshot !== "string" || candidates.length !== 1)
    throw new Error("Use list, then supply the exact workspace owner, review group and snapshot.");
  const { board, item } = candidates[0]!;
  const guard = () => {
    assertCurrent(board.originId);
    const live = storedBoard(store, board.environmentId, board.checkout);
    if (live.revision !== board.revision ||
        groupRecord(store, live, group, true).snapshot !== snapshot)
      throw new Error("This review changed. Read list and choose the current snapshot.");
  };
  guard();
  const shipment = action === "open-pr" ? await resolveShipment?.() : null;
  if (action === "open-pr" && !shipment)
    throw new Error("Opening a pull request needs the user's instruction in chat. No Workspace approval is needed.");
  const title = typeof args.title === "string" ? args.title.trim() : "";
  const body = typeof args.body === "string" ? args.body : "";
  if (action === "open-pr" && (!title || title.length > 150 || /[\r\n\x00]/.test(title) ||
      body.length > 12000 || body.includes("\0")))
    throw new Error("Supply a short pull request title and an optional concise description.");
  const workerArgs: Record<string, unknown> = {
    action: operation, group, snapshot, revision: board.revision,
  };
  if (action === "reconcile" || operation === "prepare-publication") {
    const remote = await publicationStatus(actor.root);
    guard();
    if (action === "reconcile" && args.resolutions !== undefined && args.baseCommit !== remote.commit)
      throw new Error("The remote base changed. Reconcile again before resolving its conflicts.");
    if (action === "reconcile" && args.resolutions === undefined &&
        item.reconciledFrom?.token === remote.token)
      return { owner, status: "reconciled" as const, group, snapshot, baseCommit: remote.commit };
    workerArgs.token = remote.token;
  }
  if (action === "reconcile") {
    workerArgs.path = args.path;
    workerArgs.resolutions = args.resolutions;
  } else if (action === "check") {
    workerArgs.command = args.command;
  } else if (action === "preview") {
    const p = previewStatus(store, board);
    if (!item.reconciledFrom)
      throw new Error("Choose the reconciled review. The existing approval was not changed.");
    if (p?.pending?.groups.includes(group) && p.pending.snapshot === snapshot)
      workerArgs.action = "recover-preview";
    else if (!p?.pending && p?.current?.groups.includes(group) && p.current.snapshot === snapshot)
      return { owner, group, snapshot, approved: p.approved?.snapshot === snapshot };
    workerArgs.previewVersion = p?.version ?? 0;
  }
  const result = await runProjectWork(store, {
    ...actor, originId: board.originId, checkout: board.checkout, parentId: null,
    reviewBot: board.projectBot,
  }, workerArgs, guard, [], async () => {
    await refresh?.();
    guard();
  }, resolveShipment);
  guard();
  if (shipment && action === "open-pr") {
    const prep = result as PreparedPublication;
    if (prep.authorization?.kind !== "trusted-host-request" ||
        prep.authorization.route !== "project-bot" ||
        prep.authorization.requestDigest !== shipment.request.requestDigest)
      throw new Error("Run passing checks on this exact snapshot before opening its pull request.");
    const verifyShipment = async () => {
      await refresh?.();
      guard();
      const current = await resolveShipment?.();
      if (!current || current.request.requestDigest !== shipment.request.requestDigest ||
          checkedGroup(store, storedBoard(store, board.environmentId, board.checkout), group).checkBasis !==
            prep.authorization?.checkBasis)
        throw new Error("The release instruction or passing check evidence changed.");
      shipment.assertCurrent();
      current.assertCurrent();
    };
    const pull = await openPreparedPullRequest(actor.root, board.checkout, prep, title, body,
      shipment.request.privateOnly === true, verifyShipment);
    recordGroupPullRequest(store, board, group, { ...pull, authorization: prep.authorization });
    return { owner, group, snapshot, pullRequest: pull };
  }
  if (action === "reconcile") return { owner, ...result };
  if (action === "preview") return { owner, group, snapshot, approved: false };
  if (action === "check" && "stdout" in result && "stderr" in result) {
    return { owner, group, ...result, stdout: result.stdout?.slice(-5000), stderr: result.stderr?.slice(-5000) };
  }
  return result;
}
