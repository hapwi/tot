import { useState } from "react";
import { useDirectChat, useDirectChatState } from "./chat-context";
import { ChatAcceptanceUnknown } from "@/lib/chat/rpc";
import { Button } from "@/components/ui/button";
import { approvalOptions, approvalTitle, type ApprovalDecision } from "@/lib/chat/approval-options";
import { cn } from "@/lib/utils";

export function ChatApprovals({
  onError,
  owner = "Tot",
  embedded = false,
}: {
  onError: (message: string) => void;
  owner?: string;
  embedded?: boolean;
}) {
  const session = useDirectChat()!;
  const state = useDirectChatState();
  const [responding, setResponding] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const requests =
    state.projection?.runtimeRequests.filter(
      (request) => request.status === "pending" && request.kind !== "user_input",
    ) ?? [];
  return requests.map((request) => {
    const item = state.projection?.turnItems.find(
      (item) => "requestId" in item && item.requestId === request.id,
    );
    const resumable = request.responseCapability.type !== "not_resumable";
    const approval = item?.type === "approval_request" ? item : undefined;
    const respond = async (decision: ApprovalDecision) => {
      if (responding.has(request.id)) return;
      setErrors((previous) => {
        const next = { ...previous };
        delete next[request.id];
        return next;
      });
      setResponding((previous) => new Set([...previous, request.id]));
      try {
        await session.thread.dispatch({
          type: "runtime-request.respond",
          commandId: crypto.randomUUID(),
          threadId: session.thread.threadId,
          requestId: request.id,
          decision,
        });
      } catch (error) {
        if (!(error instanceof ChatAcceptanceUnknown))
          setResponding((previous) => {
            const next = new Set(previous);
            next.delete(request.id);
            return next;
          });
        const message =
          error instanceof Error
            ? error.message
            : "The response was not confirmed. Check Tot before answering again.";
        if (embedded) setErrors((previous) => ({ ...previous, [request.id]: message }));
        else onError(message);
      }
    };
    return (
      <section
        key={request.id}
        aria-label="Approval request"
        className={cn(
          "pointer-events-auto mb-2 space-y-2 text-sm",
          embedded ? "pb-2" : "tot-card p-3 shadow-(--tot-shadow-popover)",
        )}
      >
        <p>{approvalTitle(approval, request.kind, owner)}</p>
        {errors[request.id] && (
          <p role="alert" className="text-xs text-destructive">
            {errors[request.id]}
          </p>
        )}
        {item?.type === "approval_request" && item.prompt && (
          <pre className="max-h-40 overflow-auto rounded-lg bg-muted p-2 text-xs whitespace-pre-wrap break-words">
            {item.prompt}
          </pre>
        )}
        {!resumable ? (
          <p className="text-xs text-muted-foreground">
            This request is no longer active. Your draft is retained.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {approvalOptions(approval).map((option) => (
              <div key={option.decision} className="space-y-1">
                <Button
                  size="sm"
                  variant={option.decision === "accept" ? "default" : "outline"}
                  disabled={responding.has(request.id) || state.status !== "live"}
                  onClick={() => void respond(option.decision)}
                >
                  {option.label}
                </Button>
                {option.warning && (
                  <p className="max-w-64 text-xs text-muted-foreground">{option.warning}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    );
  });
}
