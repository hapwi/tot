import type { PendingInput } from "../web/src/lib/api.ts";
import type { ReadStore } from "./store.ts";
import { brief, humanText, sameText } from "./work-labels.ts";
import { FINISHED, workSummary } from "./work-summary.ts";

type Target = { kind: "pull-request"; url: string } | { kind: "worker"; threadId: string };

export type UnfinishedWork = {
  id: string;
  title: string;
  status: string;
  reason: string;
  projectId?: string;
  target?: Target;
};

export function unfinishedWork(
  store: ReadStore,
  pending: PendingInput[],
  environmentId: string | undefined,
  projectIds: ReadonlySet<string>,
  now = Date.now(),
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
    if (
      [
        task.projectId,
        ...planItems.flatMap((item) => item.projectIds ?? []),
        ...task.threads.map((thread) => thread.projectId),
      ].some((id) => id && !projectIds.has(id)) ||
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
    return [
      {
        id: task.id,
        title: task.title,
        status,
        reason,
        ...(task.projectId ? { projectId: task.projectId } : {}),
        ...(target ? { target } : {}),
      },
    ];
  });
}
