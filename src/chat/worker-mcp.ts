import { verifyFreshTaskResume, taskResumeCurrent } from "../task-resumption.ts";
import type { PeerHandoffProof } from "../shared/routing.ts";
import type { CoordinatorBinding } from "../provider/coordinator-base.ts";
import type { WorkRow } from "../shared/records.ts";
import type { McpTool, NativeMcpAcceptance } from "../shared/worker-mcp.ts";
import type { T3ToolOutput } from "../shared/t3-contracts.ts";
import { isRecord } from "../shared/json.ts";
import { workspaceBinding } from "../project-routing.ts";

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
import { preparedBriefForMessage } from "./developer-brief.ts";
import type { WorkflowPin } from "../shared/settings.ts";
import { requestWorkflow, workerWorkflowContext } from "../hapstack-context.ts";
import { taskTarget, versionedTitle } from "../task-target.ts";
import { createHash } from "node:crypto";
import { rememberNativePullRequests } from "./result-cards.ts";
import { ensureGoal } from "../goal-progress.ts";
import {
  assertWriterAvailable,
  canonicalTaskId,
  continuationGate,
  reserveAvailableScope,
} from "../autonomous-coordination.ts";
import { taskLifecycle } from "../task-lifecycle.ts";
import { projectOwner } from "../project-routing.ts";
import { assertOrderedContinuation, bindOrderedContinuation } from "../ordered-work.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { isT3RoutineTool } from "../routines.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"];

// The regular T3 instance owns the schemas, implementations and execution state.
// Tot supplies caller context across the instance boundary and retains acceptance
// receipts for its project-lead harness. It does not implement another launcher.
export class WorkerMcp {
  chat: T3ChatCoordinator;
  pending = new Set<string>();
  catalog: { identity: string; tools: McpTool[]; checkedAt: number } | null = null;
  refreshing: Promise<McpTool[]> | null = null;

  constructor(chat: T3ChatCoordinator) {
    this.chat = chat;
    this.pending = new Set();
  }
  async tools() {
    const connection = this.chat.worker.connection();
    if (!connection) return [];
    const identity = hash([connection.environmentId, connection.credentialId]);
    if (this.catalog?.identity === identity && Date.now() - this.catalog.checkedAt < 30000)
      return this.catalog.tools;
    if (!this.refreshing)
      this.refreshing = this.chat.worker
        .rpc("tools/list", {}, 10000)
        .then((result) => {
          if (!Array.isArray(result.tools))
            throw new Error("Regular T3 did not advertise its MCP tools.");
          const tools = result.tools.filter((tool: McpTool) => !isT3RoutineTool(tool.name));
          this.catalog = { identity, tools, checkedAt: Date.now() };
          return tools;
        })
        .finally(() => {
          this.refreshing = null;
        });
    return this.refreshing;
  }
  async call(binding: CoordinatorBinding, name: string, input: unknown) {
    if (isT3RoutineTool(name))
      throw new Error(
        "Use tot_routine: Tot owns its routines, separately from T3 scheduled tasks.",
      );
    if (!isRecord(input)) throw new Error("T3 tool arguments must be an object.");
    const sourceWorkId = binding.sourceWorkId ?? binding.workId;
    const { chat } = this,
      { store, worker } = chat;
    const authority = chat.source(binding),
      verified = await authority.verify();
    if (store.get(`report-only:${sourceWorkId}`))
      throw new Error(
        "This pending report permits visible delivery only, not historical reads or mutations.",
      );
    const environmentId = worker.connection()?.environmentId;
    if (!environmentId || !store.get("discovery")?.projects)
      throw new Error("Connect the regular T3 project environment first.");
    if (!(await this.tools()).some((tool) => tool.name === name))
      throw new Error("This tool is not advertised by the connected T3 instance.");
    const args: Record<string, unknown> = { ...input };
    const launch = name === "t3_thread_launch";
    const send = name === "t3_thread_send";
    const threadId = typeof args.threadId === "string" ? args.threadId : undefined;
    const projectId = typeof args.projectId === "string" ? args.projectId : undefined;
    if (send && !threadId) throw new Error("Choose an exact worker thread.");
    if (launch && !projectId) throw new Error("Choose an authorized project.");
    const selectedBrief =
      (launch || send) && typeof args.message === "string"
        ? preparedBriefForMessage(store, args.message)
        : null;
    const preparedAuthorities = selectedBrief
      ? [...new Set([selectedBrief.sourceWorkId, selectedBrief.assignmentWorkId])].map((workId) =>
          chat.source({ ...binding, workId }),
        )
      : [];
    const assertPrepared = () => {
      if (!selectedBrief) return;
      const preparedSource = store.get(`work-source:${selectedBrief.sourceWorkId}`);
      const preparedSession = chat.session(preparedSource?.sessionId);
      if (
        selectedBrief.runId !== binding.coordinatorRunId ||
        (preparedSource?.backend === "tot-t3" &&
          (!preparedSession ||
            preparedSource.epoch !== preparedSession.epoch ||
            preparedSource.environmentId !== preparedSession.environmentId ||
            preparedSource.threadId !== preparedSession.threadId)) ||
        (selectedBrief.source &&
          hash(selectedBrief.source) !==
            hash(store.get(`work-source:${selectedBrief.sourceWorkId}`))) ||
        selectedBrief.feedbackIds.some((id) => store.get(`stop:${id}`))
      )
        throw new Error(
          "The prepared brief source changed or stopped. Prepare it again from valid accepted feedback.",
        );
      for (const preparedAuthority of preparedAuthorities) preparedAuthority.assertCurrent();
    };
    assertPrepared();
    const requestWorkId = selectedBrief?.assignmentWorkId ?? binding.workId;
    const reference = store.get(`message-task:${requestWorkId}`);
    const referencedTask = reference?.goalWorkId && canonicalTaskId(store, reference.goalWorkId);
    const unfinishedReference =
      referencedTask &&
      !["done", "shipped", "superseded"].includes(
        taskLifecycle(store, referencedTask)?.status ?? "",
      );
    const freshResume = Boolean(
      launch &&
      unfinishedReference &&
      (await verifyFreshTaskResume(store, worker, requestWorkId, referencedTask!)),
    );
    if (launch && unfinishedReference && !freshResume)
      throw new Error(
        "This follow-up selected an unfinished canonical task. Continue its suitable accepted owner instead of launching a duplicate.",
      );
    if (launch && selectedBrief?.projectId && selectedBrief.projectId !== args.projectId)
      throw new Error("The launch project differs from the selected request.");
    const ordered = store.get(`ordered-control:${sourceWorkId}`);
    if (ordered && (launch || send || !/(_read|_list|_status|_capabilities)$/.test(name)))
      assertOrderedContinuation(store, sourceWorkId);
    const requestKey =
      `native-mcp:${selectedBrief?.sourceWorkId ?? sourceWorkId}:${hash([name, input, ...(selectedBrief ? [requestWorkId] : [])])}` as const;
    const notification = store.get(`work-kind:${sourceWorkId}`) === "provider-control";
    if (notification && ["t3_thread_launch", "create_threads", "delegate_task"].includes(name))
      throw new Error(
        "A worker notification cannot start independent work. Continue only its accepted assignment.",
      );
    let peerHandoff: PeerHandoffProof | undefined;
    if (selectedBrief?.peerHandoff && !send)
      throw new Error("A peer handoff inspection can only continue its exact accepted worker.");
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
      owner =
        owners[0] && ownerships.includes(owners[0].id)
          ? owners[0]
          : ownerships
              .map((id) => chat.work(id))
              .filter((work): work is WorkRow => work !== null && work !== undefined)
              .at(-1);
      if (unfinishedReference && owner && canonicalTaskId(store, owner.id) !== referencedTask)
        throw new Error("Continue the exact task selected in the composer.");
      if (
        notification &&
        (!owner || canonicalTaskId(store, owner.id) !== canonicalTaskId(store, binding.workId))
      )
        throw new Error("A worker notification can continue only its exact accepted assignment.");
      if (owner) {
        const gate = continuationGate(store, owner.id);
        if (gate) throw new Error(gate);
        await assertWriterAvailable(store, owner.id, threadId!, chat.worker);
        const selection = selectedBrief?.peerHandoff;
        const catalog = selection ? await worker.call("orchestrator_capabilities") : null;
        const inspected = await projectOwner(
          store,
          worker,
          owner.id,
          threadId!,
          selection
            ? {
                peerInspection: {
                  selection,
                  callerRuntimeMode: verified.thread.runtimeMode ?? "",
                  workerRuntimeMode: catalog?.runtimeMode ?? "",
                },
              }
            : {},
        );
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
      if (selectedBrief?.projectId && selectedBrief.projectId !== target.projectId)
        throw new Error("The worker project differs from the selected request.");
    }
    if (send)
      args.clientRequestId ??= `tot-send-${hash([environmentId, requestWorkId, input]).slice(0, 40)}`;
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
      args.modelSelection ??= chat.modelSelection(session.selection);
      args.runtimeMode ??= session.selection.runtimeMode;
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
    if ((launch || send) && typeof args.message === "string") {
      const content = selectedBrief?.content ?? args.message;
      const workflowWorkId = owner?.id ?? requestWorkId;
      const priorWorker =
        send && owner
          ? store
              .get(`workers:${owner.id}`, [])
              .find((item) => item.threadId === threadId && item.environmentId === environmentId)
          : undefined;
      const priorReceipt = priorWorker?.routingReceipt?.startsWith("native-mcp:")
        ? store.get(priorWorker.routingReceipt as `native-mcp:${string}`)
        : undefined;
      const initialized =
        priorReceipt?.phase === "accepted" &&
        priorReceipt.accepted?.threadId === threadId &&
        priorReceipt.environmentId === environmentId
          ? priorReceipt.workflow
          : undefined;
      dispatchWorkflow = requestWorkflow(store, workflowWorkId, () =>
        chat.engine?.bundleFor(workflowWorkId),
      );
      args.message = workerWorkflowContext(content, dispatchWorkflow, initialized);
    }
    const key = requestKey;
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
      const goal = store.get(`goal:${store.get(`work-goal:${requestWorkId}`) ?? requestWorkId}`);
      if (launch && goal && goal.projectId !== args.projectId && !selectedBrief?.coordination)
        throw new Error(
          "Select the independent accepted request for this project before launching.",
        );
      if (launch)
        await reserveAvailableScope(store, chat.worker, {
          workId: requestWorkId,
          projectId: projectId!,
          environmentId,
          receiptKey: key,
          workspace: workspaceBinding(args.workspaceStrategy ?? { type: "root" }),
          scope: selectedBrief?.coordination ?? {
            key: requestWorkId,
            files: ["*"],
            dependsOn: [],
            integrationOwnerWorkId: requestWorkId,
          },
        });
      this.pending.add(slot);
      store.set(key, {
        phase: "uncertain",
        environmentId,
        source: verified.provenance,
        tool: name,
        assignmentWorkId: owner?.id ?? requestWorkId,
        threadId: threadId,
        projectId: target?.projectId ?? projectId,
        workspaceStrategy: args.workspaceStrategy ? workspaceBinding(args.workspaceStrategy) : null,
        coordination: selectedBrief?.coordination ?? null,
        workflow: dispatchWorkflow,
        brief: selectedBrief,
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
      if (
        peerHandoff &&
        target &&
        (!modes.includes(chat.requireSession().selection.runtimeMode) ||
          modes.indexOf(target.runtimeMode) >
            modes.indexOf(chat.requireSession().selection.runtimeMode))
      )
        throw new Error("The peer handoff exceeds the current caller runtime mode.");
      if (send && owner) {
        const gate = continuationGate(store, owner.id);
        if (gate) throw new Error(gate);
        await assertWriterAvailable(store, owner.id, threadId!, chat.worker);
      }
      if (freshResume && !taskResumeCurrent(store, requestWorkId, referencedTask!))
        throw new Error("The task resumption changed before dispatch.");
      authority.assertCurrent();
      assertPrepared();
      dispatchAttempted = true;
      const result = await worker.rpc("tools/call", { name, arguments: args });
      if (name === "list_thread_pull_requests")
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
        const workId = owner?.id ?? requestWorkId;
        store.transaction(() => {
          store.set(key, { ...store.get(key), phase: "accepted", accepted, result });
          const workers = store.get(`workers:${workId}`, []);
          const previous = workers.find((item) => item.threadId === accepted.threadId);
          store.set(`workers:${workId}`, [
            ...workers.filter((item) => item.threadId !== accepted.threadId),
            {
              ...previous,
              threadId: accepted.threadId,
              runId: accepted.runId ?? previous?.runId,
              ...(accepted.modelSelection?.instanceId
                ? {
                    modelSelection: {
                      instanceId: accepted.modelSelection.instanceId,
                      model: accepted.modelSelection.model ?? null,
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
          if (acceptedProjectId)
            ensureGoal(
              store,
              workId,
              acceptedProjectId,
              freshResume ? referencedTask! : workId,
              true,
            );
          const requestGoal = store.get(
            `goal:${store.get(`work-goal:${requestWorkId}`) ?? requestWorkId}`,
          );
          if (
            acceptedProjectId &&
            send &&
            requestWorkId !== workId &&
            (!requestGoal || requestGoal.projectId === acceptedProjectId)
          )
            ensureGoal(store, requestWorkId, acceptedProjectId, workId);
          bindOrderedContinuation(store, sourceWorkId, workId);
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
