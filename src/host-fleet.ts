import { createHash } from "node:crypto";
import type { T3ChatCoordinator } from "./chat/coordinator.ts";
import type { FleetRequest } from "./shared/host-links.ts";
import { fleetChangesState, fleetOperations, fleetControlOperations } from "./shared/host-links.ts";
import { isRecord } from "./shared/json.ts";
import type { ChatCommand } from "./chat/contracts.ts";
import { hostCapabilities } from "./host-capabilities.ts";
import { hostRequests, approvalCommand, type HostApproval } from "./host-approvals.ts";
import { overviewDay, readProjectOverview } from "./chat/project-overview.ts";
import { HostAssignments } from "./host-assignments.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const text = (value: unknown, name: string) => {
  if (typeof value !== "string" || !value.trim() || value.length > 200)
    throw new Error(`Give an exact ${name} of 1–200 characters.`);
  return value;
};

/** Fixed Tot operations. Assignment reservations allocate identity but start no execution. */
export class TotHostFleet {
  readonly chat: T3ChatCoordinator;
  private readonly inFlight = new Map<string, { fingerprint: string; promise: Promise<unknown> }>();
  constructor(chat: T3ChatCoordinator) {
    this.chat = chat;
  }
  descriptor() {
    return {
      product: "Tot",
      protocol: "tot-fleet-v1",
      environmentId: this.chat.rpc.runtime().environmentId,
      operations: fleetControlOperations,
      assignmentProtocol: "tot-assignment-reservation-v1",
      execution: false,
      watchProtocol: "tot-watch-v1",
    };
  }
  async invoke(input: unknown, actorId: string, canControl: boolean, assertCurrent = () => {}) {
    if (!isRecord(input) || !fleetOperations.includes(input.operation as FleetRequest["operation"]))
      throw new Error("Choose a supported Tot host operation.");
    const request = input as unknown as FleetRequest;
    const environmentId = this.descriptor().environmentId;
    if (!environmentId || request.environmentId !== environmentId)
      throw new Error("The requested Tot environment changed. No other host was used.");
    this.assertHost(environmentId, assertCurrent);
    const mutation = fleetChangesState(request.operation);
    if (mutation && !canControl)
      throw new Error(
        "This Tot host grant allows reading only. Control access is required for changes.",
      );
    if (!mutation) {
      const result = await this.invokeOnce(request, actorId, environmentId, assertCurrent);
      this.assertHost(environmentId, assertCurrent);
      return result;
    }
    const key = hash([actorId, environmentId, text(request.clientRequestId, "clientRequestId")]);
    const fingerprint = hash(request);
    const existing = this.inFlight.get(key);
    if (existing && existing.fingerprint !== fingerprint)
      throw new Error(
        "That clientRequestId belongs to a different operation. Preserve its receipt.",
      );
    // Claim the in-flight operation before the first caller yields to its snapshot/schema reads.
    // Ordinary question answers have no native retry key, so a saved receipt alone is too late.
    const flight = existing ?? {
      fingerprint,
      promise: this.invokeOnce(request, actorId, environmentId, assertCurrent),
    };
    if (!existing) this.inFlight.set(key, flight);
    try {
      const result = await flight.promise;
      // Joining an existing request never inherits its caller's still-valid grant.
      this.assertHost(environmentId, assertCurrent);
      return result;
    } finally {
      if (this.inFlight.get(key) === flight) this.inFlight.delete(key);
    }
  }
  private assertHost(environmentId: string, assertCurrent: () => void) {
    assertCurrent();
    if (this.descriptor().environmentId !== environmentId)
      throw new Error("The Tot operation environment changed. No other host was used.");
    const connection = this.chat.worker.connection();
    if (connection?.owner !== "tot" || connection.environmentId !== environmentId)
      throw new Error(
        "Tot's owned project connection is not ready. Retry after host initialization; the separate T3 app was not used.",
      );
  }
  private async invokeOnce(
    request: FleetRequest,
    actorId: string,
    environmentId: string,
    assertCurrent: () => void,
  ) {
    const check = () => this.assertHost(environmentId, assertCurrent);
    const mutation = fleetChangesState(request.operation);
    if (request.operation === "respond") {
      if (!["accept", "decline", "cancel"].includes(String(request.decision)))
        throw new Error(
          "Choose a one-time decision. Session-wide and permanent grants are unavailable here.",
        );
      if (request.decision === "accept" && request.callerMode !== "full-access")
        throw new Error(
          "Accepting an approval requires Full access in the calling Tot conversation.",
        );
    }
    const key = mutation
      ? (`host-fleet-receipt:${hash([actorId, environmentId, text(request.clientRequestId, "clientRequestId")])}` as const)
      : null;
    const fingerprint = hash(request);
    const previous = key
      ? this.chat.store.get<{
          fingerprint: string;
          phase: string;
          result?: unknown;
          command?: ChatCommand;
        }>(key)
      : null;
    if (previous && previous.fingerprint !== fingerprint)
      throw new Error(
        "That clientRequestId belongs to a different operation. Preserve its receipt.",
      );
    if (previous?.phase === "accepted" && request.operation !== "reserve_assignment") {
      check();
      return previous.result;
    }
    if (previous && request.operation === "answer")
      throw new Error(
        "The earlier answer's acceptance is uncertain. Read that exact pending question before any further action; no second answer was sent.",
      );
    const cursor = request.cursor ?? 0;
    if (!Number.isSafeInteger(cursor) || cursor < 0)
      throw new Error("Use a nonnegative page cursor.");
    if (request.operation === "capabilities")
      return hostCapabilities(this.chat, request.providerId, cursor, check);
    if (request.operation === "project_overview") {
      const date = text(request.reportDay?.date, "report date");
      const timeZone = text(request.reportDay?.timeZone, "report timezone");
      return readProjectOverview(
        this.chat.rpc,
        overviewDay(timeZone, new Date().toISOString(), date),
        undefined,
        check,
      );
    }
    const snapshot = await this.chat.rpc.shellSnapshot();
    check();
    if (this.descriptor().environmentId !== environmentId)
      throw new Error("The Tot backend changed while reading its state.");
    const projects = snapshot.projects.filter(
      (project) =>
        project.workspaceRoot !== this.chat.rpc.runtime().workspace &&
        project.id !== this.chat.session()?.projectId,
    );
    const projectIds = new Set(projects.map((project) => project.id));
    if (
      request.operation === "reserve_assignment" ||
      request.operation === "assignment_reservation"
    ) {
      const assignments = new HostAssignments(this.chat.store);
      if (
        request.operation === "reserve_assignment" &&
        (!isRecord(request.assignment) || !projectIds.has(String(request.assignment.projectId)))
      )
        throw new Error("Reserve an assignment only in a registered project on this Tot host.");
      const reservation =
        request.operation === "reserve_assignment"
          ? assignments.reserve(actorId, environmentId, request.clientRequestId, request.assignment)
          : assignments.read(actorId, environmentId, request.clientRequestId);
      if (!projectIds.has(reservation.projectId))
        throw new Error("The reserved project is no longer visible on this Tot host.");
      check();
      const result = { environmentId, reservation, execution: false };
      if (request.operation === "reserve_assignment")
        this.chat.store.set(key!, { fingerprint, phase: "accepted", result });
      return result;
    }
    const threads = [...snapshot.threads, ...snapshot.archivedThreads].filter(
      (thread) => projectIds.has(thread.projectId) && !thread.deletedAt,
    );
    if (request.operation === "projects") {
      if (request.projectId !== undefined && !projectIds.has(request.projectId))
        throw new Error("Choose a registered project on this Tot host.");
      const rows = request.projectId
        ? projects.filter((project) => project.id === request.projectId)
        : projects;
      return {
        environmentId,
        projects: rows.slice(cursor, cursor + 30).map((project) => ({
          id: project.id,
          title: project.title,
          workspaceRoot: project.workspaceRoot,
        })),
        nextCursor: cursor + 30 < rows.length ? cursor + 30 : null,
      };
    }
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
        threads: rows.slice(cursor, cursor + 30).map((thread) => ({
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
    if (["requests", "request", "respond"].includes(request.operation)) {
      if (previous?.command && request.operation === "respond") {
        const command = previous.command;
        if (
          command.type !== "runtime-request.respond" ||
          command.threadId !== threadId ||
          command.requestId !== request.requestId ||
          command.decision !== request.decision
        )
          throw new Error("The retained approval receipt does not match this exact response.");
        check();
        const result = {
          environmentId,
          threadId,
          requestId: request.requestId,
          decision: request.decision,
          ...(await this.chat.command(command)),
        };
        this.chat.store.set(key!, { ...previous, phase: "accepted", result });
        return result;
      }
      const view = await hostRequests(
        this.chat,
        threadId,
        request.operation === "requests" ? undefined : text(request.requestId, "requestId"),
        cursor,
        check,
      );
      check();
      if (request.operation !== "respond") return { ...view, environmentId, threadId };
      const command = approvalCommand(
        threadId,
        view as HostApproval,
        request.decision,
        request.schemaHash,
        `tot-fleet:${hash([actorId, environmentId, request.clientRequestId])}`,
      );
      this.chat.store.set(key!, { fingerprint, phase: "dispatching", command });
      check();
      const result = {
        environmentId,
        threadId,
        requestId: request.requestId,
        decision: request.decision,
        ...(await this.chat.command(command)),
      };
      this.chat.store.set(key!, { fingerprint, phase: "accepted", command, result });
      return result;
    }
    if (request.operation === "thread") {
      const result = await this.chat.worker.call("t3_thread_read", {
        threadId,
        afterPosition: cursor ? cursor : undefined,
        limit: 8,
        runLimit: 5,
        maxCharsPerItem: 1200,
      });
      check();
      return { ...result, environmentId };
    }
    if (request.operation === "questions") {
      const result = await this.chat.worker.call("t3_pending_request_list", { threadId });
      check();
      return { ...result, environmentId, threadId };
    }
    let question: Awaited<ReturnType<TotHostFleet["question"]>> | undefined;
    if (["question", "answer"].includes(request.operation)) {
      question = await this.question(threadId, text(request.requestId, "requestId"));
      check();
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
    check();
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
      check();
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
