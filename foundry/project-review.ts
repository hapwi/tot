import type { Store } from "../src/store.ts";
import { projectGit } from "../backend/packages/shared/src/projectGitSource.ts";
import { auditWorkspaces } from "./audit.ts";
import { localCheckpointStatus } from "./local-checkpoints.ts";
import { alreadyDiscarded, discardTarget, discardWorkspace, type DiscardAuthority, type DiscardTarget } from "./discard.ts";
import { archiveHistory, historyArchive, unarchiveHistory } from "./archive-record.ts";
import { reclaimDerivedCopies } from "./derived-copies.ts";
import { previewServices } from "./processes.ts";
import { runProjectWork } from "./actions.ts";
import { checkedGroup, groupRecord, listGroups, recordGroupPullRequest } from "./groups.ts";
import { previewBoards, previewQueue, previewStatus } from "./preview.ts";
import { publicationStatus, type PreparedPublication, type TrustedHostPublicationRequest } from "./publication.ts";
import { openPreparedPullRequest } from "./pull-request.ts";
import { isManagedTeamRoot, projectTeamTitle, storedBoard, type Board } from "./workspace.ts";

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

const commitId = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const hasSavedDraft = (assignment: Board["assignments"][number]) =>
  assignment.files.some((file) => file.upload || file.versions.length || file.previous?.length);
const emptyWorkspace = (board: Board) =>
  !board.forkedFrom && !board.exportBase && board.head === board.initialSnapshot &&
  board.assignments.every((assignment) => assignment.status === "withdrawn" && !hasSavedDraft(assignment));

async function verifiedSourceBases(root: string, boards: readonly Board[], main: string | undefined) {
  if (!main || !commitId.test(main)) return new Set<string>();
  const commits = [...new Set(boards.map((board) => board.source?.commit).filter(
    (commit): commit is string => !!commit && commitId.test(commit),
  ))];
  const results = await Promise.all(commits.map(async (commit) => {
    try {
      await projectGit(root, ["--no-replace-objects", "merge-base", "--is-ancestor", commit, main], "");
      return commit;
    } catch {
      return null;
    }
  }));
  return new Set(results.filter((commit): commit is string => commit !== null));
}

type DiscardEntry = { snapshot: string; board?: DiscardTarget; title?: string };
type KeptDraft = { snapshot: string; owner?: string; title?: string; status: "retained"; reason: string };
type DiscardSummary = {
  scope: "all";
  checked: number;
  deleted: number;
  retained: number;
  retentionReasons: { reason: string; count: number }[];
  results: KeptDraft[];
  omittedDetails: number;
};
type DiscardBatch = { targets: DiscardEntry[]; result?: DiscardSummary };

/** The bot acts on an exact saved group, not as its worker or as a new workspace owner. */
export async function projectReview(
  store: Store,
  actor: ReviewActor,
  args: Record<string, unknown>,
  assertCurrent: (originId?: string) => void,
  refresh?: () => Promise<void>,
  resolveShipment?: () => Promise<{ request: TrustedHostPublicationRequest; assertCurrent: () => void } | null>,
  workspaceRetention?: (selectedOwner?: string, paused?: "include" | "only") => Promise<(board: Pick<Board, "owner" | "checkout">) => string | null>,
  resolveDiscard?: (projectWide: boolean) => Promise<DiscardAuthority | null>,
  currentWorkers?: () => Promise<readonly string[]>,
  onDiscard?: (board: DiscardTarget) => void,
) {
  assertCurrent();
  const { action, group, owner, snapshot } = args;
  const allDrafts = action === "discard" && args.scope === "all";
  if (args.scope !== undefined && (!allDrafts || Object.keys(args).some((key) => key !== "scope" && key !== "action")))
    throw new Error("Project-wide discard uses only action: discard and scope: all.");
  if (!actor.botThreads.includes(actor.threadId) ||
      (owner !== undefined && typeof owner !== "string") ||
      (group !== undefined && typeof group !== "string"))
    throw new Error("Choose an exact review from this project's Foundry workspace.");
  const historyAction = action === "archive" || action === "unarchive" || action === "discard";
  const projectBoards = previewBoards(store, actor.environmentId, actor.projectId, [...actor.botThreads],
    action === "audit" || historyAction)
    .filter((board) => isManagedTeamRoot(actor.managedRoot, board.checkout));
  const boards = projectBoards.filter((board) => owner === undefined || owner === board.owner);
  if (action === "audit") {
    const audit = await auditWorkspaces(store, actor.root, boards, args, assertCurrent);
    const local = localCheckpointStatus(store, actor.environmentId, actor.projectId);
    return local ? { ...audit, localCheckpoint: local } : audit;
  }
  if (historyAction) {
    const ids = allDrafts ? [] : args.snapshots ?? (typeof snapshot === "string" ? [snapshot] : []);
    if (!Array.isArray(ids) || (action !== "discard" && !ids.length) || ids.length > 12 ||
        ids.some((id) => typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)))
      throw new Error("Choose up to 12 exact workspace head snapshots from audit.");
    if (action === "discard") {
      const authority = await resolveDiscard?.(allDrafts);
      // An authenticated project inventory with zero targets needs no deletion permission.
      // Authorized replays still take the receipt path below to return the original counts.
      if (!authority && allDrafts && projectBoards.length === 0) {
        assertCurrent();
        return { scope: "all", checked: 0, deleted: 0, retained: 0, retentionReasons: [],
          results: [], omittedDetails: 0 } satisfies DiscardSummary;
      }
      if (!authority)
        throw new Error("Deleting saved work needs an explicit chat instruction naming the Foundry workspace or all Foundry work in this project." +
          (allDrafts ? " Ask the user to confirm deleting all Foundry work in this project. A direct reply such as \"delete it all\" authorizes this cleanup." : ""));
      if (!workspaceRetention)
        throw new Error("Tot could not verify which workspaces are still in use. No workspaces were deleted by this call.");
      if ("paused" in authority.intent && authority.intent.paused === "only" && !allDrafts)
        throw new Error("Use the project inventory to match only the paused work.");
      const contextual = "currentWorker" in authority.intent;
      if (!contextual && !allDrafts && !ids.length)
        throw new Error("Choose an exact workspace head snapshot from audit.");
      if (contextual && (allDrafts || ids.length > 1))
        throw new Error("Discard the current worker’s workspace with action: discard and no scope.");
      const contextKey = `foundry-discard-current:${authority.requestKey}`;
      let context = contextual ? store.get<{ targets: DiscardEntry[] }>(contextKey) : null;
      if (contextual && !context) {
        if (!currentWorkers) throw new Error("The current worker roster is unavailable.");
        const workers = await currentWorkers();
        assertCurrent();
        authority.assertCurrent();
        if (workers.length > 1 || (!workers.length && projectBoards.length))
          throw new Error("The current worker is ambiguous. Ask which workspace to discard by name.");
        const owned = projectBoards.filter((board) => board.owner === workers[0]);
        if (owned.length > 1) throw new Error("This worker has several workspaces. Ask which one to discard by name.");
        context = store.get<{ targets: DiscardEntry[] }>(contextKey) ?? { targets: owned.map((b) =>
          ({ snapshot: b.head, board: discardTarget(b), title: projectTeamTitle(b) })) };
        store.set(contextKey, context);
      }
      const selected = context?.targets[0];
      if (context && ((owner !== undefined && owner !== selected?.board?.owner) ||
          (ids.length && ids[0] !== selected?.snapshot)))
        throw new Error("The supplied workspace does not match the current worker’s saved snapshot.");
      if (context && !selected) return { results: [] };
      const selection = "selection" in authority.intent ? authority.intent.selection.toLowerCase() : null;
      if (allDrafts && selection !== null)
        throw new Error("This request names one Foundry workspace, not all workspaces in the project.");
      const matches = selection === null ? projectBoards : projectBoards.filter((board) =>
        board.head === selection || projectTeamTitle(board).toLowerCase() === selection);
      if (selection !== null && (matches.length !== 1 || ids.length !== 1 || ids[0] !== matches[0]!.head))
        throw new Error("The requested deletion must match one workspace named in the original chat instruction.");
      const key = allDrafts ? `foundry-discard-batch:${authority.requestKey}` : null;
      const savedBatch = () => key ? store.get<DiscardBatch>(key) : null;
      const previous = savedBatch()?.result;
      if (previous) return previous;
      const scanUsage = async () => {
        const retention = await workspaceRetention(selected?.board?.owner ?? (selection !== null ? matches[0]?.owner : undefined),
          allDrafts && "all" in authority.intent ? authority.intent.paused ?? "include" : undefined);
        await refresh?.();
        assertCurrent();
        authority.assertCurrent();
        return retention;
      };
      let nativeRetention = await scanUsage();
      // Freeze the host's exact inventory before deleting anything. A retry cannot sweep
      // workspaces that arrived later, and a lost tool reply cannot turn success into "nothing".
      const describe = (board: Board): DiscardEntry => ({
        snapshot: board.head, board: discardTarget(board), title: projectTeamTitle(board),
      });
      let batch = savedBatch();
      if (batch?.result) return batch.result;
      if (key && !batch) {
        batch = { targets: matches.map(describe) };
        store.set(key, batch);
      }
      const targets = context?.targets ?? batch?.targets ?? [...new Set<string>(ids)].map((id): DiscardEntry => {
        const candidates = boards.filter((board) => board.head === id && matches.includes(board));
        return candidates.length === 1 ? describe(candidates[0]!) : { snapshot: id };
      });
      const applyTarget = ({ snapshot, board, title }: DiscardEntry) => {
        const target = board ? { snapshot, owner: board.owner, title } : { snapshot };
        const retained = (reason: string): KeptDraft => ({ ...target, status: "retained", reason });
        if (!board) return retained("Choose one exact workspace owner and its current saved snapshot.");
        assertCurrent();
        authority.assertCurrent();
        if (alreadyDiscarded(store, board)) return { ...target, status: "deleted" as const };
        try { assertCurrent(board.originId); } catch {
          return retained("This workspace is stopped, held or no longer available.");
        }
        const reason = nativeRetention(board);
        if (reason) return retained(reason);
        const outcome = discardWorkspace(store, board, actor.root, actor.managedRoot, () => {
          assertCurrent(board.originId);
          authority.assertCurrent();
        });
        if (outcome.status === "deleted") onDiscard?.(board);
        return { ...target, ...outcome };
      };
      const results: ReturnType<typeof applyTarget>[] = [];
      for (const [index, target] of targets.entries()) {
        // Refresh native usage between small groups. A large history does not hold the main
        // conversation until the entire scan finishes or reuse one aging live-worker view.
        if (allDrafts && index > 0 && index % 12 === 0) {
          nativeRetention = await scanUsage();
          const current = savedBatch()?.result;
          if (current) return current;
        }
        results.push(applyTarget(target));
      }
      if (!allDrafts) return { results };
      const deleted = results.filter((item) => item.status === "deleted").length;
      const reasons = new Map<string, number>();
      for (const item of results)
        if (item.status === "retained") reasons.set(item.reason, (reasons.get(item.reason) ?? 0) + 1);
      const retained = results.length - deleted;
      const result: DiscardSummary = {
        scope: "all", checked: results.length, deleted, retained,
        retentionReasons: [...reasons].map(([reason, count]) => ({ reason, count })),
        results: results.filter((item): item is KeptDraft => item.status === "retained").slice(0, 24),
        omittedDetails: Math.max(0, retained - 24),
      };
      if (key) store.set(key, { targets: [], result } satisfies DiscardBatch);
      return result;
    }
    // Unarchive is always reversible, even if the remote or original owner is no longer available.
    if (action === "unarchive") {
      const restored = boards.filter((board) => ids.includes(board.head) && historyArchive(store, board));
      assertCurrent();
      store.transaction(() => {
        for (const board of restored) unarchiveHistory(store, board);
      });
      return { restored: restored.map((board) => ({ owner: board.owner, snapshot: board.head, title: projectTeamTitle(board) })) };
    }
    if (!workspaceRetention) throw new Error("The host could not verify which workspaces are still in use.");
    const checked = await auditWorkspaces(store, actor.root, boards, { snapshots: ids }, assertCurrent);
    const sourceBases = await verifiedSourceBases(actor.root, boards.filter((board) => ids.includes(board.head)),
      checked.defaultBranch?.compared ? checked.defaultBranch.commit : undefined);
    const nativeRetention = await workspaceRetention();
    assertCurrent();
    const archived = store.transaction(() => ({
      results: [...new Set<string>(ids)].map((id) => {
        const matches = boards.filter((board) => board.head === id);
        const prior = matches.length === 1 ? matches[0] : undefined;
        const retained = (reason: string) => ({ snapshot: id, status: "retained", reason });
        if (!prior) return retained("Choose one exact workspace owner and its current saved snapshot.");
        const board = storedBoard(store, prior.environmentId, prior.checkout);
        if (board.owner !== prior.owner || board.originId !== prior.originId ||
            board.revision !== prior.revision || board.head !== prior.head)
          return retained("The workspace changed during verification.");
        if (historyArchive(store, board)) return { snapshot: id, status: "archived", owner: board.owner };
        try { assertCurrent(board.originId); } catch {
          return retained("This workspace is stopped, held or no longer available.");
        }
        const p = previewStatus(store, board);
        const nativeReason = nativeRetention(board);
        if (nativeReason) return retained(nativeReason);
        if (p?.pending) return retained("The preview has an interrupted update.");
        if (p && previewServices(p.path).some((service) => service.state !== "stopped"))
          return retained("A preview service is still running.");
        if (Object.keys(previewQueue(store, board)).length)
          return retained("The preview is still waiting for a handoff.");
        if (board.assignments.some((assignment) => assignment.status !== "integrated" && assignment.status !== "withdrawn"))
          return retained("An assignment still has unintegrated work.");
        if (board.assignments.some((assignment) => assignment.status === "withdrawn" && hasSavedDraft(assignment)))
          return retained("A withdrawn assignment still has a saved draft.");
        if (!board.completed && (!emptyWorkspace(board) || p))
          return retained("The workspace is still open and has recorded work or a preview.");
        // The snapshot comparison is relative to the imported base. Zero deltas do not prove
        // that an import of local or unpublished source is already on the default branch.
        if (!board.source?.commit || !sourceBases.has(board.source.commit))
          return retained("The workspace started from source that is not verified on the default branch.");
        const proof = checked.workspaces.find((item) => item.owner === board.owner && item.kind === "workspace");
        const counts = proof?.defaultBranch;
        if (!counts || !checked.defaultBranch?.compared || counts.notCompared || counts.diverged || counts.notIncluded)
          return retained("The saved changes are not all verified on the default branch.");
        archiveHistory(store, board, checked.defaultBranch.commit);
        return { snapshot: id, status: "archived", owner: board.owner };
      }),
    }));
    // Review copies of archived work are reproducible from its snapshots. Reclaim only exact
    // copies, and only while the workspace is still archived, available and idle.
    return { results: archived.results.map((item) => {
      if (item.status !== "archived" || !("owner" in item)) return item;
      const prior = boards.find((board) => board.owner === item.owner && board.head === item.snapshot);
      if (!prior) return item;
      const board = storedBoard(store, prior.environmentId, prior.checkout);
      try { assertCurrent(board.originId); } catch { return item; }
      const p = previewStatus(store, board);
      if (board.head !== item.snapshot || !historyArchive(store, board) || nativeRetention(board) ||
          (p && previewServices(p.path).some((service) => service.state !== "stopped")))
        return item;
      const { removed, bytes, kept } = reclaimDerivedCopies(store, board);
      return removed || kept.length ? { ...item, reclaimed: { copies: removed, bytes, kept: kept.length } } : item;
    }) };
  }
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
