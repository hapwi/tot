/** A clipped determiner/adjective or connector cannot name the work's outcome. */
export const incompleteTaskTitle = (text: string) =>
  /\b(?:a|an|the)(?:\s+(?:complete|full|new|modern|polished|entire|better))*$|\b(?:and|or|with|for|to|of|in|on|using)$/i.test(
    text
      .replace(/[,;:…]/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );

/**
 * Turns a request or goal into a short task name: its first sentence and first clause, without an
 * "In <project>," lead-in or a "with Claude" aside, cut at a word boundary.
 */
export function conciseTaskTitle(text: string, max = 60) {
  let title = text.replace(/\s+/g, " ").trim().replace(/…$/, "");
  title = title.split(/(?<=[.!?])\s/)[0]!.replace(/[.]$/, "");
  title = title.replace(/^(?:in|for|on) [\w.@/-]+[,:]\s+/i, "");
  // Chat phrasing ("okay can you have claude fix…now") reads as the task itself.
  title = title
    .replace(/^(?:(?:okay|ok|so|hey|alright|um|well|also|and)[,!]?\s+)+/i, "")
    .replace(
      /^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:have|ask|get|let)\s+(?:claude|codex|grok|cursor)\s+(?:to\s+)?/i,
      "",
    )
    .replace(/^(?:can|could|would|will) you\s+(?:please\s+)?/i, "")
    .replace(/^please\s+/i, "")
    .replace(/\s+(?:now|please|for me|thanks)[?!.]*$/i, "")
    .replace(/[?!]+$/, "");
  // "Refine the payment UI, building on the earlier work" reads as "Refine the payment UI".
  // Commas inside brackets, as in "subtract(a, b)", are not clause breaks.
  let depth = 0;
  for (let i = 0; i < title.length; i++) {
    const c = title[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth = Math.max(0, depth - 1);
    else if (
      !depth &&
      /[,;:]/.test(c) &&
      title.slice(0, i).trim().split(" ").length >= 3 &&
      !incompleteTaskTitle(title.slice(0, i))
    ) {
      title = title.slice(0, i);
      break;
    }
  }
  const dash = title.search(/ [—–-] /);
  if (dash > 0 && title.slice(0, dash).split(" ").length >= 3) title = title.slice(0, dash);
  title = title.replace(
    /\s+(?:with|using|via|in|on) (?:claude|codex|grok|cursor|gpt[\w.-]*|sonnet|opus)\b.*$/i,
    "",
  );
  if (!title) return text.trim();
  title = title[0]!.toUpperCase() + title.slice(1);
  if (title.length <= max) return title;
  const cut = title.slice(0, max - 1);
  const boundary = cut.lastIndexOf(" ");
  return `${(boundary > max / 2 ? cut.slice(0, boundary) : cut).replace(/[\s,;:—–-]+$/, "")}…`;
}
