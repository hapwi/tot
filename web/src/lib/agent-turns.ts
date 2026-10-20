// Adapted from upstream T3 MessagesTimeline.logic deriveTurnFolds: prompt boundaries,
// one stable fold for intermediate work, terminal reply outside it. MIT, vendor/t3/LICENSE.
import type { AgentThreadResponse, ThreadItem, VisualArtifact } from "./api";

export const threadItemKey = (item: ThreadItem) => item.itemId ?? `position:${item.position}`;
export const threadUser = (item: ThreadItem) =>
  item.type === "user_message" || item.createdBy === "user";
export const threadAssistant = (item: ThreadItem) => item.type === "assistant_message";
const live = (status?: string | null) =>
  /^(preparing|queued|starting|running|waiting|in_progress|inProgress|started|streaming|pending)$/.test(
    status ?? "",
  );
export type TurnRow =
  | { kind: "message"; key: string; item: ThreadItem }
  | { kind: "visual"; key: string; artifact: VisualArtifact }
  | {
      kind: "turn";
      key: string;
      items: ThreadItem[];
      label: string;
      active: boolean;
      failed: boolean;
    };

export function agentTurns(
  items: ThreadItem[],
  artifacts: VisualArtifact[],
  runs: AgentThreadResponse["recentRuns"],
  activeRunId?: string | null,
): TurnRow[] {
  const rows: TurnRow[] = [];
  const promptsByRun = new Map<string | undefined | null, number>();
  for (const item of items)
    if (threadUser(item)) promptsByRun.set(item.runId, (promptsByRun.get(item.runId) ?? 0) + 1);
  let entries: ThreadItem[] = [];
  let boundary = "history";
  const flush = (closed: boolean) => {
    if (!entries.length) return;
    const runId = entries[0].runId;
    const run = runs?.find((run) => run.runId === runId);
    const active = !closed && Boolean(runId && runId === activeRunId && live(run?.status));
    // Historical in-progress item payloads can survive a completed/interrupted run.
    // Only the latest entry of the actual live segment can still be in flight.
    const lastIndex = entries.length - 1;
    const projected = entries.map((item, index) =>
      live(item.status) && (!active || index !== lastIndex)
        ? {
            ...item,
            status:
              run?.status === "interrupted" || run?.status === "cancelled"
                ? run.status
                : "completed",
          }
        : item,
    );
    const terminal = [...projected]
      .reverse()
      .find((item) => threadAssistant(item) && item.text?.trim());
    const work = projected.filter((item) => item !== terminal);
    const hasWork = work.some((item) => !threadAssistant(item));
    const push = (item: ThreadItem) => {
      const artifact = artifacts.find((artifact) => artifact.itemId === item.itemId);
      rows.push(
        artifact
          ? { kind: "visual", key: artifact.id, artifact }
          : { kind: "message", key: threadItemKey(item), item },
      );
    };
    if (hasWork) {
      const failed = work.some((item) => /error|fail/.test(item.status ?? ""));
      // MCP does not expose each intermediate message's start timestamp. Use the
      // real run duration only for a complete run; a recent partial window says Worked.
      const start = Date.parse(run?.startedAt ?? ""),
        end = Date.parse(run?.completedAt ?? "");
      const completeRun = items[0]?.position === 0 && promptsByRun.get(runId) === 1;
      const duration =
        !completeRun || boundary === "history" || !Number.isFinite(start) || !Number.isFinite(end)
          ? null
          : Math.max(0, Math.round((end - start) / 1000));
      const elapsed =
        duration === null
          ? ""
          : duration >= 60
            ? `${Math.floor(duration / 60)}m ${duration % 60}s`
            : `${duration}s`;
      const label = active
        ? "Working"
        : run?.status === "interrupted" || run?.status === "cancelled"
          ? "Stopped"
          : elapsed
            ? `Worked for ${elapsed}`
            : "Worked";
      rows.push({
        kind: "turn",
        key: `turn:${runId ?? "unknown"}:${boundary}`,
        items: work,
        label,
        active,
        failed,
      });
      if (terminal) push(terminal);
    } else for (const item of projected) push(item);
    entries = [];
  };
  for (const item of items) {
    if (threadUser(item)) {
      flush(true);
      rows.push({ kind: "message", key: threadItemKey(item), item });
      boundary = threadItemKey(item);
    } else {
      if (entries.length && entries[0].runId !== item.runId) {
        flush(true);
        boundary = threadItemKey(item);
      }
      if (item.text?.trim() || item.type !== "reasoning") entries.push(item);
    }
  }
  flush(false);
  return rows;
}
