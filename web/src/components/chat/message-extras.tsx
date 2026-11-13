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

export function MessageTask({ item, text }: { item?: TurnItem; text: string }) {
  useSyncExternalStore(subscribeTotTask, totTaskVersion);
  const task = liveTotTask(
    text,
    item?.runId,
    item ? ("messageId" in item ? String(item.messageId) : item.id) : undefined,
  );
  const navigation = useContext(LocalNavigationContext);
  if (!task) return null;
  const live = item?.type === "assistant_message" ? task.live : null;
  const label = live ? `${task.reference.title} · ${live.label}` : task.reference.title;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className="focus-ring mb-2 inline-flex w-fit max-w-full items-center gap-1.5 rounded-md text-xs text-muted-foreground transition-colors hover:text-foreground"
      onClick={() => navigation?.work(task.reference.taskId)}
    >
      {live ? (
        <StateMark state={live.status} className="size-3" />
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
