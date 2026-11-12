import type { ReadStore } from "../store.ts";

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
    const event = store.get(`worker-control:${workId}`);
    workIds = event ? [event.workId] : [];
  } else {
    const reviewRun = store.get(`chat-request-control:${workId}`);
    // Scope is which requests the check is about. Holds and stops are enforced by each action.
    workIds = (store.get(`chat-request-review:${session.id}:${reviewRun}`)?.workIds ?? []).filter((id) => {
      const row = store.get(`chat-retained-request:${id}`);
      return row?.status === "pending" && row.sessionId === session.id && row.epoch === session.epoch;
    });
  }
  return { workIds, parentSessionId: session.id, parentEpoch: session.epoch };
}
