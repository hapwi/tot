const titles = {
  command_execution: 'Run command', file_change: 'Edit files', dynamic_tool: 'Use tool',
  mcp_tool_call: 'Use tool', reasoning: 'Thinking', todo_list: 'Update plan', proposed_plan: 'Plan',
};

// Keep public activity metadata only. Tool inputs/outputs and reasoning text stay out of the feed.
export function publicChatActivity(item, previous, observedAt: string        ) {
  if (!titles[item.type] || typeof item.id !== 'string') return null;
  const tool = typeof item.toolName === 'string' && /^[\w.:/-]{1,160}$/.test(item.toolName) ? item.toolName.split(/__|\./).at(-1).replaceAll('_', ' ') : null;
  const status = item.status ?? (item.streaming === true ? 'running' : item.streaming === false ? 'completed' : null);
  return {
    itemId: item.id, type: item.type, title: tool || titles[item.type], status,
    createdAt: previous?.createdAt ?? item.startedAt ?? observedAt,
  };
}
