import { ownerRequestId, recordedOwner, requestNextStep, requestProgress, saveRequestNextStep } from "../request-owner.ts";
import { isRecord } from "../shared/json.ts";
import { taskChangeCurrent } from "../task-change.ts";
import type { WorkRow } from "../shared/records.ts";
import { absorbedRequests, assignmentRequest } from "./absorbed-requests.ts";
import type { TotToolArguments } from "../shared/tool-contracts.ts";
import type { DeveloperBrief } from "../shared/worker-mcp.ts";
import { workerUserEvidence } from "../../backend/packages/shared/src/totProjectGuidance.ts";
import { requestWorkflow } from "../hapstack-context.ts";
import { recordTaskTarget } from "../task-target.ts";
import {
  mintWorkerCapability,
  workerReportingInstructions,
  workerReportingChannels,
  nativeWorkerReporting,
} from "../worker-capability.ts";
import { createHash } from "node:crypto";
import { assertOrderedContinuation, orderedWork } from "../ordered-work.ts";
import { focusedScope, continuationGate } from "../autonomous-coordination.ts";
import type { Store } from "../store.ts";
import type { InputReceipt } from "../shared/settings.ts";
import { checkedTaskContract } from "../task-contract.ts";
import { workerEnvironment } from "../connections.ts";
import { acceptedRun } from "../accepted-runs.ts";
import { requestGate } from "./requests.ts";
import { taskAcceptanceScope } from "../task-acceptance.ts";
import { projectRoutineScope, assertProjectRoutineTarget } from "./project-routines.ts";

const bounded = (value: string, max: number) =>
  typeof value === "string" && value.trim() && value.length <= max;
/** Compile a developer brief from related, accepted feedback in this exact turn.
 * This records source identities; it neither dispatches nor grants authority.
 */
export function prepareDeveloperBrief(
  store: Store,
  source: WorkRow,
  input: TotToolArguments["tot_prepare_brief"],
): DeveloperBrief {
  // Fill what can be filled instead of refusing: trim long text, cap criteria, and default missing
  // context or criteria from the intended behavior. Only a missing behavior is a real gap.
  const clip = (value: unknown, max: number) =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, max) : "";
  const behavior = clip(input.intendedBehavior, 2400);
  const criteria = [...new Set(
    (Array.isArray(input.acceptanceCriteria) ? input.acceptanceCriteria : [])
      .map((item) => clip(item, 400))
      .filter(Boolean),
  )].slice(0, 10);
  if (!criteria.length && behavior)
    criteria.push(input.readOnly
      ? "Ground the answer in inspected sources and identify any remaining uncertainty."
      : "Demonstrate the requested behavior in use, including the most likely failure if applicable.");
  input = {
    ...input,
    intendedBehavior: behavior,
    context: clip(input.context, 2400) || behavior,
    acceptanceCriteria: criteria,
  };
  if (
    !bounded(input.intendedBehavior, 2400) ||
    !bounded(input.context, 2400) ||
    !Array.isArray(input.acceptanceCriteria) ||
    !input.acceptanceCriteria.length ||
    input.acceptanceCriteria.length > 10 ||
    input.acceptanceCriteria.some((item) => !bounded(item, 400))
  )
    throw new Error("Provide concise intended behavior, context and 1–10 acceptance criteria.");
  const questions = input.questions ?? [];
  if (
    !Array.isArray(questions) ||
    questions.length > 8 ||
    questions.some((item) => !bounded(item, 400))
  )
    throw new Error("Provide at most 8 concise user questions.");
  if (!source.run_id) throw new Error("Prepare a brief only from the exact accepted source turn.");
  const ordered = store.get(`ordered-control:${source.id}`);
  if (ordered) assertOrderedContinuation(store, source.id);
  const notification =
    store.get(`work-kind:${source.id}`) === "provider-control"
      ? store.get(`worker-control:${source.id}`)
      : null;
  const continuation = notification && acceptedRun(store, notification.workId, notification);
  if (
    notification &&
    (!continuation ||
      store.get(`stop:${notification.workId}`) ||
      store.get(`stopped-run:${notification.runId}`) ||
      store.get(`work-source:${source.id}`)?.assignmentWorkId !== notification.workId ||
      workerEnvironment(store, notification.workId) !== notification.environmentId ||
      (input.projectId && input.projectId !== continuation.projectId) ||
      (input.environmentId && input.environmentId !== continuation.environmentId))
  )
    throw new Error("Prepare only the exact accepted, unstopped worker continuation.");
  const savedFocus =
    !ordered && !continuation ? store.get(`chat-request-focus:${source.id}`) : null;
  // Explicit current-turn feedback can select independent work after a prior focus.
  const focus =
    savedFocus && (!input.feedbackIds?.length || input.feedbackIds.includes(savedFocus.workId))
      ? savedFocus
      : null;
  const retained = focus && store.get(`chat-retained-request:${focus.workId}`);
  const focusedWork = focus && store.all("work", "id=?", focus.workId)[0];
  const origin = store.get(`work-source:${source.id}`);
  const routine = projectRoutineScope(store, source.id);
  const routineIntake = routine?.occurrenceId === source.id;
  if (routineIntake) {
    if (
      routine.occurrenceId !== source.id ||
      store.get(`work-kind:${source.id}`) !== "routine-control" ||
      origin?.backend !== "tot-t3" ||
      origin.runId !== source.run_id ||
      !input.projectId ||
      !input.environmentId
    )
      throw new Error(
        "A project routine brief needs its exact accepted occurrence, project and environment.",
      );
    assertProjectRoutineTarget(store, source.id, {
      projectId: input.projectId,
      environmentId: input.environmentId,
      owned: true,
    });
  }
  const session = origin && store.get(`chat-session:${origin.sessionId}`);
  const focusedInput = focus && store.get(`provider-input:${focus.workId}`);
  const sameTurnFocus =
    retained?.runId === source.run_id &&
    focusedInput?.kind === "user" &&
    focusedInput.phase === "accepted" &&
    focusedInput.runId === source.run_id;
  if (
    focus &&
    (!retained ||
      !focusedWork ||
      !session ||
      (!retained.retained && !sameTurnFocus) ||
      retained.status !== "pending" ||
      retained.revision !== focus.revision ||
      origin?.assignmentWorkId !== focus.workId ||
      requestGate(store, session, retained))
  )
    throw new Error(
      "The selected retained request changed, stopped or needs a decision before continuing.",
    );
  const feedback = routineIntake
    ? [source]
    : focusedWork && !ordered && !continuation
      ? [focusedWork]
      : ordered || continuation
        ? [source]
        : store
            .all("work", "thread_id=? AND run_id=?", source.thread_id, source.run_id)
            .filter((work) => {
              const receipt = store.get(`provider-input:${work.id}`);
              const provenance = store.get(`work-source:${work.id}`);
              // Mobile sends use the same accepted native provenance without nativeClient.
              // Keep them in this exact turn; notifications and other sessions grant no feedback.
              const nativeUser =
                receipt?.kind === "user" &&
                provenance?.backend === "tot-t3" &&
                origin?.backend === "tot-t3" &&
                provenance.sessionId === origin.sessionId &&
                provenance.epoch === origin.epoch &&
                provenance.environmentId === origin.environmentId &&
                provenance.threadId === origin.threadId &&
                provenance.runId === source.run_id &&
                receipt.runId === source.run_id;
              return (receipt?.nativeClient || nativeUser) && !store.get(`stop:${work.id}`);
            })
            .sort((a: { created_at: string }, b) => a.created_at.localeCompare(b.created_at));
  // A message sent while Tot was replying binds this turn's tools to itself, so an assignment for
  // an earlier message in the same turn would land on the newest one. Offer those messages too.
  const ownTurn = !routineIntake && !focusedWork && !ordered && !continuation;
  if (ownTurn)
    for (const id of absorbedRequests(store, source.id)) {
      const work = feedback.some((item) => item.id === id)
        ? null
        : store.all("work", "id=?", id)[0];
      if (work) feedback.unshift(work);
    }
  // An empty list means the same as none: the turn's message this brief is about.
  const ids = (input.feedbackIds?.length ? input.feedbackIds : null) ?? [
    focusedWork && !ordered && !continuation
      ? focusedWork.id
      : ownTurn
        ? assignmentRequest(
            store,
            source,
            [input.intendedBehavior, ...input.acceptanceCriteria].join("\n"),
          )
        : source.id,
  ];
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 30 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !feedback.some((work) => work.id === id))
  )
    throw new Error(
      "Brief feedback must belong to this exact accepted Tot turn. Select only this turn's feedbackIds and carry any earlier context in the brief's context field; a follow-up continues the task's existing worker thread.",
    );
  const peerHandoff = input.peerHandoff;
  if (peerHandoff) {
    const original = store.all("work", "id=?", peerHandoff.workId)[0];
    const acceptedOriginal = store.get(`workers:${peerHandoff.workId}`, []).some((worker) => {
      if (
        worker.threadId !== peerHandoff.threadId ||
        worker.runId !== peerHandoff.anchorRunId ||
        worker.environmentId !== workerEnvironment(store, peerHandoff.workId)
      )
        return false;
      const receipt = worker.routingReceipt?.startsWith("native-mcp:")
        ? store.get(worker.routingReceipt as `native-mcp:${string}`)
        : worker.routingReceipt?.startsWith("project-route:")
          ? store.get(worker.routingReceipt as `project-route:${string}`)
          : null;
      return (
        receipt?.phase === "accepted" &&
        receipt.assignmentWorkId === peerHandoff.workId &&
        receipt.environmentId === worker.environmentId &&
        receipt.accepted?.threadId === peerHandoff.threadId &&
        receipt.accepted.runId === peerHandoff.anchorRunId
      );
    });
    const scopeIds = new Set(ids);
    const scopeRequests = feedback
      .filter((work) => scopeIds.has(work.id))
      .map((work) => work.request);
    if (acceptedOriginal && original) scopeRequests.push(original.request);
    if (
      ![
        peerHandoff.workId,
        peerHandoff.threadId,
        peerHandoff.anchorRunId,
        peerHandoff.latestRunId,
        peerHandoff.originalTerminalItemId,
        peerHandoff.scopeEvidence,
      ].every((value) => bounded(value, 2400)) ||
      !scopeRequests.some((request) => request.includes(peerHandoff.scopeEvidence)) ||
      !Array.isArray(peerHandoff.links) ||
      !peerHandoff.links.length ||
      peerHandoff.links.length > 16 ||
      peerHandoff.links.some(
        (link) =>
          ![link.runId, link.itemId, link.senderThreadId].every((value) => bounded(value, 400)),
      )
    )
      throw new Error(
        "Peer handoff inspection needs exact run/message/sender identities and scope from selected accepted feedback or the verified original task.",
      );
  }
  const selectedIds = new Set(ids);
  const userEvidence = input.userEvidence
    ? workerUserEvidence(input.userEvidence, feedback
      .filter((work) => selectedIds.has(work.id) &&
        store.get(`provider-input:${work.id}`)?.kind === "user")
      .map((work) => work.request))
    : "";
  const assignmentWorkId = ids[0];
  const projectSelections = new Set(
    feedback
      .filter((item) => selectedIds.has(item.id))
      .map((item) => store.get(`chat-selected-project:${item.id}`))
      .filter((id) => id !== undefined),
  );
  const selectedProject = projectSelections.values().next().value;
  if (
    projectSelections.size > 1 ||
    (selectedProject && input.projectId && input.projectId !== selectedProject)
  )
    throw new Error(
      "Use the project attached to the selected request. Prepare separate briefs for different projects.",
    );
  const projectId =
    input.projectId ??
    selectedProject ??
    requestProgress(store, ownerRequestId(store, assignmentWorkId))?.projectId;
  const catalogs = [
    { catalog: store.get("discovery"), connection: store.get("connection") },
    ...(store.get("environment-registry")?.remotes ?? []).map((entry) => ({
      catalog: store.get(`discovery:${entry.slot}` as `discovery:env-${string}`),
      connection: store.get(`connection:${entry.slot}` as `connection:env-${string}`),
    })),
  ];
  const matches = catalogs
    .filter(
      ({ connection }) =>
        input.environmentId ||
        store.get("connection")?.owner !== "tot" ||
        connection?.owner === "tot",
    )
    .flatMap(
      ({ catalog, connection }) =>
        catalog?.projects
          .filter(
            (project) =>
              project.id === projectId &&
              (!input.environmentId || connection?.environmentId === input.environmentId),
          )
          .map((project) => ({ project, connection })) ?? [],
    );
  if (matches.length > 1)
    throw new Error(
      "This brief's project exists on more than one computer. Name its environmentId.",
    );
  if (projectId && !matches.length) throw new Error("Choose an authorized project for this brief.");
  for (const id of ids) {
    const goal = requestProgress(store, ownerRequestId(store, id));
    if (goal && projectId && goal.projectId !== projectId && !input.coordination)
      throw new Error("This feedback already belongs to another project.");
  }
  if (input.targetVersion && !projectId)
    throw new Error("A release target needs an explicit project.");
  const coordination = input.coordination
    ? focusedScope(input.coordination, assignmentWorkId)
    : null;
  const project = matches[0]?.project;
  const contract = project?.workspaceRoot
    ? checkedTaskContract(
        {
          version: 1,
          workId: assignmentWorkId,
          projectId,
          workspaceRoot: project.workspaceRoot,
          goal: input.intendedBehavior,
          scope: coordination?.files ?? ["*"],
          constraints: [
            ...(input.readOnly
              ? [
                  "Read only: inspect and report. Do not modify, create or delete files, commit or push.",
                ]
              : []),
            ...(input.constraints ?? [
              "Preserve accepted user scope, repository rules, stops and action-specific authority.",
            ]),
          ].slice(0, 20),
          doneWhen: input.acceptanceCriteria,
          requiredEvidence:
            input.checksNotApplicable === undefined
              ? {
                  checks: "required",
                  ...(input.checkCommands ? { commands: input.checkCommands } : {}),
                }
              : {
                  checks: "not-applicable",
                  reason: input.checksNotApplicable,
                  ...(input.checkCommands ? { commands: input.checkCommands } : {}),
                },
          ...(input.readOnly ? { readOnly: true } : {}),
        },
        { workId: assignmentWorkId, projectId: project.id, workspaceRoot: project.workspaceRoot },
      )
    : undefined;
  const target = projectId
    ? recordTaskTarget(
        store,
        assignmentWorkId,
        projectId,
        input.targetVersion,
        feedback.filter((work) => selectedIds.has(work.id)),
      )
    : null;
  // Private reporting channels are local to this host; capabilities remain brief-specific.
  const environmentId = matches[0]?.connection?.environmentId;
  const { mcp, url: reportUrl } = workerReportingChannels(store, matches[0]?.connection);
  const reportScope = createHash("sha256")
    .update(
      JSON.stringify([
        source.run_id,
        input.intendedBehavior,
        input.context,
        input.acceptanceCriteria,
        questions,
        userEvidence,
        peerHandoff ?? null,
        contract ?? null,
      ]),
    )
    .digest("hex");
  const reporting =
    projectId && environmentId && (mcp || reportUrl)
      ? workerReportingInstructions(
          mintWorkerCapability(store, {
            workId: assignmentWorkId,
            projectId,
            environmentId,
            scope: reportScope,
          }),
          { mcp, url: reportUrl },
        )
      : nativeWorkerReporting;
  // The structured contract stays on the dispatch receipt. Workers need its
  // requirements once, not another JSON copy of the same outcome and criteria.
  const questionContent = questions.length
    ? `Questions about current behavior\n${questions.map((item: string) => `- ${item.trim()}`).join("\n")}\nReport evidence for each answer as you find it. Continue independent work while checking. In the handoff, say which answers changed.`
    : null;
  const additionalCriteria = criteria.filter((item) => item !== behavior && item !== input.context);
  const evidence = contract?.requiredEvidence;
  const checks =
    evidence?.checks === "not-applicable"
      ? `No executable checks needed. ${evidence.reason}`
      : evidence?.commands?.join("\n");
  const taskContent = [
    behavior,
    userEvidence,
    questionContent,
    input.context !== behavior && `Context\n${input.context}`,
    target && `Release target\n${target.version}`,
    additionalCriteria.length &&
      `Done when\n${additionalCriteria.map((item) => `- ${item}`).join("\n")}`,
    (input.readOnly || input.constraints?.length) && contract?.constraints.length &&
      `Constraints\n${contract.constraints.map((item) => `- ${item}`).join("\n")}`,
    checks && `Checks\n${checks}`,
    reporting,
  ]
    .filter(Boolean)
    .join("\n\n");
  const change = taskChangeCurrent(store, assignmentWorkId);
  const scopedContent = change
    ? `${taskContent}\n\nPaused-task change\nTask ${change.taskId} remains paused. Apply only this requested change: ${change.scope}. Stop after this change and hand off its exact result; do not continue the broader task or resume an old stopped worker.`
    : taskContent;
  const content = peerHandoff
    ? `${scopedContent}\n\nContinuation inspection ${createHash("sha256").update(JSON.stringify(peerHandoff)).digest("hex").slice(0, 16)}: retain accepted task ${peerHandoff.workId}, original run ${peerHandoff.anchorRunId}; peer messages inspected through ${peerHandoff.latestRunId}. No independent scope is accepted.`
    : scopedContent;
  requestWorkflow(store, assignmentWorkId);
  const message = content;
  const record = {
    scopeBasis: preparedBriefScope(
      store,
      assignmentWorkId,
      ordered ? [orderedWork(store).source?.workId ?? source.id] : ids,
    ),
    ...(contract ? { contract } : {}),
    ...(peerHandoff ? { peerHandoff } : {}),
    sourceWorkId: source.id,
    source: store.get(`work-source:${source.id}`),
    assignmentWorkId,
    projectId,
    environmentId,
    coordination,
    targetVersion: target?.version,
    content,
    reporting,
    runId: source.run_id,
    feedbackIds: ordered ? [orderedWork(store).source?.workId ?? source.id] : ids,
    message,
    fingerprint: createHash("sha256").update(message).digest("hex"),
  };
  // Keep every prepared identity: another tool call can prepare a different brief
  // while an earlier result is still awaiting native dispatch.
  store.set(
    `developer-brief:${source.id}:${createHash("sha256").update(JSON.stringify(record)).digest("hex")}`,
    record,
  );
  store.set(`developer-brief:${source.id}`, record);
  store.set(`developer-brief:ref:${preparedBriefId(record)}`, record);
  // Track the questions with the task so every later worker event carries them back to Tot.
  if (questions.length) {
    const saved = store.get(`task-questions:${assignmentWorkId}`)?.questions ?? [];
    const merged = [...saved, ...questions.map((item: string) => item.trim())]
      .filter((item, index, all) => all.indexOf(item) === index)
      .slice(-8);
    store.set(`task-questions:${assignmentWorkId}`, {
      questions: merged,
      sourceWorkId: source.id,
      recordedAt: new Date().toISOString(),
    });
  }
  // A validated brief accepts unfinished work before dispatch can fail or the turn can end.
  for (const id of ids) {
    const row = store.get(`chat-retained-request:${id}`);
    if (!row || row.retained || row.status !== "pending") continue;
    const next = {
      ...row,
      retained: true,
      retention: "task" as const,
      revision: row.revision + 1,
      reason: "Prepared assignment awaiting dispatch and result.",
    };
    store.set(`chat-retained-request:${id}`, next);
    if (focus?.workId === id)
      store.set(`chat-request-focus:${source.id}`, { ...focus, revision: next.revision });
  }
  return record;
}

export function preparedBriefScope(
  store: Store,
  assignmentWorkId: string,
  feedbackIds: readonly string[],
) {
  const taskId = ownerRequestId(store, assignmentWorkId);
  return createHash("sha256")
    .update(
      JSON.stringify([
        taskAcceptanceScope(store, taskId),
        feedbackIds.map((id) => {
          const work = store.all("work", "id=?", id)[0];
          return [
            id,
            work?.request,
            work?.run_id,
            store.get(`work-source:${id}`),
            recordedOwner(store, id),
          ];
        }),
      ]),
    )
    .digest("hex");
}

export const preparedBriefId = (brief: DeveloperBrief) =>
  createHash("sha256")
    .update(JSON.stringify([brief.sourceWorkId, brief.runId, brief.fingerprint]))
    .digest("hex");

/** A reference is scoped to the saved source and run; dispatch rechecks authority. */
export function preparedBriefForId(store: Store, id: unknown): DeveloperBrief {
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id))
    throw new Error("Choose an exact prepared briefId.");
  const brief = store.get(`developer-brief:ref:${id}`);
  if (!brief || preparedBriefId(brief) !== id)
    throw new Error("The prepared briefId is unavailable or changed.");
  return brief;
}

/** Resolve exact prepared content independently of the latest composer input.
 * Known stale/ambiguous content must never fall back to the current assignment.
 */
export function preparedBriefForMessage(store: Store, message: string): DeveloperBrief | null {
  const fingerprint = createHash("sha256").update(message).digest("hex");
  const rows = store.db
    .prepare(
      "SELECT key FROM settings WHERE key GLOB 'developer-brief:*' AND json_extract(value,'$.fingerprint')=? AND json_extract(value,'$.message')=?",
    )
    .all(fingerprint, message);
  const matches = new Map<string, DeveloperBrief>();
  for (const row of rows) {
    const brief = store.get(row.key as `developer-brief:${string}`)!;
    matches.set(JSON.stringify(brief), brief);
  }
  // Preparing the same brief again after its scope moved on (for example once its first dispatch
  // recorded a worker) saves a second copy that differs only in scopeBasis. That is one brief:
  // use the copy prepared against the current scope.
  const briefs = [...matches.values()];
  const identity = ({ scopeBasis: _scopeBasis, ...rest }: DeveloperBrief) => JSON.stringify(rest);
  if (briefs.length > 1 && briefs.every((brief) => identity(brief) === identity(briefs[0]!))) {
    const current = briefs.find(
      (brief) =>
        brief.scopeBasis === preparedBriefScope(store, brief.assignmentWorkId, brief.feedbackIds),
    );
    if (current) return current;
  }
  if (matches.size > 1)
    throw new Error(
      "Prepared content has ambiguous source or track identities. Prepare a distinct brief again.",
    );
  return matches.values().next().value ?? null;
}

export function isWorkerResult(event: unknown): event is { workId: string } {
  return (
    isRecord(event) &&
    typeof event.workId === "string" &&
    ((isRecord(event.update) &&
      (event.update.kind === "completed" || event.update.kind === "failed")) ||
      event.status === "completed" ||
      event.status === "failed")
  );
}

/** The steps Tot promised to do itself once these workers finish, by task. Progress events don't count. */
export function pendingThen(store: Pick<Store, "get">, eventBatch: unknown[]) {
  const tasks = new Set<string>();
  for (const event of eventBatch)
    if (isWorkerResult(event)) {
      const workId = event.workId;
      tasks.add(ownerRequestId(store, workId));
    }
  return [...tasks].flatMap((id) => {
    const step = requestNextStep(store, id)?.then;
    return step ? [{ taskId: id, step }] : [];
  });
}
export function thenText(store: Pick<Store, "get">, eventBatch: unknown[]) {
  const steps = pendingThen(store, eventBatch);
  return steps.length
    ? ` First: the user's request is not finished until you do this yourself after the worker succeeds: ${steps.map((item) => JSON.stringify(item.step)).join("; ")}. Do it now with your own tools (tot_run, tot_browser_open, or the exact tool call given), then report the whole outcome. Skip it only if the worker failed and the step says not to, and say so.`
    : "";
}

/** Acceptance of a coordinator turn is not execution of its promised follow-through. */
export function capturePromisedSteps(store: Pick<Store, "get">, eventBatch: unknown[]) {
  return pendingThen(store, eventBatch).flatMap(({ taskId }) => {
    const receipt = requestNextStep(store, taskId);
    return receipt ? [{ taskId, receipt: { ...receipt } }] : [];
  });
}

/** Consume only this exact successful turn's unchanged promises; failures and holds retain them. */
export function completePromisedSteps(store: Store, input: InputReceipt, status: string) {
  if (status !== "completed") return;
  for (const { taskId, receipt } of input.promisedSteps ?? []) {
    const current = requestNextStep(store, taskId);
    if (
      current?.then === receipt.then &&
      current.sourceWorkId === receipt.sourceWorkId &&
      current.recordedAt === receipt.recordedAt &&
      !continuationGate(store, taskId)
    )
      saveRequestNextStep(store, taskId, null);
  }
}
export function trackedQuestionText(store: Pick<Store, "get">, eventBatch: unknown[]) {
  const tasks = new Set<string>();
  for (const event of eventBatch)
    if (
      event &&
      typeof event === "object" &&
      typeof (event as { workId?: unknown }).workId === "string"
    ) {
      const workId = (event as { workId: string }).workId;
      tasks.add(ownerRequestId(store, workId));
    }
  const questions = [...tasks].flatMap((id) => store.get(`task-questions:${id}`)?.questions ?? []);
  return questions.length
    ? ` The user asked these questions with this task: ${questions.map((item) => JSON.stringify(item)).join("; ")}. Answer any this event answers directly, first, in plain words; say clearly where current behavior differs from what the user assumed, and keep existing, in-progress and verified behavior distinct. A progress report that answers one is not routine.`
    : "";
}
