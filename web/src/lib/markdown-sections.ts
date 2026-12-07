export type MarkdownSection = {
  index: number;
  /** Raw slice of the source markdown (without appended reference definitions). */
  source: string;
  /** Markdown passed to ReactMarkdown (source plus any referenced definitions from elsewhere in the document). */
  renderText: string;
  /** Estimated rendered height in CSS pixels for off-screen placeholders. */
  estimatedHeight: number;
};

export const LARGE_MARKDOWN_THRESHOLD = 16_384;
const FIRST_SECTION_TARGET_CHARS = 3_000;
const SECTION_TARGET_CHARS = 8_000;
const FALLBACK_SPLIT_CHARS = 12_000;
const MAX_SPLIT_CACHE = 4;
const splitCache = new Map<string, MarkdownSection[]>();

function firstNonSpaceCode(line: string): number {
  let i = 0;
  const len = line.length;
  while (i < len && i < 4 && line.charCodeAt(i) === 32) i++;
  return i < len ? line.charCodeAt(i) : -1;
}

function normalizeRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function parseFenceOpen(line: string): { char: string; length: number } | null {
  const first = firstNonSpaceCode(line);
  if (first !== 96 && first !== 126) return null; // '`' or '~'
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const marker = match[1]!;
  // CommonMark: backtick fence info strings cannot contain backticks.
  if (marker[0] === "`" && match[2]!.includes("`")) return null;
  return { char: marker[0]!, length: marker.length };
}

function isFenceClose(line: string, fence: { char: string; length: number }): boolean {
  const first = firstNonSpaceCode(line);
  if (first !== fence.char.charCodeAt(0)) return false;
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(match && match[1]![0] === fence.char && match[1]!.length >= fence.length);
}

/**
 * Extracts CommonMark link reference definitions (`[label]: url`) and GFM footnote definitions
 * (`[^id]: text`) outside fenced code blocks so chunked sections resolve links and footnotes
 * identically to a full-document parse.
 */
function extractDefinitions(lines: readonly string[]): Map<string, string> {
  const defs = new Map<string, string>();
  let fence: { char: string; length: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (fence) {
      if (isFenceClose(line, fence)) fence = null;
      continue;
    }
    const first = firstNonSpaceCode(line);
    if (first === 96 || first === 126) {
      const opened = parseFenceOpen(line);
      if (opened) {
        fence = opened;
        continue;
      }
    }
    if (first !== 91 || !line.includes("]:")) continue; // '['
    const footnote = /^ {0,3}\[(\^[^\]\s]+)\]:(.*)$/.exec(line);
    if (footnote) {
      const key = normalizeRefLabel(footnote[1]!);
      const block = [line];
      while (i + 1 < lines.length && /^(?: {2,}|\t)/.test(lines[i + 1]!)) {
        block.push(lines[++i]!);
      }
      if (!defs.has(key)) defs.set(key, block.join("\n"));
      continue;
    }
    const ref = /^ {0,3}\[([^\]]+)\]:[ \t]*(.*)$/.exec(line);
    if (ref) {
      const key = normalizeRefLabel(ref[1]!);
      const rest = ref[2]!.trim();
      const block = [line];
      if (!rest && i + 1 < lines.length && lines[i + 1]!.trim()) {
        block.push(lines[++i]!);
      }
      if (i + 1 < lines.length && /^ {0,3}(?:"[^"]*"|'[^']*'|\([^)]*\))[ \t]*$/.test(lines[i + 1]!)) {
        block.push(lines[++i]!);
      }
      if (!defs.has(key)) defs.set(key, block.join("\n"));
    }
  }
  return defs;
}

function attachReferencedDefinitions(
  source: string,
  defs: ReadonlyMap<string, string>,
): string {
  if (defs.size === 0 || !source.includes("[")) return source;
  const needed: string[] = [];
  const seen = new Set<string>();
  const pattern = /\[([^\[\]\n]{1,200})\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const key = normalizeRefLabel(match[1]!);
    if (seen.has(key)) continue;
    const def = defs.get(key);
    if (!def) continue;
    seen.add(key);
    // Skip if this definition is already present verbatim in this section.
    if (!source.includes(def)) needed.push(def);
  }
  return needed.length > 0 ? `${source}\n\n${needed.join("\n")}` : source;
}

function estimateSectionHeight(lines: readonly string[], start: number, end: number): number {
  let height = 0;
  let inCode = false;
  let fence: { char: string; length: number } | null = null;
  for (let i = start; i < end; i++) {
    const line = lines[i]!;
    if (fence) {
      height += 21;
      if (isFenceClose(line, fence)) {
        fence = null;
        inCode = false;
        height += 24;
      }
      continue;
    }
    const first = firstNonSpaceCode(line);
    if (first === 96 || first === 126) {
      const opened = parseFenceOpen(line);
      if (opened) {
        fence = opened;
        inCode = true;
        height += 40;
        continue;
      }
    }
    if (line.length === 0 || (first === -1 && !line.trim())) {
      height += 10;
      continue;
    }
    if (first === 35) {
      // '#' heading
      height += line.charCodeAt(2) === 35 ? 32 : 44;
    } else {
      height += Math.max(1, Math.ceil(line.length / 80)) * 24;
    }
  }
  return Math.max(inCode ? 120 : 64, Math.round(height));
}

/**
 * Splits large Markdown documents into fence-safe top-level sections so the UI can mount only
 * sections near the viewport while preserving full document height and reference-link semantics.
 */
export function splitMarkdownSections(text: string): MarkdownSection[] {
  const cached = splitCache.get(text);
  if (cached) return cached;
  const lines = text.split("\n");
  const defs = extractDefinitions(lines);
  const sections: MarkdownSection[] = [];
  let fence: { char: string; length: number } | null = null;
  let chunkStart = 0;
  let chunkChars = 0;

  const flush = (end: number) => {
    if (end <= chunkStart) return;
    const source = lines.slice(chunkStart, end).join("\n");
    if (!source.trim() && sections.length > 0) {
      chunkStart = end;
      chunkChars = 0;
      return;
    }
    sections.push({
      index: sections.length,
      source,
      renderText: attachReferencedDefinitions(source, defs),
      estimatedHeight: estimateSectionHeight(lines, chunkStart, end),
    });
    chunkStart = end;
    chunkChars = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (fence) {
      if (isFenceClose(line, fence)) fence = null;
      chunkChars += line.length + 1;
      continue;
    }
    const first = firstNonSpaceCode(line);
    if (first === 96 || first === 126) {
      const opened = parseFenceOpen(line);
      if (opened) {
        fence = opened;
        chunkChars += line.length + 1;
        continue;
      }
    }
    const target = sections.length === 0 ? FIRST_SECTION_TARGET_CHARS : SECTION_TARGET_CHARS;
    if (first === 35 && chunkChars >= target && i > chunkStart && /^ {0,3}#{1,2} /.test(line)) {
      flush(i);
    } else if (
      chunkChars >= FALLBACK_SPLIT_CHARS &&
      i > chunkStart &&
      line.length === 0 &&
      i + 1 < lines.length &&
      lines[i + 1]!.length > 0 &&
      !/^(?:[ \t]|>|\||[-*+]\s|\d+[.)]\s)/.test(lines[i + 1]!)
    ) {
      flush(i + 1);
      continue;
    }
    chunkChars += line.length + 1;
  }
  flush(lines.length);

  const result =
    sections.length > 0
      ? sections
      : [{ index: 0, source: text, renderText: text, estimatedHeight: 120 }];
  if (splitCache.size >= MAX_SPLIT_CACHE) {
    const oldest = splitCache.keys().next().value;
    if (oldest !== undefined) splitCache.delete(oldest);
  }
  splitCache.set(text, result);
  return result;
}
