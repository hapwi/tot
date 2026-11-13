import type { ReadStore } from "../store.ts";
import type { WorkRow } from "../shared/records.ts";

/**
 * Earlier user messages the live Tot turn is still answering.
 *
 * A message sent while Tot is replying is steered into that provider turn, but T3 records it as a
 * new run. From then on every tool call in the turn is bound to the newest message, even when the
 * model is acting on an earlier one. An earlier message counts as absorbed when it came from the
 * same conversation and its own run was still live when `sourceWorkId` arrived, both on T3's clock.
 */
export function absorbedRequests(store: ReadStore, sourceWorkId: string): string[] {
  const current = store.get(`provider-input:${sourceWorkId}`);
  const source = store.get(`work-source:${sourceWorkId}`);
  if (current?.kind !== "user" || current.phase !== "accepted" || source?.backend !== "tot-t3")
    return [];
  const arrived = current.createdAt;
  return (
    store.all("work", "created_at<? ORDER BY created_at ASC, rowid ASC", arrived) as WorkRow[]
  )
    .filter((work) => {
      const input = store.get(`provider-input:${work.id}`);
      const origin = store.get(`work-source:${work.id}`);
      if (
        input?.kind !== "user" ||
        input.sessionId !== current.sessionId ||
        !input.runId ||
        origin?.backend !== "tot-t3" ||
        origin.sessionId !== source.sessionId ||
        origin.epoch !== source.epoch ||
        origin.threadId !== source.threadId ||
        origin.environmentId !== source.environmentId ||
        (origin.primaryMessageId ?? origin.messageId) !== input.messageId ||
        store.get(`stop:${work.id}`) ||
        store.get(`stopped-run:${input.runId}`)
      )
        return false;
      if (input.phase === "accepted") return true;
      const ended = store.get(`run-state:${work.id}`);
      return (
        input.phase === "terminal" &&
        ended?.runId === input.runId &&
        ended.status === "completed" &&
        typeof ended.completedAt === "string" &&
        ended.completedAt >= arrived
      );
    })
    .map((work) => work.id);
}

const ignored = new Set([
  "the",
  "and",
  "for",
  "with",
  "this",
  "that",
  "from",
  "into",
  "then",
  "also",
  "please",
  "separately",
]);
const words = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((word) => !ignored.has(word)),
  );

/**
 * The request a new assignment is for: of the turn's messages that have no worker yet, the one
 * whose words best match the brief. Ties keep the turn's own message, then the earliest.
 */
export function assignmentRequest(store: ReadStore, source: WorkRow, brief: string): string {
  const free = (id: string) => !store.get(`workers:${id}`, []).length;
  const earlier = absorbedRequests(store, source.id).filter(free);
  if (!earlier.length) return source.id;
  const candidates = free(source.id) ? [source.id, ...earlier] : earlier;
  const wanted = words(brief);
  const score = (id: string) => {
    const request = store.all("work", "id=?", id)[0]?.request ?? "";
    let shared = 0;
    for (const word of words(request)) if (wanted.has(word)) shared++;
    return shared;
  };
  let best = candidates[0]!,
    bestScore = score(best);
  for (const id of candidates.slice(1)) {
    const value = score(id);
    if (value > bestScore) [best, bestScore] = [id, value];
  }
  return best;
}
