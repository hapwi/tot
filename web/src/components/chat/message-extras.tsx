import { useContext } from "react";
import type { TurnItem } from "@/lib/chat/projection";
import { messageTaskReference } from "@/lib/chat/task-references";
import { useStoreSelector } from "@/state/selectors";
import { arrayElementsEqual } from "@/state/share";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { ListChecksIcon } from "@/components/icons";
import { conciseTaskTitle } from "../../../../src/shared/task-title.ts";
import { PullRequestCard } from "@/components/pull-request-card";
import { ReleaseCard } from "@/components/release-card";
import { ResultPreviewEntry } from "@/components/result-preview-entry";
import { cn } from "@/lib/utils";
import type { PullRequest, ReleaseEvent } from "@/lib/api";
import type { Meta } from "@/state/tot-store";

type ResultPreview = NonNullable<NonNullable<Meta["coordinator"]>["resultPreviews"]>[number];

const EMPTY_RESULTS: {
  prs: readonly PullRequest[];
  releases: readonly ReleaseEvent[];
  previews: readonly ResultPreview[];
} = { prs: [], releases: [], previews: [] };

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
  const messageId = "messageId" in item ? item.messageId : null;
  const { prs, releases, previews } = useStoreSelector(
    (state) => {
      if (!messageId) return EMPTY_RESULTS;
      const coordinator = state.meta?.coordinator;
      const displays = coordinator?.resultCardDisplays;
      const allPreviews = coordinator?.resultPreviews;
      if (!displays?.length && !allPreviews?.length) return EMPTY_RESULTS;
      const environmentId = coordinator?.session?.environmentId;
      const workId = state.messageById.get(`tot-chat-message:${environmentId}:${messageId}`)?.work_id;
      if (!workId) return EMPTY_RESULTS;
      const display = displays?.find((entry) => entry.workId === workId);
      const prIds = display?.pullRequests.length ? new Set(display.pullRequests) : null;
      const relIds = display?.releases.length ? new Set(display.releases) : null;
      const matchedPrs = prIds ? state.pullRequests.filter((pr) => prIds.has(pr.id)) : EMPTY_RESULTS.prs;
      const matchedReleases = relIds
        ? state.releases.filter((release) => relIds.has(release.id))
        : EMPTY_RESULTS.releases;
      const matchedPreviews = allPreviews?.length
        ? allPreviews.filter((preview) => preview.displayWorkId === workId)
        : EMPTY_RESULTS.previews;
      if (!matchedPrs.length && !matchedReleases.length && !matchedPreviews.length)
        return EMPTY_RESULTS;
      return { prs: matchedPrs, releases: matchedReleases, previews: matchedPreviews };
    },
    (a, b) =>
      a === b ||
      (arrayElementsEqual(a.prs, b.prs) &&
        arrayElementsEqual(a.releases, b.releases) &&
        arrayElementsEqual(a.previews, b.previews)),
  );
  if (!prs.length && !releases.length && !previews.length) return null;
  return (
    <div className="space-y-2">
      {prs.map((pr) => (
        <PullRequestCard key={pr.id} pr={pr} />
      ))}
      {releases.map((release) => (
        <ReleaseCard key={release.id} release={release} />
      ))}
      {previews.map((preview) => (
        <ResultPreviewEntry key={preview.id} id={preview.id} title={preview.title} />
      ))}
    </div>
  );
}
