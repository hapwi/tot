import { reviewedCleanupGuidance } from "../../backend/packages/shared/src/totProjectGuidance.ts";
import { createHash } from "node:crypto";
import { isAsyncUserQuestion, isProjectWorkerThread } from "../../backend/packages/shared/src/projectWorkerQuestion.ts";
import { actingFor, type ActingFor } from "../acting-for.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { selectedChatProject } from "../shared/chat-recipients.ts";
import { isRecord } from "../shared/json.ts";
import type { ChatMessage, ChatProjection, ChatRun } from "./contracts.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { personaMessageId } from "./persona-threads.ts";
import { projectBotOriginRun } from "./project-bots.ts";
import { projectResetIntent } from "./project-reset-intent.ts";

// Destructive project cleanup is authorized only by the user's original chat message.
async function verifiedProjectBotInput(
  chat: Pick<T3ChatCoordinator, "rpc" | "session" | "store">,
  binding: (ActingFor & { stopped: boolean }) | null,
  projection: ChatProjection,
  run: ChatRun,
) {
  const session = chat.session();
  if (!session || !binding || binding.stopped || binding.route !== "persona" ||
      !binding.messageId || !binding.projectId || binding.threadId !== projection.thread.id ||
      binding.projectId !== projection.thread.projectId || binding.environmentId !== session.environmentId)
    return null;
  const { environmentId, originId, threadId: owner, messageId } = binding;
  const target = { environmentId, threadId: owner, messageId };
  const composerKey = "project-bot-input:" + originId;
  const receipt = chat.store.get<string>(composerKey);
  const recorded: unknown = receipt && JSON.parse(receipt);
  // Direct project input is delivered only to the project thread, never mirrored to Main.
  const direct = Array.isArray(recorded) && recorded[10] === "project-chat";
  const source = direct ? projection :
    await chat.rpc.request("orchestration.getThreadProjection", { threadId: session.threadId });
  const message = source.messages.find((item) => item.id === (direct ? messageId : originId));
  if (!message || source.thread.archivedAt || source.thread.deletedAt ||
      source.thread.id !== (direct ? owner : session.threadId) ||
      message.threadId !== source.thread.id || message.role !== "user" ||
      message.createdBy !== "user" || typeof message.text !== "string" || message.senderThreadId)
    return null;
  const text = userRequestText(message, session, binding, recorded, direct);
  if (!text) return null;
  const assertCurrent = () => {
    const live = chat.session();
    if (!live || live.id !== session.id || live.epoch !== session.epoch ||
        live.threadId !== session.threadId || live.environmentId !== environmentId ||
        chat.rpc.runtime().environmentId !== environmentId ||
        JSON.stringify(actingFor(chat.store, target)) !== JSON.stringify(binding) ||
        chat.store.get("stopped-run:" + run.id) ||
        chat.store.get("task-closed:" + originId) ||
        chat.store.get<string>(composerKey) !== receipt || continuationGate(chat.store, originId))
      throw new Error("The original chat instruction changed or is held.");
  };
  return { session, binding, target, text, source, message, assertCurrent };
}

export async function resolveResetAuthority(...args: Parameters<typeof verifiedProjectBotInput>) {
  const verified = await verifiedProjectBotInput(...args);
  if (!verified) throw new Error("The cleanup request could not be verified as an instruction from the user for this project.");
  const scope = projectResetIntent(verified.text);
  if (!scope) throw new Error(`No explicit destructive reset was requested. ${reviewedCleanupGuidance}`);
  const [, , projection, run] = args;
  if (hasPendingProjectDecision(projection, run.id, projectBotOriginRun(projection, run.id)?.id) ||
      hasPendingProjectDecision(verified.source, verified.message.runId)) throw new Error("Resolve the open project decision first.");
  verified.assertCurrent();
  const key = createHash("sha256").update(JSON.stringify([verified.session.id, verified.binding.environmentId,
    verified.binding.originId, scope])).digest("hex");
  return { scope, key, assertCurrent: verified.assertCurrent };
}

const composerNote = /\n\n<tot-act-as>([^\n]{1,16000})<\/tot-act-as>\s*$/;

function userRequestText(
  message: ChatMessage,
  session: NonNullable<ReturnType<T3ChatCoordinator["session"]>>,
  persona: ActingFor,
  recorded: unknown,
  direct: boolean,
) {
  if (Array.isArray(recorded)) {
    const [sessionId, epoch, environmentId, , personaId, submittedText] = recorded;
    if (sessionId !== session.id || epoch !== session.epoch ||
        environmentId !== session.environmentId || typeof personaId !== "string" || !personaId ||
        persona.dispatch !== "act-as-pending:" + personaId) return null;
    if (direct) return message.creationSource === "server" &&
      message.id === personaMessageId(personaId, persona.originId) &&
      message.text === submittedText ? message.text : null;
  }
  const note = composerNote.exec(message.text);
  const text = note ? message.text.slice(0, note.index) : message.text;
  if (message.creationSource === "web" || message.creationSource === "mobile") {
    const selectedProject = selectedChatProject(message.text);
    return !selectedProject || selectedProject === persona.projectId ? text : null;
  }
  if (message.creationSource !== "server" || !note || !Array.isArray(recorded)) return null;
  const recipient: unknown = JSON.parse(note[1]!);
  return isRecord(recipient) && recipient.invoke === recorded[4] && recorded[5] === text ? text : null;
}

export function projectDecisionRunId(
  projection: ChatProjection,
  request: ChatProjection["runtimeRequests"][number],
) {
  // Requests name execution nodes. The provider turn or a legacy run ID can
  // still identify the owner when the node is no longer in the projection.
  const node = projection.nodes?.find((item) => item.id === request.nodeId);
  const legacyRun = Reflect.get(request, "runId");
  const turn = request.providerTurnId &&
    projection.providerTurns?.find((item) => item.id === request.providerTurnId);
  const attempt = turn && projection.attempts?.find((item) => item.id === turn.runAttemptId);
  const question = isAsyncUserQuestion(request) && isProjectWorkerThread(projection.thread) &&
    projection.turnItems?.find((item) =>
      item.type === "user_input_request" && item.requestId === request.id && item.nodeId === request.nodeId);
  return node?.runId ?? projection.runs?.find((run) =>
    run.rootNodeId === (node?.rootNodeId ?? request.nodeId))?.id ??
    (question && typeof question.runId === "string" ? question.runId : null) ??
    (attempt ? attempt.runId : null) ??
    (typeof legacyRun === "string" && legacyRun ? legacyRun : null);
}

export function hasPendingProjectDecision(
  projection: ChatProjection,
  ...runIds: (string | null | undefined)[]
) {
  if (!Array.isArray(projection.runtimeRequests)) return true;
  const scope = new Set(runIds.filter((id): id is string => typeof id === "string" && !!id));
  return projection.runtimeRequests.some((request) => {
    if (request.status !== "pending") return false;
    const owner = projectDecisionRunId(projection, request);
    // An unidentified request still fails closed. Only proven unrelated runs are ignored.
    return !owner || scope.has(owner);
  });
}
