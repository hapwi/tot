import { createHash } from "node:crypto";
import { actingFor, type ActingFor } from "../acting-for.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { projectAuthorized } from "../connections.ts";
import { safeMemoryText } from "../personal-memory.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { Store } from "../store.ts";
import type { ChatProjection } from "./contracts.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { projectAssignmentReply } from "./persona-tot-messages.ts";
import { projectBotBinding, registeredProjectBotThreads } from "./project-bots.ts";
import { assignmentProjectName, explicitlyAssignedProject, mentionsAssignmentProject, type ProjectNames } from "./specialist-routing.ts";

const maxEvidenceTurns = 12;
const maxEvidenceLength = 4000;
const evidenceTurn = { type: "string", minLength: 1, maxLength: maxEvidenceLength };

export const projectBotAssignmentTool: McpTool = {
  name: "tot_project_assignment",
  description:
    "Send work to another registered project bot only when the user explicitly assigns it there. Find its exact ID with tot_personas list. Quote the full current user instruction, or quote the original instruction, separate contact instruction, task-related corrections and limits, and the user's explicit start in order. A reply from Tot to your handoff or blocker can retry only its linked user request. Quote the user, not Tot's reply. The host checks intervening inputs. Do not quote worker notes, examples, or inferred authority. Use status with the returned assignmentId when asked. Queued does not mean accepted or that a worker started. The result is posted back in this project conversation.",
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
type VerifiedEvidence = { origins: EvidenceOrigin[]; quotes: string[] };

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
    invocationWorkId?: string;
    evidenceOrigins?: EvidenceOrigin[];
    runtimeMode: ChatProjection["thread"]["runtimeMode"];
  };
  target: { botId: string; projectId: string };
};
const key = (id: string) => `project-bot-assignment:${id}`;
const assignmentId = (environmentId: string, workId: string, targetBotId: string) =>
  createHash("sha256").update(JSON.stringify([environmentId, workId, targetBotId])).digest("hex");
const deliveryKey = (assignment: ProjectBotAssignment) =>
  `act-as-delivered:project-bot:${assignment.source.workId}:${assignment.target.botId}`;

export function assignmentSourceStopped(store: Store, assignment: ProjectBotAssignment) {
  const { source } = assignment;
  return [source, ...(source.evidenceOrigins ?? []), ...(source.invocationWorkId
    ? [{ runId: source.runId, workId: source.invocationWorkId }] : [])].some(({ runId, workId }) =>
    Boolean(store.get(`stopped-run:${runId}`) || store.get(`stop:${workId}`) ||
      store.get(`report-only:${workId}`) || continuationGate(store, workId)));
}

export function inheritedAssignmentStopped(store: Store, owner: ActingFor, targetBotId: string) {
  if (!owner.originRunId) return false;
  const assignment = store.get<ProjectBotAssignment>(key(
    assignmentId(owner.environmentId, owner.originId, targetBotId),
  ));
  return Boolean(assignment && assignment.source.runId === owner.originRunId &&
    assignmentSourceStopped(store, assignment));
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

function verifyEvidence(
  chat: T3ChatCoordinator,
  projection: ChatProjection,
  runId: string,
  currentMessageId: string,
  quotes: readonly string[],
  target: ProjectNames,
  sparse: boolean,
  combined: boolean,
): VerifiedEvidence {
  const { store } = chat;
  const session = chat.requireSession();
  const { id: threadId, projectId } = projection.thread;
  const exact = { environmentId: session.environmentId, threadId };
  const messages = projection.messages.filter((message) => message.role === "user" && message.threadId === threadId);
  const userItems = projection.turnItems.filter((item) => item.type === "user_message");
  const current = projection.runs.find((run) => run.id === runId && run.threadId === threadId);
  const origins: EvidenceOrigin[] = [];
  const verified: string[] = [];
  const missing = () => new Error(quotes.length === 1
    ? "A cross-project assignment needs this run's complete, exact user instruction."
    : "Quote the complete original user instruction and its task-related follow-ups through this run's current instruction.");
  if (!current) throw missing();
  let anchor = current;
  let anchorMessageId = currentMessageId;
  const kindOf = (messageId: string) => store.get(`persona-request-kind:${threadId}:${messageId}`);
  while (kindOf(anchorMessageId) === "continuation") {
    const input = messages.find((message) => message.id === anchorMessageId && message.runId === anchor.id);
    const binding = actingFor(store, { ...exact, messageId: anchorMessageId });
    if (
      !input || input.creationSource !== "server" || input.createdBy !== "user" ||
      input.notification || input.scheduledTaskId || input.delegatedCompletion ||
      !store.get(`tot-handoff-sender:${session.environmentId}:${threadId}:${anchorMessageId}`) ||
      !binding || binding.route !== "persona" || binding.projectId !== projectId || binding.stopped ||
      continuationGate(store, binding.originId) || store.get(`report-only:${binding.originId}`)
    ) throw missing();
    const reply = projectAssignmentReply(store, session, {
      threadId, messageId: anchorMessageId, sourceWorkId: binding.originId,
    });
    const origin = projection.runs.find((run) =>
      run.id === reply?.runId && run.threadId === threadId && run.ordinal < anchor.ordinal);
    const source = origin && projectBotBinding(store, session.environmentId, projection, origin.id);
    if (
      !origin || ["queued", "cancelled", "interrupted", "rolled_back"].includes(origin.status) ||
      !source?.messageId || source.originId !== binding.originId || source.stopped ||
      !messages.some((message) => message.id === source.messageId && message.runId === origin.id)
    ) throw missing();
    anchor = origin;
    anchorMessageId = source.messageId;
  }
  const evidence = (message: (typeof messages)[number]) => {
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
    return { text: text.trim(), workId };
  };
  if (anchor === current && sparse) {
    // The current run can contain several separate user steers. Use an earlier start
    // only when it names this project exactly and the later inputs pass the same
    // no-redirection/no-stop checks as a coordinator-reply continuation.
    const latest = messages.find((message) => message.id === currentMessageId && message.runId === runId);
    if (latest && evidence(latest).text !== quotes.at(-1)) {
      const steers = userItems.filter((item) => item.runId === runId && item.threadId === threadId &&
        item.inputIntent === "steer" && messages.some((message) => message.id === item.messageId &&
          message.runId === runId && message.creationSource === "server" &&
          kindOf(message.id) === "user" && message.text.trim() === quotes.at(-1)));
      if (steers.length !== 1) throw missing();
      anchorMessageId = steers[0]!.messageId;
    }
  }
  if (quotes.length === 1 && anchor === current) {
    const message = messages.find((item) => item.id === currentMessageId && item.runId === runId);
    if (!message) throw missing();
    const { text, workId } = evidence(message);
    if (text !== quotes[0]) throw missing();
    return { origins: [{ workId, runId, messageId: message.id }], quotes: [text] };
  }
  if (projection.projectBotAssignmentThroughRunId !== runId)
    throw new Error("Could not verify the complete assignment history on this host. No assignment was sent.");
  let ordinal = current.ordinal;
  let index = quotes.length - 1;
  const packagingScoped = packagingSourceScope(quotes[0]!);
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
      const kind = kindOf(message.id);
      if (message.createdBy !== "user" ||
          (message.creationSource === "server" && (kind === "continuation" || kind === "routine"))) continue;
      const { text, workId } = evidence(message);
      if (!origins.length && (message.id !== anchorMessageId || run.id !== anchor.id)) {
        if (anchorMessageId === currentMessageId || run.ordinal < anchor.ordinal ||
            assignmentContext(text, target) || packagingLimit(text)) throw missing();
        continue;
      }
      if (text === quotes[index]) {
        index--;
      } else {
        // A reference to "this work" in the separate contact request must bind
        // to the immediately preceding genuine user instruction.
        if (!origins.length || !sparse || (combined && index === 0)) throw missing();
        if (!retainedLimit(text, target)) {
          if (senderReleaseQuestion(text, target)) continue;
          if (assignmentContext(text, target) || (packagingScoped && packagingLimit(text))) throw missing();
          continue;
        }
      }
      if (["cancelled", "interrupted", "rolled_back"].includes(run.status))
        throw new Error("A source turn was stopped. No assignment was sent.");
      origins.unshift({ workId, runId: run.id, messageId: message.id });
      verified.unshift(text);
      if (index < 0) {
        quotedTurns(verified);
        return { origins, quotes: verified };
      }
    }
  }
  throw missing();
}

function startSubject(text: string) {
  const lead = text.replace(/^(?:(?:okay|ok|yes)[,!]?\s+)?(?:so\s+)?(?:also\s+)?(?:please\s+)?(?:(?:can|could) (?:we|you) (?:also )?)?/i, "");
  return lead.match(/^(?:go ahead and )?start (?:the )?(.+?) (?:work|task|changes|stuff)(?: locally)?(?:\s*[.!?]\s*t{1,2}ell the bot)?\s*[.!?]?$/i)?.[1] ??
    lead.match(/^the (.+) work (?:still needs to be started|needs to be started(?: still)?)[.!]?$/i)?.[1] ??
    text.match(/^(?:(?:okay|ok|yes)[,!]?\s+)?(?:so\s+)?we\s*need (?:the )?(.+?) (?:work|task|changes) started[.!]?$/i)?.[1] ??
    lead.match(/^have (?:the )?(.+?) (?:work|task|changes|stuff) start(?:[.!]?\s+(?:and )?talk to the bot about what we need(?: and (?:are )?trying to do)?)?[.!?]?$/i)?.[1];
}

function startInstruction(text: string, target: string, projects: readonly ProjectNames[]) {
  if (/^(?:(?:okay|ok|yes)[,!]?\s+)?(?:so\s+)?(?:please\s+)?(?:go ahead and )?start (?:it|this|the work|the task)[.!]?$/i.test(text))
    return true;
  const subject = startSubject(text);
  return subject !== undefined && assignmentProjectName(subject, projects, true) === target;
}

const preference = /^(?:(?:can|could) (?:you|we) |please )?use [\p{L}\p{N}][\p{L}\p{N}.+-]* if (?:possible|feasible)[.!?]?$/iu;
const limit = /\b(?:(?:do not|don['’]?t|never|must not|no) (?:start|resume|send|forward|share|relay|disclose|give|contact|message|publish|host|deploy|install|restart|merge)|(?:local(?:ly)?|private) only|only (?:locally|in (?:the )?(?:local|private))|keep (?:it |the .*? )?(?:private|local)|(?:until|then) we can host)\b/i;
const stop = /(?:^|[.!?]\s+|\b(?:please|also)\s+)(?:(?:can|could) (?:we|you) )?(?:wait|stop|pause|hold|defer|cancel|forget (?:it|this|that)|put (?:it|this|that) on hold|don['’]?t (?:do|start|send|touch|work on)|do not (?:do|start|send|touch|work on))\b|\b(?:not yet|not ready|leave (?:it|this|that) alone)\b/i;
const redirection = /\binstead\b/i;

function packagingLimit(text: string) {
  const instruction = text
    .replace(/^(?:and )?for (?:the |hte )?source (?:code|files?)(?: thing)?\.\s+/i, "")
    .replace(/^we (?:are going to|plan to) (?:eventually )?open source (?:the project|it)(?: eventually)? but /i, "")
    .replace(/\.\s+(?:like if we never open sourced the code )?how can we (?:make it so it['’]?s not leaked|prevent (?:a )?leak)[.!?]?$/i, "");
  return /^(?:the )?packaged (?:apps?|builds?) (?:should|must) not (?:include|incldue|ship|expose) (?:the )?(?:original )?source (?:code|files)(?: if we don['’]?t need to)?[.!]?$/i.test(instruction);
}

function packagingSourceScope(text: string) {
  return /\bpackag(?:e[ds]?|ing)\b/i.test(text) && /\bsource (?:code|files?)\b/i.test(text);
}

function retainedLimit(text: string, target: ProjectNames) {
  return /^(?:do not|don['’]t) (?:publish|deploy|install|restart|merge)[.!]?$/i.test(text) ||
    (mentionsAssignmentProject(text, target) && !stop.test(text) && !redirection.test(text) &&
      /\b(?:is not|isn['’]?t) set ?up yet\b/i.test(text) &&
      /\b(?:until|then) we can host there[.!?]?$/i.test(text));
}

function senderReleaseQuestion(text: string, target: ProjectNames) {
  const releaseQuestion = text.match(/^also i (?:really )?need the next version shipped and released so i can start the work in ([^.?!]+)\. did you test (?:this )?to make sure project bots can message other bots(?: about what they are working on and what we need and work together until its done type of thing)?[.!?]?$/i);
  return releaseQuestion && assignmentProjectName(releaseQuestion[1]!, [target]) === target.id;
}

function assignmentContext(text: string, target: ProjectNames) {
  const subject = startSubject(text);
  const attachmentLayout = /\battach/i.test(text);
  const redirect = text.split(/(?<=[.!?])\s+/).some((part) =>
    redirection.test(part) && !(attachmentLayout &&
      /^(?:also )?what if we (?:put|move) it (?:in|into) the compo+ser instead\s*\?$/i.test(part)));
  return mentionsAssignmentProject(text, target) ||
    (subject !== undefined && assignmentProjectName(subject, [target], true) === target.id) || preference.test(text) ||
    limit.test(text) || stop.test(text) || redirect ||
    /\b(?:that (?:agent|bot|project)|this (?:assignment|task|work))\b/i.test(text);
}

function contextualHandoff(original: string, followup: string, projectId: string, projects: readonly ProjectNames[]) {
  const host = original.match(/^(?:would we be able to|can we) host on ([a-z0-9-]+)\.[a-z]{2,} and (?:add|build|create|design) \S/i)?.[1];
  const name = followup.match(/^(?:can|could) we use [\w.+-]+ for (?:the )?[^?.!]+? on (.+?)\s*\?\s*(?:can|could) you (?:message|tell|ask) that (?:agent|bot) to start (?:this|the) work(?: up so it works)?[.!?]?$/i)?.[1];
  return Boolean(host && name && assignmentProjectName(host, projects) === projectId &&
    assignmentProjectName(name, projects) === projectId);
}

function validAssignment(
  quotes: readonly string[],
  target: ProjectNames,
  projects: readonly ProjectNames[],
) {
  const direct = explicitlyAssignedProject(quotes[0]!, projects) === target.id;
  if (quotes.length === 1) return direct;
  const combined = !direct && contextualHandoff(quotes[0]!, quotes[1]!, target.id, projects);
  if (!(direct || combined) || !startInstruction(quotes.at(-1)!, target.id, projects)) return false;
  const packagingScoped = packagingSourceScope(quotes[0]!);
  return quotes.slice(combined ? 2 : 1, -1).every((text) =>
    startInstruction(text, target.id, projects) || preference.test(text) ||
    (packagingScoped && packagingLimit(text)) ||
    (retainedLimit(text, target) && !explicitlyAssignedProject(text, projects)));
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
    const requestedQuotes = quotedTurns(args.evidence);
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
    const projects = bots.map((bot) => ({ ...bot, ...bot.projectIdentity }));
    const names = projects.find((project) => project.id === target.id)!;
    const subject = startSubject(requestedQuotes.at(-1)!);
    const sparse = requestedQuotes.length > 1 && subject !== undefined &&
      assignmentProjectName(subject, projects, true) === target.id;
    const combined = requestedQuotes.length > 1 &&
      explicitlyAssignedProject(requestedQuotes[0]!, projects) !== target.id &&
      contextualHandoff(requestedQuotes[0]!, requestedQuotes[1]!, target.id, projects);
    const continuation = store.get(`persona-request-kind:${projection.thread.id}:${messageId}`) === "continuation";
    const history = requestedQuotes.length === 1 && !continuation ? projection : await chat.rpc.request(
      "orchestration.getThreadProjection", { threadId: projection.thread.id, projectBotAssignmentRunId: run.id },
    );
    assertCurrent();
    if (history.thread.id !== projection.thread.id || history.thread.projectId !== senderProject)
      throw new Error("The sending conversation changed. No assignment was sent.");
    const verifiedEvidence = verifyEvidence(chat, history, run.id, messageId, requestedQuotes, names, sparse, combined);
    const { origins, quotes } = verifiedEvidence;
    if (!validAssignment(quotes, names, projects))
      throw new Error(
        "The quoted instruction must explicitly assign this task to one unambiguous registered project. A mention is not a handoff.",
      );
    const workId = origins[0]!.workId;
    const id = assignmentId(environmentId, workId, target.id);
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
        ...(binding.originId !== origins.at(-1)!.workId ? { invocationWorkId: binding.originId } : {}),
        ...(origins.length > 1 || continuation ? { evidenceOrigins: origins } : {}),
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
      if (verified) {
        const liveProjects = actAs.projectBots().map((bot) => ({ ...bot, ...bot.projectIdentity }));
        const liveTarget = liveProjects.find((project) => project.id === target.id);
        if (!liveTarget || !validAssignment(quotes, liveTarget, liveProjects) ||
            JSON.stringify(verifyEvidence(chat, verified, run.id, messageId, requestedQuotes, liveTarget, sparse, combined)) !==
              JSON.stringify(verifiedEvidence))
          throw new Error("The sending assignment changed. No assignment was sent.");
      }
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
