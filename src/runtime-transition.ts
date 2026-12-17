import type { T3 } from "./t3.ts";
import type { Connections } from "./connections.ts";
import type { Selection } from "../native-viewers/src/lib/api.ts";
import type { RuntimeSource, WorkerRecord, Settings } from "./shared/settings.ts";
import type { T3ToolOutput } from "./shared/t3-contracts.ts";
type QuiescentWorker = WorkerRecord & { workId: string; disposition?: string };
type QuiescentSource = RuntimeSource & { latestRunId: string | null; observedAt: string };
type WorkCursor = {
  workId: string;
  environmentId?: string;
  coordinatorId: string;
  threadId: string | null;
  runId: string | null;
  messageId: string | null;
  runStatus: string | null;
  position: number;
  threadPosition: number;
  send: Settings[`send-intent:${string}`] | null;
  stopped: boolean;
};
import type { Store } from "./store.ts";
import { modelOptions } from "./model-options.ts";
import { workerEnvironment } from "./connections.ts";

const terminal = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
  "idle",
]);
const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"];
const now = () => new Date().toISOString();
export const holdsDispatch = (
  migration: { phase: string } | null,
): migration is { phase: "awaiting-quiescence" | "handoff-pending" | "handoff-accepted" } =>
  !!migration &&
  ["awaiting-quiescence", "handoff-pending", "handoff-accepted"].includes(migration.phase);

export function validateSelection(
  client: Pick<T3, "catalog" | "connection">,
  input: Pick<Selection, "providerId" | "modelId" | "environmentId" | "runtimeMode" | "options">,
) {
  const catalog = client.catalog(),
    environmentId = client.connection()?.environmentId;
  if (!environmentId || catalog?.environmentId !== environmentId)
    throw new Error("Refresh this exact environment’s catalog before choosing its coordinator.");
  if (input.environmentId && input.environmentId !== environmentId)
    throw new Error("The selection belongs to another environment.");
  const provider = catalog.providers.find(
    (provider) => provider.providerInstanceId === input.providerId,
  );
  const model = provider?.models.find((model) => model.id === input.modelId);
  if (
    !provider?.canRunChildTask ||
    ("enabled" in provider && provider.enabled === false) ||
    !model ||
    ("available" in model && model.available === false)
  )
    throw new Error(
      "Choose an available exact provider instance and model from this coordinator environment.",
    );
  const runtimeMode = input.runtimeMode ?? catalog.runtimeMode ?? "approval-required";
  if (
    !modes.includes(runtimeMode) ||
    modes.indexOf(runtimeMode) > modes.indexOf(catalog.runtimeMode ?? "approval-required") ||
    (provider.runtimeModes && !provider.runtimeModes.includes(runtimeMode))
  )
    throw new Error("The selected access exceeds this environment’s grant or provider limits.");
  return {
    ...input,
    scope: "workspace",
    environmentId,
    providerId: provider.providerInstanceId,
    providerTitle: provider.displayName ?? provider.driverKind,
    modelId: model.id,
    modelTitle: model.label ?? model.id,
    options: modelOptions(model, input.options ?? {}),
    runtimeMode,
  };
}

export class RuntimeTransition {
  store: Store;
  roles: Connections;

  constructor(store: Store, roles: Connections) {
    this.store = store;
    this.roles = roles;
  }
  async quiescent(record: { from: RuntimeSource[] }) {
    const cursors: WorkCursor[] = [],
      sources: QuiescentSource[] = [],
      workers = new Map<string, QuiescentWorker>(),
      retainedWorkers: QuiescentWorker[] = [];
    for (const source of record.from) {
      if (!source.threadId || !source.environmentId || !source.projectId)
        throw new Error("The original coordinator identity is incomplete.");
      const client = this.roles.forEnvironment(source.environmentId);
      const data = await client.call("t3_thread_read", {
        threadId: source.threadId,
        limit: 1,
        runLimit: 50,
        maxCharsPerItem: 1,
      });
      if (data.thread.threadId !== source.threadId || data.thread.projectId !== source.projectId)
        throw new Error("The original coordinator identity changed.");
      if (
        data.thread.activeRunId ||
        data.thread.pendingRequestCount ||
        !terminal.has(data.thread.status)
      )
        throw new Error(
          `The original coordinator ${source.threadId} still has active work or a pending decision.`,
        );
      const pending = await client.call("t3_pending_request_list", { threadId: source.threadId });
      if (!Array.isArray(pending.requestIds) || pending.requestIds.length)
        throw new Error("The original coordinator has pending or unverifiable questions.");
      sources.push({ ...source, latestRunId: data.thread.latestRunId, observedAt: now() });
      for (const work of this.store.all("work", "coordinator_id=?", source.coordinatorId)) {
        if (
          (work.credential_id && !work.run_id) ||
          this.store.get(`completion-intent:${work.id}`)?.phase === "pending"
        )
          throw new Error(
            "An original source send has uncertain acceptance. Reconcile it before cutover.",
          );
        const unfinished =
          !["completed", "cancelled", "rolled_back"].includes(work.status) || !work.result;
        let runStatus: string | null = null;
        if (unfinished && work.run_id && !this.store.get(`stop:${work.id}`)) {
          const run =
            data.recentRuns?.find((run) => run.runId === work.run_id) ??
            // eslint-disable-next-line react-doctor/async-await-in-loop -- original runs are confirmed in order and cutover stops at the first unfinished run
            (await client.call("t3_thread_wait", {
              threadId: source.threadId,
              runId: work.run_id,
              timeoutMs: 1,
            }));
          if (!terminal.has(run?.status))
            throw new Error("An accepted original coordinator run is not terminal.");
          runStatus = run.status;
        }
        cursors.push({
          workId: work.id,
          environmentId: source.environmentId,
          coordinatorId: source.coordinatorId,
          threadId: work.thread_id,
          runId: work.run_id,
          messageId: work.message_id,
          runStatus,
          position: this.store.get(`work-position:${work.id}`, 0),
          threadPosition: this.store.get(`thread-position:${work.thread_id}`, 0),
          send: this.store.get(`send-intent:${work.id}`),
          stopped: Boolean(this.store.get(`stop:${work.id}`)),
        });
        for (const worker of unfinished ? this.store.get(`workers:${work.id}`, []) : []) {
          if (
            !worker.environmentId &&
            !workerEnvironment(this.store, work.id) &&
            terminal.has(work.status) &&
            terminal.has(worker.status)
          ) {
            retainedWorkers.push({
              ...worker,
              workId: work.id,
              disposition: "historical-terminal-unbound",
            });
            continue;
          }
          if (worker.environmentId !== workerEnvironment(this.store, work.id))
            throw new Error("An accepted worker has an unverifiable environment.");
          workers.set(JSON.stringify([worker.environmentId, worker.threadId, worker.runId]), {
            ...worker,
            workId: work.id,
          });
        }
      }
      let cursor: number | null = 0,
        pages = 0;
      const descendants = new Set([source.threadId]),
        rows: T3ToolOutput<"t3_thread_list">["threads"] = [];
      do {
        const page: T3ToolOutput<"t3_thread_list"> = await client.call("t3_thread_list", {
          projectId: source.projectId,
          includeSubagents: true,
          limit: 100,
          cursor,
        });
        rows.push(...page.threads);
        cursor = page.nextCursor;
        if (++pages > 20 && cursor != null)
          throw new Error("Coordinator child inspection is incomplete.");
      } while (cursor != null);
      for (let i = 0; i < rows.length; i++)
        for (const row of rows)
          if (row.parentThreadId && descendants.has(row.parentThreadId))
            descendants.add(row.threadId);
      if (
        rows.some(
          (row) =>
            row.threadId !== source.threadId &&
            descendants.has(row.threadId) &&
            (row.activeRunId || row.pendingRequestCount || !terminal.has(row.status)),
        )
      )
        throw new Error("The original coordinator still owns an active or waiting child.");
    }
    const projectRows = new Map<string, T3ToolOutput<"t3_thread_list">["threads"]>();
    for (const worker of workers.values()) {
      const client = this.roles.forEnvironment(worker.environmentId);
      const data = await client.call("t3_thread_read", {
        threadId: worker.threadId,
        limit: 1,
        runLimit: 50,
        maxCharsPerItem: 1,
      });
      if (
        data.thread.threadId !== worker.threadId ||
        data.thread.projectId !== worker.projectId ||
        !worker.runId
      )
        throw new Error("An accepted worker identity is incomplete.");
      const run =
        data.recentRuns?.find((run) => run.runId === worker.runId) ??
        (await client.call("t3_thread_wait", {
          threadId: worker.threadId,
          runId: worker.runId,
          timeoutMs: 1,
        }));
      if (data.thread.activeRunId || data.thread.pendingRequestCount || !terminal.has(run?.status))
        throw new Error(`Accepted worker ${worker.threadId} is still active or waiting.`);
      worker.status = run.status;
      worker.completedAt =
        typeof run.completedAt === "string" ? run.completedAt : worker.completedAt;
      const pending = await client.call("t3_pending_request_list", { threadId: worker.threadId });
      if (!Array.isArray(pending.requestIds) || pending.requestIds.length)
        throw new Error("An accepted worker has pending or unverifiable questions.");
      const key = JSON.stringify([worker.environmentId, worker.projectId]);
      if (!projectRows.has(key)) {
        let cursor: number | null = 0,
          pages = 0;
        const rows: T3ToolOutput<"t3_thread_list">["threads"] = [];
        do {
          const page: T3ToolOutput<"t3_thread_list"> = await client.call("t3_thread_list", {
            projectId: worker.projectId,
            includeSubagents: true,
            limit: 100,
            cursor,
          });
          rows.push(...page.threads);
          cursor = page.nextCursor;
          if (++pages > 20 && cursor != null)
            throw new Error("Accepted worker child inspection is incomplete.");
        } while (cursor != null);
        projectRows.set(key, rows);
      }
      const rows = projectRows.get(key)!,
        descendants = new Set([worker.threadId]);
      for (let i = 0; i < rows.length; i++)
        for (const row of rows)
          if (row.parentThreadId && descendants.has(row.parentThreadId))
            descendants.add(row.threadId);
      if (
        rows.some(
          (row) =>
            row.threadId !== worker.threadId &&
            descendants.has(row.threadId) &&
            (row.activeRunId || row.pendingRequestCount || !terminal.has(row.status)),
        )
      )
        throw new Error("An accepted worker still owns active or waiting children.");
    }
    return {
      sources,
      cursors,
      workers: [...workers.values()],
      retainedWorkers,
      queue: this.store.get("queue", []),
      observedAt: now(),
    };
  }
}
