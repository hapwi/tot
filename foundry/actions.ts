import { resetBaseKey } from "./snapshots.ts";
import { localMain, freshProjectCommit, remoteBase } from "../backend/packages/shared/src/projectGitSource.ts";
import { realpathSync } from "node:fs";
import { previewCommandAction, type ProjectCommandScript } from "./commands.ts";
import { advancePreview } from "./preview.ts";
import type { Store } from "../src/store.ts";
import { checkProjectSnapshot } from "./checks.ts";
import { preparePublication, preparedTreeIsCurrent, publicationStatus, type TrustedHostPublicationRequest } from "./publication.ts";
import { groupRecord, reconcileGroup, recordGroupCheck, recordGroupPreparation, traceGroup } from "./groups.ts";
import { isManagedTeamRoot, PublicationPreviewRequired, sharedProjectWork, storedBoard, teamSummary } from "./workspace.ts";

type HostPublicationAuthority = {
  request: TrustedHostPublicationRequest;
  assertCurrent: () => void;
};

/** Authenticate and pin the local decision before asynchronous process or transport work. */
export async function runProjectWork(
  store: Store,
  actor: Parameters<typeof sharedProjectWork>[1],
  args: Record<string, unknown>,
  guard = () => {},
  scripts: readonly ProjectCommandScript[] = [],
  refreshPublicationSession?: (trustedRequest?: TrustedHostPublicationRequest) => Promise<void>,
  resolvePublicationAuthority?: () => Promise<HostPublicationAuthority | null>,
) {
  if (["commands", "run-command", "stop-command"].includes(String(args.action))) {
    sharedProjectWork(store, actor, { action: "preview-status" });
    const board = storedBoard(store, actor.environmentId, actor.checkout);
    if (board.owner !== actor.threadId)
      throw new Error("Only the workspace owner manages project commands.");
    guard();
    return previewCommandAction(store, board, actor.root, scripts, args);
  }
  if (args.action === "check") {
    guard();
    const group = typeof args.group === "string" ? args.group : null;
    const board = group !== null && teamSummary(
      store,
      actor.environmentId,
      typeof args.workspace === "string" ? args.workspace : actor.checkout,
    );
    const result = await checkProjectSnapshot(store, actor, args);
    await refreshPublicationSession?.();
    guard();
    if (group !== null && board) {
      recordGroupCheck(store, board, group, {
        snapshot: result.snapshot,
        command: result.command,
        runId: actor.runId,
        at: new Date().toISOString(),
        passed: result.passed,
        exitCode: result.exitCode,
        output: (result.stdout + "\n" + result.stderr).trim().slice(-4096),
      });
    }
    return result;
  }
  let remoteCommit: string | null = null;
  let reset: string | null = null;
  const baseKey = resetBaseKey(actor.environmentId, actor.projectId);
  if (args.action === "open" && (args.source === undefined || args.source === "remote-default") && args.sourceCommit === undefined &&
      args.paths === undefined && args.workspace === undefined && args.snapshot === undefined &&
      isManagedTeamRoot(actor.managedRoot, realpathSync(actor.checkout)) &&
      !teamSummary(store, actor.environmentId, actor.checkout)) {
    reset = args.source === undefined ? store.get<string>(baseKey) : null;
    remoteCommit = reset
      ? await localMain(actor.root) : args.source === "remote-default" ? await freshProjectCommit(actor.root) : null;
    if (args.source === "remote-default" && !remoteCommit) throw new Error("No remote default branch is available.");
    guard();
  }
  let trusted: HostPublicationAuthority | null = null;
  let operation: ReturnType<typeof sharedProjectWork>;
  if (actor.reviewBot && args.action === "prepare-publication") {
    trusted = await resolvePublicationAuthority?.() ?? null;
    guard();
    trusted?.assertCurrent();
  }
  try {
    operation = sharedProjectWork(store, actor, args, remoteCommit, trusted?.request);
  } catch (error) {
    if (!(error instanceof PublicationPreviewRequired) || !resolvePublicationAuthority) throw error;
    trusted = await resolvePublicationAuthority();
    guard();
    if (!trusted) throw error;
    trusted.assertCurrent();
    operation = sharedProjectWork(store, actor, args, remoteCommit, trusted.request);
  }
  if (reset && store.get(baseKey) === reset) store.delete(baseKey);
  if (["handoff", "import-handoff", "integrate", "status"].includes(String(args.action))) {
    guard();
    advancePreview(
      store,
      () => storedBoard(store, actor.environmentId, actor.checkout),
      actor.root,
    );
  }
  if ("trace" in operation && operation.trace)
    return traceGroup(store, operation.trace.board, operation.trace.id);
  if (!("publication" in operation) || !operation.publication) return operation;
  const plan = operation.publication;
  if (plan.kind === "status") return publicationStatus(plan.root);
  if (plan.kind === "reconcile") {
    const target = await remoteBase(plan.root);
    if (target.token !== plan.token || await freshProjectCommit(plan.root) !== target.commit ||
        (await remoteBase(plan.root)).token !== plan.token)
      throw new Error("The publication base changed. Read publication-status and reconcile again.");
    await refreshPublicationSession?.();
    guard();
    const now = sharedProjectWork(store, actor, args);
    if (!("publication" in now) || now.publication?.kind !== "reconcile" ||
        now.publication.group !== plan.group || now.publication.snapshot !== plan.snapshot)
      throw new Error("The review changed during reconciliation.");
    return reconcileGroup(store, now.publication.board, now.publication.source, plan.group, plan.root,
      { commit: target.commit, token: target.token }, actor.runId, args.resolutions, args.path, actor.threadId);
  }
  if (plan.authorization.kind === "preview-approval") trusted = null;
  guard();
  if (actor.reviewBot && plan.group && plan.groupCheckout) {
    const board = storedBoard(store, actor.environmentId, plan.groupCheckout);
    const previous = groupRecord(store, board, plan.group, true).preparations.findLast((prep) =>
      prep.snapshot === plan.head && prep.authorization?.token === plan.token);
    if (previous && await preparedTreeIsCurrent(plan.workspace, previous)) {
      guard();
      trusted?.assertCurrent();
      return { ...previous, authorization: plan.authorization };
    }
  }
  const receipt = await preparePublication(
    store,
    plan.root,
    plan.workspace,
    plan.base,
    plan.head,
    plan.token,
    plan.paths ?? undefined,
    () => {
      guard();
      trusted?.assertCurrent();
      const now = sharedProjectWork(store, actor, args, null, trusted?.request);
      if (
        !("publication" in now) ||
        now.publication?.kind !== "prepare" ||
        JSON.stringify(now.publication) !== JSON.stringify(plan)
      )
        throw new Error("Publication review or check evidence changed during preparation.");
    },
    plan.preview?.snapshot,
    plan.inherited,
    async () => {
      if (plan.authorization.kind === "trusted-host-request") {
        const current = await resolvePublicationAuthority?.();
        if (!current || JSON.stringify(current.request) !== JSON.stringify(trusted?.request))
          throw new Error("The host publication authorization changed during preparation.");
      }
      await refreshPublicationSession?.(
        plan.authorization.kind === "trusted-host-request" ? plan.authorization : undefined,
      );
    },
  );
  const preparation = {
    ...receipt,
    authorization: plan.authorization,
    ...(plan.preview && { preview: plan.preview }),
  };
  if (plan.group && plan.groupCheckout) {
    const board = teamSummary(store, actor.environmentId, plan.groupCheckout)!;
    recordGroupPreparation(store, board, plan.group, preparation);
  }
  return preparation;
}
