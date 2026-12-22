import { isUserMessageItem } from "./contracts.ts";
import { assignedOutcome } from "../../backend/packages/shared/src/totOutcome.ts";
import { workerDetailKind } from "../shared/project-worker-details.ts";
import { projectIdentity } from "./specialist-routing.ts";
import { createHash } from "node:crypto";
import type { ActAs, Persona } from "../act-as.ts";
import type { Store } from "../store.ts";
import type { DiscoveryRecord } from "../shared/settings.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import type { ChatProjection } from "./contracts.ts";
import { actingFor } from "../acting-for.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";
import { workerReasoning } from "../shared/reasoning-effort.ts";
import { projectWorkerWait, workerWaitKey, type WorkerWait } from "./project-worker-wait.ts";

export const projectWorkersTool: McpTool = {
  name: "tot_project_workers",
  description:
    "For worker activity, use view: activity across this registered project bot's conversations. With no arguments also get detailed records for your own conversation. Read status here instead of sending a worker a status prompt. Use tot_project_checkout for a confirmed checkout wait and handback, or tot_project_qa_wait for a busy QA simulator/build cache. Eligible workers continue at a verified provider reset, checkout handback or QA lease release. Never send a duplicate follow-up or change models without the user’s instruction.",
  inputSchema: { type: "object", properties: { view: { enum: ["activity"] } }, additionalProperties: false },
};

type ShellThread = Extract<ChatMethods["orchestration.subscribeShell"]["event"], { kind: "thread.updated" }>["thread"];

/** One fresh native inventory backs Main Tot and Live Voice's current project status. */
export function activeProjectWork(
  store: Pick<Store, "get">,
  snapshot: Pick<Awaited<ReturnType<import("./t3-client.ts").T3ChatClient["shellSnapshot"]>>, "projects" | "threads">,
  projectId?: string,
) {
  const projects = new Map(snapshot.projects.filter((project) => !project.deletedAt)
    .map((project) => [project.id, project.title] as const));
  if (projectId && !projects.has(projectId)) throw new Error("Choose a registered project on this Tot host.");
  let providers: DiscoveryRecord["providers"] | undefined;
  return snapshot.threads.flatMap((thread) => {
    const project = projects.get(thread.projectId);
    if (!project || (projectId && thread.projectId !== projectId) ||
        thread.archivedAt || thread.deletedAt || thread.settledAt || thread.settledOverride === "settled" ||
        thread.id.startsWith("tot-chat:")) return [];
    const status = thread.activityRunStatus ?? thread.status;
    if (!["pending", "queued", "preparing", "starting", "running", "in_progress", "waiting"].includes(status) ||
        (status === "queued" && thread.heldQueueCount)) return [];
    providers ??= store.get("discovery")?.providers ?? [];
    const worker = workspaceWorkerState(store, thread, providers);
    return [{
      threadId: thread.id, runId: thread.activeRunId, projectId: thread.projectId,
      project, title: thread.title?.slice(0, 180) || "Untitled work", status,
      kind: thread.id.startsWith("tot-project-bot:") ? "project-bot" as const : "worker" as const,
      ...(worker?.run.reasoningLabel ? { reasoning: worker.run.reasoningLabel } : {}),
      // A run blocked on a prompt is not making progress; say so instead of "still running".
      ...(thread.pendingRuntimeRequest
        ? { blockedOn: thread.pendingRuntimeRequest.kind === "user_input"
            ? "A question in the project thread"
            : `${thread.pendingRuntimeRequest.kind} approval in the project thread` }
        : {}),
    }];
  });
}

/** Recent observed outcomes, distinct from verification that the requested work shipped. */
export function recentProjectRuns(
  snapshot: Pick<Awaited<ReturnType<import("./t3-client.ts").T3ChatClient["shellSnapshot"]>>, "projects" | "threads" | "archivedThreads">,
  projectId: string,
) {
  const title = snapshot.projects.find((project) => project.id === projectId && !project.deletedAt)?.title;
  if (!title) return [];
  return [...snapshot.threads, ...(snapshot.archivedThreads ?? [])]
    .filter((thread) => thread.projectId === projectId && !thread.deletedAt && !thread.activeRunId &&
      thread.lineage.relationshipToParent === "subagent" && thread.latestRunId && thread.latestRunCompletedAt)
    .sort((a, b) => String(b.latestRunCompletedAt).localeCompare(String(a.latestRunCompletedAt)))
    .map((thread) => ({
      threadId: thread.id, runId: thread.latestRunId, project: title, title: thread.title.slice(0, 180),
      status: terminalRunStatuses.has(thread.status) ? thread.status : "ended",
      endedAt: thread.latestRunCompletedAt,
    }));
}

// Only send the display name of the checkout to Activity, never its absolute path.
function workerCheckout(thread: ShellThread) {
  const worktree = thread.worktreePath?.split(/[\\/]/u).filter(Boolean).at(-1);
  return {
    ...(thread.branch ? { branch: thread.branch } : {}),
    ...(worktree ? { worktree } : {}),
  };
}

export function settledWorkerShell(
  thread: ShellThread,
  store?: Pick<Store, "get">,
  live?: WorkspaceWorker["run"],
  providers?: DiscoveryRecord["providers"],
) {
  const settled = Boolean(thread.settledAt || thread.settledOverride === "settled");
  if (thread.archivedAt || thread.deletedAt ||
      (!settled && (!live || live.activeRunId || live.attention || live.paused || live.snooze ||
        activeWorkerStatuses.includes(live.status))) ||
      thread.lineage.relationshipToParent !== "subagent" || !thread.lineage.parentThreadId)
    return null;
  return {
    threadId: thread.id,
    projectId: thread.projectId,
    parentThreadId: thread.lineage.parentThreadId,
    title: thread.title || "Worker thread",
    ...workerCheckout(thread),
    settledAt: thread.settledAt ?? thread.updatedAt,
    finishedAtMs: Date.parse(thread.latestRunCompletedAt ?? thread.settledAt ?? thread.updatedAt),
    ...workerTiming("closed", thread.latestRunStartedAt, thread.latestRunCompletedAt),
    settled,
    status: thread.status === "failed" && thread.lastErrorClass === "usage_limit" ? "usage-limit" : thread.status,
    model: thread.displayedRunModel ?? thread.modelSelection?.model ?? null,
    ...(live?.reasoningLabel ? { reasoningLabel: live.reasoningLabel } : {}),
    driverKind: (providers ?? store?.get("discovery")?.providers)?.find((provider) =>
      provider.providerInstanceId === (thread.displayedRunProviderInstanceId ?? thread.modelSelection?.instanceId ?? thread.providerInstanceId))?.driverKind,
  };
}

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
      providerInstanceId: thread.displayedRunProviderInstanceId ?? thread.providerInstanceId,
      model: thread.displayedRunModel ?? thread.modelSelection?.model,
      ...(thread.pendingRuntimeRequest ? { pendingRequest: {
        id: thread.pendingRuntimeRequest.id, kind: thread.pendingRuntimeRequest.kind,
      } } : {}),
      ...(thread.heldQueueCount ? { heldQueueCount: thread.heldQueueCount } : {}),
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
        ...(task.workerDelivery ? { delivery: task.workerDelivery } : {}),
        title: task.title,
        request: assignedOutcome(task.prompt)?.plan.goal ?? task.prompt.slice(0, 400),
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

function workspaceWorkerActivity(store: Pick<Store, "get">, thread: ShellThread) {
  const closed = thread.deletedAt || thread.archivedAt || thread.settledAt || thread.settledOverride === "settled";
  const nativeStatus = closed ? "closed" : thread.activityRunStatus ?? thread.status;
  const terminal = ["closed", "completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(nativeStatus);
  const request = !terminal && thread.pendingRuntimeRequest?.kind;
  const attention = request === "user_input" ? "question" as const :
    request && ["command", "file-read", "file-change", "permission"].includes(request) ? "approval" as const : undefined;
  const stop = !closed && thread.latestRunId
    ? store.get(`stopped-run:${thread.latestRunId}`) : null;
  const paused = typeof stop === "object" && stop?.threadId === thread.id && stop.stopMode === "pause" &&
    (thread.activeRunId === thread.latestRunId || nativeStatus === "interrupted" || nativeStatus === "cancelled");
  const heldQueueCount = !closed ? thread.heldQueueCount ?? 0 : 0;
  const wait = nativeStatus === "completed" && !thread.activeRunId && !thread.pendingRuntimeRequest &&
      !thread.pendingBackgroundTasks?.length && !heldQueueCount
    ? projectWorkerWait(store, store.get("chat-t3-runtime")?.environmentId, thread) : undefined;
  const snooze = !closed && !thread.activeRunId && !thread.pendingRuntimeRequest && !stop && !heldQueueCount
    ? workerSnooze(thread) ?? (wait ? { kind: wait.qa ? "qa" as const : "checkout" as const, autoResume: true } : undefined)
    : undefined;
  return {
    closed, nativeStatus, attention, paused, heldQueueCount, snooze,
    activeRunId: closed ? null : thread.activeRunId,
    status: heldQueueCount > 0 && !paused && (nativeStatus === "idle" || terminal) ? "queued" : nativeStatus,
  };
}

function workerSnooze(thread: ShellThread) {
  const until = thread.snoozedUntil && Date.parse(thread.snoozedUntil) > Date.now()
    ? thread.snoozedUntil : undefined;
  if (thread.lastErrorClass === "usage_limit" && thread.status === "failed" && thread.latestRunId) {
    const reset = thread.usageLimitResetAt;
    const resetAt = reset && Date.parse(reset) > Date.parse(thread.latestRunCompletedAt ?? thread.updatedAt)
      ? reset : undefined;
    const autoResume = Boolean(resetAt && thread.limitRecovery?.runId === thread.latestRunId &&
      thread.limitRecovery.resetAt === resetAt && thread.limitRecovery.autoResume);
    return { kind: "usage-limit" as const, until, resetAt, autoResume };
  }
  return until ? { kind: "manual" as const, until } : undefined;
}

function workspaceWorkerRun(
  thread: ShellThread,
  activity: ReturnType<typeof workspaceWorkerActivity>,
  providers: DiscoveryRecord["providers"] | undefined,
) {
  const { closed, nativeStatus, status, activeRunId, heldQueueCount, attention, paused, snooze } = activity;
  const instance = thread.displayedRunProviderInstanceId ?? thread.modelSelection?.instanceId ?? thread.providerInstanceId;
  const provider = providers?.find((candidate) => candidate.providerInstanceId === instance);
  const driver = provider?.driverKind;
  const model = thread.displayedRunModel ?? thread.modelSelection?.model;
  const selected = thread.modelSelection;
  const reasoning = workerReasoning(selected && model === selected.model && instance === selected.instanceId
    ? selected.options : undefined, provider?.models?.find((candidate) => candidate.id === model));
  const reasoningLabel = reasoning?.effort && reasoning.label;
  return {
    ...workerCheckout(thread),
    status, title: thread.title?.slice(0, 200), activeRunId,
    startedAt: closed ? null : thread.activityRunStartedAt ?? thread.latestRunStartedAt ?? null,
    ...workerTiming(nativeStatus,
      thread.activityRunStartedAt ?? thread.latestRunStartedAt, thread.latestRunCompletedAt),
    ...(driver ? { driverKind: driver } : {}),
    ...(model ? { model } : {}),
    ...(reasoningLabel ? { reasoningLabel } : {}),
    ...(attention ? { attention } : {}),
    ...(heldQueueCount ? { heldQueueCount } : {}),
    ...(snooze ? { snooze, runId: thread.latestRunId } : {}),
    ...(paused ? { paused: true, runId: thread.latestRunId } : {}),
  };
}

export function workspaceWorkerState(
  store: Pick<Store, "get">,
  thread: ShellThread,
  providers?: DiscoveryRecord["providers"],
) {
  const parent = thread.lineage.parentThreadId;
  if (!parent || thread.lineage.relationshipToParent !== "subagent") return null;
  return {
    projectId: thread.projectId, parent,
    ...(thread.pullRequests?.length ? { pullRequests: thread.pullRequests
      .filter(pr => pr.source !== "stack-dismissed")
      .map(({ host, repository, number, linkedAt, url, snapshot }) => ({
        host, repository, number, linkedAt, url,
        ...(snapshot ? { state: snapshot.state, title: snapshot.title, isDraft: snapshot.isDraft,
          updatedAt: snapshot.updatedAt, syncedAt: snapshot.syncedAt, checksState: snapshot.checksState } : {}),
        ...(snapshot?.state === "merged" ? { mergedAt: snapshot.mergedAt ?? snapshot.updatedAt ?? snapshot.syncedAt } : {}),
      })) } : {}),
    run: workspaceWorkerRun(thread, workspaceWorkerActivity(store, thread), providers ?? store.get("discovery")?.providers),
  };
}

export type WorkspaceWorker = NonNullable<ReturnType<typeof workspaceWorkerState>>;

const activeWorkerStatuses = ["preparing", "queued", "starting", "running", "waiting"];

function countsAsActiveSubagent({ status, paused, heldQueueCount }: Pick<WorkspaceWorker["run"], "status" | "paused" | "heldQueueCount">) {
  return activeWorkerStatuses.includes(status) && !paused && !(status === "queued" && heldQueueCount);
}

// Include finished runs with open reviews without counting them as running workers.
export function activeProjectOwners(store: Pick<Store, "get">, lead: ShellThread, threads: readonly ShellThread[]) {
  const active = [], reviews = [];
  for (const row of threads) {
    if (row.projectId !== lead.projectId || row.lineage?.relationshipToParent !== "subagent" ||
        row.lineage.parentThreadId !== lead.id) continue;
    const state = workspaceWorkerActivity(store, row);
    if (state.closed || state.attention || state.snooze || state.heldQueueCount || state.paused ||
        (row.latestRunId && store.get(`stopped-run:${row.latestRunId}`))) continue;
    const owner = { threadId: row.id, title: row.title?.slice(0, 120), status: state.status };
    if (activeWorkerStatuses.includes(state.status)) {
      active.push(owner);
      if (active.length === 8) break;
    } else if (state.status === "completed" && reviews.length < 8) {
      const open = row.pullRequests?.filter(pr => pr.source !== "stack-dismissed" && pr.snapshot?.state === "open");
      if (open?.length) reviews.push({ ...owner, openPullRequests: open.slice(0, 4).map(pr => pr.url) });
    }
  }
  return [...active, ...reviews].slice(0, 8);
}

export function activeSubagentCounts(workers: ReadonlyMap<string, WorkspaceWorker> | null) {
  const counts = new Map<string, number>();
  for (const child of workers?.values() ?? []) {
    if (workers?.get(child.parent)?.projectId === child.projectId && countsAsActiveSubagent(child.run))
      counts.set(child.parent, (counts.get(child.parent) ?? 0) + 1);
  }
  return counts;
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

  const limit = 12;
  const visible: { row: ShellThread; activity: ReturnType<typeof workspaceWorkerActivity> }[] = [];
  let eligible = 0;
  for (const row of threads) {
    const parent = row.lineage.parentThreadId;
    if (row.projectId !== thread.projectId || row.lineage.relationshipToParent !== "subagent" ||
        !parent || !roots.has(parent)) continue;
    const activity = workspaceWorkerActivity(store, row);
    if (!activity.activeRunId && !activity.attention && !activity.paused && !activity.snooze &&
        !activeWorkerStatuses.includes(activity.status)) continue;
    eligible++;
    if (visible.length < limit) visible.push({ row, activity });
  }
  const counts = new Map(visible.map(({ row }) => [row.id, 0]));
  if (counts.size) {
    for (const row of threads) {
      const parent = row.lineage.parentThreadId;
      if (row.projectId === thread.projectId && row.lineage.relationshipToParent === "subagent" &&
          parent && counts.has(parent) && countsAsActiveSubagent(workspaceWorkerActivity(store, row)))
        counts.set(parent, counts.get(parent)! + 1);
    }
  }
  const providers = visible.length ? store.get("discovery")?.providers : undefined;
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
    workers: visible.map(({ row, activity }) => {
      const count = counts.get(row.id);
      return { threadId: row.id, ...workspaceWorkerRun(row, activity, providers), ...(count ? { activeSubagentCount: count } : {}) };
    }),
    omittedWorkers: eligible - visible.length,
    ...(dismissedByUser.length ? { dismissedByUser } : {}),
  };
}

/** Inspect a result already delivered to this project bot without acknowledging it or waking work. */
export function projectWorkerReport(
  projection: ChatProjection, taskId: unknown, store?: Pick<Store, "get">, environmentId?: string,
) {
  const task = projection.subagents.find((item) =>
    item.id === taskId && item.origin === "app_owned" &&
    item.threadId === projection.thread.id && item.childThreadId,
  );
  if (!task) throw new Error("Choose a worker assignment from this project bot's thread.");
  const wait = store && environmentId && task.childThreadId &&
    store.get<WorkerWait>(workerWaitKey(environmentId, task.childThreadId));
  if (wait && wait.taskId === task.id &&
      projectWorkerWait(store!, environmentId, {
        id: task.childThreadId!, latestRunId: wait.runId, projectId: projection.thread.projectId,
        lineage: { parentThreadId: projection.thread.id, relationshipToParent: "subagent",
          rootThreadId: projection.thread.id },
      })) {
    return {
      taskId: task.id, childThreadId: task.childThreadId, status: "waiting",
      workState: "waiting_for_resource",
      ...(wait.qa ? { resource: "qa" } : { resource: "checkout", blockingThreadId: wait.blockingThreadId }),
      latestTurnStatus: task.status, summary: task.result, readOnly: true,
    };
  }
  const hasResult = terminalRunStatuses.has(task.status);
  return {
    taskId: task.id,
    childThreadId: task.childThreadId,
    status: task.status,
    workState: hasResult ? "result_available" : "working",
    summary: task.result,
    ...(hasResult && task.nativeFailureEvidence ? { nativeFailureEvidence: task.nativeFailureEvidence } : {}),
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
    const { selfSource, folder, repository } = projectIdentity(project);
    return {
      id: projectBotId(connection.environmentId, project.id),
      name: project.title,
      projectId: project.id,
      projectBot: true,
      ...(selfSource ? { selfSource: true as const } : {}),
      ...(folder || repository
        ? { projectIdentity: { ...(folder ? { folder } : {}), ...(repository ? { repository } : {}) } }
        : {}),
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
  const target = { environmentId, threadId: projection.thread.id };
  const messagesById = new Map(projection.messages.map((message) => [message.id, message]));
  const sourceBinding = (messageId: string) => {
    const binding = actingFor(store, { ...target, messageId });
    return binding?.projectId === projection.thread.projectId ? binding : null;
  };
  let run = projection.runs.find((candidate) => candidate.id === runId);
  while (run?.userMessageId && !store.get(`stopped-run:${run.id}`)) {
    const current = run;
    const input = current.userMessageId ? messagesById.get(current.userMessageId) : undefined;
    const isBoundInput = (message: ChatProjection["messages"][number] | undefined) =>
      message?.role === "user" && message.runId === current.id && !message.delegatedCompletion &&
      actingFor(store, { ...target, messageId: message.id });
    let latestItem: { id: string; ordinal: number } | undefined;
    for (const item of projection.turnItems) {
      if (isUserMessageItem(item) && item.runId === current.id &&
          (!latestItem || item.ordinal > latestItem.ordinal) && isBoundInput(messagesById.get(item.messageId)))
        latestItem = { id: item.messageId, ordinal: item.ordinal };
    }
    const messageId = latestItem?.id ?? projection.messages.findLast(isBoundInput)?.id ?? current.userMessageId;
    const binding = actingFor(store, { ...target, messageId });
    if (binding) return binding.projectId === projection.thread.projectId ? binding : null;

    let parentId = input?.delegatedCompletion?.parentRunId ?? current.restartContinuationOfRunId;
    // A later steer can share the same provider run. When V2 persisted the
    // dispatch input, never borrow a newer input's authority for its results.
    if (input?.delegatedCompletion && parentId) {
      const tasks = input.delegatedCompletion.taskIds.map(id => projection.subagents.find(task =>
        task.id === id && task.runId === parentId && task.threadId === target.threadId &&
        task.origin === "app_owned" && task.childThreadId && task.completionDelivery?.state !== "disposed"));
      const pinned = tasks.find(task => task?.workerInputId)?.workerInputId;
      if (typeof pinned === "string") {
        if (!projection.runs.some(parent => parent.id === parentId && parent.ordinal < current.ordinal) ||
            store.get(`stopped-run:${parentId}`) || tasks.some(task => task?.workerInputId !== pinned)) return null;
        return sourceBinding(pinned);
      }
    }
    const source = input?.notification?.source;
    if (
      !parentId &&
      input?.createdBy === "agent" &&
      (input.creationSource === "server" || input.creationSource === "mcp") &&
      source?.kind === "delegated_task" && Array.isArray(source.taskIds) && source.taskIds.length === 1
    ) {
      const childThreadId = input.senderThreadId ??
        (input.creationSource === "server" && input.notification?.outcome === "updated"
          ? source.childThreadId : undefined);
      if (!childThreadId || typeof childThreadId !== "string") return null;
      const [taskId] = source.taskIds;
      const task = projection.subagents.find((candidate) =>
        candidate.id === taskId && candidate.origin === "app_owned" &&
        candidate.threadId === target.threadId && candidate.childThreadId === childThreadId &&
        candidate.completionDelivery?.state !== "disposed",
      );
      if (!task?.runId) return null;
      const parent = projection.runs.find((candidate) => candidate.id === task.runId &&
        candidate.ordinal < current.ordinal);
      if (!parent || store.get(`stopped-run:${parent.id}`)) return null;
      if (typeof task.workerInputId === "string") return sourceBinding(task.workerInputId);
      const assignment = actingFor(store, { environmentId, threadId: childThreadId });
      if (assignment?.route === "child" && assignment.projectId === projection.thread.projectId &&
          assignment.dispatch === `project-bot-delegate:${task.id}`)
        return assignment;
      parentId = parent.id;
    }
    if (parentId) {
      run = projection.runs.find((candidate) => candidate.id === parentId && candidate.ordinal < current.ordinal);
      continue;
    }
    if (input?.createdBy !== "agent") return null;
    if (input.creationSource !== "mcp" || !input.senderThreadId) return null;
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
  return null;
}

export function projectBotRuns(projection: ChatProjection, anchorRunId: string) {
  const runIds = new Set([anchorRunId]);
  const inputs = new Map(projection.messages.map(message => [message.id, message]));
  for (const run of projection.runs.toSorted((a, b) => a.ordinal - b.ordinal)) {
    const input = inputs.get(run.userMessageId);
    const parent = input?.delegatedCompletion?.parentRunId ?? run.restartContinuationOfRunId;
    if (parent && runIds.has(parent)) runIds.add(run.id);
  }
  return projection.runs.filter((run) => runIds.has(run.id));
}

/** Keep the request open across detached children and the native result turns that consume them. */
export function projectBotOutcomeRun(projection: ChatProjection, anchorRunId: string) {
  const runs = projectBotRuns(projection, anchorRunId);
  if (runs.some((run) => !terminalRunStatuses.has(run.status))) return undefined;
  const consumed = new Set(runs.map(run => run.userMessageId));
  if (runs.some((run) => {
    const completion = run.delegatedCompletion;
    return completion?.disposition === "open" && completion.delivery &&
      !consumed.has(completion.delivery.messageId);
  }))
    return undefined;
  const parents = new Map(runs.map(run => [run.id, run]));
  if (
    projection.subagents.some((child) => {
      const parent = child.runId ? parents.get(child.runId) : undefined;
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
