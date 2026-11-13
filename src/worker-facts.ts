import { acceptedRun } from "./accepted-runs.ts";
import { createHash, createHmac } from "node:crypto";
import { taskTitle } from "./goal-progress.ts";
import { workById } from "./coordinator-source.ts";
import { plain, withoutProject } from "./work-labels.ts";
import type { Store } from "./store.ts";
import type { WorkerReport } from "./shared/task-records.ts";
import type { TerminalReport } from "./shared/worker-events.ts";
import type { HandoffReceipt } from "./worker-handoff.ts";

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

/** What was cut, saying plainly whether the loss is in the visible copy, the saved copy, or both. */
export function terminalNotes(terminal: TerminalReport, shown: number): string[] {
  const notes: string[] = [];
  if (shown < terminal.length)
    notes.push(`Showing the first ${shown} of ${terminal.length} saved characters.`);
  if (terminal.truncated)
    notes.push(
      `The saved copy stops at ${terminal.length} characters. The worker thread holds the rest.`,
    );
  return notes;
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
  const goalId = store.get(`work-goal:${workId}`) ?? workId;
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
      taskTitle(store.get(`goal:${goalId}`), [], work?.request ?? ""),
  );
  return { project, title: withoutProject(title, project) };
}
function subject(store: Store, report: WorkerReport) {
  const { workId, environmentId, threadId, runId } = report.event;
  const worker = store
    .get(`workers:${workId}`, [])
    .find((w) => w.environmentId === environmentId && w.threadId === threadId && w.runId === runId);
  return taskSubject(store, workId, worker?.projectId, environmentId);
}

/**
 * The worker's own result as a short visible message. It states facts the worker reported and says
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
  const shown =
    text.length > FACT_VISIBLE_CHARS ? text.slice(0, FACT_VISIBLE_CHARS).trimEnd() : text;
  const note = ["Reported by the worker.", ...terminalNotes(terminal, shown.length)];
  return `${head}\n\n${quote(shown)}\n\n_${note.join(" ")}_`;
}
