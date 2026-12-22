import { readPullRequestTool, readTotPullRequest } from "./pull-request-tools.ts";
import { projectAuthorized } from "../connections.ts";
import { projectRoutineScope } from "./project-routines.ts";
import { readRoutinePrSnapshots, routinePrSnapshotsTool } from "./routine-pr-snapshots.ts";
import { projectThreadsTool, readProjectThreads } from "./project-threads.ts";
import { projectBoard, projectBoardTool } from "./project-board.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { ChatProjection } from "./contracts.ts";
import type { FleetRequest } from "../shared/host-links.ts";
import { fleetChangesState, fleetControlOperations } from "../shared/host-links.ts";
import { isRecord } from "../shared/json.ts";
import {
  projectPullRequestsTool,
  readRegisteredProjectPullRequests,
} from "./project-pull-requests.ts";

import {
  overviewDay,
  projectOverviewTool,
  readProjectOverview,
  pageOverview,
} from "./project-overview.ts";

export const hostTools: McpTool[] = [
  projectOverviewTool,
  projectThreadsTool,
  projectPullRequestsTool,
  projectBoardTool,
  readPullRequestTool,
  routinePrSnapshotsTool,
  {
    name: "tot_hosts",
    description:
      "List Tot's own host and explicitly paired Tot hosts, with exact host/environment IDs and read/control availability. Saved on the host, independent of desktop windows. Other T3 installations are separate. Does not pair, launch work or transfer browser credentials.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "tot_host_thread",
    description:
      "Inspect an exact paired Tot host (or hostId:local): capabilities lists providers; providerId pages actual models/options and readiness. projects/threads/thread read project work. questions/question/answer handle ordinary questions. requests/request/ respond inspect native requests and answer a single live permission approval: read request first, retain schemaHash, then choose accept/decline/cancel with stable clientRequestId. Accept requires Full access and existing task authority; session-wide/permanent grants and secrets stay unavailable. Changes need the selected access/Plan mode and remote control grant. Reconcile uncertain receipts without resending under a new ID. Organization supports pin/unpin/snooze/unsnooze/settle/unsettle/archive/unarchive/mark_unread. This does not launch, resume, interrupt, complete or delete work. New execution stays on Tot's contract-bound project path.",
    inputSchema: {
      type: "object",
      properties: {
        hostId: { type: "string" },
        operation: { enum: [...fleetControlOperations] },
        environmentId: { type: "string" },
        threadId: { type: "string" },
        projectId: { type: "string" },
        requestId: { type: "string" },
        schemaHash: { type: "string" },
        answers: { type: "object" },
        action: { type: "string" },
        snoozedUntil: { type: "string" },
        clientRequestId: { type: "string" },
        cursor: { type: "integer", minimum: 0 },
        providerId: { type: "string" },
        decision: { enum: ["accept", "decline", "cancel"] },
      },
      required: ["hostId", "operation"],
      additionalProperties: false,
    },
  },
];

export async function callHostTool(
  chat: T3ChatCoordinator,
  name: string,
  input: unknown,
  projection?: ChatProjection,
) {
  if (!isRecord(input)) throw new Error("Tot's host integration is unavailable.");
  if (
    name === "tot_host_thread" &&
    !fleetControlOperations.includes(input.operation as (typeof fleetControlOperations)[number])
  )
    throw new Error(
      "Use Tot's canonical task tools to assign project work. Host controls cannot prepare or launch assignments.",
    );
  const session = chat.requireSession();
  const receipt = chat.store.get(`provider-input:${session.activeInputId}`);
  const work = receipt && chat.work(receipt.workId);
  if (!receipt || !work?.run_id || chat.store.get(`report-only:${work.id}`))
    throw new Error("No live Tot request owns this host operation.");
  const authority = chat.source({
    workId: receipt.assignmentWorkId ?? work.id,
    sourceWorkId: work.id,
    coordinatorRunId: work.run_id,
  });
  const current =
    projection ??
    (await chat.rpc.request("orchestration.getThreadProjection", { threadId: session.threadId }));
  await authority.verify(current);
  const assertCurrent = () => {
    authority.assertCurrent();
    const active = chat.session();
    if (!active || active.id !== session.id || active.epoch !== session.epoch)
      throw new Error("This host operation belongs to a former Tot conversation.");
  };
  assertCurrent();
  if (name === projectThreadsTool.name) {
    if (receipt.routineScope || receipt.phase !== "accepted" || !["user", "request"].includes(receipt.kind) ||
        chat.store.get(`work-kind:${work.id}`)?.endsWith("control"))
      throw new Error("Project history requires an interactive Main request.");
    return readProjectThreads(chat, input, assertCurrent);
  }
  if (name === projectOverviewTool.name) {
    const scope = receipt.routineScope;
    if (
      (input.date !== undefined && typeof input.date !== "string") ||
      (input.timeZone !== undefined && typeof input.timeZone !== "string")
    )
      throw new Error("Use a YYYY-MM-DD date and an IANA timezone.");
    const ids = input.projectIds;
    if (
      ids !== undefined &&
      (!Array.isArray(ids) ||
        !ids.length ||
        ids.length > 100 ||
        ids.some((id) => typeof id !== "string" || !id.trim()))
    )
      throw new Error("Choose up to 100 exact registered project IDs.");
    if (scope?.projectId && ids?.some((id) => id !== scope.projectId))
      throw new Error("This routine is scoped to its saved project.");
    const projectIds = scope?.projectId ? [scope.projectId] : ids;
    const day = overviewDay(
      scope?.timeZone ?? input.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      scope?.scheduledFor ?? new Date().toISOString(),
      input.date,
    );
    const offset = input.offset ?? 0;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
      throw new Error("Use the returned nextOffset for more overview results.");
    const linked = projectIds ? [] : (chat.hostLinks?.view().hosts ?? []);
    const sources = await Promise.allSettled([
      readProjectOverview(chat.rpc, day, projectIds, assertCurrent),
      ...linked.map(async (host) => {
        if (!host.available) throw new Error("This Tot host’s pairing grant is unavailable.");
        const result = await chat.hostLinks!.call(
          host.id,
          {
            operation: "project_overview",
            environmentId: host.environmentId,
            reportDay: { date: day.date, timeZone: day.timeZone },
          },
          assertCurrent,
        );
        if (!Array.isArray(result.projects))
          throw new Error("This Tot host does not provide project overviews yet.");
        return {
          projects: result.projects as Awaited<ReturnType<typeof readProjectOverview>>["projects"],
        };
      }),
    ]);
    assertCurrent();
    if (projectIds && sources[0]?.status === "rejected") throw sources[0].reason;
    const hostGaps: { host: string; message: string }[] = [];
    const projects = sources.flatMap((source, index) => {
      const host = linked[index - 1]?.label ?? "This Tot host";
      if (source.status === "fulfilled")
        return source.value.projects.map((project) => ({ host, ...project }));
      hostGaps.push({
        host,
        message:
          source.reason instanceof Error
            ? source.reason.message.slice(0, 240)
            : "This Tot host could not be read.",
      });
      return [];
    });
    return { day, hostGaps, ...pageOverview(projects, offset) };
  }
  if (name === readPullRequestTool.name)
    return readTotPullRequest(chat, input, {
      environmentId: session.environmentId, projectId: receipt.routineScope?.projectId,
    }, assertCurrent);
  if (name === routinePrSnapshotsTool.name) {
    const projectId = receipt.routineScope?.projectId;
    const scope = projectRoutineScope(chat.store, work.id);
    const runId = work.run_id;
    const activeInput = session.activeInputId;
    if (!projectId || !activeInput || !scope || scope.occurrenceId !== work.id ||
        scope.target.projectId !== projectId || scope.target.environmentId !== session.environmentId)
      throw new Error("Only a saved project routine can batch PR snapshots. Use tot_pr_read for other reads.");
    const { routineId } = scope;
    const { workspaceRoot } = scope.target;
    const assertBatchCurrent = () => {
      assertCurrent();
      const active = chat.session();
      const liveReceipt = chat.store.get(`provider-input:${activeInput}`);
      const liveScope = projectRoutineScope(chat.store, work.id);
      if (active?.activeInputId !== activeInput || active.environmentId !== session.environmentId ||
          liveReceipt?.phase !== "accepted" || liveReceipt.kind !== "tool-result" ||
          liveReceipt.sessionId !== session.id || liveReceipt.runId !== runId ||
          liveReceipt.workId !== work.id || liveReceipt.routineScope?.projectId !== projectId ||
          chat.store.get(`work-kind:${work.id}`) !== "routine-control" ||
          liveScope?.occurrenceId !== work.id || liveScope.routineId !== routineId ||
          liveScope.target.projectId !== projectId || liveScope.target.environmentId !== session.environmentId ||
          liveScope.target.workspaceRoot !== workspaceRoot ||
          !projectAuthorized(chat.store, projectId, session.environmentId)) {
        throw new Error("The exact project routine is no longer current.");
      }
    };
    return readRoutinePrSnapshots(chat, input, {
      environmentId: session.environmentId, projectId, workspaceRoot,
    }, assertBatchCurrent);
  }
  if (name === projectBoardTool.name) {
    if (receipt.routineScope?.projectId && input.projectId !== receipt.routineScope.projectId)
      throw new Error("This routine is scoped to its saved project.");
    return projectBoard(chat, { environmentId: session.environmentId }, input, assertCurrent);
  }
  if (name === projectPullRequestsTool.name) {
    const result = await readRegisteredProjectPullRequests(chat.rpc, input, assertCurrent);
    assertCurrent();
    return result;
  }
  if (!chat.hostLinks || !chat.hostFleet) throw new Error("Tot's host integration is unavailable.");
  if (name === "tot_hosts")
    return { local: { hostId: "local", ...chat.hostFleet.descriptor() }, ...chat.hostLinks.view() };
  if (
    name !== "tot_host_thread" ||
    !fleetControlOperations.includes(input.operation as (typeof fleetControlOperations)[number])
  )
    throw new Error("Choose a supported Tot host operation.");
  const control =
    ["auto-accept-edits", "auto", "full-access"].includes(current.thread.runtimeMode) &&
    ["auto-accept-edits", "auto", "full-access"].includes(session.selection.runtimeMode ?? "") &&
    current.thread.interactionMode === "default";
  if (fleetChangesState(input.operation as FleetRequest["operation"]) && !control)
    throw new Error("Host changes require Allow edits or Full access, outside Plan mode.");
  if (
    input.operation === "respond" &&
    input.decision === "accept" &&
    (current.thread.runtimeMode !== "full-access" ||
      session.selection.runtimeMode !== "full-access")
  )
    throw new Error("Accepting an approval requires Full access in this Tot conversation.");
  const request = { ...input };
  delete request.hostId;
  request.callerMode = current.thread.runtimeMode;
  if (input.hostId === "local") {
    request.environmentId ??= session.environmentId;
    return chat.hostFleet.invoke(
      request,
      `coordinator:${session.id}:${session.epoch}:${work.run_id}`,
      control,
      assertCurrent,
    );
  }
  if (typeof input.hostId !== "string") throw new Error("Choose the exact hostId from tot_hosts.");
  return chat.hostLinks.call(input.hostId, request as unknown as FleetRequest, assertCurrent);
}
