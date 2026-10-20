// T3 activity exposes accepted tool receipts and server notifications, never user prose as ownership.
function receipts(items, name: string        ) {
  const found = [];
  const visit = (value: string|null             , item, depth = 0) => {
    if (depth > 8 || value == null) return;
    if (typeof value === 'string') { try { visit(JSON.parse(value), item, depth + 1); } catch {} return; }
    if (Array.isArray(value)) { for (const part of value) visit(part, item, depth + 1); return; }
    if (typeof value !== 'object') return;
    if (new RegExp(`(?:^|__|\\.)${name}$`).test(value.toolName ?? '')) {
      if (value.output?.isError) return;
      let output = value.output;
      if (output?.structuredContent) output = output.structuredContent;
      if (output?.content) {
        try { output = JSON.parse(output.content.find((part: { type: string; })                    => part.type === 'text').text); } catch { return; }
      }
      if (output && !output.isError) found.push({ item, input: value.input, output });
    } else for (const key of ['output', 'content', 'text', 'structuredContent', 'result']) visit(value[key], item, depth + 1);
  };
  for (const item of items) if (item.type === 'dynamic_tool') visit(item.text, item);
  return found;
}

export function delegatedLineage(items, parent                ) {
  const accepted = receipts(items, 'delegate_task');
  const reads = receipts(items, 'task_status');
  const tasks = accepted.filter(({ item }) => item.runId === parent.runId).flatMap(({ item, input, output }) =>
    typeof output.taskId === 'string' && typeof output.childThreadId === 'string' && typeof output.childRunId === 'string'
      ? [{ taskId: output.taskId, threadId: output.childThreadId, runId: output.childRunId, title: input?.title, sourceItemId: item.itemId, sourcePosition: item.position }] : []);
  const continuations = [];
  const consumed = [];
  for (const task of tasks) {
    const matches = reads.filter(({ input, output }) => input?.taskId === task.taskId && output.taskId === task.taskId
      && output.childThreadId === task.threadId && output.childRunId === task.runId && output.workState === 'result_available');
    if (matches.some(({ item }) => item.runId === parent.runId && item.position > task.sourcePosition)) consumed.push(task.taskId);
    // The MCP projection omits structured notification taskIds. Require a unique exact label,
    // an automatic notification turn, and that turn's exact task-status receipt together.
    if (!task.title || accepted.filter(({ input }) => input?.title === task.title).length !== 1) continue;
    for (const notice of items.filter((item) => item.type === 'notification' && item.runId !== parent.runId && item.position > task.sourcePosition
      && ['finished', 'failed', 'stopped'].some(verb => item.text === `Delegated task "${task.title}" ${verb}`))) {
      const turn = items.filter((item) => item.runId === notice.runId);
      if (turn.some((item: { type: string; })                    => item.type === 'user_message') || turn.some((item: { position: number; })                        => item.position < notice.position)) continue;
      const read = matches.find(({ item }) => item.runId === notice.runId && item.position > notice.position);
      if (!read) continue;
      consumed.push(task.taskId);
      continuations.push({ threadId: parent.threadId, runId: notice.runId, continuationOf: { threadId: parent.threadId, runId: parent.runId, taskId: task.taskId, notificationItemId: notice.itemId, resultItemId: read.item.itemId } });
    }
  }
  return { tasks, continuations, consumed };
}
