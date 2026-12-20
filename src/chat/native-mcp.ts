import { isUserMessageItem } from "./contracts.ts";
import { assignedOutcome, checkedOutcome, outcomePrompt } from "../../backend/packages/shared/src/totOutcome.ts";
import { outcomeSchema, requireReviewed, reviewResult, reviewTool } from "./outcome-review.ts";
import { workerMemoryBrief } from "../personal-memory.ts";
import { workerReviewPending } from "../worker-pull-requests.ts";
import { normalizeModelSelection } from "../model-options.ts";
import { checkoutDevCommand } from "./project-files-tool.ts";
import { workerProjectEvidence } from "../project-evidence.ts";
import { projectResetTool, runProjectReset } from "./project-reset.ts";
import { projectDevServerTool } from "./project-dev-server-tool.ts";
import { applyLocalWorkerCommit } from "./project-worker-integration.ts";
import { resolveResetAuthority, hasPendingProjectDecision, projectDecisionRunId } from "./project-reset-authority.ts";
import { retainDelegatedRequest } from "./requests.ts";
import { actingFor, bindActingFor } from "../acting-for.ts";
import { ProjectDocumentUnavailable, projectContextBrief } from "../project-context.ts";
import { recoveryRunIds } from "./project-limit-recovery.ts";
import { ownerRequestId } from "../request-owner.ts";
import { nativeToolAllowed, projectBotExecutionTool, toolBoundaryMessage } from "../tool-boundaries.ts";
import type { DesktopBrowsers } from "../desktop-browser.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { CoordinatorBinding } from "../provider/coordinator-base.ts";
import { latestExecutedRun, type ChatProjection, type ChatRun, type ChatSubagent } from "./contracts.ts";
import type { Store } from "../store.ts";
import { isRecord } from "../shared/json.ts";
import { T3, listMcpTools } from "../t3.ts";
import { checkDelegateTarget, confirmedDelegate, confirmedThreadSend, delegateRequestId, nativeTimeout } from "./native-delegation.ts";
import { CATALOG_TOOL, CatalogMemory, withFreshCatalog } from "./catalog-memory.ts";
import { backendCatalogArgs } from "./compact-catalog.ts";
import { coordinatorTool, projectRegistrationTool } from "./tool-routing.ts";
import { isAbsolute, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import type { McpResult, McpTool } from "../shared/worker-mcp.ts";
import { applySpecialist, withSpecialist } from "../specialists.ts";
import { NO_OWNERSHIP_TRANSFER } from "./ownership.ts";
import { BROWSER_SIGN_IN, BrowserSignInRequests, signInExpression } from "./browser-sign-in.ts";
import {
  TOT_BROWSER_PREFIX,
  BROWSER_SCREENSHOT,
  browserOperation,
  isBrowserManagementOperation,
  totBrowserResult,
  totBrowserTools,
} from "./tot-browser.ts";
import {
  BROWSER_ACT,
  browserActionTabId,
  browserActionTool,
  prepareBrowserAction,
  runBrowserAction,
} from "./browser-actions.ts";
import { browserTiming } from "./browser-performance.ts";
import { INPUT_LINK_WINDOW_MS } from "./web-client.ts";
import {
  privateWorkflowGuidance,
  requestWorkflow,
} from "../hapstack-context.ts";
import { deliveredAssignmentSource, isProjectQuestion } from "./project-bot-assignments.ts";
import { projectWorkerHapMode } from "./project-worker-hapmode.ts";
import { defaultWorkerSelection } from "./requested-provider.ts";
import {
  projectDelegateDescription,
  projectDelegateNext,
  projectOrchestrationTool,
  projectOrchestrationTools,
  workerReferences,
  projectWorkerFollowupTool,
  projectWorkerQuestionTool,
} from "./project-orchestration-tools.ts";
import {
  projectActivity,
  projectBotBinding,
  projectBotOriginRun,
  projectBotRuns,
  projectWorkersTool,
  projectWorkerReport,
  projectWorkerAssignments,
} from "./project-bots.ts";
import { ProjectWorktreeCleanup } from "./project-worktree-cleanup.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { projectWorkerWait, ProjectWorkerWaits, projectCheckoutTool, projectQaWaitTool } from "./project-worker-wait.ts";
import { configuredQaLeases } from "./project-qa-leases.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import { attachBrowserScreenshot } from "../generated-images.ts";
import { nativeSettlementState } from "./thread-settlement.ts";
import { controlProjectWorker, projectWorkerControlTool, workerControlEvidence, workerOwner } from "./project-worker-control.ts";

function withOutcome(tool: McpTool): McpTool {
  if (tool.name === CATALOG_TOOL) return withFreshCatalog(tool);
  const launch = tool.name === "delegate_task";
  if (!launch && tool.name !== projectWorkerFollowupTool.name) return tool;
  const schema = tool.inputSchema ?? {};
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const { workerReference: _internal, workerInputId: _input, workerAssignmentSender: _sender, workerDocumentUnavailable: _missing, ...visible } = properties;
  if (launch) {
    // Project workers always return asynchronously to their owning conversation.
    delete visible.timeoutMs;
    visible.mode = { type: "string", enum: ["async"] };
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  return {
    ...tool,
    ...(launch ? { description: projectDelegateDescription } : {}),
    inputSchema: { ...schema, properties: { ...visible, ...workerReferences, outcome: outcomeSchema },
      required: launch ? [...required, "outcome"] : required },
  };
}

type Invocation = {
  claims: unknown;
  binding?: CoordinatorBinding;
  projection: ChatProjection;
  assertCurrent: () => void;
};

// Native tool names belong to Tot's own V2 backend. Explicit worker_ aliases
// keep regular-T3 project operations on their existing authority path; this
// filter keeps regular T3's own browser and visuals out of the worker catalog.
export const isNativeUiTool = (name: string) => /^(preview_|html_)/.test(name);
// Covers the app's own link retries (about 3.5 s of backoff) after a slow first attempt.
const INPUT_LINK_WAIT_MS = 6_000;
type BrowserRoute = (
  | { binding: "unresolved" }
  | { binding: "background"; sourceWorkId: string; hostOnly?: true }
  | { binding: "host"; clientId: null }
  | { binding: "device"; clientId: string }
) & { pinnedByRoutine?: true };

const browserTabTarget = (operation: string, args: Record<string, unknown>) =>
  operation === BROWSER_ACT
    ? browserActionTabId(args)
    : typeof args.tabId === "string" ? args.tabId : undefined;

type ChildReceipt = {
  taskId: string;
  childThreadId: string;
  sessionId: string;
  environmentId: string;
  threadId: string;
  sourceWorkId: string;
  parentRunId?: string;
  result?: unknown;
  projectionResult?: string;
  resultRetainedAt?: string;
  accepted?: boolean;
};

const DELEGATED_HANDOFF =
  "Report completed changes and concrete remaining blockers. If the work needs signed-in verification, open its known preview in the requesting device's existing profile and check before carrying forward a sign-in blocker.";
const worktreeCleanupTool = {
  name: "tot_worktree_cleanup",
  description:
    "Retire a completed worker's verified checkout. A merged PR or settled worker defaults to automatic cleanup. Use auto true for other approved integrated work and false for a decision card. A deferred result keeps the checkout and explains why. Pass integrationThreadId for a separate integration checkout.",
  inputSchema: {
    type: "object",
    properties: {
      threadId: { type: "string" },
      integrationThreadId: { type: "string" },
      auto: { type: "boolean" },
    },
    required: ["threadId"],
    additionalProperties: false,
  },
} satisfies McpTool;
const projectApplyWorkerTool = {
  name: "tot_project_apply_worker",
  description: "For authorized local integration, fast-forward the registered checkout to the existing worker's verified commit. No separate worker is needed. This does not merge a PR, merge divergent work, overwrite edits, switch branches, or push. Pass the exact worker thread, full checked-out refs/heads/ branch, expected main checkout HEAD, and verified worker commit.",
  inputSchema: {
    type: "object",
    properties: {
      threadId: { type: "string" },
      expectedBranch: { type: "string" },
      expectedHead: { type: "string" },
      workerCommit: { type: "string" },
    },
    required: ["threadId", "expectedBranch", "expectedHead", "workerCommit"],
    additionalProperties: false,
  },
} satisfies McpTool;

function workerRunTaskId({ thread }: ChatProjection, run: ChatProjection["runs"][number]) {
  return run.delegatedTaskId ??
    (run.ordinal === 1 && thread.forkedFrom?.type === "node" ? thread.forkedFrom.nodeId : undefined);
}

function directProjectUserInput(projection: ChatProjection, run: ChatRun, messageId: string) {
  return projection.messages.find((message) =>
    message.id === messageId && message.runId === run.id && message.threadId === projection.thread.id &&
    message.role === "user" && message.createdBy === "user" && message.creationSource === "server" &&
    !message.delegatedCompletion && !message.notification && !message.scheduledTaskId &&
    !message.senderThreadId && !message.context?.totProjectHandoff,
  );
}

const explicitContinuation = /(?:^|[.!?]\s+)(?:(?:yes|yeah|sure)[, ]+)?(?:(?:please|just) )?(?:resume|continue|keep (?:working|going)|(?:do not|don['’]?t) stop working)\b/i;
const stopWorkingNegation = /\b(?:do not|don['’]?t) stop working\b/gi;
const limitsContinuation = /\b(?:stop|pause|hold|wait|cancel|defer|instead|only|before|approval|do not|don['’]?t|never|not|no longer)\b/i;

function earlierContinuationInstruction(
  store: Store,
  environmentId: string,
  projection: ChatProjection,
  run: ChatRun,
  currentMessageId: string,
  readUnderInput: (messageId: string) => boolean,
  evidence: unknown,
  modelRetry = false,
) {
  if (typeof evidence !== "string" || (!modelRetry && !explicitContinuation.test(evidence)) ||
      limitsContinuation.test(evidence.replace(stopWorkingNegation, "")))
    return undefined;
  const { id: threadId, projectId } = projection.thread;
  const inputs = projection.turnItems.filter((item) => isUserMessageItem(item))
    .filter((item) => item.threadId === threadId && item.runId === run.id)
    .toSorted((a, b) => b.ordinal - a.ordinal);
  if (inputs[0]?.messageId !== currentMessageId || projection.messages.some((message) =>
    message.threadId === threadId && message.runId === run.id && message.role === "user" &&
    message.createdBy === "user" && !inputs.some((item) => item.messageId === message.id)))
    return undefined;
  for (const { messageId } of inputs) {
    const message = directProjectUserInput(projection, run, messageId);
    const binding = actingFor(store, { environmentId, threadId, messageId });
    if (!message || !binding || binding.route !== "persona" || binding.projectId !== projectId ||
        binding.stopped || continuationGate(store, binding.originId) || store.get(`report-only:${binding.originId}`) ||
        !store.get(`project-conversation:${messageId}`) ||
        store.get(`persona-request-kind:${threadId}:${messageId}`) !== "user")
      return undefined;
    if (messageId !== currentMessageId && message.text.trim() === evidence.trim() && readUnderInput(messageId))
      return message.text;
    if (limitsContinuation.test(message.text) || /\b(?:resume|continue)\b/i.test(message.text)) return undefined;
    // A second model instruction supersedes the first, even when it is also phrased as a question.
    if (modelRetry && /\b(?:use|switch|model|effort|retry|restart|change|revert|undo|cancel|ignore|actually|instead)\b/i.test(message.text))
      return undefined;
  }
}

function isExactQuestionWake(
  projection: ChatProjection,
  run: ChatRun,
  threadId: string,
  requestId: string,
  assignmentDispatch: string,
) {
  const parentId = projection.thread.id;
  const wake = projection.messages.find((message) =>
    message.id === run.userMessageId && message.id === `message:delegated-task-question:${parentId}:${requestId}` &&
    message.runId === run.id && message.threadId === parentId &&
    message.createdBy === "agent" && message.creationSource === "server" &&
    message.notification?.outcome === "updated",
  )?.notification?.source;
  return wake?.kind === "delegated_task" && wake.childThreadId === threadId && Array.isArray(wake.taskIds) && wake.taskIds.length === 1 &&
    assignmentDispatch === `project-bot-delegate:${wake.taskIds[0]}`;
}
export class NativeMcp {
  chat: T3ChatCoordinator;
  readonly worktreeCleanup: ProjectWorktreeCleanup;
  readonly workerWaits: ProjectWorkerWaits;
  browsers?: DesktopBrowsers;
  clients = new Map<string, T3>();
  resultReads = new Map<string, Promise<unknown>>();
  catalogs = new CatalogMemory();
  private workerControlReads = new Set<string>();
  private failedModelChanges = new Map<string, string>();
  /** Requests whose first browser call already waited for a late device link. */
  private linkWaits = new Set<string>();
  private childStates = new Map<
    string,
    { sessionId: string; status: string; taskId: string; runId: string | null }
  >();
  private catalogViews = new WeakMap<McpTool[], McpTool[]>();
  private coordinatorViews = new WeakMap<McpTool[], McpTool[]>();
  private toolCatalogs = new WeakMap<
    Pick<T3, "rpc">,
    { expiresAt: number; result: Promise<McpTool[]> }
  >();

  constructor(chat: T3ChatCoordinator) {
    this.chat = chat;
    this.workerWaits = new ProjectWorkerWaits(
      chat,
      configuredQaLeases(async () => (await chat.rpc.config()).settings?.deviceHosts ?? []),
    );
    this.clients = new Map();
    this.worktreeCleanup = new ProjectWorktreeCleanup(chat.store, chat.rpc, () =>
      chat.notify(["connection"]),
    );
  }
  readonly browserSignIns = new BrowserSignInRequests(() => this.chat.notify(["pendingInputs"]));
  private readonly pendingSecrets = new Map<string, {
    id: string; threadId: string; title: string; reason: string; kind: "secret";
  }>();
  private readonly waitingForSecret = new Map<string, symbol>();

  private async withSecretCard<T>(threadId: string, runId: string | undefined, call: () => Promise<T>) {
    if (!runId || this.waitingForSecret.has(threadId))
      throw new Error("A private request needs an active run with no other pending secret.");
    const key = Symbol();
    this.waitingForSecret.set(threadId, key);
    // The backend owns the request and its one-use reference. Only project its metadata.
    let finished = false;
    const discover = async () => {
      for (let delay = 300; !finished; delay = Math.min(delay * 2, 5000)) {
        await new Promise(resolve => setTimeout(resolve, delay));
        if (finished) return;
        const projection = await this.chat.rpc.request("orchestration.getThreadProjection", { threadId, includeRunId: runId }).catch(() => null);
        if (finished) return;
        const item = projection?.turnItems.findLast(row => row.type === "secret_request" &&
          row.secretStatus === "pending" && row.runId === runId && row.threadId === threadId);
        if (item?.type !== "secret_request" || typeof item.id !== "string" ||
            typeof item.label !== "string" || typeof item.reason !== "string") continue;
        this.pendingSecrets.set(threadId, {
          id: item.id, threadId, title: item.label, reason: item.reason, kind: "secret",
        });
        this.chat.notify(["pendingInputs"]);
        return;
      }
    };
    try {
      const result = call();
      void discover();
      return await result;
    } finally {
      finished = true;
      this.waitingForSecret.delete(threadId);
      if (this.pendingSecrets.delete(threadId)) this.chat.notify(["pendingInputs"]);
    }
  }

  privateCards() {
    const main = this.chat.session()?.threadId;
    return [...this.browserSignIns.desktopCards(), ...this.pendingSecrets.values()]
      .map(card => ({ ...card, main: card.threadId === main }));
  }

  async answerSecret(input: Record<string, unknown>, assertAccess: () => void) {
    const card = typeof input.threadId === "string" && this.pendingSecrets.get(input.threadId);
    if (!card || card.id !== input.id || !(input.action === "decline" ||
        (input.action === "save" && typeof input.secret === "string" && input.secret.length && input.secret.length <= 4096)))
      throw new Error("Private request unavailable.");
    assertAccess();
    const key = this.waitingForSecret.get(card.threadId);
    this.pendingSecrets.delete(card.threadId);
    try {
      await this.chat.rpc.request("secrets.answerRequest", {
        threadId: card.threadId, turnItemId: card.id,
        answer: input.action === "decline" ? { type: "decline" } : { type: "save", secret: String(input.secret) },
      }, { mutation: true });
      return { status: "answered" };
    } catch {
      if (key && this.waitingForSecret.get(card.threadId) === key) this.pendingSecrets.set(card.threadId, card);
      throw new Error("Private request unavailable.");
    }
  }

  client(claims: unknown): Pick<T3, "rpc"> {
    const runtime = this.chat.rpc.runtime();
    if (
      !isRecord(claims) ||
      typeof claims.mcpCredentialId !== "string" ||
      !claims.mcpCredentialId ||
      typeof claims.nativeAuthorizationHeader !== "string" ||
      claims.environmentId !== runtime.environmentId ||
      !/^Bearer \S{16,4096}$/.test(claims.nativeAuthorizationHeader ?? "")
    )
      throw new Error(
        "The native tool connection is unavailable. Start a new Tot turn after updating its backend.",
      );
    const key = claims.mcpCredentialId;
    let client = this.clients.get(key);
    if (!client) {
      const connection = {
        endpoint: runtime.endpoint,
        environmentId: runtime.environmentId,
        credentialId: key,
        token: claims.nativeAuthorizationHeader.slice(7),
        expiresAt: Number.MAX_SAFE_INTEGER,
      };
      const get = ((name: string, fallback: unknown = null) =>
        name === "connection" ? connection : fallback) as Store["get"];
      client = new T3({
        get,
        set() {
          throw new Error("Native credentials cannot change T3 pairing state.");
        },
      });
      if (this.clients.size >= 4) this.clients.delete(this.clients.keys().next().value!);
      this.clients.set(key, client);
    }
    return client;
  }
  async tools(claims: unknown) {
    if (!isRecord(claims) || !claims.nativeAuthorizationHeader) return [];
    // Match the worker catalog's short cache. The client is credential-scoped and validates
    // the current environment on every lookup; calls still verify live source authority.
    const client = this.client(claims);
    const cached = this.toolCatalogs.get(client);
    if (cached && cached.expiresAt > Date.now()) return cached.result;
    const entry = {
      expiresAt: Date.now() + 30000,
      result: listMcpTools(client),
    };
    this.toolCatalogs.set(client, entry);
    try {
      return await entry.result;
    } catch (error) {
      if (this.toolCatalogs.get(client) === entry) this.toolCatalogs.delete(client);
      throw error;
    }
  }
  /** Backend tools as the provider sees them: browser operations use Tot browser names. */
  async catalog(claims: unknown) {
    const projectBot = isRecord(claims) && typeof claims.threadId === "string" &&
      claims.threadId.startsWith("tot-project-bot:") && Boolean(claims.nativeAuthorizationHeader);
    if (projectBot) this.client(claims);
    const discovered = projectBot ? await this.tools(claims).catch(() => null) : await this.tools(claims);
    const tools = discovered ?? [];
    let catalog = this.catalogViews.get(tools);
    if (!catalog) {
      catalog = totBrowserTools(
        tools.filter((tool) => nativeToolAllowed(tool.name)).map(projectRegistrationTool),
      );
      this.catalogViews.set(tools, catalog);
    }
    if (!projectBot) return catalog;
    const nativeProjectTools = catalog.filter((tool) => tool.name !== "t3_thread_wait" &&
      tool.name !== projectWorkerFollowupTool.name && !projectBotExecutionTool(tool.name));
    const names = new Set(nativeProjectTools.map((tool) => tool.name));
    return [
      projectWorkersTool,
      reviewTool,
      projectCheckoutTool,
      projectQaWaitTool,
      projectDevServerTool,
      projectResetTool,
      projectWorkerControlTool,
      ...projectOrchestrationTools.filter((tool) => !names.has(tool.name)).map(withOutcome),
      ...(discovered === null || tools.some((tool) => tool.name === projectWorkerQuestionTool.name)
        ? [projectWorkerQuestionTool] : []),
      ...nativeProjectTools.map(withOutcome),
      projectApplyWorkerTool,
      ...(tools.some((tool) => tool.name === "t3_thread_organize")
        ? [
            worktreeCleanupTool,
            {
              name: "t3_thread_organize",
              description:
                "Settle an idle worker only after its full assignment is done, including any requested integration. Keep it open if a merge, approval or other step is pending. Pin an open worker only at the user's request. Use its exact child threadId.",
              inputSchema: {
                type: "object",
                properties: { action: { enum: ["settle", "pin"] }, threadId: { type: "string" } },
                required: ["action", "threadId"],
                additionalProperties: false,
              },
            },
          ]
        : []),
    ];
  }
  /** Children keep the plain catalog. Coordinator-only schemas never enter that view. */
  async advertised(claims: unknown) {
    const catalog = await this.catalog(claims);
    let advertised = this.coordinatorViews.get(catalog);
    if (!advertised) {
      advertised = catalog.map(coordinatorTool).map(withFreshCatalog).map(withSpecialist);
      this.coordinatorViews.set(catalog, advertised);
    }
    return advertised;
  }
  /** Local generation checks survive async gaps; this closure is never cached across calls. */
  invocationGuard(claims: unknown, allowMissedSteer = false) {
    if (!isRecord(claims)) throw new Error("Missing native invocation identity.");
    const session = this.chat.requireSession();
    const identity = JSON.stringify(claims);
    const runtime = JSON.stringify(this.chat.rpc.runtime());
    const child = claims.threadId !== session.threadId;
    const generation = [session.id, session.epoch, session.environmentId, session.threadId];
    const input = session.activeInputId;
    const run = session.activeRunId;
    const arrivedAt = Date.now();
    const initialChildState = this.childStates.get(String(claims.threadId));
    return (source?: ChatProjection) => {
      const current = this.chat.requireSession();
      const state = this.childStates.get(String(claims.threadId));
      const receipt =
        state && this.chat.store.get<ChildReceipt>(`chat-child-receipt:${state.taskId}`);
      // The event stream can first observe the caller while its projection is in flight.
      // Only bind an unassigned call to a run already executing at arrival.
      const caughtUp = !child && !run && current.activeRunId && source?.thread.id === session.threadId &&
        source.runs.find((candidate) => candidate.id === current.activeRunId &&
          candidate.threadId === session.threadId && candidate.status !== "queued" && candidate.startedAt &&
          Date.parse(candidate.startedAt) <= arrivedAt && !terminalRunStatuses.has(candidate.status));
      // V2 can start a fresh turn for a steer sent after its target finished.
      // The coordinator may still be observing that target when the new turn calls in.
      const previous = allowMissedSteer && !child && run && source?.thread.id === session.threadId &&
        source.runs.find((candidate) => candidate.id === run && candidate.threadId === session.threadId);
      const completedAt = previous && previous.status === "completed" && previous.completedAt
        ? Date.parse(previous.completedAt) : NaN;
      const successor = previous && completedAt <= arrivedAt && !this.chat.store.get(`stopped-run:${run}`) &&
        source?.runs.find((candidate) => {
          if (candidate.threadId !== session.threadId || candidate.ordinal <= previous.ordinal ||
              !candidate.startedAt || Date.parse(candidate.startedAt) > arrivedAt ||
              !(completedAt <= Date.parse(candidate.startedAt)) ||
              terminalRunStatuses.has(candidate.status) || candidate.status === "queued") return false;
          const id = this.chat.store.get(`chat-message-input:${session.id}:${candidate.userMessageId}`);
          const steer = id && this.chat.store.get(`provider-input:${id}`);
          return !!steer && steer.sessionId === session.id && steer.messageId === candidate.userMessageId &&
            steer.kind === "user" && steer.delivery === "steer" && steer.targetRunId === run &&
            steer.phase === "accepted" && (!steer.runId || steer.runId === candidate.id) &&
            !this.chat.store.get(`stop:${steer.workId}`) && !this.chat.store.get(`stopped-run:${candidate.id}`);
        });
      const expectedRun = successor ? successor.id : caughtUp ? caughtUp.id : run;
      const liveRun = !child && expectedRun && this.chat.store.get(`chat-run:${session.id}:${expectedRun}`);
      const originalInput = !child && input && this.chat.store.get(`provider-input:${input}`);
      const sameTurnSteer =
        originalInput &&
        originalInput.sessionId === session.id &&
        originalInput.runId === expectedRun &&
        originalInput.phase === "accepted";
      if (
        !this.chat.active() ||
        JSON.stringify(claims) !== identity ||
        JSON.stringify(this.chat.rpc.runtime()) !== runtime ||
        JSON.stringify([current.id, current.epoch, current.environmentId, current.threadId]) !==
          JSON.stringify(generation) ||
        (!child && (successor
          ? current.activeRunId !== run && current.activeRunId !== null && current.activeRunId !== successor.id
          : current.activeRunId !== expectedRun ||
            (caughtUp ? input && !sameTurnSteer : current.activeInputId !== input && !sameTurnSteer))) ||
        (liveRun &&
          ["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(
            liveRun.status,
          )) ||
        (child &&
          ((state?.runId && this.chat.store.get(`stopped-run:${state.runId}`)) ||
            (receipt && this.chat.store.get(`stop:${receipt.sourceWorkId}`)))) ||
        (child &&
          state !== initialChildState &&
          state?.sessionId === session.id &&
          ["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(state.status))
      )
        throw new Error("The native invocation session changed or is no longer active.");
      return expectedRun;
    };
  }
  observeChildState(child: ChatSubagent) {
    if (child.childThreadId)
      this.childStates.set(child.childThreadId, {
        sessionId: this.chat.requireSession().id,
        status: child.status,
        taskId: child.id,
        runId: child.runId,
      });
  }
  /** Live sessions may still call legacy preview_* names; both resolve to one advertised backend operation. */
  private workerTarget(request: string, projectId?: string) {
    const providers = this.chat.composerCatalog()?.providers.filter(p => p.canRunChildTask) ?? [];
    const choice = defaultWorkerSelection(this.chat.store, request, providers, projectId);
    if (!choice || !providers.length) return undefined;
    return { providerInstanceId: choice.instanceId, model: choice.model, options: choice.options };
  }

  private async operation(claims: unknown, name: string) {
    if (!nativeToolAllowed(name)) return null;
    if (projectOrchestrationTool(name) && isRecord(claims) &&
        typeof claims.threadId === "string" && claims.threadId.startsWith("tot-project-bot:")) {
      // Route built-ins straight to the credential-scoped V2 server. Tool listing
      // is discovery, not authorization, and must not block an advertised tool.
      this.client(claims);
      return name;
    }
    if (name === BROWSER_SCREENSHOT)
      return (await this.tools(claims)).some((tool) => tool.name === "preview_snapshot")
        ? BROWSER_SCREENSHOT
        : null;
    if (name === BROWSER_SIGN_IN)
      return (await this.tools(claims)).some((tool) => tool.name === "preview_evaluate" || tool.name === "preview_open")
        ? BROWSER_SIGN_IN : null;
    if (name === BROWSER_ACT)
      return browserActionTool(await this.tools(claims)) ? BROWSER_ACT : null;
    const operation = browserOperation(name) ?? name;
    if (isBrowserManagementOperation(operation))
      return (await this.tools(claims)).some((tool) => tool.name === "preview_open")
        ? operation
        : null;
    return (await this.tools(claims)).some((tool) => tool.name === operation) ? operation : null;
  }
  /** Children retain their native credential and can never borrow Tot's persistent head-developer tools. */
  async childScope(claims: unknown, requireActive: boolean, recoverProjectBotCompletions = false) {
    const session = this.chat.requireSession();
    if (
      !isRecord(claims) ||
      claims.environmentId !== session.environmentId ||
      typeof claims.threadId !== "string" ||
      claims.threadId === session.threadId
    )
      throw new Error("This is not a Tot child tool session.");
    const projection = await this.chat.rpc.request("orchestration.getThreadProjection", {
      threadId: claims.threadId,
      ...(recoverProjectBotCompletions ? { recoverProjectBotCompletions } : {}),
    });
    if (projection.thread.id !== claims.threadId)
      throw new Error("The child conversation identity changed.");
    let thread = projection.thread;
    const seen = new Set<string>();
    while (thread.id !== session.threadId) {
      // Personas are registered persistent roots, not disposable research descendants.
      if (this.chat.actAs?.ownsThread(thread.id)) {
        // The backend records app-created threads as user-created at its public boundary.
        // Ownership comes from the host's exact persona registration, not that display field.
        // A persona thread keeps the project recorded when Tot created it.
        const project =
          this.chat.store.get<string>(`act-as-thread-project:${thread.id}`) ?? session.projectId;
        if (thread.projectId !== project || thread.creationSource !== "server")
          throw new Error("The persona conversation identity changed.");
        break;
      }
      if (
        seen.size >= 16 ||
        seen.has(thread.id) ||
        thread.lineage.relationshipToParent !== "subagent" ||
        !thread.lineage.parentThreadId
      )
        throw new Error("This tool session is not a descendant of Tot's conversation.");
      seen.add(thread.id);
      const parentId = thread.lineage.parentThreadId;
      thread = (
        await this.chat.rpc.request("orchestration.getThreadProjection", { threadId: parentId })
      ).thread;
      if (thread.id !== parentId) throw new Error("The child ancestry identity changed.");
    }
    if (requireActive) {
      if (
        typeof claims.providerInstanceId !== "string" ||
        !claims.providerInstanceId ||
        typeof claims.runtimeProviderSessionId !== "string" ||
        !claims.runtimeProviderSessionId
      )
        throw new Error("The child provider session identity is missing.");
      const live = projection.runs.some((run) => {
        const provider = projection.providerThreads.find(
          (item) => item.id === run.providerThreadId,
        );
        return (
          ["preparing", "starting", "running", "waiting"].includes(run.status) &&
          provider?.providerInstanceId === claims.providerInstanceId &&
          provider?.providerSessionId === claims.runtimeProviderSessionId
        );
      });
      if (!live) throw new Error("The child provider session is no longer active.");
    }
    return projection;
  }
  /** Desktops retain their exact device; web/phone requests select a background browser on use. */
  /** Whether this turn can reach a browser for its request: the attached device or the host. */
  browserReachable(sourceWorkId: string, assignmentWorkId?: string) {
    return (
      this.browsers !== undefined &&
      this.browserRoute(sourceWorkId, assignmentWorkId).binding !== "unresolved"
    );
  }
  private browserRoute(sourceWorkId: string, assignmentWorkId?: string): BrowserRoute {
    const key = `work-client:${sourceWorkId}` as const;
    const saved = this.chat.store.get(key);
    const live = this.chat.engine?.workArea?.clientFor(sourceWorkId);
    if (!live && !saved) {
      // A queued request check can dispatch several workers for different desktops.
      // Use the assignment bound to this call, even after the check focuses another task.
      // A child result keeps the device and browser profile of the request that started the child.
      const kind = this.chat.store.get(`work-kind:${sourceWorkId}`);
      if (kind === "routine-control") {
        const occurrence = this.chat.store.get(`routine-browser:${sourceWorkId}`);
        if (occurrence?.browserClientId)
          return { binding: "device", clientId: occurrence.browserClientId, pinnedByRoutine: true };
        if (occurrence?.sourceWorkId && occurrence.sourceWorkId !== sourceWorkId)
          return { ...this.browserRoute(occurrence.sourceWorkId), pinnedByRoutine: true };
      }
      const original =
        kind === "request-control"
          ? assignmentWorkId
          : kind === "native-child-result"
            ? this.chat.store.get(`chat-native-completion:${sourceWorkId}`)?.sourceWorkId
            : this.chat.store.get(`worker-control:${sourceWorkId}`)?.workId;
      return original && original !== sourceWorkId
        ? this.browserRoute(original)
        : { binding: "unresolved" };
    }
    if (saved && !saved.browserClientId && live?.nativePreview) return { binding: "unresolved" };
    let id = saved ? saved.browserClientId : live?.browserClientId;
    if (saved?.nativePreview && id === `disconnected:${saved.clientId}`) {
      const pending = saved.pendingBrowser;
      const registered = pending && this.browsers?.registeredOnDevice(pending.id, pending.deviceId);
      const linkedWindow = !pending && live?.clientId === saved.clientId && live.nativePreview
        ? live.browserClientId
        : undefined;
      id = registered ? pending.id : linkedWindow ?? id;
      if (registered || linkedWindow) {
        const { pendingBrowser: _pending, ...binding } = saved;
        this.chat.store.set(key, { ...binding, browserClientId: id });
      }
    }
    if (typeof id === "string" && id.startsWith("disconnected:")) return { binding: "unresolved" };
    if (typeof id === "string" && id) return { binding: "device", clientId: id };
    if (!(saved ? saved.nativePreview === false : live?.nativePreview === false))
      return { binding: "unresolved" };
    // The native app has no browser of its own: its pages belong to the paired host computer.
    return saved?.clientId?.startsWith("browserless:")
      ? { binding: "background", sourceWorkId, hostOnly: true }
      : { binding: "background", sourceWorkId };
  }
  private storedRoute(value: unknown): BrowserRoute | undefined {
    if (!isRecord(value)) return undefined;
    if (
      value.binding === "background" &&
      typeof value.sourceWorkId === "string" &&
      value.sourceWorkId
    )
      return value.hostOnly === true
        ? {
            binding: "background",
            sourceWorkId: value.sourceWorkId,
            hostOnly: true,
          }
        : { binding: "background", sourceWorkId: value.sourceWorkId };
    if (value.binding === "unresolved") return { binding: "unresolved" };
    if (value.binding === "host") return { binding: "host", clientId: null };
    if (typeof value.clientId === "string" && value.clientId.startsWith("disconnected:"))
      return { binding: "unresolved" };
    if (typeof value.clientId === "string" && value.clientId)
      return {
        binding: "device",
        clientId: value.clientId,
        ...(value.binding === "device" && value.pinnedByRoutine === true && { pinnedByRoutine: true }),
      };
    // Legacy explicit null is a host binding. Unknown routes use binding "unresolved".
    if (value.clientId === null) return { binding: "host", clientId: null };
    return undefined;
  }
  /** One exact child receipt can supply a deliberate route. Several receipts are not a guess. */
  private async receiptRoute(
    childThreadId: string,
    parentThreadId: string | null,
    assertCurrent: () => void,
  ): Promise<BrowserRoute | undefined> {
    // The child's accepted dispatch names its request; that request's device is the child's.
    const environmentId = this.chat.rpc.runtime().environmentId;
    const bound = environmentId
      ? actingFor(this.chat.store, { environmentId, threadId: childThreadId })
      : null;
    if (bound?.route === "child") {
      if (bound.stopped) throw new Error("The browser request's source has stopped.");
      await this.awaitRequestLink(bound.originId, assertCurrent);
      return this.browserRoute(bound.originId);
    }
    if (!environmentId || !parentThreadId) return undefined;

    const rows = this.chat.store.statement(
      `SELECT json_extract(value,'$.sourceWorkId') AS sourceWorkId
        FROM settings WHERE key LIKE 'chat-child-receipt:%'
        AND json_extract(value,'$.childThreadId')=? AND json_extract(value,'$.threadId')=?
        AND json_extract(value,'$.environmentId')=? AND json_extract(value,'$.accepted')=1 LIMIT 2`,
    ).all(childThreadId, parentThreadId, environmentId);
    if (!rows.length) return undefined;
    const source = rows[0]?.sourceWorkId;
    if (rows.length !== 1 || typeof source !== "string" || !source)
      return { binding: "unresolved" };
    if (this.chat.store.get(`stop:${source}`))
      throw new Error("The browser request's source has stopped.");
    await this.awaitRequestLink(source, assertCurrent);
    if (this.chat.store.get(`stop:${source}`))
      throw new Error("The browser request's source has stopped.");
    return this.browserRoute(source);
  }
  private async childBrowserRoute(
    projection: ChatProjection,
    run: ChatProjection["runs"][number] | undefined,
    assertCurrent: () => void,
  ): Promise<{ route: BrowserRoute; assertSource?: () => void }> {
    if (projection.thread.id.startsWith("tot-project-bot:") && run) {
      const binding = projectBotBinding(
        this.chat.store,
        this.chat.requireSession().environmentId,
        projection,
        run.id,
      );
      if (!binding || binding.stopped) return { route: { binding: "unresolved" } };
      await this.awaitRequestLink(binding.originId, assertCurrent);
      return { route: this.browserRoute(binding.originId) };
    }
    const messageId =
      run &&
      projection.messages.findLast(
        (message) =>
          message.role === "user" &&
          message.runId === run.id &&
          this.chat.store.get(`persona-browser-input:${projection.thread.id}:${message.id}`),
      )?.id;
    const inputId = messageId ?? run?.userMessageId;
    const personaInput = inputId
      ? this.chat.store.get<{ sourceWorkId?: string; route?: BrowserRoute; routineBrowserClientId?: string }>(
          `persona-browser-input:${projection.thread.id}:${inputId}`,
        )
      : undefined;
    const messageBinding = () =>
      inputId && this.chat.rpc.runtime().environmentId
        ? actingFor(this.chat.store, {
            environmentId: this.chat.rpc.runtime().environmentId!,
            threadId: projection.thread.id,
            messageId: inputId,
          })
        : null;
    const messageBound = messageBinding();
    const routine = this.chat.store.get(`persona-request-kind:${projection.thread.id}:${inputId}`) === "routine";
    const personaSource = personaInput?.sourceWorkId ?? messageBound?.originId;
    const assertSource = () => {
      assertCurrent();
      const current = messageBinding();
      if (current?.stopped || current?.dispatch !== messageBound?.dispatch ||
          current?.originId !== messageBound?.originId ||
          (messageBound && personaSource !== messageBound.originId) ||
          (personaSource && this.chat.store.get(`stop:${personaSource}`)))
        throw new Error("The browser request's source changed or stopped. No other computer was used.");
    };
    assertSource();
    if (personaInput?.routineBrowserClientId && routine)
      return { route: { binding: "device", clientId: personaInput.routineBrowserClientId, pinnedByRoutine: true }, assertSource };
    if (personaSource) {
      const source = personaSource;
      await this.awaitRequestLink(source, assertSource);
      assertSource();
      const hasClient =
        this.chat.store.get(`work-client:${source}`) ||
        this.chat.engine?.workArea?.clientFor(source);
      const route = hasClient
        ? this.browserRoute(source)
        : (this.storedRoute(personaInput?.route) ?? this.browserRoute(source));
      // Preserve exact provenance for future routine turns, even after request records expire.
      if (route.binding !== "unresolved") {
        this.chat.store.set(`persona-browser-input:${projection.thread.id}:${inputId}`, {
          sourceWorkId: source,
          route,
        });
        this.chat.store.set(
          `persona-browser-route-source:${projection.thread.id}:${source}`,
          route,
        );
      }
      return { route: routine ? { ...route, pinnedByRoutine: true } : route, assertSource };
    }
    if (routine) return { route: { binding: "unresolved", pinnedByRoutine: true }, assertSource };
    const environmentId = this.chat.rpc.runtime().environmentId;
    const runBound =
      run && environmentId
        ? actingFor(this.chat.store, {
            environmentId,
            threadId: projection.thread.id,
            runId: run.id,
          })
        : null;
    if (runBound?.route === "child") {
      if (runBound.stopped) throw new Error("The browser request's source has stopped.");
      await this.awaitRequestLink(runBound.originId, assertCurrent);
      if (this.chat.store.get(`stop:${runBound.originId}`))
        throw new Error("The browser request's source has stopped.");
      return { route: this.browserRoute(runBound.originId) };
    }
    const parentId = projection.thread.lineage.parentThreadId;
    const receipt = await this.receiptRoute(projection.thread.id, parentId ?? null, assertCurrent);
    if (receipt) return { route: receipt };
    const current = this.storedRoute(this.chat.store.get(`desktop-browser-thread:${projection.thread.id}`));
    if (current) return { route: current };
    // The parent's latest browser can belong to an entirely different request.
    if (parentId) return { route: { binding: "unresolved" } };
    return { route: { binding: "background", sourceWorkId: projection.thread.id, hostOnly: true } };
  }
  /** Each queued persona input retains its own requesting device, including late client links. */
  bindPersonaBrowser(threadId: string, messageId: string, sourceWorkId?: string, routineBrowserClientId?: string) {
    const inputKey = `persona-browser-input:${threadId}:${messageId}`;
    if (routineBrowserClientId) {
      this.chat.store.set(inputKey, { sourceWorkId, routineBrowserClientId });
      return;
    }
    const source =
      sourceWorkId ?? this.chat.store.get<string>(`persona-browser-source:${threadId}`);
    if (sourceWorkId) this.chat.store.set(`persona-browser-source:${threadId}`, sourceWorkId);
    if (source) {
      const current = this.browserRoute(source);
      const route =
        current.binding === "unresolved" && !this.chat.store.get(`work-client:${source}`)
          ? (this.storedRoute(
              this.chat.store.get(`persona-browser-route-source:${threadId}:${source}`),
            ) ?? current)
          : current;
      this.chat.store.set(inputKey, {
        sourceWorkId: source,
        route,
      });
      if (route.binding !== "unresolved")
        this.chat.store.set(`persona-browser-route-source:${threadId}:${source}`, route);
    } else
      this.chat.store.set(`desktop-browser-thread:${threadId}`, {
        binding: "unresolved",
      });
  }
  /**
   * A paired app posts its device link beside the socket send, so intake can dispatch the first
   * browser tool before that exact request's link lands. Wait briefly for it instead of refusing.
   * Only an unbound native user input of the live session that could still be linked qualifies.
   */
  private async awaitRequestLink(sourceWorkId: string, assertCurrent: () => void) {
    const store = this.chat.store;
    const linkable = () => {
      if (
        store.get(`work-client:${sourceWorkId}`) ||
        this.chat.engine?.workArea?.clientFor(sourceWorkId) ||
        store.get(`stop:${sourceWorkId}`) ||
        store.get(`input-client-refused:${sourceWorkId}`)
      )
        return false;
      const receipt = store.get(`provider-input:${sourceWorkId}`);
      const observedAt = Date.parse(receipt?.observedAt ?? "");
      return (
        receipt?.nativeClient === true &&
        receipt.kind === "user" &&
        receipt.sessionId === this.chat.session()?.id &&
        observedAt >= Date.now() - INPUT_LINK_WINDOW_MS
      );
    };
    // An app that predates the link never sends one: it pays one bounded wait per request.
    if (this.linkWaits.has(sourceWorkId) || !linkable()) return false;
    const deadline = Date.now() + INPUT_LINK_WAIT_MS;
    while (linkable() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      assertCurrent();
    }
    if (!linkable()) return true;
    this.linkWaits.add(sourceWorkId);
    throw new Error(
      "This request's device link has not reached the host yet. Retry this browser call in a moment; the request stays pending and no other computer's browser was used.",
    );
  }
  /** The hosting computer's browser, when the bound one is unresolved or offline. */
  private hostFallback() {
    try {
      return this.browsers?.backgroundClientId?.(true) ?? undefined;
    } catch {
      return undefined;
    }
  }
  private browserClient(route: BrowserRoute): string | null {
    if (route.binding === "device" && this.browsers?.available && !this.browsers.available(route.clientId)) {
      const host = this.hostFallback();
      if (host) return host;
    }
    // A scheduled routine has no requesting window, so its browser work uses the hosting browser.
    if (route.binding === "unresolved" && route.pinnedByRoutine) {
      const host = this.hostFallback();
      if (host) return host;
    }
    if (route.binding === "unresolved")
      throw new Error(
        "The requesting computer's Tot browser is unresolved: this request has no usable device binding. Ask the user to open Tot on the computer they want to use, then send this persona or task a message from that window to bind its browser. Keep only the browser step pending and continue it there. This is a browser routing problem, not a general tool failure: a read-only check of a public URL can still use native fetch or a direct GET with tot_terminal when available. This does not establish a site login problem; no other device was used.",
      );
    if (route.binding === "background") {
      const key = `background-browser-route:${route.sourceWorkId}`;
      const saved = this.storedRoute(this.chat.store.get(key));
      if (saved?.binding === "device") {
        // Scheduled work may reuse this choice across desktop replacements. Apply
        // the same host-only recovery as a direct device route, then keep that choice.
        const current = this.browserClient(saved);
        if (current && current !== saved.clientId)
          this.chat.store.set(key, { binding: "device", clientId: current });
        return current;
      }
      if (saved?.binding === "host") return null;
      // Throws without saving while the host browser is offline, so a later call can retry.
      const clientId = this.browsers?.backgroundClientId?.(route.hostOnly === true) ?? null;
      this.chat.store.set(
        key,
        clientId ? { binding: "device", clientId } : { binding: "host", clientId: null },
      );
      return clientId;
    }
    return route.binding === "device" ? route.clientId : null;
  }
  async childCall(
    claims: unknown,
    name: string,
    args: Record<string, unknown>,
    invocation?: Invocation,
  ) {
    const projectBot =
      isRecord(claims) &&
      typeof claims.threadId === "string" &&
      claims.threadId.startsWith("tot-project-bot:");
    const settle = projectBot && name === "t3_thread_organize";
    const cleanup = projectBot && name === worktreeCleanupTool.name;
    const applyWorker = projectBot && name === projectApplyWorkerTool.name;
    const previewCommand = projectBot && name === projectDevServerTool.name;
    const reset = projectBot && name === projectResetTool.name;
    const workers = projectBot && name === projectWorkersTool.name;
    const review = projectBot && name === reviewTool.name;
    const checkout = projectBot && name === projectCheckoutTool.name;
    const qaWait = projectBot && name === projectQaWaitTool.name;
    const workerControl = projectBot && name === projectWorkerControlTool.name;
    const answerQuestion = projectBot && name === projectWorkerQuestionTool.name;
    if (!nativeToolAllowed(name) && !settle && !cleanup && !applyWorker && !workers && !review && !checkout && !qaWait && !workerControl && !previewCommand && !reset && !answerQuestion)
      throw new Error(toolBoundaryMessage);
    const guard = invocation?.assertCurrent ?? this.invocationGuard(claims);
    if (invocation && invocation.claims !== claims)
      throw new Error("Mismatched native invocation.");
    const projection = invocation?.projection ?? (await this.childScope(claims, true));
    const activeRun = !isRecord(claims) ? undefined :
      projection.runs.findLast((run) => {
        const provider = projection.providerThreads.find(
          (item) => item.id === run.providerThreadId,
        );
        return (
          ["preparing", "starting", "running", "waiting"].includes(run.status) &&
          provider?.providerInstanceId === claims.providerInstanceId &&
          provider?.providerSessionId === claims.runtimeProviderSessionId
        );
      });
    const assertCurrent = () => {
      guard();
      if (
        !isRecord(claims) ||
        projection.thread.id !== claims.threadId ||
        !activeRun ||
        this.chat.store.get(`stopped-run:${activeRun.id}`) ||
        (name === BROWSER_ACT && !this.chat.synchronized)
      )
        throw new Error("The child provider session is no longer active.");
    };
    assertCurrent();
    if (name === "delegate_task") checkDelegateTarget(args);
    if (projectBot && name === CATALOG_TOOL && activeRun && isRecord(claims)) {
      const query = { ...args };
      const fresh = this.catalogs.takeFresh(query);
      return this.catalogs.read(
        JSON.stringify(["project", claims.environmentId, projection.thread.id, claims.mcpCredentialId]),
        activeRun.id, query, fresh,
        () => {
          assertCurrent();
          return this.client(claims).rpc("tools/call", {
            name, arguments: backendCatalogArgs(query),
          });
        },
      );
    }
    if (checkout) {
      const value = await this.workerWaits.record(projection.thread, args, assertCurrent);
      return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
    }
    if (qaWait) {
      const value = await this.workerWaits.recordQaWait(
        projection.thread,
        {
          threadId: typeof args.threadId === "string" ? args.threadId : "",
          runId: typeof args.runId === "string" ? args.runId : "",
          dependency: {
            host: typeof args.host === "string" ? args.host : "",
            deviceId: typeof args.deviceId === "string" ? args.deviceId : "",
            cacheKey: typeof args.cacheKey === "string" ? args.cacheKey : "",
          },
        },
        assertCurrent,
      );
      return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
    }
    if (projectBot && name === "task_status" &&
        projection.subagents.some(task => task.id === args.taskId && task.origin === "app_owned" && task.childThreadId)) {
      const value = projectWorkerReport(projection, args.taskId, this.chat.store,
        this.chat.requireSession().environmentId);
      if (value.workState === "waiting_for_resource")
        return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
    }
    if (answerQuestion && activeRun) {
      const { threadId, requestId, answers } = args;
      if (typeof threadId !== "string" || !threadId || typeof requestId !== "string" ||
          !requestId || !isRecord(answers))
        throw new Error("Provide the exact worker thread, pending question and answers.");
      const { store, rpc } = this.chat;
      const { environmentId } = this.chat.requireSession();
      const worker = await rpc.request("orchestration.getThreadProjection", { threadId });
      assertCurrent();
      const latest = worker.runs.findLast((run) => run.status !== "queued");
      const target = latest && workerOwner(this.chat, environmentId, worker.thread, latest.id, projection.thread.id);
      if (!target || !latest || worker.thread.id !== threadId)
        throw new Error("Choose an owned worker in this project.");
      const request = worker.runtimeRequests.find((item) => item.id === requestId &&
        item.kind === "user_input" && item.status === "pending");
      if (!request || projectDecisionRunId(worker, request) !== latest.id ||
          request.responseCapability.type === "not_resumable")
        throw new Error("Choose a pending user question on the worker's current run.");
      if (target.stopped || store.get(`stopped-run:${latest.id}`) ||
          continuationGate(store, target.originId) ||
          (target.taskId && continuationGate(store, target.taskId)) ||
          worker.runs.some((run) => run.status === "queued" && run.queueHeld) ||
          (terminalRunStatuses.has(latest.status) &&
            !(latest.status === "completed" && request.responseCapability.type === "message")))
        throw new Error("The worker's assignment is stopped, held or unavailable.");
      const sender = projectBotBinding(store, environmentId, projection, activeRun.id);
      const input = sender?.messageId;
      const userTurn = input && (input === activeRun.userMessageId ||
        projection.messages.some((message) => message.id === input && message.runId === activeRun.id)) &&
        store.get(`persona-request-kind:${projection.thread.id}:${input}`) === "user";
      // A follow-up can rebind the worker run without changing who received this question wake.
      const exactWake = sender?.route === "child" && sender.threadId === threadId &&
        isExactQuestionWake(projection, activeRun, threadId, requestId, sender.dispatch);
      if (!sender || sender.stopped || continuationGate(store, sender.originId) ||
          (sender.taskId && continuationGate(store, sender.taskId)) ||
          (!userTurn && !exactWake && ownerRequestId(store, sender.originId) !== ownerRequestId(store, target.originId)))
        throw new Error("A background response can answer only questions from its own assignment.");
      return this.client(claims).rpc("tools/call", {
        name, arguments: { threadId, requestId, answers },
      }, nativeTimeout(args));
    }
    if (projectBot && name === "t3_thread_wait")
      throw new Error(
        "The worker's result wakes this thread automatically. Use the dispatch roster for status, or refresh it with tot_project_workers when needed.",
      );
    if (reset && activeRun) {
      const env = this.chat.requireSession().environmentId;
      const threadId = projection.thread.id;
      const request = projectBotBinding(this.chat.store, env, projection, activeRun.id);
      const bot = this.chat.actAs?.threadOwner(threadId);
      const project = (await this.chat.rpc.projectSnapshot()).find((p) => p.id === projection.thread.projectId);
      const guardReview = (originId?: string) => {
        assertCurrent();
        const live = projectBotBinding(this.chat.store, env, projection, activeRun.id);
        if (!bot || this.chat.actAs?.threadOwner(threadId)?.id !== bot.id ||
            !project || bot.projectId !== project.id || !request || !live || live.stopped ||
            live.originId !== request.originId || this.chat.rpc.runtime().environmentId !== env ||
            this.chat.store.get(`stop:${live.originId}`) ||
            continuationGate(this.chat.store, live.originId) ||
            this.chat.store.get(`report-only:${live.originId}`) ||
            projection.thread.interactionMode === "plan" ||
            (originId && (this.chat.store.get(`stop:${originId}`) ||
              continuationGate(this.chat.store, originId))))
          throw new Error("This project cleanup is unavailable, stopped or held.");
      };
      guardReview();
      if (Object.keys(args).length) throw new Error("Reset uses the scope in the original message.");
      const authority = await resolveResetAuthority(this.chat, request, await this.childScope(claims, true), activeRun);
      const current = () => {
        guardReview();
        authority.assertCurrent();
        const ceilings = [this.chat.requireSession().selection.runtimeMode, this.chat.store.get("chat-access-ceiling")];
        if (projection.thread.runtimeMode !== "full-access" || ceilings.some((mode) => mode != null && mode !== "full-access"))
          throw new Error("Project reset requires full access.");
      };
      const refresh = async () => {
        const live = await this.childScope(claims, true);
        const binding = projectBotBinding(this.chat.store, env, live, activeRun.id);
        if (live.thread.runtimeMode !== "full-access" || live.thread.interactionMode === "plan" ||
            binding?.originId !== request?.originId || binding?.dispatch !== request?.dispatch ||
            !live.runs.some((r) => r.id === activeRun.id && r.providerThreadId === activeRun.providerThreadId &&
              ["preparing", "starting", "running", "waiting"].includes(r.status)) ||
            (await resolveResetAuthority(this.chat, binding, live, activeRun)).key !== authority.key)
          throw new Error("The project cleanup instruction changed.");
        current();
      };
      const value = await runProjectReset(this.chat, { environmentId: env, projectId: project!.id,
        root: project!.workspaceRoot, threadId }, authority, current, refresh);
      return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
    }
    if (previewCommand) {
      const project = (await this.chat.rpc.projectSnapshot()).find(
        (p) => p.id === projection.thread.projectId,
      );
      if (!project) throw new Error("Project unavailable.");
      if (args.action === "open") {
        const url = typeof args.url === "string" ? URL.parse(args.url) : null;
        if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
          throw new Error("Choose a verified project dev URL.");
        const preview = new URL(await this.chat.terminals.browserPreviewUrl(url.href, projection.thread.id, project.id));
        const pages = await this.chat.terminals.pages(undefined, new Set(), undefined, project.id);
        if (!pages.some((page) => URL.parse(page.url)?.origin === preview.origin))
          throw new Error("That server is not a running preview of this project. Check its terminal output and available pages.");
        assertCurrent();
        name = "tot_browser_open";
        args = { url: preview.href, open: true };
      } else {
        if (args.action !== "commands") throw new Error("Use commands or open.");
        assertCurrent();
        const result = { checkout: { root: project.workspaceRoot, defaultBranchSync: this.chat.store.get(`default-branch-sync:${project.id}`), terminal: "tot_terminal", ...await checkoutDevCommand(this.chat.store, project.id).catch(() => null), guidance: "Inspect the manifest and lockfile with tot_project_files. Use vp run dev for Vite+ and the declared manager for dependencies. Start the requested command with tot_terminal from this project." } };
        return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
      }
    }
    let correctionRun: string | undefined;
    if (review) {
      if (!activeRun) throw new Error("Review needs the active project request.");
      const { store } = this.chat;
      const env = this.chat.requireSession().environmentId;
      const origin = projectBotOriginRun(projection, activeRun.id);
      const family = new Set(origin && projectBotRuns(projection, origin.id).map(run => run.id));
      const task = projection.subagents.find(item => item.id === args.taskId &&
        item.threadId === projection.thread.id && item.runId && family.has(item.runId) &&
        item.status === "completed" && item.origin === "app_owned" && item.completionDelivery?.state !== "disposed");
      if (!task?.childThreadId) throw new Error("Choose a completed worker from this project request.");
      const worker = await this.chat.rpc.request("orchestration.getThreadProjection", { threadId: task.childThreadId });
      assertCurrent();
      const binding = projectBotBinding(store, env, projection, activeRun.id);
      const { thread } = worker;
      const run = worker.runs.at(-1);
      if (!binding || binding.stopped || continuationGate(store, binding.originId) ||
          this.chat.rpc.runtime().environmentId !== env || store.get(`closed-worker:${env}:${task.childThreadId}`) ||
          thread.id !== task.childThreadId || thread.projectId !== projection.thread.projectId ||
          thread.lineage.parentThreadId !== projection.thread.id || thread.lineage.relationshipToParent !== "subagent" ||
          thread.archivedAt || thread.deletedAt || run?.status !== "completed" || workerRunTaskId(worker, run) !== task.id ||
          store.get(`stopped-run:${run.id}`) || continuationGate(store, task.id) || hasPendingProjectDecision(worker, run.id))
        throw new Error("The worker result changed, is held or is outside this assignment.");
      if (args.action === "revise" && (thread.settledAt || thread.settledOverride === "settled" ||
          store.get(`report-only:${binding.originId}`) || projection.thread.interactionMode === "plan"))
        throw new Error("This worker cannot be continued automatically.");
      const decision = reviewResult(store, env, task, worker, run.id, projection, activeRun.id, args);
      if (decision.result)
        return { structuredContent: decision.result, content: [{ type: "text", text: JSON.stringify(decision.result) }] };
      // Reuse every normal send guard and V2 receipt, even on a retry after a lost response.
      correctionRun = run.id;
      name = "t3_thread_send";
      args = { threadId: thread.id, message: decision.correction, clientRequestId: createHash("sha256")
        .update(JSON.stringify(["outcome", env, task.id, run.id])).digest("hex").slice(0, 40) };
    }
    if (workers) {
      if ((args.view !== undefined && (args.view !== "activity" || Object.keys(args).length !== 1)) ||
          Object.keys(args).some((key) => key !== "view"))
        throw new Error("The worker list uses this project's identity.");
      if (!activeRun) throw new Error("The project bot run is no longer active.");
      const environment = this.chat.requireSession().environmentId;
      const request = projectBotBinding(this.chat.store, environment, projection, activeRun.id);
      const guardInventory = () => {
        assertCurrent();
        const current = projectBotBinding(this.chat.store, environment, projection, activeRun.id);
        if (!request || !current || current.originId !== request.originId || current.stopped ||
            this.chat.rpc.runtime().environmentId !== environment ||
            continuationGate(this.chat.store, current.originId))
          throw new Error("The project request for status inspection is unavailable, stopped or held.");
      };
      guardInventory();
      return this.projectWorkers(projection, guardInventory, args);
    }
    if (workerControl && isRecord(claims)) {
      const session = this.chat.requireSession();
      const invokingRunId = activeRun && activeRun.id;
      const readKey = (messageId: string) => JSON.stringify([
        session.id, session.epoch, projection.thread.id, invokingRunId, args.threadId, args.runId, messageId,
      ]);
      const continuation = args.action === "resume" || args.action === "follow-up";
      let directInput: string | undefined;
      const authorizeChange = async (
        exactRun = false, failedSelection?: ChatProjection["thread"]["modelSelection"], restartTaskId?: string,
      ) => {
        const current = continuation ? await this.childScope(claims, true) : projection;
        assertCurrent();
        const { run, sourceWorkId } = this.chat.personaCollaboration.owner(claims, current);
        if (run.id !== invokingRunId) throw new Error("The project request is no longer authorized to continue.");
        const environmentId = this.chat.requireSession().environmentId;
        const binding = projectBotBinding(
          this.chat.store,
          environmentId,
          current,
          run.id,
        );
        if (!binding || binding.stopped || continuationGate(this.chat.store, binding.originId) ||
            this.chat.store.get(`report-only:${binding.originId}`))
          throw new Error("The project request is no longer authorized to continue.");
        const messageId = binding.messageId ?? run.userMessageId;
        const kind = this.chat.store.get(`persona-request-kind:${current.thread.id}:${messageId}`);
        // A server completion is a new turn. Its text cannot grant authority, but
        // its task identity can resume the interrupted assignment without a quote.
        if (restartTaskId && args.action === "follow-up" && args.modelSelection === undefined &&
            (args.mode === undefined || args.mode === "auto")) {
          const input = current.messages.find(m => m.id === run.userMessageId && m.runId === run.id &&
            m.threadId === current.thread.id && m.createdBy === "agent" && m.creationSource === "server");
          const wake = input?.delegatedCompletion;
          const task = current.subagents.find(t => t.id === restartTaskId && t.origin === "app_owned" &&
            t.threadId === current.thread.id && t.childThreadId === args.threadId &&
            t.status === "completed" && t.completionDelivery?.state !== "disposed");
          if (wake && task && wake.parentRunId === task.runId && wake.taskIds.includes(task.id) &&
              !current.messages.some(m => m.runId === run.id && m.createdBy === "user")) {
            requireReviewed(this.chat.store, environmentId, task, String(args.runId));
            return { resumeAssignment: true };
          }
        }
        let userText: string | undefined;
        if (kind === "user" && sourceWorkId && messageId) {
          if (this.chat.store.get(`project-conversation:${messageId}`)) {
            // Direct project sends exist solely in the project thread. Only this bound,
            // server-recorded human message can authorize a change.
            userText = directProjectUserInput(current, run, messageId)?.text;
            if (userText) directInput = messageId;
            // A model change on a failed worker saves the selection without starting a run.
            // Keep that one continuation bound to its original human input across a steer.
            if (failedSelection && args.action === "follow-up" && args.mode !== "restart" &&
                userText && typeof args.evidence === "string" && !userText.includes(args.evidence.trim())) {
              const selection = JSON.stringify(normalizeModelSelection(failedSelection, this.chat.composerCatalog()));
              const sameModel = args.modelSelection === undefined ||
                JSON.stringify(normalizeModelSelection(args.modelSelection, this.chat.composerCatalog())) === selection;
              userText = sameModel ? earlierContinuationInstruction(
                this.chat.store, environmentId, current, run, messageId,
                (id) => this.failedModelChanges.get(readKey(id)) === selection, args.evidence, true,
              ) : undefined;
            }
            if (exactRun && args.modelSelection === undefined && args.mode !== "restart" && userText &&
                typeof args.evidence === "string" && !userText.includes(args.evidence.trim()))
              userText = earlierContinuationInstruction(this.chat.store, environmentId, current, run, messageId,
                (id) => this.workerControlReads.has(readKey(id)), args.evidence);
          } else {
            userText = this.chat.work(sourceWorkId)?.request;
            if (userText === undefined) {
              const mainId = this.chat.requireSession().threadId;
              const main = await this.chat.rpc.request("orchestration.getThreadProjection", { threadId: mainId });
              assertCurrent();
              if (main.thread.id === mainId)
                userText = main.messages.find((message) =>
                  message.id === sourceWorkId && message.threadId === mainId &&
                  message.role === "user" && message.createdBy === "user" && message.creationSource === "server",
                )?.text;
            }
          }
        }
        if (args.action === "wait-for-reset" && run.userMessageId !== messageId &&
            !projection.messages.some((m) => m.id === messageId && m.runId === run.id))
          throw new Error("Ask whether to resume at reset or continue on another model.");
        workerControlEvidence(userText, args.evidence);
        return { pauseOriginId: args.action === "pause" ? binding.originId : undefined };
      };
      const pauseOriginId = continuation || args.action === "read" || args.action === "list"
        ? undefined : (await authorizeChange()).pauseOriginId;
      const result = await controlProjectWorker(
        this.chat, args, assertCurrent, projection.thread.id, pauseOriginId, undefined,
        continuation ? authorizeChange : undefined,
      );
      if (args.action === "set-model" && directInput && result.status === "failed" &&
          "nextAction" in result && result.nextAction === "follow-up" && "modelSelection" in result) {
        const oldest = this.failedModelChanges.keys().next().value;
        if (this.failedModelChanges.size >= 128 && oldest !== undefined) this.failedModelChanges.delete(oldest);
        this.failedModelChanges.set(readKey(directInput), JSON.stringify(result.modelSelection));
      }
      if (args.action === "read" && activeRun && ["paused", "completed", "running"].includes(result.status) &&
          "supportsExactControl" in result && result.supportsExactControl && typeof args.runId === "string") {
        const binding = projectBotBinding(this.chat.store, session.environmentId, projection, activeRun.id);
        if (binding?.messageId && !binding.stopped) {
          const oldest = this.workerControlReads.values().next().value;
          if (this.workerControlReads.size >= 128 && oldest !== undefined) this.workerControlReads.delete(oldest);
          this.workerControlReads.add(readKey(binding.messageId));
        }
      }
      return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    if (applyWorker && activeRun) {
      const { threadId, expectedBranch, expectedHead, workerCommit } = args;
      if (Object.keys(args).length !== 4 || typeof threadId !== "string" ||
          typeof expectedBranch !== "string" || typeof expectedHead !== "string" || typeof workerCommit !== "string")
        throw new Error("Choose a completed worker and supply the exact local branch and commits.");
      const env = this.chat.requireSession().environmentId;
      const request = projectBotBinding(this.chat.store, env, projection, activeRun.id);
      const origin = projectBotOriginRun(projection, activeRun.id);
      const bot = this.chat.actAs?.threadOwner(projection.thread.id);
      const check = () => {
        assertCurrent();
        const live = projectBotBinding(this.chat.store, env, projection, activeRun.id);
        const ceilings = [this.chat.requireSession().selection.runtimeMode, this.chat.store.get("chat-access-ceiling")];
        if (!request || !live || live.originId !== request.originId || live.stopped ||
            this.chat.rpc.runtime().environmentId !== env ||
            this.chat.store.get(`stop:${live.originId}`) || continuationGate(this.chat.store, live.originId) ||
            this.chat.store.get(`report-only:${live.originId}`) ||
            projection.thread.interactionMode === "plan" || projection.thread.runtimeMode !== "full-access" ||
            ceilings.some((mode) => mode != null && mode !== "full-access"))
          throw new Error("Applying a worker result requires an active project request with full access.");
      };
      check();
      const family = new Set(origin && projectBotRuns(projection, origin.id).map((run) => run.id));
      const candidates = projection.subagents.filter((child) => child.childThreadId === threadId &&
        child.origin === "app_owned" && child.status === "completed" &&
        child.completionDelivery?.state !== "disposed" && child.runId && family.has(child.runId));
      if (!candidates.length) throw new Error("Choose a completed worker from this project request.");
      const [shell, worker] = await Promise.all([
        this.chat.rpc.shellSnapshot(),
        this.chat.rpc.request("orchestration.getThreadProjection", { threadId }),
      ]);
      const project = shell.projects.find((p) => p.id === projection.thread.projectId);
      const run = worker.runs.at(-1);
      const taskId = run && workerRunTaskId(worker, run);
      const root = project?.workspaceRoot;
      const path = worker.thread.worktreePath;
      if (!project || !root || !path || bot?.projectId !== project.id ||
          worker.thread.id !== threadId || worker.thread.projectId !== project.id ||
          worker.thread.lineage.parentThreadId !== projection.thread.id ||
          worker.thread.lineage.relationshipToParent !== "subagent" ||
          worker.thread.archivedAt || worker.thread.deletedAt || run?.status !== "completed" ||
          this.chat.store.get(`closed-worker:${env}:${threadId}`) ||
          !candidates.some((task) => task.id === taskId))
        throw new Error("The worker checkout or its completed run has changed.");
      requireReviewed(this.chat.store, env, candidates.find(task => task.id === taskId)!, run.id);
      if (shell.threads.some((thread) => thread.id !== projection.thread.id &&
          thread.projectId === project.id && thread.activeRunId &&
          resolve(thread.worktreePath ?? root) === resolve(root)))
        throw new Error("A worker is still using the main checkout. Keep the integrated commit and wait for that worker to finish.");
      const result = await applyLocalWorkerCommit({ root, worker: path, expectedBranch, expectedHead, workerCommit }, check);
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    }
    if (cleanup) {
      const { id: sessionId, environmentId } = this.chat.requireSession();
      const run = activeRun;
      const origin = run && projectBotOriginRun(projection, run.id);
      const binding = run && projectBotBinding(this.chat.store, environmentId, projection, run.id);
      if (
        !run ||
        !origin ||
        !binding ||
        binding.stopped ||
        continuationGate(this.chat.store, binding.originId)
      )
        throw new Error("Worktree cleanup needs the active project request.");
      const family = new Set(projectBotRuns(projection, origin.id).map((item) => item.id));
      const worker = projection.subagents.find(item => item.origin === "app_owned" &&
        item.childThreadId === args.threadId && item.status === "completed");
      if (!worker || typeof args.threadId !== "string")
        throw new Error("Choose a completed worker owned by this project bot.");
      // A later request can retry the same routine closeout as the automatic sweep.
      // It cannot borrow a different request's local integration or discard authority.
      const previousRequest = !worker.runId || !family.has(worker.runId);
      if (previousRequest) {
        const receipt = actingFor(this.chat.store, { environmentId, threadId: args.threadId });
        if (!receipt || receipt.stopped || receipt.route !== "child" || receipt.taskId !== worker.id ||
            receipt.projectId !== projection.thread.projectId || args.integrationThreadId || args.auto === false)
          throw new Error("Choose this request's worker or a settled assignment from this project bot.");
      }
      const result = await this.worktreeCleanup.offer(
        {
          sessionId,
          environmentId,
          originId: binding.originId,
          runId: run.id,
          projectId: projection.thread.projectId,
          parentThreadId: projection.thread.id,
          threadId: args.threadId,
          integrationThreadId:
            typeof args.integrationThreadId === "string" ? args.integrationThreadId : undefined,
          auto: typeof args.auto === "boolean" ? args.auto : undefined,
          previousRequest,
        },
        assertCurrent,
      );
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    }
    if (settle) {
      const children = projection.subagents.filter(
        (item) =>
          item.childThreadId === args.threadId &&
          item.origin === "app_owned" &&
          item.completionDelivery?.state !== "disposed" &&
          terminalRunStatuses.has(item.status),
      );
      const threadId = children[0]?.childThreadId;
      if (!["settle", "pin"].includes(String(args.action)) || !threadId)
        throw new Error("Choose a finished worker thread delegated by this project bot.");
      const current = await this.chat.rpc.request("orchestration.getThreadProjection", { threadId });
      const { thread } = current;
      const { environmentId } = this.chat.requireSession();
      if (
        thread.id !== threadId ||
        thread.projectId !== projection.thread.projectId ||
        thread.lineage.parentThreadId !== projection.thread.id ||
        thread.lineage.relationshipToParent !== "subagent" ||
        thread.deletedAt || thread.archivedAt ||
        this.chat.store.get(`closed-worker:${environmentId}:${threadId}`)
      )
        throw new Error("The live thread is outside this project assignment or was dismissed.");
      if (args.action === "settle") {
        const latestRunId = latestExecutedRun(current.runs)?.id ?? null;
        if (projectWorkerWait(this.chat.store, environmentId, { ...thread, latestRunId }))
          throw new Error("This worker's assignment is waiting for a resource.");
        const bot = this.chat.personaCollaboration.owner(
          claims as Record<string, unknown>,
          projection,
        );
        const origin = projectBotOriginRun(projection, bot.run.id);
        const latest = current.runs.at(-1);
        const taskId = latest && workerRunTaskId(current, latest);
        const family = new Set(origin && projectBotRuns(projection, origin.id).map((run) => run.id));
        if (
          !origin ||
          !bot.sourceWorkId ||
          continuationGate(this.chat.store, bot.sourceWorkId) ||
          !children.some((child) => (taskId === undefined || child.id === taskId) && child.runId && family.has(child.runId))
        )
          throw new Error("Settle only a worker from the active, unstopped project assignment.");
        const task = children.find(child => child.id === taskId);
        if (task && latest) requireReviewed(this.chat.store, environmentId, task, latest.id);
        const state = nativeSettlementState(current);
        if (state === "deferred")
          throw new Error("Keep this worker open while it has work, a pending decision, or a keep-active setting.");
        assertCurrent();
        if (continuationGate(this.chat.store, bot.sourceWorkId))
          throw new Error("The project assignment changed before settlement.");
        if (state === "ready")
          await this.chat.command({
            type: "thread.auto-settle",
            commandId: `tot:project-bot-settle:${threadId}:${current.thread.updatedAt}`,
            threadId,
            snapshotAt: current.thread.updatedAt,
            settledAt: new Date().toISOString(),
          });
        return {
          structuredContent: { threadId, status: "settled" },
          content: [{ type: "text", text: "Worker thread settled." }],
        };
      }
      if (nativeSettlementState(current) === "settled")
        throw new Error("A settled worker is read-only history.");
      if (!(await this.tools(claims)).some((tool) => tool.name === name))
        throw new Error("This provider session does not advertise thread settlement.");
      assertCurrent();
      return this.client(claims).rpc("tools/call", {
        name,
        arguments: { action: args.action, threadId },
      });
    }
    let workerReport: { clientRequestId: string; assertCurrent: () => void } | undefined;
    if (
      name === "t3_thread_send" &&
      !projectBot &&
      !projection.subagents.some((child) => child.childThreadId === args.threadId)
    ) {
      const parentId = projection.thread.lineage.parentThreadId;
      if (!parentId || args.threadId !== parentId ||
          projection.thread.lineage.relationshipToParent !== "subagent" ||
          this.chat.actAs?.threadOwner(parentId)?.projectId !== projection.thread.projectId ||
          !parentId.startsWith("tot-project-bot:"))
        throw new Error("Send only to your owning project bot or an accepted child of this thread.");
      const environmentId = this.chat.requireSession().environmentId;
      const owner = () => actingFor(this.chat.store, {
        environmentId, threadId: projection.thread.id, runId: activeRun?.id,
      }) ?? actingFor(this.chat.store, { environmentId, threadId: projection.thread.id });
      const accepted = owner();
      const assertReport = () => {
        const worker = owner();
        if (!worker || !accepted || worker.dispatch !== accepted.dispatch ||
            worker.originId !== accepted.originId || worker.route !== "child" ||
            worker.projectId !== projection.thread.projectId ||
            worker.stopped || continuationGate(this.chat.store, worker.originId))
          throw new Error("The owning project assignment is unavailable, stopped or held.");
      };
      assertReport();
      if (typeof args.message === "string" && activeRun)
        workerReport = {
          clientRequestId: createHash("sha256")
            .update(JSON.stringify([environmentId, projection.thread.id, activeRun.id, parentId, args.message, ...(args.projectUpdate || args.projectDiagnostic ? [args.projectUpdate ?? null, args.projectDiagnostic ?? null] : [])]))
            .digest("hex").slice(0, 40),
          assertCurrent: assertReport,
        };
    }
    let assertWorkerControl: (() => void) | undefined;
    if (projectBot && name === "task_cancel") {
      const task = projection.subagents.find((item) => item.id === args.taskId &&
        item.threadId === projection.thread.id && item.origin === "app_owned");
      if (!task?.childThreadId) throw new Error("Choose an owned worker assignment in this project.");
      const environmentId = this.chat.requireSession().environmentId;
      const worker = await this.chat.rpc.request("orchestration.getThreadProjection", {
        threadId: task.childThreadId,
      });
      assertCurrent();
      const run = worker.runs.findLast((item) => item.status !== "queued");
      if (!run || worker.thread.id !== task.childThreadId ||
          worker.thread.projectId !== projection.thread.projectId)
        throw new Error("Choose an owned worker assignment in this project.");
      assertWorkerControl = () => {
        const owner = workerOwner(this.chat, environmentId, worker.thread, run.id, projection.thread.id, false, worker.runs);
        // V2 cancels the whole child thread, including later queued work.
        if (worker.runs.some(item => (item === run || item.status === "queued") &&
            workerRunTaskId(worker, item) && workerRunTaskId(worker, item) !== task.id))
          throw new Error("The worker has another assignment. Use the exact current run or queued control.");
        const initial = actingFor(this.chat.store, { environmentId, threadId: worker.thread.id });
        if (!owner || (initial?.taskId !== task.id && owner.taskId !== task.id))
          throw new Error("Choose an owned worker assignment in this project.");
        if (owner.stopped || initial?.stopped || this.chat.store.get(`stopped-run:${run.id}`) ||
            continuationGate(this.chat.store, owner.originId) ||
            (initial && continuationGate(this.chat.store, initial.originId)) ||
            continuationGate(this.chat.store, task.id))
          throw new Error("The worker's assignment is stopped, held or unavailable.");
      };
      assertWorkerControl();
    }
    const operation = await this.operation(claims, name);
    if (!operation) throw new Error("This child session does not advertise that native tool.");
    if (operation === "t3_project_create") return this.registerProject(claims, args, assertCurrent);
    if (operation === "request_secret") {
      assertCurrent();
      return this.withSecretCard(projection.thread.id, activeRun ? activeRun.id : undefined, () =>
        this.client(claims).rpc("tools/call", { name: operation, arguments: args }, nativeTimeout(args, operation)));
    }
    if (!browserOperation(operation) && operation !== BROWSER_ACT) {
      const isProjectBot = projection.thread.id.startsWith("tot-project-bot:") && isRecord(claims);
      let delegate = isProjectBot && name === "delegate_task";
      let launchOperation = operation;
      let replacedThread: string | undefined;
      let followup = isProjectBot && name === "t3_thread_send";
      const bot =
        (delegate || followup) && isRecord(claims)
          ? this.chat.personaCollaboration.owner(claims, projection)
          : null;
      const afterCurrent = followup && (args.afterCurrent === true || args.mode === "queue");
      if (followup) {
        if (args.resumeRunId !== undefined)
          throw new Error("Use tot_worker_control with the user's exact resume instruction.");
        const worker = await this.chat.rpc.request("orchestration.getThreadProjection", {
          threadId: String(args.threadId),
        });
        const { thread, runs } = worker;
        if (thread.id === args.threadId && thread.id.startsWith("tot-project-bot:"))
          throw new Error("t3_thread_send steers your own workers. Use tot_project_assignment if the user explicitly asked that project a question or assigned it work.");
        if (
          thread.id !== args.threadId ||
          thread.projectId !== projection.thread.projectId ||
          thread.lineage.parentThreadId !== projection.thread.id ||
          thread.lineage.relationshipToParent !== "subagent" ||
          thread.archivedAt ||
          thread.deletedAt
        )
          throw new Error(
            "This worker is settled or unavailable. Use a fresh thread for new work.",
          );
        const latest = runs.findLast((run) => run.status !== "queued");
        if (correctionRun && (latest?.id !== correctionRun || latest.status !== "completed" ||
            thread.settledAt || thread.settledOverride === "settled"))
          throw new Error("The reviewed worker changed before correction.");
        if (!correctionRun && latest?.status === "completed" && activeRun) {
          const task = projection.subagents.find(item => item.id === workerRunTaskId(worker, latest));
          const origin = projectBotOriginRun(projection, activeRun.id);
          if (task && assignedOutcome(task.prompt) && origin &&
              projectBotRuns(projection, origin.id).some(run => run.id === task.runId))
            requireReviewed(this.chat.store, this.chat.requireSession().environmentId, task, latest.id);
        }
        const stop = latest && this.chat.store.get(`stopped-run:${latest.id}`);
        if (typeof stop === "object" && stop?.stopMode === "pause")
          throw new Error("The worker is paused. Use tot_worker_control to resume it when the user asks.");
        if (stop || this.chat.store.get(`closed-worker:${this.chat.requireSession().environmentId}:${thread.id}`))
          throw new Error("This worker is stopped or unavailable.");
        if (hasPendingProjectDecision(worker, latest?.id))
          throw new Error("The worker has a pending decision.");
        const queued = runs.filter((run) => run.status === "queued");
        if (queued.some((run) => run.queueHeld) || (queued.length && (!latest || terminalRunStatuses.has(latest.status))))
          throw new Error("The worker has held or queued work. No follow-up was sent.");
        const { store } = this.chat;
        const env = this.chat.requireSession().environmentId;
        const target = { environmentId: env, threadId: thread.id };
        const workerBindings = () => {
          const initial = actingFor(store, target);
          const binding = (latest && actingFor(store, { ...target, runId: latest.id })) ?? initial;
          return [initial, binding] as const;
        };
        assertWorkerControl = () => {
          if ((latest && store.get(`stopped-run:${latest.id}`)) ||
              store.get(`closed-worker:${env}:${thread.id}`) ||
              workerBindings().some((owner) => owner &&
                (owner.stopped || owner.projectId !== thread.projectId ||
                  continuationGate(store, owner.originId) ||
                  (owner.taskId && continuationGate(store, owner.taskId)))))
            throw new Error("The worker's assignment is stopped, held or unavailable.");
        };
        assertWorkerControl();
        const [, binding] = workerBindings();
        const retired = store.get<{ target: { projectId: string; threadIds: string[] } }>(
          `merged-worker-closeout:${env}:${thread.id}`,
        );
        // A completed delegation can outlive its Git checkout. Start through the normal
        // project launch path, never reopen history or replay a background notification.
        if (retired || thread.settledAt || thread.settledOverride === "settled") {
          const request = bot?.sourceWorkId;
          const input = bot && projectBotBinding(store, env, projection, bot.run.id)?.messageId;
          const direct = input && bot && (input === bot.run.userMessageId ||
            directProjectUserInput(projection, bot.run, input)) &&
            store.get(`persona-request-kind:${projection.thread.id}:${input}`) === "user";
          const merged = retired
            ? retired.target.projectId === thread.projectId && retired.target.threadIds.includes(thread.id)
            : thread.branch && thread.pullRequests?.some(pr => pr.source !== "stack-dismissed" &&
                pr.snapshot?.state === "merged" && pr.snapshot.headBranch === thread.branch);
          if (!merged || !direct || !binding || !request || continuationGate(store, request) ||
              thread.settledOverride === "active" || thread.pinnedAt || thread.activeRunId ||
              workerReviewPending(thread) || latest?.status !== "completed" || queued.length ||
              typeof args.message !== "string" || !args.message.trim())
            throw new Error("This worker is settled or unavailable. Use a fresh thread for new work.");
          if (correctionRun) throw new Error("Do not replace the reviewed owner.");
          const replacement = await this.operation(claims, "delegate_task");
          if (!replacement) throw new Error("This project cannot start a fresh worker.");
          replacedThread = thread.id;
          launchOperation = replacement;
          delegate = true;
          followup = false;
          args = {
            task: args.message, outcome: args.outcome,
            role: "implementation",
            ...(args.userEvidence ? { userEvidence: args.userEvidence } : {}),
            ...(args.attachmentNames ? { attachmentNames: args.attachmentNames } : {}),
            ...(args.projectDocuments ? { projectDocuments: args.projectDocuments } : {}),
            clientRequestId: createHash("sha256")
              .update(JSON.stringify(["merged-followup", env, projection.thread.id, request,
                thread.id, args.clientRequestId ?? (args.attachmentNames || args.projectDocuments || args.userEvidence
                  ? [args.message, args.userEvidence, args.attachmentNames, args.projectDocuments] : args.message)]))
              .digest("hex").slice(0, 40),
          };
        } else if (afterCurrent) {
          const request = bot?.sourceWorkId;
          if (!binding || !bot || !request || continuationGate(store, request))
            throw new Error("The project request or worker assignment is unavailable or held.");
          if (ownerRequestId(store, request) !== ownerRequestId(store, binding.originId)) {
            const sender = projectBotBinding(store, env, projection, bot.run.id);
            const input = sender?.messageId;
            const currentUserInput = input && (input === bot.run.userMessageId ||
              projection.messages.some(message => message.id === input && message.runId === bot.run.id)) &&
              store.get(`persona-request-kind:${projection.thread.id}:${input}`) === "user";
            if (!currentUserInput)
              throw new Error("A background handoff can queue work only on its own assignment.");
          }
        }
      }
      if (delegate && Array.isArray(args.integrationTaskIds)) {
        const { store } = this.chat;
        const environmentId = this.chat.requireSession().environmentId;
        const guards: Array<() => void> = [];
        for (const id of args.integrationTaskIds) {
          const task = projection.subagents.find(item => item.id === id && item.threadId === projection.thread.id &&
            item.origin === "app_owned" && item.status === "completed");
          if (!task?.childThreadId) throw new Error("Choose completed workers from this project lead.");
          const worker = await this.chat.rpc.request("orchestration.getThreadProjection", { threadId: task.childThreadId });
          assertCurrent();
          const latest = worker.runs.at(-1);
          if (worker.thread.id !== task.childThreadId || worker.thread.projectId !== projection.thread.projectId ||
              worker.thread.lineage.parentThreadId !== projection.thread.id || latest?.status !== "completed" ||
              workerRunTaskId(worker, latest) !== id)
            throw new Error("Use the latest reviewed result for integration.");
          guards.push(() => {
            const owner = workerOwner(this.chat, environmentId, worker.thread, latest.id, projection.thread.id, false, worker.runs);
            if (!owner || owner.stopped || (owner.taskId && owner.taskId !== id) ||
                store.get(`stopped-run:${latest.id}`) || store.get(`stop:${task.id}`) ||
                continuationGate(store, owner.originId) || continuationGate(store, task.id))
              throw new Error("An integration input is stopped, held or no longer owned by this project lead.");
            if (assignedOutcome(task.prompt)) requireReviewed(store, environmentId, task, latest.id);
          });
        }
        assertWorkerControl = () => { for (const guard of guards) guard(); };
      }
      assertCurrent();
      assertWorkerControl?.();
      workerReport?.assertCurrent();
      const pin = (delegate || followup) && bot?.sourceWorkId
        ? requestWorkflow(this.chat.store, bot.sourceWorkId)
        : null;
      const environmentId = bot ? this.chat.requireSession().environmentId : "";
      const roleKey = (id: string) => `project-worker-role:${environmentId}:${id}`;
      const assignment = delegate ? args.task : args.message;
      const role = delegate ? args.role : followup && typeof args.threadId === "string"
        ? this.chat.store.get(roleKey(args.threadId)) : undefined;
      const workflowRoute = pin && bot?.sourceWorkId && typeof assignment === "string"
        ? projectWorkerHapMode(pin, this.chat.work(bot.sourceWorkId)?.request ?? "", assignment, role)
        : "";
      const { timeoutMs: _wait, afterCurrent: _afterCurrent, outcome, projectDocuments,
        workerReference: _internal, workerInputId: _input, workerAssignmentSender: _sender, workerDocumentUnavailable: _missing, ...asyncArgs } = args;
      const plan = (delegate || followup) && outcome !== undefined && outcome !== "quick"
        ? checkedOutcome(outcome) : null;
      // Keep the task and outcome record independent of project reference material.
      const brief = (task: string) => plan ? outcomePrompt(plan, task) : task;
      const projectId = projection.thread.projectId;
      // Receipt replay must still work after the user removes a document.
      let documents = "";
      let unavailable = false;
      if (delegate || followup) {
        try {
          documents = projectContextBrief(this.chat.store, environmentId, projectId, { documents: projectDocuments, followup });
        } catch (error) {
          if (!(error instanceof ProjectDocumentUnavailable)) throw error;
          unavailable = true;
        }
      }
      const workerReference = (delegate || followup) ? [
        workflowRoute,
        delegate && plan && typeof args.task === "string" && workerMemoryBrief(this.chat.store, projectId, args.task),
        delegate && typeof args.task === "string" && workerProjectEvidence(this.chat.store, projectId, args.task),
        documents,
      ].filter(Boolean).join("\n\n") : "";
      const sourceBinding = bot && projectBotBinding(this.chat.store, environmentId, projection, bot.run.id);
      const workerInputId = sourceBinding?.messageId ??
        (delegate && !args.attachmentNames && !args.userEvidence ? bot?.run.userMessageId : undefined);
      if (delegate && (!bot?.sourceWorkId || !workerInputId))
        throw new Error("A worker needs the exact active project request.");
      const recipient = workerInputId && this.chat.actAs?.threadOwner(projection.thread.id);
      const source = workerInputId && recipient && projectId && !isProjectQuestion(this.chat.store, workerInputId)
        ? deliveredAssignmentSource(this.chat.store, {
            environmentId, projectId, botId: recipient.id, threadId: projection.thread.id, messageId: workerInputId,
          }) : undefined;
      const references = {
        ...(source ? { workerAssignmentSender: source.threadId } : {}),
        ...(unavailable ? { workerDocumentUnavailable: true } : {}),
        ...(workerInputId ? { workerInputId } : {}),
        ...(workerReference ? { workerReference } : {}),
      };
      const workerTarget = delegate && args.target === undefined && args.predecessorTaskId === undefined
        ? this.workerTarget(
            (activeRun?.userMessageId && directProjectUserInput(projection, activeRun, activeRun.userMessageId)?.text)
              || (bot?.sourceWorkId && this.chat.work(bot.sourceWorkId)?.request) || "",
            projection.thread.projectId,
          )
        : null;
      const forwarded =
        delegate && typeof args.task === "string"
          ? {
              ...asyncArgs,
              ...(workerTarget ? { target: workerTarget } : {}),
              mode: "async",
              clientRequestId: args.clientRequestId ?? delegateRequestId(String(workerInputId), {
                ...asyncArgs, mode: "async", outcome, projectDocuments,
              }),
              task: brief(args.task),
              ...references,
            }
          : workerReport
            ? { ...args, clientRequestId: args.clientRequestId ?? workerReport.clientRequestId }
            : name === "t3_thread_send"
              ? {
                  ...(followup ? asyncArgs : args),
                  ...references,
                  ...(followup && plan && typeof args.message === "string" ? { message: brief(args.message) } : {}),
                  mode: afterCurrent || args.mode === "queue" ? "queue" : "auto",
                  ...(followup && bot?.sourceWorkId && !args.clientRequestId && typeof args.message === "string"
                    ? { clientRequestId: createHash("sha256")
                        .update(JSON.stringify(args.attachmentNames || projectDocuments
                          ? [afterCurrent, bot.sourceWorkId, args.threadId, args.message, args.userEvidence, args.attachmentNames, projectDocuments]
                          : afterCurrent ? [bot.sourceWorkId, args.threadId, args.message] :
                          ["auto", bot.sourceWorkId, args.threadId, args.message, args.userEvidence ?? null]))
                        .digest("hex").slice(0, 40) }
                    : {}),
                }
              : name === "delegate_task"
                ? { ...args, clientRequestId: args.clientRequestId ?? delegateRequestId(String(activeRun?.id), args) }
                : args;
      const start = () =>
        this.client(claims).rpc(
          "tools/call",
          { name: launchOperation, arguments: forwarded },
          nativeTimeout(forwarded, launchOperation),
        );
      const result = launchOperation === "delegate_task"
        ? await confirmedDelegate(start, () => { assertCurrent(); assertWorkerControl?.(); })
        : (followup || workerReport) && forwarded.clientRequestId
          ? await confirmedThreadSend(start, () => {
              assertCurrent();
              assertWorkerControl?.();
              workerReport?.assertCurrent();
            }, args.threadId, !!workerReport)
          : await start();
      const receipt = result.structuredContent;
      if (bot && !result.isError && isRecord(receipt)) {
        const value = receipt;
        const threadId = delegate ? value.childThreadId : args.threadId;
        if (
          bot.sourceWorkId &&
          typeof threadId === "string" &&
          (delegate ? typeof value.taskId === "string" : typeof value.runId === "string")
        ) {
          if (delegate && typeof role === "string" && !this.chat.store.get(roleKey(threadId)))
            this.chat.store.set(roleKey(threadId), role);
          const originRunId = sourceBinding?.originRunId;
          bindActingFor(this.chat.store, {
            originId: bot.sourceWorkId,
            ...(originRunId ? { originRunId } : {}),
            route: "child",
            environmentId,
            threadId,
            ...(followup ? { runId: String(value.runId) } : {}),
            ...(typeof value.taskId === "string" ? { taskId: value.taskId } : {}),
            projectId: projection.thread.projectId,
            dispatch: `project-bot-delegate:${delegate ? value.taskId : value.runId}`,
          });
        }
        if (delegate && receipt.status === "running" && receipt.workState !== "result_available" && !receipt.next) {
          const launch = {
            ...receipt,
            ...(replacedThread ? { replacesThreadId: replacedThread } : {}),
            next: projectDelegateNext,
          };
          return { ...result, structuredContent: launch, content: [{ type: "text", text: JSON.stringify(launch) }] };
        }
      }
      if (replacedThread && !result.isError && isRecord(receipt))
        return { ...result, structuredContent: { ...receipt, replacesThreadId: replacedThread } };
      return result;
    }
    const threadId = projection.thread.id;
    const currentProjectRequest = () => projectBot && activeRun
      ? projectBotBinding(this.chat.store, this.chat.requireSession().environmentId, projection, activeRun.id)
      : null;
    const originId = currentProjectRequest()?.originId;
    const assertProjectCurrent = () => {
      assertCurrent();
      const origin = currentProjectRequest();
      if (origin?.stopped || origin?.originId !== originId)
        throw new Error("The project request is no longer active.");
    };
    const { route, assertSource } = await this.childBrowserRoute(projection, activeRun || undefined, assertProjectCurrent);
    const tabId = route.pinnedByRoutine ? undefined : browserTabTarget(operation, args);
    const retained = tabId ? this.browsers?.workerTabClient?.(threadId, tabId) : undefined;
    const hostTab = tabId && this.browsers?.ownsCreatedTab?.(null, threadId, tabId, threadId);
    const assertBrowserCurrent = () => {
      (assertSource ?? assertProjectCurrent)();
      if (projectBot && !originId && (retained || hostTab))
        throw new Error("The project request is no longer active.");
    };
    assertBrowserCurrent();
    return this.callBrowser(
      retained
        ? { binding: "device", clientId: retained }
        : hostTab
          ? { binding: "host", clientId: null }
          : route,
      projection,
      operation,
      args,
      (tool, input) =>
        this.client(claims).rpc(
          "tools/call",
          { name: tool, arguments: input },
          nativeTimeout(input),
        ),
      assertBrowserCurrent,
      await this.tools(claims),
      claims,
      operation === BROWSER_SCREENSHOT && activeRun ? activeRun.id : undefined,
    );
  }

  private async projectWorkers(projection: ChatProjection, assertCurrent: () => void, args: Record<string, unknown>) {
    const { threads } = await this.chat.rpc.shellSnapshot();
    assertCurrent();
    const environment = this.chat.requireSession().environmentId;
    const actAs = this.chat.actAs;
    if (!actAs) throw new Error("Project bot registration is unavailable.");
    const activity = projectActivity(this.chat.store, actAs, environment, projection.thread, threads);
    if (args.view === "activity")
      return { structuredContent: activity, content: [{ type: "text", text: JSON.stringify(activity) }] };
    const value = { workers: projectWorkerAssignments(projection, threads), activity };
    return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
  }

  /** Resolve native subagents through the exact project run that delegated each child. */
  async projectRequestOrigin(
    projection: ChatProjection,
    environmentId: string,
    runId: string,
  ) {
    const { store, rpc } = this.chat;
    const projectId = projection.thread.projectId;
    let current = projection;
    let acceptedRunId = runId;
    const seen = new Set<string>();
    while (!seen.has(current.thread.id) && seen.size < 16) {
      const thread = current.thread;
      let taskId: string | undefined;
      for (const runId of recoveryRunIds(current.runs, acceptedRunId)) {
        const run = current.runs.find(item => item.id === runId);
        if (run) taskId ??= workerRunTaskId(current, run);
        const binding = actingFor(store, { environmentId, threadId: thread.id, runId });
        if (binding && (!taskId || !binding.taskId || binding.taskId === taskId)) return binding;
      }
      const delegated = actingFor(store, { environmentId, threadId: thread.id });
      if (delegated?.route === "child" && delegated.projectId === projectId &&
          (!taskId || delegated.taskId === taskId)) return delegated;
      if (
        thread.id.startsWith("tot-project-bot:") &&
        this.chat.actAs?.threadOwner(thread.id)?.projectBot
      )
        return projectBotBinding(store, environmentId, current, acceptedRunId);
      const parentId = thread.lineage.parentThreadId;
      if (!parentId || thread.lineage.relationshipToParent !== "subagent") return null;
      seen.add(thread.id);
      current = await rpc.request("orchestration.getThreadProjection", { threadId: parentId });
      if (current.thread.id !== parentId || current.thread.projectId !== projectId) return null;
      const child = current.subagents.find(
        (item) => item.childThreadId === thread.id && item.threadId === parentId &&
          item.origin === "app_owned" && (!taskId || item.id === taskId),
      );
      if (!child?.runId) return null;
      if (store.get(`stopped-run:${child.runId}`))
        throw new Error("The parent assignment stopped.");
      // A follow-up can start before Tot receives its acceptance. Use the native
      // assignment's exact source instead of the previous thread owner or latest steer.
      if (typeof child.workerInputId === "string" && parentId.startsWith("tot-project-bot:")) {
        const source = actingFor(store, { environmentId, threadId: parentId, messageId: child.workerInputId });
        if (!source || source.projectId !== projectId || !this.chat.actAs?.threadOwner(parentId)?.projectBot ||
            child.completionDelivery?.state === "disposed" || store.get(`stop:${child.id}`)) return null;
        return { ...source, taskId: child.id };
      }
      acceptedRunId = child.runId;
    }
    return null;
  }

  /** Project workers keep native execution, but browser access retains the accepted request's device. */
  async projectBrowserCall(
    claims: unknown,
    projection: ChatProjection,
    name: string,
    args: Record<string, unknown>,
    assertCurrent: () => void,
    verify: () => Promise<void>,
    runId?: string,
  ) {
    const environmentId = this.chat.rpc.runtime().environmentId;
    const { browserComputer = "request", ...input } = args;
    if (browserComputer !== "request" && browserComputer !== "workerHost")
      throw new Error("Choose the requesting computer or the project worker host.");
    const operation = await this.operation(claims, name);
    if (!operation || (!browserOperation(operation) && operation !== BROWSER_ACT))
      throw new Error("This is not an available Tot browser operation.");
    const routes = new Map<string, BrowserRoute>();
    const sources: { workId: string; sourceId: string; route: BrowserRoute }[] = [];
    // The exact run's accepted dispatch names its request. A follow-up from another computer to
    // an existing worker therefore uses that follow-up's device, not an ambiguous thread history.
    const bound =
      runId && environmentId
        ? await this.projectRequestOrigin(projection, environmentId, runId)
        : null;
    if (bound?.route === "worker" || bound?.projectId) {
      if (
        bound.stopped ||
        (bound.route !== "worker" && continuationGate(this.chat.store, bound.originId)) ||
        (bound.projectId && bound.projectId !== projection.thread.projectId)
      )
        throw new Error(
          "This worker run's accepted request stopped or changed project. No other computer was used.",
        );
      if (runId && environmentId && browserComputer === "request" &&
          await this.awaitRequestLink(bound.originId, assertCurrent)) {
        const latest = await this.projectRequestOrigin(projection, environmentId, runId);
        if (latest?.originId !== bound.originId || latest?.dispatch !== bound.dispatch || latest.stopped)
          throw new Error("This worker run's accepted request changed or stopped. No other computer was used.");
      }
      const workId = bound.taskId ?? bound.originId;
      const route = this.browserRoute(bound.originId, workId);
      routes.set(JSON.stringify(route), route);
      sources.push({ workId, sourceId: bound.originId, route });
    }
    for (const work of sources.length ? [] : this.chat.store.all("work")) {
      if (this.chat.store.get(`stop:${work.id}`)) continue;
      for (const worker of this.chat.store.get(`workers:${work.id}`, [])) {
        if (
          worker.environmentId !== environmentId ||
          worker.threadId !== projection.thread.id ||
          worker.projectId !== projection.thread.projectId ||
          !worker.routingReceipt?.startsWith("native-mcp:")
        )
          continue;
        const receipt = this.chat.store.get(worker.routingReceipt as `native-mcp:${string}`);
        if (
          receipt?.phase !== "accepted" ||
          !receipt.native ||
          receipt.environmentId !== environmentId ||
          receipt.accepted?.threadId !== projection.thread.id ||
          !isRecord(receipt.source) ||
          typeof receipt.source.workId !== "string" ||
          !receipt.source.workId ||
          this.chat.store.get(`stop:${receipt.source.workId}`)
        )
          continue;
        const route = this.browserRoute(receipt.source.workId, work.id);
        routes.set(JSON.stringify(route), route);
        sources.push({ workId: work.id, sourceId: receipt.source.workId, route });
      }
    }
    const requestRoute = routes.size === 1 ? routes.values().next().value : undefined;
    const tabId = browserTabTarget(name, input);
    // A new device request keeps its own browser. An exact owned tab can still be continued
    // on its original computer, as can an unambiguous existing session with no device link.
    const retained =
      browserComputer === "request" && sources.length &&
      !sources.some(({ route }) => route.pinnedByRoutine) &&
      (tabId !== undefined || !requestRoute || requestRoute.binding === "unresolved")
        ? this.browsers?.workerTabClient?.(projection.thread.id, tabId)
        : undefined;
    if (!sources.length || (!retained && browserComputer === "request" && !requestRoute))
      throw new Error(
        "This worker has no unambiguous accepted browser computer. Send its task from the Tot window on the computer to use; no other browser was used.",
      );
    const current = () => {
      assertCurrent();
      if (bound?.runId && this.chat.store.get(`stopped-run:${bound.runId}`))
        throw new Error("The parent assignment stopped. No other computer was used.");
      if (
        !sources.some(
          (source) =>
            !this.chat.store.get(`stop:${source.workId}`) &&
            !this.chat.store.get(`stop:${source.sourceId}`) &&
            (retained ||
              JSON.stringify(this.browserRoute(source.sourceId, source.workId)) ===
                JSON.stringify(source.route)),
        )
      )
        throw new Error(
          "The worker's accepted browser computer changed or its request stopped. No other computer was used.",
        );
    };
    await verify();
    current();
    return this.callBrowser(
      browserComputer === "workerHost"
        ? { binding: "host", clientId: null }
        : retained
          ? { binding: "device", clientId: retained }
          : requestRoute!,
      projection,
      operation,
      input,
      async (tool, input) => {
        await verify();
        current();
        return this.client(claims).rpc(
          "tools/call",
          { name: tool, arguments: input },
          nativeTimeout(input),
        );
      },
      current,
      await this.tools(claims),
      claims,
      runId,
      true,
    );
  }

  private async callBrowser(
    route: BrowserRoute,
    projection: ChatProjection,
    operation: string,
    args: Record<string, unknown>,
    invoke: (
      tool: string,
      input: Record<string, unknown>,
    ) => Promise<Awaited<ReturnType<T3["rpc"]>>>,
    assertCurrent: () => void,
    tools: McpTool[],
    claims: unknown,
    runId?: string,
    visualByDefault = false,
  ) {
    const clientId = this.browserClient(route);
    if (operation === BROWSER_SIGN_IN)
      return this.requestBrowserSignIn(projection, claims, clientId, args, invoke, assertCurrent, runId);
    const scopeId = JSON.stringify(
      projection.runs
        .filter((run) =>
          ["preparing", "queued", "starting", "running", "waiting"].includes(run.status),
        )
        .map((run) => run.id)
        .sort(),
    );
    if (operation === BROWSER_ACT) {
      if (!this.browsers) throw new Error("Tot's browser router is unavailable on this host.");
      const plan = prepareBrowserAction(tools, args, visualByDefault);
      return runBrowserAction(
        plan,
        () => this.browsers!.pin(clientId, projection.thread.id, plan.tabId, undefined, assertCurrent, scopeId),
        assertCurrent,
        (tool, input) => invoke(tool, input).then(totBrowserResult),
      );
    }
    assertCurrent();
    if (!browserOperation(operation)) return invoke(operation, args);
    const browsers = this.browsers;
    if (!browsers) throw new Error("Tot's browser router is unavailable on this host.");
    if (isBrowserManagementOperation(operation))
      return browsers.manage(
        clientId,
        projection.thread.id,
        operation,
        args,
        assertCurrent,
        scopeId,
      );
    const input =
      visualByDefault && operation === "preview_snapshot" && args.includeImage === undefined
        ? { ...args, includeImage: true }
        : args;
    const thread = projection.thread;
    const projectLead = thread.id.startsWith("tot-project-bot:") ? thread.id :
      thread.lineage.relationshipToParent === "subagent" &&
        thread.lineage.parentThreadId?.startsWith("tot-project-bot:")
        ? thread.lineage.parentThreadId : undefined;
    const workerProject = projectLead ? thread.projectId : undefined;
    const capture = async (tool: string, input: Record<string, unknown>) =>
      totBrowserResult(
        clientId
          ? await browsers.call(
              clientId,
              projection.thread.id,
              tool,
              input,
              invoke,
              undefined,
              { scopeId, assertCurrent, workerProject, projectLead },
            )
          : await browsers.callHost(projection.thread.id, tool, input, invoke),
      );
    return operation === BROWSER_SCREENSHOT
      ? this.publishScreenshot(args, capture, assertCurrent, projection.thread.id, runId)
      : capture(operation, input);
  }

  private async publishScreenshot(
    args: Record<string, unknown>,
    capture: (
      tool: string,
      input: Record<string, unknown>,
    ) => Promise<Awaited<ReturnType<T3["rpc"]>>>,
    assertCurrent: () => void,
    threadId: string,
    runId?: string,
  ) {
    if (!runId) throw new Error("A live request is required to attach a screenshot.");
    const { tabId, caption } = args;
    if (tabId !== undefined && (typeof tabId !== "string" || !tabId.trim()))
      throw new Error("Give the exact browser tab ID or leave it out.");
    if (caption !== undefined && (typeof caption !== "string" || caption.length > 300))
      throw new Error("Use a screenshot caption of up to 300 characters.");
    const title = typeof caption === "string" ? caption.replace(/\s+/g, " ").trim() : "";
    const session = this.chat.requireSession();
    const guard = () => {
      assertCurrent();
      const current = this.chat.requireSession();
      if (
        current.id !== session.id ||
        current.epoch !== session.epoch ||
        current.threadId !== session.threadId
      )
        throw new Error("The requesting Tot conversation changed.");
    };
    guard();
    const post = this.chat.proofPost(guard);
    if (!post) throw new Error("The requesting Tot conversation is unavailable.");
    const result = await capture("preview_snapshot", {
      ...(tabId === undefined ? {} : { tabId }),
      save: true,
      includeImage: false,
    });
    if (result.isError) return result;
    guard();
    if (
      !isRecord(result.structuredContent) ||
      typeof result.structuredContent.screenshotPath !== "string"
    )
      throw new Error("The browser did not return a screenshot to attach.");
    const persona = this.chat.actAs?.threadOwner(threadId);
    const label = title || "Screenshot";
    const { directory } = this.chat.store;
    const messageId = await attachBrowserScreenshot(
      result.structuredContent.screenshotPath,
      persona ? `[[act-as:${persona.id}]]\n\n${label}` : label,
      [session.id, threadId, runId],
      post,
      join(directory, "provider", "workspace", "images"),
      directory,
    );
    if (persona) this.chat.store.set(`act-as-relay:${messageId}`, { id: persona.id, threadId });
    return {
      structuredContent: { messageId, attached: true },
      content: [{ type: "text", text: "Screenshot attached in the requesting Tot conversation." }],
    };
  }
  private async requestBrowserSignIn(
    projection: ChatProjection,
    claims: unknown,
    clientId: string | null,
    args: Record<string, unknown>,
    invoke: Parameters<NativeMcp["callBrowser"]>[4],
    assertCurrent: () => void,
    runId?: string,
    ownerId?: string,
  ) {
    const { tabId, kind, secretSelector, usernameSelector } = args;
    const selector = (value: unknown): value is string =>
      typeof value === "string" && value.trim().length > 0 && value.length <= 256;
    if (
      typeof tabId !== "string" || !tabId ||
      (kind !== undefined && kind !== "password" && kind !== "code") ||
      (usernameSelector !== undefined && !selector(usernameSelector)) ||
      Object.keys(args).some((key) => !["tabId", "kind", "secretSelector", "usernameSelector"].includes(key))
    ) throw new Error("Choose one owned tab and supply the sign-in field selectors.");

    const threadId = projection.thread.id;
    const provider = isRecord(claims) && projection.providerThreads.find(
      (item) => item.providerSessionId === claims.runtimeProviderSessionId &&
        item.providerInstanceId === claims.providerInstanceId,
    );
    const active = (run: ChatProjection["runs"][number]) =>
      !!provider && run.providerThreadId === provider.id &&
      ["running", "waiting"].includes(run.status) && !this.chat.store.get(`stopped-run:${run.id}`);
    const run = projection.runs.find((item) => (!runId || item.id === runId) && active(item));
    if (!run || !this.browsers?.ownsCreatedTab(clientId, threadId, tabId, ownerId ?? threadId))
      throw new Error("Open the sign-in page in your own tab during the active run.");

    assertCurrent();
    const lease = await this.browsers.pin(clientId, threadId, tabId, ownerId);
    const onTab = async (operation: string, input: Record<string, unknown>) => {
      assertCurrent();
      const result = await lease.run(operation, input, invoke);
      return !result.isError && isRecord(result.structuredContent) ? result.structuredContent : null;
    };
    const status = await onTab("preview_status", {});
    if (lease.openPrivateSignIn) {
      if (!status || typeof status.url !== "string" || status.loading)
        throw new Error("Wait for the sign-in page to finish loading.");
      const url = new URL(status.url);
      if (url.protocol !== "https:" || url.username || url.password)
        throw new Error("Open the secure sign-in page first.");
      const open = lease.openPrivateSignIn;
      const result = await this.browserSignIns.ask(threadId, {
        origin: url.origin, title: projection.thread.title, kind: kind ?? "password", username: false, handoff: true,
      }, async (_, assertAccess) => {
        const latest = await this.chat.rpc.request("orchestration.getThreadProjection", { threadId });
        if (!latest.runs.some(item => item.id === run.id && active(item))) return false;
        assertCurrent();
        assertAccess();
        return open(url.href);
      });
      return { content: [{ type: "text" as const, text: JSON.stringify({ status: result }) }] };
    }
    if (!kind || !selector(secretSelector))
      throw new Error("Supply the sign-in kind and secure form selector for this browser.");
    const control = status && isRecord(status.control) ? status.control : null;
    if (!status || typeof status.url !== "string" || control?.owner !== "agent" ||
      !control.ownedByCaller || typeof control.generation !== "number" || status.loading)
      throw new Error("The sign-in page is not ready in your tab. Inspect it again.");
    const url = new URL(status.url);
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error("Use the sign-in page directly for this address.");
    const target: Parameters<typeof signInExpression>[0] = {
      url: url.href, kind, secretSelector, usernameSelector,
    };
    const documentStart = (await onTab("preview_evaluate", { expression: signInExpression(target) }))?.value;
    if (typeof documentStart !== "number")
      throw new Error("This page has no matching secure POST sign-in form. Ask the user to sign in in the browser.");

    const result = await this.browserSignIns.ask(
      threadId,
      { origin: url.origin, title: projection.thread.title, kind, username: !!usernameSelector },
      async (values, assertAccess) => {
        assertCurrent();
        const latest = await this.chat.rpc.request("orchestration.getThreadProjection", { threadId });
        if (
          latest.thread.id !== threadId ||
          !latest.runs.some((item) => item.id === run.id && active(item)) ||
          !this.browsers!.ownsCreatedTab(clientId, threadId, tabId, ownerId ?? threadId)
        ) return false;
        const page = await onTab("preview_status", {});
        const current = page && isRecord(page.control) ? page.control : null;
        if (!page || page.url !== url.href || current?.owner !== "agent" ||
          !current.ownedByCaller || current.generation !== control.generation || page.loading)
          return false;
        assertAccess();
        // Validate the user grant immediately before the private call. Only this fixed script,
        // with its exact page check, receives the submitted values.
        return (await onTab("preview_evaluate", {
          expression: signInExpression({ ...target, documentStart }, values),
        }))?.value === true;
      },
    );
    return { content: [{ type: "text" as const, text: JSON.stringify({ status: result }) }] };
  }
  private async registerProject(
    claims: unknown,
    args: Record<string, unknown>,
    assertCurrent: () => void,
  ) {
    if (typeof args.workspaceRoot !== "string" || !isAbsolute(args.workspaceRoot))
      throw new Error("Give the exact absolute project folder on the Tot host as workspaceRoot.");
    const runtime = this.chat.rpc.runtime();
    const connection = this.chat.worker.connection();
    if (connection?.owner !== "tot" || connection.environmentId !== runtime.environmentId)
      throw new Error("Tot-owned project registration is not ready on this host.");
    const workspaceRoot = await realpath(args.workspaceRoot).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return args.workspaceRoot as string;
        throw error;
      },
    );
    if (workspaceRoot === (await realpath(runtime.workspace)))
      throw new Error("Tot's private conversation workspace cannot be a project.");
    assertCurrent();
    if (
      this.chat.worker.connection()?.environmentId !== connection.environmentId ||
      this.chat.worker.connection()?.owner !== "tot"
    )
      throw new Error("The Tot project environment changed before registration.");
    const result = await this.client(claims).rpc(
      "tools/call",
      {
        name: "t3_project_create",
        arguments: args,
      },
      nativeTimeout(args),
    );
    assertCurrent();
    if (result.isError) return result;
    // Registration has already succeeded. A discovery outage must not invite another create.
    try {
      if (
        this.chat.worker.connection()?.environmentId !== connection.environmentId ||
        this.chat.worker.connection()?.owner !== "tot"
      )
        throw new Error("The project list's environment changed.");
      await this.chat.worker.discover();
    } catch {
      return {
        ...result,
        content: [
          ...(result.content ?? []),
          {
            type: "text",
            text: "Project registered. The project list refresh is pending; refresh discovery, do not create it again.",
          },
        ],
      };
    }
    assertCurrent();
    this.chat.notify(["discovery", "agents"]);
    return result;
  }
  observeChild(child: ChatSubagent, sourceWorkId: string) {
    const session = this.chat.requireSession();
    if (child.origin !== "app_owned" || child.threadId !== session.threadId || !child.childThreadId)
      return;
    const key = `chat-child-receipt:${child.id}`;
    const prior = this.chat.store.get<ChildReceipt>(key);
    if (
      prior &&
      (prior.sessionId !== session.id ||
        prior.environmentId !== session.environmentId ||
        prior.threadId !== session.threadId ||
        prior.childThreadId !== child.childThreadId)
    )
      return;
    const receipt: ChildReceipt = prior ?? {
      taskId: child.id,
      childThreadId: child.childThreadId,
      sessionId: session.id,
      environmentId: session.environmentId,
      threadId: session.threadId,
      sourceWorkId,
      ...(child.runId ? { parentRunId: child.runId } : {}),
    };
    if (child.status === "completed" && child.result !== null)
      receipt.projectionResult = child.result;
    this.chat.store.set(key, receipt);
  }
  requestChildren(workId: string) {
    const session = this.chat.requireSession();
    const rows = this.chat.store.db
      .prepare(
        "SELECT value FROM settings WHERE key LIKE 'chat-child-receipt:%' AND json_extract(value, '$.sourceWorkId')=? AND json_extract(value, '$.sessionId')=? AND json_extract(value, '$.environmentId')=? AND json_extract(value, '$.threadId')=? LIMIT 21",
      )
      .all(workId, session.id, session.environmentId, session.threadId);
    return {
      items: rows.slice(0, 20).map((row) => {
        const child = JSON.parse(String(row.value)) as ChildReceipt;
        return { taskId: child.taskId, childThreadId: child.childThreadId };
      }),
      hasMore: rows.length > 20,
    };
  }
  completionWorkIds(taskIds: string[]) {
    const session = this.chat.requireSession();
    return [
      ...new Set(
        taskIds.flatMap((taskId) => {
          const receipt = this.chat.store.get<ChildReceipt>(`chat-child-receipt:${taskId}`);
          return receipt &&
            receipt.sessionId === session.id &&
            receipt.environmentId === session.environmentId &&
            receipt.threadId === session.threadId
            ? [receipt.sourceWorkId]
            : [];
        }),
      ),
    ];
  }
  /** Reading a retained result grants no execution or delegation authority. */
  async retainedResult(
    claims: unknown,
    args: Record<string, unknown>,
    _binding?: CoordinatorBinding,
  ) {
    const session = this.chat.requireSession();
    const taskId = args.taskId;
    if (typeof taskId !== "string" || !taskId)
      throw new Error("Select the exact retained child task ID.");
    const receipt = this.chat.store.get<ChildReceipt>(`chat-child-receipt:${taskId}`);
    const owner = session;
    if (
      !receipt ||
      receipt.taskId !== taskId ||
      !isRecord(claims) ||
      claims.environmentId !== session.environmentId ||
      claims.threadId !== session.threadId ||
      !owner ||
      receipt.sessionId !== owner.id ||
      receipt.environmentId !== owner.environmentId ||
      receipt.threadId !== owner.threadId
    )
      throw new Error("This child result does not belong to the authorized Tot conversation.");

    if (receipt.result) {
      const result = receipt.result;
      return isRecord(result) && isRecord(result.structuredContent)
        ? {
            ...result,
            structuredContent: { ...result.structuredContent, sourceWorkId: receipt.sourceWorkId },
          }
        : result;
    }
    const running = this.resultReads.get(taskId);
    if (running) return running;
    const read = this.readChildResult(claims, args, receipt).finally(() =>
      this.resultReads.delete(taskId),
    );
    this.resultReads.set(taskId, read);
    return read;
  }
  async readChildResult(claims: unknown, args: Record<string, unknown>, receipt: ChildReceipt) {
    const taskId = receipt.taskId;
    let result;
    try {
      result = await this.client(claims).rpc(
        "tools/call",
        { name: "task_status", arguments: args },
        nativeTimeout(args),
      );
    } catch (error) {
      if (receipt.projectionResult === undefined) throw error;
      // A saved result remains readable during reconnect. Do not claim a delivery acknowledgment.
      return {
        content: [{ type: "text", text: receipt.projectionResult }],
        structuredContent: {
          taskId,
          childThreadId: receipt.childThreadId,
          status: "completed",
          summary: receipt.projectionResult,
          sourceWorkId: receipt.sourceWorkId,
          deliveryAcknowledged: false,
        },
      };
    }
    const value = isRecord(result.structuredContent) ? result.structuredContent : null;
    if (value?.taskId !== taskId || value.childThreadId !== receipt.childThreadId)
      throw new Error("The retained child result identity changed.");
    if (
      value.status === "completed" &&
      value.hasPendingChildRuns === false &&
      value.hasPendingQuestion === false
    )
      this.chat.store.set(`chat-child-receipt:${taskId}`, {
        ...receipt,
        result,
        resultRetainedAt: new Date().toISOString(),
      });
    return { ...result, structuredContent: { ...value, sourceWorkId: receipt.sourceWorkId } };
  }
  /** The calling coordinator run is this chat session's and still running. */
  private async assertLiveTurn(binding: CoordinatorBinding, verified?: ChatProjection) {
    const session = this.chat.requireSession();
    const projection =
      verified ??
      (await this.chat.rpc.request("orchestration.getThreadProjection", {
        threadId: session.threadId,
      }));
    const run = projection.runs.find((item) => item.id === binding.coordinatorRunId);
    if (
      projection.thread.id !== session.threadId ||
      !run ||
      ["completed", "failed", "interrupted", "cancelled"].includes(run.status)
    )
      throw new Error("The Tot Chat source run is no longer live.");
  }
  async call(
    binding: CoordinatorBinding,
    claims: unknown,
    name: string,
    args: Record<string, unknown>,
    invocation?: Invocation,
  ) {
    if (!nativeToolAllowed(name)) throw new Error(toolBoundaryMessage);
    if (name === "t3_thread_send") {
      // Any accepted request of this conversation may continue its own private child, including
      // after a provider switch. The send acts under the current request's own authority; earlier
      // runs keep the request that started them.
      const session = this.chat.requireSession();
      const accepted = this.chat.store.db
        .prepare(
          "SELECT 1 FROM settings WHERE key GLOB 'chat-child-receipt:*' AND json_extract(value,'$.childThreadId')=? AND json_extract(value,'$.environmentId')=? AND json_extract(value,'$.threadId')=? AND json_extract(value,'$.accepted')=1 LIMIT 1",
        )
        .get(
          typeof args.threadId === "string" ? args.threadId : "",
          session.environmentId,
          session.threadId,
        );
      if (!accepted)
        throw new Error(
          "The follow-up was not sent: that thread is not an accepted private child of this conversation. No existing work was stopped. Project work uses worker_t3_thread_send.",
        );
    }
    if (name === "task_status") return this.retainedResult(claims, args, binding);
    if (name === "task_cancel") {
      const session = this.chat.requireSession();
      const receipt = this.chat.store.get<ChildReceipt>(`chat-child-receipt:${args.taskId}`);
      const owner = receipt && actingFor(this.chat.store, {
        environmentId: session.environmentId, threadId: receipt.childThreadId,
      });
      if (!receipt?.accepted || receipt.taskId !== args.taskId || receipt.sessionId !== session.id ||
          receipt.environmentId !== session.environmentId || receipt.threadId !== session.threadId ||
          !owner || owner.stopped || owner.route !== "child" || owner.originId !== receipt.sourceWorkId ||
          continuationGate(this.chat.store, owner.originId))
        throw new Error("Choose the current, unheld private child assignment of this conversation.");
    }
    if (this.chat.store?.get(`report-only:${binding.sourceWorkId}`))
      throw new Error("This pending report permits visible delivery only.");
    const authority = this.chat.source(binding);
    if (invocation && (invocation.claims !== claims || invocation.binding !== binding))
      throw new Error("Mismatched native invocation.");
    const guard =
      invocation?.assertCurrent ?? (name === BROWSER_ACT ? this.invocationGuard(claims) : () => {});
    // Browser tools act on this computer's tabs, not on a task. A live turn of the current chat may
    // use them after the task it answers for has finished, as when it opens a finished worker's
    // preview. Only that one refusal is waived, and only while the turn is still running.
    const browserTool = name === BROWSER_ACT || name.startsWith(TOT_BROWSER_PREFIX);
    let taskless = false;
    const assertCurrent = () => {
      guard();
      try {
        authority.assertCurrent();
      } catch (error) {
        if (!browserTool || name === BROWSER_SIGN_IN ||
          !(error instanceof Error) || error.message !== NO_OWNERSHIP_TRANSFER)
          throw error;
        taskless = true;
      }
    };
    assertCurrent();
    await browserTiming("verification", async () => {
      if (taskless) await this.assertLiveTurn(binding, invocation?.projection);
      else await authority.verify(invocation?.projection);
    });
    const operation = await this.operation(claims, name);
    if (!operation)
      throw new Error(
        "Tot Code does not advertise this native tool for the current provider session.",
      );
    assertCurrent();
    if (operation === "t3_project_create") return this.registerProject(claims, args, assertCurrent);
    const forwarded = { ...args };
    applySpecialist(this.chat.store, name, forwarded);
    if (name === "delegate_task") {
      checkDelegateTarget(forwarded);
      forwarded.clientRequestId ??= delegateRequestId(binding.workId, args);
    }
    if (name === "delegate_task" && forwarded.target === undefined && forwarded.predecessorTaskId === undefined) {
      const target = this.workerTarget(this.chat.work(binding.sourceWorkId ?? binding.workId)?.request ?? "");
      if (target) forwarded.target = target;
    }
    if (name === "delegate_task" && typeof forwarded.task === "string")
      forwarded.task += `\n\n${privateWorkflowGuidance(requestWorkflow(this.chat.store, binding.workId))}\n\n${DELEGATED_HANDOFF}`;
    if (name === "t3_thread_send" && typeof forwarded.message === "string") {
      forwarded.mode = "auto";
      forwarded.clientRequestId ??= delegateRequestId(binding.workId, args);
      forwarded.message += `\n\n${privateWorkflowGuidance(requestWorkflow(this.chat.store, binding.workId))}`;
    }
    const freshCatalog = name === CATALOG_TOOL && this.catalogs.takeFresh(forwarded);
    const sourceWorkId = binding.sourceWorkId ?? binding.workId;
    const usesBrowser = operation === BROWSER_ACT || browserOperation(operation);
    if (usesBrowser) await this.awaitRequestLink(sourceWorkId, assertCurrent);
    const route = this.browserRoute(sourceWorkId, binding.workId);
    if (usesBrowser && route.binding === "unresolved" &&
        this.chat.store.get(`work-kind:${sourceWorkId}`) === "persona-message")
      throw new Error("This notification has no browser of its own. Have the persona retry in its original thread. The notification cannot determine whether the persona’s browser is connected.");
    const browserId = usesBrowser ? this.browserClient(route) : null;
    const sessionThread = this.chat.requireSession().threadId;
    this.chat.store.set(`desktop-browser-thread:${sessionThread}`, route);
    const invoke = (tool: string, input: Record<string, unknown>) =>
      this.client(claims).rpc("tools/call", { name: tool, arguments: input }, nativeTimeout(input, tool));
    if (operation === "request_secret")
      return this.withSecretCard(sessionThread, binding.coordinatorRunId, () => invoke(operation, forwarded));
    if (name === CATALOG_TOOL)
      return this.catalogs.read(
        `native:${isRecord(claims) ? `${claims.environmentId}:${claims.mcpCredentialId}` : ""}`,
        binding.coordinatorRunId,
        forwarded,
        freshCatalog,
        async () =>
          invoke(
            operation,
            backendCatalogArgs(
              forwarded,
              (await this.tools(claims)).find((tool) => tool.name === operation),
            ),
          ),
      );
    // Direct conversation turns can resume their own completed input's tab. Focused work, pinned
    // routines and unfinished requests keep their separate browser scope.
    const canResume = sourceWorkId === binding.workId && !route.pinnedByRoutine
      ? (ownerId: string) => {
          const work = this.chat.store.all("work", "id=?", ownerId)[0];
          return work?.thread_id === sessionThread && work.status === "completed" &&
            this.chat.store.get(`chat-retained-request:${ownerId}`)?.status !== "pending" &&
            !continuationGate(this.chat.store, ownerId);
        }
      : undefined;
    const tabOwner = (tabId: unknown) => {
      if (typeof tabId === "string") {
        if (sourceWorkId !== binding.workId &&
            this.browsers!.ownsCreatedTab(browserId, sessionThread, tabId, sourceWorkId))
          return sourceWorkId;
        if (canResume)
          this.browsers!.resumeTab?.(browserId, sessionThread, tabId, binding.workId, canResume);
      }
      return binding.workId;
    };
    if (operation === BROWSER_SIGN_IN) {
      const projection = invocation?.projection ??
        (await this.chat.rpc.request("orchestration.getThreadProjection", { threadId: sessionThread }));
      return this.requestBrowserSignIn(
        projection, claims, browserId, forwarded, invoke, assertCurrent,
        binding.coordinatorRunId, tabOwner(forwarded.tabId),
      );
    }
    // A sign-in blocker needs this turn's own browser evidence: a page read or an exact error.
    const noteBrowserCheck = (error: string | null) =>
      this.chat.store.set(`browser-check:${binding.coordinatorRunId}`, {
        at: new Date().toISOString(),
        operation,
        error: error?.slice(0, 500) ?? null,
      });
    const scopeId = JSON.stringify([binding.workId, binding.coordinatorRunId]);
    if (operation === BROWSER_ACT) {
      if (!this.browsers) throw new Error("Tot's browser router is unavailable on this host.");
      const plan = prepareBrowserAction(await this.tools(claims), forwarded);
      try {
        const acted = await runBrowserAction(
          plan,
          () => this.browsers!.pin(browserId, sessionThread, plan.tabId, tabOwner(plan.tabId), assertCurrent, scopeId),
          assertCurrent,
          (tool, input) => invoke(tool, input).then(totBrowserResult),
        );
        noteBrowserCheck(null);
        return acted;
      } catch (error) {
        noteBrowserCheck(error instanceof Error ? error.message : String(error));
        throw error;
      }
    }
    if (browserOperation(operation) && !this.browsers)
      throw new Error("Tot's browser router is unavailable on this host.");
    if (isBrowserManagementOperation(operation))
      return this.browsers!.manage(
        browserId,
        sessionThread,
        operation,
        forwarded,
        assertCurrent,
        scopeId,
        tabOwner(forwarded.tabId),
      );
    const capture = async (tool: string, input: Record<string, unknown>) =>
      totBrowserResult(
        browserId
          ? await this.browsers!.call(
              browserId,
              sessionThread,
              tool,
              input,
              invoke,
              tabOwner(input.tabId),
              { scopeId, assertCurrent },
              sourceWorkId,
              canResume,
            )
          : await this.browsers!.callHost(
              sessionThread,
              tool,
              input,
              invoke,
              tabOwner(input.tabId),
              sourceWorkId,
              canResume,
            ),
      );
    if (operation === BROWSER_SCREENSHOT)
      return this.publishScreenshot(
        forwarded,
        capture,
        assertCurrent,
        sessionThread,
        binding.coordinatorRunId,
      );
    const result = browserOperation(operation)
      ? await capture(operation, forwarded)
      : name === "delegate_task"
        ? await confirmedDelegate(() => invoke(operation, forwarded), assertCurrent)
        : name === "t3_thread_send"
          ? await confirmedThreadSend(() => invoke(operation, forwarded), assertCurrent, args.threadId)
          : await invoke(operation, forwarded);
    if (["preview_open", "preview_navigate", "preview_snapshot"].includes(operation))
      noteBrowserCheck(result.isError ? JSON.stringify(result.content ?? "").slice(0, 500) : null);
    if (name === "t3_thread_send" && !result.isError && isRecord(result.structuredContent)) {
      const value = result.structuredContent;
      if (value.threadId === args.threadId && typeof value.runId === "string") {
        const session = this.chat.requireSession();
        const childThreadId = value.threadId as string;
        this.chat.store.transaction(() => {
          const owner = {
            originId: binding.workId,
            route: "child" as const,
            environmentId: session.environmentId,
            threadId: childThreadId,
          };
          bindActingFor(this.chat.store, {
            ...owner,
            runId: value.runId as string,
            dispatch: `chat-child-send:${value.runId}`,
          });
          // The thread slot names the latest accepted request, which later runs inherit.
          bindActingFor(this.chat.store, { ...owner, dispatch: `chat-child-send:${value.runId}` });
          if (typeof value.taskId === "string") {
            const key = `chat-child-receipt:${value.taskId}` as const;
            const prior = this.chat.store.get<ChildReceipt>(key);
            if (!prior)
              this.chat.store.set(key, {
                taskId: value.taskId,
                childThreadId,
                sessionId: session.id,
                environmentId: session.environmentId,
                threadId: session.threadId,
                sourceWorkId: binding.workId,
                parentRunId: binding.coordinatorRunId,
                accepted: true,
              } satisfies ChildReceipt);
          }
          retainDelegatedRequest(this.chat.store, session, binding.workId);
        });
      }
    }
    if (name === "delegate_task" && !result.isError && isRecord(result.structuredContent)) {
      const value = result.structuredContent;
      if (typeof value.taskId === "string" && typeof value.childThreadId === "string") {
        const session = this.chat.requireSession();
        const prior = this.chat.store.get<ChildReceipt>(`chat-child-receipt:${value.taskId}`);
        const receipt: ChildReceipt = {
          taskId: value.taskId,
          childThreadId: value.childThreadId,
          sessionId: session.id,
          environmentId: session.environmentId,
          threadId: session.threadId,
          sourceWorkId: binding.workId,
          parentRunId: binding.coordinatorRunId,
          accepted: true,
        };
        if (
          prior &&
          (prior.sessionId !== receipt.sessionId ||
            prior.threadId !== receipt.threadId ||
            prior.environmentId !== receipt.environmentId ||
            prior.childThreadId !== receipt.childThreadId ||
            (prior.parentRunId && prior.parentRunId !== receipt.parentRunId) ||
            (prior.accepted && prior.sourceWorkId !== receipt.sourceWorkId))
        )
          throw new Error("The delegated child ownership changed.");
        this.chat.store.transaction(() => {
          this.chat.store.set(`desktop-browser-thread:${receipt.childThreadId}`, route);
          // A projection can arrive before the call returns. The exact dispatch owner wins.
          this.chat.store.set(`chat-child-receipt:${value.taskId}`, { ...prior, ...receipt });
          bindActingFor(this.chat.store, {
            originId: binding.workId,
            route: "child",
            environmentId: session.environmentId,
            threadId: receipt.childThreadId,
            dispatch: `chat-child-receipt:${receipt.taskId}`,
            taskId: receipt.taskId,
          });
          retainDelegatedRequest(this.chat.store, session, binding.workId);
        });
        return { ...result, structuredContent: { ...value, sourceWorkId: binding.workId } };
      }
    }
    return result;
  }
}
