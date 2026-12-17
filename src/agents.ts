import type { T3 } from "./t3.ts";
import type { Connections } from "./connections.ts";
import { taskTarget, versionedTitle } from "./task-target.ts";
import { orderAgents } from "./agent-order.ts";
import type { Store } from "./store.ts";
import type { T3Item, WorkerRecord } from "./shared/settings.ts";
import { isRecord, errorMessage } from "./shared/json.ts";
import type { T3ToolOutput } from "./shared/t3-contracts.ts";
import type { Agent, PendingInput } from "../native-viewers/src/lib/api.ts";
import type { ChatMethods } from "./shared/chat-contracts.ts";
import { workerReasoning, type WorkerReasoning } from "./shared/reasoning-effort.ts";
export type AgentInventory = Extract<
  ChatMethods["orchestration.subscribeShell"]["event"],
  { kind: "snapshot" }
>["snapshot"];
type AgentRow = Pick<
  T3ToolOutput<"t3_thread_list">["threads"][number],
  | "threadId"
  | "title"
  | "providerInstanceId"
  | "model"
  | "status"
  | "updatedAt"
  | "parentThreadId"
  | "latestRunId"
  | "itemCount"
> & {
  projectId: string;
  projectTitle: string;
  targetVersion?: string;
  startedAt?: string | null;
  requestedAt?: string | null;
  runId?: string | null;
  role?: string | null;
  attention?: "question" | "approval";
  reasoning?: WorkerReasoning;
};
const running = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export async function agents(
  t3: T3,
  store: Store,
  pendingInputs: PendingInput[] = [],
  readInventory?: () => Promise<AgentInventory>,
) {
  const environmentId = t3.connection()?.environmentId ?? null;
  const primaryEnvironment =
    t3.roles?.worker.connection()?.environmentId ??
    store.get("connection")?.environmentId ??
    environmentId;
  // Test doubles and older callers pass a bare client; the primary keys apply then.
  const discoveryKey = t3.discoveryKey ?? "discovery";
  const connectionKey = t3.connectionKey ?? "connection";
  const discovery = store.get(discoveryKey);
  const fresh =
    discovery?.environmentId === environmentId &&
    Date.now() - Date.parse(discovery.checkedAt ?? "") < 60000;
  const projects = fresh ? [...discovery.projects] : [];
  let cursor: number | null = 0;
  while (!fresh) {
    const page: T3ToolOutput<"t3_project_list"> = await t3.call("t3_project_list", {
      limit: 100,
      cursor,
    });
    projects.push(...page.projects);
    cursor = page.nextCursor;
    if (cursor == null) break;
  }
  // The agent refresh already reads current project metadata. Keep pickers/icons in sync too,
  // without another catalog request or replacing a different environment after a reconnect.
  if (
    !fresh &&
    discovery?.environmentId === environmentId &&
    t3.connection()?.environmentId === environmentId &&
    JSON.stringify(discovery.projects) !== JSON.stringify(projects)
  )
    store.set(discoveryKey, { ...discovery, projects });
  const coordinators = new Set(
    store
      .all("coordinators")
      .filter(
        (c) =>
          (store.get(`coordinator-environment:${c.id}`) ?? primaryEnvironment) === environmentId,
      )
      .map((c) => c.thread_id)
      .filter(Boolean),
  );
  // Native conversation/coordination roots establish lineage but are not worker agents.
  for (const key of ["chat-current-session", "chat-background-session"] as const) {
    const id = store.get(key),
      session = id && store.get(`chat-session:${id}`);
    if (session && session.environmentId === environmentId) coordinators.add(session.threadId);
  }
  const rows: AgentRow[] = [];
  const errors: { projectId: string; message: string }[] = [];
  const providers = store.get(discoveryKey)?.providers ?? [];
  const questionThreads = new Set(
    pendingInputs.filter((input) => input.status === "pending").map((input) => input.threadId),
  );
  // T3's own client reads one shared shell snapshot, not one thread list per project.
  const inventory = await readInventory?.().catch(() => null);
  if (inventory) {
    if (t3.connection()?.environmentId !== environmentId)
      throw new Error("The agent inventory environment changed.");
    const projectById = new Map(projects.map((project) => [project.id, project]));
    for (const thread of inventory.threads) {
      const project = projectById.get(thread.projectId);
      if (!project || thread.deletedAt || thread.archivedAt) continue;
      const runId = thread.activeRunId ?? thread.latestRunId;
      const providerInstanceId = String(
        thread.modelSelection.instanceId ?? thread.providerInstanceId ?? "",
      );
      const reasoning = workerReasoning(
        thread.modelSelection.options,
        providers
          .find((provider) => provider.providerInstanceId === providerInstanceId)
          ?.models?.find((model) => model.id === thread.modelSelection.model),
      );
      rows.push({
        threadId: thread.id,
        projectId: project.id,
        projectTitle: project.title,
        title: thread.title,
        providerInstanceId,
        model: String(thread.modelSelection.model ?? ""),
        ...(reasoning ? { reasoning } : {}),
        status: thread.activeRunId ? (thread.activityRunStatus ?? thread.status) : thread.status,
        updatedAt: thread.updatedAt,
        parentThreadId: thread.lineage.parentThreadId,
        latestRunId: thread.latestRunId,
        itemCount: thread.visibleItemCount ?? thread.itemCount,
        runId,
        startedAt:
          runId === thread.latestRunId ? thread.latestRunStartedAt : thread.activityRunStartedAt,
        requestedAt: runId === thread.latestRunId ? thread.latestRunRequestedAt : null,
        ...(thread.pendingRuntimeRequest
          ? {
              attention:
                thread.pendingRuntimeRequest.kind === "user_input"
                  ? ("question" as const)
                  : ("approval" as const),
            }
          : {}),
      });
    }
  } else
    for (let index = 0; index < projects.length; index += 4) {
      await Promise.all(
        projects.slice(index, index + 4).map(async (project) => {
          try {
            let next: number | null = 0;
            do {
              const page: T3ToolOutput<"t3_thread_list"> = await t3.call("t3_thread_list", {
                projectId: project.id,
                includeSubagents: true,
                limit: 100,
                cursor: next,
              });
              rows.push(
                ...page.threads.map((thread) => ({
                  ...thread,
                  projectId: project.id,
                  projectTitle: project.title,
                })),
              );
              next = page.nextCursor;
            } while (next != null);
          } catch (error) {
            errors.push({ projectId: project.id, message: errorMessage(error) });
          }
        }),
      );
    }
  const projectBotThreads = new Set<string>();
  if (store.get("chat-t3-runtime")?.environmentId === environmentId) {
    for (const row of rows) {
      if (
        row.threadId.startsWith("tot-project-bot:") &&
        store.get(`act-as-thread-project:${row.threadId}`) === row.projectId
      ) {
        coordinators.add(row.threadId);
        projectBotThreads.add(row.threadId);
      }
    }
  }
  const owned = new Set(coordinators),
    targets = new Map<string, NonNullable<ReturnType<typeof taskTarget>>>();
  for (const work of store.statement("SELECT id FROM work").all() as { id: string }[])
    for (const worker of store.get(`workers:${work.id}`, [])) {
      if (
        (worker.environmentId ??
          store.get(`work-worker-environment:${work.id}`) ??
          store.get(`work-environment:${work.id}`) ??
          primaryEnvironment) !== environmentId
      )
        continue;
      owned.add(worker.threadId);
      if (worker.environmentId === environmentId) {
        const target = taskTarget(store, worker.assignmentWorkId ?? work.id, worker.projectId);
        if (target) targets.set(worker.threadId, target);
      }
    }
  for (let i = 0; i < rows.length; i++) {
    let changed = false;
    for (const row of rows) {
      if (owned.has(row.parentThreadId) && !owned.has(row.threadId)) {
        owned.add(row.threadId);
        changed = true;
      }
      const parentTarget = row.parentThreadId ? targets.get(row.parentThreadId) : undefined;
      if (!targets.has(row.threadId) && parentTarget?.projectId === row.projectId) {
        targets.set(row.threadId, parentTarget);
        changed = true;
      }
    }
    if (!changed) break;
  }
  for (const row of rows) {
    const target = targets.get(row.threadId);
    if (target?.projectId === row.projectId) {
      row.targetVersion = target.version;
      row.title = versionedTitle(row.title, target.version);
    }
  }
  const latestByProject = new Map<string, string>();
  for (const row of rows) {
    if (coordinators.has(row.threadId) && !projectBotThreads.has(row.threadId)) continue;
    if (!row.latestRunId && !row.itemCount) continue;
    const at = Date.parse(row.updatedAt ?? "");
    if (!Number.isFinite(at)) continue;
    const previous = latestByProject.get(row.projectId);
    if (!previous || at > Date.parse(previous)) latestByProject.set(row.projectId, row.updatedAt);
  }
  const projectActivity = { environmentId, latestByProject: Object.fromEntries(latestByProject) };
  const activeRows = rows.filter(
    (row) => owned.has(row.threadId) && !coordinators.has(row.threadId) && running.has(row.status),
  );
  // Thread timestamps change with every event. Read the run identity for an honest elapsed timer.
  for (let index = 0; !inventory && index < activeRows.length; index += 4) {
    await Promise.all(
      activeRows.slice(index, index + 4).map(async (row) => {
        try {
          const data = await t3.call("t3_thread_read", {
            threadId: row.threadId,
            runLimit: 50,
            limit: 1,
            maxCharsPerItem: 1,
          });
          const run = data.recentRuns?.find(
            (run) => run.runId === (data.thread.activeRunId ?? row.latestRunId),
          );
          row.startedAt = run?.startedAt ?? null;
          row.requestedAt = run?.requestedAt ?? null;
          row.runId = run?.runId ?? null;
          row.status = run?.status ?? data.thread.status;
        } catch {
          row.startedAt = null;
          row.requestedAt = null;
          row.runId = row.latestRunId ?? null;
        }
      }),
    );
  }
  const paused = [];
  // Saved paused runs whose check failed are unknown, not gone; host trackers must not end them.
  const unverified: { environmentId: string | null; threadId: string; projectId: string | null }[] =
    [];
  const connection = store.get(connectionKey);
  const scope = connection?.environmentId ?? connection?.endpoint ?? "";
  const starts = store.get("agent-run-starts", []);
  for (const row of activeRows) {
    if (!row.runId) continue;
    const key = JSON.stringify([scope, row.threadId, row.runId]);
    const known = starts.find((entry: { key: string }) => entry.key === key);
    row.startedAt = known?.startedAt ?? row.startedAt;
    row.requestedAt = known?.requestedAt ?? row.requestedAt;
    if (row.startedAt || row.requestedAt) {
      if (known) {
        known.startedAt = row.startedAt;
        known.requestedAt = row.requestedAt;
      } else starts.push({ key, startedAt: row.startedAt, requestedAt: row.requestedAt });
    }
  }
  store.set("agent-run-starts", starts.slice(-256));
  // A stopped run can only be verified through the environment that ran it; legacy records are primary.
  const savedAgents = store
    .get("paused-agents", [])
    .filter(
      (saved) =>
        (saved.environmentId ?? primaryEnvironment) === environmentId && owned.has(saved.threadId),
    );
  for (let index = 0; index < savedAgents.length; index += 4) {
    const batch = await Promise.all(
      savedAgents.slice(index, index + 4).map(async (saved) => {
        try {
          const data = await t3.call("t3_thread_read", {
            threadId: saved.threadId,
            runLimit: 1,
            limit: 1,
            maxCharsPerItem: 1,
          });
          if (
            data.thread.latestRunId === saved.runId &&
            ["interrupted", "cancelled"].includes(data.thread.status)
          ) {
            const target = targets.get(saved.threadId);
            return {
              ...saved,
              title: versionedTitle(
                saved.title ?? "Project work",
                target && target.projectId === saved.projectId ? target.version : null,
              ),
              targetVersion: target && target.projectId === saved.projectId ? target.version : null,
              ownedByTot: true,
            };
          }
        } catch {
          /* Do not offer an unverified old run as resumable. */
          unverified.push({
            environmentId,
            threadId: saved.threadId,
            projectId: saved.projectId ?? null,
          });
        }
        return null;
      }),
    );
    for (const saved of batch) if (saved) paused.push(saved);
  }
  return {
    checkedAt: new Date().toISOString(),
    errors,
    paused,
    unverified,
    projectActivity,
    agents: orderAgents(
      activeRows
        .filter((row) => running.has(row.status))
        .map((row) => ({
          environmentId,
          threadId: row.threadId,
          title: row.title,
          targetVersion: row.targetVersion ?? null,
          projectId: row.projectId,
          projectTitle: row.projectTitle,
          providerInstanceId: row.providerInstanceId,
          driverKind:
            providers.find((p) => p.providerInstanceId === row.providerInstanceId)?.driverKind ??
            null,
          model: row.model,
          ...(row.reasoning ? { reasoning: row.reasoning } : {}),
          status: row.status,
          updatedAt: row.updatedAt,
          parentThreadId: row.parentThreadId,
          role: typeof row.role === "string" ? row.role : null,
          startedAt: row.startedAt ?? null,
          requestedAt: row.requestedAt ?? null,
          runId: row.runId ?? null,
          ownedByTot: owned.has(row.threadId),
          attention: row.attention ?? (questionThreads.has(row.threadId) ? "question" : null),
        })),
    ),
  };
}

/**
 * Running agents across every environment that has work, including ones turned off for new work.
 * A remote that cannot be reached is reported in `errors` and never hides the others.
 */
export async function allAgents(
  connections: Connections,
  store: Store,
  pendingInputs: PendingInput[] = [],
  readInventory?: (client: T3) => Promise<AgentInventory>,
) {
  const clients = [connections.worker, ...connections.remotes.values()].filter((client) =>
    client.connection(),
  );
  if (!clients.length) return agents(connections.worker, store, pendingInputs);
  const settled = await Promise.allSettled(
    clients.map((client) =>
      agents(client, store, pendingInputs, readInventory && (() => readInventory(client))),
    ),
  );
  const results = settled.flatMap((result, index) =>
    result.status === "fulfilled" ? [{ client: clients[index], value: result.value }] : [],
  );
  const primary = settled[0];
  if (clients[0] === connections.worker && primary.status === "rejected") throw primary.reason;
  const [first] = results;
  if (!first) throw (settled[0] as PromiseRejectedResult).reason;
  return {
    ...first.value,
    errors: [
      ...results.flatMap(({ value }) => value.errors),
      ...settled.flatMap((result, index) =>
        result.status === "rejected"
          ? [
              {
                projectId: "",
                environmentId: clients[index].connection()?.environmentId,
                message: errorMessage(result.reason),
              },
            ]
          : [],
      ),
    ],
    paused: results.flatMap(({ value }) => value.paused),
    unverified: results.flatMap(({ value }) => value.unverified),
    agents: orderAgents(results.flatMap(({ value }) => value.agents)),
    environments: results.map(({ value }) => value.projectActivity),
  };
}

// Only server-produced tool results can establish a worker reference; user prose cannot.
export function workerReferences(
  items: { itemId: string; type: string; text: string }[] | { type: string; text: string }[],
) {
  return [...new Set(workerAssignments(items).map((worker) => worker.threadId))];
}
export function workerAssignments(items: Pick<T3Item, "type" | "text">[]) {
  const ids = new Set<string>();
  const assignments = new Map<string, Pick<WorkerRecord, "threadId" | "runId" | "taskId">>();
  function output(value: unknown, depth = 0): void {
    if (depth > 8 || value == null) return;
    if (typeof value === "string") {
      try {
        output(JSON.parse(value), depth + 1);
      } catch {}
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) output(item, depth + 1);
      return;
    }
    if (!isRecord(value)) return;
    const threadId = value.childThreadId ?? value.threadId;
    const runId = value.childRunId ?? value.runId;
    if (typeof threadId === "string") {
      ids.add(threadId);
      assignments.set(threadId, {
        threadId,
        ...(typeof runId === "string" ? { runId } : {}),
        ...(typeof value.taskId === "string" ? { taskId: value.taskId } : {}),
      });
    }
    for (const key of ["content", "text", "structuredContent", "result"])
      if (value[key]) output(value[key], depth + 1);
  }
  for (const item of items) {
    if (item.type === "thread_created") {
      const match = item.text?.match(/^Created thread (\S+) with /);
      if (match) ids.add(match[1]);
    }
    if (item.type !== "dynamic_tool") continue;
    try {
      const tool: unknown = JSON.parse(item.text ?? "");
      const accepted = /(?:^|__|\.)(delegate_task|t3_thread_launch|create_threads|t3_thread_send)$/;
      function envelope(value: unknown, depth = 0): void {
        if (depth > 8 || value == null) return;
        if (typeof value === "string") {
          try {
            envelope(JSON.parse(value), depth + 1);
          } catch {}
          return;
        }
        if (Array.isArray(value)) {
          for (const part of value) envelope(part, depth + 1);
          return;
        }
        if (!isRecord(value)) return;
        if (accepted.test(typeof value.toolName === "string" ? value.toolName : ""))
          output(value.output);
        else
          for (const key of ["output", "content", "text", "structuredContent", "result"])
            if (value[key]) envelope(value[key], depth + 1);
      }
      envelope(tool);
    } catch {}
  }
  return [...ids].map((threadId) => assignments.get(threadId) ?? { threadId });
}

/** Accepted dispatch and stream records reach cards without waiting for the inventory sweep. */
export function currentAgents(store: Store, cached: readonly Agent[]): Agent[] {
  const rows = new Map(
    cached
      .filter((agent) => !store.get(`closed-worker:${agent.environmentId}:${agent.threadId}`))
      .map((agent) => [JSON.stringify([agent.environmentId, agent.threadId]), agent]),
  );
  // Workers Tot launched natively record only their model selection; name their provider, model
  // and project from discovery so cards and thread footers never fall back to "?".
  const discovery = store.get("discovery");
  const driverOf = (instanceId: string | null | undefined) =>
    instanceId
      ? (discovery?.providers?.find((provider) => provider.providerInstanceId === instanceId)
          ?.driverKind ?? null)
      : null;
  const projectTitleOf = (projectId: string | null | undefined) =>
    projectId
      ? (discovery?.projects?.find((project) => project.id === projectId)?.title ?? null)
      : null;
  for (const work of store.all("work")) {
    for (const worker of store.get(`workers:${work.id}`, [])) {
      if (!worker.environmentId) continue;
      const key = JSON.stringify([worker.environmentId, worker.threadId]);
      const prior = rows.get(key);
      if (!running.has(worker.status) || store.get(`stop:${work.id}`)) {
        if (prior?.runId === worker.runId) rows.delete(key);
        continue;
      }
      // A later inventory run wins over an older saved owner. Same-run native timing wins too.
      if (
        prior &&
        prior.runId !== worker.runId &&
        Date.parse(prior.updatedAt ?? "") > Date.parse(work.updated_at)
      )
        continue;
      const instanceId = worker.providerInstanceId ?? worker.modelSelection?.instanceId;
      const own = workerReasoning(
        worker.modelSelection?.options,
        discovery?.providers
          ?.find((provider) => provider.providerInstanceId === instanceId)
          ?.models?.find((model) => model.id === worker.modelSelection?.model),
      );
      // A recorded effort wins; an older record without one defers to T3's thread selection.
      const reasoning = own?.effort ? own : (prior?.reasoning ?? own);
      rows.set(key, {
        ...prior,
        environmentId: worker.environmentId,
        threadId: worker.threadId,
        runId: worker.runId ?? null,
        title: worker.title ?? prior?.title ?? "Project work",
        projectId: worker.projectId ?? prior?.projectId ?? null,
        projectTitle:
          worker.projectTitle ?? prior?.projectTitle ?? projectTitleOf(worker.projectId) ?? null,
        providerInstanceId:
          worker.providerInstanceId ??
          prior?.providerInstanceId ??
          worker.modelSelection?.instanceId ??
          null,
        driverKind:
          worker.driverKind ??
          prior?.driverKind ??
          driverOf(worker.providerInstanceId ?? worker.modelSelection?.instanceId) ??
          null,
        model: worker.model ?? prior?.model ?? worker.modelSelection?.model ?? null,
        ...(reasoning ? { reasoning } : {}),
        status: worker.status,
        startedAt:
          worker.startedAt ?? (prior?.runId === worker.runId ? prior?.startedAt : null) ?? null,
        requestedAt:
          worker.requestedAt ?? (prior?.runId === worker.runId ? prior?.requestedAt : null) ?? null,
        updatedAt: work.updated_at,
        parentThreadId: prior?.parentThreadId ?? null,
        ownedByTot: true,
      });
    }
  }
  return orderAgents([...rows.values()]);
}
