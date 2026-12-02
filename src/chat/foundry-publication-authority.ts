import { projectResetIntent } from "./project-reset-intent.ts";
import type { DiscardAuthority } from "../../foundry/discard.ts";
import { createHash } from "node:crypto";
import type { ShipmentScope, TrustedHostPublicationRequest } from "../../foundry/publication.ts";
import { actingFor, type ActingFor } from "../acting-for.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { ownerRequestId } from "../request-owner.ts";
import { selectedChatProject } from "../shared/chat-recipients.ts";
import { isRecord } from "../shared/json.ts";
import type { ChatMessage, ChatProjection, ChatRun } from "./contracts.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { projectBotOriginRun } from "./project-bots.ts";

// Direct chat authority: a release instruction is enough. Conditional holds and requests
// to inspect, approve or defer are not instructions to publish.
const chatShip = /^(?:yes[, ]+|yeah[, ]+)?(?:please\s+)?(?:we need to\s+|go ahead and\s+)?(?:ship(?:\s+and\s+release)?|publish|release|open (?:a|the) (?:pr|pull request)(?: for)?)\s*(?:(?:it|this|the)\s*)?(?:(?:reviewed\s+)?(?:foundry\s+)?(?:changes|release|update|work)\s*)?(?:privately\s*)?(?:once (?:this is|this|it is) done\s*)?(?:,?\s*please)?[.!]?$/i;
const getShipped = /^(?:please\s+)?get (?:it|this|the (?:foundry )?changes) shipped(?:,?\s*please)?[.!]?$/i;

// "Ship the dialog fix and leave Live Voice alone": a release instruction limited to named work.
// The host checks the chosen group against these names. Conditions and holds are not instructions.
const scopedShip = /^(?:(?:ok(?:ay)?|yes|yeah)[, ]+)?(?:please )?(?:go ahead and )?ship (?:only )?(.+?)(?: only)?(?: privately)?(?:,? and (?:leave|keep) (.+?) (?:alone|out|as is|unshipped|for later))?(?:,? please)?[.!]?$/i;
const vague = /^(?:it|this|that|them|these|those|all|everything|(?:the )?(?:reviewed )?(?:foundry )?(?:changes?|release|update|work|stuff))$/i;

export function scopedShipmentIntent(text: string): ShipmentScope | null {
  const request = text.trim().replace(/\s+/g, " ");
  if (/[?<>`"“”;:\n]|\b(?:if|unless|except|until|before|after|once|when|instead|pretend|simulate|hold|wait|pause|review|approve|confirm|not|don't|never|but)\b/i.test(text))
    return null;
  const match = scopedShip.exec(request);
  if (!match) return null;
  const label = (value: string | undefined) => value?.replace(/^the /i, "").trim();
  const ship = label(match[1]), keep = label(match[2]);
  const clean = (value: string) => value.length <= 80 && !vague.test(value) && !/,|\band\b|\bor\b/i.test(value);
  if (!ship || !clean(ship) || (keep !== undefined && (!keep || !clean(keep) ||
      keep.toLowerCase() === ship.toLowerCase())))
    return null;
  return { ship, keep: keep ? [keep] : [] };
}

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
  const main = await chat.rpc.request("orchestration.getThreadProjection", { threadId: session.threadId });
  const message = main.messages.find((item) => item.id === originId);
  if (!message || main.thread.id !== session.threadId || main.thread.archivedAt || main.thread.deletedAt)
    return null;
  const composerKey = "project-bot-input:" + originId;
  const receipt = chat.store.get<string>(composerKey);
  const text = userRequestText(message, session, binding, receipt);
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
  return { session, binding, target, text, main, message, assertCurrent };
}

export async function resolveResetAuthority(...args: Parameters<typeof verifiedProjectBotInput>) {
  const verified = await verifiedProjectBotInput(...args);
  const scope = verified && projectResetIntent(verified.text);
  if (!verified || !scope) throw new Error("Specify whether to reset Foundry to main, remove all Git worktrees, or delete all local branches except main.");
  const [, , projection, run] = args;
  if (hasPendingPublicationReview(projection, run.id, projectBotOriginRun(projection, run.id)?.id) ||
      hasPendingPublicationReview(verified.main, verified.message.runId)) throw new Error("Resolve the open project decision first.");
  verified.assertCurrent();
  const key = createHash("sha256").update(JSON.stringify([verified.session.id, verified.binding.environmentId,
    verified.message.id, scope])).digest("hex");
  return { scope, key, assertCurrent: verified.assertCurrent };
}

export async function resolveProjectBotPublicationAuthority(
  chat: Pick<T3ChatCoordinator, "rpc" | "session" | "store">,
  binding: (ActingFor & { stopped: boolean }) | null,
  projection: ChatProjection,
  run: ChatRun,
) {
  const verified = await verifiedProjectBotInput(chat, binding, projection, run);
  if (!verified) return null;
  const { session, binding: source, target, text, main, message, assertCurrent } = verified;
  const normalized = text.trim().replace(/\s+/g, " ");
  const scope = scopedShipmentIntent(text);
  if (!scope && !chatShip.test(normalized) && !getShipped.test(normalized) &&
      !explicitlyAuthorizesPublication(text)) return null;
  if (hasPendingPublicationReview(projection, run.id, projectBotOriginRun(projection, run.id)?.id) ||
      hasPendingPublicationReview(main, message.runId))
    throw new Error("A decision for this release is still pending. No Git changes were made by this step.");
  const { environmentId, originId, projectId, threadId: owner, dispatch } = source;
  if (!projectId) return null;
  assertCurrent();
  const request: TrustedHostPublicationRequest = {
    route: "project-bot", originId, projectId, environmentId, owner, runId: run.id, dispatch,
    privateOnly: /\bprivately\b/i.test(text),
    ...(scope && { scope }),
    requestDigest: createHash("sha256").update(JSON.stringify([
      session.id, session.epoch, target, source.boundAt, originId, run.id, text,
    ])).digest("hex"),
  };
  return { request, assertCurrent };
}

const discardCommand = /^(?:delete|discard|permanently remove|get rid of) /i;
const allFoundryWork = /^(?:all|every) (?:saved )?foundry (?:work|workspaces?|drafts?)(?: and (?:all )?(?:the )?old (?:foundry )?workspaces)?(?: (?:in|for) this project)?(?:,? please)?[.!]?$/i;

export function foundryDiscardIntent(text: string): DiscardAuthority["intent"] | null {
  const request = text.trim().replace(/\s+/g, " ");
  if (/[?<>`]|\b(?:unless|except|only if|until|before|after|instead|pretend|simulate)\b/i.test(request))
    return null;
  const words = request.replace(/^(?:(?:ok(?:ay)?|yes|yeah|yep)[, ]+|please )+/i, "");
  // A request about paused snapshots must never widen to other idle work.
  const paused = /^(?:(?:there should (?:not be any|be no) paused work|stop (?:the )?paused work)[,.]? (?:so |and )?)?(?:delete|discard|remove|get rid of) (?:any(?:thing)?|all|the) (?:paused (?:foundry )?(?:work|snapshots?|workspaces?)|(?:work |that )?(?:that )?was being worked on in (?:foundry )?snapshots)[.!]?$/i;
  if (paused.test(words)) return { all: true, paused: "only" };
  const emptyProject = /^(?:delete|discard|remove|get rid of) (?:all|any) paused work[.!] (?:we don['’]?t need this work to be done anymore,? so )?(?:make sure (?:that )?)?foundry for this project is empty and has no snapshots[.!]?$/i;
  if (emptyProject.test(words)) return { all: true, paused: "include" };
  if (/^(?:(?:i|we) (?:just )?want to )?(?:get rid of|discard|delete|remove) (?:any|all) (?:saved )?foundry work(?: that was (?:going on or started|started))?(?: (?:in|for) this project)?[.!]?$/i.test(words))
    return { all: true };
  if (/^any work in foundry needs to be (?:removed and deleted|deleted)(?:[.!] we don'?t need them)?[.!]?$/i.test(words))
    return { all: true };
  // A compound stop-and-discard is still a direct instruction. Accept only the
  // destructive clause and bounded explanations; a later qualification must win.
  if (/^(?:i think you can |please )?stop (?:working|making changes)(?:,? and|, then) (?:get rid of|delete|discard|remove) (?:any|all)(?: the)? (?:saved )?foundry (?:work|changes|drafts|workspaces)(?: in this project)?[.!]?(?: it['’]?s not needed[.!]?)?(?: we (?:are |ae )?updating [\w-]+ outside (?:this|the) app[.!]?)?$/i.test(words))
    return { all: true };
  // An existence check is resolvable by the host. Other conditions still need a decision.
  const singular = words.replace(/^(?:please )?stop (?:working|making changes|the (?:current |ongoing )?work(?: (?:that['’]?s|that is) going on)?)(?:,? and|, then) /i, "");
  if (/^(?:delete|discard|remove|get rid of) (?:the|this|its) (?:current )?foundry (?:snapshot|workspace|draft)(?: if (?:you (?:did create|created|made) one|it exists))?[.!]?$/i.test(singular))
    return { currentWorker: true };
  const command = discardCommand.exec(words);
  if (!command) return null;
  const target = words.slice(command[0].length);
  // The optional second clause still names this project's Foundry history, never Git worktrees.
  if (allFoundryWork.test(target)) return { all: true };
  const selected = /^(?:the )?foundry workspace (.+?)[.!]?$/i.exec(target)?.[1];
  const selection = selected?.replace(/^["“]|["”]$/g, "").trim();
  return selection && !/^(?:all|everything|this|it)$/i.test(selection) ? { selection } : null;
}

// A short reply that confirms a project-wide cleanup the host just refused as unclear.
const confirmsDiscardAll = /^(?:(?:ok(?:ay)?|yes|yeah|yep)[, ]+|please )*(?:delete|discard|remove|get rid of) (?:it all|them all|all of (?:it|them)|everything)(?:,? please)?[.!]?$/i;

function previousUserMessage(
  verified: NonNullable<Awaited<ReturnType<typeof verifiedProjectBotInput>>>,
  store: T3ChatCoordinator["store"],
) {
  const { main, message, session, binding } = verified;
  const index = main.messages.findIndex(item => item.id === message.id);
  return main.messages.slice(0, index).findLast(item => {
    if (item.threadId !== main.thread.id || item.role !== "user" || item.createdBy !== "user" || item.senderThreadId) return false;
    if (item.creationSource === "web" || item.creationSource === "mobile") {
      const project = selectedChatProject(item.text);
      return !project || project === binding.projectId;
    }
    const receipt = store.get<string>("project-bot-input:" + item.id);
    if (item.creationSource !== "server" || !receipt) return true;
    try {
      const recorded: unknown = JSON.parse(receipt);
      if (!Array.isArray(recorded) || typeof recorded[4] !== "string") return true;
      const dispatch = "act-as-pending:" + recorded[4];
      return dispatch === binding.dispatch || !userRequestText(item, session, { ...binding, dispatch }, receipt);
    } catch { return true; }
  });
}

export async function resolveProjectBotDiscardAuthority(
  chat: Pick<T3ChatCoordinator, "rpc" | "session" | "store">,
  binding: (ActingFor & { stopped: boolean }) | null,
  projection: ChatProjection,
  run: ChatRun,
  projectWide = false,
) {
  const verified = await verifiedProjectBotInput(chat, binding, projection, run);
  if (!verified) return null;
  let intent = foundryDiscardIntent(verified.text);
  if (!intent && projectWide && verified.binding.projectId) {
    // The host, not the model, remembers which verified request it refused for project-wide
    // cleanup. Only the user's very next chat message can confirm it.
    const offerKey = "foundry-discard-offer:" + createHash("sha256").update(JSON.stringify([
      verified.session.id, verified.session.epoch, verified.binding.environmentId, verified.binding.projectId,
    ])).digest("hex");
    const request = verified.text.trim().replace(/\s+/g, " ");
    const offered = chat.store.get<string>(offerKey);
    if (offered && confirmsDiscardAll.test(request) &&
        previousUserMessage(verified, chat.store)?.id === offered)
      intent = { all: true };
    else if (/^(?:(?:ok(?:ay)?|yes|yeah)[, ]+)?(?:can (?:we|you) |please )?(?:delete|discard|remove|get rid of) (?:all |the )?(?:foundry (?:work|drafts|workspaces)|workspace stuff|workspaces)(?: now)?\s*[?!.]?$/i.test(request))
      chat.store.set(offerKey, verified.message.id);
  }
  if (!intent) return null;
  if (hasPendingPublicationReview(projection, run.id, projectBotOriginRun(projection, run.id)?.id) ||
      hasPendingPublicationReview(verified.main, verified.message.runId))
    throw new Error("This cleanup is waiting on an existing question or approval. No workspaces were deleted by this call.");
  verified.assertCurrent();
  // Keep a retry on the same inventory through a new provider turn or a lost reply.
  // Only the original verified user input can supply this key.
  const { session, binding: source, text } = verified;
  const requestKey = createHash("sha256").update(JSON.stringify([
    session.id, session.epoch, source.environmentId, source.projectId, source.originId, text,
  ])).digest("hex");
  return { intent, requestKey, assertCurrent: verified.assertCurrent };
}

const previewReview =
  /(?:(?:an?|any|another|additional|extra|further|separate|redundant|manual) )*(?:(?:foundry )?preview (?:review|approval|click)(?: click)?|(?:click|approval|review) (?:in|on|for) (?:the )?(?:foundry )?preview)/.source;
const waiver = new RegExp(
  "\\b(?:without (?:asking (?:me )?for |waiting for )?" + previewReview +
    "|no " + previewReview + "(?: (?:is )?(?:needed|required|necessary))?" +
    "|(?:do not|don't) (?:ask (?:me )?for|wait for|require) " + previewReview +
    "|skip " + previewReview + ")$",
  "i",
);
const ship = /^(?:please )?(?:(?:go ahead and |proceed to )?(?:ship|publish|release)\b|i (?:explicitly )?authorize (?:shipping|publishing|releasing)\b|(?:finish|complete) (?:(?:shipping|publishing|releasing)\b|(?:the )?(?:already[- ]authorized )?(?:foundry )?(?:workspace\/activity\/overhead )?release(?: work)?$))/i;

function explicitlyAuthorizesPublication(text: string) {
  if (/[?"“”\x60]|(?:^|\s)[>'‘]|<\/?/m.test(text)) return false;
  const clauses = text.split(/[.!;\n]+/).map((line) => line.trim().replace(/\s+/g, " "));
  let shipping = false, noAdditionalReview = false;
  for (const clause of clauses) {
    const withoutReview = waiver.exec(clause);
    const instruction = withoutReview ? clause.slice(0, withoutReview.index).trim().replace(/[,\s]+$/, "") : clause;
    const ships = ship.test(instruction);
    const waives = Boolean(withoutReview && (!instruction || ships));
    if (instruction && !shipping && !ships) return false;
    if (/\b(?:if|unless|until|after|before|when|once|pending|provided|as soon as|hold|pause|wait|stop|never|leave|keep|exclude|except|omit|without shipping|review|approve|approval|confirm|not|don't|cannot|can't|only|nothing|instead|quote|say|simulate|example)\b/i.test(instruction))
      return false;
    shipping ||= ships;
    noAdditionalReview ||= waives;
  }
  return shipping && noAdditionalReview;
}

const composerNote = /\n\n<tot-act-as>([^\n]{1,16000})<\/tot-act-as>\s*$/;

function userRequestText(
  message: ChatMessage,
  session: NonNullable<ReturnType<T3ChatCoordinator["session"]>>,
  persona: ActingFor,
  composerReceipt: string | null,
) {
  if (
    message.threadId !== session.threadId || message.role !== "user" ||
    message.createdBy !== "user" || typeof message.text !== "string" || message.senderThreadId
  ) return null;
  const note = composerNote.exec(message.text);
  const text = note ? message.text.slice(0, note.index) : message.text;
  if (message.creationSource === "web" || message.creationSource === "mobile") {
    const selectedProject = selectedChatProject(message.text);
    return !selectedProject || selectedProject === persona.projectId ? text : null;
  }
  if (message.creationSource !== "server" || !note || !composerReceipt) return null;
  const recorded: unknown = JSON.parse(composerReceipt);
  const recipient: unknown = JSON.parse(note[1]!);
  if (!Array.isArray(recorded) || !isRecord(recipient)) return null;
  const [sessionId, epoch, environmentId, , personaId, submittedText] = recorded;
  // The authenticated project composer records the original recipient and text before the
  // signed user fact is delivered. Other server-authored user-shaped messages are not input.
  return sessionId === session.id && epoch === session.epoch &&
    environmentId === session.environmentId && typeof personaId === "string" && personaId &&
    recipient.invoke === personaId && persona.dispatch === "act-as-pending:" + personaId &&
    submittedText === text ? text : null;
}

export function hasPendingPublicationReview(
  projection: ChatProjection,
  ...runIds: (string | null | undefined)[]
) {
  if (!Array.isArray(projection.runtimeRequests)) return true;
  const scope = new Set(runIds.filter((id): id is string => typeof id === "string" && !!id));
  return projection.runtimeRequests.some((request) => {
    if (request.status !== "pending") return false;
    // Native requests are keyed by an execution node, not a run. Old completed
    // executions can retain pending entries even when they don't own this release.
    const node = projection.nodes?.find((item) => item.id === request.nodeId);
    const legacyRun = Reflect.get(request, "runId");
    const turn = request.providerTurnId &&
      projection.providerTurns?.find((item) => item.id === request.providerTurnId);
    const attempt = turn && projection.attempts?.find((item) => item.id === turn.runAttemptId);
    const owner = node?.runId ?? projection.runs?.find((run) =>
      run.rootNodeId === (node?.rootNodeId ?? request.nodeId))?.id ??
      (attempt ? attempt.runId : null) ??
      (typeof legacyRun === "string" && legacyRun ? legacyRun : null);
    // An unidentified request still fails closed. Only proven unrelated runs are ignored.
    return !owner || scope.has(owner);
  });
}

export async function resolveFoundryPublicationAuthority(
  chat: Pick<T3ChatCoordinator, "rpc" | "session" | "store">,
  binding: ActingFor & { stopped: boolean },
  parentId: string,
  run: ChatRun,
) {
  const { originId, projectId, environmentId, threadId: owner, taskId, dispatch } = binding;
  if (
    binding.route !== "child" || binding.stopped || !projectId || !taskId ||
    run.delegatedTaskId !== taskId || dispatch !== "project-bot-delegate:" + taskId
  ) return null;
  try {
    const { rpc, store } = chat;
    const session = chat.session();
    if (!session || session.environmentId !== environmentId || session.threadId === parentId)
      return null;
    const [parent, main] = await Promise.all([
      rpc.request("orchestration.getThreadProjection", { threadId: parentId }),
      rpc.request("orchestration.getThreadProjection", { threadId: session.threadId }),
    ]);
    if (parent.thread.id !== parentId || parent.thread.projectId !== projectId ||
        main.thread.id !== session.threadId || main.thread.deletedAt || main.thread.archivedAt ||
        parent.thread.deletedAt || parent.thread.archivedAt) return null;
    const task = parent.subagents.find((item) =>
      item.id === taskId && item.threadId === parentId && item.childThreadId === owner &&
      item.origin === "app_owned" && ["pending", "running", "waiting"].includes(item.status),
    );
    if (!task?.runId) return null;
    const taskRunId = task.runId;
    const originRun = projectBotOriginRun(parent, taskRunId);
    if (!originRun?.userMessageId ||
        hasPendingPublicationReview(parent, taskRunId, originRun.id)) return null;
    // The accepted task names the original bot input. Do not use later messages in its turn.
    const personaTarget = { environmentId, threadId: parentId, messageId: originRun.userMessageId };
    const persona = actingFor(store, personaTarget);
    if (
      !persona || persona.stopped || persona.route !== "persona" || persona.originId !== originId ||
      persona.projectId !== projectId || !persona.dispatch.startsWith("act-as-pending:")
    ) return null;
    const message = main.messages.find((item) => item.id === originId);
    if (!message) return null;
    const composerKey = "project-bot-input:" + originId;
    const composerReceipt = store.get<string>(composerKey);
    const text = userRequestText(message, session, persona, composerReceipt);
    if (!text || !explicitlyAuthorizesPublication(text) ||
        hasPendingPublicationReview(main, message.runId)) return null;
    const canonicalOwner = ownerRequestId(store, originId);
    const assertCurrent = () => {
      const current = chat.session();
      const ownerTarget = { environmentId, threadId: owner };
      const currentOwner = actingFor(store, ownerTarget);
      const currentPersona = actingFor(store, personaTarget);
      if (
        !current || current.id !== session.id || current.epoch !== session.epoch ||
        current.threadId !== session.threadId || current.environmentId !== environmentId ||
        rpc.runtime().environmentId !== environmentId ||
        JSON.stringify(currentOwner) !== JSON.stringify(binding) ||
        JSON.stringify(currentPersona) !== JSON.stringify(persona) ||
        actingFor(store, { ...ownerTarget, runId: run.id }) ||
        store.get("stopped-run:" + taskRunId) || store.get("stopped-run:" + originRun.id) ||
        ownerRequestId(store, originId) !== canonicalOwner ||
        store.get("task-closed:" + originId) || continuationGate(store, originId) ||
        store.get<string>(composerKey) !== composerReceipt ||
        store.get("ordered-work")?.items.some((item) =>
          item.workId && ownerRequestId(store, item.workId) === canonicalOwner &&
          ["check", "deferred", "stopped", "cancelled"].includes(item.gate),
        )
      ) throw new Error("The host publication authorization changed or is held.");
    };
    assertCurrent();
    const request: TrustedHostPublicationRequest = {
      originId, projectId, environmentId, owner, runId: run.id, dispatch,
      requestDigest: createHash("sha256").update(JSON.stringify([
        session.id, session.epoch, session.threadId, canonicalOwner, taskRunId, originRun.id,
        personaTarget, persona.dispatch, persona.boundAt, binding.boundAt,
        message.id, message.runId, message.createdAt, message.creationSource, text,
      ])).digest("hex"),
    };
    return { request, assertCurrent };
  } catch {
    return null;
  }
}
