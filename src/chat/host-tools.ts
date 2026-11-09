import type { McpTool } from "../shared/worker-mcp.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { ChatProjection } from "./contracts.ts";
import type { FleetRequest } from "../shared/host-links.ts";
import { fleetChangesState, fleetOperations } from "../shared/host-links.ts";
import { isRecord } from "../shared/json.ts";

export const hostTools: McpTool[] = [
  {
    name: "tot_hosts",
    description:
      "List Tot's own host and explicitly paired Tot hosts, with exact host/environment IDs and read/control availability. Saved on the host, independent of desktop windows. Other T3 installations are separate. Does not pair, launch work or transfer browser credentials.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "tot_host_thread",
    description:
      "Read projects, threads and ordinary pending questions on an exact paired Tot host (or hostId:local). Read question first and retain schemaHash to answer under the current request's existing authority. Never answer passwords, login tokens or permission approvals here. Changes require the selected access mode and default interaction mode, plus the remote host's control grant. Use stable clientRequestId for answer/organize and reconcile uncertain receipts instead of resending. This does not launch, resume, interrupt, complete or delete work. Organization supports pin/unpin/snooze/unsnooze/settle/unsettle/archive/unarchive/mark_unread. Paginate projects/threads with cursor; thread reads return bounded messages and recent runs. New execution stays on Tot's contract-bound project path.",
    inputSchema: {
      type: "object",
      properties: {
        hostId: { type: "string" },
        operation: { enum: [...fleetOperations] },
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
  if (!chat.hostLinks || !chat.hostFleet || !isRecord(input))
    throw new Error("Tot's host integration is unavailable.");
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
  if (name === "tot_hosts")
    return { local: { hostId: "local", ...chat.hostFleet.descriptor() }, ...chat.hostLinks.view() };
  if (
    name !== "tot_host_thread" ||
    !fleetOperations.includes(input.operation as FleetRequest["operation"])
  )
    throw new Error("Choose a supported Tot host operation.");
  const control =
    ["auto-accept-edits", "auto", "full-access"].includes(current.thread.runtimeMode) &&
    ["auto-accept-edits", "auto", "full-access"].includes(session.selection.runtimeMode ?? "") &&
    current.thread.interactionMode === "default";
  if (fleetChangesState(input.operation as FleetRequest["operation"]) && !control)
    throw new Error("Host changes require Allow edits or Full access, outside Plan mode.");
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
