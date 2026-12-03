const fence = /^ {0,3}(?:```|~~~)/;
const blockOpen = /^\s*<([a-z][\w-]*)(?:\s[^>]*)?>\s*$/i;
const voidTags = new Set(["br", "hr", "img", "input", "meta", "link", "source", "wbr"]);

/** Lines that are markup or data rather than prose: tables, rules, JSON and lone tags. */
function skipped(line: string) {
  return (
    /^\s*\|/.test(line) ||
    /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line) ||
    /^\s*\{/.test(line) ||
    /^\s*\[\s*[{"]/.test(line) ||
    /^\s*<\/?[a-z][\w-]*(?:\s[^>]*)?\/?>\s*$/i.test(line)
  );
}

function clean(line: string) {
  return line
    .replace(/<\/?[a-z][\w-]*(?:\s[^>]*)?\/?>/gi, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\b(?:https?|file):\/\/\S+/g, " ")
    .replace(/`([^`\n]{1,40})`/g, "$1")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/^\s*>\s?/, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/(\*\*|__|~~)(\S(?:.*?\S)?)\1/g, "$2")
    .replace(/(?<![\w*])[*_](\S(?:.*?\S)?)[*_](?![\w*])/g, "$1")
    .replace(/[*~#|`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function sentences(text: string, complete: boolean) {
  const parts = text.split(/(?<=[.!?…])\s+/);
  const done = complete ? parts : parts.slice(0, -1);
  return done.filter((part) => /[\p{L}\p{N}]/u.test(part));
}

/**
 * Spoken units of a Markdown reply, in order. While the reply streams, only units that can no
 * longer change are returned, so a caller can track how many it has already spoken. Code, tables,
 * links, structured cards and tag blocks are never read aloud.
 */
export function speechUnits(markdown: string, done: boolean): string[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const tail = done ? null : (lines.pop() ?? "");
  const units: string[] = [];
  let inFence = false;
  let inBlock: string | null = null;
  for (const line of lines) {
    if (fence.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (inBlock) {
      if (new RegExp(`</${inBlock}\\s*>`, "i").test(line)) inBlock = null;
      continue;
    }
    const open = line.match(blockOpen)?.[1]?.toLowerCase();
    if (open && !/\/>\s*$/.test(line) && !voidTags.has(open)) {
      inBlock = open;
      continue;
    }
    if (!skipped(line)) units.push(...sentences(clean(line), true));
  }
  if (tail !== null && !inFence && !inBlock && !fence.test(tail) && !skipped(tail))
    units.push(...sentences(clean(tail), false));
  return units;
}
