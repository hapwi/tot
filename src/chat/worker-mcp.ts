import {
  projectVerificationGuidance,
  workerUserEvidence,
} from "../../backend/packages/shared/src/totProjectGuidance.ts";
import { ownerRequestId, recordRequestOwner, requestNextStep, requestProgress, saveRequestNextStep } from "../request-owner.ts";
import { isDeepStrictEqual } from "node:util";
import {
  retainWorkerDelivery,
  acceptWorkerDelivery,
  continuedUserRequest,
  requestGate,
} from "./requests.ts";
import { finishedWriterResult } from "./control-scope.ts";
import { bindActingFor } from "../acting-for.ts";
import { controlAgent } from "../job-control.ts";
import {
  canIsolateProject,
  independentWriterBase,
  existingWorktreeBinding,
  foldWorkspaceArguments,
  isLocalEnvironment,
} from "./project-history.ts";
import { applySpecialist, withSpecialist } from "../specialists.ts";
import { assertExternalProjectIdle } from "../projects.ts";
import { listMcpTools, type T3 } from "../t3.ts";
import { taskChangeCurrent } from "../task-change.ts";
import {
  verifyFreshTaskResume,
  lockTaskLaunch,
  taskResumeCurrent,
  verifyFreshTaskChange,
} from "../task-resumption.ts";
import type { PeerHandoffProof } from "../shared/routing.ts";
import type { CoordinatorBinding } from "../provider/coordinator-base.ts";
import type { ChatProjection } from "./contracts.ts";
import type { WorkRow } from "../shared/records.ts";
import type { DeveloperBrief, McpTool, NativeMcpAcceptance } from "../shared/worker-mcp.ts";
import { conciseTaskTitle } from "../shared/task-title.ts";
import type { T3ToolOutput } from "../shared/t3-contracts.ts";
import { isRecord } from "../shared/json.ts";
import { workspaceBinding } from "../project-routing.ts";
import { checkedTaskContract, assertContractScope } from "../task-contract.ts";
import {
  mintWorkerCapability,
  hasSignedWorkerTools,
  workerReportingChannels,
  workerReportingRoute,
  workerReportingInstructions,
  nativeWorkerReporting,
} from "../worker-capability.ts";
import { projectToolAllowed, toolBoundaryMessage } from "../tool-boundaries.ts";

function acceptance(value: unknown): NativeMcpAcceptance {
  if (!isRecord(value) || typeof value.threadId !== "string" || !value.threadId)
    throw new Error(
      "T3 acceptance did not identify its thread. Preserve the receipt for reconciliation.",
    );
  if (
    (value.runId != null && typeof value.runId !== "string") ||
    (value.projectId != null && typeof value.projectId !== "string") ||
    (value.status != null && typeof value.status !== "string")
  )
    throw new Error("T3 returned invalid worker acceptance metadata. Preserve its receipt.");
  const selection =
    isRecord(value.modelSelection) && typeof value.modelSelection.instanceId === "string"
      ? {
          ...value.modelSelection,
          instanceId: value.modelSelection.instanceId,
          model: typeof value.modelSelection.model === "string" ? value.modelSelection.model : null,
        }
      : undefined;
  const {
    runId: _runId,
    projectId: _projectId,
    status: _status,
    modelSelection: _modelSelection,
    ...metadata
  } = value;
  return {
    ...metadata,
    threadId: value.threadId,
    ...(typeof value.runId === "string" || value.runId === null ? { runId: value.runId } : {}),
    ...(typeof value.projectId === "string" ? { projectId: value.projectId } : {}),
    ...(typeof value.status === "string" ? { status: value.status } : {}),
    ...(selection ? { modelSelection: selection } : {}),
  };
}
import { preparedBriefForId, preparedBriefForMessage, preparedBriefId } from "./developer-brief.ts";
import { mergeRetained } from "../accepted-runs.ts";
import { defaultWorkerSelection, requestedModelSelection } from "./requested-provider.ts";
import { withResolvedEffort } from "../shared/reasoning-effort.ts";
import type { WorkflowPin } from "../shared/settings.ts";
import { requestWorkflow, workerWorkflowContext } from "../hapstack-context.ts";
import { workerMemoryBrief } from "../personal-memory.ts";
import { projectContextBrief } from "../project-context.ts";
import { projectEvidencePractice, workerProjectEvidence } from "../project-evidence.ts";
import { taskTarget, versionedTitle } from "../task-target.ts";
import { createHash } from "node:crypto";
import { rememberNativePullRequests } from "./result-cards.ts";
import { ensureGoal } from "../goal-progress.ts";
import {
  assertWriterAvailable,
  canonicalTaskId,
  continuationGate,
  isolatedWorkspace,
  isolatesOnBusyCheckout,
  reserveAvailableScope,
  snoozedWriter,
  WriterBusyError,
  type WorkspaceBinding,
} from "../autonomous-coordination.ts";
import { taskLifecycle } from "../task-lifecycle.ts";
import { projectOwner } from "../project-routing.ts";
import { assertOrderedContinuation, bindOrderedContinuation } from "../ordered-work.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { isT3RoutineTool } from "../routines.ts";
import { CATALOG_TOOL, CatalogMemory, withFreshCatalog } from "./catalog-memory.ts";
import { backendCatalogArgs } from "./compact-catalog.ts";
import { dispatchNativeProject } from "./native-project-dispatch.ts";
import { projectRoutineScope, assertProjectRoutineTarget } from "./project-routines.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const catalogIdentity = (connection: ReturnType<T3["connection"]>) =>
  connection ? hash([connection.endpoint, connection.environmentId, connection.credentialId]) : null;
const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"];

const environmentProperty = {
  type: "string",
  description:
    "T3 environmentId of the computer that runs this work (see t3_project_list). Required only when the project id exists on more than one connected computer.",
};
// With additional computers configured, a launch may name the environment. Tot strips the field
// before the call, and the declared property keeps schema validation (including
// additionalProperties:false) from rejecting it. With a single computer the schema is untouched.
export function withEnvironmentChoice(tools: McpTool[]): McpTool[] {
  return tools.map((tool) => {
    const properties = tool.inputSchema?.properties;
    if (tool.name !== "t3_thread_launch" || !isRecord(properties)) return tool;
    return {
      ...tool,
      inputSchema: {
        ...tool.inputSchema,
        properties: { ...properties, environmentId: environmentProperty },
      },
    };
  });
}

// Regular T3 lists hidden child threads unless told otherwise. Tot lists visible top-level
// conversations by default and leaves child inspection to an explicit includeSubagents:true.
export function topLevelThreadList(tool: McpTool): McpTool {
  return tool.name === "t3_thread_list"
    ? {
        ...tool,
        description:
          `${tool.description ?? ""} Tot lists only visible top-level conversations unless includeSubagents is true; set it only to inspect child threads deliberately.`.trim(),
      }
    : tool;
}

/** Resolve saved briefs server-side; the model never has to echo their content. */
export function withPreparedBrief(tool: McpTool): McpTool {
  if (
    !["t3_thread_launch", "t3_thread_send"].includes(tool.name) ||
    !isRecord(tool.inputSchema?.properties)
  )
    return tool;
  return {
    ...tool,
    description: `${tool.description ?? ""} For new assignments pass briefId from tot_prepare_brief instead of message. Related follow-ups need only the existing threadId and a short message; auto steers a running thread or continues an idle one.`,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        briefId: { type: "string", pattern: "^[a-f0-9]{64}$" },
        label: {
          type: "string",
          minLength: 1,
          maxLength: 60,
          description:
            "Always give a short title for this piece of work, 3 to 6 words naming the outcome, such as 'Redesign payment methods card'. No provider names, filler or the user's phrasing. It titles the thread and its result cards.",
        },
        // eslint-disable-next-line unicorn/no-thenable -- `then` is the persisted follow-up step string in task-then records and the launch tool argument, never a promise method
        then: {
          type: "string",
          maxLength: 500,
          description:
            "What you will do yourself once this worker finishes, such as opening its page with tot_browser_open. Tot hands this back to you with the result.",
        },
        ...(tool.name === "t3_thread_launch"
          ? {
              project: {
                type: "string",
                description: "The project's name, instead of projectId. No project lookup needed.",
              },
              brief: {
                type: "object",
                description:
                  "The brief itself (the same fields as tot_prepare_brief), instead of preparing it first. One call hands off the work.",
              },
            }
          : {}),
      },
      required: [
        ...new Set([
          ...(Array.isArray(tool.inputSchema.required)
            ? tool.inputSchema.required.filter(
                (key) =>
                  key !== "message" && (tool.name !== "t3_thread_launch" || key !== "projectId"),
              )
            : []),
          ...(tool.name === "t3_thread_launch" ? ["label"] : []),
        ]),
      ],
      anyOf: [
        { required: ["message"] },
        { required: ["briefId"] },
        ...(tool.name === "t3_thread_launch" ? [{ required: ["brief"] }] : []),
      ],
    },
  };
}

// The regular T3 instance owns the schemas, implementations and execution state.
// Tot supplies caller context across the instance boundary and retains acceptance
// receipts for its project-lead harness. It does not implement another launcher.
export class WorkerMcp {
  chat: T3ChatCoordinator;
  pending = new Set<string>();
  catalog: { identity: string; tools: McpTool[]; checkedAt: number } | null = null;
  private refreshing: { key: string; promise: Promise<McpTool[]> } | null = null;
  unreachable = new Map<string, number>();
  catalogs = new CatalogMemory();
  private presented: { source: McpTool[]; remotes: boolean; tools: McpTool[] } | null = null;

  constructor(chat: T3ChatCoordinator) {
    this.chat = chat;
    this.pending = new Set();
  }
  /**
   * Clients that can advertise T3's tool schema: those allowed to start work first, then any other
   * connected worker. Advertising is not an action, so a turned-off or unreachable local T3 never
   * blocks the catalog while an enabled remote is ready.
   */
  catalogClients() {
    if (this.chat.worker.roles?.ownedProjects && this.chat.worker.connection()?.owner !== "tot")
      return [];
    if (this.chat.worker.connection()?.owner === "tot") return [this.chat.worker];
    const roles = this.chat.worker.roles;
    if (!roles) return [this.chat.worker];
    const preferred = roles.launchTargets().map((target) => target.client);
    const preferredClients = new Set(preferred);
    return [
      ...preferred,
      ...[roles.worker, ...roles.remotes.values()].filter(
        (client) => client.connection() && !preferredClients.has(client),
      ),
    ];
  }
  async tools() {
    const source = await this.rawTools();
    const remotes = Boolean(this.chat.worker.roles?.registry().remotes.length);
    if (this.presented?.source === source && this.presented.remotes === remotes)
      return this.presented.tools;
    const tools = source
      .filter((tool) => projectToolAllowed(tool.name))
      .map(topLevelThreadList)
      .map(withPreparedBrief)
      .map(withFreshCatalog)
      .map(withSpecialist);
    const presented = remotes ? withEnvironmentChoice(tools) : tools;
    this.presented = { source, remotes, tools: presented };
    return presented;
  }
  async rawTools() {
    const identityOf = (client: T3) => catalogIdentity(client.connection());
    const clients = this.catalogClients().flatMap((client) => {
      const identity = identityOf(client);
      return identity ? [{ client, identity }] : [];
    });
    if (!clients.length) return [];
    if (
      this.catalog &&
      Date.now() - this.catalog.checkedAt < 30000 &&
      clients.some(({ identity }) => identity === this.catalog?.identity)
    )
      return this.catalog.tools;
    const key = hash(clients.map(({ identity }) => identity));
    if (this.refreshing?.key === key) return this.refreshing.promise;
    const discover = async (): Promise<McpTool[]> => {
      let failure: unknown = new Error("Regular T3 did not advertise its MCP tools.");
      for (const candidate of clients) {
        const { client, identity } = candidate;
        // A client that just failed is skipped while another can answer.
        if (
          (this.unreachable.get(identity) ?? 0) > Date.now() - 30000 &&
          candidate !== clients.at(-1)
        )
          continue;
        const assertCurrent = () => {
          if (identityOf(client) !== identity)
            throw new Error("The worker connection changed during tool discovery.");
        };
        try {
          const catalog = await listMcpTools({
            rpc: async (...args) => {
              assertCurrent();
              const page = await client.rpc(...args);
              assertCurrent();
              return page;
            },
          });
          assertCurrent();
          const tools = catalog.filter((tool: McpTool) => !isT3RoutineTool(tool.name));
          this.unreachable.delete(identity);
          if (this.refreshing?.promise === promise)
            this.catalog = { identity, tools, checkedAt: Date.now() };
          return tools;
        } catch (error) {
          if (identityOf(client) === identity) this.unreachable.set(identity, Date.now());
          failure = error;
        }
      }
      throw failure;
    };
    const promise = discover().finally(() => {
      if (this.refreshing?.promise === promise) this.refreshing = null;
    });
    this.refreshing = { key, promise };
    return promise;
  }
  /** The T3 environment this call belongs to: the project's for launches, the thread's otherwise. */
  target(name: string, args: Record<string, unknown>) {
    const { chat } = this;
    const roles = chat.worker.roles;
    const requested = typeof args.environmentId === "string" ? args.environmentId : null;
    if (!roles) return chat.worker;
    if (name === "t3_thread_launch" && typeof args.projectId === "string")
      return roles.resolveProject(args.projectId, requested).client;
    if (typeof args.threadId === "string") {
      const environments = new Set<string>();
      for (const work of chat.store.all("work"))
        for (const worker of chat.store.get(`workers:${work.id}`, []))
          if (worker.threadId === args.threadId && worker.environmentId)
            environments.add(worker.environmentId);
      if (environments.size > 1)
        throw new Error(
          "That thread id is saved in more than one environment. Name the environmentId.",
        );
      const [saved] = environments;
      if (saved && requested && saved !== requested)
        throw new Error("That thread belongs to a different environment than the one named.");
      if (saved) return roles.forEnvironment(saved);
    }
    if (requested) {
      const named = roles.workerEnvironmentClient(requested);
      if (!named) throw new Error("That environmentId is not a connected project worker.");
      return named;
    }
    // Reads may use any ready computer. A mutation never lands on an environment turned off for new work.
    const open = roles.launchTargets().map((target) => target.client);
    const mutating =
      name !== "read_pull_request_guide" &&
      !/(_read|_list|_status|_capabilities|_search)$/.test(name);
    if (open.length === 1 || (open.length && !mutating)) return open[0];
    if (open.length > 1)
      throw new Error("Several computers are enabled. Name the environmentId for this call.");
    if (!mutating) {
      const any = this.catalogClients().find((client) => client.connection());
      if (any) return any;
    }
    throw new Error(
      "No connected computer is enabled for new work. Turn one on in Settings → Host & devices → Where work runs.",
    );
  }
  /** Answers the project list from every environment that can start work, tagged by environment. */
  projectList() {
    const roles = this.chat.worker.roles;
    if (!roles) return null;
    const targets = roles.launchTargets();
    if (targets.length === 1 && targets[0].key === "primary") return null;
    const projects = targets.flatMap((target) =>
      target.projects.map(({ workspaceRoot, ...project }) => ({
        ...project,
        environmentId: target.environmentId,
        environmentLabel: target.label,
        ...(target.key === "primary" ? { workspaceRoot } : { remoteWorkspaceRoot: workspaceRoot }),
      })),
    );
    const structuredContent = { projects, nextCursor: null };
    return {
      structuredContent,
      content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    };
  }
  async call(
    binding: CoordinatorBinding,
    name: string,
    input: unknown,
    invocationProjection?: ChatProjection,
  ) {
    const held: (() => void)[] = [];
    try {
      return await this.dispatchCall(binding, name, input, invocationProjection, held);
    } catch (error) {
      if (
        !(error instanceof WriterBusyError) ||
        !["t3_thread_launch", "t3_thread_send"].includes(name) ||
        !isRecord(input)
      )
        throw error;
      // Keep the requested checkout: overlap does not authorize a worktree or guarantee that
      // its eventual merge and managed removal are available. Start after the writer hands off.
      const queuedInput = { ...input };
      if (name === "t3_thread_launch" && typeof input.message === "string") {
        const brief = preparedBriefForMessage(this.chat.store, input.message);
        if (brief) {
          queuedInput.briefId = preparedBriefId(brief);
          delete queuedInput.message;
        }
      }
      return queueBehindWriter(
        this.chat.store,
        error.blockingWorkId,
        name,
        queuedInput,
        binding.workId,
      );
    } finally {
      for (const release of held) release();
    }
  }
  private async dispatchCall(
    binding: CoordinatorBinding,
    name: string,
    input: unknown,
    invocationProjection?: ChatProjection,
    held: (() => void)[] = [],
  ) {
    if (["create_threads", "delegate_task"].includes(name))
      throw new Error(
        "Project workers require a prepared task contract and t3_thread_launch; native research uses Tot's own backend.",
      );
    if (isT3RoutineTool(name))
      throw new Error(
        "Use tot_routine: Tot owns its routines, separately from T3 scheduled tasks.",
      );
    if (!projectToolAllowed(name)) throw new Error(toolBoundaryMessage);
    if (!isRecord(input)) throw new Error("T3 tool arguments must be an object.");
    const sourceWorkId = binding.sourceWorkId ?? binding.workId;
    const { chat } = this,
      { store } = chat;
    const authority = chat.source(binding),
      verified = await authority.verify(invocationProjection);
    if (store.get(`report-only:${sourceWorkId}`))
      throw new Error(
        "This pending report permits visible delivery only, not historical reads or mutations.",
      );
    const owned = chat.worker.roles?.ownedProjects || chat.worker.connection()?.owner === "tot";
    if (!this.catalogClients().some((client) => client.connection()))
      throw new Error(
        owned
          ? "Tot’s project backend is not ready. Check Tot on the host and try again."
          : "T3 Code is not connected. Project work is unavailable until it reconnects; Tot chat and research remain available.",
      );
    if (!(await this.tools()).some((tool) => tool.name === name))
      throw new Error(
        owned
          ? "This tool is not available on Tot’s project backend."
          : "This tool is not advertised by the connected T3 instance.",
      );
    const args: Record<string, unknown> = { ...input };
    // Tot keeps the user's remaining steps; the worker never sees them.
    const then = typeof args.then === "string" ? args.then.trim().slice(0, 500) : "";
    const label = typeof args.label === "string" ? args.label.trim().slice(0, 60) : "";
    delete args.then;
    delete args.label;
    if (name === "t3_thread_list") args.includeSubagents ??= false;
    if (name === "t3_thread_launch") foldWorkspaceArguments(args);
    const freshCatalog = name === CATALOG_TOOL && this.catalogs.takeFresh(args);
    if (name === "t3_project_list") {
      const merged = this.projectList();
      if (merged) return merged;
    }
    const launch = name === "t3_thread_launch";
    const send = name === "t3_thread_send";
    const attachedProject =
      launch || send
        ? store.get(
            `chat-selected-project:${continuedUserRequest(store, chat.session(), sourceWorkId) ?? sourceWorkId}`,
          )
        : undefined;
    if (launch && attachedProject) {
      if (args.projectId !== undefined && args.projectId !== attachedProject)
        throw new Error("Launch this work in the project attached to the request.");
      args.projectId = attachedProject;
    }
    const worker = this.target(name, args);
    delete args.environmentId;
    const environmentId = worker.connection()?.environmentId;
    if (!environmentId || !store.get(worker.discoveryKey)?.projects)
      throw new Error(
        worker.connection()?.owner === "tot"
          ? "Tot’s project list is not ready. Try again after the host finishes loading."
          : "Connect the regular T3 project environment first.",
      );
    const projectRoutine = projectRoutineScope(store, sourceWorkId);
    const threadId = typeof args.threadId === "string" ? args.threadId : undefined;
    const projectId = typeof args.projectId === "string" ? args.projectId : undefined;
    if (send && !threadId) throw new Error("Choose an exact worker thread.");
    if (launch && !projectId) throw new Error("Choose an authorized project.");
    if (args.briefId !== undefined && args.message !== undefined)
      throw new Error("Pass briefId or message, not both.");
    const selectedBrief =
      (launch || send) && args.briefId !== undefined
        ? preparedBriefForId(store, args.briefId)
        : (launch || send) && typeof args.message === "string"
          ? preparedBriefForMessage(store, args.message)
          : null;
    const queuedLaunchKey =
      launch && typeof input.briefId === "string"
        ? (`queued-launch:${input.briefId}` as const)
        : null;
    const queuedLaunch = queuedLaunchKey ? store.get(queuedLaunchKey) : null;
    // A request check or the blocking writer's live result can replay the exact authorized call.
    // Its original brief remains pinned, even though the user's initial turn has ended.
    const review = store.get(`chat-request-control:${sourceWorkId}`);
    const queuedOwner = selectedBrief?.assignmentWorkId;
    const fromFocusedRequest = Boolean(
      queuedOwner &&
      queuedLaunch &&
      (review || finishedWriterResult(store, sourceWorkId, queuedLaunch.blockingWorkId)) &&
      store.get(`chat-request-focus:${sourceWorkId}`)?.workId === queuedOwner &&
      queuedLaunch?.requestWorkId === queuedOwner &&
      binding.workId === queuedOwner,
    );
    const queuedContinuation = Boolean(
      queuedLaunch &&
      (queuedLaunch.launch
        ? isDeepStrictEqual(queuedLaunch.launch, input)
        : queuedLaunch.inputHash === hash(input)) &&
      (fromFocusedRequest ||
        (canonicalTaskId(store, queuedLaunch.blockingWorkId) ===
          canonicalTaskId(store, binding.workId) &&
          store.get(`work-kind:${sourceWorkId}`) === "provider-control")),
    );
    delete args.briefId;
    if (selectedBrief) args.message = selectedBrief.message;
    // The backend requires a title, and models often omit it; a missing one failed every first launch.
    // Threads are listed by title, so prefer Tot's short label or the brief's goal over the user's
    // whole message.
    if (launch && label) args.title = label;
    else if (launch && (typeof args.title !== "string" || !args.title.trim())) {
      const request =
        this.chat.work(selectedBrief?.assignmentWorkId ?? binding.workId)?.request ?? "";
      const goal = selectedBrief?.contract?.goal ?? "";
      args.title = label
        ? label
        : goal.trim()
          ? conciseTaskTitle(goal, 60)
          : request.trim()
            ? conciseTaskTitle(request, 60)
            : "Tot task";
    }
    const preparedAuthorities =
      selectedBrief && !queuedContinuation
        ? [...new Set([selectedBrief.sourceWorkId, selectedBrief.assignmentWorkId])].map((workId) =>
            chat.source({ ...binding, workId }),
          )
        : [];
    const assertPrepared = () => {
      if (projectRoutine && (launch || send))
        assertProjectRoutineTarget(store, sourceWorkId, {
          projectId: projectId ?? projectRoutine.target.projectId,
          environmentId,
          runtimeMode: typeof args.runtimeMode === "string" ? args.runtimeMode : undefined,
          interactionMode:
            typeof args.interactionMode === "string" ? args.interactionMode : undefined,
          owned: worker.connection()?.owner === "tot",
        });
      if (!selectedBrief) return;
      const preparedSource = store.get(`work-source:${selectedBrief.sourceWorkId}`);
      const preparedSession = chat.session(preparedSource?.sessionId);
      if (
        (!queuedContinuation && selectedBrief.runId !== binding.coordinatorRunId) ||
        (preparedSource?.backend === "tot-t3" &&
          (!preparedSession ||
            preparedSource.epoch !== preparedSession.epoch ||
            preparedSource.environmentId !== preparedSession.environmentId ||
            preparedSource.threadId !== preparedSession.threadId)) ||
        (selectedBrief.source &&
          hash(selectedBrief.source) !==
            hash(store.get(`work-source:${selectedBrief.sourceWorkId}`))) ||
        selectedBrief.feedbackIds.some((id) => store.get(`stop:${id}`)) ||
        store.get(`stopped-run:${selectedBrief.runId}`)
      )
        throw new Error(
          "The prepared brief source changed or stopped. Prepare it again from valid accepted feedback.",
        );
      if (queuedContinuation) {
        const ownerId = selectedBrief.assignmentWorkId;
        const row = store.get(`chat-retained-request:${ownerId}`);
        if (store.get(`task-closed:${ownerId}`) || (row && row.status !== "pending"))
          throw new Error("The queued request was closed or is no longer pending.");
        if (hash(store.get(queuedLaunchKey!)) !== hash(queuedLaunch))
          throw new Error("The queued launch changed before dispatch.");
        const gate = continuationGate(store, selectedBrief.assignmentWorkId);
        if (gate) throw new Error(gate);
      } else {
        for (const preparedAuthority of preparedAuthorities) preparedAuthority.assertCurrent();
      }
    };
    assertPrepared();
    const requestWorkId = selectedBrief?.assignmentWorkId ?? binding.workId;
    // The accepted run acts for the initiating user request. A result or request-check turn that
    // dispatches it continues that same request rather than becoming a new owner.
    const bindWorkerRequest = (
      dispatch: string,
      accepted:
        | { threadId?: string | null; runId?: string | null; projectId?: string | null }
        | null
        | undefined,
      taskId: string,
      projectId?: string | null,
    ) => {
      if (!accepted?.threadId || !accepted.runId) return;
      const project = projectId ?? accepted.projectId;
      bindActingFor(store, {
        originId: queuedContinuation
          ? requestWorkId
          : (continuedUserRequest(store, chat.session(), sourceWorkId) ?? sourceWorkId),
        route: "worker",
        environmentId,
        threadId: accepted.threadId,
        runId: accepted.runId,
        dispatch,
        taskId: ownerRequestId(store, taskId),
        ...(project ? { projectId: project } : {}),
      });
    };
    const receiptInput = queuedContinuation && queuedLaunch?.launch ? queuedLaunch.launch : input;
    const legacyKey =
      `native-mcp:${selectedBrief?.sourceWorkId ?? sourceWorkId}:${hash([name, receiptInput, ...(selectedBrief ? [requestWorkId] : [])])}` as const;
    const legacy = store.get(legacyKey);
    const requestKey =
      legacy?.assignmentWorkId === requestWorkId
        ? legacyKey
        : (`native-mcp:${selectedBrief?.sourceWorkId ?? sourceWorkId}:${hash([name, receiptInput, requestWorkId])}` as const);
    const accepted = store.get(requestKey);
    if (projectRoutine && (launch || send)) {
      assertProjectRoutineTarget(store, sourceWorkId, {
        projectId: projectId ?? projectRoutine.target.projectId,
        environmentId,
        owned: worker.connection()?.owner === "tot",
      });
      if (
        requestWorkId !== projectRoutine.occurrenceId ||
        store.get("tot-native-project-dispatch")?.environmentId !==
          projectRoutine.target.environmentId
      )
        throw new Error(
          "A project routine must retain its own canonical native project-worker contract.",
        );
      if (
        launch &&
        accepted?.phase !== "accepted" &&
        store.get(`workers:${projectRoutine.occurrenceId}`, []).length
      )
        throw new Error(
          "This occurrence already has its project worker. Continue its exact accepted thread instead of launching another.",
        );
    }
    if (
      (launch || send) &&
      accepted?.phase === "accepted" &&
      accepted.environmentId === environmentId
    ) {
      store.transaction(() => {
        bindWorkerRequest(requestKey, accepted.accepted, requestWorkId);
        if (send && threadId) acceptWorkerDelivery(store, sourceWorkId, threadId);
      });
      return accepted.result;
    }

    const change = taskChangeCurrent(store, requestWorkId);
    if (
      change &&
      (launch || send) &&
      !store.get(`workers:${requestWorkId}`, []).length &&
      !selectedBrief
    )
      throw new Error("Prepare the exact bounded paused-task change before dispatch.");
    const reference = store.get(`message-task:${requestWorkId}`);
    const referencedTask = reference?.goalWorkId && canonicalTaskId(store, reference.goalWorkId);
    const unfinishedReference =
      referencedTask &&
      !["done", "shipped", "superseded"].includes(
        taskLifecycle(store, referencedTask)?.status ?? "",
      );
    // Held until this call returns, so an overlapping resume of the same task waits for this launch.
    if (launch && unfinishedReference) held.push(await lockTaskLaunch(store, referencedTask!));
    const freshResume = Boolean(
      launch &&
      unfinishedReference &&
      (await verifyFreshTaskResume(store, worker, requestWorkId, referencedTask!)),
    );
    const freshChange = Boolean(
      launch &&
      unfinishedReference &&
      !freshResume &&
      (await verifyFreshTaskChange(store, worker, requestWorkId, referencedTask!)),
    );
    if (launch && unfinishedReference && !freshResume && !freshChange) {
      const owners = store.get(`workers:${referencedTask}`, []).filter(
        (worker) =>
          worker.environmentId === environmentId &&
          worker.projectId === projectId &&
          !worker.delegatedFrom,
      );
      throw new Error(
        owners.length === 1
          ? `This follow-up selected an unfinished task. Continue its accepted worker with worker_t3_thread_send (mode auto), threadId ${owners[0]!.threadId}. A new launch would duplicate the task.`
          : "This follow-up selected an unfinished canonical task. Continue its suitable accepted owner instead of launching a duplicate.",
      );
    }
    if (launch && selectedBrief?.projectId && selectedBrief.projectId !== args.projectId)
      throw new Error("The launch project differs from the selected request.");
    if (selectedBrief?.environmentId && selectedBrief.environmentId !== environmentId)
      throw new Error("The worker environment differs from the prepared task contract.");
    const ordered = store.get(`ordered-control:${sourceWorkId}`);
    if (
      ordered &&
      name !== "read_pull_request_guide" &&
      (launch || send || !/(_read|_list|_status|_capabilities)$/.test(name))
    )
      assertOrderedContinuation(store, sourceWorkId);
    if (
      freshChange &&
      store.get(`workers:${requestWorkId}`, []).length &&
      store.get(requestKey)?.phase !== "accepted"
    )
      throw new Error(
        "This paused-task change already has its contributor. Continue that exact worker instead of launching another.",
      );
    const notification = store.get(`work-kind:${sourceWorkId}`) === "provider-control";
    // A change the user asked for that waited behind this checkout may start now; nothing else new.
    if (
      notification &&
      ["t3_thread_launch", "create_threads", "delegate_task"].includes(name) &&
      !queuedContinuation
    )
      throw new Error(
        "A worker notification cannot start independent work. Continue only its accepted assignment.",
      );
    let peerHandoff: PeerHandoffProof | undefined;
    if (selectedBrief?.peerHandoff && !send)
      throw new Error("A peer handoff inspection can only continue its exact accepted worker.");
    let scopedSend = false;
    let sharedCheckout = false;
    let queuedRequest: string | null = null;
    let followupEvidence = "";
    let owner: WorkRow | null | undefined,
      target: T3ToolOutput<"t3_thread_read">["thread"] | undefined;
    if (send) {
      const receipt = store.get(requestKey);
      if (receipt?.phase === "accepted" && receipt.environmentId === environmentId)
        return receipt.result;
      const ownerIds = new Set<string>(),
        ownerships: string[] = [];
      for (const work of store.all("work"))
        for (const worker of store.get(`workers:${work.id}`, [])) {
          if (worker.threadId !== threadId || worker.environmentId !== environmentId) continue;
          // The receipt's exact assignment wins over a goal's latest revision.
          const anchor = worker.assignmentWorkId ?? work.id;
          ownerIds.add(canonicalTaskId(store, anchor));
          ownerships.push(
            store
              .get(`workers:${anchor}`, [])
              .some((saved) => saved.threadId === threadId && saved.runId === worker.runId)
              ? anchor
              : work.id,
          );
        }
      const owners = [...ownerIds]
        .map((id) => chat.work(id))
        .filter((work): work is WorkRow => work !== null && work !== undefined);
      if (owners.length > 1)
        throw new Error(
          "This thread has ambiguous assignment ownership. Reconcile its original owner first.",
        );
      const ownsChangeThread =
        change &&
        store
          .get(`workers:${requestWorkId}`, [])
          .some((worker) => worker.threadId === threadId && worker.environmentId === environmentId);
      owner = ownsChangeThread
        ? chat.work(requestWorkId)
        : owners[0] && ownerships.includes(owners[0].id)
          ? owners[0]
          : ownerships
              .map((id) => chat.work(id))
              .filter((work): work is WorkRow => work !== null && work !== undefined)
              .at(-1);
      if (unfinishedReference && owner && canonicalTaskId(store, owner.id) !== referencedTask)
        throw new Error("Continue the exact task selected in the composer.");
      // A notification continues only its own assignment, unless it is delivering the exact follow-up
      // a user's request queued behind this task's busy checkout.
      const queued =
        notification && send
          ? store.get<{ requestWorkId: string; blockingWorkId: string }>(queuedKey(threadId))
          : null;
      const deliversQueued =
        Boolean(queued) &&
        canonicalTaskId(store, queued!.blockingWorkId) === canonicalTaskId(store, binding.workId) &&
        Boolean(chat.work(queued!.requestWorkId));
      if (
        notification &&
        !deliversQueued &&
        (!owner || canonicalTaskId(store, owner.id) !== canonicalTaskId(store, binding.workId))
      )
        throw new Error("A worker notification can continue only its exact accepted assignment.");
      if (deliversQueued) {
        queuedRequest = queued!.requestWorkId;
        store.set(queuedKey(threadId), null);
      }
      if (owner) {
        scopedSend = Boolean(change && canonicalTaskId(store, owner.id) === change.taskId);
        const paused = store
          .get("paused-agents", [])
          .filter((agent) => agent.threadId === threadId && agent.environmentId === environmentId);
        const evidence = chat.work(requestWorkId)?.request.trim() ?? "";
        const resumeRunId = receipt?.resumeRunId ?? (paused.length === 1 ? paused[0]!.runId : null);
        if (
          !notification &&
          resumeRunId &&
          /^(?:please\s+)?(?:continue|resume)(?:\s+(?:this|it|the work|this task))?(?:[, ]+please)?[.!]?$/i.test(
            evidence,
          )
        ) {
          const intent = {
            phase: "preparing",
            environmentId,
            source: verified.provenance,
            tool: name,
            assignmentWorkId: owner.id,
            threadId,
            workspaceStrategy: null,
            coordination: null,
            brief: null,
            createdAt: new Date().toISOString(),
            resumeRunId,
          };
          store.set(requestKey, intent);
          const resumed = await controlAgent(
            store,
            chat.worker,
            requestWorkId,
            {
              action: "resume",
              threadId: threadId!,
              runId: resumeRunId,
              environmentId,
              evidence,
            },
            () => authority.assertCurrent(),
          );
          const result = {
            structuredContent: resumed,
            content: [{ type: "text" as const, text: JSON.stringify(resumed) }],
          };
          store.set(requestKey, { ...intent, phase: "accepted", accepted: resumed, result });
          return result;
        }
        sharedCheckout = await otherWriter(store, owner.id, threadId!, worker);
        const selection = selectedBrief?.peerHandoff;
        const catalog = selection ? await worker.call("orchestrator_capabilities") : null;
        const ownerId = owner.id;
        const inspected = await projectOwner(store, worker, ownerId, threadId!, {
          ...(selection && {
            peerInspection: {
              selection,
              callerRuntimeMode: verified.thread.runtimeMode ?? "",
              workerRuntimeMode: catalog?.runtimeMode ?? "",
            },
          }),
          continueRetainedRequest: () => {
            if (ownerId !== requestWorkId || binding.workId !== ownerId) return false;
            const focus = store.get(`chat-request-focus:${sourceWorkId}`);
            const row = store.get(`chat-retained-request:${ownerId}`);
            return (
              focus?.workId === ownerId &&
              row?.retained === true &&
              row.status === "pending" &&
              focus.revision === row.revision &&
              !["done", "shipped", "superseded"].includes(
                taskLifecycle(store, ownerId)?.status ?? "",
              ) &&
              !requestGate(store, chat.requireSession(), row)
            );
          },
        });
        const reconciledGate = continuationGate(store, scopedSend ? requestWorkId : owner.id);
        if (reconciledGate) throw new Error(reconciledGate);
        target = inspected.thread;
        peerHandoff = inspected.peerHandoff;
      } else {
        if (selectedBrief?.peerHandoff)
          throw new Error(
            "Peer handoff recovery requires the original accepted worker registration.",
          );
        const result = await worker.call("t3_thread_read", {
          threadId: threadId!,
          limit: 1,
          maxCharsPerItem: 1,
        });
        target = result.thread;
        if (target?.settled || store.get(`merged-worker-closeout:${environmentId}:${threadId}`))
          throw new Error(
            "This thread is settled history. Start a fresh ordinary project thread for new work; do not resume its merged task.",
          );
        if (
          target?.threadId !== threadId ||
          !target.projectId ||
          target.archived ||
          target.parentThreadId ||
          ["interrupted", "cancelled"].includes(target.status) ||
          store.get(`stopped-run:${target.latestRunId}`)
        )
          throw new Error(
            "The target is unavailable, stopped or a delegated child. Inspect the exact thread before continuing.",
          );
      }
      if (
        (attachedProject && attachedProject !== target.projectId) ||
        (selectedBrief?.projectId && selectedBrief.projectId !== target.projectId)
      )
        throw new Error("The worker project differs from the selected request.");
      if (args.userEvidence !== undefined) {
        if (selectedBrief)
          throw new Error("Include userEvidence in the prepared brief, not alongside briefId.");
        const evidenceWorkId = queuedRequest ?? sourceWorkId;
        const user = store.get(`provider-input:${evidenceWorkId}`)?.kind === "user"
          ? chat.work(evidenceWorkId)
          : null;
        followupEvidence = workerUserEvidence(args.userEvidence, user ? [user.request] : []);
        delete args.userEvidence;
      }
      // A refused historical target received no instruction. Only bind a pending delivery
      // after validating its owner; uncertain sends still retain their exact destination.
      retainWorkerDelivery(
        store,
        chat.requireSession(),
        sourceWorkId,
        binding.coordinatorRunId,
        threadId!,
      );
    }
    let contract: ReturnType<typeof checkedTaskContract> | undefined;
    if (launch || send) {
      let requirements = selectedBrief?.contract;
      // A genuine follow-up keeps the accepted worker, workspace and durable
      // contract. Only its changed instruction enters the worker's conversation.
      // A follow-up the user's request queued behind a busy checkout keeps that request's authority
      // when a later notification turn delivers it.
      if (!requirements && send && owner && !change && (!notification || queuedRequest)) {
        const inputReceipt = store.get(`provider-input:${queuedRequest ?? requestWorkId}`);
        const previousWorker = store
          .get(`workers:${owner.id}`, [])
          .find((item) => item.threadId === threadId && item.environmentId === environmentId);
        const previousReceipt = previousWorker?.routingReceipt?.startsWith("native-mcp:")
          ? store.get(previousWorker.routingReceipt as `native-mcp:${string}`)
          : null;
        if (
          inputReceipt?.kind === "user" &&
          previousReceipt?.phase === "accepted" &&
          previousReceipt.accepted?.threadId === threadId &&
          previousReceipt.contract &&
          typeof args.message === "string" &&
          args.message.trim() &&
          args.message.length <= 2400
        ) {
          requirements = {
            ...previousReceipt.contract,
            workId: requestWorkId,
            goal: args.message.trim(),
            doneWhen: [args.message.trim()],
            // A previous read-only exemption does not exempt a later edit.
            requiredEvidence:
              previousReceipt.contract.requiredEvidence.checks === "required"
                ? previousReceipt.contract.requiredEvidence
                : { checks: "required" },
          };
        }
      }
      if (!requirements)
        throw new Error(
          "Prepare a task contract with tot_prepare_brief and pass briefId for new work. A short user follow-up can continue its accepted worker directly.",
        );
      const boundProject = launch ? projectId! : target!.projectId;
      if (
        projectRoutine &&
        send &&
        !store
          .get(`workers:${projectRoutine.occurrenceId}`, [])
          .some((item) => item.threadId === threadId && item.environmentId === environmentId)
      )
        throw new Error("A project occurrence can continue only its own accepted worker.");
      if (launch && worker.connection()?.owner === "tot")
        assertExternalProjectIdle(store, boundProject, environmentId);
      const project = await worker.call("t3_project_read", { projectId: boundProject });
      if (project.id !== boundProject || project.deletedAt)
        throw new Error("The registered project is no longer available.");
      if (projectRoutine)
        assertProjectRoutineTarget(store, sourceWorkId, {
          projectId: boundProject,
          environmentId,
          workspaceRoot: project.workspaceRoot,
          owned: worker.connection()?.owner === "tot",
        });
      contract = checkedTaskContract(requirements, {
        workId: requestWorkId,
        projectId: boundProject,
        workspaceRoot: project.workspaceRoot,
      });
      assertContractScope(
        contract,
        selectedBrief ? selectedBrief.coordination?.files : requirements.scope,
      );
    }
    if (send) {
      args.clientRequestId ??= `tot-send-${hash([environmentId, requestWorkId, input]).slice(0, 40)}`;
      if (worker.connection()?.owner === "tot") args.mode = "auto";
      else args.mode ??= "auto";
    }
    if (launch) {
      if (typeof args.title === "string")
        args.title = versionedTitle(
          args.title,
          taskTarget(store, requestWorkId, projectId)?.version,
        );
      if (typeof args.title === "string" && args.title.length > 160)
        throw new Error("The version and task title must fit 160 characters.");
      const catalog = await worker.call("orchestrator_capabilities");
      const session = chat.requireSession();
      // With no explicit target, resolve the project-work default from the worker catalog.
      if (!args.modelSelection && isRecord(args.target)) {
        const instanceId = args.target.providerInstanceId ?? args.target.instanceId;
        if (typeof instanceId === "string" && instanceId)
          args.modelSelection = {
            instanceId,
            model: typeof args.target.model === "string" ? args.target.model : null,
            ...(Array.isArray(args.target.options) ? { options: args.target.options } : {}),
          };
      }
      if (!args.modelSelection) {
        const request = [requestWorkId, sourceWorkId]
          .map((id) => store.all("work", "id=?", id)[0]?.request ?? "")
          .find((text) => text.trim());
        args.modelSelection =
          defaultWorkerSelection(store, request ?? "", catalog.providers, projectId) ??
          chat.modelSelection(session.selection);
      }
      // Send a known effort so Tot can report what the worker runs with; T3 otherwise falls back
      // to the provider's own unrecorded default. An explicit effort is kept as chosen.
      if (isRecord(args.modelSelection)) {
        const selection = args.modelSelection;
        const instanceId =
          selection.instanceId ?? selection.providerInstanceId ?? selection.provider;
        const modelId = selection.model ?? selection.modelId;
        const model = catalog.providers
          ?.find((provider) => provider.providerInstanceId === instanceId)
          ?.models.find((item) => item.id === modelId);
        if (model)
          args.modelSelection = {
            instanceId,
            model: model.id,
            options: withResolvedEffort(selection.options, model),
          };
      }
      args.runtimeMode ??= projectRoutine?.target.runtimeMode ?? session.selection.runtimeMode;
      // A read-only worker shares a live checkout with its writers, so its claim is enforced by
      // the provider's read-only runtime, not only its brief. Tot's own host runs it in the
      // read-only sandbox without prompts (see dispatchNativeProject); another T3 host only offers
      // approval-gated writes, which its own UI can answer.
      const nativeDispatch =
        worker.connection()?.owner === "tot" &&
        store.get("tot-native-project-dispatch")?.environmentId === environmentId;
      if (contract?.readOnly && !nativeDispatch) args.runtimeMode = "approval-required";
      if (projectRoutine?.target.interactionMode === "plan") args.interactionMode ??= "plan";
      if (projectRoutine)
        assertProjectRoutineTarget(store, sourceWorkId, {
          projectId: projectId!,
          environmentId,
          runtimeMode: String(args.runtimeMode),
          interactionMode: String(args.interactionMode ?? verified.thread.interactionMode),
          owned: worker.connection()?.owner === "tot",
        });
      const ceiling = catalog.runtimeMode ?? "approval-required";
      if (
        typeof args.runtimeMode !== "string" ||
        !modes.includes(args.runtimeMode) ||
        !modes.includes(ceiling) ||
        modes.indexOf(args.runtimeMode) > modes.indexOf(ceiling) ||
        modes.indexOf(args.runtimeMode) > modes.indexOf(verified.thread.runtimeMode ?? "")
      )
        throw new Error("The requested runtime mode exceeds the current caller or worker grant.");
    }
    let dispatchWorkflow: WorkflowPin | undefined;
    let dispatchBrief: DeveloperBrief | null = selectedBrief;
    if ((launch || send) && typeof args.message === "string") {
      let content = selectedBrief?.content ?? args.message;
      if (followupEvidence) content = `${content}\n\n${followupEvidence}`;
      if (send && sharedCheckout)
        content = `${content}\n\nAnother thread is also working in this checkout right now. Leave files it is changing alone and check git status before committing.`;
      // Preparing a first correction can precede its canonical goal association. Bind the report
      // capability to the accepted owner, not that temporary source identity.
      const reporting =
        selectedBrief?.reporting ??
        selectedBrief?.content
          .split("\n\n")
          .findLast(
            (section) =>
              section === nativeWorkerReporting ||
              (section.startsWith("Report to Tot. Send short typed reports while you work") &&
                section.includes("\nHandoff JSON shape: ")),
          );
      const reportToken = reporting?.match(/capability (totcap_[\w-]+)/)?.[1];
      const connection = worker.connection();
      const bundled = hasSignedWorkerTools(connection);
      if (selectedBrief && reporting && contract && (reportToken || bundled)) {
        const channels = workerReportingChannels(store, connection);
        // The bundled gateway travels with the backend. Refresh only the generated reporting
        // paragraph of older briefs, retaining the original task and continuation constraints.
        if (
          !bundled &&
          (!reportToken ||
            !(channels.mcp || channels.url) ||
            (reporting !== workerReportingInstructions(reportToken, channels) &&
              !(
                !selectedBrief.reporting &&
                reporting.includes(`${workerReportingRoute(channels)} A report answers`)
              )))
        )
          throw new Error(
            "The prepared brief's reporting channel changed. Prepare a fresh brief before dispatching it.",
          );
        const token = mintWorkerCapability(store, {
          workId: scopedSend ? requestWorkId : (owner?.id ?? requestWorkId),
          projectId: contract!.projectId,
          environmentId,
          scope: hash([requestKey, contract]),
        });
        const updated = workerReportingInstructions(token, channels);
        const update = (text: string) => {
          const start = text.lastIndexOf(reporting);
          if (start < 0)
            throw new Error("The prepared brief's reporting instructions are missing.");
          return text.slice(0, start) + updated + text.slice(start + reporting.length);
        };
        content = update(content);
        dispatchBrief = {
          ...selectedBrief,
          content,
          message: update(selectedBrief.message),
          reporting: updated,
        };
      }
      const workflowWorkId = scopedSend ? requestWorkId : (owner?.id ?? requestWorkId);
      const priorWorker =
        send && owner
          ? store
              .get(`workers:${owner.id}`, [])
              .find((item) => item.threadId === threadId && item.environmentId === environmentId)
          : undefined;
      const priorReceipt = priorWorker?.routingReceipt?.startsWith("native-mcp:")
        ? store.get(priorWorker.routingReceipt as `native-mcp:${string}`)
        : undefined;
      if (!selectedBrief && send && owner && contract) {
        const channels = workerReportingChannels(store, worker.connection());
        if (channels.mcp || channels.url) {
          const token = mintWorkerCapability(store, {
            workId: owner.id,
            projectId: contract.projectId,
            environmentId,
            scope: hash([requestKey, contract]),
          });
          content += `\n\nFor this follow-up use reporting capability ${token}.${workerReportingRoute(channels)} If reporting fails, put the result and reporting error in your final message. Use the capability from this follow-up.`;
        } else if (priorReceipt?.brief?.message.includes("totcap_"))
          content += `\n\n${nativeWorkerReporting}`;
        dispatchBrief = {
          contract,
          sourceWorkId,
          source: store.get(`work-source:${sourceWorkId}`),
          assignmentWorkId: requestWorkId,
          projectId: contract.projectId,
          environmentId,
          coordination: null,
          content,
          message: content,
          runId: binding.coordinatorRunId,
          feedbackIds: [requestWorkId],
          fingerprint: hash(content),
        };
      }
      const initialized =
        priorReceipt?.phase === "accepted" &&
        priorReceipt.accepted?.threadId === threadId &&
        priorReceipt.environmentId === environmentId
          ? priorReceipt.workflow
          : undefined;
      dispatchWorkflow = requestWorkflow(store, workflowWorkId, (ownerId) =>
        chat.engine?.bundleFor(ownerId),
      );
      args.message = workerWorkflowContext(
        content,
        dispatchWorkflow,
        initialized,
        worker.connection()?.owner === "tot",
      );
      const memory = initialized ? "" : workerMemoryBrief(store, contract?.projectId, content);
      if (!initialized && contract) {
        args.message = [
          args.message,
          worker.connection()?.owner !== "tot" ? projectVerificationGuidance : "",
          projectEvidencePractice,
          memory,
          workerProjectEvidence(store, contract.projectId, contract.goal),
          worker.connection()?.owner === "tot" ? projectContextBrief(store, environmentId, contract.projectId) : "",
        ].filter(Boolean).join("\n\n");
      }
    }
    applySpecialist(store, name, args);
    const key = requestKey;
    // A genuine model correction can keep a usage-limited task and its checkout while
    // assigning a new thread. A model choice made by the coordinator alone cannot do this.
    const replacementSource =
      selectedBrief && store.get(`provider-input:${selectedBrief.sourceWorkId}`);
    const waitKey = `task-budget-wait:${canonicalTaskId(store, requestWorkId)}` as const;
    const requestedProvider =
      launch &&
      selectedBrief &&
      projectId &&
      store.get(waitKey) &&
      worker.connection()?.owner === "tot" &&
      replacementSource?.kind === "user" &&
      (replacementSource.assignmentWorkId === requestWorkId ||
        selectedBrief.sourceWorkId === requestWorkId) &&
      replacementSource.runId === selectedBrief.runId
        ? requestedModelSelection(store, chat.work(selectedBrief.sourceWorkId)?.request ?? "")
        : null;
    const replacement =
      requestedProvider &&
      projectId &&
      !contract?.readOnly &&
      isRecord(args.modelSelection) &&
      args.modelSelection.instanceId === requestedProvider.instanceId &&
      args.modelSelection.model === requestedProvider.model
        ? snoozedWriter(store, requestWorkId, projectId, environmentId, requestedProvider.instanceId)
        : null;
    const slot =
      `native-mcp-pending:${requestWorkId}:${args.projectId ?? threadId ?? name}` as const;
    if (launch || send) {
      const previous = store.get(key);
      if (previous?.environmentId && previous.environmentId !== environmentId)
        throw new Error("This acceptance belongs to another worker environment.");
      if (previous?.phase === "accepted") return previous.result;
      const pending = store.get(slot);
      if (this.pending.has(slot) || (pending && store.get(pending)?.phase === "uncertain"))
        throw new Error(
          "T3 acceptance is uncertain. Inspect the saved native receipt and exact thread before retrying.",
        );
      // A request records one worker environment. Accepting a second computer would overwrite it and
      // stop monitoring the first worker, so refuse before anything is dispatched.
      const accepted = store.get(`workers:${requestWorkId}`, []);
      const recorded = store.get(`work-worker-environment:${requestWorkId}`);
      if (
        !owner &&
        ((recorded && recorded !== environmentId) ||
          accepted.some((item) => item.environmentId && item.environmentId !== environmentId))
      )
        throw new Error(
          "This request already runs work on another computer. Start this project as a separate request; the first worker stays monitored and stoppable.",
        );
      const goal = requestProgress(store, ownerRequestId(store, requestWorkId));
      if (launch && goal && goal.projectId !== args.projectId && !selectedBrief?.coordination)
        throw new Error(
          "Select the independent accepted request for this project before launching. Use tot_requests read, focus that pending request at its current revision, then prepare a fresh brief.",
        );
      const localRoot =
        launch &&
        worker.connection()?.owner === "tot" &&
        isLocalEnvironment(this.chat, environmentId)
          ? contract?.workspaceRoot
          : undefined;
      const existing = localRoot
        ? await existingWorktreeBinding(localRoot, args.workspaceStrategy)
        : null;
      if (existing) args.workspaceStrategy = existing;
      // Read-only reviews can share the selected checkout without a writer reservation.
      if (launch && !contract?.readOnly) {
        const reserve = (workspace: WorkspaceBinding) =>
          reserveAvailableScope(
            store,
            worker,
            {
              workId: requestWorkId,
              projectId: projectId!,
              environmentId,
              receiptKey: key,
              workspace,
              scope: selectedBrief?.coordination ?? {
                key: requestWorkId,
                files: ["*"],
                dependsOn: [],
                integrationOwnerWorkId: requestWorkId,
              },
            },
            replacement?.routingReceipt && replacement.runId
              ? {
                  receiptKey: replacement.routingReceipt,
                  runId: replacement.runId,
                  provider: requestedProvider!.instanceId,
                }
              : undefined,
          );
        // Local source absent from HEAD must stay in the project folder: an automatic
        // worktree would silently omit uncommitted/untracked files or an empty initial tree.
        const localRootRequired =
          !existing && localRoot && !projectId?.startsWith("tot-group:") && !(await canIsolateProject(localRoot, args.workspaceStrategy));
        // New writers start in their own worktree so the project checkout stays free; the project
        // checkout itself is an explicit choice.
        const requested: WorkspaceBinding =
          existing ??
          (localRootRequired
            ? { type: "root" }
            : args.workspaceStrategy
              ? workspaceBinding(args.workspaceStrategy)
              : isolatedWorkspace(requestWorkId));
        if (!existing && !args.workspaceStrategy && localRoot && !projectId?.startsWith("tot-group:") &&
            requested.type === "worktree" && !selectedBrief?.coordination?.dependsOn?.length &&
            !replacement) {
          const base = await independentWriterBase(localRoot);
          requested.baseRef = base.baseRef;
          if (base.offline && typeof args.message === "string")
            args.message += "\nUsing the cached origin default. Refresh and verify against the live default before integration.";
        }
        try {
          await reserve(requested);
          args.workspaceStrategy = requested;
        } catch (error) {
          // Preserve the verified blocking owner so the outer handler can queue an exact replay.
          if (
            !(error instanceof WriterBusyError) ||
            localRootRequired ||
            !isolatesOnBusyCheckout(requested)
          )
            throw error;
          const isolated = isolatedWorkspace(requestWorkId);
          await reserve(isolated);
          args.workspaceStrategy = isolated;
        }
      }
      this.pending.add(slot);
      store.set(key, {
        contract,
        phase: "uncertain",
        ...(replacement ? { replacesRunId: replacement.runId } : {}),
        environmentId,
        source: verified.provenance,
        tool: name,
        assignmentWorkId: scopedSend ? requestWorkId : (owner?.id ?? requestWorkId),
        threadId: threadId,
        projectId: target?.projectId ?? projectId,
        workspaceStrategy: args.workspaceStrategy ? workspaceBinding(args.workspaceStrategy) : null,
        coordination: selectedBrief?.coordination ?? null,
        workflow: dispatchWorkflow,
        brief: dispatchBrief,
        ...(peerHandoff ? { peerHandoff } : {}),
        createdAt: new Date().toISOString(),
      });
      store.set(slot, key);
    }
    let dispatchAttempted = false;
    try {
      authority.assertCurrent();
      assertPrepared();
      if (ordered && (launch || send)) assertOrderedContinuation(store, sourceWorkId);
      if (worker.connection()?.environmentId !== environmentId)
        throw new Error("The connected worker environment changed.");
      const callerMode = chat.requireSession().selection.runtimeMode ?? "";
      if (
        peerHandoff &&
        target &&
        (!modes.includes(callerMode) ||
          modes.indexOf(target.runtimeMode) > modes.indexOf(callerMode))
      )
        throw new Error("The peer handoff exceeds the current caller runtime mode.");
      if (send && owner) {
        if (scopedSend && !taskChangeCurrent(store, requestWorkId, change!.taskId))
          throw new Error("The bounded paused-task change expired before dispatch.");
        const gate = continuationGate(store, scopedSend ? requestWorkId : owner.id);
        if (gate) throw new Error(gate);
        sharedCheckout ||= await otherWriter(store, owner.id, threadId!, worker);
      }
      if (freshChange && !taskChangeCurrent(store, requestWorkId, referencedTask!))
        throw new Error("The bounded paused-task change expired before dispatch.");
      if (freshResume && !taskResumeCurrent(store, requestWorkId, referencedTask!))
        throw new Error("The task resumption changed before dispatch.");
      authority.assertCurrent();
      assertPrepared();
      dispatchAttempted = true;
      if (name === CATALOG_TOOL)
        return this.catalogs.read(
          `worker:${environmentId}:${worker.connection()?.credentialId ?? ""}`,
          binding.coordinatorRunId,
          args,
          freshCatalog,
          async () => {
            const cached =
              this.catalog &&
              this.catalog.identity === catalogIdentity(worker.connection()) &&
              Date.now() - this.catalog.checkedAt < 30000;
            const tools = args.search && !cached ? await listMcpTools(worker) : this.catalog?.tools;
            return worker.rpc("tools/call", {
              name,
              arguments: backendCatalogArgs(
                args,
                tools?.find((tool) => tool.name === name),
              ),
            });
          },
        );
      const result =
        (launch || send) &&
        worker.connection()?.owner === "tot" &&
        store.get("tot-native-project-dispatch")?.environmentId === environmentId
          ? await dispatchNativeProject(
              chat.rpc,
              store,
              name as "t3_thread_launch" | "t3_thread_send",
              args,
              {
                receiptKey: key,
                environmentId,
                runtimeMode:
                  modes.indexOf(verified.thread.runtimeMode) <
                  modes.indexOf(chat.requireSession().selection.runtimeMode ?? "approval-required")
                    ? verified.thread.runtimeMode
                    : (chat.requireSession().selection.runtimeMode ?? "approval-required"),
                interactionMode: verified.thread.interactionMode,
                readOnly: contract?.readOnly === true,
                assertCurrent: () => {
                  authority.assertCurrent();
                  assertPrepared();
                },
              },
            )
          : await worker.rpc("tools/call", { name, arguments: args });
      if (name === "list_thread_pull_requests" && environmentId && threadId &&
          store.get(`workers:${sourceWorkId}`, []).some(owner =>
            owner.threadId === threadId && owner.environmentId === environmentId))
        rememberNativePullRequests(store, worker, sourceWorkId, threadId, result);
      if (launch || send) {
        const rawAcceptance: unknown =
          result.structuredContent ??
          result.content
            ?.filter((item) => item.type === "text")
            .map((item) => {
              try {
                return JSON.parse(item.text ?? "") as unknown;
              } catch {
                return null;
              }
            })
            .find(Boolean);
        if (result.isError) {
          // A tool-level error is not evidence that an attempted launch never existed.
          store.set(key, { ...store.get(key), result, phase: "uncertain" });
          return result;
        }
        const accepted = acceptance(rawAcceptance);
        if (send && accepted.threadId !== threadId)
          throw new Error(
            "T3 acceptance identified a different target thread. Preserve its receipt for reconciliation.",
          );
        const acceptedProjectId = accepted.projectId ?? target?.projectId ?? projectId;
        const workId = scopedSend ? requestWorkId : (owner?.id ?? requestWorkId);
        store.transaction(() => {
          store.set(key, { ...store.get(key), phase: "accepted", accepted, result });
          if (launch && selectedBrief) {
            const request = store.get(`chat-retained-request:${requestWorkId}`);
            if (request?.waitingForCheckout?.briefId === preparedBriefId(selectedBrief)) {
              const { waitingForCheckout: _wait, ...rest } = request;
              store.set(`chat-retained-request:${requestWorkId}`, {
                ...rest,
                reason: "Worker accepted the queued launch.",
              });
            }
          }
          // Keep the queued capability: the accepted receipt makes its exact replay idempotent.
          const taskId = ownerRequestId(store, workId);
          if (then)
            saveRequestNextStep(store, taskId, {
              // eslint-disable-next-line unicorn/no-thenable -- `then` is the persisted follow-up step string in task-then records and the launch tool argument, never a promise method
              then,
              sourceWorkId,
              recordedAt: new Date().toISOString(),
            });
          const workers = store.get(`workers:${workId}`, []);
          if (replacement) {
            store.set(
              `accepted-runs:${workId}`,
              mergeRetained(store.get(`accepted-runs:${workId}`, []), [replacement]),
            );
            // Keep the immutable acceptance history; retire only its superseded writer lease and timer.
            store.delete(`focused-scope:${hash(replacement.routingReceipt)}`);
            if (store.get(waitKey)?.runId === replacement.runId) store.delete(waitKey);
            const inspectionKey =
              `budget-inspection:${canonicalTaskId(store, workId)}:${replacement.runId}` as const;
            const inspection = store.get(inspectionKey);
            if (inspection) store.set(inspectionKey, { ...inspection, phase: "none" });
          }
          const previous = workers.find((item) => item.threadId === accepted.threadId);
          store.set(`workers:${workId}`, [
            ...workers.filter(
              (item) =>
                item.threadId !== accepted.threadId &&
                !(
                  replacement &&
                  item.threadId === replacement.threadId &&
                  item.runId === replacement.runId
                ),
            ),
            {
              ...previous,
              threadId: accepted.threadId,
              runId: accepted.runId ?? previous?.runId,
              ...(accepted.modelSelection?.instanceId
                ? {
                    modelSelection: {
                      instanceId: accepted.modelSelection.instanceId,
                      model: accepted.modelSelection.model ?? null,
                      ...(Array.isArray(accepted.modelSelection.options)
                        ? { options: accepted.modelSelection.options }
                        : {}),
                    },
                  }
                : {}),
              projectId: acceptedProjectId,
              environmentId,
              status: accepted.status ?? "preparing",
              title: typeof args.title === "string" ? args.title : previous?.title,
              targetVersion: taskTarget(store, workId, acceptedProjectId)?.version,
              originRunId: binding.coordinatorRunId,
              sourceEnvironmentId: verified.provenance.environmentId,
              assignmentWorkId: workId,
              routingReceipt: key,
            },
          ]);
          store.set(`work-worker-environment:${workId}`, environmentId);
          store.set(`waiting-workers:${workId}:${binding.coordinatorRunId}`, true);
          // An earlier message whose own run already ended now has a worker again.
          if (
            workId !== sourceWorkId &&
            ["completed", "awaiting_request_review"].includes(chat.work(workId)?.status ?? "")
          )
            chat.update(workId, { status: "waiting_for_workers" });
          // The accepted run records which request owns this work. Progress stays on the owner's
          // goal record for its remaining readers; no request-to-task mapping row is written.
          const relatedWorkId = freshResume || freshChange ? referencedTask! : workId;
          const ownerId = ownerRequestId(store, relatedWorkId);
          const recordOwner = (requestId: string) =>
            accepted.runId &&
            recordRequestOwner(store, {
              requestId,
              ownerRequestId: ownerId,
              environmentId,
              threadId: accepted.threadId,
              runId: accepted.runId,
              ...(acceptedProjectId ? { projectId: acceptedProjectId } : {}),
            });
          if (acceptedProjectId)
            ensureGoal(
              store,
              workId,
              acceptedProjectId,
              relatedWorkId,
              !(freshChange || scopedSend),
            );
          if (workId !== ownerId) recordOwner(workId);
          const requestGoal = requestProgress(store, ownerRequestId(store, requestWorkId));
          if (
            acceptedProjectId &&
            send &&
            requestWorkId !== workId &&
            (!requestGoal || requestGoal.projectId === acceptedProjectId)
          ) {
            ensureGoal(store, requestWorkId, acceptedProjectId, workId);
            recordOwner(requestWorkId);
          }
          recordOwner(ownerId);
          bindOrderedContinuation(store, sourceWorkId, workId);
          bindWorkerRequest(key, accepted, workId, acceptedProjectId);
          if (send && threadId) acceptWorkerDelivery(store, sourceWorkId, threadId);
        });
      }
      return result;
    } catch (error) {
      if (
        (launch || send) &&
        (!dispatchAttempted || (isRecord(error) && error.nonAccepted === true))
      )
        store.set(key, { ...store.get(key), phase: "rejected" });
      throw error;
    } finally {
      this.pending.delete(slot);
    }
  }
}

/** A follow-up a user's request queued for one thread behind a busy checkout, and that request's work. */
const queuedKey = (threadId: unknown) =>
  `queued-send:${createHash("sha256")
    .update(JSON.stringify([threadId]))
    .digest("hex")}` as const;
/** Several threads may work in one project at once. A follow-up to an existing thread goes out even
 *  while another thread writes in the same checkout; true tells the thread to stay clear of it. */
async function otherWriter(...args: Parameters<typeof assertWriterAvailable>) {
  try {
    await assertWriterAvailable(...args);
    return false;
  } catch (error) {
    if (error instanceof WriterBusyError) return true;
    throw error;
  }
}
function queueBehindWriter(
  store: T3ChatCoordinator["store"],
  blockingWorkId: string,
  name: string,
  input: Record<string, unknown>,
  requestWorkId: string,
) {
  // The queued send runs later from the blocking task's notification turn. Record that the user's
  // own request authorized one follow-up to this exact thread, so that turn may deliver it once.
  if (name === "t3_thread_send" && typeof input.threadId === "string")
    store.set(queuedKey(input.threadId), {
      requestWorkId,
      blockingWorkId,
      recordedAt: new Date().toISOString(),
    });
  const taskId = ownerRequestId(store, blockingWorkId);
  const args = { ...input };
  let recordedOnRequest = false;
  if (name === "t3_thread_launch" && typeof args.briefId === "string") {
    const briefId = args.briefId;
    const ownerId = preparedBriefForId(store, briefId)?.assignmentWorkId ?? requestWorkId;
    const row = store.get(`chat-retained-request:${ownerId}`);
    store.transaction(() => {
      store.set(`queued-launch:${briefId}`, {
        blockingWorkId,
        requestWorkId: ownerId,
        launch: args,
        inputHash: hash(args),
        recordedAt: new Date().toISOString(),
      });
      // The original request owns its restart-safe wake. Preserve additional scopes via the
      // existing writer-result continuation when one request has multiple queued briefs.
      if (
        row?.status !== "pending" ||
        (row.waitingForCheckout && row.waitingForCheckout.briefId !== briefId)
      )
        return;
      recordedOnRequest = true;
      store.set(`chat-retained-request:${ownerId}`, {
        ...row,
        retained: true,
        retention: "task",
        waitingForCheckout: { blockingWorkId, briefId },
        reason: "Queued for the checkout currently in use.",
      });
      const runId = `checkout-${hash([row.epoch, ownerId, briefId, blockingWorkId])}`;
      const reviewKey = `chat-request-review:${row.sessionId}:${runId}` as const;
      if (!store.get(reviewKey))
        store.set(reviewKey, {
          sessionId: row.sessionId,
          epoch: row.epoch,
          runId,
          workIds: [ownerId],
          phase: "pending",
        });
    });
  }
  const step =
    name === "t3_thread_launch"
      ? `Start the change that was waiting for this checkout, even if this worker failed: worker_t3_thread_launch ${JSON.stringify(args)}.`
      : `Send the follow-up that was waiting for this checkout, even if this worker failed: worker_t3_thread_send ${JSON.stringify(args)}.`;
  const existing = requestNextStep(store, taskId);
  if (!recordedOnRequest && !existing?.then.includes(step))
    saveRequestNextStep(store, taskId, {
      // eslint-disable-next-line unicorn/no-thenable -- `then` is the persisted follow-up step string in task-then records and the launch tool argument, never a promise method
      then: existing?.then ? `${existing.then} Then: ${step}` : step,
      sourceWorkId: existing?.sourceWorkId ?? blockingWorkId,
      recordedAt: new Date().toISOString(),
    });
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          queued: true,
          blockingWorkId,
          note: "Another change is writing in this project's checkout. This one is queued and you will start it when that change finishes. Tell the user it is queued, not blocked.",
        }),
      },
    ],
  };
}
