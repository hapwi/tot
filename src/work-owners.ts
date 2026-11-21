import { requestOwners } from "./acting-for.ts";
import { readOnlyWorker, workerCheckouts } from "./autonomous-coordination.ts";
import type { WorkerRecord } from "./shared/settings.ts";
import type { Store } from "./store.ts";

const LIVE = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const PAGE = 10;

export interface WorkOwner {
  route: string;
  environmentId: string;
  threadId: string;
  runId?: string;
  messageId?: string;
  projectId?: string;
  /** The native run phase recorded for this owner, when Tot has seen one. */
  phase?: string;
  stopped: boolean;
  /** Where a project worker writes: its worktree, the project checkout, or read-only. */
  checkout?: string;
  /** Read from a record made before request owners existed. */
  legacy?: true;
}

export const workTool = {
  name: "tot_work",
  description:
    "Read which exact thread owns each accepted request: route, environment, thread, run and project, with the native run phase. Use it to send a related follow-up to its existing owner instead of starting another. Defaults to unfinished work; threadId or requestId selects one exactly; query matches request text. Read-only: it grants no authority and never resumes, completes or stops work.",
  inputSchema: {
    type: "object",
    properties: {
      threadId: { type: "string" },
      requestId: { type: "string" },
      query: { type: "string", maxLength: 200 },
      offset: { type: "integer", minimum: 0 },
    },
    required: [] as string[],
    additionalProperties: false,
  },
};

/**
 * Accepted requests and their exact owners. New work is recorded by its accepted dispatch; work
 * accepted before that keeps a read-only view of its saved worker records. Native run phase is the
 * only live state shown; nothing here is a separate task status.
 */
export function workOwners(
  store: Store,
  args: { threadId?: unknown; requestId?: unknown; query?: unknown; offset?: unknown } = {},
) {
  const offset = typeof args.offset === "number" && args.offset >= 0 ? Math.floor(args.offset) : 0;
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  const ids = new Set<string>(
    (
      store.db
        .prepare("SELECT substr(key, 16) AS id FROM settings WHERE key GLOB 'request-owners:*'")
        .all() as { id: string }[]
    ).map((row) => row.id),
  );
  for (const work of store.all("work"))
    if (store.get<WorkerRecord[]>(`workers:${work.id}`, [])?.length) ids.add(work.id);
  const checkouts = workerCheckouts(store);
  const checkout = (worker: WorkerRecord | undefined, threadId: string) =>
    worker && readOnlyWorker(store, worker)
      ? "project checkout, read-only"
      : (checkouts.get(threadId) ?? "project checkout");
  const items = [];
  for (const id of ids) {
    const work = store.all("work", "id=?", id)[0];
    const workers = store.get<WorkerRecord[]>(`workers:${id}`, []) ?? [];
    const phase = (threadId: string, runId?: string | null) =>
      workers.find((worker) => worker.threadId === threadId && (!runId || worker.runId === runId))
        ?.status;
    const owners: WorkOwner[] = requestOwners(store, id).map((owner) => ({
      route: owner.route,
      environmentId: owner.environmentId,
      threadId: owner.threadId,
      ...(owner.runId ? { runId: owner.runId } : {}),
      ...(owner.messageId ? { messageId: owner.messageId } : {}),
      ...(owner.projectId ? { projectId: owner.projectId } : {}),
      ...(phase(owner.threadId, owner.runId) ? { phase: phase(owner.threadId, owner.runId) } : {}),
      ...(owner.route === "worker"
        ? {
            checkout: checkout(
              workers.find((w) => w.threadId === owner.threadId),
              owner.threadId,
            ),
          }
        : {}),
      stopped: owner.stopped,
    }));
    const stopped = !!store.get(`stop:${id}`);
    for (const worker of workers)
      if (
        worker.environmentId &&
        !owners.some(
          (owner) =>
            owner.threadId === worker.threadId && owner.runId === (worker.runId ?? undefined),
        )
      )
        owners.push({
          route: "worker",
          environmentId: worker.environmentId,
          threadId: worker.threadId,
          ...(worker.runId ? { runId: worker.runId } : {}),
          ...(worker.projectId ? { projectId: worker.projectId } : {}),
          phase: worker.status,
          checkout: checkout(worker, worker.threadId),
          stopped,
          legacy: true,
        });
    const request = typeof work?.request === "string" ? work.request : "";
    if (args.requestId !== undefined && args.requestId !== id) continue;
    if (args.threadId !== undefined && !owners.some((owner) => owner.threadId === args.threadId))
      continue;
    if (query && !request.toLowerCase().includes(query)) continue;
    const live = owners.some((owner) => !owner.stopped && LIVE.has(owner.phase ?? ""));
    const pending =
      store.get<{ status?: string }>(`chat-retained-request:${id}`)?.status === "pending";
    if (args.threadId === undefined && args.requestId === undefined && !query && !live && !pending)
      continue;
    items.push({
      requestId: id,
      request: request.slice(0, 300),
      stopped,
      owners: owners.slice(-6),
      updatedAt: work?.updated_at ?? null,
    });
  }
  items.sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
  return {
    items: items.slice(offset, offset + PAGE),
    nextOffset: offset + PAGE < items.length ? offset + PAGE : null,
  };
}
