import type { ReadStore } from "./store.ts";
import type { WorkerRecord } from "./shared/settings.ts";
import { handoffForRun, handoffVerification } from "./worker-handoff.ts";
import { checkedTaskContract } from "./task-contract.ts";
import { acceptedRun } from "./accepted-runs.ts";

/** Eligibility from saved exact-run reports, never independent execution or approval. */
export function taskEvidenceSubjects(
  store: ReadStore,
  workId: string,
  runs?: { threadId: string; runId: string }[],
) {
  const root = store.get(`work-goal:${workId}`) ?? workId;
  const workers = new Map<string, { workId: string; worker: WorkerRecord }>();
  for (const row of store.all("work")) {
    if ((store.get(`work-goal:${row.id}`) ?? row.id) !== root) continue;
    for (const current of store.get(`workers:${row.id}`, [])) {
      const selected = runs
        ? runs
            .filter((run) => run.threadId === current.threadId)
            .flatMap((run) => {
              const worker = acceptedRun(store, row.id, {
                ...run,
                environmentId: current.environmentId,
              });
              return worker ? [worker] : [];
            })
        : [current];
      for (const worker of selected)
        workers.set(`${worker.environmentId}:${worker.threadId}${runs ? `:${worker.runId}` : ""}`, {
          workId: row.id,
          worker,
        });
    }
  }
  if (!workers.size) throw new Error("Task evidence requires an accepted worker.");
  if (
    runs?.some(
      (run) =>
        ![...workers.values()].some(
          ({ worker }) => worker.threadId === run.threadId && worker.runId === run.runId,
        ),
    )
  )
    throw new Error("Task evidence must belong to exact accepted worker runs.");
  return { root, workers };
}

export function assertTaskEvidence(
  store: ReadStore,
  workId: string,
  runs?: { threadId: string; runId: string }[],
) {
  const { root, workers } = taskEvidenceSubjects(store, workId, runs);
  for (const { workId: ownerId, worker } of workers.values()) {
    if (store.get(`stop:${ownerId}`) || (worker.runId && store.get(`stopped-run:${worker.runId}`)))
      throw new Error("Task evidence cannot lift an accepted owner's stop.");
    const receipt = worker.routingReceipt?.startsWith("native-mcp:")
      ? store.get(worker.routingReceipt as `native-mcp:${string}`)
      : worker.routingReceipt?.startsWith("project-route:")
        ? store.get(worker.routingReceipt as `project-route:${string}`)
        : null;
    if (
      !worker.runId ||
      !worker.environmentId ||
      !receipt?.contract ||
      receipt.phase !== "accepted" ||
      receipt.environmentId !== worker.environmentId ||
      receipt.projectId !== worker.projectId ||
      receipt.accepted?.threadId !== worker.threadId
    )
      throw new Error(
        "Task evidence needs the accepted worker's saved task contract; prepare and route its exact unfinished scope first.",
      );
    const contract = checkedTaskContract(receipt.contract, {
      workId: receipt.contract.workId,
      projectId: worker.projectId!,
      workspaceRoot: receipt.contract.workspaceRoot,
    });
    const ref = {
      environmentId: worker.environmentId,
      threadId: worker.threadId,
      runId: worker.runId,
    };
    const handoff =
      handoffForRun(store, { ...ref, workId: root }) ??
      handoffForRun(store, { ...ref, workId: ownerId });
    if (!handoff && contract.requiredEvidence.checks === "not-applicable") continue;
    if (!handoff)
      throw new Error(
        "Task evidence requires a saved handoff for every exact accepted worker run.",
      );
    const checks = handoff.handoff.checks;
    if (checks.some((check) => check.result === "failed"))
      throw new Error("Task evidence contains a failed check; keep the outcome unfinished.");
    if (
      contract.requiredEvidence.checks === "required" &&
      !checks.some((check) => check.result === "passed")
    )
      throw new Error(
        "Task evidence needs an executed passing check; empty or all-not-run checks cannot become ready for review or complete without a reasoned contract exemption.",
      );
    if (contract.requiredEvidence.checks === "required") {
      const verified = handoffVerification(store, handoff.receiptId);
      if (verified?.phase !== "verified" || verified.runStatus !== "completed")
        throw new Error(
          "Task evidence needs independently verified native command results for this handoff. Use tot_reconcile_checks to inspect actual native commands and correct mismatched handoff references through the authorized environment; do not rerun passing checks just to clear this gate.",
        );
      for (const command of contract.requiredEvidence.commands ?? [])
        if (!checks.some((check) => check.command === command && check.result === "passed"))
          throw new Error("A required contract check has no successful evidence.");
    }
  }
}
