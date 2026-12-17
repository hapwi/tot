import { createHash } from "node:crypto";
import type { PendingInput } from "../native-viewers/src/lib/api.ts";
import type { ReadStore, Store } from "./store.ts";
import { taskAcceptanceScope, taskHasLiveWorker, taskRows, userTaskDismissal } from "./task-acceptance.ts";
import { brief, humanText, sameText } from "./work-labels.ts";
import { FINISHED, workSummary } from "./work-summary.ts";

type Target = { kind: "pull-request"; url: string } | { kind: "worker"; threadId: string };
type Category = "blocked" | "held" | "review";
type ProjectRoute = { projectId: string; botId: string; threadId: string | null };
type Retry = { kind: "project-chat"; botId: string; threadId: string } | { kind: "unavailable"; reason: string };
type AttentionControls = {
  revision: string;
  dismiss: { kind: "available" } | { kind: "unavailable"; reason: string };
  retry: Retry;
};

export type UnfinishedWork = {
  id: string;
  title: string;
  status: string;
  reason: string;
  projectId?: string;
  target?: Target;
  category?: Category;
  controls?: AttentionControls;
};

export function unfinishedWork(
  store: ReadStore,
  pending: PendingInput[],
  environmentId: string | undefined,
  projectIds: ReadonlySet<string>,
  now = Date.now(),
  routes?: ReadonlyArray<ProjectRoute>,
): UnfinishedWork[] {
  const plan = store.get("ordered-work")?.items ?? [];
  const cards = store.get("pull-request-cards", []);
  return workSummary(store, pending, now, true).items.flatMap((task) => {
    if (task.dismissedAt || FINISHED.has(task.state)) return [];
    const workIds = new Set(task.workIds);
    const planItems = plan.filter((item) =>
      item.workId ? workIds.has(item.workId) : task.id === `ordered:${item.id}`,
    );
    const held = planItems.find((item) => item.gate === "deferred");
    if (task.state === "needs-input") return [];
    let status: string | undefined;
    if (task.state === "held" && task.label !== "Stopped") status = task.label;
    else if (task.state === "blocked" || task.state === "budget-wait") status = task.label;
    else if (held && task.isWorking) status = "On hold";
    else if (task.blocked && task.state !== "failed" && task.state !== "held") status = "Blocked";
    else if (task.state === "ready-to-test" && (task.review || task.statusOverride))
      status = "In review";
    if (!status) return [];
    const projectEvidence = new Set(
      [
        task.projectId,
        ...planItems.flatMap((item) => item.projectIds ?? []),
        ...task.threads.map((thread) => thread.projectId),
      ].filter((id): id is string => !!id),
    );
    if (
      [...projectEvidence].some((id) => !projectIds.has(id)) ||
      task.threads.some((thread) => !environmentId || thread.environmentId !== environmentId)
    )
      return [];
    const threads = task.threads.filter(
      (thread) => !store.get(`dismissed-worker:${environmentId}:${thread.threadId}`),
    );
    if (task.threads.length && !threads.length) return [];

    // PRs are navigation evidence for a task already in the list, never a reason to add it.
    const urls = new Set<string>();
    for (const card of cards) {
      if (card.state !== "open" || !environmentId) continue;
      const links = card.associations ?? [
        {
          workId: card.workId,
          threadId: card.linkedThreadId,
          environmentId: card.linkedEnvironmentId,
          projectId: undefined,
        },
      ];
      if (
        !links.some(
          (link) =>
            workIds.has(link.workId) &&
            link.environmentId === environmentId &&
            link.threadId &&
            (!link.projectId || projectIds.has(link.projectId)) &&
            !store.get(`dismissed-worker:${environmentId}:${link.threadId}`),
        )
      )
        continue;
      if (!URL.canParse(card.url)) continue;
      const url = new URL(card.url);
      if (url.protocol === "https:" && !url.username && !url.password) urls.add(url.href);
    }
    const thread = threads.findLast((thread) => thread.projectId === task.projectId);
    const url = urls.size === 1 ? [...urls][0] : undefined;
    const target: Target | undefined = url
      ? { kind: "pull-request", url }
      : thread && task.projectId
        ? { kind: "worker", threadId: thread.threadId }
        : undefined;
    const recordedReason = brief(humanText(task.reason ?? ""), 240);
    const reason =
      recordedReason && !sameText(task.title, recordedReason)
        ? recordedReason
        : (task.next ??
          (held || status === "On hold"
            ? "Waiting for you to resume it."
            : status === "Asks before starting"
              ? "Waiting for your go-ahead."
              : "No reason was recorded."));
    if (routes) {
      for (const row of taskRows(store, task.id)) {
        if (projectIds.has(row.project_id)) projectEvidence.add(row.project_id);
      }
    }
    const projectId = routes
      ? projectEvidence.size === 1 ? [...projectEvidence][0] : undefined
      : task.projectId;
    const category: Category = status === "In review" ? "review" :
      task.state === "held" || task.state === "budget-wait" || status === "On hold" ? "held" : "blocked";
    const controls = routes ? (() => {
      const rows = taskRows(store, task.id);
      const stop = rows.some((row) => store.get(`stop:${row.id}`) ||
        store.get(`workers:${row.id}`, []).some((worker) => store.get(`stopped-run:${worker.runId}`)));
      const question = pending.some((input) => input.environmentId === environmentId &&
        task.threads.some((thread) => thread.threadId === input.threadId));
      const protectedReason = !environmentId ? "Connect to your Tot host to manage attention." :
        stop ? "This work was stopped. Review the stop in its original conversation." :
        question || planItems.some((item) => item.gate === "check")
          ? "Respond to the pending decision in its own controls." :
        held || category === "held" ? "Use the original hold or wait controls." :
        category === "review" ? "Continue the review from its pull request or worker." :
        task.isWorking || taskHasLiveWorker(store, task.id)
          ? "Work is still active. Open its worker to see progress." : null;
      const owners = routes.filter((route) => route.projectId === projectId);
      const owner = owners.length === 1 ? owners[0] : undefined;
      const retryReason = protectedReason ??
        (projectEvidence.size !== 1 || !owner
          ? projectEvidence.size ? "No single project chat owns this item. Review it in the original conversation." :
            "No project is recorded. Review the request in Tot chat."
          : owner.threadId ? null : "Open this project's chat first. It has no saved conversation yet.");
      const retry: Retry = retryReason || !owner?.threadId
        ? { kind: "unavailable", reason: retryReason ?? "No saved project conversation." }
        : { kind: "project-chat", botId: owner.botId, threadId: owner.threadId };
      const dismiss: AttentionControls["dismiss"] = protectedReason
        ? { kind: "unavailable", reason: protectedReason } : { kind: "available" };
      const revision = createHash("sha256").update(JSON.stringify([
        environmentId, [...projectEvidence].sort(), taskAcceptanceScope(store, task.id),
        status, reason, dismiss, retry,
      ])).digest("hex");
      return { revision, dismiss, retry };
    })() : undefined;
    return [
      {
        id: task.id,
        title: task.title,
        status,
        reason,
        ...(projectId ? { projectId } : {}),
        ...(target && (target.kind !== "worker" || projectId === task.projectId) ? { target } : {}),
        ...(controls ? { category, controls } : {}),
      },
    ];
  });
}

export function inFlightSnapshot(
  store: ReadStore,
  pending: PendingInput[],
  environmentId: string | undefined,
  routes: ReadonlyArray<ProjectRoute>,
  now = Date.now(),
) {
  const projectIds = [...new Set(routes.map((route) => route.projectId))].sort();
  return {
    environmentId: environmentId ?? null,
    projectIds,
    items: unfinishedWork(store, pending, environmentId, new Set(projectIds), now, routes),
  };
}

export function manageInFlight(
  store: Store,
  pending: PendingInput[],
  environmentId: string | undefined,
  routes: ReadonlyArray<ProjectRoute>,
  command: { action: "dismiss" | "prepare-retry"; id: string; revision: string; environmentId: string },
  now = Date.now(),
) {
  if (!environmentId || command.environmentId !== environmentId)
    throw new Error("The Tot workspace changed. Refresh In flight before trying again.");
  const item = inFlightSnapshot(store, pending, environmentId, routes, now).items
    .find((item) => item.id === command.id);
  const controls = item?.controls;
  if (command.action === "dismiss" && !item) {
    const previous = userTaskDismissal(store, command.id)?.attention;
    if (previous?.environmentId === environmentId && previous.revision === command.revision)
      return { kind: "dismissed" as const, id: command.id };
  }
  if (!item || !controls || controls.revision !== command.revision)
    throw new Error("This attention item changed. Review the current item in In flight.");
  if (command.action === "prepare-retry") {
    if (controls.retry.kind === "unavailable") throw new Error(controls.retry.reason);
    return {
      ...controls.retry,
      draft: `Please review whether we can retry this In flight item: ${item.title}\n\nSaved item: ${item.id}\nRecorded blocker: ${item.reason}\n\nCheck the original request, current state and existing approvals first. Do not lift holds or stops, bypass approvals, or repeat completed work.`,
    };
  }
  if (controls.dismiss.kind === "unavailable") throw new Error(controls.dismiss.reason);
  store.set(`task-dismissal:${item.id}`, {
    taskId: item.id, scopeBasis: taskAcceptanceScope(store, item.id),
    sourceWorkId: null, runId: null, evidence: "Explicit user dismissal from In flight",
    reason: "Removed from attention without changing work or history.",
    recordedAt: new Date(now).toISOString(),
    attention: { environmentId, revision: command.revision },
  });
  return { kind: "dismissed" as const, id: item.id };
}
