import { type Store } from "./store.ts";

const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back']);
const requests = new WeakMap();

// A successful interrupt is an intent receipt. Only the exact run's terminal
// state confirms it. Share an in-flight confirmation across chat and dock callers.
export function stopRun(store       , t3: WeakKey         , { threadId, runId, environmentId }                                                , request = true) {
  if (environmentId && environmentId !== t3.connection()?.environmentId) throw new Error('This stop target belongs to another environment.');
  if (!threadId || !runId) throw new Error('Choose a verified run to stop.');
  const key = `run-stop:${JSON.stringify([t3.connection()?.environmentId, threadId, runId])}`;
  let pending = requests.get(t3);
  if (!pending) { pending = new Map(); requests.set(t3, pending); }
  if (pending.has(key)) return pending.get(key);
  const operation = (async () => {
    let saved = store.get(key);
    if (!request && !saved?.sent) throw new Error('No stop request is recorded for this run.');
    const data = await t3.call('t3_thread_read', { threadId, runLimit: 50, limit: 1, maxCharsPerItem: 1 });
    let run = data.recentRuns?.find((run) => run.runId === runId);
    if (!run) throw new Error('This exact run could not be verified. Refresh its status.');
    if (!terminal.has(run.status)) {
      if (request && !saved?.sent) {
        store.set(key, { requestedAt: new Date().toISOString(), sent: false });
        await t3.call('t3_thread_interrupt', { threadId, runId });
        saved = { requestedAt: new Date().toISOString(), sent: true };
        store.set(key, saved);
      }
      if (!saved?.sent && !request) throw new Error('No stop request is recorded for this run.');
      run = await t3.call('t3_thread_wait', { threadId, runId, timeoutMs: 1000 }, 15000);
    }
    const result = { threadId, runId, status: terminal.has(run.status) ? 'confirmed' : 'pending', runStatus: run.status };
    if (result.status === 'confirmed') store.set(key, { ...saved, ...result });
    return result;
  })().finally(() => pending.delete(key));
  pending.set(key, operation);
  return operation;
}
