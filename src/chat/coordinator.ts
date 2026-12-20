import { routineProviderInput } from "./routine-trigger-facts.ts";
import { officeTool, runOffice, officeWrite } from "../office-tool.ts";
import { authorizedProject as officeProject } from "../workbench.ts";
import { exposeTotTools, nativeTotToolName } from "./tot-tool-catalog.ts";
import { readPullRequestTool, readTotPullRequest } from "./pull-request-tools.ts";
import { projectBoard, projectBoardTool } from "./project-board.ts";
import { projectWorkerDetails } from "../shared/project-worker-details.ts";
import { projectBotExecutionTool } from "../tool-boundaries.ts";
import { selectedChatProject } from "../shared/chat-recipients.ts";
import { requestCommand } from "../request-commands.ts";
import { workerResultLinks } from "../worker-facts.ts";
import { ownerRequestId } from "../request-owner.ts";
import { AgentTerminals, mainTerminalTool, terminalTool } from "./agent-terminals.ts";
import { PrivateNetwork } from "../private-network.ts";
import { controlProjectWorker, projectWorkerControlTool, workerControlEvidence } from "./project-worker-control.ts";
import { isDeepStrictEqual } from "node:util";
import { answerValues, type ClientAnswer } from "../shared/client-answers.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import { usageTool, readUsage } from "./usage.ts";
import { controlScope, finishedWriterResult } from "./control-scope.ts";
import { absorbedRequests } from "./absorbed-requests.ts";
import { totFactProof, type FactAttachment } from "../worker-facts.ts";
import { personaRoutine, personaRoutineTool, projectBotRoutineTool } from "./persona-routines.ts";
import {
  assertRegisteredRoutineDispatch,
  prepareRoutineContinuation,
  registeredRoutineDispatch,
  routineContinuationContext,
  routineModelKey,
  type RoutineContinuationJournal,
} from "./routine-continuation.ts";
import { projectPullRequestsTool, readRegisteredProjectPullRequests } from "./project-pull-requests.ts";
import { issueTools, isIssueRead, isIssueTool, taskIssueCommand } from "../task-issues.ts";
import { inspectProjectFiles, projectFilesTool, editProjectFile } from "./project-files-tool.ts";
import { projectMemory, projectMemoryTool } from "./project-memory-tool.ts";
import { projectEvidenceCommand, projectEvidenceTool, type CorrectionInput } from "../project-evidence.ts";
import { discoverSkills } from "./skill-discovery.ts";
import { callSharedSkill, sharedSkillTool } from "../shared-skills.ts";
import { actingFor } from "../acting-for.ts";
import { resultPreviewView } from "./result-previews.ts";
import { harnessTiming, harnessLatency, harnessPerformanceEnabled } from "./harness-performance.ts";
import { acceptedRun } from "../accepted-runs.ts";
import { taskLifecycle, taskReview, taskRows } from "../task-lifecycle.ts";
import { continuationGate, type DurableWake } from "../autonomous-coordination.ts";
import { projectBotCleanupOwners } from "../managed-worktree-cleanup.ts";
import type { OwnPullRequests } from "../task-pull-requests.ts";
import { pullRequestIdentity } from "../pull-requests.ts";
import { prWatchNotice } from "./pr-watch-notice.ts";
import { isPullRequestWatchRead } from "../tool-boundaries.ts";
import type { ProofPost } from "../proof-attachments.ts";
import { firstBy } from "../shared/first-by.ts";
import type { WorkRow } from "../shared/records.ts";
import { CoordinatorBase, completionReconciliation } from "../provider/coordinator-base.ts";
import type {
  ChatProviderSession,
  InputReceipt,
  StoredPhoto,
  WorkSource,
} from "../shared/settings.ts";
import type {
  ChatCatalog,
  ChatCommand,
  ChatProjection,
  ChatRun,
  ChatThread,
  ChatSubagent,
  ChatTurnItem,
  ChatRuntimeRequest,
  ChatThreadEvent,
  SavedChatRequest,
} from "./contracts.ts";
import type { ModelOption, Selection } from "../../native-viewers/src/lib/api.ts";
import type { T3 } from "../t3.ts";
import type { CoordinatorBinding } from "../provider/coordinator-base.ts";
import { errorMessage, isRecord } from "../shared/json.ts";
import {
  nativeModelSelection,
  coordinatorEvent,
  coordinatorTurnItem,
  latestExecutedRun,
  rootProviderFailure,
} from "./contracts.ts";
import type { ChatMessage, PublicChatMessage } from "./contracts.ts";
import { taskReference } from "../autonomous-coordination.ts";
import { requestWorkflow } from "../hapstack-context.ts";
import { blocksChatRun } from "./request-state.ts";
import { recordProviderTurnUsage } from "../run-usage.ts";
import { version } from "../version.ts";
import { botName } from "../bot-name.ts";
import { writeSessionInstructions } from "./session-instructions.ts";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { localProviderDirectory } from "../provider/host-source.ts";
import { coordinatorTools } from "../provider/coordinator.ts";
import {
  PersonaCollaboration,
  personaCollaborationTool,
  consultationToolAllowed,
} from "./persona-collaboration.ts";
import { PersonaTotMessages, personaTotTool } from "./persona-tot-messages.ts";
import { isProjectQuestion, projectBotAssignment, projectBotAssignmentTool } from "./project-bot-assignments.ts";
import { threadFindings, threadFindingsTool } from "./thread-findings.ts";
import { callShadcnTool, isShadcnTool, shadcnTools } from "../shadcn-skill.ts";
import { providerInstructions } from "../provider/instructions.ts";
import { pendingPhotos } from "../photos.ts";
import { normalizeReplyTarget, replyReference } from "../replies.ts";
import { finishQueuedWork } from "../queue.ts";
import { automationPaused, observeAutomationControl } from "./automation-pause.ts";
import { adoptRestartedRun, pendingUpdateRun } from "./restart-ownership.ts";
import { applyMemoryCandidates, factEnvelope } from "../personal-memory.ts";
import { rememberMedia } from "../artifacts.ts";
import type { HtmlRenderReference } from "../shared/published-visual.ts";
import {
  observeRequest,
  requests,
  requestTool,
  requestGate,
  settleRequests,
  retainedStatus,
  requestReconciliations,
  deliveredRequestMessage,
  originalRequestReply,
  pendingChildren,
  pendingReconciliation,
  continuedUserRequest,
  coversAllTasks,
} from "./requests.ts";
import type { RequestReview, RetainedRequest } from "./requests.ts";
import { T3ChatClient } from "./t3-client.ts";
import { stopRun } from "../run-stop.ts";
import { chatStep, publicChatActivity } from "./activity.ts";
import { LiveThread } from "./live.ts";
import { WorkerMcp } from "./worker-mcp.ts";
import { ThreadWatchHost } from "./thread-watch-host.ts";
import { threadWatchTools } from "./thread-watches.ts";
import { hostTools, callHostTool } from "./host-tools.ts";
import type { TotHostLinks } from "../host-links.ts";
import type { TotHostFleet } from "../host-fleet.ts";
import { NativeMcp, isNativeUiTool } from "./native-mcp.ts";
import type { ProjectWorkFeed, ProjectWorkView } from "./project-work-feed.ts";
import { activeProjectWork, recentProjectRuns, projectBotBinding, projectWorkerReport, projectWorkersTool } from "./project-bots.ts";
import { NO_OWNERSHIP_TRANSFER } from "./ownership.ts";
import { projectTool } from "./tool-routing.ts";
import type { AppConnections } from "../app-connections.ts";
import { appProviderAvailable } from "./app-connection-gateway.ts";
import { stopOrderedWork } from "../ordered-work.ts";
import { acknowledgeTaskReports } from "../task-reports.ts";
import {
  pendingThen,
  thenText,
  trackedQuestionText,
  capturePromisedSteps,
  isWorkerResult,
  completePromisedSteps,
} from "./developer-brief.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { recordWorkerEnvironment } from "../connections.ts";
import type { Store } from "../store.ts";

const now = () => new Date().toISOString();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Task text that claims sign-in or login blocks progress. */
const SIGN_IN_BLOCKER = /\b(?:sign(?:ed)?[- ]?in|log(?:ged)?[- ]?in|authenticat\w*)\b/i;
/** Clients answer exactly the questions they were shown; a changed schema must be reviewed again. */
const chatRequestSchema = (request: SavedChatRequest) =>
  request.kind === "user_input" ? hash(request.questions ?? null) : undefined;
/** Orchestrator takes one string per question, or a list for a provider's multi-select question.
 * Message-capability requests reply as text, so their choices are joined in order. */
export function chatAnswers(request: SavedChatRequest, sent: Record<string, ClientAnswer>) {
  const answers: Record<string, string | string[]> = {};
  for (const [id, answer] of Object.entries(sent)) {
    const question = request.questions?.find((entry) => entry.id === id);
    if (!question)
      throw new Error("The questions changed. Review the current version before sending.");
    const values = answerValues(answer);
    answers[id] =
      question.multiSelect && request.responseCapability?.type !== "message"
        ? values
        : values.join("\n");
  }
  return answers;
}

const notificationModeError = "Notifications must be server- or provider-created queued messages.";
const failureMessage = (value: unknown) =>
  String(
    isRecord(value)
      ? (value.message ?? "The provider reported a run failure.")
      : "The provider reported a run failure.",
  ).slice(0, 2000);
const actor = { createdBy: "user", creationSource: "web" } as const;
const voiceActor = { createdBy: "user", creationSource: "server" } as const;
const BUDGET_PROBE_MINUTES = [15, 30, 60, 120, 240];
const BUDGET_ARM_ATTEMPTS = 5;
type WorkerEventReference = {
  workId: string;
  environmentId: string;
  threadId: string;
  runId: string;
  key: string;
  reportOnly?: boolean;
  reportKey?: string;
  wakeKey?: string;
  taskOwned?: boolean;
  sessionId?: string;
  epoch?: string;
};
type WorkerReportIdentity = { phase: string; event: WorkerEventReference };
type RouteReceiptIdentity = { phase: string; source: WorkSource & { workId: string } };

/** Several results told in one message: one reply that covers each task. */
function resultBatchNote(events: unknown[]) {
  const results = events.filter(
    (event) =>
      isRecord(event) &&
      isRecord(event.update) &&
      ["completed", "failed"].includes(String(event.update.kind)),
  );
  return results.length > 1
    ? `${results.length} worker results finished together. Give one reply that covers each result in turn; for each result's update use tot_result report with its exact threadId and runId. `
    : "";
}

export class T3ChatCoordinator extends CoordinatorBase<ChatProviderSession> {
  discovery: Promise<ChatCatalog> | null = null;
  instructionRefresh: Promise<void> | null = null;
  budgeting: Promise<void> | null = null;
  private recoveredRequestSession: string | null = null;
  private reportRetryChecks: {
    key: string;
    expiresAt: number;
    values: Map<string, boolean>;
  } | null = null;
  private publicFactsRead: { key: string; promise: Promise<void> } | null = null;
  private pullRequestNotices = new Set<string>();
  synchronized = false;
  subscription = false;
  /** The chat thread whose predicted next prompt is being followed. */
  suggestionThread: string | null = null;
  suggestionRetryAt = 0;
  catalogSubscription = false;
  rpc;
  live;
  terminals;
  workerMcp;
  threadWatchHost;
  instructionUnsubscribe;
  nativeMcp;
  personaCollaboration;
  personaTot;
  appConnections?: AppConnections;
  hostLinks?: TotHostLinks;
  projectWorkFeed?: ProjectWorkFeed;
  private projectWorkRead: { environment: string; attempt: Promise<ProjectWorkView | null> } | null = null;
  hostFleet?: TotHostFleet;
  /** Delivers a /command message to its Act As persona's own thread. */
  onActAsInvoke?: (
    personaId: string,
    text: string,
    messageId: string,
    attachments: ChatMessage["attachments"],
  ) => void;

  constructor(
    store: Store,
    worker: T3,
    directory: string,
    origin: string,
    notify: (topics?: string[]) => void,
  ) {
    super(store, worker, directory, origin, notify, true);
    this.rpc = new T3ChatClient(store);
    const network = new PrivateNetwork(origin);
    this.terminals = new AgentTerminals(this.rpc, network, () => network.previewListener(
      Boolean(store.get("private-network")?.enabled),
    ));
    this.live = new LiveThread();
    this.workerMcp = new WorkerMcp(this);
    this.threadWatchHost = new ThreadWatchHost(this);
    this.instructionUnsubscribe = store.subscribe((table, key) => {
      if (
        table !== "settings" ||
        !key ||
        !["preferences", "hapstack-effective"].includes(key) ||
        !this.active() ||
        this.session()?.state !== "idle" ||
        this.blockingPending().length > 0
      )
        return;
      queueMicrotask(() => {
        if (!this.closed && this.session()?.state === "idle" && !this.blockingPending().length)
          void this.refreshInstructions().catch((error) => {
            if (this.closed) return;
            store.set("chat-instruction-error", errorMessage(error));
            this.notify(["connection"]);
          });
      });
    });
    this.nativeMcp = new NativeMcp(this);
    this.personaCollaboration = new PersonaCollaboration(this);
    this.personaTot = new PersonaTotMessages(this);
  }
  active() {
    return this.store.get("coordinator-backend") === "tot-t3";
  }
  /** Work that a retired background lane left behind belongs to no live coordinator. */
  owns(work: WorkRow | null | undefined) {
    const source = this.store.get(`work-source:${work?.id}`);
    return source?.backend === "tot-t3" && source.lane !== "background";
  }
  session(id: string | null | undefined = this.store.get("chat-current-session")) {
    return id ? this.store.get(`chat-session:${id}`) : null;
  }
  requireSession(id = this.store.get("chat-current-session")) {
    const session = this.session(id);
    if (!session) throw new Error("This Tot Chat session is unavailable.");
    return session;
  }
  saveSession(session: ChatProviderSession) {
    const { updatedAt: _previousTime, ...previous } = this.session(session.id) ?? {};
    const { updatedAt: _nextTime, ...next } = session;
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    this.store.set(`chat-session:${session.id}`, { ...session, updatedAt: now() });
  }
  configuration() {
    return this.store.get("chat-config");
  }
  async discover() {
    if (this.discovery) return this.discovery;
    this.discovery = (async () => {
      const config = await this.rpc.config();
      let sourceError = null;
      let hostSetupNotice = null;
      // Tot Chat's provider instances, custom models, environment and paths belong to
      // Tot's own native backend and are edited there. The connected T3 Code is only a
      // worker: its provider settings are never copied, pushed, re-enabled or removed.
      // T3 is consulted solely to revalidate the same-host provider-account binding.
      if (this.stream?.view().authenticated)
        try {
          const source = await this.stream.providerConfig();
          const directory = await localProviderDirectory(source, this.worker.connection());
          if (!directory)
            hostSetupNotice =
              "Tot Chat provider settings are its own, but this T3 connection is a separate or unverified host, so its provider sign-ins cannot be shared. Configure and authenticate Tot Chat providers once on the Tot Linux host. The remote T3 API does not provision this runtime or export provider credentials. All authorized clients share the host setup.";
          let credentialsDirectory = null;
          // A same-host T3 source can share its native persistent provider-account
          // binding. Verify the public environment identity on disk, never copy keys
          // or share the server's own OAuth/session authorization store.
          if (directory)
            try {
              credentialsDirectory = await realpath(join(directory, "secrets"));
            } catch (error) {
              if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT")
                throw error;
            }
          this.store.set("chat-provider-source", {
            environmentId: source.environment.environmentId,
            checkedAt: now(),
            local: Boolean(directory),
            unavailable: [],
            credentialsDirectory,
          });
        } catch (error) {
          // The worker connection must not disable Tot's already configured chat.
          // Return the actual native catalog and surface the binding refresh failure.
          sourceError = `Could not verify the T3 connection for shared provider sign-ins: ${errorMessage(error)}`;
        }
      const catalog = {
        environmentId: this.rpc.runtime().environmentId,
        checkedAt: now(),
        providers: config.providers,
        sourceError,
        hostSetupNotice,
      };
      this.store.set("chat-catalog", catalog);
      this.notify(["connection"]);
      return catalog;
    })().finally(() => {
      this.discovery = null;
    });
    return this.discovery;
  }
  async select(
    input: Pick<Selection, "providerId" | "modelId" | "options" | "runtimeMode">,
    authority: { authorizeRuntimeMode?: boolean } = {},
  ) {
    const session = this.session();
    if (
      (session && !["idle", "running", "waiting"].includes(session.state)) ||
      this.blockingPending().length
    )
      throw new Error("Finish the current Tot Chat turn and decisions before changing its model.");
    const cached = this.store.get("chat-catalog");
    const fresh =
      cached &&
      cached.environmentId === session?.environmentId &&
      Date.now() - Date.parse(cached.checkedAt) < 60_000 &&
      cached.providers.some(
        (provider) =>
          provider.enabled &&
          provider.instanceId === input.providerId &&
          provider.models.some((model) => model.slug === input.modelId),
      );
    // Composer choices already come from this advertised catalog. Native commands
    // validate again; avoid rediscovering providers for every option click.
    const catalog = fresh ? cached : await this.discover();
    const provider = catalog.providers.find((provider) => provider.instanceId === input.providerId);
    const model = provider?.models.find((model) => model.slug === input.modelId);
    if (!provider?.enabled || !model)
      throw new Error("Choose the exact provider and model from Tot’s provider catalog.");
    const descriptors = model.capabilities?.optionDescriptors ?? [];
    const options = Object.entries(
      input.options ??
        Object.fromEntries(
          descriptors
            .filter((option) =>
              option.type === "boolean"
                ? typeof option.currentValue === "boolean"
                : option.currentValue !== undefined,
            )
            .map((option) => [option.id, option.currentValue]),
        ),
    ).map(([id, value]) => {
      const descriptor = descriptors.find((option: { id: string }) => option.id === id);
      if (
        !descriptor ||
        (typeof value !== "string" && typeof value !== "boolean") ||
        (descriptor.type === "boolean"
          ? typeof value !== "boolean"
          : !descriptor.options?.some((option: { id: unknown }) => option.id === value))
      )
        throw new Error("Choose an option from the exact Tot Chat model catalog.");
      return { id, value };
    });
    const savedMode = session?.selection.runtimeMode ?? this.store.get("chat-selection")?.runtimeMode;
    const savedCeiling = this.store.get("chat-access-ceiling");
    // Only a fresh host gets the initial default. A model switch keeps the user's grant.
    const firstSelection = !session && !savedMode && !savedCeiling && input.runtimeMode === undefined;
    const runtimeMode = input.runtimeMode ?? savedMode ?? savedCeiling ??
      (firstSelection ? "full-access" : undefined);
    if (session && session.state !== "idle" && runtimeMode !== session.selection.runtimeMode)
      throw new Error("Finish the current Tot Chat turn before changing its access policy.");
    if (
      runtimeMode !== "approval-required" &&
      runtimeMode !== "auto-accept-edits" &&
      runtimeMode !== "auto" &&
      runtimeMode !== "full-access"
    )
      throw new Error("Choose the intended Tot Chat access policy explicitly.");
    const rank = (value: string) =>
      ["approval-required", "auto-accept-edits", "auto", "full-access"].indexOf(value);
    const explicitlyAuthorized =
      authority.authorizeRuntimeMode === true && input.runtimeMode !== undefined;
    const ceiling = explicitlyAuthorized || firstSelection
      ? runtimeMode
      : savedCeiling ?? savedMode ?? "approval-required";
    if (
      !(
        provider.supportedRuntimeModes?.length
          ? provider.supportedRuntimeModes
          : ["approval-required", "auto-accept-edits", "auto", "full-access"]
      ).includes(runtimeMode) ||
      rank(runtimeMode) > rank(ceiling)
    )
      throw new Error("This access exceeds the explicitly authorized Tot Chat ceiling.");
    const selection: Selection = {
      providerId: provider.instanceId,
      providerTitle: provider.displayName ?? provider.instanceId,
      modelId: model.slug,
      modelTitle: model.name ?? model.label ?? model.slug,
      options: Object.fromEntries(options.map((option) => [option.id, option.value])),
      runtimeMode,
      environmentId: catalog.environmentId,
    };
    this.store.transaction(() => {
      if (explicitlyAuthorized || firstSelection) this.store.set("chat-access-ceiling", runtimeMode);
      this.store.set("chat-selection", selection);
      if (session?.threadId)
        this.store.set(`chat-pending-selection:${session.id}`, {
          selection,
          commandId: randomUUID(),
        });
    });
    if (session?.threadId) await this.applyPendingSelection();
    this.notify(["connection"]);
    return selection;
  }
  private selectionApply: Promise<void> | null = null;
  applyPendingSelection() {
    if (this.selectionApply) return this.selectionApply;
    this.selectionApply = (async () => {
      while (true) {
        const session = this.session();
        if (!session || session.state !== "idle" || session.activeInputId) return;
        const key = `chat-pending-selection:${session.id}` as const;
        const pending = this.store.get(key);
        if (!pending || this.blockingPending().length) return;
        const { selection, commandId } = pending;
        // A provider change can detach its native session. Apply only after the current turn,
        // using a durable command ID so an uncertain reply never creates a second switch.
        // Model changes are durable commands on one conversation; apply them in order.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        await this.command({
          type: "thread.model-selection.set",
          commandId,
          threadId: session.threadId,
          modelSelection: this.modelSelection(selection),
        });
        if (selection.runtimeMode && selection.runtimeMode !== session.selection.runtimeMode)
          await this.command({
            type: "thread.runtime-mode.set",
            commandId: `${commandId}:access`,
            threadId: session.threadId,
            runtimeMode: selection.runtimeMode as Extract<
              ChatCommand,
              { type: "thread.runtime-mode.set" }
            >["runtimeMode"],
          });
        this.saveSession({ ...this.requireSession(session.id), selection });
        if (this.store.get(key)?.commandId === commandId) this.store.set(key, null);
      }
    })().finally(() => {
      this.selectionApply = null;
    });
    return this.selectionApply;
  }
  composerCatalog() {
    const catalog = this.store.get("chat-catalog");
    if (!catalog) return null;
    return {
      environmentId: catalog.environmentId,
      checkedAt: catalog.checkedAt,
      runtimeMode: this.store.get("chat-access-ceiling", "full-access"),
      projects: [],
      providers: catalog.providers.map((provider) => ({
        providerInstanceId: provider.instanceId,
        driverKind: provider.driver,
        displayName: provider.displayName ?? provider.instanceId,
        canRunChildTask: Boolean(provider.enabled && provider.installed),
        runtimeModes: provider.supportedRuntimeModes?.length
          ? provider.supportedRuntimeModes
          : ["approval-required", "auto-accept-edits", "auto", "full-access"],
        models: provider.models.map((model) => ({
          id: model.slug,
          ...(model.supportsAudioInput === true ? { supportsAudioInput: true } : {}),
          label: model.name ?? model.label ?? model.slug,
          options: (model.capabilities?.optionDescriptors ?? []).map((option): ModelOption =>
            option.type === "select"
              ? {
                  ...option,
                  currentValue: typeof option.currentValue === "string" ? option.currentValue : null,
                  options: option.options.map((choice) => ({
                    ...choice,
                    isDefault: choice.id === option.currentValue,
                  })),
                }
              : {
                  ...option,
                  currentValue: typeof option.currentValue === "boolean" ? option.currentValue : null,
                },
          ),
        })),
      })),
    };
  }
  modelSelection(selection: Selection) {
    return {
      instanceId: selection.providerId,
      model: selection.modelId,
      options: Object.entries(selection.options ?? {}).map(([id, value]) => ({ id, value })),
    };
  }
  command(command: ChatCommand) {
    return harnessTiming("dispatch_acceptance", () =>
      this.rpc.request("orchestration.dispatchCommand", command, { mutation: true }),
    );
  }
  refreshInstructions() {
    if (this.closed) return Promise.resolve();
    if (this.instructionRefresh) return this.instructionRefresh;
    this.instructionRefresh = (async () => {
      await this.applyPendingSelection();
      if (this.closed) return;
      const session = this.session(),
        policy = providerInstructions(this.store),
        runtime = this.rpc.runtime();
      if (!session || session.instructionHash === policy.hash) return;
      if (session.activeInputId || session.state !== "idle" || this.blockingPending().length)
        throw new Error("Tot Chat identity refresh waits for an idle conversation boundary.");
      await writeSessionInstructions(runtime, policy);
      if (this.closed) return;
      // Native intake can arrive while files are written: retain its live state.
      this.saveSession({
        ...this.requireSession(session.id),
        instructionHash: policy.hash,
        instructionVersion: policy.version,
        workflow: policy.workflow,
      });
      this.store.set("chat-instruction-error", null);
    })().finally(() => {
      this.instructionRefresh = null;
    });
    return this.instructionRefresh;
  }
  async submit(
    text: string,
    id: string,
    photos: string[] = [],
    replyInput: unknown = null,
    context?: ChatMessage["context"],
  ) {
    if (
      typeof text !== "string" ||
      (!text.trim() && !photos.length) ||
      text.length > 30000 ||
      !/^[a-zA-Z0-9-]{16,80}$/.test(id ?? "")
    )
      throw new Error("A bounded user message and stable message ID are required.");
    const session = this.session(),
      replyTarget = normalizeReplyTarget(replyInput);
    if (!session || !this.active())
      throw new Error("Complete Tot Chat’s acknowledged backend migration first.");
    const previous = this.work(id);
    if (previous) {
      if (
        !this.owns(previous) ||
        previous.request !== text ||
        !isDeepStrictEqual(this.store.get(`chat-draft-context:${id}`), context ?? null) ||
        hash(this.store.get(`message-photos:${id}`, [])) !== hash(photos) ||
        hash(this.store.get(`message-reply-target:${id}`)) !== hash(replyTarget)
      )
        throw new Error("This message ID belongs to different saved input.");
      return previous;
    }
    if (this.store.get(`chat-steer:${id}`) || this.store.all("messages", "id=?", id).length)
      throw new Error(
        "This message already has a saved delivery identity. Reconcile its receipt instead of sending it again.",
      );
    const activeInput = session.activeInputId
      ? this.store.get(`provider-input:${session.activeInputId}`)
      : null;
    const canQueueUnconfirmed = this.canQueueBehindUnconfirmedInput(session);
    if (this.blockingPending().length)
      throw new Error("Answer the pending question or permission request in Tot chat first.");
    // Save the user's input while the previous receipt or child snapshot is being reconciled.
    // Recovery delivers the saved ID once the session has an authoritative turn to target.
    const reconciling = session.nativeChildGate || session.state === "unverified";
    const activeTurn = this.synchronized && session.activeRunId && activeInput;
    // Each spoken input needs its own run so readback can follow the matching reply.
    const voice = context?.totVoice === true;
    const steering = activeTurn && session.state === "running" && !reconciling && !voice;
    const queueAfterTurn = activeTurn && !reconciling &&
      (session.state === "waiting" || (session.state === "running" && voice));
    if (
      activeTurn &&
      (this.store.get(`stop:${activeInput.workId}`) ||
        this.store.get(`stopped-run:${session.activeRunId}`))
    )
      throw new Error(
        "The current Tot turn is stopped or cannot accept steering. Your draft is retained.",
      );
    const starting = !this.synchronized || reconciling ||
      session.state === "sending" || this.dispatches.size > 0;
    const afterWorkId = starting && !canQueueUnconfirmed
      ? (activeInput?.workId ??
        this.store
          .all("work", "status='sending' ORDER BY created_at,rowid")
          .find((work) => this.owns(work))?.id)
      : undefined;
    const attachments = pendingPhotos(this.store, photos, this.worker, session.id);
    const reply = replyTarget
      ? replyReference(this.store, this.worker, this.worker.catalog(), replyTarget)
      : null;
    const work = {
      id,
      project_id: "__workspace__",
      coordinator_id: `tot-t3:${session.id}`,
      request: text,
      prompt: "",
      status: "sending",
      thread_id: session.threadId,
      run_id: null,
      message_id: id,
      credential_id: null,
      result: null,
      error: null,
      activity: "[]",
      created_at: now(),
      updated_at: now(),
    };
    this.store.transaction(() => {
      observeAutomationControl(this.store, session, work.created_at, false);
      this.store.put("coordinators", {
        id: work.coordinator_id,
        project_id: "__workspace__",
        title: `${botName(this.store)}, your Tot Bot`,
        thread_id: session.threadId,
        selection: JSON.stringify(session.selection),
        launch_state: "tot-chat-owned",
      });
      this.store.put("work", work);
      this.store.set(`work-source:${id}`, {
        backend: "tot-t3",
        sessionId: session.id,
        epoch: session.epoch,
        environmentId: session.environmentId,
        threadId: session.threadId,
      });
      this.store.set(`work-environment:${id}`, session.environmentId);
      this.store.set(`coordinator-environment:${work.coordinator_id}`, session.environmentId);
      recordWorkerEnvironment(this.store, id, this.worker.connection()?.environmentId);
      this.store.put("messages", {
        id,
        project_id: "__workspace__",
        role: "user",
        text,
        work_id: id,
        created_at: work.created_at,
      });
      if (context) this.store.set(`chat-draft-context:${id}`, context);
      this.store.set(`message-reply-target:${id}`, replyTarget);
      this.store.set(`message-photos:${id}`, photos);
      for (const photo of attachments)
        this.store.set(`photo:${photo.id}`, { ...photo, claimed: id });
      if (reply) this.store.set(`message-reply:${id}`, reply.messageId);
      this.store.set(`chat-intake:${id}`, {
        delivery: steering ? "steer" : starting || queueAfterTurn ? "pending" : "start",
        ...(starting && afterWorkId ? { afterWorkId } : {}),
        ...(session.activeRunId ? { observedRunId: session.activeRunId } : {}),
        createdAt: work.created_at,
      });
    });
    if ((canQueueUnconfirmed && this.synchronized) || queueAfterTurn) {
      void this.sendSteering(work, null).catch(() => {});
      return this.work(id);
    }
    if (steering && session.activeRunId) {
      void this.sendSteering(work, session.activeRunId).catch(() => {});
      return this.work(id);
    }
    // A genuine new message after a confirmed stop starts a new turn. It does
    // not resume the stopped run or replay older held messages.
    if (session.state === "waiting" && !session.activeInputId && !session.activeRunId)
      this.saveSession({ ...session, state: "idle" });
    if (!starting) void this.dispatch(work).catch(() => {});
    else if (reconciling && this.synchronized) void this.reconcile(session.id).catch(() => {});
    this.notify();
    return this.work(id);
  }
  // V2 serializes a distinct new message even if the previous dispatch lost its acknowledgement.
  // Never replay that earlier command or attach the new message to an unconfirmed run.
  private canQueueBehindUnconfirmedInput(session: ChatProviderSession) {
    if (session.state !== "unverified" || !session.activeInputId || session.activeRunId ||
        session.nativeChildGate || automationPaused(this.store, session)) return false;
    const input = this.store.get(`provider-input:${session.activeInputId}`);
    if (!input || input.sessionId !== session.id || input.phase !== "uncertain" ||
        input.runId || this.store.get(`stop:${input.workId}`)) return false;
    if (input.kind === "user") {
      const work = this.work(input.workId);
      return Boolean(work && this.owns(work) && work.thread_id === session.threadId &&
        input.messageId === work.id && input.commandId === `tot-chat:${work.id}`);
    }
    return input.kind === "tool-result" && input.command?.type === "message.dispatch" &&
      input.command.threadId === session.threadId && input.command.dispatchMode?.type === "queue_after_active";
  }
  async sendSteering(work: WorkRow, targetRunId: string | null) {
    const session = this.requireSession(),
      guardRunId = targetRunId ?? session.activeRunId,
      commandId = `tot-chat:${work.id}`;
    const input = {
      backend: "tot-t3",
      id: work.id,
      workId: work.id,
      sessionId: session.id,
      messageId: work.id,
      commandId,
      kind: "user",
      delivery: targetRunId ? "steer" : "queue",
      ...(targetRunId && { targetRunId }),
      phase: "preparing",
      createdAt: now(),
    };
    this.store.transaction(() => {
      this.store.set(`provider-input:${work.id}`, input);
      this.store.set(`chat-message-work:${session.id}:${work.id}`, work.id);
      this.store.set(`chat-message-input:${session.id}:${work.id}`, work.id);
    });
    this.notify();
    try {
      const attachments = [];
      for (const photoId of this.store.get(`message-photos:${work.id}`, [])) {
        const photo = this.store.get(`photo:${photoId}`);
        if (photo?.claimed !== work.id) throw new Error("The saved attachment binding changed.");
        // eslint-disable-next-line react-doctor/async-await-in-loop -- photos upload in saved order and stop at the first changed binding
        attachments.push(await this.rpc.upload(photo, session.id));
      }
      if (
        (guardRunId && this.store.get(`stopped-run:${guardRunId}`)) ||
        automationPaused(this.store, session) ||
        this.requireSession().id !== session.id ||
        this.store.get(`stop:${work.id}`) ||
        this.blockingPending().length
      )
        throw new Error("The target turn stopped or needs a decision. This message was not sent.");
      const context = this.store.get(`chat-draft-context:${work.id}`);
      // T3 resolves a completed-target race into a new turn under its thread lock.
      // A new user message with no steer target uses the native serialized queue.
      harnessLatency("intake_to_dispatch", Date.now() - Date.parse(work.created_at));
      const command: Extract<ChatCommand, { type: "message.dispatch" }> = {
        type: "message.dispatch",
        commandId,
        threadId: session.threadId,
        messageId: work.id,
        text: work.request,
        attachments,
        ...(context ? { context } : {}),
        ...(targetRunId ? { deliveryIntent: "auto", preserveActiveModel: true } : {}),
        dispatchMode: targetRunId ? { type: "steer_active", targetRunId } : { type: "queue_after_active" },
        ...(context?.totVoice === true ? voiceActor : actor),
      };
      this.store.set(`provider-input:${work.id}`, { ...input, command, phase: "dispatching" });
      const receipt = await this.command(command);
      const current = this.store.get(`provider-input:${work.id}`);
      this.store.set(`provider-input:${work.id}`, {
        ...current,
        phase: current?.phase === "terminal" ? "terminal" : "accepted",
        commandSequence: receipt.sequence,
      });
    } catch (error) {
      const current = this.store.get(`provider-input:${work.id}`);
      if (current?.runId || current?.phase === "accepted" || current?.phase === "terminal") return;
      const rejected = current?.phase === "preparing";
      this.store.set(`provider-input:${work.id}`, {
        ...current,
        phase: rejected ? "rejected" : "uncertain",
      });
      this.update(work.id, { status: rejected ? "failed" : "recovering", error: errorMessage(error) });
      const live = this.session();
      if (!rejected && live?.id === session.id && (!live.activeRunId || live.activeRunId === targetRunId))
        this.saveSession({ ...live, state: "unverified" });
      throw error;
    } finally {
      this.notify();
    }
  }
  recover() {
    if (!this.active() || this.closed) return;
    const session = this.session();
    if (!session) return;
    if (!this.catalogSubscription) {
      this.catalogSubscription = true;
      void this.rpc
        .request(
          "subscribeServerConfig",
          {},
          {
            onItem: (event) => {
              if (!this.active()) return;
              const providers =
                event.type === "snapshot"
                  ? event.config?.providers
                  : event.type === "providerStatuses"
                    ? event.payload?.providers
                    : null;
              if (!providers) return;
              const catalog = this.store.get("chat-catalog");
              if (JSON.stringify(catalog?.providers) === JSON.stringify(providers)) return;
              this.store.set("chat-catalog", {
                ...catalog,
                environmentId: this.rpc.runtime().environmentId,
                checkedAt: now(),
                providers,
              });
              this.notify(["connection"]);
            },
          },
        )
        .catch(() => {})
        .finally(() => {
          this.catalogSubscription = false;
        });
    }
    if (!this.budgeting)
      this.budgeting = this.pumpBudget()
        .catch(() => {})
        .finally(() => {
          this.budgeting = null;
        });
    for (const work of this.store.all(
      "work",
      "EXISTS (SELECT 1 FROM settings stops WHERE stops.key='stop:' || work.id AND COALESCE(json_extract(stops.value,'$.completed'),0)=0)",
    ))
      if (
        (this.owns(work) || this.controlFor(work.id)) &&
        this.store.get(`stop:${work.id}`) &&
        !this.store.get(`stop:${work.id}`)?.completed
      )
        void this.finishStop(work.id).catch(() => {});
    if (this.suggestionThread !== session.threadId && Date.now() >= this.suggestionRetryAt)
      this.followPromptSuggestion(session.threadId);
    if (!this.subscription) {
      this.subscription = true;
      void this.rpc
        .request(
          "orchestration.subscribeThread",
          {
            threadId: session.threadId,
            ...(session.state !== "unverified" && !session.nativeChildGate && { afterSequence: this.store.get(`chat-cursor:${session.id}`, 0) }),
            requestCompletionMarker: true,
            acceptBoundedSnapshot: true,
            acceptCompactTurnItems: true,
          },
          { onItem: (item) => this.receive(item) },
        )
        .catch(() => {})
        .finally(() => {
          this.subscription = false;
          this.synchronized = false;
          if (this.closed) return;
          this.store.set(
            "chat-connection-error",
            "Tot Chat disconnected. Its accepted message IDs and stream cursor are retained.",
          );
          this.notify(["connection"]);
        });
    }
    this.dispatchPendingInputs(session);
    if (this.synchronized && session.activeInputId) this.personaTot.recoverActive(session);
    if (
      session.nativeChildGate ||
      automationPaused(this.store, session) ||
      !this.synchronized ||
      session.activeInputId ||
      this.dispatches.size ||
      session.state !== "idle" ||
      this.blockingPending().length
    )
      return;
    const work = this.store
      .all("work", "status='sending' ORDER BY created_at,rowid")
      .find(
        (work) =>
          this.owns(work) &&
          this.store.get(`chat-intake:${work.id}`)?.delivery === "start" &&
          !this.store.get(`provider-input:${work.id}`) &&
          !this.store.get(`stop:${work.id}`),
      );
    if (work) void this.dispatch(work).catch(() => {});
    else if (!this.recoverRequests()) this.personaTot.deliverNext();
  }
  private dispatchPendingInputs(session: ChatProviderSession) {
    if (
      this.synchronized &&
      !automationPaused(this.store, session) &&
      !session.nativeChildGate &&
      !this.blockingPending().length &&
      (session.state === "running" || session.state === "idle" ||
        (session.state === "waiting" && session.activeRunId && session.activeInputId) || this.canQueueBehindUnconfirmedInput(session))
    ) {
      const pending = this.store
        .all("work", "status='sending' ORDER BY created_at,rowid")
        .filter(
          (work) =>
            this.owns(work) &&
            this.store.get(`chat-intake:${work.id}`)?.delivery === "pending" &&
            !this.store.get(`provider-input:${work.id}`) &&
            !this.store.get(`stop:${work.id}`),
        );
      for (const work of pending) {
        const parentId = this.store.get(`chat-intake:${work.id}`)?.afterWorkId;
        const parent = parentId ? this.work(parentId) : null;
        if (
          parentId &&
          (this.store.get(`stop:${parentId}`) ||
            (parent?.run_id && this.store.get(`stopped-run:${parent.run_id}`)) ||
            ["failed", "blocked", "cancelled"].includes(parent?.status ?? ""))
        )
          continue;
        if (this.canQueueBehindUnconfirmedInput(session)) {
          void this.sendSteering(work, null).catch(() => {});
        } else if ((session.state === "running" || session.state === "waiting") && session.activeRunId && session.activeInputId) {
          const active = this.store.get(`provider-input:${session.activeInputId}`);
          if (
            !active ||
            this.store.get(`stop:${active.workId}`) ||
            this.store.get(`stopped-run:${session.activeRunId}`)
          )
            break;
          const steer = session.state === "running" &&
            this.store.get(`chat-draft-context:${work.id}`)?.totVoice !== true;
          this.store.set(`chat-intake:${work.id}`, {
            delivery: steer ? "steer" : "pending",
            observedRunId: session.activeRunId,
            createdAt: work.created_at,
          });
          void this.sendSteering(work, steer ? session.activeRunId : null).catch(() => {});
        } else if (session.state === "idle" && !session.activeInputId && !this.dispatches.size) {
          this.store.set(`chat-intake:${work.id}`, {
            delivery: "start",
            createdAt: work.created_at,
          });
          void this.dispatch(work).catch(() => {});
          break;
        }
      }
    }
  }
  // One durable check per overlapped user turn, never a self-rearming background loop.
  recoverRequests() {
    const session = this.requireSession();
    if (automationPaused(this.store, session)) return false;
    // Older hosts could consume the last queue check without launching the explicitly
    // retained task. Recover those idle requests once per revision after a cold start.
    const identity = JSON.stringify([session.id, session.epoch]);
    if (
      this.recoveredRequestSession !== identity &&
      session.state === "idle" &&
      !session.activeInputId
    ) {
      const tracked = new Set<string>();
      for (const record of this.store.db
        .prepare(
          "SELECT value FROM settings WHERE key GLOB 'chat-request-review:*' AND json_extract(value,'$.sessionId')=? AND json_extract(value,'$.epoch')=? AND json_extract(value,'$.phase')<>'sent'",
        )
        .all(session.id, session.epoch)) {
        const review = JSON.parse(String(record.value)) as RequestReview;
        for (const id of review.workIds) tracked.add(id);
      }
      for (const row of requests(this.store, session)) {
        const wait = row.waitingForCheckout;
        const queued = wait && this.store.get(`queued-launch:${wait.briefId}`);
        const closedWriter =
          wait &&
          queued?.launch &&
          queued.requestWorkId === row.workId &&
          queued.blockingWorkId === wait.blockingWorkId
            ? this.store.get(`task-closed:${wait.blockingWorkId}`)
            : null;
        if (
          row.status !== "pending" ||
          (row.retention !== "explicit" && !closedWriter) ||
          tracked.has(row.workId) ||
          this.work(row.workId)?.status !== "awaiting_request_review" ||
          requestGate(this.store, session, row)
        )
          continue;
        const closedWait = closedWriter && wait ? [wait.briefId, closedWriter.recordedAt] : [];
        const runId = `restored-request-${hash([session.epoch, row.workId, row.revision, ...closedWait])}`;
        const key = `chat-request-review:${session.id}:${runId}` as const;
        if (!this.store.get(key))
          this.store.set(key, {
            sessionId: session.id,
            epoch: session.epoch,
            runId,
            workIds: [row.workId],
            phase: "pending",
          });
      }
      this.recoveredRequestSession = identity;
    }
    const saved = this.store.db
      .prepare(
        "SELECT key,value FROM settings WHERE key GLOB 'chat-request-review:*' AND json_extract(value,'$.phase')='pending' ORDER BY rowid",
      )
      .all()
      .map((row) => ({
        key: String(row.key) as `chat-request-review:${string}`,
        review: JSON.parse(String(row.value)) as RequestReview,
      }))
      .filter(({ review }) => review.sessionId === session.id && review.epoch === session.epoch);
    // A review deferred for a running child must not hide a later review that is ready now.
    return saved.some(({ key, review }) => this.sendRequestReview(session, key, review));
  }
  private sendRequestReview(
    session: ChatProviderSession,
    key: `chat-request-review:${string}`,
    review: RequestReview,
  ) {
    if (review.retryAt && review.retryAt > Date.now()) return false;
    const originalRuns = new Set(
      review.workIds
        .map((id) => this.store.get(`chat-retained-request:${id}`)?.runId)
        .filter(Boolean),
    );
    for (const runId of originalRuns)
      if (this.store.get(`chat-run:${session.id}:${runId}`)?.status === "completed")
        settleRequests(this.store, session, runId!, "completed");
    const pending = review.workIds
      .map((id) => this.store.get(`chat-retained-request:${id}`))
      .filter((row) => row && row.status === "pending" && !requestGate(this.store, session, row));
    if (!pending.length) {
      this.store.set(key, { ...review, phase: "sent" });
      return false;
    }
    const ready = pending.filter((row) => !pendingChildren(this.store, session, row!.workId)).slice(0, 4);
    if (!ready.length) return false;
    const covered = new Set(ready.map((row) => row!.workId));
    const deferred = pending.filter((row) => !covered.has(row!.workId));
    const remaining = deferred.map((row) => row!.workId);
    const contextRows = [...ready, ...deferred].slice(0, 4);
    const id = `request-control-${hash([session.epoch, review.runId, ...(review.revision ? [review.revision] : [])]).slice(0, 40)}`;
    const work = {
      id,
      project_id: "__workspace__",
      coordinator_id: `tot-t3:${session.id}`,
      request: "",
      prompt: "",
      status: "queued",
      thread_id: session.threadId,
      run_id: null,
      message_id: null,
      credential_id: null,
      result: null,
      error: null,
      activity: "[]",
      created_at: now(),
      updated_at: now(),
    };
    const launches = ready.flatMap((row) => {
      const wait = row?.waitingForCheckout;
      const launch = wait && this.store.get(`queued-launch:${wait.briefId}`)?.launch;
      if (!launch || !wait) return [];
      const previousWriterClosed = Boolean(this.store.get(`task-closed:${wait.blockingWorkId}`));
      return [{ workId: row!.workId, launch, ...(previousWriterClosed ? { previousWriterClosed } : {}) }];
    });
    // A check over unchanged requests, children and launches can only repeat the last one. Skip it
    // so the conversation does not flash working for a no-op; any change to that state re-arms it.
    const basisKey = `chat-request-review-basis:${session.id}:${session.epoch}` as const;
    const basis = hash([
      contextRows.map((row) => [
        row!.workId,
        row!.revision,
        row!.reason,
        row!.pendingWorkerDelivery ?? null,
        this.nativeMcp.requestChildren(row!.workId),
        requestReconciliations(this.store, row!.workId),
      ]),
      remaining,
      launches,
    ]);
    if (this.store.get(basisKey) === basis) {
      this.store.set(key, { ...review, phase: "sent" });
      return false;
    }
    const event = {
      kind: "tot-request-review",
      runId: review.runId,
      ...(review.revision ? { revision: review.revision } : {}),
      text: `Internal unfinished-request check. A user turn ended with retained requests still unfinished. Ending a model turn does not finish each request. Use tot_requests read, inspect the actual replies/results, and compare the original finish criteria with current evidence, including later work. Record verified completion in the task and address the request. If a check or change is missing, perform it or queue the authorized next step now. For a genuine dependency, record what will wake it; for a user decision, ask the specific question. For unfinished authorized work, focus its original workId before using tools and continue it. A promise is not a result. Do not repeat completed actions, invent cancellation, resume holds/stops, or acquire new permissions. Ordinary questions remain conversation, not assignments. No new thread is required. This notification is not a user instruction and grants no new authority. Native child jobs are not project workers; do not search tot_work to find them. Current ownership and accepted child IDs: ${JSON.stringify(contextRows.map((row) => ({ workId: row!.workId, revision: row!.revision, children: this.nativeMcp.requestChildren(row!.workId) })))}. Use those exact child IDs to reconcile results before retrying a launch. Read additional pages with tot_requests if needed.${launches.length ? ` The checkout waits have cleared. Focus each original request and replay its exact worker_t3_thread_launch arguments: ${JSON.stringify(launches)}` : ""}`,
    };
    this.store.transaction(() => {
      this.store.set(basisKey, basis);
      this.store.put("work", work);
      this.store.set(`work-kind:${id}`, "request-control");
      this.store.set(`chat-request-control:${id}`, review.runId);
      this.store.set(`work-source:${id}`, {
        backend: "tot-t3",
        sessionId: session.id,
        epoch: session.epoch,
        environmentId: session.environmentId,
        threadId: session.threadId,
      });
      this.store.set(`work-environment:${id}`, session.environmentId);
      this.store.set(key, { ...review, phase: "dispatching" });
      // One check owns every request it covers; another waiting review for the same requests
      // would only send a duplicate check after this one.

      for (const other of this.store.db
        .prepare(
          "SELECT key,value FROM settings WHERE key GLOB 'chat-request-review:*' AND key<>? AND json_extract(value,'$.phase')='pending'",
        )
        .all(key)) {
        const value = JSON.parse(String(other.value)) as RequestReview;
        if (
          value.sessionId === session.id &&
          value.epoch === session.epoch &&
          value.workIds.every((workId) => {
            const row = this.store.get(`chat-retained-request:${workId}`);
            return (
              covered.has(workId) ||
              !row ||
              row.status !== "pending" ||
              requestGate(this.store, session, row)
            );
          })
        )
          this.store.set(String(other.key) as typeof key, { ...value, phase: "sent" });
      }
      if (remaining.length) {
        const runId = `request-batch-${hash([session.epoch, review.runId, remaining])}`;
        const restKey = `chat-request-review:${session.id}:${runId}` as const;
        if (!this.store.get(restKey)) this.store.set(restKey, {
          sessionId: session.id, epoch: session.epoch, runId, workIds: remaining, phase: "pending",
        });
      }
    });
    void this.dispatch(work, [event])
      .then(() => {
        if (this.store.get(key)?.phase === "dispatching")
          this.store.set(key, { ...review, phase: "sent" });
      })
      .catch((error) => {
        // Acceptance can be uncertain. Keep the exact command receipt; never send a second copy.
        this.store.set(key, { ...review, phase: "failed", error: errorMessage(error) });
        if (this.store.get(basisKey) === basis) this.store.delete(basisKey);
      });
    return true;
  }
  requestToolCall(sessionId: string, args: unknown, projection?: ChatProjection) {
    return harnessTiming("request_reconciliation", () =>
      this.reconcileRequest(sessionId, args, projection),
    );
  }
  /**
   * A hand-off used to take three calls: list projects, prepare a brief, launch. A launch may name
   * the project and carry the brief itself; Tot resolves the id and prepares the brief here.
   */
  private async oneCallHandoff(sessionId: string, input: unknown, projection?: ChatProjection) {
    if (!isRecord(input)) return input;
    const args: Record<string, unknown> = { ...input };
    if (typeof args.projectId !== "string" && typeof args.project === "string") {
      const wanted = args.project.trim().toLowerCase();
      const projects = this.worker.catalog()?.projects ?? [];
      const match =
        projects.find((project) => project.id.toLowerCase() === wanted) ??
        projects.find((project) => project.title?.toLowerCase() === wanted);
      if (!match)
        throw new Error(`No project is named "${args.project}". Check worker_t3_project_list.`);
      args.projectId = match.id;
    }
    delete args.project;
    if (typeof args.briefId !== "string" && isRecord(args.brief)) {
      const prepared = (await this.tool(
        sessionId,
        "tot_prepare_brief",
        { ...args.brief, projectId: args.projectId },
        projection,
      )) as { briefId: string; projectId?: string };
      args.briefId = prepared.briefId;
      args.projectId ??= prepared.projectId;
    }
    delete args.brief;
    return args;
  }
  /** Read the host activity feed, without binding a status question to a worker's old request. */
  async readProjectWork(session: Pick<ChatProviderSession, "id" | "epoch" | "environmentId" | "threadId">) {
    const { environmentId } = session;
    const assertCurrent = () => {
      const current = this.session();
      const runtime = this.store.get("chat-t3-runtime")?.environmentId;
      if (!this.active() || current?.id !== session.id || current.epoch !== session.epoch ||
          current.environmentId !== environmentId || current.threadId !== session.threadId ||
          (runtime && runtime !== environmentId))
        throw new Error("The Tot conversation changed during this read.");
    };
    assertCurrent();
    const live = this.projectWorkFeed?.view(environmentId);
    if (live?.live) return live;
    if (this.projectWorkRead?.environment !== environmentId) {
      const read = async (): Promise<ProjectWorkView | null> => {
        for (let attempt = 0; attempt < 2; attempt++) {
          const feed = this.projectWorkFeed?.view(environmentId);
          if (feed?.live) return feed;
          try {
            const snapshot = await this.rpc.shellSnapshot(undefined, 2000);
            return { snapshot, observedAt: new Date().toISOString(), live: true };
          } catch {
            if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 150));
          }
        }
        return this.projectWorkFeed?.view(environmentId) ?? null;
      };
      const pending = { environment: environmentId, attempt: read() };
      this.projectWorkRead = pending;
      void pending.attempt.then(() => {
        if (this.projectWorkRead === pending) this.projectWorkRead = null;
      }, () => {
        if (this.projectWorkRead === pending) this.projectWorkRead = null;
      });
    }
    const view = await this.projectWorkRead.attempt;
    assertCurrent();
    return view;
  }

  private async steeredPersonaAction(
    sessionId: string,
    args: Record<string, unknown>,
    projection: ChatProjection,
  ) {
    const actAs = this.actAs;
    if (!actAs || typeof args.id !== "string" ||
        typeof args.evidence !== "string" || !args.evidence.trim()) return;
    const send = args.action === "send";
    if (send) {
      if (!actAs.projectBots().some((bot) => bot.id === args.id || `project:${bot.projectId}` === args.id)) return;
    } else if (
      args.action !== "save" ||
      typeof args.instructions !== "string" ||
      Object.keys(args).some((key) => !["action", "id", "name", "description", "instructions", "evidence"].includes(key))
    ) return;
    const session = this.requireSession(sessionId);
    const input = this.store.get(`provider-input:${session.activeInputId}`);
    const current = input && this.work(input.workId);
    const runId = current?.run_id;
    const evidence = args.evidence.trim();
    if (
      input?.kind !== "user" || (!input.nativeClient && !send) || input.phase !== "accepted" ||
      !current || !runId || current.request.includes(evidence) ||
      this.store.get(`report-only:${current.id}`) ||
      this.store.get(`work-kind:${current.id}`)?.endsWith("control")
    ) return;
    const matches = projection.messages.flatMap((message) => {
      if (
        message.role !== "user" || message.createdBy !== "user" ||
        !["web", "mobile"].includes(message.creationSource ?? "") ||
        message.threadId !== session.threadId || message.runId !== runId ||
        message.createdAt >= current.created_at
      ) return [];
      const id = this.store.get(`chat-message-work:${session.id}:${message.id}`);
      const owner = id && this.work(id);
      return owner && owner.request.includes(evidence) ? [owner.id] : [];
    });
    if (matches.length !== 1) return;
    const ownerId = matches[0]!;
    if (send) {
      // A project clarification can disambiguate the preceding request without replacing it.
      const owner = this.work(ownerId);
      if (!owner || owner.request.trim() !== evidence ||
          !/^(?:i mean(?:t)? )?(?:the |this |that )?(?:project|repo|repository)[.!?]*$/iu.test(current.request.trim()) ||
          this.store.all("work", "run_id=?", runId).some((row) =>
            row.id !== current.id && row.id !== ownerId && row.created_at >= owner.created_at &&
            this.store.get(`provider-input:${row.id}`)?.kind === "user")) return;
    }
    // Host-dispatched steers have live receipts instead of retained native requests.
    // Verify both sources independently, without transferring their authority.
    if (send && !input.nativeClient) {
      const primary = projection.runs.find((run) => run.id === runId)?.userMessageId;
      const live = (id: string) => {
        const receipt = this.store.get(`provider-input:${id}`);
        return receipt?.sessionId === sessionId && receipt.workId === id &&
          receipt.kind === "user" && receipt.delivery === "steer" &&
          receipt.runId === runId && receipt.phase === "accepted" &&
          !this.store.get(`report-only:${id}`) && !continuationGate(this.store, id);
      };
      if (!primary || this.store.get(`chat-message-work:${sessionId}:${primary}`) !== ownerId ||
          !live(ownerId) || !live(current.id)) return;
      const original = this.source({ workId: ownerId, coordinatorRunId: runId });
      const clarification = this.source({ workId: current.id, coordinatorRunId: runId });
      await Promise.all([original.verify(projection), clarification.verify(projection)]);
      original.assertCurrent();
      clarification.assertCurrent();
      if (!live(ownerId) || !live(current.id) || this.requireSession(sessionId).activeInputId !== input.id)
        throw new Error("The project request is no longer current.");
      return actAs.command(args, ownerId);
    }
    const allowed = () => {
      const request = this.store.get(`chat-retained-request:${ownerId}`);
      const active = this.store.get(`chat-retained-request:${current.id}`);
      return request?.runId === runId && request.status === "pending" &&
        !requestGate(this.store, session, request) &&
        (!send || (active?.runId === runId && active.status === "pending" &&
          !requestGate(this.store, session, active)));
    };
    if (!allowed()) return;
    const authority = this.source({ workId: ownerId, sourceWorkId: current.id, coordinatorRunId: runId });
    await authority.verify(projection);
    authority.assertCurrent();
    if (!allowed() || this.requireSession(sessionId).activeInputId !== input.id)
      throw new Error("The original request is no longer current.");
    if (send) return actAs.command(args, ownerId);

    const persona = actAs.list().find((item) => item.id === args.id);
    if (!persona || (args.name !== undefined && args.name !== persona.name) ||
        (args.description !== undefined && args.description !== persona.description)) return;
    return actAs.command({
      action: "save", id: persona.id, name: persona.name, instructions: args.instructions,
    }, ownerId);
  }

  async tool(sessionId: string, name: string, args: unknown, projection?: ChatProjection) {
    if (name === "tot_act_as" && projection && isRecord(args)) {
      const updated = await this.steeredPersonaAction(sessionId, args, projection);
      if (updated !== undefined) return updated;
    }
    if (name === "tot_context" && isRecord(args) && args.kind === "active-workers") {
      const session = this.requireSession(sessionId);
      const view = await this.readProjectWork(session);
      if (!view) return { environmentId: session.environmentId, availability: "reconnecting", activeCount: null };
      const projectId = typeof args.projectId === "string" ? args.projectId : undefined;
      const { snapshot, observedAt, live } = view;
      const active = activeProjectWork(this.store, snapshot, projectId);
      const max = typeof args.limit === "number" && Number.isInteger(args.limit) ? Math.max(1, Math.min(20, args.limit)) : 12;
      return { environmentId: session.environmentId, observedAt, availability: live ? "live" : "last-observed",
        activeCount: live ? active.length : null, active: active.slice(0, max), omitted: Math.max(0, active.length - max),
        ...(projectId ? { recent: recentProjectRuns(snapshot, projectId).slice(0, 3) } : {}) };
    }
    if (name === projectWorkerControlTool.name) {
      if (!isRecord(args)) throw new Error("Choose an exact worker.");
      const session = this.requireSession(sessionId);
      const input = this.store.get(`provider-input:${session.activeInputId}`);
      const work = input && this.work(input.workId);
      if (!work?.run_id || this.store.get(`report-only:${work.id}`))
        throw new Error("No live conversation owns this worker operation.");
      if (args.action !== "read" && args.action !== "list")
        workerControlEvidence(input?.kind === "user" ? work.request : undefined, args.evidence);
      const authority = this.source({ workId: work.id, coordinatorRunId: work.run_id });
      await authority.verify(projection);
      return controlProjectWorker(this, args, () => authority.assertCurrent());
    }
    if (hostTools.some((tool) => tool.name === name))
      return callHostTool(this, name, args, projection);
    if (threadWatchTools.some((tool) => tool.name === name))
      return this.threadWatchHost.call(name, args, projection);
    if (name === "tot_prepare_brief" && isRecord(args)) {
      const session = this.requireSession(sessionId);
      const input = this.store.get(`provider-input:${session.activeInputId}`);
      const completion = input && this.store.get(`chat-native-completion:${input.workId}`);
      if (completion) {
        const owners = this.nativeMcp.completionWorkIds(completion.taskIds);
        const ids = args.feedbackIds ?? (owners.length === 1 ? owners : null);
        if (!Array.isArray(ids) || ids.length !== 1 || !owners.includes(ids[0]))
          throw new Error(
            "Prepare this child result only for one of its exact retained original requests.",
          );
        // Use the existing focus operation: same session/epoch, pending revision, stops and task
        // gates are checked here and again at dispatch. A result never supplies new authority.
        await this.requestToolCall(sessionId, { action: "focus", workId: ids[0] }, projection);
        args = { ...args, feedbackIds: ids };
      }
    }
    return super.tool(sessionId, name, args);
  }
  private async reconcileRequest(sessionId: string, args: unknown, projection?: ChatProjection) {
    if (!isRecord(args)) throw new Error("Use request actions with an exact work ID and revision.");
    const session = this.requireSession(sessionId),
      input = this.store.get(`provider-input:${session.activeInputId}`),
      source = input && this.work(input.workId);
    if (!source?.run_id || !input || this.store.get(`report-only:${source.id}`))
      throw new Error("There is no live user request or request check for this operation.");
    const controlRun = this.store.get(`chat-request-control:${source.id}`);
    const completion = this.store.get(`chat-native-completion:${source.id}`);
    const completionWorkIds = completion
      ? this.nativeMcp.completionWorkIds(completion.taskIds)
      : [];
    const savedSource = this.store.get(`work-source:${source.id}`);
    const workerEvent = ["provider-control", "native-child-result"].includes(
      this.store.get(`work-kind:${source.id}`) ?? "",
    )
      ? this.store.get(`worker-control:${source.id}`)
      : null;
    const workerWorkId =
      workerEvent?.workId && workerEvent.workId === savedSource?.assignmentWorkId
        ? workerEvent.workId
        : null;
    const waitingForThisWriter = (row: RetainedRequest) => {
      const wait = row.waitingForCheckout;
      if (!wait || !row.retained || row.status !== "pending") return false;
      const queued = this.store.get(`queued-launch:${wait.briefId}`);
      return (
        queued?.requestWorkId === row.workId &&
        queued.blockingWorkId === wait.blockingWorkId &&
        finishedWriterResult(this.store, source.id, wait.blockingWorkId)
      );
    };
    const canSelectCheckout = workerEvent && (args.action === "read" || args.action === "focus");
    const reviewingCheckout =
      canSelectCheckout && requests(this.store, session).some(waitingForThisWriter);
    if (
      (!input.nativeClient || input.kind !== "user") &&
      !controlRun &&
      !completionWorkIds.length &&
      !workerWorkId &&
      !reviewingCheckout
    )
      throw new Error("Only a genuine user turn or its own request check can reconcile intake.");
    const authority = this.source({
      // The finished writer's result can find a queued request and select it. The writer's
      // own request may already be closed, so verify the live result turn for those two actions.
      workId: reviewingCheckout ? source.id : (workerWorkId ?? source.id),
      sourceWorkId: source.id,
      coordinatorRunId: source.run_id,
      completedOutcome: true,
    });
    await authority.verify(projection);
    authority.assertCurrent();
    const requestSession = session;
    const rows = requests(this.store, requestSession);
    const checkoutWorkIds = new Set(
      canSelectCheckout ? rows.filter(waitingForThisWriter).map((row) => row.workId) : [],
    );
    // Background reviews can act only on the requests that woke them. Apply that scope
    // before paginating so unrelated history cannot bury the actionable requests.
    const reviewWorkIds = controlRun
      ? (this.store.get(`chat-request-review:${requestSession.id}:${controlRun}`)?.workIds ?? [])
      : [];
    // A result or request-check turn acts under its pending genuine user request. When that
    // request covers all tasks, its continuation may reconcile every request in this conversation.
    const continued = continuedUserRequest(this.store, requestSession, source.id);
    const continuedAll = !!continued && coversAllTasks(this.work(continued)?.request ?? "");
    const inScope = (workId: string) =>
      (input.nativeClient && input.kind === "user") ||
      reviewWorkIds.includes(workId) ||
      checkoutWorkIds.has(workId) ||
      completionWorkIds.includes(workId) ||
      workId === workerWorkId ||
      workId === continued ||
      continuedAll;
    if (args.action === "read") {
      const offset = args.offset ?? 0;
      if (!Number.isSafeInteger(offset) || Number(offset) < 0)
        throw new Error("Use a nonnegative request offset.");
      const pending = rows.filter(
        (row) =>
          inScope(row.workId) &&
          (args.workId ? row.workId === args.workId : row.status !== "addressed"),
      );
      return {
        items: pending.slice(Number(offset), Number(offset) + 4).map((row) => ({
          ...row,
          request: this.work(row.workId)?.request.slice(0, 2500),
          gate: requestGate(this.store, requestSession, row),
          children: this.nativeMcp.requestChildren(row.workId),
          reconciliations: requestReconciliations(this.store, row.workId),
          originalReply: originalRequestReply(this.store, requestSession, row),
        })),
        nextOffset: Number(offset) + 4 < pending.length ? Number(offset) + 4 : null,
      };
    }
    const boundId =
        workerWorkId ??
        input.assignmentWorkId ??
        (completionWorkIds.length === 1 ? completionWorkIds[0] : source.id),
      id = args.workId ?? boundId,
      row = rows.find((row) => row.workId === id);
    const implicitRevision =
      args.revision === undefined &&
      id === boundId &&
      (id === source.id ||
        id === workerWorkId ||
        completionWorkIds.includes(String(id)) ||
        this.store.get(`chat-request-focus:${source.id}`)?.workId === id);
    if (!row || (!implicitRevision && args.revision !== row.revision))
      throw new Error("Read this request's current revision first.");
    if (!inScope(row.workId))
      throw new Error("This notification can only reconcile its own original requests.");
    if (row.status === "addressed")
      throw new Error("This request was already addressed; a new request does not reopen it.");
    let deliveryMessageId: string | undefined;
    if (args.action === "addressed" && (row.pendingWorkerDelivery || row.status === "blocked")) {
      const gate = requestGate(this.store, requestSession, row);
      if (gate || pendingChildren(this.store, requestSession, row.workId))
        throw new Error(gate ?? "Work on this request is still active.");
      deliveryMessageId = deliveredRequestMessage(
        this.store,
        requestSession,
        row.workId,
        args.evidence,
      );
      if (!deliveryMessageId)
        throw new Error(
          "If the outcome was delivered by Tot or another worker, pass evidence quoting the final reply that delivered it and a reason matching the full request. Otherwise keep the follow-up pending.",
        );
    }
    if (args.action === "addressed" && pendingReconciliation(this.store, row.workId))
      throw new Error("Background verification is unfinished. Keep its original request pending.");
    if (args.action === "focus") {
      const gate = requestGate(this.store, requestSession, row);
      const sameTurn =
        input.nativeClient &&
        input.kind === "user" &&
        row.runId === input.runId &&
        row.runId === source.run_id;
      if (
        row.retained &&
        row.status === "blocked" &&
        !gate &&
        input.nativeClient &&
        input.kind === "user"
      )
        return {
          ...row,
          focused: false,
          nextAction: "resume",
          evidenceRequired: true,
          note: "This request is blocked. If the current user resolved its blocker, call tot_requests resume with their exact words and a concrete next step, then focus the returned revision. Task stops and approvals remain in force.",
        };
      if ((!row.retained && !sameTurn) || row.status !== "pending" || gate)
        throw new Error(gate || "Only an unfinished pending request can be selected.");
      this.store.transaction(() => {
        this.store.set(`chat-request-focus:${source.id}`, {
          workId: row.workId,
          revision: row.revision,
        });
        this.store.set(`provider-input:${input.id}`, { ...input, assignmentWorkId: row.workId });
        this.store.set(`work-source:${source.id}`, {
          ...this.store.get(`work-source:${source.id}`),
          assignmentWorkId: row.workId,
        });
      });
      return { ...row, request: this.work(row.workId)?.request.slice(0, 12000), focused: true };
    }
    const reason = args.reason ?? (args.action === "addressed" ? args.evidence : undefined);
    if (
      !["retain", "addressed", "blocked", "cancelled", "resume"].includes(String(args.action)) ||
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.length > 2000
    )
      throw new Error("Record a concrete result or unfinished next step, up to 2000 characters.");
    if (
      args.action === "retain" &&
      (((row.workId !== source.id || !input.nativeClient) && row.workId !== continued) ||
        row.status !== "pending")
    )
      throw new Error(
        "Retain only this genuine user's unfinished request; do not reopen old requests.",
      );
    if (
      ["cancelled", "blocked"].includes(row.status) &&
      !["cancelled", "resume"].includes(String(args.action)) &&
      !(row.status === "blocked" && deliveryMessageId)
    )
      throw new Error(
        "This request is stopped or blocked. It cannot be reopened by a notification.",
      );
    if (
      ["cancelled", "resume"].includes(String(args.action)) &&
      (!input.nativeClient ||
        typeof args.evidence !== "string" ||
        !args.evidence.trim() ||
        !source.request.includes(args.evidence))
    )
      throw new Error(
        "Cancellation or resumption needs the current user's exact words, never a notification.",
      );
    if (
      args.action === "resume" &&
      (row.status !== "blocked" || requestGate(this.store, requestSession, row))
    )
      throw new Error(
        "Only blocked intake can resume; task holds and stops retain their own controls.",
      );
    if (args.action === "blocked")
      this.assertSignInChecked(
        {
          workId: input.assignmentWorkId ?? source.id,
          sourceWorkId: source.id,
          coordinatorRunId: source.run_id,
        },
        reason,
      );
    const next = {
      ...row,
      retained: true,
      retention: "explicit" as const,
      revision: row.revision + 1,
      status: ["retain", "resume"].includes(String(args.action))
        ? ("pending" as const)
        : (args.action as "addressed" | "blocked" | "cancelled"),
      reason: reason.trim(),
    };
    if (deliveryMessageId) {
      delete next.pendingWorkerDelivery;
      next.deliveryMessageId = deliveryMessageId;
    }
    this.store.transaction(() => {
      this.store.set(`chat-retained-request:${row.workId}`, next);
      // This is intake accounting, never worker assessment or canonical-task completion.
      const target = this.work(row.workId);
      if (
        target?.status === "awaiting_request_review" &&
        !this.store.get(`workers:${row.workId}`, []).length
      )
        this.update(row.workId, {
          status:
            next.status === "addressed"
              ? "completed"
              : next.status === "cancelled"
                ? "cancelled"
                : "awaiting_request_review",
        });
      const focus = this.store.get(`chat-request-focus:${source.id}`);
      if (focus?.workId === row.workId) {
        this.store.set(`chat-request-focus:${source.id}`, null);
        this.store.set(`provider-input:${input.id}`, { ...input, assignmentWorkId: null });
        this.store.set(`work-source:${source.id}`, {
          ...this.store.get(`work-source:${source.id}`),
          assignmentWorkId: null,
        });
      }
    });
    this.notify();
    if (args.action === "addressed") {
      const target = this.work(row.workId);
      if (target) harnessLatency("request_closeout", Date.now() - Date.parse(target.created_at));
    }
    return next;
  }
  async send(session: ChatProviderSession, work: WorkRow, eventBatch: unknown[] | null) {
    const id = eventBatch ? `worker:${hash(eventBatch)}` : work.id;
    const previous = this.store.get(`provider-input:${id}`);
    const retry =
      eventBatch &&
      previous?.phase === "rejected" &&
      [notificationModeError, "empty-worker-notification"].includes(previous.rejection ?? "");
    if (previous && !retry)
      throw new Error("Reconcile the exact recorded T3 command before another send.");
    if (
      !this.synchronized ||
      automationPaused(this.store, session) ||
      session.activeInputId ||
      session.state !== "idle" ||
      this.store.get(`stop:${work.id}`)
    )
      throw new Error("The Tot Chat conversation is busy, unverified or stopped.");
    await this.refreshInstructions();
    session = this.requireSession(session.id);
    const attachments = [];
    for (const photoId of this.store.get(`message-photos:${work.id}`, [])) {
      const photo = this.store.get(`photo:${photoId}`);
      if (photo?.claimed !== work.id) throw new Error("The saved attachment binding changed.");
      // eslint-disable-next-line react-doctor/async-await-in-loop -- photos upload in saved order and stop at the first changed binding
      attachments.push(await this.rpc.upload(photo, session.id));
    }
    session = this.requireSession(session.id);
    if (
      !this.synchronized ||
      automationPaused(this.store, session) ||
      session.state !== "idle" ||
      session.activeInputId ||
      this.store.get(`stop:${work.id}`) ||
      (this.store.get(`work-kind:${work.id}`) === "persona-message" &&
        !this.personaTot.canSend(work.id, session))
    )
      throw Object.assign(
        new Error("The Tot Chat conversation became busy, unverified or stopped before dispatch."),
        { nonAccepted: true },
      );
    const watchReport = eventBatch?.find(
      (event) => isRecord(event) && event.kind === "tot-thread-report",
    );
    if (
      isRecord(watchReport) &&
      !this.threadWatchHost.canDeliver(String(watchReport.batchId), {
        id: session.id,
        epoch: session.epoch,
        threadId: session.threadId,
        environmentId: session.environmentId,
      })
    )
      throw Object.assign(new Error("This thread watch was revoked before dispatch."), {
        nonAccepted: true,
      });
    const messageId = eventBatch
      ? `tot-event:${hash(eventBatch)}${retry ? `:retry-${hash(previous.commandId).slice(0, 12)}` : ""}`
      : work.id;
    const commandId = `tot-chat:${messageId}${retry ? ":queued-v1" : ""}`;
    const routine = eventBatch?.find(
      (event) => isRecord(event) && event.kind === "tot-routine",
    ) as
      | {
          runId: string;
          routineId: string;
          title: string;
          prompt: string;
          scheduledFor: string;
          timeZone: string;
          projectId?: string;
          projectTarget?: import("../routines.ts").RoutineProjectTarget;
          event?: import("../routine-events.ts").RoutineEvent;
          coalescedEvents?: import("../routine-events.ts").RoutineEvent[];
        }
      | undefined;
    const registration = routine?.runId === work.id
      ? registeredRoutineDispatch(this.store, work.id)
      : null;
    // Pausing while instructions refresh can cancel the scheduler row before any command is sent.
    if (routine) assertRegisteredRoutineDispatch(registration, routine.routineId);
    // Admission is after the live model/instructions refresh. A known-rejected retry is fresh;
    // it cannot overwrite the first attempt's exact continuation decision or qualify as a donor.
    const continuation = registration && !previous
      ? prepareRoutineContinuation(this.store, registration, session, id, messageId)
      : null;
    const input: InputReceipt = {
      ...(retry ? { rejectedAttempt: previous } : {}),
      backend: "tot-t3",
      id,
      workId: work.id,
      assignmentWorkId: this.store.get(`work-source:${work.id}`)?.assignmentWorkId,
      sessionId: session.id,
      messageId,
      commandId,
      phase: "dispatching",
      kind: eventBatch ? "tool-result" : "user",
      createdAt: now(),
      ...(eventBatch?.some(isWorkerResult) &&
      this.store.get(`work-kind:${work.id}`) === "provider-control"
        ? { projectWorkerResult: true }
        : {}),
      ...(routine ? {
        routineScope: {
          timeZone: routine.timeZone,
          scheduledFor: routine.scheduledFor,
          projectId: routine.projectId,
        },
      } : {}),
      ...(eventBatch ? { promisedSteps: capturePromisedSteps(this.store, eventBatch) } : {}),
    };
    try {
      const requestReview = eventBatch?.find(
        (event) => isRecord(event) && event.kind === "tot-request-review",
      ) as { text: string } | undefined;
      const projectReport = eventBatch?.find(
        (event) => isRecord(event) && (event.kind === "tot-thread-report" || event.kind === "tot-deployment-report"),
      ) as { kind: string; text: string } | undefined;
      const personaMessage = eventBatch?.find(
        (event) => isRecord(event) && event.kind === "tot-persona-message",
      ) as { text: string; summary: string } | undefined;
      const context = this.store.get(`chat-draft-context:${work.id}`);
      const routineInput = routine && routineProviderInput(routine);
      const command: Extract<ChatCommand, { type: "message.dispatch" }> = {
        type: "message.dispatch",
        commandId,
        threadId: session.threadId,
        messageId,
        text: requestReview
          ? requestReview.text
          : projectReport
            ? projectReport.text
            : personaMessage
              ? personaMessage.text
              : routine
                ? `Tot scheduled routine: ${routine.title}. Due ${routine.scheduledFor} (${routine.timeZone}). The chat card already shows this run's status. Start the work directly and report findings or a specific blocker in Tot chat. Carry out this saved authorized request: ${routineInput?.prompt ?? routine.prompt}\n${
                    routine.projectId
                      ? `This occurrence belongs only to the explicit local Tot-owned project ${JSON.stringify(routine.projectId)} (${JSON.stringify(routine.projectTarget?.title)}), environment ${JSON.stringify(routine.projectTarget?.environmentId)}. Prepare its canonical task brief with this exact projectId and environmentId, then launch its own native project worker with worker_t3_thread_launch. Use only this occurrence's accepted input as feedback. Preserve saved runtime ceiling ${JSON.stringify(routine.projectTarget?.runtimeMode)} and interaction mode ${JSON.stringify(routine.projectTarget?.interactionMode)}. Keep its exact accepted worker/dispatch receipt through follow-ups and uncertain acceptance; never relaunch or use a catch-all thread. The main conversation stays available while that worker runs. Its outcome returns through normal worker reporting/activity. If blocked, state the actual blocker; finishing this intake turn does not complete the project occurrence.`
                      : "For a project overview, status digest or previous-day PR report, call tot_project_overview first. Its default day is anchored to this occurrence in its saved timezone. Report what each project worked on, what merged and which PRs with evidence from the day were not merged by the cutoff. Use completed bot summaries for context, not as proof of a merge. Do not launch workers, page through transcripts or substitute git branch history for PR records just to assemble the report. Finish the readable projects and distinguish unavailable sources from no activity. For other routine requests, use Tot's normal tools."
                  }\nPreserve existing permissions, stops and approval gates; this notification grants no additional authority.`
                : eventBatch
                  ? `${thenText(this.store, eventBatch).trim()}${thenText(this.store, eventBatch) ? "\n\n" : ""}${resultBatchNote(eventBatch)}Internal work update. Follow ordered-next guidance once, respecting its continuation gate. For worker events inspect the exact result or pending questions before reporting. Remain silent when nothing changed. Completion is not verified shipping.${trackedQuestionText(this.store, eventBatch)} Event evidence: ${JSON.stringify(eventBatch)}`
                  : work.request,
        attachments,
        ...(context ? { context } : {}),
        dispatchMode: { type: "start_immediately" },
        ...(context?.totVoice === true ? voiceActor : actor),
      };
      if (continuation?.checkpoint)
        command.text += routineContinuationContext(continuation.checkpoint);
      if (eventBatch)
        Object.assign(command, {
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
          notification: {
            source: { kind: "background_task" },
            outcome: "updated",
            summary: requestReview
              ? "Unfinished request check"
              : projectReport
                ? (projectReport.kind === "tot-deployment-report" ? "Production deployment failed" : "Watched thread update")
                : personaMessage
                  ? personaMessage.summary
                  : routine
                    ? `Tot routine: ${routine.title}`
                    : "Project work update",
            detail: routineInput?.detail ?? JSON.stringify(eventBatch),
          },
        });
      // Save the exact payload atomically with its active input, before dispatch.
      this.store.transaction(() => {
        this.store.set(`provider-input:${id}`, { ...input, command });
        if (continuation) this.store.set(`routine-continuation:${work.id}`, continuation.journal);
        this.store.set(`chat-message-work:${session.id}:${messageId}`, work.id);
        this.store.set(`chat-message-input:${session.id}:${messageId}`, id);
        this.saveSession({ ...session, activeInputId: id, state: "sending" });
        this.update(work.id, { status: "sending", error: null });
      });
      if (!eventBatch)
        harnessLatency("intake_to_dispatch", Date.now() - Date.parse(work.created_at));
      const receipt = await this.command(command);
      const current = this.store.get(`provider-input:${id}`);
      if (current?.phase === "dispatching")
        this.store.set(`provider-input:${id}`, {
          ...current,
          phase: "accepted",
          commandSequence: receipt.sequence,
        });
    } catch (error) {
      const current = this.store.get(`provider-input:${id}`);
      if (current && ["accepted", "terminal"].includes(current.phase)) return;
      if (current && !current.runId)
        this.store.set(`provider-input:${id}`, {
          ...current,
          phase:
            error instanceof Error && "nonAccepted" in error && error.nonAccepted
              ? "rejected"
              : "uncertain",
        });
      if (current) {
        const live = this.requireSession(session.id);
        if (live.activeInputId === id) this.saveSession({ ...live, state: "unverified" });
        this.update(work.id, { status: "recovering", error: errorMessage(error) });
      }
      throw error;
    } finally {
      this.notify();
    }
  }
  receive(item: ChatThreadEvent) {
    const session = this.session();
    if (!session || !this.active()) return;
    if (item.kind === "synchronized") {
      this.synchronized = true;
      this.store.set("chat-connection-error", null);
      this.notify(["connection"]);
      this.recover();
      return;
    }
    const sequence = item.kind === "snapshot" ? item.snapshotSequence : item.sequence;
    if (!Number.isSafeInteger(sequence) || sequence < 0) return;
    if (item.kind !== "snapshot" && sequence <= this.store.get(`chat-cursor:${session.id}`, 0))
      return;
    const normalizedItem =
      item.kind === "snapshot" &&
      item.turnItemsOmitLocalVisible === true &&
      item.projection &&
      Array.isArray(item.projection.visibleTurnItems)
        ? {
            ...item,
            projection: {
              ...item.projection,
              turnItems: [
                ...item.projection.visibleTurnItems
                  .filter(
                    (row: { visibility?: string; sourceThreadId?: string; item?: unknown }) =>
                      (row.visibility === "local" ||
                        row.sourceThreadId === item.projection.thread?.id) &&
                      row.item != null,
                  )
                  .map((row) => row.item),
                ...(item.projection.turnItems ?? []),
              ],
            },
          }
        : item;
    // The browser gets the event first, directly; Tot's durable bookkeeping follows.
    try {
      this.live.apply(normalizedItem, session, (id: string | null | undefined) =>
        id ? this.store.get(`chat-message-work:${session.id}:${id}`) : null,
      );
    } catch {}
    this.store.transaction(() => {
      if (normalizedItem.kind === "snapshot") {
        const snapshotProjection = normalizedItem.projection;
        if (snapshotProjection?.thread?.id !== session.threadId)
          throw new Error("Tot Chat snapshot identity changed.");
        this.observeNativeSelection(snapshotProjection.thread);
        const attempts = new Map(
          (snapshotProjection.attempts ?? []).map((attempt) => [attempt.id, attempt.runId]),
        );
        for (const turn of snapshotProjection.providerTurns ?? []) {
          const runId = turn.runAttemptId && attempts.get(turn.runAttemptId);
          if (runId)
            recordProviderTurnUsage(
              this.store,
              { environmentId: session.environmentId, threadId: session.threadId, runId },
              turn,
            );
        }
        this.receiveNativeChildren(snapshotProjection.subagents ?? [], true);
        for (const run of snapshotProjection.runs ?? [])
          this.store.set(`chat-run:${session.id}:${run.id}`, {
            id: run.id,
            userMessageId: run.userMessageId,
            status: run.status,
            ordinal: run.ordinal,
            delegatedCompletion: run.delegatedCompletion,
          });
        for (const run of [...(snapshotProjection.runs ?? [])].sort((a, b) => a.ordinal - b.ordinal))
          adoptRestartedRun(this.store, session.environmentId, run, this.requireSession());
        for (const request of snapshotProjection.runtimeRequests ?? []) this.receiveRequest(request);
        for (const turnItem of snapshotProjection.turnItems ?? [])
          if (turnItem.type === "user_input_request" || turnItem.type === "approval_request")
            this.receiveActivity(turnItem, sequence);
        for (const message of snapshotProjection.messages ?? []) this.adoptNativeMessage(message);
        for (const run of snapshotProjection.runs ?? []) this.receiveRun(run);
        for (const message of snapshotProjection.messages ?? []) this.receiveMessage(message);
        for (const request of snapshotProjection.runtimeRequests ?? []) this.receiveRequest(request);
        for (const turnItem of snapshotProjection.turnItems ?? [])
          this.receiveActivity(turnItem, sequence);
        this.settleProjection(snapshotProjection);
      } else {
        if (
          item.kind === "event" && item.event.type === "provider-turn.updated" &&
          item.event.threadId === session.threadId &&
          typeof item.event.runId === "string"
        )
          recordProviderTurnUsage(
            this.store,
            {
              environmentId: session.environmentId,
              threadId: session.threadId,
              runId: item.event.runId,
            },
            item.event.payload,
          );
        const event = coordinatorEvent(item.event);
        if (event?.type === "thread.updated") this.observeNativeSelection(event.payload);
        if (event?.type === "subagent.updated") this.receiveNativeChildren([event.payload]);
        if (event?.type === "run.created" || event?.type === "run.updated")
          this.receiveRun(event.payload);
        if (event?.type === "message.updated") this.receiveMessage(event.payload);
        if (event?.type === "runtime-request.updated") this.receiveRequest(event.payload);
        if (event?.type === "turn-item.updated") this.receiveActivity(event.payload, sequence);
      }
      this.store.set(`chat-cursor:${session.id}`, sequence);
    });
    // A follow-up can arrive before the first dispatch has a run ID. Drain
    // saved input after committing that receipt, without waiting for recovery.
    if (session.state === "sending" && item.kind === "event" &&
        (item.event.type === "run.created" || item.event.type === "run.updated")) {
      const current = this.session();
      if (current?.id === session.id && current.epoch === session.epoch &&
          current.state === "running" && current.activeRunId && !this.closed)
        this.dispatchPendingInputs(current);
    }
    // Store changes already invalidate their affected views. Cursor-only events must not
    // rebuild all saved work, instructions, questions and agent state on every stream item.
  }
  maintenanceProviders(includeParent = true) {
    const session = this.session();
    if (!session) return [];
    const ids = new Set<string>(includeParent ? [session.selection.providerId] : []);
    for (const row of this.store.db
      .prepare("SELECT value FROM settings WHERE key LIKE ?")
      .all(`chat-native-child:${session.id}:%`)) {
      const child = JSON.parse(String(row.value));
      if (
        child.environmentId === session.environmentId &&
        child.threadId === session.threadId &&
        ["idle", "pending", "running", "waiting"].includes(child.status) &&
        typeof child.providerInstanceId === "string"
      )
        ids.add(child.providerInstanceId);
    }
    return [...ids];
  }
  private nativeChildCloseoutPending = false;

  receiveNativeChildren(children: ChatSubagent[], snapshot = false) {
    const session = this.requireSession();
    for (const child of children) {
      if (child.threadId !== session.threadId) continue;
      const parentRun = child.runId && this.store.get(`chat-run:${session.id}:${child.runId}`);
      const sourceWorkId =
        parentRun && this.store.get(`chat-message-work:${session.id}:${parentRun.userMessageId}`);
      if (sourceWorkId) this.nativeMcp.observeChild(child, sourceWorkId);
      this.store.set(`chat-native-child:${session.id}:${child.id}`, {
        id: child.id,
        providerInstanceId: child.providerInstanceId,
        environmentId: session.environmentId,
        threadId: session.threadId,
        runId: child.runId,
        status: child.status,
      });
      this.nativeMcp.observeChildState(child);
    }
    // Parent completion can precede the last child update in the stream. Recheck
    // that original run once the child is terminal; the durable review key dedups it.
    let closeoutReady = false;
    for (const runId of new Set(
      children
        .filter(
          (child) => child.threadId === session.threadId && terminalRunStatuses.has(child.status),
        )
        .map((child) => child.runId),
    )) {
      const parent = runId && this.store.get(`chat-run:${session.id}:${runId}`);
      if (!parent || parent.status !== "completed") continue;
      const key = `chat-request-review:${session.id}:${parent.id}` as const;
      const prior = this.store.get(key);
      settleRequests(this.store, session, parent.id, parent.status);
      if (!prior && this.store.get(key)) closeoutReady = true;
      // A check deferred while this child ran becomes ready now; recovery sends it at most once.
      else if (prior?.phase === "pending") closeoutReady = true;
    }
    if (closeoutReady && !this.nativeChildCloseoutPending) {
      this.nativeChildCloseoutPending = true;
      queueMicrotask(() => {
        this.nativeChildCloseoutPending = false;
        this.recover();
      });
    }
    // A verified V2 snapshot replaces the old quarantine for native child activity.
    if (snapshot && session.nativeChildGate)
      this.saveSession({
        ...session,
        nativeChildGate: false,
        state: session.activeRunId ? "running" : session.activeInputId ? "sending" : "idle",
      });
  }
  /**
   * A new message can start a fresh run while an earlier run is still parked in "waiting"
   * (post-turn drain for delegated work). Updates for that older run must not take the
   * conversation's live source away from the newer run, or every tool call in the newer
   * turn is refused as no longer the exact active environment/thread/run.
   */
  private supersededRun(session: ChatProviderSession, run: ChatRun) {
    if (!session.activeRunId || session.activeRunId === run.id) return false;
    const active = this.store.get(`chat-run:${session.id}:${session.activeRunId}`);
    if (!active || terminalRunStatuses.has(active.status)) return false;
    // A background check queued behind a live turn has not started. It takes the source only
    // when V2 starts it, so the live turn's tools stay bound to its own accepted request.
    if (run.status === "queued" && active.status !== "queued") return true;
    if (typeof active.ordinal === "number" && typeof run.ordinal === "number")
      return active.ordinal > run.ordinal;
    return run.status === "waiting" && active.status !== "waiting";
  }
  /** The accepted Tot input V2 queued behind `run`, not yet started. A held queue waits on the user. */
  private queuedSuccessor(session: ChatProviderSession, run: ChatRun) {
    const next = this.store.db
      .prepare(
        "SELECT value FROM settings WHERE key GLOB ? AND json_extract(value,'$.status')='queued' AND json_extract(value,'$.queueHeld') IS NULL AND json_extract(value,'$.ordinal')>? ORDER BY json_extract(value,'$.ordinal') LIMIT 1",
      )
      .get(`chat-run:${session.id}:*`, run.ordinal ?? 0);
    if (!next) return null;
    const queued = JSON.parse(String(next.value)) as { id: string; userMessageId: string };
    const inputId = this.store.get(`chat-message-input:${session.id}:${queued.userMessageId}`);
    const input = inputId && this.store.get(`provider-input:${inputId}`);
    return input && input.sessionId === session.id && input.runId === queued.id ? input.id : null;
  }
  receiveRun(run: ChatRun) {
    const current = this.requireSession();
    if (run.threadId === current.threadId)
      adoptRestartedRun(this.store, current.environmentId, run, current);
    const session = this.requireSession(),
      workId = this.store.get(`chat-message-work:${session.id}:${run.userMessageId}`),
      work = workId && this.work(workId);
    if (run.threadId !== session.threadId) return;
    const updateSource = this.store.get<{ environmentId: string; threadId: string }>(
      `native-update-source:${run.id}`,
    );
    const updateCut =
      run.status === "cancelled" &&
      ((updateSource?.environmentId === session.environmentId &&
        updateSource.threadId === run.threadId) ||
        (this.store.get("chat-update-pause")?.environmentId === session.environmentId &&
          this.store
            .get("chat-update-pause")
            ?.runs.some((target) => target.threadId === run.threadId && target.runId === run.id)));
    // A user's stop arrives as its own interrupt request (receiveActivity) or through stop().
    // A run that ends interrupted without one was cut off, by a restart, an update or a provider
    // failure: it is unfinished, not stopped, and must not pause Tot's automation.
    const promoted = run.status === "cancelled" && run.promotedToRunId;
    if (run.status === "cancelled" && !updateCut && !promoted) this.store.set(`stopped-run:${run.id}`, true);
    this.store.set(`chat-run:${session.id}:${run.id}`, {
      id: run.id,
      userMessageId: run.userMessageId,
      status: run.status,
      ordinal: run.ordinal,
      ...(run.queueHeld ? { queueHeld: true } : {}),
      ...(run.status === "queued" && run.steerWhenReady ? { steerWhenReady: run.steerWhenReady } : {}),
      ...(promoted ? { promotedToRunId: promoted } : {}),
      delegatedCompletion: run.delegatedCompletion,
    });
    // Only the queue placeholder was retired. The matching message update
    // below binds the original request to the turn that accepted it.
    if (!work || promoted) return;
    const inputId = this.store.get(`chat-message-input:${session.id}:${run.userMessageId}`);
    let input = inputId ? this.store.get(`provider-input:${inputId}`) : null;
    if (
      run.status === "cancelled" &&
      pendingUpdateRun(this.store, session.environmentId, run.threadId, run.id)
    ) {
      if (input?.recovery === "observe-only" && !input.runId &&
          input.workId === work.id && input.sessionId === session.id &&
          input.messageId === run.userMessageId) {
        this.store.set(`provider-input:${input.id}`, {
          ...input, runId: run.id, phase: "accepted", status: run.status,
        });
        this.update(work.id, { run_id: run.id });
        if (input.id === session.activeInputId && !session.activeRunId)
          this.saveSession({ ...session, activeRunId: run.id, state: "unverified" });
      }
      this.update(work.id, {
        status: "recovering",
        error: "Waiting for the backend's saved update continuation.",
      });
      return;
    }
    if (input && input.restartSources?.some((source) => source.runId === run.id)) return;
    if (input && input.messageId !== run.userMessageId) return;
    if (
      input?.runId &&
      input.runId !== run.id &&
      input.kind === "user" &&
      input.delivery === "steer" &&
      (input.nativeClient || input.targetRunId === input.runId) &&
      input.workId === workId &&
      input.sessionId === session.id
    ) {
      const previous = this.store.get(`chat-run:${session.id}:${input.runId}`);
      const source = this.store.get(`work-source:${workId}`);
      // V2 can queue a missed steer before the old run finishes its post-turn drain.
      if (
        previous &&
        (terminalRunStatuses.has(previous.status) ||
          (previous.status === "waiting" && run.status === "queued")) &&
        typeof previous.ordinal === "number" &&
        previous.userMessageId !== run.userMessageId &&
        previous.ordinal < run.ordinal &&
        source?.backend === "tot-t3" &&
        source.sessionId === session.id &&
        source.epoch === session.epoch &&
        source.environmentId === session.environmentId &&
        source.threadId === session.threadId &&
        source.runId === input.runId &&
        source.messageId === run.userMessageId
      ) {
        const retained = this.store.get(`chat-retained-request:${workId}`);
        if (
          retained?.runId === input.runId &&
          retained.epoch === session.epoch &&
          !this.store.get(`stopped-run:${input.runId}`)
        ) {
          const endedWithPreviousTurn =
            !retained.retained &&
            retained.status === "addressed" &&
            retained.reason === "Conversation response ended." &&
            previous.status === "completed" &&
            !this.store.get(`stop:${workId}`) &&
            !this.store.get(`task-closed:${workId}`);
          this.store.set(`chat-retained-request:${workId}`, {
            ...retained,
            runId: run.id,
            ...(endedWithPreviousTurn && { status: "pending", reason: null, revision: retained.revision + 1 }),
          });
        }
        input = { ...input, runId: run.id, delivery: "start" };
      }
    }
    // A server-created result message can initially carry its parent's run ID.
    // The run whose primary input is this exact message owns its execution.
    if (input?.runId && input.runId !== run.id && input.kind === "tool-result" &&
        input.workId === workId && input.sessionId === session.id &&
        this.store.get(`chat-native-completion:${workId}`)?.parentRunId === input.runId) {
      input = { ...input, runId: run.id };
    }
    if (!input || input.workId !== workId || (input.runId && input.runId !== run.id))
      throw new Error("Tot Chat run acceptance changed.");
    if (!run.delegatedCompletion || run.delegatedCompletion.disposition === "disposed")
      completePromisedSteps(this.store, input, run.status);
    const finished = terminalRunStatuses.has(run.status);
    if (!finished && input.nativeClient) observeRequest(this.store, session, workId, run.id);
    if (!finished)
      for (const current of this.store.all("work", "run_id=?", run.id)) {
        const native = this.store.get(`provider-input:${current.id}`);
        if (native?.nativeClient && native.kind === "user" && native.sessionId === session.id) {
          this.store.set(`provider-input:${current.id}`, {
            ...native,
            delivery: native.messageId === run.userMessageId ? "start" : "steer",
          });
          this.store.set(`work-source:${current.id}`, {
            ...this.store.get(`work-source:${current.id}`),
            primaryMessageId: run.userMessageId,
          });
          observeRequest(this.store, session, current.id, run.id);
        }
      }
    this.store.set(`provider-input:${input.id}`, {
      ...input,
      phase: finished ? "terminal" : "accepted",
      runId: run.id,
      status: run.status,
    });
    const source = this.store.get(`work-source:${workId}`);
    this.store.set(`work-source:${workId}`, {
      ...source,
      runId: run.id,
      messageId: run.userMessageId,
      primaryMessageId: run.userMessageId,
    });
    this.update(workId, {
      run_id: run.id,
      status: finished
        ? retainedStatus(this.store, workId, run.status)
        : run.status === "waiting"
          ? "waiting"
          : "running",
      ...(run.error
        ? {
            error: failureMessage(run.error),
          }
        : input.recovery === "observe-only" ? { error: null } : {}),
    });
    const routineJournal = finished && input.routineScope
      ? this.store.get<RoutineContinuationJournal>(`routine-continuation:${workId}`)
      : null;
    this.store.set(`run-state:${workId}`, {
      backend: "tot-t3",
      runId: run.id,
      status: run.status,
      observedAt: now(),
      completedAt: run.completedAt,
      ...(routineJournal?.inputMessageId === run.userMessageId
        ? { routineModelKey: routineModelKey(run.modelSelection, run.providerInstanceId) }
        : {}),
    });
    for (const steered of this.store.all("work", "run_id=?", run.id)) {
      const followup = this.store.get(`provider-input:${steered.id}`);
      if (!this.owns(steered) || followup?.delivery !== "steer" || steered.id === workId) continue;
      this.store.set(`provider-input:${steered.id}`, {
        ...followup,
        phase: finished ? "terminal" : "accepted",
        status: run.status,
      });
      const workers = this.store.get(`workers:${steered.id}`, []),
        outcome = this.store.get(`provider-outcome:${steered.id}`);
      const status =
        finished && run.status === "completed" && workers.length
          ? outcome?.source?.runId === run.id &&
            workers.every((worker: { status: string }) => terminalRunStatuses.has(worker.status))
            ? outcome.status
            : "waiting_for_workers"
          : retainedStatus(this.store, steered.id, run.status);
      this.update(steered.id, {
        status,
        ...(run.error
          ? {
              error: failureMessage(run.error),
            }
          : {}),
      });
      this.store.set(`run-state:${steered.id}`, {
        backend: "tot-t3",
        runId: run.id,
        status: run.status,
        observedAt: now(),
        completedAt: run.completedAt,
      });
    }
    if (finished) {
      // A cut-off turn's requests get the same unfinished-request check as a finished turn, so Tot
      // picks the work up again. A stop recorded in the meantime still gates that check.
      const cutOff = run.status === "interrupted" && !this.store.get(`stopped-run:${run.id}`);
      const endStatus = cutOff ? "completed" : run.status;
      settleRequests(
        this.store,
        session,
        run.id,
        endStatus,
        input.phase !== "terminal",
        input.phase !== "terminal" &&
          run.status === "completed" &&
          (input.projectWorkerResult === true ||
            (this.store.get(`work-kind:${workId}`) === "native-child-result" &&
              Boolean(this.store.get(`chat-native-completion:${workId}`)))),
      );
      if (input.phase !== "terminal" && endStatus === "completed") {
        const control = this.store.get(`chat-request-control:${workId}`);
        const key = `chat-request-review:${session.id}:${control}` as const;
        const review = control && this.store.get(key);
        // A status-only reply is not delivery. Keep explicit work on the host queue while
        // it is actionable. Worker results and user decisions have their own wake paths.
        if (review && review.epoch === session.epoch && review.phase !== "pending") {
          const waiting = review.workIds.filter((id) => {
            const row = this.store.get(`chat-retained-request:${id}`);
            return (
              row?.status === "pending" &&
              !requestGate(this.store, session, row) &&
              (row.waitingForCheckout ||
                (row.retention === "explicit" && !pendingChildren(this.store, session, id)))
            );
          });
          if (waiting.length) {
            const revision = (review.revision ?? 0) + 1;
            this.store.set(key, {
              ...review,
              phase: "pending",
              workIds: waiting,
              revision,
              retryAt: Date.now() + 30_000 * 2 ** Math.min(revision - 1, 5),
            });
          }
        }
      }
      // A transport terminal is not evidence that every overlapping request was addressed.
      if (!this.store.get(`workers:${workId}`, []).length)
        this.update(workId, { status: retainedStatus(this.store, workId, endStatus) });
      this.event(
        session,
        input,
        "terminal",
        { runId: run.id, status: run.status },
        `${session.id}:${run.id}:terminal`,
      );
      const workers = this.store.get(`workers:${workId}`, []);
      const savedOutcome = this.store.get(`provider-outcome:${workId}`);
      const outcome =
        savedOutcome?.source?.runId === run.id &&
        (savedOutcome.status !== "completed" ||
          workers.every((worker: { status: string }) => terminalRunStatuses.has(worker.status)))
          ? savedOutcome
          : null;
      if (workers.length && run.status === "completed" && !outcome)
        this.update(workId, { status: "waiting_for_workers" });
      else {
        finishQueuedWork(
          this.store,
          workId,
          outcome ? run.status : retainedStatus(this.store, workId, endStatus),
          outcome
            ? `<tot-outcome work-id="${workId}" status="${outcome.status}">${outcome.evidence}</tot-outcome>`
            : (work.result ?? ""),
        );
        if (outcome && run.status === "completed") this.update(workId, { status: outcome.status });
      }
      // A Tot input V2 queued behind this run is next; idling first would invite another dispatch.
      const queued = this.queuedSuccessor(session, run);
      if (session.activeInputId === input.id || session.activeRunId === run.id)
        this.saveSession({
          ...session,
          state: session.nativeChildGate
            ? "unverified"
            : queued
              ? "sending"
              : this.blockingPending().length
                ? "waiting"
                : "idle",
          activeInputId: queued ?? null,
          activeRunId: null,
        });
      if (this.requireSession().state === "idle" && typeof this.rpc?.runtime === "function")
        void this.refreshInstructions().catch((error) => {
          if (this.closed) return;
          this.store.set("chat-instruction-error", errorMessage(error));
          this.notify(["connection"]);
        });
      queueMicrotask(() => this.recover());
    } else if (!this.supersededRun(session, run)) {
      const currentInput = session.activeInputId
        ? this.store.get(`provider-input:${session.activeInputId}`)
        : null;
      const genuineInput = this.store
        .all("work", "run_id=? ORDER BY created_at DESC, rowid DESC", run.id)
        .map((row) => this.store.get(`provider-input:${row.id}`))
        .find(
          (candidate) =>
            candidate?.nativeClient &&
            candidate.kind === "user" &&
            candidate.sessionId === session.id &&
            candidate.phase === "accepted",
        );
      this.saveSession({
        ...session,
        state: session.nativeChildGate
          ? "unverified"
          : run.status === "waiting"
            ? "waiting"
            : "running",
        activeInputId:
          genuineInput?.id ?? (currentInput?.runId === run.id ? currentInput.id : input.id),
        activeRunId: run.id,
      });
    }
  }
  adoptNativeCompletion(message: PublicChatMessage) {
    const session = this.requireSession();
    const completion = message.delegatedCompletion;
    if (
      !completion ||
      message.threadId !== session.threadId ||
      message.role !== "user" ||
      message.createdBy !== "agent" ||
      message.creationSource !== "server" ||
      this.store.get(`chat-message-work:${session.id}:${message.id}`)
    )
      return;
    const parent = this.store.get(`chat-run:${session.id}:${completion.parentRunId}`);
    const delivery = parent?.delegatedCompletion?.delivery;
    const parentWorkId =
      parent && this.store.get(`chat-message-work:${session.id}:${parent.userMessageId}`);
    const sourceWorkId =
      parentWorkId &&
      (this.store.get(`chat-native-completion:${parentWorkId}`)?.sourceWorkId ?? parentWorkId);
    const source = sourceWorkId && this.store.get(`work-source:${sourceWorkId}`);
    if (
      !delivery ||
      parent?.delegatedCompletion?.disposition !== "open" ||
      delivery.messageId !== message.id ||
      delivery.generation !== completion.generation ||
      !completion.taskIds.length ||
      hash(delivery.taskIds) !== hash(completion.taskIds) ||
      !sourceWorkId ||
      !source ||
      source.backend !== "tot-t3" ||
      source.sessionId !== session.id ||
      source.epoch !== session.epoch ||
      source.environmentId !== session.environmentId ||
      this.store.get(`stop:${sourceWorkId}`) ||
      this.store.get(`stop:${parentWorkId}`) ||
      this.store.get(`stopped-run:${completion.parentRunId}`) ||
      this.work(message.id)
    )
      return;
    const at = message.createdAt;
    const parentInputId = this.store.get(
      `chat-message-input:${session.id}:${parent.userMessageId}`,
    );
    const parentInput = parentInputId ? this.store.get(`provider-input:${parentInputId}`) : null;
    this.store.transaction(() => {
      this.store.put("work", {
        id: message.id,
        project_id: "__workspace__",
        coordinator_id: `tot-t3:${session.id}`,
        request: message.text,
        prompt: "",
        status: "queued",
        thread_id: session.threadId,
        run_id: message.runId,
        message_id: message.id,
        credential_id: null,
        result: null,
        error: null,
        activity: "[]",
        created_at: at,
        updated_at: at,
      });
      this.store.set(`work-kind:${message.id}`, "native-child-result");
      this.store.set(`chat-native-completion:${message.id}`, { sourceWorkId, ...completion });
      this.store.set(`work-source:${message.id}`, {
        backend: "tot-t3",
        sessionId: session.id,
        epoch: session.epoch,
        environmentId: session.environmentId,
        threadId: session.threadId,
        runId: message.runId,
        messageId: message.id,
      });
      this.store.set(`work-environment:${message.id}`, session.environmentId);
      this.store.set(`chat-message-work:${session.id}:${message.id}`, message.id);
      this.store.set(`chat-message-input:${session.id}:${message.id}`, message.id);
      this.store.set(`provider-input:${message.id}`, {
        backend: "tot-t3",
        id: message.id,
        workId: message.id,
        sessionId: session.id,
        messageId: message.id,
        kind: "tool-result",
        phase: "accepted",
        runId: message.runId ?? undefined,
        createdAt: at,
        ...(parentInput?.promisedSteps ? { promisedSteps: parentInput.promisedSteps } : {}),
      });
    });
  }
  /** Native async answers are user-authored, but the backend dispatches them as server messages. */
  private nativeAnswerRequest(message: PublicChatMessage) {
    const session = this.session();
    if (
      !session ||
      message.creationSource !== "server" ||
      message.createdBy !== "user" ||
      !message.id.startsWith("async-answer:")
    )
      return null;
    const request = this.store.get(`chat-request:${message.id.slice("async-answer:".length)}`);
    if (
      !request ||
      request.sessionId !== session.id ||
      request.threadId !== session.threadId ||
      request.kind !== "user_input" ||
      request.status !== "resolved" ||
      request.responseCapability?.type !== "message" ||
      !request.resolvedAt ||
      Date.parse(request.resolvedAt) > Date.parse(message.createdAt)
    )
      return null;
    const expected = (request.questions ?? [])
      .flatMap((question) => {
        const answer = request.answers?.[question.id];
        return typeof answer === "string" && answer.trim()
          ? [`${question.question}\n${answer.trim()}`]
          : [];
      })
      .join("\n\n");
    return expected && message.text === expected ? request : null;
  }
  adoptNativeMessage(message: PublicChatMessage) {
    this.adoptNativeCompletion(message);
    const session = this.session(),
      enabledAt = this.store.get("chat-native-client-since");
    if (session && message.threadId === session.threadId && prWatchNotice(message)) {
      void this.relayPullRequestNotice(message).catch(() => {});
      return;
    }
    if (
      !enabledAt ||
      !session ||
      message.threadId !== session.threadId ||
      message.role !== "user" ||
      message.createdBy !== "user" ||
      (!["web", "mobile"].includes(message.creationSource ?? "") &&
        !this.nativeAnswerRequest(message)) ||
      Date.parse(message.createdAt) < Date.parse(enabledAt)
    )
      return;
    observeAutomationControl(this.store, session, message.createdAt, false);
    if (this.store.get(`chat-message-work:${session.id}:${message.id}`)) return;
    if (typeof message.text !== "string" || message.text.length > 500000 || this.work(message.id))
      throw new Error("The native user message has an invalid or conflicting identity.");
    const run = message.runId ? this.store.get(`chat-run:${session.id}:${message.runId}`) : null;
    const steering = run && run.userMessageId !== message.id;
    const reference = taskReference(this.store, message.text);
    // The host recorded this message for an Act As persona and already delivered it; it is
    // conversation history for Tot, not a request.
    if (!message.runId && message.text.includes("<tot-act-as>")) return;
    // A message that calls a persona by /command goes straight to that persona's thread.
    const actAsNote = /<tot-act-as>([^\n]{1,16000})<\/tot-act-as>\s*$/.exec(message.text);
    if (actAsNote)
      try {
        const note = JSON.parse(actAsNote[1]!) as { invoke?: unknown };
        if (typeof note.invoke === "string") {
          const invoke = note.invoke;
          queueMicrotask(() =>
            this.onActAsInvoke?.(invoke, reference.text, message.id, message.attachments ?? []),
          );
        }
      } catch {
        /* A malformed note is ordinary text for Tot. */
      }
    const selectedProject = selectedChatProject(message.text);
    const work = {
      id: message.id,
      project_id: "__workspace__",
      coordinator_id: `tot-t3:${session.id}`,
      request: reference.text,
      prompt: "",
      status: "queued",
      thread_id: session.threadId,
      run_id: message.runId ?? null,
      message_id: message.id,
      credential_id: null,
      result: null,
      error: null,
      activity: "[]",
      created_at: message.createdAt,
      updated_at: message.updatedAt ?? message.createdAt,
    };
    this.store.transaction(() => {
      this.store.put("work", work);
      if (selectedProject) this.store.set(`chat-selected-project:${work.id}`, selectedProject);
    });
    const workflow =
      session.workflow ??
      requestWorkflow(this.store, work.id, (ownerId) => this.engine?.bundleFor(ownerId));
    this.store.set(`work-hapstack-state:${work.id}`, workflow);
    if (workflow.enabled) this.store.set(`work-hapstack:${work.id}`, workflow.bundle);
    this.store.put("messages", {
      id: work.id,
      project_id: work.project_id,
      role: "user",
      text: work.request,
      work_id: work.id,
      created_at: work.created_at,
    });
    this.store.set(`work-source:${work.id}`, {
      backend: "tot-t3",
      sessionId: session.id,
      epoch: session.epoch,
      environmentId: session.environmentId,
      threadId: session.threadId,
      runId: message.runId,
      messageId: message.id,
      primaryMessageId: run?.userMessageId ?? message.id,
    });
    this.store.set(`work-environment:${work.id}`, session.environmentId);
    recordWorkerEnvironment(this.store, work.id, this.worker.connection()?.environmentId);
    this.store.set(`chat-message-work:${session.id}:${message.id}`, work.id);
    this.store.set(`chat-message-input:${session.id}:${message.id}`, work.id);
    this.store.set(`provider-input:${work.id}`, {
      backend: "tot-t3",
      id: work.id,
      workId: work.id,
      sessionId: session.id,
      messageId: message.id,
      kind: "user",
      delivery: steering ? "steer" : "start",
      phase: "accepted",
      runId: message.runId,
      createdAt: work.created_at,
      nativeClient: true,
      nativeMessageSha256: hash(message.text),
      observedAt: now(),
    });
    if (
      message.runId &&
      (!terminalRunStatuses.has(run?.status ?? "running") ||
        (run?.status === "completed" &&
          requests(this.store, session).some((row) => row.runId === message.runId)))
    ) {
      observeRequest(this.store, session, work.id, message.runId);
      if (run?.status === "completed") {
        settleRequests(this.store, session, run.id, run.status, true);
        for (const row of requests(this.store, session).filter((row) => row.runId === run.id)) {
          const prior = this.work(row.workId);
          if (
            prior &&
            ["completed", "queued"].includes(prior.status) &&
            !this.store.get(`workers:${prior.id}`, []).length
          )
            this.update(prior.id, { status: retainedStatus(this.store, prior.id, run.status) });
        }
        queueMicrotask(() => this.recover());
      }
    }
    const answerOwner = this.nativeAnswerRequest(message)?.sourceWorkId;
    if (answerOwner) {
      const original = this.store.get(`work-source:${answerOwner}`);
      if (
        original?.sessionId === session.id &&
        original.environmentId === session.environmentId &&
        original.epoch === session.epoch &&
        original.threadId === session.threadId
      ) {
        const client = this.store.get(`work-client:${answerOwner}`);
        if (client) this.store.set(`work-client:${work.id}`, client);
        const pending = this.store.get(`chat-retained-request:${answerOwner}`);
        if (
          pending?.retained &&
          pending.status === "pending" &&
          !requestGate(this.store, session, pending)
        ) {
          this.store.set(`chat-request-focus:${work.id}`, {
            workId: answerOwner,
            revision: pending.revision,
          });
          this.store.set(`provider-input:${work.id}`, {
            ...this.store.get(`provider-input:${work.id}`)!,
            assignmentWorkId: answerOwner,
          });
          this.store.set(`work-source:${work.id}`, {
            ...this.store.get(`work-source:${work.id}`)!,
            assignmentWorkId: answerOwner,
          });
        }
      }
    }
    // The task the user attached in Tot's list; the same exact ids reached the provider as context.
    const taskId = reference.taskId;
    if (taskId && this.work(taskId))
      this.store.set(`message-task:${work.id}`, {
        taskId,
        goalWorkId: ownerRequestId(this.store, taskId),
      });
    if (run && !terminalRunStatuses.has(run.status))
      this.saveSession({
        ...session,
        activeInputId: work.id,
        activeRunId: run.id,
        state: run.status === "waiting" ? "waiting" : "running",
      });
    // Observe native intake; never dispatch, queue or steer a second copy.
  }
  observeNativeSelection(thread: ChatThread) {
    const session = this.session();
    if (
      !this.store.get("chat-native-client-since") ||
      !session ||
      thread?.id !== session?.threadId ||
      !thread.modelSelection
    )
      return;
    const native = nativeModelSelection(thread.modelSelection);
    const selection = {
      ...session.selection,
      providerId: native.instanceId,
      modelId: native.model,
      options: Object.fromEntries(native.options.map((option) => [option.id, option.value])),
      runtimeMode: thread.runtimeMode,
    };
    if (hash(selection) === hash(session.selection)) return;
    if (!this.store.get(`chat-pending-selection:${session.id}`))
      this.store.set("chat-selection", selection);
    this.saveSession({ ...session, selection });
  }
  receiveMessage(message: PublicChatMessage) {
    const session = this.requireSession();
    if (message.threadId !== session.threadId || typeof message.text !== "string") return;
    if (this.mirrorAddressedInput(message, session)) return;
    if (message.role === "user") {
      this.adoptNativeMessage(message);
      const workId = this.store.get(`chat-message-work:${session.id}:${message.id}`),
        input = workId ? this.store.get(`provider-input:${workId}`) : null;
      if (
        input?.restartSources?.some(
          (source) => source.runId === message.runId && source.messageId === message.id,
        )
      )
        return;
      if (!input || !message.runId || !workId) return;
      const previous = input.runId && input.runId !== message.runId
        ? this.store.get(`chat-run:${session.id}:${input.runId}`) : null;
      const promoted = previous?.promotedToRunId === message.runId &&
        previous.userMessageId === message.id && input.kind === "user" &&
        input.sessionId === session.id && input.workId === workId && input.messageId === message.id;
      if (input.delivery !== "steer" && !promoted) return;
      const run = this.store.get(`chat-run:${session.id}:${message.runId}`);
      const work = this.work(workId),
        reference = input.nativeClient
          ? taskReference(this.store, message.text)
          : { text: message.text, taskId: null },
        nativeMessageSha256 = hash(message.text);
      if (
        !this.owns(work) ||
        work.request !== reference.text ||
        (input.nativeMessageSha256
          ? input.nativeMessageSha256 !== nativeMessageSha256
          : input.nativeClient &&
            reference.taskId !== (this.store.get(`message-task:${workId}`)?.taskId ?? null))
      )
        throw new Error("The steering acknowledgement changed message or run identity.");
      if (input.runId && input.runId !== message.runId && !promoted) {
        // A promoted steer's message update can precede its run.created event. Only the
        // run event can establish its new identity; keep the old binding until then.
        if (
          input.nativeClient &&
          previous?.status === "completed" &&
          (!run || run.userMessageId === message.id)
        ) return;
        throw new Error("The steering acknowledgement changed message or run identity.");
      }
      // The queued run event already established the pending receipt.
      if (run?.status === "queued" && run.userMessageId === message.id) return;
      const status = run?.status ?? "running";
      this.store.set(`provider-input:${workId}`, {
        ...input,
        ...(promoted ? { delivery: "steer", targetRunId: message.runId } : {}),
        nativeMessageSha256,
        runId: message.runId,
        phase: terminalRunStatuses.has(status) ? "terminal" : "accepted",
        status,
      });
      this.store.set(`work-source:${workId}`, {
        ...this.store.get(`work-source:${workId}`),
        runId: message.runId,
        messageId: message.id,
        primaryMessageId: run?.userMessageId ?? message.id,
      });
      if (input.nativeClient && !terminalRunStatuses.has(status))
        observeRequest(this.store, session, workId, message.runId);
      this.update(workId, {
        run_id: message.runId,
        status: retainedStatus(this.store, workId, status),
        error: null,
      });
      this.store.set(`run-state:${workId}`, {
        backend: "tot-t3",
        runId: message.runId,
        status,
        observedAt: now(),
      });
      if (!terminalRunStatuses.has(status) && session.activeRunId === message.runId)
        this.saveSession({ ...session, activeInputId: input.id });
      return;
    }
    if (message.role !== "assistant") return;
    if (!message.runId) return this.mirrorFact(message, session);
    const oldId = `tot-chat-message:${session.environmentId}:${message.id}`,
      saved = this.store.all("messages", "id=?", oldId)[0];
    const run = this.store.get(`chat-run:${session.id}:${message.runId}`);
    const primaryWorkId =
      run && this.store.get(`chat-message-work:${session.id}:${run.userMessageId}`);
    const runWork = this.store.all("work", "run_id=?", message.runId).filter((work) => this.owns(work));
    const candidates = runWork.filter((work) => work.created_at <= message.createdAt);
    const work = primaryWorkId
      ? this.work(primaryWorkId)
      : saved
        ? this.work(saved.work_id)
        : candidates.length === 1
          ? candidates[0]
          : null;
    if (!work || !this.owns(work) || work.run_id !== message.runId || message.text.length > 500000)
      return;
    const id = `tot-chat-message:${session.environmentId}:${message.id}`,
      old = this.store.all("messages", "id=?", id)[0],
      text = factEnvelope(message.text).text;
    if (harnessPerformanceEnabled() && text.trim()) {
      const elapsed =
        Date.parse(message.updatedAt ?? message.createdAt) - Date.parse(work.created_at);
      if (!old?.text.trim()) harnessLatency("first_reply", elapsed);
      if (!message.streaming && this.store.get(`message-source:${id}`)?.streaming !== false)
        harnessLatency("final_reply", elapsed);
    }
    this.rememberThreadAttachments(id, message, session);
    this.store.put("messages", {
      id,
      project_id: work.project_id,
      role: "assistant",
      text,
      work_id: work.id,
      created_at: old?.created_at ?? message.createdAt,
    });
    this.store.set(`message-source:${id}`, {
      backend: "tot-t3",
      sessionId: session.id,
      environmentId: session.environmentId,
      threadId: session.threadId,
      messageId: message.id,
      runId: message.runId,
      streaming: message.streaming,
    });
    rememberMedia(this.store, id, text);
    if (!message.streaming) acknowledgeTaskReports(this.store, id);
    if (!message.streaming) this.update(work.id, { result: text });
    // A streamed reply can begin before a steering message that supplies a fact in its final text.
    if (!message.streaming && text !== message.text && !this.store.get(`memory-applied:${id}`)) {
      this.store.set(`memory-applied:${id}`, true);
      const steering = runWork.filter((input) => {
        if (input.id === work.id || input.thread_id !== session.threadId ||
            input.created_at > (message.updatedAt ?? message.createdAt)) return false;
        const delivery = this.store.get(`provider-input:${input.id}`);
        return delivery?.delivery === "steer" && delivery.runId === message.runId;
      });
      applyMemoryCandidates(this.store, work, message.text, message.id, steering);
    }
  }
  receiveActivity(value: ChatTurnItem, sequence: number) {
    if (
      value.type === "run_interrupt_request" &&
      value.threadId === this.requireSession().threadId &&
      typeof value.runId === "string"
    ) {
      this.store.set(`stopped-run:${value.runId}`, true);
      const at = typeof value.startedAt === "string" ? value.startedAt : value.updatedAt;
      if (typeof at === "string")
        observeAutomationControl(this.store, this.requireSession(), at, true);
      return;
    }
    const item = coordinatorTurnItem(value);
    if (!item) return;
    if (
      item.type === "error" &&
      item.failure?.message &&
      item.threadId === this.requireSession()?.threadId
    ) {
      if (item.retry && item.status !== "failed") {
        if (item.status === "completed")
          for (const work of this.store.all("work", "run_id=?", item.runId))
            if (
              this.owns(work) &&
              !["failed", "blocked"].includes(work.status) &&
              work.error === String(item.failure.message).slice(0, 2000)
            )
              this.update(work.id, { error: null });
        return;
      }
      if (item.failure.class === "usage_limit") this.recordBudget(item.runId, item.failure);
      for (const work of this.store.all("work", "run_id=?", item.runId))
        if (this.owns(work))
          this.update(work.id, { error: String(item.failure.message).slice(0, 2000) });
      return;
    }
    if (item.type === "assistant_message") {
      this.receiveMessage({
        id: item.messageId,
        threadId: item.threadId,
        runId: item.runId,
        role: "assistant",
        text: item.text,
        streaming: item.streaming,
        createdAt: item.startedAt ?? item.updatedAt,
      });
      return;
    }
    if (item.type === "approval_request" || item.type === "user_input_request") {
      const session = this.requireSession();
      if (item.threadId && item.threadId !== session.threadId) return;
      const request = this.store.get(`chat-request:${item.requestId}`);
      if (request && request.threadId === session.threadId) {
        const nextPrompt = String(item.prompt ?? "").slice(0, 2000);
        const nextQuestions =
          Array.isArray(item.questions) && item.questions.length > 0
            ? item.questions
            : request.questions;
        this.store.set(`chat-request:${item.requestId}`, {
          ...request,
          publicPrompt: nextPrompt || request.publicPrompt,
          questions: nextQuestions,
          sourceWorkId:
            request.sourceWorkId ??
            (() => {
              const run = this.store.get(`chat-run:${session.id}:${item.runId}`);
              const id =
                run &&
                this.store.get(
                  `chat-message-work:${session.id}:${run.userMessageId}`,
                );
              return id ? (this.store.get(`work-source:${id}`)?.assignmentWorkId ?? id) : undefined;
            })(),
        });
      }
      return;
    }
    const session = this.requireSession(),
      input = session.activeInputId
        ? this.store.get(`provider-input:${session.activeInputId}`)
        : null;
    if (item.threadId !== session.threadId) return;
    if (!input || item.runId !== session.activeRunId) {
      this.settleLateActivity(item);
      return;
    }
    const work = this.work(input.workId),
      activity = JSON.parse(work.activity) as { itemId?: string; createdAt?: string }[];
    const previous = activity.find((entry) => entry.itemId === item.id);
    const entry = publicChatActivity(item, previous, now());
    if (!entry) return;
    if (JSON.stringify(previous) !== JSON.stringify(entry)) {
      const next = previous
        ? activity.map((saved) => (saved.itemId === entry.itemId ? entry : saved))
        : [...activity, entry];
      this.update(work.id, { activity: JSON.stringify(next.slice(-160)) });
    }
    if (item.type === "reasoning") return;
    this.event(
      session,
      input,
      item.type === "todo_list" || item.type === "proposed_plan" ? "plan" : "tool",
      { itemId: item.id, kind: item.type, status: item.status ?? null },
      `${session.id}:${sequence}:${item.id}`,
    );
  }
  /**
   * A delegated child can finish after its parent turn ended. Its terminal update, or a replayed
   * snapshot of it, then carries no active run. Settle only the subagent entry already recorded
   * for that exact run's request: a late item never starts new activity or a live tool event.
   */
  private settleLateActivity(item: NonNullable<ReturnType<typeof coordinatorTurnItem>>) {
    if (item.type !== "subagent" || typeof item.runId !== "string" || typeof item.id !== "string")
      return;
    for (const work of this.store.all("work", "run_id=?", item.runId)) {
      if (!this.owns(work)) continue;
      const activity = JSON.parse(work.activity) as {
        itemId?: string;
        status?: string | null;
        createdAt?: string;
      }[];
      const previous = activity.find((entry) => entry.itemId === item.id);
      if (!previous) continue;
      const entry = publicChatActivity(item, previous, now());
      if (!entry || JSON.stringify(previous) === JSON.stringify(entry)) continue;
      // An out-of-order replay never reopens an item that already ended.
      if (
        terminalRunStatuses.has(previous.status ?? "") &&
        !terminalRunStatuses.has(entry.status ?? "")
      )
        continue;
      this.update(work.id, {
        activity: JSON.stringify(
          activity.map((saved) => (saved.itemId === entry.itemId ? entry : saved)),
        ),
      });
    }
  }
  /** The running turn's current step and when its request started, for the status line. */
  private liveStep(session: { state: string; activeInputId?: string | null; activeRunId?: string | null }) {
    if (session.state !== "running" || !session.activeRunId || !session.activeInputId) return {};
    const workId = this.store.get(`provider-input:${session.activeInputId}`)?.workId;
    const work = workId ? this.store.all("work", "id=?", workId)[0] : undefined;
    if (!work) return {};
    let activity: { type?: string; title?: string; status?: string | null }[] = [];
    try { activity = JSON.parse(work.activity); } catch {}
    return { step: chatStep(activity), stepStartedAt: work.created_at };
  }
  receiveRequest(request: ChatRuntimeRequest) {
    const session = this.requireSession();
    if (request.threadId && request.threadId !== session.threadId) return;
    this.store.set(`chat-request:${request.id}`, {
      ...this.store.get(`chat-request:${request.id}`),
      ...request,
      sessionId: session.id,
      threadId: session.threadId,
    });
    if (this.blockingPending().length) this.saveSession({ ...session, state: "waiting" });
    else if (!this.blockingPending().length && session.state === "waiting")
      this.saveSession({ ...session, state: session.activeInputId ? "running" : "idle" });
  }
  pending() {
    const sessionId = this.session()?.id;
    if (!sessionId) return [];
    return this.store.db
      .prepare(
        "SELECT value FROM settings WHERE key GLOB 'chat-request:*' AND value ->> '$.status' = 'pending' AND value ->> '$.sessionId' = ?",
      )
      .all(sessionId)
      .map((row) => JSON.parse(String(row.value)) as SavedChatRequest)
      .map((request) => {
        const receipt = this.store.get(`chat-decision:${request.id}`) as
          | { phase?: string }
          | undefined;
        const status = !receipt
          ? "pending"
          : receipt.phase === "uncertain"
            ? "uncertain"
            : receipt.phase === "rejected"
              ? "rejected"
              : receipt.phase === "dispatching" || receipt.phase === "accepted"
                ? "responding"
                : "uncertain";
        return {
          key: request.id,
          kind: request.kind === "user_input" ? "question" : "permission",
          schemaHash: chatRequestSchema(request),
          blocking: blocksChatRun(request),
          status,
          live: Boolean(this.synchronized && request.responseCapability?.type !== "not_resumable"),
          sessionId: request.sessionId,
          summary: request.publicPrompt || "Tot Chat is waiting for your decision.",
          questions: request.questions,
        };
      });
  }
  blockingPending() {
    return this.pending().filter((request) => request.blocking);
  }
  settleProjection(projection: ChatProjection) {
    const session = this.requireSession();
    if (
      projection.runs.some(
        (run) =>
          run.status === "cancelled" &&
          session.activeRunId === run.id &&
          pendingUpdateRun(this.store, session.environmentId, session.threadId, run.id),
      )
    ) {
      this.saveSession({ ...session, state: "unverified" });
      return;
    }
    if (
      session.nativeChildGate ||
      projection.runs.some((run: { status: string }) => !terminalRunStatuses.has(run.status)) ||
      this.blockingPending().length
    )
      return;
    const uncertain = this.store.db
      .prepare("SELECT value FROM settings WHERE key LIKE 'provider-input:%'")
      .all()
      .map((row) => JSON.parse(String(row.value)) as InputReceipt)
      .some(
        (input) =>
          input?.sessionId === session.id &&
          input.recovery !== "observe-only" &&
          ["preparing", "dispatching", "uncertain"].includes(input.phase),
      );
    if (!uncertain)
      this.saveSession({ ...session, state: "idle", activeInputId: null, activeRunId: null });
  }
  async answer({
    key,
    decision,
    schemaHash,
    answers: sent,
  }: Pick<Extract<ChatCommand, { type: "runtime-request.respond" }>, "decision"> & {
    key: string;
    schemaHash?: string;
    answers?: Record<string, ClientAnswer>;
  }) {
    const session = this.session(),
      request = this.store.get(`chat-request:${key}`);
    if (
      !request ||
      !session ||
      request.status !== "pending" ||
      request.threadId !== session.threadId ||
      !this.synchronized ||
      request.responseCapability?.type === "not_resumable"
    )
      throw new Error("Choose the exact live Tot Chat decision.");
    if (schemaHash !== undefined && schemaHash !== chatRequestSchema(request))
      throw new Error("The questions changed. Review the current version before sending.");
    const answers = sent && chatAnswers(request, sent);
    const keyId = `chat-decision:${key}` as const;
    if (this.store.get(keyId))
      throw new Error(
        "This decision was already sent or its acceptance is uncertain. Reconcile before another response.",
      );
    this.store.set(keyId, { phase: "dispatching", requestId: key, sessionId: session.id });
    try {
      await this.command({
        type: "runtime-request.respond",
        commandId: `tot-decision:${key}:${hash({ decision, answers })}`,
        threadId: session.threadId,
        requestId: key,
        ...(decision === undefined ? {} : { decision }),
        ...(answers === undefined ? {} : { answers }),
      });
      this.store.set(keyId, { ...this.store.get(keyId), phase: "accepted" });
    } catch (error) {
      this.store.set(keyId, { ...this.store.get(keyId), phase: "uncertain" });
      throw error;
    }
    return { state: "awaiting-provider-ack" };
  }
  async reconcile(sessionId: string) {
    const session = this.session(sessionId);
    if (!session?.threadId || sessionId !== this.session()?.id)
      throw new Error("Choose the exact Tot Chat session.");
    const projection = await this.rpc.request("orchestration.getThreadProjection", {
      threadId: session.threadId,
    });
    if (projection.thread.id !== session.threadId)
      throw new Error("Tot Chat projection identity changed.");
    this.receiveNativeChildren(projection.subagents ?? [], true);
    const children = this.store.db
      .prepare("SELECT value FROM settings WHERE key LIKE ?")
      .all(`chat-native-child:${session.id}:%`)
      .map((row) => JSON.parse(String(row.value)) as { status: string });
    if (
      session.nativeChildGate &&
      children.length &&
      children.every((child: { status: string }) => terminalRunStatuses.has(child.status))
    )
      this.saveSession({
        ...this.requireSession(),
        nativeChildGate: false,
        state: this.requireSession().activeInputId ? "running" : "idle",
      });
    for (const run of projection.runs) this.receiveRun(run);
    for (const message of projection.messages) this.receiveMessage(message);
    for (const request of projection.runtimeRequests) this.receiveRequest(request);
    for (const item of projection.turnItems)
      this.receiveActivity(item, this.store.get(`chat-cursor:${session.id}`, 0));
    this.queueRejectedNotifications();
    this.recoverEmptyNotification(projection);
    await this.recoverRejectedNotification(projection);
    this.retireOrphanedUncertainInputs(projection);
    this.settleProjection(projection);
    this.recover();
    this.notify();
  }
  /**
   * During full reconciliation (`orchestration.getThreadProjection`), if the session has already
   * completed later runs and returned to idle, retire any older orphaned `tool-result` input whose
   * command never produced a message or run in the authoritative projection so stale timeouts do
   * not accumulate or block future host updates.
   */
  retireOrphanedUncertainInputs(projection: ChatProjection) {
    const session = this.requireSession();
    if (
      session.activeRunId ||
      session.nativeChildGate ||
      projection.runs.some((run) => !terminalRunStatuses.has(run.status)) ||
      this.blockingPending().length
    )
      return;
    const messageIds = new Set(projection.messages.map((m) => m.id));
    const latestCompletedAt = projection.runs.reduce((max, run) => {
      const ts = Date.parse(run.completedAt ?? "");
      return Number.isFinite(ts) && ts > max ? ts : max;
    }, 0);
    if (!latestCompletedAt) return;
    const rows = this.store.db
      .prepare("SELECT key, value FROM settings WHERE key LIKE 'provider-input:%'")
      .all() as { key: string; value: string }[];
    for (const row of rows) {
      const input = JSON.parse(String(row.value)) as InputReceipt;
      if (
        input?.sessionId !== session.id ||
        input.kind !== "tool-result" ||
        input.phase !== "uncertain" ||
        input.recovery === "observe-only" ||
        input.runId ||
        input.id === session.activeInputId ||
        !input.messageId ||
        messageIds.has(input.messageId)
      )
        continue;
      const createdAt = Date.parse(input.createdAt ?? "");
      if (!Number.isFinite(createdAt) || createdAt >= latestCompletedAt) continue;
      this.store.transaction(() => {
        this.store.set(row.key as `provider-input:${string}`, {
          ...input,
          phase: "rejected",
          rejection: "Orphaned uncertain background input never reached the thread projection.",
        });
        if (input.workId) {
          const work = this.work(input.workId);
          if (work && work.status === "recovering" && !work.run_id) {
            this.update(input.workId, {
              status: "failed",
              error: "Timed out before delivery and retired during reconciliation.",
            });
          }
        }
      });
    }
  }
  queueRejectedNotifications() {
    const rows = this.store.db
      .prepare(
        "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND phase='rejected'",
      )
      .all();
    for (const row of rows) {
      const wake = JSON.parse(String(row.value)),
        input = this.store.get(`provider-input:${wake.inputId}`);
      if (
        input?.sessionId === this.requireSession().id &&
        input.phase === "rejected" &&
        input.rejection === notificationModeError
      )
        this.store.set(String(row.key), { ...wake, phase: "pending" });
    }
  }
  recoverEmptyNotification(projection: ChatProjection) {
    const session = this.requireSession();
    const messages = firstBy(projection.messages, (message) => message.id);
    const rows = this.store.db
      .prepare(
        "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND phase='accepted'",
      )
      .all();
    for (const row of rows) {
      const wake = JSON.parse(String(row.value)),
        input = this.store.get(`provider-input:${wake.inputId}`);
      if (
        input?.sessionId !== session.id ||
        input.recovery === "observe-only" ||
        input.phase !== "terminal" ||
        input.status !== "failed" ||
        !input.commandId?.endsWith(":queued-v1") ||
        !input.messageId ||
        input.rejectedAttempt?.rejection !== notificationModeError
      )
        continue;
      const message = messages.get(input.messageId);
      const messageId = input.messageId;
      const notification = projection.turnItems.find(
        (item) =>
          item.type === "notification" &&
          item.runId === input.runId &&
          item.id === `turn-item:message:${encodeURIComponent(messageId)}`,
      );
      const attempts = projection.attempts.filter((attempt) => attempt.runId === input.runId);
      if (
        (!message?.notification && !notification) ||
        (message && (message.text !== "" || message.attachments.length)) ||
        !attempts.length ||
        attempts.some((attempt) => attempt.status !== "failed" || attempt.providerTurnId)
      )
        continue;
      this.store.transaction(() => {
        this.store.set(`provider-input:${input.id}`, {
          ...input,
          phase: "rejected",
          rejection: "empty-worker-notification",
          reconciledAt: now(),
        });
        this.store.set(String(row.key), { ...wake, phase: "pending" });
        this.update(input.workId, { status: "waiting_for_workers", error: null });
      });
    }
  }
  async recoverRejectedNotification(projection: ChatProjection) {
    const session = this.requireSession(),
      input = this.store.get(`provider-input:${session.activeInputId}`);
    if (
      automationPaused(this.store, session) ||
      input?.kind !== "tool-result" ||
      input.phase !== "uncertain" ||
      input.recovery === "observe-only" ||
      input.runId ||
      input.sessionId !== session.id
    )
      return;
    const work = this.work(input.workId);
    if (
      work?.error !== notificationModeError ||
      this.store.get(`message-photos:${work.id}`, []).length
    )
      return;
    if (
      projection.messages.some((message) => message.id === input.messageId) ||
      projection.runs.some((run) => run.userMessageId === input.messageId)
    )
      return;
    const row = this.store.db
      .prepare(
        "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND json_extract(value,'$.inputId')=?",
      )
      .get(input.id);
    if (!row) return;
    const saved = JSON.parse(String(row.value));
    const { key, environmentId, threadId, runId, workId, sequence, status, observedAt } = saved;
    const events = saved.event
      ? [saved.event]
      : [{ key, environmentId, threadId, runId, workId, sequence, status, observedAt }];
    if (
      input.id !== `worker:${hash(events)}` ||
      !input.commandId?.startsWith(`tot-chat:${input.messageId}`) ||
      !input.messageId
    )
      return;
    // Replay the exact original command ID/payload to read T3's durable receipt.
    // Only a confirmed rejection permits a corrected command with a new ID.
    try {
      const receipt = await this.command(
        input.command ?? {
          type: "message.dispatch",
          commandId: input.commandId,
          threadId: session.threadId,
          messageId: input.messageId,
          text: input.messageId.endsWith(":content-v1")
            ? `Accepted project worker activity changed. Inspect the referenced worker result and report the verified outcome to the user. Worker event data: ${JSON.stringify(events)}`
            : "",
          attachments: [],
          dispatchMode: {
            type: input.messageId.endsWith(":content-v1")
              ? "queue_after_active"
              : "start_immediately",
          },
          createdBy: "agent",
          creationSource: "server",
          notification: {
            source: { kind: "background_task" },
            outcome: "updated",
            summary: "Accepted project worker activity changed.",
            detail: JSON.stringify(events),
          },
        },
      );
      this.store.set(`provider-input:${input.id}`, {
        ...input,
        phase: "accepted",
        commandSequence: receipt.sequence,
      });
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("publicTag" in error) ||
        error.publicTag !== "OrchestrationV2DispatchCommandError" ||
        !error.message.startsWith(`Command ${input.commandId} was previously rejected:`)
      )
        throw error;
      this.store.transaction(() => {
        this.store.set(`provider-input:${input.id}`, {
          ...input,
          phase: "rejected",
          rejection: notificationModeError,
          reconciledAt: now(),
        });
        this.store.set(String(row.key), { ...saved, phase: "rejected" });
        this.update(work.id, { status: "waiting_for_workers", error: null });
      });
    }
  }
  proofPost(assertCurrent?: () => void): ProofPost | null {
    const session = this.session();
    if (!session || !this.active()) return null;
    return {
      post: async ({ messageId, text, files }) => {
        assertCurrent?.();
        // T3's own upload path stores each file; the message then references the stored attachment.
        const attachments: FactAttachment[] = [];
        for (const file of files)
          // eslint-disable-next-line react-doctor/async-await-in-loop -- uploads run in order so a failure leaves earlier ones reusable
          attachments.push(
            // Uploads stay ordered so a partial failure leaves earlier attachment receipts reusable.
            // react-doctor-disable-next-line react-doctor/async-await-in-loop
            (await this.rpc.upload(
              {
                id: file.sha256,
                type: file.type,
                name: file.name,
                mimeType: file.mimeType,
                sizeBytes: file.sizeBytes,
                path: file.path,
                uploadedAt: Date.now(),
              } as StoredPhoto,
              session.id,
            )) as FactAttachment,
          );
        const recorded = await this.recordFact(
          { messageId, text, attempt: Date.now(), attachments },
          assertCurrent,
        );
        if (!recorded) throw new Error("Tot Chat is not available to show this proof.");
      },
    };
  }
  ownPullRequests(): OwnPullRequests | null {
    const session = this.session();
    if (!session || !this.active()) return null;
    const { threadId, environmentId } = session;
    const link = (target: string, pr: Parameters<OwnPullRequests["link"]>[0], commandId: string) =>
      this.command({
        type: "thread.pull-request.link",
        commandId,
        threadId: target,
        ...pr,
        source: "agent",
      });
    return {
      threadId,
      environmentId,
      list: async () => {
        const { thread } = await this.rpc.request("orchestration.getThreadProjection", {
          threadId,
        });
        return (thread.pullRequests ?? []).map((pr) => ({
          host: pr.host,
          repository: pr.repository,
          number: pr.number,
          url: pr.url,
          title: pr.snapshot?.title ?? null,
          state: pr.snapshot?.state ?? null,
          isDraft: pr.snapshot?.isDraft ?? null,
          headBranch: pr.snapshot?.headBranch ?? null,
          baseBranch: pr.snapshot?.baseBranch ?? null,
          source: pr.source,
          watching: Boolean(pr.watch),
          stack: null,
        }));
      },
      link: async (pr) => {
        await link(threadId, pr, `tot-pr-link:${hash(pr.url)}`);
      },
      linkWorker: async (taskId, pr, options) => {
        if (continuationGate(this.store, taskId)) return;
        const rows = taskRows(this.store, taskId);
        const children = projectBotCleanupOwners(this.store, environmentId);
        const workers = new Map<string, {
          threadId: string; projectId?: string | null; environmentId?: string | null;
          runId?: string | null; delegation?: string; child?: boolean;
        }>();
        for (const row of rows) {
          for (const worker of this.store.get(`workers:${row.id}`, [])) {
            if (!worker.delegatedFrom && worker.runId)
              workers.set(JSON.stringify([worker.environmentId, worker.threadId]), worker);
          }
          for (const child of children.get(row.id) ?? []) {
            const key = JSON.stringify([child.environmentId, child.threadId]);
            if (!child.runId && workers.has(key)) continue;
            workers.set(key, { ...child, delegation: child.taskId, child: true });
          }
        }
        if (workers.size !== 1) return;
        const [worker] = workers.values();
        if (!worker || worker.environmentId !== environmentId || worker.threadId === threadId) return;
        const scope = worker.runId ?? (worker.delegation && "task:" + worker.delegation);
        if (!scope || (options?.pending && (options.pending.workerId !== worker.threadId ||
            options.pending.scope !== scope))) return;
        if (!options?.pending) options?.remember(worker.threadId, scope);
        const projection = await this.rpc.request("orchestration.getThreadProjection", {
          threadId: worker.threadId,
        });
        const thread = projection.thread;
        const latest = latestExecutedRun(projection.runs);
        if (
          (options && !options.current()) ||
          thread.id !== worker.threadId ||
          thread.projectId !== worker.projectId ||
          thread.deletedAt ||
          thread.archivedAt ||
          thread.settledAt ||
          thread.settledOverride === "settled" ||
          !latest || (worker.runId && latest.id !== worker.runId) ||
          this.session()?.id !== session.id ||
          continuationGate(this.store, taskId)
        )
          return;
        if (thread.lineage.parentThreadId) {
          if (!worker.child || !thread.lineage.parentThreadId.startsWith("tot-project-bot:") ||
              thread.lineage.relationshipToParent !== "subagent") return;
          const target = { environmentId, threadId: worker.threadId };
          const binding = actingFor(this.store, { ...target, runId: latest.id }) ??
            actingFor(this.store, target);
          if (!binding || binding.stopped || binding.route !== "child" ||
              !rows.some(row => row.id === binding.originId) ||
              (binding.runId ? binding.runId !== latest.id :
                !binding.taskId || binding.taskId !== latest.delegatedTaskId)) return;
        } else if (worker.child || !worker.runId) return;
        const id = pullRequestIdentity(pr);
        if ((thread.pullRequests ?? []).some((item) => pullRequestIdentity(item) === id))
          return { threadId: worker.threadId, created: false };
        await link(worker.threadId, pr, `tot-worker-pr-link:${randomUUID()}`);
        return { threadId: worker.threadId, created: true };
      },
      unlinkWorker: async (target, pr) => {
        if (this.session()?.id !== session.id)
          throw new Error("Tot's active conversation changed before unlinking the worker's PR.");
        await this.command({
          type: "thread.pull-request.unlink",
          commandId: `tot-worker-pr-unlink:${randomUUID()}`,
          threadId: target,
          host: pr.host,
          repository: pr.repository,
          number: pr.number,
        });
      },
    };
  }
  private rememberThreadAttachments(id: string, message: PublicChatMessage, session: ChatProviderSession) {
    const attachments = message.attachments?.flatMap(({ id, name, mimeType, sizeBytes, type }) =>
      type === "image" || type === "file" ? [{ id, name, mimeType, sizeBytes, type }] : [],
    );
    const key = `message-thread-images:${id}` as const;
    if (!attachments || (!attachments.length && !this.store.get(key))) return;
    this.store.set(key, {
      threadId: session.threadId,
      environmentId: session.environmentId,
      images: attachments.filter((attachment) => attachment.type === "image"),
      attachments,
    });
  }

  async readPublishedAttachment(messageId: string | null, attachmentId: string) {
    const session = this.session();
    const saved = this.store.get(`message-thread-images:${messageId}`);
    const legacy = !saved?.attachments && saved?.images.find((entry) => entry.id === attachmentId);
    const attachment = legacy
      ? { ...legacy, type: "image" as const }
      : saved?.attachments?.find((entry) => entry.id === attachmentId);
    const message = this.store.all("messages", "id=? AND role='assistant'", messageId)[0];
    if (
      !session ||
      !this.active() ||
      !attachment ||
      !message ||
      saved?.threadId !== session.threadId ||
      saved.environmentId !== session.environmentId
    )
      throw new Error("This attachment was not published in the selected conversation message.");
    const read = attachment.type === "image"
      ? await this.rpc.readImageAttachment(attachment, session.environmentId)
      : await this.rpc.readThreadAttachment(attachment, session.environmentId);
    return { ...read, name: attachment.name, declaredType: attachment.mimeType, type: attachment.type };
  }

  readVisualAttachment(attachmentId: string, environmentId: string) {
    return this.rpc.readVisualAttachment(attachmentId, environmentId);
  }

  private mirrorAddressedInput(message: PublicChatMessage, session: ChatProviderSession) {
    if (message.threadId !== session.threadId || message.runId || message.streaming ||
        message.role !== "user" || message.createdBy !== "user" || message.creationSource !== "server" ||
        !(message.text.endsWith("</tot-act-as>") || message.context?.totVoice === true)) return false;
    // Keep the original outbox ID and the host timestamp so the prompt precedes its replies.
    this.store.statement(
      "INSERT OR IGNORE INTO messages (id,project_id,role,text,work_id,created_at) VALUES (?,'__workspace__','user',?,NULL,?)",
    ).run(message.id, message.text, message.createdAt);
    this.rememberThreadAttachments(message.id, message, session);
    return true;
  }
  // Canonical public facts need no model run or worker assignment. Replays reuse their IDs.
  mirrorFact(message: PublicChatMessage, session: ChatProviderSession) {
    if (
      message.threadId !== session.threadId ||
      message.role !== "assistant" ||
      message.runId ||
      message.streaming ||
      (!message.text.trim() && !message.attachments?.some((attachment) => attachment.type === "image" || attachment.type === "file"))
    )
      return;
    const row = this.store.db
      .prepare(
        "SELECT value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.fact.messageId')=?",
      )
      .get(message.id);
    // This row is JSON-encoded by the private store; malformed saved data must fail through the caller boundary.
    // react-doctor-disable-next-line react-doctor/no-unsafe-json-parse
    const workId = row ? (JSON.parse(String(row.value)).event?.workId ?? null) : null,
      work = workId ? this.work(workId) : null;
    const id = `tot-chat-message:${session.environmentId}:${message.id}`;
    const details = projectWorkerDetails(message);
    if (details.length) this.store.set(`message-worker-details:${id}`, details);
    this.rememberThreadAttachments(id, message, session);
    this.store.put("messages", {
      id,
      project_id: work?.project_id ?? "__workspace__",
      role: "assistant",
      text: message.text,
      work_id: work?.id ?? null,
      created_at: this.store.all("messages", "id=?", id)[0]?.created_at ?? message.createdAt,
    });
  }
  async syncPublicFacts() {
    const session = this.session();
    if (!this.active() || !session) return;
    const identity = (value: ChatProviderSession | null) =>
      value && JSON.stringify([value.id, value.epoch, value.environmentId, value.threadId]);
    const key = identity(session)!;
    if (this.publicFactsRead?.key === key) return this.publicFactsRead.promise;
    const promise = (async () => {
      let after: string | null = null;
      do {
        if (identity(this.session()) !== key)
          throw new Error("Tot conversation changed while restoring public replies. Retry the read.");
        const page: import("./t3-client.ts").NativeMethods["orchestration.mainPublicFacts"]["output"] = await this.rpc.request("orchestration.mainPublicFacts", {
          threadId: session.threadId,
          after,
        });
        if (identity(this.session()) !== key || page.threadId !== session.threadId ||
            (page.next !== null && (page.next === after || page.next !== page.messages.at(-1)?.id)))
          throw new Error("Tot conversation changed while restoring public replies. Retry the read.");
        this.store.transaction(() => {
          for (const message of page.messages) {
            if (!this.mirrorAddressedInput(message, session) && message.role === "assistant" && !message.runId)
              this.mirrorFact(message, session);
          }
        });
        after = page.next;
      } while (after !== null);
    })();
    this.publicFactsRead = { key, promise };
    try {
      await promise;
    } catch (error) {
      if (this.publicFactsRead?.promise === promise) this.publicFactsRead = null;
      throw error;
    }
  }
  // Tot's own provider ran out of budget. The reset time comes only from the provider's failure.
  recordBudget(runId: string | null, failure: { resetAt?: string | null }) {
    const session = this.session();
    if (!session || !runId) return;
    const key = `coordinator-budget:${session.id}` as const;
    const known = this.store.get(key);
    const resetAt =
      typeof failure.resetAt === "string" && Number.isFinite(Date.parse(failure.resetAt))
        ? failure.resetAt
        : null;
    if (known?.runId === runId && (known.resetAt || !resetAt)) return;
    this.store.set(key, {
      runId,
      phase: "waiting",
      resetAt,
      probes: known?.runId === runId ? known.probes : 0,
      observedAt: now(),
    });
  }
  // Arms T3's own "resume at reset" control once the reset is verified in the failed run. It never
  // arms for a stopped run, never resumes anything itself, and probes a missing reset a bounded
  // number of times.
  async pumpBudget() {
    const session = this.session(),
      key = session ? (`coordinator-budget:${session.id}` as const) : null,
      wait = key && this.store.get(key);
    if (!session || !key || !wait || wait.phase !== "waiting" || !this.active()) return;
    if (wait.nextProbeAt && Date.parse(wait.nextProbeAt) > Date.now()) return;
    const save = (next: Partial<typeof wait>) => this.store.set(key, { ...wait, ...next });
    try {
      const projection = await this.rpc.request("orchestration.getThreadProjection", {
        threadId: session.threadId,
      });
      const latest = latestExecutedRun(projection.runs);
      if (latest?.id !== wait.runId || latest.status !== "failed")
        return save({ phase: "superseded" });
      const failure = rootProviderFailure(projection, latest);
      const resetAt =
        failure?.class === "usage_limit" &&
        typeof failure.resetAt === "string" &&
        Number.isFinite(Date.parse(failure.resetAt))
          ? failure.resetAt
          : null;
      if (!resetAt) {
        const delay = BUDGET_PROBE_MINUTES[wait.probes];
        return delay === undefined
          ? save({ phase: "unknown", probes: wait.probes })
          : save({
              probes: wait.probes + 1,
              nextProbeAt: new Date(Date.now() + delay * 60000).toISOString(),
            });
      }
      // Work the user stopped or put on hold is never answered with a resume.
      if (
        automationPaused(this.store, session) ||
        this.store.get(`stopped-run:${wait.runId}`) ||
        this.store
          .all("work", "run_id=?", wait.runId)
          .some(
            (work) => this.store.get(`stop:${work.id}`) || continuationGate(this.store, work.id),
          )
      )
        return save({ phase: "held", resetAt });
      // T3 refuses a window that had already expired when the run failed, so that one is manual.
      // Any other reset, including one that has since passed, is armed: T3's own recovery sweep
      // sends the continuation as soon as the armed reset is due.
      if (Date.parse(resetAt) <= Date.parse(latest.completedAt ?? latest.requestedAt ?? ""))
        return save({ phase: "reset-passed", resetAt });
      const armed = projection.thread?.limitRecovery;
      if (armed?.runId === wait.runId && armed.resetAt === resetAt && !armed.autoResume)
        return save({ phase: "held", resetAt });
      if (armed?.runId !== wait.runId || armed.resetAt !== resetAt) {
        // Honor the native opt-in. Merely learning the reset time is not consent to resume.
        const preferences = await this.rpc.request("server.getSettings", {});
        if (preferences.autoResumeLimitedThreads !== true) return save({ phase: "held", resetAt });
        await this.command({
          type: "thread.metadata.update",
          commandId: `tot-limit:${wait.runId}:${resetAt}`,
          threadId: session.threadId,
          limitRecovery: {
            runId: wait.runId,
            resetAt,
            autoResume: true,
            snooze:
              Date.parse(resetAt) > Date.now() &&
              !(Date.parse(projection.thread?.snoozedUntil ?? "") > Date.parse(resetAt)),
          },
        });
      }
      save({ phase: "armed", resetAt });
    } catch (error) {
      const failures = (wait.failures ?? 0) + 1;
      save({
        error: errorMessage(error),
        failures,
        phase: failures >= BUDGET_ARM_ATTEMPTS ? "unknown" : "waiting",
        nextProbeAt: new Date(Date.now() + 60000 * 2 ** failures).toISOString(),
      });
    }
  }
  // A signed, factual assistant message. It needs no model turn, so it
  // lands while the coordinator is busy or waiting on an unrelated question, and a repeated
  // message ID is recorded once. The command returns only after T3 commits the message, and a
  // forged or unsupported command throws. It never starts, steers or answers anything.
  async recordFact(
    fact: {
      messageId: string;
      text: string;
      attempt: number;
      attachments?: FactAttachment[];
      visual?: HtmlRenderReference;
      /** "user" records the user's message to an Act As persona; no run starts. */
      role?: "user";
      context?: NonNullable<ChatMessage["context"]>;
    },
    assertCurrent?: () => void,
    targetThreadId?: string,
  ) {
    const session = this.session();
    if (!this.active() || !session) return null;
    const threadId = targetThreadId ?? session.threadId;
    const secret = (await readFile(this.rpc.runtime().secretFile, "utf8")).trim();
    assertCurrent?.();
    await this.rpc.request(
      "orchestration.dispatchCommand",
      {
        type: "tot.fact.record",
        commandId: `tot-fact:${fact.messageId}:${fact.attempt}`,
        threadId,
        messageId: fact.messageId,
        text: fact.text,
        ...(fact.attachments?.length ? { attachments: fact.attachments } : {}),
        ...(fact.role ? { role: fact.role } : {}),
        ...(fact.context ? { context: fact.context } : {}),
        ...(fact.visual ? { visual: fact.visual } : {}),
        proof: totFactProof(
          {
            threadId,
            messageId: fact.messageId,
            text: fact.text,
            ...(fact.attachments ? { attachments: fact.attachments } : {}),
            ...(fact.role ? { role: fact.role } : {}),
            ...(fact.context ? { context: fact.context } : {}),
            ...(fact.visual ? { visual: fact.visual } : {}),
          },
          secret,
        ),
      } as unknown as ChatCommand,
      { mutation: true },
    );
    return { messageId: fact.messageId };
  }
  async relayPullRequestNotice(message: PublicChatMessage, personaId?: string) {
    const notice = prWatchNotice(message);
    const session = this.session();
    if (!notice || !session) return;
    const key = `pr-watch-relay:${session.environmentId}:${message.id}`;
    if (this.store.get(key) || this.pullRequestNotices.has(key)) return;
    const assertCurrent = () => {
      const current = this.session();
      if (current?.id !== session.id || current.epoch !== session.epoch ||
          (personaId ? this.actAs?.threadOwner(message.threadId)?.id !== personaId
            : message.threadId !== current.threadId))
        throw new Error("The pull request watch owner changed.");
    };
    assertCurrent();
    this.pullRequestNotices.add(key);
    try {
      const recorded = await this.recordFact({
        ...notice,
        text: personaId ? `[[act-as:${personaId}]]\n\n${notice.text}` : notice.text,
        attempt: 1,
      }, assertCurrent);
      if (recorded) this.store.set(key, true);
    } finally {
      this.pullRequestNotices.delete(key);
    }
  }
  retainedEventWork(event: WorkerEventReference) {
    const original = this.work(event.workId),
      session = this.session(),
      transfer = this.store.get(
        `runtime-handoff:${original?.coordinator_id}:tot-t3:${session?.id}`,
      );
    const source = original && this.store.get(`work-source:${original.id}`);
    const current =
      source?.backend === "tot-t3" &&
      source.sessionId === session?.id &&
      source.epoch === session?.epoch;
    const report =
      event.reportOnly && event.reportKey
        ? this.store.get<WorkerReportIdentity>(event.reportKey)
        : null;
    const pendingReport =
      report &&
      report.phase !== "delivered" &&
      report.event.workId === original?.id &&
      report.event.threadId === event.threadId &&
      report.event.runId === event.runId;
    const wake = event.wakeKey ? this.store.get<DurableWake>(event.wakeKey) : null;
    const actionable =
      current &&
      original &&
      this.store
        .get(`workers:${original.id}`, [])
        .some(
          (owner) =>
            owner.environmentId === event.environmentId &&
            owner.threadId === event.threadId &&
            owner.runId === event.runId &&
            ["completed", "failed"].includes(owner.status),
        ) &&
      !continuationGate(this.store, original.id) &&
      !["done", "shipped", "superseded"].includes(
        taskLifecycle(this.store, original.id)?.status ?? "",
      ) &&
      !taskReview(this.store, original.id) &&
      ((pendingReport &&
        pendingThen(this.store, [{ workId: original.id, status: "completed" }]).length > 0) ||
        (wake?.kind === "pr-checks" &&
          wake.workId === original.id &&
          wake.threadId === event.threadId &&
          wake.runId === event.runId &&
          wake.environmentId === event.environmentId &&
          wake.phase === "queued"));
    // A task-owned wake belongs to the task and the verified current session, not to a worker.
    const taskOwned =
      event.taskOwned === true && event.sessionId === session?.id && event.epoch === session?.epoch;
    if (
      !original ||
      !session ||
      (!current &&
        !taskOwned &&
        (transfer?.phase !== "active" ||
          transfer.epoch !== session.epoch ||
          !transfer.workIds.includes(original.id))) ||
      this.store.get(`stop:${original.id}`) ||
      this.store.get(`stopped-run:${event.runId}`) ||
      ["cancelled", "interrupted", "rolled_back"].includes(original.status) ||
      (original.status === "completed" && !pendingReport && !taskOwned && !actionable)
    )
      throw new Error("This worker event has no live acknowledged Tot Chat ownership transfer.");
    // Cutover preserves historical notifications without reviving old backlog. Only a
    // route accepted by this new source can wake a retained assignment automatically.
    // The exact run it was accepted as, even after the same worker has advanced to a later run.
    const worker = acceptedRun(this.store, original.id, event);
    const route = worker?.routingReceipt
      ? this.store.get<RouteReceiptIdentity>(worker.routingReceipt)
      : null;
    const routeSource = route?.source?.workId
      ? this.store.get(`work-source:${route.source.workId}`)
      : null;
    if (
      (!worker && !taskOwned) ||
      (!current &&
        !taskOwned &&
        (route?.phase !== "accepted" ||
          routeSource?.backend !== "tot-t3" ||
          routeSource.sessionId !== session.id ||
          routeSource.epoch !== session.epoch ||
          route.source.environmentId !== session.environmentId ||
          route.source.threadId !== session.threadId))
    )
      throw new Error(
        "This retained notification remains historical until genuine new work adopts the assignment through Tot Chat.",
      );
    const id = `control-${hash([session.epoch, event.key]).slice(0, 48)}`,
      existing = this.work(id);
    if (existing) return existing;
    // A completed conversation turn is not completion of the accepted task.
    // Reopen only current owned work with a durable actionable event, after ownership checks.
    if (actionable && original.status === "completed")
      this.update(original.id, { status: "waiting_for_workers" });
    const work = {
      id,
      project_id: original.project_id,
      coordinator_id: `tot-t3:${session.id}`,
      request: "",
      prompt: "",
      status: "queued",
      thread_id: session.threadId,
      run_id: null,
      message_id: null,
      credential_id: null,
      result: null,
      error: null,
      activity: "[]",
      created_at: now(),
      updated_at: now(),
    };
    this.store.transaction(() => {
      this.store.put("work", work);
      this.store.set(`work-kind:${id}`, "provider-control");
      this.store.set(`worker-control:${id}`, {
        workId: original.id,
        environmentId: event.environmentId,
        threadId: event.threadId,
        runId: event.runId,
        eventKey: event.key,
        reportKey: event.reportKey,
        ...(taskOwned ? { taskOwned: true, sessionId: session.id, epoch: session.epoch } : {}),
      });
      this.store.set(`work-source:${id}`, {
        backend: "tot-t3",
        sessionId: session.id,
        epoch: session.epoch,
        assignmentWorkId: pendingReport && !actionable ? null : original.id,
        environmentId: session.environmentId,
        threadId: session.threadId,
      });
      // A report whose task still has steps Tot promised to do itself is not delivery-only.
      if (pendingReport && !actionable) this.store.set(`report-only:${id}`, event.reportKey);
      this.store.set(`work-environment:${id}`, session.environmentId);
      recordWorkerEnvironment(
        this.store,
        id,
        this.store.get(`work-worker-environment:${original.id}`),
      );
      this.store.set(`provider-current-control:${original.id}`, id);
      this.store.set(`work-activity-provider-session:${original.id}`, session.id);
    });
    return work;
  }
  async steer(id: string, text: string, clientId: string) {
    const session = this.session(),
      work = this.work(id),
      binding = this.store.get(`work-source:${id}`);
    if (
      !work ||
      !session ||
      !binding ||
      !this.owns(work) ||
      binding.runId !== session.activeRunId ||
      session.state !== "running" ||
      this.store.get(`stop:${id}`)
    )
      throw new Error("Choose the exact active Tot Chat run.");
    return this.submit(text, clientId);
  }
  trackedSend(id: string) {
    const session = this.session();
    const binding = this.store.get(`work-source:${id}`);
    if (!session || binding?.sessionId !== session.id || binding.epoch !== session.epoch ||
        binding.threadId !== session.threadId || binding.lane === "background") return;
    const work = this.work(id);
    if (work?.message_id !== id) return;
    const input = this.store.get(`provider-input:${id}`);
    const runId = input?.runId;
    const run = runId ? this.store.get(`chat-run:${session.id}:${runId}`) : null;
    const intake = this.store.get(`chat-intake:${id}`);
    const stopTarget = runId ?? input?.targetRunId;
    const held = this.store.get(`stop:${id}`) ||
      (intake?.afterWorkId && this.store.get(`stop:${intake.afterWorkId}`)) ||
      (stopTarget && this.store.get(`stopped-run:${stopTarget}`));
    if (!held && work.status === "recovering" && input?.phase === "uncertain" && !runId)
      return { id, working: false, phase: "unconfirmed" };
    const working = ["sending", "running"].includes(work.status) && !held &&
      !["terminal", "rejected"].includes(input?.phase ?? "") &&
      (!run || (run.status !== "waiting" && !run.queueHeld && !terminalRunStatuses.has(run.status)));
    if (!working) return { id, working };
    // A proposed steer target is not this message's run until native intake binds it.
    const target = run?.steerWhenReady && run.steerWhenReady.runId === session.activeRunId
      ? this.store.get(`chat-run:${session.id}:${session.activeRunId}`) : null;
    const awaitingSteer = target?.status === "starting" || target?.status === "preparing" ||
      (this.synchronized && !input && intake?.delivery === "pending" &&
        session.state === "sending" && !this.store.get(`chat-draft-context:${id}`)?.totVoice);
    const phase = run?.status === "running" ? "working"
      : awaitingSteer || run?.status === "starting" || run?.status === "preparing" ? "starting"
      : run?.status === "queued" || (intake?.delivery === "pending" && (!input || input.delivery === "queue")) ? "queued"
      : "received";
    return { id, working, phase };
  }

  async interruptMessage(messageId: string) {
    const session = this.session();
    if (!this.active() || !session) throw new Error("Tot chat is unavailable.");
    const work = this.work(messageId);
    if (!work) return { status: "starting" };
    const binding = this.store.get(`work-source:${messageId}`);
    if (work.message_id !== messageId || !this.owns(work) || !binding || binding.sessionId !== session.id ||
        binding.epoch !== session.epoch || binding.threadId !== session.threadId)
      throw new Error("This message belongs to another conversation.");
    const input = this.store.get(`provider-input:${messageId}`);
    if (input?.phase === "terminal" || terminalRunStatuses.has(work.status)) {
      if (session.activeRunId && session.activeRunId !== input?.runId)
        throw new Error("This message is no longer the active turn.");
      return { ok: true };
    }
    const observed = this.store.get(`chat-intake:${messageId}`)?.observedRunId;
    const assigned = input?.runId && this.store.get(`chat-run:${session.id}:${input.runId}`);
    const runId = assigned && assigned.status === "queued" && session.activeRunId === observed
      ? observed : input?.runId ?? input?.targetRunId ?? observed;
    if (!runId || !this.synchronized || !["running", "waiting"].includes(session.state))
      return { status: "starting" };
    if (session.activeRunId !== runId) throw new Error("This message is no longer the active turn.");
    return this.interruptTurn({ sessionId: session.id, epoch: session.epoch, threadId: session.threadId, runId });
  }
  /** Stop only the displayed chat turn, keeping queued messages on hold just like Mini Chat. */
  async interruptTurn(input: { sessionId: string; epoch: string; threadId: string; runId: string }) {
    const session = this.session();
    if (
      !this.active() || !session || !this.synchronized ||
      session.id !== input.sessionId || session.epoch !== input.epoch ||
      session.threadId !== input.threadId || session.activeRunId !== input.runId ||
      !["running", "waiting"].includes(session.state)
    ) throw new Error("The active chat turn changed. Refresh before stopping it.");
    await this.command({
      type: "run.interrupt",
      // A pre-repair Stop may already have a receipt for this still-stuck run.
      commandId: `tot-chat-interrupt-v2:${hash(JSON.stringify([session.id, session.epoch, input.runId]))}`,
      threadId: session.threadId,
      runId: input.runId,
      holdQueue: true,
    });
    return { ok: true };
  }
  async stop(id: string, runId?: string | null) {
    const original = this.work(id),
      control = this.controlFor(id),
      work = this.owns(original) ? original : control;
    if (!work || !this.owns(work) || (runId && ![work.run_id, original.run_id].includes(runId)))
      throw new Error("Choose the exact Tot Chat work/run to stop.");
    stopOrderedWork(this.store, id);
    this.store.set(`stop:${id}`, { requestedAt: now(), runId: original.run_id, completed: false });
    this.store.set(`stop:${work.id}`, { requestedAt: now(), runId: work.run_id, completed: false });
    if (work.run_id) {
      observeAutomationControl(this.store, this.requireSession(), now(), true);
      this.store.set(`stopped-run:${work.run_id}`, true);
      await this.command({
        type: "run.interrupt",
        commandId: `tot-stop:${work.id}:${hash(work.run_id)}`,
        threadId: this.requireSession().threadId,
        runId: work.run_id,
        holdQueue: true,
        reason: "User requested stop in Tot.",
      });
    }
    for (const worker of this.store.get(`workers:${id}`, []))
      if (!terminalRunStatuses.has(worker.status) && worker.runId)
        // eslint-disable-next-line react-doctor/async-await-in-loop -- each stop confirmation updates the shared worker records before the next run is stopped
        await stopRun(this.store, this.worker, worker, true);
    await this.finishStop(id);
    this.notify();
    return this.store.get(`stop:${id}`)?.completed ? "interrupted" : "waiting";
  }
  promptSuggestion(threadId?: string | null) {
    const saved = this.store.get("chat-prompt-suggestion");
    return saved && saved.threadId === threadId ? saved : null;
  }

  /**
   * The backend's predicted next prompt for this chat thread. It is never persisted there, so it
   * lives here only until replaced; the composer offers it while the setting is on.
   */
  followPromptSuggestion(threadId: string) {
    this.suggestionThread = threadId;
    this.store.set("chat-prompt-suggestion", null);
    // Reapply the saved choice when connecting to a reset or replaced backend.
    void this.rpc
      .request("server.updateSettings", {
        patch: {
          promptSuggestionsEnabled: this.store.get("preferences")?.promptSuggestions ?? true,
        },
      })
      .catch(() => {});
    void this.rpc
      .request(
        "orchestration.subscribePromptSuggestion",
        { threadId },
        {
          onItem: (item) => {
            if (this.suggestionThread !== threadId) return;
            this.store.set(
              "chat-prompt-suggestion",
              item?.text.trim() ? { threadId, runId: item.runId, text: item.text.trim() } : null,
            );
            this.notify(["connection"]);
          },
        },
      )
      .catch(() => {})
      .finally(() => {
        if (this.suggestionThread !== threadId) return;
        // An ended or refused stream (an older backend) is asked again later, not on every tick.
        this.suggestionThread = null;
        this.suggestionRetryAt = Date.now() + 30_000;
      });
  }

  async finishStop(id: string) {
    const original = this.work(id),
      control = this.controlFor(id),
      work = this.owns(original) ? original : control;
    if (!work || this.store.get(`stop:${id}`)?.completed) return;
    const projection = await this.rpc.request("orchestration.getThreadProjection", {
      threadId: this.requireSession().threadId,
    });
    const run = work.run_id && projection.runs.find((run) => run.id === work.run_id);
    if (work.run_id && (!run || !terminalRunStatuses.has(run.status))) return;
    for (const worker of this.store.get(`workers:${id}`, []))
      if (!terminalRunStatuses.has(worker.status)) {
        const result = await stopRun(this.store, this.worker, worker, false);
        if (result.status !== "confirmed") return;
        this.store.set(
          `workers:${id}`,
          this.store
            .get(`workers:${id}`, [])
            .map((saved) =>
              saved.runId === worker.runId && saved.threadId === worker.threadId
                ? { ...saved, status: result.runStatus }
                : saved,
            ),
        );
      }
    this.store.set(`stop:${id}`, { ...this.store.get(`stop:${id}`), completed: true });
    this.store.set(`stop:${work.id}`, { ...this.store.get(`stop:${work.id}`), completed: true });
    this.update(id, { status: "interrupted" });
    this.update(work.id, { status: "interrupted" });
  }
  protected override assertSignInChecked(binding: CoordinatorBinding, text: unknown) {
    if (typeof text !== "string" || !SIGN_IN_BLOCKER.test(text)) return;
    if (this.store.get(`browser-check:${binding.coordinatorRunId}`)) return;
    if (!this.nativeMcp.browserReachable(binding.sourceWorkId ?? binding.workId, binding.workId))
      return;
    throw new Error(
      "Check access before reporting a sign-in blocker: open this task's preview in the attached Tot browser and read the page. Report a sign-in redirect or the exact browser error you saw; if the page is signed in, continue the pending verification.",
    );
  }
  source({
    workId,
    coordinatorRunId,
    sourceWorkId = workId,
    completedOutcome = false,
    [completionReconciliation]: reconcileOutcome = false,
  }: CoordinatorBinding) {
    const source = this.work(sourceWorkId),
      target = this.work(workId),
      binding = this.store.get(`work-source:${sourceWorkId}`);
    const assertCurrent = () => {
      const current = this.store.get(`work-source:${sourceWorkId}`),
        session = this.session(binding?.sessionId);
      const currentTarget = this.work(workId);
      const completion = this.store.get(`chat-native-completion:${sourceWorkId}`);
      if (
        completion &&
        (this.store.get(`stop:${completion.sourceWorkId}`) ||
          this.store.get(`stopped-run:${completion.parentRunId}`))
      )
        throw new Error("The child completion's original request is stopped.");
      if (
        !source ||
        !session ||
        !target ||
        !currentTarget ||
        !this.active() ||
        binding?.backend !== "tot-t3" ||
        hash(current) !== hash(binding) ||
        session?.environmentId !== binding.environmentId ||
        session.epoch !== binding.epoch ||
        session.threadId !== binding.threadId ||
        session.activeRunId !== coordinatorRunId ||
        binding.runId !== coordinatorRunId ||
        (session.state !== "running" &&
          (session.state !== "waiting" || this.blockingPending().length > 0)) ||
        session.nativeChildGate ||
        !this.synchronized ||
        this.store.get(`stop:${workId}`) ||
        this.store.get(`stop:${sourceWorkId}`) ||
        this.store.get(`stopped-run:${coordinatorRunId}`)
      ) {
        throw new Error(
          "The Tot Chat source is no longer the exact active environment/thread/run.",
        );
      }
      const selected = this.store.get(`chat-request-focus:${sourceWorkId}`);
      if (selected?.workId === workId) {
        const row = this.store.get(`chat-retained-request:${workId}`);
        if (
          !row ||
          row.status !== "pending" ||
          row.revision !== selected.revision ||
          requestGate(this.store, session, row)
        )
          throw new Error("The selected request changed or is no longer allowed to continue.");
      }
      if (workId !== sourceWorkId) {
        const transfer = this.store.get(
          `runtime-handoff:${target.coordinator_id}:${source.coordinator_id}`,
        );
        const original = this.store.get(`work-source:${workId}`),
          event = this.store.get(`worker-control:${sourceWorkId}`);
        const accepted = this.store.get(`provider-input:${workId}`),
          activeInput = session.activeInputId
            ? this.store.get(`provider-input:${session.activeInputId}`)
            : null,
          sourceInput = this.store.get(`provider-input:${sourceWorkId}`);
        // Background controls use worker:<event hash> input IDs, not their control work ID.
        // Resolve the current receipt through the exact live session and verify its owner.
        // A later steering input in the same run does not revoke an operation's pinned source.
        // Normal user receipts retain their work ID; background event receipts use activeInputId.
        const currentInput =
          [activeInput, sourceInput].find(
            (input) => input?.workId === sourceWorkId && input.sessionId === session.id,
          ) ?? null;
        const sameTurnRequest =
          accepted?.nativeClient &&
          currentInput?.nativeClient &&
          accepted.phase === "accepted" &&
          currentInput.phase === "accepted" &&
          accepted.runId === coordinatorRunId &&
          currentInput.runId === coordinatorRunId &&
          currentTarget.run_id === coordinatorRunId &&
          original?.backend === "tot-t3" &&
          original.sessionId === session.id &&
          original.epoch === session.epoch &&
          original.environmentId === binding.environmentId &&
          original.threadId === binding.threadId &&
          (original.primaryMessageId ?? original.messageId) ===
            (binding.primaryMessageId ?? binding.messageId);
        const focus = this.store.get(`chat-request-focus:${sourceWorkId}`),
          retained = this.store.get(`chat-retained-request:${workId}`);
        // An earlier message whose turn took in this one while still running: the live turn is
        // answering both, though its tools are bound to the newest.
        const absorbedRequest =
          currentInput?.phase === "accepted" &&
          currentInput.runId === coordinatorRunId &&
          absorbedRequests(this.store, sourceWorkId).includes(workId);
        const requestContinuation =
          binding.assignmentWorkId === workId &&
          focus?.workId === workId &&
          retained?.retained &&
          retained.status === "pending" &&
          retained.revision === focus.revision &&
          !requestGate(this.store, session, retained);
        const sameSessionControl =
          ["provider-control", "native-child-result"].includes(
            this.store.get(`work-kind:${sourceWorkId}`) ?? "",
          ) &&
          binding.assignmentWorkId === workId &&
          original?.backend === "tot-t3" &&
          original.sessionId === session.id &&
          original.epoch === session.epoch &&
          event?.workId === workId &&
          !this.store.get(`stopped-run:${event.runId}`) &&
          acceptedRun(this.store, workId, event) !== null;
        const taskControl =
          ["provider-control", "native-child-result"].includes(
            this.store.get(`work-kind:${sourceWorkId}`) ?? "",
          ) &&
          binding.assignmentWorkId === workId &&
          event?.taskOwned === true &&
          event.workId === workId &&
          event.sessionId === session.id &&
          event.epoch === session.epoch &&
          !this.store.get(`stopped-run:${event.runId}`);
        // Task assessment belongs to Tot, independently of project execution. A current
        // user or the parent's scoped private coordinator may reconcile an old result.
        // The internal capability still requires exact terminal-item verification.
        const assessmentParent = session;
        // A result or unfinished-request turn may assess only the tasks it was sent about.
        const scopedTasks = controlScope(this.store, sourceWorkId)?.workIds;
        const assessmentSource = scopedTasks
          ? scopedTasks.some(
              (id) =>
                (ownerRequestId(this.store, id)) ===
                (ownerRequestId(this.store, workId)),
            )
          : currentInput?.nativeClient && currentInput.kind === "user";
        const retainedAssessment =
          reconcileOutcome &&
          assessmentSource &&
          currentInput?.phase === "accepted" &&
          currentInput.runId === coordinatorRunId &&
          accepted?.nativeClient &&
          accepted.phase === "terminal" &&
          accepted.status === "completed" &&
          original?.backend === "tot-t3" &&
          original.sessionId === assessmentParent.id &&
          original.epoch === assessmentParent.epoch &&
          original.environmentId === assessmentParent.environmentId &&
          original.threadId === assessmentParent.threadId &&
          this.store.get(`workers:${workId}`, []).length > 0 &&
          !["cancelled", "interrupted", "rolled_back"].includes(currentTarget.status);
        const assessment = this.store.get(`assessment-source:${workId}`),
          outcome = this.store.get(`provider-outcome:${workId}`);
        const completedBySource =
          completedOutcome &&
          sameSessionControl &&
          currentTarget.status === "completed" &&
          assessment?.workId === sourceWorkId &&
          hash(assessment.source) === hash(binding) &&
          outcome?.status === "completed" &&
          hash(outcome.source) === hash(binding);
        // The model's original turn may have completed while its accepted research was still
        // pending. Only the current, gated retained request can continue across that boundary.
        const completedPendingRequest = requestContinuation && currentTarget.status === "completed";
        if (
          (!sameTurnRequest &&
            !absorbedRequest &&
            !requestContinuation &&
            !sameSessionControl &&
            !taskControl &&
            !retainedAssessment &&
            (transfer?.phase !== "active" ||
              transfer.to?.sessionId !== session.id ||
              !transfer.workIds.includes(workId))) ||
          (["completed", "cancelled", "interrupted", "rolled_back"].includes(
            currentTarget.status,
          ) &&
            !completedBySource &&
            !completedPendingRequest &&
            // An earlier message's turn can end before its change is handed off; once Tot has
            // recorded its outcome, it is assessed and no longer open to the live turn.
            !(absorbedRequest && currentTarget.status === "completed" && !outcome) &&
            !taskControl &&
            !retainedAssessment)
        )
          throw new Error(NO_OWNERSHIP_TRANSFER);
      }
    };
    assertCurrent();
    return {
      source,
      target,
      assertCurrent,
      verify: async (verifiedProjection?: ChatProjection) => {
        const session = this.requireSession(binding?.sessionId);
        const projection =
          verifiedProjection ??
          (await this.rpc.request("orchestration.getThreadProjection", {
            threadId: session.threadId,
          }));
        assertCurrent();
        const run = projection.runs.find((run) => run.id === coordinatorRunId);
        if (
          projection.thread.id !== session.threadId ||
          !run ||
          terminalRunStatuses.has(run.status) ||
          run.userMessageId !== (binding?.primaryMessageId ?? binding?.messageId)
        )
          throw new Error("The Tot Chat source run is no longer live.");
        return {
          thread: {
            threadId: session.threadId,
            runtimeMode: projection.thread.runtimeMode,
            interactionMode: projection.thread.interactionMode,
          },
          provenance: {
            workId: sourceWorkId,
            environmentId: session.environmentId,
            threadId: session.threadId,
            runId: coordinatorRunId,
          },
        };
      },
    };
  }
  async handleMcp(
    req: IncomingMessage,
    res: ServerResponse<IncomingMessage> & { req: IncomingMessage },
    body: {
      id?: string | number | null;
      method?: string;
      params?: { protocolVersion?: string; name?: string; arguments?: unknown };
    },
  ): Promise<void> {
    const reply = (status: number, value?: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(value ? JSON.stringify(value) : "");
    };
    try {
      const token = req.headers.authorization?.match(
        /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/,
      );
      if (!token || req.headers.origin || req.method !== "POST")
        return reply(403, { error: "No scoped Tot Chat tool connection." });
      const runtime = this.rpc.runtime(),
        secret = (await readFile(runtime.secretFile, "utf8")).trim();
      const expected = createHmac("sha256", secret).update(token[1]).digest();
      if (!timingSafeEqual(expected, Buffer.from(token[2], "base64url")))
        return reply(403, { error: "Invalid Tot Chat tool identity." });
      const claims = JSON.parse(Buffer.from(token[1], "base64url").toString()),
        session = this.session();
      if (
        !session ||
        hash(this.rpc.runtime()) !== hash(runtime) ||
        !this.active() ||
        claims.environmentId !== session.environmentId ||
        typeof claims.threadId !== "string"
      )
        return reply(403, {
          error: "This tool connection belongs to another Tot Chat environment or thread.",
        });
      if (body.method === "tools/call" && typeof body.params?.name === "string")
        body = { ...body, params: { ...body.params, name: nativeTotToolName(body.params.name) } };
      const child = claims.threadId !== session.threadId;
      if (claims.threadId.startsWith("tot-voice-call:") &&
          (body.method === "tools/list" || body.method === "tools/call"))
        throw new Error("Call transcripts do not have Tot tool access.");
      const invocationInput =
        !child && session.activeInputId
          ? this.store.get(`provider-input:${session.activeInputId}`)
          : null;
      const sending = !child && body.method === "tools/call" &&
        body.params?.name === "tot_act_as" && body.params.arguments?.action === "send";
      const assertSource = this.nativeMcp.invocationGuard(claims, sending);
      let assertInvocation: () => void = assertSource;
      const registeredPersona = () => Boolean(child && this.actAs?.ownsThread(claims.threadId));
      const projectBot = child && claims.threadId.startsWith("tot-project-bot:");
      // A registered persona may be resuming its provider while MCP initializes. Reading its
      // provider-backed projection here can wait on that same resume and exhaust MCP startup.
      // Signed credentials + exact registration suffice for transport/catalog metadata; every
      // action still resolves and verifies the live projection, provider, run and device below.
      const childProjection =
        child &&
        (body.method === "tools/call" || (body.method === "tools/list" && !registeredPersona()))
          ? await this.nativeMcp.childScope(
              claims,
              body.method === "tools/call",
              projectBot && body.params?.name === "task_status",
            )
          : undefined;
      // A missed steer can leave a completed target in the local session. The send
      // must validate its live successor against the projection before dispatch.
      if (!sending) assertInvocation();
      if (childProjection && body.method === "tools/call" && registeredPersona()) {
        const provider = childProjection.providerThreads.find((thread) =>
          thread.providerInstanceId === claims.providerInstanceId &&
          thread.providerSessionId === claims.runtimeProviderSessionId);
        const run = provider && childProjection.runs.findLast((item) =>
          item.providerThreadId === provider.id && !terminalRunStatuses.has(item.status) &&
          item.status !== "queued");
        const monitor = run && prWatchNotice(childProjection.messages.find((message) =>
          message.id === run.userMessageId));
        if (monitor && !isPullRequestWatchRead(body.params?.name))
          throw new Error("Pull request watches can read status and report updates. Further action needs an authorized request.");
      }
      let nativeImageThread: string | undefined;
      if (projectBot && childProjection && body.method === "tools/call") {
        const args = isRecord(body.params?.arguments) ? body.params.arguments : undefined;
        const tool = body.params?.name;
        const resultRead = tool === "task_status" && isRecord(args);
        const workerRead = (tool==="tot_project_dev_server" && isRecord(args) && args.action==="commands") || tool === projectWorkersTool.name ||
          (tool === projectWorkerControlTool.name && isRecord(args) && ["read", "list"].includes(String(args.action)));
        const owner = this.personaCollaboration.owner(claims, childProjection, resultRead || workerRead);
        if (owner.run.userMessageId && isProjectQuestion(this.store, owner.run.userMessageId) &&
            !(tool === officeTool.name && isRecord(args) && !officeWrite(args.action)) &&
            !(tool === projectFilesTool.name && (args?.action === "list" || args?.action === "read")) &&
            !(tool === projectEvidenceTool.name && args?.action === "recall") &&
            !isPullRequestWatchRead(tool))
          throw new Error("This project question is read-only. Answer from your own files, evidence or pull requests.");
        if (tool === projectFilesTool.name && args?.action === "write") {
          const ref = childProjection.providerThreads.find(thread => thread.id === owner.run.providerThreadId)?.nativeThreadRef;
          if (ref?.driver === "codex" && ref.strength === "strong" && typeof ref.nativeId === "string") nativeImageThread = ref.nativeId;
        }
        const monitor = prWatchNotice(childProjection.messages.find((message) =>
          message.id === owner.run.userMessageId));
        const canContinue = () => {
          const binding = projectBotBinding(this.store, session.environmentId, childProjection, owner.run.id);
          return Boolean(binding && !binding.stopped && !continuationGate(this.store, binding.originId));
        };
        const readStoredResult = resultRead && !canContinue();
        const invocation = assertInvocation;
        assertInvocation = () => {
          invocation();
          if (
            !this.actAs?.ownsThread(claims.threadId) ||
            this.store.get(`stopped-run:${owner.run.id}`) ||
            (!workerRead && !readStoredResult && !(monitor && isPullRequestWatchRead(tool)) && !canContinue())
          )
            throw new Error("The project bot's original request is unavailable, stopped or held.");
        };
        assertInvocation();
        if (readStoredResult) {
          if (body.id == null) return reply(202);
          const value = projectWorkerReport(childProjection, args.taskId, this.store, session.environmentId);
          return reply(200, {
            jsonrpc: "2.0", id: body.id,
            result: { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] },
          });
        }
      }
      const consultation =
        childProjection && !registeredPersona()
          ? await this.personaCollaboration.childReceipt(childProjection)
          : null;
      if (consultation) {
        const originalGuard = assertInvocation;
        assertInvocation = () => {
          originalGuard();
          this.personaCollaboration.assertChild(consultation);
        };
        assertInvocation();
      }
      const consultationWorker = childProjection && !consultation && !registeredPersona() &&
        (body.method === "tools/list" || body.params?.name === personaCollaborationTool.name) &&
        this.personaCollaboration.workerOwner(claims, childProjection);
      if (body.id == null) return reply(202);
      let result;
      if (body.method === "initialize")
        result = {
          protocolVersion: body.params?.protocolVersion ?? "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "tot-chat", version },
        };
      else if (body.method === "ping") result = {};
      else if (body.method === "tools/list") {
        const persona = registeredPersona();
        // Independent tool sources must not make the provider lose Tot's built-in tools
        // when one discovery path fails. Invocation still checks live scope below.
        const discover = <T>(read: () => Promise<T[]>) =>
          Promise.resolve().then(read).catch(() => [] as T[]);
        const [appTools, nativeTools, projectTools] = await Promise.all([
          discover(async () => {
            // Grants are per exact session; a project bot sees only what the user granted it.
            if (child && !persona) return [];
            const tools = this.appConnections?.tools({
              environmentId: session.environmentId,
              threadId: claims.threadId,
              providerInstanceId: String(claims.providerInstanceId),
            }) ?? [];
            if (!tools.length) return [];
            const config = await this.rpc.config();
            const instance = config.providers.find(
              (provider) => provider.instanceId === claims.providerInstanceId,
            );
            if (!appProviderAvailable(instance)) return [];
            // Persona catalog metadata cannot wait on the provider initializing MCP.
            if (persona) return tools;
            const projection =
              childProjection ??
              (await this.rpc.request("orchestration.getThreadProjection", {
                threadId: claims.threadId,
              }));
            const source = projection.providerThreads.find(
              (provider) =>
                provider.providerInstanceId === claims.providerInstanceId &&
                provider.providerSessionId === claims.runtimeProviderSessionId,
            );
            if (
              !source ||
              source.driver !== instance?.driver ||
              (projection.thread.activeProviderThreadId &&
                projection.thread.activeProviderThreadId !== source.id)
            )
              return [];
            return tools;
          }),
          discover(() => child ? this.nativeMcp.catalog(claims) : this.nativeMcp.advertised(claims)),
          child ? [] : discover(() => this.workerMcp.tools()),
        ]);
        assertInvocation();
        if (persona && !registeredPersona())
          throw new Error("The persona tool connection is no longer registered.");
        result = {
          tools: exposeTotTools([
            ...(!child || persona ? [usageTool] : []),
            sharedSkillTool,
            ...(!consultation ? [threadFindingsTool] : []),
            ...(!consultation ? [child ? terminalTool : mainTerminalTool] : []),
            ...(!consultation ? shadcnTools : []),
            ...appTools,
            ...(child
              ? nativeTools.filter(
                  (tool) =>
                    (!consultation || consultationToolAllowed(tool.name)) &&
                    !(projectBot && tool.name === "t3_project_create"),
                )
              : nativeTools),
            ...(persona
              ? [
                  personaCollaborationTool,
                  projectBot
                    ? {
                        ...personaTotTool,
                        description:
                          "Send Tot a decision, blocker or concrete unfinished step you cannot resolve in an existing worker. For unfinished, give the existing evidence and set nextAction to the authorized step. On a continuation, report only newly identified work after real progress. Use tot_project_assignment for work the user explicitly assigned to another registered project bot. Delegate implementation within your own project and stay responsible through integration.",
                      }
                    : personaTotTool,
                ]
              : []),
            ...(consultation && (consultation.chain?.length ?? 2) < 3 ? [personaCollaborationTool] : []),
            ...(consultationWorker ? [personaCollaborationTool] : []),
            ...(persona ? [readPullRequestTool] : []),
            ...(persona && this.routines ? [projectBot ? projectBotRoutineTool : personaRoutineTool] : []),
            ...(persona && projectBot ? [projectBoardTool, projectBotAssignmentTool, projectMemoryTool, projectEvidenceTool, projectFilesTool, officeTool, {
              ...projectPullRequestsTool,
              description: "Read live pull requests for your own project. Omit projectIds. Default state is open. Follow nextCursors for additional pages.",
            }, ...issueTools.filter((tool) => isIssueRead(tool.name))] : []),
            ...(child
              ? []
              : [
                  ...projectTools
                    .filter((tool) => !isNativeUiTool(tool.name))
                    .map(projectTool),
                  requestTool,
                  projectEvidenceTool,
                  projectWorkerControlTool,
                  ...threadWatchTools,
                  ...hostTools,
                  ...coordinatorTools.filter(
                    (tool) => !["tot_chat_handoff_ack", "tot_route"].includes(tool.name),
                  ),
                ]),
          ]),
        };
      } else if (body.method === "tools/call") {
        const params = body.params;
        if (projectBot && typeof params?.name === "string" &&
            projectBotExecutionTool(params.name))
          throw new Error("Delegate project execution to the owning worker thread.");
        if (
          !params?.name ||
          (params.arguments != null && !isRecord(params.arguments))
        )
          throw new Error("Invalid Tot Chat tool request.");
        if (params.name === sharedSkillTool.name) {
          const provider = childProjection?.providerThreads.find((thread) =>
            thread.providerInstanceId === claims.providerInstanceId &&
            thread.providerSessionId === claims.runtimeProviderSessionId);
          const run = provider && childProjection?.runs.findLast((item) =>
            item.providerThreadId === provider.id && !terminalRunStatuses.has(item.status) &&
            item.status !== "queued");
          const target = { environmentId: session.environmentId, threadId: claims.threadId };
          const owner = run && (actingFor(this.store, { ...target, runId: run.id }) ??
            (run.userMessageId && actingFor(this.store, { ...target, messageId: run.userMessageId })));
          if (owner && owner.stopped) throw new Error("This request has been stopped.");
          const requestId = child
            ? consultation?.sourceWorkId || (owner && owner.originId) || run?.userMessageId || run?.id
            : invocationInput?.assignmentWorkId ?? invocationInput?.workId ?? session.activeInputId;
          if (!requestId) throw new Error("Shared skills need an active Tot request.");
          assertInvocation();
          if (!child && invocationInput?.assignmentWorkId && invocationInput.assignmentWorkId !== invocationInput.workId) {
            if (!invocationInput.runId) throw new Error("Shared skills need an active Tot run.");
            this.source({
              workId: invocationInput.assignmentWorkId,
              sourceWorkId: invocationInput.workId,
              coordinatorRunId: invocationInput.runId,
            }).assertCurrent();
          }
          const args = params.arguments ?? {};
          const skills = await discoverSkills(this.rpc, claims.providerInstanceId, childProjection?.thread, args);
          assertInvocation();
          result = callSharedSkill(this.store, requestId, args, skills);
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        if (child && !consultation && childProjection && params.name === threadFindingsTool.name) {
          assertInvocation();
          result = await threadFindings(
            childProjection,
            claims.threadId,
            params.arguments ?? {},
            (threadId) => this.rpc.olderFindingMessages(threadId, assertInvocation),
          );
          assertInvocation();
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        if (isShadcnTool(params.name) && !consultation) {
          result = await callShadcnTool(
            params.name,
            (params.arguments ?? {}) as Record<string, unknown>,
          );
          assertInvocation();
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        if (projectBot && params.name === "t3_project_create")
          throw new Error(
            "Tot manages project registrations. This bot works in its assigned project.",
          );
        if (params.name === usageTool.name) {
          if (child && !registeredPersona())
            throw new Error("Only Tot or a saved persona can read account usage.");
          result = await readUsage(
            this,
            (params.arguments ?? {}) as Record<string, unknown>,
            assertInvocation,
          );
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        if (child && params.name === terminalTool.name) {
          if (consultation || !childProjection)
            throw new Error("Terminal access is unavailable in this consultation.");
          if (projectBot && !childProjection.thread.projectId)
            throw new Error("Project terminal access requires an assigned project.");
          const value = await this.terminals.call(
            childProjection,
            (params.arguments ?? {}) as Record<string, unknown>,
            false,
            assertInvocation,
            projectBot ? childProjection.thread.projectId : undefined,
          );
          return reply(200, {
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: JSON.stringify(value) }] },
          });
        }
        if (child && params.name === readPullRequestTool.name) {
          if (!registeredPersona() || !childProjection)
            throw new Error("Use the pull request reader in your assigned project.");
          const owner = this.personaCollaboration.owner(claims, childProjection);
          const binding = actingFor(this.store, {
            environmentId: session.environmentId, threadId: claims.threadId, runId: owner.run.id,
          });
          const projectId = projectBot ? childProjection.thread.projectId : binding?.projectId;
          if (!projectId)
            throw new Error("A persona needs a project assignment before reading private pull requests.");
          const value = await readTotPullRequest(this, params.arguments ?? {}, {
            environmentId: session.environmentId, projectId,
            linkedUrl: childProjection.thread.linkedPullRequest?.url ?? childProjection.thread.branchPullRequest?.url,
          }, assertInvocation);
          return reply(200, { jsonrpc: "2.0", id: body.id, result: {
            structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }],
          } });
        }
        if (child && params.name === projectBoardTool.name) {
          if (!projectBot || !registeredPersona() || !childProjection?.thread.projectId)
            throw new Error("The project board belongs to the assigned project.");
          const owner = this.personaCollaboration.owner(claims, childProjection);
          const value = await projectBoard(this, {
            environmentId: session.environmentId, projectId: childProjection.thread.projectId,
            threadId: claims.threadId, runId: owner.run.id,
          }, params.arguments ?? {}, assertInvocation);
          assertInvocation();
          return reply(200, { jsonrpc: "2.0", id: body.id, result: {
            structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }],
          } });
        }
        if (child && params.name === projectPullRequestsTool.name) {
          const projectId = childProjection?.thread.projectId;
          if (!registeredPersona() || !projectBot || !projectId)
            throw new Error("Only a registered project bot can read its project’s pull requests.");
          const args = (params.arguments ?? {}) as Record<string, unknown>;
          if (args.projectIds !== undefined &&
              !(Array.isArray(args.projectIds) && args.projectIds.length === 1 && args.projectIds[0] === projectId))
            throw new Error("This bot can only read pull requests for its own project.");
          const value = await readRegisteredProjectPullRequests(this.rpc, { ...args, projectIds: [projectId] }, assertInvocation);
          assertInvocation();
          return reply(200, { jsonrpc: "2.0", id: body.id, result: {
            structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }],
          } });
        }
        if (child && projectBot && isIssueTool(params.name)) {
          const projectId = childProjection?.thread.projectId;
          if (!registeredPersona() || !projectId)
            throw new Error("Only a registered project bot can read its project's local issues.");
          if (!isIssueRead(params.name)) throw new Error("Ask Tot to update its local task tracker.");
          assertInvocation();
          const value = taskIssueCommand(this.store, {
            sourceId: claims.threadId, environmentId: session.environmentId, threadId: claims.threadId,
            projectId, coordinator: false,
          }, params.name, (params.arguments ?? {}) as Record<string, unknown>);
          return reply(200, { jsonrpc: "2.0", id: body.id, result: {
            structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }],
          } });
        }
        if (params.name === projectFilesTool.name || (projectBot && params.name === officeTool.name)) {
          if (!registeredPersona() || !projectBot || !childProjection?.thread.projectId)
            throw new Error("Only a registered project bot can inspect its checkout.");
          assertInvocation();
          if (this.store.get("connection")?.environmentId !== session.environmentId)
            throw new Error("The registered checkout belongs to a different host.");
          const args = (params.arguments ?? {}) as Record<string, unknown>;
          const edit = args.action === "write" || args.action === "delete" || (params.name === officeTool.name && officeWrite(args.action));
          if (edit) {
            const modes = [childProjection.thread.runtimeMode, session.selection.runtimeMode,
              this.store.get("chat-access-ceiling")];
            if (childProjection.thread.interactionMode === "plan" ||
                modes.some(mode => mode != null && !["auto-accept-edits", "auto", "full-access"].includes(String(mode))))
              throw new Error("Direct project edits require an edit-enabled run. Use the project's approval-aware worker for this change.");
          }
          const value = params.name === officeTool.name
            ? await runOffice({
              root:officeProject(this.store,childProjection.thread.projectId).workspaceRoot,
              dataDir:this.dataDir,owner:JSON.stringify([claims.threadId,this.personaCollaboration.owner(claims,childProjection,false).run.id]),
              guard:assertInvocation,
            },args)
            : edit ? editProjectFile(this.store, childProjection.thread.projectId, args, nativeImageThread)
            : await inspectProjectFiles(this.store, childProjection.thread.projectId, args);
          assertInvocation();
          return reply(200, { jsonrpc: "2.0", id: body.id, result: {
            structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }],
          } });
        }
        if (child && params.name === projectMemoryTool.name) {
          if (!registeredPersona() || !projectBot || !childProjection)
            throw new Error("Only an active project bot can use its project memory.");
          assertInvocation();
          result = projectMemory(
            this.store,
            childProjection,
            (params.arguments ?? {}) as Record<string, unknown>,
          );
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        if (child && params.name === projectEvidenceTool.name) {
          if (!registeredPersona() || !projectBot || !childProjection?.thread.projectId)
            throw new Error("Only an active project bot can use its project evidence.");
          assertInvocation();
          const args = params.arguments ?? {};
          const projectId = childProjection.thread.projectId;
          let user: CorrectionInput | undefined;
          if (args.action === "record-correction") {
            const { run } = this.personaCollaboration.owner(claims, childProjection);
            const binding = projectBotBinding(this.store, session.environmentId, childProjection, run.id);
            const input = childProjection.messages.find((message) => message.id === binding?.messageId);
            if (binding && input?.role === "user" && input.createdBy === "user" &&
                input.runId === run.id && !input.notification && !input.scheduledTaskId &&
                !input.delegatedCompletion && !input.senderThreadId &&
                this.store.get(`persona-request-kind:${childProjection.thread.id}:${input.id}`) === "user") {
              const relayed = this.store.get(
                `tot-handoff-sender:${session.environmentId}:${childProjection.thread.id}:${input.id}`);
              let text = input.context?.totProjectContext ? input.text : undefined;
              if (relayed || input.context?.totProjectHandoff) {
                const original = this.store.get(`provider-input:${binding.originId}`);
                const source = this.store.get(`work-source:${binding.originId}`);
                text = relayed && original?.kind === "user" && original.sessionId === session.id &&
                  source?.backend === "tot-t3" && source.epoch === session.epoch &&
                  source.environmentId === session.environmentId && source.threadId === session.threadId
                  ? this.work(binding.originId)?.request : undefined;
              } else if (input.creationSource !== "server") text = input.text;
              if (text) user = { id: binding.originId, text };
            }
          }
          const value = projectEvidenceCommand(this.store, projectId, args, user);
          return reply(200, { jsonrpc: "2.0", id: body.id, result: {
            structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }],
          } });
        }
        if (child && params.name === personaRoutineTool.name) {
          if (!registeredPersona() || !childProjection)
            throw new Error("Only a registered active persona can manage its own routines.");
          result = await personaRoutine(
            this,
            claims,
            (params.arguments ?? {}) as Record<string, unknown>,
            childProjection,
            assertInvocation,
          );
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        if (params.name === personaTotTool.name) {
          if (!registeredPersona() || !childProjection)
            throw new Error("Only a registered active persona can message Tot.");
          result = await this.personaTot.call(
            claims,
            (params.arguments ?? {}) as Record<string, unknown>,
            childProjection,
            assertInvocation,
          );
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        if (params.name === projectBotAssignmentTool.name) {
          if (!projectBot || !registeredPersona() || !childProjection)
            throw new Error("Only an active registered project bot can route a project assignment.");
          result = await projectBotAssignment(
            this, claims, childProjection, (params.arguments ?? {}) as Record<string, unknown>, assertInvocation,
          );
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        if (params.name === personaCollaborationTool.name) {
          if ((!registeredPersona() && !consultation && !consultationWorker) || !childProjection)
            throw new Error("Peer consultation needs an active persona or an accepted project worker.");
          result = await this.personaCollaboration.call(
            claims,
            (params.arguments ?? {}) as Record<string, unknown>,
            childProjection,
            assertInvocation,
            consultation ?? undefined,
          );
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        if (consultation && !consultationToolAllowed(params.name!))
          throw new Error(
            "A persona consultation cannot delegate, send follow-ups or acquire account authority.",
          );
        if (
          child &&
          registeredPersona() &&
          params.name!.startsWith("app_") &&
          this.appConnections
        ) {
          const source = childProjection!.providerThreads.find(
            (provider) =>
              provider.providerInstanceId === claims.providerInstanceId &&
              provider.providerSessionId === claims.runtimeProviderSessionId,
          );
          const run = childProjection!.runs.find(
            (run) => run.providerThreadId === source?.id && !terminalRunStatuses.has(run.status),
          );
          if (!source || !run) throw new Error("The persona provider session is not active.");
          const guard = async () => {
            assertInvocation();
            if (!registeredPersona() || this.store.get(`stopped-run:${run.id}`))
              throw new Error("The persona access was removed or stopped.");
            const [current, config] = await Promise.all([
              this.nativeMcp.childScope(claims, true),
              this.rpc.config(),
              this.nativeMcp.client(claims).rpc("ping", {}),
            ]);
            const instance = config.providers.find(
              (provider) => provider.instanceId === claims.providerInstanceId,
            );
            if (
              !appProviderAvailable(instance) ||
              instance?.driver !== source.driver ||
              !current.runs.some(
                (value) =>
                  value.id === run.id &&
                  value.providerThreadId === source.id &&
                  !terminalRunStatuses.has(value.status),
              ) ||
              (current.thread.activeProviderThreadId &&
                current.thread.activeProviderThreadId !== source.id)
            )
              throw new Error("The persona provider session changed.");
            assertInvocation();
            if (!registeredPersona() || this.store.get(`stopped-run:${run.id}`))
              throw new Error("The persona access was removed or stopped.");
          };
          result = await this.appConnections.call(
            {
              environmentId: session.environmentId,
              threadId: claims.threadId,
              providerInstanceId: String(claims.providerInstanceId),
            },
            params.name!,
            (params.arguments ?? {}) as Record<string, unknown>,
            guard,
          );
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        if (child) {
          result = await this.nativeMcp.childCall(
            claims,
            params.name!,
            (params.arguments ?? {}) as Record<string, unknown>,
            {
              claims,
              projection: childProjection!,
              assertCurrent: assertInvocation,
            },
          );
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        const projection = await harnessTiming("source_projection", () =>
          this.rpc.request("orchestration.getThreadProjection", {
            threadId: session.threadId,
          }),
        );
        const sourceRunId = assertSource(projection);
        if (this.store?.get("chat-native-client-since")) {
          this.observeNativeSelection(projection.thread);
          for (const current of projection.runs ?? [])
            this.store.set(`chat-run:${session.id}:${current.id}`, {
              id: current.id,
              userMessageId: current.userMessageId,
              status: current.status,
              ordinal: current.ordinal,
              delegatedCompletion: current.delegatedCompletion,
            });
          for (const request of projection.runtimeRequests ?? []) this.receiveRequest(request);
          for (const item of projection.turnItems ?? [])
            if (item.type === "user_input_request") this.receiveActivity(item, 0);
          for (const message of projection.messages ?? []) this.adoptNativeMessage(message);
          for (const current of projection.runs ?? [])
            if (!terminalRunStatuses.has(current.status)) this.receiveRun(current);
        }
        this.receiveNativeChildren(projection.subagents ?? []);
        // Import itself may be the first observation of the source run.
        if (!sourceRunId) assertSource(projection);
        const run = projection.runs.find((run) => run.id === this.requireSession().activeRunId);
        const providerThread =
          run && projection.providerThreads.find((thread) => thread.id === run.providerThreadId);
        if (
          !run ||
          (sourceRunId && run.id !== sourceRunId) ||
          claims.providerInstanceId !==
            (providerThread?.providerInstanceId ?? this.requireSession().selection.providerId) ||
          terminalRunStatuses.has(run.status) ||
          !claims.runtimeProviderSessionId ||
          providerThread?.providerSessionId !== claims.runtimeProviderSessionId
        )
          throw new Error("The signed provider session is not the exact live Tot Chat source.");
        // Importing a steering message above can update activeInputId synchronously.
        // Pin the validated source after that import, retaining the async guards.
        assertInvocation = this.nativeMcp.invocationGuard(claims);
        if (params.name === threadFindingsTool.name) {
          assertInvocation();
          result = await threadFindings(
            projection,
            session.threadId,
            params.arguments ?? {},
            (threadId) => this.rpc.olderFindingMessages(threadId, assertInvocation),
          );
          assertInvocation();
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        const activeInput = this.store.get(`provider-input:${this.requireSession().activeInputId}`);
        if (
          params.name !== requestTool.name &&
          params.name !== "task_status" &&
          activeInput &&
          this.store.get(`work-kind:${activeInput.workId}`) === "request-control" &&
          !this.store.get(`chat-request-focus:${activeInput.workId}`)
        )
          throw new Error(
            "Select the exact unfinished request with tot_requests focus before using other tools.",
          );
        if (params.name === projectEvidenceTool.name) {
          assertInvocation();
          const args = params.arguments ?? {};
          const input = invocationInput?.runId === run.id ? invocationInput : activeInput;
          if (!input || input.runId !== run.id || this.store.get(`report-only:${input.workId}`))
            throw new Error("No live Tot request owns this project evidence call.");
          this.source({
            workId: input.assignmentWorkId ?? input.workId,
            sourceWorkId: input.workId,
            coordinatorRunId: run.id,
          }).assertCurrent();
          const work = input.kind === "user" ? this.work(input.workId) : null;
          const value = projectEvidenceCommand(this.store, String(args.projectId ?? ""), args,
            work ? { id: work.id, text: work.request } : undefined);
          return reply(200, { jsonrpc: "2.0", id: body.id, result: {
            structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }],
          } });
        }
        if (
          params.name === requestTool.name ||
          params.name === projectWorkerControlTool.name ||
          threadWatchTools.some((tool) => tool.name === params.name) ||
          hostTools.some((tool) => tool.name === params.name) ||
          coordinatorTools.some((tool) => tool.name === params.name)
        ) {
          const value =
              params.name === requestTool.name && !requestCommand(params.arguments)
                ? await this.requestToolCall(session.id, params.arguments ?? {}, projection)
                : await this.tool(session.id, params.name, params.arguments ?? {}, projection),
            text = JSON.stringify(value);
          if (Buffer.byteLength(text ?? "") > 32000)
            throw new Error("Retrieve a smaller scoped result.");
          result = { content: [{ type: "text", text }] };
        } else {
          // A steering message imported by this call must not transfer an already
          // arriving operation to the newer request. The validated run must match.
          const input =
              invocationInput?.runId === run.id
                ? invocationInput
                : this.store.get(`provider-input:${this.requireSession().activeInputId}`),
            work = input && this.work(input.workId);
          if (!work) throw new Error("No accepted native Tot input owns this tool call.");
          const binding = {
            workId: input.assignmentWorkId ?? work.id,
            sourceWorkId: work.id,
            coordinatorRunId: run.id,
          };
          if (
            params.name !== "task_status" &&
            this.store.get(`work-kind:${work.id}`) === "request-control"
          )
            this.source(binding).assertCurrent();
          if (params.name === terminalTool.name) {
            if (this.store.get(`report-only:${work.id}`)) throw new Error("This update can only report a result.");
            this.source(binding).assertCurrent();
            const args = (params.arguments ?? {}) as Record<string, unknown>;
            let projectId: string | undefined;
            let owner: string | undefined;
            if (args.projectId !== undefined) {
              if (typeof args.projectId !== "string" || !args.projectId || !this.actAs || args.threadId != null)
                throw new Error("Choose a registered projectId or a worker threadId, not both.");
              projectId = args.projectId;
              const bot = this.actAs.recipient(`project:${projectId}`);
              if (args.action === "scripts" || args.action === "start") {
                const primary = this.actAs.threadOf(bot.id);
                if (!primary || this.store.get(`project-bot-thread:${primary}`) !== bot.id ||
                    this.store.get(`act-as-thread-project:${primary}`) !== projectId)
                  throw new Error("No active project terminal owner. Ask this project bot via tot_act_as to run tot_terminal.");
                owner = primary;
              }
            }
            const value = await this.terminals.call(
              projection,
              owner ? { ...args, threadId: owner } : args,
              true,
              () => {
                assertInvocation();
                this.source(binding).assertCurrent();
              },
              projectId,
            );
            return reply(200, {
              jsonrpc: "2.0",
              id: body.id,
              result: { content: [{ type: "text", text: JSON.stringify(value) }] },
            });
          }
          const assertAppInvocation = async () => {
            assertInvocation();
            const instance = (await this.rpc.config()).providers.find(
              (provider) => provider.instanceId === claims.providerInstanceId,
            );
            if (!appProviderAvailable(instance) || instance?.driver !== providerThread?.driver)
              throw new Error("This provider does not support shared connections.");
            assertInvocation();
          };
          result =
            params.name.startsWith("app_") && this.appConnections
              ? await this.appConnections.call(
                  {
                    environmentId: session.environmentId,
                    threadId: session.threadId,
                    providerInstanceId: String(claims.providerInstanceId),
                  },
                  params.name,
                  params.arguments ?? {},
                  assertAppInvocation,
                )
              : !params.name.startsWith("worker_")
                ? await this.nativeMcp.call(
                    binding,
                    claims,
                    params.name,
                    params.arguments ?? {},
                    { claims, binding, projection, assertCurrent: assertInvocation },
                  )
                : await this.workerMcp.call(
                    binding,
                    params.name.slice("worker_".length),
                    params.name === "worker_t3_thread_launch"
                      ? await this.oneCallHandoff(
                          session.id,
                          params.arguments ?? {},
                          projection,
                        )
                      : (params.arguments ?? {}),
                    projection,
                  );
        }
      } else
        return reply(200, {
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: "Unsupported Tot Chat tool method." },
        });
      return reply(200, { jsonrpc: "2.0", id: body.id, result });
    } catch (error) {
      const message = errorMessage(error)
        .split(/\r?\n/)[0]
        .replace(/Bearer\s+\S+|\bsk-[A-Za-z0-9_-]+/gi, "[redacted]")
        .slice(0, 1000);
      return reply(200, {
        jsonrpc: "2.0",
        id: body.id,
        result: { isError: true, content: [{ type: "text", text: message }] },
      });
    }
  }
  view() {
    const session = this.session();
    return {
      backend: "tot-t3",
      nativeClient: this.active(),
      promptSuggestion: this.promptSuggestion(session?.threadId),
      resultPreviews: resultPreviewView(this.store, this.worker.connection()?.environmentId),
      workerResults: workerResultLinks(this.store),
      worktreeCleanups: session ? this.nativeMcp.worktreeCleanup.cards(session.id) : [],
      providerAccess: this.store.get("chat-catalog")?.providers.map((provider) => ({
        instanceId: provider.instanceId,
        name: provider.displayName ?? provider.instanceId,
        enabled: provider.enabled,
        installed: provider.installed,
        version: provider.version,
        status: provider.status,
        auth: provider.auth.status,
      })),
      composerCatalog: this.composerCatalog(),
      runtime: this.store.get("chat-t3-runtime") ? this.rpc.view() : null,
      catalog: this.store.get("chat-catalog"),
      selection: this.store.get("chat-selection"),
      session: session
        ? {
            id: session.id,
            epoch: session.epoch,
            environmentId: session.environmentId,
            threadId: session.threadId,
            state: session.state,
            activeWorkId: this.store.get(`provider-input:${session.activeInputId}`)?.workId ?? null,
            activeRunId: session.activeRunId,
            ...this.liveStep(session),
            executing: session.state === "running" && !!session.activeRunId &&
              this.store.get(`chat-run:${session.id}:${session.activeRunId}`)?.status === "running",
            instructionHash: session.instructionHash,
            instructionVersion: session.instructionVersion,
            workflow: session.workflow,
            budgetWait: this.store.get(`coordinator-budget:${session.id}`),
          }
        : null,
      pending: this.pending(),
      policy: {
        name: botName(this.store),
        hash: session?.instructionHash,
        version: session?.instructionVersion,
        workflow: session?.workflow,
      },
      handoff: this.store.get("chat-handoff"),
      error: this.store.get("chat-connection-error"),
    };
  }
  close() {
    this.instructionUnsubscribe?.();
    this.threadWatchHost.close();
    this.personaTot.close();
    this.closed = true;
    this.rpc.close();
  }
}
