import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { HostUpdateDecisionRef } from "../shared/host-update.ts";
import { isRecord, parseJson } from "../shared/json.ts";
import type { ChatProjection } from "./contracts.ts";
import { blockingUpdateDecision } from "./update-pause.ts";

const path = (dataDir: string) => join(dataDir, "host-update-decision.json");

export async function recordHostUpdateDecision(
  dataDir: string,
  attemptId: string,
  decision: HostUpdateDecisionRef,
) {
  await writeFile(path(dataDir), JSON.stringify({ attemptId, ...decision }), { mode: 0o600 });
}

export async function readHostUpdateDecision(input: {
  dataDir: string;
  attemptId: string;
  canReview: boolean;
  environmentId: string | undefined;
  project: (projectId: string) => { id: string; name: string } | undefined;
  projection: (threadId: string) => Promise<ChatProjection>;
}) {
  if (!input.canReview || !input.environmentId) return null;
  const saved = await readFile(path(input.dataDir), "utf8").then(parseJson).catch(() => null);
  if (!isRecord(saved) || saved.attemptId !== input.attemptId ||
      saved.environmentId !== input.environmentId ||
      typeof saved.projectId !== "string" || typeof saved.threadId !== "string" ||
      typeof saved.requestId !== "string") return null;
  const project = input.project(saved.projectId);
  if (!project) return null;
  const projection = await input.projection(saved.threadId).catch(() => null);
  if (!projection || projection.thread.id !== saved.threadId ||
      projection.thread.projectId !== saved.projectId || projection.thread.deletedAt ||
      projection.thread.archivedAt || !projection.runs.some(run =>
        ["running", "waiting", "starting", "queued"].includes(run.status))) return null;
  const request = projection.runtimeRequests.find(item =>
    item.id === saved.requestId && blockingUpdateDecision(item));
  if (!request) return null;
  return {
    environmentId: input.environmentId,
    projectId: saved.projectId,
    projectTitle: project.name,
    botId: project.id,
    threadId: saved.threadId,
    threadTitle: projection.thread.title,
    requestId: request.id,
    kind: request.kind,
  };
}
