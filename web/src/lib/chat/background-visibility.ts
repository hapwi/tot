/** Internal handoffs stay in backend state; Tot supplies the user-facing answer. */
export function internalBackgroundItem(item: {
  type: string;
  toolName?: string | null;
  createdBy?: string;
  creationSource?: string;
}) {
  return (
    item.type === "subagent" ||
    (item.type === "user_message" &&
      item.createdBy === "agent" &&
      item.creationSource === "server") ||
    (item.type === "dynamic_tool" &&
      /(?:^|[_.:/-])(?:delegate_task|task_status|task_cancel)$/.test(item.toolName ?? ""))
  );
}
