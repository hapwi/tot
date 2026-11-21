import type { ReadStore } from "../store.ts";
import type { Settings, WorkerControlMember } from "../shared/settings.ts";
import { acceptedRun } from "../accepted-runs.ts";

type ControlProof = Settings[`worker-control:${string}`];

/** Every result a result turn concerns: the first, then the others told with it. */
export function controlMembers(proof: ControlProof | null | undefined): WorkerControlMember[] {
  if (!proof) return [];
  const { members = [], taskOwned: _owned, sessionId: _session, epoch: _epoch, ...first } = proof;
  return [first, ...members];
}

/** The result a tool call is about: the named task's, or the turn's only result. */
export function controlMember(proof: ControlProof | null | undefined, workId?: unknown) {
  const members = controlMembers(proof);
  if (workId === undefined || workId === null || workId === "") return members[0] ?? null;
  return members.find((member) => member.workId === workId) ?? null;
}

/** A server-delivered result can wake work waiting on that exact finished writer. */
export function finishedWriterResult(store: ReadStore, sourceWorkId: string, writerId: string) {
  if (store.get(`work-kind:${sourceWorkId}`) !== "provider-control") return false;
  const result = controlMember(store.get(`worker-control:${sourceWorkId}`), writerId);
  if (!result || store.get(`stop:${writerId}`) || store.get(`stopped-run:${result.runId}`))
    return false;
  const writer = acceptedRun(store, writerId, result);
  return writer?.status === "completed" || writer?.status === "failed";
}

/**
 * The tasks a server-created control turn in the main conversation concerns: a worker event's own
 * task, or an unfinished-request check's still-pending requests. Null for any other work.
 */
export function controlScope(store: ReadStore, workId: string) {
  const kind = store.get(`work-kind:${workId}`);
  if (kind !== "provider-control" && kind !== "request-control") return null;
  const source = store.get(`work-source:${workId}`);
  const session = source?.sessionId ? store.get(`chat-session:${source.sessionId}`) : null;
  if (!source || !session || session.epoch !== source.epoch) return null;
  let workIds: string[];
  if (kind === "provider-control") {
    workIds = [
      ...new Set(
        controlMembers(store.get(`worker-control:${workId}`)).map((member) => member.workId),
      ),
    ];
  } else {
    const reviewRun = store.get(`chat-request-control:${workId}`);
    // Scope is which requests the check is about. Holds and stops are enforced by each action.
    workIds = (store.get(`chat-request-review:${session.id}:${reviewRun}`)?.workIds ?? []).filter(
      (id) => {
        const row = store.get(`chat-retained-request:${id}`);
        return (
          row?.status === "pending" && row.sessionId === session.id && row.epoch === session.epoch
        );
      },
    );
  }
  return { workIds, parentSessionId: session.id, parentEpoch: session.epoch };
}
