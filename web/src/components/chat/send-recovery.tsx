import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ChatThreadState } from "@/lib/chat/thread";

/** An uncertain send keeps its receipt; only an explicit retry may resubmit it. */
export function SendRecovery({ status, checking, onRetry, canRetry }: {
  status: ChatThreadState["status"];
  checking: boolean;
  onRetry: () => void;
  canRetry?: boolean;
}) {
  const live = status === "live";
  const progress = status === "synchronizing" ? "Syncing conversation…"
    : status === "connecting" ? "Connecting…"
    : status === "closed" ? "Conversation unavailable"
    : "Reconnecting…";
  return (
    <div data-slot="send-recovery" role="status"
      className="flex min-w-0 items-center gap-2 border-b border-border/60 px-4 py-2 text-xs text-muted-foreground">
      {!live && status !== "closed" && <Spinner className="size-3 shrink-0" />}
      <span className="min-w-0 flex-1">
        Message saved.{!live && <> <span>{progress}</span></>}
      </span>
      {(canRetry ?? live) && <Button type="button" variant="ghost" size="xs"
        className="shrink-0" disabled={checking} onClick={onRetry}>
        {checking ? "Checking…" : "Retry send"}
      </Button>}
    </div>
  );
}
