import { freshProjectCommit } from "../backend/packages/shared/src/projectGitSource.ts";
import { realpathSync } from "node:fs";
import { previewCommandAction, type ProjectCommandScript } from "./commands.ts";
import { advancePreview } from "./preview.ts";
import type { Store } from "../src/store.ts";
import { checkProjectSnapshot } from "./checks.ts";
import { preparePublication, publicationStatus } from "./publication.ts";
import { recordGroupCheck, recordGroupPreparation, traceGroup } from "./groups.ts";
import { isManagedTeamRoot, sharedProjectWork, storedBoard, teamSummary } from "./workspace.ts";

/** Authenticate and pin the local decision before asynchronous process or transport work. */
export async function runProjectWork(
  store: Store,
  actor: Parameters<typeof sharedProjectWork>[1],
  args: Record<string, unknown>,
  guard = () => {},
  scripts: readonly ProjectCommandScript[] = [],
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
    const result = await checkProjectSnapshot(store, actor, args);
    if (typeof args.group === "string") {
      const board = teamSummary(
        store,
        actor.environmentId,
        typeof args.workspace === "string" ? args.workspace : actor.checkout,
      )!;
      recordGroupCheck(store, board, args.group, {
        command: String(args.command),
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
  if (args.action === "open" && args.source === undefined && args.sourceCommit === undefined &&
      args.paths === undefined && args.workspace === undefined && args.snapshot === undefined &&
      isManagedTeamRoot(actor.managedRoot, realpathSync(actor.checkout)) &&
      !teamSummary(store, actor.environmentId, actor.checkout)) {
    remoteCommit = await freshProjectCommit(actor.root);
    guard();
  }
  const operation = sharedProjectWork(store, actor, args, remoteCommit);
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
      const now = sharedProjectWork(store, actor, args);
      if (
        !("publication" in now) ||
        now.publication?.kind !== "prepare" ||
        now.publication.preview.version !== plan.preview.version ||
        now.publication.preview.snapshot !== plan.preview.snapshot
      )
        throw new Error("Preview approval changed during preparation.");
    },
    plan.preview.snapshot,
  );
  if (plan.group) {
    const board = teamSummary(
      store,
      actor.environmentId,
      typeof args.workspace === "string" ? args.workspace : actor.checkout,
    )!;
    recordGroupPreparation(store, board, plan.group, { ...receipt, preview: plan.preview });
  }
  return { ...receipt, preview: plan.preview };
}
