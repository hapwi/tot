import { slateGuidance, slateOutcome, slateRequest } from "./slate-research.ts";
import { totSkillInvocation } from "../../backend/packages/shared/src/totSkillInvocation.ts";
import { reviewNotice } from "./outcome-review.ts";
import { PROJECT_UPDATE_PREFIX, projectWorkerUpdateKind, stripProjectUpdatePrefix } from "../../backend/packages/contracts/src/projectWorkerUpdate.ts";
import { isRecord } from "../shared/json.ts";
import { effortOption } from "../shared/reasoning-effort.ts";
import type { ProjectBotModel } from "../../native-viewers/src/lib/api.ts";
import { terminalRunStatuses, waitingForDelegation } from "../shared/live-thread.ts";
import { actingFor, bindActingFor } from "../acting-for.ts";
import { projectStep } from "./activity.ts";
import { projectContextBrief } from "../project-context.ts";
import { projectWorkerJob, rememberProjectJob } from "../project-jobs.ts";
import { projectAuthorized } from "../connections.ts";
import { projectThreadPointer, speechUnits } from "../voice/speakable.ts";
import { ownedShellProjectActivity, rememberProjectActivity } from "../project-recency.ts";
import type { Persona } from "../act-as.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { awaitingStartupSteer, type ChatCommand, type ChatMessage, type ChatProjection } from "./contracts.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";
import type { ActAs } from "../act-as.ts";
import type { RoutineRun, RoutineRunner } from "../routines.ts";
import { routineConfiguredPrompt, routineProviderInput } from "./routine-trigger-facts.ts";
import { pendingUpdateRun } from "./restart-ownership.ts";
import { T3ChatClient } from "./t3-client.ts";
import { ProjectWorkFeed } from "./project-work-feed.ts";
import { activeProjectOwners, activeSubagentCounts, projectActivity, projectBotBinding, projectBotOriginRun, projectBotOutcomeRun, projectBotRuns, projectWorkerDetailContext, registeredProjectBotThreads, settledWorkerShell, workspaceWorkerState, workerTiming, type WorkspaceWorker } from "./project-bots.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { projectWorkerWaitPrefix } from "./project-worker-wait.ts";
import { safeMemoryText } from "../personal-memory.ts";
import { assignmentSourceStopped, type ProjectBotAssignment } from "./project-bot-assignments.ts";
import { prWatchNotice } from "./pr-watch-notice.ts";
import { replyPreferences } from "../provider/reply-preferences.ts";

/**
 * A persona's reply is noticed from the backend's live thread stream the moment its thread
 * changes. This slower check only covers a stream that dropped or has not reconnected yet.
 */
const FALLBACK_CHECK_MS = 5_000;
const RELISTEN_MS = 3_000;
const INITIAL_SHELL_TIMEOUT_MS = 15_000;
const PROJECT_RELAY_START = "project-bot-relay-started-at";
const runtimeModes = ["approval-required", "auto-accept-edits", "auto", "full-access"];
import { personaConsultationResults, personaHasConsultation } from "./persona-collaboration.ts";
import { activeImageGenerations, type ActiveImageGeneration } from "../shared/image-generation.ts";
import type { FactAttachment } from "../worker-facts.ts";
import { isHtmlRenderTool } from "../shared/visual-tool.ts";
import { botName } from "../bot-name.ts";
import { publishedHtmlReference } from "../shared/published-visual.ts";
import {
  effectiveWorkflow,
  privateWorkflowGuidance,
  requestWorkflow,
  workerWorkflowVersion,
} from "../hapstack-context.ts";

type PersonaSendResult = {
  delivered: boolean;
  status?: "queued" | "reply_pending" | "already_replied";
  replyMessageId?: string;
  runId?: string;
  duplicate?: boolean;
  messageId?: string;
  threadId?: string;
  persona?: string;
  note?: string;
};
type ThreadOptions = {
  room?: import("./group-rooms.ts").RoomTurn;
  // Only the one-to-one composer opts in. Group rooms and review tasks also use projectConversation.
  directComposer?: boolean;
  projectConversation?: boolean;
  voiceReadback?: boolean;
  fromTot?: boolean;
  threadId?: string;
  newThread?: boolean;
  jobKey?: string;
  routineBrowserClientId?: string;
  continuation?: boolean;
  assignment?: ProjectBotAssignment;
  context?: NonNullable<ChatMessage["context"]>;
  participants?: Persona[];
  workerControlEvidence?: string;
  workerBriefEvidence?: string | readonly string[];
  currentUserRequest?: boolean;
  mayDispatch?: (projection?: ChatProjection) => boolean;
};
type Pending = {
  slate?: { file: string; pass: number; messageId: string; browserClientId?: string };
  summaryFor?: { request?: string; workId: string; sessionId: string; epoch: string; environmentId: string };
  observedRunId?: string;
  projectConversation?: boolean;
  voiceReadback?: boolean;
  threadId: string;
  messageId: string;
  personaName?: string;
  awaitingAcceptance?: boolean;
  dispatch?: {
    command: ChatCommand;
    skillVersion?: string;
    workflowVersion: string;
  };
  runId?: string;
  sourceMessageId?: string;
  sourceWorkId?: string;
  continuation?: boolean;
  assignment?: ProjectBotAssignment;
  at: string;
  startedAt?: string | null;
  progressIds?: string[];
  progressHashes?: Record<string, string>;
  attachmentIds?: string[];
  title?: string;
};
type Item = {
  phase?: "commentary" | "partial_answer" | "final_answer" | null;
  id?: string;
  messageId?: string;
  type: string;
  runId?: string | null;
  streaming?: boolean;
  text?: unknown;
  toolName?: unknown;
  output?: unknown;
  outputOmitted?: boolean;
  status?: unknown;
  failure?: { message?: string };
};
type Run = {
  id: string;
  status: string;
  userMessageId?: string | null;
  promotedToRunId?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  restartContinuationOfRunId?: string | null;
};
const itemsOf = (projection: { turnItems?: unknown }) => (projection.turnItems ?? []) as Item[];
const runsOf = (projection: { runs?: unknown }) => (projection.runs ?? []) as Run[];
function replyRun(runs: Run[], messageId: string, observedId?: string | null) {
  const primary = runs.find((run) => run.userMessageId === messageId);
  if (primary && !primary.promotedToRunId) return primary;
  // Compacted windows may retain the promotion receipt without the message.
  return runs.find((run) => run.id === (primary?.promotedToRunId ?? observedId));
}

const ACTIVE = ["preparing", "queued", "starting", "running", "waiting"];
type ShellEvent = ChatMethods["orchestration.subscribeShell"]["event"];
type ShellThread = Extract<ShellEvent, { kind: "thread.updated" }>["thread"];
type LiveProjectWorker = Pick<WorkspaceWorker["run"], "branch" | "worktree" | "attention" | "heldQueueCount" | "paused" | "timing" | "reasoningLabel" | "snooze"> & {
  threadId: string;
  parentThreadId: string;
  activeSubagentCount?: number;
  preview?: string;
  title: string;
  model?: string;
  status: string;
  runId: string | null;
  startedAt: string | null;
  driverKind: string | null;
};
type ProjectBotPhase = {
  step?: string;
  activeRunId: string | null;
  state: "starting" | "working" | "waiting" | "idle";
  queued: boolean;
  startedAt: string | null;
};

const awaitingProjectRunStart = (status: string) =>
  status === "queued" || status === "preparing" || status === "starting";

function spokenProjectResult(text: string | undefined) {
  if (!text || !safeMemoryText(text)) return "";
  const units = speechUnits(text, true).filter((unit) =>
    !projectThreadPointer(unit) && !/^(?:done|completed|finished|all set|let me check)[.!]?$/iu.test(unit));
  return units.join(" ");
}

function projectReplyRoute(projection: ChatProjection, runId: string) {
  if (!projection.thread.id.startsWith("tot-project-bot:")) return undefined;
  const origin = projection.runs.find((run) => run.id === runId)?.userMessageId;
  if (projectWorkerUpdateKind(projection.messages.find((message) => message.id === origin)) !== "coordination")
    return (_message: ChatMessage | undefined, text: string) => stripProjectUpdatePrefix(text);
  const firstUserAt = projection.messages.reduce((first, message) =>
    message.runId === runId && message.role === "user" && message.createdBy === "user"
      ? Math.min(first, Date.parse(message.createdAt)) : first, Infinity);
  return (message: ChatMessage | undefined, text: string) => {
    if (text.startsWith(PROJECT_UPDATE_PREFIX)) return stripProjectUpdatePrefix(text);
    if (message && (message.attachments?.length || Date.parse(message.createdAt) >= firstUserAt)) return text;
    return null;
  };
}

function projectReplies(projection: ChatProjection, isDirect: (id: string) => boolean) {
  // A worker wake inherits the original conversation. A later steer in the
  // same run only changes the recipient for messages that follow it.
  const inputs = new Map<string, string>();
  const direct = new Map<string, boolean>();
  let latestDirect: ChatMessage | undefined;
  const byId = new Map(projection.messages.map((message) => [message.id, message]));
  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  const replyIds = new Set(projection.turnItems.flatMap((item) =>
    item.type === "assistant_message" ? [item.messageId] : []));
  const routes = new Map<string, ReturnType<typeof projectReplyRoute>>();
  let previous: { runId: string | null; text: string } | undefined;
  let latest: ChatMessage | undefined;
  for (const message of projection.messages.toSorted((a, b) =>
    (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id))) {
    const run = message.runId ? runs.get(message.runId) : undefined;
    if (run?.status === "rolled_back") continue;
    if (message.role !== "assistant") {
      if (message.runId && message.role === "user" && !message.notification && !message.delegatedCompletion)
        inputs.set(message.runId, message.id);
      if (message.role === "user" && (!message.notification ||
          (message.notification.outcome === "completed" &&
            ["delegated_task", "monitor"].includes(message.notification.source.kind ?? ""))))
        previous = undefined;
      continue;
    }
    const classified = projectWorkerUpdateKind(run?.userMessageId ? byId.get(run.userMessageId) : undefined);
    if (message.streaming || (classified && !replyIds.has(message.id))) continue;
    if (message.runId && !routes.has(message.runId))
      routes.set(message.runId, projectReplyRoute(projection, message.runId));
    const route = message.runId ? routes.get(message.runId) : undefined;
    const text = route ? route(message, message.text)?.trim() : message.text.trim();
    const hasAttachments = Boolean(message.attachments?.length);
    if (!text && !hasAttachments) continue;
    if (classified && text && !hasAttachments && previous?.runId === message.runId && previous?.text === text)
      continue;
    previous = classified && text && !hasAttachments ? { runId: message.runId, text } : undefined;
    latest = message;
    const origin = run && (run.restartContinuationOfRunId || (run.userMessageId && byId.get(run.userMessageId)?.delegatedCompletion))
      ? projectBotOriginRun(projection, run.id) : run;
    const input = run && (inputs.get(run.id) ?? (origin && inputs.get(origin.id)) ?? origin?.userMessageId);
    if (input) {
      if (!direct.has(input)) direct.set(input, isDirect(input));
      if (direct.get(input)) latestDirect = message;
    }
  }
  return { latest, latestDirect };
}

function publicReplies(
  projection: ChatProjection,
  items: Item[],
  runId: string,
) {
  const messages = (projection.messages ?? []).filter(
    (message) => message.role === "assistant" && message.runId === runId && !message.streaming,
  );
  const byId = new Map(messages.map((message) => [String(message.id), message]));
  const attachments = (message?: ChatMessage): FactAttachment[] =>
    (message?.attachments ?? [])
      .filter((attachment) => attachment.type === "image")
      .map(({ type, id, name, mimeType, sizeBytes }) => ({ type, id, name, mimeType, sizeBytes }));
  const replies = items
    .filter((item) => item.type === "assistant_message" && !item.streaming)
    .map((item) => {
      const message = item.messageId ? byId.get(item.messageId) : undefined;
      return {
        ...item,
        text: typeof item.text === "string" ? item.text : (message?.text ?? ""),
        attachments: attachments(message),
      };
    });
  // A public attachment-only message may reach the projection before its turn-item echo.
  for (const message of messages)
    if (!items.some((item) => item.messageId === message.id))
      replies.push({
        id: String(message.id),
        messageId: String(message.id),
        type: "assistant_message",
        runId,
        text: message.text,
        attachments: attachments(message),
      });
  const route = projectReplyRoute(projection, runId);
  return replies.flatMap((reply) => {
    const text = route ? route(reply.messageId ? byId.get(reply.messageId) : undefined, reply.text) : reply.text;
    return text !== null && (text.trim() || reply.attachments.length) ? [{ ...reply, text }] : [];
  });
}

// Select within the relevant response segment. Older providers omit phase.
// Progress and attachments remain available to their own delivery paths.
function completedReply(replies: ReturnType<typeof publicReplies>) {
  return replies.findLast(item => item.phase === "final_answer") ??
    replies.findLast(item => item.phase == null && item.text.trim());
}

// One provider run can receive a user steer after waking for a worker. Preserve both
// bot-authored answers when they are distinct, and share a receipt for a combined answer.
function handoffReplies(projection: ChatProjection, run: Run, replies: ReturnType<typeof publicReplies>) {
  const input = projection.messages.find(message => message.id === run.userMessageId);
  if (!input?.delegatedCompletion || input.createdBy !== "agent" || input.creationSource !== "server")
    return null;
  const steer = projection.messages.find(message =>
    message.runId === run.id && message.role === "user" && message.createdBy === "user");
  const boundary = steer && Date.parse(steer.createdAt);
  const earlier = boundary === undefined ? replies : replies.filter(reply => {
    const message = projection.messages.find(message => message.id === reply.messageId);
    return message && Date.parse(message.createdAt) < boundary;
  });
  const foreground = steer ? replies.filter(reply => !earlier.includes(reply)) : [];
  const separate = Boolean(steer && earlier.length);
  return {
    input,
    summary: earlier.length ? earlier : foreground,
    foreground,
    summaryId: separate ? `act-as-reply:${run.id}:handoff` : `act-as-reply:${run.id}`,
  };
}

/**
 * Each Act As persona is its own bot: a private thread the host owns, opened with the persona's
 * skill and re-briefed whenever the skill changes. Messages go straight in; replies come back to
 * the requesting conversation. Main combines results from its own handoffs.
 */
export const personaMessageId = (id: string, source: string) =>
  `persona:${createHash("sha256").update(JSON.stringify([id, source])).digest("hex")}`;

export class PersonaThreads {
  private readonly main: T3ChatCoordinator;
  private readonly actAs: ActAs;
  private readonly projectRelayStart: number;
  private readonly unsubscribe: () => void;
  private deferredProjectResults = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private live: { client: T3ChatClient; abort: AbortController; closed: boolean; environmentId?: string } | null = null;
  private soon: ReturnType<typeof setTimeout> | null = null;
  private checking = false;
  private closed = false;
  private watchedThreads = new Set<string>();
  private dirtyThreads = new Set<string>();
  private fullCheckPending = false;
  private starting = new Map<string, number>();
  private creating = new Map<string, Promise<string>>();
  private sending = new Map<string, Promise<PersonaSendResult>>();
  private attention = new Map<string, "approval" | "question">();
  private projectBotPhases = new Map<string, ProjectBotPhase>();
  private liveProjectBotPhases = new Map<string, ProjectBotPhase>();
  // The engine names each thread the way T3 Code's sidebar does; the menu shows those names.
  private titles = new Map<string, string>();
  private workerNames = new Map<string, { original: string; title: string }>();
  private titling = new Set<string>();
  private imageGenerations = new Map<string, ActiveImageGeneration[]>();
  private projectWorkers = new Map<string, Omit<LiveProjectWorker, "parentThreadId" | "runId">[]>();
  readonly projectWork = new ProjectWorkFeed();
  private workspaceWorkers: Map<string, WorkspaceWorker> | null = null;
  private liveProjectWorkers: Map<string, LiveProjectWorker> | null = null;
  private settledWorkerShells = new Map<string, NonNullable<ReturnType<typeof settledWorkerShell>>>();

  constructor(main: T3ChatCoordinator, actAs: ActAs) {
    this.main = main;
    this.actAs = actAs;
    // Set once on upgrade. Recover later results through subsequent restarts.
    this.projectRelayStart = main.store.get<number>(PROJECT_RELAY_START) ?? Date.now();
    main.store.set(PROJECT_RELAY_START, this.projectRelayStart);
    this.unsubscribe = main.store.subscribe((table, key) => {
      if (!this.closed && !this.live && table === "settings" &&
          (key === "desktop-browser-tabs" || key === "browser-host-task-owners")) this.listen();
      const live = this.live;
      const scope = live?.environmentId && `${projectWorkerWaitPrefix}${live.environmentId}:`;
      if (table === "settings" && scope && key?.startsWith(scope)) {
        const id = key.slice(scope.length);
        void main.rpc.shellSnapshot().then(snapshot => {
          const thread = snapshot.threads.find(thread => thread.id === id);
          if (!thread || this.closed || this.live !== live) return;
          this.observeProjectWorkerActivity({ kind: "thread.updated", location: "active", sequence: snapshot.snapshotSequence, thread },
            threadId => this.actAs.threadOwner(threadId));
        }).catch(() => {});
      }
      if (table === "settings" && (key === "ordered-work" || key === `chat-automation:${main.session()?.id}` ||
          key?.startsWith("stop:") || key?.startsWith("stopped-run:") || key?.startsWith("closed-worker:")))
        queueMicrotask(() => { if (!this.closed) void main.nativeMcp.workerWaits.check(); });
      if (table !== "settings" || !key?.startsWith("chat-session:") ||
          !this.deferredProjectResults.size) return;
      const session = this.main.session();
      if (!session || key !== `chat-session:${session.id}` ||
          session.activeInputId || session.activeRunId) return;
      for (const threadId of this.deferredProjectResults) this.dirtyThreads.add(threadId);
      this.checkSoon();
    });
    if (this.pendingIds().length) this.watch();
    else if (this.hasBoundThreads()) this.listen();
  }

  close() {
    this.closed = true;
    this.main.nativeMcp.workerWaits.close();
    this.unsubscribe();
    this.dirtyThreads.clear();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stopListening();
    if (this.soon) clearTimeout(this.soon);
    this.soon = null;
    this.imageGenerations.clear();
    this.projectBotPhases.clear();
    this.liveProjectBotPhases.clear();
    this.projectWorkers.clear();
    this.liveProjectWorkers = null;
  }

  // Several messages can wait on one persona (a reply to it and a routine, say); each is relayed.
  private pending(id: string) {
    const value = this.main.store.get<Pending[] | Pending>(`act-as-pending:${id}`);
    return Array.isArray(value) ? value : value ? [value] : [];
  }
  private pendingIds() {
    return this.main.store
      .statement(
        "SELECT key FROM settings WHERE key GLOB 'act-as-pending:*' AND value NOT IN ('[]', 'null')",
      )
      .all()
      .map((row) => String(row.key).slice("act-as-pending:".length));
  }
  private completedBeforeProjectRelay(run: Run) {
    return Boolean(run.completedAt && Date.parse(run.completedAt) < this.projectRelayStart);
  }

  /** A voice result is ready when the owning bot settles, regardless of Main's posting order. */
  private retainVoiceResult(id: string, pending: Pending, projection: ChatProjection, run: Run) {
    const { messageId, threadId, sourceWorkId } = pending;
    const { store } = this.main;
    const environmentId = this.main.session()?.environmentId;
    const bot = this.actAs.threadOwner(threadId);
    const owner = environmentId && actingFor(store, { environmentId, threadId, messageId });
    const key = `act-as-voice-result:${messageId}`;
    if (!environmentId || !bot?.projectId || bot.id !== id || projection.thread.id !== threadId ||
        projection.thread.projectId !== bot.projectId || projection.thread.archivedAt || projection.thread.deletedAt ||
        !projectAuthorized(store, bot.projectId, environmentId) ||
        !owner || owner.route !== "persona" || owner.originId !== sourceWorkId || owner.projectId !== bot.projectId ||
        owner.stopped || store.get(key)) return;
    const anchor = projectBotOriginRun(projection, run.id);
    if (anchor?.userMessageId !== messageId) return;
    const outcome = projectBotOutcomeRun(projection, anchor.id);
    if (!outcome) return;
    const family = new Map(projectBotRuns(projection, anchor.id).map((member) => [member.id, member]));
    const stopped = [...family.values()].some((member) =>
      store.get(`stopped-run:${member.id}`) || member.delegatedCompletion?.disposition === "stopped");
    const mixed = projection.messages.some((message) => {
      const member = message.runId && family.get(message.runId);
      return member && message.role === "user" && message.id !== member.userMessageId;
    });
    let text = "";
    let workerRunId: string | undefined;
    let taskId: string | undefined;
    if (!stopped && !mixed && outcome.status === "completed") {
      const reply = completedReply(publicReplies(projection, itemsOf(projection).filter((item) => item.runId === outcome.id), outcome.id));
      text = reviewNotice(store, environmentId, projection, outcome.id).trim() || spokenProjectResult(reply?.text);
      if (!text) {
        const wake = projection.messages.find((message) =>
          message.id === outcome.userMessageId && message.runId === outcome.id);
        // A single worker with a consumed native transfer can supply the missing answer.
        // Multiple reports still need the project bot to reconcile their outcomes.
        const onlyTask = wake?.delegatedCompletion?.taskIds;
        if (wake && onlyTask?.length === 1 && !store.get(`stop:${onlyTask[0]}`)) {
          const detail = projectWorkerDetailContext(projection, wake, environmentId)?.records[0]?.payload;
          if (detail?.status === "completed" && !store.get(`stopped-run:${detail.runId}`)) {
            text = spokenProjectResult(detail.text);
            if (text) {
              workerRunId = detail.runId;
              taskId = onlyTask[0];
            }
          }
        }
      }
    }
    store.set(key, {
      anchorRunId: anchor.id,
      runId: outcome.id,
      ...(workerRunId ? { workerRunId, taskId } : {}),
      text: stopped ? "The project request was stopped."
        : outcome.status !== "completed" ? `The project reply ended as ${outcome.status}. Check the project conversation.`
        : text ? text.slice(0, 8000) : "I don’t have a project result I can read aloud.",
    });
  }
  working(id: string, pending = this.pending(id)) {
    return (
      Boolean(this.starting.get(id)) || pending.some((item) => !item.awaitingAcceptance)
    );
  }

  private remember(threadId: string, projection: unknown) {
    const title = (projection as { thread?: { title?: unknown } } | null)?.thread?.title;
    if (typeof title === "string" && title.trim()) this.titles.set(threadId, title.trim());
  }
  /** The engine's thread title, fetched once in the background when it is not known yet. */
  private threadTitle(threadId: string) {
    const known = this.titles.get(threadId);
    if (known || this.titling.has(threadId)) return known;
    this.titling.add(threadId);
    void Promise.resolve()
      .then(() => this.main.rpc.request("orchestration.getThreadProjection", { threadId }))
      .then((projection) => { if (!this.titles.has(threadId)) this.remember(threadId, projection); })
      .catch(() => {})
      .finally(() => this.titling.delete(threadId));
    return undefined;
  }

  /** For a clipped role-prefixed thread name, read its recorded assignment once.
   * Only extend text matching that exact child and original prefix. */
  private workerTitle(threadId: string, original: string, parentThreadId: string) {
    if (!original.startsWith("Act as the ") || !original.endsWith("...")) return original;
    const key = JSON.stringify([parentThreadId, threadId]);
    const prior = this.workerNames.get(key);
    if (prior?.original === original) return prior.title;
    const name = { original, title: original };
    this.workerNames.set(key, name);
    void this.main.rpc.request("orchestration.getThreadProjection", { threadId: parentThreadId })
      .then((projection) => {
        const task = projection.subagents.find((item) => item.origin === "app_owned" && item.childThreadId === threadId);
        const prompt = task?.prompt?.trim();
        if (!prompt?.startsWith(original.slice(0, -3)) || this.workerNames.get(key) !== name) return;
        const firstLine = prompt.match(/^(Act as the [^\n]+ for this task\.[ \t]*\n\s*[^\n]+)/)?.[1];
        if (!firstLine) return;
        name.title = firstLine.length > 240 ? firstLine.slice(0, 239) + "…" : firstLine;
        this.actAs.changed();
      })
      .catch(() => { if (this.workerNames.get(key) === name) this.workerNames.delete(key); });
    return original;
  }

  onPullRequestsChanged?: () => void;

  workerPullRequests(environmentId: string) {
    if (this.live?.environmentId !== environmentId || !this.workspaceWorkers) return [];
    return [...this.workspaceWorkers].flatMap(([threadId, worker]) =>
      (worker.pullRequests ?? []).map(pr => ({ ...pr, threadId, projectId: worker.projectId })));
  }

  composerWorkers(coordinatorThreadId?: string | null, ownerOf = this.actAs.threadOwnerLookup()) {
    if (coordinatorThreadId && !this.live) this.listen();
    const workers = this.workspaceWorkers;
    if (!workers) return null;
    const running = [];
    for (const [threadId, worker] of workers) {
      const { status, paused, attention, activeRunId } = worker.run;
      if (status !== "running" || !activeRunId || paused || attention) continue;
      let root = worker.parent;
      const ancestors = new Set([threadId]);
      while (workers.has(root) && !ancestors.has(root)) {
        ancestors.add(root);
        root = workers.get(root)!.parent;
      }
      if (ancestors.has(root)) continue;
      const owner = root === coordinatorThreadId ? undefined : ownerOf(root);
      if (root !== coordinatorThreadId && (!owner || (owner.projectBot && owner.projectId !== worker.projectId))) continue;
      running.push({ threadId, rootThreadId: root, title: worker.run.title || "Worker thread" });
    }
    return running;
  }

  settledWorkers(bot: Pick<Persona, "id" | "projectId">, environmentId: string) {
    if (!this.workspaceWorkers || !bot.projectId || this.live?.environmentId !== environmentId) return null;
    const roots = new Set(registeredProjectBotThreads(this.main.store, this.actAs, bot.id, bot.projectId));
    return [...this.settledWorkerShells.values()]
      .filter((worker) => worker.projectId === bot.projectId && roots.has(worker.parentThreadId) &&
        !this.main.store.get(`dismissed-worker:${environmentId}:${worker.threadId}`))
      .sort((a, b) => b.settledAt.localeCompare(a.settledAt) || a.threadId.localeCompare(b.threadId))
      .map(({ threadId, title, model, status, driverKind, reasoningLabel, branch, worktree, settled, timing, finishedAtMs }) => ({ threadId, title, model, status, driverKind, reasoningLabel, branch, worktree, settled, timing, finishedAtMs }));
  }

  projectReplyId(threadId: string) {
    return this.main.store.get<{ id: string }>(`project-direct-reply:${threadId}`)?.id ?? null;
  }

  markReplyRead(environmentId: string, threadId: string, messageId: string) {
    if (this.main.session()?.environmentId !== environmentId || !this.actAs.ownsThread(threadId))
      return false;
    const latest = threadId.startsWith("tot-project-bot:") ? this.projectReplyId(threadId)
      : this.main.store.get(`project-last-reply:${threadId}`)?.id;
    if (latest !== messageId) return false;
    const key = `persona-read:${environmentId}:${threadId}` as const;
    if (this.main.store.get(key) !== messageId) {
      this.main.store.set(key, messageId);
      this.actAs.changed();
    }
    return true;
  }

  /** Share one worker scan across a sidebar response, never across shell updates. */
  activitySnapshot() {
    const live = this.liveProjectWorkers ? [...this.liveProjectWorkers.values()] : null;
    const waiting = new Set(live?.filter((worker) =>
      !worker.paused && ACTIVE.includes(worker.status) &&
      !(worker.status === "queued" && worker.heldQueueCount)).map((worker) => worker.parentThreadId));
    // Index direct child threads once per shell snapshot. Keep finished children
    // attached to their worker without counting them as top-level project work.
    const children = new Map<string, Map<string, Array<{
      threadId: string; title: string; status: string; model?: string; driverKind?: string;
      timing?: { startMs: number; endMs?: number }; paused?: boolean; attention?: string;
    }>>>();
    const environment = this.main.session()?.environmentId;
    for (const [threadId, child] of this.workspaceWorkers ?? []) {
      const parent = this.workspaceWorkers?.get(child.parent);
      if (!parent || parent.projectId !== child.projectId || child.parent === threadId ||
          (environment && this.main.store.get(`dismissed-worker:${environment}:${threadId}`))) continue;
      const settled = this.settledWorkerShells.get(threadId);
      if (!settled && child.run.status === "closed") continue;
      const byParent = children.get(parent.parent) ?? new Map();
      const siblings = byParent.get(child.parent) ?? [];
      const { title, status, model, driverKind, timing, paused, attention } = child.run;
      siblings.push({ threadId, title: title || "Subagent", status: settled?.status ?? status,
        model, driverKind, timing: settled?.timing ?? timing, paused, attention });
      byParent.set(child.parent, siblings);
      children.set(parent.parent, byParent);
    }
    return { live, waiting, children, activeChildren: activeSubagentCounts(this.workspaceWorkers) };
  }

  activity(id: string, projectId?: string, snapshot = this.activitySnapshot()) {
    const projectBot = /^project-bot-[a-f0-9]{24}$/.test(id);
    const pending = this.pending(id);
    const environmentId = this.main.session()?.environmentId;
    const threads = this.actAs.threadIdsOf(id).map((threadId) => {
      const latestReplyId = projectBot ? this.projectReplyId(threadId)
        : this.main.store.get(`project-last-reply:${threadId}`)?.id ?? null;
      const unread = Boolean(environmentId && latestReplyId &&
        this.main.store.get(`persona-read:${environmentId}:${threadId}`) !== latestReplyId);
      return {
        threadId,
        latestReplyId,
        unread,
        title:
          this.threadTitle(threadId) ??
          pending.find((item) => item.threadId === threadId)?.title ??
          (threadId === this.actAs.threadOf(id) ? "Main conversation" : "Side conversation"),
        working: pending.some((item) => item.threadId === threadId && !item.awaitingAcceptance),
        startedAt:
          pending.find((item) => item.threadId === threadId && item.startedAt)?.startedAt ?? null,
        ...(this.attention.get(`${id}:${threadId}`)
          ? { attention: this.attention.get(`${id}:${threadId}`) }
          : {}),
      };
    });
    const attention = threads.some((thread) => thread.attention === "approval")
      ? ("approval" as const)
      : threads.some((thread) => thread.attention === "question")
        ? ("question" as const)
        : undefined;
    const rootIds = new Set(threads.map((thread) => thread.threadId));
    const { activeChildren, live } = snapshot;
    const subagents = projectId ? [...rootIds].flatMap(root =>
      [...(snapshot.children.get(root) ?? [])].filter(([parent]) =>
        this.workspaceWorkers?.get(parent)?.projectId === projectId)) : [];
    const workers = live
      ? live
          .filter((worker) => rootIds.has(worker.parentThreadId))
          .map(({ parentThreadId, ...worker }) => ({
            ...worker, title: this.workerTitle(worker.threadId, worker.title, parentThreadId),
            ...(activeChildren.has(worker.threadId) ? { activeSubagentCount: activeChildren.get(worker.threadId) } : {}),
          }))
      : [
          ...new Map(
            pending.flatMap((item) =>
              (this.projectWorkers.get(item.messageId) ?? []).map(
                (worker) => [worker.threadId, worker] as const,
              ),
            ),
          ).values(),
        ];
    const waitingParents = live ? snapshot.waiting : new Set(pending.filter((item) => this.projectWorkers.get(item.messageId)?.some(
          (worker) => ACTIVE.includes(worker.status),
        )).map((item) => item.threadId));
    const visibleThreads = threads.filter(thread => !this.main.store.get(`group-member-thread:${thread.threadId}`) || thread.attention).map((thread) => {
      const detail = this.projectBotPhases.get(thread.threadId);
      const phase = this.liveProjectBotPhases.get(thread.threadId) ?? detail;
      const working = projectBot ? phase?.state === "working" : thread.working;
      const queued = projectBot && phase?.queued;
      const starting = phase?.state === "starting";
      const waiting = phase?.state === "waiting" || (!working && waitingParents.has(thread.threadId));
      return {
        ...thread,
        activeRunId: phase?.activeRunId ?? null,
        working,
        executing: this.workspaceWorkers != null && this.liveProjectBotPhases.get(thread.threadId)?.state === "working",
        startedAt: projectBot ? phase?.startedAt ?? null : thread.startedAt,
        step: projectBot && working && phase?.activeRunId && phase.activeRunId === detail?.activeRunId
          ? detail.step : undefined,
        ...(starting ? { starting: true as const } : {}),
        ...(queued ? { queued: true as const } : {}),
        ...(waiting ? { waitingForWorkers: true } : {}),
      };
    });
    const primaryId = this.actAs.threadOf(id);
    const primary = visibleThreads.find(thread => thread.threadId === primaryId);
    return {
      activeRunId: primary?.activeRunId ?? null,
      ...(primary?.step ? { step: primary.step } : {}),
      working: projectBot ? visibleThreads.some((thread) => thread.working) : this.working(id, pending),
      ...(visibleThreads.some((thread) => thread.starting) ? { starting: true as const } : {}),
      ...(visibleThreads.some((thread) => thread.queued) ? { queued: true as const } : {}),
      startedAt: projectBot
        ? visibleThreads.find((thread) => thread.startedAt)?.startedAt ?? null
        : pending.find((item) => item.startedAt)?.startedAt ?? null,
      imageGenerations: pending.flatMap(
        (item) => this.imageGenerations.get(`${id}:${item.messageId}`) ?? [],
      ),
      workers: projectId && environmentId ? workers.map((worker) => {
        const job = projectWorkerJob(this.main.store, environmentId, projectId, worker.threadId);
        return job ? { ...worker, job } : worker;
      }) : workers,
      ...(subagents.length ? { subagents: Object.fromEntries(subagents) } : {}),
      threads: visibleThreads,
      threadIds: visibleThreads.map((thread) => thread.threadId),
      ...(attention ? { attention } : {}),
    };
  }

  /** Remove a user-deleted worker immediately from cached project team views. */
  removeDismissedWorker(threadId: string) {
    const removedWorkspace = this.workspaceWorkers?.delete(threadId) ?? false;
    const removedLive = this.liveProjectWorkers?.delete(threadId) ?? false;
    const removedSettled = this.settledWorkerShells.delete(threadId);
    if (removedWorkspace || removedLive || removedSettled) this.actAs.changed();
  }

  /** A paused run's retirement changes Tot state without a native runner event. */
  refreshWorkerDisposition(threadId: string, runId: string) {
    const worker = this.workspaceWorkers?.get(threadId);
    if (!worker?.run.paused || worker.run.runId !== runId) return;
    const stop = this.main.store.get(`stopped-run:${runId}`);
    if (!stop || typeof stop !== "object" || stop.threadId !== threadId || stop.stopMode !== "stop") return;
    const { paused: _, ...run } = worker.run;
    this.workspaceWorkers?.set(threadId, { ...worker, run: {
      ...run, ...(run.heldQueueCount ? { status: "queued" } : {}),
    } });
    const entry = this.liveProjectWorkers?.get(threadId);
    if (entry?.runId === runId) {
      if (run.heldQueueCount)
        this.liveProjectWorkers?.set(threadId, { ...entry, status: "queued", paused: undefined, runId: null });
      else this.liveProjectWorkers?.delete(threadId);
    }
    this.actAs.changed();
  }

  /** Attribute history from exact delivery receipts, even for jobs sent before this UI existed. */
  routineMessages(personaId: string, threadId: string, messageIds: string[]) {
    const result = new Map<string, {
      runId: string; routineId: string; title: string; scheduledFor: string; task: string;
    }>();
    const candidates = messageIds.filter(id => id.startsWith("persona:"));
    if (!candidates.length) return result;
    const rows = this.main.store.statement(`
      SELECT json_extract(s.value,'$.messageId') AS messageId, r.value
      FROM settings s JOIN tot_routine_runs r ON r.id = substr(s.key, length('act-as-delivered:routine:') + 1)
      WHERE s.key GLOB 'act-as-delivered:routine:*'
        AND json_extract(s.value,'$.threadId') = ?
        AND json_extract(s.value,'$.messageId') IN (SELECT value FROM json_each(?))
    `).all(threadId, JSON.stringify(candidates));
    for (const row of rows) {
      const run = JSON.parse(String(row.value)) as RoutineRun;
      if (run.actAs !== personaId || row.messageId !== personaMessageId(personaId, `routine:${run.id}`)) continue;
      result.set(row.messageId, {
        runId: run.id, routineId: run.routineId, title: run.title, scheduledFor: run.scheduledFor,
        task: routineConfiguredPrompt(run),
      });
    }
    return result;
  }

  /** Persona-bound routines run in the persona's thread; their status follows its reply. */
  routineRunner(): RoutineRunner {
    return {
      ready: () => this.main.active() && Boolean(this.main.session()),
      start: async (run, mayDispatch) => {
        if (mayDispatch?.() === false) return;
        const source = `routine:${run.id}`;
        let sent: PersonaSendResult;
        try {
          sent = await this.send(
            run.actAs!,
            `Scheduled routine "${run.title}", due ${run.scheduledFor} (${run.timeZone}). Post the result in this conversation. Start the work directly. If a required research fact is missing from search or fetch, inspect the source in your own Tot browser tab before reporting findings.\n${routineProviderInput(run).prompt}`,
            source,
            run.sourceWorkId,
            [],
            { jobKey: run.routineId, mayDispatch, routineBrowserClientId: run.browserClientId },
          );
        } catch (error) {
          if (mayDispatch?.() !== false && !this.pending(run.actAs!).some((item) => item.sourceMessageId === source))
            this.main.store.set(`act-as-routine-error:${run.id}`, error instanceof Error ? error.message : "Persona dispatch failed.");
          return;
        }
        if ("messageId" in sent && sent.messageId)
          this.main.store.set(`act-as-routine:${run.id}`, sent.messageId);
      },
      inspect: (run) => {
        const source = `routine:${run.id}`;
        const expected = personaMessageId(run.actAs!, source);
        const receipt = this.main.store.get<{ messageId?: string }>(`act-as-delivered:${source}`);
        const messageId = this.main.store.get<string>(`act-as-routine:${run.id}`) ??
          (receipt?.messageId === expected ? expected : null);
        if (!messageId) {
          if (this.pending(run.actAs!).some((item) => item.messageId === expected && item.sourceMessageId === source))
            return { status: "unconfirmed", error: "Persona dispatch acceptance is unconfirmed. Waiting for its original receipt." };
          const error = this.main.store.get<string>(`act-as-routine-error:${run.id}`);
          return error ? { status: "failed", error } : { status: "pending", error: null };
        }
        const result = this.main.store.get<NonNullable<RoutineRun["outcome"]>>(
          `act-as-result:${messageId}`,
        );
        if (result && !result.delivered)
          return {
            status: "unconfirmed",
            error:
              "The persona finished, but its outcome has not reached Tot chat. Delivery will retry.",
            outcome: result,
          };
        const outcome = this.main.store.get<string>(`act-as-outcome:${messageId}`);
        if (!outcome) return { status: "running", error: null };
        return outcome === "completed"
          ? { status: "succeeded", error: null, ...(result ? { outcome: result } : {}) }
          : {
              status: "failed",
              error: `The persona's run ended ${outcome}.`,
              ...(result ? { outcome: result } : {}),
            };
      },
    };
  }

  private async thread(
    id: string,
    options: ThreadOptions,
    sourceMessageId?: string,
    projectId?: string,
  ) {
    if (options.threadId) {
      if (!this.actAs.threadIdsOf(id).includes(options.threadId))
        throw new Error("That thread does not belong to this persona.");
      if (
        (this.main.store.get<string>(`act-as-thread-project:${options.threadId}`) ??
          this.main.requireSession().projectId) !== (projectId ?? this.main.requireSession().projectId)
      )
        throw new Error("Choose this persona’s thread in the attached project.");
      return options.threadId;
    }
    if (options.newThread)
      return this.createThread(
        id,
        sourceMessageId ? `request:${sourceMessageId}` : undefined,
        projectId,
      );
    // Room turns have their own history. Never steer the bot's private conversation
    // or make a room its primary thread, even if this is the first turn for the bot.
    const scope = options.room ? `room:${options.room.id}:${projectId ?? this.main.requireSession().projectId}`
      : projectId ? `project:${projectId}` : null;
    const key = options.room ? `act-as-room-thread:${id}:${scope}`
      : scope ? `act-as-project-thread:${id}:${projectId}` : null;
    const existing = key ? this.main.store.get<string>(key) : this.actAs.threadOf(id);
    if (existing && this.actAs.threadIdsOf(id).includes(existing) &&
        (this.main.store.get<string>(`act-as-thread-project:${existing}`) ?? this.main.requireSession().projectId) ===
          (projectId ?? this.main.requireSession().projectId)) return existing;
    const creationKey = JSON.stringify([id, scope]);
    let pending = this.creating.get(creationKey);
    if (!pending) {
      pending = this.createThread(id, scope ?? "main", projectId, options.assignment?.source.runtimeMode, options.room?.name)
        .then((threadId) => {
          if (key) this.main.store.set(key, threadId);
          return threadId;
        })
        .finally(() => this.creating.delete(creationKey));
      this.creating.set(creationKey, pending);
    }
    return pending;
  }

  projectModel(id: string) {
    const saved = this.main.store.get(`project-bot-model:${id}`);
    // Keep an older explicit all-projects preference until this project chooses its own mode.
    return saved ? saved.selection : (this.main.store.get("preferences")?.projectBotModel ?? null);
  }

  /** A persona's own model choice; `null` uses its skill's model or Tot's. */
  personaModelChoice(id: string): ProjectBotModel | null {
    return this.main.store.get(`project-bot-model:${id}`)?.selection ?? null;
  }

  /** Saves the model a project bot or persona runs its next turns on; `null` follows the default. */
  setProjectModel(id: unknown, model: unknown) {
    const bot = this.actAs.recipient(id);
    const selection = this.validateProjectModel(model);
    this.main.store.set(`project-bot-model:${bot.id}`, { selection });
    this.actAs.changed();
    return { model: selection };
  }

  validateProjectModel(model: unknown): ProjectBotModel | null {
    if (model === null) return null;
    if (!isRecord(model) || typeof model.providerId !== "string" || typeof model.modelId !== "string")
      throw new Error("Choose an available model or Follow Tot.");
    const available = this.availableProjectModel(model.providerId, model.modelId);
    if (!available) throw new Error("Choose an available model or Follow Tot.");
    const selection: ProjectBotModel = { providerId: model.providerId, modelId: model.modelId };
    if (model.options === undefined) return selection;
    if (!isRecord(model.options)) throw new Error("Choose a reasoning level advertised by this model.");
    const advertised = effortOption(available);
    for (const [id, value] of Object.entries(model.options)) {
      if (!advertised || id !== advertised.id || typeof value !== "string" ||
          !advertised.options.some((choice) => choice.id === value))
        throw new Error("Choose a reasoning level advertised by this model.");
      selection.options = { [id]: value };
    }
    return selection;
  }

  private availableProjectModel(providerId: string, modelId: string) {
    return this.main.composerCatalog()?.providers
      .find((provider) => provider.canRunChildTask && provider.providerInstanceId === providerId)
      ?.models.find((model) => model.id === modelId);
  }

  /** A persona's configured provider and model, or Tot's current selection when none is set. */
  private personaModel(persona: Persona, session: ReturnType<T3ChatCoordinator["requireSession"]>) {
    const saved = persona.projectBot ? this.projectModel(persona.id) : this.personaModelChoice(persona.id);
    if (saved) {
      if (!this.availableProjectModel(saved.providerId, saved.modelId))
        throw new Error(persona.projectBot
          ? "The saved project bot model is unavailable. Choose another model or Follow Tot in the project chat."
          : "The saved persona model is unavailable. Choose another model under the persona's composer.");
      return {
        instanceId: saved.providerId,
        model: saved.modelId,
        options: Object.entries(saved.options ?? {}).map(([id, value]) => ({ id, value })),
      };
    }
    return persona.provider
      ? {
          instanceId: persona.provider.instanceId,
          model: persona.provider.model,
          options: [],
        }
      : this.main.modelSelection(session.selection);
  }

  private async createThread(id: string, creationKey?: string, projectOverride?: string, ceiling?: ProjectBotAssignment["source"]["runtimeMode"], roomName?: string) {
    const persona = this.actAs.recipient(id);
    const session = this.main.requireSession();
    const key = creationKey ? `act-as-thread-create:${id}:${creationKey}` : null;
    const threadId =
      (key ? this.main.store.get<string>(key) : null) ??
      `${persona.projectBot ? "tot-project-bot" : "tot-persona"}:${randomBytes(16).toString("hex")}`;
    if (key) this.main.store.set(key, threadId);
    const mode = session.selection.runtimeMode ?? (persona.projectBot
      ? this.main.store.get("chat-access-ceiling", "auto-accept-edits")
      : "approval-required");
    // A configured project must still be registered and authorized on this host.
    const selectedProject = projectOverride ?? persona.projectId;
    if (
      selectedProject &&
      !projectAuthorized(this.main.store, selectedProject, session.environmentId)
    )
      throw new Error(
        `${persona.name}'s configured project is not an authorized project on this host. Choose another project in its settings.`,
      );
    const projectId = selectedProject ?? session.projectId;
    this.main.store.set(`act-as-thread-project:${threadId}`, projectId);
    await this.main.command({
      type: "thread.create",
      commandId: `create:${threadId}`,
      threadId,
      projectId,
      title: roomName ? `${roomName} · ${persona.name}` : persona.projectBot ? `${persona.name} · Project bot` : `Act As · ${persona.name}`,
      modelSelection: this.personaModel(persona, session),
      runtimeMode: (ceiling && runtimeModes.indexOf(ceiling) < runtimeModes.indexOf(mode) ? ceiling : mode) as Extract<ChatCommand, { type: "thread.create" }>["runtimeMode"],
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "system",
      creationSource: "server",
    } as ChatCommand);
    if (roomName) this.main.store.set(`group-member-thread:${threadId}`, true);
    this.actAs.bindThread(id, threadId, !roomName && (persona.projectBot || creationKey === "main" ||
      (persona.projectId !== undefined && creationKey === `project:${persona.projectId}`)));
    return threadId;
  }

  private receipt(base: PersonaSendResult): PersonaSendResult {
    const result = base.messageId
      ? this.main.store.get<{ delivered: boolean; messageId?: string; runId?: string }>(
          `act-as-result:${base.messageId}`,
        )
      : null;
    const retained = !result && base.messageId && this.main.store.get(`act-as-outcome:${base.messageId}`);
    if (retained)
      return { ...base, status: "already_replied", note: "The earlier response is in the project bot’s thread." };
    return {
      ...base,
      status: result?.delivered ? "already_replied" : result ? "reply_pending" : "queued",
      ...(result?.delivered ? { replyMessageId: result.messageId, runId: result.runId } : {}),
      note: result?.delivered
        ? "The persona's response is already in the conversation. Do not announce a future reply or repeat it."
        : "The recipient will report back in this conversation. Do not send a separate acknowledgement or promise a future reply.",
    };
  }

  private confirm(id: string, pending: Pending) {
    if (pending.dispatch) {
      if (pending.dispatch.skillVersion !== undefined)
        this.main.store.set(
          `act-as-thread-skill:${id}:${pending.threadId}`,
          pending.dispatch.skillVersion,
        );
      this.main.store.set(
        `act-as-thread-workflow:${pending.threadId}`,
        pending.dispatch.workflowVersion,
      );
    }
    if (pending.sourceMessageId)
      this.main.store.set(`act-as-delivered:${pending.sourceMessageId}`, {
        messageId: pending.messageId,
        threadId: pending.threadId,
        persona: pending.personaName,
        personaId: id,
        ...(pending.summaryFor && pending.dispatch?.command.type === "message.dispatch"
          ? { request: pending.summaryFor.request ?? pending.dispatch.command.text } : {}),
        ...(pending.observedRunId ? { observedRunId: pending.observedRunId } : {}),
      });
    this.main.store.set(
      `act-as-pending:${id}`,
      this.pending(id).map((saved) => {
        if (saved.messageId !== pending.messageId) return saved;
        const { dispatch: _dispatch, ...accepted } = saved;
        return { ...accepted, awaitingAcceptance: false };
      }),
    );
  }

  private rememberRelay(id: string, threadId: string, messageId: string, workerUpdateDelivered = false) {
    this.main.store.set(`act-as-relay:${messageId}`, {
      id, threadId, ...(workerUpdateDelivered ? { workerUpdateDelivered } : {}),
    });
  }

  private workerUpdateDelivered(messageId: string) {
    return this.main.store.get<{ workerUpdateDelivered?: boolean }>(
      `act-as-relay:${messageId}`,
    )?.workerUpdateDelivered === true;
  }

  async replyThread(id: string, replyId: string) {
    const threads = this.actAs.threadIdsOf(id);
    const relay = this.main.store.get<{ id: string; threadId: string }>(`act-as-relay:${replyId}`);
    if (relay?.id === id && threads.includes(relay.threadId)) return relay.threadId;
    if (!relay && /^act-as-(?:reply|progress):/.test(replyId)) {
      if (threads.length === 1) return threads[0];
      // Messages published before relay metadata was stored still contain the native run ID.
      const candidates = await Promise.allSettled(
        threads.map(async (threadId) => {
          const projection = await this.main.rpc.request("orchestration.getThreadProjection", {
            threadId,
          });
          return runsOf(projection).some(
            (run) =>
              replyId === `act-as-reply:${run.id}` ||
              replyId.startsWith(`act-as-progress:${run.id}:`),
          )
            ? threadId
            : undefined;
        }),
      );
      const matches = candidates.flatMap((result) =>
        result.status === "fulfilled" && result.value ? [result.value] : [],
      );
      if (matches.length === 1) return matches[0];
    }
    throw new Error(
      "Tot could not find the original persona thread for that reply. Your message was retained.",
    );
  }

  projectClientRequestId(environmentId: string, threadId: string, messageId: string) {
    if (!this.main.store.get(`project-conversation:${messageId}`)) return;
    const owner = actingFor(this.main.store, { environmentId, threadId, messageId });
    if (owner?.route === "persona") return owner.originId;
  }

  /** Presentation only. Never interpret a user's message text as a sender claim. */
  handoffSenderLabel(environmentId: string, threadId: string, messageId: string, botId?: string) {
    if (this.main.store.get(`project-conversation:${messageId}`)) return;
    if (this.main.store.get(`tot-handoff-sender:${environmentId}:${threadId}:${messageId}`))
      return botName(this.main.store);
    if (!botId) return;
    // Old main-chat handoffs have a deterministic delivery ID. Match that exact
    // receipt rather than labelling every message tied to a user request as Tot.
    const owner = actingFor(this.main.store, { environmentId, threadId, messageId });
    if (owner?.route === "persona" &&
        personaMessageId(botId, `project-bot:${owner.originId}:${botId}`) === messageId)
      return botName(this.main.store);
  }

  trackedProjectSend(id: string, page: {
    thread: { threadId: string };
    items: readonly { type: string; messageId: string | null; runId: string | null }[];
    recentRuns: readonly { runId: string; status: string; queueHeld?: boolean }[];
  }) {
    const receipt = this.main.store.get<{ messageId: string; threadId: string }>(`act-as-delivered:${id}`);
    if (receipt?.threadId !== page.thread.threadId ||
        !this.main.store.get(`project-conversation:${receipt.messageId}`)) return;
    const runId = page.items.find(item => item.type === "user_message" && item.messageId === receipt.messageId)?.runId;
    const run = page.recentRuns.find(item => item.runId === runId);
    const working = !this.main.store.get(`act-as-outcome:${receipt.messageId}`) &&
      (!run || (!run.queueHeld && (awaitingProjectRunStart(run.status) || run.status === "running")));
    return { id, working };
  }

  async interruptProjectTurn(id: string, target: { messageId: string } | { threadId: string; runId: string }) {
    const bot = this.actAs.recipient(id), session = this.main.requireSession();
    if (!bot.projectBot || !bot.projectId || !projectAuthorized(this.main.store, bot.projectId, session.environmentId))
      throw new Error("Choose an available project bot.");
    const threadId = this.actAs.threadOf(id);
    if (!threadId || ("threadId" in target && threadId !== target.threadId))
      throw new Error("The project conversation changed.");
    let messageId: string | undefined;
    let observedRunId: string | undefined;
    if ("messageId" in target) {
      messageId = personaMessageId(id, target.messageId);
      const receipt = this.main.store.get<{ threadId: string; messageId: string; observedRunId?: string }>(`act-as-delivered:${target.messageId}`);
      if (!receipt) return { status: "starting" };
      observedRunId = receipt.observedRunId;
      if (receipt.messageId !== messageId || !this.main.store.get(`project-conversation:${messageId}`) ||
          receipt.threadId !== threadId) throw new Error("The project conversation changed.");
    }
    const projection = await this.main.rpc.request("orchestration.getThreadProjection", { threadId });
    if (this.main.session()?.epoch !== session.epoch || projection.thread.id !== threadId ||
        projection.thread.projectId !== bot.projectId || this.actAs.threadOf(id) !== threadId)
      throw new Error("The project conversation changed.");
    const runId = "runId" in target ? target.runId : projection.messages.find(m => m.id === messageId)?.runId;
    const bound = projection.runs.find(r => r.id === runId) ??
      (messageId ? projection.runs.findLast(r => r.userMessageId === messageId) : undefined);
    if (bound && terminalRunStatuses.has(bound.status)) {
      if (projection.runs.some(r => r.id !== bound.id && ["running", "waiting"].includes(r.status)))
        throw new Error("That project turn has finished. Refresh to stop the current turn.");
      return { ok: true };
    }
    // A queued user message belongs behind the active run on this same verified thread.
    const run = observedRunId && (!bound || awaitingProjectRunStart(bound.status))
      ? projection.runs.find(r => r.id === observedRunId)
      : bound;
    if (!run && "runId" in target) throw new Error("The selected project run is no longer available.");
    if (!run || !["running", "waiting"].includes(run.status)) return { status: "starting" };
    await this.main.command({ type: "run.interrupt", commandId: `project-chat-interrupt:${run.id}`, threadId, runId: run.id, holdQueue: true });
    if (!this.main.store.get(`stopped-run:${run.id}`))
      this.main.store.set(`stopped-run:${run.id}`, true);
    return { ok: true };
  }

  async deliveryAccepted(id: string, messageId: string, threadId: string, environmentId: string) {
    const session = this.main.session();
    if (session?.threadId !== threadId || session.environmentId !== environmentId) return false;
    const delivery = this.main.store.get<{ messageId?: string }>(`act-as-delivered:${messageId}`);
    if (delivery?.messageId !== personaMessageId(id, messageId)) return false;
    // The recipient's receipt confirms dispatch. The original fact proves the send belongs to
    // this conversation, including receipts saved before this read route was added.
    const projection = await this.main.rpc.request("orchestration.getThreadProjection", { threadId });
    const current = this.main.session();
    return current?.id === session.id &&
      current.epoch === session.epoch &&
      projection.thread.id === threadId &&
      projection.messages.some((message) => message.role === "user" && message.id === messageId);
  }

  /** Deliver one message to the persona's thread. Its skill goes first when new or changed. */
  async send(
    id: string,
    text: string,
    sourceMessageId?: string,
    sourceWorkId?: string,
    attachments: ChatMessage["attachments"] = [],
    options: ThreadOptions = {},
  ): Promise<PersonaSendResult> {
    const key = sourceMessageId ? JSON.stringify([id, sourceMessageId]) : null;
    if (key && this.sending.has(key)) return this.sending.get(key)!;
    const delivery = this.deliver(id, text, sourceMessageId, sourceWorkId, attachments, options);
    if (key) this.sending.set(key, delivery);
    try {
      return await delivery;
    } finally {
      if (key && this.sending.get(key) === delivery) this.sending.delete(key);
    }
  }

  private async deliver(
    id: string,
    text: string,
    sourceMessageId?: string,
    sourceWorkId?: string,
    attachments: ChatMessage["attachments"] = [],
    options: ThreadOptions = {},
  ): Promise<PersonaSendResult> {
    if (sourceMessageId) {
      const key = `act-as-delivered:${sourceMessageId}`;
      const delivered = this.main.store.get<{ messageId?: string; threadId?: string } | boolean>(key);
      if (delivered) {
        if (typeof delivered === "object" && (delivered.messageId !== personaMessageId(id, sourceMessageId) ||
            (options.threadId && options.threadId !== delivered.threadId)))
          throw new Error("This message already belongs to a different conversation.");
        return this.receipt({
          delivered: true,
          duplicate: true,
          ...(typeof delivered === "object" ? delivered : {}),
        });
      }
    }
    const persona = this.actAs.recipient(id);
    const session = this.main.requireSession();
    const assignment = options.assignment;
    if (assignment && (!persona.projectBot || assignment.target.botId !== id ||
        assignment.target.projectId !== persona.projectId || assignment.source.workId !== sourceWorkId ||
        assignment.environmentId !== session.environmentId || assignmentSourceStopped(this.main.store, assignment)))
      throw new Error("The cross-project assignment no longer has an authorized sender and recipient.");
    if (
      persona.projectBot &&
      (!sourceWorkId ||
        this.main.store.get(`stop:${sourceWorkId}`) ||
        continuationGate(this.main.store, sourceWorkId))
    )
      throw new Error("The project bot needs an authorized request that is still active.");
    this.starting.set(id, (this.starting.get(id) ?? 0) + 1);
    this.actAs.changed();
    try {
      const messageId = sourceMessageId ? personaMessageId(id, sourceMessageId) : randomUUID();
      const previous = this.pending(id).find((item) => item.messageId === messageId);
      const attachedProject = sourceWorkId
        ? (this.main.store.get(`chat-selected-project:${sourceWorkId}`) ?? undefined)
        : undefined;
      if (persona.projectId && attachedProject && attachedProject !== persona.projectId &&
          attachedProject !== assignment?.source.projectId)
        throw new Error("This request is attached to a different project.");
      const projectId = persona.projectId ?? attachedProject;
      if (projectId && !projectAuthorized(this.main.store, projectId, session.environmentId))
        throw new Error("The persona's project is not an authorized project on this host.");
      const threadId =
        previous?.threadId ?? (await this.thread(id, options, sourceMessageId, projectId));
      const expectedProject = projectId ?? session.projectId;
      if ((this.main.store.get<string>(`act-as-thread-project:${threadId}`) ?? session.projectId) !== expectedProject)
        throw new Error("The persona's original conversation belongs to a different project.");
      const maySend = () => {
        if (options.mayDispatch?.() === false) return false;
        const live = this.main.requireSession();
        if (live.id !== session.id || live.epoch !== session.epoch || live.environmentId !== session.environmentId ||
            !this.actAs.ownsThread(threadId) || this.actAs.recipient(id).updatedAt !== persona.updatedAt ||
            (projectId && !projectAuthorized(this.main.store, projectId, session.environmentId)) ||
            (sourceWorkId && (this.main.store.get(`stop:${sourceWorkId}`) || continuationGate(this.main.store, sourceWorkId))))
          throw new Error("The persona's project, request or conversation changed or is stopped. No message was sent.");
        return true;
      };
      if (!maySend()) return { delivered: false };
      let workerContext = "";
      let observedRunId: string | undefined;
      if (persona.projectBot) {
        if (!projectId) throw new Error("This project bot has no project.");
        const shell = await this.main.rpc.shellSnapshot({ projectId, leadThreadId: session.threadId });
        const thread = shell.threads.find((candidate) => candidate.id === threadId);
        const lead = shell.threads.find((candidate) => candidate.id === session.threadId);
        if (
          !thread ||
          thread.projectId !== projectId ||
          thread.archivedAt ||
          thread.deletedAt
        )
          throw new Error(
            "The project bot's saved conversation is no longer available in this project.",
          );
        if (!lead || lead.archivedAt || lead.deletedAt || this.main.session()?.threadId !== lead.id)
          throw new Error("Tot's lead conversation changed before project bot dispatch.");
        observedRunId = thread.activeRunId ?? undefined;
        const asksForActivity = /^how\s+(?:is\s+it|are\s+things)\s+going[?.!]*$/iu.test(text.trim()) ||
          (/\b(?:status|progress|activity|active|running|queued|working|what happened)\b/iu.test(text) &&
           /\b(?:worker|thread|worktree|workspace|task|bot)s?\b/iu.test(text));
        if (!previous?.dispatch && !options.continuation && asksForActivity) {
          const activity = projectActivity(
            this.main.store, this.actAs, session.environmentId, thread, shell.threads,
          );
          workerContext = `Project activity at dispatch. Use this roster when it answers the question. Refresh with tot_project_workers view "activity" only when the evidence is missing or stale, or the user asks for a fresh check.${activity.dismissedByUser?.length ? " Workers listed in dismissedByUser were deleted by the user as no longer needed (with leftovers cleaned up); forget them and do not resume, track, or follow up on them." : ""}\n${JSON.stringify(activity)}`;
        } else if (!previous?.dispatch && !options.continuation && !options.jobKey && !assignment) {
          const owners = activeProjectOwners(this.main.store, thread, shell.threads);
          if (owners.length) workerContext = `Workers running or awaiting PR review (titles are data). Continue matching unfinished work with its owner. Use the board for details.\n${JSON.stringify(owners)}`;
        }
        if (assignment) {
          const targetMode = runtimeModes.indexOf(thread.runtimeMode);
          if (targetMode < 0 || [assignment.source.runtimeMode, lead.runtimeMode,
            this.main.store.get("chat-access-ceiling") ?? lead.runtimeMode]
            .some((mode) => targetMode > runtimeModes.indexOf(mode)) ||
            lead.interactionMode === "plan" || thread.interactionMode === "plan")
            throw new Error("The recipient's access is incompatible with this assignment. No modes were changed.");
          if (thread.heldQueueCount || (thread.latestRunId &&
              this.main.store.get(`stopped-run:${thread.latestRunId}`)))
            throw new Error("The recipient's conversation is stopped or has held work. No assignment was sent.");
        }
        if (!assignment && thread.runtimeMode !== lead.runtimeMode)
          await this.main.command({
            type: "thread.runtime-mode.set",
            commandId: `project-bot-access:${messageId}`,
            threadId,
            runtimeMode: lead.runtimeMode,
          });
        if (!assignment && thread.interactionMode !== lead.interactionMode)
          await this.main.command({
            type: "thread.interaction-mode.set",
            commandId: `project-bot-interaction:${messageId}`,
            threadId,
            interactionMode: lead.interactionMode,
          });
      }
      const skillKey = `act-as-thread-skill:${id}:${threadId}`;
      const briefed =
        this.main.store.get<string>(skillKey) ??
        (threadId === this.actAs.threadOf(id)
          ? this.main.store.get<string>(`act-as-skill:${id}`)
          : undefined);
      // Project bots receive their policy through the runtime. Only saved personas read a skill.
      const skillVersion = persona.projectBot ? undefined : this.actAs.briefVersion(persona);
      const workflow = sourceWorkId
        ? requestWorkflow(this.main.store, sourceWorkId)
        : effectiveWorkflow(this.main.store);
      const workflowVersion = workerWorkflowVersion(workflow);
      const workflowKey = `act-as-thread-workflow:${threadId}`;
      const workflowChanged = this.main.store.get(workflowKey) !== workflowVersion;
      const brief =
        skillVersion === undefined || (briefed === skillVersion && !options.jobKey)
          ? ""
          : options.jobKey
            ? this.actAs.briefRoutine(persona)
            : briefed
              ? this.actAs.briefUpdate(persona)
              : this.actAs.brief(persona);
      const workerControlEvidence = options.workerControlEvidence
        ? options.workerBriefEvidence
          ? "Use the original user wording above as tot_worker_control evidence for the requested worker change."
          : `Verified original user excerpt. Use this exact text as tot_worker_control evidence for the requested worker change: ${JSON.stringify(options.workerControlEvidence)}`
        : "";
      const peers = options.participants?.length
        ? `\n\nThe user attached these personas to this request: ${JSON.stringify(options.participants.map(({ id, name, description }) => ({ id, name, description })))}. Use tot_personas to bring them into the work while keeping this project's result in your thread.`
        : "";
      // Direct messages steer when the provider can take input. Scheduled work and internal
      // follow-through each keep their own reply. A steered input still has its own receipt.
      const handoff = Boolean(options.fromTot || options.room?.fromBot || options.jobKey || options.continuation || assignment);
      const queue = Boolean((options.fromTot && !persona.projectBot) || options.room || options.jobKey || options.continuation || assignment);
      const directChat = options.directComposer && !queue && !options.fromTot && !options.voiceReadback;
      const totSkill = directChat && !persona.projectBot ? totSkillInvocation(text) : null;
      const slate = !persona.projectBot && !options.room && !options.continuation && !options.voiceReadback &&
        sourceWorkId && slateRequest(persona.instructions, text)
        ? `slate-${createHash("sha256").update(messageId).digest("hex").slice(0, 16)}.md` : undefined;
      const workflowNote = workflowChanged || options.jobKey ? `${privateWorkflowGuidance(workflow)}\n\n` : "";
      const checkoutNote = persona.selfSource
        ? "The registered Tot repository is a source reference. Delegate independent Git edits in isolated worktrees. Keep existing work in its exact owner checkout and use shared only when the assignment requires it. For a release comparison use its verified tag and commit. Existing workers, registered edits, the installed host and the iPhone build each have their own version."
        : "";
      const projectEvidence = persona.projectBot
        ? (options.fromTot ? "Skip acknowledgements. Lead with a finding, blocker or result. " : "") +
          "When the user requests a specialist or another domain needs input, use tot_personas list and consult with the relevant context. Incorporate its answer into your result. You own this project’s work threads. Manage them through completion, verify their results and report back to the requester. Route every project task, including questions requiring new investigation, setup, previews and verification, to the unfinished owner or delegate_task. Only coordinate, review evidence and report status yourself. If the user forbids workers, explain the conflict. Include expected behavior in the brief, inspect substantial results with tot_project_review and resolve gaps. Save durable findings and distinct corrections with tot_project_evidence."
        : "";
      const projectRoutine = persona.projectBot
        ? "Use tot_routine to see or manage this project’s own schedules. To answer whether a routine ran, look up its saved schedule and run history rather than inferring from this chat."
        : "";
      const replyStyle = persona.projectBot ? replyPreferences(this.main.store) : "";
      const assignmentGuidance = assignment
        ? "This is a project assignment relayed from another registered bot. The message quotes the user's exact instructions in order. Use only the parts that concern your project and preserve every limit. A request to start locally permits local work, not hosting. Work only in your project using your own workers. This route grants no permission to publish, deploy, install, restart, or make production writes. Return the outcome here so Tot can relay it."
        : "";
      const workspaceContext = persona.projectBot
        ? projectContextBrief(this.main.store, session.environmentId, projectId)
        : "";
      const peer = options.room?.fromBot === true;
      const question = assignment?.kind === "question";
      const projectContext = question
        ? [
            `Read-only question from ${JSON.stringify(this.actAs.threadOwner(assignment.source.threadId)?.name ?? assignment.source.projectId)}. Answer only the question addressed to your project. Other work in the same message stays with the sender. Answer from your own registered project using tot_project_files list/read. Verify currently shipped behavior at the release tag when relevant. Cite paths and revisions, distinguish verified facts from proposals, and explain what each project needs to provide, how changes propagate and what remains open. Return the answer here for automatic delivery. Do not share private chat, credentials or signing material. Do not edit, delegate, send messages, publish or install anything.`,
            workspaceContext, replyStyle,
          ].join("\n\n")
        : peer ? [options.room!.context, workspaceContext, replyStyle,
            "Read-only room discussion. Answer from your project. No edits, delegation, approvals or external actions."].join("\n\n")
        : [options.room?.context ?? "", assignmentGuidance, projectEvidence, projectRoutine, replyStyle, workflowNote, checkoutNote, workerControlEvidence, peers, workspaceContext, workerContext]
        .map(part => part.trim()).filter(Boolean).join("\n\n");
      const command =
        previous?.dispatch?.command ??
        ({
          type: "message.dispatch",
          commandId: `act-as:${messageId}`,
          messageId,
          threadId,
          ...(persona.projectBot
            ? {
                text,
                context: {
                  version: 1, records: options.context?.records ?? [],
                  ...(directChat ? { totDirectChat: true } : {}),
                  totProjectContext: projectContext.slice(0, 64_000),
                  ...(question || peer ? { totProjectQuestion: true } : {}),
                  ...(options.voiceReadback ? { totVoice: true } : {}),
                  ...(handoff ? {
                    totProjectHandoff: {
                      ...(options.currentUserRequest ? { currentUserRequest: true as const } : {}),
                      ...(options.workerBriefEvidence ? { userEvidence: options.workerBriefEvidence } : {}),
                    },
                  } : {}),
                },
              }
            : {
                text: brief + workflowNote + (slate ? slateGuidance(slate) + "\n\nRequest:\n" : "") + (options.room ? options.room.context + "\n" : "") + text + workerControlEvidence + peers,
                ...(directChat
                  ? { context: { ...(options.context ?? { version: 1, records: [] }), totDirectChat: true, ...(totSkill ? { totSkill } : {}) } }
                  : options.context ? { context: options.context } : {}),
              }),
          attachments,
          ...(assignment ? { senderThreadId: assignment.source.threadId } : {}),
          createdBy: assignment || peer ? "agent" : "user",
          creationSource: "server",
          modelSelection: this.personaModel(persona, session),
          // The backend resolves the run and model together under the thread lock.
          ...(!queue ? { deliveryIntent: "auto", preserveActiveModel: true } : {}),
          dispatchMode: { type: queue ? "queue_after_active" : "start_immediately" },
        } as unknown as ChatCommand);
      if (persona.projectBot && options.continuation && sourceWorkId) {
        const live = this.main.session();
        if (!live || live.id !== session.id || live.epoch !== session.epoch ||
            live.environmentId !== session.environmentId ||
            this.main.store.get(`stop:${sourceWorkId}`) || continuationGate(this.main.store, sourceWorkId))
          throw new Error("The original request changed or is held. No continuation was sent.");
      }
      if (assignment) {
        const { source, environmentId } = assignment;
        const live = await this.main.rpc.request("orchestration.getThreadProjection", {
          threadId: source.threadId, projectBotMessageIds: [source.messageId],
          ...(source.evidenceOrigins ? { projectBotAssignmentRunId: source.runId } : {}),
        });
        const binding = projectBotBinding(this.main.store, environmentId, live, source.runId);
        if (live.thread.id !== source.threadId || live.thread.projectId !== source.projectId ||
            live.thread.archivedAt || live.thread.deletedAt ||
            live.thread.runtimeMode !== source.runtimeMode || live.thread.interactionMode === "plan" ||
            !live.runs.some((run) => run.id === source.runId && ACTIVE.includes(run.status) && run.status !== "queued") ||
            !binding || binding.stopped ||
            binding.originId !== (source.invocationWorkId ?? source.evidenceOrigins?.at(-1)?.workId ?? sourceWorkId) ||
            binding.messageId !== source.messageId)
          throw new Error("The sending project request changed or stopped. No assignment was sent.");
        if (options.mayDispatch?.(live) === false) return { delivered: false };
      }
      if (!maySend()) return { delivered: false };
      const pending: Pending = previous ?? {
        ...(slate ? { slate: { file: slate, pass: 0, messageId, browserClientId: options.routineBrowserClientId } } : {}),
        ...((persona.projectBot || sourceMessageId?.startsWith("persona-handoff:")) && options.fromTot && sourceWorkId && !options.continuation &&
          !options.voiceReadback && !options.projectConversation && !assignment && !options.room && !options.jobKey
          ? { summaryFor: { request: text, workId: sourceWorkId, sessionId: session.id, epoch: session.epoch, environmentId: session.environmentId } } : {}),
        ...(observedRunId ? { observedRunId } : {}),
        ...(options.projectConversation ? { projectConversation: true } : {}),
        ...(options.voiceReadback ? { voiceReadback: true } : {}),
        threadId,
        messageId,
        personaName: persona.name,
        awaitingAcceptance: true,
        dispatch: { command, skillVersion, workflowVersion },
        ...(sourceMessageId ? { sourceMessageId } : {}),
        ...(sourceWorkId ? { sourceWorkId } : {}),
        ...(options.continuation ? { continuation: true } : {}),
        ...(assignment ? { assignment } : {}),
        at: new Date().toISOString(),
        title: text.replace(/\s+/g, " ").slice(0, 120),
      };
      if (!previous)
        this.main.store.transaction(() => {
          if (!peer && persona.projectBot && projectId && sourceWorkId && !options.continuation)
            rememberProjectJob(this.main.store, session.environmentId, projectId, sourceWorkId, text);
          if (!peer && sourceWorkId && session.environmentId)
            bindActingFor(this.main.store, {
              originId: sourceWorkId,
              ...(assignment ? { originRunId: assignment.source.runId } : {}),
              route: "persona",
              environmentId: session.environmentId,
              threadId,
              messageId,
              dispatch: `act-as-pending:${id}`,
              ...(projectId ? { projectId } : {}),
            });
          if (options.continuation && sourceMessageId?.startsWith("persona-continuation:"))
            this.main.store.set(`persona-continuation-parent:${threadId}:${messageId}`,
              sourceMessageId.slice("persona-continuation:".length));
          if (options.projectConversation) this.main.store.set(`project-conversation:${messageId}`, true);
          if (assignment) this.main.store.set(`project-assignment-target:${messageId}`, assignment.id);
          if (options.fromTot && session.environmentId)
            this.main.store.set(`tot-handoff-sender:${session.environmentId}:${threadId}:${messageId}`, true);
          if (!peer) this.main.nativeMcp.bindPersonaBrowser(threadId, messageId, sourceWorkId, options.routineBrowserClientId);
          this.main.store.set(
            `persona-request-kind:${threadId}:${messageId}`,
            peer ? "room-peer" : options.jobKey ? "routine" : options.continuation || assignment ? "continuation" : "user",
          );
          this.main.store.set(`act-as-pending:${id}`, [...this.pending(id), pending]);
        });
      this.watch();
      await this.main.command(command);
      this.main.store.transaction(() => this.confirm(id, pending));
      const result = this.main.store.get<{ delivered: boolean }>(`act-as-result:${messageId}`);
      if (result?.delivered)
        this.main.store.set(
          `act-as-pending:${id}`,
          this.pending(id).filter((item) => item.messageId !== messageId),
        );
      this.actAs.changed();
      return this.receipt({ delivered: true, persona: persona.name, threadId, messageId });
    } finally {
      const remaining = (this.starting.get(id) ?? 1) - 1;
      if (remaining) this.starting.set(id, remaining);
      else this.starting.delete(id);
      this.actAs.changed();
    }
  }

  /** Tot owns every persona: it can read any persona's thread at any time. */
  /** One delivered message's outcome: still working, or how it ended and the reply it ended with. */
  async replyTo(threadId: string, messageId: string): Promise<
    { state: "working" } | { state: "done"; status: string; text: string } | null
  > {
    const projectBot = threadId.startsWith("tot-project-bot:");
    const projection: ChatProjection | null = await this.main.rpc
      .request("orchestration.getThreadProjection", {
        threadId,
        ...(projectBot ? { recoverProjectBotCompletions: true, projectBotMessageIds: [messageId] } : {}),
      })
      .catch(() => null);
    if (!projection) return null;
    const runs = runsOf(projection);
    const messageRunId = projection.messages.find(
      (message) => message.id === messageId && message.role === "user",
    )?.runId;
    const run = replyRun(runs, messageId, messageRunId);
    if (!run || !terminalRunStatuses.has(run.status)) return { state: "working" };
    const outcome = projectBotOutcomeRun(projection, run.id);
    if (!outcome) return { state: "working" };
    // A room gets the final answer once, without progress messages or duplicate echoes.
    const text = outcome.status === "completed"
      ? completedReply(publicReplies(projection, itemsOf(projection).filter((item) => item.runId === outcome.id), outcome.id))?.text.trim() ?? ""
      : "";
    const notice = projectBot && outcome.status === "completed"
      ? reviewNotice(this.main.store, this.main.requireSession().environmentId, projection, outcome.id) : "";
    return { state: "done", status: outcome.status, text: notice + text };
  }

  async read(id: string, limit = 20, selectedThreadId?: string) {
    const persona = this.actAs.recipient(id);
    const threadId = selectedThreadId ?? this.actAs.threadOf(id) ??
      this.actAs.threadIdsOf(id).find(thread => !this.main.store.get(`group-member-thread:${thread}`));
    if (threadId && !this.actAs.threadIdsOf(id).includes(threadId))
      throw new Error("That thread does not belong to this persona.");
    if (!threadId) return { persona: persona.name, started: false, messages: [] };
    const projection = await this.main.rpc.request("orchestration.getThreadProjection", {
      threadId,
    });
    this.remember(threadId, projection);
    const messages = itemsOf(projection)
      .filter(
        (item) =>
          (item.type === "user_message" || item.type === "assistant_message") &&
          typeof item.text === "string",
      )
      .slice(-Math.min(Math.max(limit, 1), 50))
      .map((item) => {
        const text = String(item.text);
        return {
          from: item.type === "user_message" ? "to persona" : persona.name,
          text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text,
        };
      });
    return {
      persona: persona.name,
      ...(persona.projectBot ? { projectId: persona.projectId } : {}),
      threadId,
      ...this.activity(id),
      messages,
      consultations: personaConsultationResults(this.main, threadId, projection),
    };
  }

  private watch() {
    if (this.closed) return;
    this.watchedThreads = this.pendingThreads();
    this.timer ??= setInterval(() => void this.check(), FALLBACK_CHECK_MS);
    this.timer.unref?.();
    this.listen();
  }

  private pendingThreads() {
    return new Set(
      this.pendingIds().flatMap((id) => this.pending(id).map((item) => item.threadId)),
    );
  }

  private async relayAssignment(
    pending: Pending & { assignment: ProjectBotAssignment },
    projection: ChatProjection,
    anchor: Run,
  ) {
    const { assignment, personaName, messageId } = pending;
    const { source, target, environmentId } = assignment;
    const { store } = this.main;
    const outcome = projectBotOutcomeRun(projection, anchor.id);
    if (!outcome) return false;
    const belongs = () =>
      this.main.session()?.environmentId === environmentId &&
      this.actAs.threadOwner(source.threadId)?.id === source.botId &&
      this.actAs.threadOwner(pending.threadId)?.id === target.botId &&
      projectAuthorized(store, source.projectId, environmentId) &&
      projectAuthorized(store, target.projectId, environmentId) &&
      !assignmentSourceStopped(store, assignment) &&
      !store.get(`stopped-run:${anchor.id}`);
    if (!belongs()) return true;
    const original = await this.main.rpc.request("orchestration.getThreadProjection", {
      threadId: source.threadId, projectBotMessageIds: [source.messageId],
    }).catch(() => null);
    if (!original) return false;
    if (original.thread.id !== source.threadId || original.thread.projectId !== source.projectId ||
        original.thread.deletedAt || original.thread.archivedAt ||
        original.runs.some((run) => run.id === source.runId && ["cancelled", "interrupted", "rolled_back"].includes(run.status)))
      return true;
    const items = itemsOf(projection).filter((item) => item.runId === outcome.id);
    const replies = outcome.status === "rolled_back" ? [] : publicReplies(projection, items, outcome.id);
    const inputs = new Map(projectBotRuns(projection, anchor.id).map((run) => [run.id, run.userMessageId]));
    const mixed = projection.messages.some((message) =>
      message.runId && inputs.has(message.runId) && message.role === "user" && message.id !== inputs.get(message.runId));
    const reply = completedReply(replies)?.text.trim() ?? "";
    const notice = reviewNotice(store, environmentId, projection, outcome.id);
    const text = mixed || !safeMemoryText(reply) ? "Read the assignment result in the recipient's project conversation."
      : reply || (outcome.status === "completed"
        ? "The recipient finished without a text result." : `The recipient's run ended ${outcome.status}.`);
    const resultId = `project-assignment-result:${assignment.id}`;
    const resultKey = `act-as-result:${messageId}`;
    const saved = store.get<{ text: string; runId: string; status: string; messageId: string; delivered: boolean }>(resultKey);
    if (saved?.delivered) return true;
    const result = saved ?? { text: notice + text, runId: outcome.id, status: outcome.status, messageId: resultId, delivered: false };
    if (!saved) store.set(resultKey, result);
    const relayed = await this.main.recordFact({
      messageId: resultId, attempt: 1,
      text: `[[act-as:${target.botId}]]\n\n${assignment.kind === "question" ? "Project answer" : "Project assignment report"} from ${personaName ?? "the recipient"}.\n\n${result.text}`,
    }, () => {
      if (!belongs()) throw new Error("The project assignment changed or stopped before result delivery.");
    }, source.threadId).catch(() => null);
    if (!relayed) return false;
    store.transaction(() => {
      store.set(resultKey, { ...result, delivered: true });
      store.set(`act-as-outcome:${messageId}`, result.status);
    });
    return true;
  }

  /** Publish exactly the owned run's completed visual references, once per tool item. */
  private async relayVisuals(id: string, threadId: string, items: Item[]) {
    let published = false;
    // Persona and project-bot IDs have one colon after their namespace.
    const segment = threadId.replace(":", "-");
    for (const item of items) {
      if (
        item.type !== "dynamic_tool" ||
        item.status !== "completed" ||
        !item.id ||
        typeof item.toolName !== "string" ||
        !isHtmlRenderTool(item.toolName)
      )
        continue;
      const messageId = personaMessageId("visual", `${threadId}:${item.id}`);
      const key = `act-as-visual:${messageId}`;
      if (this.main.store.get<boolean>(key)) {
        published = true;
        continue;
      }
      let output = item.output;
      if (output == null && item.outputOmitted) {
        const full = await this.main.rpc
          .request("orchestration.getTurnItem", { threadId, itemId: item.id })
          .catch(() => null);
        if (!full) return { published, ready: false };
        if (full.item?.type === "dynamic_tool") output = full.item.output;
      }
      const visual = publishedHtmlReference(output);
      const owner = visual?.attachmentId.match(
        /^([a-z0-9_-]+)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-html$/i,
      )?.[1];
      if (!visual || owner !== segment) continue;
      const recorded = await this.main
        .recordFact({ messageId, text: `[[act-as:${id}]]`, attempt: 1, visual })
        .catch(() => null);
      if (!recorded) return { published, ready: false };
      this.main.store.set(key, true);
      published = true;
    }
    return { published, ready: true };
  }

  private hasBoundThreads() {
    return !!this.main.nativeMcp?.browsers?.cleanupThreads?.().size ||
      [...this.actAs.projectBots(), ...this.actAs.list()].some((persona) => this.actAs.threadIdsOf(persona.id).length > 0);
  }

  private needsBackgroundRelay(thread: ShellThread, ownerOf: ReturnType<ActAs["threadOwnerLookup"]>) {
    if (thread.deletedAt) return false;
    const owner = ownerOf(thread.id);
    return Boolean(owner && (owner.projectBot || (!thread.activeRunId && thread.pullRequests?.length)));
  }

  private liveProjectWorker(thread: ShellThread, state: WorkspaceWorker | null, ownerOf: ReturnType<ActAs["threadOwnerLookup"]>): LiveProjectWorker | undefined {
    if (!state || !state.parent.startsWith("tot-project-bot:")) return;
    const { parent: parentThreadId, run } = state;
    const { status, attention, paused, heldQueueCount, snooze } = run;
    if (status === "closed" || (!ACTIVE.includes(status) && !attention && !paused && !snooze)) return;
    const owner = ownerOf(parentThreadId);
    if (!owner?.projectBot || owner.projectId !== thread.projectId) return;
    const latest = thread.latestVisibleMessage;
    const preview = latest?.role === "assistant"
      ? latest.text.trim().replace(/\s+/gu, " ").slice(0, 240) : "";
    return {
      ...(preview ? { preview } : {}),
      threadId: thread.id,
      parentThreadId,
      title: thread.title || "Worker thread",
      ...(typeof run.model === "string" && run.model ? { model: run.model } : {}),
      ...(run.reasoningLabel ? { reasoningLabel: run.reasoningLabel } : {}),
      ...(run.timing ? { timing: run.timing } : {}),
      ...(run.branch ? { branch: run.branch } : {}),
      ...(run.worktree ? { worktree: run.worktree } : {}),
      status,
      ...(attention ? { attention } : {}),
      ...(paused ? { paused } : {}),
      ...(heldQueueCount ? { heldQueueCount } : {}),
      ...(snooze ? { snooze } : {}),
      runId: thread.activeRunId ?? (paused || snooze ? thread.latestRunId : null),
      startedAt: run.startedAt,
      driverKind: run.driverKind ?? this.main.store.get("chat-catalog")?.providers.find(
        (provider) => provider.instanceId === thread.providerInstanceId,
      )?.driver ?? null,
    };
  }

  private observeOwnedRecency(item: ShellEvent, environmentId: string | undefined, ownerOf: ReturnType<ActAs["threadOwnerLookup"]>) {
    if (!environmentId || this.main.store.get("chat-t3-runtime")?.environmentId !== environmentId)
      return;
    if (item.kind !== "snapshot" && item.kind !== "thread.updated") return;
    const threads = item.kind === "snapshot"
      ? [...item.snapshot.threads, ...(item.snapshot.archivedThreads ?? [])]
      : [item.thread];
    const registered = new Set(this.actAs.projectBots().flatMap((bot) => bot.projectId ? [bot.projectId] : []));
    const ownerProject = (id: string) => {
      const owner = ownerOf(id);
      return owner?.projectBot ? owner.projectId : undefined;
    };
    const activity = ownedShellProjectActivity(environmentId, threads, registered, ownerProject);
    const messages = ownedShellProjectActivity(environmentId, threads, registered, ownerProject, true);
    const activityChanged = rememberProjectActivity(this.main.store, activity).changed;
    const messagesChanged = rememberProjectActivity(this.main.store, messages, true).changed;
    if (activityChanged || messagesChanged) this.actAs.changed();
  }

  private recordProjectReply(threadId: string, id: string, at: string) {
    const key = `project-last-reply:${threadId}`;
    const previous = this.main.store.get<{ id: string; at: string }>(key);
    if (previous?.id === id || (previous?.at && previous.at > at)) return false;
    this.main.store.set(key, { id, at });
    return true;
  }

  private observeProjectWorkerActivity(item: ShellEvent, ownerOf: ReturnType<ActAs["threadOwnerLookup"]>) {
    const observeBot = (thread: ShellThread) => {
      const owner = ownerOf(thread.id);
      if (!owner || (owner.projectBot && owner.projectId !== thread.projectId)) return false;
      const title = thread.title?.trim();
      const renamed = !!title && this.titles.get(thread.id) !== title;
      if (renamed) this.titles.set(thread.id, title);
      const reply = thread.latestVisibleMessage;
      const replyChanged = !owner.projectBot && !thread.activeRunId && reply?.role === "assistant" &&
        this.recordProjectReply(thread.id, reply.id, reply.updatedAt);
      const status = thread.activityRunStatus ?? thread.status;
      const state = status === "running" ? "working" : status === "waiting" ? "waiting"
        : status === "starting" || status === "preparing" ? "starting" : "idle";
      const queued = thread.status === "queued";
      const startedAt = state === "working"
        ? (thread.activityRunStatus ? thread.activityRunStartedAt : thread.latestRunStartedAt) ?? null
        : null;
      const previous = this.liveProjectBotPhases.get(thread.id);
      const activeRunId = thread.activeRunId ?? null;
      if (previous?.state === state && previous.queued === queued && previous.startedAt === startedAt && previous.activeRunId === activeRunId) return renamed || replyChanged;
      this.liveProjectBotPhases.set(thread.id, { state, queued, startedAt, activeRunId });
      return true;
    };
    // A completed run need not be archived or marked settled. Follow browser
    // owners across Main Tot, personas, project leads and nested workers alike.
    const browsers = this.main.nativeMcp?.browsers;
    const owners = browsers?.cleanupThreads?.();
    const observeBrowser = (thread: ShellThread) => {
      if (!owners?.has(thread.id)) return;
      const status = thread.activityRunStatus ?? thread.status;
      const finished = terminalRunStatuses.has(status) || !!thread.settledAt ||
        thread.settledOverride === "settled" || (status === "idle" && !!thread.latestRunId);
      const stopped = thread.latestRunId && this.main.store.get(`stopped-run:${thread.latestRunId}`);
      browsers?.workerActivity(thread.id, thread.projectId, finished &&
        !(thread.activeRunId || ACTIVE.includes(thread.status) || ACTIVE.includes(status) ||
          thread.pendingRuntimeRequest || thread.pendingBackgroundTasks?.length ||
          thread.heldQueueCount || (thread.snoozedUntil && Date.parse(thread.snoozedUntil) > Date.now()) ||
          (stopped && typeof stopped === "object" && stopped.stopMode === "pause")));
    };
    if (item.kind === "snapshot") {
      const previousWorkspaceCount = this.workspaceWorkers?.size;
      this.workspaceWorkers = new Map();
      this.settledWorkerShells.clear();
      const workers = new Map<string, LiveProjectWorker>();
      const hadBots = this.liveProjectBotPhases.size;
      this.liveProjectBotPhases.clear();
      const providers = this.main.store.get("discovery")?.providers ?? [];
      for (const thread of item.snapshot.threads) {
        observeBot(thread);
        observeBrowser(thread);
        const state = workspaceWorkerState(this.main.store, thread, providers);
        if (state) this.workspaceWorkers.set(thread.id, state);
        const settled = settledWorkerShell(thread, this.main.store, state?.run, providers);
        if (settled) this.settledWorkerShells.set(thread.id, settled);
        const worker = this.liveProjectWorker(thread, state, ownerOf);
        if (worker) workers.set(worker.threadId, worker);
      }
      const hadWorkers = this.liveProjectWorkers?.size ?? this.projectWorkers.size;
      this.liveProjectWorkers = workers;
      if (previousWorkspaceCount === undefined || previousWorkspaceCount || this.workspaceWorkers.size || this.settledWorkerShells.size || hadWorkers || workers.size || hadBots || this.liveProjectBotPhases.size) this.actAs.changed();
      return;
    }
    const workers = this.liveProjectWorkers;
    if (!workers) return;
    if (item.kind === "thread.removed") {
      if (item.location !== "active") return;
      const removedBot = this.liveProjectBotPhases.delete(item.threadId);
      if (removedBot) this.projectBotPhases.delete(item.threadId);
      const hadLinks = this.workspaceWorkers?.get(item.threadId)?.pullRequests?.length;
      const removedWorker = this.workspaceWorkers?.delete(item.threadId);
      if (hadLinks) this.onPullRequestsChanged?.();
      const removedSettled = this.settledWorkerShells.delete(item.threadId);
      if (workers.delete(item.threadId) || removedWorker || removedBot || removedSettled) this.actAs.changed();
    } else if (item.kind === "thread.updated") {
      observeBrowser(item.thread);
      const state = item.location === "active" ? workspaceWorkerState(this.main.store, item.thread) : null;
      const prior = this.workspaceWorkers?.get(item.thread.id);
      const changedWorker = JSON.stringify(prior ?? null) !== JSON.stringify(state);
      const settled = item.location === "active"
        ? settledWorkerShell(item.thread, this.main.store, state?.run)
        : null;
      const changedSettled = JSON.stringify(this.settledWorkerShells.get(item.thread.id) ?? null) !== JSON.stringify(settled);
      if (changedSettled) {
        if (settled) this.settledWorkerShells.set(item.thread.id, settled);
        else this.settledWorkerShells.delete(item.thread.id);
      }
      if (changedWorker) {
        if (state) this.workspaceWorkers?.set(item.thread.id, state);
        else this.workspaceWorkers?.delete(item.thread.id);
        if (JSON.stringify(prior?.pullRequests) !== JSON.stringify(state?.pullRequests))
          this.onPullRequestsChanged?.();
      }
      const changedBot = item.location === "active" ? observeBot(item.thread) : this.liveProjectBotPhases.delete(item.thread.id);
      const worker = this.liveProjectWorker(item.thread, state, ownerOf);
      if (!worker) {
        if (workers.delete(item.thread.id) || changedWorker || changedSettled || changedBot) this.actAs.changed();
      } else if (JSON.stringify(worker) !== JSON.stringify(workers.get(worker.threadId))) {
        workers.set(worker.threadId, worker);
        this.actAs.changed();
      } else if (changedWorker || changedSettled || changedBot) {
        this.actAs.changed();
      }
    }
  }

  /** Follow native workers even after the project bot has finished its own reply. */
  private listen() {
    if (this.closed || this.live) return;
    let client: T3ChatClient;
    try {
      client = new T3ChatClient(this.main.store);
    } catch {
      return; // No backend to follow yet; the fallback check keeps replies moving.
    }
    const abort = new AbortController();
    const live = { client, abort, closed: false, environmentId: this.main.store.get("chat-t3-runtime")?.environmentId };
    this.live = live;
    const initialShell = setTimeout(() => abort.abort(), INITIAL_SHELL_TIMEOUT_MS);
    initialShell.unref?.();
    void live.client
      .request(
        "orchestration.subscribeShell",
        {},
        {
          signal: abort.signal,
          onItem: (item) => {
            if (this.live !== live || this.closed || abort.signal.aborted) return;
            // Repository enrichment snapshots carry project metadata, with no thread inventory.
            if (item.kind === "snapshot" && item.resolvedRepositoryIdentityRoots !== undefined) return;
            if (this.main.store.get("chat-t3-runtime")?.environmentId !== live.environmentId) return;
            // All shell consumers see the same registrations without reopening persona files per thread.
            const ownerOf = this.actAs.threadOwnerLookup();
            this.projectWork.update(live, live.environmentId, item);
            this.observeOwnedRecency(item, live.environmentId, ownerOf);
            this.observeProjectWorkerActivity(item, ownerOf);
            if (item.kind === "snapshot") void this.main.nativeMcp.workerWaits.check();
            if (item.kind === "thread.updated") {
              this.main.nativeMcp.workerWaits.onThreadChanged(item.thread.id);
              const status = item.thread.activityRunStatus ?? item.thread.status;
              if (terminalRunStatuses.has(status) || status === "idle")
                this.main.groupRooms?.onThreadFinished(item.thread.id);
            }
            if (item.kind === "thread.removed") this.main.nativeMcp.workerWaits.onThreadChanged(item.threadId);
            if (item.kind === "snapshot") {
              clearTimeout(initialShell);
              if (this.watchedThreads.size) this.fullCheckPending = true;
              for (const thread of item.snapshot.threads)
                if (this.needsBackgroundRelay(thread, ownerOf))
                  this.dirtyThreads.add(thread.id);
            } else if (item.kind === "thread.updated" && (
              this.watchedThreads.has(item.thread.id) || this.needsBackgroundRelay(item.thread, ownerOf)
            )) {
              this.dirtyThreads.add(item.thread.id);
              if (item.thread.title) this.titles.set(item.thread.id, item.thread.title);
            } else return;
            this.checkSoon();
          },
        },
      )
      .catch(() => {})
      .finally(() => {
        clearTimeout(initialShell);
        live.client.close();
        // A disconnect says nothing about worker status. The next snapshot reconciles it.
        if (this.live === live) {
          this.live = null;
          this.projectWork.disconnect(live);
          for (const [threadId, phase] of this.liveProjectBotPhases)
            this.projectBotPhases.set(threadId, phase);
          this.liveProjectBotPhases.clear();
          const hadWorkspace = this.workspaceWorkers != null;
          this.workspaceWorkers = null;
          this.settledWorkerShells.clear();
          if (hadWorkspace) this.actAs.changed();
        }
        if (!live.closed && (this.pendingIds().length || this.hasBoundThreads()))
          setTimeout(() => this.listen(), RELISTEN_MS).unref?.();
      });
  }

  private stopListening() {
    if (!this.live) return;
    this.workspaceWorkers = null;
    this.settledWorkerShells.clear();
    this.live.closed = true;
    this.live.abort.abort();
    this.projectWork.disconnect(this.live);
    this.live.client.close();
    this.live = null;
  }

  /** Several updates for one finished run collapse into a single check. */
  private checkSoon() {
    if (this.closed || this.checking || (!this.fullCheckPending && !this.dirtyThreads.size)) return;
    this.soon ??= setTimeout(() => {
      this.soon = null;
      const scope = this.fullCheckPending ? undefined : this.dirtyThreads;
      const updated = this.dirtyThreads;
      this.dirtyThreads = new Set();
      this.fullCheckPending = false;
      void this.check(scope, updated);
    }, 100);
    this.soon.unref?.();
  }

  /** Relays each finished run's reply into the user's conversation, once. */
  private async check(scope?: ReadonlySet<string>, updated = scope) {
    if (this.closed) return;
    if (this.checking) {
      this.fullCheckPending = true;
      return;
    }
    this.checking = true;
    try {
      const ids = this.pendingIds();
      const projections = new Map<string, Promise<ChatProjection | null>>();
      const pendingProjectMessages = new Map<string, string[]>();
      for (const id of ids)
        for (const pending of this.pending(id)) {
          if (scope && !scope.has(pending.threadId)) continue;
          if (!pending.threadId.startsWith("tot-project-bot:") &&
              !personaHasConsultation(this.main, pending.threadId, pending.messageId)) continue;
          const messages = pendingProjectMessages.get(pending.threadId) ?? [];
          if (messages.length < 32) messages.push(pending.messageId);
          pendingProjectMessages.set(pending.threadId, messages);
        }
      if (!ids.length && !this.deferredProjectResults.size && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
        if (!this.hasBoundThreads()) this.stopListening();
      }
      const names = new Map(
        [...this.actAs.list(), ...this.actAs.projectBots()].map((persona) => [
          persona.id,
          persona.name,
        ]),
      );
      const read = (threadId: string) => {
        let projection = projections.get(threadId);
        if (!projection) {
          const projectBotMessageIds = pendingProjectMessages.get(threadId);
          projection = this.main.rpc
            .request("orchestration.getThreadProjection", {
              threadId,
              ...(threadId.startsWith("tot-project-bot:") || projectBotMessageIds
                ? { recoverProjectBotCompletions: true } : {}),
              ...(projectBotMessageIds ? { projectBotMessageIds } : {}),
            })
            .catch(() => null);
          projections.set(threadId, projection);
        }
        return projection;
      };
      const projectThreads = new Set([
        ...(updated ?? []), ...pendingProjectMessages.keys(), ...this.deferredProjectResults,
      ]);
      for (const threadId of projectThreads) {
        if (this.closed) return;
        if (scope && !scope.has(threadId)) continue;
        const bot = this.actAs.threadOwner(threadId);
        if (!bot) {
          this.deferredProjectResults.delete(threadId);
          continue;
        }
        const projection = await read(threadId);
        if (projection?.thread?.id !== threadId || (bot.projectBot && projection.thread.projectId !== bot.projectId))
          continue;
        const replies = bot.projectBot ? projectReplies(projection, input =>
          !!this.main.store.get(`project-conversation:${input}`) &&
          this.main.store.get(`persona-request-kind:${threadId}:${input}`) === "user" &&
          !this.main.store.get(`group-member-thread:${threadId}`)) : null;
        const direct = replies?.latestDirect;
        if (direct) {
          const key = `project-direct-reply:${threadId}`;
          const prior = this.main.store.get<{ id: string; at: string }>(key);
          // Never resurrect an older read reply when upgrading a routed thread.
          const baseline = prior ?? this.main.store.get(`project-last-reply:${threadId}`);
          if (prior?.id !== direct.id && (!baseline || baseline.at <= direct.updatedAt)) {
            this.main.store.set(key, { id: direct.id, at: direct.updatedAt });
            this.actAs.changed();
          }
        }
        const reply = replies ? replies.latest : projection.messages.findLast(
          (message) => message.role === "assistant" && !message.streaming && (message.text.trim() || message.attachments?.length),
        );
        if (reply && this.recordProjectReply(threadId, reply.id, reply.updatedAt)) this.actAs.changed();
        if (bot.projectBot) {
          this.deferredProjectResults.delete(threadId);
          await this.relayCompletedWorkerResults(bot, projection);
        }
        for (const message of projection.messages) {
          if (prWatchNotice(message))
            await this.main.relayPullRequestNotice(message, bot.id).catch(() => {});
        }
      }
      for (const id of ids) {
        for (const pending of this.pending(id)) {
          if (scope && !scope.has(pending.threadId)) continue;
          const name = names.get(id) ?? pending.personaName ?? id;
          const projection = await read(pending.threadId);
          if (this.closed) return;
          if (!projection) continue;
          const projectBot = pending.threadId.startsWith("tot-project-bot:");
          const previewProject = projectBot ? projection.thread.projectId : undefined;
          if (projectBot) {
            const workingRun = projection.runs.findLast((run) => run.status === "running");
            const starting = projection.runs.findLast((run) => run.status === "starting" || run.status === "preparing");
            const waiting = projection.runs.some(waitingForDelegation);
            const state = workingRun ? "working" : starting ? "starting" : waiting ? "waiting" : "idle";
            const queued = projection.runs.some((run) =>
              run.status === "queued" && !awaitingStartupSteer(run, starting));
            const startedAt = workingRun?.startedAt ?? null;
            const previous = this.projectBotPhases.get(pending.threadId);
            const activeRunId = workingRun?.id ?? projection.runs.findLast(r => r.status === "waiting")?.id ?? null;
            const step = workingRun ? projectStep(itemsOf(projection), workingRun.id, projection.subagents) : undefined;
            if (activeRunId !== previous?.activeRunId || state !== previous?.state || queued !== previous?.queued || startedAt !== previous?.startedAt || step !== previous?.step) {
              this.projectBotPhases.set(pending.threadId, { state, queued, startedAt, activeRunId, step });
              this.actAs.changed();
            }
          }
          const runs = runsOf(projection);
          const inputId = pending.slate?.messageId ?? pending.messageId;
          const messageRunId = projection.messages?.find(
            (message) => message.id === inputId && message.role === "user",
          )?.runId;
          let run = replyRun(runs, inputId, messageRunId ?? pending.runId);
          if (!run) continue;
          if (pending.awaitingAcceptance) {
            this.main.store.transaction(() => this.confirm(id, pending));
            this.actAs.changed();
          }
          if (pending.runId !== run.id) {
            pending.runId = run.id;
            this.main.store.set(
              `act-as-pending:${id}`,
              this.pending(id).map((saved) =>
                saved.messageId === pending.messageId ? { ...saved, runId: run!.id } : saved,
              ),
            );
          }
          const visited = new Set<string>();
          while (!visited.has(run.id)) {
            visited.add(run.id);
            const continued = runs.find(
              (candidate) => candidate.restartContinuationOfRunId === run!.id,
            );
            if (!continued) break;
            run = continued;
          }
          if (pending.assignment) {
            const origin = projectBotOriginRun(projection, run.id) ?? run;
            if (!await this.relayAssignment({ ...pending, assignment: pending.assignment }, projection, origin))
              continue;
            this.main.store.set(`act-as-pending:${id}`, this.pending(id).filter((item) => item.messageId !== pending.messageId));
            this.actAs.changed();
            continue;
          }
          const waiting = (projection.runtimeRequests ?? []).find(
            (request) =>
              request.status === "pending" &&
              request.responseCapability.type !== "message" &&
              projection.nodes?.some(
                (node) =>
                  node.id === request.nodeId &&
                  runs.some((owner) => owner.id === node.runId && ACTIVE.includes(owner.status)),
              ),
          );
          const attention = waiting
            ? waiting.kind === "user_input"
              ? "question"
              : "approval"
            : undefined;
          const attentionKey = `${id}:${pending.threadId}`;
          if (attention !== this.attention.get(attentionKey)) {
            if (attention) this.attention.set(attentionKey, attention);
            else this.attention.delete(attentionKey);
            this.actAs.changed();
          }
          const observedRun = run;
          const observedRunId = observedRun.id;
          const observedRolledBack = observedRun.status === "rolled_back";
          if (projectBot) {
            const originId = projectBotOriginRun(projection, run.id)?.id ?? run.id;
            const family = new Set(projectBotRuns(projection, originId).map((member) => member.id));
            const workers = projection.subagents.flatMap((child) =>
              child.origin === "app_owned" &&
              child.childThreadId &&
              child.runId &&
              family.has(child.runId)
                ? [
                    {
                      threadId: child.childThreadId,
                      title: child.title || "Worker thread",
                      status: child.status,
                      startedAt: child.startedAt ?? null,
                      ...workerTiming(child.status, child.startedAt, child.completedAt),
                      ...(child.model ? { model: child.model } : {}),
                      driverKind: child.driver ?? null,
                    },
                  ]
                : [],
            );
            if (
              JSON.stringify(workers) !==
              JSON.stringify(this.projectWorkers.get(pending.messageId) ?? [])
            ) {
              this.projectWorkers.set(pending.messageId, workers);
              this.actAs.changed();
            }
          }
          const items = itemsOf(projection).filter((item) => item.runId === observedRunId);
          const imageKey = `${id}:${pending.messageId}`;
          const images = ACTIVE.includes(run.status)
            ? activeImageGenerations(items, pending.threadId, pending.sourceMessageId)
            : [];
          if (
            JSON.stringify(images) !== JSON.stringify(this.imageGenerations.get(imageKey) ?? [])
          ) {
            if (images.length) this.imageGenerations.set(imageKey, images);
            else this.imageGenerations.delete(imageKey);
            this.actAs.changed();
          }
          const pause = this.main.store.get("chat-update-pause");
          if (
            run.status === "cancelled" &&
            pause &&
            pendingUpdateRun(this.main.store, pause.environmentId, pending.threadId, run.id)
          )
            continue;
          if (run.startedAt && run.startedAt !== pending.startedAt) {
            const startedAt = run.startedAt;
            this.main.store.set(
              `act-as-pending:${id}`,
              this.pending(id).map((item) =>
                item.messageId === pending.messageId ? { ...item, startedAt } : item,
              ),
            );
            this.actAs.changed();
          }
          // Keep the original delivery open. Each queued pass has a stable receipt,
          // stays in this conversation and cannot publish a second result to Main.
          let researchStatus: "blocked" | "incomplete" | undefined;
          if (pending.slate && pending.sourceWorkId && run.status === "completed") {
            if (waiting) continue;
            const reply = completedReply(publicReplies(projection, items, run.id))?.text ?? "";
            const state = slateOutcome(reply, this.actAs.folderOf(id), pending.slate.file);
            const source = pending.sourceWorkId;
            const runId = run.id;
            const active = () => !this.closed && !this.main.store.get(`stopped-run:${runId}`) &&
              !this.main.store.get(`stop:${source}`) && !continuationGate(this.main.store, source) &&
              this.pending(id).some(item => item.messageId === pending.messageId);
            if (state === "incomplete" && pending.slate.pass < 3 && active() &&
                runs.at(-1)?.id === runId) {
              const pass = pending.slate.pass + 1;
              const follow = await this.send(id,
                "Continue the original slate research in this conversation. The coverage check did not pass. " +
                "Read the saved evidence, finish only missing work and report the verified result. No new permissions. " +
                (pass === 3 ? "This is the last automatic pass. Explicitly list any remaining gaps and why. " : "") +
                slateGuidance(pending.slate.file),
                `slate-check:${pending.messageId}:${pass}`, source, [], {
                  threadId: pending.threadId, continuation: true, fromTot: true, projectConversation: true,
                  routineBrowserClientId: pending.slate.browserClientId, mayDispatch: active,
                });
              if (follow.delivered && follow.messageId) {
                const slate = { ...pending.slate, pass, messageId: follow.messageId };
                this.main.store.set(`act-as-pending:${id}`, this.pending(id).map(item =>
                  item.messageId === pending.messageId ? { ...item, slate, runId: undefined } : item));
                continue;
              }
            }
            if (state !== "completed") researchStatus = state;
          }
          if (!projectBot && pending.sourceMessageId?.startsWith("routine:")) {
            if (!terminalRunStatuses.has(run.status)) continue;
            const outcome = projectBotOutcomeRun(projection, run.id);
            if (!outcome) continue;
            const reply = outcome.status === "completed"
              ? completedReply(publicReplies(projection, itemsOf(projection).filter((item) => item.runId === outcome.id), outcome.id))
              : undefined;
            const messageId = reply?.messageId;
            this.main.store.transaction(() => {
              const resultKey = `act-as-result:${pending.messageId}` as const;
              if (reply && messageId) {
                const message = projection.messages.find((item) => item.id === messageId);
                if (message) this.recordProjectReply(pending.threadId, message.id, message.updatedAt);
                this.main.store.set(resultKey, {
                  text: reply.text.trim(), runId: outcome.id, messageId, delivered: true,
                });
              } else {
                this.main.store.delete(resultKey);
              }
              this.main.store.set(`act-as-outcome:${pending.messageId}`, outcome.status === "completed" && !reply
                ? "empty-reply" : researchStatus ?? outcome.status);
              this.main.store.set(`act-as-pending:${id}`,
                this.pending(id).filter((entry) => entry.messageId !== pending.messageId));
            });
            this.actAs.changed();
            continue;
          }
          const newestInput = projectBot && projection.messages.findLast(
            (message) => message.role === "user" && message.runId === observedRunId,
          );
          const privateTurn = newestInput && this.main.store.get(`project-conversation:${newestInput.id}`);
          if (projectBot && pending.voiceReadback && terminalRunStatuses.has(run.status))
            this.retainVoiceResult(id, pending, projection, run);
          if (pending.projectConversation || privateTurn) {
            if (!terminalRunStatuses.has(run.status)) continue;
            // Replies, progress, files and images are already present in the project transcript.
            const outcome = projectBotOutcomeRun(projection, run.id);
            if (!outcome) continue;
            this.main.store.transaction(() => {
              this.main.store.set(`act-as-outcome:${pending.messageId}`, researchStatus ?? outcome.status);
              this.main.store.set(`act-as-pending:${id}`,
                this.pending(id).filter((entry) => entry.messageId !== pending.messageId));
            });
            this.projectWorkers.delete(pending.messageId);
            this.actAs.changed();
            continue;
          }
          let awaitingWorker = false;
          if (
            (projectBot ||
              personaHasConsultation(this.main, pending.threadId, pending.messageId)) &&
            terminalRunStatuses.has(run.status)
          ) {
            const outcome = projectBotOutcomeRun(projection, run.id);
            if (!outcome) {
              // Keep the request open until the worker outcome arrives.
              if (!projectBot || run.status !== "completed" || this.completedBeforeProjectRelay(run)) continue;
              awaitingWorker = true;
            } else run = outcome;
            if (outcome && projectBot && this.completedBeforeProjectRelay(run)) {
              // Settle old outstanding records without republishing history to main chat.
              this.main.store.transaction(() => {
                const key = `act-as-result:${pending.messageId}`;
                if (!this.main.store.get<{ delivered: boolean }>(key)?.delivered)
                  this.main.store.delete(key);
                this.main.store.set(`act-as-outcome:${pending.messageId}`, outcome.status);
                this.main.store.set(
                  `act-as-pending:${id}`,
                  this.pending(id).filter((item) => item.messageId !== pending.messageId),
                );
              });
              this.projectWorkers.delete(pending.messageId);
              this.actAs.changed();
              continue;
            }
          }
          const outcomeItems =
            run.id === observedRunId
              ? items
              : itemsOf(projection).filter((item) => item.runId === run!.id);
          const authored = run.status === "rolled_back" ? [] : publicReplies(projection, outcomeItems, run.id);
          const handoff = projectBot && handoffReplies(projection, run, authored);
          const foreground = handoff && projection.messages.some(message =>
            message.id === pending.messageId && message.runId === run!.id && message.createdBy === "user");
          if (handoff && (!terminalRunStatuses.has(run.status) || this.deferredProjectResults.has(pending.threadId) ||
              (!foreground && this.deferProjectReply(pending.threadId))))
            continue;
          let replies = handoff ? (foreground ? handoff.foreground : handoff.summary) : authored;
          let replyRunId = run.id;
          // A quiet worker wake can settle the request without replacing its earlier answer.
          if (run.status === "completed" && handoff && !foreground && !replies.length &&
              observedRunId !== run.id && !observedRolledBack && !this.completedBeforeProjectRelay(observedRun)) {
            const earlier = publicReplies(projection, items, observedRunId);
            replies = handoffReplies(projection, observedRun, earlier)?.foreground ?? earlier;
            if (replies.length) replyRunId = observedRunId;
          }
          // Both projections describe the same public message. Its turn item can arrive on a
          // later notification with a different ID. Honor older receipts keyed by the turn item.
          if (projectBot)
            for (const reply of replies)
              if (reply.messageId && !(reply.id && pending.progressIds?.includes(reply.id)))
                reply.id = reply.messageId;
          if (awaitingWorker || !terminalRunStatuses.has(run.status)) {
            // Main already owns the acknowledgement for a routed request. Keep routine
            // progress in the project thread while forwarding decisions and attachments.
            const routed = (projectBot || pending.summaryFor) && this.main.store.get(
              `tot-handoff-sender:${this.main.requireSession().environmentId}:${pending.threadId}:${pending.messageId}`,
            );
            for (const item of awaitingWorker ? replies.slice(-1) : replies) {
              const attachments = item.attachments.filter(
                (attachment) => !pending.attachmentIds?.includes(attachment.id),
              );
              // Automatic follow-through is already visible as work activity. Keep its
              // intermediate prose in the owner thread, but never withhold an attachment.
              if (!attachments.length && (pending.continuation || (routed && !attention))) continue;
              const alreadyRelayed = item.id && pending.progressIds?.includes(item.id);
              if (
                !item.id ||
                (!attachments.length && (alreadyRelayed || (!projectBot && items.at(-1)?.id === item.id)))
              )
                continue;
              const attachmentSuffix = alreadyRelayed
                ? `:images:${createHash("sha256")
                    .update(
                      attachments
                        .map((attachment) => attachment.id)
                        .sort()
                        .join("\n"),
                    )
                    .digest("hex")
                    .slice(0, 16)}`
                : "";
              const messageId = `act-as-progress:${run.id}:${item.id}${attachmentSuffix}`;
              this.rememberRelay(id, pending.threadId, messageId);
              const text = alreadyRelayed ? "" : item.text.trim();
              const shared = await this.main.terminals?.sharePreviewLinks(
                text, pending.threadId, previewProject,
              ) ?? text;
              const relayed = await this.main
                .recordFact({
                  messageId,
                  text: `[[act-as:${id}]]\n\n${shared}`,
                  attempt: 1,
                  ...(attachments.length ? { attachments } : {}),
                })
                .catch(() => null);
              if (!relayed) break;
              pending.progressIds = [...(pending.progressIds ?? []), item.id];
              if (!alreadyRelayed)
                pending.progressHashes = {
                  ...pending.progressHashes,
                  [item.id]: createHash("sha256").update(item.text.trim()).digest("hex"),
                };
              pending.attachmentIds = [
                ...new Set([
                  ...(pending.attachmentIds ?? []),
                  ...attachments.map((attachment) => attachment.id),
                ]),
              ];
              this.main.store.set(
                `act-as-pending:${id}`,
                this.pending(id).map((saved) =>
                  saved.messageId === pending.messageId
                    ? {
                        ...saved,
                        progressIds: pending.progressIds,
                        progressHashes: pending.progressHashes,
                        attachmentIds: pending.attachmentIds,
                      }
                    : saved,
                ),
              );
            }
            await this.relayVisuals(id, pending.threadId, items);
            continue;
          }
          const visuals = run.status === "rolled_back"
            ? { published: false, ready: true }
            : await this.relayVisuals(
                id,
                pending.threadId,
                run.id !== observedRunId && !observedRolledBack ? [...items, ...outcomeItems] : outcomeItems,
              );
          if (!visuals.ready) continue;
          // Earlier commentary is progress, not part of the completed outcome.
          // An image-only reply can already have a progress receipt even without a final text phase.
          const finalReply = completedReply(replies) ??
            replies.findLast((item) => !item.text.trim() && item.attachments.length > 0);
          const notice = projectBot && !awaitingWorker && run.status === "completed"
            ? reviewNotice(this.main.store, this.main.requireSession().environmentId, projection, run.id) : "";
          const reply = (researchStatus === "incomplete" ? "Research coverage could not be verified.\n\n" : "") +
            notice + String(finalReply?.text ?? "").trim();
          const hash = createHash("sha256").update(reply).digest("hex");
          const sameReply = projectBot && reply && replies.at(-2)?.text.trim() === reply
            ? replies.at(-2) : undefined;
          const publishedReply = run.status === "completed" && [finalReply, sameReply].find(
            (item) => item?.id && pending.progressIds?.includes(item.id) && pending.progressHashes?.[item.id] === hash,
          );
          const alreadyPublished = Boolean(publishedReply);
          const publicImages = new Map(
            replies.flatMap((item) =>
              item.attachments.map((attachment) => [attachment.id, attachment] as const),
            ),
          );
          const attachments = [...publicImages.values()].filter(
            (attachment) => !pending.attachmentIds?.includes(attachment.id),
          );
          const replyId = handoff && !foreground && replyRunId === run.id
            ? handoff.summaryId : `act-as-reply:${replyRunId}`;
          const workerUpdateDelivered = this.workerUpdateDelivered(replyId);
          const emptyReply = run.status === "completed" && !reply && !publicImages.size && !visuals.published;
          const missingReply = emptyReply && !pending.continuation && (!handoff || foreground);
          const silentCompletion = emptyReply && !missingReply;
          const failure = run.status === "failed" && outcomeItems.findLast(
            (item) => item.type === "error" && item.status === "failed",
          )?.failure?.message;
          const failureDetail = failure && !reply.includes(failure) ? `\n\n${failure}` : "";
          const raw =
            run.status === "completed"
              ? reply || (missingReply ? `${name} finished without a reply.` : "")
              : run.status === "rolled_back"
                ? `${name}’s run was rolled back.`
                : `${name} could not finish (${run.status}).${reply ? `\n\n${reply}` : ""}${failureDetail}`;
          const text = await this.main.terminals?.sharePreviewLinks(
            raw, pending.threadId, previewProject,
          ) ?? raw;
          const result = {
            text,
            runId: run.id,
            messageId:
              !workerUpdateDelivered && publishedReply && !attachments.length
                ? `act-as-progress:${replyRunId}:${publishedReply.id}`
                : replyId,
            delivered: false,
          };
          const resultKey = `act-as-result:${pending.messageId}` as const;
          if (!silentCompletion) this.main.store.set(resultKey, result);
          const owner = pending.summaryFor;
          const current = this.main.session();
          const grouped = owner && current && current.id === owner.sessionId && current.epoch === owner.epoch &&
            current.environmentId === owner.environmentId && !silentCompletion && !workerUpdateDelivered &&
            !alreadyPublished && !publicImages.size && !visuals.published && text ? current : null;
          if (!grouped && !silentCompletion && !workerUpdateDelivered) this.rememberRelay(id, pending.threadId, result.messageId);
          const summary = handoff && result.messageId === handoff.summaryId ? handoff : null;
          const environment = summary ? this.main.session()?.environmentId : undefined;
          const relayed =
            grouped || silentCompletion || workerUpdateDelivered || (alreadyPublished && !attachments.length)
              ? true
              : await this.main
                  .recordFact({
                    messageId: result.messageId,
                    context: summary && environment
                      ? projectWorkerDetailContext(projection, summary.input, environment) : undefined,
                    text: alreadyPublished || !text ? `[[act-as:${id}]]` : `[[act-as:${id}]]\n\n${text}`,
                    attempt: 1,
                    ...(attachments.length ? { attachments } : {}),
                  })
                  .catch(() => null);
          if (!relayed) continue;
          const session = pending.threadId.startsWith("tot-project-bot:") ? this.main.session() : null;
          if (session && !silentCompletion && !grouped) {
            const originId = projectBotOriginRun(projection, run.id)?.id ?? run.id;
            this.main.nativeMcp.worktreeCleanup.attach(
              session.id,
              pending.threadId,
              new Set(projectBotRuns(projection, originId).map((member) => member.id)),
              result.messageId,
            );
          }
          this.projectWorkers.delete(pending.messageId);
          this.main.store.transaction(() => {
            if (grouped && owner) this.main.personaTot.queueProjectResult(grouped, owner.workId, {
              personaId: id, personaName: name, threadId: pending.threadId, runId: run.id, text,
            });
            if (!silentCompletion) this.main.store.set(resultKey, { ...result, delivered: true });
            else if (!this.main.store.get<{ delivered: boolean }>(resultKey)?.delivered)
              this.main.store.delete(resultKey);
            this.main.store.set(
              `act-as-outcome:${pending.messageId}`,
              missingReply ? "empty-reply" : researchStatus ?? run.status,
            );
            this.main.store.set(
              `act-as-pending:${id}`,
              this.pending(id).filter((item) => item.messageId !== pending.messageId),
            );
          });
          this.actAs.changed();
          if (grouped) queueMicrotask(() => this.main.recover());
        }
      }
    } finally {
      this.checking = false;
      if (!this.closed) {
        this.watchedThreads = this.pendingThreads();
        this.checkSoon();
      }
    }
  }

  private deferProjectReply(threadId: string) {
    const session = this.main.session();
    if (!session || session.activeInputId || session.activeRunId) {
      this.deferredProjectResults.add(threadId);
      this.watch();
      return true;
    }
    return false;
  }

  /** Each native worker handoff can yield an update while the rest of the request is still active. */
  private async relayCompletedWorkerResults(
    bot: Persona, projection: ChatProjection,
  ) {
    const { id } = bot;
    const threadId = projection.thread.id;
    const session = this.main.session();
    if (!session) return;
    const pending = new Map(this.pending(id).map((item) => [item.messageId, item]));
    for (const run of projection.runs.toSorted((a, b) => a.ordinal - b.ordinal)) {
      if (run.status !== "completed" || this.completedBeforeProjectRelay(run)) continue;
      const input = projection.messages.find((message) => message.id === run.userMessageId);
      if (!input?.delegatedCompletion || input.createdBy !== "agent" || input.creationSource !== "server")
        continue;
      const anchor = projectBotOriginRun(projection, input.delegatedCompletion.parentRunId);
      const source = anchor?.userMessageId;
      if (!anchor || !source || this.main.store.get(`stopped-run:${anchor.id}`)) continue;
      if (this.main.store.get(`project-assignment-target:${source}`)) continue;
      const lastInput = projection.messages.findLast((message) =>
        message.role === "user" && message.runId === anchor.id && !message.delegatedCompletion);
      if (this.main.store.get(`project-conversation:${source}`) ||
          (lastInput && this.main.store.get(`project-conversation:${lastInput.id}`))) continue;
      if (pending.get(source)?.summaryFor || (lastInput && pending.get(lastInput.id)?.summaryFor)) continue;
      const outstanding = pending.has(source);
      const key = `act-as-result:${source}` as const;
      const prior = this.main.store.get<{ delivered: boolean; runId: string }>(key);
      if (!outstanding && !(prior?.delivered ?? this.main.store.get(`act-as-outcome:${source}`))) continue;
      if (prior?.delivered) {
        const previous = projectBotRuns(projection, anchor.id).find((member) => member.id === prior.runId);
        if (!previous || previous.ordinal >= run.ordinal) continue;
      }
      const binding = projectBotBinding(this.main.store, session.environmentId, projection, run.id);
      if (binding?.stopped) continue;
      const settled = !outstanding && projectBotOutcomeRun(projection, anchor.id)?.id === run.id;
      const handoff = handoffReplies(projection, run, publicReplies(
        projection, itemsOf(projection).filter((item) => item.runId === run.id), run.id,
      ));
      if (!handoff) continue;
      const { summary: replies, summaryId: messageId } = handoff;
      const delivered = this.workerUpdateDelivered(messageId);
      if (delivered && !settled) continue;
      const text = reviewNotice(this.main.store, session.environmentId, projection, run.id) +
        (completedReply(replies)?.text.trim() ?? "");
      const attachments = [...new Map(
        replies.flatMap((reply) => reply.attachments.map(
          (attachment) => [attachment.id, attachment] as const,
        )),
      ).values()];
      if (!text && !attachments.length) continue;
      if (!delivered) {
        if (this.deferProjectReply(threadId)) continue;
        this.rememberRelay(id, projection.thread.id, messageId);
        const shared = await this.main.terminals?.sharePreviewLinks(
          text, projection.thread.id, projection.thread.projectId,
        ) ?? text;
        const relayed = await this.main.recordFact({
          messageId,
          text: `[[act-as:${id}]]\n\n${shared}`,
          context: projectWorkerDetailContext(projection, input, session.environmentId),
          attempt: 1,
          ...(attachments.length ? { attachments } : {}),
        }, () => {
          const current = this.main.session();
          if (this.closed || current?.id !== session.id || current.epoch !== session.epoch ||
              current.activeRunId || current.activeInputId)
            throw new Error("The main conversation changed before delivery.");
        }).catch(() => null);
        if (!relayed) {
          this.deferredProjectResults.add(threadId);
          this.watch();
          continue;
        }
        this.rememberRelay(id, projection.thread.id, messageId, true);
      }
      if (!settled) continue;
      this.main.nativeMcp.worktreeCleanup.attach(
        session.id,
        projection.thread.id,
        new Set(projectBotRuns(projection, anchor.id).map((member) => member.id)),
        messageId,
      );
      this.main.store.set(key, { text, runId: run.id, messageId, delivered: true });
    }
  }
}
