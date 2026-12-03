import { checkoutDevCommand } from "./project-files-tool.ts";
import { projectResetTool, runProjectReset } from "./project-reset.ts";
import { projectPreviewTool, projectReviewTool } from "./shared-project-work.ts";
import { projectReview } from "../../foundry/project-review.ts";
import { recordFoundryAuditPage } from "./foundry-audit-progress.ts";
import { resolveResetAuthority, hasPendingPublicationReview, resolveProjectBotDiscardAuthority, resolveProjectBotPublicationAuthority } from "./foundry-publication-authority.ts";
import { managedWorkspaceRoot } from "../../backend/packages/shared/src/totManagedWorkspace.ts";
import { previewCommandAction, previewCommands } from "../../foundry/commands.ts";
import { previewServices } from "../../foundry/processes.ts";
import { preferredPreviewBoard, previewBoards, previewStatus } from "../../foundry/preview.ts";
import { canContinueReview, isManagedTeamRoot } from "../../foundry/workspace.ts";
import { checkpointLocalWork } from "../../foundry/local-checkpoints.ts";
import { localWorkerKey, type LocalWorker } from "./local-worker-checkpoints.ts";
import { projectTeams, projectTeamTitle, teamSummary, workspaceDiscussion } from "./shared-project-work.ts";
import { retainDelegatedRequest } from "./requests.ts";
import { actingFor, bindActingFor } from "../acting-for.ts";
import { ownerRequestId } from "../request-owner.ts";
import { nativeToolAllowed, projectBotExecutionTool, toolBoundaryMessage } from "../tool-boundaries.ts";
import type { DesktopBrowsers } from "../desktop-browser.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { CoordinatorBinding } from "../provider/coordinator-base.ts";
import type { ChatProjection, ChatSubagent } from "./contracts.ts";
import type { Store } from "../store.ts";
import { isRecord } from "../shared/json.ts";
import { T3, listMcpTools } from "../t3.ts";
import { CATALOG_TOOL, CatalogMemory, withFreshCatalog } from "./catalog-memory.ts";
import { backendCatalogArgs } from "./compact-catalog.ts";
import { coordinatorTool, projectRegistrationTool, withoutDeliveryMode } from "./tool-routing.ts";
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
  browserActionTool,
  prepareBrowserAction,
  runBrowserAction,
} from "./browser-actions.ts";
import { browserTiming } from "./browser-performance.ts";
import { INPUT_LINK_WINDOW_MS } from "./web-client.ts";
import {
  privateWorkflowGuidance,
  requestWorkflow,
  workerHapmodeGuidance,
  workerUiGuidance,
} from "../hapstack-context.ts";
import { savedProjectModel } from "./requested-provider.ts";
import { workerMemoryBrief } from "../personal-memory.ts";
import {
  projectActivity,
  projectBotBinding,
  projectBotOriginRun,
  projectBotRuns,
  projectWorkersTool,
  projectWorkerAssignments,
} from "./project-bots.ts";
import { ProjectWorktreeCleanup } from "./project-worktree-cleanup.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import { attachBrowserScreenshot } from "../generated-images.ts";
import { nativeSettlementState } from "./thread-settlement.ts";
import { controlProjectWorker, discardWorkerCandidates, pausedForDiscard, projectWorkerControlTool, workerControlEvidence } from "./project-worker-control.ts";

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
const nativeTimeout = (args: Record<string, unknown>, tool?: string) =>
  tool === "device_open" || tool === "device_list" ? 240_000 :
  typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs) && args.timeoutMs >= 0
    ? Math.max(60000, Math.min(args.timeoutMs, 3600000) + 10000)
    : 60000;

type BrowserRoute =
  | { binding: "unresolved" }
  | { binding: "background"; sourceWorkId: string; hostOnly?: true }
  | { binding: "host"; clientId: null }
  | { binding: "device"; clientId: string };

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
    "After verifying a finished worker's integration, offer an inline Yes/No card. Use auto only for a quick one-off with one worker. If a separate project thread hosts the integration checkout, pass its exact thread ID.",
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
export class NativeMcp {
  chat: T3ChatCoordinator;
  readonly worktreeCleanup: ProjectWorktreeCleanup;
  browsers?: DesktopBrowsers;
  clients = new Map<string, T3>();
  resultReads = new Map<string, Promise<unknown>>();
  catalogs = new CatalogMemory();
  /** Requests whose first browser call already waited for a late device link. */
  private linkWaits = new Set<string>();
  private managedProjectStarts = new Map<string, Promise<McpResult>>();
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
    this.clients = new Map();
    this.worktreeCleanup = new ProjectWorktreeCleanup(chat.store, chat.rpc, () =>
      chat.notify(["connection"]),
    );
  }
  readonly browserSignIns = new BrowserSignInRequests(() => this.chat.notify(["pendingInputs"]));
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
    const tools = await this.tools(claims);
    let catalog = this.catalogViews.get(tools);
    if (!catalog) {
      catalog = totBrowserTools(
        tools.filter((tool) => nativeToolAllowed(tool.name)).map(projectRegistrationTool),
      );
      this.catalogViews.set(tools, catalog);
    }
    if (
      !isRecord(claims) ||
      typeof claims.threadId !== "string" ||
      !claims.threadId.startsWith("tot-project-bot:")
    )
      return catalog;
    return [
      projectWorkersTool,
      projectPreviewTool,
      projectReviewTool,
      projectResetTool,
      projectWorkerControlTool,
      ...catalog
        .filter((tool) => tool.name !== "t3_thread_wait" && !projectBotExecutionTool(tool.name))
        .map((tool) => {
          if (tool.name === "delegate_task")
            return {
              ...tool,
              description: "Start a native worker in the project's shared local folder with inherited access. Give teammates distinct file responsibilities. A worker handles its own dependency setup and tests. Send related follow-ups to the same worker. Use managed only for an existing private Foundry board or an explicit isolated snapshot request; a committed Git predecessor uses a worktree.",
              inputSchema: { ...tool.inputSchema, properties: { ...(isRecord(tool.inputSchema?.properties) ? tool.inputSchema.properties : {}),
                parallel: { type: "boolean", description: "Start an independent assignment alongside active workers. With explicit managed isolation, use a stable clientRequestId for its separate board." },
              } },
            };
          if (tool.name !== "t3_thread_send") return tool;
          const send = withoutDeliveryMode(tool);
          const schema = send.inputSchema;
          const { resumeRunId: _resume, ...properties } = isRecord(schema?.properties)
            ? schema.properties : {};
          return {
            ...send,
            ...(schema ? { inputSchema: { ...schema, properties: {
              ...properties,
              afterCurrent: { type: "boolean", description: "Queue additional work on this request's existing Foundry owner. Omit for an immediate correction." },
            } } } : {}),
            description: "Send only the changed instruction to the exact existing worker. By default steer or start immediately. Set afterCurrent for additional steps that should run after the current turn in the same Foundry workspace. Never resume a stopped worker.",
          };
        }),
      ...(tools.some((tool) => tool.name === "t3_thread_organize")
        ? [
            worktreeCleanupTool,
            {
              name: "t3_thread_organize",
              description:
                "Settle an idle worker after its assignment and integration are done, or pin it at the user's request. Use its exact child threadId.",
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
  invocationGuard(claims: unknown) {
    if (!isRecord(claims)) throw new Error("Missing native invocation identity.");
    const session = this.chat.requireSession();
    const identity = JSON.stringify(claims);
    const runtime = JSON.stringify(this.chat.rpc.runtime());
    const child = claims.threadId !== session.threadId;
    const generation = [session.id, session.epoch, session.environmentId, session.threadId];
    const input = session.activeInputId;
    const run = session.activeRunId;
    const initialChildState = this.childStates.get(String(claims.threadId));
    return () => {
      const current = this.chat.requireSession();
      const state = this.childStates.get(String(claims.threadId));
      const receipt =
        state && this.chat.store.get<ChildReceipt>(`chat-child-receipt:${state.taskId}`);
      const liveRun = !child && run && this.chat.store.get(`chat-run:${session.id}:${run}`);
      const originalInput = !child && input && this.chat.store.get(`provider-input:${input}`);
      const sameTurnSteer =
        originalInput &&
        originalInput.sessionId === session.id &&
        originalInput.runId === run &&
        originalInput.phase === "accepted";
      if (
        !this.chat.active() ||
        JSON.stringify(claims) !== identity ||
        JSON.stringify(this.chat.rpc.runtime()) !== runtime ||
        JSON.stringify([current.id, current.epoch, current.environmentId, current.threadId]) !==
          JSON.stringify(generation) ||
        (!child &&
          (current.activeRunId !== run || (current.activeInputId !== input && !sameTurnSteer))) ||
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
  private async operation(claims: unknown, name: string) {
    if (!nativeToolAllowed(name)) return null;
    if (name === BROWSER_SCREENSHOT)
      return (await this.tools(claims)).some((tool) => tool.name === "preview_snapshot")
        ? BROWSER_SCREENSHOT
        : null;
    if (name === BROWSER_SIGN_IN)
      return (await this.tools(claims)).some((tool) => tool.name === "preview_evaluate")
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
    // A desktop can finish browser registration just after sending. Accept the first
    // browser from that exact live window, then keep the route pinned like any other input.
    if (
      saved?.nativePreview &&
      id === `disconnected:${saved.clientId}` &&
      live?.clientId === saved.clientId &&
      live.nativePreview &&
      live.browserClientId
    ) {
      id = live.browserClientId;
      this.chat.store.set(key, { ...saved, browserClientId: id });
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
    if (value.binding === "device" && typeof value.clientId === "string" && value.clientId)
      return { binding: "device", clientId: value.clientId };
    if (typeof value.clientId === "string" && value.clientId.startsWith("disconnected:"))
      return { binding: "unresolved" };
    if (typeof value.clientId === "string" && value.clientId)
      return { binding: "device", clientId: value.clientId };
    // Legacy explicit null is a host binding. Unknown routes use binding "unresolved".
    if (value.clientId === null) return { binding: "host", clientId: null };
    return undefined;
  }
  /** One exact child receipt can supply a deliberate route. Several receipts are not a guess. */
  private receiptRoute(childThreadId: string): BrowserRoute | undefined {
    // The child's accepted dispatch names its request; that request's device is the child's.
    const environmentId = this.chat.rpc.runtime().environmentId;
    const bound = environmentId
      ? actingFor(this.chat.store, { environmentId, threadId: childThreadId })
      : null;
    if (bound?.route === "child")
      return bound.stopped ? { binding: "unresolved" } : this.browserRoute(bound.originId);
    // Receipts accepted before the shared record existed.
    const rows = this.chat.store.db
      .prepare(
        "SELECT value FROM settings WHERE key LIKE 'chat-child-receipt:%' AND json_extract(value, '$.childThreadId')=? LIMIT 2",
      )
      .all(childThreadId) as { value: string }[];
    if (!rows.length) return undefined;
    if (rows.length !== 1) return { binding: "unresolved" };
    let receipt: { sourceWorkId?: unknown };
    try {
      receipt = JSON.parse(String(rows[0]?.value)) as { sourceWorkId?: unknown };
    } catch {
      return undefined;
    }
    if (typeof receipt.sourceWorkId !== "string" || !receipt.sourceWorkId) return undefined;
    const route = this.browserRoute(receipt.sourceWorkId);
    return route;
  }
  private childBrowserRoute(projection: ChatProjection, claims?: unknown): BrowserRoute {
    const run = projection.runs.find((item) => {
      const provider = projection.providerThreads.find(
        (thread) => thread.id === item.providerThreadId,
      );
      return (
        ["preparing", "starting", "running", "waiting"].includes(item.status) &&
        isRecord(claims) &&
        provider?.providerInstanceId === claims.providerInstanceId &&
        provider?.providerSessionId === claims.runtimeProviderSessionId
      );
    });
    if (projection.thread.id.startsWith("tot-project-bot:") && run) {
      const binding = projectBotBinding(
        this.chat.store,
        this.chat.requireSession().environmentId,
        projection,
        run.id,
      );
      return binding && !binding.stopped
        ? this.browserRoute(binding.originId)
        : { binding: "unresolved" };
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
      ? this.chat.store.get<{ sourceWorkId?: string; route?: BrowserRoute }>(
          `persona-browser-input:${projection.thread.id}:${inputId}`,
        )
      : undefined;
    const messageBound =
      !personaInput?.sourceWorkId && inputId && this.chat.rpc.runtime().environmentId
        ? actingFor(this.chat.store, {
            environmentId: this.chat.rpc.runtime().environmentId!,
            threadId: projection.thread.id,
            messageId: inputId,
          })
        : null;
    if (messageBound?.stopped) return { binding: "unresolved" };
    const personaSource = personaInput?.sourceWorkId ?? messageBound?.originId;
    if (personaSource) {
      const source = personaSource;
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
      return route;
    }
    const environmentId = this.chat.rpc.runtime().environmentId;
    const runBound =
      run && environmentId
        ? actingFor(this.chat.store, {
            environmentId,
            threadId: projection.thread.id,
            runId: run.id,
          })
        : null;
    if (runBound?.route === "child")
      return runBound.stopped ? { binding: "unresolved" } : this.browserRoute(runBound.originId);
    const key = `desktop-browser-thread:${projection.thread.id}`;
    const current = this.storedRoute(this.chat.store.get(key));
    if (current && current.binding !== "unresolved") return current;
    const parent = this.storedRoute(
      this.chat.store.get(`desktop-browser-thread:${projection.thread.lineage.parentThreadId}`),
    );
    const adopted =
      parent && parent.binding !== "unresolved" ? parent : this.receiptRoute(projection.thread.id);
    if (adopted && adopted.binding !== "unresolved") {
      this.chat.store.set(key, adopted);
      return adopted;
    }
    // Autonomous threads without a requesting device use the host's background browser.
    // A known but currently disconnected request still belongs to its original computer.
    if (parent || adopted) return { binding: "unresolved" };
    return { binding: "background", sourceWorkId: projection.thread.id, hostOnly: true };
  }
  /** Each queued persona input retains its own requesting device, including late client links. */
  bindPersonaBrowser(threadId: string, messageId: string, sourceWorkId?: string) {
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
      this.chat.store.set(`persona-browser-input:${threadId}:${messageId}`, {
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
    if (this.linkWaits.has(sourceWorkId) || !linkable()) return;
    const deadline = Date.now() + INPUT_LINK_WAIT_MS;
    while (linkable() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      assertCurrent();
    }
    if (!linkable()) return;
    this.linkWaits.add(sourceWorkId);
    throw new Error(
      "This request's device link has not reached the host yet. Retry this browser call in a moment; the request stays pending and no other computer's browser was used.",
    );
  }
  private browserClient(route: BrowserRoute) {
    if (route.binding === "unresolved")
      throw new Error(
        "The requesting computer's Tot browser is unresolved: this request has no usable device binding. Ask the user to open Tot on the computer they want to use, then send this persona or task a message from that window to bind its browser. Keep the original task pending and continue it there. This does not establish a site login problem; no other device was used.",
      );
    if (route.binding === "background") {
      const key = `background-browser-route:${route.sourceWorkId}`;
      const saved = this.storedRoute(this.chat.store.get(key));
      if (saved?.binding === "device") return saved.clientId;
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
    const previewCommand = projectBot && name === projectPreviewTool.name;
    const reset = projectBot && name === projectResetTool.name;
    const foundryReview = reset || (projectBot && name === projectReviewTool.name);
    const workers = projectBot && name === projectWorkersTool.name;
    const workerControl = projectBot && name === projectWorkerControlTool.name;
    if (!nativeToolAllowed(name) && !settle && !cleanup && !workers && !workerControl && !previewCommand && !foundryReview)
      throw new Error(toolBoundaryMessage);
    const guard = invocation?.assertCurrent ?? this.invocationGuard(claims);
    if (invocation && invocation.claims !== claims)
      throw new Error("Mismatched native invocation.");
    const projection = invocation?.projection ?? (await this.childScope(claims, true));
    const activeRun =
      isRecord(claims) &&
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
    if (projectBot && name === "t3_thread_wait")
      throw new Error(
        "The worker's result wakes this thread automatically. Use the dispatch roster for status, or refresh it with tot_project_workers when needed.",
      );
    if (foundryReview && activeRun) {
      const runtime = this.chat.rpc.runtime();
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
            (!["list", "audit"].includes(String(args.action)) && projection.thread.interactionMode === "plan") ||
            (originId && (this.chat.store.get(`stop:${originId}`) ||
              continuationGate(this.chat.store, originId))))
          throw new Error("This project review is unavailable, stopped or held.");
      };
      guardReview();
      if (reset) {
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
          root: project!.workspaceRoot, managedRoot: managedWorkspaceRoot(runtime.secretFile, project!.id), threadId }, authority, current, refresh);
        return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
      }
      const discardedPauses = new Map<string, { threadId: string; runId: string; receipt: string }[]>();
      const value = await projectReview(this.chat.store, {
        environmentId: env, projectId: project!.id, root: project!.workspaceRoot,
        threadId, runId: activeRun.id, botThreads: this.chat.actAs!.threadIdsOf(bot!.id),
        managedRoot: managedWorkspaceRoot(runtime.secretFile, project!.id),
      }, args, guardReview, async () => {
        const current = await this.childScope(claims, true);
        const run = current.runs.find((run) => run.id === activeRun.id);
        const live = projectBotBinding(this.chat.store, env, current, activeRun.id);
        if (!run || run.providerThreadId !== activeRun.providerThreadId ||
            !["preparing", "starting", "running", "waiting"].includes(run.status) ||
            current.thread.interactionMode === "plan" || !live || live.stopped ||
            live.originId !== request?.originId || live.dispatch !== request?.dispatch)
          throw new Error("The project review request changed.");
      }, async () => resolveProjectBotPublicationAuthority(
        this.chat, request, await this.childScope(claims, true), activeRun,
      ), async (selectedOwner, paused) => {
        const shell = await this.chat.rpc.shellSnapshot();
        guardReview();
        return (board) => {
          let pausedOwner = false;
          const pauses = [];
          for (const worker of shell.threads) {
            if (worker.id !== board.owner && worker.worktreePath !== board.checkout) continue;
            const stop = worker.latestRunId && this.chat.store.get(`stopped-run:${worker.latestRunId}`);
            const disposable = args.action === "discard" && pausedForDiscard(stop,
              { ...worker, status: worker.activityRunStatus ?? worker.status }, request?.originId, paused ? worker.id : selectedOwner);
            if (disposable && worker.latestRunId) {
              if (worker.id === board.owner) pausedOwner = true;
              pauses.push({ threadId: worker.id, runId: worker.latestRunId, receipt: JSON.stringify(stop) });
            }
            if (stop && !disposable)
              return "A worker was explicitly paused or stopped in this workspace.";
            if (worker.activeRunId || worker.pendingRuntimeRequest ||
                ["preparing", "starting", "running", "waiting", "queued"].includes(worker.activityRunStatus ?? worker.status))
              return "A worker still has active or queued work in this workspace.";
          }
          discardedPauses.set(board.checkout, pauses);
          return paused === "only" && !pausedOwner ? "This workspace has no paused owner." : null;
        };
      }, async (projectWide) => resolveProjectBotDiscardAuthority(
        this.chat, request, await this.childScope(claims, true), activeRun, projectWide,
      ), async () => {
        const roster = await controlProjectWorker(this.chat, { action: "list", projectId: project!.id },
          guardReview, threadId);
        if (!("workers" in roster) || !Array.isArray(roster.workers))
          throw new Error("The current worker roster is unavailable.");
        return discardWorkerCandidates(roster.workers, projection, request!.messageId!);
      }, board => {
        for (const pause of discardedPauses.get(board.checkout) ?? []) {
          const key = `stopped-run:${pause.runId}` as const;
          const stop = this.chat.store.get(key);
          if (!stop || typeof stop !== "object" || JSON.stringify(stop) !== pause.receipt) continue;
          this.chat.store.set(key, { ...stop, stopMode: "stop" });
          const history = this.chat.store.get("paused-agents", []);
          this.chat.store.set("paused-agents", history.filter(agent => agent.threadId !== pause.threadId ||
            agent.runId !== pause.runId || agent.environmentId !== env));
        }
      });
      if (request?.originId && args.action === "audit" && !args.snapshot && !args.snapshots &&
          !args.owner && !args.path && "nextAudit" in value && value.nextAudit !== undefined)
        recordFoundryAuditPage(this.chat.store, this.chat.requireSession(), threadId,
          request.originId, value.nextAudit);
      if ("pullRequest" in value && value.pullRequest) {
        const url = value.pullRequest.url;
        try {
          const link = await this.client(claims).rpc("tools/call", {
            name: "link_pull_request", arguments: { url },
          });
          if (isRecord(link) && link.isError) throw new Error("Link refused");
        } catch {
          const result = { ...value, linkPending: true };
          return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
        }
      }
      return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
    }
    if (previewCommand) {
      const project = (await this.chat.rpc.projectSnapshot()).find(
        (p) => p.id === projection.thread.projectId,
      );
      const env = this.chat.rpc.runtime().environmentId;
      if (!project || !env) throw new Error("Project unavailable.");
      const bot = this.chat.actAs?.threadOwner(projection.thread.id);
      const owners = bot ? this.chat.actAs!.threadIdsOf(bot.id) : [projection.thread.id];
      const boards = previewBoards(this.chat.store, env, project.id, owners);
      if (args.action === "open") {
        const url = typeof args.url === "string" ? URL.parse(args.url) : null;
        if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
          throw new Error("Choose a verified project dev URL.");
        const pages = await this.chat.terminals.pages(undefined, new Set(), undefined, project.id);
        const urls = pages.map((page) => page.url);
        for (const board of boards) {
          const preview = previewStatus(this.chat.store, board);
          if (!preview?.current) continue;
          for (const service of previewServices(preview.path)) {
            if (service.state === "running" && service.url) urls.push(service.url);
          }
        }
        if (!urls.some((address) => URL.parse(address)?.origin === url.origin))
          throw new Error("That server is not a running preview of this project. Check its terminal output and available pages.");
        if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
          const clientId = this.browserClient(this.childBrowserRoute(projection, claims));
          if (clientId && this.browsers?.client(clientId).device !== "local")
            throw new Error("This preview is listening only on the Tot host. Start a private host preview and use its verified tailnet link on this device.");
        }
        assertCurrent();
        name = "tot_browser_open";
        args = { url: url.href, open: true };
      } else {
        const scripts = await this.chat.rpc.previewScripts(project);
        const preferred = preferredPreviewBoard(this.chat.store, boards);
        const selected =
          typeof args.owner === "string"
            ? boards.find((b) => b.owner === args.owner)
            : preferred;
        assertCurrent();
        if (args.owner !== undefined && (typeof args.owner !== "string" || !selected))
          throw new Error("Unknown workspace owner.");
        if (args.action !== "commands" && !selected)
          throw new Error(
            "Choose the Foundry preview owner from commands. Use tot_terminal when the requested server belongs to an ordinary project checkout.",
          );
        const defaultOwner = preferred?.owner ?? null;
        const listAll = args.action === "commands" && args.owner === undefined && boards.length !== 1;
        const value = selected && !listAll
          ? {
              defaultOwner,
              owner: selected.owner,
              ...await previewCommandAction(this.chat.store, selected, project.workspaceRoot, scripts, args),
            }
          : {
              defaultOwner,
              workspaces: boards.map((b) => ({
                owner: b.owner,
                title: projectTeamTitle(b),
                services: previewServices(previewStatus(this.chat.store, b)?.path ?? ""),
                commands: previewCommands(this.chat.store, b, scripts),
              })),
            };
        const result = args.action === "commands"
          ? { ...value, checkout: { root: project.workspaceRoot, terminal: "tot_terminal", ...await checkoutDevCommand(this.chat.store, project.id).catch(() => null), guidance: "For a checkout dev server, inspect the manifest and lockfile with tot_project_files. Use vp run dev for Vite+ and the declared manager for dependencies. Start the requested command with tot_terminal from this project. No workspace owner is needed." } }
          : value;
        return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
      }
    }
    if (workers) {
      if ((args.view !== undefined && (args.view !== "activity" || Object.keys(args).length !== 1)) ||
          Object.keys(args).some((key) => !["owner", "before", "view"].includes(key)))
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
      let pauseOriginId: string | undefined;
      if (args.action !== "read" && args.action !== "list") {
        const { run, sourceWorkId } = this.chat.personaCollaboration.owner(claims, projection);
        const binding = projectBotBinding(
          this.chat.store,
          this.chat.requireSession().environmentId,
          projection,
          run.id,
        );
        if (args.action === "wait-for-reset") {
          if (!binding || binding.stopped || continuationGate(this.chat.store, binding.originId))
            throw new Error("The project request is no longer authorized to continue.");
        } else {
          const messageId = binding?.messageId ?? run.userMessageId;
          const kind = this.chat.store.get(`persona-request-kind:${projection.thread.id}:${messageId}`);
          let userText: string | undefined;
          if (kind === "user" && sourceWorkId) {
            userText = this.chat.work(sourceWorkId)?.request;
            if (userText === undefined) {
              // Directly addressed messages are recorded in main chat without starting a Tot work row.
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
          workerControlEvidence(userText, args.evidence);
          if (args.action === "pause" && binding) pauseOriginId = binding.originId;
        }
      }
      const result = await controlProjectWorker(this.chat, args, assertCurrent, projection.thread.id, pauseOriginId);
      return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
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
      const workers = projection.subagents.filter(
        (item) => item.origin === "app_owned" && item.runId && family.has(item.runId),
      );
      if (
        typeof args.threadId !== "string" ||
        !workers.some((item) => item.childThreadId === args.threadId && item.status === "completed")
      )
        throw new Error("Choose a completed worker from this project request.");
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
          auto: args.auto === true && workers.length === 1,
        },
        assertCurrent,
      );
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    }
    if (settle) {
      const child = projection.subagents.find(
        (item) =>
          item.childThreadId === args.threadId &&
          item.origin === "app_owned" &&
          terminalRunStatuses.has(item.status),
      );
      if (!["settle", "pin"].includes(String(args.action)) || !child)
        throw new Error("Choose a finished worker thread delegated by this project bot.");
      if (args.action === "settle") {
        const bot = this.chat.personaCollaboration.owner(
          claims as Record<string, unknown>,
          projection,
        );
        const origin = projectBotOriginRun(projection, bot.run.id);
        if (
          !origin ||
          !bot.sourceWorkId ||
          continuationGate(this.chat.store, bot.sourceWorkId) ||
          !projectBotRuns(projection, origin.id).some((run) => run.id === child.runId)
        )
          throw new Error("Settle only a worker from the active, unstopped project assignment.");
        const threadId = child.childThreadId!;
        const current = await this.chat.rpc.request("orchestration.getThreadProjection", {
          threadId,
        });
        if (
          current.thread.id !== threadId ||
          current.thread.projectId !== projection.thread.projectId ||
          current.thread.lineage.parentThreadId !== projection.thread.id
        )
          throw new Error("The live thread is outside this project assignment.");
        const team = teamSummary(this.chat.store, this.chat.requireSession().environmentId, current.thread.worktreePath);
        if (team?.owner === threadId && !team.completed)
          throw new Error("Keep the integration owner open until its shared checkout has a completed local review.");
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
      if (!(await this.tools(claims)).some((tool) => tool.name === name))
        throw new Error("This provider session does not advertise thread settlement.");
      assertCurrent();
      return this.client(claims).rpc("tools/call", {
        name,
        arguments: { action: args.action, threadId: child.childThreadId },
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
            .update(JSON.stringify([environmentId, projection.thread.id, activeRun.id, parentId, args.message]))
            .digest("hex").slice(0, 40),
          assertCurrent: assertReport,
        };
    }
    const operation = await this.operation(claims, name);
    if (!operation) throw new Error("This child session does not advertise that native tool.");
    if (operation === "t3_project_create") return this.registerProject(claims, args, assertCurrent);
    if (!browserOperation(operation) && operation !== BROWSER_ACT) {
      const isProjectBot = projection.thread.id.startsWith("tot-project-bot:") && isRecord(claims);
      const delegate = isProjectBot && name === "delegate_task";
      const followup = isProjectBot && name === "t3_thread_send";
      const bot =
        (delegate || followup) && isRecord(claims)
          ? this.chat.personaCollaboration.owner(claims, projection)
          : null;
      const afterCurrent = followup && args.afterCurrent === true;
      if (followup) {
        if (args.resumeRunId !== undefined)
          throw new Error("Use tot_worker_control with the user's exact resume instruction.");
        const worker = await this.chat.rpc.request("orchestration.getThreadProjection", {
          threadId: String(args.threadId),
        });
        const { thread, runs } = worker;
        if (thread.id === args.threadId && thread.id.startsWith("tot-project-bot:"))
          throw new Error("This target is a project bot. t3_thread_send steers your own workers. Handle requests about your project here. An example from another project does not change the assignment.");
        if (
          thread.id !== args.threadId ||
          thread.projectId !== projection.thread.projectId ||
          thread.lineage.parentThreadId !== projection.thread.id ||
          thread.lineage.relationshipToParent !== "subagent" ||
          thread.archivedAt ||
          thread.deletedAt ||
          thread.settledAt ||
          thread.settledOverride === "settled"
        )
          throw new Error(
            "This worker is settled or unavailable. Use a fresh thread for new work.",
          );
        const latest = runs.findLast((run) => run.status !== "queued");
        const stop = latest && this.chat.store.get(`stopped-run:${latest.id}`);
        if (typeof stop === "object" && stop?.stopMode === "pause")
          throw new Error("The worker is paused. Use tot_worker_control to resume it when the user asks.");
        if (stop || this.chat.store.get(`closed-worker:${this.chat.requireSession().environmentId}:${thread.id}`))
          throw new Error("This worker is stopped or unavailable.");
        if (hasPendingPublicationReview(worker, latest?.id))
          throw new Error("The worker has a pending decision.");
        const queued = runs.filter((run) => run.status === "queued");
        if (queued.some((run) => run.queueHeld) || (queued.length && (!latest || terminalRunStatuses.has(latest.status))))
          throw new Error("The worker has held or queued work. No follow-up was sent.");
        if (afterCurrent) {
          const { store } = this.chat;
          const env = this.chat.requireSession().environmentId;
          const binding = actingFor(store, { environmentId: env, threadId: thread.id });
          const request = bot?.sourceWorkId;
          const board = teamSummary(store, env, thread.worktreePath);
          const local = store.get<LocalWorker>(localWorkerKey(env, thread.id));
          const sameLocalWorker = local?.parent === projection.thread.id && local.projectId === thread.projectId;
          if (!request || !thread.projectId || !binding || binding.stopped ||
              binding.projectId !== thread.projectId ||
              continuationGate(store, binding.originId) ||
              ownerRequestId(store, request) !== ownerRequestId(store, binding.originId) ||
              (!sameLocalWorker && (typeof thread.worktreePath !== "string" ||
              !isManagedTeamRoot(managedWorkspaceRoot(this.chat.rpc.runtime().secretFile, thread.projectId), thread.worktreePath))) ||
              (board?.completed && !canContinueReview(store, board)))
            throw new Error("This worker cannot queue work for the current request. Check the deliverable in the project roster. For a new assignment, use delegate_task with the requested model and effort. Only steer this worker immediately if the user is correcting its own unfinished task.");
        }
      }
      let isolation = args.isolation;
      const writing = delegate && !["research", "review"].includes(String(args.role));
      let workspace: string | undefined;
      let projectRoot: string | undefined;
      if (delegate && args.predecessorTaskId !== undefined && (isolation === undefined || isolation === "shared"))
        isolation = "worktree";
      if (writing && (isolation === undefined || isolation === "shared")) {
        const project = (await this.chat.rpc.projectSnapshot()).find(
          (candidate) => candidate.id === projection.thread.projectId,
        );
        if (!project) throw new Error("The project bot's workspace is unavailable.");
        projectRoot = project.workspaceRoot;
        workspace = resolve(projection.thread.worktreePath ?? projectRoot);
        isolation ??= project.id.startsWith("tot-group:") ? "worktree" : "shared";
      }
      const localWorker = writing && isolation === "shared" && workspace && projectRoot &&
        workspace === resolve(projectRoot) && projection.thread.runtimeMode === "full-access" &&
        (args.runtimeMode === undefined || args.runtimeMode === "inherit" || args.runtimeMode === "full-access") &&
        (args.interactionMode ?? projection.thread.interactionMode) !== "plan" &&
        bot?.sourceWorkId && projection.thread.projectId && activeRun
        ? { environmentId: this.chat.requireSession().environmentId, projectId: projection.thread.projectId,
            root: projectRoot, threadId: projection.thread.id, runId: activeRun.id }
        : null;
      let managedKey: string | undefined;
      if (writing && isolation === "managed" && bot?.sourceWorkId &&
          projection.thread.projectId && args.predecessorTaskId === undefined) {
        const { store } = this.chat;
        const env = this.chat.requireSession().environmentId;
        const request = ownerRequestId(store, bot.sourceWorkId);
        const projectId = projection.thread.projectId;
        const parallel = args.parallel === true;
        if (parallel && (typeof args.clientRequestId !== "string" || !args.clientRequestId.trim()))
          throw new Error("Provide a stable clientRequestId for the independent assignment.");
        const scope = [env, projectId, projection.thread.id, request];
        if (parallel) scope.push(String(args.clientRequestId));
        managedKey = "foundry-owner-start:" + createHash("sha256")
          .update(JSON.stringify(scope)).digest("hex");
        const teams = projectTeams(store, env, projectId, projection.thread.id)
          .filter((team) => team.initialSnapshot && ownerRequestId(store, team.originId) === request)
          .filter((team) => {
            const lane = store.get<string>(`foundry-parallel-owner:${env}:${team.owner}`);
            return parallel ? lane === managedKey : !lane;
          });
        const available = (team: typeof teams[number]) =>
          !store.get(`stop:${team.originId}`) && !continuationGate(store, team.originId);
        const open = teams.filter((team) => !team.completed && available(team));
        const existing = open.length ? open : teams.filter((team) => available(team) && canContinueReview(store, team));
        if (existing.length > 1)
          throw new Error("This request already has multiple workspaces. Continue its existing owner instead of creating another workspace.");
        const team = existing[0];
        const task = team && projection.subagents.find((task) =>
          task.childThreadId === team.owner && task.origin === "app_owned" &&
          ["pending", "running", "waiting", "completed"].includes(task.status));
        const saved = store.get<{ taskId: string; childThreadId: string }>(managedKey);
        const candidate = team
          ? { taskId: task?.id, childThreadId: team.owner }
          : saved && !teams.some((board) => board.owner === saved.childThreadId && board.completed)
            ? saved : null;
        if (candidate) {
          const current = await this.chat.rpc.request("orchestration.getThreadProjection", { threadId: candidate.childThreadId });
          const thread = current.thread;
          const run = current.runs.findLast((run) => run.status !== "queued");
          const root = managedWorkspaceRoot(this.chat.rpc.runtime().secretFile, projectId);
          assertCurrent();
          if (thread.id === candidate.childThreadId && thread.projectId === projectId &&
              thread.lineage.parentThreadId === projection.thread.id &&
              thread.lineage.relationshipToParent === "subagent" &&
              typeof thread.worktreePath === "string" && isManagedTeamRoot(root, thread.worktreePath) &&
              (!team || thread.worktreePath === team.checkout) &&
              !thread.archivedAt && !thread.deletedAt && !thread.settledAt &&
              thread.settledOverride !== "settled" && !(run && store.get(`stopped-run:${run.id}`)) &&
              !store.get(`closed-worker:${env}:${thread.id}`))
            return this.existingManagedOwner(candidate, team && projectTeamTitle(team), !!team?.completed);
          throw new Error("The existing workspace owner is unavailable. Recover that work before starting another workspace for this request.");
        }
      }
      assertCurrent();
      workerReport?.assertCurrent();
      const workflow = (delegate || followup) && bot?.sourceWorkId
        ? workerHapmodeGuidance(requestWorkflow(this.chat.store, bot.sourceWorkId))
        : null;
      const { timeoutMs: _wait, afterCurrent: _afterCurrent, parallel: _parallel, ...asyncArgs } = args;
      const memory = delegate && typeof args.task === "string"
        ? workerMemoryBrief(this.chat.store, projection.thread.projectId, args.task) : "";
      const savedModel = delegate && args.target === undefined && args.predecessorTaskId === undefined
        ? savedProjectModel(this.chat.store, this.chat.composerCatalog()?.providers.filter(provider => provider.canRunChildTask) ?? [], projection.thread.projectId)
        : null;
      const forwarded =
        delegate && typeof args.task === "string"
          ? {
              ...asyncArgs,
              ...(savedModel ? { target: { providerInstanceId: savedModel.instanceId, model: savedModel.model, options: savedModel.options } } : {}),
              mode: "async",
              ...(isolation !== undefined ? { isolation } : {}),
              task: `${args.task.trim()}\n\n${isolation === "managed" ? "Use tot_shared_work in this one Tot-managed workspace. Open it once. For a focused change, reserve the paths with assign and self:true, then write, hand off and integrate without a child worker. Delegate exact paths only for independent work that can proceed in parallel. Open the local project by default. Use source remote-default only for an explicitly requested remote base, sourceCommit for a requested Git revision, paths to narrow the import, or fork a sibling snapshot. Assign contributors and use discuss for peer questions. Contributors edit proposals. Review before integration, materialize the combined snapshot for checks and report its ID. Git export is a separate decision." : "Work directly in the assigned local project folder with your inherited tools. Install dependencies yourself using the project’s package manager, read its instructions and assets, edit files, run the app and test the result. Coordinate overlapping edits with peers. Use tot_foundry_checkpoint to save local progress. Commit or publish only when requested."} ${projection.thread.projectId?.startsWith("tot-group:") ? "Each member is a separate repository under your assigned folder. Check its instructions, changes, branch and commit individually. " : ""}If the checkout or source differs from the brief, tell the project bot before writing. ${isolation === "managed" ? "For host dependency setup, use the stable folder from update-preview. Send its exact folder, snapshot and command with tot_shared_work action message-project. Queued means the project bot will return its result asynchronously." : `Ask it about real blockers or decisions via t3_thread_send to ${projection.thread.id}.`} Your final reply is delivered automatically. Include the outcome, focused checks, exact checkout and branch or commit, and unresolved work. The bot owns integration. Do not treat a handoff as permission to merge, publish or deploy.${workflow ? `\n\n${workflow}` : ""}\n\n${workerUiGuidance}${memory ? `\n\n${memory}` : ""}`,
            }
          : workerReport
            ? { ...args, clientRequestId: args.clientRequestId ?? workerReport.clientRequestId }
            : name === "t3_thread_send"
              ? {
                  ...(followup ? asyncArgs : args),
                  mode: afterCurrent ? "queue" : "steer_or_start",
                  ...(afterCurrent && bot?.sourceWorkId && !args.clientRequestId && typeof args.message === "string"
                    ? { clientRequestId: createHash("sha256")
                        .update(JSON.stringify([bot.sourceWorkId, args.threadId, args.message])).digest("hex").slice(0, 40) }
                    : {}),
                  ...(followup && workflow && typeof args.message === "string"
                    ? { message: `${args.message}\n\n${workflow}` }
                    : {}),
                }
              : args;
      const start = () =>
        this.client(claims).rpc(
          "tools/call",
          { name: operation, arguments: forwarded },
          nativeTimeout(forwarded, operation),
        );
      const launch = async () => {
        if (localWorker) {
          await checkpointLocalWork(this.chat.store, localWorker, "start");
          assertCurrent();
        } else if (writing && isolation === "shared" && workspace && projectRoot && workspace !== resolve(projectRoot)) {
          return this.startSharedProjectWorker(projection, workspace, projectRoot, assertCurrent, start);
        }
        return start();
      };
      const previous = managedKey && this.managedProjectStarts.get(managedKey);
      if (previous) {
        const result = await previous;
        const receipt = this.managedOwnerReceipt(result);
        assertCurrent();
        if (receipt) return this.existingManagedOwner(receipt);
        throw new Error("The existing workspace launch is unconfirmed. Retry that launch before starting another.");
      }
      if (managedKey) this.managedProjectStarts.set(managedKey, launch());
      try {
        const result = await (managedKey ? this.managedProjectStarts.get(managedKey)! : launch());
        const managedReceipt = managedKey && this.managedOwnerReceipt(result);
        if (managedKey && managedReceipt) {
          const key = managedKey;
          const env = this.chat.requireSession().environmentId;
          this.chat.store.transaction(() => {
            this.chat.store.set(key, managedReceipt);
            if (args.parallel === true)
              this.chat.store.set(`foundry-parallel-owner:${env}:${managedReceipt.childThreadId}`, key);
          });
        }
        let receipt = result.structuredContent;
        if (followup && !result.isError && receipt === undefined) {
          const text = result.content?.find((item) => item.type === "text")?.text;
          if (text) {
            try { receipt = JSON.parse(text); } catch {}
          }
        }
        if (followup && !result.isError &&
            (!isRecord(receipt) || receipt.threadId !== args.threadId ||
              typeof receipt.runId !== "string" || !receipt.runId ||
              typeof receipt.messageId !== "string" || !receipt.messageId ||
              typeof receipt.status !== "string" || !receipt.status ||
              !["started", "steered", "queued", "restarted"].some((delivery) => receipt.delivery === delivery)))
          throw new Error("Native worker send acceptance is unconfirmed. Read the exact worker before retrying.");
        if (localWorker && !result.isError && isRecord(receipt) &&
            typeof receipt.childThreadId === "string" && typeof receipt.taskId === "string") {
          this.chat.store.set(localWorkerKey(localWorker.environmentId, receipt.childThreadId), {
            projectId: localWorker.projectId, root: localWorker.root, parent: projection.thread.id, taskId: receipt.taskId,
          });
        }
        if (bot && !result.isError && isRecord(receipt)) {
          const value = receipt;
          const threadId = delegate ? value.childThreadId : args.threadId;
          const environmentId = this.chat.requireSession().environmentId;
          if (
            bot.sourceWorkId &&
            typeof threadId === "string" &&
            (delegate ? typeof value.taskId === "string" : typeof value.runId === "string")
          )
            bindActingFor(this.chat.store, {
              originId: bot.sourceWorkId,
              route: "child",
              environmentId,
              threadId,
              ...(followup ? { runId: String(value.runId) } : {}),
              ...(typeof value.taskId === "string" ? { taskId: value.taskId } : {}),
              projectId: projection.thread.projectId,
              dispatch: `project-bot-delegate:${delegate ? value.taskId : value.runId}`,
            });
        }
        return followup && !result.isError ? { ...result, structuredContent: receipt } : result;
      } finally {
        if (managedKey) this.managedProjectStarts.delete(managedKey);
      }
    }
    const retained =
      typeof args.tabId === "string"
        ? this.browsers?.workerTabClient?.(projection.thread.id, args.tabId)
        : undefined;
    const threadId = projection.thread.id;
    const hostTab =
      typeof args.tabId === "string" &&
      this.browsers?.ownsCreatedTab?.(null, threadId, args.tabId, threadId);
    const assertBrowserCurrent = () => {
      assertCurrent();
      if (!projectBot || operation !== BROWSER_SCREENSHOT || !activeRun) return;
      const binding = projectBotBinding(
        this.chat.store,
        this.chat.requireSession().environmentId,
        projection,
        activeRun.id,
      );
      if (!binding || binding.stopped) throw new Error("The project request is no longer active.");
    };
    return this.callBrowser(
      retained
        ? { binding: "device", clientId: retained }
        : hostTab
          ? { binding: "host", clientId: null }
          : this.childBrowserRoute(projection, claims),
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

  private managedOwnerReceipt(result: McpResult) {
    const value = result.structuredContent;
    return !result.isError && isRecord(value) &&
      typeof value.childThreadId === "string" && typeof value.taskId === "string"
      ? { taskId: value.taskId, childThreadId: value.childThreadId } : null;
  }

  private existingManagedOwner(owner: { taskId?: string; childThreadId: string }, title?: string, reviewed = false) {
    const value = {
      ...owner, status: "existing-workspace", started: false, ...(title ? { title } : {}),
      next: "Send the additional work to this owner with t3_thread_send (afterCurrent:true if it should wait for this turn). No new worker or workspace was started." +
        (reviewed ? " The owner can continue its unpublished review with tot_shared_work action continue, using its exact revision and snapshot." : ""),
    };
    return { structuredContent: value, content: [{ type: "text" as const, text: JSON.stringify(value) }] };
  }

  private sharedProjectStarts = new Set<string>();
  private async startSharedProjectWorker<T>(
    projection: ChatProjection,
    workspace: string,
    projectRoot: string,
    assertCurrent: () => void,
    start: () => Promise<T>,
  ) {
    const busy = () =>
      new Error(
        "This checkout already has active work. Follow up with its existing worker, sequence the edits, or use an explicitly verified committed base in a separate worktree.",
      );
    const checkout = await realpath(workspace).catch(() => workspace);
    const team = teamSummary(this.chat.store, this.chat.requireSession().environmentId, checkout);
    if (team && !team.completed) throw new Error(`The shared checkout belongs to integration owner ${team.owner}.`);
    if (this.sharedProjectStarts.has(checkout)) throw busy();
    this.sharedProjectStarts.add(checkout);
    try {
      const shell = await this.chat.rpc.shellSnapshot();
      if (
        shell.threads.some(
          (thread) =>
            thread.id !== projection.thread.id &&
            thread.projectId === projection.thread.projectId &&
            resolve(thread.worktreePath ?? projectRoot) === workspace &&
            (thread.activeRunId ||
              thread.pendingRuntimeRequest ||
              ["preparing", "starting", "running", "waiting", "queued"].includes(
                thread.activityRunStatus ?? thread.status,
              )),
        )
      )
        throw busy();
      assertCurrent();
      return await start();
    } finally {
      this.sharedProjectStarts.delete(checkout);
    }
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

    const teams = projectTeams(this.chat.store, environment, projection.thread.projectId, projection.thread.id);
    if (args.owner !== undefined || args.before !== undefined) {
      const team = teams.find(team => team.owner === args.owner);
      if (!team) throw new Error("Choose a workspace owner from this project's team list.");
      const value = workspaceDiscussion(this.chat.store, environment, team.checkout, args.before);
      return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
    }
    const value = { workers: projectWorkerAssignments(projection, threads), teams, activity };
    return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
  }

  /** Resolve native subagents through the exact project run that delegated each child. */
  private async projectBrowserOrigin(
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
      const binding = actingFor(store, {
        environmentId,
        threadId: thread.id,
        runId: acceptedRunId,
      });
      if (binding) return binding;
      const delegated = actingFor(store, { environmentId, threadId: thread.id });
      if (delegated?.route === "child" && delegated.projectId === projectId) return delegated;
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
        (item) => item.childThreadId === thread.id && item.origin === "app_owned",
      );
      if (!child?.runId) return null;
      if (store.get(`stopped-run:${child.runId}`))
        throw new Error("The parent assignment stopped. No other computer was used.");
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
    const routes = new Map<string, BrowserRoute>();
    const sources: { workId: string; sourceId: string; route: BrowserRoute }[] = [];
    // The exact run's accepted dispatch names its request. A follow-up from another computer to
    // an existing worker therefore uses that follow-up's device, not an ambiguous thread history.
    const bound =
      runId && environmentId
        ? await this.projectBrowserOrigin(projection, environmentId, runId)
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
    const { browserComputer = "request", ...input } = args;
    if (browserComputer !== "request" && browserComputer !== "workerHost")
      throw new Error("Choose the requesting computer or the project worker host.");
    const retained =
      browserComputer === "request" && sources.length
        ? this.browsers?.workerTabClient?.(
            projection.thread.id,
            typeof input.tabId === "string" ? input.tabId : undefined,
          )
        : undefined;
    if (!sources.length || (!retained && browserComputer === "request" && routes.size !== 1))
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
    const operation = await this.operation(claims, name);
    if (!operation || (!browserOperation(operation) && operation !== BROWSER_ACT))
      throw new Error("This is not an available Tot browser operation.");
    await verify();
    current();
    return this.callBrowser(
      browserComputer === "workerHost"
        ? { binding: "host", clientId: null }
        : retained
          ? { binding: "device", clientId: retained }
          : [...routes.values()][0]!,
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
    if (operation === BROWSER_ACT) {
      if (!this.browsers) throw new Error("Tot's browser router is unavailable on this host.");
      const plan = prepareBrowserAction(tools, args, visualByDefault);
      return runBrowserAction(
        plan,
        () => this.browsers!.pin(clientId, projection.thread.id, plan.tabId, undefined, assertCurrent),
        assertCurrent,
        (tool, input) => invoke(tool, input).then(totBrowserResult),
      );
    }
    assertCurrent();
    if (!browserOperation(operation)) return invoke(operation, args);
    const browsers = this.browsers;
    if (!browsers) throw new Error("Tot's browser router is unavailable on this host.");
    const scopeId = JSON.stringify(
      projection.runs
        .filter((run) =>
          ["preparing", "queued", "starting", "running", "waiting"].includes(run.status),
        )
        .map((run) => run.id)
        .sort(),
    );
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
    const workerProject =
      thread.id.startsWith("tot-project-bot:") ||
      (thread.lineage.relationshipToParent === "subagent" &&
        thread.lineage.parentThreadId?.startsWith("tot-project-bot:"))
        ? thread.projectId
        : undefined;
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
              route.binding === "device" || workerProject ? { scopeId, assertCurrent, workerProject } : undefined,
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
      (kind !== "password" && kind !== "code") || !selector(secretSelector) ||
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
    if (name === "delegate_task" && typeof forwarded.task === "string")
      forwarded.task += `\n\n${privateWorkflowGuidance(requestWorkflow(this.chat.store, binding.workId))}\n\n${DELEGATED_HANDOFF}`;
    if (name === "t3_thread_send" && typeof forwarded.message === "string") {
      forwarded.mode = "steer_or_start";
      forwarded.message += `\n\n${privateWorkflowGuidance(requestWorkflow(this.chat.store, binding.workId))}`;
    }
    const freshCatalog = name === CATALOG_TOOL && this.catalogs.takeFresh(forwarded);
    const sourceWorkId = binding.sourceWorkId ?? binding.workId;
    const usesBrowser = operation === BROWSER_ACT || browserOperation(operation);
    if (usesBrowser) await this.awaitRequestLink(sourceWorkId, assertCurrent);
    const route = this.browserRoute(sourceWorkId, binding.workId);
    const browserId = usesBrowser ? this.browserClient(route) : null;
    const sessionThread = this.chat.requireSession().threadId;
    this.chat.store.set(`desktop-browser-thread:${sessionThread}`, route);
    const invoke = (tool: string, input: Record<string, unknown>) =>
      this.client(claims).rpc("tools/call", { name: tool, arguments: input }, nativeTimeout(input, tool));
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
    // Changing task focus keeps explicit access to tabs this turn opened. Opens may also match the
    // original request's site. Other implicit picks stay task-local.
    const tabOwner = (tabId: unknown) =>
      sourceWorkId !== binding.workId &&
      typeof tabId === "string" &&
      this.browsers!.ownsCreatedTab(browserId, sessionThread, tabId, sourceWorkId)
        ? sourceWorkId
        : binding.workId;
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
    if (operation === BROWSER_ACT) {
      if (!this.browsers) throw new Error("Tot's browser router is unavailable on this host.");
      const plan = prepareBrowserAction(await this.tools(claims), forwarded);
      try {
        const acted = await runBrowserAction(
          plan,
          () => this.browsers!.pin(browserId, sessionThread, plan.tabId, tabOwner(plan.tabId), assertCurrent),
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
    const scopeId = JSON.stringify([binding.workId, binding.coordinatorRunId]);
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
              route.binding === "device" ? { scopeId, assertCurrent } : undefined,
              sourceWorkId,
            )
          : await this.browsers!.callHost(
              sessionThread,
              tool,
              input,
              invoke,
              tabOwner(input.tabId),
              sourceWorkId,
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
        this.chat.store.set(`desktop-browser-thread:${value.childThreadId}`, route);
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
