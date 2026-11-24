import type { McpTool } from "../shared/worker-mcp.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { ChatProjection } from "./contracts.ts";
import type { FleetRequest } from "../shared/host-links.ts";
import { fleetChangesState, fleetControlOperations } from "../shared/host-links.ts";
import { isRecord } from "../shared/json.ts";
import { projectPullRequestsTool, readProjectPullRequests } from "./project-pull-requests.ts";

export const hostTools: McpTool[] = [
  projectPullRequestsTool,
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
  if (!isRecord(input))
    throw new Error("Tot's host integration is unavailable.");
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
  if (name === projectPullRequestsTool.name) {
    const result = await readProjectPullRequests(input, async (request) => {
      assertCurrent();
      return chat.rpc.request("pullRequests.list", request);
    });
    assertCurrent();
    return result;
  }
  if (!chat.hostLinks || !chat.hostFleet)
    throw new Error("Tot's host integration is unavailable.");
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
