import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { projectRecoveryProof, type ProjectRecoveryClaim } from "../../backend/apps/server/src/totProjectRecovery.ts";
import { actingFor } from "../acting-for.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { isRecord } from "../shared/json.ts";
import { automationPaused } from "./automation-pause.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { ChatRun } from "./contracts.ts";

export function recoveryRunIds(runs: readonly ChatRun[], id: string): string[] {
  const ids = [id];
  while (ids.length < 32) {
    const source = runs.find((run) => run.id === ids.at(-1))?.usageLimitContinuationOfRunId;
    if (!source || ids.includes(source)) break;
    ids.push(source);
  }
  return ids;
}

export function projectRecoveryOwner(
  store: T3ChatCoordinator["store"],
  environmentId: string,
  threadId: string,
  runIds: readonly string[],
) {
  for (const runId of runIds) {
    const owner = actingFor(store, { environmentId, threadId, runId });
    if (owner) return owner;
  }
  return actingFor(store, { environmentId, threadId });
}

export function projectRecoveryAllowed(chat: T3ChatCoordinator, claim: ProjectRecoveryClaim) {
  const { store, actAs } = chat;
  const session = chat.session();
  if (!session || session.environmentId !== chat.rpc.runtime().environmentId ||
      automationPaused(store, session)) return false;
  const { projectId, parentThreadId, threadId, runIds, originalTaskId } = claim;
  const bot = actAs?.threadOwner(parentThreadId);
  if (!bot?.projectBot || bot.projectId !== projectId ||
      store.get(`project-bot-thread:${parentThreadId}`) !== bot.id ||
      store.get(`closed-worker:${session.environmentId}:${threadId}`) ||
      runIds.some((id) => store.get(`stopped-run:${id}`))) return false;
  const owner = projectRecoveryOwner(store, session.environmentId, threadId, runIds);
  if (owner?.route !== "child" || owner.projectId !== projectId || owner.stopped ||
      (!owner.runId && (!originalTaskId || owner.taskId !== originalTaskId))) return false;
  return !continuationGate(store, owner.originId) &&
    !(owner.taskId && continuationGate(store, owner.taskId));
}

export async function authorizeProjectRecovery(chat: T3ChatCoordinator, req: IncomingMessage, body: unknown) {
  if (req.method !== "POST" || req.headers.origin ||
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? ""))
    return null;
  const id = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 1000;
  if (!isRecord(body) || !id(body.threadId) || !id(body.parentThreadId) || !id(body.projectId) ||
      (body.originalTaskId !== null && !id(body.originalTaskId)) ||
      !Array.isArray(body.runIds) || !body.runIds.length || body.runIds.length > 32 ||
      !body.runIds.every(id)) return null;
  const key = (await readFile(chat.rpc.runtime().secretFile, "utf8")).trim();
  const expected = `Bearer ${projectRecoveryProof(key, JSON.stringify(body))}`;
  const provided = req.headers.authorization ?? "";
  if (Buffer.byteLength(provided) !== expected.length ||
      !timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) return null;
  return projectRecoveryAllowed(chat, {
    projectId: body.projectId, parentThreadId: body.parentThreadId, threadId: body.threadId,
    runIds: body.runIds, originalTaskId: body.originalTaskId,
  });
}
