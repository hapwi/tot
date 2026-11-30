import { isRecord } from "./json.ts";

export type ProjectWorkerDetail = {
  title: string;
  threadId: string;
  runId: string;
  environmentId: string;
  status: string;
  text: string;
  truncated: boolean;
};

export const workerDetailKind = "tot-worker-detail";

/** Only server-recorded project assessments carry worker evidence into the transcript. */
export function projectWorkerDetails(message?: {
  id: string;
  role: string;
  creationSource?: string | null;
  context?: { records: readonly unknown[] } | null;
}): ProjectWorkerDetail[] {
  if (message?.role !== "assistant" || message.creationSource !== "server" ||
      !message.id.startsWith("act-as-reply:")) return [];
  return (message.context?.records ?? []).flatMap(record => {
    if (!isRecord(record) || record.kind !== workerDetailKind || !isRecord(record.payload)) return [];
    const { title, threadId, runId, environmentId, status, text, truncated } = record.payload;
    if (typeof title !== "string" || typeof threadId !== "string" || typeof runId !== "string" ||
        typeof environmentId !== "string" || typeof status !== "string" || typeof text !== "string" ||
        typeof truncated !== "boolean") return [];
    return [{ title, threadId, runId, environmentId, status, text, truncated }];
  });
}
