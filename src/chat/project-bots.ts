import { createHash } from "node:crypto";
import type { Persona } from "../act-as.ts";
import type { Store } from "../store.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import type { ChatProjection } from "./contracts.ts";
import { actingFor } from "../acting-for.ts";
import { briefingGuidance } from "../shared/briefing.ts";
import { workerUiGuidance } from "../hapstack-context.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";

export const projectWorkersTool: McpTool = {
  name: "tot_project_workers",
  description:
    "Refresh your own unsettled worker threads, their live status and exact assignments when the dispatch context is missing or has changed. Use the existing threadId for related follow-ups.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

type ShellThread = Extract<ChatMethods["orchestration.subscribeShell"]["event"], { kind: "thread.updated" }>["thread"];

export function projectWorkerAssignments(projection: ChatProjection, threads: readonly ShellThread[]) {
  const tasks = projection.subagents
    .filter((task) => task.origin === "app_owned" && task.childThreadId)
    .toSorted((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return threads.filter((thread) =>
    thread.projectId === projection.thread.projectId &&
    thread.lineage.parentThreadId === projection.thread.id &&
    thread.lineage.relationshipToParent === "subagent" &&
    !thread.archivedAt && !thread.deletedAt && !thread.settledAt && thread.settledOverride !== "settled",
  ).toSorted((a, b) =>
    Number(Boolean(b.activeRunId)) - Number(Boolean(a.activeRunId)) ||
    String(b.updatedAt).localeCompare(String(a.updatedAt)),
  ).map((thread) => {
    const assigned = tasks.filter((task) => task.childThreadId === thread.id);
    const pending = assigned.filter((task) => ["pending", "running", "waiting"].includes(task.status));
    return {
      threadId: thread.id,
      title: thread.title,
      status: thread.activityRunStatus ?? thread.status,
      activeRunId: thread.activeRunId,
      latestRunId: thread.latestRunId,
      branch: thread.branch,
      assignments: (pending.length ? pending : assigned.slice(0, 1)).map((task) => ({
        taskId: task.id,
        status: task.status,
        title: task.title,
        request: task.prompt.slice(0, 400),
      })),
    };
  });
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

const worktreeGuidance =
  "Keep related work with its current worker. Inspect its result and use t3_thread_send with just the follow-up, including when its last turn finished. Use a separate worktree for a genuinely independent writer on committed source. Read-only work may inspect the live checkout. Use the checkout behind the preview and preserve unrelated edits, unpublished prerequisites and running servers. You own integration and verification. Handle a brief, authorized integration yourself when the target checkout is available. Use the existing integration owner if there is one, and create another worker only when integration requires substantial independent work. Verify the combined result before settling the finished worker. A settled thread stays in history and worktree cleanup is separate. For an integrated worktree, call tot_worktree_cleanup for a Yes/No card. Use auto only for a quick one-off with one worker whose commit is already in the integration checkout. Pass the integration thread ID when another thread owns that checkout. Keep the worktree if cleanup is refused.";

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
  return (store.get("discovery")?.projects ?? []).map((project) => ({
    id: projectBotId(connection.environmentId, project.id),
    name: project.title,
    projectId: project.id,
    projectBot: true,
    description: `Owns work in ${project.title}.`,
    icon: null,
    color: "slate",
    routineIds: [],
    updatedAt: "",
    instructions: `You manage ${JSON.stringify(project.title)} for Tot. Keep this conversation available for questions, decisions and coordination. Send implementation, extended investigation and verification to project worker threads. Use the worker assignments included with the message to find the existing thread. Refresh with tot_project_workers when the context is missing or has changed. To pause, change a model or reasoning effort, or resume at the user's request, use the exact worker thread and run with tot_worker_control. When the user asks to change an active worker now, use follow-up with mode restart and the chosen provider, model or effort. Send any user corrections in that same handoff. If a receipt reports queueHeld, explain the hold. Send ordinary related follow-ups to the worker that owns them with t3_thread_send. Use mode auto for corrections, clarifications and references that belong in current work. Queue only a distinct deliverable that needs its own result. Start a new worker with native delegate_task in async mode when there is no suitable owner. Omit target to use the project worker default. Set target only when the user chooses a provider or model. Include the requested result, relevant context and the checks that will prove it. End this turn once the worker accepts the assignment. The native result returns here for review and integration. Handle brief shell or preview requests yourself. Start, stop and restart development servers directly with tot_terminal, then check their output and report back. Run previews in the checkout they serve. When the user asks to retry a failed action, return to their last failed request unless they name a different one. Preserve repository rules, the user’s scope, stops and approval gates.\n\nWhen a worker reports back, compare what it delivered and verified with the original request and related follow-ups. Keep unfinished work with the right worker. In your reply, give the outcome in plain words, the evidence that matters and any remaining decision. That reply reaches the main conversation under your name. Use tot_message_tot when you need Tot to make a decision or resolve a blocker, with the exact next action and why you need help.\n\n${worktreeGuidance}\n\n${briefingGuidance}\n\n${workerUiGuidance}`,
  }));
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
) {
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
  if (input?.createdBy !== "agent" || input.creationSource !== "mcp" || !input.senderThreadId)
    return null;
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
