import { createHash } from "node:crypto";
import { actingFor } from "../acting-for.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { projectAuthorized } from "../connections.ts";
import { safeMemoryText } from "../personal-memory.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { Store } from "../store.ts";
import type { ChatProjection } from "./contracts.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { projectBotBinding, registeredProjectBotThreads } from "./project-bots.ts";
import { assignmentProjectName, explicitlyAssignedProject, type ProjectNames } from "./specialist-routing.ts";

const maxEvidenceTurns = 6;
const maxEvidenceLength = 4000;
const evidenceTurn = { type: "string", minLength: 1, maxLength: maxEvidenceLength };

export const projectBotAssignmentTool: McpTool = {
  name: "tot_project_assignment",
  description:
    "Send work to another registered project bot only when the user explicitly assigns it there. Find its exact ID with tot_personas list. For a complete instruction in the current turn, quote that message as evidence. If the current user explicitly asks to start previously assigned work, supply the complete original instruction and every intervening user follow-up through the current message as an array of exact quotes, oldest first. Preserve the task and every limit. Do not send examples, unrelated history, or inferred authority. Use status with the returned assignmentId when asked. Queued does not mean accepted or that a worker started. The result is posted back in this project conversation.",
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
      evidence: { anyOf: [evidenceTurn, {
        type: "array", items: evidenceTurn, minItems: 2, maxItems: maxEvidenceTurns,
      }] },
      assignmentId: { type: "string", description: "Status: the exact assignment ID from send." },
    },
  },
};

type EvidenceOrigin = { workId: string; runId: string; messageId: string };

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
    evidenceOrigins?: EvidenceOrigin[];
    runtimeMode: ChatProjection["thread"]["runtimeMode"];
  };
  target: { botId: string; projectId: string };
};
const key = (id: string) => `project-bot-assignment:${id}`;
const deliveryKey = (assignment: ProjectBotAssignment) =>
  `act-as-delivered:project-bot:${assignment.source.workId}:${assignment.target.botId}`;

export function assignmentSourceStopped(store: Store, assignment: ProjectBotAssignment) {
  return (assignment.source.evidenceOrigins ?? [assignment.source]).some(({ runId, workId }) =>
    Boolean(store.get(`stopped-run:${runId}`) || store.get(`stop:${workId}`) ||
      store.get(`report-only:${workId}`) || continuationGate(store, workId)));
}

function quotedTurns(value: unknown): string[] {
  const turns = typeof value === "string" ? [value] : value;
  if (!Array.isArray(turns) || turns.length < 1 || turns.length > maxEvidenceTurns ||
      (Array.isArray(value) && turns.length < 2) ||
      turns.some((text) => typeof text !== "string" || !text.trim() || !safeMemoryText(text)) ||
      turns.join("\n\n").length > maxEvidenceLength)
    throw new Error("Choose a recipient and quote the exact authorized user assignment.");
  return turns.map((text: string) => text.trim());
}

function evidenceOrigins(
  chat: T3ChatCoordinator,
  projection: ChatProjection,
  runId: string,
  currentMessageId: string,
  quotes: readonly string[],
): EvidenceOrigin[] {
  const { store } = chat;
  const session = chat.requireSession();
  const { id: threadId, projectId } = projection.thread;
  const exact = { environmentId: session.environmentId, threadId };
  const messages = projection.messages.filter((message) => message.role === "user" && message.threadId === threadId);
  const userItems = projection.turnItems.filter((item) => item.type === "user_message");
  const current = projection.runs.find((run) => run.id === runId && run.threadId === threadId);
  const origins: EvidenceOrigin[] = [];
  const missing = () => new Error(quotes.length === 1
    ? "A cross-project assignment needs this run's complete, exact user instruction."
    : "Quote the complete original user instruction and every intervening user message through this run's current instruction.");
  if (!current) throw missing();
  const quote = (message: (typeof messages)[number], id: string, expected: string) => {
    const binding = actingFor(store, { ...exact, messageId: message.id });
    if (!binding || binding.projectId !== projectId || binding.route !== "persona" ||
        message.createdBy !== "user" || message.notification || message.scheduledTaskId ||
        message.delegatedCompletion ||
        store.get(`persona-request-kind:${threadId}:${message.id}`) !== "user")
      throw missing();
    const workId = binding.originId;
    let text = message.text;
    if (message.context?.totProjectHandoff ||
        store.get(`tot-handoff-sender:${session.environmentId}:${threadId}:${message.id}`)) {
      // A Tot-written brief (or its partial quote) is not the original user request.
      const input = store.get(`provider-input:${workId}`);
      const source = store.get(`work-source:${workId}`);
      if (message.creationSource !== "server" ||
          !store.get(`tot-handoff-sender:${session.environmentId}:${threadId}:${message.id}`) ||
          input?.kind !== "user" || input.workId !== workId || input.sessionId !== session.id ||
          source?.backend !== "tot-t3" || source.sessionId !== session.id ||
          source.epoch !== session.epoch || source.environmentId !== session.environmentId ||
          source.threadId !== session.threadId)
        throw missing();
      text = chat.work(workId)?.request ?? "";
    }
    if (text.trim() !== expected) throw missing();
    origins.unshift({ workId, runId: id, messageId: message.id });
  };
  if (quotes.length === 1) {
    const message = messages.find((item) => item.id === currentMessageId && item.runId === runId);
    if (!message) throw missing();
    quote(message, runId, quotes[0]!);
    return origins;
  }
  let ordinal = current.ordinal;
  for (const run of projection.runs.filter((item) => item.threadId === threadId &&
      item.ordinal <= current.ordinal).toSorted((a, b) => b.ordinal - a.ordinal)) {
    if (run.ordinal !== ordinal-- || !run.userMessageId) throw missing();
    const items = userItems.filter((item) => item.threadId === threadId && item.runId === run.id);
    const inputs = messages.filter((message) => message.runId === run.id);
    const byId = new Map(inputs.map((message) => [message.id, message]));
    if (!byId.has(run.userMessageId) ||
        inputs.some((message) => message.createdBy === "user" &&
          !items.some((item) => item.messageId === message.id))) throw missing();
    for (const item of items.toSorted((a, b) => b.ordinal - a.ordinal)) {
      const message = byId.get(item.messageId);
      if (!message) throw missing();
      if (message.createdBy !== "user") continue;
      if (!origins.length && (message.id !== currentMessageId || run.id !== current.id)) throw missing();
      if (["cancelled", "interrupted", "rolled_back"].includes(run.status))
        throw new Error("A source turn was stopped. No assignment was sent.");
      quote(message, run.id, quotes[quotes.length - 1 - origins.length]!);
      if (origins.length === quotes.length) return origins;
    }
  }
  throw missing();
}

function startInstruction(text: string, target: string, projects: readonly ProjectNames[]) {
  const lead = text.replace(/^(?:(?:okay|ok|yes)[,!]?\s+)?(?:so\s+)?(?:please\s+)?/i, "");
  if (/^(?:go ahead and )?start (?:it|this|the work|the task)[.!]?$/i.test(lead)) return true;
  const subject = lead.match(/^(?:go ahead and )?start (?:the )?(.+) (?:work|task)[.!]?$/i)?.[1] ??
    lead.match(/^the (.+) work (?:still needs to be started|needs to be started(?: still)?)[.!]?$/i)?.[1];
  return Boolean(subject && assignmentProjectName(subject, projects) === target);
}

function validAssignment(
  quotes: readonly string[],
  target: string,
  projects: readonly ProjectNames[],
) {
  if (explicitlyAssignedProject(quotes[0]!, projects) !== target) return false;
  if (quotes.length === 1) return true;
  if (!startInstruction(quotes.at(-1)!, target, projects)) return false;
  // Only carry adjacent implementation preferences, explicit limits, or repeat start requests.
  // A new topic, changed target, status question, or pause is not an authorization chain.
  return quotes.slice(1, -1).every((text) =>
    startInstruction(text, target, projects) ||
    /^(?:(?:can|could) (?:you|we) |please )?use [\p{L}\p{N}][\p{L}\p{N}.+-]* if (?:possible|feasible)[.!?]?$/iu.test(text) ||
    /^(?:do not|don't) (?:publish|deploy|install|restart|merge)[.!]?$/i.test(text));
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
      Object.keys(args).length !== 3
    )
      throw new Error("Choose a recipient and quote the exact authorized user assignment.");
    const quotes = quotedTurns(args.evidence);
    const bots = actAs.projectBots();
    const target = bots.find((bot) => bot.id === args.id);
    if (
      !target?.projectId ||
      target.projectId === senderProject ||
      !projectAuthorized(store, target.projectId, environmentId)
    )
      throw new Error("Choose a different registered project bot on this Tot host.");
    const binding = projectBotBinding(store, environmentId, projection, run.id);
    if (!binding?.messageId || binding.stopped || binding.route !== "persona")
      throw new Error("A cross-project assignment needs this run's complete, exact user instruction.");
    const messageId = binding.messageId;
    const origins = evidenceOrigins(chat, projection, run.id, messageId, quotes);
    if (!validAssignment(quotes, target.id, bots.map((bot) => ({ ...bot, ...bot.projectIdentity }))))
      throw new Error(
        "The quoted instruction must explicitly assign this task to one unambiguous registered project. A mention is not a handoff.",
      );
    const workId = origins[0]!.workId;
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
        messageId,
        workId,
        ...(origins.length > 1 ? { evidenceOrigins: origins } : {}),
        runtimeMode: projection.thread.runtimeMode,
      },
      target: { botId: target.id, projectId: target.projectId },
    };
    const mayDispatch = (verified?: ChatProjection) => {
      assertCurrent();
      const live = verified ?? projection;
      const current = projectBotBinding(store, environmentId, live, run.id);
      if (
        !current ||
        current.stopped ||
        current.originId !== binding.originId ||
        current.messageId !== messageId ||
        chat.session()?.id !== session.id ||
        chat.session()?.epoch !== session.epoch ||
        actAs.threadOwner(projection.thread.id)?.id !== persona.id ||
        !projectAuthorized(store, senderProject, environmentId) ||
        assignmentSourceStopped(store, assignment) ||
        live.thread.interactionMode === "plan"
      )
        throw new Error("The sending assignment changed, is stopped or held, or is in plan mode.");
      if (verified && (
        JSON.stringify(evidenceOrigins(chat, verified, run.id, messageId, quotes)) !== JSON.stringify(origins) ||
        !validAssignment(quotes, target.id, actAs.projectBots().map((bot) => ({ ...bot, ...bot.projectIdentity })))
      )) throw new Error("The sending assignment changed. No assignment was sent.");
      return true;
    };
    mayDispatch();
    const previous = store.get<ProjectBotAssignment & { evidenceHash: string }>(key(id));
    const evidence = quotes.join("\n\n");
    const evidenceHash = createHash("sha256")
      .update(quotes.length === 1 ? evidence : JSON.stringify(quotes))
      .digest("hex");
    if (previous && previous.source.threadId !== projection.thread.id)
      throw new Error(
        "This request already has a different assignment for that project. Read its receipt before retrying.",
      );
    if (!previous) store.set(key(id), { ...assignment, evidenceHash });
    if (!store.get(deliveryKey(assignment)) &&
        (!previous || (previous.evidenceHash === evidenceHash && previous.source.runId === run.id &&
          previous.source.messageId === messageId))) {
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
        ) {
          const submitted = store.get<{ assignment?: ProjectBotAssignment }[]>(`act-as-pending:${target.id}`)
            ?.some((pending) => pending.assignment?.id === id);
          if (!previous && !submitted && !store.get(deliveryKey(assignment))) store.delete(key(id));
          throw error;
        }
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
