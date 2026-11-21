import { useContext } from "react";
import type { TurnItem } from "@/lib/chat/projection";
import { messageTaskReference } from "@/lib/chat/task-references";
import { useStoreSelector, usePullRequests, useReleases } from "@/state/selectors";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { ListChecksIcon } from "@/components/icons";
import { conciseTaskTitle } from "../../../../src/shared/task-title.ts";
import { PullRequestCard } from "@/components/pull-request-card";
import { ReleaseCard } from "@/components/release-card";
import { ResultPreviewEntry } from "@/components/result-preview-entry";
import { cn } from "@/lib/utils";

/** An older message's task reference. It opens the project thread that owned that work. */
export function MessageTask({ text, className }: { text: string; className?: string }) {
  const reference = messageTaskReference(text);
  const navigation = useContext(LocalNavigationContext);
  if (!reference) return null;
  return (
    <button
      type="button"
      title={reference.title}
      aria-label={`Open work: ${reference.title}`}
      className={cn(
        "focus-ring mb-2 inline-flex h-6 w-fit max-w-full items-center gap-1.5 rounded-lg border border-border/70 px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground",
        className,
      )}
      onClick={() => navigation?.work(reference.taskId)}
    >
      <ListChecksIcon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{conciseTaskTitle(reference.title)}</span>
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
        ?.filter((preview) => preview.displayWorkId === workId)
        .map((preview) => (
          <ResultPreviewEntry key={preview.id} id={preview.id} title={preview.title} />
        ))}
    </div>
  );
}
