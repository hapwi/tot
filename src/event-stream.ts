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
