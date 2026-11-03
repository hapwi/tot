import type { ChatThreadState } from "./thread.ts";

export type WorkerActivity = { label: string; spinning: boolean };

/** Summarize this thread's real run and public event types without reading reasoning text. */
export function workerActivity(
  state: Pick<ChatThreadState, "projection" | "status">,
): WorkerActivity | null {
  const projection = state.projection;
  if (!projection) return null;
  const run = projection.runs.findLast((run) =>
    ["preparing", "queued", "starting", "running", "waiting"].includes(run.status),
  );
  if (!run) return null;
  if (state.status !== "live") return { label: "Syncing activity…", spinning: false };
  if (run.status === "waiting") return { label: "Waiting for input", spinning: false };
  if (run.status === "queued") return { label: "Queued", spinning: false };
  if (run.status === "preparing") return { label: "Preparing workspace…", spinning: true };
  if (run.status === "starting") return { label: "Starting…", spinning: true };
  const item = projection.visibleTurnItems.findLast(
    ({ sourceThreadId, item }) =>
      sourceThreadId === projection.thread.id &&
      item.runId === run.id &&
      ["running", "pending"].includes(item.status),
  )?.item;
  let label = "Working…";
  switch (item?.type) {
    case "reasoning":
      label = "Thinking…";
      break;
    case "command_execution":
      label = "Running command…";
      break;
    case "file_change":
      label = "Editing files…";
      break;
    case "file_search":
      label = "Searching files…";
      break;
    case "web_search":
      label = "Searching the web…";
      break;
    case "dynamic_tool":
      label = item.toolName ? `Using ${item.toolName}…` : "Using tool…";
      break;
    case "assistant_message":
      label = "Responding…";
      break;
    case "error":
      if (item.retry) label = "Reconnecting to provider…";
      break;
  }
  return { label, spinning: true };
}
