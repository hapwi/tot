import { workerDetailKind } from "../shared/project-worker-details.ts";
import { isRecord } from "../shared/json.ts";
import { createHash } from "node:crypto";
import { projectTeams, projectTeamTitle } from "../../foundry/workspace.ts";
import type { ActAs, Persona } from "../act-as.ts";
import type { Store } from "../store.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import type { ChatProjection } from "./contracts.ts";
import { actingFor } from "../acting-for.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";

export const projectWorkersTool: McpTool = {
  name: "tot_project_workers",
  description:
    "For questions about workspace activity, use view: activity. It reads native worker status and recorded assignments across this registered project bot's conversations. A recorded assignment or pending review alone does not establish a running worker. With no arguments also get detailed records for your own conversation. Supply an owner from its teams list to read the workspace discussion, and its before cursor for older messages. Worker completions arrive automatically. If a worker hits a provider usage limit, use tot_worker_control with wait-for-reset on that exact worker and run.",
  inputSchema: { type: "object", properties: { view: { enum: ["activity"] }, owner: { type: "string" }, before: { type: "integer", minimum: 1 } }, additionalProperties: false },
};

type ShellThread = Extract<ChatMethods["orchestration.subscribeShell"]["event"], { kind: "thread.updated" }>["thread"];

export function projectWorkerThreads(
  projectBot: Pick<ChatProjection["thread"], "id" | "projectId">,
  threads: readonly ShellThread[],
) {
  return threads.filter((thread) =>
    thread.projectId === projectBot.projectId &&
    thread.lineage.parentThreadId === projectBot.id &&
    thread.lineage.relationshipToParent === "subagent" &&
    !thread.archivedAt && !thread.deletedAt && !thread.settledAt && thread.settledOverride !== "settled",
  ).toSorted((a, b) =>
    Number(Boolean(b.activeRunId)) - Number(Boolean(a.activeRunId)) ||
    String(b.updatedAt).localeCompare(String(a.updatedAt)),
  );
}

export function projectWorkerAssignments(projection: ChatProjection, threads: readonly ShellThread[]) {
  const tasks = projection.subagents
    .filter((task) => task.origin === "app_owned" && task.childThreadId)
    .toSorted((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return projectWorkerThreads(projection.thread, threads).map((thread) => {
    const assigned = tasks.filter((task) => task.childThreadId === thread.id);
    const pending = assigned.filter((task) => ["pending", "running", "waiting"].includes(task.status));
    return {
      threadId: thread.id,
      title: thread.title,
      status: thread.activityRunStatus ?? thread.status,
      activeRunId: thread.activeRunId,
      latestRunId: thread.latestRunId,
      branch: thread.branch,
      worktreePath: thread.worktreePath,
      ...(thread.lastErrorClass === "usage_limit" ? {
        usageLimit: {
          resetAt: thread.usageLimitResetAt ?? null,
          autoResume: thread.limitRecovery?.runId === thread.latestRunId &&
            thread.limitRecovery?.autoResume === true,
        },
      } : {}),
      assignments: (pending.length ? pending : assigned.slice(0, 1)).map((task) => ({
        taskId: task.id,
        status: task.status,
        title: task.title,
        request: task.prompt.slice(0, 400),
      })),
    };
  });
}

/** Keep a terminal run's elapsed time fixed even when the project is reopened days later. */
export function workerTiming(status: string, start?: string | null, end?: string | null) {
  const startMs = Date.parse(start ?? "");
  if (!Number.isFinite(startMs)) return {};
  if (["running", "in_progress", "starting", "waiting"].includes(status))
    return { timing: { startMs } };
  const endMs = Date.parse(end ?? "");
  return Number.isFinite(endMs) && endMs >= startMs ? { timing: { startMs, endMs } } : {};
}

export function workspaceWorkerState(store: Pick<Store, "get">, thread: ShellThread) {
  const parent = thread.lineage.parentThreadId;
  if (!parent || thread.lineage.relationshipToParent !== "subagent") return null;
  const closed = thread.deletedAt || thread.archivedAt || thread.settledAt || thread.settledOverride === "settled";
  const status = closed ? "closed" : thread.activityRunStatus ?? thread.status;
  const terminal = ["closed", "completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(status);
  const request = !terminal && thread.pendingRuntimeRequest?.kind;
  const attention = request === "user_input" ? "question" as const :
    request && ["command", "file-read", "file-change", "permission"].includes(request) ? "approval" as const : undefined;
  const stop = thread.latestRunId && (status === "cancelled" || status === "interrupted")
    ? store.get(`stopped-run:${thread.latestRunId}`) : null;
  const paused = typeof stop === "object" && stop?.threadId === thread.id && stop.stopMode === "pause";
  const heldQueueCount = !closed ? thread.heldQueueCount ?? 0 : 0;
  const instance = thread.modelSelection?.instanceId ?? thread.providerInstanceId;
  const driver = store.get("discovery")?.providers?.find((provider) => provider.providerInstanceId === instance)?.driverKind;
  const model = typeof thread.modelSelection?.model === "string" ? thread.modelSelection.model : undefined;
  return {
    projectId: thread.projectId, parent,
    run: {
      status: heldQueueCount > 0 && !paused && (status === "idle" || terminal) ? "queued" : status,
      title: thread.title?.slice(0, 200), activeRunId: closed ? null : thread.activeRunId,
      startedAt: closed ? null : thread.activityRunStartedAt ?? thread.latestRunStartedAt ?? null,
      ...workerTiming(status,
        thread.activityRunStartedAt ?? thread.latestRunStartedAt, thread.latestRunCompletedAt),
      ...(driver ? { driverKind: driver } : {}),
      ...(model ? { model } : {}),
      ...(attention ? { attention } : {}),
      ...(heldQueueCount ? { heldQueueCount } : {}),
      ...(paused ? { paused: true, runId: thread.latestRunId } : {}),
    },
  };
}

export type WorkspaceWorker = NonNullable<ReturnType<typeof workspaceWorkerState>>;

export function workspaceRuns(
  workers: ReadonlyMap<string, WorkspaceWorker>, projectId: string, roots: ReadonlySet<string>,
  ownerId: string, projectBot?: string,
) {
  const owner = workers.get(ownerId);
  const matches = owner?.projectId === projectId && roots.has(owner.parent) &&
    (!projectBot || projectBot === owner.parent);
  return {
    ownerRun: matches ? owner.run : null,
    contributor(threadId: string | undefined) {
      const worker = threadId ? workers.get(threadId) : undefined;
      return roots.size > 0 && (!owner || matches) && worker?.projectId === projectId && worker.parent === ownerId
        ? worker.run : null;
    },
  };
}

export function registeredProjectBotThreads(
  store: Pick<Store, "get">, actAs: Pick<ActAs, "threadIdsOf">, botId: string, projectId: string,
) {
  return actAs.threadIdsOf(botId).filter(id =>
    store.get(`project-bot-thread:${id}`) === botId &&
    store.get(`act-as-thread-project:${id}`) === projectId,
  );
}

/** Compact read-only evidence shared by project dispatch and the worker inventory. */
export function projectActivity(
  store: Store,
  actAs: Pick<ActAs, "threadOwner" | "threadIdsOf">,
  environmentId: string,
  thread: Pick<ChatProjection["thread"], "id" | "projectId">,
  threads: readonly ShellThread[],
) {
  const bot = actAs.threadOwner(thread.id);
  if (!bot?.projectBot || bot.id !== projectBotId(environmentId, thread.projectId) ||
      bot.projectId !== thread.projectId)
    throw new Error("The registered project bot changed before status inspection.");
  const roots = new Set(registeredProjectBotThreads(store, actAs, bot.id, thread.projectId));
  if (!roots.has(thread.id)) throw new Error("The project conversation registration changed.");

  const byId = new Map<string, WorkspaceWorker>();
  for (const row of threads) {
    const worker = workspaceWorkerState(store, row);
    if (worker) byId.set(row.id, worker);
  }
  const workspaces = [...roots].flatMap(root =>
    projectTeams(store, environmentId, thread.projectId, root).filter(board => !board.completed),
  );
  const active = (run: WorkspaceWorker["run"] | null) =>
    Boolean(run && (run.activeRunId || run.attention || run.paused ||
      ["preparing", "queued", "starting", "running", "waiting"].includes(run.status)));
  const owners = new Set(workspaces.map(board => board.owner));
  const workers = [...byId.entries()].filter(([id, row]) =>
    row.projectId === thread.projectId && roots.has(row.parent) && !owners.has(id) && active(row.run),
  );
  const limit = 12;
  const teams = workspaces.map(board => {
    const { ownerRun, contributor } = workspaceRuns(byId, thread.projectId, roots, board.owner, board.projectBot);
    const assignments = board.assignments
      .filter(task => task.status !== "withdrawn" && task.status !== "integrated")
      .map(task => ({
        id: task.id, title: task.title.slice(0, 200), recordedStatus: task.status,
        threadId: task.threadId, run: contributor(task.threadId),
      }));
    const rank = (task: typeof assignments[number]) => active(task.run) ? 2 :
      Number(task.recordedStatus === "ready" || task.recordedStatus === "applying");
    assignments.sort((a, b) => rank(b) - rank(a));
    return {
      rank: active(ownerRun) ? 2 : assignments[0] ? rank(assignments[0]) : 0,
      team: {
        title: projectTeamTitle(board).slice(0, 200), owner: board.owner, ownerRun,
        assignments: assignments.slice(0, limit), omittedAssignments: Math.max(0, assignments.length - limit),
      },
    };
  }).sort((a, b) => b.rank - a.rank);
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const dismissedRows = store.db
    .prepare(
      "SELECT value FROM settings WHERE key GLOB ? AND json_extract(value, '$.projectId') = ?",
    )
    .all(`dismissed-worker:${environmentId}:*`, thread.projectId) as { value: string }[];
  const dismissedByUser = dismissedRows
    .map((row) => {
      try {
        return JSON.parse(row.value) as {
          threadId: string;
          title: string;
          dismissedAt: string;
          note?: string;
        };
      } catch {
        return null;
      }
    })
    .filter(
      (item): item is { threadId: string; title: string; dismissedAt: string; note?: string } =>
        Boolean(item && Date.parse(item.dismissedAt) >= weekAgo),
    )
    .toSorted((a, b) => String(b.dismissedAt).localeCompare(String(a.dismissedAt)))
    .slice(0, 10)
    .map((item) => ({
      threadId: item.threadId,
      title: item.title.slice(0, 200),
      dismissedAt: item.dismissedAt,
      note:
        item.note ??
        "User deleted this worker thread because it is no longer needed. Forget it and do not follow up on it.",
    }));
  return {
    workers: workers.slice(0, limit).map(([threadId, row]) => ({ threadId, ...row.run })),
    omittedWorkers: Math.max(0, workers.length - limit),
    workspaces: teams.slice(0, limit).map(({ team }) => team),
    omittedWorkspaces: Math.max(0, teams.length - limit),
    ...(dismissedByUser.length ? { dismissedByUser } : {}),
  };
}

/** Inspect a result already delivered to this project bot without acknowledging it or waking work. */
export function projectWorkerReport(projection: ChatProjection, taskId: unknown) {
  const task = projection.subagents.find((item) =>
    item.id === taskId && item.origin === "app_owned" &&
    item.threadId === projection.thread.id && item.childThreadId,
  );
  if (!task) throw new Error("Choose a worker assignment from this project bot's thread.");
  return {
    taskId: task.id,
    childThreadId: task.childThreadId,
    status: task.status,
    workState: terminalRunStatuses.has(task.status) ? "result_available" : "working",
    summary: task.result,
    readOnly: true,
  };
}

export const projectBotId = (environmentId: string, projectId: string) =>
  `project-bot-${createHash("sha256")
    .update(JSON.stringify([environmentId, projectId]))
    .digest("hex")
    .slice(0, 24)}`;

export function projectBots(store: Pick<Store, "get">): Persona[] {
  const connection = store.get("connection");
  if (
    connection?.owner !== "tot" ||
    connection.environmentId !== store.get("chat-t3-runtime")?.environmentId
  )
    return [];
  return (store.get("discovery")?.projects ?? []).map((project) => {
    const identity = "repositoryIdentity" in project ? project.repositoryIdentity : null;
    const selfSource = isRecord(identity) && identity.canonicalKey === "github.com/hapwi/tot";
    return {
      id: projectBotId(connection.environmentId, project.id),
      name: project.title,
      projectId: project.id,
      projectBot: true,
      ...(selfSource ? { selfSource: true as const } : {}),
      description: selfSource ? "Develops Tot's application source in hapwi/tot." : `Owns work in ${project.title}.`,
      icon: null,
      color: "slate",
      routineIds: [],
      updatedAt: "",
      instructions: "",
    };
  });
}

/** Publish only the completed assignments named in this server-generated wake. */
export function projectWorkerDetailContext(projection: ChatProjection, input: ChatProjection["messages"][number], environmentId: string) {
  const wake = input.delegatedCompletion;
  if (!wake || input.createdBy !== "agent" || input.creationSource !== "server") return undefined;
  const records = [...new Set(wake.taskIds)].flatMap(id => {
    const task = projection.subagents.find(item => item.id === id);
    if (!task?.childThreadId || !task.completedAt || task.origin !== "app_owned" ||
        task.threadId !== projection.thread.id || task.runId !== wake.parentRunId ||
        task.completionDelivery?.state === "disposed" ||
        !["completed", "failed", "cancelled", "interrupted"].includes(task.status)) return [];
    const matches = (projection.contextTransfers ?? []).filter(row => row.type === "subagent_result" &&
      row.status === "consumed" && row.sourceThreadId === task.childThreadId &&
      row.targetThreadId === projection.thread.id && row.targetRunId === task.runId &&
      row.createdAt === task.completedAt);
    const runId = matches.length === 1 && matches[0]?.sourcePoint?.runId;
    if (!runId) return [];
    const text = task.result?.trim() ?? "";
    const title = task.title?.trim().slice(0, 200) || "Worker result";
    return [{ version: 1 as const, contextId: createHash("sha256").update(id).digest("hex"),
      label: title, kind: workerDetailKind, payload: {
        title, threadId: task.childThreadId, runId, environmentId, status: task.status,
        text: text.slice(0, 8000), truncated: text.length > 8000,
      } }];
  });
  return records.length ? { version: 1 as const, records: records.slice(0, 200) } : undefined;
}

/** A child-result run derives its authority from the actual originating input, not its result text. */
export function projectBotOriginRun(projection: ChatProjection, runId: string) {
  const seen = new Set<string>();
  while (!seen.has(runId)) {
    seen.add(runId);
    const run = projection.runs.find((candidate) => candidate.id === runId);
    if (!run) return undefined;
    const input = projection.messages.find((message) => message.id === run.userMessageId);
    const parent = input?.delegatedCompletion?.parentRunId ?? run.restartContinuationOfRunId;
    if (!parent) return run;
    runId = parent;
  }
}

export function projectBotBinding(
  store: Pick<Store, "get">,
  environmentId: string,
  projection: ChatProjection,
  runId: string,
): ReturnType<typeof actingFor> {
  const origin = projectBotOriginRun(projection, runId);
  if (!origin?.userMessageId) return null;
  const target = { environmentId, threadId: projection.thread.id };
  const latest = projection.messages.findLast(
    (message) =>
      message.role === "user" &&
      message.runId === origin.id &&
      !message.delegatedCompletion &&
      actingFor(store, { ...target, messageId: message.id }),
  );
  const binding = actingFor(store, {
    ...target,
    messageId: latest?.id ?? origin.userMessageId,
  });
  if (binding) return binding.projectId === projection.thread.projectId ? binding : null;

  // Native worker reports have a server-stamped sender. Derive their scope from
  // the exact accepted delegation, never from the report text or another live request.
  const input = projection.messages.find((message) => message.id === origin.userMessageId);
  if (input?.createdBy !== "agent" || !input.senderThreadId)
    return null;
  const source = input.notification?.source;
  if (
    (input.creationSource === "server" || input.creationSource === "mcp") &&
    source?.kind === "delegated_task" && "taskIds" in source
  ) {
    const task = projection.subagents.find((candidate) =>
      candidate.id === source.taskIds[0] && candidate.origin === "app_owned" &&
      candidate.threadId === target.threadId && candidate.childThreadId === input.senderThreadId,
    );
    const parent = projection.runs.find((run) => run.id === task?.runId);
    if (!parent || parent.ordinal >= origin.ordinal || store.get(`stopped-run:${parent.id}`))
      return null;
    return projectBotBinding(store, environmentId, projection, parent.id);
  }
  if (input.creationSource !== "mcp") return null;
  const owner = actingFor(store, { environmentId, threadId: input.senderThreadId });
  if (
    owner?.route !== "child" ||
    owner.projectId !== projection.thread.projectId ||
    !projection.subagents.some(
      (task) =>
        task.origin === "app_owned" &&
        task.threadId === target.threadId &&
        task.childThreadId === input.senderThreadId &&
        task.runId &&
        !store.get(`stopped-run:${task.runId}`) &&
        owner.dispatch === `project-bot-delegate:${task.id}`,
    )
  )
    return null;
  return owner;
}

export function projectBotRuns(projection: ChatProjection, anchorRunId: string) {
  const runIds = new Set([anchorRunId]);
  for (const run of projection.runs.toSorted((a, b) => a.ordinal - b.ordinal)) {
    const input = projection.messages.find((message) => message.id === run.userMessageId);
    const parent = input?.delegatedCompletion?.parentRunId ?? run.restartContinuationOfRunId;
    if (parent && runIds.has(parent)) runIds.add(run.id);
  }
  return projection.runs.filter((run) => runIds.has(run.id));
}

/** Keep the request open across detached children and the native result turns that consume them. */
export function projectBotOutcomeRun(projection: ChatProjection, anchorRunId: string) {
  const runs = projectBotRuns(projection, anchorRunId);
  if (runs.some((run) => !terminalRunStatuses.has(run.status))) return undefined;
  if (runs.some((run) => {
    const completion = run.delegatedCompletion;
    return completion?.disposition === "open" && completion.delivery &&
      !runs.some((member) => member.userMessageId === completion.delivery?.messageId);
  }))
    return undefined;
  if (
    projection.subagents.some((child) => {
      const parent = runs.find((run) => run.id === child.runId);
      if (
        !parent ||
        child.origin !== "app_owned" ||
        ["stopped", "disposed"].includes(parent.delegatedCompletion?.disposition ?? "")
      )
        return false;
      const delivery = child.completionDelivery;
      return (
        ["pending", "running", "waiting"].includes(child.status) ||
        (child.completionWake === "always" &&
          !["acknowledged", "delivered", "disposed"].includes(delivery?.state ?? ""))
      );
    })
  )
    return undefined;
  return runs.reduce<(typeof runs)[number] | undefined>(
    (latest, run) => (!latest || run.ordinal > latest.ordinal ? run : latest),
    undefined,
  );
}
