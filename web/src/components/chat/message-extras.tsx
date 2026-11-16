import { useContext, useSyncExternalStore } from "react";
import type { TurnItem } from "@/lib/chat/projection";
import { liveTotTask, subscribeTotTask, totTaskVersion } from "@/lib/chat/task-references";
import { useStoreSelector, usePullRequests, useReleases } from "@/state/selectors";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { ListChecksIcon } from "@/components/icons";
import { conciseTaskTitle } from "../../../../src/shared/task-title.ts";
import { PullRequestCard } from "@/components/pull-request-card";
import { ReleaseCard } from "@/components/release-card";
import { ResultPreviewEntry } from "@/components/result-preview-entry";
import { useOutcomePreviewIds } from "@/components/task-outcome";
import { StateMark } from "@/components/work-summary";
import { cn } from "@/lib/utils";

const SETTLED = new Set(["done", "ready-to-test", "shipped"]);

export function MessageTask({
  item,
  text,
  className,
}: {
  item?: TurnItem;
  text: string;
  className?: string;
}) {
  useSyncExternalStore(subscribeTotTask, totTaskVersion);
  const task = liveTotTask(
    text,
    item?.runId,
    item ? ("messageId" in item ? String(item.messageId) : item.id) : undefined,
  );
  const navigation = useContext(LocalNavigationContext);
  if (!task) return null;
  // A finished task's check mark beside an old message reads as a status for that message; only
  // unsettled work keeps its live mark.
  const live =
    item?.type === "assistant_message" && task.live && !SETTLED.has(task.live.status)
      ? task.live
      : null;
  const label = live ? `${task.reference.title} · ${live.label}` : task.reference.title;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={cn(
        "focus-ring mb-2 inline-flex h-6 w-fit max-w-full items-center gap-1.5 rounded-full border border-border/70 px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground",
        className,
      )}
      onClick={() => navigation?.work(task.reference.taskId)}
    >
      {live ? (
        <StateMark state={live.status} className="size-3" working={live.working} />
      ) : (
        <ListChecksIcon aria-hidden className="size-3 shrink-0" />
      )}
      <span className="truncate">{conciseTaskTitle(task.reference.title)}</span>
    </button>
  );
}

export function MessageResults({ item }: { item: TurnItem }) {
  const workId = useStoreSelector((state) => {
    const environmentId = state.meta?.coordinator?.session?.environmentId;
    const messageId = "messageId" in item ? item.messageId : null;
    return messageId
      ? state.messageById.get(`tot-chat-message:${environmentId}:${messageId}`)?.work_id
      : undefined;
  });
  const displays = useStoreSelector((state) => state.meta?.coordinator?.resultCardDisplays);
  const previews = useStoreSelector((state) => state.meta?.coordinator?.resultPreviews);
  const prs = usePullRequests();
  const releases = useReleases();
  // A preview an inline outcome already offers opens from that outcome alone.
  const claimed = useOutcomePreviewIds();
  const display = displays?.find((entry) => entry.workId === workId);
  const pullRequestIds = new Set(display?.pullRequests);
  const releaseIds = new Set(display?.releases);
  return (
    <div className="space-y-2">
      {prs
        .filter((pr) => pullRequestIds.has(pr.id))
        .map((pr) => (
          <PullRequestCard key={pr.id} pr={pr} />
        ))}
      {releases
        .filter((release) => releaseIds.has(release.id))
        .map((release) => (
          <ReleaseCard key={release.id} release={release} />
        ))}
      {previews
        ?.filter((preview) => preview.displayWorkId === workId && !claimed.has(preview.id))
        .map((preview) => (
          <ResultPreviewEntry key={preview.id} id={preview.id} title={preview.title} />
        ))}
    </div>
  );
}
