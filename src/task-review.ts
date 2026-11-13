import type { ReadStore } from "./store.ts";
import type { WorkerRecord } from "./shared/settings.ts";
import { handoffForRun, handoffVerification } from "./worker-handoff.ts";
import type { ProofRecord } from "./proof-attachments.ts";

/** A review is a view of exact accepted results, never a new completion or approval receipt. */
export function taskReviewEvidence(store: ReadStore, workIds: string[], workers: WorkerRecord[]) {
  const cards = store
    .get("pull-request-cards", [])
    .filter((card) =>
      [card.workId, ...(card.associations ?? []).map((link) => link.workId)].some((id) =>
        workIds.includes(id),
      ),
    );
  const unique = new Map(
    workers.map((worker) => [`${worker.environmentId}:${worker.threadId}:${worker.runId}`, worker]),
  );
  return [...unique.values()].flatMap((worker) => {
    if (!worker.runId || !worker.environmentId) return [];
    const ref = {
      environmentId: worker.environmentId,
      threadId: worker.threadId,
      runId: worker.runId,
    };
    const receipt = workIds.map((workId) => handoffForRun(store, { workId, ...ref })).find(Boolean);
    if (!receipt) return [];
    const verification = handoffVerification(store, receipt.receiptId);
    const heads = receipt.reviewHeads ?? {};
    const related = cards.filter(
      (card) =>
        card.linkedThreadId === worker.threadId ||
        card.associations?.some((link) => link.threadId === worker.threadId),
    );
    const freshness = related.some(
      (card) => heads[card.id] && card.headCommit && heads[card.id] !== card.headCommit,
    )
      ? ("stale" as const)
      : related.length &&
          related.every(
            (card) =>
              card.source === "github_live" &&
              card.headCommit &&
              heads[card.id] === card.headCommit,
          )
        ? ("current" as const)
        : ("unbound" as const);
    const proofs = receipt.handoff.proof.flatMap((messageId) => {
      const proof = store.get<ProofRecord>(`proof-attachment:${messageId}`);
      return proof?.phase === "posted" &&
        workIds.includes(proof.taskId) &&
        proof.result.threadId === worker.threadId &&
        proof.result.runId === worker.runId &&
        proof.result.environmentId === worker.environmentId
        ? [{ messageId, names: proof.files.map((file) => file.name) }]
        : [];
    });
    return [
      {
        id: receipt.receiptId,
        ...ref,
        savedAt: receipt.savedAt,
        freshness,
        heads,
        summary: receipt.handoff.summary,
        changedFiles: receipt.handoff.changedFiles,
        checks: receipt.handoff.checks.map((check) => ({
          ...check,
          verified:
            verification?.phase === "verified" &&
            verification.runStatus === "completed" &&
            verification.checks.some(
              (item) =>
                item.itemId === check.evidenceItemId &&
                item.result === check.result &&
                Boolean(item.itemId),
            ),
        })),
        unfinished: receipt.handoff.unfinished,
        decisions: receipt.handoff.decisions ?? [],
        risks: receipt.handoff.risks ?? [],
        proofs,
      },
    ];
  });
}
