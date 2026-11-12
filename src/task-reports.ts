import { createHash } from "node:crypto";
import { assertTaskEvidence } from "./task-evidence.ts";
import { taskTitle } from "./goal-progress.ts";
import { workById } from "./coordinator-source.ts";
import { plain, brief, withoutProject } from "./work-labels.ts";
import type { Store } from "./store.ts";
import type { WorkRow } from "./shared/records.ts";
import type { WorkerRecord, GoalRecord } from "./shared/settings.ts";
import type { WorkerReport } from "./shared/task-records.ts";
import type { TerminalReport } from "./shared/worker-events.ts";
import { FACT_VISIBLE_CHARS, terminalNotes, taskSubject } from "./worker-facts.ts";
import { acceptedRun } from "./accepted-runs.ts";
import { handoffState } from "./worker-handoff.ts";
import type { TotToolArguments } from "./shared/tool-contracts.ts";
import { isRecord } from "./shared/json.ts";
type ReportInput = TotToolArguments["tot_task_update"];
type ReportContext = NonNullable<WorkerReport["context"]>;

const clean = (value: unknown) =>
  String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
const excerpt = (value: unknown) => clean(value).slice(0, 240);

function reportContext(
  store: Store,
  work: WorkRow,
  worker: WorkerRecord,
  goal: GoalRecord | null,
): ReportContext {
  const source = store.get(`work-source:${work.id}`);
  const subject = taskSubject(store, work.id, worker.projectId, worker.environmentId);
  const ordered = store.get("ordered-work")?.items ?? [];
  const position = ordered.findIndex((item) => item.workId === work.id);
  const shipment = store
    .get("release-events", [])
    .find((release) => release.workId === work.id && release.status === "shipped");
  return {
    workId: work.id,
    projectId: worker.projectId,
    project: subject.project,
    title: clean(
      store.get(`task-title:${goal?.workId ?? work.id}`)?.title ??
        store.get(`task-identity:${goal?.workId ?? work.id}`)?.title ??
        taskTitle(goal, [], work.request),
    ),
    request: excerpt(work.request),
    messageId: source?.messageId ?? work.message_id ?? work.id,
    source,
    worker: { environmentId: worker.environmentId, threadId: worker.threadId, runId: worker.runId },
    done: (goal?.done ?? []).slice(-2).map((item) => excerpt(item.text)),
    next: (goal?.next ?? []).slice(0, 2).map(excerpt),
    parts: (goal?.parts ?? [])
      .filter((part: { state: string }) => part.state !== "done")
      .slice(0, 4)
      .map((part) => ({ label: excerpt(part.label), state: part.state })),
    ordered:
      position < 0
        ? []
        : ordered
            .slice(position + 1)
            .filter((item: { gate: string }) => item.gate !== "cancelled")
            .slice(0, 2)
            .map((item) => ({ title: excerpt(item.title), gate: item.gate })),
    shipment: shipment ? { version: shipment.version, commit: shipment.commit } : null,
  };
}

// Visible wording only. The inline task context names the task and its live state, so the lead-in
// carries just the kind of update. Exact ids and provenance stay in report.context.
const LABELS = {
  completed: "**Done**",
  "local-review": "**Ready for your review**",
  "needs-input": "**Needs your input**",
  blocked: "**Blocked**",
  failed: "**Failed**",
  running: "**In progress**",
};
const PART_STATES: Record<string, string> = {
  planned: "planned",
  accepted: "starting",
  preparing: "starting",
  running: "in progress",
  blocked: "blocked",
  "local-review": "ready for review",
};
const GATES: Record<string, string> = {
  continue: "next",
  check: "asks first",
  stopped: "stopped",
  deferred: "on hold",
};
const VISIBLE_TERMINAL_CHARS = 8000;
function terminalLines(terminal: TerminalReport) {
  const text = terminal.text.trimEnd(),
    shown = text.slice(0, VISIBLE_TERMINAL_CHARS).trimEnd();
  const notes = terminalNotes(terminal, shown.length);
  return [
    "**Worker's final report**",
    ...shown.split(/\r?\n/).map((line) => (line ? `> ${line}` : ">")),
    ...(notes.length ? ["", `_${notes.join(" ")}_`] : []),
  ];
}
// Once the worker's own report is visible in the chat, this text carries only the assessment.
function contextText(context: ReportContext, input: ReportInput, terminal?: TerminalReport) {
  const project = plain(context.project),
    title = withoutProject(plain(context.title), project);
  const label =
    input.kind === "review" && input.status !== "needs-input"
      ? "**Review ready**"
      : LABELS[input.status];
  const lines = [label];
  const description = context.requestDescription || title;
  if (description) lines.push(`> Request: ${description}`);
  lines.push("", input.summary.trim());
  if (terminal?.text.trim()) lines.push("", ...terminalLines(terminal));
  const facts = reportFacts(context, input.status);
  if (facts.length) lines.push("", ...facts);
  return lines.join("\n");
}

function reportFacts(context: ReportContext, status?: string) {
  const facts = [];
  const open = [
    ...context.next.map((item) => brief(item)),
    ...context.parts.map(
      (part) => `${brief(part.label, 80)} (${PART_STATES[part.state] ?? part.state})`,
    ),
  ];
  if (open.length) facts.push(`- Still open: ${open.join("; ")}`);
  if (context.ordered.length)
    facts.push(
      `- Up next: ${context.ordered.map((item) => `${brief(item.title, 60)}${GATES[item.gate] && item.gate !== "continue" ? ` (${GATES[item.gate]})` : ""}`).join("; ")}`,
    );
  if (context.shipment)
    facts.push(`- Shipped${context.shipment.version ? ` in ${context.shipment.version}` : ""}`);
  else if (status === "completed" || status === "local-review")
    facts.push("- Not shipped");
  return facts;
}

/** Keep delivery facts when the private relay removes the report's internal packaging. */
export function taskReportNarrative(report: WorkerReport) {
  return [report.summary?.trim(), ...(report.context ? reportFacts(report.context, report.status) : [])]
    .filter(Boolean).join("\n\n");
}

export function prepareTaskReport(store: Store, control: WorkRow, input: ReportInput) {
  const proof = store.get(`worker-control:${control.id}`);
  const reportKey = proof?.reportKey;
  const report = reportKey?.startsWith("worker-report:")
    ? store.get(reportKey as `worker-report:${string}`)
    : null;
  if (
    !proof ||
    !reportKey ||
    !report ||
    report.event.workId !== proof.workId ||
    report.event.threadId !== proof.threadId ||
    report.event.runId !== proof.runId
  )
    throw new Error("Choose the exact pending worker report.");
  if (
    store.get(`stop:${proof.workId}`) ||
    store.get(`stopped-run:${proof.runId}`) ||
    !acceptedRun(store, proof.workId, {
      environmentId: report.event.environmentId,
      threadId: proof.threadId,
      runId: proof.runId,
    })
  )
    throw new Error("This report no longer belongs to the exact accepted worker.");
  if (report.phase === "delivered") return { delivered: true, messageId: report.messageId };
  if (report.phase === "dismissed" && report.acknowledgement) return { silent: true };
  if (input.kind === "no-change") {
    if (acknowledgeVisibleResult(store, reportKey as `worker-report:${string}`))
      return { silent: true };
    if (report.event.update.kind !== "progress")
      throw new Error("A result or question must remain pending until visibly reported.");
    store.set(reportKey, { ...report, phase: "dismissed" });
    return { silent: true };
  }
  if (["completed", "local-review"].includes(report.text ? report.status! : input.status))
    assertTaskEvidence(store, proof.workId, [{ threadId: proof.threadId, runId: proof.runId }]);
  if (!report.text) {
    if (
      !["review", "input", "result", "progress"].includes(input.kind) ||
      !clean(input.summary) ||
      input.summary.length > 3000 ||
      (input.requestDescription !== undefined &&
        (typeof input.requestDescription !== "string" ||
          !clean(input.requestDescription) ||
          input.requestDescription.length > 1000)) ||
      !["needs-input", "completed", "blocked", "failed", "local-review", "running"].includes(
        input.status,
      )
    )
      throw new Error(
        "Give a concise review, input, result or progress update with its actual status and summary.",
      );
    if (
      input.status === "completed" &&
      store.get(`provider-outcome:${proof.workId}`)?.status !== "completed"
    )
      throw new Error("Assess the exact accepted result before reporting completion.");
    if (
      input.kind === "input" &&
      !["question", "worker-needs-input"].includes(report.event.update.kind)
    )
      throw new Error("Input updates need an actual pending worker question.");
    const work = workById(store, proof.workId);
    const worker = acceptedRun(store, work.id, {
      environmentId: report.event.environmentId,
      threadId: proof.threadId,
      runId: proof.runId,
    });
    if (!worker) throw new Error("The exact accepted worker is no longer available.");
    const goal = store.get(`goal:${store.get(`work-goal:${work.id}`) ?? work.id}`);
    report.context = reportContext(store, work, worker, goal);
    report.summary = input.summary.trim();
    if (input.requestDescription)
      report.context.requestDescription = plain(clean(input.requestDescription));
    report.text = contextText(
      report.context,
      input,
      report.fact?.phase === "visible" ? undefined : report.terminal,
    );
    report.kind = input.kind;
    report.status = input.status;
  }
  const source = store.get(`work-source:${control.id}`);
  if (!source?.sessionId || !control.run_id)
    throw new Error("The report needs its exact coordinator session and run.");
  store.set(reportKey, {
    ...report,
    phase: "prepared",
    source: { sessionId: source.sessionId, runId: control.run_id },
    preparedAt: new Date().toISOString(),
  });
  return {
    text: report.text,
    guidance:
      "Output this complete text once in a visible reply. Delivery is acknowledged only after that reply is saved.",
  };
}

/**
 * The conversation has been told about this result: its queued notification was accepted. Like a
 * finished run in Upcomputer's task wakes, a result is told once; Tot is not woken again for it,
 * whatever it says. This is independent of `phase`, which tracks Tot's own written report.
 */
export function markReportTold(store: Store, key: `worker-report:${string}`, inputId: string) {
  const report = store.get(key);
  if (!report || report.toldAt) return false;
  store.set(key, { ...report, toldAt: new Date().toISOString(), toldInputId: inputId });
  return true;
}

/** A native receipt can settle transport only after this exact visible result was assessed. */
export function acknowledgeVisibleResult(store: Store, key: `worker-report:${string}`) {
  // Tot's compact worker card is evidence, not its conversational completion reply.
  // Keep the report pending for the private coordinator to assess and deliver once.
  if (store.get("connection")?.owner === "tot") return false;
  const report = store.get(key);
  if (!report || ["delivered", "dismissed"].includes(report.phase)) return false;
  const { event, terminal, fact } = report;
  if (
    event.update.kind !== "completed" ||
    report.text ||
    fact?.phase !== "visible" ||
    !fact.messageId ||
    !terminal?.text.trim() ||
    terminal.truncated ||
    terminal.length > FACT_VISIBLE_CHARS ||
    terminal.environmentId !== event.environmentId ||
    terminal.threadId !== event.threadId ||
    terminal.runId !== event.runId ||
    terminal.status !== "completed" ||
    store.get("connection")?.environmentId !== event.environmentId ||
    store.get(`stop:${event.workId}`) ||
    store.get(`stopped-run:${event.runId}`) ||
    !store
      .get(`workers:${event.workId}`, [])
      .some(
        (worker) =>
          worker.environmentId === event.environmentId && worker.threadId === event.threadId,
      ) ||
    !acceptedRun(store, event.workId, event)
  )
    return false;
  const outcome = store.get(`provider-outcome:${event.workId}`);
  if (outcome?.status !== "completed" || outcome.runtimeAssessment !== 2) return false;
  const exact = outcome.results?.some(
    (result) =>
      result.threadId === event.threadId &&
      result.runId === event.runId &&
      result.itemId === terminal.itemId &&
      result.textHash === terminal.textHash &&
      result.status === "completed",
  );
  const workers = store.get(`workers:${event.workId}`, []);
  const basis = createHash("sha256")
    .update(
      JSON.stringify(
        workers.map((worker) => [worker.environmentId, worker.threadId, worker.runId]),
      ),
    )
    .digest("hex");
  const current =
    outcome.workersBasis === basis &&
    workers.some(
      (worker) =>
        worker.environmentId === event.environmentId &&
        worker.threadId === event.threadId &&
        worker.runId === event.runId &&
        worker.status === "completed",
    ) &&
    Date.parse(outcome.assessedAt ?? "") >= Date.parse(terminal.capturedAt);
  if (!exact && !current) return false;
  store.set(key, {
    ...report,
    phase: "dismissed",
    acknowledgement: {
      kind: "visible-assessed-result",
      messageId: fact.messageId,
      acknowledgedAt: new Date().toISOString(),
    },
  });
  const wake = store.get<unknown>(report.key);
  if (isRecord(wake)) store.set(report.key, { ...wake, phase: "delivered" });
  return true;
}

/**
 * A typed handoff is the worker's own description of its result. Once the coordinator has taken it
 * and the same run's terminal result is visible, the worker is told "delivered", so Tot must not
 * keep re-waking the coordinator for it until the retry ceiling blocks the task.
 */
export function acknowledgeCoveredHandoff(store: Store, key: `worker-report:${string}`) {
  const report = store.get(key);
  if (!report || ["delivered", "dismissed"].includes(report.phase)) return false;
  const { event } = report;
  if (event.update.kind !== "worker-handoff" || !event.update.receiptId) return false;
  const receipt = store.get(`worker-handoff:${event.update.receiptId}`);
  if (
    !receipt ||
    receipt.threadId !== event.threadId ||
    receipt.runId !== event.runId ||
    handoffState(store, receipt) !== "delivered"
  )
    return false;
  store.set(key, {
    ...report,
    phase: "dismissed",
    acknowledgement: { kind: "visible-terminal-result", acknowledgedAt: new Date().toISOString() },
  });
  const wake = store.get<unknown>(report.key);
  if (isRecord(wake)) store.set(report.key, { ...wake, phase: "delivered" });
  return true;
}

/**
 * A completed result from an earlier run of the same worker thread is covered once a later run's
 * result was assessed against exact evidence and shown to the user. Questions, failures and
 * handoffs are never covered here, and nothing is covered without that later visible result.
 */
export function acknowledgeSupersededResult(store: Store, key: `worker-report:${string}`) {
  const report = store.get(key);
  if (
    !report ||
    ["delivered", "dismissed"].includes(report.phase) ||
    report.text ||
    report.event.update.kind !== "completed" ||
    store.get(`stop:${report.event.workId}`)
  )
    return false;
  const { event } = report;
  const earlier = Date.parse(report.terminal?.capturedAt ?? report.observedAt ?? "");
  const outcome = store.get(`provider-outcome:${event.workId}`);
  if (
    Number.isNaN(earlier) ||
    outcome?.status !== "completed" ||
    outcome.runtimeAssessment !== 2 ||
    !(Date.parse(outcome.assessedAt ?? "") >= earlier)
  )
    return false;
  for (const row of store.db
    .prepare(
      "SELECT key FROM settings WHERE key GLOB 'worker-report:*' AND key<>? AND json_extract(value,'$.phase') IN ('dismissed','delivered') AND json_extract(value,'$.event.workId')=? AND json_extract(value,'$.event.environmentId')=? AND json_extract(value,'$.event.threadId')=? AND json_extract(value,'$.event.runId')<>? AND json_extract(value,'$.event.update.kind')='completed'",
    )
    .all(key, event.workId, event.environmentId, event.threadId, event.runId)) {
    const later = store.get(row.key as `worker-report:${string}`);
    const terminal = later?.terminal;
    if (
      !later ||
      !terminal ||
      terminal.status !== "completed" ||
      !(Date.parse(terminal.capturedAt) > earlier) ||
      !(
        later.acknowledgement?.kind === "visible-assessed-result" ||
        (later.phase === "delivered" && later.messageId)
      ) ||
      !outcome.results?.some(
        (result) =>
          result.threadId === event.threadId &&
          result.runId === later.event.runId &&
          result.itemId === terminal.itemId &&
          result.textHash === terminal.textHash &&
          result.status === "completed",
      ) ||
      !acceptedRun(store, event.workId, {
        environmentId: event.environmentId,
        threadId: event.threadId,
        runId: later.event.runId,
      })
    )
      continue;
    store.set(key, {
      ...report,
      phase: "dismissed",
      acknowledgement: {
        kind: "superseded-visible-result",
        reportKey: row.key as string,
        acknowledgedAt: new Date().toISOString(),
      },
    });
    const wake = store.get<unknown>(report.key);
    if (isRecord(wake)) store.set(report.key, { ...wake, phase: "delivered" });
    return true;
  }
  return false;
}

/**
 * Routine progress asks nothing of the coordinator. Once the coordinator turn that received it has
 * completed, the exact event is settled so it is not delivered again, even when the model stayed
 * silent as instructed. Results, questions and handoffs are never settled here.
 */
export function acknowledgeSeenProgress(store: Store, key: `worker-report:${string}`) {
  const report = store.get(key);
  if (
    !report ||
    ["delivered", "dismissed"].includes(report.phase) ||
    report.text ||
    report.event.update.kind !== "progress"
  )
    return false;
  store.set(key, {
    ...report,
    phase: "dismissed",
    acknowledgement: {
      kind: "coordinator-turn-completed",
      acknowledgedAt: new Date().toISOString(),
    },
  });
  const wake = store.get<unknown>(report.key);
  if (isRecord(wake)) store.set(report.key, { ...wake, phase: "delivered" });
  return true;
}

/**
 * Tot answered a finished run in chat without the task_update packaging. That visible answer is the
 * delivery: settle the exact report and its wake so the background coordinator is not woken again
 * for the same result. The task's assessed outcome is untouched; until Tot records one, the task
 * waits for the user's review rather than looking like it is still being checked.
 */
export function acknowledgeAnsweredResult(
  store: Store,
  key: `worker-report:${string}`,
  summary: string,
) {
  const report = store.get(key);
  if (
    !report ||
    ["delivered", "dismissed"].includes(report.phase) ||
    !["completed", "failed"].includes(report.event.update.kind)
  )
    return false;
  store.set(key, {
    ...report,
    phase: "dismissed",
    ...(summary && !report.summary ? { summary } : {}),
    acknowledgement: { kind: "answered-result", acknowledgedAt: new Date().toISOString() },
  });
  const wake = typeof report.key === "string" ? store.get<unknown>(report.key) : null;
  if (isRecord(wake)) store.set(report.key, { ...wake, phase: "delivered" });
  return true;
}

const reconciled = new WeakMap<Store, number>();

export function reconcileTaskReports(store: Store) {
  if (store.taskReadRevision !== undefined && reconciled.get(store) === store.taskReadRevision) return;
  for (const row of store.db
    .prepare(
      "SELECT key FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.phase') NOT IN ('delivered','dismissed') AND json_extract(value,'$.fact.phase')='visible'",
    )
    .all())
    acknowledgeVisibleResult(store, row.key as `worker-report:${string}`);
  const prepared = store.db
    .prepare(
      "SELECT DISTINCT json_extract(value,'$.source.runId') AS runId, json_extract(value,'$.source.sessionId') AS sessionId FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.phase')='prepared' AND json_extract(value,'$.source.runId') IS NOT NULL AND json_extract(value,'$.source.sessionId') IS NOT NULL",
    )
    .all();
  if (!prepared.length) {
    if (store.taskReadRevision !== undefined) reconciled.set(store, store.taskReadRevision);
    return;
  }
  // Reconcile only runs that actually owe a report, in one pass over the message sources: a join
  // per prepared run rescanned every message for each of them on every poll.
  const owed = new Set(prepared.map((source) => `${source.runId}\u0000${source.sessionId}`));
  const finished = store.db
    .prepare(
      "SELECT messages.id AS id, json_extract(settings.value,'$.runId') AS runId, json_extract(settings.value,'$.sessionId') AS sessionId FROM messages JOIN settings ON settings.key='message-source:' || messages.id WHERE messages.role='assistant' AND json_extract(settings.value,'$.streaming')=0",
    )
    .all();
  for (const row of finished)
    if (typeof row.id === "string" && owed.has(`${row.runId}\u0000${row.sessionId}`))
      acknowledgeTaskReports(store, row.id);
  if (store.taskReadRevision !== undefined) reconciled.set(store, store.taskReadRevision);
}

export function acknowledgeTaskReports(store: Store, messageId: string) {
  const message = store.all("messages", "id=?", messageId)[0],
    source = store.get(`message-source:${messageId}`);
  if (
    message?.role !== "assistant" ||
    !source ||
    source.streaming !== false ||
    !message.text.trim()
  )
    return;
  for (const row of store.db
    .prepare(
      "SELECT key,value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.phase')='prepared'",
    )
    .all()) {
    if (typeof row.key !== "string" || !row.key.startsWith("worker-report:")) continue;
    const report = store.get(row.key as `worker-report:${string}`);
    if (!report?.text) continue;
    if (
      !report.source ||
      report.source.sessionId !== source.sessionId ||
      report.source.runId !== source.runId ||
      !message.text.includes(report.text)
    )
      continue;
    if (report.context) {
      store.set(`message-report:${messageId}`, {
        reportKey: row.key,
        ...report.context,
        kind: report.kind,
        status: report.status,
        ...(report.terminal
          ? {
              terminal: {
                itemId: report.terminal.itemId,
                textHash: report.terminal.textHash,
                length: report.terminal.length,
                truncated: report.terminal.truncated,
              },
            }
          : {}),
      });
      store.set(`message-reply:${messageId}`, report.context.messageId);
    }
    store.set(row.key, {
      ...report,
      phase: "delivered",
      messageId,
      deliveredAt: new Date().toISOString(),
    });
    const wake = store.get<unknown>(report.key);
    if (isRecord(wake)) store.set(report.key, { ...wake, phase: "delivered" });
  }
}
