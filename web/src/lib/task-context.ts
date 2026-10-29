import type { TaskReference } from "./api.ts";

const suffix = /\s*<tot-task-reference>([^<]{1,16000})<\/tot-task-reference>\s*$/;
// Several attached tasks travel as one list; a single task keeps the original tag.
const listSuffix = /\s*<tot-task-references>([^<]{1,64000})<\/tot-task-references>\s*$/;
/** At most this many tasks ride on one message. */
export const MAX_TASK_REFERENCES = 5;
const contextLink =
  /(?:Regarding\s+)?\[([^\]\n]+)\]\(t3-context:\/\/v1\/tot-task\/tot-task_([^\s)]+)\)/;

export function parseTaskReference(value: unknown): TaskReference | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (
    typeof item.taskId !== "string" ||
    !item.taskId ||
    item.taskId.length > 500 ||
    typeof item.title !== "string" ||
    !item.title.trim() ||
    item.title.length > 500
  )
    return null;
  const ids = (values: unknown) =>
    Array.isArray(values)
      ? values
          .filter((id): id is string => typeof id === "string" && id.length <= 500)
          .slice(0, 100)
      : [];
  return {
    taskId: item.taskId,
    title: item.title.trim(),
    projectId: typeof item.projectId === "string" ? item.projectId : null,
    project: typeof item.project === "string" ? item.project : "",
    workIds: ids(item.workIds),
    threadIds: ids(item.threadIds),
  };
}

export function taskMessage(text: string): {
  text: string;
  /** The one attached task; null when none or several are attached. */
  reference: TaskReference | null;
  references: TaskReference[];
} {
  // The Act As note rides at the very end, after any task references.
  text = text.replace(/\n*<tot-act-as>[\s\S]*?<\/tot-act-as>\s*$/, "");
  const list = listSuffix.exec(text);
  if (list?.[1]) {
    let references: TaskReference[] = [];
    try {
      const values: unknown = JSON.parse(list[1]);
      references = Array.isArray(values)
        ? values.map(parseTaskReference).filter((item): item is TaskReference => item !== null)
        : [];
    } catch {
      /* Keep invalid context visible rather than guess its targets. */
    }
    if (references.length) {
      const rest = text.slice(0, list.index).trimEnd();
      return { text: rest, reference: references.length === 1 ? references[0]! : null, references };
    }
  }
  let reference: TaskReference | null = null;
  const match = suffix.exec(text);
  if (match?.[1]) {
    try {
      reference = parseTaskReference(JSON.parse(match[1]));
    } catch {
      /* Keep invalid context visible rather than guess its target. */
    }
    if (reference) text = text.slice(0, match.index).trimEnd();
  }
  const link = contextLink.exec(text);
  if (link?.[1] && link[2]) {
    reference ??= parseTaskReference({ taskId: decodeTaskId(link[2]), title: link[1] });
    if (reference) text = text.replace(link[0], "").trim();
  }
  return { text, reference, references: reference ? [reference] : [] };
}

function decodeTaskId(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function attachTaskReference(text: string, reference: TaskReference | null) {
  return attachTaskReferences(text, reference ? [reference] : []);
}

export function attachTaskReferences(text: string, references: readonly TaskReference[]) {
  if (!references.length) return text;
  const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");
  const body = taskMessage(text).text;
  return references.length === 1
    ? `${body}\n\n<tot-task-reference>${json(references[0])}</tot-task-reference>`
    : `${body}\n\n<tot-task-references>${json(references.slice(0, MAX_TASK_REFERENCES))}</tot-task-references>`;
}

const legacyReportLead =
  /^\s*(?:\u{1F535}|\u{1F7E2}|\u{1F7E1}|\u{1F7E0}|\u{1F534})\s+(\*\*[^*\n]{1,40}\*\*)[^\n]*/u;

/** Assistant text without its result heading or the colored marker older Tot reports led with. */
export function publicTaskText(text: string) {
  return taskMessage(text)
    .text.replace(/^#{1,6}\s+(?:result|local[ -]review)\s*\n+/i, "")
    .replace(legacyReportLead, "$1");
}
