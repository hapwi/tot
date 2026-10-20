import type { Store } from "./store.ts";
import type { T3 } from "./t3.ts";
import type { SourceLink } from "./shared/settings.ts";

const terminal = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);
type StopResult = {
  threadId: string;
  runId: string;
  status: "confirmed" | "pending";
  runStatus: string;
};
type StopIntent = Partial<StopResult> & { requestedAt?: string; sent?: boolean };
const requests = new WeakMap<T3, Map<string, Promise<StopResult>>>();

// Acceptance records intent. The exact run's terminal state confirms a stop.
export function stopRun(
  store: Store,
  t3: T3,
  { threadId, runId, environmentId }: Omit<SourceLink, "runId"> & { runId?: string | null },
  request = true,
): Promise<StopResult> {
  if (environmentId && environmentId !== t3.connection()?.environmentId)
    throw new Error("This stop target belongs to another environment.");
  if (!threadId || !runId) throw new Error("Choose a verified run to stop.");
  const key =
    `run-stop:${JSON.stringify([t3.connection()?.environmentId, threadId, runId])}` as const;
  let pending = requests.get(t3);
  if (!pending) {
    pending = new Map();
    requests.set(t3, pending);
  }
  const existing = pending.get(key);
  if (existing) return existing;
  const operation = (async () => {
    let saved = store.get<StopIntent>(key);
    if (!request && !saved?.sent) throw new Error("No stop request is recorded for this run.");
    const data = await t3.call("t3_thread_read", {
      threadId,
      runLimit: 50,
      limit: 1,
      maxCharsPerItem: 1,
    });
    let run: { status: string } | undefined = data.recentRuns.find((run) => run.runId === runId);
    if (!run) throw new Error("This exact run could not be verified. Refresh its status.");
    if (!terminal.has(run.status)) {
      if (request && !saved?.sent) {
        store.set(key, { requestedAt: new Date().toISOString(), sent: false });
        await t3.call("t3_thread_interrupt", { threadId, runId });
        saved = { requestedAt: new Date().toISOString(), sent: true };
        store.set(key, saved);
      }
      if (!saved?.sent && !request) throw new Error("No stop request is recorded for this run.");
      run = await t3.call("t3_thread_wait", { threadId, runId, timeoutMs: 1000 }, 15000);
    }
    const result: StopResult = {
      threadId,
      runId,
      status: terminal.has(run.status) ? "confirmed" : "pending",
      runStatus: run.status,
    };
    if (result.status === "confirmed") store.set(key, { ...saved, ...result });
    return result;
  })().finally(() => pending.delete(key));
  pending.set(key, operation);
  return operation;
}
