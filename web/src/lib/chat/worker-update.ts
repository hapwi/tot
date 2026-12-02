import { conciseTaskTitle } from "../../../../src/shared/task-title.ts";
import { plainSummary } from "../outcomes.ts";

export type WorkerUpdate = {
  title: string;
  failed: boolean;
  blocked?: true;
  /** The run ended on a one-line statement of intent ("I'll trace…") without reporting a result. */
  unreported: boolean;
  summary: string | null;
  result: string;
  body: string;
};

/** An explicit outcome heading from the worker, independent of the provider run ending. */
export function reportsBlocked(text: string) {
  return /^(?:\*\*)?Blocked(?:\*\*)?(?:[.:\s]*$|[.:—]| before\b| on\b| by\b)/i.test(text.trimStart().split("\n", 1)[0] ?? "");
}

function outcomeSummary(text: string) {
  const withoutCommit = text.replace(
    /\s+(?:the (?:fix|change|work) (?:is|was) )?committed locally\b[\s\S]*$/i,
    "",
  );
  const summary = plainSummary(withoutCommit);
  if (!summary) return null;
  const details =
    /(?:[,;]?\s+(?:in|at|on)\s+)?(?<!\S)(?:\/[^\s,;]+|[A-Za-z]:\\[^\s,;]+)|(?:[,;]?\s+)?\b(?:checkout|worktree|branch)\s*[:=]\s*\S+|(?:[,;]?\s+)?\bbase(?: HEAD)?\s*[:=]?\s+[a-f0-9]{7,40}\b|\s+on\s+(?:feat|fix|chore|docs|refactor|test)\/\S+/i.exec(
      summary,
    );
  return (
    (details ? summary.slice(0, details.index) : summary).replace(/[\s,;:]+$/, "").trim() || null
  );
}

/** Worker threads are titled "Project: task"; the card shows the two parts at different weights. */
export function splitWorkerTitle(title: string): { project: string | null; task: string } {
  const match = /^([^:\n]{1,32}): (\S[^\n]*)$/.exec(title.trim());
  return match
    ? { project: match[1]!.trim(), task: conciseTask(match[2]!, match[1]!.trim()) }
    : { project: null, task: conciseTask(title, null) };
}

/** A request used as a title reads as a task: no "In <project>," lead-in, one sentence, capitalized. */
function conciseTask(text: string, project: string | null) {
  const title = conciseTaskTitle(text, 200);
  const lead =
    project && new RegExp(`^${project.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[,:]\\s+`, "i");
  return lead ? title.replace(lead, "") || title : title;
}

/** Collapse generated proof packaging without dropping files, captions or linked PRs. */
export function workerFiles(
  messageId: string,
  text: string,
  files: readonly { name: string; sizeBytes: number }[],
): string | null {
  if (
    !/^tot-proof:[a-f0-9]{40}$/.test(messageId) ||
    !/^\*\*Proof\*\* · [^\n]+\n/.test(text) ||
    !files.length
  )
    return null;
  const listing = new Set(
    files.map((file) => `- ${file.name} (${Math.max(1, Math.round(file.sizeBytes / 1024))} KB)`),
  );
  return text
    .split("\n")
    .slice(1)
    .filter((line) => !listing.has(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Only Tot's signed, server-created fact messages receive compact report presentation. */
export function workerUpdate(messageId: string, text: string): WorkerUpdate | null {
  if (!/^tot-fact:[a-f0-9]{40}$/.test(messageId)) return null;
  const match =
    /^\*\*(?:Sol's update|Worker update)\*\* · Run (completed|failed)(?: · ([^\n]+))?\n\n([\s\S]*)$/.exec(
      text,
    );
  if (!match) return null;
  const failed = match[1] === "failed";
  const subject = match[2]?.trim();
  // Older signed facts contain an excerpt footer. Keep its limitation without internal counts.
  const footer = /_Reported by the worker\.\s*([^\n]*?)_\s*$/;
  const savedNotes = footer.exec(match[3]!)?.[1]?.trim();
  const notes =
    savedNotes &&
    /Showing the first \d+ of \d+ saved characters\.|The saved copy stops at \d+ characters\./.test(
      savedNotes,
    )
      ? "This saved report is incomplete. The worker thread contains the full reply."
      : savedNotes;
  const body = match[3]!.replace(footer, notes ? `_${notes}_` : "").trim();
  // The typed handoff is coordination evidence, not the result the user asked for. Prefer the
  // final answer and retain its links and limitations; exact handoffs stay in the worker record.
  const handoff = body.lastIndexOf("\n\n**Handoff**\n");
  // A report that is only a handoff keeps its text, without the section heading as its first word.
  const result = (handoff < 0 ? body : body.slice(0, handoff))
    .replace(/^>[ \t]?/gm, "")
    .replace(/^\s*\*\*Handoff\*\*\n/, "")
    .trim();
  const visible = handoff >= 0 && notes ? `${result}\n\n_${notes}_` : result;
  const unreported =
    !failed &&
    result.length < 200 &&
    !result.includes("\n") &&
    /^(?:I['’]ll|I will|I['’]m going to|I am going to|Let me|Going to|Now I['’]ll|First,? I['’]ll)\b/i.test(
      result,
    );
  return {
    title: subject || (failed ? "Worker problem" : "Worker result"),
    failed,
    ...(reportsBlocked(result) ? { blocked: true as const } : {}),
    unreported,
    summary: outcomeSummary(result),
    result: visible,
    body,
  };
}

/** Short replies and inline result cards already read in place. Keep long handoffs on demand. */
export function workerResultPreview(update: WorkerUpdate): string | null {
  if (!update.failed && !update.blocked && !update.unreported && !/^\s*```tot-result\b/m.test(update.result)) {
    const appendix = /\n\s*\n(?=(?:\*\*)?(?:commit|snapshot|checkout|worktree|checks|verification|branch)(?:\*\*)?\s*:)/i.exec(update.result);
    if (appendix && appendix.index <= 220) return update.result.slice(0, appendix.index);
  }
  if (update.unreported || update.result.length <= 320 || /^\s*```tot-result\b/m.test(update.result))
    return null;
  const firstParagraph = update.result.split(/\n\s*\n/, 1)[0]!.trim();
  if (update.summary && plainSummary(firstParagraph, Infinity) === update.summary) {
    return firstParagraph;
  }
  return update.summary ?? "The worker left a detailed report.";
}

export type TaskReport = {
  state: "done" | "ready-to-test" | "needs-input" | "blocked" | "failed" | "shipped";
  status: string;
  request: string;
  body: string;
  shipment: string | null;
};

/** Parse the generated report layout without changing ordinary replies or quoted examples. */
export function parseTaskReport(text: string): TaskReport | null {
  const match =
    /^\s*\*\*(Done|Ready for your review|Review ready|Needs your input|Blocked|Failed)\*\*\s*\n> Request: ([^\n]+)\n([\s\S]*)$/.exec(
      text,
    );
  if (!match) return null;
  const states = {
    Done: "done",
    "Ready for your review": "ready-to-test",
    "Review ready": "ready-to-test",
    "Needs your input": "needs-input",
    Blocked: "blocked",
    Failed: "failed",
  } as const;
  const state = states[match[1] as keyof typeof states];
  const shipped = /^- Shipped(?: in ([^\n]+))?$/m.exec(match[3]!);
  const status = shipped
    ? `Shipped${shipped[1] ? ` in ${shipped[1]}` : ""}`
    : state === "ready-to-test"
      ? "Ready for review"
      : match[1]!;
  return {
    state: shipped ? "shipped" : state,
    status,
    request: match[2]!.trim(),
    body: match[3]!.replace(/^- (?:Not shipped|Shipped(?: in [^\n]+)?)\s*$/gm, "").trim(),
    shipment: /^- Not shipped\s*$/m.test(match[3]!) ? "Not shipped" : null,
  };
}

export const taskReport = (text: string) => parseTaskReport(text) !== null;
