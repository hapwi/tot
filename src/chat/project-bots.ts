import { createHash } from "node:crypto";
import type { Persona } from "../act-as.ts";
import type { Store } from "../store.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import type { ChatProjection } from "./contracts.ts";
import { actingFor } from "../acting-for.ts";
import { briefingGuidance } from "../shared/briefing.ts";
import { workerUiGuidance } from "../hapstack-context.ts";

const worktreeGuidance =
  "Keep related work with its current worker. Inspect its result and use t3_thread_send in auto mode with just the correction, including when its last turn finished. Use a separate worktree for a genuinely independent writer on committed source. Read-only work may inspect the live checkout. Use the checkout behind the preview and preserve unrelated edits, unpublished prerequisites and running servers. Integrate and verify the combined result. Then settle the finished worker. A settled thread stays in history and worktree cleanup is separate. For an integrated worktree, call tot_worktree_cleanup for a Yes/No card. Use auto only for a quick one-off with one worker whose commit is already in the integration checkout. Pass the integration thread ID when another thread owns that checkout. Keep the worktree if cleanup is refused.";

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
    instructions: `You lead ${JSON.stringify(project.title)} and reply directly to the user. Read the repository rules. Handle small fixes yourself when the checkout is free and the project permits it. Use native delegate_task in async mode for independent implementation that benefits from a separate worker. Wait for its native result. Own project shell requests and use tot_terminal for managed services, checking its output before reporting readiness. Run previews in the checkout they serve. Verify the outcome and keep going until it is done or needs a decision. Use tot_message_tot for cross-project decisions and real blockers. Preserve the user’s scope, stops and approval gates.\n\n${worktreeGuidance}\n\n${briefingGuidance}\n\n${workerUiGuidance}`,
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
  return binding?.projectId === projection.thread.projectId ? binding : null;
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
