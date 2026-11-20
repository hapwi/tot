import { isIssueRead, isIssueTool, taskIssueCommand } from "../task-issues.ts";
import { controlMember } from "../chat/control-scope.ts";
import { personaTotReplyTarget } from "../chat/persona-tot-messages.ts";
import { uiThemeCommand } from "../ui-theme.ts";
import { usageSummary } from "../run-usage.ts";
import { specialistCommand } from "../specialists.ts";
import { T3ChatClient } from "../chat/t3-client.ts";
import {
  cleanupManagedWorktree,
  cleanupManagedRemoteBranch,
  assertManagedCleanupOwners,
} from "../managed-worktree-cleanup.ts";
import type { ActAs } from "../act-as.ts";
import { taskRunReceipt } from "../task-run-receipt.ts";
import { workerResultRead } from "../worker-result-read.ts";
import { taskRecoveryContext } from "../task-recovery-context.ts";
import { orderedWorkSummary } from "../ordered-work.ts";
import type { TaskCheckVerifier } from "../task-checks.ts";
import { assertTaskEvidence } from "../task-evidence.ts";
import { taskChangeCurrent } from "../task-change.ts";
import { taskFinished, taskInList, taskMatches } from "../shared/task-presentation.ts";
import { workSummary } from "../work-summary.ts";
import { configureTaskEvents, taskEventSettings } from "../task-events.ts";
import {
  closeoutSubjects,
  closeoutAttempt,
  shipmentId,
  verifiedCloseoutDelivery,
  environmentClient,
} from "../shipment-closeout.ts";
import { workerEnvironment } from "../connections.ts";
import { taskRevisions, updateTaskActivity } from "../task-activity.ts";
import { controlAgent } from "../job-control.ts";
import type { PendingInputConnections } from "../pending-input.ts";
import type { PendingInput, WorkSummaryItem } from "../../web/src/lib/api.ts";
import type { T3ToolInput } from "../shared/t3-contracts.ts";
import { isRecord } from "../shared/json.ts";
import type { TotToolArguments, TotToolCall } from "../shared/tool-contracts.ts";
import type { TaskLifecycle } from "../task-lifecycle.ts";
import type { AutonomousCoordination } from "../autonomous-coordination.ts";
import type { TotChatHandoff } from "../chat/handoff.ts";
import type { ShipmentCleanup } from "../shipment-cleanup.ts";
import type { ShipmentSettlement } from "../shipment-settlement.ts";
import type { ProviderSession, InputReceipt } from "../shared/settings.ts";
import type { WorkRow } from "../shared/records.ts";
import type { T3 } from "../t3.ts";
import type { Engine } from "../engine.ts";
import type { ProjectRouter } from "../project-routing.ts";
import type { WorkerStream } from "./worker-stream.ts";
import {
  canonicalTaskId,
  readOnlyWorker,
  taskWakes,
  workerCheckouts,
  type AcceptedOwner,
} from "../autonomous-coordination.ts";
import { taskRows } from "../task-lifecycle.ts";
import {
  continuedUserRequest,
  coversAllTasks,
  requestGate,
  requests,
  originalRequestReply,
  deliveredRequestMessage,
  pendingChildren,
} from "../chat/requests.ts";
import { requestWorkflow } from "../hapstack-context.ts";
import { taskPullRequest, type OwnPullRequests } from "../task-pull-requests.ts";
import { syncPullRequests } from "../pull-requests.ts";
import { attachGeneratedImages } from "../generated-images.ts";
import { attachProof, type ProofPost } from "../proof-attachments.ts";

import { prepareDeveloperBrief, preparedBriefId } from "../chat/developer-brief.ts";
import { recordRelease } from "../releases.ts";
import { recordReleaseCoverage } from "../release-coverage.ts";
import { selectShipmentTarget } from "../task-target.ts";

import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { providerInstructions } from "./instructions.ts";
import { unregisterProject } from "../chat/project-unregister.ts";
import type { TotProjects } from "../projects.ts";
import { recentDeploymentEvidence } from "../deployment-catchup.ts";
import { readProjectStatus } from "../project-status.ts";
import { readMemory } from "../memory.ts";
import { applyMemoryCandidates, factEnvelope } from "../personal-memory.ts";
import { replyReference } from "../replies.ts";
import { updateGoal } from "../goal-progress.ts";
import {
  readOrderedWork,
  updateOrderedWork,
  assertOrderedContinuation,
  bindOrderedContinuation,
} from "../ordered-work.ts";

import { finishQueuedWork } from "../queue.ts";
import { updateTaskStatus } from "../task-status.ts";

import { prepareTaskReport } from "../task-reports.ts";
import type { Store } from "../store.ts";
import type { RoutineScheduler } from "../routines.ts";
import type { Processes } from "../processes.ts";
const hash = (value: unknown) =>
  createHash("sha256")
    .update(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value))
    .digest("hex");
const now = () => new Date().toISOString();
// An internal completion-only capability; JSON/HTTP bindings cannot request it.
export const completionReconciliation = Symbol("completion-reconciliation");
export type CoordinatorBinding = {
  workId: string;
  coordinatorRunId: string;
  sourceWorkId?: string;
  completedOutcome?: boolean;
  [completionReconciliation]?: boolean;
};
export type SourceAuthority = { assertCurrent: () => void; verify: () => Promise<unknown> };
function listTasks(
  store: Store,
  args: TotToolArguments["tot_tasks"],
  scope: (item: WorkSummaryItem) => boolean = () => true,
) {
  const offset = args.offset ?? 0;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    (args.query != null && (typeof args.query !== "string" || args.query.length > 200))
  )
    throw new Error("Use a nonnegative task offset and a search query up to 200 characters.");
  const query = args.query?.trim().toLowerCase();
  const scoped = workSummary(
    store,
    [],
    Date.now(),
    args.includeHistory === true || !!query,
  ).items.filter(
    (item) =>
      scope(item) &&
      (!args.projectId || item.projectId === args.projectId) &&
      (!query || taskMatches(item, query)),
  );
  // Finished tasks stay recorded and findable by an exact query, but never pad a history
  // scan: reconciliation reads only cards that still need attention.
  const matches = scoped.filter(
    (item) =>
      !taskFinished(item) || item.id.toLowerCase() === query || item.title.toLowerCase() === query,
  );
  matches.sort((a, b) => Number(taskInList(b)) - Number(taskInList(a)));
  const checkouts = workerCheckouts(store);
  const taskWorkers = (workIds: string[]) =>
    workIds
      .flatMap((id) => store.get<AcceptedOwner[]>(`workers:${id}`, []) ?? [])
      .slice(-6)
      .map((worker) => ({
        threadId: worker.threadId,
        status: worker.status,
        projectId: worker.projectId,
        checkout: readOnlyWorker(store, worker)
          ? "project checkout, read-only"
          : (checkouts.get(worker.threadId) ?? "project checkout"),
      }));
  return {
    total: matches.length,
    visibleCount: matches.filter((item) => taskInList(item)).length,
    finishedCount: scoped.filter(taskFinished).length,
    items: matches.slice(offset, offset + 6).map((item) => ({
      visibleInTaskBar: taskInList(item),
      id: item.id,
      ...taskRevisions(store, item.id),
      title: item.title,
      projectId: item.projectId,
      project: item.project,
      state: item.state,
      label: item.label,
      isWorking: item.isWorking,
      ...(item.statusOverride
        ? { statusOverride: item.statusOverride, observedStatus: item.observedStatus }
        : {}),
      blocked: item.blocked,
      reason: item.reason,
      next: item.next,
      activity: item.activity,
      result: item.result?.slice(0, 800) ?? null,
      userAcceptedAt: item.userAcceptedAt ?? null,
      dismissedAt: item.dismissedAt ?? null,
      remaining: item.remaining,
      events: taskEventSettings(store, item.id),
      pullRequests: item.pullRequests.slice(0, 8),
      morePullRequests: item.pullRequests.length > 8,
      shipments: item.shipments,
      commits: [
        ...new Set([
          ...(item.releaseCoverage ?? []).map((entry) => entry.commit),
          ...item.pullRequests.flatMap((pr) =>
            [pr.mergeCommit, pr.headCommit].filter((value): value is string => Boolean(value)),
          ),
        ]),
      ].slice(0, 16),
      workIds: item.workIds.slice(-8),
      olderWorkCount: Math.max(0, item.workIds.length - 8),
      workers: taskWorkers(item.workIds),
    })),
    nextOffset: offset + 6 < matches.length ? offset + 6 : null,
  };
}
export abstract class CoordinatorBase<S extends ProviderSession> {
  checkVerifier?: TaskCheckVerifier;
  routines?: RoutineScheduler;
  processes?: Processes;
  actAs?: ActAs;
  /** Read-only installed native integrations for the currently selected provider profile. */
  appCatalog?: (query: string) => Promise<unknown>;
  store: Store;
  worker: T3;
  dataDir: string;
  origin: string;
  notify: (topics?: string[]) => void;
  workspace: string;
  engine!: Engine;
  router!: Pick<ProjectRouter, "dispatch">;
  stream!: WorkerStream;
  projects?: TotProjects;
  pendingInputs?: PendingInputConnections;
  taskLifecycle?: TaskLifecycle;
  autonomy?: AutonomousCoordination;
  chatHandoff?: TotChatHandoff;
  shipmentCleanup?: ShipmentCleanup;
  shipmentSettlement?: ShipmentSettlement;
  closed = false;
  dispatches = new Map<string, { fingerprint: string; promise: Promise<void> }>();
  constructor(
    store: Store,
    worker: T3,
    dataDir: string,
    origin: string,
    notify: (topics?: string[]) => void,
    restoreSession = true,
  ) {
    this.store = store;
    this.worker = worker;
    this.dataDir = dataDir;
    this.origin = origin;
    this.notify = notify;
    this.workspace = join(dataDir, "provider", "workspace");
    mkdirSync(this.workspace, { recursive: true, mode: 0o700 });
    this.initializeStorage();
    const saved = restoreSession ? this.session() : null;
    if (saved && !["idle", "prepared", "retired"].includes(saved.state))
      this.saveSession({ ...saved, state: "unverified" });
  }
  abstract session(id?: string | null): S | null;
  abstract saveSession(session: S): void;
  abstract source(binding: CoordinatorBinding): SourceAuthority;
  /** Hosts with a browser require a live check before Tot reports that sign-in blocks a task. */
  protected assertSignInChecked(_binding: CoordinatorBinding, _text: unknown) {}
  /** Tot Chat's own thread, where every task shares one set of pull request links. */
  ownPullRequests?(): OwnPullRequests | null;
  /** Posts a native message with attachments into Tot Chat's own thread. */
  proofPost?(): ProofPost | null;
  abstract owns(work: WorkRow | null | undefined): boolean;
  abstract send(session: S, work: WorkRow, events: unknown[] | null): Promise<void>;
  initializeStorage() {
    this.store.db.exec(`CREATE TABLE IF NOT EXISTS coordinator_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_key TEXT UNIQUE NOT NULL,
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, work_id TEXT, type TEXT NOT NULL,
      payload TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS coordinator_events_session ON coordinator_events(session_id,sequence)`);
  }
  /** Scoped helpers share the same read model and durable completion verification as Tot. */
  reconcileAsHelper(
    name: string,
    raw: Record<string, unknown>,
    scope: { originId?: string; taskId?: string; projectId?: string },
  ) {
    const { store } = this;
    const origin = this.work(scope.originId);
    const source = origin && store.get(`work-source:${origin.id}`);
    const session = source?.sessionId ? store.get(`chat-session:${source.sessionId}`) : null;
    const retained = origin && store.get(`chat-retained-request:${origin.id}`);
    const input = origin && store.get(`provider-input:${origin.id}`);
    const current = !!(
      origin &&
      session?.id === this.session()?.id &&
      session &&
      retained &&
      retained.status === "pending" &&
      input?.nativeClient &&
      input.kind === "user" &&
      input.runId === source?.runId &&
      input.messageId === source?.messageId &&
      !requestGate(store, session, retained)
    );
    const global = current && coversAllTasks(origin!.request);
    const ownTask = scope.taskId ?? (origin && canonicalTaskId(store, origin.id));
    if (name === "tot_tasks") {
      return listTasks(
        store,
        raw as TotToolArguments["tot_tasks"],
        (item) =>
          global ||
          item.id === ownTask ||
          (!!scope.projectId && item.projectId === scope.projectId),
      );
    }
    if (name === "tot_requests") {
      if (!current || !origin || !session)
        throw new Error("No current task reconciliation request is bound to this helper.");
      const rows = requests(store, session).filter((row) => global || row.workId === origin.id);
      if (raw.action === "read") {
        const offset = raw.offset ?? 0;
        if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
          throw new Error("Use a nonnegative request offset.");
        const pending = rows.filter((row) =>
          raw.workId ? row.workId === raw.workId : row.status !== "addressed",
        );
        return {
          items: pending.slice(offset, offset + 4).map((row) => ({
            ...row,
            request: this.work(row.workId)?.request.slice(0, 2500),
            gate: requestGate(store, session, row),
            originalReply: originalRequestReply(store, session, row),
          })),
          nextOffset: offset + 4 < pending.length ? offset + 4 : null,
        };
      }
      const row = rows.find((value) => value.workId === raw.workId);
      if (
        raw.action !== "addressed" ||
        !row ||
        row.workId === origin.id ||
        row.revision !== raw.revision ||
        !["pending", "blocked"].includes(row.status) ||
        typeof raw.reason !== "string" ||
        !raw.reason.trim() ||
        raw.reason.length > 2000
      )
        throw new Error("Select a delivered request within your scope at its current revision.");
      const gate = requestGate(store, session, row);
      if (gate || pendingChildren(store, session, row.workId))
        throw new Error(gate ?? "Work on this request is still active.");
      const deliveryMessageId = deliveredRequestMessage(store, session, row.workId, raw.evidence);
      if (!deliveryMessageId)
        throw new Error("Quote the final reply that delivered the original request in full.");
      const { pendingWorkerDelivery: _, ...retained } = row;
      const next = {
        ...retained,
        status: "addressed" as const,
        retained: true,
        retention: "explicit" as const,
        reason: raw.reason.trim(),
        revision: row.revision + 1,
        deliveryMessageId,
      };
      store.transaction(() => {
        store.set(`chat-retained-request:${row.workId}`, next);
        if (
          this.work(row.workId)?.status === "awaiting_request_review" &&
          !store.get(`workers:${row.workId}`, []).length
        )
          this.update(row.workId, { status: "completed" });
      });
      this.notify();
      return next;
    }
    if (
      !current ||
      !origin ||
      !source ||
      !this.taskLifecycle ||
      raw.action !== "complete" ||
      typeof raw.requestId !== "string" ||
      typeof raw.reason !== "string"
    )
      throw new Error("Completion needs a current authorized reconciliation request.");
    // The signed dispatch already identifies the user input. Helpers don't have to quote a
    // message that was never included in their brief. Save only verified completion arguments.
    const { requestId, reason, workId, workIds } = raw as TotToolArguments["tot_lifecycle"];
    const evidence = origin.request;
    return this.completeTaskBatch(
      { action: "complete", requestId, reason, workId, workIds, evidence },
      (id) => global || canonicalTaskId(store, id) === ownTask,
      (input) =>
        this.taskLifecycle!.enqueueCompletion(input, { workId: origin.id, source, evidence }),
    );
  }
  private async completeTaskBatch(
    args: TotToolArguments["tot_lifecycle"],
    covers: (id: string) => boolean,
    run: (input: TotToolArguments["tot_lifecycle"]) => unknown,
  ) {
    const ids = Array.isArray(args.workIds) ? [...new Set(args.workIds)] : [args.workId];
    if (
      !ids.length ||
      ids.length > 20 ||
      (args.workIds != null && (!Array.isArray(args.workIds) || args.action !== "complete")) ||
      ids.some((id) => typeof id !== "string" || !id || !covers(id))
    )
      throw new Error(
        "Lifecycle scope changes need exact current user authority for every selected task.",
      );
    if (!args.workIds) return run(args);
    const items = [];
    for (const [index, workId] of ids.entries()) {
      const { workIds: _, ...single } = args;
      try {
        // eslint-disable-next-line react-doctor/async-await-in-loop -- preserve per-card receipts
        const receipt = await run({
          ...single,
          workId,
          requestId: `${args.requestId.slice(0, 90)}-${index}`,
        });
        items.push({ ...(receipt as object), workId });
      } catch (error) {
        const blocker = error instanceof Error ? error.message : String(error);
        items.push({
          workId,
          status: "unchanged",
          blocker:
            blocker === "Choose a verified original task owner."
              ? "This card has no accepted worker. If Tot delivered it directly, use tot_requests addressed with the reply that delivered it."
              : blocker,
        });
      }
    }
    return { requestId: args.requestId, items };
  }
  controlFor(workId: string) {
    return this.work(this.store.get(`provider-current-control:${workId}`));
  }
  work(id: string | null | undefined) {
    return this.store.all("work", "id=?", id ?? null)[0];
  }
  update(id: string, fields: Partial<WorkRow>) {
    const work = this.work(id);
    if (
      work &&
      Object.entries(fields).some(([key, value]) => work[key as keyof WorkRow] !== (value ?? null))
    )
      this.store.put("work", { ...work, ...fields, updated_at: now() });
  }
  dispatch(work: WorkRow, eventBatch: unknown[] | null = null) {
    const session = this.session(this.store.get(`work-source:${work.id}`)?.sessionId);
    if (!session) throw new Error("This provider session is unavailable.");
    const fingerprint = hash([work.id, eventBatch]),
      existing = this.dispatches.get(session.id);
    if (existing)
      return existing.fingerprint === fingerprint
        ? existing.promise
        : Promise.reject(
            Object.assign(new Error("Another input is being dispatched to this session."), {
              nonAccepted: true,
            }),
          );
    const promise = this.send(session, work, eventBatch).finally(() =>
      this.dispatches.delete(session.id),
    );
    this.dispatches.set(session.id, { fingerprint, promise });
    return promise;
  }
  event(
    session: S,
    input: InputReceipt | null | undefined,
    type: string,
    payload: unknown,
    eventKey: string,
  ) {
    this.store.db
      .prepare(
        "INSERT OR IGNORE INTO coordinator_events(event_key,session_id,epoch,work_id,type,payload,created_at) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        eventKey,
        session.id,
        session.epoch,
        input?.assignmentWorkId ?? input?.workId ?? null,
        type,
        JSON.stringify(payload),
        now(),
      );
    this.store.changed("work", input?.workId);
    this.notify();
  }
  activity(workId: string, options: { beforePosition?: number; afterPosition?: number } = {}) {
    const work = this.work(workId),
      binding = {
        sessionId:
          this.store.get(`work-activity-provider-session:${workId}`) ??
          this.store.get(`work-source:${workId}`)?.sessionId,
      };
    if (!work || !binding.sessionId)
      throw new Error("This activity has no saved Tot provider session.");
    const before = options.beforePosition ?? Number.MAX_SAFE_INTEGER,
      after = options.afterPosition ?? 0;
    const rows = this.store.db
      .prepare(
        "SELECT sequence,type,payload,created_at FROM coordinator_events WHERE work_id=? AND session_id=? AND sequence>? AND sequence<? AND type IN ('tool','plan','terminal','request') ORDER BY sequence DESC LIMIT 50",
      )
      .all(workId, binding.sessionId, after, before)
      .reverse();
    return {
      title: `${providerInstructions(this.store).name} activity`,
      status: work.status,
      historyBefore: rows[0]?.sequence ?? null,
      nextPosition: rows.at(-1)?.sequence ?? after,
      hasMore: rows.length === 50,
      items: rows.map((row) => {
        const value = JSON.parse(String(row.payload));
        return {
          itemId: `provider-event:${row.sequence}`,
          position: row.sequence,
          type: row.type === "tool" ? "dynamic_tool" : "notification",
          title: row.type === "tool" ? value.kind : row.type,
          status: value.status ?? null,
          createdAt: row.created_at,
        };
      }),
    };
  }
  scheduleCloseout(releaseId: string) {
    const release = closeoutSubjects(this.store).find((release) => release.id === releaseId);
    if (!release) throw new Error("Select an exact recorded closeout.");
    const cleanup = this.shipmentCleanup?.enqueue(releaseId);
    this.shipmentSettlement?.enqueue(release);
    this.notify(["releases", "work"]);
    return cleanup;
  }
  async tool(sessionId: string, rawName: string, rawArgs: unknown) {
    if (!isRecord(rawArgs)) throw new Error("Tot tool arguments must be a JSON object.");
    const [name, args] = [rawName, rawArgs] as TotToolCall;
    const session = this.session(sessionId);
    const input = session?.activeInputId
      ? this.store.get(`provider-input:${session.activeInputId}`)
      : null;
    const work = input ? this.work(input.workId) : null;
    if (!session || !input || !work?.run_id)
      throw new Error("There is no accepted live input for this tool.");
    const binding: CoordinatorBinding = {
      workId: input.assignmentWorkId ?? work.id,
      sourceWorkId: work.id,
      coordinatorRunId: work.run_id,
    };
    if (
      name === "tot_task_update" ||
      name === "tot_tasks" ||
      (name === "tot_outcome" && args.status === "completed" && args.results?.length) ||
      (name === "tot_task_activity" &&
        (!args.action || ["read", "override-status", "clear-status"].includes(args.action)))
    )
      binding.workId = work.id;
    if (
      (name === "tot_task_update" ||
        name === "tot_record_shipment" ||
        name === "tot_cleanup" ||
        (name === "tot_context" && args.kind === "work")) &&
      (("workId" in args ? args.workId : undefined) ?? binding.workId) === binding.workId
    )
      binding.completedOutcome = true;
    this.source(binding).assertCurrent();
    if (this.store.get(`report-only:${work.id}`) && name !== "tot_task_update")
      throw new Error(
        "This pending report permits visible delivery only, not historical reads or mutations.",
      );
    if (isIssueTool(rawName)) {
      const authority = this.source(binding);
      if (!isIssueRead(rawName)) {
        if (this.store.get(`work-kind:${work.id}`)?.endsWith("control"))
          throw new Error("Issue changes need a live user request.");
        await authority.verify();
        authority.assertCurrent();
      }
      const result = taskIssueCommand(
        this.store,
        {
          sourceId: work.id,
          environmentId: session.environmentId ?? "local",
          threadId: session.threadId ?? session.id,
          projectId: work.project_id,
          coordinator: true,
        },
        rawName,
        rawArgs,
      );
      if (!isIssueRead(rawName)) this.notify(["work"]);
      return result;
    }
    if (rawName === "tot_specialists") {
      if (!["list", "get"].includes(String(rawArgs.action))) {
        if (this.store.get(`work-kind:${work.id}`)?.endsWith("control"))
          throw new Error("This background turn cannot authorize specialist changes.");
        if (
          typeof rawArgs.evidence !== "string" ||
          !rawArgs.evidence.trim() ||
          !work.request.includes(rawArgs.evidence)
        )
          throw new Error(
            "Specialist change did not run. If authorized, retry with a verbatim excerpt of the current user's instruction in the evidence field.",
          );
        const authority = this.source(binding);
        await authority.verify();
        authority.assertCurrent();
      }
      return specialistCommand(this.store, rawArgs);
    }
    if (rawName === "tot_ui_theme") {
      if (rawArgs.action !== "read") {
        if (this.store.get(`work-kind:${work.id}`)?.endsWith("control"))
          throw new Error("This background turn cannot authorize interface style changes.");
        if (
          typeof rawArgs.evidence !== "string" ||
          !rawArgs.evidence.trim() ||
          !work.request.includes(rawArgs.evidence)
        )
          throw new Error(
            "Interface style change did not run. If authorized, retry with a verbatim excerpt of the current user's instruction in the evidence field.",
          );
        const authority = this.source(binding);
        await authority.verify();
        authority.assertCurrent();
      }
      return uiThemeCommand(this.store, rawArgs);
    }
    if (rawName === "tot_act_as") {
      if (!this.actAs) throw new Error("Act As is unavailable on this host.");
      const continuation = personaTotReplyTarget(this.store, work.id, rawArgs);
      if (continuation) {
        const authority = this.source(binding);
        await authority.verify();
        authority.assertCurrent();
        personaTotReplyTarget(this.store, work.id, rawArgs);
        return this.actAs.command(rawArgs, continuation.sourceWorkId, continuation.id);
      }
      if (!["list", "get", "read"].includes(String(rawArgs.action))) {
        if (this.store.get(`work-kind:${work.id}`)?.endsWith("control"))
          throw new Error("This background turn cannot authorize an Act As change.");
        const evidence = typeof rawArgs.evidence === "string" ? rawArgs.evidence.trim() : "";
        if (!evidence || !work.request.includes(evidence))
          throw new Error(
            `Act As did not run the action because evidence ${evidence ? "does not match the current user message" : "is missing"}. If the current user message authorizes this action, retry with a contiguous quote from that message in the evidence field. Keep the other fields the same.`,
          );
        const authority = this.source(binding);
        await authority.verify();
        authority.assertCurrent();
      }
      return this.actAs.command(rawArgs, binding.sourceWorkId ?? work.id);
    }
    if (rawName === "tot_routine") {
      if (!this.routines) throw new Error("Tot routines are unavailable on this host.");
      if (!["list", "history"].includes(String(rawArgs.action))) {
        if (
          this.store.get(`work-kind:${work.id}`)?.endsWith("control") ||
          typeof rawArgs.evidence !== "string" ||
          !rawArgs.evidence.trim() ||
          !work.request.includes(rawArgs.evidence)
        )
          throw new Error(
            "Routine changes need the exact current user's scheduling instruction. Copy a contiguous quote verbatim without inserting ellipses. Scheduled occurrences cannot change schedules; use provider_reset when the user asks to follow a reset.",
          );
        const authority = this.source(binding);
        const verified = await authority.verify();
        authority.assertCurrent();
        await this.routines.validateTarget(
          rawArgs,
          isRecord(verified) &&
            isRecord(verified.thread) &&
            typeof verified.thread.runtimeMode === "string" &&
            typeof verified.thread.interactionMode === "string"
            ? {
                runtimeMode: verified.thread.runtimeMode,
                interactionMode: verified.thread.interactionMode,
              }
            : undefined,
        );
        authority.assertCurrent();
      }
      return this.routines.command(rawArgs, work.id);
    }
    if (rawName === "tot_task_events") {
      if (typeof rawArgs.taskId !== "string") throw new Error("Choose a task.");
      if (rawArgs.action === "read") return taskEventSettings(this.store, rawArgs.taskId);
      if (
        rawArgs.action !== "configure" ||
        this.store.get(`work-kind:${work.id}`)?.endsWith("control") ||
        typeof rawArgs.evidence !== "string" ||
        !rawArgs.evidence.trim() ||
        !work.request.includes(rawArgs.evidence)
      )
        throw new Error("Event configuration needs the exact current user's instruction.");
      const authority = this.source(binding);
      await authority.verify();
      authority.assertCurrent();
      return configureTaskEvents(this.store, rawArgs.taskId, rawArgs.policy);
    }
    if (rawName === "tot_project_unregister") {
      if (!this.projects) throw new Error("Project removal is unavailable on this host.");
      const authority = this.source(binding);
      const result = await unregisterProject(rawArgs, {
        projects: this.projects,
        store: this.store,
        request: work.request,
        control: input.kind !== "user" || Boolean(this.store.get(`work-kind:${work.id}`)),
        authorize: async () => {
          await authority.verify();
          authority.assertCurrent();
        },
      });
      this.notify(["discovery", "agents"]);
      return result;
    }
    if (rawName === "tot_project_status") {
      const project = this.worker.catalog()?.projects.find(({ id }) => id === rawArgs.projectId);
      if (!project?.workspaceRoot)
        throw new Error("Choose the exact local project from worker_t3_project_list.");
      const status = await readProjectStatus(project.workspaceRoot, {
        localOnly: rawArgs.localOnly === true,
        production: rawArgs.production === true,
      });
      return {
        projectId: project.id,
        ...status,
        ...(rawArgs.production === true &&
        "repository" in status &&
        typeof status.repository === "string"
          ? { recordedDeploymentHistory: recentDeploymentEvidence(this.store, status.repository) }
          : {}),
      };
    }
    if (rawName === "tot_run" || rawName === "tot_process") {
      if (!this.processes) throw new Error("Running commands is unavailable on this host.");
      if (rawName === "tot_process") return this.processes.command(rawArgs);
      const project = this.worker
        .catalog()
        ?.projects.find((project) => project.id === rawArgs.projectId);
      if (!project?.workspaceRoot) throw new Error("Pick a project from worker_t3_project_list.");
      return this.processes.run({
        projectId: project.id,
        cwd: project.workspaceRoot,
        command: String(rawArgs.command ?? ""),
        waitFor: typeof rawArgs.waitFor === "string" ? rawArgs.waitFor : undefined,
        waitSeconds: typeof rawArgs.waitSeconds === "number" ? rawArgs.waitSeconds : undefined,
      });
    }
    if (name === "tot_task_update") {
      const saved = this.store.get(`worker-control:${work.id}`);
      const proof = controlMember(saved, args.workId);
      const report = proof?.reportKey?.startsWith("worker-report:")
        ? this.store.get(proof.reportKey as `worker-report:${string}`)
        : null;
      if (
        proof &&
        report &&
        args.kind !== "no-change" &&
        report.phase !== "delivered" &&
        ["completed", "local-review"].includes(report.text ? report.status! : args.status)
      ) {
        await this.checkVerifier?.verifyTask(proof.workId, [
          { threadId: proof.threadId, runId: proof.runId },
        ]);
        this.source(binding).assertCurrent();
        if (JSON.stringify(this.store.get(`worker-control:${work.id}`)) !== JSON.stringify(saved))
          throw new Error("The pending worker report changed during check verification.");
      }
      if (["blocked", "needs-input", "local-review"].includes(String(args.status)))
        this.assertSignInChecked(binding, args.summary);
      return prepareTaskReport(this.store, work, args);
    }
    if (name === "tot_lifecycle") {
      // A scoped review may finish the same user's retained task after its turn ends.
      // Only completion can reuse that evidence; the notification grants no authority.
      const focus = this.store.get(`chat-request-focus:${work.id}`);
      const reviewingOwnTask =
        args.action === "complete" &&
        this.store.get(`work-kind:${work.id}`) === "request-control" &&
        focus &&
        focus.workId === binding.workId &&
        canonicalTaskId(this.store, focus.workId) === canonicalTaskId(this.store, args.workId);
      // A child-result or request-check turn continues its genuine user request. It may finish
      // that request's own task, or any task when the user's quoted words cover all tasks.
      const evidence = typeof args.evidence === "string" ? args.evidence : "";
      const continued =
        !reviewingOwnTask && args.action === "complete" && evidence.trim()
          ? continuedUserRequest(this.store, session.backend === "tot-t3" ? session : null, work.id)
          : null;
      const origin = continued ? this.work(continued) : null;
      const allTasks = !!origin?.request.includes(evidence) && coversAllTasks(evidence);
      const request = reviewingOwnTask ? this.work(binding.workId) : (origin ?? work);
      const covers = (workId: string) =>
        request === work ||
        allTasks ||
        canonicalTaskId(this.store, workId) === canonicalTaskId(this.store, request!.id);
      if (
        !this.taskLifecycle ||
        !evidence.trim() ||
        !request?.request.includes(evidence) ||
        this.store.get(`work-kind:${request.id}`)?.endsWith("control")
      )
        throw new Error(
          "Lifecycle scope changes need exact current user authority, never a worker notification.",
        );
      if (args.action === "require-review") this.assertSignInChecked(binding, args.review?.needs);
      const authority = this.source(binding);
      await authority.verify();
      authority.assertCurrent();
      const lifecycleAuthority = {
        workId: request.id,
        source: this.store.get(`work-source:${request.id}`),
        evidence,
      };
      const lifecycle = this.taskLifecycle;
      const run = (input: typeof args) =>
        lifecycleAuthority.source?.backend === "tot-t3" && input.action === "complete"
          ? lifecycle.enqueueCompletion(input, lifecycleAuthority)
          : lifecycle.command(input, lifecycleAuthority);
      return this.completeTaskBatch(args, covers, run);
    }
    if (name === "tot_tasks") return listTasks(this.store, args);
    if (name === "tot_agent_control") {
      const authority = this.source(binding);
      await authority.verify();
      const result = await controlAgent(
        this.store,
        this.worker,
        binding.sourceWorkId ?? binding.workId,
        args,
        () => authority.assertCurrent(),
      );
      this.notify(["agents", "work"]);
      return result;
    }
    if (
      name === "tot_task_activity" &&
      ["override-status", "clear-status"].includes(args.action ?? "")
    )
      return updateTaskStatus(this.store, binding, args, this.source(binding));
    if (name === "tot_task_activity")
      return updateTaskActivity(this.store, this.worker, binding, args);
    if (name === "tot_attach_proof") {
      const post = this.proofPost?.();
      if (!post) throw new Error("Native proof attachments are unavailable here.");
      // A worker notification may attach proof only for its own assignment.
      if (
        this.store.get(`work-kind:${work.id}`)?.endsWith("control") &&
        canonicalTaskId(this.store, args.taskId) !== canonicalTaskId(this.store, binding.workId)
      )
        throw new Error("A worker notification can attach proof only for its own assignment.");
      return attachProof(this.store, this.worker, args, post, join(this.workspace, "proof"));
    }
    if (name === "tot_attach_image") {
      const post = this.proofPost?.();
      if (!post) throw new Error("Native image attachments are unavailable here.");
      // A worker notification is not Tot's own turn, so it cannot publish Tot's images.
      if (this.store.get(`work-kind:${work.id}`)?.endsWith("control"))
        throw new Error("Only Tot's own turn can attach its images.");
      return attachGeneratedImages(
        args,
        post,
        join(this.dataDir, "chat", "workspace"),
        join(this.workspace, "images"),
      );
    }
    if (name === "tot_task_pr") {
      const own = this.ownPullRequests?.();
      if (!own) throw new Error("Tot Chat's own pull request links are unavailable.");
      return taskPullRequest(this.store, args, own, async (workId) => {
        const task = this.work(workId);
        if (task)
          await syncPullRequests(this.store, this.worker, task, {
            readTotThread: () => own.list(),
          });
      });
    }
    if (name === "tot_wake") {
      if (!this.autonomy) throw new Error("Durable wakes are unavailable.");
      if (!args.at)
        return taskWakes(
          this.store,
          taskRows(this.store, args.workId).map((row: WorkRow) => row.id),
        );
      // A task-owned timer needs the live verified turn, not an ownership transfer of the task: a
      // later genuine user turn may set one for Tot's unfinished task. A worker notification may only
      // set one for its own assignment, and stops and finished scope still refuse it.
      const sourceId = binding.sourceWorkId ?? binding.workId;
      const control = this.store.get(`work-kind:${sourceId}`)?.endsWith("control");
      if (args.threadId === undefined && args.runId === undefined && !control)
        this.source({ ...binding, workId: sourceId, sourceWorkId: sourceId }).assertCurrent();
      else this.source({ ...binding, workId: args.workId }).assertCurrent();
      return this.autonomy.schedule(args);
    }
    if (name === "tot_followthrough") {
      if (args.items == null && args.gate == null)
        return readOrderedWork(this.store, args.offset, args.taskId);
      const authority = this.source(binding);
      await authority.verify();
      authority.assertCurrent();
      const focus = this.store.get(`chat-request-focus:${work.id}`);
      const focused = focus?.workId === binding.workId ? this.work(binding.workId) : undefined;
      const request =
        !this.store.get(`work-kind:${work.id}`)?.endsWith("control") &&
        typeof args.evidence === "string" &&
        work.request.includes(args.evidence)
          ? work
          : (focused ?? work);
      if (!request) throw new Error("The focused user request is no longer available.");
      return updateOrderedWork(this.store, request, args, work);
    }
    if (name === "tot_chat_handoff_ack") {
      if (
        !this.chatHandoff ||
        this.store.get(`work-source:${binding.sourceWorkId}`)?.backend !== "tot-provider"
      )
        throw new Error(
          "Only the exact original Tot provider source can acknowledge its pending migration.",
        );
      return this.chatHandoff.acknowledge({ ...args, ...binding });
    }
    if (name === "tot_release_coverage")
      return recordReleaseCoverage(this.store, this.worker, args);
    if (name === "tot_select_shipment_target") {
      if (
        args.workId !== binding.workId ||
        this.store.get(`work-kind:${work.id}`)?.endsWith("control")
      )
        throw new Error(
          "Select a version only for this exact authorized shipment assignment, never a worker notification or unrelated task.",
        );
      const authority = this.source(binding);
      await authority.verify();
      authority.assertCurrent();
      return selectShipmentTarget(
        this.store,
        args.workId,
        args.projectId,
        args.version,
        work,
        args.policyEvidence,
      );
    }
    if (name === "tot_record_shipment") {
      if (args.workId !== binding.workId)
        throw new Error("Record shipment only for this exact accepted assignment.");
      this.source(binding).assertCurrent();
      const environmentId = this.worker.connection()?.environmentId;
      const id = environmentId
        ? shipmentId(environmentId, args.projectId, args.repository, args.commit, args.version)
        : undefined;
      let release;
      try {
        release = await recordRelease(this.store, this.worker, args);
        this.source(binding).assertCurrent();
      } finally {
        // Recording failure must not prevent independent cleanup/settlement progress.
        if (id && closeoutAttempt(this.store, id)) this.scheduleCloseout(id);
      }
      return { ...release, closeoutId: release.id, reconciliation: "queued" };
    }

    if (name === "tot_cleanup") {
      if (args.target) {
        if (args.releaseId)
          throw new Error("Select an exact worktree target or a shipment, not both.");
        if (
          this.worker.connection()?.owner !== "tot" ||
          this.worker.connection()?.environmentId !==
            this.store.get("chat-t3-runtime")?.environmentId
        )
          throw new Error(
            "Managed worktree cleanup is available only in Tot's own connected backend.",
          );
        const authorizationBinding = { ...binding, workId: args.workId ?? binding.workId };
        const authority = this.source(authorizationBinding);
        await authority.verify();
        authority.assertCurrent();
        const evidenceWork =
          typeof args.evidence === "string" && work.request.includes(args.evidence)
            ? work
            : this.work(authorizationBinding.workId);
        const hasCleanupEvidence =
          evidenceWork &&
          typeof args.evidence === "string" &&
          args.evidence.trim() &&
          evidenceWork.request.includes(args.evidence) &&
          !this.store.get(`work-kind:${evidenceWork.id}`)?.endsWith("control");
        if (args.target.discardLocalChanges) {
          const key = `managed-discard-authorization:${hash([this.worker.connection()?.environmentId, args.target])}`;
          if (!this.store.get(key) && !hasCleanupEvidence)
            throw new Error(
              "Discarding local files needs explicit user cleanup authorization for this exact target.",
            );
          this.store.set(key, true);
        }
        if (!args.cleanupRemoteBranch) return cleanupManagedWorktree(this.store, args.target);
        const target = args.target;
        const receiptKey = `remote-cleanup:${hash([this.worker.connection()?.environmentId, target])}`;
        const previous = this.store.get<{ authorized?: boolean; localRemoved?: boolean }>(
          receiptKey,
        );
        if (!previous?.authorized && !hasCleanupEvidence)
          throw new Error("Remote branch cleanup needs the explicit user's cleanup authorization.");
        assertManagedCleanupOwners(this.store, target);
        this.store.set(receiptKey, { ...previous, authorized: true });
        if (!previous?.localRemoved) {
          const result = await cleanupManagedWorktree(this.store, target);
          if (
            !result.entries.some(
              (entry) => entry.path === target.path && entry.outcome === "removed",
            )
          )
            return result;
          this.store.set(receiptKey, { authorized: true, localRemoved: true });
        }
        const client = new T3ChatClient(this.store);
        try {
          return await cleanupManagedRemoteBranch(this.store, client, target, () =>
            authority.assertCurrent(),
          );
        } finally {
          client.close();
        }
      }
      const release = closeoutSubjects(this.store).find((release) => release.id === args.releaseId);
      if (!release || !this.shipmentCleanup)
        throw new Error(
          "Select an exact verified release belonging to the current accepted assignment.",
        );
      // The release may belong to another row of this task, or to a task the user selected in the current message.
      const releaseTask = canonicalTaskId(this.store, release.workId);
      const sameTask = releaseTask === canonicalTaskId(this.store, binding.workId);
      if (!sameTask) {
        if (
          !args.workId ||
          canonicalTaskId(this.store, args.workId) !== releaseTask ||
          typeof args.evidence !== "string" ||
          !args.evidence.trim() ||
          !work.request.includes(args.evidence) ||
          this.store.get(`work-kind:${work.id}`)?.endsWith("control")
        )
          throw new Error(
            "Select an exact verified release belonging to the current accepted assignment, or quote the current user's request naming its task.",
          );
        const authority = this.source(binding);
        await authority.verify();
        authority.assertCurrent();
        if (
          args.workers?.some((owner) => canonicalTaskId(this.store, owner.workId) !== releaseTask)
        )
          throw new Error("Register only exact accepted owners of the release's own task.");
      }
      if (args.workers) this.shipmentCleanup.register(release.id, args.workers);
      const cleanup = this.scheduleCloseout(release.id);
      return {
        closeoutId: release.id,
        delivery: verifiedCloseoutDelivery(this.store, release.id) ? "verified" : "unverified",
        recordingError: closeoutAttempt(this.store, release.id)?.error,
        cleanup,
        reconciliation: "queued",
      };
    }
    if (name === "tot_route") {
      assertOrderedContinuation(this.store, binding.sourceWorkId ?? binding.workId);
      const result = await this.router.dispatch({ ...args, ...binding });
      // dispatch returns only a confirmed native acceptance; uncertain sends throw.
      bindOrderedContinuation(
        this.store,
        binding.sourceWorkId ?? binding.workId,
        args.assignmentWorkId ?? binding.workId,
      );
      return result;
    }
    if (name === "tot_route_receipt")
      return this.store.get(`project-route:${binding.workId}:${args.routeId}`);
    if (name === "tot_prepare_brief") {
      const brief = prepareDeveloperBrief(this.store, work, args);
      return {
        briefId: preparedBriefId(brief),
        sourceWorkId: brief.sourceWorkId,
        assignmentWorkId: brief.assignmentWorkId,
        projectId: brief.projectId,
        environmentId: brief.environmentId,
        runId: brief.runId,
        feedbackIds: brief.feedbackIds,
        summary: args.intendedBehavior,
      };
    }
    if (name === "tot_worker_questions" || name === "tot_answer_worker_question") {
      if (!this.pendingInputs)
        throw new Error("The native worker question connection is unavailable.");
      const workers = this.store.get(`workers:${binding.workId}`, []);
      const allowed = (record: Pick<PendingInput, "environmentId" | "threadId">) =>
        workers.some(
          (worker) =>
            worker.threadId === record.threadId && worker.environmentId === record.environmentId,
        );
      if (name === "tot_worker_questions") {
        await this.pendingInputs.refresh();
        return { questions: this.pendingInputs.view().filter(allowed) };
      }
      const record = this.store
        .get("pending-input-records", [])
        .find((record) => record.key === args.key);
      if (!record || !allowed(record))
        throw new Error("This question is outside the current accepted assignment.");
      this.source(binding).assertCurrent();
      return this.pendingInputs.respond(args);
    }
    if (name === "tot_open") return this.engine.workArea!.open({ ...args, ...binding });
    if (name === "tot_open_receipt") return this.engine.workArea!.read(args.requestId);
    if (name === "tot_progress")
      return updateGoal(this.store, this.worker, { ...args, ...binding }, this.checkVerifier);
    if (name === "tot_outcome") {
      const assessed = this.work(args.workId ?? binding.workId);
      const assessmentBinding = {
        workId: assessed?.id,
        sourceWorkId: work.id,
        coordinatorRunId: work.run_id,
        [completionReconciliation]: args.status === "completed" && !!args.results?.length,
      };
      const authority = this.source(assessmentBinding);
      authority.assertCurrent();
      if (
        !["completed", "blocked", "failed"].includes(args.status) ||
        typeof args.evidence !== "string" ||
        !args.evidence.trim() ||
        args.evidence.length > 6000 ||
        /<\/?tot-/.test(args.evidence)
      )
        throw new Error("Give a bounded plain-text assessment of this exact outcome.");
      // An ordinary conversation turn has no accepted worker to verify, so it
      // cannot be completed as an assignment.
      if (args.status === "completed" && !this.store.get(`workers:${assessed.id}`, []).length)
        throw new Error("No accepted project work exists for this outcome.");
      let verifiedResults;
      if (args.status === "completed" && args.results?.length) {
        if (!this.taskLifecycle) throw new Error("Task completion verification is unavailable.");
        await authority.verify();
        verifiedResults = await this.taskLifecycle.verify(
          assessed.id,
          args.results,
          true,
          false,
          false,
          true,
        );
        authority.assertCurrent();
      }
      if (args.status === "completed") {
        await this.checkVerifier?.verifyTask(
          assessed.id,
          taskChangeCurrent(this.store, assessed.id)
            ? this.store
                .get(`workers:${assessed.id}`, [])
                .map((worker) => ({ threadId: worker.threadId, runId: worker.runId! }))
            : undefined,
        );
        authority.assertCurrent();
      }
      if (args.status === "completed" && !verifiedResults)
        for (const worker of this.store.get(`workers:${assessed.id}`, [])) {
          const client = environmentClient(this.worker, worker.environmentId);
          if (
            !client ||
            worker.environmentId !== workerEnvironment(this.store, assessed.id) ||
            client.connection()?.environmentId !== worker.environmentId ||
            this.store.get(`stopped-run:${worker.runId}`)
          )
            throw new Error("A worker environment or stop must be reconciled.");
          // eslint-disable-next-line react-doctor/async-await-in-loop -- completion confirms workers in order and stops at the first unsettled run
          const data = await client.call("t3_thread_read", {
            threadId: worker.threadId,
            limit: 1,
            runLimit: 50,
            maxCharsPerItem: 1,
          });
          const run = data.recentRuns?.find((r) => r.runId === worker.runId);
          authority.assertCurrent();
          if (
            client.connection()?.environmentId !== worker.environmentId ||
            data.thread.threadId !== worker.threadId ||
            data.thread.latestRunId !== worker.runId ||
            data.thread.projectId !== worker.projectId ||
            data.thread.activeRunId ||
            data.thread.pendingRequestCount ||
            run?.status !== "completed"
          )
            throw new Error("Accepted worker activity is not terminal or fully verified.");
          this.store.set(
            `workers:${assessed.id}`,
            this.store.get(`workers:${assessed.id}`, []).map((saved) =>
              saved.environmentId === worker.environmentId &&
              saved.threadId === worker.threadId &&
              saved.runId === worker.runId
                ? {
                    ...saved,
                    status: run.status,
                    completedAt: run.completedAt ?? saved.completedAt,
                  }
                : saved,
            ),
          );
        }
      this.source(binding).assertCurrent();
      authority.assertCurrent();
      if (
        args.status === "completed" &&
        this.store.get(`release-required:${assessed.id}`) &&
        !this.store.get("release-events", []).some((r) => r.workId === assessed.id)
      )
        throw new Error("The required verified release receipt has not been delivered.");
      if (
        args.review != null &&
        (args.status !== "completed" ||
          !["device", "decision", "user-test"].includes(args.review.kind) ||
          typeof args.review.needs !== "string" ||
          !args.review.needs.trim() ||
          args.review.needs.length > 1000 ||
          (args.review.recommendation !== undefined &&
            (typeof args.review.recommendation !== "string" ||
              args.review.recommendation.length > 1000)))
      )
        throw new Error(
          "Name the actual unresolved check or decision, or omit review for routine completed delivery.",
        );
      if (args.status === "completed" && !verifiedResults)
        assertTaskEvidence(
          this.store,
          assessed.id,
          taskChangeCurrent(this.store, assessed.id)
            ? this.store
                .get(`workers:${assessed.id}`, [])
                .map((worker) => ({ threadId: worker.threadId, runId: worker.runId! }))
            : undefined,
        );
      this.store.set(`provider-outcome:${assessed.id}`, {
        status: args.status,
        evidence: args.evidence,
        runtimeAssessment: 2,
        workersBasis: hash(
          this.store
            .get(`workers:${assessed.id}`, [])
            .map((worker) => [worker.environmentId, worker.threadId, worker.runId]),
        ),
        completion: "delivery",
        review: args.review ?? null,
        source: this.store.get(`work-source:${work.id}`),
        assessedAt: now(),
        ...(verifiedResults ? { results: verifiedResults } : {}),
      });
      if (assessed.id !== work.id) {
        finishQueuedWork(
          this.store,
          assessed.id,
          "completed",
          `<tot-outcome work-id="${assessed.id}" status="${args.status}">${args.evidence}</tot-outcome>`,
        );
        this.update(assessed.id, { status: args.status, result: args.evidence });
        this.store.set(`assessment-source:${assessed.id}`, {
          backend: this.store.get(`work-source:${work.id}`)?.backend,
          source: this.store.get(`work-source:${work.id}`),
          workId: work.id,
          at: now(),
        });
      }
      // Settlement of this task's own releases runs from its durable due receipt, not this response.
      if (args.status === "completed") this.shipmentSettlement?.scheduleTask(assessed.id);
      return { recorded: true, status: args.status };
    }
    if (name === "tot_reconcile_checks") {
      const access = workerResultRead(this.store, binding, args, input);
      if (!this.checkVerifier) throw new Error("Native command verification is unavailable.");
      const authority = this.source({ ...binding, workId: binding.sourceWorkId ?? binding.workId });
      if (!args.itemIds)
        return this.checkVerifier.inspectChecks(args.workId, args.threadId, args.runId, () => {
          authority.assertCurrent();
          access.assertCurrent();
        });
      await authority.verify();
      return this.checkVerifier.reconcileChecks(
        args.workId,
        args.threadId,
        args.runId,
        args.itemIds,
        () => {
          authority.assertCurrent();
          access.assertCurrent();
        },
      );
    }
    if (name === "tot_worker_activity") {
      const access = workerResultRead(this.store, binding, args, input);
      const { worker } = access;
      const client = environmentClient(this.worker, worker.environmentId);
      if (!client || client.connection()?.environmentId !== worker.environmentId)
        throw new Error("The accepted worker environment has no authorized connection.");
      // A read needs only a current reading turn; workerResultRead already scopes what it may see.
      // Requiring ownership of the target task refused routine status checks on finished work.
      const reader = { ...binding, workId: binding.sourceWorkId ?? binding.workId };
      const readWorker = async (read: T3ToolInput<"t3_thread_read">) => {
        const page = await client.call("t3_thread_read", read);
        this.source(reader).assertCurrent();
        if (client.connection()?.environmentId !== worker.environmentId)
          throw new Error("The accepted worker environment changed during the read.");
        access.assertCurrent();
        if (page.thread.threadId !== worker.threadId) throw new Error("The worker thread changed.");
        if (page.thread.projectId !== worker.projectId)
          throw new Error("The worker project changed.");
        return page;
      };
      const wholeThread = args.scope === "thread";
      const read: T3ToolInput<"t3_thread_read"> & { limit: number } = {
        threadId: worker.threadId,
        view: "activity",
        limit: wholeThread ? 20 : 5,
        runLimit: wholeThread ? 20 : 1,
        maxCharsPerItem: wholeThread ? 4000 : 1200,
      };
      if (args.itemId)
        Object.assign(read, { itemId: args.itemId, textOffset: args.textOffset ?? 0 });
      else if (
        typeof args.afterPosition === "number" &&
        Number.isSafeInteger(args.afterPosition) &&
        args.afterPosition >= 0
      )
        read.afterPosition = args.afterPosition;
      else if (wholeThread && args.recent) {
        const metadata = await readWorker({
          ...read,
          limit: 1,
          maxCharsPerItem: 1,
        });
        const count = metadata.thread?.itemCount;
        if (!Number.isSafeInteger(count) || count < 0)
          throw new Error("T3 did not return a valid worker thread item count.");
        if (count > read.limit) read.afterPosition = count - read.limit - 1;
      }
      // A default read continues after what this coordinator run already inspected in this exact
      // task/thread/run/scope. Explicit cursors, item reads, recent windows and replay read as asked.
      const incremental = !(
        args.itemId ||
        args.replay === true ||
        read.afterPosition !== undefined ||
        (wholeThread && args.recent)
      );
      const cursorKey =
        `worker-activity-cursor:${hash([args.workId, worker.environmentId, worker.threadId, worker.runId, wholeThread])}` as const;
      const saved = incremental ? this.store.get(cursorKey) : undefined;
      const cursor =
        saved?.coordinatorRunId === binding.coordinatorRunId ? saved.position : undefined;
      if (cursor !== undefined) read.afterPosition = cursor;
      let page = await readWorker(read);
      // A thread shorter than the saved position was rolled back; read it from the start.
      if (cursor !== undefined && cursor >= page.thread.itemCount) {
        delete read.afterPosition;
        page = await readWorker(read);
      }
      const resumed = cursor !== undefined && read.afterPosition === cursor;
      if (incremental) {
        // An item still in progress is returned again until it settles, so its later text is not skipped.
        const open = page.items.find((i) =>
          ["idle", "pending", "running", "waiting"].includes(i.status),
        );
        const position = open ? open.position - 1 : page.nextPosition;
        if (position !== null && position >= 0 && position !== cursor)
          this.store.set(cursorKey, { coordinatorRunId: binding.coordinatorRunId, position });
      }
      const items = page.items
        .filter(
          (i) =>
            (wholeThread || i.runId === worker.runId) &&
            ["assistant_message", "user_message", "plan", "proposed_plan"].includes(i.type),
        )
        .map((i) => ({
          itemId: i.itemId,
          position: i.position,
          runId: i.runId,
          type: i.type,
          status: i.status,
          text: i.text,
          textTruncated: i.textTruncated,
          nextTextOffset: i.nextTextOffset,
        }));
      if (resumed && !items.length && !page.hasMore)
        return {
          environmentId: worker.environmentId,
          threadId: worker.threadId,
          runId: worker.runId,
          scope: wholeThread ? "thread" : "run",
          latestRunId: page.thread.latestRunId,
          activeRunId: page.thread.activeRunId,
          items,
          unchanged: true,
          nextPosition: cursor,
          hasMore: false,
          note: "Nothing new since this run last read this worker. Pass replay:true to read it again from the start.",
        };
      return {
        environmentId: worker.environmentId,
        threadId: worker.threadId,
        runId: worker.runId,
        scope: wholeThread ? "thread" : "run",
        latestRunId: page.thread.latestRunId,
        activeRunId: page.thread.activeRunId,
        recentRuns: wholeThread ? page.recentRuns : undefined,
        items,
        nextPosition: page.nextPosition,
        hasMore: page.hasMore,
      };
    }
    if (name === "tot_remember") {
      // Steering messages join the active run; each fact must quote one exact user message from it.
      const sources = [
        this.work(binding.workId),
        ...(work.run_id ? this.store.all("work", "run_id=?", work.run_id) : []),
      ].filter(
        (item, index, all) =>
          item && this.owns(item) && all.findIndex((other) => other?.id === item.id) === index,
      );
      let saved = 0,
        forgotten = 0;
      for (const source of sources) {
        const applied = applyMemoryCandidates(
          this.store,
          source,
          args.envelope,
          `tool:${hash(args.envelope)}`,
        );
        saved += applied.saved;
        forgotten += applied.forgotten;
      }
      let proposed = 0;
      try {
        proposed = Math.min(
          JSON.parse(factEnvelope(args.envelope).blocks[0] ?? "[]").length ?? 0,
          20,
        );
      } catch {
        proposed = 1;
      }
      return { saved, forgotten, rejected: Math.max(proposed - saved - forgotten, 0) };
    }
    if (name !== "tot_context") throw new Error("Unknown Tot tool.");
    if (args.kind === "apps") {
      if (!this.appCatalog)
        return {
          available: false,
          apps: [],
          note: "App discovery is unavailable on this host. Check Apps & connections for the selected provider.",
        };
      const result = await this.appCatalog((args.query ?? "").slice(0, 300));
      this.source(binding).assertCurrent();
      return result;
    }
    const projectId = args.projectId ?? "__workspace__";
    if (
      projectId !== "__workspace__" &&
      !this.worker.catalog()?.projects.some((p) => p.id === projectId)
    )
      throw new Error("This context is outside the authorized worker project catalog.");
    if (args.kind === "memory") {
      const page = readMemory(this.store, {
        projectId,
        query: args.query ?? "",
        before: args.before,
        limit: Math.min(args.limit ?? 3, 4),
        includeMatchedHistory: false,
        profileBudget: 1000,
      });
      return {
        scope: page.scope,
        totalMessages: page.totalMessages,
        results: page.results.map((m) => ({
          ...m,
          text: Buffer.from(String(m.text)).subarray(0, 600).toString("utf8"),
          truncated: Buffer.byteLength(String(m.text)) > 600,
        })),
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
        matchedHistory: [],
        profile: page.profile,
        storedNotes: page.storedNotes.slice(0, 1).map((n) => ({
          projectId: n.projectId,
          text: Buffer.from(n.text).subarray(0, 600).toString("utf8"),
          updatedAt: n.updatedAt,
        })),
      };
    }
    if (args.kind === "reply")
      return replyReference(
        this.store,
        this.worker,
        this.worker.catalog(),
        this.store.get(`message-reply-target:${work.id}`),
      );
    if (args.kind === "preferences")
      return {
        ...this.store.get("preferences"),
        identity: { name: providerInstructions(this.store).name, kind: "Tot Bot" },
        instructionHistory: (this.store.get("instruction-history") ?? [])
          .slice(0, 5)
          .map((entry) => ({
            replacedAt: entry.replacedAt,
            text: entry.text.slice(0, 2000),
          })),
      };
    if (args.kind === "usage") return usageSummary(this.store);
    if (args.kind === "guide") {
      const guides = providerInstructions(this.store).guides;
      if (!args.query || !Object.hasOwn(guides, args.query))
        return {
          sections: Object.keys(guides),
          note: "Retrieve only the relevant missing section.",
        };
      return { section: args.query, guidance: guides[args.query] };
    }
    if (args.kind === "workflow") {
      const workflow = requestWorkflow(this.store, work.id, () => this.engine.bundleFor(work.id));
      return workflow.enabled
        ? { enabled: true, ...workflow.bundle }
        : {
            enabled: false,
            message: "Hapstack is disabled. Do not invoke optional Hapstack workflows.",
          };
    }
    if (args.kind === "recovery")
      return {
        tasks: taskRecoveryContext(this.store),
        order: orderedWorkSummary(this.store, 2400),
      };
    if (args.kind === "workers")
      return {
        environmentId: this.worker.connection()?.environmentId,
        catalog: this.worker
          .catalog()
          ?.providers.filter(
            (p) =>
              !args.query || JSON.stringify(p).toLowerCase().includes(args.query.toLowerCase()),
          )
          .slice(0, 8)
          .map((p) => ({
            ...p,
            models: p.models
              .filter(
                (m) =>
                  !args.query || JSON.stringify(m).toLowerCase().includes(args.query.toLowerCase()),
              )
              .slice(0, 8),
          })),
        accepted: this.store.get(`workers:${args.workId ?? binding.workId}`, []),
      };
    if (args.kind === "projects") {
      const candidates = (this.worker.catalog()?.projects ?? [])
        .filter(
          (p) =>
            (!args.query ||
              `${p.title} ${p.workspaceRoot}`.toLowerCase().includes(args.query.toLowerCase())) &&
            (!args.before || p.id > args.before),
        )
        .sort((a: { id: string }, b) => a.id.localeCompare(b.id));
      const page = candidates
        .slice(0, Math.min(args.limit ?? 5, 20))
        .map(({ id, title, workspaceRoot }) => ({ id, title, workspaceRoot }));
      while (Buffer.byteLength(JSON.stringify(page)) > 7000 && page.length > 1) page.pop();
      return {
        environmentId: this.worker.connection()?.environmentId,
        projects: page,
        hasMore: candidates.length > page.length,
        nextCursor: candidates.length > page.length ? page.at(-1)?.id : null,
        catalogObservedAt: this.worker.catalog()?.checkedAt,
      };
    }
    if (args.kind === "work") {
      const selected = this.work(args.workId ?? binding.workId);
      return (
        selected && {
          id: selected.id,
          receipt: taskRunReceipt(this.store, selected.id),
          request: selected.request.slice(0, 1500),
          status: selected.status,
          source: this.store.get(`work-source:${selected.id}`),
          environmentId: this.store.get(`work-environment:${selected.id}`),
          threadId: selected.thread_id,
          runId: selected.run_id,
          stopped: Boolean(this.store.get(`stop:${selected.id}`)),
          workers: this.store.get(`workers:${selected.id}`, []),
        }
      );
    }
    const selection = session.selection;
    const handoff = this.store.get("chat-handoff");
    return {
      workId: input.assignmentWorkId ?? work.id,
      sourceWorkId: work.id,
      runId: work.run_id,
      model: selection
        ? {
            providerId: ("providerId" in selection ? selection.providerId : null) ?? null,
            modelId: selection.modelId,
            modelTitle: ("modelTitle" in selection ? selection.modelTitle : null) ?? null,
            options: ("options" in selection ? selection.options : null) ?? null,
            effort: ("effort" in selection ? selection.effort : null) ?? null,
            runtimeMode: selection.runtimeMode,
          }
        : null,
      source: this.store.get(`work-source:${work.id}`),
      workerEnvironmentId: this.worker.connection()?.environmentId,
      instructionHash: session.instructionHash,
      replyTo: this.store.get(`message-reply-target:${work.id}`),
      goalWorkId: this.store.get(`work-goal:${binding.workId}`),
      pendingChatMigration:
        handoff?.phase === "prepared" && handoff?.userRequestedAt
          ? {
              epoch: handoff.epoch,
              target: handoff.to,
              action:
                "Acknowledge through tot_chat_handoff_ack only when the actual user requested this migration.",
            }
          : null,
      preferencesRevision: hash(this.store.get("preferences", {})),
      guidanceAvailable: Boolean(this.store.get("preferences")?.customInstructions),
      observedAt: now(),
    };
  }
}
