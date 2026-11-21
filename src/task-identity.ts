import { ownerRequestId, requestProgress } from "./request-owner.ts";
import type { Store } from "./store.ts";
import { workById } from "./coordinator-source.ts";
import { taskTitle } from "./goal-progress.ts";

export interface TaskIdentity {
  id: string;
  title: string;
  request: string;
  createdAt: string;
}
export function retainTaskIdentity(store: Store, id: string) {
  if (store.get(`task-identity:${id}`)) return;
  const work = workById(store, id);
  if (!work) return;
  const goal = requestProgress(store, id);
  if (!goal && !store.get(`workers:${id}`, []).length) return;
  const rows = store
    .all("work")
    .filter((row) => (ownerRequestId(store, row.id)) === id);
  const workers = rows.flatMap((row) => store.get(`workers:${row.id}`, []));
  if (!goal && !workers.length) return;
  store.set(`task-identity:${id}`, {
    id,
    title: taskTitle(goal, workers, work.request),
    request: work.request,
    createdAt: work.created_at,
  } satisfies TaskIdentity);
}
