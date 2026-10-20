// Human wording for project work in chat. Exact ids and provenance stay in the records.
export const plain = (value: unknown) =>
  String(value ?? "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

export function brief(value: unknown, max = 110) {
  const text = plain(value),
    sentence = text.split(/(?<=[.!?])\s/)[0];
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max),
    space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}

// Exact identities belong in records, not in a sentence the user reads.
const RAW_IDS =
  /\b(?:t3-thread|t3-context):\/\/\S+|\b(?:mcp|run|turn-item|release|tot-event|tot-chat|worker|native-item|provider|msg)[:_][\w%.:\-/]*[\w%/]|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{16,}\b/gi;
export const humanText = (value: string) =>
  plain(String(value ?? "").replace(/\[[^\]]*\]\((?:t3-thread|t3-context):\/\/[^)]*\)/g, " "))
    .replace(RAW_IDS, " ")
    .replace(/\s*\([^()]*\s\)|\(\s*\)/g, "")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/** "Tot: Fix login" under project "Tot" reads as "Fix login". */
export const withoutProject = (title: string, project: string) =>
  project &&
  title.toLowerCase().startsWith(project.toLowerCase()) &&
  /^\s*[:·-]\s*\S/.test(title.slice(project.length))
    ? title.slice(project.length).replace(/^\s*[:·-]\s*/, "")
    : title;

export const sameText = (a: unknown, b: unknown) =>
  plain(a)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "") ===
  plain(b)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
