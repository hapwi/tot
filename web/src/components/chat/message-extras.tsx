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

export function MessageTask({ item, text }: { item?: TurnItem; text: string }) {
  useSyncExternalStore(subscribeTotTask, totTaskVersion);
  const task = liveTotTask(
    text,
    item?.runId,
    item ? ("messageId" in item ? String(item.messageId) : item.id) : undefined,
  );
  const navigation = useContext(LocalNavigationContext);
  if (!task) return null;
  return (
    <button
      type="button"
      title={task.reference.title}
      className="mb-1.5 inline-flex w-fit max-w-full items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 py-0.5 pr-2.5 pl-1.5 text-[0.7rem] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      onClick={() => navigation?.work(task.reference.taskId)}
    >
      <ListChecksIcon aria-hidden className="size-3 shrink-0" />
      <span className="truncate font-medium text-foreground/80">{conciseTaskTitle(task.reference.title, 48)}</span>
      {item?.type === "assistant_message" && task.live && (
        <>
          <span aria-hidden className="size-0.5 shrink-0 rounded-full bg-current opacity-50" />
          <span className="shrink-0">{task.live.label}</span>
        </>
      )}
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
  return (
    <div className="space-y-2">
      {prs
        .filter((pr) => display?.pullRequests.includes(pr.id))
        .map((pr) => (
          <PullRequestCard key={pr.id} pr={pr} />
        ))}
      {releases
        .filter((release) => display?.releases.includes(release.id))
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
