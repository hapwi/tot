import type { ChatCommand, ChatTurnItem } from "../../../../src/chat/contracts.ts";

export type ApprovalDecision = NonNullable<
  Extract<ChatCommand, { type: "runtime-request.respond" }>["decision"]
>;
type ApprovalItem = Extract<ChatTurnItem, { type: "approval_request" }>;
type ApprovalOption = { decision: ApprovalDecision; label: string; warning?: string | null };

/** Persistence is offered only when the provider can actually honor it. */
export function approvalOptions(item: ApprovalItem | undefined): readonly ApprovalOption[] {
  if (item?.options?.length) {
    return item.options.map((option) => ({
      ...option,
      label:
        option.decision === "accept" && /^(approve|accept)$/i.test(option.label)
          ? "Allow once"
          : option.label,
    }));
  }
  return [
    { decision: "accept", label: "Allow once" },
    { decision: "decline", label: "Decline" },
  ];
}

export function approvalTitle(item: ApprovalItem | undefined, kind: string, owner = "Tot"): string {
  if (item?.title) return item.title;
  if (item?.appName) return `${item.appName} needs your permission`;
  return kind === "mcp-elicitation" ? "Permission requested" : `${owner} needs your approval`;
}
