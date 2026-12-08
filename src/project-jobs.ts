import { actingFor } from "./acting-for.ts";
import { ownerRequestId, requestProgress } from "./request-owner.ts";
import type { Store } from "./store.ts";

const titleKey = (environmentId: string, projectId: string, requestId: string) =>
  `project-job-title:${JSON.stringify([environmentId, projectId, requestId])}`;
const displayTitle = (text: string) => text.trim().replace(/\s+/g, " ").slice(0, 112);

export function rememberProjectJob(store: Pick<Store, "get" | "set">, environmentId: string,
  projectId: string, requestId: string, text: string) {
  const key = titleKey(environmentId, projectId, ownerRequestId(store, requestId));
  const title = displayTitle(text);
  if (title && !store.get<string>(key)) store.set(key, title);
}

/** Group by accepted request ownership, never by similar titles or overlapping times. */
export function projectWorkerJob(store: Pick<Store, "get">, environmentId: string,
  projectId: string, threadId: string) {
  const owner = actingFor(store, { environmentId, threadId });
  if (!owner || owner.projectId !== projectId) return undefined;
  const id = ownerRequestId(store, owner.originId);
  const saved = store.get<string>(titleKey(environmentId, projectId, id)) ??
    store.get<string>(titleKey(environmentId, projectId, owner.originId));
  const title = requestProgress(store, id)?.title ?? saved ?? "Project request";
  return { id, title: displayTitle(title) || "Project request" };
}
