import { ownerRequestId } from "./request-owner.ts";
import type { ReadStore } from "./store.ts";
import type { WorkerRecord } from "./shared/settings.ts";
import { handoffForRun, handoffVerification, type HandoffReceipt } from "./worker-handoff.ts";
import { checkedTaskContract, type TaskContract } from "./task-contract.ts";
import { acceptedRun } from "./accepted-runs.ts";

/** Eligibility from saved exact-run reports, never independent execution or approval. */
export function taskEvidenceSubjects(
  store: ReadStore,
  workId: string,
  runs?: { threadId: string; runId: string }[],
) {
  const root = ownerRequestId(store, workId);
  const workers = new Map<string, { workId: string; worker: WorkerRecord }>();
  for (const row of store.all("work")) {
    if ((ownerRequestId(store, row.id)) !== root) continue;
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
    const error = handoffCheckError(store, contract.requiredEvidence, handoff, ownerId);
    if (error) throw new Error(error);
  }
}

/** A merged revision can establish code delivery when the contract specifies no individual commands. */
export function handoffCheckError(
  store: ReadStore,
  required: TaskContract["requiredEvidence"],
  handoff: HandoffReceipt,
  ownerId: string,
) {
  const checks = handoff.handoff.checks;
  if (checks.some((check) => check.result === "failed"))
    return "Task evidence contains a failed check; keep the outcome unfinished.";
  if (required.checks === "not-applicable") return null;
  if (!required.commands?.length && !handoff.handoff.unfinished.length) {
    const heads = Object.entries(handoff.reviewHeads ?? {});
    const cards = store.get("pull-request-cards", []);
    if (
      heads.length &&
      heads.every(([id, head]) =>
        cards.some(
          (card) =>
            card.id === id &&
            card.source === "github_live" &&
            !card.error &&
            card.state?.toLowerCase() === "merged" &&
            card.headCommit === head &&
            (card.workId === ownerId ||
              card.workId === handoff.workId ||
              card.associations?.some(
                (link) =>
                  link.workId === ownerId &&
                  link.threadId === handoff.threadId &&
                  link.environmentId === handoff.environmentId,
              )),
        ),
      )
    )
      return null;
  }
  if (!checks.some((check) => check.result === "passed"))
    return "Task evidence needs an executed passing check; empty or all-not-run checks cannot become ready for review or complete without a reasoned contract exemption.";
  const verified = handoffVerification(store, handoff.receiptId);
  if (verified?.phase !== "verified" || verified.runStatus !== "completed")
    return "Task evidence needs independently verified native command results for this handoff. Use tot_reconcile_checks to inspect actual native commands and correct mismatched handoff references through the authorized environment; do not rerun passing checks just to clear this gate.";
  for (const command of required.commands ?? [])
    if (!checks.some((check) => check.command === command && check.result === "passed"))
      return "A required contract check has no successful evidence.";
  return null;
}
