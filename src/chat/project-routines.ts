import type { Store } from "../store.ts";
import type { RoutineProjectTarget, RoutineRun } from "../routines.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { isRecord } from "../shared/json.ts";

export type ProjectRoutineScope = {
  occurrenceId: string;
  routineId: string;
  target: RoutineProjectTarget;
};
const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"];

/** Resolve only host-recorded occurrence ownership, including its accepted result-control turn. */
export function projectRoutineScope(store: Store, sourceWorkId: string) {
  const assignment = store.get(`work-source:${sourceWorkId}`)?.assignmentWorkId;
  return (
    store.get<ProjectRoutineScope>(`project-routine:${sourceWorkId}`) ??
    (assignment ? store.get<ProjectRoutineScope>(`project-routine:${assignment}`) : null)
  );
}

export function assertProjectRoutineTarget(
  store: Store,
  sourceWorkId: string,
  target: {
    projectId: string;
    environmentId: string;
    workspaceRoot?: string;
    runtimeMode?: string;
    interactionMode?: string;
    owned: boolean;
  },
) {
  const scope = projectRoutineScope(store, sourceWorkId);
  if (!scope) return;
  if (
    store.get(`stop:${scope.occurrenceId}`) ||
    !target.owned ||
    target.projectId !== scope.target.projectId ||
    target.environmentId !== scope.target.environmentId ||
    (target.workspaceRoot !== undefined && target.workspaceRoot !== scope.target.workspaceRoot)
  )
    throw new Error(
      "This scheduled occurrence can use only its exact unstopped local Tot-owned project and folder.",
    );
  if (
    target.runtimeMode !== undefined &&
    (!modes.includes(target.runtimeMode) ||
      !modes.includes(scope.target.runtimeMode) ||
      modes.indexOf(target.runtimeMode) > modes.indexOf(scope.target.runtimeMode))
  )
    throw new Error("The project routine worker exceeds its saved runtime ceiling.");
  if (
    scope.target.interactionMode === "plan" &&
    target.interactionMode !== undefined &&
    target.interactionMode !== "plan"
  )
    throw new Error("The project routine must preserve its saved Plan mode.");
}

export function projectRoutineInspection(
  chat: T3ChatCoordinator,
  run: RoutineRun,
): Pick<RoutineRun, "status" | "error" | "outcome"> | null {
  if (!run.projectId) return null;
  const preflight = chat.store.get<string>(`project-routine-error:${run.id}`);
  if (chat.store.get(`stop:${run.id}`))
    return { status: "cancelled", error: "This occurrence was stopped." };
  const workers = chat.store.get(`workers:${run.id}`, []).filter((worker) => {
    const receipt = worker.routingReceipt?.startsWith("native-mcp:")
      ? chat.store.get(worker.routingReceipt as `native-mcp:${string}`)
      : null;
    return (
      receipt?.phase === "accepted" &&
      receipt.assignmentWorkId === run.id &&
      receipt.native &&
      receipt.accepted?.threadId === worker.threadId &&
      receipt.environmentId === run.projectTarget?.environmentId &&
      worker.environmentId === run.projectTarget?.environmentId &&
      receipt.projectId === run.projectId &&
      receipt.contract?.projectId === run.projectId &&
      receipt.contract?.workspaceRoot === run.projectTarget?.workspaceRoot &&
      worker.projectId === run.projectId
    );
  });
  if (!workers.length) {
    const uncertain = chat.store.db
      .prepare(
        "SELECT 1 FROM settings WHERE key GLOB 'native-mcp:*' AND json_extract(value,'$.assignmentWorkId')=? AND json_extract(value,'$.phase')='uncertain' LIMIT 1",
      )
      .get(run.id);
    if (uncertain)
      return {
        status: "unconfirmed",
        error:
          "Project worker acceptance is being reconciled from its exact dispatch receipt; this occurrence will not launch again.",
      };
    const intake = chat.work(run.id);
    if (
      intake &&
      ["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(intake.status)
    )
      return {
        status: "failed",
        error:
          "Tot ended this occurrence without an accepted project worker. Inspect its chat response; no replacement worker was launched.",
      };
    return preflight ? { status: "pending", error: preflight } : null;
  }
  if (
    workers.some(
      (worker) =>
        !["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(worker.status),
    )
  )
    return { status: "running", error: null };
  // Worker completion is not chat delivery. Use the same exact terminal report/fact as Tot's activity.
  const worker = workers.at(-1)!;
  const row = chat.store.db
    .prepare(
      "SELECT value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.event.workId')=? AND json_extract(value,'$.event.environmentId')=? AND json_extract(value,'$.event.threadId')=? AND json_extract(value,'$.event.runId')=? AND json_extract(value,'$.event.update.kind') IN ('completed','failed','cancelled','interrupted','rolled_back') AND json_extract(value,'$.fact.phase')='visible' ORDER BY rowid DESC LIMIT 1",
    )
    .get(run.id, worker.environmentId ?? "", worker.threadId, worker.runId ?? "");
  const report: unknown = row && JSON.parse(String(row.value));
  if (!isRecord(report) || !isRecord(report.fact) || typeof report.fact.messageId !== "string")
    return {
      status: "unconfirmed",
      error: "The project worker finished; its exact result is awaiting delivery to Tot chat.",
    };
  const text =
    typeof report.summary === "string"
      ? report.summary
      : typeof report.text === "string"
        ? report.text
        : "Project worker result delivered to Tot chat.";
  const failed =
    worker.status !== "completed" ||
    ["failed", "blocked", "needs-input"].includes(String(report.status));
  return {
    status: failed ? "failed" : "succeeded",
    error: failed ? `The project worker reported ${report.status ?? worker.status}.` : null,
    outcome: { text, runId: worker.runId!, messageId: report.fact.messageId, delivered: true },
  };
}
