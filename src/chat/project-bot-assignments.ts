import { createHash } from "node:crypto";
import { continuationGate } from "../autonomous-coordination.ts";
import { projectAuthorized } from "../connections.ts";
import { safeMemoryText } from "../personal-memory.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { Store } from "../store.ts";
import type { ChatProjection } from "./contracts.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { projectBotBinding, registeredProjectBotThreads } from "./project-bots.ts";
import { explicitlyAssignedProject } from "./specialist-routing.ts";

export const projectBotAssignmentTool: McpTool = {
  name: "tot_project_assignment",
  description:
    "Send work to another registered project bot only when the current user explicitly assigns it there. Find its exact ID with tot_personas list. Quote the complete user instruction, including the task and its limits. Do not send examples, private history, or inferred authority. Use status with the returned assignmentId when asked. Queued does not mean accepted or that a worker started. The result is posted back in this project conversation.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { enum: ["send", "status"] },
      id: {
        type: "string",
        description: "Send: the registered recipient ID from tot_personas list.",
      },
      evidence: { type: "string", minLength: 1, maxLength: 4000 },
      assignmentId: { type: "string", description: "Status: the exact assignment ID from send." },
    },
  },
};

export type ProjectBotAssignment = {
  id: string;
  environmentId: string;
  source: {
    botId: string;
    projectId: string;
    threadId: string;
    runId: string;
    messageId: string;
    workId: string;
    runtimeMode: ChatProjection["thread"]["runtimeMode"];
  };
  target: { botId: string; projectId: string };
};
const key = (id: string) => `project-bot-assignment:${id}`;
const deliveryKey = (assignment: ProjectBotAssignment) =>
  `act-as-delivered:project-bot:${assignment.source.workId}:${assignment.target.botId}`;

export function assignmentSourceStopped(store: Store, assignment: ProjectBotAssignment) {
  return Boolean(
    store.get(`stopped-run:${assignment.source.runId}`) ||
    store.get(`stop:${assignment.source.workId}`) ||
    continuationGate(store, assignment.source.workId),
  );
}

async function assignmentStatus(chat: T3ChatCoordinator, assignment: ProjectBotAssignment) {
  const { id: assignmentId, environmentId, target } = assignment;
  const receipt = chat.store.get<{ threadId: string; messageId: string }>(deliveryKey(assignment));
  const base = { assignmentId, projectId: target.projectId, ...receipt };
  if (assignmentSourceStopped(chat.store, assignment)) return { ...base, status: "stopped" };
  if (!receipt)
    return {
      ...base,
      status: "unconfirmed",
      note: "Delivery is unconfirmed. Retry only this exact assignment.",
    };
  const owner = chat.actAs?.threadOwner(receipt.threadId);
  if (
    owner?.id !== target.botId ||
    owner.projectId !== target.projectId ||
    !projectAuthorized(chat.store, target.projectId, environmentId)
  )
    throw new Error("The registered recipient is no longer available.");
  const outcome = chat.store.get<string>(`act-as-outcome:${receipt.messageId}`);
  const result = chat.store.get<{ text: string; runId: string }>(
    `act-as-result:${receipt.messageId}`,
  );
  if (outcome && result)
    return {
      ...base, status: outcome, runId: result.runId, result: result.text,
      note: "This is the recipient's run outcome. Its report describes what was actually completed.",
    };
  const projection = await chat.rpc
    .request("orchestration.getThreadProjection", {
      threadId: receipt.threadId,
      projectBotMessageIds: [receipt.messageId],
    })
    .catch(() => null);
  if (assignmentSourceStopped(chat.store, assignment)) return { ...base, status: "stopped" };
  if (
    projection &&
    (projection.thread.id !== receipt.threadId ||
      projection.thread.projectId !== target.projectId ||
      projection.thread.archivedAt ||
      projection.thread.deletedAt)
  )
    throw new Error("The recipient's conversation is no longer available.");
  const message = projection?.messages.find((item) => item.id === receipt.messageId);
  const run = projection?.runs.find(
    (item) => item.id === message?.runId || item.userMessageId === receipt.messageId,
  );
  if (run && chat.store.get(`stopped-run:${run.id}`))
    return { ...base, status: "stopped", runId: run.id };
  if (!run || ["queued", "preparing", "starting"].includes(run.status))
    return {
      ...base,
      status: "queued",
      ...(run ? { runId: run.id } : {}),
      ...(run?.queueHeld ? { held: true } : {}),
      note: "The assignment is in the recipient's queue. No acceptance or worker start is confirmed.",
    };
  if (["cancelled", "interrupted", "rolled_back", "failed"].includes(run.status))
    return { ...base, status: run.status, runId: run.id };
  return {
    ...base,
    status: "accepted",
    runId: run.id,
    note: "The recipient's exact run has taken the assignment. This does not confirm a worker started.",
  };
}

export async function projectBotAssignment(
  chat: T3ChatCoordinator,
  claims: Record<string, unknown>,
  projection: ChatProjection,
  args: Record<string, unknown>,
  assertCurrent: () => void,
) {
  const { actAs, store } = chat;
  const session = chat.requireSession();
  const { environmentId } = session;
  const owner = chat.personaCollaboration.owner(claims, projection);
  const { persona, run } = owner;
  const senderProject = projection.thread.projectId;
  if (
    !actAs?.delivery ||
    !persona.projectBot ||
    persona.projectId !== senderProject ||
    !projectAuthorized(store, senderProject, environmentId) ||
    !registeredProjectBotThreads(store, actAs, persona.id, senderProject).includes(
      projection.thread.id,
    )
  )
    throw new Error("Only the registered project bot can route a project assignment.");
  assertCurrent();
  let value;
  if (
    args.action === "status" &&
    typeof args.assignmentId === "string" &&
    Object.keys(args).length === 2
  ) {
    const assignment = store.get<ProjectBotAssignment>(key(args.assignmentId));
    if (
      !assignment ||
      assignment.environmentId !== environmentId ||
      assignment.source.botId !== persona.id ||
      assignment.source.threadId !== projection.thread.id
    )
      throw new Error("Choose an assignment sent by this project conversation.");
    value = await assignmentStatus(chat, assignment);
  } else {
    if (
      args.action !== "send" ||
      typeof args.id !== "string" ||
      typeof args.evidence !== "string" ||
      !args.evidence.trim() ||
      args.evidence.length > 4000 ||
      Object.keys(args).length !== 3
    )
      throw new Error("Choose a recipient and quote the exact authorized user assignment.");
    const bots = actAs.projectBots();
    const target = bots.find((bot) => bot.id === args.id);
    if (
      !target?.projectId ||
      target.projectId === senderProject ||
      !projectAuthorized(store, target.projectId, environmentId)
    )
      throw new Error("Choose a different registered project bot on this Tot host.");
    const binding = projectBotBinding(store, environmentId, projection, run.id);
    const input = projection.messages.find(
      (item) => item.id === binding?.messageId && item.runId === run.id,
    );
    const evidence = args.evidence.trim();
    const request = input?.context?.totProjectHandoff
      ? input.context.totProjectHandoff.userEvidence
      : input?.text;
    if (
      !binding ||
      binding.stopped ||
      binding.route !== "persona" ||
      !input ||
      input.role !== "user" ||
      input.createdBy !== "user" ||
      input.notification ||
      input.scheduledTaskId ||
      input.delegatedCompletion ||
      store.get(`persona-request-kind:${projection.thread.id}:${input.id}`) !== "user" ||
      request?.trim() !== evidence ||
      !safeMemoryText(evidence)
    )
      throw new Error(
        "A cross-project assignment needs this run's complete, exact user instruction.",
      );
    if (
      explicitlyAssignedProject(
        evidence,
        bots.map((bot) => ({ ...bot, ...bot.projectIdentity })),
      ) !== target.id
    )
      throw new Error(
        "The quoted instruction must explicitly assign this task to one unambiguous registered project. A mention is not a handoff.",
      );
    const workId = binding.originId;
    const id = createHash("sha256")
      .update(JSON.stringify([environmentId, workId, target.id]))
      .digest("hex");
    const assignment: ProjectBotAssignment = {
      id,
      environmentId,
      source: {
        botId: persona.id,
        projectId: senderProject,
        threadId: projection.thread.id,
        runId: run.id,
        messageId: input.id,
        workId,
        runtimeMode: projection.thread.runtimeMode,
      },
      target: { botId: target.id, projectId: target.projectId },
    };
    const mayDispatch = () => {
      assertCurrent();
      const current = projectBotBinding(store, environmentId, projection, run.id);
      if (
        !current ||
        current.stopped ||
        current.originId !== workId ||
        current.messageId !== input.id ||
        chat.session()?.id !== session.id ||
        chat.session()?.epoch !== session.epoch ||
        actAs.threadOwner(projection.thread.id)?.id !== persona.id ||
        !projectAuthorized(store, senderProject, environmentId) ||
        assignmentSourceStopped(store, assignment) ||
        store.get(`report-only:${workId}`) ||
        projection.thread.interactionMode === "plan"
      )
        throw new Error("The sending assignment changed, is stopped or held, or is in plan mode.");
      return true;
    };
    mayDispatch();
    const previous = store.get<ProjectBotAssignment & { evidenceHash: string }>(key(id));
    const evidenceHash = createHash("sha256").update(evidence).digest("hex");
    if (
      previous &&
      (previous.source.threadId !== projection.thread.id || previous.evidenceHash !== evidenceHash)
    )
      throw new Error(
        "This request already has a different assignment for that project. Read its receipt before retrying.",
      );
    if (!previous) store.set(key(id), { ...assignment, evidenceHash });
    if (!store.get(deliveryKey(assignment))) {
      try {
        await actAs.delivery.send(
          target.id,
          evidence,
          `project-bot:${workId}:${target.id}`,
          workId,
          [],
          { assignment: previous ?? assignment, mayDispatch },
        );
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !/acceptance (?:timed out|is unknown)/i.test(error.message)
        )
          throw error;
      }
    }
    value = await assignmentStatus(chat, previous ?? assignment);
  }
  assertCurrent();
  return {
    structuredContent: value,
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  };
}
