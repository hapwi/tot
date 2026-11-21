import { useState } from "react";
import { FolderGit2Icon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { post } from "@/lib/api";
import { arrayElementsEqual } from "@/state/share";
import { useStoreSelector } from "@/state/selectors";

type Decision = { status: "pending" | "removed" | "kept"; reason?: string };

function WorktreeCleanupCard({
  id,
  title,
  status,
  reason,
}: Decision & { id: string; title: string }) {
  const [decision, setDecision] = useState<Decision>();
  const [applying, setApplying] = useState(false);
  const current = (status === "pending" && decision) || { status, reason };
  const answer = async (remove: boolean) => {
    setApplying(true);
    try {
      setDecision(await post<Decision>("/api/worktree-cleanup/answer", { id, remove }));
    } catch (error) {
      setDecision({
        status: "pending",
        reason: error instanceof Error ? error.message : "Tot could not apply this decision.",
      });
    } finally {
      setApplying(false);
    }
  };
  return (
    <div className="tot-card mt-3 flex w-full max-w-sm gap-3 rounded-xl p-3">
      <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
        <FolderGit2Icon className="size-4" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium" aria-live="polite">
          {current.status === "removed"
            ? "Worktree cleaned up"
            : current.status === "kept"
              ? "Worktree kept"
              : "Clean up this worktree?"}
        </div>
        <p className="mt-0.5 wrap-break-word text-xs text-muted-foreground">{title}</p>
        {current.reason && (
          <p className="mt-2 text-xs text-muted-foreground" role="status">
            {current.reason}
          </p>
        )}
        {current.status === "pending" && (
          <div className="mt-3 flex flex-wrap gap-2" aria-busy={applying}>
            <Button size="sm" disabled={applying} onClick={() => void answer(true)}>
              {applying ? "Applying…" : "Yes, clean up"}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={applying}
              onClick={() => void answer(false)}
            >
              No, keep it
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function WorktreeCleanupCards({ messageId }: { messageId: string }) {
  const cards = useStoreSelector(
    (state) =>
      (state.meta?.coordinator?.worktreeCleanups ?? []).filter(
        (card) => card.messageId === messageId,
      ),
    arrayElementsEqual,
  );
  return cards.map((card) => <WorktreeCleanupCard key={card.id} {...card} />);
}
