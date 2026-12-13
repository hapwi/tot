import type {
  OrchestrationV2Subagent,
  OrchestrationV2AppThread,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
  OrchestratorMcpMergedPullRequest,
  ThreadId,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import { threadPullRequestsOf } from "@t3tools/shared/threadPullRequests";
import * as DateTime from "effect/DateTime";

export type MergeNotice = Extract<OrchestrationV2TurnItem, { type: "notification" }>;

export function isMergeNotice(item: OrchestrationV2TurnItem): item is MergeNotice {
  return item.type === "notification" && item.outcome === "completed" &&
    (item.source.kind === "delegated_task" ||
      (item.source.kind === "monitor" && item.id.startsWith("turn-item:message:message%3Apr-watch%3A")));
}

function mergeInWindow(link: ThreadPullRequestLink, since: number, until: number) {
  const snapshot = link.snapshot;
  const mergedAt = Date.parse(snapshot?.mergedAt ?? "");
  const url = URL.parse(link.url);
  if (
    link.host !== "github.com" || url?.origin !== "https://github.com" ||
    url.href.toLowerCase() !== `https://github.com/${link.repository}/pull/${link.number}`.toLowerCase() ||
    !/^[\w.-]+\/[\w.-]+$/.test(link.repository) ||
    link.source === "stack" || link.source === "stack-dismissed" ||
    snapshot?.state !== "merged" || !(mergedAt >= since && mergedAt <= until) ||
    !(Date.parse(link.linkedAt) <= until)
  ) return;
  return { repository: link.repository, number: link.number, title: snapshot.title, url: url.href, mergedAt };
}

export function mergedPullRequests(
  notice: MergeNotice,
  thread: Pick<OrchestrationV2ThreadShell, "id" | "pullRequests" | "linkedPullRequest">,
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
  workers: ReadonlyMap<ThreadId, OrchestrationV2AppThread>,
): OrchestratorMcpMergedPullRequest[] {
  if (!isMergeNotice(notice) || notice.threadId !== thread.id || notice.runId === null) return [];
  const at = DateTime.toEpochMillis(notice.startedAt ?? notice.updatedAt);
  const source = notice.source;
  let verified: NonNullable<ReturnType<typeof mergeInWindow>>[] = [];
  if (source.kind === "monitor") {
    verified = threadPullRequestsOf(thread).flatMap((link) => {
      if (link.url !== notice.detail) return [];
      const merged = mergeInWindow(link, 0, at);
      return merged ? [merged] : [];
    });
  } else if (source.kind === "delegated_task") {
    const ids = new Set(source.taskIds);
    verified = tasks.flatMap((task) => {
      if (!ids.has(task.id) || task.threadId !== thread.id || task.origin !== "app_owned" ||
          task.status !== "completed" || task.startedAt === null || task.completedAt === null ||
          task.childThreadId === null) return [];
      const worker = workers.get(task.childThreadId);
      if (!worker || worker.lineage.parentThreadId !== thread.id ||
          worker.lineage.relationshipToParent !== "subagent") return [];
      const since = DateTime.toEpochMillis(task.startedAt);
      const until = Math.min(at, DateTime.toEpochMillis(task.completedAt));
      return threadPullRequestsOf(worker).flatMap((link) => {
        const merged = mergeInWindow(link, since, until);
        return merged ? [merged] : [];
      });
    });
  }
  return [...new Map(verified.sort((a, b) => a.mergedAt - b.mergedAt)
    .map(({ repository, number, title, url }) => [url.toLowerCase(), { repository, number, title, url }])).values()];
}
