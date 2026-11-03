import { createHash } from "node:crypto";
import { workById } from "../coordinator-source.ts";
import type { Store } from "../store.ts";

/** Compare durable outcomes, excluding cursor, timestamp and housekeeping changes. */
export function backgroundOutcomes(store: Store, workIds: readonly string[]) {
  return Object.fromEntries(workIds.map(id => {
    const work = workById(store, id);
    const goal = store.get(`goal:${store.get(`work-goal:${id}`) ?? id}`);
    const request = store.get(`chat-retained-request:${id}`);
    // Marking an already answered input addressed is private accounting, not another outcome.
    const requestBlocker = request?.status === "blocked" ? request.reason : null;
    const status = work?.status === "awaiting_request_review" ? "completed" : work?.status;
    const value = [status, work?.error, requestBlocker,
      store.get("release-events", []).filter(release => release.workId === id && release.status === "shipped")
        .map(release => [release.id, release.version, release.commit]),
      goal?.stage, goal?.done, goal?.next, goal?.risks,
      goal?.parts?.map(part => [part.id, part.state, part.next, part.blocker])];
    return [id, createHash("sha256").update(JSON.stringify(value)).digest("hex")];
  }));
}
