import { parseTotResultCard } from "../../backend/packages/shared/src/totResultCard.ts";

const fence = /^ {0,3}(?:```|~~~)/;
const resultFence = /^ {0,3}(?:```|~~~)\s*tot-result\s*$/i;
const blockOpen = /^\s*<([a-z][\w-]*)(?:\s[^>]*)?>\s*$/i;
const voidTags = new Set(["br", "hr", "img", "input", "meta", "link", "source", "wbr"]);

/** Lines that are markup or data rather than prose: tables, rules, JSON and lone tags. */
function skipped(line: string) {
  return (
    /^\s*\|/.test(line) ||
    /^ {0,3}#{1,6}\s+(?:details|evidence|references|sources|verification)\s*#*\s*$/i.test(line) ||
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

export function projectThreadPointer(unit: string) {
  return /^(?:please )?(?:see|check|open|look (?:in|at)|refer to) (?:the )?project (?:thread|conversation|chat)(?: (?:for|to (?:see|review|read)) (?:the )?(?:full )?(?:result|answer|details?|update|report|summary|outcome)s?)?[.!]?$/iu.test(unit) ||
    /^(?:the )?(?:earlier |full )?(?:response|reply|result|answer|details?|update|report|summary|outcome)s? (?:is|are) (?:available )?in (?:the )?project (?:bot['’]s )?(?:thread|conversation|chat)[.!]?$/iu.test(unit);
}

const sentence = (text: string) => {
  const spoken = clean(text).replace(/[.!?…]+$/u, "");
  return spoken ? `${spoken}.` : "";
};

/**
 * A short spoken line for a supported result card, built only from its validated fields. Weather is
 * the only card read aloud: its current reading, the summary and an alert when present. Other cards
 * stay in the chat.
 */
export function cardSpeech(raw: string): string[] {
  const card = parseTotResultCard(raw);
  if (card?.type !== "weather") return [];
  const summary = clean(card.summary ?? "").replace(/[.!?…]+$/u, "");
  const condition = summary || { clear: "clear", cloudy: "cloudy", rain: "rainy", snow: "snowing",
    storm: "stormy", fog: "foggy", wind: "windy" }[card.condition];
  const lead = condition && condition.length <= 60 && !/[.!?]/u.test(condition)
    ? `It’s ${clean(card.temperature)} and ${condition.charAt(0).toLowerCase()}${condition.slice(1)} in ${clean(card.location)}.`
    : `It’s ${clean(card.temperature)} in ${clean(card.location)}.`;
  const alert = card.alert ? sentence(card.alert) : "";
  return [lead, ...(alert ? [`There’s an alert: ${alert}`] : [])];
}

/**
 * Spoken units of a Markdown reply, in order. While the reply streams, only units that can no
 * longer change are returned, so a caller can track how many it has already spoken. Code, tables,
 * links, tag blocks and structured cards are never read aloud as written; a complete weather card
 * is spoken as a short summary of its fields.
 */
export function speechUnits(markdown: string, done: boolean): string[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const tail = done ? null : (lines.pop() ?? "");
  const units: string[] = [];
  let inFence = false;
  let card: string[] | null = null;
  let inBlock: string | null = null;
  for (const line of lines) {
    if (fence.test(line)) {
      if (!inFence && resultFence.test(line)) card = [];
      else if (inFence && card) {
        units.push(...cardSpeech(card.join("\n")));
        card = null;
      }
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      card?.push(line);
      continue;
    }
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
