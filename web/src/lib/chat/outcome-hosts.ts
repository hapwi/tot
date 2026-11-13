type HostRow = {
  key: string;
  kind: string;
  row?: { item: { type: string; messageId?: unknown; runId?: string | null } };
};

/** An exact result message wins over a shared coordinator run's unrelated replies. */
export function outcomeHosts(
  rows: readonly HostRow[],
  tasks: readonly { id: string; chatRuns?: string[]; chatMessages?: string[] }[],
) {
  const hosts = new Map<string, string[]>();
  const messages = rows.filter(
    (row) => row.kind === "message" && row.row?.item.type === "assistant_message",
  );
  for (const task of tasks) {
    const ids = new Set(task.chatMessages ?? []);
    const runs = new Set(task.chatRuns ?? []);
    const exact = messages.findLast((row) => ids.has(String(row.row!.item.messageId)));
    const host =
      exact ?? messages.findLast((row) => row.row!.item.runId && runs.has(row.row!.item.runId));
    if (host) hosts.set(host.key, [...(hosts.get(host.key) ?? []), task.id]);
  }
  return hosts;
}
