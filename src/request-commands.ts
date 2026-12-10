import { ownerRequestId } from "./request-owner.ts";
import { REQUEST_LIFECYCLE_ACTIONS, THREAD_HOLD_ACTIONS } from "./request-command-schema.ts";
import { taskRevisions } from "./task-activity.ts";
import { isCanonicalTask } from "./task-acceptance.ts";
import { continuationGate } from "./autonomous-coordination.ts";
import { controlMembers } from "./chat/control-scope.ts";
import { isRecord } from "./shared/json.ts";
import type { Store } from "./store.ts";

/**
 * Tot's request and thread commands. Each genuine operation that remains from the retired task
 * controls runs through that control's guarded implementation, addressed by request or exact
 * thread run. Status bookkeeping for cards has no command.
 */
/** A tot_requests call that changes lifecycle or ordering runs as a provider command. */
export const requestCommand = (args: unknown) =>
  isRecord(args) &&
  (REQUEST_LIFECYCLE_ACTIONS.includes(args.action as never) || args.action === "order");

type Translation = { name: string; args: Record<string, unknown> } | { result: unknown };
const omit = (args: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(args).filter(([key]) => !keys.includes(key)));

/**
 * The worker result an update is about: the control turn's member for that exact thread run, or
 * its only result when the turn concerns one.
 */
function resultWorkId(
  store: Pick<Store, "get">,
  controlWorkId: string,
  threadId: unknown,
  runId: unknown,
) {
  const members = controlMembers(store.get(`worker-control:${controlWorkId}`));
  const match =
    threadId === undefined && runId === undefined && members.length === 1
      ? members[0]
      : members.find((member) => member.threadId === threadId && member.runId === runId);
  if (!match) throw new Error("Report a result for the exact worker thread run this update is about.");
  return match.workId;
}

/**
 * Translates a request or thread command into the guarded implementation that performs it, or
 * returns null when the call is already a direct operation. Unknown retired operations refuse.
 */
export function translateCommand(
  store: Store,
  name: string,
  args: Record<string, unknown>,
  current: { workId: string; controlWorkId: string },
): Translation | null {
  if (name === "tot_requests" && REQUEST_LIFECYCLE_ACTIONS.includes(args.action as never)) {
    if (typeof args.commandId !== "string" || !args.commandId)
      throw new Error("Give this lifecycle command a stable commandId.");
    return {
      name: "tot_lifecycle",
      args: {
        ...omit(args, ["commandId", "revision", "offset"]),
        requestId: args.commandId,
        workId: typeof args.workId === "string" ? args.workId : current.workId,
      },
    };
  }
  if (name === "tot_requests" && args.action === "order")
    return {
      name: "tot_followthrough",
      args: {
        ...omit(args, ["action", "workId", "commandId", "revision", "reason"]),
        ...(typeof args.workId === "string" ? { taskId: ownerRequestId(store, args.workId) } : {}),
      },
    };
  if (name === "tot_agent_control" && THREAD_HOLD_ACTIONS.includes(args.action as never)) {
    const requestId = typeof args.requestId === "string" ? args.requestId : current.workId;
    const taskId = ownerRequestId(store, requestId);
    // Work a project bot or persona started in its own conversation has no Main task, and nothing
    // can hold it there: say so instead of refusing, so nobody hunts for a hold that isn't there.
    if (args.action === "release-hold" && !taskId.startsWith("ordered:") && !isCanonicalTask(store, taskId) &&
        !continuationGate(store, taskId))
      return { result: { released: false, held: false,
        note: "Nothing holds this request. If its worker was refused, that refusal came from its own gate, not a hold." } };
    return {
      name: "tot_task_activity",
      args: {
        ...omit(args, ["action", "requestId", "commandId", "threadId", "runId", "environmentId"]),
        action: args.action === "amend" ? "amend" : "resume",
        taskId,
        // The guarded implementation's own idempotency key.
        ...(typeof args.commandId === "string" ? { requestId: args.commandId } : {}),
        // The guarded implementation checks a revision; the command acts on the current one.
        revision: taskRevisions(store, taskId).revision,
        ...(typeof args.threadId === "string" ? { workerThreadId: args.threadId } : {}),
      },
    };
  }
  if (name === "tot_result") {
    if (args.action === "report")
      return {
        name: "tot_task_update",
        args: {
          ...omit(args, ["action", "threadId", "runId", "requestId", "url"]),
          workId: resultWorkId(store, current.controlWorkId, args.threadId, args.runId),
        },
      };
    if (["link-pr", "unlink-pr", "read-prs"].includes(String(args.action)))
      return {
        name: "tot_task_pr",
        args: {
          action: args.action === "link-pr" ? "link" : args.action === "unlink-pr" ? "unlink" : "read",
          ...(args.action === "read-prs" && typeof args.requestId !== "string"
            ? {}
            : {
                taskId: ownerRequestId(
                  store,
                  typeof args.requestId === "string" ? args.requestId : current.workId,
                ),
              }),
          ...(typeof args.url === "string" ? { url: args.url } : {}),
        },
      };
    throw new Error("Choose report, link-pr, unlink-pr or read-prs.");
  }
  return null;
}
