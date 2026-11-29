import { ownerRequestId, requestProgress } from "./request-owner.ts";
import { acceptedRun } from "./accepted-runs.ts";
import { createHash, createHmac } from "node:crypto";
import { conciseTaskTitle } from "./shared/task-title.ts";
import { taskTitle } from "./goal-progress.ts";
import { workById } from "./coordinator-source.ts";
import { plain, withoutProject } from "./work-labels.ts";
import type { Store } from "./store.ts";
import type { WorkerReport } from "./shared/task-records.ts";
import type { TerminalReport } from "./shared/worker-events.ts";
import type { HandoffReceipt } from "./worker-handoff.ts";

// Retain the conservative acknowledgement gate for legacy facts that were posted as excerpts.
export const FACT_VISIBLE_CHARS = 1500;
export const FACT_MAX_AGE_MS = 3 * 24 * 3600 * 1000;

// Must equal the fork's `totFactProof`; the shared vector in the tests locks the two together.
export interface FactAttachment {
  type: string;
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
}
const attachmentDigest = (attachments: FactAttachment[]) =>
  createHash("sha256")
    .update(JSON.stringify(attachments.map((a) => [a.type, a.id, a.name, a.mimeType, a.sizeBytes])))
    .digest("hex");
export function totFactProof(
  claim: {
    threadId: string;
    messageId: string;
    text: string;
    attachments?: FactAttachment[];
    role?: "assistant" | "user";
    context?: { version: 1; records: readonly unknown[] };
    visual?: unknown;
  },
  secret: string,
): string {
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "tot-fact-v1",
        claim.threadId,
        claim.messageId,
        createHash("sha256").update(claim.text).digest("hex"),
        ...(claim.attachments?.length ? [attachmentDigest(claim.attachments)] : []),
        ...(claim.role === "user" ? ["user"] : []),
        ...(claim.context
          ? [createHash("sha256").update(JSON.stringify(claim.context)).digest("hex")]
          : []),
        ...(claim.visual === undefined
          ? []
          : [["visual", createHash("sha256").update(JSON.stringify(claim.visual)).digest("hex")]]),
      ]),
    )
    .digest("base64url");
}

export const factMessageId = (reportKey: string) =>
  `tot-fact:${createHash("sha256").update(reportKey).digest("hex").slice(0, 40)}`;

const quote = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");

/** A source capture limit is distinct from presentation; never shorten the saved reply again. */
export function terminalNotes(terminal: TerminalReport): string[] {
  return terminal.truncated
    ? ["This report is incomplete. The worker thread contains the full reply."]
    : [];
}

/** The project and outcome title a task reads as in chat. */
export function taskSubject(
  store: Store,
  workId: string,
  projectId?: string,
  environmentId?: string,
) {
  const work = workById(store, workId);
  const workers = store.get(`workers:${workId}`, []);
  const worker = workers.find(
    (worker) =>
      (!projectId || worker.projectId === projectId) &&
      (!environmentId || worker.environmentId === environmentId),
  );
  projectId ??= worker?.projectId ?? work?.project_id;
  environmentId ??= worker?.environmentId;
  const goalId = ownerRequestId(store, workId);
  const catalogs = [
    { connection: store.get("connection"), catalog: store.get("discovery") },
    ...(store.get("environment-registry")?.remotes ?? []).map((entry) => ({
      connection: store.get(`connection:${entry.slot}` as `connection:env-${string}`),
      catalog: store.get(`discovery:${entry.slot}` as `discovery:env-${string}`),
    })),
  ];
  const projects = catalogs
    .filter((entry) => !environmentId || entry.connection?.environmentId === environmentId)
    .flatMap(
      (entry) => entry.catalog?.projects.filter((project) => project.id === projectId) ?? [],
    );
  const project = plain(
    (projects.length === 1 ? projects[0]?.title : undefined) ?? projectId ?? "",
  );
  const title = plain(
    store.get(`task-title:${goalId}`)?.title ??
      store.get(`task-identity:${goalId}`)?.title ??
      taskTitle(requestProgress(store, goalId), [], work?.request ?? ""),
  );
  return { project, title: withoutProject(title, project) };
}
function subject(store: Store, report: WorkerReport) {
  const { workId, environmentId, threadId, runId } = report.event;
  const worker = acceptedRun(
    store,
    workId,
    { environmentId, threadId, runId },
    { allowReportFallback: false },
  );
  const original = taskSubject(store, workId, worker?.projectId, environmentId);
  const title = reportTitle(store, workId, worker?.title, original.project);
  return { ...original, title: title ?? original.title };
}

function reportTitle(store: Store, workId: string, workerTitle?: string, project = "") {
  const named = store.get(`task-title:${ownerRequestId(store, workId)}`)?.title;
  const title = withoutProject(plain(named ?? workerTitle), project);
  return title ? conciseTaskTitle(title, 68) : undefined;
}

/**
 * The worker's own saved result as a complete visible message. It states facts the worker reported and says
 * nothing about Tot's assessment, acceptance or shipment; those follow from the coordinator.
 */
const some = (items: string[], shown: number) =>
  items.slice(0, shown).join(", ") +
  (items.length > shown ? ` and ${items.length - shown} more` : "");
/** The worker's saved handoff as short lines; its own words, bounded, never an assessment. */
function handoffLines(receipt: HandoffReceipt) {
  const { summary, changedFiles, checks, unfinished, proof } = receipt.handoff;
  return [
    "**Handoff**",
    `> ${summary.replace(/\s+/g, " ").slice(0, 400)}`,
    ...(changedFiles.length ? [`- Changed: ${some(changedFiles, 6)}`] : []),
    ...(checks.length
      ? [
          `- Checks: ${some(
            checks.map((check) => `${check.command} ${check.result}`),
            4,
          )}`,
        ]
      : []),
    ...(unfinished.length ? [`- Unfinished: ${some(unfinished, 3)}`] : []),
    ...(proof.length ? [`- Proof shown: ${proof.length}`] : []),
  ].join("\n");
}
export function workerFactText(store: Store, report: WorkerReport): string {
  const receipt = report.handoffReceiptId
    ? store.get<HandoffReceipt>(`worker-handoff:${report.handoffReceiptId}`)
    : null;
  const text = workerFactBody(store, report);
  if (!receipt) return text;
  const note = text.lastIndexOf("\n\n_");
  return `${text.slice(0, note)}\n\n${handoffLines(receipt)}${text.slice(note)}`;
}
function workerFactBody(store: Store, report: WorkerReport): string {
  const { project, title } = subject(store, report);
  const failed = report.event.update.kind === "failed";
  const model = acceptedRun(store, report.event.workId, report.event)?.modelSelection?.model;
  const author = model && /(?:^|-)sol(?:$|-)/i.test(model) ? "Sol's update" : "Worker update";
  const head = `**${author}** · ${failed ? "Run failed" : "Run completed"}${
    project || title ? ` · ${[project, title].filter(Boolean).join(": ")}` : ""
  }`;
  const terminal = report.terminal;
  const text = terminal?.text.trimEnd() ?? "";
  if (!terminal || !text.trim()) {
    const scan = report.terminalScan;
    const outcome = failed ? "failed" : "completed";
    return `${head}\n\n${
      scan?.complete
        ? `The run ${outcome}. Its final report was not found in the latest ${scan.scanned} messages of the worker thread. The thread holds it if it exists.`
        : `The run ${outcome} and left no final report text.`
    }\n\n_Reported by the worker._`;
  }
  const note = ["Reported by the worker.", ...terminalNotes(terminal)];
  return `${head}\n\n${quote(text)}\n\n_${note.join(" ")}_`;
}

/** A visible worker result message and the exact thread run that produced it, newest first. */
export interface WorkerResultLink {
  messageId: string;
  environmentId: string;
  threadId: string;
  runId: string;
  title?: string;
}
export type ProjectWorkerResult = WorkerResultLink & {
  title: string;
  status: "completed" | "failed" | "cancelled" | "interrupted";
  text: string | null;
};

export function projectWorkerResultText(result: ProjectWorkerResult) {
  const completed = result.status === "completed";
  const text = result.text?.trim() || (completed
    ? "The worker finished without a written result."
    : `The worker run was ${result.status}.`);
  return `**Worker update** · Run ${completed ? "completed" : "failed"} · ${result.title}\n\n${quote(text)}\n\n_Reported by the worker._`;
}

export function workerResultLinks(store: Store, limit = 100): WorkerResultLink[] {
  return (
    store.db
      .prepare(
        `SELECT json_extract(value,'$.fact.messageId') AS messageId,
          json_extract(value,'$.event.environmentId') AS environmentId,
          json_extract(value,'$.event.threadId') AS threadId,
          json_extract(value,'$.event.runId') AS runId,
          json_extract(value,'$.event.workId') AS workId, NULL AS title, rowid AS stamp
        FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.fact.phase')='visible'
        UNION ALL
        SELECT json_extract(value,'$.messageId'), json_extract(value,'$.environmentId'),
          json_extract(value,'$.threadId'), json_extract(value,'$.runId'), NULL,
          json_extract(value,'$.title'), rowid
        FROM settings WHERE key GLOB 'project-worker-result:tot-fact:*'
        ORDER BY stamp DESC LIMIT ?`,
      )
      .all(limit) as Array<Partial<WorkerResultLink> & { workId?: string }>
  ).flatMap(({ messageId, environmentId, threadId, runId, workId, title: savedTitle }) => {
    if (!messageId || !environmentId || !threadId || !runId) return [];
    const ref = { environmentId, threadId, runId };
    const worker = workId ? acceptedRun(store, workId, ref, { allowReportFallback: false }) : null;
    const title = workId
      ? reportTitle(store, workId, worker?.title, worker?.projectTitle)
      : savedTitle;
    return [{ messageId, ...ref, ...(title ? { title } : {}) }];
  });
}
