import { useState } from "react";
import { useDirectChat, useDirectChatState } from "./chat-context";
import { ChatAcceptanceUnknown } from "@/lib/chat/rpc";
import { Button } from "@/components/ui/button";
import { approvalOptions, approvalTitle, type ApprovalDecision } from "@/lib/chat/approval-options";

export function ChatApprovals({ onError }: { onError: (message: string) => void }) {
  const session = useDirectChat()!;
  const state = useDirectChatState();
  const [responding, setResponding] = useState<Set<string>>(() => new Set());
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
        onError(
          error instanceof Error
            ? error.message
            : "The response was not confirmed. Check Tot before answering again.",
        );
      }
    };
    return (
      <section
        key={request.id}
        aria-label="Approval request"
        className="tot-card pointer-events-auto mb-2 space-y-2 p-3 text-sm shadow-(--tot-shadow-popover)"
      >
        <p>{approvalTitle(approval, request.kind)}</p>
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
