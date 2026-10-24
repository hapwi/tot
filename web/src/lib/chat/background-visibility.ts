/** Internal handoffs stay in backend state; Tot supplies the user-facing answer. */
export function internalBackgroundItem(item: {
  type: string;
  toolName?: string | null;
  createdBy?: string;
  creationSource?: string;
  status?: string;
  input?: unknown;
}) {
  const action = item.input && typeof item.input === "object" && "action" in item.input
    ? item.input.action : null;
  const requestBookkeeping = item.type === "dynamic_tool" &&
    /(?:^|[_.:/-])tot_requests$/.test(item.toolName ?? "") &&
    !["failed", "interrupted"].includes(item.status ?? "") &&
    ["read", "retain", "focus", "addressed"].includes(String(action));
  return (
    requestBookkeeping ||
    item.type === "subagent" ||
    (item.type === "user_message" &&
      item.createdBy === "agent" &&
      item.creationSource === "server") ||
    (item.type === "dynamic_tool" &&
      /(?:^|[_.:/-])(?:delegate_task|task_status|task_cancel)$/.test(item.toolName ?? ""))
  );
}
