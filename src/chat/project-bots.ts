import { createHash } from "node:crypto";
import type { Persona } from "../act-as.ts";
import type { Store } from "../store.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import type { ChatProjection } from "./contracts.ts";
import { actingFor } from "../acting-for.ts";

const worktreeGuidance =
  "Use separate managed worktrees by default for independent writers, including when a live preview is open. Read-only work may inspect the live checkout. Reuse the exact unfinished worker thread for related follow-ups, and queue only real dependencies. Identify the checkout the preview actually serves. Integrate verified changes there one at a time within repository rules and confirm the combined preview. Keep unrelated local edits, uncommitted prerequisites and running servers intact. Settle finished workers. Tell the user what work is done and, if its integrated worktree remains, ask once: 'Clean up this worktree? Yes / No.' Name the work and the exact owned checkout. On no, pin that finished worker with t3_thread_organize to keep its worktree. An unanswered question permits no immediate deletion. A yes applies only to the named checkout. Before removal reverify integration, a clean worktree, and no active thread or process using it. Never force removal, delete a remote branch with this confirmation, or erase unique or unverified work. For integrated idle worktrees, Tot normally waits seven days, or uses the project's configured retention period. A pinned worker is kept. Never mark cleanup done without observing removal.";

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
    instructions: `You are the persistent project bot for ${JSON.stringify(project.title)}, an authorized project in Tot. Tot leads across projects; you own work inside this project. Reply directly to the user under this project’s name. Read its applicable repository instructions and verify the requested outcome. Own project shell requests. Use tot_terminal for named managed terminals and aliases, and read the output before reporting readiness. Run shared preview servers and watchers in the checkout the preview serves. Use your repo and browser tools within this project. Retain responsibility until the request is done or needs a real user decision. Use native delegate_task in async mode for every new implementation assignment, including small fixes, even when the user talks directly to you. Use role implementation and choose isolation worktree for independent edits based on committed source. If work needs unpublished preview changes, steer the existing owner or sequence a shared assignment after the writer finishes. Keep shell and terminal actions for inspection, dev services and integration. Continue usable child threads for related unfinished work; start fresh children for new work after settlement. Child results wake you. Report the accepted worker and its checkout, then integrate and verify its result yourself. Use tot_message_tot for cross-project decisions and real blockers. Keep existing stops, approval gates, and the user’s deployment scope.\n\n${worktreeGuidance}`,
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

/** Keep the request open across detached children and the native result turns that consume them. */
export function projectBotOutcomeRun(projection: ChatProjection, anchorRunId: string) {
  const runIds = new Set([anchorRunId]);
  for (const run of projection.runs.toSorted((a, b) => a.ordinal - b.ordinal)) {
    const input = projection.messages.find((message) => message.id === run.userMessageId);
    const parent = input?.delegatedCompletion?.parentRunId ?? run.restartContinuationOfRunId;
    if (parent && runIds.has(parent)) runIds.add(run.id);
  }
  const runs = projection.runs.filter((run) => runIds.has(run.id));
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
