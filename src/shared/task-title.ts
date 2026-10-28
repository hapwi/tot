/** Turns a request into a short task name: its first sentence, without an "In <project>," lead-in. */
export function conciseTaskTitle(text: string, max = 80) {
  let title = text.replace(/\s+/g, " ").trim().replace(/…$/, "");
  title = title.split(/(?<=[.!?])\s/)[0]!.replace(/[.]$/, "");
  title = title.replace(/^(?:in|for|on) [\w.@/-]+[,:]\s+/i, "");
  if (!title) return text.trim();
  title = title[0]!.toUpperCase() + title.slice(1);
  return title.length > max ? `${title.slice(0, max - 1).trimEnd()}…` : title;
}
