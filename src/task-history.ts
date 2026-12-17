import type { Store } from "./store.ts";
import type { WorkSummaryItem } from "../native-viewers/src/lib/api.ts";
import { taskTab } from "./shared/task-presentation.ts";
import { taskAcceptanceScope, taskHasLiveWorker } from "./task-acceptance.ts";

/** Hide only saved history; execution, results and acceptance remain untouched. */
export function clearTaskHistory(
  store: Store,
  items: WorkSummaryItem[],
  liveIds: ReadonlySet<string>,
  now: number,
  taskId?: string,
) {
  const eligible = items.filter(
    (item) =>
      !item.dismissedAt &&
      !item.isWorking &&
      !taskHasLiveWorker(store, item.id) &&
      taskTab(item, now, liveIds.has(item.id)) === "History",
  );
  if (taskId !== undefined && !eligible.some((item) => item.id === taskId))
    throw new Error("This task is no longer in History. Active and queued work cannot be cleared.");
  const selected = eligible.filter((item) => taskId === undefined || item.id === taskId);
  const receipts = selected.map((item) => ({
    taskId: item.id,
    scopeBasis: taskAcceptanceScope(store, item.id),
    sourceWorkId: null,
    runId: null,
    evidence: taskId === undefined ? "Clear history" : "Clear from history",
    reason: "Cleared by the host owner in Tasks",
    recordedAt: new Date(now).toISOString(),
  }));
  store.transaction(() => {
    for (const receipt of receipts) store.set(`task-dismissal:${receipt.taskId}`, receipt);
  });
  return { cleared: selected.map((item) => item.id) };
}
