import { useState } from "react";
import { useDirectChat, useDirectChatSelector } from "./chat-context";
import { ChatAcceptanceUnknown } from "@/lib/chat/rpc";
import { Button } from "@/components/ui/button";
import { approvalOptions, approvalTitle, type ApprovalDecision } from "@/lib/chat/approval-options";
import { RequestHeading } from "@/components/request-heading";
import { arrayElementsEqual, shallowEqual } from "@/state/share";

const NO_APPROVALS = { status: "connecting" as const, items: [] as const };

/** Each approval keeps its own failure beside its buttons, so recovery happens where it failed. */
export function ChatApprovals({ owner = "Tot" }: { owner?: string }) {
  const session = useDirectChat()!;
  const { status, items } = useDirectChatSelector(
    (state) => {
      const pending = state.projection?.runtimeRequests.filter(
        (request) => request.status === "pending" && request.kind !== "user_input",
      );
      if (!pending?.length) return NO_APPROVALS;
      const turnItems = state.projection!.turnItems;
      return {
        status: state.status,
        items: pending.map((request) => ({
          request,
          item: turnItems.find((item) => "requestId" in item && item.requestId === request.id),
        })),
      };
    },
    (a, b) =>
      a === b ||
      (a.status === b.status &&
        a.items.length === b.items.length &&
        arrayElementsEqual(
          a.items.map((entry) => entry.request),
          b.items.map((entry) => entry.request),
        ) &&
        a.items.every(
          (entry, i) =>
            entry.item === b.items[i]?.item ||
            (entry.item !== undefined &&
              b.items[i]?.item !== undefined &&
              shallowEqual(entry.item, b.items[i]!.item)),
        )),
  );
  const [responding, setResponding] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  return items.map(({ request, item }) => {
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
        setErrors((previous) => ({ ...previous, [request.id]: message }));
      }
    };
    return (
      <section
        key={request.id}
        tabIndex={-1}
        aria-label={`Approval request from ${owner}`}
        className="tot-request flex min-w-0 flex-col pb-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      >
        <RequestHeading kind="approval" source={owner} />
        <div className="flex min-w-0 flex-col gap-2 px-3">
          <p className="text-body leading-snug font-medium wrap-anywhere md:text-sm">
            {approvalTitle(approval, request.kind, owner)}
          </p>
          {item?.type === "approval_request" && item.prompt && (
            <pre className="max-h-40 overflow-auto rounded-lg bg-muted p-2 text-xs whitespace-pre-wrap break-words">
              {item.prompt}
            </pre>
          )}
          {errors[request.id] && (
            <p role="alert" className="text-xs text-destructive">
              {errors[request.id]}
            </p>
          )}
          {!resumable ? (
            <p className="text-xs text-muted-foreground">
              This request is no longer active. Your draft is retained.
            </p>
          ) : (
            <div className="flex flex-wrap items-start gap-2">
              {approvalOptions(approval).map((option) => (
                <div key={option.decision} className="flex flex-col gap-1">
                  <Button
                    size="sm"
                    className="min-h-11 rounded-lg px-4 md:min-h-8"
                    variant={option.decision === "accept" ? "default" : "outline"}
                    disabled={responding.has(request.id) || status !== "live"}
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
        </div>
      </section>
    );
  });
}
