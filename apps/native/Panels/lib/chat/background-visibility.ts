/** Main chat keeps actionable notices; project chats own inline work history. */
export function mainConversationNotice(item: { type: string; status?: string; retry?: unknown }) {
  if (item.type === "error" && item.retry && item.status === "completed") return false;
  return ["approval_request", "user_input_request", "error"].includes(item.type);
}

/** Internal handoffs stay in backend state; Tot supplies the user-facing answer. */
export function internalBackgroundItem(item: {
  type: string;
  toolName?: string | null;
  createdBy?: string;
  creationSource?: string;
  status?: string;
  input?: unknown;
}) {
  const action =
    item.input && typeof item.input === "object" && "action" in item.input
      ? item.input.action
      : null;
  const requestBookkeeping =
    item.type === "dynamic_tool" &&
    /(?:^|[_.:/-])tot_requests$/.test(item.toolName ?? "") &&
    !["failed", "interrupted"].includes(item.status ?? "") &&
    ["read", "retain", "focus", "addressed"].includes(String(action));
  const kind =
    item.input && typeof item.input === "object" && "kind" in item.input ? item.input.kind : null;
  const progressBookkeeping =
    item.type === "dynamic_tool" &&
    item.status === "completed" &&
    // Saved transcripts keep the retired task tool names; current turns report with tot_result.
    ((/(?:^|[_.:/-])tot_task_activity$/.test(item.toolName ?? "") &&
      ["working", "idle"].includes(String(action))) ||
      ((/(?:^|[_.:/-])tot_task_update$/.test(item.toolName ?? "") ||
        (/(?:^|[_.:/-])tot_result$/.test(item.toolName ?? "") && action === "report")) &&
        ["no-change", "progress"].includes(String(kind))));
  const memoryBookkeeping =
    item.type === "dynamic_tool" &&
    item.status === "completed" &&
    (/(?:^|[_.:/-])tot_remember$/.test(item.toolName ?? "") ||
      (/(?:^|[_.:/-])tot_context$/.test(item.toolName ?? "") && kind === "memory"));
  return (
    requestBookkeeping ||
    progressBookkeeping ||
    memoryBookkeeping ||
    item.type === "subagent" ||
    (item.type === "user_message" &&
      item.createdBy === "agent" &&
      item.creationSource === "server") ||
    (item.type === "dynamic_tool" &&
      /(?:^|[_.:/-])(?:delegate_task|task_status|task_cancel)$/.test(item.toolName ?? ""))
  );
}
