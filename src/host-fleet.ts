import { createHash } from "node:crypto";
import type { T3ChatCoordinator } from "./chat/coordinator.ts";
import type { FleetRequest } from "./shared/host-links.ts";
import { fleetChangesState, fleetOperations } from "./shared/host-links.ts";
import { isRecord } from "./shared/json.ts";
import type { ChatCommand } from "./chat/contracts.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const text = (value: unknown, name: string) => {
  if (typeof value !== "string" || !value.trim() || value.length > 200)
    throw new Error(`Give an exact ${name} of 1–200 characters.`);
  return value;
};

/** Fixed Tot operations. No arbitrary RPC forwarding, filesystem endpoints or execution launch. */
export class TotHostFleet {
  readonly chat: T3ChatCoordinator;
  constructor(chat: T3ChatCoordinator) {
    this.chat = chat;
  }
  descriptor() {
    return {
      product: "Tot",
      protocol: "tot-fleet-v1",
      environmentId: this.chat.rpc.runtime().environmentId,
      operations: fleetOperations,
      execution: false,
      watchProtocol: "tot-watch-v1",
    };
  }
  async invoke(input: unknown, actorId: string, canControl: boolean, assertCurrent = () => {}) {
    if (!isRecord(input) || !fleetOperations.includes(input.operation as FleetRequest["operation"]))
      throw new Error("Choose a supported Tot host operation.");
    const request = input as unknown as FleetRequest;
    const environmentId = this.descriptor().environmentId;
    if (request.environmentId !== environmentId)
      throw new Error("The requested Tot environment changed. No other host was used.");
    const mutation = fleetChangesState(request.operation);
    if (mutation && !canControl)
      throw new Error(
        "This Tot host grant allows reading only. Control access is required for changes.",
      );
    const key = mutation
      ? (`host-fleet-receipt:${hash([actorId, environmentId, text(request.clientRequestId, "clientRequestId")])}` as const)
      : null;
    const fingerprint = hash(request);
    const previous = key
      ? this.chat.store.get<{ fingerprint: string; phase: string; result?: unknown }>(key)
      : null;
    if (previous && previous.fingerprint !== fingerprint)
      throw new Error(
        "That clientRequestId belongs to a different operation. Preserve its receipt.",
      );
    if (previous?.phase === "accepted") {
      assertCurrent();
      return previous.result;
    }
    if (previous && request.operation === "answer")
      throw new Error(
        "The earlier answer's acceptance is uncertain. Read that exact pending question before any further action; no second answer was sent.",
      );
    const snapshot = await this.chat.rpc.shellSnapshot();
    assertCurrent();
    if (this.descriptor().environmentId !== environmentId)
      throw new Error("The Tot backend changed while reading its state.");
    const projects = snapshot.projects.filter(
      (project) =>
        project.workspaceRoot !== this.chat.rpc.runtime().workspace &&
        project.id !== this.chat.session()?.projectId,
    );
    const projectIds = new Set(projects.map((project) => project.id));
    const threads = [...snapshot.threads, ...snapshot.archivedThreads].filter(
      (thread) => projectIds.has(thread.projectId) && !thread.deletedAt,
    );
    const cursor = request.cursor ?? 0;
    if (!Number.isSafeInteger(cursor) || cursor < 0)
      throw new Error("Use a nonnegative page cursor.");
    if (request.operation === "projects")
      return {
        environmentId,
        projects: projects
          .slice(cursor, cursor + 30)
          .map((project) => ({
            id: project.id,
            title: project.title,
            workspaceRoot: project.workspaceRoot,
          })),
        nextCursor: cursor + 30 < projects.length ? cursor + 30 : null,
      };
    if (request.operation === "threads") {
      if (request.projectId !== undefined && !projectIds.has(request.projectId))
        throw new Error("Choose a registered project on this Tot host.");
      const rows = threads.filter(
        (thread) =>
          !thread.lineage.parentThreadId &&
          (!request.projectId || thread.projectId === request.projectId),
      );
      return {
        environmentId,
        threads: rows
          .slice(cursor, cursor + 30)
          .map((thread) => ({
            threadId: thread.id,
            projectId: thread.projectId,
            title: thread.title,
            status: thread.status,
            runId: thread.latestRunId,
            pendingRequest: thread.pendingRuntimeRequest,
            archived: Boolean(thread.archivedAt),
          })),
        nextCursor: cursor + 30 < rows.length ? cursor + 30 : null,
      };
    }
    const threadId = text(request.threadId, "threadId");
    const thread = threads.find((thread) => thread.id === threadId);
    if (!thread)
      throw new Error(
        "Choose a project thread on this Tot host; private conversation threads are excluded.",
      );
    const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"];
    if (
      mutation &&
      request.callerMode !== undefined &&
      (!modes.includes(request.callerMode) ||
        modes.indexOf(thread.runtimeMode) > modes.indexOf(request.callerMode))
    )
      throw new Error("This thread's access mode exceeds the calling Tot conversation's mode.");
    if (request.operation === "thread") {
      const result = await this.chat.worker.call("t3_thread_read", {
        threadId,
        afterPosition: cursor ? cursor : undefined,
        limit: 8,
        runLimit: 5,
        maxCharsPerItem: 1200,
      });
      assertCurrent();
      return { ...result, environmentId };
    }
    if (request.operation === "questions") {
      const result = await this.chat.worker.call("t3_pending_request_list", { threadId });
      assertCurrent();
      return { ...result, environmentId, threadId };
    }
    let question: Awaited<ReturnType<typeof this.question>> | undefined;
    if (["question", "answer"].includes(request.operation)) {
      question = await this.question(threadId, text(request.requestId, "requestId"));
      assertCurrent();
      if (request.operation === "question") return { environmentId, threadId, ...question };
      if (request.schemaHash !== question.schemaHash)
        throw new Error("The question changed. Read its current schema before answering.");
      if (
        !isRecord(request.answers) ||
        Object.keys(request.answers).length > 20 ||
        !Object.values(request.answers).every(
          (value) =>
            (typeof value === "string" && value.length <= 8000) ||
            (Array.isArray(value) &&
              value.length <= 30 &&
              value.every((item) => typeof item === "string" && item.length <= 8000)),
        )
      )
        throw new Error("Use bounded text or choice answers for this exact question.");
    }
    const clientRequestId = text(request.clientRequestId, "clientRequestId");
    assertCurrent();
    this.chat.store.set(key!, { fingerprint, phase: "dispatching" });
    let result: unknown;
    if (request.operation === "answer") {
      result = {
        environmentId,
        threadId,
        ...(await this.chat.worker.call("t3_pending_request_respond", {
          threadId,
          requestId: question!.requestId,
          answers: request.answers as Record<string, unknown>,
        })),
      };
    } else {
      const action = request.action;
      if (
        ["archive", "settle", "snooze"].includes(action ?? "") &&
        (thread.activeRunId ||
          thread.pendingRuntimeRequest ||
          ["queued", "preparing", "starting", "running", "waiting"].includes(thread.status))
      )
        throw new Error(
          "Keep active work and pending questions visible. Stop work through its exact task controls first.",
        );
      const base = {
        threadId,
        commandId: `tot-fleet:${hash([actorId, environmentId, clientRequestId])}`,
      };
      let command: ChatCommand;
      switch (action) {
        case "pin":
        case "unpin":
        case "settle":
        case "archive":
        case "unarchive":
          command = { ...base, type: `thread.${action}` };
          break;
        case "unsettle":
        case "unsnooze":
          command = { ...base, type: `thread.${action}`, reason: "user" };
          break;
        case "mark_unread":
          command = { ...base, type: "thread.mark-unread" };
          break;
        case "snooze":
          if (
            typeof request.snoozedUntil !== "string" ||
            !/([zZ]|[+-]\d{2}:\d{2})$/.test(request.snoozedUntil) ||
            !Number.isFinite(Date.parse(request.snoozedUntil)) ||
            Date.parse(request.snoozedUntil) <= Date.now()
          )
            throw new Error("Choose a future snooze time with its timezone.");
          command = {
            ...base,
            type: "thread.snooze",
            snoozedUntil: new Date(request.snoozedUntil).toISOString(),
          };
          break;
        default:
          throw new Error(
            "Choose a supported organization action. Deletion, model changes and execution are unavailable here.",
          );
      }
      assertCurrent();
      result = { environmentId, threadId, ...(await this.chat.command(command)) };
    }
    this.chat.store.set(key!, { fingerprint, phase: "accepted", result });
    return result;
  }
  private async question(threadId: string, requestId: string) {
    const listed = await this.chat.worker.call("t3_pending_request_list", { threadId });
    if (!listed.requestIds.includes(requestId))
      throw new Error("That question is no longer pending. No answer was sent.");
    const result = await this.chat.worker.call("t3_pending_request_read", { threadId, requestId });
    return { ...result, schemaHash: hash(result.questions) };
  }
}
