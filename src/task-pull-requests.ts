import { ownerRequestId } from "./request-owner.ts";
import { forgetPullRequestCheck, pullRequestIdentity } from "./pull-requests.ts";
import { workById } from "./coordinator-source.ts";
import type { Store } from "./store.ts";
import type { T3ToolOutput } from "./shared/t3-contracts.ts";
import type { TotToolArguments } from "./shared/tool-contracts.ts";
import { errorMessage } from "./shared/json.ts";

export interface TaskPullRequestLink {
  prId: string;
  taskId: string;
  url: string;
  linkedAt: string;
  pendingWorkerLink?: { environmentId: string; threadId: string; workerId: string; scope: string };
  /** Only a worker link created by this task association may be removed with it. */
  workerLink?: { threadId: string; environmentId: string };
}
export interface UnassignedPullRequest {
  id: string;
  url: string;
  repository: string;
  number: number;
  title: string | null;
  state: string | null;
  observedAt: string;
}
export interface OwnPullRequests {
  threadId: string;
  environmentId: string;
  list(): Promise<T3ToolOutput<"list_thread_pull_requests">["pullRequests"]>;
  link(pr: { host: string; repository: string; number: number; url: string }): Promise<void>;
  linkWorker?(
    taskId: string,
    pr: ReturnType<typeof parse>,
    options?: {
      pending?: TaskPullRequestLink["pendingWorkerLink"];
      remember(workerId: string, scope: string): void;
      current(): boolean;
    },
  ): Promise<{ threadId: string; created: boolean } | undefined>;
  unlinkWorker?(threadId: string, pr: ReturnType<typeof parse>): Promise<void>;
}
const canonical = (store: Pick<Store, "get">, id: string) => ownerRequestId(store, id);

export const taskPullRequestLinks = (store: Pick<Store, "get">) =>
  store.get<TaskPullRequestLink[]>("task-pr-links", []) ?? [];
/** A pull request belongs to a task only when the task was explicitly linked to it. */
export const explicitTasks = (store: Pick<Store, "get">, prId: string) =>
  taskPullRequestLinks(store)
    .filter((link) => link.prId === prId)
    .map((link) => link.taskId);
export const isExplicitLink = (store: Pick<Store, "get">, prId: string, workId: string) =>
  explicitTasks(store, prId).includes(canonical(store, workId));

function parse(url: string) {
  const parsed = new URL(url),
    match = parsed.pathname.match(/^\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/);
  if (
    !["https:", "http:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    !match
  )
    throw new Error("Give a pull request URL such as https://github.com/owner/repo/pull/12.");
  return { host: parsed.host, repository: match[1], number: Number(match[2]), url: parsed.href };
}

/**
 * Associates a pull request on Tot Chat's own thread with one canonical task. All tasks share that
 * thread, so a link alone never says which task owns it: only this explicit record does. It records
 * observation scope only and never any authority to merge, ship or act on the pull request.
 */
export async function taskPullRequest(
  store: Store,
  input: TotToolArguments["tot_task_pr"],
  own: OwnPullRequests,
  sync: (workId: string) => Promise<void>,
) {
  if (!input.action || input.action === "read") {
    const taskId = input.taskId ? canonical(store, input.taskId) : null;
    return {
      links: taskPullRequestLinks(store).filter((link) => !taskId || link.taskId === taskId),
      unassigned: store.get<UnassignedPullRequest[]>("unassigned-pull-requests", []) ?? [],
    };
  }
  const taskId = canonical(store, input.taskId ?? ""),
    work = workById(store, taskId);
  if (!work || !input.taskId) throw new Error("Choose an existing canonical task.");
  if (typeof input.url !== "string") throw new Error("Give the pull request URL.");
  const reference = parse(input.url),
    prId = pullRequestIdentity(reference);
  if (input.action === "unlink") {
    const existing = taskPullRequestLinks(store);
    const binding = existing.find((link) => link.prId === prId && link.taskId === taskId)?.workerLink;
    if (
      binding?.environmentId === own.environmentId &&
      !existing.some(
        (link) =>
          link.prId === prId &&
          link.taskId !== taskId &&
          link.workerLink?.environmentId === binding.environmentId &&
          link.workerLink.threadId === binding.threadId,
      )
    )
      await own.unlinkWorker?.(binding.threadId, reference);
    const links = taskPullRequestLinks(store).filter(
      (link) => !(link.prId === prId && link.taskId === taskId),
    );
    store.transaction(() => {
      store.set("task-pr-links", links);
      store.set(
        "pull-request-cards",
        store.get("pull-request-cards", []).flatMap((card) => {
          if (card.id !== prId) return [card];
          const associations = (card.associations ?? []).filter(link => link.workId !== taskId);
          const fallback = associations[0]?.workId ?? links.find(link => link.prId === prId)?.taskId;
          const workId = card.workId === taskId ? fallback : card.workId;
          if (!workId) return [];
          const primary = associations.find(link => link.workId === workId);
          return [{ ...card, workId, associations,
            linkedThreadId: primary?.threadId, linkedEnvironmentId: primary?.environmentId }];
        }),
      );
    });
    return {
      unlinked: prId,
      remainingTasks: links.filter((l) => l.prId === prId).map((l) => l.taskId),
    };
  }
  if (input.action !== "link") throw new Error("Use link, unlink or read.");
  if (!(await own.list()).some((pr) => pullRequestIdentity(pr) === prId)) await own.link(reference);
  const saved = taskPullRequestLinks(store).find(
    (link) => link.prId === prId && link.taskId === taskId,
  );
  if (!saved)
    store.set("task-pr-links", [
      ...taskPullRequestLinks(store),
      { prId, taskId, url: reference.url, linkedAt: new Date().toISOString() },
    ]);
  const association = taskPullRequestLinks(store).find(
    (link) => link.prId === prId && link.taskId === taskId,
  );
  const workerLinkError = association && await syncWorkerLink(store, own, association);
  forgetPullRequestCheck(store, work.id);
  await sync(work.id);
  return {
    linked: prId,
    tasks: explicitTasks(store, prId),
    ...(workerLinkError ? { workerLinkError } : {}),
    guidance:
      "This only tells Tot which task to wake when the pull request's checks or review change. It is never authority to merge, ship or take any external action.",
  };
}

const linking = new WeakSet<Store>();

async function syncWorkerLink(store: Store, own: OwnPullRequests, record: TaskPullRequestLink) {
  if (record.workerLink || !own.linkWorker) return;
  const pending = record.pendingWorkerLink;
  if (pending && (own.environmentId !== pending.environmentId || own.threadId !== pending.threadId)) return;
  const matches = (link: TaskPullRequestLink) => link.taskId === record.taskId &&
    link.prId === record.prId && link.linkedAt === record.linkedAt && !link.workerLink;
  const current = () => taskPullRequestLinks(store).some(matches);
  const update = (change: Partial<TaskPullRequestLink>) => {
    const links = taskPullRequestLinks(store);
    if (links.some(matches))
      store.set("task-pr-links", links.map(link => matches(link) ? { ...link, ...change } : link));
  };
  try {
    const worker = await own.linkWorker(record.taskId, parse(record.url), {
      pending,
      current,
      remember: (workerId, scope) => update({ pendingWorkerLink: {
        workerId, scope, environmentId: own.environmentId, threadId: own.threadId,
      } }),
    });
    const owned = worker && (worker.created || taskPullRequestLinks(store).some(link =>
      link.prId === record.prId && link.workerLink?.environmentId === own.environmentId &&
      link.workerLink.threadId === worker.threadId));
    if (owned || pending || taskPullRequestLinks(store).find(matches)?.pendingWorkerLink)
      update({
        pendingWorkerLink: undefined,
        ...(owned && worker ? { workerLink: { threadId: worker.threadId, environmentId: own.environmentId } } : {}),
      });
  } catch (error) {
    return errorMessage(error);
  }
}

// Resume only an explicit association interrupted after the exact worker was identified.
export async function retryWorkerLinks(store: Store, own: OwnPullRequests | null) {
  if (!own || linking.has(store)) return;
  linking.add(store);
  try {
    for (const record of taskPullRequestLinks(store)) {
      if (record.pendingWorkerLink && !record.workerLink)
        await syncWorkerLink(store, own, record);
    }
  } finally {
    linking.delete(store);
  }
}
