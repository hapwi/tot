import { closeOfficeSessions } from "./office-tool.ts";
import { OfficeSessions, editableOffice, officePolicy } from "./office-files.ts";
import { retryWorkerLinks } from "./task-pull-requests.ts";
import { pruneChatTemporaryCache } from "./chat/temporary-cache.ts";
import { readFile } from "node:fs/promises";
import { totFactProof } from "./worker-facts.ts";
import { changeMemory, memoryPage } from "./memory-settings.ts";
import { associateRequest, ownerRequestId } from "./request-owner.ts";
import { DeploymentCatchup } from "./deployment-catchup.ts";
import { deliverDeploymentNotice } from "./chat/deployment-notices.ts";
import { authorizeProjectRecovery } from "./chat/project-limit-recovery.ts";
import { sleeperAvatars } from "./sleeper-avatars.ts";
import {
  collectLimitAccounts,
  phoneLimitSnapshot,
  resetCreditKey,
  limitsSnapshot,
} from "./shared/usage-limits.ts";
import { stashFile } from "./chat/stash-files.ts";
import { WorkbenchSimulator } from "./chat/workbench-simulator.ts";
import { sidebarUsageReader } from "./chat/sidebar-usage.ts";
import { readUsageConfig } from "./chat/usage.ts";
import { usageLimits } from "./shared/usage.ts";
import { keepIdleConnections } from "./http-keepalive.ts";
import { THEME_CSS_MAX } from "./shared/theme-css.ts";
import { uiThemeCss, uiThemeCommand } from "./ui-theme.ts";
import { taskEventSettings, configureTaskEvents } from "./task-events.ts";
import { routineRelayWake } from "./routine-relay-wake.ts";
import { admitAuthenticatedRoutineWebhook, githubRoutineSecretKey, rotateGitHubRoutineWebhook, rotateRoutineWebhook } from "./routine-events.ts";
import { readGitHubRoutineEvent } from "./github-routine-ingress.ts";
import { clearTaskHistory } from "./task-history.ts";
import { workSummary } from "./work-summary.ts";
import { inFlightSnapshot, manageInFlight, unfinishedWork } from "./in-flight-work.ts";
import { taskInList } from "./shared/task-presentation.ts";
import { taskReviewEvidence } from "./task-review.ts";
import { retireUnsentControls } from "./control-retirement.ts";
import type { ChatMessage } from "./chat/contracts.ts";
import { PrivateThreadSettlement } from "./chat/thread-settlement.ts";
import { MergedWorktreeCleanup } from "./merged-worktree-cleanup.ts";
import { DesktopBrowsers } from "./desktop-browser.ts";
import { supervisorDirectory } from "./host-service.ts";
import { watchServiceLease } from "./service-lease.ts";
import { VOICE_PROTOCOL, VOICE_SOCKET_PATH, VoiceSocketRegistry } from "./voice/socket-registry.ts";
import { VoiceKey } from "./voice/voice-key.ts";
import { voiceModelSelection, VoiceSettings, type VoiceCallConfig } from "./voice/settings.ts";
import { sameVoiceCallBinding, VoiceCallThreads, type VoiceDeviceGrant } from "./voice/call-thread.ts";
import { everydayWorkflows } from "./shared/everyday-workflows.ts";
import { AppConnections } from "./app-connections.ts";
import {
  appSessions,
  appConnectionGateway,
  oauthCallbackPage,
} from "./chat/app-connection-gateway.ts";
import { HostAppUpdates } from "./host-app-update.ts";
import { readHostUpdateDecision } from "./chat/update-decision.ts";
import { stableHostMigrationBlocker } from "./host-update-compatibility.ts";
import { hostUpdateNotice } from "./shared/host-update.ts";
import { updateHoldFile } from "./chat/update-hold.ts";
import { hostUpdatePolicy } from "./host-update-policy.ts";
import { hostIdentityView, hostUpdateBoundaryView } from "./host-update-boundary.ts";
import { PrivateNetwork } from "./private-network.ts";
import { BuiltinTailnet, tailnetHostname } from "./builtin-tailnet.ts";
import { streamUserMessages, writeEvent } from "./event-stream.ts";
import { ThreadUpdates } from "./chat/thread-updates.ts";
import { boundedRecentHistory } from "./chat/thread-history-delta.ts";
import { T3ChatClient } from "./chat/t3-client.ts";
import {
  strings,
  toolInput,
  bindingInput,
  routeInput,
  selectionInput,
  answerInput,
  messageInput,
  objectInput,
  optionalBoolean,
} from "./http-input.ts";
import { workerModelPreference } from "./chat/requested-provider.ts";
import { errorMessage, isRecord, objectJson } from "./shared/json.ts";
import type { CoordinatorBinding } from "./provider/coordinator-base.ts";
import type { ThreadFrame } from "./shared/live-thread.ts";
import { ProviderCoordinator } from "./provider/coordinator.ts";
import { WorkerStream } from "./provider/worker-stream.ts";
import { OrderedFollowThrough } from "./ordered-work.ts";
import { ProviderHandoff } from "./provider/handoff.ts";
import { contextReport, contextUsage } from "./chat/context-usage.ts";
import { T3ChatCoordinator } from "./chat/coordinator.ts";
import { Coordinators } from "./chat/coordinators.ts";
import { TotChatRuntime } from "./chat/runtime.ts";
import { TotChatHandoff } from "./chat/handoff.ts";
import { validBotName, botName } from "./bot-name.ts";
import { projectRequests, threadSender } from "./chat/thread-sender.ts";
import { deliveredAssignmentSource } from "./chat/project-bot-assignments.ts";
import { projectWorkers } from "./live-activities.ts";
import { PushNotifications } from "./push.ts";
import { Connections } from "./connections.ts";
import { syncDefaultBranch } from "./default-branch-sync.ts";
import { TotProjects, settingsProjects, assertExternalProjectIdle } from "./projects.ts";
import { editProjectContext, projectContext } from "./project-context.ts";
import { readRegisteredProjectPullRequests } from "./chat/project-pull-requests.ts";
import { CursorReviews, ORIGIN_HOST } from "./cursor-reviews.ts";
import { ReviewQueue, type Detail as ReviewDetail } from "./review-queue.ts";
import { validateSelection, holdsDispatch } from "./runtime-transition.ts";
import { sourceIdentity } from "./source-identity.ts";
import { DesktopReleases, newerVersion, latestGitHubProjectRelease } from "./desktop-releases.ts";
import { workerActivityText } from "../backend/packages/shared/src/workerActivityText.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { brotliCompress, constants as zlib } from "node:zlib";
import { promisify } from "node:util";
import { readFileSync, existsSync, createReadStream, statSync } from "node:fs";
import { join, extname, resolve, sep } from "node:path";
import { homedir, hostname } from "node:os";
import { fileURLToPath } from "node:url";
import {
  workbenchCapabilities,
  changedProjects,
  projectFiles,
  workspace as officeWorkspace,
  chatHtml,
  projectFile,
  projectContent,
  projectChanges,
  projectTargets,
  projectServers,
  projectChangelogs,
} from "./workbench.ts";
import { readResultPreview } from "./chat/result-previews.ts";
import { StateProjector, StateFeed, pageLimit, nativeStateView } from "./state-feed.ts";
import { GitHubPullRequests, type PullRequestDetail as GitHubDetail } from "./github-pull-requests.ts";
import { projectBrief } from "./project-brief.ts";
import { sendResponse } from "./http-response.ts";
import { PreviewRequests } from "./preview-requests.ts";
import { WorkArea } from "./work-area.ts";
import { coordinatorSource } from "./coordinator-source.ts";
import { goalCorrection, ensureGoal, goalView, updateGoal } from "./goal-progress.ts";
import { pinnedProjects, rememberProjectActivity, savedProjectActivity, setProjectPinned, sortProjectChannels } from "./project-recency.ts";
import { ChatIntakeOrder } from "./chat/intake-order.ts";
import { Store } from "./store.ts";
import { Pairing, forwardedRequest, PAIRING_SCOPES, remotePairingRequired } from "./pairing.ts";
import { PromptStash, MAX_PROMPT_STASH_BODY_BYTES } from "./prompt-stash.ts";
import { registerWorkerReference } from "./work-references.ts";
import { ProjectRouter, projectOwner } from "./project-routing.ts";
import { recordRelease } from "./releases.ts";
import { ShipmentSettlement } from "./shipment-settlement.ts";
import { ShipmentCleanup } from "./shipment-cleanup.ts";
import { TaskLifecycle, taskRows } from "./task-lifecycle.ts";
import { recordReleaseCoverage } from "./release-coverage.ts";
import { localExecutables, T3Error, TotProjectBackendUnavailable } from "./t3.ts";
import { Engine, terminal } from "./engine.ts";
import { HapstackUpdates, HAPSTACK_CHECK_MS } from "./hapstack-updates.ts";
import { timeHandoffRpc } from "./handoff-timing.ts";
import { allAgents, currentAgents, type AgentInventory } from "./agents.ts";
import { PendingInputConnections, readPendingInputCollection } from "./pending-input.ts";
import type { PendingInputRecord } from "./shared/pending-input.ts";
import { RoutineScheduler, routineWebhookKind, type RoutineProjectTarget, type WebhookDelivery } from "./routines.ts";
import { ActAs } from "./act-as.ts";
import { stopDelegatedRuns } from "./chat/delegated-stop.ts";
import { PersonaThreads } from "./chat/persona-threads.ts";
import { GroupRooms } from "./chat/group-rooms.ts";
import { isRetiredTotGroupThread } from "../backend/packages/shared/src/totGroupThread.ts";
import { Processes } from "./processes.ts";
import { claudeResetRunner } from "./chat/claude-reset.ts";
import { RoutineChatRunner } from "./chat/routines.ts";
import { sharedRead } from "./shared-read.ts";
import { readThreadWindow, type ThreadWindowOptions } from "./thread-window.ts";
import { asyncAnswerRequestId, questionAnswerPairs } from "./shared/question-answer.ts";
import { projectIcon } from "./project-icons.ts";
import { readMemory, exportPersonalMemory } from "./memory.ts";
import {
  correctFact,
  forgetFromSettings,
  forgetJournalEntry,
  listMemory,
  rememberFact,
  rememberedOwnerName,
  safeMemoryText,
} from "./personal-memory.ts";
import { syncPullRequests } from "./pull-requests.ts";
import { WorkerGateway } from "./worker-gateway.ts";
import { TaskCheckVerifier } from "./task-checks.ts";
import { WorkerTransport } from "./worker-transport.ts";
import { NativeWebClient, isNativeRequest } from "./chat/web-client.ts";
import { stopAgent, resumeAgent } from "./job-control.ts";
import { controlProjectWorker, dismissProjectWorker, projectWorkerQuestions } from "./chat/project-worker-control.ts";
import { DocumentPreviews, sendAttachmentDownload } from "./document-preview.ts";
import { isOfficeDocument, officeToPdf } from "./office-preview.ts";
import { uploadPhoto, photoBytes, discardPhoto, pendingPhotos, photoPreviewIds, nativePhotoPreview } from "./photos.ts";
import { MAX_PHOTO_BYTES } from "./photo-limits.ts";
import { ProviderMaintenance } from "./provider-maintenance.ts";
import { antigravitySetupStatus } from "./antigravity-setup.ts";
import { ProviderPlugins } from "./provider-plugins.ts";
import type { ExtensionRequest } from "./shared/provider-plugins.ts";
import { handleEnvironmentRequest, watchEnvironments } from "./environment-api.ts";
import { EnvironmentStreams } from "./environment-streams.ts";
import { TotHostLinks } from "./host-links.ts";
import { TotHostFleet } from "./host-fleet.ts";
import { serveHostWatch } from "./host-watch-stream.ts";
import { resolveThemePairSave } from "./shared/app-themes.ts";
import { resolveCompanionSave } from "./shared/companion.ts";
import {
  readMedia,
  rememberMedia,
  artifactDocument,
  prepareArtifactDocument,
  readPublishedArtifacts,
  persistArtifactMessages,
} from "./artifacts.ts";

process.umask(0o077);
const port = Number(process.env.TOT_PORT ?? 4317);
const origin = `http://127.0.0.1:${port}`;
const dataDir =
  process.env.TOT_DATA_DIR ??
  join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "tot");
const store = new Store(dataDir);
const savedNetwork = store.get("private-network");
let publicOrigin =
  process.env.TOT_PUBLIC_ORIGIN ?? (savedNetwork?.enabled ? savedNetwork.endpoint : origin);
const allowedOrigins = new Set([
  origin,
  `http://localhost:${port}`,
  publicOrigin,
  ...(process.env.TOT_ALLOWED_ORIGINS ?? "").split(",").filter(Boolean),
]);
const allowedHosts = new Set([...allowedOrigins].map((value) => new URL(value).host));
const privateNetwork = new PrivateNetwork(origin);
let networkBusy = false;
const promptStash = new PromptStash(store);
const pairing = new Pairing(store, { endpoint: publicOrigin, localOrigins: allowedOrigins });
if (savedNetwork?.enabled || remotePairingRequired(publicOrigin))
  pairing.requireRemoteDevices = true;
function setNetworkOrigin(next: string) {
  let previousHost: string;
  try {
    previousHost = new URL(publicOrigin).host;
    new URL(next);
  } catch (cause) {
    throw new Error("The private network origin is invalid.", { cause });
  }
  allowedOrigins.delete(publicOrigin);
  allowedHosts.delete(previousHost);
  publicOrigin = next;
  for (const value of [origin, `http://localhost:${port}`, publicOrigin]) {
    allowedOrigins.add(value);
    allowedHosts.add(new URL(value).host);
  }
  pairing.endpoint = publicOrigin;
  pairing.requireRemoteDevices = true;
}
const webhookRelays = routineRelayWake(process.env.TOT_WEBHOOK_RELAY_WAKE_FILE);
let tailnetReady = false;
const builtinTailnet = new BuiltinTailnet({
  dataDir,
  origin,
  onStatus(value) {
    const ready = value.state === "ready";
    if (ready && !tailnetReady) {
      webhookRelays.online();
      deploymentCatchup.online();
    }
    tailnetReady = ready;
    const saved = store.get("private-network");
    if (
      !process.env.TOT_PUBLIC_ORIGIN &&
      saved?.enabled &&
      saved.mode === "embedded" &&
      value.state === "ready" &&
      value.address
    ) {
      if (saved.endpoint !== value.address)
        store.set("private-network", { ...saved, endpoint: value.address });
      setNetworkOrigin(value.address);
    }
  },
});
function networkMode() {
  return (
    store.get("private-network")?.mode ??
    (savedNetwork || process.env.TOT_PUBLIC_ORIGIN ? "system" : "embedded")
  );
}
function builtinNetworkStatus() {
  const saved = store.get("private-network");
  return {
    ...builtinTailnet.status,
    mode: "embedded" as const,
    port: 443,
    hostname: saved?.hostname ?? tailnetHostname(pairing.instanceId),
    available: builtinTailnet.available,
    enabled: saved?.mode === "embedded" && saved.enabled,
    error: builtinTailnet.available
      ? builtinTailnet.status.error
      : "This installation does not include built-in Tailscale. Use this computer’s Tailscale or install a Tot package with private networking.",
  };
}

await pairing.control(dataDir);
const connections = new Connections(store, { ownedProjects: true });
const t3 = connections.worker;
const projectRouter = new ProjectRouter(store, t3);
const workArea = new WorkArea(store, t3, origin);
const githubPullRequests = new GitHubPullRequests(store);
const previewRequests = new PreviewRequests(workArea);
const coordinatorSourceForAction = (record: CoordinatorBinding) =>
  coordinatorSource(store, t3, record).verify();
const clients = new Set<ServerResponse>();
const chatUpdateClients = new Set<ServerResponse>();
/** Change-feed clients that also take Tot's live thread frames, so streamed text needs no refetch. */
const liveChatUpdateClients = new Set<ServerResponse>();
const sendChatUpdate = (update: "main" | "projects" | "threads" | "both" | "activity" | "pull-requests") => {
  for (const client of chatUpdateClients) writeEvent(client, `data: ${update}\n\n`);
};
const chatIntakeOrder = new ChatIntakeOrder();
const userMessageClients = new Set<ServerResponse>();
const nativeClients = new Set<ServerResponse>();
const terminalClients = new Map<ServerResponse, boolean>();
let stateFeed: StateFeed;
const notify = (topics?: string[]) => {
  if (topics) stateFeed?.invalidate(topics);
  else if (!stateFeed?.dirty.size)
    stateFeed?.invalidate(["messages", "work", "pendingInputs", "agents", "hapstack"]);
};
const hapstackUpdates = new HapstackUpdates(store, dataDir, notify);
const engine = new Engine(store, t3, notify, {
  memoryOrigin: origin,
  hapstackManager: hapstackUpdates,
  workArea,
});
const pendingInputs = new PendingInputConnections(
  store, connections, () => notify(["pendingInputs", "agents"]),
  (environmentId, threadId) => projectWorkerQuestions(chatProvider, environmentId, threadId),
);
const push = new PushNotifications(store, t3, pendingInputs, pairing);
const shipmentSettlement = new ShipmentSettlement(store, t3, notify);
const shipmentCleanup = new ShipmentCleanup(store, t3, notify);
const taskLifecycle = new TaskLifecycle(store, t3);
const nativeProvider = new ProviderCoordinator(store, t3, dataDir, origin, notify);
const chatProvider = new T3ChatCoordinator(store, t3, dataDir, origin, notify);
const readSidebarUsage = sidebarUsageReader(chatProvider);
const workbenchSimulator = new WorkbenchSimulator(chatProvider.rpc, () => chatProvider.session()?.threadId);
const hostLinks = new TotHostLinks(store, () => publicOrigin);
const hostFleet = new TotHostFleet(chatProvider);
chatProvider.hostLinks = hostLinks;
chatProvider.hostFleet = hostFleet;
const mergedWorktreeCleanup = new MergedWorktreeCleanup(store, chatProvider.rpc, () =>
  notify(["work", "agents"]),
);
const projects = new TotProjects(store, t3, chatProvider.rpc);
nativeProvider.projects = chatProvider.projects = projects;
const privateSettlement = new PrivateThreadSettlement(chatProvider);
const providerMaintenance = new ProviderMaintenance({
  store,
  rpc: chatProvider.rpc,
  hostName: hostname(),
  inUse: () =>
    [store.get("chat-selection")?.providerId, ...chatProvider.maintenanceProviders()].filter(
      (id): id is string => typeof id === "string",
    ),
  busy: () => {
    const session = chatProvider.session();
    return Boolean(
      session &&
      (session.activeInputId ||
        session.activeRunId ||
        session.state !== "idle" ||
        chatProvider.blockingPending().length ||
        chatProvider.maintenanceProviders(false).length),
    );
  },
  notify,
});
const providerPlugins = new ProviderPlugins({
  config: () => chatProvider.rpc.config(),
  busy: () => providerMaintenance.host.busy(),
  refreshSession: async (instanceId) => {
    const session = chatProvider.session();
    if (!session || session.selection.providerId !== instanceId)
      return {
        status: "unavailable",
        message:
          "This provider is not attached to Tot's current conversation. Select it in Providers, then continue the same conversation and retry.",
      };
    try {
      return await chatProvider.rpc.request(
        "provider.refreshPlugins",
        { threadId: session.threadId, instanceId },
        { mutation: true, timeoutMs: 25_000 },
      );
    } catch {
      return {
        status: "unavailable",
        message:
          "The running backend did not confirm a live tool refresh. It may need matching backend support. Complete setup in the provider, then retry here. No new chat or service access is confirmed.",
      };
    }
  },
});
chatProvider.appCatalog = async (query) => {
  const instanceId = store.get("chat-selection")?.providerId;
  const note =
    "Installed references are tool preferences, not proof of sign-in or account permissions. Recheck the selected profile and enabled native tools at use time; use Apps & connections to resolve missing integrations.";
  if (!instanceId)
    return {
      available: false,
      apps: [],
      note: "Select a provider in Providers before choosing apps.",
    };
  const view = await providerPlugins.list(instanceId);
  if (store.get("chat-selection")?.providerId !== instanceId)
    throw new Error(
      "The selected provider changed during app discovery. Retry for the current provider.",
    );
  const search = query.toLowerCase().trim();
  const matches = view.entries.filter(
    (entry) =>
      ["installed", "configured"].includes(entry.state) &&
      (!search ||
        `${entry.name ?? ""} ${entry.id} ${entry.description ?? ""}`
          .toLowerCase()
          .includes(search)),
  );
  return {
    available: true,
    instanceId,
    profileKey: view.profileKey,
    total: matches.length,
    apps: matches.slice(0, 24).map((entry) => ({
      reference: {
        instanceId,
        profileKey: view.profileKey,
        kind: entry.kind,
        id: entry.id,
        name: (entry.name || entry.id).slice(0, 160),
      },
      state: entry.state,
      ...(entry.runtimeCallable !== undefined ? { runtimeCallable: entry.runtimeCallable } : {}),
      ...(entry.description ? { description: entry.description.slice(0, 500) } : {}),
    })),
    note,
  };
};
// Warm installed entries only; marketplace discovery waits until Browse opens.
setTimeout(() => {
  for (const provider of store.get("chat-catalog")?.providers ?? [])
    if (provider.enabled && provider.installed)
      void providerPlugins.list(provider.instanceId).catch(() => {});
}, 15_000).unref();
// Deployment evidence belongs to the registered checkout on this host. Peers monitor their own projects.
const deploymentCatchup = new DeploymentCatchup(store, {
  owner: () => chatProvider.threadWatchHost.owner(),
  projects: () => {
    const runtime = store.get("chat-t3-runtime");
    const connection = t3.connection();
    const catalog = t3.catalog();
    if (!runtime || !catalog || connection?.owner !== "tot" || connection.environmentId !== runtime.environmentId) return null;
    return settingsProjects(catalog.projects, runtime).flatMap(p => p.workspaceRoot ? [{ id: p.id, title: p.title, workspaceRoot: p.workspaceRoot }] : []);
  },
  deliver: notice => deliverDeploymentNotice(chatProvider, notice),
});
const routineProjectTarget = (id: string): RoutineProjectTarget | null => {
  const runtime = store.get("chat-t3-runtime");
  const connection = t3.connection();
  if (
    !runtime ||
    connection?.owner !== "tot" ||
    connection.environmentId !== runtime.environmentId ||
    store.get("tot-native-project-dispatch")?.environmentId !== runtime.environmentId
  )
    return null;
  const project = settingsProjects(t3.catalog()?.projects ?? [], runtime).find(
    (item) => item.id === id,
  );
  return project?.workspaceRoot
    ? {
        projectId: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
        environmentId: runtime.environmentId,
        runtimeMode: chatProvider.session()?.selection.runtimeMode ?? "approval-required",
        interactionMode: "default",
      }
    : null;
};
const liveRoutineProjectTarget = async (id: string): Promise<RoutineProjectTarget> => {
  const target = routineProjectTarget(id);
  if (!target)
    throw new Error(
      "Choose a registered local Tot-owned project; external T3 projects and Tot's internal workspace are unavailable for project routines.",
    );
  const project = (await chatProvider.rpc.projectSnapshot()).find((item) => item.id === id);
  if (!project?.workspaceRoot || routineProjectTarget(id)?.environmentId !== target.environmentId)
    throw new Error(
      "The routine's local Tot-owned project is no longer registered or its environment changed.",
    );
  return { ...target, title: project.title, workspaceRoot: project.workspaceRoot };
};
const routines = new RoutineScheduler(
  store,
  new RoutineChatRunner(chatProvider, liveRoutineProjectTarget),
);
routines.resetRunner = claudeResetRunner(chatProvider);
routines.readResetLimits = async () => {
  const config = await readUsageConfig(chatProvider);
  return usageLimits(
    config.providers,
    config.usageLimitSources?.filter((source) => source && !source.error),
  );
};
routines.liveProjectTarget = liveRoutineProjectTarget;
nativeProvider.routines = routines;
chatProvider.routines = routines;
chatProvider.processes = new Processes(store, dataDir);
const actAs = new ActAs(dataDir, store);
const attentionScope = () => ({
  environment: store.get("chat-t3-runtime")?.environmentId,
  routes: actAs.projectBots().flatMap((bot) => {
    if (!bot.projectId) return [];
    const threadId = actAs.threadOf(bot.id);
    return [{
      projectId: bot.projectId, botId: bot.id,
      threadId: threadId && store.get<string>(`project-bot-thread:${threadId}`) === bot.id ? threadId : null,
    }];
  }),
});
nativeProvider.actAs = chatProvider.actAs = actAs;
// Each persona is its own thread; a /command message goes straight to it, not through Tot.
const personaThreads = new PersonaThreads(chatProvider, actAs);
const threadUpdateRpc = new T3ChatClient(store);
const threadUpdates = new ThreadUpdates(threadUpdateRpc);
let closing = false;
function syncMainView() {
  if (closing) return;
  threadUpdates.setMainView(liveChatUpdateClients.size && chatProvider.active()
    ? chatProvider.session()?.threadId ?? null : null);
}
const recentPage = sharedRead<Awaited<ReturnType<typeof readThreadWindow>> | false | null>();
chatProvider.projectWorkFeed = personaThreads.projectWork;
actAs.delivery = personaThreads;
// Group chats: the user, Tot, personas and project bots in one room.
const groupRooms = new GroupRooms({
  store,
  ownerName: () => rememberedOwnerName(store),
  onMention(room, message) {
    void push.event({
      id: `room-mention:${message.id}`, kind: "room-mention", title: room.name,
      environmentId: chatProvider.session()?.environmentId ?? "", threadId: room.id,
    }).catch(() => {});
  },
  totName: () => botName(store),
  members: () => [...actAs.list(), ...actAs.projectBots()].map(({ id, name, description, projectBot }) =>
    ({ id, name, description, projectBot: Boolean(projectBot) })),
  async classify(messageId, context) {
    const threadId = chatProvider.session()?.threadId;
    if (!threadId || !chatProvider.active()) return null;
    const secret = (await readFile(chatProvider.rpc.runtime().secretFile, "utf8")).trim();
    const proof = totFactProof({ threadId: `group-intent:${threadId}`, messageId, text: context }, secret);
    return chatProvider.rpc.request("server.groupIntent", { threadId, messageId, context, proof }, { timeoutMs: 9_000 });
  },
  async send(id, text, sourceId, room, mayDispatch) {
    const attachments: NonNullable<ChatMessage["attachments"]> = [];
    if (room.photos) {
      const session = chatProvider.requireSession();
      const check = () => {
        if (!mayDispatch() || !chatProvider.active() || chatProvider.session()?.id !== session.id)
          throw new Error("The room or conversation changed during upload.");
      };
      for (const photoId of room.photos.ids) {
        const photo = store.get(`photo:${photoId}`);
        if (!photo || photo.claimed !== room.photos.claim || photo.providerSessionId !== session.id)
          throw new Error("This photo no longer belongs to the current conversation.");
        attachments.push(await chatProvider.rpc.upload(photo, session.id, check, sourceId));
      }
      check();
    }
    return personaThreads.send(id, text, sourceId, sourceId, attachments, {
      projectConversation: true, room, mayDispatch, threadId: room.replyThreadId,
    });
  },
  replyTo: (threadId, messageId) => personaThreads.replyTo(threadId, messageId),
  async submitToTot(text, id, room) {
    const session = chatProvider.session();
    if (!session || !chatProvider.active() || session.activeRunId || session.state === "running") return false;
    // A room turn is a notification in Tot's conversation, like a persona's message, so the room
    // prompt never shows as something the user typed. Tot answers in the room with tot_groups.
    if (chatProvider.work(id)) return true;
    for (const photoId of store.get(`message-photos:${id}`, [])) {
      const photo = store.get(`photo:${photoId}`);
      if (!photo || photo.claimed !== id || photo.providerSessionId !== session.id) return false;
    }
    const at = new Date().toISOString();
    const work = {
      id, project_id: "__workspace__", coordinator_id: `tot-t3:${session.id}`, request: "", prompt: "",
      status: "queued", thread_id: session.threadId, run_id: null, message_id: null, credential_id: null,
      result: null, error: null, activity: "[]", created_at: at, updated_at: at,
    };
    store.transaction(() => {
      store.put("work", work);
      store.set(`work-kind:${id}`, "group-message");
      store.set(`work-source:${id}`, { backend: "tot-t3", sessionId: session.id, epoch: session.epoch,
        environmentId: session.environmentId, threadId: session.threadId });
      store.set(`work-environment:${id}`, session.environmentId);
    });
    await chatProvider.dispatch(work, [{ kind: "tot-persona-message", messageId: id, summary: room, text }]);
    return true;
  },
  changed: () => actAs.changed(),
});
nativeProvider.groupRooms = chatProvider.groupRooms = groupRooms;
const cursorReviews = new CursorReviews(async () =>
  settingsProjects(await chatProvider.rpc.projectSnapshot(), chatProvider.rpc.runtime())
    .filter(project => !project.deletedAt && project.workspaceRoot));
const reviewQueue = new ReviewQueue({
  store,
  projectTitle: id => t3.catalog()?.projects.find(project => project.id === id)?.title,
  workerLinks: environmentId => personaThreads.workerPullRequests(environmentId),
  async list(projectIds) {
    const registeredIds = new Set<string>();
    const page = await readRegisteredProjectPullRequests(chatProvider.rpc, { state: "all", limit: 30, projectIds }, undefined,
      { maxBytes: Number.POSITIVE_INFINITY, includeObservation: true, registeredIds });
    return { entries: page.pullRequests, errors: page.errors, registeredIds, environmentId: chatProvider.rpc.runtime().environmentId };
  },
  detail: (ref) => ref.host === ORIGIN_HOST ? cursorReviews.detail(ref) :
    chatProvider.rpc.request("pullRequests.detail", { host: "github.com", ...ref }) as unknown as Promise<ReviewDetail>,
  action: (ref, action, options) => ref.host === ORIGIN_HOST ? cursorReviews.action(ref, action, options?.expectedHead) :
    chatProvider.rpc.request("pullRequests.runAction",
      { host: "github.com", ...ref, action: action as "merge", ...(options?.mergeMethod ? { mergeMethod: options.mergeMethod as "squash" } : {}) }, { mutation: true }),
  comment: (ref, body) => ref.host === ORIGIN_HOST ? cursorReviews.comment(ref, body) :
    chatProvider.rpc.request("pullRequests.comment", { host: "github.com", ...ref, body }, { mutation: true }),
  projectBot: (projectId) => actAs.projectBots().find((bot) => bot.projectId === projectId),
  send: (id, text, sourceId) => personaThreads.send(id, text, sourceId, sourceId, [], { projectConversation: true }),
  proofDirectories: [join(dataDir, "proof"), join(dataDir, "provider", "workspace", "proof")],
  changed: () => { sendChatUpdate("activity"); signalPullRequests(); },
});
// A batch can update several threads for one PR. Wake all connected views once.
const sharedReviewList = sharedRead<Awaited<ReturnType<ReviewQueue["list"]>>>();
const sharedReviewActivity = sharedRead<Awaited<ReturnType<ReviewQueue["activity"]>>>();
let pullRevision = 0;
let pullSignal: ReturnType<typeof setTimeout> | undefined;
function signalPullRequests() {
  pullRevision++;
  if (pullSignal) return;
  pullSignal = setTimeout(() => {
    pullSignal = undefined;
    sendChatUpdate("pull-requests");
  }, 250);
  pullSignal.unref();
}
personaThreads.onPullRequestsChanged = signalPullRequests;

function observeGitHubDetail(projectId: string | null, detail: GitHubDetail, mutation = false) {
  const connection = t3.connection();
  if (projectId && connection?.owner === "tot" && connection.environmentId === store.get("chat-t3-runtime")?.environmentId &&
      reviewQueue.observe(connection.environmentId, projectId, detail.repository, detail)) {
    signalPullRequests();
    if (mutation || detail.status === "merged" || detail.status === "closed") {
      void chatProvider.rpc.request("pullRequests.reportState", {
        reference: { projectId, host: "github.com", repository: detail.repository, number: detail.number },
        state: detail.status === "draft" ? "open" : detail.status,
      }).catch(() => {});
    }
  }
  return detail;
}
routines.personaRunner = personaThreads.routineRunner();
routines.personaExists = (id) => actAs.list().some((persona) => persona.id === id);
chatProvider.onActAsInvoke = (id, text, messageId, attachments) =>
  void personaThreads
    .send(id, text, messageId, messageId, attachments)
    .catch((error) => console.error("Act As delivery failed:", error));
const workerGateway = new WorkerGateway(store, t3, dataDir, () => chatProvider.proofPost());
workerGateway.routines = routines;
// Workers report to this private loopback transport, never to the browser-facing listener below.
const workerTransport = new WorkerTransport(store, workerGateway, dataDir);
const nativeWeb = new NativeWebClient(store, chatProvider, pairing, allowedOrigins);
const desktopBrowsers = new DesktopBrowsers(store, chatProvider, Boolean(supervisorDirectory()));
routines.hostBrowserClientId = () => desktopBrowsers.backgroundClientId(true);
const voiceRegistry = new VoiceSocketRegistry();
const voiceBinding = () => chatProvider.active() ? chatProvider.session() : null;
const permitsVoice = ({ deviceId, tokenHash }: VoiceDeviceGrant) => {
  const device = pairing.devices().find((row) => row.deviceId === deviceId);
  return pairing.active(device) && device.tokenHash === tokenHash && device.scopes.includes("chat:write");
};
const voiceThreads = new VoiceCallThreads(
  store,
  voiceBinding,
  (binding, messageId, text, assertGrant) =>
    chatProvider.recordFact({ messageId, text, attempt: 1 }, () => {
      assertGrant();
      if (!sameVoiceCallBinding(voiceBinding(), binding)) throw new Error("The Main conversation changed.");
    }, binding.threadId),
  async (callId, { threadId }, transcript, assertGrant) => {
    const secret = (await readFile(chatProvider.rpc.runtime().secretFile, "utf8")).trim();
    assertGrant();
    const proof = totFactProof({ threadId: `voice-overview-request:${threadId}`, messageId: callId, text: transcript }, secret);
    // Allow the backend's 50s generation deadline to settle before the background call closes.
    return chatProvider.rpc.request("server.generateVoiceOverview", { threadId, callId, transcript, proof }, { timeoutMs: 55_000 });
  },
  permitsVoice,
);
const voiceKey = new VoiceKey(dataDir);
const voiceSettings = new VoiceSettings(store);
function registerWorkWindow(input: Record<string, unknown>, access: Parameters<WorkArea["register"]>[1]) {
  const id = input.browserClientId;
  if (id === undefined) return workArea.register(input, access);
  if (input.nativePreview !== true) {
    desktopBrowsers.client(id, access);
    return workArea.register(input, access);
  }
  const browser = desktopBrowsers.windowBrowser(id, access);
  return workArea.register(
    { ...input, browserClientId: browser.pending ? undefined : browser.id },
    access,
    browser.pending ? browser.id : undefined,
  );
}
function bindChatWindow(id: string, input: Record<string, unknown>, access: Parameters<WorkArea["bindRequest"]>[2]) {
  if (input.chatWindow === undefined) return workArea.bindRequest(id, input, access);
  const window = input.chatWindow;
  if (!isRecord(window) || typeof window.windowKey !== "string" || window.clientToken !== undefined ||
      input.clientToken !== undefined || input.clientBrowser !== undefined)
    throw new Error("Invalid sending window.");
  const { clientToken } = registerWorkWindow(window, access);
  workArea.bind(id, clientToken, access);
}
chatProvider.nativeMcp.browsers = desktopBrowsers;
const appConnections = new AppConnections({
  store,
  sessions: () => appSessions(chatProvider),
  changed: () => notify(["connection"]),
});
chatProvider.appConnections = appConnections;
const provider = new Coordinators(store, nativeProvider, chatProvider);
push.routineEvents = (since) =>
  routines.finishedForNotifications(since).map((run) => ({
    id: `routine:${run.id}`,
    routineRunId: String(run.id),
    routineId: String(run.routine_id),
    kind: `routine-${run.status}`,
    title: String(run.title),
    environmentId: "",
    threadId: "",
    occurredAt: Number(run.at),
  }));
push.coordinatorEvents = () =>
  provider
    .pending()
    .filter((request) => request.status === "pending")
    .flatMap((request) => {
      const session = provider.session(request.sessionId);
      return session?.threadId && session.environmentId
        ? [
            {
              id: `coordinator-question:${request.key}`,
              requestKey: request.key,
              kind: "question",
              environmentId: session.environmentId,
              threadId: session.threadId,
            },
          ]
        : [];
    });
connections.provider = provider;
engine.provider = provider;
provider.engine = engine;
provider.router = projectRouter;
const workerStream = new WorkerStream(store, t3, provider, notify);
const environmentStreams = new EnvironmentStreams(connections, (client, slot) => {
  const stream = new WorkerStream(store, client, provider, notify, slot);
  stream.followthrough = workerStream.followthrough;
  stream.pendingInputs = pendingInputs;
  return stream;
});
const readWorkerControls = (threadId: string, environmentId?: string) => {
  if (!environmentId || environmentId === t3.connection()?.environmentId)
    return workerStream.threadControls(threadId);
  const match = [...connections.remotes.entries()].find(
    ([, client]) => client.connection()?.environmentId === environmentId,
  );
  if (!match) throw new Error("This worker has no authorized event connection.");
  return environmentStreams.stream(match[0]).threadControls(threadId);
};
shipmentSettlement.readControls = readWorkerControls;
const taskChecks = new TaskCheckVerifier(store, readWorkerControls);
workerGateway.checkVerifier = taskChecks;
engine.checkVerifier = taskChecks;
nativeProvider.checkVerifier = taskChecks;
chatProvider.checkVerifier = taskChecks;
taskLifecycle.checkVerifier = taskChecks;
taskLifecycle.readControls = readWorkerControls;
taskLifecycle.start();
shipmentSettlement.start();
workerStream.followthrough = new OrderedFollowThrough(store, t3, provider);
workerStream.pendingInputs = pendingInputs;
nativeProvider.pendingInputs = pendingInputs;
chatProvider.pendingInputs = pendingInputs;
nativeProvider.shipmentSettlement = shipmentSettlement;
chatProvider.shipmentSettlement = shipmentSettlement;
nativeProvider.shipmentCleanup = shipmentCleanup;
chatProvider.shipmentCleanup = shipmentCleanup;
nativeProvider.taskLifecycle = taskLifecycle;
chatProvider.taskLifecycle = taskLifecycle;
const providerHandoff = new ProviderHandoff(
  store,
  connections,
  nativeProvider,
  workerStream,
  notify,
);
const chatRuntime = new TotChatRuntime(
  store,
  dataDir,
  fileURLToPath(new URL("../", import.meta.url)),
);
const chatHandoff = new TotChatHandoff(
  store,
  connections,
  nativeProvider,
  chatProvider,
  chatRuntime,
  notify,
);
nativeProvider.chatHandoff = chatHandoff;
provider.stream = workerStream;
nativeProvider.autonomy = workerStream.autonomy;
chatProvider.autonomy = workerStream.autonomy;
taskLifecycle.autonomy = workerStream.autonomy;
workerStream.autonomy.onPullRequestEvent = (event, deferWake) => {
  routines.observe(event, undefined, deferWake);
};
// Read once at boot, so the UI reports the version of the code actually running, not the checkout's latest edit.
const servicePackage = objectJson(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
if (typeof servicePackage.version !== "string")
  throw new Error("The installed Tot package has no version.");
const serviceVersion = servicePackage.version;
const serviceIdentity = sourceIdentity();
const desktopReleases = new DesktopReleases(join(dataDir, "desktop-release-cache"));
const hostAppUpdates = new HostAppUpdates(
  store,
  serviceVersion,
  (refresh) => desktopReleases.view(serviceVersion, { refresh }),
  Date.now,
  () => {
    const runtime = store.get("chat-t3-runtime");
    return !runtime || !existsSync(updateHoldFile(runtime.baseDir));
  },
  () => serviceIdentity.sourceCommit,
  () => stableHostMigrationBlocker(
    new URL("./tot-chat-migrations.json", import.meta.url),
    serviceIdentity.sourceDirty === false ? serviceIdentity.sourceCommit : null,
    store.get("chat-t3-runtime"),
  ),
);
const hostUpdateFrame = (view: ReturnType<HostAppUpdates["view"]>) =>
  `event: host-update\ndata: ${JSON.stringify(hostUpdateNotice(view))}\n\n`;
let lastHostUpdateFrame = hostUpdateFrame(hostAppUpdates.view());
function publishHostUpdate(view: ReturnType<HostAppUpdates["view"]>) {
  const frame = hostUpdateFrame(view);
  if (frame !== lastHostUpdateFrame) {
    lastHostUpdateFrame = frame;
    for (const client of clients) writeEvent(client, frame);
  }
  return view;
}
const builtDir = fileURLToPath(new URL("../dist/", import.meta.url));
const viewerBuildManifest = join(builtDir, "tot-client-build.json");
let viewerBuildCache: { mtime: number; size: number; files: ReadonlySet<string> } | undefined;

function viewerBuildFiles(): ReadonlySet<string> | undefined {
  const stat = statSync(viewerBuildManifest, { throwIfNoEntry: false });
  if (!stat?.isFile()) return undefined;
  if (viewerBuildCache?.mtime === stat.mtimeMs && viewerBuildCache.size === stat.size)
    return viewerBuildCache.files;
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(viewerBuildManifest, "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(manifest) || !isRecord(manifest.files)) return undefined;
  const files = new Set(Object.keys(manifest.files));
  if (files.has("index.html") || !files.has("office.html") || !files.has("pdf-preview.html"))
    return undefined;
  viewerBuildCache = { mtime: stat.mtimeMs, size: stat.size, files };
  return files;
}

let agentsCache: Awaited<ReturnType<typeof allAgents>> | null = null;
let agentsRequest: ReturnType<typeof allAgents> | null = null;

// Restore old visual rows in work insertion order so shared legacy item IDs keep their owner.
for (const work of store.all(
  "work",
  `rowid IN (
    SELECT work.rowid FROM settings
    CROSS JOIN work ON work.id = substr(settings.key, length('artifacts:') + 1)
    WHERE settings.key >= 'artifacts:' AND settings.key < 'artifacts;'
  ) ORDER BY rowid`,
))
  persistArtifactMessages(store, work, store.get(`work-environment:${work.id}`) ?? undefined);
const projector = new StateProjector({
  store,
  t3,
  engine,
  pendingInputs,
  browserSignIns: () => chatProvider.nativeMcp.browserSignIns.view(),
  pairing,
  hapstack: hapstackUpdates,
  serviceVersion,
  serviceIdentity,
  dataDir,
  provider,
  workerStream,
  local: localExecutables,
  t3PublicEndpoint: process.env.TOT_T3_PUBLIC_ENDPOINT ?? null,
  agents: () =>
    agentsCache ?? {
      agents: [],
      paused: [],
      unverified: [],
      errors: [],
      checkedAt: "",
      projectActivity: { environmentId: null, latestByProject: {} },
    },
});
stateFeed = new StateFeed(projector, (frame) => {
  if (chatUpdateClients.size) {
    if (frame.topics.some((topic) => topic === "connection" || topic === "work" || topic === "pendingInputs"))
      sendChatUpdate("activity");
    const main = frame.topics.includes("messages");
    const projects = frame.topics.includes("personas");
    if (main || projects) {
      const update = main && projects ? "both" : main ? "main" : "projects";
      sendChatUpdate(update);
    }
  }
  const text = `event: change\ndata: ${JSON.stringify(frame)}\n\n`;
  for (const response of clients) writeEvent(response, text);
});
const state = (limit?: number) => stateFeed.snapshot(limit);
let idleAgents: { inventory: AgentInventory; revision: number } | undefined;
function unchangedIdleAgents() {
  return agentsCache && idleAgents && !connections.remotes.size &&
    !push.native.liveActivities.tracking() && store.taskReadRevision === idleAgents.revision &&
    Date.now() - Date.parse(agentsCache.checkedAt) < 30_000 &&
    workerStream.isCurrentInventory(idleAgents.inventory) && !pendingInputs.view().length;
}
async function refreshAgents() {
  if (agentsRequest) return agentsRequest;
  const revision = store.taskReadRevision;
  const pending = pendingInputs.view();
  let primary: AgentInventory | undefined;
  agentsRequest = allAgents(connections, store, pending, async (client) => {
    if (client === t3) {
      const inventory = await workerStream.agentInventory();
      primary = inventory;
      const environment = client.connection()?.environmentId;
      if (environment)
        pendingInputs.observeNativeQuestions(environment, inventory.threads
          .filter((thread) => !thread.deletedAt && !thread.archivedAt &&
            thread.lineage.relationshipToParent === "subagent" &&
            thread.pendingRuntimeRequest?.kind === "user_input")
          .map((thread) => thread.id));
      return inventory;
    }
    const slot = [...connections.remotes].find(([, value]) => value === client)?.[0];
    if (!slot) throw new Error("The worker inventory environment is unavailable.");
    return environmentStreams.stream(slot).agentInventory();
  })
    .then((data) => {
      const remembered = rememberProjectActivity(store, data.projectActivity);
      data.projectActivity = remembered.activity;
      agentsCache = data;
      idleAgents = primary && !pending.length && !connections.remotes.size &&
        !data.agents.length && !data.paused.length && !data.unverified.length && !data.errors.length
        ? { inventory: primary, revision } : undefined;
      if (remembered.changed) actAs.changed();
      notify(["agents"]);
      void pendingInputs.refresh().catch(() => {});
      void followLiveActivities(data);
      return data;
    })
    .finally(() => {
      agentsRequest = null;
    });
  return agentsRequest;
}
let livePersonaIndex: { revision: string | undefined; threads: string[] } | undefined;
/** Each successful inventory reading moves iPhone Live Activities, including while it is locked. */
function followLiveActivities(data: Awaited<ReturnType<typeof allAgents>>) {
  if (!push.native.liveActivities.tracking()) return Promise.resolve();
  const revision = store.get<string>("act-as-revision") ?? undefined;
  if (!livePersonaIndex || livePersonaIndex.revision !== revision) {
    livePersonaIndex = {
      revision,
      threads: actAs.list().flatMap((persona) => actAs.threadIdsOf(persona.id)),
    };
  }
  return push.native.liveActivities
    .reconcile({
      agents: projectWorkers(
        [...currentAgents(store, data.agents), ...data.paused],
        chatProvider.session()?.environmentId,
        livePersonaIndex.threads,
      ),
      environments: "environments" in data ? data.environments : [data.projectActivity],
      errors: data.errors,
      unverified: data.unverified,
    })
    .catch(() => {});
}
function json(
  res: ServerResponse<IncomingMessage> & { req: IncomingMessage },
  status: number,
  value: unknown,
) {
  return sendResponse(res.req, res, status, JSON.stringify(value), "application/json");
}
const compressStateBrotli = promisify(brotliCompress);
const stateBrotliOptions = {
  params: { [zlib.BROTLI_PARAM_QUALITY]: 6, [zlib.BROTLI_PARAM_MODE]: zlib.BROTLI_MODE_TEXT },
};

function prefersStateBrotli(header: string | undefined) {
  const quality = new Map<string, number>();
  for (const entry of (header ?? "").toLowerCase().split(",")) {
    const coding = /^\s*(br|gzip|identity|\*)\s*(?:;\s*q\s*=\s*(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(entry);
    if (coding) quality.set(coding[1], Number(coding[2] ?? 1));
  }
  const br = quality.get("br") ?? 0;
  return br > 0 && br >= Math.max(quality.get("gzip") ?? quality.get("*") ?? 0, quality.get("identity") ?? 0);
}

async function sendRemoteState(
  req: IncomingMessage,
  res: ServerResponse<IncomingMessage> & { req: IncomingMessage },
  value: unknown,
) {
  const body = Buffer.from(JSON.stringify(value));
  if (body.length >= 4096 && body.length <= 1024 * 1024 &&
      prefersStateBrotli(req.headers["accept-encoding"])) {
    const bytes = await compressStateBrotli(body, stateBrotliOptions).catch(() => null);
    if (res.destroyed) return;
    if (bytes && bytes.length < body.length) {
      const vary = res.getHeader("vary");
      res.writeHead(200, {
        "content-type": "application/json",
        "content-length": bytes.length,
        "content-encoding": "br",
        vary: vary ? `${vary}, Accept-Encoding` : "Accept-Encoding",
      });
      res.end(req.method === "HEAD" ? undefined : bytes);
      return;
    }
  }
  return sendResponse(req, res, 200, body, "application/json");
}
function cacheClientAsset(
  res: ServerResponse<IncomingMessage> & { req: IncomingMessage },
  path: string,
) {
  if (/[\\/](?:assets|static)[\\/][^\\/]+-[\w-]{8,}\.(?:js|css|woff2|wasm)$/.test(path))
    res.setHeader("cache-control", "private, max-age=31536000, immutable");
}
async function body(req: IncomingMessage, limit = 100000) {
  if (req.headers["content-type"] !== "application/json") throw new Error("Expected JSON.");
  let raw = "";
  req.setEncoding("utf8");
  for await (const part of req) {
    raw += part;
    if (raw.length > limit) throw new Error("Request too large.");
  }
  const value: unknown = JSON.parse(raw || "{}");
  if (!isRecord(value)) throw new Error("Expected a JSON object.");
  return value;
}
const officeSessions = new OfficeSessions();
const documentPreviews = new DocumentPreviews();
const server = createServer(async (req, res) => {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader(
    "content-security-policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https: blob:; connect-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  if (!req.headers.host || !allowedHosts.has(req.headers.host))
    return json(res, 403, { error: "Unrecognized Tot host." });
  const requestOrigin = [...allowedOrigins].find(
    (value) => new URL(value).host === req.headers.host,
  );
  if (
    publicOrigin.startsWith("https:") &&
    requestOrigin?.startsWith("http:") &&
    ![origin, `http://localhost:${port}`].includes(requestOrigin)
  ) {
    res.writeHead(307, { location: `${publicOrigin}${req.url}` });
    res.end();
    return;
  }
  const url = new URL(req.url ?? "/", origin);
  if (/^\/api\/push(?:\/(?:focus|subscribe|unsubscribe))?$/.test(url.pathname))
    return json(res, 404, { error: "Not found." });
  let finishOrder: ((accepted: boolean) => void) | undefined;
  let orderedAccepted = false;
  const nativeView = url.searchParams.get("native") === "1" && chatProvider.active();
  try {
    const githubHook = /^\/hooks\/github\/routines\/([a-zA-Z0-9-]+)$/.exec(url.pathname);
    if (githubHook) {
      const id = githubHook[1];
      const input = await readGitHubRoutineEvent(req, () => store.get<string>(githubRoutineSecretKey(id)));
      if ("status" in input) {
        if (input.status === 429) res.setHeader("Retry-After", "5");
        return json(res, input.status, { outcome: input.status === 200 ? "ignored" : "rejected" });
      }
      let delivery: WebhookDelivery;
      try {
        delivery = routines.deliverGitHubWebhook(id, input.event);
      } catch {
        res.setHeader("Retry-After", "5");
        return json(res, 503, { error: "Retry with the same GitHub delivery ID." });
      }
      if (delivery.outcome === "backpressure") {
        res.setHeader("Retry-After", String(delivery.retryAfterSeconds));
        return json(res, 429, delivery);
      }
      return json(res, delivery.outcome === "paused" ? 409 : delivery.outcome === "not_found" ? 404 : 202, delivery);
    }
    const routineHook = /^\/hooks\/routines\/([a-zA-Z0-9-]+)$/.exec(url.pathname);
    if (routineHook) {
      if (req.method !== "POST") return json(res, 405, { error: "Use POST." });
      const receipt = await admitAuthenticatedRoutineWebhook(
        store, routineHook[1], req.headers.authorization, () => body(req, 32000), (input) => {
          if (typeof input.id !== "string" || !input.id || input.id.length > 200)
            return { outcome: "invalid" } as const;
          try {
            return routines.deliverWebhook(routineHook[1], {
              id: input.id,
              repository: typeof input.repository === "string" ? input.repository : undefined,
              branch: typeof input.branch === "string" ? input.branch : undefined,
              data: input.data,
            });
          } catch (error) {
            console.error("Routine webhook storage or scheduling failed.", errorMessage(error));
            return { outcome: "retry" } as const;
          }
        });
      if (!receipt.authenticated) return json(res, 401, { error: "Invalid webhook key." });
      const delivery = receipt.value;
      switch (delivery.outcome) {
        case "invalid":
          return json(res, 400, { error: "Provide a stable event id for deduplication." });
        case "retry":
          res.setHeader("Retry-After", "5");
          return json(res, 503, { error: "Retry this delivery using the same event id." });
        case "accepted":
          return json(res, 202, {
            ...delivery,
            runs: [{ id: delivery.runId, status: delivery.status }],
          });
        case "ignored":
          return json(res, 202, { ...delivery, runs: [] });
        case "paused":
          return json(res, 409, { ...delivery, error: "The routine is paused." });
        case "not_found":
          return json(res, 404, { ...delivery, error: "This webhook routine no longer exists." });
        case "backpressure":
          res.setHeader("Retry-After", String(delivery.retryAfterSeconds));
          return json(res, 429, { ...delivery, error: delivery.reason });
      }
    }
    if (url.pathname === "/oauth/apps/callback" && req.method === "GET") {
      const page = oauthCallbackPage();
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${page.nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
      });
      res.end(page.html);
      return;
    }
    if (url.pathname === "/chat/apps-mcp")
      return await appConnectionGateway(chatProvider, appConnections, req, res, await body(req), workerGateway);
    if (url.pathname === "/chat/project-limit-recovery") {
      const allowed = await authorizeProjectRecovery(chatProvider, req, await body(req, 40 * 1024));
      return allowed === null ? json(res, 403, { error: "Invalid recovery authority request." })
        : json(res, 200, { allowed });
    }
    if (isNativeRequest(url.pathname)) {
      nativeWeb.http(req, res);
      return;
    }
    if (url.pathname === "/provider/mcp") {
      if (req.method !== "POST")
        return json(res, 405, { error: "Use the scoped provider tool transport." });
      return await nativeProvider.handleMcp(req, res, await body(req));
    }
    if (url.pathname === "/chat/browser-runtime") {
      await desktopBrowsers.authorizeRuntime(req);
      if (req.method === "GET") return desktopBrowsers.attachRuntime(res);
      if (req.method === "POST") {
        const input = await body(req, 32 * 1024 * 1024);
        if (input.action === "socket")
          return json(res, 200, { ticket: desktopBrowsers.runtimeTicket() });
        desktopBrowsers.command(input.command);
        return json(res, 200, { ok: true });
      }
      return json(res, 405, { error: "Unsupported browser transport." });
    }
    if (url.pathname === "/chat/mcp") {
      if (req.method !== "POST")
        return json(res, 405, { error: "Use the scoped Tot Chat tool transport." });
      return await chatProvider.handleMcp(req, res, await body(req));
    }
    if (req.method === "GET" && url.pathname === "/api/device-access")
      return json(res, 200, {
        requiresPairing: pairing.remoteRequest(req),
        paired: Boolean(pairing.cookieDevice(req)),
      });
    if (url.pathname === "/dev/browser-check" && req.method === "GET" && process.env.TOT_DEV_HOST === "1") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
      });
      if (url.searchParams.get("view") === "box-score") {
        return res.end(`<!doctype html><html lang="en"><meta charset="utf-8">
          <title>Tot Dev fixture box score</title><h1>Fixture box score</h1>
          <table><thead><tr><th>Player</th><th>Completions</th></tr></thead>
          <tbody><tr><td>Casey</td><td>23</td></tr><tr><td>Riley</td><td>18</td></tr></tbody></table>
          </html>`);
      }
      return res.end(`<!doctype html><html lang="en"><meta charset="utf-8">
        <title>Tot Dev browser check</title>
        <style>
          html{color-scheme:light dark}body{font:17px system-ui;max-width:36rem;margin:12vh auto;padding:24px}
          button{font:inherit;padding:8px 14px}h1{font-size:2rem;margin:0 0 12px}
          section{margin-top:100vh;padding:20px 0 40px}
        </style>
        <h1>Tot Dev browser check</h1><p id="result" role="status">Waiting for agent input</p>
        <button id="check">Run browser check</button>
        <section><h2>Scroll check</h2><a href="?view=box-score">Open fixture box score</a></section>
        <script>
          document.querySelector('#check').addEventListener('click', () => {
            document.querySelector('#result').textContent = 'Browser check passed';
          });
        </script></html>`);
    }
    if (url.pathname.startsWith("/api/office/")) {
      return await officeSessions.handle(req, res, url.pathname.slice("/api/office/".length), requestOrigin, (id) => {
        const device = pairing.devices().find(d => d.deviceId === id);
        return pairing.active(device) && device.scopes.includes("work:manage");
      });
    }
    // The browser receives only the one PDF selected by an already authorized client.
    if (url.pathname === "/api/document-preview/open") {
      if (req.method !== "POST" || !requestOrigin || req.headers.origin !== requestOrigin ||
          req.headers["x-tot-request"] !== "1")
        return json(res, 403, { error: "Open the PDF from Tot." });
      const input = await body(req, 512).catch(() => null);
      const preview = documentPreviews.consume(input?.token, requestOrigin, (deviceId) =>
        pairing.active(pairing.devices().find((device) => device.deviceId === deviceId)),
      );
      if (!preview) return json(res, 404, { error: "This preview has expired. Open it again from chat." });
      return sendAttachmentDownload(res, preview.name, preview.bytes, "application/pdf");
    }
    const access =
      url.pathname.startsWith("/api/") || url.pathname.startsWith("/pairing/")
        ? await pairing.guard(req, res, url)
        : { device: null };
    if (!access) return;
    if (url.pathname === "/api/workbench/office-selection" && req.method === "POST") {
      if (!requestOrigin || req.headers.origin !== requestOrigin || req.headers["x-tot-request"] !== "1")
        return json(res, 403, { error: "Open this document from Tot." });
      const text = officeSessions.take(String(req.headers["x-tot-selection"]), requestOrigin, access.device?.deviceId ?? null);
      return text ? json(res, 200, {text}) : json(res, 404, { error: "Select the passage again." });
    }
    const canOpenOffice = !access.device || access.device.scopes.includes("work:manage");
    if (url.pathname === "/api/workbench/office" && req.method === "POST") {
      if (!requestOrigin || req.headers.origin !== requestOrigin || req.headers["x-tot-request"] !== "1")
        return json(res, 403, { error: "Open this document from Tot." });
      const projectId = url.searchParams.get("projectId");
      const target = url.searchParams.get("target");
      const path = url.searchParams.get("path") ?? "";
      const resolveFile = async () => ({ root: (await officeWorkspace(store, projectId, { t3, target })).root, path });
      return json(res, 200, await officeSessions.issue(resolveFile, requestOrigin, access.device?.deviceId ?? null));
    }
    if (req.method === "GET" && url.pathname === "/api/desktop-updates")
      return json(
        res,
        200,
        await desktopReleases.view(url.searchParams.get("current") ?? serviceVersion, {
          refresh: url.searchParams.get("refresh") === "1",
        }),
      );
    if (req.method === "GET" && url.pathname.startsWith("/api/desktop-updates/")) {
      const direct = /^\/api\/desktop-updates\/(v[^/]+)\/direct\/([^/]+)$/.exec(url.pathname);
      if (direct) {
        res.setHeader("Cache-Control", "private, no-store");
        return json(res, 200, await desktopReleases.direct(direct[1], direct[2]));
      }
      const match = /^\/api\/desktop-updates\/(v[^/]+)\/([^/]+)$/.exec(url.pathname);
      if (!match) return json(res, 404, { error: "Unknown Tot update asset." });
      const asset = await desktopReleases.asset(match[1], match[2]);
      res.writeHead(200, { "content-type": asset.type, "content-length": asset.size });
      const stream = createReadStream(asset.path);
      stream.on("error", () => res.destroy());
      res.on("close", () => stream.destroy());
      stream.pipe(res);
      return;
    }
    const hostControls =
      !forwardedRequest(req) &&
      !access.device &&
      [new URL(origin).host, `localhost:${port}`].includes(req.headers.host ?? "") &&
      (!req.headers.origin || [origin, `http://localhost:${port}`].includes(req.headers.origin));
    const deviceControls =
      hostControls ||
      Boolean(
        access.device && PAIRING_SCOPES.every((scope) => access.device!.scopes.includes(scope)),
      );
    if (url.pathname === "/api/workbench/simulator" || url.pathname === "/api/workbench/simulator/media") {
      const deviceId = access.device?.deviceId;
      const simulatorAccess = {
        owner: deviceId ? `device:${deviceId}` : "host",
        canControl: deviceControls,
        active: () => {
          if (!deviceId) return hostControls;
          const current = pairing.devices().find((device) => device.deviceId === deviceId);
          return !!current && pairing.active(current) && current.scopes.includes("read") &&
            (!deviceControls || PAIRING_SCOPES.every((scope) => current.scopes.includes(scope)));
        },
      };
      if (!simulatorAccess.active())
        return json(res, 403, { error: "This device does not have access to Tot's simulators." });
      if (req.method === "GET") {
        if (url.pathname.endsWith("/media")) {
          const kind = url.searchParams.get("kind");
          if (kind !== "stream" && kind !== "screenshot")
            return json(res, 400, { error: "Choose a simulator screen." });
          await workbenchSimulator.media(res, url.searchParams.get("sessionId"), kind, simulatorAccess);
          return;
        }
        return json(res, 200, await workbenchSimulator.inventory(simulatorAccess));
      }
      if (req.method !== "POST" || url.pathname.endsWith("/media"))
        return json(res, 405, { error: "Choose a supported simulator action." });
      if (!deviceControls || req.headers["x-tot-request"] !== "1" ||
          (!access.device && !allowedOrigins.has(req.headers.origin ?? "")))
        return json(res, 403, { error: "Simulator controls require full control of this Tot host." });
      return json(res, 200, await workbenchSimulator.operate(await body(req, 8192), simulatorAccess));
    }
    if (url.pathname === "/api/providers/antigravity") {
      if (!deviceControls)
        return json(res, 403, { error: "Antigravity setup requires full control of this Tot host." });
      if (req.method === "POST" && req.headers["x-tot-request"] !== "1")
        return json(res, 403, { error: "Use Tot Settings to manage Antigravity." });
      res.setHeader("Cache-Control", "private, no-store");
      if (req.method !== "GET" && req.method !== "POST")
        return json(res, 405, { error: "Choose a supported Antigravity setup action." });
      const input =
        req.method === "GET"
          ? {
              instanceId: url.searchParams.get("instanceId"),
              action: url.searchParams.get("action"),
            }
          : await body(req);
      const { instanceId, action } = strings(input, ["instanceId", "action"]);
      const rpc = chatProvider.rpc;
      const provider = (await rpc.config()).providers.find(
        (item) => item.instanceId === instanceId,
      );
      if (access.device) {
        const current = pairing.devices().find((device) => device.deviceId === access.device!.deviceId);
        if (!pairing.active(current) || !PAIRING_SCOPES.every((scope) => current.scopes.includes(scope)))
          return json(res, 403, { error: "This device no longer has full control of the host." });
      }
      if (provider?.driver !== "antigravity" || !provider.enabled)
        return json(res, 404, { error: "Choose an enabled Antigravity instance on this host." });
      if (req.method === "GET" && action === "install")
        return json(
          res,
          200,
          await antigravitySetupStatus(rpc, "provider.install.subscribe", instanceId),
        );
      if (req.method === "GET" && action === "sign-in")
        return json(
          res,
          200,
          await antigravitySetupStatus(rpc, "provider.auth.subscribe", instanceId),
        );
      if (req.method === "POST" && action === "install")
        return json(
          res,
          202,
          await rpc.request("provider.install.start", { instanceId }, { mutation: true }),
        );
      if (req.method === "POST" && action === "sign-in")
        return json(
          res,
          202,
          await rpc.request("provider.auth.start", { instanceId }, { mutation: true }),
        );
      if (req.method === "POST" && action === "complete") {
        const { flowId, callbackUrl } = strings(input, ["flowId", "callbackUrl"]);
        return json(
          res,
          202,
          await rpc.request(
            "provider.auth.complete",
            { instanceId, flowId, callbackUrl },
            { mutation: true },
          ),
        );
      }
      if (req.method === "POST" && action === "respond") {
        const { flowId, interactionId, code } = strings(input, ["flowId", "interactionId", "code"]);
        return json(
          res,
          202,
          await rpc.request(
            "provider.auth.respond",
            { instanceId, flowId, interactionId, response: { type: "credentials", values: { code } } },
            { mutation: true },
          ),
        );
      }
      if (req.method === "POST" && action === "cancel") {
        const { flowId } = strings(input, ["flowId"]);
        return json(
          res,
          200,
          await rpc.request("provider.auth.cancel", { instanceId, flowId }, { mutation: true }),
        );
      }
      return json(res, 400, { error: "Choose a supported Antigravity setup action." });
    }
    if (url.pathname === "/api/host-links" && req.method === "GET")
      return json(res, 200, hostLinks.view());
    if (url.pathname === "/api/fleet/events" && req.method === "GET") {
      const environmentId = url.searchParams.get("environmentId");
      const afterSequence = url.searchParams.has("afterSequence")
        ? Number(url.searchParams.get("afterSequence"))
        : undefined;
      if (
        !environmentId ||
        environmentId !== hostFleet.descriptor().environmentId ||
        (afterSequence !== undefined && (!Number.isSafeInteger(afterSequence) || afterSequence < 0))
      )
        return json(res, 400, { error: "Choose the exact Tot watch environment and cursor." });
      const assertGrant = () => {
        if (
          access.device &&
          !pairing.active(
            pairing.devices().find((device) => device.deviceId === access.device!.deviceId),
          )
        )
          throw new Error("This Tot host watch grant was revoked.");
      };
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
      });
      const subscription = serveHostWatch(
        chatProvider,
        environmentId,
        afterSequence,
        (event) => {
          if (res.writableLength > 1_000_000) {
            res.end();
            return;
          }
          writeEvent(res, `data: ${JSON.stringify(event)}\n\n`);
        },
        () => res.end(),
        assertGrant,
      );
      const heartbeat = setInterval(() => {
        try {
          assertGrant();
          writeEvent(res, ": heartbeat\n\n");
        } catch {
          res.end();
        }
      }, 15000);
      heartbeat.unref();
      res.once("close", () => {
        clearInterval(heartbeat);
        subscription.close();
      });
      pairing.stream(access.device, res);
      return;
    }
    if (url.pathname === "/api/fleet") {
      if (req.method === "GET") return json(res, 200, hostFleet.descriptor());
      if (req.method !== "POST")
        return json(res, 405, { error: "Use a supported Tot host operation." });
      if (!access.device && (!hostControls || req.headers["x-tot-request"] !== "1"))
        return json(res, 403, { error: "Open Tot on an authorized device for host operations." });
      const assertGrant = () => {
        if (
          access.device &&
          !pairing.active(
            pairing.devices().find((device) => device.deviceId === access.device!.deviceId),
          )
        )
          throw new Error("This Tot host grant was revoked.");
      };
      return json(
        res,
        200,
        await hostFleet.invoke(
          await body(req),
          access.device?.deviceId ?? "host",
          deviceControls,
          assertGrant,
        ),
      );
    }
    if (url.pathname.startsWith("/api/app-connections")) {
      if (!deviceControls)
        return json(res, 403, {
          error: "Apps & connections requires full control access on this Tot device.",
        });
      res.setHeader("Cache-Control", "private, no-store");
      if (req.method === "GET" && url.pathname === "/api/app-connections")
        return json(
          res,
          200,
          await appConnections.view(`${requestOrigin ?? origin}/oauth/apps/callback`, hostControls),
        );
    }
    if (url.pathname === "/api/desktop-browser" || url.pathname === "/api/desktop-browser/stream") {
      if (!deviceControls)
        return json(res, 403, { error: "Desktop automation requires full control access." });
      if (req.method === "GET" && url.pathname.endsWith("/stream"))
        return desktopBrowsers.attachClient(url.searchParams.get("clientId"), access, res);
      if (req.method !== "POST")
        return json(res, 405, { error: "Use the desktop browser transport." });
      const input = await body(req, 32 * 1024 * 1024);
      if (input.action === "register") {
        const registration = desktopBrowsers.register(input, access, hostControls);
        const ticket = desktopBrowsers.deviceTicket(registration.clientId, access, (socket) => {
          if (!access.device) return;
          // Grants can expire or be revoked between the HTTP request and the upgrade.
          const current = pairing.devices().find((row) => row.deviceId === access.device!.deviceId);
          if (
            !pairing.active(current) ||
            !PAIRING_SCOPES.every((scope) => current.scopes.includes(scope))
          )
            throw new Error("The browser device no longer has full control.");
          pairing.stream(current, {
            end: () => socket.close(1008, "Device access ended"),
            once: (_, callback) => socket.once("close", callback),
          });
        });
        return json(res, 200, { ...registration, ticket, transport: "websocket" });
      }
      const client = desktopBrowsers.client(input.clientId, access);
      if (input.action === "open")
        return json(
          res,
          200,
          await desktopBrowsers.open(
            client.id,
            desktopBrowsers.restoreThread(client.id, input) ??
              chatProvider.requireSession().threadId,
            input,
          ),
        );
      if (input.action === "events" && Array.isArray(input.events) && input.events.length <= 64) {
        // Browser events belong to one ordered device stream; parallel processing would reorder input.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        for (const event of input.events) await desktopBrowsers.event(client.id, access, event);
        return json(res, 200, { ok: true });
      }
      return json(res, 400, { error: "Unknown desktop browser action." });
    }
    if (req.method === "GET" && url.pathname === "/api/linked-host-updates") {
      if (!deviceControls) return json(res, 403, { error: "Full control is required." });
      return json(res, 200, await Promise.all(hostLinks.view().hosts.map(async host => {
        const row = { id: host.id, label: host.label, control: host.control };
        if (!host.available) return { ...row, error: "Pair this computer again to check for updates." };
        try {
          const status = await hostLinks.hostUpdate(host.id);
          if (status.channel === "latest" || status.installedChannel === "latest") {
            const offer = status.latestOffer as { version?: unknown } | undefined;
            return { ...row, status, version: typeof offer?.version === "string" ? offer.version : null };
          }
          const appVersion = typeof status.appVersion === "string" ? status.appVersion : null;
          const current = appVersion && newerVersion(status.backendVersion, appVersion)
            ? appVersion : status.backendVersion;
          const release = await desktopReleases.view(current);
          return { ...row, status, version: release.available ? release.version : null };
        } catch {
          return { ...row, error: "Couldn’t check this computer. Check its connection and try again." };
        }
      })));
    }
    if (req.method === "GET" && url.pathname === "/api/host-app-update") {
      const view = hostAppUpdates.view();
      if (!deviceControls || view.request?.phase !== "error" ||
          url.searchParams.get("reviewDecision") !== "1")
        return json(res, 200, view);
      res.setHeader("Cache-Control", "no-store");
      const decision = await readHostUpdateDecision({
        dataDir,
        attemptId: view.request.id,
        canReview: deviceControls,
        environmentId: store.get("chat-t3-runtime")?.environmentId,
        project: id => actAs.projectBots().find(bot => bot.projectId === id),
        projection: threadId => threadUpdateRpc.request("orchestration.getThreadProjection", { threadId }),
      }).catch(() => null);
      // The request can change while the native projection is in flight.
      const live = hostAppUpdates.view();
      const deviceId = access.device?.deviceId;
      const device = deviceId ? pairing.devices().find(item => item.deviceId === deviceId) : undefined;
      const stillAuthorized = hostControls || (pairing.active(device) &&
        device.tokenHash === access.device?.tokenHash &&
        PAIRING_SCOPES.every(scope => device.scopes.includes(scope)));
      return json(res, 200, decision && live.request?.id === view.request.id &&
        live.request.phase === "error" && stillAuthorized &&
        decision.environmentId === store.get("chat-t3-runtime")?.environmentId
        ? { ...live, blockingDecision: decision } : live);
    }
    if (req.method === "GET" && url.pathname === "/api/host-app-update-policy")
      return json(res, 200, {
        instanceId: pairing.instanceId,
        ...hostUpdatePolicy(await chatProvider.rpc.config()),
      });
    const environmentContext = {
      connections,
      streams: environmentStreams,
      manage: deviceControls,
      redirectOrigin: access.device
        ? publicOrigin
        : (req.headers.origin ?? requestOrigin ?? origin),
      changed: () => notify(["connection", "agents"]),
    };
    if (req.method === "GET") {
      const result = await handleEnvironmentRequest(
        "GET",
        url.pathname,
        null,
        url.searchParams,
        environmentContext,
      );
      if (result) {
        if ("redirect" in result) {
          res.writeHead(303, { location: result.redirect });
          res.end();
          return;
        }
        return json(res, result.status, result.body);
      }
    }
    if (req.method === "GET" && url.pathname === "/api/push/native")
      return json(res, 200, push.native.status(access.device?.deviceId));
    if (req.method === "GET" && url.pathname === "/api/prompt-stash") {
      const known = url.searchParams.get("revision");
      return json(res, 200, promptStash.read(known === null ? null : Number(known)));
    }
    if (req.method === "GET" && url.pathname === "/api/host-update-boundary")
      return json(res, 200, hostUpdateBoundaryView(store));
    if (
      req.method === "GET" &&
      url.pathname === "/api/machines" &&
      url.searchParams.get("identity") === "1"
    )
      return json(
        res,
        200,
        hostIdentityView(store, {
          version: serviceVersion,
          sourceCommit: serviceIdentity.sourceCommit,
          workerEnvironmentId: t3.connection()?.environmentId ?? null,
          projectExecution: t3.connection()?.owner === "tot" ? "tot" : null,
        }),
      );
    if (req.method === "GET" && url.pathname === "/api/machines")
      return json(res, 200, {
        ...pairing.list(),
        host: {
          name: hostname(),
          platform: process.platform,
          endpoint: publicOrigin,
          networkManaged: Boolean(process.env.TOT_PUBLIC_ORIGIN),
          builtinNetwork: deviceControls ? builtinNetworkStatus() : null,
          network: deviceControls
            ? networkMode() === "embedded"
              ? builtinNetworkStatus()
              : await privateNetwork.status(
                  store.get("private-network")?.port ??
                    (publicOrigin.startsWith("https:")
                      ? Number(new URL(publicOrigin).port || 443)
                      : 8443),
                )
            : null,
          execution: "host",
          canManageDevices: deviceControls,
          canManageHost: deviceControls,
          currentDeviceId: access.device?.deviceId ?? null,
          version: serviceVersion,
          sourceCommit: serviceIdentity.sourceCommit,
        },
        chatEnvironmentId: store.get("chat-t3-runtime")?.environmentId ?? null,
        workerEnvironmentId: t3.connection()?.environmentId ?? null,
        projectExecution: t3.connection()?.owner === "tot" ? "tot" : null,
        previousWorkerEnvironmentId: store.get("tot-project-import-source")?.environmentId ?? null,
      });
    if (req.method === "POST") {
      if (
        (!access.device && !allowedOrigins.has(req.headers.origin ?? "")) ||
        req.headers["x-tot-request"] !== "1"
      )
        return json(res, 403, {
          error: "Open Tot at its configured address to perform this action.",
        });
      if (url.pathname === "/api/voice/call") {
        res.setHeader("Cache-Control", "no-store");
        const voiceInput = req.headers["content-type"] === "application/json" ? await body(req, 1024) : {};
        const projectId = voiceInput.projectId ?? undefined;
        if (projectId !== undefined && (typeof projectId !== "string" || !projectId.trim() || projectId.length > 256))
          return json(res, 400, { error: "Choose a registered project before starting voice." });
        if (!voiceKey.read())
          return json(res, 503, {
            error: "Voice needs an OpenAI API key. Add one in Tot Settings › Providers › Live Voice on the computer that hosts Tot.",
          });
        if (store.get("coordinator-backend") === "paused")
          return json(res, 409, { error: "Tot is paused. Resume Tot before starting voice." });
        const binding = voiceBinding();
        if (!binding?.threadId.startsWith("tot-chat:"))
          return json(res, 409, { error: "Connect to the main Tot chat before starting voice." });
        let config: VoiceCallConfig;
        try {
          config = voiceSettings.callConfig();
        } catch (error) {
          return json(res, 409, { error: (error as Error).message });
        }
        const device = access.device;
        const mayUseDevice = () => {
          if (!device) return true;
          const current = pairing.devices().find((row) => row.deviceId === device.deviceId);
          return pairing.active(current) && current.tokenHash === device.tokenHash &&
            current.origin === device.origin && current.scopes.includes("chat:write");
        };
        const [voiceSockets, { mainVoiceChat }, { startVoiceCall }, { openAIVoiceWebSearch }, { speechUnits }] = await Promise.all([
          voiceRegistry.ensure(),
          import("./voice/main-chat.ts"),
          import("./voice/session.ts"),
          import("./voice/web-search.ts"),
          import("./voice/speakable.ts"),
        ]);
        const ticket = voiceSockets.ticket((client, closed) => {
          const identity = { assistant: botName(store), caller: rememberedOwnerName(store) };
          const voiceChat = sameVoiceCallBinding(voiceBinding(), binding) &&
            store.get("coordinator-backend") !== "paused"
            ? mainVoiceChat(chatProvider, voiceThreads, (turns) => {
              if (client.readyState === client.OPEN && client.bufferedAmount < 1024 * 1024)
                client.send(JSON.stringify({ type: "transcript", turns }));
            }, mayUseDevice, device ? { deviceId: device.deviceId, tokenHash: device.tokenHash } : undefined, {
              ownerKnown: Boolean(identity.caller),
              projectId,
              projectRelease: latestGitHubProjectRelease,
              async releaseNotes(version) {
                const release = await desktopReleases.publishedNotes(version);
                if (!release) return null;
                const units = speechUnits(release.notes.replace(/^#{1,6}\s+.*$/gm, ""), true);
                const spoken = units.filter((unit) => safeMemoryText(unit)).slice(0, 3).join(" ");
                return `Tot ${release.version}, from its published GitHub release. ${spoken ? spoken.slice(0, 700) : "There are no readable release notes."}`;
              },
              searchWeb: openAIVoiceWebSearch(() => voiceKey.read()?.key, pairing.instanceId, {
                async research(context, signal) {
                  const secret = (await readFile(chatProvider.rpc.runtime().secretFile, "utf8")).trim();
                  if (signal?.aborted || !mayUseDevice() || !sameVoiceCallBinding(voiceBinding(), binding) ||
                      store.get("coordinator-backend") === "paused") return null;
                  const threadId = binding.threadId;
                  const messageId = crypto.randomUUID();
                  const proof = totFactProof({ threadId: `voice-research:${threadId}`, messageId, text: context }, secret);
                  return chatProvider.rpc.request("server.voiceResearch", { threadId, messageId, context, proof }, { timeoutMs: 26_000, signal });
                },
              }),
            })
            : null;
          if (!voiceChat) {
            client.close(1008, "Voice access changed");
            queueMicrotask(closed);
            return { end: () => client.close() };
          }
          const call = startVoiceCall(client, voiceChat, config, {
            readKey: () => voiceKey.read()?.key,
            instanceId: pairing.instanceId,
          }, { onClose: closed, identity });
          if (device)
            pairing.stream(device, {
              end: () => call.end("This device’s access to Tot changed. Pair again to use voice."),
              once: (_event, callback) => client.once("close", callback),
            });
          return call;
        });
        return json(res, 201, { ticket, path: VOICE_SOCKET_PATH, protocol: VOICE_PROTOCOL });
      }
      if (url.pathname === "/api/voice/key") {
        res.setHeader("Cache-Control", "no-store");
        if (!deviceControls)
          return json(res, 403, { error: "Changing the voice key requires full control of Tot." });
        let input: Record<string, unknown>;
        try {
          input = await body(req, 4096);
        } catch {
          // Never echo a parser error: it can contain the submitted key.
          return json(res, 400, { error: "The voice key request could not be read." });
        }
        if (input.action === "status") return json(res, 200, voiceKey.status());
        if (input.action === "clear") return json(res, 200, voiceKey.clear());
        if (input.action !== "save") return json(res, 400, { error: "Choose status, save or clear." });
        try {
          return json(res, 200, voiceKey.save(input.key));
        } catch (error) {
          const invalid = error instanceof Error && error.message.startsWith("That doesn’t look like");
          return json(res, invalid ? 400 : 500, {
            error: invalid ? error.message : "Tot couldn’t save the voice key on this host.",
          });
        }
      }
      if (url.pathname === "/api/voice/settings") {
        res.setHeader("Cache-Control", "no-store");
        const selection = voiceModelSelection((await body(req, 4096)).model);
        if (selection === undefined)
          return json(res, 400, { error: "Choose GPT-Realtime 2.1 or the host default." });
        return json(res, 200, voiceSettings.save(selection));
      }
      if (url.pathname === "/api/browser-sign-in/answer" || url.pathname === "/api/secret/answer") {
        res.setHeader("Cache-Control", "no-store");
        const assertAccess = () => {
          if (hostControls) return;
          const device = pairing.devices().find((item) => item.deviceId === access.device?.deviceId);
          if (!pairing.active(device) || !device?.scopes.includes("approvals:answer"))
            throw new Error("This Tot client cannot answer private requests.");
        };
        try {
          assertAccess();
          const input = await body(req, 8192);
          if (url.pathname === "/api/secret/answer")
            return json(res, 200, await chatProvider.nativeMcp.answerSecret(input, assertAccess));
          return json(res, 200, await chatProvider.nativeMcp.browserSignIns.answer(input, assertAccess));
        } catch {
          // Never propagate a JSON parser or browser error that may contain a submitted value.
          return json(res, 422, { error: "This private sign-in answer could not be accepted." });
        }
      }
      if (url.pathname === "/api/photos") {
        const buffers = [];
        let size = 0;
        const limit = req.headers["content-type"]?.startsWith("image/")
          ? MAX_PHOTO_BYTES
          : 50 * 1024 * 1024;
        for await (const part of req) {
          size += part.length;
          if (size > limit)
            throw new Error(
              "This attachment exceeds Tot’s limit (10 MiB per prepared image, 50 MiB per file). Your draft is kept.",
            );
          buffers.push(part);
        }
        return json(
          res,
          201,
          await uploadPhoto(
            connections.current(),
            store,
            dataDir,
            req.headers["content-type"],
            decodeURIComponent(String(req.headers["x-tot-file-name"] ?? "photo")),
            Buffer.concat(buffers),
            provider.active() ? provider.session()?.id : null,
            access.device?.deviceId ?? null,
          ),
        );
      }
      if (url.pathname === "/api/prompt-stash")
        return json(res, 200, promptStash.apply(await body(req, MAX_PROMPT_STASH_BODY_BYTES)));
      if (url.pathname === "/api/act-as/picture") {
        const input = await body(req, 3_000_000);
        const match = /^data:(image\/[a-z]+);base64,(.+)$/.exec(String(input.dataUrl ?? ""));
        if (!match) return json(res, 400, { error: "Choose a PNG, JPEG, WebP or GIF picture." });
        return json(
          res,
          200,
          actAs.setPicture(input.id, match[1]!, Buffer.from(match[2]!, "base64")),
        );
      }
      if (url.pathname === "/api/ui-theme") {
        // Both the edited and original sheets may contain JSON-escaped characters.
        const input = await body(req, THEME_CSS_MAX * 12 + 1024);
        const { action } = input;
        if (action !== "set" && action !== "undo" && action !== "reset")
          return json(res, 400, { error: "Choose set, undo or reset." });
        if (action === "set" && input.original !== uiThemeCss(store))
          return json(res, 409, {
            error: "The saved style changed. Reopen the editor to use the latest version.",
          });
        return json(res, 200, uiThemeCommand(store, input));
      }
      const input = await body(req);
      if (url.pathname === "/api/groups") {
        const { action, id } = input;
        const writes = ["create", "update", "delete", "post", "postPhotos", "stop"].includes(String(action));
        if (writes && access.device && !access.device.scopes.includes("chat:write"))
          return json(res, 403, { error: "Group chats require access to chat." });
        try {
          if (action === "list") return json(res, 200, { groups: groupRooms.list() });
          if (action === "read" && typeof id === "string")
            return json(res, 200, groupRooms.read(id, input.includeHistory === true ? Infinity : undefined));
          if (action === "create") return json(res, 200, groupRooms.create(input.name, input.memberIds, input.projectBotId, input.goal));
          if (action === "update" && typeof id === "string")
            return json(res, 200, groupRooms.update(id, { name: input.name, memberIds: input.memberIds, projectBotId: input.projectBotId, goal: input.goal, closed: input.closed }));
          if (action === "delete" && typeof id === "string") return json(res, 200, groupRooms.delete(id));
          if (action === "stop" && typeof id === "string") return json(res, 200, groupRooms.stop(id));
          // Older hosts ignore extra fields on plain posts. A distinct action prevents
          // a caption being accepted while the photos are silently dropped.
          if ((action === "post" || action === "postPhotos") && typeof id === "string") {
            if (action === "postPhotos" && (!Array.isArray(input.photos) || !input.photos.length))
              throw new Error("Attach at least one photo.");
            const message = groupRooms.post(id, input.text, input.messageId, input.photos === undefined ? undefined : {
              ids: input.photos, sessionId: chatProvider.requireSession().id, deviceId: access.device?.deviceId ?? null,
            }, input.replyToId);
            sendChatUpdate("threads");
            return json(res, 200, { message });
          }
        } catch (error) {
          return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return json(res, 400, { error: "Choose a group chat action." });
      }
      if (url.pathname === "/api/review") {
        const { action } = input;
        const decides = action === "approve" || action === "reject" || action === "reopen";
        if (decides && access.device && !access.device.scopes.includes("approvals:answer"))
          return json(res, 403, { error: "Reviewing pull requests requires approval access." });
        if (action === "proof" && access.device && !access.device.scopes.includes("chat:write"))
          return json(res, 403, { error: "Asking for proof requires access to chat." });
        const ref = input.ref as { projectId?: unknown; host?: unknown; repository?: unknown; number?: unknown } | undefined;
        const exact = ref && typeof ref.projectId === "string" && typeof ref.repository === "string" &&
          typeof ref.number === "number" && Number.isSafeInteger(ref.number) && ref.number > 0
          ? { projectId: ref.projectId, repository: ref.repository, number: ref.number,
            ...(typeof ref.host === "string" ? { host: ref.host } : {}) }
          : null;
        try {
          if (action === "list") {
            const key = JSON.stringify([chatProvider.rpc.runtime().environmentId, pullRevision]);
            return json(res, 200, await sharedReviewList(key, () => reviewQueue.list()));
          }
          if (action === "activity") {
            const environment = chatProvider.rpc.runtime().environmentId;
            const projects = t3.catalog()?.projects.map(project => project.id) ?? [];
            return json(res, 200, await sharedReviewActivity(JSON.stringify([environment, pullRevision, projects]),
              () => reviewQueue.activity(environment, projects)));
          }
          if (!exact) return json(res, 400, { error: "Choose a pull request." });
          if (action === "read") return json(res, 200, await reviewQueue.read(exact));
          if (action === "approve") return json(res, 200, await reviewQueue.approve(exact, input.headSha, input.override === true));
          if (action === "reject")
            return json(res, 200, await reviewQueue.reject(exact, input.headSha, input.feedback, { comment: input.comment !== false }));
          if (action === "proof") return json(res, 200, await reviewQueue.requestProof(exact, input.note));
          if (action === "reopen") return json(res, 200, await reviewQueue.reopen(exact, input.headSha));
        } catch (error) {
          return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return json(res, 400, { error: "Choose a review action." });
      }
      if (url.pathname === "/api/persona-chat/read") {
        const { environmentId, threadId, messageId } = input;
        if (typeof environmentId !== "string" || typeof threadId !== "string" ||
            typeof messageId !== "string" || threadId.length > 512 || messageId.length > 512)
          return json(res, 400, { error: "Choose the exact conversation and reply." });
        return json(res, 200, { read: personaThreads.markReplyRead(environmentId, threadId, messageId) });
      }
      if (url.pathname === "/api/in-flight") {
        const { action, id, revision, environmentId } = input;
        if ((action !== "dismiss" && action !== "prepare-retry") ||
            typeof id !== "string" || !id || id.length > 512 ||
            typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision) ||
            typeof environmentId !== "string" || !environmentId || environmentId.length > 512)
          return json(res, 400, { error: "Choose a current In flight item and action." });
        if (action === "dismiss" && !deviceControls)
          return json(res, 403, { error: "Dismissal requires full control of Tot." });
        if (action === "prepare-retry" && access.device && !access.device.scopes.includes("chat:write"))
          return json(res, 403, { error: "Preparing a retry requires access to project chat." });
        const { environment, routes } = attentionScope();
        const result = manageInFlight(store, pendingInputs.view(), environment, routes, {
          action, id, revision, environmentId,
        });
        if (result.kind === "dismissed") notify(["work"]);
        return json(res, 200, result);
      }
      const orderedPersona = url.pathname === "/api/persona-chat/message";
      const orderedPrivate = orderedPersona || url.pathname === "/api/project-chat/message";
      if (input.orderedDelivery === true && (url.pathname === "/api/message" || orderedPrivate)) {
        const id = orderedPrivate ? input.messageId : input.id;
        const validId = (value: unknown): value is string =>
          typeof value === "string" && /^[a-zA-Z0-9-]{16,80}$/.test(value);
        const after = input.afterMessageId;
        if (!validId(id) || (after !== undefined && (!validId(after) || after === id)) ||
            (orderedPrivate && (typeof input.id !== "string" || input.id.length > 256)) ||
            (orderedPersona && input.threadId !== undefined &&
             (typeof input.threadId !== "string" || !input.threadId || input.threadId.length > 512)))
          return json(res, 400, { error: "Invalid ordered chat delivery." });
        const session = chatProvider.session();
        const scope = JSON.stringify([session?.id, session?.epoch]);
        const key = (message: string) => JSON.stringify([access.device?.deviceId ?? null,
          url.pathname, orderedPrivate ? input.id : null, orderedPersona ? input.threadId ?? null : null, message]);
        const predecessor = typeof after === "string" ? key(after) : undefined;
        finishOrder = chatIntakeOrder.start(key(id), scope, predecessor);
        if (predecessor) {
          await chatIntakeOrder.wait(predecessor, scope);
          const current = chatProvider.session();
          if (current?.id !== session?.id || current?.epoch !== session?.epoch)
            return json(res, 409, { error: "The conversation changed. Retry in the current conversation." });
          if (access.device) {
            const device = pairing.devices().find((item) => item.deviceId === access.device!.deviceId);
            if (!pairing.active(device) || !device?.scopes.includes("chat:write"))
              return json(res, 403, { error: "Chat access changed." });
          }
        }
      }
      if (url.pathname === "/api/prompt-stash/file")
        return json(res, 200, await stashFile(chatProvider, store, promptStash, input));
      if (url.pathname === "/api/terminals/stop") {
        if (!deviceControls)
          return json(res, 403, { error: "Stopping a terminal requires full control access." });
        return json(res, 200, await chatProvider.terminals.stop(input.threadId, input.terminalId));
      }
      if (url.pathname === "/api/usage/refresh" || url.pathname === "/api/usage/redeem") {
        if (!deviceControls)
          return json(res, 403, { error: "Managing account limits requires full control access." });
        if (url.pathname.endsWith("/refresh")) {
          await chatProvider.rpc.request("server.refreshProviders", { fresh: input.fresh !== false });
          return json(res, 200, { ok: true });
        }
        const config = await readUsageConfig(chatProvider);
        const account = collectLimitAccounts(
          limitsSnapshot(config.providers, config.usageLimitSources),
        ).find((entry) => entry.key === input.account && resetCreditKey(entry) === input.creditId);
        if (!account?.redeem || typeof input.creditId !== "string")
          return json(res, 409, {
            error: "This reset credit changed. Refresh the account before continuing.",
          });
        return json(
          res,
          200,
          await chatProvider.rpc.request("provider.consumeResetCredit", account.redeem, {
            mutation: true,
          }),
        );
      }
      const projectChat = url.pathname === "/api/project-chat/message" || url.pathname === "/api/project-chat/photo-message";
      const personaChat = url.pathname === "/api/persona-chat/message" || url.pathname === "/api/persona-chat/photo-message";
      const directConversation = projectChat || personaChat;
      if (directConversation || url.pathname === "/api/act-as/message" || url.pathname === "/api/act-as/photo-message") {
        // A message to a persona: recorded in the conversation for Tot to see, then delivered
        // straight to the persona's thread. Tot takes no turn for it.
        const persona = actAs.recipient(input.id);
        if (projectChat && !persona.projectBot)
          return json(res, 400, { error: "Choose a project conversation." });
        if (personaChat && persona.projectBot)
          return json(res, 400, { error: "Choose a saved persona." });
        const text = typeof input.text === "string" ? input.text.trim() : "";
        const messageId =
          typeof input.messageId === "string" && /^[a-zA-Z0-9-]{16,80}$/.test(input.messageId)
            ? input.messageId
            : null;
        if (!text || text.length > 20000 || !messageId)
          return json(res, 400, { error: "Write a message for the persona." });
        const participantIds = input.participants ?? [];
        if (
          !Array.isArray(participantIds) ||
          participantIds.some((id) => typeof id !== "string") ||
          (participantIds.length && !persona.projectBot)
        )
          return json(res, 400, { error: "Choose saved personas for this project message." });
        const participants = [...new Set(participantIds)].map((id) => actAs.get(id));
        if (
          input.replyTo !== undefined &&
          (typeof input.replyTo !== "string" || !input.replyTo || input.replyTo.length > 512)
        )
          return json(res, 400, {
            error: "The original reply is unreadable. Your draft is retained.",
          });
        if (personaChat && input.threadId !== undefined &&
            (typeof input.threadId !== "string" || !actAs.threadIdsOf(persona.id).includes(input.threadId)))
          return json(res, 400, { error: "That thread does not belong to this persona." });
        const explicitThread = personaChat && typeof input.threadId === "string" ? input.threadId : undefined;
        const threadId = typeof input.replyTo === "string"
          ? await personaThreads.replyThread(persona.id, input.replyTo)
          : explicitThread;
        if (explicitThread && threadId !== explicitThread)
          return json(res, 400, { error: "Choose a message in this persona conversation." });
        let attachments = (
          Array.isArray(input.attachments) ? input.attachments : []
        ) as ChatMessage["attachments"];
        let context: NonNullable<ChatMessage["context"]> | undefined;
        if (input.context !== undefined) {
          if (
            !isRecord(input.context) ||
            input.context.version !== 1 ||
            !Array.isArray(input.context.records) ||
            input.context.records.length > 20 ||
            JSON.stringify(input.context).length > 20000
          )
            return json(res, 400, {
              error: "The reply context is unreadable. Your draft is retained.",
            });
          context = { version: 1, records: input.context.records };
        }
        if (url.pathname.endsWith("/photo-message")) {
          const session = chatProvider.session();
          if (
            !session ||
            !chatProvider.active() ||
            !Array.isArray(input.photos) ||
            !input.photos.length
          )
            return json(res, 409, {
              error: "Reconnect to the conversation and attach the photos again.",
            });
          const ids = input.photos;
          const owner = JSON.stringify([
            session.id,
            session.environmentId,
            session.threadId,
            access.device?.deviceId,
            persona.id,
            text,
            input.replyTo,
            ids,
          ]);
          const checkSession = () => {
            const current = chatProvider.session();
            if (
              !chatProvider.active() ||
              !current ||
              current.id !== session.id ||
              current.epoch !== session.epoch ||
              current.threadId !== session.threadId ||
              chatProvider.rpc.runtime().environmentId !== session.environmentId
            )
              throw new Error(
                "The conversation changed. Reconnect before delivering this message.",
              );
          };
          checkSession();
          const photos = store.transaction(() => {
            const key = `persona-photo-intake:${messageId}`;
            const accepted = store.get<string>(key);
            if (accepted !== null) {
              if (accepted !== owner)
                throw new Error("This message already has a different recipient or attachments.");
              return ids.map((id) => {
                const photo = store.get(`photo:${id}`);
                if (!photo || photo.claimed !== messageId)
                  throw new Error("The saved photo binding changed.");
                return photo;
              });
            }
            if (
              store.get(`message-photos:${messageId}`) ||
              store.all("messages", "id=?", messageId).length
            )
              throw new Error("This message already has a different delivery receipt.");
            const picked = pendingPhotos(store, ids, t3, session.id);
            if (picked.some((photo) => photo.providerSessionId !== session.id))
              throw new Error("These files belong to another conversation.");
            store.set(key, owner);
            store.set(
              `message-photos:${messageId}`,
              picked.map((photo) => photo.id),
            );
            for (const photo of picked)
              store.set(`photo:${photo.id}`, { ...photo, claimed: messageId });
            return picked;
          });
          attachments = [];
          for (const photo of photos) {
            checkSession();
            // Keep upload order and stop at the first failed receipt. Retries reuse Tot's upload IDs.
            attachments.push(
              (await chatProvider.rpc.upload(photo, session.id)) as NonNullable<
                ChatMessage["attachments"]
              >[number],
            );
          }
          checkSession();
        }
        if (persona.projectBot || personaChat) {
          const session = chatProvider.requireSession();
          const key = `project-bot-input:${messageId}`;
          // Preserve the original recipient, participants and device on outbox retry.
          const identity = JSON.stringify([
            session.id,
            session.epoch,
            session.environmentId,
            access.device?.deviceId,
            persona.id,
            text,
            input.replyTo,
            participantIds,
            attachments,
            context,
            ...(projectChat ? ["project-chat"] : personaChat ? ["persona-chat", explicitThread ?? null] : []),
          ]);
          store.transaction(() => {
            const saved = store.get<string>(key);
            if (saved !== null && saved !== identity)
              throw new Error("This message already has a different conversation delivery receipt.");
            if (saved === null) {
              if (store.get(`act-as-delivered:${messageId}`))
                throw new Error("This message already has a different recipient.");
              bindChatWindow(messageId, input, access);
              store.set(key, identity);
            }
          });
        } else {
          if (store.get(`project-bot-input:${messageId}`))
            throw new Error("This message already belongs to a direct conversation.");
          bindChatWindow(messageId, input, access);
        }
        if (!directConversation) {
          const note = JSON.stringify({ invoke: persona.id, name: persona.name }).replaceAll(
            "<",
            "\\u003c",
          );
          const recorded = await chatProvider.recordFact({
            messageId,
            text: `${text}\n\n<tot-act-as>${note}</tot-act-as>`,
            attachments,
            // Retry context facts without reusing a rejection from the old pre-verification decoder.
            attempt: context ? 2 : 1,
            role: "user",
            ...(context ? { context } : {}),
          });
          if (!recorded) return json(res, 409, { error: "Tot Chat is not connected yet." });
        }
        const delivery = await personaThreads.send(persona.id, text, messageId, messageId, attachments, {
          context, threadId, participants, projectConversation: directConversation, directComposer: directConversation,
        });
        orderedAccepted = delivery.delivered;
        if (delivery.delivered) sendChatUpdate(directConversation ? "threads" : "both");
        return json(res, 200, delivery);
      }
      if (url.pathname === "/api/project-chat/model")
        return json(res, 200, personaThreads.setProjectModel(input.id, input.model));
      if (url.pathname === "/api/act-as") {
        if (!["save", "delete"].includes(String(input.action)))
          return json(res, 400, { error: "Save or delete an Act As persona." });
        return json(res, 200, actAs.command(input));
      }
      if (url.pathname === "/api/routines") {
        if (
          !["update", "pause", "resume", "delete"].includes(String(input.action)) ||
          typeof input.id !== "string"
        )
          return json(res, 400, {
            error: "Choose a routine to edit, pause, resume or delete.",
          });
        if (input.action === "update") {
          if (!deviceControls)
            return json(res, 403, { error: "Editing requires full control access." });
          const allowed = ["id", "action", "title", "prompt", "timeZone", "schedule"];
          if (Object.keys(input).some((key) => !allowed.includes(key)))
            return json(res, 400, { error: "Unsupported routine edit." });
        }
        const commit = await routines.prepareCommand(
          input,
          `device:${access.device?.deviceId ?? "local"}`,
        );
        return json(res, 200, commit());
      }
      if (url.pathname === "/api/tasks/events") {
        if (!deviceControls || typeof input.taskId !== "string")
          return json(res, 403, { error: "Task event settings require full control access." });
        return json(res, 200, configureTaskEvents(store, input.taskId, input.policy));
      }
      if (url.pathname === "/api/routines/webhook") {
        const routine = deviceControls && typeof input.id === "string"
          ? routines.list().find((item) => item.id === input.id)
          : undefined;
        const kind = routine && routineWebhookKind(routine);
        if (!routine || !kind)
          return json(res, 403, { error: "Choose a webhook routine with full control access." });
        if (input.expectedEvent !== undefined && input.expectedEvent !== kind)
          return json(res, 409, { error: "The routine’s trigger changed. Open its setup again." });
        res.setHeader("Cache-Control", "no-store");
        return json(res, 200, kind === "webhook"
          ? rotateRoutineWebhook(store, routine.id)
          : rotateGitHubRoutineWebhook(store, routine.id));
      }
      if (url.pathname === "/api/linked-host-update-stage" || url.pathname === "/api/host-app-update-stage") {
        if (!deviceControls) return json(res, 403, { error: "Full control is required." });
        const { id, action, instanceId, version, requestId, snapshot } = input;
        if (typeof instanceId !== "string" || typeof version !== "string" ||
          (action !== "prepare" && action !== "commit" && action !== "cancel") ||
          (action !== "prepare" && (typeof requestId !== "string" || !requestId)))
          return json(res, 400, { error: "Choose an exact computer, release and staging action." });
        if (url.pathname === "/api/linked-host-update-stage") {
          if (typeof id !== "string")
            return json(res, 400, { error: "Choose a linked computer." });
          return json(res, 200, await hostLinks.hostUpdate(id, {
            instanceId, version, action,
            ...(typeof requestId === "string" ? { requestId } : {}),
            ...(snapshot !== undefined ? { snapshot } : {}),
          }));
        }
        if (instanceId !== pairing.instanceId)
          return json(res, 409, { error: "The selected Tot host changed. Check the computer again." });
        return json(res, 200, publishHostUpdate(await hostAppUpdates.stage(action, version, requestId, snapshot)));
      }
      if (url.pathname === "/api/linked-host-updates") {
        if (!deviceControls) return json(res, 403, { error: "Full control is required." });
        if (typeof input.id !== "string" || typeof input.instanceId !== "string" || typeof input.version !== "string")
          return json(res, 400, { error: "Choose a linked computer and an exact version." });
        return json(res, 200, await hostLinks.hostUpdate(input.id, {
          instanceId: input.instanceId, version: input.version,
          ...(input.snapshot !== undefined ? { snapshot: input.snapshot } : {}),
        }));
      }
      if (url.pathname === "/api/host-app-update") {
        if (input.action === "controller") {
          if (!hostControls)
            return json(res, 403, { error: "Only the local hosting desktop can own its updater." });
          return json(res, 200, publishHostUpdate(hostAppUpdates.controller(input)));
        }
        if (!deviceControls)
          return json(res, 403, { error: "Updating Tot requires full control access." });
        if (input.instanceId !== pairing.instanceId)
          return json(res, 409, {
            error: "The selected Tot host changed. Recheck its update before continuing.",
          });
        return json(
          res,
          200,
          publishHostUpdate(await hostAppUpdates.request(input.version, input.latest === true, input.snapshot)),
        );
      }
      if (url.pathname === "/api/host-app-update-policy") {
        if (!deviceControls)
          return json(res, 403, {
            error: "Changing update recovery requires full control access.",
          });
        if (input.instanceId !== pairing.instanceId || typeof input.enabled !== "boolean")
          return json(res, 409, { error: "Recheck this hosting computer's update settings." });
        if (hostAppUpdates.view().request?.phase.match(/^(queued|downloading|committing|installing)$/))
          return json(res, 409, {
            error: "Wait for the current update before changing recovery settings.",
          });
        const config = await chatProvider.rpc.config();
        if (!hostUpdatePolicy(config).available)
          return json(res, 409, {
            error: "Update this host while idle before enabling thread recovery.",
          });
        await chatProvider.rpc.request(
          "server.updateSettings",
          {
            patch: { continueThreadsAfterServerUpdate: input.enabled },
          },
          { mutation: true },
        );
        return json(res, 200, {
          instanceId: pairing.instanceId,
          ...hostUpdatePolicy(await chatProvider.rpc.config()),
        });
      }
      const environmentResult = await handleEnvironmentRequest(
        "POST",
        url.pathname,
        input,
        url.searchParams,
        environmentContext,
      );
      if (environmentResult && "body" in environmentResult)
        return json(res, environmentResult.status, environmentResult.body);
      if (url.pathname === "/api/push/native")
        return json(res, 200, push.native.register(access.device?.deviceId, input));
      if (url.pathname === "/api/push/native/live-activity") {
        const result = push.native.liveActivities.register(access.device?.deviceId, input);
        // A fresh reading applies at once; otherwise the next refresh covers the new activity.
        if (agentsCache && Date.now() - Date.parse(agentsCache.checkedAt) < 4000)
          void followLiveActivities(agentsCache);
        return json(res, 200, result);
      }
      if (url.pathname === "/api/push/native/focus") {
        push.native.focus(access.device?.deviceId, input.focused === true);
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/chat/bootstrap") {
        if (!chatProvider.active() || !chatProvider.session())
          return json(res, 200, { native: false });
        const browser = await nativeWeb.bootstrap(req, res, access),
          session = chatProvider.session();
        if (
          browser.environmentId !== session?.environmentId ||
          browser.threadId !== session?.threadId
        )
          throw new Error("Tot’s conversation changed while opening. Reload to reconnect.");
        let client = null,
          workAreaError = null;
        try {
          client = workArea.register(
            { visible: input.visible === true, nativePreview: input.nativePreview === true },
            access,
          );
        } catch (error) {
          workAreaError = errorMessage(error);
        }
        return json(res, 200, {
          native: true,
          ...browser,
          shell: stateFeed.projector.nativeBootstrap(session),
          client,
          workAreaError,
        });
      }
      if (url.pathname === "/api/chat/browser-session")
        return json(res, 200, await nativeWeb.bootstrap(req, res, access));
      if (url.pathname === "/api/chat/input-client")
        return json(res, 200, nativeWeb.associateInput(req, input, access, workArea));
      if (url.pathname === "/api/machines/network") {
        if (!deviceControls)
          return json(res, 403, { error: "Configuring Tailscale requires full control." });
        if (networkBusy)
          return json(res, 409, { error: "Tailscale setup is already in progress." });
        if (
          typeof input.enabled !== "boolean" ||
          typeof input.port !== "number" ||
          (input.mode !== undefined && input.mode !== "embedded" && input.mode !== "system")
        )
          return json(res, 400, {
            error: "Choose whether to enable Tailscale and its HTTPS port.",
          });
        const previous = store.get("private-network");
        const mode = input.mode ?? "system";
        if (
          previous?.enabled &&
          (previous.port !== input.port || (previous.mode ?? "system") !== mode)
        )
          return json(res, 409, {
            error: "Turn off the current Tot listener before changing its connection mode or port.",
          });
        if (process.env.TOT_PUBLIC_ORIGIN)
          return json(res, 409, {
            error:
              "This host uses TOT_PUBLIC_ORIGIN. Manage its existing Tailscale listener outside Tot, or remove that override before using automatic setup.",
          });
        networkBusy = true;
        try {
          pairing.requireRemoteDevices = true;
          if (mode === "embedded") {
            const deviceName =
              typeof input.hostname === "string"
                ? input.hostname.trim()
                : (previous?.hostname ?? tailnetHostname(pairing.instanceId));
            if (input.port !== 443 || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceName))
              return json(res, 400, {
                error:
                  "Use port 443 and a device name with 1–63 lowercase letters, numbers or hyphens.",
              });
            if (previous?.enabled && previous.hostname !== deviceName)
              return json(res, 409, {
                error:
                  "Turn off private networking before changing Tot’s device name. A new address requires pairing devices again.",
              });
            if (input.enabled) builtinTailnet.start(deviceName);
            else await builtinTailnet.stop();
            store.set("private-network", {
              mode,
              hostname: deviceName,
              port: 443,
              enabled: input.enabled,
              endpoint: previous?.mode === mode ? previous.endpoint : origin,
            });
            if (!input.enabled) setNetworkOrigin(origin);
          } else {
            const endpoint = await privateNetwork.configure(input.enabled, input.port);
            store.set("private-network", {
              endpoint,
              port: input.port,
              enabled: input.enabled,
              mode,
            });
            setNetworkOrigin(input.enabled ? endpoint : origin);
          }
          return json(res, 200, { ok: true });
        } finally {
          networkBusy = false;
        }
      }
      if (url.pathname === "/api/host-links/connect" || url.pathname === "/api/host-links/remove") {
        if (!deviceControls)
          return json(res, 403, { error: "Managing Tot host links requires full control access." });
        const assertGrant = () => {
          if (
            access.device &&
            !pairing.active(
              pairing.devices().find((device) => device.deviceId === access.device!.deviceId),
            )
          )
            throw new Error("This Tot device grant was revoked.");
        };
        const result = url.pathname.endsWith("/connect")
          ? await hostLinks.connect(input.link, assertGrant)
          : await hostLinks.remove(String(input.id));
        return json(res, 200, result);
      }
      if (url.pathname === "/api/machines/invite" || url.pathname === "/api/machines/revoke") {
        if (!deviceControls)
          return json(res, 403, {
            error: "Pair and manage devices from a Tot client with full control access.",
          });
        return json(
          res,
          200,
          url.pathname.endsWith("/invite")
            ? pairing.approve({ ...input, origin: input.origin })
            : input.code
              ? pairing.cancel(input.code)
              : pairing.revoke(input.deviceId),
        );
      }
      if (url.pathname === "/api/pending-input/answer")
        return json(
          res,
          200,
          await pendingInputs.respond({
            ...strings(input, ["key", "schemaHash"]),
            answers: input.answers,
          }),
        );
      if (url.pathname === "/api/worktree-cleanup/answer") {
        const assertAccess = () => {
          if (hostControls) return;
          const device = pairing
            .devices()
            .find((item) => item.deviceId === access.device?.deviceId);
          if (!pairing.active(device) || !device?.scopes.includes("approvals:answer"))
            throw new Error("This Tot client cannot answer worktree cleanup requests.");
        };
        assertAccess();
        const session = chatProvider.session();
        if (!session || typeof input.id !== "string" || typeof input.remove !== "boolean")
          return json(res, 400, { error: "Select Yes or No on an active cleanup card." });
        return json(
          res,
          200,
          await chatProvider.nativeMcp.worktreeCleanup.answer(
            input.id,
            session.id,
            input.remove,
            assertAccess,
          ),
        );
      }
      if (url.pathname === "/api/photo/discard") {
        await discardPhoto(
          t3,
          store,
          strings(input, ["id"]).id,
          provider.active() ? provider.session()?.id : null,
        );
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/photo/adopt")
        return json(res, 200, await nativeWeb.adoptAttachment(req, input));
      if (url.pathname === "/api/connect")
        throw new Error(
          "Projects are owned by Tot. Add or import a project in Settings → Projects.",
        );
      if (url.pathname === "/api/projects/pin") {
        if (typeof input.id !== "string" || typeof input.pinned !== "boolean")
          return json(res, 400, { error: "Choose a project and a pin state." });
        const environment = store.get("chat-t3-runtime")?.environmentId;
        const bot = actAs.projectBots().find((project) => project.id === input.id);
        if (!environment || !bot?.projectId)
          return json(res, 404, { error: "Project is unavailable on this host." });
        if (setProjectPinned(store, environment, bot.projectId, input.pinned)) {
          actAs.changed();
          notify(["agents"]);
        }
        return json(res, 200, { ok: true, pinned: input.pinned });
      }
      if (url.pathname === "/api/projects/opened") {
        const environmentId = store.get("chat-t3-runtime")?.environmentId;
        const project = actAs.projectBots().find((bot) =>
          input.id ? bot.id === input.id :
            environmentId === input.environmentId && bot.projectId === input.projectId
        );
        if (!project?.projectId || !environmentId)
          return json(res, 404, { error: "Project is unavailable on this host." });
        // Older clients still report opens. Acknowledge them without changing recency.
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/projects/group") {
        if (!deviceControls) return json(res, 403, { error: "Grouping repositories requires control access." });
        const result = await projects.group(strings(input, ["title"]).title, input.projectIds);
        notify(["discovery", "agents"]);
        return json(res, 200, result);
      }
      if (url.pathname === "/api/projects/add") {
        if (!deviceControls)
          return json(res, 403, { error: "Adding a project requires control access." });
        const result = await projects.add(strings(input, ["workspaceRoot"], ["title"]));
        notify(["discovery", "agents"]);
        return json(res, 200, result);
      }
      if (url.pathname === "/api/projects/create-workspace") {
        if (!deviceControls) return json(res, 403, { error: "Creating a project requires control access." });
        const { title, requestId } = strings(input, ["title", "requestId"]);
        const result = await projects.createWorkspace(title, requestId);
        notify(["discovery", "agents"]);
        return json(res, 200, result);
      }
      if (url.pathname === "/api/projects/context") {
        if (!deviceControls) return json(res, 403, { error: "Project context requires control access." });
        const { projectId } = strings(input, ["projectId"]);
        const environmentId = store.get("chat-t3-runtime")?.environmentId;
        if (!environmentId || !actAs.projectBots().some((project) => project.projectId === projectId))
          return json(res, 404, { error: "This project is unavailable on this host." });
        if (input.change === undefined)
          return json(res, 200, projectContext(store, environmentId, projectId));
        return json(res, 200, editProjectContext(store, environmentId, projectId, input.change));
      }
      if (url.pathname === "/api/projects/browse") {
        if (!deviceControls)
          return json(res, 403, { error: "Browsing folders requires control access." });
        return json(
          res,
          200,
          await browseFolders(typeof input.path === "string" ? input.path : ""),
        );
      }
      if (url.pathname === "/api/projects/import") {
        if (!deviceControls)
          return json(res, 403, { error: "Importing projects requires control access." });
        const result = await projects.importProjects();
        store.set("tot-project-import-completed", result);
        notify(["discovery", "agents"]);
        return json(res, 200, result);
      }
      if (url.pathname === "/api/projects/preferences") {
        if (!deviceControls) return json(res, 403, { error: "Project settings require full control." });
        const { projectId } = strings(input, ["projectId"]);
        if (input.change !== undefined && !isRecord(input.change)) return json(res, 400, {error: "Invalid project change."});
        const profile = await projects.preferences(projectId, input.change);
        if (input.change) notify(["discovery", "agents"]);
        return json(res, 200, profile);
      }
      if (url.pathname === "/api/projects/inspect") {
        if (!deviceControls)
          return json(res, 403, { error: "Managing projects requires control access." });
        return json(res, 200, await projects.inspect(strings(input, ["projectId"]).projectId));
      }
      if (url.pathname === "/api/projects/delete") {
        if (!deviceControls)
          return json(res, 403, { error: "Deleting a project requires control access." });
        const result = await projects.delete(strings(input, ["projectId", "confirmTitle"]));
        notify(["discovery", "agents"]);
        return json(res, 200, result);
      }
      if (url.pathname === "/api/projects/storage-review") {
        if (!deviceControls) return json(res, 403, { error: "Reviewing storage requires full control." });
        const { projectId } = strings(input, ["projectId"]);
        const paths = input.paths;
        if (input.preview !== true && (input.preview !== false || !Array.isArray(paths) ||
          !paths.length || paths.length > 1000 || !paths.every(p => typeof p === "string" && p.length <= 4096)))
          return json(res, 400, { error: "Select the worktrees to remove." });
        return json(res, 200, await projects.cleanStorage(projectId, {
          preview: input.preview === true, paths: input.preview === true ? [] : paths as string[],
        }));
      }
      if (url.pathname === "/api/projects/clean-storage") {
        if (!deviceControls)
          return json(res, 403, { error: "Cleaning project storage requires control access." });
        return json(res, 200, await projects.cleanStorage(strings(input, ["projectId"]).projectId));
      }
      if (url.pathname === "/api/projects/import/disconnect") {
        if (!deviceControls)
          return json(res, 403, { error: "Disconnecting T3 Code requires control access." });
        return json(res, 200, projects.disconnectImport());
      }
      if (url.pathname === "/api/projects/import/connect") {
        if (!deviceControls)
          return json(res, 403, { error: "Importing projects requires control access." });
        return json(
          res,
          200,
          await projects.beginImport(
            strings(input, ["endpoint"]).endpoint,
            `${publicOrigin}/auth/projects/callback`,
          ),
        );
      }
      if (url.pathname === "/api/discover") {
        // The primary T3 and the remote computers are discovered together.
        await Promise.all([t3.discover(), connections.discoverEnvironments()]);
        if (connections.current() !== t3) await connections.current().discover();
        const data = connections.discovery();
        store.set("connectionError", null);
        engine.recover();
        notify();
        return json(res, 200, data);
      }
      if (url.pathname === "/api/hapstack/check") {
        void hapstackUpdates.check();
        return json(res, 202, hapstackUpdates.view());
      }
      if (url.pathname === "/api/memory/fact") return json(res, 200, isRecord(input) && input.action ? changeMemory(store, input) : correctFact(store, input));
      if (url.pathname === "/api/memory/forget") return json(res, 200, forgetFromSettings(store, input));
      if (url.pathname === "/api/memory/journal/forget")
        return json(res, 200, forgetJournalEntry(store, input));
      if (url.pathname === "/api/profile/name") {
        // A name set in Settings is an explicit correction: Tot's own guesses can't replace it,
        // but asking Tot in chat to use a different name still updates it.
        const name = typeof input.name === "string" ? input.name.trim() : "";
        if (!name || name.length > 80 || /[\n\r]/.test(name))
          return json(res, 400, { error: "Enter the name Tot should call you." });
        rememberFact(store, {
          key: "owner.name",
          category: "profile",
          value: name,
          source: { kind: "correction", reference: "settings:general" },
        });
        return json(res, 200, { name: rememberedOwnerName(store) });
      }
      if (url.pathname === "/api/preferences") {
        const stored = store.get("preferences");
        const p = {
          nickname: botName(store),
          ...(stored ?? { hapstack: true, nickname: "Tot", motion: true }),
          ...input,
        };
        // Saved values from older versions fall back to a current choice; a bad request is still rejected.
        const companion = resolveCompanionSave(stored, input);
        if (
          typeof p.hapstack !== "boolean" ||
          typeof p.motion !== "boolean" ||
          !companion ||
          !validBotName(p.nickname)
        )
          throw new Error("Choose a Tot appearance and a name of up to 32 characters.");
        const theme = p.theme ?? store.get("preferences")?.theme ?? "system";
        if (!["system", "light", "dark"].includes(theme))
          throw new Error("Choose System, Light or Dark appearance.");
        // A saved theme this host no longer knows shows Tot; a bad request is still rejected.
        const palettes = resolveThemePairSave(stored, input);
        if (!palettes) throw new Error("Choose one of Tot's themes.");
        const customInstructions =
          p.customInstructions ?? store.get("preferences")?.customInstructions ?? "";
        if (typeof customInstructions !== "string" || customInstructions.length > 6000)
          throw new Error("Custom instructions must be at most 6,000 characters.");
        const detailedReplies = p.detailedReplies ?? false;
        const progressUpdates = p.progressUpdates ?? true;
        const promptSuggestions = p.promptSuggestions ?? true;
        if (
          typeof detailedReplies !== "boolean" ||
          typeof progressUpdates !== "boolean" ||
          typeof promptSuggestions !== "boolean"
        )
          throw new Error("Choose whether to enable detailed replies and progress updates.");
        // The backend generates suggestions only while its setting is on; save it there first.
        if (promptSuggestions !== (stored?.promptSuggestions ?? true))
          await chatProvider.rpc.request("server.updateSettings", {
            patch: { promptSuggestionsEnabled: promptSuggestions },
          });
        const favoriteModels = p.favoriteModels ?? store.get("preferences")?.favoriteModels ?? [];
        const workerModel = input.workerModel === undefined
          ? stored?.workerModel
          : workerModelPreference(input.workerModel, chatProvider.composerCatalog()?.providers ?? []);
        const projectBotModel = input.projectBotModel === undefined
          ? p.projectBotModel ?? null
          : personaThreads.validateProjectModel(input.projectBotModel);
        if (
          !Array.isArray(favoriteModels) ||
          favoriteModels.length > 100 ||
          favoriteModels.some(
            (m) =>
              !m ||
              typeof m.providerId !== "string" ||
              typeof m.modelId !== "string" ||
              !m.providerId ||
              !m.modelId ||
              m.providerId.length > 300 ||
              m.modelId.length > 300,
          )
        )
          throw new Error("Choose up to 100 model favorites.");
        const uniqueFavorites = [
          ...new Map(
            favoriteModels.map((m) => [
              `${m.providerId}\0${m.modelId}`,
              { providerId: m.providerId, modelId: m.modelId },
            ]),
          ).values(),
        ];
        const previousInstructions = stored?.customInstructions ?? "";
        if (previousInstructions.trim() && previousInstructions !== customInstructions)
          store.set(
            "instruction-history",
            [
              { text: previousInstructions, replacedAt: new Date().toISOString() },
              ...(store.get("instruction-history") ?? []),
            ].slice(0, 20),
          );
        store.set("preferences", {
          hapstack: p.hapstack,
          ...companion,
          nickname: p.nickname,
          motion: p.motion,
          theme,
          lightPalette: palettes.light,
          darkPalette: palettes.dark,
          customInstructions,
          detailedReplies,
          progressUpdates,
          promptSuggestions,
          favoriteModels: uniqueFavorites,
          projectBotModel,
          ...(workerModel === undefined ? {} : { workerModel }),
        });
        if (Object.keys(input).some((key) => key !== "favoriteModels" && key !== "workerModel") &&
            chatProvider.active() && chatProvider.session()?.state === "idle")
          await chatProvider.refreshInstructions();
        notify();
        return json(res, 200, { ok: true, ...(input.workerModel === undefined ? {} : { workerModel }) });
      }
      if (url.pathname === "/api/selection") {
        if (provider.active())
          throw new Error(
            "Use the exact Tot-provider catalog and safe session handoff to change this coordinator.",
          );
        if (holdsDispatch(store.get("runtime-migration")))
          throw new Error(
            "Finish or cancel the pending runtime handoff before changing its selection.",
          );
        if (
          store
            .all("work")
            .some(
              (w) => !terminal.has(w.status) && !store.get(`runtime-retired:${w.coordinator_id}`),
            )
        )
          throw new Error("Finish or reconcile the current work before changing the main model.");
        const source = connections.current();
        await source.discover();
        const selected = validateSelection(
          source,
          selectionInput({ ...store.get(source.selectionKey), ...input }),
        );
        if (
          store
            .all("work")
            .some(
              (w) => !terminal.has(w.status) && !store.get(`runtime-retired:${w.coordinator_id}`),
            )
        )
          throw new Error("The current work changed during model selection.");
        store.set(source.selectionKey, selected);
        notify(["connection", "discovery"]);
        return json(res, 200, { ok: true });
      }
      if (
        [
          "/api/runtime/install",
          "/api/runtime/authorize",
          "/api/runtime/discover",
          "/api/runtime/selection",
          "/api/runtime/prepare",
          "/api/runtime/continue",
          "/api/runtime/cancel",
        ].includes(url.pathname)
      )
        throw new Error(
          "The ordinary T3 coordinator-thread setup is superseded. Configure the Tot-owned coordinator in settings.",
        );
      if (url.pathname === "/api/coordinator/configure") {
        const result = await provider.configure(input);
        notify(["connection"]);
        return json(res, 200, result);
      }
      if (url.pathname === "/api/coordinator/discover")
        return json(res, 200, await provider.discover());
      if (url.pathname === "/api/coordinator/login")
        return json(res, 200, await provider.beginLogin());
      if (url.pathname === "/api/coordinator/selection")
        return json(
          res,
          200,
          await provider.select(
            "providerId" in input
              ? selectionInput(input)
              : strings(input, ["profileId", "modelId", "runtimeMode", "serviceTier"], ["effort"]),
          ),
        );
      if (url.pathname === "/api/coordinator/answer")
        return json(res, 200, await provider.answer(answerInput(input)));
      if (url.pathname === "/api/chat/interrupt" && "messageId" in input) {
        const { messageId } = strings(input, ["messageId"]);
        if (!/^[a-zA-Z0-9-]{16,80}$/.test(messageId)) throw new Error("Choose an exact sent message.");
        return json(res, 200, "projectBotId" in input
          ? await personaThreads.interruptProjectTurn(strings(input, ["projectBotId"]).projectBotId, { messageId })
          : await chatProvider.interruptMessage(messageId));
      }
      if (url.pathname === "/api/chat/interrupt" && "projectBotId" in input) {
        const { projectBotId, threadId, runId } = strings(input, ["projectBotId", "threadId", "runId"]);
        return json(res, 200, await personaThreads.interruptProjectTurn(projectBotId, { threadId, runId }));
      }
      if (url.pathname === "/api/chat/interrupt")
        return json(res, 200, await chatProvider.interruptTurn(strings(input, ["sessionId", "epoch", "threadId", "runId"])));
      if (url.pathname === "/api/chat/setup") {
        let stage: "chat runtime and authorization" | "owned project initialization" =
          "chat runtime and authorization";
        try {
          const result = await chatHandoff.setup();
          stage = "owned project initialization";
          await projects.initialize();
          return json(res, 200, result);
        } catch (error) {
          if (process.env.TOT_HOST_RELEASE === "1")
            console.error(`Tot Chat setup failed during ${stage}.`);
          throw error;
        }
      }
      if (url.pathname === "/api/chat/catalog")
        return json(res, 200, await chatProvider.discover());
      if (url.pathname === "/api/chat/selection") {
        const selected = await chatProvider.select(
          selectionInput(input),
          { authorizeRuntimeMode: Object.hasOwn(input, "runtimeMode") },
        );
        if (!chatProvider.active() && !nativeProvider.active() && !chatProvider.session()) {
          const prepared = await chatHandoff.prepare();
          await chatHandoff.activate({ epoch: prepared.epoch, resume: false });
        }
        return json(res, 200, selected);
      }
      if (url.pathname === "/api/chat/prepare") return json(res, 202, await chatHandoff.prepare());
      if (url.pathname === "/api/chat/request-acknowledgement")
        return json(res, 200, chatHandoff.requestAcknowledgement(strings(input, ["epoch"])));
      if (url.pathname === "/api/chat/activate")
        return json(
          res,
          200,
          await chatHandoff.activate({
            ...strings(input, ["epoch"]),
            resume: optionalBoolean(input, "resume"),
          }),
        );
      if (url.pathname === "/api/chat/cancel")
        return json(res, 200, chatHandoff.cancel(strings(input, ["epoch"])));
      if (url.pathname === "/api/chat/pause")
        return json(res, 200, await chatHandoff.pause(strings(input, ["epoch"])));
      if (url.pathname === "/api/chat/resume") {
        return json(res, 200, await chatHandoff.resume(strings(input, ["epoch"], ["pauseId"])));
      }
      if (url.pathname === "/api/provider-plugins/action")
        return json(
          res,
          200,
          await providerPlugins.change(input as ExtensionRequest, deviceControls),
        );
      if (url.pathname === "/api/provider-plugins/refresh-session") {
        const { instanceId, profileKey } = strings(input, ["instanceId", "profileKey"]);
        return json(
          res,
          200,
          await providerPlugins.refreshSession(instanceId, profileKey, deviceControls),
        );
      }
      if (url.pathname.startsWith("/api/app-connections/")) {
        const owner = access.device ? `device:${access.device.deviceId}` : hostControls ? "host" : "remote";
        const redirect = `${requestOrigin ?? origin}/oauth/apps/callback`;
        if (url.pathname === "/api/app-connections/create" && input.command !== undefined && !hostControls)
          return json(res, 403, { error: "Add local commands from the host desktop." });
        if (url.pathname === "/api/app-connections/create")
          return json(
            res,
            201,
            appConnections.create({
              command: input.command,
              presetId: typeof input.presetId === "string" ? input.presetId : undefined,
              name: typeof input.name === "string" ? input.name : undefined,
              url: typeof input.url === "string" ? input.url : undefined,
            }),
          );
        if (url.pathname === "/api/app-connections/connect") {
          const { id } = strings(input, ["id"]);
          return json(
            res,
            200,
            await appConnections.connect(id, {
              owner,
              redirect,
              clientId: typeof input.clientId === "string" ? input.clientId : undefined,
              clientSecret: typeof input.clientSecret === "string" ? input.clientSecret : undefined,
            }),
          );
        }
        if (url.pathname === "/api/app-connections/disable")
          return json(res, 200, await appConnections.disable(strings(input, ["id"]).id));
        if (url.pathname === "/api/app-connections/disconnect")
          return json(res, 200, appConnections.disconnect(strings(input, ["id"]).id));
        if (url.pathname === "/api/app-connections/grant") {
          const { id, environmentId, threadId, providerInstanceId } = strings(input, [
            "id",
            "environmentId",
            "threadId",
            "providerInstanceId",
          ]);
          if (typeof input.allowed !== "boolean")
            throw new Error("Choose whether to allow this agent session.");
          return json(
            res,
            200,
            await appConnections.grant(
              id,
              { environmentId, threadId, providerInstanceId },
              input.allowed,
            ),
          );
        }
        if (url.pathname === "/api/app-connections/callback")
          return json(
            res,
            200,
            await appConnections.callback(
              {
                ...strings(input, ["state"]),
                code: typeof input.code === "string" ? input.code : undefined,
                error: typeof input.error === "string" ? input.error : undefined,
                iss: typeof input.iss === "string" ? input.iss : undefined,
              },
              owner,
              redirect,
            ),
          );
      }
      if (url.pathname === "/api/providers/check")
        return json(res, 200, await providerMaintenance.check(input.automatic === true));
      if (url.pathname === "/api/providers/update") {
        const { instanceId, version } = strings(input, ["instanceId", "version"]);
        return json(res, 202, await providerMaintenance.update(instanceId, version));
      }
      if (url.pathname === "/api/providers/update-checks") {
        if (typeof input.enabled !== "boolean") throw new Error("Choose whether to check.");
        return json(res, 200, await providerMaintenance.setUpdateChecks(input.enabled));
      }
      if (url.pathname === "/api/providers/settings")
        return json(
          res,
          200,
          await providerMaintenance.configure(
            {
              ...strings(
                input,
                ["instanceId"],
                ["displayName", "binaryPath", "homePath", "launchArgs"],
              ),
              ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
            },
            deviceControls,
          ),
        );
      if (url.pathname === "/api/providers/create")
        return json(
          res,
          200,
          await providerMaintenance.create(
            strings(input, ["instanceId", "driver"], ["displayName"]),
            deviceControls,
          ),
        );
      if (url.pathname === "/api/providers/remove")
        return json(
          res,
          200,
          await providerMaintenance.remove(
            strings(input, ["instanceId"]).instanceId,
            deviceControls,
          ),
        );
      if (url.pathname === "/api/coordinator/reconcile") {
        await provider.reconcile(strings(input, ["sessionId"]).sessionId);
        return json(res, 200, provider.view());
      }
      if (url.pathname === "/api/coordinator/worker-stream")
        return json(res, 200, await workerStream.authorize(strings(input, ["credential"])));
      if (url.pathname === "/api/coordinator/handoff/prepare")
        return json(res, 202, await providerHandoff.prepare());
      if (url.pathname === "/api/coordinator/handoff/ack")
        return json(
          res,
          200,
          await providerHandoff.acknowledge(
            strings(input, ["epoch", "workId", "coordinatorRunId"]),
          ),
        );
      if (url.pathname === "/api/coordinator/handoff/activate")
        return json(res, 200, await providerHandoff.activate(strings(input, ["epoch"])));
      if (url.pathname === "/api/coordinator/handoff/cancel")
        return json(res, 200, providerHandoff.cancel(strings(input, ["epoch"])));
      if (url.pathname === "/api/coordinator/handoff/resume")
        return json(
          res,
          200,
          await providerHandoff.resume(strings(input, ["rollbackEpoch", "targetAck"])),
        );
      if (url.pathname === "/api/coordinator/handoff/rollback")
        return json(
          res,
          200,
          await providerHandoff.rollback(strings(input, ["epoch", "targetAck"])),
        );
      if (url.pathname === "/api/message" || url.pathname === "/api/message/context") {
        const message = messageInput(input);
        goalCorrection(store, t3, message.id, message.goalWorkId);
        bindChatWindow(message.id, input, access);
        const sender = url.pathname.endsWith("/context") ? chatProvider : engine;
        let context: ChatMessage["context"];
        if (sender === chatProvider) {
          if (!chatProvider.active() || store.get("coordinator-backend") !== "tot-t3")
            return json(res, 409, { error: "Reconnect to Tot Chat to send saved context." });
          if (
            !isRecord(input.context) ||
            input.context.version !== 1 ||
            !Array.isArray(input.context.records) ||
            input.context.records.length > 20 ||
            JSON.stringify(input.context).length > 20000
          )
            return json(res, 400, { error: "The saved context exceeds the message limit." });
          context = { version: 1, records: input.context.records };
        }
        const work = await sender.submit(
          message.text,
          message.id,
          message.photos ?? [],
          message.replyTo ?? message.replyToMessageId ?? null,
          context,
        );
        if (message.goalWorkId) {
          const goal = goalView(store, store.all("work", "id=?", message.goalWorkId)[0]);
          if (!goal) throw new Error("The original goal is unavailable.");
          // The message continues that work; its progress stays on the owner request.
          ensureGoal(store, work.id, goal.projectId, message.goalWorkId);
          associateRequest(store, work.id, ownerRequestId(store, message.goalWorkId));
        }
        orderedAccepted = true;
        // The message is already saved and readable. Wake other windows without waiting
        // for the broader state projection or the conversation's recovery poll.
        sendChatUpdate("main");
        return json(res, 202, work);
      }
      if (url.pathname === "/api/work/progress") {
        const receipt = await updateGoal(
          store,
          t3,
          {
            ...toolInput("tot_progress", input),
            ...bindingInput(input),
          },
          taskChecks,
        );
        notify(["work"]);
        return json(res, 200, receipt);
      }
      if (url.pathname === "/api/workbench/github/pull-request/action") {
        const id = typeof input.projectId === "string" ? input.projectId : null;
        const detail = await githubPullRequests.act(id, input.number, input);
        return json(res, 200, observeGitHubDetail(id, detail, true));
      }
      if (url.pathname === "/api/workbench/client")
        return json(res, 200, registerWorkWindow(input, access));
      if (url.pathname === "/api/workbench/action")
        return json(
          res,
          202,
          await workArea.open({ ...toolInput("tot_open", input), ...bindingInput(input) }),
        );
      if (url.pathname === "/api/workbench/action/check") {
        const record = workArea.check(input, access);
        await coordinatorSourceForAction(record);
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/api/workbench/action/ack") {
        const record = workArea.check(input, access);
        await coordinatorSourceForAction(record);
        return json(
          res,
          200,
          workArea.acknowledge(strings(input, ["status"], ["surfaceId", "tabId"]), access),
        );
      }
      if (url.pathname === "/api/steer") {
        await engine.steer(
          strings(input, ["workId"]).workId,
          strings(input, ["text"]).text,
          strings(input, ["id"]).id,
        );
        return json(res, 202, { ok: true });
      }
      if (url.pathname === "/api/workbench/preview")
        return json(
          res,
          202,
          await previewRequests.open({
            ...strings(input, ["requestId", "projectId", "url"]),
            ...bindingInput(input),
          }),
        );
      if (url.pathname === "/api/workbench/preview/ack")
        return json(
          res,
          200,
          previewRequests.acknowledge(strings(input, ["status"], ["surfaceId", "tabId"]), access),
        );
      if (url.pathname === "/api/work/reference") {
        const worker = await registerWorkerReference(
          store,
          t3,
          strings(
            input,
            ["workId", "coordinatorRunId", "threadId", "runId", "itemId"],
            ["sourceThreadId", "taskId", "stage"],
          ),
        );
        engine.recover();
        notify();
        return json(res, 200, worker);
      }
      if (url.pathname === "/api/work/owner/reconcile") {
        const { owner, thread } = await projectOwner(
          store,
          t3,
          strings(input, ["workId", "threadId"]).workId,
          strings(input, ["threadId"]).threadId,
        );
        notify(["work"]);
        return json(res, 200, {
          workId: input.workId,
          owner,
          threadId: thread.threadId,
          runId: owner.runId,
          status: thread.status,
        });
      }
      if (url.pathname === "/api/work/route/reconcile")
        return json(
          res,
          200,
          await projectRouter.reconcileRejection({
            input: routeInput(objectInput(input.input)),
            ...strings(input, ["rejectionItemId"]),
          }),
        );
      if (url.pathname === "/api/work/route") {
        const accepted = await projectRouter.dispatch(routeInput(input));
        engine.recover();
        notify();
        return json(res, 200, accepted);
      }
      if (url.pathname === "/api/tasks/history") {
        if (!deviceControls)
          return json(res, 403, { error: "Clearing finished tasks requires full control access." });
        if (input.taskId !== undefined && typeof input.taskId !== "string")
          return json(res, 400, { error: "Choose a saved task." });
        const now = Date.now();
        const pending = pendingInputs.view();
        const result = clearTaskHistory(
          store,
          workSummary(store, pending, now, true).items,
          new Set(workSummary(store, pending, now).items.map((item) => item.id)),
          now,
          input.taskId,
        );
        notify();
        return json(res, 200, result);
      }
      if (url.pathname === "/api/releases/coverage") {
        if (!deviceControls)
          return json(res, 403, {
            error: "Release coverage reconciliation requires full control.",
          });
        return json(
          res,
          200,
          await recordReleaseCoverage(store, t3, toolInput("tot_release_coverage", input)),
        );
      }
      if (url.pathname === "/api/releases/receipt") {
        const release = await recordRelease(store, t3, toolInput("tot_record_shipment", input));
        const settlement = await shipmentSettlement.reconcile(release.id);
        const cleanup = await shipmentCleanup.reconcile(release.id);
        notify();
        return json(res, 200, { ...release, settlement, cleanup });
      }
      if (url.pathname === "/api/reconcile") {
        if (deviceControls) {
          workerStream.retryExhausted();
          taskChecks.retryUnavailable();
        }
        const session = chatProvider.session();
        if (chatProvider.active() && session) await chatProvider.reconcile(session.id);
        engine.recover();
        return json(res, 202, { ok: true });
      }
      if (url.pathname === "/api/interrupt") {
        const status = await engine.stop(
          strings(input, ["workId"]).workId,
          strings(input, [], ["runId"]).runId,
        );
        return json(res, 200, { status: status === "waiting" ? "pending" : "confirmed" });
      }
      if (url.pathname === "/api/agent/stop") {
        const result = await stopAgent(
          store,
          t3,
          strings(input, ["threadId", "runId"], ["environmentId", "stopMode"]) as {
            threadId: string;
            runId: string;
            environmentId?: string;
            stopMode?: "pause" | "stop";
          },
        );
        agentsCache = null;
        engine.recover();
        notify();
        return json(res, 200, result);
      }
      if (url.pathname === "/api/agent/stop-handoffs") {
        const target = strings(input, ["threadId", "runId", "environmentId"]);
        if (!Array.isArray(input.taskIds) || !input.taskIds.every((id) => typeof id === "string"))
          throw new Error("Select exact handoffs from the parent task.");
        const result = await stopDelegatedRuns(chatProvider, { ...target, taskIds: input.taskIds as string[] });
        agentsCache = null;
        engine.recover();
        notify();
        return json(res, 200, result);
      }
      if (url.pathname === "/api/agent/native-control") {
        const assertWorkerAccess = () => {
          if (!access.device) return;
          const device = pairing.devices().find((row) => row.deviceId === access.device!.deviceId);
          if (!pairing.active(device) || device.tokenHash !== access.device.tokenHash ||
              !device.scopes.includes("agents:operate") ||
              (input.action === "send-queued-now" && !device.scopes.includes("chat:write")))
            throw new Error("This device no longer has access to send to or operate this worker.");
        };
        const result = await controlProjectWorker(chatProvider, input, assertWorkerAccess, undefined, undefined, {
          deviceId: access.device?.deviceId ?? null,
        });
        if (input.action !== "read" && input.action !== "list") agentsCache = null;
        if ("delivery" in result) sendChatUpdate("threads");
        if (input.action === "stop" && result.status === "confirmed" &&
          "threadId" in result && typeof result.threadId === "string" &&
          "runId" in result && typeof result.runId === "string")
          personaThreads.refreshWorkerDisposition(result.threadId, result.runId);
        return json(res, 200, result);
      }
      if (url.pathname === "/api/agent/dismiss") {
        const result = await dismissProjectWorker(chatProvider, input);
        agentsCache = null;
        personaThreads.removeDismissedWorker(result.threadId);
        engine.recover();
        void mergedWorktreeCleanup.reconcile();
        notify();
        return json(res, 200, result);
      }
      if (url.pathname === "/api/agent/resume") {
        const accepted = await resumeAgent(
          store,
          t3,
          strings(input, ["threadId", "runId"], ["environmentId"]),
        );
        agentsCache = null;
        engine.recover();
        notify();
        return json(res, 202, accepted);
      }
      throw new Error("Unknown action.");
    }
    const hostArtwork = url.pathname === "/assets/tot-marble.png";
    const viewerPath =
      url.pathname === "/" && url.searchParams.has("pdf-preview")
        ? "/pdf-preview.html"
        : url.pathname;
    const isViewerPath =
      viewerPath === "/office.html" ||
      viewerPath === "/pdf-preview.html" ||
      /^\/static\/.+\.[\w-]+$/.test(viewerPath);
    if (req.method !== "GET" &&
        !(req.method === "HEAD" && (url.pathname === "/" || hostArtwork || isViewerPath)))
      return json(res, 405, { error: "Method not allowed." });
    if (url.pathname === "/api/work/route")
      return json(
        res,
        200,
        store.get(
          `project-route:${url.searchParams.get("workId")}:${url.searchParams.get("routeId")}`,
        ),
      );
    if (url.pathname === "/api/workbench/action")
      return json(res, 200, workArea.read(url.searchParams.get("requestId")));
    if (url.pathname === "/api/workbench/actions")
      return json(res, 200, workArea.pending(req.headers["x-tot-client"], access));
    if (isRetiredTotGroupThread(url.searchParams.get("threadId")) &&
        ["/api/workbench/thread", "/api/agent", "/api/worker-activity"].includes(url.pathname))
      return json(res, 404, { error: "This conversation is unavailable." });
    if (url.pathname === "/api/workbench/thread")
      return json(
        res,
        200,
        await workArea.target({
          kind: "worker",
          threadId: url.searchParams.get("threadId"),
          environmentId: url.searchParams.get("environmentId") ?? undefined,
        }),
      );
    if (url.pathname === "/api/coordinator/activity") {
      const position = (key: string) => {
        const n = Number(url.searchParams.get(key));
        if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid activity position.");
        return n;
      };
      return json(
        res,
        200,
        await workArea.activity(
          url.searchParams.get("workId"),
          url.searchParams.has("beforePosition")
            ? { beforePosition: position("beforePosition") }
            : url.searchParams.has("afterPosition")
              ? { afterPosition: position("afterPosition") }
              : { recent: true },
        ),
      );
    }
    if (url.pathname === "/api/coordinator/status")
      return json(res, 200, { ...provider.view(), workerStream: workerStream.view() });
    if (url.pathname === "/api/chat/status") return json(res, 200, chatHandoff.view());
    if (url.pathname === "/api/provider-plugins/detail")
      return json(
        res,
        200,
        await providerPlugins.detail(
          url.searchParams.get("instanceId") ?? "",
          url.searchParams.get("id") ?? "",
          url.searchParams.get("refresh") === "1",
        ),
      );
    if (url.pathname === "/api/terminals" && req.method === "GET") {
      const terminalId = url.searchParams.get("terminalId");
      if (terminalId !== null) {
        if (!deviceControls)
          return json(res, 403, { error: "Terminal output requires full control access." });
        const threadId = url.searchParams.get("threadId");
        if (!threadId || !terminalId)
          return json(res, 400, { error: "Select an agent terminal." });
        res.setHeader("Cache-Control", "private, no-store");
        try {
          return json(res, 200, await chatProvider.terminals.read(threadId, terminalId));
        } catch {
          return json(res, 404, { error: "Output for this agent terminal is unavailable." });
        }
      }
      if (url.searchParams.get("count") === "1")
        return json(res, 200, { runningCount: await chatProvider.terminals.runningCount() });
      return json(res, 200, {
        terminals: await chatProvider.terminals.list(),
        canStop: deviceControls,
      });
    }
    if (url.pathname === "/api/usage/sidebar" && req.method === "GET") {
      if (!deviceControls) return json(res, 403, { error: "Provider usage requires full control access." });
      res.setHeader("Cache-Control", "private, no-store");
      return json(res, 200, await readSidebarUsage());
    }
    if (url.pathname === "/api/usage/limits") {
      if (!deviceControls)
        return json(res, 403, { error: "Provider account limits require full control access." });
      const config = await readUsageConfig(chatProvider);
      return json(res, 200, phoneLimitSnapshot(config.providers, config.usageLimitSources));
    }
    if (url.pathname === "/api/workflows") {
      const instanceId = store.get("chat-selection")?.providerId;
      let connections: { id: string; name?: string; state: string }[] = [];
      let connectionNotice =
        "Installed apps do not establish authenticated access. Tot checks sign-in when you use a workflow.";
      if (instanceId) {
        try {
          const plugins = await providerPlugins.list(instanceId);
          connections = plugins.entries
            .filter((entry) => entry.state !== "available")
            .map(({ id, name, state }) => ({ id, name, state }));
        } catch {
          connectionNotice =
            "App discovery is unavailable. Check your selected provider on the host; workflows remain available.";
        }
      }
      return json(res, 200, { workflows: everydayWorkflows, connections, connectionNotice });
    }
    if (url.pathname === "/api/provider-plugins") {
      const instanceId = url.searchParams.get("instanceId") ?? "";
      return json(
        res,
        200,
        await providerPlugins.list(
          instanceId,
          url.searchParams.get("discover") === "1",
          url.searchParams.get("refresh") === "1",
        ),
      );
    }
    if (url.pathname === "/api/providers") return json(res, 200, await providerMaintenance.view());
    if (url.pathname === "/api/voice/settings") {
      res.setHeader("Cache-Control", "no-store");
      return json(res, 200, voiceSettings.status());
    }
    if (url.pathname === "/api/runtime/status") return json(res, 200, connections.view());
    if (url.pathname === "/api/projects") {
      const environment = t3.connection()?.environmentId;
      const recent = environment ? savedProjectActivity(store, environment, true) : {};
      return json(res, 200, {
        ready: t3.connection()?.owner === "tot",
        error: store.get("tot-project-error"),
        projects:
          t3.connection()?.owner === "tot"
            ? settingsProjects(t3.catalog()?.projects ?? [], store.get("chat-t3-runtime")).slice().sort((a,b) =>
              (Date.parse(recent[b.id] ?? "") || 0) - (Date.parse(recent[a.id] ?? "") || 0) || a.title.localeCompare(b.title))
            : [],
        importResult: store.get("tot-project-import-completed"),
        importSource: projects.importSource(),
      });
    }
    if (url.pathname === "/api/runtime/workers") {
      const catalog = await t3.discover();
      return json(res, 200, { role: "worker", ...catalog });
    }
    if (url.pathname === "/api/runtime/migration") {
      const migration = store.get("runtime-migration");
      const handoff = migration?.handoff;
      return json(
        res,
        200,
        migration
          ? {
              ...migration,
              handoff: handoff
                ? {
                    phase: handoff.phase,
                    threadId: handoff.threadId,
                    runId: handoff.runId,
                    messageId: handoff.messageId,
                    clientRequestId: handoff.clientRequestId,
                  }
                : null,
            }
          : null,
      );
    }
    if (url.pathname === "/api/runtime/instructions") return json(res, 200, engine.instructions());
    if (url.pathname === "/api/state") {
      // Native clients read the conversation from its thread stream, so the first shell
      // snapshot after a host restart must not wait on a full thread read. The backfill
      // still lands through the state feed.
      if (nativeView) void chatProvider.syncPublicFacts().catch(() => {});
      else await chatProvider.syncPublicFacts();
      const snapshot = state(pageLimit(url.searchParams.get("messages")));
      const value = nativeView ? nativeStateView(snapshot) : snapshot;
      if (access.device && pairing.remoteRequest(req)) return await sendRemoteState(req, res, value);
      return json(res, 200, value);
    }
    if (url.pathname === "/api/state/delta") {
      const delta = stateFeed.delta(
        Number(url.searchParams.get("since")),
        url.searchParams.get("patches") === "1",
      );
      return json(
        res,
        200,
        nativeView && ("work" in delta || "coordinator" in delta) ? nativeStateView(delta) : delta,
      );
    }
    if (url.pathname === "/api/cards/sleeper-avatars")
      return json(res, 200, await sleeperAvatars(url.searchParams.get("league") ?? ""));
    if (url.pathname === "/api/messages") {
      if (url.searchParams.get("view") === "context") {
        const session = chatProvider.session();
        if (!session?.threadId) return json(res, 404, { error: "Start a chat to see context." });
        const contextMeterOnly = url.searchParams.get("meter") === "1";
        const projection = await chatProvider.rpc.request("orchestration.getThreadProjection", { threadId: session.threadId, contextMeterOnly });
        if (projection.thread.id !== session.threadId || chatProvider.session()?.threadId !== session.threadId)
          return json(res, 409, { error: "The active conversation changed." });
        const report = contextMeterOnly ? contextUsage(projection, true) : await contextReport(projection, providerPlugins);
        if (chatProvider.session()?.threadId !== session.threadId) return json(res, 409, { error: "The active conversation changed." });
        return json(res, 200, contextMeterOnly ? { used: report.used, limit: report.limit } : report);
      }
      if (url.searchParams.get("view") === "native") void chatProvider.syncPublicFacts().catch(() => {});
      else await chatProvider.syncPublicFacts();
      const page = projector.messages(pageLimit(url.searchParams.get("limit"), 50), url.searchParams.get("before"));
      const id = url.searchParams.get("trackMessageId");
      const trackedSend = id && /^[a-zA-Z0-9-]{16,80}$/.test(id) ? chatProvider.trackedSend(id) : undefined;
      return json(res, 200, { ...page, trackedSend });
    }
    if (url.pathname.startsWith("/api/work/")) {
      const work = engine.work(decodeURIComponent(url.pathname.slice("/api/work/".length)));
      if (!work) return json(res, 404, { error: "This assignment is unavailable." });
      return json(res, 200, projector.work(work, undefined, true));
    }
    if (url.pathname === "/api/workbench/capabilities") {
      if (url.searchParams.get("view") === "readiness")
        return json(res, 200, { service: "tot-workbench", ready: true });
      const discovery = store.get("discovery"),
        environmentId = t3.connection()?.environmentId ?? null;
      return json(res, 200, {
        ...workbenchCapabilities,
        instanceId: pairing.instanceId,
        environmentId,
        authorizedProjectIds:
          environmentId && discovery?.environmentId === environmentId
            ? discovery.projects.map((project) => project.id)
            : [],
      });
    }
    if (url.pathname === "/api/workbench/changed-projects")
      return json(res, 200, await changedProjects(store));
    if (url.pathname.startsWith("/api/workbench/")) {
      const projectId = url.searchParams.get("projectId"),
        path = url.searchParams.get("path") ?? "";
      if (url.pathname === "/api/workbench/preview")
        return json(res, 200, previewRequests.pending(req.headers["x-tot-client"], access));
      const options = {
        t3,
        threadId: url.searchParams.get("threadId"),
        target: url.searchParams.get("target"),
        scope: url.searchParams.get("scope") ?? "working-tree",
        baseRef: url.searchParams.get("baseRef"),
      };
      if (url.pathname === "/api/workbench/changelogs")
        return json(
          res,
          200,
          await projectChangelogs(store, projectId, {
            ...options,
            includeFile: url.searchParams.get("includeFile") === "1",
            preferredPath: url.searchParams.get("preferredPath"),
          }),
        );
      if (url.pathname === "/api/workbench/brief")
        return json(res, 200, projectBrief(store, projectId));
      if (url.pathname === "/api/workbench/github/pull-requests")
        return json(
          res,
          200,
          await githubPullRequests.list(projectId, {
            state: url.searchParams.get("state"),
            search: url.searchParams.get("search"),
            limit: Number(url.searchParams.get("limit") ?? 30),
          }),
        );
      if (url.pathname === "/api/workbench/github/pull-request")
        return json(res, 200, observeGitHubDetail(projectId,
          await githubPullRequests.detail(projectId, url.searchParams.get("number"))));
      if (url.pathname === "/api/workbench/github/pull-request/diff")
        return json(res, 200, await githubPullRequests.diff(projectId, url.searchParams.get("number")));
      if (url.pathname === "/api/workbench/pull-requests") {
        if (!projectId || t3.connection()?.owner !== "tot")
          return json(res, 400, { error: "Choose a project already added to Tot." });
        const continuation = url.searchParams.get("cursors");
        if (continuation !== null && continuation.length > 8192)
          return json(res, 400, { error: "Invalid pull request continuation." });
        return json(res, 200, await readRegisteredProjectPullRequests(chatProvider.rpc, {
          projectIds: [projectId],
          state: url.searchParams.get("state") ?? "open",
          cursors: continuation === null ? undefined : JSON.parse(continuation),
          limit: 20,
        }));
      }
      if (url.pathname === "/api/workbench/targets")
        return json(res, 200, await projectTargets(store, t3, projectId));
      if (url.pathname === "/api/workbench/servers")
        return json(res, 200, await projectServers(store, projectId));
      if (url.pathname === "/api/workbench/live-pages")
        return json(res, 200, await chatProvider.terminals.livePages());
      if (url.pathname === "/api/workbench/chat-html")
        return json(res, 200, await chatHtml(store, join(dataDir, "chat", "workspace"), path));
      if (url.pathname === "/api/workbench/files")
        return json(res, 200, await projectFiles(store, projectId, path, options));
      if (url.pathname === "/api/workbench/file")
        return json(res, 200, await projectFile(store, projectId, path, options));
      if (url.pathname === "/api/workbench/changes" || url.pathname === "/api/workbench/diff")
        return json(
          res,
          200,
          await projectChanges(store, projectId, url.searchParams.get("path"), options),
        );
      if (url.pathname === "/api/workbench/content") {
        const file = await projectContent(store, projectId, path, options);
        res.setHeader("content-type", file.mimeType);
        res.setHeader("content-security-policy", "default-src 'none'; sandbox");
        return res.end(file.bytes);
      }
    }
    if (url.pathname === "/api/interrupt") {
      const id = url.searchParams.get("workId"),
        work = engine.work(id);
      if (!work || !store.get(`stop:${id}`))
        throw new Error("This request has no recorded stop intent.");
      if (url.searchParams.get("runId") && work.run_id !== url.searchParams.get("runId"))
        throw new Error("This request has moved to another run. Refresh its status.");
      const status = terminal.has(work.status) ? work.status : await engine.finishStop(work);
      return json(res, 200, { status: status === "waiting" ? "pending" : "confirmed" });
    }
    if (url.pathname === "/api/agent/stop") {
      const result = await stopAgent(
        store,
        t3,
        {
          threadId: url.searchParams.get("threadId"),
          runId: url.searchParams.get("runId"),
          environmentId: url.searchParams.get("environmentId") ?? undefined,
        },
        false,
      );
      agentsCache = null;
      notify();
      return json(res, 200, result);
    }
    if (url.pathname === "/api/pending-input") {
      const threadId = url.searchParams.get("threadId");
      const environmentId = url.searchParams.get("environmentId");
      if (threadId !== null || environmentId !== null) {
        if (!threadId || threadId.length > 1000 || !environmentId || environmentId.length > 1000)
          throw new Error("Choose the exact worker thread and computer.");
        const requests = await pendingInputs.refreshThread(environmentId, threadId);
        return json(res, 200, { requests });
      }
      if (!agentsCache || Date.now() - Date.parse(agentsCache.checkedAt) >= 5000)
        void refreshAgents().catch(() => {});
      res.setHeader("Cache-Control", "no-store");
      return json(res, 200, {
        ...readPendingInputCollection(pendingInputs),
        ...(hostControls || access.device?.scopes.includes("approvals:answer")
          ? { privateRequests: chatProvider.nativeMcp.privateCards() } : {}),
      });
    }
    if (url.pathname === "/api/workbench/result-preview")
      return json(res, 200, await readResultPreview(store, t3, url.searchParams.get("id")));
    if (url.pathname === "/api/routines") {
      const history = url.searchParams.get("history");
      if (history) return json(res, 200, routines.history(history));
      if (url.searchParams.get("view") === "summary") return json(res, 200, routines.summary());
      return json(res, 200, routines.view(url.searchParams.get("includeHistory") === "1"));
    }
    if (url.pathname === "/api/tasks") {
      const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
      const taskId = url.searchParams.get("taskId");
      const items = workSummary(store, pendingInputs.view(), Date.now(), true, true).items.filter(
        (task) => (taskId ? task.id === taskId || task.workIds.includes(taskId) : taskInList(task)),
      );
      return json(res, 200, {
        items: items.slice(offset, offset + 50),
        next: offset + 50 < items.length ? offset + 50 : null,
      });
    }
    if (url.pathname === "/api/tasks/events") {
      const taskId = url.searchParams.get("taskId");
      if (!taskId) return json(res, 400, { error: "Choose a task." });
      return json(res, 200, taskEventSettings(store, taskId));
    }
    if (url.pathname === "/api/tasks/review") {
      const taskId = url.searchParams.get("taskId");
      if (!taskId) return json(res, 400, { error: "Choose a task." });
      const rows = taskRows(store, taskId);
      const ids = [...new Set([taskId, ...rows.map((row) => row.id)])];
      const workers = rows.flatMap((row) => store.get(`workers:${row.id}`, []));
      return json(res, 200, taskReviewEvidence(store, ids, workers));
    }
    const issuePdfPreview = async (file: { name: string; bytes: Buffer }, mime: string) => {
      if (!requestOrigin || req.headers.origin !== requestOrigin || req.headers["x-tot-request"] !== "1")
        return json(res, 403, { error: "Open the PDF from Tot." });
      if (req.headers["x-tot-office-viewer"] === "1" && editableOffice(file.name) && canOpenOffice) {
        return json(res, 200, await officeSessions.attachment(join(dataDir, "chat", "workspace"), file,
          requestOrigin, access.device?.deviceId ?? null));
      }
      // Older clients and legacy Office formats use the read-only PDF fallback.
      if (isOfficeDocument(file.name, mime)) {
        try {
          file = await officeToPdf(file);
          mime = "application/pdf";
        } catch (error) {
          return json(res, 422, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      const token = documentPreviews.issue({
        name: file.name, bytes: file.bytes, origin: requestOrigin, deviceId: access.device?.deviceId ?? null,
      }, mime);
      return json(res, 200, { token, name: file.name });
    };
    const openPdf = req.headers["x-tot-document-preview"] === "1";
    if (url.pathname === "/api/media") {
      const messageId = url.searchParams.get("messageId");
      const attachmentId = url.searchParams.get("attachmentId");
      const published = attachmentId === null ? null : await chatProvider.readPublishedAttachment(messageId, attachmentId);
      if (published?.type === "file")
        return openPdf
          ? issuePdfPreview(published, published.declaredType)
          : sendAttachmentDownload(res, published.name, published.bytes);
      if (openPdf) return json(res, 404, { error: "Select a PDF attachment from chat." });
      const media = published ?? readMedia(store, messageId, url.searchParams.get("src"));
      res.setHeader("content-type", media.mimeType);
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("content-security-policy", "default-src 'none'; sandbox");
      return res.end(media.bytes);
    }
    if (url.pathname === "/api/artifact") {
      const id = url.searchParams.get("id");
      const artifact = store.get(`artifact:${id}`);
      const html =
        artifact && "attachmentId" in artifact
          ? prepareArtifactDocument(
              await chatProvider.readVisualAttachment(
                artifact.attachmentId,
                artifact.environmentId,
              ),
            )
          : artifactDocument(store, id);
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.setHeader(
        "content-security-policy",
        "default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: https:; font-src data: https:; connect-src 'none'; frame-ancestors 'self'; sandbox allow-scripts; form-action 'none'; base-uri 'none'",
      );
      return res.end(html);
    }
    if (url.pathname === "/api/review/proof") {
      try {
        const file = reviewQueue.proofFile(url.searchParams.get("id") ?? "");
        res.setHeader("content-type", file.mimeType);
        res.setHeader("content-security-policy", "default-src 'none'; sandbox");
        res.setHeader("content-disposition", `inline; filename="${file.name.replace(/["\\\r\n]/g, "_")}"`);
        return res.end(file.bytes);
      } catch (error) {
        return json(res, 404, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (url.pathname === "/api/photo") {
      const photo = photoBytes(store, url.searchParams.get("id"));
      if (photo.type === "file")
        return openPdf
          ? issuePdfPreview(photo, photo.mimeType)
          : sendAttachmentDownload(res, photo.name, photo.bytes, photo.mimeType);
      if (openPdf) return json(res, 404, { error: "Select a PDF attachment from chat." });
      res.setHeader("content-type", photo.mimeType);
      return res.end(photo.bytes);
    }
    if (url.pathname === "/api/instruction-history")
      return json(res, 200, { history: store.get("instruction-history") ?? [] });
    if (url.pathname === "/api/profile/name")
      return json(res, 200, { name: rememberedOwnerName(store) });
    if (url.pathname === "/api/memory/facts") return json(res, 200, url.searchParams.has("view") ? memoryPage(store, url.searchParams) : listMemory(store));
    if (url.pathname === "/api/memory/export") {
      const text = await exportPersonalMemory(store, {
        projectId: url.searchParams.get("projectId") ?? "__workspace__",
      });
      if (typeof text !== "string") throw new Error("The memory export is unavailable.");
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.setHeader("content-disposition", 'attachment; filename="tot-memory.txt"');
      res.setHeader("content-security-policy", "default-src 'none'; sandbox");
      return res.end(text);
    }
    if (url.pathname === "/api/memory")
      return json(
        res,
        200,
        readMemory(store, {
          projectId: url.searchParams.get("projectId") ?? undefined,
          query: url.searchParams.get("q") ?? "",
          before: url.searchParams.get("before") ?? undefined,
          limit: Number(url.searchParams.get("limit") ?? 20),
        }),
      );
    if (req.method === "GET" && url.pathname === "/api/act-as/delivery") {
      const { id, messageId, threadId, environmentId } = strings(
        Object.fromEntries(url.searchParams),
        ["id", "messageId", "threadId", "environmentId"],
      );
      if (!/^[a-zA-Z0-9-]{16,80}$/.test(messageId) || id.length > 512)
        return json(res, 400, { error: "Choose an exact persona message." });
      return json(res, 200, {
        accepted: await personaThreads.deliveryAccepted(id, messageId, threadId, environmentId),
      });
    }
    if (req.method === "GET" && url.pathname === "/api/in-flight") {
      const { environment, routes } = attentionScope();
      res.setHeader("Cache-Control", "no-store");
      return json(res, 200, inFlightSnapshot(store, pendingInputs.view(), environment, routes));
    }
    if (url.pathname === "/api/act-as") {
      const environment = store.get("chat-t3-runtime")?.environmentId;
      if (environment && (!agentsCache || Date.now() - Date.parse(agentsCache.checkedAt) >= 5000))
        void refreshAgents().catch(() => {});
      const recent = environment ? savedProjectActivity(store, environment, true) : {};
      const pins = environment ? pinnedProjects(store, environment) : new Set<string>();
      const projectBots = actAs.projectBots();
      const personas = actAs.list();
      const activityWorkers = personaThreads.composerWorkers(chatProvider.session()?.threadId,
        actAs.threadOwnerLookup({ bots: projectBots, personas }));
      const snapshot = personaThreads.activitySnapshot();
      const routineIds = personas.length ? routines.personaRoutineIds() : null;
      const settledProject = url.searchParams.get("settledProject");
      const startup = req.headers["x-tot-startup"] === "1";
      return json(res, 200, {
        serverTimeMs: Date.now(),
        environmentId: environment ?? null,
        orderedChatDelivery: true,
        orderedPersonaDelivery: true,
        inlineChatWindow: true,
        projectModelPicker: true,
        ...(startup && environment ? {
          pullEvents: reviewQueue.savedActivity(environment, new Set(projectBots.flatMap(bot => bot.projectId ? [bot.projectId] : []))),
        } : {}),
        activityWorkers: activityWorkers ?? [],
        activityWorkersCurrent: activityWorkers !== null,
        ...(url.searchParams.get("inFlight") === "1"
          ? {
              unfinishedWork: unfinishedWork(
                store,
                pendingInputs.view(),
                environment,
                new Set(projectBots.map((bot) => bot.projectId!)),
              ),
            }
          : {}),
        generatingImage: chatProvider.active() && chatProvider.synchronized &&
          chatProvider.live.threadId === chatProvider.session()?.threadId &&
          [...chatProvider.live.activity.values()].some((item) => item.generatingImage === true),
        latestReplyId: projector.latestAssistantReplyId(),
        projectBots: sortProjectChannels(projectBots, recent, pins).map((bot) => {
          const threadId = actAs.threadOf(bot.id);
          return {
            ...bot,
            model: personaThreads.projectModel(bot.id),
            pinned: pins.has(bot.projectId!),
            lastActivityAtMs: Date.parse(recent[bot.projectId!] ?? "") || 0,
            threadId,
            latestReplyId: threadId ? personaThreads.projectReplyId(threadId) : null,
            ...personaThreads.activity(bot.id, bot.projectId, snapshot),
            ...(environment && (settledProject === bot.id || (startup && threadId && activityWorkers !== null))
              ? { settledWorkers: personaThreads.settledWorkers(bot, environment) }
              : {}),
          };
        }),
        personas: personas.map((persona) => {
          const threadId = actAs.threadOf(persona.id);
          const reply = threadId ? store.get(`project-last-reply:${threadId}`) : null;
          return {
            ...persona,
            model: personaThreads.personaModelChoice(persona.id),
            threadId,
            latestReplyId: reply?.id ?? null,
            latestReplyAt: reply?.at ?? null,
            ...personaThreads.activity(persona.id, undefined, snapshot),
            routineIds: routineIds?.get(persona.id) ?? [],
          };
        }),
        groups: groupRooms.list(),
      });
    }
    if (url.pathname === "/api/act-as/picture") {
      const picture = actAs.picture(url.searchParams.get("id"));
      if (!picture) return json(res, 404, { error: "This persona has no picture." });
      res.setHeader("content-security-policy", "default-src 'none'; sandbox");
      res.setHeader("content-type", picture.type);
      res.setHeader("cache-control", "private, no-cache");
      return res.end(picture.data);
    }
    if (url.pathname === "/api/project-icon") {
      const version = url.searchParams.get("version") ?? undefined;
      const icon = projectIcon(
        store,
        url.searchParams.get("projectId"),
        url.searchParams.get("environmentId") ?? undefined,
        version,
      );
      if (!icon) return json(res, 404, { error: "No project icon available." });
      res.setHeader("content-security-policy", "default-src 'none'; sandbox");
      res.setHeader("content-type", icon.type);
      res.setHeader(
        "cache-control",
        version ? "private, max-age=31536000, immutable" : "private, no-cache",
      );
      res.setHeader("vary", "Origin, Authorization, Cookie");
      res.setHeader("etag", `"${icon.version}"`);
      if (req.headers["if-none-match"] === `"${icon.version}"`) {
        res.writeHead(304);
        return res.end();
      }
      return res.end(icon.bytes);
    }
    if (url.pathname === "/api/agents") {
      if (!agentsCache || Date.now() - Date.parse(agentsCache.checkedAt) >= 4000) {
        await refreshAgents();
      }
      const projectActivity = agentsCache!.projectActivity;
      const environment = projectActivity.environmentId;
      return json(res, 200, {
        ...agentsCache,
        agents: currentAgents(store, agentsCache!.agents),
        projectActivity: environment ? {
          ...projectActivity, latestByProject: savedProjectActivity(store, environment),
        } : projectActivity,
      });
    }
    if (url.pathname === "/api/agent" || url.pathname === "/api/worker-activity") {
      const detailRequested = url.pathname === "/api/worker-activity";
      const threadId = url.searchParams.get("threadId");
      const environmentId = url.searchParams.get("environmentId");
      const itemId = url.searchParams.get("itemId");
      const attachmentId = url.searchParams.get("attachmentId");
      if (url.searchParams.has("attachmentId") && (!attachmentId || !itemId || itemId.length > 1000 || attachmentId.length > 256))
        throw new Error("Select the exact conversation attachment.");
      const client = environmentId ? connections.workerEnvironmentClient(environmentId) : t3;
      if (!client) return json(res, 403, { error: "This worker computer is no longer connected." });
      if (
        !threadId ||
        threadId.length > 1000 ||
        store.all("coordinators").some((c) => c.thread_id === threadId)
      )
        throw new Error("Choose a worker thread from the agents list.");
      const connection = client.connection();
      const nativeEnvironment = client === t3 && connection?.owner === "tot" &&
        connection.environmentId === store.get("chat-t3-runtime")?.environmentId
        ? connection.environmentId : undefined;
      const canRead = (projectId: string) =>
        client.catalog()?.projects.some((p) => p.id === projectId) === true ||
        // Persona roots live in the host's private chat project, outside the project picker.
        (nativeEnvironment !== undefined && projectId === chatProvider.session()?.projectId &&
          actAs.ownsThread(threadId));
      const view = url.searchParams.get("view");
      const deviceStillAuthorized = () => {
        if (!access.device) return true;
        const device = pairing.devices().find((item) => item.deviceId === access.device!.deviceId);
        return pairing.active(device) && device.scopes.includes("read") &&
          device.tokenHash === access.device.tokenHash;
      };
      const nativeStillCurrent = () =>
        client.connection()?.owner === "tot" &&
        client.connection()?.environmentId === nativeEnvironment &&
        store.get("chat-t3-runtime")?.environmentId === nativeEnvironment &&
        deviceStillAuthorized() &&
        !store.all("coordinators").some((coordinator) => coordinator.thread_id === threadId);
      const nativeOwner = client.connection()?.owner === "tot" ? actAs.threadOwner(threadId) : undefined;
      if (!detailRequested && view === "context") {
        if (!nativeEnvironment || !nativeStillCurrent())
          return json(res, 403, { error: "Context is available for Tot conversations on this host." });
        const contextMeterOnly = url.searchParams.get("meter") === "1";
        const projection = await chatProvider.rpc.request("orchestration.getThreadProjection", { threadId, contextMeterOnly });
        if (!nativeStillCurrent() || projection.thread.id !== threadId || !canRead(projection.thread.projectId))
          return json(res, 403, { error: "This conversation is no longer available." });
        const report = contextMeterOnly ? contextUsage(projection, true) : await contextReport(projection, providerPlugins);
        if (!nativeStillCurrent() || !canRead(projection.thread.projectId)) return json(res, 403, { error: "This conversation is no longer available." });
        return json(res, 200, contextMeterOnly ? { used: report.used, limit: report.limit } : report);
      }
      const workerProgressRequested = detailRequested || view === "worker-progress";
      const projectConversation = nativeOwner?.projectBot === true &&
        (view === "messages" || attachmentId !== null || workerProgressRequested);
      const workerProgress = workerProgressRequested && client.connection()?.owner === "tot" &&
        attachmentId === null && itemId === null && !nativeOwner;
      const workerMessages = workerProgress && url.searchParams.get("detail") === "messages";
      const workerDetail = detailRequested && nativeEnvironment !== undefined && !nativeOwner &&
        attachmentId === null && itemId !== null && itemId.length > 0 && itemId.length <= 1000;
      if (detailRequested && !workerDetail)
        return json(res, 403, { error: "Activity details are unavailable for this thread." });
      const read = (window: ThreadWindowOptions) => readThreadWindow(client, threadId, {
        ...window, projectConversation, workerProgress, workerMessages, workerDetail,
        messagesOnly: view === "messages" || workerProgressRequested,
      }).catch((error: unknown) => {
        if (error instanceof T3Error && error.toolCode === "thread_not_found") return false;
        if (!(error instanceof TotProjectBackendUnavailable) || itemId) throw error;
        return null;
      });
      const present = async (data: Awaited<ReturnType<typeof readThreadWindow>>) => {
        if (!workerProgress) delete data.earlierConversation;
        if (nativeEnvironment) {
          const threadOwner = actAs.threadOwner(threadId);
          const botId = threadOwner?.projectBot ? threadOwner.id : undefined;
          const main = chatProvider.session();
          const owner = actAs.threadOwnerLookup();
          const senderScope = {
            threadId,
            projectId: data.thread.projectId,
            ...(main?.environmentId === nativeEnvironment ? { mainThreadId: main.threadId } : {}),
            mainName: botName(store),
            owner,
            legacyMain: (messageId: string) => Boolean(
              personaThreads.handoffSenderLabel(nativeEnvironment, threadId, messageId, botId),
            ),
            assignedBot: (messageId: string, senderThreadId: string | null | undefined) => {
              if (!botId) return;
              const source = deliveredAssignmentSource(store, {
                environmentId: nativeEnvironment, threadId, messageId, botId, projectId: data.thread.projectId,
              });
              if (!source || (senderThreadId && senderThreadId !== source.threadId)) return;
              const bot = owner(source.threadId);
              if (bot?.projectBot && bot.id === source.botId && bot.projectId === source.projectId &&
                  client.catalog()?.projects.some((project) => project.id === source.projectId)) return bot;
            },
          };
          const scheduled = threadOwner && !threadOwner.projectBot
            ? personaThreads.routineMessages(threadOwner.id, threadId, data.items.flatMap(item =>
                item.type === "user_message" && item.messageId ? [item.messageId] : []))
            : undefined;
          const heldRuns = new Set(data.recentRuns.filter((run) => run.queueHeld).map((run) => run.runId));
          let answeredInputs: PendingInputRecord[] | undefined;
          const requests = projectConversation && botId
            ? projectRequests(store, nativeEnvironment, threadId, botId, data.items) : undefined;
          const presentItem = (item: typeof data.items[number]) => {
            const intake = item.messageId ? store.get(`worker-attachment-intake:${item.messageId}`) : null;
            const clientRequestId = intake?.environmentId === nativeEnvironment && intake.threadId === threadId
              ? intake.clientRequestId
              : item.type === "user_message" && item.messageId
                ? personaThreads.projectClientRequestId(nativeEnvironment, threadId, item.messageId)
                : undefined;
            const senderIdentity = threadSender(item, senderScope);
            const scheduledRoutine = item.type === "user_message" && item.messageId
              ? scheduled?.get(item.messageId) : undefined;
            const { senderThreadId: _senderId, senderThreadTitle: _senderTitle, ...visible } = item;
            const previews = item.type === "user_message" && item.attachments?.length && clientRequestId
              ? photoPreviewIds(store, clientRequestId)
              : undefined;
            const answerId = item.type === "user_message" && item.createdBy === "user" &&
              item.creationSource === "server" && !item.textTruncated && item.text != null
              ? asyncAnswerRequestId(item.messageId) : undefined;
            const answered = answerId
              ? (answeredInputs ??= store.get("pending-input-records", [])).find((input) =>
                  input.environmentId === nativeEnvironment && input.threadId === item.sourceThreadId &&
                  input.requestId === answerId)
              : undefined;
            const attempt = answered ? store.get(`pending-input-attempt:${answered.key}`) : null;
            const questionAnswers = answered && attempt && attempt.schemaHash === answered.schemaHash && item.text != null
              ? questionAnswerPairs(item.text, answered.questions, attempt.answers) : undefined;
            return {
              ...visible,
              ...(item.type === "assistant_message" && item.sourceThreadId === threadId && item.runId && requests?.has(item.runId)
                ? { projectRequest: requests.get(item.runId) } : {}),
              ...(scheduledRoutine ? { scheduledRoutine } : {}),
              ...(questionAnswers ? { questionAnswers } : {}),
              ...(item.attachments?.length ? {
                photos: item.attachments.map((file) => ({
                  ...file, threadId, itemId: item.itemId,
                  ...nativePhotoPreview(previews, file),
                })),
              } : {}),
              ...(clientRequestId ? { clientRequestId } : {}),
              ...(projectConversation && item.type === "user_message" && item.status === "pending"
                ? { queueStatus: item.runId && heldRuns.has(item.runId) ? "held" : "queued" }
                : {}),
              ...(senderIdentity ? { senderIdentity, senderLabel: senderIdentity.name } : {}),
            };
          };
          data.items = data.items.map(presentItem);
          if (data.earlierConversation) data.earlierConversation = presentItem(data.earlierConversation);
        }
        if (workerProgressRequested && !workerProgress)
          data.items = data.items.filter((item) => item.type === "user_message" || item.type === "assistant_message");
        if (client === t3) {
          for (const item of data.items)
            if (item.type === "assistant_message")
              rememberMedia(store, `${threadId}:${item.itemId}`, item.text ?? "");
          if (!workerProgressRequested) await readPublishedArtifacts(store, client, `thread:${threadId}`, threadId, data.items);
          data.artifacts = store.get(`artifacts:thread:${threadId}`, []);
        } else data.artifacts = [];
        return data;
      };
      if (url.searchParams.get("updates") === "1") {
        if (detailRequested) return json(res, 400, { error: "Read an exact activity item." });
        if (!nativeEnvironment)
          return json(res, 501, { error: "Live updates are unavailable for this worker environment." });
        const identity = workerMessages
          ? await client.call("t3_thread_read", {
              threadId, view: "worker-messages", recent: true, limit: 1, maxCharsPerItem: 1, runLimit: 1,
            }).catch((error: unknown) => {
              if (error instanceof T3Error && error.toolCode === "thread_not_found") return false;
              if (!(error instanceof TotProjectBackendUnavailable)) throw error;
              return null;
            })
          : projectConversation
            ? await client.call("t3_thread_read", {
                threadId, view: "project-conversation", recent: true, limit: 1, maxCharsPerItem: 1, runLimit: 1,
              }).catch((error: unknown) => {
                if (error instanceof T3Error && error.toolCode === "thread_not_found") return false;
                if (!(error instanceof TotProjectBackendUnavailable)) throw error;
                return null;
              })
            : await client.call("t3_thread_read", {
                threadId, view: "activity", limit: 1, maxCharsPerItem: 1, runLimit: 1,
              });
        if (res.destroyed) return;
        if (!identity) return json(res, identity === false ? 404 : 503, { error: "This conversation is unavailable." });
        const { thread } = identity;
        const authorized = () => nativeStillCurrent() && thread.threadId === threadId && canRead(thread.projectId);
        const direct = url.searchParams.get("content") === "recent";
        if (!authorized()) return json(res, 403, { error: "This conversation is no longer available." });
        if (!threadUpdates.open(nativeEnvironment, threadId, {
          response: res, authorized,
          suggestions: !!nativeOwner && view === "messages" && url.searchParams.get("suggestions") === "1",
          ...(direct ? { content: { compact: url.searchParams.get("delta") === "1", load: async (sequence) => {
            // The engine read uses the host grant. Presentation and device authorization
            // remain per reader, including when a device is revoked during the read.
            const credential = client.connection()?.credentialId;
            const key = JSON.stringify([nativeEnvironment, credential, threadId, thread.projectId, sequence,
              view, projectConversation, workerProgress, workerMessages, workerDetail, workerProgressRequested]);
            const page = await recentPage(key, () =>
              timeHandoffRpc(store, "history.recent", { threadId }, () => read({ recent: true })));
            if (!page || res.destroyed || !authorized() || client.connection()?.credentialId !== credential ||
                page.thread.threadId !== threadId || page.thread.projectId !== thread.projectId)
              return null;
            return present(structuredClone(page));
          } } } : {}),
        }))
          return json(res, 503, { error: "Live conversation updates are temporarily at capacity." });
        pairing.stream(access.device, direct
          ? { end: () => res.destroy(), once: (event, callback) => res.once(event, callback) }
          : res);
        return;
      }
      const nonnegative = (key: string) => {
        const value = Number(url.searchParams.get(key) ?? 0);
        if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid thread position.");
        return value;
      };
      const beforeItemId = projectConversation ? url.searchParams.get("beforeItemId") : null;
      if (beforeItemId && beforeItemId.length > 1000) throw new Error("Invalid history boundary.");
      const window = url.searchParams.has("itemId")
        ? { itemId: itemId ?? undefined, textOffset: nonnegative("textOffset") }
        : url.searchParams.get("window") === "recent"
          ? { recent: true }
          : url.searchParams.has("beforePosition")
            ? { beforePosition: nonnegative("beforePosition"), beforeItemId: beforeItemId ?? undefined }
            : url.searchParams.has("afterPosition")
              ? { afterPosition: nonnegative("afterPosition") }
              : {};
      const data = await read(window);
      if (res.destroyed) return;
      if (data === false) return json(res, 404, { error: "This thread is no longer available." });
      if (!data)
        return json(res, 503, {
          code: "conversation-backend-unavailable",
          error: "Tot’s conversation backend is temporarily unavailable.",
        });
      if (!deviceStillAuthorized() || (nativeEnvironment && !nativeStillCurrent()))
        return json(res, 403, { error: "This conversation is no longer available." });
      if (data.thread.threadId !== threadId || !canRead(data.thread.projectId)) {
        if (data.thread.threadId === threadId && !client.catalog()) return json(res, 503, {
          code: "conversation-backend-unavailable", error: "Tot is reconnecting to the worker’s project catalog.",
        });
        return json(res, 403, { error: "This thread is no longer available in Tot’s connected projects." });
      }
      if (workerDetail) {
        res.setHeader("cache-control", "private, no-store");
        const item = data.items.find((row) => row.itemId === itemId && row.sourceThreadId === threadId &&
          row.visibility === "local" && row.workerProgress);
        const detail = item?.workerDetail;
        if (!detail)
          return json(res, 200, { detail: { label: "Details", state: "unavailable" } });
        let output = detail;
        if (detail.live && item?.type === "command_execution") {
          const stop = new AbortController();
          const close = () => stop.abort();
          res.once("close", close);
          try {
            // The hub sends a replacement first, including data a viewer missed
            // before reconnecting. Never forward unsanitized appends or resume codes.
            await threadUpdateRpc.request("orchestration.subscribeCommandOutput", { threadId, itemId: item.itemId }, {
              signal: AbortSignal.any([stop.signal, AbortSignal.timeout(1_500)]),
              onItem: (frame) => {
                if (frame.kind !== "replace") return;
                const safe = workerActivityText(frame.text, undefined, true);
                output = {
                  ...detail, ...safe, truncated: safe.truncated || frame.truncated,
                  state: safe.text ? "visible" : frame.running ? "waiting" : "empty",
                };
                stop.abort();
              },
            });
          } catch {
            if (!stop.signal.aborted && !detail.text) output = { ...detail, state: "unavailable" };
          } finally {
            res.off("close", close);
          }
        }
        if (res.destroyed) return;
        if (!nativeStillCurrent() || !canRead(data.thread.projectId))
          return json(res, 403, { error: "This conversation is no longer available." });
        const { live: _live, ...visible } = output;
        return json(res, 200, { detail: visible });
      }
      if (attachmentId) {
        const attachment = data.items.find((item) => item.itemId === itemId)?.attachments
          ?.find((file) => file.id === attachmentId);
        if (!nativeEnvironment || !attachment)
          return json(res, 404, { error: "This attachment is not in the selected conversation message." });
        const { bytes, mimeType } = await chatProvider.rpc.readThreadAttachment(attachment, nativeEnvironment);
        if (!nativeStillCurrent() || !canRead(data.thread.projectId))
          return json(res, 403, { error: "This conversation is no longer available." });
        if (attachment.type === "file")
          return openPdf
            ? issuePdfPreview({ name: attachment.name, bytes }, attachment.mimeType)
            : sendAttachmentDownload(res, attachment.name, bytes);
        if (openPdf) return json(res, 404, { error: "Select a PDF attachment from chat." });
        res.setHeader("content-type", mimeType);
        res.setHeader("content-security-policy", "default-src 'none'; sandbox");
        res.setHeader("x-content-type-options", "nosniff");
        return res.end(bytes);
      }
      await present(data);
      if (!deviceStillAuthorized() || (nativeEnvironment && !nativeStillCurrent()) || !canRead(data.thread.projectId))
        return json(res, 403, { error: "This conversation is no longer available." });
      const id = url.searchParams.get("trackMessageId");
      if (nativeEnvironment && id && /^[a-zA-Z0-9-]{16,80}$/.test(id)) {
        const trackedSend = personaThreads.trackedProjectSend(id, data);
        if (trackedSend) return json(res, 200, { ...data, trackedSend });
      }
      const bounded = nativeEnvironment && window.recent && !id ? boundedRecentHistory(data) : null;
      return json(res, 200, bounded ?? data);
    }
    if (url.pathname === "/api/events") {
      if (url.searchParams.get("chatUpdates") === "1") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        pairing.stream(access.device, res);
        chatUpdateClients.add(res);
        const live = url.searchParams.get("live") === "1";
        if (live) {
          liveChatUpdateClients.add(res);
          syncMainView();
        }
        res.once("close", () => {
          chatUpdateClients.delete(res);
          if (liveChatUpdateClients.delete(res)) syncMainView();
        });
        writeEvent(res, "data: ready\n\n");
        if (live && chatProvider.active()) writeEvent(res, threadFrame(chatProvider.live.snapshot()));
        return;
      }
      const revision = stateFeed.snapshot().rev;
      res.writeHead(200, { "content-type": "text/event-stream", connection: "keep-alive" });
      clients.add(res);
      terminalClients.set(res, deviceControls);
      if (url.searchParams.get("userMessages") === "1") userMessageClients.add(res);
      if (nativeView) nativeClients.add(res);
      pairing.stream(access.device, res);
      res.once("close", () => {
        clients.delete(res);
        terminalClients.delete(res);
        userMessageClients.delete(res);
        nativeClients.delete(res);
      });
      if (
        !writeEvent(
          res,
          `data: ${JSON.stringify({ revision, rev: revision, topics: [], scopes: [] })}\n\n`,
        )
      )
        return;
      if (!writeEvent(res, hostUpdateFrame(hostAppUpdates.view()))) return;
      if (chatProvider.active() && !nativeView)
        writeEvent(res, threadFrame(chatProvider.live.snapshot()));
      writeEvent(res, agentTerminalsFrame(deviceControls));
      return;
    }
    if (url.pathname === "/auth/projects/callback") {
      const result = await projects.finishImport(url.searchParams);
      store.set("tot-project-import-completed", result);
      notify(["discovery", "agents"]);
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(
        `<!doctype html><title>Tot project import</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:16px system-ui;background:#111;color:#eee;max-width:30rem;margin:15vh auto;padding:1.5rem;line-height:1.6}h1{line-height:1.2}</style><h1>Project import finished</h1><p>${result.imported.length} imported; ${result.unavailable.length} unavailable. Switch back to the Tot app and choose Refresh projects in Settings → Projects. Your existing T3 Code threads stay in place.</p>`,
      );
      return;
    }
    if (["/auth/callback", "/auth/managed/callback"].includes(url.pathname)) {
      const client = url.pathname === "/auth/managed/callback" ? connections.managed : t3;
      await client.finishAuth(url.searchParams);
      await client.discover();
      store.set("connectionError", null);
      engine.recover();
      notify();
      res.writeHead(303, { location: "/?connected=1" });
      res.end();
      return;
    }
    if (hostArtwork) {
      res.setHeader("cache-control", "private, max-age=86400");
      return sendResponse(
        req, res, 200,
        readFileSync(new URL("../public/assets/tot-marble.png", import.meta.url)),
        "image/png",
      );
    }
    if (viewerPath === "/")
      return sendResponse(
        req, res, 200, "Tot host is running. Open Tot on your desktop or iPhone to continue.\n",
        "text/plain; charset=utf-8",
      );
    const name = isViewerPath ? decodeURIComponent(viewerPath).slice(1) : "";
    if (!name || !viewerBuildFiles()?.has(name))
      return json(res, 404, { error: "Not found." });
    const path = resolve(builtDir, name);
    if (!path.startsWith(builtDir.endsWith(sep) ? builtDir : builtDir + sep) ||
        !statSync(path, { throwIfNoEntry: false })?.isFile())
      return json(res, 404, { error: "Not found." });
    if (extname(name) !== ".html") res.setHeader("cache-control", "no-cache");
    res.setHeader(
      "content-type",
      {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".wasm": "application/wasm",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".webp": "image/webp",
        ".woff2": "font/woff2",
        ".ico": "image/x-icon",
      }[extname(name)] ?? "application/octet-stream",
    );
    if (name === "office.html" || /^static\/(?:worker|docxWorker|xlsxSessionWorker|pptxSessionWorker)-[\w-]+\.js$/.test(name)) res.setHeader("content-security-policy", officePolicy);
    cacheClientAsset(res, path);
    return sendResponse(req, res, 200, await readFile(path));
  } catch (error) {
    if (["/auth/callback", "/auth/managed/callback"].includes(url.pathname)) {
      store.set(
        url.pathname === "/auth/managed/callback" ? "connectionError:managed" : "connectionError",
        errorMessage(error),
      );
      notify();
      // Never return codes, state, or tokens in a page or logs.
      res.writeHead(303, {
        location: `/?connectionError=${encodeURIComponent(errorMessage(error))}`,
      });
      res.end();
    } else
      json(res, isRecord(error) && typeof error.status === "number" ? error.status : 400, {
        error: errorMessage(error),
      });
  } finally {
    finishOrder?.(orderedAccepted);
  }
});
server.on("upgrade", (req, socket, head) => {
  const path = new URL(req.url ?? "/", origin).pathname;
  if (path === VOICE_SOCKET_PATH) {
    if (!req.headers.host || !allowedHosts.has(req.headers.host)) return socket.destroy();
    const sockets = voiceRegistry.current;
    if (!sockets) return socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    sockets.upgrade(req, socket, head);
    return;
  }
  if (path === "/api/desktop-browser/socket" || path === "/chat/browser-runtime/socket") {
    if (
      !req.headers.host ||
      !allowedHosts.has(req.headers.host) ||
      (req.headers.origin && !allowedOrigins.has(req.headers.origin))
    )
      return socket.destroy();
    desktopBrowsers.sockets.upgrade(req, socket, head);
    return;
  }
  if (
    !req.headers.host ||
    !allowedHosts.has(req.headers.host) ||
    !isNativeRequest(new URL(req.url ?? "/", origin).pathname)
  ) {
    socket.destroy();
    return;
  }
  nativeWeb.upgrade(req, socket, head);
});
const startup = new AbortController();
/**
 * Tot answers as soon as its own state is loaded. Chat runtime integrity checks, startup,
 * authorization and discovery are independent of the listener and desktop browser registration.
 * Recovery still waits for the backend setup to finish.
 */
const backendReady = (async () => {
  try {
    await workerTransport.start();
    startup.signal.throwIfAborted();
    await chatRuntime.start(startup.signal);
    startup.signal.throwIfAborted();
    if (store.get("chat-t3-runtime")?.phase === "ready")
      await chatProvider.rpc.provisionAuthorization();
    if (store.get("chat-t3-runtime")?.phase === "ready")
      try {
        await projects.initialize();
        store.set("tot-project-error", null);
      } catch (error) {
        store.set("tot-project-error", projectError(error));
      }
    if (chatProvider.active()) await chatProvider.discover();
  } catch (error) {
    if (!startup.signal.aborted) store.set("chat-connection-error", errorMessage(error));
  }
  if (!startup.signal.aborted) notify();
})();
const pruneTemporary = () => {
  if (!startup.signal.aborted)
    void pruneChatTemporaryCache(join(dataDir, "chat", "tmp")).catch(() => {});
};
const cacheCleanup = setInterval(pruneTemporary, 24 * 60 * 60 * 1000);
// Poll registered repositories independently of PR cards. A teammate's merge
// may have no Tot worker, and a slow remote must not hold up cleanup or launches.
let syncingBranches = false;
async function refreshDefaultBranches() {
  if (syncingBranches || closing || engine.stopped) return;
  syncingBranches = true;
  try {
    const rpc = chatProvider.rpc;
    const runtime = rpc.runtime();
    const current = () => {
      const connection = store.get("connection");
      return !closing && !engine.stopped && connection?.owner === "tot" &&
        connection.environmentId === runtime.environmentId &&
        store.get("chat-t3-runtime")?.environmentId === runtime.environmentId;
    };
    if (!current()) return;
    const queue = settingsProjects(await rpc.projectSnapshot(), runtime)
      .filter(p => !p.deletedAt && p.workspaceRoot && !p.id.startsWith("tot-group:"));
    const next = async () => {
      while (current()) {
        const project = queue.shift();
        if (!project) return;
        const { id, workspaceRoot: root } = project;
        const key = `default-branch-sync:${id}`;
        try {
          const result = await syncDefaultBranch(root, async () => {
            const snapshot = await rpc.shellSnapshot();
            if (!current() || !snapshot.projects.some(p =>
              p.id === id && !p.deletedAt && p.workspaceRoot === root)) return false;
            assertExternalProjectIdle(store, id, runtime.environmentId);
            return ![...snapshot.threads, ...snapshot.archivedThreads].some(thread =>
              !thread.deletedAt && thread.projectId === id && (!thread.worktreePath || thread.worktreePath === root) &&
              (thread.activeRunId || thread.pendingRuntimeRequest || thread.pendingBackgroundTasks?.length ||
                ["queued", "preparing", "starting", "running", "waiting"].includes(thread.activityRunStatus ?? thread.status)));
          });
          if (!current()) return;
          if (result.status === "unmanaged") {
            store.delete(key);
            continue;
          }
          const previous = store.get<{ commit?: string; preview?: string; status?: string }>(key);
          let preview = previous?.commit === result.commit ? previous?.preview : undefined;
          if (result.status === "updated" || (result.status === "tracking-current" && previous &&
              (previous.commit !== result.commit || previous.status === "busy" || preview === "unverified")))
            preview = await chatProvider.terminals.recheckPreview(root).catch(() => "unverified");
          if (current()) store.set(key, { ...result, preview });
        } catch {
          // Transport errors can contain credentials. Retry on the next refresh.
          if (current()) store.set(key, { status: "sync-unavailable" });
        }
      }
    };
    await Promise.all([next(), next(), next()]);
  } catch {
    // The host may be reconnecting. The next refresh takes a new inventory.
  } finally {
    syncingBranches = false;
  }
}
void backendReady.then(async () => {
  if (startup.signal.aborted) return;
  pruneTemporary();
  void refreshDefaultBranches();
  await retryWorkerLinks(store, chatProvider.ownPullRequests());
  await mergedWorktreeCleanup.reconcile();
}).catch((error) => {
  if (!startup.signal.aborted) store.set("pull-request-refresh-error", errorMessage(error));
});
privateSettlement.start();
keepIdleConnections(server);
server.listen(port, "127.0.0.1", () => {
  console.log(`Tot is ready at ${origin}`);
  webhookRelays.online();
  if (!process.env.TOT_PUBLIC_ORIGIN && savedNetwork?.enabled && savedNetwork.mode === "embedded") {
    try {
      builtinTailnet.start(savedNetwork.hostname ?? tailnetHostname(pairing.instanceId));
    } catch (error) {
      console.error(errorMessage(error));
    }
  }
  void backendReady.then(() => {
    if (startup.signal.aborted) return;
    engine.recover();
    void deploymentCatchup.tick().catch(() => {});
    if (chatProvider.active() && chatProvider.session()?.state === "idle")
      void chatProvider
        .refreshInstructions()
        .catch((error: unknown) => store.set("chat-instruction-error", errorMessage(error)));
    void pendingInputs.refresh();
    void hapstackUpdates.check();
    void engine.restoreReferences().catch((error) => {
      store.set("tracking-recovery-error", errorMessage(error));
      notify();
    });
  });
});
/**
 * Folders on the Tot host, for picking a project from any device: names only, never file contents.
 * Hidden folders are left out; a folder with .git is marked as a repository.
 */
async function browseFolders(path: string) {
  const [{ readdir, stat }, { join, resolve, dirname, isAbsolute }] = await Promise.all([
    import("node:fs/promises"),
    import("node:path"),
  ]);
  const home = homedir();
  const target = resolve(path && isAbsolute(path) ? path : path ? join(home, path) : home);
  const entries = await readdir(target, { withFileTypes: true }).catch(() => {
    throw Object.assign(new Error("That folder can't be opened on the Tot host."), { status: 400 });
  });
  const folders = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map(async (entry) => {
        const fullPath = join(target, entry.name);
        const repository = await stat(join(fullPath, ".git")).then(
          () => true,
          () => false,
        );
        return { name: entry.name, path: fullPath, repository };
      }),
  );
  folders.sort(
    (a, b) => Number(b.repository) - Number(a.repository) || a.name.localeCompare(b.name),
  );
  return {
    path: target,
    parent: target === dirname(target) ? null : dirname(target),
    home,
    repository: await stat(join(target, ".git")).then(
      () => true,
      () => false,
    ),
    machine: hostname(),
    folders: folders.slice(0, 500),
  };
}
/** A backend that is still starting reports a bare network error; say what is actually happening. */
function projectError(error: unknown) {
  const message = errorMessage(error);
  return /fetch failed|ECONNREFUSED|socket hang up/i.test(message)
    ? "Tot's project backend isn't reachable yet. It retries on its own."
    : message;
}
// Tot's own thread events go to every open client as they arrive, separate from state changes.
const threadFrame = (frame: ThreadFrame) => `event: thread\ndata: ${JSON.stringify(frame)}\n\n`;
const agentTerminalsFrame = (canStop: boolean) =>
  `event: agent-terminals\ndata: ${JSON.stringify({ terminals: chatProvider.terminals.current(), canStop })}\n\n`;
const publishTerminals = () => {
  for (const [response, canStop] of terminalClients)
    if (response.writableLength > 1_000_000) response.end();
    else writeEvent(response, agentTerminalsFrame(canStop));
};
const stopTerminals = chatProvider.terminals.watch(publishTerminals);
const stopUserMessages = streamUserMessages(projector, userMessageClients, () => sendChatUpdate("main"));
const stopThread = chatProvider.live.subscribe((frame) => {
  if (frame.type === "snapshot") syncMainView();
  if (!chatProvider.active()) return;
  const text = threadFrame(frame);
  for (const response of clients) if (!nativeClients.has(response)) writeEvent(response, text);
  for (const response of liveChatUpdateClients) writeEvent(response, text);
});
const heartbeat = setInterval(() => {
  syncMainView();
  threadUpdates.heartbeat();
  for (const response of chatUpdateClients) writeEvent(response, ": heartbeat\n\n");
  for (const response of clients) writeEvent(response, ": heartbeat\n\n");
}, 25000);
// Recovery and reconciliation only react to Tot's own task data, so they run when it has changed
// since their last pass, plus a 30s heartbeat for anything external. Their own writes do not count,
// and neither do transport cursors or push receipts, which move constantly while workers stream.
let reconciledRevision = -1;
let reconciledAt = 0;
let reconciling = false;
const reconcile = async () => {
  if (reconciling) return;
  if (store.taskReadRevision === reconciledRevision && Date.now() - reconciledAt < 30_000) return;
  reconciling = true;
  try {
    await Promise.allSettled([
      projects
        .recover()
        .then(() => store.get("tot-project-error") && store.set("tot-project-error", null))
        .catch((error) => store.set("tot-project-error", projectError(error))),
      Promise.resolve().then(() => engine.recover()),
      Promise.resolve().then(() => chatHandoff.recover()),
      workerStream.recover(),
      Promise.resolve().then(() => workerTransport.recover()),
      workerStream.wake(),
      shipmentCleanup.reconcile(),
      taskLifecycle.reconcileCommands(),
      Promise.resolve().then(() => retireUnsentControls(store)),
    ]);
  } finally {
    reconciledRevision = store.taskReadRevision;
    reconciledAt = Date.now();
    reconciling = false;
  }
};
// Recovery used to start after the backend setup it depends on; it still waits for that pass.
let backendSettled = false;
void backendReady.finally(() => {
  backendSettled = true;
});
const tickRoutines = () =>
  void routines.tick().catch((error) => store.set("routine-scheduler-error", errorMessage(error)));
// Use the same scheduler and startup gate as timer recovery. Multiple accepted events share a wake.
let eventWakeScheduled = false;
routines.onEventPending = () => {
  if (eventWakeScheduled) return;
  eventWakeScheduled = true;
  void backendReady.then(() => {
    eventWakeScheduled = false;
    if (!startup.signal.aborted) tickRoutines();
  });
};
const recovery = setInterval(() => {
  if (!backendSettled) return;
  void reconcile();
  // Icon files can change without a project mutation. The feed only publishes changed metadata.
  if (clients.size && t3.connection()) notify(["discovery"]);
  // Time-based work keeps its cadence: schedules, stream reconnects and native polls.
  tickRoutines();
  void voiceThreads.flush();
  void deploymentCatchup.tick().catch(() => {});
  environmentStreams.tick();
  void chatProvider.threadWatchHost.tick().catch(() => {});
  void pendingInputs.refresh();
  void push.poll().catch(() => {});
  if (
    (clients.size || push.native.liveActivities.tracking()) &&
    connections.clients().some((client) => client.connection()) && !unchangedIdleAgents()
  )
    void refreshAgents().catch(() => {});
}, 5000);
const hapstackRefresh = setInterval(() => {
  void hapstackUpdates.check();
}, HAPSTACK_CHECK_MS);
hapstackRefresh.unref();
const stopEnvironments = watchEnvironments(connections, () => notify(["connection", "agents"]));
// Tot Chat's own thread lists its linked pull requests through its backend, like any T3 thread.
const readTotThread = async () => (await chatProvider.ownPullRequests()?.list()) ?? [];
let refreshingPullRequests = false;
const pullRequestRefresh = setInterval(async () => {
  if (refreshingPullRequests || engine.stopped) return;
  refreshingPullRequests = true;
  void refreshDefaultBranches();
  try {
    await retryWorkerLinks(store, chatProvider.ownPullRequests());
    const ids = new Set(
      store
        .get("pull-request-cards", [])
        .filter(
          (card) =>
            card.state !== "closed" &&
            (card.state !== "merged" ||
              card.error ||
              card.source !== "github_live" ||
              !card.headCommit ||
              !card.mergeCommit),
        )
        .map((card) => card.workId),
    );
    let changed = false;
    for (const id of ids) {
      const work = engine.work(id);
      if (!work) continue;
      // eslint-disable-next-line react-doctor/async-await-in-loop -- pull-request refresh shares one card store across works
      if (await syncPullRequests(store, t3, work, { readTotThread })) changed = true;
    }
    if (changed) notify();
  } catch (error) {
    store.set("pull-request-refresh-error", errorMessage(error));
  } finally {
    await mergedWorktreeCleanup.reconcile();
    refreshingPullRequests = false;
  }
}, 60000);
function close() {
  if (closing) return;
  closing = true;
  startup.abort();
  deploymentCatchup.close();
  clearTimeout(pullSignal);
  webhookRelays.close();
  const tailnetStopped = builtinTailnet.stop();
  mergedWorktreeCleanup.close();
  stopEnvironments();
  environmentStreams.close();
  taskLifecycle.close();
  shipmentSettlement.close();
  privateSettlement.close();
  push.close();
  nativeWeb.close();
  threadUpdates.close();
  threadUpdateRpc.close();
  stopThread();
  stopUserMessages();
  stopTerminals();
  stateFeed.close();
  engine.stopped = true;
  workerStream.close();
  const transportStopped = workerTransport.close();
  provider.close();
  pairing.close();
  desktopBrowsers.close();
  voiceRegistry.current?.closeAll("Tot is restarting. Start voice again in a moment.");
  clearInterval(heartbeat);
  clearInterval(recovery);
  clearInterval(hapstackRefresh);
  clearInterval(pullRequestRefresh);
  clearInterval(cacheCleanup);
  for (const response of clients) response.end();
  for (const response of chatUpdateClients) response.end();
  const listenerStopped = new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeAllConnections();
  // Intake persists writes synchronously. Exit as soon as owned resources drain,
  // even when unrelated upstream sockets are still referenced. The native worker
  // engine has its own separate, ordered restart checkpoint.
  void Promise.allSettled([listenerStopped, tailnetStopped, transportStopped, appConnections.close(), closeOfficeSessions()]).then(() => process.exit(0));
  // Keep the bound for hung sockets or a helper that refuses to exit.
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on("SIGINT", close);
process.on("SIGTERM", close);
watchServiceLease(close);
