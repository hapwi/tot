import type { StateProjector } from "./state-feed.ts";
import type { ServerResponse } from "node:http";

// Match T3's LiveStreamBudget approach: bound retained output and recover through the
// existing durable snapshot/cursor rather than accumulating an unlimited slow-client queue.
export const MAX_EVENT_STREAM_BYTES = 8 * 1024 * 1024;

export function writeEvent(response: ServerResponse, frame: string) {
  if (response.destroyed || response.writableEnded) return false;
  if (response.writableLength + Buffer.byteLength(frame) > MAX_EVENT_STREAM_BYTES) {
    response.destroy();
    return false;
  }
  response.write(frame);
  return true;
}

export function streamUserMessages(
  projector: StateProjector,
  clients: Set<ServerResponse>,
  wakeHistory?: () => void,
) {
  return projector.store.subscribe((table, key) => {
    if (table !== "messages" || !key || (!clients.size && !wakeHistory)) return;
    // Intake can finish attaching photos and reply metadata in the same synchronous turn.
    queueMicrotask(() => {
      const [row] = projector.store.all("messages", "id = ?", key);
      if (!row) return;
      wakeHistory?.();
      if (row.role !== "user" || !clients.size) return;
      const frame = `event: user-message\ndata: ${JSON.stringify(projector.message(row))}\n\n`;
      for (const client of clients) writeEvent(client, frame);
    });
  });
}
