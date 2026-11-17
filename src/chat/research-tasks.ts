import type { ReadStore } from "../store.ts";
import type { RetainedRequest } from "./requests.ts";

/** Project workers and private research retain separate execution/authority records. */
export function researchTasks(store: ReadStore) {
  const retained = new Map<string, RetainedRequest>();
  for (const row of store.db
    .prepare(
      "SELECT value FROM settings WHERE key GLOB 'chat-retained-request:*' AND json_extract(value,'$.retained')=1 AND json_extract(value,'$.retention')='explicit'",
    )
    .all()) {
    const request = JSON.parse(String(row.value)) as RetainedRequest;
    const session = store.get(`chat-session:${request.sessionId}`);
    if (session?.epoch === request.epoch && session.threadId === request.threadId)
      retained.set(request.workId, request);
  }
  const byWork = new Map<
    string,
    {
      threadId: string;
      environmentId: string;
      status: string;
      result?: string;
      request?: RetainedRequest;
    }[]
  >();
  for (const row of store.db
    .prepare(
      "SELECT value FROM settings WHERE key GLOB 'chat-child-receipt:*' AND json_extract(value,'$.accepted')=1",
    )
    .all()) {
    const receipt = JSON.parse(String(row.value));
    const session = store.get(`chat-session:${receipt.sessionId}`);
    if (
      !session ||
      session.environmentId !== receipt.environmentId ||
      session.threadId !== receipt.threadId
    )
      continue;
    const child = store.get<{
      id: string;
      environmentId: string;
      threadId: string;
      status: string;
    }>(`chat-native-child:${receipt.sessionId}:${receipt.taskId}`);
    if (
      child &&
      (child.id !== receipt.taskId ||
        child.environmentId !== receipt.environmentId ||
        child.threadId !== receipt.threadId)
    )
      continue;
    const request = store.get<RetainedRequest>(`chat-retained-request:${receipt.sourceWorkId}`);
    const items = byWork.get(receipt.sourceWorkId) ?? [];
    items.push({
      threadId: receipt.childThreadId,
      environmentId: receipt.environmentId,
      status:
        child?.status ??
        receipt.result?.structuredContent?.status ??
        (receipt.projectionResult === undefined ? "queued" : "completed"),
      ...(typeof receipt.projectionResult === "string" ? { result: receipt.projectionResult } : {}),
      ...(request && request.sessionId === receipt.sessionId && request.threadId === receipt.threadId
        ? { request }
        : {}),
    });
    byWork.set(receipt.sourceWorkId, items);
  }
  return { children: byWork, retained };
}
